/**
 * Issue #2161, end to end: a person pastes into a dashboard terminal on a real Tower.
 *
 * An image over the paste limit is refused by the page before anything is sent: the terminal shows
 * codev-types' message, and no request to Tower's paste-image route leaves the page. One at the
 * limit is sent once, arrives whole, and its stored path is pasted into the shell.
 *
 * What must not change is pinned too: a text paste reaches the shell exactly once. A clipboard
 * holding both an image and text (a screenshot tool, an office app) pastes the image, never the
 * text, whether the image is sent or refused as too large.
 *
 * Both ways a paste reaches the terminal are driven: the paste shortcut (Cmd+V, or Ctrl+Shift+V
 * off a Mac), which reads the clipboard, and a native paste event (a context menu, a phone's
 * long-press), aimed where the browser aims one: xterm.js's focused textarea. Before #2161 the
 * second never reached Terminal's image handler, as xterm.js stops the event at its textarea, so
 * an image pasted that way was never uploaded and only the clipboard's text was pasted. The
 * clipboard the shortcut reads is the test's, in this page only: the machine's own clipboard is
 * never read or written. What reaches the shell is counted in the terminal's data frames.
 *
 * xterm draws on WebGL or a canvas. The page here refuses both to xterm's layers, so Terminal falls
 * back by its own code to xterm's DOM renderer, which draws the same screen as text.
 *
 * Isolation, as the Decisions tab suite: a throwaway Tower (TOWER_TEST_PORT, never 4100, with its
 * own state and socket dirs, enforced by its config) and a throwaway `mkdtemp` workspace outside the
 * repository, removed afterwards with the images Tower stored.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts bugfix-2161
 */

import { test, expect } from './tower-auth.js';
import type { Page, Request } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { NOT_ATTACHABLE, PASTE_IMAGE_MAX_BYTES, pasteImageTooLargeMessage } from '@cluesmith/codev-types';
import { closeWorkspaceShells, startWorkspace } from './workspace-shells.js';

const TOWER_PORT = process.env.TOWER_TEST_PORT;
if (!TOWER_PORT || TOWER_PORT === '4100') {
  throw new Error('TOWER_TEST_PORT must be set to a throwaway Tower port (not 4100, the live Tower) for the paste-limit suite.');
}
const TOWER_URL = `http://localhost:${TOWER_PORT}`;
const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../');

/** Where Tower stores a pasted image: `paste-images` in its own state folder (Spec 2337 R1.3). */
const STATE_DIR = process.env.CODEV_AGENT_FARM_DIR;
if (!STATE_DIR) throw new Error('CODEV_AGENT_FARM_DIR must name the throwaway Tower\'s state folder for the paste-limit suite.');
const PASTE_DIR = join(realpathSync(STATE_DIR), 'paste-images');

let workspace: { root: string; url: string } | null = null;
const stored: string[] = [];

function workspaceUrl(): string {
  if (!workspace) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'paste-limit-e2e-')));
    if (!relative(REPO_ROOT, root).startsWith('..')) throw new Error(`refusing a test workspace inside the repo: ${root}`);
    workspace = { root, url: `${TOWER_URL}/workspace/${Buffer.from(root).toString('base64url')}/` };
  }
  return workspace.url;
}

test.afterAll(async () => {
  // Issue #2156: the shells that made the workspace running go first, then the folder.
  await closeWorkspaceShells();
  if (workspace) rmSync(workspace.root, { recursive: true, force: true });
  // Only an image Tower stored for this suite: a paste-<uuid> file directly in its paste folder.
  for (const file of stored) {
    if (dirname(realpathSync(file)) === PASTE_DIR && /^paste-[0-9a-f-]{36}\.png$/.test(basename(file))) rmSync(file);
  }
});

/** Refuse WebGL, and a 2D context to xterm's canvas layers, so xterm draws with its DOM renderer. */
function xtermDrawsAsText(): void {
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null;
    if (type === '2d' && Array.from(this.classList).some((name) => /^xterm-.+-layer$/.test(name))) return null;
    return (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
  } as unknown as typeof getContext;
}

interface Shell {
  /** The terminal's screen as text, its rows run together so a wrapped line reads whole. */
  screen: () => Promise<string>;
  /** Every request to Tower's paste-image route that left the page. */
  pasteRequests: Request[];
  /** How many times `text` has gone to the shell in the terminal's data frames. */
  sentCount: (text: string) => number;
}

/** A terminal data frame: 0x01, then the UTF-8 input (Terminal.tsx). */
const FRAME_DATA = 0x01;

const occurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

const isPasteImage = (url: string): boolean => new URL(url).pathname.endsWith('/api/paste-image');

/** A fresh shell in the throwaway workspace, open full screen and focused, as a person has it. */
async function openShell(page: Page): Promise<Shell> {
  const url = workspaceUrl();
  const id = await startWorkspace(url);
  await page.addInitScript(xtermDrawsAsText);
  const pasteRequests: Request[] = [];
  page.on('request', (request) => {
    if (isPasteImage(request.url())) pasteRequests.push(request);
  });
  const sent: string[] = [];
  page.on('websocket', (socket) => {
    if (!new URL(socket.url()).pathname.includes('/ws/terminal/')) return;
    socket.on('framesent', ({ payload }) => {
      const bytes = typeof payload === 'string' ? Buffer.from(payload, 'utf-8') : payload;
      if (bytes[0] === FRAME_DATA) sent.push(bytes.subarray(1).toString('utf-8'));
    });
  });
  await page.goto(`${url}?tab=${id}&fullscreen=1`);
  const terminal = page.locator('.fullscreen-terminal .terminal-container');
  await expect(terminal).toBeVisible({ timeout: 15_000 });
  const rows = terminal.locator('.xterm-rows');
  const screen = async (): Promise<string> =>
    (await rows.evaluate((el) => Array.from(el.children).map((row) => row.textContent ?? '').join(''))).replace(/ /g, ' ');
  // The shell's prompt is on screen: the DOM renderer is drawing and the session is live.
  await expect.poll(async () => (await screen()).trim().length, { timeout: 15_000 }).toBeGreaterThan(0);
  await terminal.click();
  return { screen, pasteRequests, sentCount: (text) => occurrences(sent.join(''), text) };
}

type Via = 'the paste shortcut' | 'a paste event';

/**
 * What the clipboard holds: an image of `imageBytes` bytes, text, or both. The image's bytes begin as a
 * PNG, as the route keeps only images (Spec 2337 R1.2); `notAnImage` makes them anything else, typed
 * `image/png` all the same.
 */
interface Clip {
  imageBytes?: number;
  text?: string;
  notAnImage?: boolean;
}

/** Paste `clip` into the focused terminal. */
async function paste(page: Page, via: Via, clip: Clip): Promise<void> {
  if (via === 'the paste shortcut') {
    await page.evaluate(({ imageBytes, text, notAnImage }) => {
      const pngOf = (bytes: number): Uint8Array => {
        const image = new Uint8Array(bytes);
        if (!notAnImage) image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        return image;
      };
      const parts: Record<string, Blob> = {};
      if (imageBytes !== undefined) parts['image/png'] = new Blob([pngOf(imageBytes)], { type: 'image/png' });
      if (text !== undefined) parts['text/plain'] = new Blob([text], { type: 'text/plain' });
      Object.defineProperty(navigator.clipboard, 'read', { configurable: true, value: async () => [new ClipboardItem(parts)] });
      Object.defineProperty(navigator.clipboard, 'readText', { configurable: true, value: async () => text ?? '' });
    }, clip);
    const isMac = await page.evaluate(() => navigator.platform.toUpperCase().includes('MAC'));
    await page.keyboard.press(isMac ? 'Meta+v' : 'Control+Shift+v');
    return;
  }
  await page.evaluate(({ imageBytes, text, notAnImage }) => {
    const pngOf = (bytes: number): Uint8Array => {
      const image = new Uint8Array(bytes);
      if (!notAnImage) image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      return image;
    };
    const data = new DataTransfer();
    // The text first: the image is found past it.
    if (text !== undefined) data.setData('text/plain', text);
    if (imageBytes !== undefined) data.items.add(new File([pngOf(imageBytes)], 'pasted.png', { type: 'image/png' }));
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, clip);
}

/** Text no shell prints on its own. */
const marker = (): string => `codev-2161-text-${randomBytes(6).toString('hex')}`;

/** Paste an image at the limit; return the path Tower stored it at, once the answer is in. */
async function pasteImageAtLimit(page: Page, via: Via, shell: Shell, text?: string): Promise<string> {
  const answered = page.waitForResponse((response) => isPasteImage(response.url()), { timeout: 15_000 });
  await paste(page, via, { imageBytes: PASTE_IMAGE_MAX_BYTES, text });
  const response = await answered;
  expect(response.status()).toBe(200);
  const { path } = await response.json() as { path: string };
  stored.push(path);
  expect(shell.pasteRequests).toHaveLength(1);
  expect(shell.pasteRequests[0].method()).toBe('POST');
  expect(statSync(path).size).toBe(PASTE_IMAGE_MAX_BYTES);
  await expect.poll(shell.screen, { timeout: 10_000 }).toContain(basename(path));
  return path;
}

const TOO_LARGE = `[${pasteImageTooLargeMessage(PASTE_IMAGE_MAX_BYTES + 1)}]`;

for (const via of ['the paste shortcut', 'a paste event'] as const) {
  test(`an image over the limit, by ${via}: the terminal says why, and nothing is sent`, async ({ page }) => {
    const shell = await openShell(page);

    await paste(page, via, { imageBytes: PASTE_IMAGE_MAX_BYTES + 1 });

    expect(TOO_LARGE).toBe('[Image too large: 10.1 MB, and the limit is 10 MB]');
    await expect.poll(shell.screen, { timeout: 10_000 }).toContain(TOO_LARGE);
    // Time for a request on its way to have left the page.
    await page.waitForTimeout(1_000);
    expect(shell.pasteRequests).toHaveLength(0);
    expect(await shell.screen()).not.toContain('Image upload failed');
  });

  test(`an image at the limit, by ${via}: sent once, whole, and its path pasted`, async ({ page }) => {
    const shell = await openShell(page);

    const path = await pasteImageAtLimit(page, via, shell);

    expect(shell.sentCount(path)).toBe(1);
    expect(await shell.screen()).not.toContain('Image too large');
  });

  test(`a text paste, by ${via}: it reaches the shell exactly once, and nothing goes to Tower's image route`, async ({ page }) => {
    const shell = await openShell(page);
    const text = marker();

    await paste(page, via, { text });

    await expect.poll(() => shell.sentCount(text), { timeout: 10_000 }).toBe(1);
    await expect.poll(shell.screen, { timeout: 10_000 }).toContain(text);
    // Time for a second copy on its way to have gone.
    await page.waitForTimeout(1_000);
    expect(shell.sentCount(text)).toBe(1);
    expect(occurrences(await shell.screen(), text)).toBe(1);
    expect(shell.pasteRequests).toHaveLength(0);
  });

  test(`an image with text, by ${via}: the image is pasted, never the text`, async ({ page }) => {
    const shell = await openShell(page);
    const text = marker();

    await pasteImageAtLimit(page, via, shell, text);

    await page.waitForTimeout(1_000);
    expect(shell.sentCount(text)).toBe(0);
    expect(await shell.screen()).not.toContain(text);
  });

  test(`a file that is not an image, by ${via}: Tower refuses it, the terminal says why, and no path is pasted (Spec 2337 R1.2, Issue #2460)`, async ({ page }) => {
    const shell = await openShell(page);
    const answered = page.waitForResponse((response) => isPasteImage(response.url()), { timeout: 15_000 });

    await paste(page, via, { imageBytes: 4096, notAnImage: true });

    expect((await answered).status()).toBe(415);
    await expect.poll(shell.screen, { timeout: 10_000 }).toContain(`[Image upload failed: ${NOT_ATTACHABLE}]`);
    expect(shell.sentCount(PASTE_DIR)).toBe(0);
  });

  test(`an image over the limit with text, by ${via}: the message, and neither is sent`, async ({ page }) => {
    const shell = await openShell(page);
    const text = marker();

    await paste(page, via, { imageBytes: PASTE_IMAGE_MAX_BYTES + 1, text });

    await expect.poll(shell.screen, { timeout: 10_000 }).toContain(TOO_LARGE);
    await page.waitForTimeout(1_000);
    expect(shell.pasteRequests).toHaveLength(0);
    expect(shell.sentCount(text)).toBe(0);
    expect(await shell.screen()).not.toContain(text);
  });
}
