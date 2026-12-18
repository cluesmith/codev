/**
 * Spec 2136, plan phase 9: the conversation view end to end on a real Tower, through the Codev Cloud
 * prefix stand-in. Run only by `playwright.conversation.config.ts` (two scratch Towers of its own).
 *
 * SC1.16: every page scenario of phases 6–8 (apps/web's `playwright/conversation/*.scenarios.ts`, run
 * against the stub Tower on every PR) runs again here with the real-Tower drivers
 * (`conversation-tower-driver.ts`), the page served under `/t/<tower>/`. Every test ends with nothing
 * refused by the stand-in, no request outside the prefix, no answer of 400 or more other than a
 * request the browser abandoned (499), and no content-policy violation.
 *
 * With them, what only a real Tower decides: SC1.1–SC1.4, SC1.8, SC1.17 and SC1.22 (below).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Locator } from '@playwright/test';
import { assistant, everyKindSession, prompt, resetFixtures, text, toolUse } from '../../../../../../apps/web/__tests__/conversation/fixtures.js';
import { DESKTOP, PHONE, type Place, type Scenario, type Viewport } from '../../../../../../apps/web/playwright/conversation/driver.js';
import { expectConversation, expectTerminal, viewScenarios, type PaneScenario } from '../../../../../../apps/web/playwright/conversation/view.scenarios.js';
import { CODEX_STARTUP_TEXTS } from '../../../../../../apps/web/src/conversation/program.js';
import { itemsScenarios } from '../../../../../../apps/web/playwright/conversation/items.scenarios.js';
import { liveScenarios } from '../../../../../../apps/web/playwright/conversation/live.scenarios.js';
import { cardPaneScenarios, cardScenarios } from '../../../../../../apps/web/playwright/conversation/cards.scenarios.js';
import { peersDirs } from './peers-isolation.js';
import { CONVERSATION_RUN_ROOT } from './conversation-teardown.js';
import { conversationTowers, type ConversationTower } from './conversation-towers.js';
import { expectClean, mark, siteFor, type Mark } from './conversation-suite.js';
import {
  STAND_IN_TOWERS,
  TowerDriver,
  TowerPaneDriver,
  type ConversationSite,
} from './conversation-tower-driver.js';

let MAIN: ConversationSite;
let OFF: ConversationSite;
let TOWERS: { main: ConversationTower; off: ConversationTower };

test.beforeAll(async () => {
  const { dirs } = peersDirs(process.env, CONVERSATION_RUN_ROOT);
  TOWERS = conversationTowers(dirs, Number(process.env.TOWER_TEST_PORT));
  MAIN = await siteFor(TOWERS.main);
  OFF = await siteFor(TOWERS.off);
});

test.afterAll(async () => {
  await MAIN?.standIn.close();
  await OFF?.standIn.close();
});

/**
 * Scenarios the stub Tower runs and a real Tower cannot, by what a real session does instead. Each is
 * still run on every PR against the stub Tower.
 */
const FIXTURE_ONLY: Record<string, string> = {
  'SC1.17 a misfit switches the tab to the terminal with the banner, which sizes it at most once; Try again brings the view back':
    'Try again reconnects to the same record, which still holds the entry that does not fit, so a real Tower hands back the '
    + 'terminal again (checked below, "SC1.17: a session the view cannot read…"); the stub serves no misfit after a reconnect.',
};

/** Where each Tower's stand-in records stood when the test began, for the failure's attachments. */
let marks: { main: Mark; off: Mark } | null = null;

test.beforeEach(() => {
  marks = { main: mark(MAIN), off: mark(OFF) };
});

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus || marks === null) return;
  for (const [name, site, from, tower] of [['main', MAIN, marks.main, TOWERS.main], ['off', OFF, marks.off, TOWERS.off]] as const) {
    const requests = testInfo.outputPath(`${name}-stand-in-requests.json`);
    writeFileSync(requests, JSON.stringify(site.standIn.requests.slice(from.requests), null, 1));
    await testInfo.attach(`${name} stand-in requests`, { path: requests, contentType: 'application/json' });
    const log = testInfo.outputPath(`${name}-tower.log`);
    writeFileSync(log, readFileSync(tower.logFile, 'utf-8').split('\n').slice(-300).join('\n'));
    await testInfo.attach(`${name} tower log`, { path: log, contentType: 'text/plain' });
  }
});

async function runSingle(browser: Browser, site: ConversationSite, scenario: Scenario, viewport: Viewport): Promise<void> {
  const from = mark(site);
  const driver = await TowerDriver.create(browser, viewport, site);
  try {
    await scenario.run(driver);
    await expectClean(site, from, driver.contexts);
  } catch (err) {
    writeFileSync(test.info().outputPath('agent.txt'), await driver.diagnostics());
    throw err;
  } finally {
    await driver.close();
  }
}

async function runPane(browser: Browser, site: ConversationSite, scenario: PaneScenario, viewport: Viewport): Promise<void> {
  const from = mark(site);
  const driver = await TowerPaneDriver.create(browser, viewport, site);
  try {
    await scenario.run(driver);
    await expectClean(site, from, driver.contexts);
  } finally {
    await driver.closeAll();
  }
}

test.describe('SC1.16: every page scenario through the prefix, on a real Tower', () => {
  for (const scenario of [...itemsScenarios, ...liveScenarios, ...cardScenarios]) {
    for (const viewport of scenario.viewports ?? [DESKTOP]) {
      test(`${scenario.name} (${viewport.name})`, async ({ browser }) => {
        await runSingle(browser, MAIN, scenario, viewport);
      });
    }
  }
  for (const scenario of [...viewScenarios, ...cardPaneScenarios]) {
    for (const viewport of scenario.viewports ?? [DESKTOP]) {
      test(`${scenario.name} (${viewport.name})`, async ({ browser }) => {
        const fixtureOnly = FIXTURE_ONLY[scenario.name];
        test.skip(fixtureOnly !== undefined, `Run on the stub Tower only: ${fixtureOnly}`);
        await runPane(browser, MAIN, scenario, viewport);
      });
    }
  }
});

// --- What only a real Tower decides ---
//
// Run above on the real Tower, through the stand-in: SC1.1 ("SC1.1: with the setting off…": one
// setting read, no stream, no switch), SC1.2 ("SC1.2 (page half)…": turned on in one workspace's page,
// applied in another workspace's page in a second browser context within 2 s), SC1.3 ("SC1.3: the
// per-tab switch…": Tower's `resizeCount` unchanged across switches) and SC1.22 ("SC1.22 (page half):
// a dropped stream…" and "SC1.22 after a drop the live card comes back whole…": `dropAll` on the
// stream while entries and a live card arrive).

const HERE: Place = { tower: STAND_IN_TOWERS.main, workspace: 'w1' };

function conversationControl(tab: Locator): Locator {
  return tab.getByRole('button', { name: 'Conversation view', exact: true });
}

test.describe('the real-Tower criteria', () => {
  test('SC1.4: the view on a Claude Code architect, a second architect and a builder once each is flipped; a Codex builder has its control (Spec 2410); none on a shell or an agent the view does not read', async ({ browser }) => {
    await runPane(browser, MAIN, {
      name: 'SC1.4',
      async run(driver) {
        resetFixtures();
        await driver.setSetting('on');
        await driver.openPage([
          { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The main architect is asked')], flipped: true },
          { id: 'second', harness: 'claude', pane: 'left', entries: [prompt('The second architect is asked')], flipped: true },
          { id: 'builder-claude', harness: 'claude', pane: 'right', entries: [prompt('The builder is asked')], flipped: true },
          { id: 'builder-codex', harness: 'codex', pane: 'right' },
          { id: 'builder-agy', harness: 'agy', pane: 'right' },
          { id: 'shell', harness: null, kind: 'shell', pane: 'right' },
        ], HERE);
        const claude: Array<[string, string]> = [
          ['architect', 'The main architect is asked'],
          ['second', 'The second architect is asked'],
          ['builder-claude', 'The builder is asked'],
        ];
        for (const [id, said] of claude) {
          await driver.showTab(id);
          await expectConversation(driver.tab(id));
          await expect(driver.tab(id).getByText(said)).toBeVisible();
        }
        await driver.showTab('builder-codex');
        await expect(conversationControl(driver.tab('builder-codex'))).toHaveCount(1);
        for (const id of ['builder-agy', 'shell']) {
          await driver.showTab(id);
          await expect(driver.tab(id).locator('.cv-view, .agent-pane-terminal-covered')).toHaveCount(0);
          await expect(conversationControl(driver.tab(id))).toHaveCount(0);
        }
      },
    }, DESKTOP);
  });

  test('SC-PAGE-4 (Spec 2410): a Codex builder\'s view through the prefix: the start-up case its Tower gives, then its conversation as its record grows; one Open terminal, the start-up card\'s; the box (Spec 2414); nothing outside the prefix, no policy violation', async ({ browser }) => {
    resetFixtures();
    const from = mark(MAIN);
    const driver = await TowerPaneDriver.create(browser, DESKTOP, MAIN);
    try {
      await driver.setSetting('on');
      await driver.openPage([
        { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect is asked')] },
        { id: 'builder-codex', harness: 'codex', pane: 'right', flipped: true },
      ], HERE);
      await driver.showTab('builder-codex');
      const tab = driver.tab('builder-codex');
      await expectConversation(tab);
      // No reporter set up on this scratch machine, and none on this agent's launch: R7.6's second case.
      await expect(tab.locator('[data-kind="startup"] .cv-card-text')).toHaveText(CODEX_STARTUP_TEXTS['not-set-up']);
      // Spec 2414: the start-up card has the screen's one Open terminal, and the box is in the typing line's place.
      await expect(tab.getByRole('button', { name: 'Open terminal' })).toHaveCount(1);
      await expect(tab.locator('[data-kind="startup"]').getByRole('button', { name: 'Open terminal' })).toHaveCount(1);
      await expect(tab.locator('.cv-terminal-typing')).toHaveCount(0);
      await expect(tab.locator('.cv-input')).toHaveCount(1);

      await driver.codexSession('builder-codex', [
        { type: 'UserMessage', text: 'A Codex builder is asked' },
        { type: 'AgentMessage', text: 'Codex answers through the prefix' },
      ]);
      await expect(tab.getByText('A Codex builder is asked')).toBeVisible();
      await expect(tab.getByText('Codex answers through the prefix')).toBeVisible();
      await expect(tab.locator('[data-kind="startup"]')).toHaveCount(0);
      // Spec 2414: the view's box is there, on the terminal's connection, which says it takes lines.
      await expect(tab.locator('.cv-input')).toHaveCount(1);
      await expect(tab.locator('.cv-view[data-lines="ready"]')).toHaveCount(1);
      await expectClean(MAIN, from, driver.contexts);
    } finally {
      await driver.closeAll();
    }
  });

  test('SC1.8: a 50 MB record: its latest 300 items drawn within 2 s of turning the view on, at most 1 MB sent from then to the first paint, the view\'s code included', async ({ browser }) => {
    resetFixtures();
    // 50 MB of earlier replies, then the latest 400 prompts.
    const big = 'An invented earlier reply, long enough to make the record large. '.repeat(1_600);
    const entries = [
      ...Array.from({ length: 500 }, (_, index) => assistant(`big-${index}`, [text(`${index}: ${big}`)])),
      ...Array.from({ length: 400 }, (_, index) => prompt(`Latest prompt ${index}`)),
    ];
    await runPane(browser, MAIN, {
      name: 'SC1.8',
      async run(driver) {
        // Off at load: the page has not fetched the view's code.
        await driver.setSetting('off');
        await driver.openPage([{ id: 'architect', harness: 'claude', pane: 'left', entries }], HERE);
        const tab = driver.tab('architect');
        await expect(tab.locator('.cv-view')).toHaveCount(0);
        const sentBefore = MAIN.standIn.bytesSent();
        const started = Date.now();
        await conversationControl(tab).click();
        await expect(tab.locator('.cv-list > article')).toHaveCount(300, { timeout: 2_000 });
        const elapsed = Date.now() - started;
        const sent = MAIN.standIn.bytesSent() - sentBefore;
        await expect(tab.locator('.cv-list > article').last()).toContainText('Latest prompt 399');
        expect(elapsed, 'ms from turning the view on to its first paint').toBeLessThanOrEqual(2_000);
        expect(sent, 'bytes sent from turning the view on to its first paint').toBeLessThanOrEqual(1024 * 1024);
        expect(driver.requests.some(request => /ConversationView|conversation/i.test(request) && request.includes('/assets/')), 'the view\'s code fetched after the switch').toBe(true);
      },
    }, DESKTOP);
  });

  test('SC1.17: a session the view cannot read is one warning in Tower\'s log, however often and wherever it happens', async ({ browser }) => {
    await runPane(browser, MAIN, {
      name: 'SC1.17',
      async run(driver) {
        resetFixtures();
        await driver.setSetting('on');
        await driver.openPage([
          { id: 'builder-a', harness: 'claude', pane: 'right', entries: [prompt('Builder A is asked')], flipped: true },
          { id: 'builder-b', harness: 'claude', pane: 'right', entries: [prompt('Builder B is asked')], flipped: true },
        ], HERE);
        for (const id of ['builder-a', 'builder-b']) {
          await driver.showTab(id);
          await expectConversation(driver.tab(id));
          await driver.appendMisfit(id);
          await expectTerminal(driver.tab(id));
          const banner = driver.tab(id).locator('.agent-pane-banner');
          await expect(banner).toBeVisible();
          await driver.appendMisfit(id);
          // The record still holds what does not fit: trying again hands back the terminal again.
          await banner.getByRole('button', { name: 'Try the conversation view again' }).click();
          await expectTerminal(driver.tab(id));
          await expect(banner).toBeVisible();
        }
        const warnings = readFileSync(TOWERS.main.logFile, 'utf-8').split('\n')
          .filter(line => line.includes('conversation: Claude Code 2.1.340 wrote an entry the view does not fit'));
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatch(/\[WARN\]/);
      },
    }, DESKTOP);
  });

  test('SC1.12: with live extraction off, a reply on the screen shows only the fallback, and its record replaces it', async ({ browser }) => {
    await runSingle(browser, OFF, {
      name: 'extraction off',
      async run(driver) {
        resetFixtures();
        const { page } = driver;
        await driver.open([prompt('Write about the sea.')]);
        await driver.startLive({ name: 'off', events: [{ id: 't1', mode: 'text', activity: 'writing', elapsedMs: 1_000, text: 'The sea covers most of the planet and holds most of its water.' }] });
        const card = page.locator('.cv-list > article[data-kind="live"]');
        await expect(card).toHaveAttribute('data-live-mode', 'fallback');
        await page.waitForTimeout(1_500);
        await expect(card).toHaveAttribute('data-live-mode', 'fallback');
        await expect(card).not.toContainText('The sea covers');
        await driver.recordReply([assistant('m1', [text('The sea covers most of the planet and holds most of its water.')])]);
        await expect(card).toHaveCount(0);
        await expect(page.locator('.cv-list > article[data-kind="text"]')).toContainText('The sea covers most of the planet');
      },
    }, DESKTOP);
  });

  // R2.6 as amended at review (2026-12-10), after the Codev Cloud trial: there a phone open on the agent
  // narrowed its terminal for every page, and Claude Code's redraw cost every page its live card.
  test('R2.6: a phone reading the conversation beside a desktop sizes nothing and both cards stream to the end; switched to Terminal it sizes it once; a second page opening in Terminal takes the size only when used', async ({ browser }) => {
    await runSingle(browser, MAIN, {
      name: 'a covered terminal sizes nothing',
      async run(scenarioDriver) {
        // `runSingle` hands every scenario a real Tower's driver; this test uses what only it has.
        const driver = scenarioDriver as TowerDriver;
        resetFixtures();
        const desktop = driver.page;
        const paragraphs = Array.from({ length: 6 }, (_, index) =>
          `Paragraph ${index + 1} of the reply, in invented words that wrap at a phone's width as they do at a desktop's.`);
        const drawn = (count: number) => driver.startLive({
          name: `reply-${count}`,
          events: [{ id: 'reply-1', mode: 'text', activity: 'writing', elapsedMs: 4_000, text: paragraphs.slice(0, count).join('\n\n') }],
        });
        const lines = (page: typeof desktop) => page.locator('.cv-list > article[data-kind="live"] .cv-live-line');
        /** The terminal's size and Tower's resize count, once no page has resized it for a while. */
        const settled = async () => {
          let last = -1;
          for (;;) {
            const { resizeCount, cols, rows } = await driver.terminalInfo();
            if (resizeCount === last) return { resizeCount, cols, rows };
            last = resizeCount;
            await desktop.waitForTimeout(600);
          }
        };

        await driver.open([prompt('Earlier prompt')]);
        await drawn(1);
        await expect(lines(desktop)).toHaveText(paragraphs.slice(0, 1));
        // The desktop page has only ever shown the conversation: it has sized nothing.
        const before = await settled();
        expect(before.resizeCount).toBe(0);

        const phone = await driver.anotherDeviceAt(PHONE);
        await expect(phone.locator('.cv-view')).toBeVisible();
        await expect(phone.locator('.agent-pane-terminal-covered')).toHaveCount(1);
        for (let count = 2; count <= paragraphs.length; count += 1) {
          await drawn(count);
          for (const page of [desktop, phone]) await expect(lines(page)).toHaveText(paragraphs.slice(0, count));
        }
        await driver.recordReply([assistant('reply-1', [text(paragraphs.join('\n\n'))])]);
        for (const page of [desktop, phone]) {
          await expect(page.locator('.cv-list > article[data-kind="live"]')).toHaveCount(0);
          await expect(page.locator('.cv-list > article[data-kind="text"]')).toContainText(paragraphs[paragraphs.length - 1]);
        }
        // From the phone's arrival to the reply's end, the terminal kept its size.
        expect(await settled()).toEqual(before);

        // The phone shows the terminal, whose size no window holds: sized once, to the phone.
        expect((await driver.terminalViewers()).holder).toBeNull();
        await phone.getByRole('button', { name: 'Conversation view', exact: true }).click();
        await expect(phone.locator('.cv-view')).toBeHidden();
        await expect(phone.locator('.agent-pane-terminal-covered')).toHaveCount(0);
        const shown = await settled();
        expect(shown.resizeCount - before.resizeCount).toBeLessThanOrEqual(1);
        expect(shown.cols).toBeLessThan(before.cols);

        // A second page of the phone's, opening on the tab it remembers as Terminal, says what it fits and
        // changes nothing: the first holds the size (Spec 2202; before it, this page resized the terminal).
        const held = await driver.terminalViewers();
        const [first] = held.viewers.filter(viewer => viewer.holds);
        expect(first.wants).toEqual({ cols: shown.cols, rows: shown.rows });
        const again = await phone.context().newPage();
        await again.goto(phone.url());
        await again.getByRole('tab').filter({ has: again.locator('.tab-label').getByText('Architect', { exact: true }) }).click();
        await expect(again.locator('.xterm')).toBeVisible();
        await expect(again.locator('.cv-view')).toHaveCount(0);
        const joined = async () => (await driver.terminalViewers()).viewers.filter(viewer => !held.viewers.some(({ id }) => id === viewer.id));
        await expect.poll(async () => (await joined()).map(viewer => ({ wants: viewer.wants, holds: viewer.holds })))
          .toEqual([{ wants: first.wants, holds: false }]);
        expect(await settled()).toEqual(shown);
        expect((await driver.terminalViewers()).holder?.id).toBe(first.id);

        // Used, it takes the size. The desktop page, covered all along, never said what it fits.
        await again.locator('.xterm').click();
        await expect.poll(async () => (await joined()).map(viewer => viewer.holds)).toEqual([true]);
        const { viewers } = await driver.terminalViewers();
        expect(viewers.map(viewer => viewer.wants === null)).toEqual([true, false, false]);
      },
    }, DESKTOP);
  });

  // The architect's integration review (2026-12-10): a page that stops reading (a frozen phone tab, a
  // stalled tunnel stream) must not make Tower queue without bound. Here the stand-in stops reading
  // Tower's answer with the page still connected, so Tower's own bound ends the stream; then the stall
  // clears, the page gets what was sent before the end, sees the end, and comes back by cursor. (A
  // stall that never clears is found by the page's silence check instead, after three missed pings.)
  test('the stream bound: Tower ends a stream whose page leaves 1 MiB unread, and the page comes back by cursor with its history once, the card whole and nothing twice', async ({ browser }) => {
    await runSingle(browser, MAIN, {
      name: 'the stream bound',
      async run(scenarioDriver) {
        const driver = scenarioDriver as TowerDriver;
        resetFixtures();
        const { page } = driver;
        const ended = () => readFileSync(TOWERS.main.logFile, 'utf-8').split('\n').filter(line => line.includes('conversation: ended a stream'));
        const endedBefore = ended().length;
        await driver.open([prompt('Earlier prompt'), assistant('earlier', [text('Earlier reply.')])]);
        await driver.startLive({ name: 'bound', events: [{ id: 't1', mode: 'text', activity: 'writing', elapsedMs: 1_000, text: 'First paragraph of the reply.\n\nSecond paragraph of the reply.' }] });
        const card = page.locator('.cv-list > article[data-kind="live"]');
        await expect(card.locator('.cv-live-line')).toHaveCount(2);

        const stall = driver.stallStream();
        expect(stall.stalled).toBe(1);
        const requestsBefore = driver.streamRequests();
        // While nothing reaches the page, the agent writes files: tool calls of 60 KiB each, in batches
        // of eight, until Tower ends the stream (on this Mac about 2 MB is sent before it does).
        const calls: string[] = [];
        for (let batch = 0; batch < 16 && ended().length === endedBefore; batch += 1) {
          const entries = Array.from({ length: 8 }, (_, index) => {
            const n = batch * 8 + index;
            calls.push(`notes/${n}.md`);
            return assistant(`write-${n}`, [toolUse(`call-${n}`, 'Write', { file_path: `notes/${n}.md`, content: `${n} ${'w'.repeat(60 * 1024)}` })]);
          });
          driver.writeUnseen(entries);
          await page.waitForTimeout(400);
        }
        await expect.poll(() => ended().length, { timeout: 10_000 }).toBe(endedBefore + 1);
        // The page had read its opening, so no window's allowance is left: the bound is 1 MiB.
        expect(ended().at(-1)).toMatch(/its page left \d+ bytes unread, past 1048576 \(1 MiB, plus 0 for a window still queued\)/);

        // The stall clears: what Tower sent before its end reaches the page, then the end. The page
        // reconnects by cursor. What it missed is more than a window, so Tower answers `reset` and the
        // latest window (R3.7), and the rest is a page back away: paged back to the start, the history
        // once, every call once, and the card whole, once.
        stall.resume();
        await expect(page.locator('.cv-stream-status')).toHaveText(/Reconnecting/, { timeout: 10_000 });
        await expect(page.locator('.cv-stream-status')).toHaveText('', { timeout: 20_000 });
        expect(driver.streamRequests()).toBe(requestsBefore + 1);
        const tools = page.locator('.cv-list > article[data-kind="tool"]');
        await expect(tools.last()).toContainText(calls[calls.length - 1], { timeout: 20_000 });
        const earlier = page.getByRole('button', { name: 'Show earlier' });
        const rows = page.locator('.cv-list > article[data-item-id]');
        for (let back = 0; back < 20 && await earlier.count() > 0; back += 1) {
          const held = await rows.count();
          await earlier.click();
          await expect.poll(() => rows.count()).toBeGreaterThan(held);
        }
        await expect(earlier).toHaveCount(0);
        await expect(tools).toHaveCount(calls.length);
        const ids = await rows.evaluateAll(rows => rows.map(row => row.getAttribute('data-item-id')));
        expect(new Set(ids).size, 'no item drawn twice').toBe(ids.length);
        await expect(page.locator('.cv-list > article[data-kind="prompt"]')).toHaveCount(1);
        await expect(page.locator('.cv-list > article[data-kind="text"]')).toHaveCount(1);
        await expect(card).toHaveCount(1);
        await expect(card.locator('.cv-live-line')).toHaveText(['First paragraph of the reply.', 'Second paragraph of the reply.']);
        // The reply recorded: the card gives way to it, once.
        await driver.recordReply([assistant('reply-1', [text('First paragraph of the reply.\n\nSecond paragraph of the reply.')])]);
        await expect(card).toHaveCount(0);
        await expect(page.locator('.cv-list > article[data-kind="text"]')).toHaveCount(2);
      },
    }, DESKTOP);
  });

  test('SC1.26: screenshots of the view at 1280×800 and 390×844, invented text', async ({ browser }) => {
    const dir = process.env.CONVERSATION_SCREENSHOTS;
    test.skip(dir === undefined || dir === '', 'CONVERSATION_SCREENSHOTS=<dir> writes them');
    for (const viewport of [DESKTOP, PHONE]) {
      await runSingle(browser, MAIN, {
        name: 'SC1.26',
        async run(driver) {
          resetFixtures();
          await driver.open(everyKindSession());
          await driver.page.waitForTimeout(500);
          await driver.page.screenshot({ path: path.join(dir!, `conversation-view-${viewport.width}x${viewport.height}.png`) });
        },
      }, viewport);
    }
  });

  test('Issue #2226: screenshots of tabs not flipped, one flipped beside one not, and the icon\'s panel, beside architects started before profiles, at 1280×800 and 390×844', async ({ browser }) => {
    const dir = process.env.CONVERSATION_SCREENSHOTS;
    test.skip(dir === undefined || dir === '', 'CONVERSATION_SCREENSHOTS=<dir> writes them');
    for (const viewport of [DESKTOP, PHONE]) {
      await runPane(browser, MAIN, {
        name: 'Issue #2226',
        async run(driver) {
          resetFixtures();
          // As before anyone flips a tab: the view's setting off.
          await driver.setSetting('off');
          // As a Tower serves agents started before profiles.
          await driver.page.route('**/api/state', async route => {
            const response = await route.fetch();
            const state = await response.json() as { architects: object[] };
            for (const architect of state.architects) Object.assign(architect, { profile: null, launchHarness: null, launchUnreadable: null });
            await route.fulfill({ response, json: state });
          });
          await driver.openPage([
            ...['architect', 'review', 'design', 'docs'].map(id => ({ id, harness: 'claude' as const, pane: 'left' as const, entries: everyKindSession() })),
            { id: 'builder', harness: 'claude', pane: 'right', entries: everyKindSession() },
          ], HERE);
          const { page } = driver;
          const size = `${viewport.width}x${viewport.height}`;
          const file = (name: string) => path.join(dir!, `${name}-${size}.png`);
          const shot = async (name: string) => {
            await page.waitForTimeout(500);
            await page.screenshot({ path: file(name) });
          };
          const architect = driver.tab('architect');
          const builder = driver.tab('builder');
          await driver.writeTerminal('architect', 'An invented line on the architect\'s terminal.\r\n> ');
          await driver.writeTerminal('builder', 'An invented line on the builder\'s terminal.\r\n> ');
          await driver.showTab('architect');
          await expectTerminal(architect);
          await expectTerminal(builder);
          await expect(page.getByText('unrecorded')).toHaveCount(0);
          await shot('not-flipped');

          // One click on the architect's icon: its conversation, and no other tab's.
          await conversationControl(architect).click();
          await expectConversation(architect);
          await expectTerminal(builder);
          await expect(page.locator('.cv-view')).toHaveCount(1);
          await shot('flipped');
          if (viewport.touch) {
            // The builder's tab on the same phone, still its terminal; then the two side by side.
            await driver.showTab('builder');
            await expectTerminal(builder);
            await shot('other-tab-not-flipped');
            const pair = await browser.newPage({ viewport: { width: viewport.width * 2 + 24, height: viewport.height } });
            const inline = (name: string) => `data:image/png;base64,${readFileSync(file(name)).toString('base64')}`;
            await pair.setContent(`<body style="margin:0;display:flex;gap:24px;background:#888"><img src="${inline('flipped')}"><img src="${inline('other-tab-not-flipped')}"></body>`);
            await pair.screenshot({ path: file('two-tabs-one-flipped') });
            await pair.close();
            await driver.showTab('architect');
          } else {
            await page.screenshot({ path: file('two-tabs-one-flipped') });
          }

          // The panel, from the conversation's side; then back to the terminal.
          await conversationControl(architect).click({ button: 'right' });
          await shot('panel');
          await page.keyboard.press('Escape');
          await conversationControl(architect).click();
          await expectTerminal(architect);
          await shot('flipped-back');
          await page.unrouteAll({ behavior: 'wait' });
        },
      }, viewport);
    }
  });
});
