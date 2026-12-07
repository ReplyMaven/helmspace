import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advance, BASE, bootstrap, call, connectAgent, mcpClient, ok, runScheduled, setNow, settle, signIn, T0 } from './helpers';

const CLAUDE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire';
const CLAUDE_KEY = 'sk-ant-oat01-test-routine-token';
const GROK_URL = 'https://bots.grok.test/routines/rt_42/webhook';
const GROK_KEY = 'grk_test_key_123';

const SECOND = 1000;
const HOUR = 3_600_000;
/** How long an agent has to check in after a wake-up before new work wakes it again. */
const ANSWER_WINDOW = 30 * 60_000;

type Hit = { url: string; headers: Headers; body: any };

/**
 * Stands in for Claude's fire endpoint and a Grok Bot webhook behind globalThis.fetch. Any other outside address
 * refuses the connection, so no test reaches the network.
 */
function links() {
  const real = globalThis.fetch;
  const state = {
    hits: [] as Hit[],
    respond: (_hit: Hit): Response | null => null,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${BASE}/`)) return real(input, init);
    if (!url.startsWith('https://api.anthropic.com/') && !url.startsWith('https://bots.grok.test/')) throw new TypeError('connection refused');
    expect(init?.redirect).toBe('manual');
    const hit = { url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? '{}')) };
    state.hits.push(hit);
    const custom = state.respond(hit);
    if (custom) return custom;
    if (url === CLAUDE_URL) {
      if (hit.headers.get('authorization') !== `Bearer ${CLAUDE_KEY}`) return Response.json({ type: 'error', error: { type: 'authentication_error' } }, { status: 401 });
      const n = state.hits.filter((h) => h.url === CLAUDE_URL).length;
      return Response.json({ type: 'routine_fire', claude_code_session_id: `session_${n}`, claude_code_session_url: `https://claude.ai/code/session_${n}` });
    }
    return hit.headers.get('authorization') === `Bearer ${GROK_KEY}` ? new Response('ok') : new Response('nope', { status: 401 });
  });
  return state;
}

/** Starts at T0 on a fixed clock; tests move it with advance() and setNow(). */
async function setup() {
  setNow(T0);
  const base = await bootstrap();
  const claude = await connectAgent(base.ws, base.owner, 'Claude', 'claude');
  const grok = await connectAgent(base.ws, base.owner, 'Grok', 'grokbot');
  const hook = links();
  const agentRow = async (agentId: string) => (await ok(`/api/w/${base.ws}/agents`, { token: base.owner })).find((a: any) => a.id === agentId);
  const setWakeup = (agentId: string, url: string, key: string) => call(`/api/w/${base.ws}/agents/${agentId}/wakeup`, { method: 'PUT', token: base.owner, body: { url, key } });
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const { client, mustTool } = await mcpClient(base.ws, token);
    try {
      return await mustTool(name, args);
    } finally {
      await client.close();
    }
  };
  /** The owner assigns a new task to `actorId` and every deferred wake-up send finishes. */
  const assign = async (title: string, actorId: string) => {
    await ok(`/api/w/${base.ws}/tasks`, { token: base.owner, body: { title, assigneeIds: [actorId] } });
    await settle();
  };
  const hitsTo = (url: string) => hook.hits.filter((h) => h.url === url);
  const refs = (hit: Hit | undefined) => hit?.body.items.map((i: any) => i.ref);
  const nextAttemptAt = async () => (await env.DB.prepare('SELECT next_attempt_at FROM agent_wakeups').first<{ next_attempt_at: number }>())!.next_attempt_at;
  return { ...base, claude, grok, hook, agentRow, setWakeup, tool, assign, hitsTo, refs, nextAttemptAt };
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('Wake-up links: setting one', () => {
  it('tests a Claude routine link before saving it, and shows the session it started', async () => {
    const { ws, claude, setWakeup, agentRow, hitsTo, owner } = await setup();
    const res = await setWakeup(claude.agentId, CLAUDE_URL, CLAUDE_KEY);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toEqual({ kind: 'claude_routine', sessionUrl: 'https://claude.ai/code/session_1' });

    const [test] = hitsTo(CLAUDE_URL);
    expect(test!.headers.get('anthropic-version')).toBe('2023-06-01');
    expect(test!.headers.get('anthropic-beta')).toBe('experimental-cc-routine-2026-04-01');
    expect(Object.keys(test!.body)).toEqual(['text']);
    expect(test!.body.text).toContain('get_my_work');

    const row = await agentRow(claude.agentId);
    expect(row.wakeup).toMatchObject({
      kind: 'claude_routine', host: 'api.anthropic.com', lastSentAt: T0, lastSessionUrl: 'https://claude.ai/code/session_1', checkedInAt: null, waiting: false, lastError: null,
    });
    const listing = JSON.stringify(await ok(`/api/w/${ws}/agents`, { token: owner }));
    expect(listing).not.toContain(CLAUDE_KEY);
    expect(listing).not.toContain('trig_01');
    const stored = await env.DB.prepare('SELECT key FROM agent_wakeups').first<{ key: string }>();
    expect(stored!.key).not.toContain(CLAUDE_KEY);
  });

  it('takes the key as copied, with or without the Authorization header around it', async () => {
    const { grok, setWakeup, hitsTo } = await setup();
    const res = await setWakeup(grok.agentId, GROK_URL, `  Authorization: Bearer ${GROK_KEY}\n`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.kind).toBe('webhook');
    const [test] = hitsTo(GROK_URL);
    expect(test!.headers.get('authorization')).toBe(`Bearer ${GROK_KEY}`);
    expect(test!.body).toMatchObject({ type: 'helmspace.wake', test: true, items: [], agent: { name: 'Grok' } });
  });

  it('refuses a link that does not start a run, and never saves it', async () => {
    const { claude, setWakeup, agentRow, hook } = await setup();
    const wrong = await setWakeup(claude.agentId, CLAUDE_URL, 'sk-ant-oat01-wrong');
    expect(wrong.status).toBe(400);
    expect(wrong.json.error).toMatchObject({ code: 'invalid', details: { reason: 'key_rejected', status: 401 } });
    expect((await agentRow(claude.agentId)).wakeup).toBeNull();

    hook.respond = () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'paused' } }, { status: 400 });
    expect((await setWakeup(claude.agentId, CLAUDE_URL, CLAUDE_KEY)).json.error).toMatchObject({ code: 'invalid', details: { reason: 'paused', status: 400 } });
    for (const url of ['http://api.anthropic.com/x', 'https://127.0.0.1/hook', 'https://u:p@bots.grok.test/x', 'not a url']) {
      expect((await setWakeup(claude.agentId, url, CLAUDE_KEY)).status, url).toBe(400);
    }
    expect((await setWakeup(claude.agentId, CLAUDE_URL, 'two words')).status).toBe(400);
    expect((await agentRow(claude.agentId)).wakeup).toBeNull();
  });

  it('only the person who connected the agent can set or remove it', async () => {
    const { ws, owner, claude, setWakeup, agentRow, hitsTo } = await setup();
    const path = `/api/w/${ws}/agents/${claude.agentId}/wakeup`;
    // The agent itself has no session for the people API.
    expect((await call(path, { method: 'PUT', token: claude.token, body: { url: CLAUDE_URL, key: CLAUDE_KEY } })).status).toBe(401);
    // A member who did not connect it is not allowed to.
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test' } });
    const maya = await signIn('maya@acme.test');
    expect((await call(path, { method: 'PUT', token: maya, body: { url: CLAUDE_URL, key: CLAUDE_KEY } })).status).toBe(403);
    expect(hitsTo(CLAUDE_URL)).toHaveLength(0);

    await setWakeup(claude.agentId, CLAUDE_URL, CLAUDE_KEY);
    expect((await call(path, { method: 'DELETE', token: maya })).status).toBe(403);
    expect((await agentRow(claude.agentId)).wakeup).not.toBeNull();
    await ok(path, { method: 'DELETE', token: owner });
    expect((await agentRow(claude.agentId)).wakeup).toBeNull();
  });
});

describe('Wake-up links: handing work between agents', () => {
  it('Claude assigns to Grok, Grok is woken; Grok mentions Claude back, Claude is woken', async () => {
    const { ws, claude, grok, setWakeup, tool, hitsTo, agentRow } = await setup();
    await setWakeup(claude.agentId, CLAUDE_URL, CLAUDE_KEY);
    await setWakeup(grok.agentId, GROK_URL, GROK_KEY);
    // Each test run checks in, as the setup instructions ask.
    await tool(claude.token, 'get_my_work');
    await tool(grok.token, 'get_my_work');
    expect((await agentRow(claude.agentId)).wakeup.checkedInAt).toBe(T0);

    advance(SECOND);
    await tool(claude.token, 'create_task', { title: 'Draft the launch thread', assigneeIds: [grok.actorId] });
    await settle();
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    const wake = hitsTo(GROK_URL)[1]!.body;
    expect(wake.items).toEqual([expect.objectContaining({ ref: 'MKT-1', reason: 'assigned', from: 'Claude', url: `${BASE}/w/${ws}/t/MKT-1` })]);
    // Titles and comment text stay out of the call: the run reads them with get_my_work.
    expect(JSON.stringify(wake)).not.toContain('launch thread');
    expect(hitsTo(CLAUDE_URL)).toHaveLength(1);

    advance(SECOND);
    await tool(grok.token, 'get_my_work');
    await tool(grok.token, 'add_comment', { taskId: 'MKT-1', body: `Draft is up, @[actor:${claude.actorId}] can you review?` });
    await settle();
    expect(hitsTo(CLAUDE_URL)).toHaveLength(2);
    // A routine takes text only; the task it is woken for is named in it.
    expect(hitsTo(CLAUDE_URL)[1]!.body.text).toContain('MKT-1');
    expect((await agentRow(claude.agentId)).wakeup.lastSessionUrl).toBe('https://claude.ai/code/session_2');
  });

  it('wakes an agent added under a connection when it is tagged', async () => {
    const { ws, owner, ownerActorId, grok, setWakeup, tool, hitsTo, refs } = await setup();
    const sdr = await ok(`/api/w/${ws}/agents/${grok.agentId}/agents`, { token: owner, body: { name: 'SDR' } }) as { agentId: string; actorId: string };
    await setWakeup(sdr.agentId, GROK_URL, GROK_KEY);
    await tool(grok.token, 'get_my_work', { agent: 'SDR' });
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Find leads', assigneeIds: [ownerActorId] } });

    advance(SECOND);
    await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: owner, body: { body: `@[actor:${sdr.actorId}] can you take this?` } });
    await settle();
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    expect(refs(hitsTo(GROK_URL)[1])).toEqual([task.ref]);
    expect(hitsTo(GROK_URL)[1]!.body.text).toContain('passing agent: "SDR"');
  });

  it('holds an agent assigned to a backlog task until the task is queued, then wakes it', async () => {
    const { ws, owner, ownerActorId, grok, setWakeup, tool, hitsTo, refs } = await setup();
    await setWakeup(grok.agentId, GROK_URL, GROK_KEY);
    await tool(grok.token, 'get_my_work');
    advance(SECOND);
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Plan the launch', status: 'backlog', assigneeIds: [grok.actorId, ownerActorId] } });
    await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: owner, body: { body: 'Some notes for later.' } });
    await settle();
    expect(hitsTo(GROK_URL)).toHaveLength(1);
    const parked = await tool(grok.token, 'get_my_work') as any;
    expect(parked.assigned.map((t: any) => t.ref)).not.toContain(task.ref);
    expect(parked.unread).toHaveLength(0);

    // A mention still reaches it: someone is asking it directly.
    advance(SECOND);
    await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: owner, body: { body: `@[actor:${grok.actorId}] does this need a landing page?` } });
    await settle();
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    advance(SECOND);
    await tool(grok.token, 'get_my_work');

    // Queued: now it hears about the task, as if just assigned.
    advance(SECOND);
    await ok(`/api/w/${ws}/tasks/${task.id}`, { method: 'PATCH', token: owner, body: { status: 'todo' } });
    await settle();
    expect(hitsTo(GROK_URL)).toHaveLength(3);
    expect(refs(hitsTo(GROK_URL)[2])).toEqual([task.ref]);
    expect(hitsTo(GROK_URL)[2]!.body.text).toContain('call start_task on a task before you work it');
    const work = await tool(grok.token, 'get_my_work') as any;
    expect(work.assigned.find((t: any) => t.ref === task.ref)).toMatchObject({ status: 'todo', next: 'Call start_task when you begin it.' });
    expect(work.unread.map((i: any) => i.reason)).toContain('assigned');

    // Parked again before it ran: its waiting item goes quiet with it.
    await ok(`/api/w/${ws}/tasks/${task.id}`, { method: 'PATCH', token: owner, body: { status: 'backlog' } });
    expect((await tool(grok.token, 'get_my_work') as any).unread.filter((i: any) => i.task?.ref === task.ref && i.reason !== 'mentioned')).toEqual([]);

    // Needs attention waits on a person: it does not release the agents. Done, then reopened: they hear it is back.
    advance(SECOND);
    await ok(`/api/w/${ws}/tasks/${task.id}`, { method: 'PATCH', token: owner, body: { status: 'needs_attention' } });
    await settle();
    expect(hitsTo(GROK_URL)).toHaveLength(3);
    await ok(`/api/w/${ws}/tasks/${task.id}`, { method: 'PATCH', token: owner, body: { status: 'done' } });
    advance(ANSWER_WINDOW + SECOND);
    await ok(`/api/w/${ws}/tasks/${task.id}`, { method: 'PATCH', token: owner, body: { status: 'todo' } });
    await settle();
    expect(hitsTo(GROK_URL)).toHaveLength(4);
    expect(refs(hitsTo(GROK_URL)[3])).toContain(task.ref);
  });

  it('never wakes an agent for its own actions', async () => {
    const { grok, setWakeup, tool, hitsTo, agentRow } = await setup();
    await setWakeup(grok.agentId, GROK_URL, GROK_KEY);
    await tool(grok.token, 'get_my_work');
    await tool(grok.token, 'create_task', { title: 'Mine', assigneeIds: [grok.actorId] });
    await settle();
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(1);
    expect((await agentRow(grok.agentId)).wakeup.waiting).toBe(false);
  });

  it('a burst of handoffs starts one run; the next one waits for the agent to check in', async () => {
    const { grok, setWakeup, tool, assign, hitsTo, refs, agentRow } = await setup();
    await setWakeup(grok.agentId, GROK_URL, GROK_KEY);
    await tool(grok.token, 'get_my_work');

    advance(SECOND);
    await assign('One', grok.actorId);
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    advance(SECOND);
    await assign('Two', grok.actorId);
    await assign('Three', grok.actorId);
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    expect((await agentRow(grok.agentId)).wakeup.waiting).toBe(true);

    // The run checks in and sees everything; nothing else is sent for what it saw.
    advance(SECOND);
    await tool(grok.token, 'get_my_work');
    expect((await agentRow(grok.agentId)).wakeup.waiting).toBe(false);
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(2);

    // New work after the check-in wakes it again, for that work only.
    advance(SECOND);
    await assign('Four', grok.actorId);
    expect(hitsTo(GROK_URL)).toHaveLength(3);
    expect(refs(hitsTo(GROK_URL)[2])).toEqual(['MKT-4']);
  });

  it('an agent that never checks in is woken again only after the answer window, with everything it has not seen', async () => {
    const { grok, setWakeup, assign, hitsTo, refs } = await setup();
    // The test wake-up at T0 is never answered.
    await setWakeup(grok.agentId, GROK_URL, GROK_KEY);
    advance(SECOND);
    await assign('Held', grok.actorId);
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(1);

    setNow(T0 + ANSWER_WINDOW - 1);
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(1);
    advance(1);
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    expect(refs(hitsTo(GROK_URL)[1])).toEqual(['MKT-1']);

    // Still no check-in: new work waits out the next window, and that call repeats what was announced before.
    advance(SECOND);
    await assign('Next', grok.actorId);
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    setNow(T0 + 2 * ANSWER_WINDOW);
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(3);
    expect(refs(hitsTo(GROK_URL)[2])).toEqual(['MKT-1', 'MKT-2']);
  });
});

describe('Wake-up links: failures', () => {
  it('shows a rejected key, keeps the work waiting, and recovers once the link works again', async () => {
    const { grok, setWakeup, tool, assign, hitsTo, refs, agentRow, hook, nextAttemptAt } = await setup();
    await setWakeup(grok.agentId, GROK_URL, GROK_KEY);
    await tool(grok.token, 'get_my_work');

    hook.respond = () => new Response('revoked', { status: 401 });
    advance(SECOND);
    const failedAt = T0 + SECOND;
    await assign('Blocked', grok.actorId);
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    expect((await agentRow(grok.agentId)).wakeup).toMatchObject({ lastError: 'key_rejected', failedSince: failedAt, waiting: true });
    // A rejected key is retried hourly.
    expect(await nextAttemptAt()).toBe(failedAt + HOUR);

    hook.respond = () => null;
    setNow(failedAt + HOUR - 1);
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    advance(1);
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(3);
    expect(refs(hitsTo(GROK_URL)[2])).toEqual(['MKT-1']);
    expect((await agentRow(grok.agentId)).wakeup).toMatchObject({ lastError: null, failedSince: null, waiting: false });
  });

  it('waits out an hourly limit without calling it a failure', async () => {
    const { claude, setWakeup, tool, assign, hitsTo, agentRow, hook, nextAttemptAt } = await setup();
    await setWakeup(claude.agentId, CLAUDE_URL, CLAUDE_KEY);
    await tool(claude.token, 'get_my_work');
    hook.respond = () => Response.json({ type: 'error', error: { type: 'rate_limit_error' } }, { status: 429, headers: { 'Retry-After': '1200' } });
    advance(SECOND);
    const limitedAt = T0 + SECOND;
    await assign('Later', claude.actorId);
    expect(hitsTo(CLAUDE_URL)).toHaveLength(2);
    expect((await agentRow(claude.agentId)).wakeup).toMatchObject({ lastError: 'rate_limited', failedSince: null, waiting: true });
    expect(await nextAttemptAt()).toBe(limitedAt + 1_200_000);

    hook.respond = () => null;
    setNow(limitedAt + 1_200_000 - 1);
    await runScheduled();
    expect(hitsTo(CLAUDE_URL)).toHaveLength(2);
    advance(1);
    await runScheduled();
    expect(hitsTo(CLAUDE_URL)).toHaveLength(3);
    expect((await agentRow(claude.agentId)).wakeup).toMatchObject({ lastError: null, waiting: false });
  });

  it('does not wake an agent for a teammate’s mention once it is off the task', async () => {
    const { ws, owner, grok, setWakeup, tool, assign, hitsTo, hook, nextAttemptAt } = await setup();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test' } });
    const maya = await signIn('maya@acme.test');
    await setWakeup(grok.agentId, GROK_URL, GROK_KEY);
    await tool(grok.token, 'get_my_work');
    advance(SECOND);
    await assign('Launch thread', grok.actorId);
    expect(hitsTo(GROK_URL)).toHaveLength(2);
    advance(SECOND);
    await tool(grok.token, 'get_my_work');
    // Maya's mention fails to go out; the owner takes the agent off the task before the retry.
    hook.respond = () => new Response('down', { status: 503 });
    advance(SECOND);
    await ok(`/api/w/${ws}/tasks/MKT-1/comments`, { token: maya, body: { body: `@[actor:${grok.actorId}] can you review?` } });
    await settle();
    expect(hitsTo(GROK_URL)).toHaveLength(3);
    hook.respond = () => null;
    await ok(`/api/w/${ws}/tasks/MKT-1/unassign`, { token: owner, body: { actorIds: [grok.actorId] } });
    setNow(await nextAttemptAt());
    await runScheduled();
    expect(hitsTo(GROK_URL)).toHaveLength(3);
  });

  it('a revoked agent loses its wake-up link', async () => {
    const { ws, owner, claude, setWakeup } = await setup();
    await setWakeup(claude.agentId, CLAUDE_URL, CLAUDE_KEY);
    await ok(`/api/w/${ws}/agents/${claude.agentId}`, { method: 'DELETE', token: owner });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM agent_wakeups').first<any>()).n).toBe(0);
  });

  it('removing a person deletes the wake-up links of the agents they connected', async () => {
    const { ws, owner, claude, setWakeup } = await setup();
    await setWakeup(claude.agentId, CLAUDE_URL, CLAUDE_KEY);
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    const sam = await signIn('sam@acme.test', 'Sam Ortiz');
    const samGrok = await connectAgent(ws, sam, 'Grok', 'grokbot');
    const added = await ok(`/api/w/${ws}/agents/${samGrok.agentId}/agents`, { token: sam, body: { name: 'SDR' } }) as { agentId: string };
    for (const id of [samGrok.agentId, added.agentId]) await ok(`/api/w/${ws}/agents/${id}/wakeup`, { method: 'PUT', token: sam, body: { url: GROK_URL, key: GROK_KEY } });

    const samId = (await ok('/api/me', { token: sam })).user.id as string;
    await ok(`/api/w/${ws}/members/${samId}`, { method: 'DELETE', token: owner });
    const left = await env.DB.prepare('SELECT agent_id FROM agent_wakeups').all<{ agent_id: string }>();
    expect(left.results.map((r) => r.agent_id)).toEqual([claude.agentId]);
  });
});
