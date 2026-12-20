// Tower routes for the Attention tab (Spec 1819; the Decisions tab before Spec 2209).
//
//   GET  /workspace/<enc>/api/decisions             → the parsed decisions document
//   POST /workspace/<enc>/api/decisions/rule        → write the owner's ruling into the file
//   POST /workspace/<enc>/api/decisions/ask         → the owner's question on an item, to its architect (Spec 2209)
//   POST /workspace/<enc>/api/decisions/answer      → an architect's answer to one
//   GET  /workspace/<enc>/api/decisions/thread?id=  → one item's questions and answers, open or closed
//   GET  /workspace/<enc>/api/decisions/history?q=  → what ended on the page, at most fifty (Spec 2338)
//   GET  /workspace/<enc>/api/decisions/history?topic= → one of those, opened
//   GET  /workspace/<enc>/api/decisions/image?path= → one image an item references (#1938)
//   GET  /workspace/<enc>/api/decisions/requests    → the owner's requests to `main`, open and tracked (Spec 2269)
//   POST /workspace/<enc>/api/decisions/requests    → a new request to `main`, or a reply on one
//   POST /workspace/<enc>/api/decisions/requests/done → the owner ends a request
//   POST /workspace/<enc>/api/decisions/requests/track → the owner tracks one (Spec 2299)
//   POST /workspace/<enc>/api/decisions/ice         → the owner puts items on ice (Spec 2496)
//   POST /workspace/<enc>/api/decisions/unice       → the owner brings them back (Spec 2496)
//
// The document and ruling routes never read a path from the request: the file is the
// configured one, resolved and contained by file.ts at every call. A write takes its turn
// on the file, re-reads it, splices, and replaces it atomically; success returns the
// document re-parsed from the bytes just written, then tells the hub architect (#1828).
// What a route reads of the file, and the ruling it writes, also goes to the Attention log (Spec
// 2303, recorder.ts), which never fails a route. History (Spec 2338) is the exception: it reads the
// log and the file, writes nothing, and tells the log nothing of what it read.
// Asking and answering only read the file: what they record is in Tower's database (thread.ts),
// and every document answered carries it, and the workspace's stuck terminals as they are then (Spec
// 2294). Requests (Spec 2269) never read the file at all: answering
// or showing a request, and the requests routes, work with no decisions file.
// The image route is the one that takes a path, so it fails closed (see handleDecisionsImage).
// None of them reads anything of a workspace that is not running (Issue #2156): Tower answers
// `workspace-stopped` before the config is loaded (handleDecisionsWorkspaceStopped).

import type http from 'node:http';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  DECISIONS_HISTORY_QUERY_MAX,
  FOLLOWUP_OWES_MAX,
  FOLLOWUP_TITLE_MAX,
  isFollowupId,
  isFollowupLine,
  isRequestId,
  REQUEST_ID_PREFIX,
  type DecisionItem,
  type DecisionsAnswerRequest,
  type DecisionsAskRequest,
  type DecisionsDocument,
  type DecisionsFollowupWriteResponse,
  type DecisionsHistoryResponse,
  type DecisionsHistoryTopicResponse,
  type DecisionsReadResponse,
  type DecisionsRefusalCode,
  type DecisionsRequestBody,
  type DecisionsRequestsResponse,
  type DecisionsRuleResponse,
  type DecisionsThreadResponse,
} from '@cluesmith/codev-types';
import { endAnswered, iceItems, uniceItems, type IceEvent } from '../../db/attention-ice.js';
import { addFollowupNews, endFollowup, openFollowup, replyToFollowup, type FollowupWrite } from '../../db/attention-followups.js';
import {
  askedBefore,
  readThreads,
  recordAnswer,
  recordQuestion,
  recordRequest,
  recordRequestDone,
  recordRequestReply,
  recordRequestTracked,
  requestedBefore,
  requestStatus,
} from '../../db/attention-thread.js';
import { DEFAULT_ARCHITECT_NAME } from '../../utils/architect-name.js';
import { isOverTunnel } from '../../lib/tunnel-client.js';
import { parseInstant } from '../../utils/instant.js';
import { messageLimitError } from '../../utils/message-format.js';
import { parseJsonBody, BodyTooLargeError, refuseOversizedBody } from '../../utils/server-utils.js';
import { workspaceFileHeaders } from '../tower-utils.js';
import { configuredDecisionsPath, decisionsWriteQueue, isInside, resolveDecisionsPath, writeFileAtomic, type DecisionsLog } from './file.js';
import { readHistory, readHistoryCard, type HistoryFile } from './history.js';
import { rulingNotice, type RulingNotifier } from './notice.js';
import { fileZoneOf, parseDecisions, toDecisionsDocument } from './parse.js';
import { NO_FILE_VERSION } from './recorder.js';
import { iceMessages } from './ice-lines.js';
import { spliceRuling, type RulingRequest } from './splice.js';
import {
  documentForPage,
  followupReplyMessage,
  followupThread,
  isEmptyText,
  itemIcePeriods,
  MAX_THREAD_TEXT_LENGTH,
  nobodyToAsk,
  questionMessage,
  questionRecipient,
  recordedEntries,
  recordedTracking,
  requestDoneNotice,
  requestMessage,
  requestThread,
  trackedDoneNotice,
  trackNotice,
  type StuckReader,
  type ThreadPorts,
  type ThreadReader,
} from './thread.js';

/** Largest request body accepted: a maximum-length comment, question or answer, JSON-escaped, with room to spare. */
export const MAX_RULE_BODY_BYTES = 256 * 1024;

/** Longest request id accepted: the page's are random and far shorter. */
const MAX_REQUEST_ID_LENGTH = 128;

/** The image types the image route serves, by extension. */
export const DECISIONS_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);

/** Largest image the image route serves. */
export const MAX_DECISIONS_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * HTTP status per refusal: bad input 400, an answer from no architect 403, absent 404, the file's or
 * the workspace's state 409, an image too large 413 or of a type not served 415, a structure the
 * splice would break 422.
 */
export const DECISIONS_REFUSAL_STATUS: Record<DecisionsRefusalCode, number> = {
  'invalid-request': 400,
  'empty-ruling': 400,
  'comment-too-long': 400,
  'comment-heading': 400,
  'comment-fence': 400,
  'comment-your-word': 400,
  'empty-question': 400,
  'empty-answer': 400,
  'text-too-long': 400,
  'outside-workspace': 400,
  'not-an-architect': 403,
  'not-followup-opener': 403,
  'not-found': 404,
  'question-unknown': 404,
  'request-unknown': 404,
  'followup-unknown': 404,
  'open-multiple': 409,
  'heading-missing': 409,
  'heading-duplicate': 409,
  'your-word-missing': 409,
  'your-word-multiple': 409,
  'already-ruled': 409,
  'unknown-word': 409,
  'unknown-kind': 409,
  'item-changed': 409,
  'no-recipient': 409,
  'workspace-stopped': 409,
  'request-done': 409,
  'followup-ended': 409,
  'item-unsettled': 409,
  'structure-changed': 422,
  'image-too-large': 413,
  'not-an-image': 415,
  'not-utf8': 422,
  'config-error': 500,
  'write-failed': 500,
};

type Refusal = { ok: false; code: DecisionsRefusalCode; message: string };

function refusal(code: DecisionsRefusalCode, message: string): Refusal {
  return { ok: false, code, message };
}

function send(
  res: http.ServerResponse,
  status: number,
  body:
    | DecisionsReadResponse
    | DecisionsRuleResponse
    | DecisionsThreadResponse
    | DecisionsRequestsResponse
    | DecisionsFollowupWriteResponse
    | DecisionsHistoryResponse
    | DecisionsHistoryTopicResponse,
): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sendRefusal(res: http.ServerResponse, refused: Refusal): void {
  send(res, DECISIONS_REFUSAL_STATUS[refused.code], refused);
}

/**
 * What a request to a decisions route asks for: the routes that read, and each that records
 * something (Spec 2269: `request`, a new request or a reply; `done`, ending one; Spec 2299: `track`).
 */
export type DecisionsRouteKind = 'read' | 'rule' | 'ask' | 'answer' | 'request' | 'done' | 'track' | 'follow' | 'follow-done' | 'ice' | 'unice';

/** Issue #2156: what a stopped workspace's answer says after "its Attention items are not read". */
const WORKSPACE_STOPPED: Record<DecisionsRouteKind, string> = {
  read: '. Start it to see them.',
  rule: ' and this ruling was not written. Start it, then send the ruling again.',
  ask: ' and this question was not sent. Start it, then ask again.',
  answer: ' and this answer was not recorded. Start it, then answer again.',
  request: ' and this request was not sent. Start it, then send it again.',
  done: ' and this request was not ended. Start it, then press Done again.',
  track: ' and this request was not tracked. Start it, then press Track again.',
  follow: ' and no follow-up was opened. Start it, then open the follow-up again.',
  'follow-done': ' and this follow-up was not ended. Start it, then run Done again.',
  ice: ' and nothing was put on ice. Start it, then press Put on ice again.',
  unice: ' and nothing was brought back. Start it, then press Bring back again.',
};

/**
 * Issue #2156: the answer of every decisions route for a workspace that is not running, sent before
 * anything of it is read (its config is not even loaded). One that would record something says it
 * was not, so the card keeps the draft for when the workspace is started.
 */
export function handleDecisionsWorkspaceStopped(res: http.ServerResponse, workspaceName: string, route: DecisionsRouteKind): void {
  sendRefusal(res, refusal('workspace-stopped', `${workspaceName} is not running, so its Attention items are not read${WORKSPACE_STOPPED[route]}`));
}

/** The configured decisions file, canonical and inside the workspace, or why not. */
async function locate(workspacePath: string): Promise<{ ok: true; canonicalPath: string; displayPath: string } | Refusal> {
  let configured: string;
  try {
    configured = configuredDecisionsPath(workspacePath, { fresh: true });
  } catch (err) {
    return refusal('config-error', `The codev config could not be loaded: ${(err as Error).message}`);
  }
  const resolved = await resolveDecisionsPath(workspacePath, configured);
  if (!resolved.inside) {
    return refusal(
      'outside-workspace',
      `The decisions file ${configured} resolves to ${resolved.canonicalPath}, outside the workspace; nothing was read or written.`,
    );
  }
  if (!resolved.exists) return refusal('not-found', `There is no decisions file at ${resolved.displayPath}.`);
  return { ok: true, canonicalPath: resolved.canonicalPath, displayPath: resolved.displayPath };
}

/** The file's bytes, or `not-found` when it vanished after it was located. */
async function readBytes(canonicalPath: string, displayPath: string): Promise<Buffer | Refusal> {
  try {
    return await fsp.readFile(canonicalPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return refusal('not-found', `There is no decisions file at ${displayPath}.`);
    throw err;
  }
}

/** The configured file's text, located and contained as every route reads it, or why not. Tells the log nothing. */
async function readFileText(workspacePath: string): Promise<{ ok: true; text: string; displayPath: string } | Refusal> {
  const located = await locate(workspacePath);
  if (!located.ok) return located;
  const bytes = await readBytes(located.canonicalPath, located.displayPath);
  if (!Buffer.isBuffer(bytes)) return bytes;
  return { ok: true, text: bytes.toString('utf8'), displayPath: located.displayPath };
}

/**
 * The configured file, read and parsed as it is, with no questions or answers laid over it. What was
 * read, a missing file included, is told to the Attention log (Spec 2303).
 */
async function readDocument(
  workspacePath: string,
  { log }: Pick<ThreadReader, 'log'>,
): Promise<{ ok: true; document: DecisionsDocument } | Refusal> {
  const read = await readFileText(workspacePath);
  if (!read.ok) {
    if (read.code === 'not-found') log?.seen(NO_FILE_VERSION, null);
    return read;
  }
  const parsed = parseDecisions(read.text);
  log?.seen(parsed.version, read.text);
  return { ok: true, document: toDecisionsDocument(parsed, read.displayPath) };
}

/**
 * A request body that is a JSON object. A body over the limit is refused with `tooLarge` set: it is
 * answered with refuseOversizedBody (#2161), so the client receives the refusal while it may still be
 * sending.
 */
async function readJsonObject(
  req: http.IncomingMessage,
): Promise<{ ok: true; body: Record<string, unknown> } | (Refusal & { tooLarge?: true })> {
  let body: unknown;
  try {
    body = await parseJsonBody(req, MAX_RULE_BODY_BYTES);
  } catch (err) {
    const refused = refusal('invalid-request', `The request body could not be read: ${(err as Error).message}.`);
    return err instanceof BodyTooLargeError ? { ...refused, tooLarge: true } : refused;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return refusal('invalid-request', 'The request body must be a JSON object.');
  }
  return { ok: true, body: body as Record<string, unknown> };
}

/** A request body naming an item, or a request, by its `id` (see {@link readJsonObject}). */
async function readRequestBody(
  req: http.IncomingMessage,
): Promise<{ ok: true; id: string; body: Record<string, unknown> } | (Refusal & { tooLarge?: true })> {
  const read = await readJsonObject(req);
  if (!read.ok) return read;
  const { id } = read.body;
  if (typeof id !== 'string' || id === '') return refusal('invalid-request', '"id" must be a non-empty string.');
  return { ok: true, id, body: read.body };
}

/** Validate a ruling request's shape; the splice checks its content. */
function readRuling(id: string, { fingerprint, word, comment }: Record<string, unknown>): { ok: true; ruling: RulingRequest } | Refusal {
  if (typeof fingerprint !== 'string' || fingerprint === '') return refusal('invalid-request', '"fingerprint" must be a non-empty string.');
  if (word !== undefined && typeof word !== 'string') return refusal('invalid-request', '"word" must be a string when present.');
  if (comment !== undefined && typeof comment !== 'string') return refusal('invalid-request', '"comment" must be a string when present.');
  return { ok: true, ruling: { id, fingerprint, word, comment } };
}

/** GET …/api/decisions — the configured file, parsed, with the questions and answers on its items and the stuck terminals. */
export async function handleDecisionsGet(
  res: http.ServerResponse,
  workspacePath: string,
  threads: ThreadReader,
  stuck: StuckReader,
): Promise<void> {
  const read = await readDocument(workspacePath, threads);
  if (!read.ok) return sendRefusal(res, read);
  send(res, 200, { ok: true, document: await documentForPage(read.document, threads, stuck) });
}

function isImagePath(file: string): boolean {
  return DECISIONS_IMAGE_EXTENSIONS.has(path.extname(file).slice(1).toLowerCase());
}

/** The image's canonical path, inside the workspace and of a type served, or why not. */
async function locateImage(workspacePath: string, requested: string): Promise<{ ok: true; canonicalPath: string } | Refusal> {
  const notAnImage = (what: string) =>
    refusal('not-an-image', `${what} is not a ${[...DECISIONS_IMAGE_EXTENSIONS].join(', ')} image, so it was not read.`);
  if (!isImagePath(requested)) return notAnImage(requested);
  const located = await locate(workspacePath);
  if (!located.ok) return located;
  const root = await fsp.realpath(workspacePath);
  // Relative to the decisions file, as any markdown viewer reads it; `/` is the workspace root.
  const target = requested.startsWith('/')
    ? path.join(root, requested)
    : path.resolve(root, path.dirname(located.displayPath), requested);
  const outside = refusal('outside-workspace', `The image ${requested} is outside the workspace, so it was not read.`);
  // Checked before the path touches the disk, so nothing outside the workspace is even probed.
  if (!isInside(root, target)) return outside;
  let canonicalPath: string;
  try {
    canonicalPath = await fsp.realpath(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return refusal('not-found', `There is no image at ${requested}.`);
    throw err;
  }
  if (!isInside(root, canonicalPath)) return outside;
  if (!isImagePath(canonicalPath)) return notAnImage(`${requested} (a link to ${path.relative(root, canonicalPath)})`);
  return { ok: true, canonicalPath };
}

/**
 * GET …/api/decisions/image?path=<path> — one image an item's markdown references (#1938). The
 * only decisions route that takes a path from the request, so it fails closed: a relative path
 * resolves against the decisions file's directory and a `/`-rooted one against the workspace
 * root; the file served must sit inside the workspace with symlinks followed, have an image
 * extension (the link's and its target's), and be at most {@link MAX_DECISIONS_IMAGE_BYTES}.
 */
export async function handleDecisionsImage(res: http.ServerResponse, workspacePath: string, requested: string | null): Promise<void> {
  if (!requested || requested.includes('\0')) {
    return sendRefusal(res, refusal('invalid-request', '"path" must be a non-empty path.'));
  }
  const located = await locateImage(workspacePath, requested);
  if (!located.ok) return sendRefusal(res, located);
  const notFound = refusal('not-found', `There is no image file at ${requested}.`);
  let bytes: Buffer;
  try {
    const stat = await fsp.stat(located.canonicalPath);
    if (!stat.isFile()) return sendRefusal(res, notFound);
    if (stat.size > MAX_DECISIONS_IMAGE_BYTES) {
      return sendRefusal(res, refusal(
        'image-too-large',
        `The image ${requested} is ${stat.size} bytes, over the ${MAX_DECISIONS_IMAGE_BYTES}-byte limit, so it was not read.`,
      ));
    }
    bytes = await fsp.readFile(located.canonicalPath);
  } catch (err) {
    // The file may go between being located and being read; that is not-found, as in readBytes.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return sendRefusal(res, notFound);
    throw err;
  }
  // Tower's own `Cache-Control: no-store` stands: the architect may replace an image at any time.
  res.writeHead(200, workspaceFileHeaders(located.canonicalPath, bytes.length));
  res.end(bytes);
}

/**
 * How a route that records something refuses: logged (never the text it was sent), then answered. A
 * body over the limit is refused as {@link refuseOversizedBody} does.
 */
function refuser(req: http.IncomingMessage, res: http.ServerResponse, log: DecisionsLog, what: 'ruling' | 'question' | 'answer' | 'request' | 'Done' | 'Track' | 'Follow' | 'Put on ice' | 'Bring back') {
  return ({ tooLarge, ...refused }: Refusal & { tooLarge?: true }, id?: string): void => {
    log('WARN', `Attention ${what} refused${id ? ` for ${id}` : ''} (${refused.code}): ${refused.message}`);
    if (tooLarge) refuseOversizedBody(req, res, refused, DECISIONS_REFUSAL_STATUS[refused.code]);
    else sendRefusal(res, refused);
  };
}

/**
 * POST …/api/decisions/rule — splice the owner's ruling into the configured file, then
 * `notify` the hub architect of it. The notice is sent only after the file is replaced,
 * and its failure is logged without touching the response: the file is the source of truth.
 */
export async function handleDecisionsRule(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  workspacePath: string,
  log: DecisionsLog,
  notify: RulingNotifier,
  threads: ThreadReader,
  stuck: StuckReader,
  inbox?: IceInbox,
): Promise<void> {
  const refuse = refuser(req, res, log, 'ruling');

  const request = await readRequestBody(req);
  if (!request.ok) return refuse(request);
  const read = readRuling(request.id, request.body);
  if (!read.ok) return refuse(read, request.id);
  const { ruling } = read;
  const located = await locate(workspacePath);
  if (!located.ok) return refuse(located, ruling.id);
  const { canonicalPath, displayPath } = located;

  const outcome = await decisionsWriteQueue.run(canonicalPath, async (): Promise<{ ok: true; text: string } | Refusal> => {
    const bytes = await readBytes(canonicalPath, displayPath);
    if (!Buffer.isBuffer(bytes)) return bytes;
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) {
      return refusal('not-utf8', `${displayPath} is not valid UTF-8; writing a ruling would alter bytes the tab cannot read, so nothing was written.`);
    }
    const spliced = spliceRuling(text, ruling);
    if (!spliced.ok) return spliced;
    try {
      await writeFileAtomic(canonicalPath, spliced.text);
    } catch (err) {
      return refusal('write-failed', `${displayPath} could not be written (${(err as Error).message}); the file is unchanged.`);
    }
    return spliced;
  });
  if (!outcome.ok) return refuse(outcome, ruling.id);

  log('INFO', `Attention ruling written for ${ruling.id} into ${displayPath}`);
  const written = parseDecisions(outcome.text);
  // Spec 2496: an item answered while on ice comes off it, and its architect is told, before the log records the
  // ruling: the log would end its time on ice too, and tell nobody.
  // The ruling is already in the file, so a failure here must not fail the press: the item still comes off
  // ice, with no line, and the loss is said loudly.
  let offIce: { saved: SavedIceLine[] } | null = null;
  if (inbox) {
    const off = { workspacePath: threads.workspacePath, itemId: ruling.id };
    try {
      offIce = saveIceLines(threads, inbox, (save) => endAnswered(threads.db, { ...off, now: Date.now() }, save));
    } catch (err) {
      log('ERROR', `Attention ruling for ${ruling.id} was written, but its OFF ICE line could not be saved, so its architect is not told it came off ice: ${(err as Error).message}`);
      try {
        endAnswered(threads.db, { ...off, now: Date.now() }, () => {});
      } catch (endErr) {
        log('ERROR', `Attention ruling for ${ruling.id} was written, but its time on ice could not be ended here (the log ends it with the ruling): ${(endErr as Error).message}`);
      }
    }
  }
  threads.log?.ruled(written.version, outcome.text, ruling.id);
  send(res, 200, { ok: true, document: await documentForPage(toDecisionsDocument(written, displayPath), threads, stuck) });
  if (offIce && inbox) await offerIceLines(offIce.saved, inbox, log);

  try {
    await notify(rulingNotice(ruling));
  } catch (err) {
    log('WARN', `Attention ruling for ${ruling.id} was written, but the hub architect was not told: ${(err as Error).message}`);
  }
}

/** A question or an answer as stored: a lone surrogate, which SQLite would replace, is replaced first. */
function storedText(text: string): string {
  return Buffer.from(text, 'utf8').toString('utf8');
}

function tooLong(what: string, text: string): Refusal | null {
  if (text.length <= MAX_THREAD_TEXT_LENGTH) return null;
  return refusal('text-too-long', `The ${what} is ${text.length} characters; the limit is ${MAX_THREAD_TEXT_LENGTH}.`);
}

/** Validate a question's request. */
function readAsk(id: string, { question, requestId }: Record<string, unknown>): { ok: true; ask: DecisionsAskRequest } | Refusal {
  if (typeof question !== 'string') return refusal('invalid-request', '"question" must be a string.');
  if (typeof requestId !== 'string' || requestId === '' || requestId.length > MAX_REQUEST_ID_LENGTH) {
    return refusal('invalid-request', `"requestId" must be a string of 1 to ${MAX_REQUEST_ID_LENGTH} characters.`);
  }
  if (isEmptyText(question)) return refusal('empty-question', 'Write a question first.');
  return tooLong('question', question) ?? { ok: true, ask: { id, question: storedText(question), requestId } };
}

/** Validate an answer's request. */
function readAnswer(id: string, { number, answer, from }: Record<string, unknown>): { ok: true; answered: DecisionsAnswerRequest } | Refusal {
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
    return refusal('invalid-request', '"number" must be the number of one of the item\'s questions.');
  }
  if (typeof answer !== 'string') return refusal('invalid-request', '"answer" must be a string.');
  if (typeof from !== 'string' || from === '') return refusal('invalid-request', '"from" must name the architect answering.');
  if (isEmptyText(answer)) return refusal('empty-answer', 'The answer is empty.');
  return tooLong('answer', answer) ?? { ok: true, answered: { id, number, answer: storedText(answer), from } };
}

/** Spec 2269: validate a new request's or a reply's body. `id` is absent for a new request. */
function readRequest({ id, text, requestId }: Record<string, unknown>): { ok: true; request: DecisionsRequestBody } | Refusal {
  if (id !== undefined && (typeof id !== 'string' || id === '')) {
    return refusal('invalid-request', '"id" must name a request when present.');
  }
  if (typeof text !== 'string') return refusal('invalid-request', '"text" must be a string.');
  if (typeof requestId !== 'string' || requestId === '' || requestId.length > MAX_REQUEST_ID_LENGTH) {
    return refusal('invalid-request', `"requestId" must be a string of 1 to ${MAX_REQUEST_ID_LENGTH} characters.`);
  }
  if (isEmptyText(text)) return refusal('empty-question', id === undefined ? 'Write a request first.' : 'Write a reply first.');
  const over = tooLong(id === undefined ? 'request' : 'reply', text);
  return over ?? { ok: true, request: { ...(id !== undefined && { id }), text: storedText(text), requestId } };
}

/** The one item `id` names under `## Open`, or why there is none. `lost` says what was not done. */
function openItem(document: DecisionsDocument, id: string, lost: string): { ok: true; item: DecisionItem } | Refusal {
  const matches = document.items.filter((item) => item.id === id);
  if (matches.length === 0) return refusal('heading-missing', `Item ${id} is closed (it is not under ## Open), so ${lost}.`);
  if (matches.length > 1) return refusal('heading-duplicate', `Item ${id} appears ${matches.length} times in ## Open, so ${lost}; the ids must differ first.`);
  return { ok: true, item: matches[0] };
}

/**
 * POST …/api/decisions/ask — record the owner's question on an item and send it to the item's
 * architect (Spec 2209). The question and its message are saved together; the message is delivered
 * after the response, since that takes over a second, and a failure to deliver leaves it held.
 */
export async function handleDecisionsAsk(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  workspacePath: string,
  log: DecisionsLog,
  threads: ThreadPorts,
  stuck: StuckReader,
): Promise<void> {
  const refuse = refuser(req, res, log, 'question');
  const lost = 'the question was not sent';

  const request = await readRequestBody(req);
  if (!request.ok) return refuse(request);
  const asked = readAsk(request.id, request.body);
  if (!asked.ok) return refuse(asked, request.id);
  const { id, question: text, requestId } = asked.ask;
  if (isFollowupId(id)) {
    return refuse(refusal('invalid-request', 'A follow-up takes a reply from its own thread, not a question on an item.'), id);
  }
  if (isRequestId(id)) {
    return refuse(refusal('invalid-request', `${id} is a request, not an item: a reply on it is sent from its own card, so ${lost}.`), id);
  }
  const read = await readDocument(workspacePath, threads);
  if (!read.ok) return refuse(read, id);

  const press = { workspacePath: threads.workspacePath, itemId: id, text, requestId };
  const respond = async (): Promise<void> => send(res, 200, { ok: true, document: await documentForPage(read.document, threads, stuck) });
  const reused = (): void => refuse(refusal('invalid-request', `This request id was already used for another question, so ${lost}.`), id);
  // A repeated press is answered first: the item may have closed since the press it repeats.
  const before = askedBefore(threads.db, press);
  if (before === 'same') return respond();
  if (before === 'different') return reused();

  const found = openItem(read.document, id, lost);
  if (!found.ok) return refuse(found, id);
  const { item } = found;
  if (item.currentRuling !== '') return refuse(refusal('already-ruled', `Item ${id} already has your word under it, so ${lost}.`), id);
  const to = questionRecipient(id, threads.architects());
  if (to === null) return refuse(refusal('no-recipient', `${nobodyToAsk(id)}, so ${lost}.`), id);
  const messageOf = (number: number): string => questionMessage({ id, number, title: item.question, text });
  // Measured at the widest number a question can carry, so the message sent is never longer.
  const overLimit = messageLimitError(messageOf(Number.MAX_SAFE_INTEGER));
  if (overLimit) return refuse(refusal('text-too-long', overLimit), id);

  const result = recordQuestion(threads.db, { ...press, to }, (number, messageId) => threads.saveMessage(to, messageOf(number), messageId));
  if (!result.recorded) return result.before === 'same' ? respond() : reused();
  log('INFO', `Attention question ${id} #${result.number} recorded for ${to}`);
  await respond();

  try {
    await threads.deliverMessage(to, result.messageId);
  } catch (err) {
    log('WARN', `Attention question ${id} #${result.number} was recorded, but could not be offered to ${to}: ${(err as Error).message}`);
  }
}

/** POST …/api/decisions/answer — record an architect's answer to one of an open item's questions (Spec 2209). */
export async function handleDecisionsAnswer(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  workspacePath: string,
  log: DecisionsLog,
  threads: ThreadReader,
  stuck: StuckReader,
): Promise<void> {
  const refuse = refuser(req, res, log, 'answer');
  const lost = 'the answer was not recorded';

  const request = await readRequestBody(req);
  if (!request.ok) return refuse(request);
  if (isFollowupId(request.id)) return answerFollowup(req, res, threads, request.id, request.body, refuse);
  const parsed = readAnswer(request.id, request.body);
  if (!parsed.ok) return refuse(parsed, request.id);
  const { id, number, answer, from } = parsed.answered;
  if (!threads.architects().includes(from)) {
    return refuse(refusal('not-an-architect', `No architect named '${from}' is registered in this workspace, so ${lost}.`), id);
  }
  if (isRequestId(id)) return answerRequest(res, log, threads, parsed.answered);
  const read = await readDocument(workspacePath, threads);
  if (!read.ok) return refuse(read, id);
  const found = openItem(read.document, id, lost);
  if (!found.ok) return refuse(found, id);

  const outcome = recordAnswer(threads.db, { workspacePath: threads.workspacePath, itemId: id, number, from, text: answer });
  if (outcome === 'question-unknown') return refuse(refusal('question-unknown', `Item ${id} has no question #${number}, so ${lost}.`), id);
  log('INFO', `Attention answer to ${id} #${number} from ${from} ${outcome === 'already' ? 'was already recorded' : 'recorded'}`);
  send(res, 200, { ok: true, document: await documentForPage(read.document, threads, stuck) });
}

/**
 * Spec 2269: record an architect's answer on a request, which needs no decisions file, and answer
 * with the request's thread. An ended request takes no answer.
 */
function answerRequest(res: http.ServerResponse, log: DecisionsLog, threads: ThreadReader, answered: DecisionsAnswerRequest): void {
  const { id, number, answer, from } = answered;
  const lost = 'the answer was not recorded';
  const refuse = (refused: Refusal): void => {
    log('WARN', `Attention answer refused for ${id} (${refused.code}): ${refused.message}`);
    sendRefusal(res, refused);
  };
  const outcome = recordAnswer(threads.db, { workspacePath: threads.workspacePath, itemId: id, number, from, text: answer });
  if (outcome === 'request-unknown') return refuse(refusal('request-unknown', `There is no request ${id} in this workspace, so ${lost}.`));
  if (outcome === 'request-done') return refuse(refusal('request-done', `The owner ended request ${id}, so ${lost}; no answer is needed.`));
  if (outcome === 'question-unknown') return refuse(refusal('question-unknown', `Request ${id} has no question #${number}, so ${lost}.`));
  log('INFO', `Attention answer to ${id} #${number} from ${from} ${outcome === 'already' ? 'was already recorded' : 'recorded'}`);
  const thread = requestThread(threads, id);
  // The answer was just recorded on this thread, inside this workspace's table: it cannot be missing.
  if (thread === null) throw new Error(`request ${id} has no thread after an answer was recorded on it`);
  send(res, 200, { ok: true, thread });
}

/**
 * GET …/api/decisions/thread?id= — one item's questions and answers (Spec 2209): those in the file
 * while it is open, then those Tower recorded, which it keeps when the item closes.
 */
export async function handleDecisionsThread(
  res: http.ServerResponse,
  workspacePath: string,
  id: string | null,
  threads: ThreadReader,
): Promise<void> {
  if (!id) return sendRefusal(res, refusal('invalid-request', '"id" must name an item.'));
  if (isFollowupId(id)) {
    const thread = followupThread(threads, id);
    return thread === null ? sendRefusal(res, followupRefusal(id, 'unknown')) : send(res, 200, { ok: true, thread });
  }
  if (isRequestId(id)) {
    // Spec 2269: a request's thread is all in the database; `open` until the owner ends it.
    const thread = requestThread(threads, id);
    if (thread === null) return sendRefusal(res, refusal('request-unknown', `There is no request ${id} in this workspace.`));
    return send(res, 200, { ok: true, thread });
  }
  const read = await readDocument(workspacePath, threads);
  // With no file, no item is open; what was recorded is still there to show.
  if (!read.ok && read.code !== 'not-found') return sendRefusal(res, read);
  const item = read.ok ? read.document.items.find((candidate) => candidate.id === id) : undefined;
  const recorded = recordedEntries(threads.db, readThreads(threads.db, threads.workspacePath, [id]).get(id) ?? []);
  const ice = itemIcePeriods(threads, id);
  if (!item && recorded.length === 0 && ice.ice === undefined) {
    return sendRefusal(res, refusal('heading-missing', `There is no open item ${id}, and no question was ever asked on one of that id.`));
  }
  send(res, 200, { ok: true, thread: { id, open: item !== undefined, qa: [...(item?.qa ?? []), ...recorded], ...ice } });
}

// --- History (Spec 2338) ---

const HISTORY_PARAMETERS: ReadonlySet<string> = new Set(['q', 'topic']);

/** History's parameters: `q` or `topic`, or neither; each at most once; nothing else. */
function readHistoryParameters(params: URLSearchParams): { ok: true; q: string; topic: string | null } | Refusal {
  for (const name of new Set(params.keys())) {
    if (!HISTORY_PARAMETERS.has(name)) return refusal('invalid-request', `"${name}" is not a parameter of History.`);
    if (params.getAll(name).length > 1) return refusal('invalid-request', `"${name}" must be given at most once.`);
  }
  const q = params.get('q');
  const topic = params.get('topic');
  if (q !== null && topic !== null) return refusal('invalid-request', 'Give "q" or "topic", not both.');
  if (topic === '') return refusal('invalid-request', '"topic" must name a topic.');
  if (q !== null && q.length > DECISIONS_HISTORY_QUERY_MAX) {
    return refusal('invalid-request', `"q" is at most ${DECISIONS_HISTORY_QUERY_MAX} characters.`);
  }
  return { ok: true, q: q ?? '', topic };
}

/**
 * GET …/api/decisions/history?q= — what ended on this workspace's page, newest first, at most fifty,
 * with or without a search; GET …/history?topic= — one of those, opened (Spec 2338). Read-only: the
 * parameters are checked before the file is read, the file is located and contained as GET
 * …/api/decisions does, and nothing is written or told to the log. Only the workspace's own topics,
 * by its exact key, are answered.
 */
export async function handleDecisionsHistory(
  res: http.ServerResponse,
  workspacePath: string,
  params: URLSearchParams,
  threads: Pick<ThreadReader, 'db' | 'workspacePath'>,
): Promise<void> {
  const asked = readHistoryParameters(params);
  if (!asked.ok) return sendRefusal(res, asked);
  const read = await readFileText(workspacePath);
  if (!read.ok) return sendRefusal(res, read);
  const file: HistoryFile = { ruledMarkdown: parseDecisions(read.text).ruledMarkdown, zone: fileZoneOf(read.text) };
  if (asked.topic === null) {
    const { topics, more } = readHistory(threads.db, threads.workspacePath, file, asked.q);
    return send(res, 200, { ok: true, topics, more });
  }
  const topic = readHistoryCard(threads.db, threads.workspacePath, file, asked.topic);
  if (topic === null) return sendRefusal(res, refusal('not-found', "This topic is not in this workspace's history."));
  send(res, 200, { ok: true, topic });
}

// --- Requests (Spec 2269) ---

/** GET …/api/decisions/requests — the workspace's requests, open and tracked, oldest first. Reads no decisions file. */
export function handleRequestsGet(res: http.ServerResponse, threads: ThreadReader): void {
  send(res, 200, { ok: true, requests: recordedTracking(threads) });
}

/**
 * POST …/api/decisions/requests — the owner's new request to `main` (no `id`), or a reply on request
 * `id`. The words and their message are saved together, and the message is offered after the
 * response, as a question's is. A repeated press is answered first, even after Done: it records and
 * sends nothing more.
 */
export async function handleRequestsPost(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: DecisionsLog,
  threads: ThreadPorts,
): Promise<void> {
  const refuse = refuser(req, res, log, 'request');
  const read = await readJsonObject(req);
  if (!read.ok) return refuse(read);
  const parsed = readRequest(read.body);
  if (!parsed.ok) return refuse(parsed, typeof read.body.id === 'string' ? read.body.id : undefined);
  const { id, text, requestId } = parsed.request;
  const lost = id === undefined ? 'the request was not sent' : 'the reply was not sent';
  if (id !== undefined && isFollowupId(id)) return replyOnFollowup(res, log, refuse, threads, id, text, requestId);
  if (id !== undefined && !isRequestId(id)) {
    return refuse(refusal('invalid-request', `${id} is not a request, so ${lost}; a question on an item is asked on the item.`), id);
  }

  const respond = (requested: string): void => send(res, 200, { ok: true, id: requested, requests: recordedTracking(threads) });
  const reused = (): void => refuse(refusal('invalid-request', `This request id was already used for other words, so ${lost}.`), id);
  const notOpen = (status: 'request-done' | 'request-unknown', request: string): void => status === 'request-done'
    ? refuse(refusal('request-done', `You ended request ${request}, so ${lost}.`), request)
    : refuse(refusal('request-unknown', `There is no request ${request} in this workspace, so ${lost}.`), request);
  const workspacePath = threads.workspacePath;
  // A repeated press is answered first: `main` may have gone, or the request ended, since the press it repeats.
  if (id === undefined) {
    const before = requestedBefore(threads.db, { workspacePath, text, requestId });
    if (before.before === 'same') return respond(before.id);
    if (before.before === 'different') return reused();
  } else {
    const before = askedBefore(threads.db, { workspacePath, itemId: id, text, requestId });
    if (before === 'same') return respond(id);
    if (before === 'different') return reused();
    // An ended or unknown request is refused as such before the recipient is looked for (Spec 2269).
    const status = requestStatus(threads.db, workspacePath, id);
    if (status !== 'open') return notOpen(status, id);
  }

  const to = DEFAULT_ARCHITECT_NAME;
  if (!threads.architects().includes(to)) {
    return refuse(refusal('no-recipient', `${to} is not an architect in this workspace, so ${lost}.`), id);
  }
  // Measured at the longest message these words can make: a new request's id has one length and is
  // number 1; a reply's number may grow.
  const longest = id === undefined
    ? requestMessage({ id: `${REQUEST_ID_PREFIX}00000000`, number: 1, text })
    : requestMessage({ id, number: Number.MAX_SAFE_INTEGER, text });
  const overLimit = messageLimitError(longest);
  if (overLimit) return refuse(refusal('text-too-long', overLimit), id);

  let recorded: { id: string; number: number; messageId: string };
  if (id === undefined) {
    const result = recordRequest(threads.db, { workspacePath, to, text, requestId }, (made, messageId) =>
      threads.saveMessage(to, requestMessage({ id: made, number: 1, text }), messageId));
    if (!result.recorded) return result.before === 'same' ? respond(result.id) : reused();
    recorded = result;
  } else {
    const result = recordRequestReply(threads.db, { workspacePath, itemId: id, to, text, requestId }, (number, messageId) =>
      threads.saveMessage(to, requestMessage({ id, number, text }), messageId));
    if (!result.recorded) {
      if ('refused' in result) return notOpen(result.refused, id);
      return result.before === 'same' ? respond(id) : reused();
    }
    recorded = { id, ...result };
  }
  log('INFO', `Attention request ${recorded.id} #${recorded.number} recorded for ${to}`);
  respond(recorded.id);

  try {
    await threads.deliverMessage(to, recorded.messageId);
  } catch (err) {
    log('WARN', `Attention request ${recorded.id} #${recorded.number} was recorded, but could not be offered to ${to}: ${(err as Error).message}`);
  }
}

/**
 * POST …/api/decisions/requests/done — the owner ends request `id`. When it is newly ended while
 * `main` still owes its latest answer, `main` is then sent one line saying so, after the response;
 * that notice is best-effort, and a failure to save or offer it is logged and never undoes the Done.
 * When the owner had tracked it, the Machine Manager's line is saved with the Done, both or neither
 * (Spec 2299), since it would otherwise go on following a request that is over.
 */
export async function handleRequestsDone(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: DecisionsLog,
  threads: ThreadPorts,
): Promise<void> {
  const refuse = refuser(req, res, log, 'Done');
  const read = await readRequestBody(req);
  if (!read.ok) return refuse(read);
  const { id } = read;
  if (isFollowupId(id)) return ownerEndsFollowup(res, log, refuse, threads, id);
  if (!isRequestId(id)) return refuse(refusal('invalid-request', `${id} is not a request, so nothing was ended.`), id);
  const managerMessageId = randomUUID();
  let managerTold = false;
  const { outcome, owed } = recordRequestDone(threads.db, threads.workspacePath, id, Date.now(), (firstWords) => {
    threads.manager.save(trackedDoneNotice(threads, id, firstWords), managerMessageId);
    managerTold = true;
  });
  if (outcome === 'request-unknown') return refuse(refusal('request-unknown', `There is no request ${id} in this workspace, so nothing was ended.`), id);
  log('INFO', `Attention request ${id} ${outcome === 'already' ? 'was already ended' : 'ended'}`);
  send(res, 200, { ok: true, id, requests: recordedTracking(threads) });

  // `main` first: its line is not saved yet, and the Machine Manager's is.
  if (owed) await tellMainOfDone(id, log, threads);
  if (managerTold) await offerToManager(id, managerMessageId, log, threads);
}

/** Tell `main`, which still owed request `id` an answer, that the owner ended it. Best-effort: a failure is logged. */
async function tellMainOfDone(id: string, log: DecisionsLog, threads: ThreadPorts): Promise<void> {
  const to = DEFAULT_ARCHITECT_NAME;
  if (!threads.architects().includes(to)) {
    log('WARN', `Attention request ${id} was ended while waiting for ${to}, who is not registered, so ${to} was not told.`);
    return;
  }
  try {
    const messageId = randomUUID();
    threads.saveMessage(to, requestDoneNotice(id), messageId);
    await threads.deliverMessage(to, messageId);
  } catch (err) {
    log('WARN', `Attention request ${id} was ended, but ${to} could not be told: ${(err as Error).message}`);
  }
}

/** Offer the Machine Manager a saved line about request `id`. A failure is logged: the line stays in its inbox. */
async function offerToManager(id: string, messageId: string, log: DecisionsLog, threads: ThreadPorts): Promise<void> {
  try {
    await threads.manager.deliver(messageId);
  } catch (err) {
    log('WARN', `The line about Attention request ${id} was saved, but could not be offered to the Machine Manager: ${(err as Error).message}`);
  }
}

/**
 * POST …/api/decisions/requests/track — the owner tracks request `id` (Spec 2299): it is set aside
 * until an architect answers it again, and the Machine Manager is told to follow it. The mark and its
 * line are saved together, so a line that cannot be saved fails the press; it is offered after the
 * response. A press that covers no more answers than an earlier one records and sends nothing.
 */
export async function handleRequestsTrack(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: DecisionsLog,
  threads: ThreadPorts,
): Promise<void> {
  const refuse = refuser(req, res, log, 'Track');
  const read = await readRequestBody(req);
  if (!read.ok) return refuse(read);
  const { id, body: { answers } } = read;
  const lost = 'nothing was tracked';
  if (!isRequestId(id)) return refuse(refusal('invalid-request', `${id} is not a request, so ${lost}.`), id);
  if (answers !== undefined && !isWholeNumber(answers)) {
    return refuse(refusal('invalid-request', `"answers" must be a whole number from 0 when present, so ${lost}.`), id);
  }
  const messageId = randomUUID();
  const outcome = recordRequestTracked(threads.db, { workspacePath: threads.workspacePath, id, answers }, (firstWords) =>
    threads.manager.save(trackNotice(threads, id, firstWords), messageId));
  if (outcome === 'request-unknown') return refuse(refusal('request-unknown', `There is no request ${id} in this workspace, so ${lost}.`), id);
  if (outcome === 'request-done') return refuse(refusal('request-done', `You ended request ${id}, so ${lost}.`), id);
  if (outcome === 'answers-unknown') return refuse(refusal('invalid-request', `Request ${id} has fewer than ${answers} answers, so ${lost}.`), id);
  log('INFO', `Attention request ${id} ${outcome === 'already' ? 'was already tracked' : 'tracked'}`);
  send(res, 200, { ok: true, id, requests: recordedTracking(threads) });
  if (outcome === 'recorded') await offerToManager(id, messageId, log, threads);
}

// --- Ice (Spec 2496) ---

/** The inbox the ice lines go through: the owner's, as a question from the tab. */
export type IceInbox = Pick<ThreadPorts, 'saveMessage' | 'deliverMessage'>;

/** A line saved for an architect, to offer after the response. */
interface SavedIceLine {
  to: string;
  messageId: string;
}

/**
 * Run `write` with a save that puts each architect's lines in the inbox inside its transaction; what it
 * returned, and the lines saved. An item with no architect to tell is put on ice all the same.
 */
function saveIceLines<T>(threads: ThreadReader, inbox: IceInbox, write: (save: (events: readonly IceEvent[]) => void) => T): { result: T; saved: SavedIceLine[] } {
  const saved: SavedIceLine[] = [];
  const architects = threads.architects();
  const result = write((events) => {
    for (const [to, message] of iceMessages(events, (id) => questionRecipient(id, architects))) {
      const messageId = randomUUID();
      inbox.saveMessage(to, message, messageId);
      saved.push({ to, messageId });
    }
  });
  return { result, saved };
}

async function offerIceLines(saved: readonly SavedIceLine[], inbox: IceInbox, log: DecisionsLog): Promise<void> {
  for (const { to, messageId } of saved) {
    try {
      await inbox.deliverMessage(to, messageId);
    } catch (err) {
      log('WARN', `An Attention ice line was saved, but could not be offered to ${to}: ${(err as Error).message}`);
    }
  }
}

/** An ice body's ids: one or more distinct ids of items, never a request's or a follow-up's. */
function readIceIds({ ids }: Record<string, unknown>, lost: string): { ok: true; ids: string[] } | Refusal {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string' && id !== '')) {
    return refusal('invalid-request', `"ids" must be a list of one or more item ids, so ${lost}.`);
  }
  if (new Set(ids).size !== ids.length) return refusal('invalid-request', `"ids" names an item more than once, so ${lost}.`);
  const reserved = (ids as string[]).find((id) => isRequestId(id) || isFollowupId(id));
  if (reserved !== undefined) return refusal('invalid-request', `${reserved} is not an item, so ${lost}.`);
  return { ok: true, ids: ids as string[] };
}

/** An ice body's `until`: absent for "until the owner says", else an ISO-8601 instant with its zone, on a day the calendar has. */
function readIceUntil({ until }: Record<string, unknown>, lost: string): { ok: true; until: number | null } | Refusal {
  if (until === undefined) return { ok: true, until: null };
  const at = typeof until === 'string' ? parseInstant(until) : null;
  if (at === null) return refusal('invalid-request', `"until" must be an ISO-8601 instant with its zone when present, so ${lost}.`);
  return { ok: true, until: at };
}

/**
 * POST …/api/decisions/ice — the owner puts open items on ice (Spec 2496): parked, not answered, until
 * `until` or until they say. All or none: an id that is not one open item waiting on them, or that Tower has
 * not yet recorded, refuses the whole press. The records and their architects' lines are saved together; the
 * lines are offered after the response. An item already on ice is left as it is.
 */
export async function handleDecisionsIce(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  workspacePath: string,
  log: DecisionsLog,
  threads: ThreadPorts,
  stuck: StuckReader,
): Promise<void> {
  const refuse = refuser(req, res, log, 'Put on ice');
  const lost = 'nothing was put on ice';
  const body = await readJsonObject(req);
  if (!body.ok) return refuse(body);
  const read = readIceIds(body.body, lost);
  if (!read.ok) return refuse(read);
  const until = readIceUntil(body.body, lost);
  if (!until.ok) return refuse(until);
  const { ids } = read;

  const doc = await readDocument(workspacePath, threads);
  if (!doc.ok) return refuse(doc);
  // Taken after the read, which can wait on the disk, and before the synchronous transaction that uses it:
  // a date that came during the read is refused, and a record whose date came then is claimed as due.
  const now = Date.now();
  if (until.until !== null && until.until <= now) return refuse(refusal('invalid-request', `"until" must be in the future, so ${lost}.`));
  for (const id of ids) {
    const found = openItem(doc.document, id, lost);
    if (!found.ok) return refuse(found, id);
    if (found.item.currentRuling !== '') return refuse(refusal('already-ruled', `Item ${id} already has your word under it, so ${lost}.`), id);
  }

  const { result, saved } = saveIceLines(threads, threads, (save) =>
    iceItems(threads.db, { workspacePath: threads.workspacePath, ids, until: until.until, now }, save));
  if (!result.ok) {
    return refuse(refusal('item-unsettled', `Item ${result.unsettled} was written moments ago, so ${lost}; press again in a moment.`), result.unsettled);
  }
  const recorded = ids.filter((id) => result.outcomes.get(id) === 'recorded');
  log('INFO', `Attention items put on ice: ${recorded.length === 0 ? 'none new' : recorded.join(', ')}${saved.length === 0 && recorded.length > 0 ? ' (no architect to tell)' : ''}`);
  send(res, 200, { ok: true, document: await documentForPage(doc.document, threads, stuck) });
  await offerIceLines(saved, threads, log);
}

/**
 * POST …/api/decisions/unice — the owner brings items back from ice (Spec 2496). One not on ice is left as
 * it is; each brought back has its architect told, the lines saved with the change and offered after the response.
 */
export async function handleDecisionsUnice(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  workspacePath: string,
  log: DecisionsLog,
  threads: ThreadPorts,
  stuck: StuckReader,
): Promise<void> {
  const refuse = refuser(req, res, log, 'Bring back');
  const lost = 'nothing was brought back';
  const body = await readJsonObject(req);
  if (!body.ok) return refuse(body);
  const read = readIceIds(body.body, lost);
  if (!read.ok) return refuse(read);
  const doc = await readDocument(workspacePath, threads);
  if (!doc.ok) return refuse(doc);

  const { result, saved } = saveIceLines(threads, threads, (save) =>
    uniceItems(threads.db, { workspacePath: threads.workspacePath, ids: read.ids, now: Date.now() }, save));
  log('INFO', `Attention items brought back from ice: ${result.length === 0 ? 'none on ice' : result.join(', ')}`);
  send(res, 200, { ok: true, document: await documentForPage(doc.document, threads, stuck) });
  await offerIceLines(saved, threads, log);
}

/** A whole number from 0 that JSON carries exactly. */
function isWholeNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

// --- Architect-owned follow-ups (Spec 2462) ---

function followupRefusal(id: string, outcome: Exclude<FollowupWrite, 'recorded'>): Refusal {
  if (outcome === 'not-opener') return refusal('not-followup-opener', 'Only the architect who opened the follow-up can post news or end it from the terminal.');
  if (outcome === 'ended') return refusal('followup-ended', `Follow-up ${id} has ended.`);
  // The supplied id need not be a genuine id; do not echo it into a terminal on a miss.
  return refusal('followup-unknown', 'No follow-up with that id exists in this workspace.');
}

function followupArchitect(req: http.IncomingMessage, threads: ThreadReader, from: unknown): from is string {
  return !isOverTunnel(req) && typeof from === 'string' && threads.architects().includes(from);
}

const architectRequired = () => refusal('not-an-architect', 'Run this from a registered architect’s terminal in this workspace.');

/** POST …/api/decisions/followups: no file or owner interaction is needed. */
export async function handleFollowupOpen(req: http.IncomingMessage, res: http.ServerResponse, log: DecisionsLog, threads: ThreadReader): Promise<void> {
  const refuse = refuser(req, res, log, 'Follow');
  const read = await readJsonObject(req);
  if (!read.ok) return refuse(read);
  const { title, owes, due, text, from } = read.body;
  if (!followupArchitect(req, threads, from)) return refuse(architectRequired());
  const heading = typeof title === 'string' ? title.trim() : null;
  const promise = typeof owes === 'string' ? owes.trim() : null;
  if (!isFollowupLine(heading, FOLLOWUP_TITLE_MAX)) return refuse(refusal('invalid-request', `Give a single-line title of 1 to ${FOLLOWUP_TITLE_MAX} characters.`));
  if (!isFollowupLine(promise, FOLLOWUP_OWES_MAX)) return refuse(refusal('invalid-request', `Say what is owed in one line of 1 to ${FOLLOWUP_OWES_MAX} characters.`));
  const dueAt = typeof due === 'string' ? parseInstant(due) : null;
  if (due !== undefined && dueAt === null) return refuse(refusal('invalid-request', 'Use a date and time with an offset or Z, such as 2026-12-18T17:00:00Z.'));
  if (text !== undefined && typeof text !== 'string') return refuse(refusal('invalid-request', 'First text must be a string.'));
  if (typeof text === 'string') {
    if (isEmptyText(text)) return refuse(refusal('empty-answer', 'The first text is empty.'));
    const over = tooLong('first text', text);
    if (over) return refuse(over);
  }
  const id = openFollowup(threads.db, {
    workspacePath: threads.workspacePath, architect: from, title: heading, owes: promise, dueAt,
    ...(text !== undefined && { firstText: storedText(text) }),
  });
  send(res, 200, { ok: true, id });
}

/** The follow-up branch of the existing architect answer route. News does not answer a question. */
function answerFollowup(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  threads: ThreadReader,
  id: string,
  { number, answer, from }: Record<string, unknown>,
  refuse: ReturnType<typeof refuser>,
): void {
  if (!followupArchitect(req, threads, from)) return refuse(architectRequired());
  if (number !== undefined || typeof answer !== 'string') {
    return refuse(refusal('invalid-request', 'Post news with afx attention answer <followup-id> --file <file>, without a question number.'));
  }
  if (isEmptyText(answer)) return refuse(refusal('empty-answer', 'The news is empty.'));
  const over = tooLong('news', answer);
  if (over) return refuse(over);
  const result = addFollowupNews(threads.db, { workspacePath: threads.workspacePath, itemId: id }, from, storedText(answer));
  if (result !== 'recorded') return refuse(followupRefusal(id, result), result === 'unknown' ? undefined : id);
  const thread = followupThread(threads, id);
  if (thread === null) throw new Error('A follow-up was missing after its news was recorded');
  send(res, 200, { ok: true, thread });
}

/** POST …/api/decisions/followups/done: the opener needs no notice of its own action. */
export async function handleFollowupDone(req: http.IncomingMessage, res: http.ServerResponse, log: DecisionsLog, threads: ThreadReader): Promise<void> {
  const refuse = refuser(req, res, log, 'Done');
  const read = await readRequestBody(req);
  if (!read.ok) return refuse(read);
  const { id, body: { from } } = read;
  if (!isFollowupId(id)) return refuse(refusal('invalid-request', 'Name a follow-up to end.'));
  if (!followupArchitect(req, threads, from)) return refuse(architectRequired());
  const result = endFollowup(threads.db, { workspacePath: threads.workspacePath, itemId: id }, { architect: from });
  if (result !== 'recorded' && result !== 'already') return refuse(followupRefusal(id, result));
  send(res, 200, { ok: true, id });
}

/** Store the owner's words and their inbox entry together, then use the request delivery path. */
async function replyOnFollowup(res: http.ServerResponse, log: DecisionsLog, refuse: ReturnType<typeof refuser>, threads: ThreadPorts, id: string, text: string, pressId: string): Promise<void> {
  // Check before recording: the reply may quote the longest multi-byte title.
  const overLimit = messageLimitError(followupReplyMessage(id, '📌'.repeat(FOLLOWUP_TITLE_MAX), text));
  if (overLimit) return refuse(refusal('text-too-long', overLimit), id);
  const messageId = randomUUID();
  let recipient: string | undefined;
  const result = replyToFollowup(
    threads.db, { workspacePath: threads.workspacePath, itemId: id }, { pressId, text },
    (row) => threads.architects().includes(row.architect),
    (row) => {
      threads.saveMessage(row.architect, followupReplyMessage(id, row.title, text), messageId);
      recipient = row.architect;
    },
  );
  if (result === 'press-reused') return refuse(refusal('invalid-request', 'This reply press was already used for other words.'), id);
  if (result === 'no-recipient') return refuse(refusal('no-recipient', 'The architect who opened the follow-up is no longer registered, so the reply was not sent.'), id);
  if (result !== 'recorded' && result !== 'already') return refuse(followupRefusal(id, result), id);
  send(res, 200, { ok: true, id, requests: recordedTracking(threads) });
  if (recipient !== undefined) await offerFollowupMessage(threads, recipient, messageId, log);
}

/** The owner's Done queues one message to the recorded address, even if that name is offline. */
async function ownerEndsFollowup(res: http.ServerResponse, log: DecisionsLog, refuse: ReturnType<typeof refuser>, threads: ThreadPorts, id: string): Promise<void> {
  const messageId = randomUUID();
  let recipient: string | undefined;
  const result = endFollowup(threads.db, { workspacePath: threads.workspacePath, itemId: id }, {
    owner: (row) => {
      threads.saveMessage(row.architect, `DONE ${id}: the owner ended this follow-up.`, messageId);
      recipient = row.architect;
    },
  });
  if (result !== 'recorded' && result !== 'already') return refuse(followupRefusal(id, result), id);
  send(res, 200, { ok: true, id, requests: recordedTracking(threads) });
  if (recipient !== undefined) await offerFollowupMessage(threads, recipient, messageId, log);
}

async function offerFollowupMessage(threads: ThreadPorts, to: string, messageId: string, log: DecisionsLog): Promise<void> {
  try {
    await threads.deliverMessage(to, messageId);
  } catch (err) {
    log('WARN', `A follow-up notice was saved, but could not be offered to ${to}: ${(err as Error).message}`);
  }
}
