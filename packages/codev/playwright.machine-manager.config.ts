/**
 * Playwright configuration for the Machine Manager page suites (Spec 2041, plan phases 9–11), alone.
 *
 * These suites start and stop a Machine Manager, so like the Peers suites (`playwright.peers.config.ts`)
 * they run only against a fresh Tower on a throwaway port, with directories of its own, never the
 * live Tower. That isolation is the Peers suites' (`peers-isolation.ts`): the port check before
 * anything starts, one run folder this process makes and owns (agent-farm, socket and home
 * directories), the check that none is or holds a live directory, `reuseExistingServer: false`,
 * and removal of exactly that folder. The folder is made under `/tmp` on POSIX rather than the
 * system temp directory (`MACHINE_MANAGER_RUN_ROOT`): this Tower runs a shellper, and under macOS's
 * per-user temp directory its socket path would pass the 104-byte `sun_path` limit.
 *
 * The Tower runs the stub Machine Manager the vitest e2e tests use (`helpers/machine-manager-stub.mjs`),
 * never a real harness. A second Tower, on TOWER_TEST_PORT + 1, has its Machine Manager off by its
 * machine config, for the landing page's off, failed and not-ready states
 * (`machine-manager-off-tower.ts`). A third, on TOWER_TEST_PORT + 2, reads made-up quota from a fixture
 * home, its harness checks and agy against stubs, and calls a stub usage endpoint on TOWER_TEST_PORT
 * + 3 (`machine-manager-usage-tower.ts`, Spec 2093). A fourth Tower, on TOWER_TEST_PORT + 4, is the machine
 * shells suite's own, which it starts and restarts itself (`machine-shells-tower.ts`, Spec 2225); the
 * teardown stops it if the suite did not. Every Tower here reads its usage from a fixture
 * home, never the real one (`usage-home-env.ts`). Workspace architects on any of them run a stub
 * (`helpers/architect-stub.mjs`), never a harness. A
 * shellper outlives its stopped Tower by design, so the teardown also ends this run's
 * (`machine-manager-teardown.ts`). The suites share the Towers' Machine Managers, so they run one at a
 * time.
 *
 * Run (build first, `pnpm build`; no directories needed from the caller):
 *   TOWER_TEST_PORT=14103 npx playwright test --config playwright.machine-manager.config.ts
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import base, { MACHINE_MANAGER_SUITE } from './playwright.config.js';
import { checkPeersDir, liveDirs, peersDirs } from './src/agent-farm/__tests__/e2e/peers-isolation.js';
import { MACHINE_MANAGER_RUN_ROOT } from './src/agent-farm/__tests__/e2e/machine-manager-teardown.js';
import { OFF_TOWER_GRACE_MS, offTower, prepareOffTower } from './src/agent-farm/__tests__/e2e/machine-manager-off-tower.js';
import { prepareUsageTower, USAGE_STUB_SERVER, usageTower, usageTowerEnv, writeSignedInClaudeStub } from './src/agent-farm/__tests__/e2e/machine-manager-usage-tower.js';
import { emptyUsageHome } from './src/agent-farm/__tests__/e2e/usage-home-env.js';
import { writeAttentionChangesConfig } from './src/agent-farm/__tests__/helpers/attention-changes-config.js';

const LIVE_TOWER_PORT = 4100;

const port = process.env.TOWER_TEST_PORT;
if (!port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 || Number(port) === LIVE_TOWER_PORT) {
  throw new Error(
    `TOWER_TEST_PORT must be set to a throwaway Tower port (not ${LIVE_TOWER_PORT}, the live Tower) for the Machine Manager suites.`,
  );
}

const STUB = fileURLToPath(new URL('./src/agent-farm/__tests__/helpers/machine-manager-stub.mjs', import.meta.url));
const ARCHITECT_STUB = fileURLToPath(new URL('./src/agent-farm/__tests__/helpers/architect-stub.mjs', import.meta.url));
// Tower splits the command on whitespace.
for (const part of [process.execPath, STUB, ARCHITECT_STUB]) {
  if (/\s/.test(part)) throw new Error(`A stub's command is split on whitespace, so no part may contain any: ${part}`);
}

const { dirs, created } = peersDirs(process.env, MACHINE_MANAGER_RUN_ROOT);
for (const dir of Object.values(dirs)) checkPeersDir(dir, liveDirs(), MACHINE_MANAGER_RUN_ROOT);
// Spec 2296: no message of Attention changes among what the main Tower's Machine Manager receives.
if (created) writeAttentionChangesConfig(dirs.home, false);
const off = offTower(dirs, Number(port));
if (created) prepareOffTower(off);
// Spec 2093: the third Tower, whose usage read finds made-up quota, and the stub it calls.
const usage = usageTower(dirs, Number(port));
if (created) prepareUsageTower(usage);
// Spec 2104 S1: Tower checks claude's sign-in before it starts the Machine Manager. The main and
// the off Tower check this stub, which reports signed in, never the machine's own claude.
const signedInClaude = path.join(path.dirname(dirs.agentFarm), 'signed-in-claude', 'claude');
if (created) writeSignedInClaudeStub(signedInClaude);

export default defineConfig({
  ...base,
  testMatch: MACHINE_MANAGER_SUITE,
  testIgnore: [],
  globalSetup: undefined,
  globalTeardown: './src/agent-farm/__tests__/e2e/machine-manager-teardown.ts',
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
        // The Machine Manager runs, as the stub: whatever the caller's environment says.
        CODEV_TOWER_MACHINE_MANAGER: '',
        CODEV_TOWER_MACHINE_MANAGER_COMMAND: `${process.execPath} ${STUB}`,
        TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
        CODEV_CLAUDE_BIN: signedInClaude,
        // Spec 2093 (R11): no real credential, endpoint or agy for the Overview's figures.
        ...emptyUsageHome(path.join(dirs.home, 'empty-usage-home')),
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
        CODEV_TOWER_MACHINE_MANAGER: '',
        CODEV_TOWER_MACHINE_MANAGER_COMMAND: off.command,
        CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS: String(OFF_TOWER_GRACE_MS),
        TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
        CODEV_CLAUDE_BIN: signedInClaude,
        ...emptyUsageHome(path.join(off.dirs.home, 'empty-usage-home')),
      },
    },
    {
      // Spec 2093: the stub Claude usage endpoint the usage Tower calls. Started here, not at the
      // config's module scope, which Playwright also loads in its workers.
      command: `${process.execPath} ${USAGE_STUB_SERVER} ${usage.stubPort}`,
      url: `http://127.0.0.1:${usage.stubPort}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `node dist/agent-farm/servers/tower-server.js ${usage.port}`,
      port: usage.port,
      reuseExistingServer: false,
      timeout: 30_000,
      env: usageTowerEnv(usage),
    },
  ],
});
