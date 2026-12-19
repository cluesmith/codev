/**
 * Typing into an agent from the conversation view (Spec 2141, step 2 of Spec 2136; R13.7 as amended by
 * Spec 2141's detail 5).
 *
 * A line, a key and the hello that asks whether Tower takes them travel as control frames on the
 * terminal's own WebSocket (`ControlMessage`), sent only by a connection that uses them. None of them
 * counts as using the terminal, so none takes or changes its size (Spec 2202).
 *
 * - `line-hello` (page → Tower, `{}`) on every (re)connect; a Tower that takes lines answers
 *   `input-ready` ({@link InputReadyPayload}) before the `pong` of the page's next `ping`.
 * - `line` ({@link LinePayload}, page → Tower); exactly one `line-result` ({@link LineResultPayload})
 *   answers each, in order. A line may carry images (Spec 2337), offered when `input-ready` says
 *   `images: true`.
 * - `key` ({@link KeyPayload}, page → Tower); `key-result` ({@link KeyResultPayload}) answers it. For a
 *   Stop a second `key-result` with the same id may follow within 4 s (R7.3).
 * - `draft` ({@link DraftPayload}, page → Tower; Issue #2260), offered when `input-ready` says
 *   `drafts: true`; exactly one `draft-result` ({@link DraftResultPayload}) answers each.
 *
 * Tower never logs a line's text.
 */

import { inUploadFolder, uploadKind } from './paste-image.js';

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

/**
 * A placeholder anywhere in Claude Code's input box: a paste's (`[Pasted text #2 +5 lines]`) or an
 * image's (`[Image #1]`). The box then holds text the screen does not show (Issue #2260).
 */
export const BOX_PLACEHOLDER = /\[(?:Pasted text|Image) #\d+[^\]]*\]/u;

/**
 * Codex's placeholder for a paste (`[Pasted Content 1659 chars]`), in its input box (Spec 2414, M1): it
 * draws one for a paste of more than {@link CODEX_PASTE_SHOWN_PAST_CHARS} characters, and records the
 * text itself, never this. Test it on text whose white space runs are single spaces, trimmed.
 */
export const CODEX_PASTE_PLACEHOLDER = /^\[Pasted Content \d+ chars\]$/u;

/**
 * A placeholder anywhere in Codex's input box: a paste's (`[Pasted Content 1001 chars]`) or an image's
 * (`[Image #1]`, Claude Code's form). The box then holds text the screen does not show.
 */
export const CODEX_BOX_PLACEHOLDER = /\[(?:Pasted Content \d+ chars|Image #\d+)\]/u;

/**
 * The longest paste Codex shows in its box as the text itself (Spec 2414, M1: 1,000 characters drawn as
 * text, 1,001 as its placeholder), counted in code points.
 */
export const CODEX_PASTE_SHOWN_PAST_CHARS = 1_000;

/** Whether Codex would show `text`, pasted into its box, only as its placeholder (Spec 2414, R6.1, R7.2). */
export function codexShowsAsPlaceholder(text: string): boolean {
  return [...text].length > CODEX_PASTE_SHOWN_PAST_CHARS;
}

/**
 * `input-ready` (Tower → page), the answer to `line-hello`. An older Tower's is `{}`, or says less: what
 * it does not say, it does not take.
 */
export interface InputReadyPayload {
  /** Tower moves drafts between the view's box and Claude Code's (Issue #2260). */
  drafts?: true;
  /** Tower takes a line's `attachments` on this terminal: its agent is Claude Code (Spec 2337 R2.3). */
  images?: true;
}

/** The most images one line carries (Spec 2337 R3.5, R4.4). */
export const LINE_IMAGES_MAX = 4;

/**
 * How long Tower waits, from pasting an image's path, for Claude Code to show the image attached (Spec
 * 2337 R4.2, R4.4): about twice the 2.2 s it took for an image near the size limit on a busy machine. The
 * page adds this, per image, to its wait for a line's answer.
 */
export const IMAGE_ATTACH_WAIT_MS = 5_000;

/**
 * How long the page lets a line await its `line-result` before it takes the connection as stale (Spec
 * 2141 detail 7: Tower answers a line within about 4 s). A line with images may be held longer by
 * {@link IMAGE_ATTACH_WAIT_MS} per image (Spec 2337 R4.4): {@link lineAnswerWaitMs}.
 */
export const LINE_ANSWER_WAIT_MS = 10_000;

/** The page's wait for the answer to a line carrying `images` images (Spec 2337 R4.4). */
export function lineAnswerWaitMs(images: number): number {
  return LINE_ANSWER_WAIT_MS + IMAGE_ATTACH_WAIT_MS * images;
}

/**
 * Claude Code's placeholder for an attached image (`[Image #3]`), in its box, its queue and its record.
 * Global, for counting with `match`; white space may stand inside it, as where Claude Code's box wraps
 * it onto two rows (`[Image` over `#3]`), or none, in a text with its white space taken out.
 */
export const IMAGE_PLACEHOLDER = /\[Image[\s ]*#\d+\]/gu;

/** One image placeholder at the start of a text, white space before it aside. */
const LEADING_IMAGE_PLACEHOLDER = /^[\s ]*\[Image[\s ]*#\d+\]/u;

/**
 * `text` with exactly `count` image placeholders taken off its start, and the white space around them
 * (Spec 2337 R5.2, R5.7, R6.3): what a prompt or Claude Code's box holds after the images a line put
 * there. Null when the text starts with fewer. Only those leading placeholders are taken: a person's
 * own text that reads `[Image #1]`, after them or past `count`, stays text. With `count` 0, `text` as it is.
 */
export function leadingImagePlaceholders(text: string, count: number): string | null {
  if (count <= 0) return text;
  let rest = text;
  for (let taken = 0; taken < count; taken += 1) {
    const placeholder = LEADING_IMAGE_PLACEHOLDER.exec(rest);
    if (placeholder === null) return null;
    rest = rest.slice(placeholder[0].length);
  }
  return rest.replace(/^[\s ]+/u, '');
}

/**
 * Whether a line is a command (Spec 2337 R2.2, R3.7): its text, as {@link cleanLine} leaves it and
 * trimmed, starts with `/`. Claude Code reads a command only at the start of its box, where a line's
 * images would be, so a command carries none. The page and Tower both use it.
 */
export function lineIsCommand(text: string): boolean {
  return cleanLine(text)?.text.trim().startsWith('/') ?? false;
}

/**
 * A line ending in an `@` word (Spec 2141): Claude Code's file picker is open after it, so whatever comes
 * next must follow one space, which closes it.
 */
export const ENDS_IN_AT_WORD = /(?:^|\s)@\S*$/u;

/** The word before a document's path in a line (Issue #2460). */
export const ATTACHED_PREFIX = 'Attached: ';

/**
 * A line's text with its documents (Issue #2460): the person's own text, then each document's path on a
 * line of its own, as `Attached: <path>`. Claude Code makes no placeholder for a path that is not an
 * image, so a document goes as words the agent reads, and the leading word keeps a line of documents
 * alone from starting with `/`. Tower writes this; the page compares the record with it. With no
 * documents, `text` as it is.
 */
export function withAttached(text: string, documents: readonly string[]): string {
  if (documents.length === 0) return text;
  const attached = documents.map(file => `${ATTACHED_PREFIX}${file}`).join('\n');
  if (text.trim() === '') return attached;
  return `${text}${ENDS_IN_AT_WORD.test(text) ? ' ' : ''}\n${attached}`;
}

/**
 * A prompt's text and the documents {@link withAttached} put at its end: each last line that is
 * `Attached: <path>` with a path named as one of Tower's documents (`uploadKind`: `paste-<uuid>-…`) in
 * a folder named as Tower's uploads folder. Any other line stays text: the person's own words that read
 * `Attached: …` are taken for a document only if they name such a file, random id and all.
 */
// Bracketed paste records its contents inside <pasted_content>; the closing tag keeps those
// Attached: lines from being lifted as trailing document paths.
export function splitAttached(text: string): { text: string; documents: string[] } {
  const lines = text.replace(/\r\n?/gu, '\n').split('\n');
  const documents: string[] = [];
  while (lines.length > 0) {
    const last = lines[lines.length - 1].trim();
    if (last === '' && documents.length === 0) {
      lines.pop();
      continue;
    }
    if (!last.startsWith(ATTACHED_PREFIX)) break;
    const file = last.slice(ATTACHED_PREFIX.length).trim();
    if (uploadKind(file) !== 'document' || !inUploadFolder(file)) break;
    documents.unshift(file);
    lines.pop();
  }
  return documents.length === 0 ? { text, documents } : { text: lines.join('\n').trimEnd(), documents };
}

/**
 * `line` (page → Tower): one line from the box. `id` counts from 1 on each connection.
 *
 * `attachments` (Spec 2337 R2): the paths Tower's `paste-image` route answered for the line's images,
 * in the order attached, at most {@link LINE_IMAGES_MAX}. Tower takes only its own uploads, and none on
 * a command ({@link lineIsCommand}). With attachments `text` may be empty: a line of images alone.
 * Sent only to a Tower whose `input-ready` said `images: true`. Since Issue #2460 an attachment may be a
 * document (`uploadKind`): Tower pastes the images, then writes the text with the documents' paths after
 * it ({@link withAttached}).
 */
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
 * - `interrupted`: written, but another writer wrote over it (a Stop that gave up waiting for it); for a
 *   line with images, an operator passed the lock between its writes, and Tower wrote no further: part
 *   of the line may be in the box, without its Enter (Spec 2337 R4.5);
 * - `rejected`: nothing written: not a line Tower takes (malformed, too long, nothing but white space
 *   and no images, attachments that are not Tower's own uploads or on a command, not a Claude Code
 *   terminal, or one already pending on this connection);
 * - `image-missing`: nothing written: an image the line names was one of Tower's uploads and is no
 *   longer there (removed after a day; Spec 2337 R2.2);
 * - `image-not-attached`: Claude Code did not show an image attached within {@link IMAGE_ATTACH_WAIT_MS}
 *   of its path's paste: no text and no Enter written, and what was written stays in its box (R4.2);
 * - `cancelled`: the sending page's Stop cancelled the line while it attached its images: nothing of it
 *   sent, and Claude Code's box emptied and seen empty (R4.8).
 */
export type LineStatus =
  | 'written'
  | 'busy'
  | 'composer-busy'
  | 'not-ready'
  | 'not-writable'
  | 'dropped'
  | 'interrupted'
  | 'rejected'
  | 'image-missing'
  | 'image-not-attached'
  | 'cancelled';

/** `line-result` (Tower → page): the answer to the `line` with the same id. */
export interface LineResultPayload {
  id: number;
  status: LineStatus;
  /**
   * With `image-missing` (Spec 2337 R5.4): the positions in the line's `attachments`, from 0, of the
   * images no longer on Tower. A page that finds none marks every image of the line.
   */
  missing?: number[];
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
 * - `not-the-line`: Press Enter, and the box does not hold this connection's last line (C4);
 * - `caret-not-at-end`: Clear it, and the cursor in Codex's box is above its last row, where Clear it's
 *   keys would leave text after it (Spec 2414, R6.2).
 */
export type KeyRefusal = 'no-box' | 'not-working' | 'box-holds-text' | 'box-empty' | 'not-the-line' | 'caret-not-at-end';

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
  /**
   * A Stop that cancelled this connection's own line while it attached its images, rather than writing
   * Esc (Spec 2337 R4.8): answered `written` once the line is answered.
   */
  cancelled?: true;
}

/**
 * After a Stop (C3, R7.3): how long Tower watches Claude Code's box for the hand-back, and the longest
 * the page shows Stop as stopping and takes no press.
 */
export const STOP_WATCH_MS = 4_000;

/**
 * Moving a draft between the view's box and Claude Code's input box (Issue #2260): the draft lives where
 * the person is. Entering the view takes the terminal's draft into the view's box and empties Claude
 * Code's (`take`); flipping to the terminal writes the view's draft into Claude Code's empty box, with
 * no Enter (`put`). Both are the person's own typing: no inbox row, the line's hold of the terminal's
 * submit lock, and the decision made on a settled reading in the same step as the first byte written.
 * Tower never logs a draft's text.
 *
 * A take that empties Claude Code's box carries the draft in its answer alone. Should that answer be
 * lost (the connection gone in that moment), the page `claim`s it back by the take's `token` once
 * connected: Tower keeps each taken draft by its token for {@link DRAFT_KEPT_MS}, in memory, and a claim
 * answers from there only, never reading or writing the box.
 */
export type DraftOp = 'take' | 'put' | 'claim';

/** How long Tower keeps a taken draft for a claim, after its take. */
export const DRAFT_KEPT_MS = 30 * 60_000;

/** The longest `token` a take or claim carries. */
export const DRAFT_TOKEN_MAX = 64;

/** `draft` (page → Tower). `id` counts from 1 on each connection, apart from lines' and keys'. */
export interface DraftPayload {
  id: number;
  op: DraftOp;
  /** take: the view's box as it stands (empty when it holds nothing). put: the draft to write. claim: ''. */
  text: string;
  /** take: the page's name for this take, unguessable; claim: the take whose answer was lost. */
  token?: string;
  /** take: the draft the view last put into the terminal: Claude Code's box holding it is the view's own. */
  put?: string;
  /** take: the terminal's text the person chose to drop (the page keeps it in its history). */
  discard?: string;
}

/**
 * What became of a draft:
 * - `taken`: Claude Code's box held a draft the view may hold (one it can read whole, the view's own,
 *   or the one it put there); Tower emptied the box and a settled reading confirmed it empty. `text` is
 *   the draft;
 * - `not-cleared`: as `taken`, but the box could not be confirmed empty (or its caret was not at the end
 *   of its text, so it was not emptied). `text` is what Claude Code's box still holds: the draft, in
 *   both; for Keep this one (`discard`), the terminal's text that was to be dropped;
 * - `empty`: Claude Code's box holds nothing;
 * - `differs`: Claude Code's box holds a draft the view can read whole (`text`), and the view's box
 *   (take) or the draft (put) other text: nothing written;
 * - `unreadable`: Claude Code's box holds text the view cannot read whole off the screen (more than one
 *   row, a placeholder, a suggestion drawn in it): nothing written;
 * - `put`: the draft is in Claude Code's box (written into the empty box, or there already);
 * - a claim: `taken` with the draft its take took, or `empty` when Tower keeps none by that token;
 * - `busy`, `not-ready`, `not-writable`, `dropped`, `rejected`: as a line's.
 */
export type DraftStatus =
  | 'taken'
  | 'not-cleared'
  | 'empty'
  | 'differs'
  | 'unreadable'
  | 'put'
  | 'busy'
  | 'not-ready'
  | 'not-writable'
  | 'dropped'
  | 'rejected';

/** `draft-result` (Tower → page): the answer to the `draft` with the same id. */
export interface DraftResultPayload {
  id: number;
  status: DraftStatus;
  /** With `taken` and `differs`: the draft; with `not-cleared`, what Claude Code's box still holds. */
  text?: string;
}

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
 * against (R11.1): the release contract check reads this list, and opens the ones that are safe to.
 *
 * Derived on 2.1.346 (Issue #2290), never from memory: opened on a real Claude Code, or said by its command
 * reference (code.claude.com/docs/en/commands) to open one. It goes stale as Claude Code adds commands. One
 * it does not name is sent and its panel opens; Tower then reads a panel, not a box (`composer.ts`), and
 * every line and key is refused with Open terminal until a person closes it there.
 */
export const CLAUDE_MENU_COMMANDS: readonly string[] = [
  // Opened on 2.1.346: each drew a panel (`/diff`, a card above the box).
  '/config', '/resume', '/permissions', '/mcp', '/hooks', '/help', '/theme', '/memory', '/export', '/tasks', '/workflows', '/rewind', '/diff',
  // Tabs of `/config`'s panel.
  '/status', '/usage', '/stats',
  // The command reference's word: they open a menu, a picker, a dialog or a list.
  '/model', '/plugin', '/skills', '/advisor', '/autocompact', '/teleport', '/access', '/import', '/rate-limit-options', '/feedback', '/bug',
  // Other names for the above.
  '/settings', '/continue', '/allowed-tools', '/bashes', '/checkpoint', '/undo', '/cost', '/tp', '/share',
  // The sign-in; and `/agents`, whose menu versions up to 2.1.197 open (2.1.346 prints a line instead).
  '/login', '/logout', '/agents',
];

/**
 * The menu command this line is, bare (R10.2), or null. White space around it and its letters' case do
 * not change it: `/model` and ` /Model ` are both the menu; `/model haiku` is not.
 */
export function menuCommand(text: string): string | null {
  const bare = text.trim().toLowerCase();
  return CLAUDE_MENU_COMMANDS.find(command => command === bare) ?? null;
}
