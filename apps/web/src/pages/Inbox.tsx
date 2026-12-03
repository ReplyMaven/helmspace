import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, wsPath, type InboxEntry, type TaskSummary } from '../api';
import { Group } from '../components/Group';
import { HandIcon, I, Icon, StatusIcon } from '../components/icons';
import { HeaderActions, PageHeader } from '../components/Shell';
import { prefetchTaskOnHover, useInbox, useWs } from '../data';
import { useQueryView, useSessionState, useWsAction } from '../hooks';
import { useRowKeys } from '../shortcuts';
import { actorName, fullTime, mentionsToNames, plainText, statusLabel, when } from '../lib';
import { Button, Empty, LinkButton, ListRow, LoadError, RowText, Skel, SkeletonRows } from '../ui';
import { DocTitle as TabTitle } from '../components/Meta';

const REASON: Record<string, string> = {
  assigned: 'assigned you',
  unassigned: 'removed you from this task',
  mentioned: 'mentioned you',
  commented: 'commented',
  needs_attention: 'raised a hand',
  review_answered: 'answered your review',
  completed: 'finished this task',
};

/** The word before an update, and its tone (a class on `.ibx-chip`). */
const CHIP: Record<string, { text: string; tone: string }> = {
  needs_attention: { text: 'Needs you', tone: 'attn' },
  mentioned: { text: 'Mention', tone: 'mention' },
  assigned: { text: 'Assigned', tone: 'assigned' },
  completed: { text: 'Done', tone: 'done' },
};

/** When one event gave you several items (a raised hand that also @mentions you), the one shown. */
const RANK = ['needs_attention', 'review_answered', 'mentioned', 'commented', 'assigned', 'completed', 'unassigned'];
const rank = (reason: string) => { const i = RANK.indexOf(reason); return i < 0 ? RANK.length : i; };

/** Everything the inbox holds about one task: shown as one row, its newest update on top. */
interface Thread {
  key: string;
  task: TaskSummary | null;
  /** One per event, newest first. */
  updates: InboxEntry[];
  /** Every item behind the row, to mark read together. */
  ids: string[];
  unread: boolean;
  /** Where opening it lands: the first update not read yet, else the newest. */
  landAt: number;
  needsYou: boolean;
}

function threads(entries: InboxEntry[]): Thread[] {
  const byTask = new Map<string, InboxEntry[]>();
  for (const e of entries) {
    const key = e.task?.id ?? e.id;
    byTask.set(key, [...(byTask.get(key) ?? []), e]);
  }
  return [...byTask.entries()].map(([key, items]) => {
    const byEvent = new Map<number, InboxEntry>();
    for (const e of items) {
      const had = byEvent.get(e.cursor);
      if (!had || rank(e.reason) < rank(had.reason)) byEvent.set(e.cursor, e);
    }
    const updates = [...byEvent.values()].sort((a, b) => b.cursor - a.cursor);
    const unreadUpdates = updates.filter((u) => items.some((i) => i.cursor === u.cursor && !i.read));
    const task = items[0]!.task;
    return {
      key,
      task,
      updates,
      ids: items.map((i) => i.id),
      unread: unreadUpdates.length > 0,
      landAt: (unreadUpdates.at(-1) ?? updates[0]!).cursor,
      // A raised hand to you that's still up: it stays on top until it's answered, read or not.
      needsYou: !!task && task.status === 'needs_attention' && items.some((i) => i.reason === 'needs_attention'),
    };
  }).sort((a, b) => b.updates[0]!.cursor - a.updates[0]!.cursor);
}

type Fold = 'needs' | 'unread' | 'read';

export function InboxPage() {
  const { ws, info, actors } = useWs();
  const inbox = useInbox(ws);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const listRef = useRef<HTMLDivElement>(null);
  useRowKeys(listRef, '.lrow');
  const [collapsed, setCollapsed] = useSessionState<Partial<Record<Fold, boolean>>>('inbox:folded', {});
  const markOne = useWsAction();
  const markAll = useWsAction();
  const markRead = (body: { itemIds?: string[]; all?: boolean }) => api.post(wsPath(ws, '/inbox/read'), body);
  const all = useMemo(() => threads(inbox.data ?? []), [inbox.data]);
  const state = useQueryView({ data: inbox.data ? all : undefined, error: inbox.error, isPending: inbox.isPending });
  const needs = all.filter((t) => t.needsYou);
  const unread = all.filter((t) => !t.needsYou && t.unread);
  const read = all.filter((t) => !t.needsYou && !t.unread);
  const open = (t: Thread) => {
    const ids = (inbox.data ?? []).filter((e) => !e.read && t.ids.includes(e.id)).map((e) => e.id);
    if (ids.length) void markOne.run(() => markRead({ itemIds: ids }), { fail: 'Could not mark it read' });
    if (t.task) navigate(`/w/${ws}/t/${t.task.ref}#act-${t.landAt}`);
  };

  const row = (t: Thread, inNeeds: boolean) => {
    const e = t.updates[0]!;
    // A raised hand someone already answered no longer "needs you"; inside "Needs you" the chip would only repeat the group.
    const answered = e.reason === 'needs_attention' && !!t.task && t.task.status !== 'needs_attention';
    const chip = inNeeds && e.reason === 'needs_attention' ? null : answered ? { text: 'Answered', tone: 'answered' } : CHIP[e.reason];
    const who = actorName(e.from ? actors.get(e.from.id) ?? e.from : null, info.you.actorId, actors);
    const excerpt = e.comment?.body ? plainText(mentionsToNames(e.comment.body, actors)).slice(0, 220) : '';
    const earlier = t.updates.length - 1;
    const bright = t.unread || inNeeds;
    return (
      <div key={t.key} role="listitem">
        <ListRow as="button" density="lg" onClick={() => open(t)} className={bright ? 'ibx-row' : 'ibx-row read'} data-ref={t.task?.ref}
          {...(t.task ? prefetchTaskOnHover(qc, ws, t.task.ref) : {})}>
          {!t.unread && <span className="sr">Read: </span>}
          <span className="ibx-icon">
            {t.task ? <StatusIcon status={t.task.status} assignees={t.task.assignees} /> : <Icon d={I.inbox} size={14} color="var(--text-4)" />}
          </span>
          {t.task && <span className="sr">{statusLabel(t.task.status, t.task.assignees)}: </span>}
          <RowText title={t.task?.title ?? 'A task you can no longer open'} sub={
            <>
              {t.task && <span className="ref ibx-ref">{t.task.ref}</span>}
              {chip && <span className={`ibx-chip ${chip.tone}`}>{chip.text}</span>}
              <b>{who}</b> {REASON[e.reason] ?? e.reason.replace(/_/g, ' ')}{excerpt ? `: “${excerpt}”` : ''}
            </>
          } />
          <span className="ibx-side">
            <span title={fullTime(e.createdAt)}>{when(e.createdAt)}</span>
            {earlier > 0 && <span className="ibx-more">{earlier} earlier</span>}
          </span>
        </ListRow>
      </div>
    );
  };

  const group = (key: Fold, label: string, list: Thread[]) => list.length > 0 && (
    <Group key={key} label={label} count={list.length} open={!collapsed[key]} onToggle={() => setCollapsed({ ...collapsed, [key]: !collapsed[key] })}
      icon={key === 'needs' ? <HandIcon size={14} /> : undefined}>
      <div role="list">{list.map((t) => row(t, key === 'needs'))}</div>
    </Group>
  );

  return (
    <main className="main">
      <TabTitle title="Inbox" />
      <PageHeader title="Inbox">
        {all.some((t) => t.unread) && (
          <Button variant="ghost" icon={I.check} disabled={markAll.pending}
            onClick={() => void markAll.run(() => markRead({ all: true }), { fail: 'Could not mark them read' })}>
            <span className="hdr-label">Mark all read</span>
          </Button>
        )}
        <HeaderActions />
      </PageHeader>
      {state === 'loading' ? (
        <InboxSkeleton />
      ) : state === 'error' ? (
        <LoadError what="your inbox" error={inbox.error!} onRetry={() => void inbox.refetch()} />
      ) : state === 'empty' ? (
        <Empty glyph={<Icon d={I.inbox} color="var(--text-3)" />} title="Your inbox is empty">
          <LinkButton to={`/w/${ws}/tasks?assignee=me`}>View tasks assigned to you</LinkButton>
        </Empty>
      ) : (
        <>
          <div className="list" ref={listRef}>
            {group('needs', 'Needs you', needs)}
            {group('unread', 'New', unread)}
            {group('read', 'Earlier', read)}
          </div>
          <p className="list-note ibx-note">
            <Link to={`/w/${ws}/tasks?assignee=me`}>See all tasks assigned to you</Link>
          </p>
        </>
      )}
    </main>
  );
}

const SKELETON = [58, 44, 66, 50];

/** Rows laid out as the inbox lays them out: status, the title over its update, when. */
function InboxSkeleton() {
  return (
    <SkeletonRows label="Loading your inbox" className="list" widths={SKELETON}
      row={(w) => {
        const i = SKELETON.indexOf(w);
        return (
          <ListRow density="lg">
            <span className="ibx-icon"><Skel shape="circle" w={14} i={i} /></span>
            <span className="row-text ibx-skel">
              <Skel w={`${w}%`} i={i} />
              <Skel w={`${w - 18}%`} h={6} i={i} />
            </span>
            <Skel w={36} i={i} />
          </ListRow>
        );
      }} />
  );
}
