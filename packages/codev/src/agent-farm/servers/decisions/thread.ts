// Questions and answers on Attention items (Spec 2209).
//
// The owner asks on an item before ruling on it; the question goes to the architect the item's id
// names, through the inbox, and the architect's answer comes back by `afx attention answer`. Tower
// keeps both in its database (`db/attention-thread.ts`), never in the hub's file, and lays them
// over the parsed file just before sending it to a page. The parser and the ruling's write path
// know nothing of them.
//
// Another Tower's read gets neither (`readMachineDecisions` is sent plain): its paging compares the
// file's own `version`, which the overlay changes.
//
// Spec 2269: the owner's requests to a workspace's `main` architect are threads of the same table under
// a Tower-made id beginning `request.`. The owner's words are their questions, sent the same way, and
// the architect answers them with the same command. They need no decisions file.
//
// Spec 2299: the owner can track a request, which sets it aside until an architect answers it again
// (`db/attention-thread.ts`) and tells the Machine Manager, in one line through its inbox, to follow it.
//
// Spec 2294: the workspace's stuck terminals are laid over the file the same way ({@link withStuck}).
// They are judged as each document is answered, and nothing keeps them.

import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { heldForAgentWords } from '@cluesmith/codev-sdk/hold-verdict';
import { isFollowupId, isRequestId, requestTitleLine, type DecisionItem, type DecisionQaEntry, type DecisionRequest, type DecisionRequests, type DecisionsDocument, type DecisionThread, type IcePeriod, type ItemOnIce, type StuckTerminal } from '@cluesmith/codev-types';
import { activeFollowups, readFollowup } from '../../db/attention-followups.js';
import { iceNow, icePeriods, type IceNow, type IcePeriodRow } from '../../db/attention-ice.js';
import { isRequestDone, readRequests, readThreads, waitsOnOwner, wasDismissed, type StoredRequest } from '../../db/attention-thread.js';
import { getById as getMessage, reportedDetail, reportedReason } from '../../db/mailbox.js';
import type { DbAttentionThread } from '../../db/types.js';
import { shellWord } from '../../../lib/shell-quote.js';
import { normalizeRemoteBody } from '../../peer/contract.js';
import { DEFAULT_ARCHITECT_NAME } from '../../utils/architect-name.js';
import type { AttentionLogPort } from './recorder.js';

/** Longest question or answer accepted, in characters. */
export const MAX_THREAD_TEXT_LENGTH = 10_000;

/** One workspace's questions and answers, and who may be asked there. */
export interface ThreadReader {
  db: Database.Database;
  /** The workspace, as Tower keys its records. */
  workspacePath: string;
  /** The names of the architects registered in it. */
  architects(): readonly string[];
  /** The workspace's name, as Tower shows it (Spec 2269: "Ask <name>'s main architect"). */
  workspaceName(): string;
  /** Spec 2303: where the routes tell what they read and wrote of the file. Tower always gives it; a test may leave it out. */
  log?: AttentionLogPort;
}

/** What asking needs besides: the inbox. */
export interface ThreadPorts extends ThreadReader {
  /** Save the owner's message for an architect under this id; called inside the transaction that records its question. */
  saveMessage(to: string, message: string, messageId: string): void;
  /** Offer a saved message to its recipient. */
  deliverMessage(to: string, messageId: string): Promise<void>;
  /** Spec 2299: the Machine Manager's inbox, which takes a line whether or not one is running. */
  manager: {
    /** The name this workspace is addressed by, as `afx workspace list` prints it, or null when it has none. */
    addressName(): string | null;
    /** Save the owner's line under this id; called inside the transaction that records what it tells of. */
    save(message: string, messageId: string): void;
    /** Offer a saved line. */
    deliver(messageId: string): Promise<void>;
  };
}

/** The architect a question on the item `id` goes to: the one it names, else the hub, else null. */
export function questionRecipient(id: string, architects: readonly string[]): string | null {
  const named = /^(.+)-\d+$/.exec(id)?.[1];
  if (named !== undefined && architects.includes(named)) return named;
  return architects.includes(DEFAULT_ARCHITECT_NAME) ? DEFAULT_ARCHITECT_NAME : null;
}

/**
 * Why nobody can be asked about the item `id` ({@link questionRecipient} gave null): neither the
 * architect its id names nor the hub is an architect in the workspace. The page words it the same way.
 */
export function nobodyToAsk(id: string): string {
  const named = /^(.+)-\d+$/.exec(id)?.[1];
  return named === undefined || named === DEFAULT_ARCHITECT_NAME
    ? `${DEFAULT_ARCHITECT_NAME} is not an architect in this workspace`
    : `Neither ${named}, whose item this is, nor ${DEFAULT_ARCHITECT_NAME} is an architect in this workspace`;
}

/** Whether a text holds nothing a reader would see, so that it cannot be asked or answered. */
export function isEmptyText(text: string): boolean {
  return normalizeRemoteBody(text).trim() === '';
}

/**
 * A question as the architect's terminal receives it: what it is about, the owner's words, and the
 * command that answers it. The owner's words have control characters removed and `> ` before every
 * line, so nothing pasted into a question can end the message or pass for part of it. The id in the
 * command is a shell word ({@link shellWord}), so an id holding `$(…)`, a backtick or `;` stays text.
 */
export function questionMessage(question: { id: string; number: number; title: string; text: string }): string {
  const { id, number, title, text } = question;
  const heading = normalizeRemoteBody(`QUESTION ${id} #${number}: ${title}`).replace(/\n/g, ' ');
  const quoted = normalizeRemoteBody(text).trim().split('\n').map((line) => `> ${line}`).join('\n');
  // The id comes from the hub's file, which nothing constrains: quoted, it is one word to any shell.
  return `${heading}\n${quoted}\n\nAnswer it on the item, in plain words: afx attention answer ${shellWord(id)} ${number} --file <file>`;
}

/**
 * Spec 2269: one of the owner's words on a request as `main`'s terminal receives it. Quoted as a
 * question's are, and ending with the command that answers it. The first carries a line on how the
 * answer reaches the owner and how to ask back; a reply instead names the command that prints the
 * whole thread.
 */
export function requestMessage(request: { id: string; number: number; text: string }): string {
  const { id, number, text } = request;
  const word = shellWord(id);
  const heading = number === 1
    ? `REQUEST ${id} #1 from the owner`
    : `REQUEST ${id} #${number}, the owner's reply (afx attention show ${word} prints the thread)`;
  const quoted = normalizeRemoteBody(text).trim().split('\n').map((line) => `> ${line}`).join('\n');
  const hint = number === 1
    ? 'Your answer shows in the owner\'s thread on the Attention page; to ask the owner something, ask it in your answer.\n'
    : '';
  return `${normalizeRemoteBody(heading).replace(/\n/g, ' ')}\n${quoted}\n\n${hint}Answer it in plain words: afx attention answer ${word} ${number} --file <file>`;
}

/** Spec 2269: the one line `main` is sent when the owner ends a request that still waits for its answer. */
export function requestDoneNotice(id: string): string {
  return `DONE ${id}: the owner ended this request; no answer is needed.`;
}

/** The workspace a line to the Machine Manager is about. */
type LineWorkspace = Pick<ThreadPorts, 'workspacePath' | 'workspaceName' | 'manager'>;

/** Longest title a line to the Machine Manager carries, in characters (code points). */
const MAX_LINE_TITLE_LENGTH = 120;

/**
 * Which request a line to the Machine Manager is about: its id, its workspace by the name it is
 * addressed by (its directory's where it has none), and its title from the owner's first words, with
 * control characters removed and cut when long.
 */
function requestInWorkspace(workspace: LineWorkspace, id: string, firstWords: string): string {
  const title = [...(requestTitleLine(normalizeRemoteBody(firstWords)) ?? id)];
  const shown = title.length > MAX_LINE_TITLE_LENGTH ? `${title.slice(0, MAX_LINE_TITLE_LENGTH).join('')}…` : title.join('');
  return `${id} in ${workspace.manager.addressName() ?? workspace.workspaceName()}, "${shown}"`;
}

/** One line, whatever a path or name in it holds. */
const oneLine = (text: string): string => normalizeRemoteBody(text).replace(/\n/g, ' ');

/**
 * Spec 2299: the line the Machine Manager is sent when the owner tracks a request. It ends with the
 * command that prints the thread, which runs as printed from any directory: the workspace by its
 * address name, or its full path where it has none, each a shell word.
 */
export function trackNotice(workspace: LineWorkspace, id: string, firstWords: string): string {
  const named = shellWord(workspace.manager.addressName() ?? workspace.workspacePath);
  return oneLine(
    `TRACK ${requestInWorkspace(workspace, id, firstWords)}: the owner wants to keep an eye on what happens next, so follow it and tell them. `
    + `Its thread: afx attention show ${shellWord(id)} --workspace ${named}`,
  );
}

/** Spec 2299: the line the Machine Manager is sent when the owner ends a request they had tracked. */
export function trackedDoneNotice(workspace: LineWorkspace, id: string, firstWords: string): string {
  return oneLine(`DONE ${requestInWorkspace(workspace, id, firstWords)}: the owner ended this request, so stop following it.`);
}

/**
 * Spec 2269: the workspace's requests as a page reads them, oldest first, and whom a new one goes to:
 * `main`, or nobody when no architect of that name is registered. Those the owner set aside are
 * `tracked`, the rest `open` (Spec 2299).
 */
export function recordedRequests(reader: ThreadReader): DecisionRequests {
  const requests = readRequests(reader.db, reader.workspacePath);
  const onPage = (request: StoredRequest): DecisionRequest => requestOnPage(reader.db, request);
  return {
    to: reader.architects().includes(DEFAULT_ARCHITECT_NAME) ? DEFAULT_ARCHITECT_NAME : null,
    workspaceName: reader.workspaceName(),
    open: requests.filter((request) => !request.setAside).map(onPage),
    tracked: requests.filter((request) => request.setAside).map(onPage),
  };
}

/** These follow-ups are the workspace page's Tracking data, not part of either request bucket. */
export function recordedTracking(reader: ThreadReader): DecisionRequests {
  const requests = recordedRequests(reader);
  const followups = activeFollowups(reader.db, reader.workspacePath);
  return followups.length === 0 ? requests : { ...requests, followups };
}

export function followupThread(reader: ThreadReader, id: string): DecisionThread | null {
  const followup = readFollowup(reader.db, { workspacePath: reader.workspacePath, itemId: id });
  return followup === null ? null : { id, open: followup.endedAt === null, qa: [], followup };
}

export function followupReplyMessage(id: string, title: string, text: string): string {
  const quoted = normalizeRemoteBody(text).trim().split('\n').map((line) => `> ${line}`).join('\n');
  return `REPLY ${id}: ${title}\n${quoted}\n\nPost news: afx attention answer ${shellWord(id)} --file <file>`;
}

/** A stored request as a page reads it; History's card of an ended one too (Spec 2338). */
export function requestOnPage(db: Database.Database, request: StoredRequest): DecisionRequest {
  return {
    id: request.id,
    qa: recordedEntries(db, request.rows),
    waitingOn: waitsOnOwner(db, request) ? 'owner' : 'architect',
    ...(request.trackedAt === null ? {} : { trackedAt: new Date(request.trackedAt).toISOString() }),
  };
}

/** Spec 2269: request `id`'s whole thread, open or ended, or null when the workspace has no such request. */
export function requestThread(reader: ThreadReader, id: string): DecisionThread | null {
  const rows = readThreads(reader.db, reader.workspacePath, [id]).get(id);
  if (rows === undefined) return null;
  return { id, open: !isRequestDone(reader.db, reader.workspacePath, id), qa: recordedEntries(reader.db, rows) };
}

/** What became of a question's message to `agent`. */
function deliveryOf(db: Database.Database, agent: string, messageId: string): Pick<Extract<DecisionQaEntry, { kind: 'asked' }>, 'delivery' | 'deliveryReason'> {
  const message = getMessage(db, messageId);
  if (wasDismissed(message)) return { delivery: 'dismissed' };
  // The inbox forgets a message 30 days after it is settled: the question still waits for its answer.
  if (message === null || message.status === 'delivered') return { delivery: 'delivered' };
  const reason = reportedReason(message);
  return reason === null ? { delivery: 'held' } : { delivery: 'held', deliveryReason: heldForAgentWords(agent, reason, reportedDetail(message)) };
}

/** A recorded entry's time, written out so that a page which knows no instants reads it. */
function recordedTime(at: number): { time: string; instant: string } {
  const instant = new Date(at).toISOString();
  return { time: `${instant.slice(0, 10)} ${instant.slice(11, 16)} UTC`, instant };
}

/**
 * One item's recorded questions and answers, as the page reads them. A question's latest answer,
 * the last recorded, whoever gave it, is its answer; each earlier one is marked `superseded`
 * (Issue #2248). Nothing is removed: the record stays whole.
 */
export function recordedEntries(db: Database.Database, rows: readonly DbAttentionThread[]): DecisionQaEntry[] {
  const latestAnswer = new Map<number, number>();
  for (const row of rows) {
    if (row.kind === 'answer' && row.id > (latestAnswer.get(row.number) ?? -Infinity)) latestAnswer.set(row.number, row.id);
  }
  return rows.map((row): DecisionQaEntry => {
    const common = { number: row.number, ...recordedTime(row.at), markdown: row.text };
    if (row.kind === 'answer') {
      return { kind: 'answer', name: row.agent, ...common, ...(latestAnswer.get(row.number) === row.id ? {} : { superseded: true }) };
    }
    // The table's CHECK gives every question its message.
    return { kind: 'asked', ...common, to: row.agent, answered: latestAnswer.has(row.number), ...deliveryOf(db, row.agent, row.message_id!) };
  });
}

/** Whether an item's id names it alone, so a question on it has one place to go and to be shown. */
function hasOwnId(item: DecisionItem): boolean {
  return item.id !== '' && !item.problems.includes('duplicate-id');
}

function versionOf(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex');
}

/**
 * A document's items with their recorded questions and answers, and who each may ask; its `version`
 * covers them. The document given is left as it is: Tower hands one parse to several readers. Each
 * item keeps its `fingerprint`, the hash of its text in the file, which a ruling is checked against.
 * The machine read lays this over each workspace's open section, whose requests it carries beside it.
 */
export function withItemThreads<T extends Pick<DecisionsDocument, 'version' | 'items'>>(document: T, reader: ThreadReader): T {
  const architects = reader.architects();
  // Spec 2496: what the owner has put on ice, as of now; an item with a word under its line never is.
  const ice = iceNow(reader.db, reader.workspacePath, Date.now());
  // Spec 2269: an id beginning `request.` is kept for requests. An item the file gives one takes no
  // question and shows no request's thread, so an item and a request never share one.
  const reserved = (id: string) => isRequestId(id) || isFollowupId(id);
  const threads = readThreads(reader.db, reader.workspacePath, document.items.map((item) => item.id).filter((id) => !reserved(id)));
  const added = document.items.map((item) => (reserved(item.id)
    ? { questionTo: null, recorded: [] }
    : {
        questionTo: hasOwnId(item) ? questionRecipient(item.id, architects) : null,
        recorded: recordedEntries(reader.db, threads.get(item.id) ?? []),
        onIce: item.currentRuling === '' ? itemOnIce(ice.get(item.id)) : null,
      }));
  return {
    ...document,
    items: document.items.map((item, i) => ({ ...item, questionTo: added[i].questionTo, qa: [...item.qa, ...added[i].recorded], onIce: added[i].onIce })),
    version: versionOf([document.version, added]),
  };
}

/** Spec 2496: a time on ice as the reads carry it; null for none. */
export function itemOnIce(ice: IceNow | undefined): ItemOnIce | null {
  return ice === undefined ? null : { since: new Date(ice.since).toISOString(), until: ice.until === null ? null : new Date(ice.until).toISOString() };
}

/** Spec 2496: an item's times on ice, as `show` reads them; absent with none. */
export function itemIcePeriods(reader: ThreadReader, id: string): { ice?: IcePeriod[] } {
  const periods = icePeriods(reader.db, reader.workspacePath, id);
  return periods.length === 0 ? {} : { ice: periods.map(icePeriod) };
}

/** Spec 2496: one stored time on ice, as the wire carries it. */
export function icePeriod(row: IcePeriodRow): IcePeriod {
  const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
  return { since: iso(row.since)!, until: iso(row.until), endedAt: iso(row.endedAt), endedBy: row.endedBy };
}

/**
 * A workspace's document as its page reads it: {@link withItemThreads}, and the workspace's open
 * requests (Spec 2269), which its `version` covers too, so a poll sees a new request, an answer and
 * a Done.
 */
export function withThreads(document: DecisionsDocument, reader: ThreadReader): DecisionsDocument {
  const threaded = withItemThreads(document, reader);
  const requests = recordedTracking(reader);
  return { ...threaded, requests, version: versionOf([threaded.version, requests]) };
}

/** Spec 2294: the workspace's stuck terminals as they are now, oldest first. */
export type StuckReader = () => Promise<StuckTerminal[]>;

/** A document with the workspace's stuck terminals, which its `version` covers: a poll sees one come and go. */
export function withStuck(document: DecisionsDocument, stuck: StuckTerminal[]): DecisionsDocument {
  return { ...document, stuck, version: versionOf([document.version, stuck]) };
}

/** A workspace's document as its page reads it: {@link withThreads}, and its stuck terminals now. */
export async function documentForPage(document: DecisionsDocument, reader: ThreadReader, stuck: StuckReader): Promise<DecisionsDocument> {
  return withStuck(withThreads(document, reader), await stuck());
}
