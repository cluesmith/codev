import { test } from '@playwright/test';
import { DESKTOP } from './conversation/driver.js';
import { FixturePaneDriver } from './conversation/fixture-driver.js';
import { channelScenarios } from './conversation/channel.scenarios.js';
import { viewScenarios } from './conversation/view.scenarios.js';

/**
 * Spec 2136: the setting, the switch and the stream in the dashboard (SC1.1, SC1.2, SC1.3, SC1.8,
 * SC1.22, page halves) against the stub Tower's pane fixture; Spec 2141: the box's line channel on the
 * terminal's connection. The same scenarios run against a real scratch Tower in phase 9.
 */
for (const scenario of [...viewScenarios, ...channelScenarios]) {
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
