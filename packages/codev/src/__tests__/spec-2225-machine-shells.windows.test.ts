/**
 * Spec 2225, native Windows only (the on-demand `windows.yml` runs it against the built checkout; it
 * skips everywhere else). A real, isolated Tower (throwaway CODEV_AGENT_FARM_DIR, socket dir, home
 * and port) started with `afx tower start`, its Machine Manager off:
 *
 * - a machine shell opens in the home directory, in the machine's configured shell (PowerShell by
 *   default), in machine scope;
 * - `afx tower stop` and `start` keep its session process and reconnect it, same id;
 * - Close ends its session process, and its record goes.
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
import { TOWER_KEY_HEADER, type MachineShell } from '@cluesmith/codev-types';
import { trackedPids } from './helpers/tracked-pids.js';

const onWindows = process.platform === 'win32';
const afx = fileURLToPath(new URL('../../bin/afx.js', import.meta.url));
// Killed in afterAll only if each pid still belongs to the process recorded (#1915).
const leftovers = trackedPids();
const workDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2225-ms-')));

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
    // The machine config is read from here, never the runner's own home.
    HOME: home,
    USERPROFILE: home,
    CODEV_TOWER_MACHINE_MANAGER: 'off',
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

function towerLogTail(tower: IsolatedTower): string {
  try {
    return fs.readFileSync(path.join(tower.stateDir, 'tower.log'), 'utf8').split(/\r?\n/).slice(-40).join('\n');
  } catch (err) {
    return `(no tower.log: ${(err as Error).message})`;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface Row {
  id: string;
  workspace_path: string | null;
  role_id: string | null;
  cwd: string | null;
  shellper_pid: number | null;
}

function shellRows(tower: IsolatedTower): Row[] {
  const dbPath = path.join(tower.stateDir, 'global.db');
  if (!fs.existsSync(dbPath)) return [];
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return db.prepare("SELECT id, workspace_path, role_id, cwd, shellper_pid FROM terminal_sessions WHERE workspace_path IS NULL AND type = 'shell'").all() as Row[];
  } finally {
    db.close();
  }
}

function request(tower: IsolatedTower, method: string, target: string, body?: unknown): Promise<{ status: number; text: string }> {
  const key = fs.readFileSync(path.join(tower.stateDir, 'local-key'), 'utf8').trim();
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string> = { [TOWER_KEY_HEADER]: key };
  if (payload) headers['content-type'] = 'application/json';
  return new Promise((resolve, reject) => {
    // A connection of its own each time: no keep-alive socket reused as Tower closes it for idleness (ECONNRESET).
    const req = http.request({ hostname: '127.0.0.1', port: tower.port, path: target, method, timeout: 60_000, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function screen(tower: IsolatedTower, id: string): Promise<string> {
  const { status, text } = await request(tower, 'GET', `/api/terminals/${id}/output?lines=500`);
  return status === 200 ? (JSON.parse(text) as { lines: string[] }).lines.join('\n') : '';
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number, what: string, tower: IsolatedTower): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}\n${towerLogTail(tower)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe.skipIf(!onWindows)('Spec 2225 — a machine shell on native Windows', () => {
  it('opens in the home directory, survives tower stop/start, and Close ends it', async () => {
    const tower = await isolatedTower();
    try {
      const first = afxRun(tower, ['tower', 'start']);
      expect(first.code, `${first.output}\n${towerLogTail(tower)}`).toBe(0);
      leftovers.push(ownerPid(tower)!);

      const opened = await request(tower, 'POST', '/api/machine-shells');
      expect(opened.status, `${opened.text}\n${towerLogTail(tower)}`).toBe(201);
      const shell = (JSON.parse(opened.text) as { shell: MachineShell }).shell;
      const [row] = shellRows(tower);
      leftovers.push(row.shellper_pid!);
      expect(row).toMatchObject({ id: shell.id, workspace_path: null, role_id: 'shell-1' });
      expect(row.cwd!.toLowerCase()).toBe(tower.home.toLowerCase());

      // Short lines: the console wraps at its width. PowerShell's -eq is case-insensitive.
      const typed = await request(tower, 'POST', `/api/terminals/${shell.id}/write`, {
        data: 'Write-Output ("HOME-OK:" + ((Get-Location).Path -eq $env:USERPROFILE))\r',
      });
      expect(typed.status).toBeLessThan(300);
      await waitFor(async () => /HOME-OK:True/.test(await screen(tower, shell.id)), 60_000, 'the shell to print its directory', tower);

      const stop = afxRun(tower, ['tower', 'stop']);
      expect(stop.code, stop.output).toBe(0);
      expect(alive(row.shellper_pid!)).toBe(true);

      const second = afxRun(tower, ['tower', 'start']);
      expect(second.code, `${second.output}\n${towerLogTail(tower)}`).toBe(0);
      leftovers.push(ownerPid(tower)!);
      await waitFor(async () => {
        const listed = await request(tower, 'GET', '/api/machine-shells');
        return listed.status === 200 && (JSON.parse(listed.text) as { shells: MachineShell[] }).shells.some((s) => s.id === shell.id && s.state === 'running');
      }, 60_000, 'the shell to be reconnected', tower);
      expect(shellRows(tower)).toEqual([row]);
      expect(alive(row.shellper_pid!)).toBe(true);

      const closed = await request(tower, 'DELETE', `/api/machine-shells/${shell.id}`);
      expect(closed.status, closed.text).toBe(204);
      await waitFor(() => !alive(row.shellper_pid!), 30_000, 'the closed shell\'s session process to end', tower);
      expect(shellRows(tower)).toEqual([]);
    } finally {
      afxRun(tower, ['tower', 'stop']);
    }
  }, 300_000);
});
