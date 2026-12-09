#!/usr/bin/env node
// Experiment 2122: open the trial architect's chat view through prefix-proxy.mjs (/t/codev-trial/)
// at desktop and phone widths, and check each thing the page needs crosses the prefix:
//
// - every request and WebSocket the page makes stays under /t/codev-trial/;
// - the stream: its content type, and the status leaving "Connecting…" (it does only once live);
// - the ask broker: a permission ask posted on the Tower's own port, as the session's hook does
//   (no model turn; Claude Code is not involved), must show as a card in the page; the card's
//   Deny answer must go back through the prefix and settle the ask;
// - the hook-only routes (ask, session) are refused when they come through the proxy;
// - the terminal underneath: Terminal shows it, over a WebSocket under the prefix, and Chat comes back.
//
//   node prefix-check.mjs <proxy-port> <out-dir>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [proxyPort, outDir] = process.argv.slice(2);
if (!proxyPort || !outDir) throw new Error('usage: prefix-check.mjs <proxy-port> <out-dir>');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../../..');
const req = createRequire(path.join(ROOT, 'packages/codev/package.json'));
const { chromium } = req('playwright');
const TOWER = 14321;
const PREFIX = '/t/codev-trial';
const RUN = fs.realpathSync(`/tmp/c2122-${TOWER}`);
const run = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();
const BASE = `http://127.0.0.1:${proxyPort}`;
const PAGE = `${BASE}${PREFIX}/workspace/${run.enc}/?view=chat`;
const IDENTITY = { kind: 'architect', workspacePath: run.ws, name: 'main' };

const results = { page: `<proxy>${PREFIX}/workspace/<enc>/?view=chat`, widths: {} };

// Hook-only routes through the proxy.
for (const route of ['ask', 'session']) {
  const r = await fetch(`${BASE}${PREFIX}/api/experiments/chat/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: IDENTITY }) });
  results[`${route}ThroughProxy`] = r.status;
}

const browser = await chromium.launch({ headless: true });
for (const [name, viewport, mobile] of [['desktop', { width: 1280, height: 860 }, false], ['phone', { width: 390, height: 844 }, true]]) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const requests = [];
  const sockets = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  page.on('websocket', (w) => sockets.push(new URL(w.url()).pathname));
  const streamType = page.waitForResponse((r) => r.url().includes('/api/experiments/chat/') && r.url().endsWith('/stream'), { timeout: 20000 })
    .then((r) => ({ path: new URL(r.url()).pathname.replace(run.enc, '<enc>'), status: r.status(), type: r.headers()['content-type'] }), () => null);
  await page.goto(PAGE);
  const r = { chatView: false };
  // At phone width the dashboard opens on its Work tab: the architect is one tap away.
  r.tappedArchitectTab = false;
  if (!(await page.locator('[data-testid="chat-view"]').isVisible().catch(() => false))) {
    await page.getByRole('tab', { name: /architect/i }).first().click({ timeout: 10000 }).then(() => { r.tappedArchitectTab = true; }, () => {});
  }
  r.chatView = await page.waitForSelector('[data-testid="chat-view"]', { timeout: 20000 }).then(() => true, () => false);
  r.statusLive = await page.waitForFunction(() => { const t = document.querySelector('[data-testid="chat-status"]')?.textContent ?? ''; return t !== '' && !/Connecting|Reconnecting/.test(t); }, null, { timeout: 20000 }).then(() => true, () => false);
  r.statusText = await page.locator('[data-testid="chat-status"]').textContent().catch(() => null);
  r.stream = await streamType;

  // The ask broker: a hook-shaped ask on the Tower's own port; the page answers it through the prefix.
  const ask = fetch(`http://127.0.0.1:${TOWER}/api/experiments/chat/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'codev-tower-key': KEY },
    body: JSON.stringify({ agent: IDENTITY, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'echo prefix-proof', description: `prefix proof (${name})` }, permission_suggestions: [] }),
  }).then((x) => x.json());
  r.askCardShown = await page.waitForSelector('[data-testid="chat-ask-permission"]', { timeout: 15000 }).then(() => true, () => false);
  const answerSeen = page.waitForRequest((q) => q.url().endsWith('/answer') && q.method() === 'POST', { timeout: 15000 }).then((q) => new URL(q.url()).pathname, () => null);
  if (r.askCardShown) await page.click('[data-testid="chat-deny"]', { timeout: 10000 }).catch(() => {});
  r.answerPath = await answerSeen;
  const settled = await Promise.race([ask, new Promise((res) => setTimeout(() => res(null), 15000))]);
  r.askSettled = settled ? { by: settled.by, decision: settled.decision?.decision?.behavior ?? settled.decision?.behavior ?? (settled.decision ? 'answered' : null) } : null;
  await page.screenshot({ path: path.join(outDir, `prefix-${name}-chat.png`) });

  // The terminal underneath, and back.
  await page.click('[data-testid="chat-open-terminal"]', { timeout: 10000 }).catch(() => {});
  // The terminal draws on a canvas (no DOM text): it is shown when its xterm element is visible.
  r.terminalShown = await page.waitForSelector('.xterm', { state: 'visible', timeout: 15000 }).then(() => true, () => false);
  await page.screenshot({ path: path.join(outDir, `prefix-${name}-terminal.png`) });
  await page.click('[data-testid="chat-back"]', { timeout: 10000 }).catch(() => {});
  r.backToChat = await page.waitForSelector('[data-testid="chat-view"]', { timeout: 10000 }).then(() => true, () => false);
  r.sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

  const all = [...requests, ...sockets];
  r.requests = all.length;
  r.outsidePrefix = all.filter((p) => !p.startsWith(`${PREFIX}/`));
  r.sockets = [...new Set(sockets.map((p) => p.replace(run.enc, '<enc>').replace(/terminal\/[^/]+$/, 'terminal/<id>')))];
  results.widths[name] = r;
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify(results, null, 2));
