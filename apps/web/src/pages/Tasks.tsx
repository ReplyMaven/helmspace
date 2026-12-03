import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { ActorRef, TaskSummary, WorkspaceInfo } from '../api';
import { Avatar, AvatarStack } from '../components/Avatar';
import { Empty, LoadError } from '../components/Empty';
import { Group } from '../components/Group';
import { HandIcon, I, Icon, LabelPill, PriorityIcon, StatusIcon } from '../components/icons';
import { AssigneeMenu, LabelsMenu, MenuList, PriorityMenu, ProjectMenu, StatusMenu } from '../components/pickers';
import { DateMenu } from '../components/controls';
import { useProjectMove, useTaskCommands } from '../components/TaskCommands';
import { focusRow, rowsOf, taskNav, useHotkeys, useRowKeys } from '../shortcuts';
import { toast } from '../toast';
import { Popover, usePopover } from '../components/Popover';
import { ProjectAccessButton } from '../components/ProjectAccess';
import { ProjectIcon, ProjectMark } from '../components/ProjectIcon';
import { ProjectBrief, ProjectProperties } from '../components/ProjectProperties';
import { HeaderActions, PageHeader, useNewTaskHere, useShell } from '../components/Shell';
import { SkeletonRows } from '../components/Skeleton';
import { canOpen, prefetchTaskOnHover, useActiveActors, useLabels, useProjects, useTasks, useWs } from '../data';
import { ago, APP_NAMES, fullTime, STATUS, STATUS_ORDER, statusLabel } from '../lib';
import { DocTitle } from '../components/Meta';

type View = 'all' | 'attention' | 'project';
type Patch = Record<string, string>;

export function TasksPage({ view }: { view: View }) {
  const { ws } = useWs();
  const { projectId } = useParams();
  const [params, setParams] = useSearchParams();
  const projects = useProjects(ws).data ?? [];
  const project = projects.find((p) => p.id === projectId);
  const showDone = params.get('done') !== 'hide';
  const assignee = params.get('assignee') ?? '';
  const label = params.get('label') ?? '';
  const projectFilter = view === 'project' ? '' : params.get('project') ?? '';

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
  // Changing a filter keeps the list on screen, dimmed, instead of flashing the skeleton. The routes share this
  // component, so the list is remembered per view: another view or project starts from the skeleton.
  const viewKey = `${view}:${projectId ?? ''}`;
  const last = useRef<{ key: string; rows: TaskSummary[] } | null>(null);
  if (!loading && !tasks.error) last.current = { key: viewKey, rows };
  const stale = loading && !tasks.error && last.current?.key === viewKey && last.current.rows.length > 0 ? last.current.rows : null;

  return (
    <main className="main">
      <DocTitle title={title} />
      <PageHeader
        title={title}
        icon={view === 'project' && project ? <ProjectMark project={project} size={14} /> : undefined}
        afterTitle={view === 'project' && project && canOpen(project) ? <ProjectAccessButton project={project} /> : undefined}
      >
        {filtered && <FilterChips assignee={assignee} label={label} project={projectFilter} onChange={setParam} onClear={clear} />}
        <FilterMenu view={view} assignee={assignee} label={label} project={projectFilter} onChange={setParam} />
        {view !== 'attention' && <DisplayMenu showDone={showDone} onChange={(v) => setParam({ done: v ? '' : 'hide' })} />}
        <HeaderActions projectId={view === 'project' ? projectId : undefined} />
      </PageHeader>
      {view === 'project' && project && canOpen(project) && <><ProjectProperties project={project} /><ProjectBrief key={project.id} project={project} /></>}
      {filtered && <FilterChips row assignee={assignee} label={label} project={projectFilter} onChange={setParam} onClear={clear} />}
      {stale ? (
        <div aria-busy="true" style={{ opacity: 0.55, transition: 'opacity .15s' }}><TaskGroups tasks={stale} showDone={withDone} byOwner={view === 'attention'} /></div>
      ) : loading && !tasks.error ? (
        <ListSkeleton />
      ) : tasks.error ? (
        <LoadError what="tasks" error={tasks.error} onRetry={() => void tasks.refetch()} />
      ) : rows.length === 0 ? (
        filtered ? (
          <Empty glyph={<Icon d={I.filter} color="var(--text-3)" />} title="No tasks match these filters">
            <button type="button" className="btn btn-secondary" onClick={clear}>Clear filters</button>
          </Empty>
        ) : view === 'attention' ? (
          <Empty glyph={<HandIcon size={16} />} title="Nothing needs you right now">
            <Link to={`/w/${ws}/tasks`} className="btn btn-secondary">View all tasks</Link>
          </Empty>
        ) : view === 'project' ? (
          <ProjectEmpty showDone={showDone} onShowDone={() => setParam({ done: '' })} />
        ) : !showDone ? (
          <Empty glyph={<StatusIcon status="done" size={16} />} title="No open tasks">
            <button type="button" className="btn btn-secondary" onClick={() => setParam({ done: '' })}>Show done tasks</button>
          </Empty>
        ) : (
          <NoTasks />
        )
      ) : (
        <>
          <TaskGroups tasks={rows} showDone={withDone} byOwner={view === 'attention'} />
          {(tasks.data?.more || closed.data?.more) && (
            <p className="list-note">
              {tasks.data?.more ? 'Showing the first 900 open tasks. Use a filter or search to find the rest.' : 'Showing the 90 most recently finished tasks.'}
            </p>
          )}
        </>
      )}
    </main>
  );
}

/** Kept for the session, so coming back to the list (or changing a filter) keeps the groups as they were. */
let foldedGroups: Record<string, boolean> = { done: true, canceled: true };

type TaskGroup = { key: string; label: string; icon: ReactNode; rows: TaskSummary[] };

const ROW = '.task-row[data-ref]';
const rowOf = (el: Element | null) => (el instanceof HTMLElement ? el.closest<HTMLElement>(ROW) : null);

/**
 * ↑ ↓ (or J K) move through the rows; the focused row takes the task shortcuts. When a change takes the row away
 * (archived, deleted, moved to a folded group), focus goes to the task now in its place, so you can keep going.
 */
function TaskGroups({ tasks, showDone = true, byOwner = false }: { tasks: TaskSummary[]; showDone?: boolean; byOwner?: boolean }) {
  const { ws, info } = useWs();
  const [collapsed, setFolded] = useState(foldedGroups);
  const setCollapsed = (next: Record<string, boolean>) => { foldedGroups = next; setFolded(next); };
  const groups = useMemo((): TaskGroup[] => {
    const all = byOwner ? ownerGroups(tasks, info.you) : STATUS_ORDER.filter((s) => showDone || (s !== 'done' && s !== 'canceled'))
      .map((s) => ({ key: s, label: STATUS[s].label, icon: <StatusIcon status={s} />, rows: tasks.filter((t) => t.status === s) }));
    return all.filter((g) => g.rows.length > 0);
  }, [tasks, showDone, byOwner, info.you]);
  const list = useRef<HTMLDivElement>(null);
  const [activeRef, setActiveRef] = useState<string | null>(null);
  const active = tasks.find((t) => t.ref === activeRef);
  // The row that last had focus, and its place. Cleared when you click somewhere else.
  const last = useRef<{ ref: string; index: number; el: HTMLElement } | null>(null);

  useRowKeys(list, ROW, (rows) => rows.find((r) => r.dataset.ref === last.current?.ref));

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const onIn = (e: FocusEvent) => {
      const row = rowOf(e.target as Element);
      if (!row || !el.contains(row)) return;
      last.current = { ref: row.dataset.ref!, index: rowsOf(el, ROW).indexOf(row), el: row };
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
    taskNav.order = rowsOf(list.current, ROW).map((r) => r.dataset.ref!);
    // The focused row went away (archived, deleted, moved to another group): focus that task where it is now, or
    // the one that took its place.
    const l = last.current;
    const now = document.activeElement;
    if (!l || l.el.isConnected || (now && now !== document.body)) return;
    const rows = rowsOf(list.current, ROW);
    focusRow(rows.find((r) => r.dataset.ref === l.ref) ?? rows[Math.min(l.index, rows.length - 1)]);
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
      {active && <RowCommands task={active} />}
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
  const [labels, setLabels] = useState<string[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);
  // Looked up when used: a refetch can replace the row's element while a menu is open.
  const at = useMemo(() => {
    const row = { get current() { return document.querySelector<HTMLElement>(`.list .task-row[data-ref="${CSS.escape(task.ref)}"]`); } };
    const cell = (sel: string) => ({ get current() { return row.current?.querySelector<HTMLElement>(sel) ?? row.current; } });
    return { row, status: cell('.t-status'), priority: cell('.t-prio'), who: cell('.t-who'), title: cell('.t-title') };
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

function TaskRow({ task }: { task: TaskSummary }) {
  const { ws } = useWs();
  const qc = useQueryClient();
  return (
    <Link to={`/w/${ws}/t/${task.ref}`} className="task-row" data-ref={task.ref} {...prefetchTaskOnHover(qc, ws, task.ref)}>
      <span className="t-prio"><PriorityIcon priority={task.priority} /></span>
      <span className="ref t-ref hide-sm">{task.ref}</span>
      <span className="t-status"><StatusIcon status={task.status} assignees={task.assignees} /></span>
      <span className="sr">{statusLabel(task.status, task.assignees)}: </span>
      <span className="t-title">{task.title}</span>
      {task.statusNote && task.status !== 'done' && task.status !== 'canceled' && <span className="t-note hide-sm" style={{ color: STATUS[task.status].chip }}>{task.statusNote}</span>}
      {task.labels.length > 0 && (
        <span className="t-labels hide-sm">
          {task.labels.slice(0, 3).map((l) => <LabelPill key={l.id} name={l.name} color={l.color} />)}
          {task.labels.length > 3 && <span className="pill"><span className="cap">+{task.labels.length - 3}</span></span>}
        </span>
      )}
      <span className="t-who">
        {task.assignees.length > 0
          ? <AvatarStack actors={task.assignees} />
          : <span style={{ paddingLeft: 6, display: 'flex' }}><span className="unassigned" /><span className="sr">Unassigned</span></span>}
      </span>
      <span className="t-when hide-sm" title={fullTime(task.updatedAt)}>{ago(task.updatedAt)}</span>
    </Link>
  );
}

function ListSkeleton() {
  return (
    <SkeletonRows label="Loading tasks" className="list" widths={[62, 48, 70, 40, 56, 66, 44]}
      head={(
        <div className="group-head" style={{ cursor: 'default' }}>
          <span className="skel pulse" style={{ width: 12 }} />
          <span className="skel pulse" style={{ width: 14, height: 14, borderRadius: '50%' }} />
          <span className="skel pulse" style={{ width: 72 }} />
        </div>
      )}
      row={(w, delay) => (
        <div className="task-row">
          <span className="skel pulse" style={{ width: 14, height: 12, animationDelay: delay }} />
          <span className="skel pulse hide-sm" style={{ width: 52, animationDelay: delay }} />
          <span className="skel pulse" style={{ width: 14, height: 14, borderRadius: '50%', animationDelay: delay }} />
          <span className="grow"><span className="skel pulse" style={{ width: `${w}%`, animationDelay: delay }} /></span>
          <span className="skel pulse" style={{ width: 20, height: 20, borderRadius: 6, animationDelay: delay }} />
          <span className="skel pulse hide-sm" style={{ width: 24, animationDelay: delay }} />
        </div>
      )} />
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
      <button type="button" className="btn btn-primary" onClick={() => shell.newTask(projectId ? { projectId } : {})}>
        <Icon d={I.plus} size={14} sw={1.6} />New task<kbd aria-hidden="true">C</kbd>
      </button>
      {!showDone && <button type="button" className="btn btn-secondary" onClick={onShowDone}>Show done tasks</button>}
    </Empty>
  );
}

/** No tasks at all yet (new workspaces start with a few, so this is after those are deleted). */
function NoTasks() {
  const shell = useShell();
  return (
    <Empty glyph={<Icon d={I.list} color="var(--text-3)" />} title="No tasks yet">
      <button type="button" className="btn btn-primary" onClick={() => shell.newTask()}><Icon d={I.plus} size={14} sw={1.6} />New task<kbd aria-hidden="true">C</kbd></button>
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
    <span className="fchip" key={key} title={`${k}: ${text}`}>
      {mark}<span className="v"><span className="sr">{k}: </span>{text}</span>
      <button type="button" aria-label={`Remove filter ${k} ${text}`} onClick={() => onChange({ [key]: '' })}><Icon d={I.x} size={10} sw={1.8} /></button>
    </span>
  );
  const a = assignee ? names.assigneeActor(assignee) : undefined;
  const p = project ? names.project(project) : undefined;
  const l = label ? names.label(label) : undefined;
  const n = (assignee ? 1 : 0) + (project ? 1 : 0) + (label ? 1 : 0);
  // The dashed seat means No assignee only; someone the app no longer knows still gets a face.
  const face = assignee === 'none'
    ? <span className="unassigned fchip-none" aria-hidden="true" />
    : <Avatar actor={a ?? { id: assignee, name: names.assignee(assignee), kind: 'user' }} size={14} />;
  return (
    <div ref={box} className={row ? 'filterrow' : 'hdr-filters hide-sm'} role="group" aria-label="Active filters">
      {assignee && chip('assignee', 'Assignee', face, names.assignee(assignee))}
      {project && chip('project', 'Project', p ? <ProjectMark project={p} size={12} /> : null, p?.name ?? 'Unknown')}
      {l && chip('label', 'Label', <span className="fchip-dot" style={{ background: l.color ?? 'var(--text-4)' }} />, l.name)}
      {n > 1 && <button type="button" className="fclear" onClick={onClear}>Clear</button>}
    </div>
  );
}

function FilterMenu({ view, assignee, label, project, onChange }: { view: View; assignee: string; label: string; project: string; onChange: (p: Patch) => void }) {
  const { ws, info } = useWs();
  const pop = usePopover();
  const [q, setQ] = useState('');
  const labels = useLabels(ws).data ?? [];
  const projects = (useProjects(ws).data ?? []).filter((p) => !p.archived_at && canOpen(p));
  const active = useActiveActors(ws).data ?? [];
  const agents = active.filter((a) => a.kind === 'agent');
  const people = active.filter((a) => a.kind === 'user' && a.id !== info.you.actorId);
  const n = (assignee ? 1 : 0) + (label ? 1 : 0) + (project ? 1 : 0);
  const ql = q.trim().toLowerCase();
  const match = (s: string) => !ql || s.toLowerCase().includes(ql);
  const me: ActorRef = { id: info.you.actorId, name: info.you.name, kind: info.you.kind, avatarUrl: info.you.avatarUrl };

  const item = (key: string, value: string, text: string, icon: ReactNode, on: boolean, sub?: string) => (
    <button key={`${key}:${value}`} type="button" role="menuitemradio" aria-checked={on} className="menu-item"
      onClick={() => { onChange({ [key]: on ? '' : value }); pop.close(); }}>
      {icon}
      <span className="ellipsis grow">{text}</span>
      {sub && <span className="hint">{sub}</span>}
      {on && <Icon d={I.check} size={14} sw={1.6} color="var(--text-3)" style={{ marginLeft: sub ? 0 : 'auto' }} />}
    </button>
  );

  const assigneeItems = [
    match('Assigned to me') && item('assignee', 'me', 'Assigned to me', <Avatar actor={me} />, assignee === 'me' || assignee === info.you.actorId),
    match('No assignee') && item('assignee', 'none', 'No assignee', <span className="unassigned" aria-hidden="true" />, assignee === 'none'),
    ...people.filter((p) => match(p.name)).map((p) => item('assignee', p.id, p.name, <Avatar actor={p} />, assignee === p.id)),
    // Your own agents; someone else's agents' tasks show under that person.
    ...agents.filter((a) => a.ownerId === info.you.actorId && match(`${a.name} ${APP_NAMES[a.app ?? ''] ?? a.app ?? ''}`)).map((a) =>
      item('assignee', a.id, a.name, <Avatar actor={a} />, assignee === a.id,
        a.app && a.name !== (APP_NAMES[a.app] ?? '') ? APP_NAMES[a.app] ?? a.app : undefined)),
  ].filter(Boolean);
  const projectItems = view === 'project' ? [] : projects.filter((p) => match(p.name)).map((p) =>
    item('project', p.id, p.name, <ProjectMark project={p} size={14} />, project === p.id));
  const labelItems = labels.filter((l) => match(l.name)).map((l) =>
    item('label', l.name, l.name, <span className="menu-dot" style={{ background: l.color }} />, label === l.name));

  return (
    <>
      <button ref={pop.anchor} type="button" className={`btn btn-ghost${n ? ' on' : ''}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => { setQ(''); pop.toggle(); }}>
        <Icon d={I.filter} size={14} /><span className="hdr-label">Filter</span>{n > 0 && <span className="n" aria-label={`${n} active`}>{n}</span>}
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Filter" width={280} align="end">
        <label className="menu-search">
          <Icon d={I.search} size={14} />
          <span className="sr">Filter by</span>
          <input autoFocus placeholder="Filter by…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <MenuList>
          {assigneeItems.length > 0 && <span className="menu-heading">Assignee</span>}
          {assigneeItems}
          {projectItems.length > 0 && <span className="menu-sep" />}
          {projectItems.length > 0 && <span className="menu-heading">Project</span>}
          {projectItems}
          {labelItems.length > 0 && <span className="menu-sep" />}
          {labelItems.length > 0 && <span className="menu-heading">Label</span>}
          {labelItems}
          {assigneeItems.length + projectItems.length + labelItems.length === 0 && <span className="menu-empty">Nothing matches “{q.trim()}”.</span>}
          {n > 0 && <span className="menu-sep" />}
          {n > 0 && (
            <button type="button" className="menu-item" onClick={() => { onChange({ assignee: '', label: '', project: '' }); pop.close(); }}>
              <Icon d={I.x} size={14} color="var(--text-3)" />
              <span className="grow">Clear filters</span>
            </button>
          )}
        </MenuList>
      </Popover>
    </>
  );
}

function DisplayMenu({ showDone, onChange }: { showDone: boolean; onChange: (show: boolean) => void }) {
  const pop = usePopover();
  return (
    <>
      <button ref={pop.anchor} type="button" className="btn btn-ghost" aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <Icon d={I.display} size={14} /><span className="hdr-label">Display</span>
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Display" width={260} align="end">
        <MenuList>
          <span className="menu-heading">Show</span>
          <button type="button" role="menuitemcheckbox" aria-checked={showDone} className="menu-item" onClick={() => onChange(!showDone)}>
            <span aria-hidden="true" className={`check${showDone ? ' on' : ''}`}>
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5l3 3 6-7" stroke={showDone ? 'var(--bg)' : 'transparent'} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </span>
            <span className="grow">Done and canceled tasks</span>
          </button>
        </MenuList>
      </Popover>
    </>
  );
}
