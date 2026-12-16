/**
 * Spec 2136, plan phase 9: the conversation view end to end on real Towers, through the Codev Cloud
 * prefix stand-in (`spec-2136-conversation.test.ts`); and Spec 2141's typing and Stop, on the main one
 * (`spec-2141-input.test.ts`). And Spec 2294's Stuck items, on the main one's landing page and a
 * workspace's own (`spec-2294-stuck.test.ts`), whose agents are the same stand-in at its dialogs.
 *
 * Run with: TOWER_TEST_PORT=<free port, not 4100> npx playwright test --config playwright.conversation.config.ts
 *
 * Two fresh Towers, each with its own HOME, agent-farm and socket directories under a short run root
 * (`peers-isolation.ts`): the main one on `TOWER_TEST_PORT`, and one on the next port with live
 * extraction off, for the fallback card. Neither runs a Machine Manager; every agent is an echo stub
 * the suite names `claude` or `codex`, named in each workspace's config (`conversation-tower-driver.ts`),
 * or, for Spec 2141's and 2294's suites, the stand-in `claude` that takes keys (`claude-stand-in.ts`). One worker:
 * the setting is Tower-wide, and the scenarios turn it.
 */

import path from 'node:path';
import { defineConfig } from '@playwright/test';
import base, { CONVERSATION_SUITE } from './playwright.config.js';
import { checkPeersDir, liveDirs, peersDirs } from './src/agent-farm/__tests__/e2e/peers-isolation.js';
import { CONVERSATION_RUN_ROOT } from './src/agent-farm/__tests__/e2e/conversation-teardown.js';
import { conversationTowers, prepareConversationTower, type ConversationTower } from './src/agent-farm/__tests__/e2e/conversation-towers.js';
import { emptyUsageHome } from './src/agent-farm/__tests__/e2e/usage-home-env.js';

const LIVE_TOWER_PORT = 4100;

const port = process.env.TOWER_TEST_PORT;
if (!port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 || Number(port) === LIVE_TOWER_PORT || Number(port) + 1 === LIVE_TOWER_PORT) {
  throw new Error(
    `TOWER_TEST_PORT must be set to a throwaway Tower port (neither it nor the next one ${LIVE_TOWER_PORT}, the live Tower) for the conversation suite.`,
  );
}

const { dirs, created } = peersDirs(process.env, CONVERSATION_RUN_ROOT);
for (const dir of Object.values(dirs)) checkPeersDir(dir, liveDirs(), CONVERSATION_RUN_ROOT);
const { main, off } = conversationTowers(dirs, Number(port));
if (created) {
  prepareConversationTower(main);
  prepareConversationTower(off);
}

function towerServer(tower: ConversationTower, extra: Record<string, string>) {
  return {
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
      // And Codex's (Spec 2410): its records are read under the scratch HOME's `.codex`.
      CODEX_HOME: '',
      // The key is the one in the Tower's own state directory, never an override from the caller.
      CODEV_TOWER_KEY: '',
      CODEV_TOWER_MACHINE_MANAGER: 'off',
      // Tower's claude version and sign-in checks run the suite's stand-in, never the person's Claude
      // Code: signed out under the scratch HOME, it would hold every architect back (Spec 2104).
      CODEV_CLAUDE_BIN: tower.claudeCheck,
      // Each workspace's config names its architect: the suite's echo stub named `claude`, which
      // draws what is written to its terminal. An override here would replace it.
      TOWER_ARCHITECT_CMD: '',
      ...emptyUsageHome(path.join(tower.dirs.home, 'empty-usage-home')),
      ...extra,
    },
  };
}

export default defineConfig({
  ...base,
  testMatch: CONVERSATION_SUITE,
  testIgnore: [],
  globalSetup: undefined,
  globalTeardown: './src/agent-farm/__tests__/e2e/conversation-teardown.ts',
  workers: 1,
  timeout: 120_000,
  // A card never recorded ends 5 s after its turn (R6.9): an assertion waits past that.
  expect: { timeout: 10_000 },
  webServer: [
    towerServer(main, {}),
    towerServer(off, { CODEV_CONVERSATION_LIVE_EXTRACTION: 'off' }),
  ],
});
