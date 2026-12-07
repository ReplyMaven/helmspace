import type { z } from 'zod';
import type { Core } from '../core';
import { notFound } from '../errors';
import { requireScope, type Principal } from '../principal';
import { createLabelInput, DEFAULT_LABEL_COLOR, updateLabelInput } from '../schemas';
import { uuid7 } from '../util';

export async function listLabels(core: Core, p: Principal, opts: { includeArchived?: boolean } = {}) {
  requireScope(p, 'tasks:read');
  let q = core.k.selectFrom('labels').select(['id', 'name', 'color', 'archived_at']).where('workspace_id', '=', p.workspaceId);
  if (!opts.includeArchived) q = q.where('archived_at', 'is', null);
  return q.orderBy('name').execute();
}

export async function createLabel(core: Core, p: Principal, raw: z.input<typeof createLabelInput>) {
  requireScope(p, 'tasks:write');
  const input = createLabelInput.parse(raw);
  await core.checkQuota(p);
  const now = core.now();
  const id = uuid7(now);
  const color = input.color ?? DEFAULT_LABEL_COLOR;
  await core.batch(p).add(core.k.insertInto('labels').values({ id, workspace_id: p.workspaceId, name: input.name, color, created_at: now, archived_at: null }))
    .event('label_created', null, { labelId: id, name: input.name }).commit();
  return { id, name: input.name, color };
}

export async function updateLabel(core: Core, p: Principal, labelId: string, raw: z.input<typeof updateLabelInput>) {
  requireScope(p, 'tasks:write');
  const input = updateLabelInput.parse(raw);
  const row = await core.k.selectFrom('labels').select('id').where('id', '=', labelId).where('workspace_id', '=', p.workspaceId).executeTakeFirst();
  if (!row) throw notFound('Label');
  const set: { name?: string; color?: string; archived_at?: number | null } = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.color !== undefined) set.color = input.color;
  if (input.archived !== undefined) set.archived_at = input.archived ? core.now() : null;
  if (Object.keys(set).length === 0) return;
  await core.batch(p).add(core.k.updateTable('labels').set(set).where('id', '=', labelId)).event('label_updated', null, { labelId, ...input }).commit();
}

/** Deletes a label for good: it comes off every task that has it. Archiving keeps it on its tasks instead. */
export async function deleteLabel(core: Core, p: Principal, labelId: string): Promise<void> {
  requireScope(p, 'tasks:write');
  const row = await core.k.selectFrom('labels').select(['id', 'name']).where('id', '=', labelId).where('workspace_id', '=', p.workspaceId).executeTakeFirst();
  if (!row) throw notFound('Label');
  await core.batch(p)
    .add(core.k.deleteFrom('task_labels').where('label_id', '=', labelId))
    .add(core.k.deleteFrom('labels').where('id', '=', labelId))
    .event('label_deleted', null, { labelId, name: row.name }).commit();
}
