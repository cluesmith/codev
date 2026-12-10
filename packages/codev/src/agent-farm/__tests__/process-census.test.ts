/**
 * Issue #1227: process-census.ts — the shared ps snapshot backing both the
 * shellper husk sweep and fleet-RSS observability.
 *
 * Mocks `execFile`'s callback form directly (not `util.promisify`), matching
 * cleanup-shellper-kill.test.ts's established pattern for this codebase's
 * async-execFile convention.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { listProcessCensus } from '../servers/process-census.js';
import { processes } from '../../lib/platform/processes.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return {
    ...actual,
    execFile: vi.fn(),
    execFileSync: vi.fn(),
  };
});

const mockExecFile = vi.mocked(execFile);
const mockExecFileSync = vi.mocked(execFileSync);

/**
 * `ps` answers the census's table with `stdout`, and its second read (#2201), each process's
 * program, with `programs` (by default none: no process's program read).
 */
function simulatePsOutput(stdout: string, programs: string | Error = ''): void {
  mockExecFile.mockImplementation((_cmd, args, _opts, callback) => {
    const done = callback as (err: Error | null, stdout: string) => void;
    if ((args as readonly string[]).includes('pid=,ucomm=')) {
      if (programs instanceof Error) done(programs, '');
      else done(null, programs);
    } else {
      done(null, stdout);
    }
    return {} as ReturnType<typeof execFile>;
  });
}

function simulatePsError(): void {
  mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
    (callback as (err: Error | null, stdout: string) => void)(new Error('ps failed'), '');
    return {} as ReturnType<typeof execFile>;
  });
}

afterEach(() => {
  vi.clearAllMocks();
});

// These tests drive the POSIX branch (ps output from a mocked execFile), so
// force the platform seam to linux; on a win32 host the code would otherwise take its
// Windows branch.
beforeEach(() => {
  forceHostPlatform('linux');
});

describe('listProcessCensus (Issue #1227)', () => {
  it('parses pid, ppid, rss, and full argv from ps output', async () => {
    simulatePsOutput(
      '12345     1  34816 node /opt/codev/dist/terminal/shellper-main.js {"cwd":"/ws"}\n' +
      '   99  12345    512 /bin/bash -c echo hi\n',
    );

    const entries = await listProcessCensus();

    expect(entries).toEqual([
      { pid: 12345, ppid: 1, rssKb: 34816, cmdline: 'node /opt/codev/dist/terminal/shellper-main.js {"cwd":"/ws"}' },
      { pid: 99, ppid: 12345, rssKb: 512, cmdline: '/bin/bash -c echo hi' },
    ]);
  });

  it('invokes ps with -A -ww -eo pid=,ppid=,rss=,args= for full, untruncated argv', async () => {
    simulatePsOutput('');

    await listProcessCensus();

    expect(mockExecFile).toHaveBeenCalledWith(
      'ps',
      ['-A', '-ww', '-eo', 'pid=,ppid=,rss=,args='],
      expect.objectContaining({ timeout: 5000 }),
      expect.any(Function),
    );
  });

  it('skips malformed lines rather than throwing', async () => {
    simulatePsOutput(
      'not-a-pid-line\n' +
      '12345     1  34816 node /path/to/thing\n' +
      '\n',
    );

    const entries = await listProcessCensus();

    expect(entries).toEqual([
      { pid: 12345, ppid: 1, rssKb: 34816, cmdline: 'node /path/to/thing' },
    ]);
  });

  it('returns an empty array for empty ps output', async () => {
    simulatePsOutput('');

    expect(await listProcessCensus()).toEqual([]);
  });

  it('resolves to an empty array (never rejects) when ps itself fails', async () => {
    simulatePsError();

    await expect(listProcessCensus()).resolves.toEqual([]);
  });

  it('preserves a JSON-blob argv containing many spaces', async () => {
    const argv = 'node shellper-main.js {"cwd":"/ws","env":{"PATH":"/usr/bin:/bin"},"args":["a","b"]}';
    simulatePsOutput(`  555     1   1024 ${argv}\n`);

    const entries = await listProcessCensus();

    expect(entries).toEqual([{ pid: 555, ppid: 1, rssKb: 1024, cmdline: argv }]);
  });

  // Regression (codex #1227 PR review): listProcessCensus() is called from
  // handleHealthCheck() on the `/health` HTTP path. A synchronous execFileSync
  // there blocks Tower's entire event loop — freezing every open terminal's
  // WebSocket traffic — for the duration of the `ps` call, on every request.
  // This pins the non-blocking contract structurally (never invoking the sync
  // API) rather than via a timing assertion, which would be flaky.
  it('never calls the synchronous execFileSync API', async () => {
    simulatePsOutput('12345     1  34816 node shellper-main.js\n');

    await listProcessCensus();

    expect(mockExecFileSync).not.toHaveBeenCalled();
    // The table, and what each process runs (#2201).
    expect(mockExecFile).toHaveBeenCalledTimes(2);
  });
});

describe('the census reads what each process runs (#2201)', () => {
  const TABLE =
    '12345     1  34816 /opt/homebrew/bin/node /opt/codev/dist/terminal/shellper-main.js {"cwd":"/ws"}\n' +
    '  200     1    512 /usr/local/bin/helper launch /usr/bin/node /opt/codev/shellper-main.js {"cwd":"/ws"}\n' +
    '  300     1    512 /bin/zsh -l\n';

  it('reads every process\'s executable name with ps -A -o pid=,ucomm=, the name the last column', async () => {
    simulatePsOutput('');
    await listProcessCensus();
    expect(mockExecFile).toHaveBeenCalledWith('ps', ['-A', '-o', 'pid=,ucomm='], expect.objectContaining({ timeout: 5000 }), expect.any(Function));
  });

  it('joins the two reads by pid; a name with a space reads whole', async () => {
    simulatePsOutput(TABLE, '12345 node\n  200 helper\n  300 my shell  \n');
    const entries = await listProcessCensus();
    expect(entries.map((e) => [e.pid, e.program])).toEqual([[12345, 'node'], [200, 'helper'], [300, 'my shell']]);
  });

  it('a pid the second read did not list has no program', async () => {
    simulatePsOutput(TABLE, '12345 node\n');
    const entries = await listProcessCensus();
    expect(entries.find((e) => e.pid === 200)).not.toHaveProperty('program');
  });

  it('a failed second read leaves the table without programs, never empty', async () => {
    simulatePsOutput(TABLE, new Error('ps failed'));
    const entries = await listProcessCensus();
    expect(entries).toHaveLength(3);
    expect(entries.every((e) => e.program === undefined)).toBe(true);
  });

  it('the strict read rejects when the second read fails: not a table of no shellpers', async () => {
    simulatePsOutput(TABLE, new Error('ps failed'));
    await expect(processes().strictCensus(1000)).rejects.toThrow(/ps failed/);
  });

  it('the strict read joins both reads', async () => {
    simulatePsOutput(TABLE, '12345 node\n  200 helper\n');
    const entries = await processes().strictCensus(1000);
    expect(entries.map((e) => e.program)).toEqual(['node', 'helper', undefined]);
  });
});
