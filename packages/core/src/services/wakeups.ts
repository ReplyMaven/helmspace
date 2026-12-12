/**
 * Wake-up links, for agents whose app can't subscribe to MCP Events: a Claude Code routine's API trigger, a Grok Bot
 * routine's webhook, or any URL that takes a bearer key. When new work lands in the agent's inbox, Helmspace calls the
 * link and the run that starts pulls get_my_work.
 *
 * One call covers everything waiting. After a call, no other goes out until the agent checks in (get_my_work) or the
 * answer window passes, so a burst of handoffs starts one run, and a routine that never checks in is called at most
 * once per window. Pending work is marked in the same batch as the inbox item, so nothing is lost before the send.
 */
import { sql } from 'kysely';
import { z } from 'zod';
import type { Core } from '../core';
import type { InboxReason } from '../batch';
import { invalid } from '../errors';
import type { Principal } from '../principal';
import { chunks, parseJson, randomToken } from '../util';
import { mentionReaches, projectAccess } from './access';
import { expireOrphanQuestions, removeRunnerStatements } from './runners';
import { isPrivateHost } from './safe-fetch';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WAKE_REASONS: ReadonlySet<InboxReason> = new Set(['assigned', 'mentioned', 'commented', 'review_answered']);
/** After a wake-up, how long the agent has to check in before new work wakes it again. */
const ANSWER_WINDOW = 30 * MINUTE;
/** Claude allows 30 fires an hour per routine; stay well under it. */
const HOURLY_CAP = 20;
/** Retries after a failure that may clear up on its own: 1, 3 and 10 minutes, then hourly. */
const RETRY_DELAYS = [1 * MINUTE, 3 * MINUTE, 10 * MINUTE];
const SEND_TIMEOUT = 15_000;
/** Wake-ups go out this many at a time, so a full cron batch (100) of slow links ends well inside its lease. */
const SEND_AT_ONCE = 10;
const LEASE = 5 * MINUTE;
const MAX_ITEMS = 10;
export const KEY_PURPOSE = 'agent-wakeup-key';
const CLAUDE_HOST = 'api.anthropic.com';
const CLAUDE_FIRE = /^\/v1\/claude_code\/routines\/[A-Za-z0-9_-]+\/fire$/;

export type WakeKind = 'claude_routine' | 'webhook';
type FailReason =
  | 'timeout' | 'connection_refused' | 'tls_error' | 'redirect'
  | 'key_rejected' | 'forbidden' | 'not_found' | 'paused' | 'rate_limited' | 'http_4xx' | 'http_5xx';

// ---------------------------------------------------------------- input

export const setWakeupInput = z.object({
  url: z.string().trim().min(1).max(2048),
  key: z.string().trim().min(1).max(4096),
});

/** The link's kind decides the request format: Claude's fire endpoint, or a plain bearer-key webhook. */
export function kindFor(url: URL): WakeKind {
  return url.hostname === CLAUDE_HOST && CLAUDE_FIRE.test(url.pathname) ? 'claude_routine' : 'webhook';
}

function checkUrl(core: Core, raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid('That link isn’t a valid URL');
  }
  // Plain http only where private addresses are allowed too (local development, an agent on your own network).
  const local = core.ports.config.allowPrivateFetch && url.protocol === 'http:';
  if (url.protocol !== 'https:' && !local) throw invalid('The link must start with https://');
  if (url.username || url.password || url.hash) throw invalid('That link isn’t a valid URL');
  if (!core.ports.config.allowPrivateFetch && isPrivateHost(url.hostname)) throw invalid('The link must be a public address');
  return url;
}

/** Accepts the key as copied: bare, "Bearer <key>", or the whole "Authorization: Bearer <key>" header. */
export function normalizeKey(raw: string): string {
  const key = raw.trim().replace(/^authorization:\s*/i, '').replace(/^bearer\s+/i, '').trim();
  if (!key || /\s/.test(key) || key.length > 1024) throw invalid('That doesn’t look like a key');
  return key;
}

// ---------------------------------------------------------------- sending

type SendResult = { ok: true; status: number | null; sessionUrl: string | null; timedOut?: true } | { ok: false; status: number | null; reason: FailReason; retryAfter: number | null };

interface WakeItem { ref: string; taskId: string; reason: InboxReason; from: string; url: string }

function line(item: WakeItem): string {
  const from = item.from.replace(/\s+/g, ' ').slice(0, 60);
  switch (item.reason) {
    case 'assigned': return `- ${item.ref}: assigned to you by ${from}`;
    case 'mentioned': return `- ${item.ref}: ${from} mentioned you`;
    case 'commented': return `- ${item.ref}: ${from} commented`;
    default: return `- ${item.ref}: ${from} answered your review`;
  }
}

/** Names the agent on every call it is asked to make: several agents can share one app's connection. */
function wakeText(agentName: string, items: WakeItem[], test: boolean): string {
  const call = `Call get_my_work with the Helmspace connector, passing agent: ${JSON.stringify(agentName)}`;
  if (test) return `Helmspace test for ${agentName}: wake-ups are set up. ${call} to confirm you can reach Helmspace, then stop.`;
  return [`New work for ${agentName} in Helmspace:`, ...items.map(line),
    `${call}, then work through each item: call start_task on a task before you work it. Pass the same agent on every Helmspace call.`].join('\n');
}

function retryAfter(res: Response, now: number): number | null {
  const raw = res.headers.get('retry-after');
  if (!raw) return null;
  const secs = Number(raw);
  if (Number.isFinite(secs)) return now + Math.max(60, secs) * 1000;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(at, now + MINUTE) : null;
}

/** One wake-up call. Never follows redirects; checks the address again at send time. */
async function send(core: Core, kind: WakeKind, url: string, key: string, text: string, extra: Record<string, unknown>): Promise<SendResult> {
  const target = new URL(url);
  // Same rules as when the link was saved: https and a public address, unless private addresses are allowed.
  if (!core.ports.config.allowPrivateFetch && (target.protocol !== 'https:' || isPrivateHost(target.hostname))) return { ok: false, status: null, reason: 'connection_refused', retryAfter: null };
  const headers: Record<string, string> = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'Helmspace-Wakeups/1' };
  if (kind === 'claude_routine') {
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-beta'] = 'experimental-cc-routine-2026-04-01';
  }
  const body = kind === 'claude_routine' ? { text } : { type: 'helmspace.wake', text, ...extra };
  const f = core.ports.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(SEND_TIMEOUT), headers, body: JSON.stringify(body) });
  } catch (e) {
    const name = (e as Error)?.name ?? '';
    const message = String((e as Error)?.message ?? '');
    // A timeout may still have started a run; there's no idempotency key, so it counts as sent rather than retried.
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: true, status: null, sessionUrl: null, timedOut: true };
    return { ok: false, status: null, reason: /tls|ssl|certificate/i.test(message) ? 'tls_error' : 'connection_refused', retryAfter: null };
  }
  const status = res.status;
  if (status >= 200 && status < 300) {
    const json = kind === 'claude_routine' ? parseJson<{ claude_code_session_url?: unknown }>((await res.text()).slice(0, 8192), {}) : (await res.body?.cancel(), {});
    const session = typeof json.claude_code_session_url === 'string' && json.claude_code_session_url.startsWith('https://claude.ai/') ? json.claude_code_session_url : null;
    return { ok: true, status, sessionUrl: session };
  }
  const after = status === 429 ? retryAfter(res, core.now()) : null;
  await res.body?.cancel();
  const reason: FailReason =
    status === 401 ? 'key_rejected' : status === 403 ? 'forbidden' : status === 404 || status === 410 ? 'not_found'
      : status === 429 ? 'rate_limited' : status === 400 && kind === 'claude_routine' ? 'paused'
        : status >= 500 ? 'http_5xx' : status >= 400 ? 'http_4xx' : 'redirect';
  return { ok: false, status, reason, retryAfter: after };
}

const MESSAGES: Record<FailReason, string> = {
  key_rejected: 'The link didn’t accept that key. Copy the key again, or make a new one.',
  forbidden: 'That account can’t use this link.',
  not_found: 'That link doesn’t exist anymore.',
  paused: 'That routine is paused. Turn it on, then try again.',
  rate_limited: 'That routine hit its hourly limit. Try again later.',
  redirect: 'That link redirects somewhere else. Paste the link itself.',
  http_4xx: 'The link turned the call down.',
  http_5xx: 'The link’s server had an error. Try again in a minute.',
  timeout: 'The link didn’t answer in time.',
  connection_refused: 'Couldn’t reach that link.',
  tls_error: 'Couldn’t reach that link securely.',
};

function hourCount(row: { hour_started_at: number; sent_this_hour: number }, now: number) {
  return now - row.hour_started_at >= HOUR ? { hour_started_at: now, sent_this_hour: 1 } : { hour_started_at: row.hour_started_at, sent_this_hour: row.sent_this_hour + 1 };
}

// ---------------------------------------------------------------- settings (people)

/** Saves an agent's wake-up link after a test call goes through, so a link that can't start a run is never saved. */
export async function setWakeup(core: Core, p: Principal, agent: { id: string; display_name: string; status: string }, raw: z.input<typeof setWakeupInput>) {
  if (agent.status !== 'active') throw invalid('This agent is suspended');
  const input = setWakeupInput.parse(raw);
  const url = checkUrl(core, input.url);
  const key = normalizeKey(input.key);
  const kind = kindFor(url);
  const actor = await core.k.selectFrom('actors').select('id').where('agent_id', '=', agent.id).executeTakeFirstOrThrow();
  const existing = await core.k.selectFrom('agent_wakeups').select(['hour_started_at', 'sent_this_hour', 'created_at']).where('agent_id', '=', agent.id).executeTakeFirst();

  // Each save calls the link once: keep that from becoming a way to send requests anywhere, any number of times.
  await core.rateLimit(`wakeup-test:${agent.id}`, 10, HOUR, 'Too many link tests for this agent. Try again in an hour.');
  const res = await send(core, kind, url.toString(), key, wakeText(agent.display_name, [], true), { agent: { actorId: actor.id, name: agent.display_name }, items: [], test: true });
  if (!res.ok) throw invalid(MESSAGES[res.reason], { reason: res.reason, status: res.status });
  // A real wake-up that times out may still have started a run, so it counts as sent; a link that doesn't answer
  // its test in time isn't saved.
  if (res.timedOut) throw invalid(MESSAGES.timeout, { reason: 'timeout', status: null });

  const now = core.now();
  const values = {
    kind, url: url.toString(), key: await core.seal(KEY_PURPOSE, key), set_by_user_id: p.userId!, updated_at: now,
    pending_since: null, checked_in_at: null, next_attempt_at: now, lease_id: null, attempts: 0,
    last_sent_at: now, last_session_url: res.sessionUrl, last_status: res.status, last_error: null, failed_since: null,
    ...hourCount(existing ?? { hour_started_at: 0, sent_this_hour: 0 }, now),
  };
  await core.db.batch([
    core.k.insertInto('agent_wakeups').values({ agent_id: agent.id, workspace_id: p.workspaceId, actor_id: actor.id, created_at: existing?.created_at ?? now, ...values })
      .onConflict((oc) => oc.column('agent_id').doUpdateSet(values)).compile(),
    // One way to start an agent at a time: a machine it started on would start a second run for the same work.
    ...removeRunnerStatements(core, [agent.id]).map((s) => s.compile()),
  ]);
  await expireOrphanQuestions(core, p);
  return { kind, sessionUrl: res.sessionUrl };
}

export async function removeWakeup(core: Core, agentId: string) {
  await core.db.batch([core.k.deleteFrom('agent_wakeups').where('agent_id', '=', agentId).compile()]);
}

/** What Settings shows per agent. Never the key; only the link's host. */
export async function wakeupsFor(core: Core, agentIds: string[]) {
  const out = new Map<string, {
    kind: WakeKind; host: string; lastSentAt: number | null; lastSessionUrl: string | null; checkedInAt: number | null;
    waiting: boolean; lastError: string | null; failedSince: number | null;
  }>();
  if (agentIds.length === 0) return out;
  const rows = await core.k.selectFrom('agent_wakeups')
    .select(['agent_id', 'kind', 'url', 'last_sent_at', 'last_session_url', 'checked_in_at', 'pending_since', 'last_error', 'failed_since'])
    .where('agent_id', 'in', agentIds).execute();
  for (const r of rows) {
    out.set(r.agent_id, {
      kind: r.kind, host: new URL(r.url).hostname, lastSentAt: r.last_sent_at, lastSessionUrl: r.last_session_url, checkedInAt: r.checked_in_at,
      waiting: r.pending_since !== null, lastError: r.last_error, failedSince: r.failed_since,
    });
  }
  return out;
}

// ---------------------------------------------------------------- queueing and check-in

/** Marks work as waiting for the agent's wake-up link, in the same batch as the inbox item. Null when it doesn't wake. */
export function queueWakeStatement(core: Core, workspaceId: string, actorId: string, taskId: string | null, reason: InboxReason, now: number) {
  if (!taskId || !WAKE_REASONS.has(reason)) return null;
  return core.k.updateTable('agent_wakeups')
    .set({ pending_since: sql<number>`COALESCE(pending_since, ${now})`, last_work_at: now })
    .where('actor_id', '=', actorId).where('workspace_id', '=', workspaceId).compile();
}

/** get_my_work shows everything waiting, so calling it answers the last wake-up and clears what was pending. */
export async function checkIn(core: Core, p: Principal) {
  if (p.kind !== 'agent' || !p.agentId) return;
  await core.k.updateTable('agent_wakeups').set({ checked_in_at: core.now(), pending_since: null }).where('agent_id', '=', p.agentId).execute();
}

// ---------------------------------------------------------------- delivery

/** Unread work the agent hasn't seen in get_my_work yet (newest last), that its person can still see. */
async function waitingItems(core: Core, workspaceId: string, actorId: string, since: number, ownerUserId: string): Promise<WakeItem[]> {
  const rows = await core.k.selectFrom('inbox_items')
    .innerJoin('tasks', 'tasks.id', 'inbox_items.task_id')
    .innerJoin('workspaces', 'workspaces.id', 'tasks.workspace_id')
    .innerJoin('activity_events', (j) => j.onRef('activity_events.workspace_id', '=', 'inbox_items.workspace_id').onRef('activity_events.cursor', '=', 'inbox_items.event_cursor'))
    .leftJoin('actors', 'actors.id', 'activity_events.actor_id')
    .leftJoin('agents as fromAgent', 'fromAgent.id', 'actors.agent_id')
    .select(['inbox_items.reason', 'tasks.id as taskId', 'tasks.number', 'tasks.project_id', 'tasks.open_to_workspace', 'workspaces.slug', 'actors.display_name as fromName',
      'actors.user_id as fromUserId', 'fromAgent.approved_by_user_id as fromOwnerId'])
    .select((eb) => eb.exists(eb.selectFrom('task_assignees').select('task_assignees.task_id')
      .whereRef('task_assignees.task_id', '=', 'tasks.id').where('task_assignees.actor_id', '=', actorId)).as('assigned'))
    .where('inbox_items.workspace_id', '=', workspaceId).where('inbox_items.actor_id', '=', actorId)
    .where('inbox_items.read_at', 'is', null).where('inbox_items.created_at', '>=', since)
    .where('inbox_items.reason', 'in', [...WAKE_REASONS]).where('tasks.deleted_at', 'is', null)
    // A task moved back to the backlog since is parked: only a mention still wakes.
    .where((eb) => eb.or([eb('tasks.status', '!=', 'backlog'), eb('inbox_items.reason', '=', 'mentioned')]))
    .orderBy('inbox_items.created_at', 'desc').limit(MAX_ITEMS).execute();
  if (rows.length === 0) return [];
  const key = (await core.settings(workspaceId)).key;
  const items: WakeItem[] = [];
  for (const r of rows.reverse()) {
    if (r.reason === 'mentioned' && !mentionReaches(r, ownerUserId)) continue;
    if (r.project_id && !r.open_to_workspace) {
      const project = await projectAccess(core, workspaceId, r.project_id);
      if (project?.private && !project.members.has(ownerUserId)) continue;
    }
    const ref = `${key}-${r.number}`;
    items.push({ ref, taskId: r.taskId, reason: r.reason as InboxReason, from: r.fromName ?? 'Someone', url: `${core.ports.config.publicUrl}/w/${r.slug}/t/${ref}` });
  }
  return items;
}

type WakeRow = Awaited<ReturnType<typeof claim>>[number];

async function claim(core: Core, workspaceId: string | undefined, limit: number) {
  const now = core.now();
  const lease = randomToken(12);
  // Due: work is waiting, no backoff, the last wake-up was answered (or its window passed), and the hour has room.
  // Holding a row writes nothing, so a check-in that lands meanwhile is never overwritten.
  const due = core.k.selectFrom('agent_wakeups').select('agent_id')
    .where('pending_since', 'is not', null).where('next_attempt_at', '<=', now)
    .where(sql<boolean>`(last_sent_at IS NULL OR checked_in_at >= last_sent_at OR last_sent_at <= ${now - ANSWER_WINDOW})`)
    .where(sql<boolean>`(hour_started_at <= ${now - HOUR} OR sent_this_hour < ${HOURLY_CAP})`)
    .$if(!!workspaceId, (q) => q.where('workspace_id', '=', workspaceId!)).orderBy('next_attempt_at').limit(limit);
  await core.db.batch([
    core.k.updateTable('agent_wakeups').set({ lease_id: lease, next_attempt_at: now + LEASE }).where('agent_id', 'in', due).compile(),
  ]);
  return core.k.selectFrom('agent_wakeups').innerJoin('agents', 'agents.id', 'agent_wakeups.agent_id')
    .leftJoin('members', (j) => j.onRef('members.workspace_id', '=', 'agent_wakeups.workspace_id').onRef('members.user_id', '=', 'agents.approved_by_user_id').on('members.left_at', 'is', null))
    .selectAll('agent_wakeups').select(['agents.display_name', 'agents.approved_by_user_id as owner', 'agents.status as agentStatus', 'members.user_id as ownerMember'])
    .where('agent_wakeups.lease_id', '=', lease).execute();
}

/** Sends due wake-ups: right after a commit for one workspace, and every minute (cron) for all of them. */
export async function sendDue(core: Core, workspaceId?: string, limit = 25): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const group of chunks(await claim(core, workspaceId, limit), SEND_AT_ONCE)) {
    for (const r of await Promise.all(group.map((row) => wakeOne(core, row)))) {
      if (r === 'sent') sent++;
      else if (r === 'failed') failed++;
    }
  }
  return { sent, failed };
}

async function wakeOne(core: Core, row: WakeRow): Promise<'sent' | 'failed' | 'held'> {
  const now = core.now();
  const update = (values: Record<string, unknown>) =>
    core.db.batch([core.k.updateTable('agent_wakeups').set({ lease_id: null, ...values }).where('agent_id', '=', row.agent_id).where('lease_id', '=', row.lease_id).compile()]);

  // A link exists only while its agent may work here: revoking the agent or removing its person deletes it, and so
  // does someone else reconnecting it. Checked again here so a link never outlives that: the agent is active and the
  // person it works for is still a member.
  if (row.agentStatus !== 'active' || !row.ownerMember) {
    await core.db.batch([core.k.deleteFrom('agent_wakeups').where('agent_id', '=', row.agent_id).where('lease_id', '=', row.lease_id).compile()]);
    return 'held';
  }
  // Everything unread since the last check-in, not just since the pending mark: an item and its mark can be a
  // millisecond apart, and work an earlier, unanswered wake-up announced is still unseen.
  const items = await waitingItems(core, row.workspace_id, row.actor_id, row.checked_in_at ?? 0, row.owner);
  if (items.length === 0) {
    // Already read or gone since it was queued.
    await update({ pending_since: null, next_attempt_at: now });
    return 'held';
  }
  const key = await core.unseal(KEY_PURPOSE, row.key);
  if (!key) {
    await update({ last_error: 'key_rejected', failed_since: row.failed_since ?? now, next_attempt_at: now + HOUR });
    return 'failed';
  }
  const res = await send(core, row.kind, row.url, key, wakeText(row.display_name, items, false), {
    agent: { actorId: row.actor_id, name: row.display_name }, items, sentAt: new Date(now).toISOString(),
  });
  if (res.ok) {
    await update({
      // Work that landed while this call was out stays pending; the agent hasn't seen it yet.
      pending_since: sql<number | null>`CASE WHEN last_work_at > ${now} THEN last_work_at ELSE NULL END`, next_attempt_at: now, attempts: 0, last_sent_at: now, last_session_url: res.sessionUrl ?? row.last_session_url,
      last_status: res.status, last_error: null, failed_since: null, ...hourCount(row, now),
    });
    return 'sent';
  }
  if (res.reason === 'rate_limited') {
    await update({ last_status: res.status, last_error: res.reason, next_attempt_at: res.retryAfter ?? now + 10 * MINUTE });
    return 'held';
  }
  // A wrong key, a missing or paused routine: retry hourly, in case it's turned back on; Settings shows the problem.
  const lasting = ['key_rejected', 'forbidden', 'not_found', 'paused', 'http_4xx', 'redirect'].includes(res.reason);
  const attempts = row.attempts + 1;
  await update({
    attempts, last_status: res.status, last_error: res.reason, failed_since: row.failed_since ?? now,
    next_attempt_at: now + (lasting ? HOUR : RETRY_DELAYS[attempts - 1] ?? HOUR),
  });
  return 'failed';
}

/** Cron: send what's due. */
export async function runDue(core: Core): Promise<{ sent: number; failed: number }> {
  return sendDue(core, undefined, 100);
}
