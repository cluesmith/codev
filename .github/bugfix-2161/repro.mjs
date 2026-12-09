// THROWAWAY (issue #2161 bisect; removed before merge). HTTP/2 over a `ws` WebSocket
// stream, as Tower's tunnel does it: the relay is the h2 client, the Tower the h2 server.
// The Tower's WebSocket is cut at a sweep of delays after auth_ok, and every uncaught
// exception is counted per Tower teardown style:
//
// - `bare`: the test fake Tower's pattern: nothing reacts to the socket closing, so the
//   duplex delivers EOF, net auto-ends the writable side, and http2 may still write.
// - `destroy-first`: TunnelClient's pattern: a 'close' listener registered BEFORE
//   createWebSocketStream destroys the h2 session and the duplex, so no EOF is delivered.
//
//   node repro.mjs [cycles-per-delay]     (needs `ws` resolvable from this file)
import http from 'node:http';
import http2 from 'node:http2';
import { createRequire } from 'node:module';
import { appendFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { WebSocketServer, WebSocket, createWebSocketStream } = require('ws');

const PER = Number(process.argv[2] ?? 10);
const DELAYS = [-1, 0, 1, 2, 3, 4, 5, 6, 8, 12];
const STYLES = ['bare', 'destroy-first'];
let style = 'setup';
let delay = null;
const counts = new Map(); // `${style}|${delay}|${code}` -> n
process.on('uncaughtException', (err) => {
  const k = `${style}|${delay}|${err.code ?? err.message}`;
  counts.set(k, (counts.get(k) ?? 0) + 1);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = http.createServer();
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => {
  ws.on('error', () => {});
  ws.once('message', () => {
    ws.send(JSON.stringify({ type: 'auth_ok' }));
    const s = createWebSocketStream(ws);
    s.on('error', () => {});
    const h2 = http2.connect('http://localhost', { createConnection: () => s });
    h2.on('error', () => {});
    ws.on('close', () => { if (!h2.destroyed) h2.destroy(); });
  });
}));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `ws://127.0.0.1:${server.address().port}`;

async function tower(styleName, delayMs) {
  const ws = new WebSocket(url, { perMessageDeflate: false });
  ws.on('error', () => {});
  let h2session = null;
  let duplex = null;
  if (styleName === 'destroy-first') {
    ws.on('close', () => { h2session?.destroy(); duplex?.destroy(); });
  }
  await new Promise((resolve) => {
    ws.once('open', () => ws.send(JSON.stringify({ type: 'auth' })));
    ws.once('message', () => {
      duplex = createWebSocketStream(ws);
      duplex.on('error', () => {});
      const h2 = http2.createServer();
      h2.on('session', (s) => { h2session = s; s.on('error', () => {}); });
      h2.emit('connection', duplex);
      const cut = () => { ws.terminate(); resolve(); };
      if (delayMs < 0) setImmediate(cut); else setTimeout(cut, delayMs);
    });
  });
  await sleep(25);
}

for (const s of STYLES) {
  style = s;
  for (const d of DELAYS) {
    delay = d;
    for (let i = 0; i < PER; i++) await tower(s, d);
  }
}
style = 'end';
delay = null;
await sleep(300);

const total = DELAYS.length * PER;
const lines = [];
for (const s of STYLES) {
  const mine = [...counts].filter(([k]) => k.startsWith(`${s}|`));
  const asserts = mine.filter(([k]) => k.endsWith('|ERR_INTERNAL_ASSERTION')).reduce((n, [, v]) => n + v, 0);
  const other = mine.filter(([k]) => !k.endsWith('|ERR_INTERNAL_ASSERTION')).map(([k, v]) => `${k.split('|').slice(1).join(':')}=${v}`);
  const byDelay = mine.map(([k, v]) => `d${k.split('|')[1]}=${v}`).join(' ');
  lines.push(`RESULT node=${process.version} platform=${process.platform} style=${s} assertions=${asserts}/${total}${other.length ? ` other=[${other.join(' ')}]` : ''}${byDelay ? ` (${byDelay})` : ''}`);
}
const stray = [...counts].filter(([k]) => !STYLES.some((s) => k.startsWith(`${s}|`)));
if (stray.length) lines.push(`RESULT node=${process.version} stray=${stray.map(([k, v]) => `${k}=${v}`).join(' ')}`);
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.map((l) => `- \`${l}\``).join('\n') + '\n');
wss.close();
server.closeAllConnections();
server.close();
process.exit(0);
