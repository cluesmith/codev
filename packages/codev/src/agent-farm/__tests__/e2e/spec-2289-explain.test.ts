/**
 * Spec 2289, plan phase 5: a shell command explained in the conversation view, end to end on a real Tower
 * through the Codev Cloud prefix stand-in. Run only by `playwright.conversation.config.ts`.
 *
 * The model is a stub on this machine (`helpers/explain-provider-stub.ts`), named in the scratch HOME's
 * `~/.codev/config.json`, the one file Tower reads this from. Every test ends with the configured key in
 * nothing the page was sent, sent or drew, and in no line of Tower's log (SC4).
 *
 * With `EXPLAIN_SCREENSHOTS=<dir>` the button, an explanation and a failure are written there at both
 * widths (SC11).
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { assistant, prompt, resetFixtures, text, toolResult, toolUse, user } from '../../../../../../apps/web/__tests__/conversation/fixtures.js';
import { control, expectNoSidewaysScroll, rows, toggleOf } from '../../../../../../apps/web/playwright/conversation/checks.js';
import { DESKTOP, PHONE, type Viewport } from '../../../../../../apps/web/playwright/conversation/driver.js';
import { answers, echoes, startExplainProviderStub, type ExplainProviderStub } from '../helpers/explain-provider-stub.js';
import { CONVERSATION_RUN_ROOT } from './conversation-teardown.js';
import { conversationTowers, type ConversationTower } from './conversation-towers.js';
import { expectClean, mark, siteFor, type Mark } from './conversation-suite.js';
import { TowerDriver, type ConversationSite } from './conversation-tower-driver.js';
import { peersDirs } from './peers-isolation.js';

/** The key of no provider: what must never be seen outside the key file and the stub's requests. */
const KEY = 'explain-marker-key-2289';
const EXPLANATION = [
  "It copies the contents of ./site/ to /srv/site/ on the machine named by HOST, leaving out node_modules, then reloads that machine's nginx web server.",
  'RISKY: --delete removes every file in /srv/site/ that is not in ./site/.',
].join('\n');
const NOTE = "A model's reading of the command. It can be wrong.";

let TOWER: ConversationTower;
let SITE: ConversationSite;
let MODEL: ExplainProviderStub;
let from: Mark;

test.beforeAll(async () => {
  const { dirs } = peersDirs(process.env, CONVERSATION_RUN_ROOT);
  TOWER = conversationTowers(dirs, Number(process.env.TOWER_TEST_PORT)).main;
  SITE = await siteFor(TOWER);
  MODEL = await startExplainProviderStub();
  mkdirSync(path.join(TOWER.dirs.home, '.codev', 'keys'), { recursive: true });
  writeFileSync(path.join(TOWER.dirs.home, '.codev', 'keys', 'explain-commands'), `${KEY}\n`, { mode: 0o600 });
});

test.afterAll(async () => {
  turnOff();
  await MODEL?.close();
  await SITE?.standIn.close();
});

test.beforeEach(() => {
  from = mark(SITE);
  MODEL.requests.length = 0;
  MODEL.reply = answers(EXPLANATION);
  turnOn();
});

/** The owner's file on the scratch Tower: no other suite writes one there. */
function ownerFile(): string {
  return path.join(TOWER.dirs.home, '.codev', 'config.json');
}

function turnOn(): void {
  writeFileSync(ownerFile(), JSON.stringify({
    tower: { explainCommands: { endpoint: MODEL.endpoint, model: 'stub/small', apiKeyFile: '~/.codev/keys/explain-commands', reasoningEffort: 'none' } },
  }, null, 2));
}

function turnOff(): void {
  rmSync(ownerFile(), { force: true });
}

/** A command of its own for each test, so no answer Tower kept from another is served. */
function syncCommand(label: string): string {
  return `rsync -av --delete --exclude node_modules ./site/ "$HOST:/srv/site/" && ssh "$HOST" sudo systemctl reload nginx # ${label}`;
}

function session(command: string): ConversationEntry[] {
  resetFixtures();
  return [
    prompt('Put the new site up, please.'),
    assistant('m1', [toolUse('b1', 'Bash', { command, description: 'Copy the site and reload nginx' })]),
    user([toolResult('b1', 'sending incremental file list\nindex.html\nsent 1,204 bytes')]),
    assistant('m2', [toolUse('p1', 'PowerShell', { command: 'Get-ChildItem' })]),
    user([toolResult('p1', 'index.html')]),
    assistant('m3', [text('The new site is up.')]),
  ];
}

async function openedCall(page: Page): Promise<Locator> {
  const row = rows(page).filter({ hasText: 'rsync' }).first();
  if ((await toggleOf(row).getAttribute('aria-expanded')) !== 'true') await toggleOf(row).click();
  return row;
}

const button = (row: Locator): Locator => row.locator('.cv-explain-button');
const explanation = (row: Locator): Locator => row.locator('.cv-explanation');

/** The body of each request the model got. */
function asked(): Array<{ model: string; messages: Array<{ role: string; content: string }> }> {
  return MODEL.requests.map(request => JSON.parse(request.text) as ReturnType<typeof asked>[number]);
}

/**
 * Everything the page was sent and sent, as text, from now on. An event stream never ends, so its body is
 * not read here: what its `hello` may say of this is one `true`, checked in `stream.test.ts`.
 */
function watch(page: Page): () => Promise<string[]> {
  const seen: Array<Promise<string>> = [];
  page.on('request', request => {
    seen.push(Promise.resolve(`${request.url()} ${JSON.stringify(request.headers())} ${request.postData() ?? ''}`));
  });
  page.on('response', response => {
    const headers = response.headers();
    const body = (headers['content-type'] ?? '').startsWith('text/event-stream')
      ? Promise.resolve('')
      : response.text().catch(() => '');
    seen.push(body.then(said => `${response.status()} ${JSON.stringify(headers)} ${said}`));
  });
  return () => Promise.all(seen);
}

/** SC4: nowhere but in the key file and what the model's endpoint was sent. */
async function expectKeyUnseen(page: Page, seen: () => Promise<string[]>): Promise<void> {
  const traffic = await seen();
  expect(traffic.length).toBeGreaterThan(0);
  expect(traffic.filter(said => said.includes(KEY)).map(said => said.slice(0, 120)), 'the key in the page\'s traffic').toEqual([]);
  expect(await page.content()).not.toContain(KEY);
  expect(readFileSync(TOWER.logFile, 'utf-8')).not.toContain(KEY);
}

async function shot(page: Page, viewport: Viewport, name: string): Promise<void> {
  const dir = process.env.EXPLAIN_SCREENSHOTS;
  if (dir === undefined || dir === '') return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}-${viewport.width}.png`) });
}

const explainRefusal = (request: { path: string }) => /\/api\/conversation-view\/explain$/.test(request.path);

for (const viewport of [PHONE, DESKTOP]) {
  test(`SC1, SC2: pressing Explain shows the model's reading under the command; asked again after reopening, after a reload and from a second workspace, the model was called once (${viewport.name})`, async ({ browser }) => {
    const command = syncCommand(`first ${viewport.width}`);
    const driver = await TowerDriver.create(browser, viewport, SITE);
    const other = await TowerDriver.create(browser, viewport, SITE);
    const seen = watch(driver.page);
    try {
      await driver.open(session(command));
      const row = await openedCall(driver.page);
      await expect(button(row)).toHaveText('Explain');
      await button(row).scrollIntoViewIfNeeded();
      await shot(driver.page, viewport, 'button');
      expect(MODEL.requests).toHaveLength(0);

      await button(row).click();
      await expect(button(row)).toHaveText('Hide explanation');
      await expect(explanation(row)).toHaveText(EXPLANATION);
      await expect(row.getByText(NOTE)).toBeVisible();
      await expectNoSidewaysScroll(driver.page);
      await row.getByText(NOTE).scrollIntoViewIfNeeded();
      await shot(driver.page, viewport, 'explanation');

      // What left: the command, and nothing else of the conversation.
      expect(asked()).toHaveLength(1);
      const [{ messages, model }] = asked();
      expect(model).toBe('stub/small');
      expect(messages[1].content).toContain(JSON.stringify(command));
      const sent = MODEL.requests[0].text;
      for (const held of ['Copy the site', 'Put the new site up', 'sending incremental', 'Get-ChildItem', TOWER.workspaces]) expect(sent).not.toContain(held);

      await toggleOf(row).click();
      await toggleOf(row).click();
      await expect(button(row)).toHaveText('Explain');
      await button(row).click();
      await expect(explanation(row)).toHaveText(EXPLANATION);

      await driver.reload();
      const again = await openedCall(driver.page);
      await expect(button(again)).toHaveText('Explain');
      await button(again).click();
      await expect(explanation(again)).toHaveText(EXPLANATION);

      await other.open(session(command));
      const elsewhere = await openedCall(other.page);
      await button(elsewhere).click();
      await expect(explanation(elsewhere)).toHaveText(EXPLANATION);
      expect(MODEL.requests).toHaveLength(1);

      await expectKeyUnseen(driver.page, seen);
      await expectClean(SITE, from, [...driver.contexts, ...other.contexts]);
    } finally {
      await driver.close();
      await other.close();
    }
  });

  test(`SC4, SC7: a provider that refuses and echoes the key is one line with its status; a command with a key in it is not sent (${viewport.name})`, async ({ browser }) => {
    const driver = await TowerDriver.create(browser, viewport, SITE);
    const seen = watch(driver.page);
    try {
      MODEL.reply = echoes(401);
      await driver.open(session(syncCommand(`refused ${viewport.width}`)));
      const row = await openedCall(driver.page);
      await button(row).click();
      await expect(row.locator('.cv-explain-failure')).toHaveText("The model's provider refused the request (HTTP 401).");
      await button(row).scrollIntoViewIfNeeded();
      await shot(driver.page, viewport, 'failure');
      // The provider mended: the next press asks again.
      MODEL.reply = answers(EXPLANATION);
      await button(row).click();
      await expect(explanation(row)).toHaveText(EXPLANATION);
      expect(MODEL.requests).toHaveLength(2);

      const secret = 'curl -H "X-Api-Key: 4f9a8b7c6d5e" https://example.test/a';
      await driver.append([
        assistant('m9', [toolUse('b9', 'Bash', { command: secret, description: 'Ask the service' })]),
        user([toolResult('b9', 'ok')]),
      ]);
      const refused = rows(driver.page).filter({ hasText: 'X-Api-Key' }).first();
      await toggleOf(refused).click();
      await button(refused).click();
      await expect(refused.locator('.cv-explain-failure')).toHaveText('Not sent: this command looks like it holds a password or key.');
      expect(MODEL.requests).toHaveLength(2);

      await expectKeyUnseen(driver.page, seen);
      await expectClean(SITE, from, driver.contexts, explainRefusal);
    } finally {
      await driver.close();
    }
  });
}

test('SC3: no button without the block; written into the file it is there after a reload, with no restart; taken out, a press is refused at once', async ({ browser }) => {
  const driver = await TowerDriver.create(browser, DESKTOP, SITE);
  try {
    turnOff();
    await driver.open(session(syncCommand('off')));
    await (await control(driver.page, 'Expand all')).click();
    await expect(driver.page.getByText('Get-ChildItem').first()).toBeVisible();
    await expect(driver.page.locator('.cv-explain-button')).toHaveCount(0);

    turnOn();
    await driver.reload();
    await (await control(driver.page, 'Expand all')).click();
    await expect(driver.page.locator('.cv-explain-button')).toHaveCount(2);

    turnOff();
    const row = await openedCall(driver.page);
    await button(row).click();
    await expect(row.locator('.cv-explain-failure')).toHaveText('Not sent: explanations are not set up on this Tower.');
    expect(MODEL.requests).toHaveLength(0);
    await driver.reload();
    await expect(driver.page.locator('.cv-explain-button')).toHaveCount(0);
    await expectClean(SITE, from, driver.contexts, explainRefusal);
  } finally {
    await driver.close();
  }
});
