import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError, type Project, type TaskDetail } from '../../api';
import { ActivityThread } from '../../components/Activity';
import type { PageSelection } from '../../components/Attachments';
import { AvatarStack } from '../../components/Avatar';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { FileViewerHost } from '../../components/FileViewer';
import { HandIcon, I, Icon, StatusIcon } from '../../components/icons';
import { Shell, useNewTaskHere, useShell } from '../../components/Shell';
import { subtaskOf } from '../../components/NewTask';
import { keys, prefetchTask, prefetchTaskOnHover, useProjects, useTask, useWs } from '../../data';
import { copyText, useDocTitle, useFitHeight, usePending } from '../../lib';
import { toast } from '../../toast';
import { Aside } from './Aside';
import { BriefEditor } from './BriefEditor';
import { Criteria } from './Criteria';
import { MoreMenu } from './MoreMenu';
import { useTaskCommands, type TaskCommands } from '../../components/TaskCommands';
import { SHORTCUTS, taskNav, useHotkeys, type ShortcutName } from '../../shortcuts';

export function TaskPage() {
  return (
    <Shell active="task" sidebar={false}>
      <TaskView />
    </Shell>
  );
}

function TaskHeader({ taskRef, project, children }: { taskRef: string; project?: Project; children?: ReactNode }) {
  const { ws } = useWs();
  return (
    <header className="topbar td-head">
      <Link to={`/w/${ws}/tasks`} className="btn btn-ghost td-back"><Icon d={I.back} size={14} sw={1.5} /><span className="td-back-label">All tasks</span></Link>
      {project && <><span aria-hidden="true" className="td-sep">/</span><Link to={`/w/${ws}/projects/${project.id}`} className="td-crumb">{project.name}</Link></>}
      <span aria-hidden="true" className="td-sep">/</span>
      <span className="ref">{taskRef}</span>
      {children}
    </header>
  );
}

function TaskView() {
  const { ws } = useWs();
  const { ref = '' } = useParams();
  const task = useTask(ws, ref);
  // The activity is fetched alongside the task, not after it arrives.
  const qc = useQueryClient();
  useEffect(() => prefetchTask(qc, ws, ref), [qc, ws, ref]);
  useDocTitle(task.data ? `${task.data.ref} ${task.data.title}` : ref);
  // While it loads, the page already has its final shape, so nothing moves when it arrives.
  if (task.isPending) {
    return (
      <main className="main">
        <TaskHeader taskRef={ref} />
        <div className="td-layout" aria-busy="true">
          <div className="td-main">
            <div className="td-col">
              <div className="td-intro">
                <span className="sr" role="status">Loading…</span>
                <span className="skel" style={{ height: 22, width: '55%', margin: '5px 0' }} />
                <span className="skel" style={{ width: '90%' }} />
                <span className="skel" style={{ width: '70%' }} />
              </div>
            </div>
          </div>
          <aside className="td-aside" aria-hidden="true" />
        </div>
      </main>
    );
  }
  if (task.error) {
    const missing = task.error instanceof ApiError && task.error.status === 404;
    return (
      <main className="main">
        <TaskHeader taskRef={ref} />
        <div className="td-main">
          <div className="td-col">
            <div className="td-intro">
              <h1 style={{ margin: 0, fontSize: 26, lineHeight: 1.25, fontWeight: 500, letterSpacing: '-0.01em' }}>{missing ? `Can't open ${ref}` : 'This task could not be loaded'}</h1>
              {!missing && <p style={{ margin: 0, color: 'var(--text-2)', fontSize: 14, lineHeight: 1.65 }}>{task.error.message}</p>}
              <Link to={`/w/${ws}/tasks`} className="btn btn-secondary" style={{ alignSelf: 'flex-start' }}>Back to all tasks</Link>
            </div>
          </div>
        </div>
      </main>
    );
  }
  // Keyed by task: drafts, uploads, page selections and older activity never carry over to another task.
  return <TaskBody key={task.data.id} task={task.data} />;
}

/** On a task page the property keys open the sidebar's own menus, so a shortcut and a click end up in the same place. */
function useTaskPageKeys(task: TaskDetail, commands: TaskCommands) {
  const { ws } = useWs();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const open = (name: ShortcutName) => () => {
    const el = document.querySelector<HTMLElement>(`.td-aside [data-shortcut="${name}"]`);
    if (!el) return false;
    el.click();
  };
  const i = taskNav.order.indexOf(task.ref);
  const prev = i > 0 ? taskNav.order[i - 1] : undefined;
  const next = i >= 0 ? taskNav.order[i + 1] : undefined;
  // The neighbours open as fast as this one did.
  useEffect(() => {
    if (prev) prefetchTask(qc, ws, prev);
    if (next) prefetchTask(qc, ws, next);
  }, [qc, ws, prev, next]);
  // Stepping replaces this entry, so Escape and Back still return to the list.
  const step = (to: string | undefined) => () => {
    if (i < 0) return false;
    if (to) navigate(`/w/${ws}/t/${to}`, { replace: true });
  };
  const remove = () => void commands.remove();
  useHotkeys({
    s: open('status'), p: open('priority'), a: open('assign'), l: open('labels'), d: open('due'),
    m: () => (task.parentTaskId ? void toast("Sub-tasks follow their parent's project") : open('project')()),
    i: () => void commands.toggleMe(),
    e: () => void commands.archive(),
    'mod+backspace': remove,
    'mod+delete': remove,
    r: () => {
      const box = document.querySelector<HTMLTextAreaElement>('.td-composer textarea');
      if (!box) return false;
      box.focus({ preventScroll: true });
      box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    j: step(next), k: step(prev),
    escape: () => {
      taskNav.returnTo = task.ref;
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
      if (idx > 0) navigate(-1);
      else navigate(`/w/${ws}/tasks`);
    },
  });
}

function TaskBody({ task }: { task: TaskDetail }) {
  const { ws, info } = useWs();
  const navigate = useNavigate();
  const commands = useTaskCommands(task, { onDeleted: () => navigate(`/w/${ws}/tasks`) });
  useTaskPageKeys(task, commands);
  useNewTaskHere(subtaskOf(task));
  const project = (useProjects(ws).data ?? []).find((p) => p.id === task.projectId);
  const [selection, setSelection] = useState<PageSelection>(null);
  const iAmAssigned = task.assignees.some((a) => a.id === info.you.actorId);
  const qc = useQueryClient();
  const refreshFiles = useCallback(() => void qc.invalidateQueries({ queryKey: keys.task(ws, task.ref) }), [qc, ws, task.ref]);
  const { save } = commands;

  return (
    <main className="main">
      <TaskHeader taskRef={task.ref} project={project}>
        <span className="spacer" />
        {task.archived && <span className="td-state">Archived</span>}
        {task.status === 'needs_attention' && (
          <span className="td-state attention"><HandIcon size={13} /><span className="td-state-text">{iAmAssigned ? 'Waiting for your review' : 'Waiting for review'}</span></span>
        )}
        {task.status === 'done' && (
          <span className="td-state done"><Icon d={I.check} size={13} sw={1.7} color="var(--done)" /><span className="td-state-text">Done</span></span>
        )}
        <button type="button" className="icon-btn" aria-label="Copy link" title="Copy link"
          onClick={() => { void copyText(location.href).then((ok) => toast(ok ? 'Link copied' : 'Could not copy the link')); }}>
          <Icon d={I.link} />
        </button>
        <MoreMenu task={task} commands={commands} />
      </TaskHeader>
      {commands.confirmDialog}

      <FileViewerHost files={task.attachments} onStale={refreshFiles}>
        <div className="td-layout">
          <div className="td-main">
            <div className="td-col">
              <div className="td-intro">
                <TitleEditor title={task.title} onSave={(title) => save({ title })} />
                <ErrorBoundary><BriefEditor task={task} onSave={(description) => save({ description })} /></ErrorBoundary>
                <Criteria task={task} />
                {task.parentTaskId && <ParentLink id={task.parentTaskId} />}
              </div>
              {task.subtasks.length > 0 && <Subtasks task={task} />}
              <ActivityThread task={task} selection={selection} onSelect={setSelection} />
            </div>
          </div>
          <Aside task={task} commands={commands} />
        </div>
      </FileViewerHost>
    </main>
  );
}

/** What you type stays put while the task refetches; after you leave the field, the saved title shows until the server has it. */
function TitleEditor({ title, onSave }: { title: string; onSave: (t: string) => Promise<unknown> }) {
  const [saved, hold] = usePending(title);
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved;
  const el = useRef<HTMLTextAreaElement>(null);
  // Escape blurs before the cleared draft renders, so the blur handler must know to drop it.
  const discard = useRef(false);
  useFitHeight(el, value);
  const commit = () => {
    const v = draft?.trim();
    setDraft(null);
    if (!discard.current && v && v !== saved) hold(v, onSave(v));
    discard.current = false;
  };
  return (
    <h1 style={{ margin: 0, display: 'flex' }}>
      <textarea
        ref={el} className="td-title" aria-label="Title" value={value} rows={1} spellCheck
        onChange={(e) => setDraft(e.target.value.replace(/\n/g, ''))} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === 'Escape') { discard.current = true; e.currentTarget.blur(); }
        }}
      />
    </h1>
  );
}

function ParentLink({ id }: { id: string }) {
  const { ws } = useWs();
  const parent = useTask(ws, id).data;
  if (!parent) return null;
  return (
    <Link to={`/w/${ws}/t/${parent.ref}`} className="td-parent" title="Parent task">
      <span className="td-parent-of">Sub-task of</span>
      <StatusIcon status={parent.status} assignees={parent.assignees} />
      <span className="ref">{parent.ref}</span>
      <span className="ellipsis">{parent.title}</span>
    </Link>
  );
}

function Subtasks({ task }: { task: TaskDetail }) {
  const { ws } = useWs();
  const shell = useShell();
  const qc = useQueryClient();
  const done = task.subtasks.filter((s) => s.status === 'done').length;
  return (
    <section className="td-section" aria-labelledby="subtasks-heading">
      <div className="td-sec-head">
        <h2 id="subtasks-heading">Sub-tasks</h2>
        <span className="td-count">{done} of {task.subtasks.length}</span>
        <button type="button" className="icon-btn td-sec-btn" aria-label="Add a sub-task" aria-keyshortcuts="C"
          title={`Add a sub-task · ${SHORTCUTS.newTask.keys[0]}`} onClick={() => shell.newTask(subtaskOf(task))}>
          <Icon d={I.plus} size={12} sw={1.6} />
        </button>
      </div>
      <div className="td-sub-list">
        {task.subtasks.map((s) => (
          <Link key={s.id} to={`/w/${ws}/t/${s.ref}`} className="td-sub" {...prefetchTaskOnHover(qc, ws, s.ref)}>
            <StatusIcon status={s.status} assignees={s.assignees} />
            <span className="ref td-sub-ref hide-sm">{s.ref}</span>
            <span className="ellipsis grow">{s.title}</span>
            {s.assignees.length > 0 && (
              <span style={{ flex: 'none', display: 'flex' }}><AvatarStack actors={s.assignees} max={2} /></span>
            )}
          </Link>
        ))}
      </div>
    </section>
  );
}
