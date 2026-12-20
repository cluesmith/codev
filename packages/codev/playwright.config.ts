/**
 * Playwright configuration for dashboard E2E tests.
 *
 * Run with: npx playwright test
 *
 * The webServer option auto-starts tower on port 4100.
 * If tower is already running locally, it reuses the existing server.
 *
 * Tower enforces request authentication (advisory GHSA-xvjp-7748-v88v): every
 * non-public route requires the shared local key (`~/.agent-farm/local-key`)
 * presented as the `codev-tower-key` header. Authentication is scoped to
 * Tower-bound traffic rather than installed as an all-origins
 * `use.extraHTTPHeaders`, so the key is never disclosed to a cross-origin
 * request: direct-API tests use the Tower-scoped `request` fixture from
 * `tower-auth.ts`, browser page fetches use the key Tower injects into the
 * shell same-origin, and raw WebSocket / `page.request` / `global-setup.ts`
 * calls carry the key explicitly via `tower-key.ts`.
 */

import '../../scripts/test-run-temp.mjs'; // first: this run's temp folder (#2293)
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { emptyUsageHome } from './src/agent-farm/__tests__/e2e/usage-home-env.js';

const port = Number(process.env.TOWER_TEST_PORT || '4100');

/**
 * The Decisions tab suite (Spec 1819) writes files and drives only throwaway workspaces, so it
 * runs through `playwright.decisions.config.ts` instead — without the global setup below, which
 * activates the repository workspace and starts an architect shell in it.
 */
export const DECISIONS_SUITE = '**/decisions-tab.test.ts';

/**
 * The workspace SVG suite (#2084) writes throwaway workspaces too, and drives no activated one, so
 * it runs through `playwright.decisions.config.ts` with the Decisions tab suite.
 */
export const WORKSPACE_SVG_SUITE = '**/bugfix-2084-workspace-svg.test.ts';

/**
 * The file viewer suite (#2055) writes throwaway workspaces too, and drives no activated one, so it
 * runs through `playwright.decisions.config.ts` with the Decisions tab suite.
 */
export const FILE_VIEWER_SUITE = '**/bugfix-2055-viewers-through-prefix.test.ts';

/**
 * The paste-limit suite (#2161) pastes into a shell in a throwaway workspace, so it runs through
 * `playwright.decisions.config.ts` with the suites above.
 */
export const PASTE_LIMIT_SUITE = '**/bugfix-2161-paste-limit.test.ts';

/**
 * The size-holder suite (Spec 2202) and the Refresh suite (Issue #2210) open one terminal in windows
 * of different sizes in a throwaway workspace, so they run through `playwright.decisions.config.ts`
 * with the suites above.
 */
export const SIZE_HOLDER_SUITE = '**/spec-2202-size-holder.test.ts';
export const REFRESH_SUITE = '**/bugfix-2210-refresh.test.ts';

/**
 * The on-screen keyboard suite (Issue #2253) opens shells in a throwaway workspace and on the machine,
 * and launches a throwaway workspace's stub architect, so it runs through
 * `playwright.decisions.config.ts` with the suites above.
 */
export const KEYBOARD_SUITE = '**/bugfix-2253-keyboard.test.ts';

/**
 * The requests suite (Spec 2269) starts throwaway workspaces whose `main` is the claude stand-in and
 * sends them requests, so it runs through `playwright.decisions.config.ts` with the suites above.
 */
export const REQUESTS_SUITE = '**/spec-2269-requests.test.ts';

/** The suite of the owner tracking a request (Spec 2299), beside the requests suite, whose helpers it uses. */
export const TRACK_SUITE = '**/spec-2299-track.test.ts';
export const FOLLOWUP_SUITE = '**/spec-2462-followups.test.ts';

/**
 * The Attention page's History (Spec 2338) starts throwaway workspaces whose `main` is the claude stand-in,
 * with the requests suite's helpers, so it runs through `playwright.decisions.config.ts` with the suites above.
 */
export const HISTORY_SUITE = '**/spec-2338-history.test.ts';

/** The owner putting items on ice (Spec 2496), with the requests suite's helpers, through `playwright.decisions.config.ts`. */
export const ICE_SUITE = '**/spec-2496-ice.test.ts';

/**
 * The Peers panel suite and the held-count suite (Spec 1967), the dialog-state suite (Issue
 * #2146), the merged-gate suite (Spec 1229), the Try now suite (Issue #2193), the profile-labels
 * suite (Spec 2178), the forge-error suite (Issue #2315), the PR-not-listed suite (Issue #2361)
 * and the builder's-estimate row suites (Spec 2458) run only through
 * `playwright.peers.config.ts`, which starts a fresh Tower on a throwaway port with directories of
 * its own. Each route-mocks what it asserts, but the page comes from whatever Tower serves it, and
 * this config may reuse the live one on port 4100. The nightly `dashboard-e2e.yml` runs them in a
 * step of their own.
 */
export const PEERS_SUITE = [
  '**/peers-panel.test.ts',
  '**/spec-1313-held-count-indicator.test.ts',
  '**/bugfix-2146-dialog-state.test.ts',
  '**/spec-1229-merged-gate.test.ts',
  '**/bugfix-2193-try-now.test.ts',
  '**/spec-2178-profile-labels.test.ts',
  '**/bugfix-2315-forge-error.test.ts',
  '**/bugfix-2361-pr-not-listed.test.ts',
  '**/spec-2458-estimate-workspace-rows.test.ts',
  '**/spec-2458-estimate-tower-rows.test.ts',
];

/**
 * The Machine Manager page suites (Spec 2041, Spec 2045's Machine view and Spec 2093's Overview) start and stop a Machine Manager,
 * so they run only through `playwright.machine-manager.config.ts`, which starts a fresh Tower with a
 * stub Machine Manager and directories of its own. This config may reuse the live Tower, whose Machine
 * Manager is real. The machine shells suite (Spec 2225) opens shells on the machine and restarts a
 * Tower of its own, so it runs there too. So does the suite of the line to the Machine Manager about a
 * request the owner tracks (Spec 2299), which starts and stops the second Tower's.
 */
export const MACHINE_MANAGER_SUITE = ['**/spec-2041-*.test.ts', '**/spec-2045-*.test.ts', '**/spec-2093-*.test.ts', '**/spec-2104-*.test.ts', '**/spec-2225-machine-shells.test.ts', '**/spec-2299-manager-line.test.ts'];

/**
 * The conversation view's real-Tower suites (Spec 2136's reading, Spec 2141's typing and Stop), the Stuck
 * items' (Spec 2294), and the fullscreen page's (Issue #2354), write records into their Towers' HOME and draw
 * into their terminals, so they run only through `playwright.conversation.config.ts`, which starts two fresh
 * Towers with directories of their own.
 */
export const CONVERSATION_SUITE = ['**/spec-2136-conversation.test.ts', '**/spec-2141-input.test.ts', '**/spec-2294-stuck.test.ts', '**/issue-2354-fullscreen.test.ts'];

/**
 * The Machine Manager's conversation view (Spec 2245) starts and stops a Machine Manager that is Claude
 * Code's scripted stand-in, so it runs only through `playwright.machine-conversation.config.ts`, which
 * starts a fresh Tower with directories of its own.
 */
export const MACHINE_CONVERSATION_SUITE = ['**/spec-2245-*.test.ts'];

/**
 * The Tower page's notifications (Spec 2296) need full Chromium and a Tower whose limit and browsers each
 * test clears, so they run only through `playwright.notifications.config.ts`, which starts a fresh Tower
 * with directories of its own.
 */
export const NOTIFICATIONS_SUITE = ['**/spec-2296-*.test.ts'];

export default defineConfig({
  testDir: './src/agent-farm/__tests__/e2e',
  testIgnore: [DECISIONS_SUITE, WORKSPACE_SVG_SUITE, FILE_VIEWER_SUITE, PASTE_LIMIT_SUITE, SIZE_HOLDER_SUITE, REFRESH_SUITE, KEYBOARD_SUITE, REQUESTS_SUITE, TRACK_SUITE, FOLLOWUP_SUITE, HISTORY_SUITE, ICE_SUITE, ...PEERS_SUITE, ...MACHINE_MANAGER_SUITE, ...CONVERSATION_SUITE, ...MACHINE_CONVERSATION_SUITE, ...NOTIFICATIONS_SUITE],
  timeout: 60_000,
  retries: 0,
  globalSetup: './src/agent-farm/__tests__/e2e/global-setup.ts',
  use: {
    baseURL: `http://localhost:${port}`,
  },
  webServer: {
    command: `node dist/agent-farm/servers/tower-server.js ${port}`,
    env: {
      // Spec 2041: a Tower Playwright starts never starts a real-harness Machine Manager.
      CODEV_TOWER_MACHINE_MANAGER: 'off',
      // Spec 2093 (R11): no real credential, endpoint or agy for the Overview's figures. This
      // config's Tower otherwise runs with the developer's own HOME, so the empty home is its own.
      ...emptyUsageHome(path.join(os.tmpdir(), 'codev-playwright-empty-usage-home')),
    },
    port,
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
