/**
 * Spec 2245, plan phase 4: the Machine Manager's conversation view end to end on a real Tower
 * (`spec-2245-machine-conversation.test.ts`).
 *
 * Run with: TOWER_TEST_PORT=<free port, not 4100> npx playwright test --config playwright.machine-conversation.config.ts
 *
 * One fresh Tower with its own HOME, agent-farm and socket directories under a short run root
 * (`peers-isolation.ts`), as the conversation suite's (`playwright.conversation.config.ts`). Its Machine
 * Manager is Claude Code's scripted stand-in (`machine-conversation-tower.ts`), never a real harness; a
 * workspace architect for the isolation checks is the conversation suite's echo stub named `claude`.
 *
 * A config of its own, not a Tower added to another: the Machine Manager config's Tower runs the stub
 * Machine Manager its suites depend on (one Machine Manager command per Tower), and the conversation
 * config's Towers run none, and would start and stop a third with every run of suites that never use it.
 * One worker: the setting is Tower-wide, and the scenarios turn it.
 */

import path from 'node:path';
import { defineConfig } from '@playwright/test';
import base, { MACHINE_CONVERSATION_SUITE } from './playwright.config.js';
import { checkPeersDir, liveDirs, peersDirs } from './src/agent-farm/__tests__/e2e/peers-isolation.js';
import { MACHINE_CONVERSATION_RUN_ROOT } from './src/agent-farm/__tests__/e2e/machine-conversation-teardown.js';
import { machineConversationTower, prepareMachineConversationTower } from './src/agent-farm/__tests__/e2e/machine-conversation-tower.js';
import { emptyUsageHome } from './src/agent-farm/__tests__/e2e/usage-home-env.js';

const LIVE_TOWER_PORT = 4100;

const port = process.env.TOWER_TEST_PORT;
if (!port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 || Number(port) === LIVE_TOWER_PORT) {
  throw new Error(
    `TOWER_TEST_PORT must be set to a throwaway Tower port (not ${LIVE_TOWER_PORT}, the live Tower) for the Machine Manager's conversation suite.`,
  );
}

const { dirs, created } = peersDirs(process.env, MACHINE_CONVERSATION_RUN_ROOT);
for (const dir of Object.values(dirs)) checkPeersDir(dir, liveDirs(), MACHINE_CONVERSATION_RUN_ROOT);
const tower = machineConversationTower(dirs, Number(port));
if (created) prepareMachineConversationTower(tower);

export default defineConfig({
  ...base,
  testMatch: MACHINE_CONVERSATION_SUITE,
  testIgnore: [],
  globalSetup: undefined,
  globalTeardown: './src/agent-farm/__tests__/e2e/machine-conversation-teardown.ts',
  workers: 1,
  timeout: 120_000,
  // Stop is checked against STOP_WATCH_MS (4 s): an assertion waits past that.
  expect: { timeout: 10_000 },
  webServer: [
    {
      command: `node dist/agent-farm/servers/tower-server.js ${tower.port} --log-file ${tower.logFile}`,
      port: tower.port,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        CODEV_AGENT_FARM_DIR: tower.dirs.agentFarm,
        SHELLPER_SOCKET_DIR: tower.dirs.socket,
        HOME: tower.dirs.home,
        // Claude Code's directory is the scratch HOME's, whatever the environment running the suite names.
        CLAUDE_CONFIG_DIR: '',
        // The key is the one in the Tower's own state directory, never an override from the caller.
        CODEV_TOWER_KEY: '',
        // The Machine Manager runs, as the scripted stand-in: whatever the caller's environment says.
        CODEV_TOWER_MACHINE_MANAGER: '',
        CODEV_TOWER_MACHINE_MANAGER_COMMAND: tower.machineManagerCommand,
        // Tower's claude version and sign-in checks run the suite's claude check, never the person's
        // Claude Code: signed out under the scratch HOME, it would hold the Machine Manager back (Spec 2104).
        CODEV_CLAUDE_BIN: tower.claudeCheck,
        // The workspace's config names its architect, the echo stub: an override here would replace it.
        TOWER_ARCHITECT_CMD: '',
        // A machine shell (Spec 2225) is `/bin/sh` with a plain prompt, never the person's shell and its startup files.
        SHELL: '/bin/sh',
        ENV: tower.shellStartup,
        ...emptyUsageHome(path.join(tower.dirs.home, 'empty-usage-home')),
      },
    },
  ],
});
