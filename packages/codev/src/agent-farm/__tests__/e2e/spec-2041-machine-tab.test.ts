/**
 * Spec 2041 (plan phase 10): the landing page's machine-level tabs (spec test 19a). Machine shows
 * `/api/machine`. Runs only through `playwright.machine-manager.config.ts`, against its main Tower with
 * two workspaces launched here, one of them a git repository whose origin carries a credential.
 *
 * Spec 2045 (plan phase 8), Issue #2060: the first tab is Overview, whose machine line (R1)
 * replaces Home's summary (Spec 2093: its load and memory are the Machine block's charts, so the line
 * keeps the disk, the version and the warnings); a tab remembered as `home` or `site` reads as Overview (R18); and
 * `/api/machine` is read while one of the Machine view's tabs (Overview, Decisions, Workspaces) or Machine is
 * shown and the page is visible: at once when shown, then every 10 s.
 */

import { test, expect, type Page } from '@playwright/test';
import type { MachineStatus } from '@cluesmith/codev-types';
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
} from './machine-manager-page.js';

test.describe.configure({ mode: 'serial' });

const ORIGIN_WITH_CREDENTIAL = 'https://builder:s3cret-token@example.com/org/machine-alpha.git';
const ORIGIN_SHOWN = 'https://example.com/org/machine-alpha.git';
const TAB_KEY = 'codev-tower-tab';

// Made in beforeAll, removed in afterAll.
let MADE: Workspaces | undefined;
let WORKSPACES: string[] = [];

const machinePanel = (page: Page) => page.getByRole('tabpanel', { name: 'Machine' });
const machineViewPanel = (page: Page) => page.getByRole('tabpanel', { name: 'Overview' });
/** The Overview's machine line (R1). */
const machineLine = (page: Page) => machineViewPanel(page).getByRole('list', { name: 'The machine' });
const machineFigure = (page: Page, text: string | RegExp) => machineLine(page).getByRole('listitem').filter({ hasText: text });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const machineReads = (requests: string[]) => requests.filter((url) => new URL(url).pathname.endsWith('/api/machine')).length;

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
    const machine = (await keyedJson<MachineStatus>(page, './api/machine')).json;
    await tab(page, 'Machine').click();
    const panel = machinePanel(page);
    await expect(panel.getByRole('heading', { name: 'Load and memory' })).toBeVisible();

    // Load and memory.
    const facts = panel.locator('.machine-facts').first();
    if (machine.load !== null) await expect(facts).toContainText(/Load \(1, 5, 15 min\)\s*\d+\.\d\d, \d+\.\d\d, \d+\.\d\d/);
    await expect(facts).toContainText(`CPUs${machine.cpus}`);
    // The headline is memory available to new work, labelled with how it was measured; the raw
    // free figure stays as a detail.
    expect(machine.memory.available).not.toBeNull();
    await expect(facts).toContainText(`Available to new work by ${machine.memory.availableBasis}`);
    await expect(facts).toContainText('Free (as the OS reports it)');
    // Every figure is on screen beside its label: a long label wraps rather than push them out of view.
    for (const value of await facts.locator('dd').all()) await expect(value).toBeInViewport();
    await expect(facts).toContainText("Tower's agents (fleet RSS)");

    // The disks: one row per volume, each with what it holds.
    const volumes = panel.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Volume (a path on it)' }) });
    await expect(volumes.locator('tbody tr')).toHaveCount(machine.volumes.length);
    for (const volume of machine.volumes) {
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

    // The Codev version and a line per harness, Gemini's among them (Spec 2093).
    await expect(panel.locator('.machine-facts').last()).toContainText(`Codev${machine.codevVersion} (${machine.codevCommit})`);
    for (const harness of ['claude', 'codex', 'opencode', 'gemini']) {
      await expect(panel.locator(`tr[data-harness="${harness}"]`)).toBeVisible();
    }
    await screenshot(page, 'machine-tab');
  });

  test('a figure that cannot be read shows as unavailable, with its reason', async ({ page }) => {
    await page.route('**/api/machine', async (route) => {
      const response = await route.fetch();
      const machine = await response.json() as MachineStatus;
      machine.load = null;
      machine.loadReason = 'test: this machine keeps no load averages';
      machine.memory = {
        ...machine.memory, fleetRss: null, byWorkspace: null, reason: 'test: the process table could not be read',
        // As Tower sends a failed read: the basis without a level read.
        available: null, availableBasis: 'test: how it would be measured', availableReason: 'test: kern.memorystatus_level could not be read',
      };
      machine.volumes[0] = { ...machine.volumes[0], free: null, total: null, reason: 'test: statfs failed' };
      await route.fulfill({ response, json: machine });
    });
    await openTower(page);
    // The Overview's machine line: "not known", with the reason as the figure's detail. Its load and
    // memory are charted from the usage read (Spec 2093), so this reading's are not on it at all.
    await expect(machineFigure(page, /^Disk not known$/)).toHaveAttribute('title', /test: statfs failed/);
    await expect(machineLine(page)).not.toContainText(/Load|Memory/);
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

  // Issue #2156: Tower reads nothing of a stopped workspace, so its report carries the figures null
  // with null reasons; the row shows its name, path and state, and no "no reason given".
  test('a stopped workspace shows its name, path and state, and nothing read of it (Issue #2156)', async ({ page }) => {
    const dormant = '/srv/machine-fixture/machine-dormant';
    await page.route('**/api/machine', async (route) => {
      const response = await route.fetch();
      const machine = await response.json() as MachineStatus;
      machine.workspaces.push({
        path: dormant, name: 'machine-dormant', running: false, agents: [],
        repository: null, repositoryReason: null, decisionsFile: null, openDecisions: null, decisionsReason: null,
      });
      await route.fulfill({ response, json: machine });
    });
    await openTower(page);
    await tab(page, 'Machine').click();
    const row = machinePanel(page).locator(`tr[data-workspace="${dormant}"]`);
    await expect(row.locator('td').first()).toHaveText(`machine-dormant${dormant}`);
    await expect(row.locator('td[data-label="State"]')).toHaveText('stopped');
    await expect(row.locator('td[data-label="Repository"]')).toHaveText('—');
    await expect(row).not.toContainText('no reason given');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test("the Overview's machine line says when its figures are the last reading, because a later read failed", async ({ page }) => {
    await openTower(page);
    await expect(machineFigure(page, /^Disk /)).toBeVisible();
    await expect(machineViewPanel(page)).not.toContainText('the latest read failed');
    await page.route('**/api/machine', (route) => route.fulfill({ status: 503, json: { error: 'test: unavailable' } }));
    // Machine reads at once when shown; the read fails, and says so.
    await tab(page, 'Machine').click();
    await expect(machinePanel(page)).toContainText('Could not read the machine\'s status: HTTP 503. The last reading is below.');
    // Overview reads at once when shown too; it fails, and the line keeps the last reading, marked.
    await tab(page, 'Overview').click();
    await expect(machineFigure(page, /^Disk /)).toBeVisible();
    await expect(machineViewPanel(page).getByText(/^As read at .+; the latest read failed: HTTP 503$/)).toBeVisible();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test("the Overview's one line about the machine — the lowest free disk, Codev — links to Machine", async ({ page }) => {
    await openTower(page);
    const machine = (await keyedJson<MachineStatus>(page, './api/machine')).json;
    const figures = machineLine(page).getByRole('listitem');
    // Spec 2093: load and memory are the Machine block's charts, above the line.
    await expect(figures.nth(0)).toHaveText(/^(Disk \S+ \S+ free( on .+)?|Disk not known)$/);
    // #2322: the commit the running build was made from, beside its version.
    await expect(figures.nth(1)).toHaveText(`Codev ${machine.codevVersion} (${machine.codevCommit})`);
    await machineViewPanel(page).getByRole('link', { name: 'Machine details' }).click();
    await expect(tab(page, 'Machine')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'Machine')).toBeFocused();
    await expect(machinePanel(page).getByRole('heading', { name: 'Disks' })).toBeVisible();
  });

  test('the active tab survives a reload; Home or Site remembered from before a rename is Overview; malformed, unknown or unreadable storage falls back to Overview', async ({ page }) => {
    await openTower(page);
    for (const [id, name] of [['machine', 'Machine'], ['workspaces', 'Workspaces'], ['decisions', 'Attention']] as const) {
      await page.getByRole('tab', { name: new RegExp(`^${name}\\b`) }).click();
      await page.reload();
      await expect(page.getByRole('tab', { name: new RegExp(`^${name}\\b`) }), id).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator(`#machine-tab-panel-${id}`)).toBeVisible();
    }

    // Spec 2045 R18, Issue #2060: the tab was Home, then Site; a browser that remembers either opens on Overview.
    for (const stored of ['home', 'site']) {
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [TAB_KEY, stored]);
      await page.reload();
      await expect(tab(page, 'Overview'), `stored ${stored}`).toHaveAttribute('aria-selected', 'true');
      await expect(machineViewPanel(page)).toBeVisible();
    }
    for (const name of ['Home', 'Site']) await expect(page.getByRole('tab', { name, exact: true, includeHidden: true })).toHaveCount(0);

    for (const stored of ['{"tab": "machine"', 'no-such-tab', '']) {
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [TAB_KEY, stored]);
      await page.reload();
      await expect(tab(page, 'Overview'), `stored ${JSON.stringify(stored)}`).toHaveAttribute('aria-selected', 'true');
      await expect(machineViewPanel(page)).toBeVisible();
    }

    // Storage that cannot be read: Overview, and the tabs still work.
    await page.evaluate((key) => localStorage.setItem(key, 'machine'), TAB_KEY);
    await page.addInitScript((key) => {
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (name: string) {
        if (name === key) throw new Error('storage is not readable');
        return getItem.call(this, name);
      };
    }, TAB_KEY);
    await page.reload();
    await expect(tab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');
    await tab(page, 'Machine').click();
    await expect(machinePanel(page).getByRole('heading', { name: 'Disks' })).toBeVisible();
  });

  test('a further tab, registered as a later one would be, appears with no other change to the page', async ({ page }) => {
    await openTower(page);
    await page.evaluate(() => {
      (window as unknown as { registerMachineTab(tab: object): void }).registerMachineTab({
        id: 'test-extra',
        label: 'Extra',
        render: (panel: HTMLElement) => { panel.textContent = 'An extra machine-level tab.'; },
      });
    });
    const tabs = page.getByRole('tablist', { name: 'Tower' }).getByRole('tab');
    // Decisions and Workspaces may carry a count after their names.
    await expect(tabs).toHaveText(['Overview', /^Attention\b/, /^Workspaces\b/, 'Machine', 'Extra']);
    await expect(tab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');

    await tab(page, 'Extra').click();
    await expect(page.getByRole('tabpanel', { name: 'Extra' })).toHaveText('An extra machine-level tab.');
    await expect(machineViewPanel(page)).toBeHidden();
    // It is in the keyboard's ring like the others.
    await tab(page, 'Extra').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab(page, 'Overview')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(tab(page, 'Extra')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(tab(page, 'Machine')).toBeFocused();
    // The other tabs are as they were.
    await tab(page, 'Machine').click();
    await expect(machinePanel(page).getByRole('heading', { name: 'Disks' })).toBeVisible();
    await tab(page, 'Extra').click();

    // Remembered, it no longer exists after a reload: Overview.
    expect(await page.evaluate((key) => localStorage.getItem(key), TAB_KEY)).toBe('test-extra');
    await page.reload();
    await expect(tabs).toHaveText(['Overview', /^Attention\b/, /^Workspaces\b/, 'Machine']);
    await expect(tab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');
  });

  test("the Machine view's tabs and Machine read the machine at once when shown, then every 10 s; not while the browser tab or the tabs are hidden", async ({ page }) => {
    await page.clock.install();
    const requests = recordRequests(page);
    // The two panes (Issue #2376): at phone width their switch can hide the tabs.
    await openTower(page, '/?pane=both');

    // Overview, shown first: read at once, then every 10 s.
    await expect.poll(() => machineReads(requests)).toBe(1);
    await expect(machineFigure(page, /^Disk /)).toBeVisible();
    await page.clock.runFor(10_000);
    await expect.poll(() => machineReads(requests)).toBe(2);

    // Machine shown: read at once, then every 10 s.
    await tab(page, 'Machine').click();
    await expect.poll(() => machineReads(requests)).toBe(3);
    await expect(machinePanel(page).getByRole('heading', { name: 'Disks' })).toBeVisible();
    await page.clock.runFor(10_000);
    await expect.poll(() => machineReads(requests)).toBe(4);
    await page.clock.runFor(10_000);
    await expect.poll(() => machineReads(requests)).toBe(5);

    // The browser tab hidden: no reads, however long.
    await setDocumentHidden(page, true);
    await page.clock.runFor(60_000);
    await settle();
    expect(machineReads(requests)).toBe(5);

    // Visible again: read at once, then every 10 s again.
    await setDocumentHidden(page, false);
    await expect.poll(() => machineReads(requests)).toBe(6);
    await page.clock.runFor(10_000);
    await expect.poll(() => machineReads(requests)).toBe(7);

    // Workspaces shown (a tab of the Machine view, as Overview is): read at once, then on the same 10 s.
    await page.getByRole('tab', { name: /^Workspaces\b/ }).click();
    await expect.poll(() => machineReads(requests)).toBe(8);
    await page.clock.runFor(10_000);
    await expect.poll(() => machineReads(requests)).toBe(9);

    // Moving among the Machine view's tabs (one tab before Issue #2060) reads nothing; the poll goes on
    // on its 10 s.
    await page.getByRole('tab', { name: /^Attention\b/ }).click();
    await tab(page, 'Overview').click();
    await page.getByRole('tab', { name: /^Workspaces\b/ }).click();
    await settle();
    expect(machineReads(requests)).toBe(9);
    await page.clock.runFor(10_000);
    await expect.poll(() => machineReads(requests)).toBe(10);

    // The window made narrow, the tabs still in view: they are looked at again, and read once.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => machineReads(requests)).toBe(11);
    // The narrow window showing the Machine Manager hides the tabs: no reads; the tabs back, a read at once.
    await page.getByRole('group', { name: 'Pane shown' }).getByRole('button', { name: 'Machine Manager' }).click();
    await page.clock.runFor(60_000);
    await settle();
    expect(machineReads(requests)).toBe(11);
    await page.getByRole('group', { name: 'Pane shown' }).getByRole('button', { name: 'Tabs' }).click();
    await expect.poll(() => machineReads(requests)).toBe(12);

    // Hidden on Workspaces, as on Machine: no reads.
    await setDocumentHidden(page, true);
    await page.clock.runFor(60_000);
    await settle();
    expect(machineReads(requests)).toBe(12);
  });
});

/** Let requests the page started under the faked clock reach the network log. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
