import path from 'node:path';
import { expect, test } from '@playwright/test';
import { control } from './conversation/checks.js';
import { codexInputScenarios, codexPaneScenarios, codexScenarios, codexSession } from './conversation/codex.scenarios.js';
import { DESKTOP, PHONE } from './conversation/driver.js';
import { FixtureDriver, FixtureInputDriver, FixturePaneDriver } from './conversation/fixture-driver.js';

/**
 * Spec 2410: a Codex tab's view (SC-PAGE-1 to SC-PAGE-5) against the stub Tower: the single view, and the
 * dashboard's tabs. Spec 2414: its box, in the pane fixture. With `CONVERSATION_SCREENSHOTS=<dir>`, also
 * screenshots of it at phone width, then desktop, for the review; skipped otherwise. Invented text.
 */
for (const scenario of codexScenarios) {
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

for (const scenario of codexPaneScenarios) {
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

for (const scenario of codexInputScenarios) {
  for (const viewport of scenario.viewports ?? [DESKTOP]) {
    test(`${scenario.name} (${viewport.name})`, async ({ browser }) => {
      const driver = await FixtureInputDriver.create(browser, viewport, 'codex');
      try {
        await scenario.run(driver);
      } finally {
        await driver.close();
      }
    });
  }
}

const dir = process.env.CONVERSATION_SCREENSHOTS;

for (const viewport of [PHONE, DESKTOP]) {
  test(`Spec 2410: screenshots of a Codex tab (${viewport.name})`, async ({ browser }) => {
    test.skip(dir === undefined || dir === '', 'CONVERSATION_SCREENSHOTS=<dir> writes them');
    const driver = await FixtureDriver.create(browser, viewport);
    const shot = async (name: string) => {
      await driver.page.waitForTimeout(400);
      await driver.page.screenshot({ path: path.join(dir!, `codex-${name}-${viewport.touch ? 'phone' : 'desktop'}-${viewport.width}.png`) });
    };
    try {
      await driver.openAs('codex', codexSession());
      await driver.setState({ activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
      await shot('conversation');
      await (await control(driver.page, 'Expand all')).click();
      // The menu closed again, so the list is seen whole.
      await driver.page.getByRole('button', { name: 'View options', exact: true }).click();
      await shot('steps-opened');
      await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart: Date.now(), needsInput: { kind: 'permission', tool: 'Bash', summary: 'rm -rf build' } });
      await expect(driver.page.locator('.cv-list > article[data-kind="ask"]')).toBeVisible();
      await driver.page.locator('.cv-list > article[data-kind="ask"]').scrollIntoViewIfNeeded();
      await shot('waiting');
      // The case every agent shows before the reporter is set up (R7.6).
      await driver.openAs('codex', [], { recordFound: false, reporter: 'not-set-up' });
      await shot('startup');
    } finally {
      await driver.close();
    }
  });
}

for (const viewport of [PHONE, DESKTOP]) {
  test(`Spec 2414 SC1: screenshots of a Codex tab's box (${viewport.name})`, async ({ browser }) => {
    test.skip(dir === undefined || dir === '', 'CONVERSATION_SCREENSHOTS=<dir> writes them');
    const driver = await FixtureInputDriver.create(browser, viewport, 'codex');
    const shot = async (name: string) => {
      await driver.page.waitForTimeout(400);
      await driver.page.screenshot({ path: path.join(dir!, `codex-box-${name}-${viewport.touch ? 'phone' : 'desktop'}-${viewport.width}.png`) });
    };
    try {
      await driver.open(codexSession(), { lineResults: ['written', 'composer-busy'] });
      await driver.setState({ activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
      await driver.box.fill('Run the parser tests again');
      await shot('typed');
      await driver.sendButton.click();
      await expect.poll(() => driver.sentLines()).toHaveLength(1);
      await driver.setState({ activity: 'working', since: Date.now(), turnStart: Date.now(), needsInput: null });
      await expect(driver.stopButton).toBeEnabled();
      await shot('working');
      await driver.setState({ activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
      await driver.box.fill('And the lexer tests');
      await driver.sendButton.click();
      await expect(driver.view.locator('.cv-input-notice')).toBeVisible();
      await shot('refused');
    } finally {
      await driver.close();
    }
  });
}
