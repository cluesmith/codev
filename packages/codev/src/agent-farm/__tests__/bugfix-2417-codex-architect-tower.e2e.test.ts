/**
 * Issue #2417, on a scratch Tower: a Codex architect that Tower starts carries the key that turns
 * off Codex's update question, where the probe says Codex takes it.
 *
 * A test Tower inherits the runner's `VITEST`, and under a test runner nothing is probed, so this
 * Tower is started with `VITEST` and `CODEV_TEST_ISOLATION` cleared: it probes as a real Tower
 * does. It still has its own port, state, sockets and HOME, keeps `NODE_ENV=test` (its usage
 * readers stay off), runs no Machine Manager, and gets the guarded `PATH`: every lookup of agy,
 * codex and claude lands on a stand-in (`helpers/agent-stand-in.mjs`), and no real agent program
 * is run. `main` runs the architect stub; `studio` is added on a profile whose program is the
 * stand-in codex, named by absolute path. The stand-in codex answers `features list` with exit 0,
 * so the probe says yes.
 *
 * - `afx workspace add-architect --name studio --profile codex`: Tower probes the stand-in once,
 *   in the workspace, then launches it with the profile's words, the key, and codex's role flag.
 * - After a Tower restart `studio` is reconnected, not started again, and probed once more: the
 *   new Tower process keeps no answer, and the reconnect bakes the crash relaunch's arguments from
 *   the architect's record (`buildArchitectReconnectRestartOptions`), which reads the launch words.
 * - That relaunch, after a crash, carries the key in the same place, with no further probe.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TowerWorkspaceStatus } from '@cluesmith/codev-sdk/tower-client';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { assertGuardedPath, installAgentStandIns, type AgentStandIns, type StandInRun } from './helpers/agent-stand-in.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AFX = path.resolve(HERE, '../../../bin/afx.js');
const ARCHITECT_STUB = path.join(HERE, 'helpers', 'architect-stub.mjs');
/** Flags Tower hands a Claude architect; none may reach codex. */
const CLAUDE_FLAGS = ['--session-id', '--resume', '--append-system-prompt', '--dangerously-skip-permissions'];
/** A clean exit or crash within this long of a launch counts as a failed launch (FAST_CLEAN_EXIT_MS). */
const PAST_FAST_EXIT_MS = 2_500;
/** The words that turn off Codex's update question. */
const UPDATE_CHECK_OFF = ['-c', 'check_for_update_on_startup=false'];
/** Codev's update-check probe of a program named codex: the program alone, the key, `features list`. */
const PROBE_ARGV = [...UPDATE_CHECK_OFF, 'features', 'list'];

interface CliResult {
  code: number;
  output: string;
}

describe.skipIf(process.platform === 'win32')('Issue #2417 — a Codex architect Tower starts, on a scratch Tower that probes', () => {
  let tower: TestTower;
  let standIns: AgentStandIns;
  let workspace: string;

  const codexProfile = () => ({ command: [standIns.bin('codex'), '-m', 'm3'], harness: 'codex', for: ['architect'] });

  /** The built `afx` in the workspace, against this Tower only, on the guarded PATH. */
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
        resolve({ code, output: `${stdout}${stderr}` });
      });
    });
  }

  const workspaceStatus = () => tower.json<TowerWorkspaceStatus>(`/api/workspaces/${encodeWorkspacePath(workspace)}/status`);

  /** `studio`'s launches so far: the stand-in runs in its terminal (Tower's own checks run outside it). */
  const studioRuns = (): StandInRun[] => standIns.runs().filter((r) => r.architect === 'studio');
  /** The update-check probes run in the workspace so far. */
  const probes = (): StandInRun[] => standIns.runs().filter((r) => r.cwd === workspace && isUpdateCheckProbe(r));

  /** What `studio` is handed every time: the profile's words, then the key, then codex's role flag. */
  const expectedArgv = () => [
    '-m', 'm3',
    ...UPDATE_CHECK_OFF,
    '-c', `model_instructions_file=${path.join(workspace, '.architect-role.md')}`,
  ];

  async function expectStudioLaunch(n: number, what: string): Promise<StandInRun> {
    await tower.waitUntil(() => studioRuns().length >= n, 30_000, what);
    const run = studioRuns()[n - 1];
    expect(run.name).toBe('codex');
    expect(run.argv).toEqual(expectedArgv());
    for (const flag of CLAUDE_FLAGS) expect(run.argv).not.toContain(flag);
    return run;
  }

  beforeAll(async () => {
    standIns = installAgentStandIns();
    // Before anything runs: no lookup through the guarded PATH may reach a real agent program.
    assertGuardedPath(standIns);

    // Tower lists no workspace under a temp directory, so it goes where the other e2e workspaces go.
    const testBase = path.join(os.homedir(), '.agent-farm', 'test-workspaces');
    fs.mkdirSync(testBase, { recursive: true });
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(testBase, 'codev-2417-ws-')));
    fs.mkdirSync(path.join(workspace, 'codev'));
    fs.writeFileSync(path.join(workspace, 'codev', '.keep'), '');
    fs.mkdirSync(path.join(workspace, '.codev'));
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ profiles: { codex: codexProfile() } }));

    tower = await TestTower.create({
      PATH: standIns.path,
      // The sign-in checks look their CLIs up here: they reach only the stand-ins, which refuse.
      CODEV_TOWER_HARNESS_PATH: standIns.path,
      TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
      CODEV_TOWER_MACHINE_MANAGER: 'off',
      // Probe as a real Tower does: not under a test runner.
      VITEST: '',
      CODEV_TEST_ISOLATION: '',
    });
    await tower.start();
  }, 120_000);

  afterAll(async () => {
    if (tower?.handle && workspace) {
      // An architect's shellper outlives Tower: stop the workspace first.
      await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(workspace)}/deactivate`, { method: 'POST' }).catch(() => undefined);
    }
    await tower?.destroy();
    // A failed run must not leave a stand-in or its shellper behind: one SIGTERM each.
    if (standIns) for (const pid of processesNaming(standIns.dir)) killOnce(pid);
    for (const dir of [standIns?.dir, workspace]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('add-architect --profile codex: Tower probes the stand-in codex once, then launches it with the key after the profile\'s words', async () => {
    const start = await afx('workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);
    const add = await afx('workspace', 'add-architect', '--name', 'studio', '--profile', 'codex');
    expect(add.code, add.output).toBe(0);

    const run = await expectStudioLaunch(1, 'studio to launch on the codex profile');
    const [probe, ...moreProbes] = probes();
    expect(moreProbes, 'one probe for one Tower process').toEqual([]);
    expect(probe).toMatchObject({ name: 'codex', argv: PROBE_ARGV });
    // Run by Tower itself, not in an architect's terminal (Tower's own name for it is empty).
    expect(probe.architect || null).toBeNull();
    const runs = standIns.runs();
    expect(runs.findIndex((r) => r.pid === probe.pid), 'the probe before the launch').toBeLessThan(runs.findIndex((r) => r.pid === run.pid));
    expect(isAlive(probe.pid), 'the probe has answered and exited').toBe(false);

    const commandLine = execFileSync('ps', ['-o', 'command=', '-p', String(run.pid)], { encoding: 'utf8' }).trim();
    expect(commandLine).toContain(`agent-stand-in.mjs ${standIns.dir} codex ${expectedArgv().join(' ')}`);
    // The record keeps the command as written, without the key.
    const row = tower.query<{ profile: string | null; harness: string | null; command: string | null }>(
      'SELECT profile, harness, command FROM architect WHERE workspace_path = ? AND id = ?', workspace, 'studio',
    )[0];
    expect(row).toMatchObject({ profile: 'codex', harness: 'codex' });
    expect(row.command ?? '').not.toContain('check_for_update_on_startup');
  }, 120_000);

  it('after a Tower restart studio is reconnected, not started again, and probed once more by the new Tower', async () => {
    const [running] = studioRuns();
    expect(isAlive(running.pid), 'studio runs before the restart').toBe(true);
    await tower.restart();
    await tower.waitUntil(
      async () => (await workspaceStatus()).terminals.some((t) => t.type === 'architect' && t.architectName === 'studio'),
      30_000,
      'Tower to reconnect studio',
    );
    expect(isAlive(running.pid)).toBe(true);
    expect(studioRuns(), 'reconnected, not started again').toHaveLength(1);
    // The new process keeps no answer; the reconnect bakes the crash relaunch's words, so it asks once.
    await tower.waitUntil(() => probes().length >= 2, 15_000, 'the reconnect to probe');
    expect(probes().map((r) => r.argv)).toEqual([PROBE_ARGV, PROBE_ARGV]);
  }, 180_000);

  it('a crash after the restart relaunches studio with the key in the same place, and no further probe', async () => {
    const [running] = studioRuns();
    await new Promise((r) => setTimeout(r, PAST_FAST_EXIT_MS));
    standIns.command('studio', '/crash');
    await tower.waitUntil(() => !isAlive(running.pid), 15_000, `studio (pid ${running.pid}) to crash`);

    await expectStudioLaunch(2, 'studio to be relaunched after its crash');
    expect(probes(), 'the answer the reconnect got is kept').toHaveLength(2);
  }, 120_000);
});

/** A stand-in run that is Codev's update-check probe, not an agent's launch. */
function isUpdateCheckProbe(run: StandInRun): boolean {
  return run.name === 'codex' && run.argv.length === PROBE_ARGV.length && run.argv.every((word, i) => word === PROBE_ARGV[i]);
}

/** The processes whose command line names `dir`: the stand-ins run from it, and their shellpers. */
function processesNaming(dir: string): number[] {
  const table = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return table.split('\n')
    .filter((line) => line.includes(dir))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
    .filter((pid) => Number.isInteger(pid) && pid !== process.pid);
}

function killOnce(pid: number): void {
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
