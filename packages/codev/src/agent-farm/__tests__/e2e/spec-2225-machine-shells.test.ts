/**
 * Spec 2225 (plan phase 4): shells on the machine, opened from Tower's machine page, in a browser.
 * Runs only through `playwright.machine-manager.config.ts`, on the suite's own Tower
 * (`machine-shells-tower.ts`: its own port, state, socket and home directories, the stub Machine
 * Manager, `/bin/sh` as the shell), which this suite starts, and stops and starts again to prove a
 * restart. The Machine Manager-not-running case uses the run's off Tower (`machine-manager-off-tower.ts`).
 *
 * The issue's "done when", at 390 × 844 and at 1280 × 800, and again at 390 × 844 behind Codev
 * Cloud's `/t/<tower>/` prefix (`prefix-stand-in.ts`), one run of {@link doneWhen} each:
 *
 * - No shell: no strip, the phone's button is "Machine Manager", and the pane's only button is
 *   + Shell, with its title and no `aria-label`. With the Machine Manager's usual short state the
 *   line is no taller and nothing else moved: the page's parts measured with + Shell, then as the
 *   page was without it (the button and its line's modifier taken out), are where they were, at the
 *   same size. The state's own box is left out: it narrows beside + Shell by design.
 * - + Shell opens Shell 1, chosen, the cursor in it; the strip and "Manager and shells" come with
 *   it; `pwd` typed there prints the home directory. The Machine Manager's terminal is not touched.
 * - A second shell; after a reload both are listed, the chosen one remembered, and each shows its
 *   screen. The strip's keys.
 * - Tower stopped: the page keeps the list and says it could not read it. Started again: the page
 *   recovers by itself, the shells have the same ids, take typing, and show their screens after a
 *   reload.
 * - Close asks first; Cancel, Escape and the focus leaving keep the shell; Close ends the shell, a
 *   background child and its session process (checked by process), and chooses the entry to its left.
 * - A shell that exits (`exit` typed) goes from the list, and the page says "Shell 2 has ended."
 *   until another entry is chosen. The last shell closed: the strip and the phone's name go. A shell
 *   whose startup file exits at once: the Machine Manager is shown at once with "Shell 1 has ended."
 *   until a click in the pane.
 *
 * A long state (Not ready's explanation) at desktop width may wrap a line or two more beside + Shell
 * (the spec, as the architect accepted in phase 4): measured, only the state's own wrapping changes
 * the page, and a screenshot shows it.
 *
 * Then, once each: five shells at 360 px (no sideways scroll, + Shell visible, the strip scrolling
 * inside itself, a long name cut with an ellipsis); two pages on one Tower (a new shell listed on the
 * other within the 5 s read, one closing what the other shows, the remembered entry gone after a
 * reload); and the Machine Manager not running.
 *
 * Every process this suite probes it started (through its Tower); it signals none. Screenshots of
 * the first two runs are kept with the test's results (`screenshot`).
 */

import fs from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { MachineShell } from '@cluesmith/codev-types';
import { endShellpersNamingSocketDir, pidsNamingSocketDir } from '../helpers/tower-test-utils.js';
import { offTower } from './machine-manager-off-tower.js';
import {
  keyedJson,
  machineManagerAction,
  machineManagerTerminalId,
  openTower,
  recordRequests,
  recordSockets,
  runDirs,
  screenshot,
  showMachineViewTab,
} from './machine-manager-page.js';
import { setMachineManagerScreen, shellsTower, startShellsTower, stopShellsTower, type ShellsTower } from './machine-shells-tower.js';
import { startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
/** The list is read every 5 s while the page is visible; a change shows within that, and a little more. */
const LIST_READ_MS = 8_000;

let T: ShellsTower;

// ---------------------------------------------------------------------------
// The page's parts
// ---------------------------------------------------------------------------

const pane = (page: Page) => page.locator('#machine-manager-column .codev-mm-pane');
const strip = (page: Page) => pane(page).getByRole('tablist', { name: 'Terminals' });
const stripTabs = (page: Page) => strip(page).getByRole('tab');
const shellTab = (page: Page, name: string) => strip(page).getByRole('tab', { name, exact: true });
const managerTab = (page: Page) => strip(page).getByRole('tab', { name: /^Machine Manager/ });
const newShell = (page: Page) => pane(page).getByRole('button', { name: '+ Shell', exact: true });
/** The chosen entry's state line: the Machine Manager's state, or a shell's that is unreachable or has ended. */
const statusLine = (page: Page) => pane(page).locator('.codev-mm-pane__status');
const shellTitle = (page: Page) => pane(page).locator('.codev-mm-pane__title--shell');
const closeButton = (page: Page) => pane(page).locator('.codev-mm-pane__header .codev-mm-pane__controls').getByRole('button', { name: 'Close', exact: true });
const closeQuestion = (page: Page, name: string) => pane(page).getByRole('group', { name: `Close ${name}? Anything running in it ends.` });
const errorLines = (page: Page) => pane(page).locator('.codev-mm-pane__error');
const endedNote = (page: Page) => pane(page).locator('.codev-mm-pane__note');
const managerSwitch = (page: Page) => page.locator('#pane-switch-manager');
const helperTextarea = (page: Page) => pane(page).locator('.codev-mm-pane__body .xterm-helper-textarea');

/**
 * Make the terminal draw its screen as text (no WebGL or canvas renderer), so a test can read it.
 * Run in the page before its scripts (`addInitScript`).
 */
function xtermDrawsAsText(): void {
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null;
    if (type === '2d' && Array.from(this.classList).some((name) => /^xterm-.+-layer$/.test(name))) return null;
    return (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
  } as unknown as typeof getContext;
}

/** The chosen terminal's screen as text, its rows run together so a wrapped line reads whole. */
async function screenText(page: Page): Promise<string> {
  const rows = pane(page).locator('.codev-mm-pane__body .xterm-rows');
  if ((await rows.count()) === 0) return '';
  return (await rows.first().evaluate((el) => Array.from(el.children).map((row) => row.textContent ?? '').join(''))).replace(/ /g, ' ');
}

/** Wait for the chosen shell's prompt, which the suite's startup file makes `$ `. */
async function waitForPrompt(page: Page): Promise<void> {
  await expect.poll(() => screenText(page), { timeout: 15_000 }).toContain('$ ');
}

async function focusTerminal(page: Page): Promise<void> {
  await pane(page).locator('.codev-mm-pane__body .xterm-screen').click();
  await expect(helperTextarea(page)).toBeFocused();
}

async function typeLine(page: Page, line: string): Promise<void> {
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
}

/** At phone width, show the half that holds the left pane; at desktop width both halves show. */
/** A Tower's page in two panes, `base` its root (Issue #2376: the page alone is the tabs). */
function twoPanes(base: string): string {
  return `${base.replace(/\/?$/, '/')}?pane=both`;
}

async function showLeftPane(page: Page): Promise<void> {
  if (!(await managerSwitch(page).isVisible())) return;
  await managerSwitch(page).click();
  await expect(managerSwitch(page)).toHaveAttribute('aria-pressed', 'true');
}

/** True while the process answers signal 0, which sends nothing. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// ---------------------------------------------------------------------------
// Requests, made by a page with its key, by URLs relative to the page
// ---------------------------------------------------------------------------

async function request(page: Page, method: string, url: string, body?: unknown): Promise<{ status: number; text: string }> {
  return page.evaluate(async ({ method, url, body }) => {
    const headers: Record<string, string> = { 'codev-tower-key': localStorage.getItem('codev-tower-key') ?? '' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, text: await response.text() };
  }, { method, url, body });
}

/** The machine shells, once Tower answers the list (it says STARTING_UP while it reconnects them). */
async function listShells(page: Page): Promise<MachineShell[]> {
  let shells: MachineShell[] | null = null;
  await expect.poll(async () => {
    const answer = await request(page, 'GET', './api/machine-shells');
    if (answer.status === 200) shells = (JSON.parse(answer.text) as { shells: MachineShell[] }).shells;
    return answer.status;
  }, { timeout: 30_000 }).toBe(200);
  return shells!;
}

async function openShellByRequest(page: Page): Promise<MachineShell> {
  const answer = await request(page, 'POST', './api/machine-shells');
  expect(answer.status, answer.text).toBe(201);
  return (JSON.parse(answer.text) as { shell: MachineShell }).shell;
}

async function closeAllShells(page: Page): Promise<void> {
  for (const shell of await listShells(page)) {
    const answer = await request(page, 'DELETE', `./api/machine-shells/${encodeURIComponent(shell.id)}`);
    expect([204, 404], answer.text).toContain(answer.status);
  }
  expect(await listShells(page)).toEqual([]);
}

// ---------------------------------------------------------------------------
// "Nothing but + Shell was added"
// ---------------------------------------------------------------------------

/**
 * The page's parts whose place and size + Shell must not change: the page's frame and halves, the
 * phone's switch, the left pane, its line, the line's title, and the terminal under it. The state's
 * own box is not among them: beside + Shell it is narrower by design (its flex basis).
 */
const LAYOUT_PARTS = [
  '#machine-frame',
  '#machine-manager-column',
  '#tabs-column',
  '#pane-switch-manager',
  '#pane-switch-tabs',
  '#machine-manager-column .codev-mm-pane',
  '#machine-manager-column .codev-mm-pane__header',
  '#machine-manager-column .codev-mm-pane__title',
  '#machine-manager-column .codev-mm-pane__body',
  '#machine-manager-column .codev-mm-pane__body .terminal-container',
];

type Box = { x: number; y: number; width: number; height: number } | null;

async function partBoxes(page: Page): Promise<Record<string, Box>> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.evaluate((selectors) => Object.fromEntries(selectors.map((selector) => {
    const element = document.querySelector(selector);
    if (element === null) return [selector, null];
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return [selector, null];
    const round = (n: number) => Math.round(n * 2) / 2;
    return [selector, { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) }];
  })), LAYOUT_PARTS);
}

/** The Machine Manager's state line's box, with the page's parts. */
async function stateBox(page: Page): Promise<NonNullable<Box>> {
  const box = await statusLine(page).boundingBox();
  if (box === null) throw new Error('The Machine Manager\'s state line is not shown');
  return box;
}

/** The page as it was before + Shell: the button gone, and its line without the modifier it adds. */
async function takeOutNewShell(page: Page): Promise<void> {
  await page.evaluate(() => {
    const header = document.querySelector('#machine-manager-column .codev-mm-pane__header--shell-button');
    if (header === null) throw new Error('+ Shell is not in the Machine Manager\'s line');
    header.classList.remove('codev-mm-pane__header--shell-button');
    (header.querySelector('.codev-mm-pane__new-shell') as HTMLElement).style.display = 'none';
  });
}

// ---------------------------------------------------------------------------
// The issue's "done when"
// ---------------------------------------------------------------------------

interface DoneWhen {
  viewport: { width: number; height: number };
  /** The page's URL: the Tower's own, or the prefix stand-in's. */
  base: string;
  /** For the screenshots' names; none are taken when null. */
  shots: string | null;
}

async function doneWhen(page: Page, run: DoneWhen): Promise<void> {
  const pageErrors: string[] = [];
  let during = 'start';
  page.on('pageerror', (error) => pageErrors.push(`${during}: ${error.stack ?? error.message}`));
  const step = (name: string, body: () => Promise<void>) => test.step(name, async () => {
    during = name;
    await body();
  });
  // Every socket the page opens, so a reload can be checked to connect only the chosen terminal.
  const sockets: string[] = [];
  page.on('websocket', (socket) => sockets.push(new URL(socket.url()).pathname));
  const terminalSocketsSince = (from: number) => sockets.slice(from).filter((url) => url.includes('/ws/terminal/'));
  await page.setViewportSize(run.viewport);
  await page.addInitScript(xtermDrawsAsText);
  const homes = [T.dirs.home, fs.realpathSync(T.dirs.home)];
  const showsHome = (text: string) => homes.some((home) => text.includes(home));

  await step('no shell: no strip, the phone\'s button unchanged, + Shell the only addition', async () => {
    await openTower(page, twoPanes(run.base));
    if (run.shots !== null && run.viewport.width >= 768) await showMachineViewTab(page, 'Workspaces');
    await showLeftPane(page);
    await expect(statusLine(page)).toHaveText(/^Running/, { timeout: 30_000 });
    await expect(pane(page).locator('.codev-mm-pane__body .terminal-container')).toBeVisible();
    await expect(strip(page)).toHaveCount(0);
    await expect(managerSwitch(page)).toHaveText('Machine Manager');
    await expect(pane(page).locator('.codev-mm-pane__header').getByRole('button')).toHaveText(['+ Shell']);
    await expect(newShell(page)).toHaveAttribute('title', 'Open a shell on this machine');
    expect(await newShell(page).getAttribute('aria-label')).toBeNull();
    if (run.shots !== null) await screenshot(page, `${run.shots}-no-shells`);

    const withIt = await partBoxes(page);
    await takeOutNewShell(page);
    const without = await partBoxes(page);
    expect(withIt['#machine-manager-column .codev-mm-pane__body .terminal-container']).not.toBeNull();
    expect(withIt).toEqual(without);
    await page.reload();
    await showLeftPane(page);
    await expect(newShell(page)).toBeVisible();
  });

  let managerTerminal: string | null = null;
  await step('+ Shell opens Shell 1, chosen with the cursor in it; the strip and the phone\'s name come; pwd is the home', async () => {
    managerTerminal = await machineManagerTerminalId(page);
    expect(managerTerminal).not.toBeNull();
    await newShell(page).click();
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1']);
    await expect(shellTab(page, 'Shell 1')).toHaveAttribute('aria-selected', 'true');
    await expect(managerSwitch(page)).toHaveText('Manager and shells');
    await expect(shellTitle(page)).toHaveText('Shell 1');
    await expect(closeButton(page)).toBeVisible();
    await expect(helperTextarea(page)).toBeFocused({ timeout: 15_000 });
    await waitForPrompt(page);
    await typeLine(page, 'pwd');
    await expect.poll(async () => showsHome(await screenText(page)), { timeout: 15_000 }).toBe(true);
    expect(await machineManagerTerminalId(page)).toBe(managerTerminal);
  });

  let ids: string[] = [];
  await step('a second shell; after a reload both are listed, the chosen one remembered, each with its screen', async () => {
    await newShell(page).click();
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2']);
    await expect(shellTab(page, 'Shell 2')).toHaveAttribute('aria-selected', 'true');
    await expect(helperTextarea(page)).toBeFocused({ timeout: 15_000 });
    await waitForPrompt(page);
    // The output, "SECOND SCREEN", is not in the line typed.
    await typeLine(page, 'echo "SECOND" "SCREEN"');
    await expect.poll(() => screenText(page), { timeout: 15_000 }).toContain('SECOND SCREEN');
    ids = (await listShells(page)).map((shell) => shell.id);
    expect(ids).toHaveLength(2);
    expect(await machineManagerTerminalId(page)).toBe(managerTerminal);
    if (run.shots !== null) await screenshot(page, `${run.shots}-two-shells`);

    const beforeReload = sockets.length;
    await page.reload();
    await showLeftPane(page);
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2']);
    await expect(shellTab(page, 'Shell 2')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => screenText(page), { timeout: 15_000 }).toContain('SECOND SCREEN');
    // Only the chosen terminal is connected: not the Machine Manager's while the list is read.
    expect(terminalSocketsSince(beforeReload).every((url) => url.endsWith(`/ws/terminal/${ids[1]}`))).toBe(true);
    await shellTab(page, 'Shell 1').click();
    await expect(shellTab(page, 'Shell 1')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(async () => showsHome(await screenText(page)), { timeout: 15_000 }).toBe(true);

    // The strip's keys: the arrows move, Home and End to the ends, Enter chooses.
    await shellTab(page, 'Shell 1').focus();
    await page.keyboard.press('ArrowRight');
    await expect(shellTab(page, 'Shell 2')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(managerTab(page)).toBeFocused();
    await page.keyboard.press('End');
    await expect(shellTab(page, 'Shell 2')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(shellTab(page, 'Shell 1')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(shellTab(page, 'Shell 1')).toHaveAttribute('aria-selected', 'true');
  });

  await step('Tower restarted: the page keeps its list, recovers by itself, the same ids, the screens', async () => {
    await stopShellsTower(T);
    await expect(errorLines(page)).toContainText(['Could not read the shells: '], { timeout: 20_000 });
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2']);
    await startShellsTower(T);
    await expect(errorLines(page)).toHaveCount(0, { timeout: 30_000 });
    expect((await listShells(page)).map((shell) => shell.id)).toEqual(ids);
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2']);
    await expect(shellTab(page, 'Shell 1')).toHaveAttribute('aria-selected', 'true');
    // Live again, on the page that was open: it takes typing.
    await expect.poll(async () => (await screenText(page)).includes('no longer exists'), { timeout: 10_000 }).toBe(false);
    await focusTerminal(page);
    await typeLine(page, 'echo "AFTER" "RESTART"');
    await expect.poll(() => screenText(page), { timeout: 20_000 }).toContain('AFTER RESTART');

    await page.reload();
    await showLeftPane(page);
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2']);
    await expect(shellTab(page, 'Shell 1')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => screenText(page), { timeout: 15_000 }).toContain('AFTER RESTART');
    await shellTab(page, 'Shell 2').click();
    await expect.poll(() => screenText(page), { timeout: 15_000 }).toContain('SECOND SCREEN');
    managerTerminal = await machineManagerTerminalId(page);
  });

  await step('Close asks first; Cancel, Escape and the focus leaving keep it; Close ends its processes', async () => {
    await expect(shellTab(page, 'Shell 2')).toHaveAttribute('aria-selected', 'true');
    await focusTerminal(page);
    // `$!` followed by a space is not a history expansion in bash.
    await typeLine(page, 'sleep 300 & echo CHILD:$! SHELL:$$ HOLDER:$PPID END');
    let pids: number[] = [];
    await expect.poll(async () => {
      const match = (await screenText(page)).match(/CHILD:(\d+) SHELL:(\d+) HOLDER:(\d+) END/);
      pids = match ? match.slice(1).map(Number) : [];
      return pids.length;
    }, { timeout: 15_000 }).toBe(3);
    expect(pids.map(alive)).toEqual([true, true, true]);
    // The shell's parent is its session process, which names this Tower's socket directory.
    expect(pidsNamingSocketDir(T.dirs.socket)).toContain(pids[2]);

    await closeButton(page).click();
    await expect(closeQuestion(page, 'Shell 2')).toBeVisible();
    await expect(closeQuestion(page, 'Shell 2').getByRole('button', { name: 'Cancel' })).toBeFocused();
    await closeQuestion(page, 'Shell 2').getByRole('button', { name: 'Cancel' }).click();
    await expect(closeQuestion(page, 'Shell 2')).toHaveCount(0);
    await expect(closeButton(page)).toBeFocused();

    await closeButton(page).click();
    await expect(closeQuestion(page, 'Shell 2')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(closeQuestion(page, 'Shell 2')).toHaveCount(0);
    await expect(closeButton(page)).toBeFocused();

    await closeButton(page).click();
    await expect(closeQuestion(page, 'Shell 2').getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(closeQuestion(page, 'Shell 2')).toHaveCount(0);
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2']);
    expect(pids.map(alive)).toEqual([true, true, true]);

    await closeButton(page).click();
    await closeQuestion(page, 'Shell 2').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1']);
    await expect(shellTab(page, 'Shell 1')).toHaveAttribute('aria-selected', 'true');
    await expect(shellTitle(page)).toHaveText('Shell 1');
    await expect(errorLines(page)).toHaveCount(0);
    await expect.poll(() => pids.map(alive), { timeout: 15_000 }).toEqual([false, false, false]);
    expect((await listShells(page)).map((shell) => shell.id)).toEqual([ids[0]]);
    expect(await machineManagerTerminalId(page)).toBe(managerTerminal);
  });

  await step('a shell that exits goes, and the page says so; the last one closed; one that exits at once', async () => {
    // Its number, gone from the list, is used again.
    await newShell(page).click();
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2']);
    await expect(helperTextarea(page)).toBeFocused({ timeout: 15_000 });
    await waitForPrompt(page);
    await typeLine(page, 'exit');
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1'], { timeout: LIST_READ_MS });
    await expect(statusLine(page)).toHaveText('Shell 2 has ended.');
    await expect(strip(page).locator('[aria-selected="true"]')).toHaveCount(0);
    await expect(errorLines(page)).toHaveCount(0);
    await shellTab(page, 'Shell 1').click();
    await expect(shellTitle(page)).toHaveText('Shell 1');
    await expect(statusLine(page)).toHaveCount(0);

    // The last shell closed: the strip goes, the phone's button is named as before, + Shell is back in the line.
    await closeButton(page).click();
    await closeQuestion(page, 'Shell 1').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(strip(page)).toHaveCount(0);
    await expect(managerSwitch(page)).toHaveText('Machine Manager');
    await expect(pane(page).locator('.codev-mm-pane__header').getByRole('button')).toHaveText(['+ Shell']);
    await expect(statusLine(page)).toHaveText(/^Running/);

    // A shell that exits as it starts, as with a broken startup file: not as if + Shell did nothing.
    fs.writeFileSync(T.exitAtOnce, '');
    try {
      await newShell(page).click();
      await expect(endedNote(page)).toHaveText('Shell 1 has ended.', { timeout: LIST_READ_MS });
      await expect(strip(page)).toHaveCount(0);
      await expect(statusLine(page)).toHaveText(/^Running/);
      await expect(managerSwitch(page)).toHaveText('Machine Manager');
    } finally {
      fs.rmSync(T.exitAtOnce, { force: true });
    }
    await pane(page).locator('.codev-mm-pane__title').click();
    await expect(endedNote(page)).toHaveCount(0);
    expect(await listShells(page)).toEqual([]);
  });

  expect(pageErrors).toEqual([]);
}

// ---------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------

async function onShellsTower<R>(browser: Browser, act: (page: Page) => Promise<R>): Promise<R> {
  const page = await browser.newPage();
  try {
    await openTower(page, T.url);
    return await act(page);
  } finally {
    await page.close();
  }
}

test.beforeAll(async () => {
  T = shellsTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
  // A worker before this one may have left it running (a failed test): stopped, and its shells ended.
  await stopShellsTower(T);
  await endShellpersNamingSocketDir(T.dirs.socket);
  await startShellsTower(T);
});

test.afterAll(async () => {
  if (T === undefined) return;
  await stopShellsTower(T);
  await endShellpersNamingSocketDir(T.dirs.socket);
});

// A failed test keeps the suite Tower's log (every start of it so far), which says what became of each shell.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus && fs.existsSync(T.log)) {
    const file = testInfo.outputPath('shells-tower.log');
    fs.copyFileSync(T.log, file);
    await testInfo.attach('shells-tower.log', { path: file, contentType: 'text/plain' });
  }
});

test.beforeEach(async ({ browser }) => {
  fs.rmSync(T.exitAtOnce, { force: true });
  await onShellsTower(browser, closeAllShells);
});

test.describe('Spec 2225 — shells on the machine, from the machine page', () => {
  test('at 390 × 844: no shell, + Shell, pwd, a second, reload, Tower restart, Close, exits', async ({ page }) => {
    test.setTimeout(240_000);
    await doneWhen(page, { viewport: PHONE, base: T.url, shots: 'phone' });
  });

  test('at 1280 × 800: no shell, + Shell, pwd, a second, reload, Tower restart, Close, exits', async ({ page }) => {
    test.setTimeout(240_000);
    await doneWhen(page, { viewport: DESKTOP, base: T.url, shots: 'desktop' });
  });

  test('at 1280 × 800 with a long state: only the state\'s own wrapping changes', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(DESKTOP);
    await openTower(page, twoPanes(T.url));
    await showMachineViewTab(page, 'Workspaces');
    // A screen that is never ready: "Not ready (claude): it has not reached its ready prompt …".
    setMachineManagerScreen(T, 'trust');
    try {
      expect(await machineManagerAction(page, 'restart')).toBe(200);
      await expect(statusLine(page)).toHaveText(/^Not ready \(claude\): it has not reached its ready prompt/, { timeout: 30_000 });
      await expect(pane(page).locator('.codev-mm-pane__body .terminal-container')).toBeVisible();
      await screenshot(page, 'desktop-long-state');

      const withIt = await partBoxes(page);
      const stateWith = await stateBox(page);
      await takeOutNewShell(page);
      const without = await partBoxes(page);
      const stateWithout = await stateBox(page);

      // What the state's wrapping adds to its line (whole lines of its text; none if it happens to fit).
      const header = '#machine-manager-column .codev-mm-pane__header';
      const body = '#machine-manager-column .codev-mm-pane__body';
      const terminal = '#machine-manager-column .codev-mm-pane__body .terminal-container';
      const title = '#machine-manager-column .codev-mm-pane__title';
      const grown = withIt[header]!.height - without[header]!.height;
      const near = (value: number, expected: number) => expect(Math.abs(value - expected), `${value} is not ${expected}`).toBeLessThanOrEqual(1);
      expect(grown).toBeGreaterThanOrEqual(0);
      near(grown, stateWith.height - stateWithout.height);
      // The line grows by that, the terminal moves down and shrinks by as much; the title, centred in
      // the line, moves down by half; nothing else moves or changes size.
      for (const part of [body, terminal]) {
        near(withIt[part]!.y - without[part]!.y, grown);
        near(without[part]!.height - withIt[part]!.height, grown);
        expect({ x: withIt[part]!.x, width: withIt[part]!.width }).toEqual({ x: without[part]!.x, width: without[part]!.width });
      }
      expect(withIt[header]!.y).toBe(without[header]!.y);
      near(withIt[title]!.y - without[title]!.y, grown / 2);
      expect({ x: withIt[title]!.x, width: withIt[title]!.width, height: withIt[title]!.height })
        .toEqual({ x: without[title]!.x, width: without[title]!.width, height: without[title]!.height });
      const elsewhere = (boxes: Record<string, Box>) => Object.fromEntries(Object.entries(boxes).filter(([part]) => ![header, body, terminal, title].includes(part)));
      expect(elsewhere(withIt)).toEqual(elsewhere(without));
    } finally {
      setMachineManagerScreen(T, 'ready');
      await page.reload();
      expect(await machineManagerAction(page, 'restart')).toBe(200);
      await expect(statusLine(page)).toHaveText(/^Running \(claude\)/, { timeout: 30_000 });
    }
  });

  test('at 390 × 844 behind Codev Cloud\'s /t/<tower>/ prefix: the same, every request under the prefix, nothing the cloud refuses', async ({ page }) => {
    test.setTimeout(240_000);
    let standIn: PrefixStandIn | undefined;
    try {
      standIn = await startPrefixStandIn({ towerPort: T.port, tower: 'made-up-tower' });
      const base = new URL(standIn.base);
      const underPrefix = (url: string) => {
        const seen = new URL(url);
        return seen.host === base.host && seen.pathname.startsWith(base.pathname);
      };
      const requests = recordRequests(page);
      const sockets = recordSockets(page);
      await page.addInitScript(() => {
        const seen: string[] = [];
        (window as unknown as { __violations: string[] }).__violations = seen;
        document.addEventListener('securitypolicyviolation', (event) => seen.push(`${event.violatedDirective} ${event.blockedURI}`));
      });

      await doneWhen(page, { viewport: PHONE, base: standIn.base, shots: null });

      const network = requests.filter((url) => /^(https?|wss?):/.test(url));
      expect(network.length).toBeGreaterThan(0);
      expect(network.filter((url) => !underPrefix(url))).toEqual([]);
      expect(network.some((url) => new URL(url).pathname.endsWith('/api/machine-shells'))).toBe(true);
      expect(sockets.urls.filter((url) => !underPrefix(url))).toEqual([]);
      expect(sockets.urls.some((url) => new URL(url).pathname.includes('/ws/terminal/'))).toBe(true);
      expect(standIn.refused).toEqual([]);
      expect(await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)).toEqual([]);
    } finally {
      await standIn?.close();
    }
  });

  test('five shells at 360 px: no sideways scroll, + Shell visible, the strip scrolls inside itself, a long name cut', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await openTower(page, twoPanes(T.url));
    const opened: MachineShell[] = [];
    for (let i = 0; i < 5; i++) opened.push(await openShellByRequest(page));
    const longName = 'a-shell-whose-name-is-far-too-long-for-its-entry';
    const renamed = await request(page, 'PATCH', `./api/terminals/${encodeURIComponent(opened[4].id)}/rename`, { name: longName });
    expect(renamed.status, renamed.text).toBe(200);

    await showLeftPane(page);
    await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2', 'Shell 3', 'Shell 4', longName], { timeout: LIST_READ_MS });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await expect(newShell(page)).toBeInViewport({ ratio: 1 });
    expect(await strip(page).evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

    const name = shellTab(page, longName).locator('.codev-mm-pane__tab-name');
    expect(await name.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

    // Chosen from the far end of the strip, which scrolls to it; + Shell stays in view.
    await managerTab(page).focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(shellTab(page, longName)).toHaveAttribute('aria-selected', 'true');
    await expect(shellTab(page, longName)).toBeInViewport();
    await expect(newShell(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('two pages on one Tower: a new shell is listed on the other; one closes what the other shows, which says it ended; a reload then shows the Machine Manager', async ({ page, browser }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(DESKTOP);
    await openTower(page, twoPanes(T.url));
    const otherContext = await browser.newContext({ viewport: DESKTOP });
    try {
      const other = await otherContext.newPage();
      await openTower(other, twoPanes(T.url));
      await expect(statusLine(other)).toHaveText(/^Running/, { timeout: 30_000 });

      await newShell(page).click();
      await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1']);
      await newShell(page).click();
      await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2']);
      await expect(shellTab(page, 'Shell 2')).toHaveAttribute('aria-selected', 'true');

      // The other device lists them at its next read.
      await expect(stripTabs(other)).toHaveText(['Machine Manager', 'Shell 1', 'Shell 2'], { timeout: LIST_READ_MS });
      await shellTab(other, 'Shell 2').click();
      await closeButton(other).click();
      await closeQuestion(other, 'Shell 2').getByRole('button', { name: 'Close', exact: true }).click();
      await expect(stripTabs(other)).toHaveText(['Machine Manager', 'Shell 1']);
      await expect(shellTab(other, 'Shell 1')).toHaveAttribute('aria-selected', 'true');

      // The page that showed it: gone from the list, as one that has ended, with no error.
      await expect(stripTabs(page)).toHaveText(['Machine Manager', 'Shell 1'], { timeout: LIST_READ_MS });
      await expect(statusLine(page)).toHaveText('Shell 2 has ended.');
      await expect(errorLines(page)).toHaveCount(0);

      // Remembered was Shell 2, no longer listed: after a reload, the Machine Manager, without a word.
      await page.reload();
      await expect(managerTab(page)).toHaveAttribute('aria-selected', 'true');
      await expect(statusLine(page)).toHaveText(/^Running/, { timeout: 30_000 });
      await expect(endedNote(page)).toHaveCount(0);
    } finally {
      await otherContext.close();
    }
  });

  test('the Machine Manager not running (the off Tower): a shell opens, connects and closes; its entry in the strip says its state', async ({ page }) => {
    test.setTimeout(120_000);
    const off = offTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
    await page.setViewportSize(DESKTOP);
    await page.addInitScript(xtermDrawsAsText);
    await openTower(page, twoPanes(off.url));
    const before = (await keyedJson<{ state: string }>(page, './api/machine-manager')).json.state;
    // Earlier suites may have started it for the session; it is stopped for this test and started again after.
    const wasRunning = ['starting', 'running', 'not-ready'].includes(before);
    if (wasRunning) expect(await machineManagerAction(page, 'stop')).toBe(200);
    try {
      await expect(statusLine(page)).toHaveText(/^(Off|Stopped|Failed)/, { timeout: 15_000 });
      const word = (await statusLine(page).textContent())!.match(/^(Off|Stopped|Failed)/)![1];

      await newShell(page).click();
      await expect(stripTabs(page)).toHaveText([`Machine Manager ${word}`, 'Shell 1']);
      await expect(shellTitle(page)).toHaveText('Shell 1');
      await expect.poll(async () => (await screenText(page)).trim().length, { timeout: 15_000 }).toBeGreaterThan(0);

      await closeButton(page).click();
      await closeQuestion(page, 'Shell 1').getByRole('button', { name: 'Close', exact: true }).click();
      await expect(strip(page)).toHaveCount(0);
      await expect(statusLine(page)).toHaveText(new RegExp(`^${word}`));
      expect(await listShells(page)).toEqual([]);
    } finally {
      for (const shell of await listShells(page)) await request(page, 'DELETE', `./api/machine-shells/${encodeURIComponent(shell.id)}`);
      if (wasRunning) expect(await machineManagerAction(page, 'start')).toBe(200);
    }
  });
});
