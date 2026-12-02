import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { sentMail } from '../src';
import { bootstrap, call, connectAgent, COOKIE, lastCode, mcpClient, ok, sessionFrom, settle } from './helpers';

describe('people', () => {
  it('invites a member who signs in with an emailed code', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test' } });
    await settle();
    expect(sentMail.map((m) => m.to)).toEqual(['maya@acme.test']);
    await ok('/api/auth/code', { body: { email: 'maya@acme.test' } });
    const code = lastCode('maya@acme.test')!;
    expect((await call('/api/auth/verify', { body: { email: 'maya@acme.test', code: '000000' === code ? '111111' : '000000' } })).status).toBe(401);
    const sessionToken = sessionFrom((await call('/api/auth/verify', { body: { email: 'maya@acme.test', code, name: 'Maya' } })).headers);
    const me = await ok('/api/me', { token: sessionToken });
    expect(me.workspaces.map((w: any) => [w.slug, w.role])).toEqual([[ws, 'member']]);
    const actors = await ok(`/api/w/${ws}/actors`, { token: sessionToken });
    expect(actors.map((a: any) => a.name).sort()).toEqual(['Maya', 'Olivia']);
  });

  it('does not email strangers and does not reveal whether they exist', async () => {
    await bootstrap();
    expect((await call('/api/auth/code', { body: { email: 'stranger@x.test' } })).status).toBe(200);
    await settle();
    expect(sentMail).toEqual([]);
  });

  it('suspends agents when the member who connected them leaves', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'leo@acme.test' } });
    await ok('/api/auth/code', { body: { email: 'leo@acme.test' } });
    const leo = sessionFrom((await call('/api/auth/verify', { body: { email: 'leo@acme.test', code: lastCode('leo@acme.test') } })).headers);
    const agent = await connectAgent(ws, leo, 'Leo’s Claude');
    const { mustTool } = await mcpClient(ws, agent.token);
    await mustTool('get_my_work');
    const leoId = (await ok(`/api/w/${ws}/members`, { token: owner })).find((m: any) => m.email === 'leo@acme.test').id;
    await ok(`/api/w/${ws}/members/${leoId}`, { method: 'DELETE', token: owner });
    const gone = await call(`/mcp/${ws}`, { token: agent.token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(gone.status).toBe(401);
    expect(gone.headers.get('WWW-Authenticate')).toContain('error="invalid_token"');
    expect((await ok(`/api/w/${ws}/actors`, { token: owner })).map((a: any) => a.name)).toEqual(['Olivia']);
  });

  it('reconnecting reuses the same agent instead of creating a duplicate', async () => {
    const { ws, owner } = await bootstrap();
    const first = await connectAgent(ws, owner, 'Claude');
    const again = await connectAgent(ws, owner, 'Claude', 'claude', { assignee: first.agentId });
    expect(again.actorId).toBe(first.actorId);
    expect((await ok(`/api/w/${ws}/agents`, { token: owner })).length).toBe(1);
    const { mustTool } = await mcpClient(ws, again.token);
    expect((await mustTool('list_actors')).items.length).toBe(2);
  });
});

describe('realtime', () => {
  it('nudges connected apps after a change', async () => {
    const { ws, owner } = await bootstrap();
    const res = await SELF.fetch(`https://helmspace.test/api/w/${ws}/realtime`, { headers: { Upgrade: 'websocket', Cookie: `${COOKIE}=${owner}` } });
    expect(res.status).toBe(101);
    const socket = res.webSocket!;
    socket.accept();
    const got = new Promise<any>((resolve) => socket.addEventListener('message', (e) => resolve(JSON.parse(e.data as string))));
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Live' } });
    const nudge = await got;
    expect(Object.keys(nudge)).toEqual(['cursor']);
    expect(nudge.cursor).toBeGreaterThan(0);
    socket.close();
  });
});
