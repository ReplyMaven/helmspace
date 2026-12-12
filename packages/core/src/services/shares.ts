/**
 * Public links. A person shares a task, and anyone with the link can read it and its sub-tasks without signing in: the
 * brief, acceptance criteria, files and the conversation (comments and raised hands). Nobody's email, nothing of the
 * workspace's other tasks, and no way to change anything. Turning the link off kills it; sharing again makes a new one.
 *
 * Who can see a task inside Helmspace stays with its project. A link is an extra way in, for this task only, so it is
 * a person's decision, as making a project private is. An admin can turn public links off for the workspace: then no
 * new ones are made and existing ones stop opening until it is turned back on.
 */
import { sql } from 'kysely';
import type { TaskStatus, TasksTable } from '@helmspace/db';
import type { Core } from '../core';
import { forbidden, invalid, notFound } from '../errors';
import { requirePerson, requireScope, type Principal } from '../principal';
import { chunks, ipBucket, parseJson, randomToken, sha256 } from '../util';
import { projectAccess } from './access';
import { avatarUrl } from './avatars';
import { signedFileUrl } from './files';
import { actorMap, type ActorRef } from './views';

export const TOKEN_PURPOSE = 'task-share-token';
/** Views of shared tasks one address may load a minute. */
const VIEWS_PER_MINUTE = 120;
/** The newest messages a shared task shows. */
const MAX_MESSAGES = 300;

export interface ShareView {
  url: string;
  createdAt: number;
  createdBy: ActorRef | null;
  /** False while an admin has public links turned off: the link is kept but does not open. */
  active: boolean;
}

export const shareUrl = (core: Core, token: string) => `${core.ports.config.publicUrl}/s/${token}`;

/** The task's own link, for people who can see the task. */
export async function shareOf(core: Core, workspaceId: string, taskId: string, actors: Map<string, ActorRef>): Promise<ShareView | null> {
  const row = await core.k.selectFrom('task_shares').selectAll().where('task_id', '=', taskId).executeTakeFirst();
  if (!row) return null;
  const token = await core.unseal(TOKEN_PURPOSE, row.token);
  if (!token) return null;
  return { url: shareUrl(core, token), createdAt: row.created_at, createdBy: actors.get(row.created_by_actor_id) ?? null, active: (await core.settings(workspaceId)).publicLinks };
}

/** The nearest task above this one with a link, whose link shows this one too. */
export async function sharedThrough(core: Core, task: Pick<TasksTable, 'id' | 'parent_task_id'>): Promise<{ taskId: string; number: number } | null> {
  if (!task.parent_task_id) return null;
  const row = await sql<{ id: string; number: number }>`
    WITH RECURSIVE up(id, parent, depth) AS (
      SELECT id, parent_task_id, 0 FROM tasks WHERE id = ${task.parent_task_id}
      UNION ALL SELECT t.id, t.parent_task_id, up.depth + 1 FROM tasks t JOIN up ON t.id = up.parent WHERE up.depth < 50
    )
    SELECT up.id, tasks.number FROM up JOIN task_shares ON task_shares.task_id = up.id JOIN tasks ON tasks.id = up.id
    WHERE tasks.deleted_at IS NULL ORDER BY up.depth LIMIT 1`.execute(core.k);
  const hit = row.rows[0];
  return hit ? { taskId: hit.id, number: hit.number } : null;
}

/** Makes the task's public link, or returns the one it has. */
export async function share(core: Core, p: Principal, taskId: string): Promise<ShareView> {
  requirePerson(p);
  requireScope(p, 'tasks:write');
  const task = await core.task(p, taskId);
  if (!(await core.settings(p.workspaceId)).publicLinks) throw forbidden('Public links are turned off for this workspace');
  const actors = await actorMap(core, p.workspaceId);
  const existing = await shareOf(core, p.workspaceId, task.id, actors);
  if (existing) return existing;
  const token = randomToken(24);
  await core.batch(p)
    .add(core.k.insertInto('task_shares').values({
      task_id: task.id, workspace_id: p.workspaceId, token_hash: await sha256(token),
      token: await core.seal(TOKEN_PURPOSE, token), created_by_actor_id: p.actorId, created_at: core.now(),
    }).onConflict((oc) => oc.column('task_id').doNothing()))
    .event('task_shared', task.id, {})
    .commit();
  // Someone else may have shared it at the same moment: theirs is the link.
  return (await shareOf(core, p.workspaceId, task.id, actors))!;
}

/** Turns the task's public link off. The link stops working at once; sharing again makes a new one. */
export async function unshare(core: Core, p: Principal, taskId: string): Promise<void> {
  requirePerson(p);
  requireScope(p, 'tasks:write');
  const task = await core.task(p, taskId);
  const row = await core.k.selectFrom('task_shares').select('task_id').where('task_id', '=', task.id).executeTakeFirst();
  if (!row) return;
  await core.batch(p).add(core.k.deleteFrom('task_shares').where('task_id', '=', task.id)).event('task_unshared', task.id, {}).commit();
}

// ---------------------------------------------------------------- opening a task to the workspace

/** The nearest task above this one that is open to the workspace, which opens this one too. */
export async function openThrough(core: Core, task: Pick<TasksTable, 'parent_task_id'>): Promise<{ number: number } | null> {
  if (!task.parent_task_id) return null;
  const parent = await core.k.selectFrom('tasks').select(['number', 'open_to_workspace']).where('id', '=', task.parent_task_id).executeTakeFirst();
  return parent?.open_to_workspace ? { number: parent.number } : null;
}

/**
 * Opens a task in a private project, and every sub-task under it, to everyone in the workspace, or closes it to the
 * project's members again. Its members decide (or their agents, for them): only they can see it to begin with.
 * New sub-tasks of an open task are open too; moving it to another project closes it.
 */
export async function setOpen(core: Core, p: Principal, taskId: string, open: boolean): Promise<void> {
  const person = requirePerson(p);
  requireScope(p, 'tasks:write');
  const task = await core.task(p, taskId);
  const project = task.project_id ? await projectAccess(core, p.workspaceId, task.project_id) : null;
  if (!project?.private) throw invalid('Everyone in the workspace can already see this task.');
  if (!project.members.has(person)) throw forbidden(`Only members of ${project.name} can change who sees its tasks.`);
  if (!open && task.parent_task_id) {
    const through = await openThrough(core, task);
    if (through) throw invalid(`It is open because its parent task is. Close ${(await core.settings(p.workspaceId)).key}-${through.number} instead.`);
  }
  if (!!task.open_to_workspace === open) return;
  await core.batch(p)
    .add(sql`WITH RECURSIVE sub(id) AS (SELECT ${task.id} UNION ALL SELECT t.id FROM tasks t JOIN sub ON t.parent_task_id = sub.id)
             UPDATE tasks SET open_to_workspace = ${open ? 1 : 0}, updated_at = ${core.now()} WHERE id IN (SELECT id FROM sub)`.compile(core.k))
    .event('task_access_changed', task.id, { openToWorkspace: open, projectId: project.id })
    .commit();
}

// ---------------------------------------------------------------- what the link shows

/** Someone as a shared page shows them: a name and a face, never an email. */
export interface PublicActor { id: string; name: string; kind: ActorRef['kind']; app?: string; avatarUrl?: string | null }

export interface PublicFile { id: string; filename: string; contentType: string; size: number | null; meta: Record<string, unknown>; url: string }

export interface PublicTaskRef { ref: string; title: string; status: TaskStatus; assignees: PublicActor[] }

export interface PublicMessage {
  id: string;
  /** A raised hand: the author asked a person for something. */
  hand: boolean;
  author: PublicActor | null;
  body: string;
  createdAt: number;
  editedAt: number | null;
  files: PublicFile[];
}

export interface PublicTaskView {
  /** `slug` lets a member who opens the link go to the task in Helmspace. */
  workspace: { name: string; slug: string; logoUrl: string | null };
  /** The task the link was made for; the page shows it or one of its sub-tasks. */
  root: { ref: string; title: string };
  task: {
    ref: string; title: string; status: TaskStatus; priority: number; dueDate: string | null; createdAt: number; updatedAt: number;
    completedAt: number | null; description: string; criteria: { text: string; met: boolean }[]; assignees: PublicActor[];
    labels: { name: string; color: string }[];
    /** The task above this one, when the link covers it too. */
    parent: PublicTaskRef | null;
    subtasks: PublicTaskRef[];
    /** Files not posted with a message. */
    files: PublicFile[];
  };
  messages: PublicMessage[];
  /** Everyone a message mentions, so mentions read as names. */
  people: PublicActor[];
}

/**
 * Email addresses never reach a shared page. Accounts' emails are never sent at all; this masks any address someone
 * typed into what the page shows (a name, the brief, a comment, a file name), mailto links included.
 */
const EMAIL = /(?:mailto:)?[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
export const hideEmails = (text: string) => text.replace(EMAIL, (m) => (m.startsWith('mailto:') ? '#' : '(email hidden)'));

const publicActor = (a: ActorRef): PublicActor => ({
  id: a.id, name: hideEmails(a.name), kind: a.kind, ...(a.app ? { app: a.app } : {}), ...(a.kind === 'user' ? { avatarUrl: a.avatarUrl ?? null } : {}),
});

const MENTION = /@\[actor:([A-Za-z0-9-]{1,64})\]/g;

/**
 * The shared task, or one of its sub-tasks (`ref` such as "MKT-14"), for anyone holding the link. Anything else, a link
 * that was turned off, or public links turned off for the workspace: not found, all alike.
 */
export async function view(core: Core, token: string, ref: string | null, ctx: { ip: string | null }): Promise<PublicTaskView> {
  await core.rateLimit(`share-view:${ipBucket(ctx.ip)}`, VIEWS_PER_MINUTE, 60_000);
  const missing = notFound('Link');
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw missing;
  const share = await core.k.selectFrom('task_shares').selectAll().where('token_hash', '=', await sha256(token)).executeTakeFirst();
  if (!share) throw missing;
  const settings = await core.settings(share.workspace_id);
  if (!settings.publicLinks) throw missing;
  const root = await core.k.selectFrom('tasks').selectAll().where('id', '=', share.task_id).where('deleted_at', 'is', null).executeTakeFirst();
  if (!root) throw missing;
  const number = ref === null ? root.number : /^(?:[A-Za-z]+-)?(\d{1,9})$/.exec(ref)?.[1];
  if (number === undefined) throw missing;
  const task = Number(number) === root.number ? root : await descendant(core, root, Number(number));
  if (!task) throw missing;

  const ws = share.workspace_id;
  const key = settings.key;
  const [workspace, actors, criteria, assignees, labels, subtasks, comments, hands, files] = await Promise.all([
    core.k.selectFrom('workspaces').select(['name', 'slug', 'logo_key']).where('id', '=', ws).executeTakeFirstOrThrow(),
    actorMap(core, ws),
    core.k.selectFrom('criteria').select(['text', 'met_at']).where('task_id', '=', task.id).orderBy('position').execute(),
    core.k.selectFrom('task_assignees').select(['task_id', 'actor_id']).orderBy('assigned_at').where('task_id', '=', task.id).execute(),
    core.k.selectFrom('task_labels').innerJoin('labels', 'labels.id', 'task_labels.label_id').select(['labels.name', 'labels.color']).where('task_labels.task_id', '=', task.id).execute(),
    core.k.selectFrom('tasks').selectAll().where('parent_task_id', '=', task.id).where('deleted_at', 'is', null).orderBy('sort_key').execute(),
    core.k.selectFrom('comments').selectAll().where('task_id', '=', task.id).where('deleted_at', 'is', null).orderBy('created_at', 'desc').limit(MAX_MESSAGES).execute(),
    core.k.selectFrom('activity_events').select(['type', 'payload']).where('task_id', '=', task.id).where('type', 'in', ['review_requested', 'permission_asked']).execute(),
    core.k.selectFrom('attachments').selectAll().where('task_id', '=', task.id).where('status', '=', 'ready').where('deleted_at', 'is', null).orderBy('created_at').execute(),
  ]);
  const actor = (id: string) => (actors.has(id) ? publicActor(actors.get(id)!) : null);
  const refOf = (n: number) => `${key}-${n}`;
  const subAssignees = await assigneesOf(core, subtasks.map((s) => s.id));
  const summary = (t: TasksTable): PublicTaskRef => ({
    ref: refOf(t.number), title: hideEmails(t.title), status: t.status, assignees: (subAssignees.get(t.id) ?? []).flatMap((id) => actor(id) ?? []),
  });
  const parent = task.id !== root.id && task.parent_task_id
    ? await core.k.selectFrom('tasks').selectAll().where('id', '=', task.parent_task_id).executeTakeFirst()
    : undefined;
  const parentAssignees = parent ? await assigneesOf(core, [parent.id]) : new Map<string, string[]>();
  const commentOf = (h: (typeof hands)[number]) => parseJson<{ commentId?: string }>(h.payload, {}).commentId;
  const handIds = new Set(hands.filter((h) => h.type === 'review_requested').map(commentOf));
  // A session's question names a file or a command on someone's machine: it stays in the workspace.
  const questionIds = new Set(hands.filter((h) => h.type === 'permission_asked').map(commentOf));
  const fileView = async (a: (typeof files)[number]): Promise<PublicFile> => ({
    id: a.id, filename: hideEmails(a.filename), contentType: a.content_type, size: a.size, meta: parseJson(a.meta, {}), url: await signedFileUrl(core, a.id),
  });
  const shown = comments.reverse().filter((c) => !questionIds.has(c.id));
  const messages: PublicMessage[] = await Promise.all(shown.map(async (c) => ({
    id: c.id, hand: handIds.has(c.id), author: actor(c.actor_id), body: hideEmails(c.body_md), createdAt: c.created_at, editedAt: c.edited_at,
    files: await Promise.all(files.filter((f) => f.comment_id === c.id).map(fileView)),
  })));
  const mentioned = new Set(shown.flatMap((c) => [...c.body_md.matchAll(MENTION)].map((m) => m[1]!)));
  return {
    workspace: { name: hideEmails(workspace.name), slug: workspace.slug, logoUrl: avatarUrl(core.ports.config.filesUrl, workspace.logo_key) },
    root: { ref: refOf(root.number), title: hideEmails(root.title) },
    task: {
      ref: refOf(task.number), title: hideEmails(task.title), status: task.status, priority: task.priority, dueDate: task.due_date, createdAt: task.created_at,
      updatedAt: task.updated_at, completedAt: task.completed_at, description: hideEmails(task.description_md),
      criteria: criteria.map((c) => ({ text: hideEmails(c.text), met: c.met_at !== null })),
      assignees: assignees.flatMap((a) => actor(a.actor_id) ?? []),
      labels: labels.map((l) => ({ name: hideEmails(l.name), color: l.color })),
      parent: parent && !parent.deleted_at
        ? { ref: refOf(parent.number), title: hideEmails(parent.title), status: parent.status, assignees: (parentAssignees.get(parent.id) ?? []).flatMap((id) => actor(id) ?? []) }
        : null,
      subtasks: subtasks.map(summary),
      files: await Promise.all(files.filter((f) => !f.comment_id || !shown.some((c) => c.id === f.comment_id)).map(fileView)),
    },
    messages,
    people: [...mentioned].flatMap((id) => actor(id) ?? []),
  };
}

/** The task numbered `number` if it is under `root` (at any depth), else undefined. */
async function descendant(core: Core, root: TasksTable, number: number): Promise<TasksTable | undefined> {
  const target = await core.k.selectFrom('tasks').selectAll().where('workspace_id', '=', root.workspace_id).where('number', '=', number)
    .where('deleted_at', 'is', null).executeTakeFirst();
  if (!target?.parent_task_id) return undefined;
  const up = await sql<{ id: string }>`
    WITH RECURSIVE up(id, parent, depth) AS (
      SELECT id, parent_task_id, 0 FROM tasks WHERE id = ${target.parent_task_id}
      UNION ALL SELECT t.id, t.parent_task_id, up.depth + 1 FROM tasks t JOIN up ON t.id = up.parent WHERE up.depth < 50
    )
    SELECT id FROM up WHERE id = ${root.id}`.execute(core.k);
  return up.rows.length ? target : undefined;
}

async function assigneesOf(core: Core, taskIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const part of chunks(taskIds)) {
    const rows = await core.k.selectFrom('task_assignees').select(['task_id', 'actor_id']).where('task_id', 'in', part).orderBy('assigned_at').execute();
    for (const r of rows) out.set(r.task_id, [...(out.get(r.task_id) ?? []), r.actor_id]);
  }
  return out;
}
