/**
 * The page's lines to one agent's terminal (Spec 2141, plan phase 4; Spec 2136 R8.7, R8.9, R13.7;
 * this step's details 1–3).
 *
 * Built on the terminal's link (`components/terminalLink.ts`): each line is one `line` frame on the
 * terminal's own connection, answered by exactly one `line-result`.
 *
 * - **Whether lines may be sent now** (R8.9). On every connection that opens, the channel says
 *   `line-hello` and then `ping`. A Tower that takes lines answers `input-ready` before that ping's
 *   `pong`: `ready`. A `pong` with nothing before it is an older Tower: `unsupported`. Until one of
 *   them, `checking`; neither within {@link HELLO_WAIT_MS} is `not-connected`, as is a connection
 *   that is not open. A late answer still counts.
 * - **One line in flight** (R8.7). A line sent while another awaits its result waits on the device,
 *   in order, and goes when the one before it was written. If that one was not written, the lines
 *   waiting behind it are not sent either: they come back as `not-sent`, so no line ever reaches
 *   Claude Code ahead of one sent before it.
 * - **A connection lost** (detail 1). The line in flight settles as `unknown` (it may or may not
 *   have been written), the lines waiting come back as `not-sent`, and nothing is ever sent again
 *   without a fresh press (R8.9). So does a line whose result does not come within
 *   {@link LINE_ANSWER_WAIT_MS} (Tower answers within about 4 s, detail 7): the connection is then
 *   taken as stale, like one whose hello was never answered.
 * - **Trying again** (detail 2). `send` on a connection that is not there, and `wake` (the page
 *   visible again, the device online), ask the terminal to connect afresh; a stale one is replaced.
 *   A connection coming back sends nothing by itself.
 *
 * The page removes control characters as Tower does (`cleanLine`, detail 3) and counts them on the
 * line; nothing but white space is not sent. Lines stay in the snapshot until `dismiss`ed.
 *
 * **Keys** (plan phase 6: Stop, Press Enter, Clear it) go as `key` frames on the same connection, each
 * answered by one `key-result` ({@link LineChannel.press}). Tower compares Press Enter and a Stop's
 * hand-back with the last line this connection wrote, so the channel keeps that line: a Stop's second
 * `key-result` (Claude Code's box came to hold text, R7.3) names it when it was handed back. A key whose
 * answer does not come, or whose connection is lost, is `unknown`: it may have been pressed. A Stop while
 * this connection's line with images is sending cancels that line (Spec 2337 R4.8): Tower answers the line
 * first, then the key `cancelled`, and nothing follows it.
 *
 * **Images** (Spec 2337): a line may carry images, each uploaded by the box first; the `line` frame names
 * their Tower paths in `attachments`, only to a Tower whose `input-ready` said `images: true` on this
 * connection ({@link LineChannelSnapshot.images}). Its answer may take {@link IMAGE_ATTACH_WAIT_MS} longer
 * per image. A line that comes back, or is handed back after a Stop, brings the page's copies of its images.
 *
 * **Drafts** (Issue #2260: take on entering the view, put on flipping to the terminal) go as `draft`
 * frames on the same connection, each answered by one `draft-result` ({@link LineChannel.draft}), only to
 * a Tower whose `input-ready` said `drafts: true` ({@link LineChannel.movesDrafts}). One at a time; an
 * answer that does not come, or a connection lost first, is `unknown`, as a key's.
 *
 * A store: `subscribe` and `snapshot` suit `useSyncExternalStore`. Nothing here is drawn.
 */

import {
  LINE_ANSWER_WAIT_MS,
  LINE_IMAGES_MAX,
  LINE_MAX_BYTES,
  STOP_WATCH_MS,
  cleanLine,
  lineAnswerWaitMs,
  withAttached,
  type DraftPayload,
  type DraftStatus,
  type KeyRefusal,
  type KeyStatus,
  type LineStatus,
} from '@cluesmith/codev-types';
import type { LinkEvent, LinkFrame, TerminalLink } from '../../components/terminalLink.js';

/** How long the hello may go unanswered on an open connection before the page calls it not connected. */
export const HELLO_WAIT_MS = 5_000;

/**
 * How long a line, a key or a draft may await its answer before the page takes the connection as stale
 * (detail 7: ~4 s); a line with images, {@link lineAnswerWaitMs}. Kept in codev-types, beside Tower's bound
 * on a line with images.
 */
export { LINE_ANSWER_WAIT_MS };

/**
 * Whether the page may send a line now:
 * - `checking`: connecting, or connected and the hello not yet answered;
 * - `ready`: this connection's Tower takes lines;
 * - `not-connected`: no connection, or one that answered nothing in time;
 * - `unsupported`: this connection's Tower is too old for lines (R8.9).
 */
export type Readiness = 'checking' | 'ready' | 'not-connected' | 'unsupported';

/**
 * Whether images may go with a line, as the latest `input-ready` said (Spec 2337 R3.8):
 * - `taken`: it said `images: true`;
 * - `old-tower`: it said nothing of images or drafts, or the connection's Tower answered no `input-ready`
 *   at all: a Tower too old for them;
 * - `not-this-agent`: a Tower new enough (it moves drafts) that takes no images on this terminal: its
 *   agent takes no input from the page.
 *
 * Null before any connection answered. A new connection that has not answered yet leaves the last answer
 * standing, so the attach button does not flicker on a reconnect.
 */
export type ImagesTaken = 'taken' | 'old-tower' | 'not-this-agent';

/**
 * A file a line carries (Spec 2337; Issue #2460): Tower's path for its upload, and the page's own copy, to
 * draw it (R6.1: nothing is fetched) and to bring it back with the line.
 */
export interface LineImage {
  /** What Tower's upload route answered, named in the `line` frame's `attachments`. */
  path: string;
  file: Blob;
  name: string;
  /** An object URL of `file`, made by the box; the line's once sent, for the view to draw and revoke. */
  preview: string;
  /** An image Claude Code attaches, or a document whose path goes after the text (Issue #2460). */
  kind: 'image' | 'document';
}

/** How many of a line's files are images: what Claude Code attaches, and what a line's answer may wait on (Issue #2460). */
export function imageCount(files: readonly Pick<LineImage, 'kind'>[] | undefined): number {
  return files?.filter(file => file.kind === 'image').length ?? 0;
}

/**
 * Where a line is:
 * - `waiting`: on the device, behind a line in flight ("Waiting to send", R8.7);
 * - `sending`: sent, its result not yet back;
 * - a {@link LineStatus}: Tower's answer;
 * - `unknown`: the connection was lost, or stayed silent, before the answer: it may have been written
 *   (detail 1);
 * - `not-sent`: it was waiting, and was not sent (the connection was lost, or the line before it was
 *   not written).
 */
export type LineProgress = 'waiting' | 'sending' | LineStatus | 'unknown' | 'not-sent';

/** A line this page sent. */
export interface PageLine {
  /** The page's own number for the line, unique for the channel's life. */
  key: number;
  /** The text as sent: the person's, with its control characters removed. */
  text: string;
  /** How many control characters were removed (detail 3). */
  removed: number;
  progress: LineProgress;
  /** When Tower answered `written` (epoch ms), for "has not taken this line yet" (R8.11). */
  writtenAt: number | null;
  /** The line's images, in the order attached (Spec 2337); absent on a line without. */
  images?: readonly LineImage[];
  /**
   * With `image-missing` (R5.4): the positions in `images` of those no longer on Tower; all of them when
   * Tower did not say which.
   */
  missing?: readonly number[];
  /**
   * Issue #2274: Press Enter was refused `not-the-line` while this was the connection's last line:
   * the program's input box does not hold it, so the page cannot say the program has not taken it.
   */
  notInBox?: true;
}

export interface LineChannelSnapshot {
  readiness: Readiness;
  /** Whether images may go with a line (Spec 2337 R3.8); null before any answer. */
  images: ImagesTaken | null;
  /** The lines sent, oldest first, until dismissed. */
  lines: readonly PageLine[];
}

/**
 * Why `send` sent nothing: nothing left to send, too long (R8.6), the page may not send now, or images
 * this connection's Tower does not take (`no-images`, R7) or more of them than one line carries
 * (`too-many-images`, R3.5).
 */
export type SendRefusal = 'empty' | 'too-long' | 'no-images' | 'too-many-images' | Exclude<Readiness, 'ready'>;

export type SendResult = { sent: true; key: number } | { sent: false; reason: SendRefusal };

/** The keys the view presses: Stop, Press Enter and Clear it (`shift-tab` is step 3's). */
export type PageKey = 'escape' | 'enter' | 'clear-composer';

/**
 * What became of a key: Tower's answer (with what refused it, for `not-ready`; with `cancelled`, for a Stop
 * that cancelled this page's line instead of stopping the agent, Spec 2337 R4.8); `unknown`, when the
 * connection was lost or stayed silent first (it may have been pressed); or `not-sent`, with why the
 * page could not send it.
 */
export type KeyAnswer =
  | { status: KeyStatus; refusal?: KeyRefusal; cancelled?: true }
  | { status: 'unknown' }
  | { status: 'not-sent'; reason: Exclude<Readiness, 'ready'> };

/**
 * After a Stop (R7.3): Claude Code's box came to hold text. `line` is the page's line it holds, when
 * Tower found it was this connection's last line (handed back), else null.
 */
export interface HandBack {
  line: WrittenLine | null;
}

/** A line this connection wrote, as Tower keeps it for Press Enter and a Stop's hand-back. */
export interface WrittenLine {
  key: number;
  text: string;
  /** Its images, which come back with it when it is handed back (Spec 2337 R5.6). */
  images?: readonly LineImage[];
}

/** A draft to move: take the terminal's into the view, or put the view's into the terminal (Issue #2260). */
export type DraftRequest = Omit<DraftPayload, 'id'>;

/**
 * What became of a draft: Tower's answer (with the draft, for `taken`, `not-cleared` and `differs`);
 * `unknown`, when the connection was lost or stayed silent first (it may have been written); or
 * `not-sent`, with why the page could not send it (`busy`: another draft is in flight).
 */
export type DraftAnswer =
  | { status: DraftStatus; text?: string }
  | { status: 'unknown' }
  | { status: 'not-sent'; reason: Exclude<Readiness, 'ready'> | 'busy' };

const DRAFT_STATUSES: ReadonlySet<string> = new Set<DraftStatus>([
  'taken', 'not-cleared', 'empty', 'differs', 'unreadable', 'put', 'busy', 'not-ready', 'not-writable', 'dropped', 'rejected',
]);

/** How long the page listens for a Stop's hand-back after its answer: Tower watches for `STOP_WATCH_MS`. */
export const HAND_BACK_WAIT_MS = STOP_WATCH_MS + 2_000;

const KEY_STATUSES: ReadonlySet<string> = new Set<KeyStatus>(['written', 'not-writable', 'not-ready', 'busy', 'rejected']);
/** Every refusal a key's answer may carry, as a record over the type so that a new one cannot be left out. */
const KEY_REFUSAL_NAMES: Readonly<Record<KeyRefusal, true>> = {
  'no-box': true,
  'not-working': true,
  'box-holds-text': true,
  'box-empty': true,
  'not-the-line': true,
  'caret-not-at-end': true,
};
const KEY_REFUSALS: ReadonlySet<string> = new Set(Object.keys(KEY_REFUSAL_NAMES));

/** A key awaiting its answer, or, after a Stop's, its hand-back. */
interface PendingKey {
  key: PageKey;
  resolve?: (answer: KeyAnswer) => void;
  onHandBack?: (handBack: HandBack) => void;
  /** The connection's last line when the key went: what Tower compares with. */
  last: WrittenLine | null;
  timer: ReturnType<typeof setTimeout>;
}

const LINE_STATUSES: ReadonlySet<string> = new Set<LineStatus>([
  'written', 'busy', 'composer-busy', 'not-ready', 'not-writable', 'dropped', 'interrupted', 'rejected',
  'image-missing', 'image-not-attached', 'cancelled',
]);

/** The progresses a line no longer leaves. */
function settled(progress: LineProgress): boolean {
  return progress !== 'waiting' && progress !== 'sending';
}

const encoder = new TextEncoder();

/**
 * Line keys are unique on the page, not per channel: a view whose channel is replaced (its terminal's
 * connection lent again) still tells its lines apart from the old channel's.
 */
let nextKey = 1;

export class LineChannel {
  private readiness: Readiness = 'checking';
  /** What the latest answer said of images: kept across a reconnect until the new connection answers. */
  private images: ImagesTaken | null = null;
  private lines: PageLine[] = [];
  private current: LineChannelSnapshot = { readiness: 'checking', images: null, lines: [] };
  private readonly listeners = new Set<() => void>();
  private readonly unlisten: () => void;
  /** The next `line` id on this connection: ids count from 1 on each (R13.7). */
  private nextId = 1;
  /** The line awaiting its `line-result`, and its id on this connection. */
  private inFlight: { line: PageLine; id: number } | null = null;
  /** The hello on this connection awaits its answer. */
  private helloPending = false;
  /** This connection is open but answered nothing in time: the next try replaces it. */
  private stale = false;
  private helloTimer: ReturnType<typeof setTimeout> | null = null;
  private answerTimer: ReturnType<typeof setTimeout> | null = null;
  /** The next `key` id on this connection: ids count from 1 on each. */
  private nextKeyId = 1;
  private readonly keys = new Map<number, PendingKey>();
  /** The last line this connection wrote (Tower's `lastLine`): Press Enter and a hand-back are about it. */
  private lastWritten: WrittenLine | null = null;
  /** This connection's Tower takes drafts (its `input-ready` said so). */
  private drafts = false;
  /** The next `draft` id on this connection: ids count from 1 on each. */
  private nextDraftId = 1;
  /** The draft awaiting its answer. */
  private pendingDraft: { id: number; resolve: (answer: DraftAnswer) => void; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(private readonly link: TerminalLink) {
    this.unlisten = link.listen(event => this.heard(event));
    this.connectionIs(link.connection);
    this.publish();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly snapshot = (): LineChannelSnapshot => this.current;

  /**
   * Send a line the person entered, with the images the box uploaded for it (Spec 2337: a line may be
   * images alone). It goes now, or waits behind the line in flight; or nothing is sent and the reason
   * says why. On no connection, or a stale one, it asks for a fresh one (detail 2) and still sends
   * nothing: the person presses again once connected.
   */
  send(text: string, images: readonly LineImage[] = []): SendResult {
    const cleaned = cleanLine(text) ?? (images.length > 0 ? { text: '', removed: 0 } : null);
    if (cleaned === null) return { sent: false, reason: 'empty' };
    // What Tower writes: the text, and each document's path after it (Issue #2460).
    const documents = images.filter(file => file.kind === 'document').map(file => file.path);
    if (encoder.encode(withAttached(cleaned.text, documents)).length > LINE_MAX_BYTES) return { sent: false, reason: 'too-long' };
    if (images.length > LINE_IMAGES_MAX) return { sent: false, reason: 'too-many-images' };
    if (this.readiness !== 'ready') {
      // The reason is the state at the press: the wake below moves it on to `checking` at once.
      const reason = this.readiness;
      if (reason === 'not-connected') this.wake();
      return { sent: false, reason };
    }
    // Ready: `images` is this connection's own answer (R7).
    if (images.length > 0 && this.images !== 'taken') return { sent: false, reason: 'no-images' };
    const line: PageLine = { key: nextKey++, text: cleaned.text, removed: cleaned.removed, progress: 'waiting', writtenAt: null };
    if (images.length > 0) line.images = [...images];
    this.lines.push(line);
    if (this.inFlight === null) this.transmit(line);
    this.publish();
    return { sent: true, key: line.key };
  }

  /**
   * Try to connect again when the connection is down, waiting to retry, or open but stale (detail 2:
   * the page visible again, the device online). Sends nothing.
   */
  wake(): void {
    const connection = this.link.connection;
    if (connection === 'waiting' || connection === 'down') this.link.reconnect();
    else if (connection === 'open' && this.stale) this.link.reconnect({ stale: true });
  }

  /**
   * Press a key in the terminal (plan phase 6). Resolves with Tower's answer, `unknown` when the
   * connection is lost or silent before it, or `not-sent` when the page may not send now (on no
   * connection, or a stale one, it asks for a fresh one, as `send` does). After a Stop that was written,
   * `onHandBack` is called if Claude Code's box comes to hold text within the watch (R7.3).
   */
  press(key: PageKey, onHandBack?: (handBack: HandBack) => void): Promise<KeyAnswer> {
    if (this.readiness !== 'ready') {
      const reason = this.readiness;
      if (reason === 'not-connected') this.wake();
      return Promise.resolve({ status: 'not-sent', reason });
    }
    const id = this.nextKeyId++;
    if (!this.link.send({ type: 'key', payload: { id, key } })) {
      this.readiness = 'not-connected';
      this.publish();
      return Promise.resolve({ status: 'not-sent', reason: 'not-connected' });
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (this.keys.get(id)?.resolve === undefined) return;
        this.lost();
        this.stale = true;
        this.readiness = 'not-connected';
        this.publish();
      }, LINE_ANSWER_WAIT_MS);
      this.keys.set(id, { key, resolve, onHandBack, last: this.lastWritten, timer });
    });
  }

  /** Whether drafts may be moved now: connected to a Tower that takes them (Issue #2260). */
  get movesDrafts(): boolean {
    return this.readiness === 'ready' && this.drafts;
  }

  /**
   * Move a draft (Issue #2260). Resolves with Tower's answer, `unknown` when the connection is lost or
   * silent before it, or `not-sent` when the page may not send one now (another is in flight, or the
   * Tower does not take drafts, or the page is not connected). Asks for no fresh connection: a draft is
   * moved at a moment, never retried later by itself.
   */
  draft(request: DraftRequest): Promise<DraftAnswer> {
    if (this.readiness !== 'ready') return Promise.resolve({ status: 'not-sent', reason: this.readiness });
    if (!this.drafts) return Promise.resolve({ status: 'not-sent', reason: 'unsupported' });
    if (this.pendingDraft !== null) return Promise.resolve({ status: 'not-sent', reason: 'busy' });
    const id = this.nextDraftId++;
    if (!this.link.send({ type: 'draft', payload: { id, ...request } })) {
      this.readiness = 'not-connected';
      this.publish();
      return Promise.resolve({ status: 'not-sent', reason: 'not-connected' });
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (this.pendingDraft?.id !== id) return;
        this.lost();
        this.stale = true;
        this.readiness = 'not-connected';
        this.publish();
      }, LINE_ANSWER_WAIT_MS);
      this.pendingDraft = { id, resolve, timer };
    });
  }

  /** Forget a settled line: the page has drawn what became of it. A line still waiting or sending stays. */
  dismiss(key: number): void {
    const before = this.lines.length;
    this.lines = this.lines.filter(line => line.key !== key || !settled(line.progress));
    if (this.lines.length !== before) this.publish();
  }

  dispose(): void {
    this.unlisten();
    this.clearHelloTimer();
    this.clearAnswerTimer();
    this.settleKeys();
    this.listeners.clear();
  }

  private heard(event: LinkEvent): void {
    if (event.kind === 'connection') this.connectionIs(event.connection);
    else this.frame(event.frame);
    this.publish();
  }

  private connectionIs(connection: TerminalLink['connection']): void {
    if (connection === 'open') {
      this.opened();
      return;
    }
    // Whatever was in progress on the connection there was is over.
    this.lost();
    this.readiness = connection === 'connecting' ? 'checking' : 'not-connected';
  }

  /** A connection opened: ask whether its Tower takes lines (R8.9). */
  private opened(): void {
    this.nextId = 1;
    this.nextKeyId = 1;
    this.nextDraftId = 1;
    this.drafts = false;
    this.lastWritten = null;
    this.stale = false;
    this.readiness = 'checking';
    this.helloPending = true;
    this.clearHelloTimer();
    if (!this.link.send({ type: 'line-hello', payload: {} }) || !this.link.send({ type: 'ping', payload: {} })) {
      this.helloPending = false;
      this.readiness = 'not-connected';
      return;
    }
    this.helloTimer = setTimeout(() => {
      this.helloTimer = null;
      if (!this.helloPending) return;
      this.stale = true;
      this.readiness = 'not-connected';
      this.publish();
    }, HELLO_WAIT_MS);
  }

  /** The connection there was is gone, or is no longer trusted: settle what was riding on it. */
  private lost(): void {
    this.helloPending = false;
    this.clearHelloTimer();
    this.clearAnswerTimer();
    if (this.inFlight !== null) {
      this.inFlight.line.progress = 'unknown';
      this.inFlight = null;
    }
    this.returnWaiting();
    this.settleKeys();
  }

  /**
   * The keys and the draft riding on the connection there was: unanswered ones may have been written; no
   * hand-back will come.
   */
  private settleKeys(): void {
    for (const pending of this.keys.values()) {
      clearTimeout(pending.timer);
      pending.resolve?.({ status: 'unknown' });
    }
    this.keys.clear();
    if (this.pendingDraft !== null) {
      clearTimeout(this.pendingDraft.timer);
      this.pendingDraft.resolve({ status: 'unknown' });
      this.pendingDraft = null;
    }
  }

  private frame(frame: LinkFrame): void {
    switch (frame.type) {
      case 'input-ready':
        if (!this.helloPending) return;
        this.helloPending = false;
        this.clearHelloTimer();
        this.stale = false;
        this.readiness = 'ready';
        this.drafts = frame.payload.drafts === true;
        this.images = frame.payload.images === true ? 'taken' : this.drafts ? 'not-this-agent' : 'old-tower';
        return;
      case 'pong':
        // A pong with no `input-ready` before it: this Tower does not take lines (R8.9).
        if (!this.helloPending) return;
        this.helloPending = false;
        this.clearHelloTimer();
        this.stale = false;
        this.readiness = 'unsupported';
        this.images = 'old-tower';
        return;
      case 'line-result':
        this.lineResult(frame.payload);
        return;
      case 'key-result':
        this.keyResult(frame.payload);
        return;
      case 'draft-result':
        this.draftResult(frame.payload);
        return;
      default:
        return;
    }
  }

  private lineResult(payload: Record<string, unknown>): void {
    const { id, status, missing } = payload;
    if (this.inFlight === null || id !== this.inFlight.id || typeof status !== 'string' || !LINE_STATUSES.has(status)) return;
    const { line } = this.inFlight;
    this.inFlight = null;
    this.clearAnswerTimer();
    line.progress = status as LineStatus;
    if (status === 'image-missing') line.missing = missingImages(line, missing);
    if (status === 'written' || status === 'interrupted') {
      this.lastWritten = { key: line.key, text: line.text, ...(line.images === undefined ? {} : { images: line.images }) };
    }
    if (status === 'written') line.writtenAt = Date.now();
    else {
      this.returnWaiting();
      return;
    }
    const next = this.lines.find(candidate => candidate.progress === 'waiting');
    if (next !== undefined) this.transmit(next);
  }

  /** A key's answer; or, for a Stop already answered `written`, Claude Code's box holding text after it. */
  private keyResult(payload: Record<string, unknown>): void {
    const { id, status, refusal, composerBusy, handedBack, cancelled } = payload;
    if (typeof id !== 'number' || typeof status !== 'string' || !KEY_STATUSES.has(status)) return;
    const pending = this.keys.get(id);
    if (pending === undefined) return;
    clearTimeout(pending.timer);
    if (pending.resolve !== undefined) {
      const resolve = pending.resolve;
      const answer: Extract<KeyAnswer, { status: KeyStatus }> = { status: status as KeyStatus };
      if (typeof refusal === 'string' && KEY_REFUSALS.has(refusal)) answer.refusal = refusal as KeyRefusal;
      if (cancelled === true) answer.cancelled = true;
      if (status === 'written' && answer.cancelled !== true && pending.onHandBack !== undefined) {
        // Listen on for the hand-back; nothing more is awaited after it.
        pending.resolve = undefined;
        pending.timer = setTimeout(() => this.keys.delete(id), HAND_BACK_WAIT_MS);
      } else {
        this.keys.delete(id);
      }
      if (pending.key === 'enter' && answer.refusal === 'not-the-line' && pending.last !== null) this.notInBox(pending.last.key);
      resolve(answer);
      return;
    }
    this.keys.delete(id);
    if (composerBusy !== true) return;
    pending.onHandBack?.({ line: handedBack === true ? pending.last : null });
  }

  /** Issue #2274: Tower found Claude Code's box does not hold line `key`. */
  private notInBox(key: number): void {
    const line = this.lines.find(candidate => candidate.key === key);
    if (line === undefined || line.notInBox === true) return;
    line.notInBox = true;
    this.publish();
  }

  /** A draft's answer. */
  private draftResult(payload: Record<string, unknown>): void {
    const { id, status, text } = payload;
    const pending = this.pendingDraft;
    if (pending === null || id !== pending.id || typeof status !== 'string' || !DRAFT_STATUSES.has(status)) return;
    clearTimeout(pending.timer);
    this.pendingDraft = null;
    pending.resolve(typeof text === 'string' ? { status: status as DraftStatus, text } : { status: status as DraftStatus });
  }

  /** Send a line on the open connection; it is in flight until its result. */
  private transmit(line: PageLine): void {
    const id = this.nextId++;
    // A line without images is as it was before them, byte for byte.
    const attachments = line.images === undefined ? {} : { attachments: line.images.map(image => image.path) };
    if (!this.link.send({ type: 'line', payload: { id, text: line.text, ...attachments } })) {
      // Not open after all: nothing was sent, this one included.
      line.progress = 'not-sent';
      this.returnWaiting();
      this.readiness = 'not-connected';
      return;
    }
    line.progress = 'sending';
    this.inFlight = { line, id };
    this.answerTimer = setTimeout(() => {
      this.answerTimer = null;
      if (this.inFlight?.line !== line) return;
      this.lost();
      this.stale = true;
      this.readiness = 'not-connected';
      this.publish();
    }, lineAnswerWaitMs(imageCount(line.images)));
  }

  /** The lines still waiting are not sent. */
  private returnWaiting(): void {
    for (const line of this.lines) if (line.progress === 'waiting') line.progress = 'not-sent';
  }

  private clearHelloTimer(): void {
    if (this.helloTimer !== null) clearTimeout(this.helloTimer);
    this.helloTimer = null;
  }

  private clearAnswerTimer(): void {
    if (this.answerTimer !== null) clearTimeout(this.answerTimer);
    this.answerTimer = null;
  }

  /** A new snapshot, with copies of the lines, when anything a reader sees changed. */
  private publish(): void {
    const lines = this.lines.map(line => ({ ...line }));
    const same = this.current.readiness === this.readiness
      && this.current.images === this.images
      && this.current.lines.length === lines.length
      && this.current.lines.every((line, index) => sameLine(line, lines[index]!));
    if (same) return;
    this.current = { readiness: this.readiness, images: this.images, lines };
    for (const listener of [...this.listeners]) listener();
  }
}

function sameLine(a: PageLine, b: PageLine): boolean {
  return a.key === b.key && a.progress === b.progress && a.writtenAt === b.writtenAt && a.notInBox === b.notInBox && a.missing === b.missing;
}

/**
 * The images of a line answered `image-missing` that are gone (R5.4): the positions Tower named, those
 * that are the line's; every image when it named none that are (an answer without `missing`).
 */
function missingImages(line: PageLine, missing: unknown): number[] {
  const count = line.images?.length ?? 0;
  const named = Array.isArray(missing)
    ? [...new Set(missing.filter((index): index is number => Number.isInteger(index) && index >= 0 && index < count))].sort((a, b) => a - b)
    : [];
  return named.length > 0 ? named : Array.from({ length: count }, (_, index) => index);
}
