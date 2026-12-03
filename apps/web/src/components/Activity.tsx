import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { api, wsPath, type ActivityItem, type ActorRef, type CommentView, type GithubLink, type TaskDetail, type TaskStatus } from '../api';
import { fetchActivity, keys, useActivity, useInbox, useWs, useWsMutation, type ActivityPage } from '../data';
import { actorName, errorMessage, fullTime, isAdmin, joinNames, mentionsToNames, useFitHeight, webUrl, when } from '../lib';
import { toast } from '../toast';
import { AttachmentGroup, isImage, isPdf, type PageSelection } from './Attachments';
import { ActorAvatar } from './Avatar';
import { Composer, type ReplyTo } from './Composer';
import { useConfirm } from '../ui/Confirm';
import { ErrorBoundary } from './ErrorBoundary';
import { GithubIcon, HandIcon, I, Icon } from './icons';
import { Markdown } from './Markdown';
import { MentionArea, toStored, toTyped } from './MentionArea';
import { RowMenu } from './RowMenu';

/** A list in a payload; `one` is the single-value field an event has until mergeRelated folds others into it. */
const many = (v: unknown, one?: unknown): unknown[] => (Array.isArray(v) ? v : one === undefined ? [] : [one]);
const ids = (v: unknown, one?: unknown) => many(v, one).map(String);

// An answered review is already told by what answered it: the approval, the reply, or the reassignment just before it.
const HIDDEN = new Set(['comment_edited', 'comment_deleted', 'task_deleted', 'review_answered']);

/** Statuses someone sets on purpose. Moving into or out of one is news; Queued and In progress come and go with the work. */
const DELIBERATE: TaskStatus[] = ['done', 'canceled', 'blocked', 'backlog'];

/**
 * The thread is the conversation: messages, raised hands, handoffs and files. Status, progress, checks and field edits
 * show in the sidebar and the criteria list, so only a deliberate status (done, canceled, blocked, reopened) and
 * archiving get a line here.
 */
function isHidden(it: ActivityItem): boolean {
  if (HIDDEN.has(it.type) || it.type.startsWith('criterion_')) return true;
  // GitHub's news: a pull request or issue linked, merged, closed, reopened or unlinked. A new title or draft flag is not.
  if (it.type === 'github') return !GITHUB_NEWS.has(String(it.payload.action));
  // Files attached to a comment are shown with the comment.
  if (it.type === 'attached' && it.payload.commentId) return true;
  if (it.type === 'task_updated') {
    const s = it.payload.status as { from: TaskStatus; to: TaskStatus } | undefined;
    return !('archived' in it.payload) && !(s && (DELIBERATE.includes(s.to) || DELIBERATE.includes(s.from)));
  }
  return false;
}

const GITHUB_NEWS = new Set(['linked', 'merged', 'closed', 'reopened', 'unlinked']);

const isMessage = (it: ActivityItem) => it.type === 'commented' || it.type === 'review_requested';

const TOGETHER_MS = 10 * 60_000;
const sameActor = (a: ActivityItem, b: ActivityItem) => !!a.actor && a.actor.id === b.actor?.id;

/** "created this task and assigned …", "added 2 images": events that read as one thing become one row. */
function mergeRelated(items: ActivityItem[]): ActivityItem[] {
  const out: ActivityItem[] = [];
  for (const it of items) {
    const prev = out[out.length - 1];
    const p = it.payload;
    if (prev && sameActor(prev, it) && it.createdAt - prev.createdAt < TOGETHER_MS) {
      const q = prev.payload;
      if (prev.type === 'task_created' && it.type === 'assigned' && !q.alsoAssigned) {
        out[out.length - 1] = { ...prev, payload: { ...q, alsoAssigned: many(p.actorIds) } };
        continue;
      }
      if (prev.type === 'attached' && it.type === 'attached') {
        out[out.length - 1] = {
          ...it, id: prev.id,
          payload: { ...q, attachmentIds: [...many(q.attachmentIds, q.attachmentId), p.attachmentId], filenames: [...many(q.filenames, q.filename), p.filename] },
        };
        continue;
      }
      // Files someone posts right before or after their message belong to it.
      if (prev.type === 'attached' && isMessage(it)) {
        out[out.length - 1] = { ...it, payload: { ...p, files: ids(q.attachmentIds, q.attachmentId) } };
        continue;
      }
      if (isMessage(prev) && it.type === 'attached') {
        out[out.length - 1] = { ...prev, payload: { ...q, files: [...ids(q.files), ...ids(p.attachmentIds, p.attachmentId)] } };
        continue;
      }
    }
    out.push(it);
  }
  return out;
}

/** Events with nothing under them (no comment, files or raised hand). */
const ONE_LINE = (it: ActivityItem) => !['commented', 'review_requested', 'attached'].includes(it.type);

/** A one-line event right after another by the same actor: the rail shows a dot instead of repeating the avatar. */
function continues(prev: ActivityItem | undefined, it: ActivityItem): boolean {
  return !!prev && ONE_LINE(prev) && ONE_LINE(it) && sameActor(prev, it) && it.createdAt - prev.createdAt < TOGETHER_MS
    // GitHub's lines name who did it there; a different person gets the avatar again.
    && !(prev.type === 'github' && it.type === 'github' && prev.payload.by !== it.payload.by);
}

/**
 * Every event loaded so far, by cursor, so new events arriving after "Show older" never open a gap between the pages.
 * `older` is undefined until an older page is loaded; the latest page's cursor applies until then.
 */
type Log = { latest: ActivityPage | null; items: Map<number, ActivityItem>; older?: number | null };

function withLatest(log: Log, page: ActivityPage): Log {
  const items = new Map(log.items);
  // Edits and deletions arrive as new versions of the same cursor in the latest page.
  for (const i of page.items) items.set(i.cursor, i);
  return { ...log, latest: page, items };
}

function withOlder(log: Log, page: ActivityPage): Log {
  const items = new Map(log.items);
  for (const i of page.items) if (!items.has(i.cursor)) items.set(i.cursor, i);
  return { ...log, items, older: page.olderCursor };
}

/** Reading a task is seeing what the inbox says about it: its unread items are marked read while it's on screen, new ones too. */
function useMarkSeen(ws: string, taskId: string) {
  const inbox = useInbox(ws);
  const markRead = useWsMutation(ws, (itemIds: string[]) => api.post(wsPath(ws, '/inbox/read'), { itemIds }));
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  const unread = (inbox.data ?? []).filter((e) => !e.read && e.task?.id === taskId).map((e) => e.id).join(',');
  const sent = useRef('');
  const { mutate } = markRead;
  useEffect(() => {
    if (!visible || !unread || sent.current === unread) return;
    sent.current = unread;
    mutate(unread.split(','));
  }, [visible, unread, mutate]);
}

export function ActivityThread({ task, selection, onSelect }: { task: TaskDetail; selection: PageSelection; onSelect: (s: PageSelection) => void }) {
  const { ws, info, actors } = useWs();
  useMarkSeen(ws, task.id);
  const activity = useActivity(ws, task.ref);
  const [log, setLog] = useState<Log>({ latest: null, items: new Map() });
  if (activity.data && activity.data !== log.latest) setLog(withLatest(log, activity.data));
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Files uploaded for a comment are attached first and linked to the comment after; show them only with the comment.
  const inComments = useMemo(() => new Set(task.attachments.filter((a) => a.commentId).map((a) => a.id)), [task.attachments]);
  const items = useMemo(() => [...log.items.values()].sort((a, b) => a.cursor - b.cursor)
    .filter((i) => !isHidden(i) && !(i.type === 'attached' && inComments.has(String(i.payload.attachmentId)))), [log.items, inComments]);
  const entries = useMemo(() => mergeRelated(items), [items]);
  // The raised hand that is still waiting: the latest one, while the task needs attention.
  const lastHand = useMemo(() => [...items].reverse().find((i) => i.type === 'review_requested'), [items]);
  const handOpen = task.status === 'needs_attention';
  const [reply, setReply] = useState<ReplyTo | null>(null);
  const replyTo = handOpen && reply?.cursor === lastHand?.cursor ? reply : null;
  const area = useRef<HTMLTextAreaElement>(null);
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const askForChanges = () => {
    if (!lastHand) return;
    setReply({ cursor: lastHand.cursor, actor: lastHand.actor, name: actorName(lastHand.actor, info.you.actorId, actors), mine: lastHand.actor?.id === info.you.actorId, snippet: snippetOf(lastHand.comment?.body ?? '', actors) });
    raf.current = requestAnimationFrame(() => { area.current?.focus(); area.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
  };
  // An edit or deletion shows at once, on an older page too (a refetch only brings back the latest one).
  const changeComment = (cursor: number, change: Partial<CommentView>) => setLog((l) => {
    const it = l.items.get(cursor);
    return it?.comment ? { ...l, items: new Map(l.items).set(cursor, { ...it, comment: { ...it.comment, ...change } }) } : l;
  });
  const olderCursor = log.older !== undefined ? log.older : activity.data?.olderCursor ?? null;
  // A link's event on a page that would not load: the search for it stops there (Show older still tries again).
  const stuck = useRef<number | null>(null);
  const loadOlder = async (seeking?: number) => {
    if (olderCursor === null) return;
    setLoadingOlder(true);
    try {
      const page = await fetchActivity(ws, task.ref, olderCursor);
      setLog((l) => withOlder(l, page));
    } catch (e) {
      if (seeking !== undefined) stuck.current = seeking;
      toast(errorMessage(e, 'Could not load older activity'));
    } finally {
      setLoadingOlder(false);
    }
  };

  // A link from the inbox (#act-<cursor>) lands on the comment or change that caused it, loading older pages if needed.
  const { hash } = useLocation();
  const target = Number(/^#act-(\d+)$/.exec(hash)?.[1] ?? NaN);
  const landed = useRef<number | null>(null);
  useEffect(() => {
    if (!Number.isFinite(target) || landed.current === target || items.length === 0) return;
    if (target < items[0]!.cursor && olderCursor !== null) {
      if (!loadingOlder && stuck.current !== target) void loadOlder(target);
      return;
    }
    // The row itself, or the nearest one before it: related events show as one row under the first of them.
    let row: HTMLElement | null = null;
    let best = -1;
    for (const el of document.querySelectorAll<HTMLElement>('.td-row[id^="act-"]')) {
      const c = Number(el.id.slice(4));
      if (c <= target && c > best) { best = c; row = el; }
    }
    if (!row) return;
    landed.current = target;
    row.scrollIntoView({ block: 'center' });
    row.classList.add('hl');
    window.setTimeout(() => row.classList.remove('hl'), 2400);
  });

  return (
    <section className="td-activity" aria-labelledby="activity-heading">
      <h2 id="activity-heading">Activity</h2>
      {(olderCursor !== null || activity.isPending || entries.length > 0) && (
        <div className="td-thread">
          {olderCursor !== null && (
            <button type="button" className="btn btn-ghost td-older" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {loadingOlder ? 'Loading…' : 'Show older activity'}
            </button>
          )}
          {activity.isPending && <p className="td-line" style={{ padding: '0 0 20px 32px' }}>Loading activity…</p>}
          {entries.map((item, i) => (
            <ErrorBoundary key={item.id}><ActivityRow item={item} task={task} selection={selection} onSelect={onSelect} cont={continues(entries[i - 1], item)} onComment={changeComment}
              hand={item.cursor === lastHand?.cursor ? { open: handOpen, replying: replyTo?.cursor === item.cursor, onAsk: askForChanges } : undefined} /></ErrorBoundary>
          ))}
        </div>
      )}
      <Composer task={task} selection={selection} onClearSelection={() => onSelect(null)} area={area} replyTo={replyTo} onCancelReply={() => setReply(null)} />
    </section>
  );
}

function attachedLine(filenames: string[], allImages: boolean): ReactNode {
  if (filenames.length === 1) return <>attached <span className="mono small">{filenames[0]}</span></>;
  return allImages ? `added ${filenames.length} images` : `attached ${filenames.length} files`;
}

function ActivityRow({ item, task, selection, onSelect, cont = false, hand, onComment }: {
  item: ActivityItem; task: TaskDetail; selection: PageSelection; onSelect: (s: PageSelection) => void; cont?: boolean;
  /** Set on the latest raised hand: whether it still waits, and the reply wiring for "Ask for changes". */
  hand?: { open: boolean; replying: boolean; onAsk: () => void };
  onComment: (cursor: number, change: Partial<CommentView>) => void;
}) {
  const { ws, info, actors } = useWs();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  let menu: ReactNode = null;
  let filesOnly = false;
  const me = info.you.actorId;
  const name = actorName(item.actor, me, actors);
  const time = <span className="when" title={fullTime(item.createdAt)}>· {when(item.createdAt)}</span>;
  const head = (text: ReactNode) => <p className="td-line"><span className="who">{name}</span> {text} {time}</p>;
  const self = item.actor?.id === me;
  const names = (list: string[]) => joinNames(list.map((id) => (id === me ? (self ? 'yourself' : 'you') : id === item.actor?.id ? 'themselves' : actors.has(id) ? actorName(actors.get(id), me, actors, item.actor?.id) : 'someone')));
  let body: ReactNode = null;
  let line: ReactNode;
  let filesRow = false;
  const p = item.payload;
  // Files posted next to this message (attached on their own, folded in by mergeRelated).
  const posted = ids(p.files).flatMap((id) => task.attachments.filter((a) => a.id === id));
  switch (item.type) {
    case 'task_created': {
      const made = p.scheduleId ? 'created this from a schedule' : p.parentTaskId ? 'created this as a sub-task' : 'created this task';
      const also = ids(p.alsoAssigned);
      line = head(also.length ? `${made} and ${also.length === 1 && also[0] === item.actor?.id ? 'took it' : `assigned ${names(also)}`}` : made);
      break;
    }
    case 'assigned': {
      const who = ids(p.actorIds);
      line = head(who.length === 1 && who[0] === item.actor?.id ? 'took this task' : `assigned ${names(who)}`);
      break;
    }
    case 'unassigned': {
      const who = ids(p.actorIds);
      line = head(who.length === 1 && who[0] === item.actor?.id ? 'left this task' : `removed ${names(who)}`);
      break;
    }
    case 'task_updated':
      line = head(describeChanges(p));
      break;
    case 'attached': {
      const attached = ids(p.attachmentIds, p.attachmentId);
      const files = attached.flatMap((id) => task.attachments.filter((a) => a.id === id));
      const filenames = many(p.filenames, p.filename).map((f) => String(f ?? 'a file'));
      line = head(attachedLine(filenames, files.length === attached.length && files.every(isImage)));
      if (files.length) body = <AttachmentGroup files={files} selection={selection} onSelect={onSelect} />;
      filesRow = files.length > 0 && !files.some(isPdf);
      break;
    }
    case 'review_answered':
      line = head('answered the review');
      break;
    case 'github': {
      const ref = <GithubRef p={p} />;
      // GitHub's events name who did it there; the avatar says it happened on GitHub.
      const by = item.actor?.app === 'github' && p.action !== 'unlinked' && typeof p.by === 'string' && p.by ? p.by : null;
      const verb = p.action === 'linked' ? (by ? 'mentioned this in' : 'linked') : String(p.action);
      line = by ? <p className="td-line"><span className="who">{by}</span> {verb} {ref} {time}</p> : head(<>{verb} {ref}</>);
      break;
    }
    case 'task_archived':
      line = head('archived this task');
      break;
    case 'task_shared':
      line = head('made a public link to this task');
      break;
    case 'task_unshared':
      line = head('turned off the public link');
      break;
    case 'task_access_changed':
      line = head(p.openToWorkspace ? `opened this to everyone in ${info.name}` : 'limited this to the project’s members');
      break;
    case 'task_unarchived':
      line = head('restored this task from the archive');
      break;
    case 'review_requested':
      // Only the hand still waiting is amber; answered ones go quiet.
      line = <p className="td-line hand"><span className="who">{name}</span> raised a hand <HandIcon size={13} color={hand?.open ? undefined : 'var(--text-5)'} />{time}</p>;
      body = (
        <>
          {item.comment && <CommentBody comment={item.comment} actors={actors} selection={selection} onSelect={onSelect} />}
          {posted.length > 0 && <AttachmentGroup files={posted} selection={selection} onSelect={onSelect} />}
          {hand && <HandActions task={task} item={item} {...hand} />}
        </>
      );
      break;
    case 'commented': {
      const c = item.comment;
      // A files-only comment carries a generated body ("Attached 2 files"): show it as an attachment, not as a comment card.
      const files = c && !c.deleted ? c.attachments : [];
      const generated = !!c && files.length > 0 && !c.anchor
        && (c.body === `Attached ${files.length} files` || (files.length === 1 && c.body === `Attached ${files[0]!.filename}`));
      filesOnly = generated;
      if (generated) {
        line = head(attachedLine(files.map((f) => f.filename), files.every(isImage)));
        body = <AttachmentGroup files={files} selection={selection} onSelect={onSelect} />;
        filesRow = !files.some(isPdf);
        break;
      }
      line = head(c?.anchor ? <>commented <AnchorRef anchor={c.anchor} task={task} /></> : 'commented');
      body = (
        <>
          {c && (editing
            ? <CommentEditor task={task} comment={c} onDone={(saved) => { setEditing(false); if (saved !== undefined) onComment(item.cursor, { body: saved, editedAt: Date.now() }); }} />
            : <CommentBody comment={c} actors={actors} selection={selection} onSelect={onSelect} boxed />)}
          {posted.length > 0 && <AttachmentGroup files={posted} selection={selection} onSelect={onSelect} />}
        </>
      );
      break;
    }
    default:
      line = head(item.type.replace(/_/g, ' '));
  }
  // Your comments can be edited and deleted; an admin can delete anyone's. A files-only comment has no words to edit.
  const c = item.type === 'commented' && item.comment && !item.comment.deleted ? item.comment : null;
  const mine = item.actor?.id === me;
  if (c && !editing && (mine || isAdmin(info.you.role))) {
    const remove = async () => {
      const ok = await confirm({ title: 'Delete this comment?', action: 'Delete', body: c.attachments.length ? 'Its files are deleted with it.' : undefined });
      if (!ok) return;
      try {
        await api.del(wsPath(ws, `/comments/${c.id}`));
        onComment(item.cursor, { deleted: true, body: '', attachments: [] });
        void qc.invalidateQueries({ queryKey: keys.task(ws, task.ref) });
        void qc.invalidateQueries({ queryKey: keys.activity(ws, task.ref) });
      } catch (e) {
        toast(errorMessage(e, 'Could not delete the comment'));
      }
    };
    menu = (
      <RowMenu label="Comment options" className="s-more td-more">
        {(close) => (
          <>
            {mine && !filesOnly && <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); setEditing(true); }}>Edit</button>}
            <button type="button" role="menuitem" className="menu-item danger" onClick={() => { close(); void remove(); }}>Delete</button>
          </>
        )}
      </RowMenu>
    );
  }
  return (
    <div className="td-row" id={`act-${item.cursor}`}>
      <div className="td-rail">
        {item.actor && !cont ? <ActorAvatar actor={item.actor} /> : <span aria-hidden="true" className="td-rail-dot"><span /></span>}
      </div>
      <div className={`td-row-body${filesRow ? ' files' : ''}`}>
        {line}
        {body}
      </div>
      {menu}
      {confirmDialog}
    </div>
  );
}

/**
 * A comment's words, edited where they are: the text turns into the field, in the same type and place, as the brief
 * does. ⌘↵ or Save keeps the change; Escape or Cancel leaves it as it was.
 */
function CommentEditor({ task, comment, onDone }: { task: TaskDetail; comment: CommentView; onDone: (saved?: string) => void }) {
  const { ws, actors } = useWs();
  const qc = useQueryClient();
  const [start] = useState(() => toTyped(comment.body, actors));
  const [text, setText] = useState(start.text);
  const [mentions, setMentions] = useState(start.mentions);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useFitHeight(area, text);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const body = toStored(text.trim(), mentions);
  const save = async () => {
    if (!body || busy) return;
    if (body === comment.body) { onDone(); return; }
    setBusy(true);
    try {
      await api.patch(wsPath(ws, `/comments/${comment.id}`), { body });
      void qc.invalidateQueries({ queryKey: keys.activity(ws, task.ref) });
      onDone(body);
    } catch (e) {
      toast(errorMessage(e, 'Could not save the comment'));
      setBusy(false);
    }
  };
  return (
    <div className="td-edit">
      <MentionArea id={`edit-${comment.id}`} className="td-edit-input" rows={1} task={task} area={area} value={text} onChange={setText}
        mentions={mentions} onMentionsChange={setMentions}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
          if (e.key === 'Escape') { e.preventDefault(); onDone(); }
        }} />
      <div className="td-edit-foot">
        <button type="button" className="btn sm btn-primary" disabled={!body || busy} title="Save (⌘↵)" onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="btn sm btn-ghost" onClick={() => onDone()}>Cancel</button>
      </div>
    </div>
  );
}

/** Approve ticks the checks that are yours, which answers the hand; "Ask for changes" points the comment box at it. */
function HandActions({ task, item, open, replying, onAsk }: { task: TaskDetail; item: ActivityItem; open: boolean; replying: boolean; onAsk: () => void }) {
  const { ws, info } = useWs();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (info.you.kind !== 'user') return null;
  const me = info.you.actorId;
  const mine = task.criteria.filter((c) => c.ownerActorId === me);
  const pending = mine.filter((c) => !c.met);
  const approvedAt = Math.max(0, ...mine.filter((c) => c.met && c.metBy?.id === me && (c.metAt ?? 0) >= item.createdAt).map((c) => c.metAt ?? 0));
  if (approvedAt && !pending.length) {
    return <p className="td-hand-done"><Icon d={I.check} size={14} sw={1.8} color="var(--done)" />Approved by you <span className="when">· {when(approvedAt)}</span></p>;
  }
  if (!open) return null;
  const approve = async () => {
    setBusy(true);
    try {
      for (const c of pending) await api.post(wsPath(ws, `/tasks/${task.ref}/criteria`), { criterionId: c.id, met: true });
      await qc.invalidateQueries({ queryKey: keys.ws(ws) });
    } catch (e) {
      toast(errorMessage(e, 'Could not approve'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="td-hand-actions">
      {pending.length > 0 && (
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void approve()}
          title={`Ticks ${joinNames(pending.map((c) => `“${c.text}”`))}`}>
          <Icon d={I.check} size={13} sw={2} />{busy ? 'Approving…' : 'Approve'}
        </button>
      )}
      {/* Your own raised hand is not something to ask yourself to change. */}
      {item.actor?.id !== me && <button type="button" className="btn btn-secondary" aria-pressed={replying} onClick={onAsk}>Ask for changes</button>}
    </div>
  );
}

/** The question in a raised hand, short: its first question, else its first line, as plain text. */
function snippetOf(body: string, actors: Map<string, ActorRef>): string {
  const plain = mentionsToNames(body, actors).replace(/^@\S+\s+/, '').replace(/[*_`#>~]/g, '').replace(/\s+/g, ' ').trim();
  const question = /[^.!?]*\?/.exec(plain)?.[0]?.trim();
  const text = question || plain;
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

function AnchorRef({ anchor, task }: { anchor: { attachmentId: string; page?: number }; task: TaskDetail }) {
  const file = task.attachments.find((a) => a.id === anchor.attachmentId);
  return <>on {anchor.page ? `page ${anchor.page} of ` : ''}<span className="mono small">{file?.filename ?? 'a file'}</span></>;
}

function CommentBody({ comment, actors, selection, onSelect, boxed }: {
  comment: NonNullable<ActivityItem['comment']>; actors: Map<string, ActorRef>; selection: PageSelection; onSelect: (s: PageSelection) => void; boxed?: boolean;
}) {
  if (comment.deleted) return <p className="td-line" style={{ fontStyle: 'italic', color: 'var(--text-4)' }}>Comment deleted</p>;
  const text = comment.body ? <Markdown text={comment.body} actors={actors} /> : null;
  const files = comment.attachments.length > 0 ? <AttachmentGroup files={comment.attachments} selection={selection} onSelect={onSelect} /> : null;
  const edited = comment.editedAt ? <span className="td-edited" title={fullTime(comment.editedAt)}>Edited</span> : null;
  if (boxed) {
    return (
      <>
        {text && <div className="td-card">{text}{edited}</div>}
        {!text && edited}
        {files}
      </>
    );
  }
  return (
    <>
      {text && <div className="td-says">{text}</div>}
      {files}
      {edited}
    </>
  );
}

/** A pull request or issue as an event saw it: its glyph in the state it was in, its title, where it lives. */
function GithubRef({ p }: { p: Record<string, unknown> }) {
  const link = { kind: p.kind === 'issue' ? 'issue' : 'pull', state: (p.state ?? 'unknown') as GithubLink['state'] } as const;
  const name = `${String(p.repo)}#${String(p.number)}`;
  // An address that is not a web one shows as plain text.
  return (
    <a className="td-gh-ref" href={webUrl(p.url)} target="_blank" rel="noreferrer" title={name}>
      <GithubIcon link={link} size={13} />
      <span className="td-gh-ref-title">{typeof p.title === 'string' && p.title ? p.title : name}</span>
    </a>
  );
}

/** The changes that still get a line: a deliberate status, archiving. */
function describeChanges(p: Record<string, unknown>): string {
  const parts: string[] = [];
  const s = p.status as { from: TaskStatus; to: TaskStatus } | undefined;
  if (s) {
    parts.push(s.to === 'done' ? 'marked this Done' : s.to === 'canceled' ? 'canceled this' : s.to === 'blocked' ? 'marked this Blocked'
      : s.to === 'backlog' ? 'moved this to the backlog' : s.from === 'blocked' ? 'unblocked this'
      : s.from === 'backlog' ? (s.to === 'todo' ? 'queued this' : s.to === 'in_progress' ? 'started this' : 'took this out of the backlog') : 'reopened this');
  }
  if ('archived' in p) parts.push(p.archived ? 'archived this' : 'restored this');
  return parts.length ? joinNames(parts) : 'updated this';
}
