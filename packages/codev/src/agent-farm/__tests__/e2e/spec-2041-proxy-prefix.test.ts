/**
 * Spec 2041 (plan phase 11), test 26: Tower's landing page served under Codev Cloud's `/t/<tower>/`
 * prefix, through a local stand-in for the cloud's browser proxy (`prefix-stand-in.ts`: the prefix,
 * the cloud's CSP, and its refusal of `/__tower/`). Runs only through
 * `playwright.machine-manager.config.ts`: a fresh Tower on a throwaway port, running the stub Machine
 * Manager, with one workspace launched here.
 *
 * It proves that every request the page makes, from `/` and from `/index.html` under the prefix,
 * stays under the prefix and succeeds: the pane's script and styles (from their root-level static
 * route), its terminal socket, the event stream, the polls, the Machine view's reads and the Machine
 * tab's reading. That none
 * goes under `/__tower/`, and nothing breaks the cloud's CSP. That the page's links resolve under
 * the prefix and open through it. That the pane's bundle and the page, as the proxy serves them,
 * hold no `eval`, no `Function` constructor and no `data:` font. And that the page knows when
 * Codev Cloud serves it (a `codevos.ai` host), and then asks nothing of the tunnel.
 *
 * Spec 2045: the workspace is a row of the Workspaces tab's tree (Issue #2060), its links are the row's icons, and the
 * pane's one control is Start (R16), so the pane's test stops the Machine Manager through the route.
 *
 * Issue #2376: the page alone is the tabs; the pane is on the Machine Manager's page (`?pane=manager`), which
 * its row in Workspaces opens under the prefix, and beside the tabs with `?pane=both`, which test 26 opens.
 */

import { chromium, expect, test, type Page } from '@playwright/test';
import { CLIENT_CLOSED_REQUEST, DATA_FONT_PATTERNS, startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';
import {
  LIVE,
  expandRow,
  screenshot,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  recordRequests,
  recordSockets,
  removeWorkspaces,
  machineManagerAction,
  machineManagerTerminalId,
  showMachineViewTab,
  machineTree,
  stopWorkspaces,
  workspaceRow,
  type Workspaces,
} from './machine-manager-page.js';

test.describe.configure({ mode: 'serial' });

const TOWER = 'stand-in-tower';
/** A Codev Cloud host name, which the stand-in's browser resolves to loopback. */
const CLOUD_HOST = 'stand-in.codevos.ai';

// Made in beforeAll, removed in afterAll.
let MADE: Workspaces | undefined;
let WORKSPACE = '';
let STAND_IN: PrefixStandIn;

const paneStatus = (page: Page) => page.locator('.codev-mm-pane__status');

test.beforeAll(async ({ browser }) => {
  MADE = makeWorkspaces('spec-2041-proxy', ['proxy-alpha']);
  WORKSPACE = MADE.paths[0];
  STAND_IN = await startPrefixStandIn({ towerPort: Number(process.env.TOWER_TEST_PORT), tower: TOWER });
  const page = await browser.newPage();
  await openTower(page);
  await launchWorkspaces(page, [WORKSPACE]);
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await openTower(page);
  try {
    await stopWorkspaces(page, [WORKSPACE]);
  } finally {
    await page.close();
    await STAND_IN?.close();
    removeWorkspaces(MADE);
  }
});

/** True when `url` is the stand-in's origin, under the tower's prefix (an http or ws URL). */
function underPrefix(url: string): boolean {
  const base = new URL(STAND_IN.base);
  const seen = new URL(url);
  return seen.host === base.host && seen.pathname.startsWith(base.pathname);
}

/** What the page's browser saw: answers, failures, page errors and CSP violations. */
interface Answers {
  statuses: Array<{ url: string; status: number }>;
  failed: string[];
  pageErrors: string[];
}

function recordAnswers(page: Page): Answers {
  const answers: Answers = { statuses: [], failed: [], pageErrors: [] };
  page.on('response', (response) => answers.statuses.push({ url: response.url(), status: response.status() }));
  // The page aborts its own event stream when it unloads: an abort is the page's, not the proxy's.
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? '';
    if (!reason.includes('ERR_ABORTED')) answers.failed.push(`${request.url()} ${reason}`);
  });
  page.on('pageerror', (error) => answers.pageErrors.push(error.message));
  return answers;
}

/** Collect the CSP violations the page reports, from its first script on. */
async function recordViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __violations: string[] }).__violations = seen;
    document.addEventListener('securitypolicyviolation', (event) => seen.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
}

async function violations(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
}

function b64url(value: string): string {
  return Buffer.from(value).toString('base64url');
}

test.describe('Spec 2041 — the landing page under Codev Cloud\'s /t/<tower>/ prefix', () => {
  test('test 26: from / and /index.html, every request the page makes is relative and succeeds, its terminal socket included; none goes under /__tower/', async ({ page }) => {
    await recordViolations(page);
    const requests = recordRequests(page);
    const sockets = recordSockets(page);
    const answers = recordAnswers(page);
    const socketBase = STAND_IN.base.replace(/^http:/, 'ws:');

    for (const entry of ['', 'index.html']) {
      // What this entry's page opens and receives, not what the one before it did.
      const urlsBefore = sockets.urls.length;
      const framesBefore = sockets.frames.length;
      // Both panes (Issue #2376), so the pane's requests are made with the tabs'.
      await openTower(page, `${STAND_IN.base}${entry}?pane=both`);
      await showMachineViewTab(page, 'Workspaces');
      await expect(workspaceRow(page, 'proxy-alpha')).toBeVisible({ timeout: 15_000 });

      // The left pane: its state, and its terminal through the prefix, carrying the stub's output
      // (`kind` names the window to Tower, Spec 2202).
      await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
      const terminalId = await machineManagerTerminalId(page);
      expect(terminalId).not.toBeNull();
      await expect.poll(() => sockets.urls.slice(urlsBefore)).toContain(`${socketBase}ws/terminal/${terminalId}?kind=dashboard`);
      await expect.poll(() => sockets.frames.slice(framesBefore).join(''), { timeout: 15_000 }).toContain('stub machine manager');

      // The Machine tab's reading, through the prefix.
      await page.getByRole('tab', { name: 'Machine' }).click();
      await expect(page.getByRole('tabpanel', { name: 'Machine' }).getByRole('heading', { name: 'Disks' })).toBeVisible();
      // Back to the Overview, where the decisions read runs.
      await showMachineViewTab(page, 'Overview');
    }
    // One more status poll after all that, so the polls are in the record too.
    const statusPolls = () => requests.filter((url) => new URL(url).pathname.endsWith('/api/status')).length;
    const polled = statusPolls();
    await expect.poll(statusPolls, { timeout: 15_000 }).toBeGreaterThan(polled);

    // Every request and socket stayed under the prefix, and the ones the page lives on were made there.
    expect(requests.filter((url) => !underPrefix(url))).toEqual([]);
    expect(sockets.urls.filter((url) => !underPrefix(url))).toEqual([]);
    const asked = new Set(requests.map((url) => new URL(url).pathname.slice(new URL(STAND_IN.base).pathname.length)));
    for (const route of ['', 'index.html', 'pane/machine-manager-pane.js', 'pane/machine-manager-pane.css', 'api/status', 'api/events', 'api/machine', 'api/machine/agents', 'api/machine/decisions', 'api/peer/panel', 'api/tunnel/status']) {
      expect(asked, route).toContain(route);
    }

    // Each one succeeded, as the browser saw it and as the proxy answered it.
    expect(answers.statuses.filter((answer) => answer.status >= 400)).toEqual([]);
    expect(answers.failed).toEqual([]);
    // As above, a request the page abandoned (it navigates between the entries) is the page's, not the proxy's.
    expect(STAND_IN.requests.filter((request) => request.status >= 400 && request.status !== CLIENT_CLOSED_REQUEST)).toEqual([]);

    // Nothing outside the prefix and nothing under /__tower/ reached the proxy.
    expect(STAND_IN.refused).toEqual([]);
    expect([...STAND_IN.requests.map((request) => request.path), ...STAND_IN.upgrades].filter((path) => path.includes('/__tower/'))).toEqual([]);

    // Nothing the cloud's CSP refuses, and no error.
    expect(await violations(page)).toEqual([]);
    expect(answers.pageErrors).toEqual([]);
  });

  test("test 26: the Machine Manager's page's control works through the prefix: Start posts under it, and the terminal follows the new session", async ({ page }) => {
    await recordViolations(page);
    const sockets = recordSockets(page);
    await openTower(page, `${STAND_IN.base}?pane=manager`);
    const pane = page.getByRole('region', { name: 'Machine Manager' });
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    const before = await machineManagerTerminalId(page);

    // The control routes are reachable through Codev Cloud on purpose (plan, "Cloud reach"). Stop is
    // asked of the route under the prefix (the pane offers no Stop, R16), then the pane's Start.
    expect(await machineManagerAction(page, 'stop')).toBe(200);
    await expect(paneStatus(page)).toHaveText(/^Stopped/, { timeout: 15_000 });
    const [start] = await Promise.all([
      page.waitForRequest((r) => r.url() === `${STAND_IN.base}api/machine-manager/start` && r.method() === 'POST'),
      pane.getByRole('button', { name: 'Start', exact: true }).click(),
    ]);
    expect((await start.response())!.status()).toBe(200);
    await expect.poll(() => machineManagerTerminalId(page), { timeout: 30_000 }).not.toBe(before);
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    const after = await machineManagerTerminalId(page);
    const socketBase = STAND_IN.base.replace(/^http:/, 'ws:');
    await expect.poll(() => sockets.urls, { timeout: 15_000 }).toContain(`${socketBase}ws/terminal/${after}?kind=dashboard`);

    expect(sockets.urls.filter((url) => !underPrefix(url))).toEqual([]);
    expect(STAND_IN.refused).toEqual([]);
    expect(await violations(page)).toEqual([]);
  });

  test("Issue #2376: under the prefix, at 390 px and 1440 px, the page is the tabs alone, and the Machine Manager's row opens its page under the prefix, its terminal connecting through it", async ({ page, context }) => {
    await recordViolations(page);
    for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      await openTower(page, `${STAND_IN.base}index.html`);
      await expect(page.locator('#tabs-column')).toBeVisible();
      await expect(page.locator('#machine-manager-column')).toBeHidden();
      await showMachineViewTab(page, 'Workspaces');
      await expect(workspaceRow(page, 'proxy-alpha')).toBeVisible({ timeout: 15_000 });
      const row = machineTree(page).getByRole('row').first();
      await expect(row).toHaveAttribute('aria-label', 'Machine Manager');
      // From the page's own base: the prefix, never index.html, and nothing else of the address.
      const managerPage = `${STAND_IN.base}?pane=manager`;
      const name = row.getByRole('link', { name: 'Machine Manager', exact: true });
      await expect(name).toHaveAttribute('href', managerPage);
      await screenshot(page, `issue-2376-prefix-${size.width}-workspaces`);

      const [opened] = await Promise.all([context.waitForEvent('page'), name.click()]);
      const sockets = recordSockets(opened);
      await opened.waitForLoadState();
      await opened.setViewportSize(size);
      expect(opened.url()).toBe(managerPage);
      await expect(paneStatus(opened)).toHaveText(LIVE, { timeout: 30_000 });
      const terminalId = await machineManagerTerminalId(opened);
      const socketBase = STAND_IN.base.replace(/^http:/, 'ws:');
      await expect.poll(() => sockets.urls, { timeout: 15_000 }).toContain(`${socketBase}ws/terminal/${terminalId}?kind=dashboard`);
      await screenshot(opened, `issue-2376-prefix-${size.width}-manager-page`);
      await opened.close();
    }
    expect(STAND_IN.refused).toEqual([]);
    expect(await violations(page)).toEqual([]);
  });

  test("test 26: the page's links resolve under the prefix and open through it: the dashboard, and an agent's terminal in it", async ({ page, context }) => {
    await recordViolations(page);
    await openTower(page, STAND_IN.base);
    await showMachineViewTab(page, 'Workspaces');
    await expect(workspaceRow(page, 'proxy-alpha')).toBeVisible({ timeout: 15_000 });
    const encoded = b64url(WORKSPACE);
    const dashboardBase = `${STAND_IN.base}workspace/${encoded}/`;

    // The workspace row's dashboard icon, in another browser tab, under the prefix.
    const overview = workspaceRow(page, 'proxy-alpha').getByRole('link', { name: "Open proxy-alpha's dashboard", exact: true });
    const [dashboard] = await Promise.all([context.waitForEvent('page'), overview.click()]);
    const dashboardRequests = recordRequests(dashboard);
    await dashboard.waitForLoadState();
    expect(dashboard.url()).toBe(dashboardBase);
    await expect(dashboard.locator('.app-title')).toContainText('overview', { timeout: 15_000 });
    expect(dashboardRequests.filter((url) => !underPrefix(url))).toEqual([]);
    await dashboard.close();

    // The architect row's dashboard icon: its terminal's tab in the dashboard, in another browser tab,
    // the terminal's socket under the prefix.
    await expandRow(workspaceRow(page, 'proxy-alpha'));
    const terminal = machineTree(page).getByRole('link', { name: "Open main's terminal in the dashboard", exact: true });
    await expect(terminal).toBeVisible({ timeout: 15_000 });
    const [agentTab] = await Promise.all([context.waitForEvent('page'), terminal.click()]);
    const agentSockets = recordSockets(agentTab);
    await agentTab.waitForLoadState();
    const agentUrl = new URL(agentTab.url());
    expect(`${agentUrl.origin}${agentUrl.pathname}`).toBe(dashboardBase);
    expect(agentUrl.searchParams.get('tab')).toBeTruthy();
    await expect(agentTab.locator('.xterm').first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => agentSockets.urls.length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(agentSockets.urls.filter((url) => !underPrefix(url))).toEqual([]);
    await agentTab.close();

    expect(STAND_IN.refused).toEqual([]);
    expect(await violations(page)).toEqual([]);
  });

  test("test 26: the pane's bundle and the page, as the proxy serves them, hold no eval, no Function constructor and no data: font", async ({ request }) => {
    const page = await request.get(STAND_IN.base);
    const script = await request.get(`${STAND_IN.base}pane/machine-manager-pane.js`);
    const styles = await request.get(`${STAND_IN.base}pane/machine-manager-pane.css`);
    for (const answer of [page, script, styles]) {
      expect(answer.status()).toBe(200);
      // The browser checks above ran under the cloud's policy.
      expect(answer.headers()['content-security-policy']).toContain("script-src 'self' 'unsafe-inline'");
    }
    const html = await page.text();
    const js = await script.text();
    const css = await styles.text();

    expect(js).not.toMatch(/\beval\s*\(/);
    expect(js).not.toMatch(/\bFunction\s*\(/);
    for (const text of [html, js, css]) {
      for (const pattern of DATA_FONT_PATTERNS) expect(text).not.toMatch(pattern);
    }
  });

  test('cloud-served detection: under a codevos.ai host the page asks nothing of the tunnel and shows no cloud control; locally it does both', async ({ page }) => {
    // Locally, through the stand-in: the page asks for the tunnel's status and shows the Connect control.
    const localRequests = recordRequests(page);
    await openTower(page, STAND_IN.base);
    await expect(page.locator('#cloud-status')).not.toBeEmpty();
    expect(localRequests.some((url) => url.endsWith('/api/tunnel/status'))).toBe(true);

    // Served from a codevos.ai host, as Codev Cloud serves it.
    const cloudUrl = new URL(STAND_IN.base);
    cloudUrl.hostname = CLOUD_HOST;
    const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${CLOUD_HOST} 127.0.0.1`] });
    try {
      const cloudPage = await browser.newPage();
      const cloudRequests = recordRequests(cloudPage);
      await openTower(cloudPage, cloudUrl.href);
      await showMachineViewTab(cloudPage, 'Workspaces');
      await expect(workspaceRow(cloudPage, 'proxy-alpha')).toBeVisible({ timeout: 15_000 });
      // Two status polls: the cloud status is asked for beside each.
      const statusPolls = () => cloudRequests.filter((url) => new URL(url).pathname.endsWith('/api/status')).length;
      await expect.poll(statusPolls, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
      expect(cloudRequests.filter((url) => url.includes('/api/tunnel/'))).toEqual([]);
      await expect(cloudPage.locator('#cloud-status')).toBeEmpty();
    } finally {
      await browser.close();
    }
  });
});
