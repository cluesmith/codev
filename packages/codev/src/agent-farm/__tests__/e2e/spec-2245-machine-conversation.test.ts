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
 * Spec 2289's SC5: a command it ran is explained on its pane, by a stub model, through the root route.
 *
 * SC5 (the Machine Manager on another harness) and SC9 (one started before this version) are shown at unit
 * level: another harness would need its own sign-in check on the scratch Tower, and an older Machine
 * Manager an older Tower.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { STOP_WATCH_MS } from '@cluesmith/codev-types';
import { assistant, toolResult, toolUse, user } from '../../../../../../apps/web/__tests__/conversation/fixtures.js';
import { alsoShowBox } from '../../../../../../apps/web/playwright/conversation/checks.js';
import { answers, startExplainProviderStub } from '../helpers/explain-provider-stub.js';
import { machineManagerHome } from '../../utils/machine-manager-home.js';
import { RecordFile } from './conversation-record.js';
import { peersDirs } from './peers-isolation.js';
import { MACHINE_CONVERSATION_RUN_ROOT } from './machine-conversation-teardown.js';
import { machineConversationTower, machineManagerRecord, recordedPrompts, type MachineConversationTower } from './machine-conversation-tower.js';
import { lineAndKey, siteFor } from './conversation-suite.js';
import { TowerCalls, Workspace, type ConversationSite } from './conversation-tower-driver.js';
import { openTower, screenshot } from './machine-manager-page.js';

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

/** Open the landing page and show the Machine Manager's pane (at phone width, by the pane switch), running. */
async function openPane(page: Page, width: Width): Promise<ReturnType<typeof paneOf>> {
  await openTower(page, '/');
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

    test('Spec 2289: a command it ran is explained on its pane, Tower asking the model named in the owner\'s file', async ({ page }) => {
      const explained = 'It prints how much disk space the logs folder takes. It changes nothing.';
      const model = await startExplainProviderStub();
      model.reply = answers(explained);
      const codev = path.join(TOWER.dirs.home, '.codev');
      mkdirSync(codev, { recursive: true });
      writeFileSync(path.join(codev, 'explain-key'), 'stub-key\n', { mode: 0o600 });
      writeFileSync(path.join(codev, 'config.json'), JSON.stringify({
        tower: { explainCommands: { endpoint: model.endpoint, model: 'stub/small', apiKeyFile: '~/.codev/explain-key' } },
      }));
      const asked: string[] = [];
      page.on('request', request => {
        if (request.url().includes('conversation-view/explain')) asked.push(`${request.method()} ${new URL(request.url()).pathname}`);
      });
      try {
        const parts = await openPane(page, width);
        await showConversation(parts);
        // An exchange first, so its session has a record; then a command in it, as Claude Code records one.
        const word = width.phone ? 'willow' : 'cedar';
        await parts.box.fill(`Reply with only the word ${word}.`);
        await parts.send.click();
        await expect(exactly(parts.view, word)).toBeVisible();
        const [record] = readdirSync(TOWER.recordDir).filter(name => name.endsWith('.jsonl')).sort().slice(-1);
        // A command of this run's own: the widths and a retry share one conversation, so an earlier run's call
        // may be in the list before this one is read, and must not be taken for it.
        const id = `explain-${width.width}-${Date.now()}`;
        const command = `du -sh ./logs # ${id}`;
        new RecordFile(path.join(TOWER.recordDir, record), path.basename(record, '.jsonl'), machineManagerHome(TOWER.dirs.agentFarm)).write([
          { ...assistant(`m-${id}`, [toolUse(id, 'Bash', { command, description: 'Measure the logs' })]), uuid: `call-${id}` },
          { ...user([toolResult(id, '12M ./logs')]), uuid: `result-${id}` },
        ]);

        // Tool calls are behind "steps hidden" lines until asked for. Not by a click on the last such line:
        // the reply's thinking is one too, and it may be the last until the command is read.
        await (await alsoShowBox(page, 'Tool calls')).check();
        const row = parts.view.locator('.cv-list > article', { hasText: command });
        await row.locator('.cv-toggle').click();
        const explain = row.getByRole('button', { name: 'Explain', exact: true });
        await explain.click();
        await expect(row.locator('.cv-explanation')).toHaveText(explained);
        await expect(row.getByRole('button', { name: 'Hide explanation' })).toBeVisible();
        expect(asked).toEqual(['POST /api/conversation-view/explain']);
        expect(model.requests).toHaveLength(1);
        expect(model.requests[0].text).toContain(command);
      } finally {
        rmSync(path.join(codev, 'config.json'), { force: true });
        await model.close();
      }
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
