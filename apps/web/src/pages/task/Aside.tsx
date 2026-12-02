import { useQueryClient } from '@tanstack/react-query';
import { useRef, type ReactNode } from 'react';
import { api, wsPath, type ActorRef, type GithubLink, type TaskDetail, type TaskStatus } from '../../api';
import { useFileLink, viewKind } from '../../components/FileViewer';
import { AssigneeGroup } from '../../components/Avatar';
import { DatePicker } from '../../components/controls';
import { GithubIcon, githubStateOf, I, Icon, LabelPill } from '../../components/icons';
import { AssigneePicker, LabelsPicker, PriorityPicker, ProjectPicker, StatusPicker } from '../../components/pickers';
import { ProjectMark } from '../../components/ProjectIcon';
import { useProjectMove, type TaskCommands } from '../../components/TaskCommands';
import { keys, useLabels, useProjects, useWs } from '../../data';
import { APP_NAMES, assigneeUnits, errorMessage, fileSize, joinNames, ownerOf, unitLabel, usePending, webUrl } from '../../lib';
import { toast } from '../../toast';

/** A property row. `top` aligns the label with the first line of a value that wraps (free text). */
function Prop({ label, children, top }: { label: string; children: ReactNode; top?: boolean }) {
  return (
    <div className={top ? 'td-prop top' : 'td-prop'}>
      <span className="td-prop-label">{label}</span>
      <div className="td-prop-value">{children}</div>
    </div>
  );
}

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

export function Aside({ task, commands }: { task: TaskDetail; commands: TaskCommands }) {
  const { ws, info, actors } = useWs();
  const me = info.you.actorId;
  const fileLink = useFileLink();
  const { save } = commands;
  const changeAssignees = (_: string[], c: { added?: string; removed?: string }) => commands.assign(c);
  // Quick toggles build on what was just picked, not on server data that has not caught up yet.
  const [labels, hold] = usePending(task.labels.map((l) => l.name), sameLabels);
  const allLabels = useLabels(ws).data ?? [];
  const labelColor = (name: string) => task.labels.find((l) => l.name === name)?.color ?? allLabels.find((l) => l.name.toLowerCase() === name.toLowerCase())?.color ?? 'var(--text-4)';
  const units = assigneeUnits(task.assignees, actors);
  const removeUnit = async (ids: string[]) => {
    for (const id of ids) await changeAssignees([], { removed: id });
  };
  return (
    <aside aria-label="Task properties" className="td-aside">
      <div className="td-aside-inner">
        <section>
          <h2>Properties</h2>
          <Prop label="Status"><StatusPicker value={task.status} assignees={task.assignees} onChange={(s: TaskStatus) => void save({ status: s })} className="td-pbtn status" shortcut="status" /></Prop>
          <Prop label="Priority"><PriorityPicker value={task.priority} onChange={(p) => void save({ priority: p })} className="td-pbtn" shortcut="priority" /></Prop>
          <Prop label="Project"><ProjectProp task={task} /></Prop>
          <Prop label="Due">
            <span className="td-date"><DatePicker value={task.dueDate} label="Due date" placeholder="No due date" onChange={(d) => void save({ dueDate: d })} shortcut="due" /></span>
          </Prop>
          <Prop label="Labels">
            <LabelsPicker value={labels} onChange={(next) => hold(next, save({ labels: next }))} className="td-pbtn labels" shortcut="labels">
              {labels.length
                ? labels.map((l) => <LabelPill key={l} name={l} color={labelColor(l)} />)
                : <span className="td-placeholder">Add labels</span>}
            </LabelsPicker>
          </Prop>
          {task.statusNote && task.status !== 'done' && task.status !== 'canceled' && <Prop label="Progress" top><span className="td-prop-text">{task.statusNote}</span></Prop>}
        </section>

        <section>
          <div className="td-aside-head">
            <h2>Assignees</h2>
            <AssigneePicker value={task.assignees.map((a) => a.id)} onChange={changeAssignees} className="icon-btn td-add-assignee" projectId={task.projectId} shortcut="assign">
              <Icon d={I.plus} size={12} sw={1.6} />
            </AssigneePicker>
          </div>
          {units.length === 0 && <span className="td-empty">Nobody yet</span>}
          {units.map((u) => {
            const note = u.person && u.personAssigned ? assigneeNote(u.person, task, me) : null;
            const ids = [...(u.person && u.personAssigned ? [u.person.id] : []), ...u.agents.map((a) => a.id)];
            const personName = u.person && u.personAssigned ? (u.person.id === me ? 'You' : u.person.name) : null;
            const agentNames = joinNames(u.agents.map((a) => a.name));
            const owner = u.person && !u.personAssigned ? ownerOf(u.person, me) : null;
            return (
              <div key={u.key} className="td-assignee">
                <AssigneeGroup unit={u} size={22} ring="var(--bg-side)" />
                <span className="td-assignee-name">
                  {owner && <span className="td-assignee-with">{owner} </span>}
                  {personName ?? agentNames}
                  {personName && agentNames && <span className="td-assignee-with"> with {agentNames}</span>}
                </span>
                {note && <span className={`td-sub-note${note.tone ? ` ${note.tone}` : ''}`}>{note.text}</span>}
                <button type="button" className="icon-btn td-remove" aria-label={`Remove ${unitLabel(u, me)}`} title="Remove" onClick={() => void removeUnit(ids)}>
                  <Icon d={I.x} size={11} />
                </button>
              </div>
            );
          })}
        </section>

        {task.github.length > 0 && <GithubLinks task={task} />}

        {task.attachments.length > 0 && (
          <section>
            <h2>Files</h2>
            {task.attachments.map((f) => (
              <a key={f.id} className="td-file" {...fileLink(f)} title={`${f.filename}${f.size !== null ? ` · ${fileSize(f.size)}` : ''}`}>
                <Icon d={viewKind(f) === 'image' ? I.image : viewKind(f) === 'html' ? I.code : I.file} size={14} sw={1.3} color="var(--text-4)" />
                <span className="td-file-name">{f.filename}</span>
                {f.uploadedBy && <span className="td-file-by">{f.uploadedBy.id === me ? 'You' : f.uploadedBy.name}</span>}
              </a>
            ))}
          </section>
        )}
      </div>
    </aside>
  );
}

/** Pull requests and issues on the task, each opening on GitHub, with its repository and state under its title. */
function GithubLinks({ task }: { task: TaskDetail }) {
  const { ws } = useWs();
  const qc = useQueryClient();
  const remove = async (l: GithubLink) => {
    try {
      await api.del(wsPath(ws, `/tasks/${task.id}/github/${l.id}`));
      await qc.invalidateQueries({ queryKey: keys.task(ws, task.ref) });
      toast(`Unlinked ${l.repo}#${l.number}`);
    } catch (e) {
      toast(errorMessage(e, 'Could not unlink it'));
    }
  };
  return (
    <section>
      <h2>GitHub</h2>
      {task.github.map((l) => {
        const state = githubStateOf(l).label;
        const what = l.kind === 'pull' ? 'pull request' : 'issue';
        return (
          <div key={l.id} className="td-gh">
            <a className="td-gh-link" href={webUrl(l.url)} target="_blank" rel="noreferrer" title={`${l.repo}#${l.number}${l.title ? ` ${l.title}` : ''}`}>
              <GithubIcon link={l} />
              <span className="td-gh-text">
                <span className="td-gh-title">{l.title ?? `${l.repo}#${l.number}`}</span>
                <span className="td-gh-sub">{l.title ? `${l.repo}#${l.number}` : l.kind === 'pull' ? 'Pull request' : 'Issue'}{state && ` · ${state}`}</span>
              </span>
            </a>
            <button type="button" className="icon-btn td-remove" aria-label={`Unlink ${what} ${l.repo}#${l.number}`} title="Unlink" onClick={() => void remove(l)}>
              <Icon d={I.x} size={11} />
            </button>
          </div>
        );
      })}
    </section>
  );
}
