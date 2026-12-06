#!/usr/bin/env node
/**
 * Spec 2093 (R11): a stand-in for Claude's usage endpoint, for a browser suite's Tower, which names
 * it as `CODEV_TOWER_CLAUDE_USAGE_URL` (Tower calls only a loopback host there).
 *
 *   node stub-claude-usage-server.mjs <port>
 *
 * Listens on 127.0.0.1. `GET /api/oauth/usage` answers in the endpoint's recorded shape with made-up
 * figures (5-hour 31%, weekly 58%, weekly Opus 17%); `GET /health` answers for Playwright's start
 * check; anything else is a 404. It never looks at the token it is sent.
 */

import http from 'node:http';

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  process.stderr.write('usage: stub-claude-usage-server.mjs <port>\n');
  process.exit(2);
}

const HOUR = 60 * 60 * 1000;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  if (req.method === 'GET' && req.url === '/api/oauth/usage') {
    const now = Date.now();
    const weekly = new Date(now + 70 * HOUR).toISOString();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      five_hour: { utilization: 31, resets_at: new Date(now + 2 * HOUR).toISOString() },
      seven_day: { utilization: 58, resets_at: weekly },
      limits: [{ kind: 'weekly', percent: 17, resets_at: weekly, scope: { model: { display_name: 'Opus' } } }],
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(port, '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
