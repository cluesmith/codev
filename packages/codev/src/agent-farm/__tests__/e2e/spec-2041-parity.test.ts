/**
 * Spec 2041 (plan phase 11), tests 20 and 25: nothing today's landing page offers was lost when it
 * became two panes. Runs only through `playwright.site-manager.config.ts`: a fresh Tower on a
 * throwaway port, running the stub Site Manager, with workspaces made here.
 *
 * Test 20's parity checks drive each action of the parity inventory (spec, Current State) that the
 * four Playwright files carried over from today's page do not drive already, and assert the API
 * call it makes or the URL it opens. Each runs twice: on the page as Tower serves it, and under
 * Codev Cloud's `/t/<tower>/` prefix through the proxy stand-in (`prefix-stand-in.ts`), since
 * every action must work in both places. Already covered, and not repeated here:
 *
 * - Open (the dashboard), a terminal's full-screen link, Open IDE and nothing opening inside the
 *   page: `spec-2041-two-pane` (test 21), `tower-integration` and `pir-1914-ide-link-cloud`, with
 *   Open IDE's cloud-availability rules;
 * - the Peers panel: `peers-panel`; Codev Cloud's status, connect dialog, device-name validation and
 *   disconnect: `tower-cloud-connect`; cloud-served detection: `spec-2041-proxy-prefix`;
 * - the status poll and the one event stream: `spec-2041-two-pane` (test 19).
 *
 * Two inventory lines have no control to drive, on `main` as here: a recent workspace carries no
 * copy-path button (only a running one does), and `logout()` has no caller.
 *
 * Test 25 opens Tower's URLs as they were before: `/` and `/index.html` (the left pane's terminal
 * connects from both), `/workspace/<b64>/` with `?tab=` and `?fullscreen=1`, `/ide/` (forwarded to a
 * stand-in IDE server) and the annotator.
 */

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';
import {
  LIVE,
  keyedJson,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  recordRequests,
  recordSockets,
  removeWorkspaces,
  runDirs,
  siteManagerTerminalId,
  stopWorkspaces,
  type Workspaces,
} from './site-manager-page.js';

test.describe.configure({ mode: 'serial' });

// Made in beforeAll, removed in afterAll. ALPHA runs throughout; GAMMA is the one Launch starts.
let MADE: Workspaces | undefined;
let ALPHA = '';
let GAMMA = '';
let STAND_IN: PrefixStandIn;

const card = (page: Page, name: string) => page.locator('.instance').filter({ hasText: name });
const toast = (page: Page, text: string | RegExp) => page.locator('#toast-container .toast').filter({ hasText: text });

function b64url(value: string): string {
  return Buffer.from(value).toString('base64url');
}

/** A URL the page names relatively, as the browser resolves it from where the page is. */
function resolved(page: Page, relative: string): string {
  return new URL(relative, page.url()).href;
}

/** Delete a workspace's tab (a shell or a file), with the page's key. */
async function closeTab(page: Page, workspace: string, id: string): Promise<void> {
  const status = await page.evaluate(async (url) => {
    const response = await fetch(url, { method: 'DELETE', headers: { 'codev-tower-key': localStorage.getItem('codev-tower-key') ?? '' } });
    return response.status;
  }, `./workspace/${b64url(workspace)}/api/tabs/${id}`);
  expect(status).toBeLessThan(400);
}

test.beforeAll(async ({ browser }) => {
  MADE = makeWorkspaces('spec-2041-parity', ['parity-alpha', 'parity-gamma']);
  [ALPHA, GAMMA] = MADE.paths;
  STAND_IN = await startPrefixStandIn({ towerPort: Number(process.env.TOWER_TEST_PORT), tower: 'parity-tower' });
  const page = await browser.newPage();
  await openTower(page);
  await launchWorkspaces(page, [ALPHA]);
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await openTower(page);
  try {
    await stopWorkspaces(page, [ALPHA, GAMMA]);
  } finally {
    await page.close();
    await STAND_IN?.close();
    removeWorkspaces(MADE);
  }
});

const VIAS = [
  { name: 'locally', base: () => '/' },
  { name: "under Codev Cloud's prefix", base: () => STAND_IN.base },
];

for (const via of VIAS) {
  test.describe(`Spec 2041 — test 20: today's landing-page actions, ${via.name}`, () => {
    test('New Shell posts to the workspace\'s shell route; the shell is listed, and its link opens it full screen', async ({ page, context }) => {
      await openTower(page, via.base());
      const alpha = card(page, 'parity-alpha');
      const shellRoute = resolved(page, `./workspace/${b64url(ALPHA)}/api/tabs/shell`);

      const [request] = await Promise.all([
        page.waitForRequest((r) => r.url() === shellRoute && r.method() === 'POST'),
        alpha.getByRole('button', { name: '+ Create' }).click(),
      ]);
      const response = (await request.response())!;
      expect(response.status()).toBe(200);
      const shell = await response.json() as { id: string; name: string };
      await expect(toast(page, `Shell created: ${shell.name}`)).toBeVisible();

      // Listed on the card once the page refreshes, with a full-screen link to it.
      const link = alpha.locator(`.port-item a[href*="tab=${shell.id}"]`);
      await expect(link).toBeVisible({ timeout: 15_000 });
      await expect(link).toHaveAttribute('target', '_blank');
      const href = new URL((await link.getAttribute('href'))!, page.url());
      expect(`${href.origin}${href.pathname}`).toBe(resolved(page, `./workspace/${b64url(ALPHA)}/`));
      expect(href.searchParams.get('fullscreen')).toBe('1');
      const [fullscreen] = await Promise.all([context.waitForEvent('page'), link.click()]);
      await expect(fullscreen.locator('.fullscreen-terminal .xterm')).toBeVisible({ timeout: 15_000 });
      await fullscreen.close();

      await closeTab(page, ALPHA, shell.id);
    });

    test('Restart refreshes the page and never calls the stop route (#430)', async ({ page }) => {
      await openTower(page, via.base());
      const alpha = card(page, 'parity-alpha');
      const links = async () => alpha.locator('.port-item a').evaluateAll((anchors) => anchors.map((a) => a.getAttribute('href')));
      const before = await links();
      const requests = recordRequests(page);

      await Promise.all([
        page.waitForRequest((r) => r.url() === resolved(page, './api/status')),
        alpha.getByRole('button', { name: 'Restart' }).click(),
      ]);
      await expect(toast(page, 'Refreshing dashboard...')).toBeVisible();
      expect(requests.filter((url) => new URL(url).pathname.endsWith('/api/stop'))).toEqual([]);
      // Still running, with the same terminals.
      await expect(alpha.locator('.status-badge.running')).toBeVisible();
      expect(await links()).toEqual(before);
    });

    test('Copy path puts the workspace\'s path on the clipboard', async ({ page, context }) => {
      await openTower(page, via.base());
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
      await card(page, 'parity-alpha').getByTitle('Copy path').click();
      await expect(toast(page, 'Path copied')).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ALPHA);
    });

    test('Stop posts the workspace to the stop route and it moves to Recent, whose Start launches it again', async ({ page }) => {
      await openTower(page, via.base());
      const alpha = card(page, 'parity-alpha');

      const [stop] = await Promise.all([
        page.waitForRequest((r) => r.url() === resolved(page, './api/stop') && r.method() === 'POST'),
        alpha.getByRole('button', { name: 'Stop', exact: true }).click(),
      ]);
      expect(stop.postDataJSON()).toEqual({ workspacePath: ALPHA });
      expect((await stop.response())!.status()).toBe(200);
      await expect(toast(page, 'Workspace stopped')).toBeVisible();
      const recent = page.locator('.recent-item').filter({ hasText: 'parity-alpha' });
      await expect(recent).toBeVisible({ timeout: 15_000 });
      await expect(alpha).toHaveCount(0);

      const [launch] = await Promise.all([
        page.waitForRequest((r) => r.url() === resolved(page, './api/launch') && r.method() === 'POST'),
        recent.getByRole('button', { name: 'Start' }).click(),
      ]);
      expect(launch.postDataJSON()).toEqual({ workspacePath: ALPHA });
      expect((await launch.response())!.status()).toBe(200);
      await expect(toast(page, 'Workspace launching...')).toBeVisible();
      await expect(alpha.locator('.status-badge.running')).toBeVisible({ timeout: 30_000 });
      await expect(recent).toHaveCount(0);
    });

    test('Launch New Workspace: the path autocompletes from the browse route, and Launch posts it to the launch route', async ({ page }) => {
      await openTower(page, via.base());
      const input = page.locator('#project-path');
      const launchButton = page.getByRole('button', { name: 'Launch', exact: true });

      // Nothing typed: it says so and asks Tower nothing.
      const requests = recordRequests(page);
      await launchButton.click();
      await expect(toast(page, 'Please enter a workspace path')).toBeVisible();
      expect(requests.filter((url) => new URL(url).pathname.endsWith('/api/launch'))).toEqual([]);

      // A partial path: suggestions from the browse route, the workspace marked as one.
      const typed = path.join(MADE!.root, 'parity-g');
      const [browse] = await Promise.all([
        page.waitForRequest((r) => r.url().startsWith(resolved(page, './api/browse?'))),
        input.fill(typed),
      ]);
      expect(new URL(browse.url()).searchParams.get('path')).toBe(typed);
      const suggestion = page.locator('#autocomplete-dropdown.show .autocomplete-item').filter({ hasText: GAMMA });
      await expect(suggestion).toBeVisible();
      await expect(suggestion.locator('.project-badge')).toHaveText('codev');

      // Chosen by keyboard, then launched.
      await input.press('ArrowDown');
      await input.press('Enter');
      await expect(input).toHaveValue(`${GAMMA}/`);
      const [launch] = await Promise.all([
        page.waitForRequest((r) => r.url() === resolved(page, './api/launch') && r.method() === 'POST'),
        launchButton.click(),
      ]);
      expect(launch.postDataJSON()).toEqual({ workspacePath: `${GAMMA}/` });
      expect((await launch.response())!.status()).toBe(200);
      await expect(toast(page, 'Workspace launching... Please wait a moment.')).toBeVisible();
      await expect(input).toHaveValue('');
      await expect(card(page, 'parity-gamma').locator('.status-badge.running')).toBeVisible({ timeout: 30_000 });

      await stopWorkspaces(page, [GAMMA]);
    });

    test('an event on the event stream shows a toast and a browser notification', async ({ page }) => {
      // The browser's notifications, recorded: granted, as a person who allowed them has it.
      await page.addInitScript(() => {
        const shown: Array<Record<string, unknown>> = [];
        (window as unknown as { __notifications: typeof shown }).__notifications = shown;
        class RecordedNotification {
          static permission = 'granted';
          static requestPermission() { return Promise.resolve('granted'); }
          constructor(title: string, options: Record<string, unknown> = {}) { shown.push({ title, ...options }); }
          close() {}
        }
        (window as unknown as { Notification: unknown }).Notification = RecordedNotification;
      });
      const requests = recordRequests(page);
      await openTower(page, via.base());
      await expect.poll(() => requests.filter((url) => url === resolved(page, './api/events'))).toHaveLength(1);

      const marker = `parity-${Date.now()}`;
      const sent = await keyedJson<{ success: boolean }>(page, './api/notify', { type: 'info', title: 'Parity check', body: marker });
      expect(sent.json.success).toBe(true);

      await expect(toast(page, `Parity check: ${marker}`)).toBeVisible();
      const notifications = () => page.evaluate(() => (window as unknown as { __notifications: Array<Record<string, unknown>> }).__notifications);
      await expect.poll(async () => (await notifications()).filter((n) => n.body === marker)).toHaveLength(1);
      const [shown] = (await notifications()).filter((n) => n.body === marker);
      expect(shown.title).toBe('Parity check');
      // Nothing it would fetch from outside the page's own place.
      expect(shown.icon).toBeUndefined();
    });
  });
}

test.describe("Spec 2041 — test 25: Tower's URLs work as before", () => {
  test('/ and /index.html serve the page, and the left pane\'s terminal connects from both', async ({ page }) => {
    const sockets = recordSockets(page);
    for (const entry of ['/', '/index.html']) {
      // What this entry's page opens and receives, not what the one before it did.
      const urlsBefore = sockets.urls.length;
      const framesBefore = sockets.frames.length;
      await openTower(page, entry);
      await expect(card(page, 'parity-alpha')).toBeVisible();
      await expect(page.locator('.codev-sm-pane__status')).toHaveText(LIVE, { timeout: 30_000 });
      const terminalId = await siteManagerTerminalId(page);
      expect(terminalId).not.toBeNull();
      // From the page's directory, never appended to `index.html`.
      const socket = resolved(page, `./ws/terminal/${terminalId}`).replace(/^http:/, 'ws:');
      expect(socket).not.toContain('index.html');
      await expect.poll(() => sockets.urls.slice(urlsBefore)).toContain(socket);
      await expect.poll(() => sockets.frames.slice(framesBefore).join(''), { timeout: 15_000 }).toContain('stub site manager');
    }
  });

  test('/workspace/<b64>/ opens the dashboard, ?tab= selects the tab it names, and ?fullscreen=1 shows that terminal alone', async ({ page }) => {
    await openTower(page);
    const shell = await keyedJson<{ id: string; name: string }>(page, `./workspace/${b64url(ALPHA)}/api/tabs/shell`, {});
    expect(shell.status).toBe(200);
    const dashboard = `/workspace/${b64url(ALPHA)}/`;
    try {
      await page.goto(dashboard);
      await expect(page.locator('.app-title')).toContainText('overview', { timeout: 15_000 });

      await page.goto(`${dashboard}?tab=${shell.json.id}`);
      const contentTabs = page.getByRole('tablist', { name: 'Content tabs' });
      await expect(contentTabs.getByRole('tab', { selected: true })).toContainText(shell.json.name, { timeout: 15_000 });

      await page.goto(`${dashboard}?tab=${shell.json.id}&fullscreen=1`);
      await expect(page.locator('.fullscreen-terminal .xterm')).toBeVisible({ timeout: 15_000 });
      await expect(contentTabs).toHaveCount(0);
    } finally {
      await openTower(page);
      await closeTab(page, ALPHA, shell.json.id);
    }
  });

  test('/ide/ forwards to the IDE server, opened from the Open IDE link', async ({ page, context }) => {
    // A stand-in IDE server, recorded where Tower looks for the IDE, for this test only.
    const ide = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`stand-in ide ${req.url}`);
    });
    await new Promise<void>((resolve) => ide.listen(0, '127.0.0.1', resolve));
    const record = path.join(runDirs().agentFarm, 'ide-server.json');
    fs.writeFileSync(record, JSON.stringify({
      prefix: '/ide',
      port: (ide.address() as AddressInfo).port,
      serverPath: '/nonexistent/stand-in-ide',
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }));
    try {
      await openTower(page);
      const openIde = card(page, 'parity-alpha').getByRole('link', { name: 'Open IDE' });
      await expect(openIde).toBeVisible({ timeout: 15_000 });
      const [mint, opened] = await Promise.all([
        page.waitForRequest((r) => r.url() === resolved(page, './api/ide/session') && r.method() === 'POST'),
        context.waitForEvent('page'),
        openIde.click(),
      ]);
      expect((await mint.response())!.ok()).toBe(true);
      await expect(opened.locator('body')).toContainText(`stand-in ide /ide/?folder=${encodeURIComponent(ALPHA)}`);
      expect(new URL(opened.url()).pathname).toBe('/ide/');
      await opened.close();
    } finally {
      fs.rmSync(record, { force: true });
      await new Promise<void>((resolve) => ide.close(() => resolve()));
    }
  });

  test('the annotator serves a file tab', async ({ page }) => {
    const marker = `annotator parity ${Date.now()}`;
    fs.writeFileSync(path.join(ALPHA, 'parity-notes.md'), `# Parity\n\n${marker}\n`);
    await openTower(page);
    const tab = await keyedJson<{ id: string }>(page, `./workspace/${b64url(ALPHA)}/api/tabs/file`, { path: 'parity-notes.md' });
    expect(tab.status).toBe(200);
    try {
      await page.goto(`/workspace/${b64url(ALPHA)}/api/annotate/${tab.json.id}/`);
      await expect(page.getByText(marker).first()).toBeVisible({ timeout: 15_000 });
    } finally {
      await openTower(page);
      await closeTab(page, ALPHA, tab.json.id);
    }
  });
});
