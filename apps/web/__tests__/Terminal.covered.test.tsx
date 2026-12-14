/**
 * Spec 2136 (R2.6 as amended at review, 2026-12-10): a terminal the conversation view covers imposes no
 * size. It stays connected, but sends Tower no `resize`, so a phone reading the conversation never
 * reshapes the terminal for every other page, and is not refitted as its pane changes. Uncovered, it
 * fits its pane and sends its size once. A terminal never covered sends its size, and is fitted, as it
 * always has. Here Tower is one that predates size holders; `Terminal.size-holder.test.tsx` has the
 * same for a Tower that says who holds the size (Spec 2202).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

let mockFitFn: ReturnType<typeof vi.fn>;
let resizeHandler: ((size: { cols: number; rows: number }) => void) | null = null;
let socket: {
  send: ReturnType<typeof vi.fn>;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null;
} | null = null;
/** What the terminal has written to its screen. */
let written: string[] = [];
/** The pane's size watcher's callback: a change of the pane's size. */
let paneChanged: (() => void) | null = null;

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    loadAddon = vi.fn();
    open = vi.fn();
    // As xterm does, the callback once the data is drawn.
    write = vi.fn((data: string, done?: () => void) => {
      written.push(data);
      done?.();
    });
    paste = vi.fn();
    getSelection = vi.fn().mockReturnValue('');
    dispose = vi.fn();
    onData = vi.fn();
    onResize = vi.fn((handler: (size: { cols: number; rows: number }) => void) => {
      resizeHandler = handler;
      return { dispose: vi.fn() };
    });
    onCursorMove = vi.fn(() => ({ dispose: vi.fn() }));
    onScroll = vi.fn(() => ({ dispose: vi.fn() }));
    registerLinkProvider = vi.fn(() => ({ dispose: vi.fn() }));
    parser = { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) };
    attachCustomKeyEventHandler = vi.fn();
    scrollToBottom = vi.fn();
    resize = vi.fn();
    options = {};
    cols = 48;
    rows = 51;
    buffer = { active: { type: 'normal' } };
  }
  return { Terminal: MockTerminal };
});

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = vi.fn();
    dispose = vi.fn();
    constructor() {
      mockFitFn = this.fit;
    }
  },
}));
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class { constructor() { throw new Error('no webgl'); } },
}));
vi.mock('@xterm/addon-canvas', () => ({
  CanvasAddon: class { dispose = vi.fn(); },
}));
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class { dispose = vi.fn(); constructor(_handler?: unknown, _opts?: unknown) {} },
}));

vi.stubGlobal('WebSocket', class {
  static OPEN = 1;
  readyState = 1;
  binaryType = 'arraybuffer';
  send = vi.fn();
  close = vi.fn();
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor() {
    socket = this;
  }
});

vi.stubGlobal('ResizeObserver', class {
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(callback: () => void) {
    paneChanged = callback;
  }
});

vi.mock('../src/hooks/useMediaQuery.js', () => ({
  useMediaQuery: () => false,
}));

import { Terminal } from '../src/components/Terminal.js';

const FRAME_CONTROL = 0x00;
const FRAME_DATA = 0x01;

/** A frame from Tower. */
function receive(prefix: number, text: string): void {
  const body = new TextEncoder().encode(text);
  const frame = new Uint8Array(body.length + 1);
  frame[0] = prefix;
  frame.set(body, 1);
  socket?.onmessage?.({ data: frame.buffer });
}

/** The resize control frames sent so far. */
function resizes(): Array<Record<string, unknown>> {
  if (socket === null) return [];
  return socket.send.mock.calls
    .map(call => new Uint8Array(call[0] as ArrayBuffer))
    .filter(bytes => bytes[0] === FRAME_CONTROL)
    .map(bytes => JSON.parse(new TextDecoder().decode(bytes.subarray(1))) as { type: string; payload: Record<string, unknown> })
    .filter(frame => frame.type === 'resize')
    .map(frame => frame.payload);
}

function open(): void {
  socket?.onopen?.(new Event('open'));
}

describe('a terminal the conversation view covers (Spec 2136, R2.6 as amended)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    socket = null;
    resizeHandler = null;
    written = [];
    paneChanged = null;
    // A pane with a size, so a fit is not skipped as for a hidden one (jsdom lays nothing out).
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('never covered: sends its size when its socket opens and when it is resized, as today', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    open();
    expect(resizes()).toEqual([{ cols: 48, rows: 51 }]);
    resizeHandler?.({ cols: 100, rows: 30 });
    expect(resizes()).toEqual([{ cols: 48, rows: 51 }, { cols: 100, rows: 30 }]);
  });

  it('covered: stays connected but sends no size, on opening or on any resize', () => {
    render(<Terminal wsPath="/ws/terminal/t" covered />);
    open();
    resizeHandler?.({ cols: 100, rows: 30 });
    vi.advanceTimersByTime(2_000);
    expect(socket).not.toBeNull();
    expect(resizes()).toEqual([]);
  });

  it('uncovered: fits its pane and sends its size once; covered again, nothing', () => {
    const { rerender } = render(<Terminal wsPath="/ws/terminal/t" covered />);
    open();
    mockFitFn.mockClear();
    rerender(<Terminal wsPath="/ws/terminal/t" covered={false} />);
    expect(mockFitFn).toHaveBeenCalledTimes(1);
    expect(resizes()).toEqual([{ cols: 48, rows: 51 }]);

    rerender(<Terminal wsPath="/ws/terminal/t" covered />);
    resizeHandler?.({ cols: 100, rows: 30 });
    expect(resizes()).toHaveLength(1);
  });

  // The end of the replay sizes an uncovered terminal so its program redraws at the settled width.
  it('never covered: the end of its replay sends its size, as today', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    open();
    receive(FRAME_DATA, 'the screen as it was');
    receive(FRAME_CONTROL, JSON.stringify({ type: 'replay-complete' }));
    expect(written).toContain('the screen as it was');
    expect(resizes()).toEqual([{ cols: 48, rows: 51 }, { cols: 48, rows: 51 }]);
  });

  it('covered: the end of its replay draws the screen and sends no size; an empty replay sends none either', () => {
    render(<Terminal wsPath="/ws/terminal/t" covered />);
    open();
    receive(FRAME_DATA, 'the screen as it was');
    receive(FRAME_CONTROL, JSON.stringify({ type: 'replay-complete' }));
    expect(written).toContain('the screen as it was');
    vi.advanceTimersByTime(2_000);
    expect(resizes()).toEqual([]);

    cleanup();
    render(<Terminal wsPath="/ws/terminal/t" covered />);
    open();
    receive(FRAME_CONTROL, JSON.stringify({ type: 'replay-complete' }));
    vi.advanceTimersByTime(2_000);
    expect(resizes()).toEqual([]);
  });

  it('never covered: fitted to its pane when the pane changes, as today', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    open();
    vi.advanceTimersByTime(1_000);
    mockFitFn.mockClear();
    paneChanged?.();
    vi.advanceTimersByTime(1_000);
    expect(mockFitFn).toHaveBeenCalledTimes(1);
  });

  it('covered: not fitted as its pane changes, so its screen stays at the size it was written for; shown, fitted once', () => {
    const { rerender } = render(<Terminal wsPath="/ws/terminal/t" covered />);
    open();
    vi.advanceTimersByTime(1_000);
    mockFitFn.mockClear();
    paneChanged?.();
    vi.advanceTimersByTime(1_000);
    expect(mockFitFn).not.toHaveBeenCalled();

    rerender(<Terminal wsPath="/ws/terminal/t" covered={false} />);
    expect(mockFitFn).toHaveBeenCalledTimes(1);
    expect(resizes()).toEqual([{ cols: 48, rows: 51 }]);
  });
});
