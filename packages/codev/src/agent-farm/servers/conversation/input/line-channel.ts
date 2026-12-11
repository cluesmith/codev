/**
 * One terminal connection's lines from the conversation view (Spec 2141; R8.6, R8.7, R8.9, R13.7).
 *
 * The page says `line-hello` on every (re)connect and sends a `ping` after it; this answers
 * `input-ready` at once, before anything is awaited, so it always reaches the page before that ping's
 * `pong` and the page knows this Tower takes lines (R8.9).
 *
 * A `line` is answered by exactly one `line-result`, in the order the lines came. It is refused as
 * `rejected`, with nothing written, when it is not one Tower takes: an id that is not a whole number
 * of at least 1, text that is not a string or is longer than `LINE_MAX_BYTES`, nothing but white space
 * once its control characters are removed (detail 3), attachments (step 3), a terminal whose agent
 * Tower does not identify as Claude Code (detail 6), or a second line while one is pending on this
 * connection (R8.7). Otherwise `deliverLine` writes it and its status is the answer. A delivery that
 * throws is answered too: `rejected` before its first byte, `dropped` after.
 *
 * Nothing here is size: a line never takes or changes the terminal's size (Spec 2202), and the
 * connection hands these frames here before its keyboard input path, never through it.
 *
 * Logged: each line's id, length, status and time, never its text.
 */

import { LINE_MAX_BYTES, cleanLine, type ControlMessage, type LineStatus } from '@cluesmith/codev-types';
import type { BoxClock } from './composer.js';
import { deliverLine, type DeliverLineOptions, type DeliveredStatus, type LineSession } from './deliver-line.js';

/** The control frames a line channel takes. */
export type LineFrameType = 'line-hello' | 'line';

/** A decoded control frame that is the line channel's, not the terminal's. */
export function isLineFrame(message: unknown): message is ControlMessage & { type: LineFrameType } {
  if (typeof message !== 'object' || message === null) return false;
  const type = (message as { type?: unknown }).type;
  return type === 'line-hello' || type === 'line';
}

export interface LineChannelDeps {
  session: LineSession;
  /** Whether Tower identifies the terminal's agent as Claude Code (detail 6). A throw counts as no. */
  isClaudeCode(): boolean;
  /** Send a control frame on this connection; a no-op once it closed. */
  send(message: ControlMessage): void;
  log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void;
  /** The delivery; `deliverLine` by default (tests replace it). */
  deliver?: (session: LineSession, text: string, options: DeliverLineOptions) => Promise<DeliveredStatus>;
  /** Passed to the delivery, and times each line for the log. */
  clock?: BoxClock;
}

/** A line Tower takes: its text as `cleanLine` left it, and how many control characters that removed. */
interface Accepted {
  text: string;
  removed: number;
}

export class LineChannel {
  private pending = false;
  /** The last answer queued: each `line-result` goes out after the one before it. */
  private answered: Promise<void> = Promise.resolve();

  constructor(private readonly deps: LineChannelDeps) {}

  /** A `line-hello` or `line` frame from this connection. Never throws. */
  take(message: ControlMessage & { type: LineFrameType }): void {
    try {
      if (message.type === 'line-hello') this.send({ type: 'input-ready', payload: {} });
      else this.line(message.payload);
    } catch (err) {
      this.deps.log('ERROR', `line channel on ${this.deps.session.id}: ${describe(err)}`);
    }
  }

  /** Whether a line from this connection awaits its result (tests). */
  get busy(): boolean {
    return this.pending;
  }

  /** Every answer queued so far has been sent (tests). */
  settled(): Promise<void> {
    return this.answered;
  }

  private line(payload: unknown): void {
    const id = idOf(payload);
    const started = this.now();
    const bytes = textBytes(payload);
    let outcome: Promise<LineStatus>;
    const refusal = id === null ? 'its id is not a whole number of at least 1' : this.refusal(payload);
    if (refusal !== null) {
      this.deps.log('WARN', `line ${id ?? '?'} on ${this.deps.session.id} rejected (${bytes ?? '?'} bytes): ${refusal}`);
      outcome = Promise.resolve('rejected');
    } else {
      const accepted = cleanLine((payload as { text: string }).text) as Accepted;
      this.pending = true;
      outcome = this.deliver(id as number, accepted).finally(() => {
        this.pending = false;
      });
      outcome.then(status => {
        const removed = accepted.removed > 0 ? ` removed=${accepted.removed}` : '';
        this.deps.log('INFO', `line ${id} on ${this.deps.session.id}: ${status} (${bytes} bytes${removed}, ${this.now() - started} ms)`);
      }, () => undefined);
    }
    const answerId = id ?? 0;
    this.answered = this.answered.then(() => outcome).then(
      status => this.send({ type: 'line-result', payload: { id: answerId, status } }),
      // `outcome` never rejects; kept so the queue can never stop answering.
      () => this.send({ type: 'line-result', payload: { id: answerId, status: 'rejected' } }),
    );
  }

  /** Why a line with a good id is not taken, or null when it is. */
  private refusal(payload: unknown): string | null {
    if (this.pending) return 'a line is already pending on this connection';
    const { text, attachments } = payload as { text?: unknown; attachments?: unknown };
    if (typeof text !== 'string') return 'its text is not a string';
    if (Buffer.byteLength(text, 'utf8') > LINE_MAX_BYTES) return `longer than ${LINE_MAX_BYTES} bytes`;
    if (cleanLine(text) === null) return 'nothing but white space once control characters are removed';
    if (attachments !== undefined && !(Array.isArray(attachments) && attachments.length === 0)) return 'attachments are not taken';
    let claude: boolean;
    try {
      claude = this.deps.isClaudeCode();
    } catch (err) {
      return `its agent could not be identified: ${describe(err)}`;
    }
    return claude ? null : 'its terminal is not a Claude Code agent';
  }

  /** The delivery, answered whatever happens: a throw is `rejected` before the first byte, `dropped` after. */
  private async deliver(id: number, line: Accepted): Promise<LineStatus> {
    const progress = { wrote: false };
    try {
      return await (this.deps.deliver ?? deliverLine)(this.deps.session, line.text, { progress, clock: this.deps.clock });
    } catch (err) {
      const status: LineStatus = progress.wrote ? 'dropped' : 'rejected';
      this.deps.log('ERROR', `line ${id} on ${this.deps.session.id} failed ${progress.wrote ? 'after' : 'before'} its first byte, answered ${status}: ${describe(err)}`);
      return status;
    }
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
}

/** A line's id when it is a whole number of at least 1, else null. */
function idOf(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const id = (payload as { id?: unknown }).id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 1 ? id : null;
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
