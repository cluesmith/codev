import { expect, test } from '@playwright/test';
import { cardPaneScenarios, cardScenarios } from './conversation/cards.scenarios.js';
import { DESKTOP, PHONE } from './conversation/driver.js';
import { FixtureDriver, FixturePaneDriver } from './conversation/fixture-driver.js';
import { liveScenarios } from './conversation/live.scenarios.js';
import { prompt, resetFixtures } from '../__tests__/conversation/fixtures.js';

/**
 * Spec 2136, plan phase 8, against the stub Tower: the live card, the swap and the teamwork word
 * (SC1.12, SC1.13, SC1.22's live half, SC1.25); the cards, accessibility and the phone (SC1.15, SC1.17,
 * SC1.18, SC1.19). The same scenarios run against a real scratch Tower in phase 9.
 */
for (const scenario of [...liveScenarios, ...cardScenarios]) {
  for (const viewport of scenario.viewports ?? [DESKTOP]) {
    test(`${scenario.name} (${viewport.name})`, async ({ browser }) => {
      const driver = await FixtureDriver.create(browser, viewport);
      try {
        await scenario.run(driver);
      } finally {
        await driver.close();
      }
    });
  }
}

for (const scenario of cardPaneScenarios) {
  for (const viewport of scenario.viewports ?? [DESKTOP]) {
    test(`${scenario.name} (${viewport.name})`, async ({ browser }) => {
      const driver = await FixturePaneDriver.create(browser, viewport);
      try {
        await scenario.run(driver);
      } finally {
        await driver.close();
      }
    });
  }
}

/**
 * Issue #2252, against the stub Tower only (a real Tower reaches this state through the Machine
 * Manager, which the scratch-Tower suite does not run): a session Tower cannot determine says the
 * conversation was not found, not that there is none yet, with the terminal one click away; the card
 * goes when the record is found.
 */
for (const viewport of [DESKTOP, PHONE]) {
  test(`Issue #2252 a session Tower cannot determine: "Conversation not found for this session", with Open terminal (${viewport.name})`, async ({ browser }) => {
    const driver = await FixtureDriver.create(browser, viewport);
    try {
      const { page } = driver;
      resetFixtures();
      await driver.openBeforeRecord({ undetermined: true });
      const card = page.locator('.cv-list > article[data-kind="session-not-found"]');
      await expect(card).toHaveText(/^Conversation not found for this session\. The terminal shows what it is doing\./);
      await expect(page.locator('.cv-list > article[data-kind="startup"]')).toHaveCount(0);
      const before = await driver.openTerminalCount();
      await card.getByRole('button', { name: 'Open terminal' }).click();
      await expect.poll(() => driver.openTerminalCount()).toBe(before + 1);

      await driver.recordStarts([prompt('Found again')]);
      await expect(card).toHaveCount(0);
    } finally {
      await driver.close();
    }
  });
}
