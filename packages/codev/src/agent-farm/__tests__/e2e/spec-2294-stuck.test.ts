/**
 * Spec 2294: a Stuck item for each terminal that cannot go on without a person, end to end: a real
 * scratch Tower, a real browser, and an architect that is Claude Code's stand-in (`claude-stand-in.ts`),
 * whose dialogs are drawn from recordings of Claude Code. Run only by `playwright.conversation.config.ts`,
 * on its main Tower, beside the conversation suites; every page is opened under `/t/<tower>/`.
 *
 * On a phone first, then on a desktop:
 *   - at the account dialog: the item is on the landing page's Overview and Attention tabs and on the
 *     workspace's own within 5 s (SC1), with what the dialog's choices do and no edit of the decisions
 *     file (SC12); the Workspaces tab says nothing of it (SC9). Open unfolds that session under its card
 *     (Issue #2401), its terminal first and its conversation one press away (SC6); a key typed in it
 *     reaches the agent. Close leaves the list as it was, a half-written comment and the page's place
 *     included (SC7). The dialog answered while the session is open: the card says so, nothing closes,
 *     and the item is gone from every other list (SC4);
 *   - at a permission prompt the agent reported: answered in the session, with the turn running on and no
 *     further report (#1851), the item goes within 20 s (SC4);
 *   - at a panel with no input box, with a message held: the item within 25 s (SC2), in a workspace with
 *     no decisions file; when the box is back, the message is delivered and the item goes.
 *
 * Issue #2401, each of its rules on a phone (390 px) and a desktop (1440 px), with two agents stuck at once:
 *   1. the person folds an open session, nothing else does: the agent no longer stuck, stuck again or its
 *      session ended, the card stays and says so, the last screen kept, and leaves once folded;
 *   2. a new read never disturbs it: an item leaving above it or arriving under it, the terminal is the same
 *      element, keeps the cursor, its scroll and a draft, and the page does not move;
 *   3. narrowing the list to another workspace leaves it open and its card shown; a reload forgets it;
 *   4. pressing another item on the Overview goes to it in the list and leaves the session open;
 *   5. opening brings the card's top into view, Close visible, the session under it, and one session is
 *      open at a time; closing puts the focus back on Open and leaves the page where it is;
 *   6. the session takes a share of what is seen of the list, whose edge shows under it, and the page scrolls
 *      by touch outside the terminal; with the keyboard up it follows the visible area and the terminal's
 *      grid keeps its size.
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
  await agentsScenario(browser, viewport, [options], ([agent], pages) => run(agent, pages));
}

/** A scenario with several agents, each in a workspace of its own, started in the order given. */
async function agentsScenario(
  browser: Browser,
  viewport: Viewport,
  options: ReadonlyArray<{ label: string; decisions: boolean }>,
  run: (agents: Agent[], pages: { open(): Promise<Page>; context: BrowserContext }) => Promise<void>,
): Promise<void> {
  const before = mark(SITE);
  const agents: Agent[] = [];
  for (const option of options) agents.push(await Agent.start(option.label, option.decisions));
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
    await run(agents, { open: () => context.newPage(), context });
    await expectClean(SITE, before, [context]);
  } catch (err) {
    for (const agent of agents) writeFileSync(test.info().outputPath(`stand-in-${agent.name}.json`), JSON.stringify(agent.state(), null, 1));
    throw err;
  } finally {
    await context.close();
    for (const agent of agents) await agent.workspace.deactivate();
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

/** The session open under its card on the landing page (Issue #2401). */
function sessionOn(page: Page, agent: Agent) {
  const region = page.getByRole('region', { name: agent.title, exact: true });
  const card = item(page, agent.title);
  return {
    card,
    region,
    why: card.locator('.decisions-stuck-why'),
    close: card.getByRole('button', { name: `Close ${agent.title}`, exact: true }),
    agentPane: region.locator('.agent-pane'),
    control: region.getByRole('button', { name: 'Conversation view' }),
    conversation: region.locator('.cv-view'),
    terminal: region.locator('.xterm'),
    /** The terminal's screen as text. */
    screen: async () => (await region.locator('.xterm-rows').evaluate((rows) => Array.from(rows.children, (row) => row.textContent ?? ''))).join('\n').replace(/ /g, ' '),
  };
}

interface Box { top: number; bottom: number; height: number; left: number; width: number }

/** Where `target` is on the page; a failure when it is not laid out. */
async function boxOf(target: Locator): Promise<Box> {
  const box = await target.boundingBox();
  if (box === null) throw new Error(`not laid out: ${target}`);
  return { top: box.y, bottom: box.y + box.height, height: box.height, left: box.x, width: box.width };
}

/** The part of the list's panel the person sees: the panel, cut by the visual viewport. */
async function seenOfList(page: Page): Promise<{ top: number; bottom: number; height: number }> {
  return listPanel(page).evaluate((panel) => {
    const rect = panel.getBoundingClientRect();
    const viewport = window.visualViewport!;
    const top = Math.max(rect.top + panel.clientTop, viewport.offsetTop);
    const bottom = Math.min(rect.top + panel.clientTop + panel.clientHeight, viewport.offsetTop + viewport.height);
    return { top, bottom, height: bottom - top };
  });
}

/**
 * Issue #2253's stand-in for the on-screen keyboard: it covers `covered` px of the screen's bottom (the
 * visual viewport shrinks, and the page follows it); 0, it is gone.
 */
async function keyboard(page: Page, covered: number): Promise<void> {
  await page.evaluate((px) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => window.innerHeight - px });
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, get: () => 0 });
    viewport.dispatchEvent(new Event('resize'));
  }, covered);
}

/** The keyboard drawn over what it covers, for a picture; `covered` 0 takes it away. */
async function drawKeyboard(page: Page, covered: number): Promise<void> {
  await page.evaluate((px) => {
    document.querySelector('.issue-2401-keyboard')?.remove();
    if (px === 0) return;
    const band = document.createElement('div');
    band.className = 'issue-2401-keyboard';
    band.textContent = 'on-screen keyboard';
    Object.assign(band.style, {
      position: 'fixed', left: '0', right: '0', bottom: '0', height: `${px}px`, zIndex: '2147483647',
      background: 'rgba(80, 80, 80, 0.92)', color: '#fff', font: '16px sans-serif', pointerEvents: 'none',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    });
    document.body.appendChild(band);
  }, covered);
}

/** A finger's swipe up by `distance` px from (`x`, `y`) on a phone; the wheel on a desktop. */
async function scrollAt(page: Page, viewport: Viewport, x: number, y: number, distance: number): Promise<void> {
  if (!viewport.touch) {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, distance);
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.synthesizeScrollGesture', { x, y, yDistance: -distance, gestureSourceType: 'touch', speed: 1200 });
  } finally {
    await cdp.detach();
  }
}

/**
 * Whether the terminal's last row holding `text` lies wholly in what the person sees of it: the terminal's
 * window, cut by the list's panel and the visual viewport, with no scrolling.
 */
async function rowInSight(region: Locator, text: string): Promise<boolean> {
  return region.evaluate((element, wanted) => {
    const rows = [...element.querySelectorAll('.xterm-rows > div')].filter((row) => (row.textContent ?? '').replace(/\u00a0/g, ' ').includes(wanted));
    const row = rows.at(-1);
    const window_ = element.querySelector('.terminal-keyboard-window');
    const panel = document.getElementById('machine-tab-panel-decisions');
    if (!row || !window_ || !panel) return false;
    const [at, around, list] = [row.getBoundingClientRect(), window_.getBoundingClientRect(), panel.getBoundingClientRect()];
    const viewport = window.visualViewport!;
    const top = Math.max(around.top, list.top, viewport.offsetTop);
    const bottom = Math.min(around.bottom, list.bottom, viewport.offsetTop + viewport.height);
    return at.top >= top - 0.5 && at.bottom <= bottom + 0.5;
  }, text);
}

/** Whether the terminal's cursor is drawn wholly in what the person sees of it. */
async function cursorInSight(region: Locator): Promise<boolean> {
  return region.evaluate((element) => {
    const cursor = element.querySelector('.xterm-rows .xterm-cursor');
    const window_ = element.querySelector('.terminal-keyboard-window');
    const panel = document.getElementById('machine-tab-panel-decisions');
    if (!cursor || !window_ || !panel) return false;
    const [at, around, list] = [cursor.getBoundingClientRect(), window_.getBoundingClientRect(), panel.getBoundingClientRect()];
    const viewport = window.visualViewport!;
    return at.top >= Math.max(around.top, list.top, viewport.offsetTop) - 0.5
      && at.bottom <= Math.min(around.bottom, list.bottom, viewport.offsetTop + viewport.height) + 0.5;
  });
}

/**
 * Tower's notice, raised as the page raises one when an agent gets stuck (`showToast`), lying fixed over
 * the foot of the page for four seconds: its box, once shown.
 */
async function raiseNotice(page: Page): Promise<Box> {
  await page.evaluate(() => (window as unknown as { showToast(message: string): void }).showToast('storefront › main: waiting at a dialog'));
  return boxOf(page.locator('#toast-container .toast').last());
}

/** Whether `point` lies on `box`. */
const on = (box: Box, point: { x: number; y: number }) =>
  point.x >= box.left && point.x <= box.left + box.width && point.y >= box.top && point.y <= box.bottom;

/** The account dialog's choices, and its last row, where it leaves the cursor (hidden). */
const CHOICE = '1. Exit Claude Code';
const DIALOG_FOOT = 'enter to confirm';

/** Mark the terminal's element, to tell it from one drawn again; whether the mark is still there. */
const markTerminal = (terminal: Locator) => terminal.evaluate((element) => { element.setAttribute('data-issue-2401', 'kept'); });
const terminalKept = (terminal: Locator) => terminal.evaluate((element) => element.getAttribute('data-issue-2401') === 'kept');
/** Whether the focus is in the terminal (its own text field). */
const cursorIn = (terminal: Locator) => terminal.evaluate((element) => element.contains(document.activeElement));
/** How far the terminal's own history is scrolled. */
const terminalScroll = (terminal: Locator) => terminal.locator('.xterm-viewport').evaluate((element) => element.scrollTop);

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

        // SC6: one press shows the session there, under its card, on its terminal.
        const watching = await agent.viewers();
        await openButton(attention, agent.title).click();
        const session = sessionOn(attention, agent);
        await expect(session.region).toBeVisible();
        await expect(list(attention)).toBeVisible();
        await expect(session.why).toContainText('it asks which account this session continues under');
        await expect(session.agentPane).toHaveAttribute('data-mode', 'terminal');
        await expect.poll(session.screen).toContain('This session belongs to another account');
        // Under the card, and nothing scrolls sideways.
        expect((await boxOf(session.region)).top).toBeGreaterThanOrEqual((await boxOf(session.card)).bottom);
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
        // Issue #2401: its box uploads to the workspace's own route (here under Codev Cloud's prefix), the
        // same handler as the root's, and the image is taken. Removed again: nothing is sent here.
        const uploads: string[] = [];
        attention.on('response', (response) => {
          const { pathname } = new URL(response.url());
          if (pathname.endsWith('/api/paste-image')) uploads.push(`${response.status()} ${pathname}`);
        });
        await chooseFiles(attention, session.conversation.getByRole('button', { name: 'Attach an image' }), [CIRCLE], viewport.touch);
        const attached = session.conversation.getByRole('list', { name: 'Attached images' }).getByRole('listitem');
        await expect(attached.first()).toHaveAttribute('data-state', 'ready');
        expect(uploads).toHaveLength(1);
        expect(uploads[0]).toMatch(/^200 \/t\/[^/]+\/workspace\/[^/]+\/api\/paste-image$/);
        await session.conversation.getByRole('button', { name: /^Remove/ }).click();
        await expect(attached).toHaveCount(0);
        await session.control.click();
        await expect(session.agentPane).toHaveAttribute('data-mode', 'terminal');

        // SC7: closed, the list as it was, the page where it was, and the page has let go of the terminal.
        const shown = await listPanel(attention).evaluate((panel) => panel.scrollTop);
        await session.close.click();
        await expect(session.region).toHaveCount(0);
        await expect(comment).toHaveValue('Wait for the invented fi');
        expect(await listPanel(attention).evaluate((panel) => panel.scrollTop)).toBe(shown);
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
        await session.close.click();
        await expect(item(attention, agent.title)).toHaveCount(0);
        await expect(list(attention)).toBeFocused();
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

/** Issue #2401: the desktop width the issue asks for, beside the phone's. */
const WIDE: Viewport = { name: 'desktop 1440×900', width: 1440, height: 900, touch: false };

for (const viewport of [PHONE, WIDE]) {
  test.describe(`Issue 2401, ${viewport.name}`, () => {
    // With decisions under the cards, as a list usually has; and with none, in a window 160 px taller (the
    // session's share grows by half of it), so the list is at its end when the session opens and can only
    // scroll back. A list a session cannot bring its card to the top of must hold still as well.
    for (const state of [{ name: 'decisions under them', decisions: true, taller: 0 }, { name: 'the list at its end', decisions: false, taller: 160 }]) {
      test(`rules 1, 2, 5, 6, ${state.name}: one session open under its card, still while the list changes, folded only by the person`, async ({ browser }) => {
        const size = { ...viewport, height: viewport.height + state.taller };
        await agentsScenario(browser, size, [{ label: 'importer', decisions: false }, { label: 'storefront', decisions: state.decisions }], async ([older, agent], { open }) => {
          const attention = await landing(await open(), 'Attention');
          // The pictures are of the list with decisions under the cards.
          const picture = (name: string) => (state.decisions ? shot(attention, viewport, name) : Promise.resolve());
          // The older one first, so its card stands above the other's. The other's screen is full, as a real
          // agent's usually is: earlier output, and the dialog in its last rows.
          await older.command({ op: 'dialog', kind: 'account' });
          await expect(item(attention, older.title)).toBeVisible({ timeout: ON_SCREEN_MS });
          await agent.command({ op: 'fill' });
          await agent.command({ op: 'dialog', kind: 'account' });
          await expect(item(attention, agent.title)).toBeVisible({ timeout: ON_SCREEN_MS });
          expect((await boxOf(item(attention, older.title))).top).toBeLessThan((await boxOf(item(attention, agent.title))).top);
          await picture('2401-folded');

          // Rule 5: opening brings the card's top into view, Close visible, the session under it.
          const session = sessionOn(attention, agent);
          await openButton(attention, agent.title).click();
          await expect(session.region).toBeVisible();
          await expect(session.close).toBeVisible();
          await expect.poll(session.screen).toContain('This session belongs to another account');
          const [card, region, seen] = [await boxOf(session.card), await boxOf(session.region), await seenOfList(attention)];
          expect(card.top).toBeGreaterThanOrEqual(seen.top - 0.5);
          // At the top of the view, unless the list ends before it can come there.
          const scroll = await listPanel(attention).evaluate((panel) => ({ top: panel.scrollTop, end: panel.scrollHeight - panel.clientHeight }));
          const atEnd = scroll.top >= scroll.end - 1;
          if (!atEnd) expect(card.top).toBeLessThan(seen.top + 24);
          if (!state.decisions) expect(atEnd, `the list at its end when the session opens: ${scroll.top} of ${scroll.end}, the card ${card.top}–${card.bottom}, the session to ${region.bottom}, the list seen ${seen.top}–${seen.bottom}`).toBe(true);
          expect(region.top).toBeGreaterThanOrEqual(card.bottom);
          if (viewport.touch) await expect(session.close).toBeFocused();
          else await expect(session.terminal.locator('.xterm-helper-textarea')).toBeFocused();
          // Opened on a full screen, the dialog's choices and its last row are in sight with no scrolling.
          await expect.poll(() => rowInSight(session.region, CHOICE)).toBe(true);
          await expect.poll(() => rowInSight(session.region, DIALOG_FOOT)).toBe(true);
          // There is no second header and no way back but Close.
          await expect(attention.getByRole('button', { name: 'Back to the list' })).toHaveCount(0);

          // Rule 6: a bounded share of what is seen of the list, whose edge shows under it.
          expect(region.height).toBeGreaterThan(seen.height * 0.4);
          expect(region.height).toBeLessThan(seen.height * 0.6);
          expect(region.bottom).toBeLessThan(seen.bottom - 8);
          await picture('2401-open');
          // The page scrolls under a finger (or the wheel) outside the terminal: on the list's edge below it,
          // on where the list has room, back where it ends. On a phone the finger starts on Tower's notice of
          // a stuck agent, which lies over the foot of the page for four seconds just when the person comes to
          // the card: the notice takes no touch.
          let start = { x: region.left + region.width / 2, y: (region.bottom + seen.bottom) / 2 };
          if (viewport.touch) {
            const notice = await raiseNotice(attention);
            start = { x: start.x, y: notice.top + notice.height / 2 };
            expect(start.y, 'the notice lies over the list below the session').toBeGreaterThan(region.bottom + 1);
          }
          const { top: before, end } = await listPanel(attention).evaluate((panel) => ({ top: panel.scrollTop, end: panel.scrollHeight - panel.clientHeight }));
          const onward = before < end - 1;
          if (!state.decisions) expect(onward, `the list at its end, ${before} of ${end}`).toBe(false);
          if (viewport.touch) expect(on(await boxOf(attention.locator('#toast-container .toast').last()), start), 'the swipe starts on the notice').toBe(true);
          await scrollAt(attention, viewport, start.x, start.y, onward ? 120 : -120);
          const scrolledTop = () => listPanel(attention).evaluate((panel) => panel.scrollTop);
          const said = { message: `the list scrolled ${onward ? 'on' : 'back'} by touch outside the terminal, from ${before} of ${end}` };
          if (onward) await expect.poll(scrolledTop, said).toBeGreaterThan(before);
          else await expect.poll(scrolledTop, said).toBeLessThan(before);
          if (viewport.touch && state.decisions) {
            // And what lies under a notice is pressed through it: a decision's row, scrolled under one.
            const notice = await raiseNotice(attention);
            const row = list(attention).getByRole('button', { name: `Show ${agent.name} › main-1`, exact: true });
            const at = await boxOf(row);
            await listPanel(attention).evaluate((panel, by) => { panel.scrollTop += by; }, (at.top + at.height / 2) - (notice.top + notice.height / 2));
            const under = await boxOf(row);
            const point = { x: under.left + under.width / 2, y: under.top + under.height / 2 };
            expect(on(await boxOf(attention.locator('#toast-container .toast').last()), point), 'the row lies under the notice').toBe(true);
            await attention.touchscreen.tap(point.x, point.y);
            const shownRow = list(attention).getByRole('button', { name: `Hide ${agent.name} › main-1`, exact: true });
            await expect(shownRow).toHaveAttribute('aria-expanded', 'true');
            await shownRow.click();
            await expect(row).toHaveAttribute('aria-expanded', 'false');
          }
          await listPanel(attention).evaluate((panel, top) => { panel.scrollTop = top; }, before);
          // The notices raised here are gone before the next pictures.
          if (viewport.touch) await expect(attention.locator('#toast-container .toast')).toHaveCount(0, { timeout: 10_000 });

          if (viewport.touch) {
            // With the keyboard up the session follows what is seen and stays in view; the terminal's grid keeps its size.
            await session.terminal.tap();
            await expect.poll(() => cursorIn(session.terminal)).toBe(true);
            const grid = await boxOf(session.terminal.locator('.xterm-screen'));
            await keyboard(attention, 300);
            await expect.poll(async () => (await seenOfList(attention)).height).toBeLessThan(seen.height - 250);
            const up = await seenOfList(attention);
            await expect.poll(async () => (await boxOf(session.region)).height).toBeLessThan(up.height * 0.6);
            expect((await boxOf(session.region)).height).toBeGreaterThan(up.height * 0.4);
            const regionUp = await boxOf(session.region);
            expect(regionUp.top).toBeGreaterThanOrEqual(up.top - 0.5);
            expect(regionUp.bottom).toBeLessThanOrEqual(up.bottom + 0.5);
            expect((await boxOf(session.terminal.locator('.xterm-screen'))).height).toBe(grid.height);
            // The full screen's last rows, the choices and the row the cursor is left on, are the ones in sight.
            await expect.poll(() => rowInSight(session.region, CHOICE)).toBe(true);
            await expect.poll(() => rowInSight(session.region, DIALOG_FOOT)).toBe(true);
            await drawKeyboard(attention, 300);
            await picture('2401-open-keyboard-up');
            await drawKeyboard(attention, 0);
            await keyboard(attention, 0);
            await expect.poll(async () => (await boxOf(session.region)).height).toBe(region.height);
            expect((await boxOf(session.terminal.locator('.xterm-screen'))).height).toBe(grid.height);
            await session.card.evaluate((element) => element.scrollIntoView({ block: 'start' }));
          }

          // Rule 2: the item above leaves and comes back under it, and a draft waits in the conversation's box:
          // the terminal is the same element, keeps the cursor and its scroll, and the page does not move.
          await session.control.click();
          const box = session.conversation.getByRole('textbox').first();
          await box.fill('A draft the list must not lose');
          await session.control.click();
          await expect(session.agentPane).toHaveAttribute('data-mode', 'terminal');
          if (viewport.touch) await session.terminal.tap();
          else await session.terminal.click();
          await expect.poll(() => cursorIn(session.terminal)).toBe(true);
          await markTerminal(session.terminal);
          const scrolledBack = await terminalScroll(session.terminal);
          // Where the open card is: on screen, how far the list is scrolled, and how far down the list's
          // content it starts (what scrolling does not change).
          const placeOf = () => session.card.evaluate((card) => {
            const panel = document.getElementById('machine-tab-panel-decisions')!;
            const top = card.getBoundingClientRect().top;
            return { top, scroll: panel.scrollTop, end: panel.scrollHeight - panel.clientHeight, content: top - panel.getBoundingClientRect().top + panel.scrollTop };
          });
          const told = (place: { top: number; scroll: number; end: number; content: number }) =>
            `the open card at ${place.top}, ${place.content} down the list, scrolled ${place.scroll} of ${place.end}`;
          const held = await placeOf();
          // The card above it leaves (and with it, where one workspace is left, the workspace menu): the
          // list scrolls all of that away, as far as it was scrolled; only what is left over, with the list
          // then fitting its view, moves the open card up.
          await older.command({ op: 'close-dialog' });
          await expect(item(attention, older.title)).toHaveCount(0, { timeout: ON_SCREEN_MS });
          const gone = await placeOf();
          expect(gone.top, `${told(held)}; then ${told(gone)}`).toBeCloseTo(held.top - Math.max(0, held.content - gone.content - held.scroll), 0);
          // It comes back under the session (and the menu above): the open card does not move.
          await older.command({ op: 'dialog', kind: 'account' });
          await expect(item(attention, older.title)).toBeVisible({ timeout: ON_SCREEN_MS });
          expect((await boxOf(item(attention, older.title))).top).toBeGreaterThan((await boxOf(session.region)).bottom);
          const back = await placeOf();
          expect(back.top, `${told(gone)}; then ${told(back)}`).toBeCloseTo(gone.top, 0);
          expect(await terminalKept(session.terminal)).toBe(true);
          expect(await cursorIn(session.terminal)).toBe(true);
          expect(await terminalScroll(session.terminal)).toBe(scrolledBack);
          await session.control.click();
          await expect(box).toHaveValue('A draft the list must not lose');
          await box.fill('');
          await session.control.click();

          // Rule 5: one at a time; closing puts the focus on Open and leaves the page where it is.
          const other = sessionOn(attention, older);
          await openButton(attention, older.title).click();
          await expect(other.region).toBeVisible();
          await expect(session.region).toHaveCount(0);
          await expect(openButton(attention, agent.title)).toBeVisible();
          const place = await listPanel(attention).evaluate((panel) => panel.scrollTop);
          const cardAt = (await boxOf(other.card)).top;
          await other.close.click();
          await expect(other.region).toHaveCount(0);
          await expect(openButton(attention, older.title)).toBeFocused();
          // Where it was, unless the list, shorter now, ends above that: then at its end.
          const after = await listPanel(attention).evaluate((panel) => ({ top: panel.scrollTop, end: panel.scrollHeight - panel.clientHeight }));
          expect(after.top).toBeCloseTo(Math.min(place, after.end), 0);
          if (place <= after.end) expect((await boxOf(other.card)).top).toBeCloseTo(cardAt, 0);

          // Rule 1: no longer stuck, the card stays and says so; stuck again, why; its session ended, it says so
          // and keeps the last screen. It leaves the list once folded, the focus going to the list.
          await openButton(attention, agent.title).click();
          await expect.poll(session.screen).toContain('This session belongs to another account');
          await agent.command({ op: 'close-dialog' });
          await expect(session.why).toHaveText('It is no longer stuck.', { timeout: ON_SCREEN_MS });
          await expect(session.close).toBeVisible();
          await expect(session.region).toBeVisible();
          await picture('2401-open-no-longer-stuck');
          // Typing at the box in the full screen's last rows (with the keyboard up on a phone): the line typed
          // and the cursor stay in sight, row after row.
          if (viewport.touch) await session.terminal.tap();
          else await session.terminal.click();
          if (viewport.touch) await keyboard(attention, 300);
          // On a phone, the soft keyboard's committed text, as a phone sends it (key presses on an emulated
          // touch device double a capital and each space in the terminal's touch input: see the 2245 suite).
          let typed = '';
          for (const word of ['Look', 'at', 'the', 'invented', 'importer']) {
            if (viewport.touch) await attention.keyboard.insertText(`${word} `);
            else await attention.keyboard.type(`${word} `);
            typed += `${word} `;
            await expect.poll(() => agent.state().box).toBe(typed);
            await expect.poll(() => rowInSight(session.region, typed.trimEnd())).toBe(true);
            await expect.poll(() => cursorInSight(session.region)).toBe(true);
          }
          if (viewport.touch) {
            await drawKeyboard(attention, 300);
            await picture('2401-typing-keyboard-up');
            await drawKeyboard(attention, 0);
            await keyboard(attention, 0);
          }
          await attention.keyboard.press('Control+U');
          await expect.poll(() => agent.state().box).toBe('');
          await agent.command({ op: 'dialog', kind: 'account' });
          await expect(session.why).toContainText('it asks which account this session continues under', { timeout: ON_SCREEN_MS });
          // Its workspace stopped: the agent leaves the read. Tower drops the terminal's socket without
          // closing it, so the page cannot tell an ended session from one no longer stuck (the words for an
          // ended one are held by the unit tests); the card stays, the session's last screen kept.
          await agent.workspace.deactivate();
          await expect(session.why).toHaveText('It is no longer stuck.', { timeout: ON_SCREEN_MS });
          await expect(session.region).toBeVisible();
          expect(await session.screen()).toContain('This session belongs to another account');
          await session.close.click();
          await expect(item(attention, agent.title)).toHaveCount(0);
          await expect(list(attention)).toBeFocused();
        });
      });
    }

    test('rules 3, 4: the menu and a press on the Overview leave the session open; a reload forgets it', async ({ browser }) => {
      await agentsScenario(browser, viewport, [{ label: 'storefront', decisions: true }, { label: 'docs-site', decisions: false }], async ([agent, other], { open }) => {
        const page = await landing(await open(), 'Attention');
        await agent.command({ op: 'dialog', kind: 'account' });
        await other.command({ op: 'dialog', kind: 'account' });
        await expect(item(page, agent.title)).toBeVisible({ timeout: ON_SCREEN_MS });
        await expect(item(page, other.title)).toBeVisible({ timeout: ON_SCREEN_MS });
        const session = sessionOn(page, agent);
        await openButton(page, agent.title).click();
        await expect.poll(session.screen).toContain('This session belongs to another account');
        await markTerminal(session.terminal);

        // Rule 3: narrowed to the other workspace, its card stays shown with the session; the rest is the other's.
        const menu = list(page).getByRole('combobox', { name: 'Workspace', exact: true });
        // Its value is the path as Tower resolves it: chosen by the workspace's name.
        const otherOption = menu.locator('option', { hasText: path.basename(other.workspace.path) });
        await menu.selectOption((await otherOption.getAttribute('value'))!);
        await expect(item(page, other.title)).toBeVisible();
        await expect(list(page).getByText('Ship part 1 of the invented importer?')).toHaveCount(0);
        await expect(session.region).toBeVisible();
        expect(await terminalKept(session.terminal)).toBe(true);
        await menu.selectOption({ index: 0 });
        await expect(list(page).getByText('Ship part 1 of the invented importer?')).toBeVisible();
        expect(await terminalKept(session.terminal)).toBe(true);

        // Rule 4: the other's line on the Overview goes to its card, and the session stays open.
        await showMachineViewTab(page, 'Overview');
        await overviewLine(page, other).getByRole('link').click();
        await expect(machineViewTab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
        await expect(item(page, other.title)).toBeFocused();
        await expect(session.region).toBeVisible();
        expect(await terminalKept(session.terminal)).toBe(true);

        // A reload forgets it.
        await page.reload();
        await showMachineViewTab(page, 'Attention');
        await expect(item(page, agent.title)).toBeVisible({ timeout: ON_SCREEN_MS });
        await expect(session.region).toHaveCount(0);
        await expect(openButton(page, agent.title)).toHaveAttribute('aria-expanded', 'false');
      });
    });
  });
}
