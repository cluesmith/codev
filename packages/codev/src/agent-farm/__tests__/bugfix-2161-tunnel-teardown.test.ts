/**
 * Issue #2161: HTTP/2 over a WebSocket stream, torn down, can raise an uncaught
 * ERR_INTERNAL_ASSERTION (JSStreamSocket.doWrite) when the session writes into a socket Node
 * has already auto-ended at EOF. It is a race on every Node measured, which recent releases
 * lose often. Tower's cloud tunnel is built that way, and an uncaught exception exits Tower.
 *
 * TunnelClient is safe because its WebSocket 'close' handler tears the h2 session and the
 * duplex down synchronously, before the duplex delivers EOF. These tests drive the real
 * client against the stand-in relay through the teardowns that reach that handler, and the
 * test Towers' shared helper through the tightest window. They fail on any write a wrapped
 * socket takes while its shutdown is pending, the precondition of the assertion, named by its
 * HTTP/2 frames; on a Node that raises it, the assertion itself also fails the run.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { Duplex } from 'node:stream';
import { WebSocket } from 'ws';
import { TunnelClient } from '../lib/tunnel-client.js';
import { encodeReceiverAnswer } from '../peer/contract.js';
import { serveHttp2OverWebSocket } from './helpers/h2-over-websocket.js';
import { StandInRelay, type StandInTower } from './helpers/stand-in-relay.js';
import { waitFor } from './helpers/tower-test-utils.js';

// ===========================================================================
// The detector: every write a JSStreamSocket takes while a shutdown is pending on it
// ===========================================================================

const FRAME_TYPES = ['DATA', 'HEADERS', 'PRIORITY', 'RST_STREAM', 'SETTINGS', 'PUSH_PROMISE', 'PING', 'GOAWAY', 'WINDOW_UPDATE', 'CONTINUATION'];

/** The HTTP/2 frames in one write, as `SETTINGS+ACK`, `GOAWAY`, `DATA#3`. */
function framesOf(bufs: Uint8Array[]): string {
  const bytes = Buffer.concat(bufs);
  const frames: string[] = [];
  for (let at = 0; at + 9 <= bytes.length; at += 9 + bytes.readUIntBE(at, 3)) {
    const type = bytes[at + 3];
    const ack = (type === 4 || type === 6) && (bytes[at + 4] & 1) ? '+ACK' : '';
    const streamId = bytes.readUInt32BE(at + 5) & 0x7fffffff;
    frames.push(`${FRAME_TYPES[type] ?? `type-${type}`}${ack}${streamId ? `#${streamId}` : ''}`);
  }
  return frames.join(',') || `${bytes.length} bytes`;
}

interface Detector {
  /** One entry per write taken while a shutdown was pending: its frames. */
  lateWrites: string[];
  /** Writes the detector could check, so a test can see it was armed. */
  writesChecked: number;
  restore(): void;
}

function armDetector(): Detector {
  // JSStreamSocket.prototype without --expose-internals: an HTTP/2 session's socket proxy
  // answers getPrototypeOf with the wrapped socket's.
  const probe = http2.connect('http://localhost', {
    createConnection: () => new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback(); } }),
  });
  probe.on('error', () => {});
  const proto = Object.getPrototypeOf(probe.socket) as { doWrite: (req: unknown, bufs: Uint8Array[]) => number };
  probe.destroy();
  if (typeof proto.doWrite !== 'function') throw new Error('JSStreamSocket.prototype.doWrite not found');

  const doWrite = proto.doWrite;
  const detector: Detector = { lateWrites: [], writesChecked: 0, restore: () => { proto.doWrite = doWrite; } };
  proto.doWrite = function (this: object, req: unknown, bufs: Uint8Array[]) {
    const shutdown = Object.getOwnPropertySymbols(this).find((symbol) => symbol.description === 'kCurrentShutdownRequest');
    if (shutdown !== undefined) {
      detector.writesChecked++;
      if ((this as Record<symbol, unknown>)[shutdown] !== null) detector.lateWrites.push(framesOf(bufs));
    }
    return doWrite.call(this, req, bufs);
  };
  return detector;
}

// ===========================================================================
// The world: the stand-in relay, and a local server the tunnel proxies to
// ===========================================================================

let detector: Detector;
let relay: StandInRelay;
let tower: StandInTower;
let local: http.Server;
let localPort: number;

beforeAll(async () => {
  detector = armDetector();
  // `/stream` answers for as long as it is read, so a teardown can land mid-answer.
  local = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    const timer = setInterval(() => res.write(Buffer.alloc(16 * 1024, 1)), 2);
    res.on('close', () => clearInterval(timer));
  });
  await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
  localPort = (local.address() as AddressInfo).port;
  relay = new StandInRelay();
  await relay.start();
  tower = relay.addTower({ account: relay.addAccount({ ownerId: 'usr_2161' }), slug: 'teardown' });
});

beforeEach(() => {
  detector.lateWrites = [];
  detector.writesChecked = 0;
});

afterAll(async () => {
  detector?.restore();
  await relay?.stop();
  local?.closeAllConnections();
  await new Promise<void>((resolve) => (local ? local.close(() => resolve()) : resolve()));
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function newClient(): TunnelClient {
  return new TunnelClient({
    serverUrl: relay.url,
    apiKey: tower.apiKey,
    towerId: tower.towerId,
    localPort,
    peer: {
      remoteMessaging: () => 'on',
      onVerifiedRequest: async () => encodeReceiverAnswer({ outcome: 'not-verified' }),
      onEntryEvent: () => {},
    },
  });
}

async function connected(client: TunnelClient): Promise<void> {
  client.connect();
  expect(await waitFor(async () => client.getState() === 'connected' && relay.session(tower.towerId) !== null, 5_000, 5)).toBe(true);
}

/** The relay has no session and the client is down; late writes have had their turn. */
async function tornDown(client: TunnelClient): Promise<void> {
  const down = () => relay.session(tower.towerId) === null && client.getState() !== 'connected' && client.getState() !== 'connecting';
  expect(await waitFor(async () => down(), 5_000, 5)).toBe(true);
  await sleep(40);
}

/** A request down the tunnel from the relay's side, once its answer is flowing. */
async function answerFlowing(): Promise<void> {
  const session = relay.session(tower.towerId);
  if (!session) throw new Error('no live session to send a request down');
  const request = session.h2.request({ ':method': 'GET', ':path': '/stream' });
  request.on('error', () => {});
  await new Promise<void>((resolve, reject) => {
    request.once('data', () => resolve());
    request.once('close', () => reject(new Error('the answer never flowed')));
    request.end();
  });
}

type Cut = 'close' | 'terminate';
function relayCuts(cut: Cut): void {
  const session = relay.session(tower.towerId);
  if (!session) throw new Error('no live session to cut');
  if (cut === 'close') session.ws.close(1000, 'going away');
  else session.ws.terminate();
}

/** The client's own WebSocket, to cut it from the Tower's side. */
const socketOf = (client: TunnelClient) => (client as unknown as { ws: WebSocket | null }).ws;

function expectNoLateWrites(): void {
  expect(detector.writesChecked).toBeGreaterThan(0);
  expect(detector.lateWrites).toEqual([]);
}

// ===========================================================================
// The real TunnelClient
// ===========================================================================

describe('TunnelClient: no write after Node has ended the socket under its h2 session (#2161)', () => {
  it('when the relay closes the tunnel, cleanly or abruptly, idle or mid-answer', async () => {
    for (const cut of ['close', 'terminate'] as const) {
      for (const midAnswer of [false, true, false, true]) {
        const client = newClient();
        try {
          await connected(client);
          if (midAnswer) await answerFlowing();
          relayCuts(cut);
          await tornDown(client);
        } finally {
          client.disconnect();
        }
      }
    }
    expectNoLateWrites();
  }, 30_000);

  it('when the relay cuts the tunnel as it opens, 0 to 3 ms after auth_ok', async () => {
    for (const cut of ['close', 'terminate'] as const) {
      for (const delayMs of [-1, 0, 1, 2, 3]) {
        const client = newClient();
        try {
          // auth_ok is in hand and the h2 server not yet built: the opening SETTINGS
          // exchange is what the cut lands on.
          client.onAuthOk(() => {
            if (delayMs < 0) relayCuts(cut);
            else setTimeout(() => relayCuts(cut), delayMs);
          });
          client.connect();
          await tornDown(client);
        } finally {
          client.disconnect();
        }
      }
    }
    expectNoLateWrites();
  }, 30_000);

  it("when the Tower's own socket drops, idle or mid-answer", async () => {
    for (const midAnswer of [false, true, false, true]) {
      const client = newClient();
      try {
        await connected(client);
        if (midAnswer) await answerFlowing();
        socketOf(client)?.terminate();
        await tornDown(client);
      } finally {
        client.disconnect();
      }
    }
    expectNoLateWrites();
  }, 30_000);
});

// ===========================================================================
// The test Towers' helper
// ===========================================================================

describe('serveHttp2OverWebSocket: a test Tower cut as it opens leaves no write behind (#2161)', () => {
  it("cut on the turn after auth_ok, when the h2 server's opening exchange is in flight", async () => {
    for (let i = 0; i < 10; i++) {
      const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/tunnel`, { perMessageDeflate: false });
      ws.on('error', () => {});
      await new Promise<void>((resolve) => {
        ws.once('open', () => ws.send(JSON.stringify({ type: 'auth', apiKey: tower.apiKey })));
        ws.once('message', () => {
          serveHttp2OverWebSocket(ws, (stream) => stream.close());
          setImmediate(() => {
            ws.terminate();
            resolve();
          });
        });
      });
      expect(await waitFor(async () => relay.session(tower.towerId) === null, 5_000, 5)).toBe(true);
      await sleep(40);
    }
    expectNoLateWrites();
  }, 30_000);
});
