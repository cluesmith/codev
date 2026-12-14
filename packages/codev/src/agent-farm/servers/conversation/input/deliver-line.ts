/**
 * Writing a line from the conversation view into Claude Code's input box (Spec 2141; R8.6 as amended by
 * C1 and details 7, 8 and 11).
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
 * unchanged ceiling.
 *
 * Framing (detail 11, measured on Claude Code 2.1.345): written as one bracketed paste, a long line of
 * several lines is recorded inside `<pasted_content>` tags, which tell the model the words may not be
 * the person's own. Typed in {@link LINE_PIECE_BYTES}-byte pieces {@link LINE_PIECE_GAP_MS} ms apart,
 * each new line as LF (which Claude Code takes as a new line without sending), it is recorded as typed
 * text. So a line is typed, unless it holds a tab or is too long to type within the budget
 * (`lineIsPasted`): then it is one bracketed paste, as the message writer frames one. A line ending in
 * an `@` word gets one space, so Claude Code's file picker has closed when Enter arrives. Enter is its
 * own write, {@link LINE_ENTER_DELAY_MS} after the last piece.
 *
 * Every byte goes through `PtySession.write` as an external writer, so it advances the terminal's input
 * signal as typing does: a mailbox delivery that sampled before it re-holds, and the 300 ms input
 * settle applies. Once the hold has ended, `lineTyped()` counts it as the owner's live input and fires
 * the `submit` trigger.
 */

import { lineIsPasted, type LineStatus } from '@cluesmith/codev-types';
import type { PtySession } from '../../../../terminal/pty-session.js';
import { BRACKETED_PASTE, PASTE_CHUNK_GAP_MS, PASTE_ENTER_DELAY_MS, chunkForPty, framePieces } from '../../message-write.js';
import { LINE_LOCK_WAIT_MS, holdSessionToRead, watchBypasses, type BypassWatch } from '../../session-submit.js';
import { BOX_LOOK_MS, holdsDraft, lookForSettledBox, realBoxClock, type BoxClock, type BoxSession, type SettledBox } from './composer.js';

/** The largest piece of a typed line, in UTF-8 bytes (measured). */
export const LINE_PIECE_BYTES = 100;

/** The gap between the pieces of a typed line (measured). */
export const LINE_PIECE_GAP_MS = 15;

/** The gap between a line's last piece and its Enter, typed or pasted (measured, as the message writer's). */
export const LINE_ENTER_DELAY_MS = PASTE_ENTER_DELAY_MS;

/** The longest a line's writing may take, first byte to Enter (detail 7). */
export const LINE_WRITE_MS_MAX = 800;

/** What a line's session must offer: the box's reading, its id (the lock's key), and its writes. */
export type LineSession = BoxSession & Pick<PtySession, 'id' | 'writable' | 'write' | 'lineTyped'>;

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

/**
 * How a line, as `cleanLine` leaves it, is written (detail 11): typed pieces, or one bracketed paste
 * when `lineIsPasted` says so. A line ending in an `@` word gains one space, so that its Enter sends it
 * rather than picking a file.
 */
export function frameLine(text: string): FramedLine {
  return frameWritten(ENDS_IN_AT_WORD.test(text) ? `${text} ` : text, lineIsPasted(text));
}

/** How a draft is written (Issue #2260): as a line is, but exactly as written, since no Enter follows. */
export function frameDraft(text: string): FramedLine {
  return frameWritten(text, lineIsPasted(text));
}

function frameWritten(written: string, pasted: boolean): FramedLine {
  if (pasted) {
    return { pieces: framePieces(written, BRACKETED_PASTE), gapMs: PASTE_CHUNK_GAP_MS, enterDelayMs: LINE_ENTER_DELAY_MS, pasted };
  }
  return { pieces: chunkForPty(written, LINE_PIECE_BYTES), gapMs: LINE_PIECE_GAP_MS, enterDelayMs: LINE_ENTER_DELAY_MS, pasted };
}

/** Set by {@link deliverLine} once the line's first byte is written: a caller's way to tell `dropped` from `rejected` on a throw. */
export interface LineProgress {
  wrote: boolean;
}

export interface DeliverLineOptions {
  /** Time and sleep for the lock's wait, the look and the pacing; real ones by default. */
  clock?: BoxClock;
  progress?: LineProgress;
}

/**
 * What the reading decided: refuse with a status; the first piece is written and the rest follow; or the
 * box held the line already and its Enter is written.
 */
type Decision = Exclude<DeliveredStatus, 'written' | 'dropped' | 'interrupted' | 'busy'> | 'started' | 'entered' | 'spaced';

/**
 * Write `text` (as `cleanLine` leaves it) into Claude Code's input box, then Enter: one `'line'` hold of
 * the session's lock. Answers:
 *
 * - `busy`: the lock was not free within {@link LINE_LOCK_WAIT_MS}, or no settled reading came within
 *   {@link BOX_LOOK_MS} (nothing written);
 * - `composer-busy` / `not-ready`: the reading showed text in the box / no box (nothing written);
 * - `not-writable`: the terminal takes no bytes (nothing written);
 * - `dropped`: a write after the first failed: part of the line may be in the box;
 * - `interrupted`: written whole, but an operator write passed the lock while it was written;
 * - `written`.
 *
 * Throws only on an unexpected fault; `options.progress` then says whether any byte was written.
 */
export async function deliverLine(session: LineSession, text: string, options: DeliverLineOptions = {}): Promise<DeliveredStatus> {
  const clock = options.clock ?? realBoxClock;
  const progress = options.progress ?? { wrote: false };
  const framed = frameLine(text);
  const held = await holdSessionToRead(session.id, 'line', () => writeUnderHold(session, text, framed, clock, progress), {
    waitMs: LINE_LOCK_WAIT_MS,
    clock,
  });
  if (held.status === 'busy') return 'busy';
  // The lock is released: a line whose Enter went out is the owner's typing, and may have exposed a
  // clean prompt for held mail.
  if (held.value === 'written' || held.value === 'interrupted') session.lineTyped();
  return held.value;
}

/**
 * Inside the hold: look, write the first piece in the same step as the reading, then the rest and Enter;
 * or, when the box holds the line already, its Enter alone.
 */
async function writeUnderHold(session: LineSession, text: string, framed: FramedLine, clock: BoxClock, progress: LineProgress): Promise<DeliveredStatus> {
  let bypasses: BypassWatch | null = null;
  try {
    const look = await lookForSettledBox(
      session,
      clock.now() + BOX_LOOK_MS,
      (reading: SettledBox): Decision => {
        const holdsIt = reading.box === 'text' && holdsDraft(reading.text, text);
        if (reading.box === 'text' && !holdsIt) return 'composer-busy';
        if (reading.box === 'none') return 'not-ready';
        if (!session.writable) return 'not-writable';
        // Opened at the first byte: an operator that passed the lock before it wrote onto a screen
        // this reading has already seen.
        bypasses = watchBypasses(session.id);
        // Held there, a line ending in an `@` word may have Claude Code's file picker open (a draft is
        // put as written): its one space first, as a line typed whole gets, so Enter sends it.
        if (holdsIt && !ENDS_IN_AT_WORD.test(text)) {
          if (!session.write(ENTER)) return 'not-writable';
          progress.wrote = true;
          return 'entered';
        }
        if (!session.write(holdsIt ? ' ' : framed.pieces[0])) return 'not-writable';
        progress.wrote = true;
        return holdsIt ? 'spaced' : 'started';
      },
      clock,
    );
    if (!look.settled) return 'busy';
    if (look.value === 'entered') return (bypasses as BypassWatch | null)?.raced() ? 'interrupted' : 'written';
    if (look.value !== 'started' && look.value !== 'spaced') return look.value;

    for (const piece of look.value === 'started' ? framed.pieces.slice(1) : []) {
      await clock.sleep(framed.gapMs);
      if (!session.write(piece)) return 'dropped';
    }
    await clock.sleep(framed.enterDelayMs);
    if (!session.write(ENTER)) return 'dropped';
    // Read through a cast: assigned inside the callback above, which flow analysis does not follow.
    return (bypasses as BypassWatch | null)?.raced() ? 'interrupted' : 'written';
  } finally {
    (bypasses as BypassWatch | null)?.release();
  }
}
