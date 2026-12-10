/**
 * Issue #2126: the Machine Manager's old names (Codev 4.0.0's Site Manager) are found and named,
 * never read. `loadMachineConfig` refuses to read an old setting and `codev doctor` reports each;
 * an old-named role override is reported, and the packaged role is used. Tower's refusal to start
 * and the postinstall's notice run the built package: issue-2126-retired-names.e2e.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findRetiredRoleOverride,
  findRetiredSettings,
  retiredEnvIn,
  retiredEnvMessage,
  retiredKeysIn,
  retiredNameFindings,
  retiredRoleMessage,
  retiredSettingsMessage,
  shownPath,
} from '../lib/retired-names.js';

let root: string;
let home: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-2126-'));
  home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.codev', 'roles'), { recursive: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function writeConfig(config: unknown): string {
  const file = path.join(home, '.codev', 'config.json');
  fs.writeFileSync(file, JSON.stringify(config));
  return file;
}

describe('the old setting names', () => {
  it('names each old key with its new one', () => {
    expect(retiredKeysIn({
      siteManager: { enabled: false, workspacesDir: '/w' },
      shell: { siteManager: 'codex', siteManagerHarness: 'codex', architect: 'claude' },
    })).toEqual([
      ['siteManager.enabled', 'machineManager.enabled'],
      ['siteManager.workspacesDir', 'machineManager.workspacesDir'],
      ['shell.siteManager', 'shell.machineManager'],
      ['shell.siteManagerHarness', 'shell.machineManagerHarness'],
    ]);
  });

  it('names an empty or malformed section by itself', () => {
    expect(retiredKeysIn({ siteManager: {} })).toEqual([['siteManager', 'machineManager']]);
    expect(retiredKeysIn({ siteManager: 'yes' })).toEqual([['siteManager', 'machineManager']]);
  });

  it('finds none in the new names, other keys, or a config that is not an object', () => {
    expect(retiredKeysIn({ machineManager: { enabled: false }, shell: { machineManager: 'codex', machineManagerHarness: 'codex' } })).toEqual([]);
    expect(retiredKeysIn({ consult: { siteManager: 1 }, shell: 'x' })).toEqual([]);
    expect(retiredKeysIn(null)).toEqual([]);
    expect(retiredKeysIn([{ siteManager: {} }])).toEqual([]);
  });

  it('reads each file, shows it under the home as ~, and skips a missing or unparsable one', () => {
    const file = writeConfig({ siteManager: { enabled: false } });
    const broken = path.join(root, 'broken.json');
    fs.writeFileSync(broken, '{ not json');
    expect(findRetiredSettings([path.join(root, 'none.json'), broken, file], home)).toEqual([
      { file, shown: '~/.codev/config.json', oldKey: 'siteManager.enabled', newKey: 'machineManager.enabled' },
    ]);
    expect(shownPath(broken, home)).toBe(broken);
  });

  it('the message names the file, each old key and its new one, and that the old names are not read', () => {
    const file = writeConfig({ siteManager: { enabled: false }, shell: { siteManagerHarness: 'codex' } });
    const message = retiredSettingsMessage(findRetiredSettings([file], home), 'Tower will not start');
    expect(message).toBe([
      'Tower will not start: the Site Manager is now the Machine Manager (Codev 4.0.1), and its settings were renamed. ' +
        'The old names are no longer read. Rename these settings:',
      '  ~/.codev/config.json: siteManager.enabled → machineManager.enabled',
      '  ~/.codev/config.json: shell.siteManagerHarness → shell.machineManagerHarness',
    ].join('\n'));
  });
});

// Issue #2147: the Machine Manager's test switches under their old names.
describe('the old environment names', () => {
  it('finds each old name set, to anything, with its new one', () => {
    expect(retiredEnvIn({ CODEV_TOWER_SITE_MANAGER: 'off', CODEV_TOWER_SITE_MANAGER_COMMAND: '', CODEV_TOWER_SITE_MANAGER_READY_GRACE_MS: '1000' })).toEqual([
      ['CODEV_TOWER_SITE_MANAGER', 'CODEV_TOWER_MACHINE_MANAGER'],
      ['CODEV_TOWER_SITE_MANAGER_COMMAND', 'CODEV_TOWER_MACHINE_MANAGER_COMMAND'],
      ['CODEV_TOWER_SITE_MANAGER_READY_GRACE_MS', 'CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS'],
    ]);
  });

  it('finds none when only the new names, or neither, are set', () => {
    expect(retiredEnvIn({ CODEV_TOWER_MACHINE_MANAGER: 'off', CODEV_TOWER_MACHINE_MANAGER_COMMAND: 'x', CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS: '1' })).toEqual([]);
    expect(retiredEnvIn({})).toEqual([]);
  });

  it('the message names each old name, its new one, and that the old names are not read', () => {
    expect(retiredEnvMessage([['CODEV_TOWER_SITE_MANAGER', 'CODEV_TOWER_MACHINE_MANAGER']], 'Tower will not start')).toBe(
      'Tower will not start: the Site Manager is now the Machine Manager (Codev 4.0.1), and its environment variable was renamed. '
        + 'The old names are no longer read. Use:\n  CODEV_TOWER_SITE_MANAGER → CODEV_TOWER_MACHINE_MANAGER',
    );
  });
});

describe('loadMachineConfig refuses an old setting rather than ignore it', () => {
  it('throws the message, naming the file and both keys', async () => {
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    writeConfig({ shell: { siteManager: 'codex' } });
    const { loadMachineConfig } = await import('../lib/config.js');
    expect(() => loadMachineConfig()).toThrow('~/.codev/config.json: shell.siteManager → shell.machineManager');
  });

  it('reads the new names', async () => {
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    writeConfig({ machineManager: { enabled: false }, shell: { machineManager: 'codex' } });
    const { loadMachineConfig } = await import('../lib/config.js');
    const config = loadMachineConfig();
    expect(config.machineManager?.enabled).toBe(false);
    expect(config.shell?.machineManager).toBe('codex');
  });
});

describe('the old-named role override', () => {
  it('is found in ~/.codev/roles/ and named with the name read now', () => {
    expect(findRetiredRoleOverride(home)).toBeNull();
    const file = path.join(home, '.codev', 'roles', 'site-manager.md');
    fs.writeFileSync(file, 'MY ROLE');
    expect(findRetiredRoleOverride(home)).toBe(file);
    expect(retiredRoleMessage(file, home)).toBe(
      "~/.codev/roles/site-manager.md overrides the Machine Manager's role under its old name, which Codev 4.0.1 no " +
        'longer reads: the Machine Manager starts with the packaged role. Rename it to ~/.codev/roles/machine-manager.md to keep using it.',
    );
  });

  it('is not read: the role resolves to the package skeleton', async () => {
    fs.writeFileSync(path.join(home, '.codev', 'roles', 'site-manager.md'), 'OLD-NAMED ROLE');
    const skeleton = path.join(root, 'skeleton');
    fs.mkdirSync(path.join(skeleton, 'roles'), { recursive: true });
    fs.writeFileSync(path.join(skeleton, 'roles', 'machine-manager.md'), 'SKELETON ROLE');
    const { findMachineManagerRolePath } = await import('../agent-farm/utils/roles.js');
    expect(findMachineManagerRolePath({ homeDir: home, skeletonDir: skeleton })?.source).toBe('bundled');
  });
});

describe("codev doctor's findings", () => {
  it('one per old setting and one for the role override, each with what to rename it to', () => {
    const file = writeConfig({ siteManager: { workspacesDir: '/w' } });
    fs.writeFileSync(path.join(home, '.codev', 'roles', 'site-manager.md'), 'MY ROLE');
    expect(retiredNameFindings([file], home)).toEqual([
      {
        issue: "~/.codev/config.json sets siteManager.workspacesDir, the Machine Manager's old setting name: nothing reads it, and Tower will not start while it is there",
        recommendation: 'rename it to machineManager.workspacesDir',
      },
      {
        issue: "~/.codev/roles/site-manager.md is the Machine Manager's role override under its old name: nothing reads it",
        recommendation: 'rename it to ~/.codev/roles/machine-manager.md',
      },
    ]);
  });

  it('none when only the new names are used', () => {
    const file = writeConfig({ machineManager: { enabled: true } });
    fs.writeFileSync(path.join(home, '.codev', 'roles', 'machine-manager.md'), 'MY ROLE');
    expect(retiredNameFindings([file], home)).toEqual([]);
  });
});

describe("the install's notice never fails the install", () => {
  async function report(load: () => Promise<unknown>): Promise<string> {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => { lines.push(args.join(' ')); });
    try {
      const { reportRetiredNames } = await import('../../scripts/retired-names-notice.mjs');
      await expect(reportRetiredNames(load)).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    return lines.join('\n');
  }

  it('prints each notice', async () => {
    expect(await report(async () => ({ retiredNameNotices: () => ['first', 'second'] }))).toBe('\nfirst\n\n\nsecond\n');
  });

  it('prints nothing when there is nothing to read with yet (no build)', async () => {
    expect(await report(async () => { throw Object.assign(new Error('missing'), { code: 'ERR_MODULE_NOT_FOUND' }); })).toBe('');
  });

  it('says the check did not run, and how to run it, on any other failure', async () => {
    const out = await report(async () => { throw new SyntaxError('Unexpected token'); });
    expect(out).toContain('Codev: could not check ~/.codev');
    expect(out).toContain('(Unexpected token)');
    expect(out).toContain('Run `codev doctor` to check.');
  });
});
