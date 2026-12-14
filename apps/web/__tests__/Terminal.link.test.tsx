/**
 * Spec 2141, plan phase 4: a terminal lends its connection to the conversation view's box through a
 * `TerminalLink`. The link sends control frames on it, hears the frames that answer the box and the
 * connection's state, and asks for a fresh connection; giving or taking a link neither remounts nor
 * reconnects the terminal. Also Refresh on a socket still opening, which now lets that socket go.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { TerminalLink, type LinkEvent } from '../src/components/terminalLink.js';

const sockets: MockWs[] = [];

class MockWs {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = MockWs.CONNECTING;
  binaryType = 'arraybuffer';
  readonly sent: Array<{ prefix: number; text: string }> = [];
  close = vi.fn(() => {
    this.readyState = MockWs.CLOSED;
  });
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send(buffer: ArrayBuffer): void {
    const bytes = new Uint8Array(buffer);
    this.sent.push({ prefix: bytes[0]!, text: new TextDecoder().decode(bytes.subarray(1)) });
  }
  open(): void {
    this.readyState = MockWs.OPEN;
    this.onopen?.(new Event('open'));
  }
  drop(code = 1006): void {
    this.readyState = MockWs.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }
  control(type: string, payload: Record<string, unknown>): void {
    const encoded = new TextEncoder().encode(JSON.stringify({ type, payload }));
    const frame = new Uint8Array(1 + encoded.length);
    frame[0] = 0x00;
    frame.set(encoded, 1);
    this.onmessage?.({ data: frame.buffer });
  }
  /** The control frames sent, by type and payload. */
  controls(): Array<{ type: string; payload: unknown }> {
    return this.sent.filter(frame => frame.prefix === 0x00).map(frame => JSON.parse(frame.text) as { type: string; payload: unknown });
  }
}

vi.stubGlobal('WebSocket', MockWs);

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    loadAddon = vi.fn();
    open = vi.fn();
    write = vi.fn();
    paste = vi.fn();
    reset = vi.fn();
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
    resize = vi.fn();
    cols = 80;
    rows = 24;
    buffer = { active: { type: 'normal' } };
    element = null;
  }
  return { Terminal: MockTerminal };
});
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class { fit = vi.fn(); dispose = vi.fn(); proposeDimensions = vi.fn(() => undefined); },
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
vi.stubGlobal('ResizeObserver', class {
  observe = vi.fn();
  disconnect = vi.fn();
});
vi.mock('../src/hooks/useMediaQuery.js', () => ({
  useMediaQuery: () => false,
}));

const { Terminal } = await import('../src/components/Terminal.js');

/** What a link has heard. */
function hear(link: TerminalLink): LinkEvent[] {
  const heard: LinkEvent[] = [];
  link.listen(event => heard.push(event));
  return heard;
}

function connections(heard: LinkEvent[]): string[] {
  return heard.flatMap(event => (event.kind === 'connection' ? [event.connection] : []));
}

function frames(heard: LinkEvent[]): string[] {
  return heard.flatMap(event => (event.kind === 'frame' ? [event.frame.type] : []));
}

beforeEach(() => {
  sockets.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a terminal lends its connection to its link', () => {
  it('connecting, then open; a control frame goes on the open connection, and nothing on one that is not', () => {
    const link = new TerminalLink();
    const heard = hear(link);
    render(<Terminal wsPath="/ws/terminal/t1" link={link} covered />);
    expect(link.connection).toBe('connecting');
    expect(link.send({ type: 'line-hello', payload: {} })).toBe(false);
    act(() => sockets[0]!.open());
    expect(link.connection).toBe('open');
    expect(connections(heard)).toEqual(['connecting', 'open']);
    expect(link.send({ type: 'line', payload: { id: 1, text: 'hi' } })).toBe(true);
    expect(sockets[0]!.controls()).toEqual([{ type: 'line', payload: { id: 1, text: 'hi' } }]);
  });

  it('hands the link the frames that answer the box, and no other', () => {
    const link = new TerminalLink();
    const heard = hear(link);
    render(<Terminal wsPath="/ws/terminal/t1" link={link} covered />);
    act(() => sockets[0]!.open());
    act(() => {
      sockets[0]!.control('seq', { seq: 3 });
      sockets[0]!.control('input-ready', {});
      sockets[0]!.control('pong', {});
      sockets[0]!.control('line-result', { id: 1, status: 'written' });
      sockets[0]!.control('key-result', { id: 1, status: 'written' });
      sockets[0]!.control('size', { cols: 80, rows: 24, holder: 'none' });
      sockets[0]!.control('replay-complete', {});
    });
    expect(frames(heard)).toEqual(['input-ready', 'pong', 'line-result', 'key-result']);
  });

  it('a drop is waiting; given up, it is down', () => {
    const link = new TerminalLink();
    render(<Terminal wsPath="/ws/terminal/t1" link={link} covered />);
    act(() => sockets[0]!.open());
    act(() => sockets[0]!.drop());
    expect(link.connection).toBe('waiting');
    for (let attempt = 0; attempt < 10 && link.connection !== 'down'; attempt += 1) {
      act(() => { vi.advanceTimersByTime(35_000); });
      expect(link.connection).toBe('connecting');
      act(() => sockets.at(-1)!.drop());
    }
    expect(link.connection).toBe('down');
  });

  it('a session-unknown close is waiting for its successor, and down after the grace window', () => {
    const link = new TerminalLink();
    render(<Terminal wsPath="/ws/terminal/t1" link={link} covered />);
    act(() => sockets[0]!.open());
    act(() => sockets[0]!.drop(4404));
    expect(link.connection).toBe('waiting');
    act(() => { vi.advanceTimersByTime(4_000); });
    expect(link.connection).toBe('down');
  });
});

describe('the link asks for a fresh connection', () => {
  it('nothing while one is open or opening', () => {
    const link = new TerminalLink();
    render(<Terminal wsPath="/ws/terminal/t1" link={link} covered />);
    link.reconnect();
    expect(sockets).toHaveLength(1);
    act(() => sockets[0]!.open());
    link.reconnect();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.close).not.toHaveBeenCalled();
  });

  it('now, from a fresh budget, on one waiting to retry; with nothing of size sent', () => {
    const link = new TerminalLink();
    render(<Terminal wsPath="/ws/terminal/t1" link={link} covered />);
    act(() => sockets[0]!.open());
    act(() => sockets[0]!.control('seq', { seq: 7 }));
    act(() => sockets[0]!.drop());
    act(() => link.reconnect());
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.url).toContain('resume=7');
    // The retry the drop scheduled does not open another.
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(sockets).toHaveLength(2);
    act(() => sockets[1]!.open());
    expect(link.connection).toBe('open');
    expect(sockets[1]!.controls()).toEqual([]);
  });

  it('on one given up', () => {
    const link = new TerminalLink();
    render(<Terminal wsPath="/ws/terminal/t1" link={link} covered />);
    act(() => sockets[0]!.open());
    act(() => sockets[0]!.drop());
    for (let attempt = 0; attempt < 10 && link.connection !== 'down'; attempt += 1) {
      act(() => { vi.advanceTimersByTime(35_000); });
      act(() => sockets.at(-1)!.drop());
    }
    const before = sockets.length;
    act(() => link.reconnect());
    expect(sockets).toHaveLength(before + 1);
    expect(link.connection).toBe('connecting');
  });

  it('an open one that answers nothing is let go, its close starts no retry, and a new one opens', () => {
    const link = new TerminalLink();
    const heard = hear(link);
    render(<Terminal wsPath="/ws/terminal/t1" link={link} covered />);
    act(() => sockets[0]!.open());
    act(() => link.reconnect({ stale: true }));
    expect(sockets[0]!.close).toHaveBeenCalledTimes(1);
    expect(sockets[0]!.onclose).toBeNull();
    expect(sockets[0]!.onmessage).toBeNull();
    expect(sockets).toHaveLength(2);
    expect(connections(heard)).toEqual(['connecting', 'open', 'connecting']);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(sockets).toHaveLength(2);
  });
});

describe('a link given or taken away', () => {
  it('given to a mounted terminal, neither remounts nor reconnects it, and hears it is open', () => {
    const { rerender } = render(<Terminal wsPath="/ws/terminal/t1" covered />);
    act(() => sockets[0]!.open());
    const link = new TerminalLink();
    const heard = hear(link);
    rerender(<Terminal wsPath="/ws/terminal/t1" covered link={link} />);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.close).not.toHaveBeenCalled();
    expect(connections(heard)).toEqual(['open']);
    expect(link.send({ type: 'ping', payload: {} })).toBe(true);
    expect(sockets[0]!.controls()).toEqual([{ type: 'ping', payload: {} }]);
  });

  it('taken away, the link is down and hears nothing more; the terminal stays connected', () => {
    const link = new TerminalLink();
    const heard = hear(link);
    const { rerender } = render(<Terminal wsPath="/ws/terminal/t1" covered link={link} />);
    act(() => sockets[0]!.open());
    rerender(<Terminal wsPath="/ws/terminal/t1" covered />);
    expect(link.connection).toBe('down');
    expect(link.send({ type: 'ping', payload: {} })).toBe(false);
    act(() => sockets[0]!.control('pong', {}));
    expect(frames(heard)).toEqual([]);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.close).not.toHaveBeenCalled();
  });

  it('a terminal with no link sends nothing of the box\'s', () => {
    render(<Terminal wsPath="/ws/terminal/t1" covered />);
    act(() => sockets[0]!.open());
    act(() => sockets[0]!.control('pong', {}));
    expect(sockets[0]!.controls()).toEqual([]);
  });

  it('a new terminal behind the same link is lent afresh; unmounted, the link is down', () => {
    const link = new TerminalLink();
    const heard = hear(link);
    const { rerender, unmount } = render(<Terminal wsPath="/ws/terminal/t1" covered link={link} />);
    act(() => sockets[0]!.open());
    rerender(<Terminal wsPath="/ws/terminal/t2" covered link={link} />);
    expect(connections(heard)).toEqual(['connecting', 'open', 'down', 'connecting']);
    act(() => sockets[1]!.open());
    expect(link.connection).toBe('open');
    unmount();
    expect(link.connection).toBe('down');
  });
});

describe('Refresh on a socket still opening', () => {
  it('lets that socket go and opens one: one socket at a time', () => {
    const { container } = render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => sockets[0]!.open());
    act(() => sockets[0]!.drop());
    act(() => { vi.advanceTimersByTime(35_000); });
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.readyState).toBe(MockWs.CONNECTING);
    const refresh = container.querySelector('[aria-label="Refresh terminal"]')!;
    act(() => { refresh.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(sockets).toHaveLength(3);
    expect(sockets[1]!.close).toHaveBeenCalledTimes(1);
    expect(sockets[1]!.onopen).toBeNull();
    expect(sockets[1]!.onmessage).toBeNull();
  });
});
