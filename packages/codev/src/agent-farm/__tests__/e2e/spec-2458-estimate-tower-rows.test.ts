/**
 * Spec 2458 (plan phase 3): the Tower page's builder rows show the builder's own estimate after the
 * phase, in the phase's own unbreakable span: `implement 2 of 3 · 40%`, and nothing when the builder
 * has said none. A screen reader hears "builder's estimate 40%".
 *
 * Mocks the agents and decisions reads (and lays a fixture workspace over `/api/machine`, as Spec
 * 2045's suite does) and asserts, in a real browser against the built Tower page, at a phone's width
 * (390 × 844) first and then a desktop's (1600 × 900):
 *
 *   - each builder row's drawn text after the phase, its words for a screen reader, and nothing when
 *     unset;
 *   - a row with a figure is exactly as tall as the same row served with none, and the figure is on
 *     the phase's line.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100, never
 * reused, its Machine Manager off): every read it asserts is mocked, but the page comes from the
 * Tower.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts spec-2458-estimate-tower-rows
 * (`SPEC_2458_SCREENSHOT_DIR=<dir>` names where the screenshots go.)
 */

import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect, type Locator, type Page } from '@playwright/test';
import type {
  MachineAgentsReport,
  MachineBuilderRow,
  MachineDecisionsReport,
  MachineStatus,
  MachineWorkspace,
  ServedAgentState,
} from '@cluesmith/codev-types';
import { machineTree, openTower, showMachineViewTab } from './machine-manager-page.js';

const MIN = 60_000;
const WORKSPACE = 'estimate-ws';
/** Where the fixture's workspace claims to be: nothing is there, and nothing reads it. */
const WORKSPACE_PATH = `/srv/estimate-fixture/${WORKSPACE}`;
const LONG = 'porch: terminal state (protocol complete / verify gates) systemically never reaches main';

function screenshotPath(name: string): string {
  return join(process.env.SPEC_2458_SCREENSHOT_DIR || tmpdir(), `spec-2458-tower-${name}.png`);
}

function iso(ago: number): string {
  return new Date(Date.now() - ago).toISOString();
}

function working(): ServedAgentState {
  return { state: 'working', since: iso(2 * MIN), source: 'harness', alive: true, activity: 'working', activityAt: iso(2 * MIN), backgroundWork: false };
}

function builder(id: string, estimate: number | null, issueTitle: string): MachineBuilderRow {
  const issueId = /(\d+)$/.exec(id)![1];
  return {
    id,
    tabId: `builder-${id}`,
    issueId,
    issueTitle,
    protocol: 'aspir',
    phase: 'estimate_on_pages',
    protocolPhase: 'implement',
    planPhases: [
      { id: 'estimate_record', title: 'One', status: 'complete' },
      { id: 'estimate_on_pages', title: 'Two', status: 'in_progress' },
      { id: 'estimate_in_header', title: 'Three', status: 'pending' },
    ],
    // The computed figure the rows never show.
    progress: 55,
    estimate,
    blockedGate: null,
    blockedSince: null,
    spawnedByArchitect: 'main',
    worktreePath: `${WORKSPACE_PATH}/.builders/${id}`,
    roleId: `builder-${id}`,
    pr: null,
    agentState: working(),
    lastDataAt: iso(10_000),
  };
}

const IDS = ['aspir-71', 'aspir-72', 'aspir-73'] as const;

/** 71 (a long title) says 40, 72 (a longer one) has said none, 73 says 100. */
function agents(estimates: { 'aspir-71': number | null; 'aspir-73': number | null }): MachineAgentsReport {
  return {
    generatedAt: new Date().toISOString(),
    ide: { available: true, reason: null },
    workspaces: [{
      path: WORKSPACE_PATH,
      name: WORKSPACE,
      running: true,
      lastUsed: iso(60 * MIN),
      error: null,
      architects: [{ name: 'main', tabId: 'architect', agentState: working(), lastDataAt: iso(5_000) }],
      builders: [
        builder('aspir-71', estimates['aspir-71'], LONG),
        builder('aspir-72', null, `${LONG}, and a second clause`),
        builder('aspir-73', estimates['aspir-73'], 'Short'),
      ],
    }],
  };
}

const SAID = { 'aspir-71': 40, 'aspir-73': 100 } as const;
const UNSAID = { 'aspir-71': null, 'aspir-73': null } as const;

function decisions(): MachineDecisionsReport {
  return { generatedAt: new Date().toISOString(), workspaces: [] };
}

/** The fixture workspace as `/api/machine` lists a running one with no Decisions file. */
function machineWorkspace(): MachineWorkspace {
  return {
    path: WORKSPACE_PATH,
    name: WORKSPACE,
    running: true,
    agents: [],
    repository: null,
    repositoryReason: 'not read: a fixture workspace',
    decisionsFile: false,
    openDecisions: null,
    decisionsReason: `there is no Decisions file in ${WORKSPACE}`,
  };
}

async function show(page: Page, report: MachineAgentsReport): Promise<void> {
  // Tower's own `/api/machine` lists Tower's workspaces, not the fixture's: served with the fixture's
  // in their place, as the real route would list it.
  await page.route('**/api/machine', async (route) => {
    const response = await route.fetch();
    const machine = (await response.json()) as MachineStatus;
    await route.fulfill({ response, json: { ...machine, workspaces: [machineWorkspace()] } });
  });
  await page.route('**/api/machine/agents', (route) => route.fulfill({ json: report }));
  await page.route('**/api/machine/decisions', (route) => route.fulfill({ json: decisions() }));
  await openTower(page);
  await showMachineViewTab(page, 'Workspaces');
  for (const id of IDS) await expect(builderRow(page, id)).toBeVisible({ timeout: 15_000 });
}

function builderRow(page: Page, id: string): Locator {
  return machineTree(page).getByRole('row', { name: id, exact: true });
}

/**
 * The phase's own span (the muted, unbreakable one in the row's facts), what it draws (less the words
 * only a screen reader hears), and where the phase's text and the figure's sit.
 */
async function phaseOf(row: Locator) {
  return row.locator('.codev-machine-row__facts > .codev-machine-nowrap').first().evaluate((span) => {
    const hidden = span.querySelector('.codev-machine-visually-hidden');
    const texts = [...span.childNodes].filter((n): n is Text => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
    const top = (node: Text | undefined) => {
      if (!node) return null;
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().top;
    };
    const figure = texts.find((n) => /%$/.test(n.textContent ?? ''));
    const box = hidden?.getBoundingClientRect();
    return {
      text: span.textContent ?? '',
      drawn: (span.textContent ?? '').replace(hidden?.textContent ?? '', ''),
      hiddenBox: box ? { width: box.width, height: box.height } : null,
      phaseTop: top(texts[0]),
      figureTop: top(figure),
      lines: span.getClientRects().length,
    };
  });
}

async function rowHeights(page: Page): Promise<Record<string, number>> {
  const heights: Record<string, number> = {};
  for (const id of IDS) heights[id] = await builderRow(page, id).evaluate((row) => row.getBoundingClientRect().height);
  return heights;
}

test.describe("Spec 2458: the builder's estimate on the Tower page", () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  for (const [size, width, height] of [['phone', 390, 844], ['desktop', 1600, 900]] as const) {
    test(`the figure after the phase, read as the builder's estimate; nothing when unset (${size})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await show(page, agents(SAID));

      const expected: Array<[string, string]> = [['aspir-71', '40%'], ['aspir-72', ''], ['aspir-73', '100%']];
      for (const [id, figure] of expected) {
        const row = builderRow(page, id);
        const phase = await phaseOf(row);
        if (figure === '') {
          expect(phase.text, `${id} reads`).toBe('implement 2 of 3');
          await expect(row.locator('.codev-machine-visually-hidden')).toHaveCount(0);
          continue;
        }
        expect(phase.drawn, `${id} draws`).toBe(`implement 2 of 3 · ${figure}`);
        expect(phase.text, `${id} reads`).toBe(`implement 2 of 3 · builder's estimate ${figure}`);
        expect(phase.hiddenBox!.width, `${id}'s hidden words`).toBeLessThanOrEqual(1);
        expect(phase.hiddenBox!.height, `${id}'s hidden words`).toBeLessThanOrEqual(1);
        await expect(row.getByRole('gridcell')).toHaveAccessibleName(new RegExp(`implement 2 of 3 · builder's estimate ${figure}`));
      }
      // Never the computed figure.
      await expect(machineTree(page)).not.toContainText('55%');

      await page.screenshot({ path: screenshotPath(`${size}-set-unset-100`), fullPage: true });
    });

    test(`a row with a figure is as tall as the same row without one, and the figure is on the phase's line (${size})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await show(page, agents(UNSAID));
      const without = await rowHeights(page);
      await page.screenshot({ path: screenshotPath(`${size}-unset`), fullPage: true });
      await page.unrouteAll({ behavior: 'ignoreErrors' });

      await show(page, agents(SAID));
      const withFigure = await rowHeights(page);
      expect(withFigure).toEqual(without);
      for (const id of ['aspir-71', 'aspir-73']) {
        const phase = await phaseOf(builderRow(page, id));
        expect(phase.figureTop, `${id}'s figure`).not.toBeNull();
        expect(phase.figureTop, `${id}'s figure on the phase's line`).toBe(phase.phaseTop);
        expect(phase.lines, `${id}'s phase and figure`).toBe(1);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: screenshotPath(`${size}-set`), fullPage: true });
    });
  }
});
