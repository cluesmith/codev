/**
 * Unit tests for tower-websocket.ts (Spec 0105 Phase 5)
 *
 * Tests: handleTerminalWebSocket frame bridging (data, control, resize, ping/pong,
 * resume, replay, close/error cleanup) and setupUpgradeHandler routing
 * (direct /ws/terminal/:id, workspace-scoped /workspace/:path/ws/terminal/:id,
 * invalid paths, bad base64, missing sessions).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { handleTerminalWebSocket, setupUpgradeHandler } from '../servers/tower-websocket.js';
import { WS_CLOSE_SESSION_UNKNOWN, WS_CLOSE_UNAUTHORIZED } from '../lib/reconnect-backoff.js';
import { decideWebSocketAuthorization } from '../utils/server-utils.js';
import { logTerminal } from '../servers/tower-terminals.js';
import { SizeHolder } from '../../terminal/size-holder.js';

// ============================================================================
// Mocks
// ============================================================================

const { mockGetSession } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
}));

vi.mock('../servers/tower-terminals.js', () => ({
  getTerminalManager: () => ({
    getSession: mockGetSession,
  }),
  // #997: barrier reports settled so the upgrade handler stays on its synchronous
  // fast-path (matches the normal post-startup case these tests exercise).
  isStartupReconcileSettled: () => true,
  whenStartupReconcileSettled: () => Promise.resolve(),
  // PIR #1354: replay-snapshot fallback logging sink.
  logTerminal: vi.fn(),
}));

vi.mock('../servers/tower-utils.js', () => ({
  normalizeWorkspacePath: (p: string) => p,
}));

// Keep the real auth helpers but stub decideWebSocketAuthorization so the routing
// tests need not thread a valid key; a dedicated describe flips it to exercise the
// reject path (advisory GHSA-xvjp-7748-v88v).
vi.mock('../utils/server-utils.js', async (importActual) => ({
  ...(await importActual<typeof import('../utils/server-utils.js')>()),
  decideWebSocketAuthorization: vi.fn(() => ({ allowed: true, via: 'subprotocol' })),
}));

// ============================================================================
// Helpers
// ============================================================================

function makeWs(): any {
  const ws = new EventEmitter();
  (ws as any).readyState = 1; // WebSocket.OPEN
  (ws as any).send = vi.fn();
  (ws as any).OPEN = 1;
  return ws;
}

function makeSession(seq = 0): any {
  const session: any = {
    id: 'sess-t',
    attach: vi.fn(() => []),
    attachResume: vi.fn(() => []),
    addClient: vi.fn(),
    detach: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    recordUserInput: vi.fn(),
    startComposing: vi.fn(),
    stopComposing: vi.fn(),
    // Spec 1313 Phase 5: the WS handler now delegates all user input (record + composing
    // + write) to this single chokepoint; the record/composing/write behavior itself is
    // covered by the PtySession unit tests.
    handleUserInput: vi.fn(),
    ringBuffer: { currentSeq: seq },
    // PIR #1354: the attach path consults the mirror. Defaulting to a mirror-less
    // session routes fresh attaches through the raw-ring fallback, preserving the
    // legacy replay expectations these tests pin; the snapshot path has its own tests.
    screenBufferType: null,
    bytesWritten: 0,
    replaySnapshot: vi.fn(async () => ({ ok: false, reason: 'no-mirror' })),
    // Spec 2202: the real size holder over a fake process size.
    cols: 80,
    rows: 24,
    requestRedraw: vi.fn(async () => 'drew'),
    screenRebuilt: false,
    pendingSize: null,
  };
  session.resize = vi.fn((cols: number, rows: number) => {
    session.cols = cols;
    session.rows = rows;
    return true;
  });
  Object.defineProperty(session, 'settledSize', { get: () => ({ cols: session.cols, rows: session.rows }) });
  session.sizes = new SizeHolder(session, { log: () => {} });
  return session;
}

/** Control frames sent to `ws`, decoded, in order. */
function controlFrames(ws: any): Array<{ type: string; payload: any }> {
  return ws.send.mock.calls
    .map((call: unknown[]) => call[0] as Buffer)
    .filter((buf: Buffer) => buf[0] === 0x00)
    .map((buf: Buffer) => JSON.parse(buf.subarray(1).toString('utf-8')));
}

/** The last `size` frame sent to `ws`. */
function lastSize(ws: any): any {
  return controlFrames(ws).filter((msg) => msg.type === 'size').pop()?.payload;
}

function makeReq(headers: Record<string, string> = {}, url = '/'): http.IncomingMessage {
  return { headers, url } as any;
}

/**
 * Encode a data frame (0x01 prefix + payload) matching ws-protocol.ts format.
 */
function encodeDataFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf-8');
  const frame = Buffer.allocUnsafe(1 + payload.length);
  frame[0] = 0x01;
  payload.copy(frame, 1);
  return frame;
}

/**
 * Encode a control frame (0x00 prefix + JSON payload) matching ws-protocol.ts format.
 */
function encodeControlFrame(msg: Record<string, unknown>): Buffer {
  const json = JSON.stringify(msg);
  const payload = Buffer.from(json, 'utf-8');
  const frame = Buffer.allocUnsafe(1 + payload.length);
  frame[0] = 0x00;
  payload.copy(frame, 1);
  return frame;
}

// ============================================================================
// Tests
// ============================================================================

describe('tower-websocket', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // =========================================================================
  // handleTerminalWebSocket
  // =========================================================================

  describe('handleTerminalWebSocket', () => {
    it('attaches client to session on connect', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      expect(session.attach).toHaveBeenCalledTimes(1);
    });

    it('uses attachResume when x-session-resume header is set', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq({ 'x-session-resume': '42' });

      await handleTerminalWebSocket(ws, session, req);

      expect(session.attachResume).toHaveBeenCalledWith(expect.anything(), 42);
      expect(session.attach).not.toHaveBeenCalled();
    });

    it('brackets replay with pause/resume and sends a seq frame on connect (#1047)', async () => {
      const ws = makeWs();
      const session = makeSession(5);
      session.attach.mockReturnValue(['line1', 'line2']);
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      // size (Spec 2202) + pause control + replay data + resume control + replay-complete + seq
      // = 6 frames. The pause/resume bracket lets the client exclude the (potentially large)
      // replay snapshot from its live-backpressure budget (#1047).
      expect(ws.send).toHaveBeenCalledTimes(6);

      const controlTypes = ws.send.mock.calls
        .map((call: unknown[]) => call[0] as Buffer)
        .filter((buf: Buffer) => buf[0] === 0x00)
        .map((buf: Buffer) => JSON.parse(buf.subarray(1).toString('utf-8')).type);
      expect(controlTypes).toEqual(['size', 'pause', 'resume', 'replay-complete', 'seq']);
    });

    it('marks the end of the replay with replay-complete, after the replay data (#2119)', async () => {
      const ws = makeWs();
      const session = makeSession(5);
      session.attach.mockReturnValue(['line1', 'line2']);

      await handleTerminalWebSocket(ws, session, makeReq());

      // Frame order on the wire: the client paints its held replay when this arrives.
      const frames = ws.send.mock.calls.map((call: unknown[]) => {
        const buf = call[0] as Buffer;
        return buf[0] === 0x01 ? 'data' : JSON.parse(buf.subarray(1).toString('utf-8')).type;
      });
      expect(frames).toEqual(['size', 'pause', 'data', 'resume', 'replay-complete', 'seq']);
    });

    it('serves the O(screen) snapshot on fresh attach, bracketed like a replay (PIR #1354)', async () => {
      const ws = makeWs();
      const session = makeSession(7);
      session.replaySnapshot.mockResolvedValue({ ok: true, data: 'SNAPSHOT-BYTES', token: 0 });
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      // Snapshot path: client registered via addClient, never via the raw attach.
      expect(session.addClient).toHaveBeenCalledTimes(1);
      expect(session.attach).not.toHaveBeenCalled();

      // size + pause + snapshot data + resume + replay-complete + seq — same wire framing
      // as the raw replay, so clients need no changes.
      expect(ws.send).toHaveBeenCalledTimes(6);
      const dataFrame = ws.send.mock.calls
        .map((call: unknown[]) => call[0] as Buffer)
        .find((buf: Buffer) => buf[0] === 0x01);
      expect(dataFrame!.subarray(1).toString('utf-8')).toBe('SNAPSHOT-BYTES');
    });

    // #2123: replay-complete says whether the replay repaints the whole terminal, so a
    // client holding a screen clears it first instead of writing the replay over it.
    it('says on replay-complete whether the replay repaints the terminal (#2123)', async () => {
      const repaintOf = (ws: ReturnType<typeof makeWs>) => ws.send.mock.calls
        .map((call: unknown[]) => call[0] as Buffer)
        .filter((buf: Buffer) => buf[0] === 0x00)
        .map((buf: Buffer) => JSON.parse(buf.subarray(1).toString('utf-8')))
        .find((msg: { type: string }) => msg.type === 'replay-complete').payload.repaint;

      // A fresh attach answered with every ring line (no snapshot): a repaint.
      const fresh = makeWs();
      const freshSession = makeSession(5);
      freshSession.attach.mockReturnValue(['line1', 'line2']);
      await handleTerminalWebSocket(fresh, freshSession, makeReq());
      expect(repaintOf(fresh)).toBe(true);

      // A fresh attach answered with the snapshot: a repaint.
      const snapshot = makeWs();
      const snapshotSession = makeSession(7);
      snapshotSession.replaySnapshot.mockResolvedValue({ ok: true, data: 'SNAPSHOT-BYTES', token: 0 });
      await handleTerminalWebSocket(snapshot, snapshotSession, makeReq());
      expect(repaintOf(snapshot)).toBe(true);

      // A resume answered with the lines since: continues what the client shows.
      const resumed = makeWs();
      const resumedSession = makeSession(5);
      resumedSession.attachResume.mockReturnValue(['line2']);
      await handleTerminalWebSocket(resumed, resumedSession, makeReq({ 'x-session-resume': '42' }));
      expect(repaintOf(resumed)).toBe(false);
    });

    it('sends only replay-complete and seq when there are no replay lines (#2119)', async () => {
      const ws = makeWs();
      const session = makeSession();
      session.attach.mockReturnValue([]);
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      // An empty replay still ends: without replay-complete the client would hold
      // the first live output until its fallback timer.
      const controlTypes = ws.send.mock.calls
        .map((call: unknown[]) => JSON.parse((call[0] as Buffer).subarray(1).toString('utf-8')).type);
      expect(controlTypes).toEqual(['size', 'replay-complete', 'seq']);
    });

    it('writes data frames to session', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      // Emit a data frame (0x01 prefix)
      ws.emit('message', encodeDataFrame('hello'));

      // The handler delegates the whole record + composing + write to handleUserInput.
      expect(session.handleUserInput).toHaveBeenCalledTimes(1);
      expect(session.handleUserInput).toHaveBeenCalledWith('hello');
    });

    it('does not treat control frames as user input', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      ws.emit('message', encodeControlFrame({
        type: 'resize',
        payload: { cols: 120, rows: 40 },
      }));

      expect(session.handleUserInput).not.toHaveBeenCalled();
    });

    it('handles resize control frames', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      ws.emit('message', encodeControlFrame({
        type: 'resize',
        payload: { cols: 120, rows: 40 },
      }));

      expect(session.resize).toHaveBeenCalledWith(120, 40);
    });

    it('handles ping control frames with pong', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);
      ws.send.mockClear(); // Clear the attach frames (replay-complete, seq)

      ws.emit('message', encodeControlFrame({
        type: 'ping',
        payload: {},
      }));

      // Should send a pong response
      expect(ws.send).toHaveBeenCalledTimes(1);
    });

    it('falls back to raw UTF-8 on decode error', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      // Send raw text without protocol prefix — will fail decode, fallback to UTF-8
      ws.emit('message', Buffer.from('raw text'));

      expect(session.handleUserInput).toHaveBeenCalledWith('raw text');
    });

    it('detaches client on close', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      ws.emit('close');

      expect(session.detach).toHaveBeenCalledTimes(1);
    });

    it('detaches client on error', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      ws.emit('error');

      expect(session.detach).toHaveBeenCalledTimes(1);
    });

    it('does not send when ws is not OPEN', async () => {
      const ws = makeWs();
      ws.readyState = 3; // CLOSED
      const session = makeSession();
      session.attach.mockReturnValue(['replay-line']);
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      // Should not try to send replay when connection is closed
      expect(ws.send).not.toHaveBeenCalled();
    });

    it('uses attachResume when ?resume= query param is set (Bugfix #442)', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq({}, '/ws/terminal/t1?resume=99');

      await handleTerminalWebSocket(ws, session, req);

      expect(session.attachResume).toHaveBeenCalledWith(expect.anything(), 99);
      expect(session.attach).not.toHaveBeenCalled();
    });

    it('sends seq control frame with current ring buffer seq (Bugfix #442)', async () => {
      const ws = makeWs();
      const session = makeSession(42);
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      // Find the seq control frame
      const seqFrame = ws.send.mock.calls.find((call: unknown[]) => {
        const buf = call[0] as Buffer;
        if (buf[0] !== 0x00) return false;
        const msg = JSON.parse(buf.subarray(1).toString('utf-8'));
        return msg.type === 'seq';
      });
      expect(seqFrame).toBeDefined();
      const msg = JSON.parse((seqFrame![0] as Buffer).subarray(1).toString('utf-8'));
      expect(msg.payload.seq).toBe(42);
    });

    it('sends periodic seq heartbeat (Bugfix #442)', async () => {
      const ws = makeWs();
      const session = makeSession(10);
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);
      ws.send.mockClear();

      // Advance by 10s to trigger one heartbeat
      session.ringBuffer.currentSeq = 20;
      vi.advanceTimersByTime(10_000);

      const seqFrame = ws.send.mock.calls.find((call: unknown[]) => {
        const buf = call[0] as Buffer;
        if (buf[0] !== 0x00) return false;
        const msg = JSON.parse(buf.subarray(1).toString('utf-8'));
        return msg.type === 'seq';
      });
      expect(seqFrame).toBeDefined();
      const msg = JSON.parse((seqFrame![0] as Buffer).subarray(1).toString('utf-8'));
      expect(msg.payload.seq).toBe(20);
    });

    it('clears heartbeat interval on close (Bugfix #442)', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);
      ws.send.mockClear();

      ws.emit('close');

      // Advancing timers should not trigger more sends
      vi.advanceTimersByTime(30_000);
      expect(ws.send).not.toHaveBeenCalled();
    });

    it('drops data frames when WebSocket bufferedAmount exceeds high water mark (Bugfix #313)', async () => {
      const ws = makeWs();
      const session = makeSession();
      const req = makeReq();

      await handleTerminalWebSocket(ws, session, req);

      // Get the client adapter that was passed to session.attach
      const client = session.attach.mock.calls[0][0];
      ws.send.mockClear(); // Clear the attach frames (replay-complete, seq)

      // Normal send should work
      ws.bufferedAmount = 0;
      client.send('small data');
      expect(ws.send).toHaveBeenCalledTimes(1);

      // Send with bufferedAmount above 1MB threshold should be dropped
      ws.send.mockClear();
      ws.bufferedAmount = 2 * 1024 * 1024; // 2MB
      client.send('large data that should be dropped');
      expect(ws.send).not.toHaveBeenCalled();

      // Should resume sending after buffer drains
      ws.send.mockClear();
      ws.bufferedAmount = 0;
      client.send('resumed data');
      expect(ws.send).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // Spec 2202: one window holds the size
  // =========================================================================

  describe('who sets the size (Spec 2202)', () => {
    const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

    async function open(session: any, url = '/?kind=dashboard', headers: Record<string, string> = { 'user-agent': CHROME }) {
      const ws = makeWs();
      await handleTerminalWebSocket(ws, session, makeReq(headers, url));
      return ws;
    }

    function resize(ws: any, cols: number, rows: number): void {
      ws.emit('message', encodeControlFrame({ type: 'resize', payload: { cols, rows } }));
    }

    it('sends the real size and its holder before the replay', async () => {
      const session = makeSession(5);
      session.attach.mockReturnValue(['line1']);
      const ws = await open(session);
      const frames = controlFrames(ws);
      expect(frames[0]).toEqual({ type: 'size', payload: { cols: 80, rows: 24, holder: 'none' } });
      expect(frames.map((f) => f.type)).toEqual(['size', 'pause', 'resume', 'replay-complete', 'seq']);
    });

    it('two windows: the first report takes the size, the other\'s only is recorded', async () => {
      const session = makeSession();
      const a = await open(session);
      const b = await open(session, '/?kind=vscode', {});
      resize(a, 177, 60);
      expect(lastSize(a)).toEqual({ cols: 177, rows: 60, holder: 'you' });
      expect(lastSize(b)).toEqual({ cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });

      resize(b, 87, 30);
      expect(session.resize).toHaveBeenCalledTimes(1);
      expect(session.cols).toBe(177);
      const report = session.sizes.viewersReport();
      expect(report.viewers).toEqual([
        { id: 'v1', kind: 'dashboard', label: 'Chrome on macOS', wants: { cols: 177, rows: 60 }, holds: true },
        { id: 'v2', kind: 'vscode', label: 'VS Code', wants: { cols: 87, rows: 30 }, holds: false },
      ]);
    });

    it('a take frame takes the size, with its reason', async () => {
      const session = makeSession();
      const a = await open(session);
      const b = await open(session);
      resize(a, 177, 60);
      b.emit('message', encodeControlFrame({ type: 'take', payload: { cols: 87, rows: 30, reason: 'focused' } }));
      expect(session.cols).toBe(87);
      expect(session.sizes.viewersReport().setBy).toMatchObject({ id: 'v2', how: 'focused' });
      a.emit('message', encodeControlFrame({ type: 'take', payload: { cols: 177, rows: 60 } }));
      expect(session.sizes.viewersReport().setBy).toMatchObject({ id: 'v1', how: 'asked' });
    });

    it('typing takes the size; replies and mouse reports do not', async () => {
      const session = makeSession();
      const a = await open(session);
      const b = await open(session);
      resize(a, 177, 60);
      resize(b, 87, 30);

      b.emit('message', encodeDataFrame('\x1b[?1;2c'));
      b.emit('message', encodeDataFrame('\x1b[<35;10;5M'));
      expect(session.cols).toBe(177);
      // Replies still reach the app.
      expect(session.handleUserInput).toHaveBeenCalledTimes(2);

      b.emit('message', encodeDataFrame('x'));
      expect(session.cols).toBe(87);
      expect(session.sizes.viewersReport().setBy).toMatchObject({ id: 'v2', how: 'typed' });
      expect(session.handleUserInput).toHaveBeenLastCalledWith('x');
    });

    it('raw text from a client that does not frame its input also takes the size', async () => {
      const session = makeSession();
      const a = await open(session);
      const b = await open(session);
      resize(a, 177, 60);
      resize(b, 87, 30);
      b.emit('message', Buffer.from('raw text'));
      expect(session.cols).toBe(87);
    });

    it('the holder closing lets go and tells the others; the size stays', async () => {
      const session = makeSession();
      const a = await open(session);
      const b = await open(session);
      resize(a, 177, 60);
      a.emit('close');
      a.emit('error');
      expect(lastSize(b)).toEqual({ cols: 177, rows: 60, holder: 'none' });
      expect(session.sizes.viewersReport().setBy).toEqual({ how: 'left' });
      expect(session.sizes.viewersReport().viewers.map((v: any) => v.id)).toEqual(['v2']);
      // A window coming back takes it (rule 3).
      const again = await open(session);
      resize(again, 170, 58);
      expect(session.cols).toBe(170);
      expect(session.sizes.viewersReport().setBy).toMatchObject({ how: 'unheld' });
    });

    it('a window closed while its replay was computed leaves no viewer behind', async () => {
      const session = makeSession();
      const ws = makeWs();
      session.replaySnapshot.mockImplementation(async () => {
        ws.readyState = 3;
        return { ok: false, reason: 'no-mirror' };
      });
      await handleTerminalWebSocket(ws, session, makeReq({}, '/?kind=dashboard'));
      expect(session.sizes.viewersReport().viewers).toEqual([]);
      expect(ws.send).not.toHaveBeenCalled();
    });

    it('ignores sizes out of range', async () => {
      const session = makeSession();
      const a = await open(session);
      resize(a, 0, 40);
      a.emit('message', encodeControlFrame({ type: 'take', payload: { cols: 120, rows: 9999 } }));
      a.emit('message', encodeControlFrame({ type: 'resize', payload: { cols: '120', rows: 40 } }));
      expect(session.resize).not.toHaveBeenCalled();
      expect(session.sizes.viewersReport().viewers[0].wants).toBeNull();
    });

    it('an old client (no kind, no take) follows the holder rules and typing', async () => {
      const session = makeSession();
      const a = await open(session, '/', { origin: 'http://localhost:4100', 'user-agent': CHROME });
      const b = await open(session, '/', {});
      expect(session.sizes.viewersReport().viewers.map((v: any) => [v.kind, v.label])).toEqual([
        ['dashboard', 'Chrome on macOS'],
        ['other', 'Window'],
      ]);
      resize(a, 177, 60);
      resize(b, 87, 30); // its re-fit does not move the size (rule 1)
      expect(session.cols).toBe(177);
      b.emit('message', encodeDataFrame('k'));
      expect(session.cols).toBe(87);
    });

    describe('a replay that could not be a snapshot', () => {
      function fallbackSession(): any {
        const session = makeSession();
        session.bytesWritten = 10;
        session.replaySnapshot.mockResolvedValue({ ok: false, reason: 'flush-timeout' });
        session.attach.mockReturnValue(['old line']);
        return session;
      }

      it('asks the app to redraw at the end of the replay, for a window that has said what it fits', async () => {
        const session = fallbackSession();
        const ws = makeWs();
        const attached = handleTerminalWebSocket(ws, session, makeReq({}, '/?kind=dashboard'));
        resize(ws, 80, 24); // a seen window says it as its socket opens, before the replay is computed
        expect(session.requestRedraw).not.toHaveBeenCalled();
        await attached;
        expect(session.requestRedraw).toHaveBeenCalledTimes(1);
        expect(controlFrames(ws).map((f) => f.type)).toContain('replay-complete');
      });

      it('waits for a window nobody sees yet, then asks once when it first says what it fits', async () => {
        const session = fallbackSession();
        const ws = await open(session);
        ws.emit('message', encodeDataFrame('\x1b[?1;2c')); // the terminal's own reply is not a size
        ws.emit('message', encodeControlFrame({ type: 'resize', payload: { cols: 0, rows: 24 } })); // nor is this
        expect(session.requestRedraw).not.toHaveBeenCalled();
        resize(ws, 80, 24);
        expect(session.requestRedraw).toHaveBeenCalledTimes(1);
        resize(ws, 80, 24);
        resize(ws, 90, 30);
        expect(session.requestRedraw).toHaveBeenCalledTimes(1);
      });

      it('asks for a window shown while another holds the size, which its own size does not change', async () => {
        const session = fallbackSession();
        const holder = await open(session);
        resize(holder, 177, 60);
        session.requestRedraw.mockClear();
        const ws = await open(session);
        resize(ws, 87, 30);
        expect(session.cols).toBe(177);
        expect(session.requestRedraw).toHaveBeenCalledTimes(1);
      });

      it('does not ask when the window\'s own size changes the terminal, which redraws the app already', async () => {
        const session = fallbackSession();
        const ws = await open(session);
        resize(ws, 120, 40);
        expect(session.resize).toHaveBeenCalledTimes(1);
        resize(ws, 120, 40);
        expect(session.requestRedraw).not.toHaveBeenCalled();
      });

      it('a window that closes before it is ever seen never asks', async () => {
        const session = fallbackSession();
        const ws = await open(session);
        ws.emit('close');
        expect(session.requestRedraw).not.toHaveBeenCalled();
      });
    });

    describe('Refresh: a redraw frame (Issue #2210)', () => {
      it('asks the session for a redraw from any window, and changes no size and no holder', async () => {
        const session = makeSession();
        const holder = await open(session);
        resize(holder, 177, 60);
        const other = await open(session);
        resize(other, 87, 30);
        const before = session.sizes.viewersReport();
        session.resize.mockClear();
        other.emit('message', encodeControlFrame({ type: 'redraw', payload: {} }));
        holder.emit('message', encodeControlFrame({ type: 'redraw', payload: {} }));
        expect(session.requestRedraw).toHaveBeenCalledTimes(2);
        expect(session.resize).not.toHaveBeenCalled();
        expect(session.sizes.viewersReport()).toEqual(before);
        expect(session.handleUserInput).not.toHaveBeenCalled();
      });
    });

    it('a redraw that fails is logged, not left unhandled (Issue #2210)', async () => {
      const session = makeSession();
      session.requestRedraw.mockRejectedValue(new Error('mirror gone'));
      const ws = await open(session);
      ws.emit('message', encodeControlFrame({ type: 'redraw', payload: {} }));
      await vi.advanceTimersByTimeAsync(1);
      expect(vi.mocked(logTerminal)).toHaveBeenCalledWith('WARN', expect.stringMatching(/^viewer-redraw session=.* failed: mirror gone$/));
    });

    describe('a snapshot of a screen Tower rebuilt from a replay (Issue #2210)', () => {
      it('asks for a redraw once the window says what it fits', async () => {
        const session = makeSession();
        session.screenRebuilt = true;
        session.replaySnapshot.mockResolvedValue({ ok: true, data: 'S', token: 0 });
        const ws = await open(session);
        expect(session.requestRedraw).not.toHaveBeenCalled();
        resize(ws, 80, 24);
        resize(ws, 80, 24);
        expect(session.requestRedraw).toHaveBeenCalledTimes(1);
      });

      it('does not ask when the app has drawn since (another window\'s redraw, or a resize)', async () => {
        const session = makeSession();
        session.screenRebuilt = true;
        session.replaySnapshot.mockResolvedValue({ ok: true, data: 'S', token: 0 });
        const ws = await open(session);
        session.screenRebuilt = false;
        resize(ws, 80, 24);
        expect(session.requestRedraw).not.toHaveBeenCalled();
      });
    });

    it('does not redraw for a snapshot, a session that never drew, or a delta resume', async () => {
      const snapshot = makeSession();
      snapshot.replaySnapshot.mockResolvedValue({ ok: true, data: 'S', token: 0 });
      await open(snapshot);
      expect(snapshot.requestRedraw).not.toHaveBeenCalled();

      const neverDrew = makeSession();
      await open(neverDrew);
      expect(neverDrew.requestRedraw).not.toHaveBeenCalled();

      const resumed = makeSession();
      resumed.screenBufferType = 'normal';
      resumed.attachResume.mockReturnValue(['line2']);
      await open(resumed, '/?kind=dashboard&resume=3');
      expect(resumed.attachResume).toHaveBeenCalledWith(expect.anything(), 3);
      expect(resumed.requestRedraw).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // setupUpgradeHandler
  // =========================================================================

  describe('setupUpgradeHandler', () => {
    function makeServer(): any {
      return new EventEmitter();
    }

    function makeWss(): any {
      return {
        handleUpgrade: vi.fn((_req: unknown, _socket: unknown, _head: unknown, cb: (ws: any) => void) => {
          cb(makeWs());
        }),
      };
    }

    function makeSocket(): any {
      return {
        write: vi.fn(),
        destroy: vi.fn(),
      };
    }

    it('routes /ws/terminal/:id to session', async () => {
      const server = makeServer();
      const wss = makeWss();
      const session = makeSession();
      mockGetSession.mockReturnValue(session);

      setupUpgradeHandler(server, wss, 4100, () => null);

      const socket = makeSocket();
      server.emit('upgrade', { url: '/ws/terminal/term-1', headers: {} }, socket, Buffer.alloc(0));

      expect(mockGetSession).toHaveBeenCalledWith('term-1');
      expect(wss.handleUpgrade).toHaveBeenCalled();
    });

    it('returns 404 for /ws/terminal/:id with unknown session (Node client, no Origin)', async () => {
      const server = makeServer();
      const wss = makeWss();
      mockGetSession.mockReturnValue(null);

      setupUpgradeHandler(server, wss, 4100, () => null);

      const socket = makeSocket();
      // No Origin header → Node `ws` client (VSCode terminal). It relies on the
      // "Unexpected server response: 404" upgrade error (#936), so the
      // HTTP-stage 404 must be preserved.
      server.emit('upgrade', { url: '/ws/terminal/unknown-id', headers: {} }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 404 Not Found\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
    });

    it('closes with 4404 for /ws/terminal/:id with unknown session (browser, Origin present)', async () => {
      const server = makeServer();
      let closedWith: [number, string] | null = null;
      const wss: any = {
        handleUpgrade: vi.fn((_req: unknown, _socket: unknown, _head: unknown, cb: (ws: any) => void) => {
          const ws: any = new EventEmitter();
          ws.close = vi.fn((code: number, reason: string) => { closedWith = [code, reason]; });
          cb(ws);
        }),
      };
      mockGetSession.mockReturnValue(null);

      setupUpgradeHandler(server, wss, 4100, () => null);

      const socket = makeSocket();
      // Origin header → browser. It can't read a failed-upgrade HTTP status, so
      // Tower accepts the upgrade and closes with the app-range session-unknown
      // code (#971) that the dashboard reads via CloseEvent.code.
      server.emit('upgrade', {
        url: '/ws/terminal/unknown-id',
        headers: { origin: 'http://localhost:5173' },
      }, socket, Buffer.alloc(0));

      expect(wss.handleUpgrade).toHaveBeenCalled();
      expect(closedWith).toEqual([WS_CLOSE_SESSION_UNKNOWN, 'session-unknown']);
      expect(socket.write).not.toHaveBeenCalled();
      expect(socket.destroy).not.toHaveBeenCalled();
    });

    it('routes workspace-scoped /workspace/:path/ws/terminal/:id', async () => {
      const server = makeServer();
      const wss = makeWss();
      const session = makeSession();
      mockGetSession.mockReturnValue(session);

      setupUpgradeHandler(server, wss, 4100, () => null);

      // Encode "/test/workspace" as base64url
      const encodedPath = Buffer.from('/test/workspace').toString('base64url');
      const socket = makeSocket();
      server.emit('upgrade', {
        url: `/workspace/${encodedPath}/ws/terminal/term-2`,
        headers: {},
      }, socket, Buffer.alloc(0));

      expect(mockGetSession).toHaveBeenCalledWith('term-2');
      expect(wss.handleUpgrade).toHaveBeenCalled();
    });

    it('returns 404 for non-workspace, non-terminal WS paths', async () => {
      const server = makeServer();
      const wss = makeWss();

      setupUpgradeHandler(server, wss, 4100, () => null);

      const socket = makeSocket();
      server.emit('upgrade', { url: '/some/random/path', headers: {} }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 404 Not Found\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
    });

    it('returns 400 for missing encoded path', async () => {
      const server = makeServer();
      const wss = makeWss();

      setupUpgradeHandler(server, wss, 4100, () => null);

      const socket = makeSocket();
      server.emit('upgrade', { url: '/workspace//ws/terminal/t1', headers: {} }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 400 Bad Request\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
    });

    it('returns 400 for invalid base64url path', async () => {
      const server = makeServer();
      const wss = makeWss();

      setupUpgradeHandler(server, wss, 4100, () => null);

      // "relative/path" is valid base64url but decodes to non-absolute path
      const encodedPath = Buffer.from('relative/path').toString('base64url');
      const socket = makeSocket();
      server.emit('upgrade', {
        url: `/workspace/${encodedPath}/ws/terminal/t1`,
        headers: {},
      }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 400 Bad Request\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
    });

    it('returns 404 for workspace path without terminal route', async () => {
      const server = makeServer();
      const wss = makeWss();

      setupUpgradeHandler(server, wss, 4100, () => null);

      const encodedPath = Buffer.from('/test/workspace').toString('base64url');
      const socket = makeSocket();
      server.emit('upgrade', {
        url: `/workspace/${encodedPath}/some/other/path`,
        headers: {},
      }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 404 Not Found\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
    });

    it('returns 404 for workspace-scoped route with unknown session (Node client, no Origin)', async () => {
      const server = makeServer();
      const wss = makeWss();
      mockGetSession.mockReturnValue(null);

      setupUpgradeHandler(server, wss, 4100, () => null);

      const encodedPath = Buffer.from('/test/workspace').toString('base64url');
      const socket = makeSocket();
      server.emit('upgrade', {
        url: `/workspace/${encodedPath}/ws/terminal/unknown`,
        headers: {},
      }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 404 Not Found\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
    });

    it('closes with 4404 for workspace-scoped route with unknown session (browser, Origin present)', async () => {
      const server = makeServer();
      let closedWith: [number, string] | null = null;
      const wss: any = {
        handleUpgrade: vi.fn((_req: unknown, _socket: unknown, _head: unknown, cb: (ws: any) => void) => {
          const ws: any = new EventEmitter();
          ws.close = vi.fn((code: number, reason: string) => { closedWith = [code, reason]; });
          cb(ws);
        }),
      };
      mockGetSession.mockReturnValue(null);

      setupUpgradeHandler(server, wss, 4100, () => null);

      const encodedPath = Buffer.from('/test/workspace').toString('base64url');
      const socket = makeSocket();
      server.emit('upgrade', {
        url: `/workspace/${encodedPath}/ws/terminal/unknown`,
        headers: { origin: 'http://localhost:5173' },
      }, socket, Buffer.alloc(0));

      expect(wss.handleUpgrade).toHaveBeenCalled();
      expect(closedWith).toEqual([WS_CLOSE_SESSION_UNKNOWN, 'session-unknown']);
      expect(socket.write).not.toHaveBeenCalled();
      expect(socket.destroy).not.toHaveBeenCalled();
    });

    // =======================================================================
    // Request authentication (advisory GHSA-xvjp-7748-v88v)
    // =======================================================================

    it('rejects an unauthenticated upgrade before any session lookup (Node client, no Origin → 401)', async () => {
      (decideWebSocketAuthorization as any).mockReturnValueOnce({ allowed: false, reason: 'no key offered' });
      const server = makeServer();
      const wss = makeWss();

      setupUpgradeHandler(server, wss, 4100, () => null);

      const socket = makeSocket();
      server.emit('upgrade', { url: '/ws/terminal/term-1', headers: {} }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 401 Unauthorized\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
      // Auth is gated before routing, so the session is never resolved.
      expect(mockGetSession).not.toHaveBeenCalled();
    });

    it('rejects an unauthenticated upgrade with a close code (browser, Origin present → 4401)', async () => {
      (decideWebSocketAuthorization as any).mockReturnValueOnce({ allowed: false, reason: 'no key offered' });
      const server = makeServer();
      let closedWith: [number, string] | null = null;
      const wss: any = {
        handleUpgrade: vi.fn((_req: unknown, _socket: unknown, _head: unknown, cb: (ws: any) => void) => {
          const ws: any = new EventEmitter();
          ws.close = vi.fn((code: number, reason: string) => { closedWith = [code, reason]; });
          cb(ws);
        }),
      };

      setupUpgradeHandler(server, wss, 4100, () => null);

      const socket = makeSocket();
      server.emit('upgrade', {
        url: '/ws/terminal/term-1',
        headers: { origin: 'http://localhost:5173' },
      }, socket, Buffer.alloc(0));

      expect(closedWith).toEqual([WS_CLOSE_UNAUTHORIZED, 'unauthorized']);
      expect(socket.write).not.toHaveBeenCalled();
      expect(socket.destroy).not.toHaveBeenCalled();
      expect(mockGetSession).not.toHaveBeenCalled();
    });
  });
});
