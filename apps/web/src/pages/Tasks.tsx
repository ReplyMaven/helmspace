import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { ActorRef, TaskSummary, WorkspaceInfo } from '../api';
import { Avatar, AvatarStack, Unassigned } from '../components/Avatar';
import { Group, GroupHeadSkel } from '../components/Group';
import { HandIcon, I, Icon, PriorityIcon, StatusIcon } from '../components/icons';
import { LabelDot, LabelList } from '../components/Labels';
import { AssigneeMenu, LabelsMenu, PriorityMenu, ProjectMenu, StatusMenu } from '../components/pickers';
import { useProjectMove, useTaskCommands } from '../components/TaskCommands';
import { TaskLine } from '../components/TaskLine';
import { useMenuSearch, useQueryView, useSessionState } from '../hooks';
import { focusRow, rowsOf, taskNav, useHotkeys, useRowKeys } from '../shortcuts';
import { toast } from '../toast';
import {
  Button, DateMenu, Empty, IconButton, LinkButton, ListRow, LoadError, MenuEmpty, MenuHeading, MenuItem, MenuList, MenuSep, Popover, RemovableChip, SearchField, Skel,
  SkeletonRows, usePopover,
} from '../ui';
import { ProjectIcon, ProjectMark } from '../components/ProjectIcon';
import { ProjectTabs } from '../components/ProjectTabs';
import { HeaderActions, PageHeader, useNewTaskHere, useShell } from '../components/Shell';
import { canOpen, prefetchTaskOnHover, useActiveActors, useLabels, useProjects, useTasks, useWs } from '../data';
import { ago, APP_NAMES, fullTime, isClosed, shortDate, sortTasks, STATUS, STATUS_ORDER, TASK_SORTS, type TaskSort } from '../lib';
import { TabTitle } from '../components/Meta';
import { longDay, todayIso } from '../ui/controls/dates';

type View = 'all' | 'attention' | 'project';
type Patch = Record<string, string>;

export function TasksPage({ view }: { view: View }) {
  const { ws } = useWs();
  const shell = useShell();
  const { projectId } = useParams();
  const [params, setParams] = useSearchParams();
  const projects = useProjects(ws).data ?? [];
  const project = projects.find((p) => p.id === projectId);
  const showDone = params.get('done') !== 'hide';
  const assignee = params.get('assignee') ?? '';
  const label = params.get('label') ?? '';
  const projectFilter = view === 'project' ? '' : params.get('project') ?? '';
  const sort = TASK_SORTS.find((x) => x.id === params.get('sort'))?.id ?? 'urgency';

  const base: Record<string, string> = {};
  if (view === 'project' && projectId) base.project = projectId;
  else if (projectFilter) base.project = projectFilter;
  if (assignee) base.assignee = assignee;
  if (label) base.label = label;
  // Open work in full; finished work only the most recent page, so a long history never crowds out open tasks.
  const tasks = useTasks(ws, { ...base, status: view === 'attention' ? 'needs_attention' : 'open' });
  const withDone = view !== 'attention' && showDone;
  const closed = useTasks(ws, { ...base, status: 'done,canceled' }, { maxPages: 1, enabled: withDone });

  const filtered = !!assignee || !!label || !!projectFilter;
  // Top-level tasks only; sub-tasks show on their parent (unless a filter is looking for them, or one is waiting on a person).
  const rows = [...(tasks.data?.tasks ?? []), ...(withDone ? closed.data?.tasks ?? [] : [])]
    .filter((t) => !t.parentTaskId || !!assignee || !!label || view === 'attention');
  const title = view === 'attention' ? 'Needs attention' : view === 'project' ? project?.name ?? 'Project' : 'All tasks';
  useNewTaskHere(view === 'project' && projectId ? { projectId } : null);
  const setParam = (patch: Patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  const clear = () => setParam({ assignee: '', label: '', project: '' });
  const loading = tasks.isPending || (withDone && closed.isPending);
  // The list is there once the open tasks are (and the finished ones, when shown). A failed refresh keeps it on screen.
  const state = useQueryView({ data: !loading && tasks.data ? rows : undefined, error: tasks.data ? null : tasks.error, isPending: loading });
  // Changing a filter keeps the list on screen, dimmed, instead of flashing the skeleton. The routes share this
  // component, so the list is remembered per view: another view or project starts from the skeleton.
  const viewKey = `${view}:${projectId ?? ''}`;
  const last = useRef<{ key: string; rows: TaskSummary[] } | null>(null);
  if (state === 'ready' || state === 'empty') last.current = { key: viewKey, rows };
  const stale = state === 'loading' && last.current?.key === viewKey && last.current.rows.length > 0 ? last.current.rows : null;
  // A project you are in has two views: its overview, and this list.
  const inProject = view === 'project' && project && canOpen(project) ? project : null;

  return (
    <main className={inProject ? 'main project' : 'main'}>
      <TabTitle title={title} />
      <PageHeader
        title={title}
        icon={view === 'project' && project ? <ProjectMark project={project} size={14} /> : undefined}
        afterTitle={inProject
          ? <IconButton className="hdr-gear" label={`Settings for ${inProject.name}`} icon={I.gear} iconSize={14} sw={1.3} onClick={() => shell.projectSettings(inProject.id)} />
          : undefined}
        tabs={inProject && <ProjectTabs project={inProject} tab="tasks" />}
      >
        {filtered && <FilterChips assignee={assignee} label={label} project={projectFilter} onChange={setParam} onClear={clear} />}
        <SortMenu value={sort} onChange={(v) => setParam({ sort: v === 'urgency' ? '' : v })} />
        <FilterMenu view={view} assignee={assignee} label={label} project={projectFilter} onChange={setParam} />
        {view !== 'attention' && <DisplayMenu showDone={showDone} onChange={(v) => setParam({ done: v ? '' : 'hide' })} />}
        <HeaderActions projectId={view === 'project' ? projectId : undefined} />
      </PageHeader>
      {inProject && <ProjectTabs row project={inProject} tab="tasks" />}
      {filtered && <FilterChips row assignee={assignee} label={label} project={projectFilter} onChange={setParam} onClear={clear} />}
      {stale ? (
        <div aria-busy="true" className="list-stale"><TaskGroups tasks={stale} sort={sort} showDone={withDone} byOwner={view === 'attention'} /></div>
      ) : state === 'loading' ? (
        <ListSkeleton />
      ) : state === 'error' ? (
        <LoadError what="tasks" error={tasks.error!} onRetry={() => void tasks.refetch()} />
      ) : state === 'empty' ? (
        filtered ? (
          <Empty glyph={<Icon d={I.filter} color="var(--text-3)" />} title="No tasks match these filters">
            <Button onClick={clear}>Clear filters</Button>
          </Empty>
        ) : view === 'attention' ? (
          <Empty glyph={<HandIcon size={16} />} title="Nothing needs you right now">
            <LinkButton to={`/w/${ws}/tasks`}>View all tasks</LinkButton>
          </Empty>
        ) : view === 'project' ? (
          <ProjectEmpty showDone={showDone} onShowDone={() => setParam({ done: '' })} />
        ) : !showDone ? (
          <Empty glyph={<StatusIcon status="done" size={16} />} title="No open tasks">
            <Button onClick={() => setParam({ done: '' })}>Show done tasks</Button>
          </Empty>
        ) : (
          <NoTasks />
        )
      ) : (
        <>
          <TaskGroups tasks={rows} sort={sort} showDone={withDone} byOwner={view === 'attention'} />
          {(tasks.data?.more || closed.data?.more) && (
            <p className="list-note">
              {tasks.data?.more ? 'Showing the 900 newest open tasks. Use a filter or search to find the rest.' : 'Showing the 90 most recently finished tasks.'}
            </p>
          )}
        </>
      )}
    </main>
  );
}

type TaskGroup = { key: string; label: string; icon: ReactNode; rows: TaskSummary[] };

/** A task's row in the list (its other rows, in the inbox, carry `data-ref` too but live in their own list). */
const ROW = '.lrow[data-ref]';
const rowOf = (el: Element | null) => (el instanceof HTMLElement ? el.closest<HTMLElement>(ROW) : null);

/**
 * ↑ ↓ (or J K) move through the rows; the focused row takes the task shortcuts. When a change takes the row away
 * (archived, deleted, moved to a folded group), focus goes to the task now in its place, so you can keep going.
 * When a change only moves the row within its group (the sort placing it elsewhere), focus stays on it.
 */
function TaskGroups({ tasks, sort, showDone = true, byOwner = false }: { tasks: TaskSummary[]; sort: TaskSort; showDone?: boolean; byOwner?: boolean }) {
  const { ws, info } = useWs();
  // Kept for the session, so coming back to the list (or changing a filter) keeps the groups as they were.
  const [collapsed, setCollapsed] = useSessionState<Record<string, boolean>>('tasks:folded', { done: true, canceled: true });
  const groups = useMemo((): TaskGroup[] => {
    const all = byOwner ? ownerGroups(tasks, info.you) : STATUS_ORDER.filter((s) => showDone || !isClosed(s))
      .map((s) => ({ key: s, label: STATUS[s].label, icon: <StatusIcon status={s} />, rows: tasks.filter((t) => t.status === s) }));
    return all.filter((g) => g.rows.length > 0).map((g) => ({ ...g, rows: sortTasks(g.rows, sort) }));
  }, [tasks, showDone, byOwner, info.you, sort]);
  const list = useRef<HTMLDivElement>(null);
  const [activeRef, setActiveRef] = useState<string | null>(null);
  const active = tasks.find((t) => t.ref === activeRef);
  // The row that last had focus, its place and the rows on either side of it. Cleared when you click somewhere else.
  const last = useRef<{ ref: string; index: number; el: HTMLElement; above?: HTMLElement; below?: HTMLElement } | null>(null);

  useRowKeys(list, ROW, (rows) => rows.find((r) => r.dataset.ref === last.current?.ref));

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const onIn = (e: FocusEvent) => {
      const row = rowOf(e.target as Element);
      if (!row || !el.contains(row)) return;
      const rows = rowsOf(el, ROW);
      const index = rows.indexOf(row);
      last.current = { ref: row.dataset.ref!, index, el: row, above: rows[index - 1], below: rows[index + 1] };
      setActiveRef(row.dataset.ref!);
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!t.closest?.('[data-popover], [data-modal]') && !(rowOf(t) && el.contains(t))) last.current = null;
    };
    document.addEventListener('focusin', onIn);
    document.addEventListener('mousedown', onDown, true);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('mousedown', onDown, true);
    };
  }, []);

  useEffect(() => {
    taskNav.ws = ws;
    const rows = rowsOf(list.current, ROW);
    taskNav.order = rows.map((r) => r.dataset.ref!);
    const l = last.current;
    if (!l) return;
    const now = document.activeElement;
    const lost = !now || now === document.body;
    if (l.el.isConnected) {
      // Still on the page. The sort may have moved it past a neighbour, which can drop its focus: it keeps it, and the
      // page follows it. Rows added or removed around it move nothing, so the page stays put.
      const index = rows.indexOf(l.el);
      const moved = (!!l.above && rows.indexOf(l.above) > index) || (!!l.below?.isConnected && rows.indexOf(l.below) < index);
      if (lost) l.el.focus({ preventScroll: true });
      if (moved && (lost || now === l.el)) l.el.scrollIntoView({ block: 'nearest' });
      Object.assign(l, { index, above: rows[index - 1], below: rows[index + 1] });
      return;
    }
    // The focused row went away (archived, deleted, moved to another group): focus that task where it is now, or
    // the one that took its place.
    if (lost) focusRow(rows.find((r) => r.dataset.ref === l.ref) ?? rows[Math.min(l.index, rows.length - 1)]);
  });

  return (
    <div className="list" ref={list}>
      {groups.map((g) => {
        const open = !collapsed[g.key];
        return (
          <Group key={g.key} label={g.label} icon={g.icon} count={g.rows.length}
            open={open} onToggle={() => setCollapsed({ ...collapsed, [g.key]: open })}>
            {g.rows.map((t) => <TaskRow key={t.id} task={t} />)}
          </Group>
        );
      })}
      {active && <RowCommands key={active.id} task={active} />}
    </div>
  );
}

/**
 * Needs attention, split by whose hand it is: yours when you or one of your agents is on the task (as the Assigned to me
 * filter counts it), everyone else's otherwise.
 */
function ownerGroups(tasks: TaskSummary[], you: WorkspaceInfo['you']): TaskGroup[] {
  const mine = (t: TaskSummary) => t.assignees.some((a) => a.id === you.actorId || a.ownerId === you.actorId);
  const me: ActorRef = { id: you.actorId, name: you.name, kind: you.kind, avatarUrl: you.avatarUrl };
  return [
    { key: 'yours', label: 'Yours', icon: <Avatar actor={me} size={14} />, rows: tasks.filter(mine) },
    { key: 'others', label: 'Everyone else’s', icon: <Icon d={I.people} size={14} color="var(--text-3)" />, rows: tasks.filter((t) => !mine(t)) },
  ];
}

type RowMenu = 'status' | 'priority' | 'assign' | 'labels' | 'project' | 'due';

/** The task shortcuts on the focused row: menus open at the cell they change, and focus returns to the row. */
function RowCommands({ task }: { task: TaskSummary }) {
  const commands = useTaskCommands(task);
  const { move, prompt } = useProjectMove(task);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  // What the open menu has picked: quick toggles build on these rather than on the row, which waits for the server.
  const [labels, setLabels] = useState<string[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);
  // Looked up when used: a refetch can replace the row's element while a menu is open.
  const at = useMemo(() => {
    const row = { get current() { return document.querySelector<HTMLElement>(`.list .lrow[data-ref="${CSS.escape(task.ref)}"]`); } };
    const cell = (sel: string) => ({ get current() { return row.current?.querySelector<HTMLElement>(sel) ?? row.current; } });
    return { row, status: cell('.tl-status'), priority: cell('.t-prio'), who: cell('.t-who'), title: cell('.tl-title') };
  }, [task.ref]);
  const onRow = (fn: () => void) => () => {
    if (document.activeElement !== at.row.current) return false;
    fn();
  };
  const open = (m: RowMenu) => onRow(() => {
    if (m === 'labels') setLabels(task.labels.map((l) => l.name));
    if (m === 'assign') setAssignees(task.assignees.map((a) => a.id));
    if (m === 'project' && task.parentTaskId) return void toast("Sub-tasks follow their parent's project");
    setMenu(m);
  });
  const remove = onRow(() => void commands.remove());
  useHotkeys({
    s: open('status'), p: open('priority'), a: open('assign'), l: open('labels'), m: open('project'), d: open('due'),
    i: onRow(() => void commands.toggleMe()),
    e: onRow(() => void commands.archive()),
    'mod+backspace': remove,
    'mod+delete': remove,
  });
  const close = () => setMenu(null);
  const place = (m: RowMenu, anchor: RefObject<HTMLElement | null>) => ({ anchor, returnFocus: at.row, open: menu === m, onClose: close });
  return (
    <>
      <StatusMenu {...place('status', at.status)} value={task.status} assignees={task.assignees} onChange={(status) => void commands.save({ status })} />
      <PriorityMenu {...place('priority', at.priority)} value={task.priority} onChange={(priority) => void commands.save({ priority })} />
      <AssigneeMenu {...place('assign', at.who)} align="end" value={assignees} projectId={task.projectId}
        onChange={(ids, c) => { setAssignees(ids); void commands.assign(c); }} />
      <LabelsMenu {...place('labels', at.title)} value={labels} onChange={(next) => { setLabels(next); void commands.save({ labels: next }); }} />
      <ProjectMenu {...place('project', at.title)} value={task.projectId} onChange={(id) => void move(id)} />
      <DateMenu {...place('due', at.title)} align="start" value={task.dueDate} label="Due date" onChange={(dueDate) => void commands.save({ dueDate })} />
      {prompt(at.title, at.row)}
      {commands.confirmDialog}
    </>
  );
}

/** Priority, then the task's line, its labels, its due date while it is open, who has it and when it last changed. */
function TaskRow({ task }: { task: TaskSummary }) {
  const { ws } = useWs();
  const qc = useQueryClient();
  const live = !isClosed(task.status);
  const tone = task.dueDate ? dueTone(task.dueDate) : '';
  return (
    <ListRow as="link" to={`/w/${ws}/t/${task.ref}`} data-ref={task.ref} {...prefetchTaskOnHover(qc, ws, task.ref)}>
      <span className="t-prio"><PriorityIcon priority={task.priority} /></span>
      <TaskLine status={task.status} assignees={task.assignees} taskRef={task.ref} title={task.title}
        note={live ? task.statusNote : null} noteColor={STATUS[task.status].chip} />
      {task.labels.length > 0 && <span className="t-labels hide-sm"><LabelList labels={task.labels} max={3} /></span>}
      {live && task.dueDate && (
        <span className={`t-due${tone ? ` ${tone}` : ''}`} title={`Due ${longDay(task.dueDate)}`}>
          <span className="sr">{tone === 'late' ? 'Late, due ' : 'Due '}</span>{shortDate(task.dueDate)}
        </span>
      )}
      <span className="t-who">{task.assignees.length > 0 ? <AvatarStack actors={task.assignees} /> : <Unassigned />}</span>
      <span className="t-when hide-sm" title={fullTime(task.updatedAt)}>{ago(task.updatedAt)}</span>
    </ListRow>
  );
}

/** Late dates stand out; today's reads a step brighter than the rest. */
function dueTone(iso: string): 'late' | 'today' | '' {
  const today = todayIso();
  return iso < today ? 'late' : iso === today ? 'today' : '';
}

const SKELETON = [62, 48, 70, 40, 56, 66, 44];

/** The list's shape while it loads: a group head, then rows laid out as TaskRow lays them out. */
function ListSkeleton() {
  return (
    <SkeletonRows label="Loading tasks" className="list" widths={SKELETON} head={<GroupHeadSkel />}
      row={(w, i) => {
        return (
          <ListRow>
            <Skel w={14} h={12} i={i} />
            <Skel shape="circle" w={14} i={i} />
            <Skel w={52} i={i} className="hide-sm" />
            <span className="grow"><Skel w={`${w}%`} i={i} /></span>
            <Skel shape="square" w={20} i={i} />
            <Skel w={24} i={i} className="hide-sm" />
          </ListRow>
        );
      }} />
  );
}

function ProjectEmpty({ showDone, onShowDone }: { showDone: boolean; onShowDone: () => void }) {
  const { ws } = useWs();
  const shell = useShell();
  const { projectId } = useParams();
  const project = (useProjects(ws).data ?? []).find((p) => p.id === projectId);
  return (
    <Empty glyph={project ? <ProjectMark project={project} size={16} /> : <ProjectIcon icon={null} color="var(--text-4)" size={16} />}
      title={showDone ? (project ? `No tasks in ${project.name} yet` : 'No tasks in this project yet') : 'No open tasks here'}>
      <Button variant="primary" icon={I.plus} kbd="newTask" onClick={() => shell.newTask(projectId ? { projectId } : {})}>New task</Button>
      {!showDone && <Button onClick={onShowDone}>Show done tasks</Button>}
    </Empty>
  );
}

/** No tasks at all yet (new workspaces start with a few, so this is after those are deleted). */
function NoTasks() {
  const shell = useShell();
  return (
    <Empty glyph={<Icon d={I.list} color="var(--text-3)" />} title="No tasks yet">
      <Button variant="primary" icon={I.plus} kbd="newTask" onClick={() => shell.newTask()}>New task</Button>
    </Empty>
  );
}

function useFilterNames() {
  const { ws, info, actors } = useWs();
  const projects = useProjects(ws).data ?? [];
  const labels = useLabels(ws).data ?? [];
  const me: ActorRef = { id: info.you.actorId, name: info.you.name, kind: info.you.kind, avatarUrl: info.you.avatarUrl };
  return {
    assignee: (v: string) => (v === 'me' ? 'Me' : v === 'none' ? 'No assignee' : v === info.you.actorId ? 'Me' : actors.get(v)?.name ?? 'Someone'),
    assigneeActor: (v: string) => (v === 'me' || v === info.you.actorId ? me : actors.get(v)),
    label: (v: string) => ({ name: v, color: labels.find((l) => l.name === v)?.color }),
    project: (v: string) => projects.find((p) => p.id === v),
  };
}

/**
 * The active filters, in the top bar beside Filter: they take no row of their own, so applying one never moves the list.
 * On a phone, where the bar has no room, `row` draws them in a row under it instead. Each shows its value and what kind it
 * is by its mark (a face, a project, a label's dot); the kind is in the tooltip.
 */
function FilterChips({ row = false, assignee, label, project, onChange, onClear }: {
  row?: boolean; assignee: string; label: string; project: string; onChange: (p: Patch) => void; onClear: () => void;
}) {
  const names = useFilterNames();
  const box = useRef<HTMLDivElement>(null);
  // In the bar, a chip that does not fit wraps out of sight. It leaves the tab order and the accessibility tree with it,
  // so the keyboard never lands on a button nobody can see.
  useLayoutEffect(() => {
    const el = box.current;
    if (row || !el) return;
    const mark = () => {
      const bottom = el.getBoundingClientRect().bottom;
      for (const c of el.children) (c as HTMLElement).inert = c.getBoundingClientRect().top >= bottom;
    };
    const watch = new ResizeObserver(mark);
    watch.observe(el);
    for (const c of el.children) watch.observe(c);
    mark();
    return () => watch.disconnect();
  }, [row, assignee, label, project]);
  const chip = (key: string, k: string, mark: ReactNode, text: string) => (
    <RemovableChip key={key} size="sm" icon={mark && <span className="chip-mark" aria-hidden="true">{mark}</span>}
      removeLabel={`Remove filter ${k} ${text}`} onRemove={() => onChange({ [key]: '' })}
      label={<span title={`${k}: ${text}`}><span className="sr">{k}: </span>{text}</span>} />
  );
  const a = assignee ? names.assigneeActor(assignee) : undefined;
  const p = project ? names.project(project) : undefined;
  const l = label ? names.label(label) : undefined;
  const n = (assignee ? 1 : 0) + (project ? 1 : 0) + (label ? 1 : 0);
  // The dashed seat means No assignee only; someone the app no longer knows still gets a face.
  const face = assignee === 'none'
    ? <Unassigned size={12} quiet />
    : <Avatar actor={a ?? { id: assignee, name: names.assignee(assignee), kind: 'user' }} size={14} />;
  return (
    <div ref={box} className={row ? 'filterrow' : 'hdr-filters hide-sm'} role="group" aria-label="Active filters">
      {assignee && chip('assignee', 'Assignee', face, names.assignee(assignee))}
      {project && chip('project', 'Project', p ? <ProjectMark project={p} size={12} /> : null, p?.name ?? 'Unknown')}
      {l && chip('label', 'Label', <LabelDot color={l.color ?? 'var(--text-4)'} />, l.name)}
      {n > 1 && <Button variant="ghost" size="sm" onClick={onClear}>Clear</Button>}
    </div>
  );
}

type FilterKey = 'assignee' | 'project' | 'label';
/** One choice in the Filter menu. `words` is what search matches, when more than its name. */
type FilterOpt = { key: FilterKey; value: string; text: string; words?: string; icon: ReactNode; on: boolean; sub?: string };
const SECTIONS: [FilterKey, string][] = [['assignee', 'Assignee'], ['project', 'Project'], ['label', 'Label']];

function FilterMenu({ view, assignee, label, project, onChange }: { view: View; assignee: string; label: string; project: string; onChange: (p: Patch) => void }) {
  const { ws, info } = useWs();
  const pop = usePopover();
  const labels = useLabels(ws).data ?? [];
  const projects = (useProjects(ws).data ?? []).filter((p) => !p.archived_at && canOpen(p));
  const active = useActiveActors(ws).data ?? [];
  const agents = active.filter((a) => a.kind === 'agent');
  const people = active.filter((a) => a.kind === 'user' && a.id !== info.you.actorId);
  const n = (assignee ? 1 : 0) + (label ? 1 : 0) + (project ? 1 : 0);
  const me: ActorRef = { id: info.you.actorId, name: info.you.name, kind: info.you.kind, avatarUrl: info.you.avatarUrl };

  const opts: FilterOpt[] = [
    { key: 'assignee', value: 'me', text: 'Assigned to me', icon: <Avatar actor={me} />, on: assignee === 'me' || assignee === info.you.actorId },
    { key: 'assignee', value: 'none', text: 'No assignee', icon: <Unassigned />, on: assignee === 'none' },
    ...people.map((p): FilterOpt => ({ key: 'assignee', value: p.id, text: p.name, icon: <Avatar actor={p} />, on: assignee === p.id })),
    // Your own agents; someone else's agents' tasks show under that person.
    ...agents.filter((a) => a.ownerId === info.you.actorId).map((a): FilterOpt => {
      const app = a.app ? APP_NAMES[a.app] ?? a.app : '';
      return { key: 'assignee', value: a.id, text: a.name, words: `${a.name} ${app}`, icon: <Avatar actor={a} />, on: assignee === a.id, sub: app && a.name !== app ? app : undefined };
    }),
    ...(view === 'project' ? [] : projects.map((p): FilterOpt => ({ key: 'project', value: p.id, text: p.name, icon: <ProjectMark project={p} size={14} />, on: project === p.id }))),
    ...labels.map((l): FilterOpt => ({ key: 'label', value: l.name, text: l.name, icon: <LabelDot color={l.color} />, on: label === l.name })),
  ];
  const { q, setQ, shown } = useMenuSearch(opts, { text: (o) => o.words ?? o.text, open: pop.open });
  const pick = (o: FilterOpt) => { onChange({ [o.key]: o.on ? '' : o.value }); pop.close(); };
  const sections = SECTIONS.map(([key, title]) => ({ key, title, items: shown.filter((o) => o.key === key) })).filter((s) => s.items.length > 0);

  return (
    <>
      <Button ref={pop.anchor} variant="ghost" icon={I.filter} className={n ? 'on' : undefined} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <span className="hdr-label">Filter</span>{n > 0 && <span className="n" aria-label={`${n} active`}>{n}</span>}
      </Button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Filter" width={280} align="end">
        <SearchField value={q} onChange={setQ} label="Filter by" placeholder="Filter by…" autoFocus onEnter={() => { if (shown[0]) pick(shown[0]); }} />
        <MenuList>
          {sections.map((s, i) => (
            <Fragment key={s.key}>
              {i > 0 && <MenuSep />}
              <MenuHeading>{s.title}</MenuHeading>
              {s.items.map((o) => (
                <MenuItem key={`${o.key}:${o.value}`} role="menuitemradio" checked={o.on} icon={o.icon} label={<span className="ellipsis">{o.text}</span>} hint={o.sub}
                  onSelect={() => pick(o)} />
              ))}
            </Fragment>
          ))}
          {sections.length === 0 && <MenuEmpty>Nothing matches “{q.trim()}”.</MenuEmpty>}
          {n > 0 && (
            <>
              <MenuSep />
              <MenuItem icon={I.x} label="Clear filters" onSelect={() => { onChange({ assignee: '', label: '', project: '' }); pop.close(); }} />
            </>
          )}
        </MenuList>
      </Popover>
    </>
  );
}

/** How the tasks inside each group are ordered. A sort other than urgency shows in the button's label. */
function SortMenu({ value, onChange }: { value: TaskSort; onChange: (v: TaskSort) => void }) {
  const pop = usePopover();
  const current = value === 'urgency' ? null : TASK_SORTS.find((s) => s.id === value);
  return (
    <>
      <Button ref={pop.anchor} variant="ghost" icon={I.sort} className={current ? 'hdr-sort on' : 'hdr-sort'} aria-label={current ? `Sort: ${current.label}` : undefined}
        aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <span className="hdr-label">Sort{current && <span className="hdr-sort-val">: {current.label}</span>}</span>
      </Button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} role="presentation" width={260} align="end">
        <MenuList label="Sort by">
          <MenuHeading>Sort by</MenuHeading>
          {TASK_SORTS.map((s) => (
            <MenuItem key={s.id} role="menuitemradio" checked={s.id === value} label={s.label} hint={s.hint} onSelect={() => { onChange(s.id); pop.close(); }} />
          ))}
        </MenuList>
      </Popover>
    </>
  );
}

function DisplayMenu({ showDone, onChange }: { showDone: boolean; onChange: (show: boolean) => void }) {
  const pop = usePopover();
  return (
    <>
      <Button ref={pop.anchor} variant="ghost" icon={I.display} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <span className="hdr-label">Display</span>
      </Button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Display" width={260} align="end">
        <MenuList>
          <MenuHeading>Show</MenuHeading>
          <MenuItem checked={showDone} label="Done and canceled tasks" onSelect={() => onChange(!showDone)} />
        </MenuList>
      </Popover>
    </>
  );
}
