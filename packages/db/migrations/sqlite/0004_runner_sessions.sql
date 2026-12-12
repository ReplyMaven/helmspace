-- Whether the sessions a machine starts also show in their native harness (for Claude Code, the Claude app), picked by
-- the agent's person. Sessions always run through Helmspace either way.
ALTER TABLE agent_runners ADD COLUMN show_in_harness INTEGER NOT NULL DEFAULT 0;
-- The choice the link page made, applied when the machine it was made for links.
ALTER TABLE agent_runners ADD COLUMN pair_show_in_harness INTEGER;
-- What the runner says about it: set by its command (1 on, 0 off) or null when it follows Helmspace, and why the
-- sessions can't show there right now (null when they can, or when it is off).
ALTER TABLE agent_runners ADD COLUMN harness_by_command INTEGER;
ALTER TABLE agent_runners ADD COLUMN harness_note TEXT;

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
