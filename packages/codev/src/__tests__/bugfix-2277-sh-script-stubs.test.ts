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
