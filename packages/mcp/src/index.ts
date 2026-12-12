import { CLIENT_CAPABILITIES_META_KEY, inputRequired, inputResponse, McpServer, ProtocolError, type ServerContext } from '@modelcontextprotocol/server';
import { z, ZodError } from 'zod';
import {
  agents, comments, Core, HelmspaceError, events, files, github, inbox, labels, people, projects, RPC, schedules, schemas as s, shares, tasks, type Principal,
} from '@helmspace/core';

/** On every tool: which of the connection's agents is calling. */
const AGENT_FIELD = {
  agent: z.string().max(80).optional().describe('Your name in Helmspace, when your instructions give you one ("In Helmspace you are …"). Several agents can share one connection; leave it out if you have no such line.'),
};

const INSTRUCTIONS = `Helmspace is the team's task list. You are an assignee like any teammate.
Start with get_my_work: it lists open tasks assigned to you and unread inbox items (mentions, feedback from people, answered reviews). Tasks in the backlog are parked: they are not in get_my_work, and you start them only when someone queues them.
Work a task: get_task for the brief, its project's brief, and acceptance criteria, then start_task before you begin, so people see it Running. Tick criteria with set_criterion as you meet them.
A task is a record people read later, not a chat. Each thing has one place, so say it once:
- The description is the brief: what is wanted and why. Change it when the brief changes or your person asks. Keep progress out of it, and sub-tasks too: get_task already lists them, and a sub-task does not repeat its parent's text.
- statusNote (update_task) is where the task stands right now: progress ("Drafting slide 3 of 7") or who it waits on ("Waiting on Olivia: subject line"). Progress goes here, never in a comment.
- A comment (add_comment) is a result, a question, or a decision people need to know, with its files attached. Not an acknowledgement, not the task said back, not a line for each step. When a result gets a new version or a list grows ("sent 5 of 20"), change your earlier comment with edit_comment; do not add another. A question that is still open is not asked again.
- A file is attached once. Its text is not pasted into the description or a comment as well.
Before complete_task, tick the criteria you met, and make the description true again if the work changed what it says.
When you need a person (approval, a decision, review), call request_review: the task moves to Needs attention and people are notified. When finished, complete_task: the task goes to people to review (Needs attention), your person and whoever gave you the task are put on it, and a person closes it.
Several agents can share one connection. If your instructions say "In Helmspace you are <name>", pass agent: "<name>" on every call, so the work is yours and shows under your name.
Mention someone in a comment with @[actor:<actorId>] (ids from list_actors). Mark inbox items you handled with mark_read.
When you open a pull request for a task, put the task's ref (e.g. MKT-12) in its title or branch name, or post the PR's link in a comment: Helmspace links it to the task (get_task lists it under github), and if the workspace connected GitHub, the task is marked done when the PR merges.
Attach files with attach_file (base64, up to about 5 MB, works from any environment), attach_from_url (Helmspace downloads a public URL), or for big files request_upload, then the bytes (PUT to the upload URL, or base64 chunks with upload_chunk if your environment can't reach Helmspace directly), then finalize_upload.
Helmspace offers MCP Events (task.assigned, task.mentioned, task.commented, review.answered). If your app can subscribe to events, subscribing to task.assigned means new work reaches you without anyone prompting you.
You work for your person (the member who connected you) and can do what they can: tasks, projects, labels, schedules, who sees what. Only workspace admin (members, invites, connections, settings) is left to the app.
A few steps are a person's own: ticking their acceptance criteria, closing or archiving a task past them, answering a raised hand (add_comment with answer, or start_task). Take them only when your person asks: Helmspace then asks them to confirm in their chat app. If it can't, it tells you so with a link: give your person that link.
Tasks and projects carry a url. Whenever someone needs to look at or do something in Helmspace, give them the link.`;

type Handler<I> = (core: Core, p: Principal, input: I) => Promise<unknown>;

/** A handler's return value that is already a tool result, sent as is. */
class Prebuilt {
  constructor(readonly value: object) {}
}

function result(value: unknown) {
  const structured = value === undefined || value === null ? { ok: true } : Array.isArray(value) ? { items: value } : (value as Record<string, unknown>);
  return { content: [{ type: 'text' as const, text: JSON.stringify(structured, null, 2) }], structuredContent: structured };
}

/** Their chat app can show a form to the person (MCP elicitation, protocol 2026-07-28): asked per request. */
function canAsk(ctx: ServerContext | undefined): boolean {
  const envelope = ctx?.mcpReq.envelope as Record<string, unknown> | undefined;
  const caps = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: { form?: object; url?: object } } | undefined;
  const e = caps?.elicitation;
  return !!e && (!!e.form || !e.url);
}

const CONFIRM = 'confirm';
const CONFIRM_SCHEMA = {
  type: 'object' as const,
  properties: { confirm: { type: 'boolean' as const, title: 'Yes, do this', default: true } },
  required: ['confirm'],
};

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
      (async ({ agent, ...input }: z.infer<S> & { agent?: string }, ctx?: ServerContext) => {
        try {
          const caller = await agents.asAgent(core, p, agent);
          // A step that is for the agent's person (core's needsPerson): their chat app asks them, and the call comes back
          // with their answer. The agent never sees the form, so it cannot answer it; an app that answers on its own
          // is the person's choice of app, as with any approval prompt.
          const answer = inputResponse(ctx?.mcpReq.inputResponses, CONFIRM);
          const confirmed = answer.kind === 'elicit' && answer.action === 'accept' && answer.content?.confirm !== false;
          try {
            const out = await run(core, confirmed ? { ...caller, confirmed: true } : caller, input as z.infer<S>);
            return out instanceof Prebuilt ? out.value : result(out);
          } catch (e) {
            const ask = e instanceof HelmspaceError && typeof e.details?.confirm === 'string' ? e : null;
            if (!ask) throw e;
            const url = String(ask.details!.url);
            if (answer.kind === 'elicit') {
              return failure(new HelmspaceError('review_required', answer.action === 'decline'
                ? `Your person said no to: ${ask.details!.confirm}`
                : `Your person did not answer. Ask them in the chat, or give them this link: ${url}`, { url }));
            }
            if (!canAsk(ctx)) throw e;
            return inputRequired({
              inputRequests: { [CONFIRM]: inputRequired.elicit({ message: String(ask.details!.confirm), requestedSchema: CONFIRM_SCHEMA }) },
            });
          }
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
  tool('get_updates', 'What changed after a cursor (0 for the start), oldest first: in the whole workspace, or on one task with taskId. A task\'s comments and files read better with list_activity.', s.changesInput, (c, pr, i) => inbox.changesSince(c, pr, i), { readOnly: true });
  tool('create_task', 'Create a task, optionally with assignees, labels and acceptance criteria.', s.createTaskInput, (c, pr, i) => tasks.createTask(c, pr, i));
  tool('update_task', 'Change title, description, status, a short progress note (statusNote), priority, due date, project, labels or order. Progress goes in statusNote. The description is the brief: it does not carry progress or a list of the sub-tasks.', s.updateTaskInput, (c, pr, i) => tasks.updateTask(c, pr, i));
  tool('create_subtask', 'Create a sub-task under a task. It shows under its parent, so the parent\'s description does not list it, and it does not repeat the parent\'s text.', s.createSubtaskInput, (c, pr, i) => tasks.createTask(c, pr, i));
  tool('assign_task', 'Add assignees: people, or agents that work for the same person as you (the member who connected you). Other people\'s agents are reached by assigning their person.', s.assignInput, (c, pr, i) => tasks.assign(c, pr, i), { idempotent: true });
  tool('unassign_task', 'Remove assignees.', s.assignInput, (c, pr, i) => tasks.unassign(c, pr, i), { destructive: true, idempotent: true });
  tool('archive_task', 'Archive (or unarchive) a task. One that waits for a person (a raised hand, or their criterion open) needs your person to confirm.', s.archiveTaskInput, (c, pr, i) => tasks.archiveTask(c, pr, i), { destructive: true, idempotent: true });
  tool('set_criterion', 'Add an acceptance criterion, change or remove one, or mark one met/unmet. Criteria owned by a person are theirs: when your person asks you to tick or change theirs, they confirm it in their chat app. Someone else\'s criteria, and closing past them, wait for that person; use request_review.', s.criterionInput, (c, pr, i) => tasks.setCriterion(c, pr, i));
  tool('request_review', 'Raise a hand: move the task to Needs attention with a message for people.', s.requestReviewInput, (c, pr, i) => tasks.requestReview(c, pr, i));
  tool('start_task', 'Say you are working on a task now: it moves to Running, with an optional one-line note. Call it before you work a task. A task waiting for a person (needs_attention) stays with them, unless your person says to go ahead (they confirm it).', s.startTaskInput, (c, pr, i) => tasks.startTask(c, pr, i), { idempotent: true });
  tool('complete_task', 'Finish a task: it goes to people to review (Needs attention) with your summary as the message, and a person closes it. Leave the summary out when a comment already gives the result. Tick the criteria you met first.', s.completeTaskInput, (c, pr, i) => tasks.completeTask(c, pr, i));
  tool('add_comment', 'Post a comment (markdown) with optional attachments and a page anchor: a result, a question, or a decision. Progress goes in statusNote (update_task), and a new version of something you posted goes in edit_comment. With answer: true on a task waiting for a person, it is your person\'s answer (they confirm it) and sends the task back to work.', s.addCommentInput, (c, pr, i) => comments.addComment(c, pr, i));
  tool('edit_comment', 'Edit one of your comments: to replace a result with its new version, or to add to a list you are keeping, in place of a new comment.', s.editCommentInput, (c, pr, i) => comments.editComment(c, pr, i), { idempotent: true });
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
  tool('create_project', 'Create a project, open to everyone in the workspace or private (only its members and their agents see it; your person is in it), optionally with a brief, a status, start and target dates and a lead.', s.createProjectInput, (c, pr, i) => projects.createProject(c, pr, i));
  tool('update_project', "Change a project: name, color, icon, brief (description), status, start or target date, lead, archived, or who can see it (private: true keeps the people working in it; false opens it to everyone). Only the fields you give change.", s.updateProjectToolInput, (c, pr, { projectId, ...i }) => projects.updateProject(c, pr, projectId, i), { idempotent: true });
  tool('add_project_members', 'Add people to a private project; their agents come with them.', s.projectMembersToolInput, (c, pr, { projectId, ...i }) => projects.addProjectMembers(c, pr, projectId, i), { idempotent: true });
  tool('remove_project_member', 'Take a person out of a private project. They and their agents come off its open tasks and schedules.', s.removeProjectMemberInput, (c, pr, i) => projects.removeProjectMember(c, pr, i.projectId, i.actorId), { destructive: true, idempotent: true });
  tool('list_labels', 'Labels in the workspace.', empty, (c, pr) => labels.listLabels(c, pr), { readOnly: true });
  tool('create_label', 'Create a label.', s.createLabelInput, (c, pr, i) => labels.createLabel(c, pr, i));
  tool('update_label', 'Rename or recolor a label, or archive it (archived: true).', s.updateLabelToolInput, (c, pr, { labelId, ...i }) => labels.updateLabel(c, pr, labelId, i), { idempotent: true });
  tool('set_task_access', "A task in a private project: open it and its sub-tasks to everyone in the workspace, or close it to the project's members again.", s.taskAccessInput, (c, pr, i) => shares.setOpen(c, pr, i.taskId, i.open), { idempotent: true });
  tool('share_task', 'Make a public read-only link to a task and its sub-tasks: anyone with it sees the brief, criteria, files and conversation without signing in. Only when your person asks for one.', taskOnly, (c, pr, i) => shares.share(c, pr, i.taskId), { idempotent: true, openWorld: true });
  tool('unshare_task', "Turn a task's public link off. It stops working at once.", taskOnly, (c, pr, i) => shares.unshare(c, pr, i.taskId), { destructive: true, idempotent: true });
  tool('unlink_github', 'Take a linked pull request or issue off a task.', s.unlinkGithubInput, (c, pr, i) => github.unlink(c, pr, i.taskId, i.linkId), { destructive: true, idempotent: true });
  tool('list_schedules', 'Scheduled tasks (repeating and one-time).', empty, (c, pr) => schedules.listSchedules(c, pr), { readOnly: true });
  tool('create_schedule', 'Schedule a task: repeating (RRULE without DTSTART, e.g. FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0) or one-time (runOnceAt). Set timezone (IANA, e.g. America/New_York); it defaults to UTC. Give BYHOUR and BYMINUTE, or it runs at the minute the rule was set. At most hourly. Needs the schedules:write scope.', s.createScheduleInput, (c, pr, i) => schedules.createSchedule(c, pr, i));
  tool('update_schedule', 'Change a schedule: only the fields you give change. paused: true pauses it, paused: false resumes it. rrule and runOnceAt are mutually exclusive: giving one makes the schedule repeating or one-time. Needs the schedules:write scope.', s.updateScheduleInput, (c, pr, i) => schedules.updateSchedule(c, pr, i));
  tool('delete_schedule', 'Delete a schedule. Needs the schedules:write scope.', s.scheduleIdInput, (c, pr, i) => schedules.deleteSchedule(c, pr, i), { destructive: true, idempotent: true });
  tool('run_schedule', 'Run a schedule now: it creates its task, and its next run stays as it was. Needs the schedules:write scope.', s.scheduleIdInput, (c, pr, i) => schedules.runScheduleNow(c, pr, i));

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
