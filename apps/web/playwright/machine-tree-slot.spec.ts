import { expect, test, type Page } from '@playwright/test';

/**
 * Issue #2492: the Workspaces tree with and without a host's agent hooks, in Chromium, at phone width and
 * wide, driven by the keyboard (`fixture/machine-tree.tsx`). The tree is a `treegrid` whose rows take the
 * focus one at a time: Tab walks the focused row's controls, then the content under it, then leaves the
 * tree; the arrows move between rows. With the hooks, the host's action sits after the name link and
 * before the open icons, and nothing in the content moves the tree.
 */

const WIDTHS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'wide', width: 1280, height: 800 },
] as const;

const BUILDER = 'air-2044';
const TERMINAL = `/playwright/fixture/ws/terminal/term-${BUILDER}`;

/** What has the focus: a row by its name, or a control by its accessible name. */
async function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active === null || active === document.body) return 'body';
    if (active.getAttribute('role') === 'row') return `row ${active.querySelector('.codev-machine-row__name')?.textContent ?? ''}`;
    const label = active instanceof HTMLInputElement ? active.labels?.[0]?.textContent?.trim() : undefined;
    return active.getAttribute('aria-label') ?? label ?? active.textContent?.trim() ?? active.tagName;
  });
}

/** Each key in turn, and where the focus is after each. */
async function walk(page: Page, keys: string[]): Promise<string[]> {
  const seen: string[] = [];
  for (const key of keys) {
    await page.keyboard.press(key);
    seen.push(await focused(page));
  }
  return seen;
}

/** From the button before the tree to the builder's row: the filter, the workspace's row, then arrows. */
async function toBuilderRow(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Before the tree' }).focus();
  expect(await walk(page, ['Tab', 'Tab'])).toEqual(['Filter', 'row alpha']);
  expect(await walk(page, ['ArrowDown', 'ArrowDown'])).toEqual(['row main', `row ${BUILDER}`]);
}

function architectRow(page: Page) {
  return page.getByRole('row').filter({ has: page.locator('.codev-machine-row__name', { hasText: /^main$/ }) });
}

/** The page scrolls no wider than its window, and the slot stays inside the tree. */
async function fitsWidth(page: Page): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
  const tree = await page.getByRole('treegrid').boundingBox();
  const slot = await page.locator('.codev-machine-agent-slot').boundingBox();
  expect(tree).not.toBeNull();
  expect(slot).not.toBeNull();
  expect(slot!.x).toBeGreaterThanOrEqual(tree!.x);
  expect(slot!.x + slot!.width).toBeLessThanOrEqual(tree!.x + tree!.width + 0.5);
}

for (const size of WIDTHS) {
  test.describe(`at ${size.name} width (${size.width} px)`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test('without the hooks: no action, and the keys move the tree as before', async ({ page }) => {
      await page.goto('/playwright/fixture/machine-tree.html');
      await expect(page.getByRole('row')).toHaveCount(4);
      await toBuilderRow(page);
      await expect(page.locator('.codev-machine-agent-action, .codev-machine-agent-slot')).toHaveCount(0);
      expect(await walk(page, ['Tab', 'Tab', 'Tab', 'Tab'])).toEqual([
        BUILDER, `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}'s worktree in the Codev IDE`, 'After the tree',
      ]);
      // Back into the tree, Shift+Tab lands on the row that had the focus; back from its controls, the same way.
      expect(await walk(page, ['Shift+Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab'])).toEqual([
        `row ${BUILDER}`, BUILDER, `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}'s worktree in the Codev IDE`,
        `Open ${BUILDER}'s terminal in the dashboard`, BUILDER, `row ${BUILDER}`,
      ]);
      expect(await walk(page, ['Home', 'End'])).toEqual(['row alpha', 'row aspir-2045']);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    test('with the hooks: the action in the row\'s tab order, and the content after the open icons', async ({ page }) => {
      await page.goto('/playwright/fixture/machine-tree.html?hooks=toggle');
      await toBuilderRow(page);
      expect(await walk(page, ['Tab', 'Tab', 'Tab', 'Tab', 'Tab'])).toEqual([
        BUILDER, `Open ${BUILDER}`, `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}'s worktree in the Codev IDE`, 'After the tree',
      ]);
      expect(await walk(page, ['Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab'])).toEqual([
        `row ${BUILDER}`, BUILDER, `Open ${BUILDER}`, `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}'s worktree in the Codev IDE`,
        `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}`,
      ]);
      const action = page.getByRole('button', { name: `Open ${BUILDER}`, exact: true });
      await expect(action).toHaveAttribute('aria-expanded', 'false');
      await expect(action).not.toHaveAttribute('aria-controls');

      // Enter on the action opens the content, which the action names.
      await page.keyboard.press('Enter');
      await expect(action).toHaveAttribute('aria-expanded', 'true');
      const slot = page.locator('.codev-machine-agent-slot');
      await expect(slot).toHaveCount(1);
      await expect(action).toHaveAttribute('aria-controls', (await slot.getAttribute('id'))!);
      // The content lives inside the row's own cell: no row or cell is added.
      await expect(page.getByRole('row')).toHaveCount(4);
      await expect(page.getByRole('row', { name: new RegExp(BUILDER) }).locator('.codev-machine-agent-slot')).toHaveCount(1);
      await fitsWidth(page);

      // Open: Tab goes on through the open icons into the content, then out of the tree.
      const note = page.getByRole('textbox', { name: `Note for ${BUILDER}` });
      expect(await walk(page, ['Tab', 'Tab', 'Tab', 'Tab', 'Tab'])).toEqual([
        `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}'s worktree in the Codev IDE`, `Note for ${BUILDER}`, `Inside ${BUILDER}`, 'After the tree',
      ]);
      // Shift+Tab walks the same way back, from the content to the row.
      expect(await walk(page, ['Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab'])).toEqual([
        `row ${BUILDER}`, BUILDER, `Open ${BUILDER}`, `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}'s worktree in the Codev IDE`, `Note for ${BUILDER}`,
      ]);
      expect(await walk(page, ['Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab'])).toEqual([
        `Inside ${BUILDER}`, `Note for ${BUILDER}`, `Open ${BUILDER}'s worktree in the Codev IDE`, `Open ${BUILDER}'s terminal in the dashboard`,
        `Open ${BUILDER}`, BUILDER, `row ${BUILDER}`,
      ]);

      // Keys typed in the content stay in it: the tree neither moves its focus, nor opens or closes a
      // row, nor jumps by typeahead.
      expect(await walk(page, ['Tab', 'Tab', 'Tab', 'Tab', 'Tab'])).toEqual([
        BUILDER, `Open ${BUILDER}`, `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}'s worktree in the Codev IDE`, `Note for ${BUILDER}`,
      ]);
      await expect(architectRow(page)).toHaveAttribute('aria-expanded', 'true');
      for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', 'Escape', 'Space']) {
        await page.keyboard.press(key);
        expect(await focused(page), key).toBe(`Note for ${BUILDER}`);
      }
      await page.keyboard.type('main');
      expect(await focused(page)).toBe(`Note for ${BUILDER}`);
      await expect(note).toHaveValue(/main$/);
      await expect(architectRow(page)).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('row')).toHaveCount(4);
      await expect(slot).toHaveCount(1);

      // The action closes it again.
      expect(await walk(page, ['Shift+Tab', 'Shift+Tab', 'Shift+Tab'])).toEqual([
        `Open ${BUILDER}'s worktree in the Codev IDE`, `Open ${BUILDER}'s terminal in the dashboard`, `Open ${BUILDER}`,
      ]);
      await page.keyboard.press('Enter');
      await expect(slot).toHaveCount(0);
      await expect(action).toHaveAttribute('aria-expanded', 'false');
    });

    test('a press inside the content leaves the focus there and the row as it was', async ({ page }) => {
      await page.goto('/playwright/fixture/machine-tree.html?hooks=toggle');
      await toBuilderRow(page);
      await page.keyboard.press('ArrowUp');
      expect(await walk(page, ['Tab', 'Tab'])).toEqual(['main', 'Open main']);
      await page.keyboard.press('Enter');
      const row = architectRow(page);
      await expect(row).toHaveAttribute('aria-expanded', 'true');
      const content = row.locator('.fixture-content');
      await expect(content).toHaveCount(1);
      await row.getByRole('textbox', { name: 'Note for main' }).click();
      // On the content's own area, not a control in it.
      const box = (await content.boundingBox())!;
      await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
      expect(await focused(page)).not.toBe('row main');
      expect(await page.evaluate(() => document.activeElement?.closest('.codev-machine-agent-slot') !== null)).toBe(true);
      await expect(row).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('row')).toHaveCount(4);
    });

    test('LiveSession in the slot: the real terminal, sized inside the cell, takes the keys', async ({ page }) => {
      await page.goto('/playwright/fixture/machine-tree.html?hooks=live');
      await toBuilderRow(page);
      expect(await walk(page, ['Tab', 'Tab'])).toEqual([BUILDER, `Open ${BUILDER}`]);
      await page.keyboard.press('Enter');

      const slot = page.locator('.codev-machine-agent-slot');
      const session = slot.getByRole('region', { name: `Session of ${BUILDER}` });
      await expect(session).toBeVisible();
      const terminal = session.locator('.agent-pane .terminal-container');
      await expect(terminal).toHaveCount(1);
      await expect(session.locator('.xterm')).toHaveCount(1);
      await expect.poll(() => page.evaluate((path) => (window as unknown as { __xtermScreen: (s: string) => string | null }).__xtermScreen(path), '.codev-machine-agent-slot')).toContain('$');

      const sessionBox = (await session.boundingBox())!;
      const slotBox = (await slot.boundingBox())!;
      const terminalBox = (await terminal.boundingBox())!;
      expect(sessionBox.height).toBeGreaterThan(0);
      expect(terminalBox.height).toBeGreaterThan(0);
      expect(terminalBox.y).toBeGreaterThanOrEqual(slotBox.y);
      expect(terminalBox.y + terminalBox.height).toBeLessThanOrEqual(slotBox.y + slotBox.height + 0.5);
      await fitsWidth(page);

      // A fine pointer: the terminal takes the focus, and the keys reach its socket, not the tree.
      await expect.poll(() => page.evaluate(() => document.querySelector('.codev-machine-agent-slot')?.contains(document.activeElement) ?? false)).toBe(true);
      await page.keyboard.type('hi');
      for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) await page.keyboard.press(key);
      await expect.poll(() => page.evaluate((path) => (window as unknown as { __ptys: Record<string, { frames: string[] }> }).__ptys[path]?.frames.join('') ?? '', TERMINAL))
        .toBe('hi\x1b[B\x1b[A\x1b[H\x1b[F');
      expect(await page.evaluate(() => document.querySelector('.codev-machine-agent-slot')?.contains(document.activeElement) ?? false)).toBe(true);
      await expect(architectRow(page)).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('row')).toHaveCount(4);
    });
  });
}
