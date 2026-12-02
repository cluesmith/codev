/**
 * Playwright configuration for the Site Manager page suites (Spec 2041, plan phases 9–11), alone.
 *
 * These suites start and stop a Site Manager, so like the Peers suites (`playwright.peers.config.ts`)
 * they run only against a fresh Tower on a throwaway port, with directories of its own, never the
 * live Tower. That isolation is the Peers suites' (`peers-isolation.ts`): the port check before
 * anything starts, one run folder this process makes and owns (agent-farm, socket and home
 * directories), the check that none is or holds a live directory, `reuseExistingServer: false`,
 * and removal of exactly that folder. The folder is made under `/tmp` on POSIX rather than the
 * system temp directory (`SITE_MANAGER_RUN_ROOT`): this Tower runs a shellper, and under macOS's
 * per-user temp directory its socket path would pass the 104-byte `sun_path` limit.
 *
 * The Tower runs the stub Site Manager the vitest e2e tests use (`helpers/site-manager-stub.mjs`),
 * never a real harness. A second Tower, on TOWER_TEST_PORT + 1, has its Site Manager off by its
 * machine config, for the landing page's off, failed and not-ready states
 * (`site-manager-off-tower.ts`). Workspace architects on either run a stub
 * (`helpers/architect-stub.mjs`), never a harness. A
 * shellper outlives its stopped Tower by design, so the teardown also ends this run's
 * (`site-manager-teardown.ts`). The suites share the Towers' Site Managers, so they run one at a
 * time.
 *
 * Run (build first, `pnpm build`; no directories needed from the caller):
 *   TOWER_TEST_PORT=14103 npx playwright test --config playwright.site-manager.config.ts
 */

import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import base, { SITE_MANAGER_SUITE } from './playwright.config.js';
import { checkPeersDir, liveDirs, peersDirs } from './src/agent-farm/__tests__/e2e/peers-isolation.js';
import { SITE_MANAGER_RUN_ROOT } from './src/agent-farm/__tests__/e2e/site-manager-teardown.js';
import { OFF_TOWER_GRACE_MS, offTower, prepareOffTower } from './src/agent-farm/__tests__/e2e/site-manager-off-tower.js';

const LIVE_TOWER_PORT = 4100;

const port = process.env.TOWER_TEST_PORT;
if (!port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 || Number(port) === LIVE_TOWER_PORT) {
  throw new Error(
    `TOWER_TEST_PORT must be set to a throwaway Tower port (not ${LIVE_TOWER_PORT}, the live Tower) for the Site Manager suites.`,
  );
}

const STUB = fileURLToPath(new URL('./src/agent-farm/__tests__/helpers/site-manager-stub.mjs', import.meta.url));
const ARCHITECT_STUB = fileURLToPath(new URL('./src/agent-farm/__tests__/helpers/architect-stub.mjs', import.meta.url));
// Tower splits the command on whitespace.
for (const part of [process.execPath, STUB, ARCHITECT_STUB]) {
  if (/\s/.test(part)) throw new Error(`A stub's command is split on whitespace, so no part may contain any: ${part}`);
}

const { dirs, created } = peersDirs(process.env, SITE_MANAGER_RUN_ROOT);
for (const dir of Object.values(dirs)) checkPeersDir(dir, liveDirs(), SITE_MANAGER_RUN_ROOT);
const off = offTower(dirs, Number(port));
if (created) prepareOffTower(off);

export default defineConfig({
  ...base,
  testMatch: SITE_MANAGER_SUITE,
  testIgnore: [],
  globalSetup: undefined,
  globalTeardown: './src/agent-farm/__tests__/e2e/site-manager-teardown.ts',
  workers: 1,
  webServer: [
    {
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
        // The Site Manager runs, as the stub: whatever the caller's environment says.
        CODEV_TOWER_SITE_MANAGER: '',
        CODEV_TOWER_SITE_MANAGER_COMMAND: `${process.execPath} ${STUB}`,
        TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
      },
    },
    {
      command: `node dist/agent-farm/servers/tower-server.js ${off.port}`,
      port: off.port,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        CODEV_AGENT_FARM_DIR: off.dirs.agentFarm,
        SHELLPER_SOCKET_DIR: off.dirs.socket,
        HOME: off.dirs.home,
        CODEV_TOWER_KEY: '',
        // Off by the machine config in its home, so a person's Start can override it.
        CODEV_TOWER_SITE_MANAGER: '',
        CODEV_TOWER_SITE_MANAGER_COMMAND: off.command,
        CODEV_TOWER_SITE_MANAGER_READY_GRACE_MS: String(OFF_TOWER_GRACE_MS),
        TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
      },
    },
  ],
});
