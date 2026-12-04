import { McpServer, ProtocolError } from '@modelcontextprotocol/server';
import { z, ZodError } from 'zod';
import {
  agents, comments, Core, HelmspaceError, events, files, inbox, labels, people, projects, RPC, schedules, schemas as s, tasks, type Principal,
} from '@helmspace/core';

/** On every tool: which of the connection's agents is calling. */
const AGENT_FIELD = {
  agent: z.string().max(80).optional().describe('Your name in Helmspace, when your instructions give you one ("In Helmspace you are …"). Several agents can share one connection; leave it out if you have no such line.'),
};

const INSTRUCTIONS = `Helmspace is the team's task list. You are an assignee like any teammate.
Start with get_my_work: it lists open tasks assigned to you and unread inbox items (mentions, feedback from people, answered reviews). Tasks in the backlog are parked: they are not in get_my_work, and you start them only when someone queues them.
Work a task: get_task for the brief, its project's brief and acceptance criteria, then start_task before you begin, so people see it Running. Keep a one-line statusNote current with update_task as you go (e.g. "Drafting slide 3 of 7"), add_comment to post progress and results with files attached, set_criterion as you meet criteria.
When you need a person (approval, a decision, review), call request_review: the task moves to Needs attention and people are notified. When finished, complete_task.
Several agents can share one connection. If your instructions say "In Helmspace you are <name>", pass agent: "<name>" on every call, so the work is yours and shows under your name.
Mention someone in a comment with @[actor:<actorId>] (ids from list_actors). Mark inbox items you handled with mark_read.
When you open a pull request for a task, put the task's ref (e.g. MKT-12) in its title or branch name, or post the PR's link in a comment: Helmspace links it to the task (get_task lists it under github), and if the workspace connected GitHub, the task is marked done when the PR merges.
Attach files with attach_file (base64, up to about 5 MB, works from any environment), attach_from_url (Helmspace downloads a public URL), or for big files request_upload, then the bytes (PUT to the upload URL, or base64 chunks with upload_chunk if your environment can't reach Helmspace directly), then finalize_upload.
Helmspace offers MCP Events (task.assigned, task.mentioned, task.commented, review.answered). If your app can subscribe to events, subscribing to task.assigned means new work reaches you without anyone prompting you.`;

type Handler<I> = (core: Core, p: Principal, input: I) => Promise<unknown>;

/** A handler's return value that is already a tool result, sent as is. */
class Prebuilt {
  constructor(readonly value: object) {}
}

function result(value: unknown) {
  const structured = value === undefined || value === null ? { ok: true } : Array.isArray(value) ? { items: value } : (value as Record<string, unknown>);
  return { content: [{ type: 'text' as const, text: JSON.stringify(structured, null, 2) }], structuredContent: structured };
}

function failure(e: unknown) {
  const message =
    e instanceof HelmspaceError ? `${e.code}: ${e.message}` : e instanceof ZodError ? `invalid: ${e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` : 'internal error';
  if (!(e instanceof HelmspaceError) && !(e instanceof ZodError)) console.error(e);
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

/**
 * Builds the MCP server for one request, bound to one caller. A fresh instance per request keeps
 * responses from ever crossing between clients.
 */
export function buildMcpServer(core: Core, p: Principal): McpServer {
  const server = new McpServer({ name: 'helmspace', version: '0.1.0' }, {
    instructions: INSTRUCTIONS,
    // MCP Events: `events` is what ChatGPT reads; the extensions entry is SEP-3415's form. The SDK's capability
    // type does not know `events`, but it passes through to initialize and server/discover.
    capabilities: { events: {}, extensions: { 'io.modelcontextprotocol/events': {} } } as Record<string, object>,
  });
  registerEvents(server, core, p);

  const tool = <S extends z.ZodObject>(
    name: string,
    description: string,
    inputSchema: S,
    run: Handler<z.infer<S>>,
    hints: { readOnly?: boolean; destructive?: boolean; idempotent?: boolean; openWorld?: boolean } = {},
  ) => {
    server.registerTool(
      name,
      {
        description,
        inputSchema: inputSchema.extend(AGENT_FIELD),
        annotations: { readOnlyHint: !!hints.readOnly, destructiveHint: !!hints.destructive, idempotentHint: !!hints.idempotent || !!hints.readOnly, openWorldHint: !!hints.openWorld },
      },
      (async ({ agent, ...input }: z.infer<S> & { agent?: string }) => {
        try {
          const out = await run(core, await agents.asAgent(core, p, agent), input as z.infer<S>);
          return out instanceof Prebuilt ? out.value : result(out);
        } catch (e) {
          return failure(e);
        }
      }) as never,
    );
  };
  const empty = z.object({});
  const taskOnly = z.object({ taskId: s.taskRef });

  // Order is deliberate and stable (clients cache tool lists).
  tool('get_my_work', 'Open tasks assigned to you plus unread inbox items. Start here.', s.getMyWorkInput, (c, pr, i) => inbox.getMyWork(c, pr, i), { readOnly: true });
  tool('mark_read', 'Mark inbox items as handled.', s.markReadInput, (c, pr, i) => inbox.markRead(c, pr, i), { idempotent: true });
  tool('list_tasks', 'List tasks with filters (status, assignee, project, label, parent).', s.listTasksInput, (c, pr, i) => tasks.listTasks(c, pr, i), { readOnly: true });
  tool('get_task', "Full task: description, its project's brief, acceptance criteria, sub-tasks, assignees, files, linked GitHub pull requests and issues.", taskOnly, (c, pr, i) => tasks.getTask(c, pr, i.taskId), { readOnly: true });
  tool('search_tasks', 'Full-text search over task titles and descriptions.', s.searchInput, (c, pr, i) => tasks.searchTasks(c, pr, i), { readOnly: true });
  tool('list_activity', "A task's activity thread: comments, files and changes, oldest first.", s.listActivityInput, (c, pr, i) => comments.listActivity(c, pr, i), { readOnly: true });
  tool('get_updates', 'Everything that changed in the workspace after a cursor (0 for the start).', s.changesInput, (c, pr, i) => inbox.changesSince(c, pr, i), { readOnly: true });
  tool('create_task', 'Create a task, optionally with assignees, labels and acceptance criteria.', s.createTaskInput, (c, pr, i) => tasks.createTask(c, pr, i));
  tool('update_task', 'Change title, description, status, a short progress note (statusNote), priority, due date, project, labels or order.', s.updateTaskInput, (c, pr, i) => tasks.updateTask(c, pr, i));
  tool('create_subtask', 'Create a sub-task under a task.', s.createSubtaskInput, (c, pr, i) => tasks.createTask(c, pr, i));
  tool('assign_task', 'Add assignees: people, or agents that work for the same person as you (the member who connected you). Other people\'s agents are reached by assigning their person.', s.assignInput, (c, pr, i) => tasks.assign(c, pr, i), { idempotent: true });
  tool('unassign_task', 'Remove assignees.', s.assignInput, (c, pr, i) => tasks.unassign(c, pr, i), { destructive: true, idempotent: true });
  tool('archive_task', 'Archive (or unarchive) a task. Not while it waits for a person: a raised hand or a person\'s criterion still open.', s.archiveTaskInput, (c, pr, i) => tasks.archiveTask(c, pr, i), { destructive: true, idempotent: true });
  tool('set_criterion', 'Add an acceptance criterion, change or remove one, or mark one met/unmet. Criteria owned by a person are theirs to check: you cannot tick, change or remove them, and you cannot close the task while one is open; use request_review.', s.criterionInput, (c, pr, i) => tasks.setCriterion(c, pr, i));
  tool('request_review', 'Raise a hand: move the task to Needs attention with a message for people.', s.requestReviewInput, (c, pr, i) => tasks.requestReview(c, pr, i));
  tool('start_task', 'Say you are working on a task now: it moves to Running, with an optional one-line note. Call it before you work a task. A task waiting for a person (needs_attention) stays with them.', s.startTaskInput, (c, pr, i) => tasks.startTask(c, pr, i), { idempotent: true });
  tool('complete_task', 'Mark a task done, optionally with a summary comment.', s.completeTaskInput, (c, pr, i) => tasks.completeTask(c, pr, i));
  tool('add_comment', 'Post a comment (markdown) with optional attachments and a page anchor.', s.addCommentInput, (c, pr, i) => comments.addComment(c, pr, i));
  tool('edit_comment', 'Edit one of your comments.', s.editCommentInput, (c, pr, i) => comments.editComment(c, pr, i), { idempotent: true });
  tool('delete_comment', 'Delete one of your comments.', s.deleteCommentInput, (c, pr, i) => comments.deleteComment(c, pr, i), { destructive: true, idempotent: true });
  tool('attach_file', 'Attach a file sent as base64, up to about 5 MB. Works from any environment.', s.attachFileInput, (c, pr, i) => files.attachFile(c, pr, i));
  tool('attach_from_url', 'Attach a file that Helmspace downloads from a public URL (up to 25 MB; use request_upload for bigger files).', s.attachFromUrlInput, (c, pr, i) => files.attachFromUrl(c, pr, i), { openWorld: true });
  tool('request_upload', 'Start an upload of a large file. Then send the bytes one of two ways: PUT them to uploadUrl if your environment can reach Helmspace directly, or otherwise send the file in base64 chunks with upload_chunk (works from any environment). Then call finalize_upload.', s.requestUploadInput, (c, pr, i) => files.requestUpload(c, pr, i));
  tool('upload_chunk', 'Send one base64 chunk (up to 2 MB decoded) of an upload started with request_upload. Number chunks 0, 1, 2... in file order; they may arrive in any order, and resending an index replaces it. When all are sent, call finalize_upload.', s.uploadChunkInput, (c, pr, i) => files.uploadChunk(c, pr, i), { idempotent: true });
  tool('finalize_upload', 'Finish an upload started with request_upload, once its bytes are PUT or all its chunks are sent.', s.finalizeUploadInput, (c, pr, i) => files.finalizeUpload(c, pr, i), { idempotent: true });
  // Images and PDFs come back as content the model can see, not only as a URL most chat agents cannot open.
  tool('get_attachment', 'Read an attachment. Text comes inline; images and PDFs up to 4 MB come back as viewable content; anything else as a short-lived download URL.', s.getAttachmentInput, async (c, pr, i) => {
    const meta = await files.getAttachment(c, pr, i);
    const bytes = await files.attachmentContent(c, pr, i.attachmentId);
    if (!bytes) return meta;
    const base = result(meta);
    const extra = bytes.contentType === 'application/pdf'
      ? { type: 'resource' as const, resource: { uri: meta.url, mimeType: bytes.contentType, blob: bytes.base64 } }
      : { type: 'image' as const, data: bytes.base64, mimeType: bytes.contentType };
    return new Prebuilt({ ...base, content: [...base.content, extra] });
  }, { readOnly: true });
  tool('list_actors', 'People, and the agents you can assign (those that work for the same person as you), with their actor ids. An agent\'s ownerId is the person it works for.', empty, (c, pr) => people.listActors(c, pr), { readOnly: true });
  tool('list_projects', 'Projects you can see, completed and canceled ones included, with status, start and target dates, lead, and progress (done and total top-level tasks; canceled ones not counted). A private project shows only to its members, and its tasks only to them and their agents; you see what your person sees.', empty, (c, pr) => projects.listProjects(c, pr), { readOnly: true });
  tool('get_project', "A project with its brief (goals and context for the work in it), status, dates, lead and progress.", s.projectIdInput, (c, pr, i) => projects.getProject(c, pr, i.projectId), { readOnly: true });
  tool('create_project', 'Create a project, open to everyone in the workspace, optionally with a brief, a status, start and target dates and a lead. Only people can make a private one.', s.createProjectInput, (c, pr, i) => projects.createProject(c, pr, i));
  tool('update_project', "Change a project's status, start or target date, or lead; only the fields you give change. Renaming, the brief, archiving and who can see it are for people.", s.updateProjectPlanInput, (c, pr, { projectId, ...i }) => projects.updateProject(c, pr, projectId, i), { idempotent: true });
  tool('list_labels', 'Labels in the workspace.', empty, (c, pr) => labels.listLabels(c, pr), { readOnly: true });
  tool('create_label', 'Create a label.', s.createLabelInput, (c, pr, i) => labels.createLabel(c, pr, i));
  tool('list_schedules', 'Scheduled tasks (repeating and one-time).', empty, (c, pr) => schedules.listSchedules(c, pr), { readOnly: true });
  tool('create_schedule', 'Schedule a task: repeating (RRULE without DTSTART, e.g. FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0) or one-time (runOnceAt). Set timezone (IANA, e.g. America/New_York); it defaults to UTC. Give BYHOUR and BYMINUTE, or it runs at the minute the rule was set. At most hourly. Needs the schedules:write scope.', s.createScheduleInput, (c, pr, i) => schedules.createSchedule(c, pr, i));
  tool('update_schedule', 'Change a schedule: only the fields you give change. paused: true pauses it, paused: false resumes it. rrule and runOnceAt are mutually exclusive: giving one makes the schedule repeating or one-time. Needs the schedules:write scope.', s.updateScheduleInput, (c, pr, i) => schedules.updateSchedule(c, pr, i));
  tool('delete_schedule', 'Delete a schedule. Needs the schedules:write scope.', s.scheduleIdInput, (c, pr, i) => schedules.deleteSchedule(c, pr, i), { destructive: true, idempotent: true });

  return server;
}

const RPC_CODES: Partial<Record<HelmspaceError['code'], number>> = {
  not_found: RPC.NOT_FOUND,
  forbidden: RPC.FORBIDDEN,
  unauthorized: RPC.FORBIDDEN,
  invalid: RPC.INVALID_PARAMS,
  conflict: RPC.INVALID_PARAMS,
  rate_limited: RPC.RESOURCE_EXHAUSTED,
  too_large: RPC.INVALID_PARAMS,
};

/** Maps service errors to JSON-RPC errors for the events/* methods. */
function rpcError(e: unknown): never {
  if (e instanceof events.EventError) throw new ProtocolError(e.code, e.message, e.data);
  if (e instanceof ZodError) throw new ProtocolError(RPC.INVALID_PARAMS, `Invalid params: ${e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  if (e instanceof HelmspaceError) throw new ProtocolError(RPC_CODES[e.code] ?? RPC.INTERNAL, e.message);
  console.error('events', e);
  throw new ProtocolError(RPC.INTERNAL, 'internal error');
}

/** events/list, events/subscribe and events/unsubscribe (webhook delivery only). */
function registerEvents(server: McpServer, core: Core, p: Principal) {
  const wrap = <T>(run: () => Promise<T>) => run().catch(rpcError);
  server.server.setRequestHandler('events/list', { params: z.object({ cursor: z.string().nullish() }).passthrough().optional() }, () => wrap(() => events.listEvents(p)) as never);
  server.server.setRequestHandler('events/subscribe', { params: events.subscribeParams }, (params) => wrap(() => events.subscribe(core, p, params)) as never);
  server.server.setRequestHandler('events/unsubscribe', { params: events.unsubscribeParams }, (params) => wrap(() => events.unsubscribe(core, p, params)) as never);
}
