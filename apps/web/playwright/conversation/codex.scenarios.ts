/**
 * Spec 2410, plan phase 3: a Codex tab in the browser (SC-PAGE-1 to SC-PAGE-5, R7, R11), against the stub
 * Tower: the single view of a Codex agent (`FixtureDriver.openAs`), and the dashboard's tabs (the pane
 * fixture) for what the tab around the view does. The entries are what Tower builds from a Codex record
 * (`harnesses/codex/allowlist.ts`). Invented text.
 *
 * Spec 2414, plan phase 4: a Codex tab has the box (SC1, SC7, SC11), over the pane fixture's fake terminal
 * connection, which answers the box as Tower does (`fake-pty-socket.ts`). The single view has no terminal
 * connection, so it draws no box, as for Claude Code; it no longer draws the typing line either.
 */

import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';
import type { ConversationEntry, ConversationReporterCase } from '@cluesmith/codev-types';
import { CODEX_STARTUP_TEXTS } from '../../src/conversation/program.js';
import { control, expectNoSidewaysScroll, openOptions, rowsOf, toggleOf } from './checks.js';
import { DESKTOP, PHONE, type Place, type Viewport } from './driver.js';
import type { FixtureDriver, FixturePaneDriver } from './fixture-driver.js';
import type { InputDriver } from './driver.js';
import { IDLE, pressIt, working } from './input.scenarios.js';
import { conversationControl, expectConversation, expectTerminal } from './view.scenarios.js';

const HERE: Place = { tower: 'one', workspace: 'w1' };
export const CODEX_VERSION = '0.178.0';

export interface CodexScenario {
  name: string;
  viewports?: readonly Viewport[];
  run(driver: FixtureDriver): Promise<void>;
}

export interface CodexPaneScenario {
  name: string;
  viewports?: readonly Viewport[];
  run(driver: FixturePaneDriver): Promise<void>;
}

/** Spec 2414: the box of a Codex tab, its view in the pane fixture (`FixtureInputDriver` with Codex's harness). */
export interface CodexInputScenario {
  name: string;
  viewports?: readonly Viewport[];
  run(driver: InputDriver): Promise<void>;
}

let made = 0;
const at = () => new Date(Date.UTC(2026, 11, 16, 10, 0, made)).toISOString();
const user = (content: unknown[]) => ({ uuid: `codex:${(made += 1)}`, timestamp: at(), type: 'user', message: { role: 'user', content } }) as ConversationEntry;
const assistant = (content: unknown[]) => ({ uuid: `codex:${(made += 1)}`, timestamp: at(), type: 'assistant', message: { role: 'assistant', content } }) as ConversationEntry;
const text = (words: string) => ({ type: 'text', text: words });
const system = (subtype: string) => ({ uuid: `codex:${(made += 1)}`, timestamp: at(), type: 'system', subtype }) as ConversationEntry;

/** A step: its call, and its result when `output` is given. */
function step(name: string, input: unknown, output?: string[], isError = false): ConversationEntry[] {
  const id = `call-${(made += 1)}`;
  const call = assistant([{ type: 'tool_use', id, name, input }]);
  if (output === undefined) return [call];
  return [call, user([{ type: 'tool_result', tool_use_id: id, ...(isError ? { is_error: true } : {}), content: output.map(text) }])];
}

/** A Codex session with every kind R7 draws. */
export function codexSession(): ConversationEntry[] {
  made = 0;
  return [
    user([text('Fix the failing test in the parser, please.')]),
    assistant([{ type: 'thinking' }]),
    assistant([text('I will run the **tests** first, then fix what fails.')]),
    ...step('codex.command', { command: 'npm test -- parser', status: 'completed', exit_code: 1 }, ['1 failing\n  parser › reads a quoted string\n'], true),
    ...step('codex.file-change', {
      changes: [
        { path: 'src/parser.ts', kind: 'update', diff: '@@ -10,3 +10,3 @@\n function quoted(text) {\n-  return text.slice(1);\n+  return text.slice(1, -1);\n }\n' },
        { path: 'src/parser.test.ts', kind: 'add' },
      ],
      status: 'completed',
    }, []),
    ...step('codex.patch', { patch: '*** Begin Patch\n*** Update File: README.md\n-Old usage\n+New usage\n*** End Patch' }),
    ...step('codex.mcp', { server: 'docs', tool: 'search', arguments: { q: 'quoted strings' }, status: 'completed' }, ['2 results']),
    ...step('codex.web-search', { query: 'javascript slice negative index' }),
    ...step('codex.plan', { text: '1. Run the tests\n2. Fix the slice\n3. Run them again' }),
    ...step('codex.tool', { name: 'view_image', arguments: { path: 'docs/parser.png' } }, ['seen']),
    ...step('codex.command', { command: 'npm test -- parser', status: 'completed', exit_code: 0 }, ['all passing\n']),
    system('compact_boundary'),
    system('interrupted'),
    assistant([text('The parser test passes now: the closing quote was kept.')]),
  ];
}

function card(page: Page, kind: 'startup' | 'ask'): Locator {
  return page.locator(`.cv-list > article[data-kind="${kind}"]`);
}

function typingLine(page: Page): Locator {
  return page.locator('.cv-terminal-typing');
}

/** A card's own Open terminal. */
function cardOpensTerminal(page: Page, kind: 'startup' | 'ask'): Locator {
  return card(page, kind).getByRole('button', { name: 'Open terminal' });
}

async function expectNoSeriousAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).include('.cv-view').analyze();
  const serious = results.violations
    .filter(violation => violation.impact === 'serious' || violation.impact === 'critical')
    .map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`);
  expect(serious).toEqual([]);
}

/** Every visible button in the view is at least 44 px high (R11, as 2136 R14.4). */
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

const conversation: CodexScenario = {
  name: "SC-PAGE-1: a Codex agent's conversation: its prompt, thinking, replies, every step's card, the compaction and the interrupt; no typing line (Spec 2414)",
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.openAs('codex', codexSession());
    await expect(rowsOf(page, 'prompt')).toHaveCount(1);
    await expect(rowsOf(page, 'thought')).toHaveCount(1);
    await expect(rowsOf(page, 'text')).toHaveCount(2);
    await expect(rowsOf(page, 'tool')).toHaveCount(8);
    await expect(rowsOf(page, 'compacted')).toHaveCount(1);
    await expect(rowsOf(page, 'interrupted')).toHaveCount(1);
    await expect(rowsOf(page, 'text').first().locator('strong')).toHaveText('tests');
    const labels = await rowsOf(page, 'tool').locator('.cv-line-label').allTextContents();
    expect(labels).toEqual(['Command', 'File change', 'Patch', 'MCP', 'Web search', 'Plan', 'Tool', 'Command']);
    await expect(page.locator('.cv-view')).not.toContainText('codex.');

    // Each step's card, opened.
    await (await control(page, 'Expand all')).click();
    const command = rowsOf(page, 'tool').first();
    await expect(command.locator('.cv-field-label')).toContainText(['Command', 'Exit code', 'Output: error']);
    const change = rowsOf(page, 'tool').nth(1);
    await expect(change.locator('.cv-field-label')).toContainText(['Changed: src/parser.ts', 'Added: src/parser.test.ts']);
    await expect(change.locator('.cv-diff-removed')).toHaveText(['-   return text.slice(1);']);
    await expect(change.locator('.cv-diff-added')).toHaveText(['+   return text.slice(1, -1);']);
    await expect(rowsOf(page, 'tool').nth(2).locator('pre')).toContainText('*** Update File: README.md');
    await expect(rowsOf(page, 'tool').nth(5).locator('pre')).toHaveText('1. Run the tests\n2. Fix the slice\n3. Run them again');
    // The last command passed: no exit code drawn.
    await expect(rowsOf(page, 'tool').nth(7).locator('.cv-field-label')).toHaveText(['Command', 'Output']);

    // Spec 2414: the typing line is gone. This page lends the view no terminal connection, so no box either,
    // as on a Claude Code agent's single view; the pane scenarios below have both.
    await expect(typingLine(page)).toHaveCount(0);
    await expect(page.locator('.cv-view')).not.toContainText('takes typing in its terminal');

    // The state line from the reported state, and the version note.
    await expect(page.locator('.cv-state-line')).toHaveText('State not known yet');
    await driver.setState({ activity: 'idle', since: Date.now(), turnStart: null, needsInput: null });
    await expect(page.locator('.cv-state-line')).toHaveText('Idle');
    await openOptions(page);
    await expect(page.locator('.cv-menu')).toContainText(`Not yet checked against Codex ${CODEX_VERSION}`);
  },
};

const asking: CodexScenario = {
  name: 'SC-PAGE-2: needs-input shows the waiting card in Codex\'s words, naming the tool, with its Open terminal, and it goes when the state changes; with no record, the start-up card with its own',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.openAs('codex', codexSession());
    await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart: Date.now() - 2_000, needsInput: { kind: 'permission', tool: 'Bash', summary: 'rm -rf build' } });
    await expect(card(page, 'ask')).toHaveAttribute('aria-label', 'Codex is asking in the terminal');
    await expect(card(page, 'ask')).toContainText('Codex is asking in the terminal: Bash rm -rf build');
    // Spec 2414: with no typing line, the card has its own Open terminal: the way to the approval.
    await expect(cardOpensTerminal(page, 'ask')).toBeVisible();
    await expect(typingLine(page)).toHaveCount(0);
    await cardOpensTerminal(page, 'ask').click();
    await expect(page.locator('body')).toHaveAttribute('data-cv-open-terminal', '1');
    await driver.setState({ activity: 'working', since: Date.now(), turnStart: Date.now() - 3_000, needsInput: null });
    await expect(card(page, 'ask')).toHaveCount(0);

    // R7.6: the start-up card says only its case's text, and the screen has one Open terminal, the card's.
    for (const [reporter, text] of Object.entries(CODEX_STARTUP_TEXTS) as Array<[ConversationReporterCase, string]>) {
      await driver.openAs('codex', [], { recordFound: false, reporter });
      await expect(card(page, 'startup').locator('.cv-card-text')).toHaveText(text);
      await expect(cardOpensTerminal(page, 'startup')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Open terminal' })).toHaveCount(1);
    }
  },
};

const accessible: CodexScenario = {
  name: 'R11: a Codex tab\'s view, its waiting card and start-up card: no serious or critical axe violations; the conversation a polite log',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.openAs('codex', codexSession());
    await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart: Date.now(), needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' } });
    await expect(card(page, 'ask')).toBeVisible();
    await expectNoSeriousAxeViolations(page);
    await (await control(page, 'Expand all')).click();
    await expectNoSeriousAxeViolations(page);
    await expect(page.locator('.cv-list')).toHaveAttribute('role', 'log');
    await expect(page.locator('.cv-list')).toHaveAttribute('aria-live', 'polite');
    // The waiting card's Open terminal, the way to the approval, is reached by the keyboard.
    await cardOpensTerminal(page, 'ask').focus();
    await expect(cardOpensTerminal(page, 'ask')).toBeFocused();

    await driver.openAs('codex', [], { recordFound: false, reporter: 'not-set-up' });
    await expect(card(page, 'startup')).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  },
};

const phone: CodexScenario = {
  name: 'SC-PAGE-5: at 390×844 with touch, a Codex tab has no sideways scrolling and its controls are at least 44 px high',
  viewports: [PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.openAs('codex', codexSession());
    await driver.setState({ activity: 'needs-input', since: Date.now(), turnStart: Date.now(), needsInput: { kind: 'permission', tool: 'Bash', summary: 'a long command '.repeat(10) } });
    await (await control(page, 'Expand all')).click();
    await expect(toggleOf(rowsOf(page, 'tool').first())).toHaveAttribute('aria-expanded', 'true');
    await expectNoSidewaysScroll(page);
    await expectTallButtons(page);
  },
};

export const codexScenarios: readonly CodexScenario[] = [conversation, asking, accessible, phone];

/** The view's box frames on a terminal's connection (as `channel.scenarios.ts` counts them). */
const BOX_FRAMES = ['line-hello', 'ping', 'line', 'key', 'draft'];

const tab: CodexPaneScenario = {
  name: 'SC-PAGE-1, SC-PAGE-3 in the dashboard: a Codex tab has the control; flipped, its view has the box, which says hello on its terminal\'s connection (Spec 2414); a misfit hands it to its terminal with a banner naming Codex',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    await driver.setSetting('on');
    await driver.openPage([
      { id: 'architect', harness: 'claude', pane: 'left', entries: [] },
      { id: 'builder-codex', harness: 'codex', pane: 'right', entries: codexSession(), version: CODEX_VERSION, verified: false },
    ], HERE);
    await driver.showTab('builder-codex');
    const codex = driver.tab('builder-codex');
    await expectTerminal(codex);
    await conversationControl(codex).click();
    await expectConversation(codex);
    // Spec 2414 (SC1): the box in the typing line's place, and its hello on the terminal's connection.
    await expect(codex.locator('.cv-terminal-typing')).toHaveCount(0);
    await expect(codex.locator('.cv-input')).toHaveCount(1);
    await expect(codex.getByRole('textbox', { name: 'Type to the agent' })).toBeVisible();
    await expect(codex.locator('.cv-view[data-lines="ready"]')).toHaveCount(1);
    const controls = (await driver.terminalTraffic('builder-codex')).controls;
    // Its hello and nothing more: no line, key or draft was sent by itself.
    expect([...new Set(controls.filter(type => BOX_FRAMES.includes(type)))].sort()).toEqual(['line-hello', 'ping']);
    // Every request for the conversation is relative to the page's place (Codev Cloud's prefix, R10).
    const place = `/playwright/fixture/t/${HERE.tower}/workspace/${HERE.workspace}/`;
    const conversationRequests = driver.requests.filter(request => request.includes('api/conversation'));
    expect(conversationRequests.length).toBeGreaterThan(0);
    expect(conversationRequests.filter(request => !request.split(' ')[1].startsWith(place))).toEqual([]);

    // A record the view cannot read: the terminal, with the banner in Codex's words.
    await driver.pushEvents('builder-codex', [{ type: 'misfit', reason: 'a UserMessage item lacks content', version: CODEX_VERSION }]);
    await expectTerminal(codex);
    await expect(codex.getByRole('alert')).toContainText(
      `The conversation view can't read this session: Codex ${CODEX_VERSION} writes something it doesn't recognise. Showing the terminal.`,
    );
  },
};

export const codexPaneScenarios: readonly CodexPaneScenario[] = [tab];

/**
 * Spec 2414 (R2.4, SC11): the view is still the one shown, in its tab, in Conversation mode. A tab switched
 * hides the view; a flip to the terminal sets the pane's mode.
 */
async function expectStillShown(driver: InputDriver): Promise<void> {
  await expect(driver.view).toBeVisible();
  // The agent pane around the view: the nearest ancestor that says the pane's mode.
  await expect(driver.view.locator('xpath=ancestor::*[@data-mode][1]')).toHaveAttribute('data-mode', 'conversation');
}

const box: CodexInputScenario = {
  name: "Spec 2414 SC1, SC7, SC11: a Codex tab's box: a line and a / command reach the terminal, a line refused because Codex's box holds text says so in Codex's words, Stop sends one Esc; the tab stays shown after each",
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    await driver.open(codexSession(), { lineResults: ['written', 'written', 'composer-busy'] });
    // The box, in the typing line's place.
    await expect(driver.box).toBeVisible();
    await expect(driver.view.locator('.cv-terminal-typing')).toHaveCount(0);
    await expect(driver.sendButton).toBeVisible();
    await expect(driver.stopButton).toBeDisabled();
    await expect(driver.attachButton).toBeEnabled();
    await expectStillShown(driver);

    // A line, written on the terminal's connection.
    await driver.box.fill('Run the parser tests again');
    await pressIt(driver, driver.sendButton);
    await expect.poll(() => driver.sentLines()).toEqual(['Run the parser tests again']);
    await expect(driver.box).toHaveValue('');
    await expectStillShown(driver);

    // R3.4: a / command goes as written; Claude Code's menu list is not Codex's.
    await driver.box.fill('/model');
    await pressIt(driver, driver.sendButton);
    await expect.poll(() => driver.sentLines()).toEqual(['Run the parser tests again', '/model']);
    await expect(driver.view.locator('.cv-input-notice')).toHaveCount(0);

    // Refused: Codex's box holds text. The line comes back, the notice names Codex, with Clear it.
    await driver.box.fill('And the lexer tests');
    await pressIt(driver, driver.sendButton);
    const notice = driver.view.locator('.cv-input-notice');
    await expect(notice).toContainText("Not sent: Codex's input box holds text.");
    await expect(notice).not.toContainText('Claude');
    await expect(notice.getByRole('button', { name: 'Clear it' })).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Open terminal' })).toBeVisible();
    await expect(driver.box).toHaveValue('And the lexer tests');
    await pressIt(driver, notice.getByRole('button', { name: 'Dismiss' }));
    await expect(notice).toHaveCount(0);
    await expectStillShown(driver);

    // Stop while Codex works: one Esc on the terminal's connection.
    await driver.setState(working());
    await expect(driver.stopButton).toBeEnabled();
    await pressIt(driver, driver.stopButton);
    await expect.poll(() => driver.sentKeys()).toEqual(['escape']);
    await driver.setState(IDLE);
    await expect(driver.stopButton).toBeDisabled();
    await expectStillShown(driver);
    await expectNoSeriousAxeViolations(driver.page);
  },
};

export const codexInputScenarios: readonly CodexInputScenario[] = [box];
