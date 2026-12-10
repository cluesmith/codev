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

  describe.skipIf(onWindows)('a warm-up run that fails is an error naming the file, and the file never gets its contents', () => {
    // The warm-up always runs `#!/bin/sh\nexit 0`, so a failure needs a stand-in `spawn`.
    async function withSpawn(stand: (real: typeof import('node:child_process')) => unknown, run: (write: typeof writeWarmExecutables) => Promise<void>) {
      vi.resetModules();
      vi.doMock('node:child_process', async (importOriginal) => {
        const real = await importOriginal<typeof import('node:child_process')>();
        return { ...real, spawn: () => stand(real) };
      });
      try {
        await run((await import('./helpers/warm-executables.js')).writeWarmExecutables);
      } finally {
        vi.doUnmock('node:child_process');
        vi.resetModules();
      }
    }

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

  it.runIf(process.platform === 'darwin')('on macOS, a file it wrote runs its first time without the check a fresh file pays', async () => {
    const warm = path.join(dir, 'warm.sh');
    const fresh = path.join(dir, 'fresh.sh');
    // Distinct contents, so neither can be taken for a file the system has seen.
    const body = (tag: string) => `#!/bin/sh\n# ${tag} ${process.pid} ${Date.now()}\nexit 0\n`;
    await writeWarmExecutables({ [warm]: body('warm') });
    fs.writeFileSync(fresh, body('fresh'));
    fs.chmodSync(fresh, 0o755);

    const firstRunMs = (file: string): number => {
      const start = performance.now();
      execFileSync(file);
      return performance.now() - start;
    };
    const warmMs = firstRunMs(warm);
    const freshMs = firstRunMs(fresh);
    // Measured: a fresh file's first run takes 300 ms or more, a warmed one's a few ms.
    expect(
      warmMs,
      `first run of a warmed file ${warmMs.toFixed(0)} ms, of a fresh file ${freshMs.toFixed(0)} ms: ` +
        'either the warm-up no longer takes, or this macOS no longer checks a new file on its first exec',
    ).toBeLessThan(freshMs / 2);
  });
});
