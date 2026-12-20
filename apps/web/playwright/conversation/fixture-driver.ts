/**
 * The scenarios' drivers against the stub Tower vite serves for the fixture pages
 * (`../fixture/stub-tower.ts`). Each browser context is its own Tower (a `codev-stub-tower` cookie),
 * and each conversation a new id, so tests running side by side on one dev server never share either.
 */

import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import type { ConversationEntry, ConversationReporterCase, ConversationStreamEvent } from '@cluesmith/codev-types';
import {
  rememberFlipped,
  type AgentState,
  type ConversationDriver,
  type InputDriver,
  type InputFile,
  type LineScript,
  type LiveCapture,
  type PaneDriver,
  type PaneTab,
  type Place,
  type StreamCounts,
  type TerminalTraffic,
  type UploadFailure,
  type UploadSeen,
  type Viewport,
} from './driver.js';
import { breakStorage, chooseFiles, coverBottom, deviceStorage, dropFiles, hideAndShow, pasteFiles, putDeviceStorage } from './device.js';
import { SHOW_ALL_STORAGE } from '../../__tests__/conversation/fixtures.js';

const ORIGIN = 'http://localhost:5197';
const BASE = '/playwright/fixture/';
let made = 0;

function unique(): string {
  made += 1;
  return `${process.pid}-${made}-${Date.now()}`;
}

/**
 * A device of its own, on its own Tower. It starts with every "Also show" box ticked (Issue #2258): the
 * scenarios draw every kind unless one forgets that choice (`firstVisit`).
 */
async function newContext(browser: Browser, viewport: Viewport, tower: string): Promise<BrowserContext> {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [{ origin: ORIGIN, localStorage: [...SHOW_ALL_STORAGE] }] },
    baseURL: ORIGIN,
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.touch,
    // Playwright cannot emulate a mobile browser in Firefox; touch is still emulated there.
    ...(browser.browserType().name() === 'firefox' ? {} : { isMobile: viewport.touch }),
    locale: 'en-GB',
    timezoneId: 'UTC',
  });
  await context.addCookies([{ name: 'codev-stub-tower', value: tower, url: ORIGIN }]);
  return context;
}

async function stub(page: Page, method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown): Promise<unknown> {
  const response = await page.request.fetch(`${BASE}${path}`, { method, data: body });
  if (!response.ok()) throw new Error(`stub Tower ${method} ${path}: ${response.status()} ${await response.text()}`);
  return response.json();
}

/** What the stub's misfit says: Claude Code's version, and the shape it did not fit. */
export const FIXTURE_MISFIT = { reason: 'message-content-not-text', version: '2.1.340' };

/** The single-view page (`conversation.html`): the view of one agent, the setting on. */
export class FixtureDriver implements ConversationDriver {
  private id = '';
  /** The newest entry in the record: the window always holds it. */
  private newest: string | null = null;
  /** The live cards still open, in the order they began. */
  private cards: string[] = [];
  /** Where the page was, while it is away (`leave`). */
  private away: string | null = null;

  private constructor(
    private readonly context: BrowserContext,
    readonly page: Page,
    readonly viewport: Viewport,
  ) {}

  static async create(browser: Browser, viewport: Viewport): Promise<FixtureDriver> {
    const context = await newContext(browser, viewport, unique());
    const driver = new FixtureDriver(context, await context.newPage(), viewport);
    await stub(driver.page, 'PUT', 'api/conversation-view/setting', { conversationView: 'on' });
    return driver;
  }

  async open(entries: readonly ConversationEntry[]): Promise<void> {
    this.id = `c${unique()}`;
    this.newest = entries.at(-1)?.uuid ?? null;
    this.cards = [];
    await stub(this.page, 'PUT', `__stub/conversation/${this.id}`, { entries });
    await this.page.goto(`${BASE}conversation.html?id=${encodeURIComponent(this.id)}`);
    await this.waitForNewest();
  }

  /**
   * Spec 2410: the view of an agent on `harness` (Codex), whose record holds `entries` (none found, with
   * `recordFound: false`) and names `version`, not yet checked.
   */
  async openAs(
    harness: 'codex',
    entries: readonly ConversationEntry[],
    options: { recordFound?: boolean; version?: string; reporter?: ConversationReporterCase } = {},
  ): Promise<void> {
    this.id = `c${unique()}`;
    this.newest = entries.at(-1)?.uuid ?? null;
    this.cards = [];
    const recordFound = options.recordFound ?? true;
    await stub(this.page, 'PUT', `__stub/conversation/${this.id}`, {
      entries, recordFound, version: options.version ?? '0.178.0', verified: false,
      ...(options.reporter === undefined ? {} : { reporter: options.reporter }),
    });
    await this.page.goto(`${BASE}conversation.html?id=${encodeURIComponent(this.id)}&harness=${harness}`);
    if (recordFound) await this.waitForNewest();
    else await this.page.waitForFunction(() => document.body.dataset.cvRecordFound === 'false');
  }

  async openBeforeRecord(options: { undetermined?: boolean } = {}): Promise<void> {
    this.id = `c${unique()}`;
    this.newest = null;
    this.cards = [];
    await stub(this.page, 'PUT', `__stub/conversation/${this.id}`, { entries: [], recordFound: false, ...(options.undetermined ? { undetermined: true } : {}) });
    await this.page.goto(`${BASE}conversation.html?id=${encodeURIComponent(this.id)}`);
    await this.page.waitForFunction(() => document.body.dataset.cvRecordFound === 'false');
  }

  async recordStarts(entries: readonly ConversationEntry[]): Promise<void> {
    await this.push([
      { type: 'entries', sessionId: '', entries: [...entries], initial: false, cursor: '', hasEarlier: false },
      { type: 'session', sessionId: '', recordFound: true },
    ]);
    this.newest = entries.at(-1)?.uuid ?? this.newest;
    await this.waitForHeld(entries.map(entry => entry.uuid));
  }

  async append(entries: readonly ConversationEntry[]): Promise<void> {
    this.newest = entries.at(-1)?.uuid ?? this.newest;
    await this.push([{ type: 'entries', sessionId: '', entries: [...entries], initial: false, cursor: '', hasEarlier: false }]);
    await this.waitForHeld(entries.map(entry => entry.uuid));
  }

  async setState(state: AgentState): Promise<void> {
    await this.push([{ type: 'state', ...state }]);
  }

  async startLive(capture: LiveCapture): Promise<void> {
    for (const event of capture.events) if (!this.cards.includes(event.id)) this.cards.push(event.id);
    await this.push(capture.events.map(event => ({ type: 'live', ...event })));
  }

  /** As Tower: the entry, then the end of the card it replaced, written together (R6.8). */
  async recordReply(entries: readonly ConversationEntry[]): Promise<void> {
    const card = this.cards.shift();
    this.newest = entries.at(-1)?.uuid ?? this.newest;
    await this.push([
      { type: 'entries', sessionId: '', entries: [...entries], initial: false, cursor: '', hasEarlier: false },
      ...(card === undefined ? [] : [{ type: 'live-end' as const, id: card, reason: 'recorded' as const }]),
    ]);
    if (this.away === null) await this.waitForHeld(entries.map(entry => entry.uuid));
  }

  async replyNotRecorded(): Promise<void> {
    const ended = this.cards;
    this.cards = [];
    // As Tower: after the newest entry it had read when the card froze.
    const after = this.newest;
    await this.push(ended.map(id => ({ type: 'live-end' as const, id, reason: 'not-recorded' as const, after })));
  }

  async dropStream(ms: number): Promise<void> {
    await stub(this.page, 'POST', `__stub/conversation/${this.id}/drop`, { ms });
  }

  /** Issue #2508: the next `count` streams that open get their window cut short (the stub only). */
  async damageStreams(count: number): Promise<void> {
    await stub(this.page, 'POST', `__stub/conversation/${this.id}/damage`, { count });
  }

  async reload(): Promise<void> {
    await this.page.reload();
    await this.waitForNewest();
  }

  async leave(): Promise<void> {
    this.away = this.page.url();
    await this.page.goto('about:blank');
  }

  async comeBack(): Promise<void> {
    const url = this.away;
    if (url === null) throw new Error('the page has not left');
    this.away = null;
    await this.page.goto(url);
    await this.waitForNewest();
  }

  async anotherPage(): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto(this.page.url());
    const newest = this.newest;
    if (newest !== null) {
      await page.waitForFunction(wanted => ((window as unknown as { __cvHeld?: () => string[] }).__cvHeld?.() ?? []).includes(wanted), newest);
    }
    return page;
  }

  async openTerminalCount(): Promise<number> {
    return this.page.evaluate(() => Number(document.body.dataset.cvOpenTerminal ?? '0'));
  }

  async close(): Promise<void> {
    await this.context.close();
  }

  private async push(events: ConversationStreamEvent[]): Promise<void> {
    await stub(this.page, 'POST', `__stub/conversation/${this.id}/events`, { events });
  }

  /** Until the page holds the record's newest entry (with the window it came in), or an empty record's window. */
  private async waitForNewest(): Promise<void> {
    if (this.newest === null) {
      await this.page.waitForFunction(() => document.body.dataset.cvEntries === '0' && document.querySelector('.cv-stream-status')?.textContent === '');
      return;
    }
    await this.waitForHeld([this.newest]);
  }

  /** Until the page holds each of these entries; however many windows the record spans. */
  private async waitForHeld(uuids: readonly string[]): Promise<void> {
    await this.page.waitForFunction(wanted => {
      const held = new Set((window as unknown as { __cvHeld?: () => string[] }).__cvHeld?.() ?? []);
      return wanted.every(uuid => held.has(uuid));
    }, uuids);
  }
}

interface OpenedTab extends PaneTab {
  terminalId: string;
}

/** The two-pane page (`conversation-pane.html`): agent tabs over fake terminals and the stub's streams. */
export class FixturePaneDriver implements PaneDriver {
  private tabs: OpenedTab[] = [];
  private place: Place = { tower: 'one', workspace: 'w1' };
  private seen: string[] = [];

  private constructor(
    private readonly context: BrowserContext,
    readonly page: Page,
    readonly viewport: Viewport,
    private readonly tower: string,
    private readonly browser: Browser,
    /** This device's own prefix for its agents' terminal ids. */
    private readonly own: string = unique(),
  ) {
    page.on('request', request => {
      const url = new URL(request.url());
      this.seen.push(`${request.method()} ${url.pathname}${url.search}`);
    });
  }

  static async create(browser: Browser, viewport: Viewport, tower = unique()): Promise<FixturePaneDriver> {
    const context = await newContext(browser, viewport, tower);
    return new FixturePaneDriver(context, await context.newPage(), viewport, tower, browser);
  }

  get requests(): readonly string[] {
    return this.seen;
  }

  clearRequests(): void {
    this.seen = [];
  }

  async setSetting(value: 'on' | 'off'): Promise<void> {
    await stub(this.page, 'PUT', 'api/conversation-view/setting', { conversationView: value });
  }

  async openPage(tabs: readonly PaneTab[], place?: Place): Promise<void> {
    this.tabs = tabs.map(tab => ({ ...tab, terminalId: this.terminalIdOf(tab.id) }));
    for (const tab of this.tabs) {
      if (tab.harness !== 'claude' && tab.harness !== 'codex') continue;
      await stub(this.page, 'PUT', `__stub/conversation/${tab.terminalId}`, {
        entries: tab.entries ?? [],
        ...(tab.recordFound === undefined ? {} : { recordFound: tab.recordFound }),
        ...(tab.version === undefined ? {} : { version: tab.version }),
        ...(tab.verified === undefined ? {} : { verified: tab.verified }),
      });
    }
    const flipped = this.tabs.filter(tab => tab.flipped === true).map(tab => tab.id);
    await rememberFlipped(this.context, `${ORIGIN}${this.pageAt(place ?? this.place)}`, flipped);
    await this.visit(place ?? this.place);
  }

  private pageAt(place: Place): string {
    return `${BASE}t/${place.tower}/workspace/${place.workspace}/conversation-pane.html`;
  }

  async visit(place: Place): Promise<void> {
    this.place = place;
    const config = this.tabs.map(({ id, terminalId, harness, kind, pane }) => ({ id, terminalId, harness, kind: kind ?? 'agent', pane }));
    await this.page.goto(`${this.pageAt(place)}?tabs=${encodeURIComponent(JSON.stringify(config))}`);
    await this.waitForTerminals();
  }

  async reload(): Promise<void> {
    await this.page.reload();
    await this.waitForTerminals();
  }

  tab(id: string): Locator {
    return this.page.locator(`[data-tab-id="${id}"]`);
  }

  async showTab(id: string): Promise<void> {
    await this.page.getByRole('tab', { name: id, exact: true }).click();
  }

  async append(id: string, entries: readonly ConversationEntry[]): Promise<void> {
    await stub(this.page, 'POST', `__stub/conversation/${this.terminalOf(id)}/events`, {
      events: [{ type: 'entries', sessionId: '', entries, initial: false, cursor: '', hasEarlier: false }],
    });
  }

  /** Spec 2410: events sent on a tab's stream as Tower would (its state, a misfit with its program's version). */
  async pushEvents(id: string, events: readonly ConversationStreamEvent[]): Promise<void> {
    await stub(this.page, 'POST', `__stub/conversation/${this.terminalOf(id)}/events`, { events });
  }

  async appendMisfit(id: string): Promise<void> {
    await stub(this.page, 'POST', `__stub/conversation/${this.terminalOf(id)}/events`, {
      events: [{ type: 'misfit', ...FIXTURE_MISFIT }],
    });
  }

  async dropStream(id: string, ms: number): Promise<void> {
    await stub(this.page, 'POST', `__stub/conversation/${this.terminalOf(id)}/drop`, { ms });
  }

  async streams(): Promise<StreamCounts> {
    return await stub(this.page, 'GET', '__stub/streams') as StreamCounts;
  }

  async writeTerminal(id: string, text: string): Promise<void> {
    const path = this.socketPath(id);
    await this.page.evaluate(([where, what]) => {
      (window as unknown as { __ptyWriteTo: (path: string, text: string) => void }).__ptyWriteTo(where, what);
    }, [path, text] as const);
  }

  async terminalTraffic(id: string): Promise<TerminalTraffic> {
    const path = this.socketPath(id);
    return await this.page.evaluate(where => {
      type Record = {
        resizes: Array<{ cols: number; rows: number }>;
        frames: string[];
        connections: number;
        controls: Array<{ type: string }>;
      };
      const record = (window as unknown as { __ptys: { [path: string]: Record | undefined } }).__ptys[where];
      return {
        resizes: record?.resizes.length ?? 0,
        size: record?.resizes.at(-1) ?? null,
        frames: [...(record?.frames ?? [])],
        connections: record?.connections ?? 0,
        controls: (record?.controls ?? []).map(control => control.type),
      };
    }, path);
  }

  async terminalScreen(id: string): Promise<string> {
    const screen = await this.page.evaluate(selector => {
      return (window as unknown as { __xtermScreen: (selector: string) => string | null }).__xtermScreen(selector);
    }, `[data-tab-id="${id}"]`);
    if (screen === null) throw new Error(`no terminal drawn in tab ${id}`);
    return screen;
  }

  /** The same tabs in a second window of this device (its storage shared), on the same place. */
  async anotherWindow(): Promise<FixturePaneDriver> {
    const other = new FixturePaneDriver(this.context, await this.context.newPage(), this.viewport, this.tower, this.browser, this.own);
    other.tabs = this.tabs;
    await other.visit(this.place);
    return other;
  }

  async anotherDevice(tabs: readonly PaneTab[], place: Place): Promise<PaneDriver> {
    const other = await FixturePaneDriver.create(this.browser, this.viewport, this.tower);
    await other.openPage(tabs, place);
    return other;
  }

  async close(): Promise<void> {
    await this.context.close();
  }

  private terminalOf(id: string): string {
    const tab = this.tabs.find(candidate => candidate.id === id);
    if (tab === undefined) throw new Error(`no tab ${id} on the page`);
    return tab.terminalId;
  }

  private socketPath(id: string): string {
    return this.socketPathOf(id);
  }

  /** A tab's terminal id: fixed by its id on this device, before the page opens. */
  terminalIdOf(id: string): string {
    return `p${this.own}-${id}`;
  }

  socketPathOf(id: string): string {
    return `/ws/terminal/${encodeURIComponent(this.terminalIdOf(id))}`;
  }

  /** Until every tab's terminal has connected (its prompt drawn), however many are on the page. */
  private async waitForTerminals(): Promise<void> {
    const paths = this.tabs.map(tab => this.socketPath(tab.id));
    await this.page.waitForFunction(wanted => {
      const ptys = (window as unknown as { __ptys?: Record<string, { delivered: unknown[] }> }).__ptys ?? {};
      return wanted.every(path => (ptys[path]?.delivered.length ?? 0) > 0);
    }, paths);
  }
}

/** The view's tab, and beside it a tab left on its terminal and a codex tab (`InputDriver`). */
const INPUT_TABS = { view: 'architect', claude: 'builder-claude', codex: 'builder-codex' } as const;

/**
 * The box over the pane fixture: the real `AgentPane`, `Terminal` and view, over the fake socket. The view's
 * agent is Claude Code's unless `harness` names Codex's (Spec 2414).
 */
export class FixtureInputDriver implements InputDriver {
  private constructor(
    private readonly pane: FixturePaneDriver,
    private readonly harness: 'claude' | 'codex' = 'claude',
  ) {}

  static async create(browser: Browser, viewport: Viewport, harness: 'claude' | 'codex' = 'claude'): Promise<FixtureInputDriver> {
    return new FixtureInputDriver(await FixturePaneDriver.create(browser, viewport), harness);
  }

  /** Until the view is drawn and, unless its Tower is too old, its box can send. */
  private async ready(takesLines = true): Promise<void> {
    await this.view.waitFor();
    if (takesLines) await this.page.locator('.cv-view[data-lines="ready"]').waitFor();
  }

  get page(): Page {
    return this.pane.page;
  }

  get viewport(): Viewport {
    return this.pane.viewport;
  }

  get view(): Locator {
    return this.pane.tab(INPUT_TABS.view).locator('.cv-view');
  }

  get box(): Locator {
    return this.view.getByRole('textbox', { name: 'Type to the agent' });
  }

  get sendButton(): Locator {
    return this.view.getByRole('button', { name: 'Send', exact: true });
  }

  get stopButton(): Locator {
    return this.view.getByRole('button', { name: /^Stop/ });
  }

  get attachButton(): Locator {
    return this.view.getByRole('button', { name: 'Attach a file', exact: true });
  }

  async open(entries: readonly ConversationEntry[], script?: LineScript): Promise<void> {
    await this.pane.setSetting('on');
    if (script !== undefined) {
      await this.page.addInitScript(([path, lines]) => {
        const held = window as unknown as { __ptyLines?: Record<string, unknown> };
        held.__ptyLines = { ...(held.__ptyLines ?? {}), [path]: lines };
      }, [this.socketPathFor(INPUT_TABS.view), script] as const);
    }
    await this.pane.openPage([
      { id: INPUT_TABS.view, harness: this.harness, pane: 'left', entries, flipped: true },
      { id: INPUT_TABS.claude, harness: 'claude', pane: 'left', entries: [] },
      { id: INPUT_TABS.codex, harness: 'codex', pane: 'left' },
    ]);
    await this.ready(script?.takesLines !== false);
  }

  async reload(): Promise<void> {
    await this.pane.reload();
    await this.ready();
  }

  async anotherWindow(): Promise<InputDriver> {
    const other = new FixtureInputDriver(await this.pane.anotherWindow(), this.harness);
    await other.ready();
    return other;
  }

  async deviceStorage(): Promise<{ [key: string]: string }> {
    return await deviceStorage(this.page);
  }

  async putDeviceStorage(items: { [key: string]: string }): Promise<void> {
    await putDeviceStorage(this.page, items);
  }

  async breakStorage(how: 'full' | 'refused'): Promise<void> {
    await breakStorage(this.page, how);
  }

  otherTab(which: 'claude' | 'codex'): Locator {
    return this.pane.tab(INPUT_TABS[which]);
  }

  async showTab(which: 'view' | 'claude' | 'codex'): Promise<void> {
    await this.pane.showTab(INPUT_TABS[which]);
  }

  async script(script: LineScript): Promise<void> {
    await this.page.evaluate(([path, lines]) => {
      (window as unknown as { __ptyLines: Record<string, unknown> }).__ptyLines[path] = lines;
    }, [this.socketPath(), script] as const);
  }

  async setState(state: AgentState): Promise<void> {
    await stub(this.page, 'POST', `__stub/conversation/${this.terminalId()}/events`, { events: [{ type: 'state', ...state }] });
  }

  async append(entries: readonly ConversationEntry[]): Promise<void> {
    await this.pane.append(INPUT_TABS.view, entries);
  }

  async sentLines(): Promise<string[]> {
    return await this.page.evaluate(where => {
      const record = (window as unknown as { __ptys: Record<string, { lines: Array<{ text: string }> } | undefined> }).__ptys[where];
      return (record?.lines ?? []).map(line => line.text);
    }, this.socketPath());
  }

  async sentAttachments(): Promise<string[][]> {
    return await this.page.evaluate(where => {
      const record = (window as unknown as { __ptys: Record<string, { lines: Array<{ attachments: string[] }> } | undefined> }).__ptys[where];
      return (record?.lines ?? []).map(line => line.attachments);
    }, this.socketPath());
  }

  async attach(files: readonly InputFile[]): Promise<void> {
    await chooseFiles(this.page, this.attachButton, files, this.viewport.touch);
  }

  async pasteImages(files: readonly InputFile[], text?: string): Promise<void> {
    await pasteFiles(this.box, files, text);
  }

  async dropImages(files: readonly InputFile[]): Promise<void> {
    await dropFiles(this.box, files);
  }

  async uploads(): Promise<UploadSeen[]> {
    return (await stub(this.page, 'GET', '__stub/paste-image') as { uploads: UploadSeen[] }).uploads;
  }

  async failUploads(...failures: UploadFailure[]): Promise<void> {
    await stub(this.page, 'PUT', '__stub/paste-image', { failures });
  }

  async holdUploads(): Promise<() => Promise<void>> {
    await stub(this.page, 'PUT', '__stub/paste-image', { hold: true });
    return async () => { await stub(this.page, 'PUT', '__stub/paste-image', { hold: false }); };
  }

  async sentKeys(): Promise<string[]> {
    return await this.page.evaluate(where => {
      const record = (window as unknown as { __ptys: Record<string, { keys: Array<{ key: string }> } | undefined> }).__ptys[where];
      return (record?.keys ?? []).map(key => key.key);
    }, this.socketPath());
  }

  async resultAges(): Promise<{ [id: number]: number }> {
    return await this.page.evaluate(where => {
      const record = (window as unknown as { __ptys: Record<string, { answeredAt: Record<number, number> } | undefined> }).__ptys[where];
      const now = performance.now();
      return Object.fromEntries(Object.entries(record?.answeredAt ?? {}).map(([id, at]) => [id, now - at]));
    }, this.socketPath());
  }

  async traffic(): Promise<TerminalTraffic> {
    return await this.pane.terminalTraffic(INPUT_TABS.view);
  }

  async dropConnection(ms: number): Promise<void> {
    await this.page.evaluate(([where, wait]) => {
      (window as unknown as { __ptyDrop: (path: string, ms: number) => void }).__ptyDrop(where, wait);
    }, [this.socketPath(), ms] as const);
  }

  async giveUpConnection(): Promise<void> {
    await this.page.evaluate(where => {
      (window as unknown as { __ptyGone: (path: string, ms: number) => void }).__ptyGone(where, 0);
    }, this.socketPath());
  }

  async hideAndShow(): Promise<void> {
    await hideAndShow(this.page);
  }

  async coverBottom(px: number): Promise<void> {
    await coverBottom(this.page, px);
  }

  async close(): Promise<void> {
    await this.pane.close();
  }

  private terminalId(): string {
    return this.pane.terminalIdOf(INPUT_TABS.view);
  }

  private socketPath(): string {
    return this.socketPathFor(INPUT_TABS.view);
  }

  private socketPathFor(id: string): string {
    return this.pane.socketPathOf(id);
  }
}
