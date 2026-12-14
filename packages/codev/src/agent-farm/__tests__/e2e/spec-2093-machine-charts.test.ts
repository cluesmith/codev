/**
 * Spec 2093 (plan phase 2): the Overview's Machine block draws its load and memory charts from the
 * usage read (`GET /api/machine/usage`, R6, R10). Runs only through
 * `playwright.machine-manager.config.ts`: a fresh Tower on a throwaway port, sampling its machine
 * from its start.
 *
 * - The charts come from the scratch Tower's own samples, through the read the page makes.
 * - Test scenario 16: a first read failing says so in place of the charts; a later failure keeps
 *   the last charts with their time and says why; a Tower without the read (404) says the charts are
 *   not available on its version, while Decisions and Workspaces work.
 * - Made-up samples (a spike above the CPU count, a restart inside the window) draw a warning
 *   segment and "since"; the screenshot shows only made-up figures.
 * - Test scenario 17: the page served under Codev Cloud's prefix, through the stand-in stamping the
 *   tunnel client's marker, reads the usage read under the prefix and draws the same blocks.
 */

import { expect, test, type Page } from '@playwright/test';
import type { MachineUsageReport } from '@cluesmith/codev-types';
import { madeUpLoad, madeUpMachine } from './made-up-machine.js';
import { startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';
import { openTower, recordRequests, screenshot, showMachineViewTab } from './machine-manager-page.js';

test.describe.configure({ mode: 'serial' });

const overview = (page: Page) => page.locator('#machine-tab-panel-overview');
const machineBlock = (page: Page) => overview(page).getByRole('region', { name: 'Machine', exact: true });
const charts = (page: Page) => machineBlock(page).getByRole('figure');
const pictures = (page: Page) => machineBlock(page).getByRole('img');
const blockHeadings = (page: Page) => overview(page).getByRole('heading', { level: 2 });
const usageReads = (urls: string[]) => urls.filter((url) => new URL(url).pathname.endsWith('/api/machine/usage'));

/** The load chart's text: the load now (or Windows' reason, where the OS keeps none). */
const LOAD_TEXT = process.platform === 'win32' ? /^Load not shown: Windows keeps no load averages$/ : /^Load now \d+\.\d of \d+ CPUs/;

test('the Machine block draws the load and memory charts from the scratch Tower\'s samples', async ({ page }) => {
  const requests = recordRequests(page);
  await openTower(page);
  await expect(charts(page)).toHaveCount(2, { timeout: 15_000 });
  await expect(charts(page).nth(0)).toContainText('Load · 24 h');
  await expect(charts(page).nth(1)).toContainText('Memory in use · 24 h');
  // Tower has sampled since it started, so the history starts inside the window.
  await expect(charts(page).nth(0)).toContainText(/· since \S+/);
  const memory = pictures(page).last();
  await expect(memory).toHaveAttribute('aria-label', /^Memory in use now \S+ \S+ of \S+ \S+; peak /);
  await expect(memory.locator('.codev-machine-chart__line')).not.toHaveCount(0);
  if (process.platform === 'win32') {
    await expect(charts(page).nth(0)).toContainText('Windows keeps no load averages');
  } else {
    await expect(pictures(page).first()).toHaveAttribute('aria-label', LOAD_TEXT);
    await expect(pictures(page).first().locator('.codev-machine-chart__reference')).toHaveCount(1);
  }
  // The charts come before the machine line, which keeps the disk and version only.
  await expect(machineBlock(page).getByRole('list', { name: 'The machine' })).not.toContainText(/Load|Memory/);
  expect(usageReads(requests).length).toBeGreaterThanOrEqual(1);

  // The read is the Overview's alone: another tab makes none.
  await showMachineViewTab(page, 'Workspaces');
  const before = usageReads(requests).length;
  await showMachineViewTab(page, 'Attention');
  await showMachineViewTab(page, 'Machine');
  await page.waitForTimeout(1500);
  expect(usageReads(requests).length).toBe(before);
  // And back on the Overview, it reads at once.
  await showMachineViewTab(page, 'Overview');
  await expect.poll(() => usageReads(requests).length).toBeGreaterThan(before);
});

test.describe('test scenario 16: a usage read that fails', () => {
  test('a first read failing says so in place of the charts', async ({ page }) => {
    await page.route('**/api/machine/usage', (route) => route.fulfill({ status: 500, json: { error: 'test: failed' } }));
    await openTower(page);
    await expect(machineBlock(page).getByRole('alert')).toHaveText("Could not read the machine's load: Tower answered 500", { timeout: 15_000 });
    await expect(charts(page)).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('a later failure keeps the last charts with their time, and says why', async ({ page }) => {
    let fail = false;
    await page.route('**/api/machine/usage', (route) => (fail
      ? route.fulfill({ status: 503, json: { error: 'test: unavailable' } })
      : route.continue()));
    await openTower(page);
    await expect(charts(page)).toHaveCount(2, { timeout: 15_000 });
    fail = true;
    // Shown again, the Overview reads at once.
    await showMachineViewTab(page, 'Machine');
    await showMachineViewTab(page, 'Overview');
    await expect(machineBlock(page).getByText(/^As read at .+; the latest read failed: Tower answered 503$/)).toBeVisible({ timeout: 15_000 });
    await expect(charts(page)).toHaveCount(2);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test("a Tower without the read says the charts are not available on its version; Attention and Workspaces work", async ({ page }) => {
    await page.route('**/api/machine/usage', (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }));
    await openTower(page);
    await expect(machineBlock(page)).toContainText("The load charts are not available on this Tower's version.", { timeout: 15_000 });
    await expect(charts(page)).toHaveCount(0);
    await expect(blockHeadings(page)).toHaveText(['Machine', /^Attention( · \d+ waiting)?$/, 'Harnesses', /^Workspaces( · \d+ running)?$/], { timeout: 15_000 });
    await expect(overview(page).getByRole('alert')).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});

/** A usage answer of made-up samples: 6 h with a spike above the CPU count, from a restart 6 h ago. */
function madeUpUsage(now: number): MachineUsageReport {
  return { generatedAt: new Date(now).toISOString(), load: madeUpLoad(now), usage: null, usageReason: 'not read by this build' };
}

test('made-up samples: a spike above the CPU count in the warning colour, and "since" after a restart', async ({ page }) => {
  await page.route('**/api/machine/usage', (route) => route.fulfill({ json: madeUpUsage(Date.now()) }));
  await page.route('**/api/machine', madeUpMachine);
  await openTower(page);
  await expect(charts(page)).toHaveCount(2, { timeout: 15_000 });
  const load = pictures(page).first();
  await expect(load).toHaveAttribute('aria-label', /^Load now 6\.2 of 18 CPUs; peak 26\.0 at \S+/);
  await expect(load.locator('[data-tone="warning"]')).toHaveCount(1);
  await expect(load.locator('[data-tone="normal"]')).toHaveCount(2);
  await expect(pictures(page).last()).toHaveAttribute('aria-label', /^Memory in use now 41 GB of 64 GB; peak \S+ GB at /);
  for (const chart of await charts(page).all()) await expect(chart).toContainText(/· since \S+/);
  await screenshot(page, 'spec-2093-machine-charts');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.describe('the time axis as the browser draws it', () => {
  test.use({ timezoneId: 'UTC', locale: 'en-US' });

  test('a 12-hour clock\'s tick labels never meet "now": at 01:12 the midnight tick is left out', async ({ page }) => {
    // The read's time pins the axis's end; the viewer's clock (UTC here) places the ticks. Before the
    // fix, "12:00 AM", 1 h 12 min before the end, was drawn over "now".
    await page.route('**/api/machine/usage', (route) => route.fulfill({ json: madeUpUsage(Date.UTC(2026, 11, 6, 1, 12)) }));
    await page.route('**/api/machine', madeUpMachine);
    await openTower(page);
    await expect(charts(page)).toHaveCount(2, { timeout: 15_000 });
    for (const picture of await pictures(page).all()) {
      const ticks = picture.locator('.codev-machine-chart__tick');
      await expect(ticks).toHaveText(['06:00 AM', '12:00 PM', '06:00 PM', 'now']);
      const spans = await ticks.evaluateAll((els) => els.map((el) => {
        const box = (el as SVGGraphicsElement).getBBox();
        return [box.x, box.x + box.width];
      }));
      for (let i = 1; i < spans.length; i++) expect(spans[i][0], `tick ${i} starts after tick ${i - 1} ends`).toBeGreaterThan(spans[i - 1][1]);
    }
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('a 12-hour clock\'s first tick never meets the second: at 11:58 the "12:00 PM" two minutes in is left out (#2097)', async ({ page }) => {
    // Before the fix, "12:00 PM", drawn rightward from a tick 2 minutes into the axis, ran into "06:00 PM".
    await page.route('**/api/machine/usage', (route) => route.fulfill({ json: madeUpUsage(Date.UTC(2026, 11, 6, 11, 58)) }));
    await page.route('**/api/machine', madeUpMachine);
    await openTower(page);
    await expect(charts(page)).toHaveCount(2, { timeout: 15_000 });
    for (const picture of await pictures(page).all()) {
      const ticks = picture.locator('.codev-machine-chart__tick');
      await expect(ticks).toHaveText(['06:00 PM', '12:00 AM', '06:00 AM', 'now']);
      const spans = await ticks.evaluateAll((els) => els.map((el) => {
        const box = (el as SVGGraphicsElement).getBBox();
        return [box.x, box.x + box.width];
      }));
      for (let i = 1; i < spans.length; i++) expect(spans[i][0], `tick ${i} starts after tick ${i - 1} ends`).toBeGreaterThan(spans[i - 1][1]);
    }
    await screenshot(page, 'bugfix-2097-first-tick');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});

test.describe('test scenario 17: under Codev Cloud\'s prefix, through the tunnel', () => {
  let standIn: PrefixStandIn;

  test.beforeAll(async () => {
    standIn = await startPrefixStandIn({ towerPort: Number(process.env.TOWER_TEST_PORT), tower: 'spec-2093-tower', tunnelMarker: true });
  });

  test.afterAll(async () => {
    await standIn?.close();
  });

  test('reads the usage read under the prefix and draws the same blocks as locally', async ({ page }) => {
    await openTower(page);
    await expect(charts(page)).toHaveCount(2, { timeout: 15_000 });
    const local = await blockHeadings(page).allInnerTexts();
    const localCharts = await charts(page).locator('figcaption').allInnerTexts();

    await openTower(page, standIn.base);
    await expect(charts(page)).toHaveCount(2, { timeout: 15_000 });
    expect(await charts(page).locator('figcaption').allInnerTexts()).toEqual(localCharts);
    await expect(blockHeadings(page)).toHaveText(local);
    await expect(pictures(page).last()).toHaveAttribute('aria-label', /^Memory in use now /);

    const prefix = new URL(standIn.base).pathname;
    const usage = standIn.requests.filter((request) => request.path === `${prefix}api/machine/usage`);
    expect(usage.length).toBeGreaterThanOrEqual(1);
    expect(usage.every((request) => request.status === 200)).toBe(true);
    expect(standIn.refused).toEqual([]);
  });
});
