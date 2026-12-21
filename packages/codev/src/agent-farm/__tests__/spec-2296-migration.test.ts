/**
 * Spec 2296, migration v35: the Attention changes told to the Machine Manager (`attention_seen`,
 * `attention_changes`), and the person's notifications (`notifications`, `notification_targets`,
 * `notification_shows`). Driven through the real production runner against a database at v34 (Spec 2303's
 * step, the newest before it), and compared with a fresh install's tables. The full chain from v20 on real
 * tables is `peer-storage-migration.test.ts`'s.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ATTENTION_LOG_SCHEMA, GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const STEP = 35;
const STEP_LOG = '[info] Added the Attention changes and notifications tables (Spec 2296)';
const TABLES = ['attention_changes', 'attention_seen', 'notification_shows', 'notification_targets', 'notifications'];
/** v36 (Spec 2410) runs after it, adding a table of its own, which this test leaves aside. */
const NEXT_LOGS = ['[info] Added the conversation_record table (Spec 2410)', '[info] Added the Attention follow-up tables (Spec 2462)', '[info] Gave the account\'s coordinator the Machine Manager beside every architect: 0 grant(s) (Issue #2105)', '[info] Added the attention_item_ice table (Spec 2496)'];
const NEXT_TABLES = ['conversation_record', 'attention_followup', 'attention_followup_post', 'attention_item_ice'];

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database one step before this one, with the kept log's tables and rows the step must leave alone. */
function buildV34(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(`CREATE TABLE known_workspaces (workspace_path TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  db.prepare(`INSERT INTO known_workspaces (workspace_path, name) VALUES ('/w/one', 'one')`).run();
  db.exec(ATTENTION_LOG_SCHEMA);
  db.prepare(`INSERT INTO attention_item (workspace_path, item_id, first_seen_at) VALUES ('/w/one', 'main-1', 5)`).run();
}

const tableNames = (): string[] =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);

const markers = (): number[] =>
  (db.prepare('SELECT version FROM _migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);

/** The tables and their indexes as SQLite holds them, however the text was spaced. */
const definitions = (target: Database.Database) =>
  (target.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name`).all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>)
    .filter((row) => TABLES.includes(row.tbl_name))
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ') ?? null }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2296-v35-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2296 — migration v35 (Attention changes and notifications)', () => {
  it('is not the newest step: v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP + NEXT_LOGS.length);
  });

  it('walks a v34 database to v35: it adds the five tables empty and touches no other', () => {
    buildV34();
    const before = tableNames();
    migrate();

    expect(logs).toEqual([STEP_LOG, ...NEXT_LOGS]);
    expect(markers()).toEqual(Array.from({ length: STEP + NEXT_LOGS.length }, (_, i) => i + 1));
    expect(tableNames()).toEqual([...before, ...TABLES, ...NEXT_TABLES].sort());
    for (const table of TABLES) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    expect(db.prepare('SELECT workspace_path, name FROM known_workspaces').all()).toEqual([{ workspace_path: '/w/one', name: 'one' }]);
    expect(db.prepare('SELECT workspace_path, item_id FROM attention_item').all()).toEqual([{ workspace_path: '/w/one', item_id: 'main-1' }]);
  });

  it('leaves the tables and their indexes exactly as a fresh install has them', () => {
    buildV34();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(definitions(db)).toEqual(definitions(fresh));
      expect(definitions(fresh).filter((d) => d.type === 'table').map((d) => d.name)).toEqual(TABLES);
      expect(definitions(fresh).filter((d) => d.sql !== null && d.type === 'index').map((d) => d.name)).toEqual(['idx_attention_changes_told', 'idx_notifications_at']);
    } finally {
      fresh.close();
    }
  });

  it('running it twice changes nothing: no second log, the rows kept', () => {
    buildV34();
    migrate();
    db.prepare(`INSERT INTO attention_seen (workspace_path, kind, item_id, title, state) VALUES ('/w/one', 'item', 'main-1', 'Ship?', '{}')`).run();
    logs = [];
    migrate();

    expect(logs).toEqual([]);
    expect(db.prepare('SELECT item_id FROM attention_seen').all()).toEqual([{ item_id: 'main-1' }]);
  });

  it('holds one row for an item, one for a notification in a browser, and an item or no item for a notification', () => {
    buildV34();
    migrate();
    const seen = db.prepare(`INSERT INTO attention_seen (workspace_path, kind, item_id, title, state) VALUES ('/w/one', ?, 'x', 't', '{}')`);
    seen.run('item');
    seen.run('request');
    expect(() => seen.run('item')).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() => seen.run('other')).toThrow(/CHECK/);

    const show = db.prepare(`INSERT INTO notification_shows (notification_id, browser, name, channel, state, at) VALUES ('n1', ?, 'Chrome on Mac', 'browser-tab', 'taken', 1)`);
    show.run('b1');
    show.run('b2');
    expect(() => show.run('b1')).toThrow(/UNIQUE|PRIMARY KEY/);

    const notification = db.prepare(`INSERT INTO notifications (id, at, sender, workspace_path, item_id, title, text) VALUES (?, 1, 'manager', ?, ?, 't', 'x')`);
    notification.run('n1', '/w/one', 'main-1');
    notification.run('n2', null, null);
    expect(() => notification.run('n3', '/w/one', null)).toThrow(/CHECK/);
  });
});
