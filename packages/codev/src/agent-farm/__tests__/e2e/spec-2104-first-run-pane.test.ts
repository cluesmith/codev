/**
 * Spec 2104 (F1, #2047): the Machine Manager's header on Tower's page names the first-run screen its
 * terminal shows, with the way to answer it (its terminal, in the pane), at 360 px without
 * truncating the instruction.
 *
 * A real Tower, not a mocked status: the Machine Manager suites' second Tower
 * (`machine-manager-off-tower.ts`), whose Machine Manager runs the stub as `claude`, so its screen is
 * read with Claude Code's profile and recognizer. The stub draws Claude Code's folder-trust
 * question (`folder-trust` in `machine-manager-stub-screens.mjs`). Nothing answers it: the test reads
 * the page, then stops the Machine Manager through the route, as `afx manager stop` does.
 *
 * Issue #2252, on the same Tower and in the same header: a Restart whose conversation another process
 * holds fails, and the header says so: the holder (its pid, and its program where the kernel names it), that the conversation
 * was kept, and the way on, `afx manager start --new-conversation`, whose sentence fits two lines at
 * 360 px. Then the way on, taken with the holder still there. The holder is a node process the test
 * starts, whose arguments name the conversation as a harness's would; it is the only process the
 * test ends. Here rather than in a file of its own because it leaves this Tower's Machine Manager
 * stopped, as the test above does, and the suites read this Tower in file order (Spec 2041's test 24
 * expects it still off).
 *
 * Runs only through `playwright.machine-manager.config.ts`, against its throwaway Towers:
 *   TOWER_TEST_PORT=14103 npx playwright test --config playwright.machine-manager.config.ts spec-2104
 */

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { LIVE, openTower, runDirs, screenshot, machineManagerAction } from './machine-manager-page.js';
import { installOffTowerStub, offTower, type OffTower } from './machine-manager-off-tower.js';

test.describe.configure({ mode: 'serial' });

const INSTRUCTION =
  'Not ready (claude): waiting for your answer in its terminal: Claude Code asks whether to trust this folder. ' +
  'Answer it in its terminal, below.';

const paneStatus = (page: Page) => page.locator('.codev-mm-pane__status');
const paneSwitch = (page: Page) => page.getByRole('group', { name: 'Pane shown' });

let OFF: OffTower;

test.beforeAll(() => {
  OFF = offTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
});

test.describe('Spec 2104 F1 — the Machine Manager header names its first-run screen', () => {
  test('360 px: the folder-trust question is named, with the way to answer it, in full', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    installOffTowerStub(OFF, 'folder-trust');
    // The two panes (Issue #2376), behind the phone's switch at this width.
    await openTower(page, `${OFF.url}/?pane=both`);
    // Off by its machine config: started for this session, as a person's Start does.
    expect(await machineManagerAction(page, 'start')).toBe(200);
    try {
      // One pane at a time at this width: the Machine Manager's, by its switch.
      await paneSwitch(page).getByRole('button', { name: 'Machine Manager' }).click();
      await expect(paneStatus(page)).toHaveText(INSTRUCTION, { timeout: 30_000 });
      await expect(page.locator('#machine-manager-column .terminal-container')).toBeVisible();

      // Nothing of the instruction is cut off: no ellipsis or clamp, nothing scrolled out of the
      // element, and the element itself inside its column and the window.
      const fit = await paneStatus(page).evaluate((el) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const column = (el.closest('#machine-manager-column') ?? document.documentElement).getBoundingClientRect();
        return {
          textOverflow: style.textOverflow,
          lineClamp: style.getPropertyValue('-webkit-line-clamp'),
          whiteSpace: style.whiteSpace,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          left: box.left,
          right: box.right,
          bottom: box.bottom,
          columnLeft: column.left,
          columnRight: column.right,
          columnBottom: column.bottom,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(fit.textOverflow).not.toBe('ellipsis');
      expect(['', 'none']).toContain(fit.lineClamp);
      expect(fit.whiteSpace).not.toBe('nowrap');
      expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
      expect(fit.scrollHeight).toBeLessThanOrEqual(fit.clientHeight);
      expect(fit.left).toBeGreaterThanOrEqual(fit.columnLeft);
      expect(fit.right).toBeLessThanOrEqual(Math.min(fit.columnRight, 360));
      expect(fit.bottom).toBeLessThanOrEqual(fit.columnBottom);
      expect(fit.docOverflow).toBeLessThanOrEqual(0);
      await screenshot(page, 'first-run-folder-trust-360');
    } finally {
      expect(await machineManagerAction(page, 'stop')).toBe(200);
    }
  });
});

// --- Issue #2252 ---

const WAY_ON = 'End that process, or run `afx manager start --new-conversation`.';

let holder: ChildProcess | null = null;

/** The conversation the stub Machine Manager was launched with: the newest transcript in its Tower's HOME. */
function launchedConversation(): string {
  const projects = path.join(OFF.dirs.home, '.claude', 'projects');
  const transcripts = fs.readdirSync(projects).flatMap((dir) =>
    fs.readdirSync(path.join(projects, dir))
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => ({ id: name.slice(0, -'.jsonl'.length), mtime: fs.statSync(path.join(projects, dir, name)).mtimeMs })));
  transcripts.sort((a, b) => b.mtime - a.mtime);
  if (transcripts.length === 0) throw new Error(`no transcript under ${projects}`);
  return transcripts[0].id;
}

async function postAction(page: Page, route: string): Promise<number> {
  return page.evaluate(async (route) => {
    const response = await fetch(route, { method: 'POST', headers: { 'codev-tower-key': localStorage.getItem('codev-tower-key') ?? '' } });
    return response.status;
  }, route);
}

/** A picture of `locator`'s top `height` px only: on a desktop the page beside it shows the machine's figures. */
async function shotOf(page: Page, locator: Locator, name: string, height: number): Promise<void> {
  await page.waitForTimeout(500);
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`${name}: nothing to take a picture of`);
  const file = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path: file, clip: { x: box.x, y: box.y, width: box.width, height: Math.min(height, box.height) } });
  await test.info().attach(name, { path: file, contentType: 'image/png' });
}

test.afterAll(async () => {
  if (holder && holder.exitCode === null && holder.signalCode === null) {
    const gone = new Promise((resolve) => holder!.once('exit', resolve));
    holder.kill();
    await gone;
  }
});

test.describe('Issue #2252 — a held conversation: the header names the holder and the way on', () => {
  test('desktop and 360 px: Failed, the holder, kept, and `afx manager start --new-conversation`; then a new conversation', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    installOffTowerStub(OFF, 'ready');
    // The two panes (Issue #2376), so the phone's switch is there at 360 px.
    await openTower(page, `${OFF.url}/?pane=both`);
    expect(await machineManagerAction(page, 'start')).toBe(200);
    try {
      await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
      const conversation = launchedConversation();

      // Another process holds the conversation, and keeps holding it past the start's wait.
      const script = path.join(path.dirname(OFF.dirs.home), 'holder.mjs');
      fs.writeFileSync(script, 'setInterval(() => {}, 1000);\n');
      holder = spawn(process.execPath, [script, '--resume', conversation], { stdio: 'ignore' });

      expect(await machineManagerAction(page, 'restart')).toBe(200);
      // The program's name where the kernel's was read (macOS); elsewhere the pid alone.
      const failed = new RegExp(`^Failed \\(claude\\): its conversation is open in pid ${holder.pid}(?: \\(node\\))?, ` +
        `so it was kept and not started\\.\\s+${WAY_ON.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
      await expect(paneStatus(page)).toHaveText(failed, { timeout: 30_000 });
      await shotOf(page, page.locator('#machine-manager-column'), 'held-conversation-desktop', 240);

      await page.setViewportSize({ width: 360, height: 740 });
      await paneSwitch(page).getByRole('button', { name: 'Machine Manager' }).click();
      await expect(paneStatus(page)).toHaveText(failed);
      // Nothing is cut off, and the sentence that names the way on takes at most two lines.
      const fit = await paneStatus(page).evaluate((el, wayOn) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node: Node | null = walker.nextNode();
        let wayOnLines = -1;
        let wayOnRects: string[] = [];
        while (node) {
          const at = (node.textContent ?? '').indexOf(wayOn);
          if (at !== -1) {
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + wayOn.length);
            wayOnLines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
            wayOnRects = [...range.getClientRects()].map((rect) => `${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
            break;
          }
          node = walker.nextNode();
        }
        const lineHeight = parseFloat(style.lineHeight);
        return {
          textOverflow: style.textOverflow,
          whiteSpace: style.whiteSpace,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          right: box.right,
          lines: Number.isNaN(lineHeight) ? null : Math.round(box.height / lineHeight),
          wayOnLines,
          // For a failure's message: what the browser laid out, and in what.
          wayOnRects,
          width: Math.round(box.width),
          font: `${style.fontSize} ${style.fontFamily}`,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      }, WAY_ON);
      expect(fit.textOverflow).not.toBe('ellipsis');
      expect(fit.whiteSpace).not.toBe('nowrap');
      expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
      expect(fit.scrollHeight).toBeLessThanOrEqual(fit.clientHeight);
      expect(fit.right).toBeLessThanOrEqual(360);
      expect(fit.docOverflow).toBeLessThanOrEqual(0);
      expect(fit.wayOnLines).toBeGreaterThanOrEqual(1);
      expect(fit.wayOnLines, JSON.stringify(fit)).toBeLessThanOrEqual(2);
      test.info().annotations.push({ type: 'lines at 360 px', description: `header ${fit.lines}, the way on ${fit.wayOnLines}` });
      await screenshot(page, 'held-conversation-phone');

      // The way on, with the holder still there.
      expect(await postAction(page, './api/machine-manager/start?conversation=new')).toBe(200);
      await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
      expect(launchedConversation()).not.toBe(conversation);
      expect(holder.exitCode).toBeNull();
    } finally {
      expect(await machineManagerAction(page, 'stop')).toBe(200);
    }
  });
});
