import { sql, type RawBuilder, type SqlBool } from 'kysely';
import type { ActorKind } from '@helmspace/db';
import type { Core } from '../core';
import { notFound } from '../errors';
import type { Principal } from '../principal';

/**
 * Private projects. A project is open to the whole workspace, or private to its members. Members are people;
 * an agent sees what the person who connected it sees. Everything under a private project (tasks, sub-tasks,
 * comments, files, activity, inbox items, events) is invisible to everyone else: for them it does not exist.
 */

/** Scheduled runs act for the workspace and see every project. */
export const EVERYONE = Symbol('everyone');
export type Viewer = string | typeof EVERYONE;

/** Whose project memberships decide what this principal sees: the person, or for an agent, its person. */
export function viewerOf(p: Principal): Viewer {
  if (p.kind === 'user') return p.userId ?? '';
  if (p.kind === 'agent') return p.ownerUserId ?? '';
  return EVERYONE;
}

/** Schedule runs act for the workspace: the schedule's author was checked when it was saved. */
export const ANY_OWNER = Symbol('any owner');

/**
 * The person whose agents this principal may assign: a member's own, or for an agent, the member who connected it.
 * Agents work for their person, so everyone else reaches them by assigning that person.
 */
export function agentOwnerFor(p: Principal): string | typeof ANY_OWNER | null {
  if (p.kind === 'system') return ANY_OWNER;
  return (p.kind === 'user' ? p.userId : p.ownerUserId) ?? null;
}

/**
 * Whether a mention still reaches an agent when its work is handed out: one from its person (or their other agents)
 * always does; anyone else's only while the agent is assigned to the task. Comments refuse the rest when written, so
 * this catches the one case left: the agent was taken off the task after the mention.
 */
export const mentionReaches = (m: { assigned: unknown; fromUserId: string | null; fromOwnerId: string | null }, ownerUserId: string): boolean =>
  !!m.assigned || m.fromUserId === ownerUserId || m.fromOwnerId === ownerUserId;

/**
 * SQL condition on a tasks row: the viewer can see it. Its project is visible (no project, an open one, or a private one
 * the viewer is in), or the task was opened to the whole workspace. `table` prefixes the columns ("tasks.").
 */
export function canSee(viewer: Viewer, table = ''): RawBuilder<SqlBool> {
  if (viewer === EVERYONE) return sql<SqlBool>`1 = 1`;
  const col = sql.ref(`${table}project_id`);
  return sql<SqlBool>`(${col} IS NULL OR ${sql.ref(`${table}open_to_workspace`)} = 1
    OR ${col} IN (SELECT id FROM projects WHERE private = 0 UNION SELECT project_id FROM project_members WHERE user_id = ${viewer}))`;
}

/** Private projects in the workspace this principal is not in (for filtering rows that only name a project id). */
export async function hiddenProjects(core: Core, p: Principal): Promise<Set<string>> {
  const viewer = viewerOf(p);
  if (viewer === EVERYONE) return new Set();
  const rows = await core.k.selectFrom('projects').select('id').where('workspace_id', '=', p.workspaceId).where('private', '=', 1)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('project_members').select('user_id').whereRef('project_members.project_id', '=', 'projects.id').where('project_members.user_id', '=', viewer))))
    .execute();
  return new Set(rows.map((r) => r.id));
}

export interface ProjectAccess { id: string; name: string; private: boolean; members: Set<string> }

async function members(core: Core, projectId: string): Promise<Set<string>> {
  const rows = await core.k.selectFrom('project_members').select('user_id').where('project_id', '=', projectId).execute();
  return new Set(rows.map((r) => r.user_id));
}

/** The project and who is in it, without checking the viewer (for system work). */
export async function projectAccess(core: Core, workspaceId: string, projectId: string): Promise<ProjectAccess | null> {
  const row = await core.k.selectFrom('projects').select(['id', 'name', 'private']).where('id', '=', projectId).where('workspace_id', '=', workspaceId).executeTakeFirst();
  if (!row) return null;
  return { id: row.id, name: row.name, private: !!row.private, members: row.private ? await members(core, row.id) : new Set() };
}

/**
 * Who can see a task, as its project says. A task opened to the workspace is as open as an open project's: everyone in
 * the workspace can be assigned, mentioned and told about it.
 */
export async function taskProject(core: Core, task: { workspace_id: string; project_id: string | null; open_to_workspace?: number }): Promise<ProjectAccess | null> {
  const project = task.project_id ? await projectAccess(core, task.workspace_id, task.project_id) : null;
  return project && task.open_to_workspace ? { ...project, private: false, members: new Set() } : project;
}

/** A project the principal can see. A private project they are not in is not found, the same as one that does not exist. */
export async function visibleProject(core: Core, p: Principal, projectId: string): Promise<ProjectAccess> {
  const project = await projectAccess(core, p.workspaceId, projectId);
  const viewer = viewerOf(p);
  if (!project || (project.private && viewer !== EVERYONE && !project.members.has(viewer))) throw notFound('Project');
  return project;
}

export interface Outsider { actorId: string; kind: ActorKind; name: string; personName: string; personUserId: string | null }

/** Of these actors, the ones who cannot see the project: people not in it, and agents whose person is not in it. */
export async function outsiders(core: Core, workspaceId: string, project: ProjectAccess | null, actorIds: string[]): Promise<Outsider[]> {
  if (!project?.private || actorIds.length === 0) return [];
  const rows = await core.k.selectFrom('actors')
    .leftJoin('agents', 'agents.id', 'actors.agent_id')
    .leftJoin('users as owner', 'owner.id', 'agents.approved_by_user_id')
    .select(['actors.id', 'actors.kind', 'actors.display_name', 'actors.user_id', 'agents.approved_by_user_id as ownerUserId', 'owner.name as ownerName'])
    .where('actors.workspace_id', '=', workspaceId).where('actors.id', 'in', [...new Set(actorIds)]).execute();
  return rows
    .filter((r) => r.kind !== 'system')
    .map((r) => ({
      actorId: r.id,
      kind: r.kind,
      name: r.display_name,
      personName: r.kind === 'user' ? r.display_name : r.ownerName ?? r.display_name,
      personUserId: r.kind === 'user' ? r.user_id : r.ownerUserId,
    }))
    .filter((r) => !r.personUserId || !project.members.has(r.personUserId));
}

/** "Dana Lee isn't in Rebrand" or "Dana Lee and Sam Ortiz aren't in Rebrand". */
export function outsiderSentence(list: Outsider[], project: { name: string }): string {
  const names = [...new Set(list.map((o) => o.personName))];
  const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${who} ${names.length === 1 ? "isn't" : "aren't"} in ${project.name}`;
}
