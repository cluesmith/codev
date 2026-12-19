/**
 * Spec 1819: the Decisions tab, end to end — a real Tower serving the built dashboard, a real
 * browser, and a real decisions file on disk.
 *
 * The tab is a view of a workspace's pending-decisions file that writes the owner's word back
 * into it. These tests drive the owner's path (choose, comment, submit; ask a question and
 * get the answer; follow a link; rule from a phone) and the file changing under the tab (main
 * editing it, the file disappearing), and check the bytes on disk after every write. Asking on an
 * item (Spec 2209) goes to a stub architect, never a harness, and the test answers for it.
 *
 * Issue #2431 (answer by choosing), at phone width and then at a desktop's, with Issue #2439's rule that
 * the page chooses no word: a word pressed and a press of the button send it; another word and a press send that one; a press, an Enter, a scroll
 * or a wheel that starts on a word sends nothing; no answer (the page's rule request aborted) shows
 * Read again, which reads and never rules; sending, refused, and the layout's 44 px targets. Its
 * pictures are the tests' attachments, named `NN-<state>-<width>.png`.
 *
 * Isolation — this suite WRITES files, so it must never reach anything real:
 *   - It refuses to run without an explicit TOWER_TEST_PORT, and refuses 4100 (the live Tower);
 *     its config never reuses a server already listening on the port.
 *   - Every workspace is a throwaway `mkdtemp` directory outside the repo, driven through
 *     `/workspace/<base64url(path)>/`, and removed afterwards. Nothing is written under the repo.
 *     One the Tower page must list goes under ~/.agent-farm/test-workspaces, as in the other e2e
 *     files, since Tower leaves a temp directory's workspace off that page.
 *     Tower serves decisions only for a running workspace (Issue #2156), so each one is started
 *     with a plain shell, or a stub architect (no harness), closed before its folder is removed.
 *   - It runs only through `playwright.decisions.config.ts`, which drops the default config's
 *     global setup (that setup activates the repository workspace and starts a shell in it),
 *     and refuses to start a Tower without its own state dir and shellper socket dir.
 *
 * Prerequisites:
 *   - npm run build (dist/ and dashboard-dist/ must exist)
 *   - npx playwright install chromium
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts
 */

import { test, expect } from './tower-auth.js';
import { closeWorkspaceShells, startWorkspace } from './workspace-shells.js';
import { cardType, contrastByKind, type Pairs } from './attention-look.js';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { DecisionsReadResponse } from '@cluesmith/codev-types';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

const TOWER_PORT = process.env.TOWER_TEST_PORT;
if (!TOWER_PORT || TOWER_PORT === '4100') {
  throw new Error(
    'TOWER_TEST_PORT must be set to a throwaway Tower port for the Attention tab suite — it writes ' +
      'files, so it refuses to default to (or run against) 4100, the live Tower. ' +
      'Run it against a throwaway server, e.g. TOWER_TEST_PORT=14100.',
  );
}
const TOWER_URL = `http://localhost:${TOWER_PORT}`;
const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../');
const DEFAULT_FILE = 'codev/state/pending-decisions.md';
const AFX = resolve(import.meta.dirname, '../../../../bin/afx.js');
const STUB_ARCHITECT = resolve(import.meta.dirname, '../helpers/architect-stub.mjs');

const QUESTION = {
  main: 'Merge the onboarding scan fix?',
  ops: 'Raise the e2e timeout to 90 s, or split the suite?',
  web: 'Add a composer tool for the scan?',
};
const YOUR_WORD = {
  main: '**Your word:** `accept` = merge as is / `rework` = send it back / `hold`',
  ops: '**Your word:** `raise` / `split` / `hold`',
  web: '**Your word:** `keep` = keep the skills / `drop` = drop them / `hold`',
};
const LINK_URL = 'https://decisions-e2e.invalid/pull/1819';

const FIXTURE = `# Pending owner decisions — all architects (hub: main)

Rule inline: a letter or one word on an item's **Your word:** line is enough. "approve" = approve AND merge.
Newest first. Only main edits this file; architects send items with \`afx send architect:main "DECISION …"\`.

_Status: 3 open — main-12, ops-3, web-6. Written 9:50 pm (e2e fixture)._

## Open

### main-12 · 2026-10-17 9:38 pm PT · ${QUESTION.main}

- **Problem:** the onboarding scan skipped accounts that connect WhatsApp after onboarding.
- **Fix:** the scan runs whenever a channel is connected.
- **Recommendation (main):** accept.
- **Links:** [the fix](${LINK_URL})

${YOUR_WORD.main}

### ops-3 · 2026-10-17 8:05 pm PT · ${QUESTION.ops}

- **Problem:** the dashboard e2e suite times out on slow runners.
- **Options:** (a) \`raise\` = bump the timeout (b) \`split\` = split the suite
- **Recommendation (ops):** raise.

${YOUR_WORD.ops}

### web-6 · 2026-10-17 7:45 pm PT · ${QUESTION.web}

- **Context:** onboarding wants a new tool for the Daybreak composer.

${YOUR_WORD.web}

## Ruled

- **main-8** · ruled \`accept\` 6:10 pm · relayed 6:12 pm: merged
`;

interface Workspace {
  root: string;
  url: string;
  path(rel: string): string;
}

const workspaces: string[] = [];

/**
 * Where a workspace the Tower page must show goes. Tower leaves every workspace under a temp
 * directory out of its listings and machine reads (`isTempDirectory`), so such a workspace goes
 * where the other e2e files put one: a mkdtemp folder under ~/.agent-farm/test-workspaces.
 */
const LISTED_WORKSPACES = join(homedir(), '.agent-farm', 'test-workspaces');

/**
 * A throwaway workspace holding `files` (workspace-relative path → content), not running: in the OS
 * temp dir, or with `listed` where the Tower page lists it. Either is removed after the suite.
 */
function makeFolder(files: Record<string, string>, listed = false): Workspace {
  if (listed) mkdirSync(LISTED_WORKSPACES, { recursive: true });
  const root = realpathSync(mkdtempSync(join(listed ? LISTED_WORKSPACES : tmpdir(), 'decisions-e2e-')));
  workspaces.push(root);
  if (!relative(REPO_ROOT, root).startsWith('..')) {
    throw new Error(`refusing a test workspace inside the repo: ${root}`);
  }
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return {
    root,
    url: `${TOWER_URL}/workspace/${Buffer.from(root).toString('base64url')}/`,
    path: (rel) => join(root, rel),
  };
}

/** One started with a shell: Tower serves decisions only for a running workspace (Issue #2156). */
async function makeWorkspace(files: Record<string, string>): Promise<Workspace> {
  const ws = makeFolder(files);
  await startWorkspace(ws.url);
  return ws;
}

/** Run `body` in a workspace whose architect, `main`, is a stub: there is someone to ask (Spec 2209). */
async function withArchitect(request: APIRequestContext, body: (ws: Workspace) => Promise<void>, { listed = false, file = FIXTURE } = {}): Promise<void> {
  const ws = makeFolder({
    [DEFAULT_FILE]: file,
    '.codev/config.json': JSON.stringify({ shell: { architect: `${process.execPath} ${STUB_ARCHITECT}` } }),
  }, listed);
  const launched = await request.post(`${TOWER_URL}/api/launch`, { data: { workspacePath: ws.root } });
  expect(await launched.json()).toMatchObject({ success: true });
  try {
    await body(ws);
  } finally {
    await request.post(`${TOWER_URL}/api/stop`, { data: { workspacePath: ws.root } });
  }
}

/** `text` with `inserted` on the lines after `yourWordLine` — exactly what the tab writes. */
function withRuling(text: string, yourWordLine: string, inserted: string): string {
  const anchor = `${yourWordLine}\n`;
  expect(text.split(anchor), `exactly one ${JSON.stringify(yourWordLine)}`).toHaveLength(2);
  return text.replace(anchor, `${anchor}${inserted}`);
}

/** An edit as main makes one: read the file, change it, write it back. */
function editFile(file: string, change: (text: string) => string): string {
  const before = readFileSync(file, 'utf8');
  const after = change(before);
  expect(after, 'the external edit changes the file').not.toBe(before);
  writeFileSync(file, after);
  return after;
}

async function openDecisions(page: Page, ws: Workspace): Promise<void> {
  await page.goto(ws.url);
  const tab = page.getByRole('tab', { name: /Attention/ });
  await expect(tab).toBeVisible({ timeout: 15_000 });
  await tab.click();
  await expect(page.locator('.decisions-view .decisions-card').first()).toBeVisible({ timeout: 10_000 });
}

function card(page: Page, question: string): Locator {
  return page.getByRole('article', { name: question, exact: true });
}

function comment(scope: Locator): Locator {
  return scope.getByRole('textbox', { name: /^Your own answer/ });
}

/**
 * Issue #2439: on a card that takes a word, a question is typed in its one box and sent by
 * `Ask its architect`; the box is empty again once it has gone.
 */
async function askInBox(itemCard: Locator, question: string): Promise<void> {
  await comment(itemCard).fill(question);
  await itemCard.getByRole('button', { name: 'Ask its architect', exact: true }).click();
  await expect(comment(itemCard)).toHaveValue('');
}

/** main-12 as a kind the tab does not know: it takes no word, and so has a question box of its own (Spec 2209 S7). */
const NO_WORD_FIXTURE = FIXTURE.replace(`${QUESTION.main}\n\n`, `${QUESTION.main}\n\n**Kind:** urgent\n\n`);

/** A card's question box, on a card that takes no word. */
function askBox(itemCard: Locator): Locator {
  return itemCard.getByRole('textbox', { name: 'Ask main', exact: true });
}

/** A card's questions and answers, one per entry. */
function threadEntries(scope: Locator): Locator {
  return scope.getByRole('list', { name: 'Questions and answers' }).getByRole('listitem');
}

/** Whether a text box's placeholder fits on one line of the box, in the font the page gave it. */
async function placeholderFitsOneLine(box: Locator): Promise<boolean> {
  return box.evaluate((el) => {
    const textarea = el as HTMLTextAreaElement;
    const style = getComputedStyle(textarea);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = style.font;
    context.letterSpacing = style.letterSpacing;
    const room = textarea.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return context.measureText(textarea.placeholder).width <= room;
  });
}

/** Whether anything on the page is wider than the screen. */
async function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(() => [document.scrollingElement!, document.querySelector('.decisions-content')!].some((el) => el.scrollWidth > el.clientWidth));
}

/** The labels of the right-pane tabs, in strip order. */
function contentTabLabels(page: Page): Locator {
  return page.getByRole('tablist', { name: 'Content tabs' }).locator('.tab-label');
}

/** The text a card shows as written under its Your-word line. */
function rulingText(scope: Locator): Locator {
  return scope.locator('pre.decisions-ruling-text');
}

async function screenshot(page: Page, name: string): Promise<void> {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await test.info().attach(name, { path, contentType: 'image/png' });
}

// Belt and braces for "nothing is written under the repo": the repo's own decisions file, if
// it has one, is byte-identical after the suite.
const repoDecisionsFile = join(REPO_ROOT, DEFAULT_FILE);
let repoDecisionsBefore: string | null = null;

test.beforeAll(() => {
  repoDecisionsBefore = existsSync(repoDecisionsFile) ? readFileSync(repoDecisionsFile, 'utf8') : null;
});

test.afterAll(async () => {
  // Issue #2156: the shells that made each workspace running go first, then the folders.
  await closeWorkspaceShells();
  for (const dir of workspaces) rmSync(dir, { recursive: true, force: true });
  expect(existsSync(repoDecisionsFile) ? readFileSync(repoDecisionsFile, 'utf8') : null).toBe(repoDecisionsBefore);
});

test.describe('Spec 1819: Attention tab (the Decisions tab before Spec 2209)', () => {
  test('choose an option, comment, submit: the file holds exactly the inserted lines', async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    const file = ws.path(DEFAULT_FILE);
    await openDecisions(page, ws);

    const main = card(page, QUESTION.main);
    await expect(main.locator('button[aria-pressed]')).toHaveCount(3);
    // Issue #2431: a word is named by itself and its Recommended tag, and described by its meaning.
    await expect(main.getByRole('button', { name: 'accept Recommended', exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'accept Recommended', exact: true })).toHaveAccessibleDescription('merge as is');
    // Issue #2439: the page chooses no word, not even the recommended one, and the button says what it needs.
    await expect(main.getByRole('button', { pressed: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Choose a word or type your answer', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await expect(main.getByRole('button', { name: 'Clear choice' })).toHaveCount(0);
    // ops-3's Your-word line has bare words; each option reads with its meaning from the body's Options.
    const ops = card(page, QUESTION.ops);
    for (const [name, meaning] of [['raise Recommended', 'bump the timeout'], ['split', 'split the suite'], ['hold', '']]) {
      await expect(ops.getByRole('button', { name, exact: true })).toBeVisible();
      await expect(ops.getByRole('button', { name, exact: true })).toHaveAccessibleDescription(meaning);
    }

    const text = "accept but don't add the limit on additional tests. That could easily backfire.";
    await main.getByRole('button', { name: /^accept/ }).click();
    await comment(main).fill(text);
    const before = readFileSync(file, 'utf8');
    await main.getByRole('button', { name: /^Send “/ }).click();

    await expect(rulingText(main)).toHaveText(`accept\n\n${text}`);
    expect(readFileSync(file, 'utf8')).toBe(withRuling(before, YOUR_WORD.main, `accept\n\n${text}\n`));
    // Ruled: the card is read-only now.
    await expect(main.locator('button[aria-pressed]')).toHaveCount(0);
    await expect(comment(main)).toHaveCount(0);
    await screenshot(page, 'decisions-desktop');
  });

  test('an external write re-renders the tab and keeps a draft typed in another card', async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    const file = ws.path(DEFAULT_FILE);
    await openDecisions(page, ws);

    const ops = card(page, QUESTION.ops);
    const draft = 'split it; the timeout only hides the slow tests.';
    await ops.getByRole('button', { name: /^split/ }).click();
    await comment(ops).fill(draft);

    const note = "Main's note: the fix ships behind a flag.";
    editFile(file, (text) => text.replace('- **Recommendation (main):** accept.', `- **Recommendation (main):** accept. ${note}`));
    await expect(card(page, QUESTION.main)).toContainText(note, { timeout: 10_000 });

    await expect(ops.getByRole('button', { name: /^split/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(comment(ops)).toHaveValue(draft);
  });

  test('question round-trip: the answer comes back as a thread and the card takes a word', async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    const file = ws.path(DEFAULT_FILE);
    await openDecisions(page, ws);

    const web = card(page, QUESTION.web);
    const question = "why a new tool? Don't we have existing tools?";
    // Issue #2439: the owner's own words alone, with no word chosen.
    await comment(web).fill(question);
    const beforeQuestion = readFileSync(file, 'utf8');
    await web.getByRole('button', { name: 'Send my own answer', exact: true }).click();
    await expect(rulingText(web)).toHaveText(question);
    expect(readFileSync(file, 'utf8')).toBe(withRuling(beforeQuestion, YOUR_WORD.web, `${question}\n`));
    await expect(comment(web)).toHaveCount(0);

    // As main answers: the question leaves the Your-word line, the pair goes above it.
    editFile(file, (text) =>
      text
        .replace(`${YOUR_WORD.web}\n${question}\n`, `${YOUR_WORD.web}\n`)
        .replace(
          '- **Context:** onboarding wants a new tool for the Daybreak composer.\n',
          '- **Context:** onboarding wants a new tool for the Daybreak composer.\n' +
            `- **You asked (10:20 pm):** "${question}"\n` +
            "- **Web's answer (10:22 pm):** The Daybreak composer does not get the chat tool set.\n",
        ),
    );

    const thread = web.getByRole('list', { name: 'Questions and answers' });
    await expect(thread).toBeVisible({ timeout: 10_000 });
    await expect(thread.getByRole('listitem')).toHaveCount(2);
    await expect(thread.getByRole('listitem').nth(0)).toContainText(question);
    await expect(thread.getByRole('listitem').nth(1)).toContainText('does not get the chat tool set');
    await expect(rulingText(web)).toHaveCount(0);

    await web.getByRole('button', { name: /^keep/ }).click();
    const beforeWord = readFileSync(file, 'utf8');
    await web.getByRole('button', { name: /^Send “/ }).click();
    await expect(rulingText(web)).toHaveText('keep');
    expect(readFileSync(file, 'utf8')).toBe(withRuling(beforeWord, YOUR_WORD.web, 'keep\n'));
  });

  for (const [width, viewport] of [['a phone', { width: 390, height: 844 }], ['a desktop', { width: 1440, height: 900 }]] as const) {
    test(`on ${width}: ask twice, see both answered out of order beside a half-typed ruling, and rule (Spec 2209 S1, S3, S4)`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const answer = async (number: number, text: string) => {
          const res = await request.post(`${ws.url}api/decisions/answer`, { data: { id: 'main-12', number, answer: text, from: 'main' } });
          expect(res.ok(), await res.text()).toBe(true);
        };
        await openDecisions(page, ws);
        await page.evaluate(() => { (window as { loadedOnce?: boolean }).loadedOnce = true; });

        const main = card(page, QUESTION.main);
        const draft = 'send it back with a test.';
        // Issue #2439: the word chosen stays chosen while the one box's text goes as a question.
        await main.getByRole('button', { name: /^rework/ }).click();
        for (const question of ['What did the scan miss?', 'Can it wait a day?']) {
          await askInBox(main, question);
          await expect(threadEntries(main).filter({ hasText: question })).toBeVisible();
        }
        await comment(main).fill(draft);
        await expect(threadEntries(main)).toHaveCount(2);
        // The stub draws no prompt the inbox knows, so it holds the message, and the card says so.
        for (const entry of await threadEntries(main).all()) await expect(entry).toContainText(/Sending to main…|Not yet with main: /);

        await answer(2, 'Not safely.');
        await expect(threadEntries(main)).toContainText(['What did the scan miss?', 'Can it wait a day?', 'Not safely.'], { timeout: 10_000 });
        await expect(threadEntries(main).nth(1)).not.toContainText('main');
        await expect(threadEntries(main).nth(0)).toContainText('main');
        await answer(1, 'Accounts connected **later**.');
        await expect(threadEntries(main)).toContainText(
          ['What did the scan miss?', 'Accounts connected later.', 'Can it wait a day?', 'Not safely.'], { timeout: 10_000 },
        );
        await expect(main.locator('.decisions-thread-awaiting')).toHaveCount(0);
        expect(await scrollsSideways(page)).toBe(false);
        await screenshot(page, `decisions-answered-${viewport.width}`);

        // The ruling is as it was left, nothing was reloaded, and the file holds the word and no more.
        expect(await page.evaluate(() => (window as { loadedOnce?: boolean }).loadedOnce)).toBe(true);
        await expect(main.getByRole('button', { name: /^rework/ })).toHaveAttribute('aria-pressed', 'true');
        await expect(comment(main)).toHaveValue(draft);
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        await main.getByRole('button', { name: /^Send “/ }).click();
        await expect(rulingText(main)).toHaveText(`rework\n\n${draft}`);
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, `rework\n\n${draft}\n`));
        await expect(main.getByRole('textbox')).toHaveCount(0);
        await expect(threadEntries(main)).toHaveCount(4);
      });
    });
  }

  for (const [width, viewport] of [['a phone', { width: 390, height: 844 }], ['a desktop', { width: 1440, height: 900 }]] as const) {
    test(`on ${width}: an answer given again shows the first struck through as Superseded, the second as the answer (Issue #2248)`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      await withArchitect(request, async (ws) => {
        const answer = async (number: number, text: string) => {
          const res = await request.post(`${ws.url}api/decisions/answer`, { data: { id: 'main-12', number, answer: text, from: 'main' } });
          expect(res.ok(), await res.text()).toBe(true);
        };
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        for (const question of ['How many accounts did the scan miss?', 'Can it wait a day?']) {
          await askInBox(main, question);
          await expect(threadEntries(main).filter({ hasText: question })).toBeVisible();
        }

        await answer(1, 'It missed 40 accounts.');
        await answer(2, 'Not safely.');
        // Issue #2268: the first exchange is answered and holds neither the last question nor the
        // newest answer, so it folds behind one line; opened, it stands where it was.
        const earlier = main.getByRole('button', { name: '2 earlier questions and answers' });
        await expect(earlier).toHaveAttribute('aria-expanded', 'false', { timeout: 10_000 });
        await expect(threadEntries(main)).toHaveCount(2);
        await earlier.click();
        await expect(threadEntries(main)).toHaveCount(4);
        // One answer to a question: as it always was.
        await expect(main.locator('.decisions-thread-superseded')).toHaveCount(0);
        await expect(main.getByText('Superseded', { exact: true })).toHaveCount(0);

        await answer(1, 'It missed 400 accounts: the first count left out the accounts connected later.');
        // The thread stays open as the new answer arrives. Q1 now holds the newest answer, so only the
        // answer it replaced folds; folded, it is not in the page.
        const fold = main.getByRole('button', { name: '1 earlier answer' });
        await expect(fold).toHaveAttribute('aria-expanded', 'true', { timeout: 10_000 });
        await expect(threadEntries(main)).toHaveCount(5);
        await fold.click();
        await expect(threadEntries(main)).toHaveCount(4);
        await expect(main.getByText('It missed 40 accounts.', { exact: true })).toHaveCount(0);
        await fold.click();
        await expect(threadEntries(main)).toHaveCount(5);
        const [, first, second, , other] = await threadEntries(main).all();
        await expect(first).toHaveClass(/decisions-thread-superseded/);
        await expect(first.locator('.decisions-thread-label')).toContainText('Superseded');
        await expect(first).toContainText('It missed 40 accounts.');
        expect(await first.locator('.decisions-markdown').evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('line-through');
        // Issue #2443: dimmed by the quiet text colour, not by opacity, so it stays at the text floor.
        expect(await first.locator('.decisions-markdown').evaluate((el) => getComputedStyle(el).color)).toBe((await pageColours(first)).quiet);
        expect(Number(await first.evaluate((el) => getComputedStyle(el).opacity))).toBe(1);
        expect(await first.locator('.decisions-thread-label').evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('none');
        for (const current of [second, other]) {
          await expect(current).not.toHaveClass(/decisions-thread-superseded/);
          await expect(current).not.toContainText('Superseded');
        }
        await expect(second).toContainText('It missed 400 accounts');
        expect(await scrollsSideways(page)).toBe(false);
        await main.scrollIntoViewIfNeeded();
        await screenshot(page, `decisions-superseded-${viewport.width}`);

        // The Tower page's Attention list opens the same card, with the same mark.
        await page.goto(`${TOWER_URL}/`);
        const attention = page.getByRole('tab', { name: /^Attention\b/ });
        await attention.click();
        await expect(attention).toHaveAttribute('aria-selected', 'true');
        const ref = `${basename(ws.root)} › main-12`;
        const row = page.locator('#machine-tab-panel-decisions li.codev-machine-decision').filter({ has: foldOf(page, ref) });
        await row.getByRole('button', { name: `Show ${ref}` }).click();
        const towerCard = row.getByRole('article', { name: QUESTION.main, exact: true });
        await towerCard.getByRole('button', { name: '1 earlier answer' }).click({ timeout: 10_000 });
        await expect(threadEntries(towerCard)).toHaveCount(5);
        await expect(threadEntries(towerCard).nth(1)).toHaveClass(/decisions-thread-superseded/);
        await expect(threadEntries(towerCard).nth(1).locator('.decisions-thread-label')).toContainText('Superseded');
        await expect(threadEntries(towerCard).nth(2)).not.toHaveClass(/decisions-thread-superseded/);
        expect(await page.evaluate(() => document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth)).toBe(false);
        await threadEntries(towerCard).nth(0).scrollIntoViewIfNeeded();
        await screenshot(page, `tower-superseded-${viewport.width}`);
        expect(readFileSync(ws.path(DEFAULT_FILE), 'utf8')).toBe(FIXTURE);
      }, { listed: true });
    });
  }

  test('one item of each kind sits under its kind\'s heading with its label, and takes its word (Spec 2209 S5)', async ({ page }) => {
    const KINDS = [
      { id: 'ops-7', kind: 'operational', line: 'Operational', group: 'Operational', question: 'The nightly backup has failed twice', label: 'Your word',
        words: '**Your word:** `retry` = run it again now / `wait` = leave it until tonight', word: /^retry/, written: 'retry' },
      { id: 'web-8', kind: 'task', line: 'Task', group: 'Tasks', question: 'Sign in to the forge on the Mac', label: 'When it is done',
        words: '**Your word:** `done` = you are signed in / `cannot` = say why in the comment', word: /^done/, written: 'done' },
      { id: 'main-13', kind: 'decision', line: 'Decision', group: 'Decisions', question: 'Merge the cache fix?', label: 'Your word',
        words: '**Your word:** `approve` = merge it / `hold` = not yet', word: /^approve/, written: 'approve' },
      { id: 'web-9', kind: 'information', line: 'For your information', group: 'Information', question: 'The cache results are in', label: 'When you have read it',
        words: '**Your word:** `seen` = close it', word: /^seen/, written: 'seen' },
    ] as const;
    const text = `# Pending owner decisions\n\n_Zone: UTC_\n\n## Open\n\n${KINDS.map((k) =>
      `### ${k.id} · 2026-12-11 16:40 UTC · ${k.question}\n\n**Kind:** ${k.kind}\n\n- **Impact:** what the owner sees.\n\n${k.words}\n`).join('\n')}\n## Ruled\n`;
    const ws = await makeWorkspace({ [DEFAULT_FILE]: text });
    const file = ws.path(DEFAULT_FILE);
    await openDecisions(page, ws);
    let expected = text;
    for (const k of KINDS) {
      const itemCard = card(page, k.question);
      await expect(page.getByRole('group', { name: k.group, exact: true }).getByRole('article', { name: k.question })).toBeVisible();
      // Issue #2443: the card says its kind at its head too.
      await expect(itemCard.locator('.decisions-card-kind')).toHaveText(k.line);
      await expect(itemCard.getByRole('group', { name: k.label })).toBeVisible();
      await expect(itemCard.getByText('Recommended')).toHaveCount(k.kind === 'task' || k.kind === 'information' ? 0 : 1);
      await expect(itemCard.getByText('Do not type a password or key here.')).toHaveCount(k.kind === 'task' ? 1 : 0);
      // Issue #2439: no kind's word is chosen by the page, not information's one word nor a recommended one.
      await expect(itemCard.getByRole('button', { pressed: true })).toHaveCount(0);
      await itemCard.getByRole('button', { name: k.word }).click();
      await itemCard.getByRole('button', { name: `Send “${k.written}”`, exact: true }).click();
      await expect(rulingText(itemCard)).toHaveText(k.written);
      expected = withRuling(expected, k.words, `${k.written}\n`);
      expect(readFileSync(file, 'utf8')).toBe(expected);
    }
  });

  test('an item of a kind the tab does not know says so, and takes no word (Spec 2209 S7)', async ({ page }) => {
    const text = NO_WORD_FIXTURE;
    const ws = await makeWorkspace({ [DEFAULT_FILE]: text });
    await openDecisions(page, ws);
    const main = card(page, QUESTION.main);
    await expect(page.getByRole('group', { name: 'Unknown kind', exact: true }).getByRole('article', { name: QUESTION.main })).toBeVisible();
    await expect(main.getByRole('note').filter({ hasText: 'is not one the tab knows' })).toContainText('urgent');
    await expect(main.locator('button[aria-pressed]')).toHaveCount(0);
    await expect(main.getByRole('button', { name: /^(Send|Choose a word|Type your answer)/ })).toHaveCount(0);
    expect(readFileSync(ws.path(DEFAULT_FILE), 'utf8')).toBe(text);
  });

  test('a connection dropped while asking: the question stays in its box, and asking again records it once (Spec 2209, Issue #2439)', async ({ page, request }) => {
    await withArchitect(request, async (ws) => {
      await openDecisions(page, ws);
      const main = card(page, QUESTION.main);
      const box = comment(main);
      const ask = main.getByRole('button', { name: 'Ask its architect', exact: true });
      const question = 'Was it recorded?';
      // Tower records the question, and its answer to the page is lost.
      await page.route('**/api/decisions/ask', async (route) => {
        await route.fetch();
        await route.abort();
      }, { times: 1 });
      await box.fill(question);
      await ask.click();
      await expect(main.getByRole('alert')).toContainText('Could not reach Tower');
      await expect(box).toHaveValue(question);
      await expect(box).toBeFocused();

      await ask.click();
      await expect(box).toHaveValue('');
      await expect(box).toBeFocused();
      await expect(main.getByRole('alert')).toHaveCount(0);
      await expect(threadEntries(main)).toHaveCount(1);
      const read = await (await request.get(`${ws.url}api/decisions`)).json() as Extract<DecisionsReadResponse, { ok: true }>;
      expect(read.document.items.find((item) => item.id === 'main-12')!.qa).toMatchObject([{ kind: 'asked', number: 1, markdown: question }]);
    });
  });

  test('on a phone, the Ask box of a card that takes no word is one row when empty and grows as the owner types (Spec 2209)', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await withArchitect(request, async (ws) => {
      writeFileSync(ws.path(DEFAULT_FILE), NO_WORD_FIXTURE);
      await openDecisions(page, ws);
      const main = card(page, QUESTION.main);
      const box = askBox(main);
      await expect(box).toBeVisible();
      const height = () => box.evaluate((el) => el.getBoundingClientRect().height);
      const lineHeight = await box.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2);
      const empty = await height();
      // The whole placeholder shows, never cut off, and where it fits on one line (this machine's
      // fonts decide) the box is one line and its padding and borders.
      expect(await box.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      if (await placeholderFitsOneLine(box)) expect(empty).toBeLessThan(1.5 * lineHeight + 16);

      await box.fill('One.\nTwo.\nThree.\nFour.');
      const typed = await height();
      // Four lines: more than one row over the empty box, which is the hint's one row, or two where
      // this machine's font wraps it.
      expect(typed).toBeGreaterThan(empty + lineHeight);
      expect(await box.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
      await expect(main.getByRole('button', { name: 'Ask', exact: true })).toBeVisible();

      await box.fill('');
      expect(await height()).toBe(empty);
    });
  });

  test('on a phone, an empty Ask box whose hint wraps grows to show it whole (Spec 2209)', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await withArchitect(request, async (ws) => {
      writeFileSync(ws.path(DEFAULT_FILE), NO_WORD_FIXTURE);
      await openDecisions(page, ws);
      const box = askBox(card(page, QUESTION.main));
      await expect(box).toBeVisible();
      // Wider letters than any phone's, standing in for a font that wraps the hint (Linux CI's
      // does). The box is measured again when the window's width changes.
      await page.addStyleTag({ content: '.decisions-ask-box { letter-spacing: 4px; }' });
      await page.setViewportSize({ width: 391, height: 844 });
      expect(await placeholderFitsOneLine(box)).toBe(false);
      const lineHeight = await box.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2);
      await expect.poll(() => box.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      expect(await box.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(1.5 * lineHeight);
    });
  });

  test('where no architect is registered, a card says there is nobody to ask (Spec 2209)', async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    await openDecisions(page, ws);
    const main = card(page, QUESTION.main);
    await expect(main).toContainText('main is not an architect in this workspace, so there is nobody to ask.');
    await expect(main.getByRole('button', { name: /^Ask/ })).toHaveCount(0);
    await expect(main.getByRole('textbox')).toHaveCount(1);
    await expect(comment(main)).toHaveAttribute('placeholder', 'Your own answer, or a note');
  });

  test('a link opens a new page and leaves the dashboard where it was', async ({ page, context }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    // The linked page is served here, so the test needs no network.
    await context.route((url) => url.href === LINK_URL, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<title>linked page</title>' }),
    );
    await openDecisions(page, ws);
    const dashboardUrl = page.url();

    const [opened] = await Promise.all([
      context.waitForEvent('page'),
      card(page, QUESTION.main).getByRole('link', { name: 'the fix' }).click(),
    ]);
    await opened.waitForURL(LINK_URL);
    expect(page.url()).toBe(dashboardUrl);
    await expect(page.getByRole('tab', { name: /Attention/ })).toHaveAttribute('aria-selected', 'true');
  });

  test('a held draft has a compact Show it control on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    await openDecisions(page, ws);
    const ops = card(page, QUESTION.ops);
    await comment(ops).fill('Keep this draft.');
    editFile(ws.path(DEFAULT_FILE), (source) => withRuling(source, YOUR_WORD.ops, 'split\n'));

    const show = ops.getByRole('button', { name: 'Show it' });
    await expect(show).toBeVisible({ timeout: 10_000 });
    expect((await show.boundingBox())!.height).toBeLessThan(44);
    const held = page.getByRole('article', { name: 'Held draft for ops-3' });
    await expect(held.locator('pre')).toHaveText('Keep this draft.');
    await show.click();
    await expect(held).toBeInViewport();
  });

  test('the file deleted while the tab is open: not-found, and the unsent draft is held', async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    await openDecisions(page, ws);

    const ops = card(page, QUESTION.ops);
    await ops.getByRole('button', { name: /^split/ }).click();
    await comment(ops).fill('split it.');
    rmSync(ws.path(DEFAULT_FILE));

    await expect(page.getByRole('status').filter({ hasText: `There is no decisions file at ${DEFAULT_FILE}.` }))
      .toBeVisible({ timeout: 10_000 });
    const held = page.getByRole('article', { name: 'Held draft for ops-3' });
    await expect(held).toBeVisible();
    await expect(held.getByRole('note')).toHaveText('The decisions file is gone, so this draft was not sent.');
    await expect(held.locator('pre')).toHaveText('split\n\nsplit it.');
    await expect(page.getByRole('tab', { name: /Attention/ })).toBeVisible();
  });

  test('a file tab open on the decisions file follows a ruling written by rename', async ({ page, request }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    const created = await request.post(`${ws.url}api/tabs/file`, { data: { path: DEFAULT_FILE } });
    expect(created.ok()).toBe(true);

    await page.goto(ws.url);
    // The viewer takes its first mtime reading a second after it loads, as its baseline; a write
    // before that reading would be the baseline itself. Write only once it has been taken.
    const baseline = page.waitForResponse((res) => /\/api\/annotate\/[^/]+\/api\/mtime$/.test(res.url()));
    await page.getByRole('tab', { name: /pending-decisions\.md/ }).click();
    const viewer = page.frameLocator('iframe[src*="api/annotate/"]');
    await expect(viewer.getByText(QUESTION.ops).first()).toBeVisible({ timeout: 15_000 });
    await baseline;

    // A ruling through the route the tab uses replaces the file by renaming a new one over it.
    const read = await request.get(`${ws.url}api/decisions`);
    const ops = (await read.json()).document.items.find((item: { id: string }) => item.id === 'ops-3');
    const text = 'split it; the open file tab should follow.';
    const ruled = await request.post(`${ws.url}api/decisions/rule`, {
      data: { id: 'ops-3', fingerprint: ops.fingerprint, word: 'split', comment: text },
    });
    expect(ruled.ok()).toBe(true);

    await expect(viewer.getByText(text).first()).toBeVisible({ timeout: 10_000 });
  });

  test('dashboard.decisionsFile points the tab at another file', async ({ page }) => {
    const configured = 'notes/owner-decisions.md';
    const ws = await makeWorkspace({
      '.codev/config.json': JSON.stringify({ dashboard: { decisionsFile: configured } }, null, 2),
      [configured]: FIXTURE,
    });
    const file = ws.path(configured);
    await openDecisions(page, ws);

    await expect(page.locator('.decisions-path')).toHaveText(configured);
    const main = card(page, QUESTION.main);
    await main.getByRole('button', { name: /^rework/ }).click();
    const before = readFileSync(file, 'utf8');
    await main.getByRole('button', { name: /^Send “/ }).click();
    await expect(rulingText(main)).toHaveText('rework');
    expect(readFileSync(file, 'utf8')).toBe(withRuling(before, YOUR_WORD.main, 'rework\n'));
    expect(existsSync(ws.path(DEFAULT_FILE))).toBe(false);
  });

  test('a workspace without the file has no Attention tab', async ({ page, request }) => {
    const ws = await makeWorkspace({ 'README.md': '# no decisions here\n' });
    const state = await request.get(`${ws.url}api/state`);
    expect(state.ok()).toBe(true);
    expect((await state.json()).decisionsEnabled).toBe(false);

    await page.goto(ws.url);
    // The title comes from /api/state, so the tab list has been built from it by then. It is
    // "<workspace> on <tower name> overview" on a Tower registered with a cloud name.
    await expect(page).toHaveTitle(new RegExp(`^${basename(ws.root)}( on .+)? overview$`), { timeout: 15_000 });
    await expect(page.getByRole('tab', { name: 'Work' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Attention/ })).toHaveCount(0);
    // The shell that started the workspace (Issue #2156) is a tab of its own, last.
    await expect(contentTabLabels(page)).toHaveText(['Work', 'Analytics', 'Shell 1']);
  });

  test('the Attention tab sits second, right after Work, ahead of Analytics and People (#1861, #2060)', async ({ page }) => {
    const member = (name: string) => `---\nname: ${name}\ngithub: ${name.toLowerCase()}\n---\n`;
    const ws = await makeWorkspace({
      [DEFAULT_FILE]: FIXTURE,
      'codev/team/people/ada.md': member('Ada'),
      'codev/team/people/grace.md': member('Grace'),
    });
    await page.goto(ws.url);
    await expect(page.getByRole('tab', { name: /Attention/ })).toBeVisible({ timeout: 15_000 });
    // The shell that started the workspace (Issue #2156) is a tab of its own, last.
    await expect(contentTabLabels(page)).toHaveText(['Work', 'Attention', 'Analytics', 'People', 'Shell 1']);
    await screenshot(page, 'decisions-tab-order');
  });

  test('afx attention init turns the tab on in an open dashboard, without a reload (#1840)', async ({ page }) => {
    const ws = await makeWorkspace({ 'codev/README.md': '# a workspace that has not used decisions\n' });
    await page.goto(ws.url);
    await expect(page.getByRole('tab', { name: 'Work' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('tab', { name: /Attention/ })).toHaveCount(0);
    await page.evaluate(() => { (window as { loadedOnce?: boolean }).loadedOnce = true; });

    const out = execFileSync(process.execPath, [AFX, 'attention', 'init'], { cwd: ws.root, encoding: 'utf8' });
    expect(out).toContain(`Created ${DEFAULT_FILE}`);
    expect(out).toContain('Tell your main architect: "Route everything that needs my attention through the decisions file: decisions, tasks, things to see and problems."');

    const tab = page.getByRole('tab', { name: /Attention/ });
    await expect(tab).toBeVisible({ timeout: 10_000 });
    expect(await page.evaluate(() => (window as { loadedOnce?: boolean }).loadedOnce)).toBe(true);
    await tab.click();
    await expect(page.locator('.decisions-path')).toHaveText(DEFAULT_FILE);
    await screenshot(page, 'decisions-init-tab');
  });
});

test.describe('Issue #1836: time-only and missing stamps carry no warning', () => {
  const STAMPS = `# Pending owner decisions — all architects (hub: main)

_Status: 3 open — main-14, main-13, main-12. Written 6:40 pm._
_Zone: PT_

## Open

### main-14 · 6:30 pm · Ship the release tonight?

**Your word:** \`ship\` / \`hold\`

### main-13 · File the flaky test as a bug?

**Your word:** \`file\` / \`hold\`

### main-12 · 2026-10-17 9:38 pm PT · ${QUESTION.main}

**Your word:** \`accept\` / \`hold\`

## Ruled
`;

  test("a file zone converts a bare time to a time alone; a heading without a stamp keeps its question", async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: STAMPS });
    await openDecisions(page, ws);

    const timeOnly = card(page, 'Ship the release tonight?').locator('time.decisions-stamp');
    await expect(timeOnly).toHaveAttribute('title', '6:30 pm');
    await expect(timeOnly).toHaveText(/\d:\d{2}/);
    await expect(timeOnly).not.toHaveText(/2026|Oct/);
    await expect(card(page, 'File the flaky test as a bug?').locator('.decisions-stamp')).toHaveCount(0);
    await expect(card(page, QUESTION.main).locator('time.decisions-stamp')).toHaveText(/2026/);
    await expect(page.locator('.decisions-view')).not.toContainText('Not converted');
    await screenshot(page, 'decisions-stamps-zoned');
  });

  test('without a file zone a bare time is shown as written; only an ambiguous zone still warns', async ({ page }) => {
    const ist = '### main-11 · 2026-10-17 9:30 pm IST · Keep the old export?\n\n**Your word:** `keep` / `hold`\n\n## Ruled\n';
    const ws = await makeWorkspace({ [DEFAULT_FILE]: STAMPS.replace('_Zone: PT_\n', '').replace('## Ruled\n', ist) });
    await openDecisions(page, ws);

    const timeOnly = card(page, 'Ship the release tonight?').locator('.decisions-stamp');
    await expect(timeOnly).toHaveText('6:30 pm');
    await expect(card(page, 'Ship the release tonight?')).not.toContainText('Not converted');
    await expect(page.locator('.decisions-stamp-flag')).toHaveCount(1);
    await expect(card(page, 'Keep the old export?').locator('.decisions-stamp-flag'))
      .toHaveText('Not converted: the time zone is not one the tab recognizes');
    await screenshot(page, 'decisions-stamps-unzoned');
  });
});

test.describe('Issue #1938: images in decision items', () => {
  const REMOTE_IMAGE = 'https://decisions-e2e.invalid/remote.png';
  const QUESTION_IMAGES = 'Compact or stacked rows?';
  const YOUR_WORD_IMAGES = '**Your word:** `compact` / `stacked` / `hold`';
  const IMAGES = `# Pending owner decisions — all architects (hub: main)

## Open

### web-4 · 2026-10-17 9:00 pm PT · ${QUESTION_IMAGES}

- **Options:** (a) \`compact\` = one row (b) \`stacked\` = two rows

![Compact layout](decision-assets/web-4-compact.png)
![Stacked layout](/docs/web-4-stacked.svg)
![Remote layout](${REMOTE_IMAGE})

![Missing layout](decision-assets/missing.png) ![Escaping layout](../../../outside.png)

${YOUR_WORD_IMAGES}

## Ruled
`;
  const STACKED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="200" viewBox="0 0 480 200">
  <rect width="480" height="200" fill="#0f766e"/>
  <rect x="20" y="20" width="440" height="70" rx="8" fill="#5eead4"/>
  <rect x="20" y="110" width="440" height="70" rx="8" fill="#99f6e4"/>
  <text x="240" y="62" font-family="sans-serif" font-size="28" text-anchor="middle" fill="#134e4a">stacked: row one</text>
  <text x="240" y="152" font-family="sans-serif" font-size="28" text-anchor="middle" fill="#134e4a">row two</text>
</svg>
`;

  /** A real PNG, drawn and captured by the browser. */
  async function drawPng(page: Page, label: string, color: string, width: number, height: number): Promise<Buffer> {
    await page.setContent(
      `<div id="art" style="width:${width}px;height:${height}px;background:${color};color:#fff;` +
        `font:600 32px sans-serif;display:flex;align-items:center;justify-content:center">${label}</div>`,
    );
    return page.locator('#art').screenshot();
  }

  async function naturalWidth(image: Locator): Promise<number> {
    return image.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0));
  }

  test('workspace, /-rooted and http(s) images show inline; a missing or escaping one shows not loaded; ruling still works', async ({ page, context }) => {
    const painter = await context.newPage();
    const compact = await drawPng(painter, 'compact: one row', '#1d4ed8', 1600, 240);
    const remote = await drawPng(painter, 'remote', '#9333ea', 320, 160);
    await painter.close();
    await context.route((url) => url.href === REMOTE_IMAGE, (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: remote }),
    );
    const ws = await makeWorkspace({ [DEFAULT_FILE]: IMAGES, 'docs/web-4-stacked.svg': STACKED_SVG });
    mkdirSync(ws.path('codev/state/decision-assets'));
    writeFileSync(ws.path('codev/state/decision-assets/web-4-compact.png'), compact);
    const file = ws.path(DEFAULT_FILE);

    const requested: string[] = [];
    page.on('request', (req) => requested.push(req.url()));
    await openDecisions(page, ws);

    const web = card(page, QUESTION_IMAGES);
    for (const name of ['Compact layout', 'Stacked layout', 'Remote layout']) {
      const image = web.getByRole('img', { name });
      await expect.poll(() => naturalWidth(image), { message: `${name} loads`, timeout: 10_000 }).toBeGreaterThan(0);
    }
    await expect(web.getByRole('img', { name: 'Compact layout' })).toHaveAttribute('src', /^blob:/);
    // An SVG is shown from a data: URL, never an object URL of the dashboard's origin (#2084).
    await expect(web.getByRole('img', { name: 'Stacked layout' })).toHaveAttribute('src', /^data:image\/svg\+xml;/);
    await expect(web.getByRole('img', { name: 'Remote layout' })).toHaveAttribute('src', REMOTE_IMAGE);

    // A 1600px image never widens the card.
    const cardBox = await web.boundingBox();
    const imageBox = await web.getByRole('img', { name: 'Compact layout' }).boundingBox();
    expect(imageBox!.width).toBeLessThanOrEqual(cardBox!.width);

    const notes = web.locator('.decisions-image-missing');
    await expect(notes).toHaveCount(2);
    await expect(notes.nth(0)).toHaveText('Image not loaded Missing layout decision-assets/missing.png');
    await expect(notes.nth(0)).toHaveAttribute('title', 'There is no image at decision-assets/missing.png.');
    await expect(notes.nth(1)).toHaveText('Image not loaded Escaping layout ../../../outside.png');
    await expect(notes.nth(1)).toHaveAttribute('title', /outside the workspace/);

    // Every workspace image came through the keyed route; the browser never asked for an image path itself.
    const towerRequests = requested.filter((url) => url.startsWith(TOWER_URL));
    expect(towerRequests.filter((url) => /\.(png|svg)$/.test(new URL(url).pathname))).toEqual([]);
    expect(towerRequests.filter((url) => url.includes('/api/decisions/image?')).map((url) => new URL(url).searchParams.get('path')).sort())
      .toEqual(['../../../outside.png', '/docs/web-4-stacked.svg', 'decision-assets/missing.png', 'decision-assets/web-4-compact.png'].sort());
    await screenshot(page, 'decisions-images');

    // A click opens the image full size in a new tab, shown through an <img>.
    const [opened] = await Promise.all([
      context.waitForEvent('page'),
      web.getByRole('img', { name: 'Compact layout' }).click(),
    ]);
    const full = opened.getByRole('img', { name: 'Compact layout' });
    await expect.poll(() => naturalWidth(full), { timeout: 10_000 }).toBe(1600);
    await opened.close();

    // Ruling on the item writes exactly the word; the images stay loaded.
    await web.getByRole('button', { name: /^stacked/ }).click();
    const before = readFileSync(file, 'utf8');
    await web.getByRole('button', { name: /^Send “/ }).click();
    await expect(rulingText(web)).toHaveText('stacked');
    expect(readFileSync(file, 'utf8')).toBe(withRuling(before, YOUR_WORD_IMAGES, 'stacked\n'));
    await expect.poll(() => naturalWidth(web.getByRole('img', { name: 'Compact layout' }))).toBeGreaterThan(0);
  });
});

test.describe('Issue #2437: an item written above ## Open', () => {
  const HIDDEN = `# Pending decisions

_Status: 1 open. Next id: main-2._

### main-1 · 2026-12-17 22:00 UTC · Release the thing?

- **Impact:** everyone.
- **Recommendation (main):** \`yes\`.
- **Links:** none

**Your word:** \`yes\` = it goes out / \`no\` = it does not

## Open

## Ruled
`;
  const NOTE = 'This file has 1 item outside ## Open, not shown here: main-1.';

  for (const [width, viewport] of [['a phone', { width: 390, height: 844 }], ['a desktop', { width: 1440, height: 900 }]] as const) {
    test(`on ${width}: the tab, the Tower page's Overview and its Attention tab name it as a problem of the file, and none says nothing needs attention`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      await withArchitect(request, async (ws) => {
        await page.goto(ws.url);
        const tab = page.getByRole('tab', { name: /Attention/ });
        await expect(tab).toBeVisible({ timeout: 15_000 });
        await tab.click();
        await expect(page.locator('.decisions-view .decisions-notice')).toHaveText(NOTE, { timeout: 10_000 });
        await expect(page.locator('.decisions-view .decisions-card')).toHaveCount(0);
        await expect(page.getByText('Nothing needs your attention.')).toHaveCount(0);
        expect(await scrollsSideways(page)).toBe(false);
        await screenshot(page, `issue-2437-${viewport.width}-tab`);

        await page.goto(`${TOWER_URL}/`);
        // The Overview, the page shown on load: its Attention block says the same line, and never that nothing needs attention.
        const overview = page.locator('#machine-tab-panel-overview section.codev-machine-overview__block')
          .filter({ has: page.getByRole('heading', { name: /^Attention/ }) });
        await expect(overview.locator('p.codev-machine-note').filter({ hasText: basename(ws.root) }))
          .toHaveText(`${basename(ws.root)}: ${NOTE}`, { timeout: 15_000 });
        await expect(overview.getByText('Nothing needs your attention.')).toHaveCount(0);
        expect(await page.evaluate(() => document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth)).toBe(false);
        // The block alone: the rest of the Overview shows this machine's own figures and sign-ins, not for a public repository.
        const overviewShot = test.info().outputPath(`issue-2437-${viewport.width}-overview.png`);
        await overview.screenshot({ path: overviewShot });
        await test.info().attach(`issue-2437-${viewport.width}-overview`, { path: overviewShot, contentType: 'image/png' });

        const attention = page.getByRole('tab', { name: /^Attention\b/ });
        await attention.click();
        await expect(attention).toHaveAttribute('aria-selected', 'true');
        const note = page.locator('#machine-tab-panel-decisions p.codev-machine-note').filter({ hasText: basename(ws.root) });
        await expect(note).toHaveText(`${basename(ws.root)}: ${NOTE}`, { timeout: 15_000 });
        await expect(page.locator('#machine-tab-panel-decisions').getByText('Nothing needs your attention.')).toHaveCount(0);
        expect(await page.evaluate(() => document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth)).toBe(false);
        await screenshot(page, `issue-2437-${viewport.width}-tower`);
        expect(readFileSync(ws.path(DEFAULT_FILE), 'utf8')).toBe(HIDDEN);
      }, { listed: true, file: HIDDEN });
    });
  }
});

test.describe('Spec 1819: Attention tab at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('the tab is reachable and a submit writes the word', async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    const file = ws.path(DEFAULT_FILE);
    await openDecisions(page, ws);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'no horizontal page scroll').toBeLessThanOrEqual(0);

    const ops = card(page, QUESTION.ops);
    await ops.locator('button.decisions-choice', { hasText: 'bump the timeout' }).tap();
    await expect(ops.getByRole('button', { name: /^raise/ })).toHaveAttribute('aria-pressed', 'true');
    const before = readFileSync(file, 'utf8');
    await ops.getByRole('button', { name: /^Send “/ }).tap();
    await expect(rulingText(ops)).toHaveText('raise');
    expect(readFileSync(file, 'utf8')).toBe(withRuling(before, YOUR_WORD.ops, 'raise\n'));
    await screenshot(page, 'decisions-phone');
  });

  test('words typed in the one box and then ruled go with the word as its note, and nothing is asked (Issue #2439)', async ({ page, request }) => {
    await withArchitect(request, async (ws) => {
      const file = ws.path(DEFAULT_FILE);
      await openDecisions(page, ws);
      const main = card(page, QUESTION.main);
      const words = 'What about the fleet of machines?';
      await comment(main).fill(words);
      await main.getByRole('button', { name: /^rework/ }).click();
      await main.getByRole('button', { name: 'Send “rework”', exact: true }).tap();

      await expect(rulingText(main)).toHaveText(`rework\n\n${words}`);
      expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, `rework\n\n${words}\n`));
      await expect(threadEntries(main)).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Held drafts' })).toHaveCount(0);
      expect(await scrollsSideways(page)).toBe(false);
      await screenshot(page, 'decisions-2439-sent-phone');

      // The stub holds main's mail: the word alone went to it, and no question.
      const rows = await (await request.get(`${ws.url}api/inbox`)).json() as Array<{ id: string; toAgent: string }>;
      const bodies = await Promise.all(rows.filter((row) => row.toAgent === 'main').map(async (row) =>
        (await (await request.get(`${TOWER_URL}/api/inbox/${encodeURIComponent(row.id)}`)).json() as { body: string }).body));
      expect(bodies).toEqual([expect.stringContaining('RULED main-12: rework')]);
    });
  });

  test('a question held while the file was half-written can be sent once its item reads as open again (#2244)', async ({ page, request }) => {
    await withArchitect(request, async (ws) => {
      const file = ws.path(DEFAULT_FILE);
      // Issue #2439: a card that takes no word, whose box is its question's alone.
      writeFileSync(file, NO_WORD_FIXTURE);
      await openDecisions(page, ws);
      const main = card(page, QUESTION.main);
      const question = 'Could it wait a day?';
      await askBox(main).fill(question);

      // A rewrite that truncates the file before writing it, read in between.
      writeFileSync(file, '');
      const held = page.getByRole('article', { name: 'Held question for main-12' });
      await expect(held).toBeVisible({ timeout: 10_000 });
      await expect(held.getByRole('button', { name: 'Send' })).toHaveCount(0);
      writeFileSync(file, NO_WORD_FIXTURE);
      await expect(held.getByRole('button', { name: 'Send' })).toBeVisible({ timeout: 10_000 });
      await expect(held.getByRole('note')).toHaveText('This question was not sent. main-12 takes questions again, so you can send it.');
      expect(await scrollsSideways(page)).toBe(false);
      await held.scrollIntoViewIfNeeded();
      await screenshot(page, 'decisions-2244-held-phone');

      await held.getByRole('button', { name: 'Send' }).tap();
      await expect(held).toHaveCount(0);
      await expect(threadEntries(main).filter({ hasText: question })).toBeVisible();
      expect(readFileSync(file, 'utf8')).toBe(NO_WORD_FIXTURE);
    });
  });
});

/** Issue #2431: a decision's rule request, and a read of the decisions, by their paths under the workspace. */
const isRule = (url: URL) => url.pathname.endsWith('/api/decisions/rule');
/** Issue #2439: a question's request, by its path under the workspace. */
const isAsk = (url: URL) => url.pathname.endsWith('/api/decisions/ask');
const isRead = (url: URL) => url.pathname.endsWith('/api/decisions');

/** Every rule request the page makes from now on, counted whatever became of it (an aborted one too). */
function countRules(page: Page): () => number {
  let count = 0;
  page.on('request', (req) => {
    if (req.method() === 'POST' && isRule(new URL(req.url()))) count += 1;
  });
  return () => count;
}

/** The page's next read of the decisions, answered: one of the view's polls (every 2 s), or a Read again. */
function nextRead(page: Page): Promise<unknown> {
  return page.waitForResponse((res) => res.request().method() === 'GET' && isRead(new URL(res.url())));
}

/** A word's whole target, its label, by the word. */
function wordTarget(itemCard: Locator, word: string): Locator {
  return itemCard.locator('button.decisions-choice').filter({ has: itemCard.page().locator('.decisions-option-word', { hasText: new RegExp(`^${word}$`) }) });
}

/** The polite line the view says once a ruling is done, outside every card. */
function doneLine(page: Page): Locator {
  return page.locator('.decisions-view p.decisions-done[role="status"]');
}

/** A picture of one card, attached to the test. */
async function picture(itemCard: Locator, name: string): Promise<void> {
  const path = test.info().outputPath(`${name}.png`);
  // The Tower page's notices (a message held for another test's workspace) are no part of a card: left out.
  await itemCard.screenshot({ path, style: '#toast-container { display: none !important; }' });
  await test.info().attach(name, { path, contentType: 'image/png' });
}

// Phone width first, with touch, then a desktop's. Each picture is numbered in that order.
for (const [width, offset, options] of [
  [390, 0, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  [1440, 5, { viewport: { width: 1440, height: 900 } }],
] as const) {
  test.describe(`Issue #2431: answer by choosing, at ${width} px`, () => {
    test.use(options);
    const touch = width === 390;
    /** A tap on a phone, a click on a desktop. */
    const press = (target: Locator) => (touch ? target.tap() : target.click());
    const pictureName = (n: number, state: string) => `${String(offset + n).padStart(2, '0')}-${state}-${width}`;

    test('first shown, no word is chosen and the button sends nothing; the recommended word pressed and one press send it; the done line says so and the next card takes the focus', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const rules = countRules(page);
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        // Issue #2439: the recommended word keeps its tag, and the page does not choose it.
        await expect(main.getByRole('button', { name: 'accept Recommended', exact: true })).toHaveAttribute('aria-pressed', 'false');
        const empty = main.getByRole('button', { name: 'Choose a word or type your answer', exact: true });
        await expect(empty).toHaveAttribute('aria-disabled', 'true');
        await expect(main.getByRole('button', { name: 'Ask its architect', exact: true })).toHaveAttribute('aria-disabled', 'true');
        await expect(main.getByRole('button', { name: 'Clear choice' })).toHaveCount(0);
        // An untouched card is no draft: nothing holds back a reload for it.
        await expect(main.locator('.decisions-form')).not.toHaveAttribute('data-codev-unsent');
        await expect(doneLine(page)).toHaveText('');
        await picture(main, pictureName(1, 'first-shown'));
        await (touch ? empty.tap({ force: true }) : empty.click({ force: true }));
        await nextRead(page);
        expect(rules()).toBe(0);

        await press(wordTarget(main, 'accept'));
        const send = main.getByRole('button', { name: 'Send “accept”', exact: true });
        await expect(send).not.toHaveAttribute('aria-disabled');
        await press(send);
        await expect(rulingText(main)).toHaveText('accept');
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, 'accept\n'));
        await expect(doneLine(page)).toHaveText('Sent “accept”. 2 wait on you.');
        await expect(card(page, QUESTION.ops)).toBeFocused();
        expect(rules()).toBe(1);
      });
    });

    test('another word: a press chooses it and sends nothing, the button names it, and one press sends it', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const rules = countRules(page);
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        await press(wordTarget(main, 'rework'));
        await expect(main.getByRole('button', { name: 'rework', exact: true })).toHaveAttribute('aria-pressed', 'true');
        const send = main.getByRole('button', { name: 'Send “rework”', exact: true });
        await expect(send).toBeVisible();
        // The owner's choice now: it holds back a reload for a new build until it is sent.
        await expect(main.locator('.decisions-form')).toHaveAttribute('data-codev-unsent', '');
        await nextRead(page);
        expect(rules()).toBe(0);
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        await picture(main, pictureName(2, 'another-word'));

        await press(send);
        await expect(rulingText(main)).toHaveText('rework');
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, 'rework\n'));
        await expect(doneLine(page)).toHaveText('Sent “rework”. 2 wait on you.');
        expect(rules()).toBe(1);
      });
    });

    test(`${touch ? 'a touch scroll' : 'a wheel'} that starts on a word, and Enter on a word, send nothing`, async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const rules = countRules(page);
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        const hold = wordTarget(main, 'hold');
        // Which card's word each touch or wheel event reached, heard by the window, so the test knows the
        // gesture reached the page and, for a touch, started on the word.
        await page.evaluate(() => {
          const seen: string[] = [];
          (window as { gestureOnWord?: string[] }).gestureOnWord = seen;
          for (const type of ['touchstart', 'touchmove', 'wheel']) {
            window.addEventListener(type, (event) => {
              const word = event.target instanceof Element ? event.target.closest('.decisions-choice') : null;
              if (word) seen.push(`${type} ${word.closest('.decisions-card')?.id} ${word.querySelector('.decisions-option-word')?.textContent}`);
            }, { passive: true, capture: true });
          }
        });
        if (touch) {
          // A finger put down on the word and drawn upward, as a person scrolls the list past it.
          await hold.evaluate((el) => el.scrollIntoView({ block: 'center' }));
          const box = (await hold.boundingBox())!;
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          const cdp = await page.context().newCDPSession(page);
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          for (let step = 1; step <= 10; step++) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 20 }] });
          }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await expect.poll(() => page.evaluate(() => (window as { gestureOnWord?: string[] }).gestureOnWord)).toContain('touchmove decisions-item:main-12 hold');
        } else {
          // The pointer is on the word as the wheel is sent. The page scrolls before the browser hands it the
          // wheel event, which then reaches whatever word is under the pointer by then.
          await hold.hover();
          const box = (await hold.boundingBox())!;
          expect(await page.evaluate(([x, y]) => {
            const word = document.elementFromPoint(x!, y!)?.closest('.decisions-choice');
            return `${word?.closest('.decisions-card')?.id} ${word?.querySelector('.decisions-option-word')?.textContent}`;
          }, [box.x + box.width / 2, box.y + box.height / 2])).toBe('decisions-item:main-12 hold');
          // A short wheel (Issue #2443): from 900 px the words sit in two columns, and 400 px on there is no
          // word under the pointer. Less than half a word's height keeps this word under it after the scroll.
          await page.mouse.wheel(0, 10);
          await expect.poll(() => page.evaluate(() => (window as { gestureOnWord?: string[] }).gestureOnWord))
            .toContainEqual(expect.stringMatching(/^wheel /));
        }
        // Enter on a word: the words are not a form, so there is nothing to submit.
        await main.getByRole('button', { name: 'hold', exact: true }).focus();
        await page.keyboard.press('Enter');

        await nextRead(page);
        expect(rules()).toBe(0);
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        await expect(rulingText(main)).toHaveCount(0);
        await expect(main.getByRole('button', { name: /^(Send “|Choose a word)/ })).toBeVisible();
      });
    });

    test('no answer, nothing written: the card says it is not known, Read again reads and sends nothing, and the card is live again with its word and note; one press then writes once', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const rules = countRules(page);
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        const note = 'send it back with a test.';
        await press(wordTarget(main, 'rework'));
        await comment(main).fill(note);
        // The request never reaches Tower, and the page gets no answer.
        await page.route(isRule, (route) => route.abort(), { times: 1 });
        await press(main.getByRole('button', { name: 'Send “rework”', exact: true }));

        await expect(main.getByRole('alert')).toContainText('It is not known whether this was sent.');
        const readAgain = main.getByRole('button', { name: 'Read again', exact: true });
        await expect(readAgain).toBeVisible();
        // Issue #2443: each word inert, and still focusable.
        await expect(main.locator('button[aria-pressed]:not([aria-disabled="true"])')).toHaveCount(0);
        await expect(comment(main)).not.toBeEditable();
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        // The view's own reads leave it as it is: only a Read again the owner presses makes it live.
        await nextRead(page);
        await expect(main.getByRole('alert')).toContainText('It is not known whether this was sent.');
        await expect(readAgain).toBeVisible();
        await picture(main, pictureName(4, 'no-answer'));

        const read = nextRead(page);
        await press(readAgain);
        await read;
        const send = main.getByRole('button', { name: 'Send “rework”', exact: true });
        await expect(send).not.toHaveAttribute('aria-disabled');
        await expect(main.getByRole('alert')).toHaveCount(0);
        await expect(main.getByRole('button', { name: 'rework', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(comment(main)).toHaveValue(note);
        await expect(comment(main)).toBeEditable();
        expect(rules()).toBe(1);
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);

        await press(send);
        await expect(rulingText(main)).toHaveText(`rework\n\n${note}`);
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, `rework\n\n${note}\n`));
        expect(rules()).toBe(2);
      });
    });

    test('no answer, written: Read again finds the word written and finishes the card, with the done line', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const rules = countRules(page);
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        // The view's polls see the file as it was until Read again is pressed, so it is Read again that finds the word.
        const before = await (await request.get(`${ws.url}api/decisions`)).json() as DecisionsReadResponse;
        let pollsSeeBefore = true;
        await page.route(isRead, (route) => (pollsSeeBefore && route.request().method() === 'GET' ? route.fulfill({ json: before }) : route.fallback()));
        // Tower writes the word, and the page gets no answer.
        await page.route(isRule, async (route) => {
          await route.fetch();
          await route.abort();
        }, { times: 1 });
        await press(wordTarget(main, 'accept'));
        await press(main.getByRole('button', { name: 'Send “accept”', exact: true }));

        await expect(main.getByRole('alert')).toContainText('It is not known whether this was sent.');
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, 'accept\n'));
        await nextRead(page);
        await expect(rulingText(main)).toHaveCount(0);

        pollsSeeBefore = false;
        await press(main.getByRole('button', { name: 'Read again', exact: true }));
        await expect(rulingText(main)).toHaveText('accept');
        await expect(main.getByRole('alert')).toHaveCount(0);
        await expect(doneLine(page)).toHaveText('Sent “accept”. 2 wait on you.');
        await expect(page.getByRole('region', { name: 'Held drafts' })).toHaveCount(0);
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, 'accept\n'));
        expect(rules()).toBe(1);
      });
    });

    test('sending: the button reads Sending… and does nothing, and the words and the note are read-only', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const rules = countRules(page);
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        // Tower's answer is held until the picture is taken.
        let release!: () => void;
        const released = new Promise<void>((resolve) => { release = resolve; });
        await page.route(isRule, async (route) => {
          await released;
          await route.continue();
        }, { times: 1 });
        await press(wordTarget(main, 'accept'));
        await press(main.getByRole('button', { name: 'Send “accept”', exact: true }));

        const sending = main.getByRole('button', { name: 'Sending…', exact: true });
        await expect(sending).toHaveAttribute('aria-disabled', 'true');
        // Issue #2443: each word inert, and still focusable.
        await expect(main.locator('button[aria-pressed]:not([aria-disabled="true"])')).toHaveCount(0);
        await expect(comment(main)).not.toBeEditable();
        // A press on another word, or on the button again, changes nothing. Each is inert (aria-disabled), so
        // the press is forced: Playwright would otherwise wait for it to be enabled, past the card's deadline.
        const rework = wordTarget(main, 'rework');
        await (touch ? rework.tap({ force: true }) : rework.click({ force: true }));
        await expect(main.getByRole('button', { name: 'accept Recommended', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await (touch ? sending.tap({ force: true }) : sending.click({ force: true }));
        await expect(sending).toBeVisible();
        await picture(main, pictureName(3, 'sending'));
        // Still out: the picture is of the card sending.
        await expect(sending).toHaveAttribute('aria-disabled', 'true');
        expect(rules()).toBe(1);

        release();
        await expect(rulingText(main)).toHaveText('accept');
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, 'accept\n'));
        expect(rules()).toBe(1);
      });
    });

    test("refused: Tower's reason under the words, the word and the note kept, and the button live again", async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        const note = 'send it back with a test.';
        await press(wordTarget(main, 'rework'));
        await comment(main).fill(note);
        // The request carries a fingerprint the item no longer has, so Tower itself refuses it.
        await page.route(isRule, async (route) => {
          const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
          await route.continue({ postData: JSON.stringify({ ...body, fingerprint: 'a-fingerprint-from-before' }) });
        }, { times: 1 });
        await press(main.getByRole('button', { name: 'Send “rework”', exact: true }));

        await expect(main.getByRole('alert')).toHaveText('Item main-12 changed since it was shown; review it and submit again.');
        await expect(main.getByRole('button', { name: 'rework', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(comment(main)).toHaveValue(note);
        await expect(main.getByRole('button', { name: 'Send “rework”', exact: true })).not.toHaveAttribute('aria-disabled');
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        await picture(main, pictureName(5, 'refused'));
      });
    });

    test('layout: the words are full-width targets, stacked below 900 px and in two columns from it, and every word and button is at least 44 px tall; nothing scrolls sideways', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        const boxes = (scope: Locator) => scope.evaluateAll((els) => els.map((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
        }));
        const words = await boxes(main.locator('button.decisions-choice'));
        const group = await main.getByRole('group', { name: 'Your word' }).evaluate((el) => el.getBoundingClientRect().width);
        expect(words).toHaveLength(3);
        // Issue #2443: from 900 px wide, two columns, each half the group less the gap between them.
        const columns = width >= 900 ? 2 : 1;
        for (const [i, word] of words.entries()) {
          expect(word.height).toBeGreaterThanOrEqual(48);
          expect(word.left).toBe(words[i % columns]!.left);
          expect(word.width).toBeCloseTo(columns === 1 ? group : (group - 8) / 2, 0);
          if (i >= columns) expect(word.top).toBeGreaterThanOrEqual(words[i - columns]!.bottom - 0.5);
        }
        const cardRight = await main.evaluate((el) => el.getBoundingClientRect().right);
        const buttons = main.locator('.decisions-form-actions button');
        await expect(buttons).toHaveText(['Choose a word or type your answer', 'Ask its architect']);
        for (const button of await boxes(buttons)) {
          expect(button.height).toBeGreaterThanOrEqual(44);
          expect(button.right).toBeLessThanOrEqual(cardRight);
        }
        expect(await scrollsSideways(page)).toBe(false);
      });
    });
  });
}

// Issue #2439: phone width first, with touch, then a desktop's.
for (const [width, options] of [
  [390, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  [1440, { viewport: { width: 1440, height: 900 } }],
] as const) {
  test.describe(`Issue #2439: one box, and Ask its architect sends what is in it, at ${width} px`, () => {
    test.use(options);
    const touch = width === 390;
    const press = (target: Locator) => (touch ? target.tap() : target.click());
    /** A press on an inert button, forced: Playwright would otherwise wait for it to be enabled. */
    const pressInert = (target: Locator) => (touch ? target.tap({ force: true }) : target.click({ force: true }));
    const pictureName = (n: number, state: string) => `2439-${n}-${state}-${width}`;

    test('empty, typed, asking, in the thread, refused: the question goes from the one box, the word stays chosen, and nothing is ruled', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const rules = countRules(page);
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        const box = comment(main);
        const ask = main.getByRole('button', { name: 'Ask its architect', exact: true });

        // Empty: one box, and an Ask that only puts the focus in it.
        await expect(main.getByRole('textbox')).toHaveCount(1);
        await expect(box).toHaveAttribute('placeholder', 'Your own answer, a note, or a question');
        await expect(ask).toHaveAttribute('aria-disabled', 'true');
        await expect(ask).not.toHaveAttribute('aria-expanded');
        await picture(main, pictureName(1, 'empty'));
        await pressInert(ask);
        await expect(box).toBeFocused();

        // Typed, beside a word the owner pressed: each button says what it sends.
        await press(wordTarget(main, 'rework'));
        const question = 'What did the scan miss?';
        await box.fill(question);
        const send = main.getByRole('button', { name: 'Send “rework”', exact: true });
        await expect(send).not.toHaveAttribute('aria-disabled');
        await expect(ask).not.toHaveAttribute('aria-disabled');
        await picture(main, pictureName(2, 'typed'));

        // Asking: Tower's answer is held until the picture is taken. Both buttons are inert, the box read-only.
        let release!: () => void;
        const released = new Promise<void>((resolve) => { release = resolve; });
        let firstRequestId = '';
        await page.route(isAsk, async (route) => {
          firstRequestId = String((JSON.parse(route.request().postData() ?? '{}') as { requestId?: unknown }).requestId);
          await released;
          await route.continue();
        }, { times: 1 });
        await press(ask);
        const asking = main.getByRole('button', { name: 'Asking…', exact: true });
        await expect(asking).toHaveAttribute('aria-disabled', 'true');
        await expect(send).toHaveAttribute('aria-disabled', 'true');
        await expect(box).not.toBeEditable();
        await picture(main, pictureName(3, 'asking'));
        release();

        // In the thread: the box empty with the focus in it, the word still chosen, nothing ruled.
        await expect(threadEntries(main).filter({ hasText: question })).toBeVisible();
        await expect(box).toHaveValue('');
        await expect(box).toBeFocused();
        await expect(main.getByRole('button', { name: 'rework', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(main.getByRole('textbox')).toHaveCount(1);
        expect(rules()).toBe(0);
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        await picture(main, pictureName(4, 'in-thread'));

        // Refused: the request reuses the first question's id, so Tower itself refuses it. The reason
        // shows under the box and the text stays.
        const second = 'Can it wait a day?';
        await box.fill(second);
        await page.route(isAsk, async (route) => {
          const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
          await route.continue({ postData: JSON.stringify({ ...body, requestId: firstRequestId }) });
        }, { times: 1 });
        await press(ask);
        await expect(main.getByRole('alert')).toHaveText('This request id was already used for another question, so the question was not sent.');
        await expect(box).toHaveValue(second);
        await expect(ask).not.toHaveAttribute('aria-disabled');
        await expect(threadEntries(main)).toHaveCount(1);
        expect(rules()).toBe(0);
        await picture(main, pictureName(5, 'refused'));
      });
    });
  });
}

// ---------------------------------------------------------------------------------------------------------
// Issue #2443: the card's look, on the workspace page's Attention tab and the Tower page's. Each word is a
// button that says whether it is chosen, and pressing the chosen one again takes it back; the main button,
// with nothing to send, puts the focus in the box. The floors are measured from computed styles: text at
// least 6.4:1 against what is behind it, a control's edge 5.1:1, every control 44 px both ways, a 2 px focus
// ring in the person's-turn colour, no serif. Phone width first, with touch, then a desktop's.

const LOOK = {
  two: 'Publish the onboarding fix on Friday?',
  four: 'Which runners should the nightly suite move to?',
  info: 'The cache results are in',
  task: 'Sign in to the forge on the Mac',
  ops: 'The nightly backup has failed twice',
  asked: 'Keep the old export format a while longer?',
  unknown: 'Rotate the signing key now?',
} as const;
const LOOK_WORDS = {
  two: '**Your word:** `wait` = Monday, after the preview check / `friday` = Friday, before the final check',
  four: '**Your word:** `keep` = stay on the runners we have / `bigger` = move to the larger machines / `split` = split it across two pools / `hold` = decide next week',
  info: '**Your word:** `seen` = close it',
  task: '**Your word:** `done` = you are signed in / `cannot` = say why in your own words',
  ops: '**Your word:** `retry` = run it again now / `wait` = leave it until tonight',
  asked: '**Your word:** `keep` = keep it until March / `drop` = drop it now',
  unknown: '**Your word:** `rotate` = rotate it now / `later` = at the next release',
} as const;
const LOOK_ITEMS: ReadonlyArray<{ id: string; key: keyof typeof LOOK; kind?: string; body: string }> = [
  { id: 'main-21', key: 'ops', kind: 'operational', body: '- **Impact:** last night\'s data is not backed up.\n- **Recommendation (main):** retry.' },
  { id: 'main-22', key: 'task', kind: 'task', body: '- **Impact:** the release cannot be pushed until it is done.' },
  { id: 'main-23', key: 'two', body: '- **Impact:** Friday gets the fix to people sooner; Monday leaves time for the preview check.\n- **Recommendation (main):** wait.' },
  { id: 'main-24', key: 'four', body: '- **Impact:** the suite takes 40 minutes on the runners we have.\n- **Recommendation (main):** keep.' },
  { id: 'main-25', key: 'asked', body: '- **Impact:** two customers still read the old format.\n- **Recommendation (main):** keep.' },
  { id: 'main-26', key: 'info', kind: 'information', body: '- **Impact:** the cache cut page loads by a third.' },
  { id: 'main-27', key: 'unknown', kind: 'urgent', body: '- **Impact:** the key is two years old.' },
];
const LOOK_FIXTURE = `# Pending owner decisions — all architects (hub: main)\n\n_Zone: UTC_\n\n## Open\n\n${LOOK_ITEMS.map((item) =>
  `### ${item.id} · 2026-12-17 16:40 UTC · ${LOOK[item.key]}\n\n${item.kind ? `**Kind:** ${item.kind}\n\n` : ''}${item.body}\n\n${LOOK_WORDS[item.key]}\n`).join('\n')}\n## Ruled\n`;

/** What the floors found against the Attention surface's root: each a line naming the element and what fell short. */
async function floorsBelow(root: Locator): Promise<string[]> {
  return root.evaluate((rootEl) => {
    type Rgba = { r: number; g: number; b: number; a: number };
    const parse = (value: string): Rgba | null => {
      const m = /rgba?\(([^)]+)\)/.exec(value);
      if (!m) return null;
      const [r, g, b, a = '1'] = m[1]!.split(/[\s,/]+/).filter(Boolean);
      return { r: Number(r), g: Number(g), b: Number(b), a: Number(a) };
    };
    const over = (top: Rgba, under: Rgba): Rgba => ({
      r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1,
    });
    const luminance = ({ r, g, b }: Rgba) => {
      const f = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: Rgba, b: Rgba) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
    /** The colour behind an element: its own background and every one under it, down to the first that is opaque. */
    const behind = (el: Element | null): Rgba => {
      const layers: Rgba[] = [];
      for (let e = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
      }
      return layers.reduceRight((under, top) => over(top, under), { r: 255, g: 255, b: 255, a: 1 });
    };
    const opacity = (el: Element) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility === 'visible' && !el.closest('.decisions-visually-hidden');
    };
    const name = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}"`;
    const short: string[] = [];
    const SANS_OR_MONO = new Set(['-apple-system', 'blinkmacsystemfont', 'segoe ui', 'system-ui', 'ui-monospace', 'menlo', 'sfmono-regular', 'sf mono']);
    for (const el of [rootEl, ...rootEl.querySelectorAll('*')]) {
      if (!shown(el)) continue;
      const style = getComputedStyle(el);
      // No serif: the first family is the system sans or mono, and no family named is a serif.
      const families = style.fontFamily.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '').toLowerCase());
      if (!SANS_OR_MONO.has(families[0]!) || families.some((f) => f === 'serif' || /times|georgia|courier/.test(f))) short.push(`font ${style.fontFamily}: ${name(el)}`);
      // Text: at least 6.4:1 against what is behind it, as drawn (an ancestor's opacity included).
      const ownText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
      if (ownText) {
        const bg = behind(el);
        const fg = parse(style.color)!;
        const drawn = over({ ...fg, a: fg.a * opacity(el) }, bg);
        const r = ratio(drawn, bg);
        if (r < 6.4) short.push(`text ${r.toFixed(2)}:1: ${name(el)}`);
      }
      const control = el.matches('button, textarea, input:not([type="hidden"]), select, summary, a[href]') && !el.closest('.decisions-markdown, .codev-artifact-canvas-rendered');
      if (!control) continue;
      // Every control of a card, and of the request row, at least 44 px in both directions. A row of the Tower
      // page's list keeps its own layout and icons (Issue #2443: the architect's ruling).
      const box = el.getBoundingClientRect();
      if (el.closest('article.decisions-card, form.decisions-request') && (box.width < 44 || box.height < 44)) short.push(`size ${Math.round(box.width)}x${Math.round(box.height)}: ${name(el)}`);
      // A control's drawn edge at least 5.1:1 against what is around it.
      const edge = parse(style.borderLeftColor);
      if (style.borderLeftStyle !== 'none' && parseFloat(style.borderLeftWidth) > 0 && edge && edge.a > 0) {
        const around = behind(el.parentElement);
        const r = ratio(over({ ...edge, a: edge.a * opacity(el) }, around), around);
        if (r < 5.1) short.push(`edge ${r.toFixed(2)}:1: ${name(el)}`);
      }
      if ((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.placeholder) {
        const placeholder = parse(getComputedStyle(el, '::placeholder').color)!;
        const bg = behind(el);
        const r = ratio(over(placeholder, bg), bg);
        if (r < 6.4) short.push(`placeholder ${r.toFixed(2)}:1: ${name(el)}`);
      }
    }
    return short;
  });
}

/** The focus ring on whatever has the focus: its style, width and colour (in the opt-in palette, 2 px solid in the person's-turn colour). */
async function focusRing(page: Page): Promise<string> {
  return page.evaluate(() => {
    const style = getComputedStyle(document.activeElement!);
    return `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
  });
}
const TURN_RING = 'solid 2px rgb(243, 193, 140)';
const TURN = 'rgb(243, 193, 140)';
const ON_TURN = 'rgb(44, 33, 23)';
const QUIET = 'rgb(174, 187, 189)';
const EDGE = 'rgb(148, 166, 168)';
const NONE = 'rgba(0, 0, 0, 0)';

/** Whether a card's send button and Ask its architect sit side by side, on one line. */
async function besideEachOther(itemCard: Locator): Promise<boolean> {
  const [send, ask] = await itemCard.locator('.decisions-form-actions > button').evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect()));
  return send !== undefined && ask !== undefined && Math.abs(send.top - ask.top) < 1 && ask.left >= send.right;
}

/** A button's text colour, background and edge, as drawn. */
function look(target: Locator): Promise<{ color: string; background: string; border: string }> {
  return target.evaluate((el) => {
    const style = getComputedStyle(el);
    return { color: style.color, background: style.backgroundColor, border: style.borderTopColor };
  });
}

/**
 * The fold control of the Tower page's Attention row `ref` (`workspace › id`), open or folded: it names the
 * row either way, where the row's link is there only while it is folded (Issue #2443).
 */
function foldOf(page: Page, ref: string): Locator {
  return page.locator(`.codev-machine-chevron[aria-label="Show ${ref}"], .codev-machine-chevron[aria-label="Hide ${ref}"]`);
}

/** A row of the Tower page's Attention list, by its workspace and id. */
function towerRow(page: Page, ws: Workspace, id: string): Locator {
  return page.locator('#machine-tab-panel-decisions li.codev-machine-decision').filter({ has: foldOf(page, `${basename(ws.root)} › ${id}`) });
}

/**
 * Issue #2443: what main drew before this change, on each page's own colours, at rest, with a word chosen and
 * with words typed, measured by `contrastByKind` on main's build with this block's fixture: for each kind of text and edge, the
 * lowest contrast. The card on a page's own colours draws nothing lower.
 */
const MAIN_LOWEST: Record<'workspace' | 'tower', Record<string, number>> = {
  workspace: {
    heading: 11.61, text: 10.87, 'quiet text': 2.67, 'accent text': 4.17, 'status text': 6.55, 'Recommended tag': 6.73,
    placeholder: 3.78, send: 3.68, 'send, nothing to send': 2.0, Ask: 6.03, 'Ask, box empty': 2.55, 'control edge': 1.21,
  },
  tower: {
    heading: 12.51, text: 11.71, 'quiet text': 5.72, 'accent text': 6.1, 'status text': 6.58, 'Recommended tag': 7.6,
    placeholder: 3.78, send: 7.29, 'send, nothing to send': 2.67, Ask: 6.1, 'Ask, box empty': 2.57, 'control edge': 1.23,
  },
};

/** Each kind drawn lower than main drew it on that page, and each colour that is none of the page's own. */
function belowMain(on: 'workspace' | 'tower', drawn: Pairs): string[] {
  return Object.entries(drawn).flatMap(([kind, pair]) => {
    const said = `${kind} ${pair.ratio}:1 (${pair.fg} on ${pair.bg}: ${pair.what})`;
    if (kind.startsWith('other ')) return [`not the page's own colour: ${said}`];
    const floor = MAIN_LOWEST[on][kind];
    return floor !== undefined && pair.ratio < floor ? [`${said}, under main's ${floor}:1`] : [];
  });
}

/** The page's own colours for the card's roles, as an element under `scope` reads them. */
function pageColours(scope: Locator): Promise<{ turn: string; onTurn: string; quiet: string; link: string; edge: string; focus: string }> {
  return scope.evaluate((el) => {
    const read = (value: string) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      el.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    return {
      turn: read('var(--codev-wv-turn, #3b82f6)'),
      onTurn: read('var(--codev-wv-on-turn, #ffffff)'),
      quiet: read('var(--codev-wv-fg-secondary, #a0a0a0)'),
      link: read('var(--codev-wv-link, #60a5fa)'),
      edge: read('var(--codev-wv-edge, #333333)'),
      focus: read('var(--codev-wv-focus, #3b82f6)'),
    };
  });
}

/** Issue #2443: the page's sizes for a heading, body text and small text, as an element under `scope` reads them. */
function pageSizes(scope: Locator): Promise<number[]> {
  return scope.evaluate((el) => ['lg, 14px', 'md, 13px', 'sm, 12px'].map((token) => {
    const probe = document.createElement('span');
    probe.style.fontSize = `var(--codev-wv-font-size-${token})`;
    el.appendChild(probe);
    const size = parseFloat(getComputedStyle(probe).fontSize);
    probe.remove();
    return size;
  }).sort((a, b) => a - b));
}

/**
 * Issue #2443: the rows of the Tower page's Attention list as drawn, outside any card: each row's height, its
 * link's lines, and its icons' sizes. A row keeps main's layout at every width (the architect's ruling): its
 * icons the Tower page's own 32×28, and its link on one line.
 */
function towerRows(page: Page): Promise<{ ref: string; height: number; lines: number; icons: string[] }[]> {
  return page.locator('#machine-tab-panel-decisions').evaluate((panel) => [...panel.querySelectorAll('li.codev-machine-decision')].map((li) => {
    const line = li.querySelector('.codev-machine-decision__row')!;
    const ref = line.querySelector('.codev-machine-decision__ref');
    const chevron = line.querySelector('.codev-machine-chevron');
    let lines = 0;
    if (ref) {
      const range = document.createRange();
      range.selectNodeContents(ref);
      lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    }
    const icons = [...line.querySelectorAll('.codev-machine-icon')].filter((icon) => !icon.closest('.decisions-card'))
      .map((icon) => { const box = icon.getBoundingClientRect(); return `${Math.round(box.width)}x${Math.round(box.height)}`; });
    return { ref: chevron?.getAttribute('aria-label') ?? '', height: Math.round(line.getBoundingClientRect().height * 100) / 100, lines, icons };
  }));
}

/** Issue #2443: opts the Attention surface's roots on the page in to the issue's palette, as a host would. */
async function optIn(page: Page): Promise<void> {
  await expect(page.locator('.codev-attention').first()).toBeAttached();
  await page.evaluate(() => document.querySelectorAll('.codev-attention').forEach((root) => root.setAttribute('data-attention-palette', 'warm')));
}

async function openTowerAttention(page: Page): Promise<Locator> {
  await page.goto(`${TOWER_URL}/`);
  const attention = page.getByRole('tab', { name: /^Attention\b/ });
  await attention.click();
  await expect(attention).toHaveAttribute('aria-selected', 'true');
  return page.locator('.codev-machine.codev-attention');
}

/**
 * Issue #2459: a request's words on screen once. `LONG_REQUEST` is sent to `ws`'s main; with `exchanges`, main
 * answers it and the owner replies, as many times, and main answers the last reply.
 */
const LONG_REQUEST = 'Please find out why the nightly export to the analytics bucket has arrived late every morning since Monday, and whether moving it after the backup window would fix that without delaying the dashboard refresh the support team reads at eight.';
const LONG_EXCHANGES: [string, string][] = [
  ['The export job and the backup both start at 02:00 and share the disk.', 'Would starting the export at 03:30 clear the backup?'],
  ['Yes: the backup ends by 03:10 on every night this month.', 'Does a 03:30 start still finish before eight?'],
  ['It takes 40 minutes, so it would be done by 04:10, well before eight.', ''],
];
async function sendLongRequest(request: APIRequestContext, ws: Workspace, exchanges: [string, string][]): Promise<void> {
  const sent = await request.post(`${ws.url}api/decisions/requests`, { data: { text: LONG_REQUEST, requestId: 'look-2459-request' } });
  expect(sent.ok(), await sent.text()).toBe(true);
  const id = ((await sent.json()) as { id: string }).id;
  for (const [number, [answer, reply]] of exchanges.entries()) {
    const answered = await request.post(`${ws.url}api/decisions/answer`, { data: { id, number: number + 1, answer, from: 'main' } });
    expect(answered.ok(), await answered.text()).toBe(true);
    if (!reply) break;
    const replied = await request.post(`${ws.url}api/decisions/requests`, { data: { id, text: reply, requestId: `look-2459-reply-${number + 1}` } });
    expect(replied.ok(), await replied.text()).toBe(true);
  }
}

/** On the Tower page: `ws`'s request, its row opened; the row and its card. */
async function openTowerRequest(page: Page, ws: Workspace): Promise<{ row: Locator; card: Locator }> {
  await page.goto(`${TOWER_URL}/`);
  await page.getByRole('tab', { name: /^Attention\b/ }).click();
  const name = new RegExp(`^(Show|Hide) ${basename(ws.root)}'s request: `);
  const row = page.locator('#machine-tab-panel-decisions li.codev-machine-request').filter({ has: page.getByRole('button', { name }) });
  const chevron = row.getByRole('button', { name });
  await expect(chevron).toBeVisible({ timeout: 15_000 });
  if ((await chevron.getAttribute('aria-expanded')) !== 'true') await chevron.click();
  await expect(chevron).toHaveAttribute('aria-expanded', 'true');
  const card = row.getByRole('article', { name: LONG_REQUEST, exact: true });
  await expect(card).toBeVisible({ timeout: 10_000 });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  return { row, card };
}

/** On `ws`'s dashboard: its request's card. */
async function openWorkspaceRequest(page: Page, ws: Workspace): Promise<Locator> {
  await openDecisions(page, ws);
  const card = page.getByRole('article', { name: LONG_REQUEST, exact: true });
  await expect(card).toBeVisible({ timeout: 10_000 });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  return card;
}

/**
 * How many times the request's words are drawn in `scope`: each heading, row text and thread entry holding
 * their start, counted only when larger than a point (a heading read by a screen reader only is 1 px).
 */
async function wordsDrawn(scope: Locator): Promise<number> {
  return scope.locator('h3, .codev-machine-decision__question, .decisions-markdown').evaluateAll((els, start) => els.filter((el) => {
    const box = el.getBoundingClientRect();
    return (el.textContent ?? '').includes(start) && box.width > 1 && box.height > 1;
  }).length, LONG_REQUEST.slice(0, 40));
}

test.describe('Issue #2459: a request says its words once, at 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('long, with two earlier exchanges: the card says them in its heading; the row keeps its workspace and age; the newest answer is in sight', async ({ page, request }) => {
    await withArchitect(request, async (ws) => {
      await sendLongRequest(request, ws, LONG_EXCHANGES);
      const { row, card } = await openTowerRequest(page, ws);
      await expect(card.getByText('It takes 40 minutes', { exact: false })).toBeVisible({ timeout: 10_000 });
      const line = row.locator('.codev-machine-decision__row');
      await expect(line.locator('.codev-machine-decision__question')).toHaveCount(0);
      await expect(line).not.toContainText(LONG_REQUEST.slice(0, 40));
      await expect(line.locator('.codev-machine-decision__ref')).toHaveText(basename(ws.root));
      await expect(card.getByRole('heading', { name: LONG_REQUEST, exact: true })).toHaveClass('decisions-card-question');
      await expect(card.getByRole('button', { name: '4 earlier questions and answers', exact: true })).toBeVisible();
      expect(await wordsDrawn(row), 'the words drawn once: the heading').toBe(1);
      // With the row at the top of the view, the newest answer is in sight.
      await row.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      const newest = (await card.getByText('It takes 40 minutes', { exact: false }).boundingBox())!;
      expect(newest.y + newest.height).toBeLessThanOrEqual(844);
      // Opening the earlier exchanges brings the first question into sight, and the heading goes: still once.
      await card.getByRole('button', { name: '4 earlier questions and answers', exact: true }).click();
      expect(await wordsDrawn(row), 'the words drawn once: the first question').toBe(1);
      await card.getByRole('button', { name: '4 earlier questions and answers', exact: true }).click();
      expect(await wordsDrawn(row), 'folded again: the heading').toBe(1);
      await page.setViewportSize({ width: 390, height: 2400 });
      try { await picture(row, '18-tower-open-request-390'); } finally { await page.setViewportSize({ width: 390, height: 844 }); }
    }, { listed: true, file: LOOK_FIXTURE });
  });

  test('fresh, with no answer yet, on both pages: the card starts at its id and "You asked", and the words are drawn once', async ({ page, request }) => {
    await withArchitect(request, async (ws) => {
      await sendLongRequest(request, ws, []);
      const { row, card } = await openTowerRequest(page, ws);
      const heading = card.getByRole('heading', { name: LONG_REQUEST, exact: true });
      await expect(heading).toHaveClass('decisions-visually-hidden');
      await expect(threadEntries(card).first()).toContainText(/^You asked/);
      await expect(threadEntries(card).first()).toContainText(LONG_REQUEST);
      await expect(row.locator('.codev-machine-decision__question')).toHaveCount(0);
      expect(await wordsDrawn(row), 'Tower page: the words drawn once, under "You asked"').toBe(1);
      // The id line, then the thread: nothing drawn between them.
      const id = (await card.locator('.decisions-card-meta').boundingBox())!;
      const thread = (await card.locator('.decisions-thread').boundingBox())!;
      expect(thread.y - (id.y + id.height)).toBeLessThan(12);
      await page.setViewportSize({ width: 390, height: 2400 });
      try { await picture(row, '19-tower-fresh-request-390'); } finally { await page.setViewportSize({ width: 390, height: 844 }); }

      const shown = await openWorkspaceRequest(page, ws);
      await expect(shown.getByRole('heading', { name: LONG_REQUEST, exact: true })).toHaveClass('decisions-visually-hidden');
      await expect(threadEntries(shown).first()).toContainText(/^You asked/);
      expect(await wordsDrawn(page.locator('.decisions-view')), 'workspace page: the words drawn once').toBe(1);
      await page.setViewportSize({ width: 390, height: 2400 });
      try { await picture(shown, '20-workspace-fresh-request-390'); } finally { await page.setViewportSize({ width: 390, height: 844 }); }
    }, { listed: true, file: LOOK_FIXTURE });
  });
});

for (const [width, offset, options] of [
  [390, 0, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  [1440, 40, { viewport: { width: 1440, height: 900 } }],
] as const) {
  test.describe(`Issue #2443: the card's look, at ${width} px`, () => {
    test.use(options);
    const touch = width === 390;
    const press = (target: Locator) => (touch ? target.tap() : target.click());
    /** A press on a control that is inert (aria-disabled), which Playwright would otherwise wait on. */
    const pressInert = (target: Locator) => (touch ? target.tap({ force: true }) : target.click({ force: true }));
    const pictureName = (n: number, state: string) => `${String(offset + n).padStart(2, '0')}-${state}-${width}`;
    /** Pictures in a taller window at the same width, so that a tall card is drawn clear of the page's sticky header. */
    const tall = async (page: Page, take: () => Promise<void>) => {
      await page.setViewportSize({ width, height: 2400 });
      try { await take(); } finally { await page.setViewportSize(options.viewport); }
    };

    test('the owner answers each way: a word alone, a word with a note, the owner\'s own words alone, an objection to information, a question with a word chosen; a word taken back; the inert button', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        const file = ws.path(DEFAULT_FILE);
        const rules = countRules(page);
        await openDecisions(page, ws);
        let expected = LOOK_FIXTURE;

        // The main button with nothing to send: a press puts the focus in the box, and sends nothing.
        const two = card(page, LOOK.two);
        // The page's own colours for each role (Issue #2443: by default the card takes its page's).
        const own = await pageColours(two);
        const inert = two.getByRole('button', { name: 'Choose a word or type your answer', exact: true });
        await expect(inert).toHaveAttribute('aria-disabled', 'true');
        // With nothing to send: the main button an outline in quiet text, Ask its architect in quiet text.
        expect(await look(inert)).toEqual({ color: own.quiet, background: NONE, border: own.edge });
        expect(await look(two.getByRole('button', { name: 'Ask its architect', exact: true }))).toMatchObject({ color: own.quiet, background: NONE });
        await pressInert(inert);
        await expect(comment(two)).toBeFocused();
        await nextRead(page);
        expect(rules()).toBe(0);

        // A word taken back by pressing it again: nothing is chosen, and the button is inert again. No line
        // explains this, chosen or not (Issue #2443).
        const explains = /chosen for you|Press a word again/;
        await expect(two).not.toContainText(explains);
        await press(wordTarget(two, 'friday'));
        await expect(two.getByRole('button', { name: 'friday', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(two.getByRole('button', { name: 'Send “friday”', exact: true })).toBeVisible();
        await expect(two).not.toContainText(explains);
        // With a word chosen: filled in the person's-turn colour, the page's accent.
        expect(await look(two.getByRole('button', { name: 'Send “friday”', exact: true }))).toEqual({ color: own.onTurn, background: own.turn, border: own.turn });
        await press(wordTarget(two, 'friday'));
        await expect(two.getByRole('button', { name: 'friday', exact: true })).toHaveAttribute('aria-pressed', 'false');
        await expect(two).not.toContainText(explains);
        await expect(two.locator('button[aria-pressed="true"]')).toHaveCount(0);
        await expect(inert).toHaveAttribute('aria-disabled', 'true');
        await expect(two.getByRole('button', { name: 'Clear choice' })).toHaveCount(0);

        // A word alone.
        await press(wordTarget(two, 'wait'));
        await press(two.getByRole('button', { name: 'Send “wait”', exact: true }));
        await expect(rulingText(two)).toHaveText('wait');
        expected = withRuling(expected, LOOK_WORDS.two, 'wait\n');
        expect(readFileSync(file, 'utf8')).toBe(expected);

        // A word with a note.
        const four = card(page, LOOK.four);
        await press(wordTarget(four, 'split'));
        await comment(four).fill('two pools, as long as the cost stays flat.');
        await press(four.getByRole('button', { name: 'Send “split”', exact: true }));
        await expect(rulingText(four)).toHaveText('split\n\ntwo pools, as long as the cost stays flat.');
        expected = withRuling(expected, LOOK_WORDS.four, 'split\n\ntwo pools, as long as the cost stays flat.\n');
        expect(readFileSync(file, 'utf8')).toBe(expected);

        // The owner's own words alone: no word goes with them. With something to send, Ask its architect
        // sits beside the send button, so a phone's keyboard does not part them (Issue #2365).
        const ops = card(page, LOOK.ops);
        await comment(ops).fill('neither: move the backup to the new disk first.');
        expect(await besideEachOther(ops)).toBe(true);
        await press(ops.getByRole('button', { name: 'Send my own answer', exact: true }));
        await expect(rulingText(ops)).toHaveText('neither: move the backup to the new disk first.');
        expected = withRuling(expected, LOOK_WORDS.ops, 'neither: move the backup to the new disk first.\n');
        expect(readFileSync(file, 'utf8')).toBe(expected);

        // Information answered with an objection, and no seen.
        const info = card(page, LOOK.info);
        await expect(info).not.toContainText(explains);
        await comment(info).fill('I do not trust these numbers yet.');
        await press(info.getByRole('button', { name: 'Send my own answer', exact: true }));
        await expect(rulingText(info)).toHaveText('I do not trust these numbers yet.');
        expected = withRuling(expected, LOOK_WORDS.info, 'I do not trust these numbers yet.\n');
        expect(readFileSync(file, 'utf8')).toBe(expected);

        // A question through Ask with a word chosen: the word stays, nothing is ruled, the box is empty with the focus in it.
        const asked = card(page, LOOK.asked);
        const before = rules();
        await press(wordTarget(asked, 'keep'));
        await comment(asked).fill('Who still reads the old format?');
        // With something in the box: Ask its architect in the link colour.
        expect(await look(asked.getByRole('button', { name: 'Ask its architect', exact: true }))).toMatchObject({ color: own.link, background: NONE });
        await press(asked.getByRole('button', { name: 'Ask its architect', exact: true }));
        await expect(threadEntries(asked).filter({ hasText: 'Who still reads the old format?' })).toBeVisible();
        await expect(comment(asked)).toHaveValue('');
        await expect(comment(asked)).toBeFocused();
        await expect(asked.getByRole('button', { name: 'keep Recommended', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(asked.getByRole('button', { name: 'Send “keep”', exact: true })).toBeVisible();
        await expect(rulingText(asked)).toHaveCount(0);
        expect(rules()).toBe(before);
        expect(readFileSync(file, 'utf8')).toBe(expected);
        expect(await scrollsSideways(page)).toBe(false);
      }, { file: LOOK_FIXTURE });
    });

    test('the words by keyboard and as a screen reader finds them: a group named by its label, each a button named by its word, described by its meaning, saying whether it is pressed', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        await openDecisions(page, ws);
        const four = card(page, LOOK.four);
        // The focus ring: 2 px, in the page's own focus colour.
        const ring = `solid 2px ${(await pageColours(four)).focus}`;
        const group = four.getByRole('group', { name: 'Your word', exact: true });
        await expect(group.getByRole('button')).toHaveCount(4);
        const keep = group.getByRole('button', { name: 'keep Recommended', exact: true, pressed: false });
        await expect(keep).toHaveAccessibleDescription('stay on the runners we have');
        await expect(group.getByRole('button', { name: 'hold', exact: true, pressed: false })).toHaveAccessibleDescription('decide next week');

        // From the box, Shift+Tab walks back through each word, last first: each is a stop of its own.
        await comment(four).focus();
        await page.keyboard.press('Shift+Tab');
        await expect(group.getByRole('button', { name: 'hold', exact: true })).toBeFocused();
        expect(await focusRing(page)).toBe(ring);
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(keep).toBeFocused();
        // Space presses it; Enter on the pressed word takes it back. Neither sends.
        const rules = countRules(page);
        await page.keyboard.press('Space');
        await expect(group.getByRole('button', { name: 'keep Recommended', exact: true, pressed: true })).toBeFocused();
        await expect(four.getByRole('button', { name: 'Send “keep”', exact: true })).toBeVisible();
        await page.keyboard.press('Enter');
        await expect(group.getByRole('button', { name: 'keep Recommended', exact: true, pressed: false })).toBeFocused();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Enter');
        await expect(group.getByRole('button', { name: 'bigger', exact: true, pressed: true })).toBeFocused();
        await nextRead(page);
        expect(rules()).toBe(0);

        // The box, then the send button, then Ask its architect.
        await comment(four).focus();
        expect(await focusRing(page)).toBe(ring);
        await page.keyboard.press('Tab');
        await expect(four.getByRole('button', { name: 'Send “bigger”', exact: true })).toBeFocused();
        expect(await focusRing(page)).toBe(ring);
        await page.keyboard.press('Tab');
        await expect(four.getByRole('button', { name: 'Ask its architect', exact: true })).toBeFocused();
        expect(readFileSync(ws.path(DEFAULT_FILE), 'utf8')).toBe(LOOK_FIXTURE);
      }, { file: LOOK_FIXTURE });
    });

    test('in the opt-in palette, the floors hold, on the workspace page\'s tab and then the Tower page\'s', async ({ page, request }) => {
      test.setTimeout(180_000);
      await withArchitect(request, async (ws) => {
        await openDecisions(page, ws);
        await optIn(page);
        // A question asked, measured while it is out (the card read-only), then answered.
        const asked = card(page, LOOK.asked);
        let sendAsk!: () => void;
        const askHeld = new Promise<void>((resolve) => { sendAsk = resolve; });
        await page.route(isAsk, async (route) => { await askHeld; await route.continue(); }, { times: 1 });
        await comment(asked).fill('Who still reads the old format?');
        await press(asked.getByRole('button', { name: 'Ask its architect', exact: true }));
        await expect(comment(asked)).not.toBeEditable();
        expect.soft(await floorsBelow(asked), 'a question out').toEqual([]);
        sendAsk();
        await expect(comment(asked)).toHaveValue('');
        const answered = await request.post(`${ws.url}api/decisions/answer`, { data: { id: 'main-25', number: 1, answer: 'Two customers, both moving in February.', from: 'main' } });
        expect(answered.ok(), await answered.text()).toBe(true);
        await expect(threadEntries(asked)).toContainText(['Who still reads the old format?', 'Two customers, both moving in February.'], { timeout: 10_000 });

        // A ruling out (its request held), then its answer lost: the words, the box and the alert at
        // their floors in both; Read again finds nothing written, and the word is taken back.
        const four = card(page, LOOK.four);
        let lose!: () => void;
        const lost = new Promise<void>((resolve) => { lose = resolve; });
        await page.route(isRule, async (route) => { await lost; await route.abort(); }, { times: 1 });
        await press(wordTarget(four, 'bigger'));
        await press(four.getByRole('button', { name: 'Send “bigger”', exact: true }));
        await expect(four.getByRole('button', { name: 'Sending…', exact: true })).toBeVisible();
        // Busy, not empty: still filled while it sends.
        expect(await look(four.getByRole('button', { name: 'Sending…', exact: true }))).toEqual({ color: ON_TURN, background: TURN, border: TURN });
        expect.soft(await floorsBelow(four), 'a ruling out').toEqual([]);
        lose();
        await expect(four.getByRole('alert')).toContainText('It is not known whether this was sent.');
        expect.soft(await floorsBelow(four), 'its answer lost').toEqual([]);
        await press(four.getByRole('button', { name: 'Read again', exact: true }));
        await expect(four.getByRole('button', { name: 'Send “bigger”', exact: true })).toBeVisible({ timeout: 10_000 });
        await press(wordTarget(four, 'bigger'));
        await expect(four.locator('button[aria-pressed="true"]')).toHaveCount(0);
        expect(readFileSync(ws.path(DEFAULT_FILE), 'utf8')).toBe(LOOK_FIXTURE);

        const root = page.locator('.codev-attention');
        expect.soft(await floorsBelow(root)).toEqual([]);
        // History open, its box and rows measured too.
        const history = page.locator('details.decisions-history > summary');
        await history.click();
        expect.soft(await floorsBelow(root)).toEqual([]);
        // Outside the cards too, the focus is ringed in the person's-turn colour.
        await page.getByRole('searchbox').focus();
        expect(await focusRing(page)).toBe(TURN_RING);
        await page.keyboard.press('Shift+Tab');
        await expect(history).toBeFocused();
        expect(await focusRing(page)).toBe(TURN_RING);
        await history.click();
        expect(await scrollsSideways(page)).toBe(false);
        // An answer given again: the first is superseded, dimmed, and still at the text floor.
        const again = await request.post(`${ws.url}api/decisions/answer`, { data: { id: 'main-25', number: 1, answer: 'Two customers; one moved already.', from: 'main' } });
        expect(again.ok(), await again.text()).toBe(true);
        // Folded under the newest answer (#2268): unfolded, to be measured.
        const earlier = asked.getByRole('button', { name: '1 earlier answer', exact: true });
        await expect(earlier).toBeVisible({ timeout: 10_000 });
        if ((await earlier.getAttribute('aria-expanded')) === 'false') await press(earlier);
        await expect(asked.locator('.decisions-thread-superseded')).toHaveCount(1);
        expect.soft(await floorsBelow(asked), 'an answer superseded').toEqual([]);

        // The Tower page's tab: the folded list, then each card opened in its row.
        const towerRoot = await openTowerAttention(page);
        const firstRow = towerRow(page, ws, 'main-21');
        await expect(firstRow).toBeVisible({ timeout: 15_000 });
        await optIn(page);
        expect.soft(await floorsBelow(towerRoot)).toEqual([]);
        const chevron = firstRow.getByRole('button', { name: `Show ${basename(ws.root)} › main-21`, exact: true });
        await chevron.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await expect(chevron).toBeFocused();
        expect(await focusRing(page)).toBe(TURN_RING);
        await chevron.blur();
        for (const [key, id] of [['two', 'main-23'], ['four', 'main-24'], ['info', 'main-26'], ['asked', 'main-25'], ['task', 'main-22'], ['ops', 'main-21'], ['unknown', 'main-27']] as const) {
          const row = towerRow(page, ws, id);
          await row.getByRole('button', { name: `Show ${basename(ws.root)} › ${id}`, exact: true }).click();
          const towerCard = row.getByRole('article', { name: LOOK[key], exact: true });
          await expect(towerCard).toBeVisible({ timeout: 10_000 });
          // Open, the row says the question, the workspace and the id no more: the card's head says them, and the
          // row keeps its fold control and its two buttons.
          const line = row.locator('.codev-machine-decision__row');
          await expect(line.locator('.codev-machine-decision__ref, .codev-machine-decision__question, .codev-machine-decision__meta')).toHaveCount(0);
          await expect(line.locator('a, button')).toHaveCount(3);
          await expect(line).not.toContainText(LOOK[key]);
          await expect(towerCard.locator('.decisions-card-head')).toContainText(LOOK[key]);
          await expect(towerCard.locator('.decisions-card-meta-part')).toContainText([basename(ws.root), id]);
        }
        expect.soft(await floorsBelow(towerRoot)).toEqual([]);
        expect(await page.evaluate(() => document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth)).toBe(false);

        // A word alone, through the Tower page's card.
        const towerTwo = towerRow(page, ws, 'main-23').getByRole('article', { name: LOOK.two, exact: true });
        expect(await look(towerTwo.getByRole('button', { name: 'Choose a word or type your answer', exact: true }))).toEqual({ color: QUIET, background: NONE, border: EDGE });
        await press(wordTarget(towerTwo, 'friday'));
        expect(await look(towerTwo.getByRole('button', { name: 'Send “friday”', exact: true }))).toEqual({ color: ON_TURN, background: TURN, border: TURN });
        await comment(towerTwo).fill('as long as the preview is green.');
        expect(await besideEachOther(towerTwo)).toBe(true);
        await comment(towerTwo).fill('');
        await press(towerTwo.getByRole('button', { name: 'Send “friday”', exact: true }));
        await expect.poll(() => readFileSync(ws.path(DEFAULT_FILE), 'utf8')).toBe(withRuling(LOOK_FIXTURE, LOOK_WORDS.two, 'friday\n'));
      }, { listed: true, file: LOOK_FIXTURE });
    });

    test('on each page\'s own colours: no line that only explains, three sizes, nothing drawn below main, and the pictures', async ({ page, request }) => {
      test.setTimeout(180_000);
      /** The type on a page's cards: its own heading, body and small sizes, and no others (the box's own 16 px on a phone, as before, so iOS does not zoom); no serif. */
      const typeHolds = async (root: Locator) => {
        const allowed = await pageSizes(root);
        const { sizes, families } = await cardType(root);
        const other = Object.entries(sizes).filter(([size, kinds]) => !allowed.includes(Number(size)) && !(touch && size === '16' && kinds.every((kind) => kind.startsWith('textarea.decisions-comment'))));
        expect(other, `sizes other than ${allowed.join(', ')} px`).toEqual([]);
        expect(families.filter((family) => family === 'serif' || /times|georgia|courier/.test(family))).toEqual([]);
      };
      /** Every control on a page's cards at least 44 px each way, a word's button too. */
      const controlsTall = async (root: Locator) => {
        const short = await root.evaluate((rootEl) => [...rootEl.querySelectorAll('article.decisions-card :is(button, textarea, input:not([type="hidden"]), select, summary, a[href])')]
          .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && (r.height < 44 || r.width < 44) && !el.closest('.decisions-markdown, .codev-artifact-canvas-rendered'); })
          .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`));
        expect(short, 'controls under 44 px').toEqual([]);
      };
      await withArchitect(request, async (ws) => {
        await openDecisions(page, ws);
        const asked = card(page, LOOK.asked);
        await askInBox(asked, 'Who still reads the old format?');
        const answered = await request.post(`${ws.url}api/decisions/answer`, { data: { id: 'main-25', number: 1, answer: 'Two customers, both moving in February.', from: 'main' } });
        expect(answered.ok(), await answered.text()).toBe(true);
        await expect(threadEntries(asked)).toContainText(['Who still reads the old format?', 'Two customers, both moving in February.'], { timeout: 10_000 });
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

        // No line that only explains: no hint under the words, no label over the box, which its placeholder names.
        await expect(page.locator('.decisions-choices-hint, .decisions-comment-label')).toHaveCount(0);
        await expect(comment(card(page, LOOK.two))).toHaveAttribute('placeholder', 'Your own answer, a note, or a question');
        const body = page.locator('body');
        const workspace = await contrastByKind(body);
        expect.soft(belowMain('workspace', workspace), 'the workspace page, at rest').toEqual([]);
        await typeHolds(body);
        await controlsTall(body);
        expect(await scrollsSideways(page)).toBe(false);
        let workspaceTyped: Awaited<ReturnType<typeof contrastByKind>> = {};
        await tall(page, async () => {
          for (const [n, key] of [[1, 'two'], [2, 'four'], [3, 'info'], [4, 'asked'], [5, 'task'], [6, 'ops'], [7, 'unknown']] as const) {
            await picture(card(page, LOOK[key]), pictureName(n, `workspace-${key}`));
          }
          // The owner's own words typed: the send button and Ask as they then stand.
          const ops = card(page, LOOK.ops);
          await comment(ops).fill('neither: move the backup to the new disk first.');
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await picture(ops, pictureName(17, 'workspace-ops-typed'));
          workspaceTyped = await contrastByKind(body);
          await comment(ops).fill('');
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        });
        await card(page, LOOK.two).locator('.decisions-option-word', { hasText: /^wait$/ }).click();
        const workspaceChosen = await contrastByKind(body);
        expect.soft(belowMain('workspace', workspaceChosen), 'the workspace page, a word chosen').toEqual([]);

        await page.goto(`${TOWER_URL}/`);
        await page.getByRole('tab', { name: /^Attention\b/ }).click();
        await expect(towerRow(page, ws, 'main-21')).toBeVisible({ timeout: 15_000 });
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await tall(page, () => picture(page.locator('#machine-tab-panel-decisions section.codev-machine-decisions'), pictureName(8, 'tower-folded')));
        // Folded, each row as main draws it: its link on one line, its icons the Tower page's own size.
        const foldedRows = await towerRows(page);
        expect(foldedRows).toHaveLength(7);
        for (const row of foldedRows) expect({ ref: row.ref, lines: row.lines, icons: row.icons }).toEqual({ ref: row.ref, lines: 1, icons: ['32x28', '32x28'] });
        for (const [n, key, id] of [[9, 'two', 'main-23'], [10, 'four', 'main-24'], [11, 'info', 'main-26'], [12, 'asked', 'main-25'], [13, 'task', 'main-22'], [14, 'ops', 'main-21'], [15, 'unknown', 'main-27']] as const) {
          const row = towerRow(page, ws, id);
          await row.getByRole('button', { name: `Show ${basename(ws.root)} › ${id}`, exact: true }).click();
          const towerCard = row.getByRole('article', { name: LOOK[key], exact: true });
          await expect(towerCard).toBeVisible({ timeout: 10_000 });
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await tall(page, () => picture(towerCard, pictureName(n, `tower-${key}`)));
        }
        // An open row whole: its fold control and two buttons, then the card's head saying the rest, once.
        await tall(page, () => picture(towerRow(page, ws, 'main-23'), pictureName(16, 'tower-open-row')));
        // Open, the strip above each card keeps the Tower page's own icons.
        for (const row of await towerRows(page)) expect(row.icons, row.ref).toEqual(['32x28', '32x28']);
        const towerRoot = page.locator('#machine-tab-panel-decisions .codev-machine');
        const tower = await contrastByKind(towerRoot);
        expect.soft(belowMain('tower', tower), 'the Tower page, at rest').toEqual([]);
        await typeHolds(towerRoot);
        await controlsTall(towerRoot);
        await towerRow(page, ws, 'main-23').locator('.decisions-option-word', { hasText: /^wait$/ }).click();
        const towerChosen = await contrastByKind(towerRoot);
        expect.soft(belowMain('tower', towerChosen), 'the Tower page, a word chosen').toEqual([]);
        await comment(towerRow(page, ws, 'main-23')).fill('as long as the preview is green.');
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        const towerTyped = await contrastByKind(towerRoot);
        expect.soft(belowMain('tower', towerTyped), 'the Tower page, words typed').toEqual([]);
        expect.soft(belowMain('workspace', workspaceTyped), 'the workspace page, words typed').toEqual([]);
        // The pairs as drawn, kept beside the pictures for the gate.
        const measured = test.info().outputPath(`contrast-by-kind-${width}.json`);
        writeFileSync(measured, JSON.stringify({ workspace, tower, workspaceChosen, towerChosen, workspaceTyped, towerTyped, foldedRows }, null, 2));
        await test.info().attach(`contrast-by-kind-${width}`, { path: measured, contentType: 'application/json' });
        expect(await page.evaluate(() => document.scrollingElement!.scrollWidth > document.scrollingElement!.clientWidth)).toBe(false);
      }, { listed: true, file: LOOK_FIXTURE });
    });
  });
}
