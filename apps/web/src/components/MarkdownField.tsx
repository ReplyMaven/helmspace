import { lazy, Suspense, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { keyHandler } from '../hooks';
import { DocBody } from '../ui';
import { ErrorBoundary } from './ErrorBoundary';
import { Markdown } from './Markdown';
import type { MarkdownEditorProps } from './MarkdownEditor';

export type { MarkdownEditorHandle, MarkdownEditorProps } from './MarkdownEditor';

const load = () => import('./MarkdownEditor');
const Editor = lazy(load);

// The editor is its own chunk; fetch it once the app is idle, so a brief is editable the moment it shows.
if (typeof window !== 'undefined') {
  const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 1500));
  idle(() => void load());
}

/** The text as it will look, while the editor loads: the same box, the same type, nothing moves when it arrives. */
function Loading({ value, placeholder, className, actors }: MarkdownEditorProps) {
  return (
    <div className={className ? `mde ${className}` : 'mde'}>
      {value.trim() ? <Markdown text={value} actors={actors} /> : <div className="md"><p className="is-editor-empty" data-placeholder={placeholder} /></div>}
    </div>
  );
}

/**
 * The markdown itself, in a plain text field: for text the editor cannot read (nested thousands deep, say), so it can
 * still be seen, changed and saved. The same props and handle as the editor.
 */
function RawField({ value, onChange, onFocus, onBlur, onModEnter, onEscape, holdWhileFocused, label, placeholder, className, autoFocus, disabled, handle }: MarkdownEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(value);
  /** `text` now, and the value it was last given or reported, for `onBlur`'s `changed`. */
  const live = useRef({ text: value, shown: value });
  const show = (t: string) => { live.current = { text: t, shown: t }; setText(t); };
  useEffect(() => {
    if (value === live.current.text || (holdWhileFocused && document.activeElement === ref.current)) return;
    show(value);
  }, [value, holdWhileFocused]);
  useImperativeHandle(handle, () => ({
    focus: () => ref.current?.focus(),
    blur: () => ref.current?.blur(),
    markdown: () => live.current.text,
    reset: show,
  }), []);
  return (
    <DocBody textareaRef={ref} className={className} aria-label={label} placeholder={placeholder} autoFocus={autoFocus} disabled={disabled} value={text}
      onChange={(e) => { live.current.text = e.target.value; setText(e.target.value); onChange?.(e.target.value); }}
      onFocus={onFocus}
      onBlur={() => {
        const { text: t, shown } = live.current;
        live.current.shown = t;
        onBlur?.(t, t !== shown);
      }}
      onModEnter={onModEnter}
      onKeyDown={keyHandler({ escape: () => { if (!onEscape) return false; onEscape(); }, stopEscape: true })} />
  );
}

/**
 * A markdown text field that shows its text formatted, while you type it too: see `MarkdownEditor`. The value in and
 * out is markdown. Every brief and description is one. Text the editor cannot read falls back to a plain field.
 */
export function MarkdownField(props: MarkdownEditorProps) {
  return (
    <ErrorBoundary fallback={<RawField {...props} />}>
      <Suspense fallback={<Loading {...props} />}>
        <Editor {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
