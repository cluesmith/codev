/**
 * Spec 2041 (plan phase 11), tests 20 and 25: nothing today's landing page offers was lost when it
 * became two panes. Runs only through `playwright.machine-manager.config.ts`: a fresh Tower on a
 * throwaway port, running the stub Machine Manager, with workspaces made here.
 *
 * Test 20's parity checks drive each action of the parity inventory (spec, Current State) that the
 * four Playwright files carried over from today's page do not drive already, and assert the API
 * call it makes or the URL it opens. Each runs twice: on the page as Tower serves it, and under
 * Codev Cloud's `/t/<tower>/` prefix through the proxy stand-in (`prefix-stand-in.ts`), since
 * every action must work in both places. Already covered, and not repeated here:
 *
 * - the dashboard, an agent's terminal, the Codev IDE and nothing opening inside the page:
 *   `spec-2041-two-pane` (test 21), `tower-integration` and `pir-1914-ide-link-cloud`, with the
 *   IDE's cloud-availability rules;
 * - the Peers panel: `peers-panel`; Codev Cloud's status, connect dialog, device-name validation and
 *   disconnect: `tower-cloud-connect`; cloud-served detection: `spec-2041-proxy-prefix`;
 * - the status poll and the one event stream: `spec-2041-two-pane` (test 19).
 *
 * Spec 2045 (R15) removed Home's Stop, Restart, New Shell, copy path, Launch and Recent controls:
 * stopping, restarting, adding and removing a workspace are asked of the Machine Manager, or done with
 * `afx`. Their rows here now check that the controls are gone and that the routes behind them still
 * answer, and that the Workspaces tab's tree (Issue #2060) replaces Recent: a stopped workspace's Start
 * launches it.
 * Restart and copy path never had a route. `logout()` has no caller, on `main` as here.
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
  expandRow,
  keyedJson,
  showMachineViewTab,
  machineTree,
  workspaceRow,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  recordRequests,
  recordSockets,
  removeWorkspaces,
  runDirs,
  machineManagerTerminalId,
  stopWorkspaces,
  type Workspaces,
} from './machine-manager-page.js';

test.describe.configure({ mode: 'serial' });

// Made in beforeAll, removed in afterAll. ALPHA runs throughout; GAMMA is the one the launch route starts.
let MADE: Workspaces | undefined;
let ALPHA = '';
let GAMMA = '';
let STAND_IN: PrefixStandIn;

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
    test("Home's workspace controls are gone: no bare Stop, Restart, New Shell, copy path, Launch or Recent (each workspace's own Stop is #2061's)", async ({ page }) => {
      await openTower(page, via.base());
      await showMachineViewTab(page, 'Workspaces');
      await expect(workspaceRow(page, 'parity-alpha')).toBeVisible({ timeout: 15_000 });
      for (const name of ['Stop', 'Restart', '+ Create', 'Launch']) {
        await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
      }
      await expect(workspaceRow(page, 'parity-alpha').getByRole('button', { name: 'Stop parity-alpha' })).toBeVisible();
      await expect(page.getByTitle('Copy path')).toHaveCount(0);
      await expect(page.locator('#project-path')).toHaveCount(0);
      await expect(page.getByText('Recent Workspaces')).toHaveCount(0);
      await expect(page.getByText('Launch New Workspace')).toHaveCount(0);
      // Where they went, said on the page.
      await expect(page.getByText('To restart or remove a workspace, ask the Machine Manager on the left.')).toBeVisible();
    });

    test("New Shell's route still answers: a shell posted to the workspace's shell route opens full screen", async ({ page, context }) => {
      await openTower(page, via.base());
      const shell = await keyedJson<{ id: string; name: string }>(page, `./workspace/${b64url(ALPHA)}/api/tabs/shell`, {});
      expect(shell.status).toBe(200);
      try {
        const opened = await context.newPage();
        await opened.goto(resolved(page, `./workspace/${b64url(ALPHA)}/?tab=${shell.json.id}&fullscreen=1`));
        await expect(opened.locator('.fullscreen-terminal .xterm')).toBeVisible({ timeout: 15_000 });
        await opened.close();
      } finally {
        await closeTab(page, ALPHA, shell.json.id);
      }
    });

    test("Stop's route still answers: the workspace moves to the tree's stopped group, whose Start launches it again", async ({ page }) => {
      await openTower(page, via.base());
      await showMachineViewTab(page, 'Workspaces');
      await expect(workspaceRow(page, 'parity-alpha')).toBeVisible({ timeout: 15_000 });
      const stopped = await keyedJson<{ stopped: unknown[] }>(page, './api/stop', { workspacePath: ALPHA });
      expect(stopped.status).toBe(200);
      expect(stopped.json.stopped.length).toBeGreaterThan(0);

      // The tree reads its agents on the next event or its backstop: the workspace leaves the
      // running rows and is under "Stopped workspaces", with its Start.
      const group = machineTree(page).getByRole('row', { name: /^Stopped workspaces · \d+/ });
      await expect(workspaceRow(page, 'parity-alpha')).toHaveCount(0, { timeout: 30_000 });
      await expect(group).toBeVisible();
      await expandRow(group);
      const start = machineTree(page).getByRole('button', { name: 'Start parity-alpha', exact: true });

      const [launch] = await Promise.all([
        page.waitForRequest((r) => r.url() === resolved(page, './api/launch') && r.method() === 'POST'),
        start.click(),
      ]);
      expect(launch.postDataJSON()).toEqual({ workspacePath: ALPHA });
      expect((await launch.response())!.status()).toBe(200);
      await expect(workspaceRow(page, 'parity-alpha')).toBeVisible({ timeout: 30_000 });
      await expect(start).toHaveCount(0);
    });

    test("Launch's routes still answer: the browse route suggests a workspace, and the launch route starts it", async ({ page }) => {
      await openTower(page, via.base());
      await showMachineViewTab(page, 'Workspaces');
      const typed = path.join(MADE!.root, 'parity-g');
      const browse = await page.evaluate(async (url) => {
        const response = await fetch(url, { headers: { 'codev-tower-key': localStorage.getItem('codev-tower-key') ?? '' } });
        return { status: response.status, json: await response.json() as { suggestions: Array<{ path: string; isWorkspace: boolean }> } };
      }, `./api/browse?path=${encodeURIComponent(typed)}`);
      expect(browse.status).toBe(200);
      expect(browse.json.suggestions).toContainEqual(expect.objectContaining({ path: GAMMA, isWorkspace: true }));

      const launched = await keyedJson<{ success: boolean; error?: string }>(page, './api/launch', { workspacePath: GAMMA });
      expect(launched.json.success, launched.json.error).toBe(true);
      await expect(workspaceRow(page, 'parity-gamma')).toBeVisible({ timeout: 30_000 });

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

      // Spec 2045 R15: an overview-changed event (every agent's state change) refreshes the Machine
      // view, and shows neither a toast nor a notification.
      const quiet = `parity-quiet-${Date.now()}`;
      const agentsReads = () => requests.filter((url) => new URL(url).pathname.endsWith('/api/machine/agents')).length;
      const readsBefore = agentsReads();
      const changed = await keyedJson<{ success: boolean }>(page, './api/notify', { type: 'overview-changed', title: 'Overview changed', body: quiet });
      expect(changed.json.success).toBe(true);
      await expect.poll(agentsReads, { timeout: 10_000 }).toBeGreaterThan(readsBefore);
      await expect(toast(page, quiet)).toHaveCount(0);
      expect((await notifications()).filter((n) => n.body === quiet)).toEqual([]);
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
      await showMachineViewTab(page, 'Workspaces');
      await expect(workspaceRow(page, 'parity-alpha')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.codev-mm-pane__status')).toHaveText(LIVE, { timeout: 30_000 });
      const terminalId = await machineManagerTerminalId(page);
      expect(terminalId).not.toBeNull();
      // From the page's directory, never appended to `index.html` (`kind` names the window, Spec 2202).
      const socket = resolved(page, `./ws/terminal/${terminalId}?kind=dashboard`).replace(/^http:/, 'ws:');
      expect(socket).not.toContain('index.html');
      await expect.poll(() => sockets.urls.slice(urlsBefore)).toContain(socket);
      await expect.poll(() => sockets.frames.slice(framesBefore).join(''), { timeout: 15_000 }).toContain('stub machine manager');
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

  test("/ide/ forwards to the IDE server, opened from a workspace row's Codev IDE icon", async ({ page, context }) => {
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
      await showMachineViewTab(page, 'Workspaces');
      const openIde = workspaceRow(page, 'parity-alpha').getByRole('button', { name: 'Open parity-alpha in the Codev IDE', exact: true });
      await expect(openIde).toBeEnabled({ timeout: 30_000 });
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
