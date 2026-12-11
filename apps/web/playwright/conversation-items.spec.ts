import { test } from '@playwright/test';
import { DESKTOP } from './conversation/driver.js';
import { FixtureDriver } from './conversation/fixture-driver.js';
import { itemsScenarios } from './conversation/items.scenarios.js';

/**
 * Spec 2136: the conversation's drawing (SC1.6, SC1.7, SC1.23, SC1.24) against the stub Tower.
 * The same scenarios run against a real scratch Tower through the prefix stand-in in phase 9.
 */
for (const scenario of itemsScenarios) {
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
