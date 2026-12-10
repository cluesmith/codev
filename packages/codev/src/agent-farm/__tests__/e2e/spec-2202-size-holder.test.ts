/**
 * Spec 2202, end to end: one terminal open in browser windows of different sizes on a real Tower.
 *
 * The owner's case: a wide desktop window and a narrow one (a phone, a side pane) on the same
 * terminal, with a full-screen agent drawing in it. Before Spec 2202 the last window to re-fit set
 * the terminal's size for both, and the other window showed the agent's frame wrapped and stacked.
 * Now one window holds the size, the one the person uses; the other draws the real size, shrunk
 * to fit (down to 8 px, then scrolling), with one line naming who set it and a button to take it.
 *
 * The agent is a stand-in (`helpers/inkish-stand-in.mjs`): a frame as wide as the terminal in the
 * normal buffer, redrawn in place the way Ink does, which is what garbles when it is drawn at one
 * width and shown at another. No real agent is launched. Tower's own account of who holds the
 * size is read from `GET /api/terminals/:id/viewers`.
 *
 * xterm draws with its DOM renderer here (WebGL and canvas refused), so the screen reads as text.
 *
 * Isolation, as the paste-limit suite: a throwaway Tower (TOWER_TEST_PORT, never 4100, with its
 * own state and socket dirs, enforced by its config) and a throwaway `mkdtemp` workspace outside the
 * repository, its shell closed and folder removed afterwards. Screenshots show only the terminal:
 * the stand-in is started from inside the workspace after a `clear`, so no path is on screen.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts spec-2202
 */

import { test, expect } from './tower-auth.js';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { TerminalViewersReport } from '@cluesmith/codev-types';
import { closeWorkspaceShells, startShell } from './workspace-shells.js';
import { towerAuthHeaders } from './tower-key.js';

const TOWER_PORT = process.env.TOWER_TEST_PORT;
if (!TOWER_PORT || TOWER_PORT === '4100') {
  throw new Error('TOWER_TEST_PORT must be set to a throwaway Tower port (not 4100, the live Tower) for the size-holder suite.');
}
const TOWER_URL = `http://localhost:${TOWER_PORT}`;
const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../');
const STAND_IN = resolve(import.meta.dirname, '../helpers/inkish-stand-in.mjs');
const LINK = 'https://example.invalid/spec-2202-link';

test.describe.configure({ mode: 'serial' });

let workspaceRoot: string | null = null;
const contexts: BrowserContext[] = [];

test.afterAll(async () => {
  for (const context of contexts.splice(0)) await context.close();
  await closeWorkspaceShells();
  if (workspaceRoot) rmSync(workspaceRoot, { recursive: true, force: true });
});

/** Refuse WebGL, and a 2D context to xterm's canvas layers, so xterm draws with its DOM renderer. */
function xtermDrawsAsText(): void {
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null;
    if (type === '2d' && Array.from(this.classList).some((name) => /^xterm-.+-layer$/.test(name))) return null;
    return (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
  } as unknown as typeof getContext;
}

/** Keep each terminal socket the page opens, so a test can drop it as a network blip would. */
function keepSockets(): void {
  const Native = window.WebSocket;
  const kept: WebSocket[] = [];
  (window as unknown as { __sockets: WebSocket[] }).__sockets = kept;
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      if (String(url).includes('/ws/terminal/')) kept.push(this);
    }
  } as typeof WebSocket;
}

interface Window {
  page: Page;
  /** The terminal's screen rows as text. */
  rows: () => Promise<string[]>;
  /** The font size xterm draws at, in px. */
  fontSize: () => Promise<number>;
  /** The size line's text, or null when it is not shown. */
  line: () => Promise<string | null>;
}

async function openWindow(browser: Browser, url: string, viewport: { width: number; height: number }, isMobile = false): Promise<Window> {
  const context = await browser.newContext({ viewport, isMobile, hasTouch: isMobile });
  contexts.push(context);
  // Links open a stub page, never the network.
  await context.route('https://example.invalid/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  const page = await context.newPage();
  await page.addInitScript(xtermDrawsAsText);
  await page.addInitScript(keepSockets);
  await page.goto(url);
  const terminal = page.locator('.fullscreen-terminal .terminal-container');
  await expect(terminal).toBeVisible({ timeout: 15_000 });
  const rowsEl = terminal.locator('.xterm-rows');
  return {
    page,
    rows: async () => (await rowsEl.evaluate((el) => Array.from(el.children).map((row) => row.textContent ?? ''))).map((r) => r.replace(/ /g, ' ')),
    fontSize: async () => rowsEl.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    line: async () => {
      const line = page.locator('.terminal-size-line-text');
      return (await line.count()) > 0 ? line.textContent() : null;
    },
  };
}

async function viewers(terminalId: string): Promise<TerminalViewersReport> {
  const response = await fetch(`${TOWER_URL}/api/terminals/${terminalId}/viewers`, { headers: towerAuthHeaders() });
  expect(response.ok).toBe(true);
  return response.json() as Promise<TerminalViewersReport>;
}

/** The stand-in's frame as one window shows it: how many top borders, and the size it says it drew for. */
async function frameIn(w: Window): Promise<{ tops: number; drawnFor: string | null }> {
  const rows = await w.rows();
  const tops = rows.filter((row) => row.trimStart().startsWith('╭')).length;
  const said = rows.join('\n').match(/drawn for (\d+x\d+)/g);
  return { tops, drawnFor: said ? said[said.length - 1].replace('drawn for ', '') : null };
}

/**
 * A window's screen with the stand-in's moving parts (its tick, its prompt's dashes) blanked, so two
 * windows drawing the same terminal can be compared row for row.
 */
async function screenOf(w: Window): Promise<string> {
  return (await w.rows()).map((row) => row.replace(/tick \d+\s*/, 'tick _ ').replace(/^> -*/, '> ').trimEnd()).join('\n');
}

/** Whether two windows show the same screen (polled: the stand-in redraws every 400 ms). */
async function sameScreen(x: Window, y: Window): Promise<boolean> {
  return (await screenOf(x)) === (await screenOf(y));
}

/** The newest frame is whole: its top border is one row, exactly as wide as the size it says it was drawn for. */
async function newestFrameWhole(w: Window): Promise<boolean> {
  const rows = await w.rows();
  const { drawnFor } = await frameIn(w);
  const top = [...rows].reverse().find((row) => row.startsWith('╭'))?.trimEnd();
  return Boolean(drawnFor && top && top.endsWith('╮') && top.length === Number(drawnFor.split('x')[0]));
}

test('one terminal in windows of different sizes: the window in use sets the size, the others draw it whole', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  workspaceRoot = realpathSync(mkdtempSync(join(tmpdir(), 'size-holder-e2e-')));
  if (!relative(REPO_ROOT, workspaceRoot).startsWith('..')) throw new Error(`refusing a test workspace inside the repo: ${workspaceRoot}`);
  copyFileSync(STAND_IN, join(workspaceRoot, 'stand-in.mjs'));
  const workspaceUrl = `${TOWER_URL}/workspace/${Buffer.from(workspaceRoot).toString('base64url')}/`;
  const { id, terminalId } = await startShell(workspaceUrl);
  const url = `${workspaceUrl}?tab=${id}&fullscreen=1`;
  const shot = async (w: Window, name: string) =>
    testInfo.attach(name, { body: await w.page.screenshot(), contentType: 'image/png' });

  // ── A: the wide desktop window. Opening it takes the size (nobody held it), and typing keeps it.
  const a = await openWindow(browser, url, { width: 1400, height: 900 });
  await expect.poll(async () => (await viewers(terminalId)).holder?.kind, { timeout: 15_000 }).toBe('dashboard');
  await a.page.locator('.fullscreen-terminal .terminal-container').click();
  await a.page.keyboard.type('clear; exec node stand-in.mjs 150\n');
  await expect.poll(async () => (await frameIn(a)).drawnFor, { timeout: 15_000 }).not.toBeNull();
  const aSize = await viewers(terminalId);
  expect(aSize.holder).not.toBeNull();
  const aHolder = aSize.holder!.id;
  // Opening takes it (`unheld`); the pane's own settling re-fit, a click or typing keep it with A.
  expect(['unheld', 'resized', 'focused', 'typed']).toContain(aSize.setBy?.how);
  expect(aSize.setBy?.id).toBe(aHolder);
  await expect.poll(async () => (await frameIn(a)).drawnFor).toBe(`${aSize.cols}x${aSize.rows}`);

  // ── B: a narrow window opens. The size does not move; B draws A's size whole, shrunk, and says who set it.
  const b = await openWindow(browser, url, { width: 700, height: 500 });
  await expect.poll(async () => (await viewers(terminalId)).viewers.length).toBe(2);
  const afterB = await viewers(terminalId);
  expect(afterB.holder?.id).toBe(aHolder);
  expect([afterB.cols, afterB.rows]).toEqual([aSize.cols, aSize.rows]);
  const bView = afterB.viewers.find((v) => v.id !== aHolder)!;
  expect(bView.holds).toBe(false);
  expect(bView.wants).not.toBeNull();
  expect(bView.wants!.cols).toBeLessThan(aSize.cols);
  await expect.poll(async () => (await frameIn(b)).tops).toBe(1);
  expect((await frameIn(b)).drawnFor).toBe(`${aSize.cols}x${aSize.rows}`);
  expect(await b.fontSize()).toBeLessThan(13);
  expect(await b.fontSize()).toBeGreaterThanOrEqual(8);
  expect(await b.line()).toBe(`Sized by ${afterB.holder!.label} (${aSize.cols}×${aSize.rows})`);
  expect(await a.line()).toBeNull();
  await shot(b, 'B: narrow window draws the wide size whole');

  // B re-fits (its window is resized), and B's socket drops and reconnects: the size stays A's.
  await b.page.setViewportSize({ width: 650, height: 480 });
  await b.page.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.forEach((s) => s.close()));
  await expect.poll(async () => (await viewers(terminalId)).viewers.length, { timeout: 15_000 }).toBe(2);
  await b.page.waitForTimeout(1500);
  const afterBlip = await viewers(terminalId);
  expect(afterBlip.holder?.id).toBe(aHolder);
  expect([afterBlip.cols, afterBlip.rows]).toEqual([aSize.cols, aSize.rows]);
  await expect.poll(async () => (await frameIn(b)).tops).toBe(1);

  // A's own window changes: its size follows (`resized`). Narrowing re-wraps the older frame in every
  // window, the holder's included, and the stand-in (as Ink does) erases only the lines it drew, so
  // part of its last frame stays above the new one, as in any one terminal narrowed by hand. What B
  // must do is show exactly what A shows, the newest frame whole.
  await a.page.setViewportSize({ width: 1380, height: 900 });
  // (A's own settling re-fit at open may already have been `resized`: wait for the size to move.)
  await expect.poll(async () => (await viewers(terminalId)).cols, { timeout: 10_000 }).toBeLessThan(aSize.cols);
  const resized = await viewers(terminalId);
  expect(resized.setBy?.how).toBe('resized');
  expect(resized.setBy?.id).toBe(aHolder);
  await expect.poll(async () => (await frameIn(b)).drawnFor).toBe(`${resized.cols}x${resized.rows}`);
  await expect.poll(async () => sameScreen(b, a)).toBe(true);
  await expect.poll(async () => newestFrameWhole(b)).toBe(true);

  // ── A phone opens while A holds: its replay is written whole, never blank, at 8 px and scrolling.
  const phone = await openWindow(browser, url, { width: 390, height: 844 }, true);
  await expect.poll(async () => (await frameIn(phone)).drawnFor, { timeout: 15_000 }).toBe(`${resized.cols}x${resized.rows}`);
  await expect.poll(async () => sameScreen(phone, a)).toBe(true);
  await expect.poll(async () => newestFrameWhole(phone)).toBe(true);
  expect(await phone.fontSize()).toBe(8);
  const scrolls = await phone.page.locator('.fullscreen-terminal .terminal-container').evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(scrolls).toBe(true);
  expect((await viewers(terminalId)).holder?.id).toBe(aHolder);
  await shot(phone, 'Phone: the wide size at 8 px, scrolling');

  // ── Using B takes the size: a click in its terminal (a link in its shrunk view opens, too).
  const bScreen = b.page.locator('.fullscreen-terminal .xterm-screen');
  const linkAt = await b.page.locator('.fullscreen-terminal .xterm-rows').evaluate((el, link) => {
    const rows = Array.from(el.children);
    const index = rows.findIndex((row) => (row.textContent ?? '').includes(link));
    const rect = (rows[index] as HTMLElement).getBoundingClientRect();
    return { x: rect.left + 40, y: rect.top + rect.height / 2 };
  }, LINK);
  const popup = b.page.waitForEvent('popup', { timeout: 10_000 });
  await b.page.mouse.click(linkAt.x, linkAt.y);
  expect((await popup).url()).toBe(LINK);
  await expect.poll(async () => (await viewers(terminalId)).setBy?.how, { timeout: 10_000 }).toBe('focused');
  const bHolds = await viewers(terminalId);
  expect(bHolds.holder?.id).not.toBe(aHolder);
  await expect.poll(async () => (await frameIn(b)).drawnFor).toBe(`${bHolds.cols}x${bHolds.rows}`);
  expect(await b.fontSize()).toBe(13);
  await expect.poll(async () => b.line()).toBeNull();
  // A now draws B's smaller size at the normal font, top-left, and says who set it.
  await expect.poll(async () => a.line()).toBe(`Sized by ${bHolds.holder!.label} (${bHolds.cols}×${bHolds.rows})`);
  expect(await a.fontSize()).toBe(13);
  await expect.poll(async () => sameScreen(a, b)).toBe(true);
  await expect.poll(async () => newestFrameWhole(a)).toBe(true);
  await shot(a, 'A: wide window draws the narrow size at normal size');

  // Text can be selected in a view drawn at the real size.
  const box = (await bScreen.boundingBox())!;
  await b.page.mouse.move(box.x + 4, box.y + 30);
  await b.page.mouse.down();
  await b.page.mouse.move(box.x + 200, box.y + 30, { steps: 5 });
  await b.page.mouse.up();
  await expect.poll(async () => b.page.locator('.fullscreen-terminal .xterm-selection div').count()).toBeGreaterThan(0);

  // ── The button in A takes the size back (`asked`).
  await a.page.getByRole('button', { name: "Use this window's size" }).dispatchEvent('pointerdown');
  await expect.poll(async () => (await viewers(terminalId)).setBy?.how, { timeout: 10_000 }).toBe('asked');
  expect((await viewers(terminalId)).holder?.id).toBe(aHolder);

  // ── Using the phone takes it: its terminal takes the focus (as a tap gives it) and a key is typed.
  // (In a browser the focus comes first and takes the size; typing alone is pinned by Tower's tests.)
  await phone.page.locator('.fullscreen-terminal textarea').first().evaluate((el: HTMLTextAreaElement) => el.focus());
  await phone.page.keyboard.type('x');
  await expect.poll(async () => (await viewers(terminalId)).holder?.id, { timeout: 10_000 }).not.toBe(aHolder);
  const phoneHolds = await viewers(terminalId);
  expect(phoneHolds.holder?.id).not.toBe(bHolds.holder?.id);
  await expect.poll(async () => (await frameIn(a)).drawnFor).toBe(`${phoneHolds.cols}x${phoneHolds.rows}`);
  await expect.poll(async () => sameScreen(a, phone)).toBe(true);
  await expect.poll(async () => newestFrameWhole(a)).toBe(true);

  // ── The holder leaving: nobody holds and the size stays until a window is used.
  const before = await viewers(terminalId);
  await phone.page.close();
  await expect.poll(async () => (await viewers(terminalId)).setBy?.how, { timeout: 10_000 }).toBe('left');
  const left = await viewers(terminalId);
  expect(left.holder).toBeNull();
  expect([left.cols, left.rows]).toEqual([before.cols, before.rows]);
});
