/**
 * Issue #2149: the web terminal registers an OSC 52 handler that puts a program's clipboard
 * write on the browser's clipboard and shows a short note. The handler's rules themselves are in
 * osc52.test.ts. Issue #2203: while the program tracks the mouse the toolbar shows no
 * "<key>-drag to select" hint; only a refused copy names the key.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

let oscHandlers: Map<number, (data: string) => boolean>;
let writeParsed: (() => void) | null;
let modes: { mouseTrackingMode: string };

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    loadAddon = vi.fn();
    open = vi.fn();
    write = vi.fn();
    paste = vi.fn();
    getSelection = vi.fn().mockReturnValue('');
    dispose = vi.fn();
    onData = vi.fn();
    onResize = vi.fn(() => ({ dispose: vi.fn() }));
    onCursorMove = vi.fn(() => ({ dispose: vi.fn() }));
    onScroll = vi.fn(() => ({ dispose: vi.fn() }));
    attachCustomKeyEventHandler = vi.fn();
    registerLinkProvider = vi.fn(() => ({ dispose: vi.fn() }));
    parser = {
      registerOscHandler: vi.fn((ident: number, handler: (data: string) => boolean) => {
        oscHandlers.set(ident, handler);
        return { dispose: vi.fn() };
      }),
    };
    onWriteParsed = vi.fn((listener: () => void) => {
      writeParsed = listener;
      return { dispose: vi.fn() };
    });
    cols = 80;
    rows = 24;
    get modes() { return modes; }
  }
  return { Terminal: MockTerminal };
});
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit = vi.fn(); dispose = vi.fn(); } }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { constructor() { throw new Error('no webgl'); } } }));
vi.mock('@xterm/addon-canvas', () => ({ CanvasAddon: class { dispose = vi.fn(); } }));
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class { dispose = vi.fn(); constructor(_h?: unknown, _o?: unknown) {} },
}));
vi.stubGlobal('WebSocket', class {
  static OPEN = 1;
  readyState = 0;
  binaryType = 'arraybuffer';
  send = vi.fn();
  close = vi.fn();
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
});
vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn(); });

import { Terminal } from '../src/components/Terminal.js';

const b64 = (text: string) => btoa(text);

describe('the web terminal honours OSC 52 clipboard writes (Issue #2149)', () => {
  let writeText: ReturnType<typeof vi.fn>;
  let write: ReturnType<typeof vi.fn>;
  let container: HTMLElement;

  beforeEach(() => {
    oscHandlers = new Map();
    writeParsed = null;
    modes = { mouseTrackingMode: 'none' };
    writeText = vi.fn().mockResolvedValue(undefined);
    write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, write }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    ({ container } = render(<Terminal wsPath="/ws/terminal/t1" />));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  /** Give the pane focus, as a mouse-down in it does. */
  function focusPane() {
    const target = document.createElement('textarea');
    container.querySelector('.terminal-container')!.appendChild(target);
    target.focus();
  }

  it('registers a handler for OSC 52 that copies a write from the focused pane and says Copied', async () => {
    expect(oscHandlers.has(52)).toBe(true);
    focusPane();
    await act(async () => { expect(oscHandlers.get(52)!(`c;${b64('from the program')}`)).toBe(true); });
    expect(writeText).toHaveBeenCalledWith('from the program');
    // Plain text only: never the clipboard's rich write.
    expect(write).not.toHaveBeenCalled();
    expect(container.querySelector('.terminal-clipboard-note')?.textContent).toBe('Copied');
  });

  it('drops a write from a terminal in a background tab, and does not keep it for when the tab is shown', async () => {
    focusPane();
    // The dashboard keeps a background tab's terminal mounted under display: none.
    container.style.display = 'none';
    await act(async () => { expect(oscHandlers.get(52)!(`c;${b64('from the background')}`)).toBe(true); });
    expect(writeText).not.toHaveBeenCalled();
    expect(container.querySelector('.terminal-clipboard-note')).toBeNull();
    container.style.display = '';
    await act(async () => { await Promise.resolve(); });
    expect(writeText).not.toHaveBeenCalled();
    // Once shown, its next write is copied: the earlier one was dropped, not queued.
    await act(async () => { oscHandlers.get(52)!(`c;${b64('once shown')}`); });
    expect(writeText.mock.calls).toEqual([['once shown']]);
  });

  it('drops a write from a pane without focus', async () => {
    await act(async () => { oscHandlers.get(52)!(`c;${b64('x')}`); });
    expect(writeText).not.toHaveBeenCalled();
  });

  it('a write the browser refuses shows how to select with the browser instead', async () => {
    writeText.mockRejectedValue(new DOMException('Document is not focused.', 'NotAllowedError'));
    focusPane();
    await act(async () => { oscHandlers.get(52)!(`c;${b64('x')}`); });
    expect(container.querySelector('.terminal-clipboard-note')?.textContent).toMatch(/^Could not copy: hold (Shift|Option) and drag to select with the browser instead$/);
  });

  it('a read request is consumed and never answered', async () => {
    focusPane();
    await act(async () => { expect(oscHandlers.get(52)!('c;?')).toBe(true); });
    expect(writeText).not.toHaveBeenCalled();
    expect(container.querySelector('.terminal-clipboard-note')).toBeNull();
  });

  it('while the program tracks the mouse, the toolbar shows no select hint (Issue #2203)', () => {
    act(() => { modes.mouseTrackingMode = 'drag'; writeParsed?.(); });
    expect(container.querySelector('.terminal-select-hint')).toBeNull();
    // No hint under any class name: without toolbarExtra the toolbar holds only its icon buttons.
    expect(container.querySelector('.terminal-controls')?.textContent).toBe('');
  });
});
