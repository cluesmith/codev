/**
 * Issue #2253, end to end: on a phone, with the on-screen keyboard up, the line being typed and its send
 * control stay above the keyboard in every place a person types, on the workspace dashboard and on
 * Tower's landing page; when the keyboard goes, the layout is exactly as it was; the terminal is never
 * resized for it.
 *
 * The keyboard is simulated, as no real one exists here: the visual viewport is shortened by what it
 * covers and, as a browser does to bring the focused field into view, panned down by some or all of
 * that (`offsetTop`), then `resize` and `scroll` are sent, which is what Safari and Chrome on Android send
 * when the keyboard opens. The places:
 * - the terminal's cursor line: a shell tab on the dashboard, and a machine shell in the Machine
 *   Manager's pane on the landing page (the Machine Manager's own terminal is the same AgentPane and
 *   Terminal in the same pane). No row of keys is drawn under the terminal (Issue #2281): it fills its
 *   pane to the bottom;
 * - the Attention tab's Ask box and note box with their Ask and send button, on both pages, on the last
 *   card, whose boxes the list could not scroll above the keyboard before.
 * The conversation view's box is apps/web's (`playwright/conversation/input.scenarios.ts`, SC2.18).
 *
 * Isolation, as the Decisions tab suite whose config runs this one: a throwaway Tower (TOWER_TEST_PORT,
 * never 4100, its own state and socket dirs), throwaway workspaces outside the repository, shells closed
 * and folders removed afterwards. Each shell runs `bash --norc` with the prompt `$ `, so no path or
 * machine name is on screen.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts bugfix-2253
 */

import { test, expect } from './tower-auth.js';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { closeWorkspaceShells, startShell } from './workspace-shells.js';
import { TOWER_URL, viewers } from './terminal-windows.js';
import { towerAuthHeaders } from './tower-key.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../');
const STUB_ARCHITECT = resolve(import.meta.dirname, '../helpers/architect-stub.mjs');
const PHONE = { width: 390, height: 844 };
/** What the simulated keyboard covers: an iPhone's keyboard with its suggestion bar, about. */
const KEYBOARD = 300;

test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

const folders: string[] = [];

test.afterAll(async () => {
  await closeWorkspaceShells();
  // Machine shells this suite opened on the landing page.
  const headers = towerAuthHeaders();
  const listed = await fetch(`${TOWER_URL}/api/machine-shells`, { headers });
  if (listed.ok) {
    const body = await listed.json() as { shells?: Array<{ id: string }> } | Array<{ id: string }>;
    const shells = Array.isArray(body) ? body : body.shells ?? [];
    for (const shell of shells) await fetch(`${TOWER_URL}/api/machine-shells/${shell.id}`, { method: 'DELETE', headers });
  }
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/**
 * The fold control of the Tower page's Attention row `ref` (`workspace › id`), open or folded: it names the
 * row either way, where the row's link is there only while it is folded (Issue #2443).
 */
function foldOf(page: Page, ref: string): Locator {
  return page.locator(`.codev-machine-chevron[aria-label="Show ${ref}"], .codev-machine-chevron[aria-label="Hide ${ref}"]`);
}

function folderIn(parent: string, prefix: string): string {
  mkdirSync(parent, { recursive: true });
  const root = realpathSync(mkdtempSync(join(parent, prefix)));
  folders.push(root);
  if (!relative(REPO_ROOT, root).startsWith('..')) throw new Error(`refusing a test workspace inside the repo: ${root}`);
  return root;
}

const workspaceUrl = (root: string) => `${TOWER_URL}/workspace/${Buffer.from(root).toString('base64url')}/`;

/** Make the terminal draw its screen as text (no WebGL or canvas renderer), so its rows can be read. */
function xtermDrawsAsText(): void {
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null;
    if (type === '2d' && Array.from(this.classList).some((name) => /^xterm-.+-layer$/.test(name))) return null;
    return (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
  } as unknown as typeof getContext;
}

/**
 * The on-screen keyboard covers `covered` px of the screen's bottom, and the browser has panned the
 * page down by `pan` px (at most `covered`) to bring the focused field into view. `covered` 0: it is gone.
 */
async function keyboard(page: Page, covered: number, pan = 0): Promise<void> {
  await page.evaluate(({ covered, pan }) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { configurable: true, get: () => window.innerHeight - covered });
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, get: () => pan });
    viewport.dispatchEvent(new Event('resize'));
    viewport.dispatchEvent(new Event('scroll'));
  }, { covered, pan });
}

interface Box { top: number; bottom: number }

async function boxOf(target: Locator): Promise<Box> {
  const box = await target.boundingBox();
  if (box === null) throw new Error(`not laid out: ${target}`);
  return { top: box.y, bottom: box.y + box.height };
}

/** The part of the page the person sees: the visual viewport, in the page's coordinates. */
async function seen(page: Page): Promise<Box> {
  return page.evaluate(() => ({ top: window.visualViewport!.offsetTop, bottom: window.visualViewport!.offsetTop + window.visualViewport!.height }));
}

/** Whether `target` lies wholly in what the person sees. */
async function inSight(page: Page, target: Locator): Promise<boolean> {
  const [box, view] = [await boxOf(target), await seen(page)];
  return box.top >= view.top - 0.5 && box.bottom <= view.bottom + 0.5;
}

/** A screenshot with the keyboard drawn over what it covers, and the part the browser panned off marked. */
async function shot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    const mark = (top: number, height: number, label: string) => {
      if (height <= 0) return;
      const band = document.createElement('div');
      band.className = 'bugfix-2253-mark';
      band.textContent = label;
      Object.assign(band.style, {
        position: 'fixed', left: '0', right: '0', top: `${top}px`, height: `${height}px`, zIndex: '2147483647',
        background: 'rgba(80, 80, 80, 0.92)', color: '#fff', font: '16px sans-serif', pointerEvents: 'none',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      });
      document.body.appendChild(band);
    };
    mark(0, viewport.offsetTop, 'panned off by the browser');
    mark(viewport.offsetTop + viewport.height, window.innerHeight - viewport.offsetTop - viewport.height, 'on-screen keyboard (simulated)');
  });
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: 'image/png' });
  await page.evaluate(() => document.querySelectorAll('.bugfix-2253-mark').forEach((band) => band.remove()));
}

/** A plain shell in the focused terminal: no rc files, so no path or machine name in its prompt. */
async function plainShell(page: Page, terminal: Locator): Promise<void> {
  await terminal.locator('.terminal-container').click();
  await page.keyboard.type("exec env PS1='$ ' /bin/bash --norc --noprofile\n");
  await expect(terminal.locator('.xterm-rows')).toContainText('$', { timeout: 10_000 });
}

/** Fill the screen, so the cursor's line is the grid's last. */
async function fillScreen(page: Page, terminal: Locator, upTo: number): Promise<void> {
  await page.keyboard.type(`clear; for i in $(seq 1 ${upTo}); do echo line $i; done\n`);
  await expect(terminal.locator('.xterm-rows')).toContainText(`line ${upTo}`, { timeout: 10_000 });
}

/**
 * The terminal with the keyboard up, then gone, in a page showing it: the terminal filling its pane to
 * the bottom, with no row of keys under it (Issue #2281); the cursor's line in sight, with no pan, half a
 * pan and a whole one; the grid's rows and Tower's size never changed; the layout back exactly
 * afterwards; and, with the keyboard up, a screen cleared (the cursor on the top row) and filled again
 * (the cursor at the bottom), so the line followed it.
 */
async function terminalKeepsItsLine(page: Page, terminal: Locator, terminalId: string | null, name: string, top: Locator): Promise<void> {
  const cursorLine = terminal.locator('.xterm-helper-textarea');
  const terminalWindow = terminal.locator('.terminal-keyboard-window');
  const rows = terminal.locator('.xterm-rows > div');
  await plainShell(page, terminal);
  await fillScreen(page, terminal, 80);
  const rowCount = await rows.count();
  const size = terminalId === null ? null : await viewers(terminalId);
  const parts = [cursorLine, terminalWindow, terminal.locator('.terminal-container'), top];
  const before = await Promise.all(parts.map(boxOf));
  expect(await inSight(page, cursorLine)).toBe(true);
  await expect(terminal.getByRole('button', { name: 'Esc', exact: true })).toHaveCount(0);
  expect(before[1].bottom, 'the terminal reaches its pane\'s bottom').toBeCloseTo((await boxOf(terminal)).bottom, 0);
  await shot(page, `${name}-no-keyboard`);

  for (const pan of [0, KEYBOARD / 2, KEYBOARD]) {
    await keyboard(page, KEYBOARD, pan);
    await expect.poll(() => inSight(page, cursorLine), { message: `the cursor's line, pan ${pan}` }).toBe(true);
    // Unpanned, the whole page is in sight: its top too.
    if (pan === 0) expect(await inSight(page, top)).toBe(true);
    await shot(page, `${name}-keyboard-pan-${pan}`);
  }
  expect(await rows.count()).toBe(rowCount);
  expect((await boxOf(terminal.locator('.terminal-container'))).bottom - (await boxOf(terminal.locator('.terminal-container'))).top)
    .toBeCloseTo(before[2].bottom - before[2].top, 0);

  // The cursor on the top row, then at the bottom again, with the keyboard up and no pan.
  await keyboard(page, KEYBOARD, 0);
  await page.keyboard.type('clear\n');
  await expect(rows.first()).toContainText('$');
  await expect.poll(() => inSight(page, cursorLine), { message: 'the cursor on the top row' }).toBe(true);
  await shot(page, `${name}-keyboard-cleared`);
  await fillScreen(page, terminal, 90);
  await expect.poll(() => inSight(page, cursorLine), { message: 'the cursor back at the bottom' }).toBe(true);
  expect(await rows.count()).toBe(rowCount);

  // The keyboard goes: everything where it was, to the pixel.
  await keyboard(page, 0);
  await expect.poll(async () => JSON.stringify(await Promise.all(parts.map(boxOf)))).toBe(JSON.stringify(before));
  if (size !== null && terminalId !== null) {
    const after = await viewers(terminalId);
    expect([after.cols, after.rows], 'Tower\'s size for the terminal').toEqual([size.cols, size.rows]);
  }
}

test('dashboard: a terminal tab keeps its cursor line above the keyboard, never resized', async ({ page }) => {
  test.setTimeout(120_000);
  const root = folderIn(tmpdir(), 'keyboard-e2e-');
  const url = workspaceUrl(root);
  const { id, terminalId } = await startShell(url);
  await page.addInitScript(xtermDrawsAsText);
  await page.goto(`${url}?tab=${id}`);
  const terminal = page.locator(`.terminal-tab-pane[data-tab-id="${id}"]`);
  await expect(terminal.locator('.terminal-container')).toBeVisible({ timeout: 15_000 });
  await terminalKeepsItsLine(page, terminal, terminalId, 'dashboard-terminal', page.locator('.tab-bar'));
});

test('dashboard: under a copy\'s banner the terminal\'s bottom is in sight, keyboard or not', async ({ page }) => {
  test.setTimeout(60_000);
  const root = folderIn(tmpdir(), 'keyboard-e2e-copy-');
  const url = workspaceUrl(root);
  const { id } = await startShell(url);
  // Tower's state as for a copy not cut over (Spec 2104), which puts a banner over the page.
  await page.route('**/api/state', async (route) => {
    const response = await route.fetch();
    const state = await response.json() as Record<string, unknown>;
    state.copyOf = { towerId: 'tower-0001', towerSlug: 'studio', hostname: 'studio.example.invalid', exportedAt: '2026-12-01T10:00:00.000Z' };
    await route.fulfill({ response, json: state });
  });
  await page.addInitScript(xtermDrawsAsText);
  await page.goto(`${url}?tab=${id}`);
  await expect(page.locator('.mobile-wrapper > .copy-label--banner')).toBeVisible({ timeout: 15_000 });
  const terminalWindow = page.locator(`.terminal-tab-pane[data-tab-id="${id}"] .terminal-keyboard-window`);
  await expect(terminalWindow).toBeVisible({ timeout: 15_000 });
  expect(await inSight(page, terminalWindow)).toBe(true);
  await keyboard(page, KEYBOARD);
  await expect.poll(() => inSight(page, terminalWindow)).toBe(true);
  await shot(page, 'dashboard-copy-banner-keyboard');
  // The page polls its state: one may be in flight as it closes.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('landing page: a machine shell keeps its cursor line above the keyboard, never resized', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(xtermDrawsAsText);
  // The two panes (Issue #2376), the Machine Manager's behind the phone's switch.
  await page.goto(`${TOWER_URL}/?pane=both`);
  await page.locator('#pane-switch-manager').click();
  const pane = page.locator('#machine-manager-column .codev-mm-pane');
  await expect(pane).toBeVisible({ timeout: 15_000 });
  await pane.getByRole('button', { name: '+ Shell', exact: true }).click();
  const terminal = pane.locator('.codev-mm-pane__panel');
  await expect(terminal.locator('.terminal-container')).toBeVisible({ timeout: 15_000 });
  await terminalKeepsItsLine(page, terminal, null, 'landing-machine-shell', page.locator('.header'));
});

const QUESTIONS = ['First question?', 'Second question?', 'Last question?'];

/** Three waiting items; the last card's boxes are the list's last few hundred pixels. */
const DECISIONS = `# Pending owner decisions

## Open

### main-12 · 2026-10-17 9:38 pm PT · ${QUESTIONS[0]}

- **Problem:** one.

**Your word:** \`accept\` / \`rework\` / \`hold\`

### ops-3 · 2026-10-17 8:05 pm PT · ${QUESTIONS[1]}

- **Problem:** two.

**Your word:** \`raise\` / \`split\` / \`hold\`

### web-6 · 2026-10-17 7:45 pm PT · ${QUESTIONS[2]}

- **Context:** three.

**Your word:** \`keep\` / \`drop\` / \`hold\`

## Ruled
`;

/** Issue #2439: a card that takes a word has one box, sent by its send button or asked by `Ask its architect`. */
function ownWords(card: Locator): Locator {
  return card.getByRole('textbox', { name: /^Your own answer/ });
}

/** Issue #2439: the one box, its send button (whatever it reads), and Ask its architect. */
function oneBox(card: Locator): { box: Locator; send: Locator; also: Locator } {
  return {
    box: ownWords(card),
    send: card.locator('.decisions-form-actions > .decisions-submit-btn'),
    also: card.getByRole('button', { name: 'Ask its architect', exact: true }),
  };
}

/**
 * In `card`, its one box typed into, then the keyboard up: the box and both its buttons in sight. The
 * browser's own pan is left out (none here), so what shows them is the page's.
 */
async function boxesStayInSight(page: Page, card: Locator, name: string): Promise<void> {
  const box = ownWords(card);
  await keyboard(page, 0);
  await box.tap();
  await page.keyboard.type('The owner types into the one box');
  await keyboard(page, KEYBOARD);
  await expect.poll(() => inSight(page, box), { message: 'the one box' }).toBe(true);
  expect(await inSight(page, card.getByRole('button', { name: 'Send my own answer', exact: true })), 'its send button').toBe(true);
  expect(await inSight(page, card.getByRole('button', { name: 'Ask its architect', exact: true })), 'its Ask its architect').toBe(true);
  await shot(page, `${name}-comment-keyboard`);
  await box.fill('');
  await keyboard(page, 0);
}

/**
 * A workspace with the three items and a stub `main`, started: listed, so the landing page's Attention tab
 * shows it; with an architect, so there is someone to ask. The caller stops it.
 */
async function startAttentionWorkspace(request: APIRequestContext): Promise<string> {
  const root = folderIn(join(homedir(), '.agent-farm', 'test-workspaces'), 'keyboard-e2e-attention-');
  mkdirSync(dirname(join(root, 'codev/state/pending-decisions.md')), { recursive: true });
  writeFileSync(join(root, 'codev/state/pending-decisions.md'), DECISIONS);
  mkdirSync(join(root, '.codev'), { recursive: true });
  writeFileSync(join(root, '.codev/config.json'), JSON.stringify({ shell: { architect: `${process.execPath} ${STUB_ARCHITECT}` } }));
  const launched = await request.post(`${TOWER_URL}/api/launch`, { data: { workspacePath: root } });
  expect(await launched.json()).toMatchObject({ success: true });
  return root;
}

test('the Attention tab, both pages: the one box and its buttons stay above the keyboard', async ({ page, request }) => {
  test.setTimeout(120_000);
  const root = await startAttentionWorkspace(request);
  try {
    await page.goto(workspaceUrl(root));
    const tab = page.getByRole('tab', { name: /Attention/ });
    await expect(tab).toBeVisible({ timeout: 15_000 });
    await tab.click();
    const last = page.getByRole('article', { name: QUESTIONS[2], exact: true });
    await expect(last).toBeVisible({ timeout: 10_000 });
    await boxesStayInSight(page, last, 'dashboard-attention');

    await page.goto(`${TOWER_URL}/`);
    const attention = page.getByRole('tab', { name: /^Attention\b/ });
    await attention.click();
    const ref = `${basename(root)} › web-6`;
    const row = page.locator('#machine-tab-panel-decisions li.codev-machine-decision').filter({ has: foldOf(page, ref) });
    await row.getByRole('button', { name: `Show ${ref}` }).click();
    const card = row.getByRole('article', { name: QUESTIONS[2], exact: true });
    await expect(card).toBeVisible({ timeout: 10_000 });
    await boxesStayInSight(page, card, 'landing-attention');
  } finally {
    await request.post(`${TOWER_URL}/api/stop`, { data: { workspacePath: root } });
  }
});

/**
 * Issue #2365: the boxes that grow as the owner types (the request's, an item's question's, a reply's),
 * typed into with the keyboard already up. Each screen is a phone and what its keyboard covers; what
 * counts is what is left, the visible height. The Tower page's header, pane switch and tabs stand above
 * its list (about 190 px; about 230 where its tabs take two lines, at 360 px with a count beside
 * Attention), so there the line being typed and Send show together from about 290 px of visible height
 * up; the workspace page's from 260 (360x560, a 300 px keyboard).
 */
const SCREENS = [
  { name: '390', viewport: { width: 390, height: 660 }, covered: KEYBOARD }, // the issue's
  { name: '412', viewport: { width: 412, height: 780 }, covered: 360 }, // an ordinary phone, a taller keyboard
  { name: '390x600', viewport: { width: 390, height: 600 }, covered: KEYBOARD }, // 300 px visible: near the Tower page's limit
] as const;
const SMALLEST = { name: '360x560', viewport: { width: 360, height: 560 }, covered: KEYBOARD } as const;

/** Enough words that every box reaches its limit and then scrolls inside itself. */
const LONG_TEXT = Array.from({ length: 20 }, (_, i) => `Sentence ${i + 1} of what the owner types here.`).join(' ');
const REQUEST_TITLE = 'Summarise the open release blockers';

interface Grown {
  /** What the person sees around the box, and around Send: the visual viewport, cut by every box that clips them. */
  seenBox: Box;
  seenSend: Box;
  /** The box's inside, where its text shows; the line being typed, its last; Send. */
  inside: Box;
  line: Box;
  send: Box;
  height: number;
  /** One line of text in the box, with its padding and borders: the shortest it may be. */
  oneLine: number;
  scrolls: boolean;
}

/** The box being typed in, its caret at the text's end, and its Send, as {@link Grown} says. */
async function measure(box: Locator, send: Locator): Promise<Grown> {
  const button = await send.elementHandle();
  return box.evaluate((field: HTMLTextAreaElement, button) => {
    const seen = (element: Element): { top: number; bottom: number } => {
      const viewport = window.visualViewport!;
      let top = viewport.offsetTop;
      let bottom = viewport.offsetTop + viewport.height;
      for (let around = element.parentElement; around !== null; around = around.parentElement) {
        if (getComputedStyle(around).overflowY === 'visible') continue;
        const rect = around.getBoundingClientRect();
        top = Math.max(top, rect.top + around.clientTop);
        bottom = Math.min(bottom, rect.top + around.clientTop + around.clientHeight);
      }
      return { top, bottom };
    };
    const style = getComputedStyle(field);
    const rect = field.getBoundingClientRect();
    const inside = { top: rect.top + field.clientTop, bottom: rect.top + field.clientTop + field.clientHeight };
    const lineHeight = style.lineHeight === 'normal' ? 1.2 * parseFloat(style.fontSize) : parseFloat(style.lineHeight);
    const lineBottom = inside.top - field.scrollTop + field.scrollHeight - parseFloat(style.paddingBottom);
    const send = button!.getBoundingClientRect();
    // An empty copy of the box, one row tall, beside it and unseen: the box's own styles, untouched.
    const oneRow = (): number => {
      const probe = field.cloneNode(false) as HTMLTextAreaElement;
      probe.removeAttribute('id');
      probe.removeAttribute('style');
      probe.rows = 1;
      Object.assign(probe.style, { position: 'absolute', visibility: 'hidden' });
      field.parentElement!.appendChild(probe);
      const height = probe.offsetHeight;
      probe.remove();
      return height;
    };
    return {
      seenBox: seen(field),
      seenSend: seen(button!),
      inside,
      line: { top: lineBottom - lineHeight, bottom: lineBottom },
      send: { top: send.top, bottom: send.bottom },
      height: rect.height,
      oneLine: oneRow(),
      scrolls: field.scrollHeight > field.clientHeight + 1,
    };
  }, button);
}

const within = (inner: Box, outer: Box): boolean => inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;

/** What the person cannot see that they must: none, or which, where. */
function cut(grown: Grown, sendShows: boolean): string[] {
  const wrong: string[] = [];
  if (!within(grown.line, grown.inside) || !within(grown.line, grown.seenBox)) {
    wrong.push(`the line being typed ${JSON.stringify(grown.line)}, in a box showing ${JSON.stringify(grown.inside)}, of ${JSON.stringify(grown.seenBox)} seen`);
  }
  if (sendShows && !within(grown.send, grown.seenSend)) wrong.push(`Send ${JSON.stringify(grown.send)}, of ${JSON.stringify(grown.seenSend)} seen`);
  return wrong;
}

/**
 * Tap the box; the keyboard comes up; then type, a word at a time. After each word the line being typed
 * shows, and so (`sendShows`) does the whole of Send; the box is never shorter than one line, and from
 * the first word on it never gets shorter (empty, it is as tall as its hint, which a wider font wraps to
 * two lines: `useFitHeight`). At the end it scrolls inside itself. Where Send need not show, it is reached
 * by scrolling the list. Then the box is emptied and the keyboard goes.
 */
async function typeWithKeyboardUp(page: Page, box: Locator, send: Locator, covered: number, name: string, sendShows: boolean, also?: Locator): Promise<void> {
  await keyboard(page, 0);
  await box.tap();
  await keyboard(page, covered);
  await expect.poll(async () => cut(await measure(box, send), sendShows), { message: `${name}, empty` }).toEqual([]);
  let height = 0;
  for (const word of LONG_TEXT.split(' ')) {
    await page.keyboard.insertText(`${word} `);
    await expect.poll(async () => cut(await measure(box, send), sendShows), { message: `${name}, after "${word}"`, timeout: 2_000 }).toEqual([]);
    const grown = await measure(box, send);
    expect(grown.height, `${name}: the box after "${word}" against one line`).toBeGreaterThanOrEqual(grown.oneLine - 0.5);
    expect(grown.height, `${name}: the box after "${word}" against before it`).toBeGreaterThanOrEqual(height - 0.5);
    height = grown.height;
  }
  expect((await measure(box, send)).scrolls, `${name}: the box scrolls inside itself`).toBe(true);
  // Issue #2439: the one box's other button, Ask its architect, beside Send once there is text to ask. On an
  // empty card it may wrap under the longer label and be a scroll away, where it does nothing but focus the box.
  if (also !== undefined && sendShows) expect(cut(await measure(box, also), true), `${name}: Ask its architect, once typed`).toEqual([]);
  if (!sendShows) {
    // The person scrolls the list that holds Send until it shows.
    await send.evaluate((button) => {
      let list = button.parentElement;
      while (list !== null && !/^(auto|scroll)$/.test(getComputedStyle(list).overflowY)) list = list.parentElement;
      const viewport = window.visualViewport!;
      list!.scrollTop += button.getBoundingClientRect().bottom - Math.min(viewport.offsetTop + viewport.height, list!.getBoundingClientRect().bottom - list!.clientTop);
    });
    // As much of Send shows as the list has room for: all of it, or the whole list where Send is the taller.
    const grown = await measure(box, send);
    const shown = Math.min(grown.send.bottom, grown.seenSend.bottom) - Math.max(grown.send.top, grown.seenSend.top);
    const room = Math.min(grown.send.bottom - grown.send.top, grown.seenSend.bottom - grown.seenSend.top);
    expect(shown, `${name}: Send, reached by scrolling the list: ${JSON.stringify(grown)}`).toBeGreaterThanOrEqual(room - 0.5);
  }
  await shot(page, `${name}-typed`);
  await box.fill('');
  await keyboard(page, 0);
}

type Which = 'request' | 'question' | 'reply';

/**
 * The page, loaded afresh at its Attention tab, and the box of `which` with its Send. Issue #2439: a question on
 * a card that takes a word is typed in its one box, whose Send is the card's send button, with Ask its
 * architect (`also`) beside it.
 */
async function openBox(page: Page, root: string, where: 'dashboard' | 'landing', which: Which): Promise<{ box: Locator; send: Locator; also?: Locator }> {
  if (where === 'dashboard') {
    await page.goto(workspaceUrl(root));
    await page.getByRole('tab', { name: /Attention/ }).click();
    if (which === 'request') {
      const form = page.locator('form.decisions-request');
      return { box: form.getByRole('textbox'), send: form.getByRole('button', { name: 'Send', exact: true }) };
    }
    const card = which === 'question'
      ? page.getByRole('article', { name: QUESTIONS[2], exact: true })
      : page.getByRole('article', { name: REQUEST_TITLE, exact: true });
    if (which === 'question') return oneBox(card);
    return { box: card.getByRole('textbox', { name: /^Ask / }), send: card.getByRole('button', { name: 'Send', exact: true }) };
  }
  await page.goto(`${TOWER_URL}/`);
  await page.getByRole('tab', { name: /^Attention\b/ }).click();
  const panel = page.locator('#machine-tab-panel-decisions');
  if (which === 'request') {
    const form = panel.locator('form.decisions-request');
    return { box: form.getByRole('textbox'), send: form.getByRole('button', { name: 'Send', exact: true }) };
  }
  if (which === 'question') {
    const ref = `${basename(root)} › web-6`;
    const row = panel.locator('li.codev-machine-decision').filter({ has: foldOf(page, ref) });
    await row.getByRole('button', { name: `Show ${ref}` }).click();
    const card = row.getByRole('article', { name: QUESTIONS[2], exact: true });
    return oneBox(card);
  }
  // By its fold control, which names the request open or folded (Issue #2459: an open row says no words).
  const row = panel.locator('li.codev-machine-request').filter({ has: page.getByRole('button', { name: new RegExp(`^(Show|Hide) .*'s request: ${REQUEST_TITLE}$`) }) });
  const chevron = row.locator('.codev-machine-chevron');
  await expect(chevron).toBeVisible({ timeout: 15_000 });
  // A lone request's row may open itself.
  await expect(async () => {
    if ((await chevron.getAttribute('aria-expanded')) !== 'true') await chevron.click();
    await expect(chevron).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  const card = row.getByRole('article', { name: REQUEST_TITLE, exact: true });
  return { box: card.getByRole('textbox', { name: /^Ask / }), send: card.getByRole('button', { name: 'Send', exact: true }) };
}

/** A workspace as {@link startAttentionWorkspace} starts one, with one open request to `main`. */
async function withRequest(request: APIRequestContext, body: (root: string) => Promise<void>): Promise<void> {
  const root = await startAttentionWorkspace(request);
  try {
    const sent = await request.post(`${workspaceUrl(root)}api/decisions/requests`, { data: { text: REQUEST_TITLE, requestId: 'keyboard-e2e-request' } });
    expect(sent.ok(), await sent.text()).toBe(true);
    await body(root);
  } finally {
    await request.post(`${TOWER_URL}/api/stop`, { data: { workspacePath: root } });
  }
}

const BOXES: Which[] = ['request', 'question', 'reply'];

for (const screen of SCREENS) {
  test(`Issue #2365, ${screen.viewport.width}x${screen.viewport.height} less ${screen.covered}: typing with the keyboard up, the line being typed and Send stay in sight`, async ({ page, request }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(screen.viewport);
    await withRequest(request, async (root) => {
      for (const where of ['landing', 'dashboard'] as const) {
        for (const which of BOXES) {
          const { box, send, also } = await openBox(page, root, where, which);
          await expect(box).toBeVisible({ timeout: 15_000 });
          await typeWithKeyboardUp(page, box, send, screen.covered, `${where}-${which}-${screen.name}`, true, also);
        }
      }
    });
  });
}

test(`Issue #2365, ${SMALLEST.viewport.width}x${SMALLEST.viewport.height} less ${SMALLEST.covered}: the workspace page shows both; the Tower page the line, Send a scroll away`, async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(SMALLEST.viewport);
  await withRequest(request, async (root) => {
    for (const where of ['dashboard', 'landing'] as const) {
      for (const which of BOXES) {
        const { box, send, also } = await openBox(page, root, where, which);
        await expect(box).toBeVisible({ timeout: 15_000 });
        await typeWithKeyboardUp(page, box, send, SMALLEST.covered, `${where}-${which}-${SMALLEST.name}`, where === 'dashboard', also);
      }
    }
  });
});
