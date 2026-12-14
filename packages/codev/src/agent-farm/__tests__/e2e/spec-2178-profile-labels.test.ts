/**
 * Spec 2178 plan phase 6 (R7): the dashboard shows what each agent was started on. Issue #2229, by
 * the owner's ruling: the tag is the icon of the program the agent runs, on every agent with a
 * record, the workspace default included; its words are the icon's title and accessible name. An
 * agent started before profiles (unrecorded) carries none (Issue #2226).
 *
 * Mocks `/api/state` and `/api/overview` with the launch fields Tower serves and asserts, in a real
 * browser against the built dashboard bundle:
 *
 *   - one architect (no tab strip): its program's icon in its terminal toolbar, the profile and its
 *     harness in the icon's title;
 *   - several architects: each tab carries its architect's program icon, and its title both values;
 *     an unreadable architect has the warning icon; an unrecorded one carries no tag, and its tab is
 *     as narrow as an older Tower's, on a desktop and on a phone; one on the default is as wide as
 *     any tagged tab, which gains less than the profile's name would take;
 *   - builder cards: the program's icon after the id, the profile and its harness in its title, on
 *     the default too; an unrecorded builder, or one an older Tower served, carries no tag;
 *   - each program (Claude Code, Codex, Gemini, any other) its own icon, on tabs, the toolbar and
 *     cards alike, the default's included; a default whose command names no harness, the generic one;
 *     Claude Code's, Codex's and Gemini's are those programs' own marks, filled (Issue #2257), with close-ups
 *     at a plain display's 1x and a Retina display's 2x;
 *   - an architect that has yet to start: what it waits for in the Work view, and no tab;
 *   - a long profile name takes no more room than a short one: the icon is 12 px whatever the name,
 *     and at a normal dashboard width the titles lose no more than the icon.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100,
 * never reused), against a throwaway workspace directory: every route it asserts is mocked, but the
 * page comes from the Tower.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts spec-2178-profile-labels
 * (`SPEC_2178_SCREENSHOT_DIR=<dir>` names where the screenshots go.)
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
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

/** Issue #2257: Claude Code, Codex and Gemini draw their programs' own marks, one filled path; the rest outline shapes. */
async function expectDrawing(icon: Locator, kind: string): Promise<void> {
  const svg = icon.locator('svg');
  if (kind === 'claude-code' || kind === 'codex' || kind === 'gemini') {
    await expect(svg).toHaveAttribute('fill', 'currentColor');
    await expect(svg.locator('path')).toHaveCount(1);
  } else {
    await expect(svg).toHaveAttribute('fill', 'none');
  }
}

const cardOf = (page: Page, issue: string) =>
  page.locator('.builder-row', { has: page.locator('.builder-col-id', { hasText: new RegExp(`^#${issue}\\b`) }) });

test.describe('Spec 2178: profiles on the dashboard', () => {
  test('one architect: its profile in the terminal toolbar; builder cards carry theirs', async ({ page }) => {
    await show(page, [architect('main', { profile: 'agy', harness: 'agy', launchUnreadable: null })]);

    await expect(page.getByLabel('Architect tabs')).toHaveCount(0);
    const label = page.locator('.architect-profile');
    await expect(label).toHaveText('');
    await expect(label).toHaveAttribute('title', 'Gemini (profile agy · agy)');
    await expect(page.getByRole('img', { name: 'Gemini (profile agy · agy)' })).toBeVisible();
    await expect(label).toHaveClass(/launch-icon--gemini/);

    const codex = cardOf(page, '81').getByRole('img', { name: 'Codex (profile codex-high · codex)' });
    await expect(codex).toHaveAttribute('title', 'Codex (profile codex-high · codex)');
    await expect(codex).toHaveClass(/builder-profile launch-icon launch-icon--codex/);
    await expect(codex).toBeVisible();
    await expect(cardOf(page, '81').locator('.builder-col-id')).toHaveText('#81');
    // The default is marked with its program like any profile (the owner's ruling).
    await expect(cardOf(page, '84').getByRole('img', { name: 'Claude Code (profile default · claude)' })).toBeVisible();
    await expect(cardOf(page, '84').locator('.builder-col-id')).toHaveAttribute('title', 'Profile: default · claude');
    // No record (an unrecorded builder), or nothing known: no tag.
    for (const [issue, title] of [['82', 'Profile: unrecorded'], ['83', null]] as const) {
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

  test('several architects: each tab with a record carries its program icon, and both values in its title', async ({ page }) => {
    await show(page, [
      architect('main', { profile: 'default', harness: 'claude', launchUnreadable: null }),
      architect('review', { profile: 'agy', harness: 'agy', launchUnreadable: null }),
      architect('old', { profile: null, harness: null, launchUnreadable: null }),
      architect('broken', { profile: null, harness: null, launchUnreadable: 'the architect rows could not be read: locked' }),
    ]);

    const tabs = page.getByLabel('Architect tabs').getByRole('tab');
    await expect(tabs).toHaveCount(4);
    await expect(tabs.locator('.tab-profile')).toHaveText(['', '', '']);
    await expect(tabs.nth(0).getByRole('img', { name: 'Claude Code (profile default · claude)' })).toBeVisible();
    await expect(tabs.nth(1).getByRole('img', { name: 'Gemini (profile agy · agy)' })).toBeVisible();
    await expect(tabs.nth(3).getByRole('img', { name: 'launch record unreadable: the architect rows could not be read: locked' })).toHaveClass(/launch-icon--unreadable/);
    await expect(tabs.nth(0)).toHaveAttribute('title', 'main: profile default · claude');
    await expect(tabs.nth(1)).toHaveAttribute('title', 'review: profile agy · agy');
    await expect(tabs.nth(2)).toHaveAttribute('title', 'old: profile unrecorded');
    await expect(tabs.nth(3)).toHaveAttribute('title', 'broken: profile launch record unreadable: the architect rows could not be read: locked');
    for (const i of [0, 1, 3]) await expect(tabs.nth(i).locator('.tab-profile')).toBeVisible();
    await expect(tabs.nth(2).locator('.tab-profile')).toHaveCount(0);
    // The toolbar label is for one architect: several carry theirs in their tabs.
    await expect(page.locator('.architect-profile')).toHaveCount(0);

    await page.screenshot({ path: screenshotPath('several-architects'), fullPage: true });
  });

  test('an architect from an older Tower, or an unrecorded one, shows no label; one on the default shows its program', async ({ page }) => {
    for (const launch of [{}, { profile: null, harness: null, launchUnreadable: null }]) {
      await show(page, [architect('main', launch)]);
      await expect(page.locator('.terminal-controls')).toBeVisible();
      await expect(page.locator('.architect-profile')).toHaveCount(0);
      await page.unrouteAll();
    }
    await show(page, [architect('main', { profile: 'default', harness: 'claude', launchUnreadable: null })]);
    await expect(page.locator('.architect-profile')).toHaveAttribute('aria-label', 'Claude Code (profile default · claude)');
    await expect(page.locator('.architect-profile')).toBeVisible();
  });

  for (const [name, width, height] of [['phone', 390, 844], ['desktop', 1440, 900]] as const) {
    test(`Issue #2226: unrecorded architects' tabs say nothing of a profile, and take no width for it; #2229: an icon, on the default too, takes less than the word (${name})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const names = ['main', 'review', 'design', 'ops'];
      // What the word the icon replaces would take in a tab: its text alone, without the border and
      // padding the word's tag had.
      let wordWidth = 0;
      const tabWidths = async (launch: Launch) => {
        await show(page, names.map((each) => architect(each, launch)), [builder('82', launch), builder('83', launch)]);
        // A phone has one strip, with every tab in it; a desktop's architects have their own.
        const tabs = page.getByRole('tab').filter({ hasText: new RegExp(`(${names.join('|')})`) });
        await expect(tabs).toHaveCount(names.length);
        const widths = await tabs.evaluateAll((all) => all.map((tab) => tab.getBoundingClientRect().width));
        if (launch.profile === 'unrecorded') {
          wordWidth = await tabs.first().evaluate((tab) => {
            const word = document.createElement('span');
            word.textContent = 'unrecorded';
            tab.appendChild(word);
            const measured = word.getBoundingClientRect().width;
            word.remove();
            return measured;
          });
        } else {
          await expect(page.getByText(/^(unrecorded|default)$/)).toHaveCount(0);
        }
        await page.screenshot({ path: screenshotPath(`architect-tabs-${name}-${launch.profile ?? 'untagged'}`), fullPage: false });
        await page.unrouteAll();
        return widths.reduce((sum, each) => sum + each, 0);
      };
      const served = { harness: 'claude', launchUnreadable: null };
      // A profile a person named 'unrecorded' is a named profile: its tab carries the program's icon.
      const tagged = await tabWidths({ ...served, profile: 'unrecorded' });
      const never = await tabWidths({});
      // The default carries the same icon as any profile on its program (the owner's ruling); never its word.
      expect(await tabWidths({ ...served, profile: 'default' }), 'default').toBe(tagged);
      expect(await tabWidths({ ...served, profile: null, harness: null }), 'unrecorded').toBe(never);
      // A phone's tabs never carried the tag (its builder rows did); a desktop's gain the icon, and
      // less than the word it replaces.
      if (name === 'desktop') {
        const perTab = (tagged - never) / names.length;
        expect(perTab).toBeGreaterThan(0);
        expect(perTab).toBeLessThan(wordWidth);
      }
    });
  }

  test('a long profile name takes no more room than its icon, and the titles keep their share', async ({ page }) => {
    const LONG = 'claude-opus-high-effort-for-reviews';
    const TITLE = 'porch: terminal state (protocol complete / verify gates) systemically never reaches main';
    await page.setViewportSize({ width: 1600, height: 900 });
    const architects = [
      architect('main', { profile: LONG, harness: 'claude', launchUnreadable: null }),
      architect('review', { profile: 'agy', harness: 'agy', launchUnreadable: null }),
    ];
    const titleWidth = () => page.locator('.builder-col-title').first().evaluate((el) => el.getBoundingClientRect().width);
    const widthOf = (el: Element) => el.getBoundingClientRect().width;

    // The same row from an older Tower (no tag), then with the long profile.
    await show(page, architects, [{ ...builder('91', {}), issueTitle: TITLE }]);
    const untagged = await titleWidth();
    await page.unrouteAll();
    await show(page, architects, [{ ...builder('91', { profile: LONG, harness: 'claude', launchUnreadable: null }), issueTitle: TITLE }]);
    const tagged = await titleWidth();

    const tag = cardOf(page, '91').locator('.builder-profile');
    await expect(tag).toHaveAttribute('title', `Claude Code (profile ${LONG} · claude)`);
    expect(await tag.evaluate(widthOf)).toBe(12);
    // The title loses the icon and the space before it, no more: what lies between the end of the id's
    // text and the icon's outer edge. Measured, since a space is as wide as its font makes it: 4 px in a
    // Mac's, almost 10 px in a monospace one, as on the Linux runner. The 1 px is for the table sharing
    // its width among six columns in fractions of a pixel.
    const taken = await cardOf(page, '91').locator('.builder-col-id').evaluate((cell) => {
      const text = cell.querySelector('.builder-attribution')!.getBoundingClientRect();
      const icon = cell.querySelector('.builder-profile')!;
      return icon.getBoundingClientRect().right + parseFloat(getComputedStyle(icon).marginRight) - text.right;
    });
    expect(untagged - tagged).toBeLessThanOrEqual(taken + 1);
    const table = await page.locator('.builder-table').evaluate((el) => el.getBoundingClientRect().width);
    const pane = await page.locator('.work-view').evaluate((el) => el.getBoundingClientRect().width);
    expect(table).toBeLessThanOrEqual(pane);

    const tabs = page.getByLabel('Architect tabs').getByRole('tab');
    await expect(tabs.first()).toHaveAttribute('title', `main: profile ${LONG} · claude`);
    // The long name's icon is as wide as the short name's.
    expect(await tabs.nth(0).locator('.tab-profile').evaluate(widthOf)).toBe(12);
    expect(await tabs.nth(1).locator('.tab-profile').evaluate(widthOf)).toBe(12);
    await page.screenshot({ path: screenshotPath('long-profile'), fullPage: true });
  });

  // Issue #2229: one icon per program, the same on a tab, the toolbar and a card, the default's
  // included (the owner's ruling). The screenshots show each, an unrecorded agent, one on the default
  // and one on a default whose command names no harness, at a phone's width and a desktop's, with
  // several architects (their tabs) and with one (its toolbar).
  const PROGRAMS = [
    { name: 'opus', harness: 'claude', icon: 'claude-code', program: 'Claude Code' },
    { name: 'codex-high', harness: 'codex', icon: 'codex', program: 'Codex' },
    { name: 'agy', harness: 'agy', icon: 'gemini', program: 'Gemini' },
    { name: 'oc', harness: 'opencode', icon: 'other', program: 'opencode' },
  ] as const;
  const DEFAULTS = [
    { name: 'default', harness: 'claude', icon: 'claude-code', label: 'Claude Code (profile default · claude)' },
    { name: 'default', harness: null, icon: 'other', label: 'Unnamed program (profile default · (none named))' },
  ] as const;

  const programCases = (sizes: ReadonlyArray<readonly [string, number, number]>) => {
  for (const [name, width, height] of sizes) {
    test(`Issue #2229: each program its own icon, on tabs, toolbar and cards, the default's too; nothing for unrecorded (${name})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const builders = [
        ...PROGRAMS.map((p, i) => ({ ...builder(String(101 + i), { profile: p.name, harness: p.harness, launchUnreadable: null }), issueTitle: `On ${p.program}` })),
        { ...builder('105', { profile: null, harness: null, launchUnreadable: null }), issueTitle: 'Unrecorded' },
        { ...builder('106', { profile: 'default', harness: 'claude', launchUnreadable: null }), issueTitle: 'On the default (claude)' },
        { ...builder('107', { profile: 'default', harness: null, launchUnreadable: null }), issueTitle: 'On a default naming no harness' },
      ];
      const architects = [
        architect('main', { profile: 'default', harness: 'claude', launchUnreadable: null }),
        ...PROGRAMS.map((p) => architect(p.name, { profile: p.name, harness: p.harness, launchUnreadable: null })),
        architect('older', { profile: null, harness: null, launchUnreadable: null }),
      ];
      await show(page, architects, builders);

      for (const [i, p] of PROGRAMS.entries()) {
        const icon = cardOf(page, String(101 + i)).getByRole('img', { name: `${p.program} (profile ${p.name} · ${p.harness})` });
        await expect(icon).toBeVisible();
        await expect(icon).toHaveClass(new RegExp(`launch-icon--${p.icon}\\b`));
        await expectDrawing(icon, p.icon);
      }
      for (const [issue, d] of [['106', DEFAULTS[0]], ['107', DEFAULTS[1]]] as const) {
        const icon = cardOf(page, issue).getByRole('img', { name: d.label });
        await expect(icon).toBeVisible();
        await expect(icon).toHaveClass(new RegExp(`launch-icon--${d.icon}\\b`));
      }
      await expect(cardOf(page, '105').locator('.builder-profile')).toHaveCount(0);
      await expect(page.getByText(/^(unrecorded|default)$/)).toHaveCount(0);
      if (name.startsWith('desktop')) {
        const tabs = page.getByLabel('Architect tabs').getByRole('tab');
        await expect(tabs).toHaveCount(PROGRAMS.length + 2);
        await expect(tabs.nth(0).getByRole('img', { name: DEFAULTS[0].label })).toBeVisible();
        for (const [i, p] of PROGRAMS.entries()) {
          const icon = tabs.nth(i + 1).getByRole('img', { name: `${p.program} (profile ${p.name} · ${p.harness})` });
          await expect(icon).toBeVisible();
          await expectDrawing(icon, p.icon);
        }
        await expect(tabs.nth(PROGRAMS.length + 1).locator('.tab-profile')).toHaveCount(0);
        await page.getByLabel('Architect tabs').screenshot({ path: screenshotPath(`programs-${name}-tabstrip`) });
      }
      await page.screenshot({ path: screenshotPath(`programs-${name}-tabs`), fullPage: false });
      await page.locator('.builder-row').first().locator('..').screenshot({ path: screenshotPath(`programs-${name}-rows`) });
      await page.unrouteAll();

      // One architect: its program's icon in its toolbar, on the default too. A phone's architect
      // terminal has no toolbar extras (as since Spec 2178): its builder rows carry the tags.
      const solo = [
        ...PROGRAMS.map((p) => ({ name: p.name, harness: p.harness, icon: p.icon, label: `${p.program} (profile ${p.name} · ${p.harness})`, shot: `toolbar-${p.icon}` })),
        ...DEFAULTS.map((d, i) => ({ name: d.name, harness: d.harness, icon: d.icon, label: d.label, shot: i === 0 ? 'toolbar-default' : 'toolbar-default-unnamed' })),
      ];
      for (const one of solo) {
        await show(page, [architect('main', { profile: one.name, harness: one.harness, launchUnreadable: null })], builders);
        const icon = page.locator('.architect-profile');
        if (name.startsWith('phone')) {
          await expect(icon).toHaveCount(0);
        } else {
          await expect(icon).toHaveAttribute('aria-label', one.label);
          await expect(icon).toBeVisible();
          await expectDrawing(icon, one.icon);
        }
        await page.screenshot({ path: screenshotPath(`programs-${name}-${one.shot}`), fullPage: false });
        await page.unrouteAll();
      }
    });
  }
  };
  programCases([['phone', 390, 844], ['desktop', 1440, 900]]);

  // Issue #2257: the same at a Retina display's 2x, so the close-ups show each mark as most screens
  // draw its 12 px.
  test.describe('at 2x', () => {
    test.use({ deviceScaleFactor: 2 });
    programCases([['phone-2x', 390, 844], ['desktop-2x', 1440, 900]]);
  });
});
