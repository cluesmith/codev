/**
 * Processes on macOS and Linux (Spec 1658, Amendment 2, phase A2-3).
 *
 * The POSIX branches of `listProcessCensus`, `getProcessStartTime`,
 * `getProcessesOnPort`, `killSessionTree` and `waitForTreeExit`, moved
 * verbatim. See `processes.ts` for the contract.
 */

import { execFile, execSync, type ExecFileException } from 'node:child_process';
import fs from 'node:fs';
import { readdir, readlink } from 'node:fs/promises';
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
 * Get the start time of a process by PID.
 * Returns epoch milliseconds, or null if the process doesn't exist or can't be queried.
 *
 * Platform-specific:
 * - macOS: parse `ps -p {pid} -o lstart=`
 * - Linux: read `/proc/{pid}/stat` field 22 (starttime in clock ticks)
 */
function getProcessStartTime(pid: number): Promise<number | null> {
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
    } else if (process.platform === 'linux') {
      // Linux: read /proc/{pid}/stat and parse starttime (field 22)
      fs.readFile(`/proc/${pid}/stat`, 'utf-8', (err, data) => {
        if (err) {
          resolve(null);
          return;
        }
        // Fields in /proc/PID/stat are space-separated, but field 2 (comm) may
        // contain spaces in parentheses. Find the last ')' to skip past it.
        const closeParenIdx = data.lastIndexOf(')');
        if (closeParenIdx === -1) {
          resolve(null);
          return;
        }
        const fields = data.substring(closeParenIdx + 2).split(' ');
        // Field 22 is starttime, but after stripping comm it's at index 19
        // (fields 3-51, so starttime = field 22 → index 22-3 = 19)
        const startTimeTicks = parseInt(fields[19], 10);
        if (isNaN(startTimeTicks)) {
          resolve(null);
          return;
        }
        // Convert clock ticks to ms: we need the system boot time + starttime
        // This is complex — use a simpler approach via /proc/PID/stat creation time
        fs.stat(`/proc/${pid}`, (statErr, stat) => {
          if (statErr) {
            resolve(null);
            return;
          }
          // /proc/PID directory creation time approximates process start time
          resolve(stat.ctimeMs);
        });
      });
    } else {
      resolve(null);
    }
    } catch {
      // Defensive: if execFile/readFile throws synchronously (e.g., EPERM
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

  async waitForTreeExit(rootPid, _snapshot, timeoutMs, opts) {
    // Probes the process group (`process.kill(-rootPid, 0)`); the snapshot is unused.
    const pollMs = opts.pollMs ?? 100;
    const kill = opts.kill ?? defaultKill;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      try {
        kill(-rootPid, 0);
      } catch {
        return true; // Group is empty
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
    return false;
  },

  isConsoleInfrastructure() {
    return false;
  },
});
