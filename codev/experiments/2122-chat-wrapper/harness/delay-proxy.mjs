#!/usr/bin/env node
/**
 * Delay proxy (copied unchanged from Experiment 2116, builder/experiment-2116; used by Experiment
 * 2122 to drop the browser's connection for the input checks): a TCP proxy that adds a one-way delay to every chunk, in each
 * direction, keeping order. Not a load tool: one browser, one Tower.
 *
 *   node delay-proxy.mjs --listen 14211 --target 14210 --control 14212 [--delay 0]
 *
 * Control (HTTP on 127.0.0.1:<control>):
 *   GET /delay?ms=300      set the one-way delay for chunks from now on
 *   GET /drop?mode=reset&ms=4000   close every connection and refuse new ones for 4 s
 *   GET /drop?mode=stall&ms=4000   hold every byte, both ways, for 4 s, then release in order
 *   GET /state             {delay, dropUntil, mode, connections}
 *
 * Binds 127.0.0.1 only.
 */
import net from 'node:net';
import http from 'node:http';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

const LISTEN = Number(arg('listen'));
const TARGET = Number(arg('target'));
const CONTROL = Number(arg('control'));
let delayMs = Number(arg('delay', '0'));
if (!LISTEN || !TARGET || !CONTROL) {
  console.error('usage: delay-proxy.mjs --listen <port> --target <port> --control <port> [--delay ms]');
  process.exit(2);
}
if ([LISTEN, TARGET, CONTROL].includes(4100)) {
  console.error('refusing: port 4100 is the live Tower');
  process.exit(2);
}

/** reset: refuse/close until resetUntil. stall: hold bytes until stallUntil. */
let resetUntil = 0;
let stallUntil = 0;
const pairs = new Set();

/**
 * A one-direction pipe: each chunk is due at max(arrival + delay, stall end, previous due time)
 * and leaves through ONE FIFO queue drained by one timer, so order is kept when the delay changes
 * or a stall ends. (A timer per chunk does not keep it: chunks held by a stall share a due time
 * but were scheduled with different durations, and Node does not order timers across durations.
 * The first version did that and scrambled keys released by a stall.)
 */
function delayedPipe(from, to) {
  const queue = [];
  let lastDue = 0;
  let timer = null;
  const drain = () => {
    timer = null;
    const now = Date.now();
    while (queue.length && queue[0].due <= now) {
      const item = queue.shift();
      if (item.end) to.end();
      else if (!to.destroyed) to.write(item.chunk);
    }
    if (queue.length) timer = setTimeout(drain, queue[0].due - now);
  };
  const push = (item) => {
    const now = Date.now();
    item.due = Math.max(now + delayMs, stallUntil, lastDue);
    lastDue = item.due;
    queue.push(item);
    if (!timer) timer = setTimeout(drain, Math.max(0, queue[0].due - now));
  };
  from.on('data', (chunk) => push({ chunk }));
  from.on('end', () => push({ end: true }));
}

const server = net.createServer((client) => {
  if (Date.now() < resetUntil) {
    client.destroy();
    return;
  }
  const upstream = net.connect(TARGET, '127.0.0.1');
  const pair = { client, upstream };
  pairs.add(pair);
  const close = () => {
    pairs.delete(pair);
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close);
  upstream.on('error', close);
  client.on('close', close);
  upstream.on('close', close);
  delayedPipe(client, upstream);
  delayedPipe(upstream, client);
});
server.listen(LISTEN, '127.0.0.1', () => {
  console.log(`delay-proxy listening 127.0.0.1:${LISTEN} -> 127.0.0.1:${TARGET}, control :${CONTROL}, delay ${delayMs}ms`);
});

const control = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const ms = Number(url.searchParams.get('ms') ?? 0);
  if (url.pathname === '/delay') {
    delayMs = Math.max(0, ms);
  } else if (url.pathname === '/drop') {
    const mode = url.searchParams.get('mode') ?? 'reset';
    if (mode === 'reset') {
      resetUntil = Date.now() + ms;
      for (const p of [...pairs]) {
        p.client.destroy();
        p.upstream.destroy();
      }
      pairs.clear();
    } else if (mode === 'stall') {
      stallUntil = Date.now() + ms;
    } else {
      res.writeHead(400).end('mode must be reset or stall');
      return;
    }
    console.log(`drop ${mode} for ${ms}ms`);
  } else if (url.pathname !== '/state') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ delay: delayMs, resetUntil, stallUntil, connections: pairs.size }));
});
control.listen(CONTROL, '127.0.0.1');
