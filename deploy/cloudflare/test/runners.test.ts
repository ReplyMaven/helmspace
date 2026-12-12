import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { SELF } from 'cloudflare:test';
import { advance, BASE, bootstrap, call, connectAgent, COOKIE, form, mcpClient, ok, pkce, runnerLink, runnerPair, setNow, settle, signIn, T0 } from './helpers';

const MINUTE = 60_000;

/** A workspace with Claude connected, at T0 on a fixed clock. */
async function setup() {
  setNow(T0);
  const base = await bootstrap();
  const claude = await connectAgent(base.ws, base.owner, 'Claude', 'claude');
  const agentRow = async (agentId = claude.agentId) => (await ok(`/api/w/${base.ws}/agents`, { token: base.owner })).find((a: any) => a.id === agentId);
  const link = (agentId = claude.agentId, session = base.owner, opts: Parameters<typeof runnerLink>[2] = {}) => runnerLink(session, agentId, opts);
  const poll = (token: string, body: Record<string, unknown> = {}) => call(`/mcp/${base.ws}/runner/poll`, { token, body });
  /** Claude's machine, linked and signed in. */
  const machine = async (name = 'macbook-pro', access?: string) => {
    const l = await link(claude.agentId, base.owner, access ? { access } : {});
    expect(l.status, l.text).toBe(303);
    const p = await runnerPair(l.code!, l.verifier, name);
    expect(p.status, JSON.stringify(p.json)).toBe(200);
    return p.json as { access_token: string; refresh_token: string; client_id: string; mcp_url: string; agent: { name: string } };
  };
  const assign = async (title: string, actorId = claude.actorId) => {
    const t = await ok(`/api/w/${base.ws}/tasks`, { token: base.owner, body: { title, assigneeIds: [actorId] } });
    await settle();
    return t as { id: string; ref: string };
  };
  return { ...base, claude, agentRow, link, poll, machine, assign };
}

async function invite(ws: string, owner: string, email: string) {
  await ok(`/api/w/${ws}/invites`, { token: owner, body: { email, role: 'member' } });
}

describe('starting an agent on your own machine', () => {
  it('links a machine from the page the runner opens: the code goes back to it on 127.0.0.1, and works once', async () => {
    const s = await setup();
    expect((await s.agentRow()).runner).toBeNull();
    const l = await s.link();
    expect(l.page.status).toBe(200);
    expect(l.page.html).toContain('Link a machine');
    expect(l.back!.origin).toBe('http://127.0.0.1:4567');
    expect(l.back!.pathname).toBe('/callback');
    expect(l.back!.searchParams.get('state')).toBe('st-runner-1');
    expect(l.code).toMatch(/^hsp_/);
    // Nothing shows until a machine connects.
    expect((await s.agentRow()).runner).toBeNull();
    const first = await runnerPair(l.code!, l.verifier);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ token_type: 'Bearer', mcp_url: `${BASE}/mcp/${s.ws}`, agent: { name: 'Claude' }, workspace: { slug: s.ws } });
    expect((await s.agentRow()).runner).toMatchObject({ machine: 'macbook-pro', online: true, waiting: false, testedAt: null, version: null });
    // The code is used up.
    const again = await runnerPair(l.code!, l.verifier, 'other-box');
    expect(again.status).toBe(400);
    expect((await s.agentRow()).runner.machine).toBe('macbook-pro');
    // The stored code is a hash, and gone after use, with its challenge.
    const row = await env.DB.prepare('SELECT pair_hash, pair_challenge FROM agent_runners').first<{ pair_hash: string | null; pair_challenge: string | null }>();
    expect(row).toEqual({ pair_hash: null, pair_challenge: null });
  });

  it('works only for the runner that opened the page: a code without its verifier is no use', async () => {
    const s = await setup();
    const l = await s.link();
    const other = await pkce();
    expect((await runnerPair(l.code!, other.verifier)).status).toBe(400);
    expect((await runnerPair(l.code!, 'too-short')).status).toBe(400);
    expect((await s.agentRow()).runner).toBeNull();
    // A wrong verifier does not use the code up: the runner that holds the right one still links.
    expect((await runnerPair(l.code!, l.verifier)).status).toBe(200);
  });

  it('refuses a code that ran out, and a wrong one', async () => {
    const s = await setup();
    const l = await s.link();
    expect((await runnerPair('hsp_nopenopenopenopenope', l.verifier)).status).toBe(400);
    advance(16 * MINUTE);
    expect((await runnerPair(l.code!, l.verifier)).status).toBe(400);
    expect((await s.agentRow()).runner).toBeNull();
  });

  it('shows the code to paste when the browser is not on the runner\'s machine', async () => {
    const s = await setup();
    const l = await s.link(undefined, undefined, { port: null });
    expect(l.status).toBe(200);
    expect(l.location).toBeNull();
    expect(l.text).toContain('Paste this in the terminal');
    expect((await runnerPair(l.code!, l.verifier)).status).toBe(200);
  });

  it('signs in first, and comes back to the page with what the runner sent', async () => {
    const { challenge } = await pkce();
    const query = new URLSearchParams({ challenge, state: 'st-runner-1', port: '4567' });
    const res = await SELF.fetch(`${BASE}/oauth/runner?${query}`, { redirect: 'manual' });
    const html = await res.text();
    expect(html).toContain('action="/oauth/signin/code"');
    expect(html).toContain(`name="next" value="/oauth/runner?${query.toString().replace(/&/g, '&amp;')}"`);
  });

  it('cancels: the runner is told, and nothing is made', async () => {
    const s = await setup();
    const l = await s.link(undefined, undefined, { action: 'deny' });
    expect(l.status).toBe(303);
    expect(l.back!.searchParams.get('error')).toBe('cancelled');
    expect(l.code).toBeNull();
    const pasted = await s.link(undefined, undefined, { action: 'deny', port: null });
    expect(pasted.text).toContain('Not linked');
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM agent_runners').first<{ n: number }>())!.n).toBe(0);
  });

  it('needs the form it showed: no token, a made-up one, or one from another session is refused', async () => {
    const s = await setup();
    expect((await s.link(undefined, undefined, { csrf: '' })).status).toBe(403);
    expect((await s.link(undefined, undefined, { csrf: `${T0}.${'x'.repeat(43)}` })).status).toBe(403);
    const otherSession = await signIn('owner@acme.test');
    const mine = await s.link();
    const theirs = await runnerLink(otherSession, s.claude.agentId, { csrf: /name="csrf" value="([^"]+)"/.exec(mine.page.html)![1] });
    expect(theirs.status).toBe(403);
  });

  it('refuses a link page opened with something missing or a port it should not send the browser to', async () => {
    const s = await setup();
    const { challenge } = await pkce();
    const open = async (q: Record<string, string>) => SELF.fetch(`${BASE}/oauth/runner?${new URLSearchParams(q)}`, { headers: { Cookie: `${COOKIE}=${s.owner}` }, redirect: 'manual' });
    const cases: Record<string, string>[] = [{ state: 'st-runner-1' }, { challenge, state: 'x' }, { challenge, state: 'st-runner-1', port: '80' }, { challenge, state: 'st-runner-1', port: '4567/evil' }, { challenge: 'short', state: 'st-runner-1' }];
    for (const q of cases) {
      const res = await open(q);
      expect(res.status, JSON.stringify(q)).toBe(400);
      expect(await res.text()).toContain('Run the command on your machine again');
    }
  });

  it('lists only the person\'s own Claude agents, in every workspace they are in', async () => {
    const s = await setup();
    await connectAgent(s.ws, s.owner, 'Research desk', 'grokbot');
    await invite(s.ws, s.owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    await connectAgent(s.ws, maya, 'Maya Claude');
    const l = await s.link();
    // The picker only: the page's side panel shows a made-up workspace with its own agents.
    const picker = /<form method="post" action="\/oauth\/runner">[\s\S]*?<\/form>/.exec(l.page.html)![0];
    expect(picker).toContain(`value="${s.claude.agentId}"`);
    expect(picker).not.toContain('Research desk');
    expect(picker).not.toContain('Maya Claude');
    // Someone with no Claude agent of their own is told how to get one, and cannot link anyone else's.
    await invite(s.ws, s.owner, 'sam@acme.test');
    const sam = await signIn('sam@acme.test');
    const none = await runnerLink(sam, s.claude.agentId);
    expect(none.page.html).toContain('No agent to start');
    expect(none.status).toBe(403);
  });

  it("works as the agent: the machine's sign-in reads the agent's work over MCP and refreshes like any other", async () => {
    const s = await setup();
    const m = await s.machine();
    const { client, mustTool } = await mcpClient(s.ws, m.access_token);
    try {
      const work = await mustTool('get_my_work', {});
      expect(work).toBeTruthy();
    } finally {
      await client.close();
    }
    const refreshed = await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: m.refresh_token, client_id: m.client_id });
    expect(refreshed.status, refreshed.text).toBe(200);
    expect((await s.poll(refreshed.json.access_token)).status).toBe(200);
    // The old access token ended with the refresh.
    expect((await s.poll(m.access_token)).status).toBe(401);
  });

  it('hands over work that lands after the machine connected, until the runner says it took it', async () => {
    const s = await setup();
    await s.assign('Before the machine');
    const m = await s.machine();
    // What was already in the inbox is not started.
    expect((await s.poll(m.access_token)).json).toEqual({ items: [], through: expect.any(Number), accessLevel: 'auto', showInHarness: false });

    const task = await s.assign('Draft the launch post');
    expect((await s.agentRow()).runner.waiting).toBe(true);
    const got = (await s.poll(m.access_token)).json;
    expect(got.items).toEqual([{ ref: task.ref, taskId: task.id, title: 'Draft the launch post', reason: 'assigned', from: expect.any(String), url: `${BASE}/w/${s.ws}/t/${task.ref}` }]);
    // Not taken yet (the runner crashed before saving it): it comes again.
    expect((await s.poll(m.access_token)).json.items).toHaveLength(1);
    // Taken.
    const after = (await s.poll(m.access_token, { ack: got.through })).json;
    expect(after.items).toEqual([]);
    expect((await s.agentRow()).runner.waiting).toBe(false);

    // A comment on the task comes as a follow-up.
    await ok(`/api/w/${s.ws}/tasks/${task.id}/comments`, { token: s.owner, body: { body: 'Shorter, please.' } });
    await settle();
    const next = (await s.poll(m.access_token, { ack: got.through })).json;
    expect(next.items.map((i: any) => [i.ref, i.reason])).toEqual([[task.ref, 'commented']]);
  });

  it('keeps work for a machine that is offline, and says so in Settings', async () => {
    const s = await setup();
    const m = await s.machine();
    expect((await s.agentRow()).runner.online).toBe(true);
    advance(5 * MINUTE);
    const task = await s.assign('While it was away');
    expect((await s.agentRow()).runner).toMatchObject({ online: false, waiting: true });
    const got = (await s.poll(m.access_token)).json;
    expect(got.items.map((i: any) => i.ref)).toEqual([task.ref]);
    expect((await s.agentRow()).runner.online).toBe(true);
  });

  it('records what the runner reports: its version, sessions started, the setup test, and failures', async () => {
    const s = await setup();
    const m = await s.machine();
    await s.poll(m.access_token, { version: '00c6898c13' });
    expect((await s.agentRow()).runner.version).toBe('00c6898c13');
    expect((await s.poll(m.access_token, { version: '../etc' })).status).toBe(400);
    await s.poll(m.access_token, { test: 'started' });
    expect((await s.agentRow()).runner).toMatchObject({ testStartedAt: T0, testedAt: null });
    await s.poll(m.access_token, { error: 'claude: command not found' });
    expect((await s.agentRow()).runner).toMatchObject({ lastError: 'claude: command not found', failedSince: T0 });
    advance(MINUTE);
    await s.poll(m.access_token, { test: 'ok', started: true });
    expect((await s.agentRow()).runner).toMatchObject({ testedAt: T0 + MINUTE, lastStartedAt: T0 + MINUTE, lastError: null, failedSince: null });
  });

  it('asks what its sessions may do: Auto unless the person picks less, and the runner hears it on every answer', async () => {
    const s = await setup();
    const l = await s.link();
    expect(l.page.html).toContain('What it may do there');
    expect(l.page.html).toMatch(/name="access" value="auto" checked/);
    for (const level of ['Auto', 'Edit files', 'Read only']) expect(l.page.html).toContain(`<span>${level}</span>`);
    const m = await runnerPair(l.code!, l.verifier);
    expect((await s.agentRow()).runner.accessLevel).toBe('auto');
    expect((await s.poll(m.json.access_token)).json).toMatchObject({ items: [], accessLevel: 'auto' });
    const read = await s.machine('build-server', 'read');
    expect((await s.agentRow()).runner).toMatchObject({ machine: 'build-server', accessLevel: 'read' });
    expect((await s.poll(read.access_token)).json.accessLevel).toBe('read');
    // Nothing past the levels: no level turns the machine's checks off.
    const full = await s.link(s.claude.agentId, s.owner, { access: 'full' });
    expect(full.status).toBe(400);
    expect(full.code).toBeNull();
  });

  it('keeps the linked machine\'s level until the machine a new link was made for links', async () => {
    const s = await setup();
    const m = await s.machine();
    const l = await s.link(s.claude.agentId, s.owner, { access: 'read' });
    expect((await s.agentRow()).runner.accessLevel).toBe('auto');
    expect((await s.poll(m.access_token)).json.accessLevel).toBe('auto');
    expect((await runnerPair(l.code!, l.verifier, 'build-server')).status).toBe(200);
    expect((await s.agentRow()).runner).toMatchObject({ machine: 'build-server', accessLevel: 'read' });
  });

  it('changes what its sessions may do from Settings: only its person, to a level, while a machine is linked', async () => {
    const s = await setup();
    const path = `/api/w/${s.ws}/agents/${s.claude.agentId}/runner`;
    expect((await call(path, { method: 'PATCH', token: s.owner, body: { accessLevel: 'edit' } })).status).toBe(404);
    const m = await s.machine();
    await ok(path, { method: 'PATCH', token: s.owner, body: { accessLevel: 'edit' } });
    expect((await s.agentRow()).runner.accessLevel).toBe('edit');
    expect((await s.poll(m.access_token)).json.accessLevel).toBe('edit');
    for (const accessLevel of ['full', 'bypassPermissions', null]) {
      expect((await call(path, { method: 'PATCH', token: s.owner, body: { accessLevel } })).status).toBe(400);
    }
    await invite(s.ws, s.owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    expect((await call(path, { method: 'PATCH', token: maya, body: { accessLevel: 'auto' } })).status).toBe(403);
    expect((await s.agentRow()).runner.accessLevel).toBe('edit');
  });

  it('does not count asking for work as the agent being active', async () => {
    const s = await setup();
    const m = await s.machine();
    const before = (await s.agentRow()).last_seen_at;
    advance(10 * MINUTE);
    await s.poll(m.access_token);
    await settle();
    expect((await s.agentRow()).last_seen_at).toBe(before);
    // What its session does through the same sign-in, right after a request for work, does.
    const { client, mustTool } = await mcpClient(s.ws, m.access_token);
    try {
      await mustTool('get_my_work', {});
    } finally {
      await client.close();
    }
    await settle();
    expect((await s.agentRow()).last_seen_at).toBe(T0 + 10 * MINUTE);
  });

  it('moves to another machine: the first one is signed out and told to stop', async () => {
    const s = await setup();
    const first = await s.machine('macbook-pro');
    const second = await s.machine('build-server');
    expect((await s.agentRow()).runner.machine).toBe('build-server');
    expect((await s.poll(first.access_token)).status).toBe(401);
    expect((await s.poll(second.access_token)).status).toBe(200);
  });

  it('keeps work that waited when the machine is set up again, and starts the first machine from now', async () => {
    const s = await setup();
    const before = await s.assign('Assigned before any machine');
    const first = await s.machine('macbook-pro');
    expect((await s.poll(first.access_token)).json.items).toEqual([]);
    const waiting = await s.assign('Assigned while the machine was off');
    const second = await s.machine('build-server');
    expect((await s.agentRow()).runner.waiting).toBe(true);
    const got = await s.poll(second.access_token);
    expect(got.json.items.map((i: any) => i.ref)).toEqual([waiting.ref]);
    expect(got.json.items.map((i: any) => i.ref)).not.toContain(before.ref);
  });

  it('turns off: the machine is signed out', async () => {
    const s = await setup();
    const m = await s.machine();
    await ok(`/api/w/${s.ws}/agents/${s.claude.agentId}/runner`, { method: 'DELETE', token: s.owner });
    expect((await s.agentRow()).runner).toBeNull();
    expect((await s.poll(m.access_token)).status).toBe(401);
    // The agent's own connection is untouched.
    const { client, mustTool } = await mcpClient(s.ws, s.claude.token);
    try {
      expect(await mustTool('get_my_work', {})).toBeTruthy();
    } finally {
      await client.close();
    }
  });

  it('ends with the agent: disconnecting it signs the machine out', async () => {
    const s = await setup();
    const m = await s.machine();
    await ok(`/api/w/${s.ws}/agents/${s.claude.agentId}`, { method: 'DELETE', token: s.owner });
    expect((await s.poll(m.access_token)).status).toBe(401);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM agent_runners').first<{ n: number }>())!.n).toBe(0);
  });

  it("starts on a mention from the agent's person, and from others only on a task it is assigned to", async () => {
    const s = await setup();
    await invite(s.ws, s.owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    const m = await s.machine();
    const mention = `Have a look @[actor:${s.claude.actorId}]`;
    // Maya's own task: she cannot assign the owner's agent, nor mention it there.
    const hers = await ok(`/api/w/${s.ws}/tasks`, { token: maya, body: { title: 'Maya wants a hand' } });
    expect((await call(`/api/w/${s.ws}/tasks/${hers.id}/comments`, { token: maya, body: { body: mention } })).status).toBe(403);
    await settle();
    const first = (await s.poll(m.access_token)).json;
    expect(first.items).toEqual([]);
    // The owner's mention does.
    await ok(`/api/w/${s.ws}/tasks/${hers.id}/comments`, { token: s.owner, body: { body: mention } });
    await settle();
    const second = (await s.poll(m.access_token, { ack: first.through })).json;
    expect(second.items.map((i: any) => [i.ref, i.reason])).toEqual([[hers.ref, 'mentioned']]);
    // On a task the agent is assigned to, anyone's mention does.
    const task = await s.assign('Assigned to Claude');
    const third = (await s.poll(m.access_token, { ack: second.through })).json;
    await ok(`/api/w/${s.ws}/tasks/${task.id}/comments`, { token: maya, body: { body: mention } });
    await settle();
    const fourth = (await s.poll(m.access_token, { ack: third.through })).json;
    expect(fourth.items.map((i: any) => [i.ref, i.reason])).toEqual([[task.ref, 'mentioned']]);
    // A mention of hers that the agent has not taken yet does not start it once it is off the task.
    await ok(`/api/w/${s.ws}/tasks/${task.id}/comments`, { token: maya, body: { body: mention } });
    await ok(`/api/w/${s.ws}/tasks/${task.id}/unassign`, { token: s.owner, body: { actorIds: [s.claude.actorId] } });
    await settle();
    expect((await s.poll(m.access_token, { ack: fourth.through })).json.items).toEqual([]);
  });

  it('takes no work while the machine is still being set up, and needs the scope to read tasks', async () => {
    const s = await setup();
    const m = await s.machine();
    const task = await s.assign('Waits for the setup test');
    expect((await s.poll(m.access_token, { idle: true, test: 'started' })).json.items).toEqual([]);
    expect((await s.agentRow()).runner.testStartedAt).not.toBeNull();
    expect((await s.poll(m.access_token)).json.items.map((i: any) => i.ref)).toEqual([task.ref]);
    // A token narrowed to something else gets no task names.
    const narrowed = await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: m.refresh_token, client_id: m.client_id, scope: 'comments:write' });
    expect(narrowed.status, narrowed.text).toBe(200);
    expect((await s.poll(narrowed.json.access_token)).status).toBe(403);
  });

  it('takes a runner that still sends its folder, and keeps none of it', async () => {
    const s = await setup();
    const l = await s.link();
    const paired = await runnerPair(l.code!, l.verifier, 'macbook-pro', { folder: '~/code/acme' });
    expect(paired.status, JSON.stringify(paired.json)).toBe(200);
    expect((await s.poll(paired.json.access_token, { folder: '~/code/acme' })).status).toBe(200);
    expect(await s.agentRow()).toMatchObject({ runner: { machine: 'macbook-pro' } });
    expect((await s.agentRow()).runner).not.toHaveProperty('folder');
  });

  it('is for the person who connected the agent: nobody else can put it on their machine', async () => {
    const s = await setup();
    await invite(s.ws, s.owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    const mayas = await connectAgent(s.ws, maya, 'Maya Claude');
    // An admin can remove the agent, but it acts with Maya's access: only she can start it on a machine.
    expect((await s.link(mayas.agentId, s.owner)).status).toBe(403);
    // And Maya cannot link the owner's agent either.
    expect((await s.link(s.claude.agentId, maya)).status).toBe(403);
    const l = await s.link(mayas.agentId, maya);
    expect(l.status).toBe(303);
    const m = await runnerPair(l.code!, l.verifier);
    expect(m.status).toBe(200);
    // When Maya leaves, her machine is signed out.
    const members = await ok(`/api/w/${s.ws}/members`, { token: s.owner });
    const mayaId = members.find((x: any) => x.email === 'maya@acme.test').id;
    await ok(`/api/w/${s.ws}/members/${mayaId}`, { method: 'DELETE', token: s.owner });
    expect((await s.poll(m.json.access_token)).status).toBe(401);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM agent_runners').first<{ n: number }>())!.n).toBe(0);
  });

  it('is one way to start an agent at a time: a machine replaces a wake-up link', async () => {
    const s = await setup();
    const row = (await env.DB.prepare('SELECT agents.workspace_id AS ws, actors.id AS actor, agents.approved_by_user_id AS user FROM agents JOIN actors ON actors.agent_id = agents.id WHERE agents.id = ?')
      .bind(s.claude.agentId).first<{ ws: string; actor: string; user: string }>())!;
    await env.DB.prepare("INSERT INTO agent_wakeups (agent_id, workspace_id, actor_id, kind, url, key, set_by_user_id, created_at, updated_at) VALUES (?, ?, ?, 'webhook', 'https://example.test/wake', 'x', ?, 0, 0)")
      .bind(s.claude.agentId, row.ws, row.actor, row.user).run();
    await s.machine();
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM agent_wakeups').first<{ n: number }>())!.n).toBe(0);
  });

  it('never hands over a task the person can no longer see, and passes it by', async () => {
    const s = await setup();
    const m = await s.machine();
    const task = await s.assign('Soon deleted');
    await ok(`/api/w/${s.ws}/tasks/${task.id}`, { method: 'DELETE', token: s.owner });
    await settle();
    const got = (await s.poll(m.access_token)).json;
    expect(got.items).toEqual([]);
    expect(got.through).toBeGreaterThan(0);
    await s.poll(m.access_token, { ack: got.through });
    expect((await s.agentRow()).runner.waiting).toBe(false);
  });

  it('needs the machine\'s sign-in: no token, or the agent\'s other connection, gets nothing', async () => {
    const s = await setup();
    await s.machine();
    expect((await call(`/mcp/${s.ws}/runner/poll`, { body: {} })).status).toBe(401);
    // Claude's own app connection is not the machine.
    expect((await s.poll(s.claude.token)).status).toBe(409);
  });
});

describe("a machine's sessions on their task", () => {
  /** Claude's machine, a task assigned to Claude, and Maya, a teammate. */
  async function withTask(opts: { harness?: boolean } = {}) {
    const s = await setup();
    const l = await s.link(s.claude.agentId, s.owner, opts);
    const m = (await runnerPair(l.code!, l.verifier, 'studio-mac')).json as { access_token: string };
    const task = await s.assign('Make the team name editable');
    await ok(`/api/w/${s.ws}/tasks/${task.id}`, { method: 'PATCH', token: s.owner, body: { status: 'in_progress' } });
    await invite(s.ws, s.owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    const runner = (path: string, body: Record<string, unknown> = {}) => call(`/mcp/${s.ws}/runner${path}`, { token: m.access_token, body });
    const activity = async (token = s.owner) => (await ok(`/api/w/${s.ws}/tasks/${task.ref}/activity`, { token })).items as any[];
    const status = async () => (await ok(`/api/w/${s.ws}/tasks/${task.ref}`, { token: s.owner })).status;
    const answer = (id: string, allow: boolean, token = s.owner) => call(`/api/w/${s.ws}/tasks/${task.ref}/questions/${id}`, { token, body: { allow } });
    return { ...s, m, task, maya, runner, activity, status, answer };
  }

  it('offers showing them in its native harness when linking, off unless picked, and the runner hears it', async () => {
    const s = await setup();
    const l = await s.link();
    expect(l.page.html).toContain('Show its sessions in its native harness');
    expect(l.page.html).toContain('name="harness" value="on" role="switch"');
    expect(l.page.html).not.toMatch(/name="harness"[^>]*checked/);
    const m = (await runnerPair(l.code!, l.verifier)).json;
    expect((await s.agentRow()).runner).toMatchObject({ harnessView: true, showInHarness: false, harnessByCommand: null, harnessNote: null });
    expect((await s.poll(m.access_token)).json.showInHarness).toBe(false);
    const on = await s.machine('studio-mac');
    expect((await s.agentRow()).runner.showInHarness).toBe(false);
    const l2 = await s.link(s.claude.agentId, s.owner, { harness: true });
    expect((await runnerPair(l2.code!, l2.verifier, 'studio-mac')).status).toBe(200);
    expect((await s.agentRow()).runner).toMatchObject({ machine: 'studio-mac', showInHarness: true });
    expect(on.access_token).toBeTruthy();
  });

  it('turns it on and off from Settings, unless the runner\'s command decides, and shows why it can\'t', async () => {
    const s = await setup();
    const path = `/api/w/${s.ws}/agents/${s.claude.agentId}/runner`;
    const m = await s.machine();
    await ok(path, { method: 'PATCH', token: s.owner, body: { showInHarness: true } });
    expect((await s.agentRow()).runner).toMatchObject({ showInHarness: true, accessLevel: 'auto' });
    expect((await s.poll(m.access_token)).json.showInHarness).toBe(true);
    // The machine says it can't: the sessions still run, and Settings says why.
    await s.poll(m.access_token, { harness: { byCommand: null, note: "~/Desktop on studio-mac isn't trusted yet" } });
    expect((await s.agentRow()).runner).toMatchObject({ showInHarness: true, harnessNote: "~/Desktop on studio-mac isn't trusted yet" });
    // Turned off and on again, it is asked afresh.
    await ok(path, { method: 'PATCH', token: s.owner, body: { showInHarness: false } });
    expect((await s.agentRow()).runner).toMatchObject({ showInHarness: false, harnessNote: null });
    // The command decides over Settings.
    await s.poll(m.access_token, { harness: { byCommand: true, note: null } });
    expect((await s.agentRow()).runner).toMatchObject({ showInHarness: true, harnessByCommand: true });
    expect((await call(path, { method: 'PATCH', token: s.owner, body: {} })).status).toBe(400);
    await invite(s.ws, s.owner, 'maya@acme.test');
    const maya = await signIn('maya@acme.test');
    expect((await call(path, { method: 'PATCH', token: maya, body: { showInHarness: true } })).status).toBe(403);
  });

  it('says on the task that a session started, and how to open it only to the agent\'s person', async () => {
    const s = await withTask({ harness: true });
    const session = { taskId: s.task.id, sessionId: 'f381e72f-ad76-4060-a31a-642f2781f350', resume: 'cd ~/app && claude --resume f381e72f-ad76-4060-a31a-642f2781f350', url: 'https://claude.ai/code/session_01BB71Z3' };
    expect((await s.poll(s.m.access_token, { sessions: [session, { ...session, taskId: 'not-a-task' }] })).status).toBe(200);
    const mine = (await s.activity()).filter((i) => i.type === 'session_started');
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ actor: { id: s.claude.actorId }, payload: { machine: 'studio-mac', sessionId: session.sessionId, resume: session.resume, url: session.url } });
    const theirs = (await s.activity(s.maya)).find((i) => i.type === 'session_started');
    expect(theirs.payload).toEqual({ machine: 'studio-mac' });
    // Told of again (its link came later, or it was picked up again): the same session, with what is new.
    await s.poll(s.m.access_token, { sessions: [{ ...session, url: 'https://claude.ai/code/session_02' }] });
    const again = (await s.activity()).filter((i) => i.type === 'session_started');
    expect(again).toHaveLength(1);
    expect(again[0].payload.url).toBe('https://claude.ai/code/session_02');
    // Twice in one request is one session too.
    await s.poll(s.m.access_token, { sessions: [{ ...session, sessionId: 'third-session', url: null }, { ...session, sessionId: 'third-session', url: 'https://claude.ai/code/session_03' }] });
    expect((await s.activity()).filter((i) => i.type === 'session_started' && i.payload.sessionId === 'third-session').map((i) => i.payload.url)).toEqual(['https://claude.ai/code/session_03']);
    // Only the harness's own link is kept.
    await s.poll(s.m.access_token, { sessions: [{ ...session, sessionId: 'second-session', url: 'javascript:alert(1)' }, { ...session, sessionId: 'fourth-session', url: 'https://evil.test/code/session_04' }] });
    // Nor does one replace a link it had.
    await s.poll(s.m.access_token, { sessions: [{ ...session, url: 'https://evil.test/code/session_05' }] });
    expect((await s.activity()).find((i) => i.payload.sessionId === session.sessionId).payload.url).toBe('https://claude.ai/code/session_02');
    expect((await s.activity()).filter((i) => i.type === 'session_started').slice(-2).map((i) => [i.payload.sessionId, i.payload.url]))
      .toEqual([['second-session', null], ['fourth-session', null]]);
    expect((await s.poll(s.m.access_token, { sessions: [{ ...session, sessionId: '../x' }] })).status).toBe(400);
  });

  it('puts a step a session needs permission for to the agent\'s person on the task, and the session hears their answer', async () => {
    const s = await withTask();
    const session = { sessionId: 'f381e72f-ad76-4060-a31a-642f2781f350', resume: 'cd ~/app && claude --resume f381e72f-ad76-4060-a31a-642f2781f350' };
    const asked = await s.runner('/questions', { taskId: s.task.id, kind: 'write', detail: 'src/features/teams/TeamTab.tsx', session });
    expect(asked.status).toBe(200);
    const id = asked.json.id as string;
    await settle();
    expect(await s.status()).toBe('needs_attention');
    // The task says the session started, then what it asks: the file only to the agent's person, and in no comment.
    const mine = await s.activity();
    expect(mine.map((i) => i.type).slice(-2)).toEqual(['session_started', 'permission_asked']);
    expect(mine.at(-1)).toMatchObject({ actor: { id: s.claude.actorId }, payload: { questionId: id, kind: 'write', detail: 'src/features/teams/TeamTab.tsx', answer: null } });
    expect(mine.at(-1).comment).toBeUndefined();
    const theirs = (await s.activity(s.maya)).find((i) => i.type === 'permission_asked');
    expect(theirs.payload).toEqual({ questionId: id, kind: 'write', from: 'in_progress', answer: null });
    const changes = await ok(`/api/w/${s.ws}/tasks/${s.task.ref}`, { token: s.maya });
    expect(JSON.stringify(changes)).not.toContain('TeamTab');
    expect((await ok(`/api/w/${s.ws}/inbox`, { token: s.owner })).some((e: any) => e.reason === 'needs_attention' && e.task?.id === s.task.id)).toBe(true);
    expect((await s.runner(`/questions/${id}`)).json).toEqual({ answer: null });
    // Not Maya's to answer: it runs on the owner's machine. A comment doesn't answer it either.
    expect((await s.answer(id, true, s.maya)).status).toBe(403);
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}/comments`, { token: s.owner, body: { body: 'Which file is that again?' } });
    expect(await s.status()).toBe('needs_attention');
    expect((await s.answer(id, true)).status).toBe(200);
    expect((await s.answer(id, false)).status).toBe(400);
    expect((await s.runner(`/questions/${id}`)).json).toEqual({ answer: 'allow' });
    expect(await s.status()).toBe('in_progress');
    const items = await s.activity();
    expect(items.find((i) => i.type === 'permission_asked').payload.answer).toBe('allow');
    expect(items.find((i) => i.type === 'permission_answered')).toMatchObject({ payload: { questionId: id, answer: 'allow' } });
  });

  it('shows the whole of what it asks, with nothing hidden in it', async () => {
    const s = await withTask();
    const detail = 'git status\nrm -rf build \u202e# done';
    const id = (await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail })).json.id;
    const hand = (await s.activity()).find((i) => i.payload.questionId === id);
    expect(hand.payload.detail).toBe('git status\nrm -rf build \\u{202e}# done');
    expect((await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail: 'x'.repeat(2001) })).status).toBe(400);
  });

  it('takes a plain yes or no in reply as the answer, when it is the hand raised last and nothing else was said', async () => {
    const s = await withTask();
    const comment = (token: string, body: string) => ok(`/api/w/${s.ws}/tasks/${s.task.id}/comments`, { token, body: { body } });
    const first = (await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail: 'npm test' })).json.id;
    await comment(s.owner, 'Yes!');
    expect((await s.runner(`/questions/${first}`)).json).toEqual({ answer: 'allow' });
    expect(await s.status()).toBe('in_progress');
    const second = (await s.runner('/questions', { taskId: s.task.id, kind: 'fetch', detail: 'https://example.com' })).json.id;
    await comment(s.owner, 'no');
    expect((await s.runner(`/questions/${second}`)).json).toEqual({ answer: 'deny' });
    // From someone else, a no is only a comment; and once something else was said, so is the owner's.
    const third = (await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail: 'make deploy' })).json.id;
    await comment(s.maya, 'no');
    await comment(s.owner, 'no');
    expect((await s.runner(`/questions/${third}`)).json).toEqual({ answer: null });
    expect((await s.answer(third, true)).status).toBe(200);
    // A review the agent asks for after a question is the hand a reply goes to: the question waits for its buttons.
    const fourth = (await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail: 'npm publish' })).json.id;
    const { mustTool } = await mcpClient(s.ws, s.claude.token);
    await mustTool('request_review', { taskId: s.task.id, message: 'Ready to publish?' });
    await comment(s.owner, 'ok');
    expect((await s.runner(`/questions/${fourth}`)).json).toEqual({ answer: null });
    expect(await s.status()).toBe('needs_attention');
    expect((await s.answer(fourth, false)).status).toBe(200);
    expect(await s.status()).toBe('in_progress');
  });

  it('keeps a review asked before a question waiting when the question is answered', async () => {
    const s = await withTask();
    const { mustTool } = await mcpClient(s.ws, s.claude.token);
    await mustTool('request_review', { taskId: s.task.id, message: 'Which header style?' });
    const id = (await s.runner('/questions', { taskId: s.task.id, kind: 'write', detail: 'src/a.ts' })).json.id;
    expect((await s.answer(id, true)).status).toBe(200);
    expect(await s.status()).toBe('needs_attention');
    // The person's reply answers the review, and the task goes back to work.
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}/comments`, { token: s.owner, body: { body: 'The bold one.' } });
    expect(await s.status()).toBe('in_progress');
    expect((await s.activity()).some((i) => i.type === 'review_answered')).toBe(true);
  });

  it('ends a question the session stopped waiting for: nobody can answer it, and the task shows it went unanswered', async () => {
    const s = await withTask();
    const id = (await s.runner('/questions', { taskId: s.task.id, kind: 'use', detail: 'mcp__github__create_issue' })).json.id;
    expect((await s.runner(`/questions/${id}`, { expire: true })).json).toEqual({ answer: 'expired' });
    expect(await s.status()).toBe('in_progress');
    expect((await s.answer(id, true)).status).toBe(400);
    const items = await s.activity();
    expect(items.find((i) => i.type === 'permission_asked').payload.answer).toBe('expired');
    // One left open for a day ran out the same way.
    const old = (await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail: 'make deploy' })).json.id;
    advance(25 * 60 * MINUTE);
    expect((await s.answer(old, true)).status).toBe(400);
    expect((await s.activity()).filter((i) => i.type === 'permission_asked').map((i) => i.payload.answer)).toEqual(['expired', 'expired']);
  });

  it('ends the questions of sessions a runner left behind: when it starts again, or the folder is linked again', async () => {
    const s = await withTask();
    const id = (await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail: 'npm test' })).json.id;
    expect((await s.poll(s.m.access_token, { fresh: true })).status).toBe(200);
    expect((await s.activity()).find((i) => i.payload.questionId === id).payload.answer).toBe('expired');
    expect(await s.status()).toBe('in_progress');
    // Linked again: the machine before can't take an answer any more.
    const left = (await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail: 'npm run e2e' })).json.id;
    await s.machine('studio-mac');
    expect((await s.activity()).find((i) => i.payload.questionId === left).payload.answer).toBe('expired');
    expect((await s.answer(left, true)).status).toBe(400);
  });

  it('sends a task back when the machine its question waits on is removed', async () => {
    const s = await withTask();
    const id = (await s.runner('/questions', { taskId: s.task.id, kind: 'run', detail: 'npm test' })).json.id;
    expect(await s.status()).toBe('needs_attention');
    await ok(`/api/w/${s.ws}/agents/${s.claude.agentId}/runner`, { method: 'DELETE', token: s.owner });
    expect(await s.status()).toBe('in_progress');
    expect((await s.activity()).find((i) => i.payload.questionId === id).payload.answer).toBe('expired');
  });

  it('takes a long note about the native harness, cut to fit', async () => {
    const s = await setup();
    const m = await s.machine();
    expect((await s.poll(m.access_token, { harness: { byCommand: null, note: 'x'.repeat(400) } })).status).toBe(200);
    expect((await s.agentRow()).runner.harnessNote).toHaveLength(200);
  });

  it('asks only from the linked machine, about tasks the agent can see, and keeps each machine to its own questions', async () => {
    const s = await withTask();
    expect((await call(`/mcp/${s.ws}/runner/questions`, { body: { taskId: s.task.id, kind: 'write', detail: 'a' } })).status).toBe(401);
    expect((await call(`/mcp/${s.ws}/runner/questions`, { token: s.claude.token, body: { taskId: s.task.id, kind: 'write', detail: 'a' } })).status).toBe(409);
    expect((await s.runner('/questions', { taskId: s.task.id, kind: 'delete', detail: 'a' })).status).toBe(400);
    expect((await s.runner('/questions', { taskId: 'nope', kind: 'write', detail: 'a' })).status).toBe(404);
    const id = (await s.runner('/questions', { taskId: s.task.id, kind: 'write', detail: 'a.txt' })).json.id;
    // The machine that replaces it can't read the one before's questions.
    const next = await s.machine('other-box');
    expect((await call(`/mcp/${s.ws}/runner/questions/${id}`, { token: next.access_token, body: {} })).status).toBe(404);
  });
});
