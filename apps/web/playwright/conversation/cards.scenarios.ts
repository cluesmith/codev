/**
 * The cards, accessibility and the phone (Spec 2136, plan phase 8): SC1.15's page half (the start-up
 * card, "waiting in the terminal", queued lines), SC1.17's page half (a session the view cannot read
 * hands the tab to its terminal with a banner), SC1.18 (axe, the keyboard, what is announced) and
 * SC1.19 (the phone), with the architect's screenshot rulings B(1), B(2) and B(4) on the closed lines
 * and the reply's control. Every text here is invented.
 */

import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import {
  assistant,
  builderFrame,
  everyKindSession,
  pasted,
  prompt,
  queue,
  resetFixtures,
  text,
  toolResult,
  toolUse,
  user,
} from '../../__tests__/conversation/fixtures.js';
import { contrastRatio, control, expectNoSidewaysScroll, parseColor, rowsOf, toggleOf } from './checks.js';
import { DESKTOP, PHONE, type ConversationDriver, type Place, type Scenario } from './driver.js';
import { expectConversation, expectTerminal, settledResizes, type PaneScenario } from './view.scenarios.js';

const HERE: Place = { tower: 'one', workspace: 'w1' };

function card(page: Page, kind: 'startup' | 'ask'): Locator {
  return page.locator(`.cv-list > article[data-kind="${kind}"]`);
}

// --- SC1.15: the start-up card, waiting asks, queued lines ---

const startup: Scenario = {
  name: 'SC1.15 before any record the start-up card shows, with Open terminal, and goes when the record appears',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    resetFixtures();
    await driver.openBeforeRecord();
    const startupCard = card(page, 'startup');
    await expect(startupCard).toHaveText(/^No conversation yet\. If Claude Code is asking something as it starts \(trusting this folder, signing in\), answer it in the terminal\./);
    const before = await driver.openTerminalCount();
    await startupCard.getByRole('button', { name: 'Open terminal' }).click();
    await expect.poll(() => driver.openTerminalCount()).toBe(before + 1);

    await driver.recordStarts([prompt('The first prompt')]);
    await expect(startupCard).toHaveCount(0);
    await expect(rowsOf(page, 'prompt')).toHaveText(['The first prompt']);
  },
};

const waiting: Scenario = {
  name: 'SC1.15 a permission waiting in the terminal shows its card with tool and summary within 1 s, and goes when answered',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    resetFixtures();
    await driver.open([prompt('Build it, please.')]);
    const ask = card(page, 'ask');
    await expect(ask).toHaveCount(0);

    const asked = Date.now();
    await driver.setState({ activity: 'needs-input', since: asked, turnStart: asked - 5_000, needsInput: { kind: 'permission', tool: 'Bash', summary: 'python3 build.py --all' } });
    await expect(ask).toBeVisible({ timeout: 1_000 });
    expect(Date.now() - asked).toBeLessThan(1_000);
    await expect(ask).toHaveText(/^Claude Code is asking in the terminal: Bash python3 build\.py --all/);
    await expect(ask.locator('code')).toHaveText('python3 build.py --all');
    const before = await driver.openTerminalCount();
    await ask.getByRole('button', { name: 'Open terminal' }).click();
    await expect.poll(() => driver.openTerminalCount()).toBe(before + 1);

    // Answered in the terminal: working again, and the card goes.
    await driver.setState({ activity: 'working', since: Date.now(), turnStart: asked - 5_000, needsInput: null });
    await expect(ask).toHaveCount(0);

    // A question, and an ask with no detail.
    await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart: asked - 5_000, needsInput: { kind: 'question', tool: 'AskUserQuestion', summary: 'Which database?' } });
    await expect(ask).toHaveText(/^Claude Code is asking a question in the terminal: AskUserQuestion Which database\?/);
    await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart: asked - 5_000, needsInput: null });
    await expect(ask).toHaveText(/^Claude Code is waiting for you in the terminal/);
  },
};

const queued: Scenario = {
  name: 'SC1.15 a line queued at the terminal shows as Queued and goes on dequeue; popAll removes them with its note',
  async run(driver) {
    const { page } = driver;
    resetFixtures();
    await driver.open([prompt('Start the build.')]);
    const lines = rowsOf(page, 'queued');

    await driver.append([queue('enqueue', 'and run the tests too')]);
    await expect(lines).toHaveText([/Queued\s*and run the tests too/]);
    await driver.append([queue('dequeue')]);
    await expect(lines).toHaveCount(0);

    await driver.append([queue('enqueue', 'first extra line'), queue('enqueue', 'second extra line')]);
    await expect(lines).toHaveCount(2);
    await driver.append([queue('popAll')]);
    await expect(lines).toHaveCount(0);
    await expect(page.locator('.cv-list > article[data-kind="returned"]')).toHaveText(/2 queued lines were returned to Claude Code's input box in the terminal/);
  },
};

// --- SC1.18: accessibility ---

/**
 * Every control in the view a keyboard can reach, marked (a disabled one, such as the box's Send with
 * nothing typed or Stop with the agent idle, has no action and takes no focus); then Tab until each has
 * had the focus. In
 * WebKit on macOS, as in Safari by default, Tab moves between fields only and Option-Tab between every
 * control, so that is the key pressed there.
 */
async function expectKeyboardReachesEverything(page: Page): Promise<void> {
  const tab = page.context().browser()?.browserType().name() === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  const count = await page.locator('.cv-view').evaluate(view => {
    const visible = (element: Element): boolean => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
    };
    const controls = [...view.querySelectorAll('button:not(:disabled), a[href], [tabindex="0"]')].filter(visible);
    controls.forEach((element, index) => element.setAttribute('data-kb', String(index)));
    return controls.length;
  });
  expect(count).toBeGreaterThan(10);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const reached = new Set<string>();
  for (let press = 0; press < count * 2 + 10 && reached.size < count; press += 1) {
    await page.keyboard.press(tab);
    const at = await page.evaluate(() => document.activeElement?.getAttribute('data-kb') ?? null);
    if (at !== null) reached.add(at);
  }
  const missed = await page.locator('[data-kb]').evaluateAll((elements, seen) => elements
    .filter(element => !seen.includes(element.getAttribute('data-kb') ?? ''))
    .map(element => element.outerHTML.slice(0, 120)), [...reached]);
  expect(missed).toEqual([]);
}

async function expectNoSeriousAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).include('.cv-view').analyze();
  const serious = results.violations
    .filter(violation => violation.impact === 'serious' || violation.impact === 'critical')
    .map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`);
  expect(serious).toEqual([]);
}

const accessibility: Scenario = {
  name: 'SC1.18 no serious or critical axe violations, every control reachable by keyboard, and what is announced',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.open(everyKindSession());
    await driver.startLive({ name: 'reply', events: [{ id: 'a1', mode: 'text', activity: 'writing', elapsedMs: 2_000, text: 'The reply is being written.\n\nIt has two paragraphs.' }] });
    await driver.startLive({ name: 'fallback', events: [{ id: 'a2', mode: 'fallback', activity: 'thinking', elapsedMs: 1_000, tokens: 120 }] });
    await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart: Date.now() - 3_000, needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls -la' } });
    await expect(card(page, 'ask')).toBeVisible();

    await expectNoSeriousAxeViolations(page);
    // Opened, every item and its controls too.
    await (await control(page, 'Expand all')).click();
    await expectNoSeriousAxeViolations(page);
    await expectKeyboardReachesEverything(page);

    // The conversation is a polite log; the live card's updates are not announced; the waiting card is
    // in the log, so it is announced as it appears (R14.1).
    const log = page.locator('.cv-list');
    await expect(log).toHaveAttribute('role', 'log');
    await expect(log).toHaveAttribute('aria-live', 'polite');
    const liveRegionOf = (target: Locator) => target.evaluate(element => element.closest('[aria-live]')?.getAttribute('aria-live') ?? null);
    for (const liveCard of await page.locator('.cv-list > article[data-kind="live"]').all()) {
      expect(await liveRegionOf(liveCard.locator('p, span').first())).toBe('off');
    }
    expect(await liveRegionOf(card(page, 'ask').locator('p'))).toBe('polite');

    // "Reply complete" is said when the formatted reply replaces its card.
    const status = page.locator('.cv-view [role="status"][aria-live="polite"].cv-sr-only');
    await expect(status).toHaveText('');
    await driver.recordReply([assistant('reply-a1', [text('The reply is being written.\n\nIt has two paragraphs.')])]);
    await expect(status).toHaveText('Reply complete');
  },
};

// --- SC1.19: the phone; rulings B(1), B(2), B(4) ---

function wideSession(): ConversationEntry[] {
  resetFixtures();
  const wide = (label: string) => `${label} ${'a-very-long-unbroken-token-'.repeat(12)}`;
  return [
    prompt('Show me the wide things.'),
    assistant('w1', [toolUse('e1', 'Edit', { file_path: '/tmp/wide.ts', old_string: wide('const old ='), new_string: wide('const new =') })]),
    user([toolResult('e1', 'The file was edited.')]),
    assistant('w2', [toolUse('b1', 'Bash', { command: wide('run --with-flags') })]),
    user([toolResult('b1', wide('output'))]),
    assistant('w3', [text([
      'A wide table:',
      '',
      `| ${Array.from({ length: 14 }, (_, i) => `column ${i + 1}`).join(' | ')} |`,
      `|${'---|'.repeat(14)}`,
      `| ${Array.from({ length: 14 }, (_, i) => `value ${i + 1}`).join(' | ')} |`,
    ].join('\n'))]),
  ];
}

/** Every visible button in the view is at least 44 px high (R14.4). */
async function expectTallButtons(page: Page): Promise<void> {
  const short = await page.locator('.cv-view').evaluate(view => [...view.querySelectorAll('button')]
    .filter(button => {
      const box = button.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(button).visibility !== 'hidden';
    })
    .filter(button => button.getBoundingClientRect().height < 44)
    .map(button => `${button.className} "${(button.textContent ?? '').slice(0, 40)}" ${button.getBoundingClientRect().height}px`));
  expect(short).toEqual([]);
}

/** A control can be scrolled to and seen whole on the screen. */
async function expectReachable(target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport({ ratio: 1 });
}

const phone: Scenario = {
  name: 'SC1.19 on a phone no sideways page scroll with a wide diff, table and command; the switch and the waiting card\'s Open terminal reachable, none on the live card; buttons 44 px high',
  viewports: [PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.open(wideSession());
    await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart: Date.now() - 1_000, needsInput: { kind: 'permission', tool: 'Bash', summary: 'a long command '.repeat(10) } });
    await driver.startLive({ name: 'fallback', events: [{ id: 'p1', mode: 'fallback', activity: 'writing', elapsedMs: 1_000 }] });
    await (await control(page, 'Expand all')).click();
    await expect(rowsOf(page, 'tool').first().locator('.cv-body')).toBeVisible();
    await expectNoSidewaysScroll(page);

    await expectReachable(page.getByRole('button', { name: 'Conversation view', exact: true }));
    await expectReachable(card(page, 'ask').getByRole('button', { name: 'Open terminal' }));
    // The live card carries no Open terminal (issue #2345).
    const live = page.locator('.cv-list > article[data-kind="live"]');
    await expect(live).toHaveCount(1);
    await expect(live.getByRole('button')).toHaveCount(0);
    await expectTallButtons(page);
  },
};

function messagesSession(): ConversationEntry[] {
  resetFixtures();
  const long = `This message starts with a first line long enough that it cannot fit on the closed line at any width we draw, ${'and it goes on and on '.repeat(8)}to the end`;
  return [
    prompt('Tell the architect.'),
    user([text(pasted(builderFrame('builder-with-a-long-name', 'architect', `${long}.\nMore follows.`)))], { origin: { kind: 'human' } }),
    assistant('s1', [toolUse('send', 'Bash', { command: `afx send architect "${long}."` })]),
    user([toolResult('send', 'Message held for architect (busy:composer-redraw)')]),
    assistant('s2', [text('A reply, open by default, with its control beside it.')]),
  ];
}

/** An element is drawn whole: not cut by its own box, and inside its row's line. */
async function expectWhole(target: Locator, within: Locator): Promise<void> {
  const [own, line] = await Promise.all([
    target.evaluate(element => ({ clipped: element.scrollWidth > element.clientWidth + 1, box: element.getBoundingClientRect().toJSON() as DOMRect })),
    within.evaluate(element => element.getBoundingClientRect().toJSON() as DOMRect),
  ]);
  expect(own.clipped).toBe(false);
  expect(own.box.right).toBeLessThanOrEqual(line.right + 1);
}

const closedLines: Scenario = {
  name: 'Rulings B(1), B(2), B(4): sender and verdict never cut, messages in proportional type, the reply\'s control a visible control',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.open(messagesSession());
    const received = toggleOf(rowsOf(page, 'message').first());
    const sent = toggleOf(rowsOf(page, 'sent-message').first());

    // B(1): only the text between gives way.
    await expect(received.locator('.cv-line-label')).toHaveText('From builder-with-a-long-name');
    await expectWhole(received.locator('.cv-line-label'), received);
    await expect(sent.locator('.cv-line-label')).toHaveText('To architect');
    await expect(sent.locator('.cv-line-verdict')).toHaveText('· held (busy:composer-redraw)');
    await expectWhole(sent.locator('.cv-line-label'), sent);
    await expectWhole(sent.locator('.cv-line-verdict'), sent);
    const detail = sent.locator('.cv-line-detail');
    expect(await detail.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);

    // B(2): a message's line is in the replies' proportional type; a tool's argument stays monospace.
    const replyFont = await rowsOf(page, 'text').first().locator('.cv-md p').evaluate(element => getComputedStyle(element).fontFamily);
    for (const line of [received, sent]) {
      expect(await line.locator('.cv-line-detail').evaluate(element => getComputedStyle(element).fontFamily)).toBe(replyFont);
    }

    // B(4): the open reply's control: a full-strength glyph (4.5:1, as text) on a target of at least 24 px.
    const icon = rowsOf(page, 'text').first().locator('.cv-toggle-icon');
    await expect(icon).toHaveAccessibleName('Close this reply');
    const measured = await icon.evaluate(element => {
      const glyph = element.querySelector('.cv-chevron')!;
      const backgrounds: string[] = [];
      for (let at: Element | null = element; at !== null; at = at.parentElement) {
        const colour = getComputedStyle(at).backgroundColor;
        if (colour !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(colour)) backgrounds.push(colour);
      }
      const box = element.getBoundingClientRect();
      const row = element.closest('article')!.getBoundingClientRect();
      return { colour: getComputedStyle(glyph).color, backgrounds, width: box.width, height: box.height, overRow: box.bottom - row.bottom };
    });
    const pageBackground = parseColor(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
    expect(contrastRatio(parseColor(measured.colour), measured.backgrounds.map(parseColor), pageBackground)).toBeGreaterThanOrEqual(4.5);
    expect(measured.width).toBeGreaterThanOrEqual(24);
    expect(measured.height).toBeGreaterThanOrEqual(driver.viewport.touch ? 44 : 24);
    // Inside its own row, a one-line reply's: a tap on the row below never closes this reply.
    expect(measured.overRow).toBeLessThanOrEqual(0.5);
    await icon.click();
    await expect(icon).toHaveCount(0);
    await expect(toggleOf(rowsOf(page, 'text').first())).toHaveAttribute('aria-expanded', 'false');
  },
};

export const cardScenarios: readonly Scenario[] = [startup, waiting, queued, accessibility, phone, closedLines];

// --- SC1.17, page half: a session the view cannot read ---

const misfit: PaneScenario = {
  name: 'SC1.17 a misfit switches the tab to the terminal with the banner, which sizes it at most once; Try again brings the view back',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    resetFixtures();
    await driver.setSetting('on');
    await driver.openPage([{ id: 'builder', harness: 'claude', pane: 'right', entries: [prompt('The builder is asked')], flipped: true }], HERE);
    const tab = driver.tab('builder');
    await expectConversation(tab);
    const resizes = await settledResizes(driver, 'builder');

    await driver.appendMisfit('builder');
    await expectTerminal(tab);
    const banner = tab.locator('.agent-pane-banner');
    await expect(banner).toHaveAttribute('role', 'alert');
    await expect(banner).toHaveText(/The conversation view can't read this session: Claude Code 2\.1\.340 writes something it doesn't recognise\. Showing the terminal\./);
    // Laid over the terminal, which is shown now: sized at most once (R2.6 as amended; covered, it sent none).
    expect(resizes).toBe(0);
    const shown = await settledResizes(driver, 'builder');
    expect(shown).toBeLessThanOrEqual(1);

    await banner.getByRole('button', { name: 'Try the conversation view again' }).click();
    await expectConversation(tab);
    await expect(banner).toHaveCount(0);
    await expect(tab.locator('.cv-list > article[data-kind="prompt"]')).toHaveText(['The builder is asked']);

    // Dismissed, the banner goes and the terminal stays; the control still offers to try again.
    await driver.appendMisfit('builder');
    await expectTerminal(tab);
    await banner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner).toHaveCount(0);
    await expectTerminal(tab);
  },
};

export const cardPaneScenarios: readonly PaneScenario[] = [misfit];
