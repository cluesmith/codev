/**
 * The questions and answers on Attention items (Spec 2209), and the owner's requests to a workspace's
 * `main` architect (Spec 2269): every read and write of the `attention_thread`,
 * `attention_request_done` and `attention_request_tracked` tables, but for removing a workspace's rows
 * with its others (`servers/workspace-removal.ts`) and respelling its path
 * (`canonicalize-workspace-paths.ts`).
 *
 * A request is a thread under a Tower-made id beginning `request.`: the owner's words are its
 * questions, the architects' its answers, and Done is a row of `attention_request_done`. Each press of
 * Track (Spec 2299) is a row of `attention_request_tracked` saying how many answers it covers; whether
 * a request is set aside is worked out from those rows and never stored, so an answer needs to clear
 * nothing.
 *
 * Rows are only added. Each function takes the database explicitly, as `db/mailbox.ts` does, and
 * `workspacePath` is an addressing key the caller has already canonicalized.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { REQUEST_ID_PREFIX, isRequestId, type MachineRequestCounts, type WorkspaceRowsAttention } from '@cluesmith/codev-types';
import { getById as getMessage } from './mailbox.js';
import type { DbAttentionRequestTracked, DbAttentionThread, DbMailbox } from './types.js';

/**
 * The rows of a workspace's requests, as an index range: every id from `request.` up to, not
 * including, `request/` (`/` is the character after `.`), which is every id beginning `request.`.
 * A range uses the `(workspace_path, item_id, …)` index, which a case-insensitive `LIKE` would not.
 */
const REQUEST_RANGE = `item_id >= '${REQUEST_ID_PREFIX}' AND item_id < '${REQUEST_ID_PREFIX.slice(0, -1)}/'`;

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
      return insertQuestion(db, question, saveMessage, now);
    })
    .immediate();
}

/**
 * Add `question` as the next question of its thread and save its message, inside the caller's
 * transaction. The one numbering and message-saving path, for an item's question and a request's words.
 */
function insertQuestion(
  db: Database.Database,
  question: NewQuestion,
  saveMessage: (number: number, messageId: string) => void,
  now: number,
): { recorded: true; number: number; messageId: string } {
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
 * added), `question-unknown` when the item has no such question. On a request (Spec 2269):
 * `request-unknown` when it has no thread, and `request-done` once the owner ended it, checked in
 * the same transaction as the insert, so an answer racing Done either lands before it or is refused.
 */
export function recordAnswer(
  db: Database.Database,
  answer: NewAnswer,
  now: number = Date.now(),
): 'recorded' | 'already' | 'question-unknown' | 'request-unknown' | 'request-done' {
  const { workspacePath, itemId, number, from, text } = answer;
  return db
    .transaction(() => {
      if (isRequestId(itemId)) {
        if (!hasThread(db, workspacePath, itemId)) return 'request-unknown';
        if (isRequestDone(db, workspacePath, itemId)) return 'request-done';
      }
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
    })
    .immediate();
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
  return threadsOf(rows);
}

/** Spec 2338: every thread of the workspace, items' and requests', ended ones too, in one read; by item id as {@link readThreads} gives them. */
export function readWorkspaceThreads(db: Database.Database, workspacePath: string): Map<string, DbAttentionThread[]> {
  const rows = db
    .prepare("SELECT * FROM attention_thread WHERE workspace_path = ? ORDER BY item_id, number, kind = 'answer', id")
    .all(workspacePath) as DbAttentionThread[];
  return threadsOf(rows);
}

/** Rows by their item's id, each item's in the order given. */
function threadsOf(rows: readonly DbAttentionThread[]): Map<string, DbAttentionThread[]> {
  const threads = new Map<string, DbAttentionThread[]>();
  for (const row of rows) {
    const thread = threads.get(row.item_id);
    if (thread) thread.push(row);
    else threads.set(row.item_id, [row]);
  }
  return threads;
}

// --- Requests (Spec 2269) ---

/** A new request to record: the owner's first words to the workspace's `main`. */
export interface NewRequest {
  workspacePath: string;
  /** The architect it goes to: `main`. */
  to: string;
  text: string;
  /** The press of Send it comes from: unique in the workspace. */
  requestId: string;
}

export type RecordRequestResult =
  | { recorded: true; id: string; number: 1; messageId: string }
  /** This press made request `id` before, so nothing was saved. */
  | { recorded: false; before: 'same'; id: string }
  /** The press id was used for other words, or for something other than a new request. */
  | { recorded: false; before: 'different' };

/**
 * How many ids `recordRequest` draws before it fails. An id is 32 random bits, so even one draw that is
 * already used is rare; sixteen in a row means the drawing is broken, not unlucky.
 */
const REQUEST_ID_DRAWS = 16;

/** A request id: `request.` and 8 lowercase hex characters. */
export function newRequestId(): string {
  return `${REQUEST_ID_PREFIX}${randomBytes(4).toString('hex')}`;
}

/**
 * Record a new request and save its first message, both or neither, in one immediate transaction.
 * The press id is looked up first: a row that is question 1 of a request with the same words is this
 * press, and its request's id is answered, even after Done. Otherwise an id is drawn from `newId`, and
 * drawn again while any row of the workspace's threads or of its Done or Track marks has it, so new
 * words never join an existing (maybe ended) thread or start out set aside.
 */
export function recordRequest(
  db: Database.Database,
  request: NewRequest,
  saveMessage: (id: string, messageId: string) => void,
  options: { now?: number; newId?: () => string } = {},
): RecordRequestResult {
  const { now = Date.now(), newId = newRequestId } = options;
  return db
    .transaction((): RecordRequestResult => {
      const before = requestedBefore(db, request);
      if (before.before !== 'no') return { recorded: false, ...before };
      const id = unusedRequestId(db, request.workspacePath, newId);
      const { messageId } = insertQuestion(
        db,
        { workspacePath: request.workspacePath, itemId: id, to: request.to, text: request.text, requestId: request.requestId },
        (_number, messageId) => saveMessage(id, messageId),
        now,
      );
      return { recorded: true, id, number: 1, messageId };
    })
    .immediate();
}

/**
 * Whether a press of Send for a new request was recorded before: not at all, as question 1 of a
 * request with these words (`id` names that request), or as anything else.
 */
export function requestedBefore(
  db: Database.Database,
  request: Pick<NewRequest, 'workspacePath' | 'text' | 'requestId'>,
): { before: 'no' } | { before: 'same'; id: string } | { before: 'different' } {
  const press = db
    .prepare('SELECT item_id, number, kind, text FROM attention_thread WHERE workspace_path = ? AND request_id = ?')
    .get(request.workspacePath, request.requestId) as Pick<DbAttentionThread, 'item_id' | 'number' | 'kind' | 'text'> | undefined;
  if (!press) return { before: 'no' };
  const same = isRequestId(press.item_id) && press.kind === 'question' && press.number === 1 && press.text === request.text;
  return same ? { before: 'same', id: press.item_id } : { before: 'different' };
}

function unusedRequestId(db: Database.Database, workspacePath: string, newId: () => string): string {
  for (let draw = 0; draw < REQUEST_ID_DRAWS; draw++) {
    const id = newId();
    if (!isRequestId(id)) throw new Error(`A drawn request id must begin ${REQUEST_ID_PREFIX}: ${id}`);
    if (!hasThread(db, workspacePath, id) && !isRequestDone(db, workspacePath, id) && latestTrack(db, workspacePath, id) === undefined) return id;
  }
  throw new Error(`No unused request id after ${REQUEST_ID_DRAWS} draws`);
}

export type RecordReplyResult =
  | { recorded: true; number: number; messageId: string }
  | { recorded: false; before: Exclude<AskedBefore, 'no'> }
  | { recorded: false; refused: 'request-unknown' | 'request-done' };

/**
 * Record the owner's reply on request `question.itemId` and save its message, both or neither: the
 * next question number, also while the latest is unanswered. A repeated press is answered first, even
 * after Done, as `recordQuestion` answers one. Then a request with no thread is refused
 * `request-unknown`, and an ended one `request-done`, in the same transaction as the insert.
 */
export function recordRequestReply(
  db: Database.Database,
  question: NewQuestion,
  saveMessage: (number: number, messageId: string) => void,
  now: number = Date.now(),
): RecordReplyResult {
  return db
    .transaction((): RecordReplyResult => {
      const before = askedBefore(db, question);
      if (before !== 'no') return { recorded: false, before };
      const status = requestStatus(db, question.workspacePath, question.itemId);
      if (status !== 'open') return { recorded: false, refused: status };
      return insertQuestion(db, question, saveMessage, now);
    })
    .immediate();
}

export interface RecordDoneResult {
  outcome: 'recorded' | 'already' | 'request-unknown';
  /**
   * Whether the request's latest question had no answer when Done was newly recorded: the case in
   * which `main` is told the request ended. Decided in Done's own transaction, so an answer racing it
   * is ordered one way only. Always false unless `outcome` is `recorded`.
   */
  owed: boolean;
}

/**
 * Record that the owner ended request `id`. `already` when it was ended before (nothing is added),
 * `request-unknown` when the workspace has no such request. When Done is newly recorded on a request
 * that was ever tracked (Spec 2299), `saveTrackedMessage` is called with the owner's first words, to
 * save the line that tells its follower: both or neither, and last, as in {@link recordQuestion}.
 */
export function recordRequestDone(
  db: Database.Database,
  workspacePath: string,
  id: string,
  now: number = Date.now(),
  saveTrackedMessage?: (firstWords: string) => void,
): RecordDoneResult {
  return db
    .transaction((): RecordDoneResult => {
      if (!isRequestId(id) || !hasThread(db, workspacePath, id)) return { outcome: 'request-unknown', owed: false };
      const added = db
        .prepare('INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
        .run(workspacePath, id, now);
      if (added.changes === 0) return { outcome: 'already', owed: false };
      const owed = latestQuestionOwed(db, workspacePath, id);
      if (saveTrackedMessage && latestTrack(db, workspacePath, id) !== undefined) saveTrackedMessage(firstWords(db, workspacePath, id));
      return { outcome: 'recorded', owed };
    })
    .immediate();
}

/** A press of Track to record (Spec 2299). */
export interface NewTrack {
  workspacePath: string;
  /** The request's id. */
  id: string;
  /**
   * How many of the request's answers the owner had been shown, superseded ones included: the press
   * covers those and no later one, so an answer that raced it is never set aside unseen. Absent, all
   * recorded so far.
   */
  answers?: number;
}

/**
 * Record that the owner tracks a request, and save the line that tells its follower, both or neither:
 * `saveMessage` is called with the owner's first words, last, as in {@link recordQuestion}. `already`
 * when an earlier press covers as many answers or more, which a repeated and a stale press both are:
 * nothing is added and nothing saved. Refused, recording nothing: `request-unknown`, `request-done`,
 * and `answers-unknown` when the press covers more answers than are recorded.
 */
export function recordRequestTracked(
  db: Database.Database,
  track: NewTrack,
  saveMessage: (firstWords: string) => void,
  now: number = Date.now(),
): 'recorded' | 'already' | 'request-unknown' | 'request-done' | 'answers-unknown' {
  const { workspacePath, id } = track;
  return db
    .transaction(() => {
      const status = requestStatus(db, workspacePath, id);
      if (status !== 'open') return status;
      const recorded = answerCount(readThreads(db, workspacePath, [id]).get(id) ?? []);
      const answers = track.answers ?? recorded;
      if (answers > recorded) return 'answers-unknown';
      const latest = latestTrack(db, workspacePath, id);
      if (latest !== undefined && latest.answers >= answers) return 'already';
      db.prepare('INSERT INTO attention_request_tracked (workspace_path, item_id, answers, at) VALUES (?, ?, ?, ?)').run(workspacePath, id, answers, now);
      saveMessage(firstWords(db, workspacePath, id));
      return 'recorded';
    })
    .immediate();
}

/** Whether the owner ended request `id`. */
export function isRequestDone(db: Database.Database, workspacePath: string, id: string): boolean {
  return db.prepare('SELECT 1 FROM attention_request_done WHERE workspace_path = ? AND item_id = ?').get(workspacePath, id) !== undefined;
}

/**
 * Where request `id` stands in this workspace: `open`, ended by the owner (`request-done`), or not one
 * of its requests (`request-unknown`). The reply route reads it before it looks for a recipient, so an
 * ended or unknown request is refused as such whoever is registered; recordRequestReply reads it again
 * in its own transaction, which a Done racing the reply cannot pass.
 */
export function requestStatus(db: Database.Database, workspacePath: string, id: string): 'open' | 'request-done' | 'request-unknown' {
  if (!isRequestId(id) || !hasThread(db, workspacePath, id)) return 'request-unknown';
  return isRequestDone(db, workspacePath, id) ? 'request-done' : 'open';
}

/** A request as stored: its rows in thread order, whether the owner ended it, and its tracking. */
export interface StoredRequest {
  id: string;
  rows: DbAttentionThread[];
  done: boolean;
  /** When the owner last pressed Track on it (epoch ms), or null when never (Spec 2299). */
  trackedAt: number | null;
  /** Whether it is set aside: tracked, not ended, and with no answer its latest Track did not cover. */
  setAside: boolean;
}

/**
 * The workspace's requests, oldest first (by when their first words were recorded), each with its
 * rows in thread order (each question, then its answers). Ended ones only with `includeDone`.
 */
export function readRequests(
  db: Database.Database,
  workspacePath: string,
  options: { includeDone?: boolean } = {},
): StoredRequest[] {
  // An ended request's rows are left in the table, not read: every poll reads only the open ones.
  const openOnly = (table: string) => (options.includeDone
    ? ''
    : ` AND NOT EXISTS (SELECT 1 FROM attention_request_done d WHERE d.workspace_path = ${table}.workspace_path AND d.item_id = ${table}.item_id)`);
  const rows = db
    .prepare(`SELECT * FROM attention_thread WHERE workspace_path = ? AND ${REQUEST_RANGE}${openOnly('attention_thread')} ORDER BY item_id, number, kind = 'answer', id`)
    .all(workspacePath) as DbAttentionThread[];
  if (rows.length === 0) return [];
  // Each request's latest Track: the row covering the most answers, whose `at` SQLite gives with MAX.
  const tracks = new Map(
    (db
      .prepare(`SELECT item_id, MAX(answers) AS answers, at FROM attention_request_tracked WHERE workspace_path = ?${openOnly('attention_request_tracked')} GROUP BY item_id`)
      .all(workspacePath) as Track[])
      .map((track) => [track.item_id, track]),
  );
  const done = new Set(
    options.includeDone
      ? (db.prepare(`SELECT item_id FROM attention_request_done WHERE workspace_path = ? AND ${REQUEST_RANGE}`).all(workspacePath) as Array<{ item_id: string }>)
        .map((r) => r.item_id)
      : [],
  );
  const started = (r: StoredRequest) => Math.min(...r.rows.map((row) => row.at));
  return [...threadsOf(rows)]
    .map(([id, thread]): StoredRequest => {
      const track = tracks.get(id);
      return {
        id,
        rows: thread,
        done: done.has(id),
        trackedAt: track?.at ?? null,
        setAside: track !== undefined && !done.has(id) && answerCount(thread) <= track.answers,
      };
    })
    .sort((a, b) => started(a) - started(b) || a.rows[0].id - b.rows[0].id);
}

/** When a request was sent, and when the owner ended it; `row` is its first row, which orders equal times. */
export interface RequestTimes {
  workspacePath: string;
  itemId: string;
  row: number;
  startedAt: number;
  doneAt: number | null;
}

/**
 * Spec 2303: every request's times, ended ones included, in the workspaces whose keys are given (null:
 * all) and, with `itemId`, only that one's. What the log lists is decided on these, before any text is read.
 */
export function readRequestTimes(
  db: Database.Database,
  filter: { workspacePaths: readonly string[] | null; itemId: string | null },
): RequestTimes[] {
  const keys = filter.workspacePaths === null ? null : JSON.stringify(filter.workspacePaths);
  return db
    .prepare(
      `SELECT t.workspace_path AS workspacePath, t.item_id AS itemId, MIN(t.id) AS row, MIN(t.at) AS startedAt,
         (SELECT d.at FROM attention_request_done d WHERE d.workspace_path = t.workspace_path AND d.item_id = t.item_id) AS doneAt
       FROM attention_thread t
       WHERE t.${REQUEST_RANGE.replace(' AND ', ' AND t.')}
         AND (@keys IS NULL OR t.workspace_path IN (SELECT value FROM json_each(@keys)))
         AND (@itemId IS NULL OR t.item_id = @itemId)
       GROUP BY t.workspace_path, t.item_id`,
    )
    .all({ keys, itemId: filter.itemId }) as RequestTimes[];
}

/** Whether a question's message was cleared from the inbox undelivered, so its agent never gets it. */
export function wasDismissed(message: Pick<DbMailbox, 'status'> | null): boolean {
  return message !== null && message.status !== 'delivered' && message.status !== 'held';
}

/**
 * Whether a stored request waits on the owner: its latest question has an answer, or (Issue #2295) its
 * message was dismissed, so no answer is coming until the owner asks again. One held is on its way.
 */
export function waitsOnOwner(db: Database.Database, request: Pick<StoredRequest, 'rows'>): boolean {
  const latest = request.rows.filter((r) => r.kind === 'question').reduce((a, b) => (b.number > a.number ? b : a));
  if (request.rows.some((r) => r.kind === 'answer' && r.number === latest.number)) return true;
  // The table's CHECK gives every question its message.
  return wasDismissed(getMessage(db, latest.message_id!));
}

/**
 * The workspace's open requests, counted by whose turn it is (Issue #2295): those waiting on the owner,
 * the count the Attention surfaces add, and the rest, with an architect or on their way to one. One set
 * aside is in the Tracking list, not the open one, so it is in neither count (Spec 2299).
 */
export function openRequestCounts(db: Database.Database, workspacePath: string): MachineRequestCounts {
  const open = readRequests(db, workspacePath).filter((request) => !request.setAside);
  const waiting = open.filter((request) => waitsOnOwner(db, request)).length;
  return { waiting, responding: open.length - waiting };
}

/** How many answers a thread holds, superseded ones included: what a press of Track covers is counted so. */
function answerCount(rows: readonly DbAttentionThread[]): number {
  return rows.filter((row) => row.kind === 'answer').length;
}

type Track = Pick<DbAttentionRequestTracked, 'item_id' | 'answers' | 'at'>;

/** The press of Track on request `id` that covers the most answers, or undefined when it has none. */
function latestTrack(db: Database.Database, workspacePath: string, id: string): Track | undefined {
  return db
    .prepare('SELECT item_id, answers, at FROM attention_request_tracked WHERE workspace_path = ? AND item_id = ? ORDER BY answers DESC LIMIT 1')
    .get(workspacePath, id) as Track | undefined;
}

/** The owner's first words on request `id`, which has a thread. */
function firstWords(db: Database.Database, workspacePath: string, id: string): string {
  const { text } = db
    .prepare("SELECT text FROM attention_thread WHERE workspace_path = ? AND item_id = ? AND kind = 'question' ORDER BY number LIMIT 1")
    .get(workspacePath, id) as Pick<DbAttentionThread, 'text'>;
  return text;
}

function hasThread(db: Database.Database, workspacePath: string, itemId: string): boolean {
  return db.prepare('SELECT 1 FROM attention_thread WHERE workspace_path = ? AND item_id = ? LIMIT 1').get(workspacePath, itemId) !== undefined;
}

function latestQuestionOwed(db: Database.Database, workspacePath: string, id: string): boolean {
  const { latest } = db
    .prepare("SELECT MAX(number) AS latest FROM attention_thread WHERE workspace_path = ? AND item_id = ? AND kind = 'question'")
    .get(workspacePath, id) as { latest: number | null };
  if (latest === null) return false;
  return db
    .prepare("SELECT 1 FROM attention_thread WHERE workspace_path = ? AND item_id = ? AND number = ? AND kind = 'answer'")
    .get(workspacePath, id, latest) === undefined;
}

/**
 * Spec 2303: add an imported workspace's questions, answers and ended requests (`rows.json`'s
 * `attention`, checked), in their order, inside the import's own transaction. A question's press and
 * message were the other Tower's, so each gets new ids here: no message stands behind it.
 */
export function insertImportedThreads(
  db: Database.Database,
  workspacePath: string,
  { thread, requestsDone }: Pick<WorkspaceRowsAttention, 'thread' | 'requestsDone'>,
): void {
  const insertEntry = db.prepare(
    `INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at, request_id, message_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const { item_id, number, kind, agent, text, at } of thread) {
    const [press, message] = kind === 'question' ? [randomUUID(), randomUUID()] : [null, null];
    insertEntry.run(workspacePath, item_id, number, kind, agent, text, at, press, message);
  }
  const insertDone = db.prepare('INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES (?, ?, ?)');
  for (const { item_id, at } of requestsDone) insertDone.run(workspacePath, item_id, at);
}
