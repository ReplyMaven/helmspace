import { useRef } from 'react';
import { api, wsPath, type ActorRef, type TaskDetail } from '../../api';
import { GithubIcon, githubStateOf, I, Icon } from '../../components/icons';
import { LabelList, labelColor } from '../../components/Labels';
import { AssigneePicker, LabelsPicker, PriorityPicker, ProjectPicker, StatusPicker } from '../../components/pickers';
import { ProjectMark } from '../../components/ProjectIcon';
import { useProjectMove, type TaskCommands } from '../../components/TaskCommands';
import { useLabels, useProjects, useWs } from '../../data';
import { useFocusAfterRemove, useOptimisticSave, useWsAction } from '../../hooks';
import { APP_NAMES, assigneeUnits, webUrl } from '../../lib';
import { DatePicker, RemoveButton } from '../../ui';
import { AsideSection, AssigneeRow, FileRow, Prop, TaskAside } from './parts';

/** A change to the task that rejects when it fails, so what it showed goes back. */
export type TaskPatch = (body: Record<string, unknown>) => Promise<unknown>;

function assigneeNote(a: ActorRef, task: TaskDetail, me: string): { text: string; tone?: 'attention' | 'done' } | null {
  if (a.id === me && task.status === 'needs_attention') return { text: 'Your turn', tone: 'attention' };
  if (a.kind === 'user' && task.status !== 'needs_attention') {
    const theirs = task.criteria.filter((c) => c.ownerActorId === a.id);
    if (theirs.length && theirs.every((c) => c.met)) return { text: 'Reviewed', tone: 'done' };
  }
  if (a.kind === 'agent' && a.app && APP_NAMES[a.app] && APP_NAMES[a.app] !== a.name) return { text: APP_NAMES[a.app]! };
  return null;
}

/** Sub-tasks follow their parent, so theirs is shown, not picked. */
function ProjectProp({ task }: { task: TaskDetail }) {
  const { ws } = useWs();
  const projects = useProjects(ws).data ?? [];
  const anchor = useRef<HTMLSpanElement>(null);
  const { move, prompt } = useProjectMove(task);
  if (task.parentTaskId) {
    const p = projects.find((x) => x.id === task.projectId);
    return <span className="td-pfixed" title="Sub-tasks follow their parent's project">{p ? <><ProjectMark project={p} size={13} /><span className="ellipsis">{p.name}</span></> : <span className="ctl-ph">No project</span>}</span>;
  }
  return (
    <span ref={anchor} className="td-pmove">
      <ProjectPicker value={task.projectId} onChange={(id) => void move(id)} className="td-pbtn single" shortcut="project" />
      {prompt(anchor)}
    </span>
  );
}

const sameLabels = (a: string[], b: string[]) => [...a].map((l) => l.toLowerCase()).sort().join('\n') === [...b].map((l) => l.toLowerCase()).sort().join('\n');

/**
 * The task's properties. Each change shows at once and goes back if it fails; quick changes in a row build on what was
 * just picked, not on server data that has not caught up yet.
 */
export function Aside({ task, commands, patch }: { task: TaskDetail; commands: TaskCommands; patch: TaskPatch }) {
  const { ws, info, actors } = useWs();
  const me = info.you.actorId;
  const [status, setStatus] = useOptimisticSave(task.status, (status) => patch({ status }));
  const [priority, setPriority] = useOptimisticSave(task.priority, (priority) => patch({ priority }));
  const [due, setDue] = useOptimisticSave(task.dueDate, (dueDate) => patch({ dueDate }));
  const [labels, setLabels] = useOptimisticSave(task.labels.map((l) => l.name), (labels) => patch({ labels }), { same: sameLabels });
  const allLabels = useLabels(ws).data;
  const units = assigneeUnits(task.assignees, actors);
  // Taking someone off: their agents on the task go with them. Once per row (a second click does nothing while it
  // runs); focus moves to the next row's ×.
  const { run } = useWsAction();
  const people = useRef<HTMLElement>(null);
  const focusAfterRemove = useFocusAfterRemove(people, '.td-assignee .x-btn');
  const removeUnit = (key: string, ids: string[], i: number) => {
    focusAfterRemove(i);
    void run(async () => {
      for (const id of ids) await api.post(wsPath(ws, `/tasks/${task.ref}/unassign`), { actorIds: [id] });
    }, { fail: 'Could not change assignees', key });
  };
  return (
    <TaskAside>
      <AsideSection title="Properties">
        <Prop label="Status"><StatusPicker value={status} assignees={task.assignees} onChange={setStatus} className="td-pbtn status" shortcut="status" /></Prop>
        <Prop label="Priority"><PriorityPicker value={priority} onChange={setPriority} className="td-pbtn" shortcut="priority" /></Prop>
        <Prop label="Project"><ProjectProp task={task} /></Prop>
        <Prop label="Due"><DatePicker value={due} label="Due date" placeholder="No due date" onChange={setDue} className="td-pbtn date" shortcut="due" /></Prop>
        <Prop label="Labels">
          <LabelsPicker value={labels} onChange={setLabels} className="td-pbtn labels" shortcut="labels">
            {labels.length
              ? <LabelList wrap labels={labels.map((l) => ({ name: l, color: labelColor(l, task.labels, allLabels) }))} />
              : <span className="td-placeholder">Add labels</span>}
          </LabelsPicker>
        </Prop>
        {task.statusNote && task.status !== 'done' && task.status !== 'canceled' && <Prop label="Progress" top><span className="td-prop-text">{task.statusNote}</span></Prop>}
      </AsideSection>

      <AsideSection title="Assignees" ref={people} action={
        <AssigneePicker value={task.assignees.map((a) => a.id)} onChange={(_, c) => void commands.assign(c)} className="icon-btn sm" projectId={task.projectId} shortcut="assign">
          <Icon d={I.plus} size={12} sw={1.6} />
        </AssigneePicker>
      }>
        {units.length === 0 && <span className="td-empty">Nobody yet</span>}
        {units.map((u, i) => (
          <AssigneeRow key={u.key} unit={u} me={me}
            note={u.person && u.personAssigned ? assigneeNote(u.person, task, me) : null}
            onRemove={() => removeUnit(u.key, [...(u.person && u.personAssigned ? [u.person.id] : []), ...u.agents.map((a) => a.id)], i)} />
        ))}
      </AsideSection>

      {task.github.length > 0 && <GithubLinks task={task} />}

      {task.attachments.length > 0 && (
        <AsideSection title="Files">
          {task.attachments.map((f) => <FileRow key={f.id} file={f} me={me} />)}
        </AsideSection>
      )}
    </TaskAside>
  );
}

/** Pull requests and issues on the task, each opening on GitHub, with its repository and state under its title. */
function GithubLinks({ task }: { task: TaskDetail }) {
  const { ws } = useWs();
  const { run } = useWsAction();
  const list = useRef<HTMLElement>(null);
  const focusAfterRemove = useFocusAfterRemove(list, '.td-gh .x-btn');
  return (
    <AsideSection title="GitHub" ref={list}>
      {task.github.map((l, i) => {
        const state = githubStateOf(l).label;
        const what = l.kind === 'pull' ? 'pull request' : 'issue';
        const remove = () => {
          focusAfterRemove(i);
          // Once per link: a second click while it runs does nothing.
          void run(() => api.del(wsPath(ws, `/tasks/${task.id}/github/${l.id}`)), { ok: `Unlinked ${l.repo}#${l.number}`, fail: 'Could not unlink it', settle: true, key: l.id });
        };
        return (
          <div key={l.id} className="td-gh reveal-host">
            <a className="td-gh-link" href={webUrl(l.url)} target="_blank" rel="noreferrer" title={`${l.repo}#${l.number}${l.title ? ` ${l.title}` : ''}`}>
              <GithubIcon link={l} />
              <span className="td-gh-text">
                <span className="td-gh-title">{l.title ?? `${l.repo}#${l.number}`}</span>
                <span className="td-gh-sub">{l.title ? `${l.repo}#${l.number}` : l.kind === 'pull' ? 'Pull request' : 'Issue'}{state && ` · ${state}`}</span>
              </span>
            </a>
            <RemoveButton reveal label={`Unlink ${what} ${l.repo}#${l.number}`} onClick={remove} />
          </div>
        );
      })}
    </AsideSection>
  );
}
