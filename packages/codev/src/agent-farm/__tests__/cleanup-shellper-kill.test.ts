/**
 * Tests for cleanup command — shellper process kill (Bugfix #389)
 *
 * When `afx cleanup` runs, it must kill shellper processes associated with the
 * builder's worktree. Previously, cleanup relied solely on the Tower API which
 * silently fails when Tower is not running or the terminal was already removed.
 *
 * The fix adds a direct `ps`-based search for shellper-main.js processes whose
 * JSON config contains the worktree path, killing them via process group signal.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { killShellperProcesses } from '../commands/cleanup.js';
import { execFile } from 'node:child_process';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
import { logger } from '../utils/logger.js';
import { posixProgram } from '../../terminal/__tests__/census-fixtures.js';

// Mock execFile to simulate ps output
vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return {
    ...actual,
    execFile: vi.fn(),
  };
});

const mockExecFile = vi.mocked(execFile);

// Mock process.kill to track kill signals
const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

afterEach(() => {
  vi.clearAllMocks();
});

// These tests drive the POSIX branch (ps output from a mocked execFile, group kills), so
// force the platform seam to a POSIX host; on a win32 host the code would otherwise take its
// Windows branch. darwin, because there the census's program read is `ps -o ucomm` (#2201), which
// the mocked execFile answers; Linux reads `/proc/<pid>/exe` instead, tested on its own.
beforeEach(() => {
  forceHostPlatform('darwin');
});

/**
 * The tests write `ps` rows as `pid args`; cleanup reads the census (#2201): its table (`pid ppid
 * rss args`) and its second read, each process's program.
 */
function asCensus(stdout: string): { census: string; programs: string } {
  const rows = stdout.split('\n').flatMap((line) => {
    const row = /^\s*(\d+)\s+(.*)$/.exec(line);
    return row ? [{ pid: row[1], args: row[2] }] : [];
  });
  return {
    census: rows.map((r) => `${r.pid}     1     1 ${r.args}\n`).join(''),
    programs: rows.map((r) => `${r.pid} ${posixProgram(r.args)}\n`).join(''),
  };
}

describe('killShellperProcesses (Bugfix #389)', () => {
  const worktree = '/workspace/.builders/bugfix-42-login-fails';

  /**
   * `ps` answers the shellper search with `stdout`, and the teardown's process-table read
   * (#1813) with `groupTable`: by default each shellper alone, with no descendants.
   */
  function simulatePsOutput(stdout: string, groupTable: Error | string = '    1     0     1\n'): void {
    const { census, programs } = asCensus(stdout);
    mockExecFile.mockImplementation(((_cmd: string, args: readonly string[], ...rest: unknown[]) => {
      const callback = rest[rest.length - 1] as (err: Error | null, stdout: string) => void;
      if (args.includes('pid=,ppid=,pgid=')) {
        if (groupTable instanceof Error) callback(groupTable, '');
        else callback(null, groupTable);
      } else if (args.includes('pid=,ucomm=')) {
        callback(null, programs);
      } else {
        callback(null, census);
      }
      return {} as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);
  }

  function simulatePsError(): void {
    mockExecFile.mockImplementation(((_cmd: string, _args: readonly string[], ...rest: unknown[]) => {
      (rest[rest.length - 1] as (err: Error | null, stdout: string) => void)(new Error('ps failed'), '');
      return {} as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);
  }

  it('kills shellper processes matching the worktree cwd', async () => {
    simulatePsOutput(
      `  PID ARGS\n` +
      `12345 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${worktree}","socketPath":"/tmp/shellper-abc.sock"}\n` +
      `99999 node /usr/bin/some-other-process\n`
    );

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(1);
    // Should attempt process group kill first (-pid)
    expect(killSpy).toHaveBeenCalledWith(-12345, 'SIGTERM');
  });

  it('does not kill shellper processes for different worktrees', async () => {
    simulatePsOutput(
      `  PID ARGS\n` +
      `12345 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"/workspace/.builders/bugfix-99-other","socketPath":"/tmp/shellper-abc.sock"}\n`
    );

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(0);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('does not match partial worktree path prefixes', async () => {
    // bugfix-42 should NOT match bugfix-42-login-fails-continued
    const shortWorktree = '/workspace/.builders/bugfix-42';
    simulatePsOutput(
      `  PID ARGS\n` +
      `12345 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${shortWorktree}-login-fails-continued","socketPath":"/tmp/shellper-abc.sock"}\n`
    );

    const killed = await killShellperProcesses(shortWorktree);

    expect(killed).toBe(0);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('kills multiple shellper processes for the same worktree', async () => {
    simulatePsOutput(
      `  PID ARGS\n` +
      `12345 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${worktree}","socketPath":"/tmp/shellper-abc.sock"}\n` +
      `12346 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${worktree}","socketPath":"/tmp/shellper-def.sock"}\n`
    );

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(2);
    expect(killSpy).toHaveBeenCalledWith(-12345, 'SIGTERM');
    expect(killSpy).toHaveBeenCalledWith(-12346, 'SIGTERM');
  });

  it('falls back to individual PID kill when process group kill fails', async () => {
    simulatePsOutput(
      `  PID ARGS\n` +
      `12345 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${worktree}","socketPath":"/tmp/shellper-abc.sock"}\n`
    );

    // First call (-pid group kill) fails, second call (individual pid) succeeds
    killSpy
      .mockImplementationOnce(() => { throw new Error('ESRCH'); })
      .mockImplementationOnce(() => true);

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(1);
    expect(killSpy).toHaveBeenCalledWith(-12345, 'SIGTERM');
    expect(killSpy).toHaveBeenCalledWith(12345, 'SIGTERM');
  });

  it('stops every shellper, warning for each, when the process table cannot be read (#1813)', async () => {
    simulatePsOutput(
      `  PID ARGS\n` +
      `12345 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${worktree}","socketPath":"/tmp/shellper-abc.sock"}\n` +
      `12346 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${worktree}","socketPath":"/tmp/shellper-def.sock"}\n`,
      new Error('ps failed'),
    );
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    const killed = await killShellperProcesses(worktree);

    // Only each shellper's group could be signalled; each is still a tree cleanup waits on.
    expect(killed).toBe(2);
    expect(killSpy).toHaveBeenCalledWith(-12345, 'SIGTERM');
    expect(killSpy).toHaveBeenCalledWith(-12346, 'SIGTERM');
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(/^Shellper pid 12345: could not read the process table, so only the process group of 12345 was signalled: ps failed/),
      expect.stringMatching(/^Shellper pid 12346: could not read the process table, so only the process group of 12346 was signalled: ps failed/),
    ]);
  });

  it('returns 0 when no shellper processes found', async () => {
    simulatePsOutput(
      `  PID ARGS\n` +
      `99999 node /usr/bin/some-other-process\n`
    );

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(0);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('returns 0, and says the shellpers could not be checked, when ps fails', async () => {
    simulatePsError();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^Could not check for running shellpers in ${worktree}: ps failed`)));
  });

  it('finds the shellper in a process table larger than execFile\'s default 1 MB buffer (#1813)', async () => {
    // Every process's whole argv: Chrome and Electron alone pass a megabyte on a busy machine.
    const others = Array.from({ length: 1500 }, (_, i) => `${20000 + i} /Applications/App.app/Helper --flag=${'x'.repeat(900)}\n`).join('');
    const stdout = `  PID ARGS\n${others}12345 node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${worktree}","socketPath":"/tmp/shellper-abc.sock"}\n`;
    expect(stdout.length).toBeGreaterThan(1024 * 1024);
    // execFile's own limit: past maxBuffer (1 MB when not given), the read fails.
    mockExecFile.mockImplementation(((_cmd: string, args: readonly string[], ...rest: unknown[]) => {
      const callback = rest[rest.length - 1] as (err: Error | null, stdout: string) => void;
      const options = (rest.length > 1 ? rest[0] : {}) as { maxBuffer?: number };
      const out = args.includes('pid=,ppid=,pgid=') ? '    1     0     1\n' : args.includes('pid=,ucomm=') ? asCensus(stdout).programs : asCensus(stdout).census;
      if (out.length > (options.maxBuffer ?? 1024 * 1024)) callback(new Error('stdout maxBuffer length exceeded'), '');
      else callback(null, out);
      return {} as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(1);
    expect(killSpy).toHaveBeenCalledWith(-12345, 'SIGTERM');
  });

  it('skips non-shellper processes even if they mention the worktree', async () => {
    simulatePsOutput(
      `  PID ARGS\n` +
      `12345 claude --cwd ${worktree}\n`
    );

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(0);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('does not kill its own process', async () => {
    simulatePsOutput(
      `  PID ARGS\n` +
      `${process.pid} node /path/to/shellper-main.js {"command":"/bin/bash","args":[],"cwd":"${worktree}","socketPath":"/tmp/shellper-abc.sock"}\n`
    );

    const killed = await killShellperProcesses(worktree);

    expect(killed).toBe(0);
    expect(killSpy).not.toHaveBeenCalled();
  });
});
