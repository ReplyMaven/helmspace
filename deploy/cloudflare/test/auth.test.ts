import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { isPrivateHost } from '@helmspace/core';
import { sentMail } from '../src';
import {
  authorizeParams, BASE, bootstrap, call, connectAgent, consentPage, COOKIE, form, lastCode, mcpClient, ok, pkce, setNow, signIn, submitConsent, T0,
} from './helpers';

const verify = (email: string, code: string, headers: Record<string, string> = {}) => call('/api/auth/verify', { body: { email, code }, headers });
const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
const EVIL = { Origin: 'https://evil.example' };

async function invite(ws: string, owner: string, email: string, role: 'admin' | 'member' = 'member') {
  await ok(`/api/w/${ws}/invites`, { token: owner, body: { email, role } });
}

describe('sign-in codes', () => {
  // Codes expire and limits count per window: a fixed clock keeps every window open for the whole test.
  beforeEach(() => setNow(T0));

  it('counts concurrent wrong guesses one by one, so a code cannot be brute-forced', async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    await ok('/api/auth/code', { body: { email: 'maya@acme.test' } });
    const code = lastCode('maya@acme.test');
    // From different addresses, so only the per-code count can stop them.
    const guesses = await Promise.all(Array.from({ length: 12 }, (_, i) => verify('maya@acme.test', wrong(code), { 'CF-Connecting-IP': `198.51.100.${i}` })));
    expect(guesses.every((g) => g.status === 401)).toBe(true);
    // Five attempts per code: the right code no longer works after the burst.
    expect((await verify('maya@acme.test', code)).status).toBe(401);
  });

  it('uses each code once, even when two correct submissions race', async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    await ok('/api/auth/code', { body: { email: 'maya@acme.test' } });
    const code = lastCode('maya@acme.test');
    const both = await Promise.all([verify('maya@acme.test', code), verify('maya@acme.test', code)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it('does not reveal which emails have accounts', async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    await ok('/api/auth/code', { body: { email: 'maya@acme.test' } });
    await ok('/api/auth/code', { body: { email: 'stranger@x.test' } });
    const known = await verify('maya@acme.test', wrong(lastCode('maya@acme.test')));
    const unknown = await verify('stranger@x.test', '123456');
    expect(known.status).toBe(401);
    expect(known.json).toEqual(unknown.json);
    // The same per-email limits apply to every address: 5 an hour from one sender, 20 an hour in all.
    for (let i = 0; i < 5; i++) await ok('/api/auth/code', { body: { email: 'stranger@x.test' }, headers: { 'CF-Connecting-IP': '10.0.0.1' } });
    const fromOne = await call('/api/auth/code', { body: { email: 'stranger@x.test' }, headers: { 'CF-Connecting-IP': '10.0.0.1' } });
    expect([fromOne.status, fromOne.json.error.code]).toEqual([429, 'rate_limited']);
    // 6 so far (1 above, 5 from one sender); 14 more reach 20.
    for (let i = 0; i < 14; i++) await ok('/api/auth/code', { body: { email: 'stranger@x.test' }, headers: { 'CF-Connecting-IP': `10.0.1.${i}` } });
    const limited = await call('/api/auth/code', { body: { email: 'stranger@x.test' }, headers: { 'CF-Connecting-IP': '10.0.2.1' } });
    expect([limited.status, limited.json.error.code]).toEqual([429, 'rate_limited']);
    expect(sentMail.some((m) => m.to === 'stranger@x.test')).toBe(false);
  });

  it('limits guesses per IP and per email', async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    const ip = { 'CF-Connecting-IP': '203.0.113.7' };
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) statuses.push((await verify(`guess${i}@x.test`, '123456', ip)).status);
    expect(statuses.slice(0, 60).every((s) => s === 401)).toBe(true);
    expect(statuses[60]).toBe(429);
    // IPv6 addresses share a bucket per /64, so rotating within a subnet does not help.
    const v6: number[] = [];
    for (let i = 0; i < 61; i++) v6.push((await verify(`v6guess${i}@x.test`, '123456', { 'CF-Connecting-IP': `2001:db8:1:2::${i.toString(16)}` })).status);
    expect(v6[60]).toBe(429);
    // Per email from one sender: 10 a day. That sender is stopped, but cannot lock Maya out: others still get answers.
    const oneSender: number[] = [];
    for (let i = 0; i < 11; i++) oneSender.push((await verify('maya@acme.test', '123456', { 'CF-Connecting-IP': '192.0.2.50' })).status);
    expect(oneSender[9]).toBe(401);
    expect(oneSender[10]).toBe(429);
    expect((await verify('maya@acme.test', '123456', { 'CF-Connecting-IP': '192.0.2.51' })).status).toBe(401);
    // Per email in all, across many senders: 50 a day. 11 have counted so far (a refused guess never counts).
    const perEmail: number[] = [];
    for (let i = 0; i < 40; i++) perEmail.push((await verify('maya@acme.test', '123456', { 'CF-Connecting-IP': `198.51.100.${i}` })).status);
    expect(perEmail[38]).toBe(401);
    expect(perEmail[39]).toBe(429);
    // About 175 requests in a row: shared CI machines need more than the default 5 seconds.
  }, 60_000);
});

describe('sessions', () => {
  it('keeps the session in a __Host- HttpOnly cookie and never in a response body', async () => {
    const res = await call('/api/setup', {
      body: { setupCode: 'test-setup-code-0001', workspaceName: 'Acme', key: 'ACM', email: 'owner@acme.test', name: 'Olivia' },
    });
    const cookie = res.headers.get('Set-Cookie')!;
    expect(cookie).toMatch(/^__Host-helmspace_session=ses_/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain');
    expect(JSON.stringify(res.json)).not.toContain('ses_');
  });

  it('does not accept a session token as a bearer token', async () => {
    const { ws, owner } = await bootstrap();
    const res = await call(`/api/w/${ws}`, { headers: { Authorization: `Bearer ${owner}` } });
    expect(res.status).toBe(401);
    // A cookie with the dev name is ignored on https.
    expect((await call(`/api/w/${ws}`, { headers: { Cookie: `helmspace_session=${owner}` } })).status).toBe(401);
  });

  it('signs out one session, or every session', async () => {
    const { ws, owner } = await bootstrap();
    const second = await signIn('owner@acme.test');
    const third = await signIn('owner@acme.test');
    await ok('/api/auth/signout', { token: owner, method: 'POST' });
    expect((await call(`/api/w/${ws}`, { token: owner })).status).toBe(401);
    expect((await call(`/api/w/${ws}`, { token: second })).status).toBe(200);
    await ok('/api/auth/signout-everywhere', { token: second, method: 'POST' });
    expect((await call(`/api/w/${ws}`, { token: second })).status).toBe(401);
    expect((await call(`/api/w/${ws}`, { token: third })).status).toBe(401);
  });

  it('can be set up only once, even when two setups race', async () => {
    const body = (n: string) => ({ setupCode: 'test-setup-code-0001', workspaceName: n, key: 'ACM', email: `${n}@acme.test`, name: n });
    const both = await Promise.all([call('/api/setup', { body: body('a') }), call('/api/setup', { body: body('b') })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
    expect((await call('/api/setup', { body: { ...body('c'), setupCode: 'wrong' } })).status).toBe(401);
  });
});

describe('cross-site requests', () => {
  it('blocks cross-site writes and login CSRF on cookie routes', async () => {
    const { ws, owner } = await bootstrap();
    expect((await call(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'x' }, headers: EVIL })).status).toBe(403);
    expect((await call(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'x' }, headers: { 'Sec-Fetch-Site': 'same-site' } })).status).toBe(403);
    expect((await call(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'x' }, headers: { Origin: BASE } })).status).toBe(201);
    // A cross-site form can only send text/plain or form bodies; the API wants JSON.
    expect((await call(`/api/w/${ws}/tasks`, { token: owner, raw: JSON.stringify({ title: 'x' }), headers: { 'Content-Type': 'text/plain' } })).status).toBe(400);
    // Login CSRF: another site cannot sign the browser into its own account.
    expect((await call('/api/auth/verify', { body: { email: 'a@x.test', code: '123456' }, headers: EVIL })).status).toBe(403);
    expect((await form('/oauth/signin/verify', { email: 'a@x.test', code: '123456', next: '/oauth/authorize?x=1' }, EVIL)).status).toBe(403);
    expect((await form('/oauth/signout', { next: '/oauth/authorize?x=1' }, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    // The token endpoint is cross-origin by design.
    expect((await form('/oauth/token', { grant_type: 'refresh_token', client_id: 'x', refresh_token: 'y' }, EVIL)).status).toBe(401);
  });

  it('refuses cross-site realtime sockets', async () => {
    const { ws, owner } = await bootstrap();
    const res = await SELF.fetch(`${BASE}/api/w/${ws}/realtime`, { headers: { Upgrade: 'websocket', Cookie: `${COOKIE}=${owner}`, ...EVIL } });
    expect(res.status).toBe(403);
  });

  it('closes realtime sockets when the session signs out', async () => {
    const { ws, owner } = await bootstrap();
    const res = await SELF.fetch(`${BASE}/api/w/${ws}/realtime`, { headers: { Upgrade: 'websocket', Cookie: `${COOKIE}=${owner}`, 'X-Helmspace-User': 'spoofed' } });
    expect(res.status).toBe(101);
    const socket = res.webSocket!;
    socket.accept();
    const closed = new Promise<number>((resolve) => socket.addEventListener('close', (e) => resolve(e.code)));
    await ok('/api/auth/signout', { token: owner, method: 'POST' });
    expect(await closed).toBe(4001);
  });
});

describe('members and owners', () => {
  it('lets a removed member come back when invited again, with their history', async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test', 'Maya');
    const me = await ok(`/api/w/${ws}`, { token: maya });
    const members = (await ok(`/api/w/${ws}/members`, { token: owner })) as any[];
    const mayaId = members.find((m) => m.email === 'maya@acme.test').id;
    await ok(`/api/w/${ws}/members/${mayaId}`, { method: 'DELETE', token: owner });
    expect((await call(`/api/w/${ws}`, { token: maya })).status).toBe(403);
    await invite(ws, owner, 'maya@acme.test', 'admin');
    const back = await signIn('maya@acme.test');
    const info = await ok(`/api/w/${ws}`, { token: back });
    expect(info.you.actorId).toBe(me.you.actorId);
    expect(info.you.role).toBe('admin');
  });

  it('only owners can remove or demote owners, and the last owner stays', async () => {
    const { ws, owner } = await bootstrap();
    // Inviting again changes the role of the pending invite.
    await invite(ws, owner, 'ada@acme.test');
    await invite(ws, owner, 'ada@acme.test', 'admin');
    const ada = await signIn('ada@acme.test');
    expect((await ok(`/api/w/${ws}`, { token: ada })).you.role).toBe('admin');
    const members = (await ok(`/api/w/${ws}/members`, { token: owner })) as any[];
    const ownerId = members.find((m) => m.email === 'owner@acme.test').id;
    const adaId = members.find((m) => m.email === 'ada@acme.test').id;
    expect((await call(`/api/w/${ws}/members/${ownerId}`, { method: 'DELETE', token: ada })).status).toBe(403);
    expect((await call(`/api/w/${ws}/members/${ownerId}`, { method: 'PATCH', token: ada, body: { role: 'member' } })).status).toBe(403);
    expect((await call(`/api/w/${ws}/members/${adaId}`, { method: 'PATCH', token: ada, body: { role: 'owner' } })).status).toBe(403);
    // The only owner cannot step down.
    expect((await call(`/api/w/${ws}/members/${ownerId}`, { method: 'PATCH', token: owner, body: { role: 'admin' } })).status).toBe(400);
    // After making another owner, they can.
    await ok(`/api/w/${ws}/members/${adaId}`, { method: 'PATCH', token: owner, body: { role: 'owner' } });
    await ok(`/api/w/${ws}/members/${ownerId}`, { method: 'PATCH', token: owner, body: { role: 'admin' } });
    expect((await ok(`/api/w/${ws}`, { token: owner })).you.role).toBe('admin');
  });
});

describe('connect screen', () => {
  it('shows where this request returns to, not the first registered address', async () => {
    const { ws, owner } = await bootstrap();
    const client = await ok('/oauth/register', {
      body: { redirect_uris: ['https://claude.ai/api/mcp/auth_callback', 'https://evil.example/cb'], client_name: 'Claude', token_endpoint_auth_method: 'none' },
    });
    const { challenge } = await pkce();
    const page = await consentPage(owner, authorizeParams(ws, client.client_id, challenge, { redirect_uri: 'https://evil.example/cb' }));
    expect(page.html).toContain('<strong>evil.example</strong>');
    expect(page.html).not.toContain('claude.ai');
  });

  it("does not offer an admin a teammate's working agent, and a second connection does not cut off the first", async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    const mayas = await connectAgent(ws, maya, 'Maya Claude');
    // The owner (an admin) is not offered Maya's agent, and asking for it anyway is refused.
    const { challenge } = await pkce();
    const params = authorizeParams(ws, mayas.clientId, challenge);
    const page = await consentPage(owner, params);
    expect(page.html).not.toContain(mayas.agentId);
    expect(page.html).toMatch(/value="new" checked/);
    expect((await submitConsent(owner, params, { assignee: mayas.agentId, name: 'Maya Claude', app: 'claude' })).status).toBe(403);
    // Maya connects the same agent from a second install of the app: both connections keep working.
    const again = await connectAgent(ws, maya, 'Maya Claude', 'claude', { assignee: mayas.agentId });
    for (const t of [mayas.token, again.token]) await (await mcpClient(ws, t)).mustTool('get_my_work');
  });

  it('lets only admins reconnect a suspended agent', async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test', 'admin');
    const maya = await signIn('maya@acme.test');
    const agent = await connectAgent(ws, maya, 'Maya Claude');
    const members = (await ok(`/api/w/${ws}/members`, { token: owner })) as any[];
    await ok(`/api/w/${ws}/members/${members.find((m) => m.email === 'maya@acme.test').id}`, { method: 'DELETE', token: owner });
    // Back as a plain member: their old agent stays suspended and is not offered to them.
    await invite(ws, owner, 'maya@acme.test');
    const back = await signIn('maya@acme.test');
    const { challenge } = await pkce();
    const theirs = await consentPage(back, authorizeParams(ws, agent.clientId, challenge));
    expect(theirs.html).not.toContain(agent.agentId);
    // An admin can re-approve it by reconnecting.
    const re = await connectAgent(ws, owner, 'Maya Claude', 'claude', { assignee: agent.agentId });
    await (await mcpClient(ws, re.token)).mustTool('get_my_work');
  });

  it('does not follow redirects when loading a client metadata document', async () => {
    const { ws, owner } = await bootstrap();
    const { challenge } = await pkce();
    const realFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (async () => {
      fetched++;
      return new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example/doc.json' } });
    }) as typeof fetch;
    try {
      const page = await consentPage(owner, authorizeParams(ws, 'https://app.example/oauth/client.json', challenge));
      expect(page.status).toBe(400);
      expect(fetched).toBe(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('outbound fetch guard', () => {
  it('treats private, loopback and mapped addresses as private', () => {
    const host = (u: string) => new URL(u).hostname;
    const blocked = [
      'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://10.1.2.3/', 'http://100.100.100.200/', 'http://169.254.169.254/',
      'http://172.20.0.1/', 'http://192.168.1.1/', 'http://0.0.0.0/', 'http://224.0.0.1/', 'http://[::1]/', 'http://[::]/',
      'http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/', 'http://[64:ff9b::a9fe:a9fe]/', 'http://[fd00::1]/', 'http://[fe80::1]/',
      'http://[2002:7f00:1::]/', 'http://[2002:a9fe:a9fe::1]/', 'http://[2001:0:4136:e378:8000:63bf:80ff:fffe]/', 'http://[2001:0:a00:1::f7f7:f7f7]/',
      'http://localhost/', 'http://api.localhost/', 'http://printer.local/', 'http://db.internal/', 'http://intranet/',
    ];
    const allowed = ['https://example.com/', 'https://cdn.localizejs.com/', 'http://8.8.8.8/', 'http://[2606:4700::1111]/', 'http://[::ffff:8.8.8.8]/', 'http://[2002:808:808::1]/'];
    for (const u of blocked) expect(isPrivateHost(host(u)), u).toBe(true);
    for (const u of allowed) expect(isPrivateHost(host(u)), u).toBe(false);
  });
});

describe('agent access', () => {
  it('tells the app to reconnect (401 invalid_token) when the agent is suspended', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    await ok(`/api/w/${ws}/agents/${agent.agentId}`, { method: 'DELETE', token: owner });
    const res = await call(`/mcp/${ws}`, { token: agent.token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('invalid_token');
  });
});

describe('more rules', () => {
  it('needs a write scope to create projects and labels, and a read scope to list them', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const readOnly = await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: agent.refreshToken, scope: 'tasks:read' });
    const { tool } = await mcpClient(ws, readOnly.json.access_token);
    expect((await tool('create_label', { name: 'Spam' })).isError).toBe(true);
    expect((await tool('create_project', { name: 'Spam' })).isError).toBe(true);
    expect((await tool('list_labels')).isError).toBe(false);
    const files = await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: readOnly.json.refresh_token, scope: 'files:write' });
    const writeOnly = await mcpClient(ws, files.json.access_token);
    expect((await writeOnly.tool('list_projects')).isError).toBe(true);
  });

  it("ends a removed member's agent connections for good", async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    const agent = await connectAgent(ws, maya, 'Maya Claude');
    const members = (await ok(`/api/w/${ws}/members`, { token: owner })) as any[];
    await ok(`/api/w/${ws}/members/${members.find((m) => m.email === 'maya@acme.test').id}`, { method: 'DELETE', token: owner });
    // An admin reconnects the agent, then Maya is invited back. Her old app's tokens stay dead.
    await connectAgent(ws, owner, 'Maya Claude', 'claude', { assignee: agent.agentId });
    await invite(ws, owner, 'maya@acme.test');
    await signIn('maya@acme.test');
    const old = await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: agent.refreshToken });
    expect(old.json.error).toBe('invalid_grant');
  });

  it("drops the event subscriptions and wake-up link a member set up when an admin reconnects their suspended agent", async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    const mayas = await connectAgent(ws, maya, 'Maya Claude');
    const row = (await env.DB.prepare('SELECT agents.workspace_id AS ws, actors.id AS actor, agents.approved_by_user_id AS user FROM agents JOIN actors ON actors.agent_id = agents.id WHERE agents.id = ?')
      .bind(mayas.agentId).first<{ ws: string; actor: string; user: string }>())!;
    await env.DB.prepare("INSERT INTO event_subscriptions (id, workspace_id, agent_id, actor_id, name, url, secret, verified_at, expires_at) VALUES ('sub-1', ?, ?, ?, 'task.assigned', 'https://maya.example/hook', 'x', 0, ?)")
      .bind(row.ws, mayas.agentId, row.actor, Date.now() + 86_400_000).run();
    await env.DB.prepare("INSERT INTO agent_wakeups (agent_id, workspace_id, actor_id, kind, url, key, set_by_user_id, created_at, updated_at) VALUES (?, ?, ?, 'webhook', 'https://maya.example/wake', 'x', ?, 0, 0)")
      .bind(mayas.agentId, row.ws, row.actor, row.user).run();
    const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE agent_id = ?`).bind(mayas.agentId).first<{ n: number }>())!.n;
    // Maya reconnecting her own agent keeps them.
    await connectAgent(ws, maya, 'Maya Claude', 'claude', { assignee: mayas.agentId });
    expect([await count('event_subscriptions'), await count('agent_wakeups')]).toEqual([1, 1]);
    // They point at Maya's apps: under the admin they would carry what the admin sees, private projects included.
    await env.DB.prepare("UPDATE agents SET status = 'suspended' WHERE id = ?").bind(mayas.agentId).run();
    await connectAgent(ws, owner, 'Maya Claude', 'claude', { assignee: mayas.agentId });
    expect([await count('event_subscriptions'), await count('agent_wakeups')]).toEqual([0, 0]);
  });

  it("ends a member's own connection when an admin reconnects their suspended agent, so it never borrows the admin's view", async () => {
    const { ws, owner } = await bootstrap();
    await invite(ws, owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    const mayas = await connectAgent(ws, maya, 'Maya Claude');
    await (await mcpClient(ws, mayas.token)).mustTool('get_my_work');
    await env.DB.prepare("UPDATE agents SET status = 'suspended' WHERE id = ?").bind(mayas.agentId).run();
    const re = await connectAgent(ws, owner, 'Maya Claude', 'claude', { assignee: mayas.agentId });
    await (await mcpClient(ws, re.token)).mustTool('get_my_work');
    const old = await call(`/mcp/${ws}`, {
      token: mayas.token,
      headers: { Accept: 'application/json, text/event-stream' },
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    });
    expect(old.status).toBe(401);
  });
});
