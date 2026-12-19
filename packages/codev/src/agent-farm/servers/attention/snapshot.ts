/**
 * One workspace's Attention list as Tower compares it (Spec 2296): each open item and request, a tracked one
 * included, with its title and a state of short digests and counts, from the same objects the page is
 * served; and its Stuck items (Spec 2294) by their cause and start. Pure.
 *
 * Nothing here uses an instant of the Decisions file: the comparison is given parses that may have been
 * made on another day (`DecisionsReadOptions.anyDay`).
 */

import { createHash } from 'node:crypto';
import type { DecisionItem, DecisionQaEntry, DecisionRequest, DecisionRequests, StuckTerminal } from '@cluesmith/codev-types';
import { oneLine } from '../../utils/one-line.js';
import type { DecisionsFileRead } from '../decisions/parse-cache.js';

/** The longest title kept and told, in characters. */
export const MAX_ATTENTION_TITLE = 120;
/** The longest reason kept for a file that cannot be read, in characters. */
export const MAX_ATTENTION_REASON = 300;

/** What is compared of an item or a request. Stored as JSON in `attention_seen.state`. */
export interface AttentionState {
  /** How many questions (on a request: the owner's words) and answers it has. */
  asked: number;
  answers: number;
  /** Whether it waits on the person now. An item on ice (Spec 2496) does not. */
  waits: boolean;
  /** Spec 2496: since when an item is on ice, in epoch ms; absent when it is not. */
  iced?: number;
  /** A request's latest Track (Spec 2299), in epoch ms; absent when the person never pressed it. */
  tracked?: number;
  /** An item's own text, in the file. Absent on a request. */
  item?: {
    /** What it asks of the owner (`**Kind:**`). */
    kind: string;
    /** A digest of its heading, body, options and kind. */
    text: string;
    /** A digest of the questions and answers written in the file. */
    fileQa: string;
    /** A digest of what is under its `**Your word:**` line; null with nothing there. */
    word: string | null;
  };
}

/** What is compared of a Stuck item (Spec 2294). Stored as JSON in `attention_seen.state`. */
export interface StuckState {
  /** The cause that names it. */
  cause: string;
  /** When that cause began, in epoch ms. */
  since: number;
}

/** What a Stuck item's change carries in `detail`, as JSON: since when, and why when it appeared or its cause changed. */
export interface StuckDetail {
  since: number;
  why?: string;
}

/** A stuck terminal as a person names it: its kind and its agent, as `builder spir-44`. */
export function stuckLabel(terminal: Pick<StuckTerminal, 'kind' | 'agent'>): string {
  return oneLine(`${terminal.kind} ${terminal.agent}`, MAX_ATTENTION_TITLE);
}

/** A Stuck item's state, from #2294's record. Its start is Tower's own ISO time; one that is not is a fault. */
export function stuckState(terminal: Pick<StuckTerminal, 'id' | 'cause' | 'since'>): StuckState {
  const since = Date.parse(terminal.since);
  if (!Number.isFinite(since)) throw new Error(`the Stuck item ${terminal.id} has a start that is not a time: ${terminal.since}`);
  return { cause: terminal.cause, since };
}

/** A Stuck item's change's `detail`, read back. */
export function stuckDetail(detail: string | null): StuckDetail {
  if (detail === null) throw new Error('a Stuck item\'s change has no detail');
  return JSON.parse(detail) as StuckDetail;
}

/** One open item or request. */
export interface AttentionEntry {
  kind: 'item' | 'request';
  id: string;
  title: string;
  state: AttentionState;
  /** What a line about it says, as it is now; not stored. */
  now: {
    /** The first line of its ruling; null with none. */
    word: string | null;
    /** Whether its ruling holds the owner's own words, alone or beside one of its listed words (Issue #2448). */
    ownWords: boolean;
    /** Who gave its last answer; null with none. */
    answeredBy: string | null;
    /** Whether its last question has no answer, so an answer found with it came first. */
    questionLast: boolean;
    /** Whether it is a request set aside in Tracking: its latest Track came after every answer it has. */
    setAside: boolean;
    /** Spec 2496: when an item on ice comes back by itself, as ISO-8601; null until the owner says, or not on ice. */
    iceUntil: string | null;
  };
}

/** Entries, and the counts a first comparison tells: the page's own, duplicates included. */
export interface AttentionEntries {
  entries: AttentionEntry[];
  open: number;
  waiting: number;
}

/** A workspace's Decisions file, as one comparison sees it. */
export type AttentionFile =
  /** It was not the same in the last two reads, so it may be half-written: its items are not compared. */
  | { state: 'unsettled' }
  | { state: 'unreadable'; reason: string }
  /** Read, or there is no file, which holds no items. */
  | { state: 'read'; items: AttentionEntries };

/** One workspace's Attention list. */
export interface AttentionSnapshot {
  file: AttentionFile;
  requests: AttentionEntries;
}

function digest(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex').slice(0, 16);
}

/**
 * What says that two reads of a Decisions file found the same: its items' exact text, with no instant in
 * it. A file that cannot be read is the same whatever its reason says.
 */
export function fileReadDigest(read: DecisionsFileRead): string {
  if (read.open !== null) return digest(read.open.items.map((item) => [item.id, item.fingerprint]));
  return read.hasFile === false ? 'no-file' : 'unreadable';
}

function threadState(qa: readonly DecisionQaEntry[]): Pick<AttentionState, 'asked' | 'answers'> {
  const asked = qa.filter((entry) => entry.kind === 'asked').length;
  return { asked, answers: qa.length - asked };
}

function threadNow(qa: readonly DecisionQaEntry[]): Pick<AttentionEntry['now'], 'answeredBy' | 'questionLast'> {
  const answer = qa.filter((entry) => entry.kind === 'answer').at(-1);
  const question = qa.filter((entry) => entry.kind === 'asked').at(-1);
  return {
    answeredBy: answer === undefined ? null : oneLine(answer.name, MAX_ATTENTION_TITLE),
    questionLast: question !== undefined && !question.answered,
  };
}

/** The first line of a ruling, without the backticks an option word is often written in. */
function rulingWord(ruling: string): string {
  const first = oneLine(ruling.split(/\r\n|\r|\n/)[0], MAX_ATTENTION_TITLE);
  return /^`([^`]+)`$/.exec(first)?.[1] ?? first;
}

/**
 * Whether a ruling holds the owner's own words, alone or beside a word: anything but one of the item's listed words,
 * written plain or in backticks, on a line of its own.
 */
function inOwnWords(ruling: string, options: DecisionItem['options']): boolean {
  const lines = ruling.split(/\r\n|\r|\n/).map((line) => line.trim()).filter((line) => line !== '');
  if (lines.length !== 1) return lines.length > 1;
  const word = /^`([^`]+)`$/.exec(lines[0])?.[1].trim() ?? lines[0];
  return !options.some((option) => option.word === word);
}

/**
 * An instant of an item's time on ice (Spec 2496), from Tower's own record: its ISO time. One that is not is a
 * fault, and fails the workspace's comparison: kept as NaN it would be stored as null and found changed on every
 * tick, and told as no date.
 */
function iceTime(id: string, what: string, at: string): number {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) throw new Error(`item ${id} is on ice with ${what} that is not a time: ${at}`);
  return time;
}

/**
 * The items under one id. Two or more are compared as one: nothing in the file tells them apart. Each carries
 * what the owner has put on ice (Spec 2496), laid over it with its questions and answers; one on ice waits on
 * nobody.
 */
function itemEntry(id: string, same: readonly DecisionItem[]): AttentionEntry {
  const qa = same.flatMap((item) => item.qa);
  const rulings = same.map((item) => item.currentRuling).filter((ruling) => ruling !== '');
  const onIce = same.find((item) => item.onIce)?.onIce ?? null;
  if (onIce?.until != null) iceTime(id, 'an end', onIce.until);
  return {
    kind: 'item',
    id,
    title: oneLine(same[0].question, MAX_ATTENTION_TITLE) || oneLine(id, MAX_ATTENTION_TITLE),
    state: {
      ...threadState(qa),
      waits: same.some((item) => item.currentRuling === '' && !item.onIce),
      ...(onIce === null ? {} : { iced: iceTime(id, 'a start', onIce.since) }),
      item: {
        kind: same[0].kind ?? 'decision',
        text: digest(same.map((item) => [
          item.question,
          item.stamp?.raw ?? null,
          item.kind ?? 'decision',
          item.kindWritten ?? null,
          item.bodyMarkdown,
          item.options.map((option) => [option.word, option.description]),
        ])),
        // An entry Tower recorded has its question's number; only the counts of those can change.
        fileQa: digest(qa
          .filter((entry) => entry.number === undefined)
          .map((entry) => [entry.kind, entry.time, entry.kind === 'answer' ? entry.name : null, entry.markdown])),
        word: rulings.length === 0 ? null : digest(rulings),
      },
    },
    now: {
      word: rulings.length === 0 ? null : rulingWord(rulings[0]),
      ownWords: same.some((item) => inOwnWords(item.currentRuling, item.options)),
      ...threadNow(qa),
      setAside: false,
      iceUntil: onIce?.until ?? null,
    },
  };
}

/** The open items of a workspace's Decisions file, with the questions and answers and the ice laid over them. */
export function itemEntries(items: readonly DecisionItem[]): AttentionEntry[] {
  const byId = new Map<string, DecisionItem[]>();
  for (const item of items) {
    const same = byId.get(item.id);
    if (same) same.push(item);
    else byId.set(item.id, [item]);
  }
  return [...byId].map(([id, same]) => itemEntry(id, same));
}

/** A request's title: the first line of its first words. */
export function requestTitle(request: Pick<DecisionRequest, 'id' | 'qa'>): string {
  const words = request.qa.find((entry) => entry.kind === 'asked')?.markdown ?? '';
  const firstLine = words.split(/\r\n|\r|\n/).find((line) => oneLine(line, MAX_ATTENTION_TITLE) !== '') ?? '';
  return oneLine(firstLine, MAX_ATTENTION_TITLE) || request.id;
}

/**
 * When a request was last tracked, from #2299's record: Tower's own ISO time. One that is not is a fault, and
 * fails the workspace's comparison: kept as NaN it would be stored as null and found changed on every tick.
 */
function trackedTime(id: string, trackedAt: string): number {
  const at = Date.parse(trackedAt);
  if (!Number.isFinite(at)) throw new Error(`request ${id} was tracked at a time that is not one: ${trackedAt}`);
  return at;
}

/**
 * The workspace's requests: those in the person's open list, and (Spec 2299) those set aside in Tracking, which
 * are still open. One set aside waits on nobody: the person put it out of their sight until it is answered.
 */
export function requestEntries(requests: Pick<DecisionRequests, 'open' | 'tracked'>): AttentionEntry[] {
  const entry = (request: DecisionRequest, setAside: boolean): AttentionEntry => ({
    kind: 'request',
    id: request.id,
    title: requestTitle(request),
    state: {
      ...threadState(request.qa),
      waits: !setAside && request.waitingOn === 'owner',
      ...(request.trackedAt === undefined ? {} : { tracked: trackedTime(request.id, request.trackedAt) }),
    },
    now: { word: null, ownWords: false, ...threadNow(request.qa), setAside, iceUntil: null },
  });
  return [...requests.open.map((request) => entry(request, false)), ...(requests.tracked ?? []).map((request) => entry(request, true))];
}
