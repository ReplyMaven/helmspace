import { sql } from 'kysely';
import type { z } from 'zod';
import { OPEN_STATUSES, WORK_STATUSES } from '@helmspace/db';
import type { Core } from '../core';
import { isAdmin, requireScope, type Principal } from '../principal';
import { changesInput, getMyWorkInput, markReadInput } from '../schemas';
import { chunks, parseJson } from '../util';
import { actorMap, taskSummaries, type ActorRef, type TaskSummary } from './views';
import { listAccessRequests } from './people';
import { canSee, hiddenProjects, viewerOf } from './access';
import { checkIn } from './wakeups';

export interface InboxEntry {
  id: string;
  reason: string;
  cursor: number;
  createdAt: number;
  read: boolean;
  task: TaskSummary | null;
  from: ActorRef | null;
  /** The comment that caused it, for mentions, feedback and answered reviews. */
  comment: { id: string; body: string } | null;
  /** A raised hand that hands finished work back for review. */
  finished?: true;
}

/** Inbox items with no task, or whose task is visible and not deleted. */
function items(core: Core, p: Principal) {
  return core.k.selectFrom('inbox_items')
    .leftJoin('tasks', 'tasks.id', 'inbox_items.task_id')
    .where('inbox_items.actor_id', '=', p.actorId)
    .where('tasks.deleted_at', 'is', null)
    // Items about tasks in a private project the person has left (or was never in) are not theirs to see.
    .where(canSee(viewerOf(p), 'tasks.'));
}

const COMMENT_REASONS = ['commented', 'mentioned', 'review_answered'];

/** `ids` picks particular items (at most 90): the ones an email is about. */
export async function entries(core: Core, p: Principal, opts: { unreadOnly: boolean; limit: number; ids?: string[] }): Promise<InboxEntry[]> {
  let q = items(core, p)
    .innerJoin('activity_events', (j) => j.onRef('activity_events.workspace_id', '=', 'inbox_items.workspace_id').onRef('activity_events.cursor', '=', 'inbox_items.event_cursor'))
    .select(['inbox_items.id', 'inbox_items.reason', 'inbox_items.event_cursor', 'inbox_items.created_at', 'inbox_items.read_at', 'inbox_items.task_id', 'activity_events.actor_id', 'activity_events.payload']);
  if (opts.unreadOnly) q = q.where('inbox_items.read_at', 'is', null);
  if (opts.ids) q = q.where('inbox_items.id', 'in', opts.ids);
  const rows = (await q.orderBy('inbox_items.event_cursor', 'desc').limit(opts.limit).execute())
    .map((r) => {
      const payload = parseJson<{ commentId?: string; finished?: boolean }>(r.payload, {});
      return { ...r, commentId: payload.commentId, finished: payload.finished === true };
    });
  // Finished work handed back with no summary: its result is the agent's latest comment, as for the reasons below.
  const fallsBack = (r: { reason: string; finished: boolean }) => COMMENT_REASONS.includes(r.reason) || r.finished;
  const taskIds = [...new Set(rows.map((r) => r.task_id).filter((t): t is string => !!t))];
  const commentIds = [...new Set(rows.map((r) => r.commentId).filter((c): c is string => !!c))];
  // An item whose event names no comment (an answered review) shows the latest comment by that actor on the task.
  const fallbackTaskIds = [...new Set(rows.filter((r) => !r.commentId && r.task_id && fallsBack(r)).map((r) => r.task_id!))];
  const [tasks, actors, named, latest] = await Promise.all([
    Promise.all(chunks(taskIds).map((part) => core.k.selectFrom('tasks').selectAll().where('id', 'in', part).execute())).then((r) => r.flat()),
    actorMap(core, p.workspaceId),
    Promise.all(chunks(commentIds).map((part) => core.k.selectFrom('comments').select(['id', 'body_md'])
      .where('id', 'in', part).where('deleted_at', 'is', null).execute())).then((r) => r.flat()),
    // With a single MAX(), SQLite fills the other columns from the row that holds the maximum.
    Promise.all(chunks(fallbackTaskIds).map((part) => core.k.selectFrom('comments').select(['id', 'task_id', 'actor_id', 'body_md', (eb) => eb.fn.max('created_at').as('latest')])
      .where('task_id', 'in', part).where('deleted_at', 'is', null).groupBy(['task_id', 'actor_id']).execute())).then((r) => r.flat()),
  ]);
  const summaries = await taskSummaries(core, p.workspaceId, tasks);
  return rows.map((r) => {
    const c = r.commentId ? named.find((x) => x.id === r.commentId) : fallsBack(r)
      ? latest.find((x) => x.task_id === r.task_id && x.actor_id === r.actor_id) : undefined;
    return {
      id: r.id,
      reason: r.reason,
      cursor: r.event_cursor,
      createdAt: r.created_at,
      read: r.read_at !== null,
      task: summaries.find((s) => s.id === r.task_id) ?? null,
      from: actors.get(r.actor_id) ?? null,
      comment: c ? { id: c.id, body: c.body_md } : null,
      ...(r.finished ? { finished: true as const } : {}),
    };
  });
}

export async function listInbox(core: Core, p: Principal, opts: { unreadOnly?: boolean; limit?: number } = {}) {
  requireScope(p, 'tasks:read');
  return entries(core, p, { unreadOnly: opts.unreadOnly ?? false, limit: opts.limit ?? 50 });
}

/**
 * What an agent should do now: open tasks assigned to it (not the parked ones in the backlog), plus unread inbox
 * items (mentions, feedback from people, answered reviews). The read position is stored server-side, so stateless
 * agents never lose their place. A queued task says what to call when the agent starts it.
 */
export async function getMyWork(core: Core, p: Principal, raw: z.input<typeof getMyWorkInput> = {}): Promise<{ assigned: (TaskSummary & { next?: string })[]; unread: InboxEntry[]; hint: string }> {
  const input = getMyWorkInput.parse(raw);
  requireScope(p, 'tasks:read');
  const limit = input.limit ?? 25;
  await checkIn(core, p);
  const tasks = await core.k.selectFrom('tasks').selectAll('tasks')
    .innerJoin('task_assignees', 'task_assignees.task_id', 'tasks.id')
    .where('task_assignees.actor_id', '=', p.actorId).where('tasks.workspace_id', '=', p.workspaceId)
    .where('tasks.deleted_at', 'is', null).where('tasks.archived_at', 'is', null).where(canSee(viewerOf(p), 'tasks.'))
    .where('tasks.status', 'in', WORK_STATUSES)
    // Urgent first; "no priority" (0) sorts last, in SQL, so the limit never cuts urgent work.
    .orderBy(sql`CASE WHEN tasks.priority = 0 THEN 9 ELSE tasks.priority END`, 'asc').orderBy('tasks.sort_key', 'desc').limit(limit).execute();
  // A teammate's mention reaches an agent only while it is on the task, as when its work is handed out (mentionReaches).
  const owner = p.kind === 'agent' && p.ownerUserId
    ? (await core.k.selectFrom('actors').select('id').where('workspace_id', '=', p.workspaceId).where('user_id', '=', p.ownerUserId).executeTakeFirst())?.id
    : undefined;
  const reaches = (i: InboxEntry) => i.reason !== 'mentioned' || !owner || i.from?.id === owner || i.from?.ownerId === owner
    || !!i.task?.assignees.some((a) => a.id === p.actorId);
  return {
    assigned: (await taskSummaries(core, p.workspaceId, tasks)).map((t) => t.status === 'todo' ? { ...t, next: 'Call start_task when you begin it.' } : t),
    // A task parked since an item arrived waits too; a mention still asks the agent directly.
    unread: (await entries(core, p, { unreadOnly: true, limit })).filter((i) => (i.task?.status !== 'backlog' || i.reason === 'mentioned') && reaches(i)),
    hint: 'Call start_task on a task before you work it, get_task for details, then mark_read for inbox items you handled. Tasks in needs_attention are waiting on a person.',
  };
}

export async function markRead(core: Core, p: Principal, raw: z.input<typeof markReadInput>): Promise<{ marked: number }> {
  const input = markReadInput.parse(raw);
  requireScope(p, 'tasks:read');
  const base = core.k.updateTable('inbox_items').set({ read_at: core.now() }).where('actor_id', '=', p.actorId).where('read_at', 'is', null);
  if (!input.all && !input.itemIds?.length) return { marked: 0 };
  const updates = input.all ? [base] : chunks([...new Set(input.itemIds!)]).map((part) => base.where('id', 'in', part));
  const results = await Promise.all(updates.map((q) => q.executeTakeFirst()));
  return { marked: results.reduce((n, r) => n + Number(r.numUpdatedRows), 0) };
}

export interface ChangeEvent {
  cursor: number;
  type: string;
  taskId: string | null;
  actorId: string;
  createdAt: number;
  payload: Record<string, unknown>;
}

/** The change feed behind polling, realtime catch-up and MCP get_updates. */
export async function changesSince(core: Core, p: Principal, raw: z.input<typeof changesInput>): Promise<{ events: ChangeEvent[]; cursor: number; more: boolean }> {
  const input = changesInput.parse(raw);
  requireScope(p, 'tasks:read');
  const limit = input.limit ?? 200;
  // One task's changes, when asked: a task the caller can't see is not found.
  const task = input.taskId ? await core.task(p, input.taskId) : null;
  let q = core.k.selectFrom('activity_events').selectAll().where('workspace_id', '=', p.workspaceId).where('cursor', '>', input.since);
  if (task) q = q.where('task_id', '=', task.id);
  const rows = await q.orderBy('cursor', 'asc').limit(limit + 1).execute();
  const page = rows.slice(0, limit);
  // The cursor still moves past them, but changes in private projects the caller is not in are left out.
  const hidden = await hiddenProjects(core, p);
  let visible = page;
  if (hidden.size) {
    const taskIds = [...new Set(page.map((e) => e.task_id).filter((t): t is string => !!t))];
    const projectOf = new Map<string, string | null>();
    for (const part of chunks(taskIds)) {
      // A task opened to the workspace shows wherever its project is hidden.
      for (const t of await core.k.selectFrom('tasks').select(['id', 'project_id', 'open_to_workspace']).where('id', 'in', part).execute()) projectOf.set(t.id, t.open_to_workspace ? null : t.project_id);
    }
    visible = page.filter((e) => {
      const projectId = e.task_id ? projectOf.get(e.task_id) : parseJson<{ projectId?: string }>(e.payload, {}).projectId;
      return !projectId || !hidden.has(projectId);
    });
  }
  const latest = page.length
    ? page[page.length - 1]!.cursor
    : (await core.k.selectFrom('workspace_counters').select('next_event_cursor').where('workspace_id', '=', p.workspaceId).executeTakeFirst())?.next_event_cursor ?? input.since;
  return {
    events: visible.map((e) => ({ cursor: e.cursor, type: e.type, taskId: e.task_id, actorId: e.actor_id, createdAt: e.created_at, payload: parseJson(e.payload, {}) })),
    cursor: Math.max(latest, input.since),
    more: rows.length > limit,
  };
}

/** Numbers for the sidebar: unread inbox, needs attention, open tasks, schedules, open tasks per project. */
export async function counts(core: Core, p: Principal) {
  requireScope(p, 'tasks:read');
  const viewer = viewerOf(p);
  const tasks = core.k.selectFrom('tasks').where('workspace_id', '=', p.workspaceId).where('deleted_at', 'is', null).where('archived_at', 'is', null).where(canSee(viewer));
  const hidden = await hiddenProjects(core, p);
  const [inbox, attention, openTasks, schedules, projects, requests] = await Promise.all([
    // Counted the way the inbox shows them: one per task, however many updates it has.
    // The newest one's cursor too, so the app can tell new items from old even on a task already unread.
    items(core, p).select([sql<number>`COUNT(DISTINCT COALESCE(inbox_items.task_id, inbox_items.id))`.as('n'), sql<number | null>`MAX(inbox_items.event_cursor)`.as('latest')])
      .where('inbox_items.read_at', 'is', null).executeTakeFirst(),
    tasks.select((eb) => eb.fn.countAll<number>().as('n')).where('status', '=', 'needs_attention').executeTakeFirst(),
    // Open counts match the lists, which show top-level tasks (sub-tasks sit on their parent). Needs attention counts every task that waits on a person.
    tasks.select((eb) => eb.fn.countAll<number>().as('n')).where('status', 'in', OPEN_STATUSES).where('parent_task_id', 'is', null).executeTakeFirst(),
    core.k.selectFrom('schedules').select('template').where('workspace_id', '=', p.workspaceId).where('deleted_at', 'is', null).execute(),
    tasks.select(['project_id', (eb) => eb.fn.countAll<number>().as('n')]).where('status', 'in', OPEN_STATUSES).where('parent_task_id', 'is', null).where('project_id', 'is not', null).groupBy('project_id').execute(),
    isAdmin(p) ? listAccessRequests(core, p) : Promise.resolve([]),
  ]);
  return {
    inboxUnread: Number(inbox?.n ?? 0),
    inboxLatest: Number(inbox?.latest ?? 0),
    needsAttention: Number(attention?.n ?? 0),
    openTasks: Number(openTasks?.n ?? 0),
    schedules: schedules.filter((s) => !hidden.has(parseJson<{ projectId?: string }>(s.template, {}).projectId ?? '')).length,
    projects: Object.fromEntries(projects.map((r) => [r.project_id!, Number(r.n)])),
    accessRequests: requests.length,
  };
}
