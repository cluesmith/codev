import path from 'node:path';
import { test } from '@playwright/test';
import { busySession } from './conversation/alsoShow.scenarios.js';
import { firstVisit, hiddenRuns, rowsOf, toggleOf } from './conversation/checks.js';
import { DESKTOP, PHONE, type Viewport } from './conversation/driver.js';
import { FixtureDriver } from './conversation/fixture-driver.js';
import { bashSession } from './conversation/items.scenarios.js';

/**
 * Issue #2258: a busy agent's conversation at phone and desktop width, against the stub Tower: with every
 * "Also show" box ticked, with the defaults (a first visit), with View options open, and with a hidden run
 * opened in place; and Issue #2335's Bash calls, with and without a description, closed and then opened.
 * Written only with `CONVERSATION_SCREENSHOTS=<dir>`; skipped otherwise. Invented text.
 */
const dir = process.env.CONVERSATION_SCREENSHOTS;

async function shot(driver: FixtureDriver, viewport: Viewport, name: string): Promise<void> {
  // Past the stream's first settling, so the list is drawn as the person sees it.
  await driver.page.waitForTimeout(400);
  await driver.page.screenshot({ path: path.join(dir!, `${name}-${viewport.touch ? 'phone' : 'desktop'}-${viewport.width}.png`) });
}

for (const viewport of [PHONE, DESKTOP]) {
  test(`Issue #2258: screenshots of a busy conversation (${viewport.name})`, async ({ browser }) => {
    test.skip(dir === undefined || dir === '', 'CONVERSATION_SCREENSHOTS=<dir> writes them');
    const driver = await FixtureDriver.create(browser, viewport);
    try {
      await driver.open(busySession());
      // The drivers' devices start with every box ticked.
      await shot(driver, viewport, 'everything-shown');
      await firstVisit(driver.page, () => driver.reload());
      await shot(driver, viewport, 'defaults');
      await driver.page.getByRole('button', { name: 'View options', exact: true }).click();
      await shot(driver, viewport, 'defaults-view-options');
      await driver.page.getByRole('button', { name: 'View options', exact: true }).click();
      await hiddenRuns(driver.page).filter({ hasText: '7 steps hidden' }).locator('button').click();
      await shot(driver, viewport, 'run-opened');
    } finally {
      await driver.close();
    }
  });
}

for (const viewport of [PHONE, DESKTOP]) {
  test(`Issue #2335: screenshots of Bash calls, closed and opened (${viewport.name})`, async ({ browser }) => {
    test.skip(dir === undefined || dir === '', 'CONVERSATION_SCREENSHOTS=<dir> writes them');
    const driver = await FixtureDriver.create(browser, viewport);
    try {
      await driver.open(bashSession());
      await shot(driver, viewport, 'bash-closed');
      for (const row of await rowsOf(driver.page, 'tool').all()) await toggleOf(row).click();
      await shot(driver, viewport, 'bash-opened');
    } finally {
      await driver.close();
    }
  });
}
