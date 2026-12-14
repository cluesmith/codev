/**
 * Spec 2299: the owner tracks a request, end to end: a real Tower serving the built pages, a real
 * browser, and a `main` that is the claude stand-in, as in `spec-2269-requests.test.ts`, whose helpers
 * (`requests-suite.ts`) and isolation this suite shares. The test answers for `main` through the answer
 * route.
 *
 * Each scenario runs on a phone first, then on a desktop: from the Tower page, and from the workspace's
 * own Attention tab. An answered request is tracked: the count drops, it is under Tracking, and the
 * Machine Manager is owed one `TRACK` line. A reply from there leaves it there; a new answer brings it
 * back, marked. Tracked again, it comes back while the owner is typing on it, and the cursor goes with it.
 * Then it is ended from the group, which owes the Machine Manager one `DONE`.
 *
 * This config's Tower has its Machine Manager off, so the lines are read from the inbox, held. Their
 * delivery is `spec-2299-manager-line.test.ts`.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     CODEV_TEST_ISOLATION=1 npx playwright test --config playwright.decisions.config.ts spec-2299
 */

import { test, expect } from './tower-auth.js';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { HeldMessage } from '@cluesmith/codev-types';
import {
  answerAsMain,
  expectReceived,
  openRow,
  openTowerAttention,
  openWorkspaceAttention,
  readRequests,
  receivedByMain,
  reply,
  requestIdOf,
  requestRow,
  screenshot,
  scrollsSideways,
  sendFromTowerPage,
  threadEntries,
  threadOpen,
  TOWER_URL,
  useStandInMain,
  WIDTHS,
  withMain,
  Workspace,
} from './requests-suite.js';

useStandInMain();

/** The lines the Machine Manager is owed about request `id`, oldest first. */
async function managerLines(request: APIRequestContext, id: string): Promise<string[]> {
  const held = await request.get(`${TOWER_URL}/api/inbox?scope=machine`);
  expect(held.ok(), await held.text()).toBe(true);
  const lines: string[] = [];
  for (const { id: messageId, toAgent } of (await held.json()) as HeldMessage[]) {
    expect(toAgent).toBe('manager');
    const shown = await request.get(`${TOWER_URL}/api/inbox/${messageId}`);
    const { body } = (await shown.json()) as { body: string };
    if (body.includes(id)) lines.push(body);
  }
  return lines;
}

const track = (card: Locator) => card.getByRole('button', { name: 'Track', exact: true });
const done = (card: Locator) => card.getByRole('button', { name: 'Done', exact: true });

/** What differs between the two pages: where the request is while open, and while tracked. */
interface Place {
  name: string;
  /** Shows the page, with `ws`'s requests alone where it shows several workspaces'. */
  open(page: Page, ws: Workspace): Promise<void>;
  /** The page's own count of what waits on the owner in `ws`. */
  count(page: Page, ws: Workspace): Locator;
  /** Sends a request titled `title`, and returns its card. */
  send(page: Page, ws: Workspace, title: string): Promise<Locator>;
  /** The open request's card, shown. */
  card(page: Page, ws: Workspace, title: string): Promise<Locator>;
  /** The Tracking group. */
  group(page: Page): Locator;
}

const PLACES: Place[] = [
  {
    name: 'the Tower page',
    async open(page, ws) {
      await openTowerAttention(page);
      // The other workspace keeps the menu on the page; choosing this one leaves its requests alone.
      await workspaceMenu(page).selectOption(ws.root);
    },
    count: (page, ws) => workspaceMenu(page).locator(`option[value="${ws.root}"]`),
    async send(page, ws, title) {
      await sendFromTowerPage(page, ws, title);
      return this.card(page, ws, title);
    },
    card: (page, ws, title) => openRow(requestRow(page, ws, title), title),
    group: (page) => page.locator('#machine-tab-panel-decisions .codev-machine-decisions__tracking'),
  },
  {
    name: "the workspace's Attention tab",
    open: openWorkspaceAttention,
    count: (page) => page.locator('.decisions-view').getByText(/^\d+ waiting$/),
    async send(page, ws, title) {
      const form = page.locator('form.decisions-request');
      const box = form.getByRole('textbox', { name: `Ask ${ws.name}'s main architect`, exact: true });
      await box.fill(title);
      await form.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(box).toHaveValue('', { timeout: 10_000 });
      return this.card(page, ws, title);
    },
    async card(page, _ws, title) {
      const card = page.getByRole('group', { name: /^(Requests|Responding)$/ }).getByRole('article', { name: title, exact: true });
      await expect(card).toBeVisible({ timeout: 15_000 });
      return card;
    },
    group: (page) => page.locator('.decisions-tracking'),
  },
];

/** On the Tower page: the menu that narrows the list to one workspace. */
function workspaceMenu(page: Page): Locator {
  return page.locator('#machine-tab-panel-decisions').getByRole('combobox', { name: 'Workspace', exact: true });
}

/** `count` reads as `n` waiting: "main-page (n)" in the Tower page's menu, "n waiting" on the tab. */
async function expectCount(count: Locator, n: number): Promise<void> {
  await expect(count).toHaveText(new RegExp(`(\\(${n}\\)|^${n} waiting)$`), { timeout: 15_000 });
}

test.describe('Spec 2299: the owner tracks a request', () => {
  test.setTimeout(240_000);

  for (const place of PLACES) {
    for (const [width, viewport] of WIDTHS) {
      test(`on ${width}, from ${place.name}: Track sets it aside, a new answer brings it back, and Done ends it`, async ({ page, request }) => {
        await page.setViewportSize(viewport);
        const shot = (name: string) => screenshot(page, `track-${place.name.includes('Tower') ? 'tower' : 'tab'}-${name}-${viewport.width}`);
        // Each workspace has one open item, so it waits on the owner before any request does.
        await withMain(request, { decisionsFile: true, listed: true }, async (ws) => withMain(request, { decisionsFile: true, listed: true }, async () => {
          const title = `Find out why the nightly build is slow (${viewport.width})`;
          await place.open(page, ws);
          await expectCount(place.count(page, ws), 1);
          const sent = await place.send(page, ws, title);
          const id = await requestIdOf(request, ws, title);
          await expectReceived(`REQUEST ${id} #1 from the owner`);
          await answerAsMain(request, ws, id, 1, 'Started: the cache is cold each night. A fix is in review.');
          await expect(threadEntries(sent).nth(1)).toContainText('Started: the cache is cold', { timeout: 15_000 });
          await expectCount(place.count(page, ws), 2);
          await expect(place.group(page)).toHaveCount(0);
          // Side by side, Track first.
          const [trackBox, doneBox] = [(await track(sent).boundingBox())!, (await done(sent).boundingBox())!];
          expect(Math.abs(trackBox.y - doneBox.y)).toBeLessThan(2);
          expect(trackBox.x + trackBox.width).toBeLessThanOrEqual(doneBox.x);
          await track(sent).scrollIntoViewIfNeeded();
          await shot('button');

          // Track: it leaves the list and the count, and is in the collapsed group, with no reload.
          await track(sent).click();
          const group = place.group(page);
          await expect(group).toBeVisible({ timeout: 15_000 });
          await expect(group).not.toHaveAttribute('open');
          await expect(group.locator('summary')).toHaveText(/^Tracking\s*1$/);
          await expectCount(place.count(page, ws), 1);
          await expect(page.getByRole('article', { name: title, exact: true })).toHaveCount(0);
          const requests = await readRequests(request, ws);
          expect([requests.open.map((r) => r.id), requests.tracked!.map((r) => r.id)]).toEqual([[], [id]]);
          const lines = await managerLines(request, id);
          expect(lines).toHaveLength(1);
          expect(lines[0]).toContain(`TRACK ${id}`);
          expect(lines[0]).toContain(title);
          expect(lines[0]).toMatch(new RegExp(`afx attention show ${id} --workspace ${ws.name.toLowerCase()}$`));
          expect(await scrollsSideways(page)).toBe(false);
          await group.scrollIntoViewIfNeeded();
          await shot('collapsed');

          // Opened: its thread, its box and Done, and no Track.
          await group.locator('summary').click();
          const aside = group.getByRole('article', { name: title, exact: true });
          await expect(aside).toBeVisible();
          await expect(threadEntries(aside)).toHaveCount(2);
          await expect(done(aside)).toBeVisible();
          await expect(track(aside)).toHaveCount(0);
          expect(await scrollsSideways(page)).toBe(false);
          await done(aside).scrollIntoViewIfNeeded();
          await shot('opened');

          // A reply leaves it tracked, and goes to main.
          await reply(aside, 'Which step is slowest?');
          await expectReceived(`REQUEST ${id} #2, the owner's reply`);
          await expect(group.locator('summary')).toHaveText(/^Tracking\s*1$/);
          await expectCount(place.count(page, ws), 1);

          // A new answer brings it back, marked and counted.
          await answerAsMain(request, ws, id, 2, 'The install step. The fix is merged.');
          await expect(place.group(page)).toHaveCount(0, { timeout: 15_000 });
          const back = await place.card(page, ws, title);
          await expect(back.getByText('Tracked', { exact: true })).toBeVisible();
          await expectCount(place.count(page, ws), 2);
          await back.scrollIntoViewIfNeeded();
          await shot('returned');

          // Tracked again, one more line. An answer comes while the owner types a reply in the group, on a page
          // just loaded: the card comes back open, with the words and the cursor.
          await track(back).click();
          await expect(place.group(page).locator('summary')).toHaveText(/^Tracking\s*1$/, { timeout: 15_000 });
          expect((await managerLines(request, id)).map((line) => line.split(' ')[0])).toEqual(['TRACK', 'TRACK']);
          await place.open(page, ws);
          await place.group(page).locator('summary').click();
          await aside.getByRole('textbox', { name: 'Ask main', exact: true }).pressSequentially('And the ');
          await answerAsMain(request, ws, id, 2, 'The install step. The fix is merged, and tonight was quick.');
          await expect(place.group(page)).toHaveCount(0, { timeout: 15_000 });
          const box = page.getByRole('article', { name: title, exact: true }).getByRole('textbox', { name: 'Ask main', exact: true });
          await expect(box).toBeFocused();
          await page.keyboard.type('weekend?');
          await expect(box).toHaveValue('And the weekend?');
          await box.fill('');

          // Tracked once more, then ended from the group.
          await track(page.getByRole('article', { name: title, exact: true })).click();
          await expect(place.group(page).locator('summary')).toHaveText(/^Tracking\s*1$/, { timeout: 15_000 });
          await place.group(page).locator('summary').click();
          await done(place.group(page).getByRole('article', { name: title, exact: true })).click();
          await expect(place.group(page)).toHaveCount(0, { timeout: 15_000 });
          await expectCount(place.count(page, ws), 1);
          expect(await threadOpen(request, ws, id)).toBe(false);
          expect((await managerLines(request, id)).map((line) => line.split(' ')[0])).toEqual(['TRACK', 'TRACK', 'TRACK', 'DONE']);
          // main's answer was the last word, so main is told nothing.
          expect(receivedByMain().some((line) => line.includes(`DONE ${id}`))).toBe(false);
        }));
      });
    }
  }
});
