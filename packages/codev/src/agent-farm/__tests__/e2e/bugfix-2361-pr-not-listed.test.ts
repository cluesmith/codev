/**
 * Issue #2361: the Work tab lists a builder at its `pr` gate when the PR list was read but does
 * not hold its PR.
 *
 * A builder at the `pr` gate is shown as its PR's row (#927), and so had no row at all when the
 * list, read without error, lacked that PR (a list cut by pagination, a stale cache, a PR not listed
 * yet). This mocks `/api/state` and `/api/overview` (the PR list read, holding one unrelated PR, and
 * one builder waiting at the `pr` gate on a PR it does not hold) and asserts, in a real browser
 * against the built dashboard bundle, at phone width and then wide:
 *
 *   - the builder is listed once under "Pull requests and builders", as its own `PR review` row;
 *   - the unrelated PR keeps its own row, and no read error is shown.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100,
 * never reused), against a throwaway workspace directory: every route it asserts is mocked, but the
 * page comes from the Tower.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts bugfix-2361
 * Screenshots go to BUGFIX_2361_SCREENSHOTS (a directory), else the system temp directory.
 */

import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT}`;
let workspacePath = '';

test.beforeAll(() => {
  workspacePath = mkdtempSync(join(realpathSync(tmpdir()), 'codev-pr-not-listed-'));
});

test.afterAll(() => {
  if (workspacePath) rmSync(workspacePath, { recursive: true, force: true });
});

function dashUrl(): string {
  return `${TOWER_URL}/workspace/${Buffer.from(workspacePath).toString('base64url')}/`;
}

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
    worktreePath: '/srv/pr-not-listed-fixture/.builders/bugfix-31',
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
    // Its gate's PR, which the list below does not hold.
    prGatePr: 131,
    pr: { number: 131, merged: false, state: 'open' },
  }],
  architects: [],
  pendingPRs: [{
    id: '57',
    title: 'A change by a person',
    url: 'https://example.invalid/pull/57',
    reviewStatus: 'REVIEW_REQUIRED',
    linkedIssue: null,
    createdAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
    reviewRequests: [],
    isDraft: false,
  }],
  backlog: [],
  recentlyClosed: [],
  forgeStatus: 'ok',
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
  workspaceName: 'bugfix-2361',
});

async function installRoutes(page: Page): Promise<void> {
  await page.route('**/api/state', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: STATE_BODY }));
  await page.route('**/api/overview', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: OVERVIEW }));
}

function screenshotPath(name: string): string {
  return join(process.env.BUGFIX_2361_SCREENSHOTS || tmpdir(), `bugfix-2361-${name}.png`);
}

test.describe('Issue #2361: the PR list was read but lacks the PR of a builder at the pr gate', () => {
  for (const [name, viewport] of [
    ['phone-390', { width: 390, height: 844 }],
    ['desktop-1280', { width: 1280, height: 900 }],
  ] as const) {
    test(`the builder is listed once, as its own PR review row (${name})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await installRoutes(page);
      await page.goto(dashUrl());
      const section = page.locator('.work-section', { has: page.getByRole('heading', { name: 'Pull requests and builders' }) });
      await section.waitFor({ state: 'visible', timeout: 15_000 });

      await expect(section.locator('.work-unavailable')).toHaveCount(0);
      const row = (id: string) => section.locator('.attention-row', { has: page.locator('.attention-row-id', { hasText: new RegExp(`^${id}$`) }) });
      await expect(section.locator('.attention-row')).toHaveCount(2);
      await expect(row('#31')).toHaveCount(1);
      await expect(row('#31')).toContainText('Test 31');
      await expect(row('#31').locator('.attention-row-kind')).toHaveText('PR review');
      await expect(row('#57')).toContainText('A change by a person');

      await page.screenshot({ path: screenshotPath(name), fullPage: true });
    });
  }
});
