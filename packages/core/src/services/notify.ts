import type { Core } from '../core';
import type { MailMessage } from '../ports';
import { NOTIFY_KINDS } from '../schemas';
import { chunks, escapeHtml as e, headerText, parseJson } from '../util';
import { actorMap, type ActorRef } from './views';
import { buttons, facts, fileChip, footerLink, link, markdown, page, S, stack, taskHeading, who, workspaceLabel, type MailWorkspace } from './email-kit';
import { mailWorkspace } from './mail-data';
import { entries, type InboxEntry } from './inbox';
import { userPrincipal } from './people';
import { STARTER_ACTOR } from './starter';

/**
 * Emails about tasks. A person's inbox item waits a few minutes; still unread then, it is emailed once. Several on
 * one task go out as one email. Only people get them (agents are woken instead), and only what the inbox would show.
 */
const DELAY = 5 * 60_000;
const BATCH = 200;
/** What a person hears by email, unless they turned it off. Unassigned and answered reviews stay in the inbox only. */
const EMAILED = new Set<string>(NOTIFY_KINDS);

const STATUS: Record<string, string> = { backlog: 'Backlog', todo: 'Queued', needs_attention: 'Needs attention', blocked: 'Blocked', done: 'Done', canceled: 'Canceled' };
/** In progress reads as Running while an agent is on the task, Doing while only people are. As in the app. */
const statusLabel = (t: { status: string; assignees: { kind: string }[] }) =>
  t.status === 'in_progress' ? (t.assignees.some((a) => a.kind === 'agent') ? 'Running' : 'Doing') : STATUS[t.status];
const PRIORITY: Record<number, string> = { 1: 'Urgent', 2: 'High', 3: 'Medium', 4: 'Low' };

export async function sendTaskEmails(core: Core): Promise<{ sent: number; skipped: number }> {
  const now = core.now();
  const due = await core.k.selectFrom('inbox_items').select('id')
    .where('read_at', 'is', null).where('emailed_at', 'is', null).where('created_at', '<=', now - DELAY)
    .orderBy('created_at').limit(BATCH).execute();
  if (due.length === 0) return { sent: 0, skipped: 0 };
  // Claimed before sending: a run that overlaps this one finds nothing left to send.
  const claimed = (await Promise.all(chunks(due.map((r) => r.id)).map((part) => core.k.updateTable('inbox_items').set({ emailed_at: now })
    .where('id', 'in', part).where('emailed_at', 'is', null).returning(['id', 'workspace_id', 'actor_id', 'reason']).execute()))).flat();
  const people = await Promise.all(chunks([...new Set(claimed.map((r) => r.actor_id))]).map((part) => core.k.selectFrom('actors')
    .innerJoin('users', 'users.id', 'actors.user_id').select(['actors.id', 'users.id as userId', 'users.email', 'users.notifications_off'])
    .where('actors.id', 'in', part).where('actors.kind', '=', 'user').execute()))
    .then((r) => new Map(r.flat().map((p) => [p.id, { ...p, off: new Set(parseJson<string[]>(p.notifications_off, [])) }])));
  // One recipient in one workspace at a time.
  const groups = new Map<string, { workspaceId: string; actorId: string; ids: string[] }>();
  for (const r of claimed) {
    const person = people.get(r.actor_id);
    if (!person || !EMAILED.has(r.reason) || person.off.has(`email.${r.reason}`)) continue;
    const key = `${r.workspace_id}:${r.actor_id}`;
    const g = groups.get(key) ?? { workspaceId: r.workspace_id, actorId: r.actor_id, ids: [] };
    g.ids.push(r.id);
    groups.set(key, g);
  }
  let sent = 0;
  for (const g of groups.values()) {
    const person = people.get(g.actorId)!;
    try {
      const p = await userPrincipal(core, person.userId, g.workspaceId);
      // What they can still see: a task deleted, or in a private project they left, is not emailed.
      const items = (await Promise.all(chunks(g.ids).map((ids) => entries(core, p, { unreadOnly: true, limit: ids.length, ids })))).flat()
        // The starter tasks a new workspace makes are for the app, not the inbox's email.
        .filter((it) => !(it.from?.kind === 'system' && it.from.name === STARTER_ACTOR))
        // Tasks a scheduled task makes come from the schedule, not a person.
        .map((it) => it.from?.kind === 'system' && it.from.name === 'Schedule' ? { ...it, from: { ...it.from, name: 'Scheduled task' } } : it);
      if (items.length === 0) continue;
      const [ws, actors] = await Promise.all([mailWorkspace(core, g.workspaceId), actorMap(core, g.workspaceId)]);
      const byTask = new Map<string, InboxEntry[]>();
      for (const it of items) if (it.task) byTask.set(it.task.id, [...(byTask.get(it.task.id) ?? []), it]);
      for (const list of byTask.values()) {
        // Their items are already marked emailed, so one task's email failing must not take their others with it.
        try {
          const mail = await taskEmail(core, ws, actors, list.sort((a, b) => a.cursor - b.cursor), person.email);
          if (!mail) continue;
          await core.ports.mailer.send(mail);
          sent++;
        } catch (err) {
          console.error('task email', err);
        }
      }
    } catch (err) {
      // One person's failure never holds up the others; their items stay marked, so it is not retried into a loop.
      console.error('task email', err);
    }
  }
  return { sent, skipped: claimed.length - sent };
}

/** The one email for a person's new items on one task, most pressing first. */
async function taskEmail(core: Core, ws: MailWorkspace, actors: Map<string, ActorRef>, items: InboxEntry[], to: string): Promise<MailMessage | null> {
  const publicUrl = core.ports.config.publicUrl;
  const task = items[0]!.task!;
  const taskUrl = `${publicUrl}/w/${ws.slug}/t/${task.ref}`;
  const names = (id: string) => actors.get(id)?.name ?? 'someone';
  const said = (it: InboxEntry, max: number) => markdown(it.comment?.body ?? '', { names, max });
  const footer = `Sent for ${e(ws.name)} on Helmspace. &nbsp;${footerLink('Email settings', `${publicUrl}/w/${ws.slug}/settings/profile`)}`;
  /** What was said, and a link to the rest when it was cut. */
  const body = (said: { html: string; cut: boolean }, more = 'Read the rest') => stack([said.html, said.cut && link(more, taskUrl)], S[3]);
  const commented = items.filter((i) => i.comment && i.from && (i.reason === 'mentioned' || i.reason === 'completed'));
  // A question someone already answered in the meantime needs no email.
  const hand = task.status === 'needs_attention' ? items.filter((i) => i.reason === 'needs_attention').at(-1) : undefined;
  const done = items.filter((i) => i.reason === 'completed').at(-1);
  const mention = items.filter((i) => i.reason === 'mentioned').at(-1);
  const assigned = items.filter((i) => i.reason === 'assigned').at(-1);
  // The workspace, the task, then who did what and what they said: one column, no boxes.
  const head = (whoLine: string, inner: string) => [workspaceLabel(ws), taskHeading(task.ref, task.title), stack([whoLine, inner], S[3])];
  const mail = (o: { from: ActorRef | null; subject: string; preheader: string; body: string[]; text: string }): MailMessage => ({
    to,
    ...(o.from && o.from.kind !== 'system' ? { fromName: headerText(o.from.name) } : {}),
    fromLocal: ws.slug,
    subject: headerText(o.subject),
    text: `${o.text}\n\n${task.ref} ${task.title}: ${taskUrl}`,
    html: page({ title: o.subject, preheader: o.preheader, body: stack(o.body), footer }),
  });

  if (hand?.from && hand.finished) {
    const s = said(hand, 600);
    const files = hand.comment ? await core.k.selectFrom('attachments').select(['filename', 'size']).where('comment_id', '=', hand.comment.id)
      .where('status', '=', 'ready').where('deleted_at', 'is', null).limit(6).execute() : [];
    return mail({
      from: hand.from, subject: `${hand.from.name} finished ${task.ref}, for your review`, preheader: hand.comment ? firstLine(s.text) : task.title,
      text: `${hand.from.name} finished ${task.ref}, for your review.${hand.comment ? `\n\n${s.text}` : ''}`,
      body: [...head(who(hand.from, publicUrl, 'finished it, for your review', 'attention', true),
        stack([hand.comment && body(s), files.length > 0 && files.map((f) => fileChip(f.filename, size(f.size))).join('')], S[3])),
      buttons({ label: `Review ${task.ref}`, url: taskUrl })],
    });
  }
  if (hand?.from) {
    const q = said(hand, 600);
    return mail({
      from: hand.from, subject: `${hand.from.name} needs you on ${task.ref}`, preheader: firstLine(q.text), text: `${hand.from.name} needs you on ${task.ref}:\n\n${q.text}`,
      body: [...head(who(hand.from, publicUrl, 'needs you', 'attention', true), body(q, 'Read the whole question')),
        buttons({ label: `Answer ${hand.from.name}`, url: taskUrl })],
    });
  }
  if (commented.length >= 2 && !done) {
    const shown = commented.slice(-3);
    const earlier = commented.length - shown.length;
    const comments = shown.map((it) => {
      const c = said(it, 360);
      return stack([who(it.from!, publicUrl, it.reason === 'completed' ? 'finished it' : 'mentioned you'), body(c)], S[3]);
    });
    const from = [...new Set(commented.map((i) => i.from?.name).filter(Boolean))] as string[];
    return mail({
      from: null, subject: `${commented.length} new comments on ${task.ref}`, preheader: `${joinFew(from)} on ${task.title}`,
      text: shown.map((it) => `${it.from?.name}:\n${said(it, 360).text}`).join('\n\n'),
      body: [workspaceLabel(ws), taskHeading(task.ref, task.title),
        stack([earlier > 0 && link(`${earlier} earlier ${earlier === 1 ? 'comment' : 'comments'}`, taskUrl, 'text3'), ...comments], S[8]),
        buttons({ label: 'Reply', url: taskUrl })],
    });
  }
  if (done?.from) {
    const s = said(done, 600);
    const files = done.comment ? await core.k.selectFrom('attachments').select(['filename', 'size']).where('comment_id', '=', done.comment.id)
      .where('status', '=', 'ready').where('deleted_at', 'is', null).limit(6).execute() : [];
    return mail({
      from: done.from, subject: `${done.from.name} finished ${task.ref}`, preheader: done.comment ? firstLine(s.text) : task.title,
      text: `${done.from.name} finished ${task.ref}.${done.comment ? `\n\n${s.text}` : ''}`,
      body: [...head(who(done.from, publicUrl, 'finished it', 'done', true),
        stack([done.comment && body(s), files.length > 0 && files.map((f) => fileChip(f.filename, size(f.size))).join('')], S[3])),
      buttons({ label: `Open ${task.ref}`, url: taskUrl })],
    });
  }
  if (mention?.from) {
    const m = said(mention, 600);
    return mail({
      from: mention.from, subject: `${mention.from.name} mentioned you on ${task.ref}`, preheader: firstLine(m.text), text: `${mention.from.name} mentioned you on ${task.ref}:\n\n${m.text}`,
      body: [...head(who(mention.from, publicUrl, 'mentioned you'), body(m)),
        buttons({ label: 'Reply', url: taskUrl })],
    });
  }
  if (assigned?.from) {
    const t = await core.k.selectFrom('tasks').leftJoin('projects', 'projects.id', 'tasks.project_id')
      .select(['tasks.description_md', 'projects.name as project', 'projects.color']).where('tasks.id', '=', task.id).executeTakeFirst();
    const d = markdown(t?.description_md ?? '', { names, max: 400 });
    const meta = facts([
      { text: statusLabel(task) ?? '' },
      { text: PRIORITY[task.priority] ?? '' },
      { text: task.dueDate ? `Due ${new Date(`${task.dueDate}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}` : '' },
      ...(t?.project ? [{ text: t.project, color: t.color ?? '#858993' }] : []),
    ].filter((f) => f.text));
    return mail({
      from: assigned.from, subject: `${assigned.from.name} assigned you ${task.ref}`, preheader: task.title, text: `${assigned.from.name} assigned you ${task.ref}.${d.text ? `\n\n${d.text}` : ''}`,
      body: [...head(who(assigned.from, publicUrl, 'assigned you'), stack([d.text && body(d), meta], S[3])),
      buttons({ label: `Open ${task.ref}`, url: taskUrl })],
    });
  }
  return null;
}

const firstLine = (s: string) => s.split('\n').find((l) => l.trim())?.slice(0, 140) ?? '';
const joinFew = (names: string[]) => names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
function size(n: number | null): string {
  if (n === null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
