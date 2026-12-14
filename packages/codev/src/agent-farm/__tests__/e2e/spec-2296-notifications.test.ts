/**
 * Spec 2296: the Tower page's notifications in full Chromium on a real Tower, through
 * `playwright.notifications.config.ts`. A browser context has storage and permissions of its own, so each
 * is one browser to the page and to Tower.
 *
 * The notifications are real: the browser says that it showed each one. The page's `Notification` is wrapped
 * only to record them, since a test cannot see the desktop. A press is the `click` event sent to the real
 * one, since a test cannot press it there.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { NotificationsResponse, NotifyResponse } from '@cluesmith/codev-types';
import { keyedJson, machineManagerAction, openTower, recordRequests, screenshot, setDocumentHidden, showMachineViewTab } from './machine-manager-page.js';
import { forgetNotifications, tellManagerOfChanges } from './notifications-tower.js';
import { startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';

const TOWER = `http://localhost:${process.env.TOWER_TEST_PORT}`;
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

/** A browser that allows notifications, with a page open on the Attention tab and notifications on. */
async function turnedOn(browser: Browser, options: Parameters<typeof newBrowser>[1] = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await newBrowser(browser, { allowed: true, ...options });
  const page = await openAttention(context);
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
async function notify(from: Page, text: string): Promise<NotifyResponse> {
  const sent = await keyedJson<NotifyResponse>(from, './api/notifications', { text, from: 'person' });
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

/** A browser with notifications off, to send from. */
let sender: Page;

test.beforeEach(async ({ browser }) => {
  forgetNotifications();
  const context = await browser.newContext({ baseURL: TOWER });
  sender = await context.newPage();
  await openTower(sender);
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
    expect(requests.filter((url) => url.includes('/api/notifications'))).toEqual([]);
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
    expect((await notify(sender, 'Nobody is listening')).state).toBe('waiting');
    expect(await made(page)).toEqual([]);
  });

  test('Turn off: Tower has it off, and what comes then shows in no browser', async ({ browser }) => {
    const { page } = await turnedOn(browser);
    await line(page).getByRole('button', { name: 'Turn off' }).click();
    await expect(line(page)).toHaveText(TURN_ON);
    expect((await status(page)).targets).toEqual([]);
    expect(await notify(sender, 'After it was turned off')).toMatchObject({ state: 'waiting', targets: 0 });
    expect(await shownTitles(page)).toEqual([]);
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

    await page.evaluate(() => (window as unknown as RecorderWindow).__notifications.made[1].notification.dispatchEvent(new Event('click')));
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
