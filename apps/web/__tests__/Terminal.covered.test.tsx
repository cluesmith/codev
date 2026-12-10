/**
 * Spec 2136 (R2.6 as amended at review, 2026-12-10): a terminal the conversation view covers imposes no
 * size. It stays connected, but sends Tower no `resize`, so a phone reading the conversation never
 * reshapes the terminal for every other page. Uncovered, it fits its pane and sends its size once,
 * flagged `onlyIfChanged`. A terminal never covered sends its size as it always has.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

let mockFitFn: ReturnType<typeof vi.fn>;
let resizeHandler: ((size: { cols: number; rows: number }) => void) | null = null;
let socket: { send: ReturnType<typeof vi.fn>; onopen: ((ev: Event) => void) | null } | null = null;

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    loadAddon = vi.fn();
    open = vi.fn();
    write = vi.fn();
    paste = vi.fn();
    getSelection = vi.fn().mockReturnValue('');
    dispose = vi.fn();
    onData = vi.fn();
    onResize = vi.fn((handler: (size: { cols: number; rows: number }) => void) => {
      resizeHandler = handler;
    });
    onScroll = vi.fn(() => ({ dispose: vi.fn() }));
    registerLinkProvider = vi.fn(() => ({ dispose: vi.fn() }));
    attachCustomKeyEventHandler = vi.fn();
    scrollToBottom = vi.fn();
    resize = vi.fn();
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
});

vi.mock('../src/hooks/useMediaQuery.js', () => ({
  useMediaQuery: () => false,
}));

import { Terminal } from '../src/components/Terminal.js';

const FRAME_CONTROL = 0x00;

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
  });

  afterEach(() => {
    cleanup();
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

  it('uncovered: fits its pane and sends its size once, flagged onlyIfChanged; covered again, nothing', () => {
    const { rerender } = render(<Terminal wsPath="/ws/terminal/t" covered />);
    open();
    mockFitFn.mockClear();
    rerender(<Terminal wsPath="/ws/terminal/t" covered={false} />);
    expect(mockFitFn).toHaveBeenCalledTimes(1);
    expect(resizes()).toEqual([{ cols: 48, rows: 51, onlyIfChanged: true }]);

    rerender(<Terminal wsPath="/ws/terminal/t" covered />);
    resizeHandler?.({ cols: 100, rows: 30 });
    expect(resizes()).toHaveLength(1);
  });
});
