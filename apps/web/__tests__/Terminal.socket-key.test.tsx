/**
 * Issue #2403: a terminal's socket offers only the key Tower served the page with
 * (`window.__CODEV_TOWER_KEY__`), never one from storage. On Codev Cloud's origin a stored key may be
 * another of the person's Towers', and Tower admits such a page's socket by the tunnel's stamp and the
 * page's Origin, so one Tower's key is never sent to another.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { WS_KEY_PROTOCOL_PREFIX, WS_MARKER_PROTOCOL } from '@cluesmith/codev-types';

const opened: Array<{ url: string; protocols: string[] | undefined }> = [];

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
  constructor(url: string, protocols?: string[]) {
    opened.push({ url, protocols });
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

const SERVED = 'a'.repeat(64);
const STORED = 'b'.repeat(64);

describe("a terminal's socket offers only the served key (Issue #2403)", () => {
  beforeEach(() => {
    opened.length = 0;
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
    window.localStorage.clear();
  });

  it("offers the key Tower served the page with, over a different one in storage", () => {
    (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = SERVED;
    window.localStorage.setItem('codev-tower-key', STORED);
    render(<Terminal wsPath="/ws/terminal/t1" />);
    expect(opened).toHaveLength(1);
    expect(opened[0].protocols).toEqual([WS_MARKER_PROTOCOL, `${WS_KEY_PROTOCOL_PREFIX}${SERVED}`]);
  });

  it('offers no key on a page Tower did not serve with one, though one is in storage', () => {
    window.localStorage.setItem('codev-tower-key', STORED);
    render(<Terminal wsPath="/ws/terminal/t1" />);
    expect(opened).toHaveLength(1);
    expect(opened[0].protocols).toBeUndefined();
    expect(JSON.stringify(opened)).not.toContain(STORED);
  });
});
