/**
 * A task typed as one sentence, its details picked out of the words: the New task form's title and the quick add (SmartTitle).
 *
 *   @Name   assigns a person or agent (@me is you)       #Project  files it in a project
 *   !high   sets the priority (!urgent !high !medium !low, or !1 to !4)    +label  adds a label
 *   today, tomorrow, friday, next week, in 3 days, dec 12, 2026-12-12  set the due date
 *
 * Names with spaces match as typed ("@Grok Bot", "#Launch plan"), longest first. A word that was not meant as a detail
 * is left alone once its chip is removed (`ignored` holds it, lower-cased). A detail starts a word, or follows an
 * opening bracket or quote: "me@example.com" and "C#" stay as they are, "(@Claude)" counts.
 */

import { addDays, isoOf, toDate } from './components/controls/dates';

export type QuickKind = 'assignee' | 'project' | 'priority' | 'label' | 'due';

export interface QuickToken {
  kind: QuickKind;
  start: number;
  end: number;
  /** As typed, lower-cased: how `ignored` names it. */
  key: string;
  /** Actor id, project id, label name, priority (as a string) or due date (YYYY-MM-DD). */
  value: string;
}

export interface QuickContext {
  people: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  labels: { name: string }[];
  /** Your actor id, for @me. */
  you: string;
  /** Today, YYYY-MM-DD, in the browser's time zone. */
  today: string;
  ignored?: ReadonlySet<string>;
}

export interface QuickParse {
  tokens: QuickToken[];
  /** The text without its details, spaces tidied. */
  title: string;
  assigneeIds: string[];
  projectId: string | null;
  priority: number | null;
  labels: string[];
  dueDate: string | null;
}

/** Stored priority values: 1 urgent, 2 high, 3 medium, 4 low. */
export const PRIORITY_WORDS: Record<string, number> = { urgent: 1, high: 2, medium: 3, med: 3, low: 4, 1: 1, 2: 2, 3: 3, 4: 4 };

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/** Where a detail may end: the end, a space, or closing punctuation. */
const END = '(?=$|[\\s,.;:!?)\\]"”])';
/** What may come just before a detail: a space, or an opening bracket or quote. */
const OPEN = /[\s(\["“]/;

/** A real day with a four-digit year ("feb 30" and "0026-01-15" are not), else null. */
const realDate = (y: number, m: number, d: number) => {
  if (y < 1000 || y > 9999) return null;
  const x = new Date(y, m, d);
  return x.getFullYear() === y && x.getMonth() === m && x.getDate() === d ? x : null;
};

/** A due date at the start of `rest`, and how many characters it took. */
function dateAt(rest: string, today: string): { date: string; length: number } | null {
  const t = toDate(today);
  const day = (name: string) => WEEKDAYS.indexOf(name.toLowerCase());
  const nextMonday = addDays(today, ((8 - t.getDay()) % 7) || 7);
  const tries: [RegExp, (m: RegExpExecArray) => string | null][] = [
    [new RegExp(`^(\\d{4})-(\\d{2})-(\\d{2})${END}`), (m) => { const d = realDate(+m[1]!, +m[2]! - 1, +m[3]!); return d ? isoOf(d) : null; }],
    [new RegExp(`^(today|tonight)${END}`, 'i'), () => today],
    [new RegExp(`^tomorrow${END}`, 'i'), () => addDays(today, 1)],
    [new RegExp(`^next week${END}`, 'i'), () => nextMonday],
    // Not "in 2 days ago" (a past, not a due date), nor "in 0 days".
    [new RegExp(`^in ([1-9]\\d{0,2}) (day|days|week|weeks)${END}(?!\\s+ago\\b)`, 'i'), (m) => addDays(today, +m[1]! * (m[2]!.toLowerCase().startsWith('week') ? 7 : 1))],
    // "next friday" is the Friday of next week (weeks start on Monday, as "next week" does).
    [new RegExp(`^next (${WEEKDAYS.join('|')})${END}`, 'i'), (m) => addDays(nextMonday, (day(m[1]!) + 6) % 7)],
    // A weekday alone is the next one after today: "friday" on a Thursday is tomorrow, on a Friday a week away.
    [new RegExp(`^(${WEEKDAYS.join('|')})${END}`, 'i'), (m) => addDays(today, ((day(m[1]!) - t.getDay() + 7) % 7) || 7)],
    [new RegExp(`^${MONTH} (\\d{1,2})(?:,? (\\d{4}))?${END}`, 'i'), (m) => monthDay(m[1]!, +m[2]!, m[3] ? +m[3] : null, t)],
    [new RegExp(`^(\\d{1,2}) ${MONTH}(?: (\\d{4}))?${END}`, 'i'), (m) => monthDay(m[2]!, +m[1]!, m[3] ? +m[3] : null, t)],
  ];
  for (const [re, read] of tries) {
    const m = re.exec(rest);
    if (!m) continue;
    const date = read(m);
    if (date) return { date, length: m[0].length };
  }
  return null;
}

/** "dec 12": this year's, or next year's once this year's has passed. */
function monthDay(month: string, day: number, year: number | null, today: Date): string | null {
  // "may" in lower case is the verb ("Step 1 may fail"); the month is written "May".
  if (month === 'may') return null;
  const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase());
  if (year !== null) { const d = realDate(year, m, day); return d ? isoOf(d) : null; }
  const thisYear = realDate(today.getFullYear(), m, day);
  if (thisYear && isoOf(thisYear) >= isoOf(today)) return isoOf(thisYear);
  const next = realDate(today.getFullYear() + 1, m, day);
  return next ? isoOf(next) : null;
}

/** The longest name in `names` at the start of `rest`, ignoring case, ending where a detail may end. */
function nameAt<T extends { name: string }>(rest: string, names: T[]): { item: T; length: number } | null {
  const lower = rest.toLowerCase();
  let best: { item: T; length: number } | null = null;
  for (const item of names) {
    const n = item.name.toLowerCase();
    if (!n || !lower.startsWith(n) || (best && best.length >= n.length)) continue;
    if (new RegExp(`^${END}`).test(rest.slice(n.length))) best = { item, length: n.length };
  }
  return best;
}

export function parseQuick(text: string, ctx: QuickContext): QuickParse {
  const ignored = ctx.ignored ?? new Set<string>();
  const tokens: QuickToken[] = [];
  const has = (kind: QuickKind) => tokens.some((t) => t.kind === kind);
  const add = (kind: QuickKind, start: number, length: number, value: string) => {
    const key = text.slice(start, start + length).toLowerCase();
    if (ignored.has(key)) return false;
    tokens.push({ kind, start, end: start + length, key, value });
    return true;
  };
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && !OPEN.test(text[i - 1]!)) continue;
    const ch = text[i]!;
    const rest = text.slice(i + 1);
    let took = 0;
    if (ch === '@') {
      const me = new RegExp(`^me${END}`, 'i').exec(rest);
      const hit = nameAt(rest, ctx.people);
      if (hit && (!me || hit.length > 2)) { if (add('assignee', i, hit.length + 1, hit.item.id)) took = hit.length; }
      else if (me && add('assignee', i, 3, ctx.you)) took = 2;
    } else if (ch === '#' && !has('project')) {
      const hit = nameAt(rest, ctx.projects);
      if (hit && add('project', i, hit.length + 1, hit.item.id)) took = hit.length;
    } else if (ch === '!' && !has('priority')) {
      const m = new RegExp(`^(urgent|high|medium|med|low|[1-4])${END}`, 'i').exec(rest);
      if (m && add('priority', i, m[0].length + 1, String(PRIORITY_WORDS[m[1]!.toLowerCase()]))) took = m[0].length;
    } else if (ch === '+') {
      const hit = nameAt(rest, ctx.labels);
      if (hit && add('label', i, hit.length + 1, hit.item.name)) took = hit.length;
    } else if (!has('due')) {
      const d = dateAt(text.slice(i), ctx.today);
      if (d && add('due', i, d.length, d.date)) took = d.length - 1;
    }
    i += took;
  }
  const title = titleOf(text, tokens);
  const pick = (kind: QuickKind) => tokens.filter((t) => t.kind === kind).map((t) => t.value);
  const priority = pick('priority')[0];
  return {
    tokens,
    title,
    assigneeIds: [...new Set(pick('assignee'))],
    projectId: pick('project')[0] ?? null,
    priority: priority ? Number(priority) : null,
    labels: [...new Set(pick('label'))],
    dueDate: pick('due')[0] ?? null,
  };
}

/**
 * The text without its details. Taking them out can leave stray punctuation ("Ship post, @Claude, tomorrow." would be
 * "Ship post, , ."), so commas left next to other punctuation or at the end go, as do empty brackets and spaces before
 * a closing mark. Nothing but punctuation left is no title.
 */
function titleOf(text: string, tokens: QuickToken[]): string {
  const left = tokens.reduceRight((s, t) => s.slice(0, t.start) + s.slice(t.end), text);
  if (!tokens.length) return left.replace(/\s+/g, ' ').trim();
  const s = left
    .replace(/\(\s*\)|\[\s*\]|"\s*"|“\s*”/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[,;]\s*(?=[,;.!?:]|$)/g, '')
    .replace(/\s+([,.;:!?])(?=\s|$)/g, '$1')
    .replace(/^[,.;:!?]+(?=\s|$)/, '')
    .trim();
  return /[^\s,.;:!?()[\]"“”'’-]/.test(s) ? s : '';
}

/**
 * The detail being typed just before the caret ("@cl", "#lau", "@grok b"), for the list of suggestions. The query may
 * run on past a space, for names with spaces; the caller decides whether anything still fits.
 */
export function typingDetail(text: string, caret: number): { char: '@' | '#' | '!' | '+'; query: string; start: number } | null {
  const m = /(^|[\s(\["“])([@#!+])([^@#!+\n]{0,40})$/.exec(text.slice(0, caret));
  return m ? { char: m[2] as '@' | '#' | '!' | '+', query: m[3]!, start: caret - m[3]!.length - 1 } : null;
}

/** `text` without the tokens of one kind (a detail now set from its chip instead), spaces tidied; line breaks stay. */
export function withoutTokens(text: string, tokens: QuickToken[]): string {
  return [...tokens].sort((a, b) => b.start - a.start).reduce((s, t) => s.slice(0, t.start) + s.slice(t.end), text).replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+/, '');
}
