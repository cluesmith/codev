import { test, expect, type Page } from '@playwright/test';

/**
 * Issue #2119, in Chromium against the real xterm.js and the real Terminal
 * component, at desktop and phone sizes. The PTY is the fixture's fake socket
 * (fixture/terminal.tsx).
 *
 * - The replay is painted when Tower's `replay-complete` frame arrives, not
 *   after the 500 ms fallback timer; without the frame, the timer still paints.
 * - Keys typed while the socket is closed are dropped and counted on screen,
 *   the count clears at the next delivered key, and nothing typed while
 *   disconnected is sent later. Nothing is stored on the device.
 *
 * The jsdom counterparts are __tests__/Terminal.replay-complete.test.tsx and
 * __tests__/Terminal.dropped-keys.test.tsx.
 */

interface Pty {
  frames: string[];
  delivered: { at: number; text: string }[];
  writes: { at: number; text: string }[];
}

const pty = (page: Page): Promise<Pty> => page.evaluate(() => (window as unknown as { __pty: Pty }).__pty);

/** From the replay reaching the Terminal to the Terminal writing it into xterm, in ms. */
async function replayHeldFor(page: Page): Promise<number> {
  await page.waitForFunction(() => (window as unknown as { __pty: Pty }).__pty.writes.some((w) => w.text.includes('$ ')));
  const { delivered, writes } = await pty(page);
  return writes.find((w) => w.text.includes('$ '))!.at - delivered[0].at;
}

const notice = (page: Page) => page.locator('.terminal-dropped-keys');

/** What the page keeps on the device: Web Storage keys and IndexedDB databases. */
const stored = (page: Page) => page.evaluate(async () => ({
  local: Object.keys(localStorage),
  session: Object.keys(sessionStorage),
  indexedDb: (await indexedDB.databases()).map((db) => db.name),
}));

const devices = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
};

for (const [device, use] of Object.entries(devices)) {
  test.describe(device, () => {
    test.use(use);

    test('paints the replay when replay-complete arrives, without waiting on the timer', async ({ page }) => {
      await page.goto('/playwright/fixture/terminal.html?replay=complete');
      // Measured ~10-120 ms; the bound leaves room for a slow runner and stays well under the 500 ms timer.
      expect(await replayHeldFor(page)).toBeLessThan(350);
    });

    test('paints the replay after the fallback timer when the frame never comes (older Tower)', async ({ page }) => {
      await page.goto('/playwright/fixture/terminal.html');
      expect(await replayHeldFor(page)).toBeGreaterThanOrEqual(490);
    });

    test('says how many keys were dropped while disconnected, and never sends them', async ({ page }) => {
      await page.goto('/playwright/fixture/terminal.html?replay=complete');
      await page.waitForSelector('.terminal-status-connected');
      await replayHeldFor(page);
      const storedBefore = await stored(page);
      const textarea = page.locator('.xterm-helper-textarea');
      await textarea.focus();

      await page.evaluate(() => (window as unknown as { __ptyDrop: (ms: number) => void }).__ptyDrop(2500));
      await expect(page.locator('.terminal-status-reconnecting')).toBeVisible();

      await page.keyboard.type('yes');
      await page.keyboard.press('Enter');
      let dropped = 4;
      if (device === 'phone') {
        // The phone's virtual Esc, and a soft-keyboard edit through the IME bridge.
        await page.getByRole('button', { name: 'Esc' }).dispatchEvent('pointerdown');
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 229, key: 'Unidentified' });
        await cdp.send('Input.insertText', { text: 'n' });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 229, key: 'Unidentified' });
        dropped += 2;
      }
      await expect(notice(page)).toHaveText(`${dropped} keys not sent: disconnected`);
      await expect(notice(page)).toBeInViewport();

      // Reconnected: the keys were not sent then either, and the count stays until a key gets through.
      await page.waitForSelector('.terminal-status-connected', { timeout: 15000 });
      await page.waitForTimeout(300);
      await expect(notice(page)).toHaveText(`${dropped} keys not sent: disconnected`);
      expect((await pty(page)).frames).toEqual([]);

      await textarea.focus();
      await page.keyboard.type('k');
      await expect(notice(page)).toHaveCount(0);
      await page.waitForTimeout(300);
      expect((await pty(page)).frames).toEqual(['k']);
      expect(await stored(page)).toEqual(storedBefore);
    });
  });
}
