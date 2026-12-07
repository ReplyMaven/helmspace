import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testing } from '../src';
import { advance, bootstrap, call, connectAgent, ok, runScheduled, setNow, settle, signIn, T0 } from './helpers';

const HOOK = 'https://receiver.test/mcp-events/cb_1';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

/** A fresh whsec_ secret, like ChatGPT generates. */
function newSecret(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return `whsec_${btoa(s)}`;
}

/** Standard Webhooks verification, written independently of the server code. */
async function verifies(secret: string, id: string, ts: string, body: string, header: string): Promise<boolean> {
  const raw = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  const expected = btoa(String.fromCharCode(...mac));
  return header.split(' ').some((part) => part === `v1,${expected}`);
}

type Received = { id: string; subscriptionId: string; body: any; secretOk: boolean };

/** A webhook receiver behind globalThis.fetch: echoes challenges, records events and control envelopes, and can be told to fail. */
function receiver() {
  const real = globalThis.fetch;
  const state = {
    secrets: [] as string[],
    events: [] as Received[],
    controls: [] as Received[],
    challenges: 0,
    respond: (_body: any): Response | null => null,
    respondChallenge: (): Response | null => null,
    echo: true,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://receiver.test/')) return real(input, init);
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? '');
    const id = headers.get('webhook-id') ?? '';
    const ts = headers.get('webhook-timestamp') ?? '';
    const sig = headers.get('webhook-signature') ?? '';
    let secretOk = false;
    for (const s of state.secrets) if (await verifies(s, id, ts, body, sig)) secretOk = true;
    expect(init?.redirect).toBe('manual');
    // Signed at the server's (pinned) clock.
    expect(ts).toBe(String(Math.floor(testing.now! / 1000)));
    const parsed = JSON.parse(body);
    if (parsed.type === 'verification') {
      state.challenges++;
      expect(id).toMatch(/^msg_verification_[A-Za-z0-9_-]+$/);
      const custom = state.respondChallenge();
      if (custom) return custom;
      if (!secretOk) return new Response('bad signature', { status: 401 });
      return Response.json({ challenge: state.echo ? parsed.challenge : 'wrong' });
    }
    const got = { id, subscriptionId: headers.get('X-MCP-Subscription-Id') ?? '', body: parsed, secretOk };
    // A body with a top-level type is a control envelope (terminated, gap), not an event.
    if (typeof parsed.type === 'string') {
      state.controls.push(got);
      return new Response(null, { status: 204 });
    }
    const custom = state.respond(parsed);
    if (custom) return custom;
    state.events.push(got);
    return new Response(null, { status: 204 });
  });
  return state;
}

/** One JSON-RPC call to the MCP endpoint, as an app would make it. `overrides` replaces default headers; null removes one. */
async function rpc(ws: string, token: string, method: string, params: Record<string, unknown> = {}, modern = false, overrides: Record<string, string | null> = {}) {
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'chatgpt-test', version: '1' } };
  const headers: Record<string, string> = { Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': modern ? '2026-07-28' : '2025-06-18' };
  if (modern) {
    headers['Mcp-Method'] = method;
    if (typeof params.name === 'string') headers['Mcp-Name'] = params.name;
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null) delete headers[k];
    else headers[k] = v;
  }
  const res = await call(`/mcp/${ws}`, { token, headers, body: { jsonrpc: '2.0', id: 1, method, params: modern ? { ...params, _meta: meta } : params } });
  const text = typeof res.json === 'string' ? res.json : JSON.stringify(res.json);
  const data = /^data: (.*)$/m.exec(text);
  return { status: res.status, ...(data ? JSON.parse(data[1]!) : res.json) } as { status: number; result?: any; error?: { code: number; message: string; data?: any } };
}

const subscriptionCount = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM event_subscriptions').first<any>()).n as number;
/** The one delivery not yet delivered (each test that reads it has at most one). */
const delivery = () => env.DB.prepare("SELECT status, attempts, next_attempt_at, last_status FROM event_deliveries WHERE status != 'delivered'").first<any>();

/** A workspace on the pinned clock (T0), an agent, and its webhook receiver. */
async function setup() {
  setNow(T0);
  const base = await bootstrap();
  const agent = await connectAgent(base.ws, base.owner, 'Writer', 'dots');
  const hook = receiver();
  const subscribe = async (name = 'task.assigned', args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
    const secret = (extra.secret as string) ?? newSecret();
    if (!hook.secrets.includes(secret)) hook.secrets.push(secret);
    return { secret, res: await rpc(base.ws, agent.token, 'events/subscribe', { name, arguments: args, delivery: { mode: 'webhook', url: HOOK, secret }, cursor: null, ...extra }) };
  };
  const assign = (title: string, extra: Record<string, unknown> = {}) =>
    ok(`/api/w/${base.ws}/tasks`, { token: base.owner, body: { title, assigneeIds: [agent.actorId], ...extra } });
  return { ...base, agent, hook, subscribe, assign };
}

beforeEach(() => vi.restoreAllMocks());
// Deliveries a test left deferred go to its own receiver, not the network.
afterEach(async () => {
  await settle();
  vi.restoreAllMocks();
});

describe('MCP Events: discovery', () => {
  it('advertises events on initialize and server/discover, and lists the catalog', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Writer', 'dots');
    const init = await rpc(ws, agent.token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'chatgpt-test', version: '1' } });
    expect(init.result.capabilities.events).toEqual({});
    expect(init.result.capabilities.extensions['io.modelcontextprotocol/events']).toEqual({});
    const discover = await rpc(ws, agent.token, 'server/discover', {}, true);
    expect(discover.result.capabilities.events).toEqual({});
    expect(discover.result.capabilities.extensions['io.modelcontextprotocol/events']).toEqual({});

    for (const modern of [false, true]) {
      const list = await rpc(ws, agent.token, 'events/list', {}, modern);
      expect(list.result.events.map((e: any) => e.name)).toEqual(['task.assigned', 'task.mentioned', 'task.commented', 'review.answered']);
      const assigned = list.result.events[0];
      expect(assigned.delivery).toEqual(['webhook']);
      expect(assigned.inputSchema.properties.projectId.type).toBe('string');
      expect(assigned.payloadSchema.required).toContain('ref');
    }
  });
});

describe('MCP Events: webhook delivery', () => {
  it.each([
    { protocol: '2025-06-18', modern: false, mode: { mode: 'webhook' } },
    // The spec's examples send { url, secret } only: no mode means webhook.
    { protocol: '2026-07-28, delivery without a mode', modern: true, mode: {} },
  ])('verifies the callback, then delivers a signed event when a task is assigned ($protocol)', async ({ modern, mode }) => {
    const { ws, ownerActorId, agent, hook, assign } = await setup();
    const secret = newSecret();
    hook.secrets.push(secret);
    const res = await rpc(ws, agent.token, 'events/subscribe', { name: 'task.assigned', arguments: {}, delivery: { ...mode, url: HOOK, secret }, cursor: null }, modern);
    expect(res.error).toBeUndefined();
    expect(res.result).toMatchObject({ id: expect.stringMatching(/^sub_[0-9a-f]{32}$/), refreshBefore: iso(T0 + DAY), cursor: null, truncated: false });
    expect(hook.challenges).toBe(1);

    const task = await assign('Write the launch post');
    await settle();
    expect(hook.events).toHaveLength(1);
    const [got] = hook.events;
    expect(got!.secretOk).toBe(true);
    expect(got!.subscriptionId).toBe(res.result.id);
    expect(got!.id).toMatch(/^evt_[0-9a-f]{32}$/);
    expect(got!.body).toEqual({
      eventId: got!.id,
      name: 'task.assigned',
      timestamp: iso(T0),
      cursor: null,
      // The event is a pointer: the agent reads the task with its normal tools.
      data: {
        taskId: task.id, ref: 'MKT-1', title: 'Write the launch post', status: 'todo', url: `https://helmspace.test/w/${ws}/t/MKT-1`,
        projectId: null, comment: null, from: { actorId: ownerActorId, name: 'Olivia', kind: 'user' },
      },
    });

    // Delivered once: the cron does not send it again.
    await runScheduled();
    expect(hook.events).toHaveLength(1);
    // Unsubscribing needs neither the mode nor the secret.
    expect((await rpc(ws, agent.token, 'events/unsubscribe', { name: 'task.assigned', arguments: {}, delivery: { url: HOOK } }, modern)).error).toBeUndefined();
    expect(await subscriptionCount()).toBe(0);
  });

  it('sends mentions, comments and answered reviews with the comment as data', async () => {
    const { ws, owner, agent, hook, subscribe, assign } = await setup();
    const secret = newSecret();
    for (const name of ['task.mentioned', 'task.commented', 'review.answered']) expect((await subscribe(name, {}, { secret })).res.error).toBeUndefined();
    // One URL verified once covers every subscription to it with the same secret.
    expect(hook.challenges).toBe(1);

    const task = await assign('Newsletter');
    // A second apart, so "the latest comment" is well defined.
    const comment = async (body: string) => {
      advance(1000);
      return { id: (await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: owner, body: { body } })).commentId as string, text: body, truncated: false };
    };
    // Sends in one batch go out in no fixed order: compare by name.
    const received = () => Object.fromEntries(hook.events.map((e) => [e.body.name, e.body.data.comment]));

    const mention = await comment(`@[actor:${agent.actorId}] can you add the pricing table?`);
    const plain = await comment('Looks good so far.');
    await settle();
    // Mentioning the assignee is one event, not two.
    expect(hook.events).toHaveLength(2);
    expect(received()).toEqual({ 'task.mentioned': mention, 'task.commented': plain });

    // The agent raises a hand; the person answers; the agent hears about it.
    const r = await rpc(ws, agent.token, 'tools/call', { name: 'request_review', arguments: { taskId: 'MKT-1', message: 'Ready?' } });
    expect(r.result.isError).toBeFalsy();
    hook.events.length = 0;
    const answer = await comment('Ship it.');
    await settle();
    expect(hook.events).toHaveLength(2);
    expect(received()).toEqual({ 'task.commented': answer, 'review.answered': answer });
  });

  it('never wakes an agent for its own actions', async () => {
    const { ws, agent, hook, subscribe } = await setup();
    await subscribe('task.assigned');
    const r = await rpc(ws, agent.token, 'tools/call', { name: 'create_task', arguments: { title: 'Self-assigned', assigneeIds: [agent.actorId] } });
    expect(r.result.isError).toBeFalsy();
    await runScheduled();
    expect(hook.events).toHaveLength(0);
  });

  it('applies the project filter on the server', async () => {
    const { ws, owner, hook, subscribe, assign } = await setup();
    const blog = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Blog' } });
    const ads = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Ads' } });
    expect((await subscribe('task.assigned', { projectId: blog.id })).res.error).toBeUndefined();
    await assign('Ad copy', { projectId: ads.id });
    await assign('Blog post', { projectId: blog.id });
    await settle();
    await runScheduled();
    expect(hook.events.map((e) => e.body.data.title)).toEqual(['Blog post']);
  });

  it('is idempotent: the same subscription refreshes, and a new secret is challenged and dual-signed for ten minutes', async () => {
    const { ws, owner, hook, subscribe, assign } = await setup();
    const blog = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Blog' } });
    const first = await subscribe('task.assigned', { projectId: blog.id }, { ttlMs: HOUR });
    expect(first.res.result.refreshBefore).toBe(iso(T0 + HOUR));
    advance(MINUTE);
    const again = await subscribe('task.assigned', { projectId: blog.id }, { secret: first.secret });
    expect(again.res.result).toMatchObject({ id: first.res.result.id, refreshBefore: iso(T0 + MINUTE + DAY), deliveryStatus: { active: true, lastDeliveryAt: null, lastError: null } });
    expect(hook.challenges).toBe(1);

    // Rotation: a new secret is verified again, however recently the URL was.
    const rotated = await subscribe('task.assigned', { projectId: blog.id });
    expect(rotated.res.result.id).toBe(first.res.result.id);
    expect(hook.challenges).toBe(2);
    // The receiver still only knows the old secret: deliveries carry it as well, until ten minutes after the rotation.
    hook.secrets.splice(0, hook.secrets.length, first.secret);
    await assign('During', { projectId: blog.id });
    await settle();
    setNow(T0 + MINUTE + 10 * MINUTE);
    await assign('After', { projectId: blog.id });
    await settle();
    expect(hook.events.map((e) => [e.body.data.title, e.secretOk])).toEqual([['During', true], ['After', false]]);
  });

  it('keeps a live subscription verified across refreshes, past the cache window, for the same secret only', async () => {
    const { hook, subscribe } = await setup();
    const first = await subscribe();
    expect(hook.challenges).toBe(1);
    // As after a day and more of refreshes: the original handshake is older than the cache window.
    await env.DB.prepare('UPDATE event_subscriptions SET verified_at = ?').bind(T0 - 25 * HOUR).run();
    advance(MINUTE);
    const refresh = await subscribe('task.assigned', {}, { secret: first.secret });
    expect(refresh.res.error).toBeUndefined();
    expect(refresh.res.result.id).toBe(first.res.result.id);
    expect(hook.challenges).toBe(1);
    // The hit renews the record, so the next refresh is covered too.
    expect((await env.DB.prepare('SELECT verified_at FROM event_subscriptions').first<any>()).verified_at).toBe(T0 + MINUTE);
    // A new secret for the url still has to be proven.
    await subscribe('task.assigned', {}, { secret: newSecret() });
    expect(hook.challenges).toBe(2);
  });

  it('clamps any ttlMs instead of refusing it', async () => {
    const { subscribe } = await setup();
    const secret = newSecret();
    const cases: [number | null, number][] = [
      [-5, 5 * MINUTE],
      [0, 5 * MINUTE],
      [HOUR + 0.7, HOUR + 1],
      [1e15, 7 * DAY],
      // No expiry is never granted: the longest finite grant is.
      [null, 7 * DAY],
    ];
    for (const [ttlMs, granted] of cases) {
      const r = await subscribe('task.assigned', {}, { secret, ttlMs });
      expect(r.res.error, String(ttlMs)).toBeUndefined();
      expect(r.res.result.refreshBefore, String(ttlMs)).toBe(iso(T0 + granted));
      expect((await env.DB.prepare('SELECT expires_at FROM event_subscriptions').first<any>()).expires_at, String(ttlMs)).toBe(T0 + granted);
    }
  });

  it('retries failures with backoff, then gives up; a refresh resumes waiting deliveries', async () => {
    const { hook, subscribe, assign } = await setup();
    const first = await subscribe();
    let fails = 1;
    hook.respond = () => (fails-- > 0 ? new Response('busy', { status: 503 }) : null);
    await assign('Retry me');
    await settle();
    expect(await delivery()).toEqual({ status: 'pending', attempts: 1, next_attempt_at: T0 + MINUTE, last_status: 503 });
    // The receiver's state shows up on the next refresh, and that refresh makes the waiting delivery due again.
    const refresh = await subscribe('task.assigned', {}, { secret: first.secret });
    expect(refresh.res.result.deliveryStatus).toEqual({ active: true, lastDeliveryAt: null, lastError: 'http_5xx', failedSince: iso(T0) });
    await settle();
    expect(hook.events.map((e) => e.body.data.title)).toEqual(['Retry me']);

    // A receiver that keeps failing: retried 1, 3 and 10 minutes after each failure, four attempts in all, then abandoned.
    hook.respond = () => new Response('down', { status: 500 });
    await assign('Never lands');
    await settle();
    for (const [attempts, due] of [[1, T0 + MINUTE], [2, T0 + 4 * MINUTE], [3, T0 + 14 * MINUTE]] as const) {
      expect(await delivery()).toEqual({ status: 'pending', attempts, next_attempt_at: due, last_status: 500 });
      setNow(due - 1);
      await runScheduled();
      expect((await delivery()).attempts).toBe(attempts);
      setNow(due);
      await runScheduled();
    }
    expect(await delivery()).toMatchObject({ status: 'abandoned', attempts: 4, last_status: 500 });
    expect(hook.events).toHaveLength(1);
  });

  it('a 410 Gone abandons that delivery only: no retry, and the subscription stays', async () => {
    const { hook, subscribe, assign } = await setup();
    await subscribe();
    let gone = 1;
    hook.respond = () => (gone-- > 0 ? new Response(null, { status: 410 }) : null);
    await assign('Stale');
    await settle();
    expect(await delivery()).toMatchObject({ status: 'abandoned', last_status: 410, attempts: 1 });
    advance(MINUTE);
    await runScheduled();
    expect(hook.events).toHaveLength(0);
    // Turned down on purpose, so not a delivery problem either.
    expect(await env.DB.prepare('SELECT last_error, failed_since FROM event_subscriptions').first<any>()).toEqual({ last_error: null, failed_since: null });
    await assign('Fresh');
    await settle();
    expect(hook.events.map((e) => e.body.data.title)).toEqual(['Fresh']);
  });

  it('drops a teammate’s mention once the agent is off the task', async () => {
    const { ws, owner, agent, hook, subscribe, assign } = await setup();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test' } });
    const maya = await signIn('maya@acme.test');
    await subscribe('task.mentioned');
    const task = await assign('Newsletter');
    await settle();
    // Maya's mention is queued while the receiver is down; the owner takes the agent off the task before the retry.
    hook.respond = () => new Response('busy', { status: 503 });
    await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: maya, body: { body: `@[actor:${agent.actorId}] can you add the pricing table?` } });
    await settle();
    expect(await delivery()).toMatchObject({ status: 'pending', last_status: 503 });
    hook.respond = () => null;
    await ok(`/api/w/${ws}/tasks/${task.id}/unassign`, { token: owner, body: { actorIds: [agent.actorId] } });
    setNow(T0 + MINUTE);
    await runScheduled();
    expect(hook.events).toHaveLength(0);
    expect(await delivery()).toMatchObject({ status: 'abandoned' });
  });

  it('stops when access ends: a revoked agent gets nothing, its receiver is told, and it loses its subscriptions', async () => {
    const { ws, owner, agent, hook, subscribe, assign } = await setup();
    const first = await subscribe();
    // The event is queued while the receiver is down; the agent is revoked before the retry.
    hook.respond = () => new Response('busy', { status: 503 });
    await assign('Before revoke');
    await settle();
    expect(await delivery()).toMatchObject({ status: 'pending', last_status: 503, next_attempt_at: T0 + MINUTE });
    hook.respond = () => null;
    await ok(`/api/w/${ws}/agents/${agent.agentId}`, { method: 'DELETE', token: owner });
    await settle();
    setNow(T0 + MINUTE);
    await runScheduled();
    expect(hook.events).toHaveLength(0);
    expect(await subscriptionCount()).toBe(0);
    // One signed terminated envelope, headed like a delivery.
    expect(hook.controls).toHaveLength(1);
    const [end] = hook.controls;
    expect(end!.secretOk).toBe(true);
    expect(end!.id).toMatch(/^msg_terminated_[A-Za-z0-9_-]+$/);
    expect(end!.subscriptionId).toBe(first.res.result.id);
    expect(end!.body).toMatchObject({ type: 'terminated', error: { code: -32024 } });
  });

  it('unsubscribe stops delivery, takes its deliveries with it, and is idempotent', async () => {
    const { ws, agent, hook, subscribe, assign } = await setup();
    await subscribe();
    hook.respond = () => new Response('busy', { status: 503 });
    await assign('Waiting');
    await settle();
    expect(await delivery()).toMatchObject({ status: 'pending', last_status: 503 });
    hook.respond = () => null;
    const params = { name: 'task.assigned', arguments: {}, delivery: { mode: 'webhook', url: HOOK } };
    expect((await rpc(ws, agent.token, 'events/unsubscribe', params)).result).toEqual({});
    // ON DELETE CASCADE: foreign keys are enforced.
    expect(await delivery()).toBeNull();
    expect((await rpc(ws, agent.token, 'events/unsubscribe', params)).result).toEqual({});
    await assign('Quiet');
    await settle();
    setNow(T0 + MINUTE);
    await runScheduled();
    expect(hook.events).toHaveLength(0);
  });

  it('reports a redirect as its own failure and does not follow it', async () => {
    const { hook, subscribe, assign } = await setup();
    const first = await subscribe();
    hook.respond = () => new Response(null, { status: 307, headers: { Location: 'https://receiver.test/elsewhere' } });
    await assign('Moved');
    await settle();
    expect((await env.DB.prepare('SELECT last_error FROM event_subscriptions').first<any>()).last_error).toBe('redirect');
    expect(await delivery()).toMatchObject({ status: 'pending', last_status: 307 });
    expect(hook.events).toHaveLength(0);
    // The spec's categories have no redirect: a refresh reports it as http_4xx.
    hook.respond = () => null;
    const refresh = await subscribe('task.assigned', {}, { secret: first.secret });
    expect(refresh.res.result.deliveryStatus).toMatchObject({ lastError: 'http_4xx' });
  });

  it("keeps agents apart: one agent cannot touch another's subscription", async () => {
    const { ws, owner, hook, subscribe, assign } = await setup();
    const first = await subscribe();
    const other = await connectAgent(ws, owner, 'Other', 'dots');
    const params = { name: 'task.assigned', arguments: {}, delivery: { mode: 'webhook', url: HOOK } };
    expect((await rpc(ws, other.token, 'events/unsubscribe', params)).result).toEqual({});
    await assign('Still mine');
    await settle();
    expect(hook.events.map((e) => e.subscriptionId)).toEqual([first.res.result.id]);
    // The other agent's own subscription to the same URL is a different one and needs its own challenge.
    const secret = newSecret();
    hook.secrets.push(secret);
    const theirs = await rpc(ws, other.token, 'events/subscribe', { ...params, delivery: { ...params.delivery, secret } });
    expect(theirs.result.id).not.toBe(first.res.result.id);
    expect(hook.challenges).toBe(2);
  });
});

describe('MCP Events: Settings › Agents', () => {
  it('shows which agents start on their own, and when wake-ups fail', async () => {
    const { ws, owner, agent, hook, subscribe, assign } = await setup();
    await subscribe('task.assigned');
    await subscribe('task.mentioned');
    hook.respond = () => new Response('down', { status: 502 });
    await assign('Fails');
    await settle();
    const { watching } = (await ok(`/api/w/${ws}/agents`, { token: owner })).find((a: any) => a.id === agent.agentId);
    expect({ ...watching, events: [...watching.events].sort() }).toEqual({ events: ['task.assigned', 'task.mentioned'], lastDeliveryAt: null, lastError: 'http_5xx', failedSince: T0 });
  });
});

describe('MCP Events: refusals', () => {
  it('refuses bad requests with the right JSON-RPC errors', async () => {
    const { ws, owner, agent, hook, subscribe } = await setup();
    const token = agent.token;
    const delivery = (over: Record<string, unknown> = {}) => ({ mode: 'webhook', url: HOOK, secret: newSecret(), ...over });

    // Only agents: a person's session gets no MCP access.
    expect((await call(`/mcp/${ws}`, { token: owner, body: { jsonrpc: '2.0', id: 1, method: 'events/list' } })).status).toBe(401);

    expect((await rpc(ws, token, 'events/subscribe', { name: 'task.deleted', arguments: {}, delivery: delivery() })).error?.code).toBe(-32023);
    expect((await rpc(ws, token, 'events/subscribe', { name: 'task.assigned', arguments: {}, delivery: delivery({ mode: 'push' }) })).error?.code).toBe(-32026);
    expect((await rpc(ws, token, 'events/unsubscribe', { name: 'task.assigned', arguments: {}, delivery: { mode: 'push', url: HOOK } })).error?.code).toBe(-32026);
    expect((await rpc(ws, token, 'events/subscribe', { name: 'task.assigned', arguments: {}, delivery: delivery({ url: 'http://receiver.test/cb' }) })).error?.code).toBe(-32602);
    expect((await rpc(ws, token, 'events/subscribe', { name: 'task.assigned', arguments: {}, delivery: delivery({ url: 'https://u:p@receiver.test/cb' }) })).error?.code).toBe(-32602);
    for (const secret of ['nope', 'whsec_', `whsec_${btoa('short')}`, 'whsec_!!!!', newSecret(80)]) {
      expect((await rpc(ws, token, 'events/subscribe', { name: 'task.assigned', arguments: {}, delivery: delivery({ secret }) })).error?.code, secret).toBe(-32602);
    }
    expect((await rpc(ws, token, 'events/subscribe', { name: 'task.assigned', arguments: { projectId: 'nope' }, delivery: delivery() })).error?.code).toBe(-32602);
    expect((await rpc(ws, token, 'events/subscribe', { name: 'task.assigned', arguments: { status: 'todo' }, delivery: delivery() })).error?.code).toBe(-32602);
    expect(hook.challenges).toBe(0);

    // A callback that does not echo the challenge, or does not answer, is refused before anything is stored.
    hook.echo = false;
    const failed = await subscribe();
    expect(failed.res.error).toMatchObject({ code: -32027, data: { reason: 'challenge_failed' } });
    hook.echo = true;
    const unsigned = await rpc(ws, token, 'events/subscribe', { name: 'task.assigned', arguments: {}, delivery: delivery() });
    expect(unsigned.error).toMatchObject({ code: -32027, data: { reason: 'http_4xx' } });
    // A redirected challenge is not followed, and is reported in the spec's terms.
    hook.respondChallenge = () => new Response(null, { status: 302, headers: { Location: 'https://receiver.test/elsewhere' } });
    expect((await subscribe()).res.error).toMatchObject({ code: -32027, data: { reason: 'http_4xx' } });
    hook.respondChallenge = () => null;
    expect(await subscriptionCount()).toBe(0);
  });

  it('refuses a 2026-07-28 events request whose Mcp-Name disagrees with params.name, and lets a missing one through', async () => {
    const { ws, agent, hook } = await setup();
    const secret = newSecret();
    hook.secrets.push(secret);
    const params = { name: 'task.assigned', arguments: {}, delivery: { mode: 'webhook', url: HOOK, secret } };
    for (const [method, p] of [['events/subscribe', params], ['events/unsubscribe', { ...params, delivery: { url: HOOK } }]] as const) {
      const wrong = await rpc(ws, agent.token, method, p, true, { 'Mcp-Name': 'task.mentioned' });
      expect(wrong.status, method).toBe(400);
      expect(wrong.error, method).toMatchObject({ code: -32020 });
    }
    expect(hook.challenges).toBe(0);
    expect(await subscriptionCount()).toBe(0);

    // ChatGPT and older clients send no Mcp-Name: allowed.
    const missing = await rpc(ws, agent.token, 'events/subscribe', params, true, { 'Mcp-Name': null });
    expect(missing.status).toBe(200);
    expect(missing.error).toBeUndefined();
    // The transport's Base64 sentinel form is decoded before comparing.
    const sentinel = await rpc(ws, agent.token, 'events/subscribe', params, true, { 'Mcp-Name': `=?base64?${btoa('task.assigned')}?=` });
    expect(sentinel.error).toBeUndefined();
    expect(sentinel.result.id).toBe(missing.result.id);
    // Not checked before 2026-07-28.
    const legacy = await rpc(ws, agent.token, 'events/subscribe', params, false, { 'Mcp-Name': 'task.mentioned' });
    expect(legacy.error).toBeUndefined();
  });
});
