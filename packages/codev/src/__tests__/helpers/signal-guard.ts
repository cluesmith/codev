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

/** A row of the process table. `pgid` is 0 on Windows, which has no process groups. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
}

/** Whose process a signal's target is: the test's own, nobody's, or someone else's. */
export type Owner = 'own' | 'none' | 'foreign';

/** Adds every process in `table` descended from `root` (not itself) to `own`. */
export function addDescendants(own: Set<number>, table: readonly ProcessRow[], root: number): void {
  const parents = new Set([root, ...own]);
  for (let before = -1; before !== parents.size; ) {
    before = parents.size;
    for (const row of table) if (parents.has(row.ppid)) parents.add(row.pid);
  }
  parents.delete(root);
  for (const pid of parents) own.add(pid);
}

/**
 * Whose `target` is, given the process table and the pids known to be the test's own. A negative
 * target is a process group: the test's when the test's process leads it, or when every member is
 * the test's. 0 and -1 address the caller's own group and every process: never the test's.
 */
export function ownerOf(target: number, own: ReadonlySet<number>, table: readonly ProcessRow[]): Owner {
  if (!Number.isInteger(target) || target === 0 || target === -1) return 'foreign';
  const id = Math.abs(target);
  if (own.has(id)) return 'own';
  const named = table.filter((row) => (target < 0 ? row.pgid : row.pid) === id);
  if (named.length === 0) return 'none';
  return named.every((row) => own.has(row.pid)) ? 'own' : 'foreign';
}

// Taken now, before a test can mock the module or fake the clock.
const run = execFileSync;
const clock = process.hrtime.bigint.bind(process.hrtime);

/** Every process now. Throws when it cannot be read: the signal is then not sent. */
function readTable(): ProcessRow[] {
  const out = process.platform === 'win32'
    ? run(
      win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell\\v1.0\\powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} 0' -f $_.ProcessId, $_.ParentProcessId }"],
      { encoding: 'utf8', windowsHide: true, timeout: 20_000 },
    )
    : run('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
  const rows: ProcessRow[] = [];
  for (const line of out.split('\n')) {
    const fields = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (fields) rows.push({ pid: Number(fields[1]), ppid: Number(fields[2]), pgid: Number(fields[3]) });
  }
  if (rows.length === 0) throw new Error('the test harness could not read the process table');
  return rows;
}

interface GuardState {
  /** Pids known to be the test's own. Kept, so one whose parent has since exited stays the test's. */
  own: Set<number>;
  readAt: bigint | null;
  refused: string[];
}

/** How long a read of the table serves signals to pids already known to be the test's own. */
const REREAD_NS = 1_000_000_000n;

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

  const state: GuardState = { own: new Set(), readAt: null, refused: [] };
  g[STATE_KEY] = state;
  const osKill = process.kill.bind(process);

  const owner = (target: number): Owner => {
    const known = state.own.has(Math.abs(target));
    // Windows keeps a process's parent id after that parent exits, and a read there takes
    // seconds, so a known pid needs no read. On POSIX each read remembers the children of a
    // process about to be ended, which are reparented once it is.
    const fresh = state.readAt !== null && clock() - state.readAt < REREAD_NS;
    if (known && (fresh || process.platform === 'win32')) return 'own';
    const table = readTable();
    state.readAt = clock();
    addDescendants(state.own, table, process.pid);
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

/** Throw for every signal refused since the last call; called after each test and each file. */
export function failOnForeignSignal(state: GuardState): void {
  const refused = state.refused.splice(0);
  if (refused.length > 0) throw new Error(refused.join('\n\n'));
}
