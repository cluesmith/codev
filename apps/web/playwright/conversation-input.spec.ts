import { test } from '@playwright/test';
import { DESKTOP } from './conversation/driver.js';
import { FixtureInputDriver } from './conversation/fixture-driver.js';
import { imageScenarios } from './conversation/images.scenarios.js';
import { inputScenarios } from './conversation/input.scenarios.js';

/**
 * Spec 2141, plan phase 5: the conversation view's box, on a phone and a desktop, against the stub
 * Tower's pane fixture (the real AgentPane, Terminal and view over the fake terminal socket). The same
 * scenarios run against a real scratch Tower in phase 9. With them, its images (Spec 2337, plan phase 6).
 */
for (const scenario of [...inputScenarios, ...imageScenarios]) {
  for (const viewport of scenario.viewports ?? [DESKTOP]) {
    test(`${scenario.name} (${viewport.name})`, async ({ browser, browserName }) => {
      test.skip(scenario.browsers !== undefined && !scenario.browsers.includes(browserName), `drives what only ${scenario.browsers?.join(', ')} offers`);
      const driver = await FixtureInputDriver.create(browser, viewport);
      try {
        await scenario.run(driver);
      } finally {
        await driver.close();
      }
    });
  }
}
