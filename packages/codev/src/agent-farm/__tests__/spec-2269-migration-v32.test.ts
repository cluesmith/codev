/**
 * Spec 2269, migration v32: the requests the owner ended on the Attention page
 * (`attention_request_done`). Driven through the real production runner against a database at v31
 * (Spec 2225's step, the newest before it), and compared with a fresh install's table. The full chain
 * from v20 on real tables is `peer-storage-migration.test.ts`'s.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const STEP = 32;
const STEP_LOG = '[info] Added the attention_request_done table (Spec 2269)';
/** v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296) and v36 (Spec 2410) run after it, adding tables of their own. */
const NEXT_LOGS = ['[info] Added the attention_request_tracked table (Spec 2299)', '[info] Added the Attention log tables (Spec 2303)', '[info] Added the Attention changes and notifications tables (Spec 2296)', '[info] Added the conversation_record table (Spec 2410)', '[info] Added the Attention follow-up tables (Spec 2462)', '[info] Gave the account\'s coordinator the Machine Manager beside every architect: 0 grant(s) (Issue #2105)', '[info] Added the attention_item_ice table (Spec 2496)'];
const NEXT_TABLES = ['attention_request_tracked', 'attention_item', 'attention_item_ruling', 'attention_item_text', 'attention_removed_workspace', 'attention_changes', 'attention_seen', 'notification_shows', 'notification_targets', 'notifications', 'conversation_record', 'attention_followup', 'attention_followup_post', 'attention_item_ice'];

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database one step before this one, with a request's thread row the step must leave alone. */
function buildV31(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(`CREATE TABLE known_workspaces (workspace_path TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  db.prepare(`INSERT INTO known_workspaces (workspace_path, name) VALUES ('/w/one', 'one')`).run();
}

const tableNames = (): string[] =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);

const markers = (): number[] =>
  (db.prepare('SELECT version FROM _migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);

/** The table and its implicit index as SQLite holds them, however the text was spaced. */
const definition = (target: Database.Database) =>
  (target.prepare(`SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'attention_request_done' ORDER BY name`).all() as Array<{ type: string; name: string; sql: string | null }>)
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ') ?? null }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2269-v32-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2269 — migration v32 (attention_request_done)', () => {
  it('is not the newest step: v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP + NEXT_LOGS.length);
  });

  it('walks a v31 database to v32: it adds the table empty and touches no other', () => {
    buildV31();
    const before = tableNames();
    migrate();

    expect(logs).toEqual([STEP_LOG, ...NEXT_LOGS]);
    expect(markers()).toEqual(Array.from({ length: STEP + NEXT_LOGS.length }, (_, i) => i + 1));
    expect(tableNames()).toEqual([...before, 'attention_request_done', ...NEXT_TABLES].sort());
    expect(db.prepare('SELECT * FROM attention_request_done').all()).toEqual([]);
    expect(db.prepare('SELECT workspace_path, name FROM known_workspaces').all()).toEqual([{ workspace_path: '/w/one', name: 'one' }]);
  });

  it('leaves the table exactly as a fresh install has it', () => {
    buildV31();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(definition(db)).toEqual(definition(fresh));
      expect(definition(fresh).map((d) => d.name)).toEqual(['attention_request_done', 'sqlite_autoindex_attention_request_done_1']);
    } finally {
      fresh.close();
    }
  });

  it('running it twice changes nothing: no second log, the rows kept', () => {
    buildV31();
    migrate();
    db.prepare(`INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES ('/w/one', 'request.0a1b2c3d', 5)`).run();
    logs = [];
    migrate();

    expect(logs).toEqual([]);
    expect(db.prepare('SELECT workspace_path, item_id, at FROM attention_request_done').all()).toEqual([
      { workspace_path: '/w/one', item_id: 'request.0a1b2c3d', at: 5 },
    ]);
  });

  it('keeps one row per request in a workspace', () => {
    buildV31();
    migrate();
    const insert = db.prepare(`INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES (?, 'request.0a1b2c3d', 1)`);
    insert.run('/w/one');
    expect(() => insert.run('/w/one')).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() => insert.run('/w/two')).not.toThrow();
  });
});
