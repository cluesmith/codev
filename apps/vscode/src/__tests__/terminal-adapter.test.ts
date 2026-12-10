/**
 * PIR #936: reconnect-loop behavior for CodevPseudoterminal.
 *
 * These tests drive the *real* adapter close-loop — they fire genuine `ws`
 * lifecycle events (`open`/`close`/`error`) at the real `connect()`-registered
 * handlers and advance real timers, asserting the production backoff →
 * give-up → recover sequence. The only mocks are the module boundaries the
 * adapter talks to (the `ws` transport, the `vscode` API, the EscapeBuffer
 * collaborator, the wire-frame constants) — not the logic under test.
 *
 * This is deliberately distinct from the closed PR #937, which tested helper
 * functions in isolation rather than the close-loop, and pulled in `sinon`
 * where Vitest's fake timers suffice.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Track EscapeBuffer instantiations so we can assert the scheduled reconnect
// resets stream state before re-opening (PR #937 finding 2 / #630).
const hoisted = vi.hoisted(() => ({ escapeBufferCount: 0 }));

vi.mock('vscode', () => {
  class FakeEventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    readonly event = (listener: (e: T) => void): { dispose: () => void } => {
      this.listeners.push(listener);
      return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
    };
    fire = (e: T): void => { this.listeners.forEach((l) => l(e)); };
    dispose = (): void => { this.listeners = []; };
  }
  return { EventEmitter: FakeEventEmitter };
});

vi.mock('ws', () => {
  class FakeWebSocket {
    static OPEN = 1;
    static instances: FakeWebSocket[] = [];
    readyState = 0;
    binaryType = '';
    closed = false;
    sent: unknown[] = [];
    private handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
    constructor(public url: string, public protocols?: string | string[]) { FakeWebSocket.instances.push(this); }
    on(event: string, cb: (...args: unknown[]) => void): this {
      (this.handlers[event] ||= []).push(cb);
      return this;
    }
    send(data: unknown): void { this.sent.push(data); }
    close(): void { this.closed = true; }
    /** Test helper: synchronously dispatch a lifecycle event to handlers. */
    emit(event: string, ...args: unknown[]): void {
      (this.handlers[event] || []).forEach((cb) => cb(...args));
    }
  }
  return { default: FakeWebSocket };
});

vi.mock('@cluesmith/codev-sdk/escape-buffer', () => ({
  EscapeBuffer: class {
    constructor() { hoisted.escapeBufferCount++; }
    write(data: string): string { return data; }
    flush(): string { return ''; }
  },
}));

vi.mock('@cluesmith/codev-types', async () => ({
  // The real `size` frame check (Spec 2202), shared with the dashboard.
  isTerminalSizePayload: (await vi.importActual<typeof import('@cluesmith/codev-types')>('@cluesmith/codev-types'))
    .isTerminalSizePayload,
  FRAME_CONTROL: 0x00,
  FRAME_DATA: 0x01,
  terminalWsProtocols: (key: string | null | undefined) =>
    (key ? ['codev.tower.v1', `codev-key.${key}`] : undefined),
}));

const FRAME_CONTROL = 0x00;
const FRAME_DATA = 0x01;

/** Deliver a binary DATA frame to the adapter's `message` handler. */
function sendData(socket: { emit(e: string, ...a: unknown[]): void }, payload: Buffer): void {
  socket.emit('message', Buffer.concat([Buffer.from([FRAME_DATA]), payload]));
}

/** Deliver a binary CONTROL frame (JSON) to the adapter's `message` handler. */
function sendControl(
  socket: { emit(e: string, ...a: unknown[]): void },
  msg: { type: string; payload: Record<string, unknown> },
): void {
  const json = Buffer.from(JSON.stringify(msg), 'utf-8');
  socket.emit('message', Buffer.concat([Buffer.from([FRAME_CONTROL]), json]));
}

/** Extract the control frames of one type a fake socket has sent (Spec 2202: `take`). */
function sentControls(socket: { sent: unknown[] }, type: string): Array<Record<string, unknown>> {
  return (socket.sent as Buffer[])
    .filter((b) => b[0] === FRAME_CONTROL)
    .map((b) => JSON.parse(b.subarray(1).toString('utf-8')) as { type: string; payload: Record<string, unknown> })
    .filter((m) => m.type === type)
    .map((m) => m.payload);
}

/** Extract the resize control frames a fake socket has sent (#1047). */
function sentResizes(socket: { sent: unknown[] }): Array<{ cols: number; rows: number }> {
  return (socket.sent as Buffer[])
    .filter((b) => b[0] === FRAME_CONTROL)
    .map((b) => JSON.parse(b.subarray(1).toString('utf-8')) as { type: string; payload: { cols: number; rows: number } })
    .filter((m) => m.type === 'resize')
    .map((m) => m.payload);
}

// Imports AFTER mocks are registered.
const WebSocket = (await import('ws')).default as unknown as {
  instances: Array<{ closed: boolean; readyState: number; sent: unknown[]; emit(e: string, ...a: unknown[]): void }>;
  OPEN: number;
};
const { CodevPseudoterminal, RECONNECT_LINK_TEXT } = await import('../terminal-adapter.js');

const fakeOutputChannel = () => ({
  name: 'test', append: () => {}, appendLine: () => {}, clear: () => {},
  show: () => {}, hide: () => {}, dispose: () => {}, replace: () => {},
});

// Mirrors REPLAY_SETTLE_MS in terminal-adapter.ts (the replay buffer-and-flush
// debounce window, #1052). Kept in sync by hand; the source value is internal.
const REPLAY_SETTLE_MS_TEST = 150;

/** Latest fake socket the adapter created. */
function currentSocket() {
  return WebSocket.instances[WebSocket.instances.length - 1];
}

function makeAdapter() {
  const writes: string[] = [];
  const pty = new (CodevPseudoterminal as unknown as new (
    url: string, authKey: string | null, ch: unknown,
  ) => {
    open(d: unknown): void;
    reconnect(): void;
    onDidWrite: (cb: (s: string) => void) => void;
  })('ws://localhost:4100/x', null, fakeOutputChannel());
  pty.onDidWrite((s: string) => { if (s) { writes.push(s); } });
  pty.open(undefined);
  return { pty, writes };
}

/** Build an adapter with an explicit auth key (default makeAdapter uses null). */
function makeAdapterWithKey(authKey: string | null) {
  const pty = new (CodevPseudoterminal as unknown as new (
    url: string, authKey: string | null, ch: unknown,
  ) => { open(d: unknown): void }) ('ws://localhost:4100/x', authKey, fakeOutputChannel());
  pty.open(undefined);
  return WebSocket.instances[WebSocket.instances.length - 1] as unknown as { protocols?: string | string[] };
}

beforeEach(() => {
  vi.useFakeTimers();
  WebSocket.instances.length = 0;
  hoisted.escapeBufferCount = 0;
});

describe('WS subprotocol auth (advisory GHSA-xvjp-7748-v88v)', () => {
  it('offers the marker + codev-key token when an auth key is present', () => {
    const sock = makeAdapterWithKey('SECRETKEY');
    expect(sock.protocols).toEqual(['codev.tower.v1', 'codev-key.SECRETKEY']);
  });

  it('offers no subprotocol when there is no auth key', () => {
    const sock = makeAdapterWithKey(null);
    expect(sock.protocols).toBeUndefined();
  });
});

describe('PIR #936 — adapter-owned reconnect loop', () => {
  it('emits one backed-off notice per close, capping the delay at 30s', () => {
    const { writes } = makeAdapter();
    const expectedDelays = [1, 2, 4, 8, 16, 30];

    for (let attempt = 1; attempt <= expectedDelays.length; attempt++) {
      writes.length = 0;
      currentSocket().emit('close');
      // Exactly one notice fired for this close — not a per-event spam burst.
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain(`retrying in ${expectedDelays[attempt - 1]}s`);
      expect(writes[0]).toContain(`(attempt ${attempt}/6)`);
      // The scheduled retry opens a fresh socket after the backoff elapses.
      const before = WebSocket.instances.length;
      vi.advanceTimersByTime(expectedDelays[attempt - 1] * 1000);
      expect(WebSocket.instances.length).toBe(before + 1);
    }
  });

  it('gives up after the 6th failed attempt and stops scheduling retries', () => {
    const { writes } = makeAdapter();
    // Burn the 6-attempt budget.
    for (let i = 0; i < 6; i++) {
      currentSocket().emit('close');
      vi.advanceTimersByTime(30000);
    }
    writes.length = 0;
    const socketsBefore = WebSocket.instances.length;

    // The 7th close exhausts the budget → give-up state.
    currentSocket().emit('close');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain(RECONNECT_LINK_TEXT);
    expect(writes[0]).toContain('\x1b[31m'); // red

    // No further reconnect is scheduled once given up.
    vi.advanceTimersByTime(60000);
    expect(WebSocket.instances.length).toBe(socketsBefore);
  });

  it('gives up immediately on a 4xx upgrade rejection (session unknown)', () => {
    const { writes } = makeAdapter();
    writes.length = 0;

    currentSocket().emit('error', new Error('Unexpected server response: 404'));
    // The matching abnormal close fires right after the error.
    currentSocket().emit('close');

    // One red give-up notice, no yellow "retrying" line, no scheduled retry.
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('no longer exists');
    expect(writes[0]).toContain(RECONNECT_LINK_TEXT);
    expect(writes.some((w) => w.includes('retrying'))).toBe(false);
    const sockets = WebSocket.instances.length;
    vi.advanceTimersByTime(60000);
    expect(WebSocket.instances.length).toBe(sockets);
  });

  it('keeps retrying on a 5xx / network error (transient)', () => {
    const { writes } = makeAdapter();
    writes.length = 0;
    currentSocket().emit('error', new Error('Unexpected server response: 502'));
    currentSocket().emit('close');
    // Transient → backoff, not give-up.
    expect(writes[0]).toContain('retrying in 1s');
  });

  it('ignores a stale socket\'s close after an intentional reconnect (identity guard)', () => {
    const { pty, writes } = makeAdapter();
    const stale = currentSocket();

    pty.reconnect();            // closes `stale`, opens a new active socket
    expect(stale.closed).toBe(true);
    writes.length = 0;

    stale.emit('close');        // the old socket's late close event
    // Must not schedule a stray retry against the healthy new connection.
    expect(writes).toHaveLength(0);
    vi.advanceTimersByTime(5000);
  });

  it('resets decoder + EscapeBuffer before the scheduled reconnect (no stale-byte leak)', () => {
    makeAdapter();
    const baseline = hoisted.escapeBufferCount; // constructed once at init
    currentSocket().emit('close');
    expect(hoisted.escapeBufferCount).toBe(baseline); // not yet — only on the timer
    vi.advanceTimersByTime(1000);
    expect(hoisted.escapeBufferCount).toBe(baseline + 1); // fresh buffer before connect()
  });

  it('resets the backoff chain after a successful reconnect', () => {
    const { writes } = makeAdapter();
    currentSocket().emit('close');           // attempt 1 → 1s
    vi.advanceTimersByTime(1000);            // opens a new socket
    currentSocket().emit('open');            // success — clears loop state
    writes.length = 0;

    currentSocket().emit('close');           // next failure starts fresh
    expect(writes[0]).toContain('retrying in 1s');
    expect(writes[0]).toContain('(attempt 1/6)');
  });

  it('clicking reconnect after give-up starts a fresh chain (reconnect resets state)', () => {
    const { pty, writes } = makeAdapter();
    for (let i = 0; i < 6; i++) { currentSocket().emit('close'); vi.advanceTimersByTime(30000); }
    currentSocket().emit('close'); // give up
    writes.length = 0;

    pty.reconnect();               // the #939 affordance calls this
    currentSocket().emit('close'); // now retries again from the base delay
    expect(writes[0]).toContain('retrying in 1s');
    expect(writes[0]).toContain('(attempt 1/6)');
  });
});

describe('PIR #1001 — reconnect notices overwrite in place and clear on success', () => {
  const ERASE_LINE = '\r\x1b[2K'; // carriage return + erase-entire-line
  const NOTICE_RE = /Connection lost\. retrying/;

  it('overwrites the previous notice in place: each retry erases the line, none stacks', () => {
    const { writes } = makeAdapter();

    for (let attempt = 1; attempt <= 4; attempt++) {
      currentSocket().emit('close');
      const notice = writes[writes.length - 1];
      // Each notice leads with the erase-line sequence and does NOT terminate
      // with a newline — so the next attempt rewrites the same line.
      expect(notice.startsWith(ERASE_LINE)).toBe(true);
      expect(notice.endsWith('\r\n')).toBe(false);
      expect(notice).toContain(`(attempt ${attempt}/6)`);
      vi.advanceTimersByTime(30000);
    }

    // Across the whole cycle every retry notice carried the erase prefix, so no
    // bare (un-erased) notice was ever appended as a fresh scrollback line.
    const retryNotices = writes.filter((w) => NOTICE_RE.test(w));
    expect(retryNotices.length).toBe(4);
    expect(retryNotices.every((w) => w.startsWith(ERASE_LINE))).toBe(true);
  });

  it('wipes the notice line on a successful reconnect (no orphaned scrollback)', () => {
    const { writes } = makeAdapter();
    currentSocket().emit('close');   // one retry notice on the line
    expect(writes.some((w) => NOTICE_RE.test(w))).toBe(true);
    vi.advanceTimersByTime(1000);    // opens a new socket
    writes.length = 0;

    currentSocket().emit('open');    // success → wipe
    // Exactly one erase-line wipe fired, and no retry notice survives after it.
    expect(writes).toContain(ERASE_LINE);
    expect(writes.some((w) => NOTICE_RE.test(w))).toBe(false);
  });

  it('emits no cursor-control wipe on the happy-path first connect', () => {
    const { writes } = makeAdapter();
    writes.length = 0;
    currentSocket().emit('open');    // first connect, no prior notice
    // No notice was ever written, so nothing is wiped.
    expect(writes).not.toContain(ERASE_LINE);
  });

  it('give-up overwrites the last retry notice and owns the line, then is wiped on recovery (#1681)', () => {
    const { writes } = makeAdapter();
    for (let i = 0; i < 6; i++) { currentSocket().emit('close'); vi.advanceTimersByTime(30000); }
    writes.length = 0;

    currentSocket().emit('close');   // 7th close → give up
    expect(writes).toHaveLength(1);
    const giveUp = writes[0];
    expect(giveUp.startsWith(ERASE_LINE)).toBe(true); // overwrote the last retry notice
    expect(giveUp).toContain(RECONNECT_LINK_TEXT);
    expect(giveUp).toContain('\x1b[31m');             // red terminal-failure state
    // The banner owns the current line (no trailing newline), so a successful
    // reconnect can erase it in place rather than leaving a half-overwritten
    // remnant on the recovered composer line (#1681 recovery-render fix).
    expect(giveUp.endsWith('\r\n')).toBe(false);

    writes.length = 0;
    currentSocket().emit('open');    // successful recovery wipes the stale banner
    expect(writes).toContain(ERASE_LINE);
  });

  it('immediate 4xx give-up has no erase prefix (no retry notice to overwrite)', () => {
    const { writes } = makeAdapter();
    writes.length = 0;
    currentSocket().emit('error', new Error('Unexpected server response: 404'));
    currentSocket().emit('close');

    expect(writes).toHaveLength(1);
    expect(writes[0].startsWith(ERASE_LINE)).toBe(false); // nothing on the line to clear
    expect(writes[0]).toContain('no longer exists');
    expect(writes[0]).toContain(RECONNECT_LINK_TEXT);
  });
});

describe('PIR #1047 — oversized replay storm prevention', () => {
  function reconnectTo(pty: unknown, url: string): void {
    (pty as { reconnect(u?: string): void }).reconnect(url);
  }

  it('renders a >1MB replay (pause-bracketed) without reconnecting', () => {
    const { pty, writes } = makeAdapter();
    currentSocket().emit('open');
    const socketsBefore = WebSocket.instances.length;
    writes.length = 0;

    // Tower brackets the buffer snapshot: pause → (big replay) → resume.
    sendControl(currentSocket(), { type: 'pause', payload: {} });
    sendData(currentSocket(), Buffer.alloc(2 * 1024 * 1024, 0x41)); // 2 MB
    sendControl(currentSocket(), { type: 'resume', payload: {} });
    // The replay is held and painted once after the settle window (#1052);
    // advance past it so flushReplay() paints (first chunk is synchronous).
    vi.advanceTimersByTime(200);

    // No reconnect (the old bug looped here ~14k times), and content rendered.
    expect(WebSocket.instances.length).toBe(socketsBefore);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.join('')).not.toContain(RECONNECT_LINK_TEXT); // did not give up
    void pty;
  });

  it('drops live output over the queue limit instead of reconnecting', () => {
    const { writes } = makeAdapter();
    currentSocket().emit('open');
    const socketsBefore = WebSocket.instances.length;
    writes.length = 0;

    // Not bracketed → treated as live. The old code called reconnect() here.
    sendData(currentSocket(), Buffer.alloc(2 * 1024 * 1024, 0x42)); // 2 MB

    expect(WebSocket.instances.length).toBe(socketsBefore); // dropped, no reconnect
  });

  it('still renders normal-sized live output', () => {
    const { writes } = makeAdapter();
    currentSocket().emit('open');
    writes.length = 0;

    sendData(currentSocket(), Buffer.from('hello world', 'utf-8'));
    expect(writes.join('')).toContain('hello world');
  });

  it('reconnect requests a resume delta from the last seq', () => {
    const { writes } = makeAdapter();
    currentSocket().emit('open');
    writes.length = 0;

    sendControl(currentSocket(), { type: 'seq', payload: { seq: 42 } });
    currentSocket().emit('close');
    vi.advanceTimersByTime(1000); // scheduled reconnect opens a new socket

    expect((currentSocket() as unknown as { url: string }).url).toContain('resume=42');
  });

  it('a successor-session reconnect resets seq and does a full (no-resume) replay', () => {
    const { pty } = makeAdapter();
    currentSocket().emit('open');
    sendControl(currentSocket(), { type: 'seq', payload: { seq: 42 } });

    reconnectTo(pty, 'ws://localhost:4100/successor');

    const url = (currentSocket() as unknown as { url: string }).url;
    expect(url).toContain('/successor');
    expect(url).not.toContain('resume');
  });
});

describe('PIR #1047 — post-connect repaint nudge', () => {
  /** Open the adapter with known dimensions and an OPEN socket so sends record. */
  function makeOpenAdapter(cols: number, rows: number) {
    const { pty, writes } = makeAdapter();
    (pty as unknown as { setDimensions(d: { columns: number; rows: number }): void })
      .setDimensions({ columns: cols, rows: rows });
    const socket = currentSocket();
    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    return { pty, writes, socket };
  }

  it('forces a redraw nudge (rows-1 then rows) when the pane stays blank after connect', () => {
    const { socket } = makeOpenAdapter(100, 40);
    socket.sent.length = 0; // drop the on-open resize; isolate the nudge

    vi.advanceTimersByTime(500);

    // The nudge is a real size delta then back: 100x39 then 100x40.
    expect(sentResizes(socket)).toEqual([
      { cols: 100, rows: 39 },
      { cols: 100, rows: 40 },
    ]);
  });

  it('skips the nudge when output already rendered during the settle window', () => {
    const { socket } = makeOpenAdapter(100, 40);
    socket.sent.length = 0;

    // Live output arrives before the settle delay → pane is no longer blank.
    sendData(socket, Buffer.from('hello', 'utf-8'));
    vi.advanceTimersByTime(500);

    expect(sentResizes(socket).some((r) => r.rows === 39)).toBe(false);
  });
});

describe('PIR #1052 — forceRepaint on window refocus', () => {
  function makeOpenAdapter(cols: number, rows: number) {
    const { pty, writes } = makeAdapter();
    (pty as unknown as { setDimensions(d: { columns: number; rows: number }): void })
      .setDimensions({ columns: cols, rows: rows });
    const socket = currentSocket();
    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    return { pty: pty as unknown as { forceRepaint(): void; close(): void }, writes, socket };
  }

  it('forces a redraw nudge (rows-1 then rows) even after output has rendered', () => {
    const { pty, socket } = makeOpenAdapter(100, 40);
    // The pane has already painted (the refocus case): renderedSinceConnect is
    // true, which would suppress the connect-time nudge — but forceRepaint is
    // ungated and must still fire.
    sendData(socket, Buffer.from('hello', 'utf-8'));
    socket.sent.length = 0;

    pty.forceRepaint();

    expect(sentResizes(socket)).toEqual([
      { cols: 100, rows: 39 },
      { cols: 100, rows: 40 },
    ]);
  });

  it('no-ops when the socket is not OPEN', () => {
    const { pty, socket } = makeOpenAdapter(100, 40);
    socket.sent.length = 0;
    socket.readyState = WebSocket.OPEN + 1; // anything but OPEN

    pty.forceRepaint();

    expect(sentResizes(socket)).toEqual([]);
  });

  it('no-ops while a connect-time replay is in flight', () => {
    const { pty, socket } = makeOpenAdapter(100, 40);
    sendControl(socket, { type: 'pause', payload: {} }); // enter replay
    socket.sent.length = 0;

    pty.forceRepaint();

    expect(sentResizes(socket)).toEqual([]);
  });

  it('no-ops after the adapter is disposed', () => {
    const { pty, socket } = makeOpenAdapter(100, 40);
    socket.sent.length = 0;
    pty.close();

    pty.forceRepaint();

    expect(sentResizes(socket)).toEqual([]);
  });
});

describe('PIR #1052 — buffer replay and flush at the settled size', () => {
  function makeOpenAdapter(cols: number, rows: number) {
    const { pty, writes } = makeAdapter();
    (pty as unknown as { setDimensions(d: { columns: number; rows: number }): void })
      .setDimensions({ columns: cols, rows: rows });
    const socket = currentSocket();
    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    return { pty: pty as unknown as { setDimensions(d: { columns: number; rows: number }): void }, writes, socket };
  }

  it('holds the replay until the settle window elapses, then paints it once', () => {
    const { writes, socket } = makeOpenAdapter(100, 40);
    writes.length = 0;

    sendControl(socket, { type: 'pause', payload: {} });
    sendData(socket, Buffer.from('REPLAYED', 'utf-8'));
    sendControl(socket, { type: 'resume', payload: {} });

    // Nothing painted yet — the replay is held.
    expect(writes.join('')).toBe('');

    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST);
    expect(writes.join('')).toContain('REPLAYED');
  });

  it('paints at the final width when the size changes during the hold', () => {
    const { pty, writes, socket } = makeOpenAdapter(100, 40);
    writes.length = 0;

    sendControl(socket, { type: 'pause', payload: {} });
    sendData(socket, Buffer.from('FRAME', 'utf-8'));
    sendControl(socket, { type: 'resume', payload: {} }); // arms settle flush

    // Size settles to a new width mid-hold; the flush must wait for it and then
    // size the PTY to the final dimensions before painting.
    socket.sent.length = 0;
    pty.setDimensions({ columns: 116, rows: 41 });
    expect(writes.join('')).toBe(''); // still held

    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST);
    expect(writes.join('')).toContain('FRAME');
    expect(sentResizes(socket)).toContainEqual({ cols: 116, rows: 41 });
  });

  it('a size change resets the debounce so the paint waits for quiet', () => {
    const { pty, writes, socket } = makeOpenAdapter(100, 40);
    writes.length = 0;

    sendControl(socket, { type: 'pause', payload: {} });
    sendData(socket, Buffer.from('X', 'utf-8'));
    sendControl(socket, { type: 'resume', payload: {} });

    // Keep nudging the size just under the settle window — the flush keeps waiting.
    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST - 10);
    pty.setDimensions({ columns: 101, rows: 40 });
    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST - 10);
    expect(writes.join('')).toBe(''); // still held — debounce reset

    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST);
    expect(writes.join('')).toContain('X');
  });

  it('holds live output that arrives before the flush, preserving order', () => {
    const { writes, socket } = makeOpenAdapter(100, 40);
    writes.length = 0;

    sendControl(socket, { type: 'pause', payload: {} });
    sendData(socket, Buffer.from('HISTORY', 'utf-8'));
    sendControl(socket, { type: 'resume', payload: {} });
    // Live output arrives during the hold window — must be buffered after the
    // replay, not painted ahead of it.
    sendData(socket, Buffer.from('-LIVE', 'utf-8'));

    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST);
    expect(writes.join('')).toBe('HISTORY-LIVE');
  });
});

// ── #1681: wake re-arm + honest give-up banner ───────────────────────────────

/** Flush the microtask queue so an async give-up banner (probe-gated) settles.
 *  Independent of fake timers — the probe is a resolved promise, not a timer. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) { await Promise.resolve(); }
}

type WakeablePty = {
  open(d: unknown): void;
  onWake(): void;
  reconnect(): void;
  onDidWrite(cb: (s: string) => void): void;
};

/** Build an adapter with an optional injected liveness probe (#1681), exposing
 *  the `onWake` re-arm entry point. */
function makeAdapterWithProbe(probe?: () => Promise<boolean | null>) {
  const writes: string[] = [];
  const pty = new (CodevPseudoterminal as unknown as new (
    url: string, authKey: string | null, ch: unknown, probeHealth?: () => Promise<boolean | null>,
  ) => WakeablePty)('ws://localhost:4100/x', null, fakeOutputChannel(), probe);
  pty.onDidWrite((s: string) => { if (s) { writes.push(s); } });
  pty.open(undefined);
  return { pty, writes };
}

/** Burn the full 6-attempt budget so the next close exhausts it. */
function burnBudget(): void {
  for (let i = 0; i < 6; i++) {
    currentSocket().emit('close');
    vi.advanceTimersByTime(30000);
  }
}

describe('#1681 — wake signal re-arms the reconnect budget', () => {
  it('reconnects a transiently gave-up adapter on wake (the slept-laptop case)', () => {
    const { pty } = makeAdapterWithProbe();
    burnBudget();
    currentSocket().emit('close'); // 7th close → transient give-up
    const socketsBefore = WebSocket.instances.length;

    pty.onWake(); // window refocus after wake

    // A fresh socket is opened immediately (budget re-armed), and its open
    // clears the loop for a full fresh retry chain.
    expect(WebSocket.instances.length).toBe(socketsBefore + 1);
    currentSocket().readyState = WebSocket.OPEN;
    currentSocket().emit('open');
  });

  it('does NOT resurrect a permanent (4xx session-gone) give-up on wake (#936 guard)', () => {
    const { pty } = makeAdapterWithProbe();
    currentSocket().emit('error', new Error('Unexpected server response: 404'));
    currentSocket().emit('close'); // permanent give-up
    const socketsBefore = WebSocket.instances.length;

    pty.onWake();

    // The session is gone on Tower — retrying is hopeless, so wake is a no-op.
    expect(WebSocket.instances.length).toBe(socketsBefore);
  });

  it('skips the parked backoff wait: wake reconnects immediately mid-chain', () => {
    const { pty } = makeAdapterWithProbe();
    currentSocket().emit('close'); // schedules a 1s retry; adapter is parked
    const socketsBefore = WebSocket.instances.length;

    pty.onWake(); // fire before the 1s timer elapses

    // Reconnected now, without waiting out the backoff delay.
    expect(WebSocket.instances.length).toBe(socketsBefore + 1);
  });

  it('no-ops on a healthy OPEN connection (never drops a live terminal)', () => {
    const { pty } = makeAdapterWithProbe();
    currentSocket().readyState = WebSocket.OPEN;
    currentSocket().emit('open');
    const socketsBefore = WebSocket.instances.length;

    pty.onWake();

    expect(WebSocket.instances.length).toBe(socketsBefore);
  });

  it('wipes the stale give-up banner when a wake reconnects (recovery-render)', () => {
    // The user-reported glitch: after auto-recovery a half-overwritten banner
    // remnant ("…k here to reconnect]") strands on the composer line until the
    // next keystroke. The banner must be erased in place on the successful
    // reconnect, before the replay paints.
    const { pty, writes } = makeAdapterWithProbe(); // no probe → synchronous banner
    burnBudget();
    currentSocket().emit('close'); // transient give-up banner owns the line
    pty.onWake();                  // wake → fresh socket
    writes.length = 0;

    currentSocket().readyState = WebSocket.OPEN;
    currentSocket().emit('open');  // successful recovery
    expect(writes).toContain('\r\x1b[2K'); // banner erased in place, no remnant
  });

  it('no-ops before VS Code has open()ed the pty (no orphan socket)', () => {
    // A wake can land between terminal-manager registering the pty and VS Code
    // calling open(); re-arming then would leak a socket open()'s connect()
    // replaces without closing.
    const pty = new (CodevPseudoterminal as unknown as new (
      url: string, authKey: string | null, ch: unknown, probeHealth?: () => Promise<boolean>,
    ) => WakeablePty)('ws://localhost:4100/x', null, fakeOutputChannel());
    const socketsBefore = WebSocket.instances.length; // no open() yet

    pty.onWake();

    expect(WebSocket.instances.length).toBe(socketsBefore);
  });
});

describe('#1681 — exhausted-budget banner is worded honestly via the liveness probe', () => {
  it('says "Tower is up" when the probe reports Tower reachable', async () => {
    const { writes } = makeAdapterWithProbe(async () => true);
    burnBudget();
    writes.length = 0;
    currentSocket().emit('close'); // exhaust → probe-gated banner
    await flushMicrotasks();

    const banner = writes.find((w) => w.includes(RECONNECT_LINK_TEXT));
    expect(banner).toBeDefined();
    expect(banner).toContain('reconnect failed (Tower is up)');
    expect(banner).toContain('\x1b[31m'); // still the red failure notice
  });

  it('falls back to attempt-count wording when the probe blackholes past the cap', async () => {
    // A never-resolving probe (blackholed network) must not hold the banner for
    // the SDK's 10s request window — the 2s race resolves it to the fallback.
    const { writes } = makeAdapterWithProbe(() => new Promise<boolean>(() => {}));
    burnBudget();
    writes.length = 0;
    currentSocket().emit('close');
    await vi.advanceTimersByTimeAsync(2000); // trip the probe-timeout race

    const banner = writes.find((w) => w.includes(RECONNECT_LINK_TEXT));
    expect(banner).toBeDefined();
    expect(banner).toContain('unable to reconnect after 6 attempts');
  });

  it('says "Tower unreachable" when the probe reports Tower down', async () => {
    const { writes } = makeAdapterWithProbe(async () => false);
    burnBudget();
    writes.length = 0;
    currentSocket().emit('close');
    await flushMicrotasks();

    const banner = writes.find((w) => w.includes(RECONNECT_LINK_TEXT));
    expect(banner).toBeDefined();
    expect(banner).toContain('Tower unreachable');
  });

  it('falls back to attempt-count wording when the probe returns null (reachability unknown)', async () => {
    const { writes } = makeAdapterWithProbe(async () => null);
    burnBudget();
    writes.length = 0;
    currentSocket().emit('close');
    await flushMicrotasks();

    const banner = writes.find((w) => w.includes(RECONNECT_LINK_TEXT));
    expect(banner).toBeDefined();
    expect(banner).toContain('unable to reconnect after 6 attempts');
    expect(banner).not.toContain('Tower unreachable');
  });

  it('falls back to the plain attempt-count wording when no probe is injected', () => {
    const { writes } = makeAdapterWithProbe(undefined);
    burnBudget();
    writes.length = 0;
    currentSocket().emit('close'); // no probe → synchronous banner, old wording

    const banner = writes.find((w) => w.includes(RECONNECT_LINK_TEXT));
    expect(banner).toBeDefined();
    expect(banner).toContain('unable to reconnect after 6 attempts');
  });

  it('a slow probe never overwrites a permanent give-up that lands mid-probe', async () => {
    // The give-up-token guard: exhaust the budget (transient), start the probe,
    // then let a wake reconnect hit a permanent 4xx before the probe resolves.
    let resolveProbe: (up: boolean) => void = () => {};
    const probe = () => new Promise<boolean>((r) => { resolveProbe = r; });
    const { pty, writes } = makeAdapterWithProbe(probe);
    burnBudget();
    currentSocket().emit('close'); // transient give-up; liveness probe now pending

    pty.onWake();                  // wake re-arms → fresh socket
    currentSocket().emit('error', new Error('Unexpected server response: 404'));
    currentSocket().emit('close'); // the reconnect is a permanent 4xx
    const permanentBanner = writes.find((w) => w.includes('no longer exists'));
    expect(permanentBanner).toBeDefined();

    writes.length = 0;
    resolveProbe(true);            // the stale transient probe finally resolves
    await flushMicrotasks();

    // The now-stale exhausted-budget banner is suppressed — the permanent state
    // stands, uncontradicted.
    expect(writes.some((w) => w.includes('Tower is up'))).toBe(false);
    expect(writes.some((w) => w.includes('unable to reconnect'))).toBe(false);
  });
});


// ── Spec 2202: the size belongs to the window in use ────────────────────────

type SizedPty = {
  open(d: unknown): void;
  close(): void;
  reconnect(): void;
  setDimensions(d: { columns: number; rows: number }): void;
  takeSize(reason: 'focused' | 'asked'): void;
  forceRepaint(): void;
  sizeLine(): { cols: number; rows: number; by: string | null } | null;
  onDidWrite(cb: (s: string) => void): void;
  onDidOverrideDimensions(cb: (d: { columns: number; rows: number } | undefined) => void): void;
  onDidChangeSizeLine(cb: () => void): void;
};

describe('Spec 2202 — VS Code takes the size when used and draws a smaller real size', () => {
  /** An adapter whose panel is `cols`×`rows`, connected, recording overrides and line changes. */
  function makeSized(cols: number, rows: number) {
    const writes: string[] = [];
    const overrides: Array<{ columns: number; rows: number } | undefined> = [];
    let lineChanges = 0;
    const pty = new (CodevPseudoterminal as unknown as new (
      url: string, authKey: string | null, ch: unknown,
    ) => SizedPty)('ws://localhost:4100/x', null, fakeOutputChannel());
    pty.onDidWrite((t: string) => { if (t) { writes.push(t); } });
    pty.onDidOverrideDimensions((d) => overrides.push(d));
    pty.onDidChangeSizeLine(() => { lineChanges++; });
    pty.open({ columns: cols, rows });
    const socket = currentSocket();
    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    return { pty, writes, overrides, socket, lineChanges: () => lineChanges };
  }

  function sizeFrame(
    socket: { emit(e: string, ...a: unknown[]): void },
    cols: number, rows: number, holder: 'you' | 'other' | 'none', by?: string,
  ): void {
    sendControl(socket, { type: 'size', payload: by ? { cols, rows, holder, by } : { cols, rows, holder } });
  }

  it('says it is VS Code on the WebSocket URL, beside a resume', () => {
    const { socket } = makeSized(100, 40);
    expect((socket as unknown as { url: string }).url).toBe('ws://localhost:4100/x?kind=vscode');

    sendControl(socket, { type: 'seq', payload: { seq: 7 } });
    socket.emit('close');
    vi.advanceTimersByTime(1000);
    expect((currentSocket() as unknown as { url: string }).url).toBe('ws://localhost:4100/x?kind=vscode&resume=7');
  });

  it('draws a smaller real size held by another window, with the status line naming it', () => {
    const { pty, overrides, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS');

    expect(overrides).toEqual([{ columns: 80, rows: 30 }]);
    expect(pty.sizeLine()).toEqual({ cols: 80, rows: 30, by: 'Chrome on macOS' });
  });

  it('cannot draw a bigger real size (VS Code\'s limit), but still shows the line', () => {
    const { pty, overrides, socket } = makeSized(100, 40);
    sizeFrame(socket, 177, 60, 'other', 'Chrome on macOS');

    expect(overrides).toEqual([]);
    expect(pty.sizeLine()).toEqual({ cols: 177, rows: 60, by: 'Chrome on macOS' });

    // Taller but narrower does not fit either.
    sizeFrame(socket, 90, 50, 'other', 'Chrome on macOS');
    expect(overrides).toEqual([]);
  });

  it('shows no line and draws no override when the real size is this panel\'s', () => {
    const { pty, overrides, socket } = makeSized(100, 40);
    sizeFrame(socket, 100, 40, 'other', 'Chrome on macOS');

    expect(overrides).toEqual([]);
    expect(pty.sizeLine()).toBeNull();
  });

  it('names nobody when no window holds the size', () => {
    const { pty, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'none');

    expect(pty.sizeLine()).toEqual({ cols: 80, rows: 30, by: null });
  });

  it('fits its panel again, with no line, once it holds the size', () => {
    const { pty, overrides, socket, lineChanges } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS');
    const changesBefore = lineChanges();

    sizeFrame(socket, 100, 40, 'you');

    expect(overrides).toEqual([{ columns: 80, rows: 30 }, undefined]);
    expect(pty.sizeLine()).toBeNull();
    expect(lineChanges()).toBe(changesBefore + 1);
  });

  it('never sends or keeps the drawn size VS Code reports back: only the panel\'s size', () => {
    const { pty, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS');
    socket.sent.length = 0;

    // VS Code reports the overridden grid back through setDimensions.
    pty.setDimensions({ columns: 80, rows: 30 });
    expect(sentResizes(socket)).toEqual([]);

    // Taking the size sends the panel's size, not the drawn one.
    pty.takeSize('asked');
    expect(sentControls(socket, 'take')).toEqual([{ cols: 100, rows: 40, reason: 'asked' }]);
  });

  it('reports a real panel change, and stops drawing a real size the panel no longer fits', () => {
    const { pty, overrides, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS');
    socket.sent.length = 0;

    // While drawing 80x30, VS Code reports the smaller of the drawn size and the panel's.
    pty.setDimensions({ columns: 70, rows: 30 });

    expect(sentResizes(socket)).toEqual([{ cols: 70, rows: 30 }]);
    expect(overrides).toEqual([{ columns: 80, rows: 30 }, undefined]);
    expect(pty.sizeLine()).toEqual({ cols: 80, rows: 30, by: 'Chrome on macOS' });
  });

  it('takes the size when focused, unless it already holds it at the panel\'s size', () => {
    const { pty, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS');
    socket.sent.length = 0;

    pty.takeSize('focused');
    expect(sentControls(socket, 'take')).toEqual([{ cols: 100, rows: 40, reason: 'focused' }]);

    sizeFrame(socket, 100, 40, 'you');
    socket.sent.length = 0;
    pty.takeSize('focused');
    expect(sentControls(socket, 'take')).toEqual([]);

    // Asking always sends.
    pty.takeSize('asked');
    expect(sentControls(socket, 'take')).toEqual([{ cols: 100, rows: 40, reason: 'asked' }]);
  });

  it('sends no take while disconnected', () => {
    const { pty, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS');
    socket.sent.length = 0;
    socket.readyState = WebSocket.OPEN + 1;

    pty.takeSize('asked');
    expect(socket.sent).toEqual([]);
  });

  it('sends no size nudges when another window holds the size', () => {
    const { pty, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS');
    socket.sent.length = 0;

    vi.advanceTimersByTime(500); // the connect nudge (#1047)
    sendData(socket, Buffer.from('drawn', 'utf-8'));
    pty.forceRepaint(); // the refocus nudge (#1052)

    expect(sentResizes(socket)).toEqual([]);
  });

  it('keeps both nudges when it holds the size', () => {
    const { pty, socket } = makeSized(100, 40);
    sizeFrame(socket, 100, 40, 'you');
    socket.sent.length = 0;

    vi.advanceTimersByTime(500);
    expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 39 }, { cols: 100, rows: 40 }]);

    sendData(socket, Buffer.from('drawn', 'utf-8'));
    socket.sent.length = 0;
    pty.forceRepaint();
    expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 39 }, { cols: 100, rows: 40 }]);
  });

  it('writes the replay at the real size it was drawn at, then reports the panel (holding nothing)', () => {
    const { writes, overrides, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS'); // before the replay, as Tower sends it
    writes.length = 0;
    socket.sent.length = 0;

    sendControl(socket, { type: 'pause', payload: {} });
    sendData(socket, Buffer.from('FRAME', 'utf-8'));
    sendControl(socket, { type: 'resume', payload: {} });
    // The flush, then the write's end on the next turn (a fake immediate lands 1 ms later).
    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST + 1);

    expect(writes.join('')).toBe('FRAME');
    expect(overrides).toEqual([{ columns: 80, rows: 30 }]); // drawn at 80x30 throughout
    expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 40 }]); // the panel, recorded by Tower
  });

  it('writes the replay at the real size even when it holds the size, then fits its panel', () => {
    const { pty, writes, overrides, socket } = makeSized(100, 40);
    // Holding, but the real size is still an earlier, smaller one: the replay was drawn at it.
    sizeFrame(socket, 80, 30, 'you');
    expect(overrides).toEqual([]);
    writes.length = 0;
    socket.sent.length = 0;

    sendControl(socket, { type: 'pause', payload: {} });
    expect(overrides).toEqual([{ columns: 80, rows: 30 }]);
    sendData(socket, Buffer.from('FRAME', 'utf-8'));
    sendControl(socket, { type: 'resume', payload: {} });
    // VS Code reports the drawn grid back mid-hold: no resize, no reset of the settle debounce.
    pty.setDimensions({ columns: 80, rows: 30 });
    expect(sentResizes(socket)).toEqual([]);

    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST + 1);

    expect(writes.join('')).toBe('FRAME');
    // Written at 80x30, then back to the panel, whose size this window then sets.
    expect(overrides).toEqual([{ columns: 80, rows: 30 }, undefined]);
    expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 40 }]);
  });

  it('reports the panel only after the last chunk of a long replay is written', () => {
    const { writes, overrides, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'you');
    sendControl(socket, { type: 'pause', payload: {} });
    sendData(socket, Buffer.from('x'.repeat(40_000), 'utf-8')); // three 16 KB chunks
    sendControl(socket, { type: 'resume', payload: {} });
    writes.length = 0;
    socket.sent.length = 0;

    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST - 1);
    vi.advanceTimersToNextTimer(); // the flush: first chunk only
    expect(writes.length).toBe(1);
    expect(sentResizes(socket)).toEqual([]);
    expect(overrides).toEqual([{ columns: 80, rows: 30 }]);

    vi.runAllTimers();
    expect(writes.join('').length).toBe(40_000);
    expect(overrides).toEqual([{ columns: 80, rows: 30 }, undefined]);
    expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 40 }]);
  });

  it('a replay write that outlives its connection reports nothing on the next one', () => {
    const { pty, socket } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'you');
    sendControl(socket, { type: 'pause', payload: {} });
    sendData(socket, Buffer.from('x'.repeat(40_000), 'utf-8'));
    sendControl(socket, { type: 'resume', payload: {} });
    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST - 1);
    vi.advanceTimersToNextTimer(); // the flush: first chunk only

    pty.reconnect();
    const next = currentSocket();
    next.readyState = WebSocket.OPEN;
    next.emit('open');
    next.sent.length = 0;

    vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST); // the old write's remaining chunks, not the nudge
    expect(sentResizes(next)).toEqual([]);
  });

  it('ignores a size frame that is not a size', () => {
    const { pty, overrides, socket } = makeSized(100, 40);
    sendControl(socket, { type: 'size', payload: { cols: 80.5, rows: 30, holder: 'other' } });
    sendControl(socket, { type: 'size', payload: { cols: 80, rows: 30, holder: 'someone' } });
    sendControl(socket, { type: 'size', payload: { cols: 80, rows: 30, holder: 'other', by: 7 } });
    sendControl(socket, { type: 'size', payload: { cols: 80, rows: 30, holder: 'other', by: 'x'.repeat(65) } });

    expect(overrides).toEqual([]);
    expect(pty.sizeLine()).toBeNull();
    // Still a Tower without holders as far as this adapter knows: the nudge is today's.
    socket.sent.length = 0;
    vi.advanceTimersByTime(500);
    expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 39 }, { cols: 100, rows: 40 }]);
  });

  it('forgets who holds the size when the connection drops, until Tower says again', () => {
    const { pty, socket, lineChanges } = makeSized(100, 40);
    sizeFrame(socket, 80, 30, 'other', 'Chrome on macOS');
    const before = lineChanges();

    socket.emit('close');
    vi.advanceTimersByTime(1000); // the scheduled reconnect

    expect(pty.sizeLine()).toBeNull();
    expect(lineChanges()).toBe(before + 1);
    sizeFrame(currentSocket(), 80, 30, 'other', 'Chrome on macOS');
    expect(pty.sizeLine()).toEqual({ cols: 80, rows: 30, by: 'Chrome on macOS' });
  });

  describe('with a Tower that predates holders (no size frame)', () => {
    it('sends the panel\'s size on connect and after the replay, and nudges as before', () => {
      const { writes, overrides, socket } = makeSized(100, 40);
      expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 40 }]);
      socket.sent.length = 0;

      sendControl(socket, { type: 'pause', payload: {} });
      sendData(socket, Buffer.from('FRAME', 'utf-8'));
      sendControl(socket, { type: 'resume', payload: {} });
      vi.advanceTimersByTime(REPLAY_SETTLE_MS_TEST);

      // As before: the size first, then the paint.
      expect(writes.join('')).toBe('FRAME');
      expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 40 }]);
      expect(overrides).toEqual([]);
    });

    it('focus sends nothing; the command sends the panel\'s size as a resize; no line', () => {
      const { pty, socket } = makeSized(100, 40);
      socket.sent.length = 0;

      pty.takeSize('focused');
      expect(socket.sent).toEqual([]);

      pty.takeSize('asked');
      expect(sentControls(socket, 'take')).toEqual([]);
      expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 40 }]);
      expect(pty.sizeLine()).toBeNull();
    });

    it('nudges on refocus', () => {
      const { pty, socket } = makeSized(100, 40);
      sendData(socket, Buffer.from('drawn', 'utf-8'));
      socket.sent.length = 0;

      pty.forceRepaint();
      expect(sentResizes(socket)).toEqual([{ cols: 100, rows: 39 }, { cols: 100, rows: 40 }]);
    });
  });
});
