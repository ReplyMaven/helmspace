import type { z } from 'zod';
import { RRule } from 'rrule';
import type { SchedulesTable } from '@helmspace/db';
import type { Core } from '../core';
import { HelmspaceError, forbidden, invalid, notFound } from '../errors';
import { requireScope, SCOPES, type Principal } from '../principal';
import { createScheduleInput, scheduleIdInput, scheduleTemplate, updateScheduleInput } from '../schemas';
import { chunks, parseJson, uuid7 } from '../util';
import { createTask, validateAssignees } from './tasks';
import { hiddenProjects, outsiders, outsiderSentence, visibleProject } from './access';
import { actorMap } from './views';

type Template = z.infer<typeof scheduleTemplate>;

const HOUR = 3_600_000;

// ---- Time zones without a tz database: Intl gives us wall-clock fields for any zone. ----

/** Wall-clock time in `tz` for an instant, encoded as a Date whose UTC fields are the local fields. */
function toWall(ms: number, tz: string): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')));
}

const offsetAt = (ms: number, tz: string) => toWall(ms, tz).getTime() - ms;

/**
 * The instant at which the wall-clock time `wall` (UTC fields) occurs in `tz`.
 * A time that happens twice (clocks go back) resolves to the first one. A time that does not exist
 * (clocks go forward) moves forward by the gap, e.g. 02:30 on the spring-forward night runs at 03:30.
 */
function fromWall(wall: Date, tz: string): number {
  const target = wall.getTime();
  const before = offsetAt(target - 36 * HOUR, tz);
  const after = offsetAt(target + 36 * HOUR, tz);
  const candidates = [...new Set([target - before, target - after])].sort((a, b) => a - b);
  const exact = candidates.find((c) => toWall(c, tz).getTime() === target);
  if (exact !== undefined) return exact;
  // In the gap: use the offset from before the change, which lands just after it.
  return target - before;
}

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The rule over wall-clock time in the schedule's zone. RRULE dates are wall times; an UNTIL in UTC is converted. */
function wallRule(s: Pick<SchedulesTable, 'rrule' | 'timezone' | 'rule_anchor_at'>): RRule {
  const options = RRule.parseString(s.rrule!.replace(/^RRULE:/, ''));
  if (options.until && /UNTIL=[0-9T]+Z/i.test(s.rrule!)) options.until = toWall(options.until.getTime(), s.timezone);
  const anchor = toWall(s.rule_anchor_at, s.timezone);
  anchor.setUTCSeconds(0, 0);
  return new RRule({ ...options, tzid: null, dtstart: anchor });
}

/** Next run strictly after `after`, or null when the schedule is finished. */
export function nextRun(s: Pick<SchedulesTable, 'rrule' | 'run_once_at' | 'timezone' | 'rule_anchor_at'>, after: number): number | null {
  if (!s.rrule) return s.run_once_at && s.run_once_at > after ? s.run_once_at : null;
  const rule = wallRule(s);
  let wall = toWall(after, s.timezone);
  // A wall time can map back to an instant that is not later than `after` (around clock changes): keep going.
  for (let i = 0; i < 5; i++) {
    const next = rule.after(wall, false);
    if (!next) return null;
    const at = fromWall(next, s.timezone);
    if (at > after) return at;
    wall = next;
  }
  return null;
}

/**
 * Plain RRULE only (no DTSTART or TZID: the time zone is a separate field), and never more often than hourly.
 * `anchor` is the rule's DTSTART.
 *
 * rrule checks UNTIL and the search window only when a date matches, so a rule that never matches is searched day by
 * day (hour by hour for HOURLY) to the year 9999. Rules are therefore kept to parts whose cost per step is bounded, and
 * checked on the same calendar a multiple of 400 years later (the Gregorian calendar repeats exactly, weekdays included): there
 * a rule that never matches runs out of years after a few hundred, not thousands.
 */
function checkRule(input: { rrule?: string; runOnceAt?: number; timezone: string }, anchor: number) {
  if (input.rrule && input.runOnceAt !== undefined) throw invalid('Give rrule or runOnceAt, not both');
  if (!validTimezone(input.timezone)) throw invalid(`Unknown time zone ${input.timezone}`);
  if (!input.rrule) return;
  try {
    const text = input.rrule.replace(/^RRULE:/, '');
    if (/[\r\n]|DTSTART|TZID/i.test(text)) throw new Error('give only the RRULE part; set the time zone separately');
    const o = RRule.parseString(text);
    if (o.freq === undefined) throw new Error('FREQ is required');
    if (o.freq === RRule.SECONDLY || o.freq === RRule.MINUTELY) throw new Error('Schedules run at most hourly');
    if (/(^|;)BYEASTER=/i.test(text)) throw new Error('BYEASTER isn’t supported');
    // Two minutes in one hour, or two seconds in one minute, are always less than an hour apart. One of each also
    // keeps every step of the search cheap.
    if (list(o.byminute).length > 1 || list(o.bysecond).length > 1) throw new Error('Schedules run at most hourly');
    const rule = wallRule({ rrule: input.rrule, timezone: input.timezone, rule_anchor_at: anchor });
    const from = rule.options.dtstart;
    // Every INTERVAL hours from the first hour reaches only some hours of the day: BYHOUR must name one of them.
    const hours = list(o.byhour);
    if (o.freq === RRule.HOURLY && hours.length) {
      const step = gcd(o.interval ?? 1, 24);
      if (!hours.some((h) => (h - from.getUTCHours()) % step === 0)) throw new Error('BYHOUR never comes round at this INTERVAL');
    }
    const shift = 400 * Math.floor((9989 - from.getUTCFullYear()) / 400);
    const later = (d: Date) => { const x = new Date(d); x.setUTCFullYear(x.getUTCFullYear() + shift); return x; };
    const probe = new RRule({ ...rule.origOptions, dtstart: later(from), until: rule.origOptions.until ? later(rule.origOptions.until) : null });
    const start = probe.options.dtstart;
    const runs = probe.between(start, new Date(start.getTime() + 10 * 365 * 24 * HOUR), true, (_, i) => i < 50);
    if (runs.length === 0) throw new Error('it never runs in the next 10 years');
    // BYHOUR lists can make a daily rule fire more often than hourly: check the spacing of the first runs.
    for (let i = 1; i < runs.length; i++) {
      if (runs[i]!.getTime() - runs[i - 1]!.getTime() < HOUR) throw new Error('Schedules run at most hourly');
    }
  } catch (e) {
    throw invalid(`Invalid RRULE: ${(e as Error).message}`);
  }
}

const list = (v: number | number[] | null | undefined): number[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
const gcd = (a: number, b: number): number => (b === 0 ? Math.abs(a) : gcd(b, a % b));

/** Agents change only the schedules they made; people can change any schedule they can see. */
function assertCanChange(p: Principal, s: Pick<SchedulesTable, 'created_by_actor_id'>) {
  if (p.kind === 'agent' && s.created_by_actor_id !== p.actorId) throw forbidden('Agents can only change schedules they created');
}

/**
 * Checks a template before it is saved, with 'me' resolved to the caller: runs act as the system, not as them.
 * Assignees in `kept` (already on the schedule) skip the ownership check, so editing someone else's schedule keeps
 * the agents they chose; they must still be able to see the project.
 */
async function validateTemplate(core: Core, p: Principal, template: Template, kept: string[] = []): Promise<Template> {
  const project = template.projectId ? await visibleProject(core, p, template.projectId) : null;
  if (!template.assigneeIds) return template;
  const ids = [...new Set(template.assigneeIds.map((id) => (id === 'me' ? p.actorId : id)))];
  await validateAssignees(core, p, ids.filter((id) => !kept.includes(id)), project);
  const out = await outsiders(core, p.workspaceId, project, ids.filter((id) => kept.includes(id)));
  if (out.length) throw forbidden(`${outsiderSentence(out, project!)}. Add them to the project first.`);
  return { ...template, assigneeIds: ids };
}

export interface ScheduleView {
  id: string;
  title: string;
  template: Template;
  rrule: string | null;
  runOnceAt: number | null;
  timezone: string;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: string | null;
  /** The task the latest run created, and where it stands now. */
  lastTask: { ref: string; status: string } | null;
  paused: boolean;
  createdBy: string | null;
}

async function toViews(core: Core, workspaceId: string, rows: SchedulesTable[]): Promise<ScheduleView[]> {
  const names = await actorMap(core, workspaceId);
  const last = new Map<string, { ref: string; status: string }>();
  if (rows.length) {
    const key = (await core.settings(workspaceId)).key;
    for (const part of chunks(rows.map((r) => r.id))) {
      const runs = await core.k.selectFrom('schedule_runs')
        .innerJoin('tasks', 'tasks.id', 'schedule_runs.task_id')
        .select(['schedule_runs.schedule_id', 'tasks.number', 'tasks.status'])
        .where('schedule_runs.schedule_id', 'in', part).where('tasks.deleted_at', 'is', null)
        .orderBy('schedule_runs.run_at', 'desc').execute();
      for (const r of runs) if (!last.has(r.schedule_id)) last.set(r.schedule_id, { ref: `${key}-${r.number}`, status: r.status });
    }
  }
  return rows.map((s) => ({
    id: s.id, title: s.title, template: parseJson(s.template, {}), rrule: s.rrule, runOnceAt: s.run_once_at, timezone: s.timezone,
    nextRunAt: s.paused ? null : s.next_run_at, lastRunAt: s.last_run_at, lastStatus: s.last_status, lastTask: last.get(s.id) ?? null,
    paused: s.paused === 1, createdBy: names.get(s.created_by_actor_id)?.name ?? null,
  }));
}

function requireScheduleWrite(p: Principal) {
  if (p.kind === 'agent') requireScope(p, 'schedules:write');
}

const projectOf = (s: SchedulesTable) => parseJson<Template>(s.template, {}).projectId ?? '';

export async function listSchedules(core: Core, p: Principal): Promise<ScheduleView[]> {
  requireScope(p, 'tasks:read');
  const hidden = await hiddenProjects(core, p);
  const rows = await core.k.selectFrom('schedules').selectAll().where('workspace_id', '=', p.workspaceId).where('deleted_at', 'is', null).orderBy('created_at').execute();
  return toViews(core, p.workspaceId, rows.filter((r) => !hidden.has(projectOf(r))));
}

async function load(core: Core, p: Principal, id: string) {
  const s = await core.k.selectFrom('schedules').selectAll().where('id', '=', id).where('workspace_id', '=', p.workspaceId).where('deleted_at', 'is', null).executeTakeFirst();
  // A schedule that files tasks in a private project you are not in is hidden like the project.
  if (!s || (await hiddenProjects(core, p)).has(projectOf(s))) throw notFound('Schedule');
  return s;
}

export async function createSchedule(core: Core, p: Principal, raw: z.input<typeof createScheduleInput>): Promise<ScheduleView> {
  const input = createScheduleInput.parse(raw);
  requireScheduleWrite(p);
  await core.checkQuota(p);
  if (!input.rrule && !input.runOnceAt) throw invalid('Give either rrule (repeating) or runOnceAt (one time)');
  const now = core.now();
  checkRule(input, now);
  const template = await validateTemplate(core, p, input.template);
  const row: SchedulesTable = {
    id: uuid7(now), workspace_id: p.workspaceId, title: input.title, template: JSON.stringify(template), rrule: input.rrule ?? null,
    rule_anchor_at: now, run_once_at: input.runOnceAt ?? null, timezone: input.timezone, next_run_at: null, last_run_at: null,
    last_status: null, paused: 0, created_by_actor_id: p.actorId, created_at: now, updated_at: now, deleted_at: null,
  };
  row.next_run_at = nextRun(row, now);
  if (row.next_run_at === null) throw invalid('This schedule never runs');
  await core.batch(p).add(core.k.insertInto('schedules').values(row)).event('schedule_created', null, { scheduleId: row.id, title: row.title, projectId: projectOf(row) || undefined }).commit();
  return (await toViews(core, p.workspaceId, [row]))[0]!;
}

export async function updateSchedule(core: Core, p: Principal, raw: z.input<typeof updateScheduleInput>): Promise<ScheduleView> {
  const input = updateScheduleInput.parse(raw);
  requireScheduleWrite(p);
  await core.checkQuota(p);
  const s = await load(core, p, input.scheduleId);
  assertCanChange(p, s);
  const now = core.now();
  if (input.rrule && input.runOnceAt !== undefined) throw invalid('Give rrule or runOnceAt, not both');
  const template = input.template && await validateTemplate(core, p, input.template, parseJson<Template>(s.template, {}).assigneeIds);
  const next: SchedulesTable = {
    ...s,
    title: input.title ?? s.title,
    template: template ? JSON.stringify(template) : s.template,
    rrule: input.rrule ?? (input.runOnceAt ? null : s.rrule),
    run_once_at: input.runOnceAt ?? (input.rrule ? null : s.run_once_at),
    timezone: input.timezone ?? s.timezone,
    paused: input.paused === undefined ? s.paused : input.paused ? 1 : 0,
    updated_at: now,
  };
  if (next.rrule !== s.rrule) next.rule_anchor_at = now;
  // Checked as it will run, whenever the rule or its zone changes: a new zone moves the anchor's wall-clock time,
  // which decides what an INTERVAL reaches. A rule sent again unchanged (the app sends the whole form) is not.
  if (next.rrule !== s.rrule || next.timezone !== s.timezone) checkRule({ rrule: next.rrule ?? undefined, timezone: next.timezone }, next.rule_anchor_at);
  next.next_run_at = nextRun(next, now);
  if (next.next_run_at === null && !next.paused) throw invalid(next.rrule ? 'This rule has no more runs' : 'runOnceAt is in the past');
  // Only what this edit decides: a cron run may have written last_run_at and last_status since the row was read.
  const { title, template: tpl, rrule, run_once_at, timezone, paused, updated_at, rule_anchor_at, next_run_at } = next;
  await core.batch(p)
    .add(core.k.updateTable('schedules').set({ title, template: tpl, rrule, run_once_at, timezone, paused, updated_at, rule_anchor_at, next_run_at }).where('id', '=', s.id))
    .event('schedule_updated', null, { scheduleId: s.id, projectId: projectOf(next) || undefined }).commit();
  return (await toViews(core, p.workspaceId, [next]))[0]!;
}

export async function deleteSchedule(core: Core, p: Principal, raw: z.input<typeof scheduleIdInput>): Promise<void> {
  const input = scheduleIdInput.parse(raw);
  requireScheduleWrite(p);
  await core.checkQuota(p);
  const s = await load(core, p, input.scheduleId);
  assertCanChange(p, s);
  await core.batch(p).add(core.k.updateTable('schedules').set({ deleted_at: core.now() }).where('id', '=', s.id)).event('schedule_deleted', null, { scheduleId: s.id, projectId: projectOf(s) || undefined }).commit();
}

/**
 * last_status for a run that threw, or null when another invocation already made this run: its schedule_runs row is
 * written in the same batch as the task, so that run succeeded. People and agents read last_status: no internal error text.
 */
function failureStatus(e: unknown): string | null {
  if (e instanceof HelmspaceError && e.details?.table === 'schedule_runs') return null;
  return `failed: ${e instanceof HelmspaceError ? e.message : 'internal error'}`.slice(0, 300);
}

/** Records a run and links its task. With `next`, also moves the regular schedule on. */
function markRun(core: Core, s: SchedulesTable, run: { at: number; status: string; taskId?: string; next?: number | null }) {
  const link = run.taskId
    ? [core.k.updateTable('schedule_runs').set({ task_id: run.taskId }).where('schedule_id', '=', s.id).where('run_at', '=', run.at).compile()]
    : [];
  const mark = core.k.updateTable('schedules')
    .set({ last_run_at: run.at, last_status: run.status, ...(run.next === undefined ? {} : { next_run_at: run.next }) })
    .where('id', '=', s.id)
    // An overlapping cron invocation may have moved it on already.
    .$if(run.next !== undefined, (q) => q.where('next_run_at', '=', s.next_run_at));
  return core.db.batch([...link, mark.compile()]);
}

/** Creates the task for a schedule right now, without changing its next run. */
export async function runScheduleNow(core: Core, p: Principal, raw: z.input<typeof scheduleIdInput>) {
  const input = scheduleIdInput.parse(raw);
  requireScheduleWrite(p);
  // The run is made as the system, which no quota meters, so the caller's own quota counts it.
  await core.checkQuota(p);
  const s = await load(core, p, input.scheduleId);
  assertCanChange(p, s);
  const at = core.now();
  let task: Awaited<ReturnType<typeof runOne>>;
  try {
    task = await runOne(core, await systemPrincipal(core, s.workspace_id), s, at);
  } catch (e) {
    // Recorded like a scheduled run, and the caller still sees the error.
    const status = failureStatus(e);
    if (status) await markRun(core, s, { at, status });
    throw e;
  }
  await markRun(core, s, { at, status: 'ok', taskId: task.id });
  return task;
}

async function systemPrincipal(core: Core, workspaceId: string): Promise<Principal> {
  // The setup's "Schedule" actor; a workspace has other system actors too (the one starter tasks come from).
  const actor = await core.k.selectFrom('actors').select(['id', 'display_name']).where('workspace_id', '=', workspaceId).where('kind', '=', 'system')
    .where('display_name', '=', 'Schedule').executeTakeFirstOrThrow();
  return { workspaceId, actorId: actor.id, kind: 'system', displayName: actor.display_name, role: 'admin', scopes: [...SCOPES] };
}

function addDays(isoToday: string, days: number): string {
  const d = new Date(`${isoToday}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Creates one run's task. The schedule_runs row goes first in the same batch, so an
 * overlapping cron invocation fails on the unique key and creates nothing.
 */
async function runOne(core: Core, system: Principal, s: SchedulesTable, runAt: number) {
  const t = parseJson<Template>(s.template, {});
  const today = toWall(runAt, s.timezone).toISOString().slice(0, 10);
  return createTask(core, system, {
    title: s.title,
    description: t.description,
    priority: t.priority,
    projectId: t.projectId,
    labels: t.labels,
    assigneeIds: t.assigneeIds,
    criteria: t.criteria,
    ...(t.dueInDays !== undefined ? { dueDate: addDays(today, t.dueInDays) } : {}),
  }, {
    scheduleId: s.id,
    before: (b) => {
      b.add(core.k.insertInto('schedule_runs').values({ schedule_id: s.id, run_at: runAt, task_id: null }));
    },
  });
}

/** Cron entry: runs every due schedule once. Missed runs collapse into a single catch-up run. */
export async function runDueSchedules(core: Core, limit = 25): Promise<{ ran: number; failed: number }> {
  const now = core.now();
  const due = await core.k.selectFrom('schedules').selectAll().where('paused', '=', 0).where('deleted_at', 'is', null)
    .where('next_run_at', 'is not', null).where('next_run_at', '<=', now).orderBy('next_run_at').limit(limit).execute();
  const systems = new Map<string, Principal>();
  let ran = 0;
  let failed = 0;
  for (const s of due) {
    const at = s.next_run_at!;
    let status = 'ok';
    let taskId: string | undefined;
    try {
      let system = systems.get(s.workspace_id);
      if (!system) systems.set(s.workspace_id, (system = await systemPrincipal(core, s.workspace_id)));
      taskId = (await runOne(core, system, s, at)).id;
      ran++;
    } catch (e) {
      const failure = failureStatus(e);
      if (failure) {
        if (!(e instanceof HelmspaceError)) console.error('schedule run failed', s.id, e);
        status = failure;
        failed++;
      }
    }
    try {
      // Always strictly after the run just handled, even if the clock is behind it.
      await markRun(core, s, { at, status, taskId, next: nextRun(s, Math.max(now, at)) });
    } catch (e) {
      console.error('schedule bookkeeping failed', s.id, e);
    }
  }
  return { ran, failed };
}
