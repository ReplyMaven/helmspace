/**
 * GitHub: pull requests and issues linked to tasks.
 *
 * A link is made three ways: someone puts a GitHub pull request or issue URL in a task's brief or a comment; a pull
 * request or issue names the task's reference (MKT-12) in its title, description or branch; or GitHub tells us about
 * one already linked. A workspace connects GitHub once (Settings › GitHub): GitHub's webhook posts pull request and
 * issue events, signed with the workspace's secret, and keeps every link's title and state current. When a task's
 * last open pull request merges, the task is marked Done, unless a person still has to check a criterion.
 *
 * Without a connection, links still work for public repositories: their title and state are fetched once when linked.
 * A token, when given, reads private ones.
 */
import { sql, type Compilable } from 'kysely';
import { z } from 'zod';
import type { GithubConnectionsTable, GithubLinksTable, GithubState, TaskStatus } from '@helmspace/db';
import type { Batch } from '../batch';
import type { Core } from '../core';
import { HelmspaceError, invalid, notFound } from '../errors';
import { isAdmin, requireAdmin, requirePerson, requireScope, requireUser, SCOPES, type Principal } from '../principal';
import { chunks, randomToken, timingSafeEqual, uuid7 } from '../util';
import { updateTask } from './tasks';
import type { ActorRef } from './views';

export const SECRET_PURPOSE = 'github-webhook-secret';
export const TOKEN_PURPOSE = 'github-token';
const API = 'https://api.github.com';
const FETCH_TIMEOUT = 10_000;
/** Links one brief, comment or pull request can make at once. */
const MAX_LINKS = 10;
/** Webhook deliveries one workspace may send a minute. A busy organization sends a few; more is someone guessing. */
const DELIVERIES_PER_MINUTE = 300;
/** Unsigned posts allowed per address in ten minutes. */
const BAD_DELIVERIES = 30;
/** How long a delivery id is remembered (rate limits are pruned after two days). */
const DELIVERY_MEMORY = 2 * 24 * 60 * 60_000;

export const GITHUB_ACTOR = 'GitHub';
/** The workspace's GitHub actor has a fixed id, so making it twice (two first deliveries at once) is harmless. */
export const githubActorId = (workspaceId: string) => `github-${workspaceId}`;
export const isGithubActor = (id: string) => id.startsWith('github-');

type Kind = GithubLinksTable['kind'];

export interface GithubRef { repo: string; repoKey: string; number: number; kind: Kind }

export interface GithubLinkView {
  id: string;
  kind: Kind;
  /** owner/name. */
  repo: string;
  number: number;
  title: string | null;
  state: GithubState;
  url: string;
  linkedBy: ActorRef | null;
  createdAt: number;
}

export const itemUrl = (repo: string, kind: Kind, number: number) => `https://github.com/${repo}/${kind === 'pull' ? 'pull' : 'issues'}/${number}`;

// ---------------------------------------------------------------- finding links in text

/** github.com/<owner>/<repo>/pull/<n> or /issues/<n>, with or without a tail (/files, #issuecomment-1). */
const ITEM_URL = /\bhttps?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/(pull|issues)\/(\d{1,9})(?!\d)/g;

/** The pull requests and issues a text links to, each once, in order. */
export function parseLinks(text: string): GithubRef[] {
  const out = new Map<string, GithubRef>();
  for (const m of text.matchAll(ITEM_URL)) {
    const repo = `${m[1]}/${m[2]!.replace(/\.git$/, '')}`;
    const number = Number(m[4]);
    if (!number || repo.endsWith('/.') || repo.endsWith('/..')) continue;
    const key = `${repo.toLowerCase()}#${number}`;
    if (!out.has(key)) out.set(key, { repo, repoKey: repo.toLowerCase(), number, kind: m[3] === 'pull' ? 'pull' : 'issue' });
    if (out.size >= MAX_LINKS) break;
  }
  return [...out.values()];
}

/** Task numbers a pull request or issue names by reference ("MKT-12", "mkt-12-fix-login" as a branch), each once. */
export function refNumbers(key: string, ...texts: (string | null | undefined)[]): number[] {
  const re = new RegExp(`(?<![A-Za-z0-9])${key.replace(/[^A-Za-z]/g, '')}-(\\d{1,9})(?!\\d)`, 'gi');
  const out = new Set<number>();
  for (const text of texts) {
    for (const m of (text ?? '').matchAll(re)) {
      out.add(Number(m[1]));
      if (out.size >= MAX_LINKS) return [...out];
    }
  }
  return [...out];
}

/**
 * Links a brief or comment's GitHub URLs to the task, in the caller's batch. Returns the ids of new links, to sync
 * once the batch commits (see `syncAfterCommit`).
 */
export async function linkFromText(core: Core, b: Batch, taskId: string, text: string): Promise<string[]> {
  const refs = parseLinks(text);
  if (!refs.length) return [];
  const have = await core.k.selectFrom('github_links').select(['repo_key', 'number']).where('task_id', '=', taskId).execute();
  const now = core.now();
  const ids: string[] = [];
  for (const r of refs) {
    if (have.some((h) => h.repo_key === r.repoKey && h.number === r.number)) continue;
    const id = uuid7(now);
    ids.push(id);
    b.add(core.k.insertInto('github_links').values({
      id, workspace_id: b.workspaceId, task_id: taskId, repo: r.repo, repo_key: r.repoKey, number: r.number, kind: r.kind,
      title: null, state: 'unknown', linked_by_actor_id: b.actorId, created_at: now, synced_at: null,
    }).onConflict((oc) => oc.columns(['task_id', 'repo_key', 'number']).doNothing()));
  }
  return ids;
}

/** Fills in new links' titles and states from GitHub once the response is out. */
export function syncAfterCommit(core: Core, workspaceId: string, linkIds: string[]): void {
  if (linkIds.length) core.defer(syncLinks(core, workspaceId, linkIds));
}

// ---------------------------------------------------------------- reading GitHub

interface Item { repo: string; kind: Kind; title: string; state: GithubState }

const prState = (pr: { state?: string; merged?: boolean | null; merged_at?: string | null; draft?: boolean | null }): GithubState =>
  pr.merged || pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : pr.draft ? 'draft' : 'open';

const apiItem = z.object({
  title: z.string(),
  state: z.string(),
  draft: z.boolean().nullish(),
  merged: z.boolean().nullish(),
  merged_at: z.string().nullish(),
  html_url: z.string(),
  // On the issues endpoint, an issue that is a pull request says so.
  pull_request: z.object({ merged_at: z.string().nullish() }).nullish(),
});

/** One pull request or issue from GitHub's API; null when it cannot be read (private without a token, gone, GitHub down). */
async function fetchItem(core: Core, token: string | null, ref: { repo: string; kind: Kind; number: number }): Promise<Item | null> {
  const f = core.ports.fetch ?? fetch;
  const path = `/repos/${ref.repo.split('/').map(encodeURIComponent).join('/')}/${ref.kind === 'pull' ? 'pulls' : 'issues'}/${ref.number}`;
  try {
    const res = await f(`${API}${path}`, { headers: apiHeaders(token), signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const raw = apiItem.safeParse(await res.json());
    if (!raw.success) return null;
    const it = raw.data;
    const html = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/\d+/.exec(it.html_url);
    const isPull = ref.kind === 'pull' || !!it.pull_request || html?.[2] === 'pull';
    return {
      repo: html?.[1] ?? ref.repo,
      kind: isPull ? 'pull' : 'issue',
      title: it.title,
      state: isPull ? prState({ ...it, merged_at: it.merged_at ?? it.pull_request?.merged_at }) : it.state === 'closed' ? 'closed' : 'open',
    };
  } catch {
    return null;
  }
}

function apiHeaders(token: string | null): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Helmspace',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function connection(core: Core, workspaceId: string): Promise<GithubConnectionsTable | undefined> {
  return core.k.selectFrom('github_connections').selectAll().where('workspace_id', '=', workspaceId).executeTakeFirst();
}

async function tokenOf(core: Core, conn: GithubConnectionsTable | undefined): Promise<string | null> {
  return conn?.token ? core.unseal(TOKEN_PURPOSE, conn.token) : null;
}

/** The workspace's GitHub actor, made the first time it is needed. */
async function ensureActor(core: Core, workspaceId: string): Promise<string> {
  const id = githubActorId(workspaceId);
  await core.db.batch([
    core.k.insertInto('actors').values({ id, workspace_id: workspaceId, kind: 'system', user_id: null, agent_id: null, display_name: GITHUB_ACTOR, created_at: core.now() })
      .onConflict((oc) => oc.column('id').doNothing()).compile(),
  ]);
  return id;
}

/** Reads new links from GitHub. Links that cannot be read stay as they are: the URL still opens. */
export async function syncLinks(core: Core, workspaceId: string, linkIds: string[]): Promise<void> {
  const links = (await Promise.all(chunks(linkIds).map((ids) => core.k.selectFrom('github_links').selectAll().where('id', 'in', ids).where('workspace_id', '=', workspaceId).execute()))).flat();
  if (!links.length) return;
  const conn = await connection(core, workspaceId);
  const token = await tokenOf(core, conn);
  const actorId = await ensureActor(core, workspaceId);
  // Anyone here can paste a link, and the token may read private repositories nobody here should read through it.
  // So it is used only for repositories whose webhook has linked something here, the ones connected to this workspace.
  // Others are read as public; a private one gets its title when its webhook reports on it.
  const connected = token
    ? new Set((await core.k.selectFrom('github_links').select('repo_key').distinct().where('workspace_id', '=', workspaceId).where('linked_by_actor_id', '=', actorId).execute()).map((r) => r.repo_key))
    : new Set<string>();
  const b = core.batch({ workspaceId, actorId });
  const now = core.now();
  // All at once, so a slow GitHub still lands well inside the time a deferred task gets after the response.
  const items = await Promise.all(links.map((l) => fetchItem(core, connected.has(l.repo_key) ? token : null, l)));
  links.forEach((l, i) => {
    const it = items[i];
    if (!it) return;
    // GitHub's spelling of the name, but only a change of case: a moved repository keeps the name webhooks match on.
    const repo = it.repo.toLowerCase() === l.repo_key ? it.repo : l.repo;
    b.add(core.k.updateTable('github_links').set({ title: it.title, state: it.state, kind: it.kind, repo, synced_at: now }).where('id', '=', l.id));
    // Not shown in the thread; it tells open apps to refresh the task.
    b.event('github', l.task_id, { action: 'synced', ...payloadOf({ ...l, ...it, repo }) });
  });
  await b.commit();
}

const payloadOf = (l: { repo: string; kind: Kind; number: number; title: string | null; state: GithubState }) => ({
  kind: l.kind, repo: l.repo, number: l.number, title: l.title, state: l.state, url: itemUrl(l.repo, l.kind, l.number),
});

// ---------------------------------------------------------------- the task's links

export async function linksForTask(core: Core, taskId: string, actors: Map<string, ActorRef>): Promise<GithubLinkView[]> {
  // Links made together (one comment) keep the order they were written in.
  const rows = await core.k.selectFrom('github_links').selectAll().where('task_id', '=', taskId).orderBy('created_at').orderBy(sql`rowid`).execute();
  return rows.map((r) => ({
    id: r.id, kind: r.kind, repo: r.repo, number: r.number, title: r.title, state: r.state, url: itemUrl(r.repo, r.kind, r.number),
    linkedBy: actors.get(r.linked_by_actor_id) ?? null, createdAt: r.created_at,
  }));
}

/** Takes a link off a task. A URL still in the task's text does not bring it back. */
export async function unlink(core: Core, p: Principal, taskId: string, linkId: string): Promise<void> {
  requirePerson(p);
  requireScope(p, 'tasks:write');
  const task = await core.task(p, taskId);
  const link = await core.k.selectFrom('github_links').selectAll().where('id', '=', linkId).where('task_id', '=', task.id).executeTakeFirst();
  if (!link) throw notFound('Link');
  await core.checkQuota(p);
  await core.batch(p).add(core.k.deleteFrom('github_links').where('id', '=', link.id))
    .event('github', task.id, { action: 'unlinked', ...payloadOf(link) }).commit();
}

// ---------------------------------------------------------------- settings

export interface GithubSettingsView {
  connected: boolean;
  /** Where GitHub's webhook posts. */
  webhookUrl: string;
  /** The webhook secret, for admins setting the webhook up; null for everyone else. */
  secret: string | null;
  hasToken: boolean;
  closeOnMerge: boolean;
  lastDeliveryAt: number | null;
  lastEvent: string | null;
}

const webhookUrl = (core: Core, workspaceId: string) => `${core.ports.config.publicUrl}/api/github/${workspaceId}`;

export async function getSettings(core: Core, p: Principal): Promise<GithubSettingsView> {
  requireUser(p);
  const conn = await connection(core, p.workspaceId);
  return {
    connected: !!conn,
    webhookUrl: webhookUrl(core, p.workspaceId),
    secret: conn && isAdmin(p) ? await core.unseal(SECRET_PURPOSE, conn.webhook_secret) : null,
    hasToken: !!conn?.token,
    closeOnMerge: conn ? conn.close_on_merge === 1 : true,
    lastDeliveryAt: conn?.last_delivery_at ?? null,
    lastEvent: conn?.last_event ?? null,
  };
}

export const settingsInput = z.object({
  closeOnMerge: z.boolean().optional(),
  /** A token that reads the workspace's private repositories; null removes it. */
  token: z.string().trim().max(512).nullable().optional(),
});

/** Connects GitHub (a new webhook secret) or changes the connection. Admins only. */
export async function saveSettings(core: Core, p: Principal, raw: z.input<typeof settingsInput>): Promise<GithubSettingsView> {
  requireAdmin(p);
  const input = settingsInput.parse(raw);
  const token = input.token ? await checkToken(core, input.token) : input.token;
  const conn = await connection(core, p.workspaceId);
  const now = core.now();
  const b = core.batch(p);
  if (!conn) {
    const actorId = await ensureActor(core, p.workspaceId);
    b.add(core.k.insertInto('github_connections').values({
      workspace_id: p.workspaceId, actor_id: actorId, webhook_secret: await core.seal(SECRET_PURPOSE, randomToken(24)),
      token: token ? await core.seal(TOKEN_PURPOSE, token) : null, close_on_merge: input.closeOnMerge === false ? 0 : 1,
      created_by_user_id: p.userId!, created_at: now, updated_at: now, last_delivery_at: null, last_event: null,
    }));
    b.event('github_connected', null, {});
  } else {
    const set: Partial<GithubConnectionsTable> = { updated_at: now };
    if (input.closeOnMerge !== undefined) set.close_on_merge = input.closeOnMerge ? 1 : 0;
    if (token !== undefined) set.token = token ? await core.seal(TOKEN_PURPOSE, token) : null;
    b.add(core.k.updateTable('github_connections').set(set).where('workspace_id', '=', p.workspaceId));
    b.event('github_settings_changed', null, {});
  }
  await b.commit();
  return getSettings(core, p);
}

/** Accepts the token as copied ("Bearer …" too), and asks GitHub whether it is real before it is kept. */
async function checkToken(core: Core, raw: string): Promise<string> {
  const token = raw.replace(/^bearer\s+/i, '').trim();
  if (!token || /\s/.test(token)) throw invalid('That doesn’t look like a GitHub token');
  const f = core.ports.fetch ?? fetch;
  let status: number;
  try {
    const res = await f(`${API}/rate_limit`, { headers: apiHeaders(token), signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    await res.body?.cancel();
    status = res.status;
  } catch {
    throw invalid('Could not reach GitHub to check the token. Try again in a minute.');
  }
  if (status === 401) throw invalid('GitHub didn’t accept that token. Check that it was copied whole and hasn’t expired.');
  if (status >= 400) throw invalid(`GitHub answered ${status} when checking the token. Try again in a minute.`);
  return token;
}

/** A new webhook secret. GitHub's webhook needs the new one before its next delivery is accepted. */
export async function rotateSecret(core: Core, p: Principal): Promise<GithubSettingsView> {
  requireAdmin(p);
  if (!(await connection(core, p.workspaceId))) throw notFound('GitHub connection');
  const sealed = await core.seal(SECRET_PURPOSE, randomToken(24));
  await core.batch(p).add(core.k.updateTable('github_connections').set({ webhook_secret: sealed, updated_at: core.now() }).where('workspace_id', '=', p.workspaceId))
    .event('github_settings_changed', null, { secretRotated: true }).commit();
  return getSettings(core, p);
}

/** Stops taking GitHub's deliveries and forgets the secret and token. Links stay on their tasks. */
export async function disconnect(core: Core, p: Principal): Promise<void> {
  requireAdmin(p);
  await core.batch(p).add(core.k.deleteFrom('github_connections').where('workspace_id', '=', p.workspaceId)).event('github_disconnected', null, {}).commit();
}

// ---------------------------------------------------------------- webhooks

const repository = z.object({ full_name: z.string().regex(/^[^/\s]+\/[^/\s]+$/) });
const sender = z.object({ login: z.string() }).nullish();

const pullEvent = z.object({
  action: z.string(),
  pull_request: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    body: z.string().nullish(),
    state: z.string(),
    draft: z.boolean().nullish(),
    merged: z.boolean().nullish(),
    merged_at: z.string().nullish(),
    head: z.object({ ref: z.string() }).nullish(),
  }),
  repository,
  sender,
});

const issueEvent = z.object({
  action: z.string(),
  issue: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    body: z.string().nullish(),
    state: z.string(),
    // The issues API carries pull requests too; their own events come as pull_request.
    pull_request: z.unknown().optional(),
  }),
  repository,
  sender,
});

export interface Delivery { event: string | null; signature: string | null; body: Uint8Array; id?: string | null; ip?: string | null }

/** What GitHub hears back. */
/** What GitHub hears back: never which tasks matched, which would tell a repository's admins what exists here. */
export type DeliveryResult = { ok: true; ignored?: string };

/**
 * One webhook delivery for a workspace: checked against the workspace's secret (X-Hub-Signature-256), then pull
 * request and issue events update their links, link tasks they name, and close tasks whose last pull request merged.
 */
export async function receive(core: Core, workspaceId: string, d: Delivery): Promise<DeliveryResult> {
  const conn = await connection(core, workspaceId);
  if (!conn) throw notFound('GitHub connection');
  const secret = await core.unseal(SECRET_PURPOSE, conn.webhook_secret);
  if (!secret || !d.signature || !timingSafeEqual(d.signature, await signature(secret, d.body))) {
    // Unsigned posts are counted per address, apart from GitHub's own allowance.
    if (d.ip) await core.rateLimit(`github-hook-bad:${d.ip}`, BAD_DELIVERIES, 10 * 60_000, 'Too many unsigned deliveries');
    throw new HelmspaceError('unauthorized', 'The signature does not match this workspace’s webhook secret');
  }
  // Only signed deliveries count, so someone posting junk to the URL cannot use up GitHub's allowance.
  await core.rateLimit(`github-hook:${workspaceId}`, DELIVERIES_PER_MINUTE, 60_000, 'Too many deliveries');
  // A signed delivery is accepted once: replaying an old one could reopen links or close tasks again. GitHub gives
  // every delivery its own id (a redelivery from GitHub's settings reuses it, and is ignored the same way).
  const once = d.id ? `github-delivery:${workspaceId}:${d.id}` : null;
  if (once) {
    try {
      await core.rateLimit(once, 1, DELIVERY_MEMORY, 'Already delivered');
    } catch (e) {
      if (e instanceof HelmspaceError && e.code === 'rate_limited') return { ok: true, ignored: 'duplicate' };
      throw e;
    }
  }
  try {
    return await apply(core, conn, workspaceId, d);
  } catch (e) {
    // It didn't land: let GitHub's redelivery through.
    if (once) await core.clearRateLimit(once);
    throw e;
  }
}

async function apply(core: Core, conn: GithubConnectionsTable, workspaceId: string, d: Delivery): Promise<DeliveryResult> {
  if (!d.event) throw invalid('X-GitHub-Event is missing');
  let payload: unknown;
  try {
    // GitHub's default content type is a form with the JSON in `payload`; application/json is the body itself.
    const text = new TextDecoder().decode(d.body);
    payload = JSON.parse(text.startsWith('payload=') ? new URLSearchParams(text).get('payload') ?? '' : text);
  } catch {
    throw invalid('The payload isn’t JSON. Set the webhook’s content type to application/json.');
  }
  const delivered = () => core.k.updateTable('github_connections').set({ last_delivery_at: core.now(), last_event: d.event }).where('workspace_id', '=', workspaceId);
  if (d.event === 'pull_request' || d.event === 'issues') {
    const item = d.event === 'pull_request' ? pullItem(payload) : issueItem(payload);
    if (item) return applyItem(core, conn, item, delivered());
  }
  await core.db.batch([delivered().compile()]);
  return { ok: true, ignored: d.event };
}

async function signature(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, body as Uint8Array<ArrayBuffer>));
  return `sha256=${Array.from(mac, (x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** A pull request or issue as an event describes it. */
interface EventItem { repo: string; kind: Kind; number: number; title: string; state: GithubState; mentions: (string | null | undefined)[]; by: string | null; deleted: boolean }

function pullItem(payload: unknown): EventItem | null {
  const e = pullEvent.safeParse(payload);
  if (!e.success) return null;
  const pr = e.data.pull_request;
  return {
    repo: e.data.repository.full_name, kind: 'pull', number: pr.number, title: pr.title, state: prState(pr),
    mentions: [pr.title, pr.body, pr.head?.ref], by: e.data.sender?.login ?? null, deleted: false,
  };
}

function issueItem(payload: unknown): EventItem | null {
  const e = issueEvent.safeParse(payload);
  if (!e.success || e.data.issue.pull_request) return null;
  const is = e.data.issue;
  return {
    repo: e.data.repository.full_name, kind: 'issue', number: is.number, title: is.title, state: is.state === 'closed' ? 'closed' : 'open',
    mentions: [is.title, is.body], by: e.data.sender?.login ?? null, deleted: e.data.action === 'deleted' || e.data.action === 'transferred',
  };
}

/** The thread's word for a change of state, or null when it is not news (draft to ready, a new title). */
function transition(from: GithubState, to: GithubState): 'merged' | 'closed' | 'reopened' | null {
  if (from === to) return null;
  if (to === 'merged') return 'merged';
  if (to === 'closed') return 'closed';
  if ((from === 'closed' || from === 'merged') && (to === 'open' || to === 'draft')) return 'reopened';
  return null;
}

const CLOSED: TaskStatus[] = ['done', 'canceled'];

async function applyItem(core: Core, conn: GithubConnectionsTable, it: EventItem, delivered: Compilable): Promise<DeliveryResult> {
  const ws = conn.workspace_id;
  const repoKey = it.repo.toLowerCase();
  const now = core.now();
  const existing = await core.k.selectFrom('github_links').innerJoin('tasks', 'tasks.id', 'github_links.task_id')
    .selectAll('github_links').where('github_links.workspace_id', '=', ws).where('github_links.repo_key', '=', repoKey).where('github_links.number', '=', it.number)
    .where('tasks.deleted_at', 'is', null).execute();
  // Tasks it names by reference that it is not linked to yet. A deleted issue or one moved away names nothing any more.
  const numbers = it.deleted ? [] : refNumbers((await core.settings(ws)).key, ...it.mentions);
  // Anyone who can open a pull request in the repository can write a reference, so it links only tasks the whole
  // workspace can see: a private project's task is linked by its people, with the URL.
  const named = numbers.length
    ? await core.k.selectFrom('tasks').leftJoin('projects', 'projects.id', 'tasks.project_id').select('tasks.id')
      .where('tasks.workspace_id', '=', ws).where('tasks.number', 'in', numbers).where('tasks.deleted_at', 'is', null)
      .where((w) => w.or([w('tasks.project_id', 'is', null), w('projects.private', '=', 0), w('tasks.open_to_workspace', '=', 1)]))
      .execute()
    : [];
  const fresh = named.filter((t) => !existing.some((l) => l.task_id === t.id));
  const b = core.batch({ workspaceId: ws, actorId: conn.actor_id });
  b.add(delivered);
  const base = { kind: it.kind, repo: it.repo, number: it.number, title: it.title, state: it.state, url: itemUrl(it.repo, it.kind, it.number), by: it.by };
  for (const l of existing) {
    if (it.deleted) {
      b.add(core.k.deleteFrom('github_links').where('id', '=', l.id));
      b.event('github', l.task_id, { ...base, action: 'unlinked' });
      continue;
    }
    const news = transition(l.state, it.state);
    const changed = news || l.state !== it.state || l.title !== it.title || l.repo !== it.repo || l.kind !== it.kind;
    b.add(core.k.updateTable('github_links').set({ title: it.title, state: it.state, repo: it.repo, kind: it.kind, synced_at: now }).where('id', '=', l.id));
    if (changed) {
      b.event('github', l.task_id, { ...base, action: news ?? 'synced' });
    }
  }
  for (const t of fresh) {
    b.add(core.k.insertInto('github_links').values({
      id: uuid7(now), workspace_id: ws, task_id: t.id, repo: it.repo, repo_key: repoKey, number: it.number, kind: it.kind, title: it.title,
      state: it.state, linked_by_actor_id: conn.actor_id, created_at: now, synced_at: now,
    }).onConflict((oc) => oc.columns(['task_id', 'repo_key', 'number']).doNothing()));
    b.event('github', t.id, { ...base, action: 'linked' });
  }
  await b.commit();
  if (it.kind === 'pull' && it.state === 'merged' && conn.close_on_merge === 1) {
    await closeMerged(core, conn, [...existing.map((l) => l.task_id), ...fresh.map((t) => t.id)]);
  }
  return { ok: true };
}

/**
 * Marks tasks Done whose pull requests have all merged or closed, as the GitHub actor. A task a person still has to
 * review (an open criterion they own) stays open: the merge is in its thread for them.
 */
async function closeMerged(core: Core, conn: GithubConnectionsTable, taskIds: string[]): Promise<number> {
  if (!taskIds.length) return 0;
  const p: Principal = { workspaceId: conn.workspace_id, actorId: conn.actor_id, kind: 'system', displayName: GITHUB_ACTOR, role: 'admin', scopes: [...SCOPES] };
  let closed = 0;
  for (const taskId of new Set(taskIds)) {
    const ready = await core.k.selectFrom('tasks').select('id').where('id', '=', taskId).where('status', 'not in', CLOSED).where('deleted_at', 'is', null)
      .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM github_links WHERE task_id = ${taskId} AND kind = 'pull' AND state IN ('open', 'draft'))`)
      .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM criteria JOIN actors ON actors.id = criteria.owner_actor_id
                                      WHERE criteria.task_id = ${taskId} AND criteria.met_at IS NULL AND actors.kind = 'user')`)
      .executeTakeFirst();
    if (!ready) continue;
    // Someone changing the task at the same moment wins; the merge is still in its thread.
    try {
      await updateTask(core, p, { taskId, status: 'done' });
      closed++;
    } catch (e) {
      if (!(e instanceof HelmspaceError) || e.code !== 'conflict') throw e;
    }
  }
  return closed;
}
