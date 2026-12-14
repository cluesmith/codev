/**
 * Spec 2269: requests to a workspace's `main` architect, end to end: a real Tower serving the built
 * dashboard and the Tower page, a real browser, and a `main` that is the claude stand-in
 * (`helpers/agent-stand-in.mjs`), which draws a prompt the render gate knows, records every line it is
 * sent, and makes no model call. The test answers for `main` through the answer route, as the
 * Attention tab suite does.
 *
 * Each scenario runs on a phone first, then on a desktop:
 *   - the acceptance path on the Tower page: choose the workspace, send, `main` receives it, the
 *     answer shows, the owner replies, `main` receives that, the second answer shows, Done;
 *   - the same from the workspace's own Attention tab, where the form has no selector;
 *   - `main` offline: the request is held and its thread says so; `main` starts again and gets it;
 *     Done while `main` still owes an answer sends it the DONE line;
 *   - a workspace with no decisions file: offered by the selector, its request shown on the Tower page.
 *
 * Isolation, as in `decisions-tab.test.ts`: it runs only through `playwright.decisions.config.ts`, which
 * refuses port 4100 and demands a state dir and a shellper socket dir of its own; every workspace is
 * a throwaway `mkdtemp` folder outside the repo, removed afterwards (one the Tower page must list goes
 * under ~/.agent-farm/test-workspaces, as there); every workspace it starts is stopped in the same test.
 * `main` is the stand-in, named by absolute path. Run the suite with `CODEV_TEST_ISOLATION=1` on a
 * machine with a real `claude` installed: its Tower then runs no harness CLI for its sign-in check.
 *
 * Prerequisites:
 *   - npm run build (dist/ and dashboard-dist/ must exist)
 *   - npx playwright install chromium
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     CODEV_TEST_ISOLATION=1 npx playwright test --config playwright.decisions.config.ts spec-2269
 */

import { test, expect } from './tower-auth.js';
import type { Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  answerAsMain,
  DEFAULT_FILE,
  expectDelivered,
  expectReceived,
  FIXTURE,
  launch,
  mainRuns,
  openRequests,
  openRow,
  openTowerAttention,
  openWorkspaceAttention,
  receivedByMain,
  reply,
  requestIdOf,
  requestRow,
  screenshot,
  scrollsSideways,
  sendFromTowerPage,
  showTowerAttention,
  threadEntries,
  threadOpen,
  TOWER_URL,
  useStandInMain,
  WIDTHS,
  withMain,
} from './requests-suite.js';

/**
 * The text boxes of the Tower page's Attention panel that are drawn shorter than what they hold or
 * their hint needs, by their names. A box first measured while the panel was hidden behind another
 * tab was drawn with no height at all.
 */
async function squashedBoxes(page: Page): Promise<string[]> {
  return page.locator('#machine-tab-panel-decisions').evaluate((panel) => [...panel.querySelectorAll('textarea')]
    .filter((box) => box.getClientRects().length > 0 && box.scrollHeight > box.clientHeight)
    .map((box) => box.getAttribute('aria-label') ?? box.labels?.[0]?.textContent ?? box.placeholder));
}

useStandInMain();

test.describe('Spec 2269: requests to a workspace\'s main', () => {
  test.setTimeout(180_000);

  for (const [width, viewport] of WIDTHS) {
    test(`on ${width}: from the Tower page, a request goes to main, is answered, replied to, answered again and ended`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      await withMain(request, { decisionsFile: true, listed: true }, async (ws) => {
        const text = `Summarise the open release blockers (${viewport.width})`;
        // The page opens on its Overview: the Attention panel, its form and a lone item's card are drawn
        // behind it once the first read lands, and every box shows a whole line once the panel is shown.
        await page.goto(`${TOWER_URL}/`);
        const requestBox = page.locator('.codev-machine-decisions__form textarea');
        await expect(requestBox).toBeAttached({ timeout: 15_000 });
        await expect(requestBox).toBeHidden();
        await showTowerAttention(page);
        await expect(requestBox).toBeVisible();
        expect(await squashedBoxes(page)).toEqual([]);
        await sendFromTowerPage(page, ws, text, `requests-selector-${viewport.width}`);

        const row = requestRow(page, ws, text);
        const id = await requestIdOf(request, ws, text);
        const card = await openRow(row, text);
        await expect(threadEntries(card)).toHaveCount(1);
        await expect(threadEntries(card).nth(0)).toContainText(text);
        await expect(card.locator('.decisions-request-id')).toHaveText(id);
        await screenshot(page, `requests-sent-${viewport.width}`);

        // main receives it through the inbox, and the thread shows it is with main.
        await expectReceived(`REQUEST ${id} #1 from the owner`);
        await expectDelivered(threadEntries(card).nth(0));
        await screenshot(page, `requests-pending-${viewport.width}`);

        await answerAsMain(request, ws, id, 1, 'Two: the **migration** test and the Windows run.');
        await expect(threadEntries(card)).toHaveCount(2, { timeout: 10_000 });
        await expect(threadEntries(card).nth(1)).toContainText('Two: the migration test and the Windows run.');
        await expect(card.locator('.decisions-thread-awaiting')).toHaveCount(0);

        const owner = 'Which one blocks the release?';
        await reply(card, owner);
        await expectReceived(`REQUEST ${id} #2, the owner's reply`);
        await expectDelivered(threadEntries(card).filter({ hasText: owner }));

        await answerAsMain(request, ws, id, 2, 'The Windows run; the migration test is fixed on main.');
        // Issue #2268: the first exchange folds behind one line; the last question and answer show.
        const fold = card.getByRole('button', { name: '2 earlier questions and answers' });
        await expect(fold).toBeVisible({ timeout: 10_000 });
        await expect(threadEntries(card)).toHaveCount(2);
        await expect(threadEntries(card).nth(0)).toContainText(owner);
        await expect(threadEntries(card).nth(1)).toContainText('The Windows run');
        expect(await scrollsSideways(page)).toBe(false);
        await card.scrollIntoViewIfNeeded();
        await screenshot(page, `requests-answered-${viewport.width}`);
        await fold.click();
        await expect(threadEntries(card)).toHaveCount(4);

        await card.getByRole('button', { name: 'Done', exact: true }).click();
        await expect(row).toHaveCount(0, { timeout: 10_000 });
        expect(await threadOpen(request, ws, id)).toBe(false);
        expect(await openRequests(request, ws)).toEqual([]);
        // main's answer was the last word, so main is told nothing.
        expect(receivedByMain().some((line) => line.includes(`DONE ${id}`))).toBe(false);
        expect(readFileSync(join(ws.root, DEFAULT_FILE), 'utf8')).toBe(FIXTURE);
      });
    });
  }

  for (const [width, viewport] of WIDTHS) {
    test(`on ${width}: from the workspace's Attention tab, with no selector, the same path`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      await withMain(request, { decisionsFile: true, listed: false }, async (ws) => {
        const text = `Rerun the flaky suites before the tag (${viewport.width})`;
        await openWorkspaceAttention(page, ws);
        const form = page.locator('form.decisions-request');
        await expect(form.getByRole('combobox')).toHaveCount(0);
        const box = form.getByRole('textbox', { name: `Ask ${ws.name}'s main architect`, exact: true });
        await box.fill(text);
        await form.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(box).toHaveValue('', { timeout: 10_000 });

        const id = await requestIdOf(request, ws, text);
        const card = page.getByRole('group', { name: 'Requests' }).getByRole('article', { name: text, exact: true });
        await expect(card).toBeVisible({ timeout: 10_000 });
        await expectReceived(`REQUEST ${id} #1 from the owner`);
        await expectDelivered(threadEntries(card).nth(0));

        await answerAsMain(request, ws, id, 1, 'Started; three suites, about ten minutes.');
        await expect(threadEntries(card).nth(1)).toContainText('Started; three suites', { timeout: 10_000 });
        await reply(card, 'Tell me if any fails twice.');
        await expectReceived(`REQUEST ${id} #2, the owner's reply`);
        await answerAsMain(request, ws, id, 2, 'All passed.');
        await expect(card.getByRole('button', { name: '2 earlier questions and answers' })).toBeVisible({ timeout: 10_000 });
        await expect(threadEntries(card).nth(1)).toContainText('All passed.');
        expect(await scrollsSideways(page)).toBe(false);
        await screenshot(page, `requests-tab-answered-${viewport.width}`);

        await card.getByRole('button', { name: 'Done', exact: true }).click();
        await expect(card).toHaveCount(0, { timeout: 10_000 });
        expect(await threadOpen(request, ws, id)).toBe(false);
        expect(readFileSync(join(ws.root, DEFAULT_FILE), 'utf8')).toBe(FIXTURE);
      });
    });
  }

  for (const [width, viewport] of WIDTHS) {
    test(`on ${width}: with main offline the request is held and says so; main started again gets it; Done tells main it owes nothing`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      await withMain(request, { decisionsFile: true, listed: false }, async (ws) => {
        // A shell keeps the workspace running while main's terminal is closed; main stays registered.
        const shell = await request.post(`${ws.url}api/tabs/shell`, { data: {} });
        expect(shell.ok(), await shell.text()).toBe(true);
        const closed = await request.delete(`${ws.url}api/tabs/architect`);
        expect(closed.status(), await closed.text()).toBe(204);
        const runs = mainRuns(ws);

        const text = `Draft the release note for the scan fix (${viewport.width})`;
        await openWorkspaceAttention(page, ws);
        const form = page.locator('form.decisions-request');
        const box = form.getByRole('textbox', { name: `Ask ${ws.name}'s main architect`, exact: true });
        await box.fill(text);
        await form.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(box).toHaveValue('', { timeout: 10_000 });

        const id = await requestIdOf(request, ws, text);
        const card = page.getByRole('group', { name: 'Requests' }).getByRole('article', { name: text, exact: true });
        await expect(threadEntries(card).nth(0)).toContainText(/Not yet with main: /, { timeout: 15_000 });
        expect(receivedByMain().some((line) => line.includes(`REQUEST ${id}`))).toBe(false);
        expect(await scrollsSideways(page)).toBe(false);
        await screenshot(page, `requests-held-${viewport.width}`);

        // main starts again: the held message is delivered, and the thread shows it is with main.
        await launch(request, ws);
        expect(mainRuns(ws)).toBe(runs + 1);
        await expectReceived(`REQUEST ${id} #1 from the owner`);
        // The dashboard may show main's new terminal as it starts; the owner goes back to Attention.
        const attention = page.getByRole('tab', { name: /Attention/ });
        await attention.click();
        await expect(attention).toHaveAttribute('aria-selected', 'true');
        await expectDelivered(threadEntries(card).nth(0));

        // Ended while main owes the answer: main is told it need not answer.
        await card.getByRole('button', { name: 'Done', exact: true }).click();
        await expect(card).toHaveCount(0, { timeout: 10_000 });
        await expectReceived(`DONE ${id}: the owner ended this request`);
        expect(await threadOpen(request, ws, id)).toBe(false);
      });
    });
  }

  for (const [width, viewport] of WIDTHS) {
    test(`on ${width}: a workspace with no decisions file is offered by the selector and shows its request on the Tower page`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      await withMain(request, { decisionsFile: false, listed: true }, async (ws) => {
        const text = `Check the nightly backup ran (${viewport.width})`;
        await openTowerAttention(page);
        await sendFromTowerPage(page, ws, text);

        const id = await requestIdOf(request, ws, text);
        const row = requestRow(page, ws, text);
        const card = await openRow(row, text);
        await expectReceived(`REQUEST ${id} #1 from the owner`);
        await expectDelivered(threadEntries(card).nth(0));
        await answerAsMain(request, ws, id, 1, 'It ran at 3 am and finished.');
        await expect(threadEntries(card).nth(1)).toContainText('It ran at 3 am', { timeout: 10_000 });
        expect(await scrollsSideways(page)).toBe(false);
        await screenshot(page, `requests-no-file-${viewport.width}`);

        // The owner asks again and ends it before main answers: main is told.
        await reply(card, 'And the one before?');
        await expectReceived(`REQUEST ${id} #2, the owner's reply`);
        await card.getByRole('button', { name: 'Done', exact: true }).click();
        await expect(row).toHaveCount(0, { timeout: 10_000 });
        await expectReceived(`DONE ${id}: the owner ended this request`);
        expect(existsSync(join(ws.root, DEFAULT_FILE))).toBe(false);

        // Its own dashboard has no Attention tab: its requests are on the Tower page only.
        await page.goto(ws.url);
        await expect(page.getByRole('tablist', { name: 'Content tabs' })).toBeVisible({ timeout: 15_000 });
        await expect(page.getByRole('tab', { name: /Attention/ })).toHaveCount(0);
      });
    });
  }
});
