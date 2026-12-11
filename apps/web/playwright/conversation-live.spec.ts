import { test } from '@playwright/test';
import { cardPaneScenarios, cardScenarios } from './conversation/cards.scenarios.js';
import { DESKTOP } from './conversation/driver.js';
import { FixtureDriver, FixturePaneDriver } from './conversation/fixture-driver.js';
import { liveScenarios } from './conversation/live.scenarios.js';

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
