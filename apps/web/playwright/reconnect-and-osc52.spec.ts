import { test, expect, type Page } from '@playwright/test';

/**
 * In Chromium against the real xterm.js and the real Terminal component, over
 * the fixture's fake PTY socket (fixture/terminal.tsx).
 *
 * - Issue #2123: a reconnect on a session with no newline yet gets the whole
 *   screen back (no `resume`), and the Terminal clears its screen before
 *   painting it, so the prompt line shows once, not twice.
 * - Issue #2149: an OSC 52 clipboard write from the program reaches the
 *   browser's clipboard with a "Copied" note; a read request is never
 *   answered; a write from a background tab, one over 1 MiB, or one holding a
 *   control character is dropped whole and the clipboard keeps what it had; a
 *   refused write says how to select with the browser.
 * - Issue #2203: while the program tracks the mouse, the toolbar shows no
 *   "<key>-drag to select" hint.
 *
 * The jsdom counterparts are __tests__/Terminal.replay-complete.test.tsx,
 * __tests__/Terminal.osc52.test.tsx and __tests__/osc52.test.ts. Screenshots go
 * to SCREENSHOT_DIR when it is set.
 */

interface Pty {
  frames: string[];
  writes: { at: number; text: string }[];
}
type Win = Window & { __pty: Pty; __ptyWrite: (text: string) => void; __ptyDrop: (ms: number) => void; __term: { buffer: { active: { length: number; getLine: (i: number) => { translateToString: (trim: boolean) => string } | undefined } } } };

/** The terminal's rows that hold anything, as xterm has them. */
const rows = (page: Page) => page.evaluate(() => {
  const buffer = (window as unknown as Win).__term.buffer.active;
  const out: string[] = [];
  for (let i = 0; i < buffer.length; i++) out.push(buffer.getLine(i)?.translateToString(true) ?? '');
  return out.filter((line) => line.trim() !== '');
});

async function shot(page: Page, name: string) {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${name}.png` });
}

async function openTerminal(page: Page) {
  await page.goto('/playwright/fixture/terminal.html?replay=complete');
  await page.waitForSelector('.terminal-status-connected');
  await page.locator('.xterm-helper-textarea').focus();
}

test.use({ viewport: { width: 900, height: 420 } });

test('#2123: a reconnect before the first newline paints the prompt line once', async ({ page }) => {
  await openTerminal(page);
  await page.keyboard.type('pack my bo');
  await expect.poll(() => rows(page)).toEqual(['$ pack my bo']);

  await page.evaluate(() => (window as unknown as Win).__ptyDrop(300));
  await expect(page.locator('.terminal-status-reconnecting')).toBeVisible();
  await expect(page.locator('.terminal-status-connected')).toBeVisible({ timeout: 10_000 });
  // The reconnect's replay (the whole screen so far) has been written into xterm.
  await page.waitForFunction(() => (window as unknown as Win).__pty.writes.some((w) => w.text === '$ pack my bo'));
  expect(await rows(page)).toEqual(['$ pack my bo']);
  await shot(page, 'bugfix-2123-reconnect');

  // Typing goes on from the same line.
  await page.keyboard.type('x');
  await expect.poll(() => rows(page)).toEqual(['$ pack my box']);
});

test.describe('#2149: OSC 52 clipboard writes', () => {
  const osc52 = (page: Page, payload: string) => page.evaluate((p) => (window as unknown as Win).__ptyWrite(`\x1b]52;c;${p}\x07`), payload);

  test('a write from the program lands on the clipboard, and says Copied', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openTerminal(page);
    await osc52(page, Buffer.from('selected by the program — ünïcode').toString('base64'));
    await expect(page.locator('.terminal-clipboard-note')).toHaveText('Copied');
    await shot(page, 'bugfix-2149-copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('selected by the program — ünïcode');
  });

  test('a read request is never answered', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openTerminal(page);
    await page.evaluate(() => navigator.clipboard.writeText('the person\'s own clipboard'));
    const sentBefore = (await page.evaluate(() => (window as unknown as Win).__pty.frames)).length;
    await osc52(page, '?');
    await page.waitForTimeout(500);
    const sent = (await page.evaluate(() => (window as unknown as Win).__pty.frames)).slice(sentBefore);
    expect(sent.join('')).not.toContain('52;');
    expect(await page.locator('.terminal-clipboard-note').count()).toBe(0);
  });

  const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
  const own = 'the person\'s own clipboard';

  test('a write from a terminal in a background tab is dropped, and not written when the tab is shown again', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openTerminal(page);
    await page.evaluate((text) => navigator.clipboard.writeText(text), own);
    // As the dashboard does with a background tab: still mounted, under display: none.
    await page.evaluate(() => { document.getElementById('root')!.style.display = 'none'; });
    await osc52(page, Buffer.from('from the background').toString('base64'));
    await page.waitForTimeout(500);
    await page.evaluate(() => { document.getElementById('root')!.style.display = ''; });
    await page.locator('.xterm-helper-textarea').focus();
    await page.waitForTimeout(500);
    expect(await clipboard(page)).toBe(own);
    await expect(page.locator('.terminal-clipboard-note')).toHaveCount(0);
  });

  test('a write over 1 MiB is dropped whole, with a note; the clipboard keeps what it had', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openTerminal(page);
    await page.evaluate((text) => navigator.clipboard.writeText(text), own);
    await osc52(page, Buffer.from('a'.repeat(1024 * 1024 + 1)).toString('base64'));
    await expect(page.locator('.terminal-clipboard-note')).toHaveText('Not copied: the selection is larger than 1 MiB');
    expect(await clipboard(page)).toBe(own);
  });

  test('a write holding a control character is dropped whole, with a note: plain text only', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openTerminal(page);
    await page.evaluate((text) => navigator.clipboard.writeText(text), own);
    // The end of a bracketed paste, then a command: pasted into a terminal, it would run.
    await osc52(page, Buffer.from('ls\x1b[201~echo pwned\r').toString('base64'));
    await expect(page.locator('.terminal-clipboard-note')).toHaveText('Not copied: the selection holds control characters');
    await shot(page, 'bugfix-2149-control-characters');
    expect(await clipboard(page)).toBe(own);
  });

  test('a write the browser refuses says how to select with the browser instead', async ({ page }) => {
    // Stands in for a refusal (no gesture, no permission): Chromium's own refusal depends on focus timing.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')) },
      });
    });
    await openTerminal(page);
    await osc52(page, Buffer.from('x').toString('base64'));
    await expect(page.locator('.terminal-clipboard-note')).toHaveText(/^Could not copy: hold (Shift|Option) and drag to select with the browser instead$/);
    await shot(page, 'bugfix-2149-refused');
  });

  test('#2203: while the program tracks the mouse, the toolbar shows no select hint', async ({ page }) => {
    await openTerminal(page);
    await page.evaluate(() => (window as unknown as Win).__ptyWrite('\x1b[?1002h'));
    // xterm has parsed the write and is tracking the mouse (its own class on the screen).
    await expect(page.locator('.xterm.enable-mouse-events')).toHaveCount(1);
    await expect(page.locator('.terminal-select-hint')).toHaveCount(0);
    // No hint under any class name: without toolbarExtra the toolbar holds only its icon buttons.
    await expect(page.locator('.terminal-controls')).toHaveText('');
    await shot(page, 'bugfix-2203-no-select-hint');
  });
});
