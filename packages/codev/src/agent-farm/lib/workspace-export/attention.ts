/**
 * Spec 2303: a workspace's Attention history as an archive carries it: the items Tower kept, with every
 * text and ruling, and the questions, answers and requests (Specs 2209, 2269). A question's press and
 * message ids stay on this machine: they name rows of this Tower's inbox.
 */

import type Database from 'better-sqlite3';
import {
  isRequestId,
  type WorkspaceRowAttentionItem,
  type WorkspaceRowAttentionRequestDone,
  type WorkspaceRowAttentionRuling,
  type WorkspaceRowAttentionText,
  type WorkspaceRowAttentionThread,
  type WorkspaceRowsAttention,
} from '@cluesmith/codev-types';
import { exportFollowups } from '../../db/attention-followups.js';
import type { ExportSchema } from './rows.js';

/** The workspace's history in the order it was recorded, from whichever of the tables the source has; null when nothing is logged. */
export function readAttentionRows(
  db: Database.Database,
  workspacePath: string,
  schema: Pick<ExportSchema, 'attentionThread' | 'attentionRequestDone' | 'attentionLog' | 'attentionFollowups'>,
): WorkspaceRowsAttention | null {
  const items = schema.attentionLog ? readItems(db, workspacePath) : [];
  const thread = schema.attentionThread
    ? (db
      .prepare('SELECT item_id, number, kind, agent, text, at FROM attention_thread WHERE workspace_path = ? ORDER BY id')
      .all(workspacePath) as WorkspaceRowAttentionThread[])
    : [];
  const requestsDone = schema.attentionRequestDone
    ? (db
      .prepare('SELECT item_id, at FROM attention_request_done WHERE workspace_path = ? ORDER BY at, item_id')
      .all(workspacePath) as WorkspaceRowAttentionRequestDone[])
    : [];
  const followups = schema.attentionFollowups ? exportFollowups(db, workspacePath) : [];
  return items.length === 0 && thread.length === 0 && followups.length === 0
    ? null : { items, thread, requestsDone, ...(followups.length > 0 && { followups }) };
}

function readItems(db: Database.Database, workspacePath: string): WorkspaceRowAttentionItem[] {
  const texts = db.prepare('SELECT at, kind, title, text FROM attention_item_text WHERE item = ? ORDER BY id');
  const rulings = db.prepare('SELECT at, route, word, text, lifted_at FROM attention_item_ruling WHERE item = ? ORDER BY id');
  const entries = db
    .prepare('SELECT id, item_id, first_seen_at, left_at, closing_line FROM attention_item WHERE workspace_path = ? ORDER BY id')
    .all(workspacePath) as Array<Omit<WorkspaceRowAttentionItem, 'texts' | 'rulings'> & { id: number }>;
  return entries.map(({ id, ...entry }) => ({
    ...entry,
    texts: texts.all(id) as WorkspaceRowAttentionText[],
    rulings: rulings.all(id) as WorkspaceRowAttentionRuling[],
  }));
}

/** How much a history holds, as the commands say it. */
export function attentionCounts(attention: WorkspaceRowsAttention): { items: number; requests: number; followups?: number } {
  return {
    items: attention.items.length,
    requests: new Set(attention.thread.map((row) => row.item_id).filter(isRequestId)).size,
    ...(attention.followups?.length ? { followups: attention.followups.length } : {}),
  };
}
