import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, wsPath, type Schedule } from '../api';
import { AvatarStack } from '../components/Avatar';
import { useConfirm } from '../components/Confirm';
import { DatePicker, Select, Switch, TimePicker } from '../components/controls';
import { Empty, LoadError } from '../components/Empty';
import { Group } from '../components/Group';
import { I, Icon, RunningIcon, StatusIcon } from '../components/icons';
import { AssigneePicker, MenuList, PriorityPicker, ProjectPicker } from '../components/pickers';
import { DialogHead, Modal, Popover, usePopover } from '../components/Popover';
import { RowMenu } from '../components/RowMenu';
import { PageHeader } from '../components/Shell';
import { SkeletonRows } from '../components/Skeleton';
import { refreshActive, useProjects, useSchedules, useWs, useWsMutation } from '../data';
import { assigneeUnits, browserTimezone, describeRule, errorMessage, joinNames, parseRule, unitLabel, wallParts, zonedTime } from '../lib';
import { toast } from '../toast';
import { DocTitle } from '../components/Meta';

const PLAY = 'M5 3.5v9l7-4.5z';

/** "Mon, Mar 2": in the schedule's own time zone when one is given. */
const weekdayDate = (ms: number, timeZone?: string) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone });

export function ScheduledPage() {
  const { ws } = useWs();
  const schedules = useSchedules(ws);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const list = schedules.data ?? [];
  const groups = [
    { label: 'Repeating', rows: list.filter((s) => s.rrule) },
    { label: 'One-time', rows: list.filter((s) => !s.rrule) },
  ].filter((g) => g.rows.length > 0);

  return (
    <main className="main">
      <DocTitle title="Scheduled" />
      <PageHeader title="Scheduled">
        <button type="button" className="btn btn-primary hdr-primary" onClick={() => setEditing('new')}><Icon d={I.plus} size={14} sw={1.6} /><span className="hdr-label">New scheduled task</span></button>
      </PageHeader>
      {schedules.isPending && (
        <SkeletonRows label="Loading scheduled tasks" className="list" widths={[62, 48, 70, 54]}
          row={(w, delay) => (
            <div className="sched-row">
              <span className="skel pulse" style={{ width: 16, height: 16, borderRadius: 4, animationDelay: delay }} />
              <span style={{ flex: '1 1 auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span className="skel pulse" style={{ width: `${w}%`, maxWidth: 360, animationDelay: delay }} />
                <span className="skel pulse" style={{ width: `${w / 2}%`, maxWidth: 200, height: 6, animationDelay: delay }} />
              </span>
              <span className="skel pulse hide-sm" style={{ width: 120, animationDelay: delay }} />
              <span className="skel pulse hide-sm" style={{ width: 80, animationDelay: delay }} />
              <span className="skel pulse" style={{ width: 30, height: 18, borderRadius: 999, margin: '0 7px', animationDelay: delay }} />
            </div>
          )} />
      )}
      {schedules.error && !schedules.data && <LoadError what="scheduled tasks" error={schedules.error} onRetry={() => void schedules.refetch()} />}
      {schedules.data && list.length === 0 && (
        <Empty glyph={<Icon d={I.repeat} color="var(--text-3)" />} title="No scheduled tasks yet">
          <button type="button" className="btn btn-secondary" onClick={() => setEditing('new')}><Icon d={I.plus} size={14} sw={1.6} />New scheduled task</button>
        </Empty>
      )}
      <div style={{ paddingBottom: 32 }}>
        {groups.map((g) => (
          <Group key={g.label} label={g.label} count={g.rows.length}>
            {g.rows.map((s) => <ScheduleRow key={s.id} schedule={s} onEdit={() => setEditing(s)} />)}
          </Group>
        ))}
      </div>
      <ScheduleDialog schedule={editing} onClose={() => setEditing(null)} />
    </main>
  );
}

function ScheduleRow({ schedule: s, onEdit }: { schedule: Schedule; onEdit: () => void }) {
  const { ws, info, actors } = useWs();
  const toggle = useWsMutation(ws, () => api.patch(wsPath(ws, `/schedules/${s.id}`), { paused: !s.paused }));
  const who = (s.template.assigneeIds ?? []).flatMap((id) => actors.get(id) ?? []);
  const whoText = who.length ? joinNames(assigneeUnits(who, actors).map((u) => unitLabel(u, info.you.actorId))) : 'Unassigned';
  const next = s.nextRunAt ? weekdayDate(s.nextRunAt, s.timezone) : null;
  const op = s.paused ? 0.5 : 1;
  return (
    <div className="sched-row">
      <span style={{ opacity: op, display: 'flex' }}><Icon d={s.rrule ? I.repeat : I.calendar} color="var(--text-4)" /></span>
      <button type="button" className="sched-title" onClick={onEdit} style={{ opacity: op }} aria-label={`Edit ${s.title}`}>
        <span className="ellipsis">{s.title}</span>
        <span className="muted small">{s.rrule ? describeRule(s.rrule) : s.runOnceAt ? onceText(s.runOnceAt, s.timezone) : 'Once'}{s.timezone !== browserTimezone() ? ` · ${zoneName(s.timezone)}` : ''}</span>
        <span className="sched-sm ellipsis">
          {[whoText, s.paused ? 'Paused' : next && s.rrule ? `next ${next}` : null].filter(Boolean).join(' · ')}
        </span>
      </button>
      <span className="hide-sm" style={{ flex: 'none', width: 190, display: 'flex', alignItems: 'center', gap: 8, opacity: op }}>
        {who.length > 0 ? <AvatarStack actors={who} /> : <span className="unassigned" aria-hidden="true" />}
        <span className="ellipsis" style={{ color: 'var(--text-3)', fontSize: 12 }}>{whoText}</span>
      </span>
      <span className="hide-sm" style={{ flex: 'none', width: 110, fontSize: 12, color: s.paused || !next ? 'var(--text-4)' : 'var(--text-2)' }}>
        {s.paused ? 'Paused' : next ?? 'Finished'}
      </span>
      <LastRun schedule={s} />
      <Switch label={`${s.paused ? 'Resume' : 'Pause'} ${s.title}`} on={!s.paused}
        onChange={() => toggle.mutateAsync(undefined).catch((e) => toast(errorMessage(e, 'Could not change it')))} />
    </div>
  );
}

type Repeat = 'daily' | 'weekdays' | 'weekly' | 'biweekly' | 'monthly' | 'once' | 'custom';
const DAYS = [['MO', 'Mon'], ['TU', 'Tue'], ['WE', 'Wed'], ['TH', 'Thu'], ['FR', 'Fri'], ['SA', 'Sat'], ['SU', 'Sun']] as const;
const REPEAT_OPTIONS: { value: Repeat; label: string }[] = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Every weekday' },
  { value: 'weekly', label: 'Every week' },
  { value: 'biweekly', label: 'Every other week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'once', label: 'Once' },
  { value: 'custom', label: 'Custom rule (RRULE)' },
];
const nth = (n: number) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] ?? ['th', 'st', 'nd', 'rd'][n % 100] ?? 'th'}`;
const MONTH_DAYS = [...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: nth(i + 1) })), { value: '-1', label: 'Last day' }];

function simpleForm(s: Schedule | null) {
  const base = { repeat: 'weekly' as Repeat, days: ['MO'] as string[], monthDay: 1, time: '09:00', date: '', custom: '' };
  if (!s) return base;
  if (!s.rrule) {
    const { date, time } = wallParts(s.runOnceAt ?? Date.now(), s.timezone);
    return { ...base, repeat: 'once' as Repeat, date, time };
  }
  const o = parseRule(s.rrule);
  const time = o.BYHOUR !== undefined ? `${o.BYHOUR.padStart(2, '0')}:${(o.BYMINUTE ?? '0').padStart(2, '0')}` : '09:00';
  const days = (o.BYDAY ?? '').split(',').filter(Boolean);
  if (o.FREQ === 'DAILY') return { ...base, repeat: 'daily' as Repeat, time };
  if (o.FREQ === 'WEEKLY' && days.length === 5 && !days.includes('SA') && !days.includes('SU')) return { ...base, repeat: 'weekdays' as Repeat, time };
  if (o.FREQ === 'WEEKLY' && o.INTERVAL === '2') return { ...base, repeat: 'biweekly' as Repeat, days, time };
  if (o.FREQ === 'WEEKLY') return { ...base, repeat: 'weekly' as Repeat, days, time };
  if (o.FREQ === 'MONTHLY') return { ...base, repeat: 'monthly' as Repeat, monthDay: Number(o.BYMONTHDAY ?? 1), time };
  return { ...base, repeat: 'custom' as Repeat, custom: s.rrule, time };
}

const normalizeRule = (r: string) => Object.entries(parseRule(r)).filter(([k]) => k !== 'BYSECOND').map(([k, v]) => `${k}=${v.split(',').sort().join(',')}`).sort().join(';');

/**
 * The form for a schedule. A rule the simple form cannot express exactly (an interval, an end date, several times a
 * day...) opens as a custom rule, so saving never changes it silently.
 */
function fromRule(s: Schedule | null): RuleForm {
  const simple = simpleForm(s);
  if (!s?.rrule || simple.repeat === 'custom') return simple;
  return normalizeRule(toRule(simple)) === normalizeRule(s.rrule) ? simple : { ...simple, repeat: 'custom' as Repeat, custom: s.rrule };
}

type RuleForm = ReturnType<typeof simpleForm>;

function toRule(f: RuleForm): string {
  const [h, m] = f.time.split(':').map(Number);
  const at = `BYHOUR=${h};BYMINUTE=${m}`;
  switch (f.repeat) {
    case 'daily': return `FREQ=DAILY;${at}`;
    case 'weekdays': return `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;${at}`;
    case 'weekly': return `FREQ=WEEKLY;BYDAY=${(f.days.length ? f.days : ['MO']).join(',')};${at}`;
    case 'biweekly': return `FREQ=WEEKLY;INTERVAL=2;BYDAY=${(f.days.length ? f.days : ['MO']).join(',')};${at}`;
    case 'monthly': return `FREQ=MONTHLY;BYMONTHDAY=${f.monthDay};${at}`;
    default: return f.custom.replace(/^RRULE:/, '');
  }
}

const DAY_ORDER = DAYS.map(([code]) => code as string);
const sortDays = (days: string[]) => [...days].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
const zoneName = (tz: string) => tz.replace(/_/g, ' ');
const clock = (time: string) => `${Number(time.slice(0, 2))}:${time.slice(3)}`;

function ScheduleDialog({ schedule, onClose }: { schedule: Schedule | 'new' | null; onClose: () => void }) {
  const { ws, actors, info } = useWs();
  const qc = useQueryClient();
  const projects = useProjects(ws).data ?? [];
  // Moving the schedule into a private project drops assignees who could not see its tasks (your own agents come with you).
  const insiders = (projectId: string | null, ids: string[]) => {
    const p = projects.find((x) => x.id === projectId);
    if (!p?.private) return ids;
    const members = p.memberIds ?? [];
    return ids.filter((id) => { const a = actors.get(id); return members.includes(a?.kind === 'agent' ? a.ownerId ?? '' : id); });
  };
  const existing = schedule && schedule !== 'new' ? schedule : null;
  const blank = (s: Schedule | null) => ({
    title: s?.title ?? '', description: s?.template.description ?? '', assigneeIds: s?.template.assigneeIds ?? [],
    projectId: s?.template.projectId ?? null, priority: s?.template.priority ?? 0, timezone: s?.timezone ?? browserTimezone(), ...fromRule(s),
  });
  const [form, setForm] = useState(() => blank(null));
  const initial = useRef(form);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  useEffect(() => {
    if (!schedule) return;
    setError('');
    setCreated(null);
    const next = blank(existing);
    initial.current = next;
    setForm(next);
  }, [schedule]);

  // The list shows the change before the dialog closes, so it never looks like nothing happened.
  const settle = () => refreshActive(qc, ws);
  const save = useWsMutation(ws, async () => {
    const template = {
      ...(form.description.trim() ? { description: form.description } : {}),
      ...(form.assigneeIds.length ? { assigneeIds: form.assigneeIds } : {}),
      ...(form.projectId ? { projectId: form.projectId } : {}),
      ...(form.priority ? { priority: form.priority } : {}),
      ...(existing?.template.labels ? { labels: existing.template.labels } : {}),
      ...(existing?.template.criteria ? { criteria: existing.template.criteria } : {}),
      ...(existing?.template.dueInDays !== undefined ? { dueInDays: existing.template.dueInDays } : {}),
    };
    const when = form.repeat === 'once'
      ? { runOnceAt: zonedTime(form.date, form.time, form.timezone) }
      : { rrule: toRule(form) };
    const body = { title: form.title.trim(), template, timezone: form.timezone, ...when };
    return existing ? api.patch(wsPath(ws, `/schedules/${existing.id}`), body) : api.post(wsPath(ws, '/schedules'), body);
  });
  const remove = useWsMutation(ws, () => api.del(wsPath(ws, `/schedules/${existing!.id}`)));
  const runNow = useWsMutation(ws, () => api.post<{ ref?: string }>(wsPath(ws, `/schedules/${existing!.id}/run`)));
  const dirty = JSON.stringify(form) !== JSON.stringify(initial.current);
  const [confirm, confirmDialog] = useConfirm();
  /** Escape on a form with unsaved input asks first; a click on the backdrop is ignored (guardBackdrop). Cancel always closes. */
  const dismiss = async () => {
    if (!dirty) return onClose();
    const discard = await confirm({
      title: existing ? 'Discard your changes?' : 'Discard this scheduled task?', action: 'Discard', cancel: 'Keep editing',
      body: existing ? `Your edits to “${existing.title}” are not saved yet.` : 'It is not created yet, and what you filled in is lost.',
    });
    if (discard) onClose();
  };

  const submit = async () => {
    setError('');
    if (form.repeat === 'once') {
      if (!form.date) return setError('Pick a date.');
      if (zonedTime(form.date, form.time, form.timezone) <= Date.now()) return setError('That time has already passed. Pick a later date or time.');
    }
    if (form.repeat === 'custom' && !form.custom.trim()) return setError('Write a rule, or pick one of the other options.');
    try {
      await save.mutateAsync(undefined);
      await settle();
      if (!existing) toast(`Created “${form.title.trim()}”`);
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Could not save'));
    }
  };
  const run = async () => {
    setError('');
    setCreated(null);
    try {
      const task = await runNow.mutateAsync(undefined);
      await settle();
      setCreated(task?.ref ?? '');
    } catch (e) {
      setError(errorMessage(e, 'Could not run it'));
    }
  };
  const del = async () => {
    const ok = await confirm({ title: `Delete “${existing!.title}”?`, action: 'Delete', body: 'It stops creating tasks. Tasks it already created stay.' });
    if (!ok) return;
    try {
      await remove.mutateAsync(undefined);
      await settle();
      toast(`Deleted “${existing!.title}”`);
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Could not delete it'));
    }
  };
  const who = form.assigneeIds.flatMap((id) => actors.get(id) ?? []);
  const whoUnits = assigneeUnits(who, actors);
  const whoText = whoUnits.length === 1 ? unitLabel(whoUnits[0]!, info.you.actorId) : `${whoUnits.length} assignees`;
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const weekly = form.repeat === 'weekly' || form.repeat === 'biweekly';
  const summary = form.repeat === 'once'
    ? (form.date ? `Once on ${weekdayDate(new Date(`${form.date}T12:00:00`).getTime())} at ${clock(form.time)}, ${zoneName(form.timezone)}` : 'Pick a date for the run')
    : form.repeat === 'custom' ? (form.custom.trim() ? `${describeRule(form.custom.trim())}, ${zoneName(form.timezone)}` : 'Write a rule, like FREQ=WEEKLY;BYDAY=MO;BYHOUR=8')
    : `${describeRule(toRule(form))}, ${zoneName(form.timezone)}`;
  const heading = existing ? 'Edit scheduled task' : 'New scheduled task';
  return (
    <>
    <Modal open={schedule !== null} onClose={() => void dismiss()} label={heading} guardBackdrop={dirty}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <DialogHead title={heading} onClose={() => void dismiss()} />
        <div className="dlg-body sf-body">
          <div className="stack-sm">
            <input className="sf-title" data-autofocus aria-label="Title" placeholder="Weekly trend report" maxLength={200} value={form.title} onChange={(e) => set({ title: e.target.value })} />
            <textarea className="sf-brief" aria-label="Brief" placeholder="The brief every run gets, in markdown." rows={4} value={form.description} onChange={(e) => set({ description: e.target.value })} />
          </div>

          <div className="sf-section">
            <span className="sf-heading">When</span>
            <div className="sf-grid">
              <span className="sf-label">Repeats</span>
              <div><Select<Repeat> label="Repeats" value={form.repeat} options={REPEAT_OPTIONS} onChange={(repeat) => { setError(''); set({ repeat }); }} /></div>

              {weekly && (
                <>
                  <span className="sf-label">On</span>
                  <div role="group" aria-label="Days" className="sf-days">
                    {DAYS.map(([code, label]) => {
                      const on = form.days.includes(code);
                      const last = on && form.days.length === 1;
                      return (
                        <button key={code} type="button" aria-pressed={on} className="sf-day" title={last ? 'Pick another day first: it runs on at least one day' : undefined}
                          onClick={() => { if (!last) set({ days: sortDays(on ? form.days.filter((d) => d !== code) : [...form.days, code]) }); }}>{label}</button>
                      );
                    })}
                  </div>
                </>
              )}
              {form.repeat === 'monthly' && (
                <>
                  <span className="sf-label">On day</span>
                  <div><Select label="Day of the month" value={String(form.monthDay)} options={MONTH_DAYS} onChange={(v) => set({ monthDay: Number(v) })} /></div>
                </>
              )}
              {form.repeat === 'once' && (
                <>
                  <span className="sf-label">Date</span>
                  <div><DatePicker className="ctl-chip md" label="Date" placeholder="Pick a date" value={form.date || null} onChange={(v) => { setError(''); set({ date: v ?? '' }); }} /></div>
                </>
              )}
              {form.repeat === 'custom' && (
                <>
                  <label className="sf-label" htmlFor="sf-rrule">Rule</label>
                  <input id="sf-rrule" className="s-input mono" placeholder="FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=0" value={form.custom} onChange={(e) => set({ custom: e.target.value })} />
                </>
              )}
              {form.repeat !== 'custom' && (
                <>
                  <span className="sf-label">At</span>
                  <div><TimePicker label="Time" value={form.time} onChange={(time) => { setError(''); set({ time }); }} /></div>
                </>
              )}
              <span className="sf-label">Time zone</span>
              <div><TimezonePicker value={form.timezone} onChange={(timezone) => set({ timezone })} /></div>
            </div>
            <p className="sf-summary" aria-live="polite"><Icon d={I.clock} size={14} color="var(--text-4)" /><span>{summary}</span></p>
          </div>

          <div className="sf-section">
            <span className="sf-heading">Each run creates a task</span>
            <div className="row-wrap">
              <AssigneePicker value={form.assigneeIds} onChange={(assigneeIds) => set({ assigneeIds })} className="chip-btn" align="start" projectId={form.projectId}>
                {who.length ? <><AvatarStack actors={who} size={16} />{whoText}</> : <><Icon d={I.plus} size={12} />Assign each run to</>}
              </AssigneePicker>
              <ProjectPicker value={form.projectId} onChange={(projectId) => set({ projectId, assigneeIds: insiders(projectId, form.assigneeIds) })} />
              <PriorityPicker value={form.priority} onChange={(priority) => set({ priority })} />
            </div>
          </div>
          {error && <p className="error-text" role="alert">{error}</p>}
          {created !== null && (
            <p className="sf-created" role="status">
              <Icon d={I.check} size={14} sw={1.8} color="var(--done)" />
              <span>Created {created ? <Link to={`/w/${ws}/t/${created}`} onClick={onClose}>{created}</Link> : 'a task'} from this schedule.</span>
            </p>
          )}
        </div>
        <div className="dlg-foot">
          {existing && (
            <>
              <button type="button" className="btn btn-secondary" disabled={runNow.isPending || dirty} onClick={() => void run()} title={dirty ? 'Save your changes first' : undefined}>
                <Icon d={PLAY} size={12} />{runNow.isPending ? 'Running…' : 'Run now'}
              </button>
              <RowMenu label={`More options for ${existing.title}`} align="start">
                {(close) => <button type="button" role="menuitem" className="menu-item danger" onClick={() => { close(); void del(); }}>Delete…</button>}
              </RowMenu>
            </>
          )}
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>{created !== null && !dirty ? 'Done' : 'Cancel'}</button>
          <button className="btn btn-primary" disabled={!form.title.trim() || save.isPending || (!!existing && !dirty)}>{save.isPending ? 'Saving…' : existing ? 'Save' : 'Create'}</button>
        </div>
      </form>
    </Modal>
    {confirmDialog}
    </>
  );
}

const ALL_ZONES = ['UTC', ...((Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []).filter((z) => z !== 'UTC')];

/** "GMT-5", from the browser's own zone data (for the time zone list). */
function offsetOf(tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

/** A searchable list of every IANA time zone the browser knows, with its current offset. */
function TimezonePicker({ value, onChange }: { value: string; onChange: (tz: string) => void }) {
  const pop = usePopover();
  const [q, setQ] = useState('');
  const zones = useMemo(() => (ALL_ZONES.includes(value) ? ALL_ZONES : [value, ...ALL_ZONES]), [value]);
  const offsets = useMemo(() => (pop.open ? new Map(zones.map((tz) => [tz, offsetOf(tz)])) : new Map<string, string>()), [pop.open, zones]);
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? zones.filter((tz) => tz.toLowerCase().replace(/_/g, ' ').includes(needle) || tz.toLowerCase().includes(needle.replace(/\s+/g, '_')) || offsets.get(tz)?.toLowerCase() === needle)
    : zones;
  const pick = (tz: string) => { onChange(tz); pop.close(); };
  // Open with the current zone in view, not at "Africa/Abidjan". Only the list scrolls; the search box stays put.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pop.open) return;
    const raf = requestAnimationFrame(() => {
      const box = list.current;
      const current = box?.querySelector<HTMLElement>('[data-tz-current]');
      if (box && current) box.scrollTop = current.offsetTop - box.clientHeight / 2 + current.offsetHeight / 2;
    });
    return () => cancelAnimationFrame(raf);
  }, [pop.open]);
  return (
    <>
      <button ref={pop.anchor} type="button" className="sf-trigger" aria-haspopup="dialog" aria-expanded={pop.open} aria-label={`Time zone, ${zoneName(value)}`} onClick={() => { setQ(''); pop.toggle(); }}>
        <span className="ellipsis">{zoneName(value)}</span>
        <Icon d={I.chevDown} size={12} color="var(--text-4)" />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Time zone" width={300} className="sf-tz-pop">
        <label className="menu-search">
          <Icon d={I.search} size={14} color="var(--text-4)" />
          <span className="sr">Search time zones</span>
          <input autoFocus placeholder="Search by city or region" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (shown[0]) pick(shown[0]); } }} />
        </label>
        <div ref={list} className="sf-tz-list">
        <MenuList>
          {shown.length === 0 && <span className="menu-heading">No time zone matches “{q.trim()}”</span>}
          {shown.map((tz) => (
            <button key={tz} type="button" role="menuitemradio" aria-checked={tz === value} className="menu-item" onClick={() => pick(tz)} {...(tz === value ? { 'data-tz-current': '' } : {})}>
              <span className="ellipsis grow">{zoneName(tz)}</span>
              <span className="ctl-hint">{offsets.get(tz)}</span>
              <span style={{ flex: 'none', width: 14, display: 'flex' }}>{tz === value && <Icon d={I.check} size={14} color="var(--text-3)" />}</span>
            </button>
          ))}
        </MenuList>
        </div>
      </Popover>
    </>
  );
}

function onceText(ms: number, tz: string): string {
  return `Once on ${weekdayDate(ms, tz)} at ${clock(wallParts(ms, tz).time)}`;
}

/** From the task the latest run created: "Last run done", "Last run needs you" and so on. */
function LastRun({ schedule: s }: { schedule: Schedule }) {
  const { ws } = useWs();
  const failed = s.lastStatus?.startsWith('failed');
  const t = s.lastTask;
  const text = !s.lastRunAt ? 'Not run yet' : failed ? 'Last run failed' : !t ? 'Last run created a task'
    : t.status === 'done' ? 'Last run done' : t.status === 'needs_attention' ? 'Last run needs you' : t.status === 'in_progress' ? 'Last run is running'
    : t.status === 'blocked' ? 'Last run is blocked' : t.status === 'canceled' ? 'Last run canceled' : t.status === 'backlog' ? 'Last run is in the backlog' : 'Last run is queued';
  const body = (
    <>
      {t && !failed && (t.status === 'in_progress'
        ? <span style={{ display: 'flex', transform: 'scale(0.86)' }}><RunningIcon /></span>
        : <StatusIcon status={t.status} size={12} />)}
      <span className="ellipsis">{text}</span>
    </>
  );
  const style = { flex: 'none', width: 140, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: failed ? 'var(--blocked-text)' : 'var(--text-4)' } as const;
  return t && !failed
    ? <Link className="hide-sm sched-last" to={`/w/${ws}/t/${t.ref}`} style={style} title={`Open ${t.ref}`}>{body}</Link>
    : <span className="hide-sm" style={style} title={s.lastStatus ?? undefined}>{body}</span>;
}
