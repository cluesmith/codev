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
  return scope.getByRole('textbox', { name: 'Your own words', exact: true });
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
    await expect(main.getByRole('radio')).toHaveCount(3);
    // Issue #2431: a word is named by itself and its Recommended tag, and described by its meaning.
    await expect(main.getByRole('radio', { name: 'accept Recommended', exact: true })).toBeVisible();
    await expect(main.getByRole('radio', { name: 'accept Recommended', exact: true })).toHaveAccessibleDescription('merge as is');
    // Issue #2439: the page chooses no word, not even the recommended one, and the button says what it needs.
    await expect(main.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Choose a word or type your answer', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await expect(main.getByRole('button', { name: 'Clear choice' })).toHaveCount(0);
    // ops-3's Your-word line has bare words; each option reads with its meaning from the body's Options.
    const ops = card(page, QUESTION.ops);
    for (const [name, meaning] of [['raise Recommended', 'bump the timeout'], ['split', 'split the suite'], ['hold', '']]) {
      await expect(ops.getByRole('radio', { name, exact: true })).toBeVisible();
      await expect(ops.getByRole('radio', { name, exact: true })).toHaveAccessibleDescription(meaning);
    }

    const text = "accept but don't add the limit on additional tests. That could easily backfire.";
    await main.getByRole('radio', { name: /^accept/ }).check();
    await comment(main).fill(text);
    const before = readFileSync(file, 'utf8');
    await main.getByRole('button', { name: /^Send "/ }).click();

    await expect(rulingText(main)).toHaveText(`accept\n\n${text}`);
    expect(readFileSync(file, 'utf8')).toBe(withRuling(before, YOUR_WORD.main, `accept\n\n${text}\n`));
    // Ruled: the card is read-only now.
    await expect(main.getByRole('radio')).toHaveCount(0);
    await expect(comment(main)).toHaveCount(0);
    await screenshot(page, 'decisions-desktop');
  });

  test('an external write re-renders the tab and keeps a draft typed in another card', async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    const file = ws.path(DEFAULT_FILE);
    await openDecisions(page, ws);

    const ops = card(page, QUESTION.ops);
    const draft = 'split it; the timeout only hides the slow tests.';
    await ops.getByRole('radio', { name: /^split/ }).check();
    await comment(ops).fill(draft);

    const note = "Main's note: the fix ships behind a flag.";
    editFile(file, (text) => text.replace('- **Recommendation (main):** accept.', `- **Recommendation (main):** accept. ${note}`));
    await expect(card(page, QUESTION.main)).toContainText(note, { timeout: 10_000 });

    await expect(ops.getByRole('radio', { name: /^split/ })).toBeChecked();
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

    await web.getByRole('radio', { name: /^keep/ }).check();
    const beforeWord = readFileSync(file, 'utf8');
    await web.getByRole('button', { name: /^Send "/ }).click();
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
        await main.getByRole('radio', { name: /^rework/ }).check();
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
        await expect(main.getByRole('radio', { name: /^rework/ })).toBeChecked();
        await expect(comment(main)).toHaveValue(draft);
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        await main.getByRole('button', { name: /^Send "/ }).click();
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
        expect(Number(await first.evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1);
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
        const row = page.locator('#machine-tab-panel-decisions li.codev-machine-decision')
          .filter({ has: page.locator('.codev-machine-decision__ref', { hasText: ref }) });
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
      { id: 'ops-7', kind: 'operational', group: 'Operational', question: 'The nightly backup has failed twice', label: 'Your word',
        words: '**Your word:** `retry` = run it again now / `wait` = leave it until tonight', word: /^retry/, written: 'retry' },
      { id: 'web-8', kind: 'task', group: 'Tasks', question: 'Sign in to the forge on the Mac', label: 'When it is done',
        words: '**Your word:** `done` = you are signed in / `cannot` = say why in the comment', word: /^done/, written: 'done' },
      { id: 'main-13', kind: 'decision', group: 'Decisions', question: 'Merge the cache fix?', label: 'Your word',
        words: '**Your word:** `approve` = merge it / `hold` = not yet', word: /^approve/, written: 'approve' },
      { id: 'web-9', kind: 'information', group: 'Information', question: 'The cache results are in', label: 'When you have read it',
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
      // The kind is said once, by its group's heading, not on the card (architect, 2026-12-11).
      await expect(page.getByRole('group', { name: k.group, exact: true }).getByRole('article', { name: k.question })).toBeVisible();
      await expect(itemCard.locator('[data-kind]')).toHaveCount(0);
      await expect(itemCard.getByRole('radiogroup', { name: k.label })).toBeVisible();
      await expect(itemCard.getByText('Recommended')).toHaveCount(k.kind === 'task' || k.kind === 'information' ? 0 : 1);
      await expect(itemCard.getByText('Do not type a password or key here.')).toHaveCount(k.kind === 'task' ? 1 : 0);
      // Issue #2439: no kind's word is chosen by the page, not information's one word nor a recommended one.
      await expect(itemCard.getByRole('radio', { checked: true })).toHaveCount(0);
      await itemCard.getByRole('radio', { name: k.word }).check();
      await itemCard.getByRole('button', { name: `Send "${k.written}"`, exact: true }).click();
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
    await expect(main.getByRole('radio')).toHaveCount(0);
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

  test('the file deleted while the tab is open: not-found, and the unsent draft is held', async ({ page }) => {
    const ws = await makeWorkspace({ [DEFAULT_FILE]: FIXTURE });
    await openDecisions(page, ws);

    const ops = card(page, QUESTION.ops);
    await ops.getByRole('radio', { name: /^split/ }).check();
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
    await main.getByRole('radio', { name: /^rework/ }).check();
    const before = readFileSync(file, 'utf8');
    await main.getByRole('button', { name: /^Send "/ }).click();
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
    await web.getByRole('radio', { name: /^stacked/ }).check();
    const before = readFileSync(file, 'utf8');
    await web.getByRole('button', { name: /^Send "/ }).click();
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
    await ops.locator('label.decisions-choice', { hasText: 'bump the timeout' }).tap();
    await expect(ops.getByRole('radio', { name: /^raise/ })).toBeChecked();
    const before = readFileSync(file, 'utf8');
    await ops.getByRole('button', { name: /^Send "/ }).tap();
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
      await main.getByRole('radio', { name: /^rework/ }).check();
      await main.getByRole('button', { name: 'Send "rework"', exact: true }).tap();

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
  return itemCard.locator('label.decisions-choice').filter({ has: itemCard.page().locator('.decisions-option-word', { hasText: new RegExp(`^${word}$`) }) });
}

/** The polite line the view says once a ruling is done, outside every card. */
function doneLine(page: Page): Locator {
  return page.locator('.decisions-view p.decisions-done[role="status"]');
}

/** A picture of one card, attached to the test. */
async function picture(itemCard: Locator, name: string): Promise<void> {
  const path = test.info().outputPath(`${name}.png`);
  await itemCard.screenshot({ path });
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
        await expect(main.getByRole('radio', { name: 'accept Recommended', exact: true })).not.toBeChecked();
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
        const send = main.getByRole('button', { name: 'Send "accept"', exact: true });
        await expect(send).not.toHaveAttribute('aria-disabled');
        await press(send);
        await expect(rulingText(main)).toHaveText('accept');
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, 'accept\n'));
        await expect(doneLine(page)).toHaveText('Sent "accept". 2 wait on you.');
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
        await expect(main.getByRole('radio', { name: 'rework', exact: true })).toBeChecked();
        const send = main.getByRole('button', { name: 'Send "rework"', exact: true });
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
        await expect(doneLine(page)).toHaveText('Sent "rework". 2 wait on you.');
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
          await page.mouse.wheel(0, 400);
          await expect.poll(() => page.evaluate(() => (window as { gestureOnWord?: string[] }).gestureOnWord))
            .toContainEqual(expect.stringMatching(/^wheel /));
        }
        // Enter on a word: the words are not a form, so there is nothing to submit.
        await main.getByRole('radio', { name: 'hold', exact: true }).focus();
        await page.keyboard.press('Enter');

        await nextRead(page);
        expect(rules()).toBe(0);
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        await expect(rulingText(main)).toHaveCount(0);
        await expect(main.getByRole('button', { name: /^(Send "|Choose a word)/ })).toBeVisible();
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
        await press(main.getByRole('button', { name: 'Send "rework"', exact: true }));

        await expect(main.getByRole('alert')).toContainText('It is not known whether this was sent.');
        const readAgain = main.getByRole('button', { name: 'Read again', exact: true });
        await expect(readAgain).toBeVisible();
        await expect(main.getByRole('radiogroup')).toHaveAttribute('aria-readonly', 'true');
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
        const send = main.getByRole('button', { name: 'Send "rework"', exact: true });
        await expect(send).not.toHaveAttribute('aria-disabled');
        await expect(main.getByRole('alert')).toHaveCount(0);
        await expect(main.getByRole('radio', { name: 'rework', exact: true })).toBeChecked();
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
        await press(main.getByRole('button', { name: 'Send "accept"', exact: true }));

        await expect(main.getByRole('alert')).toContainText('It is not known whether this was sent.');
        expect(readFileSync(file, 'utf8')).toBe(withRuling(FIXTURE, YOUR_WORD.main, 'accept\n'));
        await nextRead(page);
        await expect(rulingText(main)).toHaveCount(0);

        pollsSeeBefore = false;
        await press(main.getByRole('button', { name: 'Read again', exact: true }));
        await expect(rulingText(main)).toHaveText('accept');
        await expect(main.getByRole('alert')).toHaveCount(0);
        await expect(doneLine(page)).toHaveText('Sent "accept". 2 wait on you.');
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
        await press(main.getByRole('button', { name: 'Send "accept"', exact: true }));

        const sending = main.getByRole('button', { name: 'Sending…', exact: true });
        await expect(sending).toHaveAttribute('aria-disabled', 'true');
        await expect(main.getByRole('radiogroup')).toHaveAttribute('aria-readonly', 'true');
        await expect(comment(main)).not.toBeEditable();
        // A press on another word, or on the button again, changes nothing. The button is inert (aria-disabled),
        // so the press is forced: Playwright would otherwise wait for it to be enabled, past the card's deadline.
        await press(wordTarget(main, 'rework'));
        await expect(main.getByRole('radio', { name: 'accept Recommended', exact: true })).toBeChecked();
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
        await press(main.getByRole('button', { name: 'Send "rework"', exact: true }));

        await expect(main.getByRole('alert')).toHaveText('Item main-12 changed since it was shown; review it and submit again.');
        await expect(main.getByRole('radio', { name: 'rework', exact: true })).toBeChecked();
        await expect(comment(main)).toHaveValue(note);
        await expect(main.getByRole('button', { name: 'Send "rework"', exact: true })).not.toHaveAttribute('aria-disabled');
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
        await picture(main, pictureName(5, 'refused'));
      });
    });

    test('layout: the words are stacked full-width targets and every word and button is at least 44 px tall; nothing scrolls sideways', async ({ page, request }) => {
      await withArchitect(request, async (ws) => {
        await openDecisions(page, ws);
        const main = card(page, QUESTION.main);
        const boxes = (scope: Locator) => scope.evaluateAll((els) => els.map((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
        }));
        const words = await boxes(main.locator('label.decisions-choice'));
        const group = await main.getByRole('radiogroup').evaluate((el) => el.getBoundingClientRect().width);
        expect(words).toHaveLength(3);
        for (const [i, word] of words.entries()) {
          expect(word.height).toBeGreaterThanOrEqual(44);
          expect(word.left).toBe(words[0]!.left);
          expect(word.width).toBeCloseTo(group, 0);
          if (i > 0) expect(word.top).toBeGreaterThanOrEqual(words[i - 1]!.bottom - 0.5);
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
        const send = main.getByRole('button', { name: 'Send "rework"', exact: true });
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
        await expect(main.getByRole('radio', { name: 'rework', exact: true })).toBeChecked();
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
