/**
 * Spec 2041 (plan phase 10): Tower's landing page in two panes, the Machine Manager's terminal on the
 * left and the machine's tabs on the right (spec tests 19, 21, 22, 23, 24 and 24a, and the page
 * without the pane's script). Runs only through `playwright.machine-manager.config.ts`: a main Tower
 * running the stub Machine Manager with two workspaces launched here, and a second Tower whose Machine
 * Manager is off by its machine config (`machine-manager-off-tower.ts`), which this suite walks
 * through off, failed, not ready and stopped.
 *
 * Spec 2045 (plan phase 8), Issue #2060: the right pane's tabs are Overview, Decisions, Workspaces (the
 * tree of workspaces) and Machine; the tree's links are the rows' icons; the pane's one control is
 * Start, offered only while the Machine Manager is not running (R16), so a stop or restart here goes
 * through the route `afx manager` uses; and without the pane's script, or with one that throws, the
 * Overview shows the escape hatch (R19b).
 *
 * Issue #2376: the page alone is the tabs across the whole width, with the Machine Manager the first row of
 * Workspaces; the two panes are `?pane=both`, which every test here that uses the left pane opens.
 */

import { test, expect, type Page } from '@playwright/test';
import {
  LIVE,
  expandRow,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  removeWorkspaces,
  recordRequests,
  recordSockets,
  runDirs,
  screenshot,
  machineManagerAction,
  machineManagerTerminalId,
  showMachineViewTab,
  machineViewTab,
  machineTree,
  stopWorkspaces,
  workspaceRow,
  type Workspaces,
} from './machine-manager-page.js';
import { installOffTowerStub, offTower, type OffTower } from './machine-manager-off-tower.js';

test.describe.configure({ mode: 'serial' });

// Made in beforeAll, removed in afterAll.
let MADE: Workspaces | undefined;
let WORKSPACES: string[] = [];
let OFF: OffTower;
const NARROW = { width: 390, height: 844 };
/** The two panes (Issue #2376): the page alone is the tabs. */
const BOTH = '/?pane=both';
/** The pane's script, bare or at its hashed URL (Spec 2045 R19c): a glob would not match the query. */
const PANE_SCRIPT_URL = /\/pane\/machine-manager-pane\.js(\?|$)/;

function b64url(value: string): string {
  return Buffer.from(value).toString('base64url');
}

const managerColumn = (page: Page) => page.locator('#machine-manager-column');
const tabsColumn = (page: Page) => page.locator('#tabs-column');
const paneStatus = (page: Page) => page.locator('.codev-mm-pane__status');
const divider = (page: Page) => page.getByRole('separator', { name: 'Resize the Machine Manager pane' });
const paneSwitch = (page: Page) => page.getByRole('group', { name: 'Pane shown' });
/**
 * The Machine Manager's controls (its terminal has buttons of its own). Since Spec 2225 its line also
 * holds the pane's + Shell, which is not one of them.
 */
const paneControls = (page: Page) => page.locator('.codev-mm-pane__header .codev-mm-pane__controls').getByRole('button');
const hatch = (page: Page) => page.locator('#machine-hatch');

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
  test('test 19: the Machine Manager left and the tabs right; the divider drags and is remembered; one event stream; two browser tabs share the terminal', async ({ page, context }) => {
    const requests = recordRequests(page);
    const sockets = recordSockets(page);
    await openTower(page, BOTH);

    // Left: the Machine Manager's pane and its terminal.
    await expect(managerColumn(page).locator('.codev-mm-pane')).toBeVisible();
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(managerColumn(page).locator('.terminal-container')).toBeVisible();

    // Right: the tabs, Overview first and selected; Workspaces shows the tree of workspaces.
    const tabs = page.getByRole('tablist', { name: 'Tower' }).getByRole('tab');
    await expect(tabs).toHaveText(['Overview', /^Attention\b/, /^Workspaces\b/, 'Machine']);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await showMachineViewTab(page, 'Workspaces');
    for (const name of ['two-pane-alpha', 'two-pane-beta']) await expect(workspaceRow(page, name)).toBeVisible({ timeout: 15_000 });
    await expect(hatch(page)).toBeHidden();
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
    const frame = (await page.locator('#machine-frame').boundingBox())!;
    const handle = (await divider(page).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width * 0.45, handle.y + 100, { steps: 4 });
    await page.mouse.move(frame.x + frame.width * 0.6, handle.y + 100, { steps: 4 });
    await page.mouse.up();
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '60');
    const widthShare = async () => (await managerColumn(page).boundingBox())!.width / (await page.locator('#machine-frame').boundingBox())!.width;
    expect(await widthShare()).toBeCloseTo(0.6, 1);
    await page.reload();
    await expect(divider(page)).toHaveAttribute('aria-valuenow', '60');
    expect(await widthShare()).toBeCloseTo(0.6, 1);

    // Two browser tabs on the page attach to the one Machine Manager terminal, and both see its output.
    const terminalId = await machineManagerTerminalId(page);
    expect(terminalId).not.toBeNull();
    const other = await context.newPage();
    const otherSockets = recordSockets(other);
    await openTower(other, BOTH);
    await expect(paneStatus(other)).toHaveText(LIVE, { timeout: 30_000 });
    const socketPath = `/ws/terminal/${terminalId}`;
    await expect.poll(() => sockets.urls.filter((u) => new URL(u).pathname === socketPath).length).toBeGreaterThan(0);
    await expect.poll(() => otherSockets.urls.filter((u) => new URL(u).pathname === socketPath).length).toBeGreaterThan(0);
    // Typed into one, echoed by the terminal to both.
    const marker = `two-tabs-${Date.now()}`;
    await page.locator('.codev-mm-pane .xterm-helper-textarea').focus();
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

  test("test 21: a workspace's links open in another browser tab, never inside the page", async ({ page, context }) => {
    // The IDE icon is enabled only where an IDE is recorded (the agents read says so, Spec 2045): say
    // one is, and answer its cookie mint and page.
    await page.route('**/api/machine/agents', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ response, json: { ...json, ide: { available: true, reason: null } } });
    });
    await page.route('**/api/ide/session', (route) => route.fulfill({ status: 200, json: { ok: true } }));
    await context.route('**/ide/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>ide</title>' }));
    await openTower(page);
    const home = page.url();
    await showMachineViewTab(page, 'Workspaces');
    await expect(workspaceRow(page, 'two-pane-alpha')).toBeVisible({ timeout: 15_000 });
    const encoded = b64url(WORKSPACES[0]);

    // The workspace's dashboard, in another browser tab.
    const overview = workspaceRow(page, 'two-pane-alpha').getByRole('link', { name: "Open two-pane-alpha's dashboard", exact: true });
    await expect(overview).toHaveAttribute('target', '_blank');
    await expect(overview).toHaveAttribute('rel', 'noopener');
    const [dashboard] = await Promise.all([context.waitForEvent('page'), overview.click()]);
    await dashboard.waitForLoadState();
    expect(new URL(dashboard.url()).pathname).toBe(`/workspace/${encoded}/`);
    await dashboard.close();

    // The architect's terminal in its dashboard, in another browser tab: the architect row's icon,
    // once the workspace's row is open.
    await expandRow(workspaceRow(page, 'two-pane-alpha'));
    // The icon, not the architect's name, which is a link to the same place.
    const terminal = machineTree(page).locator(`a.codev-machine-icon[href^="./workspace/${encoded}/?tab="]`);
    await expect(terminal).toHaveAttribute('aria-label', "Open main's terminal in the dashboard");
    await expect(terminal).toHaveAttribute('target', '_blank');
    const [agentTab] = await Promise.all([context.waitForEvent('page'), terminal.click()]);
    await agentTab.waitForLoadState();
    const agentUrl = new URL(agentTab.url());
    expect(agentUrl.pathname).toBe(`/workspace/${encoded}/`);
    expect(agentUrl.searchParams.get('tab')).not.toBeNull();
    await agentTab.close();

    // The workspace in the Codev IDE, in another browser tab: the workspace row's icon (an architect
    // row's opens the same folder, and is named the same).
    const ideIcon = workspaceRow(page, 'two-pane-alpha').getByRole('button', { name: 'Open two-pane-alpha in the Codev IDE', exact: true });
    await expect(ideIcon).toBeEnabled({ timeout: 15_000 });
    const [ide] = await Promise.all([context.waitForEvent('page'), ideIcon.click()]);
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
    await openTower(page, BOTH);
    const overview = machineViewTab(page, 'Overview');
    const decisions = machineViewTab(page, 'Attention');
    const workspaces = machineViewTab(page, 'Workspaces');
    const machine = machineViewTab(page, 'Machine');

    // The tabs: arrow keys move between them; Enter or Space selects.
    await overview.focus();
    await page.keyboard.press('ArrowRight');
    await expect(decisions).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(workspaces).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(machine).toBeFocused();
    await expect(overview).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(machine).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Machine' })).toBeVisible();
    await expect(page.getByRole('tabpanel', { name: 'Overview' })).toBeHidden();
    await page.keyboard.press('ArrowRight');
    await expect(overview).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(machine).toBeFocused();
    await page.keyboard.press('Home');
    await expect(overview).toBeFocused();
    await page.keyboard.press('End');
    await expect(machine).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(workspaces).toBeFocused();
    await page.keyboard.press('Space');
    await expect(workspaces).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#machine-tab-panel-workspaces')).toBeVisible();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(overview).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Overview' })).toBeVisible();
    // Only the selected tab is in the Tab order.
    await expect(overview).toHaveAttribute('tabindex', '0');
    for (const other of [decisions, workspaces, machine]) await expect(other).toHaveAttribute('tabindex', '-1');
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

    // A state change is announced: the pane's state line is a live region (role status). The stop is
    // asked of the route (the pane offers no Stop, R16); the pane announces it, and offers Start.
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    const pane = page.getByRole('region', { name: 'Machine Manager' });
    expect(await machineManagerAction(page, 'stop')).toBe(200);
    // The pane learns it from the page's next status poll (every 5 s).
    await expect(pane).toMatchAriaSnapshot(`
      - heading "Machine Manager" [level=2]
      - status: /^Stopped/
      - button "Start"
    `, { timeout: 15_000 });
    await pane.getByRole('button', { name: 'Start' }).click();
    await expect(pane.getByRole('status').filter({ hasText: LIVE })).toBeVisible({ timeout: 30_000 });

    // The narrow-screen pane switch: labelled, and reached with the Tab key from the top of a page
    // loaded narrow, as a keyboard user arrives. (Not from where the Start button was: Tab goes on
    // from there into the terminal, which keeps Tab for itself, as every terminal on the page does.)
    await page.setViewportSize(NARROW);
    await page.reload();
    await expect(paneSwitch(page)).toBeVisible();
    const toManager = paneSwitch(page).getByRole('button', { name: 'Machine Manager' });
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
    await openTower(page, BOTH);
    const toManager = paneSwitch(page).getByRole('button', { name: 'Machine Manager' });
    const toTabs = paneSwitch(page).getByRole('button', { name: 'Tabs' });

    // The tabs first: the Overview, as a person on a phone had the landing page.
    await expect(tabsColumn(page)).toBeVisible();
    await expect(managerColumn(page)).toBeHidden();
    await expect(divider(page)).toBeHidden();
    await expect(toTabs).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Overview' })).toBeVisible();
    await showMachineViewTab(page, 'Workspaces');
    await expect(workspaceRow(page, 'two-pane-alpha')).toBeVisible({ timeout: 15_000 });
    await screenshot(page, 'narrow-tabs');

    await toManager.click();
    await expect(managerColumn(page)).toBeVisible();
    await expect(tabsColumn(page)).toBeHidden();
    await expect(toManager).toHaveAttribute('aria-pressed', 'true');
    await expect(toTabs).toHaveAttribute('aria-pressed', 'false');
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(managerColumn(page).locator('.terminal-container')).toBeVisible();
    await screenshot(page, 'narrow-machine-manager');

    await toTabs.click();
    await expect(tabsColumn(page)).toBeVisible();
    await expect(managerColumn(page)).toBeHidden();
  });

  test('test 24: the left pane shows each state of the Machine Manager, and the right pane works in every one', async ({ page }) => {
    // The main Tower: live, with no control (R16). Restarted through the route, as `afx manager
    // restart` does: the pane's terminal follows the new session.
    await openTower(page, BOTH);
    const pane = page.getByRole('region', { name: 'Machine Manager' });
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(paneControls(page)).toHaveCount(0);
    const before = await machineManagerTerminalId(page);
    expect(await machineManagerAction(page, 'restart')).toBe(200);
    // The pane follows on the page's next status poll (every 5 s).
    await expect.poll(() => machineManagerTerminalId(page), { timeout: 30_000 }).not.toBe(before);
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(managerColumn(page).locator('.terminal-container')).toBeVisible();
    await expect(paneControls(page)).toHaveCount(0);
    await screenshot(page, 'state-running');

    // Stopped: the reason, and Start alone; the right pane works.
    expect(await machineManagerAction(page, 'stop')).toBe(200);
    await expect(paneStatus(page)).toHaveText(/^Stopped: stopped on request/, { timeout: 15_000 });
    await expect(paneControls(page)).toHaveText(['Start']);
    await expect(managerColumn(page).locator('.terminal-container')).toHaveCount(0);
    await expectRightPaneWorks(page, ['two-pane-alpha', 'two-pane-beta']);
    await screenshot(page, 'state-stopped');
    await pane.getByRole('button', { name: 'Start' }).click();
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });

    // The second Tower: off by its machine config.
    const offPage = await page.context().newPage();
    await openTower(offPage, `${OFF.url}${BOTH}`);
    const offPane = offPage.getByRole('region', { name: 'Machine Manager' });
    await expect(paneStatus(offPage)).toHaveText(/^Off: turned off in ~\/\.codev\/config\.json \(machineManager\.enabled: false\)/);
    await expect(paneControls(offPage)).toHaveText(['Start for this session']);
    await expectRightPaneWorks(offPage, []);
    await screenshot(offPage, 'state-off');

    // Failed: its command is not installed. The reason, and Start.
    await offPane.getByRole('button', { name: 'Start for this session' }).click();
    await expect(paneStatus(offPage)).toHaveText(/^Failed \(claude\): its command ".*" was not found on PATH/);
    await expect(paneControls(offPage)).toHaveText(['Start']);
    await expectRightPaneWorks(offPage, []);
    await screenshot(offPage, 'state-failed');

    // Not ready: installed, it starts on a folder-trust screen, shown in the pane to be answered there.
    installOffTowerStub(OFF, 'trust');
    const offSockets = recordSockets(offPage);
    await offPane.getByRole('button', { name: 'Start' }).click();
    await expect(paneStatus(offPage)).toHaveText(/^Not ready \(claude\)/, { timeout: 30_000 });
    // Not ready is a running Machine Manager: no control (R16); its terminal is the way to answer it.
    await expect(paneControls(offPage)).toHaveCount(0);
    await expect(offPage.locator('#machine-manager-column .terminal-container')).toBeVisible();
    await expect.poll(() => offSockets.frames.join(''), { timeout: 15_000 }).toContain('Quick safety check');
    await expectRightPaneWorks(offPage, []);
    await screenshot(offPage, 'state-not-ready');

    // Stopped again through the route, and nothing of it left running.
    expect(await machineManagerAction(offPage, 'stop')).toBe(200);
    await expect(paneStatus(offPage)).toHaveText(/^Stopped/, { timeout: 15_000 });
    await offPage.close();
  });

  test("Issue #2376: the Machine Manager is the first row of Workspaces, at 390 px and 1440 px; its name and its icon open its page in another tab, where it works as in its pane", async ({ page, context }) => {
    for (const size of [NARROW, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      await openTower(page);
      const home = page.url();
      // The tabs alone, across the whole width: no Machine Manager column, no divider, no switch.
      await expect(tabsColumn(page)).toBeVisible();
      await expect(managerColumn(page)).toBeHidden();
      await expect(divider(page)).toBeHidden();
      await expect(paneSwitch(page)).toBeHidden();
      await screenshot(page, `issue-2376-${size.width}-overview`);
      await showMachineViewTab(page, 'Workspaces');
      await expect(workspaceRow(page, 'two-pane-alpha')).toBeVisible({ timeout: 15_000 });

      // First, above every workspace: its name and the terminal icon, both to its page; no button.
      const row = machineTree(page).getByRole('row').first();
      await expect(row).toHaveAttribute('aria-label', 'Machine Manager');
      await expect(row.getByRole('button')).toHaveCount(0);
      const page2376 = new URL('/?pane=manager', home).href;
      const name = row.getByRole('link', { name: 'Machine Manager', exact: true });
      const icon = row.getByRole('link', { name: "Open the Machine Manager's terminal", exact: true });
      for (const link of [name, icon]) {
        await expect(link).toHaveAttribute('href', page2376);
        await expect(link).toHaveAttribute('target', '_blank');
      }
      // The footer names it without a place, and links to the same page.
      await expect(page.locator('.codev-machine-footer__ask')).toHaveText('To restart or remove a workspace, ask the Machine Manager.');
      await expect(page.locator('.codev-machine-footer__ask').getByRole('link')).toHaveAttribute('href', page2376);
      // The filter finds it by name.
      await page.getByRole('searchbox').fill('manager');
      await expect(machineTree(page).getByRole('row')).toHaveCount(1);
      await page.getByRole('searchbox').fill('');
      await expect(workspaceRow(page, 'two-pane-alpha')).toBeVisible();
      await screenshot(page, `issue-2376-${size.width}-workspaces`);

      const [opened] = await Promise.all([context.waitForEvent('page'), (size === NARROW ? name : icon).click()]);
      await opened.waitForLoadState();
      // A page opened from this one starts at the context's size: shown at the width it was opened from.
      await opened.setViewportSize(size);
      expect(opened.url()).toBe(page2376);
      await expect(managerColumn(opened)).toBeVisible();
      await expect(paneStatus(opened)).toHaveText(LIVE, { timeout: 30_000 });
      await expect(managerColumn(opened).locator('.terminal-container')).toBeVisible();
      await expect(tabsColumn(opened)).toBeHidden();
      await expect(paneSwitch(opened)).toBeHidden();
      await screenshot(opened, `issue-2376-${size.width}-manager-page`);
      await opened.close();
      expect(page.url()).toBe(home);
    }
  });

  test('test 24a, Issue #2376: the page is the tabs alone, as ?pane=tabs and any other value; ?pane=manager the pane alone; ?pane=both the two', async ({ page }) => {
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

    const terminalSockets = () => sockets.urls.filter((u) => new URL(u).pathname.startsWith('/ws/terminal/')).length;
    for (const url of ['/', '/?pane=tabs', '/?pane=everything']) {
      await page.setViewportSize({ width: 1280, height: 800 });
      const opened = terminalSockets();
      await openTower(page, url);
      await expect(tabsColumn(page)).toBeVisible();
      await showMachineViewTab(page, 'Workspaces');
      await expect(workspaceRow(page, 'two-pane-alpha')).toBeVisible({ timeout: 15_000 });
      await expect(managerColumn(page)).toBeHidden();
      await expect(divider(page)).toBeHidden();
      // The tabs take the whole width.
      const frame = (await page.locator('#machine-frame').boundingBox())!;
      expect((await tabsColumn(page).boundingBox())!.width).toBe(frame.width);
      // Shown alone, the tabs do not attach to the Machine Manager's terminal.
      expect(terminalSockets()).toBe(opened);
      await page.setViewportSize(NARROW);
      await expect(paneSwitch(page)).toBeHidden();
      await expect(tabsColumn(page)).toBeVisible();
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await openTower(page, BOTH);
    await expect(managerColumn(page)).toBeVisible();
    await expect(tabsColumn(page)).toBeVisible();
    await expect(divider(page)).toBeVisible();
    await page.setViewportSize(NARROW);
    await expect(paneSwitch(page)).toBeVisible();
  });

  test("Issue #2376 with #2375: a page loaded from another build loads itself again as the page it was, also when the stream's first frame comes before the pane's script has run", async ({ context }) => {
    // `before`: the stream's 'connected' frame is heard before the deferred pane script arrives, so before any
    // pane mounts (a slow bundle, as on a phone through Codev Cloud): the page hands it on as they mount.
    // `after`: the frame comes once the page is drawn, as when Tower comes back on another build.
    const CASES = [
      { url: '/', first: 'before' },
      { url: '/?pane=manager', first: 'before' },
      { url: '/?pane=both', first: 'before' },
      { url: '/', first: 'after' },
      { url: '/?pane=manager', first: 'after' },
    ] as const;
    for (const { url, first } of CASES) {
      // A tab of its own each: a page reloads once per build value, remembered for the tab.
      const page = await context.newPage();
      // The first load says it came from another build than the Tower runs; the reloaded one is as served.
      let rewritten = false;
      await page.route((u) => u.pathname === '/', async (route) => {
        if (route.request().resourceType() !== 'document' || rewritten) return route.fallback();
        rewritten = true;
        const response = await route.fetch();
        const served = await response.text();
        const other = served.replace(/window\.__CODEV_BUILD__ = "[0-9a-f]+";/, 'window.__CODEV_BUILD__ = "0000000000000000";');
        expect(other, 'the Tower writes its build into the page').not.toBe(served);
        await route.fulfill({ response, body: other });
      });
      // What changes something while it runs, as the page's build watch counts it: for the report below.
      await page.addInitScript(() => {
        const inFlight = new Set<string>();
        (window as { __testInFlight?: Set<string> }).__testInFlight = inFlight;
        const original = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
          if (method === 'GET' || method === 'HEAD') return original(input, init);
          const name = `${method} ${String(input instanceof Request ? input.url : input)}`;
          inFlight.add(name);
          const answer = original(input, init);
          answer.then(() => inFlight.delete(name), () => inFlight.delete(name));
          return answer;
        };
      });
      let drawn!: () => void;
      const pageDrawn = new Promise<void>((resolve) => { drawn = resolve; });
      if (first === 'before') {
        // The page logs the frame in the same step that hands it on: the pane's script comes only after it.
        let heard!: () => void;
        const frameHeard = new Promise<void>((resolve) => { heard = resolve; });
        page.on('console', (message) => { if (message.text().startsWith('SSE connected:')) heard(); });
        let late = false;
        await page.route(PANE_SCRIPT_URL, async (route) => {
          if (late) return route.fallback();
          late = true;
          await frameHeard;
          await route.fallback();
        });
        drawn();
      } else {
        let held = false;
        await page.route((u) => u.pathname === '/api/events', async (route) => {
          if (held) return route.fallback();
          held = true;
          await pageDrawn;
          await route.fallback();
        });
      }
      await openTower(page, url);
      await expect(page.locator(url === '/' ? '#machine-view .codev-machine' : '#machine-manager-pane .codev-mm-pane').first()).toBeAttached({ timeout: 15_000 });
      drawn();
      expect(await page.evaluate(() => (window as { __CODEV_BUILD__?: string }).__CODEV_BUILD__)).toBe('0000000000000000');

      // Hidden, the page may reload at once (otherwise after 30 s with no key, tap or scroll).
      const reloaded = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: 30_000 });
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      try {
        await reloaded;
      } catch (err) {
        // Say what held the reload, as the watch reads the page (apps/web/src/lib/buildReload.ts).
        const held = await page.evaluate(() => {
          const shown = (el: Element) => el.getClientRects().length > 0;
          const dialogs = Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]'))
            .filter(shown).map((el) => el.outerHTML.slice(0, 200));
          const boxes = Array.from(document.querySelectorAll<HTMLElement>('textarea, input, [contenteditable]:not([contenteditable="false"])'))
            .filter((box) => {
              if (box.classList.contains('xterm-helper-textarea')) return false;
              const dialog = box.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]');
              if (dialog !== null && !shown(dialog)) return false;
              if (box instanceof HTMLTextAreaElement) return box.value !== '';
              if (box instanceof HTMLInputElement) return !['button', 'checkbox', 'color', 'hidden', 'image', 'radio', 'range', 'reset', 'submit', 'file'].includes(box.type) && box.value !== '';
              return (box.textContent ?? '') !== '';
            }).map((box) => box.outerHTML.slice(0, 200));
          const marked = Array.from(document.querySelectorAll('[data-codev-unsent], .xterm .composition-view.active')).map((el) => el.outerHTML.slice(0, 200));
          const session = Object.fromEntries(Object.keys(sessionStorage).map((key) => [key, sessionStorage.getItem(key)]));
          const inFlight = Array.from((window as { __testInFlight?: Set<string> }).__testInFlight ?? []);
          return { dialogs, boxes, marked, session, inFlight, hidden: document.visibilityState };
        });
        throw new Error(`${(err as Error).message}\nWhat the page held: ${JSON.stringify(held, null, 1)}`);
      }
      await page.waitForLoadState();
      await expect.poll(() => page.evaluate(() => (window as { __CODEV_BUILD__?: string }).__CODEV_BUILD__)).toMatch(/^[0-9a-f]{16}$/);
      expect(await page.evaluate(() => (window as { __CODEV_BUILD__?: string }).__CODEV_BUILD__)).not.toBe('0000000000000000');
      expect(page.url()).toBe(new URL(url, page.url()).href);

      if (url === '/') {
        // Back as the tabs alone, with the Machine Manager the first row of Workspaces.
        await expect(page.locator('#machine-frame')).toHaveAttribute('data-pane', 'tabs');
        await expect(tabsColumn(page)).toBeVisible();
        await expect(managerColumn(page)).toBeHidden();
        await showMachineViewTab(page, 'Workspaces');
        await expect(machineTree(page).getByRole('row').first()).toHaveAttribute('aria-label', 'Machine Manager', { timeout: 15_000 });
      } else if (url === BOTH) {
        // Back as the two panes.
        await expect(page.locator('#machine-frame')).toHaveAttribute('data-pane', 'both');
        await expect(managerColumn(page)).toBeVisible();
        await expect(tabsColumn(page)).toBeVisible();
        await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
      } else {
        // Back as the Machine Manager's page, its terminal attached again.
        await expect(page.locator('#machine-frame')).toHaveAttribute('data-pane', 'manager');
        await expect(managerColumn(page)).toBeVisible();
        await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
        await expect(managerColumn(page).locator('.terminal-container')).toBeVisible();
        await expect(tabsColumn(page)).toBeHidden();
      }
      await page.close();
    }
  });

  test("without the pane's script the left pane says how to reach the Machine Manager, and the Overview shows the escape hatch (R19b)", async ({ page, context }) => {
    await page.route(PANE_SCRIPT_URL, (route) => route.fulfill({ status: 404, body: 'not found' }));
    await openTower(page, BOTH);
    const missing = page.locator('#machine-manager-missing');
    await expect(missing).toBeVisible();
    await expect(missing).toContainText('not built into this Tower');
    await expect(missing).toContainText('afx manager attach');
    await expect(page.locator('.codev-mm-pane')).toHaveCount(0);
    await expectHatch(page, "the pane's script did not load", ['two-pane-alpha', 'two-pane-beta']);

    // A workspace's link opens its dashboard in another browser tab, not inside the page.
    const home = page.url();
    const link = hatch(page).getByRole('link', { name: 'two-pane-alpha', exact: true });
    await expect(link).toHaveAttribute('target', '_blank');
    const [dashboard] = await Promise.all([context.waitForEvent('page'), link.click()]);
    await dashboard.waitForLoadState();
    expect(new URL(dashboard.url()).pathname).toBe(`/workspace/${b64url(WORKSPACES[0])}/`);
    await dashboard.close();
    expect(page.url()).toBe(home);

    // Machine works, and the Overview comes back with the hatch.
    await expectMachineWorks(page);
    await expect(hatch(page)).toBeVisible();
    await screenshot(page, 'pane-missing');
  });

  test("a pane whose updates throw cannot take the page down: the left pane says how to reach the Machine Manager, the Overview shows the escape hatch", async ({ page }) => {
    await page.route(PANE_SCRIPT_URL, (route) => route.fulfill({
      contentType: 'text/javascript',
      body: 'window.codevMachineManagerPane = { mount() {}, update() { throw new Error("test: update failed"); }, '
        + 'machine: { mount() {}, update() { throw new Error("test: machine update failed"); }, nudge() {} } };',
    }));
    await openTower(page, BOTH);
    const missing = page.locator('#machine-manager-missing');
    await expect(missing).toBeVisible();
    await expect(missing).toContainText('test: update failed');
    await expect(missing).toContainText('afx manager attach');
    await expectHatch(page, 'test: machine update failed', ['two-pane-alpha', 'two-pane-beta']);
    await expectMachineWorks(page);
    await expect(page.getByText(/Failed to refresh/)).toHaveCount(0);
  });
});

/**
 * The right pane, whatever the left shows: the Overview is drawn (saying no workspace is running, if none
 * is), Workspaces lists the running workspaces in its tree, the Machine tab reads the machine, and the
 * Overview comes back.
 */
async function expectRightPaneWorks(page: Page, running: string[]): Promise<void> {
  await showMachineViewTab(page, 'Overview');
  await expect(hatch(page)).toBeHidden();
  if (running.length === 0) {
    await expect(page.locator('#machine-tab-panel-overview').getByText('No workspace is running.', { exact: true })).toBeVisible({ timeout: 15_000 });
  }
  await showMachineViewTab(page, 'Workspaces');
  if (running.length === 0) {
    await expect(page.getByText(/^No workspace is running\. To start one/)).toBeVisible({ timeout: 15_000 });
  }
  for (const name of running) await expect(workspaceRow(page, name)).toBeVisible({ timeout: 15_000 });
  await expectMachineWorks(page);
}

/** The Machine tab reads the machine, and the Overview comes back. */
async function expectMachineWorks(page: Page): Promise<void> {
  await showMachineViewTab(page, 'Machine');
  await expect(page.getByRole('tabpanel', { name: 'Machine' }).getByRole('heading', { name: 'Disks' })).toBeVisible();
  await showMachineViewTab(page, 'Overview');
  await expect(page.getByRole('tabpanel', { name: 'Overview' })).toBeVisible();
}

/**
 * The escape hatch (R19b) on the Overview in place of the view: why, each running workspace a link,
 * and no tree; Decisions and Workspaces say why, and that the Overview lists the workspaces.
 */
async function expectHatch(page: Page, reason: string, running: string[]): Promise<void> {
  for (const [name, id] of [['Attention', 'decisions'], ['Workspaces', 'workspaces']] as const) {
    await showMachineViewTab(page, name);
    await expect(page.locator(`#machine-tab-panel-${id} .machine-hatch-elsewhere`)).toHaveText(`The Machine view could not be shown: ${reason}. Overview lists the workspaces.`);
  }
  await showMachineViewTab(page, 'Overview');
  await expect(hatch(page)).toBeVisible();
  await expect(page.locator('#machine-hatch-reason')).toHaveText(`The Machine view could not be shown: ${reason}`);
  for (const id of ['machine-view', 'machine-decisions-view', 'machine-workspaces-view']) await expect(page.locator(`#${id}`)).toBeHidden();
  await expect(machineTree(page)).toHaveCount(0);
  for (const name of running) {
    await expect(hatch(page).getByRole('link', { name, exact: true })).toBeVisible({ timeout: 15_000 });
  }
}
