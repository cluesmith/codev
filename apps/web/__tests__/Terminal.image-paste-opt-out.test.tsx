/**
 * Spec 2041: `Terminal`'s `allowImagePaste={false}` (no page passes it since Issue #2395 gave Tower's
 * own page its upload route). Pasting an image then uploads nothing, by the keyboard shortcut or by a
 * native paste event, and text paste works as before. With the prop omitted, image paste is
 * unchanged: the existing tests in Terminal.clipboard.test.tsx cover that, unmodified.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

// Capture the custom key event handler registered on the xterm instance
let capturedKeyHandler: ((event: KeyboardEvent) => boolean) | null = null;
let mockPaste: ReturnType<typeof vi.fn>;
let mockWrite: ReturnType<typeof vi.fn>;

// Mock @xterm/xterm — use a class so `new Terminal(...)` works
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
    cols = 80;
    rows = 24;
    attachCustomKeyEventHandler = vi.fn((handler: (event: KeyboardEvent) => boolean) => {
      capturedKeyHandler = handler;
    });
    registerLinkProvider = vi.fn();
    parser = { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) };
    modes = { mouseTrackingMode: 'none' };
    onWriteParsed = vi.fn(() => ({ dispose: vi.fn() }));
    constructor() {
      mockPaste = this.paste;
      mockWrite = this.write;
    }
  }
  return { Terminal: MockTerminal };
});

// Mock addons — use classes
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

// Mock uploadPasteImage from api.ts (Issue #252)
const mockUploadPasteImage = vi.fn();
vi.mock('../src/lib/api.js', () => ({
  uploadPasteImage: (...args: unknown[]) => mockUploadPasteImage(...args),
  servedWebKey: () => null,
}));

// Mock WebSocket as a class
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

// Mock ResizeObserver
vi.stubGlobal('ResizeObserver', class {
  observe = vi.fn();
  disconnect = vi.fn();
});

// Import after mocks are set up
import { Terminal } from '../src/components/Terminal.js';

describe('Terminal with allowImagePaste={false} (Spec 2041)', () => {
  let clipboardReadText: ReturnType<typeof vi.fn>;
  let clipboardRead: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    capturedKeyHandler = null;
    clipboardReadText = vi.fn().mockResolvedValue('pasted text');
    // The clipboard holds an image: with image paste on, Cmd+V would upload it.
    clipboardRead = vi.fn().mockResolvedValue([
      { types: ['image/png'], getType: vi.fn().mockResolvedValue(new Blob(['fake-image'], { type: 'image/png' })) },
    ]);
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: clipboardReadText, writeText: vi.fn().mockResolvedValue(undefined), read: clipboardRead },
      writable: true,
      configurable: true,
    });
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    mockUploadPasteImage.mockReset();
    mockUploadPasteImage.mockResolvedValue({ path: '/var/folders/codev-paste/paste-1.png' });
  });

  afterEach(cleanup);

  it('Cmd+V pastes the clipboard text and never reads or uploads an image', async () => {
    render(<Terminal wsPath="/ws/terminal/test" allowImagePaste={false} />);
    expect(capturedKeyHandler).not.toBeNull();
    const event = { type: 'keydown', key: 'v', metaKey: true, ctrlKey: false, shiftKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;

    expect(capturedKeyHandler!(event)).toBe(false);

    await vi.waitFor(() => {
      expect(mockPaste).toHaveBeenCalledWith('pasted text');
    });
    expect(clipboardRead).not.toHaveBeenCalled();
    expect(mockUploadPasteImage).not.toHaveBeenCalled();
  });

  it('a native paste event with an image is left to xterm: no upload, no preventDefault', () => {
    render(<Terminal wsPath="/ws/terminal/test" allowImagePaste={false} />);
    const container = document.querySelector('.terminal-container');
    expect(container).not.toBeNull();
    const preventDefault = vi.fn();
    const pasteEvent = new Event('paste', { bubbles: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { items: [{ type: 'image/png', getAsFile: () => new File(['fake-image'], 'shot.png', { type: 'image/png' }) }] },
    });
    Object.defineProperty(pasteEvent, 'preventDefault', { value: preventDefault });

    container!.dispatchEvent(pasteEvent);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(mockUploadPasteImage).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalledWith(expect.stringContaining('Uploading image'));
  });

  it('with the prop omitted, the same Cmd+V uploads the image (the default is on)', async () => {
    render(<Terminal wsPath="/ws/terminal/test" />);
    const event = { type: 'keydown', key: 'v', metaKey: true, ctrlKey: false, shiftKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;

    capturedKeyHandler!(event);

    await vi.waitFor(() => {
      expect(mockPaste).toHaveBeenCalledWith('/var/folders/codev-paste/paste-1.png');
    });
    expect(clipboardReadText).not.toHaveBeenCalled();
    // To the page's own route.
    expect(mockUploadPasteImage.mock.calls[0][2]).toBeUndefined();
  });

  it("given a workspace's base, uploads to that workspace's Tower (Issue #2401)", async () => {
    render(<Terminal wsPath="/t/other/workspace/abc/ws/terminal/test" uploadBase="/t/other/workspace/abc/" />);
    const event = { type: 'keydown', key: 'v', metaKey: true, ctrlKey: false, shiftKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;

    capturedKeyHandler!(event);

    await vi.waitFor(() => {
      expect(mockPaste).toHaveBeenCalledWith('/var/folders/codev-paste/paste-1.png');
    });
    expect(mockUploadPasteImage.mock.calls[0][2]).toBe('/t/other/workspace/abc/');
  });
});
