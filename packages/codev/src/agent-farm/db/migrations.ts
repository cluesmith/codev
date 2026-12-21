/**
 * global.db forward-only migrations (Issue #1476).
 *
 * The migration sequence used to live inline inside the private
 * `ensureGlobalDatabase()` path in `db/index.ts`, so migration tests could only
 * drive hand-maintained *replicas* of it. This module is the single source of
 * truth both production init and the tests call:
 *
 *   - `ensureGlobalDatabase()` calls `runGlobalMigrations(db)` on an existing
 *     database (fresh installs get the final shape from GLOBAL_SCHEMA and stamp
 *     every marker up to `GLOBAL_CURRENT_VERSION` instead).
 *   - `__tests__/spec-1313-migration.test.ts` builds a database at a historical
 *     version and calls the very same function, so the SQL under test is the SQL
 *     that ships.
 *
 * The runner takes an explicit `db` handle (matching `db/mailbox.ts` /
 * `db/consolidate.ts`) — it never opens a connection, reads a singleton, or sets
 * pragmas. Every step is idempotent and gated on its `_migrations` marker, so
 * calling it repeatedly on the same handle is a no-op. Migrations are
 * forward-only by project convention; there is no reverse SQL.
 */

import type Database from 'better-sqlite3';
import { existsSync, readdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  ATTENTION_CHANGES_SCHEMA,
  ATTENTION_FOLLOWUP_SCHEMA,
  ATTENTION_ICE_SCHEMA,
  ATTENTION_LOG_SCHEMA,
  ATTENTION_REQUEST_DONE_SCHEMA,
  ATTENTION_REQUEST_TRACKED_SCHEMA,
  ATTENTION_THREAD_SCHEMA,
  CONVERSATION_RECORD_SCHEMA,
  MAILBOX_COLUMNS,
  MAILBOX_INDEXES,
  NOTIFICATIONS_SCHEMA,
  OWNER_INPUT_BLOCKS_SCHEMA,
  OWNER_SETTINGS_SCHEMA,
  PEER_COORDINATOR_CHANGES_SCHEMA,
  PEER_GRANTS_COLUMNS,
  PEER_SCHEMA,
  MACHINE_MANAGER_SCHEMA,
  TERMINAL_SESSIONS_COLUMNS,
  TERMINAL_SESSIONS_INDEXES,
  WORKSPACE_IMPORTS_SCHEMA,
} from './schema.js';

/** Current migration version — bump when adding new migrations. */
export const GLOBAL_CURRENT_VERSION = 39;

/**
 * The migration that gives an architect row its launch record (Spec 2178). A Tower whose
 * `GLOBAL_CURRENT_VERSION` is at least this has the code that starts an architect on a profile,
 * so the CLI reads the liveness route's `schemaVersion` against it before asking for one (R11).
 */
export const AGENT_LAUNCH_SCHEMA_VERSION = 29;

export interface GlobalMigrationOptions {
  /**
   * Sink for per-migration progress lines. Defaults to `console.log`, which is
   * what the production open path wants; tests pass a collector (or a no-op) to
   * keep output clean and to assert which steps actually ran.
   */
  log?: (message: string) => void;
  /**
   * Directory holding shellper sockets, whose files migration v8 renames.
   * Defaults to `~/.codev/run` — the production location. Tests point it at a
   * temp directory so driving the real runner never touches a developer's live
   * sockets.
   */
  runDir?: string;
}

/**
 * Run every outstanding global.db migration against `db`.
 *
 * Safe to call on any existing database that reached its recorded version through
 * migrations: each step checks its own `_migrations` marker first, so applied steps
 * are skipped and the call converges on the `GLOBAL_CURRENT_VERSION` shape.
 *
 * NOT for a fresh database. A GLOBAL_SCHEMA-shaped database with no markers would run
 * v5 against the long-renamed `terminal_sessions.project_path` — which is why
 * `ensureGlobalDatabase()` stamps every marker on the fresh path instead of running
 * the chain. That shape is rejected at entry with a named error rather than an opaque
 * mid-chain SQLite failure.
 *
 * @throws if the database carries the post-v9 `workspace_path` shape without the v9
 * marker to match (a fresh schema that never walked the chain).
 */
export function runGlobalMigrations(
  db: Database.Database,
  options: GlobalMigrationOptions = {}
): void {
  const log = options.log ?? ((message: string) => console.log(message));
  const runDir = options.runDir ?? join(homedir(), '.codev', 'run');

  // Ensure _migrations table exists for tracking
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);

  // Precondition. Steps v5/v7/v8/v9 read and rebuild the project_path-era tables, so
  // the chain only makes sense on a database that reached its recorded version through
  // migrations. A fresh GLOBAL_SCHEMA database with no markers would instead die at v5
  // with an opaque `no such column: project_path` — so name that shape here. Production
  // never reaches this (ensureGlobalDatabase stamps every marker on the fresh path); it
  // exists because the runner is now callable from anywhere.
  const terminalSessions = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='terminal_sessions'")
    .get();
  if (terminalSessions) {
    const renamed = (db.prepare(`PRAGMA table_info(terminal_sessions)`).all() as Array<{ name: string }>)
      .some((c) => c.name === 'workspace_path');
    const v9Marker = db.prepare('SELECT version FROM _migrations WHERE version = 9').get();
    if (renamed && !v9Marker) {
      throw new Error(
        'runGlobalMigrations: refusing to run on a database whose terminal_sessions is already ' +
          'workspace_path-shaped but has no v9 migration marker. This is a fresh GLOBAL_SCHEMA ' +
          'database that never walked the chain — stamp markers 1..GLOBAL_CURRENT_VERSION instead ' +
          '(see ensureGlobalDatabase), or the chain will fail mid-way on renamed columns.'
      );
    }
  }

  // Migration v2: No-op (previously added columns to port_allocations, now removed by Spec 0098)
  const v2 = db.prepare('SELECT version FROM _migrations WHERE version = 2').get();
  if (!v2) {
    db.prepare('INSERT INTO _migrations (version) VALUES (2)').run();
  }

  // Migration v3: Add terminal_sessions table (Spec 0090 TICK-001)
  const v3 = db.prepare('SELECT version FROM _migrations WHERE version = 3').get();
  if (!v3) {
    // Create terminal_sessions table if it doesn't exist
    db.exec(`
      CREATE TABLE IF NOT EXISTS terminal_sessions (
        id TEXT PRIMARY KEY,
        project_path TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('architect', 'builder', 'shell')),
        role_id TEXT,
        pid INTEGER,
        tmux_session TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_terminal_sessions_project ON terminal_sessions(project_path);
      CREATE INDEX IF NOT EXISTS idx_terminal_sessions_type ON terminal_sessions(type);
    `);
    db.prepare('INSERT INTO _migrations (version) VALUES (3)').run();
    log('[info] Created terminal_sessions table (Spec 0090 TICK-001)');
  }

  // Migration v4: Add file_tabs table (Spec 0099 Phase 4)
  const v4 = db.prepare('SELECT version FROM _migrations WHERE version = 4').get();
  if (!v4) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS file_tabs (
        id TEXT PRIMARY KEY,
        project_path TEXT NOT NULL,
        file_path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_file_tabs_project ON file_tabs(project_path);
    `);
    db.prepare('INSERT INTO _migrations (version) VALUES (4)').run();
    log('[info] Created file_tabs table (Spec 0099 Phase 4)');
  }

  // Migration v5: Add known_projects table for persistent project registry
  const v5 = db.prepare('SELECT version FROM _migrations WHERE version = 5').get();
  if (!v5) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS known_projects (
        project_path TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        last_launched_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    // Seed from existing terminal_sessions so current projects appear immediately
    db.exec(`
      INSERT OR IGNORE INTO known_projects (project_path, name, last_launched_at)
      SELECT DISTINCT project_path, '', datetime('now') FROM terminal_sessions;
    `);
    db.prepare('INSERT INTO _migrations (version) VALUES (5)').run();
    log('[info] Created known_projects table');
  }

  // Migration v6: Add shepherd columns to terminal_sessions (Spec 0104)
  const v6 = db.prepare('SELECT version FROM _migrations WHERE version = 6').get();
  if (!v6) {
    const cols = ['shepherd_socket TEXT', 'shepherd_pid INTEGER', 'shepherd_start_time INTEGER'];
    for (const col of cols) {
      try {
        db.exec(`ALTER TABLE terminal_sessions ADD COLUMN ${col}`);
      } catch {
        // Column already exists (fresh install ran updated schema)
      }
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (6)').run();
    log('[info] Added shepherd columns to terminal_sessions (Spec 0104)');
  }

  // Migration v7: Drop tmux_session column from terminal_sessions (Spec 0104 Phase 4)
  const v7 = db.prepare('SELECT version FROM _migrations WHERE version = 7').get();
  if (!v7) {
    // SQLite table-rebuild pattern to drop the tmux_session column
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS terminal_sessions_new (
          id TEXT PRIMARY KEY,
          project_path TEXT NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('architect', 'builder', 'shell')),
          role_id TEXT,
          pid INTEGER,
          shepherd_socket TEXT,
          shepherd_pid INTEGER,
          shepherd_start_time INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT OR IGNORE INTO terminal_sessions_new
          SELECT id, project_path, type, role_id, pid, shepherd_socket, shepherd_pid, shepherd_start_time, created_at
          FROM terminal_sessions;
        DROP TABLE terminal_sessions;
        ALTER TABLE terminal_sessions_new RENAME TO terminal_sessions;
        CREATE INDEX IF NOT EXISTS idx_terminal_sessions_project ON terminal_sessions(project_path);
        CREATE INDEX IF NOT EXISTS idx_terminal_sessions_type ON terminal_sessions(type);
      `);
    } catch {
      // Table may already be in the correct schema (fresh install)
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (7)').run();
    log('[info] Dropped tmux_session column from terminal_sessions (Spec 0104)');
  }

  // Migration v8: Rename shepherd_* columns to shellper_* (Spec 0106)
  const v8 = db.prepare('SELECT version FROM _migrations WHERE version = 8').get();
  if (!v8) {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS terminal_sessions_new (
          id TEXT PRIMARY KEY,
          project_path TEXT NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('architect', 'builder', 'shell')),
          role_id TEXT,
          pid INTEGER,
          shellper_socket TEXT,
          shellper_pid INTEGER,
          shellper_start_time INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT OR IGNORE INTO terminal_sessions_new
          SELECT id, project_path, type, role_id, pid, shepherd_socket, shepherd_pid, shepherd_start_time, created_at
          FROM terminal_sessions;
        DROP TABLE terminal_sessions;
        ALTER TABLE terminal_sessions_new RENAME TO terminal_sessions;
        CREATE INDEX IF NOT EXISTS idx_terminal_sessions_project ON terminal_sessions(project_path);
        CREATE INDEX IF NOT EXISTS idx_terminal_sessions_type ON terminal_sessions(type);
        UPDATE terminal_sessions SET shellper_socket = REPLACE(shellper_socket, 'shepherd-', 'shellper-')
          WHERE shellper_socket LIKE '%shepherd-%';
      `);
    } catch {
      // Table may already be in the correct schema (fresh install)
    }
    // Rename physical socket files on disk
    try {
      if (existsSync(runDir)) {
        const files = readdirSync(runDir);
        for (const file of files) {
          if (file.startsWith('shepherd-') && file.endsWith('.sock')) {
            const newName = file.replace('shepherd-', 'shellper-');
            try {
              renameSync(join(runDir, file), join(runDir, newName));
            } catch {
              // Skip files that can't be renamed (missing, permissions, etc.)
            }
          }
        }
      }
    } catch {
      // Skip if run directory doesn't exist or can't be read
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (8)').run();
    log('[info] Renamed shepherd columns to shellper in terminal_sessions (Spec 0106)');
  }

  // Migration v9: Rename project_path → workspace_path in all tables (Spec 0112)
  // Note: Fresh installs never reach here (handled by the caller), so old column
  // names are guaranteed.
  // Wrapped in a transaction for atomicity — all three renames succeed or none do.
  const v9 = db.prepare('SELECT version FROM _migrations WHERE version = 9').get();
  if (!v9) {
    const migrate = db.transaction(() => {
      // 1. Rename terminal_sessions.project_path → workspace_path
      db.exec(`
        CREATE TABLE IF NOT EXISTS terminal_sessions_new (
          id TEXT PRIMARY KEY,
          workspace_path TEXT NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('architect', 'builder', 'shell')),
          role_id TEXT,
          pid INTEGER,
          shellper_socket TEXT,
          shellper_pid INTEGER,
          shellper_start_time INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT OR IGNORE INTO terminal_sessions_new
          SELECT id, project_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, created_at
          FROM terminal_sessions;
        DROP TABLE terminal_sessions;
        ALTER TABLE terminal_sessions_new RENAME TO terminal_sessions;
        CREATE INDEX IF NOT EXISTS idx_terminal_sessions_workspace ON terminal_sessions(workspace_path);
        CREATE INDEX IF NOT EXISTS idx_terminal_sessions_type ON terminal_sessions(type);
      `);

      // 2. Rename file_tabs.project_path → workspace_path
      db.exec(`
        CREATE TABLE IF NOT EXISTS file_tabs_new (
          id TEXT PRIMARY KEY,
          workspace_path TEXT NOT NULL,
          file_path TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        INSERT OR IGNORE INTO file_tabs_new
          SELECT id, project_path, file_path, created_at
          FROM file_tabs;
        DROP TABLE file_tabs;
        ALTER TABLE file_tabs_new RENAME TO file_tabs;
        CREATE INDEX IF NOT EXISTS idx_file_tabs_workspace ON file_tabs(workspace_path);
      `);

      // 3. Rename known_projects → known_workspaces with project_path → workspace_path
      db.exec(`
        CREATE TABLE IF NOT EXISTS known_workspaces (
          workspace_path TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          last_launched_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT OR IGNORE INTO known_workspaces (workspace_path, name, last_launched_at)
          SELECT project_path, name, last_launched_at FROM known_projects;
        DROP TABLE IF EXISTS known_projects;
      `);

      db.prepare('INSERT INTO _migrations (version) VALUES (9)').run();
    });
    migrate();
    log('[info] Renamed project_path → workspace_path in global tables (Spec 0112)');
  }

  // Migration v10: Add cron_tasks table (Spec 399)
  const v10 = db.prepare('SELECT version FROM _migrations WHERE version = 10').get();
  if (!v10) {
    db.exec(`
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
    `);
    db.prepare('INSERT INTO _migrations (version) VALUES (10)').run();
    log('[info] Created cron_tasks table (Spec 399)');
  }

  // Migration v11: Add label column to terminal_sessions (Spec 468)
  const v11 = db.prepare('SELECT version FROM _migrations WHERE version = 11').get();
  if (!v11) {
    try {
      db.exec(`ALTER TABLE terminal_sessions ADD COLUMN label TEXT`);
    } catch {
      // Column may already exist from a fresh install
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (11)').run();
    log('[info] Added label column to terminal_sessions (Spec 468)');
  }

  // Migration v12: Add cwd column to terminal_sessions (Bugfix #506)
  const v12 = db.prepare('SELECT version FROM _migrations WHERE version = 12').get();
  if (!v12) {
    try {
      db.exec(`ALTER TABLE terminal_sessions ADD COLUMN cwd TEXT`);
    } catch {
      // Column may already exist from a fresh install
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (12)').run();
    log('[info] Added cwd column to terminal_sessions (Bugfix #506)');
  }

  // Migration v13: Backfill terminal_sessions.role_id for legacy architect rows (Spec 755)
  // Pre-v13 rows for architects always stored role_id as NULL because there was only
  // ever one architect per workspace. Multi-architect support requires the name to be
  // present in role_id so reconnect can re-key the in-memory map. The idempotent
  // backfill sets role_id = 'main' for legacy rows; subsequent architect rows write
  // their explicit name and are unaffected.
  const v13 = db.prepare('SELECT version FROM _migrations WHERE version = 13').get();
  if (!v13) {
    db.prepare(`
      UPDATE terminal_sessions
         SET role_id = 'main'
       WHERE type = 'architect' AND role_id IS NULL
    `).run();
    db.prepare('INSERT INTO _migrations (version) VALUES (13)').run();
    log('[info] Backfilled architect role_id with \'main\' (Spec 755)');
  }

  // Migration v14: Absorb the retired state.db tables (Issue #1118).
  // Creates architect/builders/utils/annotations in global.db at their final
  // shape. architect/utils/annotations move as-is; builders is RESHAPED with a
  // workspace_path column + composite PK (workspace_path, id) so the same
  // builder id can exist in multiple workspaces. Idempotent via
  // `CREATE TABLE IF NOT EXISTS`. The one-time data migration of legacy
  // state.db files is a separate, marker-gated step run at Tower boot
  // (db/consolidate.ts) — NOT here — so opening global.db never moves data.
  const v14 = db.prepare('SELECT version FROM _migrations WHERE version = 14').get();
  if (!v14) {
    db.exec(`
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
      CREATE INDEX IF NOT EXISTS idx_architect_workspace ON architect(workspace_path);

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

      CREATE TABLE IF NOT EXISTS utils (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 0,
        pid INTEGER NOT NULL DEFAULT 0,
        terminal_id TEXT,
        started_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        file TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 0,
        pid INTEGER NOT NULL DEFAULT 0,
        parent_type TEXT NOT NULL CHECK(parent_type IN ('architect', 'builder', 'util')),
        parent_id TEXT,
        started_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    db.prepare('INSERT INTO _migrations (version) VALUES (14)').run();
    log('[info] Absorbed state.db tables into global.db (Issue #1118)');
  }

  // Migration v15: Add mailbox table (Spec 1313 — mailbox-first delivery).
  // Additive new table: every `afx send` is persisted here before the send
  // response returns, so nothing is lost to a Tower crash/restart/shutdown.
  // Rows address AGENTS (to_agent), not PTYs, so a respawned terminal drains its
  // predecessor's mail. No rows to migrate — the retired SendBuffer was in-memory.
  // Idempotent via CREATE TABLE / CREATE INDEX IF NOT EXISTS (fresh installs
  // already created it from GLOBAL_SCHEMA and reach the marker as a no-op).
  const v15 = db.prepare('SELECT version FROM _migrations WHERE version = 15').get();
  if (!v15) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS mailbox (
        id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        to_agent TEXT NOT NULL,
        terminal_id TEXT,
        from_agent TEXT,
        from_workspace TEXT,
        body TEXT NOT NULL,
        formatted_message TEXT NOT NULL,
        no_enter INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'held'
          CHECK(status IN ('held', 'delivered', 'superseded', 'dismissed')),
        reason TEXT CHECK(reason IN ('busy', 'no-profile', 'no-live-pty')),
        supersede_key TEXT,
        escalated INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_mailbox_workspace_status ON mailbox(workspace_path, status);
      CREATE INDEX IF NOT EXISTS idx_mailbox_agent_drain ON mailbox(workspace_path, to_agent, status);
      CREATE INDEX IF NOT EXISTS idx_mailbox_supersede ON mailbox(supersede_key);
    `);
    db.prepare('INSERT INTO _migrations (version) VALUES (15)').run();
    log('[info] Created the inbox table (Spec 1313)');
  }

  // Migration v16: Add command column to terminal_sessions (Spec 1313).
  // The render-gate resolves an agent's classifier profile from its launch
  // command (PtySession.command). Shellper-backed sessions were created with
  // command: '' and the profile fell back to reading `.builder-start.sh` —
  // which only builder worktrees have. Architects run in the workspace root
  // (no launch script), so they never resolved and every `afx send architect`
  // held `no-profile`. Persisting the command lets the reconcile/reconnect
  // paths restore identity after a Tower restart, so architects resolve
  // directly and survive restart (builders keep the launch-script backstop).
  // Mirrors the label (v11) / cwd (v12) column adds.
  const v16 = db.prepare('SELECT version FROM _migrations WHERE version = 16').get();
  if (!v16) {
    // Only skip the ALTER when the column genuinely exists already (fresh install
    // ran GLOBAL_SCHEMA). A blanket try/catch would let a REAL alter failure be
    // recorded as "migrated" — and since saveTerminalSession's INSERT now names
    // `command`, every future write would then fail against a table missing it.
    const hasCommand = (db.prepare(`PRAGMA table_info(terminal_sessions)`).all() as Array<{ name: string }>)
      .some((c) => c.name === 'command');
    if (!hasCommand) {
      db.exec(`ALTER TABLE terminal_sessions ADD COLUMN command TEXT`);
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (16)').run();
    log('[info] Added command column to terminal_sessions (Spec 1313 restart-safe render-gate identity)');
  }

  // Migration v17: Add not_before column to mailbox (Spec 1313 round 3 — durable `--delay`).
  // `afx send --delay` now persists its row at REQUEST time with not_before = now + delay*1000
  // and defers delivery through the render gate, so a delayed send survives a Tower restart
  // (the conscious reversal of Spec 1307's drop-on-restart semantics). A row is deliverable
  // only when `not_before IS NULL OR not_before <= now`; null means deliver-ASAP (every
  // pre-round-3 row). PRAGMA-gated ADD COLUMN mirroring v16 — a blanket try/catch would let a
  // real ALTER failure be recorded as "migrated" and every subsequent mailbox insert (which
  // now names not_before) would then fail against a table missing it. Do NOT edit v15 in place:
  // dev machines on this branch already applied it, so the column must arrive as its own step.
  const v17 = db.prepare('SELECT version FROM _migrations WHERE version = 17').get();
  if (!v17) {
    const hasNotBefore = (db.prepare(`PRAGMA table_info(mailbox)`).all() as Array<{ name: string }>)
      .some((c) => c.name === 'not_before');
    if (!hasNotBefore) {
      db.exec(`ALTER TABLE mailbox ADD COLUMN not_before INTEGER`);
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (17)').run();
    log('[info] Added not_before column to the inbox table (Spec 1313 durable --delay)');
  }

  // Migration v18: Add detail column to mailbox (Issue #1482 — the gate verdict's detail).
  // The render gate already distinguishes a legitimately-occupied composer (`user-text` — a
  // human at the line, the safe and intended hold) from a composer it CANNOT verify
  // (`no-region-end`/`no-composer-marker` — a drifted profile, a torn frame, or a dims
  // divergence, which will never clear on its own). That distinction lived only in memory on
  // `DeliveryOutcome.detail`, so every operator surface — `afx inbox`, the send response, the
  // held/escalation logs, the owner starvation notice — showed a bare `busy` for both. The two
  // cases have DIFFERENT remedies, so the row has to carry which one it is.
  //
  // Deliberately NO CHECK constraint, unlike the sibling `reason` column: SQLite cannot add one
  // via ALTER TABLE, so a CHECK present in GLOBAL_SCHEMA and absent here would make a fresh
  // install and an upgraded install structurally different — the exact convergence the
  // migration suite asserts. The value set is enforced in TypeScript (`MailboxGateDetail`).
  // Same PRAGMA-gated ADD COLUMN shape as v16/v17: a blanket try/catch would let a real ALTER
  // failure be recorded as "migrated", and every subsequent mailbox write (which now names
  // `detail`) would then fail against a table missing it.
  const v18 = db.prepare('SELECT version FROM _migrations WHERE version = 18').get();
  if (!v18) {
    const hasDetail = (db.prepare(`PRAGMA table_info(mailbox)`).all() as Array<{ name: string }>)
      .some((c) => c.name === 'detail');
    if (!hasDetail) {
      db.exec(`ALTER TABLE mailbox ADD COLUMN detail TEXT`);
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (18)').run();
    log('[info] Added detail column to the inbox table (Issue #1482 gate-verdict detail)');
  }

  // Migration v19: Add shellper_session_id and shellper_secret to terminal_sessions (Spec 1658).
  // A Windows shellper listens on a named pipe that any local user can open, so every
  // connection presents a per-session secret, and a reconnect after a Tower restart proves
  // identity by the WELCOME's session id instead of the process start time. Both values must
  // survive the restart, so they live on the row. The session id used to be recoverable only by
  // parsing the `shellper-<id>.sock` basename, which a pipe name does not carry. Both columns
  // are nullable: `shellper_secret` is always null on POSIX, and pre-v19 rows keep the basename
  // fallback. Same PRAGMA-gated ADD COLUMN shape as v16-v18.
  const v19 = db.prepare('SELECT version FROM _migrations WHERE version = 19').get();
  if (!v19) {
    const columns = (db.prepare(`PRAGMA table_info(terminal_sessions)`).all() as Array<{ name: string }>)
      .map((c) => c.name);
    // An empty column list means there is no terminal_sessions table to extend (a
    // partial database, such as the per-migration test harness builds).
    if (columns.length > 0) {
      if (!columns.includes('shellper_session_id')) {
        db.exec(`ALTER TABLE terminal_sessions ADD COLUMN shellper_session_id TEXT`);
      }
      if (!columns.includes('shellper_secret')) {
        db.exec(`ALTER TABLE terminal_sessions ADD COLUMN shellper_secret TEXT`);
      }
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (19)').run();
    log('[info] Added shellper_session_id and shellper_secret columns to terminal_sessions (Spec 1658)');
  }

  // Migration v20: Add address_name to known_workspaces (Spec 1940).
  // A workspace can be given an explicit address name, the remedy for two workspaces that
  // share a directory basename. Nullable: a workspace with no explicit name is addressed by
  // its basename, which is every row that exists before this migration. Stored lower-cased.
  // The naming rules are enforced in utils/workspace-address.ts; the partial unique index is
  // a backstop against a second writer, not the rule. Same PRAGMA-gated ADD COLUMN shape as
  // v16-v19.
  const v20 = db.prepare('SELECT version FROM _migrations WHERE version = 20').get();
  if (!v20) {
    const columns = (db.prepare(`PRAGMA table_info(known_workspaces)`).all() as Array<{ name: string }>)
      .map((c) => c.name);
    // An empty column list means there is no known_workspaces table to extend (a
    // partial database, such as the per-migration test harness builds).
    if (columns.length > 0) {
      if (!columns.includes('address_name')) {
        db.exec(`ALTER TABLE known_workspaces ADD COLUMN address_name TEXT`);
      }
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_known_workspaces_address_name
           ON known_workspaces(address_name) WHERE address_name IS NOT NULL`
      );
    }
    db.prepare('INSERT INTO _migrations (version) VALUES (20)').run();
    log('[info] Added address_name column to known_workspaces (Spec 1940 explicit workspace names)');
  }

  // Migration v21: Tower-to-Tower messaging storage (Spec 1967).
  // Additive only, so held mail is never copied or rebuilt. `mailbox` gains the nullable
  // remote-provenance columns, `release_hold` (1 = held for release) and `released_at` (when the
  // owner released it), none with a CHECK
  // for v18's reason; the new tables come from PEER_SCHEMA, the same text GLOBAL_SCHEMA
  // embeds, so a fresh install and an upgraded one cannot diverge. Each ADD COLUMN is gated
  // on PRAGMA table_info, as v16 to v20 are; the whole step is one transaction, so a failure
  // leaves neither columns nor tables nor the marker. The switch has no row afterwards, which
  // read as off when this step was written (Spec 2402 reads it as never touched, so on), and no
  // grant exists: no Tower grant admits a remote message until a person gives one.
  const v21 = db.prepare('SELECT version FROM _migrations WHERE version = 21').get();
  if (!v21) {
    db.transaction(() => {
      const columns = (db.prepare(`PRAGMA table_info(mailbox)`).all() as Array<{ name: string }>)
        .map((c) => c.name);
      // An empty column list means there is no mailbox table to extend (a partial
      // database, such as the per-migration test harness builds).
      if (columns.length > 0) {
        for (const [name, ddl] of V21_MAILBOX_COLUMNS) {
          if (!columns.includes(name)) {
            db.exec(`ALTER TABLE mailbox ADD COLUMN ${name} ${ddl}`);
          }
        }
      }
      db.exec(PEER_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (21)').run();
    })();
    log('[info] Added Tower-to-Tower messaging storage (Spec 1967)');
  }

  // Migration v22: machine scope (Spec 2041).
  // A terminal or a mail row may now belong to the machine rather than a workspace: the Machine
  // Manager's. SQLite can neither drop a NOT NULL nor alter a CHECK, so `terminal_sessions`
  // (nullable workspace_path, the Machine Manager's type) and `mailbox` (nullable workspace_path)
  // are rebuilt from the same column text GLOBAL_SCHEMA uses, which also puts every column in
  // the fresh-install order. Rows are copied by name, every one of them; none of the existing
  // rows is machine scope, so each passes the new CHECKs. The Machine Manager's one-row identity
  // table comes from MACHINE_MANAGER_SCHEMA. One transaction: a failure leaves neither a
  // half-rebuilt table nor the marker.
  const v22 = db.prepare('SELECT version FROM _migrations WHERE version = 22').get();
  if (!v22) {
    db.transaction(() => {
      rebuildTable(db, 'terminal_sessions', TERMINAL_SESSIONS_COLUMNS, TERMINAL_SESSIONS_INDEXES);
      rebuildTable(db, 'mailbox', MAILBOX_COLUMNS, MAILBOX_INDEXES);
      db.exec(MACHINE_MANAGER_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (22)').run();
    })();
    log('[info] Added machine scope to terminal_sessions and the inbox table, and the machine_manager table (Spec 2041)');
  }

  // Migration v23: the owner's input counts (Spec 2093). One new table from
  // OWNER_INPUT_BLOCKS_SCHEMA, the same text GLOBAL_SCHEMA embeds; no other table is touched.
  // One transaction: a failure leaves neither the table nor the marker.
  const v23 = db.prepare('SELECT version FROM _migrations WHERE version = 23').get();
  if (!v23) {
    db.transaction(() => {
      db.exec(OWNER_INPUT_BLOCKS_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (23)').run();
    })();
    log('[info] Added the owner_input_blocks table (Spec 2093)');
  }

  // Migration v24: the sent mark for reporting the owner's time (Issue #2113). One nullable
  // column on owner_input_blocks, NULL (unsent) for every row that exists; OWNER_INPUT_BLOCKS_SCHEMA
  // carries it for a fresh install, and for a table v23 creates on this same run, so the ADD COLUMN
  // is gated on PRAGMA table_info as v16 to v20 are. One transaction: a failure leaves neither the
  // column nor the marker.
  const v24 = db.prepare('SELECT version FROM _migrations WHERE version = 24').get();
  if (!v24) {
    db.transaction(() => {
      const columns = (db.prepare(`PRAGMA table_info(owner_input_blocks)`).all() as Array<{ name: string }>)
        .map((c) => c.name);
      // An empty column list means there is no table to extend (a partial database, such as the
      // per-migration test harness builds).
      if (columns.length > 0 && !columns.includes('sent_at')) {
        db.exec(`ALTER TABLE owner_input_blocks ADD COLUMN sent_at INTEGER`);
      }
      db.prepare('INSERT INTO _migrations (version) VALUES (24)').run();
    })();
    log('[info] Added the sent_at column to owner_input_blocks (Issue #2113)');
  }

  // Migration v25: the Site Manager is the Machine Manager (Issue #2126). Codev 4.0.0's v22 stored
  // its terminal as type `site-manager` and its identity in a `site_manager` table; 4.0.1 names
  // both for the Machine Manager. `terminal_sessions` is rebuilt (SQLite cannot alter a CHECK) from
  // the shared column text with each `site-manager` row's type rewritten, so a running Machine
  // Manager's row, shellper and all, is carried over and Tower reconnects it rather than starting a
  // second one. The identity row moves to `machine_manager`, and `site_manager` is dropped. A
  // database that came through v22 on this version already has both names (the shared text), and
  // only the rebuild runs, changing nothing. One transaction: a failure leaves neither table
  // half-done nor the marker.
  const v25 = db.prepare('SELECT version FROM _migrations WHERE version = 25').get();
  if (!v25) {
    db.transaction(() => {
      rebuildTable(db, 'terminal_sessions', TERMINAL_SESSIONS_COLUMNS, TERMINAL_SESSIONS_INDEXES, {
        temporary: 'terminal_sessions_v25',
        expressions: { type: "CASE type WHEN 'site-manager' THEN 'machine-manager' ELSE type END" },
      });
      const oldIdentity = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'site_manager'").get();
      if (oldIdentity) {
        db.exec(MACHINE_MANAGER_SCHEMA);
        db.exec(`INSERT OR REPLACE INTO machine_manager (id, session_id, harness, updated_at)
          SELECT id, session_id, harness, updated_at FROM site_manager`);
        db.exec('DROP TABLE site_manager');
      }
      db.prepare('INSERT INTO _migrations (version) VALUES (25)').run();
    })();
    log('[info] Renamed the Site Manager to the Machine Manager in terminal_sessions and its identity table (Issue #2126)');
  }

  // Migration v26: copy state for imported workspaces (Spec 2104). The workspace_imports table
  // from WORKSPACE_IMPORTS_SCHEMA, the same text GLOBAL_SCHEMA embeds, and a nullable
  // imported_from column on architect and builders, NULL for every row that exists (none came
  // by import). Each ADD COLUMN is gated on PRAGMA table_info, as v16 to v20 and v24 are. One
  // transaction: a failure leaves neither the table, the columns nor the marker.
  const v26 = db.prepare('SELECT version FROM _migrations WHERE version = 26').get();
  if (!v26) {
    db.transaction(() => {
      db.exec(WORKSPACE_IMPORTS_SCHEMA);
      for (const table of ['architect', 'builders']) {
        const columns = (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>)
          .map((c) => c.name);
        // An empty column list means there is no table to extend (a partial database, such as
        // the per-migration test harness builds).
        if (columns.length > 0 && !columns.includes('imported_from')) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN imported_from TEXT`);
        }
      }
      db.prepare('INSERT INTO _migrations (version) VALUES (26)').run();
    })();
    log('[info] Added the workspace_imports table and imported_from columns (Spec 2104)');
  }

  // Migration v27: the account's coordinator, and reading another Tower (Spec 2125). A grant gains
  // a subject (a Tower, or the coordinator role), a capability (mail, read, read-decisions) and, for
  // a role grant, the registration it was made under. The primary key changes, so `peer_grants` is
  // rebuilt from PEER_GRANTS_COLUMNS, the text PEER_SCHEMA embeds, when it lacks `subject`; every row
  // is copied with the new columns' DDL defaults, a Tower subject, the mail capability and no
  // registration, which is exactly what it meant. No role grant exists afterwards. The rest is
  // additive: each ADD COLUMN is gated on PRAGMA table_info, as v16 to v24 are, and the new table
  // comes from its shared text. A database still below v21 gets all of it from v21's PEER_SCHEMA,
  // and this step then finds it present (as v24 finds v23's table). Inside, the gating is by column
  // presence, so moving this step to a later number is safe. Its number must be its own, though:
  // the step runs only while marker 27 is absent, so another step recording 27 would skip it whole
  // (peer-storage-migration.test.ts fails when two steps record one number). One transaction: a
  // failure leaves neither the rebuilt table, a column, the new table nor the marker.
  const v27 = db.prepare('SELECT version FROM _migrations WHERE version = 27').get();
  if (!v27) {
    db.transaction(() => {
      const columnsOf = (table: string) =>
        (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map((c) => c.name);
      // An empty column list means there is no table to extend (a partial database, such as the
      // per-migration test harness builds); rebuildTable leaves such a table alone too.
      if (!columnsOf('peer_grants').includes('subject')) {
        rebuildTable(db, 'peer_grants', PEER_GRANTS_COLUMNS, '', { temporary: 'peer_grants_v27' });
      }
      for (const [table, added] of V27_PEER_COLUMNS) {
        const columns = columnsOf(table);
        if (columns.length === 0) continue;
        for (const [name, ddl] of added) {
          if (!columns.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
        }
      }
      db.exec(PEER_COORDINATOR_CHANGES_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (27)').run();
    })();
    log("[info] Added the account's coordinator and remote reads to Tower-to-Tower messaging storage (Spec 2125)");
  }

  // Migration v28: the owner's settings (Spec 2136). One new table from OWNER_SETTINGS_SCHEMA, the
  // same text GLOBAL_SCHEMA embeds; no other table is touched, and no row is written (no row means
  // each setting's default). One transaction: a failure leaves neither the table nor the marker.
  const v28 = db.prepare('SELECT version FROM _migrations WHERE version = 28').get();
  if (!v28) {
    db.transaction(() => {
      db.exec(OWNER_SETTINGS_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (28)').run();
    })();
    log('[info] Added the owner_settings table (Spec 2136)');
  }

  // Migration v29: an architect's launch record (Spec 2178). Nullable profile, harness and command
  // columns on `architect`, NULL for every row that exists: such a row is unrecorded, starts on the
  // workspace default and gets its record at that start (R6). Each ADD COLUMN is gated on
  // pragma_table_info, as v26's are, so moving this step to another number is safe; its number must
  // still be its own (peer-storage-migration.test.ts fails when two steps record one). One
  // transaction: a failure leaves neither a column nor the marker.
  const v29 = db.prepare('SELECT version FROM _migrations WHERE version = 29').get();
  if (!v29) {
    db.transaction(() => {
      const columns = (db.prepare('SELECT name FROM pragma_table_info(?)').all('architect') as Array<{ name: string }>)
        .map((c) => c.name);
      // An empty column list means there is no table to extend (a partial database, such as the
      // per-migration test harness builds).
      if (columns.length > 0) {
        for (const name of V29_ARCHITECT_LAUNCH_COLUMNS) {
          if (!columns.includes(name)) db.exec(`ALTER TABLE architect ADD COLUMN ${name} TEXT`);
        }
      }
      db.prepare('INSERT INTO _migrations (version) VALUES (29)').run();
    })();
    log('[info] Added the launch record columns to architect (Spec 2178)');
  }

  // Migration v30: the questions and answers on Attention items (Spec 2209). One new table from
  // ATTENTION_THREAD_SCHEMA, the same text GLOBAL_SCHEMA embeds; no other table is touched. One
  // transaction: a failure leaves neither the table nor the marker.
  const v30 = db.prepare('SELECT version FROM _migrations WHERE version = 30').get();
  if (!v30) {
    db.transaction(() => {
      db.exec(ATTENTION_THREAD_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (30)').run();
    })();
    log('[info] Added the attention_thread table (Spec 2209)');
  }

  // Migration v31: a shell on the machine (Spec 2225). `terminal_sessions` is rebuilt from the shared
  // column text (SQLite cannot alter a CHECK), whose CHECK lets a machine-scope row be a shell as well
  // as the Machine Manager; no row is changed. A database that came through v22 or v25 on this
  // version already has that text, and the rebuild changes nothing. One transaction: a failure leaves
  // the old table as it was, and no marker. Its number must be its own (the Spec 2178 migration test
  // fails when two steps record one).
  const v31 = db.prepare('SELECT version FROM _migrations WHERE version = 31').get();
  if (!v31) {
    db.transaction(() => {
      rebuildTable(db, 'terminal_sessions', TERMINAL_SESSIONS_COLUMNS, TERMINAL_SESSIONS_INDEXES, {
        temporary: 'terminal_sessions_v31',
      });
      db.prepare('INSERT INTO _migrations (version) VALUES (31)').run();
    })();
    log('[info] terminal_sessions may hold a shell on the machine (Spec 2225)');
  }

  // Migration v32: the requests the owner ended on the Attention page (Spec 2269). One new table from
  // ATTENTION_REQUEST_DONE_SCHEMA, the same text GLOBAL_SCHEMA embeds; no other table is touched. A
  // request's own rows are ordinary `attention_thread` rows, so that table does not change. One
  // transaction: a failure leaves neither the table nor the marker.
  const v32 = db.prepare('SELECT version FROM _migrations WHERE version = 32').get();
  if (!v32) {
    db.transaction(() => {
      db.exec(ATTENTION_REQUEST_DONE_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (32)').run();
    })();
    log('[info] Added the attention_request_done table (Spec 2269)');
  }

  // Migration v33: the owner's presses of Track on requests (Spec 2299). One new table from
  // ATTENTION_REQUEST_TRACKED_SCHEMA, the same text GLOBAL_SCHEMA embeds; no other table is touched.
  // One transaction: a failure leaves neither the table nor the marker.
  const v33 = db.prepare('SELECT version FROM _migrations WHERE version = 33').get();
  if (!v33) {
    db.transaction(() => {
      db.exec(ATTENTION_REQUEST_TRACKED_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (33)').run();
    })();
    log('[info] Added the attention_request_tracked table (Spec 2299)');
  }

  // Migration v34: the kept log of Attention items (Spec 2303). Four new tables, empty, from the same
  // text as GLOBAL_SCHEMA; no existing table changes.
  const v34 = db.prepare('SELECT version FROM _migrations WHERE version = 34').get();
  if (!v34) {
    db.transaction(() => {
      db.exec(ATTENTION_LOG_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (34)').run();
    })();
    log('[info] Added the Attention log tables (Spec 2303)');
  }

  // Migration v35: the Attention changes told to the Machine Manager, and the person's notifications
  // (Spec 2296). Five new tables from ATTENTION_CHANGES_SCHEMA and NOTIFICATIONS_SCHEMA, the same text
  // GLOBAL_SCHEMA embeds; no other table is touched. One transaction: a failure leaves none of them, and
  // no marker.
  const v35 = db.prepare('SELECT version FROM _migrations WHERE version = 35').get();
  if (!v35) {
    db.transaction(() => {
      db.exec(ATTENTION_CHANGES_SCHEMA);
      db.exec(NOTIFICATIONS_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (35)').run();
    })();
    log('[info] Added the Attention changes and notifications tables (Spec 2296)');
  }

  // Migration v36: a Codex agent's last reported session and record, kept across restarts (Spec 2410,
  // R5.5). One new table from CONVERSATION_RECORD_SCHEMA, the same text GLOBAL_SCHEMA embeds; no other
  // table is touched. One transaction: a failure leaves neither the table nor the marker.
  const v36 = db.prepare('SELECT version FROM _migrations WHERE version = 36').get();
  if (!v36) {
    db.transaction(() => {
      db.exec(CONVERSATION_RECORD_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (36)').run();
    })();
    log('[info] Added the conversation_record table (Spec 2410)');
  }

  // Migration v37: separate follow-up threads (Spec 2462), with no change to old rows or tables.
  const v37 = db.prepare('SELECT version FROM _migrations WHERE version = 37').get();
  if (!v37) {
    db.transaction(() => {
      db.exec(ATTENTION_FOLLOWUP_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (37)').run();
    })();
    log('[info] Added the Attention follow-up tables (Spec 2462)');
  }

  // Migration v38: the account's coordinator, where it may message every architect here, may message
  // the Machine Manager here too (Issue #2105). Data only: one role grant of mail, scope `manager`, at
  // most, beside the stored role grant to every architect; no table's shape changes (`scope` has no
  // CHECK). One transaction with its marker: a failure leaves neither the row nor the marker.
  const v38 = db.prepare('SELECT version FROM _migrations WHERE version = 38').get();
  if (!v38) {
    const added = db.transaction(() => {
      const count = mirrorCoordinatorManagerGrant(db);
      db.prepare('INSERT INTO _migrations (version) VALUES (38)').run();
      return count;
    })();
    log(`[info] Gave the account's coordinator the Machine Manager beside every architect: ${added} grant(s) (Issue #2105)`);
  }

  // Migration v39: the owner's times on ice (Spec 2496). One new table from ATTENTION_ICE_SCHEMA, the
  // same text GLOBAL_SCHEMA embeds; no other table is touched. One transaction with its marker.
  const v39 = db.prepare('SELECT version FROM _migrations WHERE version = 39').get();
  if (!v39) {
    db.transaction(() => {
      db.exec(ATTENTION_ICE_SCHEMA);
      db.prepare('INSERT INTO _migrations (version) VALUES (39)').run();
    })();
    log('[info] Added the attention_item_ice table (Spec 2496)');
  }
}

interface V38RoleMailRow {
  registration: string;
  mode: string;
  created_at: number;
  updated_at: number;
}

/**
 * Migration v38's body (Issue #2105): give the account's coordinator mail to the Machine Manager here
 * where a stored role grant lets it message every architect here, so a yes given before the bundle
 * named the Machine Manager covers it without asking again. Returns how many rows it wrote, 0 or 1.
 *
 * - **Sources:** the role's (`subject = 'coordinator'`) mail grants of scope `every-architect` or `all`
 *   (`all` covers every architect too, so a role given more is not given less). A narrower role grant,
 *   a read, and every Tower grant are not sources.
 * - **Write:** `peer_grants` keys a role grant without its registration, so the role holds at most one
 *   `manager` grant. With sources and none stored, one row under the registration of the most recently
 *   updated source; its mode `hold` if any source under that registration holds, else `deliver`; its
 *   created time the earliest of those sources' and its updated time the latest, so the date the
 *   coordinator's sentence prints stays the date the person chose.
 * - **Nothing else:** it deletes nothing and changes no existing row. A role `manager` grant already
 *   stored means it writes nothing, so running it twice writes nothing the second time, whatever the
 *   marker says.
 *
 * A database with no `peer_grants` (a partial one, such as the per-migration test harness builds) is
 * left alone, as {@link rebuildTable} leaves one.
 */
export function mirrorCoordinatorManagerGrant(db: Database.Database): number {
  const hasGrants = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'peer_grants'").get();
  if (!hasGrants) return 0;
  const stored = db
    .prepare("SELECT 1 FROM peer_grants WHERE subject = 'coordinator' AND capability = 'mail' AND scope = 'manager'")
    .get();
  if (stored) return 0;
  const sources = db
    .prepare(
      `SELECT registration, mode, created_at, updated_at FROM peer_grants
       WHERE subject = 'coordinator' AND capability = 'mail' AND scope IN ('every-architect', 'all')
       ORDER BY updated_at DESC, scope ASC`,
    )
    .all() as V38RoleMailRow[];
  if (sources.length === 0) return 0;
  const registration = sources[0].registration;
  const under = sources.filter((row) => row.registration === registration);
  const mode = under.some((row) => row.mode === 'hold') ? 'hold' : 'deliver';
  return db
    .prepare(
      `INSERT OR IGNORE INTO peer_grants
         (subject, peer_tower_id, capability, workspace_path, scope, architect, mode, registration, created_at, updated_at)
       VALUES ('coordinator', '', 'mail', '', 'manager', '', ?, ?, ?, ?)`,
    )
    .run(
      mode,
      registration,
      Math.min(...under.map((row) => row.created_at)),
      Math.max(...under.map((row) => row.updated_at)),
    ).changes;
}

/** The columns migration v29 adds to `architect`, in order. GLOBAL_SCHEMA declares the same, last. */
const V29_ARCHITECT_LAUNCH_COLUMNS: readonly string[] = ['profile', 'harness', 'command'];

/**
 * Rebuild `table` with `columns` (migrations v22, v25, v27 and v31): create the new shape under a temporary
 * name, copy every row by column name, drop the old table, rename, and recreate the indexes.
 * Copying by the columns both shapes share keeps rows intact whatever order the old table's
 * columns arrived in (later columns were added by ALTER TABLE, at the end). `expressions` gives a
 * column's value as SQL over the old row instead of the column itself (v25 rewrites `type`). A
 * database with no such table (a partial one, such as the per-migration test harness builds) is
 * left alone.
 */
function rebuildTable(
  db: Database.Database,
  table: string,
  columns: string,
  indexes: string,
  options: { temporary?: string; expressions?: Record<string, string> } = {},
): void {
  const columnNames = (name: string) =>
    (db.prepare('SELECT name FROM pragma_table_info(?)').all(name) as Array<{ name: string }>).map((c) => c.name);
  const oldColumns = columnNames(table);
  if (oldColumns.length === 0) return;

  const temporary = options.temporary ?? `${table}_v22`;
  const expressions = options.expressions ?? {};
  db.exec(`DROP TABLE IF EXISTS ${temporary}`);
  db.exec(`CREATE TABLE ${temporary} (${columns})`);
  const sharedColumns = columnNames(temporary).filter((name) => oldColumns.includes(name));
  const shared = sharedColumns.join(', ');
  const values = sharedColumns.map((name) => expressions[name] ?? name).join(', ');
  db.exec(`INSERT INTO ${temporary} (${shared}) SELECT ${values} FROM ${table}`);
  db.exec(`DROP TABLE ${table}`);
  db.exec(`ALTER TABLE ${temporary} RENAME TO ${table}`);
  db.exec(indexes);
}

/** The columns migration v27 adds, per table, in order. PEER_SCHEMA declares the same, last in each table. */
const V27_PEER_COLUMNS: ReadonlyArray<readonly [table: string, columns: ReadonlyArray<readonly [name: string, ddl: string]>]> = [
  [
    'peer_settings',
    [
      ['listing_self_roles', 'TEXT'],
      ['coordinator_tower_id', 'TEXT'],
      ['coordinator_slug', 'TEXT'],
      ['coordinator_observed_at', 'INTEGER'],
      ['coordinator_scope', 'TEXT'],
      ['coordinator_answer', 'TEXT'],
      ['coordinator_answered_at', 'INTEGER'],
      ['coordinator_answer_scope', 'TEXT'],
      ['read_cursor_key', 'BLOB'],
    ],
  ],
  ['peer_towers', [['roles', "TEXT NOT NULL DEFAULT '[]'"]]],
  [
    'peer_records',
    [
      ['query_what', 'TEXT'],
      ['answer_size', 'INTEGER'],
      ['admitted_by', 'TEXT'],
    ],
  ],
];

/** The columns migration v21 adds to `mailbox`, in order. GLOBAL_SCHEMA declares the same. */
const V21_MAILBOX_COLUMNS: ReadonlyArray<readonly [name: string, ddl: string]> = [
  ['remote_tower_id', 'TEXT'],
  ['remote_message_id', 'TEXT'],
  ['remote_sender', 'TEXT'],
  ['remote_owner_email', 'TEXT'],
  ['release_hold', 'INTEGER NOT NULL DEFAULT 0'],
  ['released_at', 'INTEGER'],
];
