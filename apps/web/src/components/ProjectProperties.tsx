import { api, wsPath, type ActorRef, type Project, type ProjectStatus } from '../api';
import { useWs } from '../data';
import { useOptimisticSave } from '../hooks';
import { shortDate } from '../lib';
import { Avatar, Unassigned } from './Avatar';
import { DateRangePicker, type DateRange } from '../ui';
import { I, Icon } from './icons';
import { AssigneePicker, SelectMenu } from './pickers';
import { isLate, PROJECT_STATUS, PROJECT_STATUS_MENU, ProjectStatusIcon } from './ProjectStatus';

const statusOptions = PROJECT_STATUS_MENU.map((s) => ({ value: s, label: PROJECT_STATUS[s].label, icon: <ProjectStatusIcon status={s} /> }));
const sameRange = (a: DateRange, b: DateRange) => a.start === b.start && a.target === b.target;

/** On a project's overview, under its summary: its status, lead and dates, each a chip that changes it. */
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

  return (
    <div className="pp-chips" role="group" aria-label="Project properties">
      <SelectMenu value={status} options={statusOptions} label={`Status: ${PROJECT_STATUS[status].label}`} className="chip btnlike"
        onChange={setStatus}>
        <ProjectStatusIcon status={status} /><span>{PROJECT_STATUS[status].label}</span>
      </SelectMenu>
      <AssigneePicker single value={leadId ? [leadId] : []} projectId={project.id} className="chip btnlike" align="start"
        label={lead ? `Lead: ${lead.name}` : 'Lead: none'} title="Lead"
        onChange={(ids) => setLead(ids[0] ?? null)}>
        {lead ? <><Avatar actor={lead} size={16} /><span className="chip-val">{lead.name}</span></> : <><Unassigned size={12} quiet /><span className="ctl-ph">Lead</span></>}
      </AssigneePicker>
      <DateRangePicker value={range} className={`chip btnlike${late ? ' late' : ''}`}
        onChange={setRange}>
        <Icon d={I.calendar} size={14} sw={1.3} color={late ? 'currentColor' : 'var(--text-3)'} />
        {range.start && <><span className={late ? undefined : 'pp-muted'}>{shortDate(range.start)}</span><span className="pp-arrow" aria-hidden="true">→</span></>}
        {range.target ? <span>{shortDate(range.target)}</span> : <span className="ctl-ph">{range.start ? 'Target' : 'Dates'}</span>}
      </DateRangePicker>
    </div>
  );
}
