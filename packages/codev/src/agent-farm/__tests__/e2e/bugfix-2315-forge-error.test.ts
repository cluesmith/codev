/**
 * Issue #2315: the Work tab lists the builders waiting on a person while the PR list cannot be read.
 *
 * With `errors.prs` set, the "Pull requests and builders" section used to show the error in place of
 * its whole list, so a builder waiting at a gate vanished with the forge. This mocks `/api/state` and
 * `/api/overview` (a PR-read error and one builder waiting at the `pr` gate) and asserts, in a real
 * browser against the built dashboard bundle, at phone width and then wide:
 *
 *   - the error is one line in the section, above the list, not in its place;
 *   - the builder is listed under it as its own `PR review` row, since its PR row cannot be built.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100,
 * never reused), against a throwaway workspace directory: every route it asserts is mocked, but the
 * page comes from the Tower.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts bugfix-2315
 * Screenshots go to BUGFIX_2315_SCREENSHOTS (a directory), else the system temp directory.
 */

import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT}`;
let workspacePath = '';

test.beforeAll(() => {
  workspacePath = mkdtempSync(join(realpathSync(tmpdir()), 'codev-forge-error-'));
});

test.afterAll(() => {
  if (workspacePath) rmSync(workspacePath, { recursive: true, force: true });
});

function dashUrl(): string {
  return `${TOWER_URL}/workspace/${Buffer.from(workspacePath).toString('base64url')}/`;
}

const FORGE_ERROR = 'gh CLI unavailable — could not fetch PRs';
const SINCE = new Date(Date.now() - 20 * 60_000).toISOString();
const FRESH = new Date().toISOString();

const OVERVIEW = JSON.stringify({
  builders: [{
    id: 'bugfix-31',
    issueId: '31',
    issueTitle: 'Test 31',
    phase: 'pr',
    protocolPhase: 'pr',
    mode: 'strict',
    gates: { pr: 'pending' },
    worktreePath: '/srv/forge-error-fixture/.builders/bugfix-31',
    roleId: 'builder-bugfix-31',
    protocol: 'bugfix',
    planPhases: [],
    progress: 90,
    blocked: 'PR review',
    blockedGate: 'pr',
    blockedSince: SINCE,
    startedAt: '2026-12-09T12:00:00Z',
    idleMs: 0,
    lastDataAt: FRESH,
    spawnedByArchitect: null,
    prReady: true,
  }],
  architects: [],
  pendingPRs: [],
  backlog: [],
  recentlyClosed: [],
  // A forge outage fails the issue read too, as Tower then reports it.
  errors: { prs: FORGE_ERROR, issues: 'gh CLI unavailable — could not fetch issues' },
  forgeStatus: 'unavailable',
  heldCount: 0,
  mailboxEscalated: false,
  queuedFeedback: {},
  feedbackMode: 'forward',
});

const STATE_BODY = JSON.stringify({
  architect: null,
  architects: [],
  builders: [],
  utils: [],
  annotations: [],
  version: '0.0.0-e2e',
  hostname: 'e2e',
  workspaceName: 'bugfix-2315',
});

async function installRoutes(page: Page): Promise<void> {
  await page.route('**/api/state', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: STATE_BODY }));
  await page.route('**/api/overview', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: OVERVIEW }));
}

function screenshotPath(name: string): string {
  return join(process.env.BUGFIX_2315_SCREENSHOTS || tmpdir(), `bugfix-2315-${name}.png`);
}

test.describe('Issue #2315: a forge error and one builder waiting at the pr gate', () => {
  for (const [name, viewport] of [
    ['phone-390', { width: 390, height: 844 }],
    ['desktop-1280', { width: 1280, height: 900 }],
  ] as const) {
    test(`the error is a line above the list, and the builder is listed under it (${name})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await installRoutes(page);
      await page.goto(dashUrl());
      const section = page.locator('.work-section', { has: page.getByRole('heading', { name: 'Pull requests and builders' }) });
      await section.waitFor({ state: 'visible', timeout: 15_000 });

      const error = section.locator('.work-unavailable');
      await expect(error).toHaveText(FORGE_ERROR);
      const row = section.locator('.attention-row');
      await expect(row).toHaveCount(1);
      await expect(row).toContainText('#31');
      await expect(row).toContainText('Test 31');
      await expect(row.locator('.attention-row-kind')).toHaveText('PR review');
      const [errorBox, rowBox] = [await error.boundingBox(), await row.boundingBox()];
      expect(errorBox!.y + errorBox!.height).toBeLessThanOrEqual(rowBox!.y);

      await page.screenshot({ path: screenshotPath(name), fullPage: true });
    });
  }
});
