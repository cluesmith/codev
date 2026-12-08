/**
 * Spec 2104 (F1, #2047): the Machine Manager's header on Tower's page names the first-run screen its
 * terminal shows, with the way to answer it (its terminal, in the pane), at 360 px without
 * truncating the instruction.
 *
 * A real Tower, not a mocked status: the Machine Manager suites' second Tower
 * (`machine-manager-off-tower.ts`), whose Machine Manager runs the stub as `claude`, so its screen is
 * read with Claude Code's profile and recognizer. The stub draws Claude Code's folder-trust
 * question (`folder-trust` in `machine-manager-stub-screens.mjs`). Nothing answers it: the test reads
 * the page, then stops the Machine Manager through the route, as `afx manager stop` does.
 *
 * Runs only through `playwright.machine-manager.config.ts`, against its throwaway Towers:
 *   TOWER_TEST_PORT=14103 npx playwright test --config playwright.machine-manager.config.ts spec-2104
 */

import { expect, test, type Page } from '@playwright/test';
import { openTower, runDirs, screenshot, machineManagerAction } from './machine-manager-page.js';
import { installOffTowerStub, offTower, type OffTower } from './machine-manager-off-tower.js';

test.describe.configure({ mode: 'serial' });

const INSTRUCTION =
  'Not ready (claude): waiting for your answer in its terminal: Claude Code asks whether to trust this folder. ' +
  'Answer it in its terminal, below.';

const paneStatus = (page: Page) => page.locator('.codev-mm-pane__status');
const paneSwitch = (page: Page) => page.getByRole('group', { name: 'Pane shown' });

let OFF: OffTower;

test.beforeAll(() => {
  OFF = offTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
});

test.describe('Spec 2104 F1 — the Machine Manager header names its first-run screen', () => {
  test('360 px: the folder-trust question is named, with the way to answer it, in full', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    installOffTowerStub(OFF, 'folder-trust');
    await openTower(page, OFF.url);
    // Off by its machine config: started for this session, as a person's Start does.
    expect(await machineManagerAction(page, 'start')).toBe(200);
    try {
      // One pane at a time at this width: the Machine Manager's, by its switch.
      await paneSwitch(page).getByRole('button', { name: 'Machine Manager' }).click();
      await expect(paneStatus(page)).toHaveText(INSTRUCTION, { timeout: 30_000 });
      await expect(page.locator('#machine-manager-column .terminal-container')).toBeVisible();

      // Nothing of the instruction is cut off: no ellipsis or clamp, nothing scrolled out of the
      // element, and the element itself inside its column and the window.
      const fit = await paneStatus(page).evaluate((el) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const column = (el.closest('#machine-manager-column') ?? document.documentElement).getBoundingClientRect();
        return {
          textOverflow: style.textOverflow,
          lineClamp: style.getPropertyValue('-webkit-line-clamp'),
          whiteSpace: style.whiteSpace,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          left: box.left,
          right: box.right,
          bottom: box.bottom,
          columnLeft: column.left,
          columnRight: column.right,
          columnBottom: column.bottom,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(fit.textOverflow).not.toBe('ellipsis');
      expect(['', 'none']).toContain(fit.lineClamp);
      expect(fit.whiteSpace).not.toBe('nowrap');
      expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
      expect(fit.scrollHeight).toBeLessThanOrEqual(fit.clientHeight);
      expect(fit.left).toBeGreaterThanOrEqual(fit.columnLeft);
      expect(fit.right).toBeLessThanOrEqual(Math.min(fit.columnRight, 360));
      expect(fit.bottom).toBeLessThanOrEqual(fit.columnBottom);
      expect(fit.docOverflow).toBeLessThanOrEqual(0);
      await screenshot(page, 'first-run-folder-trust-360');
    } finally {
      expect(await machineManagerAction(page, 'stop')).toBe(200);
    }
  });
});
