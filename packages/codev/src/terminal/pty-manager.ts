/**
 * Terminal Manager: manages PTY sessions lifecycle, REST API routes,
 * and WebSocket connections.
 */

import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { PtySession } from './pty-session.js';
import type { PtySessionConfig, PtySessionInfo } from './pty-session.js';
import { decodeFrame, encodeControl, encodeData } from './ws-protocol.js';
import { attachWithReplay } from './attach-replay.js';
import { defaultSessionOptions, DEFAULT_DISK_LOG_MAX_BYTES } from './index.js';
import { commandLaunch } from '../lib/platform/command-launch.js';

export interface TerminalManagerConfig {
  workspaceRoot: string;
  logDir?: string; // Default: <workspaceRoot>/.agent-farm/logs
  maxSessions?: number; // Default: 50
  ringBufferLines?: number;
  diskLogEnabled?: boolean;
  diskLogMaxBytes?: number;
  reconnectTimeoutMs?: number;
}

export interface CreateTerminalRequest {
  command?: string;
  args?: string[];
  cols?: number;
  rows?: number;
  cwd?: string;
  env?: Record<string, string>;
  label?: string;
}

interface ErrorResponse {
  error: string;
  message: string;
  details?: unknown;
}

export class TerminalManager {
  private sessions: Map<string, PtySession> = new Map();
  /** Teardowns that have not yet signalled, removed sessions' included (#1813). */
  private readonly pendingTeardowns = new Set<Promise<void>>();
  private wss: WebSocketServer | null = null;
  private readonly config: Required<TerminalManagerConfig>;
  /** Spec 2093 (R4): told of each live-client input chunk, with its session's id. */
  private liveInputListener: ((sessionId: string) => void) | null = null;

  constructor(config: TerminalManagerConfig) {
    this.config = {
      workspaceRoot: config.workspaceRoot,
      logDir: config.logDir ?? path.join(config.workspaceRoot, '.agent-farm', 'logs'),
      maxSessions: config.maxSessions ?? 50,
      ringBufferLines: config.ringBufferLines ?? 1000,
      diskLogEnabled: config.diskLogEnabled ?? true,
      diskLogMaxBytes: config.diskLogMaxBytes ?? DEFAULT_DISK_LOG_MAX_BYTES,
      reconnectTimeoutMs: config.reconnectTimeoutMs ?? 300_000,
    };
  }

  /**
   * Spec 2093 (R4): the listener told of each chunk a live terminal client sends to any of this
   * manager's sessions (more than terminal replies), with the session's id; null to stop. Every
   * session reads the listener when the input arrives, so sessions made before it was set are
   * covered too. A listener that throws never stops the keystroke.
   */
  setLiveInputListener(listener: ((sessionId: string) => void) | null): void {
    this.liveInputListener = listener;
  }

  /** The `onLiveInput` each session is made with: it calls the manager's current listener. */
  private liveInputFor(id: string): () => void {
    return () => {
      try {
        this.liveInputListener?.(id);
      } catch (err) {
        console.error(`[terminal] live-input listener failed: ${(err as Error).message}`);
      }
    };
  }

  /** Create a new PTY session. */
  async createSession(req: CreateTerminalRequest): Promise<PtySessionInfo> {
    if (this.sessions.size >= this.config.maxSessions) {
      throw new ManagerError('MAX_SESSIONS', `Maximum ${this.config.maxSessions} sessions reached`);
    }

    const id = randomUUID();
    // The terminal's program and base environment: `$SHELL` and a POSIX base env
    // (`/tmp` HOME fallback included), or Windows PowerShell and the Windows base
    // variables (Spec 1658).
    const { shell, baseEnv } = commandLaunch().terminalProfile(req.command);

    const defaults = defaultSessionOptions();
    const sessionConfig: PtySessionConfig = {
      id,
      command: shell,
      args: req.args ?? [],
      cols: req.cols ?? defaults.cols,
      rows: req.rows ?? defaults.rows,
      cwd: req.cwd ?? this.config.workspaceRoot,
      env: { ...baseEnv, ...req.env },
      label: req.label ?? `terminal-${id.slice(0, 8)}`,
      logDir: this.config.logDir,
      ringBufferLines: this.config.ringBufferLines,
      diskLogEnabled: this.config.diskLogEnabled,
      diskLogMaxBytes: this.config.diskLogMaxBytes,
      reconnectTimeoutMs: this.config.reconnectTimeoutMs,
      onLiveInput: this.liveInputFor(id),
    };

    const session = new PtySession(sessionConfig);

    session.on('exit', () => {
      // Keep session around briefly for status queries, then clean up
      setTimeout(() => {
        this.sessions.delete(id);
      }, 30_000);
    });

    session.on('timeout', () => {
      this.sessions.delete(id);
    });

    await session.spawn();
    this.sessions.set(id, session);

    return session.info;
  }

  /**
   * Create a PtySession without spawning a process.
   * Used for shellper-backed sessions where attachShellper() will be called
   * instead of spawn().
   *
   * `opts.id` lets a caller **reuse** an existing session id instead of minting
   * a fresh one. Reconnect-after-restart passes the persisted id so a terminal
   * keeps its identity across a Tower restart (#991): the client's WebSocket url
   * (`/ws/terminal/<id>`) stays valid, so the existing reconnect machinery
   * re-attaches transparently rather than hitting a dead id. At startup reconcile
   * the in-memory sessions map is empty so reuse can't collide; on the *live*
   * on-the-fly reconnect path (callers guard on a missing session) it normally
   * can't either, but if an entry already exists under this id we tear it down
   * first (Issue #1047 Fix E) so a replaced session can't keep firing listeners
   * on the surviving shellper client.
   */
  createSessionRaw(opts: { label: string; cwd: string; id?: string; command?: string; args?: string[] }): PtySessionInfo {
    if (this.sessions.size >= this.config.maxSessions) {
      throw new ManagerError('MAX_SESSIONS', `Maximum ${this.config.maxSessions} sessions reached`);
    }

    const id = opts.id ?? randomUUID();
    const existing = this.sessions.get(id);
    if (existing) {
      // Defensive teardown before overwrite: detach the old session from its
      // shellper client so its data/exit/close listeners stop processing on
      // the client we're about to re-attach to a fresh session.
      existing.detachShellper();
    }
    const { cols, rows } = defaultSessionOptions();
    const sessionConfig: PtySessionConfig = {
      id,
      // Spec 1313: the launch command is the render-gate identity seam — it maps
      // the session to its classifier profile (claude/codex) so `afx send` can
      // deliver. Threaded from the creation/reconnect sites for shellper-backed
      // agent sessions; '' for sessions without a known agent (plain shells).
      // `args` is CREATION-ONLY *here*: it is NOT persisted on the session row and
      // is NOT read by `resolveProfile` today. Since PIR #1475 a reconnected
      // shellper-backed session no longer gets `[]` — `PtySession.launchArgs` reads
      // through to the argv the shellper reports in its WELCOME frame, which is
      // real across reconnects and SPAWN relaunches. The rule still stands for this
      // config value: do not make args a resolution input (e.g. to support
      // `env codex` / `npx claude`) on the strength of what is threaded in here, or
      // fresh and post-restart sessions will classify differently. WELCOME
      // hydration — not this field — is the seam that can satisfy that invariant.
      command: opts.command ?? '',
      args: opts.args ?? [],
      cols,
      rows,
      cwd: opts.cwd,
      env: {},
      label: opts.label,
      logDir: this.config.logDir,
      ringBufferLines: this.config.ringBufferLines,
      diskLogEnabled: this.config.diskLogEnabled,
      diskLogMaxBytes: this.config.diskLogMaxBytes,
      reconnectTimeoutMs: this.config.reconnectTimeoutMs,
      onLiveInput: this.liveInputFor(id),
    };

    const session = new PtySession(sessionConfig);

    session.on('exit', () => {
      setTimeout(() => {
        this.sessions.delete(id);
      }, 30_000);
    });

    session.on('timeout', () => {
      this.sessions.delete(id);
    });

    this.sessions.set(id, session);
    return session.info;
  }

  /** How many terminals this manager holds at most; one that has ended counts until it is dropped. */
  get maxSessions(): number {
    return this.config.maxSessions;
  }

  /**
   * Whether a new terminal would be refused (Spec 2225: asked before anything is started).
   * `uncounted` is terminals the caller knows of that this manager does not hold.
   */
  atLimit(uncounted = 0): boolean {
    return this.sessions.size + uncounted >= this.config.maxSessions;
  }

  /** List all sessions. */
  listSessions(): PtySessionInfo[] {
    return Array.from(this.sessions.values()).map(s => s.info);
  }

  /**
   * Snapshot of each session's ring-buffer partial size and client count
   * (Issue #1047 observability). The partial is unbounded (kept whole for
   * faithful replay); a large, growing partial flags a no-newline full-screen
   * TUI stream, so this surfaces memory growth if it ever becomes a concern.
   */
  inspectPartials(): Array<{ id: string; label: string; partialBytes: number; clients: number }> {
    return Array.from(this.sessions.values()).map(s => ({
      id: s.id,
      label: s.label,
      partialBytes: s.partialBytes,
      clients: s.clientCount,
    }));
  }

  /** Get a session by ID. */
  getSession(id: string): PtySession | undefined {
    return this.sessions.get(id);
  }

  /**
   * Find the session backed by the given SessionManager session id (#1198).
   * Adopted sessions are keyed by terminal id in both maps, so the direct
   * lookup hits; freshly created sessions use a separate shellper UUID, which
   * PtySession records at attach time.
   */
  findByShellperSessionId(shellperSessionId: string): PtySession | undefined {
    const byId = this.sessions.get(shellperSessionId);
    if (byId) return byId;
    for (const session of this.sessions.values()) {
      if (session.shellperSessionId === shellperSessionId) return session;
    }
    return undefined;
  }

  /**
   * Kill and remove a session: it leaves the map at once. Resolves once its teardown has
   * signalled, which reads the process table first (#1813) and is bounded as that read is; false
   * when there is no such session.
   */
  async killSession(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session) return false;
    const teardown = this.track(session.kill());
    this.sessions.delete(id);
    await teardown;
    return true;
  }

  /** A teardown still signalling, kept until it has, so a shutdown right after a stop waits for it. */
  private track(teardown: Promise<void>): Promise<void> {
    const pending = teardown.finally(() => this.pendingTeardowns.delete(pending));
    this.pendingTeardowns.add(pending);
    return pending;
  }

  /**
   * Resize a session. Returns its info, or `null` when the resize did not happen.
   *
   * `null` now covers two cases (Issue #1482): no such session, and a session whose resize was
   * DROPPED — a dead shellper socket, or no live process. Both are "the geometry you asked for
   * is not the geometry in effect", and returning `session.info` for the second would hand the
   * caller back dimensions the process never adopted, which is exactly the false belief this
   * issue exists to remove. Callers distinguish the two by whether the session exists, if they
   * need to; the REST route's message does.
   */
  resizeSession(id: string, cols: number, rows: number): PtySessionInfo | null {
    const session = this.sessions.get(id);
    if (!session) return null;
    if (!session.resize(cols, rows)) return null;
    return session.info;
  }

  /** Get output lines from ring buffer. */
  getOutput(id: string, lines?: number, offset?: number): { lines: string[]; total: number; hasMore: boolean } | null {
    const session = this.sessions.get(id);
    if (!session) return null;
    const all = session.ringBuffer.getAll();
    const start = offset ?? 0;
    const count = lines ?? 100;
    const sliced = all.slice(start, start + count);
    return {
      lines: sliced,
      total: all.length,
      hasMore: start + count < all.length,
    };
  }

  /** Attach WebSocket server to an HTTP server for terminal/:id routes. */
  attachWebSocket(server: http.Server): void {
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      const match = url.pathname.match(/^\/ws\/terminal\/([^/]+)$/);

      if (!match) {
        // Not a terminal WebSocket — let other handlers deal with it
        return;
      }

      const sessionId = match[1];
      const session = this.sessions.get(sessionId);

      if (!session) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.handleTerminalConnection(ws, session, req).catch(() => {
          ws.close();
        });
      });
    });
  }

  // Async since PIR #1354 (snapshot replay awaits the mirror's parser flush);
  // handlers are registered before the await so input works during the flush.
  private async handleTerminalConnection(ws: WebSocket, session: PtySession, req: http.IncomingMessage): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const resumeSeq = req.headers['x-session-resume'];

    // Create a client adapter
    const client = {
      send: (data: Buffer | string) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(typeof data === 'string' ? encodeData(data) : encodeData(data));
        }
      },
    };

    // Handle incoming messages from client
    ws.on('message', (rawData: Buffer) => {
      try {
        const frame = decodeFrame(Buffer.from(rawData));
        if (frame.type === 'data') {
          // Route through the shared input chokepoint so this path tracks composing/
          // submit like the Tower WS handler does (Spec 1313 Phase 5 — previously this
          // path skipped composing, so Enter here never fired the submit trigger).
          session.handleUserInput(frame.data.toString('utf-8'));
        } else if (frame.type === 'control') {
          this.handleControlMessage(session, ws, frame.message);
        }
      } catch {
        // If decode fails, treat as raw data (for simpler clients)
        session.handleUserInput(rawData.toString('utf-8'));
      }
    });

    ws.on('close', () => {
      session.detach(client);
    });

    ws.on('error', () => {
      session.detach(client);
    });

    // Attach and compute the replay payload: O(screen) snapshot or raw ring
    // lines (delta resume / fallback) — same routing as the Tower WS handler.
    let sinceSeq: number | null = null;
    if (resumeSeq && typeof resumeSeq === 'string') {
      sinceSeq = parseInt(resumeSeq, 10);
    }
    // Forward only WARN lines to the console: those are the AC-4 desync
    // detection signal (replay-snapshot-fallback), which must not be silently
    // dropped on the standalone path; INFO here is routine per-attach chatter.
    const replay = await attachWithReplay(session, client, sinceSeq, (level, msg) => {
      if (level === 'WARN') console.warn(`[terminal] ${msg}`);
    });

    if (ws.readyState !== WebSocket.OPEN) {
      // Closed while the snapshot flushed — undo the attach registration.
      session.detach(client);
      return;
    }

    let replayData = '';
    if (replay.kind === 'snapshot') {
      replayData = replay.data;
    } else if (replay.lines.length > 0) {
      replayData = replay.lines.join('\n');
    }
    if (replayData.length > 0) {
      ws.send(encodeData(replayData));
    }
    // The replay has ended, empty or not (Issue #2119) — as the Tower WS handler sends it.
    ws.send(encodeControl({ type: 'replay-complete', payload: { repaint: replay.repaint } }));
  }

  private handleControlMessage(
    session: PtySession,
    ws: WebSocket,
    msg: { type: string; payload: Record<string, unknown> },
  ): void {
    switch (msg.type) {
      case 'resize': {
        const cols = msg.payload.cols as number;
        const rows = msg.payload.rows as number;
        if (typeof cols === 'number' && typeof rows === 'number') {
          // Issue #1482: a dropped resize leaves Tower and the process disagreeing about the
          // geometry, and the render gate classifies at the geometry Tower believes — so this
          // is a diagnosable event, not a silent no-op.
          if (!session.resize(cols, rows)) {
            console.warn(
              `[pty-manager] resize dropped for session ${session.id}: ${cols}x${rows} not applied ` +
                `(no live process or dropped shellper write) — dimensions unchanged`,
            );
          }
        }
        break;
      }
      case 'ping':
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(encodeControl({ type: 'pong', payload: {} }));
        }
        break;
    }
  }

  /** Handle REST API requests. Returns true if handled. */
  handleRequest(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const method = req.method ?? 'GET';

    // POST /api/terminals
    if (method === 'POST' && url.pathname === '/api/terminals') {
      this.handleCreateTerminal(req, res);
      return true;
    }

    // GET /api/terminals
    if (method === 'GET' && url.pathname === '/api/terminals') {
      this.sendJson(res, 200, { terminals: this.listSessions() });
      return true;
    }

    // Routes with :id
    const idMatch = url.pathname.match(/^\/api\/terminals\/([^/]+)(\/.*)?$/);
    if (!idMatch) return false;

    const id = idMatch[1];
    const subpath = idMatch[2] ?? '';

    // GET /api/terminals/:id
    if (method === 'GET' && subpath === '') {
      const session = this.sessions.get(id);
      if (!session) {
        this.sendError(res, 404, 'NOT_FOUND', `Session ${id} not found`);
        return true;
      }
      this.sendJson(res, 200, session.info);
      return true;
    }

    // DELETE /api/terminals/:id — answered once the teardown has signalled (#1813)
    if (method === 'DELETE' && subpath === '') {
      void this.killSession(id).then((found) => {
        if (!found) {
          this.sendError(res, 404, 'NOT_FOUND', `Session ${id} not found`);
          return;
        }
        res.writeHead(204);
        res.end();
      });
      return true;
    }

    // POST /api/terminals/:id/resize
    if (method === 'POST' && subpath === '/resize') {
      this.handleResize(req, res, id);
      return true;
    }

    // GET /api/terminals/:id/output
    if (method === 'GET' && subpath === '/output') {
      const output = this.getOutput(
        id,
        parseInt(url.searchParams.get('lines') ?? '100', 10),
        parseInt(url.searchParams.get('offset') ?? '0', 10),
      );
      if (!output) {
        this.sendError(res, 404, 'NOT_FOUND', `Session ${id} not found`);
        return true;
      }
      this.sendJson(res, 200, output);
      return true;
    }

    return false;
  }

  private async handleCreateTerminal(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const body = await readJsonBody(req);
      const info = await this.createSession(body as CreateTerminalRequest);
      const response = {
        ...info,
        wsPath: `/ws/terminal/${info.id}`,
      };
      this.sendJson(res, 201, response);
    } catch (err) {
      if (err instanceof ManagerError) {
        this.sendError(res, err.code === 'MAX_SESSIONS' ? 503 : 400, err.code, err.message);
      } else {
        this.sendError(res, 500, 'INTERNAL_ERROR', (err as Error).message);
      }
    }
  }

  private async handleResize(req: http.IncomingMessage, res: http.ServerResponse, id: string): Promise<void> {
    try {
      const body = await readJsonBody(req) as { cols?: number; rows?: number };
      if (typeof body.cols !== 'number' || typeof body.rows !== 'number') {
        this.sendError(res, 400, 'INVALID_PARAMS', 'cols and rows must be numbers');
        return;
      }
      const info = this.resizeSession(id, body.cols, body.rows);
      if (!info) {
        // Issue #1482: separate "no such session" from "the session exists but the resize did
        // not reach its process". Answering 404 for the second would tell the caller the
        // terminal is gone when it is very much alive — and, worse, the old code answered 200
        // with the requested dimensions echoed back, which is how a divergence became invisible.
        if (!this.getSession(id)) {
          this.sendError(res, 404, 'NOT_FOUND', `Session ${id} not found`);
        } else {
          this.sendError(
            res,
            409,
            'RESIZE_DROPPED',
            `Session ${id} did not accept the resize (no live process or dropped shellper write); dimensions unchanged`,
          );
        }
        return;
      }
      this.sendJson(res, 200, info);
    } catch {
      this.sendError(res, 400, 'INVALID_PARAMS', 'Invalid JSON body');
    }
  }

  private sendJson(res: http.ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  private sendError(res: http.ServerResponse, status: number, code: string, message: string): void {
    this.sendJson(res, status, { error: code, message } as ErrorResponse);
  }

  /**
   * Kill all sessions and clean up. Resolves once each local session's teardown has signalled:
   * it reads the process table first (#1813), so Tower awaits it before exiting.
   */
  shutdown(): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.shellperBacked) {
        // Shellper-backed sessions survive Tower restart. Detach listeners
        // so that SessionManager.shutdown() disconnecting the client doesn't
        // cascade into exit events and SQLite row deletion.
        session.detachShellper();
        continue;
      }
      this.track(session.kill());
    }
    this.sessions.clear();
    if (this.wss) {
      this.wss.close();
    }
    // Every teardown still signalling, a stopped session's included.
    return Promise.all([...this.pendingTeardowns]).then(() => {});
  }
}

class ManagerError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'ManagerError';
  }
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body.length > 0 ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}
