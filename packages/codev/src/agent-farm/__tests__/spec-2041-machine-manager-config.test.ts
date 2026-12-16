/**
 * Spec 2041 (plan phase 3): the Machine Manager's configuration, role and environment.
 *
 * - Its command and harness come from the machine config only: `shell.machineManager` →
 *   `shell.architect` → the default, and `shell.machineManagerHarness` → `shell.architectHarness`
 *   → detection from the command. A project's or a workspace-local config changes nothing.
 * - `machineManager.enabled: false` and the test switch keep it off; a test-runner Tower never
 *   starts a real harness.
 * - Its role resolves from `~/.codev/roles/` then the package skeleton, never a workspace, and
 *   is written into its home.
 * - Its terminal's environment carries its identity and never an architect's.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMachineConfig } from '../../lib/config.js';
import { machineQuotaCalls } from '../servers/quota/index.js';
import { sanitizeAgentEnv } from '../../lib/agent-env.js';
import { resolveMachineManagerShell } from '../utils/config.js';
import { RetiredHarnessError } from '../utils/harness.js';
import { findMachineManagerRolePath } from '../utils/roles.js';
import {
  ensureMachineManagerHome,
  resolveMachineManagerLaunch,
  resolveMachineManagerSettings,
  machineManagerEnv,
  machineManagerHome,
  writeMachineManagerRole,
  MACHINE_MANAGER_ROLE_FILE,
} from '../servers/machine-manager.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

let root: string;
let home: string;
let project: string;
let savedEnv: Record<string, string | undefined>;
let savedCwd: string;

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function writeMachineConfig(value: unknown): void {
  writeJson(path.join(home, '.codev', 'config.json'), value);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-config-'));
  home = path.join(root, 'home');
  project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(project, 'codev'), { recursive: true });
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  savedCwd = process.cwd();
  // Tower runs from wherever it was started; a project there must change nothing.
  process.chdir(project);
});

afterEach(() => {
  process.chdir(savedCwd);
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('command and harness fallback chains', () => {
  it('shell.machineManager wins over shell.architect', () => {
    const shell = resolveMachineManagerShell({ shell: { machineManager: 'codex --full-auto', architect: 'claude' } });
    expect(shell.command).toBe('codex --full-auto');
    expect(shell.harnessName).toBe('codex');
  });

  it('without shell.machineManager it takes shell.architect, then the default', () => {
    expect(resolveMachineManagerShell({ shell: { architect: 'opencode' } })).toMatchObject({ command: 'opencode', harnessName: 'opencode' });
    expect(resolveMachineManagerShell({})).toMatchObject({ command: 'claude', harnessName: 'claude' });
  });

  it('an array command is joined, as for architects', () => {
    expect(resolveMachineManagerShell({ shell: { machineManager: ['codex', '--full-auto'] } }).command).toBe('codex --full-auto');
  });

  it('harness: shell.machineManagerHarness, then shell.architectHarness, then detection, then claude', () => {
    expect(resolveMachineManagerShell({ shell: { machineManager: 'mytool', machineManagerHarness: 'codex', architectHarness: 'opencode' } }).harnessName).toBe('codex');
    expect(resolveMachineManagerShell({ shell: { machineManager: 'mytool', architectHarness: 'opencode' } }).harnessName).toBe('opencode');
    expect(resolveMachineManagerShell({ shell: { machineManager: '/opt/bin/codex' } }).harnessName).toBe('codex');
    expect(resolveMachineManagerShell({ shell: { machineManager: 'mytool' } }).harnessName).toBe('claude');
  });

  it('a retired harness fails closed, as for architects (#1338)', () => {
    expect(() => resolveMachineManagerShell({ shell: { machineManagerHarness: 'gemini' } })).toThrow(RetiredHarnessError);
    expect(() => resolveMachineManagerShell({ shell: { machineManager: 'gemini' } })).toThrow(RetiredHarnessError);
  });

  it('the test stub replaces the command only; the harness is detected from the stub', () => {
    const shell = resolveMachineManagerShell({ shell: { machineManager: 'codex' } }, 'node /opt/stub/stub.mjs');
    expect(shell.command).toBe('node /opt/stub/stub.mjs');
    expect(shell.harnessName).toBe('claude');
  });
});

describe('machine config only', () => {
  beforeEach(() => {
    // A project config and a workspace-local config that try to choose the Machine Manager.
    const projectChoice = { shell: { machineManager: 'opencode', architect: 'opencode', machineManagerHarness: 'opencode' }, machineManager: { enabled: false } };
    writeJson(path.join(project, '.codev', 'config.json'), projectChoice);
    writeJson(path.join(project, '.codev', 'config.local.json'), projectChoice);
  });

  it('reads ~/.codev/config.json, and neither project layer', () => {
    writeMachineConfig({ shell: { machineManager: 'codex' } });
    const shell = resolveMachineManagerShell(loadMachineConfig());
    expect(shell).toMatchObject({ command: 'codex', harnessName: 'codex' });
  });

  it('with no machine config it is the default, whatever the project says', () => {
    expect(resolveMachineManagerShell(loadMachineConfig())).toMatchObject({ command: 'claude', harnessName: 'claude' });
    const settings = resolveMachineManagerSettings({ CODEV_TOWER_MACHINE_MANAGER_COMMAND: 'node stub.mjs' });
    expect(settings.enabled).toBe(true);
  });

  it('falls back to the machine shell.architect', () => {
    writeMachineConfig({ shell: { architect: 'codex' } });
    expect(resolveMachineManagerShell(loadMachineConfig()).command).toBe('codex');
  });

  it('rejects a malformed machineManager section, naming the key', () => {
    writeMachineConfig({ machineManager: { enabled: 'yes' } });
    expect(() => loadMachineConfig()).toThrow(/machineManager\.enabled/);
    writeMachineConfig({ machineManager: { workspacesDir: 3 } });
    expect(() => loadMachineConfig()).toThrow(/machineManager\.workspacesDir/);
    // Spec 2296: whether Tower tells it what changes on the Attention page.
    writeMachineConfig({ machineManager: { attentionChanges: 'no' } });
    expect(() => loadMachineConfig()).toThrow(/machineManager\.attentionChanges in ~\/\.codev\/config\.json must be true or false, got "no"/);
    writeMachineConfig({ shell: { machineManager: 7 } });
    expect(() => loadMachineConfig()).toThrow(/shell\.machineManager/);
  });

  // Spec 2093 (R7f): Tower's quota setting is machine-level too.
  it('reads tower.quotaCalls, and rejects any value but true or false, naming the key', () => {
    expect(machineQuotaCalls()).toBe(true);
    writeMachineConfig({ tower: { quotaCalls: false } });
    expect(machineQuotaCalls()).toBe(false);
    writeMachineConfig({ tower: { quotaCalls: true } });
    expect(machineQuotaCalls()).toBe(true);
    for (const bad of ['no', 0, null]) {
      writeMachineConfig({ tower: { quotaCalls: bad } });
      expect(() => loadMachineConfig()).toThrow(`tower.quotaCalls in ~/.codev/config.json must be true or false, got ${JSON.stringify(bad)}`);
      expect(() => machineQuotaCalls()).toThrow(/tower\.quotaCalls/);
    }
    writeMachineConfig({ tower: 'off' });
    expect(() => loadMachineConfig()).toThrow(/^tower in ~\/\.codev\/config\.json must be an object/);
  });
});

describe('enabled, off, and the test switch', () => {
  it('the test switch keeps it off whatever the config says', () => {
    writeMachineConfig({ machineManager: { enabled: true } });
    const settings = resolveMachineManagerSettings({ CODEV_TOWER_MACHINE_MANAGER: 'off', CODEV_TOWER_MACHINE_MANAGER_COMMAND: 'node stub.mjs' });
    expect(settings).toEqual({ enabled: false, reason: expect.stringContaining('CODEV_TOWER_MACHINE_MANAGER=off') });
  });

  it('any other switch value is an error, not a guess', () => {
    expect(() => resolveMachineManagerSettings({ CODEV_TOWER_MACHINE_MANAGER: 'on' })).toThrow(/must be "off" or unset/);
  });

  it('machineManager.enabled: false in the machine config turns it off, and says how to turn it on', () => {
    writeMachineConfig({ machineManager: { enabled: false } });
    const settings = resolveMachineManagerSettings({ CODEV_TOWER_MACHINE_MANAGER_COMMAND: 'node stub.mjs' });
    expect(settings).toEqual({ enabled: false, reason: expect.stringContaining('machineManager.enabled: false') });
  });

  it('under a test runner, no stub means no real harness: an error', () => {
    expect(() => resolveMachineManagerSettings({})).toThrow(/never starts a real harness/);
  });

  it('with a stub it is enabled and runs the stub', () => {
    const settings = resolveMachineManagerSettings({ CODEV_TOWER_MACHINE_MANAGER_COMMAND: 'node /opt/stub/stub.mjs' });
    expect(settings.enabled && settings.shell.command).toBe('node /opt/stub/stub.mjs');
  });
});

describe('the role prompt resolves with no workspace', () => {
  let skeleton: string;

  beforeEach(() => {
    skeleton = path.join(root, 'skeleton');
    fs.mkdirSync(path.join(skeleton, 'roles'), { recursive: true });
    fs.writeFileSync(path.join(skeleton, 'roles', 'machine-manager.md'), 'SKELETON ROLE');
    // A workspace's copies, where the workspace resolver would look: never read for this role.
    for (const dir of ['.codev/roles', 'codev/roles']) {
      fs.mkdirSync(path.join(project, dir), { recursive: true });
      fs.writeFileSync(path.join(project, dir, 'machine-manager.md'), 'WORKSPACE ROLE');
    }
  });

  it('the package skeleton, when there is no override', () => {
    expect(findMachineManagerRolePath({ homeDir: home, skeletonDir: skeleton })).toEqual({
      path: path.join(skeleton, 'roles', 'machine-manager.md'),
      source: 'bundled',
    });
  });

  it('~/.codev/roles/machine-manager.md overrides the skeleton', () => {
    fs.mkdirSync(path.join(home, '.codev', 'roles'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codev', 'roles', 'machine-manager.md'), 'USER ROLE');
    expect(findMachineManagerRolePath({ homeDir: home, skeletonDir: skeleton })?.source).toBe('local');
  });

  it('null when neither exists, though a workspace has one', () => {
    expect(findMachineManagerRolePath({ homeDir: home, skeletonDir: path.join(root, 'nothing') })).toBeNull();
  });

  it('is written into the home, and refused loudly when missing', () => {
    const mmHome = ensureMachineManagerHome(path.join(root, 'agent-farm'));
    expect(mmHome).toBe(machineManagerHome(path.join(root, 'agent-farm')));
    expect(fs.statSync(mmHome).isDirectory()).toBe(true);
    const role = writeMachineManagerRole(mmHome, { homeDir: home, skeletonDir: skeleton });
    expect(role).toEqual({ content: 'SKELETON ROLE', file: path.join(mmHome, MACHINE_MANAGER_ROLE_FILE) });
    expect(fs.readFileSync(role.file, 'utf-8')).toBe('SKELETON ROLE');
    expect(() => writeMachineManagerRole(mmHome, { homeDir: home, skeletonDir: path.join(root, 'nothing') })).toThrow(/machine-manager\.md/);
  });

  it('the skeleton ships it, and our own instance has no dead copy', () => {
    expect(fs.existsSync(path.join(REPO_ROOT, 'codev-skeleton', 'roles', 'machine-manager.md'))).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, 'codev', 'roles', 'machine-manager.md'))).toBe(false);
  });
});

describe('the home is under the agent-farm directory', () => {
  it('site-manager/ under whatever directory Tower uses (#1515)', () => {
    expect(machineManagerHome('/x/af')).toBe(path.join('/x/af', 'site-manager'));
  });
});

describe('its terminal environment', () => {
  it('carries CODEV_MACHINE_MANAGER=1 and Tower\'s port, and no architect or builder identity', () => {
    const env = machineManagerEnv({
      PATH: '/usr/bin',
      CODEV_ARCHITECT_NAME: 'main',
      CODEV_ARCHITECT_WORKSPACE: '/w',
      CODEV_BUILDER_WORKTREE: '/w/.builders/x',
      CLAUDECODE: '1',
    }, 4321);
    expect(env).toMatchObject({ PATH: '/usr/bin', CODEV_MACHINE_MANAGER: '1', CODEV_TOWER_PORT: '4321' });
    for (const key of ['CODEV_ARCHITECT_NAME', 'CODEV_ARCHITECT_WORKSPACE', 'CODEV_BUILDER_WORKTREE', 'CLAUDECODE']) {
      expect(env).not.toHaveProperty(key);
    }
  });

  it('every other terminal Tower starts loses an inherited Machine Manager identity', () => {
    expect(sanitizeAgentEnv({ PATH: '/usr/bin', CODEV_MACHINE_MANAGER: '1' })).toEqual({ PATH: '/usr/bin' });
  });
});

describe('a harness without resume', () => {
  it('starts fresh with the role and nothing to persist', () => {
    const shell = resolveMachineManagerShell({ shell: { machineManager: 'codex' } });
    const mmHome = path.join(root, 'mm');
    const launch = resolveMachineManagerLaunch({
      shell, home: mmHome, role: { content: 'ROLE', file: path.join(mmHome, MACHINE_MANAGER_ROLE_FILE) },
      storedSessionId: 'stale-id',
    });
    expect(launch.sessionId).toBeNull();
    expect(launch.resumed).toBe(false);
    expect(launch.args.length).toBeGreaterThan(0);
    expect(launch.args.join(' ')).not.toContain('stale-id');
  });
});
