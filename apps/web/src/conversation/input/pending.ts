/**
 * The page's own lines, as the record shows them (Spec 2141 detail 4; Spec 2136 R8.8, R8.10; plan
 * phase 5). Pure.
 *
 * A line the page sent is **taken** when the record shows a prompt holding its text, after the newest
 * entry the page held when it was sent, with white space and paste tags aside. It is **queued** while
 * the record shows an enqueue holding it that has not yet become a prompt: the view then draws the
 * page's line, with "Queued", in place of the record's queued item. A line written as a paste also
 * matches Claude Code's placeholder for a paste (`[Pasted text #N …]`), and a placeholder matches the
 * oldest such line not yet matched. A line starting with `/` is also taken when the record shows that
 * command, or when the session changes (as `/clear` does); any other line the session change leaves
 * unmatched is **gone**: it leaves the page's list. Lines match in the order sent, each record entry to
 * one line at most, so two equal lines match two entries. A turn starting does not take a line.
 *
 * A line with images (Spec 2337 R5.2) matches after exactly as many image placeholders as it has images
 * are taken off the start of the recorded text (`[Image #5] [Image #6] text`); a prompt must also hold
 * that many images (an enqueue holds none, only the placeholders). Any other placeholder is text.
 *
 * A line written that the record has not shown for {@link NOT_TAKEN_AFTER_MS}, with no turn started
 * since it was sent, is **not taken yet** (R8.11, plan phase 6): its item says so and offers Press Enter
 * in the terminal ({@link lineDoubt}). Only while the view can tell (Issue #2274): the agent reports its
 * state (so a turn starting would have been seen), and Tower has not found the program's input box
 * without the line. Otherwise the line may have been taken into a record the view does not show, and
 * its item says the view **cannot tell**, with Open terminal instead of Press Enter.
 *
 * A line Codex never recorded, its turn stopped before Codex recorded its prompt, **comes back** into the
 * box of the page that sent it ({@link stoppedLines}; Spec 2414, R5.4): Codex puts nothing back into its
 * own box, so the page's copy is the only one left.
 */

import { PASTE_PLACEHOLDER, leadingImagePlaceholders, lineIsCommand, type ConversationEntry } from '@cluesmith/codev-types';
import type { ConversationModel } from '../model/items.js';
import type { LineProgress } from './lineChannel.js';

/** A line the page sent, with what the page held when it sent it. */
export interface SentLine {
  /** The channel's key for it. */
  key: number;
  /** The text as sent. */
  text: string;
  /**
   * It may be recorded as the program's paste placeholder (`ProgramWords.matchesAsPaste`): Claude Code's
   * line written as a bracketed paste. Never a Codex line, which Codex records as text (Spec 2414, R3.7).
   */
  pasted: boolean;
  /** How many images it carries (Spec 2337). */
  images: number;
  /** The newest entry the page held when it was sent; null when it held none. */
  after: string | null;
  /** The session the page showed when it was sent; null when not known. */
  sessionId: string | null;
}

export type LineSeen =
  | { seen: 'no' }
  /** The record's queued item `itemId` is this line, waiting in Claude Code's queue. */
  | { seen: 'queued'; itemId: string }
  /** The record shows it: as the prompt or command entry `uuid`, or, with null, by a session change. */
  | { seen: 'taken'; uuid: string | null }
  /** The session changed and the record never showed it. */
  | { seen: 'gone' };

const PASTED_TAG = /<\/?pasted_content(?:\s+id="[^"]*")?\s*>/g;

/** A text as lines are compared: paste tags removed, white space runs as one space, trimmed. */
export function comparable(text: string): string {
  return text.replace(PASTED_TAG, ' ').replace(/\s+/gu, ' ').trim();
}

interface Candidate {
  /** Its place in the record. */
  index: number;
  uuid: string;
  kind: 'prompt' | 'queued' | 'slash';
  /** The queued item's id. */
  itemId: string;
  /** Comparable text; for a command, `/name args`. */
  text: string;
  /** How many images the entry holds: none on an enqueue, whatever its text says. */
  images: number;
}

function userText(entry: ConversationEntry | undefined): string {
  if (entry?.type !== 'user') return '';
  let text = '';
  for (const block of entry.message.content) if (block.type === 'text') text += block.text;
  return text;
}

function userImages(entry: ConversationEntry | undefined): number {
  return entry?.type === 'user' ? entry.message.content.filter(block => block.type === 'image').length : 0;
}

/** The record's prompts, commands and queued lines, in record order. */
function candidates(entries: readonly ConversationEntry[], model: ConversationModel): Candidate[] {
  const index = new Map<string, number>();
  entries.forEach((entry, at) => index.set(entry.uuid, at));
  const found: Candidate[] = [];
  for (const item of model.items) {
    const at = index.get(item.uuid);
    if (at === undefined) continue;
    switch (item.kind) {
      case 'prompt':
      case 'message':
        found.push({ index: at, uuid: item.uuid, kind: 'prompt', itemId: item.id, text: comparable(userText(entries[at])), images: userImages(entries[at]) });
        break;
      case 'queued':
        found.push({ index: at, uuid: item.uuid, kind: 'queued', itemId: item.id, text: comparable(item.content), images: 0 });
        break;
      case 'slash':
        if (item.command !== null && item.command.name !== '') {
          const name = item.command.name.startsWith('/') ? item.command.name : `/${item.command.name}`;
          found.push({ index: at, uuid: item.uuid, kind: 'slash', itemId: item.id, text: comparable(`${name} ${item.command.args}`), images: 0 });
        }
        break;
      default:
        break;
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

function matches(line: SentLine, text: string, candidate: Candidate): boolean {
  if (candidate.kind === 'slash') return text.startsWith('/') && candidate.text === text;
  if (line.images > 0 && candidate.kind === 'prompt' && candidate.images !== line.images) return false;
  const own = leadingImagePlaceholders(candidate.text, line.images);
  return own !== null && (own === text || (line.pasted && PASTE_PLACEHOLDER.test(own)));
}

/**
 * What the record shows of each line, by its key. `lines` in the order sent; `entries` and `model`
 * the session's record as the page holds it; `sessionId` the session the page shows now.
 */
export function seeLines(
  lines: readonly SentLine[],
  entries: readonly ConversationEntry[],
  model: ConversationModel,
  sessionId: string | null,
): Map<number, LineSeen> {
  const seen = new Map<number, LineSeen>();
  const found = candidates(entries, model);
  const places = new Map<string, number>();
  entries.forEach((entry, at) => places.set(entry.uuid, at));
  const used = new Set<string>();
  for (const line of lines) {
    const text = comparable(line.text);
    if (line.sessionId !== null && sessionId !== null && line.sessionId !== sessionId) {
      seen.set(line.key, text.startsWith('/') ? { seen: 'taken', uuid: null } : { seen: 'gone' });
      continue;
    }
    const after = line.after === null ? -1 : (places.get(line.after) ?? -1);
    const fresh = (candidate: Candidate) => candidate.index > after && !used.has(candidate.uuid) && matches(line, text, candidate);
    const taken = found.find(candidate => candidate.kind !== 'queued' && fresh(candidate));
    if (taken !== undefined) {
      used.add(taken.uuid);
      seen.set(line.key, { seen: 'taken', uuid: taken.uuid });
      continue;
    }
    const queued = found.find(candidate => candidate.kind === 'queued' && fresh(candidate));
    if (queued !== undefined) {
      used.add(queued.uuid);
      seen.set(line.key, { seen: 'queued', itemId: queued.itemId });
      continue;
    }
    seen.set(line.key, { seen: 'no' });
  }
  return seen;
}

/** How long after `written` a line the record does not show is "not taken yet" (R8.11). */
export const NOT_TAKEN_AFTER_MS = 3_000;

/** The word on such a line, naming the tab's program. */
export function notTakenWord(program: string): string {
  return `${program} has not taken this line yet`;
}

/** The agent's turn as the page saw it: its activity, and when the turn began (`turnStart`, when Tower sends it). */
export interface TurnSeen {
  activity: string | null;
  turnStart: number | null;
}

/**
 * Whether a turn started between `atSend` and `now` (detail 4: it silences "not taken yet"): the
 * reporter's turn start moved on, or, from a Tower that does not send it, the agent began working.
 */
export function turnStartedSince(atSend: TurnSeen, now: TurnSeen): boolean {
  if (now.turnStart !== null && now.turnStart !== atSend.turnStart) return true;
  return atSend.activity !== 'working' && now.activity === 'working';
}

/** The word on a line the view cannot place (Issue #2274), naming the tab's program. */
export function cannotTellWord(program: string): string {
  return `The view cannot tell whether ${program} took this line`;
}

/** What the view says of a line the record does not show: not taken yet, or that it cannot tell. */
export type LineDoubt = 'not-taken' | 'cannot-tell';

/** What the view knows beside the record, for {@link lineDoubt}. */
export interface DoubtFacts {
  /** A turn started since the line was sent ({@link turnStartedSince}). */
  turnStarted: boolean;
  /** The agent reports its state: without it no turn start can be seen. */
  stateKnown: boolean;
  /** Tower found the program's input box does not hold the line (Press Enter refused `not-the-line`). */
  notInBox: boolean;
}

/**
 * R8.11: written at least {@link NOT_TAKEN_AFTER_MS} ago (`writtenAt`, epoch ms; `now` the same clock),
 * the record showing neither its prompt nor its enqueue, and no turn started since it was sent: null
 * otherwise. Then `not-taken` while the view can tell, else `cannot-tell` (Issue #2274).
 */
export function lineDoubt(progress: LineProgress, seen: LineSeen, writtenAt: number | null, now: number, facts: DoubtFacts): LineDoubt | null {
  if (progress !== 'written' || seen.seen !== 'no' || writtenAt === null || now - writtenAt < NOT_TAKEN_AFTER_MS || facts.turnStarted) return null;
  return facts.stateKnown && !facts.notInBox ? 'not-taken' : 'cannot-tell';
}

/** The small word on a line the page drew as sent (D3), or null when the page does not draw it. */
export function lineWord(progress: LineProgress, seen: LineSeen): string | null {
  if (seen.seen === 'taken' || seen.seen === 'gone') return null;
  switch (progress) {
    case 'waiting':
      return 'Waiting to send';
    case 'sending':
      return 'Sending…';
    case 'written':
      return seen.seen === 'queued' ? 'Queued' : 'Sent';
    default:
      return null;
  }
}

/** A line the page sent, as {@link stoppedLines} reads it (Spec 2414, R5.4). */
export interface StoppedCandidate {
  /** The channel's key for it. */
  key: number;
  /** The text as sent. */
  text: string;
  /** Its anchor: the newest entry the page held when it was sent; null when it held none. */
  after: string | null;
  progress: LineProgress;
  /** The agent's activity as served when it was sent; null when the agent reported none. */
  sentWhile: string | null;
  /**
   * The first turn start served since it was sent (epoch ms, the reporter's clock), kept when it came: the
   * served value goes null once the agent is idle. Null while none has been served.
   */
  turnSeen: number | null;
}

/** What the view knows beside the record, for {@link stoppedLines}. */
export interface StoppedFacts {
  /** The agent's activity as served now; null when it reports none. */
  activity: string | null;
  /** The keys of lines that came back before. */
  returned: ReadonlySet<number>;
}

/** What a record entry is to R5.4.5: a prompt, a reply, an interrupt marker, or none of the three. */
type Mark = 'prompt' | 'reply' | 'interrupt' | null;

function markOf(entry: ConversationEntry): Mark {
  switch (entry.type) {
    case 'user':
      // A prompt holds the person's text or images; an entry of tool results alone is a step of the turn.
      return entry.isCompactSummary !== true && entry.message.content.some(block => block.type === 'text' || block.type === 'image') ? 'prompt' : null;
    case 'assistant':
      // Anything the agent wrote, a thought or a tool step as well as text: read broadly, it can only keep a
      // line from coming back.
      return 'reply';
    case 'system':
      return entry.subtype === 'interrupted' ? 'interrupt' : null;
    default:
      return null;
  }
}

/** R5.4.1: its Enter went out, and it is not a command Codex may have run without recording it. */
function writtenWhole(line: StoppedCandidate): boolean {
  return line.progress === 'written' && !lineIsCommand(line.text);
}

/** R5.4.2: the served state showed the agent not working when it was sent. A line written in a turn steers it. */
function sentWhileIdle(line: StoppedCandidate): boolean {
  return line.sentWhile !== null && line.sentWhile !== 'working';
}

/** R5.4.3: it is the only line of this page on its anchor that the record has not shown. */
function aloneOnAnchor(line: StoppedCandidate, lines: readonly StoppedCandidate[], seen: ReadonlyMap<number, LineSeen>): boolean {
  if (seen.get(line.key)?.seen !== 'no') return false;
  const unshown = lines.filter(other => other.after === line.after && (seen.get(other.key)?.seen ?? 'no') === 'no');
  return unshown.length === 1;
}

/** R5.4.4: a turn start was served since it was sent, and the agent is idle now. */
function turnOver(line: StoppedCandidate, facts: StoppedFacts): boolean {
  return line.turnSeen !== null && facts.activity === 'idle';
}

/**
 * R5.4.5: after its anchor, the first entry that is a prompt, a reply or an interrupt marker is an interrupt
 * marker, recorded at or after the turn start seen. A time that does not parse proves nothing.
 */
function interruptedFirst(line: StoppedCandidate, entries: readonly ConversationEntry[]): boolean {
  if (line.turnSeen === null) return false;
  const anchor = line.after === null ? -1 : entries.findIndex(entry => entry.uuid === line.after);
  // An anchor the page no longer holds: what follows it cannot be read.
  if (line.after !== null && anchor === -1) return false;
  for (const entry of entries.slice(anchor + 1)) {
    const mark = markOf(entry);
    if (mark === null) continue;
    if (mark !== 'interrupt') return false;
    const recorded = Date.parse(entry.timestamp);
    return Number.isFinite(recorded) && recorded >= line.turnSeen;
  }
  return false;
}

/** R5.4.6: it has not come back before. */
function notReturned(line: StoppedCandidate, facts: StoppedFacts): boolean {
  return !facts.returned.has(line.key);
}

/**
 * Spec 2414, R5.4: the keys of the page's lines that come back, their turn stopped before Codex recorded
 * them. `lines` are this page's lines in its channel's list, in the order sent; `seen` what the record shows
 * of each ({@link seeLines}); `entries` the session's record as the page holds it. A line comes back when
 * all six conditions hold, and in no other case: one that fails any is left to the rules above.
 */
export function stoppedLines(
  lines: readonly StoppedCandidate[],
  seen: ReadonlyMap<number, LineSeen>,
  entries: readonly ConversationEntry[],
  facts: StoppedFacts,
): number[] {
  return lines
    .filter(line =>
      writtenWhole(line)
      && sentWhileIdle(line)
      && aloneOnAnchor(line, lines, seen)
      && turnOver(line, facts)
      && interruptedFirst(line, entries)
      && notReturned(line, facts))
    .map(line => line.key);
}
