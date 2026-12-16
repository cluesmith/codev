import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { prompt, resetFixtures } from '../__tests__/conversation/fixtures.js';
import { PHONE, type Viewport } from './conversation/driver.js';
import { FixturePaneDriver } from './conversation/fixture-driver.js';
import { expectConversation, expectTerminal } from './conversation/view.scenarios.js';

/**
 * Issue #2404: a pane whose setting comes from a store made without a write, against the stub Tower's
 * pane fixture. On, the icon flips the tab there and back, and a long press, a right-click or a key opens
 * nothing; turned off elsewhere, there is no control. Only reads go to the setting's route. With
 * `CONVERSATION_SCREENSHOTS=<dir>`, a picture of each.
 */
const dir = process.env.CONVERSATION_SCREENSHOTS;
const DESKTOP_1440: Viewport = { name: 'desktop 1440×900', width: 1440, height: 900, touch: false };

async function shot(page: Page, viewport: Viewport, name: string): Promise<void> {
  if (dir === undefined || dir === '') return;
  await page.screenshot({ path: path.join(dir, `${name}-${viewport.touch ? 'phone' : 'desktop'}-${viewport.width}.png`) });
}

/** A finger held past the long press (a real touch, in Chromium), or the mouse held. */
async function longPress(page: Page, viewport: Viewport, x: number, y: number): Promise<void> {
  if (viewport.touch) {
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(800);
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
    return;
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
}

for (const viewport of [PHONE, DESKTOP_1440]) {
  test(`Issue #2404: a pane on a setting that can be read and not changed (${viewport.name})`, async ({ browser }) => {
    resetFixtures();
    const driver = await FixturePaneDriver.create(browser, viewport);
    try {
      const { page } = driver;
      await page.context().addInitScript(() => window.localStorage.setItem('codev.fixture.settingReadOnly', '1'));
      await driver.setSetting('on');
      await driver.openPage([{ id: 'builder', harness: 'claude', pane: 'left', entries: [prompt('The builder is asked')] }]);
      const tab = driver.tab('builder');
      const icon = tab.getByRole('button', { name: 'Conversation view', exact: true });
      const panel = tab.locator('.conversation-control-panel');

      // On: the icon, which announces no panel, flips the tab there and back.
      await expect(icon).toHaveAttribute('title', 'Show the conversation');
      for (const attribute of ['aria-expanded', 'aria-controls', 'aria-keyshortcuts']) await expect(icon).not.toHaveAttribute(attribute);
      // Settled: the pane laid out, the fonts in.
      await page.waitForTimeout(300);
      const box = (await icon.boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const click = () => (viewport.touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
      await click();
      await expectConversation(tab);
      await expect(icon).toHaveAttribute('title', 'Show the terminal');
      await click();
      await expectTerminal(tab);

      // Held, right-clicked, or asked by the keyboard: nothing opens, and nothing flips.
      await longPress(page, viewport, x, y);
      await page.waitForTimeout(200);
      await expect(panel).toHaveCount(0);
      await expectTerminal(tab);
      if (!viewport.touch) {
        await icon.click({ button: 'right' });
        await icon.focus();
        await page.keyboard.press('Shift+F10');
        await page.keyboard.press('ArrowDown');
        await expect(panel).toHaveCount(0);
        await expectTerminal(tab);
      }
      await shot(page, viewport, '1-read-only-on');

      // Turned off elsewhere: the control goes, and the terminal stays; so after a reload.
      await driver.setSetting('off');
      await expect(icon).toHaveCount(0);
      await expectTerminal(tab);
      const read = page.waitForResponse(response => response.url().includes('/api/conversation-view/setting'));
      await driver.reload();
      await read;
      await page.waitForTimeout(200);
      await expect(tab.locator('.agent-pane')).toBeVisible();
      await expect(icon).toHaveCount(0);
      await shot(page, viewport, '2-read-only-off');

      const toSetting = driver.requests.filter(request => request.includes('/api/conversation-view/setting'));
      expect(toSetting.length).toBeGreaterThan(0);
      expect(toSetting.filter(request => !request.startsWith('GET '))).toEqual([]);
    } finally {
      await driver.close();
    }
  });
}
