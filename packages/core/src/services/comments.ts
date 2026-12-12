import type { z } from 'zod';
import type { TasksTable } from '@helmspace/db';
import type { Batch } from '../batch';
import type { Core } from '../core';
import { forbidden, invalid, needsPerson, notFound } from '../errors';
import { actsAsPerson, isAdmin, requireScope, type Principal } from '../principal';
import { addCommentInput, anchor, deleteCommentInput, editCommentInput, listActivityInput } from '../schemas';
import { chunks, opKey, parseJson, uuid7 } from '../util';
import { actorMap, attachmentView, taskLink, type ActorRef, type AttachmentView } from './views';
import { signedFileUrl } from './files';
import { agentOwnerFor, ANY_OWNER, outsiders, outsiderSentence, taskProject } from './access';
import { linkFromText, syncAfterCommit } from './github';
import { answerByReply, handsOf, questionsFor, replyAnswer, sessionDetails } from './runners';

const MENTION = /@\[actor:([A-Za-z0-9-]{1,64})\]/g;

/** Keeps the mention lookup under D1's 100 bound values and the inbox fan-out small. */
const MAX_MENTIONS = 20;

function parseMentions(body: string): string[] {
  return [...new Set([...body.matchAll(MENTION)].map((m) => m[1]!))];
}

export interface CommentView {
  id: string;
  body: string;
  anchor: { attachmentId: string; page?: number } | null;
  attachments: AttachmentView[];
  editedAt: number | null;
  deleted: boolean;
}

export interface ActivityItem {
  cursor: number;
  id: string;
  type: string;
  actor: ActorRef | null;
  createdAt: number;
  payload: Record<string, unknown>;
  comment?: CommentView;
}

export function insertComment(core: Core, b: Batch, taskId: string, body: string, now: number, at?: z.infer<typeof anchor>): string {
  const id = uuid7(now);
  b.add(core.k.insertInto('comments').values({
    id, workspace_id: b.workspaceId, task_id: taskId, actor_id: b.actorId, body_md: body,
    anchor: at ? JSON.stringify(at) : null, created_at: now, edited_at: null, deleted_at: null,
  }));
  return id;
}

/** Attaches already-uploaded files (ready, same task, not yet on a comment) to a comment. */
export async function linkAttachments(core: Core, p: Principal, b: Batch, taskId: string, commentId: string, ids: string[]) {
  if (!ids.length) return;
  const rows = await core.k.selectFrom('attachments').select(['id', 'task_id', 'status', 'comment_id', 'actor_id']).where('id', 'in', ids).where('workspace_id', '=', p.workspaceId).execute();
  for (const id of ids) {
    const a = rows.find((r) => r.id === id);
    if (!a || a.task_id !== taskId) throw invalid(`Attachment ${id} does not belong to this task`);
    if (a.status !== 'ready') throw invalid(`Attachment ${id} has not finished uploading`);
    // Only your own files: otherwise deleting your comment would delete someone else's file with it.
    if (a.actor_id !== p.actorId) throw invalid(`Attachment ${id} was uploaded by someone else`);
    if (a.comment_id) throw invalid(`Attachment ${id} is already on a comment`);
  }
  b.add(core.k.updateTable('attachments').set({ comment_id: commentId }).where('id', 'in', ids).where('comment_id', 'is', null));
}

/**
 * People answering a raised hand (or an agent whose person confirmed the answer): the task returns to its previous
 * status and the agent hears about it. The status change is part of the answer (review_answered carries it), not a
 * change of its own: no task_updated for it.
 */
export async function answerReviewIfNeeded(core: Core, p: Principal, b: Batch, task: TasksTable): Promise<void> {
  if (!actsAsPerson(p) || task.status !== 'needs_attention') return;
  // A question from a session on the agent's machine, raised last, is answered with its own buttons (or a yes or no),
  // not by a comment. A review raised after one is answered, and the task still waits on the question.
  const hands = await handsOf(core, task);
  if (hands.waitsOnQuestion) return;
  if (hands.questions.length) {
    if (hands.review !== null) await notifyReviewAnswered(core, b, task);
    return;
  }
  const to = task.status_before_attention ?? 'in_progress';
  b.add(core.k.updateTable('tasks').set({ status: to, status_before_attention: null }).where('id', '=', task.id));
  await notifyReviewAnswered(core, b, task, { status: { from: 'needs_attention', to } });
}

/** Tells the agent that raised the hand that a person responded. Closing the task answers it too, with no more work to do: then the agent is not woken. */
export async function notifyReviewAnswered(core: Core, b: Batch, task: TasksTable, payload: Record<string, unknown> = {}, tell = true): Promise<void> {
  const requester = await core.k
    .selectFrom('activity_events')
    .select('actor_id')
    .where('task_id', '=', task.id)
    .where('type', '=', 'review_requested')
    .orderBy('cursor', 'desc')
    .limit(1)
    .executeTakeFirst();
  b.event('review_answered', task.id, payload);
  if (requester && tell) b.inbox([requester.actor_id], task.id, 'review_answered');
}

/**
 * Mentions name people or agents of the workspace. In a private project, a newly mentioned actor must be able to
 * see the task; `alreadyMentioned` (an edited comment's earlier mentions) keep their place.
 */
async function validateMentions(core: Core, p: Principal, task: TasksTable, mentioned: string[], alreadyMentioned: string[] = []) {
  if (mentioned.length > MAX_MENTIONS) throw invalid(`Mention at most ${MAX_MENTIONS} people or agents in one comment`);
  if (!mentioned.length) return;
  const found = await core.k.selectFrom('actors').leftJoin('agents', 'agents.id', 'actors.agent_id').leftJoin('users as owner', 'owner.id', 'agents.approved_by_user_id')
    .select(['actors.id', 'actors.display_name', 'agents.approved_by_user_id as agentOwner', 'owner.name as ownerName'])
    .where('actors.workspace_id', '=', p.workspaceId).where('actors.id', 'in', mentioned).where('actors.kind', '!=', 'system').execute();
  const missing = mentioned.filter((m) => !found.some((f) => f.id === m));
  if (missing.length) throw invalid(`Unknown mention: ${missing.join(', ')}`);
  const added = mentioned.filter((m) => !alreadyMentioned.includes(m));
  // An agent works for its person, the same rule as assigning: a teammate reaches it on a task it is assigned to, and
  // through its person anywhere else.
  const owner = agentOwnerFor(p);
  const theirs = found.filter((f) => added.includes(f.id) && f.agentOwner && owner !== ANY_OWNER && f.agentOwner !== owner);
  if (theirs.length) {
    const onTask = await assignedAgents(core, task.id);
    const off = theirs.find((f) => !onTask.includes(f.id));
    if (off) {
      const who = off.ownerName ?? 'the person who connected it';
      throw forbidden(`${off.display_name} works for ${who} and is not on this task. Mention ${who} instead.`);
    }
  }
  const project = await taskProject(core, task);
  const out = await outsiders(core, p.workspaceId, project, added);
  if (out.length) throw invalid(`${outsiderSentence(out, project!)}, so they can't see this task. Add them to the project first.`);
}

export async function addComment(core: Core, p: Principal, raw: z.input<typeof addCommentInput>): Promise<{ commentId: string }> {
  const input = addCommentInput.parse(raw);
  requireScope(p, 'comments:write');
  return core.idempotent(p, opKey('add_comment', input.idempotencyKey), async () => {
    const task = await core.task(p, input.taskId);
    // An agent posting its person's answer to a raised hand: theirs to confirm.
    if (input.answer && task.status === 'needs_attention' && p.kind === 'agent' && !p.confirmed) {
      const link = await taskLink(core, task);
      const excerpt = input.body.length > 400 ? `${input.body.slice(0, 400)}…` : input.body;
      throw needsPerson(`Post this as your answer on ${link.name}, and send it back to work?\n\n${excerpt}`, link.url);
    }
    await core.checkQuota(p);
    const now = core.now();
    const mentioned = parseMentions(input.body);
    await validateMentions(core, p, task, mentioned);
    if (input.anchor) {
      const a = await core.k.selectFrom('attachments').select('task_id').where('id', '=', input.anchor.attachmentId).executeTakeFirst();
      if (!a || a.task_id !== task.id) throw invalid('Anchor attachment is not on this task');
    }
    // "yes" or "no" from the person a session asked: its answer, as Allow or Deny would be.
    const reply = await replyAnswer(core, p, task, input.body);
    const b = core.batch(p);
    const id = insertComment(core, b, task.id, input.body, now, input.anchor);
    for (const actorId of mentioned) b.add(core.k.insertInto('mentions').values({ comment_id: id, actor_id: actorId }));
    await linkAttachments(core, p, b, task.id, id, input.attachmentIds ?? []);
    const links = await linkFromText(core, b, task.id, input.body);
    b.add(core.k.updateTable('tasks').set({ updated_at: now }).where('id', '=', task.id));
    b.event('commented', task.id, { commentId: id });
    b.inbox(mentioned, task.id, 'mentioned');
    if (actsAsPerson(p)) {
      // Agents assigned to the task hear about feedback from people even without a mention, unless it is parked in the backlog.
      // An answer to a session's question goes back to that session; nothing new for the agents to read.
      const agents = task.status === 'backlog' || reply ? [] : await assignedAgents(core, task.id);
      b.inbox(agents.filter((a) => !mentioned.includes(a)), task.id, 'commented');
      await answerReviewIfNeeded(core, p, b, task);
    }
    const result = { commentId: id };
    b.idempotent(opKey('add_comment', input.idempotencyKey), result);
    await b.commit();
    if (reply) await answerByReply(core, p, reply);
    syncAfterCommit(core, p.workspaceId, links);
    return result;
  });
}

async function loadEditableComment(core: Core, p: Principal, commentId: string) {
  const comment = await core.k.selectFrom('comments').selectAll().where('id', '=', commentId).where('workspace_id', '=', p.workspaceId).executeTakeFirst();
  if (!comment || comment.deleted_at) throw notFound('Comment');
  // Not found, too, when its task is in a private project the caller is not in.
  const task = await core.task(p, comment.task_id);
  if (comment.actor_id !== p.actorId && !isAdmin(p)) throw forbidden('You can only change your own comments');
  return { comment, task };
}

export async function editComment(core: Core, p: Principal, raw: z.input<typeof editCommentInput>): Promise<void> {
  const input = editCommentInput.parse(raw);
  requireScope(p, 'comments:write');
  const { comment: c, task } = await loadEditableComment(core, p, input.commentId);
  await core.checkQuota(p);
  const mentioned = parseMentions(input.body);
  const before = (await core.k.selectFrom('mentions').select('actor_id').where('comment_id', '=', c.id).execute()).map((r) => r.actor_id);
  await validateMentions(core, p, task, mentioned, before);
  const now = core.now();
  const b = core.batch(p);
  b.add(core.k.updateTable('comments').set({ body_md: input.body, edited_at: now }).where('id', '=', c.id));
  b.add(core.k.deleteFrom('mentions').where('comment_id', '=', c.id));
  for (const actorId of mentioned) b.add(core.k.insertInto('mentions').values({ comment_id: c.id, actor_id: actorId }));
  const links = await linkFromText(core, b, c.task_id, input.body);
  b.event('comment_edited', c.task_id, { commentId: c.id });
  b.inbox(mentioned.filter((m) => !before.includes(m)), c.task_id, 'mentioned');
  await b.commit();
  syncAfterCommit(core, p.workspaceId, links);
}

export async function deleteComment(core: Core, p: Principal, raw: z.input<typeof deleteCommentInput>): Promise<void> {
  const input = deleteCommentInput.parse(raw);
  requireScope(p, 'comments:write');
  const { comment: c } = await loadEditableComment(core, p, input.commentId);
  await core.checkQuota(p);
  const now = core.now();
  const b = core.batch(p);
  b.add(core.k.updateTable('comments').set({ deleted_at: now, body_md: '' }).where('id', '=', c.id));
  b.add(core.k.updateTable('attachments').set({ deleted_at: now }).where('comment_id', '=', c.id));
  b.event('comment_deleted', c.task_id, { commentId: c.id });
  await b.commit();
}

/** The task's activity thread, oldest first, paged backwards with `before`. */
export async function listActivity(core: Core, p: Principal, raw: z.input<typeof listActivityInput>): Promise<{ items: ActivityItem[]; olderCursor: number | null }> {
  const input = listActivityInput.parse(raw);
  requireScope(p, 'tasks:read');
  const task = await core.task(p, input.taskId);
  const limit = input.limit ?? 50;
  let q = core.k.selectFrom('activity_events').selectAll().where('workspace_id', '=', p.workspaceId).where('task_id', '=', task.id);
  if (input.before !== undefined) q = q.where('cursor', '<', input.before);
  const rows = await q.orderBy('cursor', 'desc').limit(limit + 1).execute();
  const page = rows.slice(0, limit).reverse();
  const actors = await actorMap(core, p.workspaceId);
  const commentIds = [...new Set(page.map((e) => parseJson<{ commentId?: string }>(e.payload, {}).commentId).filter((x): x is string => !!x))];
  const parts = chunks(commentIds);
  const [comments, attachments] = await Promise.all([
    Promise.all(parts.map((part) => core.k.selectFrom('comments').selectAll().where('id', 'in', part).execute())).then((r) => r.flat()),
    Promise.all(parts.map((part) => core.k.selectFrom('attachments').selectAll().where('comment_id', 'in', part).where('status', '=', 'ready').where('deleted_at', 'is', null).execute()))
      .then((r) => r.flat().sort((a, b) => a.created_at - b.created_at)),
  ]);
  const items: ActivityItem[] = [];
  for (const e of page) {
    const payload = parseJson<Record<string, unknown>>(e.payload, {});
    const item: ActivityItem = { cursor: e.cursor, id: e.id, type: e.type, actor: actors.get(e.actor_id) ?? null, createdAt: e.created_at, payload };
    const c = typeof payload.commentId === 'string' ? comments.find((x) => x.id === payload.commentId) : undefined;
    if (c && (e.type === 'commented' || e.type === 'review_requested')) {
      item.comment = {
        id: c.id,
        body: c.deleted_at ? '' : c.body_md,
        anchor: parseJson(c.anchor, null),
        editedAt: c.edited_at,
        deleted: c.deleted_at !== null,
        attachments: c.deleted_at
          ? []
          : await Promise.all(attachments.filter((a) => a.comment_id === c.id).map(async (a) => attachmentView(a, actors, await signedFileUrl(core, a.id)))),
      };
    }
    items.push(item);
  }
  // How to open a session on the agent's machine (its folder there, its link) is for the agent's person only.
  const started = items.filter((i) => i.type === 'session_started' && typeof i.payload.runnerSessionId === 'string');
  if (started.length) {
    const details = await sessionDetails(core, p, started.map((i) => i.payload.runnerSessionId as string));
    for (const i of started) i.payload = { machine: i.payload.machine, ...details.get(i.payload.runnerSessionId as string) };
  }
  // A question shows how it stands now: still waiting (its buttons), answered, or ran out. What it asks (a file or a
  // command on the machine) shows to the agent's person only.
  const asked = items.filter((i) => i.type === 'permission_asked' && typeof i.payload.questionId === 'string');
  if (asked.length) {
    const questions = await questionsFor(core, p, asked.map((i) => i.payload.questionId as string));
    for (const i of asked) i.payload = { ...i.payload, answer: 'expired', ...questions.get(i.payload.questionId as string) };
  }
  return { items, olderCursor: rows.length > limit ? page[0]!.cursor : null };
}

/** The agents assigned to a task. */
export async function assignedAgents(core: Core, taskId: string): Promise<string[]> {
  return (await core.k.selectFrom('task_assignees').innerJoin('actors', 'actors.id', 'task_assignees.actor_id').select('actors.id')
    .where('task_assignees.task_id', '=', taskId).where('actors.kind', '=', 'agent').execute()).map((r) => r.id);
}
