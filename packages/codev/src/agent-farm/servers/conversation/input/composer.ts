/**
 * A settled reading of an agent's input box (Spec 2141, detail 8; C1, C3, C4; Spec 2414, R4), the one
 * notion of "what the box holds" that lines and the view's keys are decided on. Written for Claude Code
 * and read per program since Spec 2414: what differs between Claude Code's box and Codex's is the
 * session's input profile (`profiles.ts`), and every rule below that names Claude Code is its profile's.
 *
 * Claude Code redraws its screen in pieces: about 40% of the pieces it sends while it works end halfway
 * through a frame (step 1's measurement), so a look at the screen mirror at an arbitrary moment can find
 * a half-drawn box. A reading here counts only when:
 *
 *   - every byte the terminal has sent is parsed into the mirror (`SessionScreen.peek()`);
 *   - nothing was written to the terminal in the last {@link INPUT_SETTLE_BEFORE_WRITE_MS} (the delivery
 *     gate's input settle), so a line right behind another line, a Stop or a keystroke sees what that
 *     drew;
 *   - the mirror shows a whole frame: Claude Code hides the cursor while it draws a frame and shows it
 *     when the frame is done (`isWholeFrame`, the live card's rule). One exception, found in the
 *     recordings: Claude Code draws its dialogs (an ask, a first-run screen, the account dialog) and
 *     most panels with the cursor hidden and leaves it hidden while they wait. A reading with it hidden still
 *     counts when it shows one of those screens, because such a reading can only refuse (it reads
 *     `none`): a line or a key is never written on it, and a half-drawn frame mistaken for a dialog
 *     costs one refusal that names the screen.
 *
 * The box is then read with the render gate's own classifier, as it is (`classifyBuffer`): empty,
 * holding text, or not there. A command echoed above an open panel, where no key may go, is no box: the
 * gate says so (Issue #2310), and the view has no rule of its own for it. The mailbox's
 * composer-stability clock (#1664) is not used: it needs the box unchanged across readings for 250 ms,
 * a rule of time, where this decides from one reading, so the tests can cut Claude Code's recorded
 * output at every byte and know the answer.
 *
 * Codex (Spec 2414, M5) draws the same way, every frame inside a synchronized update with the cursor
 * hidden and shown at its end, so the same rule holds for it; the screen it leaves with the cursor hidden
 * is its approval dialog. After a resize it draws nothing for seconds, a line pasted meanwhile not drawn
 * either, while the mirror shows its old frame re-wrapped: no reading counts until it has drawn a frame,
 * with nothing written to it before (`SessionScreen.drawnSinceResize`), or its profile's quiet
 * (`resizeQuietMs`) has passed (R4.4), and a look that meets the quiet waits it out. Its box counts only with the rule Codex draws under it (`ruleBelowBox`): a draft
 * whose second row starts `~/` or `gpt-` would otherwise end the region on its own text and read empty.
 *
 * A session is read with its own profile (`BoxSession.input`), given by the line channel from the agent's
 * harness; a caller that reads Claude Code's box alone (the interrupt watch, the account dialog) names
 * Claude Code's (`boxSession`).
 *
 * The rows above the box are read here too (`readAboveBox`), for the interrupt watch (R7.5): the turn's
 * prompt as echoed, and whether Claude Code's interrupt row is under it.
 */

import type { Terminal as HeadlessTerminal } from '@xterm/headless';
import { IMAGE_PLACEHOLDER, leadingImagePlaceholders } from '@cluesmith/codev-types';
import { isRecognisedScreen, type RecognisedScreenDetail } from '@cluesmith/codev-sdk/hold-verdict';
import type { PtySession } from '../../../../terminal/pty-session.js';
import type { ScreenView } from '../../../../terminal/session-screen.js';
import type { InputBoxSeen } from '../../agent-state/store.js';
import { CLAUDE_PROFILE } from '../../gate-profiles.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from '../../mailbox-delivery.js';
import { panelOn } from '../../first-run-screens.js';
import { classifyBuffer, isLocated, locateComposerRegion } from '../../render-gate.js';
import { COMPOSER_MARKER, COMPOSER_RULE, INTERRUPTED_ROW, RESULT_ROW, isWholeFrame } from '../live/contract.js';
import type { InputProfile } from './profiles.js';

/** What a reading needs of a live session: its screen mirror, when it last had input and when it was last resized. */
export type BoxScreen = Pick<PtySession, 'gateScreen' | 'lastInputAt' | 'lastResizeAt'>;

/** A live session as its box is read: its screen and input time, and its program's input profile. */
export type BoxSession = BoxScreen & { readonly input: InputProfile };

/**
 * `session` read with `input`'s rules: its mirror and input time read through it at each reading, never
 * copied, so a look that reads again sees what changed.
 */
export function boxSession(session: BoxScreen, input: InputProfile): BoxSession {
  return {
    get gateScreen() {
      return session.gateScreen;
    },
    get lastInputAt() {
      return session.lastInputAt;
    },
    get lastResizeAt() {
      return session.lastResizeAt;
    },
    input,
  };
}

/**
 * Why a reading is not settled: no mirror yet (`no-screen`), output not yet parsed (`unparsed`), a resize
 * the program has not drawn after within its quiet (`resize`, Spec 2414 R4.4), input within the settle
 * (`input`), or a frame still being drawn (`drawing`).
 */
export type UnsettledWhy = 'no-screen' | 'unparsed' | 'resize' | 'input' | 'drawing';

/** A settled reading: what the box holds, and whether the program shows itself working (detail 9). */
export type SettledBox =
  | { settled: true; box: 'empty'; working: boolean }
  /**
   * `text`: the box's rows as drawn, the marker and the continuation indent taken off; `rows`, how many
   * rows that is; `caretAtEnd`, the cursor (the box's caret) on the last of them, past its last
   * character; `caretOnLastRow`, the cursor on the last of them, wherever on it (Spec 2414, R6.2); `dim`,
   * a character drawn dim among them (a suggestion, a hint: not the person's text).
   */
  | { settled: true; box: 'text'; text: string; working: boolean; rows: number; caretAtEnd: boolean; caretOnLastRow: boolean; dim: boolean }
  /**
   * No input box on screen. `screen` names one only a person answers (C2: a first-run screen, the
   * account dialog, another choice dialog); `ask` says an ask's dialog is up (a permission, a
   * question, a plan: R9.6), which counts as working.
   */
  | { settled: true; box: 'none'; working: boolean; screen: RecognisedScreenDetail | null; ask: boolean };

export type BoxReading = { settled: false; why: UnsettledWhy } | SettledBox;

/**
 * The box's text: its rows as drawn, the profile's marker and the space after it (Claude Code draws a
 * no-break space there) off the first row, the two-space indent off the rest.
 */
function boxText(lines: readonly string[], markerRow: number, endRow: number, marker: RegExp): string {
  return lines
    .slice(markerRow, endRow)
    .map((line, i) => (i === 0 ? line.replace(marker, '').replace(/^[ \u00a0]/u, '') : line.replace(/^ {1,2}/u, '')))
    .join('\n')
    .trimEnd();
}

/**
 * One reading of the session's box at `now` (detail 8), with the session's input profile, synchronous:
 * nothing can change the mirror while it reads. A caller that writes on what it read does so in the same
 * synchronous step.
 */
export function readBox(session: BoxSession, now: number): BoxReading {
  const screen = session.gateScreen;
  if (!screen) return { settled: false, why: 'no-screen' };
  const view = screen.peek();
  if (view === null) return { settled: false, why: 'unparsed' };
  if (inResizeQuiet(session, now)) return { settled: false, why: 'resize' };
  // Positive `>=`, as the delivery gate's own: an input time that is not a number is not settled.
  if (!(now - session.lastInputAt >= INPUT_SETTLE_BEFORE_WRITE_MS)) return { settled: false, why: 'input' };

  const { term, cols, rows } = view;
  const { input } = session;
  const verdict = classifyBuffer(term, cols, rows, input.gate);
  const located = locateComposerRegion(term, rows, input.gate);
  const lines = isLocated(located) ? located.lines : viewportLines(term, rows);
  // A box the profile cannot bound (Spec 2414: no rule drawn under it) is not read as one.
  const bounded = isLocated(located) && (!input.ruleBelowBox || COMPOSER_RULE.test(located.lines[located.endRow] ?? ''));
  let reading: SettledBox;
  if (verdict.clean && (!input.ruleBelowBox || bounded)) {
    // Whatever footer the screen ends in: an empty box is the render gate's word, the one mail is
    // delivered on, and no recorded panel gives it.
    const working = isLocated(located) && input.working(lines, located.markerRow, located.endRow);
    reading = { settled: true, box: 'empty', working };
  } else if (isRecognisedScreen(verdict.detail)) {
    reading = { settled: true, box: 'none', working: false, screen: verdict.detail, ask: false };
  } else if (input.askOn(lines)) {
    reading = { settled: true, box: 'none', working: true, screen: null, ask: true };
  } else if (verdict.detail === 'user-text' && isLocated(located) && bounded) {
    const text = boxText(lines, located.markerRow, located.endRow, input.gate.markerPattern);
    const working = input.working(lines, located.markerRow, located.endRow);
    reading = { settled: true, box: 'text', text, working, ...textFacts(term, cols, located, text) };
  } else {
    reading = { settled: true, box: 'none', working: false, screen: null, ask: false };
  }

  if (isWholeFrame(screen.cursorHidden)) return reading;
  // The cursor is hidden: a frame being drawn, or a dialog or panel the program leaves it hidden under.
  // Only their reading counts, and it can only refuse.
  if (reading.box === 'none' && input.hiddenCounts(reading, lines)) return reading;
  return { settled: false, why: 'drawing' };
}

/**
 * Whether the session is in its program's quiet after a resize (Spec 2414, R4.4): the profile has one,
 * it has not passed since the last resize, and the mirror has seen no frame since that counts (none, or
 * only frames after input reached the program in the quiet). Positive `>=`, as the input settle's: a
 * resize time that is not a number is not past.
 */
function inResizeQuiet(session: BoxSession, now: number): boolean {
  const quiet = session.input.resizeQuietMs;
  if (quiet <= 0 || session.gateScreen?.drawnSinceResize !== false) return false;
  return !(now - session.lastResizeAt >= quiet);
}

/**
 * Whether Claude Code has its input box back, so that an ask it reported can be over: it reports
 * nothing when a person answers one. Null when the reading is not settled, which proves nothing.
 *
 * Taking an open prompt for an answered one is the worst mistake here, so this asks for more than
 * {@link readBox} does. That needs a whole frame with the box on it, the cursor in the box unless it is
 * empty, and no ask, panel or screen only a person answers. Here the screen must not end in the footer
 * of a dialog or panel either, whatever box is drawn above it.
 *
 * It is `idle` when the box is empty and nothing on the screen says that Claude Code is working. Text in
 * the box, with no such sign, does not say which: a person can type at any time.
 */
export function readBoxBack(session: BoxSession, now: number): InputBoxSeen | null {
  const reading = readBox(session, now);
  if (!reading.settled) return null;
  if (reading.box === 'none') return { back: false };
  const { term, rows } = session.gateScreen!.peek()!; // what `readBox` has just read
  if (panelOn(viewportLines(term, rows))) return { back: false };
  return { back: true, idle: reading.working ? false : reading.box === 'empty' ? true : null };
}

/** Where the box's text ends on screen and whether any of it is drawn dim (Issue #2260). */
function textFacts(
  term: HeadlessTerminal,
  cols: number,
  located: { top: number; markerRow: number; endRow: number; cursorRow: number; cursorCol: number },
  text: string,
): { rows: number; caretAtEnd: boolean; caretOnLastRow: boolean; dim: boolean } {
  const buf = term.buffer.active;
  const cell = buf.getNullCell();
  const rows = text.split('\n').length;
  const lastRow = located.markerRow + rows - 1;
  let lastCol = -1;
  let dim = false;
  for (let row = located.markerRow; row < located.endRow; row += 1) {
    const line = buf.getLine(located.top + row);
    if (!line) continue;
    for (let col = row === located.markerRow ? 1 : 0; col < cols; col += 1) {
      line.getCell(col, cell);
      const ch = cell.getChars();
      if (ch === '' || /^\s$/u.test(ch)) continue;
      if (cell.isDim()) dim = true;
      if (row === lastRow) lastCol = col;
    }
  }
  return { rows, caretAtEnd: located.cursorRow === lastRow && located.cursorCol > lastCol, caretOnLastRow: located.cursorRow === lastRow, dim };
}

/** A box reading that holds text. */
export type TextReading = Extract<SettledBox, { box: 'text' }>;

/**
 * The box's draft when the view can read it whole off the screen (Issue #2260), else null. Only a box of
 * one row is: Claude Code word-wraps its box (the captures at 40 and 110 columns), so a row ended by the
 * wrap and one ended by a typed new line are drawn alike, and which it was cannot be read. A placeholder
 * stands for text the screen does not show, and a dim character is Claude Code's, not the person's.
 * Trailing spaces are not drawn, so they are not read.
 */
export function readableDraft(reading: TextReading, input: InputProfile): string | null {
  if (reading.rows !== 1 || reading.dim || input.boxPlaceholder.test(reading.text)) return null;
  return reading.text;
}

/** The last line written on a connection: what Press Enter and the hand-back compare the box with. */
export interface LastLine {
  text: string;
  /** The box may show it as the program's paste placeholder (Claude Code: `lineIsPasted`; Codex: past 1,000 characters). */
  pasted: boolean;
  /** How many images it carried (Spec 2337): the box shows one placeholder for each, before its text. None when absent. */
  images?: number;
}

/** A text with every kind of white space taken out: the box wraps a line onto rows and draws no-break spaces. */
function bare(text: string): string {
  return text.replace(/[\s\u00a0]+/gu, '');
}

/**
 * How many image placeholders (`[Image #3]`) the box's text holds (Spec 2337 R4.1), counted with its
 * white space taken out: Claude Code word-wraps its box, and on a narrow terminal `[Image` and `#3]` fall
 * on two rows.
 */
export function countImagePlaceholders(boxText: string): number {
  return bare(boxText).match(IMAGE_PLACEHOLDER)?.length ?? 0;
}

/**
 * Whether the box's text is exactly `count` image placeholders and nothing else, white space aside (Spec
 * 2337 R4.1). Not "at least": a placeholder that is not the line's (an image Claude Code finished reading
 * after its cancelled line was emptied out of the box, R4.8) would stand for a path still drawn as text,
 * which Enter would send as words.
 */
export function holdsOnlyImages(boxText: string, count: number): boolean {
  return countImagePlaceholders(boxText) === count && bare(boxText).replace(IMAGE_PLACEHOLDER, '') === '';
}

/**
 * Whether the box's text, as read, is exactly `text` (Issue #2260): what a draft is moved, emptied or
 * sent on. Exact but for white space the screen does not show: at a row break (Claude Code's word wrap
 * drops the space it breaks at, keeps trailing spaces it does not draw, and a typed new line looks the
 * same) and at the text's end; a no-break space reads as a space. A continuation row's own leading
 * spaces are text (`boxText` has taken off Claude Code's indent). `foo bar` is not `foobar`, nor
 * `foo  bar`, nor `foo` over `  bar`. Never by a paste placeholder.
 */
export function holdsDraft(boxText: string, text: string): boolean {
  const want = text.replace(/\u00a0/gu, ' ').trimEnd();
  const rows = boxText.replace(/\u00a0/gu, ' ').split('\n').map(row => row.trimEnd());
  if (want.trim() === '' || rows.every(row => row.trim() === '')) return false;
  let at = 0;
  for (const [i, row] of rows.entries()) {
    // At a break, some of the text's white space there may be unseen: as much as leaves the row's own.
    let unseen = 0;
    if (i > 0) {
      let run = 0;
      while (at + run < want.length && /\s/u.test(want[at + run]!)) run += 1;
      while (unseen <= run && !want.startsWith(row, at + unseen)) unseen += 1;
      if (unseen > run) return false;
    } else if (!want.startsWith(row, at)) {
      return false;
    }
    at += unseen + row.length;
  }
  return at === want.length;
}

/**
 * Whether the box's text, as read, is `line` (C4, R7.3): exactly as many image placeholders at its start
 * as the line had images (Spec 2337 R5.7), then its text white space aside, or the program's paste
 * placeholder (`input`'s). A line of images alone is its placeholders and nothing after them.
 */
export function holdsLine(boxText: string, line: LastLine, input: InputProfile): boolean {
  if (bare(boxText) === '') return false;
  const rest = leadingImagePlaceholders(boxText, line.images ?? 0);
  if (rest === null) return false;
  const held = bare(rest);
  if (held === bare(line.text)) return true;
  return line.pasted && input.pastePlaceholder.test(rest.replace(/[\s\u00a0]+/gu, ' ').trim());
}

/** The viewport's rows, right-trimmed, as the classifier reads them: for a screen with no box located. */
function viewportLines(term: HeadlessTerminal, rows: number): string[] {
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < rows; i += 1) lines.push(buf.getLine(buf.viewportY + i)?.translateToString(true).trimEnd() ?? '');
  return lines;
}

/** What the rows above Claude Code's box say of the turn shown there (Spec 2141 R7.5). */
export interface AboveBox {
  /** Claude Code's interrupt row is drawn under the turn's prompt: the turn was interrupted. */
  interrupted: boolean;
  /** The turn's prompt as echoed above the box: its rows joined, the marker and indent off; null when none is found. */
  prompt: string | null;
}

/**
 * Read the rows above Claude Code's box, scrollback included, up to the turn's prompt: the nearest row
 * above the box that starts with the composer's marker (the turn's prompt as Claude Code echoes it, or
 * a line queued in the turn, which is its latest). An interrupt row found on the way is under that
 * prompt; one above it is an earlier turn's. Synchronous, on a view nothing is fed into meanwhile. Null
 * when no box is located, or on the alternate screen.
 */
export function readAboveBox(view: ScreenView): AboveBox | null {
  const buf = view.term.buffer.active;
  if (buf.type !== 'normal') return null;
  const located = locateComposerRegion(view.term, view.rows, CLAUDE_PROFILE);
  if (!isLocated(located)) return null;
  const row = (i: number): string => buf.getLine(i)?.translateToString(true).trimEnd() ?? '';
  const marker = located.top + located.markerRow;
  let interrupted = false;
  for (let i = marker - 1; i >= 0; i -= 1) {
    const line = row(i);
    if (i === marker - 1 && COMPOSER_RULE.test(line)) continue;
    if (INTERRUPTED_ROW.test(line)) interrupted = true;
    else if (COMPOSER_MARKER.test(line)) return { interrupted, prompt: echoedPrompt(row, i, marker) };
  }
  return { interrupted, prompt: null };
}

/** The prompt echoed from row `first`: that row, the marker and the space after it off, and the indented rows under it. */
function echoedPrompt(row: (i: number) => string, first: number, below: number): string {
  const rows = [row(first).replace(COMPOSER_MARKER, '').replace(/^[ \u00a0]/u, '')];
  for (let i = first + 1; i < below; i += 1) {
    const line = row(i);
    if (!/^ {2}\S/u.test(line) || RESULT_ROW.test(line)) break;
    rows.push(line.slice(2));
  }
  return rows.join('\n').trimEnd();
}

/** How long a line or a key looks for a settled reading before answering `busy` (C1, detail 7). */
export const BOX_LOOK_MS = 1000;

/** How often it looks again. */
export const BOX_LOOK_INTERVAL_MS = 50;

/** The time and the sleeper {@link lookForSettledBox} runs on; real ones by default. */
export interface BoxClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** The real clock: `Date.now` and timers. */
export const realBoxClock: BoxClock = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)),
};

/** What {@link lookForSettledBox} came to: `act`'s value on a settled reading, or why none came. */
export type LookOutcome<T> = { settled: true; value: T } | { settled: false; why: UnsettledWhy };

/**
 * Read the box every {@link BOX_LOOK_INTERVAL_MS} until a settled reading or `until` (on `clock`), at
 * least once. On the first settled reading it calls `act` with it **in the same synchronous step**, so
 * a caller writes on exactly the screen it read: a turn that ends, a dialog that opens or a box that
 * fills before the write is part of the reading, never after it.
 *
 * A reading within a resize's quiet (`resize`, Spec 2414 R4.4) moves the look's end to the quiet's end
 * plus {@link BOX_LOOK_MS}, so a line put just after a resize is written once the program has drawn,
 * not refused. Never past `until` plus the profile's quiet: a resize after resize cannot keep a look,
 * and the lock its caller holds, open longer than that.
 */
export async function lookForSettledBox<T>(
  session: BoxSession,
  until: number,
  act: (reading: SettledBox) => T,
  clock: BoxClock = realBoxClock,
): Promise<LookOutcome<T>> {
  const latest = until + session.input.resizeQuietMs;
  let end = until;
  for (;;) {
    const reading = readBox(session, clock.now());
    if (reading.settled) return { settled: true, value: act(reading) };
    if (reading.why === 'resize') {
      const quietOver = session.lastResizeAt + session.input.resizeQuietMs + BOX_LOOK_MS;
      if (quietOver > end) end = Math.min(quietOver, latest);
    }
    const left = end - clock.now();
    if (left <= 0) return { settled: false, why: reading.why };
    await clock.sleep(Math.min(BOX_LOOK_INTERVAL_MS, left));
  }
}

/** What {@link waitForPlaceholders} came to. */
export type PlaceholdersOutcome = 'shown' | 'not-shown' | 'stopped';

/**
 * After a line's image path was pasted (Spec 2337 R4.1, R4.2): read the box every
 * {@link BOX_LOOK_INTERVAL_MS} until a settled reading shows exactly `count` image placeholders and
 * nothing else ({@link holdsOnlyImages}: `shown`), `until` passes on `clock` (`not-shown`), or `stop()`
 * says to stop (`stopped`: the line was cancelled, or an operator passed the lock). It reads, never writes.
 *
 * There is no early end on the path drawn in the box as text: a good image shows that way too until
 * Claude Code has read it (2.2 s for one near the size limit, measured). The box held nothing before the
 * line's first paste, so it holds the line's placeholders alone; with anything more in it, the line is
 * refused rather than sent.
 */
export async function waitForPlaceholders(
  session: BoxSession,
  count: number,
  until: number,
  clock: BoxClock = realBoxClock,
  stop: () => boolean = () => false,
): Promise<PlaceholdersOutcome> {
  for (;;) {
    if (stop()) return 'stopped';
    const reading = readBox(session, clock.now());
    if (reading.settled && reading.box === 'text' && holdsOnlyImages(reading.text, count)) return 'shown';
    const left = until - clock.now();
    if (left <= 0) return 'not-shown';
    await clock.sleep(Math.min(BOX_LOOK_INTERVAL_MS, left));
  }
}
