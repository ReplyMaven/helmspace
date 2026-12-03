import { useQueryClient } from '@tanstack/react-query';
import { useState, type RefObject } from 'react';
import { api, ApiError, wsPath, type TaskSummary } from '../api';
import { keys, useProjects, useWs, useWsMutation } from '../data';
import { assigneeUnits, errorMessage, isAdmin, joinNames } from '../lib';
import { toast } from '../toast';
import { AssigneeGroup } from './Avatar';
import { useConfirm } from '../ui/Confirm';
import { Popover } from '../ui/Popover';

/**
 * Actions on one task, the same from its page, its ⋯ menu and a shortcut on a list row. Each says what it did, or
 * why it could not. `onDeleted` runs once a delete went through (the task page goes back to the list).
 */
export function useTaskCommands(task: TaskSummary, { onDeleted }: { onDeleted?: () => void } = {}) {
  const { ws, info } = useWs();
  const qc = useQueryClient();
  const [confirm, confirmDialog] = useConfirm();
  const act = useWsMutation(ws, (fn: () => Promise<unknown>) => fn());
  const path = wsPath(ws, `/tasks/${task.ref}`);
  const me = info.you.actorId;
  const run = (fn: () => Promise<unknown>, failed: string, done?: string) =>
    act.mutateAsync(fn).then(() => { if (done) toast(done); return true; }).catch((e) => { toast(errorMessage(e, failed)); return false; });
  return {
    confirmDialog,
    canDelete: isAdmin(info.you.role),
    save: (patch: Record<string, unknown>, done?: string) => run(() => api.patch(path, patch), 'Could not save', done),
    assign: (c: { added?: string; removed?: string }) =>
      run(() => api.post(`${path}/${c.added ? 'assign' : 'unassign'}`, { actorIds: [c.added ?? c.removed] }), 'Could not change assignees'),
    toggleMe: () => {
      const on = task.assignees.some((a) => a.id === me);
      return run(() => api.post(`${path}/${on ? 'unassign' : 'assign'}`, { actorIds: [me] }), 'Could not change assignees',
        on ? `Unassigned you from ${task.ref}` : `Assigned ${task.ref} to you`);
    },
    archive: () => run(() => api.post(`${path}/archive`, { archived: !task.archived }), task.archived ? 'Could not restore' : 'Could not archive',
      task.archived ? `Restored ${task.ref}` : `Archived ${task.ref}`),
    /** Asks first. */
    remove: async () => {
      if (!isAdmin(info.you.role)) return void toast('Only workspace admins can delete tasks');
      const yes = await confirm({ title: `Delete ${task.ref}?`, action: 'Delete task', body: <>“{task.title}” is removed for everyone, along with its comments and files. This cannot be undone.</> });
      if (!yes) return;
      try {
        await api.del(path);
        void qc.invalidateQueries({ queryKey: keys.ws(ws) });
        toast(`Deleted ${task.ref}`);
        onDeleted?.();
      } catch (e) {
        toast(errorMessage(e, 'Could not delete'));
      }
    },
  };
}
export type TaskCommands = ReturnType<typeof useTaskCommands>;

type Outsider = { actorId: string; name: string; personName: string };

/**
 * Moving a task into a private project where someone on it is not a member asks first: add them to the project,
 * move it without them, or leave it. `prompt` renders that question next to whatever the move was started from.
 */
export function useProjectMove(task: TaskSummary) {
  const { ws, actors } = useWs();
  const projects = useProjects(ws).data ?? [];
  const [ask, setAsk] = useState<{ projectId: string; outsiders: Outsider[] } | null>(null);
  const update = useWsMutation(ws, (patch: Record<string, unknown>) => api.patch(wsPath(ws, `/tasks/${task.ref}`), patch));
  const move = async (projectId: string | null, outsiders?: 'add' | 'unassign') => {
    try {
      await update.mutateAsync({ projectId, ...(outsiders ? { outsiders } : {}) });
      setAsk(null);
    } catch (e) {
      const list = e instanceof ApiError && e.status === 409 ? (e.details as { outsiders?: Outsider[] } | undefined)?.outsiders : undefined;
      if (list?.length && projectId) return setAsk({ projectId, outsiders: list });
      setAsk(null);
      toast(errorMessage(e, 'Could not move the task'));
    }
  };
  const target = projects.find((p) => p.id === ask?.projectId);
  const units = ask ? assigneeUnits(ask.outsiders.flatMap((o) => actors.get(o.actorId) ?? []), actors) : [];
  const names = [...new Set(ask?.outsiders.map((o) => o.personName) ?? [])];
  const one = names.length === 1 ? names[0]!.split(' ')[0] : 'them';
  const prompt = (anchor: RefObject<HTMLElement | null>, returnFocus?: RefObject<HTMLElement | null>) => (
    <Popover anchor={anchor} returnFocus={returnFocus} open={!!ask && !!target} onClose={() => setAsk(null)} label={`${joinNames(names)} can't see ${target?.name ?? ''}`} width={316} role="alertdialog">
      <div className="mv-prompt">
        <div className="mv-head">
          <span className="mv-faces">{units.slice(0, 2).map((u) => <AssigneeGroup key={u.key} unit={u} ring="var(--bg-raised)" />)}</span>
          <span>{joinNames(names)} can't see {target?.name}</span>
        </div>
        <button type="button" className="btn btn-primary" data-autofocus disabled={update.isPending} onClick={() => void move(ask!.projectId, 'add')}>Add {one} to {target?.name}</button>
        <button type="button" className="btn btn-secondary" disabled={update.isPending} onClick={() => void move(ask!.projectId, 'unassign')}>Move and unassign {one}</button>
        <button type="button" className="btn btn-ghost" onClick={() => setAsk(null)}>Keep it where it is</button>
      </div>
    </Popover>
  );
  return { move, prompt };
}
