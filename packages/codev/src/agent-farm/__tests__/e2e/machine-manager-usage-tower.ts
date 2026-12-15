/**
 * The Machine Manager page suites' third Tower (Spec 2093, plan phase 3): one whose usage read finds
 * made-up quota, so a test sees the Overview's Harnesses block filled, on a real Tower.
 *
 * - It runs on TOWER_TEST_PORT + 2, in directories of its own inside the run folder, as the
 *   off-Tower does (`machine-manager-off-tower.ts`), so the run's teardown removes them.
 * - `CODEV_TEST_ISOLATION=1`: its harness checks run only the stub `claude` and `codex` on
 *   `CODEV_TOWER_HARNESS_PATH`, and agy only as `CODEV_AGY_BIN` names it, a stub. (Not
 *   `NODE_ENV=test`, which would switch its database to `test.db`.)
 * - `CODEV_TOWER_USAGE_HOME` is a fixture home: a made-up Claude credential and account
 *   (owner@example.com), a Codex rollout and sign-in, and a signed-in agy verdict for the stub.
 * - `CODEV_TOWER_CLAUDE_USAGE_URL` is the stub usage server (`stub-claude-usage-server.mjs`) on
 *   TOWER_TEST_PORT + 3, which the config starts as a webServer of its own.
 *
 * The figures it reads are made up: Claude 5-hour 31%, weekly 58%, weekly · Opus 17% (the stub
 * server); Codex 5-hour 42%, weekly 12% (the rollout); Gemini's groups as `stub-agy.mjs` answers.
 * The page shows no 5-hour window of any harness (#2364, #2374).
 *
 * Its `global.db` is made before it starts, as a fresh install makes it, holding made-up counts of
 * the owner's input (plan phase 4): 24 min on a workspace it no longer knows (`RETIRED_WORKSPACE`,
 * shown under its last segment), 6 min in no workspace, and a record that began 8 h ago.
 *
 * Its fixture home also holds made-up session records (plan phase 5), which its session-token
 * reader reads at start: a Claude transcript and a Codex rollout in a scratch workspace made here,
 * before it starts (`usageWorkspace`; the test launches it, so the tokens land on its row), and a
 * Claude transcript in a directory in no workspace. The figures are in `USAGE_TOKENS`.
 *
 * POSIX only, like the suites' config: the stubs are shell scripts.
 */

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CLAUDE_MIN_VERSION } from '../../../lib/claude-cli.js';
import { GLOBAL_CURRENT_VERSION } from '../../db/migrations.js';
import { GLOBAL_SCHEMA } from '../../db/schema.js';
import { USAGE_BLOCK_MS, blockStartOf } from '../../lib/usage-window.js';
import { createStubAgy } from '../helpers/stub-agy.js';
import type { PeersDirs } from './peers-isolation.js';
import { makeWorkspaces, removeWorkspaces, type Workspaces } from './machine-manager-page.js';
import { USAGE_HOME_ENV } from './usage-home-env.js';

const ARCHITECT_STUB = path.resolve(import.meta.dirname, '../helpers/architect-stub.mjs');
export const USAGE_STUB_SERVER = path.resolve(import.meta.dirname, '../helpers/stub-claude-usage-server.mjs');

const LIVE_TOWER_PORT = 4100;
const HOUR = 60 * 60 * 1000;

/** A made-up workspace path the usage Tower has input counts for, and does not know. */
export const RETIRED_WORKSPACE = '/scratch/spec-2093/retired-api';

/** A made-up directory in no workspace, where a made-up Claude session ran. */
const ELSEWHERE = '/scratch/spec-2093/notes';

/**
 * The made-up tokens in its session records, as the Overview words them: the scratch workspace's
 * Claude 2.4M input · 15M cached · 1M output and Codex 600K · 900K · 200K; 400K in no workspace.
 */
export const USAGE_TOKENS = { workspace: '20.1M', elsewhere: '400K', all: '20.5M' };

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
  /** Where the scratch workspace its session records name is recorded (`usageWorkspace`). */
  workspaceRecord: string;
}

/** The third Tower of the run whose directories are `runDirs`, beside the main Tower on `mainPort`. */
export function usageTower(runDirs: PeersDirs, mainPort: number): UsageTower {
  const port = mainPort + 2;
  const stubPort = mainPort + 3;
  for (const p of [port, stubPort]) {
    if (p > 65535 || p === LIVE_TOWER_PORT) {
      throw new Error(`The Machine Manager suites' usage Tower and its stub run on TOWER_TEST_PORT + 2 and + 3, which may not be ${p}`);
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
    workspaceRecord: path.join(root, 'workspace.json'),
  };
}

/** The scratch workspace its session records name, made before it started; null before it is made. */
export function usageWorkspace(tower: UsageTower): Workspaces | null {
  if (!fs.existsSync(tower.workspaceRecord)) return null;
  return JSON.parse(fs.readFileSync(tower.workspaceRecord, 'utf-8')) as Workspaces;
}

/** Remove the scratch workspace, once it is stopped (the test does; the run's teardown again). */
export function removeUsageWorkspace(tower: UsageTower): void {
  removeWorkspaces(usageWorkspace(tower) ?? undefined);
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function writeScript(file: string, lines: string[]): void {
  fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o755 });
}

/**
 * A `claude` the harness check reads as installed and signed in, and nothing else: it answers
 * `--version` and `auth status` only. The suites' Towers pin their claude check to it
 * (`CODEV_CLAUDE_BIN`), so no check runs the machine's own claude, and the sign-in gate (Spec 2104
 * S1) starts their Machine Manager whatever that claude would say under a scratch home.
 */
export function writeSignedInClaudeStub(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeScript(file, [
    '#!/bin/sh',
    'case "$1" in',
    // The check refuses a claude older than the review lane's floor.
    `  --version) echo "${CLAUDE_MIN_VERSION} (Claude Code)" ;;`,
    `  auth) echo '${JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', planTier: 'max_20x' })}' ;;`,
    'esac',
  ]);
}

/** Its directories, stubs and fixture home. Before it starts; once per run. */
export function prepareUsageTower(tower: UsageTower): void {
  for (const dir of [...Object.values(tower.dirs), tower.harnessPath]) fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();

  // The harness checks' stubs. `which` is how the checks look a CLI up on the stub PATH.
  const which = ['/usr/bin/which', '/bin/which'].find((p) => fs.existsSync(p));
  if (!which) throw new Error('no which on this host');
  fs.symlinkSync(which, path.join(tower.harnessPath, 'which'));
  writeSignedInClaudeStub(path.join(tower.harnessPath, 'claude'));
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
    claudeAiOauth: {
      accessToken: 'made-up-token-for-the-stub-server', expiresAt: now + 30 * 24 * HOUR,
      subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x', accountUuid: CLAUDE_ACCOUNT,
    },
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

  const workspace = makeWorkspaces('spec-2093-usage', ['spec2093-usage']);
  writeJson(tower.workspaceRecord, workspace);
  writeSessionRecords(home, workspace.paths[0], now);

  seedOwnerInput(tower.dirs.agentFarm, now);
}

/** A session record, last written at `modifiedAt`, as the harness would have left it. */
function writeLines(file: string, lines: unknown[], modifiedAt: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  fs.utimesSync(file, new Date(modifiedAt), new Date(modifiedAt));
}

/** A Claude transcript's assistant line, with its message's usage. */
function assistantLine(at: number, cwd: string, id: string, usage: Record<string, number>): unknown {
  return { type: 'assistant', timestamp: new Date(at).toISOString(), cwd, sessionId: 'session-made-up', message: { id, role: 'assistant', usage } };
}

/**
 * Made-up session records (plan phase 5): in the scratch workspace, a Claude transcript whose two
 * messages (one over two lines, counted once) make 2.4M input, 15M cached and 1M output, and a Codex
 * rollout that grew by 600K input, 900K cached and 200K output from a baseline before the window; in
 * a directory in no workspace, a Claude transcript of 300K input and 100K output.
 */
function writeSessionRecords(home: string, workspace: string, now: number): void {
  const projects = path.join(home, '.claude', 'projects');
  writeLines(path.join(projects, '-scratch-spec2093-usage', 'session-made-up-0001.jsonl'), [
    { type: 'user', timestamp: new Date(now - 2 * HOUR).toISOString(), cwd: workspace, message: { role: 'user', content: 'a made-up request' } },
    assistantLine(now - 2 * HOUR, workspace, 'msg_made_up_0001', { input_tokens: 100_000, cache_creation_input_tokens: 1_500_000, cache_read_input_tokens: 10_000_000, output_tokens: 600_000 }),
    assistantLine(now - 2 * HOUR, workspace, 'msg_made_up_0001', { input_tokens: 100_000, cache_creation_input_tokens: 1_500_000, cache_read_input_tokens: 10_000_000, output_tokens: 600_000 }),
    assistantLine(now - HOUR, workspace, 'msg_made_up_0002', { input_tokens: 300_000, cache_creation_input_tokens: 500_000, cache_read_input_tokens: 5_000_000, output_tokens: 400_000 }),
  ], now - HOUR);
  writeLines(path.join(projects, '-scratch-spec-2093-notes', 'session-made-up-0002.jsonl'), [
    assistantLine(now - 4 * HOUR, ELSEWHERE, 'msg_made_up_0003', { input_tokens: 300_000, output_tokens: 100_000 }),
  ], now - 4 * HOUR);

  // Codex files a rollout by the day its session began, in local time.
  const began = new Date(now - 30 * HOUR);
  const day = [began.getFullYear(), began.getMonth() + 1, began.getDate()].map((n) => String(n).padStart(2, '0'));
  const total = (input: number, cached: number, output: number) => ({
    type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } } },
  });
  writeLines(path.join(home, '.codex', 'sessions', ...day, 'rollout-made-up-0002.jsonl'), [
    { timestamp: began.toISOString(), type: 'session_meta', payload: { cwd: workspace } },
    // Before the window: the baseline.
    { timestamp: new Date(now - 26 * HOUR).toISOString(), ...total(500_000, 100_000, 50_000) },
    { timestamp: new Date(now - 3 * HOUR).toISOString(), ...total(1_400_000, 600_000, 150_000) },
    { timestamp: new Date(now - 90 * 60_000).toISOString(), ...total(2_000_000, 1_000_000, 250_000) },
  ], now - 90 * 60_000);
}

/**
 * The Tower's `global.db`, made as a fresh install makes it (the schema, every migration marked),
 * with made-up counts of the owner's input. Under `NODE_ENV=test` the Tower would open `test.db`
 * instead, so that is refused rather than seeded where it is never read.
 */
function seedOwnerInput(agentFarm: string, now: number): void {
  if (process.env.NODE_ENV === 'test') {
    throw new Error("The usage Tower's global.db is seeded, but under NODE_ENV=test the Tower opens test.db: run Playwright without it");
  }
  const db = new Database(path.join(agentFarm, 'global.db'));
  try {
    db.exec(GLOBAL_SCHEMA);
    for (let v = 1; v <= GLOBAL_CURRENT_VERSION; v++) db.prepare('INSERT OR IGNORE INTO _migrations (version) VALUES (?)').run(v);
    const insert = db.prepare('INSERT INTO owner_input_blocks (block_start, workspace_path, inputs) VALUES (?, ?, ?)');
    // The record began 8 h ago: a coverage row.
    insert.run(blockStartOf(now - 8 * HOUR), null, 0);
    // Three blocks 3 h ago, with a one-block gap the method fills: four blocks, 24 min.
    const retired = blockStartOf(now - 3 * HOUR);
    for (const [offset, inputs] of [[0, 3], [1, 1], [3, 2]]) insert.run(retired + offset * USAGE_BLOCK_MS, RETIRED_WORKSPACE, inputs);
    // One block 5 h ago in no workspace: 6 min.
    insert.run(blockStartOf(now - 5 * HOUR), null, 4);
  } finally {
    db.close();
  }
}

/** Its webServer environment. */
export function usageTowerEnv(tower: UsageTower): Record<string, string> {
  return {
    CODEV_AGENT_FARM_DIR: tower.dirs.agentFarm,
    SHELLPER_SOCKET_DIR: tower.dirs.socket,
    HOME: tower.dirs.home,
    CODEV_TOWER_KEY: '',
    CODEV_TOWER_MACHINE_MANAGER: 'off',
    TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
    CODEV_TEST_ISOLATION: '1',
    CODEV_TOWER_HARNESS_PATH: tower.harnessPath,
    CODEV_CLAUDE_BIN: path.join(tower.harnessPath, 'claude'),
    CODEV_AGY_BIN: path.join(tower.agyDir, 'agy'),
    [USAGE_HOME_ENV]: tower.usageHome,
    CODEV_TOWER_CLAUDE_USAGE_URL: tower.usageUrl,
  };
}
