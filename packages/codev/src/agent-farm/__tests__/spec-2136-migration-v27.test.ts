/**
 * Spec 2136, migration v27: the owner's settings (`owner_settings`). Driven through the real
 * production runner, against a database at v26 (Spec 2104's step, the newest before it), and
 * compared with a fresh install's table.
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

/** A database at v26 with a table v27 must leave alone. */
function buildV26(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v <= 26; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(`CREATE TABLE known_workspaces (workspace_path TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  db.prepare(`INSERT INTO known_workspaces (workspace_path, name) VALUES ('/w/one', 'one')`).run();
}

const tableInfo = (target: Database.Database, table: string) =>
  target.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2136-v27-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2136 — migration v27 (owner_settings)', () => {
  it('is the newest step', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(27);
  });

  it('walks a v26 database to v27, adding the table empty and touching no other', () => {
    buildV26();
    migrate();

    expect(db.prepare('SELECT version FROM _migrations WHERE version = 27').get()).toBeTruthy();
    expect(logs.some((m) => m.includes('Spec 2136'))).toBe(true);
    expect(db.prepare('SELECT workspace_path, name FROM known_workspaces').all()).toEqual([{ workspace_path: '/w/one', name: 'one' }]);
    expect(db.prepare('SELECT * FROM owner_settings').all()).toEqual([]);
    const insert = db.prepare('INSERT INTO owner_settings (key, value, updated_at) VALUES (?, ?, ?)');
    expect(() => insert.run('conversation-view', 'on', 1)).not.toThrow();
    expect(() => insert.run('conversation-view', 'off', 2)).toThrow(/UNIQUE/);
    expect(() => insert.run('other', null, 1)).toThrow(/NOT NULL/);
    expect(() => insert.run('other', 'x', null)).toThrow(/NOT NULL/);
  });

  it('leaves the table exactly as a fresh install has it', () => {
    buildV26();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(tableInfo(db, 'owner_settings')).toEqual(tableInfo(fresh, 'owner_settings'));
      expect(tableInfo(fresh, 'owner_settings').map((c) => (c as { name: string }).name)).toEqual(['key', 'value', 'updated_at']);
    } finally {
      fresh.close();
    }
  });

  it('is idempotent and keeps the rows', () => {
    buildV26();
    migrate();
    db.prepare('INSERT INTO owner_settings (key, value, updated_at) VALUES (?, ?, ?)').run('conversation-view', 'on', 7);
    logs = [];

    migrate();

    expect(logs.some((m) => m.includes('Spec 2136'))).toBe(false);
    expect(db.prepare('SELECT key, value, updated_at FROM owner_settings').all())
      .toEqual([{ key: 'conversation-view', value: 'on', updated_at: 7 }]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = 27').get() as { n: number }).n).toBe(1);
  });
});
