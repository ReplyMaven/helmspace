import { describe, expect, it } from 'vitest';
import { sortTasks, TASK_SORTS, type TaskSort } from '../src/lib';

type Row = { id: string; status: string; dueDate: string | null; priority: number; sortKey: string; createdAt: number; updatedAt: number; completedAt: number | null };
// A task's place in the given order starts as its creation time: a newer task has a higher key and sits higher.
const key = (n: number) => String(n).padStart(4, '0');
const row = (id: string, dueDate: string | null, priority: number, createdAt: number, updatedAt = createdAt): Row =>
  ({ id, status: 'todo', dueDate, priority, sortKey: key(createdAt), createdAt, updatedAt, completedAt: null });
const order = (rows: Row[], by: TaskSort) => sortTasks(rows, by).map((r) => r.id);

// Priority: 1 urgent, 2 high, 3 medium, 4 low, 0 none.
const rows = [
  row('undated-urgent', null, 1, 10, 90),
  row('late-low', '2026-12-04', 4, 20, 30),
  row('soon-none', '2026-12-09', 0, 40, 80),
  row('soon-urgent', '2026-12-09', 1, 30, 20),
  row('undated-none', null, 0, 50, 10),
  row('far-high', '2026-12-18', 2, 60, 70),
];

describe('task sort', () => {
  it('urgency is the due date, then the priority; tasks with no due date come after dated ones', () => {
    expect(order(rows, 'urgency')).toEqual(['late-low', 'soon-urgent', 'soon-none', 'far-high', 'undated-urgent', 'undated-none']);
  });

  it('tasks that tie keep the order they were given: newest first, unless one was moved', () => {
    const older = row('older', null, 0, 10);
    const newer = row('newer', null, 0, 20);
    for (const by of ['urgency', 'due', 'priority'] as const) expect(order([older, newer], by), by).toEqual(['newer', 'older']);
    const moved = { ...older, id: 'moved-up', sortKey: key(30) };
    for (const by of ['urgency', 'due', 'priority'] as const) expect(order([newer, moved], by), by).toEqual(['moved-up', 'newer']);
    // Created goes by when the task was made, wherever it was moved to.
    expect(order([newer, moved], 'created')).toEqual(['newer', 'moved-up']);
  });

  it('due date ignores the priority', () => {
    expect(order(rows, 'due')).toEqual(['late-low', 'soon-none', 'soon-urgent', 'far-high', 'undated-none', 'undated-urgent']);
  });

  it('priority runs urgent to low, then tasks with none', () => {
    expect(order(rows, 'priority')).toEqual(['soon-urgent', 'undated-urgent', 'far-high', 'late-low', 'undated-none', 'soon-none']);
  });

  it('created and last updated are newest first', () => {
    expect(order(rows, 'created')).toEqual(['far-high', 'undated-none', 'soon-none', 'soon-urgent', 'late-low', 'undated-urgent']);
    expect(order(rows, 'updated')).toEqual(['undated-urgent', 'soon-none', 'far-high', 'late-low', 'soon-urgent', 'undated-none']);
  });

  it('finished tasks go by what was finished last under urgency and due date; a canceled one by its last change', () => {
    const done = (id: string, completedAt: number | null, updatedAt: number, priority = 0): Row =>
      ({ id, status: completedAt ? 'done' : 'canceled', dueDate: '2026-12-01', priority, sortKey: key(1), createdAt: 1, updatedAt, completedAt });
    // "edited-later" was finished first and edited since: it stays below the task finished after it.
    const closed = [done('edited-later', 100, 900, 4), done('finished-last', 300, 300), done('canceled', null, 200, 1)];
    expect(order(closed, 'urgency')).toEqual(['finished-last', 'canceled', 'edited-later']);
    expect(order(closed, 'due')).toEqual(['finished-last', 'canceled', 'edited-later']);
    // The other sorts apply to finished tasks as they do to open ones.
    expect(order(closed, 'priority')).toEqual(['canceled', 'edited-later', 'finished-last']);
    expect(order(closed, 'updated')).toEqual(['edited-later', 'finished-last', 'canceled']);
  });

  it('keeps the order it was given for tasks that tie, and leaves the list as it was', () => {
    const same = [row('first', null, 0, 5), row('second', null, 0, 5)];
    expect(order(same, 'urgency')).toEqual(['first', 'second']);
    const before = rows.map((r) => r.id);
    sortTasks(rows, 'urgency');
    expect(rows.map((r) => r.id)).toEqual(before);
  });

  it('lists the sorts in menu order, urgency first', () => {
    expect(TASK_SORTS.map((s) => s.id)).toEqual(['urgency', 'due', 'priority', 'created', 'updated']);
  });
});
