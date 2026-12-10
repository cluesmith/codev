/**
 * Issue #2126, on the built package: Tower refuses to start while the machine config has one of the
 * Machine Manager's old setting names (Codev 4.0.0's `siteManager.*`), naming the file, the old name
 * and the new, before its port binds; with the new names it starts, and an old-named role override
 * is only reported. The postinstall says the same and never fails the install.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPortListening, startTower } from '../agent-farm/__tests__/helpers/tower-test-utils.js';
import { socketTempRoot } from '../agent-farm/__tests__/helpers/socket-temp-root.js';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOWER_SERVER = path.join(PACKAGE, 'dist', 'agent-farm', 'servers', 'tower-server.js');
const NOTICE = path.join(PACKAGE, 'scripts', 'retired-names-notice.mjs');

let root: string;
let home: string;
let agentFarm: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-2126-e2e-'));
  home = path.join(root, 'home');
  agentFarm = path.join(root, 'agent-farm');
  fs.mkdirSync(path.join(home, '.codev', 'roles'), { recursive: true });
  fs.mkdirSync(agentFarm, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function writeConfig(config: unknown): void {
  fs.writeFileSync(path.join(home, '.codev', 'config.json'), JSON.stringify(config));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Start the built Tower, expecting it to refuse: its own home, state directory, socket directory
 * and port, so nothing on the machine is touched; resolves with its exit code and what it printed.
 */
async function startRefusedTower(extraEnv: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; output: string; port: number }> {
  const port = await freePort();
  const socketDir = fs.mkdtempSync(path.join(socketTempRoot(), 'codev-sock-2126-'));
  try {
    const proc = spawn(process.execPath, [TOWER_SERVER, String(port), '--log-file', path.join(agentFarm, 'tower.log')], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        NODE_ENV: 'test',
        AF_TEST_DB: `test-${port}.db`,
        SHELLPER_SOCKET_DIR: socketDir,
        CODEV_AGENT_FARM_DIR: agentFarm,
        // Spec 2041: a test Tower never starts a real-harness Machine Manager.
        CODEV_TOWER_MACHINE_MANAGER: 'off',
        ...extraEnv,
      },
    });
    let output = '';
    proc.stdout?.on('data', (d) => (output += d.toString()));
    proc.stderr?.on('data', (d) => (output += d.toString()));
    const timer = setTimeout(() => proc.kill('SIGKILL'), 15_000);
    const code = await new Promise<number | null>((resolve) => proc.once('exit', (c) => resolve(c)));
    clearTimeout(timer);
    return { code, output, port };
  } finally {
    fs.rmSync(socketDir, { recursive: true, force: true });
  }
}

describe('Issue #2126: Tower and the old setting names', () => {
  it('refuses to start, naming the file, each old name and its new one, before the port binds', async () => {
    writeConfig({ siteManager: { enabled: false }, shell: { siteManagerHarness: 'codex' } });
    const { code, output, port } = await startRefusedTower();
    expect(code).toBe(1);
    expect(output).toContain('Tower will not start: the Site Manager is now the Machine Manager (Codev 4.0.1)');
    expect(output).toContain('~/.codev/config.json: siteManager.enabled → machineManager.enabled');
    expect(output).toContain('~/.codev/config.json: shell.siteManagerHarness → shell.machineManagerHarness');
    expect(output).not.toContain('Tower server listening');
    expect(fs.readFileSync(path.join(agentFarm, 'tower.log'), 'utf-8')).toContain('siteManager.enabled → machineManager.enabled');
    expect(await isPortListening(port)).toBe(false);
  }, 30_000);

  // Issue #2147: the test switches under their old names are refused the same way, not ignored.
  it('refuses to start while an old environment name is set, naming it and its new one', async () => {
    writeConfig({ machineManager: { enabled: false } });
    const { code, output, port } = await startRefusedTower({ CODEV_TOWER_SITE_MANAGER: 'off' });
    expect(code).toBe(1);
    expect(output).toContain('Tower will not start: the Site Manager is now the Machine Manager (Codev 4.0.1)');
    expect(output).toContain('CODEV_TOWER_SITE_MANAGER → CODEV_TOWER_MACHINE_MANAGER');
    expect(output).not.toContain('Tower server listening');
    expect(await isPortListening(port)).toBe(false);
  }, 30_000);

  it('starts with the new names, and only reports an old-named role override', async () => {
    writeConfig({ machineManager: { enabled: false } });
    fs.writeFileSync(path.join(home, '.codev', 'roles', 'site-manager.md'), 'MY ROLE');
    let output = '';
    const tower = await startTower(undefined, { HOME: home, USERPROFILE: home }, { onOutput: (chunk) => (output += chunk) });
    try {
      expect(output).toContain("~/.codev/roles/site-manager.md overrides the Machine Manager's role under its old name");
      expect(output).not.toContain('Tower will not start');
    } finally {
      await tower.stop();
    }
  }, 40_000);
});

describe('Issue #2126: the postinstall and the old names', () => {
  it('prints the old settings and the old-named role override, and the install goes on', () => {
    writeConfig({ siteManager: { enabled: false } });
    fs.writeFileSync(path.join(home, '.codev', 'roles', 'site-manager.md'), 'MY ROLE');
    const result = spawnSync(process.execPath, [NOTICE], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf-8' });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('Codev: Tower will not start until this is done');
    expect(result.stderr).toContain('~/.codev/config.json: siteManager.enabled → machineManager.enabled');
    expect(result.stderr).toContain('Rename it to ~/.codev/roles/machine-manager.md');
  });

  it('prints nothing when only the new names are used', () => {
    writeConfig({ machineManager: { enabled: false } });
    const result = spawnSync(process.execPath, [NOTICE], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf-8' });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });
});
