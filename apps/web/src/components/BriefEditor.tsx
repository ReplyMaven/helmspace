import { useRef, type ComponentProps } from 'react';
import type { ActorRef } from '../api';
import { useWs } from '../data';
import { useOptimisticSave } from '../hooks';
import { Markdown } from './Markdown';
import { MarkdownField, type MarkdownEditorHandle } from './MarkdownField';

/** A brief as it reads, set as its editor sets it. A shared page shows it this way. */
export function BriefView({ text, actors, className, ...rest }: { text: string; actors?: Map<string, ActorRef> } & Omit<ComponentProps<'div'>, 'children'>) {
  return (
    <div {...rest} className={className ? `td-brief ${className}` : 'td-brief'}>
      <Markdown text={text} actors={actors} />
    </div>
  );
}

/**
 * A brief, formatted as it reads while you edit it: there is no separate markdown mode. It is kept as markdown. It
 * saves when you leave it (or ⌘↵); Escape drops the change. While you type, a change from elsewhere waits. A task's
 * brief, and a project's.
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
  const [held, save] = useOptimisticSave(value, onSave, { fail });
  const editor = useRef<MarkdownEditorHandle>(null);
  return (
    <div className="td-brief">
      <MarkdownField handle={editor} value={held} label="Brief" placeholder={placeholder} actors={actors} holdWhileFocused
        onBlur={(md, changed) => { if (changed) save(md); }}
        onModEnter={() => editor.current?.blur()}
        onEscape={() => { editor.current?.reset(held); editor.current?.blur(); }} />
    </div>
  );
}
