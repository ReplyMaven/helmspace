import { useEffect, useLayoutEffect, useState } from 'react';
import { ApiError, type ActorRef, type Role, type TaskStatus, type WorkspaceInfo } from './api';

/** A list's groups, top to bottom: the parked work below the live work, closed work last. */
export const STATUS_ORDER: TaskStatus[] = ['in_progress', 'needs_attention', 'todo', 'blocked', 'backlog', 'done', 'canceled'];
/** The status menu, numbered 1–7: Backlog joins last, so the keys people know (5 Done, 6 Canceled) stay. */
export const STATUS_MENU: TaskStatus[] = ['in_progress', 'needs_attention', 'todo', 'blocked', 'done', 'canceled', 'backlog'];

export const STATUS: Record<TaskStatus, { label: string; color: string; chip: string }> = {
  backlog: { label: 'Backlog', color: 'var(--text-4)', chip: 'var(--text-4)' },
  in_progress: { label: 'In progress', color: 'var(--running)', chip: 'var(--running-text)' },
  needs_attention: { label: 'Needs attention', color: 'var(--attention)', chip: 'var(--attention-text)' },
  todo: { label: 'Queued', color: 'var(--text-4)', chip: 'var(--text-3)' },
  blocked: { label: 'Blocked', color: 'var(--blocked)', chip: 'var(--blocked-text)' },
  done: { label: 'Done', color: 'var(--done)', chip: 'var(--text-3)' },
  canceled: { label: 'Canceled', color: 'var(--text-5)', chip: 'var(--text-4)' },
};

/** Whether an agent is on a task: its in-progress status then reads Running, else Doing. */
export const agentOn = (assignees: ActorRef[] | undefined) => !!assignees?.some((a) => a.kind === 'agent');

/** A task's status in words. In progress is Running while an agent is on it, Doing while only people are; without assignees (a list's group, a menu), In progress. */
export function statusLabel(status: TaskStatus, assignees?: ActorRef[]): string {
  if (status !== 'in_progress' || !assignees) return STATUS[status].label;
  return agentOn(assignees) ? 'Running' : 'Doing';
}

/** Stored values: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export const PRIORITIES = [
  { value: 1, label: 'Urgent', bars: 0 },
  { value: 2, label: 'High', bars: 3 },
  { value: 3, label: 'Medium', bars: 2 },
  { value: 4, label: 'Low', bars: 1 },
  { value: 0, label: 'No priority', bars: 0 },
] as const;
export const priorityMeta = (p: number) => PRIORITIES.find((x) => x.value === p) ?? PRIORITIES[4];

/** Done and canceled: the task is finished, so its due date and what is urgent about it no longer count. */
export const isClosed = (status: string) => status === 'done' || status === 'canceled';

export type TaskSort = 'urgency' | 'due' | 'priority' | 'created' | 'updated';
type Sortable = { status: string; dueDate: string | null; priority: number; sortKey: string; createdAt: number; updatedAt: number; completedAt: number | null };
type Compare = (a: Sortable, b: Sortable) => number;

// Soonest first; a task with no due date comes after every dated one.
const byDue: Compare = (a, b) => {
  if (!a.dueDate || !b.dueDate) return Number(!a.dueDate) - Number(!b.dueDate);
  return a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0;
};
// In the order of PRIORITIES: urgent first, no priority last.
const priorityRank = (p: number) => PRIORITIES.findIndex((x) => x.value === p);
const byPriority: Compare = (a, b) => priorityRank(a.priority) - priorityRank(b.priority);
// The order the list was given: newest first, unless someone moved the task (a higher key sits higher).
const byOrder: Compare = (a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0);
const byCreated: Compare = (a, b) => b.createdAt - a.createdAt;
const byUpdated: Compare = (a, b) => b.updatedAt - a.updatedAt;
// A canceled task has no finished time: it goes by its last change.
const byFinished: Compare = (a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt);

/** The sorts a list offers, in menu order. Each compares in turn until two tasks differ; tasks that tie keep the order they were given. */
const SORTS: Record<TaskSort, { label: string; hint?: string; by: Compare[] }> = {
  urgency: { label: 'Urgency', hint: 'Due date, then priority', by: [byDue, byPriority, byOrder] },
  due: { label: 'Due date', by: [byDue, byOrder] },
  priority: { label: 'Priority', by: [byPriority, byOrder] },
  created: { label: 'Created', by: [byCreated] },
  updated: { label: 'Last updated', by: [byUpdated] },
};
export const TASK_SORTS = (Object.keys(SORTS) as TaskSort[]).map((id) => ({ id, label: SORTS[id].label, hint: SORTS[id].hint }));

/**
 * One group's rows in the order asked for. Each task is placed by its own properties, never its sub-tasks'.
 * Finished tasks show no due date, so by urgency or due date they list what was finished last.
 */
export function sortTasks<T extends Sortable>(rows: T[], sort: TaskSort): T[] {
  const finished = (sort === 'urgency' || sort === 'due') && rows.every((r) => isClosed(r.status));
  const by = finished ? [byFinished] : SORTS[sort].by;
  return [...rows].sort((a, b) => {
    for (const compare of by) {
      const d = compare(a, b);
      if (d) return d;
    }
    return 0;
  });
}

export const APP_NAMES: Record<string, string> = { claude: 'Claude', grokbot: 'Grok Bot', muse: 'Muse', dots: 'Dots', other: 'Other app', github: 'GitHub' };

export const APP_LOGOS: Record<string, { src: string; filter?: string }> = {
  claude: { src: '/logos/claude.svg' },
  grokbot: { src: '/logos/grok.svg', filter: 'invert(1)' },
  muse: { src: '/logos/muse.svg' },
  // dots is OpenAI's agent inside ChatGPT, so it wears ChatGPT's mark.
  dots: { src: '/logos/chatgpt.svg', filter: 'invert(1)' },
  // Not an agent: the workspace's GitHub connection, in the threads of tasks with linked pull requests.
  github: { src: '/logos/github.svg', filter: 'invert(1)' },
};

export const isAdmin = (role: Role) => role === 'owner' || role === 'admin';
export const canConnectAgents = (info: WorkspaceInfo) => info.settings.membersCanConnectAgents || isAdmin(info.you.role);

/** The readable part of an error. Validation errors carry the field's own message ("Enter a domain like company.com"). */
export function errorMessage(e: unknown, fallback = 'Could not reach Helmspace. Check your connection and try again.'): string {
  if (!(e instanceof ApiError)) return fallback;
  const issues = (e.details as { issues?: { message?: string }[] } | undefined)?.issues;
  return issues?.find((i) => i.message && !/^(Invalid|Required|Expected)/.test(i.message))?.message ?? e.message;
}

/** The copy command is the fallback: the Clipboard API is missing on plain http and refused without focus. */
export async function copyText(text: string): Promise<boolean> {
  if (await navigator.clipboard?.writeText(text).then(() => true, () => false)) return true;
  const prev = document.activeElement as HTMLElement | null;
  const el = document.createElement('textarea');
  el.value = text;
  el.readOnly = true;
  el.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  document.body.appendChild(el);
  el.select();
  const ok = document.execCommand('copy');
  el.remove();
  prev?.focus();
  return ok;
}

/** A link from data, only if it is a web address: a `javascript:` or `data:` one must never be clickable. */
export const webUrl = (url: unknown): string | undefined => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : undefined);

/** An idempotency key. randomUUID exists only in secure contexts. */
export const newKey = () => (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * A value just saved, shown instead of the server's until the server has it, so the old value never flashes back in
 * between. Gives up 4 s after the save settles, so a failed save shows the server's value again.
 */
/** Grows a textarea with its text, and again when the column narrows and the text wraps onto more lines. */
export function useFitHeight(el: { current: HTMLTextAreaElement | null }, ...deps: unknown[]) {
  useLayoutEffect(() => {
    const t = el.current;
    if (!t) return;
    // Plus the border, for a field that has one: the height includes it, scrollHeight does not.
    const fit = () => { t.style.height = 'auto'; t.style.height = `${t.scrollHeight + t.offsetHeight - t.clientHeight}px`; };
    fit();
    let width = t.clientWidth;
    const ro = new ResizeObserver(() => { if (t.clientWidth !== width) { width = t.clientWidth; fit(); } });
    ro.observe(t);
    return () => ro.disconnect();
  }, [el, ...deps]);
}

/** Where styles.css lays the app out for a phone. */
export const PHONE = '(max-width: 760px)';

/** Whether a media query matches, kept current as the window changes. */
export function useMedia(query: string) {
  const [match, setMatch] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setMatch(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

export function usePending<T>(server: T, same: (a: T, b: T) => boolean = Object.is) {
  const [pending, setPending] = useState<{ value: T; settled: boolean } | null>(null);
  const caughtUp = pending !== null && same(pending.value, server);
  useEffect(() => {
    if (caughtUp) setPending(null);
  }, [caughtUp]);
  useEffect(() => {
    if (!pending?.settled) return;
    const t = window.setTimeout(() => setPending(null), 4000);
    return () => window.clearTimeout(t);
  }, [pending]);
  const hold = (value: T, saving: Promise<unknown>) => {
    const entry = { value, settled: false };
    setPending(entry);
    void saving.finally(() => setPending((cur) => (cur === entry ? { value, settled: true } : cur)));
  };
  return [pending && !caughtUp ? pending.value : server, hold] as const;
}

export { markColor as personColor } from '@helmspace/core/marks';

/** One letter for a one-word name ("Olivia" → "O"), first and last initials otherwise ("Dana Lee" → "DL"). */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  // Array.from keeps a leading emoji or accented letter whole.
  const first = (w: string) => Array.from(w)[0] ?? '';
  if (parts.length === 0) return '?';
  if (parts.length === 1) return first(parts[0]!).toUpperCase();
  return (first(parts[0]!) + first(parts[parts.length - 1]!)).toUpperCase();
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether an agent's own name already says whose it is ("Daniel's Claude", "Daniel Lee’s helper", "James' Claude"):
 * people often name their agent that way, and the owner must not be named twice.
 */
export function namesOwner(agentName: string, ownerName: string): boolean {
  const names = [...new Set([ownerName.trim(), firstName(ownerName)])].filter(Boolean);
  return names.some((n) => new RegExp(`^${escapeRe(n)}(?:['’]s?|s)\\s`, 'iu').test(agentName.trim()));
}

/**
 * Agents work for a person, so someone else's agent reads as "Sam's Claude"; your own stays "Claude".
 * `subjectId` drops the possessive when that person is already named ("Sam Ortiz assigned Claude").
 */
export function actorName(a: ActorRef | null | undefined, meId?: string, all?: Map<string, ActorRef>, subjectId?: string): string {
  if (!a) return 'Someone';
  if (a.id === meId) return 'You';
  if (a.kind === 'agent' && a.ownerId && all && a.ownerId !== meId && a.ownerId !== subjectId) {
    const owner = all.get(a.ownerId);
    if (owner && !namesOwner(a.name, owner.name)) return `${firstName(owner.name)}'s ${a.name}`;
  }
  return a.name;
}

/** An assignee as people see it: a person, with the agents of theirs on the task. */
export interface AssigneeUnit { key: string; person: ActorRef | null; agents: ActorRef[]; personAssigned: boolean }

/** Each agent joins its owner, assigned or not. Keeps assignment order. */
export function assigneeUnits(assignees: ActorRef[], all: Map<string, ActorRef>): AssigneeUnit[] {
  const units = new Map<string, AssigneeUnit & { at: number }>();
  assignees.forEach((a, i) => {
    if (a.kind === 'agent') return;
    units.set(a.id, { key: a.id, person: a, agents: [], personAssigned: true, at: i });
  });
  assignees.forEach((a, i) => {
    if (a.kind !== 'agent') return;
    const key = a.ownerId ?? a.id;
    const u = units.get(key);
    if (u) { u.agents.push(a); u.at = Math.min(u.at, i); }
    else units.set(key, { key, person: a.ownerId ? all.get(a.ownerId) ?? null : null, agents: [a], personAssigned: false, at: i });
  });
  return [...units.values()].sort((x, y) => x.at - y.at).map(({ at: _, ...u }) => u);
}

/** Whose an agent is: "Your", "Sam Ortiz’s". */
export function ownerOf(person: ActorRef, meId?: string): string {
  return person.id === meId ? 'Your' : `${person.name}’s`;
}

/**
 * "Your" or "Sam Ortiz’s" in front of a person's agents, when only the agents are on the task; null when the first
 * agent's own name already says whose it is.
 */
export function ownedPrefix(person: ActorRef, agents: ActorRef[], meId?: string): string | null {
  return agents[0] && namesOwner(agents[0].name, person.name) ? null : ownerOf(person, meId);
}

function ownedLabel(person: ActorRef, agents: ActorRef[], meId?: string): string | null {
  const prefix = ownedPrefix(person, agents, meId);
  return prefix ? `${prefix} ${joinNames(agents.map((a) => a.name))}` : null;
}

/** "Sam Ortiz with Claude" (both assigned), "Your Claude" or "Sam Ortiz’s Claude" (only the agent), "Dana Lee". */
export function unitLabel(u: AssigneeUnit, meId?: string): string {
  const agents = joinNames(u.agents.map((a) => a.name));
  if (!u.person) return agents;
  if (!u.personAssigned) return ownedLabel(u.person, u.agents, meId) ?? agents;
  const person = u.person.id === meId ? 'You' : u.person.name;
  return agents ? `${person} with ${agents}` : person;
}

/** "1m", "4h", "2d", "3w" */
/** Who a chip names: the one assignee (a person with their agents counts as one), or how many. */
export function assigneeSummary(actors: ActorRef[], all: Map<string, ActorRef>, meId?: string): string {
  const units = assigneeUnits(actors, all);
  if (!units.length) return 'Unassigned';
  return units.length === 1 ? unitLabel(units[0]!, meId) : `${units.length} assignees`;
}

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  const w = Math.round(d / 7);
  if (w < 9) return `${w}w`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "3h ago", "Mon", "Mar 2" */
export function when(ms: number, now = Date.now()): string {
  const m = Math.floor((now - ms) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  if (h < 6 * 24) return new Date(ms).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(new Date(ms).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}

/** For a `title`: the exact moment behind a relative time. */
export const fullTime = (ms: number) => new Date(ms).toLocaleString();

/** "Mar 30", or "Mar 30, 2027" outside the current year. */
export function shortDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y!, m! - 1, d!);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(y !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}

export function fileSize(n: number | null): string {
  if (n === null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Stored as @[actor:<id>]; shown as @Name. */
export const MENTION = /@\[actor:([A-Za-z0-9-]+)\]/g;

export function mentionsToNames(body: string, actors: Map<string, ActorRef>): string {
  return body.replace(MENTION, (_, id: string) => `@${actors.get(id)?.name ?? 'someone'}`);
}

/** Markdown as one line of plain text, for previews: no markers, links and images as their text, code kept. */
export function plainText(md: string): string {
  return md
    .replace(/^\s*```.*$/gm, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, ' ')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/(^|\W)_(?=\S)([^_\n]*?\S)_(?=\W|$)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const DAY_NAMES: Record<string, string> = { MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday' };

function ordinal(n: number): string {
  if (n === -1) return 'last day';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

export function parseRule(rrule: string): Record<string, string> {
  return Object.fromEntries(rrule.replace(/^RRULE:/, '').split(';').filter(Boolean).map((part) => {
    const [k, v] = part.split('=');
    return [k!.toUpperCase(), v ?? ''];
  }));
}

function time(o: Record<string, string>): string {
  if (o.BYHOUR === undefined) return '';
  const h = Number(o.BYHOUR.split(',')[0]);
  const m = Number((o.BYMINUTE ?? '0').split(',')[0]);
  return ` at ${h}:${String(m).padStart(2, '0')}`;
}

/** Plain-language summary of the RRULEs the app creates; anything else falls back to the rule itself. */
export function describeRule(rrule: string): string {
  const o = parseRule(rrule);
  const interval = Number(o.INTERVAL ?? '1');
  const t = time(o);
  switch (o.FREQ) {
    case 'HOURLY':
      return interval === 1 ? 'Every hour' : `Every ${interval} hours`;
    case 'DAILY':
      return (interval === 1 ? 'Every day' : `Every ${interval} days`) + t;
    case 'WEEKLY': {
      const days = (o.BYDAY ?? '').split(',').filter(Boolean);
      const weekdays = ['MO', 'TU', 'WE', 'TH', 'FR'];
      if (days.length === 5 && weekdays.every((d) => days.includes(d))) return `Every weekday${t}`;
      const names = days.map((d) => DAY_NAMES[d] ?? d);
      const every = interval === 1 ? 'Every' : interval === 2 ? 'Every other' : `Every ${interval} weeks on`;
      return `${every} ${names.length ? joinNames(names) : 'week'}${t}`;
    }
    case 'MONTHLY': {
      const day = Number(o.BYMONTHDAY ?? '1');
      const every = interval === 1 ? 'of every month' : `every ${interval} months`;
      return `${ordinal(day)[0]?.toUpperCase()}${ordinal(day).slice(1)} ${every}${t}`;
    }
    case 'YEARLY':
      return `Every year${t}`;
    default:
      return rrule;
  }
}

export const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** The instant when the wall-clock date and time happen in a time zone. */
export function zonedTime(date: string, time: string, tz: string): number {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const target = Date.UTC(y!, mo! - 1, d!, h!, mi!);
  const wall = (ms: number) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
    return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  };
  // A few rounds settle it, DST shifts included.
  let guess = target;
  for (let i = 0; i < 3; i++) guess = target - (wall(guess) - guess);
  return guess;
}

/** Wall-clock date and time of an instant in a time zone, for form fields. */
export function wallParts(ms: number, tz: string): { date: string; time: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** "Helmspace" → HEL, "Acme Marketing" → AM: a first guess at the task prefix, editable until it fits. */
export function prefixFor(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter(Boolean);
  const guess = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 4) : (words[0] ?? '').slice(0, 3);
  return guess.length >= 2 ? guess : 'WS';
}
