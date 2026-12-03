import { sql, type Selectable } from 'kysely';
import { OPEN_STATUSES, type CriteriaTable, type TaskStatus, type TasksTable } from '@helmspace/db';
import type { Core } from '../core';
import { HelmspaceError, forbidden, invalid, notFound } from '../errors';
import { isAdmin, requireScope, type Principal } from '../principal';
import type { Batch } from '../batch';
import {
  archiveTaskInput, assignInput, completeTaskInput, createTaskInput, criterionInput, DEFAULT_LABEL_COLOR, listTasksInput, requestReviewInput,
  searchInput, startTaskInput, updateTaskInput,
} from '../schemas';
import type { z } from 'zod';
import { opKey, sortKeyBetween, sortKeyForTime, uuid7 } from '../util';
import { actorMap, attachmentView, taskSummaries, type TaskDetail, type TaskSummary } from './views';
import { signedFileUrl } from './files';
import { agentOwnerFor, ANY_OWNER, canSee, EVERYONE, outsiders, outsiderSentence, projectAccess, taskProject, viewerOf, visibleProject, type ProjectAccess } from './access';
import { answerReviewIfNeeded, assignedAgents, insertComment, linkAttachments, notifyReviewAnswered } from './comments';
import { linkFromText, linksForTask, syncAfterCommit } from './github';
import { openThrough, shareOf, sharedThrough } from './shares';

/** Agents may only edit tasks they created or are assigned to. People may edit any task. */
async function assertCanEdit(core: Core, p: Principal, task: TasksTable): Promise<void> {
  requireScope(p, 'tasks:write');
  if (p.kind !== 'agent') return;
  if (task.created_by_actor_id === p.actorId) return;
  const assigned = await core.k
    .selectFrom('task_assignees')
    .select('actor_id')
    .where('task_id', '=', task.id)
    .where('actor_id', '=', p.actorId)
    .executeTakeFirst();
  if (!assigned) throw forbidden('Agents can only change tasks they created or are assigned to');
}

/** In-batch version of assertCanEdit for agents: still the creator or an assignee when the write lands. */
function agentMayEditGuard(b: Batch, p: Principal, taskId: string) {
  if (p.kind !== 'agent') return;
  b.guard(sql`EXISTS (SELECT 1 FROM tasks WHERE id = ${taskId} AND created_by_actor_id = ${p.actorId})
              OR EXISTS (SELECT 1 FROM task_assignees WHERE task_id = ${taskId} AND actor_id = ${p.actorId})`);
}

/**
 * Assignees for a task (in `project`, when it has one): active, yours to assign, and able to see the project.
 * Schedules check theirs when saved, since they assign later.
 */
export async function validateAssignees(core: Core, p: Principal, actorIds: string[], project: ProjectAccess | null = null): Promise<string[]> {
  if (actorIds.length === 0) return [];
  const ids = [...new Set(actorIds.map((a) => (a === 'me' ? p.actorId : a)))];
  const rows = await core.k
    .selectFrom('actors')
    .leftJoin('agents', 'agents.id', 'actors.agent_id')
    .leftJoin('users as owner', 'owner.id', 'agents.approved_by_user_id')
    .leftJoin('members', (j) => j.onRef('members.user_id', '=', 'actors.user_id').onRef('members.workspace_id', '=', 'actors.workspace_id'))
    .select(['actors.id', 'actors.kind', 'actors.display_name', 'agents.status', 'agents.approved_by_user_id as agentOwner', 'owner.name as ownerName', 'members.left_at'])
    .where('actors.workspace_id', '=', p.workspaceId)
    .where('actors.id', 'in', ids)
    .execute();
  const ok = rows.filter((r) => (r.kind === 'agent' && r.status === 'active') || (r.kind === 'user' && r.left_at === null));
  const missing = ids.filter((i) => !ok.some((r) => r.id === i));
  if (missing.length) throw invalid(`Unknown or inactive assignee: ${missing.join(', ')}`);
  const owner = agentOwnerFor(p);
  const notYours = ok.find((r) => r.kind === 'agent' && owner !== ANY_OWNER && r.agentOwner !== owner);
  if (notYours) {
    const who = notYours.ownerName ?? 'the person who connected it';
    throw forbidden(`${notYours.display_name} works for ${who}. Assign ${who} instead, and they can hand it to ${notYours.display_name}.`);
  }
  const out = await outsiders(core, p.workspaceId, project, ok.map((r) => r.id));
  if (out.length) throw forbidden(`${outsiderSentence(out, project!)}. Add them to the project first.`);
  return ok.map((r) => r.id);
}

/** A task and every sub-task under it, at any depth. */
const subtree = (taskId: string) =>
  sql`WITH RECURSIVE sub(id) AS (SELECT ${taskId} UNION ALL SELECT t.id FROM tasks t JOIN sub ON t.parent_task_id = sub.id)`;

/** Resolves label names or ids; unknown names are created in the same batch. */
async function resolveLabels(core: Core, p: Principal, b: Batch, labels: string[]): Promise<string[]> {
  if (labels.length === 0) return [];
  // Names match without regard to case ("LinkedIn" is the same label as "linkedin").
  const existing = await core.k
    .selectFrom('labels')
    .select(['id', 'name', 'archived_at'])
    .where('workspace_id', '=', p.workspaceId)
    .where((eb) => eb.or([eb('id', 'in', labels), eb(sql`lower(name)`, 'in', labels.map((x) => x.trim().toLowerCase()))]))
    .execute();
  const ids: string[] = [];
  const created = new Map<string, string>();
  for (const l of labels) {
    const hit = existing.find((e) => e.id === l || e.name.toLowerCase() === l.trim().toLowerCase());
    if (hit) {
      // Using an archived label brings it back.
      if (hit.archived_at) b.add(core.k.updateTable('labels').set({ archived_at: null }).where('id', '=', hit.id));
      ids.push(hit.id);
      continue;
    }
    const key = l.trim().toLowerCase();
    if (!created.has(key)) {
      const id = uuid7();
      created.set(key, id);
      b.add(core.k.insertInto('labels').values({ id, workspace_id: p.workspaceId, name: l.trim(), color: DEFAULT_LABEL_COLOR, created_at: core.now(), archived_at: null }));
    }
    ids.push(created.get(key)!);
  }
  return [...new Set(ids)];
}

function ftsStatements(core: Core, b: Batch, task: { id: string; workspace_id: string; title: string; description_md: string }) {
  b.add(core.k.deleteFrom('tasks_fts').where('task_id', '=', task.id));
  b.add(core.k.insertInto('tasks_fts').values({ task_id: task.id, workspace_id: task.workspace_id, title: task.title, body: task.description_md }));
}

export async function createTask(
  core: Core, p: Principal, raw: z.input<typeof createTaskInput>, opts: { scheduleId?: string; before?: (b: Batch) => void } = {},
): Promise<TaskSummary> {
  const input = createTaskInput.parse(raw);
  requireScope(p, 'tasks:write');
  const key = opKey('create_task', input.idempotencyKey);
  // The task number is assigned inside the batch, so the idempotency record stores the id and replays re-read it.
  const { taskId } = await core.idempotent(p, key, async () => {
    await core.checkQuota(p);
    let links: string[] = [];
    const now = core.now();
    const id = uuid7(now);
    const parent = input.parentTaskId ? await core.task(p, input.parentTaskId) : null;
    const parentId = parent?.id ?? null;
    // Sub-tasks follow their parent's project, so a private project covers everything under it.
    const projectId = parent ? parent.project_id : input.projectId ?? null;
    // A sub-task of a task opened to the workspace is open too, so anyone in the workspace can be on it.
    const open = parent?.open_to_workspace ? 1 : 0;
    const project = parent ? await taskProject(core, parent) : projectId ? await visibleProject(core, p, projectId) : null;
    const assignees = await validateAssignees(core, p, input.assigneeIds ?? [], project);
    const b = core.batch(p);
    opts.before?.(b);
    const labelIds = await resolveLabels(core, p, b, input.labels ?? []);
    const ws = p.workspaceId;
    b.add(sql`UPDATE workspace_counters SET next_task_number = next_task_number + 1 WHERE workspace_id = ${ws}`.compile(core.k));
    const row = {
      id,
      workspace_id: ws,
      project_id: projectId,
      parent_task_id: parentId,
      title: input.title,
      description_md: input.description ?? '',
      // A sub-task of a parked task is parked too, unless asked otherwise.
      status: (input.status ?? (parent?.status === 'backlog' ? 'backlog' : 'todo')) as TaskStatus,
      priority: input.priority ?? 0,
      due_date: input.dueDate ?? null,
      sort_key: sortKeyForTime(now),
      schedule_id: opts.scheduleId ?? null,
      created_by_actor_id: p.actorId,
      created_at: now,
      updated_at: now,
      completed_at: input.status === 'done' ? now : null,
    };
    b.add(
      sql`INSERT INTO tasks (id, workspace_id, number, project_id, parent_task_id, title, description_md, status, priority, due_date,
                             sort_key, schedule_id, created_by_actor_id, created_at, updated_at, completed_at, open_to_workspace)
          VALUES (${row.id}, ${ws}, (SELECT next_task_number FROM workspace_counters WHERE workspace_id = ${ws}), ${row.project_id},
                  ${row.parent_task_id}, ${row.title}, ${row.description_md}, ${row.status}, ${row.priority}, ${row.due_date},
                  ${row.sort_key}, ${row.schedule_id}, ${row.created_by_actor_id}, ${now}, ${now}, ${row.completed_at}, ${open})`.compile(core.k),
    );
    for (const actorId of assignees) {
      b.add(core.k.insertInto('task_assignees').values({ task_id: id, actor_id: actorId, assigned_by_actor_id: p.actorId, assigned_at: now }));
    }
    for (const labelId of labelIds) b.add(core.k.insertInto('task_labels').values({ task_id: id, label_id: labelId }));
    (input.criteria ?? []).forEach((text, i) =>
      b.add(core.k.insertInto('criteria').values({ id: uuid7(now), task_id: id, text, position: i, owner_actor_id: null, met_at: null, met_by_actor_id: null })),
    );
    ftsStatements(core, b, row);
    links = await linkFromText(core, b, id, row.description_md);
    b.event('task_created', id, { title: input.title, parentTaskId: parentId, scheduleId: opts.scheduleId ?? null });
    if (assignees.length) b.event('assigned', id, { actorIds: assignees }).inbox(await toldOfAssignment(core, assignees, row.status), id, 'assigned');
    b.idempotent(key, { taskId: id });
    await b.commit();
    syncAfterCommit(core, p.workspaceId, links);
    return { taskId: id };
  });
  const t = await core.k.selectFrom('tasks').selectAll().where('id', '=', taskId).executeTakeFirstOrThrow();
  return (await taskSummaries(core, p.workspaceId, [t]))[0]!;
}

function criterionView(c: Selectable<CriteriaTable>, actors: Awaited<ReturnType<typeof actorMap>>): TaskDetail['criteria'][number] {
  return {
    id: c.id,
    text: c.text,
    position: c.position,
    ownerActorId: c.owner_actor_id,
    met: c.met_at !== null,
    metAt: c.met_at,
    metBy: c.met_by_actor_id ? actors.get(c.met_by_actor_id) ?? null : null,
  };
}

/** A task's project and its brief. A task opened to the workspace can sit in a private project the viewer is not in: then none. */
async function projectOf(core: Core, p: Principal, projectId: string | null): Promise<TaskDetail['project']> {
  const project = projectId ? await projectAccess(core, p.workspaceId, projectId) : null;
  const viewer = viewerOf(p);
  if (!project || (project.private && viewer !== EVERYONE && !project.members.has(viewer))) return null;
  const row = await core.k.selectFrom('projects').select('description_md').where('id', '=', project.id).executeTakeFirstOrThrow();
  return { id: project.id, name: project.name, description: row.description_md };
}

export async function getTask(core: Core, p: Principal, taskId: string): Promise<TaskDetail> {
  requireScope(p, 'tasks:read');
  const task = await core.task(p, taskId);
  const [summary] = await taskSummaries(core, p.workspaceId, [task]);
  const [actors, criteria, subtasks, attachments] = await Promise.all([
    actorMap(core, p.workspaceId),
    core.k.selectFrom('criteria').selectAll().where('task_id', '=', task.id).orderBy('position').execute(),
    core.k.selectFrom('tasks').selectAll().where('parent_task_id', '=', task.id).where('deleted_at', 'is', null).where(canSee(viewerOf(p))).orderBy('sort_key').execute(),
    core.k.selectFrom('attachments').selectAll().where('task_id', '=', task.id).where('status', '=', 'ready').where('deleted_at', 'is', null).orderBy('created_at').execute(),
  ]);
  return {
    ...summary!,
    description: task.description_md,
    project: await projectOf(core, p, task.project_id),
    statusBeforeAttention: task.status_before_attention,
    createdBy: actors.get(task.created_by_actor_id) ?? null,
    scheduleId: task.schedule_id,
    criteria: criteria.map((c) => criterionView(c, actors)),
    subtasks: await taskSummaries(core, p.workspaceId, subtasks),
    attachments: await Promise.all(attachments.map(async (a) => attachmentView(a, actors, await signedFileUrl(core, a.id)))),
    github: await linksForTask(core, task.id, actors),
    share: await shareOf(core, p.workspaceId, task.id, actors),
    sharedThrough: await sharedThrough(core, task).then(async (s) => (s ? { ref: `${(await core.settings(p.workspaceId)).key}-${s.number}` } : null)),
    openToWorkspace: task.open_to_workspace === 1,
    openThrough: await openThrough(core, task).then(async (o) => (o ? { ref: `${(await core.settings(p.workspaceId)).key}-${o.number}` } : null)),
  };
}

export async function listTasks(core: Core, p: Principal, raw: z.input<typeof listTasksInput> = {}): Promise<{ tasks: TaskSummary[]; nextCursor: string | null }> {
  const input = listTasksInput.parse(raw);
  requireScope(p, 'tasks:read');
  const limit = input.limit ?? 50;
  let q = core.k.selectFrom('tasks').selectAll('tasks').where('tasks.workspace_id', '=', p.workspaceId).where('tasks.deleted_at', 'is', null)
    .where(canSee(viewerOf(p), 'tasks.'));
  const statuses = input.status === 'all' ? null : Array.isArray(input.status) ? (input.status as TaskStatus[]) : OPEN_STATUSES;
  if (statuses) q = q.where('tasks.status', 'in', statuses);
  if (!input.includeArchived) q = q.where('tasks.archived_at', 'is', null);
  if (input.projectId) q = q.where('tasks.project_id', '=', input.projectId);
  if (input.parentTaskId) q = q.where('tasks.parent_task_id', '=', (await core.task(p, input.parentTaskId)).id);
  if (input.assignee === 'none') {
    q = q.where((eb) => eb.not(eb.exists(eb.selectFrom('task_assignees').select('actor_id').whereRef('task_assignees.task_id', '=', 'tasks.id'))));
  } else if (input.assignee) {
    const actorId = input.assignee === 'me' ? p.actorId : input.assignee;
    // A person's tasks include the ones their agents are working on.
    const theirAgents = await core.k.selectFrom('actors as person')
      .innerJoin('agents', 'agents.approved_by_user_id', 'person.user_id')
      .innerJoin('actors', 'actors.agent_id', 'agents.id')
      .select('actors.id').where('person.id', '=', actorId).where('agents.workspace_id', '=', p.workspaceId).execute();
    const ids = [actorId, ...theirAgents.map((a) => a.id)];
    q = q.where((eb) =>
      eb.exists(eb.selectFrom('task_assignees').select('actor_id').whereRef('task_assignees.task_id', '=', 'tasks.id').where('task_assignees.actor_id', 'in', ids)),
    );
  }
  if (input.label) {
    const label = input.label;
    q = q.where((eb) =>
      eb.exists(
        eb.selectFrom('task_labels').innerJoin('labels', 'labels.id', 'task_labels.label_id').select('labels.id')
          .whereRef('task_labels.task_id', '=', 'tasks.id').where((e) => e.or([e('labels.id', '=', label), e('labels.name', '=', label)])),
      ),
    );
  }
  // The cursor is "sortKey|id": tasks that share a sort key (created in the same millisecond) are never skipped.
  if (input.cursor) {
    const [key, id] = input.cursor.split('|');
    q = id
      ? q.where((eb) => eb.or([eb('tasks.sort_key', '<', key!), eb.and([eb('tasks.sort_key', '=', key!), eb('tasks.id', '<', id)])]))
      : q.where('tasks.sort_key', '<', key!);
  }
  const rows = await q.orderBy('tasks.sort_key', 'desc').orderBy('tasks.id', 'desc').limit(limit + 1).execute();
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { tasks: await taskSummaries(core, p.workspaceId, page), nextCursor: rows.length > limit && last ? `${last.sort_key}|${last.id}` : null };
}

export async function searchTasks(core: Core, p: Principal, raw: z.input<typeof searchInput>): Promise<TaskSummary[]> {
  const input = searchInput.parse(raw);
  requireScope(p, 'tasks:read');
  const terms = input.query.replace(/["*^:()]/g, ' ').split(/\s+/).filter(Boolean).map((t) => `"${t}"*`).join(' ');
  if (!terms) return [];
  // A reference ("MKT-4", "mkt-4" or just "4") finds that task first.
  const ref = /^\s*(?:[a-z][a-z0-9]*-)?(\d{1,9})\s*$/i.exec(input.query);
  const visible = canSee(viewerOf(p));
  const byRef = ref
    ? await core.k.selectFrom('tasks').select('id').where('workspace_id', '=', p.workspaceId).where('number', '=', Number(ref[1])).where('deleted_at', 'is', null).where(visible).executeTakeFirst()
    : undefined;
  const hits = await sql<{ task_id: string }>`SELECT task_id FROM tasks_fts WHERE tasks_fts MATCH ${terms} AND workspace_id = ${p.workspaceId} ORDER BY rank LIMIT ${input.limit ?? 20}`.execute(core.k);
  const ids = [...new Set([...(byRef ? [byRef.id] : []), ...hits.rows.map((r) => r.task_id)])].slice(0, input.limit ?? 20);
  if (!ids.length) return [];
  const rows = await core.k.selectFrom('tasks').selectAll().where('id', 'in', ids).where('workspace_id', '=', p.workspaceId).where('deleted_at', 'is', null).where(visible).execute();
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return taskSummaries(core, p.workspaceId, rows);
}

/** Status change rules shared by update/complete. Returns the columns to write. */
function statusColumns(task: TasksTable, next: TaskStatus, now: number) {
  return {
    status: next,
    completed_at: next === 'done' ? task.completed_at ?? now : null,
    status_before_attention: next === 'needs_attention' ? task.status : null,
  };
}

/**
 * Criteria owned by a person are the review gate: agents cannot meet them, and cannot close the task (done or
 * canceled) while one is open. Criteria with no owner, or owned by an agent, are for whoever does the work.
 */
async function unmetPersonCriteria(core: Core, taskId: string): Promise<number> {
  const row = await core.k
    .selectFrom('criteria')
    .innerJoin('actors', 'actors.id', 'criteria.owner_actor_id')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('criteria.task_id', '=', taskId)
    .where('criteria.met_at', 'is', null)
    .where('actors.kind', '=', 'user')
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

/** The same check, inside the batch, so a person adding or reopening a criterion meanwhile still stops the agent. */
const noOpenPersonCriteria = (taskId: string) =>
  sql`NOT EXISTS (SELECT 1 FROM criteria JOIN actors ON actors.id = criteria.owner_actor_id
                  WHERE criteria.task_id = ${taskId} AND criteria.met_at IS NULL AND actors.kind = 'user')`;

const CLOSED: TaskStatus[] = ['done', 'canceled'];
/** The statuses that hand a task to its assignees to work. */
const RELEASED: TaskStatus[] = ['todo', 'in_progress'];

/** Agents cannot close a task (done or canceled) while criteria that need a person are open. */
async function assertAgentMayClose(core: Core, p: Principal, b: Batch, taskId: string) {
  if (p.kind !== 'agent') return;
  const open = await unmetPersonCriteria(core, taskId);
  if (open > 0) {
    throw new HelmspaceError('review_required', `${open} acceptance ${open === 1 ? 'criterion needs' : 'criteria need'} a person. Use request_review instead.`);
  }
  b.guard(noOpenPersonCriteria(taskId));
}

export async function updateTask(core: Core, p: Principal, raw: z.input<typeof updateTaskInput>): Promise<TaskSummary> {
  const input = updateTaskInput.parse(raw);
  return core.idempotent(p, opKey('update_task', input.idempotencyKey), async () => {
    const task = await core.task(p, input.taskId);
    await assertCanEdit(core, p, task);
    await core.checkQuota(p);
    if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== task.updated_at) {
      throw new HelmspaceError('conflict', 'The task changed since you loaded it', { updatedAt: task.updated_at });
    }
    const now = core.now();
    const b = core.batch(p);
    const set: Partial<TasksTable> = { updated_at: now };
    const changes: Record<string, unknown> = {};
    if (input.title !== undefined && input.title !== task.title) (set.title = input.title), (changes.title = input.title);
    if (input.description !== undefined && input.description !== task.description_md) (set.description_md = input.description), (changes.description = true);
    if (input.priority !== undefined && input.priority !== task.priority) (set.priority = input.priority), (changes.priority = input.priority);
    if (input.statusNote !== undefined && (input.statusNote || null) !== task.status_note) (set.status_note = input.statusNote || null), (changes.statusNote = input.statusNote || null);
    if (input.dueDate !== undefined && input.dueDate !== task.due_date) (set.due_date = input.dueDate), (changes.dueDate = input.dueDate);
    if (input.projectId !== undefined && input.projectId !== task.project_id) {
      if (task.parent_task_id) throw invalid("Sub-tasks follow their parent's project. Move the parent task instead.");
      // Who can see a task is for the private project's people to decide: moving one out shows it, its sub-tasks,
      // comments and files to everyone who can see the new place. Opening it to the workspace lets others see it, not
      // decide this, as with changing its visibility (shares.setOpen).
      if (task.project_id) {
        const from = await projectAccess(core, p.workspaceId, task.project_id);
        if (from?.private) {
          if (p.kind !== 'user') throw forbidden('Only a person can move a task out of a private project');
          if (!from.members.has(p.userId!)) throw forbidden('Only members of the private project can move this task out of it');
        }
      }
      const target = input.projectId ? await visibleProject(core, p, input.projectId) : null;
      await moveSubtree(core, p, b, task, target, input.outsiders);
      set.project_id = input.projectId;
      // Opening to the workspace was a decision about its old project; in the new one, the project decides.
      set.open_to_workspace = 0;
      changes.projectId = input.projectId;
    }
    if (input.sortAfter !== undefined) {
      // Lists are ordered by sort_key descending, so "after X" means just below X's key.
      const after = input.sortAfter ? await core.task(p, input.sortAfter) : null;
      let q = core.k.selectFrom('tasks').select('sort_key').where('workspace_id', '=', p.workspaceId).where('id', '!=', task.id);
      if (after) q = q.where('sort_key', '<', after.sort_key);
      const neighbour = await q.orderBy('sort_key', 'desc').limit(1).executeTakeFirst();
      set.sort_key = sortKeyBetween(neighbour?.sort_key ?? null, after?.sort_key ?? null);
      changes.moved = true;
    }
    if (input.status !== undefined && input.status !== task.status) {
      const next = input.status as TaskStatus;
      if (CLOSED.includes(next)) await assertAgentMayClose(core, p, b, task.id);
      Object.assign(set, statusColumns(task, next, now));
      changes.status = { from: task.status, to: next };
    }
    if (input.labels !== undefined) {
      const labelIds = await resolveLabels(core, p, b, input.labels);
      b.add(core.k.deleteFrom('task_labels').where('task_id', '=', task.id));
      for (const labelId of labelIds) b.add(core.k.insertInto('task_labels').values({ task_id: task.id, label_id: labelId }));
      changes.labels = input.labels;
    }
    if (Object.keys(changes).length === 0) {
      const [s] = await taskSummaries(core, p.workspaceId, [task]);
      return s!;
    }
    b.guard(sql`EXISTS (SELECT 1 FROM tasks WHERE id = ${task.id} AND updated_at = ${task.updated_at})`);
    agentMayEditGuard(b, p, task.id);
    b.add(core.k.updateTable('tasks').set(set).where('id', '=', task.id));
    if (set.title !== undefined || set.description_md !== undefined) {
      ftsStatements(core, b, { ...task, title: set.title ?? task.title, description_md: set.description_md ?? task.description_md });
    }
    const links = set.description_md !== undefined ? await linkFromText(core, b, task.id, set.description_md) : [];
    b.event('task_updated', task.id, changes);
    if (set.status) await notifyStatusChange(core, p, b, task, set.status);
    const updated = { ...task, ...set } as TasksTable;
    const [summary] = await taskSummaries(core, p.workspaceId, [updated]);
    b.idempotent(opKey('update_task', input.idempotencyKey), summary);
    await b.commit();
    syncAfterCommit(core, p.workspaceId, links);
    return summary!;
  });
}

/**
 * Moves a top-level task and its sub-tasks to another project (or none). Moving into a private project, assignees
 * who could not see it are a conflict, unless the caller chose to add their people to the project or unassign them.
 */
async function moveSubtree(core: Core, p: Principal, b: Batch, task: TasksTable, target: ProjectAccess | null, choice?: 'add' | 'unassign') {
  if (target?.private) {
    const assigned = (await sql<{ task_id: string; actor_id: string }>`${subtree(task.id)}
      SELECT task_id, actor_id FROM task_assignees WHERE task_id IN (SELECT id FROM sub)`.execute(core.k)).rows;
    const out = await outsiders(core, p.workspaceId, target, assigned.map((a) => a.actor_id));
    if (out.length && choice === 'add') {
      if (p.kind !== 'user') throw forbidden(`${outsiderSentence(out, target)}. Only people can add members to a project.`);
      const userIds = [...new Set(out.map((o) => o.personUserId).filter((u): u is string => !!u))];
      for (const userId of userIds) {
        b.add(core.k.insertInto('project_members').values({ project_id: target.id, user_id: userId, added_by_user_id: p.userId ?? null, created_at: core.now() })
          .onConflict((oc) => oc.columns(['project_id', 'user_id']).doNothing()));
      }
      b.event('project_members_added', null, { projectId: target.id, userIds });
    } else if (out.length && choice === 'unassign') {
      const outIds = new Set(out.map((o) => o.actorId));
      const byTask = new Map<string, string[]>();
      for (const a of assigned) if (outIds.has(a.actor_id)) byTask.set(a.task_id, [...(byTask.get(a.task_id) ?? []), a.actor_id]);
      for (const [taskId, actorIds] of byTask) {
        b.add(core.k.deleteFrom('task_assignees').where('task_id', '=', taskId).where('actor_id', 'in', actorIds));
        b.event('unassigned', taskId, { actorIds });
      }
    } else if (out.length) {
      throw new HelmspaceError('conflict', `${outsiderSentence(out, target)}. Add them to ${target.name} first, or move the task with outsiders "unassign" to take them off it.`, {
        projectId: target.id,
        outsiders: out.map((o) => ({ actorId: o.actorId, name: o.name, personName: o.personName })),
      });
    }
  }
  b.add(sql`${subtree(task.id)} UPDATE tasks SET project_id = ${target?.id ?? null}, open_to_workspace = 0 WHERE id IN (SELECT id FROM sub) AND id != ${task.id}`.compile(core.k));
}

/** Who hears that a task's status changed. Must follow an event() in the batch. */
async function notifyStatusChange(core: Core, p: Principal, b: Batch, task: TasksTable, to: TaskStatus): Promise<void> {
  // Released for work (queued or started) from the backlog, or reopened: its agents hear about it now, as when assigned.
  // Agents assigned while it was parked were never told; ones told before learn it is back. Needs attention waits on a person.
  if ((task.status === 'backlog' || CLOSED.includes(task.status)) && RELEASED.includes(to)) b.inbox(await assignedAgents(core, task.id), task.id, 'assigned');
  if (to === 'needs_attention') b.inbox(await humansToNotify(core, task), task.id, 'needs_attention');
  // An agent, or GitHub when a pull request merged: the people on it hear that it is finished.
  else if (CLOSED.includes(to) && p.kind !== 'user') b.inbox(await humansToNotify(core, task), task.id, 'completed');
  else if (task.status === 'needs_attention' && p.kind === 'user') await notifyReviewAnswered(core, b, task);
}

/**
 * Who hears that they were given a task. A task in the backlog is parked: people hear as usual, agents only once it
 * moves on (see notifyStatusChange), so planning never sets them off.
 */
async function toldOfAssignment(core: Core, actorIds: string[], status: TaskStatus): Promise<string[]> {
  if (status !== 'backlog' || actorIds.length === 0) return actorIds;
  const agents = new Set((await core.k.selectFrom('actors').select('id').where('id', 'in', actorIds).where('kind', '=', 'agent').execute()).map((r) => r.id));
  return actorIds.filter((id) => !agents.has(id));
}

/** People who should look at a task: its human assignees, else its human creator, else the workspace owners. Only people who can see it. */
async function humansToNotify(core: Core, task: TasksTable): Promise<string[]> {
  const project = await taskProject(core, task);
  const sees = (userId: string | null) => !project?.private || (!!userId && project.members.has(userId));
  const rows = (await core.k
    .selectFrom('task_assignees')
    .innerJoin('actors', 'actors.id', 'task_assignees.actor_id')
    .select(['actors.id', 'actors.user_id'])
    .innerJoin('members', (j) => j.onRef('members.user_id', '=', 'actors.user_id').onRef('members.workspace_id', '=', 'actors.workspace_id'))
    .where('task_assignees.task_id', '=', task.id)
    .where('actors.kind', '=', 'user')
    .where('members.left_at', 'is', null)
    .execute()).filter((r) => sees(r.user_id));
  if (rows.length) return rows.map((r) => r.id);
  const creator = await core.k.selectFrom('actors')
    .innerJoin('members', (j) => j.onRef('members.user_id', '=', 'actors.user_id').onRef('members.workspace_id', '=', 'actors.workspace_id'))
    .select(['actors.id', 'actors.kind', 'actors.user_id']).where('actors.id', '=', task.created_by_actor_id).where('members.left_at', 'is', null).executeTakeFirst();
  if (creator?.kind === 'user' && sees(creator.user_id)) return [creator.id];
  const people = await core.k
    .selectFrom('members')
    .innerJoin('actors', (j) => j.onRef('actors.user_id', '=', 'members.user_id').onRef('actors.workspace_id', '=', 'members.workspace_id'))
    .select(['actors.id', 'actors.kind', 'actors.user_id', 'members.role'])
    .where('members.workspace_id', '=', task.workspace_id)
    .where('members.left_at', 'is', null)
    .execute();
  const owners = people.filter((r) => isAdmin(r) && sees(r.user_id));
  // A private project whose members are not admins: its members hear about it instead.
  return (owners.length ? owners : people.filter((r) => project?.private && sees(r.user_id))).map((o) => o.id);
}

export async function assign(core: Core, p: Principal, raw: z.input<typeof assignInput>): Promise<TaskSummary> {
  const input = assignInput.parse(raw);
  return core.idempotent(p, opKey('assign_task', input.idempotencyKey), async () => {
    const task = await core.task(p, input.taskId);
    // Agents add people or agents only on tasks they created or are assigned to; they cannot pull themselves into others.
    await assertCanEdit(core, p, task);
    await core.checkQuota(p);
    const current = await core.assigneeIds(task.id);
    const project = await taskProject(core, task);
    const add = (await validateAssignees(core, p, input.actorIds, project)).filter((a) => !current.includes(a));
    if (add.length === 0) return (await taskSummaries(core, p.workspaceId, [task]))[0]!;
    const now = core.now();
    const b = core.batch(p);
    agentMayEditGuard(b, p, task.id);
    // Agents are left untold only while the task is parked; if someone queues it meanwhile, this write retries rather than miss them.
    if (task.status === 'backlog') b.guard(sql`EXISTS (SELECT 1 FROM tasks WHERE id = ${task.id} AND status = 'backlog')`);
    for (const actorId of add) b.add(core.k.insertInto('task_assignees').values({ task_id: task.id, actor_id: actorId, assigned_by_actor_id: p.actorId, assigned_at: now }));
    b.add(core.k.updateTable('tasks').set({ updated_at: now }).where('id', '=', task.id));
    b.event('assigned', task.id, { actorIds: add }).inbox(await toldOfAssignment(core, add, task.status), task.id, 'assigned');
    // Reassigning is one of the ways a person answers a raised hand.
    await answerReviewIfNeeded(core, p, b, task);
    const [summary] = await taskSummaries(core, p.workspaceId, [task]);
    const result = { ...summary!, assignees: [...summary!.assignees, ...(await actorMapFor(core, p, add))] };
    b.idempotent(opKey('assign_task', input.idempotencyKey), result);
    await b.commit();
    return result;
  });
}

async function actorMapFor(core: Core, p: Principal, ids: string[]) {
  const m = await actorMap(core, p.workspaceId);
  return ids.flatMap((i) => m.get(i) ?? []);
}

export async function unassign(core: Core, p: Principal, raw: z.input<typeof assignInput>): Promise<TaskSummary> {
  const input = assignInput.parse(raw);
  requireScope(p, 'tasks:write');
  if (p.kind === 'agent' && input.actorIds.some((a) => a !== p.actorId && a !== 'me')) {
    throw forbidden('Agents can only unassign themselves');
  }
  return core.idempotent(p, opKey('unassign_task', input.idempotencyKey), async () => {
    const task = await core.task(p, input.taskId);
    await core.checkQuota(p);
    const ids = input.actorIds.map((a) => (a === 'me' ? p.actorId : a));
    const current = await core.assigneeIds(task.id);
    const remove = ids.filter((a) => current.includes(a));
    if (remove.length === 0) return (await taskSummaries(core, p.workspaceId, [task]))[0]!;
    const now = core.now();
    const b = core.batch(p);
    agentMayEditGuard(b, p, task.id);
    b.add(core.k.deleteFrom('task_assignees').where('task_id', '=', task.id).where('actor_id', 'in', remove));
    b.add(core.k.updateTable('tasks').set({ updated_at: now }).where('id', '=', task.id));
    b.event('unassigned', task.id, { actorIds: remove }).inbox(remove, task.id, 'unassigned');
    const [summary] = await taskSummaries(core, p.workspaceId, [{ ...task, updated_at: now }]);
    const result = { ...summary!, assignees: summary!.assignees.filter((a) => !remove.includes(a.id)) };
    b.idempotent(opKey('unassign_task', input.idempotencyKey), result);
    await b.commit();
    return result;
  });
}

/** An owner for a criterion: 'me', or an active person or agent in this workspace who can see the task. */
async function criterionOwner(core: Core, p: Principal, raw: string, project: ProjectAccess | null): Promise<{ id: string; kind: string }> {
  const id = raw === 'me' ? p.actorId : raw;
  const row = await core.k.selectFrom('actors')
    .leftJoin('agents', 'agents.id', 'actors.agent_id')
    .leftJoin('members', (j) => j.onRef('members.user_id', '=', 'actors.user_id').onRef('members.workspace_id', '=', 'actors.workspace_id'))
    .select(['actors.id', 'actors.kind', 'agents.status', 'members.left_at'])
    .where('actors.id', '=', id).where('actors.workspace_id', '=', p.workspaceId).executeTakeFirst();
  if (!row || row.kind === 'system') throw invalid(`Unknown owner: ${raw}`);
  if ((row.kind === 'agent' && row.status !== 'active') || (row.kind === 'user' && row.left_at !== null)) throw invalid(`Owner ${raw} is not active in this workspace`);
  const out = await outsiders(core, p.workspaceId, project, [row.id]);
  if (out.length) throw forbidden(`${outsiderSentence(out, project!)}. Add them to the project first.`);
  return { id: row.id, kind: row.kind };
}

export async function setCriterion(core: Core, p: Principal, raw: z.input<typeof criterionInput>): Promise<TaskDetail['criteria']> {
  const input = criterionInput.parse(raw);
  const task = await core.task(p, input.taskId);
  await assertCanEdit(core, p, task);
  const agent = p.kind === 'agent';
  const project = await taskProject(core, task);
  await core.idempotent(p, opKey('set_criterion', input.idempotencyKey), async () => {
    await core.checkQuota(p);
    const now = core.now();
    const b = core.batch(p);
    if (!input.criterionId) {
      if (!input.text) throw invalid('text is required to add a criterion');
      const owner = input.ownerActorId ? await criterionOwner(core, p, input.ownerActorId, project) : null;
      // An agent may ask for a person's check, but not tick it on their behalf.
      if (agent && owner?.kind === 'user' && input.met) throw forbidden('This criterion is for a person to check');
      const count = await core.k.selectFrom('criteria').select((eb) => eb.fn.countAll<number>().as('n')).where('task_id', '=', task.id).executeTakeFirst();
      const id = uuid7(now);
      b.add(core.k.insertInto('criteria').values({
        id, task_id: task.id, text: input.text, position: Number(count?.n ?? 0), owner_actor_id: owner?.id ?? null,
        met_at: input.met ? now : null, met_by_actor_id: input.met ? p.actorId : null,
      }));
      b.event('criterion_added', task.id, { criterionId: id, text: input.text, ownerActorId: owner?.id ?? null });
    } else {
      const c = await core.k.selectFrom('criteria').selectAll().where('id', '=', input.criterionId).where('task_id', '=', task.id).executeTakeFirst();
      if (!c) throw notFound('Criterion');
      const currentOwner = c.owner_actor_id ? await core.k.selectFrom('actors').select('kind').where('id', '=', c.owner_actor_id).executeTakeFirst() : undefined;
      const personOwned = currentOwner?.kind === 'user';
      if (input.remove) {
        if (agent) throw forbidden('Agents cannot remove acceptance criteria');
        b.add(core.k.deleteFrom('criteria').where('id', '=', c.id));
        b.event('criterion_removed', task.id, { criterionId: c.id, text: c.text });
      } else {
        if (agent && personOwned && (input.met !== undefined || input.text !== undefined)) throw forbidden('This criterion is for a person to check');
        if (agent && input.ownerActorId !== undefined) throw forbidden('Only people can change who checks a criterion');
        if (input.text === undefined && input.ownerActorId === undefined && input.met === undefined) throw invalid('Nothing to change: give text, met, ownerActorId or remove');
        const set: Record<string, unknown> = {};
        if (input.text !== undefined) set.text = input.text;
        if (input.ownerActorId !== undefined) set.owner_actor_id = input.ownerActorId ? (await criterionOwner(core, p, input.ownerActorId, project)).id : null;
        if (input.met !== undefined) {
          set.met_at = input.met ? c.met_at ?? now : null;
          set.met_by_actor_id = input.met ? c.met_by_actor_id ?? p.actorId : null;
        }
        if (agent) {
          // The owner must still be what we checked: a person may have taken this criterion over meanwhile.
          b.guard(sql`EXISTS (SELECT 1 FROM criteria WHERE id = ${c.id} AND owner_actor_id IS ${c.owner_actor_id})`);
        }
        b.add(core.k.updateTable('criteria').set(set).where('id', '=', c.id));
        b.event(input.met === undefined ? 'criterion_updated' : input.met ? 'criterion_met' : 'criterion_unmet', task.id, { criterionId: c.id, text: input.text ?? c.text });
        // A person ticking their check ("Reviewed by you") is their answer to a raised hand.
        if (input.met === true) await answerReviewIfNeeded(core, p, b, task);
      }
    }
    agentMayEditGuard(b, p, task.id);
    b.add(core.k.updateTable('tasks').set({ updated_at: now }).where('id', '=', task.id));
    b.idempotent(opKey('set_criterion', input.idempotencyKey), { ok: true });
    await b.commit();
    return { ok: true };
  });
  // Read directly: setting a criterion needs tasks:write, not tasks:read.
  const [actors, criteria] = await Promise.all([
    actorMap(core, p.workspaceId),
    core.k.selectFrom('criteria').selectAll().where('task_id', '=', task.id).orderBy('position').execute(),
  ]);
  return criteria.map((c) => criterionView(c, actors));
}

export async function requestReview(core: Core, p: Principal, raw: z.input<typeof requestReviewInput>): Promise<TaskSummary> {
  const input = requestReviewInput.parse(raw);
  return core.idempotent(p, opKey('request_review', input.idempotencyKey), async () => {
    const task = await core.task(p, input.taskId);
    await assertCanEdit(core, p, task);
    requireScope(p, 'comments:write');
    await core.checkQuota(p);
    const now = core.now();
    const b = core.batch(p);
    agentMayEditGuard(b, p, task.id);
    const commentId = insertComment(core, b, task.id, input.message, now);
    await linkAttachments(core, p, b, task.id, commentId, input.attachmentIds ?? []);
    const links = await linkFromText(core, b, task.id, input.message);
    b.add(core.k.updateTable('tasks').set({
      status: 'needs_attention',
      status_before_attention: task.status === 'needs_attention' ? task.status_before_attention : task.status,
      updated_at: now,
    }).where('id', '=', task.id));
    b.event('review_requested', task.id, { commentId, from: task.status });
    b.inbox(await humansToNotify(core, task), task.id, 'needs_attention');
    const [summary] = await taskSummaries(core, p.workspaceId, [{ ...task, status: 'needs_attention', updated_at: now }]);
    b.idempotent(opKey('request_review', input.idempotencyKey), summary);
    await b.commit();
    syncAfterCommit(core, p.workspaceId, links);
    return summary!;
  });
}

/**
 * Says the caller is working on a task now: it moves to Running, with an optional progress line. Always asked for,
 * never inferred from reading or commenting. A task waiting for a person stays with them.
 */
export async function startTask(core: Core, p: Principal, raw: z.input<typeof startTaskInput>): Promise<TaskSummary> {
  const input = startTaskInput.parse(raw);
  const task = await core.task(p, input.taskId);
  if (task.status === 'needs_attention') throw new HelmspaceError('review_required', 'This task is waiting for a person. Their answer sends it back to work.');
  if (task.status === 'backlog') throw invalid('This task is parked in the backlog. Someone queues it when it is ready.');
  if (CLOSED.includes(task.status)) throw invalid(`This task is ${task.status}. A person reopens it; comment on it if more work is needed.`);
  // The checks above hold when it lands: a hand raised in between makes this a conflict, not a move.
  return updateTask(core, p, { taskId: task.id, status: 'in_progress', expectedUpdatedAt: task.updated_at, ...(input.note !== undefined ? { statusNote: input.note } : {}) });
}

export async function completeTask(core: Core, p: Principal, raw: z.input<typeof completeTaskInput>): Promise<TaskSummary> {
  const input = completeTaskInput.parse(raw);
  return core.idempotent(p, opKey('complete_task', input.idempotencyKey), async () => {
    const task = await core.task(p, input.taskId);
    await assertCanEdit(core, p, task);
    await core.checkQuota(p);
    const now = core.now();
    const b = core.batch(p);
    await assertAgentMayClose(core, p, b, task.id);
    agentMayEditGuard(b, p, task.id);
    let summaryId: string | null = null;
    let links: string[] = [];
    if (input.summary) {
      requireScope(p, 'comments:write');
      summaryId = insertComment(core, b, task.id, input.summary, now);
      links = await linkFromText(core, b, task.id, input.summary);
      b.event('commented', task.id, { commentId: summaryId });
    }
    b.add(core.k.updateTable('tasks').set({ ...statusColumns(task, 'done', now), updated_at: now }).where('id', '=', task.id));
    // The summary rides along, so "Claude finished it" can show what it said.
    b.event('task_updated', task.id, { status: { from: task.status, to: 'done' }, ...(summaryId ? { commentId: summaryId } : {}) });
    await notifyStatusChange(core, p, b, task, 'done');
    const [summary] = await taskSummaries(core, p.workspaceId, [{ ...task, status: 'done', completed_at: now, updated_at: now }]);
    b.idempotent(opKey('complete_task', input.idempotencyKey), summary);
    await b.commit();
    syncAfterCommit(core, p.workspaceId, links);
    return summary!;
  });
}

export async function archiveTask(core: Core, p: Principal, raw: z.input<typeof archiveTaskInput>): Promise<TaskSummary> {
  const input = archiveTaskInput.parse(raw);
  requireScope(p, 'tasks:write');
  const task = await core.task(p, input.taskId);
  await assertCanEdit(core, p, task);
  if (p.kind === 'agent' && task.created_by_actor_id !== p.actorId) throw forbidden('Agents can only archive tasks they created');
  if (p.kind === 'agent' && input.archived) {
    // Archiving hides a task from people: not while it waits for one.
    if (task.status === 'needs_attention') throw new HelmspaceError('review_required', 'This task is waiting for a person. It can be archived after they answer.');
    if ((await unmetPersonCriteria(core, task.id)) > 0) throw new HelmspaceError('review_required', 'A person still has to check this task. Use request_review instead.');
  }
  await core.checkQuota(p);
  const now = core.now();
  const b = core.batch(p);
  agentMayEditGuard(b, p, task.id);
  b.add(core.k.updateTable('tasks').set({ archived_at: input.archived ? now : null, updated_at: now }).where('id', '=', task.id));
  b.event(input.archived ? 'task_archived' : 'task_unarchived', task.id, {});
  await b.commit();
  return (await taskSummaries(core, p.workspaceId, [{ ...task, archived_at: input.archived ? now : null }]))[0]!;
}

export async function deleteTask(core: Core, p: Principal, taskId: string): Promise<void> {
  const task = await core.task(p, taskId);
  if (!isAdmin(p)) throw forbidden('Only owners and admins can delete tasks');
  await core.checkQuota(p);
  const now = core.now();
  const b = core.batch(p);
  b.add(core.k.updateTable('tasks').set({ deleted_at: now, updated_at: now }).where('id', '=', task.id));
  // Sub-tasks stay, as top-level tasks.
  b.add(core.k.updateTable('tasks').set({ parent_task_id: null, updated_at: now }).where('parent_task_id', '=', task.id));
  b.add(core.k.deleteFrom('tasks_fts').where('task_id', '=', task.id));
  b.event('task_deleted', task.id, { title: task.title });
  await b.commit();
}
