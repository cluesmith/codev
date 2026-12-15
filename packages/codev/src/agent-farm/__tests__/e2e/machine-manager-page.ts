/**
 * Shared steps for the landing-page suites (Spec 2041, plan phase 10), run through
 * `playwright.machine-manager.config.ts` only: its main Tower runs the stub Machine Manager, and
 * workspace architects run a stub (`helpers/architect-stub.mjs`).
 *
 * The key is the one Tower injects into its own page, kept by that page in the browser, as a
 * person's browser keeps it. Every API call a test makes goes through a page with that key; the
 * test process never reads a key.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { peersDirs } from './peers-isolation.js';
import { MACHINE_MANAGER_RUN_ROOT } from './machine-manager-teardown.js';

/** The pane's state line once the Machine Manager has a terminal. */
export const LIVE = /^(Starting|Running|Not ready)/;

/** The run's directories, as the config made them for this run. */
export function runDirs() {
  return peersDirs(process.env, MACHINE_MANAGER_RUN_ROOT).dirs;
}

/** Throwaway workspaces, and the folder that holds them, which {@link removeWorkspaces} deletes. */
export interface Workspaces {
  root: string;
  paths: string[];
}

/**
 * Throwaway workspaces, each a git repository with a `codev/` directory (so launching it adopts
 * nothing). They go under `~/.agent-farm/test-workspaces/`, as other e2e tests' workspaces do:
 * Tower leaves a workspace under the temp directory out of `/api/status`, and one under a
 * `.builders/` path is a builder worktree, never a workspace, so the run folder and Playwright's
 * output folder (inside a builder's worktree when a builder runs this) will not do. `origin`, when
 * given, is the git remote of the first one: a URL carrying a credential, which the page must
 * never show. The others have none.
 */
export function makeWorkspaces(prefix: string, names: string[], origin?: string): Workspaces {
  const base = path.join(os.homedir(), '.agent-farm', 'test-workspaces');
  fs.mkdirSync(base, { recursive: true });
  sweepStaleWorkspaces(base, prefix);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, `${prefix}-`)));
  const paths = names.map((name, index) => {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, 'codev'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    if (index === 0 && origin) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: dir });
    return dir;
  });
  return { root, paths };
}

/** How old a leftover folder must be before a later run removes it: no live run is that old. */
const STALE_WORKSPACES_MS = 24 * 60 * 60 * 1000;

/**
 * A crashed run never reaches its teardown and leaves its folder behind. The next run of the same
 * suite removes its own leftovers: only this prefix's folders, by `mkdtemp`'s exact name shape
 * (the prefix, a dash and six characters), real directories (never a link), over a day old, so a
 * run going on at the same time keeps its own.
 */
function sweepStaleWorkspaces(base: string, prefix: string): void {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const shape = new RegExp('^' + escaped + '-[A-Za-z0-9]{6}$');
  for (const name of fs.readdirSync(base)) {
    if (!shape.test(name)) continue;
    const folder = path.join(base, name);
    const stat = fs.lstatSync(folder);
    if (stat.isDirectory() && Date.now() - stat.mtimeMs > STALE_WORKSPACES_MS) {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }
}

/** Delete the workspaces' folder, once they are stopped. */
export function removeWorkspaces(workspaces: Workspaces | undefined): void {
  if (workspaces !== undefined) fs.rmSync(workspaces.root, { recursive: true, force: true });
}

/**
 * Open a Tower's landing page and wait until it keeps its key and has rendered its tabs (shown or
 * not: `?pane=manager` hides them). The waits are driven from the test process, so they hold under
 * a page whose clock is faked.
 */
export async function openTower(page: Page, url = '/'): Promise<void> {
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('codev-tower-key') !== null)).toBe(true);
  await expect(page.getByRole('tab', { name: 'Overview', includeHidden: true })).toBeAttached();
}

/** The Tower page's tabs (Issue #2060): the Machine view's three, and Machine. */
export type MachineTabName = 'Overview' | 'Attention' | 'Workspaces' | 'Machine';

/**
 * A tab of the Tower page, by its label (the Attention one may carry counts after it: `Attention 3`,
 * `Attention 3 1 stuck`).
 */
export function machineViewTab(page: Page, name: MachineTabName): Locator {
  return page.getByRole('tab', { name: new RegExp(`^${name}\\b`) });
}

/** Select a tab of the Tower page, and wait until it is shown. */
export async function showMachineViewTab(page: Page, name: MachineTabName): Promise<void> {
  await machineViewTab(page, name).click();
  await expect(machineViewTab(page, name)).toHaveAttribute('aria-selected', 'true');
}

/** The Workspaces tab's tree (Spec 2045; on its own tab since Issue #2060). */
export function machineTree(page: Page): Locator {
  return page.getByRole('treegrid', { name: 'Workspaces' });
}

/**
 * A running workspace's row in the Workspaces tab's tree, by the workspace's name (a tree row is named by
 * its item's text). An architect or builder of the same name is a row of another kind.
 */
export function workspaceRow(page: Page, name: string): Locator {
  return machineTree(page).getByRole('row', { name, exact: true }).filter({ has: page.locator('.codev-machine-row--workspace') });
}

/** Open a tree row (a workspace, or the stopped group) by its chevron, if it is not open already. */
export async function expandRow(row: Locator): Promise<void> {
  await expect(row).toHaveAttribute('aria-expanded', /^(true|false)$/);
  if ((await row.getAttribute('aria-expanded')) === 'true') return;
  await row.locator('.codev-machine-chevron').click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}

/** A stopped workspace's row, under the tree's "Stopped workspaces" group (open the group first). */
export function stoppedWorkspaceRow(page: Page, name: string): Locator {
  return machineTree(page).getByRole('row', { name, exact: true }).filter({ has: page.locator('.codev-machine-row--stopped-workspace') });
}

/** A request to the page's Tower with the page's key; its JSON answer. */
export async function keyedJson<T>(page: Page, url: string, body?: unknown): Promise<{ status: number; json: T }> {
  return page.evaluate(async ({ url, body }) => {
    const headers: Record<string, string> = { 'codev-tower-key': localStorage.getItem('codev-tower-key') ?? '' };
    const init: RequestInit = { headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.method = 'POST';
      init.body = JSON.stringify(body);
    }
    const response = await fetch(url, init);
    return { status: response.status, json: await response.json() };
  }, { url, body }) as Promise<{ status: number; json: T }>;
}

interface StatusInstance {
  workspacePath: string;
  running: boolean;
}

/** Launch the workspaces, and wait until the page's Tower lists each one running. */
export async function launchWorkspaces(page: Page, workspaces: string[]): Promise<void> {
  for (const workspacePath of workspaces) {
    const launched = await keyedJson<{ success: boolean; error?: string }>(page, './api/launch', { workspacePath });
    expect(launched.json.success, launched.json.error).toBe(true);
  }
  await expect.poll(async () => {
    const status = await keyedJson<{ instances: StatusInstance[] }>(page, './api/status');
    return workspaces.every((w) => status.json.instances.some((i) => i.workspacePath === w && i.running));
  }, { timeout: 30_000 }).toBe(true);
}

/** Stop the workspaces (their architects' shellpers go with them). */
export async function stopWorkspaces(page: Page, workspaces: string[]): Promise<void> {
  for (const workspacePath of workspaces) {
    await keyedJson(page, './api/stop', { workspacePath });
  }
}

/**
 * Ask the page's Tower to start, stop or restart its Machine Manager, through the route `afx manager`
 * uses (Spec 2045 R16: the pane offers only Start, and only while the Machine Manager is not running).
 * Resolves with the HTTP status.
 */
export async function machineManagerAction(page: Page, action: 'start' | 'stop' | 'restart'): Promise<number> {
  return page.evaluate(async (action) => {
    const response = await fetch(`./api/machine-manager/${action}`, { method: 'POST', headers: { 'codev-tower-key': localStorage.getItem('codev-tower-key') ?? '' } });
    return response.status;
  }, action);
}

/** The Machine Manager's terminal id, as its Tower reports it. */
export async function machineManagerTerminalId(page: Page): Promise<string | null> {
  return (await keyedJson<{ terminalId: string | null }>(page, './api/machine-manager')).json.terminalId;
}

/**
 * The time a screenshot waits first. The terminal flushes what it replays on a timer and draws it
 * on a canvas the test cannot read, so a screenshot taken at once can show it blank.
 */
const SCREENSHOT_SETTLE_MS = 1500;

/** A screenshot of the page, kept with the test's results for review. */
export async function screenshot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(SCREENSHOT_SETTLE_MS);
  const file = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  await test.info().attach(name, { path: file, contentType: 'image/png' });
}

/** Every request the page makes from now on, by URL. */
export function recordRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  return urls;
}

/**
 * Every terminal socket the page opens from now on, with what the terminal wrote: the text of each
 * data frame received (a binary frame whose first byte is 0x01, that byte removed; control frames,
 * 0x00 and JSON, are left out). So `frames.join('')` is the terminal's output, as the page saw it.
 */
export function recordSockets(page: Page): { urls: string[]; frames: string[] } {
  const observed = { urls: [] as string[], frames: [] as string[] };
  page.on('websocket', (socket) => {
    observed.urls.push(socket.url());
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string' && payload[0] === 0x01) observed.frames.push(payload.subarray(1).toString('utf8'));
    });
  });
  return observed;
}

/** Simulate the browser tab being hidden (`hidden: true`) or shown again, as a visibility change. */
export async function setDocumentHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((hide) => {
    if (hide) {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    } else {
      delete (document as unknown as Record<string, unknown>).hidden;
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}
