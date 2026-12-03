import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { keyHandler, useFocusLater } from '../hooks';
import { RemoveButton } from '../ui';
import { I, Icon } from './icons';

/**
 * Acceptance criteria, wherever they show (the task page, New task, a shared page): one list, one row, one way to
 * add. The heading says how many are met.
 */
export function CriteriaList({ met, total, id, title = 'Acceptance criteria', children }: {
  met?: number; total: number; id: string; title?: string; children: ReactNode;
}) {
  return (
    <section className="cr-list" aria-labelledby={id}>
      {total > 0
        ? <h2 id={id} className="cr-head">{title}{met !== undefined && <><span aria-hidden="true"> · </span><span className="sr">, </span>{met} of {total}</>}</h2>
        : <h2 id={id} className="sr">{title}</h2>}
      {children}
    </section>
  );
}

const MET = <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8.5l3 3 7-7.5" stroke="var(--done)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const OPEN = <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 8h7" stroke="var(--text-6)" strokeWidth="1.8" strokeLinecap="round" /></svg>;

/** A tick when met, a dash while open. A button when it can be toggled, a picture when it cannot. */
export function CriterionCheck({ met, text, onToggle, title }: { met: boolean; text: string; onToggle?: () => void; title?: string }) {
  if (!onToggle) return <span className="cr-check" role="img" aria-label={met ? `Met: “${text}”` : `Not met yet: “${text}”`}>{met ? MET : OPEN}</span>;
  return (
    <button type="button" role="checkbox" aria-checked={met} className="cr-check" title={title ?? (met ? 'Met. Click to mark as not met.' : 'Not met yet. Click to mark as met.')}
      aria-label={met ? `Met: “${text}”. Mark as not met` : `Not met yet: “${text}”. Mark as met`} onClick={onToggle}>
      {met ? MET : OPEN}
    </button>
  );
}

/** Two lines at most. When it is cut off, it unfolds on a click, or Enter or Space. */
function CriterionText({ text, clamp }: { text: string; clamp: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open || !clamp) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open, clamp]);
  const toggles = clamp && (clamped || open);
  return (
    <span ref={ref} className={`cr-text${!clamp || open ? ' open' : ''}${toggles ? ' toggles' : ''}`} title={clamped && !open ? text : undefined}
      {...(toggles ? {
        role: 'button', tabIndex: 0, 'aria-expanded': open,
        onClick: () => setOpen(!open),
        onKeyDown: keyHandler({ enter: () => setOpen(!open) }),
        onKeyUp: (e: KeyboardEvent) => { if (e.key === ' ') { e.preventDefault(); setOpen(!open); } },
      } : {})}>
      {text}
    </span>
  );
}

/**
 * One criterion: its check, its words, who checks it (a menu, or plain text), and an × that shows on hover.
 * `clamp` folds long text to two lines (the task page); elsewhere it shows whole.
 */
export function CriterionRow({ text, met, onToggle, owner, onRemove, clamp = false, checkTitle }: {
  text: string; met: boolean; onToggle?: () => void; owner?: ReactNode; onRemove?: () => void; clamp?: boolean; checkTitle?: string;
}) {
  // Nothing to press: no hover fill (a shared page, a viewer).
  const readOnly = !onToggle && !onRemove;
  return (
    <div className={`cr-row reveal-host${met ? ' met' : ''}${readOnly ? ' ro' : ''}`}>
      <CriterionCheck met={met} text={text} onToggle={onToggle} title={checkTitle} />
      <CriterionText text={text} clamp={clamp} />
      {owner && <span className="cr-owner">{owner}</span>}
      {onRemove && <RemoveButton label={`Remove “${text}”`} reveal onClick={onRemove} className="cr-remove" />}
    </div>
  );
}

/**
 * "Add criterion", then a field in its place. Enter adds and stays open for the next one; Escape or leaving it empty
 * closes it. A paste of several lines adds one each (`splitPaste`); Backspace in the empty field takes the last one
 * back to edit (`popLast`). `extra` sits at the end of the open row (who checks it); as a function it sees the text
 * typed so far. `onDraft` hears every change to that text, so a form can count a half-typed one.
 */
export function AddRow({ label = 'Add criterion', placeholder = 'Add a criterion', fieldLabel = 'New criterion', onAdd, splitPaste, popLast, extra, keepOpen, onCloseEmpty, onDraft }: {
  label?: string; placeholder?: string; fieldLabel?: string;
  onAdd: (texts: string[]) => void; splitPaste?: boolean;
  /** Removes the last item and returns its text, or nothing when there is none. */
  popLast?: () => string | undefined;
  extra?: ReactNode | ((draft: string) => ReactNode);
  /** Something besides the text keeps the row open (an owner picked). */
  keepOpen?: boolean;
  onCloseEmpty?: () => void;
  onDraft?: (text: string) => void;
}) {
  const [draft, hold] = useState<string | null>(null);
  const setDraft = (v: string | null) => { hold(v); onDraft?.(v ?? ''); };
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const focusLater = useFocusLater();
  const close = (refocus: boolean) => {
    setDraft(null);
    onCloseEmpty?.();
    if (refocus) focusLater(button);
  };
  const add = (text: string) => {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length) onAdd(lines);
    setDraft('');
  };
  if (draft === null) {
    return (
      <button ref={button} type="button" className="cr-add" onClick={() => { setDraft(''); focusLater(field); }}>
        <Icon d={I.plus} size={12} sw={1.6} />{label}
      </button>
    );
  }
  return (
    <div className="cr-row cr-new"
      onBlur={(e) => { if (!draft.trim() && !keepOpen && !e.currentTarget.contains(e.relatedTarget as Node | null)) close(false); }}>
      <span className="cr-plus" aria-hidden="true"><Icon d={I.plus} size={12} sw={1.6} /></span>
      <input ref={field} className="cr-input" aria-label={fieldLabel} placeholder={placeholder} autoComplete="off" value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onPaste={splitPaste ? (e) => {
          const text = e.clipboardData.getData('text');
          if (text.includes('\n')) { e.preventDefault(); add(draft + text); }
        } : undefined}
        onKeyDown={keyHandler({
          enter: () => { if (draft.trim()) add(draft); else close(true); },
          escape: () => close(true),
          stopEscape: true,
          backspaceEmpty: popLast ? () => { const t = popLast(); if (t === undefined) return false; setDraft(t); } : undefined,
        })} />
      {typeof extra === 'function' ? extra(draft) : extra}
    </div>
  );
}
