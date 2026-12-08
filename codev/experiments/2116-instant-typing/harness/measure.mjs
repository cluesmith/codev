#!/usr/bin/env node
/**
 * Experiment 2116 measurement harness. One headless Chromium, against the scratch Tower through
 * the delay proxy (harness/scratch-tower.sh). Real key events from Playwright; the page measures.
 *
 *   node codev/experiments/2116-instant-typing/harness/measure.mjs --run /tmp/c2116-14310 \
 *        --out codev/experiments/2116-instant-typing/results/raw [--only latency,corpus,open,afunc]
 *
 * Never presses Enter in Claude Code. Fixture text only.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}
const RUN_DIR = arg('run', '/tmp/c2116-14310');
const OUT = arg('out', 'codev/experiments/2116-instant-typing/results/raw');
const ONLY = new Set((arg('only', 'latency,drops,corpus,open,afunc')).split(','));
const TARGETS = (arg('targets', 'bash,claude')).split(',');
const DELAYS = (arg('delays', '0,100,300,600')).split(',').map(Number);
const ROOT = process.cwd();
const require = createRequire(path.join(ROOT, 'packages/codev/package.json'));
const { chromium } = require('playwright');
const run = JSON.parse(fs.readFileSync(path.join(RUN_DIR, 'run.json'), 'utf8'));
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const control = async (p) => (await fetch(`http://127.0.0.1:${run.control}${p}`)).json();
const setDelay = (ms) => control(`/delay?ms=${ms}`);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const FIXTURE = 'the quick brown fox jumps over'; // 30 keys
const FIXTURE_LONG = 'pack my box with five dozen liquor jugs and then some'; // 53 keys, drop runs
const ANCHOR = { bash: '$ ', claude: '❯ ' };

function url(target, mode) {
  const typing = mode === 'today' ? '' : `&typing=${mode === 'ab' ? 'a,b' : mode}`;
  return `http://localhost:${run.proxy}/workspace/${run[target]}/?typinglab=1${typing}`;
}

// ---------------------------------------------------------------- in-page probe

/** Installed in the page: records keydowns, terminal-visible paints, box paints. */
function installProbe({ anchor }) {
  const t = [...window.__typingLab.terminals.values()][0];
  const term = t.term;
  const P = (window.__probe = {
    anchor,
    keys: [], // { key, ts, typed } typed = expected terminal text after this key
    visible: {}, // key index -> paint ts (terminal shows the prefix)
    boxPaint: {}, // key index -> paint ts (A's box shows it)
    lineVisible: null, // { text, ts } for whole-line checks
    watchLine: null,
    typed: '',
    renders: 0,
  });
  const rowText = () => {
    const b = term.buffer.active;
    return (b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? '').replace(/ /g, ' ');
  };
  const screenText = () => {
    const b = term.buffer.active;
    const out = [];
    for (let r = 0; r < term.rows; r++) out.push((b.getLine(b.viewportY + r)?.translateToString(true) ?? '').replace(/ /g, ' '));
    return out.join('\n');
  };
  // The prefix is on the cursor's row AND the cursor is past it: a trailing space is otherwise
  // indistinguishable from Claude Code's fake cursor (an inverse-video space).
  const shows = (row, typed) => {
    const at = row.indexOf(P.anchor + typed);
    return at >= 0 && term.buffer.active.cursorX >= at + P.anchor.length + typed.length;
  };
  P.rowText = rowText;
  P.screenText = screenText;
  P.tracking = true;
  document.addEventListener('keydown', (e) => {
    if (!P.tracking) return;
    const before = t.droppedKeys();
    const k = { key: e.key, ts: e.timeStamp, typed: P.typed, target: e.target?.dataset?.testid ?? e.target?.className ?? '', dropped: false };
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) k.typed = P.typed + e.key;
    else if (e.key === 'Backspace') k.typed = P.typed.slice(0, -1);
    P.typed = k.typed;
    P.keys.push(k);
    // xterm handles the key after this capture listener: if the closed socket swallowed it, it is
    // not in what the terminal can show, so take it out of the expected text again.
    setTimeout(() => {
      if (t.droppedKeys() > before) {
        k.dropped = true;
        if (k.key.length === 1) P.typed = P.typed.slice(0, -1);
      }
    }, 0);
  }, true);
  // Socket status over time (the status dot's class).
  P.status = [];
  const dot = document.querySelector('.terminal-status-icon');
  if (dot) {
    const note = () => P.status.push({ ts: performance.now(), cls: (dot.getAttribute('class') ?? '').match(/terminal-status-(connected|reconnecting|disconnected)/)?.[1] });
    note();
    new MutationObserver(note).observe(dot, { attributes: true, attributeFilter: ['class'] });
  }
  term.onRender(() => {
    P.renders++;
    const row = rowText();
    const fresh = [];
    for (let i = 0; i < P.keys.length; i++) {
      if (P.visible[i] !== undefined) continue;
      const k = P.keys[i];
      if (k.key.length !== 1 || k.dropped || k.target === 'typing-line-input') continue;
      if (shows(row, k.typed)) fresh.push(i);
    }
    let line = false;
    if (P.watchLine && !P.lineVisible && screenText().includes(P.watchLine)) line = true;
    if (fresh.length || line) {
      requestAnimationFrame(() => {
        const now = performance.now();
        for (const i of fresh) if (P.visible[i] === undefined) P.visible[i] = now;
        if (line && !P.lineVisible) P.lineVisible = { text: P.watchLine, ts: now };
      });
    }
  });
  const box = document.querySelector('[data-testid=typing-line-input]');
  if (box) {
    box.addEventListener('input', () => {
      const idx = P.keys.length - 1;
      requestAnimationFrame(() => {
        if (P.boxPaint[idx] === undefined) P.boxPaint[idx] = performance.now();
      });
    });
  }
  return { cols: term.cols, rows: term.rows };
}

// ---------------------------------------------------------------- page helpers

async function openPage(browser, target, mode, { context } = {}) {
  const ctx = context ?? (await browser.newContext({ viewport: { width: 1400, height: 900 } }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log('pageerror', String(e).slice(0, 200)));
  await page.goto(url(target, mode));
  await page.waitForFunction(() => window.__typingLab?.terminals.size > 0, null, { timeout: 30000 });
  await waitReady(page, target);
  return { ctx, page };
}

async function waitReady(page, target) {
  const want = target === 'bash' ? '$ ' : '❯';
  await page.waitForFunction((w) => {
    const t = window.__typingLab && [...window.__typingLab.terminals.values()][0];
    if (!t) return false;
    const b = t.term.buffer.active;
    for (let r = 0; r < t.term.rows; r++) {
      if ((b.getLine(b.viewportY + r)?.translateToString(true) ?? '').includes(w)) return true;
    }
    return false;
  }, want, { timeout: 30000 });
  await page.waitForSelector('.terminal-status-connected', { timeout: 30000 });
  await sleep(700);
}

async function focusTerminal(page) {
  await page.locator('.xterm-helper-textarea').first().focus();
}

async function focusBox(page) {
  await page.locator('[data-testid=typing-line-input]').focus();
}

async function typeKeys(page, text, intervalMs, onKey) {
  let i = 0;
  for (const ch of text) {
    await page.keyboard.type(ch);
    if (onKey) await onKey(i);
    i++;
    await sleep(intervalMs);
  }
}

/**
 * Clear what the terminal's line holds, from its end (the cursor may be mid-line): Ctrl+E then
 * Ctrl+U in bash; End then Backspaces in Claude Code. Never Enter, never Esc.
 */
async function clearLine(page, target, n = 0) {
  await focusTerminal(page);
  if (target === 'bash') {
    await page.keyboard.press('Control+E');
    await page.keyboard.press('Control+U');
  } else {
    await page.keyboard.press('End');
    await sleep(50);
    for (let i = 0; i < n; i++) {
      await page.keyboard.press('Backspace');
      await sleep(8);
    }
  }
}

/** Clear whatever an earlier run left, from the line's end. */
async function resetLine(page, target) {
  const row = await page.evaluate(() => window.__probe.rowText());
  const left = row.replace(/^.*?(\$|❯) ?/, '').trimEnd().length;
  if (left > 0) await clearLine(page, target, left + 4);
}

/** The line must be empty before a run; fail loudly otherwise (a dirty line skews everything after it). */
async function assertEmptyLine(page, target, timeoutMs = 8000) {
  const want = target === 'bash' ? '$' : '❯';
  if (await waitRowIs(page, want, timeoutMs)) return;
  const row = await page.evaluate(() => window.__probe.rowText());
  throw new Error(`${target}: the line is not empty: ${JSON.stringify(row)}`);
}

async function waitRowIs(page, expected, timeoutMs) {
  try {
    await page.waitForFunction((e) => window.__probe.rowText().trimEnd() === e, expected, { timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

function stats(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0 };
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1) + 0.5))];
  return { n: v.length, median: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), min: +v[0].toFixed(1), max: +v[v.length - 1].toFixed(1) };
}

async function collect(page) {
  return page.evaluate(() => {
    const P = window.__probe;
    const t = [...window.__typingLab.terminals.values()][0];
    return {
      keys: P.keys,
      status: P.status,
      visible: P.visible,
      boxPaint: P.boxPaint,
      lineVisible: P.lineVisible,
      echo: t.echo ? { log: t.echo.log.map((r) => ({ ...r })), skips: t.echo.skips, rtt: t.echo.rttEstimateMs } : null,
      dropped: t.droppedKeys(),
      box: document.querySelector('[data-testid=typing-line-input]')?.value ?? null,
      row: P.rowText(),
    };
  });
}

/** Per-key latencies for one run. */
function perKey(data, mode) {
  const rows = [];
  const echoLog = data.echo?.log ?? [];
  const used = new Set();
  data.keys.forEach((k, i) => {
    if (k.key.length !== 1) return;
    const r = { i, key: k.key, ts: k.ts, dropped: k.dropped, terminal: data.visible[i] !== undefined ? data.visible[i] - k.ts : null };
    if (mode === 'a' || mode === 'ab') r.box = data.boxPaint[i] !== undefined ? data.boxPaint[i] - k.ts : null;
    if (mode === 'b' || mode === 'ab') {
      const rec = echoLog.find((e) => !used.has(e.id) && e.ch === k.key && e.typedAt >= k.ts - 1 && e.typedAt - k.ts < 200);
      if (rec) {
        used.add(rec.id);
        r.predicted = rec.paintedAt !== null ? rec.paintedAt - k.ts : null;
        r.outcome = rec.outcome;
      } else r.outcome = 'not-predicted';
      // What the person sees first: the prediction if made, else the agent's echo.
      r.b = r.predicted ?? r.terminal;
    }
    rows.push(r);
  });
  return rows;
}

function echoSummary(echo) {
  if (!echo) return null;
  const c = (f) => echo.log.filter(f).length;
  return {
    predicted: echo.log.length,
    confirmed: c((r) => r.outcome === 'confirmed'),
    withdrawn: c((r) => r.outcome === 'withdrawn'),
    withdrawnFirst: c((r) => r.outcome === 'withdrawn' && !r.cascade),
    withdrawnCascade: c((r) => r.outcome === 'withdrawn' && r.cascade),
    jumps: c((r) => r.withdrawnKind === 'jump'),
    lateConfirm: c((r) => r.lateConfirm),
    erased: c((r) => r.outcome === 'erased'),
    disconnected: c((r) => r.outcome === 'disconnected'),
    pending: c((r) => r.outcome === 'pending'),
    skippedPaused: echo.skips.filter((s) => s.reason === 'paused').length,
    pauses: echo.skips.filter((s) => s.reason === 'pause-start').map((s) => s.key),
    rttEstimate: Math.round(echo.rtt),
  };
}

// ---------------------------------------------------------------- scenarios

/** Today / A / B at one delay: 30 keys at 120 ms. */
async function latencyRun(browser, target, mode, delay, { drop } = {}) {
  await setDelay(0);
  const { ctx, page } = await openPage(browser, target, mode);
  const geom = await page.evaluate(installProbe, { anchor: ANCHOR[target] });
  await resetLine(page, target);
  await assertEmptyLine(page, target);
  await setDelay(delay);
  await sleep(500 + 2 * delay);
  const text = drop ? FIXTURE_LONG : FIXTURE;
  if (mode === 'a' || mode === 'ab') await focusBox(page);
  else await focusTerminal(page);
  const t0 = Date.now();
  await typeKeys(page, text, 120, async (i) => {
    if (drop && i === 10) void control(`/drop?mode=${drop}&ms=3000`);
  });
  const typingMs = Date.now() - t0;
  // Settle: everything typed visible, or a timeout.
  const settleMs = drop ? 9000 : 2500 + 4 * delay;
  if (mode === 'a' || mode === 'ab') {
    await sleep(300);
  } else {
    await page.waitForFunction((n) => {
      const P = window.__probe;
      return Object.keys(P.visible).length >= n;
    }, [...text].length, { timeout: settleMs }).catch(() => {});
    await sleep(drop ? 2000 : 300);
  }
  let line = null;
  if (mode === 'a' || mode === 'ab') {
    // Wait to be connected again (drop runs), then send the line: Enter in bash, Alt+Enter
    // (into the agent's box, no submit) in Claude Code. Time the line's arrival on screen.
    await page.waitForSelector('.terminal-status-connected', { timeout: 30000 }).catch(() => {});
    await sleep(500);
    const boxBefore = await page.evaluate(() => document.querySelector('[data-testid=typing-line-input]').value);
    await page.evaluate((w) => { window.__probe.watchLine = w; window.__probe.tracking = false; }, ANCHOR[target] + text);
    await focusBox(page);
    const tLine = await page.evaluate(() => performance.now());
    await page.keyboard.press(target === 'bash' ? 'Enter' : 'Alt+Enter');
    await page.waitForFunction(() => window.__probe.lineVisible, null, { timeout: 5000 + 4 * delay }).catch(() => {});
    const lv = await page.evaluate(() => window.__probe.lineVisible);
    line = { boxBefore, boxIntact: boxBefore === text, enterToVisible: lv ? lv.ts - tLine : null };
  }
  const data = await collect(page);
  const keys = perKey(data, mode);
  // Clean up the line for the next run.
  await setDelay(0);
  await sleep(2 * delay + 300);
  if (target === 'claude') {
    const leftover = (data.row.replace(/^.*❯ /, '').trimEnd()).length || [...text].length;
    await clearLine(page, target, mode === 'a' || mode === 'ab' ? [...text].length + 2 : leftover + 2);
  } else {
    await clearLine(page, target);
  }
  await assertEmptyLine(page, target);
  await ctx.close();
  const summary = {
    terminal: stats(keys.map((k) => k.terminal)),
    box: mode.includes('a') ? stats(keys.map((k) => k.box)) : undefined,
    b: mode.includes('b') ? stats(keys.map((k) => k.b)) : undefined,
    predictedPaint: mode.includes('b') ? stats(keys.map((k) => k.predicted)) : undefined,
    keysTyped: keys.length,
    keysVisible: keys.filter((k) => k.terminal !== null).length,
    droppedBySocket: data.dropped,
    finalRow: data.row.trimEnd(),
    status: data.status,
    echo: echoSummary(data.echo),
    line,
  };
  return { target, mode, delay, drop: drop ?? null, geom, typingMs, summary, keys };
}

/** B against a corpus of typing situations, at one delay. */
const CORPUS = [
  { name: 'plain', plain: true, steps: [['type', 'hello world this is plain text', 120]] },
  { name: 'burst', plain: true, steps: [['type', 'fast typing burst at forty ms', 40]] },
  { name: 'slow', plain: true, steps: [['type', 'slow keys here', 300]] },
  { name: 'punctuation', plain: true, steps: [['type', 'a, b; c. (d) "e" 1+2=3 x-y_z', 120]] },
  { name: 'backspace', steps: [['type', 'helo', 120], ['key', 'Backspace'], ['type', 'lo there', 120], ['wait', 1200], ['key', 'Backspace'], ['key', 'Backspace'], ['wait', 1500], ['type', 're', 120]] },
  { name: 'midline', steps: [['type', 'abc def', 120], ['wait', 1500], ['key', 'ArrowLeft'], ['key', 'ArrowLeft'], ['key', 'ArrowLeft'], ['key', 'ArrowLeft'], ['wait', 1500], ['type', 'XY', 200]] },
  { name: 'wrap', steps: [['type', 'this line is long enough to reach the right edge of the terminal and wrap onto the next row of text ok', 60]] },
  { name: 'slash', steps: [['type', '/hel', 150], ['wait', 1200], ['type', 'p', 150]] },
  { name: 'at', steps: [['type', 'see @src', 150]] },
  { name: 'question', steps: [['type', '?', 150], ['wait', 1500], ['type', 'abc', 150]] },
  { name: 'bang', steps: [['type', '!', 150], ['wait', 1500], ['type', 'ls', 150]] },
];

async function corpusRun(browser, target, delay) {
  await setDelay(0);
  const { ctx, page } = await openPage(browser, target, 'b');
  await page.evaluate(installProbe, { anchor: ANCHOR[target] });
  await resetLine(page, target);
  await assertEmptyLine(page, target);
  await setDelay(delay);
  await sleep(500 + 2 * delay);
  const items = [];
  for (const item of CORPUS) {
    await focusTerminal(page);
    const before = await page.evaluate(() => [...window.__typingLab.terminals.values()][0].echo.log.length);
    const skipsBefore = await page.evaluate(() => [...window.__typingLab.terminals.values()][0].echo.skips.length);
    let typedCount = 0;
    for (const [kind, a, b] of item.steps) {
      if (kind === 'type') { await typeKeys(page, a, b); typedCount += [...a].length; }
      else if (kind === 'key') { await page.keyboard.press(a); await sleep(150); }
      else if (kind === 'wait') await sleep(a + 2 * delay);
    }
    await sleep(2500 + 4 * delay);
    const res = await page.evaluate(([from, sfrom]) => {
      const e = [...window.__typingLab.terminals.values()][0].echo;
      return { log: e.log.slice(from).map((r) => ({ ...r })), skips: e.skips.slice(sfrom), rtt: e.rttEstimateMs, row: window.__probe.rowText() };
    }, [before, skipsBefore]);
    const printable = item.steps.filter(([k]) => k === 'type').reduce((n, [, a]) => n + [...a].length, 0);
    const s = echoSummary(res);
    items.push({ name: item.name, plain: !!item.plain, printable, ...s, rowAfter: res.row.slice(0, 120), log: res.log });
    log(`  corpus ${target} d=${delay} ${item.name}: predicted ${s.predicted}/${printable}, withdrawn ${s.withdrawn} (cascade ${s.withdrawnCascade}), late ${s.lateConfirm}`);
    // Clear: Ctrl+U in bash; in Claude Code, Backspace well past what was typed (also leaves
    // shell mode and closes help), never Enter, never Esc.
    if (target === 'bash') await clearLine(page, target);
    else await clearLine(page, target, typedCount + 6);
    await sleep(1500 + 2 * delay);
    await assertEmptyLine(page, target, 8000 + 4 * delay);
  }
  await setDelay(0);
  await ctx.close();
  return { target, delay, items };
}

/** Opening a terminal: navigation to first paint, and what Tower replays (feeds C). */
async function openRun(browser, target, delay) {
  await setDelay(0);
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.addInitScript(() => {
    const O = (window.__open = { wsOpen: null, firstData: null, dataBytes: 0, firstPaint: null, frames: 0 });
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(...a) {
        super(...a);
        if (String(a[0]).includes('/ws/terminal/')) {
          this.addEventListener('open', () => { O.wsOpen ??= performance.now(); });
          this.addEventListener('message', (ev) => {
            const d = new Uint8Array(ev.data);
            if (d[0] === 1) {
              O.firstData ??= performance.now();
              if (performance.now() - O.firstData < 3000) { O.dataBytes += d.length - 1; O.frames++; }
            }
          });
        }
      }
    };
    const poll = setInterval(() => {
      const t = window.__typingLab && [...window.__typingLab.terminals.values()][0];
      if (!t) return;
      clearInterval(poll);
      t.term.onRender(() => {
        if (O.firstPaint !== null) return;
        const b = t.term.buffer.active;
        for (let r = 0; r < t.term.rows; r++) {
          if ((b.getLine(b.viewportY + r)?.translateToString(true) ?? '').trim()) {
            requestAnimationFrame(() => { O.firstPaint ??= performance.now(); });
            return;
          }
        }
      });
    }, 2);
  });
  const page = await ctx.newPage();
  await page.goto(url(target, 'today')); // warm the cache
  await page.waitForFunction(() => window.__open.firstPaint !== null, null, { timeout: 30000 });
  const samples = [];
  for (let k = 0; k < 3; k++) {
    await setDelay(delay);
    await sleep(200);
    await page.reload();
    await page.waitForFunction(() => window.__open.firstPaint !== null, null, { timeout: 60000 });
    await sleep(3200);
    samples.push(await page.evaluate(() => ({ ...window.__open })));
    await setDelay(0);
    await sleep(300);
  }
  await ctx.close();
  const pick = (f) => stats(samples.map(f));
  return {
    target, delay, samples,
    navToWsOpen: pick((s) => s.wsOpen),
    wsOpenToFirstData: pick((s) => s.firstData - s.wsOpen),
    firstDataToPaint: pick((s) => s.firstPaint - s.firstData),
    navToPaint: pick((s) => s.firstPaint),
    replayBytes: pick((s) => s.dataBytes),
  };
}

/** A's behaviours: draft across reload and drop, history, multi-line, completion hand-off. */
async function aFunctional(browser) {
  const out = [];
  const check = (name, pass, detail) => { out.push({ name, pass, detail }); log(`  afunc ${pass ? 'PASS' : 'FAIL'} ${name}`, detail ?? ''); };
  await setDelay(100);
  // bash
  {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    let { page } = await openPage(browser, 'bash', 'a', { context: ctx });
    await page.evaluate(installProbe, { anchor: '$ ' });
    const box = () => page.locator('[data-testid=typing-line-input]');
    await focusBox(page);
    await typeKeys(page, 'draft survives reload', 40);
    await sleep(400);
    await page.reload();
    await waitReady(page, 'bash');
    await page.evaluate(installProbe, { anchor: '$ ' });
    check('draft survives a reload', (await box().inputValue()) === 'draft survives reload', await box().inputValue());

    await box().fill('');
    // The terminal persists between runs, so count, rather than look for, the sent line.
    const sentCount = () => page.evaluate(() => window.__probe.screenText().split('$ kept through a drop').length - 1);
    const sentBefore = await sentCount();
    await focusBox(page);
    void typeKeys(page, 'kept through a drop', 120);
    await sleep(300);
    await control('/drop?mode=reset&ms=4000');
    await sleep(2400);
    const midDrop = await box().inputValue();
    await focusBox(page);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await sleep(300);
    const notice = await page.locator('.typing-line-notice').textContent().catch(() => null);
    check('typing continues during a reset drop', midDrop === 'kept through a drop', midDrop);
    check('Enter while disconnected keeps the text and says so', (await box().inputValue()) === 'kept through a drop' && /Not connected/.test(notice ?? ''), notice);
    await page.waitForSelector('.terminal-status-connected', { timeout: 30000 });
    await sleep(800);
    const sentAfterReconnect = await sentCount();
    check('nothing was sent on reconnect without a new Enter', sentAfterReconnect === sentBefore, { sentBefore, sentAfterReconnect });
    await page.reload();
    await waitReady(page, 'bash');
    await page.evaluate(installProbe, { anchor: '$ ' });
    check('the draft also survives a reload after the drop', (await box().inputValue()) === 'kept through a drop', await box().inputValue());
    await page.evaluate(installProbe, { anchor: '$ ' });
    await focusBox(page);
    await page.keyboard.press('Enter');
    await page.waitForFunction((n) => window.__probe.screenText().split('$ kept through a drop').length - 1 > n, sentBefore, { timeout: 5000 }).catch(() => {});
    check('Enter after reconnecting sends it', (await sentCount()) > sentBefore);

    for (const l of ['echo one', 'echo two', 'echo three']) {
      await box().fill(l);
      await focusBox(page);
      await page.keyboard.press('Enter');
      await sleep(500);
    }
    await focusBox(page);
    await page.keyboard.press('ArrowUp');
    const h1 = await box().inputValue();
    await page.keyboard.press('ArrowUp');
    const h2 = await box().inputValue();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const h0 = await box().inputValue();
    check('Up/Down walk the history back to the draft', h1 === 'echo three' && h2 === 'echo two' && h0 === '', { h1, h2, h0 });
    await page.reload();
    await waitReady(page, 'bash');
    await page.evaluate(installProbe, { anchor: '$ ' });
    await focusBox(page);
    await page.keyboard.press('ArrowUp');
    check('history survives a reload', (await box().inputValue()) === 'echo three', await box().inputValue());
    await box().fill('');

    // Not kept: a leading space; a credential shape.
    for (const l of [' echo hidden-by-leading-space', 'export TOKEN=fixture-not-a-secret']) {
      await box().fill(l);
      await focusBox(page);
      await page.keyboard.press('Enter');
      await sleep(400);
    }
    const stored = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('codev.typing')).map((k) => [k.replace(/workspace\/[^/]+/, 'workspace/<enc>'), JSON.parse(localStorage.getItem(k))])));
    const hist = Object.values(stored)[0]?.history.map((e) => e.text) ?? [];
    check('leading-space and credential-shaped lines are not kept', !hist.some((h) => h.includes('hidden-by-leading-space') || h.includes('TOKEN=')), hist);
    out.push({ name: 'localStorage after the bash checks', stored, bytes: JSON.stringify(stored).length });

    // Multi-line in bash 5 (bracketed paste on): both lines arrive as one paste and run on Enter.
    await page.evaluate(installProbe, { anchor: '$ ' });
    await focusBox(page);
    await page.keyboard.type('echo first-line');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('echo second-line');
    const bracketed = await page.evaluate(() => [...window.__typingLab.terminals.values()][0].term.modes.bracketedPasteMode);
    await page.keyboard.press('Enter');
    await sleep(1200);
    const scr = await page.evaluate(() => window.__probe.screenText());
    check('multi-line in bash: one bracketed paste, both lines run on Enter', /^first-line$/m.test(scr) && /^second-line$/m.test(scr), { bracketedPasteMode: bracketed });

    // Empty box: Enter goes to the terminal.
    const promptsBefore = await page.evaluate(() => window.__probe.screenText().split('\n').filter((l) => l.trim() === '$').length);
    await focusBox(page);
    await page.keyboard.press('Enter');
    await sleep(600);
    const promptsAfter = await page.evaluate(() => window.__probe.screenText().split('\n').filter((l) => l.trim() === '$').length);
    check('Enter on an empty box reaches the terminal', promptsAfter > promptsBefore, { promptsBefore, promptsAfter });
    await page.screenshot({ path: path.join(OUT, '..', 'a-bash.png') });
    await ctx.close();
  }
  // Claude Code: hand-off and completion. Never Enter.
  {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const { page } = await openPage(browser, 'claude', 'a', { context: ctx });
    await page.evaluate(installProbe, { anchor: '❯ ' });
    const box = () => page.locator('[data-testid=typing-line-input]');
    const row = () => page.evaluate(() => window.__probe.rowText().trimEnd());
    const screen = () => page.evaluate(() => window.__probe.screenText());
    const bracketed = await page.evaluate(() => [...window.__typingLab.terminals.values()][0].term.modes.bracketedPasteMode);

    await box().fill('handed off without enter');
    await focusBox(page);
    await page.keyboard.press('Alt+Enter');
    await sleep(1200);
    const r1 = await row();
    check('Alt+Enter puts the line in Claude Code\'s box, unsent', r1.includes('❯ handed off without enter'), r1);
    await clearLine(page, 'claude', 30);
    await sleep(800);

    await box().fill('/hel');
    await focusBox(page);
    await page.keyboard.press('Tab');
    await sleep(1500);
    const r2 = await row();
    const focusedXterm = await page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
    check('Tab hands "/hel" to Claude Code, which completes it', /❯ \/help/.test(r2), { row: r2, focusedXterm });
    await page.screenshot({ path: path.join(OUT, '..', 'a-claude-slash.png') });
    await clearLine(page, 'claude', 12);
    await sleep(800);

    await box().fill('see @src/fix');
    await focusBox(page);
    await page.keyboard.press('Tab');
    await sleep(1500);
    const r3 = await row();
    check('Tab hands "@src/fix" to Claude Code\'s file completion', /fixture\.ts/.test(r3), r3);
    await clearLine(page, 'claude', 30);
    await sleep(800);

    await focusBox(page);
    await page.keyboard.type('line one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('line two');
    await page.keyboard.press('Alt+Enter');
    await sleep(1500);
    const s4 = await screen();
    check('multi-line reaches Claude Code\'s box as one bracketed paste, unsent', /line one/.test(s4) && /line two/.test(s4), { bracketedPasteMode: bracketed, rows: s4.split('\n').filter((l) => /line (one|two)|Pasted/.test(l)) });
    await page.screenshot({ path: path.join(OUT, '..', 'a-claude-multiline.png') });
    await clearLine(page, 'claude', 25);
    await sleep(1000);
    check('Claude Code\'s box is empty again', (await row()) === '❯', await row());
    await ctx.close();
  }
  await setDelay(0);
  return out;
}

// ---------------------------------------------------------------- main

const browser = await chromium.launch({ headless: true });
const write = (name, obj) => fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj, null, 1));
try {
  if (ONLY.has('latency')) {
    const all = [];
    for (const target of TARGETS) {
      for (const delay of DELAYS) {
        for (const mode of ['today', 'a', 'b']) {
          const r = await latencyRun(browser, target, mode, delay);
          log(`latency ${target} ${mode} d=${delay}: terminal ${JSON.stringify(r.summary.terminal)} box ${JSON.stringify(r.summary.box ?? null)} b ${JSON.stringify(r.summary.b ?? null)}`);
          all.push(r);
        }
      }
    }
    write('latency.json', all);
  }
  if (ONLY.has('drops')) {
    const all = [];
    for (const target of TARGETS) {
      for (const drop of ['reset', 'stall']) {
        for (const mode of ['today', 'a', 'b']) {
          const r = await latencyRun(browser, target, mode, 100, { drop });
          log(`drop ${drop} ${target} ${mode}: visible ${r.summary.keysVisible}/${r.summary.keysTyped}, dropped ${r.summary.droppedBySocket}, terminal ${JSON.stringify(r.summary.terminal)}, line ${JSON.stringify(r.summary.line)}, echo ${JSON.stringify(r.summary.echo)}`);
          all.push(r);
        }
      }
    }
    write('drops.json', all);
  }
  if (ONLY.has('corpus')) {
    const all = [];
    for (const target of TARGETS) {
      for (const delay of [100, 300]) {
        all.push(await corpusRun(browser, target, delay));
        write('corpus.json', all);
      }
    }
  }
  if (ONLY.has('open')) {
    const all = [];
    for (const target of TARGETS) {
      for (const delay of DELAYS) {
        const r = await openRun(browser, target, delay);
        log(`open ${target} d=${delay}: navToPaint ${JSON.stringify(r.navToPaint)} wsOpen→data ${JSON.stringify(r.wsOpenToFirstData)} data→paint ${JSON.stringify(r.firstDataToPaint)} bytes ${JSON.stringify(r.replayBytes)}`);
        all.push(r);
      }
    }
    write('open.json', all);
  }
  if (ONLY.has('afunc')) write('a-functional.json', await aFunctional(browser));
} finally {
  await setDelay(0).catch(() => {});
  await browser.close();
}
