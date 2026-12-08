/**
 * Spec 2104 (C1): the dashboard labels a copy in its workspace header, naming the original's
 * Tower and the export time, until the copy is cut over.
 *
 * Tower's state response is intercepted to carry a `copyOf` (or `copyOf: null`), so this tests
 * the page's rendering; the data path, from `workspace_imports` to `DashboardState.copyOf`, is
 * covered by the unit tests (tower-routes.test.ts). Checked at desktop width, where the label
 * sits beside the title, and at 360 px, where the layout has no header and the label is a banner
 * above the tabs: in both, it must not widen the page.
 *
 * Runs only through `playwright.machine-manager.config.ts`, against its throwaway Tower:
 *   TOWER_TEST_PORT=14103 npx playwright test --config playwright.machine-manager.config.ts spec-2104
 */

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { openTower, screenshot } from './machine-manager-page.js';

const COPY_OF = { towerId: 'tower-0001', towerSlug: 'studio-mac', hostname: 'studio.example.invalid', exportedAt: '2026-12-01T10:00:00.000Z' };
const NOTICE = 'copy of studio-mac · not cut over (exported 2026-12-01T10:00:00.000Z)';

let workspacePath = '';

test.beforeAll(() => {
  workspacePath = mkdtempSync(join(realpathSync(tmpdir()), 'codev-copy-label-'));  // tmp-residue: removed in afterAll
});

test.afterAll(() => {
  if (workspacePath) rmSync(workspacePath, { recursive: true, force: true });
});

function stateBody(copyOf: typeof COPY_OF | null): string {
  return JSON.stringify({
    architect: null,
    architects: [],
    builders: [],
    utils: [],
    annotations: [],
    version: '0.0.0-e2e',
    hostname: 'e2e',
    workspaceName: 'a-workspace-with-a-rather-long-name-for-a-phone',
    copyOf,
  });
}

/** Opens the workspace's dashboard with Tower's state answered as `copyOf` says. */
async function openDashboard(page: Page, copyOf: typeof COPY_OF | null): Promise<void> {
  await page.route('**/api/state', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: stateBody(copyOf) }));
  await page.route('**/api/overview', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ builders: [], pendingPRs: [], backlog: [], recentlyClosed: [], architects: [], heldCount: 0, mailboxEscalated: false }),
  }));
  // The key the page sends with its requests is stored when the Tower page opens.
  await openTower(page);
  await page.goto(`/workspace/${Buffer.from(workspacePath).toString('base64url')}/`);
  await page.locator('#root').waitFor({ state: 'attached', timeout: 15_000 });
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
}

test.describe('Spec 2104 C1: the copy label on the dashboard', () => {
  test('desktop: the label sits beside the title in the workspace header', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDashboard(page, COPY_OF);

    const label = page.locator('.app-header').getByTestId('copy-label');
    await expect(label).toBeVisible();
    await expect(label).toHaveText(NOTICE);
    await expect(label).toHaveAttribute('title', `This workspace is a ${NOTICE}. Run afx workspace cutover on this machine to make it the live one.`);
    // Beside the title, and before the header's controls.
    const title = await page.locator('.app-title').boundingBox();
    const box = await label.boundingBox();
    const controls = await page.locator('.header-controls').boundingBox();
    expect(title && box && controls).toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(title!.x + title!.width);
    expect(box!.x + box!.width).toBeLessThanOrEqual(controls!.x);
    await noHorizontalScroll(page);
    await screenshot(page, 'copy-label-desktop');
  });

  test('360 px: the label is a banner above the tabs, and the page does not scroll sideways', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await openDashboard(page, COPY_OF);

    const banner = page.locator('.mobile-wrapper > .copy-label--banner');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveText(NOTICE);
    const box = await banner.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    await noHorizontalScroll(page);
    await screenshot(page, 'copy-label-360');
  });

  test('a workspace that is not a copy shows no label, at either width', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openDashboard(page, null);
    await expect(page.locator('.app-header')).toBeVisible();
    await expect(page.getByTestId('copy-label')).toHaveCount(0);

    await page.setViewportSize({ width: 360, height: 740 });
    await expect(page.locator('.mobile-wrapper')).toBeVisible();
    await expect(page.getByTestId('copy-label')).toHaveCount(0);
  });
});
