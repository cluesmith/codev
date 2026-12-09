-- global.db at migration v24: the schema a fresh install of Codev 4.0.0 creates
-- (GLOBAL_SCHEMA of the v4.0.0 tag, executed, then sqlite_master dumped in creation order).
-- Schema only; no rows, and no _migrations rows: the test inserts versions 1..N itself.
-- Used by spec-2104-export.test.ts: export reads a database back to v17, read-only (C4).

CREATE TABLE _migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE terminal_sessions (
  id TEXT PRIMARY KEY,                    -- terminal UUID from PtyManager
  workspace_path TEXT,                    -- workspace this terminal belongs to; NULL = machine scope (Spec 2041)
  type TEXT NOT NULL                      -- 'architect', 'builder', 'shell', 'site-manager'
    CHECK(type IN ('architect', 'builder', 'shell', 'site-manager')),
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
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Spec 2041: the Site Manager is the only machine-scope terminal, and it is always one.
  CHECK ((type = 'site-manager') = (workspace_path IS NULL))
);

CREATE INDEX idx_terminal_sessions_workspace ON terminal_sessions(workspace_path);

CREATE INDEX idx_terminal_sessions_type ON terminal_sessions(type);

CREATE TABLE site_manager (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  session_id TEXT,
  harness TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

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
  last_launched_at TEXT NOT NULL DEFAULT (datetime('now')),
  address_name TEXT
);

CREATE UNIQUE INDEX idx_known_workspaces_address_name
  ON known_workspaces(address_name) WHERE address_name IS NOT NULL;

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
  workspace_path TEXT,                    -- addressing scope; NULL = machine scope, mail to the Site Manager (Spec 2041)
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
  resolved_at INTEGER,                    -- delivered/superseded/dismissed timestamp
  -- Spec 1967 (migration v21): mail that arrived from another Tower. All NULL for local mail.
  -- No CHECK on any of them, for v18's reason; the values are enforced in TypeScript.
  remote_tower_id TEXT,                   -- the sending Tower's id, from the verified statement
  remote_message_id TEXT,                 -- the message id (the statement's requestId)
  remote_sender TEXT,                     -- JSON MailboxRemoteSender: Tower id and slug, and the stated sending address
  remote_owner_email TEXT,                -- the sending Tower's owner, from the statement
  release_hold INTEGER NOT NULL DEFAULT 0, -- 1 = held for release: never drained, escalated or counted as waiting; only with status 'held'
  released_at INTEGER,                    -- epoch ms the owner released it (afx inbox release); NULL if never released
  -- Spec 2041: machine-scope mail is addressed to the Site Manager and to no one else.
  CHECK (workspace_path IS NOT NULL OR to_agent = 'manager')
);

CREATE INDEX idx_mailbox_workspace_status ON mailbox(workspace_path, status);

CREATE INDEX idx_mailbox_agent_drain ON mailbox(workspace_path, to_agent, status);

CREATE INDEX idx_mailbox_supersede ON mailbox(supersede_key);

CREATE TABLE peer_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  remote_messaging INTEGER NOT NULL DEFAULT 0,   -- 1 = on
  remote_messaging_changed_at INTEGER,
  listing_refreshed_at INTEGER,                  -- NULL = never listed
  listing_relay_protocols TEXT,                  -- JSON integer array; NULL when the listing stated no relay
  listing_limits TEXT,                           -- JSON PeerCloudLimits
  listing_scope TEXT                             -- '<server URL> <tower id>' the listing was fetched under
);

CREATE TABLE peer_grants (
  peer_tower_id TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  scope TEXT NOT NULL,
  architect TEXT NOT NULL,
  mode TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (peer_tower_id, workspace_path, scope, architect)
);

CREATE TABLE peer_towers (
  tower_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  online INTEGER NOT NULL,                       -- a hint, never a promise
  protocols TEXT NOT NULL,                       -- JSON integer array
  remote_messaging TEXT NOT NULL                 -- 'on' | 'off' | 'unknown'
);

CREATE TABLE peer_tower_names (
  tower_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (tower_id, slug)
);

CREATE INDEX idx_peer_tower_names_slug ON peer_tower_names(slug);

CREATE TABLE peer_outbox (
  seq INTEGER PRIMARY KEY,
  message_id TEXT NOT NULL UNIQUE,
  peer_tower_id TEXT NOT NULL,
  to_address TEXT NOT NULL,                      -- the recipient as the sender wrote it (afx://…)
  from_address TEXT,                             -- the sender as this Tower writes it; NULL when it has no address
  payload BLOB NOT NULL,
  sent_at INTEGER NOT NULL,                      -- the payload's sentAt; the lifetime runs from it
  from_workspace_path TEXT NOT NULL,
  from_agent TEXT,                               -- NULL when the sender has no agent identity
  state TEXT NOT NULL,
  last_outcome TEXT,                             -- the last answer's outcome, NULL before any attempt
  last_reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE INDEX idx_peer_outbox_peer_state ON peer_outbox(peer_tower_id, state, seq);

CREATE TABLE peer_answer_runs (
  peer_tower_id TEXT PRIMARY KEY,
  answer TEXT NOT NULL,
  run INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);

CREATE TABLE peer_accepted (
  peer_tower_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  mailbox_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,                           -- 'delivered' | 'held' | 'dismissed'
  reason TEXT,                                   -- with 'held': busy | no-profile | no-live-pty | held-for-release
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (peer_tower_id, message_id)
);

CREATE INDEX idx_peer_accepted_expires ON peer_accepted(expires_at);

CREATE TABLE peer_records (
  id INTEGER PRIMARY KEY,
  direction TEXT NOT NULL,                       -- 'outbound' | 'inbound'
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  aggregate_key TEXT,                            -- NULL for an ordinary row
  kind TEXT,                                     -- 'message' | 'query'; NULL when not known
  peer_tower_id TEXT,                            -- the other Tower; NULL while the sender is unverified
  peer_slug TEXT,
  tunnel_session TEXT,                           -- inbound, sender unverified: the tunnel session
  message_id TEXT,
  from_address TEXT,
  to_address TEXT,
  payload_size INTEGER,
  outcome TEXT NOT NULL,
  reason TEXT
);

CREATE UNIQUE INDEX idx_peer_records_aggregate
  ON peer_records(aggregate_key) WHERE aggregate_key IS NOT NULL;

CREATE INDEX idx_peer_records_last_at ON peer_records(last_at);

CREATE INDEX idx_peer_records_peer ON peer_records(peer_tower_id, first_at);

CREATE TABLE owner_input_blocks (
  block_start INTEGER NOT NULL,
  workspace_path TEXT,
  inputs INTEGER NOT NULL,
  sent_at INTEGER
);

CREATE INDEX idx_owner_input_blocks_start ON owner_input_blocks(block_start);
