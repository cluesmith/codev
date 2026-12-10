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
import { readlink } from 'node:fs/promises';
import { listProcessCensus } from '../servers/process-census.js';
import { processes } from '../../lib/platform/processes.js';
import { PROGRAM_ARGS, programOfExeLink } from '../../lib/platform/posix/processes.js';
import { isShellperProcess, isUnreadShellper, shellpersOfTower } from '../../terminal/shellper-cmdline.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

// Linux reads each shellper-shaped line's program from `/proc/<pid>/exe` (#2201); its tests answer
// that link. No other test here reaches it.
vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, readlink: vi.fn() };
});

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
// force the platform seam to a POSIX host; on a win32 host the code would otherwise take its
// Windows branch. darwin, because there the census's program read is `ps -o ucomm` (#2201), which
// the mocked execFile answers; Linux reads `/proc/<pid>/exe` instead, tested on its own.
beforeEach(() => {
  forceHostPlatform('darwin');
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

  it('macOS: reads every process\'s executable name with ps -A -o pid=,ucomm=, the name the last column', async () => {
    simulatePsOutput(TABLE);
    await listProcessCensus();
    expect(mockExecFile).toHaveBeenCalledWith('ps', ['-A', '-o', 'pid=,ucomm='], expect.objectContaining({ timeout: 5000 }), expect.any(Function));
  });

  it('reads the programs after the table, so a process started meanwhile is not named as unread', async () => {
    let answerTable: (() => void) | null = null;
    mockExecFile.mockImplementation((_cmd, args, _opts, callback) => {
      const done = callback as (err: Error | null, stdout: string) => void;
      if ((args as readonly string[]).includes('pid=,ucomm=')) done(null, '12345 node\n');
      else answerTable = () => done(null, TABLE);
      return {} as ReturnType<typeof execFile>;
    });
    const census = listProcessCensus();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockExecFile.mock.calls.map((call) => call[1])).toEqual([['-A', '-ww', '-eo', 'pid=,ppid=,rss=,args=']]);
    answerTable!();
    expect((await census).map((e) => e.program)).toEqual(['node', undefined, undefined]);
    expect(mockExecFile.mock.calls.map((call) => call[1])).toEqual([['-A', '-ww', '-eo', 'pid=,ppid=,rss=,args='], PROGRAM_ARGS]);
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

describe('Linux: the census reads the program from /proc/<pid>/exe (#2201)', () => {
  // Not `ps -o ucomm`: on Linux that is the main thread's name, and Node v26.15.0 names its main
  // thread `node-MainThread`. The kernel's link to the executable cannot be renamed.
  const SOCKET_DIR = '/home/me/.codev/run';
  const CONFIG = `{"cwd":"/ws","socketPath":"${SOCKET_DIR}/shellper-1.sock"}`;
  const TABLE =
    `12345     1  34816 /opt/hostedtoolcache/node/26.15.0/x64/bin/node /opt/codev/dist/terminal/shellper-main.js ${CONFIG}\n` +
    `  200     1    512 /usr/local/bin/helper launch /usr/bin/node /opt/codev/shellper-main.js ${CONFIG}\n` +
    '  300     1    512 /bin/zsh -l\n' +
    `  400     1    512 claude --model opus Fix: node /opt/codev/dist/terminal/shellper-main.js ${CONFIG}\n`;

  beforeEach(() => {
    forceHostPlatform('linux');
  });

  /** `/proc/<pid>/exe` answering each pid's link, or failing with an errno code. */
  function exeLinks(links: Record<number, string | { code: string }>): void {
    vi.mocked(readlink).mockImplementation((async (link: string) => {
      const pid = Number(/^\/proc\/(\d+)\/exe$/.exec(String(link))?.[1]);
      const answer = links[pid];
      if (answer === undefined || typeof answer !== 'string') {
        throw Object.assign(new Error(`${answer?.code ?? 'ENOENT'}: ${link}`), { code: answer?.code ?? 'ENOENT' });
      }
      return answer;
    }) as unknown as typeof readlink);
  }

  it('reads the link only for lines that name the shellper script, and never asks ps for ucomm', async () => {
    simulatePsOutput(TABLE, new Error('ucomm must not be read on Linux'));
    exeLinks({ 12345: '/opt/hostedtoolcache/node/26.15.0/x64/bin/node', 200: '/usr/local/bin/helper', 400: '/usr/lib/claude/claude' });
    const entries = await processes().strictCensus(1000);
    expect(vi.mocked(readlink).mock.calls.map((call) => call[0]).sort()).toEqual(['/proc/12345/exe', '/proc/200/exe', '/proc/400/exe']);
    expect(mockExecFile.mock.calls.some((call) => (call[1] as string[]).includes('pid=,ucomm='))).toBe(false);
    expect(entries.map((e) => [e.pid, e.program])).toEqual([[12345, 'node'], [200, 'helper'], [300, undefined], [400, 'claude']]);
    expect(entries.filter((e) => isShellperProcess(e, false)).map((e) => e.pid)).toEqual([12345]);
  });

  it('a runtime replaced while the shellper runs (a Node upgrade under a running Tower): " (deleted)" is dropped', async () => {
    simulatePsOutput(TABLE);
    exeLinks({ 12345: '/opt/hostedtoolcache/node/26.15.0/x64/bin/node (deleted)', 200: '/usr/local/bin/helper', 400: '/usr/lib/claude/claude' });
    const entries = await processes().strictCensus(1000);
    expect(entries[0].program).toBe('node');
    expect(shellpersOfTower(entries, SOCKET_DIR)).toEqual({ ours: [12345], others: [], unread: [] });
  });

  it.each([
    ['another user\'s process', 'EACCES'],
    ['a process gone since the table was read', 'ENOENT'],
  ])('%s (%s): no program, so unread: named, never stopped, never counted as ours', async (_name, code) => {
    simulatePsOutput(TABLE);
    exeLinks({ 12345: { code }, 200: '/usr/local/bin/helper', 400: '/usr/lib/claude/claude' });
    const entries = await processes().strictCensus(1000);
    expect(entries[0]).not.toHaveProperty('program');
    expect(isShellperProcess(entries[0], false)).toBe(false);
    expect(isUnreadShellper(entries[0], false)).toBe(true);
    expect(shellpersOfTower(entries, SOCKET_DIR)).toEqual({ ours: [], others: [], unread: [12345] });
  });

  it('any other error fails the read: the strict census rejects, the lenient one keeps its table without programs', async () => {
    simulatePsOutput(TABLE);
    exeLinks({ 12345: { code: 'EIO' }, 200: '/usr/local/bin/helper', 400: '/usr/lib/claude/claude' });
    await expect(processes().strictCensus(1000)).rejects.toThrow(/could not read \/proc\/12345\/exe/);
    const entries = await listProcessCensus();
    expect(entries).toHaveLength(4);
    expect(entries.every((e) => e.program === undefined)).toBe(true);
  });
});

describe("programOfExeLink: the file name a /proc/<pid>/exe link names (#2201)", () => {
  it.each([
    ['/usr/bin/node', 'node'],
    ['/usr/bin/node (deleted)', 'node'],
    ['/opt/hostedtoolcache/node/22.23.5/x64/bin/node', 'node'],
    ['/home/me/.local/share/fnm/node-versions/v22.22.0/installation/bin/node', 'node'],
    ['/opt/my apps/bin/nodejs (deleted)', 'nodejs'],
    ['/usr/bin/dash', 'dash'],
  ])('%s → %s', (link, program) => {
    expect(programOfExeLink(link)).toBe(program);
  });
});
