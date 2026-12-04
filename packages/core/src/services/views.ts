import type { ActorKind, TaskStatus, TasksTable } from '@helmspace/db';
import type { Core } from '../core';
import { chunks, parseJson } from '../util';
import { avatarUrl } from './avatars';
import type { GithubLinkView } from './github';
import type { ShareView } from './shares';

export interface ActorRef {
  id: string;
  name: string;
  kind: ActorKind;
  app?: string;
  /** For agents: the actor id of the member who connected it. Agents work for that person and show beside them. */
  ownerId?: string;
  /** For agents that are suspended or disconnected: kept for history, not offered anywhere. */
  inactive?: boolean;
  /** For people: their profile photo, or null when they have none. Agents show their app's logo. */
  avatarUrl?: string | null;
}

export interface TaskSummary {
  id: string;
  ref: string;
  number: number;
  title: string;
  status: TaskStatus;
  /** Short progress line set by whoever works on it, e.g. "Rendering clip 2 of 3". */
  statusNote: string | null;
  priority: number;
  dueDate: string | null;
  projectId: string | null;
  parentTaskId: string | null;
  assignees: ActorRef[];
  labels: { id: string; name: string; color: string }[];
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  archived: boolean;
  sortKey: string;
  /** The task in the app, to hand to a person. */
  url: string;
}

export interface Criterion {
  id: string;
  text: string;
  position: number;
  ownerActorId: string | null;
  met: boolean;
  metAt: number | null;
  metBy: ActorRef | null;
}

export interface AttachmentView {
  id: string;
  filename: string;
  contentType: string;
  size: number | null;
  meta: Record<string, unknown>;
  uploadedBy: ActorRef | null;
  createdAt: number;
  commentId: string | null;
  url: string;
}

export interface TaskDetail extends TaskSummary {
  description: string;
  /** Its project, with the project's one-line summary and its brief, when you can see the project. */
  project: { id: string; name: string; summary: string; description: string } | null;
  statusBeforeAttention: TaskStatus | null;
  createdBy: ActorRef | null;
  criteria: Criterion[];
  subtasks: TaskSummary[];
  attachments: AttachmentView[];
  scheduleId: string | null;
  /** Pull requests and issues linked to the task, oldest first. */
  github: GithubLinkView[];
  /** The task's public link, when it has one. */
  share: ShareView | null;
  /** The task above it whose public link shows this one too. */
  sharedThrough: { ref: string } | null;
  /** In a private project: everyone in the workspace can see it too (with its sub-tasks). */
  openToWorkspace: boolean;
  /** The task above it that opened it to the workspace; while that one is open, so is this. */
  openThrough: { ref: string } | null;
}

/** Loads every actor of a workspace once per request; workspaces are small. */
export async function actorMap(core: Core, workspaceId: string): Promise<Map<string, ActorRef>> {
  const rows = await core.k
    .selectFrom('actors')
    .leftJoin('agents', 'agents.id', 'actors.agent_id')
    .leftJoin('actors as owner', (j) => j.onRef('owner.user_id', '=', 'agents.approved_by_user_id').onRef('owner.workspace_id', '=', 'actors.workspace_id'))
    .leftJoin('users', 'users.id', 'actors.user_id')
    .select(['actors.id', 'actors.display_name', 'actors.kind', 'agents.app', 'agents.status', 'owner.id as ownerId', 'users.avatar_key'])
    .where('actors.workspace_id', '=', workspaceId)
    .execute();
  return new Map(rows.map((r) => [r.id, actorRef(r, core.ports.config.filesUrl)]));
}

/** `filesUrl` is where people's photos are served (rows carry the person's avatar_key). */
export function actorRef(r: { id: string; display_name: string; kind: ActorKind; app: string | null; ownerId: string | null; status?: string | null; avatar_key?: string | null }, filesUrl: string): ActorRef {
  // The workspace's GitHub actor (services/github) wears GitHub's mark, as an agent wears its app's.
  const app = r.app ?? (r.kind === 'system' && r.id.startsWith('github-') ? 'github' : null);
  return {
    id: r.id, name: r.display_name, kind: r.kind, ...(app ? { app } : {}), ...(r.ownerId ? { ownerId: r.ownerId } : {}), ...(r.status && r.status !== 'active' ? { inactive: true } : {}),
    ...(r.kind === 'user' ? { avatarUrl: avatarUrl(filesUrl, r.avatar_key) } : {}),
  };
}

export async function taskSummaries(core: Core, workspaceId: string, tasks: TasksTable[]): Promise<TaskSummary[]> {
  if (tasks.length === 0) return [];
  const ids = tasks.map((t) => t.id);
  const parts = chunks(ids);
  const [settings, base, actors, assignees, labels] = await Promise.all([
    core.settings(workspaceId),
    core.appUrl(workspaceId),
    actorMap(core, workspaceId),
    Promise.all(parts.map((part) => core.k.selectFrom('task_assignees').select(['task_id', 'actor_id', 'assigned_at']).where('task_id', 'in', part).execute()))
      .then((rows) => rows.flat().sort((a, b) => a.assigned_at - b.assigned_at)),
    Promise.all(parts.map((part) => core.k
      .selectFrom('task_labels')
      .innerJoin('labels', 'labels.id', 'task_labels.label_id')
      .select(['task_labels.task_id', 'labels.id', 'labels.name', 'labels.color'])
      .where('task_labels.task_id', 'in', part)
      .execute())).then((rows) => rows.flat()),
  ]);
  return tasks.map((t) => ({
    id: t.id,
    ref: `${settings.key}-${t.number}`,
    number: t.number,
    title: t.title,
    status: t.status,
    statusNote: t.status_note,
    priority: t.priority,
    dueDate: t.due_date,
    projectId: t.project_id,
    parentTaskId: t.parent_task_id,
    assignees: assignees.filter((a) => a.task_id === t.id).flatMap((a) => actors.get(a.actor_id) ?? []),
    labels: labels.filter((l) => l.task_id === t.id).map((l) => ({ id: l.id, name: l.name, color: l.color })),
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    completedAt: t.completed_at,
    archived: t.archived_at !== null,
    sortKey: t.sort_key,
    url: `${base}/t/${settings.key}-${t.number}`,
  }));
}

export function attachmentView(
  a: { id: string; filename: string; content_type: string; size: number | null; meta: string; actor_id: string; created_at: number; comment_id: string | null },
  actors: Map<string, ActorRef>,
  url: string,
): AttachmentView {
  return {
    id: a.id,
    filename: a.filename,
    contentType: a.content_type,
    size: a.size,
    meta: parseJson(a.meta, {}),
    uploadedBy: actors.get(a.actor_id) ?? null,
    createdAt: a.created_at,
    commentId: a.comment_id,
    url,
  };
}

/** A task's ref (MKT-12) and its address in the app, for messages that send a person to it. */
export async function taskLink(core: Core, task: Pick<TasksTable, 'workspace_id' | 'number' | 'title'>): Promise<{ ref: string; url: string; name: string }> {
  const [settings, base] = await Promise.all([core.settings(task.workspace_id), core.appUrl(task.workspace_id)]);
  const ref = `${settings.key}-${task.number}`;
  return { ref, url: `${base}/t/${ref}`, name: `${ref} “${task.title}”` };
}
