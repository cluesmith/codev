/**
 * Bugfix #2137 — `gitArgv`'s time limit. A command killed by Codev's own limit is reported as a
 * timeout, never as git's refusal; a caller that changes state can ask for no limit at all.
 *
 * A stand-in `git` on PATH sleeps, so nothing here builds a large worktree. POSIX only: the
 * stand-in is a shell script.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitArgv, gitComplaint, type GitArgvResult } from '../lib/git-argv.js';
import { writeShScript } from '../../__tests__/helpers/warm-executables.js';

const isWindows = process.platform === 'win32';

describe.skipIf(isWindows)('bugfix #2137: gitArgv time limit', () => {
  let dir: string;
  let savedPath: string | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2137-'));
    // Sleeps for the seconds given as its first argument, then exits 0.
    writeShScript(path.join(dir, 'git'), '#!/bin/sh\nsleep "$1"\nexit 0\n');
    savedPath = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${savedPath ?? ''}`;
  });

  afterEach(() => {
    process.env.PATH = savedPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a command killed at its limit is worded as a timeout, not as a refusal', async () => {
    const result = await gitArgv(['5'], dir, { timeoutMs: 1000 });
    expect(result.exitCode).toBeNull();
    expect(result.timedOutAfterMs).toBe(1000);
    expect(gitComplaint(result)).toBe('timed out after 1 s');
  });

  it('with no limit (null) a command longer than a short limit runs to the end', async () => {
    const result = await gitArgv(['1.5'], dir, { timeoutMs: null });
    expect(result.exitCode).toBe(0);
    expect(result.timedOutAfterMs).toBeUndefined();
  });

  it('a real non-zero exit is still git\'s own complaint', () => {
    const refused: GitArgvResult = { exitCode: 128, stdout: '', stderr: "fatal: '.builders/x' contains modified or untracked files\n" };
    expect(gitComplaint(refused)).toBe("'.builders/x' contains modified or untracked files");
  });
});
