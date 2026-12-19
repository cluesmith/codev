/**
 * Moving a draft between the conversation view's box and the agent's input box (Issue #2260; Codex's too
 * since Spec 2414, R7): the draft lives where the person is. Written for Claude Code; what differs for
 * Codex is the session's input profile: its placeholders, its Clear it keys, and that a draft is pasted.
 *
 * - **take**, on entering the view: when the program's box holds a draft the view may hold (one it can
 *   read whole off the screen, `readableDraft`; or the view's own text; or the draft the view put there),
 *   Tower empties the box and a settled reading must then show it empty. Only then is the draft `taken`;
 *   otherwise it is in both (`not-cleared`). When the view's box holds other text, nothing is written
 *   (`differs`, with the terminal's draft when it can be read; else `unreadable`).
 * - **put**, on flipping to the terminal: the view's draft is typed into the program's EMPTY box, with no
 *   Enter (one bracketed paste into Codex's). A box that holds it already is left as it is; one that holds
 *   other text is not touched.
 *
 * Each is the person's own typing, as a line is (`deliver-line.ts`): no inbox row, one `'line'` hold of
 * the terminal's submit lock (`holdSessionToRead`, the per-terminal lock every writer takes, so a
 * message waits behind it and it behind a message), and the decision made on a settled reading
 * (`lookForSettledBox`) in the same synchronous step as the first byte written. A take empties the box
 * with Clear it's keys (`clearKeys`: Ctrl+U takes back the row the caret is on), so it does so only when
 * the caret is at the end of the box's text; a caret elsewhere would leave text after it. Codex's keys
 * start with Ctrl+E, which moves the caret to its row's end: there the caret need only be on the box's
 * last row (`clearNeedsLastRow`, R6.2). Every byte
 * goes through `PtySession.write`, so the terminal's input signal moves as typing does.
 *
 * Bounds: at most {@link LINE_LOCK_WAIT_MS} waiting for the lock; inside it, at most {@link BOX_LOOK_MS}
 * looking, then the keys (15 ms apart, one more pair for each further row), then at most
 * {@link DRAFT_CONFIRM_MS} for the reading that confirms the box empty, which needs the input settle
 * after the last key first. A put's hold is a line's without its Enter. An operator's key waiting past its
 * ceiling passes either, as it passes a line.
 */

import type { DraftStatus } from '@cluesmith/codev-types';
import { LINE_LOCK_WAIT_MS, holdSessionToRead, watchBypasses, type BypassWatch } from '../../session-submit.js';
import { CLEAR_KEY_GAP_MS, CLEAR_MAX_ROWS, clearKeys, seenEmpty } from './clear-box.js';
import type { InputProfile } from './profiles.js';
import { BOX_LOOK_MS, holdsDraft, lookForSettledBox, readableDraft, realBoxClock, type BoxClock, type SettledBox } from './composer.js';
import { frameDraft, type LineSession } from './deliver-line.js';

/** How long, after a take's last key, it looks for the reading that shows the box empty (the input settle included). */
export const DRAFT_CONFIRM_MS = 900;

/** What a draft came to, as `draft-result` says it. */
export interface DraftOutcome {
  status: Exclude<DraftStatus, 'rejected'>;
  /** With `taken` and `differs`: the draft; with `not-cleared`, what the program's box still holds. */
  text?: string;
}

/** A take: the view's box as it stands, and what else the box holding counts as the view's own. */
export interface TakeRequest {
  /** The view's box ('' when it is empty). */
  own: string;
  /** The draft the view last put into the terminal. */
  put?: string;
  /** The terminal's text the person chose to drop: emptied when the box holds it. */
  discard?: string;
}

/**
 * What a reading decides for a take: an answer with nothing written, or the keys that empty the box,
 * with `text`, the draft the view is to hold, and `held`, what the box holds (they differ only for
 * Keep this one: the view keeps its own, the box held the text dropped). A box not emptied answers
 * `not-cleared` with `held`: what is still there.
 */
export type TakeDecision = { outcome: DraftOutcome } | { clear: string[]; text: string; held: string };

/**
 * Whether the box's text is exactly `text` ({@link holdsDraft}: only white space the screen does not
 * show is unseen). Never by a paste placeholder: one does not say which paste it stands for, and one
 * the person made at the terminal would be emptied (a take), or the view's draft dropped for it (a
 * put). A draft pasted there is unreadable instead.
 */
function holds(boxText: string, text: string | undefined): text is string {
  return text !== undefined && holdsDraft(boxText, text);
}

/** What a settled reading decides for a take, pure; `input` is the program's input profile. */
export function decideTake(reading: SettledBox, request: TakeRequest, input: InputProfile): TakeDecision {
  if (reading.box === 'none') return { outcome: { status: 'not-ready' } };
  if (reading.box === 'empty') return { outcome: { status: 'empty' } };
  const readable = readableDraft(reading, input);
  const own = request.own.trim() === '' ? '' : request.own;
  // The draft the view is to hold, when the box holds one it may: dropped text, its own, what it put, or
  // (its box empty) any it can read whole.
  let text: string | null = null;
  let held: string | null = null;
  if (holds(reading.text, own)) text = held = own;
  else if (holds(reading.text, request.discard)) [text, held] = [own, request.discard];
  else if (own === '' && holds(reading.text, request.put)) text = held = request.put;
  else if (own === '' && readable !== null) text = held = readable;
  if (text === null || held === null) return { outcome: readable === null ? { status: 'unreadable' } : { status: 'differs', text: readable } };
  // Ctrl+U takes back the row up to the caret: with the caret elsewhere, text after it would be left.
  // A lead key that moves the caret to its row's end (Codex's Ctrl+E) asks only for the last row.
  // Past CLEAR_MAX_ROWS the keys would empty only part of it. Either way, nothing written.
  const caretPlaced = input.clearNeedsLastRow ? reading.caretOnLastRow : reading.caretAtEnd;
  if (!caretPlaced || reading.rows > CLEAR_MAX_ROWS) return { outcome: { status: 'not-cleared', text: held } };
  return { clear: clearKeys(reading.rows, input), text, held };
}

/**
 * What a settled reading decides for a put of `text`, pure: write it, or an answer with nothing written;
 * `input` is the program's input profile.
 */
export function decidePut(reading: SettledBox, text: string, input: InputProfile): 'write' | DraftOutcome {
  if (reading.box === 'none') return { status: 'not-ready' };
  if (reading.box === 'empty') return 'write';
  if (holds(reading.text, text)) return { status: 'put' };
  const readable = readableDraft(reading, input);
  return readable === null ? { status: 'unreadable' } : { status: 'differs', text: readable };
}

export interface DraftOptions {
  /** Time and sleep for the lock's wait, the looks and the pacing; real ones by default. */
  clock?: BoxClock;
}

/** Inside a hold: the answer, or the first byte written and the rest to follow. */
type Started = DraftOutcome | { status: 'started'; rest: string[]; gapMs: number; text: string; held: string };

/**
 * Take the terminal's draft into the view (Issue #2260): see the module's comment. Answers `busy` when
 * the lock was not free in {@link LINE_LOCK_WAIT_MS} or no settled reading came in {@link BOX_LOOK_MS}.
 */
export async function takeDraft(session: LineSession, request: TakeRequest, options: DraftOptions = {}): Promise<DraftOutcome> {
  const clock = options.clock ?? realBoxClock;
  let wrote = false;
  const held = await holdSessionToRead(session.id, 'line', async (): Promise<DraftOutcome> => {
    const look = await lookForSettledBox(
      session,
      clock.now() + BOX_LOOK_MS,
      (reading): Started => {
        const decision = decideTake(reading, request, session.input);
        if ('outcome' in decision) return decision.outcome;
        if (!session.writable || !session.write(decision.clear[0])) return { status: 'not-writable' };
        wrote = true;
        return { status: 'started', rest: decision.clear.slice(1), gapMs: CLEAR_KEY_GAP_MS, text: decision.text, held: decision.held };
      },
      clock,
    );
    if (!look.settled) return { status: 'busy' };
    if (look.value.status !== 'started') return look.value as DraftOutcome;
    const { rest, gapMs, text, held } = look.value as Extract<Started, { status: 'started' }>;
    for (const key of rest) {
      await clock.sleep(gapMs);
      if (!session.write(key)) return { status: 'not-cleared', text: held };
    }
    // Moved only once a settled reading shows the box empty.
    return (await seenEmpty(session, clock.now() + DRAFT_CONFIRM_MS, clock)) ? { status: 'taken', text } : { status: 'not-cleared', text: held };
  }, { waitMs: LINE_LOCK_WAIT_MS, clock });
  if (held.status === 'busy') return { status: 'busy' };
  // The lock is released. A box emptied is the owner's typing, as Clear it's: held mail may go now.
  if (wrote) session.lineTyped();
  return held.value;
}

/**
 * Put the view's draft (as `cleanLine` leaves it) into the program's empty box, written as a line is
 * (typed, or one paste: `frameDraft` by the session's profile) but exactly as written (no space after a
 * last `@` word, which only keeps a line's Enter from picking a file) and with no Enter. Answers `put` when it is there; `dropped` when the terminal stopped taking
 * bytes partway, or an operator's key passed the lock while it was typed (part of it may be in the box);
 * and as {@link takeDraft} for the lock and the look.
 */
export async function putDraft(session: LineSession, text: string, options: DraftOptions = {}): Promise<DraftOutcome> {
  const clock = options.clock ?? realBoxClock;
  const framed = frameDraft(text, session.input);
  let bypasses: BypassWatch | null = null;
  const held = await holdSessionToRead(session.id, 'line', async (): Promise<DraftOutcome> => {
    try {
      const look = await lookForSettledBox(
        session,
        clock.now() + BOX_LOOK_MS,
        (reading): Started => {
          const decision = decidePut(reading, text, session.input);
          if (decision !== 'write') return decision;
          if (!session.writable) return { status: 'not-writable' };
          bypasses = watchBypasses(session.id);
          if (!session.write(framed.pieces[0])) return { status: 'not-writable' };
          return { status: 'started', rest: framed.pieces.slice(1), gapMs: framed.gapMs, text, held: text };
        },
        clock,
      );
      if (!look.settled) return { status: 'busy' };
      if (look.value.status !== 'started') return look.value as DraftOutcome;
      const { rest, gapMs } = look.value as Extract<Started, { status: 'started' }>;
      for (const piece of rest) {
        await clock.sleep(gapMs);
        if (!session.write(piece)) return { status: 'dropped' };
      }
      // Read through a cast: assigned inside the callback above, which flow analysis does not follow.
      return (bypasses as BypassWatch | null)?.raced() ? { status: 'dropped' } : { status: 'put' };
    } finally {
      (bypasses as BypassWatch | null)?.release();
    }
  }, { waitMs: LINE_LOCK_WAIT_MS, clock });
  return held.status === 'busy' ? { status: 'busy' } : held.value;
}
