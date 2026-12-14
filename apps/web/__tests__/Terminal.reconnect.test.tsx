/**
 * Tests for WebSocket auto-reconnection with session resumption (Bugfix #442, #451).
 *
 * Covers: exponential backoff, seq tracking, status dot indicator,
 * and max attempt limit (6 attempts with exponential backoff — unified with the
 * VSCode terminal via the shared BackoffController, #961; was 50), plus the
 * recovery affordance that re-connects from the given-up state.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

// ============================================================================
// Mocks
// ============================================================================

// Capture WebSocket instances for test control
const wsInstances: MockWs[] = [];

class MockWs {
  static OPEN = 1;
  readyState = 0; // CONNECTING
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
  /** Simulate successful connection. */
  simulateOpen() {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  /** Simulate connection close. Defaults to 1006 (transient); pass 4404 for
   *  the session-unknown permanent close (#971/#991). */
  simulateClose(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code } as CloseEvent);
  }
  /** Send a seq control frame to the client. */
  sendSeqFrame(seq: number) {
    const msg = JSON.stringify({ type: 'seq', payload: { seq } });
    const encoded = new TextEncoder().encode(msg);
    const frame = new Uint8Array(1 + encoded.length);
    frame[0] = 0x00; // FRAME_CONTROL
    frame.set(encoded, 1);
    this.onmessage?.({ data: frame.buffer });
  }
}

vi.stubGlobal('WebSocket', MockWs);

// Capture xterm instances so tests can assert on what was written to the pane.
const termInstances: { write: ReturnType<typeof vi.fn> }[] = [];

vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    loadAddon = vi.fn();
    open = vi.fn();
    write = vi.fn();
    constructor() { termInstances.push(this); }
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
    element = null;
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
  WebLinksAddon: class { dispose = vi.fn(); constructor(_h?: unknown, _o?: unknown) {} },
}));
vi.stubGlobal('ResizeObserver', class {
  observe = vi.fn();
  disconnect = vi.fn();
});
vi.mock('../src/hooks/useMediaQuery.js', () => ({
  useMediaQuery: () => false,
}));

// Import after mocks
import { Terminal } from '../src/components/Terminal.js';

// ============================================================================
// Tests
// ============================================================================

describe('Terminal WebSocket auto-reconnect (Bugfix #442)', () => {
  beforeEach(() => {
    wsInstances.length = 0;
    termInstances.length = 0;
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('creates initial WebSocket without ?resume param', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    expect(wsInstances).toHaveLength(1);
    expect(wsInstances[0].url).not.toContain('resume=');
  });

  it('attempts reconnection with backoff after connection loss', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    const ws1 = wsInstances[0];
    act(() => { ws1.simulateOpen(); });
    act(() => { ws1.simulateClose(); });

    // No immediate reconnect
    expect(wsInstances).toHaveLength(1);

    // After 1s (first backoff), a new WebSocket is created
    act(() => { vi.advanceTimersByTime(1000); });
    expect(wsInstances).toHaveLength(2);
  });

  it('uses exponential backoff: 1s, 2s, 4s', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { wsInstances[0].simulateClose(); });

    // 1st attempt at 1s
    act(() => { vi.advanceTimersByTime(1000); });
    expect(wsInstances).toHaveLength(2);
    act(() => { wsInstances[1].simulateClose(); });

    // 2nd attempt at 2s
    act(() => { vi.advanceTimersByTime(1999); });
    expect(wsInstances).toHaveLength(2);
    act(() => { vi.advanceTimersByTime(1); });
    expect(wsInstances).toHaveLength(3);
    act(() => { wsInstances[2].simulateClose(); });

    // 3rd attempt at 4s
    act(() => { vi.advanceTimersByTime(3999); });
    expect(wsInstances).toHaveLength(3);
    act(() => { vi.advanceTimersByTime(1); });
    expect(wsInstances).toHaveLength(4);
  });

  it('passes ?resume=seq on reconnection when server sent seq', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    const ws1 = wsInstances[0];
    act(() => { ws1.simulateOpen(); });

    // Server sends seq update
    act(() => { ws1.sendSeqFrame(42); });

    // Disconnect and reconnect
    act(() => { ws1.simulateClose(); });
    act(() => { vi.advanceTimersByTime(1000); });

    expect(wsInstances).toHaveLength(2);
    const url = new URL(wsInstances[1].url);
    expect(url.searchParams.get('resume')).toBe('42');
    // Spec 2202: the window still says what it is on a reconnect.
    expect(url.searchParams.get('kind')).toBe('dashboard');
  });

  it('shows reconnecting status dot during reconnection', () => {
    const { container } = render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });

    // Bugfix #524: Status icon always visible — green when connected
    const connectedDot = container.querySelector('.terminal-status-icon');
    expect(connectedDot).not.toBeNull();
    expect(connectedDot!.classList.contains('terminal-status-connected')).toBe(true);

    // Disconnect triggers reconnecting dot (yellow)
    act(() => { wsInstances[0].simulateClose(); });
    const dot = container.querySelector('.terminal-status-icon');
    expect(dot).not.toBeNull();
    expect(dot!.classList.contains('terminal-status-reconnecting')).toBe(true);
  });

  it('restores connected status on successful reconnection', () => {
    const { container } = render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { wsInstances[0].simulateClose(); });

    // Dot shows reconnecting
    const reconnDot = container.querySelector('.terminal-status-icon');
    expect(reconnDot).not.toBeNull();
    expect(reconnDot!.classList.contains('terminal-status-reconnecting')).toBe(true);

    // Reconnect
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { wsInstances[1].simulateOpen(); });

    // Dot returns to connected (green)
    const dot = container.querySelector('.terminal-status-icon');
    expect(dot).not.toBeNull();
    expect(dot!.classList.contains('terminal-status-connected')).toBe(true);
  });

  it('gives up after max attempts and shows session ended', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });

    act(() => { vi.advanceTimersByTime(5000); });
    act(() => { wsInstances[0].simulateClose(); });

    // Exhaust all 6 reconnection attempts (#961: unified down from 50)
    for (let i = 0; i < 10; i++) {
      act(() => { vi.advanceTimersByTime(35_000); });
      const lastWs = wsInstances[wsInstances.length - 1];
      if (lastWs.readyState !== 3) {
        act(() => { lastWs.simulateClose(); });
      }
    }

    // After exhausting attempts, no more WebSocket instances should be created
    const countBefore = wsInstances.length;
    act(() => { vi.advanceTimersByTime(120_000); });
    expect(wsInstances).toHaveLength(countBefore);

    // initial connection + 6 reconnection attempts, then give-up
    expect(wsInstances.length).toBe(1 + 6);
  });

  it('keeps retrying after rapid connection failures below the give-up threshold (Bugfix #451)', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });

    act(() => { vi.advanceTimersByTime(5000); });
    act(() => { wsInstances[0].simulateClose(); });

    // Simulate 3 rapid failures (below the 6-attempt give-up threshold) — the
    // controller must keep retrying, not give up early on a rapid burst.
    for (let i = 0; i < 3; i++) {
      const delay = Math.min(1000 * Math.pow(2, i), 30_000);
      act(() => { vi.advanceTimersByTime(delay); });
      act(() => { wsInstances[wsInstances.length - 1].simulateClose(); });
    }

    // Should still be retrying — next backoff timer creates another attempt
    const countBefore = wsInstances.length;
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(wsInstances.length).toBeGreaterThan(countBefore);
  });

  it('reconnects from the given-up state when the refresh affordance is used (#961)', () => {
    const { container } = render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => { wsInstances[0].simulateClose(); });

    // Exhaust the 6 attempts → give up (status 'disconnected')
    for (let i = 0; i < 10; i++) {
      act(() => { vi.advanceTimersByTime(35_000); });
      const lastWs = wsInstances[wsInstances.length - 1];
      if (lastWs.readyState !== 3) {
        act(() => { lastWs.simulateClose(); });
      }
    }
    const dot = container.querySelector('.terminal-status-icon');
    expect(dot!.classList.contains('terminal-status-disconnected')).toBe(true);

    // Click the refresh button — with the socket gone, this is a true reconnect
    // from a fresh backoff budget, not just a SIGWINCH refresh.
    const countBefore = wsInstances.length;
    const refreshBtn = container.querySelector('[aria-label="Refresh terminal"]')!;
    act(() => { refreshBtn.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(wsInstances.length).toBe(countBefore + 1);
  });

  it('shows disconnected status dot after max attempts', () => {
    const { container } = render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => { wsInstances[0].simulateClose(); });

    // Exhaust all attempts
    for (let i = 0; i < 55; i++) {
      act(() => { vi.advanceTimersByTime(35_000); });
      const lastWs = wsInstances[wsInstances.length - 1];
      if (lastWs.readyState !== 3) {
        act(() => { lastWs.simulateClose(); });
      }
    }

    const dot = container.querySelector('.terminal-status-icon');
    expect(dot).not.toBeNull();
    expect(dot!.classList.contains('terminal-status-disconnected')).toBe(true);
  });

  it('resets attempt counter on successful reconnect', () => {
    render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });

    // Advance time so close isn't rapid
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => { wsInstances[0].simulateClose(); });

    // A few failed attempts
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { vi.advanceTimersByTime(5000); }); // advance past creation
    act(() => { wsInstances[1].simulateClose(); });
    act(() => { vi.advanceTimersByTime(2000); });
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => { wsInstances[2].simulateClose(); });

    // Successful reconnect
    act(() => { vi.advanceTimersByTime(4000); });
    act(() => { wsInstances[3].simulateOpen(); });

    // Advance time and disconnect again — should start back at 1s delay
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => { wsInstances[3].simulateClose(); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(wsInstances.length).toBe(5); // New attempt at 1s, not 8s
  });

  it('does not reconnect after component unmounts', () => {
    const { unmount } = render(<Terminal wsPath="/ws/terminal/t1" />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { wsInstances[0].simulateClose(); });

    unmount();

    act(() => { vi.advanceTimersByTime(30_000); });
    // Only the initial connection, no reconnect attempts
    expect(wsInstances).toHaveLength(1);
  });
});

// ============================================================================
// Permanent-close self-heal onto a successor session (#991)
// ============================================================================

const SESSION_GONE = /no longer exists/;
const wroteSessionGone = () =>
  termInstances.some(t => t.write.mock.calls.some(([s]) => SESSION_GONE.test(String(s))));

describe('Terminal permanent-close self-heal (#991)', () => {
  beforeEach(() => {
    wsInstances.length = 0;
    termInstances.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('invokes onPermanentClose on a 4404 (session-unknown) close', () => {
    const onPermanentClose = vi.fn();
    render(<Terminal wsPath="/ws/terminal/t1" onPermanentClose={onPermanentClose} />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { wsInstances[0].simulateClose(4404); });
    expect(onPermanentClose).toHaveBeenCalledTimes(1);
  });

  it('does NOT invoke onPermanentClose on a transient 1006 close', () => {
    const onPermanentClose = vi.fn();
    render(<Terminal wsPath="/ws/terminal/t1" onPermanentClose={onPermanentClose} />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { wsInstances[0].simulateClose(1006); });
    expect(onPermanentClose).not.toHaveBeenCalled();
  });

  it('does not blind-retry the dead id, sits in reconnecting, and defers the give-up message', () => {
    const { container } = render(<Terminal wsPath="/ws/terminal/t1" onPermanentClose={vi.fn()} />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { wsInstances[0].simulateClose(4404); });

    // No new socket to the dead id.
    expect(wsInstances).toHaveLength(1);
    // Status reflects an in-progress recovery, not give-up.
    const dot = container.querySelector('.terminal-status-icon');
    expect(dot!.classList.contains('terminal-status-reconnecting')).toBe(true);
    // The scary message is deferred during the grace window (a heal may remount).
    expect(wroteSessionGone()).toBe(false);

    // Advance partway — still deferred, still no retry.
    act(() => { vi.advanceTimersByTime(3999); });
    expect(wroteSessionGone()).toBe(false);
    expect(wsInstances).toHaveLength(1);
  });

  it('falls back to the give-up message + disconnected after the grace window', () => {
    const { container } = render(<Terminal wsPath="/ws/terminal/t1" onPermanentClose={vi.fn()} />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { wsInstances[0].simulateClose(4404); });

    act(() => { vi.advanceTimersByTime(4000); });

    expect(wroteSessionGone()).toBe(true);
    const dot = container.querySelector('.terminal-status-icon');
    expect(dot!.classList.contains('terminal-status-disconnected')).toBe(true);
    // Still no blind retry of the dead id.
    expect(wsInstances).toHaveLength(1);
  });

  it('remount-before-timeout (successor arrived) never writes the give-up message', () => {
    // Simulate the heal: the parent swaps wsPath, unmounting this instance
    // before the grace timer fires. The deferred message must not appear.
    const { rerender } = render(<Terminal wsPath="/ws/terminal/old" onPermanentClose={vi.fn()} />);
    act(() => { wsInstances[0].simulateOpen(); });
    act(() => { wsInstances[0].simulateClose(4404); });

    // Successor id resolved → new wsPath → effect remounts.
    act(() => { rerender(<Terminal wsPath="/ws/terminal/new" onPermanentClose={vi.fn()} />); });

    // Past the old grace window: the torn-down instance's timer was cleared.
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(wroteSessionGone()).toBe(false);
    // A fresh socket was opened for the successor wsPath.
    expect(wsInstances.some(w => w.url.includes('/new'))).toBe(true);
  });
});
