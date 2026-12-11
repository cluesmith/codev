/**
 * Spec 2178 R2: `afx profiles --json`. `default` first, once per role, naming its `shell.*` settings
 * and their files; then each profile with its file. `startsHere` is R4's verdict with R3 left out;
 * `why` is the refusal, or for `default` its held-mail notice. HOME and the workspace are throwaway
 * directories; the program lookup is injected.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setFrameworkCacheDir } from '../../lib/skeleton.js';
import { listLaunchProfiles } from '../commands/profiles.js';

let tmp: string;
let home: string;
let workspace: string;
const saved: Record<string, string | undefined> = {};

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

const machineFile = () => path.join(home, '.codev', 'config.json');
const workspaceFile = () => path.join(workspace, '.codev', 'config.json');

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2178-afx-profiles-'));
  home = path.join(tmp, 'home');
  workspace = path.join(tmp, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  for (const name of ['HOME', 'USERPROFILE']) saved[name] = process.env[name];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  setFrameworkCacheDir(null);
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const KEYS = ['name', 'for', 'harness', 'choose', 'definedIn', 'startsHere', 'why'];

describe('Spec 2178 R2: afx profiles --json', () => {
  it('lists default once per role first, then each profile, in the stated shape', () => {
    writeJson(machineFile(), { profiles: { opus: { command: 'claude --model opus', harness: 'claude', for: ['architect'] } } });
    writeJson(workspaceFile(), {
      shell: { builder: 'codex', builderHarness: 'codex' },
      harness: { agy: { roleArgs: ['--role-file', '${ROLE_FILE}'], roleScriptFragment: '' } },
      profiles: {
        agy: { command: 'agy --model m', harness: 'agy', for: ['architect'], choose: 'person' },
        codex: { command: 'codex', harness: 'codex' },
      },
    });
    const entries = listLaunchProfiles(workspace, () => '/stand-ins/x');
    for (const e of entries) expect(Object.keys(e).sort()).toEqual([...KEYS].sort());
    expect(entries.map((e) => [e.name, e.for])).toEqual([
      ['default', ['builder']],
      ['default', ['architect']],
      ['opus', ['architect']],
      ['agy', ['architect']],
      ['codex', ['builder', 'architect']],
    ]);
    const [builderDefault, architectDefault, opus, agy, codex] = entries;
    expect(builderDefault).toMatchObject({
      harness: 'codex',
      choose: 'anyone',
      definedIn: `shell.builder from ${workspaceFile()}; shell.builderHarness from ${workspaceFile()}`,
      startsHere: true,
      why: null,
    });
    expect(architectDefault).toMatchObject({ harness: 'claude', definedIn: 'shell.architect from the built-in default', startsHere: true, why: null });
    expect(opus).toMatchObject({ harness: 'claude', choose: 'anyone', definedIn: machineFile(), startsHere: true, why: null });
    // R3 is reported as `choose`, not as a refusal.
    expect(agy).toMatchObject({ harness: 'agy', choose: 'person', definedIn: workspaceFile(), startsHere: true, why: null });
    expect(codex).toMatchObject({ definedIn: workspaceFile(), startsHere: true });
  });

  it('gives the refusal as why, naming the role, for a profile that would not start here', () => {
    writeJson(workspaceFile(), {
      profiles: {
        oc: { command: 'opencode', harness: 'opencode', for: ['builder'] },
        both: { command: 'claude', harness: 'claude' },
      },
    });
    const entries = listLaunchProfiles(workspace, (p) => (p === 'claude' ? null : '/stand-ins/x'));
    const oc = entries.find((e) => e.name === 'oc')!;
    expect(oc.startsHere).toBe(false);
    expect(oc.why).toContain('Codev cannot deliver messages to it');
    const both = entries.find((e) => e.name === 'both')!;
    expect(both.startsHere).toBe(false);
    expect(both.why).toMatch(/^As a builder: .*not installed here/);
  });

  it('gives default\'s held-mail notice as its why, and null harness when its command names none', () => {
    writeJson(workspaceFile(), { shell: { architect: '/opt/wrapper.sh' } });
    const architectDefault = listLaunchProfiles(workspace, () => '/x').find((e) => e.name === 'default' && e.for[0] === 'architect')!;
    expect(architectDefault.harness).toBeNull();
    expect(architectDefault.startsHere).toBe(true);
    expect(architectDefault.why).toContain('Messages to the architect will be held (no-profile)');
  });

  it('reports a default whose harness is retired as not starting here', () => {
    writeJson(workspaceFile(), { shell: { builder: 'gemini' } });
    const builderDefault = listLaunchProfiles(workspace, () => '/x')[0];
    expect(builderDefault.startsHere).toBe(false);
    expect(builderDefault.why?.toLowerCase()).toContain('retired');
  });
});
