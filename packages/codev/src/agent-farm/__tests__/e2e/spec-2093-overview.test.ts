/**
 * Spec 2093 (plan phase 1): the Tower page says "Workspaces" (R2), and its Overview's blocks are in
 * the owner's order (R0: Machine, Decisions, Harnesses, Workspaces), with the Workspaces block a
 * table whose rows land on their workspace's row of the Workspaces tab (R3). Runs only through
 * `playwright.site-manager.config.ts`: a fresh Tower on a throwaway port, running the stub Site
 * Manager and stub architects, with scratch workspaces made here.
 *
 * Plan phase 3 (R7, R8): the Harnesses block, on the config's usage Tower
 * (`site-manager-usage-tower.ts`), whose fixture home, stub harnesses, stub agy and stub usage
 * endpoint give it made-up quota for Claude, Codex and Gemini.
 *
 * Plan phase 4 (R3, R4): the table's Your time column, on the usage Tower, whose global.db holds
 * made-up input counts from before it started, and to whose scratch workspace the test sends a
 * message as the owner through the VS Code extension's sender.
 */

import { expect, test, type Page } from '@playwright/test';
import type { SiteUsageReport } from '@cluesmith/codev-types';
import {
  keyedJson,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  removeWorkspaces,
  runDirs,
  showSiteTab,
  siteTab,
  stopWorkspaces,
  workspaceRow,
  type SiteTabName,
  type Workspaces,
} from './site-manager-page.js';
import { RETIRED_WORKSPACE, usageTower } from './site-manager-usage-tower.js';

test.describe.configure({ mode: 'serial' });

const NAMES = ['spec2093-alpha', 'spec2093-beta'];
let MADE: Workspaces | undefined;

const TABS: SiteTabName[] = ['Overview', 'Decisions', 'Workspaces', 'Machine'];

const overview = (page: Page) => page.locator('#site-tab-panel-overview');
const workspacesBlock = (page: Page) => overview(page).getByRole('region', { name: /^Workspaces\b/ });
const workspaceTable = (page: Page) => workspacesBlock(page).getByRole('table', { name: 'Workspaces' });

test.beforeAll(async ({ browser }) => {
  MADE = makeWorkspaces('spec-2093-overview', NAMES);
  const page = await browser.newPage();
  try {
    await openTower(page);
    await launchWorkspaces(page, MADE.paths);
  } finally {
    await page.close();
  }
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  try {
    await openTower(page);
    if (MADE) await stopWorkspaces(page, MADE.paths);
  } finally {
    await page.close();
    removeWorkspaces(MADE);
  }
});

test('the four tabs are Overview, Decisions, Workspaces and Machine, and no tab shows "team"', async ({ page }) => {
  await openTower(page);
  await expect(page.locator('#site-tabs [role="tab"]')).toHaveText(['Overview', /^Decisions\b/, /^Workspaces\b/, 'Machine']);
  for (const tab of TABS) {
    await showSiteTab(page, tab);
    const panel = page.locator(`#site-tab-panel-${tab.toLowerCase()}`);
    await expect(panel).toBeVisible();
    // Wait for the tab's own content before reading what it shows.
    if (tab === 'Workspaces') await expect(workspaceRow(page, NAMES[0])).toBeVisible({ timeout: 15_000 });
    if (tab === 'Overview') await expect(workspaceTable(page)).toBeVisible({ timeout: 15_000 });
    // innerText is what a person sees: hidden panels and markup are left out.
    const shown = await page.locator('#tabs-column').innerText();
    expect(shown, `the ${tab} tab`).not.toMatch(/\bteams?\b/i);
  }
});

test("the Overview's blocks are Machine, Decisions, Harnesses, Workspaces, and the Workspaces heading counts only those running", async ({ page }) => {
  await openTower(page);
  await expect(siteTab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');
  const regions = overview(page).getByRole('region');
  await expect(regions).toHaveText([/^Machine/, /^Decisions/, /^Harnesses/, /^Workspaces · \d+ running/], { timeout: 15_000 });
  await expect(workspacesBlock(page).getByRole('heading')).not.toContainText(/stopped/i);
  await expect(workspaceTable(page).getByRole('columnheader')).toHaveText(['Workspace', 'Agents', 'Your time']);
});

test("each table row's link lands on its workspace's row of the Workspaces tab", async ({ page }) => {
  await openTower(page);
  for (const name of NAMES) {
    await showSiteTab(page, 'Overview');
    const row = workspaceTable(page).getByRole('row').filter({ has: page.getByRole('link', { name: new RegExp(`^${name}$`) }) });
    // Each scratch workspace runs one stub architect.
    await expect(row).toHaveText(new RegExp(`^${name}\\s*1 architect`), { timeout: 15_000 });
    await row.getByRole('link').click();
    await expect(siteTab(page, 'Workspaces')).toHaveAttribute('aria-selected', 'true');
    await expect(workspaceRow(page, name)).toBeFocused();
    await expect(workspaceRow(page, name)).toBeInViewport();
  }
});

test('the Harnesses block shows each harness\'s sign-in, plan, account and quota windows (usage Tower)', async ({ page }) => {
  const usage = usageTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
  await openTower(page, usage.url);
  // The first usage read starts the readers; the page reads again only once a minute, so wait here
  // until Tower has the three readings, then load the page afresh.
  await expect.poll(async () => {
    const { json } = await keyedJson<SiteUsageReport>(page, `${usage.url}/api/site/usage`);
    return ['claude', 'codex', 'gemini'].map((h) => json.usage?.quota.find((q) => q.harness === h)?.state ?? 'none');
  }, { timeout: 20_000 }).toEqual(['read', 'read', 'read']);
  await openTower(page, usage.url);

  const block = overview(page).getByRole('region', { name: 'Harnesses' });
  const rows = block.getByRole('list', { name: 'Harnesses' }).locator(':scope > li');
  await expect(rows).toHaveCount(3, { timeout: 15_000 });
  expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-harness')))).toEqual(['claude', 'codex', 'gemini']);

  const windows = (name: string) => block.getByRole('list', { name }).locator('.codev-site-quota__used');
  const claude = rows.nth(0);
  await expect(claude.locator('.codev-site-harness__head')).toContainText('signed in');
  await expect(claude.locator('.codev-site-harness__head')).toContainText('Max');
  await expect(claude.locator('.codev-site-harness__head')).toContainText('owner@example.com');
  await expect(windows('Claude quota')).toHaveText(['31%', '58%', '17%']);

  await expect(rows.nth(1).locator('.codev-site-harness__head')).toContainText('Pro');
  await expect(windows('Codex quota')).toHaveText(['42%', '12%']);

  await expect(windows('Gemini quota: Gemini Models')).toHaveText(['10%', '35%']);
  await expect(windows('Gemini quota: Claude and GPT models')).toHaveText(['0%', '12%']);

  await expect(block).toContainText('Claude and Gemini quota come from endpoints their makers do not document.');
  // Every bar is drawn, filled to its share.
  await expect(block.locator('.codev-site-quota__fill')).toHaveCount(9);
});

test("the table's Your time column: each workspace's minutes, one no longer known, \"Not in a workspace\", \"All\" and the note (usage Tower)", async ({ page }) => {
  const usage = usageTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
  const made = makeWorkspaces('spec-2093-time', ['spec2093-time']);
  const [workspacePath] = made.paths;
  await openTower(page, usage.url);
  try {
    await launchWorkspaces(page, made.paths);
    // The owner's message through a UI counts once, when Tower persists it, in its workspace.
    const sent = await keyedJson<{ ok?: boolean }>(page, './api/send', {
      to: 'architect', message: 'a made-up note from the owner', from: 'vscode-user', workspace: workspacePath,
    });
    expect(sent.status, JSON.stringify(sent.json)).toBe(200);
    await expect.poll(async () => {
      const { json } = await keyedJson<SiteUsageReport>(page, `${usage.url}/api/site/usage`);
      return json.usage?.rows.find((row) => row.path === workspacePath)?.minutes ?? 0;
    }, { timeout: 15_000 }).toBe(6);
    await openTower(page, usage.url);

    const table = workspaceTable(page);
    await expect(table.getByRole('columnheader')).toHaveText(['Workspace', 'Agents', 'Your time']);
    const rows = table.getByRole('row');
    const cells = async () => rows.evaluateAll((trs) => trs.slice(1).map((tr) => [...tr.querySelectorAll('th, td')].map((c) => c.textContent ?? '')));
    // The name and the time of each row; the running one's agents may say it is working on the message.
    await expect.poll(async () => (await cells()).map(([name, , time]) => [name, time]), { timeout: 15_000 }).toEqual([
      ['spec2093-time', '6 min'],
      [RETIRED_WORKSPACE.split('/').pop(), '24 min'],
      ['Not in a workspace', '6 min'],
      ['All', '36 min'],
    ]);
    expect((await cells()).map(([, agents]) => agents)).toEqual([expect.stringMatching(/^1 architect/), 'stopped', '', '']);
    // Only a workspace on the Workspaces tab is a link.
    await expect(table.getByRole('link')).toHaveText(['spec2093-time']);
    await expect(workspacesBlock(page).locator('.codev-site-overview__table-note')).toHaveText(
      /^Your time is an estimate, in 6-minute blocks, .* scattered touches lean high\. Recorded since .+\.$/,
    );
  } finally {
    await stopWorkspaces(page, made.paths);
    removeWorkspaces(made);
  }
});
