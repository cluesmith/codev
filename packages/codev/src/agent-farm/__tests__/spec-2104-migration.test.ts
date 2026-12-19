/**
 * Spec 2104, migration v26: the copy state of imported workspaces (`workspace_imports`, and
 * `imported_from` on `architect` and `builders`). Driven through the real production runner,
 * against a database at v25 (after Issue #2126's v25), and compared with a fresh install's tables.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** `architect` and `builders` as migration v14 created them, the shape every v25 database has. */
const PRE_V26_DDL = `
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
`;

function seedMarkers(through: number): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v <= through; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
}

/** A database at v25 with an architect and a builder that came by no import. */
function buildV25(): void {
  seedMarkers(25);
  db.exec(PRE_V26_DDL);
  db.prepare(`INSERT INTO architect (workspace_path, id, pid, port, cmd, session_id) VALUES ('/w/one', 'main', 0, 0, 'claude', 'sess-1')`).run();
  db.prepare(`INSERT INTO builders (workspace_path, id, name, worktree, branch) VALUES ('/w/one', 'spir-1', 'spir-1', '/w/one/.builders/spir-1', 'builder/spir-1')`).run();
}

const tableInfo = (target: Database.Database, table: string) =>
  target.prepare(`SELECT cid, name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table);

const indexes = (target: Database.Database, table: string) =>
  (target.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`).all(table) as Array<{ name: string; sql: string }>)
    .map((i) => ({ name: i.name, sql: i.sql.replace(/\s+/g, ' ').replace('IF NOT EXISTS ', '') }));

const columnNames = (target: Database.Database, table: string) =>
  (target.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map((c) => c.name);

const hasMarker = (version: number) => Boolean(db.prepare('SELECT version FROM _migrations WHERE version = ?').get(version));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2104-v26-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2104 — migration v26 (workspace_imports, imported_from)', () => {
  it('is not the newest step: v27 (Spec 2125), v28 (Spec 2136), v29 (Spec 2178), v30 (Spec 2209), v31 (Spec 2225), v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(38);
  });

  it('walks a v25 database to v26, adding the table and the columns and keeping every row', () => {
    buildV25();
    migrate();

    expect(hasMarker(26)).toBe(true);
    expect(logs.some((m) => m.includes('Spec 2104'))).toBe(true);
    expect(db.prepare('SELECT id, session_id, imported_from FROM architect').all())
      .toEqual([{ id: 'main', session_id: 'sess-1', imported_from: null }]);
    expect(db.prepare('SELECT id, worktree, imported_from FROM builders').all())
      .toEqual([{ id: 'spir-1', worktree: '/w/one/.builders/spir-1', imported_from: null }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM workspace_imports').get()).toEqual({ n: 0 });
  });

  it('leaves workspace_imports, architect and builders exactly as a fresh install has them', () => {
    buildV25();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      for (const table of ['workspace_imports', 'architect', 'builders']) {
        expect(tableInfo(db, table), table).toEqual(tableInfo(fresh, table));
        expect(indexes(db, table), table).toEqual(indexes(fresh, table));
      }
      expect(columnNames(fresh, 'workspace_imports')).toEqual([
        'workspace_path', 'source', 'exported_at', 'imported_at', 'archive_sha256',
        'conversation_folders', 'trust_offer', 'trust_answered_at', 'cutover_at',
      ]);
      // v29 (Spec 2178) adds the launch record after it.
      expect(columnNames(fresh, 'architect').at(-4)).toBe('imported_from');
      expect(columnNames(fresh, 'builders').at(-1)).toBe('imported_from');
    } finally {
      fresh.close();
    }
  });

  it('refuses a second import record for one workspace path, and a record without its required values', () => {
    buildV25();
    migrate();

    const insert = db.prepare(`INSERT INTO workspace_imports
      (workspace_path, source, exported_at, imported_at, archive_sha256, conversation_folders)
      VALUES (?, ?, ?, ?, ?, ?)`);
    const values = ['/w/one', '{}', 'e', 'i', 'h', '[]'];
    expect(() => insert.run(...values)).not.toThrow();
    expect(() => insert.run(...values)).toThrow(/UNIQUE/);
    expect(() => insert.run('/w/two', null, 'e', 'i', 'h', '[]')).toThrow(/NOT NULL/);
    expect(() => insert.run('/w/two', '{}', 'e', 'i', null, '[]')).toThrow(/NOT NULL/);
  });

  it('is idempotent and keeps the rows', () => {
    buildV25();
    migrate();
    db.prepare(`UPDATE architect SET imported_from = '{"x":1}'`).run();
    logs = [];

    migrate();

    expect(logs.some((m) => m.includes('Spec 2104'))).toBe(false);
    expect(db.prepare('SELECT imported_from FROM architect').get()).toEqual({ imported_from: '{"x":1}' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = 26').get() as { n: number }).n).toBe(1);
  });

  it('on a partial database with no architect or builders table, adds the table alone and the marker', () => {
    seedMarkers(25);
    migrate();

    expect(hasMarker(26)).toBe(true);
    expect(columnNames(db, 'workspace_imports')).toContain('cutover_at');
    expect(columnNames(db, 'architect')).toEqual([]);
    expect(columnNames(db, 'builders')).toEqual([]);
  });

  it('a failure part-way leaves neither the table, a column nor the marker', () => {
    seedMarkers(25);
    db.exec(PRE_V26_DDL.split('CREATE TABLE builders')[0]);
    // A view by the name: it has columns, so the step tries to extend it, and SQLite refuses.
    db.exec(`CREATE VIEW builders AS SELECT 1 AS workspace_path`);

    expect(() => migrate()).toThrow(/view/i);

    expect(hasMarker(26)).toBe(false);
    expect(columnNames(db, 'workspace_imports')).toEqual([]);
    expect(columnNames(db, 'architect')).not.toContain('imported_from');
  });
});
