import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, wsPath, type ActorRef, type InboxEntry, type Me } from './api';
import { useCounts } from './data';
import { mentionsToNames, plainText } from './lib';

/** What a person can hear about outside the inbox, by the server's names. Each goes by email and to the desktop. */
export const NOTIFY_KINDS = [
  { kind: 'assigned', label: 'Assigned to you' },
  { kind: 'mentioned', label: 'Mentioned' },
  { kind: 'needs_attention', label: 'An agent needs you' },
  { kind: 'completed', label: 'An agent finished' },
] as const;
export type NotifyChannel = 'email' | 'desktop';

export const notifyOn = (me: Me, channel: NotifyChannel, kind: string) => !me.user.notificationsOff.includes(`${channel}.${kind}`);

/** This browser's answer about desktop notifications: not asked yet, allowed, blocked, or it can't show them. */
export type DesktopPermission = NotificationPermission | 'unsupported';
const permissionNow = (): DesktopPermission => ('Notification' in window ? Notification.permission : 'unsupported');

export function useDesktopPermission(): [DesktopPermission, () => Promise<void>] {
  const [state, setState] = useState(permissionNow);
  // Changed in the browser's site settings while the page is open.
  useEffect(() => {
    let status: PermissionStatus | undefined;
    const sync = () => setState(permissionNow());
    void navigator.permissions?.query({ name: 'notifications' }).then((s) => { status = s; s.addEventListener('change', sync); }).catch(() => undefined);
    return () => status?.removeEventListener('change', sync);
  }, []);
  const ask = async () => {
    if (!('Notification' in window)) return;
    await Notification.requestPermission();
    setState(permissionNow());
  };
  return [state, ask];
}

/** What a desktop notification says, as the email's subject does. */
function describe(it: InboxEntry, actors: Map<string, ActorRef>): { title: string; body: string } | null {
  if (!it.task) return null;
  const who = it.from?.kind === 'system' && it.from.name === 'Schedule' ? 'Scheduled task' : it.from?.name ?? 'Someone';
  const said = it.comment?.body ? plainText(mentionsToNames(it.comment.body, actors)).slice(0, 180) : '';
  const ref = it.task.ref;
  switch (it.reason) {
    case 'assigned': return { title: `${who} assigned you ${ref}`, body: it.task.title };
    case 'mentioned': return { title: `${who} mentioned you on ${ref}`, body: said || it.task.title };
    case 'needs_attention': return { title: `${who} needs you on ${ref}`, body: said || it.task.title };
    case 'completed': return { title: `${who} finished ${ref}`, body: said || it.task.title };
    default: return null;
  }
}

const iconFor = (from: ActorRef | null) =>
  from?.kind === 'agent' && from.app && ['claude', 'grokbot', 'muse', 'dots'].includes(from.app) ? `/email/${from.app}.png` : from?.avatarUrl ?? '/email/helmspace.png';

/**
 * While Helmspace is open but not in front, new inbox items show as desktop notifications: the kinds the person
 * left on, once this browser allows them. Several tabs show one each, replaced by the same tag.
 */
export function useDesktopNotifications(ws: string, me: Me | undefined, actors: Map<string, ActorRef>) {
  const latest = useCounts(ws).data?.inboxLatest;
  const navigate = useNavigate();
  const seen = useRef<Set<string> | null>(null);
  const last = useRef<number | undefined>(undefined);
  const live = useRef({ me, actors, navigate });
  live.current = { me, actors, navigate };
  useEffect(() => { seen.current = null; last.current = undefined; }, [ws]);
  useEffect(() => {
    if (latest === undefined || !('Notification' in window)) return;
    const grew = last.current === undefined || latest > last.current;
    last.current = latest;
    // Only a new unread item can need a notification; the first look just learns what was already there.
    if (!grew) return;
    let stale = false;
    void api.get<InboxEntry[]>(wsPath(ws, '/inbox?unread=true')).then((items) => {
      if (stale) return;
      const first = seen.current === null;
      const known = seen.current ?? new Set<string>();
      seen.current = known;
      const fresh = items.filter((it) => !known.has(it.id)).sort((a, b) => a.cursor - b.cursor);
      for (const it of fresh) known.add(it.id);
      const { me: who, actors: names, navigate: go } = live.current;
      if (first || !who || Notification.permission !== 'granted' || (document.visibilityState === 'visible' && document.hasFocus())) return;
      // A burst (a dozen handoffs at once) shows its newest three.
      for (const it of fresh.slice(-3)) {
        if (!notifyOn(who, 'desktop', it.reason)) continue;
        const text = describe(it, names);
        if (!text) continue;
        const n = new Notification(text.title, { body: text.body, tag: it.id, icon: iconFor(it.from) });
        n.onclick = () => {
          window.focus();
          go(`/w/${ws}/t/${it.task!.ref}`);
          n.close();
        };
      }
    }).catch(() => undefined);
    return () => { stale = true; };
  }, [ws, latest]);
}
