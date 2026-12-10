import type { ComponentProps, ReactNode, Ref } from 'react';
import type { Link } from 'react-router-dom';
import type { ActorRef, Attachment, TaskStatus } from '../../api';
import { fileTitle } from '../../components/Attachments';
import { AssigneeGroup } from '../../components/Avatar';
import { fileIcon, useFileLink, viewKind } from '../../components/FileViewer';
import { Icon } from '../../components/icons';
import { TaskLine } from '../../components/TaskLine';
import { joinNames, ownedPrefix, unitLabel, type AssigneeUnit } from '../../lib';
import { ListRow, RemoveButton, Section, Skel } from '../../ui';

/*
 * The pieces a task page and a shared task's public page both draw. The shared page passes no handlers: what it shows
 * cannot be changed from there.
 */

/** The task in the middle, its properties beside it (under it, once there is no room). */
export function TaskLayout({ main = 'div', busy, aside, children }: { main?: 'main' | 'div'; busy?: boolean; aside: ReactNode; children: ReactNode }) {
  const Main = main;
  return (
    <div className="td-layout" aria-busy={busy || undefined}>
      <Main className="td-main"><div className="td-col">{children}</div></Main>
      {aside}
    </div>
  );
}

/** While it loads, the page already has its final shape, so nothing moves when it arrives. */
export function TaskSkeleton() {
  return (
    <TaskLayout busy aside={<aside className="td-aside" aria-hidden="true" />}>
      <div className="td-intro">
        <span className="sr" role="status">Loading…</span>
        <Skel shape="title" w="55%" h={22} className="td-skel-title" />
        <Skel w="90%" i={1} />
        <Skel w="70%" i={2} />
      </div>
    </TaskLayout>
  );
}

/** The properties panel. Its contents stay in view while the task scrolls. */
export function TaskAside({ children }: { children: ReactNode }) {
  return (
    <aside aria-label="Task properties" className="td-aside">
      <div className="td-aside-inner">{children}</div>
    </aside>
  );
}

/** One group in the panel: its caption, and an action beside it. */
export function AsideSection({ title, action, children, ref }: { title: string; action?: ReactNode; children: ReactNode; ref?: Ref<HTMLElement> }) {
  // The caption's look on an h2: the panel's groups sit beside the task's own sections, not under them.
  const head = <h2 className="caption">{title}</h2>;
  return (
    <section ref={ref} className="td-aside-sec">
      {action ? <div className="td-aside-head">{head}{action}</div> : head}
      {children}
    </section>
  );
}

/** A property row. `top` aligns the label with the first line of a value that wraps (free text). */
export function Prop({ label, children, top }: { label: string; children: ReactNode; top?: boolean }) {
  return (
    <div className={top ? 'td-prop top' : 'td-prop'}>
      <span className="td-prop-label">{label}</span>
      <div className="td-prop-value">{children}</div>
    </div>
  );
}

/** A property shown, not picked: its icon and its words, where the task page has a menu. `wrap` for a run of labels. */
export function PropValue({ children, wrap, title }: { children: ReactNode; wrap?: boolean; title?: string }) {
  return <span className={wrap ? 'td-prop-static wrap' : 'td-prop-static'} title={title}>{children}</span>;
}

/** Someone on the task, with the agents of theirs that are on it too. `onRemove` takes them all off. */
export function AssigneeRow({ unit, me, note, onRemove }: {
  unit: AssigneeUnit; me?: string; note?: { text: string; tone?: 'attention' | 'done' } | null; onRemove?: () => void;
}) {
  const personName = unit.person && unit.personAssigned ? (unit.person.id === me ? 'You' : unit.person.name) : null;
  const agentNames = joinNames(unit.agents.map((a) => a.name));
  const owner = unit.person && !unit.personAssigned ? ownedPrefix(unit.person, unit.agents, me) : null;
  return (
    <div className="td-assignee reveal-host">
      <AssigneeGroup unit={unit} size={22} ring="var(--bg-side)" meId={me} />
      <span className="td-assignee-name">
        {owner && <span className="td-assignee-with">{owner} </span>}
        {personName ?? agentNames}
        {personName && agentNames && <span className="td-assignee-with"> with {agentNames}</span>}
      </span>
      {note && <span className={note.tone ? `td-sub-note ${note.tone}` : 'td-sub-note'}>{note.text}</span>}
      {onRemove && <RemoveButton reveal label={`Remove ${unitLabel(unit, me)}`} onClick={onRemove} />}
    </div>
  );
}

/** A file on the task: a plain click opens it in the viewer, where the page has one. */
export function FileRow({ file, me }: { file: Attachment; me?: string }) {
  const link = useFileLink();
  return (
    <a className="td-file" {...link(file)} title={fileTitle(file)}>
      <Icon d={fileIcon(viewKind(file))} size={14} sw={1.3} color="var(--text-4)" />
      <span className="td-file-name">{file.filename}</span>
      {file.uploadedBy && <span className="td-file-by">{file.uploadedBy.id === me ? 'You' : file.uploadedBy.name}</span>}
    </a>
  );
}

type RefTask = { status: TaskStatus; ref: string; title: string; assignees: ActorRef[] };

/**
 * A task linked from this one (a sub-task, its parent): its line, then who has it. `faces` draws the assignees (a
 * shared page has no workspace to look them up in). `lead` says how it is linked ("Sub-task of").
 */
export function TaskRefRow({ to, task, faces, lead, refSm, ...link }: {
  to: string; task: RefTask; faces: (assignees: ActorRef[]) => ReactNode; lead?: string; refSm?: boolean;
} & Omit<ComponentProps<typeof Link>, 'to' | 'className' | 'children'>) {
  return (
    <ListRow as="link" to={to} density="sm" {...link}>
      {lead && <span className="td-ref-lead">{lead}</span>}
      <TaskLine status={task.status} assignees={task.assignees} taskRef={task.ref} title={task.title} refSm={refSm} />
      {task.assignees.length > 0 && faces(task.assignees)}
    </ListRow>
  );
}

/** Linked tasks as a light list: no rules between them, the text lined up with the page's. */
export function TaskRefs({ children }: { children: ReactNode }) {
  return <div className="td-refs">{children}</div>;
}

/** The sub-tasks, and how many are done. */
export function SubtasksSection({ tasks, action, children }: { tasks: { status: TaskStatus }[]; action?: ReactNode; children: ReactNode }) {
  const done = tasks.filter((s) => s.status === 'done').length;
  return (
    <Section title="Sub-tasks" count={`${done} of ${tasks.length}`} action={action}>
      <TaskRefs>{children}</TaskRefs>
    </Section>
  );
}
