/**
 * Spec 2141, plan phase 9: typing and Stop end to end on a real Tower, through the Codev Cloud prefix
 * stand-in. Run only by `playwright.conversation.config.ts`, on its scratch Tower, beside step 1's suite.
 *
 * SC2.15: every scenario of the box (apps/web's `playwright/conversation/input.scenarios.ts`) and of its
 * channel (`channel.scenarios.ts`), run against the stub Tower on every PR, runs again here with the
 * real-Tower drivers (`conversation-input-driver.ts`, step 1's `TowerPaneDriver`), the page served under
 * `/t/<tower>/`. The agent is the stand-in `claude` (`claude-stand-in.ts`): Tower decides every line and
 * key from its screen. Every test ends with step 1's checks (`expectClean`).
 *
 * With them, what only a real Tower shows: SC2.17 whole (a desktop window holds the size, a phone types,
 * stops and clears), SC2.5 whole (the proxy's reset drop), SC2.4 whole (Tower's log and database searched
 * for the lines), and on the stand-in's screen: Tower's refusals of a line and of a key (C1–C4, detail 5),
 * Press Enter (C4, R8.11), the hand-back and the served state after a Stop (SC2.8 and SC2.9's automated
 * halves, R7.5), control characters (SC2.22) and the terminals that take no line (SC2.25, detail 6).
 * SC2.6's measurement runs with `CONVERSATION_EVIDENCE=<dir>`.
 *
 * Issue #2260, one draft with Claude Code's input box, at phone and desktop width: typed at the
 * terminal, it is in the view's box when the view is shown; typed in the view, it is in Claude Code's
 * box when the terminal is; sent from either, once; both holding text that differs, one notice with two
 * actions; a paste placeholder said, never guessed. Their screenshots go to `CONVERSATION_EVIDENCE` too.
 *
 * Spec 2337, images: its scenarios (`images.scenarios.ts`) run here too (SC10), and, on the stand-in's
 * screen, what only a real Tower shows of them: the one prompt Claude Code takes, each refusal from its own
 * cause, Press Enter, the hand-back, and Stop cancelling a line while its images are attached (SC14).
 */

import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Locator } from '@playwright/test';
import { IMAGE_ATTACH_WAIT_MS, STOP_WATCH_MS, type OverviewData } from '@cluesmith/codev-types';
import { prompt, resetFixtures, assistant, text } from '../../../../../../apps/web/__tests__/conversation/fixtures.js';
import { DESKTOP, PHONE, type InputFile, type InputScenario, type Place, type Viewport } from '../../../../../../apps/web/playwright/conversation/driver.js';
import { inputScenarios } from '../../../../../../apps/web/playwright/conversation/input.scenarios.js';
import { imageScenarios } from '../../../../../../apps/web/playwright/conversation/images.scenarios.js';
import { SQUARE, TRIANGLE } from '../../../../../../apps/web/playwright/conversation/imageFiles.js';
import { channelScenarios } from '../../../../../../apps/web/playwright/conversation/channel.scenarios.js';
import type { PaneScenario } from '../../../../../../apps/web/playwright/conversation/view.scenarios.js';
import { peersDirs } from './peers-isolation.js';
import { CONVERSATION_RUN_ROOT } from './conversation-teardown.js';
import { conversationTowers, type ConversationTower } from './conversation-towers.js';
import { expectClean, lineAndKey, mark, siteFor, type Mark } from './conversation-suite.js';
import { STAND_IN_TOWERS, TowerPaneDriver, type ConversationSite } from './conversation-tower-driver.js';
import { hideAndShow } from '../../../../../../apps/web/playwright/conversation/device.js';
import { INPUT_TABS, TowerInputDriver } from './conversation-input-driver.js';

let MAIN: ConversationSite;
let TOWER: ConversationTower;

test.beforeAll(async () => {
  const { dirs } = peersDirs(process.env, CONVERSATION_RUN_ROOT);
  TOWER = conversationTowers(dirs, Number(process.env.TOWER_TEST_PORT)).main;
  MAIN = await siteFor(TOWER);
});

test.afterAll(async () => {
  await MAIN?.standIn.close();
});

let from: Mark | null = null;

test.beforeEach(() => {
  from = mark(MAIN);
});

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus || from === null) return;
  const requests = testInfo.outputPath('stand-in-requests.json');
  writeFileSync(requests, JSON.stringify(MAIN.standIn.requests.slice(from.requests), null, 1));
  await testInfo.attach('stand-in requests', { path: requests, contentType: 'application/json' });
  const log = testInfo.outputPath('tower.log');
  writeFileSync(log, readFileSync(TOWER.logFile, 'utf-8').split('\n').slice(-300).join('\n'));
  await testInfo.attach('tower log', { path: log, contentType: 'text/plain' });
});

/**
 * One test on the box over a real Tower: the driver closed, and the checks of SC2.15 passed. `expected`
 * names the requests it means Tower to refuse.
 */
async function runInput(
  browser: Browser,
  viewport: Viewport,
  run: (driver: TowerInputDriver) => Promise<void>,
  expected?: (request: { path: string }) => boolean,
): Promise<void> {
  const before = mark(MAIN);
  const driver = await TowerInputDriver.create(browser, viewport, MAIN);
  try {
    await run(driver);
    await expectClean(MAIN, before, driver.contexts, expected);
  } catch (err) {
    writeFileSync(test.info().outputPath('agent.txt'), await driver.diagnostics());
    throw err;
  } finally {
    await driver.close();
  }
}

async function runPane(browser: Browser, scenario: PaneScenario, viewport: Viewport): Promise<void> {
  const before = mark(MAIN);
  const driver = await TowerPaneDriver.create(browser, viewport, MAIN);
  try {
    await scenario.run(driver);
    await expectClean(MAIN, before, driver.contexts);
  } finally {
    await driver.closeAll();
  }
}

/**
 * Scenarios the stub Tower runs and a real Tower cannot, by the start of their names: each scripts a
 * Tower answer that the stand-in's screen does not give at that point, or a Tower that is not this one.
 * Each still runs on every PR against the stub Tower, and what a real Tower does instead is tested below.
 */
const FIXTURE_ONLY: ReadonlyArray<[string, string]> = [
  ['R8.8: every refused result says why',
    'It scripts every status in turn, `not-writable`, `dropped`, `interrupted` and `rejected` among them, which no screen gives a line '
    + 'from the page. The ones a screen gives (`busy`, `composer-busy`, `not-ready`) are checked on the stand-in below ("C1, detail 8…").'],
  ['SC2.5 (page half): against a Tower without support', 'An older Tower: this one takes lines.'],
  ['The box: no serious or critical axe violations',
    'Its notice comes from a scripted `composer-busy` right after a line written on the same screen. The axe check is of the page, the '
    + 'same against either Tower; the refusal is checked on the stand-in below.'],
  ['C3: the served state still says working 4 s after a Stop',
    'It needs the served state to stay working 4 s after a Stop (#2128). On a real Tower the interrupt watch (R7.5) ends the turn from '
    + 'the stand-in\'s interrupt row within a second (below: "SC2.8, SC2.9…").'],
  ['Detail 5: a Stop refused says why',
    'It scripts four refusals for four presses on one screen. On a real Tower each comes from its own screen (below: "Detail 5…").'],
  ['R7.3, SC2.8 (automated half): a line stopped before any output comes back to the box',
    'It scripts the line refused when sent again while Claude Code\'s box holds it. On a real Tower that line, the box\'s very text, '
    + 'is now sent by Enter alone (Issue #2260: below, "a line handed back by Stop"); a different line is refused (below: "C1…").'],
  ['R8.11, SC2.24: a line Claude Code has not taken',
    'It scripts Press Enter written and then refused on one screen. On a real Tower each comes from its own screen (below: "R8.11, C4…").'],
  ['Issue #2274: an agent that reports no state',
    'This driver reports the agent\'s session when it opens the view, so its state is always known. A session reporting nothing '
    + 'after a Tower restart was run on a scratch Tower for #2274 (its review folder).'],
  ['SC8, R5.3 to R5.5: a line Tower did not write',
    'It scripts five refusals of one line on one screen. On a real Tower each comes from its own cause (below: "Spec 2337…").'],
  ['SC8, R5.7: a line with an image Claude Code has not taken',
    'It scripts a line written and not taken on a screen that takes it. The lost Enter is the stand-in\'s below ("Spec 2337, R5.7…").'],
  ['SC9: a Tower that does not say it takes images', 'An older Tower: this one takes images.'],
];

/** Every scenario of the box: typing and Stop (Spec 2141), and images (Spec 2337). */
const boxScenarios: readonly InputScenario[] = [...inputScenarios, ...imageScenarios];

function fixtureOnly(name: string): string | undefined {
  return FIXTURE_ONLY.find(([start]) => name.startsWith(start))?.[1];
}

test('the stub-only list names scenarios that exist, one each', () => {
  for (const [start] of FIXTURE_ONLY) expect(boxScenarios.filter(scenario => scenario.name.startsWith(start)).map(scenario => scenario.name), start).toHaveLength(1);
});

test.describe('SC2.15: every scenario of the box through the prefix, on a real Tower', () => {
  for (const scenario of boxScenarios) {
    for (const viewport of scenario.viewports ?? [DESKTOP]) {
      test(`${scenario.name} (${viewport.name})`, async ({ browser, browserName }) => {
        const only = fixtureOnly(scenario.name);
        test.skip(only !== undefined, `Run on the stub Tower only: ${only}`);
        test.skip(scenario.browsers !== undefined && !scenario.browsers.includes(browserName), `Only in ${scenario.browsers?.join(', ')}`);
        await runInput(browser, viewport, driver => scenario.run(driver), scenario.uploadRefused === true ? ({ path: asked }) => asked.endsWith('/api/paste-image') : undefined);
      });
    }
  }
  for (const scenario of channelScenarios) {
    test(`${scenario.name} (${DESKTOP.name})`, async ({ browser }) => {
      await runPane(browser, scenario, DESKTOP);
    });
  }
});

// --- What only a real Tower shows ---

const HERE: Place = { tower: STAND_IN_TOWERS.main, workspace: 'w1' };

function session() {
  resetFixtures();
  return [prompt('Look at the failing test'), assistant('m1', [text('It fails because the fixture is stale.')])];
}

function idle() {
  return { activity: 'idle', since: Date.now(), turnStart: null, needsInput: null } as const;
}

function working() {
  return { activity: 'working', since: Date.now(), turnStart: Date.now(), needsInput: null } as const;
}

/** Send what is in the box as the person would: a tap on Send on a phone, Enter on a desktop. */
async function sendIt(driver: TowerInputDriver): Promise<void> {
  if (driver.viewport.touch) await driver.sendButton.tap();
  else await driver.box.press('Enter');
}

async function press(driver: TowerInputDriver, target: Locator): Promise<void> {
  if (driver.viewport.touch) await target.tap();
  else await target.click();
}

/** Until the stand-in's state says `wanted`. */
async function standInSays<T>(driver: TowerInputDriver, read: (state: ReturnType<TowerInputDriver['standInState']>) => T, wanted: T): Promise<void> {
  await expect.poll(() => read(driver.standInState())).toEqual(wanted);
}

test.describe('the real-Tower criteria', () => {
  test('SC2.17: a desktop window holds the terminal\'s size; a phone sends lines, stops and clears from the view: the size and who holds it never change', async ({ browser }) => {
    await runInput(browser, PHONE, async driver => {
      const entries = session();
      await driver.open(entries);
      // The desktop shows the agent's terminal, and types into it: it holds the size (Spec 2202).
      const desktop = await driver.pane.anotherDevice(TowerInputDriver.tabs(entries).map(tab => ({ ...tab, flipped: false })), HERE, DESKTOP);
      await desktop.showTab(INPUT_TABS.view);
      await desktop.tab(INPUT_TABS.view).locator('.xterm').click();
      const viewers = () => driver.calls.viewers(driver.terminalId);
      await expect.poll(async () => (await viewers()).viewers.filter(viewer => viewer.holds).length).toBe(1);
      const settled = async () => {
        let last = -1;
        for (;;) {
          const { resizeCount, cols, rows } = await driver.calls.terminal(driver.terminalId);
          if (resizeCount === last) return { resizeCount, cols, rows };
          last = resizeCount;
          await driver.page.waitForTimeout(600);
        }
      };
      const before = { size: await settled(), holder: (await viewers()).holder?.id };
      expect(before.holder).toBeDefined();

      // From the phone: a line at idle, one while the agent works, a Stop that hands a line back, Clear it,
      // and a Stop after output.
      await driver.setState(idle());
      await driver.box.fill('first from the phone');
      await sendIt(driver);
      await expect(driver.view.locator('.cv-list > article', { hasText: 'first from the phone' }).locator('.cv-sent-word')).toHaveText('Sent');
      await driver.setState(working());
      await press(driver, driver.stopButton);
      const notice = driver.view.locator('.cv-input-notice');
      await expect(notice).toContainText("Claude Code's input box holds your stopped line.");
      await press(driver, notice.getByRole('button', { name: 'Clear it' }));
      await standInSays(driver, state => state.box, '');
      await driver.setState(idle());
      await driver.setState(working());
      await driver.box.fill('queued from the phone');
      await sendIt(driver);
      await standInSays(driver, state => state.taken.map(taken => taken.text), ['first from the phone', 'queued from the phone']);
      await press(driver, driver.stopButton);
      await standInSays(driver, state => state.keys.filter(key => key.key === 'escape').length, 2);

      expect({ size: await settled(), holder: (await viewers()).holder?.id }).toEqual(before);
      await desktop.close();
    });
  });

  test('SC2.5 (whole): through the proxy\'s reset drop every key typed stays in the box, the draft survives a reload, and nothing reaches the terminal until a fresh Enter', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      // The terminal's connection is reset, and refused for 4 s.
      await driver.dropConnection(4_000);
      const typed = 'typed while the connection was down';
      await driver.box.pressSequentially(typed, { delay: 20 });
      await expect(driver.box).toHaveValue(typed);
      await driver.reload();
      await expect(driver.box).toHaveValue(typed);
      await driver.page.waitForTimeout(800);
      expect(await driver.sentLines()).toEqual([]);
      expect(driver.standInState().taken).toEqual([]);
      expect(driver.standInState().box).toBe('');
      await driver.box.press('Enter');
      await standInSays(driver, state => state.taken.map(taken => taken.text), [typed]);
      expect(await driver.sentLines()).toEqual([typed]);
    });
  });

  test('SC2.4 (whole): the lines sent are in neither Tower\'s log nor its database', async ({ browser }) => {
    const marker = `invented-marker-${Date.now().toString(36)}`;
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      const lines = [`a short line ${marker}`, `a line with a tab\tand ${marker}`, `${'a long line, typed in pieces. '.repeat(40)}${marker}`];
      await driver.box.fill(lines[0]);
      await sendIt(driver);
      await driver.setState(working());
      for (const line of lines.slice(1)) {
        await driver.box.fill(line);
        await sendIt(driver);
      }
      await standInSays(driver, state => state.taken.map(taken => taken.text), lines);
    });
    // Tower's own files: its log, and its database with its journal. The terminal's output (what Claude
    // Code draws of what it took, as of any key typed at it) is in neither.
    const files = [TOWER.logFile, ...readdirSync(TOWER.dirs.agentFarm).filter(name => name.startsWith('global.db')).map(name => path.join(TOWER.dirs.agentFarm, name))];
    expect(files.filter(file => statSync(file).isFile()).length).toBeGreaterThanOrEqual(2);
    for (const file of files) expect(readFileSync(file).includes(marker), file).toBe(false);
  });

  test('C1, detail 8, detail 5: a line is refused busy on a screen that never settles, composer-busy over text typed at the terminal and not-ready under a dialog, writing nothing; Clear it on a box emptied meanwhile says so', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      const notice = driver.view.locator('.cv-input-notice');
      const refused = async (line: string, says: RegExp) => {
        await driver.box.fill(line);
        await sendIt(driver);
        await expect(notice).toContainText(says);
        await expect(driver.box).toHaveValue(line);
        await driver.box.fill('');
      };

      // A screen whose frames never finish: no settled reading within a second.
      await driver.command({ op: 'unsettled', ms: 2_500 });
      await refused('while it draws', /terminal was busy/);
      await driver.page.waitForTimeout(1_500);

      // Someone typing at the terminal: the line never merges with their text. Two rows, which the view
      // cannot read whole (Issue #2260): the refusal's notice stays, with Clear it. Text it can read is
      // the differing drafts' notice instead (below, "Issue #2260").
      await driver.typeAtTerminal('someone else\ntyping');
      await standInSays(driver, state => state.box, 'someone else\ntyping');
      await refused('onto their text', /input box holds text/);
      expect(driver.standInState().box).toBe('someone else\ntyping');
      // Emptied at the terminal before Clear it is pressed: Tower writes nothing, and says why.
      await driver.typeAtTerminal('\x15\x7f\x15');
      await standInSays(driver, state => state.box, '');
      await press(driver, notice.getByRole('button', { name: 'Clear it' }));
      await expect(notice).toContainText("Claude Code's input box is already empty");

      // A dialog: no box on screen.
      await driver.command({ op: 'dialog', kind: 'permission' });
      await refused('under a dialog', /showing something in the terminal/);
      await driver.command({ op: 'close-dialog' });

      expect(driver.standInState().taken).toEqual([]);
      expect(driver.standInState().keys.map(key => key.key)).toEqual(['ctrl-u', 'backspace', 'ctrl-u']);
      // Afterwards a line goes.
      await driver.box.fill('now it goes');
      await sendIt(driver);
      await standInSays(driver, state => state.taken.map(taken => taken.text), ['now it goes']);
    });
  });

  test('Issue #2290: a command the view does not know opens a panel: every line after it is refused, the same command again too, with Open terminal, and no key reaches the panel', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      const notice = driver.view.locator('.cv-input-notice');
      await driver.box.fill('/invented-panel');
      await sendIt(driver);
      await standInSays(driver, state => state.taken.map(taken => taken.text), ['/invented-panel']);
      await driver.command({ op: 'end' });
      await driver.command({ op: 'dialog', kind: 'panel' });

      for (const line of ['/invented-panel', 'a line']) {
        await driver.box.fill(line);
        await sendIt(driver);
        await expect(notice).toContainText('Not sent: Claude Code is showing something in the terminal.');
        await expect(notice.getByRole('button', { name: 'Open terminal' })).toHaveCount(1);
        await expect(driver.box).toHaveValue(line);
        await driver.box.fill('');
      }
      expect(driver.standInState().keys.filter(key => key.on === 'panel')).toEqual([]);
      expect(driver.standInState().taken).toHaveLength(1);

      // Closed at the terminal, a line goes.
      await driver.command({ op: 'close-dialog' });
      await driver.box.fill('now it goes');
      await sendIt(driver);
      await standInSays(driver, state => state.taken.map(taken => taken.text), ['/invented-panel', 'now it goes']);
    });
  });

  test('Issue #2310: mail to an agent at a panel under its echoed command is held as no input box, the agent shows as needing a person, and the mail goes once the panel is closed', async ({ browser }) => {
    await runInput(browser, PHONE, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      await driver.command({ op: 'dialog', kind: 'panel' });
      const workspace = driver.pane.workspaceOf(INPUT_TABS.view);
      const sent = await driver.calls.json('POST', '/api/send', { to: 'architect:main', workspace: workspace.path, message: 'An invented message' });
      expect(sent).toMatchObject({ held: true, reason: 'busy', detail: 'no-composer-marker' });

      // About 15 s of checks, then every surface says it: the state word here, the panel still untouched.
      const needsInput = async () => {
        const { architects } = await driver.calls.json<OverviewData>('GET', `/workspace/${workspace.enc}/api/overview`);
        return architects?.find(architect => architect.name === 'main')?.agentState?.needsInput?.screen ?? null;
      };
      await expect.poll(needsInput, { timeout: 60_000 }).toBe('no-input-box');
      expect(driver.standInState().keys.filter(key => key.on === 'panel')).toEqual([]);
      // The scratch HOME has no GitHub sign-in, and the page then draws that error in place of the list:
      // the overview the page gets is Tower's own, without it.
      await driver.page.route('**/api/overview', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json() as OverviewData, errors: undefined } });
      });
      await driver.page.getByRole('tab', { name: 'Work' }).click();
      await expect(driver.page.locator('.attention-row').filter({ hasText: 'No input box found' })).toHaveCount(1);
      const evidence = process.env.CONVERSATION_EVIDENCE;
      await driver.page.screenshot({ path: evidence ? path.join(evidence, '2310-panel-390.png') : test.info().outputPath('panel.png') });

      await driver.command({ op: 'close-dialog' });
      await standInSays(driver, state => state.taken.length, 1);
      await expect.poll(needsInput).toBeNull();
      await expect(driver.page.locator('.attention-row')).toHaveCount(0);
      await driver.page.unrouteAll({ behavior: 'wait' });
    });
  });

  test('Detail 5: Stop\'s refusals, each from its own screen (C2–C4): the account dialog, a screen not working, text in the box, a screen that never settles; no Esc reaches the stand-in', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(working());
      const notice = driver.view.locator('.cv-input-notice');
      const stopRefused = async (says: string, openTerminal: number) => {
        await press(driver, driver.stopButton);
        await expect(notice).toContainText(says);
        await expect(notice.getByRole('button', { name: 'Open terminal' })).toHaveCount(openTerminal);
        await expect(driver.stopButton).toBeEnabled();
      };

      // C2: the account dialog, which Esc would end.
      await driver.command({ op: 'dialog', kind: 'account' });
      await stopRefused('Not stopped: Claude Code is showing something in the terminal.', 1);
      await driver.command({ op: 'close-dialog' });
      // C3: the served state says working, the screen does not.
      await driver.command({ op: 'end' });
      await stopRefused('Not stopped: Claude Code is not working.', 0);
      // Text in the box: the screen cannot say whether Esc would stop a turn.
      await driver.command({ op: 'begin', prompt: 'An invented prompt' });
      await driver.typeAtTerminal('a draft at the terminal');
      await standInSays(driver, state => state.box, 'a draft at the terminal');
      await stopRefused("Not stopped: Claude Code's input box holds text", 1);
      await driver.typeAtTerminal('\x15');
      // No settled reading.
      await driver.command({ op: 'unsettled', ms: 2_500 });
      await stopRefused('Not stopped: try again.', 0);

      expect(await driver.sentKeys()).toEqual(['escape', 'escape', 'escape', 'escape']);
      expect(driver.standInState().keys.filter(key => key.key === 'escape')).toEqual([]);
    });
  });

  test('R8.11, C4: a line whose Enter was lost stays in Claude Code\'s box; after 3 s the page offers Press Enter, which Tower writes only while the box holds that line', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      await driver.command({ op: 'lose-enter' });
      await driver.box.fill('press it for me');
      await sendIt(driver);
      const row = driver.view.locator('.cv-list > article', { hasText: 'press it for me' });
      await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
      await standInSays(driver, state => state.box, 'press it for me');
      await expect(row.locator('.cv-sent-word')).toHaveText('Claude Code has not taken this line yet', { timeout: 5_000 });
      const pressEnter = row.getByRole('button', { name: 'Press Enter in the terminal' });

      // The box holds something else: refused, nothing written. Issue #2274: the view no longer says the
      // line was not taken, nor offers Press Enter again; it says it cannot tell, and offers the terminal.
      await driver.typeAtTerminal('\x15something else');
      await standInSays(driver, state => state.box, 'something else');
      await press(driver, pressEnter);
      const notice = driver.view.locator('.cv-input-notice');
      await expect(notice).toContainText("Not pressed: Claude Code's input box does not hold this line.");
      expect(driver.standInState().taken).toEqual([]);
      await expect(row.locator('.cv-sent-word')).toHaveText('The view cannot tell whether Claude Code took this line');
      await expect(row.getByRole('button', { name: 'Press Enter in the terminal' })).toHaveCount(0);
      await expect(row.getByRole('button', { name: 'Open terminal' })).toHaveCount(1);

      // The line again, Enter pressed at the terminal: taken, and the record shows it.
      await driver.typeAtTerminal('\x15press it for me');
      await standInSays(driver, state => state.box, 'press it for me');
      await driver.typeAtTerminal('\r');
      await standInSays(driver, state => state.taken.map(taken => taken.text), ['press it for me']);
      await driver.append([prompt('press it for me')]);
      await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
      expect(await driver.sentKeys()).toEqual(['enter']);
    });
  });

  test('SC2.8, SC2.9 (automated halves): Stop before output hands the line back and the state leaves working within 2 s; Stop after output draws the interrupt row and the state leaves working within 2 s', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      const state = driver.view.locator('.cv-state-line');
      const notice = driver.view.locator('.cv-input-notice');

      // Before output: the stand-in took the line as its turn's prompt, and nothing is drawn under it yet.
      await driver.box.fill('a line to stop');
      await sendIt(driver);
      await standInSays(driver, standIn => standIn.turn?.prompt, 'a line to stop');
      await driver.setState(working());
      await expect(state).toHaveAttribute('data-state', 'working');
      let stoppedAt = Date.now();
      await press(driver, driver.stopButton);
      await expect(state).toHaveAttribute('data-state', 'idle', { timeout: 2_000 });
      expect(Date.now() - stoppedAt).toBeLessThanOrEqual(2_000);
      await expect(notice).toContainText("Claude Code's input box holds your stopped line.");
      await expect(driver.box).toHaveValue('a line to stop');
      expect(driver.standInState().box).toBe('a line to stop');
      await press(driver, notice.getByRole('button', { name: 'Clear it' }));
      await standInSays(driver, standIn => standIn.box, '');

      // After output: the interrupt row.
      await driver.setState(idle());
      await driver.setState(working());
      await expect(state).toHaveAttribute('data-state', 'working');
      stoppedAt = Date.now();
      await press(driver, driver.stopButton);
      await expect(state).toHaveAttribute('data-state', 'idle', { timeout: 2_000 });
      expect(Date.now() - stoppedAt).toBeLessThanOrEqual(2_000);
      await standInSays(driver, standIn => standIn.turn, null);
      await expect(notice).toHaveCount(0);
      expect(driver.standInState().keys.filter(key => key.key === 'escape').map(key => key.on)).toEqual(['turn', 'turn']);
    });
  });

  // The real run on 2.1.346: a Stop during text, then within 4 s a line and a Stop that Claude Code handed
  // back. Tower's watch after the first Stop saw that hand-back too, and its late answer replaced the
  // page's notice with "holds text", 23 ms after the right one. What a person sees: every notice from
  // the second Stop until the first Stop's watch is over, and Tower's answers by key.
  test('R7.3: two Stops within the watch: the page says the stopped line is back, and only that, until the first Stop\'s watch is over', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      const state = driver.view.locator('.cv-state-line');
      const notice = driver.view.locator('.cv-input-notice');
      const BACK = "Claude Code's input box holds your stopped line.";

      // The first Stop: written, with nothing to hand back (no turn of the stand-in's), so Tower watches the
      // box for STOP_WATCH_MS.
      await driver.setState(working());
      await expect(state).toHaveAttribute('data-state', 'working');
      const firstAt = Date.now();
      await press(driver, driver.stopButton);
      await expect.poll(() => driver.keyResults().length).toBe(1);
      await driver.setState(idle());
      await expect(state).toHaveAttribute('data-state', 'idle');

      // Every notice the page shows from here on, as a person would have read it.
      await driver.page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { noticesSeen: string[] }).noticesSeen = seen;
        const look = () => {
          const shown = document.querySelector('.cv-input-notice')?.textContent ?? '';
          if (shown !== '' && seen.at(-1) !== shown) seen.push(shown);
        };
        new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
      });

      // The second: a line taken as the turn's prompt, stopped before output, handed back.
      await driver.box.fill('a line stopped within the watch');
      await sendIt(driver);
      await standInSays(driver, standIn => standIn.turn?.prompt, 'a line stopped within the watch');
      await driver.setState(working());
      await expect(state).toHaveAttribute('data-state', 'working');
      await press(driver, driver.stopButton);
      await expect(notice).toContainText(BACK);
      expect(Date.now() - firstAt, 'the hand-back came while the first Stop was still watched').toBeLessThan(STOP_WATCH_MS);

      // Until the first Stop's watch is over, and a look after it: the one notice, nothing else.
      await driver.page.waitForTimeout(Math.max(0, firstAt + STOP_WATCH_MS + 1_000 - Date.now()));
      const seen = await driver.page.evaluate(() => (window as unknown as { noticesSeen: string[] }).noticesSeen);
      expect(seen.length, 'a notice was shown').toBeGreaterThan(0);
      expect(seen.filter(text => !text.includes(BACK)), 'no notice but the hand-back\'s').toEqual([]);
      await expect(notice).toContainText(BACK);
      // Tower's answers: the first Stop once (written), the second twice (written, then its hand-back).
      const answers = driver.keyResults().map(result => result.payload);
      expect(answers).toEqual([
        { id: 1, status: 'written' },
        { id: 2, status: 'written' },
        { id: 2, status: 'written', composerBusy: true, handedBack: true },
      ]);
      await press(driver, notice.getByRole('button', { name: 'Clear it' }));
      await standInSays(driver, standIn => standIn.box, '');
    });
  });

  test('SC2.22, SC2.25 (detail 3, detail 6): control characters never act as keys; a line of them alone is not sent, and Tower rejects it; a shell takes no line and no key; a codex agent\'s terminal takes them by its workspace\'s route (Spec 2414) and writes nothing where Codex\'s box is not drawn', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      await driver.box.fill('one\x1btwo\x03three\tfour');
      await sendIt(driver);
      const row = driver.view.locator('.cv-list > article', { hasText: 'onetwothree' });
      await expect(row).toContainText('2 control characters removed');
      // Written as a paste, for its tab: the tab arrives inside the paste, and no Esc or Ctrl+C acts.
      await standInSays(driver, state => state.taken.map(taken => taken.text), ['onetwothree\tfour']);
      expect(driver.standInState().pastes).toEqual(['onetwothree\tfour']);
      expect(driver.standInState().keys.map(key => key.key)).toEqual(['enter']);
      expect(driver.standInState().strays).toEqual([]);

      // Control characters alone: the page sends nothing.
      await driver.box.fill('\x1b\x03');
      await sendIt(driver);
      await driver.page.waitForTimeout(500);
      expect(await driver.sentLines()).toEqual(['onetwothree\tfour']);

      // Tower's half, on its own socket: rejected, nothing written. Then a shell and a codex agent's terminal.
      // By the workspace's route, where the architect's terminal takes lines (Spec 2245: the root route is
      // the machine's, which would refuse any workspace agent's line for its scope, not its content).
      const workspace = driver.pane.workspaceOf(INPUT_TABS.view);
      const shell = await driver.calls.json<{ terminalId?: string; id: string }>('POST', `/workspace/${workspace.enc}/api/tabs/shell`, {});
      const shellTerminal = shell.terminalId ?? (await workspace.state()).utils?.find(util => util.id === shell.id)?.terminalId ?? '';
      expect(shellTerminal).not.toBe('');
      expect(await lineAndKey(driver.calls.site, driver.terminalId, '\x1b\x03', false, workspace.enc)).toEqual({ line: 'rejected', key: null });
      const codexTerminal = driver.pane.terminalIdOf(INPUT_TABS.codex);
      for (const [terminalId, route] of [[shellTerminal, null], [shellTerminal, workspace.enc], [codexTerminal, null]] as const) {
        expect(await lineAndKey(driver.calls.site, terminalId, 'hello', true, route), `${terminalId} by ${route ?? 'the root'}`).toEqual({ line: 'rejected', key: 'rejected' });
      }
      // Spec 2414: a Codex agent's terminal takes a line and a key by its workspace's route, through Codex's
      // input profile. This one is the suite's echo stub, which draws no Codex box and never shows its cursor
      // (so Tower may first wait out a resize's quiet): the line and the key are refused or time out, and
      // nothing is written, never `rejected` as a terminal that takes no input.
      const codex = await lineAndKey(driver.calls.site, codexTerminal, 'hello', true, workspace.enc, 10_000);
      expect(['not-ready', 'busy'], `the line to ${codexTerminal}`).toContain(codex.line);
      expect(['not-ready', 'busy'], `the key to ${codexTerminal}`).toContain(codex.key);
      expect(driver.standInState().keys.map(key => key.key)).toEqual(['enter']);
      expect(driver.standInState().taken).toHaveLength(1);
    });
  });

  test('SC2.6 (evidence): key to paint in the box, at 0 and 300 ms of added one-way delay', async ({ browser }) => {
    const dir = process.env.CONVERSATION_EVIDENCE;
    test.skip(dir === undefined || dir === '', 'CONVERSATION_EVIDENCE=<dir> measures it and writes the numbers there');
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(idle());
      const results: Record<string, { keys: number; median: number; p95: number }> = {};
      for (const delay of [0, 300]) {
        await driver.script({ resultDelayMs: delay });
        // A line awaiting its result while the person types the next.
        await driver.box.fill(`a line at ${delay} ms`);
        await sendIt(driver);
        await driver.page.evaluate(() => {
          const box = document.querySelector<HTMLTextAreaElement>('.cv-view textarea')!;
          const times: number[] = [];
          (window as unknown as { __keyToPaint: number[] }).__keyToPaint = times;
          let down = 0;
          box.addEventListener('keydown', event => { down = event.timeStamp; });
          box.addEventListener('input', () => {
            const at = down;
            requestAnimationFrame(() => requestAnimationFrame(now => times.push(now - at)));
          });
        });
        await driver.box.pressSequentially('the quick brown fox jumps over the lazy dog '.repeat(5), { delay: 40 });
        const times = (await driver.page.evaluate(() => (window as unknown as { __keyToPaint: number[] }).__keyToPaint)).sort((a, b) => a - b);
        const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
        results[`${delay} ms`] = { keys: times.length, median: Math.round(at(0.5) * 10) / 10, p95: Math.round(at(0.95) * 10) / 10 };
        await driver.box.fill('');
      }
      writeFileSync(path.join(dir!, 'sc2.6-key-to-paint.json'), `${JSON.stringify({ method: 'headless Chromium, real key events; keydown to the second animation frame after input', results }, null, 1)}\n`);
      for (const result of Object.values(results)) {
        expect(result.median).toBeLessThanOrEqual(34);
        expect(result.p95).toBeLessThanOrEqual(50);
      }
    });
  });
});

test.describe('Spec 2337: a line with images, on the stand-in', () => {
  const notice = (driver: TowerInputDriver) => driver.view.locator('.cv-input-notice');
  const attached = (driver: TowerInputDriver) => driver.view.locator('.cv-attachment');

  /** The view opened, the agent idle, these images in its box and uploaded: where Tower kept each. */
  async function withImages(driver: TowerInputDriver, files: readonly InputFile[]): Promise<string[]> {
    await driver.open(session());
    await driver.setState(idle());
    return await attachAll(driver, files);
  }

  async function attachAll(driver: TowerInputDriver, files: readonly InputFile[]): Promise<string[]> {
    await driver.attach(files);
    await expect(driver.view.locator('.cv-attachment[data-state="ready"]')).toHaveCount(files.length);
    const uploads = await driver.uploads();
    return files.map(file => uploads.findLast(upload => upload.bytes === file.buffer.length)!.path!);
  }

  async function expectBack(driver: TowerInputDriver, line: string, images: number): Promise<void> {
    await expect(driver.box).toHaveValue(line);
    await expect(attached(driver)).toHaveCount(images);
  }

  const keysOf = (driver: TowerInputDriver) => driver.standInState().keys.map(key => key.key);

  for (const viewport of [PHONE, DESKTOP]) {
    test(`SC3, R4.1: each image's path is pasted alone, in order, then the text typed: Claude Code takes one prompt holding both images, Tower's copies byte for byte, named in no log (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        const paths = await withImages(driver, [SQUARE, TRIANGLE]);
        await driver.box.fill('which of these is red?');
        await sendIt(driver);
        await standInSays(driver, state => state.taken.map(({ text: taken, images, as }) => ({ taken, images, as })), [
          { taken: '[Image #1] [Image #2] which of these is red?', images: paths, as: 'prompt' },
        ]);
        expect(driver.standInState().pastes).toEqual(paths);
        expect(keysOf(driver)).toEqual(['enter']);
        expect(paths.map(kept => path.dirname(kept))).toEqual(Array(2).fill(path.join(TOWER.dirs.agentFarm, 'paste-images')));
        expect(readFileSync(paths[0]).equals(SQUARE.buffer)).toBe(true);
        expect(readFileSync(paths[1]).equals(TRIANGLE.buffer)).toBe(true);
        const log = readFileSync(TOWER.logFile, 'utf-8');
        for (const kept of paths) expect(log.includes(path.basename(kept)), 'an image\'s path in Tower\'s log').toBe(false);
      });
    });

    test(`SC14, R4.8: Stop while the second image is attached: Claude Code's box is emptied, no Esc and no Enter reach it, and the line and both images are back (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await withImages(driver, [SQUARE, TRIANGLE]);
        await driver.command({ op: 'image-delay', ms: 1_500 });
        await driver.box.fill('wait, not yet');
        await sendIt(driver);
        // The first image shown, the second's path pasted and still being read.
        await standInSays(driver, state => [state.pastes.length, state.box.startsWith('[Image #1] /')], [2, true]);
        await press(driver, driver.stopButton);
        await expect(notice(driver)).toContainText('Not sent: you stopped it. Your line and its images are back in the box.');
        await expectBack(driver, 'wait, not yet', 2);
        expect(driver.keyResults().map(result => result.payload)).toEqual([{ id: 1, status: 'written', cancelled: true }]);
        expect(driver.standInState().box).toBe('');
        // Past when the second image would have been shown: the box stays empty.
        await driver.page.waitForTimeout(2_000);
        expect(driver.standInState().box).toBe('');
        expect(driver.standInState().taken).toEqual([]);
        expect(new Set(keysOf(driver)).has('escape')).toBe(false);
        expect(new Set(keysOf(driver)).has('enter')).toBe(false);
      });
    });
  }

  test('SC14: a Stop from another page, while this page\'s line attaches its image, is refused busy and leaves the line alone', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await driver.open(session());
      await driver.setState(working());
      const other = await driver.anotherWindow() as TowerInputDriver;
      await expect(other.stopButton).toBeEnabled();
      const paths = await attachAll(driver, [SQUARE]);
      await driver.command({ op: 'image-delay', ms: 3_500 });
      await driver.box.fill('for the queue');
      await sendIt(driver);
      await standInSays(driver, state => state.pastes, paths);
      await press(other, other.stopButton);
      await expect(notice(other)).toContainText('Not stopped: try again.');
      expect(driver.standInState().taken, 'the line was still being attached').toEqual([]);
      await standInSays(driver, state => state.taken.map(({ text: taken, images, as }) => ({ taken, images, as })), [
        { taken: '[Image #1] for the queue', images: paths, as: 'queued' },
      ]);
      expect(keysOf(driver)).toEqual(['enter']);
      await expect(notice(driver)).toHaveCount(0);
    });
  });

  test('R4.2, R5.5: an image Claude Code does not attach: after the whole wait nothing more is written, the line and its images are back, what was written stays in Claude Code\'s box until Clear it', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      const paths = await withImages(driver, [SQUARE, TRIANGLE]);
      await driver.command({ op: 'refuse-images' });
      await driver.box.fill('never as a path');
      const sentAt = Date.now();
      await sendIt(driver);
      await expect(notice(driver)).toContainText('Not sent: Claude Code did not take an image. Its input box holds what was written.', { timeout: 10_000 });
      expect(Date.now() - sentAt).toBeGreaterThanOrEqual(IMAGE_ATTACH_WAIT_MS);
      await expectBack(driver, 'never as a path', 2);
      // The first path alone: no second image, no text, no Enter.
      expect(driver.standInState().box).toBe(paths[0]);
      expect(driver.standInState().taken).toEqual([]);
      expect(keysOf(driver)).toEqual([]);
      await press(driver, notice(driver).getByRole('button', { name: 'Clear it' }));
      await standInSays(driver, state => state.box, '');
      await expectBack(driver, 'never as a path', 2);
    });
  });

  test('R5.4: an image gone from Tower: nothing is written, that image alone is marked, and once uploaded again the line goes', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      const paths = await withImages(driver, [SQUARE, TRIANGLE]);
      unlinkSync(paths[1]);
      await driver.box.fill('both of these');
      await sendIt(driver);
      await expect(notice(driver)).toContainText('Not sent: an image was no longer on Tower. Try again on it, then Send.');
      await expectBack(driver, 'both of these', 2);
      await expect(attached(driver).nth(0)).toHaveAttribute('data-state', 'ready');
      await expect(attached(driver).nth(1)).toContainText('Not uploaded: it was no longer on Tower');
      expect(driver.standInState().pastes).toEqual([]);
      await press(driver, attached(driver).nth(1).getByRole('button', { name: /^Try again/ }));
      await expect(driver.view.locator('.cv-attachment[data-state="ready"]')).toHaveCount(2);
      const again = (await driver.uploads()).at(-1)!.path!;
      expect(again).not.toBe(paths[1]);
      await sendIt(driver);
      await standInSays(driver, state => state.taken.map(taken => taken.images), [[paths[0], again]]);
    });
  });

  test('SC8, R5.3: over text typed at the terminal, a line with an image is refused and comes back whole, and that text is not touched', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await withImages(driver, [SQUARE]);
      await driver.box.fill('onto their text');
      // Two rows, which the view cannot read whole (Issue #2260): the refusal's own notice stays.
      await driver.typeAtTerminal('someone else\ntyping');
      await standInSays(driver, state => state.box, 'someone else\ntyping');
      await sendIt(driver);
      await expect(notice(driver)).toContainText(/input box holds text/);
      await expectBack(driver, 'onto their text', 1);
      expect(driver.standInState().box).toBe('someone else\ntyping');
      expect(driver.standInState().pastes).toEqual([]);
    });
  });

  test('SC8, R5.6: stopped before any output, the line and its image are back in the view and Claude Code\'s box holds them too; Clear it empties that one alone, and the line sent again is one prompt with its image', async ({ browser }) => {
    await runInput(browser, PHONE, async driver => {
      const paths = await withImages(driver, [SQUARE]);
      await driver.box.fill('a line to stop');
      await sendIt(driver);
      await standInSays(driver, state => state.turn?.prompt, '[Image #1] a line to stop');
      await driver.setState(working());
      await press(driver, driver.stopButton);
      await expect(notice(driver)).toContainText("Claude Code's input box holds your stopped line.");
      await expectBack(driver, 'a line to stop', 1);
      expect(driver.standInState().box).toBe('[Image #1] a line to stop');
      await press(driver, notice(driver).getByRole('button', { name: 'Clear it' }));
      await standInSays(driver, state => state.box, '');
      await expectBack(driver, 'a line to stop', 1);
      await driver.setState(idle());
      await sendIt(driver);
      await standInSays(driver, state => state.taken.map(({ text: taken, images }) => ({ taken, images })), [
        { taken: '[Image #1] a line to stop', images: paths },
        { taken: '[Image #2] a line to stop', images: paths },
      ]);
    });
  });

  test('R5.7, C4: Press Enter is written only while Claude Code\'s box holds the line\'s text and as many images as it has', async ({ browser }) => {
    await runInput(browser, DESKTOP, async driver => {
      await withImages(driver, [SQUARE]);
      const lost = async (line: string) => {
        await driver.command({ op: 'lose-enter' });
        await driver.box.fill(line);
        await sendIt(driver);
        const row = driver.view.locator('.cv-list > article', { hasText: line });
        await expect(row.locator('.cv-sent-word')).toHaveText('Claude Code has not taken this line yet', { timeout: 10_000 });
        return row.getByRole('button', { name: 'Press Enter in the terminal' });
      };

      // The same words without the image: not that line.
      const first = await lost('press the first');
      await standInSays(driver, state => state.box, '[Image #1] press the first');
      await driver.typeAtTerminal('\x15press the first');
      await standInSays(driver, state => state.box, 'press the first');
      await press(driver, first);
      await expect(notice(driver)).toContainText("Not pressed: Claude Code's input box does not hold this line.");
      expect(driver.standInState().taken).toEqual([]);
      await driver.typeAtTerminal('\x15');
      await standInSays(driver, state => state.box, '');

      const paths = await attachAll(driver, [TRIANGLE]);
      const second = await lost('press the second');
      await standInSays(driver, state => state.box, '[Image #2] press the second');
      await press(driver, second);
      await standInSays(driver, state => state.taken.map(({ text: taken, images }) => ({ taken, images })), [
        { taken: '[Image #2] press the second', images: paths },
      ]);
    });
  });
});

test.describe('Issue #2260: one draft with Claude Code\'s input box, on the stand-in', () => {
  const notice = (driver: TowerInputDriver) => driver.view.locator('.cv-input-notice');
  const control = (driver: TowerInputDriver) => driver.pane.tab(INPUT_TABS.view).getByRole('button', { name: 'Conversation view', exact: true });

  /** This tab flipped to its terminal, as the person flips it. */
  async function toTerminal(driver: TowerInputDriver): Promise<void> {
    await press(driver, control(driver));
    await expect(control(driver)).toHaveAttribute('aria-pressed', 'false');
    await expect(driver.view).toBeHidden();
  }

  /** This tab flipped back to its conversation. */
  async function toView(driver: TowerInputDriver): Promise<void> {
    await press(driver, control(driver));
    await expect(control(driver)).toHaveAttribute('aria-pressed', 'true');
    await expect(driver.view).toBeVisible();
  }

  /** The page as it stands, kept with the test, and in `CONVERSATION_EVIDENCE` when set. */
  async function shot(driver: TowerInputDriver, name: string): Promise<void> {
    const dir = process.env.CONVERSATION_EVIDENCE;
    const file = dir !== undefined && dir !== '' ? path.join(dir, `2260-${name}-${driver.viewport.name}.png`) : test.info().outputPath(`${name}.png`);
    await driver.page.screenshot({ path: file });
    await test.info().attach(name, { path: file, contentType: 'image/png' });
  }

  /** The newest entry of the box's history: Up from an empty box. The box is left as it was. */
  async function newestInHistory(driver: TowerInputDriver): Promise<string> {
    const before = await driver.box.inputValue();
    await driver.box.fill('');
    await driver.box.press('ArrowUp');
    const newest = await driver.box.inputValue();
    await driver.box.press('Escape');
    await driver.box.fill(before);
    return newest;
  }

  for (const viewport of [PHONE, DESKTOP]) {
    test(`typed at the terminal, then the view shown: the draft is in the view's box, Claude Code's is empty, and it is sent from the view once (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await toTerminal(driver);
        await driver.typeAtTerminal('half a thought from the terminal');
        await standInSays(driver, state => state.box, 'half a thought from the terminal');
        await toView(driver);
        await expect(driver.box).toHaveValue('half a thought from the terminal');
        await standInSays(driver, state => state.box, '');
        await expect(notice(driver)).toHaveCount(0);
        await shot(driver, 'terminal-to-view');
        await sendIt(driver);
        await standInSays(driver, state => state.taken.map(taken => taken.text), ['half a thought from the terminal']);
      });
    });

    test(`Spec 2337, SC11, R5.8: with an image attached, flipping to the terminal puts no draft there and says why; the draft and its image are in the view as they were (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await driver.attach([SQUARE]);
        await expect(driver.view.locator('.cv-attachment[data-state="ready"]')).toHaveCount(1);
        await driver.box.fill('words about a picture');
        await toTerminal(driver);
        // A put is written within about a second: wait past it.
        await driver.page.waitForTimeout(1_500);
        expect(driver.standInState().box).toBe('');
        expect(driver.standInState().pastes).toEqual([]);
        await toView(driver);
        await expect(notice(driver)).toContainText('Your draft and its images stay in the conversation view');
        await expect(driver.box).toHaveValue('words about a picture');
        await expect(driver.view.locator('.cv-attachment[data-state="ready"]')).toHaveCount(1);
      });
    });

    test(`typed in the view, then the terminal shown: the draft is in Claude Code's box, not sent, and the view's is empty; sent from the terminal once (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await driver.box.fill('a draft typed in the view');
        await toTerminal(driver);
        await standInSays(driver, state => state.box, 'a draft typed in the view');
        // The view is hidden behind the terminal: its box read by its element, which a role query skips.
        await expect(driver.view.locator('textarea')).toHaveValue('');
        await shot(driver, 'view-to-terminal');
        expect(driver.standInState().taken).toEqual([]);
        expect(driver.standInState().keys.map(key => key.key)).toEqual([]);
        // Sent at the terminal; back in the view, nothing is left to say.
        await driver.typeAtTerminal('\r');
        await standInSays(driver, state => state.taken.map(taken => taken.text), ['a draft typed in the view']);
        await toView(driver);
        await expect(driver.box).toHaveValue('');
        await expect(notice(driver)).toHaveCount(0);
        expect(driver.standInState().box).toBe('');
      });
    });

    test(`the draft put there and back: flipped to the terminal and to the view again, it is in the view's box alone (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await driver.box.fill('there and back');
        await toTerminal(driver);
        await standInSays(driver, state => state.box, 'there and back');
        await toView(driver);
        await expect(driver.box).toHaveValue('there and back');
        await standInSays(driver, state => state.box, '');
        await expect(notice(driver)).toHaveCount(0);
        expect(driver.standInState().taken).toEqual([]);
      });
    });

    test(`a line handed back by Stop, in both boxes: sent again from the view, it is taken once (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await driver.box.fill('a line to stop');
        await sendIt(driver);
        await standInSays(driver, standIn => standIn.turn?.prompt, 'a line to stop');
        await driver.setState(working());
        await press(driver, driver.stopButton);
        await expect(notice(driver)).toContainText("Claude Code's input box holds your stopped line.");
        await expect(driver.box).toHaveValue('a line to stop');
        expect(driver.standInState().box).toBe('a line to stop');
        await driver.setState(idle());
        await sendIt(driver);
        // Enter alone onto Claude Code's copy; or, when focus in the box took it first (a desktop's Enter
        // focuses the box), the line typed into the emptied box. Taken once either way, never merged.
        await standInSays(driver, standIn => standIn.taken.map(taken => taken.text), ['a line to stop', 'a line to stop']);
        await expect(driver.box).toHaveValue('');
        await driver.page.waitForTimeout(1_000);
        expect(driver.standInState().taken).toHaveLength(2);
        expect(driver.standInState().box).toBe('');
      });
    });

    test(`the same line in both boxes: sent once, by Enter alone (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await driver.box.fill('the same line');
        // Another window on the terminal types it too.
        await driver.typeAtTerminal('the same line');
        await standInSays(driver, state => state.box, 'the same line');
        await sendIt(driver);
        await standInSays(driver, state => state.taken.map(taken => taken.text), ['the same line']);
        expect(driver.standInState().keys.map(key => key.key)).toEqual(['enter']);
        await expect(driver.box).toHaveValue('');
      });
    });

    test(`both hold text that differs: one notice with Use the terminal's and Keep this one; the text that leaves goes to the history (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await driver.box.fill('mine');
        await driver.typeAtTerminal('theirs');
        await standInSays(driver, state => state.box, 'theirs');
        // Entering the view again: the page hidden and shown.
        await hideAndShow(driver.page);
        await expect(notice(driver)).toContainText("Claude Code's input box holds other text: “theirs”.");
        await expect(notice(driver).getByRole('button')).toHaveText(["Use the terminal's", 'Keep this one', '×']);
        await shot(driver, 'differs');
        expect(driver.standInState().box).toBe('theirs');

        await press(driver, notice(driver).getByRole('button', { name: "Use the terminal's" }));
        await expect(driver.box).toHaveValue('theirs');
        await standInSays(driver, state => state.box, '');
        await expect(notice(driver)).toHaveCount(0);
        expect(await newestInHistory(driver)).toBe('mine');

        await driver.box.fill('mine again');
        await driver.typeAtTerminal('theirs again');
        await standInSays(driver, state => state.box, 'theirs again');
        await hideAndShow(driver.page);
        await expect(notice(driver)).toContainText('“theirs again”');
        await press(driver, notice(driver).getByRole('button', { name: 'Keep this one' }));
        await standInSays(driver, state => state.box, '');
        await expect(driver.box).toHaveValue('mine again');
        await expect(notice(driver)).toHaveCount(0);
        expect(await newestInHistory(driver)).toBe('theirs again');
        expect(driver.standInState().taken).toEqual([]);
      });
    });

    test(`a paste placeholder in Claude Code's box: said, never guessed, and a draft typed here stays here (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await toTerminal(driver);
        await driver.typeAtTerminal(`\x1b[200~${'a pasted line\n'.repeat(80)}\x1b[201~`);
        await expect.poll(() => /^\[Pasted text #\d+ \+\d+ lines\]$/u.test(driver.standInState().box)).toBe(true);
        const placeholder = driver.standInState().box;
        await toView(driver);
        await expect(notice(driver)).toContainText("Claude Code's input box holds text this view cannot show.");
        await expect(notice(driver).getByRole('button', { name: 'Open terminal' })).toHaveCount(1);
        await expect(driver.box).toHaveValue('');
        await shot(driver, 'placeholder');

        await driver.box.fill('mine');
        await toTerminal(driver);
        await toView(driver);
        await expect(driver.box).toHaveValue('mine');
        expect(driver.standInState().box).toBe(placeholder);
        expect(driver.standInState().taken).toEqual([]);
        expect(driver.standInState().keys).toEqual([]);
      });
    });

    test(`a second page left on the view takes nothing when its connection comes back: what is typed at the terminal stays there, until that page is used (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        // A second page on the same agent, left showing its view; this page, the one in hand, on the terminal.
        const unattended = await driver.anotherWindow();
        await expect(unattended.view).toBeVisible();
        await toTerminal(driver);
        await expect(unattended.view).toBeVisible();
        await driver.typeAtTerminal('typed on the device in hand');
        await standInSays(driver, state => state.box, 'typed on the device in hand');

        // Both pages' connections to the terminal drop and come back, as on a Tower restart.
        const connections = (await unattended.traffic()).connections;
        await driver.dropConnection(300);
        await expect.poll(async () => (await unattended.traffic()).connections, { timeout: 15_000 }).toBeGreaterThan(connections);
        await expect(unattended.view).toHaveAttribute('data-lines', 'ready', { timeout: 15_000 });
        // A take is answered within about a second of the connection coming back; wait well past that.
        await unattended.page.waitForTimeout(2_500);
        expect(driver.standInState().box).toBe('typed on the device in hand');
        expect(driver.standInState().keys).toEqual([]);
        await expect(unattended.box).toHaveValue('');

        // That page used, by focus in its box: the draft comes to it. (On a fine pointer the box focused
        // itself when shown: away and back, as a person clicks into it.)
        await unattended.box.blur();
        await unattended.box.focus();
        await expect(unattended.box).toHaveValue('typed on the device in hand');
        await standInSays(driver, state => state.box, '');
      });
    });

    test(`a take whose answer is lost after Claude Code's box was emptied: claimed back once connected, the draft in the view's box, once (${viewport.name})`, async ({ browser }) => {
      await runInput(browser, viewport, async driver => {
        await driver.open(session());
        await driver.setState(idle());
        await toTerminal(driver);
        await driver.typeAtTerminal('lost in a dead second');
        await standInSays(driver, state => state.box, 'lost in a dead second');
        // Tower's frames to the page held from here: the take's answer never arrives.
        await driver.script({ resultDelayMs: Infinity });
        await toView(driver);
        await standInSays(driver, state => state.box, '');
        await expect(driver.box).toHaveValue('');
        // The connection dies with the answer in it, and comes back.
        await driver.dropConnection(300);
        await expect(driver.box).toHaveValue('lost in a dead second', { timeout: 15_000 });
        await expect(driver.view).toHaveAttribute('data-lines', 'ready');
        expect(driver.standInState().box).toBe('');
        expect(driver.standInState().keys.map(key => key.key)).toEqual(['ctrl-u']);
        // Once: nothing else came back, and sent from the view it is sent once.
        await expect(driver.box).toHaveValue('lost in a dead second');
        await sendIt(driver);
        await standInSays(driver, state => state.taken.map(taken => taken.text), ['lost in a dead second']);
        expect(await newestInHistory(driver)).toBe('lost in a dead second');
      });
    });
  }
});
