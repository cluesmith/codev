/**
 * Spec 2209, migration v30: the questions and answers on Attention items (`attention_thread`).
 * Driven through the real production runner against a database at v29 (Spec 2178's step, the newest
 * before it), and compared with a fresh install's table. The full chain from v20 on real tables is
 * `peer-storage-migration.test.ts`'s.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const V30_LOG = '[info] Added the attention_thread table (Spec 2209)';
/** v31 (Spec 2225) runs after it; on this database, which has no `terminal_sessions`, it only logs and marks. */
const V31_LOG = '[info] terminal_sessions may hold a shell on the machine (Spec 2225)';
/** v32 (Spec 2269) runs after that, adding the table of ended requests. */
const V32_LOG = '[info] Added the attention_request_done table (Spec 2269)';
/** And v33 (Spec 2299), adding the table of tracked requests. */
const V33_LOG = '[info] Added the attention_request_tracked table (Spec 2299)';
/** v34 (Spec 2303) runs last, adding the kept log's tables. */
const V34_LOG = '[info] Added the Attention log tables (Spec 2303)';
const V34_TABLES = ['attention_item', 'attention_item_ruling', 'attention_item_text', 'attention_removed_workspace'];
/** And v35 (Spec 2296), adding five tables of its own. */
const V35_LOG = '[info] Added the Attention changes and notifications tables (Spec 2296)';
const V35_TABLES = ['attention_changes', 'attention_seen', 'notification_shows', 'notification_targets', 'notifications'];
/** And v36 (Spec 2410), adding one table of its own. */
const V36_LOG = '[info] Added the conversation_record table (Spec 2410)';
const V38_LOG = '[info] Gave the account\'s coordinator the Machine Manager beside every architect: 0 grant(s) (Issue #2105)';
const V39_LOG = '[info] Added the attention_item_ice table (Spec 2496)';
const V37_LOG = '[info] Added the Attention follow-up tables (Spec 2462)';

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database at v29, with a table the step must leave alone. */
function buildV29(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v <= 29; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(`CREATE TABLE known_workspaces (workspace_path TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  db.prepare(`INSERT INTO known_workspaces (workspace_path, name) VALUES ('/w/one', 'one')`).run();
}

const tableNames = (): string[] =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);

/** The table and its indexes as SQLite holds them, however the text was spaced. */
const definition = (target: Database.Database) =>
  (target.prepare(`SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'attention_thread' ORDER BY name`).all() as Array<{ type: string; name: string; sql: string | null }>)
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ') ?? null }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2209-v30-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2209 — migration v30 (attention_thread)', () => {
  it('is not the newest step: v31 (Spec 2225), v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(39);
  });

  it('walks a v29 database to v30: it adds the table empty and touches no other', () => {
    buildV29();
    const before = tableNames();
    migrate();

    expect(logs).toEqual([V30_LOG, V31_LOG, V32_LOG, V33_LOG, V34_LOG, V35_LOG, V36_LOG, V37_LOG, V38_LOG, V39_LOG]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = 30').get()).toEqual({ n: 1 });
    expect(tableNames()).toEqual([...before, 'attention_request_done', 'attention_request_tracked', 'attention_thread', ...V34_TABLES, ...V35_TABLES, 'conversation_record', 'attention_followup', 'attention_followup_post', 'attention_item_ice'].sort());
    expect(db.prepare('SELECT * FROM attention_thread').all()).toEqual([]);
    expect(db.prepare('SELECT workspace_path, name FROM known_workspaces').all()).toEqual([{ workspace_path: '/w/one', name: 'one' }]);
  });

  it('leaves the table and its indexes exactly as a fresh install has them', () => {
    buildV29();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(definition(db)).toEqual(definition(fresh));
      expect(definition(fresh).map((d) => d.name)).toEqual([
        'attention_thread', 'idx_attention_thread_entry', 'idx_attention_thread_question', 'idx_attention_thread_request',
      ]);
    } finally {
      fresh.close();
    }
  });

  it('running it twice changes nothing: no second log, the entries kept', () => {
    buildV29();
    migrate();
    db.prepare(`INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at, request_id, message_id)
                VALUES ('/w/one', 'main-1', 1, 'question', 'main', 'Why?', 1, 'press-1', 'message-1')`).run();
    logs = [];
    migrate();

    expect(logs).toEqual([]);
    expect(db.prepare('SELECT item_id, text FROM attention_thread').all()).toEqual([{ item_id: 'main-1', text: 'Why?' }]);
  });

  it('refuses rows that are neither a question with its press and message nor an answer without them', () => {
    buildV29();
    migrate();
    const insert = db.prepare(`INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at, request_id, message_id)
                               VALUES ('/w/one', 'main-1', 1, ?, 'main', 'text', 1, ?, ?)`);
    expect(() => insert.run('remark', null, null)).toThrow(/CHECK/);
    expect(() => insert.run('question', null, 'm')).toThrow(/CHECK/);
    expect(() => insert.run('question', 'p', null)).toThrow(/CHECK/);
    expect(() => insert.run('answer', 'p', null)).toThrow(/CHECK/);
    expect(() => insert.run('answer', null, null)).not.toThrow();
  });
});
