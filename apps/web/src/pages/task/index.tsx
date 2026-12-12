import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, wsPath, type Project, type TaskDetail } from '../../api';
import { ActivityThread, useWaitingQuestion } from '../../components/Activity';
import type { PageSelection } from '../../components/Attachments';
import { AvatarStack } from '../../components/Avatar';
import { BriefEditor } from '../../components/BriefEditor';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { FileViewerHost } from '../../components/FileViewer';
import { HandIcon, I, Icon } from '../../components/icons';
import { TabTitle } from '../../components/Meta';
import { subtaskOf } from '../../components/NewTask';
import { Shell, useNewTaskHere, useShell } from '../../components/Shell';
import { useTaskCommands, type TaskCommands } from '../../components/TaskCommands';
import { TaskLinkButton } from '../../components/TaskLink';
import { keys, prefetchTask, prefetchTaskOnHover, useProjects, useTask, useWs } from '../../data';
import { useInlineEdit, useQueryView } from '../../hooks';
import { PHONE, useMedia } from '../../lib';
import { taskNav, useHotkeys, type ShortcutName } from '../../shortcuts';
import { toast } from '../../toast';
import { Chip, Crumbs, DocTitle, IconButton, LinkButton, PageError, shortcutHint } from '../../ui';
import { Aside, type TaskPatch } from './Aside';
import { Criteria } from './Criteria';
import { MoreMenu } from './MoreMenu';
import { SubtasksSection, TaskLayout, TaskRefRow, TaskRefs, TaskSkeleton } from './parts';

export function TaskPage() {
  return (
    <Shell active="task" sidebar={false}>
      <TaskView />
    </Shell>
  );
}

/**
 * Back to where you came from (a list, the inbox, a parent task), which focuses this task's row again. Opened cold
 * (a link, a new tab) there is nowhere to go back to: then up a level, to the task's project or to all tasks.
 */
function useBack(taskRef: string, project?: Project) {
  const { ws } = useWs();
  const navigate = useNavigate();
  const up = project ? `/w/${ws}/projects/${project.id}` : `/w/${ws}/tasks`;
  return useCallback(() => {
    taskNav.returnTo = taskRef;
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate(up);
  }, [navigate, taskRef, up]);
}

/**
 * All tasks, the project, then this task. On phones the first crumb is only an arrow, so there it goes back the way
 * you came instead of to all tasks.
 */
function TaskHeader({ taskRef, project, children }: { taskRef: string; project?: Project; children?: ReactNode }) {
  const { ws } = useWs();
  const phone = useMedia(PHONE);
  const back = useBack(taskRef, project);
  const onBack = (e: MouseEvent) => {
    if (!phone || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    back();
  };
  return (
    <header className="topbar td-head">
      <Crumbs className="td-crumbs" items={[
        { label: phone ? 'Back' : 'All tasks', to: `/w/${ws}/tasks`, onClick: onBack, icon: <Icon d={I.back} size={14} sw={1.5} /> },
        ...(project ? [{ label: project.name, to: `/w/${ws}/projects/${project.id}` }] : []),
        { label: taskRef, mono: true },
      ]} />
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
  const view = useQueryView(task, () => false);
  const title = <TabTitle title={task.data ? `${task.data.ref} ${task.data.title}` : ref} />;
  if (view === 'error') {
    const missing = task.error instanceof ApiError && task.error.status === 404;
    return (
      <main className="main">
        {title}
        <TaskHeader taskRef={ref} />
        <PageError title={missing ? `Can't open ${ref}` : 'This task could not be loaded'} text={missing ? undefined : task.error?.message}
          action={<LinkButton to={`/w/${ws}/tasks`}>Back to all tasks</LinkButton>} />
      </main>
    );
  }
  if (!task.data) {
    return (
      <main className="main">
        {title}
        <TaskHeader taskRef={ref} />
        <TaskSkeleton />
      </main>
    );
  }
  // Keyed by task: drafts, uploads, page selections and older activity never carry over to another task.
  return <>{title}<TaskBody key={task.data.id} task={task.data} /></>;
}

/** On a task page the property keys open the sidebar's own menus, so a shortcut and a click end up in the same place. */
function useTaskPageKeys(task: TaskDetail, commands: TaskCommands, project?: Project) {
  const { ws } = useWs();
  const navigate = useNavigate();
  const back = useBack(task.ref, project);
  const qc = useQueryClient();
  const open = (name: ShortcutName) => () => {
    const el = document.querySelector<HTMLElement>(`.td-aside [data-shortcut="${name}"]`);
    if (!el) return false;
    el.click();
  };
  const order = taskNav.ws === ws ? taskNav.order : [];
  const i = order.indexOf(task.ref);
  const prev = i > 0 ? order[i - 1] : undefined;
  const next = i >= 0 ? order[i + 1] : undefined;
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
    escape: back,
  });
}

function TaskBody({ task }: { task: TaskDetail }) {
  const { ws, info } = useWs();
  const navigate = useNavigate();
  const commands = useTaskCommands(task, { onDeleted: () => navigate(`/w/${ws}/tasks`) });
  const project = (useProjects(ws).data ?? []).find((p) => p.id === task.projectId);
  useTaskPageKeys(task, commands, project);
  useNewTaskHere(subtaskOf(task));
  const [selection, setSelection] = useState<PageSelection>(null);
  const iAmAssigned = task.assignees.some((a) => a.id === info.you.actorId);
  const question = useWaitingQuestion(task);
  const qc = useQueryClient();
  const refreshFiles = useCallback(() => void qc.invalidateQueries({ queryKey: keys.task(ws, task.ref) }), [qc, ws, task.ref]);
  // Edits in place show at once and go back if the save fails, so the save has to fail too (commands.save never does).
  const patch: TaskPatch = (body) => api.patch(wsPath(ws, `/tasks/${task.ref}`), body);

  return (
    <main className="main">
      <TaskHeader taskRef={task.ref} project={project}>
        <span className="spacer" />
        {task.archived && <Chip round className="td-state">Archived</Chip>}
        {task.status === 'needs_attention' && (
          <Chip round className="td-state attention"><HandIcon size={13} /><span className="td-state-text">{question ? (question.mine ? 'Waiting for your answer' : 'Waiting for permission') : iAmAssigned ? 'Waiting for your review' : 'Waiting for review'}</span></Chip>
        )}
        {task.status === 'done' && (
          <Chip round className="td-state done"><Icon d={I.check} size={13} sw={1.7} color="var(--done)" /><span className="td-state-text">Done</span></Chip>
        )}
        <TaskLinkButton task={task} />
        <MoreMenu task={task} commands={commands} />
      </TaskHeader>
      {commands.confirmDialog}

      <FileViewerHost files={task.attachments} onStale={refreshFiles}>
        <TaskLayout aside={<Aside task={task} commands={commands} patch={patch} />}>
          <div className="td-intro">
            <TitleEditor title={task.title} onSave={(title) => patch({ title })} />
            <ErrorBoundary><BriefEditor value={task.description} onSave={(description) => patch({ description })} /></ErrorBoundary>
            <Criteria task={task} />
            {task.parentTaskId && <ParentLink id={task.parentTaskId} />}
          </div>
          {task.subtasks.length > 0 && <Subtasks task={task} />}
          <ActivityThread task={task} selection={selection} onSelect={setSelection} />
        </TaskLayout>
      </FileViewerHost>
    </main>
  );
}

/**
 * The title, typed where it shows. What you type stays put while the task refetches; after you leave the field, the
 * saved title shows until the server has it. Enter saves, Escape drops the change.
 */
function TitleEditor({ title, onSave }: { title: string; onSave: (t: string) => Promise<unknown> }) {
  const { fieldProps: { ref, ...field } } = useInlineEdit({ value: title, onSave });
  return (
    <h1 className="td-title-h">
      <DocTitle wrap size="page" textareaRef={ref} {...field} className="td-title" aria-label="Title" spellCheck />
    </h1>
  );
}

const faces = (assignees: TaskDetail['assignees']) => <AvatarStack actors={assignees} max={2} />;

/** The task this one is under. Until it loads, or if it cannot, the intro simply has no parent line. */
function ParentLink({ id }: { id: string }) {
  const { ws } = useWs();
  const q = useTask(ws, id);
  const view = useQueryView(q, () => false);
  const parent = q.data;
  if (view !== 'ready' || !parent) return null;
  return (
    <TaskRefs>
      <TaskRefRow to={`/w/${ws}/t/${parent.ref}`} task={parent} lead="Sub-task of" refSm title="Parent task" faces={faces} />
    </TaskRefs>
  );
}

function Subtasks({ task }: { task: TaskDetail }) {
  const { ws } = useWs();
  const shell = useShell();
  const qc = useQueryClient();
  return (
    <SubtasksSection tasks={task.subtasks} action={
      <IconButton size="sm" icon={I.plus} iconSize={12} sw={1.6} label="Add a sub-task" title={`Add a sub-task · ${shortcutHint('newTask')}`}
        aria-keyshortcuts="C" onClick={() => shell.newTask(subtaskOf(task))} />
    }>
      {task.subtasks.map((s) => <TaskRefRow key={s.id} to={`/w/${ws}/t/${s.ref}`} task={s} faces={faces} {...prefetchTaskOnHover(qc, ws, s.ref)} />)}
    </SubtasksSection>
  );
}
