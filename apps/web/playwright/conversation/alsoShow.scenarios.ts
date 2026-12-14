/**
 * Issue #2258: View options' "Also show", and by default only what the person and the agent say to
 * each other. A first visit shows tool calls, thinking, messages between agents and compaction notes
 * as one quiet "N steps hidden" line per run; each box shows its kinds; a line opens its run in place;
 * "Show earlier", the bottom and "New below" behave as before when most entries are hidden; the live
 * card still shows what is running.
 *
 * The drivers' devices start with every box ticked (the scenarios before these draw every kind), so each
 * scenario here starts by forgetting that choice: a first visit. Entries are invented.
 */

import { expect, type Page } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import {
  assistant,
  builderFrame,
  pasted,
  prompt,
  queue,
  resetFixtures,
  system,
  text,
  thinking,
  toolResult,
  toolUse,
  user,
} from '../../__tests__/conversation/fixtures.js';
import { ALSO_SHOW, alsoShowBox, control, expectNoSidewaysScroll, firstVisit, hiddenRuns, rows, rowsOf, runWords, toggleOf } from './checks.js';
import { DESKTOP, PHONE, type ConversationDriver, type Scenario } from './driver.js';

/** A tool call and its result. */
function call(id: string, name: string, input: unknown, output: string, isError = false): ConversationEntry[] {
  return [assistant(`m-${id}`, [toolUse(id, name, input)]), user([toolResult(id, output, isError)])];
}

/** A busy agent's turn: a continued session, the person's ask, and the work between the agent's words. */
export function busySession(): ConversationEntry[] {
  resetFixtures();
  return [
    system('compact_boundary'),
    user([text('This session is being continued from a previous conversation. Summary: the export work so far.')], { isCompactSummary: true }),
    prompt('The export button times out on big projects. Can you find out why and fix it?'),
    assistant('m1', [thinking], { thinkingDurationMs: 6_200 }),
    assistant('m1', [text('I will look at how the export is built first.')]),
    ...call('t1', 'Grep', { pattern: 'exportProject', path: 'src' }, 'src/export/run.ts\nsrc/export/zip.ts'),
    ...call('t2', 'Read', { file_path: '/repo/src/export/run.ts' }, 'export async function exportProject() {}'),
    ...call('t3', 'Read', { file_path: '/repo/src/export/zip.ts' }, 'export function zipAll() {}'),
    assistant('m2', [thinking], { thinkingDurationMs: 3_100 }),
    assistant('m2', [text('The export reads every file into memory before zipping, which takes longer than the 30 s limit on a big project.\n\nI will stream the files into the zip instead.')]),
    ...call('t4', 'Edit', { file_path: '/repo/src/export/zip.ts', old_string: 'readAll', new_string: 'stream' }, 'Edited'),
    ...call('t5', 'Bash', { command: 'npm test -- export', description: 'Run the export tests' }, 'FAIL 1 test', true),
    ...call('t6', 'Edit', { file_path: '/repo/src/export/run.ts', old_string: '30_000', new_string: '120_000' }, 'Edited'),
    ...call('t7', 'Bash', { command: 'npm test -- export', description: 'Run the export tests' }, 'PASS 12 tests'),
    user([text(pasted(builderFrame('builder-docs', 'architect', 'Heads up: the docs build is red on main.\nNot yours to fix.')))], { origin: { kind: 'human' } }),
    ...call('t8', 'Task', { description: 'Time a big export', prompt: 'Export the 2 GB sample and time it' }, 'The 2 GB sample exports in 41 s.'),
    ...call('t9', 'Bash', { command: 'afx send architect "Export fix ready for review"' }, '[ok] Message delivered to architect (28 bytes)'),
    assistant('m3', [text('Fixed. The export now streams files into the zip, so it never holds the whole project in memory.\n\n- The 2 GB sample exports in 41 s, under the new 120 s limit.\n- The export tests pass.')]),
  ];
}

/** The rows of `busySession` on a first visit, as words: an item's kind, or a hidden run's line. */
const FIRST_VISIT_ROWS = [
  '1 step hidden',
  'prompt',
  '1 step hidden',
  'text',
  '4 steps hidden',
  'text',
  '7 steps hidden',
  'text',
];

const HIDDEN_KINDS = ['tool', 'subagent', 'thought', 'message', 'sent-message', 'compacted'];

/** The rows as words, in order. */
async function rowWords(page: Page): Promise<string[]> {
  return rows(page).evaluateAll(elements => elements.map(element => (element.getAttribute('data-kind') === 'hidden'
    // The line's words, without the closed triangle before them.
    ? [...(element.querySelector('.cv-hidden-run')?.childNodes ?? [])]
      .filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent ?? '').join('').trim()
    : element.getAttribute('data-kind') ?? '')));
}

/** The rows' item ids, in order. */
async function rowIds(page: Page): Promise<string[]> {
  return rows(page).evaluateAll(elements => elements.map(element => element.getAttribute('data-item-id') ?? ''));
}

async function openFirstVisit(driver: ConversationDriver, entries: readonly ConversationEntry[]): Promise<void> {
  await driver.open(entries);
  await firstVisit(driver.page, () => driver.reload());
}

const firstVisitDefaults: Scenario = {
  name: 'Issue #2258: a first visit shows the person\'s lines and the agent\'s words; tool calls, thinking, messages and compaction notes are one quiet line per run, taking no other space',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await openFirstVisit(driver, busySession());
    await expect.poll(() => rowWords(page)).toEqual(FIRST_VISIT_ROWS);
    for (const kind of HIDDEN_KINDS) await expect(rowsOf(page, kind), kind).toHaveCount(0);
    await expect(rowsOf(page, 'text').last()).toContainText('The 2 GB sample exports in 41 s');

    // "Also show": four boxes in this order, none ticked; no Hide messages.
    const group = page.getByRole('group', { name: 'Also show' });
    await alsoShowBox(page, 'Tool calls');
    await expect(group.getByRole('checkbox')).toHaveCount(4);
    for (const [index, name] of ALSO_SHOW.entries()) {
      await expect(group.getByRole('checkbox').nth(index)).toHaveAccessibleName(name);
      await expect(group.getByRole('checkbox').nth(index)).not.toBeChecked();
    }
    await expect(page.getByRole('button', { name: 'Hide messages' })).toHaveCount(0);

    // A hidden run's line is quiet, like a time line, and as tall as one line of it (or a touch target).
    const line = hiddenRuns(page).nth(2);
    const look = await line.locator('button').evaluate(element => ({
      colour: getComputedStyle(element).color,
      size: getComputedStyle(element).fontSize,
      height: element.getBoundingClientRect().height,
    }));
    const muted = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim());
    expect(look.size).toBe('12px');
    expect(look.colour).not.toBe(await rowsOf(page, 'text').first().evaluate(element => getComputedStyle(element).color));
    expect(muted).not.toBe('');
    expect(look.height).toBeLessThanOrEqual(driver.viewport.touch ? 44.5 : 20);
    await expectNoSidewaysScroll(page);
  },
};

const eachBox: Scenario = {
  name: 'Issue #2258: each "Also show" box draws its kinds where they were, closed as before, and is remembered on the device; Expand all works on what is shown',
  async run(driver) {
    const { page } = driver;
    await openFirstVisit(driver, busySession());
    await expect.poll(() => rowWords(page)).toEqual(FIRST_VISIT_ROWS);
    const cases: Array<{ name: (typeof ALSO_SHOW)[number]; kinds: Record<string, number>; rows: string[] }> = [
      {
        name: 'Tool calls',
        kinds: { tool: 7, subagent: 1 },
        rows: ['1 step hidden', 'prompt', '1 step hidden', 'text', 'tool', 'tool', 'tool', '1 step hidden', 'text', 'tool', 'tool', 'tool', 'tool', '1 step hidden', 'subagent', '1 step hidden', 'text'],
      },
      { name: 'Thinking', kinds: { thought: 2 }, rows: ['1 step hidden', 'prompt', 'thought', 'text', '3 steps hidden', 'thought', 'text', '7 steps hidden', 'text'] },
      { name: 'Messages between agents', kinds: { message: 1, 'sent-message': 1 }, rows: ['1 step hidden', 'prompt', '1 step hidden', 'text', '4 steps hidden', 'text', '4 steps hidden', 'message', '1 step hidden', 'sent-message', 'text'] },
      { name: 'Compaction notes', kinds: { compacted: 1 }, rows: ['compacted', 'prompt', '1 step hidden', 'text', '4 steps hidden', 'text', '7 steps hidden', 'text'] },
    ];
    for (const { name, kinds, rows: expected } of cases) {
      const box = await alsoShowBox(page, name);
      await box.check();
      await expect.poll(() => rowWords(page), name).toEqual(expected);
      for (const [kind, count] of Object.entries(kinds)) {
        await expect(rowsOf(page, kind), `${name}: ${kind}`).toHaveCount(count);
        // Drawn closed, one line each, as before the boxes existed.
        for (const toggle of await toggleOf(rowsOf(page, kind)).all()) await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      }
      await box.uncheck();
      await expect.poll(() => rowWords(page), name).toEqual(FIRST_VISIT_ROWS);
    }

    // Expand all opens what is shown; the hidden runs stay one line each.
    await (await alsoShowBox(page, 'Thinking')).check();
    await (await control(page, 'Expand all')).click();
    for (const toggle of await toggleOf(rowsOf(page, 'thought')).all()) await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => runWords(hiddenRuns(page))).toEqual(['1 step hidden', '3 steps hidden', '7 steps hidden']);
    await (await control(page, 'Default')).click();

    // Remembered on this device.
    await driver.reload();
    await expect(await alsoShowBox(page, 'Thinking')).toBeChecked();
    await expect(await alsoShowBox(page, 'Tool calls')).not.toBeChecked();
    await expect(rowsOf(page, 'thought')).toHaveCount(2);
  },
};

const openInPlace: Scenario = {
  name: 'Issue #2258: pressing "7 steps hidden" shows that run in place, closed, with the focus on its first item, until the page reloads; no box changes',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    const { page } = driver;
    await openFirstVisit(driver, busySession());
    await expect.poll(() => rowWords(page)).toEqual(FIRST_VISIT_ROWS);
    const before = await rowIds(page);
    const at = before.findIndex(id => id === 'hidden:tool:t4');
    expect(at).toBeGreaterThan(0);

    const line = hiddenRuns(page).filter({ hasText: '7 steps hidden' });
    if (driver.viewport.touch) await line.locator('button').tap();
    else await line.locator('button').click();
    const opened = ['tool:t4', 'tool:t5', 'tool:t6', 'tool:t7', expect.stringMatching(/^entry:/), 'tool:t8', 'tool:t9'];
    await expect.poll(() => rowIds(page)).toEqual([...before.slice(0, at), ...opened, ...before.slice(at + 1)]);
    await expect.poll(() => rowWords(page)).toEqual([
      ...FIRST_VISIT_ROWS.slice(0, 6), 'tool', 'tool', 'tool', 'tool', 'message', 'subagent', 'sent-message', 'text',
    ]);
    // Closed, one line each, as before the boxes existed.
    for (const kind of ['tool', 'message', 'subagent', 'sent-message']) {
      for (const toggle of await toggleOf(rowsOf(page, kind)).all()) await expect(toggle, kind).toHaveAttribute('aria-expanded', 'false');
    }
    await expect(toggleOf(rowsOf(page, 'tool').first())).toBeFocused();
    await expect(toggleOf(rowsOf(page, 'tool').first())).toBeInViewport();
    // The other runs stay hidden, and no box was ticked.
    await expect.poll(() => runWords(hiddenRuns(page))).toEqual(['1 step hidden', '1 step hidden', '4 steps hidden']);
    for (const name of ALSO_SHOW) await expect(await alsoShowBox(page, name)).not.toBeChecked();

    await driver.reload();
    await expect.poll(() => rowWords(page)).toEqual(FIRST_VISIT_ROWS);
  },
};

const openWithoutControl: Scenario = {
  name: 'Issue #2258: a hidden run with no control of its own (a queued agent message), opened in place, gives its item the focus',
  async run(driver) {
    const { page } = driver;
    resetFixtures();
    await openFirstVisit(driver, [
      prompt('Tidy the README, please.'),
      assistant('q1', [text('Tidied.')]),
      queue('enqueue', builderFrame('builder-q', 'architect', 'Queued for you')),
    ]);
    await expect.poll(() => rowWords(page)).toEqual(['prompt', 'text', '1 step hidden']);
    await hiddenRuns(page).locator('button').click();
    await expect.poll(() => rowWords(page)).toEqual(['prompt', 'text', 'queued']);
    await expect(rowsOf(page, 'queued')).toBeFocused();
  },
};

/** A long session whose two pages before the latest window are tool calls only (window: 300 items). */
function longSession(): ConversationEntry[] {
  resetFixtures();
  const entries: ConversationEntry[] = [prompt('The oldest question'), assistant('old', [text('The oldest words.')])];
  for (let index = 0; index < 620; index += 1) entries.push(...call(`early-${index}`, 'Read', { file_path: `/repo/early/${index}.ts` }, 'ok'));
  for (let round = 0; round < 40; round += 1) {
    entries.push(prompt(`Question ${round}`));
    for (let step = 0; step < 5; step += 1) entries.push(...call(`r${round}-${step}`, 'Bash', { command: `step ${round}.${step}` }, 'ok'));
    entries.push(assistant(`a${round}`, [text(`Answer ${round}.`)]));
  }
  return entries;
}

async function scrollTo(page: Page, where: 'top' | 'bottom' | number): Promise<void> {
  await page.locator('.cv-scroll').evaluate((element, to) => {
    element.scrollTop = to === 'top' ? 0 : to === 'bottom' ? element.scrollHeight : element.scrollTop - to;
  }, where);
  // Two frames, so the view has seen the scroll.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

const earlierAllHidden: Scenario = {
  name: 'Issue #2258: with everything hidden, "Show earlier" pages back through pages that are all hidden to the oldest words, keeping the reader\'s place; the bottom and "New below" behave as before',
  async run(driver) {
    const { page } = driver;
    await openFirstVisit(driver, longSession());
    const earlier = page.getByRole('button', { name: 'Show earlier' });
    const newBelow = page.getByRole('button', { name: 'New below ↓' });
    const answer = (n: number) => rowsOf(page, 'text').filter({ hasText: `Answer ${n}.` });

    // The latest window: its 20 oldest items are calls, one line at the top; the newest answer at the bottom.
    await expect(answer(39)).toBeInViewport();
    await expect.poll(() => runWords(hiddenRuns(page).first())).toEqual(['20 steps hidden']);
    await expect(rowsOf(page, 'prompt').first()).toHaveText(/Question 0/);

    // Two pages back are calls only: each joins the line at the top, the list never empty, and the
    // reader's place kept.
    for (const count of ['320 steps hidden', '620 steps hidden']) {
      await scrollTo(page, 'top');
      const anchor = await rowsOf(page, 'prompt').first().boundingBox();
      await earlier.click();
      await expect.poll(() => runWords(hiddenRuns(page).first())).toEqual([count]);
      await expect.poll(async () => Math.round((await rowsOf(page, 'prompt').first().boundingBox())?.y ?? -1)).toBe(Math.round(anchor!.y));
      await expect(rowsOf(page, 'text')).toHaveCount(40);
    }
    // The page with the oldest words: nothing earlier is offered after it.
    await scrollTo(page, 'top');
    await earlier.click();
    await expect(earlier).toHaveCount(0);
    await scrollTo(page, 'top');
    await expect(rowsOf(page, 'text').first()).toContainText('The oldest words.');
    await expect(rowsOf(page, 'text').first()).toBeInViewport();
    // The 20 minutes of calls between the oldest words and the next question: a time line, measured
    // between the items drawn.
    expect((await rowWords(page)).slice(0, 5)).toEqual(['prompt', 'text', '620 steps hidden', 'time', 'prompt']);

    // At the bottom, the reader stays there as hidden work arrives.
    await scrollTo(page, 'bottom');
    await driver.append(call('late-1', 'Bash', { command: 'late 1' }, 'ok'));
    await expect.poll(() => runWords(hiddenRuns(page).last())).toEqual(['1 step hidden']);
    expect(await page.locator('.cv-scroll').evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(8);
    await expect(newBelow).toHaveCount(0);
    // Scrolled up, the agent's next words arrive below: "New below" as before, and the reader not moved.
    await scrollTo(page, 400);
    const top = await page.locator('.cv-scroll').evaluate(element => element.scrollTop);
    await driver.append([assistant('late-answer', [text('A late answer.')])]);
    await expect(newBelow).toBeVisible();
    expect(await page.locator('.cv-scroll').evaluate(element => element.scrollTop)).toBe(top);
    await newBelow.click();
    await expect(rowsOf(page, 'text').last()).toBeInViewport();
  },
};

const liveWhateverHidden: Scenario = {
  name: 'Issue #2258: with thinking hidden, the live card still shows what is running now',
  async run(driver) {
    const { page } = driver;
    await openFirstVisit(driver, busySession());
    await expect(rowsOf(page, 'thought')).toHaveCount(0);
    await driver.setState({ activity: 'working', since: Date.now() - 4_000, turnStart: Date.now() - 4_000, needsInput: null });
    await driver.startLive({ name: 'thinking-now', events: [{ id: 'k1', mode: 'fallback', activity: 'thinking', elapsedMs: 3_000 }] });
    const card = rowsOf(page, 'live');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Thinking');
    await expect(card).toBeInViewport();
  },
};

export const alsoShowScenarios: readonly Scenario[] = [firstVisitDefaults, eachBox, openInPlace, openWithoutControl, earlierAllHidden, liveWhateverHidden];
