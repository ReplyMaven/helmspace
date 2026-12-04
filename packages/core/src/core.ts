import { sql, type Kysely } from 'kysely';
import type { DB, Db, TasksTable } from '@helmspace/db';
import { Batch } from './batch';
import { HelmspaceError, notFound } from './errors';
import type { Ports } from './ports';
import type { Principal } from './principal';
import { hmac, parseJson, seal, sha256, timingSafeEqual, unseal } from './util';
import { deliverPending } from './services/events';
import { sendDue as sendDueWakeups } from './services/wakeups';
import { canSee, viewerOf } from './services/access';

export interface WorkspaceSettings {
  /** Prefix for task references, e.g. MKT -> MKT-207. */
  key: string;
  /** Members (not only admins) may connect agents. */
  membersCanConnectAgents: boolean;
  /** People can join without an invite. */
  openSignups: boolean;
  /** People with an email at one of these domains can ask to join; an admin approves each request. */
  accessDomains: string[];
  /** People can share a task (and its sub-tasks) with a public link. Off: no new links, and existing ones stop opening. */
  publicLinks: boolean;
}

export const DEFAULT_SETTINGS: WorkspaceSettings = { key: 'TASK', membersCanConnectAgents: true, openSignups: false, accessDomains: [], publicLinks: true };

export const parseSettings = (raw: string | null | undefined): WorkspaceSettings => ({ ...DEFAULT_SETTINGS, ...parseJson<Partial<WorkspaceSettings>>(raw, {}) });

/** Shared state and helpers for every service. */
export class Core {
  readonly db: Db;
  readonly k: Kysely<DB>;

  constructor(readonly ports: Ports) {
    this.db = ports.db;
    this.k = ports.db.kysely;
  }

  now(): number {
    return this.ports.clock?.now() ?? Date.now();
  }

  /** The signing secret, then (during a rotation) the one it replaces. */
  private get secrets(): string[] {
    const { signingSecret, previousSigningSecret } = this.ports.config;
    return previousSigningSecret && previousSigningSecret !== signingSecret ? [signingSecret, previousSigningSecret] : [signingSecret];
  }

  /** Encrypts a secret to store (a token, a webhook secret) for one purpose, with the signing secret. */
  seal(purpose: string, plaintext: string): Promise<string> {
    return seal(this.ports.config.signingSecret, purpose, plaintext);
  }

  /** Opens what `seal` stored, with the signing secret or, during a rotation, the previous one. Null if neither opens it. */
  async unseal(purpose: string, sealed: string): Promise<string | null> {
    for (const secret of this.secrets) {
      const plain = await unseal(secret, purpose, sealed);
      if (plain !== null) return plain;
    }
    return null;
  }

  /** Signs `data` with the signing secret (base64url HMAC-SHA256). */
  sign(data: string): Promise<string> {
    return hmac(this.ports.config.signingSecret, data);
  }

  /** Whether `signature` signs `data`, with the signing secret or, during a rotation, the previous one. */
  async verify(data: string, signature: string): Promise<boolean> {
    let ok = false;
    for (const secret of this.secrets) ok = timingSafeEqual(await hmac(secret, data), signature) || ok;
    return ok;
  }

  batch(p: Pick<Principal, 'workspaceId' | 'actorId'>): Batch {
    return new Batch(this, p.workspaceId, p.actorId);
  }

  defer(promise: Promise<unknown>): void {
    const safe = promise.catch((e) => console.error('deferred task failed', e));
    if (this.ports.defer) this.ports.defer(safe);
  }

  /** Called after a batch with events commits: nudge connected apps. */
  afterCommit(workspaceId: string): void {
    const realtime = this.ports.realtime;
    if (!realtime) return;
    this.defer(
      (async () => {
        const row = await this.k
          .selectFrom('workspace_counters')
          .select('next_event_cursor')
          .where('workspace_id', '=', workspaceId)
          .executeTakeFirst();
        await realtime.publish(workspaceId, { cursor: row?.next_event_cursor ?? 0 });
      })(),
    );
  }

  /** After a commit that may have queued event webhooks: send them once the response is out (the cron retries). */
  deliverEvents(workspaceId: string): void {
    this.defer(deliverPending(this, workspaceId));
  }

  /** After a commit that marked work for agents with a wake-up link: call those links once the response is out. */
  wakeAgents(workspaceId: string): void {
    this.defer(sendDueWakeups(this, workspaceId));
  }

  async settings(workspaceId: string): Promise<WorkspaceSettings> {
    const ws = await this.k.selectFrom('workspaces').select('settings').where('id', '=', workspaceId).executeTakeFirst();
    if (!ws) throw notFound('Workspace');
    return parseSettings(ws.settings);
  }

  /** The workspace's address in the app (https://…/w/acme): tasks and projects link under it. */
  async appUrl(workspaceId: string): Promise<string> {
    const ws = await this.k.selectFrom('workspaces').select('slug').where('id', '=', workspaceId).executeTakeFirst();
    if (!ws) throw notFound('Workspace');
    return `${this.ports.config.publicUrl}/w/${ws.slug}`;
  }

  /** Loads a task in the principal's workspace that they can see, or throws not_found (also for a private project they are not in). */
  async task(p: Principal, taskId: string): Promise<TasksTable> {
    let q = this.k.selectFrom('tasks').selectAll().where('workspace_id', '=', p.workspaceId).where(canSee(viewerOf(p)));
    q = /^\d+$/.test(taskId) ? q.where('number', '=', Number(taskId)) : /^[A-Za-z]+-\d+$/.test(taskId)
      ? q.where('number', '=', Number(taskId.split('-')[1]))
      : q.where('id', '=', taskId);
    const task = await q.executeTakeFirst();
    if (!task || task.deleted_at) throw notFound('Task');
    return task;
  }

  async assigneeIds(taskId: string): Promise<string[]> {
    const rows = await this.k.selectFrom('task_assignees').select('actor_id').where('task_id', '=', taskId).execute();
    return rows.map((r) => r.actor_id);
  }

  /** Returns the stored result if this actor already used the idempotency key. */
  async replay<T>(p: Principal, key: string | undefined): Promise<T | undefined> {
    if (!key) return undefined;
    const row = await this.k
      .selectFrom('idempotency_keys')
      .select('result_json')
      .where('actor_id', '=', p.actorId)
      .where('key', '=', key)
      .executeTakeFirst();
    return row ? (JSON.parse(row.result_json) as T) : undefined;
  }

  /**
   * Runs a command with idempotency: a retry with the same key returns the original result,
   * including when two retries race (the loser hits the unique key and re-reads).
   */
  async idempotent<T>(p: Principal, key: string | undefined, run: () => Promise<T>): Promise<T> {
    const prior = await this.replay<T>(p, key);
    if (prior !== undefined) return prior;
    try {
      return await run();
    } catch (e) {
      if (key && e instanceof HelmspaceError && e.details?.table === 'idempotency_keys') {
        const again = await this.replay<T>(p, key);
        if (again !== undefined) return again;
      }
      throw e;
    }
  }

  /**
   * Fixed-window limit: at most `max` hits per `windowMs` for `key`. Atomic: the increment and the
   * check run in one batch, so concurrent requests cannot slip past it. A rejected hit is not counted.
   * Keys are hashed with the signing secret, so raw emails and IPs are never stored.
   */
  /** Forgets a rateLimit key, for work that claimed a one-time key (limit 1) and then failed. */
  async clearRateLimit(key: string): Promise<void> {
    const k = await sha256(`rate\n${key}\n${this.ports.config.signingSecret}`);
    await this.db.batch([this.k.deleteFrom('rate_limits').where('key', '=', k).compile()]);
  }

  async rateLimit(key: string, max: number, windowMs: number, message = 'Too many attempts. Try again later.'): Promise<void> {
    const now = this.now();
    const k = await sha256(`rate\n${key}\n${this.ports.config.signingSecret}`);
    const expired = now - windowMs;
    try {
      await this.db.batch([
        sql`INSERT INTO rate_limits (key, window_start, hits) VALUES (${k}, ${now}, 1)
            ON CONFLICT (key) DO UPDATE SET
              hits = CASE WHEN rate_limits.window_start <= ${expired} THEN 1 ELSE rate_limits.hits + 1 END,
              window_start = CASE WHEN rate_limits.window_start <= ${expired} THEN ${now} ELSE rate_limits.window_start END`.compile(this.k),
        sql`INSERT INTO _guard (ok) SELECT 0 WHERE (SELECT hits FROM rate_limits WHERE key = ${k}) > ${max}`.compile(this.k),
      ]);
    } catch (e) {
      if (this.db.classifyError(e).kind === 'guard') throw new HelmspaceError('rate_limited', message);
      throw e;
    }
  }

  /** Per-agent write quota: an atomic counter per minute, so parallel requests cannot slip past it. */
  async checkQuota(p: Principal): Promise<void> {
    if (p.kind !== 'agent') return;
    const limit = this.ports.config.agentWritesPerMinute ?? 120;
    await this.rateLimit(`agent-writes:${p.actorId}`, limit, 60_000, `Write limit of ${limit} per minute reached`);
  }
}
