import { sql, type CompiledQuery } from 'kysely';
import type { Core } from '../core';
import { chunks, unseal } from '../util';
import { SECRET_PURPOSE as EVENT_SECRET } from './events';
import { SECRET_PURPOSE as GITHUB_SECRET, TOKEN_PURPOSE as GITHUB_TOKEN } from './github';
import { TOKEN_PURPOSE as SHARE_TOKEN } from './shares';
import { KEY_PURPOSE as WAKEUP_KEY } from './wakeups';

/**
 * Every stored value sealed with the signing secret: where it is, and what it was sealed for. OAuth's retry
 * responses are left out: they last a minute, and the previous secret still opens them meanwhile.
 */
const SEALED = [
  { table: 'task_shares', id: 'task_id', column: 'token', purpose: SHARE_TOKEN },
  { table: 'github_connections', id: 'workspace_id', column: 'token', purpose: GITHUB_TOKEN },
  { table: 'github_connections', id: 'workspace_id', column: 'webhook_secret', purpose: GITHUB_SECRET },
  { table: 'agent_wakeups', id: 'agent_id', column: 'key', purpose: WAKEUP_KEY },
  { table: 'event_subscriptions', id: 'id', column: 'secret', purpose: EVENT_SECRET },
  { table: 'event_subscriptions', id: 'id', column: 'prev_secret', purpose: EVENT_SECRET },
] as const;

export interface ResealResult {
  /** Values that were sealed with the previous secret and now are with the signing secret. */
  resealed: number;
  /** Values neither secret opens: SIGNING_SECRET_PREVIOUS is likely not the secret they were sealed with. */
  unreadable: number;
}

/**
 * During a rotation (SIGNING_SECRET_PREVIOUS set), seals again with the signing secret whatever is stored sealed with
 * the previous one. It runs with the other jobs, every minute, so values written meanwhile by a Worker still on the
 * old secret are moved too. Without a previous secret it does nothing.
 */
export async function resealStored(core: Core): Promise<ResealResult> {
  const { signingSecret, previousSigningSecret } = core.ports.config;
  const result: ResealResult = { resealed: 0, unreadable: 0 };
  if (!previousSigningSecret || previousSigningSecret === signingSecret) return result;
  for (const { table, id, column, purpose } of SEALED) {
    const { rows } = await sql<{ id: string; value: string }>`
      SELECT ${sql.ref(id)} AS id, ${sql.ref(column)} AS value FROM ${sql.table(table)} WHERE ${sql.ref(column)} IS NOT NULL`.execute(core.k);
    const updates: CompiledQuery[] = [];
    for (const row of rows) {
      if ((await unseal(signingSecret, purpose, row.value)) !== null) continue;
      const plain = await unseal(previousSigningSecret, purpose, row.value);
      if (plain === null) {
        result.unreadable++;
        continue;
      }
      // Only while it is still the value read: one written in between is sealed with the new secret already.
      updates.push(sql`UPDATE ${sql.table(table)} SET ${sql.ref(column)} = ${await core.seal(purpose, plain)}
        WHERE ${sql.ref(id)} = ${row.id} AND ${sql.ref(column)} = ${row.value}`.compile(core.k));
    }
    for (const part of chunks(updates, 50)) await core.db.batch(part);
    result.resealed += updates.length;
  }
  return result;
}
