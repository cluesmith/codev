/**
 * What an `InputDriver` does to the person's device rather than to the Tower (Spec 2141): its storage,
 * the page hidden and shown, the on-screen keyboard, and the files a person picks, pastes and drops
 * (Spec 2337). One copy for the stub Tower's driver
 * (`fixture-driver.ts`) and the real Tower's (`packages/codev/…/e2e/conversation-input-driver.ts`).
 */

import type { Locator, Page } from '@playwright/test';
import type { InputFile } from './driver.js';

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

/** Press `button`, which opens the device's file picker, and choose `files` in it (Spec 2337 R3.2). */
export async function chooseFiles(page: Page, button: Locator, files: readonly InputFile[], touch: boolean): Promise<void> {
  const opened = page.waitForEvent('filechooser');
  if (touch) await button.tap();
  else await button.click();
  const chooser = await opened;
  if (!chooser.isMultiple()) throw new Error('the picker takes one file at a time');
  await chooser.setFiles([...files]);
}

/** What crosses into the page: a file's bytes as base64. */
function carried(files: readonly InputFile[]): Array<{ name: string; type: string; base64: string }> {
  return files.map(file => ({ name: file.name, type: file.mimeType, base64: file.buffer.toString('base64') }));
}

/**
 * Paste `files` into the focused `box`, with `text` beside them when given (Spec 2337 R3.1): the `paste`
 * event a browser raises, since only Chromium lets a test fill the clipboard it pastes from (the scenario
 * that does is Chromium's alone). Its data is set on the event: Firefox ignores `clipboardData` given to the
 * constructor and hands the page an empty one (Mozilla bug 2027025).
 */
export async function pasteFiles(box: Locator, files: readonly InputFile[], text?: string): Promise<void> {
  await box.focus();
  await box.evaluate((element, { items, plain }) => {
    const data = new DataTransfer();
    if (plain !== null) data.items.add(plain, 'text/plain');
    for (const { name, type, base64 } of items) {
      data.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], name, { type }));
    }
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    if (event.clipboardData?.files.length !== items.length) throw new Error('the paste event does not carry its files');
    element.dispatchEvent(event);
  }, { items: carried(files), plain: text ?? null });
}

/**
 * Drop `files` on `box` (Spec 2337 R3.3): the `dragover` a browser raises first, which the page must take
 * for a drop to follow, then the `drop`.
 */
export async function dropFiles(box: Locator, files: readonly InputFile[]): Promise<void> {
  const taken = await box.evaluate((element, items) => {
    const data = new DataTransfer();
    for (const { name, type, base64 } of items) {
      data.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], name, { type }));
    }
    const over = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
    element.dispatchEvent(over);
    if (!over.defaultPrevented) return false;
    element.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    return true;
  }, carried(files));
  if (!taken) throw new Error('the box does not take a drag of files, so a browser would drop none on it');
}
