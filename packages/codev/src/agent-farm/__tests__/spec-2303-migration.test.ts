/**
 * Spec 2303, migration v34: the kept log of Attention items. Driven through the real production runner
 * against a database at v33 (Spec 2299's step), and compared with a fresh install's tables. The full
 * chain from v20 on real tables is `peer-storage-migration.test.ts`'s.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ATTENTION_REQUEST_DONE_SCHEMA, ATTENTION_REQUEST_TRACKED_SCHEMA, ATTENTION_THREAD_SCHEMA, GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const STEP = 34;
const STEP_LOG = '[info] Added the Attention log tables (Spec 2303)';
const TABLES = ['attention_item', 'attention_item_ruling', 'attention_item_text', 'attention_removed_workspace'];
/** v35 (Spec 2296) and v36 (Spec 2410) run after it, adding tables of their own, which this test leaves aside. */
const NEXT_LOG = '[info] Added the Attention changes and notifications tables (Spec 2296)';
const V36_LOG = '[info] Added the conversation_record table (Spec 2410)';
const V38_LOG = '[info] Gave the account\'s coordinator the Machine Manager beside every architect: 0 grant(s) (Issue #2105)';
const V39_LOG = '[info] Added the attention_item_ice table (Spec 2496)';
const V37_LOG = '[info] Added the Attention follow-up tables (Spec 2462)';
const NEXT_TABLES = ['attention_changes', 'attention_seen', 'notification_shows', 'notification_targets', 'notifications', 'conversation_record', 'attention_followup', 'attention_followup_post', 'attention_item_ice'];

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database one step before this one, with a request, ended and tracked, the step must leave alone. */
function buildV33(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(`CREATE TABLE known_workspaces (workspace_path TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  db.prepare(`INSERT INTO known_workspaces (workspace_path, name) VALUES ('/w/one', 'one')`).run();
  db.exec(ATTENTION_THREAD_SCHEMA);
  db.exec(ATTENTION_REQUEST_DONE_SCHEMA);
  db.exec(ATTENTION_REQUEST_TRACKED_SCHEMA);
  db.prepare(`INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at, request_id, message_id)
    VALUES ('/w/one', 'request.0a1b2c3d', 1, 'question', 'main', 'Is a log kept?', 5, 'press', 'message')`).run();
  db.prepare(`INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES ('/w/one', 'request.0a1b2c3d', 6)`).run();
  db.prepare(`INSERT INTO attention_request_tracked (workspace_path, item_id, answers, at) VALUES ('/w/one', 'request.0a1b2c3d', 0, 5)`).run();
}

const tableNames = (): string[] =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);

/** The log's tables and indexes as SQLite holds them, however the text was spaced. */
const definition = (target: Database.Database) =>
  (target.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name`).all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>)
    .filter((row) => TABLES.includes(row.tbl_name))
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ') ?? null }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2303-v34-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2303 — migration v34 (the kept log of Attention items)', () => {
  it('is not the newest step: v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP + 5);
  });

  it('walks a v33 database to v34: it adds the tables empty and changes no row', () => {
    buildV33();
    const before = tableNames();
    const rows = () => ['known_workspaces', 'attention_thread', 'attention_request_done', 'attention_request_tracked'].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    const held = rows();
    migrate();

    expect(logs).toEqual([STEP_LOG, NEXT_LOG, V36_LOG, V37_LOG, V38_LOG, V39_LOG]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = 34').get()).toEqual({ n: 1 });
    expect(tableNames()).toEqual([...before, ...TABLES, ...NEXT_TABLES].sort());
    for (const table of TABLES) expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    expect(rows()).toEqual(held);
  });

  it('leaves the tables and their indexes exactly as a fresh install has them', () => {
    buildV33();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(definition(db)).toEqual(definition(fresh));
      expect(definition(fresh).filter((d) => d.type === 'table').map((d) => d.name)).toEqual(TABLES);
    } finally {
      fresh.close();
    }
  });

  it('running it twice changes nothing: no second log, the rows kept', () => {
    buildV33();
    migrate();
    db.prepare(`INSERT INTO attention_item (workspace_path, item_id, first_seen_at) VALUES ('/w/one', 'main-1', 5)`).run();
    logs = [];
    migrate();

    expect(logs).toEqual([]);
    expect(db.prepare('SELECT workspace_path, item_id, first_seen_at, left_at, closing_line FROM attention_item').all()).toEqual([
      { workspace_path: '/w/one', item_id: 'main-1', first_seen_at: 5, left_at: null, closing_line: null },
    ]);
  });

  it('takes only the kinds and routes the log has, and no closing line on an open entry', () => {
    buildV33();
    migrate();
    db.prepare(`INSERT INTO attention_item (id, workspace_path, item_id, first_seen_at) VALUES (1, '/w/one', 'main-1', 5)`).run();
    expect(() => db.prepare(`INSERT INTO attention_item_text (item, at, digest, kind, title, text) VALUES (1, 5, 'd', 'stuck', 't', 'x')`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`INSERT INTO attention_item_ruling (item, at, route, text) VALUES (1, 5, 'chat', 'x')`).run()).toThrow(/CHECK/);
    expect(() => db.prepare(`UPDATE attention_item SET closing_line = 'x' WHERE id = 1`).run()).toThrow(/CHECK/);
  });
});
