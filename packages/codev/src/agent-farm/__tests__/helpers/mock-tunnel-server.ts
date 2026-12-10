/**
 * Mock Tunnel Server for testing (Spec 0097 Phase 3, TICK-001)
 *
 * Lightweight WebSocket server that implements the codevos.ai tunnel protocol:
 * 1. Accepts WebSocket connections on /tunnel
 * 2. Waits for JSON auth message: { type: "auth", apiKey: "ctk_..." }
 * 3. Responds with { type: "auth_ok", towerId: "...", slug?, name? } or { type: "auth_error", reason: "..." }
 * 4. Converts WebSocket to duplex stream and runs H2 client over it
 *
 * TICK-001: Rewritten from TCP to WebSocket to match codevos.ai server.
 */

import http from 'node:http';
import http2 from 'node:http2';
import { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket, createWebSocketStream } from 'ws';

export interface MockTunnelServerOptions {
  /** API key to accept. If not set, accepts any key. */
  acceptKey?: string;
  /** Tower ID to return on successful auth */
  towerId?: string;
  /**
   * Slug and display name to return in `auth_ok`, as the cloud does since
   * codev-cloud#17. Unset, `auth_ok` carries only `towerId` (an older cloud).
   */
  slug?: string;
  name?: string;
  /**
   * Body for `POST /api/towers/register/redeem` (Issue #1871). Unset, the
   * endpoint answers 404. Request bodies are recorded in `redeemBodies`.
   */
  redeemResponse?: Record<string, unknown>;
  /** Force error response instead of OK */
  forceError?: 'invalid_api_key' | 'rate_limited' | 'internal_error' | 'invalid_auth_frame';
  /** Disconnect after auth (before H2) */
  disconnectAfterAuth?: boolean;
  /**
   * As the service does (issue #2180): a good sign-in closes every other open tunnel
   * connection with 4409 `displaced`, so two clients on one registration displace each other.
   */
  displaceOnSignIn?: boolean;
  /**
   * Offer per-message deflate on the WebSocket server (default off, matching
   * `ws`'s server default). Lets a test observe whether the tunnel client
   * negotiates compression on the shared tunnel (#1677).
   */
  perMessageDeflate?: boolean;
}

export interface MockRequestOptions {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface MockResponse {
  status: number;
  headers: Record<string, string | string[]>;
  body: string;
}

export class MockTunnelServer {
  private httpServer: http.Server;
  private wss: WebSocketServer;
  private options: MockTunnelServerOptions;
  private wsConnections: WebSocket[] = [];
  private h2Sessions: http2.ClientHttp2Session[] = [];
  port = 0;

  constructor(options: MockTunnelServerOptions = {}) {
    this.options = {
      towerId: 'test-tower-id',
      ...options,
    };
    // Create an HTTP server for the WebSocket upgrade and the registration redeem route
    this.httpServer = http.createServer((req, res) => {
      this.httpRequests.push(`${req.method} ${req.url}`);
      if (req.method === 'POST' && req.url === '/api/towers/register/redeem' && this.options.redeemResponse) {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          this.redeemBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(this.options.redeemResponse));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    this.wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: this.options.perMessageDeflate ?? false,
    });

    this.httpServer.on('upgrade', (req, socket, head) => {
      if (req.url === '/tunnel') {
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.handleConnection(ws);
        });
      } else {
        socket.destroy();
      }
    });
  }

  async start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.httpServer.listen(0, '127.0.0.1', () => {
        const addr = this.httpServer.address();
        if (addr && typeof addr !== 'string') {
          this.port = addr.port;
          resolve(this.port);
        } else {
          reject(new Error('Failed to get server address'));
        }
      });
      this.httpServer.on('error', reject);
    });
  }

  async stop(): Promise<void> {
    // Destroy all H2 sessions
    for (const session of this.h2Sessions) {
      if (!session.destroyed) session.destroy();
    }
    this.h2Sessions = [];

    // Close all WebSocket connections
    for (const ws of this.wsConnections) {
      if (ws.readyState !== WebSocket.CLOSED) ws.close();
    }
    this.wsConnections = [];

    return new Promise((resolve) => {
      this.wss.close(() => {
        this.httpServer.close(() => resolve());
      });
    });
  }

  /**
   * Send an HTTP request through the tunnel to the tower.
   * Uses the H2 client session established over the last connection.
   */
  async sendRequest(opts: MockRequestOptions): Promise<MockResponse> {
    const session = this.h2Sessions[this.h2Sessions.length - 1];
    if (!session || session.destroyed) {
      throw new Error('No active H2 session. Is the tunnel connected?');
    }

    return new Promise((resolve, reject) => {
      const h2Headers: Record<string, string> = {
        ':method': opts.method ?? 'GET',
        ':path': opts.path,
        ...(opts.headers ?? {}),
      };

      const req = session.request(h2Headers);
      let status = 0;
      const responseHeaders: Record<string, string | string[]> = {};
      const chunks: Buffer[] = [];

      req.on('response', (headers) => {
        status = headers[':status'] as number;
        for (const [key, value] of Object.entries(headers)) {
          if (!key.startsWith(':') && value !== undefined) {
            responseHeaders[key] = value as string | string[];
          }
        }
      });

      req.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });

      req.on('end', () => {
        resolve({
          status,
          headers: responseHeaders,
          body: Buffer.concat(chunks).toString('utf-8'),
        });
      });

      req.on('error', reject);

      if (opts.body) {
        req.write(opts.body);
      }
      req.end();
    });
  }

  /**
   * Send a WebSocket CONNECT request through the tunnel.
   * Returns the raw H2 stream for bidirectional communication.
   */
  sendConnect(path: string, extraHeaders?: Record<string, string>): http2.ClientHttp2Stream {
    const session = this.h2Sessions[this.h2Sessions.length - 1];
    if (!session || session.destroyed) {
      throw new Error('No active H2 session. Is the tunnel connected?');
    }

    return session.request({
      ':method': 'CONNECT',
      ':path': path,
      ':protocol': 'websocket',
      ...extraHeaders,
    });
  }

  /** Forcibly disconnect the tunnel (simulates network failure) */
  disconnectAll(): void {
    for (const ws of this.wsConnections) {
      if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
    }
    this.wsConnections = [];
    for (const session of this.h2Sessions) {
      if (!session.destroyed) session.destroy();
    }
    this.h2Sessions = [];
  }

  /** Close every open tunnel connection with a close code and reason, as the service does (issue #2180). */
  closeAll(code: number, reason: string): void {
    for (const ws of this.wsConnections) {
      if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
    }
  }

  /**
   * Stop reading every tunnel connection, as a service that hangs does (issue #2193): a close
   * frame sent to it is never answered.
   */
  stopAnswering(): void {
    for (const ws of this.wsConnections) {
      (ws as unknown as { _socket: { pause(): void } })._socket.pause();
    }
  }

  /** Every tunnel connection's close as the stand-in saw it (1006: no close frame), oldest first (issue #2193). */
  closes: Array<{ code: number; reason: string }> = [];

  /**
   * Change how later connections are answered, e.g. `{ acceptKey: 'none' }` to
   * reject every key as a cloud-side delete does, or a new `slug` for a rename.
   */
  configure(options: Partial<MockTunnelServerOptions>): void {
    this.options = { ...this.options, ...options };
  }

  /** Bodies received by the redeem endpoint, oldest first */
  redeemBodies: Array<Record<string, unknown>> = [];
  /** Every plain HTTP request (not the tunnel's upgrade), as `METHOD url`, oldest first. */
  httpRequests: string[] = [];
  /** API keys presented in auth messages, oldest first, successful or not */
  authKeys: string[] = [];

  /** Get the number of active H2 sessions */
  getActiveSessionCount(): number {
    return this.h2Sessions.filter((s) => !s.destroyed).length;
  }

  /** The most recent H2 client session (relay side), for inspecting the tower's advertised flow-control windows */
  getLatestH2Session(): http2.ClientHttp2Session | undefined {
    return this.h2Sessions[this.h2Sessions.length - 1];
  }

  /** WebSocket extensions the most recent tunnel connection negotiated (e.g. `permessage-deflate`) */
  getLatestNegotiatedExtensions(): string {
    const ws = this.wsConnections[this.wsConnections.length - 1];
    return ws ? ws.extensions : '';
  }

  private handleConnection(ws: WebSocket): void {
    this.wsConnections.push(ws);
    ws.on('close', (code: number, reason: Buffer) => this.closes.push({ code, reason: reason.toString() }));

    // Wait for auth message
    const onMessage = (data: WebSocket.RawData) => {
      ws.removeListener('message', onMessage);

      let msg: { type?: string; apiKey?: string };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        ws.send(JSON.stringify({ type: 'auth_error', reason: 'invalid_json' }));
        ws.close();
        return;
      }

      if (msg.type !== 'auth' || !msg.apiKey) {
        ws.send(JSON.stringify({ type: 'auth_error', reason: 'invalid_auth_message' }));
        ws.close();
        return;
      }

      this.handleAuth(ws, msg.apiKey);
    };

    ws.on('message', onMessage);
    ws.on('error', () => {
      // Ignore connection errors in tests
    });
  }

  private handleAuth(ws: WebSocket, apiKey: string): void {
    this.authKeys.push(apiKey);
    // Check forced error
    if (this.options.forceError) {
      ws.send(JSON.stringify({ type: 'auth_error', reason: this.options.forceError }));
      if (this.options.forceError !== 'rate_limited') {
        ws.close();
      }
      return;
    }

    // Check API key
    if (this.options.acceptKey && apiKey !== this.options.acceptKey) {
      ws.send(JSON.stringify({ type: 'auth_error', reason: 'invalid_api_key' }));
      ws.close();
      return;
    }

    // Auth success
    if (this.options.displaceOnSignIn) {
      for (const other of this.wsConnections) {
        if (other !== ws && other.readyState === WebSocket.OPEN) other.close(4409, 'displaced');
      }
    }
    ws.send(JSON.stringify({
      type: 'auth_ok',
      towerId: this.options.towerId,
      ...(this.options.slug !== undefined ? { slug: this.options.slug } : {}),
      ...(this.options.name !== undefined ? { name: this.options.name } : {}),
    }));

    if (this.options.disconnectAfterAuth) {
      ws.close();
      return;
    }

    // Convert WebSocket to duplex stream and start H2 client
    this.startH2Client(ws);
  }

  private startH2Client(ws: WebSocket): void {
    const wsStream = createWebSocketStream(ws);

    // Start H2 client over the WebSocket stream
    // Enable extended CONNECT protocol (RFC 8441) for WebSocket proxying
    const h2Session = http2.connect('http://localhost', {
      createConnection: () => wsStream as unknown as Duplex,
      settings: { enableConnectProtocol: true },
    });

    h2Session.on('error', () => {
      // Ignore H2 errors in tests
    });

    // Torn down in the WebSocket's own 'close' event, as TunnelClient does (issue #2161): a
    // session left alive past it writes into a socket Node has already auto-ended at EOF.
    ws.on('close', () => {
      if (!h2Session.destroyed) h2Session.destroy();
      wsStream.destroy();
    });

    this.h2Sessions.push(h2Session);
  }
}
