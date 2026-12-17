/**
 * Spec 2225: `Terminal`'s `autoFocus`, which the machine page's left pane passes for a machine shell it
 * has just opened, so the cursor is in it. Without the prop the terminal takes no focus, as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

const xterms = vi.hoisted(() => [] as Array<{ open: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn> }>);

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    loadAddon = vi.fn();
    open = vi.fn();
    focus = vi.fn();
    write = vi.fn();
    paste = vi.fn();
    getSelection = vi.fn().mockReturnValue('');
    dispose = vi.fn();
    onData = vi.fn();
    onResize = vi.fn(() => ({ dispose: vi.fn() }));
    onCursorMove = vi.fn(() => ({ dispose: vi.fn() }));
    onScroll = vi.fn(() => ({ dispose: vi.fn() }));
    cols = 80;
    rows = 24;
    attachCustomKeyEventHandler = vi.fn();
    registerLinkProvider = vi.fn();
    parser = { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) };
    modes = { mouseTrackingMode: 'none' };
    onWriteParsed = vi.fn(() => ({ dispose: vi.fn() }));
    constructor() {
      xterms.push(this);
    }
  }
  return { Terminal: MockTerminal };
});

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class { fit = vi.fn(); dispose = vi.fn(); },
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
vi.mock('../src/lib/api.js', () => ({
  uploadPasteImage: vi.fn(),
  servedWebKey: () => null,
}));

vi.stubGlobal('WebSocket', class {
  static OPEN = 1;
  readyState = 1;
  binaryType = 'arraybuffer';
  send = vi.fn();
  close = vi.fn();
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
});

vi.stubGlobal('ResizeObserver', class {
  observe = vi.fn();
  disconnect = vi.fn();
});

import { Terminal } from '../src/components/Terminal.js';

describe('Terminal autoFocus (Spec 2225)', () => {
  beforeEach(() => { xterms.length = 0; });
  afterEach(cleanup);

  it('puts the cursor in the terminal once it has opened', () => {
    render(<Terminal wsPath="/ws/terminal/test" autoFocus />);
    expect(xterms).toHaveLength(1);
    const term = xterms[0];
    expect(term.focus).toHaveBeenCalledTimes(1);
    expect(term.open.mock.invocationCallOrder[0]).toBeLessThan(term.focus.mock.invocationCallOrder[0]);
  });

  it('without it, the terminal takes no focus', () => {
    render(<Terminal wsPath="/ws/terminal/test" />);
    expect(xterms[0].focus).not.toHaveBeenCalled();
  });
});
