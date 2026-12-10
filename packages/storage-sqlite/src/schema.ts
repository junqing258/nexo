export const INITIAL_SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS teams (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  repo_path            TEXT NOT NULL,
  default_branch       TEXT NOT NULL DEFAULT 'main',
  coordinator_mode     TEXT NOT NULL DEFAULT 'role_lead'
                       CHECK (coordinator_mode IN ('role_lead', 'dedicated_chief', 'manual_only')),
  coordinator_agent_id TEXT NULL,
  budget_policy_json   TEXT NOT NULL DEFAULT '{"dailyUsdLimit":20,"maxHops":10,"maxPingPong":3}',
  memory_policy_json   TEXT NOT NULL DEFAULT '{"reviewMode":"auto_apply","lockHumanEdits":true,"injectCorrectionNotice":true}',
  archived_at          INTEGER NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  role                 TEXT NOT NULL,
  is_coordinator       INTEGER NOT NULL DEFAULT 0,
  avatar_icon          TEXT NOT NULL DEFAULT 'bot',
  accent_color         TEXT NOT NULL DEFAULT '#22c55e',
  system_prompt        TEXT NOT NULL,
  runtime              TEXT NOT NULL CHECK (runtime IN ('codex', 'claude')),
  provider_id          TEXT NULL,
  model                TEXT NULL,
  session_id           TEXT NULL,
  last_read_seq        INTEGER NOT NULL DEFAULT 0,
  status               TEXT NOT NULL DEFAULT 'idle'
                       CHECK (status IN ('idle', 'running', 'waiting', 'paused', 'error')),
  waiting_reason       TEXT NULL
                       CHECK (waiting_reason IN ('waiting_for_fix', 'waiting_for_approval', 'waiting_for_dependency')),
  waiting_task_id      TEXT NULL,
  worktree_path        TEXT NULL,
  worktree_branch      TEXT NULL,
  access_mode          TEXT NOT NULL DEFAULT 'read_only' CHECK (access_mode IN ('read_only', 'read_write')),
  allow_native_subagents INTEGER NOT NULL DEFAULT 0,
  skills_json          TEXT NOT NULL DEFAULT '[]',
  budget_config_json   TEXT NOT NULL DEFAULT '{"maxTokensPerTask":200000,"maxTurnsPerTask":30,"timeoutSeconds":600}',
  context_used_tokens  INTEGER NULL,
  context_window_tokens INTEGER NULL,
  context_updated_at   INTEGER NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  UNIQUE (team_id, name)
);

CREATE TABLE IF NOT EXISTS messages (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  seq                  INTEGER NOT NULL,
  client_msg_id        TEXT NULL,
  sender_type          TEXT NOT NULL CHECK (sender_type IN ('human', 'agent', 'system')),
  sender_agent_id      TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  content              TEXT NOT NULL,
  mentions_json        TEXT NOT NULL DEFAULT '[]',
  task_id              TEXT NULL,
  metadata_json        TEXT NOT NULL DEFAULT '{}',
  created_at           INTEGER NOT NULL,
  UNIQUE (team_id, seq),
  UNIQUE (team_id, client_msg_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  root_request_id      TEXT NOT NULL,
  parent_task_id       TEXT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  creator_type         TEXT NOT NULL CHECK (creator_type IN ('human', 'agent')),
  creator_agent_id     TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  assignee_agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  title                TEXT NOT NULL,
  description          TEXT NOT NULL,
  acceptance_criteria  TEXT NULL,
  status               TEXT NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'in_progress', 'waiting', 'completed', 'blocked', 'cancelled')),
  blocks_creator       INTEGER NOT NULL DEFAULT 0,
  hop_count            INTEGER NOT NULL DEFAULT 0,
  ping_pong_count      INTEGER NOT NULL DEFAULT 0,
  source_branch        TEXT NULL,
  output_branch        TEXT NULL,
  output_commit_sha    TEXT NULL,
  result_summary       TEXT NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_queue_events (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  event_type           TEXT NOT NULL CHECK (event_type IN ('human_message', 'task_assigned', 'task_callback', 'escalation')),
  priority             INTEGER NOT NULL DEFAULT 10,
  payload_json         TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'processing', 'done', 'failed', 'cancelled')),
  attempts             INTEGER NOT NULL DEFAULT 0,
  error_message        TEXT NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS execution_runs (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  task_id              TEXT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  runtime              TEXT NOT NULL CHECK (runtime IN ('codex', 'claude')),
  runtime_session_id   TEXT NULL,
  status               TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled', 'timeout')),
  input_tokens         INTEGER NOT NULL DEFAULT 0,
  output_tokens        INTEGER NOT NULL DEFAULT 0,
  context_used_tokens  INTEGER NULL,
  context_window_tokens INTEGER NULL,
  cost_usd             REAL NOT NULL DEFAULT 0,
  duration_ms          INTEGER NULL,
  error_summary        TEXT NULL,
  started_at           INTEGER NOT NULL,
  finished_at          INTEGER NULL
);

CREATE TABLE IF NOT EXISTS memory_entries (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  category             TEXT NOT NULL CHECK (category IN ('architecture_decision', 'api_contract', 'bug_postmortem', 'coding_standard', 'general')),
  title                TEXT NOT NULL,
  content              TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'archived')),
  trust_level          TEXT NOT NULL DEFAULT 'ai_unverified' CHECK (trust_level IN ('human_authored', 'human_verified', 'ai_unverified')),
  pinned               INTEGER NOT NULL DEFAULT 0,
  locked               INTEGER NOT NULL DEFAULT 0,
  author_type          TEXT NOT NULL DEFAULT 'agent' CHECK (author_type IN ('human', 'agent')),
  author_agent_id      TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  active_revision_id   TEXT NULL,
  version              INTEGER NOT NULL DEFAULT 1,
  last_verified_at     INTEGER NULL,
  hit_count            INTEGER NOT NULL DEFAULT 0,
  last_recalled_at     INTEGER NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_revisions (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  memory_id            TEXT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
  revision_no          INTEGER NULL,
  proposal_kind        TEXT NOT NULL CHECK (proposal_kind IN ('ai_create', 'ai_update', 'session_compaction', 'human_create', 'human_edit', 'rollback')),
  status               TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'pending', 'approved', 'approved_with_edits', 'rejected', 'superseded')),
  base_version         INTEGER NULL,
  category             TEXT NOT NULL CHECK (category IN ('architecture_decision', 'api_contract', 'bug_postmortem', 'coding_standard', 'general')),
  title                TEXT NOT NULL,
  content              TEXT NOT NULL,
  change_summary       TEXT NULL,
  proposer_type        TEXT NOT NULL CHECK (proposer_type IN ('human', 'agent', 'system')),
  proposer_agent_id    TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  source_run_id        TEXT NULL REFERENCES execution_runs(id) ON DELETE SET NULL,
  source_task_id       TEXT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  source_message_id    TEXT NULL REFERENCES messages(id) ON DELETE SET NULL,
  review_note          TEXT NULL,
  reviewed_at          INTEGER NULL,
  created_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_recall_logs (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  memory_id            TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
  memory_version       INTEGER NOT NULL,
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id               TEXT NOT NULL REFERENCES execution_runs(id) ON DELETE CASCADE,
  channel              TEXT NOT NULL CHECK (channel IN ('context_builder', 'mcp_read')),
  created_at           INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_entries_fts USING fts5(
  memory_id UNINDEXED,
  team_id UNINDEXED,
  title,
  content
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  task_id              TEXT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  run_id               TEXT NOT NULL REFERENCES execution_runs(id) ON DELETE CASCADE,
  action_type          TEXT NOT NULL,
  title                TEXT NOT NULL,
  payload_json         TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  decision_note        TEXT NULL,
  created_at           INTEGER NOT NULL,
  decided_at           INTEGER NULL
);

CREATE TABLE IF NOT EXISTS notification_channels (
  id                     TEXT PRIMARY KEY,
  name                   TEXT NOT NULL,
  type                   TEXT NOT NULL CHECK (type IN ('native', 'ntfy', 'webhook')),
  enabled                INTEGER NOT NULL DEFAULT 1,
  events_json            TEXT NOT NULL DEFAULT '["approval_required","guardrail_triggered","agent_escalated","task_completed","agent_error"]',
  config_json            TEXT NOT NULL DEFAULT '{}',
  secret_key_ref         TEXT NULL,
  last_status            TEXT NULL CHECK (last_status IN ('ok', 'failed')),
  last_error             TEXT NULL,
  last_sent_at           INTEGER NULL,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_logs (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id             TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  event_type             TEXT NOT NULL,
  team_id                TEXT NULL,
  title                  TEXT NOT NULL,
  ok                     INTEGER NOT NULL,
  http_status            INTEGER NULL,
  error_message          TEXT NULL,
  created_at             INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_team_seq ON messages(team_id, seq DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_team_status ON tasks(team_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_root_request ON tasks(root_request_id);
CREATE INDEX IF NOT EXISTS idx_queue_agent_pending ON agent_queue_events(agent_id, status, priority DESC, id ASC);
CREATE INDEX IF NOT EXISTS idx_runs_team_started ON execution_runs(team_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_approvals_team_pending ON approval_requests(team_id) WHERE status = 'pending';
`;
