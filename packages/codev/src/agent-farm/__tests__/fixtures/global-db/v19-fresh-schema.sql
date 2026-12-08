-- global.db at migration v19: the schema a fresh install of Codev 3.3.8 creates
-- (GLOBAL_SCHEMA of the v3.3.8 tag, executed, then sqlite_master dumped in creation order).
-- Schema only; no rows, and no _migrations rows: the test inserts versions 1..N itself.
-- Used by spec-2104-export.test.ts: export reads a database back to v17, read-only (C4).

CREATE TABLE _migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE terminal_sessions (
  id TEXT PRIMARY KEY,                    -- terminal UUID from PtyManager
  workspace_path TEXT NOT NULL,           -- workspace this terminal belongs to
  type TEXT NOT NULL                      -- 'architect', 'builder', 'shell'
    CHECK(type IN ('architect', 'builder', 'shell')),
  role_id TEXT,                           -- builder ID or shell ID (null for architect)
  pid INTEGER,                            -- process ID of the terminal
  shellper_socket TEXT,                   -- Unix socket path for shellper process
  shellper_pid INTEGER,                   -- shellper process PID
  shellper_start_time INTEGER,            -- shellper process start time (epoch ms)
  label TEXT,                             -- custom display label (Spec 468)
  cwd TEXT,                               -- working directory of the terminal (Bugfix #506)
  command TEXT,                           -- launch command; render-gate identity seam (Spec 1313)
  shellper_session_id TEXT,               -- id the shellper was created with (Spec 1658)
  shellper_secret TEXT,                   -- per-session pipe secret; Windows only, else NULL (Spec 1658)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_terminal_sessions_workspace ON terminal_sessions(workspace_path);

CREATE INDEX idx_terminal_sessions_type ON terminal_sessions(type);

CREATE TABLE file_tabs (
  id TEXT PRIMARY KEY,
  workspace_path TEXT NOT NULL,
  file_path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_file_tabs_workspace ON file_tabs(workspace_path);

CREATE TABLE known_workspaces (
  workspace_path TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  last_launched_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE cron_tasks (
  id TEXT PRIMARY KEY,
  workspace_path TEXT NOT NULL,
  task_name TEXT NOT NULL,
  last_run INTEGER,
  last_result TEXT,
  last_output TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE(workspace_path, task_name)
);

CREATE TABLE architect (
  workspace_path TEXT NOT NULL,
  id TEXT NOT NULL,
  pid INTEGER NOT NULL,
  port INTEGER NOT NULL,
  cmd TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  terminal_id TEXT,
  session_id TEXT,
  PRIMARY KEY (workspace_path, id)
);

CREATE INDEX idx_architect_workspace ON architect(workspace_path);

CREATE TABLE builders (
  workspace_path TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 0,
  pid INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'spawning'
    CHECK(status IN ('spawning', 'implementing', 'blocked', 'pr', 'complete')),
  phase TEXT NOT NULL DEFAULT '',
  worktree TEXT NOT NULL,
  branch TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'spec'
    CHECK(type IN ('spec', 'task', 'protocol', 'shell', 'worktree', 'bugfix', 'pir')),
  task_text TEXT,
  protocol_name TEXT,
  issue_number TEXT,
  terminal_id TEXT,
  spawned_by_architect TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workspace_path, id)
);

CREATE INDEX idx_builders_status ON builders(status);

CREATE INDEX idx_builders_port ON builders(port);

CREATE TRIGGER builders_updated_at
  AFTER UPDATE ON builders
  FOR EACH ROW
  BEGIN
    UPDATE builders SET updated_at = datetime('now')
      WHERE workspace_path = NEW.workspace_path AND id = NEW.id;
  END;

CREATE TABLE utils (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 0,
  pid INTEGER NOT NULL DEFAULT 0,
  terminal_id TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE annotations (
  id TEXT PRIMARY KEY,
  file TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 0,
  pid INTEGER NOT NULL DEFAULT 0,
  parent_type TEXT NOT NULL CHECK(parent_type IN ('architect', 'builder', 'util')),
  parent_id TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE mailbox (
  id TEXT PRIMARY KEY,                    -- uuid
  workspace_path TEXT NOT NULL,           -- addressing scope
  to_agent TEXT NOT NULL,                 -- recipient agent identity (drains across respawn)
  terminal_id TEXT,                       -- last-known PTY hint (nullable; not the identity)
  from_agent TEXT,
  from_workspace TEXT,
  body TEXT NOT NULL,                     -- raw message (never logged)
  formatted_message TEXT NOT NULL,        -- what gets written to the PTY
  no_enter INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'held'
    CHECK(status IN ('held', 'delivered', 'superseded', 'dismissed')),
  reason TEXT CHECK(reason IN ('busy', 'no-profile', 'no-live-pty')),  -- why-held; null once delivered
  detail TEXT,                            -- Issue #1482: the gate verdict's detail behind a busy hold ('user-text' = a human at the line; 'no-region-end'/'no-composer-marker' = the classifier could not verify). Null for non-gate holds and once delivered. NO CHECK on purpose -- SQLite cannot ALTER one in, so migration v18 could not match it and a fresh install would diverge from an upgraded one; the value set is enforced in TypeScript (MailboxGateDetail)
  supersede_key TEXT,                     -- cron-only; null for direct sends
  escalated INTEGER NOT NULL DEFAULT 0,   -- set once escalation age crossed (visibility only)
  not_before INTEGER,                     -- epoch ms; delayed-send due time (Spec 1313 round 3, --delay). null = deliver ASAP; a row is deliverable only when not_before IS NULL OR not_before <= now
  created_at INTEGER NOT NULL,            -- epoch ms (enqueue order per agent)
  updated_at INTEGER NOT NULL,
  resolved_at INTEGER                     -- delivered/superseded/dismissed timestamp
);

CREATE INDEX idx_mailbox_workspace_status ON mailbox(workspace_path, status);

CREATE INDEX idx_mailbox_agent_drain ON mailbox(workspace_path, to_agent, status);

CREATE INDEX idx_mailbox_supersede ON mailbox(supersede_key);
