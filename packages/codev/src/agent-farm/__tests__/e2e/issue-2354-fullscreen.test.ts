/**
 * Issue #2354: the dashboard's fullscreen page (`?tab=<id>&fullscreen=1`) on a real Tower, through the
 * Codev Cloud prefix stand-in, on a phone and on a desktop. Run only by
 * `playwright.conversation.config.ts`, on its main Tower, whose architects are an echo stub Tower
 * identifies as Claude Code.
 *
 *   - an architect's tab is drawn as in the other layouts: its terminal, and the Conversation control
 *     that flips it to its conversation and back;
 *   - `view=conversation` opens it on its conversation and writes nothing this browser remembers; with
 *     the setting off it opens on its terminal, and says nothing, and (Issue #2371) on its conversation
 *     once the setting is turned on, with no reload;
 *   - a shell is a bare terminal, with `view=conversation` as without;
 *   - only the tab's own terminal is connected, once: nothing is mounted before the tab is selected;
 *   - Issue #2357: reloaded, even on a slow first load, it draws the same tab again, its terminal
 *     connected once, with `tab=` and `view=conversation` still in its address; a page whose address
 *     names no open tab, or whose tab closes while it is open, says so in one line.
 *
 * `FULLSCREEN_2354_SCREENSHOTS=<dir>` also takes the pictures for the review there.
 *
 * Run (build first):
 *   TOWER_TEST_PORT=<free port> npx playwright test --config playwright.conversation.config.ts issue-2354
 */

import path from 'node:path';
import { expect, test, type Browser, type Locator } from '@playwright/test';
import { prompt, resetFixtures } from '../../../../../../apps/web/__tests__/conversation/fixtures.js';
import { DESKTOP, PHONE, type PaneTab, type Place, type Viewport } from '../../../../../../apps/web/playwright/conversation/driver.js';
import { expectConversation, expectTerminal } from '../../../../../../apps/web/playwright/conversation/view.scenarios.js';
import { STORAGE_PREFIX } from '../../../../../../apps/web/src/conversation/storage.js';
import { peersDirs } from './peers-isolation.js';
import { CONVERSATION_RUN_ROOT } from './conversation-teardown.js';
import { conversationTowers } from './conversation-towers.js';
import { expectClean, mark, siteFor } from './conversation-suite.js';
import { STAND_IN_TOWERS, TowerPaneDriver, type ConversationSite } from './conversation-tower-driver.js';

let MAIN: ConversationSite;

test.beforeAll(async () => {
  const { dirs } = peersDirs(process.env, CONVERSATION_RUN_ROOT);
  MAIN = await siteFor(conversationTowers(dirs, Number(process.env.TOWER_TEST_PORT)).main);
});

test.afterAll(async () => {
  await MAIN?.standIn.close();
});

const HERE: Place = { tower: STAND_IN_TOWERS.main, workspace: 'fullscreen' };
const SAID = 'The architect is asked';
const ARCHITECT: PaneTab = { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt(SAID)] };
const SHELL: PaneTab = { id: 'shell', harness: null, kind: 'shell', pane: 'right' };

async function run(browser: Browser, viewport: Viewport, scenario: (driver: TowerPaneDriver) => Promise<void>): Promise<void> {
  const from = mark(MAIN);
  const driver = await TowerPaneDriver.create(browser, viewport, MAIN);
  try {
    await scenario(driver);
    await expectClean(MAIN, from, driver.contexts);
  } finally {
    await driver.closeAll();
  }
}

function conversationControl(page: Locator): Locator {
  return page.getByRole('button', { name: 'Conversation view', exact: true });
}

async function press(driver: TowerPaneDriver, button: Locator): Promise<void> {
  if (driver.viewport.touch) await button.tap();
  else await button.click();
}

/** Only `id`'s terminal was connected, and once: no other tab's terminal was mounted on the way. */
async function expectOnlyConnected(driver: TowerPaneDriver, id: string, others: readonly string[]): Promise<void> {
  expect((await driver.terminalTraffic(id)).connections, `${id}'s connections`).toBe(1);
  for (const other of others) expect((await driver.terminalTraffic(other)).connections, `${other}'s connections`).toBe(0);
}

/** The per-tab views this browser remembers (R2.5): the keys `view=conversation` must not write. */
async function remembered(driver: TowerPaneDriver): Promise<string[]> {
  return await driver.page.evaluate(prefix => Object.keys(window.localStorage).filter(key => key.startsWith(prefix)).sort(), `${STORAGE_PREFIX}tab:`);
}

/** Issue #2357: the one line a fullscreen page shows when its address names no open tab. */
const NO_OPEN_TAB = 'This address names no open tab.';

/**
 * Issue #2357: whether the page has drawn the line at any moment since this was called, on this load or
 * any later one, even for a single frame on its way to its tab.
 */
async function watchForTheLine(driver: TowerPaneDriver): Promise<() => Promise<boolean>> {
  await driver.page.addInitScript(line => {
    const page = window as unknown as { lineDrawn?: boolean };
    page.lineDrawn = false;
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) if (node.textContent?.includes(line)) page.lineDrawn = true;
    }).observe(document, { childList: true, subtree: true });
  }, NO_OPEN_TAB);
  return async () => await driver.page.evaluate(() => (window as unknown as { lineDrawn?: boolean }).lineDrawn === true);
}

async function picture(driver: TowerPaneDriver, name: string): Promise<void> {
  const folder = process.env.FULLSCREEN_2354_SCREENSHOTS;
  if (!folder) return;
  await driver.page.waitForTimeout(300);
  await driver.page.screenshot({ path: path.join(folder, `${name}-${driver.viewport.touch ? 'phone' : 'desktop'}-${driver.viewport.width}.png`) });
}

for (const viewport of [PHONE, DESKTOP]) {
  test.describe(`Issue #2354: the fullscreen page (${viewport.name})`, () => {
    test('an architect\'s tab carries the Conversation control, which flips it to its conversation and back', async ({ browser }) => {
      await run(browser, viewport, async driver => {
        resetFixtures();
        await driver.setSetting('on');
        await driver.openFullscreen([ARCHITECT, SHELL], 'architect', '', HERE);
        const page = driver.page.locator('.fullscreen-terminal');
        await expect(page.locator('.agent-pane')).toBeVisible();
        await expect(driver.page.locator('.app, .mobile-layout, .split-left')).toHaveCount(0);
        const icon = conversationControl(page);
        await expect(icon).toBeVisible();
        await expectTerminal(page);
        await driver.writeTerminal('architect', 'The architect at its terminal\r');
        await expect.poll(() => driver.terminalScreen('architect')).toContain('The architect at its terminal');
        await picture(driver, 'a-architect-terminal');

        await press(driver, icon);
        await expectConversation(page);
        await expect(page.getByText(SAID)).toBeVisible();
        await picture(driver, 'a-architect-flipped');
        await press(driver, icon);
        await expectTerminal(page);
        await expectOnlyConnected(driver, 'architect', ['shell']);
      });
    });

    test('view=conversation opens it on its conversation and writes nothing the browser remembers; with the setting off, on its terminal', async ({ browser }) => {
      await run(browser, viewport, async driver => {
        resetFixtures();
        await driver.setSetting('on');
        await driver.openFullscreen([ARCHITECT, SHELL], 'architect', '&view=conversation', HERE);
        const page = driver.page.locator('.fullscreen-terminal');
        await expectConversation(page);
        await expect(page.getByText(SAID)).toBeVisible();
        await expect(conversationControl(page)).toHaveAttribute('aria-pressed', 'true');
        expect(await remembered(driver)).toEqual([]);
        await picture(driver, 'b-view-conversation');
        await expectOnlyConnected(driver, 'architect', ['shell']);

        // The same address opened again, with the setting off.
        await driver.setSetting('off');
        await driver.openFullscreen([ARCHITECT, SHELL], 'architect', '&view=conversation', HERE);
        await expect(page.locator('.agent-pane')).toBeVisible();
        await expectTerminal(page);
        await expect(page.locator('.cv-view, .agent-pane-banner, [role="alert"]')).toHaveCount(0);
        await expect(page.locator('.conversation-control-mark')).toHaveCount(0);
        expect(await remembered(driver)).toEqual([]);
        if (process.env.FULLSCREEN_2354_SCREENSHOTS) {
          await driver.writeTerminal('architect', 'Opened with view=conversation, the setting off\r');
          await expect.poll(() => driver.terminalScreen('architect')).toContain('the setting off');
          await picture(driver, 'b-view-conversation-setting-off');
        }
      });
    });

    test('Issue #2371: view=conversation opened with the setting off shows the conversation once the setting is turned on, with no reload', async ({ browser }) => {
      await run(browser, viewport, async driver => {
        resetFixtures();
        await driver.setSetting('off');
        // The page's event stream, which carries the setting's change: Tower holds a client before it
        // answers, so once answered, the change reaches the page.
        let listening = false;
        driver.page.on('response', response => {
          if (new URL(response.url()).pathname.endsWith('/api/events') && response.ok()) listening = true;
        });
        await driver.openFullscreen([ARCHITECT, SHELL], 'architect', '&view=conversation', HERE);
        const page = driver.page.locator('.fullscreen-terminal');
        await expect(page.locator('.agent-pane')).toBeVisible();
        await expectTerminal(page);
        await expect(page.locator('.cv-view')).toHaveCount(0);
        await expect.poll(() => listening, 'the page\'s event stream answered').toBe(true);
        // Lost on a reload.
        await driver.page.evaluate(() => { (window as unknown as { sameLoad?: boolean }).sameLoad = true; });

        await driver.setSetting('on');
        await expectConversation(page);
        await expect(page.getByText(SAID)).toBeVisible();
        await expect(conversationControl(page)).toHaveAttribute('aria-pressed', 'true');
        expect(await driver.page.evaluate(() => (window as unknown as { sameLoad?: boolean }).sameLoad), 'the same load').toBe(true);
        expect(await remembered(driver)).toEqual([]);
        await expectOnlyConnected(driver, 'architect', ['shell']);
      });
    });

    test('a shell is a bare terminal, with view=conversation as without', async ({ browser }) => {
      await run(browser, viewport, async driver => {
        resetFixtures();
        await driver.setSetting('on');
        for (const extra of ['', '&view=conversation']) {
          await driver.openFullscreen([ARCHITECT, SHELL], 'shell', extra, HERE);
          const page = driver.page.locator('.fullscreen-terminal');
          await expect(page.locator('.xterm')).toBeVisible();
          await expect(page.locator('.agent-pane, .cv-view')).toHaveCount(0);
          await expect(conversationControl(page)).toHaveCount(0);
          await expectOnlyConnected(driver, 'shell', ['architect']);
          expect(await remembered(driver)).toEqual([]);
          if (extra === '' && process.env.FULLSCREEN_2354_SCREENSHOTS) {
            // A plain prompt for the picture: the shell's own names the machine and the folder.
            await driver.writeTerminal('shell', "PS1='$ ' PROMPT='$ '; clear\r");
            await driver.writeTerminal('shell', 'echo A shell at its terminal\r');
            await expect.poll(() => driver.terminalScreen('shell')).toContain('A shell at its terminal');
            await picture(driver, 'c-shell');
          }
        }
      });
    });

    test('Issue #2357: reloaded on a slow first load, it draws the same tab again, its terminal connected once, with tab= and view=conversation still in its address', async ({ browser }) => {
      await run(browser, viewport, async driver => {
        resetFixtures();
        await driver.setSetting('on');
        // Watches every load of this page; read after each reload, it speaks for that load.
        const lineDrawn = await watchForTheLine(driver);
        for (const extra of ['', '&view=conversation']) {
          await driver.openFullscreen([ARCHITECT, SHELL], 'architect', extra, HERE);
          const page = driver.page.locator('.fullscreen-terminal');
          const address = new URL(driver.page.url()).search;
          expect(address).toBe(`?tab=architect&fullscreen=1${extra}`);
          const said = `Before the reload${extra === '' ? '' : ', on its conversation'}`;
          await driver.writeTerminal('architect', `${said}\r`);
          await expect.poll(() => driver.terminalScreen('architect')).toContain(said);

          // The dashboard's state comes a second and a half late: the line must not show on the way.
          await driver.page.route('**/api/state', async route => {
            await new Promise(resolve => setTimeout(resolve, 1500));
            await route.continue().catch(() => undefined);
          });
          await driver.reloadFullscreen('architect');
          await driver.page.unroute('**/api/state');

          await expect(page.locator('.agent-pane')).toBeVisible();
          if (extra === '') {
            await expectTerminal(page);
            await expect(page.locator('.xterm-screen')).toBeVisible();
            await picture(driver, 'd-reloaded');
          } else {
            await expectConversation(page);
            await expect(page.getByText(SAID)).toBeVisible();
            await expect(conversationControl(page)).toHaveAttribute('aria-pressed', 'true');
            expect(await remembered(driver)).toEqual([]);
          }
          expect(new URL(driver.page.url()).search).toBe(address);
          expect(await lineDrawn()).toBe(false);
          await expectOnlyConnected(driver, 'architect', ['shell']);
        }
      });
    });

    test('Issue #2357: a page whose address names no open tab, or whose tab closes while it is open, says so in one line', async ({ browser }) => {
      await run(browser, viewport, async driver => {
        resetFixtures();
        await driver.setSetting('on');
        await driver.openFullscreen([ARCHITECT, SHELL], 'shell', '', HERE);
        const page = driver.page.locator('.fullscreen-terminal');
        await expect(page.locator('.xterm')).toBeVisible();

        // Its tab closed elsewhere (as the dashboard's close button does): the page does not move on.
        const workspace = driver.workspaceOf('shell');
        const shell = (await workspace.state()).utils?.find(util => util.terminalId === driver.terminalIdOf('shell'));
        expect(shell, 'the shell on Tower').toBeDefined();
        const closed = await driver.calls.fetch('DELETE', `/workspace/${workspace.enc}/api/tabs/${encodeURIComponent(shell!.id)}`);
        expect(closed.ok, `closing the shell: ${closed.status}`).toBe(true);
        await expect(page).toHaveText(NO_OPEN_TAB, { timeout: 15_000 });
        await expect(page.locator('.xterm, .agent-pane')).toHaveCount(0);

        // An address naming no tab Tower has: the line, and no terminal connected.
        const nowhere = new URL(driver.page.url());
        nowhere.searchParams.set('tab', 'no-such-tab');
        await driver.page.goto(nowhere.toString());
        await expect(page).toHaveText(NO_OPEN_TAB);
        expect(new URL(driver.page.url()).searchParams.get('tab')).toBe('no-such-tab');
        await picture(driver, 'e-no-open-tab');
        await driver.page.waitForTimeout(500);
        expect((await driver.terminalTraffic('architect')).connections, 'the architect\'s connections').toBe(0);
      });
    });
  });
}
