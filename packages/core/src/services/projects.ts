import { sql } from 'kysely';
import type { z } from 'zod';
import { OPEN_STATUSES, type ProjectStatus } from '@helmspace/db';
import type { Core } from '../core';
import { asNotFound, forbidden, invalid, notFound } from '../errors';
import { isAdmin, requireScope, requireUser, type Principal } from '../principal';
import { suggestProjectIcon, type ProjectIcon } from '../project-icons';
import { createProjectInput, projectMembersInput, updateProjectInput } from '../schemas';
import { parseJson, uuid7 } from '../util';
import { EVERYONE, outsiders, outsiderSentence, projectAccess, viewerOf, visibleProject, type ProjectAccess } from './access';
import { actorMap } from './views';

/**
 * Projects with their glyph, status, dates and lead, how many of their top-level tasks are done (progress), and who can
 * see them. Completed and canceled ones are listed too. Private projects show only to their members, and to owners and
 * admins (who see the name and members, and can join).
 */
export async function listProjects(core: Core, p: Principal) {
  requireScope(p, 'tasks:read');
  const viewer = viewerOf(p);
  const rows = await core.k.selectFrom('projects')
    .select(['id', 'name', 'color', 'icon', 'archived_at', 'private', 'status', 'start_date', 'target_date', 'lead_actor_id'])
    .where('workspace_id', '=', p.workspaceId).orderBy('name').execute();
  const actors = rows.some((r) => r.lead_actor_id) ? await actorMap(core, p.workspaceId) : new Map();
  const memberRows = await core.k.selectFrom('project_members')
    .innerJoin('projects', 'projects.id', 'project_members.project_id')
    .innerJoin('actors', (j) => j.onRef('actors.user_id', '=', 'project_members.user_id').onRef('actors.workspace_id', '=', 'projects.workspace_id'))
    .innerJoin('members', (j) => j.onRef('members.user_id', '=', 'project_members.user_id').onRef('members.workspace_id', '=', 'projects.workspace_id'))
    .select(['project_members.project_id', 'project_members.user_id', 'actors.id as actorId'])
    .where('projects.workspace_id', '=', p.workspaceId).where('members.left_at', 'is', null)
    .orderBy('project_members.created_at').orderBy('project_members.user_id').execute();
  const counts = await core.k.selectFrom('tasks')
    .select((eb) => ['project_id', eb.fn.countAll<number>().as('total'), eb.fn.sum<number>(sql<number>`CASE WHEN status = 'done' THEN 1 ELSE 0 END`).as('done')])
    .where('workspace_id', '=', p.workspaceId).where('project_id', 'is not', null).where('parent_task_id', 'is', null)
    .where('deleted_at', 'is', null).where('archived_at', 'is', null).where('status', '!=', 'canceled')
    .groupBy('project_id').execute();
  const by = new Map(counts.map((c) => [c.project_id, { done: Number(c.done ?? 0), total: Number(c.total) }]));
  const admin = isAdmin(p);
  return rows.flatMap((r) => {
    const members = r.private ? memberRows.filter((m) => m.project_id === r.id) : [];
    const member = !r.private || viewer === EVERYONE || members.some((m) => m.user_id === viewer);
    if (!member && !admin) return [];
    return [{
      id: r.id, name: r.name, color: r.color, archived_at: r.archived_at,
      icon: (r.icon as ProjectIcon | null) ?? suggestProjectIcon(r.name),
      private: !!r.private,
      status: r.status, startDate: r.start_date, targetDate: r.target_date,
      lead: (r.lead_actor_id && actors.get(r.lead_actor_id)) || null,
      memberIds: members.map((m) => m.actorId),
      member,
      progress: member ? by.get(r.id) ?? { done: 0, total: 0 } : { done: 0, total: 0 },
    }];
  });
}

/** One project as listProjects shows it, with its brief. A private project shows only to its members. */
export async function getProject(core: Core, p: Principal, projectId: string) {
  const project = (await listProjects(core, p)).find((x) => x.id === projectId && x.member);
  if (!project) throw notFound('Project');
  const row = await core.k.selectFrom('projects').select('description_md').where('id', '=', project.id).executeTakeFirstOrThrow();
  return { ...project, description: row.description_md };
}

/** User ids for actor ids of people who are active members of the workspace. */
async function peopleUserIds(core: Core, p: Principal, actorIds: string[]): Promise<string[]> {
  const ids = [...new Set(actorIds.map((a) => (a === 'me' ? p.actorId : a)))];
  if (!ids.length) return [];
  const rows = await core.k.selectFrom('actors')
    .innerJoin('members', (j) => j.onRef('members.user_id', '=', 'actors.user_id').onRef('members.workspace_id', '=', 'actors.workspace_id'))
    .select(['actors.id', 'actors.user_id']).where('actors.workspace_id', '=', p.workspaceId).where('actors.id', 'in', ids)
    .where('actors.kind', '=', 'user').where('members.left_at', 'is', null).execute();
  const missing = ids.filter((i) => !rows.some((r) => r.id === i));
  if (missing.length) throw invalid(`Not a person in this workspace: ${missing.join(', ')}. Projects have people as members; their agents come with them.`);
  return rows.map((r) => r.user_id!);
}

/**
 * A project's lead: a person who is still a member or an agent that is still connected (never the system).
 * In a private project, someone who can see it.
 */
async function checkLead(core: Core, p: Principal, leadId: string, project: ProjectAccess | null): Promise<string> {
  const id = leadId === 'me' ? p.actorId : leadId;
  const row = await core.k.selectFrom('actors')
    .leftJoin('agents', 'agents.id', 'actors.agent_id')
    .leftJoin('members', (j) => j.onRef('members.user_id', '=', 'actors.user_id').onRef('members.workspace_id', '=', 'actors.workspace_id'))
    .select(['actors.kind', 'agents.status', 'members.user_id as memberId', 'members.left_at'])
    .where('actors.workspace_id', '=', p.workspaceId).where('actors.id', '=', id).executeTakeFirst();
  const active = row?.kind === 'user' ? !!row.memberId && row.left_at === null : row?.kind === 'agent' && row.status === 'active';
  if (!active) throw invalid(`Not a person or agent in this workspace: ${leadId}. A project's lead is a person or a connected agent.`);
  const out = await outsiders(core, p.workspaceId, project, [id]);
  if (out.length) throw invalid(`${outsiderSentence(out, project!)}, so they cannot lead it. Add them to the project first.`);
  return id;
}

/** The member a lead stands for: the person, or for an agent, the person who connected it. */
async function leadPerson(core: Core, workspaceId: string, actorId: string): Promise<string | null> {
  const row = await core.k.selectFrom('actors').leftJoin('agents', 'agents.id', 'actors.agent_id')
    .innerJoin('members', (j) => j.on((eb) => eb.or([eb('members.user_id', '=', eb.ref('actors.user_id')), eb('members.user_id', '=', eb.ref('agents.approved_by_user_id'))])).onRef('members.workspace_id', '=', 'actors.workspace_id'))
    .select('members.user_id').where('actors.id', '=', actorId).where('actors.workspace_id', '=', workspaceId).where('members.left_at', 'is', null).executeTakeFirst();
  return row?.user_id ?? null;
}

function checkDates(start: string | null, target: string | null) {
  if (start && target && start > target) throw invalid('The target date is before the start date.');
}

export async function createProject(core: Core, p: Principal, raw: z.input<typeof createProjectInput>) {
  requireScope(p, 'tasks:write');
  const input = createProjectInput.parse(raw);
  await core.checkQuota(p);
  if (input.private && p.kind !== 'user') throw forbidden('Only people can make a private project');
  if (!input.private && input.memberIds?.length) throw invalid('memberIds is for private projects. Everyone in the workspace can see an open project.');
  const now = core.now();
  const id = uuid7(now);
  const icon = input.icon ?? suggestProjectIcon(input.name);
  const color = input.color ?? '#7DD3FC';
  const memberUserIds = input.private ? [...new Set([p.userId!, ...(await peopleUserIds(core, p, input.memberIds ?? []))])] : [];
  const status: ProjectStatus = input.status ?? 'in_progress';
  const startDate = input.startDate ?? null;
  const targetDate = input.targetDate ?? null;
  checkDates(startDate, targetDate);
  const leadId = input.leadId
    ? await checkLead(core, p, input.leadId, input.private ? { id, name: input.name, private: true, members: new Set(memberUserIds) } : null)
    : null;
  const b = core.batch(p).add(core.k.insertInto('projects').values({
    id, workspace_id: p.workspaceId, name: input.name, color, icon, created_at: now, archived_at: null, private: input.private ? 1 : 0,
    status, start_date: startDate, target_date: targetDate, lead_actor_id: leadId, description_md: input.description?.trimEnd() ?? '',
  }));
  for (const userId of memberUserIds) b.add(core.k.insertInto('project_members').values({ project_id: id, user_id: userId, added_by_user_id: p.userId ?? null, created_at: now }));
  await b.event('project_created', null, { projectId: id, name: input.name, private: !!input.private, status, startDate, targetDate, leadId }).commit();
  const lead = leadId ? (await actorMap(core, p.workspaceId)).get(leadId) ?? null : null;
  return { id, name: input.name, color, icon, private: !!input.private, status, startDate, targetDate, lead, description: input.description?.trimEnd() ?? '' };
}

/** Status, dates and lead: what agents may keep current on a project. Everything else about a project is for people. */
const PLAN_FIELDS = new Set(['status', 'startDate', 'targetDate', 'leadId']);

export async function updateProject(core: Core, p: Principal, projectId: string, raw: z.input<typeof updateProjectInput>) {
  const input = updateProjectInput.parse(raw);
  // Agents can create projects and keep their status, dates and lead current; only people rename, restyle, rewrite the
  // brief, archive or change who sees them.
  if (Object.keys(input).some((k) => !PLAN_FIELDS.has(k))) requireUser(p);
  requireScope(p, 'tasks:write');
  await core.checkQuota(p);
  const project = await visibleProject(core, p, projectId);
  const now = core.now();
  const set: {
    name?: string; color?: string; icon?: string; description_md?: string; archived_at?: number | null; private?: number;
    status?: ProjectStatus; start_date?: string | null; target_date?: string | null; lead_actor_id?: string | null;
  } = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.color !== undefined) set.color = input.color;
  if (input.icon !== undefined) set.icon = input.icon;
  if (input.description !== undefined) set.description_md = input.description.trimEnd();
  if (input.archived !== undefined) set.archived_at = input.archived ? now : null;
  if (input.status !== undefined) set.status = input.status;
  const current = await core.k.selectFrom('projects').select(['start_date', 'target_date', 'lead_actor_id']).where('id', '=', project.id).executeTakeFirstOrThrow();
  if (input.startDate !== undefined) set.start_date = input.startDate;
  if (input.targetDate !== undefined) set.target_date = input.targetDate;
  if (input.startDate !== undefined || input.targetDate !== undefined) {
    checkDates(input.startDate !== undefined ? input.startDate : current.start_date, input.targetDate !== undefined ? input.targetDate : current.target_date);
  }
  // A private project's lead must be able to see it. Making a project private keeps its lead in it.
  if (input.leadId !== undefined) {
    set.lead_actor_id = input.leadId === null ? null : await checkLead(core, p, input.leadId, project.private && input.private !== false ? project : null);
  }
  const leadId = set.lead_actor_id !== undefined ? set.lead_actor_id : current.lead_actor_id;
  const b = core.batch(p);
  if (input.private !== undefined && input.private !== project.private) {
    set.private = input.private ? 1 : 0;
    if (input.private) {
      // Nobody working in it loses it: you, the people on its open tasks, and the people whose agents are on them.
      const assigned = await core.k.selectFrom('task_assignees')
        .innerJoin('tasks', 'tasks.id', 'task_assignees.task_id')
        .innerJoin('actors', 'actors.id', 'task_assignees.actor_id')
        .leftJoin('agents', 'agents.id', 'actors.agent_id')
        .innerJoin('members', (j) => j.on((eb) => eb.or([eb('members.user_id', '=', eb.ref('actors.user_id')), eb('members.user_id', '=', eb.ref('agents.approved_by_user_id'))])).onRef('members.workspace_id', '=', 'tasks.workspace_id'))
        .select('members.user_id').where('tasks.project_id', '=', project.id).where('tasks.deleted_at', 'is', null)
        .where('tasks.status', 'in', OPEN_STATUSES).where('members.left_at', 'is', null).execute();
      const lead = leadId ? await leadPerson(core, p.workspaceId, leadId) : null;
      for (const userId of new Set([p.userId!, ...assigned.map((a) => a.user_id), ...(lead ? [lead] : [])])) {
        b.add(core.k.insertInto('project_members').values({ project_id: project.id, user_id: userId, added_by_user_id: p.userId ?? null, created_at: now })
          .onConflict((oc) => oc.columns(['project_id', 'user_id']).doNothing()));
      }
    } else {
      b.add(core.k.deleteFrom('project_members').where('project_id', '=', project.id));
    }
  }
  if (Object.keys(set).length === 0) return;
  // The log notes that the brief changed, not its text.
  const { description, ...rest } = input;
  const payload = { projectId, ...rest, ...(description !== undefined ? { description: true } : {}), ...(set.lead_actor_id !== undefined ? { leadId: set.lead_actor_id } : {}) };
  await b.add(core.k.updateTable('projects').set(set).where('id', '=', projectId)).event('project_updated', null, payload).commit();
}

/** Adds people to a private project. Members add anyone; owners and admins who are not in it can add themselves (join). */
export async function addProjectMembers(core: Core, p: Principal, projectId: string, raw: z.input<typeof projectMembersInput>) {
  requireUser(p);
  const input = projectMembersInput.parse(raw);
  const project = await projectAccess(core, p.workspaceId, projectId);
  if (!project) throw notFound('Project');
  if (!project.private) throw invalid(`Everyone in the workspace can already see ${project.name}.`);
  const inIt = project.members.has(p.userId!);
  const joining = input.actorIds.every((a) => a === 'me' || a === p.actorId);
  if (!inIt && !(joining && isAdmin(p))) throw notFound('Project');
  const userIds = await peopleUserIds(core, p, input.actorIds);
  const now = core.now();
  const b = core.batch(p);
  for (const userId of userIds) {
    b.add(core.k.insertInto('project_members').values({ project_id: project.id, user_id: userId, added_by_user_id: p.userId ?? null, created_at: now })
      .onConflict((oc) => oc.columns(['project_id', 'user_id']).doNothing()));
  }
  await b.event('project_members_added', null, { projectId: project.id, userIds }).commit();
}

/**
 * Takes a person out of a private project. They and their agents come off its open tasks and its schedules,
 * since they can no longer see them. A private project keeps at least one member.
 */
export async function removeProjectMember(core: Core, p: Principal, projectId: string, actorId: string) {
  requireUser(p);
  const project = await projectAccess(core, p.workspaceId, projectId);
  if (!project || !project.private || !project.members.has(p.userId!)) throw notFound('Project');
  const [userId] = await asNotFound(peopleUserIds(core, p, [actorId]), 'Member');
  if (!userId || !project.members.has(userId)) throw notFound('Member');
  if (project.members.size <= 1) throw invalid(`${project.name} needs at least one member. Make it open to everyone instead, or add someone first.`);
  const theirs = (await core.k.selectFrom('actors').leftJoin('agents', 'agents.id', 'actors.agent_id').select('actors.id')
    .where('actors.workspace_id', '=', p.workspaceId)
    .where((eb) => eb.or([eb('actors.user_id', '=', userId), eb('agents.approved_by_user_id', '=', userId)])).execute()).map((a) => a.id);
  const assigned = await core.k.selectFrom('task_assignees').innerJoin('tasks', 'tasks.id', 'task_assignees.task_id')
    .select(['task_assignees.task_id', 'task_assignees.actor_id'])
    .where('tasks.project_id', '=', project.id).where('tasks.deleted_at', 'is', null).where('tasks.status', 'in', OPEN_STATUSES)
    .where('task_assignees.actor_id', 'in', theirs).execute();
  const now = core.now();
  const b = core.batch(p);
  b.add(core.k.deleteFrom('project_members').where('project_id', '=', project.id).where('user_id', '=', userId));
  b.guard(sql`EXISTS (SELECT 1 FROM project_members WHERE project_id = ${project.id} AND user_id != ${userId})`);
  // A lead who can no longer see the project stops leading it.
  if (theirs.length) b.add(core.k.updateTable('projects').set({ lead_actor_id: null }).where('id', '=', project.id).where('lead_actor_id', 'in', theirs));
  const byTask = new Map<string, string[]>();
  for (const a of assigned) byTask.set(a.task_id, [...(byTask.get(a.task_id) ?? []), a.actor_id]);
  for (const [taskId, actorIds] of byTask) {
    b.add(core.k.deleteFrom('task_assignees').where('task_id', '=', taskId).where('actor_id', 'in', actorIds));
    b.event('unassigned', taskId, { actorIds });
  }
  const schedules = await core.k.selectFrom('schedules').select(['id', 'template']).where('workspace_id', '=', p.workspaceId).where('deleted_at', 'is', null).execute();
  for (const s of schedules) {
    const t = parseJson<{ projectId?: string; assigneeIds?: string[] }>(s.template, {});
    if (t.projectId !== project.id || !t.assigneeIds?.some((a) => theirs.includes(a))) continue;
    const template = JSON.stringify({ ...t, assigneeIds: t.assigneeIds.filter((a) => !theirs.includes(a)) });
    b.add(core.k.updateTable('schedules').set({ template, updated_at: now }).where('id', '=', s.id));
  }
  await b.event('project_member_removed', null, { projectId: project.id, userId }).commit();
}
