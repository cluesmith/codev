/**
 * The questions and answers on Attention items (Spec 2209): every read and write of the
 * `attention_thread` table, but for removing a workspace's rows with its others
 * (`servers/workspace-removal.ts`) and respelling its path (`canonicalize-workspace-paths.ts`).
 *
 * Rows are only added. Each function takes the database explicitly, as `db/mailbox.ts` does, and
 * `workspacePath` is an addressing key the caller has already canonicalized.
 */

import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { DbAttentionThread } from './types.js';

/** A question to record. */
export interface NewQuestion {
  workspacePath: string;
  itemId: string;
  /** The architect it goes to. */
  to: string;
  text: string;
  /** The press of Ask it comes from: unique in the workspace. */
  requestId: string;
}

/** Whether a press of Ask was recorded before: not at all, with this item and text, or with another. */
export type AskedBefore = 'no' | 'same' | 'different';

export function askedBefore(
  db: Database.Database,
  question: Pick<NewQuestion, 'workspacePath' | 'itemId' | 'text' | 'requestId'>,
): AskedBefore {
  const row = db
    .prepare('SELECT item_id, text FROM attention_thread WHERE workspace_path = ? AND request_id = ?')
    .get(question.workspacePath, question.requestId) as Pick<DbAttentionThread, 'item_id' | 'text'> | undefined;
  if (!row) return 'no';
  return row.item_id === question.itemId && row.text === question.text ? 'same' : 'different';
}

export type RecordQuestionResult =
  | { recorded: true; number: number; messageId: string }
  /** The press was recorded before, so nothing was saved. */
  | { recorded: false; before: Exclude<AskedBefore, 'no'> };

/**
 * Record a question and save its inbox message, both or neither. `saveMessage` saves it under
 * `messageId`; it runs last, because saving a message also counts as the owner's activity, which a
 * rollback would not undo.
 */
export function recordQuestion(
  db: Database.Database,
  question: NewQuestion,
  saveMessage: (number: number, messageId: string) => void,
  now: number = Date.now(),
): RecordQuestionResult {
  return db
    .transaction((): RecordQuestionResult => {
      const before = askedBefore(db, question);
      if (before !== 'no') return { recorded: false, before };
      const { workspacePath, itemId, to, text, requestId } = question;
      const { last } = db
        .prepare("SELECT COALESCE(MAX(number), 0) AS last FROM attention_thread WHERE workspace_path = ? AND item_id = ? AND kind = 'question'")
        .get(workspacePath, itemId) as { last: number };
      const number = last + 1;
      const messageId = randomUUID();
      db.prepare(
        `INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at, request_id, message_id)
         VALUES (?, ?, ?, 'question', ?, ?, ?, ?, ?)`,
      ).run(workspacePath, itemId, number, to, text, now, requestId, messageId);
      saveMessage(number, messageId);
      return { recorded: true, number, messageId };
    })
    .immediate();
}

/** An answer to record. */
export interface NewAnswer {
  workspacePath: string;
  itemId: string;
  /** The number of the question it answers. */
  number: number;
  /** The architect answering. */
  from: string;
  text: string;
}

/**
 * Record an answer. `already` when this architect gave this question this answer before (nothing is
 * added), `question-unknown` when the item has no such question.
 */
export function recordAnswer(
  db: Database.Database,
  answer: NewAnswer,
  now: number = Date.now(),
): 'recorded' | 'already' | 'question-unknown' {
  const { workspacePath, itemId, number, from, text } = answer;
  const added = db
    .prepare(
      `INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at)
       SELECT workspace_path, item_id, number, 'answer', ?, ?, ? FROM attention_thread
       WHERE workspace_path = ? AND item_id = ? AND number = ? AND kind = 'question'
       ON CONFLICT DO NOTHING`,
    )
    .run(from, text, now, workspacePath, itemId, number);
  if (added.changes > 0) return 'recorded';
  const asked = db
    .prepare("SELECT 1 FROM attention_thread WHERE workspace_path = ? AND item_id = ? AND number = ? AND kind = 'question'")
    .get(workspacePath, itemId, number);
  return asked ? 'already' : 'question-unknown';
}

/**
 * The threads of `itemIds`, by item id: each question in number order with its answers after it,
 * oldest first. An item with none has no entry.
 */
export function readThreads(
  db: Database.Database,
  workspacePath: string,
  itemIds: readonly string[],
): Map<string, DbAttentionThread[]> {
  const rows = db
    .prepare(
      `SELECT * FROM attention_thread
       WHERE workspace_path = ? AND item_id IN (SELECT value FROM json_each(?))
       ORDER BY number, kind = 'answer', id`,
    )
    .all(workspacePath, JSON.stringify(itemIds)) as DbAttentionThread[];
  const threads = new Map<string, DbAttentionThread[]>();
  for (const row of rows) {
    const thread = threads.get(row.item_id);
    if (thread) thread.push(row);
    else threads.set(row.item_id, [row]);
  }
  return threads;
}
