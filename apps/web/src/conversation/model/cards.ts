/**
 * Where the cards go among the conversation's rows (Spec 2136, R6, R6.9, R9.9, R10.3).
 *
 * - An open live card is at the end of the conversation: the reply in progress is the newest thing.
 * - A frozen card (`not-recorded`) keeps the place it had when it froze: after the entry that was the
 *   newest then, so the conversation going on below it never moves it. When that entry is no longer
 *   held (a reset's new window), it goes at the end.
 * - The start-up card and the "waiting in the terminal" card follow everything.
 */

import type { ConversationEntry } from '@cluesmith/codev-types';
import type { LiveCardState } from '../streams.js';
import type { ConversationRow } from './items.js';

export type PlacedRow =
  | { type: 'row'; row: ConversationRow }
  | { type: 'live'; card: LiveCardState };

/** The rows with the live cards placed among them, in drawing order. */
export function placeLiveCards(
  rows: readonly ConversationRow[],
  entries: readonly ConversationEntry[],
  cards: readonly LiveCardState[],
): PlacedRow[] {
  const placed: PlacedRow[] = rows.map(row => ({ type: 'row', row }));
  if (cards.length === 0) return placed;
  const position = new Map(entries.map((entry, index) => [entry.uuid, index]));
  const atEnd: PlacedRow[] = [];
  // Frozen cards by the row they follow (-1: before every row), in the order they began.
  const after = new Map<number, PlacedRow[]>();
  for (const card of cards) {
    const entry = card.frozen ? (card.after === null ? -1 : position.get(card.after)) : undefined;
    if (entry === undefined) {
      atEnd.push({ type: 'live', card });
      continue;
    }
    const row = entry === -1 ? -1 : lastRowAtOrBefore(rows, position, entry);
    const list = after.get(row) ?? [];
    list.push({ type: 'live', card });
    after.set(row, list);
  }
  const result: PlacedRow[] = [...(after.get(-1) ?? [])];
  placed.forEach((item, index) => {
    result.push(item);
    result.push(...(after.get(index) ?? []));
  });
  return [...result, ...atEnd];
}

/**
 * The last row drawn from an entry at or before `entry` (a row starts at its item's first entry), or
 * -1. Rows with no entry of their own are passed over: a time line belongs to the item after it.
 */
function lastRowAtOrBefore(rows: readonly ConversationRow[], position: ReadonlyMap<string, number>, entry: number): number {
  let found = -1;
  rows.forEach((row, index) => {
    if (!('uuid' in row)) return;
    const at = position.get(row.uuid);
    if (at !== undefined && at <= entry) found = index;
  });
  return found;
}
