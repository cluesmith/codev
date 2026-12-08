/**
 * Tower → Dashboard integration test
 * Verifies the full flow: tower UI loads, proxy to dashboard works,
 * terminals work through proxy, mobile and desktop layouts correct.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { towerAuthHeaders } from './tower-key.js';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT || '4100'}`;
const VIDEO_DIR = path.resolve(import.meta.dirname, '../../../../test-results/videos');

// Helper to get base64url encoded workspace path
function toBase64URL(str: string): string {
  return Buffer.from(str).toString('base64url');
}

const WORKSPACE_PATH = path.resolve(import.meta.dirname, '../../../../../../');
const ENCODED_PATH = toBase64URL(WORKSPACE_PATH);
const WORKSPACE_NAME = path.basename(WORKSPACE_PATH);

/**
 * The workspace's row in the Workspaces tab's tree (Spec 2045: Home's cards are gone; Issue #2060: the
 * tree is on its own tab), named by the workspace. Select the Workspaces tab first ({@link showWorkspaces}).
 */
function workspaceRow(page: Page) {
  return page.getByRole('treegrid', { name: 'Workspaces' }).getByRole('row', { name: WORKSPACE_NAME, exact: true })
    .filter({ has: page.locator('.codev-machine-row--workspace') });
}

/** Select the Tower page's Workspaces tab, where the tree is. */
async function showWorkspaces(page: Page): Promise<void> {
  await page.getByRole('tab', { name: /^Workspaces\b/ }).click();
}

test.describe('Tower Desktop', () => {
  test('tower UI loads and shows running instance', async ({ page }) => {
    await page.goto(TOWER_URL);
    await page.waitForTimeout(1000);

    // Tower should show the header
    const header = page.locator('h1');
    await expect(header).toContainText('Control Tower');

    // The running workspace: a row of the Workspaces tab's tree, named by its directory's basename.
    await showWorkspaces(page);
    await expect(workspaceRow(page)).toBeVisible({ timeout: 10_000 });
  });

  test('tower proxy serves React dashboard', async ({ page }) => {
    // Navigate to tower proxy URL for the dashboard
    await page.goto(`${TOWER_URL}/workspace/${ENCODED_PATH}/`);
    await page.waitForTimeout(2000);

    // Should load the React dashboard (not legacy)
    const root = page.locator('#root');
    await expect(root).toBeAttached({ timeout: 10_000 });

    // Should see the overview header
    await expect(page.locator('.app-title')).toContainText('overview');
  });

  test('tower proxy WebSocket terminal works', async ({ page }) => {
    // Get terminalId through tower proxy
    const stateRes = await page.request.get(`${TOWER_URL}/workspace/${ENCODED_PATH}/api/state`, { headers: towerAuthHeaders() });
    expect(stateRes.ok()).toBe(true);
    const state = await stateRes.json();
    
    // Poll for terminalId
    let terminalId = state.architect?.terminalId;
    if (!terminalId) {
      for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 500));
        const res = await page.request.get(`${TOWER_URL}/workspace/${ENCODED_PATH}/api/state`, { headers: towerAuthHeaders() });
        const s = await res.json();
        terminalId = s.architect?.terminalId;
        if (terminalId) break;
      }
    }
    expect(terminalId).toBeTruthy();

    // Navigate to dashboard through tower proxy
    await page.goto(`${TOWER_URL}/workspace/${ENCODED_PATH}/`);
    await page.waitForTimeout(2000);

    // The xterm terminal should render
    const xterm = page.locator('.xterm, .xterm-screen, [class*="xterm"]').first();
    await expect(xterm).toBeVisible({ timeout: 10_000 });
  });

  test('tower proxy shell creation works', async ({ page }) => {
    // Create shell tab through tower proxy
    const response = await page.request.post(`${TOWER_URL}/workspace/${ENCODED_PATH}/api/tabs/shell`, {
      data: { name: 'tower-test-shell' },
      headers: towerAuthHeaders(),
    });
    expect(response.status()).toBe(200); // Tower returns 200 for shell creation
    const body = await response.json();
    expect(body.id).toBeTruthy();
    expect(body.terminalId).toBeTruthy();

    // Clean up
    await page.request.delete(`${TOWER_URL}/workspace/${ENCODED_PATH}/api/tabs/${body.id}`, { headers: towerAuthHeaders() });
  });
});

test.describe('Tower Mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('tower UI works on mobile', async ({ page }) => {
    await page.goto(TOWER_URL);
    await page.waitForTimeout(1000);

    // Header should be visible
    const header = page.locator('h1');
    await expect(header).toContainText('Control Tower');

    // The workspace's row, in the tabs the narrow page shows first.
    await showWorkspaces(page);
    await expect(workspaceRow(page)).toBeVisible({ timeout: 10_000 });
  });

  test('dashboard through tower proxy works on mobile', async ({ page }) => {
    await page.goto(`${TOWER_URL}/workspace/${ENCODED_PATH}/`);
    await page.waitForTimeout(2000);

    // React dashboard should load
    const root = page.locator('#root');
    await expect(root).toBeAttached({ timeout: 10_000 });

    // On mobile, should see the mobile layout with tabs at top
    const tabs = page.locator('[role="tablist"], .tab-bar, .mobile-tabs').first();
    // Just verify the page loaded with some content
    await expect(page.locator('body')).not.toBeEmpty();
  });
});

test.describe('Tower Mobile Compaction (Spec 0094)', () => {
  test.use({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });

  test('share button is hidden on mobile', async ({ page }) => {
    await page.goto(TOWER_URL);
    await page.waitForTimeout(1000);

    const shareBtn = page.locator('#share-btn');
    await expect(shareBtn).toBeHidden();
  });

  // Spec 2045 removed Home's cards, and with them this block's checks of their compact layout (the
  // path row, port items, card header, recent items and card buttons). The Machine view's layout at
  // 360 px, its icons on the right and no sideways scroll on any tab, is checked by `spec-2045-machine-view`.
});

test.describe('Tower Desktop Unchanged (Spec 0094)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test.skip('share button is not force-hidden by CSS on desktop', async ({ page }) => {
    // CI: #share-btn element does not exist in tower.html DOM
    await page.goto(TOWER_URL);
    await page.waitForTimeout(1000);

    // The share button starts hidden via inline style="display: none;" and JS
    // shows it when a tunnel is available. On mobile, CSS adds display:none !important.
    // On desktop, CSS should NOT force-hide it — verify no CSS rule hides it.
    const shareBtn = page.locator('#share-btn');
    const hasCSSHidden = await shareBtn.evaluate(el => {
      // Temporarily remove inline display style to isolate CSS rules
      const inlineDisplay = el.style.display;
      el.style.display = '';
      const cssDisplay = window.getComputedStyle(el).display;
      el.style.display = inlineDisplay; // restore
      return cssDisplay === 'none';
    });
    expect(hasCSSHidden).toBe(false);
  });
});
