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
import { isWebSocketAllowed } from '../utils/server-utils.js';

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

// Keep the real auth helpers but stub isWebSocketAllowed so the routing tests
// need not thread a valid key; a dedicated describe flips it to exercise the
// reject path (advisory GHSA-xvjp-7748-v88v).
vi.mock('../utils/server-utils.js', async (importActual) => ({
  ...(await importActual<typeof import('../utils/server-utils.js')>()),
  isWebSocketAllowed: vi.fn(() => true),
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
  return {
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
  };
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

      // pause control + replay data + resume control + replay-complete + seq = 5 frames.
      // The pause/resume bracket lets the client exclude the (potentially large)
      // replay snapshot from its live-backpressure budget (#1047).
      expect(ws.send).toHaveBeenCalledTimes(5);

      const controlTypes = ws.send.mock.calls
        .map((call: unknown[]) => call[0] as Buffer)
        .filter((buf: Buffer) => buf[0] === 0x00)
        .map((buf: Buffer) => JSON.parse(buf.subarray(1).toString('utf-8')).type);
      expect(controlTypes).toEqual(['pause', 'resume', 'replay-complete', 'seq']);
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
      expect(frames).toEqual(['pause', 'data', 'resume', 'replay-complete', 'seq']);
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

      // pause + snapshot data + resume + replay-complete + seq — same wire framing
      // as the raw replay, so clients need no changes.
      expect(ws.send).toHaveBeenCalledTimes(5);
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
      expect(controlTypes).toEqual(['replay-complete', 'seq']);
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

    // Spec 2136: a dashboard terminal the conversation view covered sends its size once when shown,
    // flagged; Tower applies it only if it differs. An unflagged resize is applied as before.
    it('applies a resize flagged onlyIfChanged only when it differs from the terminal\'s size', async () => {
      const ws = makeWs();
      const session = { ...makeSession(), info: { cols: 120, rows: 40 } };
      await handleTerminalWebSocket(ws, session, makeReq());

      ws.emit('message', encodeControlFrame({ type: 'resize', payload: { cols: 120, rows: 40, onlyIfChanged: true } }));
      expect(session.resize).not.toHaveBeenCalled();

      ws.emit('message', encodeControlFrame({ type: 'resize', payload: { cols: 120, rows: 40 } }));
      expect(session.resize).toHaveBeenCalledTimes(1);

      ws.emit('message', encodeControlFrame({ type: 'resize', payload: { cols: 48, rows: 51, onlyIfChanged: true } }));
      expect(session.resize).toHaveBeenCalledTimes(2);
      expect(session.resize).toHaveBeenLastCalledWith(48, 51);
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

      setupUpgradeHandler(server, wss, 4100);

      const socket = makeSocket();
      server.emit('upgrade', { url: '/ws/terminal/term-1', headers: {} }, socket, Buffer.alloc(0));

      expect(mockGetSession).toHaveBeenCalledWith('term-1');
      expect(wss.handleUpgrade).toHaveBeenCalled();
    });

    it('returns 404 for /ws/terminal/:id with unknown session (Node client, no Origin)', async () => {
      const server = makeServer();
      const wss = makeWss();
      mockGetSession.mockReturnValue(null);

      setupUpgradeHandler(server, wss, 4100);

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

      setupUpgradeHandler(server, wss, 4100);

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

      setupUpgradeHandler(server, wss, 4100);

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

      setupUpgradeHandler(server, wss, 4100);

      const socket = makeSocket();
      server.emit('upgrade', { url: '/some/random/path', headers: {} }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 404 Not Found\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
    });

    it('returns 400 for missing encoded path', async () => {
      const server = makeServer();
      const wss = makeWss();

      setupUpgradeHandler(server, wss, 4100);

      const socket = makeSocket();
      server.emit('upgrade', { url: '/workspace//ws/terminal/t1', headers: {} }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 400 Bad Request\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
    });

    it('returns 400 for invalid base64url path', async () => {
      const server = makeServer();
      const wss = makeWss();

      setupUpgradeHandler(server, wss, 4100);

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

      setupUpgradeHandler(server, wss, 4100);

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

      setupUpgradeHandler(server, wss, 4100);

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

      setupUpgradeHandler(server, wss, 4100);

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
      (isWebSocketAllowed as any).mockReturnValueOnce(false);
      const server = makeServer();
      const wss = makeWss();

      setupUpgradeHandler(server, wss, 4100);

      const socket = makeSocket();
      server.emit('upgrade', { url: '/ws/terminal/term-1', headers: {} }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 401 Unauthorized\r\n\r\n');
      expect(socket.destroy).toHaveBeenCalled();
      // Auth is gated before routing, so the session is never resolved.
      expect(mockGetSession).not.toHaveBeenCalled();
    });

    it('rejects an unauthenticated upgrade with a close code (browser, Origin present → 4401)', async () => {
      (isWebSocketAllowed as any).mockReturnValueOnce(false);
      const server = makeServer();
      let closedWith: [number, string] | null = null;
      const wss: any = {
        handleUpgrade: vi.fn((_req: unknown, _socket: unknown, _head: unknown, cb: (ws: any) => void) => {
          const ws: any = new EventEmitter();
          ws.close = vi.fn((code: number, reason: string) => { closedWith = [code, reason]; });
          cb(ws);
        }),
      };

      setupUpgradeHandler(server, wss, 4100);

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
