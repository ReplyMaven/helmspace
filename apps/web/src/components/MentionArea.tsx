import { useMemo, useState, type ClipboardEvent, type KeyboardEvent, type RefObject } from 'react';
import type { ActorRef, TaskDetail } from '../api';
import { useActiveActors, useProjects, useWs } from '../data';
import { keyHandler, useActiveOption, useFocusLater } from '../hooks';
import { actorName, MENTION } from '../lib';
import { AutoTextarea, SuggestList } from '../ui';
import { Avatar } from './Avatar';

/** Names typed as @Name, by the actor each stands for. Stored comments say @[actor:id] instead. */
export type Mentions = Map<string, string>;

/** What was typed, as it is stored: each picked @Name becomes @[actor:id]. Longest names first, so "Research desk" wins over "Research". */
export function toStored(text: string, mentions: Mentions): string {
  let body = text;
  for (const [name, id] of [...mentions].sort((a, b) => b[0].length - a[0].length)) body = body.split(`@${name}`).join(`@[actor:${id}]`);
  return body;
}

/** A mention as it is typed. A teammate's agent carries its person's name ("Sam's Claude"), so it is not taken for your own. */
const typedName = (a: ActorRef, meId: string, actors: Map<string, ActorRef>) => (a.id === meId ? a.name : actorName(a, meId, actors));

/** A stored comment as it is typed: @Name, with the names it mentions. */
export function toTyped(body: string, actors: Map<string, ActorRef>, meId: string): { text: string; mentions: Mentions } {
  const mentions: Mentions = new Map();
  const text = body.replace(MENTION, (_m, id: string) => {
    const a = actors.get(id);
    const name = a ? typedName(a, meId, actors) : 'someone';
    mentions.set(name, id);
    return `@${name}`;
  });
  return { text, mentions };
}

/**
 * A comment's text box: it grows with its text, and typing @ suggests the people and agents who can see the task,
 * assignees first. ↑↓ move, Enter or Tab picks, Escape closes the list. Other keys go to `onKeyDown`; ⌘↵ goes to
 * `onModEnter`, or submits the form the box is in.
 */
export function MentionArea({ id, className, task, area, value, onChange, mentions, onMentionsChange, placeholder, rows = 3, onKeyDown, onModEnter, onPaste }: {
  id: string; className?: string; task: TaskDetail; area: RefObject<HTMLTextAreaElement | null>; value: string; onChange: (text: string) => void;
  mentions: Mentions; onMentionsChange: (m: Mentions) => void; placeholder?: string; rows?: number;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void; onModEnter?: () => void; onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
}) {
  const { ws, info, actors } = useWs();
  const active = useActiveActors(ws).data ?? [];
  const projects = useProjects(ws).data ?? [];
  const focusLater = useFocusLater();
  const [suggest, setSuggest] = useState<{ query: string; start: number } | null>(null);
  const candidates = useMemo(() => {
    if (!suggest) return [];
    const q = suggest.query.toLowerCase();
    const assigned = new Set(task.assignees.map((a) => a.id));
    // In a private project, only people who can see the task (and your agents, who come with you): its members, or
    // everyone once the task (or one above it) is open to the workspace.
    const project = projects.find((p) => p.id === task.projectId);
    const open = !project?.private || task.openToWorkspace || !!task.openThrough;
    const sees = (a: ActorRef) => open || (project?.memberIds ?? []).includes(a.kind === 'agent' ? a.ownerId ?? '' : a.id);
    // A teammate's agent is not in your list of agents; it can be mentioned on a task it is assigned to.
    const theirs = task.assignees.filter((a) => a.kind === 'agent' && !a.inactive && !active.some((b) => b.id === a.id));
    return [...active, ...theirs].filter((a) => a.id !== info.you.actorId && sees(a) && typedName(a, info.you.actorId, actors).toLowerCase().includes(q))
      .sort((a, b) => Number(assigned.has(b.id)) - Number(assigned.has(a.id))).slice(0, 6);
  }, [suggest, info, actors, active, task.assignees, projects, task.projectId, task.openToWorkspace, task.openThrough]);
  const listId = `${id}-mentions`;

  const pick = (a: ActorRef) => {
    if (!suggest) return;
    const caret = area.current?.selectionStart ?? value.length;
    const name = typedName(a, info.you.actorId, actors);
    onChange(`${value.slice(0, suggest.start)}@${name} ${value.slice(caret)}`);
    onMentionsChange(new Map(mentions).set(name, a.id));
    setSuggest(null);
    focusLater(area, { caret: suggest.start + name.length + 2 });
  };
  const options = useActiveOption({ items: candidates, getKey: (a) => a.id, wrap: true, pickOnTab: true, onPick: pick });
  const open = candidates.length > 0;
  const closeList = keyHandler<HTMLTextAreaElement>({ escape: () => setSuggest(null), stopEscape: true });

  const change = (text: string) => {
    onChange(text);
    const caret = area.current?.selectionStart ?? text.length;
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(text.slice(0, caret));
    setSuggest(m ? { query: m[2]!, start: caret - m[2]!.length - 1 } : null);
    // Each new query starts on its best match.
    options.setActiveKey(undefined);
  };

  return (
    <>
      <AutoTextarea
        id={id} textareaRef={area} className={className} rows={rows} value={value} placeholder={placeholder}
        onChange={(e) => change(e.target.value)}
        onBlur={() => setSuggest(null)}
        onKeyDown={(e) => {
          if (open) {
            if (options.onKeyDown(e)) return;
            closeList(e);
            if (e.defaultPrevented) return;
          }
          onKeyDown?.(e);
        }}
        onModEnter={onModEnter}
        onPaste={onPaste}
        aria-autocomplete="list" aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? options.activeId : undefined}
        aria-keyshortcuts="Meta+Enter Control+Enter"
      />
      <SuggestList id={listId} label="Mention" items={candidates} option={options.optionProps} getKey={(a) => a.id} placement="above"
        render={(a) => (
          <>
            <Avatar actor={a} />
            <span className="ellipsis grow">{typedName(a, info.you.actorId, actors)}</span>
            {task.assignees.some((x) => x.id === a.id) && <span className="hint">Assignee</span>}
          </>
        )} />
    </>
  );
}
