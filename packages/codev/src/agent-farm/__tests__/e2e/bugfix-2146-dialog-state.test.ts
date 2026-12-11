/**
 * Issue #2146: the dashboard shows an agent at a Claude Code dialog as needing a person.
 *
 * Tower serves an agent whose screen shows a dialog only a person answers (here Claude Code's
 * "This session belongs to another account") as `needs-input` with a `dialog` detail, and records a
 * hold there under the gate detail `dialog:account`, shown as `busy:dialog (…)`. This mocks
 * `/api/state`, `/api/overview` and `/api/inbox` and
 * asserts, in a real browser against the built dashboard bundle:
 *
 *   - the builder card says what the builder waits at, in words, even for a builder at a porch gate;
 *   - Needs Attention lists the builder and the architect as "At a dialog", with the words on hover,
 *     and lists the gated builder at its dialog beside its gate row;
 *   - an agent in whose terminal Tower finds no input box (Issue #2214), served as a dialog is, has the
 *     same place but is named as no dialog, with what to do on hover;
 *   - the held-mail popover reads the hold as `busy:dialog (…)` in words, never "a human is typing".
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100,
 * never reused), against a throwaway workspace directory: every route it asserts is mocked, but the
 * page comes from the Tower.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts bugfix-2146
 */

import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_INPUT_BOX_SCREEN, NO_INPUT_BOX_SUMMARY, NO_INPUT_BOX_WORDS } from '@cluesmith/codev-sdk/hold-verdict';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT}`;
let workspacePath = '';

test.beforeAll(() => {
  workspacePath = mkdtempSync(join(realpathSync(tmpdir()), 'codev-dialog-state-'));
});

test.afterAll(() => {
  if (workspacePath) rmSync(workspacePath, { recursive: true, force: true });
});

function dashUrl(): string {
  return `${TOWER_URL}/workspace/${Buffer.from(workspacePath).toString('base64url')}/`;
}

const WORDS =
  'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal';
const SINCE = new Date(Date.now() - 20 * 60_000).toISOString();
const FRESH = new Date().toISOString();

/** Tower's served state for an agent at the account dialog. */
const AT_DIALOG = {
  state: 'needs-input',
  since: SINCE,
  source: 'tower',
  alive: true,
  activity: null,
  activityAt: SINCE,
  backgroundWork: false,
  needsInput: { kind: 'dialog', summary: WORDS },
};

/** Issue #2214: Tower's served state for an agent in whose terminal it has found no input box for a while. */
const NO_INPUT_BOX = { ...AT_DIALOG, needsInput: { kind: 'dialog', screen: NO_INPUT_BOX_SCREEN, summary: NO_INPUT_BOX_SUMMARY } };

function makeBuilder(issueId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `spir-${issueId}`,
    issueId,
    issueTitle: `Test ${issueId}`,
    phase: 'implement',
    protocolPhase: 'implement',
    mode: 'strict' as const,
    gates: {},
    worktreePath: `/srv/dialog-fixture/.builders/spir-${issueId}`,
    roleId: `builder-spir-${issueId}`,
    protocol: 'spir',
    planPhases: [],
    progress: 50,
    blocked: null,
    blockedGate: null,
    blockedSince: null,
    startedAt: '2026-12-09T12:00:00Z',
    idleMs: 0,
    lastDataAt: FRESH,
    spawnedByArchitect: null,
    prReady: false,
    agentState: AT_DIALOG,
    heldCount: 1,
    ...overrides,
  };
}

const OVERVIEW = JSON.stringify({
  builders: [
    makeBuilder('21'),
    makeBuilder('22', { blocked: 'plan review', blockedGate: 'plan-approval', blockedSince: SINCE, heldCount: 0 }),
    makeBuilder('23', { agentState: NO_INPUT_BOX, heldCount: 0 }),
    makeBuilder('24', { agentState: NO_INPUT_BOX, blocked: 'plan review', blockedGate: 'plan-approval', blockedSince: SINCE, heldCount: 0 }),
  ],
  architects: [{ name: 'main', port: 0, pid: 0, terminalId: 'term-2146-main', persistent: false, lastDataAt: FRESH, agentState: AT_DIALOG }],
  pendingPRs: [],
  backlog: [],
  recentlyClosed: [],
  heldCount: 1,
  mailboxEscalated: true,
  heldDetails: { 'builder-spir-21': 'dialog:account' },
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
  workspaceName: 'bugfix-2146',
});

async function installRoutes(page: Page): Promise<void> {
  await page.route('**/api/state', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: STATE_BODY }));
  await page.route('**/api/overview', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: OVERVIEW }));
  await page.route('**/api/inbox', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{
        id: 'row-1', workspacePath, toAgent: 'builder-spir-21', fromAgent: 'architect', reason: 'busy',
        detail: 'dialog:account', escalated: true, createdAt: Date.now() - 20 * 60_000, notBefore: null,
      }]),
    }),
  );
  await page.route('**/api/peer/outbox', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ paused: null, messages: [] }) }),
  );
}

test.describe('Issue #2146: an agent at a Claude Code dialog', () => {
  test.beforeEach(async ({ page }) => {
    await installRoutes(page);
    await page.goto(dashUrl());
    await page.locator('#root').waitFor({ state: 'attached', timeout: 15_000 });
    await page.locator('.builder-row').first().waitFor({ state: 'attached', timeout: 15_000 });
  });

  test('the builder card says what it waits at, gate or no gate', async ({ page }) => {
    const stateOf = (issue: string) => page.locator('.builder-row', { hasText: `#${issue}` }).locator('.builder-col-state span');
    await expect(stateOf('21')).toHaveText(`Needs input: ${WORDS}`);
    await expect(stateOf('22')).toHaveText(`Needs input: ${WORDS}`);
  });

  test('Needs Attention lists each agent at the dialog, the gated builder beside its gate', async ({ page }) => {
    const rows = page.locator('.attention-row');
    for (const who of ['#21', '#22', 'architect']) {
      const kind = rows.filter({ hasText: who }).locator('.attention-row-kind', { hasText: 'At a dialog' });
      await expect(kind).toHaveCount(1);
      await expect(kind).toHaveAttribute('title', WORDS);
    }
    await expect(rows.filter({ hasText: '#22' }).filter({ hasText: 'plan review' })).toHaveCount(1);
    await page.screenshot({ path: process.env.BUGFIX_2146_SCREENSHOT || join(tmpdir(), 'bugfix-2146-dashboard.png'), fullPage: true });
  });

  test('an agent in whose terminal no input box is found is named as that, and as no dialog, gate or no gate', async ({ page }) => {
    const rows = page.locator('.attention-row');
    for (const who of ['#23', '#24']) {
      const state = page.locator('.builder-row', { hasText: who }).locator('.builder-col-state span');
      await expect(state).toHaveText(`Needs input: ${NO_INPUT_BOX_SUMMARY}`);
      const kind = rows.filter({ hasText: who }).locator('.attention-row-kind', { hasText: 'No input box found' });
      await expect(kind).toHaveCount(1);
      await expect(kind).toHaveAttribute('title', NO_INPUT_BOX_WORDS);
      await expect(rows.filter({ hasText: who }).filter({ hasText: 'At a dialog' })).toHaveCount(0);
    }
    await expect(rows.filter({ hasText: '#24' }).filter({ hasText: 'plan review' })).toHaveCount(1);
  });

  test('the held-mail popover reads the hold in words, not as a person typing', async ({ page }) => {
    const badge = page.getByTestId('held-badge');
    await badge.waitFor({ state: 'visible', timeout: 15_000 });
    await expect(async () => {
      if ((await badge.getAttribute('aria-expanded')) !== 'true') await badge.click();
      await expect(page.getByTestId('held-popover')).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    const row = page.getByTestId('held-row');
    await expect(row).toContainText(`busy:dialog (${WORDS})`);
    await expect(row).not.toContainText('user-text');
  });
});
