import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { advance, BASE, bootstrap, call, connectAgent, form, mcpClient, ok, setNow, settle, signIn, T0 } from './helpers';

const MINUTE = 60_000;

/** A workspace with Claude connected, at T0 on a fixed clock. */
async function setup() {
  setNow(T0);
  const base = await bootstrap();
  const claude = await connectAgent(base.ws, base.owner, 'Claude', 'claude');
  const agentRow = async (agentId = claude.agentId) => (await ok(`/api/w/${base.ws}/agents`, { token: base.owner })).find((a: any) => a.id === agentId);
  const code = async (agentId = claude.agentId, token = base.owner) => call(`/api/w/${base.ws}/agents/${agentId}/runner`, { method: 'POST', token, body: {} });
  const pair = (c: string, machine = 'macbook-pro', ws = base.ws) => call(`/mcp/${ws}/runner/pair`, { body: { code: c, machine } });
  const poll = (token: string, body: Record<string, unknown> = {}) => call(`/mcp/${base.ws}/runner/poll`, { token, body });
  /** Claude's machine, signed in. */
  const machine = async (name = 'macbook-pro') => {
    const c = await code();
    expect(c.status, JSON.stringify(c.json)).toBe(201);
    const p = await pair(c.json.code, name);
    expect(p.status, JSON.stringify(p.json)).toBe(200);
    return p.json as { access_token: string; refresh_token: string; client_id: string; mcp_url: string; agent: { name: string } };
  };
  const assign = async (title: string, actorId = claude.actorId) => {
    const t = await ok(`/api/w/${base.ws}/tasks`, { token: base.owner, body: { title, assigneeIds: [actorId] } });
    await settle();
    return t as { id: string; ref: string };
  };
  return { ...base, claude, agentRow, code, pair, poll, machine, assign };
}

async function invite(ws: string, owner: string, email: string) {
  await ok(`/api/w/${ws}/invites`, { token: owner, body: { email, role: 'member' } });
}

describe('starting an agent on your own machine', () => {
  it('signs a machine in with the one-time code, once', async () => {
    const s = await setup();
    expect((await s.agentRow()).runner).toBeNull();
    const c = await s.code();
    expect(c.json.code).toMatch(/^hsp_/);
    // Nothing shows until a machine connects.
    expect((await s.agentRow()).runner).toBeNull();
    const first = await s.pair(c.json.code);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ token_type: 'Bearer', mcp_url: `${BASE}/mcp/${s.ws}`, agent: { name: 'Claude' }, workspace: { slug: s.ws } });
    expect((await s.agentRow()).runner).toMatchObject({ machine: 'macbook-pro', online: true, waiting: false, testedAt: null });
    // The code is used up.
    const again = await s.pair(c.json.code, 'other-box');
    expect(again.status).toBe(400);
    expect((await s.agentRow()).runner.machine).toBe('macbook-pro');
    // The stored code is a hash, and gone after use.
    const row = await env.DB.prepare('SELECT pair_hash FROM agent_runners').first<{ pair_hash: string | null }>();
    expect(row!.pair_hash).toBeNull();
  });

  it('refuses a code that ran out, a wrong one, and one for another workspace', async () => {
    const s = await setup();
    const c = await s.code();
    expect((await s.pair('hsp_nope')).status).toBe(400);
    expect((await s.pair(c.json.code, 'macbook-pro', 'elsewhere')).status).toBe(400);
    advance(16 * MINUTE);
    expect((await s.pair(c.json.code)).status).toBe(400);
    expect((await s.agentRow()).runner).toBeNull();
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
    expect((await s.poll(m.access_token)).json).toEqual({ items: [], through: expect.any(Number) });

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

  it('records what the runner reports: sessions started, the setup test, and failures', async () => {
    const s = await setup();
    const m = await s.machine();
    await s.poll(m.access_token, { test: 'started' });
    expect((await s.agentRow()).runner).toMatchObject({ testStartedAt: T0, testedAt: null });
    await s.poll(m.access_token, { error: 'claude: command not found' });
    expect((await s.agentRow()).runner).toMatchObject({ lastError: 'claude: command not found', failedSince: T0 });
    advance(MINUTE);
    await s.poll(m.access_token, { test: 'ok', started: true });
    expect((await s.agentRow()).runner).toMatchObject({ testedAt: T0 + MINUTE, lastStartedAt: T0 + MINUTE, lastError: null, failedSince: null });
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
    const c = await s.code();
    const paired = await call(`/mcp/${s.ws}/runner/pair`, { body: { code: c.json.code, machine: 'macbook-pro', folder: '~/code/acme' } });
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
    expect((await s.code(mayas.agentId, s.owner)).status).toBe(403);
    // And Maya cannot reach the owner's agent at all.
    expect((await s.code(s.claude.agentId, maya)).status).toBe(403);
    const c = await s.code(mayas.agentId, maya);
    expect(c.status).toBe(201);
    const m = await s.pair(c.json.code);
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
