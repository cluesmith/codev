/**
 * Spec 2041 (plan phase 10): Tower's landing page in two panes, the Site Manager's terminal on the
 * left and the machine's tabs on the right (spec tests 19, 21, 22, 23, 24 and 24a, and the page
 * without the pane's script). Runs only through `playwright.site-manager.config.ts`: a main Tower
 * running the stub Site Manager with two workspaces launched here, and a second Tower whose Site
 * Manager is off by its machine config (`site-manager-off-tower.ts`), which this suite walks
 * through off, failed, not ready and stopped.
 */

import { test, expect, type Page } from '@playwright/test';
import {
  LIVE,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  removeWorkspaces,
  recordRequests,
  recordSockets,
  runDirs,
  screenshot,
  siteManagerTerminalId,
  stopWorkspaces,
  type Workspaces,
} from './site-manager-page.js';
import { installOffTowerStub, offTower, type OffTower } from './site-manager-off-tower.js';

test.describe.configure({ mode: 'serial' });

// Made in beforeAll, removed in afterAll.
let MADE: Workspaces | undefined;
let WORKSPACES: string[] = [];
let OFF: OffTower;
const NARROW = { width: 390, height: 844 };
/** The pane's script, bare or at its hashed URL (Spec 2045 R19c): a glob would not match the query. */
const PANE_SCRIPT_URL = /\/pane\/site-manager-pane\.js(\?|$)/;

function b64url(value: string): string {
  return Buffer.from(value).toString('base64url');
}

const managerColumn = (page: Page) => page.locator('#site-manager-column');
const tabsColumn = (page: Page) => page.locator('#tabs-column');
const paneStatus = (page: Page) => page.locator('.codev-sm-pane__status');
const divider = (page: Page) => page.getByRole('separator', { name: 'Resize the Site Manager pane' });
const paneSwitch = (page: Page) => page.getByRole('group', { name: 'Pane shown' });
const card = (page: Page, name: string) => page.locator('.instance').filter({ hasText: name });

test.beforeAll(async ({ browser }) => {
  MADE = makeWorkspaces('spec-2041-two-pane', ['two-pane-alpha', 'two-pane-beta']);
  WORKSPACES = MADE.paths;
  OFF = offTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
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

test.describe('Spec 2041 — the two-pane landing page', () => {
  test('test 19: the Site Manager left and the tabs right; the divider drags and is remembered; one event stream; two browser tabs share the terminal', async ({ page, context }) => {
    const requests = recordRequests(page);
    const sockets = recordSockets(page);
    await openTower(page);

    // Left: the Site Manager's pane and its terminal.
    await expect(managerColumn(page).locator('.codev-sm-pane')).toBeVisible();
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(managerColumn(page).locator('.terminal-container')).toBeVisible();

    // Right: the tabs, Home first and selected, showing today's page.
    const tabs = page.getByRole('tablist', { name: 'Tower' }).getByRole('tab');
    await expect(tabs).toHaveText(['Home', 'Machine']);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    for (const name of ['two-pane-alpha', 'two-pane-beta']) await expect(card(page, name)).toBeVisible();
    await expect(page.locator('.launch-section')).toBeVisible();
    const left = await managerColumn(page).boundingBox();
    const right = await tabsColumn(page).boundingBox();
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
    await screenshot(page, 'desktop-two-panes');

    // The page holds one event stream: its own. The pane opens none.
    const events = () => requests.filter((url) => new URL(url).pathname.endsWith('/api/events'));
    await expect.poll(events).toHaveLength(1);
    const statusPolls = () => requests.filter((url) => new URL(url).pathname.endsWith('/api/status')).length;
    const polled = statusPolls();
    await expect.poll(statusPolls, { timeout: 15_000 }).toBeGreaterThan(polled);
    expect(events()).toHaveLength(1);

    // The divider drags, and its position is remembered across a reload.
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '40');
    const frame = (await page.locator('#site-frame').boundingBox())!;
    const handle = (await divider(page).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width * 0.45, handle.y + 100, { steps: 4 });
    await page.mouse.move(frame.x + frame.width * 0.6, handle.y + 100, { steps: 4 });
    await page.mouse.up();
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '60');
    const widthShare = async () => (await managerColumn(page).boundingBox())!.width / (await page.locator('#site-frame').boundingBox())!.width;
    expect(await widthShare()).toBeCloseTo(0.6, 1);
    await page.reload();
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '60');
    expect(await widthShare()).toBeCloseTo(0.6, 1);

    // Two browser tabs on the page attach to the one Site Manager terminal, and both see its output.
    const terminalId = await siteManagerTerminalId(page);
    expect(terminalId).not.toBeNull();
    const other = await context.newPage();
    const otherSockets = recordSockets(other);
    await openTower(other);
    await expect(paneStatus(other)).toHaveText(LIVE, { timeout: 30_000 });
    const socketPath = `/ws/terminal/${terminalId}`;
    await expect.poll(() => sockets.urls.filter((u) => new URL(u).pathname === socketPath).length).toBeGreaterThan(0);
    await expect.poll(() => otherSockets.urls.filter((u) => new URL(u).pathname === socketPath).length).toBeGreaterThan(0);
    // Typed into one, echoed by the terminal to both.
    const marker = `two-tabs-${Date.now()}`;
    await page.locator('.codev-sm-pane .xterm-helper-textarea').focus();
    await page.keyboard.type(marker);
    await expect.poll(() => sockets.frames.join(''), { timeout: 15_000 }).toContain(marker);
    await expect.poll(() => otherSockets.frames.join(''), { timeout: 15_000 }).toContain(marker);
    await other.close();
    // Leave the divider where a fresh browser has it.
    await divider(page).focus();
    await page.keyboard.press('End');
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowLeft');
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '40');
  });

  test("test 21: a workspace's links open where they open today, never inside the page", async ({ page, context }) => {
    // Open IDE shows only where an IDE is recorded: say one is, and answer its cookie mint and page.
    await page.route('**/api/status', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ response, json: { ...json, ide: { available: true, viaTunnel: false } } });
    });
    await page.route('**/api/ide/session', (route) => route.fulfill({ status: 200, json: { ok: true } }));
    await context.route('**/ide/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>ide</title>' }));
    await openTower(page);
    const home = page.url();
    const alpha = card(page, 'two-pane-alpha');
    const encoded = b64url(WORKSPACES[0]);

    // The dashboard (Overview), in another browser tab.
    const overview = alpha.locator('.port-item').filter({ hasText: 'Overview' }).getByRole('link', { name: 'Open' });
    await expect(overview).toHaveAttribute('target', '_blank');
    const [dashboard] = await Promise.all([context.waitForEvent('page'), overview.click()]);
    await dashboard.waitForLoadState();
    expect(new URL(dashboard.url()).pathname).toBe(`/workspace/${encoded}/`);
    await dashboard.close();

    // A terminal, full screen in another browser tab: the architect's, listed by its name.
    const terminal = alpha.locator('.port-item').filter({ has: page.locator('.port-type', { hasText: /^main$/ }) }).getByRole('link', { name: 'Open' });
    await expect(terminal).toHaveAttribute('target', '_blank');
    const [fullscreen] = await Promise.all([context.waitForEvent('page'), terminal.click()]);
    await fullscreen.waitForLoadState();
    const fullscreenUrl = new URL(fullscreen.url());
    expect(fullscreenUrl.pathname).toBe(`/workspace/${encoded}/`);
    expect(fullscreenUrl.searchParams.get('fullscreen')).toBe('1');
    expect(fullscreenUrl.searchParams.get('tab')).not.toBeNull();
    await fullscreen.close();

    // Open IDE, in another browser tab.
    const [ide] = await Promise.all([context.waitForEvent('page'), alpha.getByRole('link', { name: 'Open IDE' }).click()]);
    await expect.poll(() => new URL(ide.url()).pathname).toBe('/ide/');
    expect(new URL(ide.url()).searchParams.get('folder')).toBe(WORKSPACES[0]);
    await ide.close();

    // Nothing opened inside the page.
    expect(page.url()).toBe(home);
    await expect(page.locator('iframe')).toHaveCount(0);
    // The page keeps polling; a read still in flight when it closes is not a failure.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('test 22: keyboard and assistive technology — tabs, divider, pane switch, and the announced state', async ({ page }) => {
    await openTower(page);
    const home = page.getByRole('tab', { name: 'Home' });
    const machine = page.getByRole('tab', { name: 'Machine' });

    // The tabs: arrow keys move between them; Enter or Space selects.
    await home.focus();
    await page.keyboard.press('ArrowRight');
    await expect(machine).toBeFocused();
    await expect(home).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(machine).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Machine' })).toBeVisible();
    await expect(page.getByRole('tabpanel', { name: 'Home' })).toBeHidden();
    await page.keyboard.press('ArrowRight');
    await expect(home).toBeFocused();
    await page.keyboard.press('End');
    await expect(machine).toBeFocused();
    await page.keyboard.press('Home');
    await expect(home).toBeFocused();
    await page.keyboard.press('Space');
    await expect(home).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Home' })).toBeVisible();
    // Only the selected tab is in the Tab order.
    await expect(home).toHaveAttribute('tabindex', '0');
    await expect(machine).toHaveAttribute('tabindex', '-1');
    // A generated panel is reachable by Tab, so the Machine figures, which hold no control, can be.
    await expect(page.getByRole('tabpanel', { name: 'Machine', includeHidden: true })).toHaveAttribute('tabindex', '0');

    // The divider: a labelled separator that arrow keys move, remembered.
    await divider(page).focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '44');
    await page.keyboard.press('ArrowLeft');
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '42');
    await page.reload();
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '42');
    await divider(page).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '40');

    // A state change is announced: the pane's state line is a live region (role status).
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    const pane = page.getByRole('region', { name: 'Site Manager' });
    await pane.getByRole('button', { name: 'Stop' }).click();
    await expect(pane).toMatchAriaSnapshot(`
      - heading "Site Manager" [level=2]
      - status: /^Stopped/
      - button "Start"
    `);
    await pane.getByRole('button', { name: 'Start' }).click();
    await expect(pane.getByRole('status').filter({ hasText: LIVE })).toBeVisible({ timeout: 30_000 });

    // The narrow-screen pane switch: labelled, and reached with the Tab key from the top of a page
    // loaded narrow, as a keyboard user arrives. (Not from where the Start button was: Tab goes on
    // from there into the terminal, which keeps Tab for itself, as every terminal on the page does.)
    await page.setViewportSize(NARROW);
    await page.reload();
    await expect(paneSwitch(page)).toBeVisible();
    const toManager = paneSwitch(page).getByRole('button', { name: 'Site Manager' });
    let reached = false;
    for (let i = 0; i < 15 && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await toManager.evaluate((el) => el === document.activeElement);
    }
    expect(reached).toBe(true);
    await page.keyboard.press('Enter');
    await expect(toManager).toHaveAttribute('aria-pressed', 'true');
    await expect(managerColumn(page)).toBeVisible();
  });

  test('test 23: a narrow window shows one pane at a time, with a switch', async ({ page }) => {
    await page.setViewportSize(NARROW);
    await openTower(page);
    const toManager = paneSwitch(page).getByRole('button', { name: 'Site Manager' });
    const toTabs = paneSwitch(page).getByRole('button', { name: 'Tabs' });

    // The tabs first: today's page, as a person on a phone had it.
    await expect(tabsColumn(page)).toBeVisible();
    await expect(managerColumn(page)).toBeHidden();
    await expect(divider(page)).toBeHidden();
    await expect(toTabs).toHaveAttribute('aria-pressed', 'true');
    await expect(card(page, 'two-pane-alpha')).toBeVisible();
    await screenshot(page, 'narrow-tabs');

    await toManager.click();
    await expect(managerColumn(page)).toBeVisible();
    await expect(tabsColumn(page)).toBeHidden();
    await expect(toManager).toHaveAttribute('aria-pressed', 'true');
    await expect(toTabs).toHaveAttribute('aria-pressed', 'false');
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(managerColumn(page).locator('.terminal-container')).toBeVisible();
    await screenshot(page, 'narrow-site-manager');

    await toTabs.click();
    await expect(tabsColumn(page)).toBeVisible();
    await expect(managerColumn(page)).toBeHidden();
  });

  test('test 24: the left pane shows each state of the Site Manager, and the right pane works in every one', async ({ page }) => {
    // The main Tower: live, with Stop and Restart.
    await openTower(page);
    const pane = page.getByRole('region', { name: 'Site Manager' });
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(pane.getByRole('button', { name: 'Stop' })).toBeVisible();
    const before = await siteManagerTerminalId(page);
    await pane.getByRole('button', { name: 'Restart' }).click();
    await expect.poll(() => siteManagerTerminalId(page), { timeout: 30_000 }).not.toBe(before);
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(managerColumn(page).locator('.terminal-container')).toBeVisible();
    await screenshot(page, 'state-running');

    // Stopped: the reason, and Start; the right pane works.
    await pane.getByRole('button', { name: 'Stop' }).click();
    await expect(paneStatus(page)).toHaveText(/^Stopped: stopped on request/);
    await expect(pane.getByRole('button', { name: 'Start' })).toBeVisible();
    await expect(managerColumn(page).locator('.terminal-container')).toHaveCount(0);
    await expectRightPaneWorks(page, ['two-pane-alpha', 'two-pane-beta']);
    await screenshot(page, 'state-stopped');
    await pane.getByRole('button', { name: 'Start' }).click();
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });

    // The second Tower: off by its machine config.
    const offPage = await page.context().newPage();
    await openTower(offPage, OFF.url);
    const offPane = offPage.getByRole('region', { name: 'Site Manager' });
    await expect(paneStatus(offPage)).toHaveText(/^Off: turned off in ~\/\.codev\/config\.json \(siteManager\.enabled: false\)/);
    await expect(offPane.getByRole('button', { name: 'Start for this session' })).toBeVisible();
    await expectRightPaneWorks(offPage, []);
    await screenshot(offPage, 'state-off');

    // Failed: its command is not installed. The reason, and Start.
    await offPane.getByRole('button', { name: 'Start for this session' }).click();
    await expect(paneStatus(offPage)).toHaveText(/^Failed \(claude\): its command ".*" was not found on PATH/);
    await expect(offPane.getByRole('button', { name: 'Start' })).toBeVisible();
    await expectRightPaneWorks(offPage, []);
    await screenshot(offPage, 'state-failed');

    // Not ready: installed, it starts on a folder-trust screen, shown in the pane to be answered there.
    installOffTowerStub(OFF, 'trust');
    const offSockets = recordSockets(offPage);
    await offPane.getByRole('button', { name: 'Start' }).click();
    await expect(paneStatus(offPage)).toHaveText(/^Not ready \(claude\)/, { timeout: 30_000 });
    await expect(offPane.getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(offPane.getByRole('button', { name: 'Restart' })).toBeVisible();
    await expect(offPage.locator('#site-manager-column .terminal-container')).toBeVisible();
    await expect.poll(() => offSockets.frames.join(''), { timeout: 15_000 }).toContain('Quick safety check');
    await expectRightPaneWorks(offPage, []);
    await screenshot(offPage, 'state-not-ready');

    // Stopped again, and nothing of it left running.
    await offPane.getByRole('button', { name: 'Stop' }).click();
    await expect(paneStatus(offPage)).toHaveText(/^Stopped/);
    await offPage.close();
  });

  test('test 24a: ?pane=manager and ?pane=tabs show one pane alone; any other value shows both', async ({ page }) => {
    const sockets = recordSockets(page);

    await openTower(page, '/?pane=manager');
    await expect(managerColumn(page)).toBeVisible();
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(tabsColumn(page)).toBeHidden();
    await expect(divider(page)).toBeHidden();
    await screenshot(page, 'pane-manager-alone');
    await page.setViewportSize(NARROW);
    await expect(paneSwitch(page)).toBeHidden();
    await expect(managerColumn(page)).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 800 });
    const terminalSockets = () => sockets.urls.filter((u) => new URL(u).pathname.startsWith('/ws/terminal/')).length;
    const opened = terminalSockets();
    await openTower(page, '/?pane=tabs');
    await expect(tabsColumn(page)).toBeVisible();
    await expect(card(page, 'two-pane-alpha')).toBeVisible();
    await expect(managerColumn(page)).toBeHidden();
    await expect(divider(page)).toBeHidden();
    // Shown alone, the tabs do not attach to the Site Manager's terminal.
    expect(terminalSockets()).toBe(opened);
    await page.setViewportSize(NARROW);
    await expect(paneSwitch(page)).toBeHidden();
    await expect(tabsColumn(page)).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 800 });
    await openTower(page, '/?pane=everything');
    await expect(managerColumn(page)).toBeVisible();
    await expect(tabsColumn(page)).toBeVisible();
    await expect(divider(page)).toBeVisible();
  });

  test("without the pane's script the left pane says how to reach the Site Manager, and the right pane works", async ({ page }) => {
    await page.route(PANE_SCRIPT_URL, (route) => route.fulfill({ status: 404, body: 'not found' }));
    await openTower(page);
    const missing = page.locator('#site-manager-missing');
    await expect(missing).toBeVisible();
    await expect(missing).toContainText('not built into this Tower');
    await expect(missing).toContainText('afx manager attach');
    await expect(page.locator('.codev-sm-pane')).toHaveCount(0);
    await expectRightPaneWorks(page, ['two-pane-alpha', 'two-pane-beta']);
    await screenshot(page, 'pane-missing');
  });

  test("a pane whose update throws cannot take the right pane down: the left pane says how to reach the Site Manager", async ({ page }) => {
    await page.route(PANE_SCRIPT_URL, (route) => route.fulfill({
      contentType: 'text/javascript',
      body: 'window.codevSiteManagerPane = { mount() {}, update() { throw new Error("test: update failed"); } };',
    }));
    await openTower(page);
    const missing = page.locator('#site-manager-missing');
    await expect(missing).toBeVisible();
    await expect(missing).toContainText('test: update failed');
    await expect(missing).toContainText('afx manager attach');
    await expectRightPaneWorks(page, ['two-pane-alpha', 'two-pane-beta']);
    await expect(page.getByText(/Failed to refresh/)).toHaveCount(0);
  });
});

/**
 * The right pane, whatever the left shows: Home lists the running workspaces (or says there are
 * none) with the launch form, the Machine tab reads the machine, and Home comes back.
 */
async function expectRightPaneWorks(page: Page, running: string[]): Promise<void> {
  await page.getByRole('tab', { name: 'Home' }).click();
  if (running.length === 0) {
    await expect(page.getByText('No running workspaces')).toBeVisible();
  }
  for (const name of running) await expect(card(page, name)).toBeVisible();
  await expect(page.locator('#project-path')).toBeEditable();
  await page.getByRole('tab', { name: 'Machine' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Machine' }).getByRole('heading', { name: 'Disks' })).toBeVisible();
  await page.getByRole('tab', { name: 'Home' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Home' })).toBeVisible();
}
