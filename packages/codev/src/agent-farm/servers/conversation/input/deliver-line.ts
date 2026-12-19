/**
 * Writing a line from the conversation view into an agent's input box (Spec 2141; R8.6 as amended by C1
 * and details 7, 8 and 11; Spec 2414 R3 for Codex). Written for Claude Code; what differs for Codex is
 * the session's input profile (`profiles.ts`): how its box is read, that every line is one paste, and its
 * paste placeholder.
 *
 * A line is the person's typing, not a message: it never goes through the mailbox or the render gate's
 * waiting. It is written under the per-terminal submit lock as a `'line'` holder
 * (`holdSessionToRead`), and only on a settled reading of an EMPTY box (`lookForSettledBox`), the look
 * and the first byte in one synchronous step. So it never merges with text in the box (a draft, a
 * hand-back, someone typing at the terminal) and never lands in a dialog as an answer. One exception
 * (Issue #2260): a box that already holds exactly this line (`holdsDraft`: the person's draft, in both
 * places) gets Enter alone, so the line is sent once and never doubled; a space before it when the line
 * ends in an `@` word.
 *
 * Bounds (detail 7): at most {@link LINE_LOCK_WAIT_MS} waiting for the lock, then at most
 * {@link BOX_LOOK_MS} looking for a settled reading, then under {@link LINE_WRITE_MS_MAX} writing. The
 * lock is held under 2 s, so an operator behind a line (a Stop, `afx interrupt`) waits within its own
 * unchanged ceiling. Except after a resize on a program with a resize quiet (Codex, Spec 2414 R4.4): a look
 * that meets the quiet waits it out, at most `resizeQuietMs` (3 s) more, so such a line can hold the lock
 * for up to about 5 s, and an operator behind it can answer `busy` (the person presses Stop again). Spec
 * 2414 accepts that cost: a line put at a flip is written late rather than refused.
 *
 * Framing (detail 11, measured on Claude Code 2.1.345): written as one bracketed paste, a long line of
 * several lines is recorded inside `<pasted_content>` tags, which tell the model the words may not be
 * the person's own. Typed in {@link LINE_PIECE_BYTES}-byte pieces {@link LINE_PIECE_GAP_MS} ms apart,
 * each new line as LF (which Claude Code takes as a new line without sending), it is recorded as typed
 * text. So a line is typed, unless it holds a tab or is too long to type within the budget
 * (`lineIsPasted`): then it is one bracketed paste, as the message writer frames one. Codex takes typed
 * text followed by Enter as a paste and the Enter as a new line (Issue #2427), and records a paste's text
 * as the person's (Spec 2414 M3): its every line is one bracketed paste (`alwaysPasted`, R3.2). A line
 * ending in an `@` word gets one space, so the program's file picker has closed when Enter arrives (Codex's
 * popup too, R3.3). Enter is its own write, {@link LINE_ENTER_DELAY_MS} after the last piece.
 *
 * Every byte goes through `PtySession.write` as an external writer, so it advances the terminal's input
 * signal as typing does: a mailbox delivery that sampled before it re-holds, and the 300 ms input
 * settle applies. Once the hold has ended, `lineTyped()` counts it as the owner's live input and fires
 * the `submit` trigger.
 *
 * A line with images (Spec 2337 R4, measured on Claude Code 2.1.347) is written in the same one hold,
 * only into an empty box: each image's path as one bracketed paste of the path alone, as the terminal
 * view pastes one, then a wait until a settled reading shows Claude Code's placeholder for it
 * (`waitForPlaceholders`), then the next; then the text as above (none for a line of images alone);
 * then Enter. An image not shown attached within {@link IMAGE_ATTACH_WAIT_MS} of its paste ends the line
 * there, with no text and no Enter (`image-not-attached`): a path Claude Code did not take stays in its
 * box as text, which Enter would send as words. An operator that passed the lock (R4.5) stops it at the
 * next of: each wait, before the text, before Enter (`interrupted`). The hold then lasts the look, each
 * image's time (at most {@link IMAGE_ATTACH_WAIT_MS}) and the text's.
 *
 * The sending page's own Stop cancels such a line until its Enter is written (R4.8, `options.cancelled`),
 * seen at the same points and before the first byte. Nothing more of the line is written; what was is
 * taken out of Claude Code's box with Clear it's keys (the person's own press: the box held nothing before
 * the line), and only a settled reading of an empty box makes it `cancelled`, else it is `dropped`. After
 * an operator passed the lock nothing is taken out: the box may hold the operator's text.
 */

import { IMAGE_ATTACH_WAIT_MS, lineIsPasted, type LineStatus } from '@cluesmith/codev-types';
import type { PtySession } from '../../../../terminal/pty-session.js';
import { BRACKETED_PASTE, PASTE_CHUNK_GAP_MS, PASTE_ENTER_DELAY_MS, chunkForPty, framePieces } from '../../message-write.js';
import { LINE_LOCK_WAIT_MS, holdSessionToRead, watchBypasses, type BypassWatch } from '../../session-submit.js';
import { CLEAR_KEY_GAP_MS, clearKeys, seenEmpty } from './clear-box.js';
import {
  BOX_LOOK_MS,
  holdsDraft,
  lookForSettledBox,
  realBoxClock,
  waitForPlaceholders,
  type BoxClock,
  type SettledBox,
} from './composer.js';
import type { LineSession } from './line-session.js';
import type { InputProfile } from './profiles.js';

/** The largest piece of a typed line, in UTF-8 bytes (measured). */
export const LINE_PIECE_BYTES = 100;

/** The gap between the pieces of a typed line (measured). */
export const LINE_PIECE_GAP_MS = 15;

/** The gap between a line's last piece and its Enter, typed or pasted (measured, as the message writer's). */
export const LINE_ENTER_DELAY_MS = PASTE_ENTER_DELAY_MS;

/** The longest a line's writing may take, first byte to Enter (detail 7). */
export const LINE_WRITE_MS_MAX = 800;

export type { LineSession, LineTerminal } from './line-session.js';

/** The statuses {@link deliverLine} answers: every {@link LineStatus} but the channel's `rejected`. */
export type DeliveredStatus = Exclude<LineStatus, 'rejected'>;

/** A line's writes, in order. */
export interface FramedLine {
  /** The pieces of text, first to last; the Enter is not among them. */
  pieces: string[];
  /** The gap after each piece but the last. */
  gapMs: number;
  /** The gap between the last piece and the Enter. */
  enterDelayMs: number;
  /** Written as one bracketed paste rather than typed. */
  pasted: boolean;
}

/** Ends in a word starting with `@`, with nothing after it (detail 11). */
const ENDS_IN_AT_WORD = /(?:^|\s)@\S*$/u;

/** The Enter that sends the line, as its own write. */
const ENTER = '\r';

/** The exact text put in the box, including the space that dismisses an @-word picker. */
export function lineTextForBox(text: string): string {
  return ENDS_IN_AT_WORD.test(text) ? `${text} ` : text;
}

/**
 * How a line, as `cleanLine` leaves it, is written into `input`'s box (detail 11): typed pieces, or one
 * bracketed paste when the program takes every line as one (`alwaysPasted`: Codex) or `lineIsPasted`
 * says so. A line ending in an `@` word gains one space, so that its Enter sends it rather than picking a
 * file.
 */
export function frameLine(text: string, input: InputProfile): FramedLine {
  return frameWritten(lineTextForBox(text), pastes(text, input));
}

/** How a draft is written (Issue #2260): as a line is, but exactly as written, since no Enter follows. */
export function frameDraft(text: string, input: InputProfile): FramedLine {
  return frameWritten(text, pastes(text, input));
}

/** Whether `text` is written into `input`'s box as one bracketed paste rather than typed. */
function pastes(text: string, input: InputProfile): boolean {
  return input.alwaysPasted || lineIsPasted(text);
}

function frameWritten(written: string, pasted: boolean): FramedLine {
  if (pasted) {
    return { pieces: framePieces(written, BRACKETED_PASTE), gapMs: PASTE_CHUNK_GAP_MS, enterDelayMs: LINE_ENTER_DELAY_MS, pasted };
  }
  return { pieces: chunkForPty(written, LINE_PIECE_BYTES), gapMs: LINE_PIECE_GAP_MS, enterDelayMs: LINE_ENTER_DELAY_MS, pasted };
}

/** How far {@link deliverLine} has come with a line, for its caller. */
export interface LineProgress {
  /** Its first byte is written: a caller's way to tell `dropped` from `rejected` on a throw. */
  wrote: boolean;
  /**
   * Its Enter is being written: set just before it, in the same synchronous step. From here on the line
   * can no longer be cancelled, and a Stop is an ordinary Stop (Spec 2337 R4.8).
   */
  entered: boolean;
}

export interface DeliverLineOptions {
  /** Time and sleep for the lock's wait, the look and the pacing; real ones by default. */
  clock?: BoxClock;
  progress?: LineProgress;
  /**
   * The line's images (Spec 2337): the paths of Tower's own uploads, checked by the caller, in the order
   * attached, each pasted before the text. With images `text` may be `''`.
   */
  images?: readonly string[];
  /** Whether the line was cancelled meanwhile (Spec 2337 R4.8), for a line with images; once true, it stays true. */
  cancelled?: () => boolean;
}

/** An image's path as the terminal view pastes it: one bracketed paste of the path alone. */
export function framePath(path: string): string[] {
  return framePieces(path, BRACKETED_PASTE);
}

/**
 * What the reading decided: refuse with a status; the first piece (or the first image's paste) is
 * written and the rest follow; or the box held the line already and its Enter is written.
 */
type Decision = Exclude<DeliveredStatus, 'written' | 'dropped' | 'interrupted' | 'busy'> | 'started' | 'entered' | 'spaced';

/**
 * Write `text` (as `cleanLine` leaves it) into the session's input box, read and framed by its input
 * profile, after `options.images` if any, then Enter: one `'line'` hold of the session's lock. Answers:
 *
 * - `busy`: the lock was not free within {@link LINE_LOCK_WAIT_MS}, or no settled reading came within
 *   {@link BOX_LOOK_MS} (nothing written);
 * - `composer-busy` / `not-ready`: the reading showed text in the box / no box (nothing written);
 * - `not-writable`: the terminal takes no bytes (nothing written);
 * - `dropped`: a write after the first failed: part of the line may be in the box;
 * - `interrupted`: written whole, but an operator write passed the lock while it was written; with
 *   images, an operator passed it between two writes and nothing more was written;
 * - `image-not-attached`: an image's placeholder did not show within {@link IMAGE_ATTACH_WAIT_MS} of its
 *   paste: no text and no Enter written;
 * - `cancelled`: `options.cancelled` said so before the Enter: no Enter written, and the box, if anything
 *   was written into it, emptied and seen empty (`dropped` when it could not be);
 * - `written`.
 *
 * Throws only on an unexpected fault; `options.progress` then says whether any byte was written.
 */
export async function deliverLine(session: LineSession, text: string, options: DeliverLineOptions = {}): Promise<DeliveredStatus> {
  const clock = options.clock ?? realBoxClock;
  const progress = options.progress ?? { wrote: false, entered: false };
  const images = options.images ?? [];
  const cancelled = options.cancelled ?? ((): boolean => false);
  const held = await holdSessionToRead(session.id, 'line', () => writeUnderHold(session, text, images, clock, progress, cancelled), {
    waitMs: LINE_LOCK_WAIT_MS,
    clock,
  });
  if (held.status === 'busy') return cancelled() ? 'cancelled' : 'busy';
  // The lock is released: a line whose Enter went out is the owner's typing, and may have exposed a
  // clean prompt for held mail; so is a cancelled one taken out of the box, as Clear it's keys are.
  if (held.value === 'written' || held.value === 'interrupted' || (held.value === 'cancelled' && progress.wrote)) session.lineTyped();
  return held.value;
}

/** Write `pieces` in order, `gapMs` apart, with a gap before the first too when `gapFirst`; false at the first write refused. */
async function writePaced(session: LineSession, pieces: readonly string[], gapMs: number, clock: BoxClock, gapFirst: boolean): Promise<boolean> {
  for (const [index, piece] of pieces.entries()) {
    if (index > 0 || gapFirst) await clock.sleep(gapMs);
    if (!session.write(piece)) return false;
  }
  return true;
}

/**
 * Inside the hold: look, write the first piece (or the first image's paste) in the same step as the
 * reading, then the rest and Enter; or, when the box holds the line already, its Enter alone.
 */
async function writeUnderHold(
  session: LineSession,
  text: string,
  images: readonly string[],
  clock: BoxClock,
  progress: LineProgress,
  cancelled: () => boolean,
): Promise<DeliveredStatus> {
  // Cancelled while it waited for the lock.
  if (cancelled()) return 'cancelled';
  const framed = frameLine(text, session.input);
  const pastes = images.map(framePath);
  const first = pastes.length > 0 ? pastes[0][0] : framed.pieces[0];
  let firstAt = 0;
  let bypasses: BypassWatch | null = null;
  // Read through a cast: assigned inside the callback below, which flow analysis does not follow.
  const raced = (): boolean => (bypasses as BypassWatch | null)?.raced() === true;
  const enter = (): boolean => {
    progress.entered = true;
    return session.write(ENTER);
  };
  try {
    const look = await lookForSettledBox(
      session,
      clock.now() + BOX_LOOK_MS,
      (reading: SettledBox): Decision => {
        if (cancelled()) return 'cancelled';
        // A line with images goes only into an empty box: its placeholders come first, and are all
        // the line's (R4.1); a box already holding its text holds none of its images (R5.8).
        const holdsIt = pastes.length === 0 && reading.box === 'text' && holdsDraft(reading.text, text);
        if (reading.box === 'text' && !holdsIt) return 'composer-busy';
        if (reading.box === 'none') return 'not-ready';
        if (!session.writable) return 'not-writable';
        // Opened at the first byte: an operator that passed the lock before it wrote onto a screen
        // this reading has already seen.
        bypasses = watchBypasses(session.id);
        // Held there, a line ending in an `@` word may have the program's file picker open (a draft is
        // put as written): its one space first, as a line written whole gets, so Enter sends it.
        if (holdsIt && !ENDS_IN_AT_WORD.test(text)) {
          if (!enter()) return 'not-writable';
          progress.wrote = true;
          return 'entered';
        }
        if (!session.write(holdsIt ? ' ' : first)) return 'not-writable';
        firstAt = clock.now();
        progress.wrote = true;
        return holdsIt ? 'spaced' : 'started';
      },
      clock,
    );
    if (!look.settled) return cancelled() ? 'cancelled' : 'busy';
    if (look.value === 'entered') return raced() ? 'interrupted' : 'written';
    if (look.value !== 'started' && look.value !== 'spaced') return look.value;

    if (pastes.length === 0) {
      if (look.value === 'started' && !(await writePaced(session, framed.pieces.slice(1), framed.gapMs, clock, true))) return 'dropped';
      await clock.sleep(framed.enterDelayMs);
      if (!enter()) return 'dropped';
      return raced() ? 'interrupted' : 'written';
    }

    // Each path, then its placeholder awaited (counted from the paste, the input settle included),
    // then the next (R4.1, R4.2). The box held nothing before the first: its placeholders are the line's.
    // Each check and the write after it are one synchronous step.
    const stopped = (): boolean => raced() || cancelled();
    for (const [index, pieces] of pastes.entries()) {
      const pastedAt = index === 0 ? firstAt : clock.now();
      if (!(await writePaced(session, index === 0 ? pieces.slice(1) : pieces, PASTE_CHUNK_GAP_MS, clock, index === 0))) return 'dropped';
      const shown = await waitForPlaceholders(session, index + 1, pastedAt + IMAGE_ATTACH_WAIT_MS, clock, stopped);
      if (stopped()) return await takeBack(session, clock, raced);
      if (shown === 'not-shown') return 'image-not-attached';
    }
    if (!(await writePaced(session, framed.pieces, framed.gapMs, clock, false))) return 'dropped';
    await clock.sleep(framed.enterDelayMs);
    if (stopped()) return await takeBack(session, clock, raced);
    if (!enter()) return 'dropped';
    return 'written';
  } finally {
    (bypasses as BypassWatch | null)?.release();
  }
}

/**
 * A line with images stopped before its Enter. Cancelled (R4.8): what it wrote is taken out of the
 * program's box, on a settled reading, with Clear it's keys for the rows drawn; `cancelled` once another
 * settled reading shows the box empty, and `dropped` when either reading does not come, no box is on
 * screen, or it still holds text. An operator that passed the lock, before this or during it: nothing
 * more is written, and `interrupted`.
 */
async function takeBack(session: LineSession, clock: BoxClock, raced: () => boolean): Promise<'cancelled' | 'dropped' | 'interrupted'> {
  if (raced()) return 'interrupted';
  const look = await lookForSettledBox(
    session,
    clock.now() + BOX_LOOK_MS,
    (reading): 'cancelled' | 'dropped' | 'interrupted' | string[] => {
      if (raced()) return 'interrupted';
      if (reading.box === 'none') return 'dropped';
      if (reading.box === 'empty') return 'cancelled';
      const [first, ...rest] = clearKeys(reading.rows, session.input);
      return session.write(first) ? rest : 'dropped';
    },
    clock,
  );
  if (!look.settled) return raced() ? 'interrupted' : 'dropped';
  if (typeof look.value === 'string') return look.value;
  for (const key of look.value) {
    await clock.sleep(CLEAR_KEY_GAP_MS);
    if (raced()) return 'interrupted';
    if (!session.write(key)) return 'dropped';
  }
  const empty = await seenEmpty(session, clock.now() + BOX_LOOK_MS, clock);
  if (raced()) return 'interrupted';
  return empty ? 'cancelled' : 'dropped';
}
