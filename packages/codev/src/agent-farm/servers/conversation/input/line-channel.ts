/**
 * One terminal connection's lines from the conversation view (Spec 2141; R8.6, R8.7, R8.9, R13.7).
 *
 * Two programs take them: Claude Code, and Codex since Spec 2414. The terminal's agent's harness gives
 * the input profile (`deps.input()`, from the harness definition, R8.1): it is what the line, the keys
 * and the drafts read the box by and write to it with (`profiles.ts`). A terminal with none (a shell, an
 * agent of a harness or kind the view takes no input for, one Tower cannot identify) takes nothing.
 *
 * The page says `line-hello` on every (re)connect and sends a `ping` after it; this answers
 * `input-ready` at once, before anything is awaited, so it always reaches the page before that ping's
 * `pong` and the page knows this Tower takes lines (R8.9). It says `images: true` and `drafts: true`
 * when the terminal has an input profile (Spec 2337 R2.3, Spec 2414 R8.1): only then does Tower take a
 * line's attachments and drafts. With none it says nothing.
 *
 * A `line` is answered by exactly one `line-result`, in the order the lines came. It is refused as
 * `rejected`, with nothing written, when it is not one Tower takes: an id that is not a whole number
 * of at least 1, text that is not a string or is longer than `LINE_MAX_BYTES`, nothing but white space
 * once its control characters are removed (detail 3) and no images, a terminal with no input profile
 * (detail 6), or a second line while one is pending on this connection
 * (R8.7). Its attachments (Spec 2337 R2.2) must be a list of at most `LINE_IMAGES_MAX` strings, each
 * one of Tower's own uploads (`ownPasteImage`), and not on a command (`lineIsCommand`): else
 * `rejected`; an upload of Tower's that is gone is `image-missing`, naming which (`missing`, R5.4);
 * nothing is written for either. A line of images alone is taken with the text `''`. An attachment that
 * is a document (`uploadKind`, Issue #2460) is no image: its path goes after the text, on a line of its
 * own as `Attached: <path>` (`withAttached`), so Claude Code takes it as words. Otherwise `deliverLine`
 * writes it and its status is the answer. A delivery that throws is answered too: `rejected` before its first byte, `dropped` after.
 *
 * A `key` (Stop, Press Enter, Clear it: plan phase 6) is answered by one `key-result` when it is done,
 * whatever lines are pending: `pressKey` decides and writes it, under the lock behind any line. It is
 * `rejected`, with nothing written, when its id is not a whole number of at least 1 (answered with id
 * 0), its key is not one of R13.7's, it is `shift-tab` (step 3's mode key), or the terminal has no input
 * profile (detail 6). A Stop that was written to Claude Code is followed, within `STOP_WATCH_MS`, by a
 * second `key-result` with the same id when its box comes to hold text (`composerBusy`), saying whether
 * that text is this connection's last line (`handedBack`, R7.3); Codex hands nothing back (Spec 2414 M4),
 * so its profile runs no such watch (`handBack`). Press Enter and the hand-back compare with the last line
 * this connection wrote. A Stop that was written also arms Tower's interrupt watch (`interrupted`), which
 * ends the served turn when the screen shows it ended (R7.5); it acts on Claude Code's terminals only.
 *
 * A Stop from the connection whose own line with images has not had its Enter written cancels that line
 * instead (Spec 2337 R4.8): it waits for no lock, presses nothing, and is answered `written` with
 * `cancelled: true` right after the line's own `line-result`, whatever that came to. No Esc was written, so
 * neither watch follows it. Once the Enter is written, and from any other connection, a Stop is as above.
 *
 * A `draft` (Issue #2260: `take` on entering the view, `put` on flipping to the terminal) is answered by
 * one `draft-result` when it is done: `takeDraft` or `putDraft` decides and writes it, under the lock
 * like a line. A take that empties the box is kept by its `token`, in memory, for a `claim` from a page
 * whose answer was lost: a claim is answered from there alone, once, never touching the box. A draft is
 * `rejected`, with nothing written, when its id is not a whole number of at least 1 (answered with id
 * 0), its op is not `take`, `put` or `claim`, a text is not a string or is longer than `LINE_MAX_BYTES`,
 * a token is not one, a claim has none, a put's text is nothing but white space once its control
 * characters are removed, a take or put is already pending on this connection, or the terminal has no
 * input profile. `input-ready` says `drafts: true`, so a page sends them only to a Tower that takes them.
 *
 * Nothing here is size: a line never takes or changes the terminal's size (Spec 2202), and the
 * connection hands these frames here before its keyboard input path, never through it.
 *
 * Logged: each line's id, length, number of images, status and time, never its text or a path; each
 * key's id, name, status and time; each draft's id, op, length, status and time, never its text or token.
 */

import {
  DRAFT_KEPT_MS,
  DRAFT_TOKEN_MAX,
  LINE_IMAGES_MAX,
  LINE_MAX_BYTES,
  cleanLine,
  lineIsCommand,
  uploadKind,
  withAttached,
  type ControlMessage,
  type DraftResultPayload,
  type InputKey,
  type InputReadyPayload,
  type KeyResultPayload,
  type LineResultPayload,
  type LineStatus,
} from '@cluesmith/codev-types';
import { ownPasteImage } from '../../paste-images.js';
import type { BoxClock } from './composer.js';
import { deliverLine, lineTextForBox, type DeliverLineOptions, type DeliveredStatus, type LineProgress } from './deliver-line.js';
import { lineSession, type LineSession, type LineTerminal } from './line-session.js';
import type { InputProfile } from './profiles.js';
import { putDraft, takeDraft, type DraftOptions, type DraftOutcome, type TakeRequest } from './draft.js';
import { pressKey, watchHandBack, type HandBack, type KeyOutcome, type LastLine, type PressedKey, type PressKeyOptions, type WatchHandBackOptions } from './keys.js';

/** The control frames a line channel takes. */
export type LineFrameType = 'line-hello' | 'line' | 'key' | 'draft';

/** A decoded control frame that is the line channel's, not the terminal's. */
export function isLineFrame(message: unknown): message is ControlMessage & { type: LineFrameType } {
  if (typeof message !== 'object' || message === null) return false;
  const type = (message as { type?: unknown }).type;
  return type === 'line-hello' || type === 'line' || type === 'key' || type === 'draft';
}

const INPUT_KEYS: ReadonlySet<string> = new Set<InputKey>(['escape', 'enter', 'shift-tab', 'clear-composer']);

export interface LineChannelDeps {
  session: LineTerminal;
  /**
   * The input profile of the harness of the terminal's agent, as Tower identifies it (detail 6; Spec 2414
   * R8.1): null when it takes no input from the view. A throw counts as null.
   */
  input(): InputProfile | null;
  /** Send a control frame on this connection; a no-op once it closed. */
  send(message: ControlMessage): void;
  log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void;
  /** The delivery; `deliverLine` by default (tests replace it). */
  deliver?: (session: LineSession, text: string, options: DeliverLineOptions) => Promise<DeliveredStatus>;
  /** A key's press; `pressKey` by default (tests replace it). */
  press?: (session: LineSession, key: PressedKey, last: LastLine | null, options: PressKeyOptions) => Promise<KeyOutcome>;
  /** The watch after a Stop; `watchHandBack` by default (tests replace it). */
  watch?: (session: LineSession, last: LastLine | null, options: WatchHandBackOptions) => Promise<HandBack | null>;
  /** A draft's take and put; `takeDraft` and `putDraft` by default (tests replace them). */
  take?: (session: LineSession, request: TakeRequest, options: DraftOptions) => Promise<DraftOutcome>;
  put?: (session: LineSession, text: string, options: DraftOptions) => Promise<DraftOutcome>;
  /** Passed to the delivery and the keys, and times each line and key for the log. */
  clock?: BoxClock;
  /** A Stop's Esc was written: Tower's interrupt watch looks for the turn's end (R7.5). */
  interrupted?: () => void;
  /** Whether an attachment is one of Tower's own uploads; `ownPasteImage` on Tower's folder by default (tests pass another folder's). */
  ownImage?: (file: unknown) => 'own' | 'missing' | 'not-own';
}

/**
 * Each terminal's turns at its box: a Stop written, or a line's delivery begun, from any connection. A
 * Stop's watch for its hand-back holds only while its own turn is the last: text the box comes to hold
 * after a later Stop or line is theirs. (The real run on 2.1.346: a Stop's watch saw the next Stop's
 * hand-back and answered it late, as text after its own Stop, and the page's notice turned wrong.)
 */
const boxTurns = new WeakMap<LineTerminal, number>();

function takeBoxTurn(session: LineTerminal): number {
  const turn = (boxTurns.get(session) ?? 0) + 1;
  boxTurns.set(session, turn);
  return turn;
}

function boxTurnOf(session: LineTerminal): number {
  return boxTurns.get(session) ?? 0;
}

/**
 * Each terminal's Stop whose watch for its hand-back is running, by its turn (Issue #2260). A draft then
 * waits its turn rather than taking it: the hand-back is as it was before drafts.
 */
const stopWatches = new WeakMap<LineTerminal, number>();

function stopWatchRunning(session: LineTerminal): boolean {
  const turn = stopWatches.get(session);
  return turn !== undefined && turn === boxTurnOf(session);
}

/**
 * Each terminal's taken drafts, by their take's token (Issue #2260): a take emptied Claude Code's box and
 * its answer alone carries the text, so it is kept for a claim should that answer be lost. In memory
 * only, never logged or stored; given once, to a claim with that token on this terminal, and dropped
 * there, at {@link DRAFT_KEPT_MS}, or, past {@link KEPT_MAX} on one terminal, the oldest first.
 */
const keptDrafts = new WeakMap<LineTerminal, Map<string, { text: string; until: number; timer: ReturnType<typeof setTimeout> }>>();

/** A terminal's takes running now, by token: a claim waits for its take to finish. */
const takesRunning = new WeakMap<LineTerminal, Map<string, Promise<unknown>>>();

/** The most taken drafts kept for one terminal: a bound on memory, far past what a person makes in the time. */
const KEPT_MAX = 32;

/** A take's or claim's token: letters, digits, `-` and `_`. */
const TOKEN = new RegExp(`^[A-Za-z0-9_-]{1,${DRAFT_TOKEN_MAX}}$`, 'u');

function keepDraft(session: LineTerminal, token: string, text: string, now: number): void {
  let kept = keptDrafts.get(session);
  if (kept === undefined) {
    kept = new Map();
    keptDrafts.set(session, kept);
  }
  dropKept(session, token);
  for (const oldest of kept.keys()) {
    if (kept.size < KEPT_MAX) break;
    dropKept(session, oldest);
  }
  const timer = setTimeout(() => dropKept(session, token), DRAFT_KEPT_MS);
  timer.unref?.();
  kept.set(token, { text, until: now + DRAFT_KEPT_MS, timer });
}

function dropKept(session: LineTerminal, token: string): void {
  const kept = keptDrafts.get(session);
  const entry = kept?.get(token);
  if (entry === undefined) return;
  clearTimeout(entry.timer);
  kept!.delete(token);
}

/** The draft kept by `token`, given once: dropped as it is given. Null when none is kept, or its time is up. */
function claimKept(session: LineTerminal, token: string, now: number): string | null {
  const entry = keptDrafts.get(session)?.get(token);
  if (entry === undefined) return null;
  dropKept(session, token);
  return now < entry.until ? entry.text : null;
}

/**
 * A line Tower takes: its text as `cleanLine` left it (`''` for a line of images alone), with its
 * documents' paths after it (`withAttached`, Issue #2460), how many control characters that removed, and
 * its images' paths, checked as Tower's own uploads.
 */
interface Accepted {
  text: string;
  removed: number;
  images: string[];
}

/** Why a terminal takes nothing from the view: no input profile for its agent (detail 6, Spec 2414 R8.1). */
const NO_INPUT = 'its terminal is not an agent of a program that takes input from the view';

/** Why a line is not taken, and the status that answers it; nothing is written for either. */
interface Refusal {
  status: 'rejected' | 'image-missing';
  /** For the log: never the line's text or a path. */
  reason: string;
  /** With `image-missing`: the positions in the line's attachments of the images that are gone (R5.4). */
  missing?: number[];
}

/** A line's answer: its status, and for `image-missing` which images are gone. */
type LineAnswer = Pick<LineResultPayload, 'status' | 'missing'>;

const rejected = (reason: string): Refusal => ({ status: 'rejected', reason });

export class LineChannel {
  private pending = false;
  /** The last answer queued: each `line-result` goes out after the one before it. */
  private answered: Promise<void> = Promise.resolve();
  /** The keys and watches under way, for {@link settled}. */
  private readonly keys = new Set<Promise<void>>();
  /** The last line this connection wrote: what Press Enter and a Stop's hand-back compare with. */
  private lastLine: LastLine | null = null;
  /** This connection's line with images, while it is delivered: what its Stop cancels until its Enter (Spec 2337 R4.8). */
  private attaching: { id: number; progress: LineProgress; cancelled: boolean } | null = null;
  private closed = false;
  /** A draft from this connection awaits its result. */
  private draftPending = false;

  constructor(private readonly deps: LineChannelDeps) {}

  /** A `line-hello`, `line` or `key` frame from this connection. Never throws. */
  take(message: ControlMessage & { type: LineFrameType }): void {
    try {
      if (message.type === 'line-hello') this.send({ type: 'input-ready', payload: this.inputReady() as Record<string, unknown> });
      else if (message.type === 'line') this.line(message.payload);
      else if (message.type === 'draft') this.draft(message.payload);
      else this.key(message.payload);
    } catch (err) {
      this.deps.log('ERROR', `line channel on ${this.deps.session.id}: ${describe(err)}`);
    }
  }

  /** The connection closed: a Stop's watch ends early. */
  close(): void {
    this.closed = true;
  }

  /** Whether a line from this connection awaits its result (tests). */
  get busy(): boolean {
    return this.pending;
  }

  /** Every answer queued so far has been sent, every key's included (tests). */
  async settled(): Promise<void> {
    await this.answered;
    while (this.keys.size > 0) await Promise.all([...this.keys]);
  }

  /** What `input-ready` says this connection may send: drafts and images when the terminal has an input profile; else nothing. */
  private inputReady(): InputReadyPayload {
    return typeof this.profile() === 'string' ? {} : { drafts: true, images: true };
  }

  private line(payload: unknown): void {
    const id = idOf(payload);
    const started = this.now();
    const bytes = textBytes(payload);
    const images = imagesNote(payload);
    let outcome: Promise<LineStatus>;
    let answer: LineAnswer | null = null;
    const checked = id === null ? rejected('its id is not a whole number of at least 1') : this.refusal(payload);
    if (!('input' in checked)) {
      const refusal = checked;
      this.deps.log('WARN', `line ${id ?? '?'} on ${this.deps.session.id} ${refusal.status} (${bytes ?? '?'} bytes${images}): ${refusal.reason}`);
      answer = refusal.missing === undefined ? { status: refusal.status } : { status: refusal.status, missing: refusal.missing };
      outcome = Promise.resolve(refusal.status);
    } else {
      const { text, attachments = [] } = payload as { text: string; attachments?: string[] };
      // A line of images alone: its text, nothing but white space, is not written (R2.1). Its documents
      // are no images Claude Code attaches: their paths follow the text, as words (Issue #2460).
      const cleaned = cleanLine(text) ?? { text: '', removed: 0 };
      const documents = attachments.filter(file => uploadKind(file) === 'document');
      const accepted: Accepted = {
        text: withAttached(cleaned.text, documents),
        removed: cleaned.removed,
        images: attachments.filter(file => uploadKind(file) !== 'document'),
      };
      this.pending = true;
      outcome = this.deliver(id as number, accepted, checked.input).finally(() => {
        this.pending = false;
      });
      outcome.then(status => {
        const removed = accepted.removed > 0 ? ` removed=${accepted.removed}` : '';
        this.deps.log('INFO', `line ${id} on ${this.deps.session.id}: ${status} (${bytes} bytes${removed}${images}, ${this.now() - started} ms)`);
      }, () => undefined);
    }
    const answerId = id ?? 0;
    this.answered = this.answered.then(() => outcome).then(
      status => this.send({ type: 'line-result', payload: { id: answerId, ...(answer ?? { status }) } }),
      // `outcome` never rejects; kept so the queue can never stop answering.
      () => this.send({ type: 'line-result', payload: { id: answerId, status: 'rejected' } }),
    );
  }

  /**
   * Why a line with a good id is not taken, or the terminal's input profile when it is. The attachments'
   * files are read last, once everything else would take the line; one that is not Tower's own outweighs
   * one that is gone.
   */
  private refusal(payload: unknown): Refusal | { input: InputProfile } {
    if (this.pending) return rejected('a line is already pending on this connection');
    const { text, attachments = [] } = payload as { text?: unknown; attachments?: unknown };
    if (typeof text !== 'string') return rejected('its text is not a string');
    if (Buffer.byteLength(text, 'utf8') > LINE_MAX_BYTES) return rejected(`longer than ${LINE_MAX_BYTES} bytes`);
    if (!Array.isArray(attachments)) return rejected('its attachments are not a list');
    if (attachments.length > LINE_IMAGES_MAX) return rejected(`more than ${LINE_IMAGES_MAX} attachments`);
    if (attachments.some(entry => typeof entry !== 'string')) return rejected('an attachment is not a string');
    // Written, the line is its text and each document's path after it (Issue #2460): the limit holds for that.
    const documents = (attachments as string[]).filter(file => uploadKind(file) === 'document');
    if (documents.length > 0 && Buffer.byteLength(withAttached(cleanLine(text)?.text ?? '', documents), 'utf8') > LINE_MAX_BYTES) {
      return rejected(`longer than ${LINE_MAX_BYTES} bytes with its documents' paths`);
    }
    if (attachments.length === 0 && cleanLine(text) === null) return rejected('nothing but white space once control characters are removed');
    if (attachments.length > 0 && lineIsCommand(text)) return rejected('a command carries no images');
    const input = this.profile();
    if (typeof input === 'string') return rejected(input);
    if (attachments.length === 0) return { input };
    let owned: Array<'own' | 'missing' | 'not-own'>;
    try {
      owned = attachments.map(entry => (this.deps.ownImage ?? ownPasteImage)(entry));
    } catch (err) {
      // Its message may name a path: the code alone is logged.
      return rejected(`its attachments could not be checked (${(err as NodeJS.ErrnoException).code ?? 'a fault'})`);
    }
    if (owned.includes('not-own')) return rejected("an attachment is not one of Tower's own uploads");
    if (owned.includes('missing')) {
      const missing = owned.flatMap((state, index) => (state === 'missing' ? [index] : []));
      return { status: 'image-missing', reason: 'an image is no longer on Tower', missing };
    }
    return { input };
  }

  /**
   * The delivery into a box read by `input`, answered whatever happens: a throw is `rejected` before the
   * first byte, `dropped` after.
   */
  private async deliver(id: number, line: Accepted, input: InputProfile): Promise<LineStatus> {
    const progress: LineProgress = { wrote: false, entered: false };
    const attaching = line.images.length > 0 ? { id, progress, cancelled: false } : null;
    const images = attaching !== null ? { images: line.images, cancelled: () => attaching.cancelled } : {};
    this.attaching = attaching;
    takeBoxTurn(this.deps.session);
    try {
      const status = await (this.deps.deliver ?? deliverLine)(this.box(input), line.text, { progress, clock: this.deps.clock, ...images });
      if (status === 'written' || status === 'interrupted') {
        // The box may show it as the program's paste placeholder (Codex: past 1,000 characters, Spec 2414 R6.1).
        const pasted = input.shownAsPlaceholder(lineTextForBox(line.text));
        this.lastLine = { text: line.text, pasted, ...(line.images.length > 0 ? { images: line.images.length } : {}) };
      }
      return status;
    } catch (err) {
      const status: LineStatus = progress.wrote ? 'dropped' : 'rejected';
      this.deps.log('ERROR', `line ${id} on ${this.deps.session.id} failed ${progress.wrote ? 'after' : 'before'} its first byte, answered ${status}: ${describe(err)}`);
      return status;
    } finally {
      this.attaching = null;
    }
  }

  private key(payload: unknown): void {
    const id = idOf(payload);
    const key = (payload as { key?: unknown } | null)?.key;
    const input = id === null
      ? 'its id is not a whole number of at least 1'
      : typeof key !== 'string' || !INPUT_KEYS.has(key)
        ? 'it is not a key the view presses'
        : key === 'shift-tab'
          ? 'the mode key is not pressed from the view yet'
          : this.profile();
    if (typeof input === 'string') {
      this.deps.log('WARN', `key ${id ?? '?'} on ${this.deps.session.id} rejected: ${input}`);
      this.answerKey({ id: id ?? 0, status: 'rejected' });
      return;
    }
    const { attaching } = this;
    if (key === 'escape' && attaching !== null && !attaching.progress.entered) {
      attaching.cancelled = true;
      this.track(this.cancelled(id as number, attaching.id));
      return;
    }
    this.track(this.pressed(id as number, key as PressedKey, input));
  }

  /** A Stop that cancelled line `line`: answered once that line is (Spec 2337 R4.8). */
  private async cancelled(id: number, line: number): Promise<void> {
    const started = this.now();
    await this.answered;
    this.deps.log('INFO', `key ${id} (escape) on ${this.deps.session.id}: cancelled line ${line} rather than pressed (${this.now() - started} ms)`);
    this.answerKey({ id, status: 'written', cancelled: true });
  }

  /**
   * Press the key in a box read by `input`, answer it, and after a Stop that was written watch for the
   * hand-back, when the program may hand one back.
   */
  private async pressed(id: number, key: PressedKey, input: InputProfile): Promise<void> {
    const started = this.now();
    const last = this.lastLine;
    let outcome: KeyOutcome;
    try {
      outcome = await (this.deps.press ?? pressKey)(this.box(input), key, last, { clock: this.deps.clock });
    } catch (err) {
      // A fault before the first key leaves nothing written; after it, a key may be: say not-writable,
      // never written.
      this.deps.log('ERROR', `key ${id} (${key}) on ${this.deps.session.id} failed: ${describe(err)}`);
      outcome = { status: 'not-writable' };
    }
    const why = outcome.refusal === undefined ? '' : ` ${outcome.refusal}`;
    this.deps.log('INFO', `key ${id} (${key}) on ${this.deps.session.id}: ${outcome.status}${why} (${this.now() - started} ms)`);
    if (key === 'escape' && outcome.status === 'written') this.armInterruptWatch(id);
    const turn = key === 'escape' && outcome.status === 'written' ? takeBoxTurn(this.deps.session) : null;
    this.answerKey({ id, ...outcome });
    // Codex puts no stopped prompt back into its box (Spec 2414 M4, R5.5): nothing to watch for.
    if (turn === null || !input.handBack) return;
    const superseded = (): boolean => boxTurnOf(this.deps.session) !== turn;
    let back: HandBack | null;
    stopWatches.set(this.deps.session, turn);
    try {
      back = await (this.deps.watch ?? watchHandBack)(this.box(input), last, { clock: this.deps.clock, stopped: () => this.closed || superseded() });
    } catch (err) {
      this.deps.log('WARN', `key ${id} on ${this.deps.session.id}: the watch after Stop failed: ${describe(err)}`);
      return;
    } finally {
      if (stopWatches.get(this.deps.session) === turn) stopWatches.delete(this.deps.session);
    }
    if (back === null) return;
    if (superseded()) {
      this.deps.log('INFO', `key ${id} on ${this.deps.session.id}: the box's text after Stop came after a later Stop or line; not answered`);
      return;
    }
    this.deps.log('INFO', `key ${id} on ${this.deps.session.id}: the box holds text after Stop${back.handedBack ? ', the line handed back' : ''}`);
    this.answerKey({ id, status: 'written', composerBusy: true, handedBack: back.handedBack });
  }

  /** A `draft`: rejected at once, or taken or put and answered when done (Issue #2260). */
  private draft(payload: unknown): void {
    const id = idOf(payload);
    const op = (payload as { op?: unknown } | null)?.op;
    const bytes = textBytes(payload);
    const input = id === null ? 'its id is not a whole number of at least 1' : this.draftRefusal(payload);
    if (typeof input === 'string') {
      this.deps.log('WARN', `draft ${id ?? '?'} on ${this.deps.session.id} rejected (${bytes ?? '?'} bytes): ${input}`);
      this.answerDraft({ id: id ?? 0, status: 'rejected' });
      return;
    }
    // A claim never touches the box: it waits on nothing pending, and nothing waits on it.
    if (op !== 'claim') this.draftPending = true;
    this.track(this.drafted(id as number, op as 'take' | 'put' | 'claim', payload as Record<string, unknown>, bytes as number, input));
  }

  /** Why a draft with a good id is not taken, or the terminal's input profile when it is. */
  private draftRefusal(payload: unknown): string | InputProfile {
    const { op, text, put, discard, token } = payload as { op?: unknown; text?: unknown; put?: unknown; discard?: unknown; token?: unknown };
    if (op !== 'take' && op !== 'put' && op !== 'claim') return 'its op is not take, put or claim';
    if (this.draftPending && op !== 'claim') return 'a draft is already pending on this connection';
    if (token !== undefined && (typeof token !== 'string' || !TOKEN.test(token))) return 'its token is not one';
    if (op === 'claim' && token === undefined) return 'a claim has no token';
    // A take's `put` and `discard` may be left out; its text and a put's may not.
    const texts = op === 'take' ? [text, ...[put, discard].filter(value => value !== undefined)] : [text];
    for (const value of texts) {
      if (typeof value !== 'string') return 'a text is not a string';
      if (Buffer.byteLength(value, 'utf8') > LINE_MAX_BYTES) return `a text is longer than ${LINE_MAX_BYTES} bytes`;
    }
    if (op === 'put' && cleanLine(text as string) === null) return 'nothing to put but white space once control characters are removed';
    return this.profile();
  }

  /**
   * Take or put the draft, in a box read by `input`, and answer it, whatever happens. A put that throws is answered `dropped` (part
   * of it may be in the box); a take that throws, `busy` (its keys only ever empty the box, and the next
   * take reads it afresh). While a Stop's watch for its hand-back runs, `busy`, nothing read or written:
   * the box is the watch's, and the hand-back as it was. Otherwise a put or take is a turn at the box: an
   * earlier Stop's watch does not take its text for a hand-back.
   */
  private async drafted(id: number, op: 'take' | 'put' | 'claim', payload: Record<string, unknown>, bytes: number, input: InputProfile): Promise<void> {
    const started = this.now();
    const session = this.deps.session;
    const token = typeof payload.token === 'string' ? payload.token : null;
    let outcome: DraftOutcome;
    try {
      if (op === 'claim') {
        // From memory only, never the box: after its take, should that still be running.
        await takesRunning.get(session)?.get(token as string)?.catch(() => undefined);
        const text = claimKept(session, token as string, this.now());
        outcome = text === null ? { status: 'empty' } : { status: 'taken', text };
      } else if (stopWatchRunning(session)) {
        outcome = { status: 'busy' };
      } else if (op === 'take') {
        takeBoxTurn(session);
        const request: TakeRequest = { own: payload.text as string };
        if (typeof payload.put === 'string') request.put = cleanLine(payload.put)?.text;
        if (typeof payload.discard === 'string') request.discard = payload.discard;
        const taking = (this.deps.take ?? takeDraft)(this.box(input), request, { clock: this.deps.clock });
        if (token !== null) {
          let running = takesRunning.get(session);
          if (running === undefined) {
            running = new Map();
            takesRunning.set(session, running);
          }
          running.set(token, taking);
        }
        try {
          outcome = await taking;
          if (token !== null && outcome.status === 'taken' && outcome.text !== undefined) keepDraft(session, token, outcome.text, this.now());
        } finally {
          if (token !== null && takesRunning.get(session)?.get(token) === taking) takesRunning.get(session)!.delete(token);
        }
      } else {
        takeBoxTurn(this.deps.session);
        const line = cleanLine(payload.text as string) as { text: string };
        outcome = await (this.deps.put ?? putDraft)(this.box(input), line.text, { clock: this.deps.clock });
      }
    } catch (err) {
      // Bytes may have gone out before the fault: a put says so; a take, whose keys only empty the box,
      // says the box could not be read.
      this.deps.log('ERROR', `draft ${id} (${op}) on ${this.deps.session.id} failed: ${describe(err)}`);
      outcome = { status: op === 'put' ? 'dropped' : 'busy' };
    } finally {
      if (op !== 'claim') this.draftPending = false;
    }
    this.deps.log('INFO', `draft ${id} (${op}) on ${this.deps.session.id}: ${outcome.status} (${bytes} bytes, ${this.now() - started} ms)`);
    this.answerDraft({ id, ...outcome });
  }

  private answerDraft(payload: DraftResultPayload): void {
    this.send({ type: 'draft-result', payload: payload as unknown as Record<string, unknown> });
  }

  /** Tell the interrupt watch a Stop was written; a fault there leaves the key's answer and its hand-back watch alone. */
  private armInterruptWatch(id: number): void {
    try {
      this.deps.interrupted?.();
    } catch (err) {
      this.deps.log('WARN', `key ${id} on ${this.deps.session.id}: the interrupt watch was not armed: ${describe(err)}`);
    }
  }

  /**
   * The terminal's input profile (detail 6, Spec 2414 R8.1), or why it takes nothing from the view: no
   * profile for its agent, or the identification failed.
   */
  private profile(): InputProfile | string {
    try {
      return this.deps.input() ?? NO_INPUT;
    } catch (err) {
      return `its agent could not be identified: ${describe(err)}`;
    }
  }

  private answerKey(payload: KeyResultPayload): void {
    this.send({ type: 'key-result', payload: payload as unknown as Record<string, unknown> });
  }

  private track(work: Promise<void>): void {
    const tracked = work.catch(err => this.deps.log('ERROR', `key on ${this.deps.session.id}: ${describe(err)}`)).finally(() => {
      this.keys.delete(tracked);
    });
    this.keys.add(tracked);
  }

  private send(message: ControlMessage): void {
    try {
      this.deps.send(message);
    } catch (err) {
      this.deps.log('WARN', `line channel on ${this.deps.session.id} could not send ${message.type}: ${describe(err)}`);
    }
  }

  private now(): number {
    return this.deps.clock?.now() ?? Date.now();
  }

  /** The terminal as the line path reads and writes it, with its program's input profile. */
  private box(input: InputProfile): LineSession {
    return lineSession(this.deps.session, input);
  }
}

/** A line's id when it is a whole number of at least 1, else null. */
function idOf(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const id = (payload as { id?: unknown }).id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 1 ? id : null;
}

/** ` images=N` for the log when the line carries a list of attachments, never their paths; else nothing. */
function imagesNote(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) return '';
  const attachments = (payload as { attachments?: unknown }).attachments;
  return Array.isArray(attachments) && attachments.length > 0 ? ` images=${attachments.length}` : '';
}

/** The text's length in UTF-8 bytes, for the log, when it is a string. */
function textBytes(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const text = (payload as { text?: unknown }).text;
  return typeof text === 'string' ? Buffer.byteLength(text, 'utf8') : null;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
