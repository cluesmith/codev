// THROWAWAY (issue #2161; removed before merge). Peer early refusals on an HTTP/2 session
// carried by a `ws` WebSocket stream, as Tower's tunnel does it: the relay is the h2 client,
// Tower the h2 server (1 MiB stream window, 4 MiB session window). An over-cap body is read
// past CAP, then refused in one of two shapes, mirroring tunnel-client.ts:
//
// - answer-then-drain: answer at once, then discard the rest until it ends; past 1 MiB
//   discarded or 1 s, close the stream with NO_ERROR (what the branch ships).
// - drain-then-answer: discard the rest first, bounded the same way, then answer; close with
//   NO_ERROR when the bound, not the body's end, stopped it.
//
// Cases: {1 MiB, 4 MiB} x {fast, slow (16 KiB per 20 ms)} x {50 in a row, 20 at once}, each on
// a fresh session, then an ordinary GET and an 8 MiB POST on that same session.
//
//   node peer-refusals.mjs [scale]     (needs `ws` resolvable from this file; scale divides counts)
import http2 from 'node:http2';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebSocketServer, WebSocket, createWebSocketStream } = require('ws');

const SCALE = Number(process.argv[2] ?? 1);
const MiB = 1024 * 1024;
const CAP = 102_400;
const DISCARD_MAX_BYTES = MiB;
const DISCARD_MAX_MS = 1_000;
const { NGHTTP2_NO_ERROR, NGHTTP2_CANCEL } = http2.constants;

/** Tower's refusal, in the given shape. Called once the body has passed CAP. */
function refuse(stream, shape) {
  const answer = () => {
    if (stream.destroyed || stream.closed || stream.headersSent) return;
    stream.respond({ ':status': 200 });
    stream.end('refused');
  };
  if (stream.readableEnded) { answer(); return; }
  let discarded = 0;
  let finished = false;
  const done = (bound) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    stream.removeListener('data', onData);
    if (shape === 'drain-then-answer') answer();
    if (bound && !stream.closed && !stream.destroyed) stream.close(NGHTTP2_NO_ERROR);
  };
  const onData = (chunk) => { discarded += chunk.length; if (discarded > DISCARD_MAX_BYTES) done(true); };
  const timer = setTimeout(() => done(true), DISCARD_MAX_MS);
  timer.unref();
  if (shape === 'answer-then-drain') answer();
  stream.on('data', onData);
  stream.once('end', () => done(false));
  stream.once('close', () => { clearTimeout(timer); stream.removeListener('data', onData); finished = true; });
  stream.resume();
}

function towerServer(shape) {
  const server = http2.createServer({ settings: { initialWindowSize: MiB } });
  server.on('session', (s) => { s.setLocalWindowSize(4 * MiB); s.on('error', () => {}); });
  server.on('stream', (stream, headers) => {
    stream.on('error', () => {});
    const path = headers[':path'];
    if (path === '/ok') { stream.resume(); stream.respond({ ':status': 200 }); stream.end('ok'); return; }
    if (path === '/upload') {
      let n = 0;
      stream.on('data', (c) => { n += c.length; });
      stream.on('end', () => { stream.respond({ ':status': 200 }); stream.end(String(n)); });
      return;
    }
    // '/peer': read until the body passes CAP (never pausing), then refuse.
    let length = 0;
    const onData = (c) => {
      length += c.length;
      if (length > CAP) { stream.removeListener('data', onData); refuse(stream, shape); }
    };
    stream.on('data', onData);
    stream.once('end', () => { if (length <= CAP) { stream.respond({ ':status': 200 }); stream.end('small'); } });
  });
  return server;
}

/** A fresh tunnel-shaped session: returns the relay's client session and a teardown. */
async function connect(shape) {
  const wss = new WebSocketServer({ port: 0, perMessageDeflate: false });
  await new Promise((r) => wss.once('listening', r));
  const relay = new Promise((resolve) => wss.on('connection', (ws) => {
    ws.on('error', () => {});
    resolve(http2.connect('http://tower', { createConnection: () => createWebSocketStream(ws) }));
  }));
  const ws = new WebSocket(`ws://127.0.0.1:${wss.address().port}`, { perMessageDeflate: false });
  ws.on('error', () => {});
  const server = towerServer(shape);
  const duplex = createWebSocketStream(ws);
  duplex.on('error', () => {});
  server.emit('connection', duplex);
  const client = await relay;
  const events = [];
  client.on('error', (e) => events.push(`error ${e.code}`));
  client.on('goaway', (c) => events.push(`goaway ${c}`));
  const close = () => { client.destroy(); ws.terminate(); wss.close(); server.close(); };
  return { client, events, close };
}

function send(client, headers, bytes, slow, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let status = null;
    let answered = false;
    let tick;
    let s;
    try { s = client.request(headers); } catch (e) { resolve({ status, answered, rst: `throw ${e.code}`, ms: 0 }); return; }
    const timer = setTimeout(() => { clearInterval(tick); resolve({ status, answered, rst: 'TIMEOUT', ms: timeoutMs }); s.close(NGHTTP2_CANCEL); }, timeoutMs);
    s.on('response', (h) => { status = h[':status']; });
    s.on('data', () => {});
    s.on('end', () => { answered = true; });
    s.on('error', () => {});
    s.on('close', () => { clearTimeout(timer); clearInterval(tick); resolve({ status, answered, rst: s.rstCode, ms: Date.now() - t0 }); });
    if (!slow) { s.end(bytes ? Buffer.alloc(bytes, 0x61) : undefined); return; }
    let sent = 0;
    const piece = Buffer.alloc(16 * 1024, 0x61);
    tick = setInterval(() => {
      if (s.closed || s.destroyed) { clearInterval(tick); return; }
      if (sent >= bytes) { clearInterval(tick); s.end(); return; }
      sent += piece.length;
      s.write(piece);
    }, 20);
  });
}

const key = (r) => `${r.status}/${r.answered ? 'answered' : 'unanswered'}/rst${r.rst}`;
const tally = (rs) => Object.entries(rs.reduce((m, r) => ((m[key(r)] = (m[key(r)] ?? 0) + 1), m), {})).map(([k, v]) => `${k}x${v}`).join(' ');

const PEER = { ':method': 'POST', ':path': '/peer' };
const rows = [];
for (const shape of ['answer-then-drain', 'drain-then-answer']) {
  for (const size of [MiB, 4 * MiB]) {
    for (const slow of [false, true]) {
      for (const [mode, count] of [['in a row', Math.max(1, Math.round(50 / SCALE))], ['at once', Math.max(1, Math.round(20 / SCALE))]]) {
        const { client, events, close } = await connect(shape);
        const results = [];
        if (mode === 'in a row') {
          for (let i = 0; i < count; i++) {
            const r = await send(client, PEER, size, slow, 10_000);
            results.push(r);
            if (r.rst === 'TIMEOUT') break;
          }
        } else {
          results.push(...await Promise.all(Array.from({ length: count }, () => send(client, PEER, size, slow, 15_000))));
        }
        await new Promise((r) => setTimeout(r, 300));
        const get = await send(client, { ':method': 'GET', ':path': '/ok' }, 0, false, 5_000);
        const post = await send(client, { ':method': 'POST', ':path': '/upload' }, 8 * MiB, false, 15_000);
        const refusalsClean = results.length === count && results.every((r) => r.status === 200 && r.answered && r.rst === NGHTTP2_NO_ERROR);
        const ordinaryClean = get.status === 200 && post.status === 200 && post.answered;
        const clean = refusalsClean && ordinaryClean && events.length === 0;
        const ms = results.map((r) => r.ms).sort((a, b) => a - b);
        const row = `${process.version} ${shape} ${size / MiB}MiB ${slow ? 'slow' : 'fast'} ${mode} x${count}: ${clean ? 'CLEAN' : 'NOT CLEAN'} | refusals ${tally(results)} | close ms p50=${ms[Math.floor(ms.length / 2)]} max=${ms.at(-1)} | GET ${key(get)} POST8MiB ${key(post)} ${post.ms}ms | ${events.join(';')}`;
        console.log(row);
        rows.push({ shape, clean });
        close();
      }
    }
  }
}
for (const shape of ['answer-then-drain', 'drain-then-answer']) {
  const mine = rows.filter((r) => r.shape === shape);
  console.log(`SUMMARY ${process.version} ${shape}: ${mine.filter((r) => r.clean).length}/${mine.length} clean`);
}
process.exit(0);
