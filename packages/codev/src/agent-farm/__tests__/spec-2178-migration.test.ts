/**
 * Spec 2178, the launch record migration: nullable `profile`, `harness` and `command` on
 * `architect`. Driven through the real production runner against a database one step before it,
 * and compared with a fresh install's table. Every number here is read from
 * `AGENT_LAUNCH_SCHEMA_VERSION`, so moving the step to another number (whichever of two branches
 * merges second renumbers) needs no edit here.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { AGENT_LAUNCH_SCHEMA_VERSION, GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const STEP = AGENT_LAUNCH_SCHEMA_VERSION;
const LAUNCH_COLUMNS = ['profile', 'harness', 'command'];

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** `architect` as v26 left it (imported_from last), the shape every database before the step has. */
const PRE_STEP_ARCHITECT = `
CREATE TABLE architect (
  workspace_path TEXT NOT NULL,
  id TEXT NOT NULL,
  pid INTEGER NOT NULL,
  port INTEGER NOT NULL,
  cmd TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  terminal_id TEXT,
  session_id TEXT,
  imported_from TEXT,
  PRIMARY KEY (workspace_path, id)
);
CREATE INDEX idx_architect_workspace ON architect(workspace_path);
`;

function seedMarkers(through: number): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v <= through; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
}

/** A database one step before the launch record, with two architects started before records. */
function buildBeforeStep(): void {
  seedMarkers(STEP - 1);
  db.exec(PRE_STEP_ARCHITECT);
  const insert = db.prepare(`INSERT INTO architect (workspace_path, id, pid, port, cmd, session_id, imported_from) VALUES (?, ?, 0, 0, ?, ?, ?)`);
  insert.run('/w/one', 'main', 'claude', 'sess-1', null);
  insert.run('/w/one', 'ops', 'codex --full-auto', null, '{"x":1}');
}

const tableInfo = (target: Database.Database, table: string) =>
  target.prepare(`SELECT cid, name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table);

const indexes = (target: Database.Database, table: string) =>
  (target.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`).all(table) as Array<{ name: string; sql: string }>)
    .map((i) => ({ name: i.name, sql: i.sql.replace(/\s+/g, ' ').replace('IF NOT EXISTS ', '') }));

const columnNames = (target: Database.Database, table: string) =>
  (target.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map((c) => c.name);

const markerCount = (version: number) =>
  (db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = ?').get(version) as { n: number }).n;

const stepLog = (m: string) => m.includes('Spec 2178');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2178-migration-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2178 — migration: the architect launch record', () => {
  it('is the version R11 checks against, which no database short of it reaches', () => {
    expect(STEP).toBeGreaterThanOrEqual(29);
    expect(GLOBAL_CURRENT_VERSION).toBeGreaterThanOrEqual(STEP);
  });

  it('every step records its own number, once, with no gap: two branches taking one number cannot merge unnoticed', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'db', 'migrations.ts'), 'utf8');
    const recorded = [...source.matchAll(/INSERT INTO _migrations \(version\) VALUES \((\d+)\)/g)].map((m) => Number(m[1]));
    const shared = recorded.filter((n, i) => recorded.indexOf(n) !== i);
    expect(shared, `steps sharing a number: ${shared.join(', ')}`).toEqual([]);
    expect(recorded).toContain(STEP);
    expect([...recorded].sort((x, y) => x - y)).toEqual(Array.from({ length: GLOBAL_CURRENT_VERSION - 1 }, (_, i) => i + 2));
  });

  it('adds the three columns NULL to every row, with exactly one new marker, keeping each row', () => {
    buildBeforeStep();
    migrate();

    expect(markerCount(STEP)).toBe(1);
    expect(logs.filter(stepLog)).toEqual(['[info] Added the launch record columns to architect (Spec 2178)']);
    expect(columnNames(db, 'architect').slice(-3)).toEqual(LAUNCH_COLUMNS);
    expect(db.prepare('SELECT id, cmd, session_id, imported_from, profile, harness, command FROM architect ORDER BY id').all()).toEqual([
      { id: 'main', cmd: 'claude', session_id: 'sess-1', imported_from: null, profile: null, harness: null, command: null },
      { id: 'ops', cmd: 'codex --full-auto', session_id: null, imported_from: '{"x":1}', profile: null, harness: null, command: null },
    ]);
  });

  it('leaves architect exactly as a fresh install has it', () => {
    buildBeforeStep();
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(tableInfo(db, 'architect')).toEqual(tableInfo(fresh, 'architect'));
      expect(indexes(db, 'architect')).toEqual(indexes(fresh, 'architect'));
      expect(columnNames(fresh, 'architect').slice(-4)).toEqual(['imported_from', ...LAUNCH_COLUMNS]);
    } finally {
      fresh.close();
    }
  });

  it('running it twice changes nothing: no second marker, no log, the records kept', () => {
    buildBeforeStep();
    migrate();
    db.prepare(`UPDATE architect SET profile = 'codex', harness = 'codex', command = '["codex"]' WHERE id = 'ops'`).run();
    logs = [];

    migrate();

    expect(logs.filter(stepLog)).toEqual([]);
    expect(markerCount(STEP)).toBe(1);
    expect(db.prepare(`SELECT profile, harness, command FROM architect WHERE id = 'ops'`).get())
      .toEqual({ profile: 'codex', harness: 'codex', command: '["codex"]' });
  });

  it('finds columns a database already has (the step moved to a later number) and only records the marker', () => {
    seedMarkers(STEP - 1);
    db.exec(PRE_STEP_ARCHITECT);
    db.exec(`ALTER TABLE architect ADD COLUMN profile TEXT`);
    db.exec(`ALTER TABLE architect ADD COLUMN harness TEXT`);

    migrate();

    expect(markerCount(STEP)).toBe(1);
    expect(columnNames(db, 'architect').filter((c) => LAUNCH_COLUMNS.includes(c))).toEqual(LAUNCH_COLUMNS);
  });

  it('on a partial database with no architect table, records the marker and makes no table', () => {
    seedMarkers(STEP - 1);
    migrate();

    expect(markerCount(STEP)).toBe(1);
    expect(columnNames(db, 'architect')).toEqual([]);
  });

  it('a failure part-way leaves neither a column nor the marker', () => {
    seedMarkers(STEP - 1);
    // A view by the name: it has columns, so the step tries to extend it, and SQLite refuses.
    db.exec(`CREATE VIEW architect AS SELECT 1 AS workspace_path`);

    expect(() => migrate()).toThrow(/view/i);

    expect(markerCount(STEP)).toBe(0);
    expect(columnNames(db, 'architect')).toEqual(['workspace_path']);
  });
});
