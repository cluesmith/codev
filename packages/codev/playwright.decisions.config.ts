/**
 * Playwright configuration for the Decisions tab suite (Spec 1819), the workspace SVG suite (#2084),
 * the file viewer suite (#2055), the paste-limit suite (#2161), the size-holder suite (Spec 2202), the
 * Refresh suite (#2210), the on-screen keyboard suite (#2253), the requests suite (Spec 2269), the
 * suite of tracking one (Spec 2299), the Attention page's History (Spec 2338) and putting items on ice
 * (Spec 2496), and nothing else.
 *
 * These suites write files, so they never touch the repository workspace: they run without the
 * default config's global setup (which activates the repository workspace on the test Tower and
 * starts an architect shell there) and drive only throwaway `mkdtemp` workspaces, which need
 * no activation. The default config ignores them, so they run only through this file.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts
 */

import path from 'node:path';
import { defineConfig } from '@playwright/test';
import base, { DECISIONS_SUITE, FILE_VIEWER_SUITE, FOLLOWUP_SUITE, HISTORY_SUITE, ICE_SUITE, KEYBOARD_SUITE, PASTE_LIMIT_SUITE, REFRESH_SUITE, REQUESTS_SUITE, SIZE_HOLDER_SUITE, TRACK_SUITE, WORKSPACE_SVG_SUITE } from './playwright.config.js';
import { emptyUsageHome } from './src/agent-farm/__tests__/e2e/usage-home-env.js';

// The Tower this config starts must share nothing with a live one, so refuse before it starts:
//   TOWER_TEST_PORT      — not 4100, the live Tower's port.
//   CODEV_AGENT_FARM_DIR — its own state dir: the live global.db is owner-locked, and the key
//                          the suite presents must be this Tower's.
//   SHELLPER_SOCKET_DIR  — its own socket dir: Tower probes and sweeps every shellper socket
//                          there, judging each against its own (here empty) database.
const port = process.env.TOWER_TEST_PORT;
if (!port || port === '4100') {
  throw new Error('TOWER_TEST_PORT must be set to a throwaway Tower port (not 4100, the live Tower) for the Decisions tab suite.');
}
for (const name of ['CODEV_AGENT_FARM_DIR', 'SHELLPER_SOCKET_DIR']) {
  if (!process.env[name]) {
    throw new Error(`${name} must be set to a throwaway directory for the Decisions tab suite, so its Tower shares nothing with a live one.`);
  }
}

/**
 * Issue #2349: the suites that start workspaces the Tower page lists (under ~/.agent-farm/test-workspaces).
 * The page counts what waits on the owner across every workspace it lists, so two of these at once count
 * each other's items. They share one worker; a suite whose workspaces are all in the temp directory,
 * which the page leaves out, runs beside them.
 */
const LISTED_SUITES = [DECISIONS_SUITE, KEYBOARD_SUITE, REQUESTS_SUITE, TRACK_SUITE, FOLLOWUP_SUITE, HISTORY_SUITE, ICE_SUITE];
const UNLISTED_SUITES = [WORKSPACE_SVG_SUITE, FILE_VIEWER_SUITE, PASTE_LIMIT_SUITE, SIZE_HOLDER_SUITE, REFRESH_SUITE];

export default defineConfig({
  ...base,
  testIgnore: [],
  projects: [
    { name: 'listed', testMatch: LISTED_SUITES, workers: 1 },
    { name: 'unlisted', testMatch: UNLISTED_SUITES },
  ],
  globalSetup: undefined,
  // Always start a fresh Tower with the environment checked above. A server already listening on
  // the port (a stale test Tower started with other dirs) fails the run instead of being reused.
  webServer: {
    command: `node dist/agent-farm/servers/tower-server.js ${port}`,
    env: {
      // Spec 2041: a Tower Playwright starts never starts a real-harness Machine Manager.
      CODEV_TOWER_MACHINE_MANAGER: 'off',
      // Spec 2093 (R11): no real credential, endpoint or agy for the Overview's figures.
      ...emptyUsageHome(path.join(process.env.CODEV_AGENT_FARM_DIR!, 'empty-usage-home')),
    },
    port: Number(port),
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
