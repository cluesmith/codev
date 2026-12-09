/**
 * The scenarios' driver against the stub Tower vite serves for the fixture pages
 * (`../fixture/stub-tower.ts`). Each `open` is a new conversation id, so tests running side by side
 * on one dev server never share one.
 */

import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { ConversationEntry, ConversationStreamEvent } from '@cluesmith/codev-types';
import type { AgentState, ConversationDriver, LiveCapture, Viewport } from './driver.js';

const BASE = '/playwright/fixture/';
let opened = 0;

export class FixtureDriver implements ConversationDriver {
  private id = '';
  private held = new Set<string>();

  private constructor(
    private readonly context: BrowserContext,
    readonly page: Page,
    readonly viewport: Viewport,
  ) {}

  static async create(browser: Browser, viewport: Viewport): Promise<FixtureDriver> {
    const context = await browser.newContext({
      baseURL: 'http://localhost:5197',
      viewport: { width: viewport.width, height: viewport.height },
      hasTouch: viewport.touch,
      isMobile: viewport.touch,
      locale: 'en-GB',
      timezoneId: 'UTC',
    });
    return new FixtureDriver(context, await context.newPage(), viewport);
  }

  async open(entries: readonly ConversationEntry[]): Promise<void> {
    opened += 1;
    this.id = `c${process.pid}-${opened}-${Date.now()}`;
    this.held = new Set(entries.map(entry => entry.uuid));
    await this.control('PUT', `__stub/conversation/${this.id}`, { entries });
    await this.page.goto(`${BASE}conversation.html?id=${encodeURIComponent(this.id)}`);
    await this.waitForEntries();
  }

  async append(entries: readonly ConversationEntry[]): Promise<void> {
    for (const entry of entries) this.held.add(entry.uuid);
    await this.push([{ type: 'entries', sessionId: '', entries: [...entries], initial: false, cursor: '', hasEarlier: false }]);
    await this.waitForEntries();
  }

  async setState(state: AgentState): Promise<void> {
    await this.push([{ type: 'state', ...state }]);
  }

  async startLive(capture: LiveCapture): Promise<void> {
    await this.push(capture.events.map(event => ({ type: 'live', ...event })));
  }

  async recordReply(entries: readonly ConversationEntry[]): Promise<void> {
    await this.append(entries);
  }

  async dropStream(ms: number): Promise<void> {
    await this.control('POST', `__stub/conversation/${this.id}/drop`, { ms });
  }

  async reload(): Promise<void> {
    await this.page.reload();
    await this.waitForEntries();
  }

  async close(): Promise<void> {
    await this.context.close();
  }

  private async push(events: ConversationStreamEvent[]): Promise<void> {
    await this.control('POST', `__stub/conversation/${this.id}/events`, { events });
  }

  /** Until the page holds every distinct entry the record does. */
  private async waitForEntries(): Promise<void> {
    await this.page.waitForFunction(count => document.body.dataset.cvEntries === String(count), this.held.size);
  }

  private async control(method: 'PUT' | 'POST', path: string, body: unknown): Promise<void> {
    const response = await this.page.request.fetch(`${BASE}${path}`, { method, data: body });
    if (!response.ok()) throw new Error(`stub Tower ${method} ${path}: ${response.status()} ${await response.text()}`);
  }
}
