/**
 * Starting an agent on a machine its person runs. The Helmspace runner (packages/runner) is one command on that
 * machine. The first time, it opens a page here (/oauth/runner) where the person picks the agent: the page makes a
 * one-time code bound to the runner's PKCE challenge and hands it back to the runner, which trades it, with its
 * verifier, for the machine's own sign-in. Then it holds a request open here for work and starts the machine's own
 * Claude Code in the folder it was run from. Nothing reaches into the machine: it only calls out.
 *
 * Helmspace hands the runner task references (ref, who, why), never commands. What the sessions may do on the machine
 * is one of a few access levels the agent's person picks here; the runner maps it to the harness's own checks, which no
 * level turns off, and the machine's own settings still apply on top. The folder is the machine's.
 *
 * Work is handed over at least once: the runner says how far it has taken (ack), and anything after that is given
 * again. A machine that is offline loses nothing; its work waits.
 */
import { sql } from 'kysely';
import { z } from 'zod';
import type { Core } from '../core';
import type { InboxReason } from '../batch';
import { forbidden, HelmspaceError, invalid, notFound } from '../errors';
import { requireScope, type Principal } from '../principal';
import { ipBucket, randomToken, sha256, timingSafeEqual } from '../util';
import { mentionReaches, projectAccess } from './access';
import { avatarUrl } from './avatars';
import { mintGrant, s256 } from './oauth/token';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long the code the link page makes can be used. */
const PAIR_TTL = 15 * MINUTE;
/** How long the link page can be submitted after it was shown. */
const LINK_PAGE_TTL = HOUR;
/** Apps whose agents start on a machine, and the harness the runner starts there for each. */
export const RUNNER_HARNESSES: Readonly<Record<string, string>> = { claude: 'Claude Code' };
export const RUNNER_APPS: ReadonlySet<string> = new Set(Object.keys(RUNNER_HARNESSES));
/**
 * What a machine's sessions may do there, in terms every harness maps to its own checks: auto does what is safe on its
 * own and asks for anything risky; edit edits files and asks for the rest; read asks for any change. None of them
 * turns the checks off: work comes from a shared task list, written by other people.
 */
export const ACCESS_LEVELS = ['auto', 'edit', 'read'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];
export const DEFAULT_ACCESS: AccessLevel = 'auto';
export const accessLevelInput = z.enum(ACCESS_LEVELS);
/** A runner asks again within about 30 seconds; after this long without it, the machine counts as offline. */
export const ONLINE_WINDOW = 90_000;
const RUN_REASONS: ReadonlySet<InboxReason> = new Set(['assigned', 'mentioned', 'commented', 'review_answered']);
const MAX_ITEMS = 20;
/** The longest a request for work is held open, and how often it looks while it waits. */
const MAX_WAIT = 25_000;
const WAIT_STEP = 2_500;

const text = (max: number) => z.string().trim().max(max).transform((s) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim());

// ---------------------------------------------------------------- settings (people)

// ---------------------------------------------------------------- linking a machine (people)

/** What the runner opened the link page with: its PKCE challenge, its state, and the port it listens on, if any. */
export interface LinkRequest { challenge: string; state: string; port: number | null }

const linkInput = z.object({
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  state: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  // Only a port the runner could have opened (not a privileged one): the page sends the browser there, on 127.0.0.1.
  port: z.string().regex(/^\d{4,5}$/).transform(Number).pipe(z.number().int().min(1024).max(65535)).optional(),
});

export function parseLinkRequest(raw: Record<string, string | undefined>): LinkRequest {
  const r = linkInput.safeParse({ challenge: raw.challenge, state: raw.state, ...(raw.port ? { port: raw.port } : {}) });
  if (!r.success) throw invalid('This link is not complete. Run the command on your machine again; it opens a new one.');
  return { challenge: r.data.challenge, state: r.data.state, port: r.data.port ?? null };
}

/** The agents a person can start on a machine: the ones they connected, active, in workspaces they are still in. */
export async function linkableAgents(core: Core, userId: string) {
  const rows = await core.k.selectFrom('agents')
    .innerJoin('workspaces', 'workspaces.id', 'agents.workspace_id')
    .innerJoin('members', (j) => j.onRef('members.workspace_id', '=', 'agents.workspace_id').on('members.user_id', '=', userId).on('members.left_at', 'is', null))
    .leftJoin('agent_runners', (j) => j.onRef('agent_runners.agent_id', '=', 'agents.id').on('agent_runners.grant_id', 'is not', null))
    .select(['agents.id', 'agents.display_name', 'agents.app', 'workspaces.slug', 'workspaces.name as workspaceName', 'workspaces.logo_key', 'agent_runners.machine'])
    .where('agents.approved_by_user_id', '=', userId).where('agents.status', '=', 'active').where('agents.app', 'in', [...RUNNER_APPS])
    .orderBy('workspaces.name').orderBy('agents.created_at').execute();
  return rows.map((r) => ({ id: r.id, name: r.display_name, app: r.app, machine: r.machine, workspace: { slug: r.slug, name: r.workspaceName, logoUrl: avatarUrl(core.ports.config.filesUrl, r.logo_key) } }));
}

/** Ties the link form to the signed-in session, to the runner's request, and to when it was shown. */
const linkData = async (sessionToken: string, req: LinkRequest, issuedAt: number) =>
  ['runner-link', await sha256(sessionToken), req.challenge, req.state, req.port ?? '', issuedAt].join('\n');

export async function linkToken(core: Core, sessionToken: string, req: LinkRequest, issuedAt = core.now()): Promise<string> {
  return `${issuedAt}.${await core.sign(await linkData(sessionToken, req, issuedAt))}`;
}

export async function checkLinkToken(core: Core, sessionToken: string, req: LinkRequest, token: string | undefined): Promise<boolean> {
  const parts = token?.split('.') ?? [];
  if (parts.length !== 2) return false;
  const [at = '', signature = ''] = parts;
  const issuedAt = Number(at);
  if (!/^\d+$/.test(at) || !signature || !Number.isSafeInteger(issuedAt) || issuedAt > core.now() || core.now() - issuedAt > LINK_PAGE_TTL) return false;
  return core.verify(await linkData(sessionToken, req, issuedAt), signature);
}

/**
 * Makes the one-time code the link page hands to the runner, bound to the runner's PKCE challenge: only the runner
 * that opened the page can use it. Only the person who connected the agent can: the machine's sign-in acts with their
 * access, like every other sign-in of this agent. A new code replaces the last unused one; a machine that is already
 * connected keeps working until another one takes over.
 */
export async function startPairing(core: Core, userId: string, agentId: string, req: LinkRequest, level: AccessLevel = DEFAULT_ACCESS) {
  const agent = await core.k.selectFrom('agents').selectAll().where('id', '=', agentId).executeTakeFirst();
  const member = agent && await core.k.selectFrom('members').select('user_id')
    .where('workspace_id', '=', agent.workspace_id).where('user_id', '=', userId).where('left_at', 'is', null).executeTakeFirst();
  if (!agent || !member) throw notFound('Agent');
  if (agent.approved_by_user_id !== userId) throw forbidden(`Only the person who connected ${agent.display_name} can start it on their machine.`);
  if (agent.status !== 'active') throw invalid(`${agent.display_name} is ${agent.status}. Reconnect it first.`);
  const harness = RUNNER_HARNESSES[agent.app];
  if (!harness) throw invalid(`${agent.display_name} cannot start on a machine: the runner starts ${Object.values(RUNNER_HARNESSES).join(' or ')}.`);
  await core.rateLimit(`runner-pair-code:${agent.id}`, 30, HOUR, 'Too many setup codes for this agent. Try again in an hour.');
  const actor = await core.k.selectFrom('actors').select('id').where('agent_id', '=', agent.id).executeTakeFirstOrThrow();
  const now = core.now();
  const code = `hsp_${randomToken(24)}`;
  // The level applies when the machine links: until then, a machine already linked keeps its own.
  const pair = { pair_hash: await sha256(code), pair_expires_at: now + PAIR_TTL, pair_challenge: req.challenge, pair_access_level: level, set_by_user_id: userId };
  await core.db.batch([
    core.k.insertInto('agent_runners').values({
      agent_id: agent.id, workspace_id: agent.workspace_id, actor_id: actor.id, created_at: now, ...pair,
      grant_id: null, machine: null, connected_at: null, last_seen_at: null, cursor: 0, pending_since: null, last_work_at: null,
      last_started_at: null, test_started_at: null, tested_at: null, last_error: null, failed_since: null, runner_version: null, access_level: level,
    }).onConflict((oc) => oc.column('agent_id').doUpdateSet(pair)).compile(),
  ]);
  return { code, expiresAt: now + PAIR_TTL, agent: { id: agent.id, name: agent.display_name } };
}

/** The statements that end an agent's runner: its row, and the machine's sign-in with it. */
export function removeRunnerStatements(core: Core, agentIds: string[]) {
  const grants = core.k.selectFrom('agent_runners').select('grant_id').where('agent_id', 'in', agentIds).where('grant_id', 'is not', null);
  return [
    core.k.deleteFrom('oauth_clients').where('kind', '=', 'dcr').where('id', 'in', core.k.selectFrom('oauth_grants').select('client_id').where('id', 'in', grants)),
    core.k.updateTable('oauth_grants').set({ revoked_at: core.now(), retry_response: null }).where('revoked_at', 'is', null).where('id', 'in', grants),
    core.k.deleteFrom('agent_runners').where('agent_id', 'in', agentIds),
  ];
}

export async function removeRunner(core: Core, agentId: string) {
  await core.db.batch(removeRunnerStatements(core, [agentId]).map((s) => s.compile()));
}

/** Changes what the machine's sessions may do. A session already running keeps its level; the next one takes this. */
export async function setAccessLevel(core: Core, agentId: string, level: AccessLevel) {
  const row = await core.k.selectFrom('agent_runners').select('agent_id').where('agent_id', '=', agentId).where('grant_id', 'is not', null).executeTakeFirst();
  if (!row) throw notFound('Machine');
  await core.db.batch([core.k.updateTable('agent_runners').set({ access_level: level }).where('agent_id', '=', agentId).where('grant_id', 'is not', null).compile()]);
}

export interface RunnerState {
  machine: string; connectedAt: number; lastSeenAt: number | null; online: boolean; lastStartedAt: number | null;
  testStartedAt: number | null; testedAt: number | null; waiting: boolean; lastError: string | null; failedSince: number | null;
  /** The runner version the machine runs (its build id), or null before it said. */
  version: string | null;
  /** What its sessions may do there. */
  accessLevel: AccessLevel;
}

/** What Settings shows per agent: the machine it starts on, once one has connected. */
export async function runnersFor(core: Core, agentIds: string[]) {
  const out = new Map<string, RunnerState>();
  if (agentIds.length === 0) return out;
  const now = core.now();
  const rows = await core.k.selectFrom('agent_runners').selectAll().where('agent_id', 'in', agentIds).where('grant_id', 'is not', null).execute();
  for (const r of rows) {
    out.set(r.agent_id, {
      machine: r.machine ?? 'a machine', connectedAt: r.connected_at ?? r.created_at, lastSeenAt: r.last_seen_at,
      online: !!r.last_seen_at && now - r.last_seen_at < ONLINE_WINDOW, lastStartedAt: r.last_started_at,
      testStartedAt: r.test_started_at, testedAt: r.tested_at, waiting: r.pending_since !== null, lastError: r.last_error, failedSince: r.failed_since,
      version: r.runner_version, accessLevel: r.access_level,
    });
  }
  return out;
}

// ---------------------------------------------------------------- the machine signs in

const pairInput = z.object({
  code: z.string().trim().min(1).max(200),
  verifier: z.string().regex(/^[A-Za-z0-9\-._~]{43,128}$/),
  machine: text(80).pipe(z.string().min(1)),
});

/**
 * The runner sends the code the link page handed it, with its PKCE verifier, and gets the machine's own sign-in for
 * the agent. The code is used up in the same batch that makes the sign-in, so two machines can never both get one
 * from it. A machine that was connected before is signed out: one agent starts on one machine.
 */
export async function pair(core: Core, raw: unknown, ip: string | null) {
  await core.rateLimit(`runner-pair:${ipBucket(ip)}`, 30, HOUR, 'Too many tries. Run the command again in a while.');
  const input = pairInput.parse(raw);
  const stale = invalid('That code was used already or ran out. Run the command again to link this folder.');
  const hash = await sha256(input.code);
  const now = core.now();
  const row = await core.k.selectFrom('agent_runners')
    .innerJoin('agents', 'agents.id', 'agent_runners.agent_id')
    .innerJoin('workspaces', 'workspaces.id', 'agent_runners.workspace_id')
    .leftJoin('members', (j) => j.onRef('members.workspace_id', '=', 'agent_runners.workspace_id').onRef('members.user_id', '=', 'agent_runners.set_by_user_id').on('members.left_at', 'is', null))
    .select(['agent_runners.agent_id', 'agent_runners.workspace_id', 'agent_runners.actor_id', 'agent_runners.set_by_user_id', 'agent_runners.pair_expires_at', 'agent_runners.pair_challenge',
      'agents.display_name', 'agents.status', 'agents.scopes', 'agents.approved_by_user_id', 'workspaces.slug', 'workspaces.name as workspaceName', 'members.user_id as member'])
    .where('agent_runners.pair_hash', '=', hash).executeTakeFirst();
  if (!row || (row.pair_expires_at ?? 0) < now) throw stale;
  // Only the runner that opened the link page holds the verifier: a code seen anywhere else is no use.
  if (!row.pair_challenge || !timingSafeEqual(await s256(input.verifier), row.pair_challenge)) throw stale;
  // The same checks every sign-in of this agent passes on each call: it is active, and it still works for the person
  // who asked for this machine, who is still a member.
  if (row.status !== 'active' || !row.member || row.approved_by_user_id !== row.set_by_user_id) throw stale;

  const resource = `${core.ports.config.publicUrl}/mcp/${row.slug}`;
  const grant = await mintGrant(core, {
    clientName: `Helmspace runner on ${input.machine}`, workspaceId: row.workspace_id, agentId: row.agent_id, userId: row.set_by_user_id, scopes: row.scopes, resource,
  });
  const k = core.k;
  try {
    await core.db.batch([
      sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM agent_runners WHERE agent_id = ${row.agent_id} AND pair_hash = ${hash})`.compile(k),
      // The machine before this one, if any, is signed out.
      ...removeRunnerStatements(core, [row.agent_id]).slice(0, 2).map((s) => s.compile()),
      ...grant.statements,
      k.updateTable('agent_runners').set({
        pair_hash: null, pair_expires_at: null, pair_challenge: null, grant_id: grant.grantId, machine: input.machine, connected_at: now, last_seen_at: now, runner_version: null,
        access_level: sql<AccessLevel>`COALESCE(pair_access_level, access_level)`, pair_access_level: null,
        // The first machine takes work from now on: what was already in the agent's inbox is not started all at once.
        // A machine that takes over from another carries on where that one was, so work that waited is not lost.
        cursor: sql<number>`CASE WHEN grant_id IS NULL THEN COALESCE((SELECT MAX(event_cursor) FROM inbox_items WHERE actor_id = ${row.actor_id}), 0) ELSE cursor END`,
        pending_since: sql<number | null>`CASE WHEN grant_id IS NULL THEN NULL ELSE pending_since END`,
        last_started_at: null, test_started_at: null, tested_at: null, last_error: null, failed_since: null,
      }).where('agent_id', '=', row.agent_id).compile(),
      // One way to start an agent at a time: a wake-up link would start a second run for the same work.
      k.deleteFrom('agent_wakeups').where('agent_id', '=', row.agent_id).compile(),
    ]);
  } catch (e) {
    if (core.db.classifyError(e).kind === 'guard') throw stale;
    throw e;
  }
  return {
    ...grant.response,
    client_id: grant.clientId,
    token_endpoint: `${core.ports.config.publicUrl}/oauth/token`,
    mcp_url: resource,
    agent: { id: row.agent_id, name: row.display_name },
    workspace: { slug: row.slug, name: row.workspaceName },
  };
}

// ---------------------------------------------------------------- queueing

/** Marks work as waiting for the agent's runner, in the same batch as the inbox item. Null when it doesn't start a run. */
export function queueRunStatement(core: Core, workspaceId: string, actorId: string, taskId: string | null, reason: InboxReason, now: number) {
  if (!taskId || !RUN_REASONS.has(reason)) return null;
  return core.k.updateTable('agent_runners')
    .set({ pending_since: sql<number>`COALESCE(pending_since, ${now})`, last_work_at: now })
    .where('actor_id', '=', actorId).where('workspace_id', '=', workspaceId).compile();
}

// ---------------------------------------------------------------- the runner asks for work

const pollInput = z.object({
  /** How far the runner has taken: the `through` of an earlier answer, once its items are saved on the machine. */
  ack: z.number().int().min(0).optional(),
  /** Seconds to hold the request open when nothing is waiting. */
  wait: z.number().min(0).max(MAX_WAIT / 1000).default(0),
  /** A session started since the last request. */
  started: z.boolean().optional(),
  /** The test session at setup: it started, or it reached Helmspace. */
  test: z.enum(['started', 'ok']).optional(),
  /** Only say how things stand and hold the request: sent until the machine's setup test has passed, so it takes no work before it can do it. */
  idle: z.boolean().optional(),
  /** Why the last session could not start or failed; null after one that worked. */
  error: text(300).nullable().optional(),
  /** The runner's version (its build id). Older runners send none. */
  version: z.string().regex(/^[0-9a-z]{1,64}$/).optional(),
});

export interface RunItem { ref: string; taskId: string; title: string; reason: InboxReason; from: string; url: string }

/** A runner whose sign-in is no longer the agent's machine (another took over, or it was turned off) is told to stop. */
export class RunnerGone extends HelmspaceError {
  constructor() {
    super('conflict', 'This machine no longer starts this agent: another machine took over, or it was turned off in Helmspace.');
  }
}

/** Inbox items after `cursor` that start a run, oldest first, that the agent's person can still see. */
async function itemsAfter(core: Core, workspaceId: string, actorId: string, cursor: number, ownerUserId: string): Promise<{ items: RunItem[]; through: number }> {
  const rows = await core.k.selectFrom('inbox_items')
    .innerJoin('tasks', 'tasks.id', 'inbox_items.task_id')
    .innerJoin('workspaces', 'workspaces.id', 'tasks.workspace_id')
    .leftJoin('activity_events', (j) => j.onRef('activity_events.workspace_id', '=', 'inbox_items.workspace_id').onRef('activity_events.cursor', '=', 'inbox_items.event_cursor'))
    .leftJoin('actors', 'actors.id', 'activity_events.actor_id')
    .leftJoin('agents as fromAgent', 'fromAgent.id', 'actors.agent_id')
    .select(['inbox_items.reason', 'inbox_items.event_cursor', 'tasks.id as taskId', 'tasks.number', 'tasks.title', 'tasks.status', 'tasks.deleted_at', 'tasks.project_id', 'tasks.open_to_workspace',
      'workspaces.slug', 'actors.display_name as fromName', 'actors.user_id as fromUserId', 'fromAgent.approved_by_user_id as fromOwnerId'])
    .select((eb) => eb.exists(eb.selectFrom('task_assignees').select('task_assignees.task_id')
      .whereRef('task_assignees.task_id', '=', 'tasks.id').where('task_assignees.actor_id', '=', actorId)).as('assigned'))
    .where('inbox_items.workspace_id', '=', workspaceId).where('inbox_items.actor_id', '=', actorId)
    .where('inbox_items.event_cursor', '>', cursor).where('inbox_items.reason', 'in', [...RUN_REASONS])
    .orderBy('inbox_items.event_cursor').limit(MAX_ITEMS).execute();
  if (rows.length === 0) return { items: [], through: cursor };
  const key = (await core.settings(workspaceId)).key;
  const items: RunItem[] = [];
  const projects = new Map<string, Awaited<ReturnType<typeof projectAccess>>>();
  for (const r of rows) {
    if (r.deleted_at) continue;
    // A task moved back to the backlog since is parked: only a mention still starts a run.
    if (r.status === 'backlog' && r.reason !== 'mentioned') continue;
    if (r.reason === 'mentioned' && !mentionReaches(r, ownerUserId)) continue;
    if (r.project_id && !r.open_to_workspace) {
      if (!projects.has(r.project_id)) projects.set(r.project_id, await projectAccess(core, workspaceId, r.project_id));
      const project = projects.get(r.project_id);
      if (project?.private && !project.members.has(ownerUserId)) continue;
    }
    const ref = `${key}-${r.number}`;
    items.push({
      ref, taskId: r.taskId, title: r.title, reason: r.reason as InboxReason, from: (r.fromName ?? 'Someone').replace(/\s+/g, ' ').slice(0, 60),
      url: `${core.ports.config.publicUrl}/w/${r.slug}/t/${ref}`,
    });
  }
  // Items left out (deleted, parked, not visible) are passed over too, so they are not looked at again.
  return { items, through: rows.at(-1)!.event_cursor };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The runner's one call: it says what it has taken and how its sessions went, and gets the work that is waiting. With
 * nothing waiting, the request is held open and answers as soon as work lands (looked for every few seconds), so the
 * machine needs no address anyone can call. Each request also says the machine is online.
 */
export async function poll(core: Core, p: Principal, raw: unknown, signal?: AbortSignal): Promise<{ items: RunItem[]; through: number; accessLevel: AccessLevel }> {
  if (p.kind !== 'agent' || !p.agentId || !p.grantId || !p.ownerUserId) throw new RunnerGone();
  // What comes back names tasks: the same permission as reading them.
  requireScope(p, 'tasks:read');
  const input = pollInput.parse(raw ?? {});
  // A runner asks a few times a minute. Far more than that is not a runner.
  await core.rateLimit(`runner-poll:${p.grantId}`, 90, MINUTE, 'Too many requests for work. Wait a minute.');
  const k = core.k;
  const mine = () => k.selectFrom('agent_runners').select(['cursor', 'pending_since', 'failed_since', 'access_level']).where('agent_id', '=', p.agentId!).where('grant_id', '=', p.grantId!).executeTakeFirst();
  const row = await mine();
  if (!row) throw new RunnerGone();
  // Every answer says what the sessions may do: the runner starts each one with the level it heard last.
  let accessLevel = row.access_level;

  const now = core.now();
  const cursor = Math.max(row.cursor, input.ack ?? 0);
  await core.db.batch([
    k.updateTable('agent_runners').set({
      // Never backwards: an earlier request that lands late must not undo a later one.
      last_seen_at: now, cursor: sql<number>`MAX(cursor, ${cursor})`,
      ...(input.started ? { last_started_at: now } : {}),
      ...(input.test === 'started' ? { test_started_at: now } : {}),
      ...(input.test === 'ok' ? { tested_at: now } : {}),
      ...(input.error ? { last_error: input.error, failed_since: row.failed_since ?? now } : {}),
      ...(input.error === null || input.test === 'ok' ? { last_error: null, failed_since: null } : {}),
      ...(input.version ? { runner_version: input.version } : {}),
    }).where('agent_id', '=', p.agentId).where('grant_id', '=', p.grantId).compile(),
  ]);

  // The first look always reads the inbox, whatever the waiting mark says; while waiting, only the mark is read.
  const deadline = Date.now() + input.wait * 1000;
  const idle = input.idle === true;
  let look = !idle;
  for (;;) {
    if (look) {
      const found = await itemsAfter(core, p.workspaceId, p.actorId, cursor, p.ownerUserId);
      if (found.items.length > 0 || found.through > cursor) return { ...found, accessLevel };
      // Nothing waiting: clear the mark, unless work landed while this was looking (checked as the mark is cleared).
      await core.db.batch([
        k.updateTable('agent_runners').set({ pending_since: null }).where('agent_id', '=', p.agentId).where('grant_id', '=', p.grantId).where('pending_since', 'is not', null)
          .where((eb) => eb.not(eb.exists(eb.selectFrom('inbox_items').innerJoin('tasks', 'tasks.id', 'inbox_items.task_id').select('inbox_items.id')
            .where('inbox_items.workspace_id', '=', p.workspaceId).where('inbox_items.actor_id', '=', p.actorId)
            .where('inbox_items.event_cursor', '>', cursor).where('inbox_items.reason', 'in', [...RUN_REASONS])))).compile(),
      ]);
    }
    // A runner that hung up (it had something to say and asked again) is not waited for.
    if (Date.now() + WAIT_STEP > deadline || signal?.aborted) return { items: [], through: cursor, accessLevel };
    await sleep(WAIT_STEP);
    if (signal?.aborted) return { items: [], through: cursor, accessLevel };
    const next = await mine();
    if (!next) throw new RunnerGone();
    accessLevel = next.access_level;
    look = !idle && next.pending_since !== null;
  }
}
