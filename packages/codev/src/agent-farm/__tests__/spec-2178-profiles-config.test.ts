/**
 * Spec 2178 R1: launch profiles in the config layers. A profile defined in machine config,
 * replaced whole in workspace config and removed by `null` in the local file resolves as stated,
 * and every malformed shape fails the load naming the profile and the file.
 *
 * HOME is a throwaway directory, as `src/__tests__/config.test.ts` makes it; the framework cache is
 * off.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configLayerFiles, loadConfig } from '../../lib/config.js';
import { setFrameworkCacheDir } from '../../lib/skeleton.js';
import { profilesOf } from '../utils/launch-profiles.js';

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
const localFile = () => path.join(workspace, '.codev', 'config.local.json');

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2178-profiles-'));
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

describe('Spec 2178 R1: layering', () => {
  it('replaces a profile whole in a higher layer, never merging its keys', () => {
    writeJson(machineFile(), {
      profiles: { codex: { command: 'codex -m gpt-5', harness: 'codex', for: ['builder'], choose: 'person' } },
    });
    writeJson(workspaceFile(), { profiles: { codex: { command: ['codex'], harness: 'codex' } } });
    const [codex] = profilesOf(loadConfig(workspace));
    // The machine layer's `for` and `choose` do not survive into the workspace's entry.
    expect(codex).toEqual({ name: 'codex', command: ['codex'], harness: 'codex', for: ['builder', 'architect'], choose: 'anyone' });
  });

  it('keeps names defined in one layer only, and a null in the local file removes one', () => {
    writeJson(machineFile(), { profiles: { opus: { command: 'claude --model opus', harness: 'claude' } } });
    writeJson(workspaceFile(), { profiles: { codex: { command: 'codex', harness: 'codex' } } });
    writeJson(localFile(), { profiles: { opus: null } });
    expect(profilesOf(loadConfig(workspace)).map((p) => p.name)).toEqual(['codex']);
  });

  it('removes a profile with null even when no lower layer defines one', () => {
    writeJson(workspaceFile(), { profiles: { gone: null, kept: { command: 'codex', harness: 'codex' } } });
    expect(profilesOf(loadConfig(workspace)).map((p) => p.name)).toEqual(['kept']);
  });

  it('splits a string command on whitespace and keeps an array word containing a space', () => {
    writeJson(workspaceFile(), {
      profiles: {
        spaced: { command: ['agy', '--model', 'a model', '--x'], harness: 'agy' },
        split: { command: '  claude   --model  opus ', harness: 'claude' },
      },
    });
    const byName = Object.fromEntries(profilesOf(loadConfig(workspace)).map((p) => [p.name, p.command]));
    expect(byName.spaced).toEqual(['agy', '--model', 'a model', '--x']);
    expect(byName.split).toEqual(['claude', '--model', 'opus']);
  });

  it('lists the files it reads, lowest precedence first', () => {
    writeJson(workspaceFile(), {});
    writeJson(localFile(), {});
    expect(configLayerFiles(workspace)).toEqual([machineFile(), workspaceFile(), localFile()]);
  });
});

describe('Spec 2178 R1: a malformed profile fails the load, naming the profile and the file', () => {
  const cases: Array<[string, string, unknown, string]> = [
    ['a missing command', 'p', { harness: 'claude' }, 'missing required "command"'],
    ['an empty command', 'p', { command: '   ', harness: 'claude' }, '"command" is empty'],
    ['an empty command array', 'p', { command: [], harness: 'claude' }, '"command" is empty'],
    ['a non-string word', 'p', { command: ['claude', 3], harness: 'claude' }, 'word 2 is not a string'],
    ['a command of the wrong type', 'p', { command: 5, harness: 'claude' }, '"command" must be a string or an array of strings'],
    ['an empty program word', 'p', { command: ['', '--x'], harness: 'claude' }, '"command" has no program'],
    ['a $ in a word', 'p', { command: ['claude', '--x', '$HOME'], harness: 'claude' }, 'word 3 contains "$"'],
    ['a backtick in a word', 'p', { command: 'claude `id`', harness: 'claude' }, 'word 2 contains a backtick'],
    ['a missing harness', 'p', { command: 'claude' }, 'missing required "harness"'],
    ['an empty harness', 'p', { command: 'claude', harness: ' ' }, 'missing required "harness"'],
    ['a bad for', 'p', { command: 'claude', harness: 'claude', for: ['shell'] }, '"for" must be'],
    ['an empty for', 'p', { command: 'claude', harness: 'claude', for: [] }, '"for" must be'],
    ['a bad choose', 'p', { command: 'claude', harness: 'claude', choose: 'agent' }, '"choose" must be'],
    ['an unknown key (no env field)', 'p', { command: 'claude', harness: 'claude', env: { A: 'b' } }, 'unknown key "env"'],
    ['a non-object', 'p', 'claude', 'expected an object'],
    ['an upper-case name', 'Opus', { command: 'claude', harness: 'claude' }, 'lowercase letters, digits and hyphens'],
    ['a name over 32', 'a'.repeat(33), { command: 'claude', harness: 'claude' }, 'at most 32'],
    ['the reserved default', 'default', { command: 'claude', harness: 'claude' }, '"default" is reserved'],
    ['the reserved one-off', 'one-off', { command: 'claude', harness: 'claude' }, '"one-off" is reserved'],
  ];

  for (const [label, name, value, words] of cases) {
    it(`refuses ${label}`, () => {
      writeJson(workspaceFile(), { profiles: { [name]: value } });
      expect(() => loadConfig(workspace)).toThrow(`Profile "${name}" in ${workspaceFile()}`);
      expect(() => loadConfig(workspace)).toThrow(words);
    });
  }

  it('names the machine file for a malformed machine profile', () => {
    writeJson(machineFile(), { profiles: { bad: { command: 'claude' } } });
    expect(() => loadConfig(workspace)).toThrow(`Profile "bad" in ${machineFile()}`);
  });

  it('names the local file for a malformed local profile', () => {
    writeJson(localFile(), { profiles: { bad: { harness: 'claude' } } });
    expect(() => loadConfig(workspace)).toThrow(`Profile "bad" in ${localFile()}`);
  });

  it('refuses a profiles section that is not an object', () => {
    writeJson(workspaceFile(), { profiles: ['codex'] });
    expect(() => loadConfig(workspace)).toThrow(`"profiles" in ${workspaceFile()} must be an object`);
  });
});
