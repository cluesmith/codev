/**
 * Spec 2296: the Tower page's notifications in full Chromium on a real Tower, through
 * `playwright.notifications.config.ts`. A browser context has storage and permissions of its own, so each
 * is one browser to the page and to Tower.
 *
 * The notifications are real: the browser says that it showed each one. The page's `Notification` is wrapped
 * only to record them, since a test cannot see the desktop. A press is the `click` event sent to the real
 * one, since a test cannot press it there.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page, type WebSocket } from '@playwright/test';
import type { DecisionsRequestsResponse, MachineDecisionsReport, NotificationsResponse, NotifyResponse } from '@cluesmith/codev-types';
import { attentionItemCode } from '../../utils/attention-item-code.js';
import { standInFiles, type StandInCommand, type StandInState } from './claude-stand-in.js';
import { standInCommand } from './conversation-input-driver.js';
import type { ConversationSite } from './conversation-tower-driver.js';
import {
  keyedJson, launchWorkspaces, machineManagerAction, machineViewTab, makeWorkspaces, openTower, recordRequests, removeWorkspaces, screenshot,
  setDocumentHidden, showMachineViewTab, stopWorkspaces, type Workspaces,
} from './machine-manager-page.js';
import {
  afxInManager, changeMessages, clearManagerPrompt, comparedOnce, deliveredChanges, forgetNotifications, managerMailReport, mayWriteFrom,
  tellManagerOfChanges, writeRules, type ChangeMessage,
} from './notifications-tower.js';
import { startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';

const TOWER = `http://localhost:${process.env.TOWER_TEST_PORT}`;

/** Milliseconds as seconds, to a tenth. */
const seconds = (ms: number): string => (ms / 1000).toFixed(1);

/** What spaced a message, when a delivery did, timed from `at` (the change) and to the message, `writtenAt`. */
function spacedBy(allowed: { from: number; spacedBy: number | null }, at: number, writtenAt: number, what: string): string {
  if (allowed.spacedBy === null) return '';
  const delivered = allowed.spacedBy - at;
  return `, spaced by a message delivered ${seconds(Math.abs(delivered))} s ${delivered < 0 ? 'before' : 'after'} ${what}: `
    + `${seconds(writtenAt - allowed.from)} s after the spacing let it be written`;
}
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

const TURN_ON = 'Turn on notifications in this browser';
const ON = 'Notifications show in this browser while this page is open in a tab.';
const JUST_TURNED_ON = "You should have just seen one. If not, this computer's settings hide this browser's notifications.";

/** One the page made, as the browser has it. */
interface Made {
  title: string;
  body: string;
  tag: string;
  stays: boolean;
  /** What the browser said of it. */
  events: string[];
}

interface Recorder {
  made: Array<{ notification: Notification; events: string[] }>;
  /** Each time the page asked for permission, whether that was from within a press. */
  asked: boolean[];
}

type RecorderWindow = Window & { __notifications: Recorder; __allow?: () => Promise<void> };

/** Record what the page makes of the browser's own `Notification`, and when it asks to. */
function recorder(): void {
  const page = window as unknown as RecorderWindow;
  const seen: Recorder = { made: [], asked: [] };
  page.__notifications = seen;
  const Real = window.Notification;
  window.Notification = new Proxy(Real, {
    construct(target, args: [string, NotificationOptions?]) {
      const notification = new target(...args);
      const events: string[] = [];
      for (const type of ['show', 'error', 'click', 'close']) notification.addEventListener(type, () => events.push(type));
      seen.made.push({ notification, events });
      return notification;
    },
    get(target, property) {
      if (property !== 'requestPermission') return Reflect.get(target, property, target);
      return async () => {
        seen.asked.push(navigator.userActivation.isActive);
        // The person's answer, which a test gives by allowing it in the browser itself.
        if (page.__allow) await page.__allow();
        return target.permission;
      };
    },
  });
}

/** A browser of its own: whether it allows notifications already, and whether its person would when asked. */
async function newBrowser(browser: Browser, { allowed = false, wouldAllow = false, size = DESKTOP, base = TOWER } = {}): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: base, viewport: size });
  const allow = () => context.grantPermissions(['notifications'], { origin: new URL(base).origin });
  if (allowed) await allow();
  if (wouldAllow) await context.exposeFunction('__allow', allow);
  await context.addInitScript(recorder);
  return context;
}

const line = (page: Page) => page.getByRole('region', { name: 'Notifications in this browser' });

async function openAttention(context: BrowserContext, url = './'): Promise<Page> {
  const page = await context.newPage();
  await openTower(page, url);
  await showMachineViewTab(page, 'Attention');
  return page;
}

/** A browser that allows notifications, with a page (`url`) open on the Attention tab and notifications on. */
async function turnedOn(browser: Browser, options: Parameters<typeof newBrowser>[1] = {}, url = './'): Promise<{ context: BrowserContext; page: Page }> {
  const context = await newBrowser(browser, { allowed: true, ...options });
  const page = await openAttention(context, url);
  await line(page).getByRole('button', { name: TURN_ON }).click();
  await expect(line(page)).toContainText(ON);
  return { context, page };
}

async function made(page: Page): Promise<Made[]> {
  return page.evaluate(() => (window as unknown as RecorderWindow).__notifications.made.map(({ notification, events }) => ({
    title: notification.title, body: notification.body, tag: notification.tag, stays: notification.requireInteraction, events: [...events],
  })));
}

/** The titles of those that the browser itself said it showed, but for the one that says they are on. */
async function shownTitles(...pages: Page[]): Promise<string[]> {
  const all = (await Promise.all(pages.map(made))).flat();
  return all.filter((one) => one.events.includes('show') && one.title !== 'Notifications are on').map((one) => `${one.title}: ${one.body}`);
}

/** What `afx notify` asks of Tower, with the answer it waits for. */
async function notify(from: Page, text: string, item?: string): Promise<NotifyResponse> {
  const sent = await keyedJson<NotifyResponse>(from, './api/notifications', { text, item, from: 'person' });
  expect(sent.status).toBe(200);
  return sent.json;
}

const status = async (from: Page): Promise<NotificationsResponse> => (await keyedJson<NotificationsResponse>(from, './api/notifications')).json;

/** Nothing of the page is cut off, and it does not scroll sideways. */
async function fits(page: Page): Promise<void> {
  expect(await page.evaluate(() => {
    const panel = document.getElementById('machine-tab-panel-decisions')!;
    return [document.documentElement.scrollWidth - document.documentElement.clientWidth, panel.scrollWidth - panel.clientWidth];
  })).toEqual([0, 0]);
}

/** Phone width first, then desktop, with the line in view. */
async function pictures(page: Page, name: string): Promise<void> {
  for (const [size, at] of [[PHONE, 'phone'], [DESKTOP, 'desktop']] as const) {
    await page.setViewportSize(size);
    await line(page).scrollIntoViewIfNeeded();
    await expect(line(page)).toBeInViewport({ ratio: 1 });
    await fits(page);
    await screenshot(page, `${name}-${at}`);
  }
}

/** The person's press on the `nth` the page made, sent to the browser's own notification. */
async function press(page: Page, nth = -1): Promise<void> {
  await page.evaluate((n) => (window as unknown as RecorderWindow).__notifications.made.at(n)!.notification.dispatchEvent(new Event('click')), nth);
}

/** The page's own message at its corner. */
const message = (page: Page) => page.getByRole('region', { name: 'What you missed' });

/** A browser to send from. It has only the Machine Manager's pane open, so it never shows one itself. */
let sender: Page;

test.beforeEach(async ({ browser }) => {
  forgetNotifications();
  const context = await browser.newContext({ baseURL: TOWER });
  sender = await context.newPage();
  await openTower(sender, './?pane=manager');
});

test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
});

test.describe('Spec 2296: turning them on', () => {
  test('a browser never asked: loading asks nothing, and an ordinary event shows only its message in the page', async ({ browser }) => {
    const context = await newBrowser(browser);
    const page = await openAttention(context);
    const requests = recordRequests(page);
    await expect(line(page)).toHaveText(TURN_ON);
    expect(await page.evaluate(() => Notification.permission)).toBe('default');

    const sent = await keyedJson<{ success: boolean }>(page, './api/notify', { type: 'info', title: 'Builder started', body: 'spir-44' });
    expect(sent).toEqual({ status: 200, json: { success: true } });
    await expect(page.locator('#toast-container .toast').filter({ hasText: 'Builder started: spir-44' })).toBeVisible();

    expect(await page.evaluate(() => (window as unknown as RecorderWindow).__notifications)).toEqual({ made: [], asked: [] });
    // It asks Tower for what its own message would show, and turns nothing on.
    expect(requests.filter((url) => url.includes('/api/notifications') && !url.endsWith('/api/notifications/take'))).toEqual([]);
    expect((await status(page)).targets).toEqual([]);
    await pictures(page, 'off');
  });

  test('the press asks, by keyboard too; then a first one shows, Tower has the browser on, and the line says so', async ({ browser }) => {
    const context = await newBrowser(browser, { wouldAllow: true });
    const page = await openAttention(context);
    await line(page).getByRole('button', { name: TURN_ON }).focus();
    await page.keyboard.press('Enter');
    await expect(line(page)).toContainText(JUST_TURNED_ON);
    await expect(line(page)).toContainText(ON);
    // The button that turned them on turns them off, and still has the focus.
    await expect(line(page).getByRole('button', { name: 'Turn off' })).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as RecorderWindow).__notifications.asked)).toEqual([true]);
    await expect.poll(() => made(page)).toEqual([expect.objectContaining({ title: 'Notifications are on', events: ['show'] })]);
    const { targets } = await status(page);
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ name: expect.stringMatching(/^Chrome on /), channel: 'browser-tab' });
    await pictures(page, 'just-turned-on');

    // Loaded again it is on, with nothing asked and nothing shown.
    await page.reload();
    await showMachineViewTab(page, 'Attention');
    await expect(line(page)).toHaveText(`${ON}Turn off`);
    expect(await page.evaluate(() => (window as unknown as RecorderWindow).__notifications.asked)).toEqual([]);
    expect(await made(page)).toEqual([]);
    await pictures(page, 'on');
  });

  test('a permission given long ago turns nothing on, and shows no event', async ({ browser }) => {
    const context = await newBrowser(browser, { allowed: true });
    const page = await openAttention(context);
    await expect(line(page)).toHaveText(TURN_ON);
    expect(await notify(sender, 'Only the page shows it')).toMatchObject({ targets: 0, shown: [{ channel: 'page' }] });
    expect(await made(page)).toEqual([]);
    await expect(line(page)).toHaveText(TURN_ON);
  });

  test('Turn off: Tower has it off, and what comes then shows in no browser', async ({ browser }) => {
    const { page } = await turnedOn(browser);
    await line(page).getByRole('button', { name: 'Turn off' }).click();
    await expect(line(page)).toHaveText(TURN_ON);
    expect((await status(page)).targets).toEqual([]);
    expect(await notify(sender, 'After it was turned off')).toMatchObject({ targets: 0, shown: [{ channel: 'page' }] });
    expect(await shownTitles(page)).toEqual([]);
    await expect(message(page)).toContainText('After it was turned off');
  });
});

test.describe('Spec 2296: where it shows', () => {
  test('from a tab behind another, for real, until it is pressed or closed', async ({ browser }) => {
    const { context, page } = await turnedOn(browser);
    const other = await context.newPage();
    await other.goto('about:blank');
    await other.bringToFront();
    await setDocumentHidden(page, true);
    const sent = await notify(sender, 'shop asks which cover to print');
    expect(sent).toMatchObject({ state: 'shown', targets: 1, shown: [{ name: expect.stringMatching(/^Chrome on /), channel: 'browser-tab' }] });
    const [, one] = await made(page);
    expect(one).toEqual({ title: 'Codev', body: 'shop asks which cover to print', tag: expect.any(String), stays: true, events: ['show'] });

    await press(page);
    await expect.poll(async () => (await status(sender)).recent[0].shows.map((show) => show.state)).toEqual(['pressed']);
  });

  test('three tabs of one browser show one between them; two browsers show one each', async ({ browser }) => {
    const laptop = await turnedOn(browser);
    const tabs = [laptop.page, await openAttention(laptop.context), await openAttention(laptop.context)];
    // Each tab knows without a press of its own.
    for (const tab of tabs) await expect(line(tab)).toContainText(ON);
    const desk = await turnedOn(browser);
    for (let i = 1; i <= 3; i++) {
      const sent = await notify(sender, `Number ${i}`);
      expect(sent).toMatchObject({ state: 'shown', targets: 2 });
    }
    const all = ['Codev: Number 1', 'Codev: Number 2', 'Codev: Number 3'];
    await expect.poll(async () => (await shownTitles(...tabs)).sort()).toEqual(all);
    await expect.poll(() => shownTitles(desk.page)).toEqual(all);
    const { recent } = await status(sender);
    expect(recent.map((one) => one.shows.length)).toEqual([2, 2, 2]);
  });

  test('with no page open it waits, and shows once when one opens; more than three show as one', async ({ browser }) => {
    const { context, page } = await turnedOn(browser);
    await page.close();
    expect(await notify(sender, 'While it was closed')).toMatchObject({ state: 'waiting', shown: [], targets: 1 });
    const opened = await openAttention(context);
    await expect.poll(() => shownTitles(opened)).toEqual(['Codev: While it was closed']);
    const again = await openAttention(context);
    await expect(line(again)).toContainText(ON);
    expect(await made(again)).toEqual([]);
    await opened.close();
    await again.close();

    for (const n of [1, 2, 3, 4]) await notify(sender, `Waiting ${n}`);
    const later = await openAttention(context);
    await expect.poll(() => shownTitles(later)).toEqual(['4 notifications while this page was closed: ']);
    await expect.poll(async () => (await status(sender)).recent.slice(0, 4).map((one) => one.state)).toEqual(['shown', 'shown', 'shown', 'shown']);
  });

  test("shown from the Machine Manager's pane alone, and not asked of a page that was never on", async ({ browser }) => {
    const { context, page } = await turnedOn(browser);
    await page.close();
    const managerOnly = await context.newPage();
    await openTower(managerOnly, './?pane=manager');
    expect((await notify(sender, 'From the pane')).state).toBe('shown');
    expect(await shownTitles(managerOnly)).toEqual(['Codev: From the pane']);
    expect(await made(sender).catch(() => [])).toEqual([]);
  });
});

test.describe('Spec 2296: what stands in the way', () => {
  test('a browser that refuses, or cannot, says so, with no button', async ({ browser }) => {
    const blocked = await newBrowser(browser);
    await blocked.addInitScript(() => Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'denied' }));
    const page = await openAttention(blocked);
    await expect(line(page)).toHaveText('This browser blocks notifications for this page. Its site settings can allow them.');
    await pictures(page, 'blocked');

    const absent = await browser.newContext({ baseURL: TOWER });
    await absent.addInitScript(() => { delete (window as { Notification?: unknown }).Notification; });
    const cannot = 'This browser cannot show notifications from a page. What you missed shows here when you open it.';
    const without = await openAttention(absent);
    await expect(line(without)).toHaveText(cannot);
    await pictures(without, 'cannot-show');

    // As Chrome on Android: it has one, allows it, and throws when a page makes one.
    const throws = await newBrowser(browser, { allowed: true });
    await throws.addInitScript(() => {
      window.Notification = new Proxy(window.Notification, { construct() { throw new TypeError('Illegal constructor'); } });
    });
    const tried = await openAttention(throws);
    await line(tried).getByRole('button', { name: TURN_ON }).click();
    await expect(line(tried)).toHaveText(cannot);
    await expect.poll(async () => (await status(tried)).targets).toEqual([]);
    await tried.reload();
    await showMachineViewTab(tried, 'Attention');
    await expect(line(tried)).toHaveText(cannot);
  });

  test('neither https nor this computer', async ({ browser }) => {
    const standIn = await startPrefixStandIn({ towerPort: Number(process.env.TOWER_TEST_PORT), tower: 'plain', host: 'tower.example' });
    try {
      const context = await newBrowser(browser, { base: standIn.base });
      const page = await openAttention(context);
      expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
      await expect(line(page)).toHaveText('Browsers allow notifications only on https, or on the computer Tower runs on.');
      await pictures(page, 'not-https');
    } finally {
      await standIn.close();
    }
  });

  test('the Machine Manager: stopped, not told of changes, and off', async ({ browser }) => {
    const { context, page } = await turnedOn(browser);
    await page.reload();
    await showMachineViewTab(page, 'Attention');
    await expect(line(page)).toHaveText(`${ON}Turn off`);
    try {
      expect(await machineManagerAction(page, 'stop')).toBeLessThan(400);
      // The page's own status poll says that it stopped: nobody looked away or pressed anything.
      await expect(line(page)).toHaveText(`${ON}Turn offThe Machine Manager is not listening now, so it is not choosing any.`, { timeout: 20_000 });
      await pictures(page, 'on-manager-stopped');
    } finally {
      await machineManagerAction(page, 'start');
    }
    await expect(line(page)).toHaveText(`${ON}Turn off`, { timeout: 20_000 });

    try {
      tellManagerOfChanges(false);
      await setDocumentHidden(page, true);
      await setDocumentHidden(page, false);
      await expect(line(page)).toHaveText(`${ON}Turn offThe Machine Manager is not told of changes (attentionChanges is off in this Tower's configuration).`);
      await pictures(page, 'on-manager-not-told');
    } finally {
      tellManagerOfChanges(true);
    }

    // This Tower's Machine Manager is on from the start, so "off" is put in Tower's answer.
    const off = await context.newPage();
    await off.route('**/api/notifications/take', async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...await answer.json(), manager: 'off' } });
    });
    await openTower(off);
    await showMachineViewTab(off, 'Attention');
    await expect(line(off)).toHaveText(`${ON}Turn offThe Machine Manager is off on this Tower, so none are sent.`);
    await pictures(off, 'on-manager-off');
  });

  test('Tower not answering: what could not be read is said, and why; a press that fails says so beside its button', async ({ browser }) => {
    const { context, page } = await turnedOn(browser);
    await context.route('**/api/notifications/**', (route) => route.abort());
    await page.reload();
    await showMachineViewTab(page, 'Attention');
    await expect(line(page)).toContainText('Whether notifications are on in this browser could not be read: Tower could not be reached');
    await expect(line(page).getByRole('button')).toHaveCount(0);

    const other = await newBrowser(browser, { allowed: true });
    await other.route('**/api/notifications/**', (route) => route.abort());
    const pressed = await openAttention(other);
    await line(pressed).getByRole('button', { name: TURN_ON }).click();
    await expect(line(pressed)).toContainText('Notifications could not be turned on: Tower could not be reached');
    expect(await made(pressed)).toEqual([]);
    await pictures(pressed, 'could-not-turn-on');
  });
});

test.describe('Spec 2296: pressing one', () => {
  let workspaces: Workspaces;
  let shop: string;
  let books: string;
  let standIn: PrefixStandIn;

  const decisionsFile = (workspace: string) => path.join(workspace, 'codev', 'state', 'pending-decisions.md');
  function writeItems(workspace: string, ...ids: string[]): void {
    fs.mkdirSync(path.dirname(decisionsFile(workspace)), { recursive: true });
    fs.writeFileSync(decisionsFile(workspace), `# Pending owner decisions\n\n## Open\n\n${ids.map((id, i) => `### ${id} · 2026-12-1${i} 9:38 pm PT · Which cover should ${id} print?\n\n- **Problem:** two covers fit, and only one can be printed.\n\n**Your word:** \`blue\` / \`green\`\n`).join('\n')}`);
  }
  const ALL = Array.from({ length: 8 }, (_, i) => `main-${i + 1}`);

  test.beforeAll(async ({ browser }) => {
    workspaces = makeWorkspaces('notifications', ['shop', 'books']);
    [shop, books] = workspaces.paths;
    writeItems(shop, ...ALL);
    writeItems(books, 'main-7');
    const page = await browser.newPage({ baseURL: TOWER });
    await openTower(page, './?pane=manager');
    await launchWorkspaces(page, workspaces.paths);
    await page.close();
    standIn = await startPrefixStandIn({ towerPort: Number(process.env.TOWER_TEST_PORT), tower: 'home-tower', tunnelMarker: true });
  });

  test.beforeEach(() => { writeItems(shop, ...ALL); });

  test.afterAll(async ({ browser }) => {
    await standIn?.close();
    const page = await browser.newPage({ baseURL: TOWER });
    try {
      await openTower(page, './?pane=manager');
      if (workspaces) await stopWorkspaces(page, workspaces.paths);
    } finally {
      await page.close();
      removeWorkspaces(workspaces);
    }
  });

  const panel = (page: Page) => page.getByRole('tabpanel', { name: /^Attention/ });

  /** Where the press ends: on the Attention tab, with the item open, in view and focused. */
  async function isOpen(page: Page, id: string, workspace = 'shop'): Promise<void> {
    const chevron = panel(page).getByRole('button', { name: `Hide ${workspace} › ${id}`, exact: true });
    await expect(chevron).toBeFocused();
    await expect(chevron).toBeInViewport();
    await expect(panel(page).getByText('two covers fit, and only one can be printed.').first()).toBeVisible();
    await expect(machineViewTab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
  }

  const about = (id: string, text: string, workspace = shop) => notify(sender, text, attentionItemCode(workspace, id));

  test('from another tab of the page, hidden behind another window: the Attention tab, with the item open', async ({ browser }) => {
    const { page } = await turnedOn(browser);
    await showMachineViewTab(page, 'Workspaces');
    await setDocumentHidden(page, true);
    expect((await about('main-6', 'It waits on the cover')).state).toBe('shown');
    expect((await made(page)).at(-1)).toMatchObject({ title: 'shop · main-6', body: 'It waits on the cover' });
    await press(page);
    // What a browser does when the press brings the tab forward.
    await setDocumentHidden(page, false);
    await isOpen(page, 'main-6');
    await screenshot(page, 'pressed-desktop');
    await expect.poll(async () => (await status(sender)).recent[0].shows.map((show) => show.state)).toEqual(['pressed']);

    // Pressed here, so a browser opened later does not show it.
    const later = await turnedOn(browser);
    await later.page.reload();
    await showMachineViewTab(later.page, 'Attention');
    await expect(line(later.page)).toContainText(ON);
    expect(await made(later.page)).toEqual([]);
    await expect(message(later.page)).toHaveCount(0);
  });

  test("from the Machine Manager's pane at phone width, and from that pane alone", async ({ browser }) => {
    // The two panes (Issue #2376), the Machine Manager's behind the phone's switch.
    const { context, page } = await turnedOn(browser, { size: PHONE }, './?pane=both');
    await page.getByRole('button', { name: 'Machine Manager', exact: true }).click();
    await expect(panel(page)).toBeHidden();
    await about('main-5', 'It waits on the cover');
    await press(page);
    await isOpen(page, 'main-5');
    await fits(page);
    await screenshot(page, 'pressed-phone');
    await page.close();

    const alone = await context.newPage();
    const terminalSockets: WebSocket[] = [];
    alone.on('websocket', (ws) => { if (ws.url().includes('/ws/terminal/')) terminalSockets.push(ws); });
    await alone.setViewportSize(DESKTOP);
    await openTower(alone, './?pane=manager&x=1');
    await expect.poll(() => terminalSockets.length).toBeGreaterThan(0);
    await about('main-4', 'From the pane alone');
    await press(alone);
    await isOpen(alone, 'main-4');
    expect(new URL(alone.url()).search).toBe('?x=1');
    // The page it becomes is the page as served, the tabs alone (Issue #2376), and the Machine Manager's pane
    // is taken down with its terminal's connection, as on a page served as the tabs.
    await expect(alone.locator('#tabs-column')).toBeVisible();
    await expect(alone.locator('#machine-manager-column')).toBeHidden();
    await expect(alone.locator('#machine-manager-column .codev-mm-pane')).toHaveCount(0);
    await expect.poll(() => terminalSockets.filter((ws) => !ws.isClosed()).length).toBe(0);
  });

  test('a request, opened the same way', async ({ browser }) => {
    const enc = Buffer.from(shop).toString('base64url');
    const asked = await keyedJson<DecisionsRequestsResponse>(sender, `./workspace/${enc}/api/decisions/requests`, { text: 'Please price the green cover', requestId: randomUUID() });
    if (!asked.json.ok) throw new Error(asked.json.message);
    const id = asked.json.id!;
    try {
      const { page } = await turnedOn(browser);
      await showMachineViewTab(page, 'Overview');
      await about(id, 'main has priced it');
      expect((await made(page)).at(-1)!.title).toBe('shop · request: Please price the green cover');
      await press(page);
      await expect(panel(page).getByRole('button', { name: "Hide shop's request: Please price the green cover" })).toBeFocused();

      const done = await keyedJson<DecisionsRequestsResponse>(sender, `./workspace/${enc}/api/decisions/requests/done`, { id });
      expect(done.json.ok).toBe(true);
      await press(page);
      await expect(panel(page)).toContainText("shop's request is no longer open.");
    } finally {
      await keyedJson(sender, `./workspace/${enc}/api/decisions/requests/done`, { id });
    }
  });

  test('a tracked request: the press opens the Tracking group and its row, also once the person shut both (Spec 2299)', async ({ browser }) => {
    const enc = Buffer.from(shop).toString('base64url');
    const title = 'Please weigh the blue cover';
    const asked = await keyedJson<DecisionsRequestsResponse>(sender, `./workspace/${enc}/api/decisions/requests`, { text: title, requestId: randomUUID() });
    if (!asked.json.ok) throw new Error(asked.json.message);
    const id = asked.json.id!;
    try {
      const answered = await keyedJson<{ ok: boolean; message?: string }>(sender, `./workspace/${enc}/api/decisions/answer`, { id, number: 1, answer: 'It weighs 40 g.', from: 'main' });
      expect(answered.json.ok, answered.json.message).toBe(true);
      const tracked = await keyedJson<DecisionsRequestsResponse>(sender, `./workspace/${enc}/api/decisions/requests/track`, { id });
      if (!tracked.json.ok) throw new Error(tracked.json.message);
      expect(tracked.json.requests.tracked?.map((each) => each.id)).toEqual([id]);

      const { page } = await turnedOn(browser);
      await showMachineViewTab(page, 'Overview');
      const group = panel(page).locator('.codev-machine-decisions__tracking');
      const chevron = (shown: 'Hide' | 'Show') => group.getByRole('button', { name: `${shown} shop's request: ${title}`, exact: true });
      await about(id, 'main has weighed it');
      expect((await made(page)).at(-1)!.title).toBe(`shop · request: ${title}`);
      await press(page);
      await expect(group).toHaveJSProperty('open', true);
      await expect(chevron('Hide')).toBeFocused();
      await expect(chevron('Hide')).toBeInViewport();
      await screenshot(page, 'pressed-tracked');

      // The person folds the row and shuts the group; the next press opens both again.
      await chevron('Hide').click();
      await group.locator('summary').click();
      await expect(group).toHaveJSProperty('open', false);
      await showMachineViewTab(page, 'Overview');
      await about(id, 'main has weighed it again');
      await press(page);
      await expect(group).toHaveJSProperty('open', true);
      await expect(chevron('Hide')).toBeFocused();
    } finally {
      await keyedJson(sender, `./workspace/${enc}/api/decisions/requests/done`, { id });
    }
  });

  test("a stuck terminal, drawn by #2294's stand-in at the account dialog: the Machine Manager is told, the press rings its card; cleared before the press, the tab says so (Spec 2294)", async ({ browser }) => {
    test.setTimeout(240_000);
    // A workspace of its own, so the other presses' lists have no Stuck group above them.
    const own = makeWorkspaces('notifications-stuck', ['desk']);
    const [desk] = own.paths;
    const standIn = standInCommand({ root: own.root } as ConversationSite);
    fs.mkdirSync(path.join(desk, '.codev'), { recursive: true });
    // This suite's Tower runs every architect on the default as its own stub (`TOWER_ARCHITECT_CMD`), main among
    // them, so the stand-in is a second architect, started on a profile, which the stub never replaces.
    fs.writeFileSync(path.join(desk, '.codev', 'config.json'), JSON.stringify({
      profiles: { 'stand-in': { command: [standIn], harness: 'claude', for: ['architect'] } },
    }));
    const files = standInFiles(desk, 'clerk');
    const command = async (one: StandInCommand): Promise<void> => {
      fs.appendFileSync(files.commands, `${JSON.stringify(one)}\n`);
      const wanted = fs.readFileSync(files.commands, 'utf8').split('\n').filter((line) => line !== '').length;
      await expect.poll(() => (JSON.parse(fs.readFileSync(files.state, 'utf8')) as StandInState).done, { message: `the stand-in carries out ${one.op}` }).toBeGreaterThanOrEqual(wanted);
    };
    const stuckIds = async (): Promise<string[]> => {
      const read = await keyedJson<MachineDecisionsReport>(sender, './api/machine/decisions');
      return read.json.workspaces.find((ws) => ws.path === desk)?.stuck?.map((terminal) => terminal.id) ?? [];
    };
    const ID = 'stuck.architect.clerk';
    try {
      await launchWorkspaces(sender, [desk]);
      const added = await keyedJson<{ success: boolean; error?: string }>(
        sender, `./api/workspaces/${Buffer.from(desk).toString('base64url')}/architects`, { name: 'clerk', launch: { profile: 'stand-in' } });
      expect(added.json.success, added.json.error).toBe(true);
      await expect.poll(() => fs.existsSync(files.state), { message: 'the stand-in starts', timeout: 30_000 }).toBe(true);
      // A retry runs on the same Tower, whose inbox still holds an earlier attempt's message about clerk: only one
      // written after this attempt's dialog counts.
      const asked = Date.now();
      await command({ op: 'dialog', kind: 'account' });
      const stuckAt = Date.now();
      await expect.poll(stuckIds, { message: 'Tower finds it stuck', timeout: 20_000 }).toEqual([ID]);

      // The Machine Manager is told, in a line that names the terminal and gives the code to notify it by. The plan's
      // bound, 40 s to its inbox, counts from when Tower may write: a message delivered in the minute before spaces
      // the next, and that delivery may come after the dialog, while Tower gathers.
      const names = (m: ChangeMessage) => m.createdAt >= asked
        && m.text.includes('] desk · stuck since ') && m.text.includes(' · architect clerk · appeared: ');
      let told: string | undefined;
      let seen = -1;
      try {
        await expect.poll(async () => {
          const delivered = changeMessages().filter((m) => m.status === 'delivered');
          told = delivered.find(names)?.text;
          if (told === undefined && delivered.length !== seen) {
            seen = delivered.length;
            await clearManagerPrompt();
          }
          return told !== undefined;
        }, { timeout: 100_000, intervals: [1_000] }).toBe(true);
      } catch (err) {
        throw new Error(`No message told the Machine Manager that clerk in desk is stuck:\n${managerMailReport()}`, { cause: err });
      }
      const inboxAt = Math.min(...changeMessages().filter(names).map((m) => m.createdAt));
      const toldFrom = mayWriteFrom(stuckAt, inboxAt);
      const toldIn = `in the inbox ${seconds(inboxAt - stuckAt)} s after the dialog${spacedBy(toldFrom, stuckAt, inboxAt, 'it')}`;
      test.info().annotations.push({ type: 'told', description: toldIn });
      console.log(`clerk's Stuck item: ${toldIn}`);
      expect(inboxAt - toldFrom.from).toBeLessThanOrEqual(40_000);
      expect(/\[([0-9a-f]{8})\] desk · stuck since /.exec(told!)?.[1]).toBe(attentionItemCode(desk, ID));

      const { page } = await turnedOn(browser);
      await showMachineViewTab(page, 'Overview');
      await about(ID, 'clerk is at a dialog only you can answer', desk);
      expect((await made(page)).at(-1)!.title).toBe('desk · architect clerk is stuck');
      await press(page);
      const card = panel(page).locator(`[data-row-key='stuck:${JSON.stringify([desk, ID])}'] .decisions-card`);
      await expect(machineViewTab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
      await expect(card).toBeFocused();
      await expect(card).toBeInViewport();
      await expect(card).toHaveAttribute('data-linked', '');
      await screenshot(page, 'pressed-stuck');

      // The person answers the dialog between the showing and the press.
      await showMachineViewTab(page, 'Overview');
      await about(ID, 'clerk is still at the dialog', desk);
      await command({ op: 'close-dialog' });
      const clearedAt = Date.now();
      await expect.poll(stuckIds, { message: 'Tower finds it no longer stuck', timeout: 20_000 }).toEqual([]);
      await press(page);
      await expect(panel(page).getByText('architect clerk in desk is no longer stuck.')).toBeInViewport();

      // Its clearing is told too, held or delivered, under the same bound, counted the same way: the message about
      // it appearing, delivered within the minute, spaces this one.
      const clears = (text: string) => text.includes('] desk · stuck since ') && text.includes(' · architect clerk · ') && text.includes('cleared');
      try {
        await expect.poll(() => changeMessages().some((m) => m.createdAt >= clearedAt && clears(m.text)), { timeout: 100_000, intervals: [1_000] }).toBe(true);
      } catch (err) {
        throw new Error(`No message told the Machine Manager that clerk in desk is no longer stuck:\n${managerMailReport()}`, { cause: err });
      }
      const clearedInboxAt = Math.min(...changeMessages().filter((m) => m.createdAt >= clearedAt && clears(m.text)).map((m) => m.createdAt));
      const cleared = mayWriteFrom(clearedAt, clearedInboxAt);
      const clearedIn = `in the inbox ${seconds(clearedInboxAt - clearedAt)} s after the dialog closed${spacedBy(cleared, clearedAt, clearedInboxAt, 'it closed')}`;
      test.info().annotations.push({ type: 'cleared', description: clearedIn });
      console.log(`clerk's Stuck item cleared: ${clearedIn}`);
      expect(clearedInboxAt - cleared.from).toBeLessThanOrEqual(40_000);
    } finally {
      await stopWorkspaces(sender, [desk]);
      removeWorkspaces(own);
    }
  });

  test('an item closed, and a workspace stopped, between the showing and the press: the tab says so', async ({ browser }) => {
    const { page } = await turnedOn(browser);
    await about('main-3', 'It waits on the cover');
    await about('main-7', 'It waits on the cover', books);
    writeItems(shop, 'main-1');
    await press(page, 1);
    await expect(panel(page).getByText('main-3 is no longer open.')).toBeInViewport();
    await screenshot(page, 'no-longer-open-desktop');
    try {
      await stopWorkspaces(sender, [books]);
      await press(page, 2);
      await expect(panel(page)).toContainText('books is not running.');
      await expect(panel(page)).not.toContainText('main-3 is no longer open.');
      await page.setViewportSize(PHONE);
      await fits(page);
      await screenshot(page, 'not-running-phone');
    } finally {
      await launchWorkspaces(sender, [books]);
    }
    // True no more, so it is said no more; and nothing opens by itself.
    await expect(panel(page)).not.toContainText('books is not running.', { timeout: 20_000 });
    await expect(panel(page).getByRole('button', { name: 'Show books › main-7' })).toBeVisible();
  });

  test('one about no item changes nothing in the page; several shown as one lead to the Attention tab', async ({ browser }) => {
    const { context, page } = await turnedOn(browser);
    await showMachineViewTab(page, 'Workspaces');
    await notify(sender, 'Nothing to open');
    await press(page);
    await expect.poll(async () => (await status(sender)).recent[0].shows.map((show) => show.state)).toEqual(['pressed']);
    await expect(machineViewTab(page, 'Workspaces')).toHaveAttribute('aria-selected', 'true');
    await page.close();
    for (const id of ['main-1', 'main-2', 'main-3', 'main-4']) await about(id, 'It waits on the cover');
    const opened = await context.newPage();
    await openTower(opened);
    await showMachineViewTab(opened, 'Overview');
    await expect.poll(() => shownTitles(opened)).toEqual(['4 notifications while this page was closed: ']);
    await press(opened);
    await expect(machineViewTab(opened, 'Attention')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(async () => (await status(sender)).recent.slice(0, 4).map((one) => one.shows[0].state)).toEqual(['pressed', 'pressed', 'pressed', 'pressed']);
  });

  test('a browser that cannot show one, at phone width: what waited shows in the page on opening, and leads to the item', async ({ browser }) => {
    for (const id of ['main-1', 'main-2', 'main-3', 'main-4', 'main-5']) expect((await about(id, `Ask ${id} again`)).state).toBe('waiting');
    const phone = await browser.newContext({ baseURL: TOWER, viewport: PHONE });
    await phone.addInitScript(() => { delete (window as { Notification?: unknown }).Notification; });
    const page = await phone.newPage();
    await openTower(page);
    await expect(message(page).getByRole('listitem')).toHaveText(['shop · main-5 Ask main-5 again', 'shop · main-4 Ask main-4 again', 'shop · main-3 Ask main-3 again']);
    await expect(message(page)).toContainText('and 2 more');
    await expect(message(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await screenshot(page, 'what-waited-phone');
    await page.setViewportSize(DESKTOP);
    await screenshot(page, 'what-waited-desktop');
    await page.setViewportSize(PHONE);
    await expect.poll(async () => (await status(sender)).recent.slice(0, 5).flatMap((one) => one.shows.map((show) => `${show.channel} ${show.state}`))).toEqual(Array(5).fill('page shown'));

    await message(page).getByRole('button', { name: /main-4/ }).click();
    await isOpen(page, 'main-4');
    await screenshot(page, 'what-waited-pressed-phone');
    await expect(message(page).getByRole('listitem')).toHaveCount(3);
    await message(page).getByRole('button', { name: 'Close' }).focus();
    await page.keyboard.press('Escape');
    await expect(message(page)).toHaveCount(0);
    await expect.poll(async () => (await status(sender)).recent.slice(0, 5).map((one) => one.shows[0].state)).toEqual(['closed', 'pressed', 'closed', 'closed', 'closed']);
    // Closed is closed: loaded again, none of it comes back, and nothing was turned on.
    await page.reload();
    await showMachineViewTab(page, 'Attention');
    await expect(line(page)).toContainText('This browser cannot show notifications from a page.');
    await expect(message(page)).toHaveCount(0);
    expect((await status(sender)).targets).toEqual([]);
  });

  test('with notifications off, one shows in the page at once, and they stay off', async ({ browser }) => {
    const page = await openAttention(await newBrowser(browser));
    expect(await about('main-2', 'It waits on the cover')).toMatchObject({ state: 'shown', targets: 0, shown: [{ channel: 'page' }] });
    await expect(message(page)).toContainText('shop · main-2');
    await expect(line(page)).toHaveText(TURN_ON);
    expect(await page.evaluate(() => (window as unknown as RecorderWindow).__notifications)).toEqual({ made: [], asked: [] });
    // The page's short messages still show, under it.
    await keyedJson(sender, './api/notify', { type: 'info', title: 'Builder started', body: 'spir-44' });
    const toast = page.locator('#toast-container .toast').filter({ hasText: 'Builder started: spir-44' });
    await expect(toast).toBeVisible();
    const [above, below] = [(await message(page).boundingBox())!, (await toast.boundingBox())!];
    expect(above.y + above.height).toBeLessThanOrEqual(below.y);
  });

  test('one that the browser fails to show is shown in the page instead', async ({ browser }) => {
    const { page } = await turnedOn(browser);
    await page.evaluate(() => {
      window.Notification = new Proxy(window.Notification, { construct() { throw new TypeError('No more today'); } });
    });
    expect(await about('main-2', 'It waits on the cover')).toMatchObject({ state: 'shown', targets: 1, shown: [{ channel: 'page' }] });
    await expect(message(page)).toContainText('shop · main-2');
    await expect(line(page)).toContainText(ON);
    expect((await status(sender)).recent[0].shows).toMatchObject([{ channel: 'page', state: 'shown', reason: 'No more today' }]);
  });

  test("the address for an item, here and under Codev Cloud's, opens it and is taken out; every request stays under the address", async ({ browser }) => {
    const query = `workspace=${Buffer.from(shop).toString('base64url')}&item=main-6`;
    const page = await browser.newPage({ baseURL: TOWER, viewport: DESKTOP });
    await openTower(page, `./?pane=tabs&${query}`);
    await isOpen(page, 'main-6');
    expect(new URL(page.url()).search).toBe('?pane=tabs');
    await page.goto('./?workspace=%21&item=main-6');
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await expect(panel(page)).not.toContainText('two covers fit');
    // Left open, it would show what comes next as well: it is another browser.
    await page.close();

    const context = await newBrowser(browser, { base: standIn.base, size: PHONE });
    const cloud = await context.newPage();
    const requests = recordRequests(cloud);
    await openTower(cloud, `./?${query}`);
    await isOpen(cloud, 'main-6');
    expect(cloud.url()).toBe(standIn.base);
    await about('main-2', 'Through the cloud');
    await message(cloud).getByRole('button', { name: /main-2/ }).click();
    await isOpen(cloud, 'main-2');
    await expect.poll(async () => (await status(sender)).recent[0].shows.map((show) => show.state)).toEqual(['pressed']);
    expect(requests.filter((url) => !url.startsWith(standIn.base))).toEqual([]);
    expect(standIn.refused).toEqual([]);
  });

  test("without the Machine view, a press still brings the page's Attention tab forward", async ({ browser }) => {
    const context = await newBrowser(browser, { allowed: true });
    const first = await openAttention(context);
    await line(first).getByRole('button', { name: TURN_ON }).click();
    await expect(line(first)).toContainText(ON);
    await first.close();
    await context.addInitScript(() => {
      let pane: { machine?: unknown } | undefined;
      Object.defineProperty(window, 'codevMachineManagerPane', { configurable: true, get: () => pane, set: (value) => { pane = { ...value, machine: undefined }; } });
    });
    const page = await context.newPage();
    await openTower(page);
    await showMachineViewTab(page, 'Overview');
    await about('main-2', 'It waits on the cover');
    await press(page);
    await expect(machineViewTab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
    await expect(panel(page)).toContainText('The Machine view could not be shown');
  });
});

test.describe("Spec 2296: under Codev Cloud's address", () => {
  let standIn: PrefixStandIn;

  test.beforeAll(async () => {
    standIn = await startPrefixStandIn({ towerPort: Number(process.env.TOWER_TEST_PORT), tower: 'home-tower', tunnelMarker: true });
  });
  test.afterAll(async () => { await standIn.close(); });

  test('turned on and shown there, and every request stays under the address', async ({ browser }) => {
    const { page } = await turnedOn(browser, { base: standIn.base });
    expect((await notify(sender, 'Through the cloud')).state).toBe('shown');
    const [first, one] = await made(page);
    expect(one).toMatchObject({ body: 'Through the cloud', events: ['show'] });
    // Two Towers at one origin share its notifications, so a tag names the Tower's own address.
    for (const { tag } of [first, one]) expect(tag.startsWith('/t/home-tower/ ')).toBe(true);
    await line(page).getByRole('button', { name: 'Turn off' }).click();
    await expect(line(page)).toHaveText(TURN_ON);
    expect(standIn.refused).toEqual([]);
    const paths = standIn.requests.map((request) => request.path).filter((path) => path.includes('/api/notifications'));
    expect(paths.length).toBeGreaterThan(3);
    for (const path of paths) expect(path.startsWith('/t/home-tower/api/notifications/')).toBe(true);
  });
});

/**
 * The spec's first paragraph, run whole: the person's rule in the Machine Manager's file; a request answered in
 * a workspace; the message of changes delivered to the stand-in Machine Manager through the inbox's gate; the
 * stand-in running the built `afx notify` with the code that message gives; a real notification; the press;
 * the request open. Then the same with no page open, and at phone width in a browser that cannot notify.
 * Nothing here posts a notification itself: every one is the Machine Manager's.
 */
test.describe('Spec 2296: the whole path', () => {
  /** How long a change may take to reach the Machine Manager: a minute between two messages, and a tick or two. */
  const TOLD_MS = 100_000;
  const RULE = '- Notify me whenever any attention request comes in. (14 December 2026)';
  let workspaces: Workspaces;
  let bakery: string;
  let enc: string;

  test.beforeAll(async ({ browser }) => {
    writeRules(`${RULE}\n`);
    workspaces = makeWorkspaces('notifications-path', ['bakery']);
    [bakery] = workspaces.paths;
    enc = Buffer.from(bakery).toString('base64url');
    const page = await browser.newPage({ baseURL: TOWER });
    await openTower(page, './?pane=manager');
    await launchWorkspaces(page, workspaces.paths);
    await page.close();
    // A request sent before Tower first looks at the workspace is counted in that first look, not told as sent.
    await expect.poll(() => comparedOnce(bakery), { timeout: 30_000 }).toBe(true);
  });

  test.afterAll(async ({ browser }) => {
    writeRules(null);
    const page = await browser.newPage({ baseURL: TOWER });
    try {
      await openTower(page, './?pane=manager');
      if (workspaces) await stopWorkspaces(page, workspaces.paths);
    } finally {
      await page.close();
      removeWorkspaces(workspaces);
    }
  });

  const panel = (page: Page) => page.getByRole('tabpanel', { name: /^Attention/ });

  /** The person sends `main` a request, and `main` answers it. Its id. */
  async function answeredRequest(text: string, answer: string): Promise<string> {
    const asked = await keyedJson<DecisionsRequestsResponse>(sender, `./workspace/${enc}/api/decisions/requests`, { text, requestId: randomUUID() });
    if (!asked.json.ok) throw new Error(asked.json.message);
    const id = asked.json.id!;
    const answered = await keyedJson<{ ok: boolean; message?: string }>(sender, `./workspace/${enc}/api/decisions/answer`, { id, number: 1, answer, from: 'main' });
    expect(answered.json.ok, answered.json.message).toBe(true);
    return id;
  }

  /**
   * The message that told the Machine Manager that the request `title` was answered, once the gate delivered it.
   * Its prompt is drawn clear again whenever a message lands on it, as the harness would clear it, so the next
   * can be delivered.
   */
  async function toldOfAnswer(title: string): Promise<string> {
    const answered = (text: string) => text.includes(`bakery · request · `) && text.includes(`answered by main`) && text.includes(`"${title}"`);
    let seen = -1;
    let told: string | undefined;
    try {
      await expect.poll(async () => {
        const delivered = deliveredChanges();
        told = delivered.find(answered);
        if (told === undefined && delivered.length !== seen) {
          seen = delivered.length;
          await clearManagerPrompt();
        }
        return told !== undefined;
      }, { timeout: TOLD_MS, intervals: [1_000] }).toBe(true);
    } catch (err) {
      throw new Error(`No message told the Machine Manager that "${title}" was answered:\n${managerMailReport()}`, { cause: err });
    }
    return told!;
  }

  /** What the Machine Manager does with that message under the person's rule: `afx notify` by the code it gives. */
  async function managerNotifies(told: string, title: string, id: string, text: string): Promise<string> {
    expect(told).toContain(`> ${RULE}`);
    const code = new RegExp(`\\[([0-9a-f]{8})\\] bakery · request · [^\\n]*"${title}"`).exec(told)?.[1];
    expect(code).toBe(attentionItemCode(bakery, id));
    const run = await afxInManager(['notify', '--item', code!, text]);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect((await status(sender)).recent[0]).toMatchObject({ from: 'manager', text, title: `bakery · request: ${title}` });
    return run.stdout;
  }

  test('a rule, a request answered, the Machine Manager notifies: shown from a tab behind others, and the press opens the request', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const { context, page } = await turnedOn(browser);
    await showMachineViewTab(page, 'Workspaces');
    await setDocumentHidden(page, true);

    // In a tab behind the person's other work.
    let title = 'Look into the nightly failure';
    let id = await answeredRequest(title, 'A full disk on the build machine.');
    let told = await toldOfAnswer(title);
    let text = 'bakery: your request about the nightly failure is answered';
    expect(await managerNotifies(told, title, id, text)).toMatch(/^Shown on: [^\n]+\.\n$/);
    const [, shown] = await made(page);
    expect(shown).toMatchObject({ title: `bakery · request: ${title}`, body: text, events: ['show'] });
    await press(page);
    await setDocumentHidden(page, false); // what the browser does when the press brings the tab forward
    await expect(panel(page).getByRole('button', { name: `Hide bakery's request: ${title}` })).toBeFocused();
    await expect(machineViewTab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
    await screenshot(page, 'whole-path-pressed-desktop');
    await page.close();

    // With no page open: it waits, and shows once when one opens.
    title = 'Price the green cover';
    id = await answeredRequest(title, 'Twelve a sheet.');
    told = await toldOfAnswer(title);
    text = 'bakery: the green cover is priced';
    expect(await managerNotifies(told, title, id, text)).toBe('Waiting: no open Tower page has shown it. It shows when one opens, for up to 24 hours.\n');
    const opened = await openAttention(context);
    await expect.poll(async () => (await made(opened)).filter((one) => one.events.includes('show')).map((one) => one.body)).toEqual([text]);
    await press(opened);
    await expect(panel(opened).getByRole('button', { name: `Hide bakery's request: ${title}` })).toBeFocused();
    const later = await openAttention(context);
    await expect(line(later)).toContainText(ON);
    expect(await made(later)).toEqual([]);
    await context.close(); // the desktop browser, with notifications on, has no page open from here

    // At phone width, in a browser that cannot notify: what waited shows in the page, and leads to the request.
    title = 'Order more flour';
    id = await answeredRequest(title, 'Ordered: it comes on Friday.');
    told = await toldOfAnswer(title);
    text = 'bakery: the flour is ordered';
    expect(await managerNotifies(told, title, id, text)).toMatch(/^Waiting: /);
    const phone = await browser.newContext({ baseURL: TOWER, viewport: PHONE });
    await phone.addInitScript(() => { delete (window as { Notification?: unknown }).Notification; });
    const small = await phone.newPage();
    await openTower(small);
    await expect(message(small).getByRole('listitem')).toHaveText([`bakery · request: ${title} ${text}`]);
    await expect(message(small)).toBeInViewport({ ratio: 1 });
    await screenshot(small, 'whole-path-waited-phone');
    await message(small).getByRole('button', { name: /flour/ }).first().click();
    await expect(panel(small).getByRole('button', { name: `Hide bakery's request: ${title}` })).toBeFocused();
    expect(await small.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await screenshot(small, 'whole-path-pressed-phone');
  });
});
