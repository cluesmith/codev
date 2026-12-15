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
 *   - a workspace with no decisions file: offered by the selector, its request shown on the Tower page;
 *   - Issue #2295: a sent request is counted as responding and not as waiting, on every surface that
 *     counts, and its answer moves it to waiting with no page loaded again; so does its message being
 *     dismissed, until the owner asks again.
 *
 * Isolation, as in `decisions-tab.test.ts`: it runs only through `playwright.decisions.config.ts`, which
 * refuses port 4100 and demands a state dir and a shellper socket dir of its own; every workspace is
 * a throwaway `mkdtemp` folder outside the repo, removed afterwards (one the Tower page must list goes
 * under ~/.agent-farm/test-workspaces, as there); every workspace it starts is stopped in the same test.
 * The counts asserted here are the whole Tower page's, so no other suite may have a workspace listed on it
 * meanwhile: the config runs the suites that list one, one at a time (Issue #2349).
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
import type { HeldMessage, MachineStatus, OverviewData } from '@cluesmith/codev-types';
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
  PHONE,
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

/** The Tower page's Attention list with every row closed, from its top, so a screenshot shows the counts and the rows. */
async function closeRows(page: Page): Promise<void> {
  const panel = page.locator('#machine-tab-panel-decisions');
  const opened = panel.locator('.codev-machine-chevron[aria-expanded="true"]');
  while (await opened.count() > 0) await opened.first().click();
  await panel.evaluate((element) => { element.scrollTop = 0; });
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
        const card = page.getByRole('group', { name: /^(Requests|Responding)$/ }).getByRole('article', { name: text, exact: true });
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
        const card = page.getByRole('group', { name: /^(Requests|Responding)$/ }).getByRole('article', { name: text, exact: true });
        await expect(threadEntries(card).nth(0)).toContainText(/Not yet with main: /, { timeout: 15_000 });
        expect(receivedByMain().some((line) => line.includes(`REQUEST ${id}`))).toBe(false);
        expect(await scrollsSideways(page)).toBe(false);
        await screenshot(page, `requests-held-${viewport.width}`);

        // main starts again: the held message is delivered, and the thread shows it is with main.
        await launch(request, ws);
        expect(mainRuns(ws)).toBe(runs + 1);
        await expectReceived(`REQUEST ${id} #1 from the owner`);
        // Issue #2349: main has its message before the dashboard's next poll shows main's terminal, so wait for
        // the terminal. A phone shows it in place of Attention, and the owner goes back; a desktop shows it in
        // the left pane, and Attention stays where it was.
        const attention = page.getByRole('tab', { name: /Attention/ });
        if (viewport === PHONE) {
          await expect(page.getByRole('tab', { name: 'Architect', exact: true })).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 });
          await attention.click();
        } else {
          await expect(page.getByText('No architect terminal')).toHaveCount(0, { timeout: 15_000 });
        }
        await expect(attention).toHaveAttribute('aria-selected', 'true');
        await expect(card).toBeVisible();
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

  for (const [width, viewport] of WIDTHS) {
    test(`on ${width}: a sent request counts as responding, never as waiting, until its answer moves it there, with no reload (Issue #2295)`, async ({ page, context, request }) => {
      await page.setViewportSize(viewport);
      const dashboard = await context.newPage();
      await dashboard.setViewportSize(viewport);
      await withMain(request, { decisionsFile: true, listed: true }, async (ws) => {
        const text = `List the open release blockers (${viewport.width})`;
        await openTowerAttention(page);
        await openWorkspaceAttention(dashboard, ws);
        for (const open of [page, dashboard]) await open.evaluate(() => { document.documentElement.dataset.loadedOnce = 'yes'; });

        const label = page.locator('#machine-tab-decisions');
        const heading = page.locator('.codev-machine-decisions__header');
        const groups = page.locator('#machine-tab-panel-decisions').getByRole('group', { name: /^(Requests|Decisions|Responding)$/ });
        const groupNames = () => groups.evaluateAll((all) => all.map((group) => group.getAttribute('aria-label')));
        const dashboardTab = dashboard.getByRole('tab', { name: /Attention/ });
        const dashboardCount = dashboard.locator('.decisions-view .decisions-count');
        const row = requestRow(page, ws, text);
        // What each surface says, the fixture's one open item the only thing waiting before the send.
        const expectCounts = async (waiting: number, responding: number) => {
          const words = responding > 0 ? `${waiting} waiting · ${responding} responding` : `${waiting} waiting`;
          const beside = responding > 0 ? `${responding} responding` : '';
          await expect(label).toHaveText(`Attention ${waiting}${beside && ` ${beside}`}`, { timeout: 15_000 });
          await expect(heading).toHaveText(`Attention· ${words}by kind, oldest first`);
          await expect(dashboardCount).toHaveText(words, { timeout: 15_000 });
          await expect(dashboardTab).toHaveAttribute('title', `Attention: ${waiting} waiting on you${beside && `, ${beside}`}`, { timeout: 15_000 });
          const machine = (await (await request.get(`${TOWER_URL}/api/machine`)).json()) as MachineStatus;
          expect(machine.workspaces.find((w) => w.path === ws.root)).toMatchObject({ openDecisions: waiting, openRequests: { waiting: waiting - 1, responding } });
          const overview = (await (await request.get(`${ws.url}api/overview`)).json()) as OverviewData;
          expect(overview.attention).toEqual({ hasFile: true, waiting, responding });
        };

        await expectCounts(1, 0);
        await sendFromTowerPage(page, ws, text);
        const id = await requestIdOf(request, ws, text);
        await expectReceived(`REQUEST ${id} #1 from the owner`);
        await expectCounts(1, 1);
        await expect(row).toContainText('main is responding');
        await expect(row).not.toContainText(/waiting/i);
        // What needs the owner comes first.
        expect(await groupNames()).toEqual(['Decisions', 'Responding']);
        await expect(dashboard.getByRole('article', { name: text, exact: true })).toContainText('main is responding', { timeout: 10_000 });
        expect(await scrollsSideways(page)).toBe(false);
        await closeRows(page);
        await screenshot(page, `responding-attention-${viewport.width}`);
        await dashboard.screenshot({ path: test.info().outputPath(`responding-dashboard-${viewport.width}.png`), fullPage: true });

        // The other two tabs that count: the Overview's heading and table, and the workspace's chips.
        await page.getByRole('tab', { name: /^Overview/ }).click();
        await expect(page.getByRole('link', { name: 'Attention · 1 waiting · 1 responding' })).toBeVisible();
        await screenshot(page, `responding-overview-${viewport.width}`);
        await page.getByRole('tab', { name: /^Workspaces/ }).click();
        const chips = page.locator('#machine-tab-panel-workspaces');
        await expect(chips.getByText('1 waiting on you', { exact: true })).toBeVisible();
        await expect(chips.getByText('1 responding', { exact: true })).toBeVisible();
        await screenshot(page, `responding-workspaces-${viewport.width}`);
        await showTowerAttention(page);

        // The owner is typing a follow-up when the answer moves the row up: the cursor goes with it.
        const box = (await openRow(row, text)).getByRole('textbox', { name: 'Ask main', exact: true });
        await box.pressSequentially('And the ');
        await answerAsMain(request, ws, id, 1, 'Two: the **migration** test and the Windows run.');
        await expectCounts(2, 0);
        expect(await groupNames()).toEqual(['Requests', 'Decisions']);
        await expect(box).toBeFocused();
        await page.keyboard.type('owners');
        await expect(box).toHaveValue('And the owners');
        await box.fill('');
        await closeRows(page);
        await expect(row).toContainText('answered');
        await expect(row).not.toContainText('responding');
        await screenshot(page, `answered-attention-${viewport.width}`);
        await dashboard.screenshot({ path: test.info().outputPath(`answered-dashboard-${viewport.width}.png`), fullPage: true });
        for (const open of [page, dashboard]) expect(await open.evaluate(() => document.documentElement.dataset.loadedOnce)).toBe('yes');

        if (viewport === PHONE) {
          // Every label at its longest, on a narrow phone: all four tabs stay in reach, none off the side.
          await page.setViewportSize({ width: 360, height: 740 });
          await page.evaluate(() => {
            (window as unknown as { showMachineTabCounts: (counts: Record<string, string>) => void })
              .showMachineTabCounts({ decisions: '12', stuck: '2 stuck', responding: '3 responding' });
          });
          await expect(label).toHaveText('Attention 12 2 stuck 3 responding');
          for (const tab of await page.locator('#machine-tabs [role="tab"]').all()) await expect(tab).toBeInViewport({ ratio: 1 });
          expect(await scrollsSideways(page)).toBe(false);
          await screenshot(page, 'longest-labels-360');
        }
      });
    });
  }

  for (const [width, viewport] of WIDTHS) {
    test(`on ${width}: a request whose message is held counts as responding; dismissed, it waits on the owner until they ask again (Issue #2295)`, async ({ page, context, request }) => {
      await page.setViewportSize(viewport);
      const dashboard = await context.newPage();
      await dashboard.setViewportSize(viewport);
      await withMain(request, { decisionsFile: true, listed: true }, async (ws) => {
        // A shell keeps the workspace running while main's terminal is closed, so its messages are held.
        const shell = await request.post(`${ws.url}api/tabs/shell`, { data: {} });
        expect(shell.ok(), await shell.text()).toBe(true);
        expect((await request.delete(`${ws.url}api/tabs/architect`)).status()).toBe(204);
        await openTowerAttention(page);
        await openWorkspaceAttention(dashboard, ws);

        const text = `Compare the two backup plans (${viewport.width})`;
        const row = requestRow(page, ws, text);
        const groupNames = () => page.locator('#machine-tab-panel-decisions').getByRole('group', { name: /^(Requests|Decisions|Responding)$/ })
          .evaluateAll((all) => all.map((group) => group.getAttribute('aria-label')));
        const expectCounts = async (waiting: number, responding: number) => {
          const words = responding > 0 ? `${waiting} waiting · ${responding} responding` : `${waiting} waiting`;
          await expect(page.locator('#machine-tab-decisions')).toHaveText(`Attention ${waiting}${responding > 0 ? ` ${responding} responding` : ''}`, { timeout: 15_000 });
          await expect(page.locator('.codev-machine-decisions__header')).toHaveText(`Attention· ${words}by kind, oldest first`);
          await expect(dashboard.locator('.decisions-view .decisions-count')).toHaveText(words, { timeout: 15_000 });
          await expect(dashboard.getByRole('tab', { name: /Attention/ })).toHaveAttribute('title', `Attention: ${waiting} waiting on you${responding > 0 ? `, ${responding} responding` : ''}`, { timeout: 15_000 });
          const machine = (await (await request.get(`${TOWER_URL}/api/machine`)).json()) as MachineStatus;
          expect(machine.workspaces.find((w) => w.path === ws.root)).toMatchObject({ openDecisions: waiting, openRequests: { waiting: waiting - 1, responding } });
        };

        await sendFromTowerPage(page, ws, text);
        const id = await requestIdOf(request, ws, text);
        await closeRows(page);
        await expect(row).toContainText('not yet with main', { timeout: 15_000 });
        await expectCounts(1, 1);
        expect(await groupNames()).toEqual(['Decisions', 'Responding']);

        // What `afx inbox dismiss` does, to the one message held for this workspace's main.
        const held = (await (await request.get(`${TOWER_URL}/api/inbox?workspace=${encodeURIComponent(ws.root)}`)).json()) as HeldMessage[];
        const toMain = held.filter((message) => message.toAgent === 'main');
        expect(toMain).toHaveLength(1);
        const dismissed = await request.post(`${TOWER_URL}/api/inbox/${toMain[0].id}/dismiss`);
        expect(dismissed.ok(), await dismissed.text()).toBe(true);
        await expect(row).toContainText('main did not get it', { timeout: 15_000 });
        await expectCounts(2, 0);
        expect(await groupNames()).toEqual(['Requests', 'Decisions']);
        await expect(dashboard.getByRole('group', { name: 'Requests' }).getByRole('article', { name: text, exact: true })).toContainText('main did not get this. Ask again.');
        expect(await scrollsSideways(page)).toBe(false);
        await screenshot(page, `dismissed-attention-${viewport.width}`);

        // Asked again, it is on its way once more; then the owner ends it.
        const card = await openRow(row, text);
        await reply(card, 'Are you there?');
        await expectCounts(1, 1);
        expect(await groupNames()).toEqual(['Decisions', 'Responding']);
        await card.getByRole('button', { name: 'Done', exact: true }).click();
        await expectCounts(1, 0);
        expect(await threadOpen(request, ws, id)).toBe(false);
      });
    });
  }

  test('on the Workspaces tab, the label and the chips follow a request of a workspace with no decisions file (Issue #2295)', async ({ page, request }) => {
    await page.setViewportSize(PHONE);
    await withMain(request, { decisionsFile: false, listed: true }, async (ws) => {
      const text = 'Check the nightly backup ran';
      await openTowerAttention(page);
      await sendFromTowerPage(page, ws, text);
      const id = await requestIdOf(request, ws, text);
      await page.getByRole('tab', { name: /^Workspaces/ }).click();
      const label = page.locator('#machine-tab-decisions');
      const chips = page.locator('#machine-tab-panel-workspaces');
      await expect(label).toHaveText('Attention 1 responding', { timeout: 15_000 });
      await expect(chips.getByText('1 responding', { exact: true })).toBeVisible();
      await expect(chips.getByText(/waiting on you/)).toHaveCount(0);
      // The decisions are not read on this tab: GET /api/machine alone brings the answer.
      await answerAsMain(request, ws, id, 1, 'It ran at 3 am and finished.');
      await expect(label).toHaveText('Attention 1', { timeout: 45_000 });
      await expect(chips.getByText('1 waiting on you', { exact: true })).toBeVisible();
      await expect(chips.getByText('1 responding', { exact: true })).toHaveCount(0);
    });
  });
});
