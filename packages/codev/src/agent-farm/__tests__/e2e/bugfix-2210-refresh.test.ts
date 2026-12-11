/**
 * Issue #2210, end to end: the toolbar's Refresh puts a terminal's picture right.
 *
 * A program that repaints its screen in place leaves a mixed picture behind it: a narrower size
 * re-wraps its last frame into more rows than it erases, and a screen rebuilt from old output shows
 * rows of frames long gone. Refresh used to send the window's size, and a size that is already the
 * terminal's makes no program redraw. Now it asks Tower for a real redraw: one row smaller and back,
 * with the old picture moved up into the scrollback first. From any window, it never takes the
 * size and no window is told of another one.
 *
 * The program is a stand-in (`helpers/repaint-stand-in.mjs`) that draws only when its terminal's
 * size really changes, and writes down every resize it sees. No real agent is launched. Isolation as
 * the size-holder suite's (Spec 2202): a throwaway Tower and a throwaway `mkdtemp` workspace.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts bugfix-2210
 * REFRESH_SCREENSHOTS=<folder> also writes the before and after pictures there.
 */

import { test, expect } from './tower-auth.js';
import type { Browser } from '@playwright/test';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { closeWorkspaceShells, startShell } from './workspace-shells.js';
import { TOWER_URL, closeWindows, openWindow, viewers, type Window } from './terminal-windows.js';
import { towerAuthHeaders } from './tower-key.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../');
const STAND_IN = resolve(import.meta.dirname, '../helpers/repaint-stand-in.mjs');
const WIDE = { width: 1400, height: 900 };
const NARROW = { width: 700, height: 500 };
const PHONE = { width: 390, height: 844 };

let workspaceRoot: string | null = null;

test.beforeAll(() => {
  workspaceRoot = realpathSync(mkdtempSync(join(tmpdir(), 'refresh-e2e-')));
  if (!relative(REPO_ROOT, workspaceRoot).startsWith('..')) throw new Error(`refusing a test workspace inside the repo: ${workspaceRoot}`);
  copyFileSync(STAND_IN, join(workspaceRoot, 'stand-in.mjs'));
});

test.afterEach(closeWindows);

test.afterAll(async () => {
  await closeWorkspaceShells();
  if (workspaceRoot) rmSync(workspaceRoot, { recursive: true, force: true });
});

interface Running {
  terminalId: string;
  url: string;
  /** Every resize the program has seen, oldest first. */
  resizes: () => string[];
}

/** A wide window on a new terminal running the stand-in, once it shows the stand-in's picture. */
async function startStandIn(browser: Browser, mode: 'normal' | 'alt'): Promise<Running & { a: Window }> {
  const workspaceUrl = `${TOWER_URL}/workspace/${Buffer.from(workspaceRoot!).toString('base64url')}/`;
  const { id, terminalId } = await startShell(workspaceUrl);
  const url = `${workspaceUrl}?tab=${id}&fullscreen=1`;
  const log = `resizes-${id}.log`;
  const a = await openWindow(browser, url, WIDE);
  await expect.poll(async () => (await viewers(terminalId)).holder?.kind, { timeout: 15_000 }).toBe('dashboard');
  await a.page.locator('.fullscreen-terminal .terminal-container').click();
  await a.page.keyboard.type(`clear; exec node stand-in.mjs ${mode} ${log}\n`);
  await expect.poll(async () => isWhole(a, await size(terminalId)), { timeout: 15_000 }).toBe(true);
  const path = join(workspaceRoot!, log);
  return { terminalId, url, a, resizes: () => (existsSync(path) ? readFileSync(path, 'utf-8').trim().split('\n') : []) };
}

async function size(terminalId: string): Promise<{ cols: number; rows: number }> {
  const { cols, rows } = await viewers(terminalId);
  return { cols, rows };
}

/**
 * Whether the window shows the program's picture for that size and nothing else: one panel as
 * wide as the terminal, its prompt under it, every other row empty.
 */
async function isWhole(w: Window, { cols, rows }: { cols: number; rows: number }): Promise<boolean> {
  const shown = (await w.rows()).map((row) => row.trimEnd()).filter((row) => row !== '');
  const panel = shown.slice(0, -1);
  return shown.at(-1) === '> ready'
    && panel.length >= 3
    && panel[0] === `╭${'─'.repeat(cols - 2)}╮`
    && panel.at(-1) === `╰${'─'.repeat(cols - 2)}╯`
    && panel.slice(1, -1).every((row) => row.startsWith('│ ') && row.endsWith(' │') && row.length === cols)
    && panel.at(-2)!.includes(`drawn for ${cols}x${rows} `);
}

/** The program leaves rows of an earlier frame on the screen (not typed in a window, which would take the size). */
async function garble(terminalId: string): Promise<void> {
  const response = await fetch(`${TOWER_URL}/api/terminals/${terminalId}/write`, {
    method: 'POST',
    headers: { ...towerAuthHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify({ data: 'g' }),
  });
  expect(response.ok).toBe(true);
}

/**
 * Press Refresh in `w`: the picture is whole, the program saw exactly one resize and its restore,
 * and Tower's account of the size and who holds it is exactly what it was.
 */
async function refreshCures(w: Window, { terminalId, resizes }: Running): Promise<void> {
  const before = await viewers(terminalId);
  const { cols, rows } = before;
  expect(await isWhole(w, before)).toBe(false);
  const seen = resizes().length;
  await w.page.getByRole('button', { name: 'Refresh terminal' }).click();
  await expect.poll(async () => isWhole(w, before), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => resizes().slice(seen)).toEqual([`${cols}x${rows - 1}`, `${cols}x${rows}`]);
  await w.page.waitForTimeout(500);
  expect(resizes().length).toBe(seen + 2);
  expect(await viewers(terminalId)).toEqual(before);
  expect(await isWhole(w, before)).toBe(true);
}

async function shot(w: Window, name: string): Promise<void> {
  const folder = process.env.REFRESH_SCREENSHOTS;
  if (folder) await w.page.screenshot({ path: join(folder, `${name}.png`) });
}

test('Refresh makes the program redraw at an unchanged size, from any window, and takes no size', async ({ browser }) => {
  test.setTimeout(120_000);
  const running = await startStandIn(browser, 'normal');
  const { a, terminalId, url } = running;

  // The owner's case: a window takes a narrower size, and part of the previous frame stays above.
  const aHolds = (await viewers(terminalId)).holder?.id;
  const b = await openWindow(browser, url, NARROW);
  await b.page.locator('.fullscreen-terminal .terminal-container').click();
  await expect.poll(async () => (await viewers(terminalId)).holder?.id, { timeout: 10_000 }).not.toBe(aHolds);
  await b.page.waitForTimeout(500);
  const narrow = await size(terminalId);
  await expect.poll(async () => (await b.rows()).join('\n')).toContain(`drawn for ${narrow.cols}x${narrow.rows} `);
  await shot(b, '1-narrow-before');
  await refreshCures(b, running);
  await shot(b, '2-narrow-after');
  // Every window shows the same terminal: the other one, and one opened now, are right too.
  await expect.poll(async () => isWhole(a, narrow)).toBe(true);
  const later = await openWindow(browser, url, NARROW);
  await expect.poll(async () => isWhole(later, narrow), { timeout: 15_000 }).toBe(true);
  await later.page.context().close();

  // From a window that does not hold the size.
  await garble(terminalId);
  await expect.poll(async () => (await a.rows()).join('\n')).toContain('an earlier frame');
  await refreshCures(a, running);

  // On a phone: while another window holds the size, then holding it.
  const phone = await openWindow(browser, url, PHONE, true);
  await expect.poll(async () => isWhole(phone, narrow), { timeout: 15_000 }).toBe(true);
  await garble(terminalId);
  await expect.poll(async () => (await phone.rows()).join('\n')).toContain('an earlier frame');
  await shot(phone, '3-phone-before');
  await refreshCures(phone, running);
  await shot(phone, '4-phone-after');
  await phone.page.locator('.fullscreen-terminal .terminal-container').tap();
  await expect.poll(async () => (await size(terminalId)).cols, { timeout: 10_000 }).toBeLessThan(narrow.cols);
  const small = await size(terminalId);
  await expect.poll(async () => (await phone.rows()).join('\n')).toContain(`drawn for ${small.cols}x${small.rows} `);
  await shot(phone, '5-phone-holding-before');
  await refreshCures(phone, running);
  await shot(phone, '6-phone-holding-after');
});

test('Refresh puts an alternate-screen program right', async ({ browser }) => {
  test.setTimeout(60_000);
  const running = await startStandIn(browser, 'alt');
  await garble(running.terminalId);
  await expect.poll(async () => (await running.a.rows()).join('\n')).toContain('an earlier frame');
  await shot(running.a, '7-alternate-screen-before');
  await refreshCures(running.a, running);
  await shot(running.a, '8-alternate-screen-after');
});

test('a click that takes the size back from afx attach resizes the terminal once', async ({ browser }) => {
  test.setTimeout(60_000);
  const { a, terminalId, resizes } = await startStandIn(browser, 'normal');
  const own = await size(terminalId);
  // A renderer may round a cell's width by the number of columns drawn, so try several.
  for (const [cols, rows] of [[100, 30], [83, 24], [61, 40], [37, 20]]) {
    const seen = resizes().length;
    const response = await fetch(`${TOWER_URL}/api/terminals/${terminalId}/resize`, {
      method: 'POST',
      headers: { ...towerAuthHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ cols, rows, viewer: 'stand-in-attach', kind: 'attach' }),
    });
    expect(response.ok).toBe(true);
    await expect.poll(async () => a.line()).toBe(`Sized by afx attach (${cols}×${rows})`);
    await a.page.waitForTimeout(500);
    await a.page.locator('.fullscreen-terminal .terminal-container').click();
    await expect.poll(async () => size(terminalId)).toEqual(own);
    await a.page.waitForTimeout(800);
    expect(resizes().slice(seen)).toEqual([`${cols}x${rows}`, `${own.cols}x${own.rows}`]);
  }
});
