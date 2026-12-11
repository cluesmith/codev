/**
 * The unit suite's guard on signals (Issue #2221).
 *
 * A test ran Tower's reconcile over rows with made-up process ids, and the reconcile sent a real
 * SIGTERM to whichever of those ids existed on the machine running the suite: ordinarily someone
 * else's processes, possibly the test runner's own. No test failed, so nobody knew.
 *
 * `vitest-signal-guard.ts` installs this in every unit test file. It replaces `process.kill` with
 * one that signals only the test's own processes: what the file's test process started, directly
 * or through something it started. Any other signal is not sent. It throws EPERM to the caller,
 * as the OS would for a process that is not the caller's to signal, and fails the test that was
 * running, even when the caller swallowed the error. A liveness probe (signal 0) does nothing to
 * its target and goes through, and so does a signal to an id no process has (ESRCH).
 *
 * Not covered: `ChildProcess.kill()`, which reaches only the caller's own child; a `kill` command;
 * and what a process the test started does itself.
 *
 * Imports only Node built-ins: what a setup file imports is already loaded when a test file
 * mocks it.
 */

import { execFileSync } from 'node:child_process';
import { win32 } from 'node:path';

/**
 * A row of the process table. `pgid` is 0 on Windows, which has no process groups. `started` is
 * when the process started, in ms: only ever compared with another read of the same table.
 */
export interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  started: number;
}

/** The processes known to be the test's own: pid to when it started, since an id can be reused. */
export type OwnProcesses = Map<number, number>;

/** Whose process a signal's target is: the test's own, nobody's, or someone else's. */
export type Owner = 'own' | 'none' | 'foreign';

/** How far two reads of one start time may differ: `ps` gives whole seconds, and Linux derives them from the clock. */
const START_TOLERANCE_MS = process.platform === 'win32' ? 0 : 2_000;

/**
 * Bring `own` up to date with `table`: drop every process that has gone or whose id another
 * process has taken, and add every one descended from `root` (not itself). One already known
 * stays when its parent exits. A child cannot be older than its parent: Windows goes on naming a
 * parent that has exited, whose id may since have been taken by a process of the test's.
 */
export function refreshOwn(own: OwnProcesses, table: readonly ProcessRow[], root: number): void {
  const now = new Map(table.map((row) => [row.pid, row.started]));
  for (const [pid, started] of own) {
    const startedNow = now.get(pid);
    if (startedNow === undefined || Math.abs(startedNow - started) > START_TOLERANCE_MS) own.delete(pid);
  }
  const parents = new Map(own);
  const rootStarted = now.get(root);
  if (rootStarted !== undefined) parents.set(root, rootStarted);
  for (let before = -1; before !== parents.size; ) {
    before = parents.size;
    for (const { pid, ppid, started } of table) {
      const parentStarted = parents.get(ppid);
      if (parentStarted === undefined || parents.has(pid) || started < parentStarted - START_TOLERANCE_MS) continue;
      parents.set(pid, started);
      own.set(pid, started);
    }
  }
}

/**
 * Whose `target` is, given the process table and the test's own processes in it. A negative
 * target is a process group: the test's when the test's process leads it, or when every member is
 * the test's. 0 and -1 address the caller's own group and every process: never the test's.
 */
export function ownerOf(target: number, own: ReadonlyMap<number, number>, table: readonly ProcessRow[]): Owner {
  if (!Number.isInteger(target) || target === 0 || target === -1) return 'foreign';
  const id = Math.abs(target);
  const named = table.filter((row) => (target < 0 ? row.pgid : row.pid) === id);
  if (named.length === 0) return 'none';
  return own.has(id) || named.every((row) => own.has(row.pid)) ? 'own' : 'foreign';
}

// Taken now, before a test can mock the module or fake the clock.
const run = execFileSync;
const parseDate = Date.parse.bind(Date);
const clock = process.hrtime.bigint.bind(process.hrtime);

/**
 * How long one read of the table serves more signals to the processes it showed to be the test's.
 * A read blocks the test, and a teardown signals one process twice (SIGTERM, then SIGCONT): a
 * read in between holds up the exit the test is about to look for. Too short for POSIX to reuse
 * an id; Windows can reuse one at once, so there every signal reads.
 */
const READ_SERVES_NS = process.platform === 'win32' ? 0n : 500_000_000n;

const WINDOWS_TABLE = 'Get-CimInstance Win32_Process | ForEach-Object { $s = 0; ' +
  'if ($_.CreationDate) { $s = [long][math]::Floor($_.CreationDate.ToUniversalTime().Ticks / 10000) }; ' +
  "'{0} {1} 0 {2}' -f $_.ProcessId, $_.ParentProcessId, $s }";

/** Every process now. Throws when it cannot be read: the signal is then not sent. */
function readTable(): ProcessRow[] {
  const windows = process.platform === 'win32';
  const out = windows
    ? run(
      win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell\\v1.0\\powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TABLE],
      { encoding: 'utf8', windowsHide: true, timeout: 20_000 },
    )
    : run('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=,lstart='], {
      encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024, env: { LC_ALL: 'C', TZ: 'UTC' },
    });
  const rows: ProcessRow[] = [];
  for (const line of out.split('\n')) {
    const fields = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line);
    if (!fields) continue;
    const started = windows ? Number(fields[4]) : parseDate(`${fields[4]} UTC`);
    if (Number.isNaN(started)) throw new Error(`the test harness could not read a start time: ${line}`);
    rows.push({ pid: Number(fields[1]), ppid: Number(fields[2]), pgid: Number(fields[3]), started });
  }
  if (rows.length === 0) throw new Error('the test harness could not read the process table');
  return rows;
}

interface GuardState {
  /** Kept between reads, so a process whose parent has since exited stays the test's. */
  own: OwnProcesses;
  /** When the table was last read (`process.hrtime`). */
  readAt: bigint | null;
  refused: string[];
  /** The real `process.kill`. */
  osKill: typeof process.kill;
}

function killError(code: 'EPERM' | 'ESRCH'): NodeJS.ErrnoException {
  return Object.assign(new Error(`kill ${code}`), { code, syscall: 'kill' });
}

/** The failure a test is given for a signal that was not its to send. */
export function foreignSignalMessage(target: number, signal: string | number | undefined, stack: string): string {
  const what = target < 0 ? `process group ${Math.abs(target)}` : `process ${target}`;
  return `Test harness guard (#2221): this test tried to signal ${what} (${signal ?? 'SIGTERM'}), which is not a process ` +
    'the test started. Nothing was sent. Stub process.kill, or use the id of a process the test started itself.\n' +
    `Signalled from:\n${stack}`;
}

const STATE_KEY = '__codevSignalGuard2221';

/** Replace `process.kill` for this process, once (with `isolate: false` one process runs many files). */
export function installSignalGuard(): GuardState {
  const g = globalThis as Record<string, unknown>;
  const installed = g[STATE_KEY] as GuardState | undefined;
  if (installed) return installed;

  const osKill = process.kill.bind(process);
  const state: GuardState = { own: new Map(), readAt: null, refused: [], osKill };
  g[STATE_KEY] = state;

  const owner = (target: number): Owner => {
    if (state.own.has(Math.abs(target)) && state.readAt !== null && clock() - state.readAt < READ_SERVES_NS) return 'own';
    const table = readTable();
    state.readAt = clock();
    refreshOwn(state.own, table, process.pid);
    return ownerOf(target, state.own, table);
  };

  process.kill = ((pid: number, signal?: string | number): true => {
    if (signal === 0) return osKill(pid, 0);
    const target = Number(pid);
    try {
      osKill(target, 0);
    } catch (err) {
      // No such process: nothing to signal. EPERM is someone else's process, refused below.
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
    }
    const whose = owner(target);
    if (whose === 'own') return osKill(pid, signal);
    if (whose === 'none') throw killError('ESRCH'); // It exited since the probe.
    const stack = (new Error().stack ?? '').split('\n').slice(2).join('\n');
    state.refused.push(foreignSignalMessage(target, signal, stack));
    throw killError('EPERM');
  }) as typeof process.kill;
  return state;
}

/**
 * Signal a process the caller has itself identified as one the test started, past the guard. Only
 * for `tracked-pids.ts`, which stops Windows orphans: their parent has exited before any read of
 * the process table, so nothing in it says they are the test's.
 */
export function signalIdentified(pid: number, signal: NodeJS.Signals): void {
  const state = (globalThis as Record<string, unknown>)[STATE_KEY] as GuardState | undefined;
  (state?.osKill ?? process.kill)(pid, signal);
}

/** Throw for every signal refused since the last call; called after each test and each file. */
export function failOnForeignSignal(state: GuardState): void {
  const refused = state.refused.splice(0);
  if (refused.length > 0) throw new Error(refused.join('\n\n'));
}
