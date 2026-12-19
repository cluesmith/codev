/**
 * WebSocket terminal handler for tower server.
 * Spec 0105: Tower Server Decomposition — Phase 5
 *
 * Contains: bidirectional WS ↔ PTY frame bridging and
 * WebSocket upgrade routing (direct + workspace-scoped).
 */

import http from 'node:http';
import type net from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { WS_CLOSE_SESSION_UNKNOWN, WS_CLOSE_UNAUTHORIZED } from '../lib/reconnect-backoff.js';
import {
  decideWebSocketAuthorization,
  decideForwardAuthorization,
  ROOT_TERMINAL_SOCKET_ROUTE,
  WORKSPACE_TERMINAL_SOCKET_ROUTE,
} from '../utils/server-utils.js';
import { matchIdePrefix, forwardIdeWebSocket } from './ide-forward.js';
import { encodeData, encodeControl, decodeFrame, FRAME_CONTROL, type ControlMessage } from '../../terminal/ws-protocol.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { attachWithReplay } from '../../terminal/attach-replay.js';
import { isPersonInput } from '../../terminal/terminal-replies.js';
import { takeReason } from '../../terminal/size-holder.js';
import { viewerKindFromSocket, viewerLabel } from '../../terminal/viewer-label.js';
import { getTerminalManager, isStartupReconcileSettled, whenStartupReconcileSettled, logTerminal } from './tower-terminals.js';
import { normalizeWorkspacePath } from './tower-utils.js';
import { decodeWorkspacePath } from '../lib/tower-client.js';
import { addSubscriber, removeSubscriber } from './tower-messages.js';
import { inputProfileOfTerminal, interruptWritten, type TerminalScope } from './conversation/tower.js';
import { LineChannel, isLineFrame, type LineFrameType } from './conversation/input/line-channel.js';

// ============================================================================
// Frame bridging — WS ↔ PTY
// ============================================================================

/**
 * Maximum bytes to buffer in a WebSocket before dropping data frames.
 * Terminal output is ephemeral — dropping frames under backpressure is
 * preferable to unbounded memory growth or connection stalls.
 */
const WS_HIGH_WATER_MARK = 1 * 1024 * 1024; // 1 MB

/** A lone Esc or Ctrl+C from a window: an interrupt (Spec 2141 R7.5). */
const ESC = '\x1b';
const CTRL_C = '\x03';

/**
 * Handle WebSocket connection to a terminal session.
 * Uses hybrid binary protocol (Spec 0085):
 * - 0x00 prefix: Control frame (JSON)
 * - 0x01 prefix: Data frame (raw PTY bytes)
 *
 * Async since PIR #1354: the replay payload is the session mirror's serialized
 * O(screen) snapshot, whose parser flush awaits. Input/close handlers are
 * registered BEFORE that await so the client can type during the flush and a
 * close can never race the registration.
 *
 * `scope` is the route the connection came by (Spec 2245): the machine's root route or a
 * workspace's. It decides only which agent takes the conversation view's lines and keys; the raw
 * input, sizes and replay are the same either way.
 */
export async function handleTerminalWebSocket(
  ws: WebSocket,
  session: PtySession,
  req: http.IncomingMessage,
  scope: TerminalScope = { kind: 'workspace' },
): Promise<void> {
  // Support resume via header (server-to-server) or query param (browser WebSocket)
  const reqUrl = new URL(req.url || '/', `http://localhost`);
  const resumeSeq = req.headers['x-session-resume'] || reqUrl.searchParams.get('resume');

  // Create a client adapter for the PTY session.
  // Checks bufferedAmount to prevent unbounded memory growth when
  // the browser can't consume data fast enough (Bugfix #313).
  const client = {
    send: (data: Buffer | string) => {
      if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < WS_HIGH_WATER_MARK) {
        ws.send(encodeData(data));
      }
    },
  };

  // Created only after the replay lands; the close handler must tolerate null.
  let seqInterval: ReturnType<typeof setInterval> | null = null;

  // Spec 2202: this connection is one window on the terminal. Its sizes go through the session's
  // size holder, which applies a window's size only when it holds the size or nobody does, and
  // tells every window the real size and who holds it.
  const kind = viewerKindFromSocket(reqUrl.searchParams.get('kind'), req.headers.origin);
  const viewerId = session.sizes.addViewer(kind, viewerLabel(kind, req.headers['user-agent']), (payload) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(encodeControl({ type: 'size', payload: { ...payload } }));
  });
  let left = false;
  const leave = (): void => {
    if (seqInterval) clearInterval(seqInterval);
    session.detach(client);
    if (left) return;
    left = true;
    session.sizes.removeViewer(viewerId);
  };

  /** The app's real picture, for this window (Issue #2210); bounded by the session. */
  const redraw = (): void => {
    session.requestRedraw().then(
      (outcome) => logTerminal('INFO', `viewer-redraw session=${session.id} viewer=${viewerId} outcome=${outcome}`),
      (err: unknown) => logTerminal('WARN', `viewer-redraw session=${session.id} viewer=${viewerId} failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  };

  // A window whose replay could not be the app's current screen is owed a redraw of it, by
  // changing the terminal's size and back (rule 9). It waits until the window has said what it
  // fits: one nobody sees (a hidden tab, a terminal another view covers) says nothing until it is
  // shown, so it never makes the app redraw for the windows that are seen.
  let fitsSaid = false;
  let redrawOwed: () => boolean = () => false;
  const redrawIfOwed = (): void => {
    if (!fitsSaid || !redrawOwed()) return;
    redrawOwed = () => false;
    redraw();
  };
  /** A size from this window; `apply` gives it to the holder, and is false for one out of range. */
  const sizeFromWindow = (apply: () => boolean): void => {
    const before = session.settledSize;
    if (!apply()) return;
    fitsSaid = true;
    const after = session.settledSize;
    // A size that changed the terminal makes the app redraw by itself.
    if (before.cols !== after.cols || before.rows !== after.rows) redrawOwed = () => false;
    redrawIfOwed();
  };

  /** Keys or a paste from the person take the size for this window; replies and mouse reports do not. */
  const input = (text: string): void => {
    if (isPersonInput(text)) session.sizes.input(viewerId);
    // Spec 403 typing-awareness + Bugfix #450 composing/submit detection are
    // consolidated in PtySession.handleUserInput so every live input path stays
    // consistent (Spec 1313 Phase 5 — its 'submit' fast trigger fires from there).
    session.handleUserInput(text);
    // Spec 2141 R7.5 (#2128): a lone Esc or Ctrl+C from this window may end Claude Code's turn, which it
    // reports to no hook; the watch reads the end off the screen. Nothing for other terminals.
    if (text === ESC || text === CTRL_C) interruptWritten(session.id);
  };

  // Lines and keys from the conversation view (Spec 2141): a separate kind of frame on this connection.
  // Not keyboard input, so never the size holder's business (Spec 2202), and never typed raw. Taken only
  // for an agent of the connection's own scope (Spec 2245: the Machine Manager by the root route, a
  // workspace's agent by its workspace's route) whose harness takes input, read and written by its
  // harness's input profile (Spec 2414: Claude Code's or Codex's).
  const lines = new LineChannel({
    session,
    input: () => inputProfileOfTerminal(session.id, scope),
    interrupted: () => interruptWritten(session.id),
    send: (message) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(encodeControl(message));
    },
    log: logTerminal,
  });
  ws.on('close', () => lines.close());

  // Handle incoming messages from client (binary protocol)
  ws.on('message', (rawData: Buffer) => {
    // Before the `try` below, whose `catch` writes an undecodable frame into the terminal as input: a
    // fault in a line must never type its JSON into Claude Code.
    const lineFrame = lineFrameOf(rawData);
    if (lineFrame !== null) {
      lines.take(lineFrame);
      return;
    }
    try {
      const frame = decodeFrame(Buffer.from(rawData));

      if (frame.type === 'data') {
        input(frame.data.toString('utf-8'));
      } else if (frame.type === 'control') {
        // Handle control messages
        const msg = frame.message;
        if (msg.type === 'resize') {
          // The size this window would fit. Out-of-range sizes are logged and ignored by the
          // holder; a resize the process does not take stays requested (#1482).
          sizeFromWindow(() => session.sizes.report(viewerId, msg.payload.cols, msg.payload.rows));
        } else if (msg.type === 'take') {
          sizeFromWindow(() => session.sizes.take(viewerId, msg.payload.cols, msg.payload.rows, takeReason(msg.payload.reason)));
        } else if (msg.type === 'redraw') {
          redraw();
        } else if (msg.type === 'ping') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeControl({ type: 'pong', payload: {} }));
          }
        }
      }
    } catch {
      // If decode fails, try treating as raw UTF-8 input (for simpler clients)
      try {
        input(rawData.toString('utf-8'));
      } catch {
        // Ignore malformed input
      }
    }
  });

  ws.on('close', leave);
  ws.on('error', leave);

  // Attach and compute the replay payload: the O(screen) snapshot, or raw ring
  // lines on the normal-buffer delta-resume path and on snapshot fallback
  // (PIR #1354; routing and fallback logging live in attachWithReplay).
  let sinceSeq: number | null = null;
  if (resumeSeq && typeof resumeSeq === 'string') {
    sinceSeq = parseInt(resumeSeq, 10);
  }
  const replay = await attachWithReplay(session, client, sinceSeq, logTerminal);

  if (ws.readyState !== WebSocket.OPEN) {
    // Closed while the snapshot flushed — undo the attach registration.
    leave();
    return;
  }

  // The real size and its holder before the replay (Spec 2202): the window sets its grid to this
  // size and writes the replay into it, so a screen drawn at that size is not re-wrapped at the
  // window's own. A window that sees no `size` before `replay-complete` is talking to an older
  // Tower and behaves as before.
  ws.send(encodeControl({ type: 'size', payload: { ...session.sizes.sizeFor(viewerId) } }));

  // Send replay as a binary data frame, bracketed by pause/resume control
  // frames (#1047). The bracket tells the client "this is the one-shot buffer
  // snapshot" so it paces the write and excludes it from its live-backpressure
  // budget. Without it, a client counts a large replay as live overload and
  // (historically) looped forever reconnecting for the same oversized replay.
  let replayData = '';
  if (replay.kind === 'snapshot') {
    replayData = replay.data;
  } else if (replay.lines.length > 0) {
    replayData = replay.lines.join('\n');
  }
  if (replayData.length > 0) {
    ws.send(encodeControl({ type: 'pause', payload: {} }));
    ws.send(encodeData(replayData));
    ws.send(encodeControl({ type: 'resume', payload: {} }));
  }
  // The replay has ended, empty or not: the browser paints it now instead of after
  // its fallback timer (Issue #2119), clearing its screen first when the replay
  // repaints the whole terminal (Issue #2123).
  ws.send(encodeControl({ type: 'replay-complete', payload: { repaint: replay.repaint } }));

  // Raw history lines instead of a snapshot cannot show the app's current screen, and a snapshot of
  // a screen Tower rebuilt from a replay may not (Issue #2210): ask the app to draw it again
  // (Spec 2202, rule 9), once this window has said what it fits. Windows no longer nudge unless
  // they hold the size.
  if (replay.kind === 'lines' && replay.fallback) redrawOwed = () => true;
  else if (session.screenRebuilt) redrawOwed = () => session.screenRebuilt; // another window's redraw, or a resize, pays it
  redrawIfOwed();

  // Send current sequence number so client can resume from this point (Bugfix #442)
  const sendSeq = () => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(encodeControl({ type: 'seq', payload: { seq: session.ringBuffer.currentSeq } }));
    }
  };
  sendSeq();

  // Periodic seq heartbeat so client always has a recent sequence number
  seqInterval = setInterval(sendSeq, 10_000);
}

/**
 * The frame as a line channel's control message (`line-hello`, `line`), or null for every other frame,
 * one that does not decode included (those keep their own handling). Never throws.
 */
function lineFrameOf(rawData: Buffer): (ControlMessage & { type: LineFrameType }) | null {
  const data = Buffer.from(rawData);
  if (data[0] !== FRAME_CONTROL) return null;
  try {
    const frame = decodeFrame(data);
    return frame.type === 'control' && isLineFrame(frame.message) ? frame.message : null;
  } catch {
    return null;
  }
}

// ============================================================================
// WebSocket upgrade routing
// ============================================================================

/**
 * Reject an upgrade request that targets an unknown terminal session.
 *
 * Two client shapes need different signals (#971):
 * - **Browser** clients can't read a failed *upgrade*'s HTTP status — a failed
 *   WS handshake only surfaces as `onclose` code `1006`, indistinguishable from
 *   a transport blip. So we accept the upgrade and immediately close with an
 *   app-range code ({@link WS_CLOSE_SESSION_UNKNOWN}) the dashboard reads via
 *   `CloseEvent.code` to fast-path its give-up instead of blind-retrying.
 * - **Node `ws`** clients (the VSCode terminal) get the HTTP-stage `404`: they
 *   rely on the `"Unexpected server response: 404"` upgrade error (#936), so
 *   this path must stay byte-for-byte unchanged to avoid regressing them.
 *
 * Discriminator: the `Origin` header, which browsers always send on a WS
 * upgrade and the Node `ws` terminal client never sets. A browser arriving
 * without `Origin` degrades gracefully to the Node path (blind retry) — no
 * worse than today's behavior.
 */
function rejectUnknownSession(
  req: http.IncomingMessage,
  socket: net.Socket,
  head: Buffer,
  wss: WebSocketServer,
): void {
  if (req.headers.origin) {
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.close(WS_CLOSE_SESSION_UNKNOWN, 'session-unknown');
    });
    return;
  }
  socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
  socket.destroy();
}

/**
 * Reject an upgrade that failed request authentication (advisory
 * GHSA-xvjp-7748-v88v). Mirrors {@link rejectUnknownSession}'s two client
 * shapes: a browser (has `Origin`, can't read a failed upgrade's HTTP status)
 * gets an accepted-then-closed handshake with {@link WS_CLOSE_UNAUTHORIZED};
 * a Node `ws` client gets the HTTP-stage `401`. This runs BEFORE any session
 * lookup and is independent of `Origin`, so a missing `Origin` cannot degrade
 * into an auth bypass.
 */
function rejectUnauthorized(
  req: http.IncomingMessage,
  socket: net.Socket,
  head: Buffer,
  wss: WebSocketServer,
): void {
  if (req.headers.origin) {
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.close(WS_CLOSE_UNAUTHORIZED, 'unauthorized');
    });
    return;
  }
  socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
  socket.destroy();
}

/**
 * Set up the WebSocket upgrade handler on the HTTP server.
 * Parses upgrade requests and routes them to the appropriate terminal session:
 * - Direct route: /ws/terminal/:id
 * - Workspace-scoped route: /workspace/:encodedPath/ws/terminal/:id
 *
 * `cloudServerUrl` is the server address of the tunnel's connected Codev Cloud registration, as
 * the tunnel client holds it (null when there is none): a terminal socket through the tunnel
 * without the key in the browser is admitted only from that server's `Origin` (#2403).
 */
export function setupUpgradeHandler(
  server: http.Server,
  wss: WebSocketServer,
  port: number,
  cloudServerUrl: () => string | null,
): void {
  server.on('upgrade', async (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
    const reqUrl = new URL(req.url || '/', `http://localhost:${port}`);

    // IDE prefix WebSocket forward (Issue #1668). Checked BEFORE the generic
    // decideWebSocketAuthorization gate below, which wants the `codev-key` SUBPROTOCOL
    // (or, on a terminal route, the tunnel's stamp and Codev Cloud's Origin, #2403)
    // that the IDE workbench's vanilla `?reconnectionToken=` sockets never offer.
    // Authorized instead by the forward seam (Host guard, then the tunnel-stamped
    // `codev-tower-key` header, then the local browser's `/ide` forward cookie
    // behind its cross-port Origin guard, Issue #1869) — the same whole-boundary
    // decision the HTTP forward uses, with no per-folder logic (§D2). Then
    // raw-piped to the local IDE server; Tower never parses the workbench's own
    // protocol.
    if (matchIdePrefix(reqUrl.pathname)) {
      const decision = decideForwardAuthorization(req);
      if (!decision.allowed) {
        // Path + reason only: never the Cookie header or any credential value.
        logTerminal('WARN', `IDE WS upgrade 401 ${reqUrl.pathname} — ${decision.reason}`);
        rejectUnauthorized(req, socket, head, wss);
        return;
      }
      await forwardIdeWebSocket(req, socket, head, logTerminal);
      return;
    }

    // Request authentication (advisory GHSA-xvjp-7748-v88v; #2403): decided at the
    // handshake, before any session lookup or PTY attach, for every WS route. A
    // missing Origin never admits: the Origin is only ever a further condition.
    const decision = decideWebSocketAuthorization(req, reqUrl.pathname, cloudServerUrl);
    if (!decision.allowed) {
      // Path + the check that failed, in fixed words: never a key or a header's value.
      logTerminal('WARN', `WS upgrade 401 ${reqUrl.pathname} — ${decision.reason}`);
      rejectUnauthorized(req, socket, head, wss);
      return;
    }

    // Phase 2: Handle /ws/terminal/:id routes directly
    const terminalMatch = reqUrl.pathname.match(ROOT_TERMINAL_SOCKET_ROUTE);
    if (terminalMatch) {
      const terminalId = terminalMatch[1];
      // #997: don't reject a terminal id as unknown while the startup reconcile
      // is still re-registering persistent sessions — wait for it to settle so a
      // client reconnecting to its preserved id (#991) isn't spuriously 404'd.
      // Fast-path the settled (normal post-startup) case to avoid per-upgrade overhead.
      if (!isStartupReconcileSettled()) await whenStartupReconcileSettled();
      const manager = getTerminalManager();
      const session = manager.getSession(terminalId);

      if (!session) {
        rejectUnknownSession(req, socket, head, wss);
        return;
      }

      // Spec 2245: the root route is the machine's. Its line channel takes lines only for the Machine Manager.
      wss.handleUpgrade(req, socket, head, (ws) => {
        handleTerminalWebSocket(ws, session, req, { kind: 'machine' }).catch((err) => {
          logTerminal('ERROR', `terminal WS handler failed for ${terminalId}: ${String(err)}`);
          ws.close();
        });
      });
      return;
    }

    // Spec 0110 Phase 3: Handle /ws/messages — message bus subscription
    if (reqUrl.pathname === '/ws/messages') {
      const projectFilter = reqUrl.searchParams.get('project') || undefined;

      wss.handleUpgrade(req, socket, head, (ws) => {
        addSubscriber(ws, projectFilter);

        ws.on('close', () => {
          removeSubscriber(ws);
        });

        ws.on('error', () => {
          removeSubscriber(ws);
        });
      });
      return;
    }

    // Phase 4 (Spec 0090): Handle workspace WebSocket routes directly
    // Route: /workspace/:encodedPath/ws/terminal/:terminalId
    if (!reqUrl.pathname.startsWith('/workspace/')) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const pathParts = reqUrl.pathname.split('/');
    // ['', 'workspace', base64urlPath, 'ws', 'terminal', terminalId]
    const encodedPath = pathParts[2];

    if (!encodedPath) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    // Decode Base64URL (RFC 4648) - NOT URL encoding
    // Wrap in try/catch to handle malformed Base64 input gracefully
    let workspacePath: string;
    try {
      workspacePath = decodeWorkspacePath(encodedPath);
      // Support both POSIX (/) and Windows (C:\) paths
      if (!workspacePath || (!workspacePath.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(workspacePath))) {
        throw new Error('Invalid workspace path');
      }
      // Normalize to resolve symlinks (e.g. /var/folders → /private/var/folders on macOS)
      workspacePath = normalizeWorkspacePath(workspacePath);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    // Check for terminal WebSocket route: /workspace/:path/ws/terminal/:id
    const wsMatch = reqUrl.pathname.match(WORKSPACE_TERMINAL_SOCKET_ROUTE);
    if (wsMatch) {
      const terminalId = wsMatch[1];
      // #997: same readiness gate as the direct route above — wait out the
      // startup reconcile window before treating an id as unknown.
      if (!isStartupReconcileSettled()) await whenStartupReconcileSettled();
      const manager = getTerminalManager();
      const session = manager.getSession(terminalId);

      if (!session) {
        rejectUnknownSession(req, socket, head, wss);
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        handleTerminalWebSocket(ws, session, req, { kind: 'workspace' }).catch((err) => {
          logTerminal('ERROR', `terminal WS handler failed for ${terminalId}: ${String(err)}`);
          ws.close();
        });
      });
      return;
    }

    // Unhandled WebSocket route
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
  });
}
