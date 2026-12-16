/**
 * Spec 2388, migration v36: which way a person's answer about the account's coordinator came
 * (`peer_settings.coordinator_answer_via`), and the history of those answers
 * (`peer_coordinator_answers`). Driven through the real production runner against a database at v35
 * (Spec 2296's step, the newest before it) holding an answer and a change of coordinator, and compared
 * with a fresh install. The full chain from v20 on real tables is `peer-storage-migration.test.ts`'s.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA, PEER_COORDINATOR_CHANGES_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';
import * as store from '../peer/store.js';

const STEP = 36;
const STEP_LOG = "[info] Added the coordinator answers' record (Spec 2388)";
const TABLE = 'peer_coordinator_answers';
const REG = 'https://cloud.example 01JDEVVM0000000000000000AA';
const T0 = Date.UTC(2026, 11, 8, 9, 0, 0, 0);

/** `peer_settings` as v35 left it: every column up to the read cursor key, none after. */
const V35_PEER_SETTINGS = `
CREATE TABLE peer_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  remote_messaging INTEGER NOT NULL DEFAULT 0,
  remote_messaging_changed_at INTEGER,
  listing_refreshed_at INTEGER,
  listing_relay_protocols TEXT,
  listing_limits TEXT,
  listing_scope TEXT,
  listing_self_roles TEXT,
  coordinator_tower_id TEXT,
  coordinator_slug TEXT,
  coordinator_observed_at INTEGER,
  coordinator_scope TEXT,
  coordinator_answer TEXT,
  coordinator_answered_at INTEGER,
  coordinator_answer_scope TEXT,
  read_cursor_key BLOB
)`;

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database one step before this one, with a person's yes and a change of coordinator the step must leave alone. */
function buildV35(): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(V35_PEER_SETTINGS);
  db.prepare(
    `INSERT INTO peer_settings (id, remote_messaging, coordinator_answer, coordinator_answered_at, coordinator_answer_scope)
     VALUES (1, 1, 'allow', ?, ?)`,
  ).run(T0, REG);
  db.exec(PEER_COORDINATOR_CHANGES_SCHEMA);
  db.prepare(`INSERT INTO peer_coordinator_changes (at, to_tower_id, to_slug, source) VALUES (?, '01JMBP000000000000000000AA', 'mbp', 'listing')`).run(T0 - 5);
}

const tableNames = (): string[] =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);

const markers = (): number[] =>
  (db.prepare('SELECT version FROM _migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);

const columns = (target: Database.Database, table: string) =>
  target.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table);

/** The history table and its index as SQLite holds them, however the text was spaced. */
const definitions = (target: Database.Database) =>
  (target.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name = ? ORDER BY name`).all(TABLE) as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>)
    .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ') ?? null }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2388-v36-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Spec 2388 — migration v36 (the coordinator answers' record)", () => {
  it('is the newest step', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP);
  });

  it('walks a v35 database to v36: the answer kept with its way not known, the changes kept, the history empty', () => {
    buildV35();
    const before = tableNames();
    const changes = db.prepare('SELECT * FROM peer_coordinator_changes').all();
    migrate();

    expect(logs).toEqual([STEP_LOG]);
    expect(markers()).toEqual(Array.from({ length: STEP }, (_, i) => i + 1));
    expect(tableNames()).toEqual([...before, TABLE].sort());
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'allow', answeredAt: T0, registration: REG, via: null });
    expect(store.readRemoteMessaging(db).state).toBe('on');
    expect(db.prepare('SELECT * FROM peer_coordinator_changes').all()).toEqual(changes);
    expect(store.listCoordinatorAnswers(db, { limit: 10 })).toEqual([]);
  });

  it('leaves peer_settings, the table and its index exactly as a fresh install has them', () => {
    buildV35();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(columns(db, 'peer_settings')).toEqual(columns(fresh, 'peer_settings'));
      expect((columns(fresh, 'peer_settings').at(-1) as { name: string }).name).toBe('coordinator_answer_via');
      expect(definitions(db)).toEqual(definitions(fresh));
      expect(definitions(fresh).map((d) => d.name)).toEqual(['idx_peer_coordinator_answers_at', TABLE]);
    } finally {
      fresh.close();
    }
  });

  it('running it twice changes nothing: no second log, one marker, the rows kept', () => {
    buildV35();
    migrate();
    store.writeCoordinatorAnswer(db, 'deny', REG, T0 + 1, 'cloud');
    logs = [];
    migrate();

    expect(logs).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = ?').get(STEP)).toEqual({ n: 1 });
    expect(store.readCoordinatorAnswer(db)).toMatchObject({ answer: 'deny', via: 'cloud' });
    expect(store.listCoordinatorAnswers(db, { limit: 10 }).map((a) => a.via)).toEqual(['cloud']);
  });

  it('is one transaction: a failure inside it leaves no column, no table and no marker', () => {
    buildV35();
    // A view where the new table belongs: CREATE TABLE IF NOT EXISTS skips it, and indexing it then
    // fails, after the column was added.
    db.exec(`CREATE VIEW ${TABLE} AS SELECT 1 AS at`);
    expect(() => migrate()).toThrow(/views may not be indexed/);
    expect(markers()).not.toContain(STEP);
    expect((columns(db, 'peer_settings') as Array<{ name: string }>).map((c) => c.name)).not.toContain('coordinator_answer_via');
    expect(db.prepare(`SELECT type FROM sqlite_master WHERE name = ?`).get(TABLE)).toEqual({ type: 'view' });
  });

  it('on a database with no peer_settings adds the table, records the marker, and adds no column anywhere', () => {
    db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
    migrate();

    expect(logs).toEqual([STEP_LOG]);
    expect(tableNames()).toEqual(['_migrations', TABLE]);
  });
});
