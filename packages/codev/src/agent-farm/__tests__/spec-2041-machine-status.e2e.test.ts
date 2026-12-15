/**
 * Spec 2041 (plan phase 6, test 16 on a real Tower): `GET /api/machine` on an isolated test Tower.
 *
 * - With the key: the contract fields; the agent-farm volume, told apart by its device id; the
 *   Codev version; the Machine Manager's state; harness lines from the shared checks, run against
 *   stub CLIs (`CODEV_TOWER_HARNESS_PATH`), never the machine's own.
 * - A harness check that runs to its 10 s timeout (a stub codex whose `login status` never
 *   answers) does not delay the route: it answers at once, with that harness not checked yet.
 * - Without the key: refused.
 *
 * Every Tower here is a throwaway on its own port, agent-farm directory, socket directory and HOME.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { MachineStatus } from '@cluesmith/codev-types';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { createStubClaude, type StubClaude } from '../../__tests__/helpers/stub-claude.js';
import { version } from '../../version.js';

const STATUS_FIELDS = ['codevCommit', 'codevVersion', 'cpus', 'harnesses', 'load', 'loadReason', 'machineManager', 'memory', 'volumes', 'workspaces'];

let tower: TestTower;
let stubs: string;
let claude: StubClaude;

/** A request with no key at all (the e2e setup adds the key only to `fetch`). */
function keylessGet(port: number, urlPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method: 'GET' }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

describe.skipIf(process.platform === 'win32')('Spec 2041 — GET /api/machine on a test Tower', () => {
  beforeAll(async () => {
    stubs = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-stubs-')));
    const which = ['/usr/bin/which', '/bin/which'].find((p) => fs.existsSync(p));
    if (!which) throw new Error('no which on this host');
    fs.symlinkSync(which, path.join(stubs, 'which'));
    // codex is installed, but its `login status` never answers: the check gives up at its 10 s
    // timeout. (A stub that answered after exactly 10 s raced that timeout, and sometimes won.)
    fs.writeFileSync(path.join(stubs, 'codex'), [
      '#!/bin/sh',
      'case "$1" in',
      '  --version) echo "codex-cli 0.167.0" ;;',
      '  login) exec /bin/sleep 30 ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });
    claude = createStubClaude();

    tower = await TestTower.create({
      CODEV_TOWER_MACHINE_MANAGER: 'off',
      CODEV_TOWER_HARNESS_PATH: stubs,
      CODEV_CLAUDE_BIN: claude.bin,
    });
    await tower.start();
  }, 60_000);

  afterAll(async () => {
    await tower?.destroy();
    claude?.cleanup();
    fs.rmSync(stubs, { recursive: true, force: true });
  });

  it('answers at once while a 10 s harness check runs, with the contract fields', async () => {
    const started = Date.now();
    const machine = await tower.json<MachineStatus>('/api/machine');
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(3_000);
    expect(Object.keys(machine).sort()).toEqual(STATUS_FIELDS);
    expect(machine.codevVersion).toBe(version);
    expect(machine.machineManager).toMatchObject({ state: 'off', address: 'manager' });
    expect(machine.cpus).toBeGreaterThan(0);
    expect(machine.memory.total).toBeGreaterThan(0);
    // Read on this platform, as the platform reckons it (macOS: kern.memorystatus_level).
    expect(machine.memory.availableReason).toBeNull();
    expect(machine.memory.available).toBeGreaterThan(0);
    expect(machine.memory.available).toBeLessThanOrEqual(machine.memory.total);
    expect(machine.memory.fleetRss).not.toBeNull();

    const agentFarmDevice = fs.statSync(tower.agentFarmDir, { bigint: true }).dev.toString();
    const volume = machine.volumes.find((v) => v.agentFarm);
    expect(volume).toMatchObject({ device: agentFarmDevice, path: tower.agentFarmDir, reason: null });
    expect(volume!.free).toBeGreaterThan(0);
    expect(volume!.total).toBeGreaterThanOrEqual(volume!.free!);

    // codex's check is still waiting on its stub, which the route did not wait for.
    const codex = machine.harnesses.find((h) => h.name === 'codex')!;
    expect(codex).toMatchObject({ installed: null, checkedAt: null });
    expect(codex.reason).toMatch(/^not checked yet/);
  });

  it('reports the harnesses from the shared checks once they finish', async () => {
    await tower.waitUntil(async () => {
      const machine = await tower.json<MachineStatus>('/api/machine');
      return machine.harnesses.every((h) => h.checkedAt !== null);
    }, 30_000, 'the harness checks to finish');

    const machine = await tower.json<MachineStatus>('/api/machine');
    expect(machine.harnesses.map(({ name, installed, signedIn }) => ({ name, installed, signedIn }))).toEqual([
      { name: 'claude', installed: true, signedIn: true },
      // Its sign-in check timed out, so whether it is signed in is not known.
      { name: 'codex', installed: true, signedIn: null },
      { name: 'opencode', installed: false, signedIn: null },
      // Spec 2093: Tower's own Gemini check, on the suite's pinned agy; with no fixture usage home
      // under a test it reads no verdict, so the sign-in is not known, and it runs nothing.
      { name: 'gemini', installed: true, signedIn: null },
    ]);
    expect(machine.harnesses[1].reason).toBe('timeout: check network connection');
    expect(machine.harnesses[2].reason).toBe('not installed: npm install -g opencode-ai');
  }, 45_000);

  it('afx machine prints it, as JSON and for a person', async () => {
    const { machineStatus } = await import('../commands/machine.js');
    const printed: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args) => { printed.push(args.join(' ')); });
    try {
      await machineStatus({ json: true, port: tower.port });
      expect(Object.keys(JSON.parse(printed.join('\n'))).sort()).toEqual(STATUS_FIELDS);
      printed.length = 0;
      await machineStatus({ port: tower.port });
    } finally {
      spy.mockRestore();
    }
    // #2322: this Tower runs the package's build, whose stamp says what it was made from.
    expect(printed[0]).toMatch(/^Machine \(Codev \S+, (?:[0-9a-f]{9}|commit not recorded)/);
    expect(printed[0]).toContain(`Codev ${version}, `);
    expect(printed).toContain('Volumes');
    expect(printed.at(-1)).toMatch(/^Machine Manager: off/);
  });

  it('refuses a request without the key', async () => {
    expect(await keylessGet(tower.port, '/api/machine')).toBe(401);
  });
});
