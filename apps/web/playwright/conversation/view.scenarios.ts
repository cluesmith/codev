/**
 * Spec 2136, plan phase 7: the setting, the switch and the stream in the dashboard, as scenarios over
 * a `PaneDriver`: SC1.1 (off means today), SC1.2's page half (one setting, every page), SC1.3 (the
 * per-tab switch), Issue #2226 (the terminal is the default; the switch is one icon, at one place), SC1.8's page half (paging and following) and SC1.22's page half (reconnecting, and
 * at most one stream per pane). Run against the stub Tower's pane fixture by
 * `conversation-view.spec.ts`, and against a real scratch Tower in phase 9.
 */

import { expect, type Locator } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { prompt, resetFixtures } from '../../__tests__/conversation/fixtures.js';
import { DESKTOP, PHONE, type PaneDriver, type PaneTab, type Place, type TerminalTraffic, type Viewport } from './driver.js';

export interface PaneScenario {
  name: string;
  viewports?: readonly Viewport[];
  run(driver: PaneDriver): Promise<void>;
}

const TURN_OFF = 'Turn off the conversation view (every agent, every device)';
const HERE: Place = { tower: 'one', workspace: 'w1' };

/** Prompts `<label> <from>` … `<label> <to - 1>`, one item each. */
function numbered(label: string, from: number, to: number): ConversationEntry[] {
  return Array.from({ length: to - from }, (_, index) => prompt(`${label} ${from + index}`));
}

/** The row of the prompt `<label> <n>` in a tab's view. */
function row(tab: Locator, label: string, n: number): Locator {
  return tab.locator('.cv-list > article', { hasText: new RegExp(`${label} ${n}(?!\\d)`) });
}

/** A tab's one switch: the Conversation control's icon, over its terminal and over its conversation. */
export function conversationControl(tab: Locator): Locator {
  return tab.getByRole('button', { name: 'Conversation view', exact: true });
}

/** The control's panel, opened as a right-click opens it: what a click on the icon does not do. */
async function controlPanel(tab: Locator): Promise<Locator> {
  await conversationControl(tab).click({ button: 'right' });
  const panel = tab.locator('.conversation-control-panel');
  await expect(panel).toBeVisible();
  return panel;
}

/** The view is drawn over the terminal, which is blurred and takes no keys. */
export async function expectConversation(tab: Locator): Promise<void> {
  await expect(tab.locator('.cv-view')).toBeVisible();
  await expect(tab.locator('.agent-pane-terminal')).toHaveAttribute('inert', '');
}

/** The terminal is shown as it is today: no view over it, nothing blurred. */
export async function expectTerminal(tab: Locator): Promise<void> {
  await expect(tab.locator('.cv-view')).toBeHidden();
  await expect(tab.locator('.agent-pane-terminal-covered')).toHaveCount(0);
  await expect(tab.locator('.agent-pane-terminal')).not.toHaveAttribute('inert', '');
}

/** Until the tab's terminal has sent no resize for a while: its size after the page settled. */
export async function settledResizes(driver: PaneDriver, id: string): Promise<number> {
  let last = -1;
  for (;;) {
    const now = (await driver.terminalTraffic(id)).resizes;
    if (now === last) return now;
    last = now;
    await driver.page.waitForTimeout(400);
  }
}

/** A terminal's traffic once it has sent no resize for a while. */
async function settledTraffic(driver: PaneDriver, id: string): Promise<TerminalTraffic> {
  await settledResizes(driver, id);
  return await driver.terminalTraffic(id);
}

async function nextFrames(driver: PaneDriver): Promise<void> {
  await driver.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

const offMeansToday: PaneScenario = {
  name: 'SC1.1: with the setting off, the page reads it once, opens no stream and never loads the view; only the tabs of a harness the view reads (Claude Code, Codex) have the icon',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('off');
    driver.clearRequests();
    await driver.openPage([
      { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect asks')] },
      { id: 'builder-claude', harness: 'claude', pane: 'right', entries: [prompt('The builder is asked')] },
      { id: 'builder-codex', harness: 'codex', pane: 'right' },
      { id: 'builder-agy', harness: 'agy', pane: 'right' },
      { id: 'shell', harness: null, kind: 'shell', pane: 'right' },
    ], HERE);
    const { page } = driver;
    // A moment for anything the page would still ask for.
    await page.waitForTimeout(1000);

    const asked = driver.requests;
    expect(asked.filter(request => request.startsWith('GET ') && request.includes('api/conversation-view/setting'))).toHaveLength(1);
    expect(asked.filter(request => request.includes('api/conversation-view/setting') && !request.startsWith('GET '))).toEqual([]);
    expect(asked.filter(request => request.includes('api/conversation/'))).toEqual([]);
    expect(asked.filter(request => /ConversationView|conversation\/streams|ConversationList/.test(request))).toEqual([]);
    expect((await driver.streams()).opened).toBe(0);

    // No switch and no view anywhere; every terminal as it is today.
    await expect(page.getByRole('button', { name: 'Conversation', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toHaveCount(0);
    await expect(page.locator('.cv-view, .agent-pane-view')).toHaveCount(0);
    await expect(page.locator('.agent-pane-terminal-covered')).toHaveCount(0);

    // The control on each tab of a harness the view reads (Spec 2410: Codex's too), and on no other; its
    // panel holds no machine-wide switch.
    await expect(conversationControl(driver.tab('architect'))).toHaveCount(1);
    await expect(conversationControl(driver.tab('builder-claude'))).toHaveCount(1);
    // Each shown in its pane first: a tab behind another is hidden, and so is its control.
    await driver.showTab('builder-codex');
    await expect(conversationControl(driver.tab('builder-codex'))).toHaveCount(1);
    await driver.showTab('builder-agy');
    await expect(conversationControl(driver.tab('builder-agy'))).toHaveCount(0);
    await expect(conversationControl(driver.tab('shell'))).toHaveCount(0);
    const panel = await controlPanel(driver.tab('architect'));
    await expect(panel.getByRole('button')).toHaveText(['Show the conversation']);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    expect(driver.requests.filter(request => request.includes('api/conversation/'))).toEqual([]);
  },
};

const terminalsAsToday: PaneScenario = {
  name: 'Off means today for the terminals: with the setting off, and with it on in every tab not flipped, each terminal keeps its one connection, its size, its resize count and its controls, with nothing of the view in it',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('off');
    await driver.openPage([
      { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect says')] },
      { id: 'shell', harness: null, kind: 'shell', pane: 'right' },
      { id: 'builder-agy', harness: 'agy', pane: 'right' },
      { id: 'builder-claude', harness: 'claude', pane: 'right', entries: [prompt('The builder says')] },
    ], HERE);
    const { page } = driver;
    // Spec 2410: the agent tab the view does not read is an agy one (a Codex tab is read now: codex.scenarios.ts).
    const rightTabs = ['builder-agy', 'builder-claude', 'shell'];
    const all = ['architect', ...rightTabs];
    // Each right-pane tab shown once and left until its terminal is fitted (the Terminal fits 150 ms after
    // its container's size changes), so each has been laid out and sized.
    const atLoad = new Map<string, TerminalTraffic>();
    for (const id of rightTabs) {
      await driver.showTab(id);
      await page.waitForTimeout(300);
      atLoad.set(id, await settledTraffic(driver, id));
    }
    atLoad.set('architect', await settledTraffic(driver, 'architect'));

    // The size Tower was given: an agent's terminal in the right pane, as the bare shell beside it.
    expect(atLoad.get('builder-agy')!.size).not.toBeNull();
    expect(atLoad.get('builder-agy')!.size).toEqual(atLoad.get('shell')!.size);
    expect(atLoad.get('builder-claude')!.size).toEqual(atLoad.get('shell')!.size);
    for (const id of all) expect(atLoad.get(id)!.connections, id).toBe(1);
    await expect(page.locator('.cv-view, .agent-pane-view, .agent-pane-terminal-covered, [inert]')).toHaveCount(0);

    const expectAsAtLoad = async (ids: readonly string[]) => {
      for (const id of ids) {
        const now = await driver.terminalTraffic(id);
        expect({ resizes: now.resizes, size: now.size, connections: now.connections }, id).toEqual({
          resizes: atLoad.get(id)!.resizes,
          size: atLoad.get(id)!.size,
          connections: 1,
        });
      }
    };

    // Shown again in turn: nothing is resized or reconnected.
    for (const id of rightTabs) {
      await driver.showTab(id);
      await page.waitForTimeout(300);
    }
    await expectAsAtLoad(all);

    // The setting turned on (Issue #2226): no tab shows anything of it, a Claude Code one only its icon
    // beside the controls every terminal has.
    await driver.setSetting('on');
    await page.waitForTimeout(500);
    for (const id of rightTabs) {
      await driver.showTab(id);
      await page.waitForTimeout(300);
    }
    await expect(page.locator('.cv-view, .agent-pane-view, .agent-pane-terminal-covered, [inert]')).toHaveCount(0);
    const controls = (id: string) => driver.tab(id).locator('.terminal-control-btn');
    const bare = await controls('shell').count();
    expect(bare).toBe(3);
    await expect(controls('builder-agy')).toHaveCount(bare);
    await expect(controls('builder-claude')).toHaveCount(bare + 1);
    await expectAsAtLoad(all);

    // One Claude Code tab flipped gets the view over its terminal; every other tab is untouched, and no
    // terminal is resized or reconnected, the covered one included.
    await driver.showTab('builder-claude');
    await conversationControl(driver.tab('builder-claude')).click();
    await expectConversation(driver.tab('builder-claude'));
    await expectTerminal(driver.tab('architect'));
    await page.waitForTimeout(300);
    await driver.showTab('builder-agy');
    await expect(driver.tab('builder-agy').locator('.cv-view, .agent-pane-view, .agent-pane-terminal-covered, [inert]')).toHaveCount(0);
    await expect(conversationControl(driver.tab('builder-agy'))).toHaveCount(0);
    await page.waitForTimeout(300);
    await driver.showTab('shell');
    await expect(driver.tab('shell').locator('.agent-pane, .cv-view')).toHaveCount(0);
    await page.waitForTimeout(300);
    await expectAsAtLoad(all);
  },
};

const oneSetting: PaneScenario = {
  name: 'SC1.2 (page half): flipping one tab turns the setting on and shows that tab\'s conversation alone, nothing on another tab or another device; a flip there needs no reload; turned off there, gone here',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('off');
    await driver.openPage([
      { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('Here, the architect')] },
      { id: 'builder', harness: 'claude', pane: 'right', entries: [prompt('Here, the builder')] },
    ], HERE);
    const other = await driver.anotherDevice(
      [{ id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('Elsewhere, the architect')] }],
      { tower: 'one', workspace: 'w2' },
    );
    try {
      await conversationControl(driver.tab('architect')).click();
      await expectConversation(driver.tab('architect'));
      await expect(driver.tab('architect').getByText('Here, the architect')).toBeVisible();
      // Issue #2226: the other tab here, and the other device, show nothing of it.
      await driver.page.waitForTimeout(2000);
      await expectTerminal(driver.tab('builder'));
      await expect(driver.tab('builder').locator('.cv-view')).toHaveCount(0);
      await expectTerminal(other.tab('architect'));
      await expect(other.tab('architect').locator('.cv-view')).toHaveCount(0);

      // Flipped there: shown without a reload, with nothing to turn on, as the change reached it.
      await conversationControl(other.tab('architect')).click();
      await expect(other.tab('architect').getByText('Elsewhere, the architect')).toBeVisible();
      expect(other.requests.filter(request => request.startsWith('PUT '))).toEqual([]);
      // Read once on each page: the change reached them as an event.
      expect(driver.requests.filter(request => request.startsWith('GET ') && request.includes('api/conversation-view/setting'))).toHaveLength(1);

      await (await controlPanel(other.tab('architect'))).getByRole('button', { name: TURN_OFF }).click();
      await expectTerminal(other.tab('architect'));
      await expect(driver.tab('architect').locator('.cv-view')).toHaveCount(0, { timeout: 2000 });
      await expect(driver.tab('architect').locator('.agent-pane-terminal-covered')).toHaveCount(0);
      await expect.poll(async () => (await driver.streams()).open).toBe(0);

      // And on again from a tab not flipped before: the one that was stays on its terminal.
      await conversationControl(driver.tab('builder')).click();
      await expect(driver.tab('builder').getByText('Here, the builder')).toBeVisible();
      await expectTerminal(driver.tab('architect'));
      await expectTerminal(other.tab('architect'));
    } finally {
      await other.close();
    }
  },
};

const perTabSwitch: PaneScenario = {
  name: 'SC1.3: the per-tab switch keeps the terminal\'s screen and the conversation\'s place; a covered terminal sizes nothing and is sized at most once when shown; remembered per device and per Tower path',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('on');
    await driver.openPage([
      { id: 'architect', harness: 'claude', pane: 'left', entries: numbered('Architect line', 0, 80), flipped: true },
      { id: 'builder', harness: 'claude', pane: 'right', entries: numbered('Builder line', 0, 3), flipped: true },
    ], HERE);
    const { page } = driver;
    const architect = driver.tab('architect');
    const scroller = architect.locator('.cv-scroll');

    // Flipped before: the view over the terminal, at the bottom.
    await expectConversation(architect);
    await expect(row(architect, 'Architect line', 79)).toBeInViewport();

    // Something on the terminal's screen, under the view; the view takes no keys for it.
    await driver.writeTerminal('architect', 'A line on the terminal screen\r\n$ ');
    await expect.poll(() => driver.terminalScreen('architect')).toContain('A line on the terminal screen');
    const screenBefore = await driver.terminalScreen('architect');
    const framesBefore = (await driver.terminalTraffic('architect')).frames;
    await page.keyboard.type('zq');
    expect((await driver.terminalTraffic('architect')).frames).toEqual(framesBefore);

    // The reader's place in the conversation.
    await scroller.evaluate(element => { element.scrollTop = Math.floor(element.scrollHeight / 3); });
    await nextFrames(driver);
    const place = await scroller.evaluate(element => element.scrollTop);
    const resizes = await settledResizes(driver, 'architect');
    const { connections } = await driver.terminalTraffic('architect');

    // R2.6 as amended (2026-12-10): covered by the view since the page opened, the terminal has sent no size.
    expect(resizes).toBe(0);

    // To the terminal: the same screen and connection, it takes keys, and now
    // shown it is sized at most once, to its pane (no other window holds its size, Spec 2202).
    await conversationControl(architect).click();
    await expectTerminal(architect);
    expect(await driver.terminalScreen('architect')).toBe(screenBefore);
    const shown = await settledResizes(driver, 'architect');
    expect(shown).toBeLessThanOrEqual(1);
    await architect.locator('.xterm').click();
    await page.keyboard.type('ok');
    await expect.poll(async () => (await driver.terminalTraffic('architect')).frames.join('')).toContain('ok');
    await expect.poll(() => driver.terminalScreen('architect')).toContain('$ ok');
    const screenTyped = await driver.terminalScreen('architect');

    // And back: the conversation where the reader left it.
    await conversationControl(architect).click();
    await expectConversation(architect);
    expect(await scroller.evaluate(element => element.scrollTop)).toBe(place);
    expect(await driver.terminalScreen('architect')).toBe(screenTyped);
    expect(await driver.terminalTraffic('architect')).toMatchObject({ resizes: shown, connections });

    // Remembered on this device: the architect's tab in Terminal, the builder's still in Conversation.
    // Shown again at the size it has: no resize.
    await conversationControl(architect).click();
    await expectTerminal(architect);
    expect(await settledResizes(driver, 'architect')).toBe(shown);
    expect(await driver.terminalTraffic('architect')).toMatchObject({ resizes: shown, connections });
    await driver.reload();
    await expectTerminal(driver.tab('architect'));
    await expectConversation(driver.tab('builder'));

    // Per Tower path: the same tab under another Tower's path has its own choice.
    await driver.visit({ tower: 'two', workspace: HERE.workspace });
    await expectTerminal(driver.tab('builder'));
    await driver.visit(HERE);
    await expectTerminal(driver.tab('architect'));
    await expectConversation(driver.tab('builder'));
  },
};

/**
 * Watches an icon on every frame drawn from now on: where it is, its size, whether it shows, and whether
 * it is the topmost thing at its middle. `watched` gives the different answers seen, one if it never
 * moved, resized, blinked or was covered.
 */
async function watchIcon(icon: Locator): Promise<() => Promise<string[]>> {
  await icon.evaluate(element => {
    const seen = new Set<string>();
    (element as unknown as { watched: Set<string> }).watched = seen;
    const look = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const { visibility, opacity } = getComputedStyle(element);
      const top = element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      seen.add(JSON.stringify({ x, y, width, height, visibility, opacity, top, connected: element.isConnected }));
      if (element.isConnected) requestAnimationFrame(look);
    };
    look();
  });
  return async () => [...await icon.evaluate(element => [...(element as unknown as { watched: Set<string> }).watched])];
}

/**
 * A finger held on a point past the long press: a real touch in Chromium; in Firefox, whose emulation
 * can hold no finger down (and whose mouse, with touch emulated, starts no press), the pointer events a
 * held finger sends, then the click a browser may still send at its end; elsewhere the mouse.
 */
async function longPress(driver: PaneDriver, x: number, y: number): Promise<void> {
  const { page } = driver;
  const browser = page.context().browser()?.browserType().name();
  if (driver.viewport.touch && browser === 'chromium') {
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(800);
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
    return;
  }
  if (driver.viewport.touch && browser === 'firefox') {
    const send = (type: string) => page.evaluate(([type, x, y]) => {
      const target = document.elementFromPoint(x, y);
      if (target === null) throw new Error(`nothing at ${x},${y}`);
      const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0 };
      target.dispatchEvent(type === 'click'
        ? new MouseEvent(type, init)
        : new PointerEvent(type, { ...init, pointerId: 7, pointerType: 'touch', isPrimary: true }));
    }, [type, x, y] as const);
    await send('pointerdown');
    await page.waitForTimeout(800);
    await send('pointerup');
    await send('click');
    return;
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
}

const oneIcon: PaneScenario = {
  name: 'Issue #2226: one icon at one place over both views: each click flips the tab, the first turns the setting on, and a long press or right-click opens the panel instead',
  viewports: [DESKTOP, PHONE],
  async run(driver) {
    resetFixtures();
    await driver.setSetting('off');
    const { page } = driver;
    const builder: PaneTab = { id: 'builder', harness: 'claude', pane: 'right', entries: [prompt('The builder is asked')] };
    const architect: PaneTab = { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect is asked')] };
    // On a phone, one pane.
    await driver.openPage(driver.viewport.touch ? [builder] : [architect, builder], HERE);

    for (const id of driver.viewport.touch ? ['builder'] : ['architect', 'builder']) {
      await driver.setSetting('off');
      const tab = driver.tab(id);
      const icon = conversationControl(tab);
      const panel = tab.locator('.conversation-control-panel');
      await expectTerminal(tab);
      await expect(icon).toHaveAttribute('title', 'Show the conversation');
      // Settled: the pane laid out, the fonts in.
      await page.waitForTimeout(300);
      const watched = await watchIcon(icon);
      const box = (await icon.boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const click = () => (driver.viewport.touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));

      // Tower refuses the change: the click says so on the icon, and flips nothing.
      await page.route('**/api/conversation-view/setting', route => (
        route.request().method() === 'PUT' ? route.fulfill({ status: 500, body: '' }) : route.continue()
      ));
      await click();
      await expect(tab.locator('.conversation-control-mark')).toBeVisible();
      await expect(icon).toHaveAttribute('title', /^Show the conversation\. .*Tower answered 500$/);
      await expectTerminal(tab);
      await page.unroute('**/api/conversation-view/setting');

      // Off: one click turns it on and shows the conversation, this tab's alone. Then each click flips,
      // at the same spot.
      await click();
      await expectConversation(tab);
      await expect(page.locator('.cv-view:visible')).toHaveCount(1);
      await expect(tab.locator('.cv-header button')).toHaveText(['View options']);
      await expect(tab.locator('.conversation-control-mark')).toHaveCount(0);
      await expect(icon).toHaveAttribute('title', 'Show the terminal');
      await expect(icon).toHaveAttribute('aria-pressed', 'true');
      for (let round = 0; round < 2; round += 1) {
        await click();
        await expectTerminal(tab);
        await expect(icon).toHaveAttribute('title', 'Show the conversation');
        await expect(icon).toHaveAttribute('aria-pressed', 'false');
        await click();
        await expectConversation(tab);
      }
      await expect(panel).toHaveCount(0);

      // It is the one switch: none in the conversation's header, and none in the terminal's controls.
      await expect(icon).toHaveCount(1);
      await expect(tab.getByRole('button', { name: /^(Conversation|Terminal)$/ })).toHaveCount(0);
      await expect(tab.locator('.terminal-controls [aria-label="Conversation view"]')).toHaveCount(0);

      // Held, or right-clicked: the panel, and nothing flips.
      await longPress(driver, x, y);
      await expect(panel.getByRole('button')).toHaveText([TURN_OFF]);
      await expectConversation(tab);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await icon.click({ button: 'right' });
      await expect(panel.getByRole('button')).toHaveText([TURN_OFF]);
      await page.keyboard.press('Escape');

      // By the keyboard: the icon keeps the focus, and flips; the down arrow opens the panel.
      await icon.focus();
      await page.keyboard.press('Enter');
      await expectTerminal(tab);
      await expect(icon).toBeFocused();
      await page.keyboard.press('Enter');
      await expectConversation(tab);
      await page.keyboard.press('ArrowDown');
      await expect(panel.getByRole('button')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(icon).toBeFocused();

      // And off again, from the panel. Through all of it the icon was one thing that stayed as it was.
      await (await controlPanel(tab)).getByRole('button', { name: TURN_OFF }).click();
      await expectTerminal(tab);
      await expect(icon).toHaveAttribute('title', 'Show the conversation');
      expect(await watched()).toEqual([JSON.stringify({ ...box, visibility: 'visible', opacity: '1', top: true, connected: true })]);
    }
  },
};

const longSessions: PaneScenario = {
  name: 'SC1.8 (page half): "Show earlier" pages back to the start keeping the reader\'s place; a reader at the bottom follows; one scrolled up stays and gets "New below"',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('on');
    await driver.openPage([{ id: 'builder', harness: 'claude', pane: 'right', entries: numbered('Message', 0, 700), flipped: true }], HERE);
    const tab = driver.tab('builder');
    const scroller = tab.locator('.cv-scroll');
    const articles = tab.locator('.cv-list > article');
    const earlier = tab.getByRole('button', { name: 'Show earlier' });
    const newBelow = tab.getByRole('button', { name: 'New below ↓' });

    // The latest window, at the bottom.
    await expect(row(tab, 'Message', 699)).toBeInViewport();
    await expect(articles).toHaveCount(300);
    await expect(newBelow).toHaveCount(0);

    // A page back: the row the reader was looking at stays where it was.
    await scroller.evaluate(element => { element.scrollTop = 0; });
    await nextFrames(driver);
    const anchor = await row(tab, 'Message', 400).boundingBox();
    await earlier.click();
    await expect(articles).toHaveCount(600);
    await expect.poll(async () => Math.round((await row(tab, 'Message', 400).boundingBox())?.y ?? -1)).toBe(Math.round(anchor!.y));

    // Back to the start; nothing earlier is offered there.
    await scroller.evaluate(element => { element.scrollTop = 0; });
    await nextFrames(driver);
    await earlier.click();
    await expect(articles).toHaveCount(700);
    await expect(earlier).toHaveCount(0);
    await scroller.evaluate(element => { element.scrollTop = 0; });
    await expect(articles.first()).toContainText('Message 0');

    // A reader at the bottom follows what arrives.
    await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await nextFrames(driver);
    await driver.append('builder', numbered('Message', 700, 702));
    await expect(row(tab, 'Message', 701)).toBeInViewport();
    expect(await scroller.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(8);
    await expect(newBelow).toHaveCount(0);

    // A reader scrolled up is not moved; "New below" takes them down.
    await scroller.evaluate(element => { element.scrollTop -= 400; });
    await nextFrames(driver);
    const top = await scroller.evaluate(element => element.scrollTop);
    await driver.append('builder', numbered('Message', 702, 703));
    await expect(newBelow).toBeVisible();
    await expect(row(tab, 'Message', 702)).toHaveCount(1);
    expect(await scroller.evaluate(element => element.scrollTop)).toBe(top);
    await expect(row(tab, 'Message', 702)).not.toBeInViewport();
    await newBelow.click();
    await expect(row(tab, 'Message', 702)).toBeInViewport();
    await expect(newBelow).toHaveCount(0);
  },
};

const reconnecting: PaneScenario = {
  name: 'SC1.22 (page half): a dropped stream comes back by cursor with nothing lost or drawn twice',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('on');
    await driver.openPage([{ id: 'builder', harness: 'claude', pane: 'right', entries: numbered('Entry', 0, 20), flipped: true }], HERE);
    const tab = driver.tab('builder');
    await expect(row(tab, 'Entry', 19)).toBeVisible();
    driver.clearRequests();

    // Entries arrive on the stream; it drops; more are written while it is down.
    await driver.append('builder', numbered('Entry', 20, 23));
    await expect(row(tab, 'Entry', 22)).toBeVisible();
    await driver.dropStream('builder', 1500);
    await driver.append('builder', numbered('Entry', 23, 28));
    await expect(tab.locator('.cv-stream-status')).toHaveText(/Reconnecting/);
    await expect(row(tab, 'Entry', 27)).toBeVisible({ timeout: 10_000 });

    // Each entry drawn once, in order.
    const texts = await tab.locator('.cv-list > article').allTextContents();
    const drawn = texts.map(textOf => /Entry (\d+)/.exec(textOf)?.[1]).filter(Boolean).map(Number);
    expect(drawn).toEqual(Array.from({ length: 28 }, (_, index) => index));
    // Every reconnect resumed after the last cursor the page held.
    const asked = driver.requests.filter(request => request.includes('/stream'));
    expect(asked.length).toBeGreaterThan(0);
    for (const request of asked) expect(request).toMatch(/[?&]after=/);
    await expect(tab.locator('.cv-stream-status')).toHaveText('');
  },
};

const tenTabs: PaneScenario = {
  name: 'SC1.22 (page half): ten Conversation tabs shown in turn hold at most two streams, one per pane (Amendment B)',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('on');
    const builders: PaneTab[] = Array.from({ length: 10 }, (_, index) => ({
      id: `builder-${index}`,
      harness: 'claude',
      pane: 'right',
      entries: [prompt(`Builder ${index} says`)],
      flipped: true,
    }));
    await driver.openPage([{ id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect says')], flipped: true }, ...builders], HERE);
    await expect(driver.tab('architect').getByText('The architect says')).toBeVisible();
    for (const builder of builders) {
      await driver.showTab(builder.id);
      await expect(driver.tab(builder.id).getByText(`${builder.id.replace('builder-', 'Builder ')} says`)).toBeVisible();
      await expect.poll(async () => (await driver.streams()).open, { timeout: 3000 }).toBe(2);
    }
    // One stream for each tab shown, and no more: none reopened behind the person's back.
    expect((await driver.streams()).opened).toBe(1 + builders.length);
  },
};

export const viewScenarios: readonly PaneScenario[] = [offMeansToday, terminalsAsToday, oneSetting, perTabSwitch, oneIcon, longSessions, reconnecting, tenTabs];
