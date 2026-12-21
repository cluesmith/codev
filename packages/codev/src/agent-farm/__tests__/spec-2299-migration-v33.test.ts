/**
 * Spec 2299, migration v33: the owner's presses of Track on requests (`attention_request_tracked`).
 * Driven through the real production runner against a database at v32 (Spec 2269's step, the newest
 * before it), and compared with a fresh install's table. The full chain from v20 on real tables is
 * `peer-storage-migration.test.ts`'s.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ATTENTION_REQUEST_DONE_SCHEMA, ATTENTION_THREAD_SCHEMA, GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';
import { readRequests } from '../db/attention-thread.js';

const STEP = 33;
const STEP_LOG = '[info] Added the attention_request_tracked table (Spec 2299)';
/** v34 (Spec 2303), v35 (Spec 2296) and v36 (Spec 2410) run after it, adding tables of their own, which this test leaves aside. */
const NEXT_LOGS = ['[info] Added the Attention log tables (Spec 2303)', '[info] Added the Attention changes and notifications tables (Spec 2296)', '[info] Added the conversation_record table (Spec 2410)', '[info] Added the Attention follow-up tables (Spec 2462)', '[info] Gave the account\'s coordinator the Machine Manager beside every architect: 0 grant(s) (Issue #2105)', '[info] Added the attention_item_ice table (Spec 2496)'];
const NEXT_TABLES = ['attention_item', 'attention_item_ruling', 'attention_item_text', 'attention_removed_workspace', 'attention_changes', 'attention_seen', 'notification_shows', 'notification_targets', 'notifications', 'conversation_record', 'attention_followup', 'attention_followup_post', 'attention_item_ice'];
const ID = 'request.0a1b2c3d';

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database one step before this one, holding an open request and an ended one. */
function buildV32(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(ATTENTION_THREAD_SCHEMA);
  db.exec(ATTENTION_REQUEST_DONE_SCHEMA);
  const ask = db.prepare(`INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at, request_id, message_id)
                          VALUES ('/w/one', ?, 1, 'question', 'main', 'Look into it', 1, ?, ?)`);
  ask.run(ID, 'press-1', 'message-1');
  ask.run('request.0a1b2c3e', 'press-2', 'message-2');
  db.prepare(`INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES ('/w/one', 'request.0a1b2c3e', 2)`).run();
}

/** Everything the database holds but the new table (and the next steps' after it), its rows and the markers. */
const everythingElse = () =>
  (db.prepare(`SELECT name, tbl_name, sql FROM sqlite_master ORDER BY name`).all() as Array<{ name: string; tbl_name: string; sql: string | null }>)
    .filter((o) => o.tbl_name !== 'attention_request_tracked' && !NEXT_TABLES.includes(o.tbl_name))
    .map((o) => [o, o.name === o.tbl_name && o.name !== '_migrations' ? db.prepare(`SELECT * FROM ${o.name}`).all() : null]);

const markers = (): number[] =>
  (db.prepare('SELECT version FROM _migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);

/** The table and its implicit index as SQLite holds them, however the text was spaced. */
const definition = (target: Database.Database) =>
  (target.prepare(`SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'attention_request_tracked' ORDER BY name`).all() as Array<{ type: string; name: string; sql: string | null }>)
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ') ?? null }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2299-v33-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2299 — migration v33 (attention_request_tracked)', () => {
  it('is not the newest step: v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP + NEXT_LOGS.length);
  });

  it('walks a v32 database to v33: it adds the table empty and changes nothing else, so no request is tracked', () => {
    buildV32();
    const before = everythingElse();
    migrate();

    expect(logs).toEqual([STEP_LOG, ...NEXT_LOGS]);
    expect(markers()).toEqual(Array.from({ length: STEP + NEXT_LOGS.length }, (_, i) => i + 1));
    expect(everythingElse()).toEqual(before);
    expect(db.prepare('SELECT * FROM attention_request_tracked').all()).toEqual([]);
    expect(readRequests(db, '/w/one').map((r) => [r.id, r.trackedAt, r.setAside])).toEqual([[ID, null, false]]);
  });

  it('leaves the table exactly as a fresh install has it', () => {
    buildV32();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(definition(db)).toEqual(definition(fresh));
      expect(definition(fresh).map((d) => d.name)).toEqual(['attention_request_tracked', 'sqlite_autoindex_attention_request_tracked_1']);
    } finally {
      fresh.close();
    }
  });

  it('running it twice changes nothing: no second log, the rows kept', () => {
    buildV32();
    migrate();
    db.prepare(`INSERT INTO attention_request_tracked (workspace_path, item_id, answers, at) VALUES ('/w/one', ?, 2, 5)`).run(ID);
    logs = [];
    migrate();

    expect(logs).toEqual([]);
    expect(db.prepare('SELECT workspace_path, item_id, answers, at FROM attention_request_tracked').all()).toEqual([
      { workspace_path: '/w/one', item_id: ID, answers: 2, at: 5 },
    ]);
  });

  it('a failed step leaves neither the table nor its marker', () => {
    buildV32();
    db.exec(`CREATE TRIGGER no_marker BEFORE INSERT ON _migrations BEGIN SELECT RAISE(ABORT, 'disk full'); END`);

    expect(() => migrate()).toThrow('disk full');

    expect(definition(db)).toEqual([]);
    expect(markers()).toEqual(Array.from({ length: STEP - 1 }, (_, i) => i + 1));
    expect(logs).toEqual([]);
  });

  it('keeps one row per request and number of answers in a workspace', () => {
    buildV32();
    migrate();
    const insert = db.prepare(`INSERT INTO attention_request_tracked (workspace_path, item_id, answers, at) VALUES (?, ?, ?, 1)`);
    insert.run('/w/one', ID, 1);
    expect(() => insert.run('/w/one', ID, 1)).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() => insert.run('/w/one', ID, 2)).not.toThrow();
    expect(() => insert.run('/w/two', ID, 1)).not.toThrow();
  });
});
