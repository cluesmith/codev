/**
 * Spec 2041, test 8's first half, native Windows only (the on-demand `windows.yml` targeted job
 * runs it against the built checkout; it skips everywhere else). A real, isolated Tower
 * (throwaway CODEV_AGENT_FARM_DIR, socket dir, home and port) started with `afx tower start`,
 * running the stub Machine Manager harness:
 *
 * - its home directory `<agent-farm dir>\site-manager` is created and holds its role file;
 * - it is spawned in machine scope (a NULL-workspace row) with claude's fresh-launch arguments;
 * - `afx tower stop` and `start` reconnect the same shellper and stub process, start no second
 *   one, and `/api/terminals` never lists it.
 * - `/api/machine`'s volumes (test 8's second half): the agent-farm directory's volume, told apart by
 *   its device id (`stat().dev`, the volume serial number on Windows), with its free and total space.
 */

import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import { trackedPids } from './helpers/tracked-pids.js';
import { readCompleteJsonl } from '../agent-farm/__tests__/helpers/complete-jsonl.js';

const onWindows = process.platform === 'win32';
const afx = fileURLToPath(new URL('../../bin/afx.js', import.meta.url));
const STUB = fileURLToPath(new URL('../agent-farm/__tests__/helpers/machine-manager-stub.mjs', import.meta.url));
const STUB_COMMAND = `${process.execPath} ${STUB}`;
// Killed in afterAll only if each pid still belongs to the process recorded (#1915).
const leftovers = trackedPids();
const workDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-mm-')));

interface IsolatedTower {
  stateDir: string;
  home: string;
  port: number;
  env: NodeJS.ProcessEnv;
}

afterAll(async () => {
  await leftovers.killSurvivors();
  try {
    fs.rmSync(workDir, { recursive: true, force: true });
  } catch {
    // A just-killed process may still hold a handle
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as net.AddressInfo;
      server.close(() => resolve(address.port));
    });
    server.on('error', reject);
  });
}

async function isolatedTower(): Promise<IsolatedTower> {
  const stateDir = fs.mkdtempSync(path.join(workDir, 'state-'));
  const home = fs.mkdtempSync(path.join(workDir, 'home-'));
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CODEV_AGENT_FARM_DIR: stateDir,
    SHELLPER_SOCKET_DIR: path.join(stateDir, 'run'),
    // Its machine config and claude's transcripts live here, never in the runner's own home.
    HOME: home,
    USERPROFILE: home,
    CODEV_TOWER_MACHINE_MANAGER: '',
    CODEV_TOWER_MACHINE_MANAGER_COMMAND: STUB_COMMAND,
  };
  delete env.CODEV_SHELLPER_SESSION;
  // vitest sets NODE_ENV=test, which would point the daemon at test.db.
  delete env.NODE_ENV;
  delete env.AF_TEST_DB;
  return { stateDir, home, port, env };
}

function afxRun(tower: IsolatedTower, args: string[]): { code: number | null; output: string } {
  const r = spawnSync(process.execPath, [afx, ...args, '--port', String(tower.port)], {
    env: tower.env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  });
  return { code: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function ownerPid(tower: IsolatedTower): number | null {
  try {
    return (JSON.parse(fs.readFileSync(path.join(tower.stateDir, 'global.db.tower-owner'), 'utf8')) as { pid: number }).pid;
  } catch {
    return null;
  }
}

function towerLog(tower: IsolatedTower): string {
  try {
    return fs.readFileSync(path.join(tower.stateDir, 'tower.log'), 'utf8');
  } catch (err) {
    return `(no tower.log: ${(err as Error).message})`;
  }
}

function towerLogTail(tower: IsolatedTower): string {
  return towerLog(tower).split(/\r?\n/).slice(-40).join('\n');
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean, timeoutMs: number, what: string, tower: IsolatedTower): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}\n${towerLogTail(tower)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

interface Row {
  id: string;
  workspace_path: string | null;
  cwd: string | null;
  shellper_pid: number | null;
}

function machineManagerRows(tower: IsolatedTower): Row[] {
  const dbPath = path.join(tower.stateDir, 'global.db');
  if (!fs.existsSync(dbPath)) return [];
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return db.prepare("SELECT id, workspace_path, cwd, shellper_pid FROM terminal_sessions WHERE type = 'machine-manager'").all() as Row[];
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/** The stub's runs; a run still writing its line is not one yet (#2396). */
function runs(home: string): Array<{ pid: number; args: string[]; cwd: string; machineManager: string | null }> {
  return readCompleteJsonl(path.join(home, 'stub-runs.jsonl'));
}

function terminalIds(tower: IsolatedTower): Promise<string[]> {
  const key = fs.readFileSync(path.join(tower.stateDir, 'local-key'), 'utf8').trim();
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port: tower.port, path: '/api/terminals', method: 'GET', timeout: 60_000, headers: { [TOWER_KEY_HEADER]: key } },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve((JSON.parse(data) as { terminals: Array<{ id: string }> }).terminals.map((t) => t.id));
          } catch (err) {
            reject(new Error(`/api/terminals answered ${res.statusCode}: ${data} (${(err as Error).message})`));
          }
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

interface MachineVolumeView {
  device: string | null;
  path: string;
  free: number | null;
  total: number | null;
  reason: string | null;
  agentFarm: boolean;
}

function machineVolumes(tower: IsolatedTower): Promise<MachineVolumeView[]> {
  const key = fs.readFileSync(path.join(tower.stateDir, 'local-key'), 'utf8').trim();
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port: tower.port, path: '/api/machine', method: 'GET', timeout: 60_000, headers: { [TOWER_KEY_HEADER]: key } },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve((JSON.parse(data) as { volumes: MachineVolumeView[] }).volumes);
          } catch (err) {
            reject(new Error(`/api/machine answered ${res.statusCode}: ${data} (${(err as Error).message})`));
          }
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const sameDir = (a: string, b: string): boolean =>
  fs.realpathSync.native(a).toLowerCase() === fs.realpathSync.native(b).toLowerCase();

describe.skipIf(!onWindows)('Spec 2041 — the Machine Manager on native Windows', () => {
  it('home directory, spawn in machine scope, and reconnect across tower stop/start', async () => {
    if (/\s/.test(process.execPath) || /\s/.test(STUB)) {
      throw new Error(`the stub command is split on whitespace, so neither part may contain any: ${STUB_COMMAND}`);
    }
    const tower = await isolatedTower();
    const mmHome = path.join(tower.stateDir, 'site-manager');
    try {
      const first = afxRun(tower, ['tower', 'start']);
      expect(first.code, `${first.output}\n${towerLogTail(tower)}`).toBe(0);
      leftovers.push(ownerPid(tower)!);

      await waitFor(() => machineManagerRows(tower).length === 1 && runs(mmHome).length === 1, 60_000, 'the Machine Manager to start', tower);
      const [row] = machineManagerRows(tower);
      const [run] = runs(mmHome);
      leftovers.push(row.shellper_pid!, run.pid);

      expect(fs.statSync(mmHome).isDirectory()).toBe(true);
      expect(fs.existsSync(path.join(mmHome, '.machine-manager-role.md'))).toBe(true);
      expect(row.workspace_path).toBeNull();
      expect(sameDir(row.cwd!, mmHome)).toBe(true);
      expect(sameDir(run.cwd, mmHome)).toBe(true);
      expect(run.machineManager).toBe('1');
      expect(run.args.slice(0, 1).concat(run.args.slice(2, 3))).toEqual(['--session-id', '--append-system-prompt']);
      expect(await terminalIds(tower)).not.toContain(row.id);

      const volumes = await machineVolumes(tower);
      const agentFarm = volumes.filter((v) => v.agentFarm);
      expect(agentFarm, JSON.stringify(volumes)).toHaveLength(1);
      const device = fs.statSync(tower.stateDir, { bigint: true }).dev;
      expect(device).not.toBe(0n);
      expect(agentFarm[0].device).toBe(device.toString());
      expect(agentFarm[0].reason).toBeNull();
      expect(agentFarm[0].free).toBeGreaterThan(0);
      expect(agentFarm[0].total).toBeGreaterThanOrEqual(agentFarm[0].free!);
      expect(new Set(volumes.map((v) => v.device)).size).toBe(volumes.length);

      const stop = afxRun(tower, ['tower', 'stop']);
      expect(stop.code, stop.output).toBe(0);
      expect(alive(row.shellper_pid!)).toBe(true);
      expect(alive(run.pid)).toBe(true);

      const second = afxRun(tower, ['tower', 'start']);
      expect(second.code, `${second.output}\n${towerLogTail(tower)}`).toBe(0);
      leftovers.push(ownerPid(tower)!);
      await waitFor(() => towerLog(tower).includes('Reconnected the Machine Manager'), 60_000, 'the Machine Manager to be reconnected', tower);

      expect(machineManagerRows(tower)).toEqual([row]);
      expect(alive(run.pid)).toBe(true);
      await new Promise((r) => setTimeout(r, 2_000));
      expect(runs(mmHome)).toHaveLength(1);
      expect(await terminalIds(tower)).not.toContain(row.id);
    } finally {
      afxRun(tower, ['tower', 'stop']);
    }
  }, 300_000);
});
