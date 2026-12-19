/**
 * The conversation view's keys (Spec 2141 C2–C4, details 5, 6 and 9; Spec 2136 R7.2, R7.3, R8.11):
 * Stop (`escape`), Press Enter (`enter`) and Clear it (`clear-composer`).
 *
 * Each is one `'operator'` hold of the terminal's submit lock (`holdSessionToRead`), the holder kind
 * `afx interrupt`'s Esc takes: it waits at most {@link LINE_LOCK_WAIT_MS} for what is ahead, a line
 * included, and another operator waits for it in full. Inside the hold it looks for a settled reading of
 * the program's box (read by the session's input profile, Spec 2414) for at most {@link BOX_LOOK_MS}, and
 * decides and writes the first key **in the same
 * synchronous step as that reading** (`lookForSettledBox`), so a turn that ends, a dialog that opens or
 * a box that changes while the key waited is part of what it decides on ({@link decideKey}):
 *
 * - `escape`: Esc alone, with no Enter, only while the screen shows Claude Code working (C3, detail 9):
 *   its status line or "esc to interrupt" over an empty box, or an ask's dialog. Never into a screen
 *   only a person answers (C2), never at an idle Claude Code (twice, Esc opens its rewind list), and
 *   never while its box holds text: Claude Code then draws no sign of working (measured), so the screen
 *   cannot say whether Esc would stop a turn or act on that text.
 * - `enter`: Enter, only when the box holds this connection's last line: its text, white space aside,
 *   or Claude Code's placeholder for a paste when the line was written as one (C4), after exactly as
 *   many image placeholders as the line had images (Spec 2337 R5.7; `holdsLine`). A box whose text
 *   cannot be matched to the line (scrolled out of the box) is not that line.
 * - `clear-composer`: only when the box holds text: Ctrl+U, then Backspace and Ctrl+U for each further
 *   row the box draws (Ctrl+U takes back one row of the box; measured on the handed-back prompt). An
 *   empty box after that is the person's to check: the next line is refused while text is left.
 *
 * Codex (Spec 2414, R5, R6): Stop is decided as above, on its own signs. It shows itself working by
 * "esc to interrupt", in its `Working` row above the box or in the footer under it, with the box empty or
 * holding text, and Esc stops the turn either way and leaves the text (M4). So a Codex box holding text
 * with no such sign is idle, and Stop is refused `not-working` there, not `box-holds-text` (R5.2;
 * `workingShownWithText`). No Codex reading is an ask, so its approval dialog, where Esc answers "No",
 * reads as no box and refuses Stop (R5.3). Clear it presses Ctrl+E before Claude Code's keys, since Codex
 * can leave the cursor at the text's start (M2), and only with the cursor on the box's last row: one a
 * person moved up into the text is refused (`caret-not-at-end`).
 *
 * After a Stop that was written, {@link watchHandBack} reads the box for {@link STOP_WATCH_MS}, outside
 * the hold, until it holds text: Claude Code hands a prompt stopped before any output back to its box
 * (R7.3). Tower never clears that box by itself. Codex hands nothing back (M4), so its profile runs no
 * such watch (`handBack`; `line-channel.ts`).
 *
 * A Stop pressed while this connection's own line is attaching its images never comes here: it cancels
 * that line instead, with no Esc (Spec 2337 R4.8; `line-channel.ts`, `deliver-line.ts`).
 */

import { STOP_WATCH_MS, type InputKey, type KeyRefusal, type KeyStatus } from '@cluesmith/codev-types';
import { LINE_LOCK_WAIT_MS, holdSessionToRead } from '../../session-submit.js';
import { CLEAR_KEY_GAP_MS, clearKeys } from './clear-box.js';
import type { InputProfile } from './profiles.js';
import { BOX_LOOK_INTERVAL_MS, BOX_LOOK_MS, holdsLine, lookForSettledBox, readBox, realBoxClock, type BoxClock, type LastLine, type SettledBox } from './composer.js';
import type { LineSession } from './deliver-line.js';

export { holdsLine, type LastLine };

/** The keys Tower presses for the view in this step; `shift-tab` (step 3's) is refused before this. */
export type PressedKey = Exclude<InputKey, 'shift-tab'>;

const ESC = '\x1b';
const ENTER = '\r';

/** What a reading decides for a key: the keys to write, in order, or why nothing is written. */
export type KeyDecision = { keys: string[] } | { refusal: KeyRefusal };

/** What a settled reading decides for `key` (C2–C4), pure; `input` is the program's input profile. */
export function decideKey(key: PressedKey, reading: SettledBox, last: LastLine | null, input: InputProfile): KeyDecision {
  switch (key) {
    case 'escape':
      if (reading.box === 'none') return reading.ask ? { keys: [ESC] } : { refusal: 'no-box' };
      // Text and no sign of working: Claude Code's screen cannot tell (it hides the sign then); Codex's is idle (R5.2).
      if (!reading.working) return { refusal: reading.box === 'text' && !input.workingShownWithText ? 'box-holds-text' : 'not-working' };
      return { keys: [ESC] };
    case 'enter':
      if (reading.box === 'none') return { refusal: 'no-box' };
      if (reading.box === 'text' && last !== null && holdsLine(reading.text, last, input)) return { keys: [ENTER] };
      return { refusal: 'not-the-line' };
    case 'clear-composer':
      if (reading.box === 'none') return { refusal: 'no-box' };
      if (reading.box === 'empty') return { refusal: 'box-empty' };
      // The lead key moves the cursor to its row's end only (R6.2): above the last row, text after it would be left.
      if (input.clearNeedsLastRow && !reading.caretOnLastRow) return { refusal: 'caret-not-at-end' };
      return { keys: clearKeys(reading.text.split('\n').length, input) };
  }
}

/** What a key came to: its status, and with `not-ready` what refused it. */
export interface KeyOutcome {
  status: KeyStatus;
  refusal?: KeyRefusal;
}

export interface PressKeyOptions {
  /** Time and sleep for the lock's wait, the look and the keys' pacing; real ones by default. */
  clock?: BoxClock;
}

/** Inside the hold: the reading's refusal, or the first key written and the rest to follow. */
type Started = KeyOutcome | { status: 'started'; rest: string[] };

/**
 * Press `key` in the session's terminal for the view, as one `'operator'` hold of the lock. `last` is
 * the connection's last line written (null when none). Answers `busy` when the lock was not free in
 * {@link LINE_LOCK_WAIT_MS} or no settled reading came in {@link BOX_LOOK_MS}; `not-ready` with what
 * refused it; `not-writable` when a key could not be written; `written` when every key was.
 */
export async function pressKey(session: LineSession, key: PressedKey, last: LastLine | null, options: PressKeyOptions = {}): Promise<KeyOutcome> {
  const clock = options.clock ?? realBoxClock;
  const held = await holdSessionToRead(session.id, 'operator', async (): Promise<KeyOutcome> => {
    const look = await lookForSettledBox(
      session,
      clock.now() + BOX_LOOK_MS,
      (reading): Started => {
        const decision = decideKey(key, reading, last, session.input);
        if ('refusal' in decision) return { status: 'not-ready', refusal: decision.refusal };
        if (!session.writable || !session.write(decision.keys[0])) return { status: 'not-writable' };
        return { status: 'started', rest: decision.keys.slice(1) };
      },
      clock,
    );
    if (!look.settled) return { status: 'busy' };
    if (look.value.status !== 'started') return look.value;
    for (const rest of look.value.rest) {
      await clock.sleep(CLEAR_KEY_GAP_MS);
      if (!session.write(rest)) return { status: 'not-writable' };
    }
    return { status: 'written' };
  }, { waitMs: LINE_LOCK_WAIT_MS, clock });
  if (held.status === 'busy') return { status: 'busy' };
  // The lock is released. Enter sent a line and Clear it emptied the box: the owner's typing, which may
  // have exposed a clean prompt for held mail. A Stop is not typing.
  if (held.value.status === 'written' && key !== 'escape') session.lineTyped();
  return held.value;
}

/** What the box came to hold after a Stop (R7.3). */
export interface HandBack {
  composerBusy: true;
  /** That text is the connection's last line. */
  handedBack: boolean;
}

export interface WatchHandBackOptions {
  clock?: BoxClock;
  /** Stop watching early: the connection closed. */
  stopped?: () => boolean;
}

/**
 * After a Stop was written: read the box every {@link BOX_LOOK_INTERVAL_MS} for {@link STOP_WATCH_MS}
 * (settled readings only, no lock: it writes nothing) until it holds text. Null when it never did.
 */
export async function watchHandBack(session: LineSession, last: LastLine | null, options: WatchHandBackOptions = {}): Promise<HandBack | null> {
  const clock = options.clock ?? realBoxClock;
  const until = clock.now() + STOP_WATCH_MS;
  for (;;) {
    if (options.stopped?.() === true) return null;
    const reading = readBox(session, clock.now());
    if (reading.settled && reading.box === 'text') {
      return { composerBusy: true, handedBack: last !== null && holdsLine(reading.text, last, session.input) };
    }
    const left = until - clock.now();
    if (left <= 0) return null;
    await clock.sleep(Math.min(BOX_LOOK_INTERVAL_MS, left));
  }
}
