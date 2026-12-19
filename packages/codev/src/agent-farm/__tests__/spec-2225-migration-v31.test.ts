/**
 * Spec 2225, migration v31: `terminal_sessions` may hold a shell on the machine, that is a shell with
 * no workspace. Driven through the real production runner, against the table exactly as v30 has it
 * (vendored here, so it stays v30's when the schema moves on), with rows of every type. v30 (Spec
 * 2209) added only a table of its own, so v30's `terminal_sessions` is v29's.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const STEP = 31;
const STEP_LOG = '[info] terminal_sessions may hold a shell on the machine (Spec 2225)';
/** v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296) and v36 (Spec 2410) run after it, adding tables of their own. */
const NEXT_LOGS = ['[info] Added the attention_request_done table (Spec 2269)', '[info] Added the attention_request_tracked table (Spec 2299)', '[info] Added the Attention log tables (Spec 2303)', '[info] Added the Attention changes and notifications tables (Spec 2296)', '[info] Added the conversation_record table (Spec 2410)', '[info] Added the Attention follow-up tables (Spec 2462)', '[info] Gave the account\'s coordinator the Machine Manager beside every architect: 0 grant(s) (Issue #2105)', '[info] Added the attention_item_ice table (Spec 2496)'];
const NEXT_TABLES = ['attention_request_done', 'attention_request_tracked', 'attention_item', 'attention_item_ruling', 'attention_item_text', 'attention_removed_workspace', 'attention_changes', 'attention_seen', 'notification_shows', 'notification_targets', 'notifications', 'conversation_record', 'attention_followup', 'attention_followup_post', 'attention_item_ice'];

/** `terminal_sessions` and its indexes as v30 has them (and v29 before it). */
const V30_TERMINAL_SESSIONS = `
CREATE TABLE terminal_sessions (
  id TEXT PRIMARY KEY,
  workspace_path TEXT,
  type TEXT NOT NULL
    CHECK(type IN ('architect', 'builder', 'shell', 'machine-manager')),
  role_id TEXT,
  pid INTEGER,
  shellper_socket TEXT,
  shellper_pid INTEGER,
  shellper_start_time INTEGER,
  label TEXT,
  cwd TEXT,
  command TEXT,
  shellper_session_id TEXT,
  shellper_secret TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((type = 'machine-manager') = (workspace_path IS NULL))
);
CREATE INDEX idx_terminal_sessions_workspace ON terminal_sessions(workspace_path);
CREATE INDEX idx_terminal_sessions_type ON terminal_sessions(type);
`;

const COLUMNS = [
  'id', 'workspace_path', 'type', 'role_id', 'pid', 'shellper_socket', 'shellper_pid', 'shellper_start_time',
  'label', 'cwd', 'command', 'shellper_session_id', 'shellper_secret', 'created_at',
];

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database one step before this one, with a row of every type: every column set, and only those required. */
function buildV30(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(V30_TERMINAL_SESSIONS);
  db.exec(`CREATE TABLE known_workspaces (workspace_path TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  db.prepare(`INSERT INTO known_workspaces VALUES ('/w/one', 'one')`).run();

  const full = db.prepare(`INSERT INTO terminal_sessions (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`);
  full.run('t-mm', null, 'machine-manager', null, 41, '/run/mm.sock', 42, 1780000000004, 'Machine Manager', '/af/site-manager', 'claude', 's-mm', null, '2026-12-01 00:00:00');
  full.run('t-arch', '/w/one', 'architect', 'main', 11, '/run/a.sock', 12, 1780000000001, 'Architect', '/w/one', 'claude --x "y z"', 's-a', null, '2026-12-01 00:00:01');
  full.run('t-build', '/w/one', 'builder', 'spir-7', 21, '\\\\.\\pipe\\b', 22, 1780000000002, 'spir-7', '/w/one/.builders/spir-7', 'codex', 's-b', 'secret', '2026-12-01 00:00:02');
  full.run('t-shell', '/w/two', 'shell', 'shell-1', 31, '/run/s.sock', 32, 1780000000003, 'Shell 1 — ünïcode', '/w/two', 'zsh', 's-s', null, '2026-12-01 00:00:03');
  const bare = db.prepare('INSERT INTO terminal_sessions (id, workspace_path, type) VALUES (?, ?, ?)');
  bare.run('t-arch-bare', '/w/two', 'architect');
  bare.run('t-build-bare', '/w/two', 'builder');
  bare.run('t-shell-bare', '/w/two', 'shell');
}

const rowsOf = (target: Database.Database, table: string) => target.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();

const markers = (): number[] =>
  (db.prepare('SELECT version FROM _migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);

const tableInfo = (target: Database.Database) =>
  target.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('terminal_sessions')`).all();

/** The table's stored definition from its opening parenthesis on: columns and constraints. */
const definition = (target: Database.Database) => {
  const row = target.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'terminal_sessions'`).get() as { sql: string };
  return row.sql.slice(row.sql.indexOf('('));
};

const indexes = (target: Database.Database) =>
  (target.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'terminal_sessions' AND sql IS NOT NULL ORDER BY name`).all() as Array<{ name: string; sql: string }>)
    .map((i) => ({ name: i.name, sql: i.sql.replace(/\s+/g, ' ').replace('IF NOT EXISTS ', '') }));

/** Everything in the database but the rebuilt table's own text: its triggers, views, tables and indexes. */
const objects = () =>
  db.prepare(`SELECT type, name, tbl_name FROM sqlite_master ORDER BY type, name`).all();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2225-v31-'));
  db = new Database(join(dir, 'global.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2225 — migration v31 (a shell on the machine)', () => {
  it('is not the newest step: v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP + NEXT_LOGS.length);
  });

  it('keeps every row of every type, column for column, and adds none', () => {
    buildV30();
    const before = rowsOf(db, 'terminal_sessions');
    expect(before).toHaveLength(7);

    migrate();

    expect(rowsOf(db, 'terminal_sessions')).toEqual(before);
    expect(rowsOf(db, 'known_workspaces')).toEqual([{ workspace_path: '/w/one', name: 'one' }]);
    expect(logs).toEqual([STEP_LOG, ...NEXT_LOGS]);
    expect(markers()).toEqual(Array.from({ length: STEP + NEXT_LOGS.length }, (_, i) => i + 1));
  });

  it('keeps the indexes and everything else in the database, and leaves no temporary table', () => {
    buildV30();
    const before = objects();
    const indexesBefore = indexes(db);
    expect(indexesBefore.map((i) => i.name)).toEqual(['idx_terminal_sessions_type', 'idx_terminal_sessions_workspace']);

    migrate();

    expect(objects().filter((o) => !NEXT_TABLES.includes((o as { tbl_name: string }).tbl_name))).toEqual(before);
    expect(indexes(db)).toEqual(indexesBefore);
  });

  it('leaves the table exactly as a fresh install has it, and no trigger on either', () => {
    buildV30();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(definition(db)).toBe(definition(fresh));
      expect(tableInfo(db)).toEqual(tableInfo(fresh));
      expect(indexes(db)).toEqual(indexes(fresh));
      for (const target of [db, fresh]) {
        expect(target.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'terminal_sessions'`).all()).toEqual([]);
      }
    } finally {
      fresh.close();
    }
  });

  it('lets a shell be in machine scope, and nothing else that could not be before', () => {
    buildV30();
    const insert = () => db.prepare('INSERT INTO terminal_sessions (id, workspace_path, type) VALUES (?, ?, ?)');
    expect(() => insert().run('machine-shell', null, 'shell')).toThrow(/CHECK/);

    migrate();

    expect(() => insert().run('machine-shell', null, 'shell')).not.toThrow();
    expect(() => insert().run('machine-manager-2', null, 'machine-manager')).not.toThrow();
    for (const type of ['architect', 'builder']) {
      expect(() => insert().run(`machine-${type}`, null, type), type).toThrow(/CHECK/);
    }
    expect(() => insert().run('workspace-manager', '/w/one', 'machine-manager')).toThrow(/CHECK/);
    expect(() => insert().run('dev', '/w/one', 'dev')).toThrow(/CHECK/);
  });

  it('a failed rebuild leaves the old table, its rows and indexes as they were, and no marker', () => {
    buildV30();
    // A row neither the old table nor the new one allows, which only the copy will meet.
    db.pragma('ignore_check_constraints = ON');
    db.prepare(`INSERT INTO terminal_sessions (id, workspace_path, type) VALUES ('bad', NULL, 'builder')`).run();
    db.pragma('ignore_check_constraints = OFF');
    const rows = rowsOf(db, 'terminal_sessions');
    const everything = objects();
    const table = definition(db);

    expect(() => migrate()).toThrow(/CHECK/);

    expect(rowsOf(db, 'terminal_sessions')).toEqual(rows);
    expect(objects()).toEqual(everything);
    expect(definition(db)).toBe(table);
    expect(markers()).toEqual(Array.from({ length: STEP - 1 }, (_, i) => i + 1));
    expect(logs).toEqual([]);
  });

  it('is idempotent, and keeps a machine shell recorded since', () => {
    buildV30();
    migrate();
    db.prepare(`INSERT INTO terminal_sessions (id, workspace_path, type, role_id, label) VALUES ('ms', NULL, 'shell', 'shell-1', 'Shell 1')`).run();
    const before = rowsOf(db, 'terminal_sessions');
    logs = [];

    migrate();

    expect(logs).toEqual([]);
    expect(rowsOf(db, 'terminal_sessions')).toEqual(before);
    expect((db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = ?').get(STEP) as { n: number }).n).toBe(1);
  });

  it('on a partial database with no such table, records the marker and makes no table', () => {
    db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);

    migrate();

    expect(markers()).toContain(STEP);
    expect(tableInfo(db)).toEqual([]);
  });
});
