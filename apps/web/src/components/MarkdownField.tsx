import { lazy, Suspense } from 'react';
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
 * A markdown text field that shows its text formatted, while you type it too: see `MarkdownEditor`. The value in and
 * out is markdown. Every brief and description is one.
 */
export function MarkdownField(props: MarkdownEditorProps) {
  return (
    <Suspense fallback={<Loading {...props} />}>
      <Editor {...props} />
    </Suspense>
  );
}
