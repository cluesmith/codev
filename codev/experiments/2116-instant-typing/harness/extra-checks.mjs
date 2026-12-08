#!/usr/bin/env node
/**
 * Experiment 2116, two checks beyond measure.mjs:
 *   1. B and hidden input: what local echo shows while bash's `read -s` has echo off.
 *   2. A on a phone-sized touch viewport (layout with the existing virtual keys).
 *
 *   node codev/experiments/2116-instant-typing/harness/extra-checks.mjs --run /tmp/c2116-14310 \
 *        --out codev/experiments/2116-instant-typing/results
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}
const RUN_DIR = arg('run', '/tmp/c2116-14310');
const OUT = arg('out', 'codev/experiments/2116-instant-typing/results');
const require = createRequire(path.join(process.cwd(), 'packages/codev/package.json'));
const { chromium } = require('playwright');
const run = JSON.parse(fs.readFileSync(path.join(RUN_DIR, 'run.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const control = async (p) => (await fetch(`http://127.0.0.1:${run.control}${p}`)).json();
const url = (target, typing) => `http://localhost:${run.proxy}/workspace/${run[target]}/?typinglab=1${typing ? `&typing=${typing}` : ''}`;
const result = {};

const browser = await chromium.launch({ headless: true });
try {
  // 1. B with echo off.
  {
    await control('/delay?ms=0');
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(url('bash', 'b'));
    await page.waitForFunction(() => window.__typingLab?.terminals.size > 0);
    await page.waitForSelector('.terminal-status-connected');
    await sleep(1500);
    await page.locator('.xterm-helper-textarea').first().focus();
    await page.keyboard.press('Control+U');
    await page.keyboard.type('read -s -p "fixture passphrase: " X');
    await page.keyboard.press('Enter');
    await control('/delay?ms=100');
    // Wait out B's pause (1.5 × RTT + 100 ms; RTT starts at 1,000 ms until learned), as a person
    // reading a password prompt would, so this tests the hidden input and not the pause rule.
    await sleep(2500);
    const before = await page.evaluate(() => [...window.__typingLab.terminals.values()][0].echo.log.length);
    const word = 'notarealsecret';
    let shot = false;
    for (const ch of word) {
      await page.keyboard.type(ch);
      await sleep(120);
      if (!shot && ch === 'l') {
        // The prompt is on the cursor's row: clip the rows around it.
        const box = await page.evaluate(() => {
          const t = [...window.__typingLab.terminals.values()][0];
          const r = t.term.element.querySelector('.xterm-screen').getBoundingClientRect();
          const cellH = r.height / t.term.rows;
          return { x: r.left, y: r.top + Math.max(0, t.term.buffer.active.cursorY - 4) * cellH, width: Math.min(700, r.width), height: cellH * 6 };
        });
        await page.screenshot({ path: path.join(OUT, 'b-hidden-input.png'), clip: box });
        shot = true;
      }
    }
    await sleep(3500);
    const recs = await page.evaluate((from) => [...window.__typingLab.terminals.values()][0].echo.log.slice(from).map((r) => ({ ...r })), before);
    const skips = await page.evaluate(() => [...window.__typingLab.terminals.values()][0].echo.skips.slice(-20));
    const rtt = await page.evaluate(() => [...window.__typingLab.terminals.values()][0].echo.rttEstimateMs);
    await page.keyboard.press('Enter');
    await sleep(800); // let the Enter through the proxy's delay before the page closes
    await control('/delay?ms=0');
    result.hiddenInput = {
      typed: word.length,
      predictedAndShown: recs.filter((r) => r.paintedAt !== null).length,
      outcomes: recs.reduce((m, r) => ((m[r.outcome] = (m[r.outcome] ?? 0) + 1), m), {}),
      shownForMs: recs.map((r) => Math.round((r.settledAt ?? r.paintedAt) - r.paintedAt)),
      skips: skips.map((k) => `${k.reason}:${k.key}`),
      rttEstimate: Math.round(rtt),
    };
    console.log('hidden input:', JSON.stringify(result.hiddenInput));
    await ctx.close();
  }
  // 2. A on a phone-sized touch viewport.
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.goto(url('bash', 'a'));
    // The phone layout opens on the Work tab; the terminal mounts when its tab is chosen.
    await page.getByText('Architect', { exact: false }).first().tap();
    await page.waitForFunction(() => window.__typingLab?.terminals.size > 0);
    await page.waitForSelector('.terminal-status-connected');
    await sleep(1500);
    const box = page.locator('[data-testid=typing-line-input]');
    const visible = { box: await box.isVisible(), virtualKeys: await page.locator('.virtual-keyboard').isVisible().catch(() => false) };
    await box.tap();
    await page.keyboard.type('echo typed on a phone');
    await page.screenshot({ path: path.join(OUT, 'a-phone.png') });
    await page.keyboard.press('Enter');
    await sleep(800);
    result.phone = visible;
    console.log('phone:', JSON.stringify(visible));
    await ctx.close();
  }
  // 3. C's size: a terminal with full scrollback (3,000 coloured fixture lines printed in bash),
  //    then a fresh open: what Tower replays, and the time to paint it.
  {
    await control('/delay?ms=0');
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    let page = await ctx.newPage();
    await page.goto(url('bash', ''));
    await page.waitForFunction(() => window.__typingLab?.terminals.size > 0);
    await page.waitForSelector('.terminal-status-connected');
    await sleep(1500);
    await page.locator('.xterm-helper-textarea').first().focus();
    await page.keyboard.press('Control+E');
    await page.keyboard.press('Control+U');
    await page.keyboard.type("for i in $(seq 1 3000); do printf '\\033[3%dm%04d fixture output line for the screen size check, eighty-ish columns wide\\033[0m\\n' $((i % 7 + 1)) $i; done");
    await page.keyboard.press('Enter');
    await sleep(4000);
    await ctx.close();
    const sizes = [];
    for (const delay of [0, 100, 300]) {
      const c2 = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      await c2.addInitScript(() => {
        const O = (window.__open = { wsOpen: null, firstData: null, bytes: 0, firstPaint: null });
        const Native = window.WebSocket;
        window.WebSocket = class extends Native {
          constructor(...a) {
            super(...a);
            if (String(a[0]).includes('/ws/terminal/')) {
              this.addEventListener('open', () => { O.wsOpen ??= performance.now(); });
              this.addEventListener('message', (ev) => {
                const d = new Uint8Array(ev.data);
                if (d[0] === 1) { O.firstData ??= performance.now(); if (performance.now() - O.firstData < 3000) O.bytes += d.length - 1; }
              });
            }
          }
        };
        const poll = setInterval(() => {
          const t = window.__typingLab && [...window.__typingLab.terminals.values()][0];
          if (!t) return;
          clearInterval(poll);
          t.term.onRender(() => {
            if (O.firstPaint !== null || O.firstData === null) return;
            const b = t.term.buffer.active;
            if (!(b.getLine(b.viewportY + t.term.rows - 2)?.translateToString(true) ?? '').trim() && b.length < 100) return;
            requestAnimationFrame(() => { O.firstPaint ??= performance.now(); });
          });
        }, 2);
      });
      page = await c2.newPage();
      await page.goto(url('bash', '')); // warm the cache at no delay
      await page.waitForFunction(() => window.__open.firstPaint !== null, null, { timeout: 30000 });
      await control(`/delay?ms=${delay}`);
      await page.reload();
      await page.waitForFunction(() => window.__open.firstPaint !== null, null, { timeout: 60000 });
      await sleep(3500);
      const o = await page.evaluate(() => ({ ...window.__open }));
      const lines = await page.evaluate(() => { const t = [...window.__typingLab.terminals.values()][0]; return t.term.buffer.active.length; });
      sizes.push({ delay, replayBytes: o.bytes, bufferLines: lines, navToPaint: Math.round(o.firstPaint), firstDataToPaint: Math.round(o.firstPaint - o.firstData) });
      await control('/delay?ms=0');
      await c2.close();
    }
    result.fullScrollback = sizes;
    console.log('full scrollback:', JSON.stringify(sizes));
  }
} finally {
  await control('/delay?ms=0').catch(() => {});
  await browser.close();
}
fs.writeFileSync(path.join(OUT, 'raw', 'extra-checks.json'), JSON.stringify(result, null, 1));
