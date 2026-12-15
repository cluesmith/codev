/**
 * Spec 2093 (plan phase 1): the Tower page says "Workspaces" (R2), and its Overview's blocks are in
 * the owner's order (R0: Machine, Decisions, Harnesses, Workspaces), with the Workspaces block a
 * table whose rows land on their workspace's row of the Workspaces tab (R3). Runs only through
 * `playwright.machine-manager.config.ts`: a fresh Tower on a throwaway port, running the stub Machine
 * Manager and stub architects, with scratch workspaces made here.
 *
 * Plan phase 3 (R7, R8): the Harnesses block, on the config's usage Tower
 * (`machine-manager-usage-tower.ts`), whose fixture home, stub harnesses, stub agy and stub usage
 * endpoint give it made-up quota for Claude, Codex and Gemini.
 *
 * Plan phase 4 (R3, R4): the table's Your time column, on the usage Tower, whose global.db holds
 * made-up input counts from before it started, and to whose scratch workspace the test sends a
 * message as the owner through the VS Code extension's sender.
 *
 * Plan phase 5 (R3, R5): the table's Tokens column, on the usage Tower, whose session-token reader
 * reads the made-up Claude transcripts and Codex rollout in its fixture home; the records name the
 * scratch workspace made before it started, which the test launches. The PR's screenshots, of the
 * whole Overview and of each block, are taken there into the test's output folder, with made-up
 * machine figures in place of the host's.
 *
 * Issue #2113 (R6): with `tower.reportTime` turned on in the usage Tower's machine config, the note
 * under Your time says the time is reported, what is owed, and that this Tower, not connected to
 * Codev Cloud, sends nothing; turned off again, the note no longer says so.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { MachineUsageReport } from '@cluesmith/codev-types';
import { madeUpMachineUsage, madeUpMachine } from './made-up-machine.js';
import {
  keyedJson,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  removeWorkspaces,
  runDirs,
  screenshot,
  showMachineViewTab,
  machineViewTab,
  stopWorkspaces,
  workspaceRow,
  type MachineTabName,
  type Workspaces,
} from './machine-manager-page.js';
import { RETIRED_WORKSPACE, USAGE_TOKENS, usageTower, usageWorkspace } from './machine-manager-usage-tower.js';

test.describe.configure({ mode: 'serial' });

const NAMES = ['spec2093-alpha', 'spec2093-beta'];
let MADE: Workspaces | undefined;

const TABS: MachineTabName[] = ['Overview', 'Attention', 'Workspaces', 'Machine'];

const overview = (page: Page) => page.locator('#machine-tab-panel-overview');
const workspacesBlock = (page: Page) => overview(page).getByRole('region', { name: /^Workspaces\b/ });
const workspaceTable = (page: Page) => workspacesBlock(page).getByRole('table', { name: 'Workspaces' });

test.beforeAll(async ({ browser }) => {
  MADE = makeWorkspaces('spec-2093-overview', NAMES);
  const page = await browser.newPage();
  try {
    await openTower(page);
    await launchWorkspaces(page, MADE.paths);
  } finally {
    await page.close();
  }
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  try {
    await openTower(page);
    if (MADE) await stopWorkspaces(page, MADE.paths);
  } finally {
    await page.close();
    removeWorkspaces(MADE);
  }
});

test('the four tabs are Overview, Attention, Workspaces and Machine, and no tab shows "team"', async ({ page }) => {
  await openTower(page);
  await expect(page.locator('#machine-tabs [role="tab"]')).toHaveText(['Overview', /^Attention\b/, /^Workspaces\b/, 'Machine']);
  for (const tab of TABS) {
    await showMachineViewTab(page, tab);
    // The Attention tab keeps its old id (Spec 2209).
    const panel = page.locator(`#machine-tab-panel-${tab === 'Attention' ? 'decisions' : tab.toLowerCase()}`);
    await expect(panel).toBeVisible();
    // Wait for the tab's own content before reading what it shows.
    if (tab === 'Workspaces') await expect(workspaceRow(page, NAMES[0])).toBeVisible({ timeout: 15_000 });
    if (tab === 'Overview') await expect(workspaceTable(page)).toBeVisible({ timeout: 15_000 });
    // innerText is what a person sees: hidden panels and markup are left out.
    const shown = await page.locator('#tabs-column').innerText();
    expect(shown, `the ${tab} tab`).not.toMatch(/\bteams?\b/i);
  }
});

test("the Overview's blocks are Machine, Attention, Harnesses, Workspaces, and the Workspaces heading counts only those running", async ({ page }) => {
  await openTower(page);
  await expect(machineViewTab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');
  const regions = overview(page).getByRole('region');
  await expect(regions).toHaveText([/^Machine/, /^Attention/, /^Harnesses/, /^Workspaces · \d+ running/], { timeout: 15_000 });
  await expect(workspacesBlock(page).getByRole('heading')).not.toContainText(/stopped/i);
  await expect(workspaceTable(page).getByRole('columnheader')).toHaveText(['Workspace', 'Agents', 'Tokens · 24 h', 'Your time']);
});

test("each table row's link lands on its workspace's row of the Workspaces tab", async ({ page }) => {
  await openTower(page);
  for (const name of NAMES) {
    await showMachineViewTab(page, 'Overview');
    const row = workspaceTable(page).getByRole('row').filter({ has: page.getByRole('link', { name: new RegExp(`^${name}$`) }) });
    // Each scratch workspace runs one stub architect.
    await expect(row).toHaveText(new RegExp(`^${name}\\s*1 architect`), { timeout: 15_000 });
    await row.getByRole('link').click();
    await expect(machineViewTab(page, 'Workspaces')).toHaveAttribute('aria-selected', 'true');
    await expect(workspaceRow(page, name)).toBeFocused();
    await expect(workspaceRow(page, name)).toBeInViewport();
  }
});

test('the Harnesses block shows each harness\'s sign-in, plan, account and quota windows (usage Tower)', async ({ page }) => {
  const usage = usageTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
  // The first usage read starts the readers, so its quota rows say "reading…" (Issue #2098). The
  // page reads again within seconds while one does, so the rows fill in on their own: no reload,
  // well inside the minute the page used to wait.
  const quotaStates: string[][] = [];
  page.on('response', async (response) => {
    if (!new URL(response.url()).pathname.endsWith('/api/machine/usage') || !response.ok()) return;
    const json = await response.json().catch(() => null) as MachineUsageReport | null;
    quotaStates.push((json?.usage?.quota ?? []).map((q) => q.state));
  });
  await openTower(page, usage.url);

  const block = overview(page).getByRole('region', { name: 'Harnesses' });
  const rows = block.getByRole('list', { name: 'Harnesses' }).locator(':scope > li');
  await expect(rows).toHaveCount(3, { timeout: 15_000 });
  expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-harness')))).toEqual(['claude', 'codex', 'gemini']);

  const windows = (name: string) => block.getByRole('list', { name }).locator('.codev-machine-quota__used');
  // Past Tower's 20 s bound on a reader's first attempt, and well inside the minute the page
  // waited before #2098.
  // #2364, #2374: no harness's 5-hour window is shown (Claude's 31% at the stub); the weekly ones are.
  await expect(windows('Claude quota')).toHaveText(['58%', '17%'], { timeout: 25_000 });
  // The usage Tower is shared by the suite: on a retry its readers are already warm, and the
  // first read finds nothing reading. Said in the report, not failed on (CMAP review).
  if (!quotaStates[0]?.includes('reading')) {
    test.info().annotations.push({ type: 'note', description: 'the quota readers were already warm: this run did not exercise the 5 s re-read (#2098)' });
  }
  const claude = rows.nth(0);
  await expect(claude.locator('.codev-machine-harness__head')).toContainText('signed in');
  // #2270: an Ultra login (planTier max_20x) is named Ultra, not max.
  await expect(claude.locator('.codev-machine-harness__head')).toContainText('Ultra');
  await expect(claude.locator('.codev-machine-harness__head')).toContainText('owner@example.com');
  await expect(windows('Claude quota')).toHaveText(['58%', '17%']);

  await expect(rows.nth(1).locator('.codev-machine-harness__head')).toContainText('Pro');
  // #2374: Codex's 5-hour 42% and Gemini's 5-hour 10% and 0% are not shown.
  await expect(windows('Codex quota')).toHaveText(['12%']);

  await expect(windows('Gemini quota: Gemini Models')).toHaveText(['35%']);
  await expect(windows('Gemini quota: Claude and GPT models')).toHaveText(['12%']);
  await expect(block.locator('.codev-machine-quota__label', { hasText: '5-hour' })).toHaveCount(0);
  // R8: signed in by the `agy usage` that just read those windows. The harness check, taken at
  // Tower's start before that run, still holds the consult lane's cached verdict; the row does not
  // show it beside a newer reading.
  const gemini = rows.nth(2).locator('.codev-machine-harness__head');
  await expect(gemini).toContainText('signed in');
  await expect(gemini).not.toContainText('consult lane');

  await expect(block).toContainText('Claude and Gemini quota come from endpoints their makers do not document.');
  // Every bar is drawn, filled to its share.
  await expect(block.locator('.codev-machine-quota__fill')).toHaveCount(5);
});

/** A screenshot of one element, into the test's output folder, attached to its report. */
async function elementShot(target: Locator, name: string): Promise<void> {
  const file = test.info().outputPath(`${name}.png`);
  await target.screenshot({ path: file });
  await test.info().attach(name, { path: file, contentType: 'image/png' });
}

test("the table's Tokens and Your time columns: each workspace's figures, one no longer known, \"Not in a workspace\", \"All\" and the note; the PR's screenshots (usage Tower)", async ({ page }) => {
  const usage = usageTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
  const made = usageWorkspace(usage);
  if (made === null) throw new Error("The usage Tower's scratch workspace was not made: the config makes it before the Tower starts");
  const [workspacePath] = made.paths;
  const workspaceName = workspacePath.split('/').pop();
  await openTower(page, usage.url);
  try {
    await launchWorkspaces(page, made.paths);
    // The reader read the records at Tower's start; the workspace, now known, has their tokens.
    await expect.poll(async () => {
      const { json } = await keyedJson<MachineUsageReport>(page, `${usage.url}/api/machine/usage`);
      return [json.usage?.tokens.state, json.usage?.rows.find((row) => row.path === workspacePath)?.tokens.map((t) => t.harness)];
    }, { timeout: 15_000 }).toEqual(['read', ['claude', 'codex']]);
    // The owner's message through a UI counts once, when Tower persists it, in its workspace.
    const sent = await keyedJson<{ ok?: boolean }>(page, './api/send', {
      to: 'architect', message: 'a made-up note from the owner', from: 'vscode-user', workspace: workspacePath,
    });
    expect(sent.status, JSON.stringify(sent.json)).toBe(200);
    await expect.poll(async () => {
      const { json } = await keyedJson<MachineUsageReport>(page, `${usage.url}/api/machine/usage`);
      return json.usage?.rows.find((row) => row.path === workspacePath)?.minutes ?? 0;
    }, { timeout: 15_000 }).toBe(6);
    // The screenshots show made-up machine figures, never the host's.
    await page.route('**/api/machine/usage', madeUpMachineUsage);
    await page.route('**/api/machine', madeUpMachine);
    await page.setViewportSize({ width: 1280, height: 1400 });
    await openTower(page, usage.url);

    const table = workspaceTable(page);
    await expect(table.getByRole('columnheader')).toHaveText(['Workspace', 'Agents', 'Tokens · 24 h', 'Your time']);
    const rows = table.getByRole('row');
    const cells = async () => rows.evaluateAll((trs) => trs.slice(1).map((tr) => [...tr.querySelectorAll('th, td')].map((c) => c.textContent ?? '')));
    // The name, tokens and time of each row; the running one's agents may say it is working on the message.
    await expect.poll(async () => (await cells()).map(([name, , tokens, time]) => [name, tokens, time]), { timeout: 15_000 }).toEqual([
      [workspaceName, USAGE_TOKENS.workspace, '6 min'],
      // Tokens go to a workspace Tower knows; the retired one's are not told apart from any other directory's.
      [RETIRED_WORKSPACE.split('/').pop(), '0', '24 min'],
      ['Not in a workspace', USAGE_TOKENS.elsewhere, '6 min'],
      ['All', USAGE_TOKENS.all, '36 min'],
    ]);
    expect((await cells()).map(([, agents]) => agents)).toEqual([expect.stringMatching(/^1 architect/), 'stopped', '', '']);
    // A token figure's tooltip splits it by harness and kind.
    await expect(rows.nth(1).locator('td').nth(1)).toHaveAttribute(
      'title',
      'Claude: 2.4M input · 15M cached input · 1M output\nCodex: 600K input · 900K cached input · 200K output',
    );
    // Only a workspace on the Workspaces tab is a link.
    await expect(table.getByRole('link')).toHaveText([workspaceName!]);
    await expect(workspacesBlock(page).locator('.codev-machine-overview__table-note')).toHaveText(
      /^Tokens from Claude and Codex session records, as of .+\. Gemini keeps no session records Codev can read\. Your time is an estimate, in 6-minute blocks, .* scattered touches lean high\. Recorded since .+\.$/,
    );

    // The PR's screenshots: the whole Overview, then each block, once every block has drawn.
    await expect(overview(page).getByRole('region', { name: 'Machine', exact: true }).getByRole('figure')).toHaveCount(2, { timeout: 15_000 });
    await expect(overview(page).getByRole('region', { name: 'Harnesses' }).locator('.codev-machine-quota__fill')).toHaveCount(5, { timeout: 15_000 });
    await screenshot(page, 'spec-2093-overview');
    const blocks: Array<[string, Locator]> = [
      ['machine', overview(page).getByRole('region', { name: 'Machine', exact: true })],
      ['decisions', overview(page).getByRole('region', { name: /^Attention\b/ })],
      ['harnesses', overview(page).getByRole('region', { name: 'Harnesses' })],
      ['workspaces', workspacesBlock(page)],
    ];
    for (const [name, block] of blocks) await elementShot(block, `spec-2093-overview-${name}`);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await stopWorkspaces(page, made.paths);
  }
});

test("while reporting is on, the note under Your time says so, with what is owed and why nothing is sent (usage Tower)", async ({ page }) => {
  const usage = usageTower(runDirs(), Number(process.env.TOWER_TEST_PORT));
  const config = path.join(usage.dirs.home, '.codev', 'config.json');
  if (fs.existsSync(config)) throw new Error("The usage Tower's machine config exists already; this test writes and removes it");
  const note = workspacesBlock(page).locator('.codev-machine-overview__table-note');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ tower: { reportTime: true } }));
  try {
    // The setting is read on each usage read, without a restart. The made-up counts from before the
    // Tower started are owed; it has no Codev Cloud registration, so nothing is sent. The page shows
    // made-up machine figures, never the host's, and the screenshot is of the Workspaces block only.
    await page.route('**/api/machine/usage', madeUpMachineUsage);
    await page.route('**/api/machine', madeUpMachine);
    await openTower(page, usage.url);
    await expect(note).toHaveText(
      /Your time is reported to Codev Cloud: nothing sent yet, [1-9]\d* blocks? still owed\. This Tower is not connected to Codev Cloud\.$/,
      { timeout: 15_000 },
    );
    await elementShot(workspacesBlock(page), 'issue-2113-overview-reporting');
  } finally {
    fs.rmSync(config, { force: true });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
  await openTower(page, usage.url);
  await expect(note).toHaveText(/scattered touches lean high\./, { timeout: 15_000 });
  await expect(note).not.toContainText('Codev Cloud');
});
