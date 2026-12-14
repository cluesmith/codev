/**
 * Spec 2202 in the browser terminal: a window that does not hold the terminal's size draws the
 * real size (never re-fitted to its pane), tells Tower only what its pane fits and only while it
 * is seen, takes the size when used, and behaves as before with a Tower that sends no `size`.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { render, cleanup, act, screen, fireEvent } from '@testing-library/react';

// ── Geometry the mocks share ──────────────────────────────────────────────────────────────────
// The pane is `pane.width` x `pane.height` px; a cell at 13 px is 8 x 15 px and scales with the
// font. The pane fits 87x30 at the normal font.
const pane = { width: 700, height: 450, visible: true };
const CELL = { width: 8, height: 15 };

interface MockTerm {
  cols: number;
  rows: number;
  options: { fontSize: number; scrollback: number };
  element: HTMLElement | null;
  textarea: HTMLTextAreaElement | null;
  written: Array<{ data: string; cols: number; rows: number }>;
  resize: Mock<(cols: number, rows: number) => void>;
  resizeHandler: ((e: { cols: number; rows: number }) => void) | null;
}

let term: MockTerm;
let sockets: MockSocket[] = [];

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    cols = 80;
    rows = 24;
    options = { fontSize: 13, scrollback: 50000 };
    element: HTMLElement | null = null;
    textarea: HTMLTextAreaElement | null = null;
    written: Array<{ data: string; cols: number; rows: number }> = [];
    resizeHandler: ((e: { cols: number; rows: number }) => void) | null = null;
    _core = {
      _renderService: {
        clear: vi.fn(),
        dimensions: {
          css: {
            // As the DOM renderer says it: the grid's width, rounded, over its columns.
            get cell() {
              const ratio = term.options.fontSize / 13;
              return { width: Math.round(CELL.width * ratio * term.cols) / term.cols, height: CELL.height * ratio };
            },
          },
          device: {
            get cell() {
              const ratio = term.options.fontSize / 13;
              return { width: CELL.width * ratio, height: CELL.height * ratio };
            },
          },
        },
      },
      viewport: { scrollBarWidth: 0 },
    };
    loadAddon = vi.fn();
    open = vi.fn((parent: HTMLElement) => {
      this.element = document.createElement('div');
      this.textarea = document.createElement('textarea');
      this.element.appendChild(this.textarea);
      parent.appendChild(this.element);
    });
    write = vi.fn((data: string, cb?: () => void) => {
      this.written.push({ data, cols: this.cols, rows: this.rows });
      if (cb) cb();
    });
    resize = vi.fn((cols: number, rows: number) => {
      const changed = cols !== this.cols || rows !== this.rows;
      this.cols = cols;
      this.rows = rows;
      if (changed) this.resizeHandler?.({ cols, rows });
    });
    paste = vi.fn();
    reset = vi.fn();
    focus = vi.fn();
    scrollToBottom = vi.fn();
    scrollToLine = vi.fn();
    getSelection = vi.fn().mockReturnValue('');
    hasSelection = vi.fn().mockReturnValue(false);
    dispose = vi.fn();
    onData = vi.fn();
    onResize = vi.fn((cb: (e: { cols: number; rows: number }) => void) => {
      this.resizeHandler = cb;
      return { dispose: vi.fn() };
    });
    onCursorMove = vi.fn(() => ({ dispose: vi.fn() }));
    onScroll = vi.fn(() => ({ dispose: vi.fn() }));
    registerLinkProvider = vi.fn(() => ({ dispose: vi.fn() }));
    parser = { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) };
    modes = { mouseTrackingMode: 'none' };
    onWriteParsed = vi.fn(() => ({ dispose: vi.fn() }));
    attachCustomKeyEventHandler = vi.fn();
    buffer = { active: { type: 'normal', baseY: 0, viewportY: 0 } };
    constructor() {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      term = this as unknown as MockTerm;
    }
  }
  return { Terminal: MockTerminal };
});

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = vi.fn(() => {
      // As the real addon: from the cell the renderer reports, which it rounds by the grid drawn.
      const cell = (term as unknown as { _core: { _renderService: { dimensions: { css: { cell: { width: number; height: number } } } } } })
        ._core._renderService.dimensions.css.cell;
      term.resize(Math.max(2, Math.floor(pane.width / cell.width)), Math.max(1, Math.floor(pane.height / cell.height)));
    });
    dispose = vi.fn();
  },
}));
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class { constructor() { throw new Error('no webgl'); } },
}));
vi.mock('@xterm/addon-canvas', () => ({
  CanvasAddon: class { dispose = vi.fn(); },
}));
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class { dispose = vi.fn(); constructor(_h?: unknown, _o?: unknown) {} },
}));

class MockSocket {
  static OPEN = 1;
  readyState = 1;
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
    sockets.push(this);
  }
}
vi.stubGlobal('WebSocket', MockSocket);

let resizeObserverCallback: (() => void) | null = null;
vi.stubGlobal('ResizeObserver', class {
  constructor(cb: () => void) { resizeObserverCallback = cb; }
  observe = vi.fn();
  disconnect = vi.fn();
});

import { Terminal } from '../src/components/Terminal.js';

const FRAME_CONTROL = 0x00;
const FRAME_DATA = 0x01;

function control(type: string, payload: Record<string, unknown> = {}): { data: ArrayBuffer } {
  const encoded = new TextEncoder().encode(JSON.stringify({ type, payload }));
  const frame = new Uint8Array(1 + encoded.length);
  frame[0] = FRAME_CONTROL;
  frame.set(encoded, 1);
  return { data: frame.buffer };
}

function data(text: string): { data: ArrayBuffer } {
  const encoded = new TextEncoder().encode(text);
  const frame = new Uint8Array(1 + encoded.length);
  frame[0] = FRAME_DATA;
  frame.set(encoded, 1);
  return { data: frame.buffer };
}

/** Size control frames this window sent, decoded. */
function sentSizes(ws: MockSocket): Array<{ type: string; payload: Record<string, unknown> }> {
  return ws.send.mock.calls
    .map((call) => new Uint8Array(call[0] as ArrayBuffer))
    .filter((bytes) => bytes[0] === FRAME_CONTROL)
    .map((bytes) => JSON.parse(new TextDecoder().decode(bytes.subarray(1))))
    .filter((msg) => msg.type === 'resize' || msg.type === 'take');
}

/** Control frames this window sent other than its heartbeat, decoded. */
function sentControls(ws: MockSocket): Array<{ type: string; payload: Record<string, unknown> }> {
  return ws.send.mock.calls
    .map((call) => new Uint8Array(call[0] as ArrayBuffer))
    .filter((bytes) => bytes[0] === FRAME_CONTROL)
    .map((bytes) => JSON.parse(new TextDecoder().decode(bytes.subarray(1))))
    .filter((msg) => msg.type !== 'ping');
}

/** The size line's words as read on screen, or null when no line shows. */
function lineText(): string | null {
  return document.querySelector('.terminal-size-line-text')?.textContent ?? null;
}

function deliver(ws: MockSocket, frame: { data: ArrayBuffer }): void {
  act(() => { ws.onmessage?.(frame); });
}

/** Open the socket and run a replay; `size` first when given (a Tower with holders). */
function connect(ws: MockSocket, size: Record<string, unknown> | null, replay = 'old screen\r\n'): void {
  act(() => { ws.onopen?.(new Event('open')); });
  if (size) deliver(ws, control('size', size));
  if (replay) deliver(ws, data(replay));
  deliver(ws, control('replay-complete', { repaint: true }));
}

beforeEach(() => {
  sockets = [];
  CELL.width = 8;
  pane.width = 700;
  pane.height = 450;
  pane.visible = true;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const shown = pane.visible && this.classList.contains('terminal-container');
    const w = shown ? pane.width : 0;
    const h = shown ? pane.height : 0;
    return { width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  const realGetComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
    if (el.classList?.contains('terminal-container')) {
      return {
        getPropertyValue: (prop: string) =>
          prop === 'width' ? `${pane.visible ? pane.width : 0}px` : prop === 'height' ? `${pane.visible ? pane.height : 0}px` : '0px',
      } as CSSStyleDeclaration;
    }
    return realGetComputedStyle(el);
  });
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Terminal and a Tower without size holders (Spec 2202: legacy)', () => {
  it('behaves as before: the grid is fitted, sent after the replay, and onResize is sent', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, null);
    expect(term.cols).toBe(87);
    expect(sentSizes(ws).map((m) => m.type)).toEqual(['resize', 'resize']); // onopen, after replay
    expect(sentSizes(ws)[1].payload).toEqual({ cols: 87, rows: 30 });
    ws.send.mockClear();
    act(() => { term.resizeHandler?.({ cols: 50, rows: 20 }); });
    expect(sentSizes(ws)).toEqual([{ type: 'resize', payload: { cols: 50, rows: 20 } }]);
    // No take frames to an old Tower.
    ws.send.mockClear();
    act(() => { term.textarea!.dispatchEvent(new Event('focus')); });
    expect(sentSizes(ws)).toEqual([]);
  });

  it('says what it is on the socket URL', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    expect(new URL(sockets[0].url).searchParams.get('kind')).toBe('dashboard');
  });
});

describe('Terminal with size holders (Spec 2202)', () => {
  it('writes the replay into a grid of the real size, then reports this pane\'s fit', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 120, rows: 40, holder: 'none' });
    const replay = term.written.find((w) => w.data.includes('old screen'));
    expect(replay).toMatchObject({ cols: 120, rows: 40 });
    const sent = sentSizes(ws);
    // onopen's fit, then the fit after the replay (deduplicated: the same fit is not re-sent).
    expect(sent).toEqual([{ type: 'resize', payload: { cols: 87, rows: 30 } }]);
  });

  it('draws a bigger size it does not hold shrunk, never re-fitted, and names who set it', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });
    expect(term.cols).toBe(177);
    expect(term.rows).toBe(60);
    expect(term.options.fontSize).toBeLessThan(13);
    expect(term.options.fontSize).toBeGreaterThanOrEqual(8);
    expect(lineText()).toBe('Sized by Chrome on macOS (177×60)');

    // The pane re-fits (ResizeObserver): the grid stays at the real size; only the fit is reported.
    ws.send.mockClear();
    pane.width = 600;
    act(() => { resizeObserverCallback?.(); vi.advanceTimersByTime(200); });
    expect(term.cols).toBe(177);
    expect(sentSizes(ws)).toEqual([{ type: 'resize', payload: { cols: 75, rows: 30 } }]);
  });

  it('draws a smaller size it does not hold at the normal font', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    connect(sockets[0], { cols: 60, rows: 20, holder: 'other', by: 'Safari on iPhone' });
    expect(term.cols).toBe(60);
    expect(term.options.fontSize).toBe(13);
    expect(lineText()).toBe('Sized by Safari on iPhone (60×20)');
  });

  it('shows no line when the real size is what this pane fits', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    connect(sockets[0], { cols: 87, rows: 30, holder: 'other', by: 'VS Code' });
    expect(screen.queryByRole('status', { name: /Sized by/ })).toBeNull();
    expect(lineText()).toBeNull();
  });

  it('never echoes a grid change back to Tower', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });
    ws.send.mockClear();
    act(() => { term.resizeHandler?.({ cols: 177, rows: 60 }); });
    deliver(ws, control('size', { cols: 150, rows: 50, holder: 'other', by: 'Chrome on macOS' }));
    expect(term.cols).toBe(150);
    expect(sentSizes(ws)).toEqual([]);
  });

  it('takes the size when the person uses this window', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });

    ws.send.mockClear();
    act(() => { document.querySelector('.terminal-container')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(sentSizes(ws)).toEqual([{ type: 'take', payload: { cols: 87, rows: 30, reason: 'focused' } }]);

    ws.send.mockClear();
    act(() => { term.textarea!.dispatchEvent(new Event('focus')); });
    expect(sentSizes(ws)).toEqual([{ type: 'take', payload: { cols: 87, rows: 30, reason: 'focused' } }]);

    ws.send.mockClear();
    act(() => { fireEvent.pointerDown(screen.getByRole('button', { name: "Use this window's size" })); });
    expect(sentSizes(ws)).toEqual([{ type: 'take', payload: { cols: 87, rows: 30, reason: 'asked' } }]);

  });

  it('a click made while the connection is still opening takes the size once the replay is in, once (Bugfix #2277)', () => {
    const click = () => act(() => { document.querySelector('.terminal-container')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    const takes = (ws: MockSocket) => sentSizes(ws).filter((m) => m.type === 'take');
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    click();
    act(() => { ws.onopen?.(new Event('open')); });
    deliver(ws, control('size', { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' }));
    deliver(ws, data('old screen\r\n'));
    // Not before the replay is written: it goes into a grid of the real size (rule 8).
    expect(takes(ws)).toEqual([]);
    deliver(ws, control('replay-complete', { repaint: true }));
    expect(takes(ws)).toEqual([{ type: 'take', payload: { cols: 87, rows: 30, reason: 'focused' } }]);

    // Only for that connection: one made again afterwards takes nothing by itself.
    act(() => { ws.onclose?.({ code: 1006 } as CloseEvent); vi.advanceTimersByTime(10_000); });
    const again = sockets.at(-1)!;
    expect(again).not.toBe(ws);
    connect(again, { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });
    expect(takes(again)).toEqual([]);
  });

  it('Refresh asks Tower for a redraw, and sends no size, whether or not this window holds it (Issue #2210)', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });
    ws.send.mockClear();
    act(() => { fireEvent.pointerDown(screen.getByRole('button', { name: 'Refresh terminal' })); });
    expect(sentControls(ws)).toEqual([{ type: 'redraw', payload: {} }]);
    expect(term.cols).toBe(177);

    deliver(ws, control('size', { cols: 87, rows: 30, holder: 'you' }));
    ws.send.mockClear();
    act(() => { fireEvent.pointerDown(screen.getByRole('button', { name: 'Refresh terminal' })); });
    expect(sentControls(ws)).toEqual([{ type: 'redraw', payload: {} }]);
  });

  it('taking the size back from another window sends one size, the one it then keeps (Issue #2210)', () => {
    // A cell 7.9725 px wide: the renderer reports it as the grid's rounded width over its columns,
    // so this pane measures 164 columns while 100 are drawn and 165 while 164 are.
    CELL.width = 7.9725;
    pane.width = 1315;
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 100, rows: 24, holder: 'other', by: 'afx attach' });
    expect(term.cols).toBe(100);
    ws.send.mockClear();
    act(() => { document.querySelector('.terminal-container')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(sentSizes(ws)).toEqual([{ type: 'take', payload: { cols: 164, rows: 30, reason: 'focused' } }]);
    deliver(ws, control('size', { cols: 164, rows: 30, holder: 'you' }));
    act(() => { resizeObserverCallback?.(); vi.advanceTimersByTime(500); });
    expect(term.cols).toBe(164);
    expect(sentSizes(ws)).toHaveLength(1);
  });

  it('the browser window coming back takes the size only when the terminal has the focus', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });
    ws.send.mockClear();
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(sentSizes(ws)).toEqual([]);
    term.textarea!.focus();
    ws.send.mockClear();
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(sentSizes(ws)).toEqual([{ type: 'take', payload: { cols: 87, rows: 30, reason: 'focused' } }]);
  });

  it('once it holds the size, it fits its pane at the normal font and drops the line', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });
    deliver(ws, control('size', { cols: 87, rows: 30, holder: 'you' }));
    expect(term.options.fontSize).toBe(13);
    expect(term.cols).toBe(87);
    expect(lineText()).toBeNull();
    // A click in a window that already holds its size sends nothing.
    ws.send.mockClear();
    act(() => { document.querySelector('.terminal-container')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(sentSizes(ws)).toEqual([]);
  });

  it('sends nothing while unseen, and reports its fit once when shown again', () => {
    pane.visible = false;
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 177, rows: 60, holder: 'none' });
    act(() => {
      resizeObserverCallback?.();
      vi.advanceTimersByTime(200);
      term.textarea!.dispatchEvent(new Event('focus'));
    });
    expect(sentSizes(ws)).toEqual([]);
    // The replay still went into a grid of the real size.
    expect(term.written.find((w) => w.data.includes('old screen'))).toMatchObject({ cols: 177, rows: 60 });

    pane.visible = true;
    // Past the mount's own settling re-fit (300 ms), which restarts the debounce.
    act(() => { resizeObserverCallback?.(); vi.advanceTimersByTime(500); });
    expect(sentSizes(ws)).toEqual([{ type: 'resize', payload: { cols: 87, rows: 30 } }]);
    act(() => { resizeObserverCallback?.(); vi.advanceTimersByTime(500); });
    expect(sentSizes(ws).length).toBe(1);
  });

  it('a hidden page sends nothing; coming back reports once', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 87, rows: 30, holder: 'you' });
    ws.send.mockClear();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { term.textarea!.dispatchEvent(new Event('focus')); });
    expect(sentSizes(ws)).toEqual([]);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    deliver(ws, control('size', { cols: 87, rows: 30, holder: 'none' }));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); vi.advanceTimersByTime(200); });
    expect(sentSizes(ws)).toEqual([{ type: 'resize', payload: { cols: 87, rows: 30 } }]);
  });

  it('covered by another view: sends no size and takes none; reports its fit once when uncovered', () => {
    const { rerender } = render(<Terminal wsPath="/ws/terminal/t" covered />);
    const ws = sockets[0];
    connect(ws, { cols: 177, rows: 60, holder: 'none' });
    act(() => {
      resizeObserverCallback?.();
      vi.advanceTimersByTime(500);
      document.querySelector('.terminal-container')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      term.textarea!.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(sentSizes(ws)).toEqual([]);
    expect(lineText()).toBeNull();
    // The replay still went into a grid of the real size.
    expect(term.written.find((w) => w.data.includes('old screen'))).toMatchObject({ cols: 177, rows: 60 });

    rerender(<Terminal wsPath="/ws/terminal/t" covered={false} />);
    act(() => { vi.advanceTimersByTime(200); });
    expect(sentSizes(ws)).toEqual([{ type: 'resize', payload: { cols: 87, rows: 30 } }]);
    act(() => { resizeObserverCallback?.(); vi.advanceTimersByTime(500); });
    expect(sentSizes(ws).length).toBe(1);
  });

  it('covered while holding the size: uses send nothing; uncovering reports the same fit once', () => {
    const { rerender } = render(<Terminal wsPath="/ws/terminal/t" />);
    const ws = sockets[0];
    connect(ws, { cols: 87, rows: 30, holder: 'you' });
    act(() => { vi.advanceTimersByTime(500); });
    rerender(<Terminal wsPath="/ws/terminal/t" covered />);
    ws.send.mockClear();
    deliver(ws, control('size', { cols: 120, rows: 40, holder: 'other', by: 'Chrome on iPhone' }));
    act(() => {
      term.textarea!.dispatchEvent(new Event('focus'));
      resizeObserverCallback?.();
      vi.advanceTimersByTime(500);
    });
    expect(sentSizes(ws)).toEqual([]);
    rerender(<Terminal wsPath="/ws/terminal/t" covered={false} />);
    act(() => { vi.advanceTimersByTime(200); });
    expect(sentSizes(ws)).toEqual([{ type: 'resize', payload: { cols: 87, rows: 30 } }]);
  });

  it('covered, with a Tower without size holders: sends nothing; uncovering sends the grid once', () => {
    const { rerender } = render(<Terminal wsPath="/ws/terminal/t" covered />);
    const ws = sockets[0];
    connect(ws, null);
    act(() => {
      term.resizeHandler?.({ cols: 50, rows: 20 });
      resizeObserverCallback?.();
      vi.advanceTimersByTime(500);
    });
    expect(sentSizes(ws)).toEqual([]);
    rerender(<Terminal wsPath="/ws/terminal/t" covered={false} />);
    act(() => { vi.advanceTimersByTime(200); });
    expect(sentSizes(ws)).toEqual([{ type: 'resize', payload: { cols: 87, rows: 30 } }]);
  });

  it('a reconnect asks again: kind and resume on the URL, and a new size before its replay', () => {
    render(<Terminal wsPath="/ws/terminal/t" />);
    const first = sockets[0];
    connect(first, { cols: 87, rows: 30, holder: 'you' });
    deliver(first, control('seq', { seq: 9 }));
    act(() => { first.readyState = 3; first.onclose?.({ code: 1006 } as CloseEvent); });
    act(() => { vi.advanceTimersByTime(2000); });
    const second = sockets[1];
    const url = new URL(second.url);
    expect(url.searchParams.get('kind')).toBe('dashboard');
    expect(url.searchParams.get('resume')).toBe('9');
    connect(second, { cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' }, '');
    expect(term.cols).toBe(177);
  });
});
