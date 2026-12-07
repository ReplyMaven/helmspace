import { sql, type CompiledQuery, type Compilable, type RawBuilder } from 'kysely';
import type { Core } from './core';
import { HelmspaceError } from './errors';
import { uuid7 } from './util';
import { queueStatement } from './services/events';
import { queueRunStatement } from './services/runners';
import { queueWakeStatement } from './services/wakeups';

export type InboxReason = 'assigned' | 'mentioned' | 'needs_attention' | 'review_answered' | 'unassigned' | 'commented' | 'completed';

/**
 * Collects every statement of one command and runs them as a single atomic batch.
 * Reads happen before; nothing reads in the middle. Guards abort the batch when a
 * condition became false between the read and the write.
 */
/** What a clash on a unique index means, by table. The table name stays in `details` for callers, never in the message. */
const ALREADY: Record<string, string> = {
  labels: 'A label with that name already exists.',
  invites: 'That address already has an open invite.',
  access_requests: 'That request was already made.',
  schedule_runs: 'This scheduled task just ran. Try again in a minute.',
  users: 'An account with that email already exists.',
};

export class Batch {
  private readonly statements: CompiledQuery[] = [];
  private events = 0;
  private deliveries = 0;
  private wakes = 0;

  constructor(
    private readonly core: Core,
    readonly workspaceId: string,
    readonly actorId: string,
  ) {}

  add(query: Compilable | CompiledQuery): this {
    this.statements.push('compile' in query ? query.compile() : query);
    return this;
  }

  /** Aborts the whole batch unless `condition` holds when the batch runs. */
  guard(condition: RawBuilder<unknown>): this {
    return this.add(sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT (${condition})`.compile(this.core.k));
  }

  /** Bumps the workspace counter and appends an activity event using the new cursor. */
  event(type: string, taskId: string | null, payload: Record<string, unknown> = {}, actorId = this.actorId): this {
    const ws = this.workspaceId;
    this.add(sql`UPDATE workspace_counters SET next_event_cursor = next_event_cursor + 1 WHERE workspace_id = ${ws}`.compile(this.core.k));
    this.add(
      sql`INSERT INTO activity_events (workspace_id, cursor, id, task_id, actor_id, type, payload, created_at)
          VALUES (${ws}, (SELECT next_event_cursor FROM workspace_counters WHERE workspace_id = ${ws}),
                  ${uuid7()}, ${taskId}, ${actorId}, ${type}, ${JSON.stringify(payload)}, ${this.core.now()})`.compile(this.core.k),
    );
    this.events++;
    return this;
  }

  /** Inbox items pointing at the most recent event in this batch. Never notifies the acting actor. */
  inbox(actorIds: Iterable<string>, taskId: string | null, reason: InboxReason): this {
    if (this.events === 0) throw new Error('inbox() must follow event()');
    const ws = this.workspaceId;
    const now = this.core.now();
    for (const actorId of new Set(actorIds)) {
      if (actorId === this.actorId) continue;
      const id = uuid7();
      this.add(
        sql`INSERT INTO inbox_items (id, workspace_id, actor_id, task_id, event_cursor, reason, created_at)
            VALUES (${id}, ${ws}, ${actorId}, ${taskId},
                    (SELECT next_event_cursor FROM workspace_counters WHERE workspace_id = ${ws}), ${reason}, ${now})`.compile(this.core.k),
      );
      // Agents that subscribed to this kind of event (MCP Events) get a webhook; queued here so it commits with the item.
      const queue = queueStatement(this.core, ws, actorId, taskId, reason, id);
      if (queue) {
        this.add(queue);
        this.deliveries++;
      }
      // Agents with a wake-up link (MCP Events can't reach their app) get called once this commits.
      const wake = queueWakeStatement(this.core, ws, actorId, taskId, reason, now);
      if (wake) {
        this.add(wake);
        this.wakes++;
      }
      // Agents that start on their person's machine: the runner there is holding a request open and picks this up.
      const run = queueRunStatement(this.core, ws, actorId, taskId, reason, now);
      if (run) this.add(run);
    }
    return this;
  }

  /** Stores the result for an idempotency key in the same batch. */
  idempotent(key: string | undefined, result: unknown): this {
    if (!key) return this;
    return this.add(
      this.core.k.insertInto('idempotency_keys').values({
        actor_id: this.actorId,
        key,
        result_json: JSON.stringify(result),
        created_at: this.core.now(),
      }),
    );
  }

  get size(): number {
    return this.statements.length;
  }

  async commit(): Promise<void> {
    if (this.statements.length === 0) return;
    try {
      await this.core.db.batch(this.statements);
    } catch (error) {
      const kind = this.core.db.classifyError(error);
      if (kind.kind === 'guard') throw new HelmspaceError('conflict', 'Something changed while saving. Reload and try again.');
      if (kind.kind === 'unique') throw new HelmspaceError('conflict', ALREADY[kind.table ?? ''] ?? 'That already exists.', { table: kind.table });
      throw error;
    }
    if (this.events > 0) this.core.afterCommit(this.workspaceId);
    if (this.deliveries > 0) this.core.deliverEvents(this.workspaceId);
    if (this.wakes > 0) this.core.wakeAgents(this.workspaceId);
  }
}
