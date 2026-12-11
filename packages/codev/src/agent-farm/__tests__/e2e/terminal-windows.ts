/**
 * Windows on one terminal, for the suites that open it in several (Spec 2202, Issue #2210): pages of
 * different sizes on a throwaway Tower's dashboard, their screens readable as text, and Tower's own
 * account of who holds the size.
 */

import { expect } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { TerminalViewersReport } from '@cluesmith/codev-types';
import { towerAuthHeaders } from './tower-key.js';

const TOWER_PORT = process.env.TOWER_TEST_PORT;
if (!TOWER_PORT || TOWER_PORT === '4100') {
  throw new Error('TOWER_TEST_PORT must be set to a throwaway Tower port (not 4100, the live Tower) for the terminal window suites.');
}
export const TOWER_URL = `http://localhost:${TOWER_PORT}`;

const contexts: BrowserContext[] = [];

/** Close every window {@link openWindow} opened. */
export async function closeWindows(): Promise<void> {
  for (const context of contexts.splice(0)) await context.close();
}

/** Refuse WebGL, and a 2D context to xterm's canvas layers, so xterm draws with its DOM renderer. */
function xtermDrawsAsText(): void {
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null;
    if (type === '2d' && Array.from(this.classList).some((name) => /^xterm-.+-layer$/.test(name))) return null;
    return (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
  } as unknown as typeof getContext;
}

/** Keep each terminal socket the page opens, so a test can drop it as a network blip would. */
function keepSockets(): void {
  const Native = window.WebSocket;
  const kept: WebSocket[] = [];
  (window as unknown as { __sockets: WebSocket[] }).__sockets = kept;
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      if (String(url).includes('/ws/terminal/')) kept.push(this);
    }
  } as typeof WebSocket;
}

export interface Window {
  page: Page;
  /** The terminal's screen rows as text. */
  rows: () => Promise<string[]>;
  /** The font size xterm draws at, in px. */
  fontSize: () => Promise<number>;
  /** The size line's text, or null when it is not shown. */
  line: () => Promise<string | null>;
}

export async function openWindow(browser: Browser, url: string, viewport: { width: number; height: number }, isMobile = false): Promise<Window> {
  const context = await browser.newContext({ viewport, isMobile, hasTouch: isMobile });
  contexts.push(context);
  // Links open a stub page, never the network.
  await context.route('https://example.invalid/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  const page = await context.newPage();
  await page.addInitScript(xtermDrawsAsText);
  await page.addInitScript(keepSockets);
  await page.goto(url);
  const terminal = page.locator('.fullscreen-terminal .terminal-container');
  await expect(terminal).toBeVisible({ timeout: 15_000 });
  const rowsEl = terminal.locator('.xterm-rows');
  return {
    page,
    rows: async () => (await rowsEl.evaluate((el) => Array.from(el.children).map((row) => row.textContent ?? ''))).map((r) => r.replace(/ /g, ' ')),
    fontSize: async () => rowsEl.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    line: async () => {
      const line = page.locator('.terminal-size-line-text');
      return (await line.count()) > 0 ? line.textContent() : null;
    },
  };
}

/** Tower's `GET /api/terminals/:id/viewers`. */
export async function viewers(terminalId: string): Promise<TerminalViewersReport> {
  const response = await fetch(`${TOWER_URL}/api/terminals/${terminalId}/viewers`, { headers: towerAuthHeaders() });
  expect(response.ok).toBe(true);
  return response.json() as Promise<TerminalViewersReport>;
}
