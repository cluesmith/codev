/**
 * Bugfix #2277: a stub a test runs is never a new executable file. macOS checks each new one before
 * its first run, one at a time for the whole machine, so on a busy machine tests that each wrote and
 * ran their own stub waited seconds for it and ran past their time.
 *
 * What is pinned is the file that gets executed (its inode, which is what macOS's check follows),
 * not a time: a time would pass or fail with the machine.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture } from '../commands/check/__tests__/helpers/git-fixture.js';
import { workflowRunsOverride } from '../commands/check/__tests__/helpers/deploy-fixture.js';
import { commitChecksOverride, prViewOverride } from '../commands/check/__tests__/helpers/pr-fixture.js';
import { createStubBin } from '../commands/check/__tests__/helpers/stub-bin.js';
import { prSearchOverride } from '../commands/check/__tests__/helpers/worktree-fixture.js';
import { createStubAgy } from '../agent-farm/__tests__/helpers/stub-agy.js';
import { createStubClaude } from './helpers/stub-claude.js';
import { writeShScript } from './helpers/warm-executables.js';

const COMMITTED = path.join(import.meta.dirname, 'helpers', 'run-beside.sh');

describe('bugfix #2277: writeShScript', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2277-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')('runs the script by its path and from PATH, with its arguments, input and exit code', () => {
    writeShScript(path.join(dir, 'tool'), '#!/bin/sh\nread line\necho "$1|$2|$line|$(dirname "$0")"\nexit 3\n');
    for (const command of [path.join(dir, 'tool'), 'tool']) {
      const run = spawnSync(command, ['a b', ''], { input: 'in\n', encoding: 'utf-8', env: { PATH: `${dir}${path.delimiter}${process.env.PATH}` } });
      expect([run.stdout, run.status]).toEqual([`a b||in|${dir}\n`, 3]);
    }
  });

  it.skipIf(process.platform === 'win32')('written again at the same path, it runs the new script, and the committed one is untouched', () => {
    const before = fs.readFileSync(COMMITTED, 'utf-8');
    const tool = path.join(dir, 'tool');
    writeShScript(tool, '#!/bin/sh\necho one\n');
    writeShScript(tool, '#!/bin/sh\necho two\n');
    expect(execFileSync(tool, { encoding: 'utf-8' })).toBe('two\n');
    expect(fs.readFileSync(COMMITTED, 'utf-8')).toBe(before);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a write to the stub itself fails: it would change the script every other test runs', () => {
    const tool = path.join(dir, 'tool');
    writeShScript(tool, '#!/bin/sh\necho one\n');
    expect(() => fs.writeFileSync(tool, '#!/bin/sh\necho two\n')).toThrow(/EACCES/);
  });

  it('refuses a script that sh would not be what runs', () => {
    expect(() => writeShScript(path.join(dir, 'tool'), '#!/usr/bin/env bash\necho x\n')).toThrow(/must start with #!\/bin\/sh/);
  });

  it.skipIf(process.platform === 'win32')('every stub of the check, consult, doctor and agy quota tests executes the one committed file', async () => {
    const fx = createFixture();
    const claude = createStubClaude();
    try {
      const bin = await createStubBin(path.join(fx.root, 'bin'));
      const stubs = [
        claude.bin, createStubAgy(path.join(fx.root, 'agy')).bin, path.join(bin.dir, 'git'), path.join(bin.dir, 'gh'),
        prViewOverride(fx).script, commitChecksOverride(fx).script, workflowRunsOverride(fx).script, prSearchOverride(fx).script,
      ];
      const committed = fs.statSync(COMMITTED).ino;
      expect(stubs.filter((stub) => fs.statSync(stub).ino !== committed)).toEqual([]);
    } finally {
      claude.cleanup();
      fx.cleanup();
    }
  });
});

/** Files that may still write an executable themselves, and why. */
const MAY_WRITE_EXECUTABLES: Record<string, string> = {
  '__tests__/helpers/warm-executables.ts': 'the helper',
  'agent-farm/__tests__/spec-2104-archive.test.ts': 'the mode is what it tests; the file is never run',
  'agent-farm/__tests__/helpers/agent-stand-in.ts': 'end-to-end tests only: written once a file, and not timed',
  'agent-farm/__tests__/helpers/machine-manager-test-tower.ts': 'end-to-end tests only: written once a file, and not timed',
  'agent-farm/__tests__/helpers/two-towers.ts': 'end-to-end tests only: written once a file, and not timed',
};

/** The places in `source` that write a file and give it an executable mode, as `line: text`. */
function executableWrites(source: string): string[] {
  const runs = (mode: string) => (Number.parseInt(mode, 8) & 0o111) !== 0;
  const at = (index: number) => {
    const line = source.slice(0, index).split('\n').length;
    return `${line}: ${source.split('\n')[line - 1].trim()}`;
  };
  return [
    ...[...source.matchAll(/mode: 0o([0-7]+)/g)].filter((m) => runs(m[1]) && !/mkdir/.test(at(m.index))),
    // A chmod counts when the same file writes that path: the others give a directory its mode back.
    ...[...source.matchAll(/chmodSync\((.+), (?:0o|')([0-7]+)'?\)/g)].filter((m) =>
      runs(m[2]) && source.replace(/writeFileSync\(\s+/g, 'writeFileSync(').includes(`writeFileSync(${m[1]},`)),
  ].map((m) => at(m.index));
}

describe('bugfix #2277: no unit test writes a new executable file', () => {
  it('finds one written with its mode, and one given its mode after', () => {
    expect(executableWrites("fs.writeFileSync(\n  bin,\n  SOURCE,\n  { mode: 0o755 },\n);")).toEqual(['4: { mode: 0o755 },']);
    for (const mode of ['0o755', "'755'"]) {
      expect(executableWrites(`writeFileSync(join(a, 'b'), S);\nchmodSync(join(a, 'b'), ${mode});`)).toHaveLength(1);
    }
    expect(executableWrites("mkdirSync(d, { mode: 0o700 });\nchmodSync(d, 0o755);\nwriteFileSync(f, S, { mode: 0o600 });")).toEqual([]);
  });

  it('a stand-in program goes through writeShScript or writeNodeScript', () => {
    const src = path.join(import.meta.dirname, '..');
    const found: Record<string, string[]> = {};
    for (const entry of ['../vitest-setup.ts', ...fs.readdirSync(src, { recursive: true, encoding: 'utf-8' })]) {
      const name = entry.split(path.sep).join('/');
      if (!/(^|\/)(__tests__\/.*|vitest-setup)\.ts$/.test(name) || /\/e2e\/|\.e2e\.test\.ts$/.test(name)) continue;
      if (path.join(src, entry) === import.meta.filename) continue;
      const writes = executableWrites(fs.readFileSync(path.join(src, entry), 'utf-8'));
      if (writes.length > 0) found[name] = writes;
    }
    // On macOS the first run of a new executable waits its turn behind every other one on the machine.
    expect(Object.fromEntries(Object.entries(found).filter(([name]) => !(name in MAY_WRITE_EXECUTABLES)))).toEqual({});
    expect(Object.keys(found).sort()).toEqual(Object.keys(MAY_WRITE_EXECUTABLES).sort());
  });
});
