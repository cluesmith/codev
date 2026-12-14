/**
 * Issue #2119: Tower sends a `replay-complete` control frame after the attach
 * replay, and the Terminal paints the replay when it arrives, on an open and
 * on a reconnect. Before it, every open waited on a fixed 500 ms timer because
 * the client could not tell when the replay had ended. Against a Tower that
 * never sends the frame (older than #2119), that timer is still the fallback.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

const wsInstances: MockWs[] = [];

function controlFrame(type: string, payload: Record<string, unknown> = {}): ArrayBuffer {
  const encoded = new TextEncoder().encode(JSON.stringify({ type, payload }));
  const frame = new Uint8Array(1 + encoded.length);
  frame[0] = 0x00;
  frame.set(encoded, 1);
  return frame.buffer;
}

function dataFrame(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const frame = new Uint8Array(1 + encoded.length);
  frame[0] = 0x01;
  frame.set(encoded, 1);
  return frame.buffer;
}

class MockWs {
  static OPEN = 1;
  readyState = 0;
  binaryType = 'arraybuffer';
  url: string;
  send = vi.fn();
  close = vi.fn();
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    wsInstances.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 } as CloseEvent);
  }
  /**
   * What Tower sends on attach: the replay (pause/data/resume when non-empty), then seq.
   * `repaint` is replay-complete's payload (#2123); left out, as an older Tower sends it.
   */
  replay(text: string, { replayComplete, repaint, seq = 7 }: { replayComplete: boolean; repaint?: boolean; seq?: number }) {
    if (text) {
      this.onmessage?.({ data: controlFrame('pause') });
      this.onmessage?.({ data: dataFrame(text) });
      this.onmessage?.({ data: controlFrame('resume') });
    }
    if (replayComplete) this.onmessage?.({ data: controlFrame('replay-complete', repaint === undefined ? {} : { repaint }) });
    this.onmessage?.({ data: controlFrame('seq', { seq }) });
  }
  output(text: string) {
    this.onmessage?.({ data: dataFrame(text) });
  }
}
vi.stubGlobal('WebSocket', MockWs);

let term: { write: ReturnType<typeof vi.fn>; reset: ReturnType<typeof vi.fn> };
vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    loadAddon = vi.fn();
    open = vi.fn();
    write = vi.fn((_data: string, cb?: () => void) => { cb?.(); });
    reset = vi.fn();
    paste = vi.fn();
    getSelection = vi.fn().mockReturnValue('');
    dispose = vi.fn();
    onData = vi.fn();
    onResize = vi.fn(() => ({ dispose: vi.fn() }));
    onCursorMove = vi.fn(() => ({ dispose: vi.fn() }));
    onScroll = vi.fn(() => ({ dispose: vi.fn() }));
    registerLinkProvider = vi.fn(() => ({ dispose: vi.fn() }));
    parser = { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) };
    modes = { mouseTrackingMode: 'none' };
    onWriteParsed = vi.fn(() => ({ dispose: vi.fn() }));
    attachCustomKeyEventHandler = vi.fn();
    scrollToBottom = vi.fn();
    cols = 80;
    rows = 24;
    buffer = { active: { type: 'normal' } };
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    constructor() { term = this as unknown as typeof term; }
  }
  return { Terminal: MockTerminal };
});
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit = vi.fn(); dispose = vi.fn(); } }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { constructor() { throw new Error('no webgl'); } } }));
vi.mock('@xterm/addon-canvas', () => ({ CanvasAddon: class { dispose = vi.fn(); } }));
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class { dispose = vi.fn(); constructor(_h?: unknown, _o?: unknown) {} },
}));
vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn(); });

import { Terminal } from '../src/components/Terminal.js';

const REPLAY = 'line 1\r\nline 2\r\n$ ';
const written = () => term.write.mock.calls.map((call) => call[0] as string);

/**
 * Resize control frames a socket has sent. A flush ends with one; a second
 * flush would send another (an extra SIGWINCH) even with nothing left to write.
 */
const resizesSent = (ws: MockWs) => ws.send.mock.calls
  .map((call) => new Uint8Array(call[0] as ArrayBuffer))
  .filter((bytes) => bytes[0] === 0x00)
  .filter((bytes) => JSON.parse(new TextDecoder().decode(bytes.subarray(1))).type === 'resize').length;

/**
 * Mount, connect, and come back from one dropped connection; returns the new socket. `seq` is
 * the sequence number the first connection was given: 0 for a session with no newline yet.
 */
function reconnected(seq = 7): MockWs {
  const first = wsInstances[0];
  act(() => { first.open(); first.replay(REPLAY, { replayComplete: true, seq }); });
  act(() => { first.drop(); });
  act(() => { vi.advanceTimersByTime(1000); }); // first backoff step
  const next = wsInstances[1];
  act(() => { next.open(); });
  term.write.mockClear();
  term.reset.mockClear();
  return next;
}

describe('Terminal paints the replay on replay-complete (Issue #2119)', () => {
  beforeEach(() => {
    wsInstances.length = 0;
    vi.useFakeTimers();
    render(<Terminal wsPath="/ws/terminal/t1" />);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('paints an open as soon as the frame arrives, without waiting on the timer', () => {
    act(() => { wsInstances[0].open(); wsInstances[0].replay(REPLAY, { replayComplete: true }); });
    expect(written()).toEqual([REPLAY]);
    const resizes = resizesSent(wsInstances[0]);

    // The fallback timer is cancelled: no second flush, so nothing written or resized again.
    act(() => { vi.advanceTimersByTime(1000); });
    expect(written()).toEqual([REPLAY]);
    expect(resizesSent(wsInstances[0])).toBe(resizes);
  });

  it('writes live output straight through once an empty replay has completed', () => {
    act(() => { wsInstances[0].open(); wsInstances[0].replay('', { replayComplete: true }); });
    act(() => { wsInstances[0].output('echo of a key'); });
    expect(written()).toEqual(['echo of a key']);
  });

  it('paints a reconnect as soon as the frame arrives, and echoes typed keys at once', () => {
    const next = reconnected();
    act(() => { next.replay(REPLAY, { replayComplete: true }); });
    expect(written()).toEqual([REPLAY]);

    act(() => { next.output('k'); });
    expect(written()).toEqual([REPLAY, 'k']);
  });

  it('falls back to the 500 ms timer against a Tower that never sends the frame (open)', () => {
    act(() => { wsInstances[0].open(); wsInstances[0].replay(REPLAY, { replayComplete: false }); });
    act(() => { vi.advanceTimersByTime(499); });
    expect(written()).toEqual([]);

    act(() => { vi.advanceTimersByTime(1); });
    expect(written()).toEqual([REPLAY]);
  });

  it('falls back to the 500 ms timer against a Tower that never sends the frame (reconnect)', () => {
    const next = reconnected();
    act(() => { next.replay(REPLAY, { replayComplete: false }); });
    act(() => { vi.advanceTimersByTime(499); });
    expect(written()).toEqual([]);

    act(() => { vi.advanceTimersByTime(1); });
    expect(written()).toEqual([REPLAY]);
  });

  it('ignores a replay-complete that arrives after the replay was already painted', () => {
    act(() => { wsInstances[0].open(); wsInstances[0].replay(REPLAY, { replayComplete: false }); });
    act(() => { vi.advanceTimersByTime(500); });
    act(() => { wsInstances[0].output('live'); });
    const resizes = resizesSent(wsInstances[0]);
    act(() => { wsInstances[0].onmessage?.({ data: controlFrame('replay-complete') }); });
    expect(written()).toEqual([REPLAY, 'live']);
    expect(resizesSent(wsInstances[0])).toBe(resizes);
  });
});

/** The terminal's calls in order, reset and writes, to see a reset come before the replay. */
const calls = () => [
  ...term.reset.mock.invocationCallOrder.map((order) => ({ order, call: 'reset' })),
  ...term.write.mock.calls.map((call, i) => ({ order: term.write.mock.invocationCallOrder[i], call: call[0] as string })),
].sort((a, b) => a.order - b.order).map((c) => c.call);

describe('a reconnect whose replay repaints the terminal clears it first (Issue #2123)', () => {
  const PROMPT = '$ pack my bo';

  beforeEach(() => {
    wsInstances.length = 0;
    vi.useFakeTimers();
    render(<Terminal wsPath="/ws/terminal/t1" />);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('a session with no newline yet: the reconnect gets the whole terminal back, and the screen is cleared before it', () => {
    const next = reconnected(0);
    expect(next.url).not.toContain('resume=');
    act(() => { next.replay(PROMPT, { replayComplete: true, repaint: true, seq: 0 }); });
    expect(calls()).toEqual(['reset', PROMPT]);
  });

  it('against a Tower that does not say (older than #2123), a connection without resume is a repaint', () => {
    const next = reconnected(0);
    act(() => { next.replay(PROMPT, { replayComplete: false, seq: 0 }); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(calls()).toEqual(['reset', PROMPT]);
  });

  it('a resume answered with the lines since keeps the screen and its scrollback', () => {
    const next = reconnected(7);
    expect(next.url).toContain('resume=7');
    act(() => { next.replay('line 3\r\n', { replayComplete: true, repaint: false }); });
    expect(calls()).toEqual(['line 3\r\n']);
  });

  it('a resume Tower answers with a snapshot (a full-screen app) is a repaint', () => {
    const next = reconnected(7);
    act(() => { next.replay(REPLAY, { replayComplete: true, repaint: true }); });
    expect(calls()).toEqual(['reset', REPLAY]);
  });

  it('the first connection of a page has no screen to clear', () => {
    act(() => { wsInstances[0].open(); wsInstances[0].replay(REPLAY, { replayComplete: true, repaint: true }); });
    expect(term.reset).not.toHaveBeenCalled();
    expect(written()).toEqual([REPLAY]);
  });
});
