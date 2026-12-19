/**
 * Spec 2410, migration v36: `conversation_record`, a Codex agent's last reported session and record kept
 * across Tower restarts (R5.5). Driven through the real production runner against a database at v35 (Spec
 * 2296's step, the newest before it), and compared with a fresh install's table.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA, TERMINAL_SESSIONS_COLUMNS } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const STEP = 36;
const STEP_LOG = '[info] Added the conversation_record table (Spec 2410)';
const V38_LOG = '[info] Gave the account\'s coordinator the Machine Manager beside every architect: 0 grant(s) (Issue #2105)';
const V39_LOG = '[info] Added the attention_item_ice table (Spec 2496)';
const NEXT_LOG = '[info] Added the Attention follow-up tables (Spec 2462)';
const NEXT_TABLES = ['attention_followup', 'attention_followup_post', 'attention_item_ice'];
const TABLE = 'conversation_record';

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database one step before this one, with a terminal row the step must leave alone. */
function buildV35(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(`CREATE TABLE terminal_sessions (${TERMINAL_SESSIONS_COLUMNS})`);
  db.prepare(`INSERT INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_pid, shellper_start_time) VALUES ('t1', '/w/one', 'builder', 'b1', 10, 11, 1000)`).run();
}

const tableNames = (): string[] =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);

const markers = (): number[] =>
  (db.prepare('SELECT version FROM _migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);

/** The table and its indexes as SQLite holds them, however the text was spaced. */
const definitions = (target: Database.Database) =>
  (target.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name`).all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>)
    .filter((row) => row.tbl_name === TABLE)
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ') ?? null }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2410-v36-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2410 — migration v36 (conversation_record)', () => {
  it('precedes v37 (Spec 2462) and v38 (Issue #2105)', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP + 3);
  });

  it('walks a v35 database to v36: it adds the one table empty and touches no other', () => {
    buildV35();
    const before = tableNames();
    migrate();

    expect(logs).toEqual([STEP_LOG, NEXT_LOG, V38_LOG, V39_LOG]);
    expect(markers()).toEqual(Array.from({ length: STEP + 3 }, (_, i) => i + 1));
    expect(tableNames()).toEqual([...before, TABLE, ...NEXT_TABLES].sort());
    expect(db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT id, pid, shellper_pid, shellper_start_time FROM terminal_sessions').all())
      .toEqual([{ id: 't1', pid: 10, shellper_pid: 11, shellper_start_time: 1000 }]);
  });

  it('leaves the table exactly as a fresh install has it', () => {
    buildV35();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(definitions(db)).toEqual(definitions(fresh));
      expect(definitions(fresh).filter((d) => d.type === 'table').map((d) => d.name)).toEqual([TABLE]);
    } finally {
      fresh.close();
    }
  });

  it('holds only a session id, a record path and the process, one row per terminal', () => {
    buildV35();
    migrate();
    const columns = (db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string; notnull: number; pk: number }>)
      .map((c) => [c.name, c.notnull, c.pk]);
    expect(columns).toEqual([
      ['terminal_id', 0, 1],
      ['session_id', 1, 0],
      ['record_path', 1, 0],
      ['process_pid', 1, 0],
      ['process_start_time', 1, 0],
    ]);
    // No foreign key: Tower deletes and re-inserts a terminal's row under the same id at every restart.
    expect(db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all()).toEqual([]);
    const insert = db.prepare(`INSERT INTO ${TABLE} (terminal_id, session_id, record_path, process_pid, process_start_time) VALUES ('t1', ?, '/r', 11, 1000)`);
    insert.run('s1');
    expect(() => insert.run('s2')).toThrow(/UNIQUE|PRIMARY KEY/);
  });

  it('running it twice changes nothing: no second log, the rows kept', () => {
    buildV35();
    migrate();
    db.prepare(`INSERT INTO ${TABLE} (terminal_id, session_id, record_path, process_pid, process_start_time) VALUES ('t1', 's1', '/r', 11, 1000)`).run();
    logs = [];
    migrate();

    expect(logs).toEqual([]);
    expect(db.prepare(`SELECT terminal_id, session_id FROM ${TABLE}`).all()).toEqual([{ terminal_id: 't1', session_id: 's1' }]);
  });
});
