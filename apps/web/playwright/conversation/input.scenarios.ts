/**
 * Spec 2141, plan phase 5: the box at the bottom of the conversation view, on a phone and a desktop, as
 * scenarios over an `InputDriver`. Run against the stub Tower's pane fixture by
 * `conversation-input.spec.ts`, and against a real scratch Tower in phase 9.
 *
 * SC2.1's page half (Enter, Shift+Enter, an IME composition), SC2.5's page half (a Tower without
 * support), SC2.16 at 0 and 300 ms, SC2.17's page half (no `resize` or `take` while typing and sending),
 * SC2.18 (the keyboard up, and Issue #2253's landscape case), SC2.21 (a connection given up), SC2.23 (a drop while a line awaits its
 * result), SC2.24's matching as drawn, SC2.28 (D1) idle and working, SC2.29 (D3, D2), R8.1's focus rule,
 * every refused result's notice, and axe.
 *
 * Plan phase 6: Stop's life cycle (C3: one at a time, stopping until the state changes or 4 s), its
 * refusals (detail 5), the hand-back with Clear it (R7.3, SC2.8's automated half), a line refused while
 * Claude Code's box holds text, "not taken yet" with Press Enter in the terminal and not when a turn
 * started (R8.11, SC2.24), and SC2.28 while stopping.
 *
 * Plan phase 8, against real browser storage (SC2.2, SC2.14, SC2.1's history rows): Up and Down from the
 * first and last line, a draft across a reload, two windows on one tab, the never-kept rules, storage
 * full and refused, each clear action leaving every other key alone, `/model` held and `/model haiku`
 * sent, and the `/` and `@` hint.
 */

import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { assistant, prompt, queue, resetFixtures, system, text, toolResult, toolUse, user } from '../../__tests__/conversation/fixtures.js';
import { INPUT_STORAGE_PREFIX, inputKey, type InputRecord } from '../../src/conversation/input/history.js';
import { pagePlace } from '../../src/conversation/storage.js';
import { firstVisit, runWords } from './checks.js';
import { DESKTOP, PHONE, type InputDriver, type InputScenario } from './driver.js';

const BOTH = [DESKTOP, PHONE] as const;
export const IDLE = { activity: 'idle', since: Date.now(), turnStart: null, needsInput: null } as const;

export function working() {
  return { activity: 'working', since: Date.now(), turnStart: Date.now(), needsInput: null } as const;
}

export function session(): ConversationEntry[] {
  resetFixtures();
  return [prompt('Look at the failing test'), assistant('m1', [text('It fails because the fixture is stale.')])];
}

/** Send what is in the box as the person would: a tap on Send on a phone, Enter on a desktop. */
export async function sendIt(driver: InputDriver): Promise<void> {
  if (driver.viewport.touch) await driver.sendButton.tap();
  else await driver.box.press('Enter');
}

/** The one row of the list drawing this text: the page's sent line, or the recorded prompt after it. */
export function rowOf(driver: Pick<InputDriver, 'view'>, line: string): Locator {
  return driver.view.locator('.cv-list > article', { hasText: line });
}

interface Shape {
  x: number;
  y: number;
  width: number;
  height: number;
  background: string;
}

async function shapeOf(target: Locator): Promise<Shape> {
  return await target.evaluate(element => {
    const box = element.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height, background: getComputedStyle(element).backgroundColor };
  });
}

/** The box's row, measured: the attach button, the box, Send and Stop. */
export async function rowShapes(driver: InputDriver): Promise<Shape[]> {
  return [await shapeOf(driver.attachButton), await shapeOf(driver.box), await shapeOf(driver.sendButton), await shapeOf(driver.stopButton)];
}

/** The frames that would change the terminal's size or who holds it (Spec 2202). */
function sizeFrames(controls: readonly string[]): string[] {
  return controls.filter(type => type === 'resize' || type === 'take');
}

/** Until nothing more is sent for a while: what the connection carried, settled. */
export async function settledLines(driver: InputDriver): Promise<string[]> {
  let before = await driver.sentLines();
  for (;;) {
    await driver.page.waitForTimeout(400);
    const now = await driver.sentLines();
    if (now.length === before.length) return now;
    before = now;
  }
}

export async function expectNoSeriousAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).include('.cv-view').analyze();
  const serious = results.violations
    .filter(violation => violation.impact === 'serious' || violation.impact === 'critical')
    .map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`);
  expect(serious).toEqual([]);
}

const headline: InputScenario = {
  name: 'SC2.1, SC2.17, SC2.24: a line typed and sent, with the agent idle and then working, reaches the terminal once, drawn as the person\'s prompt from Sent to the record, and the terminal\'s size is never touched',
  viewports: BOTH,
  async run(driver) {
    const entries = session();
    await driver.open(entries);
    await driver.setState(IDLE);
    const before = await driver.traffic();

    // Enter on an empty box sends nothing; Shift+Enter is a new line.
    await driver.box.press('Enter');
    await driver.box.fill('fix the build');
    await driver.box.press('Shift+Enter');
    await expect(driver.box).toHaveValue('fix the build\n');
    await driver.box.fill('fix the build');
    await sendIt(driver);
    await expect(driver.box).toHaveValue('');
    await expect(rowOf(driver, 'fix the build').locator('.cv-sent-word')).toHaveText('Sent');
    await expect(rowOf(driver, 'fix the build')).toHaveAttribute('data-kind', 'prompt');
    expect(await driver.sentLines()).toEqual(['fix the build']);

    // The record shows it: one prompt, still saying Sent.
    await driver.append([prompt('fix the build')]);
    await expect(rowOf(driver, 'fix the build')).toHaveCount(1);
    await expect(rowOf(driver, 'fix the build')).not.toHaveAttribute('data-item-id', /^sent:/);
    await expect(rowOf(driver, 'fix the build').locator('.cv-sent-word')).toHaveText('Sent');

    // Working: the line waits in Claude Code's queue, drawn once, as the person's line, "Queued".
    await driver.setState(working());
    await driver.box.fill('and the README');
    await sendIt(driver);
    await expect(rowOf(driver, 'and the README').locator('.cv-sent-word')).toHaveText('Sent');
    await driver.append([queue('enqueue', 'and the README')]);
    await expect(rowOf(driver, 'and the README').locator('.cv-sent-word')).toHaveText('Queued');
    await expect(rowOf(driver, 'and the README')).toHaveCount(1);
    await driver.append([queue('dequeue'), prompt('and the README')]);
    await expect(rowOf(driver, 'and the README')).not.toHaveAttribute('data-item-id', /^sent:/);
    await expect(rowOf(driver, 'and the README')).toHaveCount(1);
    await expect(rowOf(driver, 'and the README').locator('.cv-note')).toHaveCount(0);

    expect(await settledLines(driver)).toEqual(['fix the build', 'and the README']);
    const after = await driver.traffic();
    expect(sizeFrames(after.controls)).toEqual(sizeFrames(before.controls));
    expect({ connections: after.connections, resizes: after.resizes, frames: after.frames })
      .toEqual({ connections: before.connections, resizes: before.resizes, frames: before.frames });
  },
};

const typingWithDefaults: InputScenario = {
  name: 'Issue #2258: on a first visit, with the agent\'s work hidden, the box works as before: the person\'s lines and the command they type stay drawn',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await firstVisit(driver.page, () => driver.reload());
    await driver.setState(IDLE);
    const hidden = driver.view.locator('.cv-list > article[data-kind="hidden"]');

    await sendLine(driver, 'fix the build');
    await expect(rowOf(driver, 'fix the build').locator('.cv-sent-word')).toHaveText('Sent');
    // The record shows the line, then the agent's work (hidden) and its words.
    await driver.append([
      prompt('fix the build'),
      assistant('w1', [toolUse('w1', 'Bash', { command: 'npm run build' })]),
      user([toolResult('w1', 'built')]),
      assistant('w2', [text('The build passes now.')]),
    ]);
    await expect(rowOf(driver, 'fix the build')).toHaveCount(1);
    await expect(rowOf(driver, 'fix the build')).toHaveAttribute('data-kind', 'prompt');
    await expect(rowOf(driver, 'fix the build')).not.toHaveAttribute('data-item-id', /^sent:/);
    await expect.poll(() => runWords(hidden)).toEqual(['1 step hidden']);
    await expect(rowOf(driver, 'The build passes now.')).toBeVisible();

    // A command the person types is their own line: drawn when the record shows it, never hidden.
    await sendLine(driver, '/context');
    await expect(rowOf(driver, '/context').locator('.cv-sent-word')).toHaveText('Sent');
    await driver.append([
      user([text('<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>')], { origin: { kind: 'human' } }),
      system('local_command', { content: '<local-command-stdout>Context usage: 1%</local-command-stdout>' }),
    ]);
    await expect(driver.view.locator('.cv-list > article[data-kind="slash"]')).toHaveCount(1);
    await expect(driver.view.locator('.cv-list > article[data-item-id^="sent:"]')).toHaveCount(0);
    await expect.poll(() => runWords(hidden)).toEqual(['1 step hidden']);

    expect(await settledLines(driver)).toEqual(['fix the build', '/context']);
    await expect(driver.box).toBeEditable();
  },
};

const sentWithin: InputScenario = {
  name: 'SC2.16: "Sent" is shown within 1 s of the written result\'s arrival, at 0 and 300 ms of added delay; a line behind it is "Waiting to send"',
  async run(driver) {
    await driver.open(session());
    for (const delay of [0, 300]) {
      await driver.script({ resultDelayMs: delay });
      const first = `first at ${delay} ms`;
      const second = `second at ${delay} ms`;
      await driver.box.fill(first);
      await sendIt(driver);
      await driver.box.fill(second);
      await sendIt(driver);
      if (delay > 0) {
        await expect(rowOf(driver, first).locator('.cv-sent-word')).toHaveText('Sending…');
        await expect(rowOf(driver, second).locator('.cv-sent-word')).toHaveText('Waiting to send');
      }
      const lines = (await driver.traffic()).controls.filter(type => type === 'line').length;
      await expect.poll(async () => Object.keys(await driver.resultAges()).length).toBeGreaterThanOrEqual(lines);
      const ages = await driver.resultAges();
      const newest = Math.min(...Object.values(ages));
      await expect(rowOf(driver, second).locator('.cv-sent-word')).toHaveText('Sent', { timeout: Math.max(1, 1000 - newest) });
    }
  },
};

const REFUSED: Array<{ status: string; says: RegExp; openTerminal: boolean; clearIt?: boolean }> = [
  { status: 'busy', says: /terminal was busy/, openTerminal: false },
  { status: 'composer-busy', says: /input box holds text/, openTerminal: true, clearIt: true },
  { status: 'not-ready', says: /showing something in the terminal/, openTerminal: true },
  { status: 'not-writable', says: /not taking input/, openTerminal: false },
  { status: 'dropped', says: /Not sent whole/, openTerminal: true },
  { status: 'interrupted', says: /something else was written/, openTerminal: true },
  { status: 'rejected', says: /Tower did not take/, openTerminal: false },
];

const refusals: InputScenario = {
  name: 'R8.8: every refused result says why, puts the text back in an empty box or in the history, and offers Open terminal where the cause is on the terminal\'s screen; nothing is sent again',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    const notice = driver.view.locator('.cv-input-notice');
    let sent = 0;
    for (const refused of REFUSED) {
      await driver.script({ lineResults: [...Array(sent).fill('written'), refused.status] });
      const line = `try ${refused.status}`;
      await driver.box.fill(line);
      await sendIt(driver);
      sent += 1;
      await expect(notice).toContainText(refused.says);
      await expect(notice).toContainText('Your text is back in the box.');
      await expect(driver.box).toHaveValue(line);
      await expect(notice.getByRole('button', { name: 'Open terminal' })).toHaveCount(refused.openTerminal ? 1 : 0);
      await expect(notice.getByRole('button', { name: 'Clear it' })).toHaveCount(refused.clearIt === true ? 1 : 0);
      await expect(rowOf(driver, line)).toHaveCount(0);
      await driver.box.fill('');
    }

    // Refused while the person has typed something new: into the history, and ↑ brings it back.
    await driver.script({ lineResults: [...Array(sent).fill('written'), 'busy'], resultDelayMs: 300 });
    await driver.box.fill('the refused one');
    await sendIt(driver);
    await driver.box.fill('a new draft');
    await expect(notice).toContainText('Press ↑ to get it back.');
    await expect(driver.box).toHaveValue('a new draft');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('the refused one');
    await driver.box.press('Escape');
    await expect(driver.box).toHaveValue('a new draft');
    sent += 1;
    expect(await settledLines(driver)).toHaveLength(sent);
  },
};

const unsupported: InputScenario = {
  name: 'SC2.5 (page half): against a Tower without support, decided by the ping answering first, the box sends nothing and says so',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session(), { takesLines: false });
    await expect(driver.view).toHaveAttribute('data-lines', 'unsupported');
    await driver.box.fill('hello');
    await sendIt(driver);
    await expect(driver.view.locator('.cv-input-notice')).toContainText('does not support typing');
    await expect(driver.box).toHaveValue('hello');
    expect(await settledLines(driver)).toEqual([]);
  },
};

const composition: InputScenario = {
  name: 'SC2.1: Enter that is part of an IME composition is the keyboard\'s, not a send; Enter after the commit sends',
  viewports: BOTH,
  browsers: ['chromium'],
  async run(driver) {
    const { page } = driver;
    await driver.open(session());
    await driver.box.focus();
    const cdp = await page.context().newCDPSession(page);
    const composing = { windowsVirtualKeyCode: 229, key: 'Unidentified' };
    for (let length = 1; length <= 'nihongo'.length; length += 1) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...composing });
      await cdp.send('Input.imeSetComposition', { text: 'nihongo'.slice(0, length), selectionStart: length, selectionEnd: length });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...composing });
    }
    // The keyboard's Enter while composing: keyCode 229.
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 229, key: 'Enter', code: 'Enter' });
    await cdp.send('Input.insertText', { text: '日本語' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 229, key: 'Enter', code: 'Enter' });
    await expect(driver.box).toHaveValue('日本語');
    expect(await settledLines(driver)).toEqual([]);
    await driver.box.press('Enter');
    await expect.poll(() => driver.sentLines()).toEqual(['日本語']);
  },
};

const keyboardUp: InputScenario = {
  name: 'SC2.18: at 390×844 with touch and the keyboard covering the bottom, the box, Send, Stop and the newest item are in view, nothing scrolls sideways, every button is at least 44 px high',
  viewports: [PHONE],
  async run(driver) {
    resetFixtures();
    const entries: ConversationEntry[] = [];
    for (let turn = 1; turn <= 15; turn += 1) {
      entries.push(prompt(`Question ${turn}`), assistant(`m${turn}`, [text(`Answer ${turn}, long enough to take a few lines on a phone's narrow screen.`)]));
    }
    await driver.open(entries);
    const covered = 300;
    await driver.coverBottom(covered);
    // Issue #2253: the page, not the view, follows the keyboard.
    await expect.poll(() => keyboardInset(driver.page)).toBe(`${covered}px`);
    const visibleBottom = PHONE.height - covered;
    for (const target of [driver.box, driver.sendButton, driver.stopButton]) {
      const box = await target.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y + box!.height).toBeLessThanOrEqual(visibleBottom + 0.5);
    }
    const newest = driver.view.locator('.cv-list > article').last();
    await expect(newest).toContainText('Answer 15');
    await expect.poll(async () => {
      const box = await newest.boundingBox();
      return box === null ? Infinity : box.y + box.height;
    }).toBeLessThanOrEqual(visibleBottom + 0.5);
    await expect(newest).toBeInViewport();

    const sideways = await driver.page.evaluate(() => ({
      page: document.documentElement.scrollWidth - window.innerWidth,
      view: (() => {
        const view = document.querySelector<HTMLElement>('.cv-view');
        return view === null ? 0 : view.scrollWidth - view.clientWidth;
      })(),
    }));
    expect(sideways.page).toBeLessThanOrEqual(0);
    expect(sideways.view).toBeLessThanOrEqual(0);
    for (const button of await driver.view.locator('button:visible').all()) {
      const box = await button.boundingBox();
      expect(box?.height ?? 0, await button.textContent() ?? '').toBeGreaterThanOrEqual(44);
    }

    // The keyboard goes: the page is its whole height again.
    await driver.coverBottom(0);
    await expect.poll(() => keyboardInset(driver.page)).toBe('0px');
  },
};

/** The page's `--keyboard-inset` (Issue #2253, `lib/visibleArea.ts`). */
async function keyboardInset(page: Page): Promise<string> {
  return await page.evaluate(() => document.documentElement.style.getPropertyValue('--keyboard-inset'));
}

const keyboardUpLandscape: InputScenario = {
  name: 'Issue #2253: turned to landscape with the keyboard up, a box grown to six lines keeps itself and Send above the keyboard',
  viewports: [PHONE],
  async run(driver) {
    await driver.open(session());
    const SIX = 'One\nTwo\nThree\nFour\nFive\nSix';
    const inSight = async (covered: number, when: string) => {
      for (const target of [driver.box, driver.sendButton]) {
        await expect.poll(async () => {
          const box = await target.boundingBox();
          return box === null ? Infinity : box.y + box.height;
        }, { message: `keyboard ${covered} px, ${when}` }).toBeLessThanOrEqual(PHONE.width - covered + 0.5);
      }
    };
    // Typed upright with the keyboard up, then the phone turned: the box shrinks under the six lines,
    // and shows the last, the line being typed. The dashboard swaps a phone's layout for the desktop one
    // at this width, so there the box is a new one, unfocused (on a phone the keyboard closes with it);
    // where the box lives through the turn (this fixture, a tablet's dashboard, the landing page's pane),
    // it is still focused and must show its last line.
    await driver.coverBottom(300);
    await driver.box.fill(SIX);
    await driver.page.setViewportSize({ width: PHONE.height, height: PHONE.width });
    await driver.coverBottom(200);
    await inSight(200, 'turned after typing');
    if (await driver.box.evaluate(el => el === document.activeElement)) {
      await expect.poll(() => driver.box.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    } else {
      expect(await driver.page.locator('.app').count(), 'the box lost its focus only to the dashboard swapping its layout').toBe(1);
    }
    // 200 px: a phone's keyboard sideways. 250: one with a taller bar, which leaves the view less room
    // than its header, state line and box take; the box and Send stay at its foot all the same. The box
    // grows with the keyboard already up, as it does when the person types.
    for (const covered of [200, 250]) {
      await driver.box.fill('');
      await driver.coverBottom(covered);
      await driver.box.fill(SIX);
      await inSight(covered, 'as typed');
      // With the view scrolled to its top, as by a person reading its header.
      await driver.view.evaluate(view => { view.scrollTop = 0; });
      await inSight(covered, 'view scrolled to its top');
      // The box scrolls within itself instead: its last line is the one in view.
      expect(await driver.box.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    }
    // Nothing scrolls sideways.
    expect(await driver.view.evaluate(view => view.scrollWidth - view.clientWidth)).toBeLessThanOrEqual(0);
    await driver.coverBottom(0);
  },
};

const givenUp: InputScenario = {
  name: 'SC2.21: with the terminal\'s connection given up, Send reconnects, sends nothing and keeps the text, and a second press sends it; the same after the page is hidden and shown',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.giveUpConnection();
    await expect(driver.view).toHaveAttribute('data-lines', 'not-connected', { timeout: 10_000 });
    const connections = (await driver.traffic()).connections;

    await driver.box.fill('are you there');
    await sendIt(driver);
    await expect(driver.view.locator('.cv-input-notice')).toContainText('Not connected, so nothing was sent');
    await expect(driver.box).toHaveValue('are you there');
    await expect(driver.view).toHaveAttribute('data-lines', 'ready');
    expect((await driver.traffic()).connections).toBe(connections + 1);
    expect(await settledLines(driver)).toEqual([]);
    await sendIt(driver);
    await expect.poll(() => driver.sentLines()).toEqual(['are you there']);

    // Given up again; the page hidden and shown reconnects, and one press sends.
    await driver.giveUpConnection();
    await expect(driver.view).toHaveAttribute('data-lines', 'not-connected', { timeout: 10_000 });
    await driver.hideAndShow();
    await expect(driver.view).toHaveAttribute('data-lines', 'ready');
    expect(await settledLines(driver)).toEqual(['are you there']);
    await driver.box.fill('still there');
    await sendIt(driver);
    await expect.poll(() => driver.sentLines()).toEqual(['are you there', 'still there']);
  },
};

const droppedMidLine: InputScenario = {
  name: 'SC2.23: the connection dropped between a line and its result: the text is kept, the notice says it may not have been sent, nothing is sent again, and the notice goes when the record shows the line',
  viewports: BOTH,
  async run(driver) {
    const entries = session();
    await driver.open(entries);
    await driver.script({ lineResults: [null] });
    await driver.box.fill('did this arrive');
    await sendIt(driver);
    await expect(rowOf(driver, 'did this arrive').locator('.cv-sent-word')).toHaveText('Sending…');
    await driver.dropConnection(300);
    const notice = driver.view.locator('.cv-input-notice');
    await expect(notice).toContainText('The connection dropped: this may not have been sent.');
    await expect(driver.box).toHaveValue('did this arrive');
    await expect(rowOf(driver, 'did this arrive')).toHaveCount(0);
    await expect(driver.view).toHaveAttribute('data-lines', 'ready', { timeout: 10_000 });
    expect(await settledLines(driver)).toEqual(['did this arrive']);

    await driver.append([prompt('did this arrive')]);
    await expect(notice).toHaveCount(0);
  },
};

const focusRule: InputScenario = {
  name: 'R8.1: a tab opened in Conversation mode puts focus in the box where the pointer is fine (a desktop), and not on a touch screen',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    const fine = await driver.page.evaluate(() => window.matchMedia('(pointer: fine)').matches);
    if (driver.viewport.touch && driver.page.context().browser()?.browserType().name() !== 'firefox') expect(fine).toBe(false);
    if (fine) await expect(driver.box).toBeFocused();
    else await expect(driver.box).not.toBeFocused();
    // Opened again from the tab list, after another tab of the same pane: the same. (The Claude Code
    // tab shares the view's pane in both drivers; a real dashboard puts the codex builder in the other.)
    await driver.showTab('claude');
    await driver.showTab('view');
    if (fine) await expect(driver.box).toBeFocused();
    else await expect(driver.box).not.toBeFocused();
  },
};

const fixedRow: InputScenario = {
  name: 'SC2.28 (D1): the box, Send and Stop keep their places and sizes with the agent idle and working; Stop is always drawn',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await expect(driver.view.locator('.cv-state-line')).toHaveAttribute('data-state', 'idle');
    await expect(driver.stopButton).toBeVisible();
    await expect(driver.stopButton).toBeDisabled();
    const idle = await rowShapes(driver);
    await driver.setState(working());
    await expect(driver.view.locator('.cv-state-line')).toHaveAttribute('data-state', 'working');
    await expect(driver.stopButton).toBeVisible();
    expect(await rowShapes(driver)).toEqual(idle);
    // With text in the box (Send enabled) the row is the same too.
    await driver.box.fill('one line');
    expect(await rowShapes(driver)).toEqual(idle);
  },
};

const sentShape: InputScenario = {
  name: 'SC2.29 (D3): a sent line keeps its place, size and background from Sending to its recorded prompt; (D2) the header and the other tabs carry nothing new',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    const tabButtons = async (which: 'claude' | 'codex') => await driver.otherTab(which).locator('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label') ?? button.textContent ?? ''));
    const otherBefore = { claude: await tabButtons('claude'), codex: await tabButtons('codex') };

    await driver.script({ resultDelayMs: 500 });
    await driver.box.fill('keep your shape');
    await sendIt(driver);
    const row = rowOf(driver, 'keep your shape');
    await expect(row.locator('.cv-sent-word')).toHaveText('Sending…');
    const sending = await shapeOf(row);
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
    expect(await shapeOf(row)).toEqual(sending);
    await driver.append([prompt('keep your shape')]);
    await expect(row).not.toHaveAttribute('data-item-id', /^sent:/);
    expect(await shapeOf(row)).toEqual(sending);
    // The prompts' own background, not the agent's.
    const agentBackground = await shapeOf(driver.view.locator('.cv-list > article[data-kind="text"]').first());
    expect(sending.background).not.toEqual(agentBackground.background);

    // D2: the header has only what it had; the box is in this tab alone; the other tabs are unchanged.
    expect(await driver.view.locator('.cv-header button').evaluateAll(buttons => buttons.map(button => button.textContent))).toEqual(['View options']);
    await expect(driver.page.locator('.cv-input')).toHaveCount(1);
    for (const which of ['claude', 'codex'] as const) {
      await expect(driver.otherTab(which).locator('.cv-input')).toHaveCount(0);
      expect(await tabButtons(which), which).toEqual(otherBefore[which]);
    }
  },
};

const accessible: InputScenario = {
  name: 'The box: no serious or critical axe violations, idle and with a notice shown',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.box.fill('a line');
    await sendIt(driver);
    await expect(rowOf(driver, 'a line').locator('.cv-sent-word')).toHaveText('Sent');
    await expectNoSeriousAxeViolations(driver.page);
    await driver.script({ lineResults: ['written', 'composer-busy'] });
    await driver.box.fill('another');
    await sendIt(driver);
    await expect(driver.view.locator('.cv-input-notice')).toBeVisible();
    await expectNoSeriousAxeViolations(driver.page);
  },
};

/** A press as the person makes it: a tap on a phone, a click on a desktop. */
export async function pressIt(driver: InputDriver, target: Locator): Promise<void> {
  if (driver.viewport.touch) await target.tap();
  else await target.click();
}

const stopLifeCycle: InputScenario = {
  name: 'C3, SC2.28: Stop while the agent works sends one Esc key; stopping, it is busy and takes no press, nor does Esc, until the agent is idle; the row never moves',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(working());
    await expect(driver.stopButton).toBeEnabled();
    await expect(driver.stopButton).toHaveAttribute('title', 'Stop');
    await expect(driver.sendButton).toHaveAttribute('title', 'Send');
    const before = await rowShapes(driver);

    await pressIt(driver, driver.stopButton);
    await expect(driver.stopButton).toHaveAttribute('aria-busy', 'true');
    await expect(driver.stopButton).toBeDisabled();
    expect(await rowShapes(driver)).toEqual(before);
    // Two presses, one frame: Esc in the empty box does nothing while stopping.
    await driver.box.press('Escape');
    await driver.page.waitForTimeout(300);
    expect(await driver.sentKeys()).toEqual(['escape']);
    await expect(driver.view.locator('.cv-input-notice')).toHaveCount(0);

    // The agent's state changes: no longer stopping, and Stop is disabled while it is idle.
    await driver.setState(IDLE);
    await expect(driver.stopButton).toHaveAttribute('aria-busy', 'false');
    await expect(driver.stopButton).toBeDisabled();
    expect(await rowShapes(driver)).toEqual(before);
    await driver.box.press('Escape');

    // Working again: Esc in the empty box stops, as Stop does.
    await driver.setState(working());
    await expect(driver.stopButton).toBeEnabled();
    await driver.box.press('Escape');
    await expect.poll(() => driver.sentKeys()).toEqual(['escape', 'escape']);
    await expect(driver.stopButton).toHaveAttribute('aria-busy', 'true');
    expect(await settledLines(driver)).toEqual([]);
  },
};

const stopTimesOut: InputScenario = {
  name: 'C3: the served state still says working 4 s after a Stop (#2128): Stop takes a press again',
  viewports: [DESKTOP],
  async run(driver) {
    await driver.open(session());
    await driver.setState(working());
    await pressIt(driver, driver.stopButton);
    await expect(driver.stopButton).toHaveAttribute('aria-busy', 'true');
    await driver.page.waitForTimeout(3_000);
    await expect(driver.stopButton).toHaveAttribute('aria-busy', 'true');
    await expect(driver.stopButton).toHaveAttribute('aria-busy', 'false', { timeout: 3_000 });
    await expect(driver.stopButton).toBeEnabled();
    await pressIt(driver, driver.stopButton);
    await expect.poll(() => driver.sentKeys()).toEqual(['escape', 'escape']);
  },
};

const stopRefused: InputScenario = {
  name: 'Detail 5: a Stop refused says why, offers Open terminal where the cause is on the terminal\'s screen, and takes a press again at once',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session(), {
      keyResults: [
        { status: 'not-ready', refusal: 'not-working' },
        { status: 'not-ready', refusal: 'no-box' },
        'busy',
        { status: 'not-ready', refusal: 'box-holds-text' },
      ],
    });
    await driver.setState(working());
    const notice = driver.view.locator('.cv-input-notice');
    const expected = [
      { says: 'Not stopped: Claude Code is not working.', openTerminal: 0, clearIt: 0 },
      { says: 'Not stopped: Claude Code is showing something in the terminal.', openTerminal: 1, clearIt: 0 },
      { says: 'Not stopped: try again.', openTerminal: 0, clearIt: 0 },
      { says: "Not stopped: Claude Code's input box holds text", openTerminal: 1, clearIt: 1 },
    ];
    for (const { says, openTerminal, clearIt } of expected) {
      await pressIt(driver, driver.stopButton);
      await expect(notice).toContainText(says);
      await expect(notice.getByRole('button', { name: 'Open terminal' })).toHaveCount(openTerminal);
      await expect(notice.getByRole('button', { name: 'Clear it' })).toHaveCount(clearIt);
      await expect(driver.stopButton).toHaveAttribute('aria-busy', 'false');
      await expect(driver.stopButton).toBeEnabled();
    }
    expect(await driver.sentKeys()).toEqual(['escape', 'escape', 'escape', 'escape']);
  },
};

const handBack: InputScenario = {
  name: 'R7.3, SC2.8 (automated half): a line stopped before any output comes back to the box; while Claude Code\'s box holds it lines are refused, with Clear it, which only the person presses',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await driver.box.fill('a line to stop');
    await sendIt(driver);
    await expect(rowOf(driver, 'a line to stop').locator('.cv-sent-word')).toHaveText('Sent');

    // The turn starts; Stop; Claude Code hands the line back to its own box.
    await driver.script({ keyResults: [{ status: 'written', handBack: { handedBack: true, afterMs: 300 } }, 'written'], lineResults: ['written', 'composer-busy', 'written'] });
    await driver.setState(working());
    await pressIt(driver, driver.stopButton);
    const notice = driver.view.locator('.cv-input-notice');
    await expect(notice).toContainText("Claude Code's input box holds your stopped line.");
    await expect(driver.box).toHaveValue('a line to stop');
    await expect(rowOf(driver, 'a line to stop')).toHaveCount(0);
    await expect(notice.getByRole('button', { name: 'Open terminal' })).toHaveCount(1);
    await driver.setState(IDLE);

    // Sent again before clearing: refused, the text kept, Clear it offered. Tower cleared nothing.
    await sendIt(driver);
    await expect(notice).toContainText("Not sent: Claude Code's input box holds text.");
    await expect(driver.box).toHaveValue('a line to stop');
    expect(await driver.sentKeys()).toEqual(['escape']);

    // The person clears it; the line then goes.
    await pressIt(driver, notice.getByRole('button', { name: 'Clear it' }));
    await expect.poll(() => driver.sentKeys()).toEqual(['escape', 'clear-composer']);
    await expect(notice).toHaveCount(0);
    await sendIt(driver);
    await expect(rowOf(driver, 'a line to stop').locator('.cv-sent-word')).toHaveText('Sent');
    expect(await settledLines(driver)).toEqual(['a line to stop', 'a line to stop', 'a line to stop']);
  },
};

const notTakenYet: InputScenario = {
  name: 'R8.11, SC2.24: a line Claude Code has not taken 3 s after it was written says so and offers Press Enter in the terminal, never pressed by itself; not when a turn started',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session(), { keyResults: ['written', { status: 'not-ready', refusal: 'not-the-line' }] });
    await driver.setState(IDLE);
    await driver.box.fill('press it for me');
    await sendIt(driver);
    const row = rowOf(driver, 'press it for me');
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
    await expect(row.locator('.cv-sent-word')).toHaveText('Claude Code has not taken this line yet', { timeout: 5_000 });
    const pressEnter = row.getByRole('button', { name: 'Press Enter in the terminal' });
    await expect(pressEnter).toBeVisible();
    expect(await driver.sentKeys()).toEqual([]);

    // Pressed, and the record shows it: taken.
    await pressIt(driver, pressEnter);
    await expect.poll(() => driver.sentKeys()).toEqual(['enter']);
    await driver.append([prompt('press it for me')]);
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
    await expect(row.getByRole('button', { name: 'Press Enter in the terminal' })).toHaveCount(0);

    // Issue #2274: Press Enter refused, the box not holding the line: the view cannot say it was not
    // taken (it may be in a record the view does not show). It says so, and offers the terminal.
    await driver.box.fill('taken where the view cannot see');
    await sendIt(driver);
    const unseen = rowOf(driver, 'taken where the view cannot see');
    await expect(unseen.locator('.cv-sent-word')).toHaveText('Claude Code has not taken this line yet', { timeout: 5_000 });
    await pressIt(driver, unseen.getByRole('button', { name: 'Press Enter in the terminal' }));
    const notice = driver.view.locator('.cv-input-notice');
    await expect(notice).toContainText("Not pressed: Claude Code's input box does not hold this line.");
    await expect(unseen.locator('.cv-sent-word')).toHaveText('The view cannot tell whether Claude Code took this line');
    await expect(unseen.getByRole('button', { name: 'Press Enter in the terminal' })).toHaveCount(0);
    await expect(unseen.getByRole('button', { name: 'Open terminal' })).toHaveCount(1);
    await driver.append([prompt('taken where the view cannot see')]);
    await expect(unseen.locator('.cv-sent-word')).toHaveText('Sent');

    // A turn starts after the line is written, the record not yet showing it: never "not taken".
    await driver.box.fill('a turn takes this');
    await sendIt(driver);
    const taken = rowOf(driver, 'a turn takes this');
    await expect(taken.locator('.cv-sent-word')).toHaveText('Sent');
    await driver.setState(working());
    await driver.page.waitForTimeout(3_500);
    await expect(taken.locator('.cv-sent-word')).toHaveText('Sent');
    await expect(taken.getByRole('button', { name: 'Press Enter in the terminal' })).toHaveCount(0);
  },
};

const stateNotKnown: InputScenario = {
  name: 'Issue #2274: an agent that reports no state: a line the record does not show is one the view cannot place, never "not taken", and Press Enter is not offered; its record taking it ends that',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState({ activity: null, since: null, turnStart: null, needsInput: null });
    await expect(driver.view.locator('.cv-state-line')).toContainText('State not known yet');
    const long = 'a long line that wraps across the rows of the box and of the terminal, '.repeat(4).trim();
    await driver.box.fill(long);
    await sendIt(driver);
    const row = rowOf(driver, long.slice(0, 40));
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
    await expect(row.locator('.cv-sent-word')).toHaveText('The view cannot tell whether Claude Code took this line', { timeout: 5_000 });
    await expect(row.getByRole('button', { name: 'Press Enter in the terminal' })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Open terminal' })).toHaveCount(1);
    await driver.append([prompt(long)]);
    await expect(row.locator('.cv-sent-word')).toHaveText('Sent');
    await expect(row.getByRole('button', { name: 'Open terminal' })).toHaveCount(0);
    expect(await driver.sentKeys()).toEqual([]);
  },
};

// Plan phase 8: history, drafts and the menu guard.

/** This device's typing records (R8.3), by key. */
async function typingRecords(driver: InputDriver): Promise<{ [key: string]: InputRecord }> {
  const items = await driver.deviceStorage();
  return Object.fromEntries(Object.entries(items).filter(([key]) => key.startsWith(INPUT_STORAGE_PREFIX)).map(([key, value]) => [key, JSON.parse(value) as InputRecord]));
}

/** The key another tab of this page's Tower and workspace keeps its typing under. */
function otherTabKey(driver: InputDriver, tabId: string): string {
  const { towerPath, workspace } = pagePlace(new URL(driver.page.url()).pathname);
  return inputKey(towerPath, workspace, tabId);
}

/** Type and send a line, and wait until the page has drawn it as sent. */
async function sendLine(driver: InputDriver, line: string): Promise<void> {
  await driver.box.fill(line);
  await sendIt(driver);
  await expect(driver.box).toHaveValue('');
}

/** The tab's own element, whose `data-mode` says whether it shows its conversation or its terminal. */
function paneOf(driver: InputDriver): Locator {
  return driver.view.locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " agent-pane ")][1]');
}

const NOT_KEEPING = 'This browser is not keeping your typing history.';
const MENU_HINT = 'Menus for / and @ open in the terminal. A command or path typed in full works here.';

const historyKeys: InputScenario = {
  name: 'SC2.1, SC2.2: Up and Down walk the lines sent, from the first and the last line of the box, ending at the draft; Esc goes back to the draft',
  async run(driver) {
    await driver.open(session());
    await sendLine(driver, 'first line');
    await sendLine(driver, 'second line');

    // A draft of two lines, the caret at its end: Up on the last line moves the caret, then walks.
    await driver.box.fill('draft one\ndraft two');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('draft one\ndraft two');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('second line');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('first line');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('first line');
    await driver.box.press('ArrowDown');
    await expect(driver.box).toHaveValue('second line');
    await driver.box.press('ArrowDown');
    await expect(driver.box).toHaveValue('draft one\ndraft two');

    // Esc while walking: straight back to the draft.
    await driver.box.fill('short draft');
    await driver.box.press('ArrowUp');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('first line');
    await driver.box.press('Escape');
    await expect(driver.box).toHaveValue('short draft');
    expect(await settledLines(driver)).toEqual(['first line', 'second line']);
  },
};

const draftAcrossReload: InputScenario = {
  name: 'SC2.2: the draft and the history survive a reload, kept per tab in the record R8.3 describes; a draft typed just before the reload is kept too',
  async run(driver) {
    await driver.open(session());
    await sendLine(driver, 'kept line');
    // Reloaded at once, before the debounce: the page going away saves it.
    await driver.box.fill('half a thought');
    await driver.reload();
    await expect(driver.box).toHaveValue('half a thought');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('kept line');
    await driver.box.press('ArrowDown');
    await expect(driver.box).toHaveValue('half a thought');

    const records = Object.values(await typingRecords(driver));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ v: 1, history: [{ text: 'kept line' }], draft: { text: 'half a thought' } });
    // Sent: the draft is gone, after a reload too.
    await sendIt(driver);
    await driver.reload();
    await expect(driver.box).toHaveValue('');
  },
};

const twoWindows: InputScenario = {
  name: 'SC2.2: two windows on one tab share its history; neither loses the other\'s lines, and a walk reads it fresh',
  async run(driver) {
    await driver.open(session());
    const second = await driver.anotherWindow();
    await sendLine(driver, 'from the first window');
    await sendLine(second, 'from the second window');
    await sendLine(driver, 'first window again');
    for (const window of [driver, second]) {
      await window.box.press('ArrowUp');
      await expect(window.box).toHaveValue('first window again');
      await window.box.press('ArrowUp');
      await expect(window.box).toHaveValue('from the second window');
      await window.box.press('ArrowUp');
      await expect(window.box).toHaveValue('from the first window');
    }
    const records = Object.values(await typingRecords(driver));
    expect(records.map(record => record.history.map(entry => entry.text))).toEqual([['from the first window', 'from the second window', 'first window again']]);
  },
};

const neverKeptLines: InputScenario = {
  name: 'SC2.2, R8.4: a line shaped like a credential, or starting with a space, is walked until the reload but never stored; nor is such a draft',
  async run(driver) {
    await driver.open(session());
    const secret = `export ANTHROPIC_API_KEY=${['s', 'k-ant-', 'x'.repeat(30)].join('')}`;
    await sendLine(driver, 'an ordinary line');
    await sendLine(driver, secret);
    await sendLine(driver, ' a line starting with a space');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue(' a line starting with a space');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue(secret);
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('an ordinary line');
    await driver.box.press('Escape');

    await driver.box.fill('password: hunter22');
    await driver.page.waitForTimeout(800);
    const stored = JSON.stringify(await driver.deviceStorage());
    expect(stored).not.toContain('k-ant-');
    expect(stored).not.toContain('hunter22');
    expect(stored).not.toContain('a line starting with a space');

    await driver.reload();
    await expect(driver.box).toHaveValue('');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('an ordinary line');
    await driver.box.press('ArrowUp');
    await expect(driver.box).toHaveValue('an ordinary line');
  },
};

const clearActions: InputScenario = {
  name: 'SC2.2, D2: View options says what is never kept and holds both clear actions; each touches only this feature\'s keys',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    const otherTab = otherTabKey(driver, 'another-tab');
    const otherRecord = JSON.stringify({ v: 1, w: Date.now(), history: [{ t: Date.now(), text: 'another tab\'s line' }], draft: null });
    await driver.putDeviceStorage({ [otherTab]: otherRecord, 'codev.conversationView.v1.hideMessages': 'false', 'somebody.else': 'keep me' });
    await sendLine(driver, 'a line to forget');
    await driver.box.fill('a draft to forget');

    const options = driver.view.getByRole('button', { name: 'View options' });
    await pressIt(driver, options);
    const typing = driver.view.getByRole('group', { name: 'Typing history' });
    await expect(typing).toContainText('not a guarantee');
    await expectNoSeriousAxeViolations(driver.page);
    await pressIt(driver, typing.getByRole('button', { name: 'Clear this tab\'s history and draft' }));
    await expect(typing.getByRole('status')).toHaveText('This tab\'s typing history and draft are cleared.');
    await expect(driver.box).toHaveValue('');
    let items = await driver.deviceStorage();
    expect(Object.keys(items).filter(key => key.startsWith(INPUT_STORAGE_PREFIX))).toEqual([otherTab]);
    expect(items[otherTab]).toBe(otherRecord);
    expect(items['somebody.else']).toBe('keep me');
    expect(items['codev.conversationView.v1.hideMessages']).toBe('false');

    await driver.reload();
    await expect(driver.box).toHaveValue('');
    if (!driver.viewport.touch) {
      await driver.box.press('ArrowUp');
      await expect(driver.box).toHaveValue('');
    }

    await sendLine(driver, 'one more line');
    await pressIt(driver, driver.view.getByRole('button', { name: 'View options' }));
    await pressIt(driver, typing.getByRole('button', { name: 'Clear all typing history on this device' }));
    await expect(typing.getByRole('status')).toHaveText('All typing history on this device is cleared.');
    items = await driver.deviceStorage();
    expect(Object.keys(items).filter(key => key.startsWith(INPUT_STORAGE_PREFIX))).toEqual([]);
    expect(items['somebody.else']).toBe('keep me');
    expect(items['codev.conversationView.v1.hideMessages']).toBe('false');
  },
};

const storageFull: InputScenario = {
  name: 'SC2.2: storage full: the records written longest ago are dropped and the write tried once more; still full, the box works from memory and says so once',
  async run(driver) {
    await driver.open(session());
    await sendLine(driver, 'kept before');
    const otherTab = otherTabKey(driver, 'long-ago');
    await driver.putDeviceStorage({ [otherTab]: JSON.stringify({ v: 1, w: 1, history: [{ t: Date.now(), text: 'o'.repeat(6_000) }], draft: null }) });
    await driver.breakStorage('full');

    // The oldest record makes room: kept, and nothing said.
    await sendLine(driver, 'needs room');
    await driver.page.waitForTimeout(600);
    let records = await typingRecords(driver);
    expect(Object.keys(records)).not.toContain(otherTab);
    expect(Object.values(records).flatMap(record => record.history.map(entry => entry.text))).toEqual(['kept before', 'needs room']);
    await expect(driver.view.getByText(NOT_KEEPING)).toHaveCount(0);

    // No room left to make: from memory, said once.
    const big = 'y'.repeat(7_000);
    await sendLine(driver, big);
    await expect(driver.view.getByText(NOT_KEEPING)).toBeVisible();
    await driver.view.getByText(NOT_KEEPING).locator('..').getByRole('button', { name: 'Dismiss' }).click();
    await sendLine(driver, 'after');
    await driver.page.waitForTimeout(600);
    await expect(driver.view.getByText(NOT_KEEPING)).toHaveCount(0);
    records = await typingRecords(driver);
    expect(Object.values(records).flatMap(record => record.history.map(entry => entry.text))).toEqual(['kept before', 'needs room']);

    for (const expected of ['after', big, 'needs room', 'kept before']) {
      await driver.box.press('ArrowUp');
      await expect(driver.box).toHaveValue(expected);
    }
    expect(await settledLines(driver)).toEqual(['kept before', 'needs room', big, 'after']);
  },
};

const storageRefused: InputScenario = {
  name: 'SC2.2: storage refused: the box still sends, works from memory, says so once, and walks the lines kept before',
  async run(driver) {
    await driver.open(session());
    await sendLine(driver, 'kept');
    await driver.breakStorage('refused');
    await sendLine(driver, 'not kept');
    await expect(driver.view.getByText(NOT_KEEPING)).toBeVisible();
    await driver.view.getByText(NOT_KEEPING).locator('..').getByRole('button', { name: 'Dismiss' }).click();
    await sendLine(driver, 'again');
    await driver.page.waitForTimeout(600);
    await expect(driver.view.getByText(NOT_KEEPING)).toHaveCount(0);
    for (const expected of ['again', 'not kept', 'kept']) {
      await driver.box.press('ArrowUp');
      await expect(driver.box).toHaveValue(expected);
    }
    expect(await settledLines(driver)).toEqual(['kept', 'not kept', 'again']);
  },
};

const menuGuard: InputScenario = {
  name: 'SC2.14, R10.2: a bare /model is not sent and offers Open terminal, which switches the tab and types nothing; /model haiku is sent',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    await driver.setState(IDLE);
    await sendLine(driver, '/model haiku');
    const notice = driver.view.locator('.cv-input-notice');
    // `/settings` is `/config` by another name (Issue #2290).
    for (const bare of ['/settings', '/model']) {
      // Each refusal's own notice: the one before it is dismissed first.
      if (bare === '/model') await pressIt(driver, notice.getByRole('button', { name: 'Dismiss' }));
      await expect(notice).toHaveCount(0);
      await driver.box.fill(bare);
      await sendIt(driver);
      await expect(notice).toContainText('This opens a menu in the terminal.');
      await expect(driver.box).toHaveValue(bare);
      expect(await settledLines(driver)).toEqual(['/model haiku']);
    }

    const before = await driver.traffic();
    await pressIt(driver, notice.getByRole('button', { name: 'Open terminal' }));
    await expect(paneOf(driver)).toHaveAttribute('data-mode', 'terminal');
    await driver.page.waitForTimeout(400);
    const after = await driver.traffic();
    expect(after.frames).toEqual(before.frames);
    expect(await settledLines(driver)).toEqual(['/model haiku']);
  },
};

const menuHint: InputScenario = {
  name: 'SC2.14, R10.1: / or @ as the box\'s first character shows one line saying their menus open in the terminal, with Open terminal; the box\'s row does not move',
  viewports: BOTH,
  async run(driver) {
    await driver.open(session());
    const hint = driver.view.getByText(MENU_HINT);
    const row = await rowShapes(driver);
    for (const [typed, shown] of [['/', true], ['/clear', true], ['', false], ['@src/app.ts', true], ['look at @src/app.ts', false], [' /model', false]] as const) {
      await driver.box.fill(typed);
      if (shown) {
        await expect(hint).toBeVisible();
        expect(await rowShapes(driver)).toEqual(row);
      } else {
        await expect(hint).toHaveCount(0);
      }
    }
    await driver.box.fill('@');
    await expectNoSeriousAxeViolations(driver.page);
    const before = await driver.traffic();
    await pressIt(driver, hint.locator('..').getByRole('button', { name: 'Open terminal' }));
    await expect(paneOf(driver)).toHaveAttribute('data-mode', 'terminal');
    expect((await driver.traffic()).frames).toEqual(before.frames);
  },
};

export const inputScenarios: readonly InputScenario[] = [
  headline,
  typingWithDefaults,
  sentWithin,
  refusals,
  unsupported,
  composition,
  keyboardUp,
  keyboardUpLandscape,
  givenUp,
  droppedMidLine,
  focusRule,
  fixedRow,
  sentShape,
  accessible,
  stopLifeCycle,
  stopTimesOut,
  stopRefused,
  handBack,
  notTakenYet,
  stateNotKnown,
  historyKeys,
  draftAcrossReload,
  twoWindows,
  neverKeptLines,
  clearActions,
  storageFull,
  storageRefused,
  menuGuard,
  menuHint,
];
