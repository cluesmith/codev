/**
 * Spec 2041 (plan phase 4): the Machine Manager's lifecycle on a real test Tower, driven over
 * HTTP and through the built `afx manager` CLI.
 *
 * The harness is the stub (`helpers/machine-manager-stub.mjs`), launched under a command named
 * `claude` so the render gate reads its screen with claude's profile, as it would a real
 * claude's. Its screens (`helpers/machine-manager-stub-screens.mjs`) stand in for a folder-trust
 * prompt, a ready prompt and a screen the classifier cannot read. The grace period is shortened
 * to {@link GRACE_MS} for the test.
 *
 * - Test 4, start-when-off half: configured off, Tower leaves it off; `afx manager start` starts
 *   it for this session and leaves the config as it was.
 * - The contract: `/api/machine-manager` and `/api/status`'s `machineManager` carry exactly
 *   `MachineManagerState`'s fields.
 * - Test 4a: a folder-trust screen past the grace period is *not ready*, with one notification
 *   and the remedy in `afx manager status`; answered, it is running. A slow boot that reaches
 *   its prompt inside the grace period raises nothing. A screen the classifier cannot read is
 *   running with readiness not known and the reason, and raises nothing.
 * - Test 4b: start, stop and restart are idempotent; concurrent starts leave one Machine Manager;
 *   the CLI exits non-zero when Tower is down or a start fails.
 * - A Tower restart reconnects it and reads its readiness again.
 *
 * `afx status` has no `--port`: run from this test, outside any Tower terminal, it would ask the
 * Tower on 4100, the live one, so its Machine Manager line is tested in-process
 * (`spec-2041-status-machine-manager.test.ts`), never here.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MachineManagerActionResponse, MachineManagerState } from '@cluesmith/codev-types';
import { TestTower, claudeNamedStub, alive } from './helpers/machine-manager-test-tower.js';
import { loadNodePty } from '../../terminal/node-pty-loader.js';
import { freeLoopbackPorts } from './helpers/two-towers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AFX = path.resolve(HERE, '../../../bin/afx.js');
/** The grace period this Tower gives a launch to reach its ready prompt. */
const GRACE_MS = 6_000;

// Spec 2104 (F1) added `firstRunScreen`.
const STATE_FIELDS = ['address', 'firstRunScreen', 'harness', 'readinessKnown', 'reason', 'signInNotChecked', 'since', 'state', 'terminalId'];

interface CliResult {
  code: number;
  /** stdout and stderr together: the logger writes errors to stderr. */
  output: string;
  stdout: string;
}

/** The built `afx`'s environment, isolated from the person's machine. */
function cliEnv(tower: TestTower): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    HOME: tower.home,
    NODE_ENV: 'test',
    AF_TEST_DB: `test-${tower.port}.db`,
    CODEV_AGENT_FARM_DIR: tower.agentFarmDir,
    FORCE_COLOR: '0',
  };
}

/** Run the built `afx` with these arguments. */
function runAfx(tower: TestTower, args: string[]): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(process.execPath, [AFX, ...args], {
      cwd: tower.home,
      env: cliEnv(tower),
      timeout: 90_000,
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
      resolve({ code, output: `${stdout}${stderr}`, stdout });
    });
  });
}

/** The notifications Tower broadcasts over `/api/events`, collected as they come. */
class EventLog {
  readonly events: Array<{ type: string; title?: string; body?: string }> = [];
  private controller: AbortController | null = null;

  async open(base: string): Promise<void> {
    this.close();
    const controller = new AbortController();
    this.controller = controller;
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          buffered += decoder.decode(value, { stream: true });
          let end: number;
          while ((end = buffered.indexOf('\n\n')) !== -1) {
            const frame = buffered.slice(0, end);
            buffered = buffered.slice(end + 2);
            for (const line of frame.split('\n')) {
              if (line.startsWith('data: ')) this.events.push(JSON.parse(line.slice('data: '.length)));
            }
          }
        }
      } catch {
        // Closed: aborted by the test, or the Tower stopped.
      }
    })();
  }

  close(): void {
    this.controller?.abort();
    this.controller = null;
  }

  notReady(): Array<{ type: string; title?: string; body?: string }> {
    return this.events.filter((e) => e.type === 'machine-manager-not-ready');
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(process.platform === 'win32')('Spec 2041 — the Machine Manager lifecycle on a test Tower', () => {
  let tower: TestTower;
  let binDir = '';
  let configPath = '';
  const events = new EventLog();

  const state = () => tower.json<MachineManagerState>('/api/machine-manager');
  const afx = (...args: string[]) => runAfx(tower, [...args, '-p', String(tower.port)]);
  const configOff = JSON.stringify({ machineManager: { enabled: false } });

  async function waitForState(check: (mm: MachineManagerState) => boolean, timeoutMs: number, what: string): Promise<MachineManagerState> {
    await tower.waitUntil(async () => check(await state()), timeoutMs, what);
    return state();
  }

  beforeAll(async () => {
    binDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-mm-bin-')));
    const claude = claudeNamedStub(binDir);
    if (/\s/.test(claude)) throw new Error(`the Machine Manager command may not contain whitespace: ${claude}`);
    tower = await TestTower.create({
      CODEV_TOWER_MACHINE_MANAGER_COMMAND: claude,
      CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS: String(GRACE_MS),
    });
    tower.bootScreen('trust');
    configPath = path.join(tower.home, '.codev', 'config.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, configOff);
    await tower.start();
    await events.open(tower.base);
  }, 60_000);

  afterAll(async () => {
    events.close();
    await tower?.destroy();
    if (binDir) fs.rmSync(binDir, { recursive: true, force: true });
  }, 60_000);

  it('test 4: configured off, Tower leaves it off; `afx manager start` starts it for the session, config unchanged', async () => {
    // Tower decides once boot is over, which can be just after /api/status first answers.
    const off = await waitForState((mm) => mm.state !== 'stopped', 15_000, "Tower's own start to decide");
    expect(off).toMatchObject({ state: 'off', terminalId: null, harness: null, address: 'manager' });
    expect(off.reason).toContain('machineManager.enabled: false');
    expect(tower.machineManagerRows()).toEqual([]);

    const status = await afx('manager', 'status');
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain('Machine Manager');
    expect(status.output).toContain('off');

    const start = await afx('manager', 'start');
    expect(start.code, start.output).toBe(0);
    expect(start.output).toContain('Machine Manager started: starting (claude)');
    // Its folder-trust screen: the CLI says how to answer one.
    expect(start.output).toContain('afx manager attach');

    const rows = tower.machineManagerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspace_path: null, type: 'machine-manager' });
    await tower.waitUntil(() => tower.runs().length === 1, 10_000, 'the started harness to run');
    expect(fs.readFileSync(configPath, 'utf8')).toBe(configOff);
  }, 60_000);

  it('the contract: /api/machine-manager and /api/status carry exactly the state fields, and agree', async () => {
    const mm = await state();
    const status = await tower.json<{ machineManager: MachineManagerState }>('/api/status');
    expect(Object.keys(mm).sort()).toEqual(STATE_FIELDS);
    expect(Object.keys(status.machineManager).sort()).toEqual(STATE_FIELDS);
    expect(status.machineManager).toEqual(mm);

    const json = await afx('manager', 'status', '--json');
    expect(json.code, json.output).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual(await state());
  }, 30_000);

  it('test 4a: a folder-trust screen past the grace period is not ready, with one notification and the remedy; answered, it is running', async () => {
    const starting = await state();
    expect(starting).toMatchObject({ state: 'starting', readinessKnown: true, reason: null });

    const notReady = await waitForState((mm) => mm.state === 'not-ready', GRACE_MS + 15_000, 'the Machine Manager to be not ready');
    expect(notReady).toMatchObject({ readinessKnown: true, harness: 'claude', terminalId: starting.terminalId });
    expect(notReady.reason).toContain('afx manager attach');
    await tower.waitUntil(() => events.notReady().length > 0, 5_000, 'the not-ready notification');
    expect(events.notReady()).toEqual([
      expect.objectContaining({ type: 'machine-manager-not-ready', title: 'Machine Manager not ready', body: notReady.reason }),
    ]);

    const status = await afx('manager', 'status');
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain('not ready (claude)');
    expect(status.output).toContain('afx manager attach');

    // It stays not ready past another reading: no second notification.
    await sleep(5_500);
    expect((await state()).state).toBe('not-ready');
    expect(events.notReady()).toHaveLength(1);

    // The person answers the prompt.
    tower.command('screen:ready');
    const running = await waitForState((mm) => mm.state === 'running', 15_000, 'the answered Machine Manager to be running');
    expect(running).toMatchObject({ readinessKnown: true, reason: null, terminalId: starting.terminalId });
    expect(events.notReady()).toHaveLength(1);
  }, 60_000);

  it('test 4a: a slow boot that reaches its prompt inside the grace period raises no notification', async () => {
    const before = events.notReady().length;
    const restart = await tower.post<MachineManagerActionResponse>('/api/machine-manager/restart');
    expect(restart).toMatchObject({ action: 'restart', changed: true, machineManager: { state: 'starting' } });

    await sleep(GRACE_MS / 2);
    expect((await state()).state).toBe('starting');
    tower.command('screen:ready');
    await waitForState((mm) => mm.state === 'running', 10_000, 'the slow boot to reach its prompt');

    await sleep(GRACE_MS / 2 + 2_000);
    expect(await state()).toMatchObject({ state: 'running', readinessKnown: true });
    expect(events.notReady()).toHaveLength(before);
  }, 60_000);

  it('test 4a: a screen the classifier cannot read is running, readiness not known, with the reason, and raises nothing', async () => {
    const before = events.notReady().length;
    tower.bootScreen('unreadable');
    const restart = await tower.post<MachineManagerActionResponse>('/api/machine-manager/restart');
    expect(restart.machineManager.state).toBe('starting');

    const unknown = await waitForState((mm) => mm.state === 'running', GRACE_MS + 15_000, 'the unreadable Machine Manager to settle');
    expect(unknown).toMatchObject({ readinessKnown: false, harness: 'claude' });
    expect(unknown.reason).toContain('readiness cannot be read for this harness');
    expect(unknown.reason).toContain('no-region-end');

    const status = await afx('manager', 'status');
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain('running (claude; readiness not known)');
    expect(status.output).toContain('no-region-end');

    await sleep(5_500);
    expect(events.notReady()).toHaveLength(before);
    tower.bootScreen('ready');
  }, 60_000);

  it('test 4b: start, stop and restart are idempotent; concurrent starts leave one Machine Manager', async () => {
    // Start on a live one changes nothing.
    const again = await afx('manager', 'start');
    expect(again.code, again.output).toBe(0);
    expect(again.output).toContain('Machine Manager is already live');
    expect(tower.machineManagerRows()).toHaveLength(1);

    // Stop, then stop again.
    const identity = tower.identity();
    const shellperPid = tower.machineManagerRows()[0].shellper_pid!;
    const stop = await afx('manager', 'stop');
    expect(stop.code, stop.output).toBe(0);
    expect(stop.output).toContain('Machine Manager stopped');
    expect(tower.machineManagerRows()).toEqual([]);
    await tower.waitUntil(() => !alive(shellperPid), 10_000, 'the stopped Machine Manager shellper to end');
    expect(tower.identity()).toEqual(identity);
    expect(await state()).toMatchObject({ state: 'stopped', terminalId: null });

    const stopAgain = await afx('manager', 'stop');
    expect(stopAgain.code, stopAgain.output).toBe(0);
    expect(stopAgain.output).toContain('Machine Manager was not running');

    // Attach with nothing to attach to says how to start it.
    const attach = await afx('manager', 'attach');
    expect(attach.code).toBe(1);
    expect(attach.output).toContain('the Machine Manager has no terminal');
    expect(attach.output).toContain('afx manager start');

    // Two people's starts over HTTP and one from the CLI, at once: one Machine Manager.
    const runsBefore = tower.runs().length;
    const [a, b, cli] = await Promise.all([
      tower.post<MachineManagerActionResponse>('/api/machine-manager/start'),
      tower.post<MachineManagerActionResponse>('/api/machine-manager/start'),
      afx('manager', 'start'),
    ]);
    expect(cli.code, cli.output).toBe(0);
    const startedByHttp = [a, b].filter((r) => r.changed).length;
    const startedByCli = cli.output.includes('Machine Manager started') ? 1 : 0;
    expect(startedByHttp + startedByCli).toBe(1);
    expect(tower.machineManagerRows()).toHaveLength(1);
    await tower.waitUntil(() => tower.runs().length === runsBefore + 1, 10_000, 'the started harness to run');
    await sleep(1_000);
    expect(tower.runs()).toHaveLength(runsBefore + 1);

    // Restart: a new terminal, still one.
    const first = tower.machineManagerRows()[0].id;
    const restart = await afx('manager', 'restart');
    expect(restart.code, restart.output).toBe(0);
    expect(restart.output).toContain('Machine Manager restarted');
    const rows = tower.machineManagerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(first);
    await waitForState((mm) => mm.state === 'running' && mm.terminalId === rows[0].id, 15_000, 'the restarted Machine Manager to be running');
  }, 90_000);

  it('`afx manager attach` from a 120x36 terminal resizes through Tower, so Tower\'s terminal follows', async () => {
    // Measured with real claude: a PTY resized behind Tower's 80x24 mirror reads
    // busy:no-region-end from its next turn on, and the render gate holds mail.
    const { terminalId } = await state();
    const size = async () => {
      const info = await tower.json<{ cols: number; rows: number }>(`/api/terminals/${terminalId}`);
      return `${info.cols}x${info.rows}`;
    };
    expect(await size()).toBe('80x24');

    const attach = loadNodePty().spawn(process.execPath, [AFX, 'manager', 'attach', '-p', String(tower.port)], {
      name: 'xterm-256color', cols: 120, rows: 36, cwd: tower.home, env: cliEnv(tower),
    });
    let output = '';
    let exited = false;
    attach.onData((data) => { output += data; });
    attach.onExit(() => { exited = true; });
    try {
      await tower.waitUntil(async () => (await size()) === '120x36', 15_000, "Tower's terminal to follow the attach's size");
      expect(output).toContain('Attached to shellper');
      expect(output).not.toContain('refused');
      expect(output).not.toContain('Tower is not running');
    } finally {
      // Ctrl-\ is the attach client's own detach key; it never reaches the harness.
      attach.write('\x1c');
      await tower.waitUntil(() => exited, 10_000, 'the attach client to detach').catch(() => attach.kill());
    }
    expect(output).toContain('Detached.');
    expect(await state()).toMatchObject({ state: 'running', terminalId });
  }, 60_000);

  it('a Tower restart reconnects it and reads its readiness again', async () => {
    fs.rmSync(configPath);
    const before = await state();
    expect(before.state).toBe('running');
    await tower.restart();
    await events.open(tower.base);

    const after = await waitForState((mm) => mm.state === 'running', 15_000, 'the reconnected Machine Manager to be running');
    expect(after).toMatchObject({ terminalId: before.terminalId, readinessKnown: true, reason: null });
    expect(tower.log()).toContain(`Reconnected the Machine Manager → ${before.terminalId}`);
  }, 60_000);

  it('with Tower not running, `afx manager attach` attaches to the recorded session and resizes it directly, saying so', async () => {
    const before = await state();
    expect(before.state).toBe('running');
    // The Machine Manager's shellper outlives Tower, as every agent's does.
    await tower.stop();
    const attach = loadNodePty().spawn(process.execPath, [AFX, 'manager', 'attach', '-p', String(tower.port)], {
      name: 'xterm-256color', cols: 80, rows: 24, cwd: tower.home, env: cliEnv(tower),
    });
    let output = '';
    let exited = false;
    attach.onData((data) => { output += data; });
    attach.onExit(() => { exited = true; });
    try {
      await tower.waitUntil(() => output.includes('Attached to shellper'), 15_000, 'the attach client to attach with Tower down');
      expect(output).toContain("Tower is not running, so this terminal attaches to the Machine Manager's recorded session directly");
      attach.resize(100, 30);
      await tower.waitUntil(
        () => output.includes('Tower is not running, so this terminal resized the session directly'),
        10_000,
        'the resize to go straight to the shellper',
      );
    } finally {
      attach.write('\x1c');
      await tower.waitUntil(() => exited, 10_000, 'the attach client to detach').catch(() => attach.kill());
      await tower.start();
      await events.open(tower.base);
    }
    expect(output).toContain('Detached.');
    await waitForState((mm) => mm.state === 'running' && mm.terminalId === before.terminalId, 15_000, 'the reconnected Machine Manager to be running');
  }, 90_000);

  it('a harness its shellper relaunches is watched again: stopped at a trust prompt, it is not ready, with its own notification', async () => {
    const before = await waitForState((mm) => mm.state === 'running' && mm.readinessKnown, 15_000, 'a running Machine Manager');
    const notified = events.notReady().length;
    const runs = tower.runs().length;
    tower.bootScreen('trust');
    try {
      // The harness crashes; its shellper relaunches it, and the new run stops at a trust prompt.
      tower.command('crash');
      await tower.waitUntil(() => tower.runs().length > runs, 15_000, 'the shellper to relaunch the harness');
      const notReady = await waitForState((mm) => mm.state === 'not-ready', GRACE_MS + 15_000, 'the relaunched Machine Manager to be not ready');
      expect(notReady).toMatchObject({ terminalId: before.terminalId, readinessKnown: true });
      await tower.waitUntil(() => events.notReady().length > notified, 5_000, "the relaunch's not-ready notification");
      expect(events.notReady()).toHaveLength(notified + 1);

      tower.command('screen:ready');
      const running = await waitForState((mm) => mm.state === 'running', 15_000, 'the answered Machine Manager to be running');
      expect(running).toMatchObject({ terminalId: before.terminalId, readinessKnown: true, reason: null });
      expect(tower.log()).toContain("The Machine Manager's harness is being relaunched; watching for its ready prompt again");
    } finally {
      tower.bootScreen('ready');
    }
  }, 60_000);

  it('the CLI exits non-zero when Tower cannot be asked', async () => {
    const [free] = await freeLoopbackPorts(1);
    for (const args of [['manager', 'start'], ['manager', 'status']]) {
      const result = await runAfx(tower, [...args, '-p', String(free)]);
      expect(result.code, result.output).toBe(1);
      expect(result.output).toContain('Tower did not answer');
      expect(result.output).toContain('afx tower start');
    }
  }, 60_000);

  it('a start that fails exits non-zero, saying why', async () => {
    // Configured off again, so this Tower stops the running one and starts none; then a
    // person's start runs a command that is not there.
    await tower.stop();
    fs.writeFileSync(configPath, configOff);
    tower.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND = path.join(binDir, 'missing', 'claude');
    await tower.start();
    expect(await state()).toMatchObject({ state: 'off' });

    const start = await afx('manager', 'start');
    expect(start.code, start.output).toBe(1);
    expect(start.output).toContain('Machine Manager did not start: failed (claude)');
    expect(start.output).toContain('was not found on PATH');
    expect(tower.machineManagerRows()).toEqual([]);
  }, 60_000);
});
