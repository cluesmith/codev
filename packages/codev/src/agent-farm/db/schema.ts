/**
 * SQLite Schema Definitions
 *
 * Defines the schema for both local state (state.db) and global registry (global.db)
 */

import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';

/**
 * Legacy local state schema (the retired per-workspace state.db).
 *
 * Issue #1118: state.db is retired — its four tables now live in global.db
 * (see GLOBAL_SCHEMA below). LOCAL_SCHEMA is no longer exec'd by the production
 * `getDb()` path. It is retained as the canonical description of a *legacy*
 * state.db's shape — used by the one-time consolidation engine's test fixtures
 * (db/consolidate.ts) and by older migration tests. Note its `builders` table is
 * keyed by `id` alone (the pre-#1118 shape); global.db's `builders` is keyed by
 * the composite `(workspace_path, id)`.
 */
export const LOCAL_SCHEMA = `
-- Schema versioning
CREATE TABLE IF NOT EXISTS _migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Architect sessions (Spec 755: multi-architect — id is the architect's name)
-- Bugfix #826: workspace_path scopes architect rows per workspace, eliminating
-- the cross-workspace leak. Composite PK lets the same architect name (e.g.
-- 'main') exist in multiple workspaces without collision.
--
-- Bugfix #826 iter-7: idx_architect_workspace is intentionally NOT created
-- here. LOCAL_SCHEMA runs via db.exec() BEFORE migrations on every open. On
-- pre-v11 installs the architect table doesn't yet have workspace_path, so a
-- CREATE INDEX statement referencing that column would throw 'no such column'
-- and abort ensureLocalDatabase before migration v11 can run — breaking every
-- upgrade install. The index is created INSIDE migration v11 instead, where
-- both fresh installs and upgrade installs converge on the same v11 shape.
CREATE TABLE IF NOT EXISTS architect (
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

-- Builder sessions
CREATE TABLE IF NOT EXISTS builders (
  id TEXT PRIMARY KEY,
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
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Indexes for common queries
CREATE INDEX IF NOT EXISTS idx_builders_status ON builders(status);
CREATE INDEX IF NOT EXISTS idx_builders_port ON builders(port);

-- Utility terminals
CREATE TABLE IF NOT EXISTS utils (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 0,
  pid INTEGER NOT NULL DEFAULT 0,
  terminal_id TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Annotations (file viewers)
CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  file TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 0,
  pid INTEGER NOT NULL DEFAULT 0,
  parent_type TEXT NOT NULL CHECK(parent_type IN ('architect', 'builder', 'util')),
  parent_id TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Trigger to update updated_at on builders
CREATE TRIGGER IF NOT EXISTS builders_updated_at
  AFTER UPDATE ON builders
  FOR EACH ROW
  BEGIN
    UPDATE builders SET updated_at = datetime('now') WHERE id = NEW.id;
  END;
`;

/**
 * Spec 2125: the columns of `peer_grants`, shared by PEER_SCHEMA and migration v27's rebuild, so a
 * fresh install and an upgraded one cannot diverge. A grant has a subject (a peer Tower, or the
 * account's coordinator role), a capability (`mail`, `read`, `read-decisions`) and, for mail,
 * recipients and a mode. The defaults of `subject`, `capability` and `registration` are what v27
 * copies an existing row with: a Tower's mail grant, the only kind there was before.
 *
 * '' stands for "none" in the columns the primary key needs non-null: `peer_tower_id` for the role;
 * `workspace_path` for `all`, `every-architect`, `manager` and a read capability; `scope`,
 * `architect` and `mode` for a read capability. The column comments below are part of the stored
 * DDL text, so they stay as v27 wrote them: `scope` also takes `manager` (this Tower's Machine
 * Manager, Issue #2105), which needed no change of shape since no CHECK holds the column. `registration` is not in the key: a person's yes, or
 * `afx peer grant --coordinator`, rebinds a role grant made under an earlier registration rather
 * than adding a second row.
 */
export const PEER_GRANTS_COLUMNS = `
  subject TEXT NOT NULL DEFAULT 'tower',         -- 'tower' | 'coordinator' (the account's coordinator role)
  peer_tower_id TEXT NOT NULL,                   -- the peer Tower's id; '' for the role
  capability TEXT NOT NULL DEFAULT 'mail',       -- 'mail' | 'read' | 'read-decisions'
  workspace_path TEXT NOT NULL,                  -- the workspace key; '' for 'all', 'every-architect' and a read capability
  scope TEXT NOT NULL,                           -- mail: 'front-door' | 'architect' | 'architects' | 'every-architect' | 'all'
  architect TEXT NOT NULL,                       -- '' unless the scope is 'architect'
  mode TEXT NOT NULL,                            -- mail: 'deliver' | 'hold' (for release)
  registration TEXT NOT NULL DEFAULT '',         -- a role grant's '<server URL> <tower id>'; '' for a Tower grant
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (subject, peer_tower_id, capability, workspace_path, scope, architect)
`;

/**
 * Spec 2125: each change of the account's coordinator this Tower observes, as `afx peer log`
 * shows it ("the account's coordinator is now devvm, was mbp"). Shared by PEER_SCHEMA and
 * migration v27. `from_*` is NULL when no holder was remembered before; `to_*` is NULL when a
 * listing named no coordinator. `source`: 'statement' or 'listing'.
 */
export const PEER_COORDINATOR_CHANGES_SCHEMA = `
CREATE TABLE IF NOT EXISTS peer_coordinator_changes (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,                           -- when it was observed (a statement's issuedAt, or the listing's arrival)
  from_tower_id TEXT,
  from_slug TEXT,
  to_tower_id TEXT,
  to_slug TEXT,
  source TEXT NOT NULL                           -- 'statement' | 'listing'
);
CREATE INDEX IF NOT EXISTS idx_peer_coordinator_changes_at ON peer_coordinator_changes(at);
`;

/**
 * Tower-to-Tower messaging tables (Spec 1967, migration v21; Spec 2125, migration v27). A fresh
 * install (GLOBAL_SCHEMA) and migration v21 create them from this one text and cannot diverge;
 * v27 adds what Spec 2125 stores to a database v21 created earlier. Only `peer/store.ts` writes
 * them. Timestamps are epoch-ms integers, as in `mailbox`. Enumerated values carry no CHECK, for
 * v18's reason: SQLite cannot alter a CHECK, so a value added later (stage 3) would need a table
 * rebuild. `peer/store.ts` enforces every value set (reasons by their shape) and refuses a row it
 * does not recognise. Columns added after v21 come last in their tables, in the order v27 adds
 * them.
 */
export const PEER_SCHEMA = `
-- The receiving Tower's switch, one row. remote_messaging 0 with no changed_at, or no
-- row, is a switch nobody touched, which reads on (Spec 2402); 0 with a changed_at was
-- turned off and stays off. The listing_* columns are the cached
-- peer listing's own fields (when it was fetched, the relay it stated, the cloud's limits,
-- and the registration it was fetched under: a cache for another one is dropped).
CREATE TABLE IF NOT EXISTS peer_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  remote_messaging INTEGER NOT NULL DEFAULT 0,   -- 1 = on
  remote_messaging_changed_at INTEGER,
  listing_refreshed_at INTEGER,                  -- NULL = never listed
  listing_relay_protocols TEXT,                  -- JSON integer array; NULL when the listing stated no relay
  listing_limits TEXT,                           -- JSON PeerCloudLimits
  listing_scope TEXT,                            -- '<server URL> <tower id>' the listing was fetched under
  -- Spec 2125 (migration v27):
  listing_self_roles TEXT,                       -- JSON role array from the listing's self; NULL when it said none (an older cloud) or never listed
  coordinator_tower_id TEXT,                     -- the Tower last seen named as the account's coordinator (display and record only)
  coordinator_slug TEXT,
  coordinator_observed_at INTEGER,
  coordinator_scope TEXT,                        -- the registration it was observed under
  coordinator_answer TEXT,                       -- a person's answer: 'allow' | 'deny' | 'grant'
  coordinator_answered_at INTEGER,
  coordinator_answer_scope TEXT,                 -- the registration the answer was given under
  read_cursor_key BLOB                           -- 32 random bytes that sign read cursors, made on first use
);

-- Who may do what here (default deny: no row, nothing). See PEER_GRANTS_COLUMNS.
CREATE TABLE IF NOT EXISTS peer_grants (${PEER_GRANTS_COLUMNS});

-- The cached peer listing: the account's other Towers as the last listing gave them
-- (when it was fetched is peer_settings.listing_refreshed_at).
CREATE TABLE IF NOT EXISTS peer_towers (
  tower_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  online INTEGER NOT NULL,                       -- a hint, never a promise
  protocols TEXT NOT NULL,                       -- JSON integer array
  remote_messaging TEXT NOT NULL,                -- 'on' | 'off' | 'unknown'
  roles TEXT NOT NULL DEFAULT '[]'               -- JSON role array (Spec 2125, migration v27)
);

-- Every slug each Tower has been listed under, current and former, so a former name
-- can be refused naming the current one.
CREATE TABLE IF NOT EXISTS peer_tower_names (
  tower_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (tower_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_peer_tower_names_slug ON peer_tower_names(slug);

-- Mail waiting at the sending Tower for a peer. Never in mailbox, so the local drainer
-- and the escalation cannot see it. seq is acceptance order (the per-peer queue's order);
-- payload is the exact bytes every retry sends. state: 'held' (waiting), or resolved as
-- 'accepted', 'refused', 'dismissed' or 'expired'.
CREATE TABLE IF NOT EXISTS peer_outbox (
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
CREATE INDEX IF NOT EXISTS idx_peer_outbox_peer_state ON peer_outbox(peer_tower_id, state, seq);

-- The sending Tower's run of like answers to its messages, per peer (contract section 6;
-- gaps G10, G12, G15): which answer the latest were ('not-verified', 'cloud-error' or
-- 'clock-skew'), how many in a row, and when the run began and was last extended. A row
-- exists only while such a run lasts: any other answer to a message for that peer ends it.
CREATE TABLE IF NOT EXISTS peer_answer_runs (
  peer_tower_id TEXT PRIMARY KEY,
  answer TEXT NOT NULL,
  run INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);

-- Accepted once, at the receiving Tower: one row per message accepted from a peer,
-- carrying the message's current state itself (delivered, held with its reason, or
-- dismissed), written in the same transaction as every mailbox change that alters it.
-- A duplicate is answered from this row alone; it outlives the mailbox row and is
-- pruned only after expires_at (sentAt + 30 days).
CREATE TABLE IF NOT EXISTS peer_accepted (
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
CREATE INDEX IF NOT EXISTS idx_peer_accepted_expires ON peer_accepted(expires_at);

-- The record of every cross-Tower attempt, at both ends, without a body, statement, MAC
-- or secret. One row per attempt, except floods (contract section 8, Departures C5):
-- aggregate rows carry aggregate_key (one per direction, sender, outcome, reason and
-- minute) with a count and the first and last time.
CREATE TABLE IF NOT EXISTS peer_records (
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
  reason TEXT,
  -- Spec 2125 (migration v27):
  query_what TEXT,                               -- a query's read: 'addresses' | 'machine' | 'agents' | 'decisions'
  answer_size INTEGER,                           -- an answered query's size in bytes, never its content
  admitted_by TEXT                               -- inbound: 'tower' | 'coordinator', the grant subject that admitted it
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_peer_records_aggregate
  ON peer_records(aggregate_key) WHERE aggregate_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_peer_records_last_at ON peer_records(last_at);
CREATE INDEX IF NOT EXISTS idx_peer_records_peer ON peer_records(peer_tower_id, first_at);
${PEER_COORDINATOR_CHANGES_SCHEMA}`;

/**
 * Spec 2041: the columns of `terminal_sessions` and `mailbox`, shared by GLOBAL_SCHEMA and
 * migration v22's table rebuilds (and v25's and v31's of `terminal_sessions`, Issue #2126 and
 * Spec 2225), so a fresh install and an upgraded one cannot diverge.
 * A NULL `workspace_path` is machine scope: the row belongs to the machine, not to a workspace.
 * The table CHECKs say what may be in machine scope: mail, only to the Machine Manager; a terminal,
 * the Machine Manager's (which is always there) or a machine shell's (type `shell`, Spec 2225).
 */
export const TERMINAL_SESSIONS_COLUMNS = `
  id TEXT PRIMARY KEY,                    -- terminal UUID from PtyManager
  workspace_path TEXT,                    -- workspace this terminal belongs to; NULL = machine scope (Spec 2041)
  type TEXT NOT NULL                      -- 'architect', 'builder', 'shell', 'machine-manager'
    CHECK(type IN ('architect', 'builder', 'shell', 'machine-manager')),
  role_id TEXT,                           -- builder ID or shell ID (null for architect)
  pid INTEGER,                            -- process ID of the terminal
  shellper_socket TEXT,                   -- Unix socket path for shellper process
  shellper_pid INTEGER,                   -- shellper process PID
  shellper_start_time INTEGER,            -- start time (epoch ms) of shellper_pid, or of pid when there is no shellper (#2221)
  label TEXT,                             -- custom display label (Spec 468)
  cwd TEXT,                               -- working directory of the terminal (Bugfix #506)
  command TEXT,                           -- launch command; render-gate identity seam (Spec 1313)
  shellper_session_id TEXT,               -- id the shellper was created with (Spec 1658)
  shellper_secret TEXT,                   -- per-session pipe secret; Windows only, else NULL (Spec 1658)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Machine scope is the Machine Manager (Spec 2041) or a machine shell (Spec 2225); the Machine
  -- Manager is always in it.
  CHECK ((workspace_path IS NULL AND type IN ('machine-manager', 'shell'))
    OR (workspace_path IS NOT NULL AND type <> 'machine-manager'))
`;

/** The indexes on `terminal_sessions`, created by GLOBAL_SCHEMA and again after v22's, v25's and v31's rebuilds. */
export const TERMINAL_SESSIONS_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_terminal_sessions_workspace ON terminal_sessions(workspace_path);
CREATE INDEX IF NOT EXISTS idx_terminal_sessions_type ON terminal_sessions(type);
`;

/**
 * See TERMINAL_SESSIONS_COLUMNS. The machine-scope CHECK names the Machine Manager with the
 * address grammar's own word ({@link MACHINE_MANAGER_ADDRESS}), so the SQL and the address that
 * enqueues mail for it cannot drift apart.
 */
export const MAILBOX_COLUMNS = `
  id TEXT PRIMARY KEY,                    -- uuid
  workspace_path TEXT,                    -- addressing scope; NULL = machine scope, mail to the Machine Manager (Spec 2041)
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
  -- Spec 2041: machine-scope mail is addressed to the Machine Manager and to no one else.
  CHECK (workspace_path IS NOT NULL OR to_agent = '${MACHINE_MANAGER_ADDRESS}')
`;

/** The indexes on `mailbox`, created by GLOBAL_SCHEMA and again after v22's rebuild. */
export const MAILBOX_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_mailbox_workspace_status ON mailbox(workspace_path, status);
CREATE INDEX IF NOT EXISTS idx_mailbox_agent_drain ON mailbox(workspace_path, to_agent, status);
CREATE INDEX IF NOT EXISTS idx_mailbox_supersede ON mailbox(supersede_key);
`;

/**
 * Spec 2041: the Machine Manager's identity record, one row per Tower (`id` is always 1), the
 * machine-scope counterpart of `architect`. `session_id` is the conversation it resumes;
 * `harness` the harness it last ran under. Created by GLOBAL_SCHEMA and migration v22; a 4.0.0
 * database's `site_manager` table moves into it in migration v25 (Issue #2126).
 */
export const MACHINE_MANAGER_SCHEMA = `
CREATE TABLE IF NOT EXISTS machine_manager (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  session_id TEXT,
  harness TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

/**
 * Spec 2093 (R4): the owner's input counts, per 6-minute block (`block_start`, epoch ms, aligned to
 * the epoch) and workspace (`workspace_path`, NULL for none, as elsewhere in global.db). Nothing else
 * is kept: no content, no keystrokes, no terminal ids. Each block Tower runs through also has a
 * coverage row (NULL, 0), which adds no minutes and marks where the record begins. Rows older than
 * 25 h are deleted. No unique key: a NULL `workspace_path` never conflicts in SQLite, so each
 * block's flush deletes the block's rows and inserts them again, in one transaction, keeping a
 * row's `sent_at` while its count is unchanged. Created by GLOBAL_SCHEMA and migration v23.
 *
 * Issue #2113: `sent_at` is the row's sent mark, for reporting the counts to Codev Cloud: NULL until
 * the service accepts the row, then when it did (epoch ms). A row the service refuses for good (400)
 * is marked 0, so it is never sent again. While reporting is on, an unsent row with input is kept for
 * 30 days instead of 25 h. Added to an existing table by migration v24.
 */
export const OWNER_INPUT_BLOCKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS owner_input_blocks (
  block_start INTEGER NOT NULL,
  workspace_path TEXT,
  inputs INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_owner_input_blocks_start ON owner_input_blocks(block_start);
`;

/**
 * Spec 2104: one row per workspace this Tower imported from another machine
 * (`afx workspace import`). A row whose `cutover_at` is NULL marks the workspace a copy,
 * which drives its labels, the cron hold and the send refusal; `afx workspace cutover` sets
 * `cutover_at`, and the row then stays as the record of the import. JSON columns: `source`
 * is `{towerId, towerSlug, hostname}` from the archive's manifest; `conversation_folders` is
 * the array of absolute paths of the conversation folders import created (removed again
 * with a copy); `trust_offer` the paths the source had trusted, NULL when none.
 * Timestamps are ISO 8601 text. Purged with the workspace's other records. Created by
 * GLOBAL_SCHEMA and migration v26.
 */
export const WORKSPACE_IMPORTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_imports (
  workspace_path TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  exported_at TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  conversation_folders TEXT NOT NULL,
  trust_offer TEXT,
  trust_answered_at TEXT,
  cutover_at TEXT
);
`;

/**
 * Spec 2136 (R2.3): settings that belong to Tower's owner rather than to a workspace, one row per key.
 * The conversation view's setting is the first (`conversation-view`, `on` or `off`); no row means the
 * setting's default. Never mirrored into a workspace's `.codev/config.json` or `~/.codev/config.json`.
 * Created by GLOBAL_SCHEMA and migration v28.
 */
export const OWNER_SETTINGS_SCHEMA = `
CREATE TABLE IF NOT EXISTS owner_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

/**
 * Spec 2209: the questions the owner asked on Attention items, and the answers. Rows are only ever
 * added; removing a workspace removes its own. `number` counts an item's questions from 1, and an
 * answer carries its question's. `agent` is the architect the question went to, or who answered.
 * `request_id` is the press of Ask that made the question, and `message_id` the inbox message it
 * was sent as, which the inbox forgets 30 days after it is settled. `at` is epoch ms. The unique
 * indexes hold the three rules: one entry per answer (question, architect and text), one question
 * per number, one question per press. Created by GLOBAL_SCHEMA and migration v30.
 */
export const ATTENTION_THREAD_SCHEMA = `
CREATE TABLE IF NOT EXISTS attention_thread (
  id INTEGER PRIMARY KEY,
  workspace_path TEXT NOT NULL,
  item_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('question', 'answer')),
  agent TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL,
  request_id TEXT,
  message_id TEXT,
  CHECK ((kind = 'question') = (request_id IS NOT NULL)),
  CHECK ((kind = 'question') = (message_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attention_thread_entry ON attention_thread(workspace_path, item_id, number, kind, agent, text);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attention_thread_question ON attention_thread(workspace_path, item_id, number) WHERE kind = 'question';
CREATE UNIQUE INDEX IF NOT EXISTS idx_attention_thread_request ON attention_thread(workspace_path, request_id) WHERE request_id IS NOT NULL;
`;

/**
 * Spec 2269: the requests the owner ended, one row each. A request is a thread in `attention_thread`
 * under a Tower-made id (`item_id`, beginning `request.`); pressing Done adds its row here, and rows
 * are only ever added. `at` is epoch ms. Removing a workspace removes its own. Created by
 * GLOBAL_SCHEMA and migration v32.
 */
export const ATTENTION_REQUEST_DONE_SCHEMA = `
CREATE TABLE IF NOT EXISTS attention_request_done (
  workspace_path TEXT NOT NULL,
  item_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (workspace_path, item_id)
);
`;

/**
 * Spec 2410 (R5.5): a Codex agent's last reported session and record, kept so its conversation view
 * shows after a Tower restart, bound to its terminal's process. One row per terminal: the session id and
 * record path the agent's latest accepted report named, and the process as `terminal_sessions` recorded
 * it when the row was written (the shellper's id, else the terminal's own, and its start time, epoch
 * ms). Nothing else: no turn state, no text. Read only by the conversation view, and only while that
 * process is still the terminal's and running with that start time; a row found otherwise is deleted.
 * No foreign key: Tower deletes and re-inserts each terminal's row under the same id at every restart,
 * which a cascade would follow. Created by GLOBAL_SCHEMA and migration v36.
 */
export const CONVERSATION_RECORD_SCHEMA = `
CREATE TABLE IF NOT EXISTS conversation_record (
  terminal_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  record_path TEXT NOT NULL,
  process_pid INTEGER NOT NULL,
  process_start_time INTEGER NOT NULL
);
`;

/**
 * Spec 2299: the owner's presses of Track on requests, one row each, only ever added. `answers` is how
 * many of the request's recorded answers (superseded ones included) the press covers: those the owner
 * had been shown. A request is set aside while it is not ended and has no more answers than the most
 * any of its rows covers. `at` is epoch ms. Removing a workspace removes its own. Created by
 * GLOBAL_SCHEMA and migration v33.
 */
export const ATTENTION_REQUEST_TRACKED_SCHEMA = `
CREATE TABLE IF NOT EXISTS attention_request_tracked (
  workspace_path TEXT NOT NULL,
  item_id TEXT NOT NULL,
  answers INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (workspace_path, item_id, answers)
);
`;

/**
 * Spec 2462: a follow-up belongs to a workspace and its opening architect. News and owner replies
 * are appended independently; an internal key lets a workspace move without rewriting its posts.
 */
export const ATTENTION_FOLLOWUP_SCHEMA = `
CREATE TABLE IF NOT EXISTS attention_followup (
  id INTEGER PRIMARY KEY,
  workspace_path TEXT NOT NULL,
  item_id TEXT NOT NULL,
  architect TEXT NOT NULL,
  title TEXT NOT NULL,
  owes TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  due_at INTEGER,
  ended_at INTEGER,
  due_noticed_at INTEGER,
  UNIQUE (workspace_path, item_id)
);
CREATE INDEX IF NOT EXISTS idx_attention_followup_due ON attention_followup(due_at)
  WHERE due_at IS NOT NULL AND ended_at IS NULL AND due_noticed_at IS NULL;
CREATE TABLE IF NOT EXISTS attention_followup_post (
  id INTEGER PRIMARY KEY,
  followup INTEGER NOT NULL REFERENCES attention_followup(id),
  kind TEXT NOT NULL CHECK (kind IN ('news', 'reply')),
  text TEXT NOT NULL,
  at INTEGER NOT NULL,
  press_id TEXT,
  UNIQUE (followup, press_id)
);
CREATE INDEX IF NOT EXISTS idx_attention_followup_post_thread ON attention_followup_post(followup, id);
`;

/**
 * Spec 2303: the kept log of Attention items. One `attention_item` row for each stay of an item on a
 * workspace's open list; each different text Tower saw of it (`attention_item_text`), and each ruling
 * found under its word line (`attention_item_ruling`), as rows that are only added. Three columns
 * change: `left_at` when the item leaves the list (cleared, with `closing_line`, if it comes back with
 * the same text), `closing_line` as the hub's line in `## Ruled` changes, and a ruling's `lifted_at`,
 * set once when it is taken out from under the word line. `attention_removed_workspace` names a
 * removed workspace whose rows were kept under the key `removed:<id>`, which no path can be. Times
 * are epoch ms. Nothing here is ever deleted. Created by GLOBAL_SCHEMA and migration v34.
 */
export const ATTENTION_LOG_SCHEMA = `
CREATE TABLE IF NOT EXISTS attention_item (
  id INTEGER PRIMARY KEY,
  workspace_path TEXT NOT NULL,
  item_id TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  left_at INTEGER,
  closing_line TEXT,
  CHECK (closing_line IS NULL OR left_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_attention_item_workspace ON attention_item(workspace_path, item_id);
CREATE TABLE IF NOT EXISTS attention_item_text (
  id INTEGER PRIMARY KEY,
  item INTEGER NOT NULL REFERENCES attention_item(id),
  at INTEGER NOT NULL,
  digest TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('decision', 'task', 'information', 'operational', 'unknown')),
  title TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attention_item_text_item ON attention_item_text(item);
CREATE TABLE IF NOT EXISTS attention_item_ruling (
  id INTEGER PRIMARY KEY,
  item INTEGER NOT NULL REFERENCES attention_item(id),
  at INTEGER NOT NULL,
  route TEXT NOT NULL CHECK(route IN ('tab', 'file')),
  word TEXT,
  text TEXT NOT NULL,
  lifted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_attention_item_ruling_item ON attention_item_ruling(item);
CREATE TABLE IF NOT EXISTS attention_removed_workspace (
  id TEXT PRIMARY KEY,
  workspace_path TEXT NOT NULL,
  name TEXT NOT NULL,
  removed_at INTEGER NOT NULL
);
`;

/**
 * Spec 2496: the owner's times on ice, each tied to one stay of an item in the Attention log
 * (`attention_item`). `until` is when it comes back by itself, null for "until the owner says".
 * `ended_at`/`ended_by` are set once, never cleared: `owner` (brought back), `date` (its date came and
 * a sweep or a new park claimed it), `answered` (a word was recorded under its line) or `closed` (the
 * stay left the open list; a stay the log reopens later is not on ice again). One open record per
 * stay. Removal and path respelling move the stays, and these rows follow them by reference. Times
 * are epoch ms. Created by GLOBAL_SCHEMA and migration v39.
 */
export const ATTENTION_ICE_SCHEMA = `
CREATE TABLE IF NOT EXISTS attention_item_ice (
  id INTEGER PRIMARY KEY,
  item INTEGER NOT NULL REFERENCES attention_item(id),
  since INTEGER NOT NULL,
  until INTEGER,
  ended_at INTEGER,
  ended_by TEXT CHECK (ended_by IN ('owner', 'date', 'answered', 'closed')),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_attention_item_ice_item ON attention_item_ice(item);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attention_item_ice_open ON attention_item_ice(item) WHERE ended_at IS NULL;
`;

/**
 * Spec 2296: what Tower last compared of each workspace's Attention list, and each change not yet told
 * to the Machine Manager.
 *
 * `attention_seen` has a row for each open item and request, and one for the workspace itself
 * (`kind` `workspace`, `item_id` ''), which says it was compared before. `title` is kept because an item
 * that has closed is gone from the file when its line is written. `state` is JSON: short digests and
 * counts, never the item's words (`servers/attention/compare.ts`).
 *
 * `attention_changes` has a row for each change found, at the time Tower found it. `item_kind` is what an
 * item asks of the owner (its `**Kind:**`), `detail` what `what` needs said: a ruling's word, who answered,
 * why a file cannot be read, a first comparison's counts as JSON, `tracked` on the `ended` of a request
 * that was tracked, or a Stuck item's start and why as JSON. `message_id` is the last inbox message that named it, and `told_at` is set once one was
 * delivered or dismissed, and never cleared: the inbox forgets its messages sooner. Times are epoch ms.
 * Removing a workspace removes its rows. Created by GLOBAL_SCHEMA and migration v35.
 */
export const ATTENTION_CHANGES_SCHEMA = `
CREATE TABLE IF NOT EXISTS attention_seen (
  workspace_path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('item', 'request', 'stuck', 'workspace')),
  item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (workspace_path, kind, item_id)
);
CREATE TABLE IF NOT EXISTS attention_changes (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  workspace_path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('item', 'request', 'stuck', 'workspace')),
  item_id TEXT NOT NULL,
  item_kind TEXT,
  what TEXT NOT NULL,
  detail TEXT,
  title TEXT NOT NULL,
  message_id TEXT,
  told_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_attention_changes_told ON attention_changes(told_at);
`;

/**
 * Spec 2296: the notifications sent to the person, the browsers that show them, and what became of each
 * notification in each browser.
 *
 * `notifications.workspace_path` and `item_id` name the Attention item it is about, or are both null.
 * `ended_at` is set on Tower's own "not listening" notification once that has stopped being true: it is
 * then offered to no browser. `notification_targets` has the browsers with notifications on.
 * `notification_shows` has one row for each notification and browser, so a notification is given to one
 * tab of a browser alone; a browser without notifications has rows there only, with the channel `page`.
 * `browser` is a random id the browser keeps. Times are epoch ms. Created by GLOBAL_SCHEMA and migration v35.
 */
export const NOTIFICATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  sender TEXT NOT NULL CHECK(sender IN ('manager', 'person', 'tower')),
  workspace_path TEXT,
  item_id TEXT,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  ended_at INTEGER,
  CHECK ((workspace_path IS NULL) = (item_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_notifications_at ON notifications(at);
CREATE TABLE IF NOT EXISTS notification_targets (
  browser TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  channel TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notification_shows (
  notification_id TEXT NOT NULL,
  browser TEXT NOT NULL,
  name TEXT NOT NULL,
  channel TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('taken', 'shown', 'failed', 'pressed', 'closed')),
  at INTEGER NOT NULL,
  reason TEXT,
  PRIMARY KEY (notification_id, browser)
);
`;

/**
 * Global registry schema (global.db)
 * Stores terminal sessions and migrations across all workspaces
 */
export const GLOBAL_SCHEMA = `
-- Schema versioning
CREATE TABLE IF NOT EXISTS _migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Terminal sessions (Spec 0090 TICK-001)
-- Tracks all terminal sessions across all workspaces for persistence and reconciliation
CREATE TABLE IF NOT EXISTS terminal_sessions (${TERMINAL_SESSIONS_COLUMNS});

${TERMINAL_SESSIONS_INDEXES}
${MACHINE_MANAGER_SCHEMA}

-- File tabs (Spec 0099 Phase 4)
CREATE TABLE IF NOT EXISTS file_tabs (
  id TEXT PRIMARY KEY,
  workspace_path TEXT NOT NULL,
  file_path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_file_tabs_workspace ON file_tabs(workspace_path);

-- Known workspaces (persistent workspace registry)
-- address_name (Spec 1940, migration v20): the workspace's explicit address name, lower-cased,
-- NULL when it is addressed by its directory basename. The rules live in
-- utils/workspace-address.ts; the unique index is only a backstop for them.
CREATE TABLE IF NOT EXISTS known_workspaces (
  workspace_path TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  last_launched_at TEXT NOT NULL DEFAULT (datetime('now')),
  address_name TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_known_workspaces_address_name
  ON known_workspaces(address_name) WHERE address_name IS NOT NULL;

-- Cron tasks (Spec 399)
-- Tracks scheduled task state across all workspaces
CREATE TABLE IF NOT EXISTS cron_tasks (
  id TEXT PRIMARY KEY,
  workspace_path TEXT NOT NULL,
  task_name TEXT NOT NULL,
  last_run INTEGER,
  last_result TEXT,
  last_output TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE(workspace_path, task_name)
);

-- ===========================================================================
-- Issue #1118: tables absorbed from the retired per-workspace state.db.
-- architect/utils/annotations move as-is; builders is RESHAPED to be
-- workspace-scoped (composite PK), mirroring architect (Bugfix #826) — builder
-- ids are <protocol>-<issueNumber>, unique within a workspace but reused across
-- repos, so a single shared table must disambiguate by workspace_path.
-- ===========================================================================

-- Architect sessions (Spec 755 multi-architect; Bugfix #826 workspace-scoped;
-- Issue #832 session_id). id is the architect's name ('main', siblings).
-- imported_from (Spec 2104, migration v26): JSON {towerId, towerSlug, hostname, exportedAt}
-- naming the Tower the row was imported from; NULL for a row that did not come by import.
-- profile, harness, command (Spec 2178, migration v29): the architect's launch record, what
-- every relaunch runs. profile is 'default', 'one-off' or a profile's name, and NULL for a row
-- started before records (unrecorded); harness is NULL only for a default naming none; command
-- is JSON, a string for a default and an array of words otherwise.
CREATE TABLE IF NOT EXISTS architect (
  workspace_path TEXT NOT NULL,
  id TEXT NOT NULL,
  pid INTEGER NOT NULL,
  port INTEGER NOT NULL,
  cmd TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  terminal_id TEXT,
  session_id TEXT,
  imported_from TEXT,
  profile TEXT,
  harness TEXT,
  command TEXT,
  PRIMARY KEY (workspace_path, id)
);

CREATE INDEX IF NOT EXISTS idx_architect_workspace ON architect(workspace_path);

-- Builder sessions. Issue #1118: workspace_path + composite PK so the same
-- builder id can exist in multiple workspaces without collision.
-- imported_from (Spec 2104, migration v26): as on architect.
CREATE TABLE IF NOT EXISTS builders (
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
  imported_from TEXT,
  PRIMARY KEY (workspace_path, id)
);

CREATE INDEX IF NOT EXISTS idx_builders_status ON builders(status);
CREATE INDEX IF NOT EXISTS idx_builders_port ON builders(port);

CREATE TRIGGER IF NOT EXISTS builders_updated_at
  AFTER UPDATE ON builders
  FOR EACH ROW
  BEGIN
    UPDATE builders SET updated_at = datetime('now')
      WHERE workspace_path = NEW.workspace_path AND id = NEW.id;
  END;

-- Utility terminals (UUID-keyed; moved as-is).
CREATE TABLE IF NOT EXISTS utils (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 0,
  pid INTEGER NOT NULL DEFAULT 0,
  terminal_id TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Annotations / file viewers (UUID-keyed; moved as-is).
CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  file TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 0,
  pid INTEGER NOT NULL DEFAULT 0,
  parent_type TEXT NOT NULL CHECK(parent_type IN ('architect', 'builder', 'util')),
  parent_id TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Mailbox (Spec 1313): durable home for every 'afx send'.
-- Persist-first delivery — a row is written before the send response returns, so
-- nothing is lost to a Tower crash/restart/shutdown (the retired in-memory
-- SendBuffer lost held messages on both). Rows address AGENTS (to_agent within
-- workspace_path), not PTYs, so a respawned terminal drains its predecessor's
-- mail. Delivery is authorized elsewhere by the render-gate (Phases 2/4); this
-- table is pure durable state. Timestamps are epoch-ms integers (not SQLite
-- datetime) so ordering and age math are trivial. Additive new table — fresh
-- installs get it here; existing installs get it from migration v15.
CREATE TABLE IF NOT EXISTS mailbox (${MAILBOX_COLUMNS});

${MAILBOX_INDEXES}

${PEER_SCHEMA}
${OWNER_INPUT_BLOCKS_SCHEMA}
${WORKSPACE_IMPORTS_SCHEMA}
${OWNER_SETTINGS_SCHEMA}
${ATTENTION_THREAD_SCHEMA}
${ATTENTION_REQUEST_DONE_SCHEMA}
${ATTENTION_REQUEST_TRACKED_SCHEMA}
${ATTENTION_LOG_SCHEMA}
${ATTENTION_ICE_SCHEMA}
${ATTENTION_FOLLOWUP_SCHEMA}
${ATTENTION_CHANGES_SCHEMA}
${NOTIFICATIONS_SCHEMA}
${CONVERSATION_RECORD_SCHEMA}`;
