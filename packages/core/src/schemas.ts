import { z } from 'zod';
import { PROJECT_STATUSES, TASK_STATUSES, type ProjectStatus } from '@helmspace/db';
import { PROJECT_ICONS } from './project-icons';

const id = z.string().min(1).max(64);
const idempotencyKey = z.string().min(1).max(200).optional().describe('Optional. Reuse the same key when retrying so the action is not applied twice.');
const status = z.enum(TASK_STATUSES as [string, ...string[]]).describe(
  'backlog (parked: its agents are not told until it moves on), todo (queued), in_progress (being worked: use start_task), needs_attention (waiting for a person: use request_review), blocked, done, canceled',
);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const taskRef = z.string().min(1).max(64).describe('Task id, number (207) or reference (MKT-207)');
/** Names people read: no leading or trailing space, and never only space. */
const text = (max: number) => z.string().trim().min(1).max(max);
const labelName = text(60);
/** A workspace's task prefix: tasks are numbered MKT-1, MKT-2… */
export const workspaceKey = z.string().regex(/^[A-Z]{2,6}$/, 'Use 2 to 6 capital letters');

export const priority = z.number().int().min(0).max(4).describe('0 none, 1 urgent, 2 high, 3 medium, 4 low');

export const createTaskInput = z.object({
  title: text(300),
  description: z.string().max(100_000).optional(),
  status: status.optional(),
  priority: priority.optional(),
  dueDate: isoDate.optional(),
  projectId: id.optional(),
  parentTaskId: taskRef.optional(),
  assigneeIds: z.array(id).max(50).optional().describe('Actor ids of people or agents'),
  labels: z.array(labelName).max(30).optional().describe('Label names or ids'),
  criteria: z.array(z.string().min(1).max(500)).max(50).optional().describe('Acceptance criteria'),
  idempotencyKey,
});
export const createSubtaskInput = createTaskInput.required({ parentTaskId: true });

export const updateTaskInput = z.object({
  taskId: taskRef,
  title: text(300).optional(),
  description: z.string().max(100_000).optional(),
  status: status.optional(),
  priority: priority.optional(),
  dueDate: isoDate.nullable().optional(),
  projectId: id.nullable().optional(),
  labels: z.array(labelName).max(30).optional(),
  statusNote: z.string().max(140).nullable().optional().describe('One short line on progress, shown next to the task in lists, e.g. "Rendering clip 2 of 3". null clears it'),
  sortAfter: taskRef.nullable().optional().describe('Move the task right after this one (null = top)'),
  expectedUpdatedAt: z.number().int().optional().describe('Fail with a conflict if the task changed since this timestamp'),
  outsiders: z.enum(['add', 'unassign']).optional().describe('Moving into a private project whose members do not include every assignee: "unassign" takes them off; "add" adds their people to the project'),
  idempotencyKey,
});

export const listTasksInput = z.object({
  status: z.union([z.array(status), z.enum(['open', 'all'])]).optional().describe("Statuses, or 'open' (default) / 'all'"),
  assignee: z.string().optional().describe("'me', an actor id, or 'none'"),
  projectId: id.optional(),
  label: z.string().optional(),
  parentTaskId: taskRef.optional(),
  includeArchived: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  cursor: z.string().optional(),
});

export const assignInput = z.object({ taskId: taskRef, actorIds: z.array(id).min(1).max(50), idempotencyKey });
export const criterionInput = z.object({
  taskId: taskRef,
  criterionId: id.optional().describe('Omit to add a new criterion'),
  text: z.string().min(1).max(500).optional(),
  met: z.boolean().optional(),
  remove: z.boolean().optional(),
  ownerActorId: id.nullable().optional().describe('Who is responsible for checking it (a person or agent)'),
  idempotencyKey,
});
export const requestReviewInput = z.object({
  taskId: taskRef,
  message: z.string().min(1).max(20_000).describe('What you need from a person'),
  attachmentIds: z.array(id).max(20).optional(),
  idempotencyKey,
});
export const completeTaskInput = z.object({ taskId: taskRef, summary: z.string().max(20_000).optional(), idempotencyKey });
export const startTaskInput = z.object({
  taskId: taskRef,
  note: z.string().max(140).optional().describe('One short line on what you are doing first, shown next to the task, e.g. "Reading the brief"'),
});
export const archiveTaskInput = z.object({ taskId: taskRef, archived: z.boolean().default(true) });

export const anchor = z.object({ attachmentId: id, page: z.number().int().min(1).optional() });
export const addCommentInput = z.object({
  taskId: taskRef,
  body: z.string().min(1).max(50_000).describe('Markdown. Mention someone with @[actor:<actorId>]'),
  attachmentIds: z.array(id).max(20).optional(),
  anchor: anchor.optional(),
  answer: z.boolean().optional().describe("On a task waiting for a person (needs_attention): post this as your person's answer, which sends it back to work. They confirm it in their chat app first"),
  idempotencyKey,
});
export const editCommentInput = z.object({ commentId: id, body: z.string().min(1).max(50_000) });
export const deleteCommentInput = z.object({ commentId: id });
export const listActivityInput = z.object({
  taskId: taskRef,
  before: z.number().int().optional().describe('Return events before this cursor (older)'),
  limit: z.number().int().min(1).max(200).optional(),
});

export const attachFileInput = z.object({
  taskId: taskRef,
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(200),
  contentBase64: z.string().min(1).describe('File bytes, base64. Max about 5 MB; use request_upload for bigger files'),
  commentId: id.optional(),
  idempotencyKey,
});
export const attachFromUrlInput = z.object({
  taskId: taskRef,
  url: z.string().url(),
  filename: z.string().min(1).max(255).optional(),
  commentId: id.optional(),
  idempotencyKey,
});
export const requestUploadInput = z.object({
  taskId: taskRef,
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(200),
  size: z.number().int().min(1),
});
export const uploadChunkInput = z.object({
  uploadId: id.describe('The attachmentId returned by request_upload'),
  index: z.number().int().min(0).max(999).describe('Chunk number in file order, starting at 0'),
  data: z.string().min(1).describe('The chunk bytes, base64. At most 2 MB decoded'),
});
export const finalizeUploadInput = z.object({ attachmentId: id, commentId: id.optional() });
export const getAttachmentInput = z.object({ attachmentId: id });

export const getMyWorkInput = z.object({ limit: z.number().int().min(1).max(100).optional() });
export const markReadInput = z.object({
  itemIds: z.array(id).max(200).optional(),
  all: z.boolean().optional().describe('Mark everything read'),
});

export const scheduleTemplate = z.object({
  description: z.string().max(100_000).optional(),
  priority: priority.optional(),
  projectId: id.optional(),
  labels: z.array(labelName).max(30).optional(),
  assigneeIds: z.array(id).max(50).optional(),
  criteria: z.array(z.string().min(1).max(500)).max(50).optional(),
  dueInDays: z.number().int().min(0).max(365).optional(),
});
export const createScheduleInput = z.object({
  title: text(300),
  template: scheduleTemplate.default({}),
  rrule: z.string().max(500).optional().describe('iCalendar RRULE, e.g. FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=0'),
  runOnceAt: z.number().int().optional().describe('For a one-time task: epoch milliseconds'),
  timezone: z.string().min(1).max(64).default('UTC'),
});
export const updateScheduleInput = z.object({
  scheduleId: id,
  title: text(300).optional(),
  template: scheduleTemplate.optional(),
  rrule: z.string().max(500).optional(),
  runOnceAt: z.number().int().optional(),
  timezone: z.string().min(1).max(64).optional(),
  paused: z.boolean().optional(),
});
export const scheduleIdInput = z.object({ scheduleId: id });
export const projectIdInput = z.object({ projectId: id.describe('Project id from list_projects') });

/** Colors end up in CSS: only plain hex, never url(...) or other values. */
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a hex color like #7DD3FC');
export const DEFAULT_LABEL_COLOR = '#94A3B8';
const projectIcon = z.enum(PROJECT_ICONS).describe("A glyph, a status circle (backlog, todo, progress-25, progress-50, progress-75, done), or 'progress' to fill in as the project's tasks get done");
const projectSummary = z.string().trim().max(255).regex(/^[^\r\n]*$/, 'Keep the summary to one line').describe("One line under the project's name: what it is, at a glance. '' clears it");
const projectBrief = z.string().max(20_000).describe("The project's brief in markdown: its goals and the context anyone working on its tasks needs");
const projectPlan = {
  status: z.enum(PROJECT_STATUSES as [ProjectStatus, ...ProjectStatus[]]).optional().describe("planned, in_progress (the default), on_hold, completed or canceled. Completed and canceled projects leave the sidebar; their tasks stay"),
  startDate: isoDate.nullable().optional().describe('YYYY-MM-DD. null clears it'),
  targetDate: isoDate.nullable().optional().describe('YYYY-MM-DD, on or after startDate. null clears it'),
  leadId: id.nullable().optional().describe("Actor id of the person or agent who leads it ('me' for you). In a private project, someone who can see it. null clears it"),
};
export const createProjectInput = z.object({
  name: text(100), color: color.optional(), icon: projectIcon.optional(),
  private: z.boolean().optional().describe('Only its members (and their agents) can see it. You (or your person) are always in it'),
  memberIds: z.array(id).max(100).optional().describe('Actor ids of people to add to a private project; you are always in it'),
  summary: projectSummary.optional(),
  description: projectBrief.optional(),
  ...projectPlan,
});
export const projectMembersInput = z.object({ actorIds: z.array(id).min(1).max(100) });
export const createLabelInput = z.object({ name: labelName, color: color.optional() });
export const updateProjectInput = z.object({
  name: text(100).optional(), color: color.optional(), icon: projectIcon.optional(), summary: projectSummary.optional(), description: projectBrief.optional(), archived: z.boolean().optional(), private: z.boolean().optional(), ...projectPlan,
});
export const updateProjectToolInput = z.object({ projectId: id.describe('Project id from list_projects'), ...updateProjectInput.shape });
export const projectMembersToolInput = z.object({ projectId: id.describe('Project id from list_projects'), actorIds: z.array(id).min(1).max(100).describe("People's actor ids ('me' for your person)") });
export const removeProjectMemberInput = z.object({ projectId: id.describe('Project id from list_projects'), actorId: id.describe("The person's actor id") });
export const taskAccessInput = z.object({ taskId: taskRef, open: z.boolean().describe('true: everyone in the workspace sees it; false: only the project\'s members') });
export const unlinkGithubInput = z.object({ taskId: taskRef, linkId: id.describe('Link id from get_task (github)') });
export const updateLabelInput = z.object({ name: labelName.optional(), color: color.optional(), archived: z.boolean().optional() });
export const updateLabelToolInput = z.object({ labelId: id.describe('Label id from list_labels'), ...updateLabelInput.shape });
/** What a person hears about outside the inbox, and where. Each pair ("email.assigned") can be turned off. */
export const NOTIFY_KINDS = ['assigned', 'mentioned', 'needs_attention', 'completed'] as const;
export const NOTIFY_CHANNELS = ['email', 'desktop'] as const;
export type NotifyKey = `${(typeof NOTIFY_CHANNELS)[number]}.${(typeof NOTIFY_KINDS)[number]}`;
export const NOTIFY_KEYS = NOTIFY_CHANNELS.flatMap((c) => NOTIFY_KINDS.map((k) => `${c}.${k}` as NotifyKey));
export const updateProfileInput = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  /** Turns notifications on (true) or off (false), by key. Keys left out stay as they are. */
  notifications: z.partialRecord(z.enum(NOTIFY_KEYS as [NotifyKey, ...NotifyKey[]]), z.boolean()).optional(),
});
export const searchInput = z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(50).optional() });
export const changesInput = z.object({ since: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(500).optional() });
