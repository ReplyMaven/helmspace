import type { ComponentProps, MouseEvent } from 'react';
import type { ActorRef } from '../api';
import { useWs } from '../data';
import { keyHandler, useInlineEdit } from '../hooks';
import { DocBody } from '../ui';
import { Markdown } from './Markdown';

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

/** A brief as it reads, on the grid its field types on. A shared page shows it this way too. */
export function BriefView({ text, actors, className, ...rest }: { text: string; actors?: Map<string, ActorRef> } & Omit<ComponentProps<'div'>, 'children'>) {
  return (
    <div {...rest} className={className ? `td-brief ${className}` : 'td-brief'}>
      <Markdown text={text} actors={actors} />
    </div>
  );
}

/**
 * Reads as rendered markdown; a click puts the caret where you clicked in the same text, set in the same type, so
 * nothing moves. Focus alone does not start editing, so the keyboard can reach its links; Enter does. It saves when
 * you leave it (or ⌘↵); Escape drops the change. An empty brief is the text field itself. A task's brief, and a project's.
 */
export function BriefEditor({ value, onSave, placeholder = 'Add a brief…', fail }: {
  value: string;
  /** Rejects when the save fails, so the brief goes back to what was saved. */
  onSave: (d: string) => Promise<unknown>;
  placeholder?: string;
  /** What the toast says when the save fails. */
  fail?: string;
}) {
  const { actors } = useWs();
  const edit = useInlineEdit({ value, onSave, fail, multiline: true, allowEmpty: true, normalize: (s) => s.trimEnd() });
  if (edit.editing || !edit.shown.trim()) {
    const { ref, ...field } = edit.fieldProps;
    return <DocBody textareaRef={ref} {...field} className="td-brief-input" aria-label="Brief" rows={1} placeholder={placeholder} />;
  }
  // A click on a link follows it; anywhere else starts typing at that spot.
  const onMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('a')) return;
    e.preventDefault();
    edit.start(sourceOffset(e.currentTarget, e.clientX, e.clientY, edit.shown));
  };
  return (
    <BriefView text={edit.shown} actors={actors} className="editable" role="textbox" aria-multiline="true" aria-label="Brief" tabIndex={0}
      onMouseDown={onMouseDown}
      onKeyDown={keyHandler({ enter: (e) => { if (e.target !== e.currentTarget) return false; edit.start('end'); } })} />
  );
}
