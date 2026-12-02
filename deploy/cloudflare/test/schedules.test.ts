import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { schedules } from '@helmspace/core';
import { advance, bootstrap, call, connectAgent, ok, runScheduled, setNow, signIn, T0 } from './helpers';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

describe('schedule math', () => {
  const created = Date.UTC(2026, 2, 1, 12, 0); // 1 Mar 2026

  it('runs weekly at local time across a DST change', () => {
    const s = { rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=0;BYSECOND=0', run_once_at: null, timezone: 'America/New_York', rule_anchor_at: created };
    // US DST starts Sun 8 Mar 2026. 8:00 local is 13:00 UTC before and 12:00 UTC after.
    const first = schedules.nextRun(s, created)!;
    expect(at(first)).toBe('2026-03-02T13:00:00.000Z');
    expect(at(schedules.nextRun(s, first))).toBe('2026-03-09T12:00:00.000Z');
  });

  it('moves a time that does not exist forward, and never repeats a time that happens twice', () => {
    const berlin = { rrule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=30', run_once_at: null, timezone: 'Europe/Berlin', rule_anchor_at: Date.UTC(2026, 2, 27, 12) };
    // Clocks go from 02:00 to 03:00 on 29 Mar 2026: 02:30 does not exist, so it runs at 03:30 CEST (01:30 UTC).
    const gap = schedules.nextRun(berlin, Date.UTC(2026, 2, 28, 12))!;
    expect(at(gap)).toBe('2026-03-29T01:30:00.000Z');
    // And the next one is the next day, not the same instant again.
    expect(at(schedules.nextRun(berlin, gap))).toBe('2026-03-30T00:30:00.000Z');
    // New York: 01:30 happens twice on 1 Nov 2026. Run once, at the first.
    const ny = { rrule: 'FREQ=DAILY;BYHOUR=1;BYMINUTE=30', run_once_at: null, timezone: 'America/New_York', rule_anchor_at: Date.UTC(2026, 9, 30, 12) };
    const first = schedules.nextRun(ny, Date.UTC(2026, 9, 31, 12))!;
    expect(at(first)).toBe('2026-11-01T05:30:00.000Z');
    expect(at(schedules.nextRun(ny, first))).toBe('2026-11-02T06:30:00.000Z');
    // Sydney springs forward on 4 Oct 2026: 02:15 does not exist, so it runs at 03:15 AEDT, then 02:15 AEDT.
    const syd = { rrule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=15', run_once_at: null, timezone: 'Australia/Sydney', rule_anchor_at: Date.UTC(2026, 9, 1) };
    const s1 = schedules.nextRun(syd, Date.UTC(2026, 9, 3, 12))!;
    expect(at(s1)).toBe('2026-10-03T16:15:00.000Z');
    expect(at(schedules.nextRun(syd, s1))).toBe('2026-10-04T15:15:00.000Z');
  });

  it('reads UNTIL in UTC as a real instant', () => {
    const s = { rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;UNTIL=20260310T150000Z', run_once_at: null, timezone: 'America/Los_Angeles', rule_anchor_at: Date.UTC(2026, 2, 1) };
    // 09:00 PDT on 10 Mar is 16:00 UTC, after UNTIL: the last run is 9 Mar.
    expect(at(schedules.nextRun(s, Date.UTC(2026, 2, 9, 12)))).toBe('2026-03-09T16:00:00.000Z');
    expect(schedules.nextRun(s, Date.UTC(2026, 2, 9, 17))).toBeNull();
  });

  it('handles one-time schedules and end of rules', () => {
    const once = { rrule: null, run_once_at: Date.UTC(2026, 3, 3, 9), timezone: 'UTC', rule_anchor_at: created };
    expect(schedules.nextRun(once, created)).toBe(Date.UTC(2026, 3, 3, 9));
    expect(schedules.nextRun(once, Date.UTC(2026, 3, 3, 9))).toBeNull();
    // Twice, counted from the anchor (13:00 in Berlin): the next two mornings at 09:00 CET.
    const twice = { rrule: 'FREQ=DAILY;COUNT=2;BYHOUR=9;BYMINUTE=0;BYSECOND=0', run_once_at: null, timezone: 'Europe/Berlin', rule_anchor_at: created };
    const a = schedules.nextRun(twice, created)!;
    const b = schedules.nextRun(twice, a)!;
    expect([at(a), at(b)]).toEqual(['2026-03-02T08:00:00.000Z', '2026-03-03T08:00:00.000Z']);
    expect(schedules.nextRun(twice, b)).toBeNull();
  });
});

// T0 is Monday 1 Jun 2026, 12:00 UTC. Every test below runs on that fixed clock.
describe('scheduled tasks', () => {
  it('creates a task when due, once, assigned to the template assignees', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Trend watch', 'grokbot');
    const s = await ok(`/api/w/${ws}/schedules`, {
      token: owner,
      body: { title: 'Weekly trend report', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=0', timezone: 'UTC', template: { assigneeIds: [agent.actorId], labels: ['research'], dueInDays: 2 } },
    });
    const due = Date.UTC(2026, 5, 8, 8);
    expect(s.nextRunAt).toBe(due);

    // Not due yet: nothing happens.
    setNow(due - 1);
    await runScheduled();
    expect((await ok(`/api/w/${ws}/tasks?assignee=${agent.actorId}`, { token: owner })).tasks).toEqual([]);

    setNow(due);
    await Promise.all([runScheduled(), runScheduled()]); // overlapping cron invocations must not double-create
    const list = await ok(`/api/w/${ws}/tasks?assignee=${agent.actorId}`, { token: owner });
    expect(list.tasks).toHaveLength(1);
    expect(list.tasks[0]).toMatchObject({ title: 'Weekly trend report', dueDate: '2026-06-10' });
    expect(list.tasks[0].labels.map((l: any) => l.name)).toEqual(['research']);

    const after = (await ok(`/api/w/${ws}/schedules`, { token: owner }))[0];
    expect(after).toMatchObject({ lastStatus: 'ok', lastRunAt: due, nextRunAt: due + 7 * DAY, lastTask: { ref: list.tasks[0].ref } });
    await runScheduled();
    expect((await ok(`/api/w/${ws}/tasks?assignee=${agent.actorId}`, { token: owner })).tasks).toHaveLength(1);

    const detail = await ok(`/api/w/${ws}/tasks/${list.tasks[0].id}`, { token: owner });
    expect(detail.createdBy.kind).toBe('system');
    expect(detail.scheduleId).toBe(s.id);
  });

  it('records a failed run and keeps going when the assignee is gone', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    // No BYHOUR: daily at the time it was created.
    const s = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Newsletter draft', rrule: 'FREQ=DAILY', template: { assigneeIds: [agent.actorId] } } });
    expect(s.nextRunAt).toBe(T0 + DAY);
    await ok(`/api/w/${ws}/agents/${agent.agentId}`, { method: 'DELETE', token: owner });
    setNow(T0 + DAY);
    await runScheduled();
    const after = (await ok(`/api/w/${ws}/schedules`, { token: owner }))[0];
    expect(after.lastStatus).toMatch(/^failed: /);
    expect(after).toMatchObject({ lastRunAt: T0 + DAY, nextRunAt: T0 + 2 * DAY, lastTask: null });
    expect((await ok(`/api/w/${ws}/tasks?status=all`, { token: owner })).tasks).toEqual([]);
  });

  it('runs on demand without moving the regular next run, and pausing clears it', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    const s = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Digest', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0', timezone: 'UTC' } });
    expect(s).toMatchObject({ lastRunAt: null, nextRunAt: Date.UTC(2026, 5, 8, 9) });
    advance(5 * 60_000);
    const t = await ok(`/api/w/${ws}/schedules/${s.id}/run`, { method: 'POST', token: owner });
    expect(t.title).toBe('Digest');
    const after = (await ok(`/api/w/${ws}/schedules`, { token: owner }))[0];
    expect(after).toMatchObject({ lastRunAt: T0 + 5 * 60_000, lastStatus: 'ok', nextRunAt: s.nextRunAt, lastTask: { ref: t.ref } });
    const runs = await env.DB.prepare('SELECT run_at, task_id FROM schedule_runs WHERE schedule_id = ?').bind(s.id).all();
    expect(runs.results).toEqual([{ run_at: T0 + 5 * 60_000, task_id: t.id }]);
    // Saving answers with the same view as the list.
    const edited = await ok(`/api/w/${ws}/schedules/${s.id}`, { method: 'PATCH', token: owner, body: { title: 'Weekly digest' } });
    expect(edited.lastTask).toEqual(after.lastTask);
    const paused = await ok(`/api/w/${ws}/schedules/${s.id}`, { method: 'PATCH', token: owner, body: { paused: true } });
    expect(paused).toMatchObject({ paused: true, nextRunAt: null });
  });

  it("saves 'me' as the person who saved it, so runs assign them", async () => {
    setNow(T0);
    const { ws, owner, ownerActorId } = await bootstrap();
    const s = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Standup notes', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', template: { assigneeIds: ['me'] } } });
    expect(s.template.assigneeIds).toEqual([ownerActorId]);
    setNow(s.nextRunAt);
    await runScheduled();
    expect((await ok(`/api/w/${ws}/schedules`, { token: owner }))[0].lastStatus).toBe('ok');
    const tasks = (await ok(`/api/w/${ws}/tasks?assignee=${ownerActorId}`, { token: owner })).tasks;
    expect(tasks.map((t: any) => t.title)).toEqual(['Standup notes']);
  });

  it('counts COUNT and INTERVAL from the latest rule edit', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    const s = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Check', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' } });
    const anchor = async () => (await env.DB.prepare('SELECT rule_anchor_at AS a FROM schedules WHERE id = ?').bind(s.id).first<{ a: number }>())!.a;
    expect(await anchor()).toBe(T0);
    const monthAgo = T0 - 30 * DAY;
    await env.DB.prepare('UPDATE schedules SET rule_anchor_at = ? WHERE id = ?').bind(monthAgo, s.id).run();
    // Other edits keep the anchor.
    await ok(`/api/w/${ws}/schedules/${s.id}`, { method: 'PATCH', token: owner, body: { title: 'Daily check' } });
    expect(await anchor()).toBe(monthAgo);
    // Counted from a month ago, all three runs would be over. Counted from this edit, the first is tomorrow morning.
    advance(HOUR);
    const edited = await ok(`/api/w/${ws}/schedules/${s.id}`, { method: 'PATCH', token: owner, body: { rrule: 'FREQ=DAILY;COUNT=3;BYHOUR=9;BYMINUTE=0' } });
    expect(edited.nextRunAt).toBe(Date.UTC(2026, 5, 2, 9));
    expect(await anchor()).toBe(T0 + HOUR);
  });
});

describe('schedule safety', () => {
  it('refuses rules more often than hourly, DTSTART or TZID in the rule, unknown zones, and rrule with runOnceAt', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    for (const body of [
      { rrule: 'FREQ=MINUTELY' },
      { rrule: 'FREQ=HOURLY;BYMINUTE=0,1,2,3' },
      { rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0,30' },
      // Twice a minute apart, once a month.
      { rrule: 'FREQ=MONTHLY;BYMONTHDAY=15;BYHOUR=9;BYMINUTE=0,1' },
      { rrule: 'FREQ=MONTHLY;BYMONTHDAY=15;BYHOUR=9;BYMINUTE=0,1;UNTIL=20271231T000000Z' },
      { rrule: 'DTSTART;TZID=Europe/Berlin:20260101T090000\nRRULE:FREQ=DAILY' },
      { rrule: 'FREQ=DAILY;TZID=Europe/Berlin' },
      { rrule: 'FREQ=DAILY', timezone: 'Mars/Base' },
      { rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', runOnceAt: T0 + DAY },
      // Rules whose search rrule cannot bound: they never match, or name parts that make every step expensive.
      { rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30' },
      { rrule: 'FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=30' },
      { rrule: 'FREQ=MONTHLY;BYDAY=5MO;BYMONTHDAY=1' },
      { rrule: 'FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=30;BYSECOND=0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29' },
      // Every 2 hours from 12:00 never reaches 13:00.
      { rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=13' },
    ]) {
      const r = await call(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'x', ...body } });
      expect([r.status, r.json.error.code], JSON.stringify(body)).toEqual([400, 'invalid']);
    }
    const s = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'ok', rrule: 'FREQ=DAILY;BYHOUR=9,17;BYMINUTE=0' } });
    expect(s.nextRunAt).toBe(Date.UTC(2026, 5, 1, 17));
    expect((await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'even hours', rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=14' } })).nextRunAt).toBe(Date.UTC(2026, 5, 1, 14));
    await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'leap day', rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;BYHOUR=9;BYMINUTE=0' } });
    // Common rules with a single BYSECOND, and the last weekday of the month.
    await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'seconds', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0' } });
    await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'month end', rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;BYHOUR=17;BYMINUTE=0' } });
    const both = await call(`/api/w/${ws}/schedules/${s.id}`, { method: 'PATCH', token: owner, body: { rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', runOnceAt: T0 + DAY } });
    expect(both.status).toBe(400);
    expect((await ok(`/api/w/${ws}/schedules`, { token: owner })).map((x: any) => x.title)).toEqual(expect.arrayContaining(['ok', 'even hours', 'leap day', 'seconds', 'month end']));
  });

  it('refuses a past one-time run when editing instead of silently never running', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    const s = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Once', runOnceAt: T0 + DAY } });
    expect(s.nextRunAt).toBe(T0 + DAY);
    const r = await call(`/api/w/${ws}/schedules/${s.id}`, { method: 'PATCH', token: owner, body: { runOnceAt: T0 - 1000 } });
    expect([r.status, r.json.error.code]).toEqual([400, 'invalid']);
    expect((await ok(`/api/w/${ws}/schedules`, { token: owner }))[0]).toMatchObject({ runOnceAt: T0 + DAY, nextRunAt: T0 + DAY });
  });

  it('moves on when a run was already taken, so a schedule never gets stuck', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    const s = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Daily', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0' } });
    const due = Date.UTC(2026, 5, 2, 9);
    expect(s.nextRunAt).toBe(due);
    // Another invocation already recorded this run.
    await env.DB.prepare('INSERT INTO schedule_runs (schedule_id, run_at, task_id) VALUES (?, ?, NULL)').bind(s.id, due).run();
    setNow(due + 60_000);
    await runScheduled();
    const after = (await ok(`/api/w/${ws}/schedules`, { token: owner }))[0];
    expect(after).toMatchObject({ lastRunAt: due, lastStatus: 'ok', nextRunAt: due + DAY });
    expect((await ok(`/api/w/${ws}/tasks?status=all`, { token: owner })).tasks).toEqual([]);
  });

  it('checks the rule again when only the time zone changes, and not when the same rule is sent again', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    // From 12:00 UTC every 2 hours reaches 14:00; in Chicago (07:00 at the anchor) it never would.
    const s = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Even', rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=14', timezone: 'UTC' } });
    const moved = await call(`/api/w/${ws}/schedules/${s.id}`, { method: 'PATCH', token: owner, body: { timezone: 'America/Chicago' } });
    expect([moved.status, moved.json.error?.code]).toEqual([400, 'invalid']);
    // An hour later the same rule anchored now would fail; sent again unchanged it keeps its anchor and saves.
    advance(HOUR);
    await ok(`/api/w/${ws}/schedules/${s.id}`, { method: 'PATCH', token: owner, body: { title: 'Even hours', rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=14' } });
  });

  it('takes a removed member and the agents they connected off every schedule', async () => {
    setNow(T0);
    const { ws, owner, ownerActorId } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    const sam = await signIn('sam@acme.test', 'Sam Ortiz');
    const samActorId = (await ok(`/api/w/${ws}`, { token: sam })).you.actorId as string;
    const agent = await connectAgent(ws, sam, 'Sam Claude');
    const standup = await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Standup', rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', template: { assigneeIds: [samActorId, 'me'] } } });
    const digest = await ok(`/api/w/${ws}/schedules`, { token: sam, body: { title: 'Digest', rrule: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0', template: { assigneeIds: [agent.actorId] } } });
    const samUserId = ((await ok(`/api/w/${ws}/members`, { token: owner })) as any[]).find((m) => m.actorId === samActorId).id;
    await ok(`/api/w/${ws}/members/${samUserId}`, { method: 'DELETE', token: owner });
    const after = (await ok(`/api/w/${ws}/schedules`, { token: owner })) as any[];
    expect(after.find((x) => x.id === standup.id).template.assigneeIds).toEqual([ownerActorId]);
    expect(after.find((x) => x.id === digest.id).template.assigneeIds).toEqual([]);
  });
});
