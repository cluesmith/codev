import path from 'node:path';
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

/**
 * Issue #2340, against the stub Tower only: it sends what a Tower before the fix sent (a card it never
 * ended, beside the next one), which the fixed Tower never does. The page draws the one card being
 * written, says on the console that Tower never ended the other, and once the agent is idle the card it
 * still holds stops counting. With `CONVERSATION_SCREENSHOTS=<dir>`, the drawn page is saved there.
 */
const shots = process.env.CONVERSATION_SCREENSHOTS;

for (const viewport of [PHONE, DESKTOP]) {
  test(`Issue #2340 two open cards sent: one drawn, the other said on the console; idle stops the clock (${viewport.name})`, async ({ browser }) => {
    const driver = await FixtureDriver.create(browser, viewport);
    const warnings: string[] = [];
    driver.page.on('console', message => {
      if (message.type() === 'warning') warnings.push(message.text());
    });
    try {
      const { page } = driver;
      resetFixtures();
      await driver.open([prompt('Run the slow script, then reply with one short sentence.')]);
      await driver.setState({ activity: 'working', since: Date.now() - 43_000, turnStart: Date.now() - 43_000, needsInput: null });
      await driver.startLive({ name: 'never-ended', events: [{ id: 'never-ended', mode: 'fallback', activity: 'writing', elapsedMs: 108_000, tokens: 4500 }] });
      await driver.startLive({ name: 'this-turn', events: [{ id: 'this-turn', mode: 'fallback', activity: 'writing', elapsedMs: 43_000, tokens: 4100 }] });
      const cards = page.locator('.cv-list > article[data-kind="live"]');
      await expect(cards).toHaveCount(1);
      const status = cards.locator('.cv-live-status');
      await expect(status).toHaveText(/^Claude Code is writing · \d+ s · 4,100 tokens$/);
      await expect.poll(() => warnings.some(text => text.includes('live card never-ended dropped: Tower had not ended it when card this-turn began'))).toBe(true);
      if (shots !== undefined && shots !== '') {
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(shots, `bugfix-2340-page-guard-${viewport.touch ? 'phone' : 'desktop'}-${viewport.width}.png`) });
      }

      await driver.setState({ activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
      // The page has the idle state once its state line says so: the card's clock stopped then.
      await expect(page.locator('.cv-state-line')).toHaveAttribute('data-state', 'idle');
      const stopped = await status.textContent();
      await page.waitForTimeout(2_100);
      await expect(status).toHaveText(stopped ?? '');
    } finally {
      await driver.close();
    }
  });
}

// Issue #2508: a stream whose frames the page cannot read (the window cut short on the road) is never
// read past: the page rejoins with backoff, says in the header that it is behind after three such tries,
// and takes that back once a stream reads whole again.
test(`issue #2508: an unreadable stream is said in the header, and goes once a stream reads whole (${PHONE.name})`, async ({ browser }) => {
  test.setTimeout(90_000);
  resetFixtures();
  const driver = await FixtureDriver.create(browser, PHONE);
  try {
    await driver.open([prompt('Before the road broke')]);
    const status = driver.page.locator('.cv-stream-status');
    await expect(status).toHaveText('');
    // Four streams in a row get their window cut short; the fifth is whole.
    await driver.damageStreams(4);
    await driver.dropStream(0);
    await expect(status).toHaveText('Behind: the conversation stream could not be read. Reload the page.', { timeout: 20_000 });
    await expect(driver.page.getByText('Before the road broke')).toBeVisible();
    if (process.env.ISSUE_2508_SHOT !== undefined) await driver.page.screenshot({ path: process.env.ISSUE_2508_SHOT });
    await expect(status).toHaveText('', { timeout: 40_000 });
    await expect(driver.page.getByText('Before the road broke')).toBeVisible();
  } finally {
    await driver.close();
  }
});
