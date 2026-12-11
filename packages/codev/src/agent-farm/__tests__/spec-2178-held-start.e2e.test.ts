/**
 * Spec 2178 (R2, R5), on a scratch Tower whose claude is signed out: an architect started on a
 * profile is held for sign-in, and what was chosen for it outlives a Tower restart and an edit of
 * the profile.
 *
 * The sign-in check runs a stub `claude` (`CODEV_CLAUDE_BIN`) that reports what the test sets; the
 * profile's program is the claude stand-in (`helpers/agent-stand-in.mjs`, by absolute path), and
 * `main`'s default is the architect stub. Tower and the CLI get the guarded `PATH`, so no real
 * agent program is run.
 *
 * - `main`: `workspace start --profile`, held; the profile edited; Tower restarted; signed in; an
 *   ordinary `workspace start` runs the command as it was chosen.
 * - A sibling with no row before: `add-architect --profile`, held; Tower restarted; a second start
 *   holds it again; signed in, the gate's own re-check starts it, and the message sent to it
 *   meanwhile is delivered.
 * - `afx status`, `afx workspace list` and what the pages read say what each waits for.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MachineAgentsReport, OverviewData } from '@cluesmith/codev-types';
import type { TowerWorkspaceStatus } from '@cluesmith/codev-sdk/tower-client';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { assertGuardedPath, installAgentStandIns, type AgentStandIns, type StandInRun } from './helpers/agent-stand-in.js';
import { createStubClaude, STUB_LOGGED_IN_STATUS, STUB_LOGGED_OUT_STATUS, type StubClaude } from '../../__tests__/helpers/stub-claude.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AFX = path.resolve(HERE, '../../../bin/afx.js');
const ARCHITECT_STUB = path.join(HERE, 'helpers', 'architect-stub.mjs');
const HELD = 'held until claude is signed in, on profile chosen';
const WAITS = 'not started yet, on profile chosen: run `afx workspace start`';
/** The gate re-checks a held harness every 30 s. */
const RECHECK_WAIT_MS = 75_000;

interface CliResult {
  code: number;
  output: string;
  stdout: string;
}

describe.skipIf(process.platform === 'win32')('Spec 2178 — a start on a profile held for sign-in, on a scratch Tower', () => {
  let tower: TestTower;
  let standIns: AgentStandIns;
  let claude: StubClaude;
  let workspace: string;

  function setSignedIn(signedIn: boolean): void {
    const file = path.join(claude.dir, 'config.json');
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    config.authStatus = signedIn
      ? { stdout: `${JSON.stringify(STUB_LOGGED_IN_STATUS)}\n` }
      : { stdout: `${JSON.stringify(STUB_LOGGED_OUT_STATUS)}\n`, exitCode: 1 };
    fs.writeFileSync(file, JSON.stringify(config));
  }

  /** The profile's words after the program; the config names it `chosen`. */
  function writeProfile(...words: string[]): void {
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({
      shell: { architectHarness: 'claude' },
      profiles: { chosen: { command: [standIns.bin('claude'), ...words], harness: 'claude' } },
    }));
  }

  function afx(...args: string[]): Promise<CliResult> {
    return new Promise((resolve) => {
      execFile(process.execPath, [AFX, ...args], {
        cwd: workspace,
        env: {
          PATH: standIns.path,
          HOME: tower.home,
          TMPDIR: os.tmpdir(),
          NODE_ENV: 'test',
          AF_TEST_DB: `test-${tower.port}.db`,
          CODEV_AGENT_FARM_DIR: tower.agentFarmDir,
          CODEV_TOWER_PORT: String(tower.port),
          FORCE_COLOR: '0',
        },
        timeout: 90_000,
      }, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        resolve({ code, output: `${stdout}${stderr}`, stdout });
      });
    });
  }

  async function ok(...args: string[]): Promise<string> {
    const result = await afx(...args);
    expect(result.code, `afx ${args.join(' ')}: ${result.output}`).toBe(0);
    return result.output;
  }

  const workspaceStatus = () => tower.json<TowerWorkspaceStatus>(`/api/workspaces/${encodeWorkspacePath(workspace)}/status`);
  const running = async () => (await workspaceStatus()).terminals.filter((t) => t.type === 'architect').map((t) => t.architectName);
  const heldNow = async () => (await workspaceStatus()).heldForSignIn?.map((h) => h.agent);
  const notStarted = async () => (await workspaceStatus()).architectsNotStarted;
  /** What the dashboard's and VS Code's overview, and the machine page's agents, list: who runs, and who has yet to start. */
  async function expectPages(architects: string[], waiting: Array<{ name: string; words: string }> | undefined): Promise<void> {
    const overview = await tower.json<OverviewData>(`/api/overview?workspace=${encodeURIComponent(workspace)}`);
    expect([overview.architects.map((a) => a.name), overview.architectsNotStarted]).toEqual([architects, waiting]);
    // The machine's read is built once a second at most.
    await new Promise((r) => setTimeout(r, 1_500));
    const agents = (await tower.json<MachineAgentsReport>('/api/machine/agents')).workspaces.find((w) => w.path === workspace)!;
    expect([agents.architects.map((a) => a.name), agents.architectsNotStarted]).toEqual([architects, waiting]);
  }

  /** Architect `name`'s launches of the stand-in (not a version or sign-in check). */
  const runsOf = (name: string): StandInRun[] => standIns.runs().filter((r) => r.architect === name && r.argv.includes('--model'));
  const modelOf = (run: StandInRun) => run.argv[run.argv.indexOf('--model') + 1];

  beforeAll(async () => {
    standIns = installAgentStandIns();
    assertGuardedPath(standIns);
    claude = createStubClaude();
    setSignedIn(false);
    const testBase = path.join(os.homedir(), '.agent-farm', 'test-workspaces');
    fs.mkdirSync(testBase, { recursive: true });
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(testBase, 'codev-2178-held-')));
    fs.mkdirSync(path.join(workspace, 'codev'));
    fs.writeFileSync(path.join(workspace, 'codev', '.keep'), '');
    fs.mkdirSync(path.join(workspace, '.codev'));
    execFileSync('git', ['init', '-q'], { cwd: workspace, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
    writeProfile('--model', 'first');
    tower = await TestTower.create({
      PATH: standIns.path,
      CODEV_TOWER_HARNESS_PATH: standIns.path,
      CODEV_CLAUDE_BIN: claude.bin,
      TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
    });
    await tower.start();
  }, 120_000);

  afterAll(async () => {
    if (tower?.handle && workspace) {
      await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(workspace)}/deactivate`, { method: 'POST' }).catch(() => undefined);
    }
    await tower?.destroy();
    claude?.cleanup();
    for (const dir of [standIns?.dir, workspace]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('main: held, the profile edited, Tower restarted, signed in: `afx workspace start` runs what was chosen', async () => {
    const start = await ok('workspace', 'start', '--no-browser', '--profile', 'chosen');
    expect(start).toContain("Architect 'main' not started: not signed in");
    const status = await ok('status');
    expect(status).toMatch(new RegExp(`main\\s+${HELD}\\n(\\[info\\])?\\s+↳ not signed in: run \`claude auth login\``));
    expect(JSON.parse((await afx('status', '--json')).stdout).architects).toEqual([
      expect.objectContaining({ name: 'main', profile: 'chosen', notStarted: HELD }),
    ]);

    writeProfile('--model', 'edited');
    await tower.restart();
    expect(await heldNow()).toEqual([]);
    expect(await running()).toEqual([]);
    expect(await ok('status')).toContain(`main  ${WAITS}`);

    setSignedIn(true);
    await tower.restart();
    const again = await ok('workspace', 'start', '--no-browser');
    expect(again).not.toContain('not started');
    await tower.waitUntil(() => runsOf('main').length > 0, 30_000, 'main to launch on the profile');
    expect(runsOf('main').map(modelOf)).toEqual(['first']);
    expect(await running()).toEqual(['main']);
    expect(await notStarted()).toEqual([]);
    expect(await ok('status')).not.toContain('Architects not started:');
  }, 240_000);

  it('a sibling: held, Tower restarted, held again by an ordinary start, signed in: it starts on what was chosen and gets its message', async () => {
    setSignedIn(false);
    await tower.restart();
    await tower.waitUntil(async () => (await running()).includes('main'), 30_000, 'Tower to reconnect main');
    writeProfile('--model', 'second');
    const add = await ok('workspace', 'add-architect', '--name', 'review', '--profile', 'chosen');
    expect(add).toContain("Architect 'review' not started: not signed in");
    expect(add).toContain('after a Tower restart, run `afx workspace start`');
    expect(await ok('workspace', 'list')).toMatch(new RegExp(`architect:review\\s+${HELD}\\n`));
    expect(await ok('status')).toContain(`review  ${HELD}`);
    await expectPages(['main'], [{ name: 'review', words: HELD }]);
    const token = `held-e2e-${crypto.randomUUID()}`;
    expect(await ok('send', 'architect:review', token)).not.toContain('not found');

    writeProfile('--model', 'edited');
    await tower.restart();
    await tower.waitUntil(async () => (await running()).includes('main'), 30_000, 'Tower to reconnect main again');
    expect(await ok('workspace', 'list')).toMatch(new RegExp(`architect:review\\s+${WAITS}\\n`));

    // An ordinary start, still signed out: held again, its row kept though it has no conversation.
    await ok('workspace', 'start', '--no-browser');
    expect(await heldNow()).toEqual(['review']);
    expect(await ok('workspace', 'list')).toMatch(new RegExp(`architect:review\\s+${HELD}\\n`));
    expect(runsOf('review')).toEqual([]);

    setSignedIn(true);
    await tower.waitUntil(() => runsOf('review').length > 0, RECHECK_WAIT_MS, 'the gate to start review once signed in');
    expect(runsOf('review').map(modelOf)).toEqual(['second']);
    expect(await running()).toEqual(['main', 'review']);
    expect(await ok('workspace', 'list')).toMatch(/architect:review\s+live\n/);
    await expectPages(['main', 'review'], undefined);
    await tower.waitUntil(
      () => standIns.inputs().some((i) => i.architect === 'review' && i.text.includes(token)),
      60_000,
      'the message sent while it was held to reach review',
    );
  }, 360_000);
});
