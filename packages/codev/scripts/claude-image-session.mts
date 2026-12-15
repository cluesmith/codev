/**
 * Spec 2337, SC12: images sent from the conversation view's page, at phone width, to a real Claude Code,
 * and its replies saying what is in them. Run by hand: it starts a real session, so never in CI (the browser
 * suites there run the same page against stand-ins).
 *
 * One session on a scratch Tower (`lib/scratch-claude-tower.mts`: its own HOME, state, sockets and port,
 * never 4100; the person's own Claude Code and sign-in; the model `haiku`, by `--model` on the command line;
 * `~/.claude/settings.json`'s `model` key checked unchanged). The page is the scratch Tower's dashboard in a
 * headless Chromium with touch, 390 px wide, served through the Codev Cloud prefix stand-in. Everything the
 * person would do is done on the page; this run's own socket on the terminal only answers Claude Code's
 * folder-trust question, sets the terminal's size and reads its screen.
 *
 * 1. `one-image`: a picture chosen with the attach button and sent with a question (SC12).
 * 2. `stop-while-attaching`: a picture near the size limit, and Stop while Claude Code is still reading it
 *    (its box shows the path, or, as 2.1.347 does, "Pasting…"): the line is cancelled and comes back (R4.8). Claude Code's box is then watched, since nothing else tells
 *    whether it still attaches an image that was taken out of the box before it was read.
 * 3. `sent-after-all`: that line, sent again from the box it came back to.
 * 4. `four-images`: as many as a line carries, on a terminal 43 columns wide, where Claude Code's box wraps
 *    one of their placeholders over two rows (R4.1).
 *
 * Each prompt asks for no tools. A dialog is not the idle screen, and a usage or limit, account, sign-in or
 * update notice anywhere on the screen stops the run at the next read (`lib/screen-notices.mts`): either way
 * no further key is sent, from this run's socket or from the page. It prints pass or fail per item and writes `image-session.md`, `image-session.json`
 * and a screenshot per item to the run folder, `/tmp/c2136-<port>`, which is kept: remove it afterwards. The
 * report holds the made-up prompts' replies, counts and times; never a path or an account fact. Claude
 * Code's own record of the session stays under `~/.claude/projects/`, as from any session.
 *
 * Usage (from packages/codev, after `pnpm build`): pnpm claude-image-session [--port 14340] [--stand-in]
 *
 * `--stand-in` runs it all against Claude Code's scripted stand-in: no session, no sign-in. The stand-in sees
 * no picture; it answers with the sizes of the files that came with the prompt.
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireBuild } from './lib/require-build.mts';
import { TOWER_ENTRY, checkModelKeyUnchanged, readModelKey, startScratchClaudeTower, type ScratchClaudeTower } from './lib/scratch-claude-tower.mts';
import type { InputFile } from '../../../apps/web/playwright/conversation/driver.js';
import type { ConversationSite } from '../src/agent-farm/__tests__/e2e/conversation-tower-driver.js';

const HERE = dirname(fileURLToPath(import.meta.url));

// As the contract check: nothing that reaches `dist/` is loaded before the build is known to be this checkout's.
requireBuild('claude-image-session', resolve(HERE, '../dist'), [
  TOWER_ENTRY,
  'agent-farm/utils/claude-session-discovery.js',
  'agent-farm/servers/render-gate.js',
  'agent-farm/servers/gate-profiles.js',
  '../dashboard-dist/index.html',
]);
const { expect } = await import('@playwright/test');
const { chromium } = await import('playwright');
const { IMAGE_PLACEHOLDER, lineAnswerWaitMs } = await import('@cluesmith/codev-types');
const { encodeClaudeProjectDir } = await import('../dist/agent-farm/utils/claude-session-discovery.js');
const { ClaudeSession, Stopped, composerEmpty, idleScreen, joined, sleep, startUp, turnOver, waitForArchitect } = await import('./lib/claude-session.mts');
const { imagePrompt, isOneImagePrompt, readRecord, replyAfter } = await import('./lib/claude-record.mts');
const { PHONE } = await import('../../../apps/web/playwright/conversation/driver.js');
const { chooseFiles } = await import('../../../apps/web/playwright/conversation/device.js');
const { CIRCLE, SQUARE, STRIPES, TRIANGLE, largePicture } = await import('../../../apps/web/playwright/conversation/imageFiles.js');
const { expectPictures, expectReady, notice, sentImages } = await import('../../../apps/web/playwright/conversation/images.scenarios.js');
const { rowOf } = await import('../../../apps/web/playwright/conversation/input.scenarios.js');
const { expectClean, mark } = await import('../src/agent-farm/__tests__/e2e/conversation-suite.js');
const { STAND_IN_TOWERS, TowerCalls, newContext, showLabelledTab } = await import('../src/agent-farm/__tests__/e2e/conversation-tower-driver.js');
const { startPrefixStandIn } = await import('../src/agent-farm/__tests__/e2e/prefix-stand-in.js');
type ClaudeSession = InstanceType<typeof ClaudeSession>;

const portAt = process.argv.indexOf('--port');
const PORT = portAt === -1 ? 14340 : Number(process.argv[portAt + 1]);
const STAND_IN = process.argv.includes('--stand-in');
const STAND_IN_PROGRAM = resolve(HERE, '../src/agent-farm/__tests__/e2e/claude-stand-in-scripted.ts');
const MODEL = 'haiku';

/** The terminal's size, and the narrow one of `four-images`: its fourth placeholder is cut by the row's end. */
const SIZE = { cols: 110, rows: 40 };
const NARROW = { cols: 43, rows: 40 };

/** How long Claude Code's box is watched after a Stop: well past the 2.2 s a large image took to attach. */
const WATCH_MS = 8_000;

const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...parts);

interface Item { id: string; what: string; pass: boolean; detail: string; reply?: string }
const items: Item[] = [];
function item(found: Item): void {
  items.push(found);
  log(`${found.pass ? 'PASS' : 'FAIL'} ${found.id}: ${found.detail}${found.reply === undefined ? '' : `; the reply: ${JSON.stringify(found.reply)}`}`);
}

const yes = (value: boolean): string => (value ? 'yes' : 'no');

/** The first line of what went wrong, without the colours a page check's message carries. */
function firstLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\x1b\[[0-9;]*m/gu, '').split('\n')[0]!;
}

// ---------------------------------------------------------------- the run

const modelBefore = STAND_IN ? null : readModelKey();
const version = STAND_IN ? 'the scripted stand-in (no Claude Code)' : execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim();
log(`Claude Code: ${version}`);

/** A check of the page, its failure said as `wrong` (outside its test runner Playwright leaves a message out). */
async function must(check: Promise<void>, wrong: string): Promise<void> {
  await check.catch(err => {
    throw new Stopped(wrong, { cause: err });
  });
}

/** What the run started, stopped in the reverse order whatever happened. */
const started: Array<() => Promise<unknown>> = [];
/** What a stopped run leaves in the run folder, for whoever reads why: the page, and Claude Code's screen. */
let keepScreens = async (): Promise<void> => {};
let runDir = '';
let failure: unknown = null;
try {
  const tower = await startScratchClaudeTower({ port: PORT, model: MODEL, thinking: false, log, ...(STAND_IN ? { standIn: STAND_IN_PROGRAM } : {}) });
  started.push(() => tower.stop());
  runDir = tower.runDir;
  await session(tower);
} catch (err) {
  failure = err;
  log(`stopped: ${err instanceof Error ? err.message : String(err)}`);
  await keepScreens().catch(why => log(`its screens were not kept: ${firstLine(why)}`));
} finally {
  for (const stop of started.reverse()) {
    try {
      await stop();
    } catch (err) {
      failure ??= err;
      log(`stopping: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
if (!STAND_IN) {
  checkModelKeyUnchanged(modelBefore);
  log('~/.claude/settings.json model key: unchanged');
}
if (runDir !== '') report(runDir);
if (failure !== null || items.length === 0 || items.some(({ pass }) => !pass)) process.exitCode = 1;

async function session(tower: ScratchClaudeTower): Promise<void> {
  const proxy = await startPrefixStandIn({ towerPort: PORT, tower: STAND_IN_TOWERS.main });
  started.push(() => proxy.close());
  const agentFarm = join(tower.runDir, 'agent-farm');
  const site: ConversationSite = { url: tower.base, key: tower.key, home: join(tower.runDir, 'home'), agentFarm, root: tower.runDir, standIn: proxy };
  const calls = new TowerCalls(site);
  await calls.setSetting('on');

  const claude = new ClaudeSession(tower, await waitForArchitect(tower), SIZE.cols, SIZE.rows, { misfit: 'stop' });
  await claude.connect();
  started.push(async () => claude.close());
  await startUp(claude, tower, { log, mask: () => '[screen hidden]' });

  const browser = await chromium.launch();
  started.push(() => browser.close());
  const from = mark(site);
  const context = await newContext(browser, PHONE, site);
  const page = await context.newPage();
  keepScreens = async () => {
    writeFileSync(join(tower.runDir, 'stopped-screen.txt'), `${claude.screen.view().join('\n')}\n`);
    await page.screenshot({ path: join(tower.runDir, 'stopped.png') });
  };
  await page.goto(`${proxy.base}workspace/${tower.encodedWorkspace}/`);
  await showLabelledTab(page, 'Architect');
  await page.getByRole('button', { name: 'Conversation view', exact: true }).first().tap();
  const view = page.locator('.cv-view').first();
  await page.locator('.cv-view[data-lines="ready"]').first().waitFor({ timeout: 30_000 });
  const box = view.getByRole('textbox', { name: 'Type to the agent' });
  const attachButton = view.getByRole('button', { name: 'Attach an image', exact: true });
  const sendButton = view.getByRole('button', { name: 'Send', exact: true });
  const stopButton = view.getByRole('button', { name: /^Stop/ });

  /** The terminal at `size`, and Tower saying so: this run reads the screen in a terminal of the same size. */
  const resized = async (size: { cols: number; rows: number }): Promise<void> => {
    await claude.resize(size.cols, size.rows);
    const end = Date.now() + 5_000;
    for (;;) {
      const now = await calls.terminal(claude.terminalId);
      if (now.cols === size.cols && now.rows === size.rows) return;
      if (Date.now() > end) throw new Stopped(`the terminal is ${now.cols}×${now.rows}, not ${size.cols}×${size.rows}`);
      await sleep(100);
    }
  };
  const record = () => {
    const id = claude.events.map(({ event }) => event).findLast(event => typeof event.sessionId === 'string' && event.sessionId !== '')?.sessionId;
    if (typeof id !== 'string') throw new Stopped('the stream named no session');
    return readRecord(join(tower.claudeHome, 'projects', encodeClaudeProjectDir(tower.workspace), `${id}.jsonl`));
  };
  const screenshot = (id: string) => page.screenshot({ path: join(tower.runDir, `${id}.png`) });

  /** Choose `files` with the button, and write `question` beside them. */
  const write = async (files: readonly InputFile[], question: string): Promise<void> => {
    await chooseFiles(page, attachButton, files, true);
    await expectReady({ view }, files);
    await box.fill(question);
  };

  /**
   * Send the line in the box, and wait for its answer: what the page, the record and the reply then show.
   * `answers` is what a reply to these pictures says, in their order.
   */
  const sendAndRead = async (id: string, what: string, files: readonly InputFile[], question: string, answers: RegExp): Promise<void> => {
    await idleScreen(claude, id);
    log(`${id}: Send`);
    const sentAt = Date.now();
    const watched = watchBox(claude);
    const row = rowOf({ view }, question);
    await sendButton.tap();
    try {
      await expectPictures(sentImages(row), files, 96);
      await expect(row.locator('.cv-sent-word')).toHaveText('Sent', { timeout: lineAnswerWaitMs(files.length) });
    } catch (err) {
      const why = await notice({ view }).locator('.cv-input-notice-text').textContent({ timeout: 500 }).catch(() => null);
      throw new Stopped(`${id}: the page did not show the line as sent; its notice: ${why ?? 'none'}`, { cause: err });
    }
    const writtenMs = Date.now() - sentAt;
    const seen = watched();
    await turnOver(claude, id, sentAt);

    const entries = record();
    const held = imagePrompt(entries, question, files.length);
    const reply = replyAfter(entries, held.at);
    const wanted = STAND_IN ? new RegExp(files.map(({ buffer }) => `${buffer.length} bytes`).join(', ')) : answers;
    // The page: the recorded prompt with its pictures and no placeholder, and the reply under it. What is
    // wrong there fails the item, and the reply is reported all the same.
    const wrongOnPage = await (async () => {
      await must(expect(row).not.toHaveAttribute('data-item-id', /^sent:/), 'the sent line was not taken for the recorded prompt');
      await must(expectPictures(sentImages(row), files, 96), 'the recorded prompt does not show its pictures');
      await must(expect(row).not.toContainText('Image #'), 'a placeholder in the prompt\'s text');
      await must(expect(row).not.toContainText('shown only in the terminal'), 'a note in place of a picture');
      await must(expect(row.locator('xpath=following-sibling::article').first()).toBeVisible(), 'no reply under the prompt');
    })().then(() => null, firstLine);
    await screenshot(id);
    item({
      id,
      what,
      pass: isOneImagePrompt(held, files.length) && wanted.test(reply) && wrongOnPage === null,
      detail: `${files.length} sent on a terminal ${claude.screen.cols} columns wide, taken in ${writtenMs} ms; placeholders seen in Claude Code's box: ${seen.placeholders}${seen.split ? ', one of them over two rows' : ''}; `
        + `prompts holding the line: ${held.prompts}; images in it: ${held.images}; its text the placeholders and then the line: ${yes(held.asSent)}; the reply says what they are: ${yes(wanted.test(reply))}; `
        + `the page: ${wrongOnPage ?? 'the recorded prompt with its pictures, and the reply under it'}`,
      reply,
    });
  };

  // 1. One picture, with the attach button, at phone width.
  await resized(SIZE);
  const one = 'Do not use any tools. In at most five words: what shape and colour is in the image?';
  await write([SQUARE], one);
  await screenshot('attached');
  await sendAndRead('one-image', 'SC12: an image sent from the page, and Claude Code says what is in it', [SQUARE], one, /red.*square|square.*red/is);

  // 2. Stop while Claude Code reads a large one.
  const large = largePicture();
  const noise = 'Do not use any tools. In at most five words: what does the image look like?';
  await write([large], noise);
  await idleScreen(claude, 'stop-while-attaching');
  log('stop-while-attaching: Send');
  const sentAt = Date.now();
  await sendButton.tap();
  await claude.waitFor('stop-while-attaching: Claude Code reading the image', 10_000, () => reading(claude.screen.view()));
  const stoppedAt = Date.now();
  await stopButton.tap();
  const says = notice({ view });
  await must(expect(says).toBeVisible({ timeout: lineAnswerWaitMs(1) }), 'stop-while-attaching: the page said nothing of the Stop');
  const said = (await says.locator('.cv-input-notice-text').textContent())?.trim() ?? '';
  const answeredMs = Date.now() - stoppedAt;
  let lateMs: number | null = null;
  while (Date.now() - stoppedAt < WATCH_MS) {
    if (lateMs === null && Date.now() - stoppedAt > answeredMs && placeholdersOn(claude) > 0) lateMs = Date.now() - stoppedAt;
    await sleep(30);
  }
  const emptied = composerEmpty(claude);
  await screenshot('stop-while-attaching');
  await must(expect(box).toHaveValue(noise), 'stop-while-attaching: the line did not come back to the box');
  await must(expectReady({ view }, [large]), 'stop-while-attaching: its image did not come back to the box');
  item({
    id: 'stop-while-attaching',
    what: 'R4.8: Stop while Claude Code is attaching an image cancels the line, which comes back to the box',
    pass: said.startsWith('Not sent: you stopped it.'),
    detail: `Stop ${stoppedAt - sentAt} ms after Send, Claude Code reading the image; answered after ${answeredMs} ms: ${JSON.stringify(said)}; in the ${WATCH_MS / 1000} s after it Claude Code ${lateMs === null ? 'attached nothing' : `still attached the image, ${lateMs} ms after the Stop`}; its box empty at the end: ${yes(emptied)}`,
  });
  if (!emptied) log(`stop-while-attaching: Clear it: ${(await claude.key('clear-composer')).status}`);

  // 3. The line that came back, sent after all.
  await sendAndRead('sent-after-all', 'R4.8: the line that came back goes when sent again, its image near the size limit', [large], noise, /nois|static|random|pixel|grain|colou?r/i);

  // 4. Four, on a narrow terminal.
  await resized(NARROW);
  const four = 'Do not use any tools. There are four images. For each, in order, give its colour and its shape or pattern in at most four words.';
  const all = [SQUARE, TRIANGLE, CIRCLE, STRIPES];
  await write(all, four);
  await sendAndRead('four-images', 'R4.1, R4.4: four images on a narrow terminal are one prompt, in the order attached', all, four, /red[\s\S]*blue[\s\S]*green[\s\S]*(?:yellow|orange|amber|gold|tan|brown)/i);

  // What the whole run did on the network, and what it may not have passed on.
  await expectClean(site, from, [context]);
  const kept = readdirSync(join(agentFarm, 'paste-images'));
  const named = kept.filter(name => claude.eventsNaming(name) > 0).length;
  item({ id: 'through-the-prefix', what: 'SC10, R1.4: through the Codev Cloud prefix: nothing outside it, no failed request, no content-policy violation; no upload\'s path on the stream', pass: named === 0, detail: `${proxy.requests.length} requests; ${kept.length} uploads kept, ${named} of them named on the stream` });
}

/**
 * Claude Code is reading a pasted image: its path drawn in the box (the stand-in, and Claude Code as Spec
 * 2337 measured it), or "Pasting…" in its place (2.1.347 in the real run, for a 9.7 MB picture).
 */
function reading(rows: readonly string[]): boolean {
  return bare(joined([...rows])).includes('paste-images/paste-') || rows.some(row => row.includes('Pasting…'));
}

function bare(text: string): string {
  return text.replace(/\s+/gu, '');
}

/** How many image placeholders Claude Code's box shows, whichever rows they fall on. */
function placeholdersOn(claude: ClaudeSession): number {
  return bare(joined(boxRows(claude.screen.view()))).match(IMAGE_PLACEHOLDER)?.length ?? 0;
}

/** The rows of Claude Code's input box: from its marker, the last on the screen, to the rule under it. */
function boxRows(rows: readonly string[]): string[] {
  const start = rows.findLastIndex(row => /^[❯›>]/u.test(row));
  if (start === -1) return [];
  const end = rows.findIndex((row, index) => index > start && /^[─━]{8,}/u.test(row));
  return rows.slice(start, end === -1 ? undefined : end);
}

/** Watch Claude Code's box until the function returned is called: the most placeholders seen, and one cut by a row's end. */
function watchBox(claude: ClaudeSession): () => { placeholders: number; split: boolean } {
  const seen = { placeholders: 0, split: false };
  const look = setInterval(() => {
    seen.placeholders = Math.max(seen.placeholders, placeholdersOn(claude));
    seen.split ||= boxRows(claude.screen.view()).some(row => /\[Image$/u.test(row));
  }, 20);
  // A wait that fails meanwhile ends the run: this must not keep it alive.
  look.unref();
  return () => {
    clearInterval(look);
    return seen;
  };
}

function report(folder: string): void {
  const passed = failure === null && items.length > 0 && items.every(({ pass }) => pass);
  const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' / ');
  const markdown = [
    `# Images sent from the conversation view's page (Spec 2337, SC12)${STAND_IN ? ', against the scripted stand-in' : ''}: ${passed ? 'PASS' : 'FAIL'}`,
    '',
    `- Claude Code ${version}; model \`${MODEL}\`; run ${new Date(t0).toISOString()}; the page ${PHONE.name}, with touch`,
    ...(failure === null ? [] : [`- The run stopped before every item was checked: ${failure instanceof Stopped ? firstLine(failure) : 'why is in the run\'s output'}`]),
    '',
    '| Item | What | Result | Detail | Claude Code\'s reply |',
    '|---|---|---|---|---|',
    ...items.map(({ id, what, pass, detail, reply }) => `| ${id} | ${cell(what)} | ${pass ? 'PASS' : 'FAIL'} | ${cell(detail)} | ${cell(reply ?? '')} |`),
    '',
  ].join('\n');
  writeFileSync(join(folder, 'image-session.md'), markdown);
  writeFileSync(join(folder, 'image-session.json'), `${JSON.stringify({ version, model: MODEL, passed, items }, null, 2)}\n`);
  console.log(`\n${markdown}`);
  log(`report and screenshots: ${folder} (kept: remove it afterwards)`);
}
