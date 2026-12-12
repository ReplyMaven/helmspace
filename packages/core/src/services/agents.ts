import { sql } from 'kysely';
import { z } from 'zod';
import type { Core } from '../core';
import { conflict, forbidden, invalid, notFound } from '../errors';
import { isAdmin, parseScopes, requireScope, requireUser, type Principal } from '../principal';
import { uuid7 } from '../util';
import { agentOwnerFor, ANY_OWNER } from './access';
import { expireOrphanQuestions, removeRunner, removeRunnerStatements, runnersFor, setRunnerOptions } from './runners';
import { removeWakeup, setWakeup, wakeupsFor, type setWakeupInput } from './wakeups';

/**
 * Agents connect through OAuth only: the consent screen creates or reconnects the agent that holds an app's sign-in.
 * More agents can be added under that sign-in (a Grok Bot's sub-agents, a person's Claude routines); each one names
 * itself on its calls. This module manages agents that are already connected.
 */

export async function listAgents(core: Core, p: Principal) {
  requireScope(p, 'tasks:read');
  const owner = agentOwnerFor(p);
  const rows = await core.k.selectFrom('agents')
    .innerJoin('actors', 'actors.agent_id', 'agents.id')
    .innerJoin('users', 'users.id', 'agents.approved_by_user_id')
    .select(['agents.id', 'actors.id as actorId', 'agents.display_name', 'agents.app', 'agents.status', 'agents.scopes', 'agents.created_at', 'agents.last_seen_at', 'agents.approved_by_user_id as approvedById', 'users.name as approvedBy',
      'agents.connection_agent_id as connectionId'])
    .where('agents.workspace_id', '=', p.workspaceId).where('agents.status', '!=', 'revoked')
    // Members see the agents they connected; admins see everyone's, to know who works here and to remove one.
    .$if(!isAdmin(p) && owner !== ANY_OWNER, (q) => q.where('agents.approved_by_user_id', '=', typeof owner === 'string' ? owner : ''))
    .orderBy('agents.created_at').execute();
  // How an agent starts (its link, its machine, what failed there) is shown to its person only.
  const ids = rows.filter((r) => owner === ANY_OWNER || r.approvedById === owner).map((r) => r.id);
  const [watching, wakeups, runners] = await Promise.all([watchingFor(core, ids), wakeupsFor(core, ids), runnersFor(core, ids)]);
  return rows.map((r) => ({ ...r, scopes: parseScopes(r.scopes), watching: watching.get(r.id) ?? null, wakeup: wakeups.get(r.id) ?? null, runner: runners.get(r.id) ?? null }));
}

/** What each agent's app subscribed to over MCP Events, so Settings can say which agents start on their own. */
async function watchingFor(core: Core, agentIds: string[]) {
  const out = new Map<string, { events: string[]; lastDeliveryAt: number | null; lastError: string | null; failedSince: number | null }>();
  if (agentIds.length === 0) return out;
  const subs = await core.k.selectFrom('event_subscriptions')
    .select(['agent_id', 'name', 'last_delivery_at', 'last_error', 'failed_since'])
    .where('agent_id', 'in', agentIds).where('expires_at', '>', core.now()).execute();
  for (const s of subs) {
    const w = out.get(s.agent_id) ?? { events: [], lastDeliveryAt: null, lastError: null, failedSince: null };
    if (!w.events.includes(s.name)) w.events.push(s.name);
    if (s.last_delivery_at && (!w.lastDeliveryAt || s.last_delivery_at > w.lastDeliveryAt)) w.lastDeliveryAt = s.last_delivery_at;
    // A failing subscription is reported until it delivers again.
    if (s.failed_since && (!w.failedSince || s.failed_since < w.failedSince)) {
      w.failedSince = s.failed_since;
      w.lastError = s.last_error;
    }
    out.set(s.agent_id, w);
  }
  return out;
}

async function agentIn(core: Core, p: Principal, agentId: string) {
  requireUser(p);
  const a = await core.k.selectFrom('agents').selectAll().where('id', '=', agentId).where('workspace_id', '=', p.workspaceId).executeTakeFirst();
  if (!a) throw notFound('Agent');
  return a;
}

/** An agent works for the person who connected it: its name, the agents added under it and how it starts are theirs alone. */
async function own(core: Core, p: Principal, agentId: string) {
  const a = await agentIn(core, p, agentId);
  if (a.approved_by_user_id !== p.userId) throw forbidden('Only the person who connected this agent can change it');
  return a;
}

const nameInput = z.string().trim().min(1).max(80);

/** Agents on one sign-in are told apart by name on every call, so a name (or a first name, kept as the handle) is used once. */
async function assertNameFree(core: Core, rootId: string, name: string, self?: string) {
  const taken = await core.k.selectFrom('agents').select('display_name')
    .where((eb) => eb.or([eb('id', '=', rootId), eb('connection_agent_id', '=', rootId)])).where('status', '!=', 'revoked')
    .$if(!!self, (q) => q.where('id', '!=', self!))
    .where((eb) => eb.or([eb(sql`lower(display_name)`, '=', name.toLowerCase()), eb('handle', '=', name.toLowerCase())]))
    .executeTakeFirst();
  if (taken) throw conflict(`There’s already an agent called ${taken.display_name} on this connection.`);
}

/**
 * Adds an agent under the sign-in `connectionId` holds. It works through that sign-in, for the same person, with the
 * same scopes, and names itself on its calls (its instructions carry the line). Names are unique within a sign-in.
 */
export async function addAgent(core: Core, p: Principal, connectionId: string, rawName: string) {
  const root = await own(core, p, connectionId);
  if (root.connection_agent_id) throw invalid('Add agents to the app’s connection, not to an added agent.');
  if (root.status !== 'active') throw invalid(`${root.display_name} is ${root.status}. Reconnect it first.`);
  const name = nameInput.parse(rawName);
  await assertNameFree(core, root.id, name);
  const now = core.now();
  const agentId = uuid7(now);
  const actorId = uuid7(now);
  await core.batch(p)
    .add(core.k.insertInto('agents').values({
      id: agentId, workspace_id: p.workspaceId, display_name: name, app: root.app, oauth_client_id: null, approved_by_user_id: root.approved_by_user_id,
      scopes: root.scopes, status: 'active', created_at: now, last_seen_at: null, connection_agent_id: root.id, handle: name.toLowerCase(),
    }))
    .add(core.k.insertInto('actors').values({ id: actorId, workspace_id: p.workspaceId, kind: 'agent', user_id: null, agent_id: agentId, display_name: name, created_at: now }))
    .event('agent_connected', null, { agentId, name, app: root.app, connectionAgentId: root.id })
    .commit();
  return { agentId, actorId };
}

/**
 * The agent a call is from. A sign-in acts as its own agent unless the call names another agent added under it,
 * by its current name or the name it was first given ("In Helmspace you are Researcher").
 */
export async function asAgent(core: Core, p: Principal, name: string | undefined): Promise<Principal> {
  const wanted = name?.trim().toLowerCase();
  if (!wanted || p.kind !== 'agent' || !p.agentId || wanted === p.displayName.toLowerCase()) return p;
  const rows = await core.k.selectFrom('agents').innerJoin('actors', 'actors.agent_id', 'agents.id')
    .select(['agents.id', 'agents.display_name', 'agents.handle', 'agents.last_seen_at', 'actors.id as actorId'])
    .where('agents.workspace_id', '=', p.workspaceId).where('agents.connection_agent_id', '=', p.agentId).where('agents.status', '=', 'active')
    .execute();
  const hit = rows.find((r) => r.display_name.toLowerCase() === wanted) ?? rows.find((r) => r.handle === wanted);
  if (!hit) {
    const names = [p.displayName, ...rows.map((r) => r.display_name)].join(', ');
    throw invalid(`No agent called “${name!.trim()}” works through this connection. Agents here: ${names}. Leave agent out to act as ${p.displayName}.`);
  }
  const now = core.now();
  if (!hit.last_seen_at || hit.last_seen_at < now - 60_000) core.defer(core.k.updateTable('agents').set({ last_seen_at: now }).where('id', '=', hit.id).execute());
  return { ...p, actorId: hit.actorId, displayName: hit.display_name, agentId: hit.id };
}

export async function renameAgent(core: Core, p: Principal, agentId: string, name: string) {
  const a = await own(core, p, agentId);
  const clean = nameInput.parse(name);
  await assertNameFree(core, a.connection_agent_id ?? a.id, clean, a.id);
  await core.batch(p)
    .add(core.k.updateTable('agents').set({ display_name: clean }).where('id', '=', a.id))
    .add(core.k.updateTable('actors').set({ display_name: clean }).where('agent_id', '=', a.id))
    .event('agent_renamed', null, { agentId, name: clean })
    .commit();
}

/** Sets the link Helmspace calls to wake this agent when work lands in its inbox. Tests the link first. */
export async function setAgentWakeup(core: Core, p: Principal, agentId: string, input: z.input<typeof setWakeupInput>) {
  const a = await own(core, p, agentId);
  return setWakeup(core, p, a, input);
}

export async function removeAgentWakeup(core: Core, p: Principal, agentId: string) {
  const a = await own(core, p, agentId);
  await removeWakeup(core, a.id);
}

/** Stops starting this agent on a machine: the machine is signed out, and a setup code not yet used stops working. */
export async function removeAgentRunner(core: Core, p: Principal, agentId: string) {
  const a = await own(core, p, agentId);
  await removeRunner(core, a.id);
  await expireOrphanQuestions(core, p);
}

/** Changes what the sessions its machine starts may do there, and whether they show in their native harness. */
export async function setAgentRunnerAccess(core: Core, p: Principal, agentId: string, input: unknown) {
  const a = await own(core, p, agentId);
  await setRunnerOptions(core, a.id, a.app, input);
}

/**
 * Revokes an agent and every connection it holds. Revoking the agent that holds an app's sign-in disconnects the app:
 * the agents added under it go too. Their history stays attributed to them. An admin can do this to anyone's agent.
 */
export async function revokeAgent(core: Core, p: Principal, agentId: string) {
  const a = await agentIn(core, p, agentId);
  if (!isAdmin(p) && a.approved_by_user_id !== p.userId) throw forbidden('Only admins or the person who connected this agent can remove it');
  const now = core.now();
  const ids = a.connection_agent_id ? [a.id]
    : [a.id, ...(await core.k.selectFrom('agents').select('id').where('connection_agent_id', '=', a.id).where('status', '!=', 'revoked').execute()).map((r) => r.id)];
  const b = core.batch(p);
  // A machine an agent starts on goes with it (an added agent's machine has its own sign-in, ended here too).
  for (const s of removeRunnerStatements(core, ids)) b.add(s);
  await b
    .add(core.k.updateTable('agents').set({ status: 'revoked' }).where('id', 'in', ids))
    .add(core.k.updateTable('oauth_grants').set({ revoked_at: now, retry_response: null }).where('agent_id', 'in', ids).where('revoked_at', 'is', null))
    .add(core.k.deleteFrom('agent_wakeups').where('agent_id', 'in', ids))
    // A revoked agent stops leading projects.
    .add(core.k.updateTable('projects').set({ lead_actor_id: null }).where('workspace_id', '=', p.workspaceId)
      .where('lead_actor_id', 'in', (eb) => eb.selectFrom('actors').select('id').where('agent_id', 'in', ids)))
    .event('agent_revoked', null, { agentId })
    .commit();
  await expireOrphanQuestions(core, p);
}

