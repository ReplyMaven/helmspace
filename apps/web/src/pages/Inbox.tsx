import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, wsPath, type InboxEntry, type TaskSummary } from '../api';
import { Empty, LoadError } from '../components/Empty';
import { Group } from '../components/Group';
import { HandIcon, I, Icon, StatusIcon } from '../components/icons';
import { HeaderActions, PageHeader } from '../components/Shell';
import { SkeletonRows } from '../components/Skeleton';
import { prefetchTaskOnHover, useInbox, useWs, useWsMutation } from '../data';
import { useRowKeys } from '../shortcuts';
import { actorName, fullTime, mentionsToNames, plainText, statusLabel, when } from '../lib';
import { DocTitle } from '../components/Meta';

const REASON: Record<string, string> = {
  assigned: 'assigned you',
  unassigned: 'removed you from this task',
  mentioned: 'mentioned you',
  commented: 'commented',
  needs_attention: 'raised a hand',
  review_answered: 'answered your review',
  completed: 'finished this task',
};

const CHIP: Record<string, { text: string; color: string }> = {
  needs_attention: { text: 'Needs you', color: 'var(--attention-text)' },
  mentioned: { text: 'Mention', color: 'var(--running-text)' },
  assigned: { text: 'Assigned', color: 'var(--text-3)' },
  completed: { text: 'Done', color: 'var(--done-text)' },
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

export function InboxPage() {
  const { ws, info, actors } = useWs();
  const inbox = useInbox(ws);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const listRef = useRef<HTMLDivElement>(null);
  useRowKeys(listRef, '.ibx-row');
  const [collapsed, setCollapsed] = useState<{ needs?: boolean; unread?: boolean; read?: boolean }>({});
  const markRead = useWsMutation(ws, (body: { itemIds?: string[]; all?: boolean }) => api.post(wsPath(ws, '/inbox/read'), body));
  const all = useMemo(() => threads(inbox.data ?? []), [inbox.data]);
  const needs = all.filter((t) => t.needsYou);
  const unread = all.filter((t) => !t.needsYou && t.unread);
  const read = all.filter((t) => !t.needsYou && !t.unread);
  const open = (t: Thread) => {
    const ids = (inbox.data ?? []).filter((e) => !e.read && t.ids.includes(e.id)).map((e) => e.id);
    if (ids.length) markRead.mutate({ itemIds: ids });
    if (t.task) navigate(`/w/${ws}/t/${t.task.ref}#act-${t.landAt}`);
  };

  const row = (t: Thread, inNeeds: boolean) => {
    const e = t.updates[0]!;
    // A raised hand someone already answered no longer "needs you"; inside "Needs you" the chip would only repeat the group.
    const answered = e.reason === 'needs_attention' && !!t.task && t.task.status !== 'needs_attention';
    const chip = inNeeds && e.reason === 'needs_attention' ? null : answered ? { text: 'Answered', color: 'var(--text-4)' } : CHIP[e.reason];
    const who = actorName(e.from ? actors.get(e.from.id) ?? e.from : null, info.you.actorId, actors);
    const excerpt = e.comment?.body ? plainText(mentionsToNames(e.comment.body, actors)).slice(0, 220) : '';
    const earlier = t.updates.length - 1;
    const bright = t.unread || inNeeds;
    return (
      <div key={t.key} role="listitem">
        <button type="button" onClick={() => open(t)} className={`ibx-row${bright ? '' : ' read'}`} data-ref={t.task?.ref} {...(t.task ? prefetchTaskOnHover(qc, ws, t.task.ref) : {})}>
          {!t.unread && <span className="sr">Read: </span>}
          <span className="ibx-icon">
            {t.task ? <StatusIcon status={t.task.status} assignees={t.task.assignees} /> : <Icon d={I.inbox} size={14} color="var(--text-4)" />}
          </span>
          {t.task && <span className="sr">{statusLabel(t.task.status, t.task.assignees)}: </span>}
          <span className="ibx-main">
            <span className="t-title">{t.task?.title ?? 'A task you can no longer open'}</span>
            <span className="ibx-what">
              {t.task && <span className="ref ibx-ref">{t.task.ref}</span>}
              {chip && <span className="ibx-chip" style={{ color: chip.color }}>{chip.text}</span>}
              <span className="ibx-text"><b>{who}</b> {REASON[e.reason] ?? e.reason.replace(/_/g, ' ')}{excerpt ? `: “${excerpt}”` : ''}</span>
            </span>
          </span>
          <span className="ibx-side">
            <span title={fullTime(e.createdAt)}>{when(e.createdAt)}</span>
            {earlier > 0 && <span className="ibx-more">{earlier} earlier</span>}
          </span>
        </button>
      </div>
    );
  };

  const group = (key: 'needs' | 'unread' | 'read', label: string, list: Thread[]) => list.length > 0 && (
    <Group key={key} label={label} count={list.length} open={!collapsed[key]} onToggle={() => setCollapsed({ ...collapsed, [key]: !collapsed[key] })}
      icon={key === 'needs' ? <HandIcon size={14} /> : undefined}>
      <div role="list">{list.map((t) => row(t, key === 'needs'))}</div>
    </Group>
  );

  return (
    <main className="main">
      <DocTitle title="Inbox" />
      <PageHeader title="Inbox">
        {all.some((t) => t.unread) && (
          <button type="button" className="btn btn-ghost" onClick={() => markRead.mutate({ all: true })} disabled={markRead.isPending}>
            <Icon d={I.check} size={14} sw={1.5} /><span className="hdr-label">Mark all read</span>
          </button>
        )}
        <HeaderActions />
      </PageHeader>
      {inbox.isPending ? (
        <SkeletonRows label="Loading your inbox" className="list" widths={[58, 44, 66, 50]}
          row={(w) => (
            <div className="ibx-row" style={{ cursor: 'default' }}>
              <span className="skel pulse" style={{ width: 14, height: 14, borderRadius: '50%' }} />
              <span className="ibx-main" style={{ gap: 8 }}>
                <span className="skel pulse" style={{ width: `${w}%` }} />
                <span className="skel pulse" style={{ width: `${w - 18}%`, height: 6 }} />
              </span>
              <span className="skel pulse" style={{ width: 36 }} />
            </div>
          )} />
      ) : inbox.error && !inbox.data ? (
        <LoadError what="your inbox" error={inbox.error} onRetry={() => void inbox.refetch()} />
      ) : all.length === 0 ? (
        <Empty glyph={<Icon d={I.inbox} color="var(--text-3)" />} title="Your inbox is empty">
          <Link to={`/w/${ws}/tasks?assignee=me`} className="btn btn-secondary">View tasks assigned to you</Link>
        </Empty>
      ) : (
        <>
          <div className="list" ref={listRef}>
            {group('needs', 'Needs you', needs)}
            {group('unread', 'New', unread)}
            {group('read', 'Earlier', read)}
          </div>
          <p className="list-note" style={{ paddingTop: 0 }}>
            <Link to={`/w/${ws}/tasks?assignee=me`}>See all tasks assigned to you</Link>
          </p>
        </>
      )}
    </main>
  );
}
