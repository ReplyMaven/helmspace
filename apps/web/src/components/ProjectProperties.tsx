import { useLayoutEffect, useRef, useState } from 'react';
import { api, wsPath, type ActorRef, type Project, type ProjectStatus } from '../api';
import { useProject, useWs, useWsMutation } from '../data';
import { BriefEditor } from './BriefEditor';
import { errorMessage, shortDate, usePending } from '../lib';
import { toast } from '../toast';
import { Avatar } from './Avatar';
import { DateRangePicker, type DateRange } from '../ui/controls';
import { I, Icon } from './icons';
import { AssigneePicker, SelectMenu } from './pickers';
import { isLate, PROJECT_STATUS, PROJECT_STATUS_MENU, ProgressRing, ProjectStatusIcon } from './ProjectStatus';

const statusOptions = PROJECT_STATUS_MENU.map((s) => ({ value: s, label: PROJECT_STATUS[s].label, icon: <ProjectStatusIcon status={s} /> }));
const sameRange = (a: DateRange, b: DateRange) => a.start === b.start && a.target === b.target;

/** No lead yet: an empty dashed seat, drawn at the size of the icons beside it. */
function NoLead() {
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flex: 'none' }}>
      <circle cx="8" cy="8" r="6.25" pathLength={40} stroke="var(--line-focus)" strokeWidth="1.5" strokeDasharray="2 2" />
    </svg>
  );
}

/** Under a project's top bar: status, lead and dates to change, and how many of its tasks are done. */
export function ProjectProperties({ project }: { project: Project }) {
  const { ws, actors } = useWs();
  const save = useWsMutation(ws, (patch: Record<string, unknown>) => api.patch(wsPath(ws, `/projects/${project.id}`), patch));
  const run = (patch: Record<string, unknown>) => save.mutateAsync(patch).catch((e) => { toast(errorMessage(e, 'Could not save')); });
  const [status, holdStatus] = usePending<ProjectStatus>(project.status);
  const [leadId, holdLead] = usePending<string | null>(project.lead?.id ?? null);
  const [range, holdRange] = usePending<DateRange>({ start: project.startDate, target: project.targetDate }, sameRange);
  const lead: ActorRef | null = leadId ? (leadId === project.lead?.id ? project.lead : actors.get(leadId) ?? null) : null;
  const late = isLate({ status, targetDate: range.target });
  const progress = project.progress ?? { done: 0, total: 0 };

  return (
    <div className="pp-row" role="group" aria-label="Project properties">
      <SelectMenu value={status} options={statusOptions} label={`Status: ${PROJECT_STATUS[status].label}`} className="pp-btn"
        onChange={(s) => holdStatus(s, run({ status: s }))}>
        <ProjectStatusIcon status={status} /><span>{PROJECT_STATUS[status].label}</span>
      </SelectMenu>
      <AssigneePicker single value={leadId ? [leadId] : []} projectId={project.id} className="pp-btn" align="start"
        label={lead ? `Lead: ${lead.name}` : 'Lead: none'} title="Lead"
        onChange={(ids) => { const next = ids[0] ?? null; holdLead(next, run({ leadId: next })); }}>
        {lead ? <><Avatar actor={lead} size={16} /><span className="ellipsis">{lead.name}</span></> : <><NoLead /><span className="ctl-ph">Lead</span></>}
      </AssigneePicker>
      <DateRangePicker value={range} className={`pp-btn${late ? ' late' : ''}`}
        onChange={(v) => holdRange(v, run({ startDate: v.start, targetDate: v.target }))}>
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

/** Six lines of the brief show until it is opened; typing in it shows all of it. */
const SHOWN = 6 * 23;

/** Under the properties: the project's brief, the goal and context for the people and agents working in it. */
export function ProjectBrief({ project }: { project: Project }) {
  const { ws } = useWs();
  const detail = useProject(ws, project.id);
  const save = useWsMutation(ws, (description: string) => api.patch(wsPath(ws, `/projects/${project.id}`), { description }));
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  const text = detail.data?.description;
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > SHOWN + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  if (text === undefined) return null;
  const clamped = long && !open;
  return (
    <section className="pb-row" aria-label="Brief">
      <div ref={body} className={`pb-body${clamped ? ' clamped' : ''}`}>
        <BriefEditor value={text} placeholder="Add a brief: goals and context for this project"
          onSave={(d) => save.mutateAsync(d).catch((e) => { toast(errorMessage(e, 'Could not save the brief')); })} />
      </div>
      {long && <button type="button" className="pb-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
    </section>
  );
}
