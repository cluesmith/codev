/**
 * Issue #2119: keys typed while the terminal's socket is closed are dropped,
 * and the Terminal says so ("N keys not sent: disconnected") until the next
 * key that does get through. They are never held and sent after the
 * reconnect: a replayed `y`, arrow, Enter or Ctrl+C would land in a screen the
 * person never saw. Every input path counts: xterm's keys, the phone's IME
 * bridge, and the virtual Esc/Tab keys.
 *
 * The real-browser counterpart is playwright/dropped-keys.spec.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, screen, fireEvent } from '@testing-library/react';

const wsInstances: MockWs[] = [];
let capturedOnData: ((data: string) => void) | null = null;
let mockTextarea: HTMLTextAreaElement;

class MockWs {
  static OPEN = 1;
  readyState = 0;
  binaryType = 'arraybuffer';
  send = vi.fn();
  close = vi.fn();
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor() { wsInstances.push(this); }
  open() {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
    // Tower's attach: an empty replay, then the end-of-replay frame (#2119).
    const encoded = new TextEncoder().encode(JSON.stringify({ type: 'replay-complete', payload: {} }));
    this.onmessage?.({ data: new Uint8Array([0x00, ...encoded]).buffer });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 } as CloseEvent);
  }
}
vi.stubGlobal('WebSocket', MockWs);

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    textarea = mockTextarea;
    loadAddon = vi.fn();
    open = vi.fn((parent: HTMLElement) => { parent.appendChild(mockTextarea); });
    write = vi.fn((_data: string, cb?: () => void) => { cb?.(); });
    paste = vi.fn();
    getSelection = vi.fn().mockReturnValue('');
    dispose = vi.fn();
    onData = vi.fn((cb: (data: string) => void) => { capturedOnData = cb; });
    input = vi.fn((data: string) => { capturedOnData?.(data); });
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

/** Every data frame sent, on any socket, in order. */
function sentData(): string[] {
  return wsInstances.flatMap((ws) => ws.send.mock.calls
    .map((call) => new Uint8Array(call[0]))
    .filter((bytes) => bytes[0] === 0x01)
    .map((bytes) => new TextDecoder().decode(bytes.subarray(1))));
}

const notice = () => document.querySelector('.terminal-dropped-keys')?.textContent ?? null;

const type = (data: string) => act(() => { capturedOnData?.(data); });

/** Connect, then lose the connection: the socket is closed and a reconnect is pending. */
function connectThenDrop() {
  act(() => { wsInstances[0].open(); });
  act(() => { wsInstances[0].drop(); });
}

/** The pending reconnect runs and succeeds. */
function reconnect(): MockWs {
  act(() => { vi.advanceTimersByTime(1000); });
  const ws = wsInstances[wsInstances.length - 1];
  act(() => { ws.open(); });
  return ws;
}

const originalMatchMedia = window.matchMedia;
function emulatePhone() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query === '(pointer: coarse)' || query.includes('max-width'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe('Terminal says when keys were dropped (Issue #2119)', () => {
  beforeEach(() => {
    wsInstances.length = 0;
    capturedOnData = null;
    mockTextarea = document.createElement('textarea');
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: originalMatchMedia });
  });

  it('counts keys typed while disconnected, never sends them, and clears on the next delivered key', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    connectThenDrop();
    expect(notice()).toBeFalsy();

    for (const key of ['y', '\x1b[A', '\r']) type(key);
    expect(notice()).toBe('3 keys not sent: disconnected');

    reconnect();
    // Still shown after the reconnect: those keys were not sent, and nothing resent them.
    expect(notice()).toBe('3 keys not sent: disconnected');
    expect(sentData()).toEqual([]);

    type('k');
    expect(notice()).toBeFalsy();
    expect(sentData()).toEqual(['k']);
  });

  it('says "1 key" for one key', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    connectThenDrop();
    type('a');
    expect(notice()).toBe('1 key not sent: disconnected');
  });

  it('does not count a terminal reply as a typed key, nor clear the notice with one', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    connectThenDrop();
    type('\x1b[?1;2c'); // xterm answering a DA query
    expect(notice()).toBeFalsy();

    type('a');
    reconnect();
    type('\x1b[12;40R'); // a cursor position report, delivered
    expect(notice()).toBe('1 key not sent: disconnected');
  });

  it('counts the phone\'s virtual keys and keyboard edits, and clears on a delivered virtual key', () => {
    emulatePhone();
    render(<Terminal wsPath="/ws/terminal/t1" />);
    vi.spyOn(console, 'warn').mockImplementation(() => {}); // the bridge notes an undelivered edit
    connectThenDrop();

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Esc' }));
    act(() => {
      mockTextarea.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText' }));
      mockTextarea.value = 'y';
      mockTextarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    });
    expect(notice()).toBe('2 keys not sent: disconnected');

    reconnect();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Tab' }));
    expect(notice()).toBeFalsy();
    expect(sentData()).toEqual(['\t']);
  });
});
