/**
 * The kept log of Attention items (Spec 2303): every read and write of `attention_item`,
 * `attention_item_text`, `attention_item_ruling` and `attention_removed_workspace`.
 *
 * `recordList` brings a workspace's log up to date with its open list as just read, in one immediate
 * transaction, and changes nothing when the log already agrees. Rows are only added, but for the three
 * columns ATTENTION_LOG_SCHEMA names. Nothing here deletes. Each function takes the database
 * explicitly, as `db/attention-thread.ts` does, and `workspacePath` is a key the caller has already
 * canonicalized.
 */

import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { isRequestId, type WorkspaceRowAttentionItem } from '@cluesmith/codev-types';
import type { LoggedItem, LoggedList } from '../servers/decisions/logged-list.js';
import { endIceOnLeave, endIceOnRuling } from './attention-ice.js';
import type { DbAttentionItemRuling, DbAttentionItemText, DbAttentionRemovedWorkspace } from './types.js';

/** What the key of a removed workspace's kept rows begins with. No absolute path on any platform does. */
export const REMOVED_KEY_PREFIX = 'removed:';

/** The key a removed workspace's kept rows are under, for its `attention_removed_workspace` row. */
export function removedWorkspaceKey(id: string): string {
  return `${REMOVED_KEY_PREFIX}${id}`;
}

/** Whether a stored `workspace_path` is a removed workspace's key, not a path. */
export function isRemovedWorkspaceKey(workspacePath: string): boolean {
  return workspacePath.startsWith(REMOVED_KEY_PREFIX);
}

/** SHA-256 (hex) of an item's text: what tells one text from another. */
export function textDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface RecordListOptions {
  /** Epoch ms: the time every row written now carries. */
  now: number;
  /** The item whose ruling the Attention page just wrote: its new ruling is route `tab`. */
  tabRuling?: string;
}

/** An entry still on the open list, with its latest text's digest. */
interface OpenEntry {
  id: number;
  item_id: string;
  digest: string;
}

/** A closed entry, with what the closing-line step needs. */
export interface ClosedEntry {
  id: number;
  item_id: string;
  closing_line: string | null;
}

/**
 * Bring `workspacePath`'s log up to date with `list`, its open list as just read:
 *
 * 1. each open entry is paired with the list's item of its id; where an id is there more than once,
 *    equal texts pair first, then the rest in order;
 * 2. a paired item whose text differs gains a text row;
 * 3. an unpaired item reopens the newest closed entry of its id whose last text is the same, else it
 *    is a new entry;
 * 4. a ruling that differs from the one standing lifts that one and, unless empty, is added: route
 *    `tab` for the item `tabRuling` names, else `file`; a ruling added ends the entry's time on ice (Spec 2496);
 * 5. an unpaired open entry has left the list, and its time on ice ends (Spec 2496);
 * 6. each closed entry of an id `## Ruled` lists takes, or follows, its line ({@link takeClosingLines}).
 *
 * Calling it again with the same list changes nothing.
 */
export function recordList(db: Database.Database, workspacePath: string, list: LoggedList, options: RecordListOptions): void {
  const { now, tabRuling } = options;
  db.transaction(() => {
    const open = db
      .prepare(
        `SELECT i.id, i.item_id,
           (SELECT t.digest FROM attention_item_text t WHERE t.item = i.id ORDER BY t.id DESC LIMIT 1) AS digest
         FROM attention_item i WHERE i.workspace_path = ? AND i.left_at IS NULL ORDER BY i.id`,
      )
      .all(workspacePath) as OpenEntry[];

    const items = list.items.map((item) => ({ item, digest: textDigest(item.text) }));
    const paired = new Map<number, OpenEntry>();
    const taken = new Set<number>();
    // Equal texts first, so two items under one id keep their own entries whatever their order.
    for (const pass of ['same', 'any'] as const) {
      items.forEach(({ item, digest }, index) => {
        if (paired.has(index)) return;
        const entry = open.find((e) => !taken.has(e.id) && e.item_id === item.id && (pass === 'any' || e.digest === digest));
        if (entry === undefined) return;
        paired.set(index, entry);
        taken.add(entry.id);
      });
    }

    const insertText = db.prepare('INSERT INTO attention_item_text (item, at, digest, kind, title, text) VALUES (?, ?, ?, ?, ?, ?)');
    const addText = (entry: number, item: LoggedItem, digest: string) => insertText.run(entry, now, digest, item.kind, item.title, item.text);

    items.forEach(({ item, digest }, index) => {
      const pair = paired.get(index);
      let entry: number;
      if (pair !== undefined) {
        entry = pair.id;
        if (pair.digest !== digest) addText(entry, item, digest);
      } else {
        // A reopened entry already has this text as its last.
        const back = reopened(db, workspacePath, item.id, digest);
        entry = back ?? newEntry(db, workspacePath, item.id, now);
        if (back === null) addText(entry, item, digest);
      }
      recordRuling(db, entry, item, { now, route: item.id === tabRuling ? 'tab' : 'file' });
    });

    const leave = db.prepare('UPDATE attention_item SET left_at = ? WHERE id = ?');
    for (const entry of open) {
      if (taken.has(entry.id)) continue;
      leave.run(now, entry.id);
      // Spec 2496: closing ends its time on ice for good; a stay reopened later is not on ice again.
      endIceOnLeave(db, entry.id, now);
    }

    takeClosingLines(db, workspacePath, list.closingLines);
  }).immediate();
}

/** Reopen the newest closed entry of `itemId` whose last text has `digest`; its id, or null. */
function reopened(db: Database.Database, workspacePath: string, itemId: string, digest: string): number | null {
  const row = db
    .prepare(
      `SELECT i.id FROM attention_item i
       WHERE i.workspace_path = ? AND i.item_id = ? AND i.left_at IS NOT NULL
         AND (SELECT t.digest FROM attention_item_text t WHERE t.item = i.id ORDER BY t.id DESC LIMIT 1) = ?
       ORDER BY i.id DESC LIMIT 1`,
    )
    .get(workspacePath, itemId, digest) as { id: number } | undefined;
  if (row === undefined) return null;
  db.prepare('UPDATE attention_item SET left_at = NULL, closing_line = NULL WHERE id = ?').run(row.id);
  return row.id;
}

function newEntry(db: Database.Database, workspacePath: string, itemId: string, now: number): number {
  const result = db
    .prepare('INSERT INTO attention_item (workspace_path, item_id, first_seen_at) VALUES (?, ?, ?)')
    .run(workspacePath, itemId, now);
  return Number(result.lastInsertRowid);
}

/** Step 4: the ruling under the word line against the one standing. */
function recordRuling(
  db: Database.Database,
  entry: number,
  item: Pick<LoggedItem, 'ruling' | 'word'>,
  options: { now: number; route: DbAttentionItemRuling['route'] },
): void {
  const standing = db
    .prepare('SELECT id, text FROM attention_item_ruling WHERE item = ? AND lifted_at IS NULL ORDER BY id DESC LIMIT 1')
    .get(entry) as Pick<DbAttentionItemRuling, 'id' | 'text'> | undefined;
  if (standing?.text === item.ruling || (standing === undefined && item.ruling === '')) return;
  if (standing !== undefined) db.prepare('UPDATE attention_item_ruling SET lifted_at = ? WHERE id = ?').run(options.now, standing.id);
  if (item.ruling === '') return;
  db.prepare('INSERT INTO attention_item_ruling (item, at, route, word, text) VALUES (?, ?, ?, ?, ?)')
    .run(entry, options.now, options.route, item.word, item.ruling);
  // Spec 2496: a word under its line ends its time on ice.
  endIceOnRuling(db, entry, options.now);
}

/**
 * Step 6: the hub's lines in `## Ruled` for closed entries, by {@link assignClosingLines}: each entry
 * given a line holds it from now on.
 */
function takeClosingLines(db: Database.Database, workspacePath: string, lines: ReadonlyMap<string, readonly string[]>): void {
  if (lines.size === 0) return;
  const closed = readClosedEntries(db, workspacePath, [...lines.keys()]);
  const byId = new Map(closed.map((entry) => [entry.id, entry]));
  const update = db.prepare('UPDATE attention_item SET closing_line = ? WHERE id = ?');
  for (const [entryId, place] of assignClosingLines(closed, lines)) {
    const entry = byId.get(entryId)!;
    const line = lines.get(entry.item_id)![place];
    if (line !== entry.closing_line) update.run(line, entry.id);
  }
}

/** A workspace's closed entries of the ids given, newest first: what {@link assignClosingLines} is run over. */
export function readClosedEntries(db: Database.Database, workspacePath: string, itemIds: readonly string[]): ClosedEntry[] {
  return db
    .prepare(
      `SELECT id, item_id, closing_line FROM attention_item
       WHERE workspace_path = ? AND left_at IS NOT NULL AND item_id IN (SELECT value FROM json_each(?))
       ORDER BY id DESC`,
    )
    .all(workspacePath, JSON.stringify(itemIds)) as ClosedEntry[];
}

/**
 * Which of the hub's lines in `## Ruled` each closed entry holds: by entry id, the line's place in its
 * id's list in `lines`. The log's own rule, which History applies too (Spec 2338), so the two never
 * disagree. `entries` are newest first. For each id: an entry keeps the line it holds when the file
 * still has it, and follows it when the hub has added to it (the file's line begins with the held one:
 * ` → DONE …`). Then the entries with no line take the lines left, in the file's order (newest first).
 * A line held by one entry is never taken by another; an entry whose held line the file no longer has
 * is given none, and keeps the one it holds. Places, not texts, so two equal lines stay apart.
 */
export function assignClosingLines(
  entries: readonly ClosedEntry[],
  lines: ReadonlyMap<string, readonly string[]>,
): Map<number, number> {
  const assigned = new Map<number, number>();
  const byItem = new Map<string, ClosedEntry[]>();
  for (const entry of entries) {
    const own = byItem.get(entry.item_id);
    if (own) own.push(entry);
    else byItem.set(entry.item_id, [entry]);
  }
  for (const [itemId, fileLines] of lines) {
    const own = byItem.get(itemId) ?? [];
    const free = fileLines.map((line, place) => ({ line, place }));
    const claim = (entry: ClosedEntry, index: number) => {
      const [{ place }] = free.splice(index, 1);
      assigned.set(entry.id, place);
    };
    for (const entry of own) {
      if (entry.closing_line === null) continue;
      const index = free.findIndex(({ line }) => line === entry.closing_line);
      if (index !== -1) claim(entry, index);
    }
    for (const entry of own) {
      if (entry.closing_line === null || assigned.has(entry.id)) continue;
      const held = entry.closing_line;
      const index = free.findIndex(({ line }) => line.startsWith(held));
      if (index !== -1) claim(entry, index);
    }
    for (const entry of own) {
      if (entry.closing_line !== null || free.length === 0) continue;
      claim(entry, 0);
    }
  }
  return assigned;
}

// --- Removing its workspace ---

/** How much is logged for a workspace: its entries, and its requests, open ones too. */
export interface LoggedCounts {
  items: number;
  requests: number;
  followups?: number;
}

/**
 * What is logged under a key, or null when nothing is. Both counts may be 0: the questions asked on
 * items that closed before the log was kept have no entry, and are kept all the same.
 */
export function countLogged(db: Database.Database, workspacePath: string): LoggedCounts | null {
  const { items } = db.prepare('SELECT COUNT(*) AS items FROM attention_item WHERE workspace_path = ?').get(workspacePath) as { items: number };
  const threads = db.prepare('SELECT DISTINCT item_id FROM attention_thread WHERE workspace_path = ?').all(workspacePath) as Array<{ item_id: string }>;
  const { followups } = db.prepare('SELECT COUNT(*) AS followups FROM attention_followup WHERE workspace_path = ?')
    .get(workspacePath) as { followups: number };
  if (items === 0 && threads.length === 0 && followups === 0) return null;
  return { items, requests: threads.filter((thread) => isRequestId(thread.item_id)).length, ...(followups > 0 && { followups }) };
}

/**
 * Keep a removed workspace's log, inside the caller's transaction: its entries, questions, answers and
 * ended requests move to a key no workspace can have, so one made again at the same path has none of
 * them, and a row says which workspace it was. `name` is the name it had. Null, and nothing written,
 * when nothing was logged.
 */
export function keepForRemovedWorkspace(
  db: Database.Database,
  workspacePath: string,
  removal: { name: string; now: number; id?: string },
): LoggedCounts | null {
  const kept = countLogged(db, workspacePath);
  if (kept === null) return null;
  const { name, now, id = randomUUID() } = removal;
  db.prepare('INSERT INTO attention_removed_workspace (id, workspace_path, name, removed_at) VALUES (?, ?, ?, ?)').run(id, workspacePath, name, now);
  for (const table of ['attention_item', 'attention_thread', 'attention_request_done', 'attention_followup']) {
    db.prepare(`UPDATE ${table} SET workspace_path = ? WHERE workspace_path = ?`).run(removedWorkspaceKey(id), workspacePath);
  }
  return kept;
}

// --- Reading it back ---

/** An entry's times and its standing ruling: what it is listed and ordered by. */
export interface ItemTimes {
  /** The entry's `attention_item.id`. */
  row: number;
  workspacePath: string;
  itemId: string;
  startedAt: number;
  leftAt: number | null;
  closingLine: string | null;
  /** The last ruling still under the word line, or null. */
  rulingAt: number | null;
  rulingWord: string | null;
  rulingText: string | null;
}

/** An entry's times, with its standing ruling: the last ruling not lifted. */
const ITEM_TIMES_SELECT = `SELECT i.id AS row, i.workspace_path AS workspacePath, i.item_id AS itemId, i.first_seen_at AS startedAt,
         i.left_at AS leftAt, i.closing_line AS closingLine, r.at AS rulingAt, r.word AS rulingWord, r.text AS rulingText
       FROM attention_item i
       LEFT JOIN attention_item_ruling r
         ON r.id = (SELECT MAX(s.id) FROM attention_item_ruling s WHERE s.item = i.id AND s.lifted_at IS NULL)`;

/**
 * Every entry, open ones too, in the workspaces whose keys are given (null: all) and, with `itemId`,
 * only that id's. No item's text is read.
 */
export function readItemTimes(
  db: Database.Database,
  filter: { workspacePaths: readonly string[] | null; itemId: string | null },
): ItemTimes[] {
  const keys = filter.workspacePaths === null ? null : JSON.stringify(filter.workspacePaths);
  return db
    .prepare(
      `${ITEM_TIMES_SELECT}
       WHERE (@keys IS NULL OR i.workspace_path IN (SELECT value FROM json_each(@keys)))
         AND (@itemId IS NULL OR i.item_id = @itemId)`,
    )
    .all({ keys, itemId: filter.itemId }) as ItemTimes[];
}

/** Spec 2338: entry `row`'s times, when it is under `workspacePath` exactly and has left the open list; else null. */
export function readClosedEntry(db: Database.Database, workspacePath: string, row: number): ItemTimes | null {
  const times = db
    .prepare(`${ITEM_TIMES_SELECT} WHERE i.id = ? AND i.workspace_path = ? AND i.left_at IS NOT NULL`)
    .get(row, workspacePath) as ItemTimes | undefined;
  return times ?? null;
}

/** An entry's last text, as History searches it. */
export type LastItemText = Pick<DbAttentionItemText, 'item' | 'kind' | 'title' | 'text'>;

/** Spec 2338: the last text of each entry under `workspacePath` exactly that has left the open list, in one read. */
export function readClosedItemTexts(db: Database.Database, workspacePath: string): LastItemText[] {
  return db
    .prepare(
      `SELECT t.item, t.kind, t.title, t.text FROM attention_item_text t
       WHERE t.id IN (
         SELECT MAX(u.id) FROM attention_item_text u JOIN attention_item i ON i.id = u.item
         WHERE i.workspace_path = ? AND i.left_at IS NOT NULL GROUP BY u.item
       )`,
    )
    .all(workspacePath) as LastItemText[];
}

/** Spec 2338: every ruling, lifted ones too, of each entry under `workspacePath` exactly that has left the open list, in one read. */
export function readClosedItemRulings(db: Database.Database, workspacePath: string): Array<Pick<DbAttentionItemRuling, 'item' | 'text'>> {
  return db
    .prepare(
      `SELECT r.item, r.text FROM attention_item_ruling r JOIN attention_item i ON i.id = r.item
       WHERE i.workspace_path = ? AND i.left_at IS NOT NULL ORDER BY r.id`,
    )
    .all(workspacePath) as Array<Pick<DbAttentionItemRuling, 'item' | 'text'>>;
}

/**
 * Issue #2449: what the peer `decisions` read takes from `workspacePath`'s log: when Tower first saw each
 * item now open, by its id (an id open more than once has its earliest), and the newest `limit` rulings
 * the Attention page wrote there (route `tab`) at or after `since` (epoch ms) that carry more than a
 * word, lifted ones too, each with the title its item's last text has. No item's text is read.
 *
 * The page writes a word alone as one line, and a word with a comment as the word, a blank line and
 * the comment (`spliceRuling`), LF-joined; so a ruling with a word carries more than it exactly when its
 * text has a line feed. The read checks each again (`ownWordsOf`).
 */
export function readPeerAttention(
  db: Database.Database,
  workspacePath: string,
  since: number,
  limit: number,
): { firstSeen: Map<string, number>; pageRulings: Array<{ itemId: string; title: string; word: string | null; text: string; at: number }> } {
  const open = db
    .prepare('SELECT item_id AS itemId, MIN(first_seen_at) AS at FROM attention_item WHERE workspace_path = ? AND left_at IS NULL GROUP BY item_id')
    .all(workspacePath) as Array<{ itemId: string; at: number }>;
  const pageRulings = db
    .prepare(
      `SELECT i.item_id AS itemId, r.word, r.text, r.at,
         COALESCE((SELECT t.title FROM attention_item_text t WHERE t.item = i.id ORDER BY t.id DESC LIMIT 1), '') AS title
       FROM attention_item_ruling r JOIN attention_item i ON i.id = r.item
       WHERE i.workspace_path = ? AND r.route = 'tab' AND r.at >= ? AND (r.word IS NULL OR instr(r.text, char(10)) > 0)
       ORDER BY r.at DESC, r.id DESC
       LIMIT ?`,
    )
    .all(workspacePath, since, limit) as Array<{ itemId: string; title: string; word: string | null; text: string; at: number }>;
  return { firstSeen: new Map(open.map((row) => [row.itemId, row.at])), pageRulings };
}

/** An entry's texts, oldest first. */
export function readItemTexts(db: Database.Database, row: number): DbAttentionItemText[] {
  return db.prepare('SELECT * FROM attention_item_text WHERE item = ? ORDER BY id').all(row) as DbAttentionItemText[];
}

/** An entry's rulings, oldest first. */
export function readItemRulings(db: Database.Database, row: number): DbAttentionItemRuling[] {
  return db.prepare('SELECT * FROM attention_item_ruling WHERE item = ? ORDER BY id').all(row) as DbAttentionItemRuling[];
}

/** The removed workspaces whose log was kept, in the order they were removed. */
export function readRemovedWorkspaces(db: Database.Database): DbAttentionRemovedWorkspace[] {
  return db.prepare('SELECT * FROM attention_removed_workspace ORDER BY removed_at, rowid').all() as DbAttentionRemovedWorkspace[];
}

/** Every `workspace_path` that has something logged, a removed workspace's key included. */
export function readLoggedWorkspaceKeys(db: Database.Database): string[] {
  return (db.prepare(`SELECT workspace_path FROM attention_item UNION SELECT workspace_path FROM attention_thread
    UNION SELECT workspace_path FROM attention_followup`).all() as Array<{ workspace_path: string }>)
    .map((row) => row.workspace_path);
}

// --- Moving it to another Tower ---

/**
 * Add an imported workspace's items (`rows.json`'s `attention.items`, checked), in their order, inside
 * the import's own transaction. A text's digest is worked out here: the archive carries none.
 */
export function insertImportedItems(db: Database.Database, workspacePath: string, items: readonly WorkspaceRowAttentionItem[]): void {
  const insertItem = db.prepare(
    'INSERT INTO attention_item (workspace_path, item_id, first_seen_at, left_at, closing_line) VALUES (?, ?, ?, ?, ?)',
  );
  const insertText = db.prepare('INSERT INTO attention_item_text (item, at, digest, kind, title, text) VALUES (?, ?, ?, ?, ?, ?)');
  const insertRuling = db.prepare('INSERT INTO attention_item_ruling (item, at, route, word, text, lifted_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const item of items) {
    const row = insertItem.run(workspacePath, item.item_id, item.first_seen_at, item.left_at, item.closing_line).lastInsertRowid;
    for (const { at, kind, title, text } of item.texts) insertText.run(row, at, textDigest(text), kind, title, text);
    for (const { at, route, word, text, lifted_at } of item.rulings) insertRuling.run(row, at, route, word, text, lifted_at);
  }
}
