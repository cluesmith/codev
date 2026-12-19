/** Spec 2462: architect-owned follow-ups, isolated from request turns and item questions. */

import { randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  FOLLOWUP_ID_PREFIX,
  type DecisionFollowup,
  type FollowupPost,
  type FollowupSummary,
  type WorkspaceRowAttentionFollowup,
  type WorkspaceRowAttentionFollowupPost,
} from '@cluesmith/codev-types';
import { isRemovedWorkspaceKey, REMOVED_KEY_PREFIX } from './attention-log.js';

export interface DbFollowup extends Omit<WorkspaceRowAttentionFollowup, 'posts'> {
  id: number;
  workspace_path: string;
  latest_news_at: number | null;
}

export type FollowupAddress = { workspacePath: string; itemId: string };

interface NewFollowup {
  workspacePath: string;
  architect: string;
  title: string;
  owes: string;
  dueAt: number | null;
  firstText?: string;
}

const COLUMNS = `f.*,
  (SELECT at FROM attention_followup_post WHERE followup = f.id AND kind = 'news' ORDER BY id DESC LIMIT 1)
    AS latest_news_at`;

function insertPost(db: Database.Database, row: number, post: WorkspaceRowAttentionFollowupPost, pressId: string | null = null): void {
  db.prepare('INSERT INTO attention_followup_post (followup, kind, text, at, press_id) VALUES (?, ?, ?, ?, ?)')
    .run(row, post.kind, post.text, post.at, pressId);
}

/** Opening and any first news commit together. An id collision cannot join an older thread. */
export function openFollowup(
  db: Database.Database,
  followup: NewFollowup,
  options: { now?: number; draw?: () => string } = {},
): string {
  const { workspacePath, architect, title, owes, dueAt, firstText } = followup;
  const { now = Date.now(), draw = () => randomBytes(4).toString('hex') } = options;
  return db.transaction(() => {
    const insert = db.prepare(`INSERT INTO attention_followup
      (workspace_path, item_id, architect, title, owes, opened_at, due_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_path, item_id) DO NOTHING`);
    for (let tries = 0; tries < 16; tries++) {
      const suffix = draw();
      if (suffix.length !== 8 || !/^[0-9a-f]{8}$/.test(suffix)) throw new Error('Invalid follow-up id draw');
      const itemId = FOLLOWUP_ID_PREFIX + suffix;
      const result = insert.run(workspacePath, itemId, architect, title, owes, now, dueAt);
      if (result.changes === 0) continue;
      if (firstText !== undefined) insertPost(db, Number(result.lastInsertRowid), { kind: 'news', text: firstText, at: now });
      return itemId;
    }
    throw new Error('Could not draw an unused follow-up id');
  }).immediate();
}

export function followupRow(db: Database.Database, { workspacePath, itemId }: FollowupAddress): DbFollowup | undefined {
  return db.prepare(`SELECT ${COLUMNS} FROM attention_followup f WHERE f.workspace_path = ? AND f.item_id = ?`)
    .get(workspacePath, itemId) as DbFollowup | undefined;
}

export type FollowupWrite = 'recorded' | 'unknown' | 'ended' | 'not-opener';
type SaveNotice = (row: DbFollowup) => void;

export function addFollowupNews(
  db: Database.Database,
  address: FollowupAddress,
  from: string,
  text: string,
  now = Date.now(),
): FollowupWrite {
  return db.transaction((): FollowupWrite => {
    const row = followupRow(db, address);
    if (!row) return 'unknown';
    if (row.architect !== from) return 'not-opener';
    if (row.ended_at !== null) return 'ended';
    insertPost(db, row.id, { kind: 'news', text, at: now });
    return 'recorded';
  }).immediate();
}

/** Repeating the same press succeeds even after Done, with no second inbox entry. */
export function replyToFollowup(
  db: Database.Database,
  address: FollowupAddress,
  reply: { pressId: string; text: string },
  hasOpener: (row: DbFollowup) => boolean,
  saveNotice: SaveNotice,
  now = Date.now(),
): FollowupWrite | 'already' | 'press-reused' | 'no-recipient' {
  return db.transaction(() => {
    const row = followupRow(db, address);
    if (!row) return 'unknown' as const;
    const existing = db.prepare('SELECT text FROM attention_followup_post WHERE followup = ? AND press_id = ?')
      .get(row.id, reply.pressId) as { text: string } | undefined;
    if (existing) return existing.text === reply.text ? 'already' as const : 'press-reused' as const;
    if (row.ended_at !== null) return 'ended' as const;
    if (!hasOpener(row)) return 'no-recipient' as const;
    insertPost(db, row.id, { kind: 'reply', text: reply.text, at: now }, reply.pressId);
    saveNotice(row);
    return 'recorded' as const;
  }).immediate();
}

type DoneBy = { architect: string } | { owner: SaveNotice };

/** The owner's one Done notice commits with the mark; the architect's own Done needs no notice. */
export function endFollowup(
  db: Database.Database,
  address: FollowupAddress,
  by: DoneBy,
  now = Date.now(),
): FollowupWrite | 'already' {
  return db.transaction((): FollowupWrite | 'already' => {
    const row = followupRow(db, address);
    if (!row) return 'unknown';
    if ('architect' in by && row.architect !== by.architect) return 'not-opener';
    if (row.ended_at !== null) return 'already';
    db.prepare('UPDATE attention_followup SET ended_at = ? WHERE id = ?').run(now, row.id);
    if ('owner' in by) by.owner(row);
    return 'recorded';
  }).immediate();
}

/** Indexed candidates; the scheduler decides which addresses are presently eligible. */
export function dueFollowups(db: Database.Database, now: number): FollowupAddress[] {
  return db.prepare(`SELECT workspace_path AS workspacePath, item_id AS itemId FROM attention_followup
    WHERE due_at IS NOT NULL AND due_at <= ? AND ended_at IS NULL AND due_noticed_at IS NULL
      AND workspace_path NOT GLOB ?
    ORDER BY due_at, id`).all(now, `${REMOVED_KEY_PREFIX}*`) as FollowupAddress[];
}

/** One durable claim AND one inbox entry, or neither. This rechecks Done after the candidate read. */
export function noticeFollowupDue(
  db: Database.Database,
  address: FollowupAddress,
  now: number,
  eligible: (row: DbFollowup) => boolean,
  saveNotice: SaveNotice,
): boolean {
  if (isRemovedWorkspaceKey(address.workspacePath)) return false;
  return db.transaction(() => {
    const row = followupRow(db, address);
    if (!row || row.ended_at !== null || row.due_noticed_at !== null || row.due_at === null || row.due_at > now || !eligible(row)) return false;
    db.prepare('UPDATE attention_followup SET due_noticed_at = ? WHERE id = ?').run(now, row.id);
    saveNotice(row);
    return true;
  }).immediate();
}

const iso = (value: number): string => new Date(value).toISOString();
const isoOrNull = (value: number | null): string | null => value === null ? null : iso(value);

export function followupSummary(row: DbFollowup): FollowupSummary {
  return {
    id: row.item_id,
    architect: row.architect,
    title: row.title,
    owes: row.owes,
    dueAt: isoOrNull(row.due_at),
    openedAt: iso(row.opened_at),
    latestNewsAt: isoOrNull(row.latest_news_at),
  };
}

export function followupWithPosts(row: DbFollowup, posts: readonly WorkspaceRowAttentionFollowupPost[]): DecisionFollowup {
  return {
    ...followupSummary(row),
    endedAt: isoOrNull(row.ended_at),
    posts: posts.map(({ kind, text, at }): FollowupPost => ({ kind, markdown: text, at: iso(at) })),
  };
}

function activeRows(db: Database.Database, workspacePath: string): DbFollowup[] {
  return db.prepare(`SELECT ${COLUMNS} FROM attention_followup f
    WHERE workspace_path = ? AND ended_at IS NULL ORDER BY opened_at, id`).all(workspacePath) as DbFollowup[];
}

export function activeFollowupSummaries(db: Database.Database, workspacePath: string): FollowupSummary[] {
  return activeRows(db, workspacePath).map(followupSummary);
}

export function activeFollowups(db: Database.Database, workspacePath: string): DecisionFollowup[] {
  return db.transaction(() => {
    const rows = activeRows(db, workspacePath);
    const postsByRow = postsOf(db, rows.map(({ id }) => id));
    return rows.map((row) => followupWithPosts(row, postsByRow.get(row.id) ?? []));
  })();
}

export function readFollowup(db: Database.Database, address: FollowupAddress): DecisionFollowup | null {
  return db.transaction(() => {
    const row = followupRow(db, address);
    return row ? followupWithPosts(row, postsOf(db, [row.id]).get(row.id) ?? []) : null;
  })();
}

export function postsOf(db: Database.Database, ids: readonly number[]): Map<number, WorkspaceRowAttentionFollowupPost[]> {
  const posts = db.prepare(`SELECT followup, kind, text, at FROM attention_followup_post
    WHERE followup IN (SELECT value FROM json_each(?)) ORDER BY followup, id`)
    .all(JSON.stringify(ids)) as Array<WorkspaceRowAttentionFollowupPost & { followup: number }>;
  const grouped = new Map<number, WorkspaceRowAttentionFollowupPost[]>();
  for (const { followup, ...post } of posts) {
    const entries = grouped.get(followup);
    if (entries === undefined) grouped.set(followup, [post]);
    else entries.push(post);
  }
  return grouped;
}

export function findFollowupRows(
  db: Database.Database,
  filter: { workspacePaths: string[] | null; itemId: string | null },
): DbFollowup[] {
  return db.prepare(`SELECT ${COLUMNS} FROM attention_followup f
    WHERE (@workspaces IS NULL OR workspace_path IN (SELECT value FROM json_each(@workspaces)))
      AND (@itemId IS NULL OR item_id = @itemId) ORDER BY id`)
    .all({ workspaces: filter.workspacePaths === null ? null : JSON.stringify(filter.workspacePaths), itemId: filter.itemId }) as DbFollowup[];
}

export function exportFollowups(db: Database.Database, workspacePath: string): WorkspaceRowAttentionFollowup[] {
  const rows = findFollowupRows(db, { workspacePaths: [workspacePath], itemId: null });
  const postsByRow = postsOf(db, rows.map(({ id }) => id));
  return rows.map(({ id, workspace_path: _workspace, latest_news_at: _latest, ...row }) => ({
    ...row, posts: postsByRow.get(id) ?? [],
  }));
}

/** Called inside import's own transaction with validated archive rows. */
export function importFollowups(db: Database.Database, workspacePath: string, rows: readonly WorkspaceRowAttentionFollowup[]): void {
  if (rows.length === 0) return;
  const insert = db.prepare(`INSERT INTO attention_followup
    (workspace_path, item_id, architect, title, owes, opened_at, due_at, ended_at, due_noticed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const row of rows) {
    const { lastInsertRowid } = insert.run(workspacePath, row.item_id, row.architect, row.title, row.owes, row.opened_at, row.due_at, row.ended_at, row.due_noticed_at);
    for (const post of row.posts) insertPost(db, Number(lastInsertRowid), post);
  }
}
