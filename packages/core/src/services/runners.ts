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
 *
 * A step a session needs permission for is put to the agent's person on the task (a question), and the session waits
 * for their answer. Sessions can also show in their native harness, if the person turns that on: they still run, and
 * report, through Helmspace.
 */
import { sql } from 'kysely';
import { z } from 'zod';
import type { Core } from '../core';
import type { InboxReason } from '../batch';
import { forbidden, HelmspaceError, invalid, notFound } from '../errors';
import { requireScope, type Principal } from '../principal';
import { ipBucket, randomToken, sha256, timingSafeEqual, uuid7 } from '../util';
import { mentionReaches, projectAccess } from './access';
import { avatarUrl } from './avatars';
import { insertComment } from './comments';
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
/** Harnesses that can also show the sessions the runner starts in their own app, where their person can watch them. */
const HARNESS_VIEWS: ReadonlySet<string> = new Set(['claude']);
export const harnessCanShow = (app: string): boolean => HARNESS_VIEWS.has(app);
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
export async function startPairing(core: Core, userId: string, agentId: string, req: LinkRequest, level: AccessLevel = DEFAULT_ACCESS, showInHarness = false) {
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
  // These apply when the machine links: until then, a machine already linked keeps its own.
  const shown = showInHarness && harnessCanShow(agent.app) ? 1 : 0;
  const pair = {
    pair_hash: await sha256(code), pair_expires_at: now + PAIR_TTL, pair_challenge: req.challenge, pair_access_level: level, pair_show_in_harness: shown, set_by_user_id: userId,
  };
  await core.db.batch([
    core.k.insertInto('agent_runners').values({
      agent_id: agent.id, workspace_id: agent.workspace_id, actor_id: actor.id, created_at: now, ...pair,
      grant_id: null, machine: null, connected_at: null, last_seen_at: null, cursor: 0, pending_since: null, last_work_at: null,
      last_started_at: null, test_started_at: null, tested_at: null, last_error: null, failed_since: null, runner_version: null, access_level: level,
      show_in_harness: shown, harness_by_command: null, harness_note: null,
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

export const runnerOptionsInput = z.object({ accessLevel: accessLevelInput.optional(), showInHarness: z.boolean().optional() })
  .refine((o) => o.accessLevel !== undefined || o.showInHarness !== undefined, 'Say what to change: accessLevel or showInHarness');

/**
 * Changes what the machine's sessions may do, and whether they show in their native harness. A session already
 * running keeps how it started; the next one takes this.
 */
export async function setRunnerOptions(core: Core, agentId: string, app: string, raw: unknown) {
  const input = runnerOptionsInput.parse(raw);
  const row = await core.k.selectFrom('agent_runners').select('agent_id').where('agent_id', '=', agentId).where('grant_id', 'is not', null).executeTakeFirst();
  if (!row) throw notFound('Machine');
  if (input.showInHarness && !harnessCanShow(app)) throw invalid(`${RUNNER_HARNESSES[app] ?? 'Its harness'} has no app of its own to show sessions in.`);
  await core.db.batch([core.k.updateTable('agent_runners').set({
    ...(input.accessLevel ? { access_level: input.accessLevel } : {}),
    // A machine that could not show them says so again with its next request, if it still can't.
    ...(input.showInHarness !== undefined ? { show_in_harness: input.showInHarness ? 1 : 0, harness_note: null } : {}),
  }).where('agent_id', '=', agentId).where('grant_id', 'is not', null).compile()]);
}

export interface RunnerState {
  machine: string; connectedAt: number; lastSeenAt: number | null; online: boolean; lastStartedAt: number | null;
  testStartedAt: number | null; testedAt: number | null; waiting: boolean; lastError: string | null; failedSince: number | null;
  /** The runner version the machine runs (its build id), or null before it said. */
  version: string | null;
  /** What its sessions may do there. */
  accessLevel: AccessLevel;
  /** Whether its harness has an app of its own to show sessions in. */
  harnessView: boolean;
  /** Whether its sessions show in their native harness: the person's choice here, unless the runner's command set it. */
  showInHarness: boolean;
  /** Set by the runner's command (true on, false off) rather than here; null when it follows this choice. */
  harnessByCommand: boolean | null;
  /** Why the sessions can't show there right now, as the runner said; null when they can, or when it is off. */
  harnessNote: string | null;
}

/** What Settings shows per agent: the machine it starts on, once one has connected. */
export async function runnersFor(core: Core, agentIds: string[]) {
  const out = new Map<string, RunnerState>();
  if (agentIds.length === 0) return out;
  const now = core.now();
  const rows = await core.k.selectFrom('agent_runners').innerJoin('agents', 'agents.id', 'agent_runners.agent_id').selectAll('agent_runners').select('agents.app')
    .where('agent_runners.agent_id', 'in', agentIds).where('agent_runners.grant_id', 'is not', null).execute();
  for (const r of rows) {
    const byCommand = r.harness_by_command === null ? null : r.harness_by_command === 1;
    out.set(r.agent_id, {
      machine: r.machine ?? 'a machine', connectedAt: r.connected_at ?? r.created_at, lastSeenAt: r.last_seen_at,
      online: !!r.last_seen_at && now - r.last_seen_at < ONLINE_WINDOW, lastStartedAt: r.last_started_at,
      testStartedAt: r.test_started_at, testedAt: r.tested_at, waiting: r.pending_since !== null, lastError: r.last_error, failedSince: r.failed_since,
      version: r.runner_version, accessLevel: r.access_level, harnessView: harnessCanShow(r.app),
      showInHarness: byCommand ?? r.show_in_harness === 1, harnessByCommand: byCommand, harnessNote: r.harness_note,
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
        show_in_harness: sql<number>`COALESCE(pair_show_in_harness, show_in_harness)`, pair_show_in_harness: null, harness_by_command: null, harness_note: null,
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
  /** How showing sessions in their native harness stands on the machine: set by its command or not, and why it can't. */
  harness: z.object({ byCommand: z.boolean().nullable(), note: text(200).nullable() }).optional(),
  /** Sessions started since the last request: each shows on its task, with how to open it on the machine. */
  sessions: z.array(z.object({
    taskId: z.string().min(1).max(64),
    sessionId: z.string().regex(/^[0-9A-Za-z_-]{6,64}$/),
    resume: text(300).pipe(z.string().min(1)),
    url: z.string().max(500).nullable().optional(),
  })).max(10).optional(),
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
export async function poll(core: Core, p: Principal, raw: unknown, signal?: AbortSignal): Promise<{ items: RunItem[]; through: number; accessLevel: AccessLevel; showInHarness: boolean }> {
  if (p.kind !== 'agent' || !p.agentId || !p.grantId || !p.ownerUserId) throw new RunnerGone();
  // What comes back names tasks: the same permission as reading them.
  requireScope(p, 'tasks:read');
  const input = pollInput.parse(raw ?? {});
  // A runner asks a few times a minute. Far more than that is not a runner.
  await core.rateLimit(`runner-poll:${p.grantId}`, 90, MINUTE, 'Too many requests for work. Wait a minute.');
  const k = core.k;
  const mine = () => k.selectFrom('agent_runners').select(['cursor', 'pending_since', 'failed_since', 'access_level', 'show_in_harness', 'machine'])
    .where('agent_id', '=', p.agentId!).where('grant_id', '=', p.grantId!).executeTakeFirst();
  const row = await mine();
  if (!row) throw new RunnerGone();
  // Every answer says what the sessions may do and where they show: the runner starts each one with what it heard last.
  let accessLevel = row.access_level;
  let showInHarness = row.show_in_harness === 1;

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
      ...(input.harness ? { harness_by_command: input.harness.byCommand === null ? null : input.harness.byCommand ? 1 : 0, harness_note: input.harness.note } : {}),
    }).where('agent_id', '=', p.agentId).where('grant_id', '=', p.grantId).compile(),
  ]);
  if (input.sessions?.length) await noteSessions(core, p, row.machine ?? 'a machine', input.sessions);

  // The first look always reads the inbox, whatever the waiting mark says; while waiting, only the mark is read.
  const deadline = Date.now() + input.wait * 1000;
  const idle = input.idle === true;
  let look = !idle;
  for (;;) {
    if (look) {
      const found = await itemsAfter(core, p.workspaceId, p.actorId, cursor, p.ownerUserId);
      if (found.items.length > 0 || found.through > cursor) return { ...found, accessLevel, showInHarness };
      // Nothing waiting: clear the mark, unless work landed while this was looking (checked as the mark is cleared).
      await core.db.batch([
        k.updateTable('agent_runners').set({ pending_since: null }).where('agent_id', '=', p.agentId).where('grant_id', '=', p.grantId).where('pending_since', 'is not', null)
          .where((eb) => eb.not(eb.exists(eb.selectFrom('inbox_items').innerJoin('tasks', 'tasks.id', 'inbox_items.task_id').select('inbox_items.id')
            .where('inbox_items.workspace_id', '=', p.workspaceId).where('inbox_items.actor_id', '=', p.actorId)
            .where('inbox_items.event_cursor', '>', cursor).where('inbox_items.reason', 'in', [...RUN_REASONS])))).compile(),
      ]);
    }
    // A runner that hung up (it had something to say and asked again) is not waited for.
    if (Date.now() + WAIT_STEP > deadline || signal?.aborted) return { items: [], through: cursor, accessLevel, showInHarness };
    await sleep(WAIT_STEP);
    if (signal?.aborted) return { items: [], through: cursor, accessLevel, showInHarness };
    const next = await mine();
    if (!next) throw new RunnerGone();
    accessLevel = next.access_level;
    showInHarness = next.show_in_harness === 1;
    look = !idle && next.pending_since !== null;
  }
}

// ---------------------------------------------------------------- sessions on the task

/** A link a harness gave for watching a session: https only, kept as it came. */
const harnessUrl = (raw: string | null | undefined): string | null => {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
};

/**
 * Each session the runner started shows on its task: where it runs, and how its person opens it there (the resume
 * command, the session's id, and its link in the native harness when it shows there). A session told of again (picked
 * up later, or its link found after it started) only updates how to open it. A task the agent can't see is passed over.
 */
async function noteSessions(core: Core, p: Principal, machine: string, sessions: NonNullable<z.infer<typeof pollInput>['sessions']>) {
  const b = core.batch(p);
  let any = false;
  // One session told of twice in one request (it started, then its link came) is one session.
  const once = new Map<string, (typeof sessions)[number]>();
  for (const s of sessions) {
    const before = once.get(`${s.taskId} ${s.sessionId}`);
    once.set(`${s.taskId} ${s.sessionId}`, { ...s, url: s.url ?? before?.url ?? null });
  }
  for (const s of once.values()) {
    const task = await core.task(p, s.taskId).catch(() => null);
    if (!task) continue;
    const known = await core.k.selectFrom('runner_sessions').select('id').where('task_id', '=', task.id).where('agent_id', '=', p.agentId!)
      .where('session_id', '=', s.sessionId).executeTakeFirst();
    if (known) {
      b.add(core.k.updateTable('runner_sessions').set({ resume: s.resume, ...(s.url !== undefined && s.url !== null ? { url: harnessUrl(s.url) } : {}) }).where('id', '=', known.id));
      any = true;
      continue;
    }
    // How to open it stays out of the event, which the whole workspace's change feed carries.
    const id = uuid7(core.now());
    b.add(core.k.insertInto('runner_sessions').values({
      id, workspace_id: p.workspaceId, task_id: task.id, agent_id: p.agentId!, session_id: s.sessionId, resume: s.resume, url: harnessUrl(s.url), started_at: core.now(),
    }));
    b.event('session_started', task.id, { machine, runnerSessionId: id });
    any = true;
  }
  if (any) await b.commit();
}

/** How to open each session on its machine, for the agent's person: by the ids `session_started` events carry. */
export async function sessionDetails(core: Core, p: Principal, ids: string[]) {
  const out = new Map<string, { sessionId: string; resume: string; url: string | null }>();
  if (!ids.length || p.kind !== 'user' || !p.userId) return out;
  const rows = await core.k.selectFrom('runner_sessions').innerJoin('agents', 'agents.id', 'runner_sessions.agent_id')
    .select(['runner_sessions.id', 'runner_sessions.session_id', 'runner_sessions.resume', 'runner_sessions.url'])
    .where('runner_sessions.workspace_id', '=', p.workspaceId).where('runner_sessions.id', 'in', ids).where('agents.approved_by_user_id', '=', p.userId).execute();
  for (const r of rows) out.set(r.id, { sessionId: r.session_id, resume: r.resume, url: r.url });
  return out;
}

// ---------------------------------------------------------------- questions: a step a session needs permission for

/** How long a question can be answered. The runner gives up sooner, when its session's time is up. */
const QUESTION_TTL = 24 * HOUR;
export const QUESTION_KINDS = ['write', 'run', 'fetch', 'use'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export type QuestionAnswer = 'allow' | 'deny' | 'expired';

const askInput = z.object({
  taskId: z.string().min(1).max(64),
  kind: z.enum(QUESTION_KINDS),
  /** What it is about: the file, the command, the address, or the tool's name. */
  detail: text(300).pipe(z.string().min(1)),
});

const VERB: Record<QuestionKind, string> = { write: 'write', run: 'run', fetch: 'fetch', use: 'use' };
/** The question as the task shows it, in the agent's words. The detail is quoted as code, so nothing in it is formatting. */
export const questionText = (kind: QuestionKind, detail: string) => `Can I ${VERB[kind]} \`${detail.replace(/`/g, "'")}\`?`;

/** The machine this call comes from, if it is still the agent's: questions come only from a linked runner. */
async function runnerOf(core: Core, p: Principal) {
  if (p.kind !== 'agent' || !p.agentId || !p.grantId || !p.ownerUserId) throw new RunnerGone();
  const row = await core.k.selectFrom('agent_runners').select(['agent_id']).where('agent_id', '=', p.agentId).where('grant_id', '=', p.grantId).executeTakeFirst();
  if (!row) throw new RunnerGone();
  return { agentId: p.agentId, grantId: p.grantId, ownerUserId: p.ownerUserId };
}

/** Whether the hand raised last on the task is a question from a session (not the agent asking for a review). */
async function lastHandIsQuestion(core: Core, taskId: string) {
  const latest = await core.k.selectFrom('activity_events').select('type').where('task_id', '=', taskId).where('type', 'in', ['review_requested', 'permission_asked'])
    .orderBy('cursor', 'desc').limit(1).executeTakeFirst();
  return latest?.type === 'permission_asked';
}

const openQuestions = (core: Core, taskId: string) => core.k.selectFrom('runner_questions').select('runner_questions.id').where('runner_questions.task_id', '=', taskId)
  .where('runner_questions.answer', 'is', null).where('runner_questions.asked_at', '>', core.now() - QUESTION_TTL);

/** Whether the task waits on a question a session asked: a comment doesn't answer that, its buttons do. */
export async function questionWaiting(core: Core, taskId: string) {
  const [last, open] = await Promise.all([lastHandIsQuestion(core, taskId), openQuestions(core, taskId).limit(1).executeTakeFirst()]);
  return last && !!open;
}

/**
 * Whether the task should go back to what it was once this question is settled: it was waiting because of it (no
 * hand raised since), and no other question is open on it.
 */
async function settlesTask(core: Core, task: { id: string; status: string }, questionId: string) {
  if (task.status !== 'needs_attention') return false;
  const [last, other] = await Promise.all([lastHandIsQuestion(core, task.id), openQuestions(core, task.id).where('runner_questions.id', '!=', questionId).limit(1).executeTakeFirst()]);
  return last && !other;
}

/**
 * A session on the machine needs permission for a step its access level doesn't cover: the agent raises a hand on the
 * task with the question, the task waits for a person, and the agent's person hears about it. Only they can answer:
 * it runs on their machine, as them.
 */
export async function askQuestion(core: Core, p: Principal, raw: unknown): Promise<{ id: string }> {
  const runner = await runnerOf(core, p);
  requireScope(p, 'comments:write');
  const input = askInput.parse(raw);
  await core.rateLimit(`runner-ask:${runner.grantId}`, 120, HOUR, 'Too many questions from this machine. Wait a while.');
  const task = await core.task(p, input.taskId);
  const owner = await core.k.selectFrom('actors').select('id').where('workspace_id', '=', p.workspaceId).where('user_id', '=', runner.ownerUserId).executeTakeFirst();
  const now = core.now();
  const id = uuid7(now);
  const b = core.batch(p);
  b.add(core.k.insertInto('runner_questions').values({
    id, workspace_id: p.workspaceId, task_id: task.id, agent_id: runner.agentId, grant_id: runner.grantId, kind: input.kind, detail: input.detail,
    answer: null, asked_at: now, answered_at: null, answered_by_actor_id: null,
  }));
  const commentId = insertComment(core, b, task.id, questionText(input.kind, input.detail), now);
  // A closed task stays closed: the question still shows, and can still be answered.
  const waits = task.status !== 'done' && task.status !== 'canceled';
  if (waits) {
    b.add(core.k.updateTable('tasks').set({
      status: 'needs_attention',
      status_before_attention: task.status === 'needs_attention' ? task.status_before_attention : task.status,
      updated_at: now,
    }).where('id', '=', task.id));
  }
  b.event('permission_asked', task.id, { questionId: id, kind: input.kind, detail: input.detail, commentId, from: task.status });
  if (owner) b.inbox([owner.id], task.id, 'needs_attention');
  await b.commit();
  return { id };
}

/** Records an answer, and sends the task back to what it was when this question was why it waited. */
async function settle(core: Core, p: Principal, q: { id: string; task_id: string }, answer: QuestionAnswer) {
  const task = await core.k.selectFrom('tasks').select(['id', 'status', 'status_before_attention']).where('id', '=', q.task_id).executeTakeFirstOrThrow();
  const back = await settlesTask(core, task, q.id);
  const to = task.status_before_attention ?? 'in_progress';
  const now = core.now();
  const b = core.batch(p);
  b.guard(sql`EXISTS (SELECT 1 FROM runner_questions WHERE id = ${q.id} AND answer IS NULL)`);
  b.add(core.k.updateTable('runner_questions').set({ answer, answered_at: now, answered_by_actor_id: p.actorId }).where('id', '=', q.id).where('answer', 'is', null));
  if (back) b.add(core.k.updateTable('tasks').set({ status: to, status_before_attention: null, updated_at: now }).where('id', '=', task.id).where('status', '=', 'needs_attention'));
  b.event('permission_answered', task.id, { questionId: q.id, answer, ...(back ? { status: { from: 'needs_attention', to } } : {}) });
  try {
    await b.commit();
  } catch (e) {
    if (core.db.classifyError(e).kind === 'guard') throw invalid('This was answered already.');
    throw e;
  }
}

const answerInput = z.object({ allow: z.boolean() });

/**
 * The agent's person answers a question on the task: allow lets the session take that one step, deny tells it to go on
 * without it. Nobody else can: the step runs on their machine, as them.
 */
export async function answerQuestion(core: Core, p: Principal, taskRef: string, questionId: string, raw: unknown) {
  if (p.kind !== 'user' || !p.userId) throw forbidden('Only the person whose machine this runs on can answer it.');
  const { allow } = answerInput.parse(raw);
  const task = await core.task(p, taskRef);
  const q = await core.k.selectFrom('runner_questions').innerJoin('agents', 'agents.id', 'runner_questions.agent_id')
    .select(['runner_questions.id', 'runner_questions.task_id', 'runner_questions.answer', 'runner_questions.asked_at', 'agents.approved_by_user_id', 'agents.display_name'])
    .where('runner_questions.id', '=', questionId).where('runner_questions.task_id', '=', task.id).executeTakeFirst();
  if (!q) throw notFound('Question');
  if (q.approved_by_user_id !== p.userId) throw forbidden(`Only the person who runs ${q.display_name} can answer this: it runs on their machine.`);
  if (q.answer) throw invalid('This was answered already.');
  if (q.asked_at <= core.now() - QUESTION_TTL) throw invalid(`This ran out. ${q.display_name} went on without it.`);
  await settle(core, p, q, allow ? 'allow' : 'deny');
}

const REPLY_ALLOW = /^\s*(yes|y|yep|yeah|ok|okay|sure|allow|allowed|go ahead)[\s.!]*$/i;
const REPLY_DENY = /^\s*(no|n|nope|deny|denied|don'?t)[\s.!]*$/i;

/**
 * A reply of a plain yes or no answers the one question waiting on the task, when it comes from the person whose
 * agent asked it: the same as its Allow or Deny. Null when the reply is not that.
 */
export async function replyAnswer(core: Core, p: Principal, taskId: string, body: string) {
  if (p.kind !== 'user' || !p.userId) return null;
  const answer: QuestionAnswer | null = REPLY_ALLOW.test(body) ? 'allow' : REPLY_DENY.test(body) ? 'deny' : null;
  if (!answer) return null;
  const open = await openQuestions(core, taskId).innerJoin('agents', 'agents.id', 'runner_questions.agent_id')
    .select(['runner_questions.task_id', 'agents.approved_by_user_id']).limit(2).execute();
  const q = open.length === 1 && open[0]!.approved_by_user_id === p.userId ? open[0]! : null;
  return q ? { question: { id: q.id, task_id: q.task_id }, answer } : null;
}

/** Settles a question a reply answered. It may have been answered a moment before: then the reply is only a comment. */
export async function answerByReply(core: Core, p: Principal, reply: NonNullable<Awaited<ReturnType<typeof replyAnswer>>>) {
  try {
    await settle(core, p, reply.question, reply.answer);
  } catch (e) {
    if (!(e instanceof HelmspaceError)) throw e;
  }
}

const questionInput = z.object({ expire: z.boolean().optional() });

/**
 * The runner asks how its question stands while its session waits, and says when it stops waiting (the session's
 * time is up, or it ended): then nobody can answer it any more, and the task shows it went unanswered.
 */
export async function questionState(core: Core, p: Principal, questionId: string, raw: unknown): Promise<{ answer: QuestionAnswer | null }> {
  const runner = await runnerOf(core, p);
  const input = questionInput.parse(raw ?? {});
  await core.rateLimit(`runner-question:${runner.grantId}`, 300, MINUTE, 'Too many requests. Wait a minute.');
  const q = await core.k.selectFrom('runner_questions').select(['id', 'task_id', 'answer', 'asked_at', 'grant_id'])
    .where('id', '=', questionId).where('workspace_id', '=', p.workspaceId).executeTakeFirst();
  // Only the machine that asked: another one's questions are none of its business.
  if (!q || q.grant_id !== runner.grantId) throw notFound('Question');
  if (q.answer) return { answer: q.answer };
  if (!input.expire && q.asked_at > core.now() - QUESTION_TTL) return { answer: null };
  try {
    await settle(core, p, q, 'expired');
  } catch (e) {
    if (!(e instanceof HelmspaceError)) throw e;
  }
  const now = await core.k.selectFrom('runner_questions').select('answer').where('id', '=', q.id).executeTakeFirstOrThrow();
  return { answer: now.answer };
}

/** How each question on an activity page stands now, for the page to show its buttons or its answer. */
export async function questionAnswers(core: Core, workspaceId: string, ids: string[]): Promise<Map<string, QuestionAnswer | null>> {
  const out = new Map<string, QuestionAnswer | null>();
  if (!ids.length) return out;
  const rows = await core.k.selectFrom('runner_questions').select(['id', 'answer', 'asked_at']).where('workspace_id', '=', workspaceId).where('id', 'in', ids).execute();
  const stale = core.now() - QUESTION_TTL;
  for (const r of rows) out.set(r.id, r.answer ?? (r.asked_at <= stale ? 'expired' : null));
  return out;
}

