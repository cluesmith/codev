/**
 * What Tower last compared of each workspace's Attention list, and the changes it found (Spec 2296): every
 * read and write of the `attention_seen` and `attention_changes` tables, but for removing a workspace's
 * rows with its others (`servers/workspace-removal.ts`) and respelling its path
 * (`canonicalize-workspace-paths.ts`).
 *
 * Each function takes the database explicitly, as `db/mailbox.ts` does, and `workspacePath` is a key the
 * caller has already canonicalized.
 */

import type Database from 'better-sqlite3';
import type { Comparison, SeenEntry } from '../servers/attention/compare.js';

/** How long a change is kept once told. An untold one goes only with its workspace. */
export const TOLD_CHANGE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** What was last compared of a workspace; empty when it never was. */
export function readSeen(db: Database.Database, workspacePath: string): SeenEntry[] {
  return db
    .prepare('SELECT kind, item_id, title, state FROM attention_seen WHERE workspace_path = ? ORDER BY rowid')
    .all(workspacePath) as SeenEntry[];
}

/** Record a comparison: its changes, and what the next one compares with, all or none. */
export function recordComparison(db: Database.Database, workspacePath: string, comparison: Comparison, now: number): void {
  const { changes, put, remove } = comparison;
  if (changes.length === 0 && put.length === 0 && remove.length === 0) return;
  const addChange = db.prepare(
    'INSERT INTO attention_changes (at, workspace_path, kind, item_id, item_kind, what, detail, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const putSeen = db.prepare(
    `INSERT INTO attention_seen (workspace_path, kind, item_id, title, state) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (workspace_path, kind, item_id) DO UPDATE SET title = excluded.title, state = excluded.state`,
  );
  const removeSeen = db.prepare('DELETE FROM attention_seen WHERE workspace_path = ? AND kind = ? AND item_id = ?');
  db.transaction(() => {
    for (const c of changes) addChange.run(now, workspacePath, c.kind, c.itemId, c.itemKind, c.what, c.detail, c.title);
    for (const row of remove) removeSeen.run(workspacePath, row.kind, row.item_id);
    for (const row of put) putSeen.run(workspacePath, row.kind, row.item_id, row.title, row.state);
  }).immediate();
}

/** Delete the changes told {@link TOLD_CHANGE_RETENTION_MS} ago or earlier. Returns how many. */
export function pruneToldChanges(db: Database.Database, now: number): number {
  return db.prepare('DELETE FROM attention_changes WHERE told_at <= ?').run(now - TOLD_CHANGE_RETENTION_MS).changes;
}
