-- Helmspace schema, SQLite / D1 dialect.
-- Conventions: UUIDv7 text ids, integer millisecond timestamps, JSON as text, booleans as 0/1.

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  settings TEXT NOT NULL DEFAULT '{}',
  -- The workspace's logo in the user-files bucket (avatars/<workspaceId>/<random>.<ext>); null shows its initial.
  logo_key TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE workspace_counters (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
  next_task_number INTEGER NOT NULL DEFAULT 0,
  next_event_cursor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_key TEXT,
  created_at INTEGER NOT NULL,
  -- Notifications this person turned off, as a JSON array of "<channel>.<kind>": email or desktop, and assigned,
  -- mentioned, needs_attention or completed. Everything else is on. Sign-in and invite emails always go.
  notifications_off TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  created_at INTEGER NOT NULL,
  left_at INTEGER,
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  display_name TEXT NOT NULL,
  app TEXT NOT NULL,
  oauth_client_id TEXT,
  approved_by_user_id TEXT NOT NULL REFERENCES users(id),
  scopes TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  -- One app sign-in can carry several agents (a Grok Bot's sub-agents, a person's Claude routines). The agent the
  -- sign-in created holds the connection (NULL here); agents added under it point at it.
  connection_agent_id TEXT REFERENCES agents(id),
  -- The name an added agent was first given, lower case, so a rename never breaks the line in its instructions.
  handle TEXT
);
CREATE INDEX agents_connection ON agents(connection_agent_id);

CREATE TABLE actors (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  kind TEXT NOT NULL CHECK (kind IN ('user', 'agent', 'system')),
  user_id TEXT REFERENCES users(id),
  agent_id TEXT REFERENCES agents(id),
  display_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX actors_user ON actors (workspace_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX actors_agent ON actors (agent_id) WHERE agent_id IS NOT NULL;
CREATE INDEX actors_workspace ON actors (workspace_id);

-- OAuth clients: registered dynamically (DCR) or identified by a metadata document URL (CIMD).
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('dcr', 'cimd')),
  name TEXT,
  client_uri TEXT,
  logo_uri TEXT,
  redirect_uris TEXT NOT NULL,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('none', 'client_secret_post', 'client_secret_basic')),
  secret_hash TEXT,
  created_at INTEGER NOT NULL,
  fetched_at INTEGER,
  last_used_at INTEGER
);

-- Authorization codes, single use. grant_id is chosen up front so a replayed code can revoke what it issued.
CREATE TABLE oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scopes TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

-- One grant per connection. Access and refresh tokens rotate; only hashes are stored.
CREATE TABLE oauth_grants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  -- What the person approved. access_scopes is what the current access token carries (a refresh may narrow it).
  scopes TEXT NOT NULL,
  access_scopes TEXT NOT NULL,
  resource TEXT NOT NULL,
  access_hash TEXT NOT NULL UNIQUE,
  access_expires_at INTEGER NOT NULL,
  refresh_hash TEXT NOT NULL UNIQUE,
  prev_refresh_hash TEXT,
  -- When prev_refresh_hash was rotated out. Within a short grace window a retry with it gets the same response back.
  rotated_at INTEGER,
  -- The last token response, encrypted with a key derived from the signing secret. Kept only for the grace window.
  retry_response TEXT,
  refresh_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX oauth_grants_agent ON oauth_grants (agent_id);
CREATE INDEX oauth_grants_user ON oauth_grants (workspace_id, user_id);
CREATE INDEX oauth_grants_prev ON oauth_grants (prev_refresh_hash);

-- Every refresh token a grant has rotated out. One coming back (outside the retry window) means it was copied: revoke the grant.
CREATE TABLE oauth_used_refresh (
  hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  rotated_at INTEGER NOT NULL
);
CREATE INDEX oauth_used_refresh_grant ON oauth_used_refresh (grant_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires_at);

-- Fixed-window counters for sign-in, registration and fetch limits. Keys are HMAC-style hashes, never raw emails or IPs.
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL
);

CREATE TABLE login_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX login_codes_email ON login_codes (email, created_at);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  invited_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  accepted_at INTEGER
);
CREATE UNIQUE INDEX invites_open ON invites (workspace_id, email) WHERE accepted_at IS NULL;

-- People whose email domain a workspace allows ask to join; an admin approves or declines.
CREATE TABLE access_requests (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by_user_id TEXT REFERENCES users(id)
);
CREATE UNIQUE INDEX access_requests_user ON access_requests (workspace_id, user_id);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  icon TEXT,
  -- Only project_members (and their agents) see a private project and everything under it.
  private INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0, 1)),
  -- Completed and canceled projects leave the sidebar; their tasks stay.
  status TEXT NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('planned', 'in_progress', 'on_hold', 'completed', 'canceled')),
  -- YYYY-MM-DD, like tasks.due_date.
  start_date TEXT,
  target_date TEXT,
  -- A person or an agent.
  lead_actor_id TEXT REFERENCES actors(id),
  -- The brief: its goals and context, in markdown, for the people and agents working on its tasks.
  description_md TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  archived_at INTEGER
);

CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  added_by_user_id TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user ON project_members (user_id);

CREATE TABLE labels (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE UNIQUE INDEX labels_name ON labels (workspace_id, name COLLATE NOCASE);

CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  title TEXT NOT NULL,
  template TEXT NOT NULL,
  rrule TEXT,
  -- The rule's DTSTART: when rrule was last set, so COUNT and INTERVAL count from the latest edit.
  rule_anchor_at INTEGER NOT NULL,
  run_once_at INTEGER,
  timezone TEXT NOT NULL,
  next_run_at INTEGER,
  last_run_at INTEGER,
  last_status TEXT,
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  created_by_actor_id TEXT NOT NULL REFERENCES actors(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX schedules_due ON schedules (next_run_at) WHERE paused = 0 AND deleted_at IS NULL;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  number INTEGER NOT NULL,
  project_id TEXT REFERENCES projects(id),
  parent_task_id TEXT REFERENCES tasks(id),
  title TEXT NOT NULL,
  description_md TEXT NOT NULL DEFAULT '',
  -- backlog is parked: agents assigned to it are not told or woken until it moves on.
  status TEXT NOT NULL CHECK (status IN ('backlog', 'todo', 'in_progress', 'needs_attention', 'blocked', 'done', 'canceled')),
  status_before_attention TEXT,
  status_note TEXT,
  priority INTEGER NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 4),
  due_date TEXT,
  sort_key TEXT NOT NULL,
  schedule_id TEXT REFERENCES schedules(id),
  created_by_actor_id TEXT NOT NULL REFERENCES actors(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  archived_at INTEGER,
  deleted_at INTEGER,
  -- In a private project, 1 opens the task to everyone in the workspace. Set on a task and every sub-task under it.
  open_to_workspace INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX tasks_number ON tasks (workspace_id, number);
CREATE INDEX tasks_workspace_status ON tasks (workspace_id, status) WHERE deleted_at IS NULL;
CREATE INDEX tasks_parent ON tasks (parent_task_id) WHERE parent_task_id IS NOT NULL;

CREATE TABLE task_labels (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  label_id TEXT NOT NULL REFERENCES labels(id),
  PRIMARY KEY (task_id, label_id)
);

CREATE TABLE task_assignees (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  assigned_by_actor_id TEXT NOT NULL REFERENCES actors(id),
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, actor_id)
);
CREATE INDEX task_assignees_actor ON task_assignees (actor_id);

CREATE TABLE criteria (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  text TEXT NOT NULL,
  position INTEGER NOT NULL,
  owner_actor_id TEXT REFERENCES actors(id),
  met_at INTEGER,
  met_by_actor_id TEXT REFERENCES actors(id)
);
CREATE INDEX criteria_task ON criteria (task_id);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  body_md TEXT NOT NULL,
  anchor TEXT,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX comments_task ON comments (task_id, created_at);

CREATE TABLE mentions (
  comment_id TEXT NOT NULL REFERENCES comments(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  PRIMARY KEY (comment_id, actor_id)
);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  comment_id TEXT REFERENCES comments(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  blob_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER,
  meta TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready')),
  upload_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX attachments_task ON attachments (task_id);
CREATE INDEX attachments_pending ON attachments (upload_expires_at) WHERE status = 'pending';

CREATE TABLE activity_events (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  cursor INTEGER NOT NULL,
  id TEXT NOT NULL UNIQUE,
  task_id TEXT REFERENCES tasks(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, cursor)
);
CREATE INDEX activity_events_task ON activity_events (task_id, cursor);

CREATE TABLE inbox_items (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  task_id TEXT REFERENCES tasks(id),
  event_cursor INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  -- When its email went (or was skipped). Still unread after a few minutes, a person's item is emailed once.
  emailed_at INTEGER
);
CREATE INDEX inbox_items_actor ON inbox_items (actor_id, read_at, event_cursor);
CREATE INDEX inbox_items_email_due ON inbox_items (created_at) WHERE read_at IS NULL AND emailed_at IS NULL;

CREATE TABLE schedule_runs (
  schedule_id TEXT NOT NULL REFERENCES schedules(id),
  run_at INTEGER NOT NULL,
  task_id TEXT,
  PRIMARY KEY (schedule_id, run_at)
);

CREATE TABLE idempotency_keys (
  actor_id TEXT NOT NULL REFERENCES actors(id),
  key TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (actor_id, key)
);

-- MCP Events. id hashes (agent, url, name, arguments), so subscribing again refreshes the same row.
CREATE TABLE event_subscriptions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  name TEXT NOT NULL,
  -- The only subscribe argument; NULL for every project.
  project_id TEXT,
  url TEXT NOT NULL,
  -- Signing secrets, encrypted with a key derived from the server's signing secret.
  secret TEXT NOT NULL,
  prev_secret TEXT,
  prev_secret_until INTEGER,
  verified_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_delivery_at INTEGER,
  last_error TEXT,
  failed_since INTEGER
);
CREATE INDEX event_subscriptions_actor ON event_subscriptions (actor_id, name);
CREATE INDEX event_subscriptions_agent_url ON event_subscriptions (agent_id, url);
CREATE INDEX event_subscriptions_expires ON event_subscriptions (expires_at);

-- One row per (subscription, inbox item), written in the same batch as the inbox item so no event is lost before
-- it is sent. id is the webhook-id and the eventId of the delivery.
CREATE TABLE event_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES event_subscriptions(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  inbox_item_id TEXT NOT NULL REFERENCES inbox_items(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'abandoned')),
  attempts INTEGER NOT NULL DEFAULT 0,
  -- Also the lease: a worker that claims a row pushes this forward, so no other worker sends it meanwhile.
  next_attempt_at INTEGER NOT NULL,
  lease_id TEXT,
  last_status INTEGER,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE UNIQUE INDEX event_deliveries_once ON event_deliveries (subscription_id, inbox_item_id);
CREATE INDEX event_deliveries_due ON event_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX event_deliveries_lease ON event_deliveries (lease_id) WHERE lease_id IS NOT NULL;
CREATE INDEX event_deliveries_finished ON event_deliveries (finished_at) WHERE finished_at IS NOT NULL;

-- Aborts a batch when a guard condition is false: INSERT INTO _guard (ok) SELECT 0 WHERE NOT (<condition>).
CREATE TABLE _guard (ok INTEGER CONSTRAINT helmspace_guard CHECK (ok = 1));

CREATE VIRTUAL TABLE tasks_fts USING fts5 (task_id UNINDEXED, workspace_id UNINDEXED, title, body);

-- Wake-up links: for agents whose app can't subscribe to MCP Events (a Claude Code routine's API trigger,
-- a Grok Bot routine's webhook). When new work lands in the agent's inbox, Helmspace calls the link so a run
-- starts and pulls get_my_work. One per agent.
CREATE TABLE agent_wakeups (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  kind TEXT NOT NULL CHECK (kind IN ('claude_routine', 'webhook')),
  url TEXT NOT NULL,
  -- The bearer key, encrypted with a key derived from the server's signing secret.
  key TEXT NOT NULL,
  set_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- Work that landed since the last wake-up and hasn't been announced; NULL when nothing is waiting.
  pending_since INTEGER,
  -- When the latest work landed, so work that arrives while a wake-up is being sent stays pending.
  last_work_at INTEGER,
  -- When the agent last called get_my_work.
  checked_in_at INTEGER,
  -- Earliest time the next wake-up may go out after a failure (backoff, Retry-After). Also the lease.
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  lease_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER,
  last_session_url TEXT,
  last_status INTEGER,
  last_error TEXT,
  failed_since INTEGER,
  -- Wake-ups sent in the current hour, to stay under the apps' hourly limits.
  hour_started_at INTEGER NOT NULL DEFAULT 0,
  sent_this_hour INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX agent_wakeups_actor ON agent_wakeups (actor_id);
CREATE INDEX agent_wakeups_due ON agent_wakeups (next_attempt_at) WHERE pending_since IS NOT NULL;

-- Chunks of an upload sent as base64 over MCP (upload_chunk), for agents whose network cannot reach the upload URL.
-- Each chunk's bytes are at uploads/<upload_id>/chunk-<idx> in blob storage; finalize_upload joins them in order into
-- the attachment's file and drops them. No foreign key to attachments: the upload cron deletes an expired attachment
-- first, then sweeps chunks whose upload is no longer pending.
CREATE TABLE upload_chunks (
  upload_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (upload_id, idx)
);

-- GitHub: pull requests and issues linked to tasks, kept current by GitHub's webhooks.

-- One per workspace. GitHub's webhooks post to /api/github/<workspaceId>, signed with the secret.
CREATE TABLE github_connections (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
  -- The system actor GitHub's activity shows as.
  actor_id TEXT NOT NULL REFERENCES actors(id),
  -- The webhook secret, encrypted with a key derived from the server's signing secret.
  webhook_secret TEXT NOT NULL,
  -- An optional token that reads private repositories (pull requests and issues), encrypted the same way.
  token TEXT,
  -- Marks a task Done when its last open pull request merges.
  close_on_merge INTEGER NOT NULL DEFAULT 1,
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- The latest signed delivery, so Settings can say the webhook works.
  last_delivery_at INTEGER,
  last_event TEXT
);

-- A pull request or issue on a task. GitHub numbers both from one sequence per repository, so repo and number name it.
CREATE TABLE github_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  -- owner/name as GitHub writes it, and lower case for matching (GitHub ignores case in both).
  repo TEXT NOT NULL,
  repo_key TEXT NOT NULL,
  number INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pull', 'issue')),
  title TEXT,
  state TEXT NOT NULL CHECK (state IN ('open', 'draft', 'merged', 'closed', 'unknown')),
  linked_by_actor_id TEXT NOT NULL REFERENCES actors(id),
  created_at INTEGER NOT NULL,
  -- When GitHub last told us about it (a webhook or a fetch); null until then.
  synced_at INTEGER
);
CREATE UNIQUE INDEX github_links_task ON github_links (task_id, repo_key, number);
CREATE INDEX github_links_item ON github_links (workspace_id, repo_key, number);

-- Public links: anyone with the link reads a task and its sub-tasks without signing in. One per task; turning it off
-- deletes the row, and sharing again makes a new link.
CREATE TABLE task_shares (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  -- SHA-256 of the secret in the link (/s/<token>), for looking it up.
  token_hash TEXT NOT NULL UNIQUE,
  -- The secret itself, encrypted with a key derived from the server's signing secret, so people can copy the link again.
  token TEXT NOT NULL,
  created_by_actor_id TEXT NOT NULL REFERENCES actors(id),
  created_at INTEGER NOT NULL
);

-- Agents that start on a machine their person runs. The Helmspace runner there signs in with a one-time code, holds a
-- request open for work, and starts the machine's own Claude Code. One per agent.
CREATE TABLE agent_runners (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  actor_id TEXT NOT NULL REFERENCES actors(id),
  set_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  -- A machine is linked from the page the runner opens: the one-time code is made there, and only the runner that
  -- opened the page can use it. SHA-256 of that code (NULL once a machine used it), and the runner's PKCE challenge
  -- (S256) it is bound to, checked with its verifier.
  pair_hash TEXT UNIQUE,
  pair_expires_at INTEGER,
  pair_challenge TEXT,
  -- What the link page picked, applied when the machine it was made for links.
  pair_access_level TEXT CHECK (pair_access_level IN ('auto', 'edit', 'read')),
  pair_show_in_harness INTEGER,
  -- The machine's sign-in (oauth_grants.id); NULL until a machine connects.
  grant_id TEXT,
  machine TEXT,
  connected_at INTEGER,
  -- When the runner last asked for work. It asks every few seconds, so this says whether the machine is online.
  last_seen_at INTEGER,
  -- The activity cursor of the last inbox item the runner took.
  cursor INTEGER NOT NULL DEFAULT 0,
  -- Work that landed and the runner has not taken yet; NULL when nothing is waiting.
  pending_since INTEGER,
  last_work_at INTEGER,
  last_started_at INTEGER,
  -- The test session at setup: when it started, and when it reached Helmspace.
  test_started_at INTEGER,
  tested_at INTEGER,
  last_error TEXT,
  failed_since INTEGER,
  -- The version the machine's runner runs (its build id), so Settings can say when a newer one waits for a restart.
  runner_version TEXT,
  -- What the sessions the machine starts may do there, picked by the agent's person: auto (does what is safe on its
  -- own), edit (edits files, asks for the rest) or read (asks for any change). Each harness maps it to its own checks.
  access_level TEXT NOT NULL DEFAULT 'auto' CHECK (access_level IN ('auto', 'edit', 'read')),
  -- Whether those sessions also show in their native harness, picked by the agent's person. They run through
  -- Helmspace either way.
  show_in_harness INTEGER NOT NULL DEFAULT 0,
  -- What the runner says about that: set by its command (1 on, 0 off) or NULL when it follows Helmspace, and why the
  -- sessions can't show there (NULL when they can, or when it is off).
  harness_by_command INTEGER,
  harness_note TEXT
);
CREATE INDEX agent_runners_actor ON agent_runners (actor_id);

-- A step a session on the machine needs permission for, put to the agent's person on the task. The session waits for
-- the answer: allow or deny from the person, or expired when nobody answered in time.
CREATE TABLE runner_questions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  grant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('write', 'run', 'fetch', 'use')),
  detail TEXT NOT NULL,
  answer TEXT CHECK (answer IN ('allow', 'deny', 'expired')),
  asked_at INTEGER NOT NULL,
  answered_at INTEGER,
  answered_by_actor_id TEXT REFERENCES actors(id)
);
CREATE INDEX runner_questions_open ON runner_questions (task_id) WHERE answer IS NULL;

-- A session the runner started for a task, as its task shows it: the machine for everyone, and how to open it there
-- (the resume command, with its folder, and its link in the native harness) for the agent's person only.
CREATE TABLE runner_sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  session_id TEXT NOT NULL,
  resume TEXT NOT NULL,
  url TEXT,
  started_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX runner_sessions_session ON runner_sessions (task_id, agent_id, session_id);
