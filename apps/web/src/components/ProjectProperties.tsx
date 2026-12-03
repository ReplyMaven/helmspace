import { useRef } from 'react';
import { api, wsPath, type ActorRef, type Project, type ProjectStatus } from '../api';
import { useProject, useWs } from '../data';
import { useClamp, useOptimisticSave, useWsAction } from '../hooks';
import { BriefEditor } from './BriefEditor';
import { shortDate } from '../lib';
import { Avatar, Unassigned } from './Avatar';
import { Button, DateRangePicker, type DateRange } from '../ui';
import { I, Icon } from './icons';
import { AssigneePicker, SelectMenu } from './pickers';
import { isLate, PROJECT_STATUS, PROJECT_STATUS_MENU, ProgressRing, ProjectStatusIcon } from './ProjectStatus';

const statusOptions = PROJECT_STATUS_MENU.map((s) => ({ value: s, label: PROJECT_STATUS[s].label, icon: <ProjectStatusIcon status={s} /> }));
const sameRange = (a: DateRange, b: DateRange) => a.start === b.start && a.target === b.target;

/** Under a project's top bar: status, lead and dates to change, and how many of its tasks are done. */
export function ProjectProperties({ project }: { project: Project }) {
  const { ws, actors } = useWs();
  const patch = (body: Record<string, unknown>) => api.patch(wsPath(ws, `/projects/${project.id}`), body);
  // Each shows the change at once and goes back if the save fails.
  const [status, setStatus] = useOptimisticSave<ProjectStatus>(project.status, (s) => patch({ status: s }), { fail: 'Could not save' });
  const [leadId, setLead] = useOptimisticSave<string | null>(project.lead?.id ?? null, (id) => patch({ leadId: id }), { fail: 'Could not save' });
  const [range, setRange] = useOptimisticSave<DateRange>({ start: project.startDate, target: project.targetDate },
    (v) => patch({ startDate: v.start, targetDate: v.target }), { same: sameRange, fail: 'Could not save' });
  const lead: ActorRef | null = leadId ? (leadId === project.lead?.id ? project.lead : actors.get(leadId) ?? null) : null;
  const late = isLate({ status, targetDate: range.target });
  const progress = project.progress ?? { done: 0, total: 0 };

  return (
    <div className="pp-row" role="group" aria-label="Project properties">
      <SelectMenu value={status} options={statusOptions} label={`Status: ${PROJECT_STATUS[status].label}`} className="pp-btn"
        onChange={setStatus}>
        <ProjectStatusIcon status={status} /><span>{PROJECT_STATUS[status].label}</span>
      </SelectMenu>
      <AssigneePicker single value={leadId ? [leadId] : []} projectId={project.id} className="pp-btn" align="start"
        label={lead ? `Lead: ${lead.name}` : 'Lead: none'} title="Lead"
        onChange={(ids) => setLead(ids[0] ?? null)}>
        {lead ? <><Avatar actor={lead} size={16} /><span className="ellipsis">{lead.name}</span></> : <><Unassigned size={12} /><span className="ctl-ph">Lead</span></>}
      </AssigneePicker>
      <DateRangePicker value={range} className={`pp-btn${late ? ' late' : ''}`}
        onChange={setRange}>
        <Icon d={I.calendar} size={14} sw={1.3} color={late ? 'currentColor' : 'var(--text-3)'} />
        {range.start && <><span className={late ? undefined : 'pp-muted'}>{shortDate(range.start)}</span><span className="pp-arrow" aria-hidden="true">→</span></>}
        {range.target ? <span>{shortDate(range.target)}</span> : <span className="ctl-ph">{range.start ? 'Target' : 'Dates'}</span>}
      </DateRangePicker>
      <span className="pp-progress" role="img" aria-label={`${progress.done} of ${progress.total} done`}>
        <ProgressRing progress={progress} />
        <span aria-hidden="true">{progress.done} of {progress.total} done</span>
      </span>
    </div>
  );
}

/** Six lines of the brief (each var(--lh-brief) tall) show until it is opened; typing in it shows all of it. */
const SHOWN = 6 * 23;

/** Under the properties: the project's brief, the goal and context for the people and agents working in it. */
export function ProjectBrief({ project }: { project: Project }) {
  const { ws } = useWs();
  const text = useProject(ws, project.id).data?.description;
  return text === undefined ? null : <Brief project={project} text={text} />;
}

/** The brief once it has loaded, so its length is measured from the start. */
function Brief({ project, text }: { project: Project; text: string }) {
  const { ws } = useWs();
  const { run } = useWsAction();
  const body = useRef<HTMLDivElement>(null);
  const fold = useClamp(body, { maxPx: SHOWN });
  const clamped = fold.overflowing && !fold.open;
  return (
    <section className="pb-row" aria-label="Brief">
      <div ref={body} className={`pb-body${clamped ? ' clamped' : ''}`}>
        <BriefEditor value={text} placeholder="Add a brief: goals and context for this project"
          onSave={(d) => run(() => api.patch(wsPath(ws, `/projects/${project.id}`), { description: d }), { fail: 'Could not save the brief' })} />
      </div>
      {fold.overflowing && <Button variant="ghost" size="sm" className="pb-more" {...fold.toggleProps}>{fold.open ? 'Show less' : 'Show more'}</Button>}
    </section>
  );
}
