/**
 * The dashboard's real Terminal component against a PTY stand-in: a fake
 * WebSocket that records every data frame and echoes it like a line editor
 * (DEL erases one character). Tests read `window.__pty`, and write terminal
 * output, such as a TUI's queries, with `window.__ptyWrite`.
 *
 * Issue #2119 additions:
 * - `?replay=complete`: after its replay (the prompt) the socket sends the
 *   `replay-complete` control frame, as a current Tower does; without it, it
 *   behaves like an older Tower that never sends one.
 * - `window.__ptyDrop(ms)`: close the socket as a connection reset does, and
 *   refuse reconnects for `ms`.
 * - `__pty.delivered` and `__pty.writes`: when each data frame reached the
 *   Terminal, and when the Terminal wrote into xterm.
 *
 * Issue #2123 additions:
 * - Each connection's replay is the screen so far, the prompt and the line typed
 *   (as Tower's snapshot of a session with no newline yet), not the prompt alone.
 * - `window.__term`: the xterm instance, so a test can read its rows.
 */
import { createRoot } from 'react-dom/client';
import { Terminal as XTerm } from '@xterm/xterm';
import { Terminal } from '../../src/components/Terminal.js';
// The dashboard's styles (its variables and terminal.css), so a screenshot shows the pane's
// notes and toolbar as the dashboard draws them (Issue #2149).
import '../../src/index.css';

const FRAME_CONTROL = 0x00;
const FRAME_DATA = 0x01;
const DEL = '\x7f';
const sendsReplayComplete = new URLSearchParams(window.location.search).get('replay') === 'complete';

const pty = {
  frames: [] as string[],
  line: '',
  submitted: [] as string[],
  delivered: [] as { at: number; text: string }[],
  writes: [] as { at: number; text: string }[],
  downUntil: 0,
};
(window as unknown as { __pty: typeof pty }).__pty = pty;

const open = XTerm.prototype.open;
XTerm.prototype.open = function (this: XTerm, parent: HTMLElement) {
  (window as unknown as { __term: XTerm }).__term = this;
  return open.call(this, parent);
};

const write = XTerm.prototype.write;
XTerm.prototype.write = function (this: XTerm, data: string | Uint8Array, callback?: () => void) {
  pty.writes.push({ at: performance.now(), text: String(data) });
  return write.call(this, data, callback);
};

function frame(prefix: number, text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const bytes = new Uint8Array(1 + encoded.length);
  bytes[0] = prefix;
  bytes.set(encoded, 1);
  return bytes.buffer;
}

class FakePtySocket {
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

  constructor() {
    if (performance.now() < pty.downUntil) {
      setTimeout(() => this.reset(), 0);
      return;
    }
    (window as unknown as { __ptyWrite: (text: string) => void }).__ptyWrite = (text) => this.echo(text);
    (window as unknown as { __ptyDrop: (ms: number) => void }).__ptyDrop = (ms) => {
      pty.downUntil = performance.now() + ms;
      this.reset();
    };
    setTimeout(() => {
      this.readyState = FakePtySocket.OPEN;
      this.onopen?.(new Event('open'));
      this.echo(`$ ${pty.line}`);
      if (sendsReplayComplete) {
        setTimeout(() => this.onmessage?.({ data: frame(FRAME_CONTROL, JSON.stringify({ type: 'replay-complete', payload: {} })) }), 0);
      }
    }, 0);
  }

  send(buffer: ArrayBuffer): void {
    const bytes = new Uint8Array(buffer);
    // A closed socket discards what is sent into it: only delivered input is recorded.
    if (bytes[0] !== FRAME_DATA || this.readyState !== FakePtySocket.OPEN) return;
    const text = new TextDecoder().decode(bytes.subarray(1));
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
  private reset(): void {
    this.readyState = FakePtySocket.CLOSED;
    this.onclose?.({ code: 1006 } as CloseEvent);
  }

  private echo(text: string): void {
    setTimeout(() => {
      if (this.readyState !== FakePtySocket.OPEN) return;
      pty.delivered.push({ at: performance.now(), text });
      this.onmessage?.({ data: frame(FRAME_DATA, text) });
    }, 0);
  }
}

(window as unknown as { WebSocket: unknown }).WebSocket = FakePtySocket;

createRoot(document.getElementById('root')!).render(<Terminal wsPath="/ws/terminal/fixture" />);
