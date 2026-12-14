/**
 * Spec 2041 (plan phase 3): the Machine Manager's session, against real test Towers running the
 * stub harness (`helpers/machine-manager-stub.mjs`, given as CODEV_TOWER_MACHINE_MANAGER_COMMAND).
 *
 * - Test 1: a fresh Tower starts one Machine Manager in machine scope, in its home, with its role.
 * - Test 2: a Tower restart reconnects the same shellper and process, starts no second one, and
 *   the husk preview shows nothing; in the test Tower and in the two-Tower harness.
 * - Test 3: when the harness exits Tower restarts it, resuming the stored conversation; a crash
 *   loop falls back to a fresh conversation; a clean exit reruns it fresh.
 * - Test 4 (configured-off half): a persisted live Machine Manager is stopped, its row removed and
 *   its identity record kept, and none is started.
 * - Test 5: a missing or retired harness leaves Tower serving, with the reason logged.
 * - Test 6 (Tower half) and the acceptance checks, live and again after a restart: nothing about
 *   it is workspace-shaped (`/api/terminals`, `/api/workspaces`, `/api/status`, the address book
 *   `afx workspace list` prints, the deactivate route's known-workspace lookup, `known_workspaces`,
 *   the tunnel's terminal metadata).
 *
 * Every Tower here is a throwaway test Tower on its own port, agent-farm directory, socket
 * directory and HOME; none is the live one.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { AddressBookResponse } from '@cluesmith/codev-types';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { startTwoTowers } from './helpers/two-towers.js';
import { ROLE_SOURCE, STUB_COMMAND, TestTower, alive, readRuns, waitUntil } from './helpers/machine-manager-test-tower.js';
import { formatAddressBook } from '../commands/workspace-list.js';
import { agentSettingsPath } from '../utils/lifecycle-reporter.js';

/** Test 6's Tower half and the acceptance checks: nothing about the Machine Manager is a workspace. */
async function expectNothingWorkspaceShaped(tower: TestTower, terminalId: string): Promise<void> {
  const home = tower.machineManagerHome;

  const terminals = await tower.json<{ terminals: Array<{ id: string }> }>('/api/terminals');
  expect(terminals.terminals.map((t) => t.id)).not.toContain(terminalId);

  // No workspace was ever opened on this Tower, so every workspace listing is empty.
  const workspaces = await tower.json<{ workspaces: Array<{ path: string }> }>('/api/workspaces');
  expect(workspaces.workspaces).toEqual([]);
  const status = await tower.json<{ instances: Array<{ workspacePath: string }> }>('/api/status');
  expect(status.instances).toEqual([]);

  // The address book lists every known_workspaces row, and every workspaceTerminals key holding
  // an open terminal, unfiltered: a Machine Manager registered as a workspace (by its home or an
  // empty key) would be here. It is what `afx workspace list` prints.
  const book = await tower.json<AddressBookResponse>('/api/address-book');
  expect(book.workspaces).toEqual([]);
  expect(formatAddressBook(book).join('\n')).not.toContain(home);

  // getAllKnownWorkspacePaths(), unfiltered, decides whether a workspace can be deactivated.
  const deactivate = await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(home)}/deactivate`, { method: 'POST' });
  expect(deactivate.status).toBe(404);

  expect(tower.query('SELECT workspace_path FROM known_workspaces')).toEqual([]);
  expect(tower.query("SELECT COUNT(*) AS n FROM terminal_sessions WHERE workspace_path = ''")).toEqual([{ n: 0 }]);
}

// ---------------------------------------------------------------------------
// Tests 1, 2, 3, 4 and 6 on one test Tower
// ---------------------------------------------------------------------------

describe.skipIf(process.platform === 'win32')('Spec 2041 — the Machine Manager session on a test Tower', () => {
  let tower: TestTower;
  let terminalId = '';
  let shellperPid = 0;
  let firstSessionId = '';
  /**
   * Spec 2245: the lifecycle reporter's arguments, installed in this Tower's agent-farm directory.
   * Issue #2274: the Machine Manager's own settings file, named for its identity and this Tower's port.
   */
  const reporter = () => ['--settings', agentSettingsPath({ kind: 'machine-manager', towerPort: tower.port }, path.join(tower.agentFarmDir, 'hooks'))];

  beforeAll(async () => {
    tower = await TestTower.create();
    await tower.start();
  }, 60_000);

  afterAll(async () => {
    await tower?.destroy();
  }, 60_000);

  it('test 1: one Machine Manager in machine scope, in its home, with its role file', async () => {
    await tower.waitUntil(() => tower.machineManagerRows().length > 0 && tower.runs().length > 0, 30_000, 'the Machine Manager to start');
    const role = fs.readFileSync(ROLE_SOURCE, 'utf8');

    const rows = tower.machineManagerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspace_path: null, type: 'machine-manager', role_id: null, cwd: tower.machineManagerHome, label: 'Machine Manager' });
    expect(tower.query('SELECT COUNT(*) AS n FROM terminal_sessions WHERE workspace_path IS NULL')).toEqual([{ n: 1 }]);
    terminalId = rows[0].id;
    shellperPid = rows[0].shellper_pid!;
    expect(alive(shellperPid)).toBe(true);

    expect(fs.statSync(tower.machineManagerHome).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(tower.machineManagerHome, '.machine-manager-role.md'), 'utf8')).toBe(role);

    const runs = tower.runs();
    expect(runs).toHaveLength(1);
    const [run] = runs;
    expect(fs.realpathSync(run.cwd)).toBe(tower.machineManagerHome);
    expect(run).toMatchObject({ machineManager: '1', architect: null, towerPort: String(tower.port) });
    // A fresh claude launch: a pinned conversation id, the role, and (Spec 2245) the lifecycle
    // reporter Tower installed in its own agent-farm directory.
    expect(run.args).toEqual(['--session-id', expect.any(String), '--append-system-prompt', role, ...reporter()]);
    firstSessionId = run.args[1];
    expect(tower.identity()).toEqual({ session_id: firstSessionId, harness: 'claude' });
    // Logged by the readiness watch once the harness's screen reads ready, after the session starts
    // (#2069): waited for, not read at once.
    await tower.waitUntil(() => tower.log().includes('Machine Manager running'), 20_000, "the Machine Manager's 'running' line");
  }, 60_000);

  it('test 6 and acceptance: nothing about the live Machine Manager is workspace-shaped', async () => {
    await expectNothingWorkspaceShaped(tower, terminalId);
  }, 30_000);

  it('test 2: a Tower restart reconnects the same shellper and process, starts none, and shows no husk', async () => {
    const stubPid = tower.runs()[0].pid;
    await tower.restart();

    const rows = tower.machineManagerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: terminalId, shellper_pid: shellperPid, workspace_path: null });
    expect(alive(shellperPid)).toBe(true);
    expect(alive(stubPid)).toBe(true);
    expect(tower.log()).toContain(`Reconnected the Machine Manager → ${terminalId}`);

    // Nothing started a second one, then or a moment later (Tower's own start runs after boot).
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(tower.runs()).toHaveLength(1);
    expect(tower.machineManagerRows()).toHaveLength(1);

    const husks = await tower.json<{ candidates: Array<{ pid: number }>; graceMs: number }>('/api/shellpers/husks');
    expect(husks.graceMs).toBe(0);
    expect(husks.candidates).toEqual([]);

    await expectNothingWorkspaceShaped(tower, terminalId);
  }, 60_000);

  it('test 3: an exit is restarted resuming the conversation; a crash loop falls back fresh; a clean exit reruns fresh', async () => {
    const role = fs.readFileSync(ROLE_SOURCE, 'utf8');

    // A crash: the reconnected session reruns the harness on the stored conversation.
    tower.command('crash');
    await tower.waitUntil(() => tower.runs().length === 2, 20_000, 'the harness to be restarted after a crash');
    expect(tower.runs()[1].args).toEqual(['--resume', firstSessionId, ...reporter()]);
    expect(tower.identity()?.session_id).toBe(firstSessionId);

    // A crash loop: every resume fails at once, so the guard swaps to a fresh conversation.
    fs.writeFileSync(path.join(tower.machineManagerHome, 'stub-mode'), 'crash-resume');
    tower.command('crash');
    await tower.waitUntil(
      () => tower.runs().slice(2).some((run) => run.args[0] === '--session-id'),
      45_000,
      'the crash-loop fallback to start a fresh conversation',
    );
    const runs = tower.runs();
    const freshIndex = runs.findIndex((run, i) => i >= 2 && run.args[0] === '--session-id');
    for (const run of runs.slice(2, freshIndex)) expect(run.args).toEqual(['--resume', firstSessionId, ...reporter()]);
    expect(freshIndex - 2).toBeLessThanOrEqual(3);
    const fallback = runs[freshIndex];
    expect(fallback.args).toEqual(['--session-id', expect.any(String), '--append-system-prompt', role, ...reporter()]);
    const fallbackId = fallback.args[1];
    expect(fallbackId).not.toBe(firstSessionId);
    await tower.waitUntil(() => tower.identity()?.session_id === fallbackId, 5_000, 'the fallback conversation to be recorded');
    fs.rmSync(path.join(tower.machineManagerHome, 'stub-mode'));

    // A clean exit (the person quit it): rerun fresh, with the role and a new conversation.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const before = tower.runs().length;
    tower.command('exit');
    await tower.waitUntil(() => tower.runs().length === before + 1, 20_000, 'the harness to be rerun after a clean exit');
    const rerun = tower.runs()[before];
    expect(rerun.args).toEqual(['--session-id', expect.any(String), '--append-system-prompt', role, ...reporter()]);
    expect(rerun.args[1]).not.toBe(fallbackId);
    expect(tower.identity()?.session_id).toBe(rerun.args[1]);

    // Still the one Machine Manager, on the same terminal and shellper.
    expect(tower.machineManagerRows()).toMatchObject([{ id: terminalId, shellper_pid: shellperPid }]);
  }, 120_000);

  it('test 4: configured off, a persisted live Machine Manager is stopped, its row removed and its identity kept', async () => {
    expect(shellperPid, 'test 1 recorded the Machine Manager shellper').toBeGreaterThan(0);
    const identity = tower.identity();
    const runsBefore = tower.runs().length;
    await tower.stop();
    fs.mkdirSync(path.join(tower.home, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(tower.home, '.codev', 'config.json'), JSON.stringify({ machineManager: { enabled: false } }));
    await tower.start();

    expect(tower.machineManagerRows()).toEqual([]);
    await tower.waitUntil(() => !alive(shellperPid), 10_000, 'the Machine Manager shellper to end');
    expect(tower.identity()).toEqual(identity);
    expect(tower.log()).toContain('Machine Manager off: turned off in ~/.codev/config.json');

    // And none is started.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(tower.runs()).toHaveLength(runsBefore);
    expect(tower.machineManagerRows()).toEqual([]);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Test 5: a missing or retired harness
// ---------------------------------------------------------------------------

describe.skipIf(process.platform === 'win32')('Spec 2041 — a Machine Manager that cannot start', () => {
  for (const [what, command, reason] of [
    ['missing', 'codev-no-such-harness-2041', /Machine Manager failed: its command "codev-no-such-harness-2041" was not found on PATH/],
    ['retired', 'gemini', /Machine Manager failed: .*retired/i],
  ] as const) {
    it(`test 5: a ${what} harness leaves Tower serving, with the reason`, async () => {
      const tower = await TestTower.create({ CODEV_TOWER_MACHINE_MANAGER_COMMAND: command });
      try {
        await tower.start();
        await tower.waitUntil(() => /Machine Manager failed/.test(tower.log()), 15_000, 'the Machine Manager to fail');
        expect(tower.log()).toMatch(reason);
        expect((await fetch(`${tower.base}/health`)).status).toBe(200);
        await tower.json('/api/status');
        expect(tower.machineManagerRows()).toEqual([]);
        expect(tower.runs()).toEqual([]);
      } finally {
        await tower.destroy();
      }
    }, 60_000);
  }
});

// ---------------------------------------------------------------------------
// Test 2 in the two-Tower harness, and the tunnel's terminal metadata
// ---------------------------------------------------------------------------

describe.skipIf(process.platform === 'win32')('Spec 2041 — the Machine Manager in the two-Tower harness', () => {
  it('test 2: a restart of Tower a reconnects its Machine Manager; the tunnel metadata never lists it', async () => {
    const towers = await startTwoTowers({ machineManager: { a: STUB_COMMAND } });
    try {
      const { a, b } = towers;
      const home = path.join(a.agentFarmDir, 'site-manager');
      const rowsOf = (dbPath: string): MachineManagerRow[] => {
        const db = new Database(dbPath, { readonly: true, fileMustExist: true });
        try {
          return db.prepare("SELECT * FROM terminal_sessions WHERE type = 'machine-manager'").all() as MachineManagerRow[];
        } finally {
          db.close();
        }
      };
      await waitUntil(() => rowsOf(a.dbPath).length === 1 && readRuns(home).length === 1, 30_000, "Tower a's Machine Manager to start");
      const [before] = rowsOf(a.dbPath);
      const stubPid = readRuns(home)[0].pid;

      await a.restart();
      await a.waitForTunnel();

      expect(rowsOf(a.dbPath)).toMatchObject([{ id: before.id, shellper_pid: before.shellper_pid, workspace_path: null }]);
      expect(alive(before.shellper_pid!)).toBe(true);
      expect(alive(stubPid)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(readRuns(home)).toHaveLength(1);
      const husks = (await (await a.fetch('/api/shellpers/husks')).json()) as { candidates: Array<{ pid: number }> };
      expect(husks.candidates.map((c) => c.pid)).not.toContain(before.shellper_pid);

      // Tunnel init gathers its metadata after the reconcile reconnected the Machine Manager.
      const metadata = await towers.relay.tunnelRequest(a.towerId, { path: '/__tower/metadata' });
      expect(metadata.status).toBe(200);
      const body = JSON.parse(metadata.body.toString('utf8')) as {
        workspaces: Array<{ path: string }>;
        terminals: Array<{ id: string; workspacePath: string }>;
      };
      expect(body.terminals.map((t) => t.id)).not.toContain(before.id);
      expect(body.workspaces.map((w) => w.path)).not.toContain(home);

      // Tower b runs none: the harness keeps it off unless asked.
      expect(rowsOf(b.dbPath)).toEqual([]);
    } finally {
      const report = await towers.stop();
      expect(report.processes).toEqual([]);
      expect(report.shellpers).toEqual([]);
    }
  }, 120_000);
});
