/**
 * Bugfix #2207 — `writeWarmExecutables`: on macOS the first exec of a newly written script takes
 * from about 0.3 s to over 2 s, and tests that ran one under a short limit raced it. The helper
 * writes the file as a stub, runs it once, and gives it its real contents in place.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeWarmExecutables } from './helpers/warm-executables.js';

const onWindows = process.platform === 'win32';

describe('bugfix #2207: writeWarmExecutables', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2207-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('leaves each file with its own contents and mode 0755', async () => {
    const a = path.join(dir, 'a.sh');
    const b = path.join(dir, 'b');
    await writeWarmExecutables({ [a]: '#!/bin/sh\necho "a $1"\n', [b]: '#!/usr/bin/env bash\necho b\n' });
    expect(fs.readFileSync(a, 'utf-8')).toBe('#!/bin/sh\necho "a $1"\n');
    expect(fs.readFileSync(b, 'utf-8')).toBe('#!/usr/bin/env bash\necho b\n');
    if (onWindows) return; // no POSIX modes, and a `#!` file cannot be exec'd
    expect(fs.statSync(a).mode & 0o777).toBe(0o755);
    expect(execFileSync(a, ['x'], { encoding: 'utf-8' })).toBe('a x\n');
    expect(execFileSync(b, { encoding: 'utf-8' })).toBe('b\n');
  });

  describe.skipIf(onWindows)('with a stand-in spawn', () => {
    /** Load the helper with `spawn` replaced by `stand`, which gets the real module and the file asked for. */
    async function withSpawn(
      stand: (real: typeof import('node:child_process'), file: string) => unknown,
      run: (write: typeof writeWarmExecutables) => Promise<void>,
    ) {
      vi.resetModules();
      vi.doMock('node:child_process', async (importOriginal) => {
        const real = await importOriginal<typeof import('node:child_process')>();
        return { ...real, spawn: (file: string) => stand(real, file) };
      });
      try {
        await run((await import('./helpers/warm-executables.js')).writeWarmExecutables);
      } finally {
        vi.doUnmock('node:child_process');
        vi.resetModules();
      }
    }

    // The warm-up must exec the very file the test will run (macOS's first-run cost follows the
    // file's inode), as a stub that exits at once, and only then give it its contents in place.
    it('runs each file once as the exit-at-once stub, then writes its contents into the same file', async () => {
      const a = path.join(dir, 'a.sh');
      const b = path.join(dir, 'b.sh');
      const runs: { file: string; content: string; mode: number; ino: number }[] = [];
      await withSpawn((real, file) => {
        const st = fs.statSync(file);
        runs.push({ file, content: fs.readFileSync(file, 'utf-8'), mode: st.mode & 0o777, ino: st.ino });
        return real.spawn('/bin/sh', ['-c', 'exit 0'], { stdio: 'ignore' });
      }, async (write) => {
        await write({ [a]: 'contents of a', [b]: 'contents of b' });
      });
      expect(runs.map((r) => r.file).sort()).toEqual([a, b].sort());
      for (const r of runs) {
        expect(r.content).toBe('#!/bin/sh\nexit 0\n');
        expect(r.mode).toBe(0o755);
        expect(fs.statSync(r.file).ino, `${r.file} was replaced by a new file after its warm-up`).toBe(r.ino);
      }
      expect(fs.readFileSync(a, 'utf-8')).toBe('contents of a');
      expect(fs.readFileSync(b, 'utf-8')).toBe('contents of b');
    });

    describe('a warm-up run that fails is an error naming the file, and the file never gets its contents', () => {
      it('when it exits non-zero', async () => {
        const file = path.join(dir, 'x.sh');
        await withSpawn((real) => real.spawn('/bin/sh', ['-c', 'exit 3'], { stdio: 'ignore' }), async (write) => {
          await expect(write({ [file]: 'real' })).rejects.toThrow(`the warm-up run of ${file} ended with exit code 3`);
        });
        expect(fs.readFileSync(file, 'utf-8')).not.toBe('real');
      });

      it('when it cannot start', async () => {
        const file = path.join(dir, 'x.sh');
        await withSpawn((real) => real.spawn(path.join(dir, 'missing'), [], { stdio: 'ignore' }), async (write) => {
          await expect(write({ [file]: 'real' })).rejects.toThrow('ENOENT');
        });
        expect(fs.readFileSync(file, 'utf-8')).not.toBe('real');
      });
    });
  });
});
