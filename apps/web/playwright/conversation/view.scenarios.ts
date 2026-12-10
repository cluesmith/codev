/**
 * Spec 2136, plan phase 7: the setting, the switch and the stream in the dashboard, as scenarios over
 * a `PaneDriver`: SC1.1 (off means today), SC1.2's page half (one setting, every page), SC1.3 (the
 * per-tab switch), SC1.8's page half (paging and following) and SC1.22's page half (reconnecting, and
 * at most one stream per pane). Run against the stub Tower's pane fixture by
 * `conversation-view.spec.ts`, and against a real scratch Tower in phase 9.
 */

import { expect, type Locator } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { prompt, resetFixtures } from '../../__tests__/conversation/fixtures.js';
import { type PaneDriver, type PaneTab, type Place, type TerminalTraffic, type Viewport } from './driver.js';

export interface PaneScenario {
  name: string;
  viewports?: readonly Viewport[];
  run(driver: PaneDriver): Promise<void>;
}

const TURN_ON = 'Turn on the conversation view (every agent, every device)';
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

/** The Conversation control in a tab's terminal controls. */
function conversationControl(tab: Locator): Locator {
  return tab.getByRole('button', { name: 'Conversation view', exact: true });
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
  name: 'SC1.1: with the setting off, the page reads it once, opens no stream, never loads the view and shows no switch; only Claude Code tabs offer to turn it on',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('off');
    driver.clearRequests();
    await driver.openPage([
      { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect asks')] },
      { id: 'builder-claude', harness: 'claude', pane: 'right', entries: [prompt('The builder is asked')] },
      { id: 'builder-codex', harness: 'codex', pane: 'right' },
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

    // The control on each Claude Code tab, and on no other; it offers to turn the view on, and nothing else.
    await expect(conversationControl(driver.tab('architect'))).toHaveCount(1);
    await expect(conversationControl(driver.tab('builder-claude'))).toHaveCount(1);
    await expect(conversationControl(driver.tab('builder-codex'))).toHaveCount(0);
    await expect(conversationControl(driver.tab('shell'))).toHaveCount(0);
    await conversationControl(driver.tab('architect')).click();
    const panel = driver.tab('architect').locator('.conversation-control-panel');
    await expect(panel.getByRole('button')).toHaveText([TURN_ON]);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    expect(driver.requests.filter(request => request.includes('api/conversation/'))).toEqual([]);
  },
};

const terminalsAsToday: PaneScenario = {
  name: 'Off means today for the terminals: with the setting off, and on a non-Claude tab with it on, each terminal keeps its one connection, its size and its resize count, with nothing of the view in it',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('off');
    await driver.openPage([
      { id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect says')] },
      { id: 'shell', harness: null, kind: 'shell', pane: 'right' },
      { id: 'builder-codex', harness: 'codex', pane: 'right' },
      { id: 'builder-claude', harness: 'claude', pane: 'right', entries: [prompt('The builder says')] },
    ], HERE);
    const { page } = driver;
    const rightTabs = ['builder-codex', 'builder-claude', 'shell'];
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
    expect(atLoad.get('builder-codex')!.size).not.toBeNull();
    expect(atLoad.get('builder-codex')!.size).toEqual(atLoad.get('shell')!.size);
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

    // The setting turned on: the Claude Code tabs get the view over their terminals; the codex tab and
    // the shell are untouched, and no terminal is resized or reconnected, the covered ones included.
    await driver.setSetting('on');
    await driver.showTab('builder-claude');
    await expectConversation(driver.tab('builder-claude'));
    await expectConversation(driver.tab('architect'));
    await page.waitForTimeout(300);
    await driver.showTab('builder-codex');
    await expect(driver.tab('builder-codex').locator('.cv-view, .agent-pane-view, .agent-pane-terminal-covered, [inert]')).toHaveCount(0);
    await expect(conversationControl(driver.tab('builder-codex'))).toHaveCount(0);
    await page.waitForTimeout(300);
    await driver.showTab('shell');
    await expect(driver.tab('shell').locator('.agent-pane, .cv-view')).toHaveCount(0);
    await page.waitForTimeout(300);
    await expectAsAtLoad(all);
  },
};

const oneSetting: PaneScenario = {
  name: 'SC1.2 (page half): turned on from one tab, every Claude Code tab shows its conversation without a reload, and so does another device on another workspace within 2 s; turned off there, gone here',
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
      await driver.tab('architect').getByRole('button', { name: TURN_ON }).click();
      await expectConversation(driver.tab('architect'));
      await expect(driver.tab('architect').getByText('Here, the architect')).toBeVisible();
      await expect(driver.tab('builder').getByText('Here, the builder')).toBeVisible();
      await expect(other.tab('architect').getByText('Elsewhere, the architect')).toBeVisible({ timeout: 2000 });
      // Read once on each page: the change reached them as an event.
      expect(driver.requests.filter(request => request.startsWith('GET ') && request.includes('api/conversation-view/setting'))).toHaveLength(1);

      await other.tab('architect').getByRole('button', { name: 'View options' }).click();
      await other.tab('architect').getByRole('button', { name: TURN_OFF }).click();
      await expectTerminal(other.tab('architect'));
      await expect(driver.tab('architect').locator('.cv-view')).toHaveCount(0, { timeout: 2000 });
      await expect(driver.tab('architect').locator('.agent-pane-terminal-covered')).toHaveCount(0);
      await expect.poll(async () => (await driver.streams()).open).toBe(0);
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
      { id: 'architect', harness: 'claude', pane: 'left', entries: numbered('Architect line', 0, 80) },
      { id: 'builder', harness: 'claude', pane: 'right', entries: numbered('Builder line', 0, 3) },
    ], HERE);
    const { page } = driver;
    const architect = driver.tab('architect');
    const scroller = architect.locator('.cv-scroll');

    // Conversation by default: the view over the terminal, at the bottom.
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

    // To the terminal, from the view's header: the same screen and connection, it takes keys, and now
    // shown it is sized at most once, to its pane, and only if that differs from the size it has.
    await architect.locator('.cv-header').getByRole('button', { name: 'Terminal', exact: true }).click();
    await expectTerminal(architect);
    expect(await driver.terminalScreen('architect')).toBe(screenBefore);
    const shown = await settledResizes(driver, 'architect');
    expect(shown).toBeLessThanOrEqual(1);
    await architect.locator('.xterm').click();
    await page.keyboard.type('ok');
    await expect.poll(async () => (await driver.terminalTraffic('architect')).frames.join('')).toContain('ok');
    await expect.poll(() => driver.terminalScreen('architect')).toContain('$ ok');
    const screenTyped = await driver.terminalScreen('architect');

    // And back, from the control in the terminal's controls: the conversation where the reader left it.
    await conversationControl(architect).click();
    await architect.locator('.conversation-control-panel').getByRole('button', { name: 'Conversation', exact: true }).click();
    await expectConversation(architect);
    expect(await scroller.evaluate(element => element.scrollTop)).toBe(place);
    expect(await driver.terminalScreen('architect')).toBe(screenTyped);
    expect(await driver.terminalTraffic('architect')).toMatchObject({ resizes: shown, connections });

    // Remembered on this device: the architect's tab in Terminal, the builder's still in Conversation.
    // Shown again at the size it has: no resize.
    await architect.locator('.cv-header').getByRole('button', { name: 'Terminal', exact: true }).click();
    await expectTerminal(architect);
    expect(await settledResizes(driver, 'architect')).toBe(shown);
    expect(await driver.terminalTraffic('architect')).toMatchObject({ resizes: shown, connections });
    await driver.reload();
    await expectTerminal(driver.tab('architect'));
    await expectConversation(driver.tab('builder'));

    // Per Tower path: the same tab under another Tower's path has its own choice.
    await driver.visit({ tower: 'two', workspace: HERE.workspace });
    await expectConversation(driver.tab('architect'));
    await driver.visit(HERE);
    await expectTerminal(driver.tab('architect'));
  },
};

const longSessions: PaneScenario = {
  name: 'SC1.8 (page half): "Show earlier" pages back to the start keeping the reader\'s place; a reader at the bottom follows; one scrolled up stays and gets "New below"',
  async run(driver) {
    resetFixtures();
    await driver.setSetting('on');
    await driver.openPage([{ id: 'builder', harness: 'claude', pane: 'right', entries: numbered('Message', 0, 700) }], HERE);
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
    await driver.openPage([{ id: 'builder', harness: 'claude', pane: 'right', entries: numbered('Entry', 0, 20) }], HERE);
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
    }));
    await driver.openPage([{ id: 'architect', harness: 'claude', pane: 'left', entries: [prompt('The architect says')] }, ...builders], HERE);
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

export const viewScenarios: readonly PaneScenario[] = [offMeansToday, terminalsAsToday, oneSetting, perTabSwitch, longSessions, reconnecting, tenTabs];
