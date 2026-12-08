/**
 * E2E for Issue #1914: the dashboard's Open IDE link, locally and over Codev
 * Cloud, driven in a real browser against a real Tower's dashboard shell.
 *
 * Spec 2045: the link is now the IDE icon on a workspace's row of the tree (on the Workspaces tab
 * since Issue #2060).
 * `/api/machine/agents` is intercepted to present one running workspace and whether
 * the IDE is available (`ide: { available, reason }`), and `/api/status` to carry
 * how the page opens it (`ide.viaTunnel`); the cookie mint and the `/ide/`
 * navigation are intercepted at the context level, so the popup tab is covered
 * too and no IDE server is needed.
 *
 * Run (throwaway Tower, shares nothing with a live one):
 *   TOWER_TEST_PORT=14114 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test pir-1914-ide-link-cloud
 */

import { test, expect, type BrowserContext, type Page } from '@playwright/test';

// NO DEFAULT PORT, deliberately (same rule as issue-1482-held-popover-detail.test.ts):
// the repo's playwright.config defaults to 4100, the live Tower. Every route here is
// mocked, but a test meant for a throwaway server must fail loudly rather than drive
// the live one.
const TOWER_PORT = process.env.TOWER_TEST_PORT;
if (!TOWER_PORT) {
  throw new Error(
    'TOWER_TEST_PORT must be set for this test — refusing to default to 4100 (the live Tower). ' +
      'Run it against a throwaway server, e.g. TOWER_TEST_PORT=14114.',
  );
}
const TOWER_URL = `http://localhost:${TOWER_PORT}`;
const WORKSPACE = '/home/dev/proj';
const IDE_PATH = `/ide/?folder=${encodeURIComponent(WORKSPACE)}`;
const IDE_ICON = 'Open proj in the Codev IDE';
const NOT_AVAILABLE = 'test: the Codev IDE is not installed';

interface Intercepts {
  mints: number;
  ideRequests: string[];
}

async function setup(page: Page, context: BrowserContext, ide: { available: boolean; viaTunnel: boolean }): Promise<Intercepts> {
  const seen: Intercepts = { mints: 0, ideRequests: [] };
  await context.route('**/api/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        instances: [{ workspacePath: WORKSPACE, workspaceName: 'proj', running: true, proxyUrl: '/workspace/x/', terminals: [] }],
        ide,
      }),
    }),
  );
  await context.route('**/api/machine/agents', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: new Date().toISOString(),
        ide: { available: ide.available, reason: ide.available ? null : NOT_AVAILABLE },
        workspaces: [{ path: WORKSPACE, name: 'proj', running: true, lastUsed: null, error: null, architects: [], builders: [] }],
      }),
    }),
  );
  // Matched by exact pathname: a `**/ide/**` glob would also catch /api/ide/session.
  await context.route((url) => url.pathname === '/api/ide/session', (route) => {
    seen.mints += 1;
    return route.fulfill({ status: 204 });
  });
  await context.route((url) => url.pathname.startsWith('/ide/'), (route) => {
    const url = new URL(route.request().url());
    seen.ideRequests.push(url.pathname + url.search);
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>workbench</body></html>' });
  });
  await page.goto(TOWER_URL);
  await page.getByRole('tab', { name: /^Workspaces\b/ }).click();
  return seen;
}

test.describe('Issue #1914: Open IDE link', () => {
  test('locally: the icon is enabled, the click mints the forward cookie, then opens /ide/?folder=', async ({ page, context }) => {
    const seen = await setup(page, context, { available: true, viaTunnel: false });
    const link = page.getByRole('button', { name: IDE_ICON, exact: true });
    await expect(link).toBeEnabled({ timeout: 10_000 });

    const [popup] = await Promise.all([context.waitForEvent('page'), link.click()]);
    await popup.waitForURL(`**${IDE_PATH}`);
    expect(seen.mints).toBe(1);
    expect(seen.ideRequests).toContain(IDE_PATH);
  });

  test('over the tunnel: the icon is enabled and opens /ide/?folder= with no mint request', async ({ page, context }) => {
    const seen = await setup(page, context, { available: true, viaTunnel: true });
    const link = page.getByRole('button', { name: IDE_ICON, exact: true });
    await expect(link).toBeEnabled({ timeout: 10_000 });

    const [popup] = await Promise.all([context.waitForEvent('page'), link.click()]);
    await popup.waitForURL(`**${IDE_PATH}`);
    expect(seen.mints).toBe(0);
    expect(seen.ideRequests).toContain(IDE_PATH);
  });

  test('no IDE available: the icon is disabled and says why, and nothing opens', async ({ page, context }) => {
    const seen = await setup(page, context, { available: false, viaTunnel: true });
    await expect(page.getByRole('link', { name: "Open proj's dashboard", exact: true })).toBeVisible({ timeout: 10_000 });
    const icon = page.getByRole('button', { name: `${IDE_ICON} (not available: ${NOT_AVAILABLE})`, exact: true });
    await expect(icon).toBeDisabled();
    await expect(page.getByRole('button', { name: IDE_ICON, exact: true })).toHaveCount(0);
    expect(seen.mints).toBe(0);
    expect(seen.ideRequests).toEqual([]);
  });
});
