/**
 * Spec 2104 S1–S2 (#2102), on a scratch Tower: its harness checks run a stub `claude` CLI
 * (`CODEV_TOWER_HARNESS_PATH`, `CODEV_CLAUDE_BIN`) that reports signed out, then signed in. The
 * Machine Manager is the stub harness (`machine-manager-stub.mjs`), and so is every architect
 * (`TOWER_ARCHITECT_CMD`); no real harness runs, and the Tower, its HOME, its database and the
 * workspace are throwaways.
 *
 * - Signed out: neither the Machine Manager nor the architect is started, and `afx workspace start`,
 *   `afx status` (and `--json`), `afx manager status`, `afx machine` and `GET /api/machine` each say
 *   `not signed in` with `claude auth login`.
 * - Held starts are kept in Tower's memory only. After a restart the Machine Manager goes through the
 *   gate again at boot (held signed out, started signed in), and the held workspace is not started
 *   until `afx workspace start` runs again.
 *
 * The 30 s re-check and the start within 60 s of the sign-in are `spec-2104-sign-in-gate.test.ts`
 * (fake timers).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MachineManagerState, MachineStatus } from '@cluesmith/codev-types';
import type { TowerWorkspaceStatus } from '@cluesmith/codev-sdk/tower-client';
import { TestTower, STUB_COMMAND } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { createStubClaude, STUB_LOGGED_IN_STATUS, STUB_LOGGED_OUT_STATUS, type StubClaude } from '../../__tests__/helpers/stub-claude.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AFX = path.resolve(HERE, '../../../bin/afx.js');
const WORDS = 'not signed in: run `claude auth login` on this machine, and Tower starts it within a minute';

interface CliResult {
  code: number;
  output: string;
  stdout: string;
}

describe.skipIf(process.platform === 'win32')('Spec 2104 S1–S2 — a scratch Tower whose claude is signed out', () => {
  let tower: TestTower;
  let stubs: string;
  let claude: StubClaude;
  let workspace: string;
  let towerTmp: string;

  /** The stub's `auth status` from now on: the CLI prints the status and exits 1 when signed out. */
  function setSignedIn(signedIn: boolean): void {
    const file = path.join(claude.dir, 'config.json');
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    config.authStatus = signedIn
      ? { stdout: `${JSON.stringify(STUB_LOGGED_IN_STATUS)}\n` }
      : { stdout: `${JSON.stringify(STUB_LOGGED_OUT_STATUS)}\n`, exitCode: 1 };
    fs.writeFileSync(file, JSON.stringify(config));
  }

  /** The built `afx` in the workspace, against this Tower only. */
  function afx(...args: string[]): Promise<CliResult> {
    return new Promise((resolve) => {
      execFile(process.execPath, [AFX, ...args], {
        cwd: workspace,
        env: {
          ...(process.env as Record<string, string>),
          HOME: tower.home,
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

  const machineManager = () => tower.json<MachineManagerState>('/api/machine-manager');
  const workspaceStatus = () => tower.json<TowerWorkspaceStatus>(`/api/workspaces/${encodeWorkspacePath(workspace)}/status`);
  const architectTerminals = async () => (await workspaceStatus()).terminals.filter((t) => t.type === 'architect');

  async function waitForMachineManager(states: MachineManagerState['state'][], what: string): Promise<MachineManagerState> {
    await tower.waitUntil(async () => states.includes((await machineManager()).state), 30_000, what);
    return machineManager();
  }

  beforeAll(async () => {
    stubs = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2104-stubs-')));
    const which = ['/usr/bin/which', '/bin/which'].find((p) => fs.existsSync(p));
    if (!which) throw new Error('no which on this host');
    fs.symlinkSync(which, path.join(stubs, 'which'));
    claude = createStubClaude();
    setSignedIn(false);

    workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2104-ws-')));
    fs.mkdirSync(path.join(workspace, 'codev'));
    fs.writeFileSync(path.join(workspace, 'codev', '.keep'), '');
    execFileSync('git', ['init', '-q'], { cwd: workspace, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });

    // Tower lists no workspace inside its temp directory (`isTempDirectory`), and the status route
    // and `afx status` read that listing. A person's workspace is never there; this one is, so the
    // scratch Tower gets a temp directory of its own instead.
    towerTmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2104-tower-tmp-')));
    tower = await TestTower.create({
      TMPDIR: towerTmp,
      CODEV_TOWER_HARNESS_PATH: stubs,
      CODEV_CLAUDE_BIN: claude.bin,
      // The architects are the stub harness too; Tower detects no harness from the command, so they
      // run, and are checked, as claude.
      TOWER_ARCHITECT_CMD: STUB_COMMAND,
    });
    await tower.start();
  }, 90_000);

  afterAll(async () => {
    if (tower?.handle) {
      // The architect's shellper outlives Tower, as every agent's does: stop the workspace first.
      await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(workspace)}/deactivate`, { method: 'POST' }).catch(() => undefined);
    }
    await tower?.destroy();
    claude?.cleanup();
    for (const dir of [stubs, workspace, towerTmp]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('S1: neither the Machine Manager nor the architect starts, and every surface says `not signed in` with `claude auth login`', async () => {
    const sm = await waitForMachineManager(['not-signed-in'], 'the Machine Manager to be held for sign-in');
    expect(sm).toMatchObject({ state: 'not-signed-in', harness: 'claude', reason: WORDS, terminalId: null });
    expect(tower.machineManagerRows()).toEqual([]);

    const machine = await tower.json<MachineStatus>('/api/machine');
    expect(machine.machineManager).toMatchObject({ state: 'not-signed-in', reason: WORDS });

    const start = await afx('workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);
    expect(start.output).toContain(`Architect 'main' not started: ${WORDS}.`);
    expect(start.output).toContain('after a Tower restart, run `afx workspace start` again');
    expect(start.output).toContain('Workspace activated; its architects start once signed in.');
    expect(await architectTerminals()).toEqual([]);
    expect((await workspaceStatus()).heldForSignIn).toEqual([
      { agent: 'main', harness: 'claude', signInCommand: 'claude auth login', words: WORDS },
    ]);

    const status = await afx('status');
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain('Architects not started:');
    expect(status.output).toMatch(new RegExp(`main\\s+${WORDS.replace(/[.*+?^${}()|[\]\\`]/g, '\\$&')}`));
    expect(status.output).toContain(`Machine Manager`);
    expect(status.output).toContain('not signed in (claude)');

    const json = await afx('status', '--json');
    expect(json.code, json.output).toBe(0);
    const payload = JSON.parse(json.stdout);
    expect(payload.heldForSignIn).toEqual([{ agent: 'main', harness: 'claude', signInCommand: 'claude auth login', words: WORDS }]);
    expect(payload.machineManager).toMatchObject({ state: 'not-signed-in', reason: WORDS });

    const manager = await afx('manager', 'status');
    expect(manager.code, manager.output).toBe(0);
    expect(manager.output).toContain('not signed in (claude)');
    expect(manager.output).toContain(WORDS);

    const machineCli = await afx('machine');
    expect(machineCli.code, machineCli.output).toBe(0);
    expect(machineCli.output).toContain(`Machine Manager: not signed in (claude) (${WORDS})`);

    // Adding an architect while the workspace's own are held says why it cannot.
    const add = await afx('workspace', 'add-architect', '--name', 'second');
    expect(add.code).toBe(1);
    expect(add.output).toContain(`has not started its architects: ${WORDS}`);
  }, 120_000);

  it('S2, after a restart still signed out: the Machine Manager is held again at boot; the workspace waits for `afx workspace start`', async () => {
    await tower.restart();
    await waitForMachineManager(['not-signed-in'], 'the Machine Manager to be held again at boot');
    // The held start was in the old Tower's memory only: nothing is held, and nothing started.
    expect((await workspaceStatus()).heldForSignIn).toEqual([]);
    expect(await architectTerminals()).toEqual([]);

    const start = await afx('workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);
    expect(start.output).toContain(`Architect 'main' not started: ${WORDS}.`);
  }, 120_000);

  it('S2, after a restart signed in: the Machine Manager starts at boot; the workspace is not started until `afx workspace start`', async () => {
    setSignedIn(true);
    await tower.restart();
    const sm = await waitForMachineManager(['starting', 'running', 'not-ready'], 'the Machine Manager to start at boot');
    expect(sm.terminalId).not.toBeNull();
    expect(tower.machineManagerRows()).toHaveLength(1);

    expect(await architectTerminals()).toEqual([]);
    expect((await workspaceStatus()).heldForSignIn).toEqual([]);

    const start = await afx('workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);
    expect(start.output).not.toContain('not started');
    expect(start.output).toContain('Agent Farm started!');
    expect((await architectTerminals()).map((t) => t.architectName)).toEqual(['main']);
  }, 120_000);
});
