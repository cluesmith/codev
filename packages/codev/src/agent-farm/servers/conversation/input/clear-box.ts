/**
 * Emptying an agent's input box, with the keys a person's Clear it presses (Spec 2141 C4; Spec 2414 R6.2),
 * and seeing that it is empty: shared by Clear it (`keys.ts`), a draft taken into the view (`draft.ts`) and
 * a line cancelled while it attached its images (`deliver-line.ts`, Spec 2337 R4.8).
 *
 * The caller holds the terminal's submit lock and writes the keys, the first in the same synchronous
 * step as the reading that decided on them.
 */

import { BOX_LOOK_INTERVAL_MS, lookForSettledBox, type BoxClock, type BoxSession } from './composer.js';
import type { InputProfile } from './profiles.js';

const CTRL_U = '\x15';
const BACKSPACE = '\x7f';

/** The gap between the keys of one Clear it: a typed line's between its pieces (`LINE_PIECE_GAP_MS`). */
export const CLEAR_KEY_GAP_MS = 15;

/**
 * The most rows one Clear it takes back: its keys stay within a line's writing budget (Spec 2141 detail
 * 7), so a key's hold stays under 2 s. A box drawn taller is left holding text, and the person presses
 * Clear it again.
 */
export const CLEAR_MAX_ROWS = 50;

/**
 * Clear it's keys for a box drawing `rows` rows: the program's lead keys (`input.clearLead`: Codex's
 * Ctrl+E, none for Claude Code), then Ctrl+U, then Backspace and Ctrl+U for each further row.
 */
export function clearKeys(rows: number, input: InputProfile): string[] {
  const keys = [...input.clearLead, CTRL_U];
  for (let row = 1; row < Math.min(rows, CLEAR_MAX_ROWS); row += 1) keys.push(`${BACKSPACE}${CTRL_U}`);
  return keys;
}

/**
 * Whether a settled reading shows the box empty by `until` (on `clock`): looked for until then, since
 * Claude Code may redraw the box after the input settle that follows the last key has passed.
 */
export async function seenEmpty(session: BoxSession, until: number, clock: BoxClock): Promise<boolean> {
  for (;;) {
    const look = await lookForSettledBox(session, until, reading => reading.box === 'empty', clock);
    if (look.settled && look.value) return true;
    if (clock.now() >= until) return false;
    await clock.sleep(BOX_LOOK_INTERVAL_MS);
  }
}
