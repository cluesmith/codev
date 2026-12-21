/**
 * Spec 2136, migration v28: the owner's settings (`owner_settings`). Driven through the real
 * production runner, against a database at v27 (Spec 2125's step, the newest before it) and one at
 * v26 (which gets v27, then v28), each of which v29 (Spec 2178), v30 (Spec 2209) and v31 (Spec 2225) then follow, and compared with a
 * fresh install's table. The full chain from v20
 * on real tables is `peer-storage-migration.test.ts`'s, which asserts both steps' lines in order.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';

const V27_LOG = "[info] Added the account's coordinator and remote reads to Tower-to-Tower messaging storage (Spec 2125)";
const V28_LOG = '[info] Added the owner_settings table (Spec 2136)';
const V29_LOG = '[info] Added the launch record columns to architect (Spec 2178)';
const V30_LOG = '[info] Added the attention_thread table (Spec 2209)';
const V31_LOG = '[info] terminal_sessions may hold a shell on the machine (Spec 2225)';
const V32_LOG = '[info] Added the attention_request_done table (Spec 2269)';
const V33_LOG = '[info] Added the attention_request_tracked table (Spec 2299)';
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

/** A database whose markers run 1..`through`, with a table the steps must leave alone. */
function buildAt(through: number): void {
  db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v <= through; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.exec(`CREATE TABLE known_workspaces (workspace_path TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  db.prepare(`INSERT INTO known_workspaces (workspace_path, name) VALUES ('/w/one', 'one')`).run();
}

const markers = (): number[] =>
  (db.prepare('SELECT version FROM _migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);

const tableNames = (): string[] =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);

const tableInfo = (target: Database.Database, table: string) =>
  target.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`).all(table);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2136-v28-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2136 — migration v28 (owner_settings)', () => {
  it('is not the newest step: v29 (Spec 2178), v30 (Spec 2209), v31 (Spec 2225), v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410) and v37 (Spec 2462) and v38 (Issue #2105) follow it', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(39);
  });

  it('walks a v27 database through v28: it adds the table empty, and no step touches what was there', () => {
    buildAt(27);
    const before = tableNames();
    migrate();

    expect(logs).toEqual([V28_LOG, V29_LOG, V30_LOG, V31_LOG, V32_LOG, V33_LOG, V34_LOG, V35_LOG, V36_LOG, V37_LOG, V38_LOG, V39_LOG]);
    expect(markers()).toEqual(Array.from({ length: 39 }, (_, i) => i + 1));
    expect(tableNames()).toEqual([...before, 'owner_settings', 'attention_thread', 'attention_request_done', 'attention_request_tracked', ...V34_TABLES, ...V35_TABLES, 'conversation_record', 'attention_followup', 'attention_followup_post', 'attention_item_ice'].sort());
    expect(db.prepare('SELECT workspace_path, name FROM known_workspaces').all()).toEqual([{ workspace_path: '/w/one', name: 'one' }]);
    expect(db.prepare('SELECT * FROM owner_settings').all()).toEqual([]);
    const insert = db.prepare('INSERT INTO owner_settings (key, value, updated_at) VALUES (?, ?, ?)');
    expect(() => insert.run('conversation-view', 'on', 1)).not.toThrow();
    expect(() => insert.run('conversation-view', 'off', 2)).toThrow(/UNIQUE/);
    expect(() => insert.run('other', null, 1)).toThrow(/NOT NULL/);
    expect(() => insert.run('other', 'x', null)).toThrow(/NOT NULL/);
  });

  it('walks a v26 database through the steps in order: v27 (Spec 2125), v28, v29 (Spec 2178), v30 (Spec 2209), v31 (Spec 2225), v32 (Spec 2269), v33 (Spec 2299), v34 (Spec 2303), v35 (Spec 2296), v36 (Spec 2410), then v37 (Issue #2105)', () => {
    buildAt(26);
    migrate();

    expect(logs).toEqual([V27_LOG, V28_LOG, V29_LOG, V30_LOG, V31_LOG, V32_LOG, V33_LOG, V34_LOG, V35_LOG, V36_LOG, V37_LOG, V38_LOG, V39_LOG]);
    expect(markers()).toEqual(Array.from({ length: 39 }, (_, i) => i + 1));
    expect(tableNames()).toContain('peer_coordinator_changes');
    expect(tableNames()).toContain('owner_settings');
    expect(db.prepare('SELECT * FROM owner_settings').all()).toEqual([]);
  });

  it('leaves the table exactly as a fresh install has it', () => {
    buildAt(27);
    migrate();

    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(tableInfo(db, 'owner_settings')).toEqual(tableInfo(fresh, 'owner_settings'));
      expect(tableInfo(fresh, 'owner_settings').map((c) => (c as { name: string }).name)).toEqual(['key', 'value', 'updated_at']);
    } finally {
      fresh.close();
    }
  });

  it('is idempotent and keeps the rows', () => {
    buildAt(27);
    migrate();
    db.prepare('INSERT INTO owner_settings (key, value, updated_at) VALUES (?, ?, ?)').run('conversation-view', 'on', 7);
    logs = [];

    migrate();

    expect(logs).toEqual([]);
    expect(db.prepare('SELECT key, value, updated_at FROM owner_settings').all())
      .toEqual([{ key: 'conversation-view', value: 'on', updated_at: 7 }]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = 28').get() as { n: number }).n).toBe(1);
  });
});
