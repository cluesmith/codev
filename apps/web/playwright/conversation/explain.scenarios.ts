/**
 * The Explain button (Spec 2289, R6): its states and words, its place and the focus, its failures, the
 * reader's place, and nothing asked without a press (SC12). Run against the stub Tower by
 * `conversation-explain.spec.ts`; real Towers have their own suite in packages/codev.
 */

import { expect, type Locator, type Page } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { assistant, prompt, resetFixtures, text, toolResult, toolUse, user } from '../../__tests__/conversation/fixtures.js';
import { control, expectNoSidewaysScroll, rows, toggleOf } from './checks.js';
import { DESKTOP, PHONE, type ConversationDriver, type Viewport } from './driver.js';

/** One answer of Tower's to a press. */
export interface ExplainAnswer {
  status: number;
  body: unknown;
  /** Not answered until `release`. */
  held?: boolean;
}

/** The Tower's side of Explain, as the scenario's driver scripts it. */
export interface ExplainScript {
  /** This Tower has a model to ask, so its streams' `hello` says so from now on. */
  offer(): Promise<void>;
  /** What the next presses are answered, in order. */
  answerNext(...answers: ExplainAnswer[]): Promise<void>;
  /** Give every answer held back. */
  release(): Promise<void>;
  /** The commands Tower was asked to explain, in order. */
  asked(): Promise<string[]>;
}

export interface ExplainScenario {
  name: string;
  viewports: readonly Viewport[];
  run(driver: ConversationDriver, model: ExplainScript): Promise<void>;
}

const BOTH = [PHONE, DESKTOP];
const NOTE = "A model's reading of the command. It can be wrong.";
const SYNC = 'rsync -av --delete --exclude node_modules ./site/ "$HOST:/srv/site/" && ssh "$HOST" sudo systemctl reload nginx';
const EXPLANATION = [
  'It copies the contents of ./site/ to /srv/site/ on the machine named by HOST, leaving out node_modules, then reloads that machine\'s nginx web server.',
  'RISKY: --delete removes every file in /srv/site/ that is not in ./site/.',
].join('\n');

const answered = (explanation: string, held = false): ExplainAnswer => ({ status: 200, body: { explanation }, held });
const refused = (status: number, body: unknown): ExplainAnswer => ({ status, body });

function call(id: string, name: string, input: unknown, output = 'done'): ConversationEntry[] {
  return [assistant(`m-${id}`, [toolUse(id, name, input)]), user([toolResult(id, output)])];
}

function session(): ConversationEntry[] {
  resetFixtures();
  return [
    prompt('Put the new site up, please.'),
    ...call('b1', 'Bash', { command: SYNC, description: 'Copy the site and reload nginx' }, 'sent 1,204 bytes'),
    ...call('b2', 'Bash', { command: 'git status --short' }),
    assistant('r1', [text('The new site is up.')]),
  ];
}

/** The row of the call whose closed line (its command, not its Description) holds `words`, opened. */
async function openedCall(page: Page, words: string): Promise<Locator> {
  const row = rows(page).filter({ hasText: words }).first();
  if ((await toggleOf(row).getAttribute('aria-expanded')) !== 'true') await toggleOf(row).click();
  return row;
}

/** Explain in a row, whatever it says now. */
function button(row: Locator): Locator {
  return row.locator('.cv-explain-button');
}

/** Where the button is in its own row: its left edge and its top, and how tall it is. */
async function boxIn(row: Locator): Promise<{ left: number; top: number; height: number }> {
  const [own, outer] = [await button(row).boundingBox(), await row.boundingBox()];
  if (own === null || outer === null) throw new Error('Explain is not drawn');
  return { left: own.x - outer.x, top: own.y - outer.y, height: own.height };
}

export const explainScenarios: readonly ExplainScenario[] = [
  {
    name: 'R6.2: ask, read, hide and show, in place; reopened or reloaded it starts again; nothing is wider than the screen',
    viewports: BOTH,
    async run(driver, model) {
      const { page, viewport } = driver;
      await model.offer();
      await model.answerNext(answered(EXPLANATION, true), answered(EXPLANATION), answered(`${'x'.repeat(400)} ${EXPLANATION}`));
      await driver.open(session());
      const row = await openedCall(page, 'rsync');
      const explain = button(row);

      await expect(explain).toHaveText('Explain');
      const place = await boxIn(row);
      if (viewport.touch) expect(place.height).toBeGreaterThanOrEqual(44);

      await explain.click();
      await expect(explain).toHaveText('Explaining…');
      await expect(explain).toHaveAttribute('aria-disabled', 'true');
      expect(await boxIn(row)).toEqual(place);
      // A press while it is asking does nothing.
      await explain.click({ force: true });

      await model.release();
      await expect(explain).toHaveText('Hide explanation');
      await expect(row.locator('.cv-explanation')).toHaveText(EXPLANATION);
      await expect(row.getByText(NOTE)).toBeVisible();
      expect(await boxIn(row)).toEqual(place);
      expect(await model.asked()).toEqual([SYNC]);

      await explain.click();
      await expect(explain).toHaveText('Explain');
      await expect(row.locator('.cv-explanation')).toHaveCount(0);
      await expect(row.getByText(NOTE)).toHaveCount(0);
      await explain.click();
      await expect(row.locator('.cv-explanation')).toHaveText(EXPLANATION);
      expect(await boxIn(row)).toEqual(place);
      expect(await model.asked()).toHaveLength(1);

      // The opened call held it (R6.5): closed and opened again, it is asked for again.
      await toggleOf(row).click();
      await toggleOf(row).click();
      await expect(explain).toHaveText('Explain');
      await explain.click();
      await expect(row.locator('.cv-explanation')).toHaveText(EXPLANATION);
      expect(await model.asked()).toEqual([SYNC, SYNC]);

      await driver.reload();
      const again = await openedCall(page, 'rsync');
      await expect(button(again)).toHaveText('Explain');
      await button(again).click();
      await expect(again.locator('.cv-explanation')).toContainText('RISKY');
      await expectNoSidewaysScroll(page);
    },
  },
  {
    name: 'R6.3: a failure is one line in plain words, and the next press asks again',
    viewports: BOTH,
    async run(driver, model) {
      const { page } = driver;
      await model.offer();
      await model.answerNext(
        refused(422, { error: 'LOOKS_SECRET' }),
        refused(500, { error: 'CONFIG_INVALID', setting: 'apiKeyFile' }),
        refused(502, { error: 'PROVIDER_REFUSED', providerStatus: 401 }),
        answered(EXPLANATION),
      );
      await driver.open(session());
      const row = await openedCall(page, 'rsync');
      const explain = button(row);
      const place = await boxIn(row);
      for (const line of [
        'Not sent: this command looks like it holds a password or key.',
        "Explanations are not set up correctly: check tower.explainCommands.apiKeyFile in ~/.codev/config.json on Tower's machine.",
        "The model's provider refused the request (HTTP 401).",
      ]) {
        await explain.click();
        await expect(row.locator('.cv-explain-failure')).toHaveText(line);
        await expect(explain).toHaveText('Explain');
        expect(await boxIn(row)).toEqual(place);
        await expectNoSidewaysScroll(page);
      }
      await explain.click();
      await expect(row.locator('.cv-explanation')).toHaveText(EXPLANATION);
      await expect(row.locator('.cv-explain-failure')).toHaveCount(0);
    },
  },
  {
    name: 'R6.6: by keyboard alone; the button keeps the focus through every state',
    viewports: BOTH,
    async run(driver, model) {
      const { page } = driver;
      await model.offer();
      await model.answerNext(refused(504, { error: 'PROVIDER_TIMEOUT' }), answered(EXPLANATION, true));
      await driver.open(session());
      const row = rows(page).filter({ hasText: 'rsync' }).first();
      await toggleOf(row).focus();
      await page.keyboard.press('Enter');
      const explain = button(row);
      // From the call's own control: the command's box, then the button. (WebKit on macOS: see `cards.scenarios.ts`.)
      const tab = page.context().browser()?.browserType().name() === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
      for (let presses = 0; presses < 4 && !(await explain.evaluate(element => element === document.activeElement)); presses += 1) {
        await page.keyboard.press(tab);
      }
      await expect(explain).toBeFocused();

      await page.keyboard.press('Enter');
      await expect(row.locator('.cv-explain-failure')).toHaveText('The model did not answer in 30 seconds.');
      await expect(explain).toBeFocused();
      await page.keyboard.press('Space');
      await expect(explain).toHaveText('Explaining…');
      await expect(explain).toBeFocused();
      await page.keyboard.press('Enter');
      await model.release();
      await expect(explain).toHaveText('Hide explanation');
      await expect(explain).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(explain).toHaveText('Explain');
      await expect(explain).toBeFocused();
      expect(await model.asked()).toHaveLength(2);
    },
  },
  {
    name: "R6.2: a reader in the middle keeps their place when an entry arrives while an explanation is open",
    viewports: BOTH,
    async run(driver, model) {
      const { page } = driver;
      await model.offer();
      await model.answerNext(answered(EXPLANATION));
      const filler = (label: string) => Array.from({ length: 30 }, (_, index) => prompt(`${label} ${index}`));
      resetFixtures();
      await driver.open([...filler('Before'), ...call('b1', 'Bash', { command: SYNC, description: 'Copy the site and reload nginx' }), ...filler('After')]);
      const row = await openedCall(page, 'rsync');
      await button(row).click();
      const explanation = row.locator('.cv-explanation');
      await expect(explanation).toHaveText(EXPLANATION);
      await explanation.evaluate(element => element.scrollIntoView({ block: 'center' }));
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const top = (await explanation.boundingBox())!.y;
      await driver.append([prompt('One more line')]);
      await expect(page.getByRole('button', { name: 'New below ↓' })).toBeVisible();
      expect(Math.abs((await explanation.boundingBox())!.y - top)).toBeLessThanOrEqual(1);
      await expect(explanation).toHaveText(EXPLANATION);
    },
  },
  {
    name: 'SC12: opening, expanding and scrolling a conversation full of commands asks nothing',
    viewports: BOTH,
    async run(driver, model) {
      const { page } = driver;
      await model.offer();
      resetFixtures();
      const commands = Array.from({ length: 12 }, (_, index) => call(`b${index}`, 'Bash', { command: `echo ${index}` })).flat();
      await driver.open([
        ...commands,
        ...call('p1', 'PowerShell', { command: 'Get-ChildItem' }),
        ...call('w1', 'Monitor', { command: 'tail -f app.log', description: 'the log' }),
        ...call('w2', 'Monitor', { ws: { url: 'ws://localhost:1' }, description: 'a socket' }),
        ...call('e1', 'str_replace_editor', { command: 'view', path: 'a.ts' }),
        ...call('f1', 'Read', { file_path: 'a.ts' }),
      ]);
      await (await control(page, 'Expand all')).click();
      await expect(page.locator('.cv-explain-button')).toHaveCount(14);
      const scroller = page.locator('.cv-scroll');
      for (const part of [0, 0.5, 1]) {
        await scroller.evaluate((element, at) => { element.scrollTop = element.scrollHeight * at; }, part);
        await page.waitForTimeout(100);
      }
      expect(await model.asked()).toEqual([]);
    },
  },
  {
    name: 'SC3: a Tower with no model to ask draws no Explain button anywhere',
    viewports: [DESKTOP],
    async run(driver) {
      const { page } = driver;
      await driver.open(session());
      await (await control(page, 'Expand all')).click();
      await expect(page.getByText('git status --short').first()).toBeVisible();
      await expect(page.locator('.cv-explain-button')).toHaveCount(0);
    },
  },
];
