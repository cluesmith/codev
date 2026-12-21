/**
 * Issue #2126, migration v25: the Site Manager is the Machine Manager. Driven through the real
 * production runner, from a database exactly as a fresh 4.0.0 install and a fresh 3.3.8 install
 * create it (each release's own schema, vendored in fixtures/global-db/).
 *
 * - 4.0.0: its Site Manager's terminal row (type `site-manager`) becomes type `machine-manager`, every
 *   other column as it was, so Tower reconnects the same live session; its identity row moves from
 *   `site_manager` to `machine_manager`, which is all that is left.
 * - 3.3.8: the chain from v20 converges on the same shape, with no `site_manager` ever made.
 * Either way the rebuilt tables are exactly a fresh install's, and a second run changes nothing.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';
import { createReleaseDb, tablesOf } from './helpers/release-global-db.js';

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/**
 * The table's stored definition from its opening parenthesis on, without SQL comments: a 4.0.0
 * `mailbox`, which v25 has no reason to rebuild, keeps the words of its column comments.
 */
const definition = (target: Database.Database, table: string): string => {
  const row = target.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) as { sql: string };
  return row.sql.slice(row.sql.indexOf('(')).replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
};
const tableInfo = (target: Database.Database, table: string) =>
  target.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table);
const indexes = (target: Database.Database, table: string) =>
  (target.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`).all(table) as Array<{ name: string; sql: string }>)
    .map((i) => ({ name: i.name, sql: i.sql.replace(/\s+/g, ' ').replace('IF NOT EXISTS ', '') }));

/** The tables v22 and v25 rebuild or create, each exactly as a fresh install of this version has it. */
function expectFreshShape(): void {
  const fresh = new Database(':memory:');
  try {
    fresh.exec(GLOBAL_SCHEMA);
    for (const table of ['terminal_sessions', 'mailbox', 'machine_manager']) {
      expect({ table, info: tableInfo(db, table) }).toEqual({ table, info: tableInfo(fresh, table) });
      expect({ table, definition: definition(db, table) }).toEqual({ table, definition: definition(fresh, table) });
      expect({ table, indexes: indexes(db, table) }).toEqual({ table, indexes: indexes(fresh, table) });
    }
  } finally {
    fresh.close();
  }
}

const markers = (): number[] => (db.prepare('SELECT version FROM _migrations ORDER BY version').all() as Array<{ version: number }>).map((m) => m.version);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'issue-2126-v25-'));
  logs = [];
});

afterEach(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Issue #2126 — migration v25', () => {
  it('is not the newest step: v26 (Spec 2104), v27 (Spec 2125), v28 (Spec 2136), v29 (Spec 2178), v30 (Spec 2209), v31 (Spec 2225), v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(39);
  });

  describe('from a 4.0.0 database with its Site Manager running', () => {
    function seed(): void {
      const session = db.prepare(`INSERT INTO terminal_sessions
        (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd, command,
         shellper_session_id, shellper_secret, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      session.run('t-sm', null, 'site-manager', null, 41, '/run/sm.sock', 42, 4000, 'Site Manager', '/af/site-manager', 'claude', 's-sm', null, '2026-12-01 00:00:00');
      session.run('t-arch', '/w/one', 'architect', 'main', 11, '/run/a.sock', 12, 1000, 'Architect', '/w/one', 'claude', 's-a', null, '2026-12-01 00:00:01');
      session.run('t-build', '/w/one', 'builder', 'spir-7', 21, '/run/b.sock', 22, 2000, 'spir-7', '/w/one/.builders/spir-7', 'codex', 's-b', 'secret', '2026-12-01 00:00:02');
      session.run('t-shell', '/w/two', 'shell', 'shell-1', 31, null, null, null, null, null, null, null, null, '2026-12-01 00:00:03');
      db.prepare(`INSERT INTO site_manager (id, session_id, harness, updated_at) VALUES (1, 'conv-1', 'claude', '2026-12-01 00:00:00')`).run();
      db.prepare(`INSERT INTO mailbox (id, workspace_path, to_agent, body, formatted_message, created_at, updated_at)
        VALUES ('m-sm', NULL, 'manager', 'hi', '[from main] hi', 1, 1)`).run();
    }

    beforeEach(() => {
      db = createReleaseDb(join(dir, 'global.db'), '4.0.0');
      seed();
    });

    it('rewrites the Site Manager row to the Machine Manager, every other column and row as it was', () => {
      const before = db.prepare('SELECT * FROM terminal_sessions ORDER BY id').all() as Array<Record<string, unknown>>;
      migrate();
      const after = db.prepare('SELECT * FROM terminal_sessions ORDER BY id').all() as Array<Record<string, unknown>>;
      expect(after).toEqual(before.map((row) => (row.id === 't-sm' ? { ...row, type: 'machine-manager' } : row)));
      expect(markers()).toContain(25);
      expect(logs.some((m) => m.includes('Issue #2126'))).toBe(true);
    });

    it('moves the identity row to machine_manager and drops site_manager', () => {
      migrate();
      expect(db.prepare('SELECT * FROM machine_manager').all()).toEqual([
        { id: 1, session_id: 'conv-1', harness: 'claude', updated_at: '2026-12-01 00:00:00' },
      ]);
      expect(tablesOf(db)).not.toContain('site_manager');
      expect(db.prepare('SELECT id, workspace_path, to_agent FROM mailbox').all()).toEqual([{ id: 'm-sm', workspace_path: null, to_agent: 'manager' }]);
    });

    it("leaves the tables exactly as a fresh install has them, and refuses the old kind from then on", () => {
      migrate();
      expectFreshShape();
      const insert = db.prepare('INSERT INTO terminal_sessions (id, workspace_path, type) VALUES (?, ?, ?)');
      expect(() => insert.run('old', null, 'site-manager')).toThrow(/CHECK constraint failed/);
      expect(() => insert.run('new-in-ws', '/w/one', 'machine-manager')).toThrow(/CHECK constraint failed/);
    });

    it('a second run changes nothing', () => {
      migrate();
      const sessions = db.prepare('SELECT * FROM terminal_sessions ORDER BY id').all();
      const identity = db.prepare('SELECT * FROM machine_manager').all();
      logs = [];
      migrate();
      expect(db.prepare('SELECT * FROM terminal_sessions ORDER BY id').all()).toEqual(sessions);
      expect(db.prepare('SELECT * FROM machine_manager').all()).toEqual(identity);
      expect(logs).toEqual([]);
    });
  });

  describe('from a 3.3.8 database', () => {
    beforeEach(() => {
      db = createReleaseDb(join(dir, 'global.db'), '3.3.8');
      db.prepare(`INSERT INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd)
        VALUES ('t-arch', '/w/one', 'architect', 'main', 11, '/run/a.sock', 12, 1000, 'Architect', '/w/one')`).run();
    });

    it('walks v20 to the newest step (v28: v26 Spec 2104, v27 Spec 2125, then v28 Spec 2136) to the same shape, carrying its sessions, with no site_manager ever made', () => {
      expect(markers().at(-1)).toBe(19);
      const before = db.prepare('SELECT id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd FROM terminal_sessions').all();
      migrate();
      expect(markers()).toEqual(Array.from({ length: GLOBAL_CURRENT_VERSION }, (_, i) => i + 1));
      expect(db.prepare('SELECT id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd FROM terminal_sessions').all()).toEqual(before);
      expectFreshShape();
      expect(tablesOf(db)).not.toContain('site_manager');
      expect(db.prepare('SELECT COUNT(*) AS n FROM machine_manager').get()).toEqual({ n: 0 });
    });
  });
});
