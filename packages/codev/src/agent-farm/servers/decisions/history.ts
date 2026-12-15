// A workspace's History, read (Spec 2338): what ended on its Attention page, newest first, at most
// fifty, with or without a search, and one topic's card.
//
// A topic is an item that left the open list (`ruled` or `closed`), a request the owner ended, or a
// block of the decisions file's `## Ruled` that the kept log does not hold. Items and requests are
// chosen, named and ordered by the kept log's own functions (`attention-history.ts`), so History lists
// them as `afx attention history` does; which block an item holds is decided by the log's own rule
// (`assignClosingLines`), applied in memory. Everything is read under the workspace's exact key, never
// a removed workspace's that had its path, in one read transaction, and nothing is written.
//
// The search is done here, in JavaScript, over every topic of the workspace: case is folded by
// `toLowerCase`, which SQLite's `lower` and `LIKE` do not do beyond A to Z.

import type Database from 'better-sqlite3';
import {
  DECISIONS_HISTORY_LIMIT,
  DECISIONS_HISTORY_QUERY_MAX,
  isRequestId,
  type DecisionHistoryCard,
  type DecisionHistoryTopic,
  type DecisionItem,
  type AttentionHistoryOutcome,
} from '@cluesmith/codev-types';
import {
  assignClosingLines,
  readClosedEntries,
  readClosedEntry,
  readClosedItemRulings,
  readClosedItemTexts,
  readItemRulings,
  readItemTexts,
  readItemTimes,
  type ItemTimes,
} from '../../db/attention-log.js';
import { readRequests, readRequestTimes, readThreads, readWorkspaceThreads } from '../../db/attention-thread.js';
import { chosenItem, chosenRequest, newestFirst, requestTitle, rulingWordOf } from '../attention-history.js';
import { ruledBlocks, type RuledBlock } from './logged-list.js';
import { parseDecisions, toDecisionsDocument } from './parse.js';
import { recordedEntries, requestOnPage } from './thread.js';

/** What History reads of the workspace's decisions file. */
export interface HistoryFile {
  /** Its `## Ruled` section, as the parser gives it. */
  ruledMarkdown: string;
  /** Its `_Zone: …_`, in which a kept item's stamp is read; null when it has none. */
  zone: string | null;
}

/** History's topics: at most fifty, and whether there were more. */
export interface HistoryAnswer {
  topics: DecisionHistoryTopic[];
  more: boolean;
}

/** A search's words: the text split at whitespace, each lowercased. None for a text of spaces alone. */
export function historyWords(q: string): string[] {
  const trimmed = q.trim();
  return trimmed === '' ? [] : trimmed.split(/\s+/).map((word) => word.toLowerCase());
}

/** A topic, and what a search looks in: everything it is searched by, and its title and id. */
interface Candidate {
  topic: DecisionHistoryTopic;
  searched: () => string[];
  named: string[];
}

/**
 * The workspace's topics, newest first, then its unheld `## Ruled` blocks in the file's order: the
 * first fifty, or, with a search, the first fifty that hold every one of its words. `q` longer than
 * {@link DECISIONS_HISTORY_QUERY_MAX} is the route's to refuse; here it is a caller's mistake.
 */
export function readHistory(db: Database.Database, workspacePath: string, file: HistoryFile, q = ''): HistoryAnswer {
  if (q.length > DECISIONS_HISTORY_QUERY_MAX) throw new Error(`A History search is at most ${DECISIONS_HISTORY_QUERY_MAX} characters`);
  const words = historyWords(q);
  return db.transaction((): HistoryAnswer => {
    const candidates = readCandidates(db, workspacePath, file, words.length > 0);
    const matches = words.length === 0 ? candidates : candidates.filter((candidate) => holdsEvery(candidate.searched(), words));
    const shown = matches.slice(0, DECISIONS_HISTORY_LIMIT);
    return {
      topics: shown.map(({ topic, named }) => (words.length === 0 ? topic : { ...topic, inTitle: holdsEvery(named, words) })),
      more: matches.length > shown.length,
    };
  })();
}

/** Whether the texts, case folded, hold every word between them, each anywhere in one of them. */
function holdsEvery(texts: readonly string[], words: readonly string[]): boolean {
  const folded = texts.join('\n').toLowerCase();
  return words.every((word) => folded.includes(word));
}

const iso = (at: number): string => new Date(at).toISOString();

/** How an item that left the open list ended: an entry of a workspace that is not removed is never anything else. */
function leftOutcome(outcome: AttentionHistoryOutcome): 'ruled' | 'closed' {
  if (outcome === 'ruled' || outcome === 'closed') return outcome;
  throw new Error(`An item that left the open list is ruled or closed, not ${outcome}`);
}

/** Every topic in History's order, kept ones first. What is only searched is read only for a search. */
function readCandidates(db: Database.Database, workspacePath: string, file: HistoryFile, searching: boolean): Candidate[] {
  const kept = [
    ...readItemTimes(db, { workspacePaths: [workspacePath], itemId: null })
      .map((times) => chosenItem(times, null))
      .filter((chosen) => chosen.outcome === 'ruled' || chosen.outcome === 'closed'),
    ...readRequestTimes(db, { workspacePaths: [workspacePath], itemId: null })
      .map((times) => chosenRequest(times, null))
      .filter((chosen) => chosen.outcome === 'ended'),
  ].sort(newestFirst);

  const ruled = ruledHolders(db, workspacePath, file);
  const lastTexts = new Map(readClosedItemTexts(db, workspacePath).map((text) => [text.item, text]));
  const threads = readWorkspaceThreads(db, workspacePath);
  const rulings = new Map<number, string[]>();
  if (searching) {
    for (const { item, text } of readClosedItemRulings(db, workspacePath)) {
      const own = rulings.get(item);
      if (own) own.push(text);
      else rulings.set(item, [text]);
    }
  }
  const threadTexts = (id: string): string[] => (threads.get(id) ?? []).map((row) => row.text);

  const topics = kept.map(({ source, outcome, at }): Candidate => {
    if (source.type === 'request') {
      const id = source.times.itemId;
      const title = requestTitle(id, threads.get(id) ?? []);
      return {
        topic: { key: `request:${id}`, type: 'request', id, title, outcome: 'ended', word: null, at: iso(at), line: null },
        searched: () => [id, title, ...threadTexts(id)],
        named: [title, id],
      };
    }
    const { times } = source;
    const last = lastTexts.get(times.row);
    // An entry is written with its first text, in one transaction.
    if (last === undefined) throw new Error(`Attention log entry ${times.row} has no text`);
    const title = last.title === '' ? times.itemId : last.title;
    const word = rulingWordOf(outcome, times);
    return {
      topic: { key: `item:${times.row}`, type: 'item', id: times.itemId, title, outcome: leftOutcome(outcome), word, at: iso(at), line: null },
      searched: () => [
        times.itemId,
        title,
        word ?? '',
        last.text,
        ...(rulings.get(times.row) ?? []),
        ruled.lineOf(times) ?? '',
        // Spec 2269: an item the file gives a request's id shows no request's thread.
        ...(isRequestId(times.itemId) ? [] : threadTexts(times.itemId)),
      ],
      named: [title, times.itemId],
    };
  });

  const lines = ruled.blocks.flatMap((block, index): Candidate[] => {
    if (ruled.held.has(index)) return [];
    const title = lineTitle(block);
    const id = block.id ?? '';
    return [{
      topic: { key: `line:${index + 1}`, type: 'line', id, title, outcome: null, word: null, at: null, line: block.text },
      searched: () => [block.text],
      named: [title, id],
    }];
  });

  return [...topics, ...lines];
}

/** A list item's marker at the start of a line: `-`, `*`, `+`, or a number and `.` or `)`. */
const LIST_MARKER_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/;

/** A block's title: its first line, its list marker removed. */
function lineTitle(block: RuledBlock): string {
  const first = block.text.split('\n', 1)[0];
  return first.replace(LIST_MARKER_RE, '').trim() || first.trim();
}

/** `## Ruled`'s blocks, which of them the log's closed entries hold, and each entry's. */
interface RuledHolders {
  blocks: RuledBlock[];
  /** The places in `blocks` of the blocks a closed entry holds. */
  held: Set<number>;
  /** An entry's line: the file's block it holds, else the one the log keeps for it. */
  lineOf(times: Pick<ItemTimes, 'row' | 'closingLine'>): string | null;
}

/**
 * Which of `## Ruled`'s blocks the workspace's closed entries hold, by the log's own rule
 * ({@link assignClosingLines}), applied to the file as it is now and written nowhere. With `itemId`,
 * only that id's entries and blocks are looked at, which gives them the same blocks: the rule
 * decides each id apart.
 */
function ruledHolders(db: Database.Database, workspacePath: string, file: HistoryFile, itemId?: string): RuledHolders {
  const blocks = ruledBlocks(file.ruledMarkdown);
  const lines = new Map<string, string[]>();
  const places = new Map<string, number[]>();
  blocks.forEach((block, index) => {
    if (block.id === null || (itemId !== undefined && block.id !== itemId)) return;
    lines.set(block.id, [...(lines.get(block.id) ?? []), block.text]);
    places.set(block.id, [...(places.get(block.id) ?? []), index]);
  });
  const entries = readClosedEntries(db, workspacePath, [...lines.keys()]);
  const itemOf = new Map(entries.map((entry) => [entry.id, entry.item_id]));
  const blockOf = new Map<number, number>();
  for (const [entry, place] of assignClosingLines(entries, lines)) {
    blockOf.set(entry, places.get(itemOf.get(entry)!)![place]);
  }
  return {
    blocks,
    held: new Set(blockOf.values()),
    lineOf: ({ row, closingLine }) => {
      const index = blockOf.get(row);
      return index === undefined ? closingLine : blocks[index].text;
    },
  };
}

/** A topic key that can be opened: `item:<entry>` or `request:<id>`. */
const ITEM_KEY_RE = /^item:([1-9]\d{0,15})$/;
const REQUEST_KEY_PREFIX = 'request:';

/**
 * One topic's card: `item:<n>` only when entry `n` is under `workspacePath` exactly and has left the
 * open list; `request:<id>` only when it is the workspace's request and the owner ended it. Null for
 * any other key, a malformed one included.
 */
export function readHistoryCard(db: Database.Database, workspacePath: string, file: HistoryFile, key: string): DecisionHistoryCard | null {
  return db.transaction((): DecisionHistoryCard | null => {
    const item = ITEM_KEY_RE.exec(key);
    if (item) return itemCard(db, workspacePath, file, key, Number(item[1]));
    if (key.startsWith(REQUEST_KEY_PREFIX)) return requestCard(db, workspacePath, key, key.slice(REQUEST_KEY_PREFIX.length));
    return null;
  })();
}

function itemCard(db: Database.Database, workspacePath: string, file: HistoryFile, key: string, row: number): DecisionHistoryCard | null {
  const times = readClosedEntry(db, workspacePath, row);
  if (times === null) return null;
  const outcome = leftOutcome(chosenItem(times, null).outcome);
  const last = readItemTexts(db, row).at(-1);
  if (last === undefined) throw new Error(`Attention log entry ${row} has no text`);
  // The standing ruling, as `readItemTimes` picks it: the last not lifted.
  const standing = readItemRulings(db, row).filter((ruling) => ruling.lifted_at === null).at(-1);
  const recorded = isRequestId(times.itemId)
    ? []
    : recordedEntries(db, readThreads(db, workspacePath, [times.itemId]).get(times.itemId) ?? []);
  return {
    type: 'item',
    key,
    item: storedItem(last.text, file.zone, row, recorded),
    outcome,
    ruling: standing === undefined
      ? null
      : { word: standing.word, text: standing.text, at: iso(standing.at), route: standing.route },
    closingLine: ruledHolders(db, workspacePath, file, times.itemId).lineOf(times),
    leftAt: iso(times.leftAt!),
  };
}

/**
 * A kept text as the open item it was: parsed under `## Open`, with the file's zone line as it is now
 * for a stamp that names no zone, and its recorded questions and answers after its own. Not writable:
 * it has ended. Its text ends at its word line, so parsed alone it would read as unruled.
 */
function storedItem(text: string, zone: string | null, row: number, recorded: DecisionItem['qa']): DecisionItem {
  const parsed = parseDecisions(`${zone === null ? '' : `_Zone: ${zone}_\n\n`}## Open\n\n${text}\n`);
  // A kept text runs from its heading to the end of its item, so it holds no other heading of level 1 to 3.
  if (parsed.items.length !== 1) throw new Error(`Attention log entry ${row}'s text reads as ${parsed.items.length} items`);
  const [item] = toDecisionsDocument(parsed, '').items;
  return { ...item, writable: false, questionTo: null, qa: [...item.qa, ...recorded] };
}

function requestCard(db: Database.Database, workspacePath: string, key: string, id: string): DecisionHistoryCard | null {
  if (!isRequestId(id)) return null;
  const [times] = readRequestTimes(db, { workspacePaths: [workspacePath], itemId: id });
  if (times === undefined || times.doneAt === null) return null;
  const stored = readRequests(db, workspacePath, { includeDone: true }).find((request) => request.id === id);
  // Its times were read from its rows, in this transaction.
  if (stored === undefined) throw new Error(`Request ${id} has times but no rows`);
  return { type: 'request', key, request: requestOnPage(db, stored), doneAt: iso(times.doneAt) };
}
