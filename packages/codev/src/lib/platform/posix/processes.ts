/**
 * Processes on macOS and Linux (Spec 1658, Amendment 2, phase A2-3).
 *
 * The POSIX branches of `listProcessCensus`, `getProcessStartTime`,
 * `getProcessesOnPort`, `killSessionTree` and `waitForTreeExit`, moved
 * verbatim; `killSessionTree` has since learned to reach descendants outside
 * the root's process group (#1813). See `processes.ts` for the contract.
 */

import { execFile, execSync, type ExecFileException } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProcessCensusEntry, StartTimeLookup, WorkingDirectories } from '../processes.js';
import type { KillSessionTreeOptions, KillSessionTreeResult, ProcessGroupEntry, TreeMember, TreeSnapshot } from '../../process-tree.js';
import type { Processes } from '../processes.js';
import { timedOutMessage, withTimeLimit } from '../time-limit.js';
import { hostPlatform } from '../../platform.js';
import { SHELLPER_SCRIPT_NAME } from '../../../terminal/shellper-script.js';

function defaultKill(pid: number, signal: NodeJS.Signals | 0): void {
  process.kill(pid, signal);
}

/** `ps` arguments for the census: every process, untruncated argv. */
const CENSUS_ARGS = ['-A', '-ww', '-eo', 'pid=,ppid=,rss=,args='];
/**
 * macOS: `ps` arguments for the census's program read (#2201): every process's executable name
 * as the kernel records it, the last column so a name with a space reads whole. `ucomm`, not
 * `comm`: on macOS `comm` is argv[0], which the process's parent chose.
 */
export const PROGRAM_ARGS = ['-A', '-o', 'pid=,ucomm='];

/** Parse the `PROGRAM_ARGS` table: pid to executable name. */
export function parsePrograms(out: string): Map<number, string> {
  const programs = new Map<number, string>();
  for (const line of out.split('\n')) {
    const fields = /^\s*(\d+) +(.*?)\s*$/.exec(line);
    if (!fields || fields[2] === '') continue;
    programs.set(parseInt(fields[1], 10), fields[2]);
  }
  return programs;
}

/** Join the program read to the table by pid: an entry the read did not give one gets no `program`. */
function withPrograms(entries: ProcessCensusEntry[], programs: Map<number, string>): ProcessCensusEntry[] {
  for (const entry of entries) {
    const program = programs.get(entry.pid);
    if (program !== undefined) entry.program = program;
  }
  return entries;
}

/**
 * macOS: the program of every process, from `ps -o ucomm`; resolves its table, or rejects with why
 * it failed. A `ps` that does not know `ucomm` fails this read, and then NO process reads as a
 * shellper: the lenient census has no programs (every line shaped like a shellper's is named as
 * unread, none is stopped) and the strict census rejects.
 */
function readPsPrograms(timeoutMs: number): Promise<Map<number, string>> {
  return new Promise((resolve, reject) => {
    // windows-console: posix-only (the POSIX processes capability)
    execFile('ps', PROGRAM_ARGS, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        reject(new Error(execFailure('ps', err, timeoutMs)));
        return;
      }
      const programs = parsePrograms(stdout ?? '');
      if (programs.size === 0) {
        reject(new Error('ps listed no programs'));
        return;
      }
      resolve(programs);
    });
  });
}

/** Errors that mean "not this process" while reading `/proc/<pid>/cwd` or `exe`: another user's, or gone. */
const PROC_SKIPPED = new Set(['EACCES', 'EPERM', 'ENOENT', 'ESRCH']);

/** What Linux appends to a `/proc/<pid>/exe` link once the executable's file is gone (replaced while running). */
const DELETED_SUFFIX = ' (deleted)';

/**
 * The file name of the executable a `/proc/<pid>/exe` link names. The kernel resolves symlinks, so
 * this is the real file's name, and appends ` (deleted)` once that file was replaced or removed: a
 * Node upgrade under a running Tower leaves every shellper's link so. The suffix is dropped.
 */
export function programOfExeLink(link: string): string {
  const file = link.endsWith(DELETED_SUFFIX) ? link.slice(0, -DELETED_SUFFIX.length) : link;
  return file.slice(file.lastIndexOf('/') + 1);
}

/**
 * Linux: the program of each of `pids`, from `<procRoot>/<pid>/exe`. A process the user may not
 * inspect, or one that exited since the table was read, is left out: unread, so named and never
 * stopped. Any other error rejects. With no `/proc` every pid is left out the same way.
 */
export async function readProcPrograms(pids: readonly number[], procRoot = '/proc'): Promise<Map<number, string>> {
  const programs = new Map<number, string>();
  await Promise.all(
    pids.map(async (pid) => {
      // `/proc` paths are POSIX paths on any host, so they are joined with '/', not the host's separator.
      const link = `${procRoot}/${pid}/exe`;
      try {
        programs.set(pid, programOfExeLink(await readlink(link)));
      } catch (err) {
        if (PROC_SKIPPED.has((err as NodeJS.ErrnoException).code ?? '')) return;
        throw new Error(`could not read ${link}: ${(err as Error).message}`);
      }
    }),
  );
  return programs;
}

/**
 * The census's program read, run after the table, so a process the table lists was already running
 * when it began (one started meanwhile is not misnamed as unread).
 * - Linux: `/proc/<pid>/exe` (`readProcPrograms`), only for lines that name the shellper script,
 *   the only processes any reader asks it of. Not `ps -o ucomm`: on Linux that is the main
 *   thread's name, and Node v26.15.0 renames its main thread `node-MainThread`.
 * - macOS: `ps -o ucomm` for every process (`readPsPrograms`): the exec'd file's name.
 */
function readPrograms(entries: readonly ProcessCensusEntry[], timeoutMs: number): Promise<Map<number, string>> {
  if (hostPlatform() !== 'linux') return readPsPrograms(timeoutMs);
  const named = entries.filter((entry) => entry.cmdline.includes(SHELLPER_SCRIPT_NAME)).map((entry) => entry.pid);
  return withTimeLimit(readProcPrograms(named), timeoutMs);
}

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
  const table = new Promise<ProcessCensusEntry[]>((resolve) => {
    // windows-console: posix-only (the POSIX processes capability)
    execFile('ps', CENSUS_ARGS, { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      resolve(parseCensus(stdout));
    });
  });
  // A failed program read leaves every entry without a program: no process reads as a shellper.
  return table.then((entries) =>
    entries.length === 0 ? entries : readPrograms(entries, 5000).then((programs) => withPrograms(entries, programs), () => entries),
  );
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
  // Both reads, each within `timeoutMs`, or a rejection: a failed program read is a failed census,
  // not a table of no shellpers.
  return strictPosixTable(timeoutMs).then((entries) =>
    readPrograms(entries, timeoutMs).then((programs) => withPrograms(entries, programs)),
  );
}

function strictPosixTable(timeoutMs: number): Promise<ProcessCensusEntry[]> {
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
async function getProcessStartTime(pid: number): Promise<number | null> {
  return (await readStartTimes([pid])).get(pid) ?? null;
}

/**
 * The start times of `pids` (as `getProcessStartTime`, which reads through this), in one read:
 * one `ps -p a,b,c -o pid=,lstart=` on macOS, procfs on Linux. A pid that cannot be read (it
 * exited) maps to null.
 */
export function readStartTimes(pids: readonly number[]): Promise<Map<number, number | null>> {
  const times = new Map<number, number | null>(pids.map((pid) => [pid, null]));
  if (times.size === 0) return Promise.resolve(times);
  if (process.platform === 'linux') {
    const listed = [...times.keys()];
    return Promise.all(listed.map((pid) => readProcStartTime(pid))).then((read) => {
      listed.forEach((pid, i) => times.set(pid, read[i]));
      return times;
    });
  }
  if (process.platform !== 'darwin') return Promise.resolve(times);
  return new Promise((resolve) => {
    try {
      // Bounded like the table read: Tower's shutdown and porch's signal relay await this.
      // windows-console: posix-only (the POSIX processes capability)
      execFile('ps', ['-p', [...times.keys()].join(','), '-o', 'pid=,lstart='], { timeout: TREE_TABLE_LIMIT_MS, maxBuffer: 4 * 1024 * 1024 }, (_err, stdout) => {
        // ps exits non-zero when a listed pid is gone, and still prints the others; one that
        // timed out leaves the start times it did not print unknown.
        for (const line of (stdout ?? '').split('\n')) {
          const fields = /^\s*(\d+)\s+(\S.*)$/.exec(line);
          if (!fields || !times.has(Number(fields[1]))) continue;
          const started = new Date(fields[2].trim()).getTime();
          times.set(Number(fields[1]), isNaN(started) ? null : started);
        }
        resolve(times);
      });
    } catch {
      // Defensive: if execFile throws synchronously (e.g., EPERM
      // in restricted environments), every start time is unknown.
      resolve(times);
    }
  });
}

/** `readStartTimes`, or the caller's per-pid seam when it gave one. */
async function startTimesOf(pids: readonly number[], lookup: StartTimeLookup | undefined): Promise<Map<number, number | null>> {
  if (lookup === undefined) return readStartTimes(pids);
  const read = await Promise.all(pids.map((pid) => lookup(pid)));
  return new Map(pids.map((pid, i) => [pid, read[i]]));
}

function getProcessesOnPort(port: number): number[] {
  try {
    // windows-console: posix-only (the POSIX processes capability)
    const result = execSync(`lsof -ti tcp:${port} -sTCP:LISTEN 2>/dev/null`, { encoding: 'utf-8' });
    return result
      .trim()
      .split('\n')
      .map((line) => parseInt(line, 10))
      .filter((pid) => !isNaN(pid));
  } catch {
    return [];
  }
}


/** The longest the teardown's process-table read may take. */
const TREE_TABLE_LIMIT_MS = 5000;

/**
 * Every process with its parent and process group (`ps -A -o pid=,ppid=,pgid=`), read now. A
 * failure, a timeout, a row that is not three numbers or an empty table REJECTS: teardown must
 * not read "could not read" as "no descendants".
 */
function readGroupTable(): Promise<ProcessGroupEntry[]> {
  return new Promise((resolve, reject) => {
    // windows-console: posix-only (the POSIX processes capability)
    execFile('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { timeout: TREE_TABLE_LIMIT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        reject(new Error(execFailure('ps', err, TREE_TABLE_LIMIT_MS)));
        return;
      }
      const rows: ProcessGroupEntry[] = [];
      for (const line of (stdout ?? '').split('\n')) {
        if (line.trim() === '') continue;
        const fields = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
        if (!fields) {
          reject(new Error(`unexpected ps output ${JSON.stringify(line.slice(0, 80))}`));
          return;
        }
        rows.push({ pid: Number(fields[1]), ppid: Number(fields[2]), pgid: Number(fields[3]) });
      }
      if (rows.length === 0) {
        reject(new Error('ps listed no processes'));
        return;
      }
      resolve(rows);
    });
  });
}

/** The processes descended from `rootPid` in `table`, by parent links; the root itself is not one. */
function descendantsIn(table: readonly ProcessGroupEntry[], rootPid: number): ProcessGroupEntry[] {
  const children = new Map<number, ProcessGroupEntry[]>();
  for (const row of table) {
    if (row.pid === row.ppid) continue;
    const siblings = children.get(row.ppid);
    if (siblings) siblings.push(row);
    else children.set(row.ppid, [row]);
  }
  const found: ProcessGroupEntry[] = [];
  const seen = new Set([rootPid]);
  const queue = [...(children.get(rootPid) ?? [])];
  for (let row = queue.shift(); row; row = queue.shift()) {
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    found.push(row);
    queue.push(...(children.get(row.pid) ?? []));
  }
  return found;
}

/**
 * How much earlier than the true start a start time can read (`getProcessStartTime`): macOS's
 * `lstart` is truncated to the second; Linux's boot time is whole seconds and `starttime` whole
 * clock ticks. The larger of the two, on both.
 */
export const START_TIME_PRECISION_MS = 1000 + 1000 / LINUX_USER_HZ;

/** A descendant the teardown recorded: its process group, and its start time (see `recordDescendants`). */
interface PosixMember extends TreeMember {
  pgid: number;
  /** Null when its start time could not be read; such a member is never `identified`. */
  creationTime: number | null;
  /** Signalled by its pid, or by the group it leads. */
  signalled: boolean;
  /** Its start time proves its identity, so an unchanged start time later still names it. */
  identified: boolean;
}

/**
 * The root's descendants, read before any signal (#1813): node-pty starts a session's PTY child
 * in a session of its own, so the root's process group does not hold it, nor anything that
 * starts its own group.
 *
 * A pid is only a number: between the table read and the signal, the process may exit and an
 * unrelated one take its pid. Signalling an unrelated process is the worse error, so a
 * descendant is signalled by its pid, or by the group it leads, only on proof that the pid names
 * a process of the tree. A second table read, after the start times and just before the signal,
 * gives it:
 * - a pid that read shows under the root is a process of the tree now, whichever process holds
 *   it: one that took the pid would have to be the tree's own child to be there;
 * - a pid that read shows outside the tree was reparented: as a member of the root's group or
 *   of a group a descendant led in the first read, or leading a group of its own id (an
 *   intermediate parent exited between the reads). Whether the pid still names the recorded
 *   process then rests on its start time: it must be older than the moment the first read began
 *   by at least START_TIME_PRECISION_MS. A process that took the pid started after the read, and
 *   a start time that can read up to that much early cannot tell such a process from one that
 *   started in the same second as the read. A younger one is reached only through a signalled
 *   group, never by its pid.
 * The same start-time test decides the escalation, later, when no read can show the tree: only
 * a member whose start time proves its identity is SIGKILLed by its pid (see `escalateTree`).
 * A descendant the second read shows under the root is signalled even when its start time could
 * not be read (a ps or /proc read that failed): it is recorded without one, never identified, so
 * never SIGKILLed by its pid, and the caller's wait follows it while it answers. One outside the
 * tree with no start time has nothing to prove it and is not recorded, nor is one the second
 * read shows nowhere, or outside the tree in a group neither recorded nor its own. Every
 * recorded one is in the snapshot, so the caller's wait reports it if it survives.
 */
async function recordDescendants(rootPid: number, opts: KillSessionTreeOptions): Promise<{ members: PosixMember[]; rootStart: number | null }> {
  const readTable = opts.groupTable ?? readGroupTable;
  const readAt = Date.now();
  const found = descendantsIn(await readTable(), rootPid);
  // An escalation checks the root against its start time too, read in the same batch.
  const escalating = opts.escalateAfterMs !== undefined;
  if (found.length === 0 && !escalating) return { members: [], rootStart: null };
  const starts = await startTimesOf([...(escalating ? [rootPid] : []), ...found.map((row) => row.pid)], opts.startTime);
  const rootStart = escalating ? (starts.get(rootPid) ?? null) : null;
  if (found.length === 0) return { members: [], rootStart };
  const again = await readTable();
  const stillUnder = new Set(descendantsIn(again, rootPid).map((row) => row.pid));
  const groups = new Set([rootPid, ...found.filter((row) => row.pgid === row.pid).map((row) => row.pid)]);
  const groupNow = new Map(again.map((row) => [row.pid, row.pgid]));
  const members = found.flatMap((row): PosixMember[] => {
    const started = starts.get(row.pid) ?? null;
    const pgidNow = groupNow.get(row.pid);
    const under = stillUnder.has(row.pid);
    const inGroup = pgidNow !== undefined && pgidNow !== row.pid && groups.has(pgidNow);
    const leadsOwn = pgidNow !== undefined && pgidNow === row.pid;
    if (!(under || inGroup || leadsOwn)) return [];
    if (started === null && !under) return [];
    const identified = started !== null && started + START_TIME_PRECISION_MS <= readAt;
    // The group is the second read's: a descendant that set its own group or session between the
    // reads is reached through that group, not the one it left.
    return [{ pid: row.pid, pgid: pgidNow ?? row.pgid, creationTime: started, signalled: under || identified, identified }];
  });
  return { members, rootStart };
}

/** Signals a stopped process acts on only once it is continued (all but these three). */
const NEEDS_NO_CONTINUE = new Set<NodeJS.Signals>(['SIGKILL', 'SIGSTOP', 'SIGCONT']);

/**
 * Send `signal` to the root's process group (or, failing that and when asked, the root alone),
 * to each group a signalled member leads, and to each signalled member in neither, so each
 * process gets it once. Any other member is reached only through one of those groups. Then
 * SIGCONT the same targets, so a stopped process acts on it. Returns every target that was
 * signalled; the root's (its group, or the root alone) is first when it landed.
 */
function signalTree(rootPid: number, members: readonly PosixMember[], signal: NodeJS.Signals, opts: KillSessionTreeOptions): number[] {
  const kill = opts.kill ?? defaultKill;
  const send = (target: number, sig: NodeJS.Signals): boolean => {
    try {
      kill(target, sig);
      return true;
    } catch {
      return false; // Already dead
    }
  };
  const reached: number[] = [];
  if (send(-rootPid, signal)) reached.push(-rootPid);
  else if (opts.fallbackToPid && send(rootPid, signal)) reached.push(rootPid);
  const signalled = members.filter((m) => m.signalled);
  const groups = new Set([rootPid, ...signalled.filter((m) => m.pgid === m.pid).map((m) => m.pid)]);
  for (const member of signalled) {
    const target = member.pgid === member.pid ? -member.pid : groups.has(member.pgid) ? null : member.pid;
    if (target !== null && send(target, signal)) reached.push(target);
  }
  if (!NEEDS_NO_CONTINUE.has(signal)) for (const target of reached) send(target, 'SIGCONT');
  return reached;
}

/**
 * SIGKILL the root's group and each identified member still running as the process recorded
 * (same start time), with the group it leads. For an identified member the comparison is proof:
 * a process that took its pid since started after the table read, so its start time reads later
 * than the recorded one. A member whose pid now belongs to another process is left alone, and
 * one not identified (under a second old at the read) is reached only through the root's group.
 */
async function escalateTree(
  rootTarget: number | undefined,
  rootStart: number | null,
  members: readonly PosixMember[],
  opts: KillSessionTreeOptions,
): Promise<void> {
  const kill = opts.kill ?? defaultKill;
  const send = (target: number): void => {
    try {
      kill(target, 'SIGKILL');
    } catch {
      // Already dead
    }
  };
  const answers = (pid: number): boolean => {
    try {
      kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // The root is SIGKILLed only as its first signal reached it: a group that signal could not
  // reach is no evidence of anything. Nor is it when its pid now names a process that started
  // at another time: the root exited, its group emptied, and the pid was taken. A root that is
  // gone leaves a group id no one can take while that group has members.
  const rootPid = rootTarget === undefined ? undefined : Math.abs(rootTarget);
  const rootAnswers = rootPid !== undefined && rootStart !== null && answers(rootPid);
  const answering = members.filter((m) => m.identified && answers(m.pid));
  const starts = await startTimesOf([...(rootAnswers ? [rootPid] : []), ...answering.map((m) => m.pid)], opts.startTime);
  if (rootTarget !== undefined) {
    const rootNow = rootAnswers ? (starts.get(rootPid!) ?? null) : null;
    if (rootNow === null || rootNow === rootStart) send(rootTarget);
  }
  answering.forEach((member) => {
    if (starts.get(member.pid) !== member.creationTime) return;
    if (member.pgid === member.pid) send(-member.pid);
    send(member.pid);
  });
}

/**
 * The process table could not be read (#1813), so only the root's group could be signalled. A
 * caller that counts or waits on what it stopped reads `signaled` and `snapshot` from here.
 */
export class TreeTableUnreadableError extends Error {
  readonly signaled: boolean;
  readonly snapshot: TreeSnapshot;

  constructor(message: string, signaled: boolean, snapshot: TreeSnapshot) {
    super(message);
    this.name = 'TreeTableUnreadableError';
    this.signaled = signaled;
    this.snapshot = snapshot;
  }
}

async function killPosixTree(rootPid: number, opts: KillSessionTreeOptions): Promise<KillSessionTreeResult> {
  let members: PosixMember[] = [];
  let rootStart: number | null = null;
  let unread: Error | null = null;
  try {
    ({ members, rootStart } = await recordDescendants(rootPid, opts));
  } catch (err) {
    unread = err as Error;
  }
  const reached = signalTree(rootPid, members, opts.signal ?? 'SIGTERM', opts);
  const signaled = reached.length > 0;
  const rootTarget = reached.find((target) => target === -rootPid || target === rootPid);
  if (signaled && opts.escalateAfterMs !== undefined && !opts.cancelEscalation?.aborted) {
    const escalation = setTimeout(() => {
      escalateTree(rootTarget, rootStart, members, opts).catch(() => {
        // A start time that cannot be read leaves that member alone; the caller's wait reports it
      });
    }, opts.escalateAfterMs);
    opts.cancelEscalation?.addEventListener('abort', () => clearTimeout(escalation), { once: true });
  }
  if (unread !== null) {
    const what = signaled ? `only the process group of ${rootPid} was signalled` : `nothing was signalled (process ${rootPid} is gone)`;
    throw new TreeTableUnreadableError(`could not read the process table, so ${what}: ${unread.message}`, signaled, { rootPid, members: [] });
  }
  return { signaled, snapshot: { rootPid, members: members.map(({ pid, creationTime }) => ({ pid, creationTime })) } };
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

  killTree: killPosixTree,

  async waitForTreeExit(rootPid, snapshot, timeoutMs, opts) {
    // Probes the process group (`process.kill(-rootPid, 0)`) and each snapshot member: a
    // shellper's PTY child runs in a session of its own, outside the group (#2100).
    const pollMs = opts.pollMs ?? 100;
    const kill = opts.kill ?? defaultKill;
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
        const starts = await startTimesOf(members.map((m) => m.pid), opts.startTime);
        members = members.filter((m) => m.creationTime === null || starts.get(m.pid) === m.creationTime);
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
