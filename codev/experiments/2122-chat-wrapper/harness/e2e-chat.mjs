#!/usr/bin/env node
// Experiment 2122: the prototype, driven in a real browser (Playwright, headless Chromium) against
// the scratch Tower, through the delay proxy (so the connection can be dropped for real).
//
//   node harness/e2e-chat.mjs [--port 14320] [--only step1,step2]
//
// One short session on the small model (about five turns): a permission prompt answered from the
// chat view, a question answered from it, a plan rejected from it, an interrupt, an afx message
// collapsed and opened; then the switch to the terminal and back, a reload, a draft kept across a
// reload, typing through a dropped connection, and a phone-sized viewport. Each step records
// pass/fail and its numbers in results/raw/e2e.json; screenshots go to results/.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '../../../..');
const req = createRequire(path.join(ROOT, 'packages/codev/package.json'));
const { chromium } = req('playwright');
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const PORT = Number(opt('--port', 14320));
const ONLY = opt('--only', null)?.split(',');
const PROXY = PORT + 1;
const CONTROL = PORT + 2;
const RUN = fs.realpathSync(`/tmp/c2122-${PORT}`);
const run = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();
const RESULTS = path.join(HERE, '../results');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const out = { steps: {}, turnsUsed: 0 };
const URL_CHAT = `http://localhost:${PROXY}/workspace/${run.enc}/?view=chat`;

const proxy = spawn(process.execPath, [path.join(HERE, 'delay-proxy.mjs'), '--listen', String(PROXY), '--target', String(PORT), '--control', String(CONTROL)], { stdio: 'ignore' });
await sleep(600);
const control = async (p) => (await fetch(`http://127.0.0.1:${CONTROL}${p}`)).json();

// Every screenshot goes through here: terminal rows that could show the account (an e-mail, the
// plan's name, an organisation) are covered, and home-directory paths and e-mail addresses in the
// page's text are replaced, before the picture is taken.
async function shot(pg, file) {
  const masked = await pg.evaluate(() => {
    const SENS = /@|Organization|Billing|Claude (Free|Pro|Max|Ultra|Team|Enterprise)|\/Users\/|\/home\//;
    let n = 0;
    // The terminal's rows only when the terminal is on show (the chat view covers it otherwise).
    const rows = document.querySelector('[data-testid="chat-view"]') ? [] : (window.__c2122TermRows?.() ?? []);
    const screen = [...document.querySelectorAll('.xterm-screen')].find((el) => el.getBoundingClientRect().height > 0);
    if (screen && rows.length) {
      const r = screen.getBoundingClientRect();
      const h = r.height / rows.length;
      rows.forEach((row, i) => {
        if (!SENS.test(row)) return;
        const d = document.createElement('div');
        d.className = 'c2122-mask';
        d.style.cssText = `position:fixed;left:${r.left}px;top:${r.top + i * h - 1}px;width:${r.width}px;height:${h + 2}px;background:#000;z-index:99999`;
        document.body.appendChild(d);
        n++;
      });
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const t = node.nodeValue;
      const u = t.replace(/\/(Users|home)\/[^/\s]+/g, '~').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[hidden]');
      if (u !== t) { node.nodeValue = u; n++; }
    }
    return n;
  });
  await pg.screenshot({ path: path.join(RESULTS, file) });
  await pg.evaluate(() => document.querySelectorAll('.c2122-mask').forEach((d) => d.remove()));
  return masked;
}

async function step(name, fn) {
  if (ONLY && !ONLY.some((o) => name === o || name.startsWith(`${o}-`))) return;
  log(`step ${name}`);
  const started = Date.now();
  try {
    const data = await fn();
    out.steps[name] = { pass: true, ms: Date.now() - started, ...(data ?? {}) };
  } catch (e) {
    out.steps[name] = { pass: false, ms: Date.now() - started, error: String(e.message ?? e).slice(0, 400) };
    log(`  FAILED: ${out.steps[name].error}`);
  }
  log(`  ${out.steps[name].pass ? 'pass' : 'fail'}`, JSON.stringify(out.steps[name]).slice(0, 300));
}

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
await page.goto(URL_CHAT);
await page.waitForSelector('[data-testid="chat-view"]', { timeout: 30_000 });
await page.waitForFunction(() => document.querySelector('[data-testid="chat-status"]')?.textContent !== 'Connecting…', null, { timeout: 30_000 });

const input = page.locator('[data-testid="chat-input"]');
const itemCount = () => page.locator('[data-testid="chat-scroll"] > *').count();
// Send a prompt from the box and wait until Claude Code has taken it (it starts working, or asks);
// if the box reports the line was not taken, count it and press its "Press Enter" once.
out.enterLost = out.enterLost ?? 0;
out.linesSent = out.linesSent ?? 0;
async function say(text) {
  await input.click();
  await input.fill(text);
  await input.press('Enter');
  out.turnsUsed++;
  out.linesSent++;
  const taken = () => page.waitForFunction(() => /Working…|Needs you/.test(document.querySelector('[data-testid="chat-status"]')?.textContent ?? ''), null, { timeout: 30_000 });
  const lost = page.locator('[data-testid="chat-unconfirmed"]');
  const first = await Promise.race([taken().then(() => 'taken'), lost.waitFor({ timeout: 30_000 }).then(() => 'lost')]);
  if (first === 'lost') {
    out.enterLost++;
    log('  the line was not taken; pressing Enter again from the box');
    await lost.locator('button').click();
    await taken();
  }
}
async function waitText(re, timeout = 90_000) {
  await page.waitForFunction((src) => {
    const re = new RegExp(src, 'i');
    return [...document.querySelectorAll('[data-testid="chat-text"]')].some((el) => re.test(el.textContent ?? ''));
  }, re.source, { timeout });
}
async function waitIdle(timeout = 120_000) {
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="chat-status"]')?.textContent;
    return s === 'Idle' || s === '—';
  }, null, { timeout });
}

await step('clear', async () => {
  // /clear typed into the chat view: Claude Code starts a new session file, and the view follows it.
  const before = await itemCount();
  await input.fill('/clear');
  await input.press('Enter');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="chat-scroll"] > *').length < n || n <= 2, before, { timeout: 20_000 });
  await sleep(1500);
  return { itemsBefore: before, itemsAfter: await itemCount() };
});

await step('permission', async () => {
  await say("Run this exact shell command with the Bash tool: python3 -c 'print(6*7)'. Then tell me the result in one sentence.");
  const sent = Date.now();
  const card = page.locator('[data-testid="chat-ask-permission"]');
  await card.waitFor({ timeout: 90_000 });
  const askShownMs = Date.now() - sent;
  await shot(page, 'chat-permission.png');
  // While the hook waits for the page, is the terminal app showing its own dialog?
  await page.locator('[data-testid="chat-allow"]').click();
  await card.waitFor({ state: 'detached', timeout: 10_000 });
  await waitText('42');
  await waitIdle();
  const tools = await page.locator('[data-testid="chat-tool"]').allTextContents();
  return { askShownMs, toolLines: tools.map((t) => t.slice(0, 60)) };
});

await step('question', async () => {
  await say('Use the AskUserQuestion tool to ask me whether a comment should be added to src/fixture.ts, with the options Yes and No. Then reply with my answer in one sentence. Do not edit any file.');
  const card = page.locator('[data-testid="chat-ask-question"]');
  await card.waitFor({ timeout: 90_000 });
  await shot(page, 'chat-question.png');
  await card.locator('[data-testid="chat-option"]', { hasText: 'No' }).first().click();
  await card.waitFor({ state: 'detached', timeout: 10_000 });
  await waitText('\\bno\\b');
  await waitIdle();
  return {};
});

await step('plan', async () => {
  // Mode switch from the chat view (Shift+Tab to the terminal), until the latest turn says plan.
  const modeBtn = page.locator('[data-testid="chat-mode"]');
  let presses = 0;
  for (; presses < 2; presses++) { await modeBtn.click(); await sleep(400); }
  await say('Make a two-step plan to add a one-line comment at the top of src/fixture.ts, then ask me to approve it. Do not edit anything before I approve.');
  const card = page.locator('[data-testid="chat-ask-permission"]');
  const waiting = page.locator('[data-testid="chat-waiting-terminal"]');
  // Either the hook brings the plan to the page, or the page says Claude waits in the terminal.
  await Promise.race([card.waitFor({ timeout: 90_000 }), waiting.waitFor({ timeout: 90_000 })]);
  let answeredIn = 'wrapper';
  let title = null;
  if (await card.count()) {
    title = await card.locator('.c2122-ask-title').textContent();
    await shot(page, 'chat-plan.png');
    await page.locator('[data-testid="chat-deny"]').click();
    await card.waitFor({ state: 'detached', timeout: 10_000 });
  } else {
    // Fallback: answer "keep planning" (Esc) in the raw terminal, then come back.
    answeredIn = 'terminal';
    await shot(page, 'chat-plan-fallback.png');
    await page.locator('[data-testid="chat-open-terminal"]').click();
    await page.locator('.xterm').first().click();
    await page.keyboard.press('Escape');
    await sleep(800);
    await page.locator('[data-testid="chat-back"]').click();
  }
  await waitIdle();
  const modeLabel = await modeBtn.textContent();
  // Back to the default mode (2.1.339's cycle: manual → accept edits → plan → auto → manual).
  await modeBtn.click(); await sleep(500);
  await modeBtn.click(); await sleep(500);
  const changed = (await fs.promises.readFile(path.join(run.ws, 'src/fixture.ts'), 'utf8')).includes('//');
  return { presses, answeredIn, cardTitle: title, modeOfPlanTurn: modeLabel, fileEdited: changed };
});

const STOP_AFTER_MS = Number(opt('--stop-after', 1500));
await step(`interrupt-stop-at-${STOP_AFTER_MS / 1000}s`, async () => {
  // Interrupt alone (typing ahead while the agent works is its own check: Claude Code queues the
  // text and runs it after the turn, interrupted or not). Two outcomes are both a working Stop:
  // stopped after output began, Claude Code writes a marker (drawn as "Interrupted"); stopped
  // before, it writes nothing and hands the prompt back, which the page returns to its own box.
  const marks = () => page.locator('.c2122-error', { hasText: 'Interrupted' }).count();
  const before = await marks();
  const prompt = 'Write the numbers from 1 to 400 as words, one per line, as plain text with no tools.';
  await say(prompt);
  await sleep(STOP_AFTER_MS);
  const stopAt = Date.now();
  await page.locator('[data-testid="chat-interrupt"]').click();
  const restoredNotice = page.locator('.c2122-input-notice', { hasText: 'back in the box' });
  const outcome = await Promise.race([
    page.waitForFunction((n) => document.querySelectorAll('.c2122-error').length > n, before, { timeout: 15_000 }).then(() => 'marker'),
    restoredNotice.waitFor({ timeout: 15_000 }).then(() => 'handed-back'),
  ]);
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-status"]')?.textContent === 'Idle', null, { timeout: 15_000 });
  const idleAfterMs = Date.now() - stopAt;
  await sleep(1500);
  const rows = await page.evaluate(() => window.__c2122TermRows?.() ?? []);
  const promptRow = rows.filter((r) => r.startsWith('❯')).pop() ?? '';
  const terminalBoxEmpty = promptRow.replace('❯', '').trim() === '';
  const boxHasPrompt = (await input.inputValue()) === prompt;
  if (outcome === 'handed-back') await input.fill('');
  const all = (await page.locator('[data-testid="chat-scroll"]').textContent()) ?? '';
  return { outcome, idleAfterMs, terminalBoxEmpty, boxHasPrompt: outcome === 'handed-back' ? boxHasPrompt : null, finishedAnyway: /four hundred/i.test(all.slice(all.lastIndexOf(prompt))), markersAfter: await marks() };
});

await step('mention', async () => {
  // An @ mention typed in full (the wrapper has no file picker): does Claude Code still attach it?
  await say('Reply with only the first line of @src/fixture.ts, exactly, nothing else.');
  await waitIdle();
  await sleep(1500);
  const texts = await page.locator('[data-testid="chat-text"]').allTextContents();
  const tools = await page.locator('[data-testid="chat-tool"]').allTextContents();
  const last = texts[texts.length - 1] ?? '';
  return { replyHasFirstLine: last.includes('export const fixture = 1'), readToolUsed: tools.some((t) => /Read/.test(t) && /fixture/.test(t)) };
});

await step('image', async () => {
  // A pasted image: uploaded to Tower, its path put in the box, sent; does Claude Code attach it?
  await input.click();
  await input.fill('What is the main colour of this image? One word. ');
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#d00000'; g.fillRect(0, 0, 64, 64);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'red.png', { type: 'image/png' }));
    const box = document.querySelector('[data-testid="chat-input"]');
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => /\.png\s*$/.test(document.querySelector('[data-testid="chat-input"]').value.trim()), null, { timeout: 15_000 });
  const pathInBox = /\.png/.test(await input.inputValue());
  await input.press('Enter');
  out.turnsUsed++;
  await page.waitForFunction(() => /Working…|Needs you/.test(document.querySelector('[data-testid="chat-status"]')?.textContent ?? ''), null, { timeout: 30_000 });
  await waitIdle();
  await sleep(1500);
  const texts = await page.locator('[data-testid="chat-text"]').allTextContents();
  const last = texts[texts.length - 1] ?? '';
  const images = await page.locator('.c2122-notice-inline', { hasText: '[image]' }).count();
  return { pathInBox, imageItemsShown: images, replySaysRed: /red/i.test(last) };
});

await step('model', async () => {
  // A model switch typed in full (no picker): no model turn.
  const before = await page.locator('[data-testid="chat-command"]').count();
  await input.fill('/model haiku');
  await input.press('Enter');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="chat-command"]').length > n, before, { timeout: 20_000 });
  await sleep(1000);
  const cmd = page.locator('[data-testid="chat-command"]').last();
  const head = await cmd.textContent();
  return { commandShown: head?.slice(0, 80) };
});

await step('mail', async () => {
  await waitIdle(120_000).catch(() => {});
  const before = await page.locator('[data-testid="chat-mail"]').count();
  const body = 'PR #4101 ready for review.\nPhase 3 of 3 committed: the export panel, its tests and the docs page.\nChecks are green on the head commit.\nNo reply needed.';
  const res = await fetch(`http://127.0.0.1:${PORT}/api/send`, { method: 'POST', headers: { 'codev-tower-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ to: 'architect', message: body, from: 'builder-spir-7', workspace: run.ws }) });
  const sendResult = await res.json();
  out.turnsUsed++;
  const sent = Date.now();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="chat-mail"]').length > n, before, { timeout: 60_000 });
  const cardShownMs = Date.now() - sent;
  const card = page.locator('[data-testid="chat-mail"]').last();
  const closedHeight = (await card.boundingBox())?.height;
  await card.locator('.c2122-card-head').click();
  const opened = await card.locator('.c2122-card-body').textContent();
  const openHeight = (await card.boundingBox())?.height;
  await shot(page, 'chat-mail-open.png');
  await card.locator('.c2122-card-head').click();
  await waitIdle().catch(() => {});
  return { towerReply: Object.fromEntries(Object.entries(sendResult).filter(([k]) => !/message|body/i.test(k))), cardShownMs, closedHeight, openHeight, bodyShown: opened?.includes('export panel') };
});

await step('compact', async () => {
  // /compact typed in full: Claude Code summarises (one model call) and the view shows the boundary.
  await input.fill('/compact');
  await input.press('Enter');
  out.turnsUsed++;
  await page.locator('[data-testid="chat-scroll"] >> text=Compacted').first().waitFor({ timeout: 120_000 });
  await waitIdle();
  return { compactShown: true };
});

await step('switch', async () => {
  const before = await itemCount();
  await page.locator('[data-testid="chat-open-terminal"]').click();
  await page.waitForSelector('[data-testid="chat-view"]', { state: 'detached' });
  const xtermVisible = await page.locator('.xterm').first().isVisible();
  await sleep(2000); // a freshly opened page's terminal paints its replay after a fixed hold (#2119)
  await shot(page, 'chat-switched-to-terminal.png');
  await page.locator('[data-testid="chat-back"]').click();
  await page.waitForSelector('[data-testid="chat-view"]');
  await sleep(800);
  const after = await itemCount();
  return { itemsBefore: before, itemsAfter: after, xtermVisible };
});

await step('reload', async () => {
  const before = await itemCount();
  await page.reload();
  await page.waitForSelector('[data-testid="chat-view"]');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="chat-scroll"] > *').length >= n, before, { timeout: 20_000 });
  return { itemsBefore: before, itemsAfter: await itemCount() };
});

await step('draft', async () => {
  await input.fill('a draft that must survive a reload');
  await sleep(400);
  await page.reload();
  await page.waitForSelector('[data-testid="chat-input"]');
  const value = await page.locator('[data-testid="chat-input"]').inputValue();
  return { kept: value === 'a draft that must survive a reload' };
});

await step('drop', async () => {
  // Key-to-paint in the box with 300 ms of added one-way delay: the box never waits on the link.
  await control('/delay?ms=300');
  await input.fill('');
  await input.focus();
  const paint = await page.evaluate(async () => {
    const box = document.querySelector('[data-testid="chat-input"]');
    const times = [];
    let down = 0;
    const onDown = () => { down = performance.now(); };
    const onInput = () => requestAnimationFrame(() => times.push(performance.now() - down));
    box.addEventListener('keydown', onDown);
    box.addEventListener('input', onInput);
    window.__c2122Paint = { times, stop: () => { box.removeEventListener('keydown', onDown); box.removeEventListener('input', onInput); } };
    return true;
  });
  void paint;
  await page.keyboard.type('local typing at 300 ms', { delay: 60 });
  const times = await page.evaluate(() => { window.__c2122Paint.stop(); return window.__c2122Paint.times; });
  await control('/delay?ms=0');
  await input.fill('');
  // Drop the link: every connection closed and refused for 6 s.
  await control('/drop?mode=reset&ms=6000');
  await page.locator('[data-testid="chat-offline"]').waitFor({ timeout: 10_000 });
  await input.fill('typed while offline, must not be sent');
  await input.press('Enter');
  await sleep(300);
  const notice = await page.locator('.c2122-input-notice').textContent().catch(() => null);
  const keptWhileOffline = (await input.inputValue()) === 'typed while offline, must not be sent';
  await page.locator('[data-testid="chat-offline"]').waitFor({ state: 'detached', timeout: 30_000 });
  await sleep(4000);
  const prompts = await page.locator('[data-testid="chat-prompt"]').allTextContents();
  const sentAnyway = prompts.some((p) => p.includes('typed while offline'));
  const keptAfter = (await input.inputValue()) === 'typed while offline, must not be sent';
  await input.fill('');
  const sorted = [...times].sort((a, b) => a - b);
  return { keyToPaintMs: { n: sorted.length, median: +sorted[Math.floor(sorted.length / 2)].toFixed(1), max: +sorted[sorted.length - 1].toFixed(1) }, notice, keptWhileOffline, sentAnyway, keptAfterReconnect: keptAfter };
});

await step('phone', async () => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = await phone.newPage();
  await p.goto(URL_CHAT);
  // Phones get the dashboard's mobile layout; open the architect tab if it is not shown.
  await p.waitForTimeout(2500);
  if (!(await p.locator('[data-testid="chat-view"]').count())) {
    const tab = p.getByRole('tab', { name: /architect/i }).first();
    if (await tab.count()) await tab.click();
  }
  await p.waitForSelector('[data-testid="chat-view"]', { timeout: 20_000 });
  await p.waitForTimeout(1500);
  const measure = () => p.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, bodyScrollWidth: document.body.scrollWidth }));
  const chat = await measure();
  const inputVisible = await p.locator('[data-testid="chat-input"]').isVisible();
  const termBtnVisible = await p.locator('[data-testid="chat-open-terminal"]').isVisible();
  await shot(p, 'chat-phone.png');
  await p.locator('[data-testid="chat-open-terminal"]').click();
  await p.waitForTimeout(3500); // the terminal app redraws for the narrow width; the replay paints after a fixed hold (#2119)
  const term = await measure();
  const backVisible = await p.locator('[data-testid="chat-back"]').isVisible();
  await shot(p, 'chat-phone-terminal.png');
  await p.locator('[data-testid="chat-back"]').click();
  await p.waitForSelector('[data-testid="chat-view"]');
  await phone.close();
  const noSideways = chat.scrollWidth <= chat.innerWidth && term.scrollWidth <= term.innerWidth;
  if (!noSideways || !inputVisible || !termBtnVisible || !backVisible) throw new Error(`phone layout: ${JSON.stringify({ chat, term, inputVisible, termBtnVisible, backVisible })}`);
  return { chat, term, inputVisible, termBtnVisible, backVisible };
});

await shot(page, 'chat-desktop.png');
out.consoleErrors = consoleErrors.slice(0, 20);
// A run of some steps (--only) updates those steps in the file and keeps the others.
const file = path.join(RESULTS, 'raw/e2e.json');
const prev = ONLY && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { steps: {}, turnsUsed: 0 };
const stamp = new Date().toISOString();
for (const v of Object.values(out.steps)) v.at = stamp;
fs.writeFileSync(file, JSON.stringify({ steps: { ...prev.steps, ...out.steps }, turnsUsed: prev.turnsUsed + out.turnsUsed, linesSent: (prev.linesSent ?? 0) + out.linesSent, enterLost: (prev.enterLost ?? 0) + out.enterLost, consoleErrors: out.consoleErrors }, null, 2));
log('done', JSON.stringify(Object.fromEntries(Object.entries(out.steps).map(([k, v]) => [k, v.pass]))), 'turns', out.turnsUsed);
await browser.close();
proxy.kill();
process.exit(0);
