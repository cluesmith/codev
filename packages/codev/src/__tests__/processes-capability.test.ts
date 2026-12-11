/**
 * Spec 1658, Amendment 2 phase A2-3: the processes capability.
 *
 * The two behaviours the architect named are pinned here on each
 * implementation: a census failure resolves `[]` on POSIX but REJECTS on
 * Windows, and the POSIX `killTree` reads the process table before it signals
 * (#1813; it signalled synchronously before). child_process is stubbed so both
 * hold on any host.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const childProcess = vi.hoisted(() => ({
  execFile: vi.fn(),
  execSync: vi.fn(),
}));
const fsStub = vi.hoisted(() => ({
  readFile: vi.fn(),
  stat: vi.fn(),
}));
/** `node:fs/promises`' readFile: the real one unless a test answers for it. */
const fsPromisesStub = vi.hoisted(() => ({ readFile: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, ...childProcess };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const merged = { ...actual, ...fsStub };
  return { ...merged, default: merged };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  fsPromisesStub.readFile.mockImplementation(actual.readFile);
  const merged = { ...actual, readFile: fsPromisesStub.readFile };
  return { ...merged, default: merged };
});

import { processes } from '../lib/platform/processes.js';
import { posixProcesses, readProcCwds, readProcStartTime, readStartTimes } from '../lib/platform/posix/processes.js';
import { windowsProcesses } from '../lib/platform/windows/processes.js';
import { PID_REUSE_TOLERANCE_MS } from '../terminal/pid-reuse.js';
import { forceHostPlatform, useHostPlatform } from './helpers/host-platform.js';

beforeEach(() => {
  childProcess.execFile.mockReset();
  childProcess.execSync.mockReset();
});

function failExecFile(): void {
  childProcess.execFile.mockImplementation((...args: unknown[]) => {
    const cb = args[args.length - 1] as (err: Error, stdout: string, stderr: string) => void;
    cb(new Error('spawn failed'), '', '');
  });
}

describe('processes() follows the host seam', () => {
  describe('on darwin', () => {
    useHostPlatform('darwin');
    it('returns the POSIX implementation', () => {
      expect(processes()).toBe(posixProcesses);
    });
  });
  describe('on win32', () => {
    useHostPlatform('win32');
    it('returns the Windows implementation', () => {
      expect(processes()).toBe(windowsProcesses);
    });
  });
});

describe('census failure: POSIX resolves [] , Windows rejects', () => {
  it('POSIX: a failed `ps` reads as an empty table', async () => {
    failExecFile();
    await expect(posixProcesses.census()).resolves.toEqual([]);
    expect(childProcess.execFile.mock.calls[0][0]).toBe('ps');
  });

  it('Windows: a failed CIM query rejects, never an empty table', async () => {
    failExecFile();
    await expect(windowsProcesses.census({ fresh: true })).rejects.toThrow(/process census failed/);
  });
});

describe('POSIX killTree reads the process table before it signals (#1813)', () => {
  const noDescendants = async () => [{ pid: 1, ppid: 0, pgid: 1 }];
  const startTime = async () => 1;

  it('sends no signal until the table is read, then the group signal and SIGCONT', async () => {
    const kill = vi.fn();
    const result = posixProcesses.killTree(4242, { kill, signal: 'SIGTERM', groupTable: noDescendants, startTime });
    expect(kill).not.toHaveBeenCalled();
    await expect(result).resolves.toEqual({ signaled: true, snapshot: { rootPid: 4242, members: [] } });
    expect(kill.mock.calls).toEqual([[-4242, 'SIGTERM'], [-4242, 'SIGCONT']]);
  });

  it('falls back to the pid when the group signal fails, only when asked', async () => {
    const kill = vi.fn((pid: number) => {
      if (pid < 0) throw new Error('ESRCH');
    });
    const result = posixProcesses.killTree(7, { kill, fallbackToPid: true, groupTable: noDescendants, startTime });
    await expect(result).resolves.toMatchObject({ signaled: true });
    expect(kill.mock.calls).toEqual([[-7, 'SIGTERM'], [7, 'SIGTERM'], [7, 'SIGCONT']]);
  });
});

describe('POSIX: the pre-refactor forms', () => {
  it('waitForTreeExit probes the group and ignores the snapshot', async () => {
    const kill = vi.fn(() => {
      throw new Error('ESRCH');
    });
    await expect(posixProcesses.waitForTreeExit(9, { rootPid: 9, members: [{ pid: 1, creationTime: 1 }] }, 1000, { kill })).resolves.toBe(true);
    expect(kill).toHaveBeenCalledWith(-9, 0);
  });

  it('listeningPids runs lsof for listeners only; the async form never reads as unknown', async () => {
    childProcess.execSync.mockReturnValue('101\n102\n');
    expect(posixProcesses.listeningPids(4100)).toEqual([101, 102]);
    expect(childProcess.execSync.mock.calls[0][0]).toBe('lsof -ti tcp:4100 -sTCP:LISTEN 2>/dev/null');
    childProcess.execSync.mockImplementation(() => {
      throw new Error('no lsof');
    });
    await expect(posixProcesses.listeningPidsAsync(4100)).resolves.toEqual([]);
  });

  it('startTime on macOS parses `ps -o pid=,lstart=`', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      childProcess.execFile.mockImplementation((_file: string, _args: string[], _opts: object, cb: (err: Error | null, stdout: string) => void) => {
        cb(null, '   42 Tue Nov 10 09:00:00 2026    \n');
      });
      await expect(posixProcesses.startTime(42)).resolves.toBe(new Date('Tue Nov 10 09:00:00 2026').getTime());
      expect(childProcess.execFile.mock.calls[0].slice(0, 2)).toEqual(['ps', ['-p', '42', '-o', 'pid=,lstart=']]);
    } finally {
      Object.defineProperty(process, 'platform', original);
    }
  });

  it('readStartTimes on macOS reads every pid in one ps, a gone one as null (#1813)', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      childProcess.execFile.mockImplementation((_file: string, _args: string[], _opts: object, cb: (err: Error | null, stdout: string) => void) => {
        // ps exits 1 when a listed pid is gone, and still prints the others.
        cb(Object.assign(new Error('exit 1'), { code: 1 }), '   42 Tue Nov 10 09:00:00 2026    \n 4300 Wed Nov 11 10:30:05 2026    \n');
      });
      const times = await readStartTimes([42, 4300, 4301]);
      expect(childProcess.execFile).toHaveBeenCalledTimes(1);
      expect(childProcess.execFile.mock.calls[0].slice(0, 2)).toEqual(['ps', ['-p', '42,4300,4301', '-o', 'pid=,lstart=']]);
      // Bounded: Tower's shutdown and porch's signal relay await this read.
      expect(childProcess.execFile.mock.calls[0][2]).toMatchObject({ timeout: 5000 });
      expect([...times]).toEqual([
        [42, new Date('Tue Nov 10 09:00:00 2026').getTime()],
        [4300, new Date('Wed Nov 11 10:30:05 2026').getTime()],
        [4301, null],
      ]);
    } finally {
      Object.defineProperty(process, 'platform', original);
    }
  });

  // Issue #2109: a shellper started a day before Tower restarted. Its `/proc/<pid>` inode was made
  // again (the kernel had reclaimed it), so the directory's ctime is now, a day after the start
  // that boot time plus starttime records. Read as the start time, that ctime made the live Machine
  // Manager's shellper look like a reused pid: Tower dropped its row and started a second one.
  it('startTime on Linux is boot time plus the stat line\'s starttime, never the /proc/<pid> ctime', async () => {
    const bootSeconds = 1_796_400_000;
    const startTicks = 8_640_000 + 12_345; // a day and 123.45 s after boot, at 100 ticks a second
    const started = bootSeconds * 1000 + 86_400_000 + 123_450;
    // Fields 3-9, then 10-17 (fault counts and cpu times), priority, nice, threads, itrealvalue,
    // then field 22, starttime.
    const statLine = `42 (node shellper) S 1 42 42 0 -1 4194560 ${Array.from({ length: 8 }, () => '0').join(' ')} 20 0 7 0 ${startTicks} 1234567 890`;
    const answers: Record<string, string> = {
      '/proc/42/stat': statLine,
      '/proc/stat': 'cpu  1 2 3 4\nintr 99\nctxt 5\nbtime ' + bootSeconds + '\nprocesses 77\n',
    };
    fsPromisesStub.readFile.mockImplementation(async (file: string) => {
      if (file in answers) return answers[file];
      throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
    });
    // The pre-#2109 reading: the same stat line through node:fs, then the directory's ctime.
    fsStub.readFile.mockImplementation((_p: string, _enc: string, cb: (err: Error | null, data: string) => void) => cb(null, statLine));
    fsStub.stat.mockImplementation((_p: string, cb: (err: Error | null, st: { ctimeMs: number }) => void) => {
      cb(null, { ctimeMs: started + 86_400_000 });
    });
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      await expect(posixProcesses.startTime(42)).resolves.toBe(started);
      expect(fsStub.stat).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', original);
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      fsPromisesStub.readFile.mockImplementation(actual.readFile);
      fsStub.readFile.mockReset();
      fsStub.stat.mockReset();
    }
  });

  it('no census entry is console infrastructure', () => {
    expect(posixProcesses.isConsoleInfrastructure({ pid: 1, ppid: 0, rssKb: 0, cmdline: 'conhost.exe --headless' })).toBe(false);
  });
});

describe('Windows: census-backed start times and console hosts', () => {
  it('startTimeLookup answers from the census; startTime has no per-pid probe', async () => {
    const lookup = windowsProcesses.startTimeLookup([
      { pid: 5, ppid: 1, rssKb: 0, cmdline: 'x', creationTime: 1234 },
      { pid: 6, ppid: 1, rssKb: 0, cmdline: 'y' },
    ]);
    await expect(lookup(5)).resolves.toBe(1234);
    await expect(lookup(6)).resolves.toBeNull();
    await expect(windowsProcesses.startTime(5)).resolves.toBeNull();
  });

  it('conhost/OpenConsole --headless is console infrastructure', () => {
    expect(windowsProcesses.isConsoleInfrastructure({ pid: 1, ppid: 0, rssKb: 0, cmdline: 'C:\\Windows\\System32\\conhost.exe --headless --width 80' })).toBe(true);
    expect(windowsProcesses.isConsoleInfrastructure({ pid: 1, ppid: 0, rssKb: 0, cmdline: 'conhost.exe 0x4' })).toBe(false);
  });
});

/** Run `fn` with `process.platform` reading `platform`, restored afterwards. */
async function onPlatform<T>(platform: NodeJS.Platform, fn: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
}

/** execFile answering every call with `stdout`, or failing with `err`. */
function answerExecFile(stdout: string, err: (Error & { killed?: boolean; signal?: string; code?: unknown }) | null = null): void {
  childProcess.execFile.mockImplementation((...args: unknown[]) => {
    const cb = args[args.length - 1] as (err: Error | null, stdout: string, stderr: string) => void;
    cb(err, stdout, '');
  });
}

describe('Spec 1448 — strict census: a failed read rejects where census() resolves []', () => {
  it('the same failing `ps`: census() is an empty table, strictCensus() rejects naming ps', async () => {
    failExecFile();
    await expect(posixProcesses.census()).resolves.toEqual([]);
    await expect(posixProcesses.strictCensus(15_000)).rejects.toThrow('ps failed: spawn failed');
  });

  it('a `ps` killed by its time limit rejects with "timed out after 15s"', async () => {
    answerExecFile('', Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' }));
    await expect(posixProcesses.strictCensus(15_000)).rejects.toThrow(/^timed out after 15s$/);
    expect(childProcess.execFile.mock.calls[0][2]).toMatchObject({ timeout: 15_000 });
  });

  it('an empty table is a failed read (ps lists itself)', async () => {
    answerExecFile('');
    await expect(posixProcesses.strictCensus(15_000)).rejects.toThrow('ps listed no processes');
  });

  it('a readable table resolves the same entries census() gives', async () => {
    // The table, and the census's program read (#2201): on macOS `ps -o ucomm`, which this mock
    // answers (Linux reads /proc/<pid>/exe instead, tested in process-census.test.ts).
    forceHostPlatform('darwin');
    childProcess.execFile.mockImplementation((...args: unknown[]) => {
      const cb = args[args.length - 1] as (err: Error | null, stdout: string, stderr: string) => void;
      const programs = (args[1] as string[]).includes('pid=,ucomm=');
      cb(null, programs ? '    1 launchd\n  420 node\n' : '    1     0  100 /sbin/launchd\n  420     1 2048 node /x/.builders/air-17/server.js --port 1\n', '');
    });
    const strict = await posixProcesses.strictCensus(15_000);
    expect(strict).toEqual([
      { pid: 1, ppid: 0, rssKb: 100, cmdline: '/sbin/launchd', program: 'launchd' },
      { pid: 420, ppid: 1, rssKb: 2048, cmdline: 'node /x/.builders/air-17/server.js --port 1', program: 'node' },
    ]);
    await expect(posixProcesses.census()).resolves.toEqual(strict);
  });

  it('Windows: strictCensus reads the census fresh and rejects on its failure', async () => {
    failExecFile();
    await expect(windowsProcesses.strictCensus(15_000)).rejects.toThrow(/process census failed/);
  });
});

describe('Spec 1448 — working directories', () => {
  it('Windows cannot tell: supported is false', async () => {
    await expect(windowsProcesses.workingDirectories(15_000)).resolves.toEqual({ supported: false });
  });

  it('macOS: one lsof listing only cwd descriptors, parsed into a map', async () => {
    answerExecFile('p101\nfcwd\nn/\np202\nfcwd\nn/Users/me/ws/.builders/air 17\n');
    const read = await onPlatform('darwin', () => posixProcesses.workingDirectories(15_000));
    expect(read).toEqual({ supported: true, cwds: new Map([[101, '/'], [202, '/Users/me/ws/.builders/air 17']]) });
    expect(childProcess.execFile.mock.calls[0].slice(0, 2)).toEqual(['lsof', ['-w', '-n', '-P', '-d', 'cwd', '-F', 'pfn']]);
  });

  it('macOS: a failed or timed-out lsof rejects, never an empty map', async () => {
    failExecFile();
    await expect(onPlatform('darwin', () => posixProcesses.workingDirectories(15_000))).rejects.toThrow('lsof failed: spawn failed');
    answerExecFile('', Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' }));
    await expect(onPlatform('darwin', () => posixProcesses.workingDirectories(15_000))).rejects.toThrow('timed out after 15s');
    answerExecFile('');
    await expect(onPlatform('darwin', () => posixProcesses.workingDirectories(15_000))).rejects.toThrow('lsof listed no working directories');
  });

  describe.skipIf(process.platform === 'win32')('Linux: /proc/<pid>/cwd on a fake /proc', () => {
    let root = '';
    beforeEach(async () => {
      const realFs = await vi.importActual<typeof import('node:fs')>('node:fs');
      const os = await import('node:os');
      const path = await import('node:path');
      root = realFs.mkdtempSync(path.join(os.tmpdir(), 'codev-proc-'));
      const proc = (pid: string, cwd: string | null) => {
        realFs.mkdirSync(path.join(root, pid));
        if (cwd !== null) realFs.symlinkSync(cwd, path.join(root, pid, 'cwd'));
      };
      proc('1', '/');
      proc('420', '/ws/.builders/air-17/src');
      proc('77', null); // exited between the listing and the read: ENOENT, left out
      realFs.mkdirSync(path.join(root, 'self')); // not a pid
      realFs.writeFileSync(path.join(root, 'uptime'), '1\n');
      return () => realFs.rmSync(root, { recursive: true, force: true });
    });

    it('reads each pid, skipping one that is gone', async () => {
      await expect(readProcCwds(root)).resolves.toEqual(new Map([[1, '/'], [420, '/ws/.builders/air-17/src']]));
    });

    it('any other error rejects, naming the entry', async () => {
      const realFs = await vi.importActual<typeof import('node:fs')>('node:fs');
      const path = await import('node:path');
      realFs.mkdirSync(path.join(root, '88'));
      realFs.writeFileSync(path.join(root, '88', 'cwd'), 'not a link'); // readlink: EINVAL
      await expect(readProcCwds(root)).rejects.toThrow(/could not read .*88.cwd/);
    });

    it('an unreadable /proc rejects', async () => {
      await expect(readProcCwds(`${root}/missing`)).rejects.toThrow(/ENOENT/);
    });
  });

  describe.skipIf(process.platform === 'win32')('Linux: a process start time on a fake /proc (Issue #2109)', () => {
    let root = '';
    let write: (file: string, text: string) => void = () => {};
    /** A stat line whose field 22 is `starttime`, with a comm that holds spaces and a ')'. */
    const statLine = (starttime: string) =>
      `420 (tricky) name) S 1 420 420 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 3 0 ${starttime} 9999 77`;
    beforeEach(async () => {
      const realFs = await vi.importActual<typeof import('node:fs')>('node:fs');
      const os = await import('node:os');
      const path = await import('node:path');
      root = realFs.mkdtempSync(path.join(os.tmpdir(), 'codev-proc-'));
      write = (file, text) => {
        realFs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        realFs.writeFileSync(path.join(root, file), text);
      };
      write('stat', 'cpu  10 20 30 40\nintr 5 6\nbtime 1796400000\nprocesses 900\n');
      return () => realFs.rmSync(root, { recursive: true, force: true });
    });

    it('is btime plus starttime at 100 ticks a second, whatever the directory\'s own times say', async () => {
      write('420/stat', statLine('360012'));
      // The directory was made just now; the process started an hour (and 0.12 s) after boot.
      await expect(readProcStartTime(420, root)).resolves.toBe(1_796_400_000_000 + 3_600_120);
    });

    it('a pid with no stat file (gone) is unknown', async () => {
      await expect(readProcStartTime(421, root)).resolves.toBeNull();
    });

    it('a /proc/stat without btime is unknown, not boot time zero', async () => {
      write('420/stat', statLine('360012'));
      write('stat', 'cpu  10 20 30 40\nprocesses 900\n');
      await expect(readProcStartTime(420, root)).resolves.toBeNull();
    });

    it('a stat line without a closing parenthesis is unknown', async () => {
      write('420/stat', '420 (truncated S 1 420');
      await expect(readProcStartTime(420, root)).resolves.toBeNull();
    });

    it('a starttime that is not a whole number of ticks is unknown', async () => {
      write('420/stat', statLine('soon'));
      await expect(readProcStartTime(420, root)).resolves.toBeNull();
      write('420/stat', statLine('360012.5'));
      await expect(readProcStartTime(420, root)).resolves.toBeNull();
      write('420/stat', '420 (short) S 1 420');
      await expect(readProcStartTime(420, root)).resolves.toBeNull();
    });
  });

  // The real kernel files: this process's start, read as the reconnect gate reads a shellper's, is
  // within the gate's tolerance of the start Node itself knows (a shellper records `Date.now()`).
  describe.runIf(process.platform === 'linux')('Linux: a process start time on the real /proc (Issue #2109)', () => {
    it('this process\'s start time is within the reconnect tolerance of Date.now() - uptime', async () => {
      const read = await readProcStartTime(process.pid);
      expect(read).not.toBeNull();
      const known = Date.now() - process.uptime() * 1000;
      expect(Math.abs(read! - known)).toBeLessThan(PID_REUSE_TOLERANCE_MS);
    });
  });
});
