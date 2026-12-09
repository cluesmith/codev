/**
 * Issue #2126: global.db as an earlier release left it, for the upgrade tests. Each release's
 * fresh-install schema is vendored verbatim under `fixtures/global-db/` (its GLOBAL_SCHEMA at the
 * release tag), with the migration markers that release stamps.
 *
 * - 3.3.8: no Machine Manager at all; markers 1..19, so an upgrade walks v20 to the newest step.
 * - 4.0.0: the Site Manager, as terminal type `site-manager` and the `site_manager` table;
 *   markers 1..24, so an upgrade walks v25 (Issue #2126) and on.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'global-db');

export type Release = '3.3.8' | '4.0.0';

const MARKERS: Record<Release, number> = { '3.3.8': 19, '4.0.0': 24 };

/** The release's fresh-install schema, as its `ensureGlobalDatabase` runs it. */
export function releaseSchema(release: Release): string {
  return fs.readFileSync(path.join(FIXTURES, `v${release}.sql`), 'utf-8');
}

/** A database at `file` as a fresh `release` install creates it: its schema and its markers. */
export function createReleaseDb(file: string, release: Release): Database.Database {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(releaseSchema(release));
  const stamp = db.prepare('INSERT OR IGNORE INTO _migrations (version) VALUES (?)');
  for (let version = 1; version <= MARKERS[release]; version++) stamp.run(version);
  return db;
}

/** A row of the current database, adjusted for the older release; null leaves it out. */
export type RowMap = (table: string, row: Record<string, unknown>) => Record<string, unknown> | null;

/**
 * Rewrite the global.db at `file`, whose Tower is stopped, as `release` would hold the same state:
 * a fresh database of that release, holding every row of the current one that its tables have
 * columns for. `tables` names the current table each older one reads from, where they differ
 * (4.0.0's `site_manager` is `machine_manager` now); `map` adjusts or drops each row.
 */
export function rewriteAsRelease(
  file: string,
  release: Release,
  options: { tables?: Record<string, string>; map?: RowMap } = {},
): void {
  const current = new Database(file, { fileMustExist: true });
  const rebuilt = `${file}.${release}`;
  fs.rmSync(rebuilt, { force: true });
  const older = createReleaseDb(rebuilt, release);
  try {
    const columnsOf = (db: Database.Database, table: string): string[] =>
      (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map((c) => c.name);
    const tables = (older.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_migrations'").all() as Array<{ name: string }>)
      .map((t) => t.name);
    older.transaction(() => {
      for (const table of tables) {
        const source = options.tables?.[table] ?? table;
        const sourceColumns = columnsOf(current, source);
        if (sourceColumns.length === 0) continue;
        const columns = columnsOf(older, table).filter((name) => sourceColumns.includes(name));
        const insert = older.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
        for (const row of current.prepare(`SELECT ${columns.join(', ')} FROM ${source}`).all() as Array<Record<string, unknown>>) {
          const mapped = options.map ? options.map(table, row) : row;
          if (mapped !== null) insert.run(...columns.map((name) => mapped[name]));
        }
      }
    })();
  } finally {
    older.close();
    current.close();
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true });
  fs.renameSync(rebuilt, file);
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(`${rebuilt}${suffix}`)) fs.renameSync(`${rebuilt}${suffix}`, `${file}${suffix}`);
  }
}

/** The tables of the database at `file`. */
export function tablesOf(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((t) => t.name);
}
