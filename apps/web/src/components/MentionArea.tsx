import { useMemo, useState, type ClipboardEvent, type KeyboardEvent, type RefObject } from 'react';
import type { ActorRef, TaskDetail } from '../api';
import { useActiveActors, useProjects, useWs } from '../data';
import { MENTION } from '../lib';
import { Avatar } from './Avatar';

/** Names typed as @Name, by the actor each stands for. Stored comments say @[actor:id] instead. */
export type Mentions = Map<string, string>;

/** What was typed, as it is stored: each picked @Name becomes @[actor:id]. Longest names first, so "Research desk" wins over "Research". */
export function toStored(text: string, mentions: Mentions): string {
  let body = text;
  for (const [name, id] of [...mentions].sort((a, b) => b[0].length - a[0].length)) body = body.split(`@${name}`).join(`@[actor:${id}]`);
  return body;
}

/** A stored comment as it is typed: @Name, with the names it mentions. */
export function toTyped(body: string, actors: Map<string, ActorRef>): { text: string; mentions: Mentions } {
  const mentions: Mentions = new Map();
  const text = body.replace(MENTION, (_m, id: string) => {
    const name = actors.get(id)?.name ?? 'someone';
    mentions.set(name, id);
    return `@${name}`;
  });
  return { text, mentions };
}

/**
 * A comment's text box: typing @ suggests the people and agents who can see the task, assignees first. ↑↓ move,
 * Enter or Tab picks, Escape closes the list. Other keys go to `onKeyDown`.
 */
export function MentionArea({ id, className, task, area, value, onChange, mentions, onMentionsChange, placeholder, rows = 3, onKeyDown, onPaste }: {
  id: string; className?: string; task: TaskDetail; area: RefObject<HTMLTextAreaElement | null>; value: string; onChange: (text: string) => void;
  mentions: Mentions; onMentionsChange: (m: Mentions) => void; placeholder?: string; rows?: number;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void; onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
}) {
  const { ws, info } = useWs();
  const active = useActiveActors(ws).data ?? [];
  const projects = useProjects(ws).data ?? [];
  const [suggest, setSuggest] = useState<{ query: string; start: number; index: number } | null>(null);
  const candidates = useMemo(() => {
    if (!suggest) return [];
    const q = suggest.query.toLowerCase();
    const assigned = new Set(task.assignees.map((a) => a.id));
    // In a private project, only people who can see the task (and your agents, who come with you): its members, or
    // everyone once the task (or one above it) is open to the workspace.
    const project = projects.find((p) => p.id === task.projectId);
    const open = !project?.private || task.openToWorkspace || !!task.openThrough;
    const sees = (a: ActorRef) => open || (project?.memberIds ?? []).includes(a.kind === 'agent' ? a.ownerId ?? '' : a.id);
    return active.filter((a) => a.id !== info.you.actorId && sees(a) && a.name.toLowerCase().includes(q))
      .sort((a, b) => Number(assigned.has(b.id)) - Number(assigned.has(a.id))).slice(0, 6);
  }, [suggest, info, active, task.assignees, projects, task.projectId, task.openToWorkspace, task.openThrough]);
  // The list can shrink under the selection (someone left, a refetch): keep it on a row that is there.
  const index = Math.min(suggest?.index ?? 0, Math.max(candidates.length - 1, 0));
  const listId = `${id}-mentions`;

  const change = (text: string) => {
    onChange(text);
    const caret = area.current?.selectionStart ?? text.length;
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(text.slice(0, caret));
    setSuggest(m ? { query: m[2]!, start: caret - m[2]!.length - 1, index: 0 } : null);
  };
  const pick = (a: ActorRef) => {
    if (!suggest) return;
    const caret = area.current?.selectionStart ?? value.length;
    onChange(`${value.slice(0, suggest.start)}@${a.name} ${value.slice(caret)}`);
    onMentionsChange(new Map(mentions).set(a.name, a.id));
    setSuggest(null);
    requestAnimationFrame(() => {
      const pos = suggest.start + a.name.length + 2;
      area.current?.focus();
      area.current?.setSelectionRange(pos, pos);
    });
  };

  return (
    <>
      <textarea
        id={id} ref={area} className={className} rows={rows} value={value} placeholder={placeholder}
        onChange={(e) => change(e.target.value)}
        onBlur={() => setSuggest(null)}
        onKeyDown={(e) => {
          if (suggest && candidates.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSuggest({ ...suggest, index: (index + 1) % candidates.length }); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSuggest({ ...suggest, index: (index - 1 + candidates.length) % candidates.length }); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(candidates[index]!); return; }
            if (e.key === 'Escape') { e.preventDefault(); setSuggest(null); return; }
          }
          onKeyDown?.(e);
        }}
        onPaste={onPaste}
        aria-autocomplete="list" aria-controls={suggest && candidates.length ? listId : undefined}
        aria-activedescendant={suggest && candidates.length ? `${listId}-${candidates[index]!.id}` : undefined}
        aria-keyshortcuts="Meta+Enter Control+Enter"
      />
      {suggest && candidates.length > 0 && (
        <div id={listId} role="listbox" aria-label="Mention" className="popover td-mentions">
          {candidates.map((a, i) => (
            <button key={a.id} id={`${listId}-${a.id}`} type="button" role="option" aria-selected={i === index} tabIndex={-1}
              className={`menu-item${i === index ? ' focus' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); pick(a); }}>
              <Avatar actor={a} />
              <span className="ellipsis grow">{a.name}</span>
              {task.assignees.some((x) => x.id === a.id) && <span className="muted small">Assignee</span>}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
