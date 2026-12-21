/**
 * Spec 2093, migration v23: the owner's input counts (`owner_input_blocks`). Driven through the real
 * production runner, against a database at v22, and compared with a fresh install's table.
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

/** A database at v22 with a table v23 must leave alone. */
function buildV22(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v <= 22; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(`CREATE TABLE known_workspaces (workspace_path TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  db.prepare(`INSERT INTO known_workspaces (workspace_path, name) VALUES ('/w/one', 'one')`).run();
}

const tableInfo = (target: Database.Database, table: string) =>
  target.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table);

const indexes = (target: Database.Database, table: string) =>
  (target.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`).all(table) as Array<{ name: string; sql: string }>)
    .map((i) => ({ name: i.name, sql: i.sql.replace(/\s+/g, ' ').replace('IF NOT EXISTS ', '') }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2093-v23-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2093 — migration v23 (owner_input_blocks)', () => {
  it('is not the newest step: v24 (Issue #2113), v25 (Issue #2126), v26 (Spec 2104), v27 (Spec 2125), v28 (Spec 2136), v29 (Spec 2178), v30 (Spec 2209), v31 (Spec 2225), v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(39);
  });

  it('walks a v22 database to v23, adding the table and touching no other', () => {
    buildV22();
    migrate();

    expect(db.prepare('SELECT version FROM _migrations WHERE version = 23').get()).toBeTruthy();
    expect(logs.some((m) => m.includes('Spec 2093'))).toBe(true);
    expect(db.prepare('SELECT workspace_path, name FROM known_workspaces').all()).toEqual([{ workspace_path: '/w/one', name: 'one' }]);
    // The table takes a no-workspace row (NULL) and refuses a row without a block or a count.
    const insert = db.prepare('INSERT INTO owner_input_blocks (block_start, workspace_path, inputs) VALUES (?, ?, ?)');
    expect(() => insert.run(360_000, null, 0)).not.toThrow();
    expect(() => insert.run(360_000, '/w/one', 3)).not.toThrow();
    expect(() => insert.run(null, '/w/one', 3)).toThrow(/NOT NULL/);
    expect(() => insert.run(360_000, '/w/one', null)).toThrow(/NOT NULL/);
  });

  it('leaves the table exactly as a fresh install has it', () => {
    buildV22();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(tableInfo(db, 'owner_input_blocks')).toEqual(tableInfo(fresh, 'owner_input_blocks'));
      expect(indexes(db, 'owner_input_blocks')).toEqual(indexes(fresh, 'owner_input_blocks'));
      expect(indexes(fresh, 'owner_input_blocks').map((i) => i.name)).toEqual(['idx_owner_input_blocks_start']);
    } finally {
      fresh.close();
    }
  });

  it('is idempotent and keeps the rows', () => {
    buildV22();
    migrate();
    db.prepare('INSERT INTO owner_input_blocks (block_start, workspace_path, inputs) VALUES (?, ?, ?)').run(720_000, '/w/one', 4);
    logs = [];

    migrate();

    expect(logs.some((m) => m.includes('Spec 2093'))).toBe(false);
    expect(db.prepare('SELECT block_start, workspace_path, inputs FROM owner_input_blocks').all())
      .toEqual([{ block_start: 720_000, workspace_path: '/w/one', inputs: 4 }]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = 23').get() as { n: number }).n).toBe(1);
  });
});
