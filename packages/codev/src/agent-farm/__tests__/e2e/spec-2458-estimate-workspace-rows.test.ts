/**
 * Spec 2458 (plan phase 3): the workspace page's builder rows show the builder's own estimate as plain
 * text in the Estimate column: `40%`, `100%`, and nothing when the builder has said none (never `0%`
 * for "not said"). The bar is gone. A screen reader hears "Builder's estimate 40%".
 *
 * Mocks `/api/state` and `/api/overview` and asserts, in a real browser against the built dashboard
 * bundle, at a phone's width (390 × 844) first and then a desktop's (1600 × 900):
 *
 *   - each row's drawn text, its words for a screen reader, and no bar anywhere;
 *   - a row with a figure is exactly as tall as the same row served with none, and the figure is on
 *     one line.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100, never
 * reused), against a throwaway workspace directory: every route it asserts is mocked, but the page
 * comes from the Tower.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts spec-2458-estimate-workspace-rows
 * (`SPEC_2458_SCREENSHOT_DIR=<dir>` names where the screenshots go.)
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT}`;
let workspacePath = '';

test.beforeAll(() => {
  workspacePath = mkdtempSync(join(realpathSync(tmpdir()), 'codev-estimate-rows-'));
});

test.afterAll(() => {
  if (workspacePath) rmSync(workspacePath, { recursive: true, force: true });
});

function dashUrl(): string {
  return `${TOWER_URL}/workspace/${Buffer.from(workspacePath).toString('base64url')}/`;
}

function screenshotPath(name: string): string {
  return join(process.env.SPEC_2458_SCREENSHOT_DIR || tmpdir(), `spec-2458-workspace-${name}.png`);
}

const LONG = 'porch: terminal state (protocol complete / verify gates) systemically never reaches main';

/** A builder as `/api/overview` serves one; `estimate` undefined is a Tower older than Spec 2458. */
function builder(issueId: string, estimate: number | null | undefined, issueTitle: string) {
  return {
    id: `aspir-${issueId}`,
    issueId,
    issueTitle,
    phase: 'estimate_on_pages',
    protocolPhase: 'implement',
    mode: 'strict' as const,
    gates: {},
    worktreePath: `/workspace/.builders/aspir-${issueId}`,
    roleId: `builder-aspir-${issueId}`,
    protocol: 'aspir',
    planPhases: [
      { id: 'estimate_record', title: 'One', status: 'complete' },
      { id: 'estimate_on_pages', title: 'Two', status: 'in_progress' },
      { id: 'estimate_in_header', title: 'Three', status: 'pending' },
    ],
    // The computed figure the rows no longer show.
    progress: 55,
    ...(estimate === undefined ? {} : { estimate }),
    blocked: null,
    blockedGate: null,
    blockedSince: null,
    startedAt: new Date(Date.now() - 3_600_000).toISOString(),
    idleMs: 0,
    lastDataAt: new Date().toISOString(),
    spawnedByArchitect: 'main',
    prReady: false,
    area: 'Uncategorized',
  };
}

/** 61 says 40, 62 has said none, 63 says 100, 64 is from an older Tower; 61 and 62 have long titles. */
function builders(estimates: { '61': number | null; '63': number | null }) {
  return [
    builder('61', estimates['61'], LONG),
    builder('62', null, `${LONG}, and a second clause`),
    builder('63', estimates['63'], 'Short'),
    builder('64', undefined, 'From an older Tower'),
  ];
}

const SAID = { '61': 40, '63': 100 } as const;
const UNSAID = { '61': null, '63': null } as const;

async function show(page: Page, rows: unknown[]): Promise<void> {
  const main = { name: 'main', port: 0, pid: 0, terminalId: 'term-2458-main', persistent: false };
  const state = JSON.stringify({
    architect: main,
    architects: [main],
    builders: [],
    utils: [],
    annotations: [],
    version: '0.0.0-e2e',
    hostname: 'e2e',
    workspaceName: 'aspir-2458',
  });
  const overview = JSON.stringify({
    builders: rows,
    architects: [main],
    pendingPRs: [],
    backlog: [],
    recentlyClosed: [],
    heldCount: 0,
    mailboxEscalated: false,
    queuedFeedback: {},
    feedbackMode: 'forward',
  });
  await page.route('**/api/state', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: state }));
  await page.route('**/api/overview', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: overview }));
  await page.goto(dashUrl());
  await page.locator('#root').waitFor({ state: 'attached', timeout: 15_000 });
  await expect(page.locator('.builder-row')).toHaveCount(4, { timeout: 15_000 });
}

const rowOf = (page: Page, issue: string): Locator =>
  page.locator('.builder-row', { has: page.locator('.builder-col-id', { hasText: new RegExp(`^#${issue}\\b`) }) });

/** What the cell draws (its text less the words only a screen reader hears), and how those words are drawn. */
async function cellOf(row: Locator) {
  return row.locator('.builder-col-progress').evaluate((cell) => {
    const hidden = cell.querySelector('.builder-visually-hidden');
    const figure = cell.querySelector('.progress-pct');
    const box = hidden?.getBoundingClientRect();
    return {
      text: cell.textContent ?? '',
      drawn: (cell.textContent ?? '').replace(hidden?.textContent ?? '', ''),
      hiddenBox: box ? { width: box.width, height: box.height } : null,
      // An inline span gives one rect per line it is laid on.
      figureLines: figure ? figure.getClientRects().length : 0,
    };
  });
}

async function rowHeights(page: Page): Promise<Record<string, number>> {
  const heights: Record<string, number> = {};
  for (const issue of ['61', '62', '63', '64']) {
    heights[issue] = await rowOf(page, issue).evaluate((tr) => tr.getBoundingClientRect().height);
  }
  return heights;
}

test.describe("Spec 2458: the builder's estimate on the workspace page", () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  for (const [size, width, height] of [['phone', 390, 844], ['desktop', 1600, 900]] as const) {
    test(`the figure as plain text, read as the builder's estimate; nothing when unset; no bar (${size})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await show(page, builders(SAID));

      await expect(page.getByRole('columnheader', { name: 'Estimate' })).toBeAttached();
      const expected: Array<[string, string]> = [['61', '40%'], ['62', ''], ['63', '100%'], ['64', '']];
      for (const [issue, drawn] of expected) {
        const cell = await cellOf(rowOf(page, issue));
        expect(cell.drawn, `#${issue} draws`).toBe(drawn);
        expect(cell.text, `#${issue} reads`).toBe(drawn === '' ? '' : `Builder's estimate ${drawn}`);
        if (drawn !== '') {
          // The words are for a screen reader: they take no room on the page.
          expect(cell.hiddenBox!.width, `#${issue}'s hidden words`).toBeLessThanOrEqual(1);
          expect(cell.hiddenBox!.height, `#${issue}'s hidden words`).toBeLessThanOrEqual(1);
          await expect(rowOf(page, issue).getByRole('cell', { name: `Builder's estimate ${drawn}`, exact: true })).toBeVisible();
          await expect(rowOf(page, issue).locator('.progress-pct')).toBeVisible();
        }
      }
      // Never the computed figure, never a bar.
      await expect(page.locator('.builder-table')).not.toContainText('55%');
      await expect(page.locator('.progress-bar, .progress-fill')).toHaveCount(0);
      expect(await page.locator('.builder-col-progress [style]').count()).toBe(0);

      await page.screenshot({ path: screenshotPath(`${size}-set-unset-100`), fullPage: true });
    });

    test(`a row with a figure is as tall as the same row without one, and the figure is on one line (${size})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await show(page, builders(UNSAID));
      const without = await rowHeights(page);
      await page.screenshot({ path: screenshotPath(`${size}-unset`), fullPage: true });
      await page.unrouteAll({ behavior: 'ignoreErrors' });

      await show(page, builders(SAID));
      const withFigure = await rowHeights(page);
      expect(withFigure).toEqual(without);
      for (const issue of ['61', '63']) {
        expect((await cellOf(rowOf(page, issue))).figureLines, `#${issue}'s figure`).toBe(1);
      }
      // Nothing scrolls sideways.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: screenshotPath(`${size}-set`), fullPage: true });
    });
  }
});
