/**
 * Spec 2041 (architect's ruling, 2 Dec 2026): an agent a Tower launches talks to that Tower.
 *
 * The Machine Manager on an isolated test Tower runs the built `afx` in its own terminal with no
 * `--port`, as an agent does. Under `helpers/port-recorder.mjs` every TCP connection the
 * command opens is recorded, so the test proves it reached the test Tower and never connected
 * to the default port, where the live Tower may be listening. Outside any Tower, a
 * `CODEV_TOWER_PORT` naming a port nothing answers on fails saying so and asks nothing else,
 * and one that is not a port fails before any connection.
 *
 * Every command here only reads (`afx manager status`), so even a wrong answer could not
 * change the Tower it reached.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { MachineManagerState } from '@cluesmith/codev-types';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { freeLoopbackPorts } from './helpers/two-towers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AFX = path.resolve(HERE, '../../../bin/afx.js');
const PORT_RECORDER = pathToFileURL(path.join(HERE, 'helpers/port-recorder.mjs')).href;
const DEFAULT_PORT = '4100';

interface AfxRun {
  status: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  towerPort: string | null;
  ports: string[];
}

describe.skipIf(process.platform === 'win32')('Spec 2041 — afx with no --port, on a test Tower and off one', () => {
  let tower: TestTower;

  beforeAll(async () => {
    tower = await TestTower.create();
    await tower.start();
  }, 60_000);

  afterAll(async () => {
    await tower?.destroy();
  }, 60_000);

  /** Run the built afx outside any Tower terminal, with `CODEV_TOWER_PORT` as given, recording its connections. */
  function runAfxOutside(towerPort: string, args: string[]): Promise<AfxRun> {
    const portLog = path.join(tower.home, `ports-${Date.now()}.log`);
    fs.writeFileSync(portLog, '');
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      HOME: tower.home,
      CODEV_AGENT_FARM_DIR: tower.agentFarmDir,
      CODEV_TOWER_PORT: towerPort,
      CODEV_TEST_PORT_LOG: portLog,
      FORCE_COLOR: '0',
    };
    return new Promise((resolve) => {
      execFile(process.execPath, ['--import', PORT_RECORDER, AFX, ...args], { cwd: tower.home, env, timeout: 60_000 }, (error, stdout, stderr) => {
        resolve({
          status: error ? (typeof error.code === 'number' ? error.code : -1) : 0,
          stdout,
          stderr,
          error: null,
          towerPort,
          ports: fs.readFileSync(portLog, 'utf8').split('\n').filter((line) => line !== ''),
        });
      });
    });
  }

  it("the Machine Manager's own terminal: afx manager status, no --port, answers from this Tower; only its port is contacted", async () => {
    await tower.waitUntil(() => tower.runs().length > 0, 30_000, 'the Machine Manager to start');
    const result = path.join(tower.machineManagerHome, 'stub-afx.json');
    fs.rmSync(result, { force: true });

    tower.command(`afx:${JSON.stringify(['manager', 'status', '--json'])}`);
    await tower.waitUntil(() => fs.existsSync(result), 60_000, 'afx to finish in the Machine Manager terminal');
    const run = JSON.parse(fs.readFileSync(result, 'utf8')) as AfxRun;

    expect(run.error).toBeNull();
    expect(run.status, run.stderr).toBe(0);
    // Tower put its own port in the terminal; afx was given nothing else.
    expect(run.towerPort).toBe(String(tower.port));
    const reported = JSON.parse(run.stdout) as MachineManagerState;
    const own = await tower.json<MachineManagerState>('/api/machine-manager');
    expect(reported.terminalId).not.toBeNull();
    expect(reported.terminalId).toBe(own.terminalId);
    expect(run.ports.length).toBeGreaterThan(0);
    expect(new Set(run.ports)).toEqual(new Set([String(tower.port)]));
    expect(run.ports).not.toContain(DEFAULT_PORT);
  }, 120_000);

  it('a CODEV_TOWER_PORT nothing answers on: fails naming the port and why, and never tries 4100', async () => {
    const [deadPort] = await freeLoopbackPorts(1);

    const run = await runAfxOutside(String(deadPort), ['manager', 'status']);

    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain(`Tower on port ${deadPort}, from CODEV_TOWER_PORT`);
    expect(run.stderr).toContain('afx does not try 4100 instead');
    expect(new Set(run.ports)).toEqual(new Set([String(deadPort)]));
    expect(run.ports).not.toContain(DEFAULT_PORT);
  }, 90_000);

  it('a CODEV_TOWER_PORT that is not a port: fails naming the variable, before any connection', async () => {
    const run = await runAfxOutside('not-a-port', ['manager', 'status']);

    expect(run.status).not.toBe(0);
    expect(`${run.stdout}${run.stderr}`).toContain('CODEV_TOWER_PORT is set to "not-a-port", which is not a port');
    expect(run.ports).toEqual([]);
  }, 90_000);
});
