import { test } from '@playwright/test';
import { explainScenarios } from './conversation/explain.scenarios.js';
import { FixtureDriver } from './conversation/fixture-driver.js';

/** Spec 2289: the Explain button against the stub Tower. Nothing here asks a model. */
for (const scenario of explainScenarios) {
  for (const viewport of scenario.viewports) {
    test(`${scenario.name} (${viewport.name})`, async ({ browser }) => {
      const driver = await FixtureDriver.create(browser, viewport);
      try {
        await scenario.run(driver, driver.explain);
      } finally {
        await driver.close();
      }
    });
  }
}
