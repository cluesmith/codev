/**
 * A PTY stand-in for the fixture pages: a fake WebSocket that records every data frame and echoes it
 * like a line editor (DEL erases one character). Each terminal is a record kept per socket path, across
 * its reconnects: `ptyRecord(path)`, and `window.__ptys[path]` for the tests.
 *
 * Issue #2119: with `replayComplete`, after its replay (the prompt) the socket sends the
 * `replay-complete` control frame, as a current Tower does; without it, it behaves like an older Tower
 * that never sends one. A record's `downUntil` refuses reconnects, as a connection reset does;
 * `delivered` and `writes` say when each data frame reached the Terminal, and when the Terminal wrote
 * into xterm. Issue #2123: each connection's replay is the prompt and the line typed so far (as
 * Tower's snapshot of a session with no newline yet), not the prompt alone; `window.__term` is the
 * xterm opened last, so a test can read its rows.
 *
 * Spec 2136 (R2.6, SC1.3): `resizes` counts the resizes applied, as Tower counts a PTY's size changes.
 * `connections` counts the sockets opened to a terminal; `window.__xtermScreen(selector)` reads the
 * screen of the xterm inside an element.
 *
 * Spec 2202: with `sizes`, a connection is told the terminal's size and whether it holds it (`size`),
 * as a current Tower tells it; the terminal's one window holds the size from the first time it says
 * what it fits, and a size the terminal already has is not applied again. Without it, the socket is an
 * older Tower's: it sends no `size`, and applies every `resize` as sent.
 *
 * Spec 2141: `controls` records every control frame a terminal's connections sent, in order, and
 * `lines` and `keys` the conversation view's lines and keys. The socket answers them as a Tower that
 * takes lines does: `line-hello` with `input-ready`, `ping` with `pong`, a `line` with `written` (the
 * line then reaches the PTY as typed and entered) and a `key` with `written`, unless a scenario scripts
 * otherwise in `window.__ptyLines[path]` ({@link PtyLineScript}).
 *
 * Spec 2337: it says it takes images unless scripted not to, and `lines` keeps the paths each line named.
 * As Tower, while Claude Code is still attaching a line's images (`attachMs` for each) a Stop cancels that
 * line: it is answered `cancelled`, then the key `written` with `cancelled: true`, and nothing is written.
 */
import { Terminal as XTerm } from '@xterm/xterm';

const FRAME_CONTROL = 0x00;
const FRAME_DATA = 0x01;
const DEL = '\x7f';

export interface PtyRecord {
  frames: string[];
  line: string;
  submitted: string[];
  delivered: { at: number; text: string }[];
  writes: { at: number; text: string }[];
  downUntil: number;
  resizes: { cols: number; rows: number }[];
  /** The sockets opened to this terminal: one, unless it reconnected. */
  connections: number;
  /** Every control frame sent on an open connection, in order (Spec 2141). */
  controls: { type: string; payload: unknown }[];
  /** The `line` frames received, and the `key` frames. */
  lines: { id: number; text: string; attachments: string[] }[];
  keys: { id: number; key: string }[];
  /** When each `line-result` reached the page (`performance.now()`), by line id. */
  answeredAt: { [id: number]: number };
}

/**
 * How a terminal's Tower answers the conversation view's frames (Spec 2141), for a scenario to set in
 * `window.__ptyLines[path]`; every field defaults to a Tower that takes lines.
 */
export interface PtyLineScript {
  /** Answers `line-hello` with `input-ready`. False: an older Tower, which ignores it. */
  takesLines?: boolean;
  /** Says in `input-ready` that it takes images (Spec 2337). False: a Tower from before them. */
  takesImages?: boolean;
  /** Answers `ping` with `pong`. False, with `takesLines` false: a connection that answers nothing. */
  answersPing?: boolean;
  /** Each `line`'s answer, in order; past the end, `written`. Null: never answered. */
  lineResults?: Array<string | PtyLineResult | null>;
  /** How long Claude Code takes to attach each of a line's images, in ms; none by default (Spec 2337). */
  attachMs?: number;
  /** Each `key`'s answer, in order; past the end, `written`. Null: never answered. */
  keyResults?: Array<string | PtyKeyResult | null>;
  /** How long each `line-result` takes to arrive, in ms: added one-way delay (SC2.16). */
  resultDelayMs?: number;
}

/**
 * A key's scripted answer: its status, with what refused it for `not-ready`; and, for a Stop answered
 * `written`, Claude Code's box coming to hold text `afterMs` later (R7.3), the page's line or not.
 */
export interface PtyKeyResult {
  status: string;
  refusal?: string;
  handBack?: { handedBack: boolean; afterMs?: number };
}

/** A line's scripted answer: its status, and which of its images were no longer on Tower (Spec 2337). */
export interface PtyLineResult {
  status: string;
  missing?: number[];
}

/** The answer scripted for the frame at `index`: past the script's end, `written`; null, no answer. */
function scripted<T extends { status: string }>(results: Array<string | T | null> | undefined, index: number): T | { status: string } | null {
  const result = results !== undefined && index < results.length ? results[index] : 'written';
  return typeof result === 'string' ? { status: result } : result ?? null;
}

function lineScript(path: string): PtyLineScript {
  return (window as unknown as { __ptyLines: Record<string, PtyLineScript | undefined> }).__ptyLines[path] ?? {};
}

const records = new Map<string, PtyRecord>();
/** The socket now connected to each terminal; kept apart so a record stays plain data for the tests. */
const sockets = new Map<string, FakePtySocket>();
/** Each terminal's size, with `sizes`; a new one's is what Tower starts a terminal at. */
const sizes = new Map<string, { cols: number; rows: number }>();

export function ptyRecord(path: string): PtyRecord {
  let record = records.get(path);
  if (record === undefined) {
    record = {
      frames: [], line: '', submitted: [], delivered: [], writes: [], downUntil: 0, resizes: [], connections: 0,
      controls: [], lines: [], keys: [], answeredAt: {},
    };
    records.set(path, record);
    (window as unknown as { __ptys: Record<string, PtyRecord> }).__ptys[path] = record;
  }
  return record;
}

/** Write terminal output into the terminal at `path`, such as a TUI's queries. */
export function ptyWrite(path: string, text: string): void {
  sockets.get(path)?.echo(text);
}

/** Close the terminal's socket as a connection reset does, and refuse reconnects for `ms`. */
export function ptyDrop(path: string, ms: number): void {
  ptyRecord(path).downUntil = performance.now() + ms;
  sockets.get(path)?.reset();
}

/**
 * The terminal's session is gone, as Tower says with close 4404: the terminal waits for a successor,
 * then gives up. Reconnects are refused for `ms`.
 */
export function ptyGone(path: string, ms: number): void {
  ptyRecord(path).downUntil = performance.now() + ms;
  sockets.get(path)?.reset(4404);
}

/**
 * The text on the screen of the xterm drawn inside the element `selector` names: xterm draws to a
 * canvas, so its screen is read from its buffer, without the empty rows under it: how many there are is
 * the grid's height, which is the pane's only once the terminal is shown (Spec 2202).
 */
function xtermScreen(selector: string): string | null {
  const container = document.querySelector(selector);
  const term = terminals.find(candidate => candidate.element !== undefined && container?.contains(candidate.element));
  if (term === undefined) return null;
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let index = 0; index < buffer.length; index += 1) lines.push(buffer.getLine(index)?.translateToString(true) ?? '');
  return lines.join('\n').trimEnd();
}

const terminals: XTerm[] = [];

// A script set before the page loaded (a scenario's init script) is kept.
const scripts = (window as unknown as { __ptyLines?: Record<string, PtyLineScript> }).__ptyLines ?? {};
Object.assign(window as unknown as Record<string, unknown>, {
  __ptys: {}, __ptyLines: scripts, __ptyWriteTo: ptyWrite, __ptyDrop: ptyDrop, __ptyGone: ptyGone, __xtermScreen: xtermScreen,
});

function frame(prefix: number, text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const bytes = new Uint8Array(1 + encoded.length);
  bytes[0] = prefix;
  bytes.set(encoded, 1);
  return bytes.buffer;
}

let sendsReplayComplete = false;
let sendsSizes = false;

export class FakePtySocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = FakePtySocket.CONNECTING;
  binaryType = 'arraybuffer';
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private readonly record: PtyRecord;
  private readonly path: string;
  /** With `sizes`: this window holds the terminal's size. */
  private holds = false;
  /** The line whose images Claude Code is attaching: a Stop cancels it (Spec 2337). */
  private attaching: { id: number; timer: ReturnType<typeof setTimeout> } | null = null;

  constructor(url: string) {
    const path = new URL(url, window.location.href).pathname;
    this.path = path;
    this.record = ptyRecord(path);
    if (performance.now() < this.record.downUntil) {
      setTimeout(() => this.reset(), 0);
      return;
    }
    sockets.set(path, this);
    this.record.connections += 1;
    setTimeout(() => {
      this.readyState = FakePtySocket.OPEN;
      this.onopen?.(new Event('open'));
      if (sendsSizes) this.sendSize();
      this.echo(`$ ${this.record.line}`);
      if (sendsReplayComplete) this.control('replay-complete', {});
    }, 0);
  }

  send(buffer: ArrayBuffer): void {
    const bytes = new Uint8Array(buffer);
    // A closed socket discards what is sent into it: only delivered input is recorded.
    if (this.readyState !== FakePtySocket.OPEN) return;
    const text = new TextDecoder().decode(bytes.subarray(1));
    if (bytes[0] === FRAME_CONTROL) {
      const { type, payload } = JSON.parse(text) as { type: string; payload: { cols: number; rows: number } };
      this.record.controls.push({ type, payload });
      if (sendsSizes) {
        if (type === 'resize' || type === 'take') this.sized(payload.cols, payload.rows);
      } else if (type === 'resize') {
        this.record.resizes.push({ cols: payload.cols, rows: payload.rows });
      }
      this.answer(type, payload as unknown as Record<string, unknown>);
      return;
    }
    if (bytes[0] !== FRAME_DATA) return;
    const pty = this.record;
    pty.frames.push(text);
    let echo = '';
    // A cursor position report answers our own query; the line never sees it.
    for (const ch of Array.from(text.replace(/\x1b\[\d+;\d+R/g, ''))) {
      if (ch === DEL) {
        if (pty.line) {
          pty.line = Array.from(pty.line).slice(0, -1).join('');
          echo += '\b \b';
        }
      } else if (ch === '\r') {
        pty.submitted.push(pty.line);
        pty.line = '';
        echo += '\r\n$ ';
      } else {
        pty.line += ch;
        echo += ch;
      }
    }
    if (echo) this.echo(echo);
  }

  close(): void {
    this.readyState = FakePtySocket.CLOSED;
  }

  /** Answer the conversation view's frames as this terminal's Tower is scripted to (Spec 2141). */
  private answer(type: string, payload: Record<string, unknown>): void {
    const script = lineScript(this.path);
    if (type === 'line-hello') {
      if (script.takesLines !== false) this.control('input-ready', script.takesImages === false ? {} : { images: true });
    } else if (type === 'ping') {
      if (script.answersPing !== false) this.control('pong', {});
    } else if (type === 'line') {
      const id = payload.id as number;
      const text = payload.text as string;
      const attachments = (payload.attachments ?? []) as string[];
      this.record.lines.push({ id, text, attachments });
      const result = scripted(script.lineResults, this.record.lines.length - 1);
      const answer = () => {
        this.attaching = null;
        if (result === null) return;
        if (result.status === 'written') {
          this.record.submitted.push(text);
          this.echo(`${text.replace(/\n/g, '\r\n')}\r\n$ `);
        }
        this.lineResult(id, result, script.resultDelayMs ?? 0);
      };
      const attachMs = (script.attachMs ?? 0) * attachments.length;
      if (attachMs === 0) answer();
      else this.attaching = { id, timer: setTimeout(answer, attachMs) };
    } else if (type === 'key') {
      const id = payload.id as number;
      this.record.keys.push({ id, key: payload.key as string });
      if (payload.key === 'escape' && this.attaching !== null) {
        clearTimeout(this.attaching.timer);
        this.lineResult(this.attaching.id, { status: 'cancelled' }, 0);
        this.attaching = null;
        this.control('key-result', { id, status: 'written', cancelled: true });
        return;
      }
      const result: PtyKeyResult | null = scripted(script.keyResults, this.record.keys.length - 1);
      if (result === null) return;
      this.control('key-result', { id, status: result.status, ...(result.refusal === undefined ? {} : { refusal: result.refusal }) });
      if (result.handBack !== undefined) {
        this.control('key-result', { id, status: 'written', composerBusy: true, handedBack: result.handBack.handedBack }, result.handBack.afterMs ?? 200);
      }
    }
  }

  private lineResult(id: number, result: PtyLineResult, delayMs: number): void {
    this.control('line-result', { id, ...result }, delayMs, () => {
      this.record.answeredAt[id] = performance.now();
    });
  }

  /** The connection drops: closed with 1006, as the browser reports a reset, or with `code`. */
  reset(code = 1006): void {
    this.readyState = FakePtySocket.CLOSED;
    if (this.attaching !== null) clearTimeout(this.attaching.timer);
    this.attaching = null;
    this.onclose?.({ code } as CloseEvent);
  }

  /** The size this window fits (Spec 2202): it is the terminal's only window, so it holds the size. */
  private sized(cols: number, rows: number): void {
    const size = this.size();
    const changed = size.cols !== cols || size.rows !== rows;
    if (!changed && this.holds) return;
    this.holds = true;
    if (changed) {
      sizes.set(this.path, { cols, rows });
      this.record.resizes.push({ cols, rows });
    }
    this.sendSize();
  }

  private size(): { cols: number; rows: number } {
    return sizes.get(this.path) ?? { cols: 80, rows: 24 };
  }

  private sendSize(): void {
    this.control('size', { ...this.size(), holder: this.holds ? 'you' : 'none' });
  }

  private control(type: string, payload: Record<string, unknown>, delayMs = 0, delivered?: () => void): void {
    setTimeout(() => {
      if (this.readyState !== FakePtySocket.OPEN) return;
      delivered?.();
      this.onmessage?.({ data: frame(FRAME_CONTROL, JSON.stringify({ type, payload })) });
    }, delayMs);
  }

  echo(text: string): void {
    setTimeout(() => {
      if (this.readyState !== FakePtySocket.OPEN) return;
      this.record.delivered.push({ at: performance.now(), text });
      this.onmessage?.({ data: frame(FRAME_DATA, text) });
    }, 0);
  }
}

/**
 * Put the fake socket in place of the browser's WebSocket, and record xterm's writes into the record of
 * `writesTo` (a page with one terminal; xterm does not say which terminal it writes for).
 */
export function installFakePty(options: { replayComplete?: boolean; sizes?: boolean; writesTo?: string } = {}): void {
  sendsReplayComplete = options.replayComplete ?? false;
  sendsSizes = options.sizes ?? false;
  const open = XTerm.prototype.open;
  XTerm.prototype.open = function (this: XTerm, parent: HTMLElement) {
    terminals.push(this);
    (window as unknown as { __term: XTerm }).__term = this;
    return open.call(this, parent);
  };
  if (options.writesTo !== undefined) {
    const record = ptyRecord(options.writesTo);
    const write = XTerm.prototype.write;
    XTerm.prototype.write = function (this: XTerm, data: string | Uint8Array, callback?: () => void) {
      record.writes.push({ at: performance.now(), text: String(data) });
      return write.call(this, data, callback);
    };
  }
  (window as unknown as { WebSocket: unknown }).WebSocket = FakePtySocket;
}
