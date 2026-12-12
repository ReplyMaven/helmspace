/** Typed client for the Helmspace JSON API. The session is an HttpOnly cookie; nothing is stored in JS. */

export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'needs_attention' | 'blocked' | 'done' | 'canceled';
export type ActorKind = 'user' | 'agent' | 'system';
export type Role = 'owner' | 'admin' | 'member';

/** `ownerId` (agents only): the actor id of the member the agent works for. `avatarUrl` (people only): their photo, or null. */
export interface ActorRef { id: string; name: string; kind: ActorKind; app?: string; ownerId?: string; inactive?: boolean; avatarUrl?: string | null }
export interface Label { id: string; name: string; color: string }
export interface TaskSummary {
  id: string; ref: string; number: number; title: string; status: TaskStatus; statusNote: string | null; priority: number;
  dueDate: string | null; projectId: string | null; parentTaskId: string | null; assignees: ActorRef[]; labels: Label[];
  createdAt: number; updatedAt: number; completedAt: number | null; archived: boolean; sortKey: string;
}
export interface Criterion { id: string; text: string; position: number; ownerActorId: string | null; met: boolean; metAt: number | null; metBy: ActorRef | null }
export interface Attachment {
  id: string; filename: string; contentType: string; size: number | null; meta: { pages?: number; width?: number; height?: number; [k: string]: unknown };
  uploadedBy: ActorRef | null; createdAt: number; commentId: string | null; url: string;
}
export type GithubState = 'open' | 'draft' | 'merged' | 'closed' | 'unknown';
/** A pull request or issue linked to a task. `title` is null until GitHub has been read. */
export interface GithubLink {
  id: string; kind: 'pull' | 'issue'; repo: string; number: number; title: string | null; state: GithubState; url: string; linkedBy: ActorRef | null; createdAt: number;
}
export interface TaskDetail extends TaskSummary {
  description: string; statusBeforeAttention: TaskStatus | null; createdBy: ActorRef | null; criteria: Criterion[];
  /** Its project's brief, when you can see the project. */
  project: { id: string; name: string; description: string } | null;
  subtasks: TaskSummary[]; attachments: Attachment[]; scheduleId: string | null; github: GithubLink[];
  /** The task's public link; `active` is false while an admin has public links off. */
  share: { url: string; createdAt: number; createdBy: ActorRef | null; active: boolean } | null;
  /** The task above whose public link shows this one too. */
  sharedThrough: { ref: string } | null;
  /** In a private project: everyone in the workspace can see it (and its sub-tasks). */
  openToWorkspace: boolean;
  /** The task above that opened it to the workspace. */
  openThrough: { ref: string } | null;
}

/** A shared task as anyone with its link sees it (/s/<token>). */
export interface PublicActor { id: string; name: string; kind: ActorKind; app?: string; avatarUrl?: string | null }
export interface PublicFile { id: string; filename: string; contentType: string; size: number | null; meta: Attachment['meta']; url: string }
export interface PublicTaskRef { ref: string; title: string; status: TaskStatus; assignees: PublicActor[] }
export interface PublicTask {
  workspace: { name: string; slug: string; logoUrl: string | null };
  root: { ref: string; title: string };
  task: {
    ref: string; title: string; status: TaskStatus; priority: number; dueDate: string | null; createdAt: number; updatedAt: number; completedAt: number | null;
    description: string; criteria: { text: string; met: boolean }[]; assignees: PublicActor[]; labels: { name: string; color: string }[];
    parent: PublicTaskRef | null; subtasks: PublicTaskRef[]; files: PublicFile[];
  };
  messages: { id: string; hand: boolean; author: PublicActor | null; body: string; createdAt: number; editedAt: number | null; files: PublicFile[] }[];
  people: PublicActor[];
}
/** Settings › GitHub. `secret` is sent to admins only. */
export interface GithubSettings {
  connected: boolean; webhookUrl: string; secret: string | null; hasToken: boolean; closeOnMerge: boolean; lastDeliveryAt: number | null; lastEvent: string | null;
}
export interface CommentView { id: string; body: string; anchor: { attachmentId: string; page?: number } | null; attachments: Attachment[]; editedAt: number | null; deleted: boolean }
export interface ActivityItem { cursor: number; id: string; type: string; actor: ActorRef | null; createdAt: number; payload: Record<string, unknown>; comment?: CommentView }
export interface InboxEntry {
  id: string; reason: string; cursor: number; createdAt: number; read: boolean; task: TaskSummary | null; from: ActorRef | null; comment: { id: string; body: string } | null;
  /** A raised hand that hands finished work back for review. */
  finished?: true;
}
export interface WorkspaceSettings { key: string; membersCanConnectAgents: boolean; openSignups: boolean; accessDomains: string[]; publicLinks: boolean }
export interface WorkspaceInfo {
  id: string; name: string; slug: string; mcpUrl: string; settings: WorkspaceSettings;
  /** Its logo, or null: it shows its first letter on its colour. */
  logoUrl: string | null;
  you: { actorId: string; kind: ActorKind; role: Role; name: string; avatarUrl?: string | null }; actors: ActorRef[];
}
export interface Me {
  user: {
    id: string; email: string; name: string; avatarUrl: string | null;
    /** Notifications turned off, as "<channel>.<kind>" ("email.assigned"). */
    notificationsOff: string[];
  };
  workspaces: { id: string; name: string; slug: string; role: Role; logoUrl: string | null }[];
  /** Requests to join that an admin has not approved. */
  requests: { workspaceName: string; status: 'pending' | 'declined'; createdAt: number }[];
}
export interface AccessRequest { id: string; email: string; name: string; avatarUrl: string | null; created_at: number }
export interface Project {
  id: string; name: string; color: string; archived_at: number | null;
  /** A glyph id, or 'progress' (fills in quarters from `progress`). */
  icon: string; progress?: { done: number; total: number };
  /** Only its members (and their agents) can see a private project. */
  private?: boolean;
  /** Actor ids of the people in a private project. */
  memberIds?: string[];
  /** False for a private project you are not in (listed for owners and admins, who can join). */
  member?: boolean;
  status: ProjectStatus;
  /** YYYY-MM-DD. */
  startDate: string | null; targetDate: string | null;
  lead: ActorRef | null;
}
/** One project, read on its own: with its brief in markdown. */
export interface ProjectDetail extends Project { description: string }
export type ProjectStatus = 'planned' | 'in_progress' | 'on_hold' | 'completed' | 'canceled';
export interface Member { id: string; actorId: string; email: string; name: string; avatarUrl: string | null; role: Role; created_at: number }
export interface Invite { id: string; email: string; role: 'admin' | 'member'; created_at: number; invitedBy: string }
export interface Agent {
  id: string; actorId: string; display_name: string; app: string; status: 'active' | 'suspended' | 'revoked'; scopes: string[];
  created_at: number; last_seen_at: number | null; approvedById: string; approvedBy: string;
  /** The agent whose app sign-in this one works through (a Grok Bot sub-agent, a Claude routine); null for the one that holds it. */
  connectionId: string | null;
  // How it starts is sent to its person only: for a teammate's agent these three are null whatever it has.
  /** Set when the agent's app subscribed to MCP Events: it starts on its own when these happen. */
  watching: { events: string[]; lastDeliveryAt: number | null; lastError: string | null; failedSince: number | null } | null;
  /** Set when a wake-up link is saved: Helmspace calls it when work lands in the agent's inbox. */
  wakeup: AgentWakeup | null;
  /** Set when a machine is connected to start this agent: its person's own, running the Helmspace runner. */
  runner: AgentRunner | null;
}
export interface AgentRunner {
  machine: string; connectedAt: number; lastSeenAt: number | null; online: boolean; lastStartedAt: number | null;
  testStartedAt: number | null; testedAt: number | null; waiting: boolean; lastError: string | null; failedSince: number | null;
  /** The runner version the machine runs, or null for a runner from before versions were sent. */
  version: string | null;
  /** What the sessions it starts may do there. */
  accessLevel: AccessLevel;
  /** Whether its harness can show the sessions in its own app (its native harness). */
  harnessView: boolean;
  /** Whether they show there: the person's choice, unless the runner's command set it. */
  showInHarness: boolean;
  /** Set by the runner's command (true on, false off); null when it follows the choice here. */
  harnessByCommand: boolean | null;
  /** Why they can't show there right now; null when they can, or when it is off. */
  harnessNote: string | null;
}
/** What a machine's sessions may do there: each harness maps the level to its own checks. */
export type AccessLevel = 'auto' | 'edit' | 'read';
export interface AgentWakeup {
  kind: 'claude_routine' | 'webhook'; host: string; lastSentAt: number | null; lastSessionUrl: string | null; checkedInAt: number | null;
  waiting: boolean; lastError: string | null; failedSince: number | null;
}
export interface ScheduleTemplate {
  description?: string; priority?: number; projectId?: string; labels?: string[]; assigneeIds?: string[]; criteria?: string[]; dueInDays?: number;
}
export interface Schedule {
  id: string; title: string; template: ScheduleTemplate; rrule: string | null; runOnceAt: number | null; timezone: string;
  nextRunAt: number | null; lastRunAt: number | null; lastStatus: string | null; lastTask: { ref: string; status: TaskStatus } | null; paused: boolean; createdBy: string | null;
}
export interface Counts {
  inboxUnread: number;
  /** The newest unread inbox item's cursor (0 when none): it grows with every new item, even on a task already unread. */
  inboxLatest: number;
  needsAttention: number; openTasks: number; schedules: number; projects: Record<string, number>; accessRequests: number;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    // A Blob (an image, say) goes as it is, with its own type.
    headers: body === undefined ? {} : { 'Content-Type': body instanceof Blob ? body.type : 'application/json' },
    body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const text = await res.text();
  const json = text ? safeJson(text) : null;
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return json as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};

export const wsPath = (ws: string, rest = '') => `/api/w/${encodeURIComponent(ws)}${rest}`;
