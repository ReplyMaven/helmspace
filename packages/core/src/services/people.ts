import { sql, type CompiledQuery } from 'kysely';
import { z } from 'zod';
import type { Role } from '@helmspace/db';
import type { Core, WorkspaceSettings } from '../core';
import { forbidden, invalid, notFound } from '../errors';
import { workspaceKey } from '../schemas';
import { requireAdmin, requireScope, SCOPES, type Principal } from '../principal';
import { updateProfileInput } from '../schemas';
import { parseJson, uuid7 } from '../util';
import { agentOwnerFor, ANY_OWNER } from './access';
import { accessApprovedMail, email, inviteMail, isPublicMailDomain } from './mail';
import { avatarUrl } from './avatars';
import { actorMap, actorRef, type ActorRef } from './views';
import { expireOrphanQuestions } from './runners';
import { mailTeam, mailWorkspace } from './mail-data';

const accessDomain = z.string().trim().toLowerCase().transform((d) => d.replace(/^@/, ''))
  .pipe(z.string().max(253).regex(/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Enter a domain like company.com'))
  .refine((d) => !isPublicMailDomain(d), 'Public email domains cannot be used: anyone can get an address there');

const settingsPatch = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  key: workspaceKey.optional(),
  membersCanConnectAgents: z.boolean().optional(),
  openSignups: z.boolean().optional(),
  accessDomains: z.array(accessDomain).max(10, 'Up to 10 domains').transform((a) => [...new Set(a)]).optional(),
  publicLinks: z.boolean().optional(),
}).strict();

/**
 * Statements that make a person a member: a new member and actor, or someone who left back in, keeping their actor
 * and history (their old agents stay suspended). None for someone who is already a member.
 */
export async function joinWorkspace(core: Core, workspaceId: string, user: { id: string; name: string }, role: Role, now: number): Promise<CompiledQuery[]> {
  const member = await core.k.selectFrom('members').select('left_at').where('workspace_id', '=', workspaceId).where('user_id', '=', user.id).executeTakeFirst();
  if (!member) {
    return [
      core.k.insertInto('members').values({ workspace_id: workspaceId, user_id: user.id, role, created_at: now, left_at: null }).compile(),
      core.k.insertInto('actors').values({ id: uuid7(now), workspace_id: workspaceId, kind: 'user', user_id: user.id, agent_id: null, display_name: user.name, created_at: now }).compile(),
    ];
  }
  if (member.left_at === null) return [];
  return [core.k.updateTable('members').set({ left_at: null, role }).where('workspace_id', '=', workspaceId).where('user_id', '=', user.id).compile()];
}

export async function myWorkspaces(core: Core, userId: string) {
  return core.k.selectFrom('members').innerJoin('workspaces', 'workspaces.id', 'members.workspace_id')
    .select(['workspaces.id', 'workspaces.name', 'workspaces.slug', 'workspaces.logo_key', 'members.role'])
    .where('members.user_id', '=', userId).where('members.left_at', 'is', null).orderBy('workspaces.created_at').execute()
    .then((rows) => rows.map(({ logo_key, ...w }) => ({ ...w, logoUrl: avatarUrl(core.ports.config.filesUrl, logo_key) })));
}

export async function workspaceBySlug(core: Core, slugOrId: string) {
  const w = await core.k.selectFrom('workspaces').selectAll().where((eb) => eb.or([eb('slug', '=', slugOrId), eb('id', '=', slugOrId)])).executeTakeFirst();
  if (!w) throw notFound('Workspace');
  return w;
}

/** Principal for a signed-in person inside one workspace. */
export async function userPrincipal(core: Core, userId: string, workspaceId: string): Promise<Principal> {
  const row = await core.k.selectFrom('members')
    .innerJoin('actors', (j) => j.onRef('actors.user_id', '=', 'members.user_id').onRef('actors.workspace_id', '=', 'members.workspace_id'))
    .select(['members.role', 'actors.id as actorId', 'actors.display_name'])
    .where('members.workspace_id', '=', workspaceId).where('members.user_id', '=', userId).where('members.left_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw forbidden('You are not a member of this workspace');
  return { workspaceId, actorId: row.actorId, kind: 'user', displayName: row.display_name, userId, role: row.role, scopes: [...SCOPES] };
}

const inviteInput = z.object({ email, role: z.enum(['admin', 'member']).default('member') });

export async function invite(core: Core, p: Principal, raw: unknown) {
  requireAdmin(p);
  const { email: addr, role } = inviteInput.parse(raw);
  const now = core.now();
  // Inviting again updates the role of a pending invite.
  await core.db.batch([
    core.k.insertInto('invites').values({ id: uuid7(now), workspace_id: p.workspaceId, email: addr, role, invited_by_user_id: p.userId!, created_at: now, accepted_at: null })
      .onConflict((oc) => oc.columns(['workspace_id', 'email']).where('accepted_at', 'is', null).doUpdateSet({ role, invited_by_user_id: p.userId!, created_at: now })).compile(),
  ]);
  const [ws, team] = await Promise.all([mailWorkspace(core, p.workspaceId), mailTeam(core, p.workspaceId)]);
  core.defer(core.ports.mailer.send(inviteMail(core.ports.config.publicUrl, addr, p.displayName, ws, team)));
}

export async function listMembers(core: Core, p: Principal) {
  const rows = await core.k.selectFrom('members').innerJoin('users', 'users.id', 'members.user_id')
    .innerJoin('actors', (j) => j.onRef('actors.user_id', '=', 'members.user_id').onRef('actors.workspace_id', '=', 'members.workspace_id'))
    .select(['users.id', 'actors.id as actorId', 'users.email', 'users.name', 'users.avatar_key', 'members.role', 'members.created_at'])
    .where('members.workspace_id', '=', p.workspaceId).where('members.left_at', 'is', null).orderBy('members.created_at').execute();
  return rows.map(({ avatar_key, ...r }) => ({ ...r, avatarUrl: avatarUrl(core.ports.config.filesUrl, avatar_key) }));
}

async function activeMember(core: Core, p: Principal, userId: string) {
  const row = await core.k.selectFrom('members').select(['user_id', 'role']).where('workspace_id', '=', p.workspaceId).where('user_id', '=', userId).where('left_at', 'is', null).executeTakeFirst();
  if (!row) throw notFound('Member');
  return row;
}

/** A workspace always keeps at least one owner. Checked inside the batch, so two changes cannot race past it. */
const keepsAnOwner = (workspaceId: string) =>
  sql`EXISTS (SELECT 1 FROM members WHERE workspace_id = ${workspaceId} AND role = 'owner' AND left_at IS NULL)`;

/** The target's role is still what the checks above saw (another admin may have changed it meanwhile). */
const stillHasRole = (workspaceId: string, userId: string, role: Role) =>
  sql`EXISTS (SELECT 1 FROM members WHERE workspace_id = ${workspaceId} AND user_id = ${userId} AND role = ${role} AND left_at IS NULL)`;

async function ownerCount(core: Core, workspaceId: string): Promise<number> {
  const r = await core.k.selectFrom('members').select((eb) => eb.fn.countAll<number>().as('n')).where('workspace_id', '=', workspaceId).where('role', '=', 'owner').where('left_at', 'is', null).executeTakeFirst();
  return Number(r?.n ?? 0);
}

/** Removes a member. Agents they approved are suspended until an admin approves them again. Only owners can remove owners. */
export async function removeMember(core: Core, p: Principal, userId: string) {
  requireAdmin(p);
  if (userId === p.userId) throw invalid('You cannot remove yourself');
  const target = await activeMember(core, p, userId);
  if (target.role === 'owner' && p.role !== 'owner') throw forbidden('Only owners can remove an owner');
  const now = core.now();
  const b = core.batch(p);
  b.guard(stillHasRole(p.workspaceId, userId, target.role));
  b.add(core.k.updateTable('members').set({ left_at: now }).where('workspace_id', '=', p.workspaceId).where('user_id', '=', userId).where('left_at', 'is', null));
  b.add(core.k.updateTable('agents').set({ status: 'suspended' }).where('workspace_id', '=', p.workspaceId).where('approved_by_user_id', '=', userId).where('status', '=', 'active'));
  // Their agents' wake-up links go too, as when an agent is revoked: a link that exists may be called. (Their event
  // subscriptions end at the next delivery, which tells the receiver; reconnecting an agent drops them first.)
  b.add(core.k.deleteFrom('agent_wakeups').where('workspace_id', '=', p.workspaceId)
    .where('agent_id', 'in', (eb) => eb.selectFrom('agents').select('id').where('workspace_id', '=', p.workspaceId).where('approved_by_user_id', '=', userId)));
  // So do the machines their agents start on: each is signed out.
  const theirRunners = core.k.selectFrom('agent_runners').select('grant_id').where('workspace_id', '=', p.workspaceId).where('set_by_user_id', '=', userId).where('grant_id', 'is not', null);
  b.add(core.k.deleteFrom('oauth_clients').where('kind', '=', 'dcr').where('id', 'in', core.k.selectFrom('oauth_grants').select('client_id').where('id', 'in', theirRunners)));
  b.add(core.k.updateTable('oauth_grants').set({ revoked_at: now, retry_response: null }).where('revoked_at', 'is', null).where('id', 'in', theirRunners));
  b.add(core.k.deleteFrom('agent_runners').where('workspace_id', '=', p.workspaceId).where('set_by_user_id', '=', userId));
  // Nobody who left, nor an agent they connected, keeps leading a project.
  b.add(core.k.updateTable('projects').set({ lead_actor_id: null }).where('workspace_id', '=', p.workspaceId).where('lead_actor_id', 'in', (eb) => eb.selectFrom('actors')
    .leftJoin('agents', 'agents.id', 'actors.agent_id').select('actors.id').where('actors.workspace_id', '=', p.workspaceId)
    .where((w) => w.or([w('actors.user_id', '=', userId), w('agents.approved_by_user_id', '=', userId)]))));
  // Private projects they belonged to forget them, so rejoining later does not quietly bring that access back.
  b.add(core.k.deleteFrom('project_members').where('user_id', '=', userId)
    .where('project_id', 'in', (eb) => eb.selectFrom('projects').select('id').where('workspace_id', '=', p.workspaceId)));
  // Their connections end for good: coming back later does not bring old app tokens back to life.
  b.add(core.k.updateTable('oauth_grants').set({ revoked_at: now, retry_response: null }).where('workspace_id', '=', p.workspaceId).where('user_id', '=', userId).where('revoked_at', 'is', null));
  // Schedules stop assigning them and their agents, or every run would fail on an assignee who can't work here.
  const theirs = (await core.k.selectFrom('actors').leftJoin('agents', 'agents.id', 'actors.agent_id').select('actors.id').where('actors.workspace_id', '=', p.workspaceId)
    .where((w) => w.or([w('actors.user_id', '=', userId), w('agents.approved_by_user_id', '=', userId)])).execute()).map((a) => a.id);
  const schedules = await core.k.selectFrom('schedules').select(['id', 'template']).where('workspace_id', '=', p.workspaceId).where('deleted_at', 'is', null).execute();
  for (const s of schedules) {
    const t = parseJson<{ assigneeIds?: string[] }>(s.template, {});
    if (!t.assigneeIds?.some((a) => theirs.includes(a))) continue;
    b.add(core.k.updateTable('schedules').set({ template: JSON.stringify({ ...t, assigneeIds: t.assigneeIds.filter((a) => !theirs.includes(a)) }), updated_at: now }).where('id', '=', s.id));
  }
  b.guard(keepsAnOwner(p.workspaceId));
  b.event('member_removed', null, { userId });
  await b.commit();
  await expireOrphanQuestions(core, p);
  if (core.ports.realtime) core.defer(core.ports.realtime.disconnect(p.workspaceId, { userId }));
}

/** Changes a role. Only owners can make owners or change an owner's role; the last owner cannot step down. */
export async function setRole(core: Core, p: Principal, userId: string, role: Role) {
  requireAdmin(p);
  if (!['owner', 'admin', 'member'].includes(role)) throw invalid('Role must be owner, admin or member');
  const target = await activeMember(core, p, userId);
  if ((role === 'owner' || target.role === 'owner') && p.role !== 'owner') throw forbidden("Only owners can make owners or change an owner's role");
  if (target.role === 'owner' && role !== 'owner' && (await ownerCount(core, p.workspaceId)) <= 1) throw invalid('A workspace needs at least one owner. Make someone else an owner first.');
  await core.batch(p)
    .guard(stillHasRole(p.workspaceId, userId, target.role))
    .add(core.k.updateTable('members').set({ role }).where('workspace_id', '=', p.workspaceId).where('user_id', '=', userId).where('left_at', 'is', null))
    .guard(keepsAnOwner(p.workspaceId))
    .event('member_role_changed', null, { userId, role })
    .commit();
}

export async function updateSettings(core: Core, p: Principal, raw: unknown) {
  requireAdmin(p);
  const { name, ...patch } = settingsPatch.parse(raw);
  const next: WorkspaceSettings = { ...(await core.settings(p.workspaceId)), ...patch };
  await core.batch(p).add(core.k.updateTable('workspaces').set({ settings: JSON.stringify(next), ...(name ? { name } : {}) }).where('id', '=', p.workspaceId))
    .event('settings_changed', null, {}).commit();
  return next;
}

/**
 * Who the caller can assign, mention or make an owner: members, plus the agents that work for the caller's person
 * (a person's own agents; for an agent, its owner's agents). Other people's agents are reached through their person.
 */
export async function listActors(core: Core, p: Principal): Promise<(ActorRef & { status?: string })[]> {
  requireScope(p, 'tasks:read');
  const ownerUserId = agentOwnerFor(p);
  const rows = await core.k.selectFrom('actors')
    .leftJoin('agents', 'agents.id', 'actors.agent_id')
    .leftJoin('actors as owner', (j) => j.onRef('owner.user_id', '=', 'agents.approved_by_user_id').onRef('owner.workspace_id', '=', 'actors.workspace_id'))
    .leftJoin('members', (j) => j.onRef('members.user_id', '=', 'actors.user_id').onRef('members.workspace_id', '=', 'actors.workspace_id'))
    .leftJoin('users', 'users.id', 'actors.user_id')
    .select(['actors.id', 'actors.display_name', 'actors.kind', 'agents.app', 'agents.status', 'agents.approved_by_user_id as agentOwner', 'owner.id as ownerId', 'members.left_at', 'users.avatar_key'])
    .where('actors.workspace_id', '=', p.workspaceId).where('actors.kind', '!=', 'system').orderBy('actors.kind', 'desc').orderBy('actors.display_name').execute();
  return rows
    .filter((r) => (r.kind === 'agent' ? r.status === 'active' && (ownerUserId === ANY_OWNER || r.agentOwner === ownerUserId) : r.left_at === null))
    .map((r) => actorRef(r, core.ports.config.filesUrl));
}

export async function workspaceInfo(core: Core, p: Principal) {
  const w = await core.k.selectFrom('workspaces').selectAll().where('id', '=', p.workspaceId).executeTakeFirstOrThrow();
  const actors = await actorMap(core, w.id);
  const you = { actorId: p.actorId, kind: p.kind, role: p.role, name: p.displayName, ...(p.kind === 'user' ? { avatarUrl: actors.get(p.actorId)?.avatarUrl ?? null } : {}) };
  return {
    id: w.id, name: w.name, slug: w.slug, logoUrl: avatarUrl(core.ports.config.filesUrl, w.logo_key), mcpUrl: `${core.ports.config.publicUrl}/mcp/${w.slug}`,
    settings: await core.settings(w.id), you, actors: [...actors.values()],
  };
}

/** Changes a person's display name everywhere they are a member, and which notifications they get. */
export async function updateProfile(core: Core, userId: string, raw: z.input<typeof updateProfileInput>) {
  const { name, notifications = {} } = updateProfileInput.parse(raw);
  const toggles = Object.entries(notifications) as [string, boolean][];
  if (!name && toggles.length === 0) return;
  await core.db.batch([
    ...(name ? [
      core.k.updateTable('users').set({ name }).where('id', '=', userId).compile(),
      core.k.updateTable('actors').set({ display_name: name }).where('user_id', '=', userId).compile(),
    ] : []),
    // Each switch is one statement on the list as it is then, so two flipped at once both land.
    ...toggles.map(([key, on]) => core.k.updateTable('users').where('id', '=', userId).set({
      notifications_off: on
        ? sql<string>`(SELECT json_group_array(value) FROM json_each(users.notifications_off) WHERE value != ${key})`
        : sql<string>`CASE WHEN EXISTS (SELECT 1 FROM json_each(users.notifications_off) WHERE value = ${key}) THEN notifications_off ELSE json_insert(notifications_off, '$[#]', ${key}) END`,
    }).compile()),
  ]);
}

export async function listInvites(core: Core, p: Principal) {
  requireAdmin(p);
  return core.k.selectFrom('invites').innerJoin('users', 'users.id', 'invites.invited_by_user_id')
    .select(['invites.id', 'invites.email', 'invites.role', 'invites.created_at', 'users.name as invitedBy'])
    .where('invites.workspace_id', '=', p.workspaceId).where('invites.accepted_at', 'is', null).orderBy('invites.created_at', 'desc').execute();
}

export async function revokeInvite(core: Core, p: Principal, inviteId: string) {
  requireAdmin(p);
  await core.db.batch([core.k.deleteFrom('invites').where('id', '=', inviteId).where('workspace_id', '=', p.workspaceId).where('accepted_at', 'is', null).compile()]);
}

/** Requests from people who are not members yet, for the waiting screen. */
export async function myAccessRequests(core: Core, userId: string) {
  return core.k.selectFrom('access_requests').innerJoin('workspaces', 'workspaces.id', 'access_requests.workspace_id')
    .select(['workspaces.name as workspaceName', 'access_requests.status', 'access_requests.created_at as createdAt'])
    .where('access_requests.user_id', '=', userId).where('access_requests.status', '!=', 'approved')
    .where((eb) => eb.not(eb.exists(eb.selectFrom('members').select('members.user_id')
      .whereRef('members.workspace_id', '=', 'access_requests.workspace_id').whereRef('members.user_id', '=', 'access_requests.user_id').where('members.left_at', 'is', null))))
    .orderBy('access_requests.created_at', 'desc').execute();
}

/** Pending requests, leaving out people who joined another way meanwhile (an invite). */
export async function listAccessRequests(core: Core, p: Principal) {
  requireAdmin(p);
  const rows = await core.k.selectFrom('access_requests').innerJoin('users', 'users.id', 'access_requests.user_id')
    .select(['access_requests.id', 'users.email', 'users.name', 'users.avatar_key', 'access_requests.created_at'])
    .where('access_requests.workspace_id', '=', p.workspaceId).where('access_requests.status', '=', 'pending')
    .where((eb) => eb.not(eb.exists(eb.selectFrom('members').select('members.user_id')
      .whereRef('members.workspace_id', '=', 'access_requests.workspace_id').whereRef('members.user_id', '=', 'access_requests.user_id').where('members.left_at', 'is', null))))
    .orderBy('access_requests.created_at', 'desc').execute();
  return rows.map(({ avatar_key, ...r }) => ({ ...r, avatarUrl: avatarUrl(core.ports.config.filesUrl, avatar_key) }));
}

const decideInput = z.object({ decision: z.enum(['approve', 'decline']), role: z.enum(['admin', 'member']).default('member') });

/** Approves (the person joins with the given role) or declines a pending request. */
export async function decideAccessRequest(core: Core, p: Principal, requestId: string, raw: unknown) {
  requireAdmin(p);
  const { decision, role } = decideInput.parse(raw);
  const req = await core.k.selectFrom('access_requests').select(['id', 'user_id']).where('id', '=', requestId).where('workspace_id', '=', p.workspaceId).where('status', '=', 'pending').executeTakeFirst();
  if (!req) throw notFound('Access request');
  const now = core.now();
  const b = core.batch(p);
  // Another admin may have decided it meanwhile.
  b.guard(sql`EXISTS (SELECT 1 FROM access_requests WHERE id = ${req.id} AND status = 'pending')`);
  b.add(core.k.updateTable('access_requests').set({ status: decision === 'approve' ? 'approved' : 'declined', decided_at: now, decided_by_user_id: p.userId! }).where('id', '=', req.id));
  const user = await core.k.selectFrom('users').select(['id', 'name', 'email']).where('id', '=', req.user_id).executeTakeFirstOrThrow();
  if (decision === 'approve') {
    for (const s of await joinWorkspace(core, p.workspaceId, user, role, now)) b.add(s);
    b.event('member_joined', null, { userId: req.user_id, role, via: 'access_request' });
  } else {
    b.event('access_request_declined', null, { userId: req.user_id });
  }
  await b.commit();
  if (decision === 'approve') {
    core.defer(mailWorkspace(core, p.workspaceId).then((ws) => core.ports.mailer.send(accessApprovedMail(core.ports.config.publicUrl, user.email, p.displayName, ws))));
  }
}
