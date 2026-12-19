/**
 * Spec 2496, migration v39: the owner's times on ice (`attention_item_ice`). Driven through the real
 * production runner against a database at v38, and compared with a fresh install's table.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ATTENTION_LOG_SCHEMA, GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const STEP = 39;
const STEP_LOG = '[info] Added the attention_item_ice table (Spec 2496)';

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database one step before this one, with the Attention log it refers to and one stay in it. */
function buildV38(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(ATTENTION_LOG_SCHEMA);
  db.prepare(`INSERT INTO attention_item (workspace_path, item_id, first_seen_at) VALUES ('/w/one', 'web-4', 1)`).run();
}

const tableNames = (): string[] =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);

const definition = (target: Database.Database) =>
  (target.prepare(`SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'attention_item_ice' ORDER BY name`).all() as Array<{ type: string; name: string; sql: string | null }>)
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ') ?? null }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2496-v39-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2496 — migration v39 (attention_item_ice)', () => {
  it('is the newest step', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP);
  });

  it('walks a v38 database to v39: it adds the table empty and touches no other', () => {
    buildV38();
    const before = tableNames();
    migrate();
    expect(logs).toEqual([STEP_LOG]);
    expect(tableNames()).toEqual([...before, 'attention_item_ice'].sort());
    expect(db.prepare('SELECT * FROM attention_item_ice').all()).toEqual([]);
    expect(db.prepare('SELECT item_id, left_at FROM attention_item').all()).toEqual([{ item_id: 'web-4', left_at: null }]);
  });

  it('leaves the table exactly as a fresh install has it', () => {
    buildV38();
    migrate();
    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(definition(db)).toEqual(definition(fresh));
      expect(definition(fresh).map((d) => d.name)).toEqual(['attention_item_ice', 'idx_attention_item_ice_item', 'idx_attention_item_ice_open']);
    } finally {
      fresh.close();
    }
  });

  it('running it twice changes nothing', () => {
    buildV38();
    migrate();
    db.prepare('INSERT INTO attention_item_ice (item, since, until) VALUES (1, 5, NULL)').run();
    logs = [];
    migrate();
    expect(logs).toEqual([]);
    expect(db.prepare('SELECT item, since FROM attention_item_ice').all()).toEqual([{ item: 1, since: 5 }]);
  });

  it('holds one open record per stay, and an end with its reason or neither', () => {
    buildV38();
    migrate();
    const insert = db.prepare('INSERT INTO attention_item_ice (item, since, until) VALUES (1, ?, NULL)');
    insert.run(1);
    expect(() => insert.run(2)).toThrow(/UNIQUE/);
    db.prepare(`UPDATE attention_item_ice SET ended_at = 3, ended_by = 'owner'`).run();
    expect(() => insert.run(4)).not.toThrow();
    expect(() => db.prepare('UPDATE attention_item_ice SET ended_at = 9 WHERE ended_at IS NULL').run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE attention_item_ice SET ended_at = 9, ended_by = 'melted' WHERE ended_at IS NULL`).run()).toThrow(/CHECK/);
  });
});
