/**
 * Issue #2403, end to end: a terminal's socket through the REAL `TunnelClient` into Tower's REAL
 * upgrade handler (`setupUpgradeHandler`, the real `decideWebSocketAuthorization`), admitted by the
 * tunnel's stamp and the Codev Cloud page's Origin, without the key in the browser.
 *
 * The cloud side is the mock tunnel server: an HTTP/2 CONNECT carries the browser's headers, as
 * Codev Cloud does. The registered server is that mock, a local cloud on http://localhost:<port>,
 * stored with a path, and Tower reads it from the connected tunnel client.
 * The terminal is a stub session that echoes what is typed, as a PTY does.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'node:http';
import type http2 from 'node:http2';
import { WebSocketServer, WebSocket } from 'ws';
import { WS_MARKER_PROTOCOL, WS_KEY_PROTOCOL_PREFIX } from '@cluesmith/codev-types';
import { MockTunnelServer } from './helpers/mock-tunnel-server.js';
import { SizeHolder } from '../../terminal/size-holder.js';

const KEY = 'c'.repeat(64);
/** The key of another of the person's Towers, which a page on Codev Cloud's origin can hold. */
const OTHER_TOWER_KEY = 'd'.repeat(64);

const { logLines, sessions } = vi.hoisted(() => ({ logLines: [] as string[], sessions: new Map<string, unknown>() }));

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => KEY),
  readLocalKey: vi.fn(() => KEY),
}));

vi.mock('../servers/tower-terminals.js', () => ({
  getTerminalManager: () => ({ getSession: (id: string) => sessions.get(id) }),
  getWorkspaceTerminals: () => new Map(),
  isStartupReconcileSettled: () => true,
  whenStartupReconcileSettled: () => Promise.resolve(),
  logTerminal: (level: string, message: string) => {
    logLines.push(`${level} ${message}`);
  },
}));

vi.mock('../servers/tower-utils.js', () => ({ normalizeWorkspacePath: (p: string) => p }));

import { TunnelClient } from '../lib/tunnel-client.js';
import { setupUpgradeHandler } from '../servers/tower-websocket.js';
import { resetExpectedKeyCache, selectWsSubprotocol } from '../utils/server-utils.js';
import { WS_CLOSE_UNAUTHORIZED } from '../lib/reconnect-backoff.js';
import { ensureLocalKey } from '@cluesmith/codev-core/auth';

const ROOT_TERMINAL = '/ws/terminal/term-1';
const WORKSPACE_TERMINAL = `/workspace/${Buffer.from('/Users/me/proj').toString('base64url')}/ws/terminal/term-1`;

/** A terminal that echoes what is typed into it, as a PTY in cooked mode does. */
function echoingTerminal(): { session: any; typed: string[] } {
  const typed: string[] = [];
  const clients: Array<{ send: (data: Buffer | string) => void }> = [];
  const session: any = {
    id: 'term-1',
    attach: (client: { send: (data: Buffer | string) => void }) => {
      clients.push(client);
      return [];
    },
    attachResume: () => [],
    addClient: () => {},
    detach: () => {},
    handleUserInput: (text: string) => {
      typed.push(text);
      for (const client of clients) client.send(`echo:${text}`);
    },
    ringBuffer: { currentSeq: 0 },
    screenBufferType: null,
    bytesWritten: 0,
    replaySnapshot: async () => ({ ok: false, reason: 'no-mirror' }),
    cols: 80,
    rows: 24,
    requestRedraw: async () => 'drew',
    screenRebuilt: false,
    pendingSize: null,
    resize: (cols: number, rows: number) => {
      session.cols = cols;
      session.rows = rows;
      return true;
    },
  };
  Object.defineProperty(session, 'settledSize', { get: () => ({ cols: session.cols, rows: session.rows }) });
  session.sizes = new SizeHolder(session, { log: () => {} });
  return { session, typed };
}

// ----------------------------------------------------------------------------
// A WebSocket client over the CONNECT stream: what the browser's socket is, past the cloud edge.
// ----------------------------------------------------------------------------

type ServerFrame = { opcode: number; payload: Buffer };

/** Read the server's (unmasked) frames off the stream as they arrive. */
function frameReader(stream: http2.ClientHttp2Stream): { frames: ServerFrame[] } {
  const frames: ServerFrame[] = [];
  let buffered = Buffer.alloc(0);
  stream.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      if (buffered.length < 2) return;
      const opcode = buffered[0] & 0x0f;
      let length = buffered[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffered.length < 10) return;
        length = Number(buffered.readBigUInt64BE(2));
        offset = 10;
      }
      if (buffered.length < offset + length) return;
      frames.push({ opcode, payload: buffered.subarray(offset, offset + length) });
      buffered = buffered.subarray(offset + length);
    }
  });
  return { frames };
}

/** A masked binary frame from the client: a data frame (0x01) of the terminal protocol, carrying `text`. */
function typedFrame(text: string): Buffer {
  const payload = Buffer.concat([Buffer.from([0x01]), Buffer.from(text, 'utf8')]);
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const masked = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]));
  return Buffer.concat([Buffer.from([0x82, 0x80 | payload.length]), mask, masked]);
}

const isData = (frame: ServerFrame, text: string): boolean =>
  frame.opcode === 0x2 && frame.payload[0] === 0x01 && frame.payload.subarray(1).toString('utf8') === text;
const closeCode = (frames: ServerFrame[]): number | null => {
  const close = frames.find((f) => f.opcode === 0x8);
  return close ? close.payload.readUInt16BE(0) : null;
};

async function waitFor(fn: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(addr && typeof addr !== 'string' ? addr.port : 0);
    });
  });
}

let mock: MockTunnelServer;
let client: TunnelClient;
let tower: http.Server;
let towerWss: WebSocketServer;
let towerPort: number;
let cloudOrigin: string;
let seen: http.IncomingHttpHeaders[] = [];
let terminal: ReturnType<typeof echoingTerminal>;

beforeAll(async () => {
  resetExpectedKeyCache();
  tower = http.createServer((_req, res) => res.end());
  towerWss = new WebSocketServer({ noServer: true, handleProtocols: (protocols: Set<string>) => selectWsSubprotocol(protocols) });
  towerPort = await listen(tower);
  // Every upgrade Tower is asked for, as it arrives: registered before the handler, so it sees all.
  tower.on('upgrade', (req: http.IncomingMessage) => seen.push(req.headers));

  mock = new MockTunnelServer();
  const cloudPort = await mock.start();
  cloudOrigin = `http://localhost:${cloudPort}`;
  // The stored address as `cloud-config.json` may hold it: with a path. Tower reads it from the
  // tunnel client, as `connectedCloudServerUrl` does.
  client = new TunnelClient({ serverUrl: `${cloudOrigin}/towers/abc`, apiKey: 'ctk_test_key', towerId: '', localPort: towerPort });
  expect(client.connectedServerUrl()).toBeNull();
  setupUpgradeHandler(tower, towerWss, towerPort, () => client.connectedServerUrl());
  client.connect();
  await waitFor(() => client.getState() === 'connected', 'the tunnel to connect');
});

afterAll(async () => {
  client.disconnect();
  await mock.stop();
  towerWss.close();
  await new Promise<void>((resolve) => tower.close(() => resolve()));
});

beforeEach(() => {
  resetExpectedKeyCache();
  (ensureLocalKey as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => KEY);
  logLines.length = 0;
  seen = [];
  terminal = echoingTerminal();
  sessions.clear();
  sessions.set('term-1', terminal.session);
});

type Opened = { status: number; stream: http2.ClientHttp2Stream; frames: ServerFrame[] };

/** Open a terminal's socket through the tunnel, as Codev Cloud forwards the browser's. */
async function throughTunnel(path: string, headers: Record<string, string>): Promise<Opened> {
  const stream = mock.sendConnect(path, headers);
  const { frames } = frameReader(stream);
  const status = await new Promise<number>((resolve, reject) => {
    stream.on('response', (h) => resolve(Number(h[':status'])));
    stream.on('error', reject);
    setTimeout(() => reject(new Error('CONNECT timeout')), 5000);
  });
  return { status, stream, frames };
}

/** Admitted: the replay has ended, so the terminal is attached and the socket is live. */
async function expectAdmitted(opened: Opened): Promise<void> {
  expect(opened.status).toBe(200);
  await waitFor(() => opened.frames.some((f) => f.opcode === 0x2 && f.payload.toString('utf8').includes('replay-complete')), 'the replay to end');
  expect(closeCode(opened.frames)).toBeNull();
}

/** Refused as a browser is: the upgrade accepted, then closed with the unauthorized code; or, with no Origin, a 401. */
async function expectRefused(opened: Opened): Promise<void> {
  if (opened.status === 401) return;
  expect(opened.status).toBe(200);
  await waitFor(() => closeCode(opened.frames) !== null, 'the close frame');
  expect(closeCode(opened.frames)).toBe(WS_CLOSE_UNAUTHORIZED);
  expect(opened.frames.some((f) => f.opcode === 0x2)).toBe(false);
}

const keyOffer = (key: string): string => `${WS_MARKER_PROTOCOL}, ${WS_KEY_PROTOCOL_PREFIX}${key}`;
const refusals = (): string[] => logLines.filter((l) => l.includes('WS upgrade 401'));

describe('a terminal socket through the tunnel without the key in the browser (#2403)', () => {
  it.each([ROOT_TERMINAL, WORKSPACE_TERMINAL])('is admitted on %s with the registered server\'s Origin and no key offered; the terminal works over it', async (path) => {
    const opened = await throughTunnel(path, { origin: cloudOrigin, 'sec-websocket-protocol': WS_MARKER_PROTOCOL });
    await expectAdmitted(opened);
    // Output arrives, and typed input reaches the terminal.
    opened.stream.write(typedFrame('ls\r'));
    await waitFor(() => opened.frames.some((f) => isData(f, 'echo:ls\r')), 'the echo of what was typed');
    expect(terminal.typed).toEqual(['ls\r']);
    expect(refusals()).toEqual([]);
    opened.stream.destroy();
  });

  it("is admitted with another Tower's key offered and everything else right", async () => {
    const opened = await throughTunnel(ROOT_TERMINAL, { origin: cloudOrigin, 'sec-websocket-protocol': keyOffer(OTHER_TOWER_KEY) });
    await expectAdmitted(opened);
    opened.stream.destroy();
  });

  it("is refused with another Tower's key offered when the Origin is wrong", async () => {
    const opened = await throughTunnel(ROOT_TERMINAL, { origin: 'https://attacker.example', 'sec-websocket-protocol': keyOffer(OTHER_TOWER_KEY) });
    await expectRefused(opened);
    expect(refusals()).toEqual([`WARN WS upgrade 401 ${ROOT_TERMINAL} — Origin is not the registered Codev Cloud server`]);
    opened.stream.destroy();
  });

  it.each([
    ['another host', () => 'https://attacker.example'],
    ['another scheme', (port: string) => `https://localhost:${port}`],
    ['another port', (port: string) => `http://localhost:${Number(port) + 1}`],
    ['another host name of the same service', (port: string) => `http://127.0.0.1:${port}`],
  ])('is refused with %s as its Origin, in the words for a different Origin, never a bad key', async (_name, originFor) => {
    const opened = await throughTunnel(WORKSPACE_TERMINAL, { origin: originFor(new URL(cloudOrigin).port) });
    await expectRefused(opened);
    expect(refusals()).toEqual([`WARN WS upgrade 401 ${WORKSPACE_TERMINAL} — Origin is not the registered Codev Cloud server`]);
    opened.stream.destroy();
  });

  it('is refused with no Origin (a cloud that does not pass it on), in its own words', async () => {
    const opened = await throughTunnel(ROOT_TERMINAL, {});
    expect(opened.status).toBe(401);
    expect(refusals()).toEqual([`WARN WS upgrade 401 ${ROOT_TERMINAL} — Origin missing`]);
    opened.stream.destroy();
  });

  it("is refused on /ws/messages, which keeps today's rule", async () => {
    const opened = await throughTunnel('/ws/messages', { origin: cloudOrigin });
    await expectRefused(opened);
    expect(refusals()).toEqual(['WARN WS upgrade 401 /ws/messages — no key offered']);
    opened.stream.destroy();
  });

  it('logs no key, and no header value, on any refusal', async () => {
    for (const headers of [{ origin: 'https://attacker.example', 'sec-websocket-protocol': keyOffer(OTHER_TOWER_KEY) }, {}]) {
      const opened = await throughTunnel(ROOT_TERMINAL, headers);
      await expectRefused(opened);
      opened.stream.destroy();
    }
    expect(refusals()).toHaveLength(2);
    for (const line of logLines) {
      for (const value of [KEY, OTHER_TOWER_KEY, 'attacker.example', 'localhost:']) expect(line).not.toContain(value);
    }
  });

  it("still opens Tower's own page's terminals, which offer the key", async () => {
    for (const headers of [{ origin: cloudOrigin, 'sec-websocket-protocol': keyOffer(KEY) }, { origin: 'https://tower.example', 'sec-websocket-protocol': keyOffer(KEY) }]) {
      const opened = await throughTunnel(ROOT_TERMINAL, headers);
      await expectAdmitted(opened);
      opened.stream.destroy();
    }
  });

  it('drops a forged marker and a forged key sent through the tunnel, and stamps its own', async () => {
    const opened = await throughTunnel(ROOT_TERMINAL, {
      origin: cloudOrigin,
      'x-codev-tunnel-proxy': 'forged-marker',
      'codev-tower-key': 'forged-key',
      'codev-web-key': 'forged-legacy-key',
    });
    await expectAdmitted(opened);
    expect(seen).toHaveLength(1);
    expect(seen[0]['x-codev-tunnel-proxy']).toBe('1');
    expect(seen[0]['codev-tower-key']).toBe(KEY);
    expect(seen[0]['codev-web-key']).toBeUndefined();
    opened.stream.destroy();
  });

  it('refuses when Tower has no key to stamp: a forged one does not survive the tunnel', async () => {
    (ensureLocalKey as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('unreadable');
    });
    resetExpectedKeyCache();
    const opened = await throughTunnel(ROOT_TERMINAL, { origin: cloudOrigin, 'codev-tower-key': KEY });
    await expectRefused(opened);
    expect(seen[0]['codev-tower-key']).toBeUndefined();
    expect(refusals()).toEqual([`WARN WS upgrade 401 ${ROOT_TERMINAL} — local key unavailable`]);
    opened.stream.destroy();
  });
});

describe('directly to Tower, not through the tunnel', () => {
  function direct(headers: Record<string, string>): Promise<{ open: boolean; code: number | null }> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://localhost:${towerPort}${ROOT_TERMINAL}`, [WS_MARKER_PROTOCOL], { headers, origin: cloudOrigin });
      const timer = setTimeout(() => resolve({ open: false, code: null }), 5000);
      ws.on('message', () => {
        clearTimeout(timer);
        ws.terminate();
        resolve({ open: true, code: null });
      });
      ws.on('close', (code) => {
        clearTimeout(timer);
        resolve({ open: false, code });
      });
      ws.on('error', () => {});
    });
  }

  it('refuses a request that sends the marker, or the marker and a wrong key, with the server\'s Origin', async () => {
    expect(await direct({ 'x-codev-tunnel-proxy': '1' })).toEqual({ open: false, code: WS_CLOSE_UNAUTHORIZED });
    expect(await direct({ 'x-codev-tunnel-proxy': '1', 'codev-tower-key': OTHER_TOWER_KEY })).toEqual({ open: false, code: WS_CLOSE_UNAUTHORIZED });
    expect(refusals()).toEqual([
      `WARN WS upgrade 401 ${ROOT_TERMINAL} — tunnel key missing or invalid`,
      `WARN WS upgrade 401 ${ROOT_TERMINAL} — tunnel key missing or invalid`,
    ]);
  });
});

describe('the registered server, as the tunnel client holds it', () => {
  it('is the address the client was made for while it is connected, and none while it is not', () => {
    expect(client.connectedServerUrl()).toBe(`${cloudOrigin}/towers/abc`);
    const unconnected = new TunnelClient({ serverUrl: 'https://cloud.example.com/', apiKey: 'ctk_x', towerId: '', localPort: towerPort });
    expect(unconnected.connectedServerUrl()).toBeNull();
  });
});
