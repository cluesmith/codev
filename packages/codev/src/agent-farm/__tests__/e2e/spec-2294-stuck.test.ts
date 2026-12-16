/**
 * Spec 2294: a Stuck item for each terminal that cannot go on without a person, end to end: a real
 * scratch Tower, a real browser, and an architect that is Claude Code's stand-in (`claude-stand-in.ts`),
 * whose dialogs are drawn from recordings of Claude Code. Run only by `playwright.conversation.config.ts`,
 * on its main Tower, beside the conversation suites; every page is opened under `/t/<tower>/`.
 *
 * On a phone first, then on a desktop:
 *   - at the account dialog: the item is on the landing page's Overview and Attention tabs and on the
 *     workspace's own within 5 s (SC1), with what the dialog's choices do and no edit of the decisions
 *     file (SC12); the Workspaces tab says nothing of it (SC9). Open shows that session there, its
 *     terminal first and its conversation one press away (SC6); a key typed in it reaches the agent.
 *     Back finds the list as it was left, a half-written comment and the scroll position included (SC7).
 *     The dialog answered while the session is open: the header says so, nothing closes, and the item
 *     is gone from every list (SC4);
 *   - at a permission prompt the agent reported: answered in the session, with the turn running on and no
 *     further report (#1851), the item goes within 20 s (SC4);
 *   - at a panel with no input box, with a message held: the item within 25 s (SC2), in a workspace with
 *     no decisions file; when the box is back, the message is delivered and the item goes.
 *
 * The Tower page leaves out a workspace under the system's temporary folder, so these are made under
 * `~/.agent-farm/test-workspaces`, as the landing page's other suites do, and removed afterwards.
 *
 * `CONVERSATION_EVIDENCE=<dir>` keeps the screenshots there too.
 *
 * Run (build first):
 *   TOWER_TEST_PORT=14106 npx playwright test --config playwright.conversation.config.ts spec-2294
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { assistant, prompt, resetFixtures, text } from '../../../../../../apps/web/__tests__/conversation/fixtures.js';
import { chooseFiles } from '../../../../../../apps/web/playwright/conversation/device.js';
import { DESKTOP, PHONE, type Viewport } from '../../../../../../apps/web/playwright/conversation/driver.js';
import { CIRCLE } from '../../../../../../apps/web/playwright/conversation/imageFiles.js';
import { standInFiles, type StandInCommand, type StandInState } from './claude-stand-in.js';
import { standInCommand } from './conversation-input-driver.js';
import { expectClean, mark, siteFor } from './conversation-suite.js';
import { CONVERSATION_RUN_ROOT } from './conversation-teardown.js';
import { newContext, Session, STAND_IN_TOWERS, TowerCalls, Workspace, type ConversationSite } from './conversation-tower-driver.js';
import { conversationTowers } from './conversation-towers.js';
import { machineViewTab, makeWorkspaces, openTower, removeWorkspaces, showMachineViewTab, workspaceRow, type Workspaces } from './machine-manager-page.js';
import { peersDirs } from './peers-isolation.js';

/** How soon a list on screen shows a cause a person must answer, and how soon it drops it (SC1, SC4). */
const ON_SCREEN_MS = 5_000;
/** How soon an answered ask goes, and how soon the landing page's other tabs follow (SC4). */
const ASK_GONE_MS = 20_000;
/** How soon a message held at a screen with no input box makes an item (SC2). */
const HELD_MS = 25_000;

const DECISIONS_FILE = 'codev/state/pending-decisions.md';
const DECISIONS = 8;

/** Enough invented decisions that the list scrolls on a phone and on a desktop. */
const FIXTURE = [
  '# Pending owner decisions — all architects (hub: main)',
  '',
  '## Open',
  '',
  ...Array.from({ length: DECISIONS }, (_, index) => [
    `### main-${index + 1} · 2026-12-13 9:0${index} pm PT · Ship part ${index + 1} of the invented importer?`,
    '',
    '- **Problem:** the invented importer skips files whose names hold a comma.',
    '- **Recommendation:** accept.',
    '',
    '**Your word:** `accept` / `rework` / `hold`',
    '',
  ]).flat(),
].join('\n');

let SITE: ConversationSite;
let made: Workspaces;

test.beforeAll(async () => {
  const { dirs } = peersDirs(process.env, CONVERSATION_RUN_ROOT);
  made = makeWorkspaces('stuck', []);
  SITE = { ...await siteFor(conversationTowers(dirs, Number(process.env.TOWER_TEST_PORT)).main), root: made.root };
  await new TowerCalls(SITE).setSetting('on');
});

test.afterAll(async () => {
  await SITE?.standIn.close();
  removeWorkspaces(made);
});

/** A workspace whose `main` is the stand-in, at its empty input box. */
class Agent {
  private constructor(readonly calls: TowerCalls, readonly workspace: Workspace, readonly terminalId: string, readonly session: Session) {}

  static async start(label: string, decisions: boolean): Promise<Agent> {
    const calls = new TowerCalls(SITE);
    const workspace = await Workspace.make(calls, label, standInCommand(SITE));
    if (decisions) {
      mkdirSync(path.dirname(path.join(workspace.path, DECISIONS_FILE)), { recursive: true });
      writeFileSync(path.join(workspace.path, DECISIONS_FILE), FIXTURE);
    }
    const terminalId = await workspace.architectTerminal('main');
    const session = new Session(calls, workspace, workspace.path, 'main');
    resetFixtures();
    session.record.write([prompt('Look at the failing test'), assistant('m1', [text('It fails because the fixture is stale.')])]);
    await session.start(true);
    const agent = new Agent(calls, workspace, terminalId, session);
    await expect.poll(() => existsSync(agent.files.state), { message: 'the stand-in starts', timeout: 20_000 }).toBe(true);
    return agent;
  }

  private get files() {
    return standInFiles(this.workspace.path, 'main');
  }

  get name(): string {
    return path.basename(this.workspace.path);
  }

  /** Its name on the landing page. */
  get title(): string {
    return `${this.name} › main`;
  }

  state(): StandInState {
    return JSON.parse(readFileSync(this.files.state, 'utf8')) as StandInState;
  }

  /** Ask the stand-in to do something, and wait until it has drawn it. */
  async command(command: StandInCommand): Promise<void> {
    appendFileSync(this.files.commands, `${JSON.stringify(command)}\n`);
    const wanted = readFileSync(this.files.commands, 'utf8').split('\n').filter((line) => line !== '').length;
    await expect.poll(() => this.state().done, { message: `the stand-in carries out ${command.op}` }).toBeGreaterThanOrEqual(wanted);
  }

  /** The keys it was sent at a dialog of `kind`. */
  keysAt(kind: 'permission' | 'account' | 'panel'): string[] {
    return this.state().keys.filter((seen) => seen.on === kind).map((seen) => seen.key);
  }

  async viewers(): Promise<{ open: number; holding: number }> {
    const { viewers } = await this.calls.viewers(this.terminalId);
    return { open: viewers.length, holding: viewers.filter((viewer) => viewer.holds).length };
  }
}

/** One scenario: its agent, and pages of one device, with the checks every conversation suite ends on. */
async function scenario(
  browser: Browser,
  viewport: Viewport,
  options: { label: string; decisions: boolean },
  run: (agent: Agent, pages: { open(): Promise<Page>; context: BrowserContext }) => Promise<void>,
): Promise<void> {
  const before = mark(SITE);
  const agent = await Agent.start(options.label, options.decisions);
  const context = await newContext(browser, viewport, SITE);
  // xterm's DOM renderer, so a terminal's screen reads as text.
  await context.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (type.includes('webgl')) return null;
      if (type === '2d' && Array.from(this.classList).some((name) => /^xterm-.+-layer$/.test(name))) return null;
      return (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
    } as unknown as typeof getContext;
  });
  try {
    await run(agent, { open: () => context.newPage(), context });
    await expectClean(SITE, before, [context]);
  } catch (err) {
    writeFileSync(test.info().outputPath('stand-in.json'), JSON.stringify(agent.state(), null, 1));
    throw err;
  } finally {
    await context.close();
    await agent.workspace.deactivate();
  }
}

/** The page as it stands, or `part` of it, kept with the test, and in `CONVERSATION_EVIDENCE` when set. */
async function shot(target: Page | Locator, viewport: Viewport, name: string): Promise<void> {
  const dir = process.env.CONVERSATION_EVIDENCE;
  const file = dir ? path.join(dir, `${viewport.touch ? 'phone' : 'desktop'}-${name}.png`) : test.info().outputPath(`${name}.png`);
  await target.screenshot({ path: file });
  await test.info().attach(name, { path: file, contentType: 'image/png' });
}

/** The landing page through the prefix, on `tab`. */
async function landing(page: Page, tab: 'Overview' | 'Attention'): Promise<Page> {
  await openTower(page, SITE.standIn.baseOf(STAND_IN_TOWERS.main));
  await showMachineViewTab(page, tab);
  return page;
}

/** The workspace's own page, on its Attention tab. */
async function ownAttention(page: Page, agent: Agent): Promise<Page> {
  await page.goto(agent.workspace.pageUrl(STAND_IN_TOWERS.main));
  await page.getByRole('tab').filter({ has: page.locator('.tab-label').getByText('Attention', { exact: true }) }).click();
  await expect(page.getByText('Ship part 1 of the invented importer?')).toBeVisible();
  return page;
}

const listPanel = (page: Page) => page.locator('#machine-tab-panel-decisions');
const list = (page: Page) => listPanel(page).locator('.codev-machine-decisions');
/** A stuck terminal's item, by its name: `<workspace> › main` on the landing page, `main` on the workspace's own. */
const item = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
/** Its line in the Overview's Attention block, whose decisions are named for the same workspace. */
const overviewBlock = (page: Page) => page.locator('#machine-tab-panel-overview').getByRole('region', { name: /^Attention/ });
const overviewLine = (page: Page, agent: Agent) => overviewBlock(page).getByRole('listitem').filter({ hasText: agent.title }).filter({ hasText: 'Stuck' });
const openButton = (page: Page, name: string) => page.getByRole('button', { name: `Open ${name}`, exact: true });

/** The session open on the landing page. */
function sessionOn(page: Page, agent: Agent) {
  const region = page.getByRole('region', { name: agent.title, exact: true });
  return {
    region,
    why: region.locator('.codev-machine-session__why'),
    back: region.getByRole('button', { name: 'Back to the list' }),
    agentPane: region.locator('.agent-pane'),
    control: region.getByRole('button', { name: 'Conversation view' }),
    conversation: region.locator('.cv-view'),
    terminal: region.locator('.xterm'),
    /** The terminal's screen as text. */
    screen: async () => (await region.locator('.xterm-rows').evaluate((rows) => Array.from(rows.children, (row) => row.textContent ?? ''))).join('\n').replace(/ /g, ' '),
  };
}

/** Type `key` in a terminal as the person would: at once where a mouse is used, after a tap on a phone. */
async function typeIn(page: Page, terminal: Locator, viewport: Viewport, key: string): Promise<void> {
  if (viewport.touch) await terminal.tap();
  else await expect(terminal.locator('.xterm-helper-textarea')).toBeFocused();
  await page.keyboard.press(key);
}

for (const viewport of [PHONE, DESKTOP]) {
  test.describe(`Spec 2294, ${viewport.name}`, () => {
    test('at the account dialog: the item on every list, its session opened and answered there, the list found again as it was left', async ({ browser }) => {
      await scenario(browser, viewport, { label: 'storefront', decisions: true }, async (agent, { open }) => {
        const file = path.join(agent.workspace.path, DECISIONS_FILE);
        const overview = await landing(await open(), 'Overview');
        const attention = await landing(await open(), 'Attention');
        const own = await ownAttention(await open(), agent);
        await expect(machineViewTab(attention, 'Attention')).toHaveText(`Attention ${DECISIONS}`);
        await expect(item(attention, agent.title)).toHaveCount(0);
        await showMachineViewTab(overview, 'Workspaces');
        await expect(workspaceRow(overview, agent.name)).toContainText(`${DECISIONS} waiting on you`);
        await showMachineViewTab(overview, 'Overview');

        // SC1: each list shows it within 5 s.
        await agent.command({ op: 'dialog', kind: 'account' });
        await Promise.all([
          expect(overviewLine(overview, agent)).toBeVisible({ timeout: ON_SCREEN_MS }),
          expect(item(attention, agent.title)).toBeVisible({ timeout: ON_SCREEN_MS }),
          expect(item(own, 'main')).toBeVisible({ timeout: ON_SCREEN_MS }),
        ]);
        const card = item(attention, agent.title);
        await expect(card).toContainText('it asks which account this session continues under');
        await expect(card).toContainText('Esc ends the session');
        for (const page of [overview, attention]) await expect(machineViewTab(page, 'Attention')).toHaveText(`Attention ${DECISIONS} 1 stuck`);
        await shot(attention, viewport, 'landing-attention');
        await shot(own, viewport, 'workspace-attention');
        await shot(overviewBlock(overview), viewport, 'landing-overview');

        // SC9: the Workspaces tab says what it said before, and no number of its own.
        await showMachineViewTab(overview, 'Workspaces');
        await expect(machineViewTab(overview, 'Workspaces')).toHaveText('Workspaces');
        await expect(workspaceRow(overview, agent.name)).toContainText(`${DECISIONS} waiting on you`);
        await expect(workspaceRow(overview, agent.name)).not.toContainText('asking');
        await shot(overview.locator('#machine-tabs'), viewport, 'landing-tabs');

        // A half-written comment, and the list scrolled to the stuck card.
        const firstItem = attention.getByRole('button', { name: `Show ${agent.name} › main-1`, exact: true });
        if (await firstItem.count() > 0) await firstItem.click();
        const comment = list(attention).getByRole('textbox', { name: 'Comment' }).first();
        await comment.fill('Wait for the invented fi');
        await card.evaluate((element) => element.scrollIntoView({ block: 'start' }));
        const scrolled = await listPanel(attention).evaluate((panel) => panel.scrollTop);
        expect(scrolled).toBeGreaterThan(0);

        // SC6: one press shows the session there, on its terminal.
        const watching = await agent.viewers();
        await openButton(attention, agent.title).click();
        const session = sessionOn(attention, agent);
        await expect(session.region).toBeVisible();
        await expect(list(attention)).toBeHidden();
        await expect(session.why).toContainText('it asks which account this session continues under');
        await expect(session.agentPane).toHaveAttribute('data-mode', 'terminal');
        await expect.poll(session.screen).toContain('This session belongs to another account');
        // It fills the tab, and nothing scrolls sideways.
        const [panelBox, regionBox] = [await listPanel(attention).boundingBox(), await session.region.boundingBox()];
        expect(regionBox).toEqual(panelBox);
        expect(await attention.evaluate(() => document.scrollingElement!.scrollWidth - document.scrollingElement!.clientWidth)).toBe(0);
        await shot(attention, viewport, 'session-terminal');
        await typeIn(attention, session.terminal, viewport, 'Enter');
        await expect.poll(() => agent.keysAt('account')).toEqual(['enter']);
        // One more window on the terminal, and one of them holds its size (Spec 2202).
        await expect.poll(() => agent.viewers()).toEqual({ open: watching.open + 1, holding: 1 });

        // The conversation, one press away, and back to the terminal.
        await session.control.click();
        await expect(session.agentPane).toHaveAttribute('data-mode', 'conversation');
        await expect(session.conversation.getByText('It fails because the fixture is stale.')).toBeVisible();
        await shot(attention, viewport, 'session-conversation');
        // Issue #2395: its box uploads to the page's own route, Tower's at the root (here under Codev Cloud's
        // prefix, never a workspace's), and the image is taken. Removed again: nothing is sent here.
        const uploads: string[] = [];
        attention.on('response', (response) => {
          const { pathname } = new URL(response.url());
          if (pathname.endsWith('/api/paste-image')) uploads.push(`${response.status()} ${pathname}`);
        });
        await chooseFiles(attention, session.conversation.getByRole('button', { name: 'Attach an image' }), [CIRCLE], viewport.touch);
        const attached = session.conversation.getByRole('list', { name: 'Attached images' }).getByRole('listitem');
        await expect(attached.first()).toHaveAttribute('data-state', 'ready');
        expect(uploads).toHaveLength(1);
        expect(uploads[0]).toMatch(/^200 \/t\/[^/]+\/api\/paste-image$/);
        await session.conversation.getByRole('button', { name: /^Remove/ }).click();
        await expect(attached).toHaveCount(0);
        await session.control.click();
        await expect(session.agentPane).toHaveAttribute('data-mode', 'terminal');

        // SC7: back, the list as it was left, and the page has let go of the terminal.
        await session.back.click();
        await expect(session.region).toHaveCount(0);
        await expect(comment).toHaveValue('Wait for the invented fi');
        expect(await listPanel(attention).evaluate((panel) => panel.scrollTop)).toBe(scrolled);
        await expect(openButton(attention, agent.title)).toBeFocused();
        await expect.poll(async () => (await agent.viewers()).open).toBe(watching.open);

        // Opened again: the terminal first, not the conversation last shown. The dialog goes while it is open.
        await openButton(attention, agent.title).click();
        await expect(session.agentPane).toHaveAttribute('data-mode', 'terminal');
        await expect.poll(session.screen).toContain('This session belongs to another account');
        await agent.command({ op: 'close-dialog' });
        await Promise.all([
          expect(session.why).toHaveText('It is no longer stuck.', { timeout: ON_SCREEN_MS }),
          expect(item(own, 'main')).toHaveCount(0, { timeout: ON_SCREEN_MS }),
          // The landing page's other tabs follow more slowly.
          expect(machineViewTab(overview, 'Attention')).toHaveText(`Attention ${DECISIONS}`, { timeout: ASK_GONE_MS }),
        ]);
        await expect(session.terminal).toBeVisible();
        await shot(attention, viewport, 'session-no-longer-stuck');
        await session.back.click();
        await expect(list(attention)).toBeVisible();
        await expect(item(attention, agent.title)).toHaveCount(0);
        await expect(comment).toHaveValue('Wait for the invented fi');
        await expect(machineViewTab(attention, 'Attention')).toHaveText(`Attention ${DECISIONS}`);

        // SC12: none of it wrote to the decisions file.
        expect(readFileSync(file, 'utf8')).toBe(FIXTURE);
      });
    });

    test("at a permission prompt the agent reported: answered in its session, the item goes with no further report (#1851)", async ({ browser }) => {
      await scenario(browser, viewport, { label: 'importer', decisions: true }, async (agent, { open }) => {
        const overview = await landing(await open(), 'Overview');
        const attention = await landing(await open(), 'Attention');
        const own = await ownAttention(await open(), agent);
        await agent.command({ op: 'begin', prompt: 'List the invented folder' });
        await agent.session.report('turn-started');
        await agent.command({ op: 'reply', id: 'r1', text: 'I will list it.' });
        await expect(item(attention, agent.title)).toHaveCount(0);

        await agent.command({ op: 'dialog', kind: 'permission' });
        await agent.session.report('needs-input', { needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls invented-folder' } });
        await Promise.all([
          expect(overviewLine(overview, agent)).toBeVisible({ timeout: ON_SCREEN_MS }),
          expect(item(attention, agent.title)).toContainText('ls invented-folder', { timeout: ON_SCREEN_MS }),
          expect(item(own, 'main')).toContainText('ls invented-folder', { timeout: ON_SCREEN_MS }),
        ]);

        if (viewport.touch) {
          // From the workspace's own page: Open shows the agent's tab.
          await openButton(own, 'main').click();
          const terminal = own.locator('.terminal-tab-pane[data-tab-id="architect"] .xterm');
          await expect(terminal).toBeVisible();
          await typeIn(own, terminal, viewport, 'Escape');
        } else {
          await openButton(attention, agent.title).click();
          const session = sessionOn(attention, agent);
          await expect.poll(session.screen).toContain('Do you want to proceed?');
          await typeIn(attention, session.terminal, viewport, 'Escape');
        }
        await expect.poll(() => agent.keysAt('permission')).toEqual(['escape']);
        // The stand-in closed its prompt and its turn runs on. Nothing is reported.
        expect(agent.state()).toMatchObject({ dialog: null, turn: { output: true } });
        await Promise.all([
          expect(overviewLine(overview, agent)).toHaveCount(0, { timeout: ASK_GONE_MS }),
          expect(machineViewTab(attention, 'Attention')).toHaveText(`Attention ${DECISIONS}`, { timeout: ASK_GONE_MS }),
          viewport.touch
            ? expect(item(attention, agent.title)).toHaveCount(0, { timeout: ASK_GONE_MS })
            : expect(sessionOn(attention, agent).why).toHaveText('It is no longer stuck.', { timeout: ASK_GONE_MS }),
        ]);
      });
    });

    test('at a panel with no input box and a message held: the item, in a workspace with no decisions file, until the box is back', async ({ browser }) => {
      await scenario(browser, viewport, { label: 'docs-site', decisions: false }, async (agent, { open }) => {
        const attention = await landing(await open(), 'Attention');
        // On the phone the panel's command is echoed above it (`/config`), which the gate reads as no input
        // box since #2310; on the desktop there is none (`/rewind`). Both are the same item.
        await agent.command({ op: 'dialog', kind: 'panel', ...(viewport === PHONE ? {} : { echo: false as const }) });
        const sent = await agent.calls.json<{ held?: boolean; reason?: string }>('POST', '/api/send', {
          to: 'architect:main', message: 'The invented importer is ready for you.', workspace: agent.workspace.path,
        });
        expect(sent).toMatchObject({ held: true, reason: 'busy' });

        const card = item(attention, agent.title);
        await expect(card).toBeVisible({ timeout: HELD_MS });
        await expect(card).toContainText('1 message is held for it.');
        // Tower does not know what a key does there, and says none is safe.
        await expect(card).not.toContainText(/press (esc|enter)/i);
        await expect(machineViewTab(attention, 'Attention')).toHaveText('Attention 1 stuck');
        // Tower's own notice of the same thing lies over the list for its four seconds.
        await expect(attention.locator('.toast')).toHaveCount(0);
        await shot(attention, viewport, 'landing-no-input-box');

        // A reload returns to the list, with the item still there.
        await openButton(attention, agent.title).click();
        await expect(sessionOn(attention, agent).region).toBeVisible();
        await attention.reload();
        await showMachineViewTab(attention, 'Attention');
        await expect(sessionOn(attention, agent).region).toHaveCount(0);
        await expect(card).toBeVisible({ timeout: ON_SCREEN_MS });

        await agent.command({ op: 'close-dialog' });
        await expect(card).toHaveCount(0, { timeout: ON_SCREEN_MS });
        await expect.poll(() => agent.state().taken.map((line) => line.text).join('\n'), { timeout: 20_000 }).toContain('The invented importer is ready for you.');
        await expect(machineViewTab(attention, 'Attention')).toHaveText('Attention');
      });
    });
  });
}
