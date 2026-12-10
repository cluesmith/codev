/**
 * Spec 1229 plan phase 5: the Work view says `PR #N merged` where it said **Blocked**, and a
 * follow-on PR is listed as its own row.
 *
 * Mocks `/api/overview` with the rows Tower serves once it judges gates by their PR (phase 4) and
 * asserts, in a real browser against the built dashboard bundle:
 *
 *   - S1 display: a builder whose gate its PR's merge ended (overlay cleared, `gatePrNote:
 *     'PR #1601 merged'`, its agent idle at the old gate) shows `PR #1601 merged` on its card, not
 *     Blocked and not Idle;
 *   - S2: a builder whose gate still waits because its PR could not be read shows both parts,
 *     `Blocked: PR review — PR state not checked: <reason>`;
 *   - S20: the follow-on PR (#1602, open, review outstanding, linked to the first builder's issue)
 *     is a PR row aged from its own `createdAt`, and no row carries #1601 or the cleared gate;
 *   - no regression: the waiting builder's own PR keeps its gate-aged PR row, and a PR still in
 *     review (its builder's gate not yet asked) has none.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100,
 * never reused), against a throwaway workspace directory: every route it asserts is mocked, but the
 * page comes from the Tower.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts spec-1229-merged-gate
 * (`SPEC_1229_SCREENSHOT=<path>` names where the screenshot of the Work view goes.)
 */

import { test, expect } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT}`;
let workspacePath = '';

test.beforeAll(() => {
  workspacePath = mkdtempSync(join(realpathSync(tmpdir()), 'codev-merged-gate-'));
});

test.afterAll(() => {
  if (workspacePath) rmSync(workspacePath, { recursive: true, force: true });
});

function dashUrl(): string {
  return `${TOWER_URL}/workspace/${Buffer.from(workspacePath).toString('base64url')}/`;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A static, minimal DashboardState so the desktop layout mounts with the Work tab active. */
const STATE_BODY = JSON.stringify({
  architect: null,
  architects: [],
  builders: [],
  utils: [],
  annotations: [],
  version: '0.0.0-e2e',
  hostname: 'e2e',
  workspaceName: 'spir-1229',
});

function servedIdle() {
  const since = ago(2 * HOUR);
  return { state: 'idle', since, source: 'harness', alive: true, activity: null, activityAt: since, backgroundWork: false };
}

function makeBuilder(issueId: string, overrides: Record<string, unknown>) {
  return {
    id: `spir-${issueId}`,
    issueId,
    issueTitle: `Test ${issueId}`,
    phase: 'review',
    protocolPhase: 'review',
    mode: 'strict' as const,
    gates: {},
    worktreePath: `/workspace/.builders/spir-${issueId}`,
    roleId: `builder-spir-${issueId}`,
    protocol: 'spir',
    planPhases: [],
    progress: 90,
    blocked: null,
    blockedGate: null,
    blockedSince: null,
    startedAt: ago(4 * DAY),
    idleMs: 0,
    lastDataAt: ago(2 * HOUR),
    spawnedByArchitect: null,
    prReady: false,
    area: 'Uncategorized',
    ...overrides,
  };
}

const NOT_CHECKED = 'PR state not checked: forge unavailable';

const BUILDERS = [
  // Its `pr` gate was tied to #1601, which merged: the overlay cleared the gate.
  makeBuilder('61', {
    agentState: servedIdle(),
    gatePrNote: 'PR #1601 merged',
    prGatePr: 1601,
    pr: { number: 1601, merged: true, state: 'merged' },
  }),
  // Its `pr` gate waits on #1621, whose state could not be read.
  makeBuilder('62', {
    blocked: 'PR review',
    blockedGate: 'pr',
    blockedSince: ago(5 * HOUR),
    prReady: true,
    gatePrNote: NOT_CHECKED,
    prGatePr: 1621,
    pr: { number: 1621, merged: false, state: 'not checked', reason: 'forge unavailable' },
  }),
  // Its PR is still in CMAP review: the gate is not yet asked.
  makeBuilder('63', {
    phase: 'review',
    prGatePr: 1631,
    pr: { number: 1631, merged: false, state: 'open' },
  }),
];

function makePR(id: string, linkedIssue: string, createdAt: string) {
  return {
    id,
    title: `PR ${id}`,
    url: `https://example.invalid/pull/${id}`,
    reviewStatus: 'REVIEW_REQUIRED',
    linkedIssue,
    createdAt,
    reviewRequests: [],
    isDraft: false,
  };
}

const PRS = [
  makePR('1602', '61', ago(3 * DAY)),
  makePR('1621', '62', ago(2 * DAY)),
  makePR('1631', '63', ago(1 * DAY)),
];

const OVERVIEW_BODY = JSON.stringify({
  builders: BUILDERS,
  architects: [],
  pendingPRs: PRS,
  backlog: [],
  recentlyClosed: [],
  heldCount: 0,
  mailboxEscalated: false,
  queuedFeedback: {},
  feedbackMode: 'forward',
});

test.describe('Spec 1229: merged gates and follow-on PRs on the Work view', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/state', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: STATE_BODY }),
    );
    await page.route('**/api/overview', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: OVERVIEW_BODY }),
    );
    await page.goto(dashUrl());
    await page.locator('#root').waitFor({ state: 'attached', timeout: 15_000 });
    await page.locator('.builder-row').first().waitFor({ state: 'attached', timeout: 15_000 });
  });

  test('the builder card says PR #N merged in place of Blocked, and names an unread PR (S1, S2)', async ({ page }) => {
    const stateOf = (issue: string) =>
      page.locator('.builder-row', { has: page.locator('.builder-col-id', { hasText: new RegExp(`^#${issue}$`) }) })
        .locator('.builder-col-state span');

    await expect(stateOf('61')).toHaveText('PR #1601 merged');
    await expect(stateOf('61')).toHaveClass('builder-state-active');
    await expect(stateOf('62')).toHaveText(`Blocked: PR review — ${NOT_CHECKED}`);
    await expect(page.locator('.builder-row--blocked')).toHaveCount(1);
    await expect(page.locator('.builder-col-state', { hasText: 'Idle' })).toHaveCount(0);
  });

  test('the attention list shows the follow-on PR with its own age, and nothing under the merged gate (S20)', async ({ page }) => {
    // Oldest first: #1602 (created 3 days ago, its own age), then #1621 (its gate asked 5 hours ago).
    await expect(page.locator('.attention-row .attention-row-id')).toHaveText(['#1602', '#1621']);
    const row = (id: string) => page.locator('.attention-row', { has: page.locator('.attention-row-id', { hasText: new RegExp(`^${id}$`) }) });
    await expect(row('#1602').locator('.attention-row-kind')).toHaveText('PR review');
    await expect(row('#1602').locator('.attention-row-age')).toHaveText('3d');
    await expect(row('#1621').locator('.attention-row-age')).toHaveText('5h');
    await page.screenshot({ path: process.env.SPEC_1229_SCREENSHOT || join(tmpdir(), 'spec-1229-merged-gate.png'), fullPage: true });
  });
});
