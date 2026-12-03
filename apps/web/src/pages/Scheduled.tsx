import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, wsPath, type Schedule } from '../api';
import { AvatarStack, Unassigned } from '../components/Avatar';
import { Group } from '../components/Group';
import { I, Icon, RunningIcon, StatusIcon } from '../components/icons';
import { AssigneePicker, PriorityPicker, ProjectPicker } from '../components/pickers';
import { RowMenu } from '../components/RowMenu';
import { PageHeader } from '../components/Shell';
import { keys, refreshActive, useProjects, useSchedules, useWs } from '../data';
import { useAsyncForm, useMenuSearch, useOptimisticSave, useQueryView, useWsAction } from '../hooks';
import { assigneeUnits, browserTimezone, describeRule, joinNames, parseRule, unitLabel, wallParts, zonedTime } from '../lib';
import { toast } from '../toast';
import {
  Button, Caption, DatePicker, DocBody, DocTitle, Empty, ErrorText, Field, FormDialog, ListRow, LoadError, MenuEmpty, MenuItem, MenuList,
  Popover, RowText, SearchField, Select, Skel, SkeletonRows, Switch, TextInput, TimePicker, useConfirm, usePopover,
} from '../ui';
import { DocTitle as TabTitle } from '../components/Meta';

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
  const state = useQueryView(schedules);

  return (
    <main className="main">
      <TabTitle title="Scheduled" />
      <PageHeader title="Scheduled">
        <Button variant="primary" icon={I.plus} className="hdr-primary" onClick={() => setEditing('new')}><span className="hdr-label">New scheduled task</span></Button>
      </PageHeader>
      {state === 'loading' ? (
        <ScheduledSkeleton />
      ) : state === 'error' ? (
        <LoadError what="scheduled tasks" error={schedules.error!} onRetry={() => void schedules.refetch()} />
      ) : state === 'empty' ? (
        <Empty glyph={<Icon d={I.repeat} color="var(--text-3)" />} title="No scheduled tasks yet">
          <Button icon={I.plus} onClick={() => setEditing('new')}>New scheduled task</Button>
        </Empty>
      ) : (
        <div className="sched-list">
          {groups.map((g) => (
            <Group key={g.label} label={g.label} count={g.rows.length}>
              {g.rows.map((s) => <ScheduleRow key={s.id} schedule={s} onEdit={() => setEditing(s)} />)}
            </Group>
          ))}
        </div>
      )}
      {/* Mounted while open, so each opening starts from the schedule as it is. */}
      {editing && <ScheduleDialog key={editing === 'new' ? 'new' : editing.id} schedule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </main>
  );
}

const SKELETON = [62, 48, 70, 54];

function ScheduledSkeleton() {
  return (
    <SkeletonRows label="Loading scheduled tasks" className="list" widths={SKELETON}
      row={(w) => {
        const i = SKELETON.indexOf(w);
        return (
          <ListRow density="lg" className="sched-row">
            <Skel shape="square" w={16} i={i} className="sched-skel-icon" />
            <span className="row-text sched-skel-text">
              <Skel w={`min(${w}%, 360px)`} i={i} />
              <Skel w={`min(${w / 2}%, 200px)`} h={6} i={i} />
            </span>
            <Skel w={120} i={i} className="hide-sm" />
            <Skel w={80} i={i} className="hide-sm" />
            <Skel w={30} h={18} i={i} className="sched-skel-switch" />
          </ListRow>
        );
      }} />
  );
}

function ScheduleRow({ schedule: s, onEdit }: { schedule: Schedule; onEdit: () => void }) {
  const { ws, info, actors } = useWs();
  // The switch moves at once; it goes back if the change fails.
  const [paused, setPaused] = useOptimisticSave(s.paused, (v) => api.patch(wsPath(ws, `/schedules/${s.id}`), { paused: v }), { fail: 'Could not change it' });
  const who = (s.template.assigneeIds ?? []).flatMap((id) => actors.get(id) ?? []);
  const whoText = who.length ? joinNames(assigneeUnits(who, actors).map((u) => unitLabel(u, info.you.actorId))) : 'Unassigned';
  const next = s.nextRunAt ? weekdayDate(s.nextRunAt, s.timezone) : null;
  const rule = s.rrule ? describeRule(s.rrule) : s.runOnceAt ? onceText(s.runOnceAt, s.timezone) : 'Once';
  return (
    <ListRow density="lg" className={paused ? 'sched-row paused' : 'sched-row'}>
      <span className="sched-icon"><Icon d={s.rrule ? I.repeat : I.calendar} color="var(--text-4)" /></span>
      <button type="button" className="sched-title" onClick={onEdit} aria-label={`Edit ${s.title}`}>
        <RowText title={s.title} sub={`${rule}${s.timezone !== browserTimezone() ? ` · ${zoneName(s.timezone)}` : ''}`} />
        <span className="sched-sm ellipsis">
          {[whoText, paused ? 'Paused' : next && s.rrule ? `next ${next}` : null].filter(Boolean).join(' · ')}
        </span>
      </button>
      <span className="sched-who hide-sm">
        {who.length > 0 ? <AvatarStack actors={who} /> : <span aria-hidden="true"><Unassigned /></span>}
        <span className="ellipsis">{whoText}</span>
      </span>
      <span className={paused || !next ? 'sched-next dim hide-sm' : 'sched-next hide-sm'}>
        {paused ? 'Paused' : next ?? 'Finished'}
      </span>
      <LastRun schedule={s} />
      <Switch label={`${paused ? 'Resume' : 'Pause'} ${s.title}`} on={!paused} onChange={(on) => setPaused(!on)} />
    </ListRow>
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

function ScheduleDialog({ schedule: existing, onClose }: { schedule: Schedule | null; onClose: () => void }) {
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
  const [initial] = useState(() => ({
    title: existing?.title ?? '', description: existing?.template.description ?? '', assigneeIds: existing?.template.assigneeIds ?? [],
    projectId: existing?.template.projectId ?? null, priority: existing?.template.priority ?? 0, timezone: existing?.timezone ?? browserTimezone(),
    ...fromRule(existing),
  }));
  const [form, setForm] = useState(initial);
  const [created, setCreated] = useState<string | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const [confirm, confirmDialog] = useConfirm();
  const runNow = useWsAction();
  const remove = useWsAction();

  const save = useAsyncForm(async () => {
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
    await (existing ? api.patch(wsPath(ws, `/schedules/${existing.id}`), body) : api.post(wsPath(ws, '/schedules'), body));
    // The list shows the change before the dialog closes, so it never looks like nothing happened.
    void qc.invalidateQueries({ queryKey: keys.ws(ws), refetchType: 'none' });
    await refreshActive(qc, ws);
  }, {
    fallback: 'Could not save',
    onDone: () => {
      if (!existing) toast(`Created “${form.title.trim()}”`);
      onClose();
    },
  });
  /** What stops the form from saving, said before it tries. */
  const invalid = (): string | null => {
    if (form.repeat === 'once') {
      if (!form.date) return 'Pick a date.';
      if (zonedTime(form.date, form.time, form.timezone) <= Date.now()) return 'That time has already passed. Pick a later date or time.';
    }
    if (form.repeat === 'custom' && !form.custom.trim()) return 'Write a rule, or pick one of the other options.';
    return null;
  };
  const onSubmit = (e?: { preventDefault: () => void }) => {
    e?.preventDefault();
    const why = invalid();
    if (why) return save.setError(why);
    void save.submit();
  };

  const run = async () => {
    save.clearError();
    setCreated(null);
    const made: { ref?: string } = {};
    const ok = await runNow.run(async () => {
      made.ref = (await api.post<{ ref?: string }>(wsPath(ws, `/schedules/${existing!.id}/run`)))?.ref;
    }, { settle: true, fail: 'Could not run it' });
    if (ok) setCreated(made.ref ?? '');
  };
  const del = async () => {
    const yes = await confirm({ title: `Delete “${existing!.title}”?`, action: 'Delete', body: 'It stops creating tasks. Tasks it already created stay.' });
    if (!yes) return;
    const ok = await remove.run(() => api.del(wsPath(ws, `/schedules/${existing!.id}`)), { settle: true, ok: `Deleted “${existing!.title}”`, fail: 'Could not delete it' });
    if (ok) onClose();
  };

  const who = form.assigneeIds.flatMap((id) => actors.get(id) ?? []);
  const whoUnits = assigneeUnits(who, actors);
  const whoText = whoUnits.length === 1 ? unitLabel(whoUnits[0]!, info.you.actorId) : `${whoUnits.length} assignees`;
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  /** A change to when it runs clears a message about when it runs. */
  const setWhen = (patch: Partial<typeof form>) => { save.clearError(); set(patch); };
  const weekly = form.repeat === 'weekly' || form.repeat === 'biweekly';
  const summary = form.repeat === 'once'
    ? (form.date ? `Once on ${weekdayDate(new Date(`${form.date}T12:00:00`).getTime())} at ${clock(form.time)}, ${zoneName(form.timezone)}` : 'Pick a date for the run')
    : form.repeat === 'custom' ? (form.custom.trim() ? `${describeRule(form.custom.trim())}, ${zoneName(form.timezone)}` : 'Write a rule, like FREQ=WEEKLY;BYDAY=MO;BYHOUR=8')
    : `${describeRule(toRule(form))}, ${zoneName(form.timezone)}`;
  const heading = existing ? 'Edit scheduled task' : 'New scheduled task';
  return (
    <>
      <FormDialog title={heading} width={640} bodyClassName="sf-body" onClose={onClose}
        form={{ busy: save.busy, onSubmit }} canSubmit={!!form.title.trim() && (!existing || dirty)}
        submitLabel={existing ? 'Save' : 'Create'} busyLabel="Saving…" dirty={dirty}
        guard={{
          confirm: existing
            ? { title: 'Discard your changes?', body: `Your edits to “${existing.title}” are not saved yet.`, action: 'Discard', cancel: 'Keep editing' }
            : { title: 'Discard this scheduled task?', body: 'It is not created yet, and what you filled in is lost.', action: 'Discard', cancel: 'Keep editing' },
        }}
        start={existing && (
          <>
            <Button icon={PLAY} className="sf-run" disabled={runNow.pending || dirty} onClick={() => void run()} title={dirty ? 'Save your changes first' : undefined}>
              {runNow.pending ? 'Running…' : 'Run now'}
            </Button>
            <RowMenu label={`More options for ${existing.title}`} align="start">
              {(close) => <MenuItem label="Delete…" danger onSelect={() => { close(); void del(); }} />}
            </RowMenu>
          </>
        )}>
        <div className="stack-sm">
          <DocTitle data-autofocus aria-label="Title" placeholder="Weekly trend report" maxLength={200} value={form.title} onChange={(e) => set({ title: e.target.value })} />
          <DocBody aria-label="Brief" placeholder="The brief every run gets, in markdown." rows={4} value={form.description}
            onChange={(e) => set({ description: e.target.value })} />
        </div>

        <div className="sf-section">
          <Caption>When</Caption>
          <div className="sf-fields">
            <Field layout="row" label="Repeats">
              <Select<Repeat> label="Repeats" value={form.repeat} options={REPEAT_OPTIONS} onChange={(repeat) => setWhen({ repeat })} />
            </Field>
            {weekly && (
              <Field layout="row" label="On">
                <div role="group" aria-label="Days" className="sf-days">
                  {DAYS.map(([code, label]) => {
                    const on = form.days.includes(code);
                    const last = on && form.days.length === 1;
                    return (
                      <Button key={code} size="lg" aria-pressed={on} className="sf-day" title={last ? 'Pick another day first: it runs on at least one day' : undefined}
                        onClick={() => { if (!last) set({ days: sortDays(on ? form.days.filter((d) => d !== code) : [...form.days, code]) }); }}>{label}</Button>
                    );
                  })}
                </div>
              </Field>
            )}
            {form.repeat === 'monthly' && (
              <Field layout="row" label="On day">
                <Select label="Day of the month" value={String(form.monthDay)} options={MONTH_DAYS} onChange={(v) => set({ monthDay: Number(v) })} />
              </Field>
            )}
            {form.repeat === 'once' && (
              <Field layout="row" label="Date">
                <DatePicker className="ctl-chip md" label="Date" placeholder="Pick a date" value={form.date || null} onChange={(v) => setWhen({ date: v ?? '' })} />
              </Field>
            )}
            {form.repeat === 'custom' && (
              <Field layout="row" label="Rule">
                {(wire) => <TextInput {...wire} mono placeholder="FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=0" value={form.custom} onChange={(e) => set({ custom: e.target.value })} />}
              </Field>
            )}
            {form.repeat !== 'custom' && (
              <Field layout="row" label="At">
                <TimePicker label="Time" value={form.time} onChange={(time) => setWhen({ time })} />
              </Field>
            )}
            <Field layout="row" label="Time zone">
              <TimezonePicker value={form.timezone} onChange={(timezone) => set({ timezone })} />
            </Field>
          </div>
          <p className="sf-summary" aria-live="polite"><Icon d={I.clock} size={14} color="var(--text-4)" /><span>{summary}</span></p>
        </div>

        <div className="sf-section">
          <Caption>Each run creates a task</Caption>
          <div className="row-wrap">
            <AssigneePicker value={form.assigneeIds} onChange={(assigneeIds) => set({ assigneeIds })} className="chip-btn" align="start" projectId={form.projectId}>
              {who.length ? <><AvatarStack actors={who} size={16} />{whoText}</> : <><Icon d={I.plus} size={12} />Assign each run to</>}
            </AssigneePicker>
            <ProjectPicker value={form.projectId} onChange={(projectId) => set({ projectId, assigneeIds: insiders(projectId, form.assigneeIds) })} />
            <PriorityPicker value={form.priority} onChange={(priority) => set({ priority })} />
          </div>
        </div>
        {save.error && <ErrorText>{save.error}</ErrorText>}
        {created !== null && (
          <p className="sf-created" role="status">
            <Icon d={I.check} size={14} sw={1.8} color="var(--done)" />
            <span>Created {created ? <Link to={`/w/${ws}/t/${created}`} onClick={onClose}>{created}</Link> : 'a task'} from this schedule.</span>
          </p>
        )}
      </FormDialog>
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

/** A searchable list of every IANA time zone the browser knows, with its current offset. It opens on the current one. */
function TimezonePicker({ value, onChange }: { value: string; onChange: (tz: string) => void }) {
  const pop = usePopover();
  const zones = useMemo(() => (ALL_ZONES.includes(value) ? ALL_ZONES : [value, ...ALL_ZONES]), [value]);
  const offsets = useMemo(() => (pop.open ? new Map(zones.map((tz) => [tz, offsetOf(tz)])) : new Map<string, string>()), [pop.open, zones]);
  const { q, setQ, shown } = useMenuSearch(zones, { text: (tz) => `${zoneName(tz)} ${tz} ${offsets.get(tz) ?? ''}`, open: pop.open });
  const pick = (tz: string) => { onChange(tz); pop.close(); };
  return (
    <>
      <button ref={pop.anchor} type="button" className="ctl-select sf-tz" aria-haspopup="dialog" aria-expanded={pop.open} aria-label={`Time zone, ${zoneName(value)}`} onClick={pop.toggle}>
        <span className="ctl-val">{zoneName(value)}</span>
        <Icon d={I.chevDown} size={12} color="var(--text-4)" />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Time zone" width={300}>
        <SearchField value={q} onChange={setQ} label="Search time zones" placeholder="Search by city or region" autoFocus onEnter={() => { if (shown[0]) pick(shown[0]); }} />
        <div className="sf-tz-list">
          <MenuList>
            {shown.length === 0 && <MenuEmpty>No time zone matches “{q.trim()}”</MenuEmpty>}
            {shown.map((tz) => (
              <MenuItem key={tz} role="menuitemradio" checked={tz === value} label={<span className="ellipsis">{zoneName(tz)}</span>} hint={offsets.get(tz)} onSelect={() => pick(tz)} />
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
        ? <span className="sched-running"><RunningIcon /></span>
        : <StatusIcon status={t.status} size={12} />)}
      <span className="ellipsis">{text}</span>
    </>
  );
  return t && !failed
    ? <Link className="sched-last hide-sm" to={`/w/${ws}/t/${t.ref}`} title={`Open ${t.ref}`}>{body}</Link>
    : <span className={failed ? 'sched-last failed hide-sm' : 'sched-last hide-sm'} title={s.lastStatus ?? undefined}>{body}</span>;
}
