/**
 * Finding a reply in the mirror's rows (Spec 2136, R6.3, R6.5): pure, rows in, rows out.
 *
 * The rows are the mirror's whole normal buffer, scrollback and screen (`bufferLines`), right-trimmed.
 * The turn's rows are the mark's row and every row below it, or every row when the mark has left the
 * scrollback. A reply starts at a bullet row that is not a label (`contract.ts`) and continues over
 * rows that are empty or indented two spaces, to the first row that is neither. It also ends:
 *
 * - at a tool result's hanging row (`  ⎿ …`);
 * - at a tool call's label or one of Claude Code's own labels drawn with its bullet off, after an
 *   empty row: a running tool's bullet blinks, and in the off frame its label row starts with two
 *   spaces, like a reply's (measured: `read-between` and `permission` captures);
 * - at the mode line under the input box.
 *
 * What leaves this module is reply rows only: the bullet and the indent removed, control characters
 * removed, trailing empty rows dropped. The status line is read for its two facts and nothing else.
 */

import {
  CONTINUATION,
  MODE_LINE,
  REPLY_INDENT,
  RESULT_ROW,
  isLabel,
  isReplyBullet,
  readStatus,
  type StatusFacts,
} from './contract.js';
import { cleanRow } from './hold.js';

/** One reading of a reply's rows. */
export interface ReplyReading {
  /** The buffer line of the reply's bullet, or null when read from the top of the turn's rows. */
  bulletLine: number | null;
  /** The reply's rows: the bullet and the indent removed, control characters removed. */
  rows: string[];
}

/** The buffer lines of every reply bullet in the turn's rows (`rows[turnStart…]`), in order. */
export function replyBullets(rows: readonly string[], turnStart: number): number[] {
  const lines: number[] = [];
  for (let i = Math.max(0, turnStart); i < rows.length; i += 1) {
    if (isReplyBullet(rows[i])) lines.push(i);
  }
  return lines;
}

/** Whether row `i` ends a reply whose rows run down to it (R6.3, and the rules above). */
function endsReply(rows: readonly string[], i: number): boolean {
  const row = rows[i];
  if (row === '') return false;
  if (!CONTINUATION.test(row)) return true;
  if (RESULT_ROW.test(row) || MODE_LINE.test(row)) return true;
  // A label with its bullet off: a running tool's, or a grouped label that has lost its bullet.
  return i > 0 && rows[i - 1] === '' && isLabel(row);
}

/** The reply's rows after its first: up to the row that ends it, trailing empty rows dropped. */
function continuation(rows: readonly string[], from: number): string[] {
  const out: string[] = [];
  for (let i = from; i < rows.length && !endsReply(rows, i); i += 1) {
    out.push(cleanRow(rows[i].slice(REPLY_INDENT)));
  }
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out;
}

/** The reply whose bullet is at `line`. */
export function replyAt(rows: readonly string[], line: number): ReplyReading {
  const first = cleanRow(rows[line].slice(REPLY_INDENT));
  return { bulletLine: line, rows: [first, ...continuation(rows, line + 1)] };
}

/**
 * The reply rows at the top of the turn's rows, for a reply whose bullet has left the mirror (R6.4):
 * empty when the top row is not a reply's continuation.
 */
export function replyFromTop(rows: readonly string[], turnStart: number): ReplyReading {
  return { bulletLine: null, rows: continuation(rows, Math.max(0, turnStart)) };
}

/**
 * The status line's facts (R6.6): from the rows above the input box, the last spinner line. Only
 * whether Claude Code is thinking and the token count ever leave this; nothing else of the line.
 */
export function statusOf(screenRows: readonly string[]): StatusFacts | null {
  return readStatus(screenRows);
}

