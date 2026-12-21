/**
 * Spec 2496: the owner puts open items on ice, end to end: a real Tower serving the built pages, a real
 * browser, and a `main` that is the claude stand-in, with the requests suites' helpers and isolation
 * (`requests-suite.ts`).
 *
 * Each scenario runs on a phone first, then on a desktop: from the Tower page, and from the workspace's own
 * Attention tab. An item is put on ice from its card: the count drops, it is in the On ice group, and `main`
 * gets one `ON ICE` line. Bring back restores it and sends one `OFF ICE`. One put on ice until a day, from the
 * card's day field, says that day. One put on ice a few seconds ahead (through the route: the page offers
 * days only) comes back by itself, with no reload, and `main` is told its date came. Last, Put on ice… parks
 * every open item of the workspace at once.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     CODEV_TEST_ISOLATION=1 npx playwright test --config playwright.decisions.config.ts spec-2496
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './tower-auth.js';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { DecisionItem } from '@cluesmith/codev-types';
import {
  DEFAULT_FILE,
  openTowerAttention,
  openWorkspaceAttention,
  receivedByMain,
  screenshot,
  scrollsSideways,
  useStandInMain,
  WIDTHS,
  withMain,
  Workspace,
} from './requests-suite.js';

useStandInMain();

/** Three open items: two `main` asks, one `web` asks. No `web` runs here, so its lines go to `main`, as a question would. */
const ITEMS = `# Pending owner decisions — all architects (hub: main)

## Open

### main-3 · 2026-12-13 21:38 UTC · Merge the onboarding scan fix?

- **Problem:** the onboarding scan skipped accounts that connect after onboarding.

**Your word:** \`accept\` / \`rework\` / \`hold\`

### main-4 · 2026-12-14 09:10 UTC · Rotate the staging keys this week?

- **Problem:** the staging keys are a year old.

**Your word:** \`accept\` / \`later\`

### web-2 · 2026-12-15 11:00 UTC · Keep the old export column names?

- **Problem:** two customers parse the export by column name.

**Your word:** \`keep\` / \`rename\`
`;

const QUESTION: Record<string, string> = {
  'main-3': 'Merge the onboarding scan fix?',
  'main-4': 'Rotate the staging keys this week?',
  'web-2': 'Keep the old export column names?',
};

/** Write the three items, and have Tower record them: a list is recorded once it reads the same for a second. */
async function fileItems(request: APIRequestContext, ws: Workspace): Promise<void> {
  writeFileSync(join(ws.root, DEFAULT_FILE), ITEMS);
  await expect.poll(async () => (await readItems(request, ws)).map((item) => item.id), { timeout: 10_000 }).toEqual(['main-3', 'main-4', 'web-2']);
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  await readItems(request, ws);
}

async function readItems(request: APIRequestContext, ws: Workspace): Promise<DecisionItem[]> {
  const res = await request.get(`${ws.url}api/decisions`);
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { document: { items: DecisionItem[] } }).document.items;
}

async function onIceIds(request: APIRequestContext, ws: Workspace): Promise<string[]> {
  return (await readItems(request, ws)).filter((item) => item.onIce).map((item) => item.id);
}

/** The ice lines `main` received since `from` (an index into everything it received). */
function iceLines(from: number): string[] {
  return receivedByMain().slice(from).flatMap((text) => text.split('\n')).filter((line) => /^(ON|OFF) ICE /.test(line));
}

/** What differs between the two pages. */
interface Place {
  name: string;
  short: string;
  /** Shows the page, with `ws`'s items alone where it shows several workspaces'. */
  open(page: Page, ws: Workspace): Promise<void>;
  /** The page's own count of what waits on the owner in `ws`. */
  count(page: Page, ws: Workspace): Locator;
  /** The open item's card, shown. */
  card(page: Page, ws: Workspace, id: string): Promise<Locator>;
  /** The On ice group. */
  group(page: Page): Locator;
  /** The On ice group's row of item `id`. */
  icedRow(page: Page, ws: Workspace, id: string): Locator;
  /** Put on ice… for every open item of `ws`, until the owner says. */
  iceAll(page: Page, ws: Workspace, n: number): Promise<void>;
}

/** On the Tower page: the menu that narrows the list to one workspace. */
function workspaceMenu(page: Page): Locator {
  return page.locator('#machine-tab-panel-decisions').getByRole('combobox', { name: 'Workspace', exact: true });
}

function towerFold(page: Page, ws: Workspace, id: string): Locator {
  return page.getByRole('button', { name: new RegExp(`^(Show|Hide) ${ws.name} › ${id}$`) });
}

const PLACES: Place[] = [
  {
    name: 'the Tower page',
    short: 'tower',
    async open(page, ws) {
      await openTowerAttention(page);
      await workspaceMenu(page).selectOption(ws.root);
    },
    count: (page, ws) => workspaceMenu(page).locator(`option[value="${ws.root}"]`),
    async card(page, ws, id) {
      const row = page.locator('#machine-tab-panel-decisions li.codev-machine-decision')
        .filter({ has: towerFold(page, ws, id) })
        .filter({ hasNot: page.locator('.codev-machine-decision__bring-back') });
      const chevron = row.locator('.codev-machine-chevron');
      await expect(chevron).toBeVisible({ timeout: 15_000 });
      await expect(async () => {
        if ((await chevron.getAttribute('aria-expanded')) !== 'true') await chevron.click();
        await expect(chevron).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
      }).toPass({ timeout: 10_000 });
      const card = row.getByRole('article', { name: QUESTION[id], exact: true });
      await expect(card).toBeVisible();
      return card;
    },
    group: (page) => page.locator('#machine-tab-panel-decisions .codev-machine-decisions__on-ice'),
    icedRow: (page, ws, id) => page.locator('.codev-machine-decisions__on-ice li.codev-machine-decision').filter({ has: towerFold(page, ws, id) }),
    async iceAll(page, ws, n) {
      await page.locator('#machine-tab-panel-decisions').getByRole('button', { name: 'Put on ice…', exact: true }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Put on ice' });
      await expect(dialog).toBeVisible();
      const which = dialog.getByRole('combobox', { name: 'Workspace' });
      if (await which.count() > 0) await which.selectOption({ label: ws.name });
      await dialog.getByRole('radio', { name: `All open items (${n})` }).check();
      await expect(dialog.getByRole('radio', { name: 'until I say' })).toBeChecked();
      await screenshot(page, `ice-tower-batch-${page.viewportSize()!.width}`);
      await dialog.getByRole('button', { name: 'Put on ice', exact: true }).click();
      await expect(dialog).toHaveCount(0, { timeout: 15_000 });
    },
  },
  {
    name: "the workspace's Attention tab",
    short: 'tab',
    open: openWorkspaceAttention,
    count: (page) => page.locator('.decisions-view').getByText(/^\d+ waiting$/),
    async card(page, _ws, id) {
      const card = page.locator('.decisions-view article.decisions-card')
        .filter({ hasNot: page.locator('.decisions-ice[data-on-ice]') })
        .filter({ has: page.getByRole('heading', { name: QUESTION[id], exact: true }) });
      await expect(card).toBeVisible({ timeout: 15_000 });
      return card;
    },
    group: (page) => page.locator('.decisions-on-ice'),
    icedRow: (page, _ws, id) => page.locator('.decisions-on-ice-row').filter({ has: page.getByRole('button', { name: QUESTION[id], exact: true }) }),
    async iceAll(page, _ws, n) {
      await page.locator('.decisions-view').getByRole('button', { name: 'Put on ice…', exact: true }).click();
      const form = page.getByRole('group', { name: 'Put on ice' });
      await form.getByRole('radio', { name: `All open items (${n})` }).check();
      await expect(form.getByRole('radio', { name: 'until I say' })).toBeChecked();
      await screenshot(page, `ice-tab-batch-${page.viewportSize()!.width}`);
      await form.getByRole('button', { name: 'Put on ice', exact: true }).click();
      await expect(form).toHaveCount(0, { timeout: 15_000 });
    },
  },
];

/** `count` reads as `n` waiting: "<name> (n)" in the Tower page's menu, "n waiting" on the tab. */
async function expectCount(count: Locator, n: number): Promise<void> {
  await expect(count).toHaveText(new RegExp(`(\\(${n}\\)|^${n} waiting)$`), { timeout: 15_000 });
}

/** The day after tomorrow, as a date field takes it, and as the page says it. */
function dayAfterTomorrow(): { field: string; said: string } {
  const now = new Date();
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    field: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    said: at.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }),
  };
}

test.describe('Spec 2496: the owner puts items on ice', () => {
  test.setTimeout(240_000);

  for (const place of PLACES) {
    for (const [width, viewport] of WIDTHS) {
      test(`on ${width}, from ${place.name}: Put on ice parks it, Bring back and its date return it, Put on ice… parks them all`, async ({ page, request }) => {
        await page.setViewportSize(viewport);
        const shot = (name: string) => screenshot(page, `ice-${place.short}-${name}-${viewport.width}`);
        // The second workspace keeps the Tower page's workspace menu, by which its count is read.
        await withMain(request, { decisionsFile: true, listed: true }, async (ws) => withMain(request, { decisionsFile: true, listed: true }, async () => {
          const from = receivedByMain().length;
          await fileItems(request, ws);
          await place.open(page, ws);
          await expectCount(place.count(page, ws), 3);
          await expect(place.group(page)).toHaveCount(0);

          // Put on ice, until the owner says: one press.
          const card = await place.card(page, ws, 'main-3');
          const put = card.getByRole('button', { name: 'Put on ice', exact: true });
          await put.scrollIntoViewIfNeeded();
          await shot('card');
          await put.click();
          const group = place.group(page);
          await expect(group).toBeVisible({ timeout: 15_000 });
          await expect(group.locator('summary')).toHaveText(/^On ice\s*1$/);
          await expectCount(place.count(page, ws), 2);
          expect(await onIceIds(request, ws)).toEqual(['main-3']);
          await expect.poll(() => iceLines(from), { timeout: 30_000 }).toEqual(['ON ICE main-3: parked by the owner, not answered']);
          await group.locator('summary').click();
          const row = place.icedRow(page, ws, 'main-3');
          await expect(row).toContainText('until you say');
          expect(await scrollsSideways(page)).toBe(false);
          await row.scrollIntoViewIfNeeded();
          await shot('on-ice');

          // Bring back.
          await row.getByRole('button', { name: 'Bring back', exact: true }).first().click();
          await expect(place.group(page)).toHaveCount(0, { timeout: 15_000 });
          await expectCount(place.count(page, ws), 3);
          expect(await onIceIds(request, ws)).toEqual([]);
          await expect.poll(() => iceLines(from), { timeout: 30_000 }).toEqual([
            'ON ICE main-3: parked by the owner, not answered',
            'OFF ICE main-3: brought back by the owner',
          ]);

          // Until a day, from the card's day field: the row says the day.
          const day = dayAfterTomorrow();
          const dated = await place.card(page, ws, 'web-2');
          await dated.getByRole('button', { name: 'until…', exact: true }).click();
          await dated.getByLabel('Back on').fill(day.field);
          await dated.getByRole('button', { name: 'Put on ice', exact: true }).click();
          await expect(place.group(page)).toBeVisible({ timeout: 15_000 });
          await expectCount(place.count(page, ws), 2);
          await place.group(page).locator('summary').click();
          const datedRow = place.icedRow(page, ws, 'web-2');
          await expect(datedRow).toContainText(`until ${day.said}`);
          await expect.poll(() => iceLines(from).slice(2), { timeout: 30_000 }).toEqual([
            expect.stringMatching(/^ON ICE web-2: parked by the owner, not answered, until \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/),
          ]);
          await datedRow.scrollIntoViewIfNeeded();
          await shot('dated');
          await datedRow.getByRole('button', { name: 'Bring back', exact: true }).first().click();
          await expect(place.group(page)).toHaveCount(0, { timeout: 15_000 });
          await expectCount(place.count(page, ws), 3);
          await expect.poll(() => iceLines(from).slice(3), { timeout: 30_000 }).toEqual(['OFF ICE web-2: brought back by the owner']);

          // A few seconds ahead: it comes back by itself, with no reload, and main is told its date came.
          const soon = await request.post(`${ws.url}api/decisions/ice`, { data: { ids: ['main-4'], until: new Date(Date.now() + 4_000).toISOString() } });
          expect(soon.ok(), await soon.text()).toBe(true);
          await expect(place.group(page)).toBeVisible({ timeout: 15_000 });
          await expectCount(place.count(page, ws), 2);
          await expect(place.group(page)).toHaveCount(0, { timeout: 30_000 });
          await expectCount(place.count(page, ws), 3);
          await expect.poll(() => iceLines(from).slice(4), { timeout: 30_000 }).toEqual([
            expect.stringMatching(/^ON ICE main-4: parked by the owner, not answered, until \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/),
            'OFF ICE main-4: its date came',
          ]);

          // Put on ice…: every open item of the workspace at once, a line each to main (the stand-in records a
          // message's lines one by one, so that they share one message is the unit tests' to show).
          await place.iceAll(page, ws, 3);
          await expect(place.group(page).locator('summary')).toHaveText(/^On ice\s*3$/, { timeout: 15_000 });
          expect((await onIceIds(request, ws)).sort()).toEqual(['main-3', 'main-4', 'web-2']);
          await expect.poll(() => iceLines(from).slice(6), { timeout: 30_000 }).toEqual([
            'ON ICE main-3: parked by the owner, not answered',
            'ON ICE main-4: parked by the owner, not answered',
            'ON ICE web-2: parked by the owner, not answered',
          ]);
          await place.group(page).locator('summary').click();
          expect(await scrollsSideways(page)).toBe(false);
          await place.group(page).scrollIntoViewIfNeeded();
          await shot('all');
        }));
      });
    }
  }
});
