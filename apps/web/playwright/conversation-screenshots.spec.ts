import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { assistant, image, prompt, resetFixtures, text, user } from '../__tests__/conversation/fixtures.js';
import { busySession } from './conversation/alsoShow.scenarios.js';
import { firstVisit, hiddenRuns, rowsOf, toggleOf } from './conversation/checks.js';
import { DESKTOP, PHONE, type Viewport } from './conversation/driver.js';
import { FixtureDriver, FixtureInputDriver } from './conversation/fixture-driver.js';
import { HEIC, LETTER, NOTES, PAPER, SQUARE, TRIANGLE } from './conversation/imageFiles.js';
import { bashSession } from './conversation/items.scenarios.js';

/**
 * Issue #2258: a busy agent's conversation at phone and desktop width, against the stub Tower: with every
 * "Also show" box ticked, with the defaults (a first visit), with View options open, and with a hidden run
 * opened in place; Issue #2335's Bash calls, with and without a description, closed and then opened; and
 * Issue #2460's documents in the box and in the prompt sent.
 * Written only with `CONVERSATION_SCREENSHOTS=<dir>`; skipped otherwise. Invented text.
 */
const dir = process.env.CONVERSATION_SCREENSHOTS;

async function shot(driver: { readonly page: Page }, viewport: Viewport, name: string): Promise<void> {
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

/**
 * Spec 2337: images in the box and in the prompt sent, phone width first: one attached, two attached, one
 * refused and one not uploaded, and the prompt, as sent and then as recorded. Written the same way.
 */
for (const viewport of [PHONE, DESKTOP]) {
  test(`Spec 2337: screenshots of images in the box and in the prompt sent (${viewport.name})`, async ({ browser }) => {
    test.skip(dir === undefined || dir === '', 'CONVERSATION_SCREENSHOTS=<dir> writes them');
    const driver = await FixtureInputDriver.create(browser, viewport);
    const attached = (state: string) => driver.view.locator(`.cv-attachment[data-state="${state}"]`);
    try {
      resetFixtures();
      await driver.open([
        prompt('The export button does nothing when I press it.'),
        assistant('m1', [text('I can look at that. A picture of the page would help: which button do you mean?')]),
      ]);
      await driver.setState({ activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
      await driver.attach([SQUARE]);
      await expect(attached('ready')).toHaveCount(1);
      await driver.box.fill('This one, the red square');
      await shot(driver, viewport, 'one-attached');
      await driver.attach([TRIANGLE]);
      await expect(attached('ready')).toHaveCount(2);
      await shot(driver, viewport, 'two-attached');

      await driver.view.getByRole('button', { name: 'Remove image 2 of 2' }).click();
      await driver.failUploads('dropped');
      await driver.attach([HEIC, TRIANGLE]);
      await expect(attached('failed')).toHaveCount(1);
      await shot(driver, viewport, 'refused');
      await driver.view.getByRole('button', { name: /^Try again/ }).click();
      await expect(attached('ready')).toHaveCount(2);

      await driver.sendButton.click();
      const row = driver.view.locator('.cv-list > article', { hasText: 'This one, the red square' });
      await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
      await shot(driver, viewport, 'sent');
      await driver.append([
        user([text('[Image #1] [Image #2] This one, the red square'), image, image], { origin: { kind: 'human' } }),
        assistant('m2', [text('Thank you. The red square is the export button, and the blue triangle is the one beside it.')]),
      ]);
      await expect(row).not.toHaveAttribute('data-item-id', /^sent:/);
      await shot(driver, viewport, 'recorded');
    } finally {
      await driver.close();
    }
  });
}

/**
 * Issue #2460: a PDF and a text file beside an image in the box, a Word file refused, phone width first; then
 * the line as sent and as recorded. Written the same way.
 */
for (const viewport of [PHONE, DESKTOP]) {
  test(`Issue #2460: screenshots of documents in the box and in the prompt sent (${viewport.name})`, async ({ browser }) => {
    test.skip(dir === undefined || dir === '', 'CONVERSATION_SCREENSHOTS=<dir> writes them');
    const driver = await FixtureInputDriver.create(browser, viewport);
    try {
      resetFixtures();
      await driver.open([
        prompt('The quarterly numbers look wrong to me.'),
        assistant('m1', [text('I can check them. Which report, and where do the numbers come from?')]),
      ]);
      await driver.setState({ activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
      await driver.box.fill('This report, from these notes and this chart');
      await driver.attach([PAPER, NOTES, SQUARE, LETTER]);
      await expect(driver.view.locator('.cv-attachment[data-state="ready"]')).toHaveCount(3);
      await shot(driver, viewport, 'issue-2460-attached');

      await driver.sendButton.click();
      const row = driver.view.locator('.cv-list > article', { hasText: 'This report, from these notes and this chart' });
      await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
      await shot(driver, viewport, 'issue-2460-sent');
      const [line] = await driver.sentAttachments();
      const documents = line!.filter(file => !file.endsWith('.png'));
      await driver.append([
        user([text(`[Image #1] This report, from these notes and this chart\n${documents.map(file => `Attached: ${file}`).join('\n')}`), image], { origin: { kind: 'human' } }),
        assistant('m2', [text('Thank you. Page 2 of the report adds the March figures twice; the notes have them once.')]),
      ]);
      await expect(row).not.toHaveAttribute('data-item-id', /^sent:/);
      await shot(driver, viewport, 'issue-2460-recorded');
    } finally {
      await driver.close();
    }
  });
}
