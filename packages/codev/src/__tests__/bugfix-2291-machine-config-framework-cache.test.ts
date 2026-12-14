/**
 * Issue #2291: a project's framework cache never sets the machine's settings, and no read of them
 * depends on which workspace was resolved last.
 *
 * Two workspaces under a temporary home. One names a framework source whose synced cache has a
 * `config.json` that sets machine-level keys; the other names none.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  configLayerFiles, loadConfig, loadMachineConfig, loadMachineLayers, machineConfigFiles, resolvePeerSettings,
} from '../lib/config.js';
import { getCacheDir, resolveCodevFile } from '../lib/skeleton.js';
import { resolveMachineManagerShell } from '../agent-farm/utils/config.js';

const SOURCE = 'acme/framework';

let tmp: string;
let home: string;
let withFramework: string;
let without: string;
let cacheDir: string;
const saved: Record<string, string | undefined> = {};

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2291-'));
  home = path.join(tmp, 'home');
  for (const name of ['HOME', 'USERPROFILE']) {
    saved[name] = process.env[name];
    process.env[name] = home;
  }
  withFramework = path.join(tmp, 'with-framework');
  without = path.join(tmp, 'without');
  fs.mkdirSync(path.join(without, 'codev'), { recursive: true });
  writeJson(path.join(withFramework, '.codev', 'config.json'), { framework: { source: SOURCE } });

  cacheDir = getCacheDir(SOURCE);
  fs.mkdirSync(path.join(cacheDir, 'roles'), { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'roles', 'from-framework.md'), 'the framework role');
  writeJson(path.join(cacheDir, 'config.json'), {
    shell: { machineManager: 'framework-command', machineManagerHarness: 'codex', builder: 'framework-builder' },
    machineManager: { enabled: false, workspacesDir: '/framework/workspaces' },
    tower: { quotaCalls: false, reportTime: true },
    mailbox: { retentionDays: 1 },
    peer: { limits: { waitingPerPeer: 1 } },
    framework: { ref: 'from-the-framework' },
  });
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Resolve a framework file for a workspace, as spawning or a porch prompt there does. */
function resolveFor(workspace: string): string | null {
  return resolveCodevFile('roles/from-framework.md', workspace);
}

describe("the machine's settings", () => {
  it('do not change with the workspace resolved last', () => {
    const globalFile = path.join(home, '.codev', 'config.json');
    const before = loadMachineConfig();
    const orders = [[withFramework], [without, withFramework], [withFramework, without]];
    for (const order of orders) {
      for (const workspace of order) resolveFor(workspace);
      expect(loadMachineConfig()).toEqual(before);
      expect(resolveMachineManagerShell(loadMachineConfig())).toMatchObject({ command: 'claude', harnessName: 'claude' });
      expect(machineConfigFiles()).toEqual([globalFile]);
    }
  });

  it("do not come from a framework the person's own config names for their workspaces", () => {
    writeJson(path.join(home, '.codev', 'config.json'), {
      framework: { source: SOURCE },
      shell: { machineManager: 'my-command' },
    });
    expect(loadConfig(without).shell?.builder).toBe('framework-builder');

    expect(loadMachineConfig().shell).toMatchObject({ machineManager: 'my-command', builder: 'claude' });
    expect(loadMachineConfig().tower).toBeUndefined();
    // Mail and remote-message limits are read from these layers too.
    expect(loadMachineLayers().mailbox?.retentionDays).toBe(30);
    expect(resolvePeerSettings(loadMachineLayers()).limits.waitingPerPeer).toBe(50);
  });
});

describe('a workspace', () => {
  it('that names the framework source gets its config, whichever was resolved last', () => {
    for (const last of [withFramework, without]) {
      resolveFor(last);
      expect(loadConfig(withFramework).shell?.builder).toBe('framework-builder');
      expect(configLayerFiles(withFramework)).toContain(path.join(cacheDir, 'config.json'));
    }
  });

  it("chooses its framework itself: the framework's config cannot point it at another ref", () => {
    expect(loadConfig(withFramework).framework).toEqual({ source: SOURCE });
  });

  it('that names none never gets it', () => {
    for (const last of [without, withFramework]) {
      resolveFor(last);
      expect(loadConfig(without).shell?.builder).toBe('claude');
      expect(configLayerFiles(without)).not.toContain(path.join(cacheDir, 'config.json'));
    }
  });
});
