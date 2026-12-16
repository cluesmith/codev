/**
 * Spec 2245, plan phase 4: the Machine Manager's conversation view end to end, on a real scratch Tower
 * whose Machine Manager is Claude Code's scripted stand-in (`machine-conversation-tower.ts`). Run only by
 * `playwright.machine-conversation.config.ts`.
 *
 * What a person does on the landing page, at desktop and phone widths: flip the Machine Manager's pane to
 * its conversation and back (SC1), type a line in the view's box (SC2), stop a long reply (SC3), and with
 * the setting off, turn the view on from the pane (SC4). With the page open, a setting change from a
 * workspace page shows no toast or notification, and the pane follows it (SC11). Isolation both ways,
 * through the real Tower's routes and sockets of the test's own (SC6). Screenshots of the pane at both
 * widths, terminal and conversation (SC13), attached to the results, and written to
 * `MACHINE_CONVERSATION_EVIDENCE=<dir>` when it is set. Last, with a machine shell open (Spec 2225): the
 * strip names both, the Machine Manager's tab keeps its control and conversation, and the shell's has
 * none; screenshotted at both widths too.
 *
 * SC5 (the Machine Manager on another harness) and SC9 (one started before this version) are shown at unit
 * level: another harness would need its own sign-in check on the scratch Tower, and an older Machine
 * Manager an older Tower.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { STOP_WATCH_MS } from '@cluesmith/codev-types';
import { peersDirs } from './peers-isolation.js';
import { MACHINE_CONVERSATION_RUN_ROOT } from './machine-conversation-teardown.js';
import { machineConversationTower, machineManagerRecord, recordedPrompts, type MachineConversationTower } from './machine-conversation-tower.js';
import { lineAndKey, siteFor } from './conversation-suite.js';
import { TowerCalls, Workspace, type ConversationSite } from './conversation-tower-driver.js';
import { openTower, recordSockets, screenshot } from './machine-manager-page.js';
import { startPrefixStandIn } from './prefix-stand-in.js';
import { chooseFiles, pasteFiles } from '../../../../../../apps/web/playwright/conversation/device.js';
import type { InputFile } from '../../../../../../apps/web/playwright/conversation/driver.js';
import { CIRCLE, SQUARE, STRIPES, TRIANGLE } from '../../../../../../apps/web/playwright/conversation/imageFiles.js';

interface Width {
  name: string;
  width: number;
  height: number;
  phone: boolean;
}

const DESKTOP: Width = { name: 'desktop 1440×900', width: 1440, height: 900, phone: false };
const PHONE: Width = { name: 'phone 390×844', width: 390, height: 844, phone: true };

/** A cold start of the stand-in (tsx compiling it) and Tower's first reading of its ready prompt. */
const START_MS = 60_000;

let TOWER: MachineConversationTower;
let SITE: ConversationSite;
let CALLS: TowerCalls;
let MACHINE_MANAGER: string;

test.beforeAll(async () => {
  const { dirs } = peersDirs(process.env, MACHINE_CONVERSATION_RUN_ROOT);
  TOWER = machineConversationTower(dirs, Number(process.env.TOWER_TEST_PORT));
  // The site the conversation suites' calls and workspaces run on. Its prefix stand-in is not used: the
  // landing page is opened at Tower's own root.
  SITE = await siteFor(TOWER);
  CALLS = new TowerCalls(SITE);
  let status = '';
  await expect.poll(async () => {
    const state = await CALLS.json<{ state: string; terminalId: string | null }>('GET', '/api/machine-manager');
    status = JSON.stringify(state);
    return state.state === 'running' && state.terminalId !== null;
  }, { timeout: START_MS, message: `the Machine Manager never ran: ${status}` }).toBe(true);
  MACHINE_MANAGER = (await CALLS.json<{ terminalId: string }>('GET', '/api/machine-manager')).terminalId;
});

test.afterAll(async () => {
  await SITE?.standIn.close();
});

test.beforeEach(async () => {
  // The setting is Tower-wide, and some scenarios turn it off.
  await CALLS.setSetting('on');
});

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus || TOWER === undefined) return;
  const log = testInfo.outputPath('tower.log');
  writeFileSync(log, readFileSync(TOWER.logFile, 'utf-8').split('\n').slice(-300).join('\n'));
  await testInfo.attach('tower log', { path: log, contentType: 'text/plain' });
  if (existsSync(TOWER.standInLog)) await testInfo.attach('stand-in log', { path: TOWER.standInLog, contentType: 'text/plain' });
});

/** A control frame (`0x00` and JSON) the page sent or received on its terminal sockets. */
interface ControlFrame {
  type: string;
  payload: { id?: number; text?: string; key?: string; status?: string };
}

/** Every control frame on the page's terminal sockets from now on, both ways. */
function recordControlFrames(page: Page): { sent: ControlFrame[]; received: ControlFrame[] } {
  const frames = { sent: [] as ControlFrame[], received: [] as ControlFrame[] };
  page.on('websocket', socket => {
    const into = (list: ControlFrame[]) => ({ payload }: { payload: string | Buffer }) => {
      if (typeof payload === 'string' || payload[0] !== 0) return;
      try {
        list.push(JSON.parse(payload.subarray(1).toString('utf8')) as ControlFrame);
      } catch {
        // Not JSON: not a frame the test reads.
      }
    };
    socket.on('framesent', into(frames.sent));
    socket.on('framereceived', into(frames.received));
  });
  return frames;
}

/** What Tower answered the page's line `text`, or its key `key`: undefined while none was sent or answered. */
function answerTo(frames: ReturnType<typeof recordControlFrames>, kind: 'line' | 'key', match: (frame: ControlFrame) => boolean): string | undefined {
  const sent = frames.sent.filter(frame => frame.type === kind && match(frame)).at(-1);
  if (sent === undefined) return undefined;
  return frames.received.find(frame => frame.type === `${kind}-result` && frame.payload.id === sent.payload.id)?.payload.status;
}

/** The Machine Manager's pane, and its parts a person uses. */
function paneOf(page: Page) {
  const pane = page.locator('.codev-mm-pane');
  const view = pane.locator('.cv-view');
  return {
    pane,
    status: pane.locator('.codev-mm-pane__status'),
    agentPane: pane.locator('.agent-pane'),
    control: pane.getByRole('button', { name: 'Conversation view', exact: true }),
    view,
    box: view.getByRole('textbox', { name: 'Type to the agent' }),
    send: view.getByRole('button', { name: 'Send', exact: true }),
    stop: view.getByRole('button', { name: /^Stop/ }),
    stateLine: view.locator('.cv-state-line'),
  };
}

/**
 * Open the landing page in two panes (`?pane=both`, Issue #2376) and show the Machine Manager's pane (at phone
 * width, by the pane switch), running. `base` is where Tower's page is: its root, or a prefix (Issue #2395).
 */
async function openPane(page: Page, width: Width, base = '/'): Promise<ReturnType<typeof paneOf>> {
  await openTower(page, `${base}?pane=both`);
  if (width.phone) await page.getByRole('group', { name: 'Pane shown' }).getByRole('button', { name: 'Machine Manager' }).click();
  const parts = paneOf(page);
  await expect(parts.status).toHaveText(/^Running/, { timeout: START_MS });
  await expect(parts.control).toBeVisible();
  return parts;
}

/** Show the conversation by the control, once its box takes lines. */
async function showConversation(parts: ReturnType<typeof paneOf>): Promise<void> {
  await parts.control.click();
  await expect(parts.agentPane).toHaveAttribute('data-mode', 'conversation');
  await expect(parts.pane.locator('.cv-view[data-lines="ready"]')).toBeVisible();
}

/** The last element whose whole text is `text`, in `within`. */
function exactly(within: Locator, text: string): Locator {
  return within.getByText(text, { exact: true }).last();
}

test('the Machine Manager is the stand-in, launched with its reporter and named the Machine Manager', () => {
  const start = readFileSync(TOWER.standInLog, 'utf-8').split('\n').find(line => / start: hooks for /.test(line));
  expect(start, 'the stand-in\'s start line').toBeDefined();
  // The reporter's hooks came from the `--settings` Tower gave the launch.
  expect(start).toMatch(/hooks for [^;]*UserPromptSubmit/);
  expect(start).toContain('CODEV_MACHINE_MANAGER=set');
  expect(start).toContain('CODEV_ARCHITECT_WORKSPACE=unset');
  expect(start).toContain('CODEV_ARCHITECT_NAME=unset');
});

for (const width of [DESKTOP, PHONE]) {
  test.describe(width.name, () => {
    test.use({ viewport: { width: width.width, height: width.height }, hasTouch: width.phone, isMobile: width.phone });

    test('SC1: the control on the terminal shows the conversation from the record, and a second click the terminal', async ({ page }) => {
      const parts = await openPane(page, width);
      await expect(parts.agentPane).toHaveAttribute('data-mode', 'terminal');
      // At the terminal's top right.
      const paneBox = (await parts.agentPane.boundingBox())!;
      const controlBox = (await parts.control.boundingBox())!;
      expect(controlBox.x + controlBox.width).toBeGreaterThan(paneBox.x + paneBox.width * 0.8);
      expect(controlBox.y).toBeLessThan(paneBox.y + paneBox.height * 0.2);

      // A prompt typed at its terminal, as a person types in the pane: key by key at a desk; on a phone,
      // the soft keyboard's committed text (its IME path), as a phone sends it. (Key presses on an emulated
      // touch device send a capital and each space twice, in the terminal's own touch input: reported, and
      // outside this work.)
      const word = width.phone ? 'bravo' : 'alpha';
      const prompt = `Reply with only the word ${word}.`;
      await parts.pane.locator('.xterm-helper-textarea').focus();
      if (width.phone) await page.keyboard.insertText(prompt);
      else await page.keyboard.type(prompt);
      await page.keyboard.press('Enter');
      await expect.poll(() => recordedPrompts(TOWER)).toContain(prompt);

      await parts.control.click();
      await expect(parts.agentPane).toHaveAttribute('data-mode', 'conversation');
      await expect(parts.control).toHaveAttribute('aria-pressed', 'true');
      await expect(exactly(parts.view, prompt)).toBeVisible();
      await expect(exactly(parts.view, word)).toBeVisible();

      await parts.control.click();
      await expect(parts.agentPane).toHaveAttribute('data-mode', 'terminal');
      await expect(parts.control).toHaveAttribute('aria-pressed', 'false');
      await expect(parts.pane.locator('.terminal-container')).toBeVisible();
    });

    test('SC2: a line typed in the box reaches the Machine Manager, written, and its reply shows', async ({ page }) => {
      const frames = recordControlFrames(page);
      const parts = await openPane(page, width);
      await showConversation(parts);
      const word = width.phone ? 'steady' : 'ready';
      const prompt = `Reply with only the word ${word}.`;
      await parts.box.fill(prompt);
      await parts.send.click();
      await expect.poll(() => answerTo(frames, 'line', frame => frame.payload.text === prompt)).toBe('written');
      await expect.poll(() => recordedPrompts(TOWER)).toContain(prompt);
      await expect(exactly(parts.view, word)).toBeVisible();
    });

    test('SC3: while it works, Stop is enabled; pressing it stops the reply and the state leaves working', async ({ page }) => {
      const frames = recordControlFrames(page);
      const parts = await openPane(page, width);
      await showConversation(parts);
      // A topic of this width's own, so nothing an earlier run left in the view or the record is read as this reply.
      const topic = width.phone ? 'glaciers' : 'lighthouses';
      const opening = `To understand ${topic}`;
      const interruptsBefore = machineManagerRecord(TOWER).filter(entry => entry.text === '[Request interrupted by user]').length;
      await parts.box.fill(`Write about 400 words about ${topic}.`);
      await parts.send.click();
      // Working from the Machine Manager's own reporter (`turn-started` in the machine-scope store).
      await expect(parts.stateLine).toHaveAttribute('data-state', 'working', { timeout: 15_000 });
      await expect(parts.stop).toBeEnabled();
      // Mid-reply: its first words are on the screen, read into the view.
      await expect(parts.view.getByText(opening).first()).toBeVisible({ timeout: 15_000 });
      await parts.stop.click();
      await expect.poll(() => answerTo(frames, 'key', frame => frame.payload.key === 'escape')).toBe('written');
      await expect.poll(() => machineManagerRecord(TOWER).filter(entry => entry.text === '[Request interrupted by user]').length).toBe(interruptsBefore + 1);
      // The reply recorded is what was written before the Stop, not the whole of it.
      const replies = machineManagerRecord(TOWER).filter(entry => entry.type === 'assistant' && entry.text.startsWith(opening));
      expect(replies).toHaveLength(1);
      expect(replies[0].text.split(/\s+/).length).toBeLessThan(300);
      await expect(parts.stateLine).not.toHaveAttribute('data-state', 'working', { timeout: STOP_WATCH_MS + 2_000 });
      // Stopped mid-reply, after Claude Code took the line: nothing is handed back to the box.
      await expect(parts.box).toHaveValue('');
    });

    test('SC4: with the setting off the pane shows its terminal and keeps the control; a click turns it on', async ({ page }) => {
      const parts = await openPane(page, width);
      await showConversation(parts);
      await CALLS.setSetting('off');
      await expect(parts.agentPane).toHaveAttribute('data-mode', 'terminal');
      await expect(parts.control).toBeVisible();
      await parts.control.click();
      await expect.poll(async () => (await CALLS.json<{ conversationView: string }>('GET', '/api/conversation-view/setting')).conversationView).toBe('on');
      await expect(parts.agentPane).toHaveAttribute('data-mode', 'conversation');
      await expect(parts.pane.locator('.cv-view[data-lines="ready"]')).toBeVisible();
    });
  });
}

test.describe('isolation (SC6)', () => {
  let workspace: Workspace;
  let architect: string;

  test.beforeAll(async () => {
    workspace = await Workspace.make(CALLS, 'isolation');
    architect = await workspace.architectTerminal('main');
  });

  test.afterAll(async () => {
    await workspace?.deactivate();
  });

  /** The status of a GET, its body left unread (a stream answered 200 would never end). */
  async function statusOf(route: string): Promise<number> {
    const res = await CALLS.fetch('GET', route);
    await res.body?.cancel();
    return res.status;
  }

  test('a workspace\'s routes never reach the Machine Manager\'s conversation, nor the root routes a workspace agent\'s', async () => {
    const id = encodeURIComponent;
    const ws = `/workspace/${workspace.enc}`;
    expect(await statusOf(`${ws}/api/conversation/${id(MACHINE_MANAGER)}/stream`)).toBe(404);
    expect(await statusOf(`${ws}/api/conversation/${id(MACHINE_MANAGER)}/entries?before=x`)).toBe(404);
    expect(await statusOf(`/api/conversation/${id(architect)}/stream`)).toBe(404);
    expect(await statusOf(`/api/conversation/${id(architect)}/entries?before=x`)).toBe(404);
    // Each by its own scope's route is found, and refused only for the made-up cursor: scope is the reason.
    expect(await statusOf(`/api/conversation/${id(MACHINE_MANAGER)}/entries?before=x`)).toBe(400);
    expect(await statusOf(`${ws}/api/conversation/${id(architect)}/entries?before=x`)).toBe(400);
  });

  test('the line channel refuses a line or key across scopes, and nothing reaches the Machine Manager', async () => {
    const promptsBefore = recordedPrompts(TOWER);
    const line = 'Reply with only the word isolated.';
    expect(await lineAndKey(SITE, MACHINE_MANAGER, line, true, workspace.enc)).toEqual({ line: 'rejected', key: 'rejected' });
    expect(await lineAndKey(SITE, architect, line, true, null)).toEqual({ line: 'rejected', key: 'rejected' });
    // The same line to the architect by its workspace's route is not refused for its scope.
    const own = await lineAndKey(SITE, architect, line, false, workspace.enc);
    expect(own.line).not.toBe('rejected');
    expect(own.line).not.toBe('unanswered');
    // The Machine Manager took nothing.
    await new Promise(resolve => setTimeout(resolve, 1_000));
    expect(recordedPrompts(TOWER)).toEqual(promptsBefore);
  });

  test('SC11: a setting change from a workspace page shows no toast or notification here, and the pane follows it', async ({ page }) => {
    await page.setViewportSize({ width: DESKTOP.width, height: DESKTOP.height });
    // Notifications allowed, so one raised would be counted; every toast added is counted, however brief.
    await page.addInitScript(() => {
      const seen = { notifications: 0, toasts: 0 };
      (window as unknown as { __seen: typeof seen }).__seen = seen;
      class CountedNotification {
        static permission = 'granted';
        static requestPermission() { return Promise.resolve('granted'); }
        constructor() { seen.notifications += 1; }
        close() {}
      }
      (window as unknown as { Notification: unknown }).Notification = CountedNotification;
      new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) if (node instanceof HTMLElement && node.classList.contains('toast')) seen.toasts += 1;
        }
      }).observe(document, { childList: true, subtree: true });
    });
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET' && request.url().includes('conversation-view/setting')) writes.push(`${request.method()} ${request.url()}`);
    });
    const parts = await openPane(page, DESKTOP);
    await showConversation(parts);
    const fromWorkspace = (value: 'on' | 'off') => CALLS.json('PUT', `/workspace/${workspace.enc}/api/conversation-view/setting`, { conversationView: value });

    await fromWorkspace('off');
    await expect(parts.agentPane).toHaveAttribute('data-mode', 'terminal');
    await expect(parts.control).toBeVisible();
    // The control's panel says what a click does with the setting off.
    await parts.control.focus();
    await page.keyboard.press('Shift+F10');
    const panel = parts.pane.getByRole('group', { name: 'Conversation view' });
    await expect(panel.getByRole('button', { name: 'Show the conversation' })).toBeVisible();

    await fromWorkspace('on');
    // Without a reload, the open panel offers to turn the view off: the pane has the setting on.
    await expect(panel.getByRole('button', { name: /^Turn off the conversation view/ })).toBeVisible();
    // A click on the control closes the panel and shows the conversation.
    await parts.control.click();
    await expect(parts.agentPane).toHaveAttribute('data-mode', 'conversation');
    // It knew the setting was on: the click wrote nothing.
    expect(writes).toEqual([]);

    const seen = await page.evaluate(() => (window as unknown as { __seen: { notifications: number; toasts: number } }).__seen);
    expect(seen).toEqual({ notifications: 0, toasts: 0 });
    await expect(page.locator('#toast-container .toast')).toHaveCount(0);
    await screenshot(page, 'sc11-after-setting-changes');
    keepEvidence('sc11-after-setting-changes');
  });
});

/** Copy a screenshot `screenshot()` kept with the test's results into the evidence directory, when one is named. */
function keepEvidence(name: string): void {
  const dir = process.env.MACHINE_CONVERSATION_EVIDENCE;
  if (dir === undefined || dir === '') return;
  mkdirSync(dir, { recursive: true });
  copyFileSync(test.info().outputPath(`${name}.png`), path.join(dir, `${name}.png`));
}

// Issue #2395: images on Tower's own page. Its upload is page-relative, so it goes to Tower's root route,
// which did not exist (every attach answered 404); and a box taller than its view, with failed images in
// its strip, lost its typed line below the view's foot.

/** Every answer to an image upload the page makes from now on, as `<status> <path>`. */
function recordUploads(page: Page): string[] {
  const seen: string[] = [];
  page.on('response', response => {
    const { pathname } = new URL(response.url());
    if (pathname.endsWith('/api/paste-image')) seen.push(`${response.status()} ${pathname}`);
  });
  return seen;
}

/** The text of every data frame the page sends on its terminal sockets from now on: what it types or pastes. */
function recordTerminalInput(page: Page): string[] {
  const sent: string[] = [];
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' && payload[0] === 0x01) sent.push(payload.subarray(1).toString('utf8'));
    });
  });
  return sent;
}

/** The images in the box, above its text. */
function attachedImages(parts: ReturnType<typeof paneOf>): Locator {
  return parts.view.getByRole('list', { name: 'Attached images' }).getByRole('listitem');
}

/** Attach `files` by the box's button, as a person does: on a phone, a tap. */
async function attachByButton(page: Page, parts: ReturnType<typeof paneOf>, files: readonly InputFile[], touch: boolean): Promise<void> {
  await chooseFiles(page, parts.view.getByRole('button', { name: 'Attach an image' }), files, touch);
}

/** Where Tower keeps the images it takes: its own state folder's `paste-images`. */
function keptImages(): string {
  return path.join(TOWER.dirs.agentFarm, 'paste-images');
}

/** The stand-in's reply to a prompt that carried these images: their sizes, read from the files Tower kept. */
function sizesReply(files: readonly InputFile[]): string {
  return `Images with this prompt, by size: ${files.map(file => `${file.buffer.length} bytes`).join(', ')}.`;
}

/** How many prompts in the Machine Manager's record carried `file`, as a file in Tower's own folder. */
function recordedCopies(file: InputFile): number {
  return recordedPrompts(TOWER)
    .flatMap(text => [...text.matchAll(/\[Image: source: ([^\]]+)\]/g)].map(match => match[1]))
    .filter(kept => path.dirname(kept) === keptImages() && existsSync(kept) && readFileSync(kept).equals(file.buffer))
    .length;
}

/** Wait until a terminal has drawn nothing new for a while: its screen, replayed on connect, is in. */
async function terminalQuiet(frames: readonly string[], quietMs = 750): Promise<void> {
  let last = -1;
  await expect.poll(() => {
    const quiet = frames.length === last;
    last = frames.length;
    return quiet;
  }, { intervals: [quietMs], timeout: 15_000 }).toBe(true);
}

/**
 * The box, Send and Stop are inside the view, clamped to a viewport `height` tall; its text, the placeholder or
 * what is typed, all shows.
 */
async function expectBoxWhole(parts: ReturnType<typeof paneOf>, height: number, state: string): Promise<void> {
  const view = (await parts.view.boundingBox())!;
  const top = Math.max(view.y, 0);
  const bottom = Math.min(view.y + view.height, height);
  for (const [name, part] of [['the box', parts.box], ['Send', parts.send], ['Stop', parts.stop]] as const) {
    const box = (await part.boundingBox())!;
    expect(box.y, `${state}: ${name}'s top`).toBeGreaterThanOrEqual(top - 0.5);
    expect(box.y + box.height, `${state}: ${name}'s foot`).toBeLessThanOrEqual(bottom + 0.5);
  }
  const text = await parts.box.evaluate((element: HTMLTextAreaElement) => {
    const style = getComputedStyle(element);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return {
      room: element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      placeholder: context.measureText(element.placeholder).width,
      typed: element.value,
      scrolled: element.scrollHeight - element.clientHeight,
    };
  });
  if (text.typed === '') expect(text.placeholder, `${state}: the placeholder's width, whole`).toBeLessThanOrEqual(text.room);
  expect(text.scrolled, `${state}: every row of the box's text shows`).toBeLessThanOrEqual(1);
}

/** How many of the Machine Manager's replies in its record are `text`. */
function recordedReplies(text: string): number {
  return machineManagerRecord(TOWER).filter(entry => entry.type === 'assistant' && entry.text === text).length;
}

for (const width of [PHONE, DESKTOP]) {
  test.describe(`Issue #2395: images in the Machine Manager's pane, ${width.name}`, () => {
    test.use({ viewport: { width: width.width, height: width.height }, hasTouch: width.phone, isMobile: width.phone });

    test('an image attached in the box is uploaded to Tower\'s root route, sent, and reaches the Machine Manager', async ({ page }) => {
      const uploads = recordUploads(page);
      const frames = recordControlFrames(page);
      const parts = await openPane(page, width);
      await showConversation(parts);
      // A picture of each width's own, so its size tells this run's reply from another's.
      const file = width.phone ? CIRCLE : SQUARE;
      const copies = recordedCopies(file);
      const replies = recordedReplies(sizesReply([file]));
      await attachByButton(page, parts, [file], width.phone);
      await expect(attachedImages(parts)).toHaveCount(1);
      await expect(attachedImages(parts).first()).toHaveAttribute('data-state', 'ready');
      expect(uploads).toEqual(['200 /api/paste-image']);

      const prompt = 'What came with this prompt?';
      await parts.box.fill(prompt);
      await parts.send.click();
      await expect.poll(() => answerTo(frames, 'line', frame => frame.payload.text === prompt)).toBe('written');
      // Its record names the file, in Tower's own folder, with the picture's bytes; and the Machine Manager
      // read it: its reply names that picture's size, and shows in the view.
      await expect.poll(() => recordedCopies(file), 'the picture sent, as Tower kept it').toBe(copies + 1);
      await expect.poll(() => recordedReplies(sizesReply([file]))).toBe(replies + 1);
      await expect(exactly(parts.view, sizesReply([file]))).toBeVisible();
      await expect(attachedImages(parts)).toHaveCount(0);
      await screenshot(page, `image-sent-${width.phone ? 'phone' : 'desktop'}`);
      keepEvidence(`image-sent-${width.phone ? 'phone' : 'desktop'}`);
    });

    test('an image pasted in the Machine Manager\'s terminal is uploaded to the root route and reaches it', async ({ page }) => {
      const uploads = recordUploads(page);
      const sockets = recordSockets(page);
      const parts = await openPane(page, width);
      await expect(parts.agentPane).toHaveAttribute('data-mode', 'terminal');
      const file = width.phone ? STRIPES : TRIANGLE;
      const copies = recordedCopies(file);
      const replies = recordedReplies(sizesReply([file]));
      // What the terminal draws once its screen, replayed on connect, is in: that may show earlier images.
      await terminalQuiet(sockets.frames);
      const from = sockets.frames.length;
      await pasteFiles(parts.pane.locator('.xterm-helper-textarea'), [file]);
      await expect.poll(() => uploads).toEqual(['200 /api/paste-image']);
      // The terminal pasted the kept file's path, and Claude Code (the stand-in) attached it: its
      // placeholder, numbered for the session, took the path's place.
      await expect.poll(() => sockets.frames.slice(from).join('')).toMatch(/\[Image #\d+\]/);
      const prompt = 'What came with this terminal prompt?';
      if (width.phone) await page.keyboard.insertText(prompt);
      else await page.keyboard.type(prompt);
      await page.keyboard.press('Enter');
      await expect.poll(() => recordedCopies(file), 'the picture pasted, as Tower kept it').toBe(copies + 1);
      await expect.poll(() => recordedReplies(sizesReply([file]))).toBe(replies + 1);
    });
  });
}

test.describe('Issue #2395: the root route from Tower\'s page in its other forms, phone 390×844', () => {
  test.use({ viewport: { width: PHONE.width, height: PHONE.height }, hasTouch: true, isMobile: true });

  test('?pane=manager, a phone\'s way to the Machine Manager (Issue #2376), uploads to the root route; with a failed image too the box stays whole', async ({ page }) => {
    const uploads = recordUploads(page);
    await page.goto('/?pane=manager');
    const parts = paneOf(page);
    await expect(parts.status).toHaveText(/^Running/, { timeout: START_MS });
    await showConversation(parts);
    await attachByButton(page, parts, [TRIANGLE], true);
    const images = attachedImages(parts);
    await expect(images.first()).toHaveAttribute('data-state', 'ready');
    expect(uploads).toEqual(['200 /api/paste-image']);

    // A second image refused, as the missing route refused every one: the test's own answer.
    await page.route('**/api/paste-image', route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' }));
    await attachByButton(page, parts, [SQUARE], true);
    await expect(images.nth(1)).toHaveAttribute('data-state', 'failed');
    await expect(images.nth(1).getByRole('button', { name: /^Try again/ })).toBeVisible();
    for (const [name, height] of [['keyboard-down', PHONE.height], ['keyboard-up', 364]] as const) {
      await page.setViewportSize({ width: PHONE.width, height });
      await screenshot(page, `after-390-pane-manager-${name}-one-failed`);
      keepEvidence(`after-390-pane-manager-${name}-one-failed`);
      await expectBoxWhole(parts, height, `?pane=manager, ${name}, one uploaded and one failed`);
    }
  });

  test('through Codev Cloud\'s prefix, marked as the tunnel marks what it carries, the upload is taken', async ({ page }) => {
    const standIn = await startPrefixStandIn({ towerPort: TOWER.port, tower: 'cloud', tunnelMarker: true });
    try {
      const uploads = recordUploads(page);
      const parts = await openPane(page, PHONE, standIn.base);
      await showConversation(parts);
      await attachByButton(page, parts, [SQUARE], true);
      await expect(attachedImages(parts).first()).toHaveAttribute('data-state', 'ready');
      expect(uploads).toEqual(['200 /t/cloud/api/paste-image']);
      expect(standIn.requests.filter(request => request.path.endsWith('/api/paste-image'))).toEqual([
        { method: 'POST', path: '/t/cloud/api/paste-image', status: 200 },
      ]);
    } finally {
      await standIn.close();
    }
  });

  test('a machine shell\'s terminal uploads a pasted image to the root route and pastes the kept file\'s path', async ({ page }) => {
    const uploads = recordUploads(page);
    const typed = recordTerminalInput(page);
    const parts = await openPane(page, PHONE);
    const strip = parts.pane.getByRole('tablist', { name: 'Terminals' });
    try {
      await parts.pane.getByRole('button', { name: '+ Shell', exact: true }).click();
      await expect(strip.getByRole('tab', { name: 'Shell 1', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(parts.pane.locator('.xterm-screen')).toBeVisible();
      await pasteFiles(parts.pane.locator('.xterm-helper-textarea'), [CIRCLE]);
      await expect.poll(() => uploads).toEqual(['200 /api/paste-image']);
      await expect.poll(() => typed.join('')).toContain(`${keptImages()}${path.sep}paste-`);
    } finally {
      const { shells } = await CALLS.json<{ shells: Array<{ id: string }> }>('GET', '/api/machine-shells');
      for (const shell of shells) await CALLS.json('DELETE', `/api/machine-shells/${encodeURIComponent(shell.id)}`);
    }
    await expect(strip).toHaveCount(0);
  });
});

/**
 * Issue #2395: at phone width the box keeps its typed line and Send whole, inside the view, whatever its
 * images are doing, with the keyboard down and up (a page shown in a third of the phone's height, as
 * with Chrome's bars and the keyboard); and the placeholder, whole, fits its width. Too little height
 * for the strip too: the strip scrolls, and each image's Try again can be scrolled to and pressed.
 */
const BOX_PHONES: Width[] = [
  { name: 'phone 390×844, keyboard down', width: 390, height: 844, phone: true },
  { name: 'phone 390×364, keyboard up', width: 390, height: 364, phone: true },
  { name: 'phone 360×800, keyboard down', width: 360, height: 800, phone: true },
  { name: 'phone 360×340, keyboard up', width: 360, height: 340, phone: true },
];

for (const width of BOX_PHONES) {
  test.describe(`Issue #2395: the box with images, ${width.name}`, () => {
    test.use({ viewport: { width: width.width, height: width.height }, hasTouch: true, isMobile: true });

    test('uploading, uploaded and failed, one image and four: the typed line and Send stay whole in the view', async ({ page }) => {
      const label = `${width.width}-${width.height < 500 ? 'keyboard-up' : 'keyboard-down'}`;
      // Uploads held while `held` is pending; once `failing`, answered as the missing route was.
      let release = (): void => {};
      let held = new Promise<void>(go => { release = go; });
      let failing = false;
      let attempts = 0;
      await page.route('**/api/paste-image', async route => {
        attempts += 1;
        if (failing) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' });
        await held;
        return route.continue();
      });
      const parts = await openPane(page, width);
      await showConversation(parts);
      const images = attachedImages(parts);

      const expectWhole = (state: string): Promise<void> => expectBoxWhole(parts, width.height, state);
      const shot = async (name: string): Promise<void> => {
        await screenshot(page, `after-${label}-${name}`);
        keepEvidence(`after-${label}-${name}`);
      };

      // Failed first: these answers are the test's own, as the missing route's were, whatever this Tower has.
      failing = true;
      await attachByButton(page, parts, [SQUARE], true);
      await expect(images.first()).toHaveAttribute('data-state', 'failed');
      await expect(images.first()).toContainText('Not uploaded: Tower answered 404');
      await shot('one-failed');
      await expectWhole('one failed');
      await attachByButton(page, parts, [TRIANGLE, CIRCLE, STRIPES], true);
      for (let i = 0; i < 4; i++) await expect(images.nth(i)).toHaveAttribute('data-state', 'failed');
      await shot('four-failed');
      await expectWhole('four failed');
      // A line of one row at 360 px in any font: a longer one grows the box, which in a short view is held to
      // a third of it and scrolls (Issue #2253).
      await parts.box.fill('Is it red?');
      await shot('four-failed-typed');
      await expectWhole('four failed, a line typed');

      // Every image's Try again can be scrolled to in the strip, and pressed.
      const strip = parts.view.getByRole('list', { name: 'Attached images' });
      for (let i = 0; i < 4; i++) {
        const tryAgain = parts.view.getByRole('button', { name: `Try again: image ${i + 1} of 4`, exact: true });
        await tryAgain.scrollIntoViewIfNeeded();
        const button = (await tryAgain.boundingBox())!;
        const within = (await strip.boundingBox())!;
        expect(button.y, `Try again ${i + 1}: inside the strip`).toBeGreaterThanOrEqual(within.y - 0.5);
        expect(button.y + button.height, `Try again ${i + 1}: inside the strip`).toBeLessThanOrEqual(within.y + within.height + 0.5);
        const before = attempts;
        await tryAgain.tap();
        await expect.poll(() => attempts, `Try again ${i + 1} uploads again`).toBe(before + 1);
        await expect(images.nth(i)).toHaveAttribute('data-state', 'failed');
      }
      await expectWhole('four failed, after Try again');

      // Then uploading and uploaded, through to Tower's root route.
      for (let count = 4; count > 0; count--) await parts.view.getByRole('button', { name: `Remove image ${count} of ${count}`, exact: true }).tap();
      await expect(images).toHaveCount(0);
      await parts.box.fill('');
      failing = false;
      await attachByButton(page, parts, [SQUARE], true);
      await expect(images.first()).toHaveAttribute('data-state', 'uploading');
      await expectWhole('one uploading');
      release();
      await expect(images.first()).toHaveAttribute('data-state', 'ready');
      await expectWhole('one uploaded');

      held = new Promise<void>(go => { release = go; });
      await attachByButton(page, parts, [TRIANGLE, CIRCLE, STRIPES], true);
      await expect(images).toHaveCount(4);
      await expect(images.nth(3)).toHaveAttribute('data-state', 'uploading');
      await shot('four-uploading');
      await expectWhole('four, three uploading');
      release();
      for (let i = 0; i < 4; i++) await expect(images.nth(i)).toHaveAttribute('data-state', 'ready');
      await shot('four-uploaded');
      await expectWhole('four uploaded');
    });
  });
}

for (const width of [DESKTOP, PHONE]) {
  test.describe(`screenshots (SC13), ${width.name}`, () => {
    test.use({ viewport: { width: width.width, height: width.height }, hasTouch: width.phone, isMobile: width.phone });

    test('the pane, terminal and conversation', async ({ page }) => {
      const parts = await openPane(page, width);
      const label = width.phone ? 'phone' : 'desktop';
      await expect(parts.agentPane).toHaveAttribute('data-mode', 'terminal');
      await screenshot(page, `machine-manager-${label}-terminal`);
      keepEvidence(`machine-manager-${label}-terminal`);
      await showConversation(parts);
      // An exchange of its own, so the conversation shot never depends on an earlier test's line.
      const word = width.phone ? 'lantern' : 'harbour';
      const prompt = `Reply with only the word ${word}.`;
      await parts.box.fill(prompt);
      await parts.send.click();
      await expect(exactly(parts.view, word)).toBeVisible();
      await screenshot(page, `machine-manager-${label}-conversation`);
      keepEvidence(`machine-manager-${label}-conversation`);
    });
  });
}

// Spec 2225's machine shells beside the Machine Manager's conversation. Last in the file: the shell it
// opens is closed again, and while it is open the strip and the phone's switch name it.
for (const width of [DESKTOP, PHONE]) {
  test.describe(`with a machine shell (Spec 2225), ${width.name}`, () => {
    test.use({ viewport: { width: width.width, height: width.height }, hasTouch: width.phone, isMobile: width.phone });

    test('the strip names the Machine Manager, the shell and + Shell; the Machine Manager keeps its control and conversation, the shell\'s tab has none', async ({ page }) => {
      const parts = await openPane(page, width);
      const label = width.phone ? 'phone' : 'desktop';
      const strip = parts.pane.getByRole('tablist', { name: 'Terminals' });
      const managerTab = strip.getByRole('tab', { name: /^Machine Manager/ });
      const shellTab = strip.getByRole('tab', { name: 'Shell 1', exact: true });
      try {
        await parts.pane.getByRole('button', { name: '+ Shell', exact: true }).click();

        // The shell, chosen as it opens: its terminal alone, with no Conversation control.
        await expect(strip.getByRole('tab')).toHaveText([/^Machine Manager/, 'Shell 1']);
        await expect(shellTab).toHaveAttribute('aria-selected', 'true');
        await expect(parts.pane.getByRole('button', { name: '+ Shell', exact: true })).toBeVisible();
        if (width.phone) await expect(page.getByRole('group', { name: 'Pane shown' }).getByRole('button', { name: 'Manager and shells' })).toBeVisible();
        await expect(parts.pane.locator('.xterm-screen')).toBeVisible();
        await expect(parts.control).toHaveCount(0);
        await expect(parts.agentPane).toHaveCount(0);
        await screenshot(page, `with-shell-${label}-shell`);
        keepEvidence(`with-shell-${label}-shell`);

        // The Machine Manager's tab: its terminal with the control, then its conversation.
        await managerTab.click();
        await expect(managerTab).toHaveAttribute('aria-selected', 'true');
        await expect(parts.agentPane).toHaveAttribute('data-mode', 'terminal');
        await expect(parts.control).toBeVisible();
        await screenshot(page, `with-shell-${label}-machine-manager-terminal`);
        keepEvidence(`with-shell-${label}-machine-manager-terminal`);
        await showConversation(parts);
        const word = width.phone ? 'meadow' : 'compass';
        await parts.box.fill(`Reply with only the word ${word}.`);
        await parts.send.click();
        await expect(exactly(parts.view, word)).toBeVisible();
        await screenshot(page, `with-shell-${label}-machine-manager-conversation`);
        keepEvidence(`with-shell-${label}-machine-manager-conversation`);

        // Back to the shell and back again: the shell's tab still has no control, and the Machine
        // Manager's comes back on its conversation, as this device left it.
        await shellTab.click();
        await expect(parts.control).toHaveCount(0);
        await expect(parts.view).toHaveCount(0);
        await managerTab.click();
        await expect(parts.agentPane).toHaveAttribute('data-mode', 'conversation');
        await expect(exactly(parts.view, word)).toBeVisible();
      } finally {
        // Close every machine shell, so nothing after this test sees one.
        const { shells } = await CALLS.json<{ shells: Array<{ id: string }> }>('GET', '/api/machine-shells');
        for (const shell of shells) await CALLS.json('DELETE', `/api/machine-shells/${encodeURIComponent(shell.id)}`);
      }
      await expect(strip).toHaveCount(0);
    });
  });
}
