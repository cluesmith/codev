/**
 * Paced message writing for PTY sessions (Bugfix #584, Issue #1567).
 *
 * Extracted to a shared module to avoid circular imports between
 * tower-routes.ts and tower-cron.ts.
 */

import { trySubmitToSession, watchBypasses, type SubmitClock } from './session-submit.js';

/** Minimal writable session interface — avoids coupling to PtySession. */
export interface WritableSession {
  /**
   * Write input to the underlying PTY. Returns `false` when the write was dropped
   * (#1198: a shellper-backed session whose socket has died still reports status
   * 'running', yet its writes silently no-op). {@link submitMessagePaced} threads this
   * boolean so a mailbox delivery whose bytes never reached the terminal is held, not
   * marked delivered (Spec 1313 integration review — the silent-loss finding).
   */
  write(data: string): boolean;
}

/**
 * The session shape {@link submitMessagePaced} needs, over and above {@link WritableSession}
 * (Issue #1473).
 *
 * Kept SEPARATE from `WritableSession` rather than widening it: the escape/message helpers and
 * every fake behind them need only the one-arg `write`, and requiring an id + counter of them
 * would be churn for a field they never read.
 *
 * `write` takes the origin here because the delivery's own bytes must NOT move the gate's input
 * signal — the gate has just authorised precisely these bytes, and counting them would make
 * every delivery block the one after it. `'delivery'` is the only value this module ever passes,
 * so that is the only one it names; the full vocabulary is `WriteOrigin` in `pty-session.ts`,
 * which this module deliberately does not import (a one-arg `write` is still assignable here,
 * which is what keeps the delivery module's structural fakes working).
 */
export interface PacedWriteSession {
  /**
   * The per-terminal submission lock's key (Issue #1365). A double MUST supply a real, distinct
   * one — see the throw in {@link submitMessagePaced}.
   */
  readonly id: string;
  /**
   * The session's monotone input-change counter (Issue #1473). Sampled either side of the paced
   * write so a human keystroke that landed BETWEEN the first byte and the trailing Enter can be
   * REPORTED. It cannot be prevented — the bytes are already going out — so this is a reporting
   * signal, not a gate.
   */
  readonly inputSeq: number;
  write(data: string, origin?: 'delivery'): boolean;
}

const SIMPLE_ENTER_DELAY_MS = 50;

/**
 * Issue #1567 — why long frames are no longer handed to the PTY in one write.
 *
 * The kernel splits a large master-side write at the slave's input-queue high-water mark
 * (TTYHOG − 2 = 1022 bytes on macOS). The receiving TUI reads the first ~1 KB as one chunk,
 * its paste heuristic classifies that chunk as a paste and DISCARDS it, then types the
 * remainder and the Enter normally — so the agent saw a mid-sentence tail-only fragment
 * while every `write()` reported success. Measured on claude 2.1.263 (harness in
 * `scripts/bugfix-1567-head-loss-harness.mts`, evidence in `codev/evidence/1567-head-loss/`):
 * a 1,172-byte 3-line frame lost its head 14/20 times on an IDLE composer; a 1,000-byte frame
 * never did. Two independent changes each measured 0 losses, and both are applied:
 *
 *   1. **No single write exceeds {@link PASTE_CHUNK_BYTES}** — comfortably under the queue
 *      limit, so the kernel never splits a read and the reader drains between writes.
 *   2. **Long frames travel as ONE explicit bracketed paste** (`ESC[200~` … `ESC[201~`), so the
 *      TUI's paste heuristic never runs on chunk boundaries and newlines inside the body can
 *      never be read as Enter. The Enter is a separate write OUTSIDE the bracket, after a
 *      settle. Inside the bracket newlines travel as `\r`, which is what a terminal emulator
 *      emits on paste (xterm.js) and what claude's composer expects there — the same convention
 *      `apps/vscode/src/review-queue/queue.ts` already uses to type a review into a builder.
 *
 * This replaces the #584-era per-line pacing for frames of {@link BRACKET_MIN_LINES} lines or
 * more, which was tuned against an older TUI's heuristic. Short frames keep the pre-existing
 * single write + delayed Enter, byte for byte, so `--raw` slash commands and short sends are
 * untouched, except to codex, which takes every frame as a paste (Issue #2427) unless it holds
 * a key ({@link holdsKeyBytes}).
 */
export const PASTE_CHUNK_BYTES = 512;
/** Gap between consecutive chunk writes; the reader drains a chunk in well under this. */
export const PASTE_CHUNK_GAP_MS = 5;
/** Settle between the paste's closing marker and the Enter that submits it (measured: 0/29 losses). */
export const PASTE_ENTER_DELAY_MS = 80;
/**
 * Frames LONGER than this many bytes, or of {@link BRACKET_MIN_LINES} lines or more, are
 * bracketed and chunked. Well under the 1,022-byte queue limit where the loss starts: the
 * field's smallest confirmed truncations were ~500-byte bodies, and a bracketed short paste
 * costs nothing on the measured harnesses.
 */
export const BRACKET_MIN_BYTES = 256;
/** The #584 threshold, kept: any frame of this many lines or more is never typed line by line. */
export const BRACKET_MIN_LINES = 4;
/** Gap between line pieces on the non-bracketed (opt-out) strategy — the #584 pacing. */
const INTER_LINE_DELAY_MS = 10;

export const PASTE_BEGIN = '\x1b[200~';
export const PASTE_END = '\x1b[201~';

/**
 * Per-harness write strategy (Issue #1567). Bracketed paste is measured safe on claude
 * (2.1.263) and codex (0.146.0); a harness that has not been measured can opt out and gets the
 * pre-#1567 per-line semantics, still chunked so no write exceeds the PTY input queue.
 */
export interface WriteStrategy {
  /** Wrap long frames in bracketed-paste markers (with `\n` → `\r` inside). */
  bracketedPaste: boolean;
  /**
   * Send SHORT frames as a bracketed paste too, never as plain typing (Issue #2427). Set for an
   * app that turns an Enter arriving soon after fast plain typing into a newline: codex does, for
   * 120 ms, so the short path's Enter at {@link SIMPLE_ENTER_DELAY_MS} left the message on its
   * input line, unsubmitted (codex 0.177.4: 10 of 10 short frames). An explicit paste ends that
   * window, and its Enter comes {@link PASTE_ENTER_DELAY_MS} after the paste.
   *
   * Except a short frame that holds a key ({@link holdsKeyBytes}): inside a paste a control byte is
   * text, not a key, so `afx send --raw "$(printf '\x1b')"` would paste the Esc instead of pressing it.
   * Such a frame keeps the plain write.
   */
  bracketShortFrames?: boolean;
}

export const BRACKETED_PASTE: WriteStrategy = { bracketedPaste: true };
export const PLAIN_CHUNKED: WriteStrategy = { bracketedPaste: false };
/** Every frame, short ones too, as one bracketed paste (Issue #2427: codex). */
export const BRACKET_EVERY_FRAME: WriteStrategy = { bracketedPaste: true, bracketShortFrames: true };

/**
 * The write strategy for a gate profile's `app`. agy is the one modeled harness whose paste
 * handling was not measurable (unauthenticated), so it keeps the per-line shape; codex takes every
 * frame as a paste (Issue #2427); anything else is bracketed when long. Unknown apps never reach
 * the write edge (the gate holds `no-profile`).
 */
export function writeStrategyForApp(app: string | undefined): WriteStrategy {
  if (app === 'agy') return PLAIN_CHUNKED;
  return app === 'codex' ? BRACKET_EVERY_FRAME : BRACKETED_PASTE;
}

/** Does this frame take the bracketed/chunked path rather than the single short write? */
export function isLongFrame(message: string): boolean {
  return message.split('\n').length >= BRACKET_MIN_LINES || Buffer.byteLength(message, 'utf8') > BRACKET_MIN_BYTES;
}

/**
 * Split `text` into pieces of at most `max` bytes, never inside a UTF-8 sequence (a split
 * continuation byte would reach the TUI as two invalid characters).
 */
export function chunkForPty(text: string, max: number = PASTE_CHUNK_BYTES): string[] {
  const buf = Buffer.from(text, 'utf8');
  const out: string[] = [];
  for (let at = 0; at < buf.length; ) {
    let end = Math.min(buf.length, at + max);
    while (end < buf.length && end > at && (buf[end] & 0xc0) === 0x80) end--;
    out.push(buf.subarray(at, end).toString('utf8'));
    at = end;
  }
  return out;
}

/**
 * The pieces of a long frame, in write order, for a strategy. Bracketed: the body (newlines
 * as `\r`) chunked, with the opening marker on the first piece and the closing marker on the
 * last — the markers are never split across writes, so no chunk boundary can land inside an
 * escape sequence, and every piece INCLUDING its marker stays within {@link PASTE_CHUNK_BYTES}.
 * Plain: one piece per line (`\n` kept, as #584 wrote it), with any line over
 * the chunk size split further.
 */
export function framePieces(message: string, strategy: WriteStrategy): string[] {
  if (strategy.bracketedPaste) {
    // A literal paste marker inside the body (a pasted terminal log, say) would end or restart
    // the paste mid-frame and let the remainder be typed as keys; strip both so the bracket
    // we add is the only one the TUI sees.
    const body = message.replace(/\r?\n/g, '\r').split(PASTE_BEGIN).join('').split(PASTE_END).join('');
    // Chunk with room for the markers so NO write — first or last piece included — exceeds
    // PASTE_CHUNK_BYTES on the wire.
    const pieces = chunkForPty(body, PASTE_CHUNK_BYTES - PASTE_BEGIN.length - PASTE_END.length);
    // A body that was NOTHING but markers is empty after stripping; still emit one (empty) paste
    // so the frame is a well-formed no-op rather than the literal text "undefined".
    if (pieces.length === 0) pieces.push('');
    pieces[0] = PASTE_BEGIN + pieces[0];
    pieces[pieces.length - 1] += PASTE_END;
    return pieces;
  }
  const lines = message.split('\n');
  return lines.flatMap((line, i) => chunkForPty(i < lines.length - 1 ? line + '\n' : line));
}

/** ESC keystroke — ends the agent's current turn (Spec 1273). */
export const ESC = '\x1b';

/**
 * Write a bare ESC keystroke to a PTY session (Spec 1273).
 *
 * This is the verified mid-turn recovery for a wedged agent: ESC interrupts the
 * running tool and ends the turn, after which queued messages process. It is the
 * command form of `afx send <builder> --raw "$(printf '\x1b')"`.
 *
 * The Enter that lets already-queued input through once ESC has ended the turn is not
 * written here: it goes only onto an input box seen after the ESC (`interrupt-enter.ts`,
 * Issue #2290).
 *
 * Deliberately not routed through `writeMessageToSession`: ESC is a control byte,
 * not text, so line-pacing and paste-detection logic do not apply to it.
 *
 * @returns ms timestamp (from call time) when all writes complete
 */
export function writeEscapeToSession(session: WritableSession): number {
  session.write(ESC);
  return 0;
}

/**
 * Whether a frame holds a key a paste would turn into text: a control byte other than the tab and the
 * line ends a paste carries as text (Issue #2427). Only `afx send --raw` sends such bytes.
 */
export function holdsKeyBytes(message: string): boolean {
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message);
}

/**
 * A message write in progress (Issue #2424): what {@link writeMessageToSession} returns.
 */
export interface PacedWrite {
  /**
   * ms from the call until the last write is due, on an event loop that runs on time: the pre-#2424
   * return value, kept for what it describes. It is a plan, not a promise. A loop that is held up
   * (garbage collection, a synchronous write, a busy machine) runs every write later than planned,
   * so nothing that must follow the last write may wait this long instead of {@link done}.
   */
  plannedMs: number;
  /**
   * Settles once the write has finished: `true` when the session took every write (the Enter
   * included, unless `noEnter`), `false` as soon as it drops one. A dropped write ends the frame
   * there: the rest is not written to a session that is no longer taking bytes. Rejects if a write
   * throws, with nothing written after it. It always settles, so a caller holding the terminal's
   * lock until it does can never hold it forever.
   */
  done: Promise<boolean>;
}

/** One write of a frame and when it is due: `at` ms after the call, on a loop that runs on time. */
interface PacedStep {
  at: number;
  data: string;
}

/**
 * Write `steps` IN ORDER (Issue #2424), each step scheduled by the one before it, the planned gap
 * after that one was written.
 *
 * Before #2424 every piece of a long frame had a timer of its own, all set at the start
 * (`setTimeout(write piece i, i × 5 ms)`), and the Enter another. Node keeps one timer list per
 * distinct delay, and a loop that wakes late runs a due list whole before the next, the lists
 * ordered by their OLDEST timer. So once the loop was held up, piece k+1 ran before piece k whenever
 * its list held an older timer: another delivery's piece, or anyone's timeout of the same delay.
 * The receiving program got a whole 500-byte piece out of place, read where it should have been as
 * a piece missing with the text either side joined, and where it landed as stray text (the field
 * specimen: pieces 0, 1, 4, 2, 3, 5 … 14). Chained, a held-up loop delays the rest of the frame but
 * cannot reorder it, and no gap is ever shorter than planned, the settle before the Enter included.
 * The step due at 0 is written before this returns, as it always was.
 */
function writeInOrder(session: WritableSession, steps: readonly PacedStep[]): PacedWrite {
  const plannedMs = steps.length === 0 ? 0 : steps[steps.length - 1].at;
  const done = new Promise<boolean>((resolve, reject) => {
    const run = (i: number): void => {
      let took: boolean;
      try {
        took = session.write(steps[i].data);
      } catch (err) {
        reject(err);
        return;
      }
      if (!took) {
        resolve(false);
        return;
      }
      if (i + 1 === steps.length) {
        resolve(true);
        return;
      }
      setTimeout(() => run(i + 1), steps[i + 1].at - steps[i].at);
    };
    if (steps.length === 0) resolve(true);
    else if (steps[0].at === 0) run(0);
    else setTimeout(() => run(0), steps[0].at);
  });
  return { plannedMs, done };
}

/**
 * Write a message to a PTY session (Bugfix #584, Issue #1567, Issue #2424).
 *
 * Short frames (under {@link BRACKET_MIN_LINES} lines AND at most {@link BRACKET_MIN_BYTES}
 * bytes): a single write, then Enter 50 ms later — unchanged since #584 — unless the strategy
 * brackets short frames too ({@link WriteStrategy.bracketShortFrames}, codex: Issue #2427) and the
 * frame holds no key ({@link holdsKeyBytes}): such a frame takes the long path, as one piece.
 *
 * Long frames: {@link framePieces} written {@link PASTE_CHUNK_GAP_MS} apart (bracketed by
 * default; see {@link WriteStrategy}), then Enter as its own write
 * {@link PASTE_ENTER_DELAY_MS} after the last piece. The Enter is always outside the paste
 * bracket, so a TUI that collapses the paste into a placard still submits it.
 *
 * Every write goes out in order, whatever the event loop does ({@link writeInOrder}). A caller
 * that must not act until the last write has been made (the terminal's submission lock above all)
 * waits for {@link PacedWrite.done}.
 *
 * @param delayOffset  ms before the first write
 */
export function writeMessageToSession(
  session: WritableSession,
  message: string,
  noEnter: boolean,
  delayOffset = 0,
  strategy: WriteStrategy = BRACKETED_PASTE,
): PacedWrite {
  if (!isLongFrame(message) && (strategy.bracketShortFrames !== true || holdsKeyBytes(message))) {
    const enterTime = delayOffset + SIMPLE_ENTER_DELAY_MS;
    const steps: PacedStep[] = [{ at: delayOffset, data: message }];
    if (!noEnter) steps.push({ at: enterTime, data: '\r' });
    // The short frame's duration is reported with or without its Enter, as it always was. Its
    // lock is held only until its writes are made, so a `noEnter` one no longer holds it 50 ms
    // past its only write.
    return { ...writeInOrder(session, steps), plannedMs: enterTime };
  }

  const gap = strategy.bracketedPaste ? PASTE_CHUNK_GAP_MS : INTER_LINE_DELAY_MS;
  const steps: PacedStep[] = framePieces(message, strategy).map((data, i) => ({ at: delayOffset + i * gap, data }));
  if (!noEnter) steps.push({ at: steps[steps.length - 1].at + PASTE_ENTER_DELAY_MS, data: '\r' });
  return writeInOrder(session, steps);
}

/**
 * Outcome of a {@link submitMessagePaced} attempt. Generic in the caller's own abort
 * vocabulary so this module stays free of mailbox concepts — the delivery layer
 * instantiates `A` with its hold reasons.
 */
export type PacedSubmitResult<A> =
  /**
   * The whole submit — text and, unless `noEnter`, the trailing Enter — reached the PTY.
   *
   * `racedByInput` (Issue #1473) means the terminal's input counter moved between the first
   * byte and the last: something typed into the terminal while our body was going out, so it
   * may have been TRUNCATED (`^U`/`^W`/`^C`) or SUBMITTED EARLY (their Enter carrying our
   * partial text). It is a FLAG, not a hold — the bytes are already on the wire, and re-writing
   * a message that landed is the #1584 re-injection failure this module is forbidden to
   * reproduce.
   *
   * The SHAPE of the damage now depends on the strategy (Issue #1567). On the bracketed path a
   * `\r` inside `ESC[200~ … ESC[201~` is literal, so a human's Enter cannot submit early — it is
   * absorbed INTO our pasted body instead. The flag is right either way; only the operator's
   * "what do I look for" answer differs, which is why the sender-facing warning names all three
   * outcomes. #1567 also shrank the window it covers, because the pacing is now per CHUNK
   * rather than per line: a 100-line frame took `99×10+80` ≈ 1,070 ms to write, and bracketed
   * takes `(chunks−1)×5+80` — ~100 ms for a 2.5 KB body.
   *
   * OMITTED when false, never `racedByInput: false`, so exact `{ status: 'written' }` equality
   * assertions keep meaning what they meant.
   */
  | { status: 'written'; racedByInput?: boolean }
  /** #1198: a scheduled write was dropped mid-pace (the shellper socket died). */
  | { status: 'dropped' }
  /**
   * The bytes went out, but an operator submission bypassed the lock while they did
   * (the ceiling-expired degraded path), so this submit cannot be trusted to have
   * landed intact.
   */
  | { status: 'preempted' }
  /** Another submission held the terminal. NOTHING was written; the caller may retry later. */
  | { status: 'contended' }
  /** The caller's in-lock precheck refused. NOTHING was written. */
  | { status: 'aborted'; abort: A };

/**
 * Paced write of a message (text + trailing Enter unless `noEnter`) performed as ONE
 * submission on the session's per-terminal lock (Issue #1365).
 *
 * This is the mailbox delivery path's write edge. Before #1365 it wrote directly, under
 * the per-agent serializer only, so a gated delivery could interleave with a concurrent
 * `--interrupt`/`--escape` on the same terminal: a `^C` or ESC landing between the text
 * and its Enter cleared or truncated the composer while every byte still reported
 * success, and the row was marked `delivered` for a message the agent never saw whole.
 * Taking the same lock those paths take is what makes that impossible.
 *
 * Two properties are load-bearing and easy to lose in a refactor:
 *
 *   - **`precheck` runs INSIDE the lock**, immediately before the first byte. Acquiring
 *     the lock without it would merely move the race: a delivery that classified a clean
 *     screen, then waited behind another submission, would write onto the screen that
 *     submission just changed. Returning non-null aborts with nothing written.
 *   - **Contention is declined, not queued** (see {@link trySubmitToSession}). The gated
 *     delivery path must never block, because the drainer walks agents sequentially.
 *
 * The returned promise resolves only after the last write (the trailing Enter, unless `noEnter`)
 * has been made, and the terminal's lock is held until then: the lock waits for the write's own
 * {@link PacedWrite.done}, not for its planned duration (Issue #2424). On a held-up event loop
 * the writes run late, so a lock released after the planned time could let the next submission
 * write between our last piece and our Enter. That completion is what makes the per-agent
 * serializer's chaining real. A write the session drops ends the frame and settles the write
 * at once, so a session that dies mid-write releases the lock as `dropped`.
 */
export async function submitMessagePaced<A>(
  session: PacedWriteSession,
  message: string,
  noEnter: boolean,
  precheck: () => A | null,
  clock?: SubmitClock,
  strategy: WriteStrategy = BRACKETED_PASTE,
): Promise<PacedSubmitResult<A>> {
  // Fail LOUD on a missing id rather than keying the lock on `undefined`. Sessions reach
  // this through structurally-typed ports, so a double without an id compiles fine and
  // would silently collapse every per-terminal lock into one global lock — serialization
  // that looks present and is not. A throw here surfaces as a held row (the delivery path
  // never marks a row delivered on a throw), which is the safe failure.
  if (typeof session.id !== 'string' || session.id === '') {
    throw new Error('submitMessagePaced: session.id must be a non-empty string (the per-terminal lock key)');
  }

  // The one thing the lock cannot stop is an operator submission whose wait ceiling expired
  // and wrote anyway. Watch the session's degraded-write counter across our own submission:
  // a bump means a `^C`/ESC bypassed us mid-write, so the composer may have been cleared or
  // truncated under our bytes. Cheaper and more direct than re-classifying the screen — and it
  // is the difference between re-holding the row and falsely reporting a delivery, which is
  // the whole point of Issue #1365. The watch also pins the counter against eviction for
  // exactly as long as we need to compare it; `finally` is what keeps that pin from leaking.
  const bypasses = watchBypasses(session.id);
  try {
    let delivered = true;
    let abort: A | null = null;
    // Sampled inside the lock, immediately before the first byte (below), so the comparison
    // spans exactly the paced write and not the lock wait that preceded it.
    let inputSeqBefore = session.inputSeq;
    // The origin is HARD-CODED here rather than forwarded through a parameter (Issue #1473).
    // A one-arg function is assignable to a two-arg function type, so a wrapper that forgot to
    // pass the origin along would compile cleanly — and its failure mode is the delivery
    // counting its own bytes as human input, i.e. "mail never delivers". Removing the parameter
    // removes the opportunity.
    const tracked: WritableSession = {
      write: (data: string): boolean => {
        const ok = session.write(data, 'delivery');
        if (!ok) delivered = false;
        return ok;
      },
    };

    const ran = await trySubmitToSession(
      session.id,
      () => {
        abort = precheck();
        if (abort !== null) return 0; // refused in-lock: not one byte goes out
        inputSeqBefore = session.inputSeq;
        // Held until the last write has really been made (Issue #2424), not for a planned time.
        return writeMessageToSession(tracked, message, noEnter, 0, strategy).done.then(() => 0);
      },
      clock,
    );

    if (!ran) return { status: 'contended' };
    // Read through a cast: both flags are assigned inside the callback above, which
    // TypeScript's flow analysis does not track back to this scope.
    const refused = abort as A | null;
    if (refused !== null) return { status: 'aborted', abort: refused };
    if (!(delivered as boolean)) return { status: 'dropped' };
    if (bypasses.raced()) return { status: 'preempted' };
    // The prechecks close everything up to the first byte; between the first byte and the
    // trailing Enter there is still an 80 ms-to-seconds window, and by then the bytes are out.
    // So this is a REPORTING signal — flag it and let the caller tell the operator, rather than
    // hold and re-write a message that may well have landed (#1584). Omitted when false.
    if (session.inputSeq !== inputSeqBefore) return { status: 'written', racedByInput: true };
    return { status: 'written' };
  } finally {
    bypasses.release();
  }
}
