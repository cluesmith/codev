/**
 * Spec 2093 (plan phase 1): the Tower page says "Workspaces" (R2), and its Overview's blocks are in
 * the owner's order (R0: Machine, Decisions, Workspaces), with the Workspaces block a table whose
 * rows land on their workspace's row of the Workspaces tab (R3). Runs only through
 * `playwright.site-manager.config.ts`: a fresh Tower on a throwaway port, running the stub Site
 * Manager and stub architects, with scratch workspaces made here.
 */

import { expect, test, type Page } from '@playwright/test';
import {
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  removeWorkspaces,
  showSiteTab,
  siteTab,
  stopWorkspaces,
  workspaceRow,
  type SiteTabName,
  type Workspaces,
} from './site-manager-page.js';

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

test("the Overview's blocks are Machine, Decisions, Workspaces, and the Workspaces heading counts only those running", async ({ page }) => {
  await openTower(page);
  await expect(siteTab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');
  const regions = overview(page).getByRole('region');
  await expect(regions).toHaveText([/^Machine/, /^Decisions/, /^Workspaces · \d+ running/], { timeout: 15_000 });
  await expect(workspacesBlock(page).getByRole('heading')).not.toContainText(/stopped/i);
  await expect(workspaceTable(page).getByRole('columnheader')).toHaveText(['Workspace', 'Agents']);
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
