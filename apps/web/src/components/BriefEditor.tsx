import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Markdown } from './Markdown';
import { useWs } from '../data';
import { useFitHeight, usePending } from '../lib';

/** Where a click in the rendered brief lands in its markdown: the rendered text before the click, matched in order. */
function sourceOffset(view: HTMLElement, x: number, y: number, source: string): number {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  const pos = doc.caretPositionFromPoint?.(x, y);
  const range = pos ? null : document.caretRangeFromPoint?.(x, y);
  const node = pos?.offsetNode ?? range?.startContainer;
  const offset = pos?.offset ?? range?.startOffset ?? 0;
  if (!node || !view.contains(node)) return source.length;
  const before = document.createRange();
  before.setStart(view, 0);
  before.setEnd(node, offset);
  const text = before.toString();
  let i = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    const j = source.indexOf(ch, i);
    // Skip what the source does not have nearby (a mention's name, say) rather than jumping ahead.
    if (j >= 0 && j - i < 200) i = j + 1;
  }
  if (/[ \t]$/.test(text)) while (source[i] === ' ') i++;
  return i;
}

/**
 * Reads as rendered markdown; a click puts the caret where you clicked in the same text, set in the same type, so
 * nothing moves. Focus alone does not start editing, so the keyboard can reach its links; Enter does. It saves when
 * you leave it (or ⌘↵); Escape drops the change. An empty brief is the text field itself. A task's brief, and a project's.
 */
export function BriefEditor({ value: saved, onSave, placeholder = 'Add a brief…' }: { value: string; onSave: (d: string) => Promise<unknown>; placeholder?: string }) {
  const { actors } = useWs();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(saved);
  const [text, hold] = usePending(saved);
  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  const discard = useRef(false);
  useFitHeight(area, editing, editing ? value : text);
  // Entering from the rendered text: focus the field and put the caret where the click was, before the next paint.
  useLayoutEffect(() => {
    const el = area.current;
    if (!editing || !el || caret.current === null) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [editing]);

  const start = (at: number) => {
    caret.current = at;
    setValue(text);
    setEditing(true);
  };
  const finish = () => {
    const v = value.trimEnd();
    if (!discard.current && v !== text) hold(v, onSave(v));
    discard.current = false;
    setEditing(false);
  };

  if (editing || !text.trim()) {
    return (
      <textarea
        ref={area} className="td-brief-input" aria-label="Brief" rows={1} spellCheck
        placeholder={placeholder} value={editing ? value : text}
        onFocus={() => { if (!editing) { setValue(text); setEditing(true); } }}
        onChange={(e) => setValue(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === 'Escape') { e.preventDefault(); discard.current = true; e.currentTarget.blur(); }
        }}
      />
    );
  }
  // A click on a link follows it; anywhere else starts typing at that spot.
  const onMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('a')) return;
    e.preventDefault();
    start(sourceOffset(e.currentTarget, e.clientX, e.clientY, text));
  };
  return (
    <div className="td-brief editable" role="textbox" aria-multiline="true" aria-label="Brief" tabIndex={0}
      onMouseDown={onMouseDown}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); start(text.length); } }}>
      <Markdown text={text} actors={actors} />
    </div>
  );
}
