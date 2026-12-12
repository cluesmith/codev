/**
 * Typing into an agent from the conversation view (Spec 2141, step 2 of Spec 2136; R13.7 as amended by
 * Spec 2141's detail 5).
 *
 * A line, a key and the hello that asks whether Tower takes them travel as control frames on the
 * terminal's own WebSocket (`ControlMessage`), sent only by a connection that uses them. None of them
 * counts as using the terminal, so none takes or changes its size (Spec 2202).
 *
 * - `line-hello` (page → Tower, `{}`) on every (re)connect; a Tower that takes lines answers
 *   `input-ready` (`{}`) before the `pong` of the page's next `ping`.
 * - `line` ({@link LinePayload}, page → Tower); exactly one `line-result` ({@link LineResultPayload})
 *   answers each, in order.
 * - `key` ({@link KeyPayload}, page → Tower); `key-result` ({@link KeyResultPayload}) answers it. For a
 *   Stop a second `key-result` with the same id may follow within 4 s (R7.3).
 *
 * Tower never logs a line's text.
 */

/** The largest line, in UTF-8 bytes: refused in the box, and rejected by Tower, beyond it. */
export const LINE_MAX_BYTES = 64 * 1024;

/**
 * The longest line Tower types into Claude Code, in UTF-8 bytes (detail 11). Claude Code records a long
 * paste as pasted text, so a line is typed, in pieces at a measured pace; one longer than this could not
 * be typed within detail 7's 0.8 s and is written as one bracketed paste instead. Tower's test holds it
 * to that budget at its pace, with the worst cut a UTF-8 character can force on a piece.
 */
export const LINE_TYPED_MAX_BYTES = 4_700;

/**
 * Whether Tower writes this line as a bracketed paste rather than typing it (detail 11): it holds a tab
 * (typed, a tab would act as a key), or is longer than {@link LINE_TYPED_MAX_BYTES}. Claude Code then
 * records it as pasted text, which the box says. Decided on the line as {@link cleanLine} leaves it.
 */
export function lineIsPasted(text: string): boolean {
  return text.includes('\t') || new TextEncoder().encode(text).length > LINE_TYPED_MAX_BYTES;
}

/**
 * Claude Code's placeholder for a paste (`[Pasted text #2 +5 lines]`), in its input box and in its
 * queue and record: a line written as a paste may show as one (details 4 and 11, C4). Test it on text
 * whose white space runs are single spaces, trimmed.
 */
export const PASTE_PLACEHOLDER = /^\[Pasted text #\d+[^\]]*\]$/u;

/** `line` (page → Tower): one line from the box. `id` counts from 1 on each connection. */
export interface LinePayload {
  id: number;
  text: string;
  attachments?: string[];
}

/**
 * What became of a line:
 * - `written`: Tower wrote it into Claude Code's empty input box, with its Enter;
 * - `busy`: nothing written: another write held the terminal past 2 s, or no settled reading of the
 *   box came within 1 s (detail 7, detail 8);
 * - `composer-busy`: nothing written: the box holds text;
 * - `not-ready`: nothing written: no input box on screen (a dialog, a start-up screen);
 * - `not-writable`: nothing written: the terminal cannot be written to;
 * - `dropped`: the terminal stopped taking bytes partway through: part of the line may be in the box;
 * - `interrupted`: written, but another writer wrote over it (a Stop that gave up waiting for it);
 * - `rejected`: nothing written: not a line Tower takes (malformed, too long, nothing but white space,
 *   not a Claude Code terminal, or one already pending on this connection).
 */
export type LineStatus =
  | 'written'
  | 'busy'
  | 'composer-busy'
  | 'not-ready'
  | 'not-writable'
  | 'dropped'
  | 'interrupted'
  | 'rejected';

/** `line-result` (Tower → page): the answer to the `line` with the same id. */
export interface LineResultPayload {
  id: number;
  status: LineStatus;
}

/** The keys a page may press: Stop, Press Enter, the mode key (step 3) and Clear it. */
export type InputKey = 'escape' | 'enter' | 'shift-tab' | 'clear-composer';

/** `key` (page → Tower). */
export interface KeyPayload {
  id: number;
  key: InputKey;
}

/**
 * What became of a key (detail 5): `written`; `not-writable`; `not-ready` (nothing written because of
 * what is on screen); `busy` (no settled reading of the screen); `rejected` (a key this Tower does not
 * press here: `shift-tab` in step 2, or a terminal that is not Claude Code's).
 */
export type KeyStatus = 'written' | 'not-writable' | 'not-ready' | 'busy' | 'rejected';

/**
 * What on screen refused a key (`not-ready`, detail 5; C2–C4):
 * - `no-box`: no input box on screen: a dialog only a person answers, a first-run screen, or a screen
 *   Tower does not know (C2);
 * - `not-working`: Stop, and Claude Code shows itself idle (C3);
 * - `box-holds-text`: Stop, and Claude Code's box holds text: Claude Code then draws no sign of
 *   working, so the screen cannot say whether Esc would stop a turn or act on that text;
 * - `box-empty`: Clear it, and the box is already empty;
 * - `not-the-line`: Press Enter, and the box does not hold this connection's last line (C4).
 */
export type KeyRefusal = 'no-box' | 'not-working' | 'box-holds-text' | 'box-empty' | 'not-the-line';

/** `key-result` (Tower → page). */
export interface KeyResultPayload {
  id: number;
  status: KeyStatus;
  /** With `not-ready`: what on screen refused it. */
  refusal?: KeyRefusal;
  /** After a Stop: Claude Code's box holds text. */
  composerBusy?: boolean;
  /** After a Stop: that text is this connection's last line, handed back (R7.3). */
  handedBack?: boolean;
}

/**
 * After a Stop (C3, R7.3): how long Tower watches Claude Code's box for the hand-back, and the longest
 * the page shows Stop as stopping and takes no press.
 */
export const STOP_WATCH_MS = 4_000;

/** A line with its control characters removed, and how many there were (detail 3). */
export interface CleanedLine {
  text: string;
  removed: number;
}

/**
 * Every control character (Unicode `Cc`: C0, DEL and C1) but newline and tab. In a terminal they act as
 * keys: Esc, Ctrl+C, a C1 CSI.
 */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

/**
 * A line as Tower writes it (detail 3): `\r\n` and `\r` turned into newlines, then every other control
 * character but newline and tab removed, counted in `removed`. Null when nothing but white space is
 * left: an empty box, which the page does not send and Tower rejects. The page and Tower both use it.
 */
export function cleanLine(text: string): CleanedLine | null {
  const lines = text.replace(/\r\n?/gu, '\n');
  let removed = 0;
  const cleaned = lines.replace(CONTROL, () => {
    removed += 1;
    return '';
  });
  return cleaned.trim() === '' ? null : { text: cleaned, removed };
}

/**
 * Claude Code's commands that, typed bare, open a menu or a full-screen screen in the terminal (Spec
 * 2136 R10.2): the box does not send one and offers Open terminal instead; the same command with
 * arguments (`/model haiku`) is sent. Part of the contract for the Claude Code version it was checked
 * against (R11.1): the release contract check reads this list.
 */
export const CLAUDE_MENU_COMMANDS: readonly string[] = [
  '/model',
  '/config',
  '/resume',
  '/permissions',
  '/mcp',
  '/agents',
  '/hooks',
  '/login',
  '/logout',
];

/**
 * The menu command this line is, bare (R10.2), or null. White space around it and its letters' case do
 * not change it: `/model` and ` /Model ` are both the menu; `/model haiku` is not.
 */
export function menuCommand(text: string): string | null {
  const bare = text.trim().toLowerCase();
  return CLAUDE_MENU_COMMANDS.find(command => command === bare) ?? null;
}
