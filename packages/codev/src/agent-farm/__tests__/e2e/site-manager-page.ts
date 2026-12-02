/**
 * Shared steps for the landing-page suites (Spec 2041, plan phase 10), run through
 * `playwright.site-manager.config.ts` only: its main Tower runs the stub Site Manager, and
 * workspace architects run `bash`.
 *
 * The key is the one Tower injects into its own page, kept by that page in the browser, as a
 * person's browser keeps it. Every API call a test makes goes through a page with that key; the
 * test process never reads a key.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { peersDirs } from './peers-isolation.js';
import { SITE_MANAGER_RUN_ROOT } from './site-manager-teardown.js';

/** The pane's state line once the Site Manager has a terminal. */
export const LIVE = /^(Starting|Running|Not ready)/;

/** The run's directories, as the config made them for this run. */
export function runDirs() {
  return peersDirs(process.env, SITE_MANAGER_RUN_ROOT).dirs;
}

/**
 * Throwaway workspaces under the run folder, each with a `codev/` directory (so launching it
 * adopts nothing). `origin`, when given, is set as the git remote of the first one: a URL carrying
 * a credential, which the page must never show.
 */
export function makeWorkspaces(names: string[], origin?: string): string[] {
  const root = path.join(path.dirname(runDirs().agentFarm), 'workspaces');
  return names.map((name, index) => {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, 'codev'), { recursive: true });
    if (index === 0 && origin && !fs.existsSync(path.join(dir, '.git'))) {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: dir });
    }
    // Tower keys a workspace by its canonical path (/tmp is /private/tmp on macOS).
    return fs.realpathSync(dir);
  });
}

/**
 * Open a Tower's landing page and wait until it keeps its key and shows its tabs. The waits are
 * driven from the test process, so they hold under a page whose clock is faked.
 */
export async function openTower(page: Page, url = '/'): Promise<void> {
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('codev-tower-key') !== null)).toBe(true);
  await expect(page.getByRole('tab', { name: 'Home' })).toBeVisible();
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

/** The Site Manager's terminal id, as its Tower reports it. */
export async function siteManagerTerminalId(page: Page): Promise<string | null> {
  return (await keyedJson<{ terminalId: string | null }>(page, './api/site-manager')).json.terminalId;
}

/** A screenshot of the page, kept with the test's results for review. */
export async function screenshot(page: Page, name: string): Promise<void> {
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

/** Every terminal socket the page opens from now on, with the text of each frame it receives. */
export function recordSockets(page: Page): { urls: string[]; frames: string[] } {
  const observed = { urls: [] as string[], frames: [] as string[] };
  page.on('websocket', (socket) => {
    observed.urls.push(socket.url());
    socket.on('framereceived', ({ payload }) => {
      observed.frames.push(typeof payload === 'string' ? payload : payload.toString('utf8'));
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
