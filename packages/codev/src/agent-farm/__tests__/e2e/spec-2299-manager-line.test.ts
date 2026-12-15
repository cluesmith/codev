/**
 * Spec 2299: the line to the Machine Manager about a request the owner tracks, end to end. The press is
 * made on the Tower page while the Machine Manager is stopped, and its line is held. The Machine Manager
 * is then started and given it, at its empty prompt, and the command the line ends with is run in its
 * terminal, whose folder is in no workspace, as an agent would run it.
 *
 * It uses the Machine Manager suites' second Tower (`machine-manager-off-tower.ts`), whose Machine Manager
 * is the stub named `claude`, so its prompt is read with Claude Code's profile; no real harness runs. It
 * finds that Machine Manager stopped, as the suites before it in file order leave it, and stops it after.
 * The workspace's `main` is a stub that answers nothing: the test answers for it, through the answer route.
 *
 * Run:
 *   TOWER_TEST_PORT=14103 npx playwright test --config playwright.machine-manager.config.ts spec-2299
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { DecisionRequests, HeldMessage, MachineManagerState } from '@cluesmith/codev-types';
import { installOffTowerStub, offTower, type OffTower } from './machine-manager-off-tower.js';
import {
  keyedJson,
  launchWorkspaces,
  machineManagerAction,
  makeWorkspaces,
  openTower,
  removeWorkspaces,
  runDirs,
  showMachineViewTab,
  stopWorkspaces,
  type Workspaces,
} from './machine-manager-page.js';

test.describe.configure({ mode: 'serial' });

const TITLE = 'Find out why the nightly build is slow';

let OFF: OffTower;
let MADE: Workspaces | undefined;

test.beforeAll(async ({ browser }) => {
  OFF = offTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
  MADE = makeWorkspaces('spec-2299-manager-line', ['nightly-build']);
  const page = await browser.newPage();
  await openTower(page, OFF.url);
  await launchWorkspaces(page, MADE.paths);
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  try {
    await openTower(page, OFF.url);
    await machineManagerAction(page, 'stop');
    await stopWorkspaces(page, MADE?.paths ?? []);
  } finally {
    await page.close();
    removeWorkspaces(MADE);
  }
});

const managerState = async (page: Page) => (await keyedJson<MachineManagerState>(page, './api/machine-manager')).json.state;

/** One command for the running stub (`helpers/machine-manager-stub.mjs`), once it has taken the last. */
async function tellStub(command: string): Promise<void> {
  const file = path.join(OFF.machineManagerHome, 'stub-command');
  await expect.poll(() => fs.existsSync(file)).toBe(false);
  fs.writeFileSync(file, command);
}

test('a press while it is stopped is held, reaches it once it runs, and its command prints the thread', async ({ page }) => {
  test.setTimeout(120_000);
  await openTower(page, OFF.url);
  expect(['off', 'stopped', 'failed']).toContain(await managerState(page));
  const [workspace] = MADE!.paths;
  const api = `./workspace/${Buffer.from(workspace).toString('base64url')}/api/decisions`;
  const sent = await keyedJson<{ id: string; requests: DecisionRequests }>(page, `${api}/requests`, { text: TITLE, requestId: crypto.randomUUID() });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  const { id } = sent.json;
  const answered = await keyedJson(page, `${api}/answer`, { id, number: 1, answer: 'The cache is cold each night.', from: 'main' });
  expect(answered.status, JSON.stringify(answered.json)).toBe(200);

  // The owner's press, on the page.
  await showMachineViewTab(page, 'Attention');
  const panel = page.locator('#machine-tab-panel-decisions');
  const card = panel.getByRole('article', { name: TITLE, exact: true });
  await expect(async () => {
    if (!await card.isVisible()) await panel.getByRole('button', { name: `Show nightly-build's request: ${TITLE}`, exact: true }).click({ timeout: 1_000 });
    await expect(card).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await card.getByRole('button', { name: 'Track', exact: true }).click();
  await expect(panel.locator('.codev-machine-decisions__tracking summary')).toHaveText(/^Tracking\s*1$/, { timeout: 15_000 });

  // Nothing runs to take the line: it is held for the Machine Manager, and says why.
  const held = (await keyedJson<HeldMessage[]>(page, './api/inbox?scope=machine')).json;
  expect(held).toHaveLength(1);
  expect(held[0]).toMatchObject({ toAgent: 'manager', workspacePath: null, reason: 'no-live-pty' });
  const message = async () => (await keyedJson<{ status: string; body: string }>(page, `./api/inbox/${held[0].id}`)).json;
  const { body, status } = await message();
  expect(status).toBe('held');
  expect(body).toContain(`TRACK ${id}`);

  // Started, at its empty prompt: it is given the line.
  installOffTowerStub(OFF, 'ready');
  expect(await machineManagerAction(page, 'start')).toBe(200);
  await expect.poll(() => managerState(page), { timeout: 30_000 }).toBe('running');
  await expect.poll(async () => (await message()).status, { message: 'the line is delivered', timeout: 60_000 }).toBe('delivered');
  expect((await keyedJson<HeldMessage[]>(page, './api/inbox?scope=machine')).json).toEqual([]);

  // Its command, exactly as printed, in the Machine Manager's terminal.
  const command = /: afx (attention show \S+ --workspace \S+)$/.exec(body);
  expect(command, body).not.toBeNull();
  const answer = path.join(OFF.machineManagerHome, 'stub-afx.json');
  fs.rmSync(answer, { force: true });
  await tellStub(`afx:${JSON.stringify(command![1].split(' '))}`);
  await expect.poll(() => fs.existsSync(answer), { message: 'the command ends', timeout: 60_000 }).toBe(true);
  const run = JSON.parse(fs.readFileSync(answer, 'utf8')) as { status: number; stdout: string; stderr: string; ports: string[] };
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  expect(run.stdout).toContain(TITLE);
  expect(run.stdout).toContain('The cache is cold each night.');
  // It asked this Tower, and no other.
  expect([...new Set(run.ports)].map(Number)).toEqual([OFF.port]);
});
