/**
 * Spec 2338: the Attention page's History, end to end: a real Tower serving the built dashboard, a real
 * browser, and a workspace whose `main` is the claude stand-in, as in the requests suites, whose helpers
 * (`requests-suite.ts`) and isolation this suite shares, and with whose suites it runs, one at a time (#2349).
 * Its workspaces are in the temp folder, which the Tower page leaves out: History is on the workspace's own
 * page only.
 *
 * Everything Tower does here goes through Tower's own routes. The file is written by the test, as `main`
 * writes it: the stand-in `main` writes no file. The kept log (Spec 2303) is fed as it is in use: a ruling
 * through the ruling route is kept at once, and anything else once the file has read the same for a second,
 * so the test reads it twice, a second apart, after each change it makes.
 *
 * The workspace: fifty-four items and three old lines in `## Ruled`. History is first opened with nothing
 * ended, and shows the lines alone. Then the oldest item is asked about and answered with a word found
 * nowhere else, and ruled on the page; eighteen are ruled in the file; one more on the page; a request is
 * sent, answered and ended; twenty-seven ruled in the file; three on the page, one of them with a picture
 * and a question; a second request ended; and the file rewritten as `main` closes fifty-two of them, two
 * with no word. That is fifty-four kept topics and three lines: more than fifty.
 *
 * Each width (a phone, with touch, first; then 1280 wide): closed on load, with no count; opened, the fifty
 * newest, a ruled item and a done request side by side; a row opened, its picture loaded and nothing to
 * press in it; the filter finding the oldest topic by its thread's word; the rows narrowing to a title's
 * word, an old line among them as text, and one opened by a tap on its title; no match; more than fifty;
 * cleared. Nothing drops under the box. Nothing scrolls sideways. The pictures for the gate are saved by
 * the run.
 *
 * Run:
 *   TOWER_TEST_PORT=14111 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts spec-2338
 */

import { test, expect } from './tower-auth.js';
import type { APIRequestContext, BrowserContext, Locator, Page } from '@playwright/test';
import type { DecisionHistoryTopic, DecisionsHistoryResponse, DecisionsReadResponse } from '@cluesmith/codev-types';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  answerAsMain,
  DEFAULT_FILE,
  openWorkspaceAttention,
  PHONE,
  screenshot,
  scrollsSideways,
  threadEntries,
  useStandInMain,
  withMain,
  Workspace,
} from './requests-suite.js';

useStandInMain();

const WIDE = { width: 1280, height: 900 };
const ITEMS = 54;
/** The items `main` closes; the two after them stay open. */
const CLOSED = 52;
const YOUR_WORD = '**Your word:** `accept` = go ahead / `rework` = send it back / `hold`';
/** The recorder keeps a file once it has read the same for a second (Spec 2303, `SETTLE_MS`). */
const SETTLE_MS = 1_000;

/** The oldest topic: found by the word in its thread alone, and by the word in its title. */
const OLDEST = { id: 'main-1', title: 'Keep the nightly backup of the photo library?' };
const THREAD_WORD = 'periwinkle';
const TITLE_WORD = 'backup';
/** The topic opened in place: a picture, a question and its answer, and a ruling with a comment. */
const PICTURED = { id: 'main-48', title: 'Use the compact chart on the usage page?', image: 'Usage chart, compact', comment: 'Compact it is; keep the legend.' };
const REQUESTS = {
  first: { text: 'Find out why the nightly build is slow', answer: 'The cache is cold each night; a fix is in review.' },
  second: { text: 'Check how much disk the build cache uses', answer: 'About 40 GB; I trimmed it to 12.' },
};

const SPECIAL_TITLES: Record<number, string> = {
  1: OLDEST.title,
  30: 'Move the backup window to 3 am?',
  48: PICTURED.title,
  49: 'Turn on the audit log for exports?',
  50: 'Drop the old backup disks?',
  51: 'Retire the staging mirror?',
  52: 'Publish the summer roadmap?',
  53: 'Turn on the new sidebar?',
  54: 'Pin the Node version in CI?',
};
const PLAIN_TITLES = ['Merge the fix for issue', 'Ship the notes for build', 'Rename the setting from change', 'Split the test file of change'];

function titleOf(n: number): string {
  return SPECIAL_TITLES[n] ?? `${PLAIN_TITLES[n % PLAIN_TITLES.length]} ${1000 + n}?`;
}

function item(n: number): string {
  const day = String(1 + (n % 28)).padStart(2, '0');
  const body = n === 48 ? `- **Problem:** the usage page's chart is too tall on a phone.\n\n![${PICTURED.image}](decision-assets/main-48-chart.png)\n`
    : `- **Problem:** item ${n} of the History suite.\n- **Recommendation (main):** accept.\n`;
  return `### main-${n} · 2026-11-${day} 9:${String(n % 60).padStart(2, '0')} pm PT · ${titleOf(n)}\n\n${body}\n${YOUR_WORD}\n\n`;
}

/** Old lines of `## Ruled` the log never held: closed before it existed. One has no id. */
const OLD_LINES = [
  '- **old-7** · ruled `accept` 2026-03-02 · the backup rotation stays weekly',
  '- **ops-2** · ruled `split` 2026-02-11 · the e2e suite was split in two',
  '- 2026-01-20: the release checklist moved to the wiki',
];

const FIXTURE = `# Pending owner decisions — all architects (hub: main)

## Open

${Array.from({ length: ITEMS }, (_, i) => item(ITEMS - i)).join('')}## Ruled

${OLD_LINES.join('\n')}
`;

/** `text` with `inserted` under item `id`'s word line, as the tab or `main` writes a ruling. */
function withRulingOn(text: string, id: string, inserted: string): string {
  const heading = text.indexOf(`\n### ${id} · `);
  expect(heading, `item ${id} is in the file`).toBeGreaterThan(-1);
  const anchor = `${YOUR_WORD}\n`;
  const at = text.indexOf(anchor, heading) + anchor.length;
  expect(text.slice(at).startsWith('\n'), `item ${id} has no ruling yet`).toBe(true);
  return text.slice(0, at) + inserted + text.slice(at);
}

/** `text` with items `ids` gone from `## Open`, and their lines at the top of `## Ruled`, as `main` closes them. */
function closedBy(text: string, ids: readonly string[], lineOf: (id: string) => string): string {
  let out = text;
  for (const id of ids) {
    const start = out.indexOf(`### ${id} · `);
    expect(start, `item ${id} is in the file`).toBeGreaterThan(-1);
    const next = out.slice(start + 4).search(/^##/m);
    out = out.slice(0, start) + out.slice(start + 4 + next);
  }
  return out.replace('## Ruled\n\n', `## Ruled\n\n${ids.map(lineOf).join('\n')}\n`);
}

function filePath(ws: Workspace): string {
  return join(ws.root, DEFAULT_FILE);
}

function editFile(ws: Workspace, change: (text: string) => string): void {
  const file = filePath(ws);
  writeFileSync(file, change(readFileSync(file, 'utf8')));
}

/** Tower's read of the file, as the page makes it. */
async function readDecisions(request: APIRequestContext, ws: Workspace): Promise<Extract<DecisionsReadResponse, { ok: true }>> {
  const res = await request.get(`${ws.url}api/decisions`);
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as Extract<DecisionsReadResponse, { ok: true }>;
}

/** Read the file twice a second apart, so the log keeps what it says now. */
async function settle(request: APIRequestContext, ws: Workspace): Promise<void> {
  await readDecisions(request, ws);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS + 100));
  await readDecisions(request, ws);
}

/** History as Tower answers it, for the box's text `q`. */
async function readHistory(request: APIRequestContext, ws: Workspace, q = ''): Promise<{ topics: DecisionHistoryTopic[]; more: boolean }> {
  const res = await request.get(`${ws.url}api/decisions/history${q === '' ? '' : `?q=${encodeURIComponent(q)}`}`);
  expect(res.ok(), await res.text()).toBe(true);
  const body = (await res.json()) as DecisionsHistoryResponse;
  if (!body.ok) throw new Error(`History refused: ${body.message}`);
  return body;
}

/** Rule item `id` through the ruling route, as the owner does on the page. */
async function ruleOnPage(request: APIRequestContext, ws: Workspace, id: string, ruling: { word?: string; comment?: string }): Promise<void> {
  const item = (await readDecisions(request, ws)).document.items.find((it) => it.id === id);
  expect(item, `item ${id} is open`).toBeTruthy();
  const res = await request.post(`${ws.url}api/decisions/rule`, { data: { id, fingerprint: item!.fingerprint, ...ruling } });
  expect(res.ok(), await res.text()).toBe(true);
}

/** Ask `main` about item `id`, and answer as `main`. */
async function askAndAnswer(request: APIRequestContext, ws: Workspace, id: string, question: string, answer: string): Promise<void> {
  const asked = await request.post(`${ws.url}api/decisions/ask`, { data: { id, question, requestId: randomUUID() } });
  expect(asked.ok(), await asked.text()).toBe(true);
  await answerAsMain(request, ws, id, 1, answer);
}

/** Send a request to `main`, answer it as `main`, and end it, as the owner does with Done. */
async function requestAnsweredAndDone(request: APIRequestContext, ws: Workspace, { text, answer }: { text: string; answer: string }): Promise<void> {
  const sent = await request.post(`${ws.url}api/decisions/requests`, { data: { text, requestId: randomUUID() } });
  expect(sent.ok(), await sent.text()).toBe(true);
  const { id } = (await sent.json()) as { id: string };
  await answerAsMain(request, ws, id, 1, answer);
  const done = await request.post(`${ws.url}api/decisions/requests/done`, { data: { id } });
  expect(done.ok(), await done.text()).toBe(true);
}

/** A real PNG, drawn and captured by the browser. */
async function drawPng(context: BrowserContext): Promise<Buffer> {
  const painter = await context.newPage();
  await painter.setContent('<div id="art" style="width:640px;height:220px;background:#1d4ed8;color:#fff;font:600 32px sans-serif;display:flex;align-items:center;justify-content:center">usage, compact</div>');
  const png = await painter.locator('#art').screenshot();
  await painter.close();
  return png;
}

const ids = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `main-${from + i}`);

/**
 * Everything that ends in the workspace, oldest first, through Tower's routes and the file. `main-1` is
 * ruled first, so it is the oldest topic.
 */
async function seed(request: APIRequestContext, ws: Workspace, context: BrowserContext): Promise<void> {
  const assets = join(ws.root, 'codev/state/decision-assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, 'main-48-chart.png'), await drawPng(context));

  await askAndAnswer(request, ws, OLDEST.id, 'Which disk holds the copy?', `The ${THREAD_WORD} drive in the hall cupboard.`);
  await askAndAnswer(request, ws, PICTURED.id, 'Does the compact chart keep its legend?', 'Yes, under the bars.');
  await ruleOnPage(request, ws, OLDEST.id, { word: 'accept' });

  editFile(ws, (text) => ids(2, 19).reduce((out, id) => withRulingOn(out, id, 'accept\n'), text));
  await settle(request, ws);
  await ruleOnPage(request, ws, 'main-20', { word: 'hold' });
  await requestAnsweredAndDone(request, ws, REQUESTS.first);
  editFile(ws, (text) => ids(21, 47).reduce((out, id) => withRulingOn(out, id, 'accept\n'), text));
  await settle(request, ws);
  await ruleOnPage(request, ws, PICTURED.id, { word: 'accept', comment: PICTURED.comment });
  await ruleOnPage(request, ws, 'main-49', { comment: 'Wait until the audit is back.' });
  await ruleOnPage(request, ws, 'main-50', { word: 'rework' });
  await requestAnsweredAndDone(request, ws, REQUESTS.second);

  // `main` moves them to `## Ruled`, two with no word Tower saw.
  editFile(ws, (text) => closedBy(text, ids(1, CLOSED), (id) => (['main-51', 'main-52'].includes(id) ? `- **${id}** · withdrawn by main` : `- **${id}** · ruled · relayed`)));
  await settle(request, ws);
  await expect.poll(async () => (await readHistory(request, ws)).topics.filter((t) => t.type !== 'line').length, {
    message: 'the log keeps fifty kept topics',
    timeout: 10_000,
  }).toBe(50);
}

const group = (page: Page) => page.locator('details.decisions-history');
const summary = (page: Page) => group(page).locator('summary');
const box = (page: Page) => group(page).getByRole('searchbox', { name: 'Search all history' });
const keptRows = (page: Page) => group(page).getByRole('list', { name: 'Topics', exact: true }).locator(':scope > li');
const lineRows = (page: Page) => group(page).getByRole('list', { name: 'Lines of ## Ruled' }).locator(':scope > li');
const rowTitles = (page: Page) => keptRows(page).locator('.decisions-history-title');
const keptRow = (page: Page, title: string) => keptRows(page).filter({ has: page.locator('.decisions-history-title', { hasText: title }) });
const waiting = (page: Page) => page.locator('.decisions-view').getByText(/^\d+ waiting$/);

/** Everything in a History card that could be pressed or typed in, but its thread's fold. */
function controls(card: Locator): Locator {
  return card.locator('button:not(.decisions-thread-fold), [role="button"], textarea, input, select, form, [contenteditable="true"]');
}

/** A topic's name as its row shows it: its title, or its id when the title is empty. */
const nameOf = (topic: DecisionHistoryTopic) => topic.title || topic.id;

test.describe('Spec 2338: the Attention page\'s History', () => {
  test.setTimeout(240_000);

  for (const [width, viewport, touch] of [['a phone', PHONE, true], ['1280 wide', WIDE, false]] as const) {
    test.describe(`on ${width}`, () => {
      test.use({ viewport, isMobile: touch, hasTouch: touch });

      test('closed on load; fifty newest; a row opened read-only; the filter over all of it', async ({ page, request, context }) => {
        // The page scrolls inside its view, so a picture shows the screen: `focus` at its top.
        const shot = async (name: string, focus: Locator) => {
          await focus.evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await screenshot(page, `history-${name}-${viewport.width}`);
        };
        const press = (target: Locator) => (touch ? target.tap() : target.click());
        await withMain(request, { decisionsFile: false, listed: false }, async (ws) => {
          mkdirSync(dirname(filePath(ws)), { recursive: true });
          writeFileSync(filePath(ws), FIXTURE);

          // Nothing has ended yet: History is the file's old lines alone, under their note. Never empty.
          await openWorkspaceAttention(page, ws);
          await expect(waiting(page)).toHaveText(`${ITEMS} waiting`);
          await expect(group(page)).not.toHaveAttribute('open');
          await press(summary(page));
          await expect(lineRows(page)).toHaveCount(OLD_LINES.length, { timeout: 10_000 });
          await expect(keptRows(page)).toHaveCount(0);
          await expect(group(page).getByText('Kept only as their line in the decisions file: nothing more to open.')).toBeVisible();
          await expect(lineRows(page).first()).toContainText('the backup rotation stays weekly');
          await press(summary(page));

          await seed(request, ws, context);
          const all = await readHistory(request, ws);
          expect(all.more).toBe(true);
          expect(all.topics.filter((topic) => topic.type === 'line')).toEqual([]);
          const fifty = all.topics.map(nameOf);

          // Closed on load, with no count; the page's count is what is open.
          await openWorkspaceAttention(page, ws);
          await expect(waiting(page)).toHaveText(`${ITEMS - CLOSED} waiting`);
          await expect(group(page)).not.toHaveAttribute('open');
          await expect(summary(page)).toHaveText(/^History$/);
          expect(await scrollsSideways(page)).toBe(false);
          await shot('closed', summary(page));

          // Opened: the fifty newest kept topics, in Tower's order, and no line, since fifty kept topics come first.
          await press(summary(page));
          await expect(keptRows(page)).toHaveCount(50, { timeout: 10_000 });
          await expect(rowTitles(page)).toHaveText(fifty);
          await expect(lineRows(page)).toHaveCount(0);
          expect(fifty).not.toContain(OLDEST.title);
          await expect(waiting(page)).toHaveText(`${ITEMS - CLOSED} waiting`);
          // Newest first: the two `main` closed with no word, the second request, then the last rulings.
          for (const row of [keptRows(page).nth(0), keptRows(page).nth(1)]) await expect(row.locator('.decisions-history-meta')).toContainText('closed');
          await expect(keptRows(page).nth(2).locator('.decisions-history-title')).toHaveText(REQUESTS.second.text);
          await expect(keptRows(page).nth(2).locator('.decisions-history-meta')).toContainText('done');
          await expect(keptRows(page).nth(3).locator('.decisions-history-title')).toHaveText(titleOf(50));
          await expect(keptRows(page).nth(3).locator('.decisions-history-meta code')).toHaveText('rework');
          // A ruled item and a done request side by side, in time order.
          const first = fifty.indexOf(REQUESTS.first.text);
          expect(ids(21, 47).map((id) => titleOf(Number(id.slice(5))))).toContain(fifty[first - 1]);
          expect(fifty[first + 1]).toBe(titleOf(20));
          await expect(keptRows(page).nth(first).locator('.decisions-history-meta')).toContainText('done');
          await expect(keptRows(page).nth(first + 1).locator('.decisions-history-meta code')).toHaveText('hold');
          expect(await scrollsSideways(page)).toBe(false);
          await shot('opened', summary(page));

          // A row opened in place: the card it had, its picture, its question and answer, its ruling; nothing to press.
          const pictured = keptRow(page, PICTURED.title);
          await press(pictured.getByRole('button', { name: `Show ${PICTURED.title}` }));
          const card = pictured.getByRole('article', { name: PICTURED.title, exact: true });
          await expect(card).toBeVisible({ timeout: 10_000 });
          await expect(pictured.getByRole('button', { name: `Hide ${PICTURED.title}` })).toHaveAttribute('aria-expanded', 'true');
          const image = card.getByRole('img', { name: PICTURED.image });
          await expect.poll(() => image.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)), { message: 'the picture loads', timeout: 10_000 }).toBeGreaterThan(0);
          // The question, then main's answer.
          await expect(threadEntries(card)).toHaveCount(2);
          await expect(threadEntries(card).nth(1)).toContainText('Yes, under the bars.');
          await expect(card.locator('.decisions-history-ending').first()).toContainText(/^Ruled accept · .+ · on the Attention page$/);
          await expect(card.locator('.decisions-history-ruling pre.decisions-ruling-text')).toContainText(PICTURED.comment);
          await expect(card.locator('.decisions-history-closing')).toContainText(`${PICTURED.id} · ruled · relayed`);
          await expect(controls(card)).toHaveCount(0);
          await expect(card.locator('button[aria-pressed]')).toHaveCount(0);
          expect(await scrollsSideways(page)).toBe(false);
          await shot('row-open', pictured);
          await press(pictured.getByRole('button', { name: `Hide ${PICTURED.title}` }));
          await expect(card).toHaveCount(0);

          // The filter: the oldest topic, older than the fifty, by a word only in its thread.
          await box(page).fill(THREAD_WORD);
          await expect(rowTitles(page)).toHaveText([OLDEST.title], { timeout: 10_000 });
          const oldest = keptRow(page, OLDEST.title);
          await press(oldest.getByRole('button', { name: `Show ${OLDEST.title}` }));
          const oldestCard = oldest.getByRole('article', { name: OLDEST.title, exact: true });
          await expect(threadEntries(oldestCard).nth(1)).toContainText(THREAD_WORD, { timeout: 10_000 });
          await expect(controls(oldestCard)).toHaveCount(0);
          expect(await scrollsSideways(page)).toBe(false);
          await shot('filter-older', box(page));
          await press(oldest.getByRole('button', { name: `Hide ${OLDEST.title}` }));
          await expect(oldestCard).toHaveCount(0);

          // A title's word: the rows narrow to the titles that hold it, newest first, then the old line that
          // does, rendered as text under its note. Nothing drops under the box.
          await box(page).fill(TITLE_WORD);
          await expect(rowTitles(page)).toHaveText([titleOf(50), titleOf(30), OLDEST.title], { timeout: 10_000 });
          await expect(lineRows(page)).toHaveCount(1);
          await expect(lineRows(page).locator('strong')).toHaveText('old-7');
          await expect(lineRows(page)).not.toContainText('**');
          await expect(group(page).getByRole('listbox')).toHaveCount(0);
          await expect(group(page).getByRole('option')).toHaveCount(0);
          expect(await scrollsSideways(page)).toBe(false);
          await shot('narrowed', box(page));
          // A tap on a narrowed row's title opens it in place; the list stays narrowed.
          await press(oldest.locator('.decisions-history-title'));
          await expect(oldest).toHaveAttribute('data-expanded', 'true');
          await expect(threadEntries(oldestCard).nth(1)).toContainText(THREAD_WORD, { timeout: 10_000 });
          await expect(box(page)).toHaveValue(TITLE_WORD);
          await expect(rowTitles(page)).toHaveText([titleOf(50), titleOf(30), OLDEST.title]);
          await shot('narrowed-open', oldest);

          // No match says so.
          const nothing = 'zebra quartz';
          await box(page).fill(nothing);
          await expect(group(page).locator('.decisions-history-empty')).toHaveText(`Nothing matches “${nothing}”.`, { timeout: 10_000 });
          await expect(keptRows(page)).toHaveCount(0);
          expect(await scrollsSideways(page)).toBe(false);
          await shot('no-match', box(page));

          // More than fifty match: fifty, and the one line that says so.
          await box(page).fill('main');
          await expect(keptRows(page)).toHaveCount(50, { timeout: 10_000 });
          await expect(group(page).locator('.decisions-history-more')).toHaveText('More match than these fifty: add a word to narrow them.');

          // Cleared: the last fifty again, and nothing more said.
          await box(page).fill('');
          await expect(rowTitles(page)).toHaveText(fifty, { timeout: 10_000 });
          await expect(group(page).locator('.decisions-history-more')).toHaveCount(0);
          expect(await scrollsSideways(page)).toBe(false);
        });
      });
    });
  }
});
