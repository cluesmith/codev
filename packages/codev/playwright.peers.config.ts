/**
 * Playwright configuration for the Peers panel suite and the held-count suite (Spec 1967, plan
 * phase 12), the dialog-state suite (Issue #2146), the merged-gate suite (Spec 1229), the Try
 * now suite (Issue #2193), the profile-labels suite (Spec 2178), the forge-error suite
 * (Issue #2315), the PR-not-listed suite (Issue #2361) and the builder's-estimate row suites
 * (Spec 2458), alone.
 *
 * The default `playwright.config.ts` falls back to port 4100 with `reuseExistingServer: true`,
 * so it could reuse the live Tower. These suites run only through this file, which starts a
 * fresh Tower every run and gives it directories of its own:
 *
 *   - **The port.** It refuses unless `TOWER_TEST_PORT` is set and is not 4100, before any Tower
 *     is started or reused.
 *   - **Its own directories.** In Playwright's main process it makes one run folder under the
 *     system temp directory, holding an agent-farm directory (the Tower's database and key), a
 *     socket directory, a `HOME` and an owner marker (its pid and a random nonce), and passes the
 *     three to the Tower. It keeps the run in its own memory, never trusting inherited values:
 *     whatever they name, even a folder marked with its own pid, is ignored and never touched.
 *     Workers, which evaluate this file again, reuse the folder only as Playwright workers (an IPC
 *     channel and a worker index) forked by that pid, with the marker matching
 *     (`peers-isolation.ts`).
 *   - **A check before the Tower starts.** Each must be under the system temp directory, and none
 *     may be or contain the live agent-farm directory, the default socket directory or the real home.
 *   - **Cleanup.** The global teardown, in the process that made the folder and by its in-memory
 *     record, stops the Tower and removes exactly that folder, its marker and paths checked again
 *     (`peers-teardown.ts`). A run
 *     that dies before its teardown leaves its one folder; nothing else removes it, since nothing
 *     else can prove it is that run's.
 *   - **A fresh Tower.** `reuseExistingServer: false`: a server already on the port fails the run.
 *   - **No repository workspace.** No global setup: the marked states are route mocks, and the
 *     one unmocked case wants a fresh Tower as it starts.
 *
 * Run (no directories needed from the caller):
 *   TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts
 */

import { defineConfig } from '@playwright/test';
import base, { PEERS_SUITE } from './playwright.config.js';
import path from 'node:path';
import { checkPeersDir, peersDirs } from './src/agent-farm/__tests__/e2e/peers-isolation.js';
import { emptyUsageHome } from './src/agent-farm/__tests__/e2e/usage-home-env.js';

const LIVE_TOWER_PORT = 4100;

const port = process.env.TOWER_TEST_PORT;
if (!port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 || Number(port) === LIVE_TOWER_PORT) {
  throw new Error(
    `TOWER_TEST_PORT must be set to a throwaway Tower port (not ${LIVE_TOWER_PORT}, the live Tower) for the Peers suites.`,
  );
}

const { dirs } = peersDirs();
for (const dir of Object.values(dirs)) checkPeersDir(dir);

export default defineConfig({
  ...base,
  testMatch: PEERS_SUITE,
  testIgnore: [],
  globalSetup: undefined,
  globalTeardown: './src/agent-farm/__tests__/e2e/peers-teardown.ts',
  webServer: {
    command: `node dist/agent-farm/servers/tower-server.js ${port}`,
    port: Number(port),
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      CODEV_AGENT_FARM_DIR: dirs.agentFarm,
      SHELLPER_SOCKET_DIR: dirs.socket,
      HOME: dirs.home,
      // The key is the one in the Tower's own state directory, never an override from the caller.
      CODEV_TOWER_KEY: '',
      // Spec 2041: a Tower Playwright starts never starts a real-harness Machine Manager.
      CODEV_TOWER_MACHINE_MANAGER: 'off',
      // Spec 2093 (R11): no real credential, endpoint or agy for the Overview's figures.
      ...emptyUsageHome(path.join(dirs.home, 'empty-usage-home')),
    },
  },
});
