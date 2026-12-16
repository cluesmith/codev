/**
 * Issue #2161: a tunnel stream whose local side fails, or that the far side resets, must
 * never throw out of TunnelClient's event handlers: an uncaught exception exits Tower.
 *
 * Found through the stand-in relay: the proxy's local-request 'error' handler called
 * respond(502) on a stream whose answer had already started (a route that answers 413 and
 * then resets its socket, as paste-image did), and respond() threw ERR_HTTP2_HEADERS_SENT.
 * The WebSocket CONNECT path had the same shape, and, before its upgrade, no 'error'
 * listener on the stream at all, so a far-side reset with an error code was uncaught too.
 *
 * Peer early refusals, measured the same way: a peer request whose body the tunnel client
 * stopped reading (over PEER_MAX_PAYLOAD_BYTES, or past the answer's deadline) was answered
 * and closed with its stream left paused, which kept the rest of the body. After 16 unread
 * bodies of 1 MB in a row the session stalled, ordinary requests included; 200 KB ones made
 * it fail with ENHANCE_YOUR_CALM after 116; 100 of 1 MB at once were answered only at the
 * deadline and then stalled it too. The serial case is the one that fails without the fix;
 * the others hold sizes every Node measured carries over a WebSocket stream.
 *
 * The real TunnelClient, the stand-in relay, and a local server the tunnel proxies to. Any
 * uncaught exception fails this file. After each case, the next request is answered on the
 * SAME tunnel session.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { TunnelClient, PEER_DISCARD_MAX_MS } from '../lib/tunnel-client.js';
import { encodeReceiverAnswer } from '../peer/contract.js';
import { PEER_ENTRY_PATH, PEER_MAX_PAYLOAD_BYTES, PEER_RECEIVER_ANSWER_MS } from '@cluesmith/codev-types';
import { StandInRelay, type StandInTower } from './helpers/stand-in-relay.js';
import { waitFor } from './helpers/tower-test-utils.js';
import { refuseOversizedBody } from '../utils/server-utils.js';
import { NODE_CARRIES_EARLY_ANSWERS } from './helpers/node-limits.js';

const PASTE_LIMIT = 64 * 1024;

/** Local requests to `/answer-then-reset-during-upload` that have answered and wait for their reset. */
const answeredAwaitingReset: http.IncomingMessage[] = [];

/**
 * The far side has a whole answer: reset the local requests waiting for that (#2392). On a timer
 * instead, a loaded machine can run the reset before the tunnel client has read the answer: the
 * next upload write then fails (EPIPE), Node's client drops the socket with the answer unread in
 * it, and the tunnel client truly has no answer to relay.
 */
function resetAnswered(): void {
  for (const req of answeredAwaitingReset.splice(0)) req.destroy();
}

let relay: StandInRelay;
let tower: StandInTower;
let local: http.Server;
let localPort: number;
let client: TunnelClient;
const upgraded = new Set<import('node:stream').Duplex>();

beforeAll(async () => {
  local = http.createServer((req, res) => {
    switch (req.url) {
      case '/ok':
        req.resume();
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
        return;
      case '/upload': {
        let size = 0;
        req.on('data', (chunk: Buffer) => { size += chunk.length; });
        req.on('end', () => res.writeHead(200, { 'content-type': 'text/plain' }).end(String(size)));
        return;
      }
      case '/answer-then-reset':
        // An answer starts, then the local socket dies under it.
        req.resume();
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.write('partial answer');
        setTimeout(() => req.socket.destroy(), 20);
        return;
      case '/reset-before-answer':
        req.socket.destroy();
        return;
      case '/slow':
        req.resume();
        setTimeout(() => { if (!res.destroyed) res.writeHead(200).end('late'); }, 300);
        return;
      case '/answer-then-reset-during-upload': {
        // The whole answer is sent, then the socket is reset while the upload goes on: the
        // tunnel's local request fails after the answer was relayed, the path these cases are
        // for (the 413 alone would arrive without the reset). The reset waits for the far side
        // to have the answer (resetAnswered). Held 60 ms after the answer, as a loaded machine
        // holds it, a reset on a timer would come before the tunnel client reads the answer.
        req.once('data', () => {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'too large' }));
          answeredAwaitingReset.push(req);
          const heldUntil = Date.now() + 60;
          while (Date.now() < heldUntil) { /* held, as a loaded machine holds it */ }
        });
        return;
      }
      case '/refuse-complete': {
        // Tower's over-limit refusal (the reader fix): the whole 413 with its length and
        // `Connection: close`, while the upload goes on.
        let size = 0;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > PASTE_LIMIT) refuseOversizedBody(req, res, { error: 'Image too large' });
        });
        req.on('end', () => { if (!res.headersSent) res.writeHead(200).end('{}'); });
        return;
      }
      case '/early-404':
        // An ordinary early answer from a route that never reads the body.
        res.writeHead(404, { 'content-type': 'text/plain' }).end('no such route');
        return;
      case '/early-400-close': {
        const text = 'bad request';
        res.writeHead(400, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(text), Connection: 'close' }).end(text);
        return;
      }
      case '/paste-image-before-the-reader-fix': {
        // The paste-image route as it was: 413, then req.destroy() while the upload goes on.
        let size = 0;
        let refused = false;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > PASTE_LIMIT && !refused) {
            refused = true;
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Image too large' }));
            req.destroy();
          }
        });
        req.on('end', () => { if (!refused) res.writeHead(200).end('{}'); });
        return;
      }
      default:
        req.resume();
        res.writeHead(404).end();
    }
  });
  // WebSocket CONNECT arrives here as an upgrade request. Upgraded sockets leave the
  // server's own tracking, so they are kept to be destroyed at the end.
  local.on('upgrade', (req, socket) => {
    upgraded.add(socket);
    if (req.url === '/ws-answer-then-reset') {
      // A non-upgrade answer starts, then the socket dies.
      socket.write('HTTP/1.1 404 Not Found\r\ncontent-type: text/plain\r\ncontent-length: 100\r\n\r\npartial');
      setTimeout(() => socket.destroy(), 20);
      return;
    }
    if (req.url === '/ws-404') {
      // A refused upgrade, as Tower's WebSocket router answers one.
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    // '/ws-never': the upgrade is left pending; the far side gives up first.
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
  localPort = (local.address() as AddressInfo).port;
  relay = new StandInRelay();
  await relay.start();
  tower = relay.addTower({ account: relay.addAccount({ ownerId: 'usr_2161' }), slug: 'failures' });
});

afterAll(async () => {
  await Promise.race([relay?.stop(), new Promise((resolve) => setTimeout(resolve, 2_000))]);
  for (const socket of upgraded) socket.destroy();
  local?.closeAllConnections();
  await new Promise<void>((resolve) => (local ? local.close(() => resolve()) : resolve()));
});

beforeEach(async () => {
  client = new TunnelClient({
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
  client.connect();
  expect(await waitFor(async () => client.getState() === 'connected' && relay.session(tower.towerId) !== null, 5_000, 5)).toBe(true);
});

afterEach(() => {
  resetAnswered();
  client.disconnect();
});

interface Outcome {
  status: number | null;
  body: string;
  /** 'end': the stream ended cleanly. 'reset': it was reset, with this code. */
  ended: 'end' | 'reset';
  rstCode?: number;
}

function downTunnel(
  headers: http2.OutgoingHttpHeaders,
  body?: Buffer | { slowBytes: number },
  resetAfterMs?: number,
): Promise<Outcome> {
  const h2 = relay.session(tower.towerId)!.h2;
  return new Promise((resolve, reject) => {
    let status: number | null = null;
    let text = '';
    let done = false;
    const finish = (outcome: Outcome) => { if (!done) { done = true; clearTimeout(timer); resolve(outcome); } };
    const timer = setTimeout(() => reject(new Error(`no end on ${String(headers[':path'])}`)), 5_000);
    const stream = h2.request(headers);
    stream.setEncoding('utf8');
    stream.on('response', (h) => { status = Number(h[':status']); });
    stream.on('data', (chunk: string) => { text += chunk; });
    stream.on('end', () => {
      resetAnswered();
      finish({ status, body: text, ended: 'end' });
    });
    stream.on('close', () => finish({ status, body: text, ended: 'reset', rstCode: stream.rstCode }));
    stream.on('error', () => {});
    if (resetAfterMs !== undefined) setTimeout(() => stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR), resetAfterMs);
    if (headers[':method'] === 'CONNECT') return;
    if (body === undefined || Buffer.isBuffer(body)) {
      stream.end(body);
      return;
    }
    // A slow upload, as a browser's over the cloud: 16 KiB every 5 ms until the stream goes.
    let sent = 0;
    const piece = Buffer.alloc(16 * 1024, 0x61);
    const tick = setInterval(() => {
      if (stream.closed || stream.destroyed || sent >= body.slowBytes) {
        clearInterval(tick);
        if (!stream.closed && !stream.destroyed) stream.end();
        return;
      }
      sent += piece.length;
      stream.write(piece);
    }, 5);
  });
}

/** The tunnel session is the same one, and it still answers. */
async function sameTunnelAnswers(session: unknown): Promise<void> {
  expect(relay.session(tower.towerId)).toBe(session);
  expect(client.getState()).toBe('connected');
  await expect(downTunnel({ ':method': 'GET', ':path': '/ok' })).resolves.toEqual({ status: 200, body: 'ok', ended: 'end' });
}

describe('TunnelClient: a failing tunnel stream never throws out of a handler (#2161)', () => {
  it('a local answer that starts and then resets: the far side sees a reset, not a good answer', async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 5; i++) {
      const outcome = await downTunnel({ ':method': 'GET', ':path': '/answer-then-reset' });
      expect(outcome.ended).toBe('reset');
      expect(outcome.rstCode).not.toBe(http2.constants.NGHTTP2_NO_ERROR);
    }
    await sameTunnelAnswers(session);
  });

  it('a local reset before any answer: the 502 arrives', async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 5; i++) {
      const outcome = await downTunnel({ ':method': 'GET', ':path': '/reset-before-answer' });
      expect(outcome).toEqual({ status: 502, body: '{"error":"Bad Gateway: local server unavailable"}', ended: 'end' });
    }
    await sameTunnelAnswers(session);
  });

  it('a local answer sent whole, then a reset while the upload goes on: the answer arrives', async () => {
    // Before the fix: the local request's 'error' came after the answer was relayed, and
    // respond(502) threw ERR_HTTP2_HEADERS_SENT out of the handler.
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 3; i++) {
      const outcome = await downTunnel(
        { ':method': 'POST', ':path': '/answer-then-reset-during-upload', 'content-type': 'application/json' },
        { slowBytes: 2 * 1024 * 1024 },
      );
      expect(outcome).toEqual({ status: 413, body: '{"error":"too large"}', ended: 'end' });
      await new Promise((resolve) => setTimeout(resolve, 100)); // the local reset lands
    }
    await sameTunnelAnswers(session);
  });

  it('an over-limit upload to a route that answers 413 and then destroys the request', async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 10; i++) {
      const outcome = await downTunnel(
        { ':method': 'POST', ':path': '/paste-image-before-the-reader-fix', 'content-type': 'application/json' },
        Buffer.alloc(1024 * 1024, 0x61),
      );
      // Which lands first is a race: the 413, the 502 of a reset before it, or a reset
      // stream. Never a throw, and never a clean end that is not a whole answer.
      if (outcome.ended === 'end') expect([413, 502]).toContain(outcome.status);
      else expect(outcome.rstCode).not.toBe(http2.constants.NGHTTP2_NO_ERROR);
    }
    await sameTunnelAnswers(session);
  });

  it('a request the far side resets while the local answer is pending', async () => {
    const session = relay.session(tower.towerId);
    const outcome = await downTunnel({ ':method': 'GET', ':path': '/slow' }, undefined, 50);
    expect(outcome.ended).toBe('reset');
    await new Promise((resolve) => setTimeout(resolve, 400)); // the late local answer lands
    await sameTunnelAnswers(session);
  });

  const connect = (path: string): http2.OutgoingHttpHeaders => ({
    ':method': 'CONNECT', ':protocol': 'websocket', ':scheme': 'http', ':authority': 'tower', ':path': path,
  });

  it('a WebSocket CONNECT whose local answer starts and then resets', async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 3; i++) {
      const outcome = await downTunnel(connect('/ws-answer-then-reset'));
      expect(outcome.ended).toBe('reset');
      expect(outcome.rstCode).not.toBe(http2.constants.NGHTTP2_NO_ERROR);
    }
    await sameTunnelAnswers(session);
  });

  it('a WebSocket CONNECT the far side resets while the local upgrade is pending', async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 3; i++) {
      const outcome = await downTunnel(connect('/ws-never'), undefined, 50);
      expect(outcome).toMatchObject({ status: null, ended: 'reset' });
    }
    await sameTunnelAnswers(session);
  });
});

describe('TunnelClient: peer early refusals never starve the tunnel session (#2161)', () => {
  const MB = 1_000_000;
  const overCap = (bytes: number) => downTunnel({ ':method': 'POST', ':path': PEER_ENTRY_PATH }, Buffer.alloc(bytes, 0x61));
  const wrongPath = (bytes: number) => downTunnel({ ':method': 'POST', ':path': `${PEER_ENTRY_PATH}/elsewhere` }, Buffer.alloc(bytes, 0x61));

  /** Ordinary traffic on the same session: a page, and an upload larger than the session window. */
  async function ordinaryTrafficAnswered(session: unknown): Promise<void> {
    await sameTunnelAnswers(session);
    const upload = await downTunnel({ ':method': 'POST', ':path': '/upload' }, Buffer.alloc(5 * 1024 * 1024, 0x62));
    expect(upload).toEqual({ status: 200, body: String(5 * 1024 * 1024), ended: 'end' });
  }

  it('answers unread bodies over the cap one after another', async () => {
    expect(PEER_MAX_PAYLOAD_BYTES).toBeLessThan(200_000);
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 40; i++) expect(await overCap(MB), `1 MB #${i}`).toMatchObject({ status: 200, ended: 'end' });
    for (let i = 0; i < 200; i++) expect(await overCap(200_000), `200 KB #${i}`).toMatchObject({ status: 200, ended: 'end' });
    await ordinaryTrafficAnswered(session);
  }, 30_000);

  it('answers 100 unread bodies over the cap at once, well before the deadline', async () => {
    // Just over the cap: Node 26.3.1 over a WebSocket stream refuses concurrent bodies of
    // 200 KB and more with ENHANCE_YOUR_CALM even when they are read whole (Node's own limit).
    const session = relay.session(tower.towerId);
    const started = Date.now();
    const outcomes = await Promise.all(Array.from({ length: 100 }, () => overCap(110_000)));
    expect(outcomes.filter((o) => o.status === 200 && o.ended === 'end')).toHaveLength(100);
    expect(Date.now() - started).toBeLessThan(PEER_RECEIVER_ANSWER_MS);
    await ordinaryTrafficAnswered(session);
  }, 30_000);

  it('answers requests to a wrong path with their bodies unread, in a row and at once', async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 200; i++) expect(await wrongPath(102_400), `#${i}`).toMatchObject({ status: 200, ended: 'end' });
    const outcomes = await Promise.all(Array.from({ length: 100 }, () => wrongPath(102_400)));
    expect(outcomes.filter((o) => o.status === 200 && o.ended === 'end')).toHaveLength(100);
    await ordinaryTrafficAnswered(session);
  }, 30_000);

  it.each([
    ['fast, past the byte bound', 16 * 1024, 5],
    ['slow, past the time bound', 1024, 20],
  ])('closes an unread body that goes on (%s), and the session carries on', async (_name, piece, everyMs) => {
    const session = relay.session(tower.towerId);
    const stream = relay.session(tower.towerId)!.h2.request({ ':method': 'POST', ':path': `${PEER_ENTRY_PATH}/elsewhere` });
    let status: number | null = null;
    stream.on('response', (h) => { status = Number(h[':status']); });
    stream.on('data', () => {});
    stream.on('error', () => {});
    const started = Date.now();
    const bytes = Buffer.alloc(piece, 0x61);
    const tick = setInterval(() => { if (!stream.closed && !stream.destroyed) stream.write(bytes); }, everyMs);
    const closedAfter = await new Promise<number>((resolve, reject) => {
      const guard = setTimeout(() => reject(new Error('the stream was never closed')), PEER_DISCARD_MAX_MS + 4_000);
      stream.on('close', () => { clearTimeout(guard); resolve(Date.now() - started); });
    }).finally(() => clearInterval(tick));
    expect(status).toBe(200);
    expect(stream.rstCode).toBe(http2.constants.NGHTTP2_NO_ERROR);
    expect(closedAfter).toBeLessThan(PEER_DISCARD_MAX_MS + 1_500);
    await ordinaryTrafficAnswered(session);
  }, 15_000);
});

describe('TunnelClient: a local request that ends before the upload does never leaves the tunnel stream open (#2161)', () => {
  const MiB = 1024 * 1024;
  const NO_ERROR = http2.constants.NGHTTP2_NO_ERROR;
  const bodies = new Map<number, Buffer>();
  const bodyOf = (bytes: number): Buffer => {
    if (!bodies.has(bytes)) bodies.set(bytes, Buffer.alloc(bytes, 0x61));
    return bodies.get(bytes)!;
  };

  interface Closed { status: number | null; body: string; answered: boolean; rstCode: number | undefined }

  /**
   * Send a request down the tunnel and wait for its stream to CLOSE, not only for its answer to
   * end: a stream whose upload nobody reads gets its whole answer and never closes. Fast is the
   * whole body at once, paced only by flow control; slow is 64 KiB every 5 ms. Rejects if the
   * stream is still open after `withinMs`.
   */
  function untilClosed(
    headers: http2.OutgoingHttpHeaders,
    upload?: { bytes: number; pace: 'fast' | 'slow' },
    withinMs = 5_000,
    h2: http2.ClientHttp2Session = relay.session(tower.towerId)!.h2,
  ): Promise<Closed> {
    return new Promise((resolve, reject) => {
      let status: number | null = null;
      let body = '';
      let answered = false;
      const stream = h2.request(headers);
      const timer = setTimeout(() => {
        reject(new Error(`still open after ${withinMs} ms on ${String(headers[':path'])}: status ${status}, answered ${answered}`));
        stream.close(http2.constants.NGHTTP2_CANCEL);
      }, withinMs);
      stream.setEncoding('utf8');
      stream.on('response', (h) => { status = Number(h[':status']); });
      stream.on('data', (chunk: string) => { body += chunk; });
      stream.on('end', () => {
        answered = true;
        resetAnswered();
      });
      stream.on('error', () => {});
      stream.on('close', () => { clearTimeout(timer); resolve({ status, body, answered, rstCode: stream.rstCode }); });
      if (!upload) { stream.end(); return; }
      if (upload.pace === 'fast') { stream.end(bodyOf(upload.bytes)); return; }
      const piece = bodyOf(64 * 1024);
      let sent = 0;
      const tick = setInterval(() => {
        if (stream.closed || stream.destroyed || sent >= upload.bytes) {
          clearInterval(tick);
          if (!stream.closed && !stream.destroyed) stream.end();
          return;
        }
        sent += piece.length;
        stream.write(piece);
      }, 5);
    });
  }

  /** The same session still answers a page and an upload larger than the session window. */
  async function ordinaryTrafficAnswered(session: unknown): Promise<void> {
    await sameTunnelAnswers(session);
    await expect(untilClosed({ ':method': 'POST', ':path': '/upload' }, { bytes: 5 * MiB, pace: 'fast' }))
      .resolves.toEqual({ status: 200, body: String(5 * MiB), answered: true, rstCode: NO_ERROR });
  }

  const cases: Array<['fast' | 'slow', number]> = [['fast', 12], ['fast', 40], ['slow', 12], ['slow', 40]];
  // A large body still arriving after an early answer is a Node limit before 26.15
  // (helpers/node-limits.ts): the fast cells run where Node carries them. The slow ones run
  // everywhere, as the tunnel client closes their stream within a second of the answer.
  const unless = (pace: 'fast' | 'slow') => pace === 'fast' && !NODE_CARRIES_EARLY_ANSWERS;

  for (const [pace, mib] of cases) it.skipIf(unless(pace))(`a whole early refusal with Connection: close (Tower's 413), ${pace}, ${mib} MiB, 10 in a row: the 413 arrives whole and the stream closes`, async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 10; i++) {
      const outcome = await untilClosed({ ':method': 'POST', ':path': '/refuse-complete', 'content-type': 'image/png' }, { bytes: mib * MiB, pace });
      expect(outcome).toEqual({ status: 413, body: '{"error":"Image too large"}', answered: true, rstCode: NO_ERROR });
    }
    await ordinaryTrafficAnswered(session);
  }, 60_000);

  // Kept alive, the local server drains the whole upload, so it goes on arriving for seconds after
  // the answer, slow or fast: past the Node limit on Windows even when slow. A guard on a path the
  // fix does not change (it passes on the old client too), so it runs where Node carries it.
  for (const [pace, mib] of cases) it.skipIf(!NODE_CARRIES_EARLY_ANSWERS)(`an ordinary early 404 kept alive from a route that never reads the body, ${pace}, ${mib} MiB`, async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 5; i++) {
      await expect(untilClosed({ ':method': 'POST', ':path': '/early-404' }, { bytes: mib * MiB, pace }, 20_000))
        .resolves.toEqual({ status: 404, body: 'no such route', answered: true, rstCode: NO_ERROR });
    }
    await ordinaryTrafficAnswered(session);
  }, 120_000);

  for (const [pace, mib] of cases) it.skipIf(unless(pace))(`an ordinary early 400 with Connection: close from a route that never reads the body, ${pace}, ${mib} MiB`, async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 5; i++) {
      // A server that closes under an upload resets the connection, and the reset can discard its
      // answer before the tunnel client reads it (why Tower's own refusals drain first): then the
      // 502 is the true answer. Either way the stream closes.
      const closeAnswered = await untilClosed({ ':method': 'POST', ':path': '/early-400-close' }, { bytes: mib * MiB, pace });
      expect([
        { status: 400, body: 'bad request', answered: true, rstCode: NO_ERROR },
        { status: 502, body: '{"error":"Bad Gateway: local server unavailable"}', answered: true, rstCode: NO_ERROR },
      ]).toContainEqual(closeAnswered);
    }
    await ordinaryTrafficAnswered(session);
  }, 120_000);

  for (const [pace, mib] of [['fast', 40], ['slow', 12]] as Array<['fast' | 'slow', number]>) it.skipIf(unless(pace))(`a local reset after a whole answer, ${pace}, ${mib} MiB: the answer arrives whole and the stream closes cleanly`, async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 5; i++) {
      await expect(untilClosed({ ':method': 'POST', ':path': '/answer-then-reset-during-upload' }, { bytes: mib * MiB, pace }))
        .resolves.toEqual({ status: 413, body: '{"error":"too large"}', answered: true, rstCode: NO_ERROR });
    }
    await ordinaryTrafficAnswered(session);
  }, 60_000);

  it('a local timeout (the local server\'s request timeout answers 408 and drops the connection mid-upload): the stream closes', async () => {
    const slowServer = http.createServer({ headersTimeout: 300, requestTimeout: 400, connectionsCheckingInterval: 50 }, (req, res) => {
      if (req.method === 'GET') { res.end('page'); return; }
      req.resume(); // an upload is never answered: the request timeout answers it
    });
    await new Promise<void>((resolve) => slowServer.listen(0, '127.0.0.1', resolve));
    const timeoutClient = new TunnelClient({
      serverUrl: relay.url,
      apiKey: tower.apiKey,
      towerId: tower.towerId,
      localPort: (slowServer.address() as AddressInfo).port,
      peer: { remoteMessaging: () => 'on', onVerifiedRequest: async () => encodeReceiverAnswer({ outcome: 'not-verified' }), onEntryEvent: () => {} },
    });
    client.disconnect();
    try {
      timeoutClient.connect();
      expect(await waitFor(async () => timeoutClient.getState() === 'connected' && relay.session(tower.towerId) !== null, 5_000, 5)).toBe(true);
      const session = relay.session(tower.towerId)!;
      for (let i = 0; i < 3; i++) {
        const outcome = await untilClosed({ ':method': 'POST', ':path': '/anything' }, { bytes: 12 * MiB, pace: 'slow' }, 8_000, session.h2);
        // Node writes its 408 and destroys the socket under the upload: the reset can discard the
        // 408 before the tunnel client reads it, and then the 502 is the true answer. Either way
        // the stream closes (untilClosed rejects otherwise).
        expect([408, 502]).toContain(outcome.status);
      }
      await expect(untilClosed({ ':method': 'GET', ':path': '/page' }, undefined, 3_000, session.h2))
        .resolves.toEqual({ status: 200, body: 'page', answered: true, rstCode: NO_ERROR });
      expect(relay.session(tower.towerId)).toBe(session);
    } finally {
      timeoutClient.disconnect();
      slowServer.closeAllConnections();
      await new Promise<void>((resolve) => slowServer.close(() => resolve()));
    }
  }, 60_000);

  // A guard, not a regression test: this path never reads the CONNECT stream, and Node closes a
  // stream it answered whole and never read, so it passes on the code before the fix too.
  it('a WebSocket CONNECT answered without an upgrade, then the far side keeps sending and never ends: the stream closes', async () => {
    const session = relay.session(tower.towerId);
    for (let i = 0; i < 3; i++) {
      const outcome = await new Promise<Closed>((resolve, reject) => {
        let status: number | null = null;
        let body = '';
        let answered = false;
        const stream = session!.h2.request({ ':method': 'CONNECT', ':protocol': 'websocket', ':scheme': 'http', ':authority': 'tower', ':path': '/ws-404' });
        const timer = setTimeout(() => { reject(new Error(`still open: status ${status}, answered ${answered}`)); stream.close(http2.constants.NGHTTP2_CANCEL); }, 5_000);
        stream.setEncoding('utf8');
        let tick: NodeJS.Timeout | undefined;
        stream.on('response', (h) => {
          status = Number(h[':status']);
          // 64 KiB every 5 ms, never ending its side. (Sent fast, it is the Node limit above.)
          const piece = bodyOf(64 * 1024);
          tick = setInterval(() => { if (stream.closed || stream.destroyed) clearInterval(tick); else stream.write(piece); }, 5);
        });
        stream.on('close', () => clearInterval(tick));
        stream.on('data', (chunk: string) => { body += chunk; });
        stream.on('end', () => { answered = true; });
        stream.on('error', () => {});
        stream.on('close', () => { clearTimeout(timer); resolve({ status, body, answered, rstCode: stream.rstCode }); });
      });
      expect(outcome).toEqual({ status: 404, body: '', answered: true, rstCode: NO_ERROR });
    }
    await ordinaryTrafficAnswered(session);
  }, 30_000);
});
