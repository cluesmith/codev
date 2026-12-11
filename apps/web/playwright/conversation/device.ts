/**
 * What an `InputDriver` does to the person's device rather than to the Tower (Spec 2141): its storage,
 * the page hidden and shown, the on-screen keyboard. One copy for the stub Tower's driver
 * (`fixture-driver.ts`) and the real Tower's (`packages/codev/…/e2e/conversation-input-driver.ts`).
 */

import type { Page } from '@playwright/test';

/** Every key and value in the page's storage. */
export async function deviceStorage(page: Page): Promise<{ [key: string]: string }> {
  return await page.evaluate(() => {
    const items: { [key: string]: string } = {};
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)!;
      items[key] = window.localStorage.getItem(key)!;
    }
    return items;
  });
}

/** Keys written into the page's storage by something else: another feature, another tab. */
export async function putDeviceStorage(page: Page, items: { [key: string]: string }): Promise<void> {
  await page.evaluate(entries => {
    for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value);
  }, items);
}

/**
 * The page's storage stops keeping anything new: `full` (every unit the browser will take, taken by
 * other keys) or `refused` (every access throws, as where the person blocked site data).
 */
export async function breakStorage(page: Page, how: 'full' | 'refused'): Promise<void> {
  if (how === 'refused') {
    await page.evaluate(() => {
      const refuse = () => {
        throw new DOMException('The person blocked this site\'s data', 'SecurityError');
      };
      Storage.prototype.getItem = refuse;
      Storage.prototype.setItem = refuse;
      Storage.prototype.removeItem = refuse;
    });
    return;
  }
  // Real storage, filled: the biggest values it takes, then smaller, down to one character.
  await page.evaluate(() => {
    let index = 0;
    for (let size = 1 << 20; size >= 1;) {
      try {
        window.localStorage.setItem(`filler-${index}`, 'x'.repeat(size));
        index += 1;
      } catch {
        size = Math.floor(size / 2);
      }
    }
  });
}

/** The page is hidden, then shown again. */
export async function hideAndShow(page: Page): Promise<void> {
  await page.evaluate(() => {
    const set = (hidden: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    set(true);
    set(false);
  });
}

/** The on-screen keyboard covers `px` of the page's bottom: the visual viewport shrinks. */
export async function coverBottom(page: Page, px: number): Promise<void> {
  await page.evaluate(covered => {
    const viewport = window.visualViewport;
    if (!viewport) throw new Error('this browser has no visualViewport');
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => window.innerHeight - covered });
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, get: () => 0 });
    viewport.dispatchEvent(new Event('resize'));
  }, px);
}
