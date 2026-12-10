/**
 * Issue #2161, adjacent fix: a body over its reader's limit is refused with a 413 the client
 * RECEIVES. The readers used to `req.destroy()` at the limit, so a client still sending got a
 * connection reset and never the answer, on every Node version.
 *
 * A real server over loopback, with each reader used the way Tower's routes use it: the reader
 * rejects with BodyTooLargeError, the route answers with refuseOversizedBody(). Uploads are
 * streamed, with a declared length and chunked. The same through a running Tower, paste-image
 * included: bugfix-2161-body-refusal.e2e.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { BODY_REFUSAL_LINGER_MS, BodyTooLargeError, parseJsonBody, readBody, refuseOversizedBody } from '../utils/server-utils.js';
import { upload } from './helpers/oversized-upload.js';

const LIMIT = 64 * 1024;
const OVER = 4 * 1024 * 1024;
const TRIES = 8;

let server: http.Server;
let port: number;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const read = req.url === '/json' ? parseJsonBody(req, LIMIT) : readBody(req, LIMIT);
    read.then(
      () => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}'),
      (err: unknown) => {
        if (err instanceof BodyTooLargeError) return refuseOversizedBody(req, res, { error: 'too large', limit: err.limit });
        res.writeHead(400).end();
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe.each([
  ['parseJsonBody', '/json'],
  ['readBody', '/raw'],
])('%s over its limit (#2161)', (_reader, path) => {
  it.each([
    ['a declared length', false],
    ['chunked', true],
  ])('the client receives the 413 and its JSON body, with %s', async (_how, chunked) => {
    for (let i = 0; i < TRIES; i++) {
      const received = await upload(port, path, OVER, { chunked });
      expect(received).toEqual({ status: 413, connection: 'close', body: { error: 'too large', limit: LIMIT } });
    }
    // The server is still answering.
    expect(await upload(port, path, 0, { chunked, body: '{"small":true}' })).toMatchObject({ status: 200, body: { ok: true } });
  });
});

describe('refuseOversizedBody', () => {
  it('closes as soon as the upload ends, not at the linger', async () => {
    // A raw client that sends its whole over-limit body and then only waits: the server drops
    // the rest of the body, ends the answer when the upload ends, and closes; the linger
    // timer is cleared, not waited out.
    const socket = net.connect(port, '127.0.0.1');
    let answer = '';
    socket.setEncoding('latin1');
    socket.on('data', (text: string) => { answer += text; });
    socket.on('error', () => {});
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    const started = Date.now();
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    const body = Buffer.alloc(4 * LIMIT, 0x61);
    socket.write(`POST /raw HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n`);
    socket.write(body);
    await closed;
    expect(answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(Date.now() - started).toBeLessThan(BODY_REFUSAL_LINGER_MS / 2);
  });

  it('closes the connection under a client that never stops sending', async () => {
    // Node's own client stops sending once it has a complete `Connection: close` answer; a raw
    // socket that keeps sending is the client the linger exists for. The refusal arrives at
    // once, and the server closes the connection under the rest after BODY_REFUSAL_LINGER_MS.
    const socket = net.connect(port, '127.0.0.1');
    let answer = '';
    socket.setEncoding('latin1');
    socket.on('data', (text: string) => { answer += text; });
    socket.on('error', () => {});
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    const started = Date.now();
    socket.write('POST /raw HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n');
    const chunk = Buffer.concat([Buffer.from('4000\r\n'), Buffer.alloc(0x4000, 0x61), Buffer.from('\r\n')]);
    const timer = setInterval(() => { if (!socket.destroyed) socket.write(chunk); }, 5);
    try {
      await new Promise<void>((resolve) => socket.once('close', () => resolve()));
    } finally {
      clearInterval(timer);
    }
    const lasted = Date.now() - started;
    expect(answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(answer).toContain('{"error":"too large","limit":65536}');
    expect(lasted).toBeGreaterThanOrEqual(BODY_REFUSAL_LINGER_MS - 100);
    expect(lasted).toBeLessThan(BODY_REFUSAL_LINGER_MS + 3_000);
  }, 20_000);
});
