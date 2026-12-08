#!/usr/bin/env node
// Experiment 2122, question 4, the wrapper half: after harness/mail-fixture.mjs has run its session
// in the scratch architect, open the same session in the chat view and measure how much of the
// conversation's height the mail takes there (cards closed), at a desktop and a phone width.
//
//   node harness/measure-mail-wrapper.mjs [--port 14320]
//
// Writes results/raw/mail-wrapper.json and screenshots results/mail-wrapper-*.png.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '../../../..');
const req = createRequire(path.join(ROOT, 'packages/codev/package.json'));
const { chromium } = req('playwright');
const args = process.argv.slice(2);
const PORT = Number(args.includes('--port') ? args[args.indexOf('--port') + 1] : 14320);
const run = JSON.parse(fs.readFileSync(path.join(fs.realpathSync(`/tmp/c2122-${PORT}`), 'run.json'), 'utf8'));
const RESULTS = path.join(HERE, '../results');
const URL_CHAT = `http://localhost:${PORT}/workspace/${run.enc}/?view=chat`;

async function measure(browser, name, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
  const page = await ctx.newPage();
  await page.goto(URL_CHAT);
  await page.waitForTimeout(2500);
  if (!(await page.locator('[data-testid="chat-view"]').count())) await page.getByRole('tab', { name: /architect/i }).first().click();
  await page.waitForSelector('[data-testid="chat-view"]');
  await page.waitForTimeout(2000);
  const m = await page.evaluate(() => {
    const list = document.querySelector('[data-testid="chat-scroll"]');
    const kids = [...list.children];
    const kindOf = (el) => {
      const t = el.getAttribute('data-testid') ?? el.querySelector('[data-testid]')?.getAttribute('data-testid') ?? el.className;
      if (/chat-mail-out/.test(t)) return 'mail-out';
      if (/chat-mail/.test(t)) return 'afx-message';
      if (/chat-notice/.test(t)) return 'notice';
      return 'conversation';
    };
    const rows = kids.map((el) => ({ kind: kindOf(el), h: el.getBoundingClientRect().height }));
    const gap = parseFloat(getComputedStyle(list).rowGap || '0') || 0;
    const total = rows.reduce((n, r) => n + r.h, 0) + gap * Math.max(0, rows.length - 1);
    const mail = rows.filter((r) => r.kind !== 'conversation');
    // H6's definition (fixed before the run): the cards' own height over the conversation's total.
    // Also given: with the gap each card brings (what "Hide mail" gives back), a stricter figure.
    const cardsH = mail.reduce((n, r) => n + r.h, 0);
    const mailH = cardsH + gap * mail.length;
    // How many terminal columns the chat column is worth, in the terminal's font.
    const probe = document.createElement('span');
    probe.style.cssText = 'font: 14px monospace; position: absolute; visibility: hidden';
    probe.textContent = 'x'.repeat(100);
    document.body.appendChild(probe);
    const colPx = probe.getBoundingClientRect().width / 100;
    probe.remove();
    const width = list.getBoundingClientRect().width;
    return { width: Math.round(width), terminalColumnsWorth: Math.round(width / colPx), items: rows.length, mailItems: mail.length, totalPx: Math.round(total), gapPx: gap, cardsPx: +cardsH.toFixed(1), cardsShare: +(cardsH / total).toFixed(3), mailPx: Math.round(mailH), share: +(mailH / total).toFixed(3), byKind: Object.fromEntries(['afx-message', 'notice', 'mail-out', 'conversation'].map((k) => [k, rows.filter((r) => r.kind === k).map((r) => Math.round(r.h))])) };
  });
  await page.screenshot({ path: path.join(RESULTS, `mail-wrapper-${name}.png`), fullPage: false });
  await ctx.close();
  return m;
}

const browser = await chromium.launch({ headless: true });
const out = {
  desktop: await measure(browser, 'desktop', { width: 1700, height: 1000 }, false),
  phone: await measure(browser, 'phone', { width: 390, height: 844 }, true),
};
await browser.close();
fs.writeFileSync(path.join(RESULTS, 'raw/mail-wrapper.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
