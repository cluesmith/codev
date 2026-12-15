/**
 * Drawing the conversation (Spec 2136): SC1.6 (messages), SC1.7 (renderers and markdown), SC1.23
 * (defaults per kind, Expand all / Collapse all) and SC1.24 (one column, the person on the left), as
 * scenarios any driver runs.
 *
 * The entries come from the page's model fixtures (`__tests__/conversation/fixtures.ts`): invented,
 * nothing copied from a real record.
 */

import { expect, type Locator } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { KIND_DEFAULTS, type FoldKind } from '../../src/conversation/model/defaults.js';
import {
  advance,
  architectFrame,
  assistant,
  builderFrame,
  everyKindSession,
  pasted,
  prompt,
  queue,
  resetFixtures,
  taskNotificationText,
  text,
  toolResult,
  toolUse,
  user,
} from '../../__tests__/conversation/fixtures.js';
import {
  alsoShowBox,
  contrastRatio,
  control,
  expectNoSidewaysScroll,
  expectOneLine,
  hiddenRuns,
  parseColor,
  rows,
  rowsOf,
  runWords,
  textColours,
  toggleOf,
} from './checks.js';
import { alsoShowScenarios } from './alsoShow.scenarios.js';
import { DESKTOP, PHONE, type Scenario } from './driver.js';

// --- SC1.6: messages, present and closed by default ---

function messagesSession(): ConversationEntry[] {
  resetFixtures();
  return [
    prompt('Start phase 2, please.'),
    user([text(pasted(builderFrame('builder-x', 'architect', 'Phase 2 is ready.\nDetails follow.')))], { origin: { kind: 'human' } }),
    assistant('r1', [text('Thanks, I will look at phase 2 now.')]),
    user([text(architectFrame('builder-y', 'Rebase on main before the PR.\nThen run the suite.'))], { origin: { kind: 'human' } }),
    user([text(pasted(builderFrame('builder-z', 'architect', 'Blocked on the lockfile.\nNeed guidance.'), '9'))], { origin: { kind: 'human' } }),
    user([text(taskNotificationText('Background build finished'))], { origin: { kind: 'task-notification' } }),
    assistant('r2', [text('All three are handled.')]),
    assistant('r3', [toolUse('s1', 'Bash', { command: 'afx send architect "Phase 2 ready for review\nAll tests pass."' })]),
    user([toolResult('s1', '[ok] Message delivered to architect (40 bytes)')]),
    assistant('r4', [text('Sent.')]),
  ];
}

const MESSAGES: Array<{ kind: 'message' | 'sent-message'; line: RegExp; whole: string }> = [
  { kind: 'message', line: /^From builder-x\s*Phase 2 is ready\.$/, whole: 'Details follow.' },
  { kind: 'message', line: /^From architect\s*Rebase on main before the PR\.$/, whole: 'Then run the suite.' },
  { kind: 'message', line: /^From builder-z\s*Blocked on the lockfile\.$/, whole: 'Need guidance.' },
  { kind: 'message', line: /^Background build finished$/, whole: 'Task id' },
  { kind: 'sent-message', line: /^To architect\s*Phase 2 ready for review · delivered$/, whole: 'All tests pass.' },
];

const messages: Scenario = {
  name: 'SC1.6 messages are present, closed, one line each, and Messages between agents unticked removes them',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.open(messagesSession());
    const drawn = page.locator('.cv-list > article[data-kind="message"], .cv-list > article[data-kind="sent-message"]');
    await expect(drawn).toHaveCount(MESSAGES.length);

    for (const [index, expected] of MESSAGES.entries()) {
      const row = drawn.nth(index);
      await expect(row).toHaveAttribute('data-kind', expected.kind);
      const toggle = toggleOf(row);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(row.locator('.cv-summary')).toHaveText(expected.line);
      await expectOneLine(row);
      await expect(row).not.toContainText(expected.whole);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(row).toContainText(expected.whole);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(row).not.toContainText(expected.whole);
    }

    // Unticked, every message goes with its space, each run one line where it was (Issue #2258).
    const box = await alsoShowBox(page, 'Messages between agents');
    await expect(box).toBeChecked();
    const before = await rows(page).count();
    await box.uncheck();
    await expect(drawn).toHaveCount(0);
    await expect.poll(() => runWords(hiddenRuns(page))).toEqual(['1 step hidden', '3 steps hidden', '1 step hidden']);
    expect(await rows(page).count()).toBe(before - MESSAGES.length + 3);
    await expect(rowsOf(page, 'text')).toHaveCount(3);
    await expect(rowsOf(page, 'prompt')).toHaveCount(1);

    // Remembered on this device across a reload, both ways.
    await driver.reload();
    await expect(await alsoShowBox(page, 'Messages between agents')).not.toBeChecked();
    await expect(drawn).toHaveCount(0);
    await (await alsoShowBox(page, 'Messages between agents')).check();
    await driver.reload();
    await expect(await alsoShowBox(page, 'Messages between agents')).toBeChecked();
    await expect(drawn).toHaveCount(MESSAGES.length);
  },
};

// --- SC1.7: renderers and markdown ---

const IMAGE_HOST = 'https://images.example.test';

const MARKDOWN = [
  '# Heading one',
  '## Heading two',
  '',
  '- first item',
  '- second item',
  '',
  '| Name | Count |',
  '|------|------:|',
  '| alpha | 1 |',
  '',
  '```ts',
  'const x = 1;',
  '```',
  '',
  'A [safe link](https://example.test/page) and a [bad link](javascript:alert(1)).',
  '',
  `Raw <b>bold</b> and <img src="${IMAGE_HOST}/raw.png" onerror="alert(1)">.`,
  '',
  `![a chart](${IMAGE_HOST}/chart.png)`,
].join('\n');

const lines = (count: number): string => Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n');

function toolsSession(): ConversationEntry[] {
  resetFixtures();
  const call = (message: string, id: string, name: string, input: unknown, output: string, isError = false): ConversationEntry[] => [
    assistant(message, [toolUse(id, name, input)]),
    user([toolResult(id, output, isError)]),
  ];
  return [
    prompt('Show me every tool.'),
    assistant('md', [text(MARKDOWN)]),
    ...call('a1', 'e1', 'Edit', { file_path: '/repo/src/app.ts', old_string: 'const a = 1;\nconst b = 2;', new_string: 'const a = 1;\nconst b = 3;' }, 'The file /repo/src/app.ts has been updated.'),
    ...call('a2', 'e2', 'MultiEdit', { file_path: '/repo/README.md', edits: [{ old_string: 'old title', new_string: 'new title' }, { old_string: 'x', new_string: 'y' }] }, 'Applied 2 edits.'),
    ...call('a3', 'w1', 'Write', { file_path: '/repo/notes.txt', content: 'first note\nsecond note' }, 'File created successfully.'),
    ...call('a4', 'b1', 'Bash', { command: 'seq 1 21', description: 'Print 21 lines' }, lines(21)),
    ...call('a5', 'b2', 'Bash', { command: 'seq 1 20' }, lines(20)),
    ...call('a6', 'b3', 'Bash', { command: 'npm test' }, 'FAIL 1 test', true),
    ...call('a7', 'r1', 'Read', { file_path: '/repo/build.sh', offset: 10, limit: 40 }, '    10\techo build'),
    ...call('a8', 'g1', 'Grep', { pattern: 'TODO', path: '/repo/src' }, 'src/a.ts:3: // TODO'),
    ...call('a9', 'g2', 'Glob', { pattern: '**/*.md' }, 'README.md'),
    ...call('a10', 'td', 'TodoWrite', {
      todos: [
        { content: 'Write the tests', status: 'completed', activeForm: 'Writing the tests' },
        { content: 'Fix the bug', status: 'in_progress', activeForm: 'Fixing the bug' },
        { content: 'Open the PR', status: 'pending', activeForm: 'Opening the PR' },
      ],
    }, 'Todos have been modified successfully.'),
    ...call('a11', 'wf', 'WebFetch', { url: 'https://docs.example.test/guide', prompt: 'Summarise the guide' }, 'The guide says to run setup first.'),
    ...call('a12', 'ws', 'WebSearch', { query: 'vite pre middleware' }, 'Result one\nResult two'),
    ...call('a13', 'q1', 'AskUserQuestion', {
      questions: [{ question: 'Keep the old flag?', header: 'Flag', multiSelect: false, options: [{ label: 'Yes', description: 'Keep it' }, { label: 'No', description: 'Remove it' }] }],
    }, 'User has answered your questions: "Keep the old flag?"="Yes".'),
    ...call('a14', 'p1', 'ExitPlanMode', { plan: '# The plan\n\n1. Read\n2. Edit' }, 'User has approved your plan.'),
    ...call('a15', 'u1', 'mcp__tracker__lookup', { query: 'issue 42', depth: 2 }, 'Issue 42: open'),
  ];
}

/** Each tool's closed line, by R5.5's rule: the tool, then its primary argument; a Bash call's description first (Issue #2335). */
const CLOSED: Array<{ kind: FoldKind; label: string; detail: string; error?: boolean }> = [
  { kind: 'tool', label: 'Edit', detail: '/repo/src/app.ts' },
  { kind: 'tool', label: 'MultiEdit', detail: '/repo/README.md' },
  { kind: 'tool', label: 'Write', detail: '/repo/notes.txt' },
  { kind: 'tool', label: 'Bash', detail: 'Print 21 lines' },
  { kind: 'tool', label: 'Bash', detail: 'seq 1 20' },
  { kind: 'tool', label: 'Bash', detail: 'npm test', error: true },
  { kind: 'tool', label: 'Read', detail: '/repo/build.sh' },
  // By the reporter's rule a path comes before a pattern.
  { kind: 'tool', label: 'Grep', detail: '/repo/src' },
  { kind: 'tool', label: 'Glob', detail: '**/*.md' },
  { kind: 'tool', label: 'TodoWrite', detail: '' },
  { kind: 'tool', label: 'WebFetch', detail: 'https://docs.example.test/guide' },
  { kind: 'tool', label: 'WebSearch', detail: 'vite pre middleware' },
  { kind: 'question', label: 'AskUserQuestion', detail: 'Keep the old flag?' },
  { kind: 'plan', label: 'Plan', detail: '' },
  { kind: 'tool', label: 'mcp__tracker__lookup', detail: 'issue 42' },
];

const renderers: Scenario = {
  name: 'SC1.7 each tool is one closed line, opens to its renderer, and markdown is drawn safely',
  async run(driver) {
    const { page } = driver;
    const fetched: string[] = [];
    await page.route(`${IMAGE_HOST}/**`, route => {
      fetched.push(route.request().url());
      return route.abort();
    });
    await driver.open(toolsSession());

    const calls = page.locator('.cv-list > article[data-kind="tool"], .cv-list > article[data-kind="question"], .cv-list > article[data-kind="plan"]');
    await expect(calls).toHaveCount(CLOSED.length);
    for (const [index, expected] of CLOSED.entries()) {
      const row = calls.nth(index);
      await expect(row).toHaveAttribute('data-kind', expected.kind);
      const toggle = toggleOf(row);
      await expect(toggle.locator('.cv-line-label')).toHaveText(expected.label);
      if (expected.detail === '') await expect(toggle.locator('.cv-line-detail')).toHaveCount(0);
      else await expect(toggle.locator('.cv-line-detail')).toHaveText(expected.detail);
      await expect(toggle.locator('.cv-error-mark')).toHaveCount(expected.error === true ? 1 : 0);
      // A question and a plan are open by default (R5.14); every other call is closed.
      await expect(toggle).toHaveAttribute('aria-expanded', KIND_DEFAULTS[expected.kind].open ? 'true' : 'false');
      if (KIND_DEFAULTS[expected.kind].open) await toggle.click();
      await expectOneLine(row);
    }

    const open = async (index: number) => {
      const row = calls.nth(index);
      await toggleOf(row).click();
      await expect(toggleOf(row)).toHaveAttribute('aria-expanded', 'true');
      return row;
    };

    // Edit as a diff; MultiEdit as one diff per edit.
    const edit = await open(0);
    await expect(edit.locator('.cv-diff-same')).toHaveText(['  const a = 1;']);
    await expect(edit.locator('.cv-diff-removed')).toHaveText(['- const b = 2;']);
    await expect(edit.locator('.cv-diff-added')).toHaveText(['+ const b = 3;']);
    const multi = await open(1);
    await expect(multi.locator('.cv-diff')).toHaveCount(2);
    await expect(multi).toContainText('Edit 2 of 2');
    // Write: the path and the content.
    const write = await open(2);
    await expect(write).toContainText('/repo/notes.txt');
    await expect(write.locator('.cv-pre').first()).toHaveText('first note\nsecond note');
    // Bash: headed by its description, opened as closed; then the command and the output; 21 lines show 20 and "Show all".
    const long = await open(3);
    await expect(toggleOf(long).locator('.cv-line-detail')).toHaveText('Print 21 lines');
    await expect(long.locator('.cv-body .cv-field-label')).toHaveText(['Command', 'Output']);
    await expect(long.locator('.cv-body .cv-pre').first()).toHaveText('seq 1 21');
    const longOutput = long.locator('.cv-result .cv-pre');
    await expect(longOutput).toHaveText(lines(20));
    const showAll = long.getByRole('button', { name: 'Show all (1 more line)' });
    await expect(showAll).toBeVisible();
    await showAll.click();
    await expect(longOutput).toHaveText(lines(21));
    const twenty = await open(4);
    await expect(twenty.locator('.cv-result .cv-pre')).toHaveText(lines(20));
    await expect(twenty.getByRole('button', { name: /^Show all/ })).toHaveCount(0);
    const failed = await open(5);
    await expect(failed.locator('.cv-result-error')).toContainText('FAIL 1 test');
    await expect(failed).toContainText('Output: error');
    // Read: the path and the line range, and the content.
    const read = await open(6);
    await expect(read).toContainText('/repo/build.sh');
    await expect(read).toContainText('Lines 10–49');
    await expect(read).toContainText('echo build');
    // Grep and Glob: the pattern and where.
    const grep = await open(7);
    await expect(grep).toContainText('TODO');
    await expect(grep).toContainText('src/a.ts:3: // TODO');
    const glob = await open(8);
    await expect(glob).toContainText('the working directory');
    // TodoWrite: the list with its states, in words.
    const todos = await open(9);
    await expect(todos.locator('.cv-todo')).toHaveText([
      /Write the tests\s*\(done\)/,
      /Fix the bug\s*\(in progress\)/,
      /Open the PR\s*\(to do\)/,
    ]);
    // WebFetch and WebSearch: the URL (a link that opens in a new tab) or query, and the result.
    const fetch = await open(10);
    const url = fetch.getByRole('link', { name: 'https://docs.example.test/guide' });
    await expect(url).toHaveAttribute('target', '_blank');
    await expect(url).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(fetch).toContainText('The guide says to run setup first.');
    const search = await open(11);
    await expect(search).toContainText('vite pre middleware');
    await expect(search).toContainText('Result two');
    // AskUserQuestion: the questions and the answer; ExitPlanMode: the plan as markdown.
    const question = await open(12);
    await expect(question).toContainText('Keep the old flag?');
    await expect(question.locator('.cv-options li')).toHaveCount(2);
    await expect(question).toContainText('"Keep the old flag?"="Yes"');
    const plan = await open(13);
    await expect(plan.locator('.cv-md h1')).toHaveText('The plan');
    await expect(plan.locator('.cv-md ol li')).toHaveText(['Read', 'Edit']);
    // Any other tool: its name, its argument, its input and result.
    const other = await open(14);
    await expect(other).toContainText('mcp__tracker__lookup');
    await expect(other).toContainText('"depth": 2');
    await expect(other).toContainText('Issue 42: open');

    // Markdown: headings, lists, tables, code and links.
    const md = rowsOf(page, 'text').first().locator('.cv-md');
    await expect(md.locator('h1')).toHaveText('Heading one');
    await expect(md.locator('h2')).toHaveText('Heading two');
    await expect(md.locator('ul > li')).toHaveText(['first item', 'second item']);
    await expect(md.locator('table th')).toHaveText(['Name', 'Count']);
    await expect(md.locator('table td').first()).toHaveText('alpha');
    await expect(md.locator('pre code')).toHaveText('const x = 1;');
    const safe = md.getByRole('link', { name: 'safe link' });
    await expect(safe).toHaveAttribute('href', 'https://example.test/page');
    await expect(safe).toHaveAttribute('target', '_blank');
    await expect(safe).toHaveAttribute('rel', 'noopener noreferrer');
    // A `javascript:` link is not a link; raw HTML is text.
    await expect(md.locator('a[href^="javascript"]')).toHaveCount(0);
    await expect(md).toContainText('[bad link](javascript:alert(1))');
    await expect(md.locator('b')).toHaveCount(0);
    await expect(md).toContainText('Raw <b>bold</b> and <img');
    // A markdown image is a link, and nothing is fetched.
    const image = md.getByRole('link', { name: 'Image: a chart' });
    await expect(image).toHaveAttribute('href', `${IMAGE_HOST}/chart.png`);
    await expect(page.locator('.cv-list img')).toHaveCount(0);
    // Nothing to wait for when nothing is fetched (the open stream keeps the network busy): a pause, then both records.
    await page.waitForTimeout(500);
    expect(fetched).toEqual([]);
    expect(await page.evaluate(host => performance.getEntriesByType('resource').filter(entry => entry.name.startsWith(host)).length, IMAGE_HOST)).toBe(0);
  },
};

// --- SC1.23: defaults per item kind, and Expand all / Collapse all ---

function allKindsSession(): ConversationEntry[] {
  const entries = everyKindSession();
  // More than ten minutes later: a time line (R5.9) before the reply.
  const queued = entries.pop()!;
  advance(11 * 60 * 1000);
  return [...entries, assistant('m10', [text('Back after a break.\nSecond line.')]), queued];
}

async function expectTable(driver: Parameters<Scenario['run']>[0]): Promise<void> {
  const all = rows(driver.page);
  const count = await all.count();
  for (let index = 0; index < count; index++) {
    const row = all.nth(index);
    const kind = await row.getAttribute('data-kind') ?? '(none)';
    // The note that queued lines went back to the terminal is model state, not an R5.14 item.
    if (kind === 'returned') {
      await expect(toggleOf(row), kind).toHaveCount(0);
      continue;
    }
    const expected = KIND_DEFAULTS[kind as FoldKind];
    expect(expected, `R5.14 has no row for the kind "${kind}"`).toBeDefined();
    if (expected.canClose) await expect(toggleOf(row), kind).toHaveAttribute('aria-expanded', String(expected.open));
    else await expect(toggleOf(row), kind).toHaveCount(0);
  }
}

const defaults: Scenario = {
  name: 'SC1.23 every kind is drawn open or closed as R5.14 says; Expand all, Collapse all and Default',
  async run(driver) {
    const { page } = driver;
    await driver.open(allKindsSession());
    // Every kind the model makes from entries is drawn (the cards, ask, live and start-up, are phase 8's).
    const kinds = await rows(page).evaluateAll(elements => [...new Set(elements.map(element => element.getAttribute('data-kind')))]);
    expect(kinds.sort()).toEqual([
      'api-error', 'compacted', 'interrupted', 'message', 'plan', 'prompt', 'queued', 'question', 'sent-message',
      'slash', 'subagent', 'terminal-only', 'text', 'thought', 'time', 'tool',
    ].sort());
    await expect(await control(page, 'Default')).toHaveAttribute('aria-pressed', 'true');
    await expectTable(driver);

    const toggles = page.locator('.cv-list > article > .cv-foldable > .cv-toggle');
    const total = await toggles.count();
    await (await control(page, 'Expand all')).click();
    await expect(toggles.and(page.locator('[aria-expanded="true"]'))).toHaveCount(total);

    await (await control(page, 'Collapse all')).click();
    await expect(toggles.and(page.locator('[aria-expanded="false"]'))).toHaveCount(total);
    // A reply closes to its first line; the person's prompts, errors and interrupts stay open.
    const reply = rowsOf(page, 'text').last();
    await expect(toggleOf(reply)).toHaveText(/Back after a break\.$/);
    await expect(reply).not.toContainText('Second line.');
    await expect(rowsOf(page, 'prompt').first()).toContainText('Please tidy the build script');
    await expect(rowsOf(page, 'api-error')).toContainText('API Error: 529 overloaded');
    await expect(rowsOf(page, 'interrupted')).toHaveText(['Interrupted', 'Interrupted during a tool call']);

    // Remembered on this device across a reload.
    await driver.reload();
    await expect(await control(page, 'Collapse all')).toHaveAttribute('aria-pressed', 'true');
    await expect(toggles.and(page.locator('[aria-expanded="false"]'))).toHaveCount(total);

    // In every position a single item opens and closes by itself.
    for (const position of ['Collapse all', 'Expand all', 'Default'] as const) {
      await (await control(page, position)).click();
      for (const kind of ['tool', 'text'] as const) {
        const toggle = toggleOf(rowsOf(page, kind).first());
        const was = await toggle.getAttribute('aria-expanded');
        const flipped = was === 'true' ? 'false' : 'true';
        await toggle.click();
        await expect(toggle, `${kind} under ${position}`).toHaveAttribute('aria-expanded', flipped);
        await toggle.click();
        await expect(toggle, `${kind} under ${position}`).toHaveAttribute('aria-expanded', was ?? '');
      }
    }

    // Default restores the table, whatever was opened or closed by itself.
    await toggleOf(rowsOf(page, 'tool').first()).click();
    await (await control(page, 'Default')).click();
    await expectTable(driver);

    // By keyboard: Enter and Space open and close an item, which reports its state (R14.2).
    const keyed = toggleOf(rowsOf(page, 'tool').first());
    await keyed.focus();
    await page.keyboard.press('Enter');
    await expect(keyed).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Space');
    await expect(keyed).toHaveAttribute('aria-expanded', 'false');

    // Lines taken back by `popAll` leave a note, not an item: it has no control (R8.10).
    resetFixtures();
    await driver.open([prompt('Start'), queue('enqueue', 'one more thing'), queue('popAll')]);
    await expect(page.locator('.cv-list > article[data-kind="returned"]')).toHaveText(/returned to Claude Code's input box/);
    await (await control(page, 'Default')).click();
    await expectTable(driver);
  },
};

// --- SC1.24: one column, the person on the left ---

function lookSession(): ConversationEntry[] {
  resetFixtures();
  return [
    prompt('Please check the wide output.'),
    assistant('m1', [text([
      'Here is a wide table and a long line, after `inline code`:',
      '',
      `| ${Array.from({ length: 12 }, (_, i) => `column ${i + 1}`).join(' | ')} |`,
      `|${'---|'.repeat(12)}`,
      `| ${Array.from({ length: 12 }, (_, i) => `value ${i + 1}`).join(' | ')} |`,
      '',
      '```',
      `run --with-a-very-long-flag ${'x'.repeat(300)}`,
      '```',
    ].join('\n'))]),
    // An `afx` message, which Claude Code records as the person's typing.
    user([text(pasted(builderFrame('builder-x', 'architect', 'Phase 2 is ready.')))], { origin: { kind: 'human' } }),
    assistant('m2', [toolUse('t1', 'Bash', { command: `echo ${'long-argument-'.repeat(20)}` })]),
    user([toolResult('t1', 'ok')]),
    assistant('m3', [text('Done.')]),
  ];
}

const oneColumn: Scenario = {
  name: 'SC1.24 one column: every item at the same left edge, three distinct looks meeting 4.5:1',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await driver.open(lookSession());
    const list = await page.locator('.cv-list').boundingBox();
    expect(list).not.toBeNull();
    const boxes = await rows(page).evaluateAll(elements => elements.map(element => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, align: getComputedStyle(element).textAlign };
    }));
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) {
      expect(Math.abs(box.left - list!.x)).toBeLessThanOrEqual(1);
      // None right-aligned: each spans the column, its text starting on the left.
      expect(Math.abs(box.right - (list!.x + list!.width))).toBeLessThanOrEqual(1);
      expect(['start', 'left']).toContain(box.align);
    }

    const prompt = rowsOf(page, 'prompt').first();
    const reply = rowsOf(page, 'text').first();
    const message = rowsOf(page, 'message').first();
    await expect(prompt).toHaveAttribute('aria-label', /^You\b/);
    // The `afx` message recorded as the person's typing has a message's look, not the person's.
    await expect(message).toHaveClass(/\bcv-look-message\b/);
    await expect(message).toHaveAttribute('aria-label', /^Message from builder-x\b/);

    const pageBackground = parseColor(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
    const looks = await Promise.all([prompt, reply, message].map(textColours));
    const backgrounds = looks.map(look => look.background);
    expect(new Set(backgrounds).size).toBe(3);
    // Text in a box of its own (the code block, inline code) is measured on that box's background.
    expect(looks[1].texts.some(text => text.backgrounds.length >= 2)).toBe(true);
    for (const look of looks) {
      for (const { colour, backgrounds } of look.texts) {
        const ratio = contrastRatio(parseColor(colour), backgrounds.map(parseColor), pageBackground);
        expect(ratio, `${colour} on ${backgrounds.join(' over ')}`).toBeGreaterThanOrEqual(4.5);
      }
    }

    await expectNoSidewaysScroll(page);
  },
};

/** The long description in `bashSession`, which wraps when its call is opened. */
const LONG_DESCRIPTION = 'Copy the built site to the staging server and reload its web server, so the new export page is the one served';

/** Issue #2335: Bash calls with a description, a long one and none. Invented text. */
export function bashSession(): ConversationEntry[] {
  resetFixtures();
  const call = (id: string, input: unknown, output: string): ConversationEntry[] => [
    assistant(`m-${id}`, [toolUse(id, 'Bash', input)]),
    user([toolResult(id, output)]),
  ];
  return [
    prompt('Are the export tests passing now, and is the page on staging?'),
    ...call('b1', { command: 'npm test -- export --reporter=dot', description: 'Run the export tests' }, 'PASS 12 tests'),
    ...call('b2', { command: 'git status --short' }, ' M src/export/zip.ts'),
    ...call('b3', { command: 'rsync -az --delete dist/ deploy@staging:/srv/site && ssh deploy@staging "sudo systemctl reload nginx"', description: LONG_DESCRIPTION }, 'sent 1,204 bytes'),
    assistant('m-done', [text('All 12 export tests pass, and staging serves the new page.')]),
  ];
}

const bashHeading: Scenario = {
  name: 'Issue #2335: a Bash call is headed "Bash: <description>", and its command comes only when it is opened',
  viewports: [PHONE, DESKTOP],
  async run(driver) {
    const { page } = driver;
    await driver.open(bashSession());
    const calls = rowsOf(page, 'tool');
    await expect(calls).toHaveCount(3);
    const [described, bare, long] = [calls.nth(0), calls.nth(1), calls.nth(2)];
    const detail = (row: Locator) => toggleOf(row).locator('.cv-line-detail');

    // Closed: the description and nothing of the command; with none, the command's first line.
    await expect(detail(described)).toHaveText('Run the export tests');
    await expect(described).not.toContainText('npm test');
    await expect(described).toHaveAttribute('aria-label', /^Bash: Run the export tests\b/);
    await expect(detail(bare)).toHaveText('git status --short');
    await expect(bare).toHaveAttribute('aria-label', /^Tool call: Bash\b/);
    await expect(detail(long)).toHaveText(LONG_DESCRIPTION);
    await expect(long).not.toContainText('rsync');
    for (const row of [described, bare, long]) await expectOneLine(row);
    // The description is words, in the replies' type; a command is code.
    const family = (row: Locator) => detail(row).evaluate(element => getComputedStyle(element).fontFamily);
    expect(await family(described)).not.toBe(await family(bare));

    // Opened: the same heading, then the command; no Description field.
    for (const row of [described, bare, long]) await toggleOf(row).click();
    await expect(detail(described)).toHaveText('Run the export tests');
    await expect(described.locator('.cv-body .cv-field-label')).toHaveText(['Command', 'Output']);
    await expect(described.locator('.cv-body .cv-pre').first()).toHaveText('npm test -- export --reporter=dot');
    await expect(detail(bare)).toHaveText('git status --short');
    await expect(bare.locator('.cv-body .cv-field-label')).toHaveText(['Command', 'Output']);
    // A long description is shown whole when opened: wrapped, not cut.
    const { height, lineHeight, cut } = await detail(long).evaluate(element => ({
      height: element.getBoundingClientRect().height,
      lineHeight: parseFloat(getComputedStyle(element).lineHeight),
      cut: element.scrollWidth > element.clientWidth,
    }));
    expect(cut).toBe(false);
    if (driver.viewport.touch) expect(height).toBeGreaterThan(lineHeight * 1.5);
    // The chevron stays beside the heading's first line, not halfway down the wrapped lines. Measured by
    // the text drawn, since the label's own box is as tall as the wrapped description beside it.
    const firstLineMiddle = (selector: string) => toggleOf(long).locator(selector).evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const first = range.getClientRects()[0];
      return first.top + first.height / 2;
    });
    expect(Math.abs((await firstLineMiddle('.cv-chevron')) - (await firstLineMiddle('.cv-line-label')))).toBeLessThanOrEqual(2);
    // A one-line heading, opened, sits where it did closed: centred in its line, on a phone its 44 px target.
    const middleOffset = (row: Locator) => toggleOf(row).evaluate(toggle => {
      const box = toggle.getBoundingClientRect();
      const text = toggle.querySelector('.cv-line-detail')!.getBoundingClientRect();
      return { height: box.height, offset: Math.abs((text.top + text.height / 2) - (box.top + box.height / 2)) };
    });
    const [openedDescribed, openedBare] = [await middleOffset(described), await middleOffset(bare)];
    expect(openedDescribed.offset).toBeLessThanOrEqual(2);
    expect(Math.abs(openedDescribed.height - openedBare.height)).toBeLessThanOrEqual(1);
    await expect(long.locator('.cv-body .cv-pre').first()).toContainText('rsync -az --delete dist/');
    await expectNoSidewaysScroll(page);
  },
};

export const itemsScenarios: readonly Scenario[] = [messages, renderers, defaults, oneColumn, bashHeading, ...alsoShowScenarios];
