/**
 * Processes on macOS and Linux (Spec 1658, Amendment 2, phase A2-3).
 *
 * The POSIX branches of `listProcessCensus`, `getProcessStartTime`,
 * `getProcessesOnPort`, `killSessionTree` and `waitForTreeExit`, moved
 * verbatim. See `processes.ts` for the contract.
 */

import { execFile, execSync, type ExecFileException } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProcessCensusEntry, WorkingDirectories } from '../processes.js';
import type { KillSessionTreeOptions, KillSessionTreeResult } from '../../process-tree.js';
import type { Processes } from '../processes.js';
import { timedOutMessage, withTimeLimit } from '../time-limit.js';

function defaultKill(pid: number, signal: NodeJS.Signals | 0): void {
  process.kill(pid, signal);
}

/** `ps` arguments for the census: every process, untruncated argv. */
const CENSUS_ARGS = ['-A', '-ww', '-eo', 'pid=,ppid=,rss=,args='];

function parseCensus(out: string): ProcessCensusEntry[] {
  const entries: ProcessCensusEntry[] = [];
  for (const line of out.split('\n')) {
    const trimmed = line.trimStart();
    if (!trimmed) continue;
    const fields = trimmed.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/s);
    if (!fields) continue;
    const pid = parseInt(fields[1], 10);
    const ppid = parseInt(fields[2], 10);
    const rssKb = parseInt(fields[3], 10);
    if (Number.isNaN(pid) || pid <= 0 || Number.isNaN(ppid) || Number.isNaN(rssKb)) continue;
    entries.push({ pid, ppid, rssKb, cmdline: fields[4] });
  }
  return entries;
}

/**
 * POSIX provider: snapshot every running process as {pid, ppid, rssKb,
 * cmdline}. `ps -ww` prevents argv truncation (shellper config blobs are large)
 * on both BSD and coreutils `ps`. Resolves to `[]` on `ps` failure (missing
 * binary, timeout, non-zero exit) — callers decide how to degrade, mirroring
 * the async `findShellperProcesses` convention in
 * `../../terminal/session-manager.ts`.
 *
 * Deliberately raw `execFile` + a hand-rolled Promise, not `execFileSync` and
 * not `util.promisify(execFile)`: this is called from `/health`
 * (tower-routes.ts), a hot Tower HTTP path, so it must never block the event
 * loop — `execFileSync` would freeze every open terminal's WebSocket traffic
 * for the duration of the `ps` call, the exact previously-fixed anti-pattern
 * documented at lessons-learned.md:160. `util.promisify` is avoided because
 * `child_process.execFile` carries a built-in custom promisify resolving
 * `{stdout, stderr}` via a non-standard symbol that a test mock would need to
 * reproduce exactly to avoid silently promisifying to the wrong shape.
 */
function listPosixCensus(): Promise<ProcessCensusEntry[]> {
  return new Promise((resolve) => {
    // windows-console: posix-only (the POSIX processes capability)
    execFile('ps', CENSUS_ARGS, { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      resolve(parseCensus(stdout));
    });
  });
}

/** Why a child run with `execFile`'s `timeout` failed: its limit, a missing program, or its own complaint. */
function execFailure(program: string, err: ExecFileException, timeoutMs: number): string {
  if (err.killed && err.signal) return timedOutMessage(timeoutMs);
  if (err.code === 'ENOENT') return `${program} was not found`;
  const detail = err.message.trim().split('\n').find((l) => l.trim() !== '') ?? '';
  return `${program} failed: ${detail}`;
}

/**
 * Spec 1448: the same `ps` census, but a failure, a timeout or an empty table REJECTS (an empty
 * table cannot be right: `ps` lists itself). Cleanup must not read "could not run" as "nothing
 * running".
 */
function strictPosixCensus(timeoutMs: number): Promise<ProcessCensusEntry[]> {
  return new Promise((resolve, reject) => {
    // windows-console: posix-only (the POSIX processes capability)
    execFile('ps', CENSUS_ARGS, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        reject(new Error(execFailure('ps', err, timeoutMs)));
        return;
      }
      const entries = parseCensus(stdout ?? '');
      if (entries.length === 0) {
        reject(new Error('ps listed no processes'));
        return;
      }
      resolve(entries);
    });
  });
}

/**
 * Parse `lsof -F pfn` records: `p<pid>` starts a process, `f<fd>` names the descriptor, and
 * `n<path>` is its name. Only the `cwd` descriptor's name is taken. Throws on output that is not
 * this shape, so a changed format is a failed read, never an empty one.
 */
export function parseLsofCwds(output: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid: number | null = null;
  let fd: string | null = null;
  for (const line of output.split('\n')) {
    if (line === '') continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') {
      if (!/^\d+$/.test(value)) throw new Error(`unexpected lsof output ${JSON.stringify(line.slice(0, 80))}`);
      pid = Number(value);
      fd = null;
    } else if (tag === 'f') {
      fd = value;
    } else if (tag === 'n') {
      if (pid === null) throw new Error(`unexpected lsof output: a name before any process (${JSON.stringify(line.slice(0, 80))})`);
      if (fd === 'cwd' && !cwds.has(pid)) cwds.set(pid, value);
    }
  }
  return cwds;
}

/**
 * macOS: one `lsof` listing only working-directory descriptors (`-d cwd`) for every process the
 * user can read; measured at about a second. Not `lsof +D <dir>`, which walks `node_modules`.
 */
function darwinWorkingDirectories(timeoutMs: number): Promise<WorkingDirectories> {
  return new Promise((resolve, reject) => {
    // windows-console: posix-only (the POSIX processes capability)
    execFile('lsof', ['-w', '-n', '-P', '-d', 'cwd', '-F', 'pfn'], { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        reject(new Error(execFailure('lsof', err, timeoutMs)));
        return;
      }
      try {
        const cwds = parseLsofCwds(stdout ?? '');
        if (cwds.size === 0) throw new Error('lsof listed no working directories');
        resolve({ supported: true, cwds });
      } catch (parseErr) {
        reject(parseErr);
      }
    });
  });
}

/** Errors that mean "not this process" while reading `/proc/<pid>/cwd`: another user's, or gone. */
const PROC_SKIPPED = new Set(['EACCES', 'EPERM', 'ENOENT', 'ESRCH']);

/**
 * Linux: `<procRoot>/<pid>/cwd` for every pid. A process the user may not inspect, or one that
 * exited meanwhile, is left out; any other error, or an unreadable `<procRoot>`, rejects.
 */
export async function readProcCwds(procRoot = '/proc'): Promise<Map<number, string>> {
  const names = await readdir(procRoot);
  const cwds = new Map<number, string>();
  await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map(async (name) => {
        const link = join(procRoot, name, 'cwd');
        try {
          cwds.set(Number(name), await readlink(link));
        } catch (err) {
          if (PROC_SKIPPED.has((err as NodeJS.ErrnoException).code ?? '')) return;
          throw new Error(`could not read ${link}: ${(err as Error).message}`);
        }
      }),
  );
  return cwds;
}

function posixWorkingDirectories(timeoutMs: number): Promise<WorkingDirectories> {
  if (process.platform === 'darwin') return darwinWorkingDirectories(timeoutMs);
  if (process.platform === 'linux') {
    return withTimeLimit(
      readProcCwds().then((cwds): WorkingDirectories => ({ supported: true, cwds })),
      timeoutMs,
    );
  }
  return Promise.resolve({ supported: false });
}

/**
 * The unit of `starttime` in `/proc/<pid>/stat`: USER_HZ, what `sysconf(_SC_CLK_TCK)` answers.
 * It is a fixed part of the kernel's user ABI, 100 on every architecture Node runs on Linux.
 */
const LINUX_USER_HZ = 100;

/**
 * Linux: a process's start time in epoch ms, computed as procps's `ps -o lstart` computes it: the
 * boot time (`btime` in `<procRoot>/stat`, whole seconds) plus the process's `starttime` (field 22
 * of `<procRoot>/<pid>/stat`, clock ticks since boot). Null when either cannot be read or parsed.
 *
 * Never a timestamp of `<procRoot>/<pid>` itself: that is when its procfs inode was made, at the
 * first look after the process started or again after the kernel reclaimed the inode, so for a
 * process a day old it can be hours after its start. Read as the start time, it made a live
 * shellper look like a reused pid, and Tower dropped the session (Issue #2109).
 */
export async function readProcStartTime(pid: number, procRoot = '/proc'): Promise<number | null> {
  let processStat: string;
  let systemStat: string;
  try {
    // `/proc` paths are POSIX paths on any host, so they are joined with '/', not the host's separator.
    [processStat, systemStat] = await Promise.all([
      readFile(`${procRoot}/${pid}/stat`, 'utf-8'),
      readFile(`${procRoot}/stat`, 'utf-8'),
    ]);
  } catch {
    return null;
  }
  // Field 2 (comm) is parenthesised and may hold spaces, so the fields after it start past the
  // last ')'. Field 3 is index 0 there, so starttime (field 22) is index 19.
  const closeParen = processStat.lastIndexOf(')');
  if (closeParen === -1) return null;
  const startField = processStat.slice(closeParen + 2).split(' ')[19] ?? '';
  const bootField = /^btime (\d+)$/m.exec(systemStat)?.[1];
  if (!/^\d+$/.test(startField) || bootField === undefined) return null;
  return Number(bootField) * 1000 + (Number(startField) * 1000) / LINUX_USER_HZ;
}

/**
 * Get the start time of a process by PID.
 * Returns epoch milliseconds, or null if the process doesn't exist or can't be queried.
 *
 * Platform-specific:
 * - macOS: parse `ps -p {pid} -o lstart=`
 * - Linux: boot time plus `/proc/{pid}/stat` field 22 ({@link readProcStartTime})
 *
 * Both read the kernel's own record of the start, and both may be up to a second early: `lstart`
 * is truncated to the second, and Linux's `btime` is whole seconds.
 */
function getProcessStartTime(pid: number): Promise<number | null> {
  if (process.platform === 'linux') return readProcStartTime(pid);
  return new Promise((resolve) => {
    try {
    if (process.platform === 'darwin') {
      // macOS: use ps to get launch time
      // windows-console: posix-only (the POSIX processes capability)
      execFile('ps', ['-p', String(pid), '-o', 'lstart='], (err, stdout) => {
        if (err || !stdout.trim()) {
          resolve(null);
          return;
        }
        const date = new Date(stdout.trim());
        if (isNaN(date.getTime())) {
          resolve(null);
          return;
        }
        resolve(date.getTime());
      });
    } else {
      resolve(null);
    }
    } catch {
      // Defensive: if execFile throws synchronously (e.g., EPERM
      // in restricted environments), return null instead of rejecting.
      resolve(null);
    }
  });
}

function getProcessesOnPort(port: number): number[] {
  try {
    // windows-console: posix-only (the POSIX processes capability)
    const result = execSync(`lsof -ti :${port} -sTCP:LISTEN 2>/dev/null`, { encoding: 'utf-8' });
    return result
      .trim()
      .split('\n')
      .map((line) => parseInt(line, 10))
      .filter((pid) => !isNaN(pid));
  } catch {
    return [];
  }
}


function killPosixGroup(rootPid: number, opts: KillSessionTreeOptions): KillSessionTreeResult {
  const kill = opts.kill ?? defaultKill;
  const signal = opts.signal ?? 'SIGTERM';
  let signaled = false;
  try {
    kill(-rootPid, signal);
    signaled = true;
  } catch {
    if (opts.fallbackToPid) {
      try {
        kill(rootPid, signal);
        signaled = true;
      } catch {
        // Already dead
      }
    }
  }
  if (signaled && opts.escalateAfterMs !== undefined) {
    setTimeout(() => {
      try {
        kill(-rootPid, 'SIGKILL');
      } catch {
        // Already dead
      }
    }, opts.escalateAfterMs);
  }
  return { signaled, snapshot: { rootPid, members: [] } };
}


/** How often `waitForTreeExit` checks that a member still answering is the process it recorded. */
const IDENTITY_CHECK_MS = 1000;

export const posixProcesses: Processes = Object.freeze<Processes>({
  census() {
    return listPosixCensus();
  },

  strictCensus: strictPosixCensus,

  workingDirectories: posixWorkingDirectories,

  startTime: getProcessStartTime,

  startTimeLookup() {
    // Per-PID `getProcessStartTime`: the POSIX census carries no creation time.
    return getProcessStartTime;
  },

  listeningPids: getProcessesOnPort,

  listeningPidsAsync(port) {
    return Promise.resolve(getProcessesOnPort(port));
  },

  killTree(rootPid, opts) {
    // Synchronous: the signals leave in the same tick as the old inline
    // `process.kill(-pid)` calls, before the returned promise settles.
    return Promise.resolve(killPosixGroup(rootPid, opts));
  },

  async waitForTreeExit(rootPid, snapshot, timeoutMs, opts) {
    // Probes the process group (`process.kill(-rootPid, 0)`) and each snapshot member: a
    // shellper's PTY child runs in a session of its own, outside the group (#2100).
    const pollMs = opts.pollMs ?? 100;
    const kill = opts.kill ?? defaultKill;
    const startTime = opts.startTime ?? getProcessStartTime;
    const deadline = Date.now() + timeoutMs;
    const answers = (pid: number): boolean => {
      try {
        kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    let groupAlive = true;
    let members = snapshot.members.filter((m) => m.pid !== rootPid);
    let identityCheckAt = Date.now() + IDENTITY_CHECK_MS;
    for (;;) {
      if (groupAlive) groupAlive = answers(-rootPid);
      members = members.filter((m) => answers(m.pid));
      const timedOut = Date.now() >= deadline;
      // A member that still answers may be a pid an unrelated process reused: compare start
      // times now and then, not on every poll (each is a `ps` on macOS).
      if (members.length > 0 && (timedOut || Date.now() >= identityCheckAt)) {
        const same = await Promise.all(members.map(async (m) => m.creationTime === null || (await startTime(m.pid)) === m.creationTime));
        members = members.filter((_, i) => same[i]);
        identityCheckAt = Date.now() + IDENTITY_CHECK_MS;
      }
      if (!groupAlive && members.length === 0) return true;
      if (timedOut) return false;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  },

  isConsoleInfrastructure() {
    return false;
  },
});
