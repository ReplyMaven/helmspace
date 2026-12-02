import { describe, expect, it } from 'vitest';
import { parseQuick, typingDetail, withoutTokens, type QuickContext } from '../src/quickadd';

// Thursday 3 December 2026.
const ctx: QuickContext = {
  people: [{ id: 'a-claude', name: 'Claude' }, { id: 'a-grok', name: 'Grok Bot' }, { id: 'u-maya', name: 'Maya' }],
  projects: [{ id: 'p-launch', name: 'Launch' }, { id: 'p-launch-plan', name: 'Launch plan' }],
  labels: [{ name: 'blog' }, { name: 'needs design' }],
  you: 'u-me',
  today: '2026-12-03',
};

describe('quick add', () => {
  it('picks the details out of one sentence and keeps the rest as the title', () => {
    const p = parseQuick('Draft the launch post @Claude tomorrow !high #Launch plan +blog', ctx);
    expect(p).toMatchObject({ title: 'Draft the launch post', assigneeIds: ['a-claude'], projectId: 'p-launch-plan', priority: 2, labels: ['blog'], dueDate: '2026-12-04' });
    expect(p.tokens.map((t) => t.kind)).toEqual(['assignee', 'due', 'priority', 'project', 'label']);
  });

  it('matches names with spaces, longest first, any case; @me is you', () => {
    expect(parseQuick('Ask @grok bot and @me', ctx).assigneeIds).toEqual(['a-grok', 'u-me']);
    expect(parseQuick('Plan #launch', ctx).projectId).toBe('p-launch');
    expect(parseQuick('Tag +needs design please', ctx).labels).toEqual(['needs design']);
  });

  it('leaves words that only look like details', () => {
    for (const text of ['Email me@claude.com', 'Learn C#', 'Ship it!', 'Ask @Nobody', 'Fix #12', 'Monday’s numbers', 'todays plan']) {
      expect(parseQuick(text, ctx).tokens, text).toEqual([]);
    }
    // A name only counts as a whole word: "@Claudette" is not Claude.
    expect(parseQuick('Thank @Claudette', ctx).assigneeIds).toEqual([]);
  });

  it('reads priorities as words or numbers', () => {
    expect(parseQuick('x !urgent', ctx).priority).toBe(1);
    expect(parseQuick('x !3', ctx).priority).toBe(3);
    expect(parseQuick('x !low', ctx).priority).toBe(4);
    expect(parseQuick('x !5', ctx).priority).toBeNull();
  });

  it('reads due dates', () => {
    const due = (s: string) => parseQuick(`Call ${s}`, ctx).dueDate;
    expect(due('today')).toBe('2026-12-03');
    expect(due('friday')).toBe('2026-12-04');
    // A weekday is the next one after today.
    expect(due('thursday')).toBe('2026-12-10');
    expect(due('next wednesday')).toBe('2026-12-09');
    // "next friday" is next week's, not tomorrow.
    expect(due('next friday')).toBe('2026-12-11');
    expect(due('next week')).toBe('2026-12-07');
    expect(due('in 3 days')).toBe('2026-12-06');
    expect(due('in 2 weeks')).toBe('2026-12-17');
    expect(due('dec 12')).toBe('2026-12-12');
    expect(due('12 december')).toBe('2026-12-12');
    // Already past this year: next year's.
    expect(due('mar 1')).toBe('2027-03-01');
    expect(due('2027-01-15')).toBe('2027-01-15');
    expect(due('feb 30')).toBeNull();
    expect(due('1 May')).toBe('2027-05-01');
    expect(due('(tomorrow)')).toBe('2026-12-04');
  });

  it('does not read everyday phrases as dates', () => {
    for (const text of ['Step 1 may fail', 'Top 5 may break', 'Log in 2 days ago', 'Due in 0 days', 'Restore 0026-01-15', 'Restore 0100-01-15', 'Old dec 12 0026']) {
      expect(parseQuick(text, ctx).dueDate, text).toBeNull();
    }
  });

  it('tidies the punctuation the details leave behind', () => {
    const title = (s: string) => parseQuick(s, ctx).title;
    expect(title('Ship post, @Claude, tomorrow.')).toBe('Ship post.');
    expect(title('Call Maya tomorrow!')).toBe('Call Maya!');
    expect(title('Fix login (@Claude)')).toBe('Fix login');
    expect(title('Review metrics (today), then send')).toBe('Review metrics, then send');
    // Only details: no title, so nothing to create.
    expect(title('@Claude!')).toBe('');
    expect(title('tomorrow.')).toBe('');
    // Text without details is left as typed.
    expect(title('What ?  Really')).toBe('What ? Really');
  });

  it('takes the first date, project and priority; more than one assignee and label', () => {
    const p = parseQuick('x @Claude @Maya +blog +needs design #Launch #Launch plan !high !low today friday', ctx);
    expect(p).toMatchObject({ assigneeIds: ['a-claude', 'u-maya'], labels: ['blog', 'needs design'], projectId: 'p-launch', priority: 2, dueDate: '2026-12-03' });
    expect(p.title).toBe('x #Launch plan !low friday');
  });

  it('leaves a detail as text once its chip is removed', () => {
    const p = parseQuick('Watch the today show tomorrow', { ...ctx, ignored: new Set(['today']) });
    expect(p).toMatchObject({ title: 'Watch the today show', dueDate: '2026-12-04' });
  });

  it('knows what is being typed before the caret, for suggestions', () => {
    expect(typingDetail('Ask @cl', 7)).toEqual({ char: '@', query: 'cl', start: 4 });
    expect(typingDetail('Plan #', 6)).toEqual({ char: '#', query: '', start: 5 });
    expect(typingDetail('me@x', 4)).toBeNull();
    expect(typingDetail('Ask (@cl', 8)).toEqual({ char: '@', query: 'cl', start: 5 });
    // Names have spaces: the query runs on, and the caller checks whether a name still fits.
    expect(typingDetail('Ask @grok b', 11)).toEqual({ char: '@', query: 'grok b', start: 4 });
  });

  it('drops one kind of detail from the text when its chip sets it instead', () => {
    const text = 'Post @Claude tomorrow !high';
    const p = parseQuick(text, ctx);
    expect(withoutTokens(text, p.tokens.filter((t) => t.kind === 'priority'))).toBe('Post @Claude tomorrow ');
  });

  it('keeps the description’s line breaks when a detail leaves the title', () => {
    const text = 'Post @Claude  !high\nFirst point\n\nSecond point';
    const p = parseQuick(text.slice(0, text.indexOf('\n')), ctx);
    expect(withoutTokens(text, p.tokens.filter((t) => t.kind === 'priority'))).toBe('Post @Claude \nFirst point\n\nSecond point');
  });
});
