import type { ColumnType, CompiledQuery, Kysely } from 'kysely';

export type Role = 'owner' | 'admin' | 'member';
export type ActorKind = 'user' | 'agent' | 'system';
export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'needs_attention' | 'blocked' | 'done' | 'canceled';
export const TASK_STATUSES: TaskStatus[] = ['backlog', 'todo', 'in_progress', 'needs_attention', 'blocked', 'done', 'canceled'];
export const OPEN_STATUSES: TaskStatus[] = ['backlog', 'todo', 'in_progress', 'needs_attention', 'blocked'];
/** Open, and released for work: what an agent picks up. A task in the backlog is parked until someone queues it. */
export const WORK_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'needs_attention', 'blocked'];
export type ProjectStatus = 'planned' | 'in_progress' | 'on_hold' | 'completed' | 'canceled';
export const PROJECT_STATUSES: ProjectStatus[] = ['planned', 'in_progress', 'on_hold', 'completed', 'canceled'];

export interface WorkspacesTable { id: string; name: string; slug: string; settings: string; created_at: number; /** avatars/<workspaceId>/<random>.<ext>, or null. */ logo_key: string | null }
export interface WorkspaceCountersTable { workspace_id: string; next_task_number: number; next_event_cursor: number }
export interface UsersTable {
  id: string; email: string; name: string; avatar_key: string | null; created_at: number;
  /** JSON array of the notifications turned off ("email.assigned", "desktop.completed", …). Defaults to none. */
  notifications_off: ColumnType<string, string | undefined, string>;
}
export interface MembersTable { workspace_id: string; user_id: string; role: Role; created_at: number; left_at: number | null }
export interface AgentsTable {
  id: string; workspace_id: string; display_name: string; app: string; oauth_client_id: string | null;
  approved_by_user_id: string; scopes: string; status: 'active' | 'suspended' | 'revoked'; created_at: number; last_seen_at: number | null;
  /** The agent whose app sign-in this one works through; null for the agent that holds it. */
  connection_agent_id: string | null;
  /** The name an added agent was first given, lower case: what its instructions call it. */
  handle: string | null;
}
export interface ActorsTable {
  id: string; workspace_id: string; kind: ActorKind; user_id: string | null; agent_id: string | null; display_name: string; created_at: number;
}
export interface OauthClientsTable {
  id: string; kind: 'dcr' | 'cimd'; name: string | null; client_uri: string | null; logo_uri: string | null; redirect_uris: string;
  auth_method: 'none' | 'client_secret_post' | 'client_secret_basic'; secret_hash: string | null;
  created_at: number; fetched_at: number | null; last_used_at: number | null;
}
export interface OauthCodesTable {
  code_hash: string; client_id: string; grant_id: string; workspace_id: string; agent_id: string; user_id: string; redirect_uri: string;
  code_challenge: string; scopes: string; resource: string; created_at: number; expires_at: number; used_at: number | null;
}
export interface OauthGrantsTable {
  id: string; client_id: string; workspace_id: string; agent_id: string; user_id: string; scopes: string; access_scopes: string; resource: string;
  access_hash: string; access_expires_at: number; refresh_hash: string; prev_refresh_hash: string | null; rotated_at: number | null; retry_response: string | null; refresh_expires_at: number;
  created_at: number; last_used_at: number | null; revoked_at: number | null;
}
export interface OauthUsedRefreshTable { hash: string; grant_id: string; rotated_at: number }
export interface RateLimitsTable { key: string; window_start: number; hits: number }
export interface SessionsTable { id: string; user_id: string; token_hash: string; created_at: number; expires_at: number }
export interface LoginCodesTable {
  id: string; email: string; code_hash: string; created_at: number; expires_at: number; used_at: number | null; attempts: number;
}
export interface InvitesTable {
  id: string; workspace_id: string; email: string; role: 'admin' | 'member'; invited_by_user_id: string; created_at: number; accepted_at: number | null;
}
export interface AccessRequestsTable {
  id: string; workspace_id: string; user_id: string; status: 'pending' | 'approved' | 'declined'; created_at: number; decided_at: number | null; decided_by_user_id: string | null;
}
export interface ProjectsTable {
  id: string; workspace_id: string; name: string; color: string; icon: string | null; private: number; created_at: number; archived_at: number | null;
  status: ProjectStatus; start_date: string | null; target_date: string | null; lead_actor_id: string | null;
  /** The brief, in markdown; '' when there is none. */
  description_md: string;
}
export interface ProjectMembersTable { project_id: string; user_id: string; added_by_user_id: string | null; created_at: number }
export interface LabelsTable { id: string; workspace_id: string; name: string; color: string; created_at: number; archived_at: number | null }
export interface SchedulesTable {
  id: string; workspace_id: string; title: string; template: string; rrule: string | null; rule_anchor_at: number; run_once_at: number | null; timezone: string;
  next_run_at: number | null; last_run_at: number | null; last_status: string | null; paused: number; created_by_actor_id: string;
  created_at: number; updated_at: number; deleted_at: number | null;
}
export interface TasksTable {
  id: string; workspace_id: string; number: number; project_id: string | null; parent_task_id: string | null; title: string;
  description_md: string; status: TaskStatus; status_before_attention: TaskStatus | null; status_note: string | null; priority: number;
  due_date: string | null; sort_key: string; schedule_id: string | null; created_by_actor_id: string; created_at: number;
  updated_at: number; completed_at: number | null; archived_at: number | null; deleted_at: number | null;
  /** 1: in a private project, everyone in the workspace can see it (and its sub-tasks, which carry it too). */
  open_to_workspace: number;
}
export interface TaskLabelsTable { task_id: string; label_id: string }
export interface TaskAssigneesTable { task_id: string; actor_id: string; assigned_by_actor_id: string; assigned_at: number }
export interface CriteriaTable {
  id: string; task_id: string; text: string; position: number; owner_actor_id: string | null; met_at: number | null; met_by_actor_id: string | null;
}
export interface CommentsTable {
  id: string; workspace_id: string; task_id: string; actor_id: string; body_md: string; anchor: string | null;
  created_at: number; edited_at: number | null; deleted_at: number | null;
}
export interface MentionsTable { comment_id: string; actor_id: string }
export interface AttachmentsTable {
  id: string; workspace_id: string; task_id: string; comment_id: string | null; actor_id: string; blob_key: string; filename: string;
  content_type: string; size: number | null; meta: string; status: 'pending' | 'ready'; upload_expires_at: number | null;
  created_at: number; deleted_at: number | null;
}
export interface UploadChunksTable { upload_id: string; idx: number; size: number; created_at: number }
export interface ActivityEventsTable {
  workspace_id: string; cursor: number; id: string; task_id: string | null; actor_id: string; type: string; payload: string; created_at: number;
}
export interface InboxItemsTable {
  id: string; workspace_id: string; actor_id: string; task_id: string | null; event_cursor: number; reason: string; created_at: number; read_at: number | null;
  /** When its email went, or was skipped. Optional on insert: new items start null. */
  emailed_at: ColumnType<number | null, number | null | undefined, number | null>;
}
export interface ScheduleRunsTable { schedule_id: string; run_at: number; task_id: string | null }
export interface IdempotencyKeysTable { actor_id: string; key: string; result_json: string; created_at: number }
export interface GuardTable { ok: number }
export interface TasksFtsTable { task_id: string; workspace_id: string; title: string; body: string }

export interface EventSubscriptionsTable {
  id: string; workspace_id: string; agent_id: string; actor_id: string; name: string; project_id: string | null; url: string;
  secret: string; prev_secret: string | null; prev_secret_until: number | null; verified_at: number; expires_at: number;
  last_delivery_at: number | null; last_error: string | null; failed_since: number | null;
}
export interface AgentWakeupsTable {
  agent_id: string; workspace_id: string; actor_id: string; kind: 'claude_routine' | 'webhook'; url: string; key: string;
  set_by_user_id: string; created_at: number; updated_at: number; pending_since: number | null; last_work_at: number | null; checked_in_at: number | null;
  next_attempt_at: number; lease_id: string | null; attempts: number; last_sent_at: number | null; last_session_url: string | null;
  last_status: number | null; last_error: string | null; failed_since: number | null; hour_started_at: number; sent_this_hour: number;
}
export interface AgentRunnersTable {
  agent_id: string; workspace_id: string; actor_id: string; set_by_user_id: string; created_at: number;
  pair_hash: string | null; pair_expires_at: number | null; pair_challenge: string | null; grant_id: string | null; machine: string | null;
  connected_at: number | null; last_seen_at: number | null; cursor: number; pending_since: number | null; last_work_at: number | null;
  last_started_at: number | null; test_started_at: number | null; tested_at: number | null; last_error: string | null; failed_since: number | null;
  runner_version: string | null; access_level: 'auto' | 'edit' | 'read'; pair_access_level: 'auto' | 'edit' | 'read' | null;
  show_in_harness: number; pair_show_in_harness: number | null; harness_by_command: number | null; harness_note: string | null;
}
export interface RunnerSessionsTable {
  id: string; workspace_id: string; task_id: string; agent_id: string; session_id: string; resume: string; url: string | null; started_at: number;
}
export interface RunnerQuestionsTable {
  id: string; workspace_id: string; task_id: string; agent_id: string; grant_id: string; kind: 'write' | 'run' | 'fetch' | 'use'; detail: string;
  answer: 'allow' | 'deny' | 'expired' | null; asked_at: number; answered_at: number | null; answered_by_actor_id: string | null;
}
export type GithubState = 'open' | 'draft' | 'merged' | 'closed' | 'unknown';
export interface GithubConnectionsTable {
  workspace_id: string; actor_id: string; webhook_secret: string; token: string | null; close_on_merge: number; created_by_user_id: string;
  created_at: number; updated_at: number; last_delivery_at: number | null; last_event: string | null;
}
export interface GithubLinksTable {
  id: string; workspace_id: string; task_id: string; repo: string; repo_key: string; number: number; kind: 'pull' | 'issue'; title: string | null;
  state: GithubState; linked_by_actor_id: string; created_at: number; synced_at: number | null;
}
export interface TaskSharesTable { task_id: string; workspace_id: string; token_hash: string; token: string; created_by_actor_id: string; created_at: number }
export interface EventDeliveriesTable {
  id: string; subscription_id: string; workspace_id: string; inbox_item_id: string; status: 'pending' | 'delivered' | 'abandoned';
  attempts: number; next_attempt_at: number; lease_id: string | null; last_status: number | null; created_at: number; finished_at: number | null;
}

export interface DB {
  workspaces: WorkspacesTable;
  workspace_counters: WorkspaceCountersTable;
  users: UsersTable;
  members: MembersTable;
  agents: AgentsTable;
  actors: ActorsTable;
  oauth_clients: OauthClientsTable;
  oauth_codes: OauthCodesTable;
  oauth_grants: OauthGrantsTable;
  oauth_used_refresh: OauthUsedRefreshTable;
  sessions: SessionsTable;
  rate_limits: RateLimitsTable;
  login_codes: LoginCodesTable;
  invites: InvitesTable;
  access_requests: AccessRequestsTable;
  projects: ProjectsTable;
  project_members: ProjectMembersTable;
  labels: LabelsTable;
  schedules: SchedulesTable;
  tasks: TasksTable;
  task_labels: TaskLabelsTable;
  task_assignees: TaskAssigneesTable;
  criteria: CriteriaTable;
  comments: CommentsTable;
  mentions: MentionsTable;
  attachments: AttachmentsTable;
  upload_chunks: UploadChunksTable;
  activity_events: ActivityEventsTable;
  inbox_items: InboxItemsTable;
  schedule_runs: ScheduleRunsTable;
  idempotency_keys: IdempotencyKeysTable;
  event_subscriptions: EventSubscriptionsTable;
  event_deliveries: EventDeliveriesTable;
  agent_wakeups: AgentWakeupsTable;
  agent_runners: AgentRunnersTable;
  runner_questions: RunnerQuestionsTable;
  runner_sessions: RunnerSessionsTable;
  github_connections: GithubConnectionsTable;
  github_links: GithubLinksTable;
  task_shares: TaskSharesTable;
  _guard: GuardTable;
  tasks_fts: TasksFtsTable;
}

/**
 * Database port. `kysely` is used for reads and for compiling statements; every write goes
 * through `batch`, which must run the statements in order and atomically (all or nothing).
 * There are no interactive transactions: D1 does not support them.
 */
export interface Db {
  kysely: Kysely<DB>;
  batch(statements: CompiledQuery[]): Promise<void>;
  /** Classifies a driver error raised by `batch`. */
  classifyError(error: unknown): DbErrorKind;
}

export type DbErrorKind =
  | { kind: 'guard' }
  | { kind: 'unique'; table: string }
  | { kind: 'other' };
