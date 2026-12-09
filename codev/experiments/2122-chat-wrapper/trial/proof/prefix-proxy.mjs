#!/usr/bin/env node
// Experiment 2122: a local stand-in for Codev Cloud's /t/<name>/ path, in front of the trial Tower
// (127.0.0.1:14321), listening on 127.0.0.1 only. It does what the two real hops do to a request:
//
// - Codev Cloud's /t/<name>/ route (read, not run): a bare /t/<name> is redirected to /t/<name>/; the path after the prefix is rebuilt from its segments,
//   so a trailing slash is dropped; the query is kept; the response body is passed on as it comes;
// - the Tower's tunnel client (packages/codev/src/agent-farm/lib/tunnel-client.ts): management
//   paths are refused, any inbound copy of its own headers is dropped, and Host, the tunnel marker
//   (x-codev-tunnel-proxy: 1) and the trial Tower's local key are stamped.
//
// WebSockets are forwarded the same way. Every request is logged as JSON lines.
//
//   node prefix-proxy.mjs <port-file> <request-log> [name]
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

const [portFile, logFile, name = 'codev-trial'] = process.argv.slice(2);
if (!portFile || !logFile) throw new Error('usage: prefix-proxy.mjs <port-file> <request-log> [name]');
const TOWER = 14321;
const PREFIX = `/t/${name}`;
const RUN = fs.realpathSync(`/tmp/c2122-${TOWER}`);
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();
const BLOCKED = /(^|\/)api\/(tunnel\/|ide(\/|$)|shutdown(\/|$)|agent-lifecycle(\/|$))/;
const CLIENT_OWNED = new Set(['x-codev-tunnel-proxy', 'codev-tower-key', 'codev-web-key', 'host']);
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade']);

const log = (e) => fs.appendFileSync(logFile, JSON.stringify({ t: Date.now(), ...e }) + '\n');

/** The path sent to the Tower, or a reason it is not sent. */
function upstream(rawUrl) {
  const u = new URL(rawUrl, 'http://proxy.invalid');
  if (u.pathname === PREFIX) return { redirect: `${PREFIX}/${u.search}` };
  if (!u.pathname.startsWith(`${PREFIX}/`)) return { refuse: 404, why: 'outside-prefix' };
  const segments = u.pathname.slice(PREFIX.length).split('/').filter(Boolean);
  const target = (segments.length ? `/${segments.join('/')}` : '/') + u.search;
  if (BLOCKED.test(target.split('?')[0])) return { refuse: 403, why: 'tunnel-blocked' };
  return { target };
}

function stamp(headers, keepUpgrade) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (CLIENT_OWNED.has(lk)) continue;
    if (!keepUpgrade && HOP.has(lk)) continue;
    out[lk] = v;
  }
  out.host = `localhost:${TOWER}`;
  out['x-codev-tunnel-proxy'] = '1';
  out['codev-tower-key'] = KEY;
  return out;
}

const server = http.createServer((req, res) => {
  const u = upstream(req.url);
  if (u.redirect) { log({ method: req.method, url: req.url, redirect: u.redirect }); res.writeHead(308, { location: u.redirect }); return res.end(); }
  if (u.refuse) { log({ method: req.method, url: req.url, refused: u.why }); res.writeHead(u.refuse); return res.end(); }
  const up = http.request({ host: '127.0.0.1', port: TOWER, method: req.method, path: u.target, headers: stamp(req.headers, false) }, (ur) => {
    log({ method: req.method, url: req.url, target: u.target, status: ur.statusCode, type: ur.headers['content-type'] ?? null });
    const headers = { ...ur.headers };
    for (const h of HOP) delete headers[h];
    res.writeHead(ur.statusCode ?? 502, headers);
    ur.pipe(res);
  });
  up.on('error', (e) => { log({ method: req.method, url: req.url, error: e.message }); if (!res.headersSent) res.writeHead(502); res.end(); });
  res.on('close', () => up.destroy());
  req.pipe(up);
});

server.on('upgrade', (req, socket, head) => {
  const u = upstream(req.url);
  if (!u.target) { log({ ws: true, url: req.url, refused: u.why ?? 'redirect' }); return socket.destroy(); }
  const headers = stamp(req.headers, true);
  const lines = [`${req.method} ${u.target} HTTP/1.1`, ...Object.entries(headers).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`), '', ''];
  const up = net.connect(TOWER, '127.0.0.1', () => {
    up.write(lines.join('\r\n'));
    if (head?.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  log({ ws: true, url: req.url, target: u.target });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
});

server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(portFile, String(server.address().port));
});
