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
import type { DbAttentionChange } from './types.js';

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

/** Every change not yet told, as Tower found them, with the `state` last compared of its item; null once it is gone. */
export function readUntold(db: Database.Database): Array<DbAttentionChange & { state: string | null }> {
  return db
    .prepare(
      `SELECT c.*, s.state FROM attention_changes c
         LEFT JOIN attention_seen s ON s.workspace_path = c.workspace_path AND s.kind = c.kind AND s.item_id = c.item_id
        WHERE c.told_at IS NULL ORDER BY c.id`,
    )
    .all() as Array<DbAttentionChange & { state: string | null }>;
}

/** When the first change not yet told was found, of those recorded after the change `afterId`; null with none. */
export function firstUntoldAt(db: Database.Database, afterId: number): number | null {
  const { at } = db
    .prepare('SELECT MIN(at) AS at FROM attention_changes WHERE told_at IS NULL AND id > ?')
    .get(afterId) as { at: number | null };
  return at;
}

/** The inbox messages that name changes not yet told. */
export function untoldMessageIds(db: Database.Database): string[] {
  const rows = db
    .prepare('SELECT DISTINCT message_id FROM attention_changes WHERE told_at IS NULL AND message_id IS NOT NULL')
    .all() as Array<{ message_id: string }>;
  return rows.map((row) => row.message_id);
}

/** The changes `messageId` names are told. One already told keeps its time. */
export function markTold(db: Database.Database, messageId: string, now: number): void {
  db.prepare('UPDATE attention_changes SET told_at = ? WHERE told_at IS NULL AND message_id = ?').run(now, messageId);
}

/** No message names the changes not yet told: the one that did was withdrawn. */
export function forgetMessages(db: Database.Database): void {
  db.prepare('UPDATE attention_changes SET message_id = NULL WHERE told_at IS NULL AND message_id IS NOT NULL').run();
}

/** Of the changes not yet told, `messageId` now names `changeIds` and no other: it replaced the message before it. */
export function nameInMessage(db: Database.Database, changeIds: readonly number[], messageId: string): void {
  forgetMessages(db);
  const name = db.prepare('UPDATE attention_changes SET message_id = ? WHERE id = ? AND told_at IS NULL');
  for (const id of changeIds) name.run(messageId, id);
}

/** Delete the changes told {@link TOLD_CHANGE_RETENTION_MS} ago or earlier. Returns how many. */
export function pruneToldChanges(db: Database.Database, now: number): number {
  return db.prepare('DELETE FROM attention_changes WHERE told_at <= ?').run(now - TOLD_CHANGE_RETENTION_MS).changes;
}
