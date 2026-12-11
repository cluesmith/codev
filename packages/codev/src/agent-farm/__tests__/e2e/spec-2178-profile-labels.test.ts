/**
 * Spec 2178 plan phase 6 (R7): the dashboard shows the profile each agent was started on, as a tag
 * only where it says something out of the ordinary (Issue #2226).
 *
 * Mocks `/api/state` and `/api/overview` with the launch fields Tower serves and asserts, in a real
 * browser against the built dashboard bundle:
 *
 *   - one architect (no tab strip): the profile's name in its terminal toolbar, the profile and its
 *     harness in the title;
 *   - several architects: each tab carries its architect's profile name, and its title both values;
 *     an unreadable architect says so; one on the default or unrecorded carries no tag, and its tab is
 *     as narrow as an older Tower's, on a desktop and on a phone;
 *   - builder cards: a profile tag after the id, the profile and its harness in its title; an
 *     unrecorded builder, one on the default, or one an older Tower served carries no tag;
 *   - an architect that has yet to start: what it waits for in the Work view, and no tab;
 *   - a long profile name clips with an ellipsis (the full name in the title), in a tab and on a
 *     card, and at a normal dashboard width the titles lose no more than the capped tag.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100,
 * never reused), against a throwaway workspace directory: every route it asserts is mocked, but the
 * page comes from the Tower.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts spec-2178-profile-labels
 * (`SPEC_2178_SCREENSHOT_DIR=<dir>` names where the screenshots go.)
 */

import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT}`;
let workspacePath = '';

test.beforeAll(() => {
  workspacePath = mkdtempSync(join(realpathSync(tmpdir()), 'codev-profile-labels-'));
});

test.afterAll(() => {
  if (workspacePath) rmSync(workspacePath, { recursive: true, force: true });
});

function dashUrl(): string {
  return `${TOWER_URL}/workspace/${Buffer.from(workspacePath).toString('base64url')}/`;
}

function screenshotPath(name: string): string {
  return join(process.env.SPEC_2178_SCREENSHOT_DIR || tmpdir(), `spec-2178-${name}.png`);
}

type Launch = { profile?: string | null; harness?: string | null; launchUnreadable?: string | null };

/** As `/api/state` serves one: the recorded harness is `launchHarness`; `harness` is the one Tower sees running. */
function architect(name: string, launch: Launch) {
  return { name, port: 0, pid: 0, terminalId: `term-2178-${name}`, persistent: false, ...launch, launchHarness: launch.harness };
}

function builder(issueId: string, launch: Launch) {
  return {
    id: `spir-${issueId}`,
    issueId,
    issueTitle: `Test ${issueId}`,
    phase: 'implement',
    protocolPhase: 'implement',
    mode: 'strict' as const,
    gates: {},
    worktreePath: `/workspace/.builders/spir-${issueId}`,
    roleId: `builder-spir-${issueId}`,
    protocol: 'spir',
    planPhases: [],
    progress: 40,
    blocked: null,
    blockedGate: null,
    blockedSince: null,
    startedAt: new Date(Date.now() - 3_600_000).toISOString(),
    idleMs: 0,
    lastDataAt: new Date().toISOString(),
    spawnedByArchitect: 'main',
    prReady: false,
    area: 'Uncategorized',
    ...launch,
  };
}

const BUILDERS = [
  builder('81', { profile: 'codex-high', harness: 'codex', launchUnreadable: null }),
  builder('82', { profile: null, harness: null, launchUnreadable: null }),
  builder('84', { profile: 'default', harness: 'claude', launchUnreadable: null }),
  // An older Tower serves no launch fields.
  builder('83', {}),
];

async function show(page: Page, architects: ReturnType<typeof architect>[], builders: unknown[] = BUILDERS, extra: Record<string, unknown> = {}): Promise<void> {
  const state = JSON.stringify({
    architect: architects[0] ?? null,
    architects,
    builders: [],
    utils: [],
    annotations: [],
    version: '0.0.0-e2e',
    hostname: 'e2e',
    workspaceName: 'spir-2178',
  });
  const overview = JSON.stringify({
    builders,
    architects,
    pendingPRs: [],
    backlog: [],
    recentlyClosed: [],
    heldCount: 0,
    mailboxEscalated: false,
    queuedFeedback: {},
    feedbackMode: 'forward',
    ...extra,
  });
  await page.route('**/api/state', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: state }));
  await page.route('**/api/overview', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: overview }));
  await page.goto(dashUrl());
  await page.locator('#root').waitFor({ state: 'attached', timeout: 15_000 });
  await page.locator('.builder-row').first().waitFor({ state: 'attached', timeout: 15_000 });
}

const cardOf = (page: Page, issue: string) =>
  page.locator('.builder-row', { has: page.locator('.builder-col-id', { hasText: new RegExp(`^#${issue}\\b`) }) });

test.describe('Spec 2178: profiles on the dashboard', () => {
  test('one architect: its profile in the terminal toolbar; builder cards carry theirs', async ({ page }) => {
    await show(page, [architect('main', { profile: 'agy', harness: 'agy', launchUnreadable: null })]);

    await expect(page.getByLabel('Architect tabs')).toHaveCount(0);
    const label = page.locator('.architect-profile');
    await expect(label).toHaveText('agy');
    await expect(label).toHaveAttribute('title', 'Architect profile: agy · agy');
    await expect(label).toBeVisible();

    const codex = cardOf(page, '81').locator('.builder-profile');
    await expect(codex).toHaveText('codex-high');
    await expect(codex).toHaveAttribute('title', 'Profile: codex-high · codex');
    await expect(codex).toBeVisible();
    // Nothing out of the ordinary (an unrecorded builder, one on the default), or nothing known: no tag.
    for (const [issue, title] of [['82', 'Profile: unrecorded'], ['84', 'Profile: default · claude'], ['83', null]] as const) {
      const id = cardOf(page, issue).locator('.builder-col-id');
      await expect(id).toHaveText(`#${issue}`);
      await expect(id.locator('.builder-profile')).toHaveCount(0);
      if (title === null) await expect(id).not.toHaveAttribute('title');
      else await expect(id).toHaveAttribute('title', title);
    }

    await page.screenshot({ path: screenshotPath('one-architect'), fullPage: true });
  });

  test('an architect held for sign-in: what it waits for in the Work view, above the builders, and no tab', async ({ page }) => {
    const words = 'held until codex is signed in, on profile codex-high';
    await show(
      page,
      [architect('main', { profile: 'default', harness: 'claude', launchUnreadable: null })],
      BUILDERS,
      { architectsNotStarted: [{ name: 'review', words }] },
    );
    const line = page.locator('.architects-not-started li');
    await expect(line).toHaveText(`review ${words}`);
    await expect(line).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Architects Not Started' })).toBeVisible();
    const box = (await line.boundingBox())!;
    const firstCard = (await page.locator('.builder-row').first().boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(firstCard.y);
    await expect(page.getByLabel('Architect tabs')).toHaveCount(0);

    await page.screenshot({ path: screenshotPath('architect-held'), fullPage: true });
  });

  test('several architects: each tab carries its profile unless it is the ordinary one, and both values in its title', async ({ page }) => {
    await show(page, [
      architect('main', { profile: 'default', harness: 'claude', launchUnreadable: null }),
      architect('review', { profile: 'agy', harness: 'agy', launchUnreadable: null }),
      architect('old', { profile: null, harness: null, launchUnreadable: null }),
      architect('broken', { profile: null, harness: null, launchUnreadable: 'the architect rows could not be read: locked' }),
    ]);

    const tabs = page.getByLabel('Architect tabs').getByRole('tab');
    await expect(tabs).toHaveCount(4);
    await expect(tabs.locator('.tab-profile')).toHaveText(['agy', 'unreadable']);
    await expect(tabs.nth(0)).toHaveAttribute('title', 'main: profile default · claude');
    await expect(tabs.nth(1)).toHaveAttribute('title', 'review: profile agy · agy');
    await expect(tabs.nth(2)).toHaveAttribute('title', 'old: profile unrecorded');
    await expect(tabs.nth(3)).toHaveAttribute('title', 'broken: profile launch record unreadable: the architect rows could not be read: locked');
    for (const i of [1, 3]) await expect(tabs.nth(i).locator('.tab-profile')).toBeVisible();
    for (const i of [0, 2]) await expect(tabs.nth(i).locator('.tab-profile')).toHaveCount(0);
    // The toolbar label is for one architect: several carry theirs in their tabs.
    await expect(page.locator('.architect-profile')).toHaveCount(0);

    await page.screenshot({ path: screenshotPath('several-architects'), fullPage: true });
  });

  test('an architect from an older Tower, an unrecorded one, and one on the default show no label', async ({ page }) => {
    for (const launch of [{}, { profile: null, harness: null, launchUnreadable: null }, { profile: 'default', harness: 'claude', launchUnreadable: null }]) {
      await show(page, [architect('main', launch)]);
      await expect(page.locator('.terminal-controls')).toBeVisible();
      await expect(page.locator('.architect-profile')).toHaveCount(0);
      await page.unrouteAll();
    }
  });

  for (const [name, width, height] of [['phone', 390, 844], ['desktop', 1440, 900]] as const) {
    test(`Issue #2226: older architects' tabs say nothing of a profile, and take no width for it (${name})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const names = ['main', 'review', 'design', 'ops'];
      const tabWidths = async (launch: Launch) => {
        await show(page, names.map((each) => architect(each, launch)), [builder('82', launch), builder('83', launch)]);
        // A phone has one strip, with every tab in it; a desktop's architects have their own.
        const tabs = page.getByRole('tab').filter({ hasText: new RegExp(`(${names.join('|')})`) });
        await expect(tabs).toHaveCount(names.length);
        const widths = await tabs.evaluateAll((all) => all.map((tab) => tab.getBoundingClientRect().width));
        if (launch.profile !== 'unrecorded') await expect(page.getByText(/^(unrecorded|default)$/)).toHaveCount(0);
        await page.screenshot({ path: screenshotPath(`architect-tabs-${name}-${launch.profile ?? 'untagged'}`), fullPage: true });
        await page.unrouteAll();
        return widths.reduce((sum, each) => sum + each, 0);
      };
      const served = { harness: 'claude', launchUnreadable: null };
      // A profile a person named 'unrecorded' shows the tag every unrecorded agent's tab carried.
      const tagged = await tabWidths({ ...served, profile: 'unrecorded' });
      const never = await tabWidths({});
      expect(await tabWidths({ ...served, profile: 'default' }), 'default').toBe(never);
      expect(await tabWidths({ ...served, profile: null, harness: null }), 'unrecorded').toBe(never);
      // A phone's tabs never carried the tag (its builder rows did); a desktop's are narrower for its going.
      if (name === 'desktop') expect(never).toBeLessThan(tagged - names.length * 40);
    });
  }

  test('a long profile name clips, and the titles keep their share', async ({ page }) => {
    const LONG = 'claude-opus-high-effort-for-reviews';
    const TITLE = 'porch: terminal state (protocol complete / verify gates) systemically never reaches main';
    await page.setViewportSize({ width: 1600, height: 900 });
    const architects = [
      architect('main', { profile: LONG, harness: 'claude', launchUnreadable: null }),
      architect('review', { profile: 'agy', harness: 'agy', launchUnreadable: null }),
    ];
    const titleWidth = () => page.locator('.builder-col-title').first().evaluate((el) => el.getBoundingClientRect().width);
    const clipped = (el: Element) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis';

    // The same row from an older Tower (no tag), then with the long profile.
    await show(page, architects, [{ ...builder('91', {}), issueTitle: TITLE }]);
    const untagged = await titleWidth();
    await page.unrouteAll();
    await show(page, architects, [{ ...builder('91', { profile: LONG, harness: 'claude', launchUnreadable: null }), issueTitle: TITLE }]);
    const tagged = await titleWidth();

    const tag = cardOf(page, '91').locator('.builder-profile');
    await expect(tag).toHaveAttribute('title', `Profile: ${LONG} · claude`);
    expect(await tag.evaluate(clipped)).toBe(true);
    const tagWidth = await tag.evaluate((el) => el.getBoundingClientRect().width);
    expect(tagWidth).toBeLessThanOrEqual(100);
    // The title loses the tag and the space before it, no more: what lies between the end of the id's
    // text and the tag's outer edge. Measured, since a space is as wide as its font makes it: 4 px in a
    // Mac's, almost 10 px in a monospace one, as on the Linux runner. The 1 px is for the table sharing
    // its width among six columns in fractions of a pixel.
    const taken = await cardOf(page, '91').locator('.builder-col-id').evaluate((cell) => {
      const text = cell.querySelector('.builder-attribution')!.getBoundingClientRect();
      const tag = cell.querySelector('.builder-profile')!;
      return tag.getBoundingClientRect().right + parseFloat(getComputedStyle(tag).marginRight) - text.right;
    });
    expect(untagged - tagged).toBeLessThanOrEqual(taken + 1);
    const table = await page.locator('.builder-table').evaluate((el) => el.getBoundingClientRect().width);
    const pane = await page.locator('.work-view').evaluate((el) => el.getBoundingClientRect().width);
    expect(table).toBeLessThanOrEqual(pane);

    const tab = page.getByLabel('Architect tabs').getByRole('tab').first();
    await expect(tab).toHaveAttribute('title', `main: profile ${LONG} · claude`);
    expect(await tab.locator('.tab-profile').evaluate(clipped)).toBe(true);
    await page.screenshot({ path: screenshotPath('long-profile'), fullPage: true });
  });
});
