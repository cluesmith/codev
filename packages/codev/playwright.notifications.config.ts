/**
 * Spec 2296: the Tower page's notifications, in a real browser on a real Tower
 * (`spec-2296-notifications.test.ts`).
 *
 * Run (build first, `pnpm build`):
 *   TOWER_TEST_PORT=<free port, not 4100> npx playwright test --config playwright.notifications.config.ts
 *
 * One fresh Tower with its own HOME, agent-farm and socket directories under a short run root
 * (`peers-isolation.ts`), whose Machine Manager is a stub (`notifications-tower.ts`).
 *
 * A config of its own for its browser: full Chromium (`channel: 'chromium'`). The headless shell that the
 * other suites run in reports every notification permission as `denied`, also when it is granted; full
 * Chromium shows a real one and says that it did. One worker: the limit and the browsers are the Tower's, and
 * each test starts with neither.
 */

import path from 'node:path';
import { defineConfig } from '@playwright/test';
import base, { NOTIFICATIONS_SUITE } from './playwright.config.js';
import { checkPeersDir, liveDirs, peersDirs } from './src/agent-farm/__tests__/e2e/peers-isolation.js';
import { NOTIFICATIONS_RUN_ROOT } from './src/agent-farm/__tests__/e2e/notifications-teardown.js';
import { notificationsTower, prepareNotificationsTower } from './src/agent-farm/__tests__/e2e/notifications-tower.js';
import { emptyUsageHome } from './src/agent-farm/__tests__/e2e/usage-home-env.js';

const LIVE_TOWER_PORT = 4100;

const port = process.env.TOWER_TEST_PORT;
if (!port || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 || Number(port) === LIVE_TOWER_PORT) {
  throw new Error(
    `TOWER_TEST_PORT must be set to a throwaway Tower port (not ${LIVE_TOWER_PORT}, the live Tower) for the notifications suite.`,
  );
}

const { dirs, created } = peersDirs(process.env, NOTIFICATIONS_RUN_ROOT);
for (const dir of Object.values(dirs)) checkPeersDir(dir, liveDirs(), NOTIFICATIONS_RUN_ROOT);
const tower = notificationsTower(dirs, Number(port));
if (created) prepareNotificationsTower(tower);

export default defineConfig({
  ...base,
  testMatch: NOTIFICATIONS_SUITE,
  testIgnore: [],
  globalSetup: undefined,
  globalTeardown: './src/agent-farm/__tests__/e2e/notifications-teardown.ts',
  workers: 1,
  expect: { timeout: 10_000 },
  use: {
    ...base.use,
    channel: 'chromium',
    // A name that is neither https nor this computer, for what the page says there.
    launchOptions: { args: ['--host-resolver-rules=MAP tower.example 127.0.0.1'] },
  },
  webServer: [
    {
      command: `node dist/agent-farm/servers/tower-server.js ${port}`,
      port: Number(port),
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        CODEV_AGENT_FARM_DIR: tower.dirs.agentFarm,
        SHELLPER_SOCKET_DIR: tower.dirs.socket,
        HOME: tower.dirs.home,
        // The key is the one in the Tower's own state directory, never an override from the caller.
        CODEV_TOWER_KEY: '',
        // The Machine Manager runs, as the stub: whatever the caller's environment says.
        CODEV_TOWER_MACHINE_MANAGER: '',
        CODEV_TOWER_MACHINE_MANAGER_COMMAND: tower.managerCommand,
        TOWER_ARCHITECT_CMD: tower.architectCommand,
        CODEV_CLAUDE_BIN: tower.signedInClaude,
        ...emptyUsageHome(path.join(tower.dirs.home, 'empty-usage-home')),
      },
    },
  ],
});
