import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { auth, Client, StreamableHTTPClientTransport, type OAuthClientProvider } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  advance, authorizeParams, BASE, bootstrap, call, connectAgent, consentPage, COOKIE, exchangeCode, form, lastCode, mcpClient, ok, pkce, REDIRECT, registerClient, sessionFrom, setNow, submitConsent, T0,
} from './helpers';

const selfFetch = (input: string | URL | Request, init?: RequestInit) => SELF.fetch(input instanceof Request ? input : String(input), init);

/** What a real MCP app keeps between steps. */
class AppProvider implements OAuthClientProvider {
  info: any;
  saved: any;
  verifier = '';
  authUrl?: URL;
  get redirectUrl() {
    return REDIRECT;
  }
  get clientMetadata() {
    return { redirect_uris: [REDIRECT], client_name: 'Claude', token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
  }
  state() {
    return 'app-state';
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(i: any) {
    this.info = i;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(t: any) {
    this.saved = t;
  }
  redirectToAuthorization(u: URL) {
    this.authUrl = u;
  }
  saveCodeVerifier(v: string) {
    this.verifier = v;
  }
  codeVerifier() {
    return this.verifier;
  }
}

afterEach(() => vi.restoreAllMocks());

const WITH_SCHEDULES = 'tasks:read tasks:write comments:write files:write schedules:write';

/** Connects a new agent (or reconnects one with `assignee`) for an app that asks for `scope`. */
async function connectAsking(ws: string, session: string, scope: string, choice: Record<string, string>) {
  const client = await registerClient('Planner');
  const { verifier, challenge } = await pkce();
  const consent = await submitConsent(session, authorizeParams(ws, client.client_id, challenge, { scope }), { assignee: 'new', name: 'Planner', app: 'other', ...choice });
  const tokens = await exchangeCode(client.client_id, new URL(consent.location!).searchParams.get('code')!, verifier);
  expect(tokens.status, tokens.text).toBe(200);
  return tokens.json as { access_token: string; refresh_token: string };
}

describe('OAuth: discovery', () => {
  it('points an unauthenticated MCP request at the metadata', async () => {
    const { ws } = await bootstrap();
    const res = await call(`/mcp/${ws}`, { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(res.status).toBe(401);
    const challenge = res.headers.get('WWW-Authenticate')!;
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp/${ws}"`);
    const prm = await ok(`/.well-known/oauth-protected-resource/mcp/${ws}`);
    expect(prm.resource).toBe(`${BASE}/mcp/${ws}`);
    expect(prm.authorization_servers).toEqual([BASE]);
    const as = await ok('/.well-known/oauth-authorization-server');
    expect(as.issuer).toBe(BASE);
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    expect(as.client_id_metadata_document_supported).toBe(true);
    expect(as.authorization_response_iss_parameter_supported).toBe(true);
  });
});

describe('OAuth: connecting', () => {
  it('works end to end with the MCP SDK client', async () => {
    const { ws, owner } = await bootstrap();
    const serverUrl = new URL(`${BASE}/mcp/${ws}`);
    const app = new AppProvider();
    expect(await auth(app, { serverUrl, fetchFn: selfFetch })).toBe('REDIRECT');
    expect(app.info.client_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(app.authUrl!.searchParams.get('resource')).toBe(serverUrl.toString());

    // The person connects it as a new assignee on the consent screen.
    const params = Object.fromEntries(app.authUrl!.searchParams);
    const done = await submitConsent(owner, params, { assignee: 'new', name: 'Claude', app: 'claude' });
    expect(done.status).toBe(303);
    const back = new URL(done.location!);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('app-state');

    expect(await auth(app, { serverUrl, fetchFn: selfFetch, authorizationCode: back.searchParams.get('code')!, iss: back.searchParams.get('iss')! })).toBe('AUTHORIZED');
    const client = new Client({ name: 'claude', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: app, fetch: selfFetch }));
    const res: any = await client.callTool({ name: 'get_my_work', arguments: {} });
    expect(res.isError).toBeFalsy();
    const agents = await ok(`/api/w/${ws}/agents`, { token: owner });
    expect(agents.map((a: any) => [a.display_name, a.app])).toEqual([['Claude', 'claude']]);
  });

  it('asks the person to sign in first, then returns to the consent screen', async () => {
    const { ws } = await bootstrap();
    const client = await registerClient();
    const { challenge } = await pkce();
    const params = authorizeParams(ws, client.client_id, challenge);
    const anon = await SELF.fetch(`${BASE}/oauth/authorize?${new URLSearchParams(params)}`);
    const html = await anon.text();
    // These pages post back to themselves. Under no-referrer, browsers send `Origin: null` on those posts and the
    // same-origin check refuses every one of them, so the policy must keep the origin.
    expect(anon.headers.get('Referrer-Policy')).toBe('same-origin');
    expect(html).not.toContain('content="no-referrer"');
    const next = /name="next" value="([^"]+)"/.exec(html)![1]!.replace(/&amp;/g, '&');
    expect(next.startsWith('/oauth/authorize?')).toBe(true);

    await form('/oauth/signin/code', { next, email: 'owner@acme.test' });
    const code = lastCode('owner@acme.test');
    const signed = await form('/oauth/signin/verify', { next, email: 'owner@acme.test', code });
    expect(signed.status).toBe(303);
    expect(signed.headers.get('Location')).toBe(next);
    const session = sessionFrom(signed.headers);
    expect((await consentPage(session, params)).csrf).toBeTruthy();

    // An outside redirect target is ignored.
    const evil = await form('/oauth/signin/verify', { next: 'https://evil.example/', email: 'owner@acme.test', code: '000000' });
    expect(evil.headers.get('Location')).toBeNull();
  });

  it('cancelling returns access_denied to the app', async () => {
    const { ws, owner } = await bootstrap();
    const client = await registerClient();
    const { challenge } = await pkce();
    const params = authorizeParams(ws, client.client_id, challenge);
    const page = await consentPage(owner, params);
    const res = await form('/oauth/authorize', { ...params, workspace: ws, csrf: page.csrf!, action: 'deny' }, { Cookie: `${COOKIE}=${owner}` });
    const back = new URL(res.headers.get('Location')!);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe('st-1');
    expect(await ok(`/api/w/${ws}/agents`, { token: owner })).toHaveLength(0);
  });

  it('rejects a consent form that was not issued to this session', async () => {
    const { ws, owner } = await bootstrap();
    const client = await registerClient();
    const { challenge } = await pkce();
    const params = authorizeParams(ws, client.client_id, challenge);
    const res = await form('/oauth/authorize', { ...params, workspace: ws, csrf: 'forged', action: 'approve', assignee: 'new', name: 'X' }, { Cookie: `${COOKIE}=${owner}` });
    expect(res.status).toBe(403);
    expect(await ok(`/api/w/${ws}/agents`, { token: owner })).toHaveLength(0);
  });

  it('validates the request before trusting the redirect', async () => {
    const { ws, owner } = await bootstrap();
    const client = await registerClient();
    const { challenge } = await pkce();
    const wrong = await consentPage(owner, authorizeParams(ws, client.client_id, challenge, { redirect_uri: 'https://evil.example/cb' }));
    expect(wrong.status).toBe(400);
    expect(wrong.location).toBeNull();
    const unknown = await consentPage(owner, authorizeParams(ws, 'nope', challenge));
    expect(unknown.status).toBe(400);
    // Loopback redirects may use another port.
    const port = await consentPage(owner, authorizeParams(ws, client.client_id, challenge, { redirect_uri: 'http://localhost:9999/callback' }));
    expect(port.status).toBe(200);
    // Once the redirect is trusted, the error is offered as a link back to the app, never an automatic redirect.
    const backLink = (html: string) => new URL(/href="([^"]+)">Back to the app/.exec(html)![1]!.replace(/&amp;/g, '&'));
    const noPkce = await consentPage(owner, { ...authorizeParams(ws, client.client_id, challenge), code_challenge_method: 'plain' });
    expect(noPkce.location).toBeNull();
    expect(backLink(noPkce.html).searchParams.get('error')).toBe('invalid_request');
    const otherWs = await consentPage(owner, authorizeParams(ws, client.client_id, challenge, { resource: 'https://elsewhere.example/mcp/x' }));
    expect(backLink(otherWs.html).searchParams.get('error')).toBe('invalid_target');
    // Registration refuses unsafe redirect URIs.
    expect((await call('/oauth/register', { body: { redirect_uris: ['http://evil.example/cb'] } })).json.error).toBe('invalid_redirect_uri');
    expect((await call('/oauth/register', { body: { redirect_uris: ['javascript:alert(1)'] } })).json.error).toBe('invalid_redirect_uri');
  });

  it('only admins connect agents when members are not allowed to', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/settings`, { method: 'PATCH', token: owner, body: { membersCanConnectAgents: false } });
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test' } });
    await ok('/api/auth/code', { body: { email: 'maya@acme.test' } });
    const res = await call('/api/auth/verify', { body: { email: 'maya@acme.test', code: lastCode('maya@acme.test') } });
    const maya = sessionFrom(res.headers);
    const client = await registerClient();
    const { challenge } = await pkce();
    const page = await consentPage(maya, authorizeParams(ws, client.client_id, challenge));
    expect(page.status).toBe(403);
  });
});

describe('OAuth: tokens', () => {
  it('codes are single use; a replay revokes what the code issued', async () => {
    const { ws, owner } = await bootstrap();
    const client = await registerClient();
    const { verifier, challenge } = await pkce();
    const params = authorizeParams(ws, client.client_id, challenge);
    const back = new URL((await submitConsent(owner, params, { assignee: 'new', name: 'Claude', app: 'claude' })).location!);
    const code = back.searchParams.get('code')!;
    expect((await exchangeCode(client.client_id, code, 'x'.repeat(43))).json.error).toBe('invalid_grant');
    const first = await exchangeCode(client.client_id, code, verifier);
    expect(first.status).toBe(200);
    expect(first.json.token_type).toBe('Bearer');
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    const { mustTool } = await mcpClient(ws, first.json.access_token);
    await mustTool('get_my_work');
    const replay = await exchangeCode(client.client_id, code, verifier);
    expect(replay.json.error).toBe('invalid_grant');
    expect((await call(`/mcp/${ws}`, { token: first.json.access_token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(401);
  });

  it('rotates refresh tokens, answers a quick retry with the same tokens, and revokes when an old one comes back', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const refresh = (t: string, clientId = agent.clientId) => form('/oauth/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: t });
    const mcp = (t: string) => call(`/mcp/${ws}`, { token: t, headers: { Accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    const age = () => env.DB.prepare('UPDATE oauth_grants SET rotated_at = rotated_at - 60000').run();
    const r1 = await refresh(agent.refreshToken);
    expect(r1.status).toBe(200);
    expect(r1.json.refresh_token).not.toBe(agent.refreshToken);
    expect((await mcp(agent.token)).status).toBe(401);
    // Another client cannot use it.
    const other = await registerClient('Other');
    expect((await refresh(r1.json.refresh_token, other.client_id)).json.error).toBe('invalid_grant');
    // The app lost the response and retries with the old token right away: it gets the very same tokens.
    const retry = await refresh(agent.refreshToken);
    expect(retry.json).toEqual(r1.json);
    expect((await mcp(r1.json.access_token)).status).toBe(200);
    // Parallel refreshes of the same token both get the winner's response.
    const [a, b] = await Promise.all([refresh(r1.json.refresh_token), refresh(r1.json.refresh_token)]);
    expect(a.status, a.text).toBe(200);
    expect(b.json).toEqual(a.json);
    // Long after a rotation an old token comes back: someone copied it. The connection is revoked.
    await age();
    expect((await refresh(r1.json.refresh_token)).json.error).toBe('invalid_grant');
    expect((await mcp(a.json.access_token)).status).toBe(401);
    expect((await refresh(a.json.refresh_token)).json.error).toBe('invalid_grant');
  });

  it('revokes when a token older than the last rotation comes back, even inside the retry window', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const refresh = (t: string) => form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: t });
    const r1 = await refresh(agent.refreshToken);
    const r2 = await refresh(r1.json.refresh_token);
    expect(r2.status).toBe(200);
    // R0 is two rotations old: only a copy could send it now.
    expect((await refresh(agent.refreshToken)).json.error).toBe('invalid_grant');
    expect((await refresh(r2.json.refresh_token)).json.error).toBe('invalid_grant');
  });

  it('narrows scopes for one access token only', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const narrow = await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: agent.refreshToken, scope: 'tasks:read' });
    expect(narrow.json.scope).toBe('tasks:read');
    const { tool } = await mcpClient(ws, narrow.json.access_token);
    expect((await tool('create_task', { title: 'Nope' })).isError).toBe(true);
    const full = await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: narrow.json.refresh_token });
    expect(full.json.scope).toContain('tasks:write');
    expect((await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: full.json.refresh_token, scope: 'tasks:read schedules:write' })).json.error).toBe('invalid_scope');
  });

  it('revokes on request and when the agent is removed', async () => {
    const { ws, owner } = await bootstrap();
    const a = await connectAgent(ws, owner, 'Claude');
    expect((await form('/oauth/revoke', { client_id: a.clientId, token: a.token })).status).toBe(200);
    expect((await call(`/mcp/${ws}`, { token: a.token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(401);
    const b = await connectAgent(ws, owner, 'Muse', 'muse');
    await ok(`/api/w/${ws}/agents/${b.agentId}`, { method: 'DELETE', token: owner });
    expect((await form('/oauth/token', { grant_type: 'refresh_token', client_id: b.clientId, refresh_token: b.refreshToken })).json.error).toBe('invalid_grant');
  });

  it('requires the secret for confidential clients', async () => {
    const { ws, owner } = await bootstrap();
    const client = await registerClient('Grok Bot', { token_endpoint_auth_method: 'client_secret_basic' });
    expect(client.client_secret).toMatch(/^\w+_[\w-]{43}$/);
    const { verifier, challenge } = await pkce();
    const back = new URL((await submitConsent(owner, authorizeParams(ws, client.client_id, challenge), { assignee: 'new', name: 'Research desk', app: 'grokbot' })).location!);
    const code = back.searchParams.get('code')!;
    const noSecret = await exchangeCode(client.client_id, code, verifier);
    expect(noSecret.status).toBe(401);
    const basic = `Basic ${btoa(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret!)}`)}`;
    const res = await form('/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }, { Authorization: basic });
    expect(res.status).toBe(200);
  });

  it('grants scheduled tasks only when the app asks and the person ticks it', async () => {
    const { ws, owner } = await bootstrap();
    const without = await connectAgent(ws, owner, 'Claude');
    expect((await (await mcpClient(ws, without.token)).tool('create_schedule', { title: 'x', rrule: 'FREQ=DAILY' })).text).toContain('schedules:write');
    const unasked = await connectAgent(ws, owner, 'Muse', 'muse', { schedules: true });
    expect((await (await mcpClient(ws, unasked.token)).tool('create_schedule', { title: 'x', rrule: 'FREQ=DAILY' })).text).toContain('schedules:write');
    const withIt = await connectAsking(ws, owner, WITH_SCHEDULES, { schedules: 'on' });
    await (await mcpClient(ws, withIt.access_token)).mustTool('create_schedule', { title: 'Weekly roundup', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0' });
  });

  it("narrowing an agent's scopes on reconnect also narrows its older connections", async () => {
    const { ws, owner } = await bootstrap();
    const first = await connectAsking(ws, owner, WITH_SCHEDULES, { schedules: 'on' });
    const schedule = async () => (await mcpClient(ws, first.access_token)).tool('create_schedule', { title: 'Digest', rrule: 'FREQ=DAILY' });
    expect((await schedule()).isError).toBe(false);
    const [agent] = await ok(`/api/w/${ws}/agents`, { token: owner });
    await connectAsking(ws, owner, WITH_SCHEDULES, { assignee: agent.id });
    expect((await schedule()).text).toContain('schedules:write');
  });
});

describe('OAuth: client metadata documents', () => {
  it('uses an https client_id as the app identity', async () => {
    const { ws, owner } = await bootstrap();
    const clientId = 'https://claude.example/oauth/client.json';
    const real = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input instanceof Request ? input.url : input) === clientId) {
        return new Response(JSON.stringify({ client_id: clientId, client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }), { headers: { 'Content-Type': 'application/json' } });
      }
      return real(input, init);
    });
    const { verifier, challenge } = await pkce();
    const params = authorizeParams(ws, clientId, challenge);
    const back = new URL((await submitConsent(owner, params, { assignee: 'new', name: 'Claude', app: 'claude' })).location!);
    const tokens = await exchangeCode(clientId, back.searchParams.get('code')!, verifier);
    expect(tokens.status).toBe(200);
    expect(spy).toHaveBeenCalled();

    // An hour later the app's host is down: refreshing still works from the cached document.
    await env.DB.prepare('UPDATE oauth_clients SET fetched_at = fetched_at - 7200000').run();
    spy.mockImplementation(async () => new Response('down', { status: 503 }));
    const refreshed = await form('/oauth/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.json.refresh_token });
    expect(refreshed.status, refreshed.text).toBe(200);

    // A document that claims another client_id is refused.
    spy.mockImplementation(async () => new Response(JSON.stringify({ client_id: 'https://other.example/c.json', redirect_uris: [REDIRECT] })));
    const bad = await consentPage(owner, authorizeParams(ws, 'https://claude.example/other.json', challenge));
    expect(bad.status).toBe(400);
  });
});

describe('OAuth: hardening', () => {
  it('refuses redirect URIs that carry a user name or open another app', async () => {
    for (const uri of ['https://user:pass@app.example/cb', 'mailto:someone@example.com', 'intent://cb#Intent;end']) {
      const r = await call('/oauth/register', { body: { redirect_uris: [uri], client_name: 'X', token_endpoint_auth_method: 'none' } });
      expect(r.status, uri).toBe(400);
    }
  });

  it('refuses a refresh that names another resource', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const r = await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: agent.refreshToken, resource: `${BASE}/mcp/someone-else` });
    expect(r.json.error).toBe('invalid_target');
  });

  it('lets a consent page be submitted for an hour, not for the rest of the session', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    const client = await registerClient();
    const { challenge } = await pkce();
    const params = authorizeParams(ws, client.client_id, challenge);
    const page = await consentPage(owner, params);
    advance(2 * 60 * 60_000);
    const late = await form('/oauth/authorize', { ...params, workspace: ws, csrf: page.csrf!, action: 'approve', assignee: 'new', name: 'Late' }, { Cookie: `${COOKIE}=${owner}` });
    expect(late.status).toBe(403);
    expect(late.text).toContain('This page expired');
  });

  it('counts only failed token calls against an address, and says when to come back', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const from = { 'CF-Connecting-IP': '198.51.100.7' };
    let last = await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: agent.refreshToken }, from);
    expect(last.status).toBe(200);
    for (let i = 0; i < 61; i++) last = await form('/oauth/token', { grant_type: 'refresh_token', client_id: agent.clientId, refresh_token: 'hsr_wrong' }, from);
    expect([last.status, last.headers.get('Retry-After')]).toEqual([429, '60']);
  });

  it('lets an agent change only the schedules it made', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAsking(ws, owner, WITH_SCHEDULES, { schedules: 'on' });
    const mcp = await mcpClient(ws, agent.access_token);
    const theirs = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Owner digest', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0' } });
    for (const [tool, args] of [['update_schedule', { scheduleId: theirs.id, title: 'Rewritten' }], ['delete_schedule', { scheduleId: theirs.id }]] as const) {
      const r = await mcp.tool(tool, args);
      expect(r.isError, tool).toBe(true);
      expect(r.text).toMatch(/only change schedules they created/);
    }
    const own = await mcp.mustTool('create_schedule', { title: 'Mine', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' });
    await mcp.mustTool('update_schedule', { scheduleId: own.id, title: 'Mine, renamed' });
    await mcp.mustTool('delete_schedule', { scheduleId: own.id });
  });
});
