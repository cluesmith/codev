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
 * The real TunnelClient, the stand-in relay, and a local server the tunnel proxies to. Any
 * uncaught exception fails this file. After each case, the next request is answered on the
 * SAME tunnel session.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { TunnelClient } from '../lib/tunnel-client.js';
import { encodeReceiverAnswer } from '../peer/contract.js';
import { StandInRelay, type StandInTower } from './helpers/stand-in-relay.js';
import { waitFor } from './helpers/tower-test-utils.js';

const PASTE_LIMIT = 64 * 1024;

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
        // tunnel's local request fails after the answer was relayed.
        req.once('data', () => {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'too large' }));
          setTimeout(() => req.destroy(), 30);
        });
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

afterEach(() => client.disconnect());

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
    stream.on('end', () => finish({ status, body: text, ended: 'end' }));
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
        Buffer.alloc(4 * 1024 * 1024, 0x61),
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
