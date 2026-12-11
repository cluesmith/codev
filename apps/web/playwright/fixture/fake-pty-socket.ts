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
 * Spec 2136 (R2.6, SC1.3): `resizes` counts the resizes applied, as Tower counts a PTY's size changes:
 * every resize the Terminal sends, but one flagged `onlyIfChanged` at the size the terminal already has
 * (R2.6 as amended: a terminal the view covered sends its size so once it is shown). The terminal
 * starts with no size. `connections` counts the sockets opened to a terminal;
 * `window.__xtermScreen(selector)` reads the screen of the xterm inside an element.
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
}

const records = new Map<string, PtyRecord>();
/** The socket now connected to each terminal; kept apart so a record stays plain data for the tests. */
const sockets = new Map<string, FakePtySocket>();

export function ptyRecord(path: string): PtyRecord {
  let record = records.get(path);
  if (record === undefined) {
    record = { frames: [], line: '', submitted: [], delivered: [], writes: [], downUntil: 0, resizes: [], connections: 0 };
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
 * The text on the screen of the xterm drawn inside the element `selector` names: xterm draws to a
 * canvas, so its screen is read from its buffer.
 */
function xtermScreen(selector: string): string | null {
  const container = document.querySelector(selector);
  const term = terminals.find(candidate => candidate.element !== undefined && container?.contains(candidate.element));
  if (term === undefined) return null;
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let index = 0; index < buffer.length; index += 1) lines.push(buffer.getLine(index)?.translateToString(true) ?? '');
  return lines.join('\n');
}

const terminals: XTerm[] = [];

Object.assign(window as unknown as Record<string, unknown>, { __ptys: {}, __ptyWriteTo: ptyWrite, __xtermScreen: xtermScreen });

function frame(prefix: number, text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const bytes = new Uint8Array(1 + encoded.length);
  bytes[0] = prefix;
  bytes.set(encoded, 1);
  return bytes.buffer;
}

let sendsReplayComplete = false;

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

  constructor(url: string) {
    const path = new URL(url, window.location.href).pathname;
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
      this.echo(`$ ${this.record.line}`);
      if (sendsReplayComplete) {
        setTimeout(() => this.onmessage?.({ data: frame(FRAME_CONTROL, JSON.stringify({ type: 'replay-complete', payload: {} })) }), 0);
      }
    }, 0);
  }

  send(buffer: ArrayBuffer): void {
    const bytes = new Uint8Array(buffer);
    // A closed socket discards what is sent into it: only delivered input is recorded.
    if (this.readyState !== FakePtySocket.OPEN) return;
    const text = new TextDecoder().decode(bytes.subarray(1));
    if (bytes[0] === FRAME_CONTROL) {
      const control = JSON.parse(text) as { type: string; payload: { cols: number; rows: number; onlyIfChanged?: boolean } };
      if (control.type === 'resize') {
        const { cols, rows, onlyIfChanged } = control.payload;
        const size = this.record.resizes.at(-1);
        // As Tower does (Spec 2136): a resize flagged onlyIfChanged at the terminal's size is not applied.
        if (onlyIfChanged === true && size !== undefined && size.cols === cols && size.rows === rows) return;
        this.record.resizes.push({ cols, rows });
      }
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

  /** The connection drops: closed with 1006, as the browser reports a reset. */
  reset(): void {
    this.readyState = FakePtySocket.CLOSED;
    this.onclose?.({ code: 1006 } as CloseEvent);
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
export function installFakePty(options: { replayComplete?: boolean; writesTo?: string } = {}): void {
  sendsReplayComplete = options.replayComplete ?? false;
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
