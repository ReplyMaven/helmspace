import { useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { canOpen, useActiveActors, useLabels, useProjects, useWs } from '../data';
import { PRIORITIES } from '../lib';
import { parseQuick, typingDetail, withoutTokens, type QuickKind, type QuickToken } from '../quickadd';
import { todayIso } from '../ui/controls/dates';
import { Avatar } from './Avatar';
import { PriorityIcon } from './icons';

/** The longest title a task takes (core's schemas). */
export const TITLE_MAX = 300;

interface Suggestion { key: string; insert: string; label: string; icon: ReactNode; hint?: string }

/**
 * Where the title ends in `text`. A field that holds the description too ends it at the first line break, and never
 * past TITLE_MAX: there, at the last space before it (if that isn't far back), and the rest is description.
 */
function titleEnd(text: string, multiline: boolean): number {
  if (!multiline) return text.length;
  const nl = text.indexOf('\n');
  const line = nl < 0 ? text.length : nl;
  if (line <= TITLE_MAX) return line;
  const space = text.lastIndexOf(' ', TITLE_MAX);
  return space > TITLE_MAX / 2 ? space : TITLE_MAX;
}

/**
 * A task's title with its details typed in (see quickadd.ts): @ assigns, # files it in a project, ! sets the priority,
 * + adds a label, and dates like "friday" set the due date. The words are tinted as they are recognised, and a list
 * offers names for the detail being typed. Used by the New task form and the quick add, which merge what it reads
 * with what was picked from their own controls.
 *
 * `multiline`: the field holds the description as well, on the lines after the title (Shift Enter starts one).
 */
export function useSmartTitle({ multiline = false }: { multiline?: boolean } = {}) {
  const { ws, info } = useWs();
  const people = useActiveActors(ws).data ?? [];
  const projects = (useProjects(ws).data ?? []).filter((p) => !p.archived_at && canOpen(p));
  const labels = useLabels(ws).data ?? [];

  const [text, setText] = useState('');
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [focused, setFocused] = useState(false);
  const [caret, setCaret] = useState(0);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();

  // Read again on focus, so a field left open past midnight takes "tomorrow" from the new day.
  const today = useMemo(todayIso, [focused]);
  const cut = titleEnd(text, multiline);
  const head = text.slice(0, cut);
  const context = (ignoring: ReadonlySet<string>) => ({
    people: people.filter((a) => !a.inactive).map((a) => ({ id: a.id, name: a.name })),
    projects: projects.map((p) => ({ id: p.id, name: p.name })),
    labels,
    you: info.you.actorId,
    today,
    ignored: ignoring,
  });
  const parsed = parseQuick(head, context(ignored));
  const description = multiline ? text.slice(cut).trim() : '';

  /** A word let go as plain text (a chip's ×) is a detail again once it has gone from the text and is typed anew. */
  const prune = (next: string) => setIgnored((s) => {
    if (!s.size) return s;
    const lower = next.toLowerCase();
    const kept = [...s].filter((k) => lower.includes(k));
    return kept.length === s.size ? s : new Set(kept);
  });

  // ---------------------------------------------------------------- suggestions for the detail being typed
  const typing = focused && caret <= cut ? typingDetail(text, caret) : null;
  const fitting = typing && typing.start !== dismissed ? suggestionsFor(typing) : [];
  // Typed out in full and nothing else fits: Enter goes on rather than picking what is already there.
  const suggestions = fitting.length === 1 && fitting[0]!.insert.toLowerCase() === `${typing!.char}${typing!.query}`.toLowerCase() ? [] : fitting;
  function suggestionsFor(typing: NonNullable<ReturnType<typeof typingDetail>>): Suggestion[] {
    const q = typing.query.toLowerCase();
    // Past a space the query has to begin a name ("@grok b"); a whole name and a space ("@Claude ") is finished.
    const spaced = /\s/.test(q);
    const fits = (name: string) => (spaced ? name.toLowerCase().startsWith(q) : name.toLowerCase().includes(q));
    const finished = (names: string[]) => spaced && /\s$/.test(q) && names.some((n) => n.toLowerCase() === q.trimEnd());
    if (typing.char === '@') {
      const others = people.filter((a) => !a.inactive && a.id !== info.you.actorId);
      if (finished(['me', info.you.name, ...others.map((a) => a.name)])) return [];
      const me: Suggestion[] = 'me'.startsWith(q) || fits(info.you.name)
        ? [{ key: 'me', insert: '@me', label: 'Me', hint: info.you.name, icon: <Avatar actor={{ id: info.you.actorId, name: info.you.name, kind: 'user' }} size={18} /> }] : [];
      return [...me, ...others.filter((a) => fits(a.name))
        .map((a) => ({ key: a.id, insert: `@${a.name}`, label: a.name, hint: a.kind === 'agent' ? 'Agent' : undefined, icon: <Avatar actor={a} size={18} /> }))].slice(0, 7);
    }
    if (typing.char === '#') {
      if (finished(projects.map((p) => p.name))) return [];
      return projects.filter((p) => fits(p.name)).slice(0, 7)
        .map((p) => ({ key: p.id, insert: `#${p.name}`, label: p.name, icon: <span className="st-hash" aria-hidden="true">#</span> }));
    }
    if (typing.char === '!') {
      return PRIORITIES.filter((p) => p.value !== 0 && (p.label.toLowerCase().startsWith(q) || String(p.value) === q))
        .map((p) => ({ key: String(p.value), insert: `!${p.label.toLowerCase()}`, label: p.label, hint: `!${p.value}`, icon: <PriorityIcon priority={p.value} /> }));
    }
    if (finished(labels.map((l) => l.name))) return [];
    return labels.filter((l) => fits(l.name)).slice(0, 7)
      .map((l) => ({ key: l.id, insert: `+${l.name}`, label: l.name, icon: <span className="label-dot" style={{ background: l.color }} aria-hidden="true" /> }));
  }
  const active = Math.min(index, Math.max(suggestions.length - 1, 0));

  const pick = (s: Suggestion) => {
    if (!typing) return;
    const before = text.slice(0, typing.start);
    // The rest of the word being typed goes; punctuation after it stays.
    const after = text.slice(caret).replace(/^[^\s,.;:!?)\]"”]*/, '').replace(/^ +/, '');
    const glue = /^[,.;:!?)\]"”\n]/.test(after) ? '' : ' ';
    setText(`${before}${s.insert}${glue}${after}`);
    // Chosen from the list, it is a detail, even if a chip's × once let the same words go.
    const key = s.insert.toLowerCase();
    setIgnored((set) => { if (!set.has(key)) return set; const n = new Set(set); n.delete(key); return n; });
    setIndex(0);
    const pos = before.length + s.insert.length + glue.length;
    requestAnimationFrame(() => { input.current?.setSelectionRange(pos, pos); setCaret(pos); });
  };

  // ---------------------------------------------------------------- for the form's own controls
  const tokensOf = (kind: QuickKind) => parsed.tokens.filter((t) => t.kind === kind);
  /** Typed details now set from a control instead: their words go, so the two never disagree. */
  const dropTokens = (tokens: QuickToken[]) => { if (tokens.length) setText((t) => withoutTokens(t, tokens)); };
  /** A control cleared: the words typed for it stay in the title, as plain text. */
  const ignore = (kind: QuickKind) => {
    const keys = tokensOf(kind).map((t) => t.key);
    if (keys.length) setIgnored((s) => new Set([...s, ...keys]));
  };
  /**
   * Start again with `next` (by default, nothing). `plain`: a title already made (the quick add's, in the full form),
   * whose words stay words: what it holds that reads as a detail was let go on purpose. `ignored`: as saved with a draft.
   */
  const reset = (next = '', { plain = false, ignored: keep }: { plain?: boolean; ignored?: ReadonlySet<string> } = {}) => {
    setText(next);
    setIgnored(new Set(plain ? parseQuick(next.slice(0, titleEnd(next, multiline)), context(new Set())).tokens.map((t) => t.key) : keep));
    setDismissed(null);
    setIndex(0);
  };

  function field({ className = '', placeholder, label, onEnter, keyshortcuts, autoFocus, onEdit }: {
    className?: string; placeholder: string; label: string; onEnter: () => void; keyshortcuts?: string; autoFocus?: boolean;
    /** Called on every change, for a form to clear its error. */
    onEdit?: () => void;
  }) {
    const onChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
      const next = multiline ? e.target.value : e.target.value.replace(/\n/g, ' ');
      const pos = e.target.selectionStart;
      setText(next); setCaret(pos); setIndex(0); onEdit?.();
      // Escape closed the list for the detail being typed: it stays closed while that one is typed.
      if (typingDetail(next, pos)?.start !== dismissed) setDismissed(null);
      prune(next);
    };
    const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      // The Enter that ends an input method's composition (Japanese, Chinese, Korean…) is still typing.
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (suggestions.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((active + 1) % suggestions.length); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((active - 1 + suggestions.length) % suggestions.length); return; }
        if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); pick(suggestions[active]!); return; }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDismissed(typing!.start); return; }
      }
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey) return;
      // Shift Enter starts the description, where there is one; Enter alone sends.
      if (e.shiftKey && multiline) return;
      e.preventDefault();
      onEnter();
    };

    // The highlighted copy behind the textarea: the same text, each detail tinted by kind, the description dimmed.
    const mirror: ReactNode[] = [];
    let at = 0;
    for (const t of parsed.tokens) {
      if (t.start > at) mirror.push(head.slice(at, t.start));
      mirror.push(<mark key={t.start} className={`st-tok ${t.kind}`}>{head.slice(t.start, t.end)}</mark>);
      at = t.end;
    }
    mirror.push(head.slice(at));
    if (cut < text.length) mirror.push(<span key="rest" className="st-rest">{text.slice(cut)}</span>);
    // Holds the height of a last line that is still empty (just after Shift Enter).
    mirror.push('​');

    return (
      <div className={`st ${className}`}>
        <div className="st-mirror" aria-hidden="true">{mirror}</div>
        <textarea ref={input} className="st-input" rows={1} value={text} spellCheck autoComplete="off"
          aria-label={label} placeholder={placeholder} data-autofocus={autoFocus ? '' : undefined}
          aria-autocomplete="list" aria-controls={suggestions.length ? listId : undefined}
          aria-activedescendant={suggestions.length ? `${listId}-${suggestions[active]!.key}` : undefined}
          aria-keyshortcuts={keyshortcuts}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onChange={onChange}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          // The text sits on its highlighted copy, so it never scrolls on its own (a drag-select could).
          onScroll={(e) => { e.currentTarget.scrollTop = 0; }}
          onKeyDown={onKeyDown} />
        {suggestions.length > 0 && (
          // data-popover: Escape here closes the list, not the dialog the field is in.
          <div id={listId} role="listbox" aria-label="Suggestions" className="popover st-suggest" data-popover="">
            {suggestions.map((s, i) => (
              <button key={s.key} id={`${listId}-${s.key}`} type="button" role="option" aria-selected={i === active} tabIndex={-1}
                className={`menu-item${i === active ? ' focus' : ''}`}
                // Pressing keeps focus in the field; the click (a screen reader sends only that) picks.
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}>
                {s.icon}<span className="ellipsis grow">{s.label}</span>{s.hint && <span className="hint">{s.hint}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return { text, ignored, parsed, title: parsed.title, description, input, tokensOf, dropTokens, ignore, reset, field };
}
