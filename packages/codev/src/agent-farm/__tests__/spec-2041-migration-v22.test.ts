/**
 * Spec 2041, migration v22: machine scope in `terminal_sessions` and `mailbox`, and the
 * Machine Manager's identity table. Driven through the real production runner, against a
 * database built at v21 the way an upgraded install has it (columns that arrived by ALTER
 * TABLE sit at the end), populated with every kind of row the rebuild must carry.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

/** `terminal_sessions` as a v21 install that upgraded through the chain has it. */
const V21_TERMINAL_SESSIONS = `
  CREATE TABLE terminal_sessions (
    id TEXT PRIMARY KEY,
    workspace_path TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('architect', 'builder', 'shell')),
    role_id TEXT,
    pid INTEGER,
    shellper_socket TEXT,
    shellper_pid INTEGER,
    shellper_start_time INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    label TEXT,
    cwd TEXT,
    command TEXT,
    shellper_session_id TEXT,
    shellper_secret TEXT
  );
  CREATE INDEX idx_terminal_sessions_workspace ON terminal_sessions(workspace_path);
  CREATE INDEX idx_terminal_sessions_type ON terminal_sessions(type);
`;

/** `mailbox` as a v21 install that upgraded through the chain has it. */
const V21_MAILBOX = `
  CREATE TABLE mailbox (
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
    resolved_at INTEGER,
    not_before INTEGER,
    detail TEXT,
    remote_tower_id TEXT,
    remote_message_id TEXT,
    remote_sender TEXT,
    remote_owner_email TEXT,
    release_hold INTEGER NOT NULL DEFAULT 0,
    released_at INTEGER
  );
  CREATE INDEX idx_mailbox_workspace_status ON mailbox(workspace_path, status);
  CREATE INDEX idx_mailbox_agent_drain ON mailbox(workspace_path, to_agent, status);
  CREATE INDEX idx_mailbox_supersede ON mailbox(supersede_key);
`;

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

function buildV21(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v <= 21; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(V21_TERMINAL_SESSIONS);
  db.exec(V21_MAILBOX);
}

function seedRows(): void {
  const session = db.prepare(`INSERT INTO terminal_sessions
    (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time,
     created_at, label, cwd, command, shellper_session_id, shellper_secret)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  session.run('t-arch', '/w/one', 'architect', 'main', 11, '/run/a.sock', 12, 1000, '2026-01-01 00:00:00', 'Architect', '/w/one', 'claude', 's-a', null);
  session.run('t-build', '/w/one', 'builder', 'spir-7', 21, '/run/b.sock', 22, 2000, '2026-01-02 00:00:00', 'spir-7', '/w/one/.builders/spir-7', 'codex', 's-b', 'secret');
  session.run('t-shell', '/w/two', 'shell', 'shell-1', 31, null, null, null, '2026-01-03 00:00:00', null, null, null, null, null);

  const mail = db.prepare(`INSERT INTO mailbox
    (id, workspace_path, to_agent, terminal_id, from_agent, from_workspace, body, formatted_message,
     no_enter, status, reason, supersede_key, escalated, created_at, updated_at, resolved_at,
     not_before, detail, remote_tower_id, remote_message_id, remote_sender, remote_owner_email,
     release_hold, released_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  mail.run('m-held', '/w/one', 'main', 't-arch', 'spir-7', '/w/one', 'hi', '[from spir-7] hi', 0, 'held', 'busy', null, 1, 100, 110, null, 150, 'user-text', null, null, null, null, 0, null);
  mail.run('m-remote', '/w/one', 'main', null, null, null, 'remote', '[remote] remote', 1, 'held', 'busy', null, 0, 200, 200, null, null, null, 'tower-x', 'req-1', '{"towerId":"tower-x"}', 'o@example.com', 1, null);
  mail.run('m-done', '/w/two', 'shell-1', 't-shell', 'main', '/w/one', 'done', 'done', 0, 'delivered', null, 'cron:x', 0, 300, 310, 310, null, null, null, null, null, null, 0, null);
}

const rowsOf = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();

/** Column definitions in table order: name, type, NOT NULL, default, primary key. */
const tableInfo = (target: Database.Database, table: string) =>
  target.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table);

/** The table's stored definition from its opening parenthesis on: columns and constraints. */
const definition = (target: Database.Database, table: string) => {
  const row = target.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) as { sql: string };
  return row.sql.slice(row.sql.indexOf('('));
};

const indexes = (target: Database.Database, table: string) =>
  (target.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`).all(table) as Array<{ name: string; sql: string }>)
    .map((i) => ({ name: i.name, sql: i.sql.replace(/\s+/g, ' ').replace('IF NOT EXISTS ', '') }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2041-v22-'));
  db = new Database(join(dir, 'global.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2041 — migration v22 (machine scope)', () => {
  it('is not the newest step: v23 (Spec 2093), v24 (Issue #2113), v25 (Issue #2126), v26 (Spec 2104), v27 (Spec 2125), v28 (Spec 2136), v29 (Spec 2178), v30 (Spec 2209), v31 (Spec 2225), v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(38);
  });

  it('carries every terminal session and mail row over intact', () => {
    buildV21();
    seedRows();
    const sessionsBefore = rowsOf('terminal_sessions');
    const mailBefore = rowsOf('mailbox');

    migrate();

    expect(rowsOf('terminal_sessions')).toEqual(sessionsBefore);
    expect(rowsOf('mailbox')).toEqual(mailBefore);
    expect((db.prepare('SELECT version FROM _migrations WHERE version = 22').get() as { version: number }).version).toBe(22);
    expect(logs.some((m) => m.includes('Spec 2041'))).toBe(true);
  });

  it('leaves both tables, and the identity table, exactly as a fresh install has them', () => {
    buildV21();
    seedRows();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      for (const table of ['terminal_sessions', 'mailbox', 'machine_manager']) {
        expect({ table, info: tableInfo(db, table) }).toEqual({ table, info: tableInfo(fresh, table) });
        expect({ table, definition: definition(db, table) }).toEqual({ table, definition: definition(fresh, table) });
        expect({ table, indexes: indexes(db, table) }).toEqual({ table, indexes: indexes(fresh, table) });
      }
    } finally {
      fresh.close();
    }
  });

  it('accepts a machine-scope Machine Manager terminal and refuses every other mix of scope and type', () => {
    buildV21();
    migrate();
    const insert = db.prepare('INSERT INTO terminal_sessions (id, workspace_path, type) VALUES (?, ?, ?)');

    expect(() => insert.run('mm', null, 'machine-manager')).not.toThrow();
    expect(() => insert.run('mm-in-ws', '/w/one', 'machine-manager')).toThrow(/CHECK constraint failed/);
    expect(() => insert.run('arch-no-ws', null, 'architect')).toThrow(/CHECK constraint failed/);
    expect(() => insert.run('unknown', '/w/one', 'dev')).toThrow(/CHECK constraint failed/);
    expect(() => insert.run('ok', '/w/one', 'shell')).not.toThrow();
  });

  it('accepts machine-scope mail only for the Machine Manager', () => {
    buildV21();
    migrate();
    const insert = db.prepare(`INSERT INTO mailbox (id, workspace_path, to_agent, body, formatted_message, created_at, updated_at)
      VALUES (?, ?, ?, 'b', 'b', 1, 1)`);

    expect(() => insert.run('to-mm', null, 'manager')).not.toThrow();
    expect(() => insert.run('to-nobody', null, 'main')).toThrow(/CHECK constraint failed/);
    expect(() => insert.run('to-ws', '/w/one', 'manager')).not.toThrow();
  });

  it('keeps the identity table to one row', () => {
    buildV21();
    migrate();

    db.prepare(`INSERT INTO machine_manager (id, session_id, harness) VALUES (1, 'conv-1', 'claude')`).run();
    expect(() => db.prepare(`INSERT INTO machine_manager (id, session_id) VALUES (2, 'conv-2')`).run()).toThrow(/CHECK constraint failed/);
  });

  it('is idempotent', () => {
    buildV21();
    seedRows();
    migrate();
    const after = { sessions: rowsOf('terminal_sessions'), mail: rowsOf('mailbox') };
    logs = [];

    migrate();

    expect({ sessions: rowsOf('terminal_sessions'), mail: rowsOf('mailbox') }).toEqual(after);
    expect(logs.some((m) => m.includes('Spec 2041'))).toBe(false);
    expect((db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = 22').get() as { n: number }).n).toBe(1);
  });

  it('stamps the marker on a partial database with neither table', () => {
    db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    for (let v = 1; v <= 21; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);

    migrate();

    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((t) => t.name);
    expect(tables).toContain('machine_manager');
    expect(tables).not.toContain('terminal_sessions');
    expect(tables).not.toContain('mailbox');
    expect(db.prepare('SELECT version FROM _migrations WHERE version = 22').get()).toBeTruthy();
  });
});
