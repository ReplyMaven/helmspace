import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState, type RefObject } from 'react';
import { api, ApiError, wsPath, type ActorRef, type Label, type TaskDetail, type TaskSummary } from '../api';
import { keys, useLabels, useProjects, useWs } from '../data';
import { useWsAction, type WsActionOptions } from '../hooks';
import { assigneeUnits, isAdmin, joinNames } from '../lib';
import { toast } from '../toast';
import { AssigneeGroup } from './Avatar';
import { Button, Popover, useConfirm } from '../ui';

/** What a change to a task shows before the server has it. */
type Shown = Partial<Pick<TaskSummary, 'title' | 'status' | 'priority' | 'dueDate' | 'labels' | 'assignees' | 'archived'>>;
type TaskList = { tasks: TaskSummary[]; more: boolean };

/**
 * A change to one task: it shows at once in every list the task is in and on its page, and goes back if the save fails.
 * Changes run one after another, so a second change made while one saves waits its turn instead of being dropped. Each
 * refreshes the workspace, which brings the server's own version.
 */
function useTaskChange(task: TaskSummary) {
  const { ws } = useWs();
  const qc = useQueryClient();
  const { run } = useWsAction();
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef(task);
  latest.current = task;

  return useCallback((shown: Shown, work: () => Promise<unknown>, opts: WsActionOptions): Promise<boolean> => {
    const ref = latest.current.ref;
    const show = (p: Shown) => {
      if (!Object.keys(p).length) return;
      const one = <T extends TaskSummary>(t: T): T => (t.ref === ref ? { ...t, ...p } : t);
      qc.setQueriesData<TaskList>({ queryKey: [...keys.ws(ws), 'tasks'] }, (d) => (d && Array.isArray(d.tasks) ? { ...d, tasks: d.tasks.map(one) } : d));
      qc.setQueryData<TaskDetail>(keys.task(ws, ref), (d) => (d ? one(d) : d));
    };
    const before = Object.fromEntries(Object.keys(shown).map((k) => [k, latest.current[k as keyof Shown]])) as Shown;
    show(shown);
    const done = queue.current.then(() => run(work, opts));
    queue.current = done;
    void done.then((ok) => { if (!ok) show(before); });
    return done;
  }, [qc, ws, run]);
}

/**
 * Actions on one task, the same from its page, its ⋯ menu and a shortcut on a list row. Each shows at once, says what it
 * did, or why it could not and puts the task back. `onDeleted` runs once a delete went through (the task page goes back
 * to the list).
 */
export function useTaskCommands(task: TaskSummary, { onDeleted }: { onDeleted?: () => void } = {}) {
  const { ws, info, actors } = useWs();
  const labels = useLabels(ws).data ?? [];
  const [confirm, confirmDialog] = useConfirm();
  const change = useTaskChange(task);
  const path = wsPath(ws, `/tasks/${task.ref}`);
  const me = info.you.actorId;

  /** The labels a list of names shows as: the task's own, then the workspace's, grey for one the save creates. */
  const asLabels = (names: string[]): Label[] => names.map((name) => {
    const n = name.toLowerCase();
    return task.labels.find((l) => l.name.toLowerCase() === n) ?? labels.find((l) => l.name.toLowerCase() === n) ?? { id: `new:${n}`, name, color: 'var(--text-4)' };
  });
  const shownFor = (patch: Record<string, unknown>): Shown => {
    const s: Shown = {};
    for (const k of ['title', 'status', 'priority', 'dueDate'] as const) if (k in patch) Object.assign(s, { [k]: patch[k] });
    if (Array.isArray(patch.labels)) s.labels = asLabels(patch.labels as string[]);
    return s;
  };
  const assignees = (added?: string, removed?: string): ActorRef[] => {
    const rest = task.assignees.filter((a) => a.id !== added && a.id !== removed);
    const who = added ? actors.get(added) : undefined;
    return who ? [...rest, who] : rest;
  };

  return {
    confirmDialog,
    canDelete: isAdmin(info.you.role),
    save: (patch: Record<string, unknown>, done?: string) =>
      change(shownFor(patch), () => api.patch(path, patch), { ok: done, fail: 'Could not save' }),
    assign: (c: { added?: string; removed?: string }) =>
      change({ assignees: assignees(c.added, c.removed) }, () => api.post(`${path}/${c.added ? 'assign' : 'unassign'}`, { actorIds: [c.added ?? c.removed] }),
        { fail: 'Could not change assignees' }),
    toggleMe: () => {
      const on = task.assignees.some((a) => a.id === me);
      return change({ assignees: on ? assignees(undefined, me) : assignees(me) }, () => api.post(`${path}/${on ? 'unassign' : 'assign'}`, { actorIds: [me] }),
        { fail: 'Could not change assignees', ok: on ? `Unassigned you from ${task.ref}` : `Assigned ${task.ref} to you` });
    },
    archive: () => change({ archived: !task.archived }, () => api.post(`${path}/archive`, { archived: !task.archived }), {
      fail: task.archived ? 'Could not restore' : 'Could not archive', ok: task.archived ? `Restored ${task.ref}` : `Archived ${task.ref}`,
    }),
    /** Asks first. */
    remove: async () => {
      if (!isAdmin(info.you.role)) return void toast('Only workspace admins can delete tasks');
      const yes = await confirm({ title: `Delete ${task.ref}?`, action: 'Delete task', body: <>“{task.title}” is removed for everyone, along with its comments and files. This cannot be undone.</> });
      if (!yes) return;
      if (await change({}, () => api.del(path), { ok: `Deleted ${task.ref}`, fail: 'Could not delete' })) onDeleted?.();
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
  const { run, pending } = useWsAction();
  const move = async (projectId: string | null, outsiders?: 'add' | 'unassign') => {
    // A 409 that names who cannot see the project is a question to ask, not a failure to report.
    const clash: { outsiders?: Outsider[] } = {};
    const ok = await run(async () => {
      try {
        await api.patch(wsPath(ws, `/tasks/${task.ref}`), { projectId, ...(outsiders ? { outsiders } : {}) });
      } catch (e) {
        const list = e instanceof ApiError && e.status === 409 ? (e.details as { outsiders?: Outsider[] } | undefined)?.outsiders : undefined;
        if (!list?.length || !projectId) throw e;
        clash.outsiders = list;
      }
    }, { fail: 'Could not move the task' });
    setAsk(ok && clash.outsiders && projectId ? { projectId, outsiders: clash.outsiders } : null);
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
        <Button variant="primary" data-autofocus disabled={pending} onClick={() => void move(ask!.projectId, 'add')}>Add {one} to {target?.name}</Button>
        <Button disabled={pending} onClick={() => void move(ask!.projectId, 'unassign')}>Move and unassign {one}</Button>
        <Button variant="ghost" onClick={() => setAsk(null)}>Keep it where it is</Button>
      </div>
    </Popover>
  );
  return { move, prompt };
}
