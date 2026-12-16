/**
 * Spec 2388, plan phase 4: the account's coordinator question on the Tower page's Attention tab, in a
 * real browser, through a stand-in for Codev Cloud's path prefix that marks every request as the tunnel
 * does. Phone width first (390 px), then desktop (1440 px).
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower with directories of its own
 * (never port 4100, never reused). That Tower holds no Codev Cloud registration, so it asks no question
 * itself: the question comes from route-mocking the page's Attention read (`api/machine/decisions`), the
 * real report with `coordinatorQuestion` laid on, and Tower's answers to the question's post are
 * route-mocked where a case needs one taken. One post goes through to the real route, as the browser
 * sends it, through the stand-in with the tunnel's mark: it is not refused for coming through Codev
 * Cloud, nor by the JSON and cross-site checks, and Tower's refusal (no registration) is the line the
 * page shows. Nothing is granted or recorded: the Tower has no registration to bind anything to.
 *
 * What is proven, rendered: the question above everything else, naming the coordinator; the confirming
 * press and Cancel, with the focus moving between them; the request body as the page sent it; a refusal
 * line; the question gone after a success; the Attention label's count and the Overview's line, which
 * leads to the question. No pictures: Phase 5's are of the real path.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts spec-2388
 */

import { test, expect, type Browser, type Page, type Request } from '@playwright/test';
import type { MachineCoordinatorQuestion, MachineDecisionsReport } from '@cluesmith/codev-types';
import { startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

const QUESTION: MachineCoordinatorQuestion = {
  name: 'hub',
  towerId: '01JHUB0000000000000000000A',
  registration: { serverUrl: 'https://cloud.example', towerId: '01JSELF0000000000000000AAA' },
  remoteMessaging: 'off',
};
const HEADING = "Codev Cloud names hub as your account's coordinator.";
const SWITCH_SENTENCE = 'This turns remote messaging on.';

let standIn: PrefixStandIn;

test.beforeAll(async () => {
  standIn = await startPrefixStandIn({ towerPort: Number(process.env.TOWER_TEST_PORT), tower: 'home-tower', tunnelMarker: true });
});

test.afterAll(async () => {
  await standIn?.close();
});

/** What the page's Attention read is mocked to ask, and the posts of an answer it made. */
interface Mocked {
  /** Laid on the real report while set; null once Tower would have taken an answer. */
  question: MachineCoordinatorQuestion | null;
  posts: Request[];
}

/**
 * A page through the stand-in at `size`, with the Attention read carrying `mocked.question`. `answer`:
 * what Tower says to the question's post; `real` lets it through to the throwaway Tower.
 */
async function openPage(browser: Browser, size: { width: number; height: number }, mocked: Mocked, answer: 'allow' | 'deny' | 'real'): Promise<Page> {
  const context = await browser.newContext({ baseURL: standIn.base, viewport: size });
  const page = await context.newPage();
  await page.route('**/api/machine/decisions', async (route) => {
    const response = await route.fetch();
    const report = (await response.json()) as MachineDecisionsReport;
    await route.fulfill({ response, json: { ...report, coordinatorQuestion: mocked.question } });
  });
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/api/peer/coordinator')) mocked.posts.push(request);
  });
  // A real answer goes as the browser sends it, its own headers and all, untouched by an interception.
  if (answer !== 'real') {
    await page.route('**/api/peer/coordinator', async (route) => {
      mocked.question = null;
      return route.fulfill({
        status: 200,
        json: { answer, recorded: true, changes: [], removed: [], switchChanged: answer === 'allow', cloudReport: null, releasedWaiting: 0, coordinator: {} },
      });
    });
  }
  await page.goto('./');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('codev-tower-key') !== null)).toBe(true);
  return page;
}

const tab = (page: Page, name: 'Overview' | 'Attention') => page.getByRole('tab', { name: new RegExp(`^${name}\\b`) });
const label = (page: Page) => page.locator('#machine-tab-decisions');
const question = (page: Page) => page.getByRole('group', { name: HEADING });
/** The Attention tab's section (the Overview's block has its own, under a longer heading). */
const attention = (page: Page) => page.getByRole('region', { name: 'Attention', exact: true });

/** Close the page's browser, a read the mock is still answering let go first (the Attention read runs every 2 s). */
async function closePage(page: Page): Promise<void> {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.context().close();
}

async function showAttention(page: Page): Promise<void> {
  await tab(page, 'Attention').click();
  await expect(tab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
}

/** The one post's URL, headers and body, as the browser sent it. */
function sent(request: Request) {
  return { url: request.url(), method: request.method(), type: request.headers()['content-type'], body: request.postDataJSON() as unknown };
}

for (const [width, size] of [['390 px', PHONE], ['1440 px', DESKTOP]] as const) {
  test.describe(`at ${width}, through Codev Cloud's prefix`, () => {
    test('the question is counted on the label and leads the Overview; its line lands on it, above everything else', async ({ browser }) => {
      const mocked: Mocked = { question: QUESTION, posts: [] };
      const page = await openPage(browser, size, mocked, 'allow');
      await expect(label(page)).toHaveText('Attention 1', { timeout: 15_000 });
      const overview = page.getByRole('tabpanel', { name: /^Overview/ });
      const first = overview.locator('.codev-machine-overview__lines > li').first();
      await expect(first).toContainText('hub');
      await expect(first).toContainText('Coordinator');
      await first.getByRole('link').click();
      await expect(tab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
      await expect(question(page)).toBeFocused();
      await expect(question(page)).toContainText('Allow it to message every architect on this Tower and read this Tower and its Attention items?');
      // First in the section: before anything else drawn under its heading.
      await expect(attention(page).locator('header + div + *')).toHaveAttribute('data-row-key', 'coordinator');
      await expect(attention(page).getByText('Nothing needs your attention.')).toHaveCount(0);
      // The block fits the page's width: nothing pushes it sideways.
      const box = await question(page).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
      expect(mocked.posts).toHaveLength(0);
      await closePage(page);
    });

    test('Allow… asks again with the confirming words; Cancel sends nothing; "Allow hub" sends the answer and the question goes', async ({ browser }) => {
      const mocked: Mocked = { question: QUESTION, posts: [] };
      const page = await openPage(browser, size, mocked, 'allow');
      await showAttention(page);
      await question(page).getByRole('button', { name: 'Allow…' }).click();
      const words = question(page).locator('.codev-machine-coordinator__confirm-words');
      await expect(words).toContainText("Allow hub, your account's coordinator, to message every architect on this Tower");
      await expect(words).toContainText(SWITCH_SENTENCE);
      await expect(words).toContainText('The permission follows the role');
      // Asked once: the confirming words stand in place of the short question.
      await expect(question(page).locator('.codev-machine-coordinator__question')).toHaveCount(0);
      await expect(question(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
      await question(page).getByRole('button', { name: 'Cancel' }).click();
      await expect(words).toHaveCount(0);
      await expect(question(page).locator('.codev-machine-coordinator__question')).toHaveCount(1);
      await expect(question(page).getByRole('button', { name: 'Allow…' })).toBeFocused();
      expect(mocked.posts).toHaveLength(0);

      await question(page).getByRole('button', { name: 'Allow…' }).click();
      await question(page).getByRole('button', { name: 'Allow hub' }).click();
      await expect(question(page)).toHaveCount(0);
      expect(mocked.posts.map(sent)).toEqual([{
        url: `${standIn.base}api/peer/coordinator`,
        method: 'POST',
        type: 'application/json',
        body: { answer: 'allow', registration: QUESTION.registration, humanApproved: true, via: 'page' },
      }]);
      // The next read asks it no more: the label's count goes with it.
      await expect(label(page)).toHaveText('Attention', { timeout: 15_000 });
      await expect(attention(page).getByText('Nothing needs your attention.')).toBeVisible();
      await closePage(page);
    });

    test('Deny sends a person\'s no in one press, and the question goes', async ({ browser }) => {
      const mocked: Mocked = { question: { ...QUESTION, remoteMessaging: 'on' }, posts: [] };
      const page = await openPage(browser, size, mocked, 'deny');
      await showAttention(page);
      await question(page).getByRole('button', { name: 'Deny' }).click();
      await expect(question(page)).toHaveCount(0);
      expect(mocked.posts.map((post) => post.postDataJSON())).toEqual([{ answer: 'deny', registration: QUESTION.registration, humanApproved: true, via: 'page' }]);
      await closePage(page);
    });

    test("Tower's refusal through the tunnel is the line under the question, which stays", async ({ browser }) => {
      const mocked: Mocked = { question: QUESTION, posts: [] };
      const page = await openPage(browser, size, mocked, 'real');
      await showAttention(page);
      await question(page).getByRole('button', { name: 'Deny' }).click();
      // Past the tunnel, the JSON check and the cross-site check, to the registration this Tower does not hold.
      await expect(question(page).getByRole('alert')).toHaveText(
        "This Tower holds no Codev Cloud registration, which an answer about the account's coordinator is bound to. Connect it with: afx tower connect",
        { timeout: 15_000 },
      );
      await expect(question(page).getByRole('button', { name: 'Deny' })).toBeEnabled();
      await expect(question(page).getByRole('button', { name: 'Deny' })).toBeFocused();
      await expect(label(page)).toHaveText('Attention 1');
      expect(mocked.posts).toHaveLength(1);
      expect(sent(mocked.posts[0]).type).toBe('application/json');
      // The stand-in passed it on, marked as the tunnel marks what it carries.
      expect(standIn.requests.some((request) => request.path.endsWith('/api/peer/coordinator') && request.status === 409)).toBe(true);
      await closePage(page);
    });
  });
}
