/**
 * Spec 2041 (plan phase 10): the landing page's machine-level tabs (spec test 19a). Home is today's
 * page with one line about the machine; Machine shows `/api/site`. Runs only through
 * `playwright.site-manager.config.ts`, against its main Tower with two workspaces launched here,
 * one of them a git repository whose origin carries a credential.
 */

import { test, expect, type Page } from '@playwright/test';
import type { SiteStatus } from '@cluesmith/codev-types';
import {
  keyedJson,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  removeWorkspaces,
  recordRequests,
  screenshot,
  setDocumentHidden,
  stopWorkspaces,
  type Workspaces,
} from './site-manager-page.js';

test.describe.configure({ mode: 'serial' });

const ORIGIN_WITH_CREDENTIAL = 'https://builder:s3cret-token@example.com/org/machine-alpha.git';
const ORIGIN_SHOWN = 'https://example.com/org/machine-alpha.git';
const TAB_KEY = 'codev-tower-tab';

// Made in beforeAll, removed in afterAll.
let MADE: Workspaces | undefined;
let WORKSPACES: string[] = [];

const machinePanel = (page: Page) => page.getByRole('tabpanel', { name: 'Machine' });
const homePanel = (page: Page) => page.getByRole('tabpanel', { name: 'Home' });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const siteReads = (requests: string[]) => requests.filter((url) => new URL(url).pathname.endsWith('/api/site')).length;

test.beforeAll(async ({ browser }) => {
  MADE = makeWorkspaces('spec-2041-machine-tab', ['machine-alpha', 'machine-beta'], ORIGIN_WITH_CREDENTIAL);
  WORKSPACES = MADE.paths;
  const page = await browser.newPage();
  await openTower(page);
  await launchWorkspaces(page, WORKSPACES);
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await openTower(page);
  try {
    await stopWorkspaces(page, WORKSPACES);
  } finally {
    await page.close();
    removeWorkspaces(MADE);
  }
});

test.describe('Spec 2041 — the machine tabs', () => {
  test('Machine shows load, memory, the disks by volume, each workspace, the Codev version and the harnesses', async ({ page }) => {
    await openTower(page);
    const site = (await keyedJson<SiteStatus>(page, './api/site')).json;
    await tab(page, 'Machine').click();
    const panel = machinePanel(page);
    await expect(panel.getByRole('heading', { name: 'Load and memory' })).toBeVisible();

    // Load and memory.
    const facts = panel.locator('.machine-facts').first();
    if (site.load !== null) await expect(facts).toContainText(/Load \(1, 5, 15 min\)\s*\d+\.\d\d, \d+\.\d\d, \d+\.\d\d/);
    await expect(facts).toContainText(`CPUs${site.cpus}`);
    // The headline is memory available to new work, labelled with how it was measured; the raw
    // free figure stays as a detail.
    expect(site.memory.available).not.toBeNull();
    await expect(facts).toContainText(`Available to new work by ${site.memory.availableBasis}`);
    await expect(facts).toContainText('Free (as the OS reports it)');
    // Every figure is on screen beside its label: a long label wraps rather than push them out of view.
    for (const value of await facts.locator('dd').all()) await expect(value).toBeInViewport();
    await expect(facts).toContainText("Tower's agents (fleet RSS)");

    // The disks: one row per volume, each with what it holds.
    const volumes = panel.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Volume (a path on it)' }) });
    await expect(volumes.locator('tbody tr')).toHaveCount(site.volumes.length);
    for (const volume of site.volumes) {
      const row = volumes.locator('tbody tr').filter({ hasText: volume.path });
      if (volume.agentFarm) await expect(row).toContainText('the agent-farm directory');
    }
    const holdingWorkspaces = volumes.locator('tbody tr').filter({ hasText: 'machine-alpha' });
    await expect(holdingWorkspaces).toContainText('machine-beta');

    // Each workspace: running, its agents, its memory and its repository, never its credential.
    const alpha = panel.locator(`tr[data-workspace="${WORKSPACES[0]}"]`);
    const beta = panel.locator(`tr[data-workspace="${WORKSPACES[1]}"]`);
    await expect(alpha).toContainText('running');
    await expect(alpha).toContainText('architect main');
    await expect(alpha).toContainText(ORIGIN_SHOWN);
    await expect(beta).toContainText('running');
    await expect(beta).toContainText(/none \(.+\)/);
    await expect(page.locator('body')).not.toContainText('s3cret-token');

    // The Codev version and a line per harness.
    await expect(panel.locator('.machine-facts').last()).toContainText(`Codev${site.codevVersion}`);
    for (const harness of ['claude', 'codex', 'opencode']) {
      await expect(panel.locator(`tr[data-harness="${harness}"]`)).toBeVisible();
    }
    await screenshot(page, 'machine-tab');
  });

  test('a figure that cannot be read shows as unavailable, with its reason', async ({ page }) => {
    await page.route('**/api/site', async (route) => {
      const response = await route.fetch();
      const site = await response.json() as SiteStatus;
      site.load = null;
      site.loadReason = 'test: this machine keeps no load averages';
      site.memory = {
        ...site.memory, fleetRss: null, byWorkspace: null, reason: 'test: the process table could not be read',
        // As Tower sends a failed read: the basis without a level read.
        available: null, availableBasis: 'test: how it would be measured', availableReason: 'test: kern.memorystatus_level could not be read',
      };
      site.volumes[0] = { ...site.volumes[0], free: null, total: null, reason: 'test: statfs failed' };
      await route.fulfill({ response, json: site });
    });
    await openTower(page);
    await expect(page.locator('#machine-summary-text')).toContainText('Load unavailable (test: this machine keeps no load averages)');
    // Never the free figure in its place.
    await expect(page.locator('#machine-summary-text')).toContainText('Memory available not known (test: kern.memorystatus_level could not be read)');
    await tab(page, 'Machine').click();
    const panel = machinePanel(page);
    await expect(panel).toContainText('unavailable: test: this machine keeps no load averages');
    await expect(panel).toContainText('unavailable: test: the process table could not be read');
    await expect(panel).toContainText('unavailable: test: statfs failed');
    await expect(panel).toContainText('Available to new work by test: how it would be measured');
    await expect(panel).toContainText('not known: test: kern.memorystatus_level could not be read');
    // The workspaces' memory comes from the same unreadable figure.
    await expect(panel.locator(`tr[data-workspace="${WORKSPACES[0]}"]`)).toContainText('unavailable: test: the process table could not be read');
    await screenshot(page, 'machine-tab-unavailable');
    // The tab keeps polling; a read still in flight when the page closes is not a failure.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test("Home's line says when its figures are the last reading, because a later read failed", async ({ page }) => {
    await openTower(page);
    const summary = page.locator('#machine-summary-text');
    await expect(summary).toContainText('Lowest free disk');
    await expect(summary).not.toContainText('the latest read failed');
    await page.route('**/api/site', (route) => route.fulfill({ status: 503, json: { error: 'test: unavailable' } }));
    // Machine reads at once when shown; the read fails, and Home's line keeps the last reading, marked.
    await tab(page, 'Machine').click();
    await expect(machinePanel(page)).toContainText('Could not read the machine\'s status: HTTP 503. The last reading is below.');
    await tab(page, 'Home').click();
    await expect(summary).toContainText('Lowest free disk');
    await expect(summary).toContainText(/as read at .+; the latest read failed: HTTP 503/);
  });

  test("Home's one line about the machine — load, memory, the lowest free disk — links to Machine", async ({ page }) => {
    await openTower(page);
    const summary = page.locator('#machine-summary-text');
    await expect(summary).toHaveText(/^(Load \d+\.\d\d on \d+ CPUs|Load unavailable \(.+\)) · Memory \S+ \S+ available of \S+ \S+ · Lowest free disk \S+ \S+ \(.+\)$/);
    await page.getByRole('button', { name: 'Machine details' }).click();
    await expect(tab(page, 'Machine')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'Machine')).toBeFocused();
    await expect(machinePanel(page).getByRole('heading', { name: 'Disks' })).toBeVisible();
  });

  test('the active tab survives a reload; malformed, unknown or unreadable storage falls back to Home', async ({ page }) => {
    await openTower(page);
    await tab(page, 'Machine').click();
    await page.reload();
    await expect(tab(page, 'Machine')).toHaveAttribute('aria-selected', 'true');
    await expect(machinePanel(page)).toBeVisible();

    for (const stored of ['{"tab": "machine"', 'no-such-tab', '']) {
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [TAB_KEY, stored]);
      await page.reload();
      await expect(tab(page, 'Home'), `stored ${JSON.stringify(stored)}`).toHaveAttribute('aria-selected', 'true');
      await expect(homePanel(page)).toBeVisible();
    }

    // Storage that cannot be read: Home, and the tabs still work.
    await page.evaluate((key) => localStorage.setItem(key, 'machine'), TAB_KEY);
    await page.addInitScript((key) => {
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (name: string) {
        if (name === key) throw new Error('storage is not readable');
        return getItem.call(this, name);
      };
    }, TAB_KEY);
    await page.reload();
    await expect(tab(page, 'Home')).toHaveAttribute('aria-selected', 'true');
    await tab(page, 'Machine').click();
    await expect(machinePanel(page).getByRole('heading', { name: 'Disks' })).toBeVisible();
  });

  test('a further tab, registered as a later one would be, appears with no other change to the page', async ({ page }) => {
    await openTower(page);
    await page.evaluate(() => {
      (window as unknown as { registerSiteTab(tab: object): void }).registerSiteTab({
        id: 'test-extra',
        label: 'Extra',
        render: (panel: HTMLElement) => { panel.textContent = 'An extra machine-level tab.'; },
      });
    });
    const tabs = page.getByRole('tablist', { name: 'Tower' }).getByRole('tab');
    await expect(tabs).toHaveText(['Home', 'Machine', 'Extra']);
    await expect(tab(page, 'Home')).toHaveAttribute('aria-selected', 'true');

    await tab(page, 'Extra').click();
    await expect(page.getByRole('tabpanel', { name: 'Extra' })).toHaveText('An extra machine-level tab.');
    await expect(homePanel(page)).toBeHidden();
    // It is in the keyboard's ring like the others.
    await tab(page, 'Extra').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab(page, 'Home')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(tab(page, 'Extra')).toBeFocused();
    // Home and Machine are as they were.
    await tab(page, 'Machine').click();
    await expect(machinePanel(page).getByRole('heading', { name: 'Disks' })).toBeVisible();
    await tab(page, 'Extra').click();

    // Remembered, it no longer exists after a reload: Home.
    expect(await page.evaluate((key) => localStorage.getItem(key), TAB_KEY)).toBe('test-extra');
    await page.reload();
    await expect(tabs).toHaveText(['Home', 'Machine']);
    await expect(tab(page, 'Home')).toHaveAttribute('aria-selected', 'true');
  });

  test('Machine refreshes every 10 s while it is shown, and not while the browser tab is hidden', async ({ page }) => {
    await page.clock.install();
    const requests = recordRequests(page);
    await openTower(page);
    // Home's summary line reads the site once, from the page's first status poll.
    await expect.poll(() => siteReads(requests)).toBe(1);

    // Shown: read at once, then every 10 s.
    await tab(page, 'Machine').click();
    await expect.poll(() => siteReads(requests)).toBe(2);
    await expect(machinePanel(page).getByRole('heading', { name: 'Disks' })).toBeVisible();
    await page.clock.runFor(10_000);
    await expect.poll(() => siteReads(requests)).toBe(3);
    await page.clock.runFor(10_000);
    await expect.poll(() => siteReads(requests)).toBe(4);

    // The browser tab hidden: no reads, however long.
    await setDocumentHidden(page, true);
    await page.clock.runFor(60_000);
    await settle();
    expect(siteReads(requests)).toBe(4);

    // Visible again: read at once, then every 10 s again.
    await setDocumentHidden(page, false);
    await expect.poll(() => siteReads(requests)).toBe(5);
    await page.clock.runFor(10_000);
    await expect.poll(() => siteReads(requests)).toBe(6);

    // Home shown: Machine's refresh stops. Home's line reads no more often than every 10 s, on the
    // page's 5 s status poll, and not while the browser tab is hidden.
    await tab(page, 'Home').click();
    await page.clock.runFor(20_000);
    await settle();
    const homeReads = siteReads(requests) - 6;
    expect(homeReads).toBeGreaterThanOrEqual(1);
    expect(homeReads).toBeLessThanOrEqual(2);
    const before = siteReads(requests);
    await setDocumentHidden(page, true);
    await page.clock.runFor(60_000);
    await settle();
    expect(siteReads(requests)).toBe(before);
  });
});

/** Let requests the page started under the faked clock reach the network log. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
