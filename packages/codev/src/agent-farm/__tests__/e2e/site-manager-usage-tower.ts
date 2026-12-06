/**
 * The Site Manager page suites' third Tower (Spec 2093, plan phase 3): one whose usage read finds
 * made-up quota, so a test sees the Overview's Harnesses block filled, on a real Tower.
 *
 * - It runs on TOWER_TEST_PORT + 2, in directories of its own inside the run folder, as the
 *   off-Tower does (`site-manager-off-tower.ts`), so the run's teardown removes them.
 * - `CODEV_TEST_ISOLATION=1`: its harness checks run only the stub `claude` and `codex` on
 *   `CODEV_TOWER_HARNESS_PATH`, and agy only as `CODEV_AGY_BIN` names it, a stub. (Not
 *   `NODE_ENV=test`, which would switch its database to `test.db`.)
 * - `CODEV_TOWER_USAGE_HOME` is a fixture home: a made-up Claude credential and account
 *   (owner@example.com), a Codex rollout and sign-in, and a signed-in agy verdict for the stub.
 * - `CODEV_TOWER_CLAUDE_USAGE_URL` is the stub usage server (`stub-claude-usage-server.mjs`) on
 *   TOWER_TEST_PORT + 3, which the config starts as a webServer of its own.
 *
 * The figures it shows are made up: Claude 5-hour 31%, weekly 58%, weekly · Opus 17% (the stub
 * server); Codex 5-hour 42%, weekly 12% (the rollout); Gemini's groups as `stub-agy.mjs` answers.
 *
 * POSIX only, like the suites' config: the stubs are shell scripts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_MIN_VERSION } from '../../../lib/claude-cli.js';
import { createStubAgy } from '../helpers/stub-agy.js';
import type { PeersDirs } from './peers-isolation.js';
import { USAGE_HOME_ENV } from './usage-home-env.js';

const ARCHITECT_STUB = path.resolve(import.meta.dirname, '../helpers/architect-stub.mjs');
export const USAGE_STUB_SERVER = path.resolve(import.meta.dirname, '../helpers/stub-claude-usage-server.mjs');

const LIVE_TOWER_PORT = 4100;
const HOUR = 60 * 60 * 1000;

const CLAUDE_ACCOUNT = 'acct-made-up-claude-0001';
const CODEX_ACCOUNT = 'acct-made-up-codex-0001';

export interface UsageTower {
  port: number;
  url: string;
  dirs: PeersDirs;
  /** The fixture home, for `CODEV_TOWER_USAGE_HOME`. */
  usageHome: string;
  /** The stub `claude` and `codex`, for `CODEV_TOWER_HARNESS_PATH`. */
  harnessPath: string;
  /** The stub agy's directory (its runnable is `agy` in it). */
  agyDir: string;
  /** The stub usage server's port, and the URL Tower calls on it. */
  stubPort: number;
  usageUrl: string;
}

/** The third Tower of the run whose directories are `runDirs`, beside the main Tower on `mainPort`. */
export function usageTower(runDirs: PeersDirs, mainPort: number): UsageTower {
  const port = mainPort + 2;
  const stubPort = mainPort + 3;
  for (const p of [port, stubPort]) {
    if (p > 65535 || p === LIVE_TOWER_PORT) {
      throw new Error(`The Site Manager suites' usage Tower and its stub run on TOWER_TEST_PORT + 2 and + 3, which may not be ${p}`);
    }
  }
  const root = path.join(path.dirname(runDirs.agentFarm), 'usage-tower');
  return {
    port,
    url: `http://localhost:${port}`,
    dirs: { agentFarm: path.join(root, 'agent-farm'), socket: path.join(root, 'socket'), home: path.join(root, 'home') },
    usageHome: path.join(root, 'usage-home'),
    harnessPath: path.join(root, 'harness-bin'),
    agyDir: path.join(root, 'agy'),
    stubPort,
    usageUrl: `http://127.0.0.1:${stubPort}/api/oauth/usage`,
  };
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function writeScript(file: string, lines: string[]): void {
  fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o755 });
}

/** Its directories, stubs and fixture home. Before it starts; once per run. */
export function prepareUsageTower(tower: UsageTower): void {
  for (const dir of [...Object.values(tower.dirs), tower.harnessPath]) fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();

  // The harness checks' stubs. `which` is how the checks look a CLI up on the stub PATH.
  const which = ['/usr/bin/which', '/bin/which'].find((p) => fs.existsSync(p));
  if (!which) throw new Error('no which on this host');
  fs.symlinkSync(which, path.join(tower.harnessPath, 'which'));
  writeScript(path.join(tower.harnessPath, 'claude'), [
    '#!/bin/sh',
    'case "$1" in',
    // The check refuses a claude older than the review lane's floor.
    `  --version) echo "${CLAUDE_MIN_VERSION} (Claude Code)" ;;`,
    `  auth) echo '${JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' })}' ;;`,
    'esac',
  ]);
  writeScript(path.join(tower.harnessPath, 'codex'), [
    '#!/bin/sh',
    'case "$1" in',
    '  --version) echo "codex-cli 0.1.0" ;;',
    '  login) echo "Logged in using ChatGPT" ;;',
    'esac',
  ]);
  const agy = createStubAgy(tower.agyDir);

  // The fixture home: Claude's credential and account, Codex's rollout and sign-in, agy's verdict.
  const home = tower.usageHome;
  writeJson(path.join(home, '.claude', '.credentials.json'), {
    claudeAiOauth: { accessToken: 'made-up-token-for-the-stub-server', expiresAt: now + 30 * 24 * HOUR, subscriptionType: 'max', accountUuid: CLAUDE_ACCOUNT },
  });
  writeJson(path.join(home, '.claude.json'), { oauthAccount: { accountUuid: CLAUDE_ACCOUNT, emailAddress: 'owner@example.com' } });
  writeJson(path.join(home, '.codex', 'auth.json'), { auth_mode: 'chatgpt', tokens: { account_id: CODEX_ACCOUNT } });
  const rollout = path.join(home, '.codex', 'sessions', '2026', '12', '05', 'rollout-made-up.jsonl');
  fs.mkdirSync(path.dirname(rollout), { recursive: true });
  const seconds = (ms: number) => Math.floor(ms / 1000);
  fs.writeFileSync(rollout, [
    { timestamp: new Date(now - HOUR).toISOString(), type: 'session_meta', payload: { creator_account_id: CODEX_ACCOUNT } },
    {
      timestamp: new Date(now - 30 * 60_000).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          limit_id: 'codex',
          primary: { used_percent: 42, window_minutes: 300, resets_at: seconds(now + 3 * HOUR) },
          secondary: { used_percent: 12, window_minutes: 10080, resets_at: seconds(now + 100 * HOUR) },
          plan_type: 'pro',
        },
      },
    },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');
  writeJson(path.join(home, '.cache', 'codev', 'agy-auth.json'), { state: 'auth', checkedAt: now - 2 * HOUR, agyBinPath: agy.bin, agyAuthMtime: null });
}

/** Its webServer environment. */
export function usageTowerEnv(tower: UsageTower): Record<string, string> {
  return {
    CODEV_AGENT_FARM_DIR: tower.dirs.agentFarm,
    SHELLPER_SOCKET_DIR: tower.dirs.socket,
    HOME: tower.dirs.home,
    CODEV_TOWER_KEY: '',
    CODEV_TOWER_SITE_MANAGER: 'off',
    TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
    CODEV_TEST_ISOLATION: '1',
    CODEV_TOWER_HARNESS_PATH: tower.harnessPath,
    CODEV_CLAUDE_BIN: path.join(tower.harnessPath, 'claude'),
    CODEV_AGY_BIN: path.join(tower.agyDir, 'agy'),
    [USAGE_HOME_ENV]: tower.usageHome,
    CODEV_TOWER_CLAUDE_USAGE_URL: tower.usageUrl,
  };
}
