/**
 * Test teardown for a real shellper and every process under it (#2174).
 * POSIX only: the suites that start real shellpers skip on win32.
 *
 * A shellper spawned `detached: true` leads its own process group, but its PTY
 * child is not in it: node-pty starts that child in a session of its own
 * (POSIX_SPAWN_SETSID on macOS, forkpty on Linux), so `kill(-shellperPid)`
 * never reaches it. Usually the child dies with the shellper anyway, hung up
 * by the closing PTY master. Not when the hangup cannot reach it: a node-pty
 * spawn-helper killed before it opened its terminal has no controlling
 * terminal, and on macOS its open() of the slave then waits forever. #2174
 * found such processes days old, keeping finished checkouts from being
 * cleaned up.
 *
 * So the teardown relies on neither the group nor the hangup. It freezes the
 * shellper so it cannot start another child, reads the process table, kills
 * the shellper, each descendant and each group a descendant leads, and fails,
 * naming them, if any is still alive afterwards.
 */

import { execFileSync } from 'node:child_process';

/** How long killed processes get to disappear before the teardown fails. */
const GONE_TIMEOUT_MS = 5_000;

interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
}

function readProcessTable(): ProcessRow[] {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8' });
  const rows = out.split('\n').filter((line) => line.trim() !== '').map((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) throw new Error(`unreadable process table row: "${line}"`);
    return { pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]) };
  });
  if (rows.length === 0) throw new Error('the process table read empty');
  return rows;
}

/** One `ps` field of `pid`, or null when there is no such process. */
function psField(pid: number, field: string): string | null {
  try {
    return execFileSync('ps', ['-ww', '-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' }).trim();
  } catch (err) {
    // ps exits 1 with no output when the pid does not exist.
    const { status, stdout } = err as { status?: number; stdout?: string };
    if (status === 1 && !stdout?.trim()) return null;
    throw err;
  }
}

/** `pid` (when it is in `table`) and every process descended from it. */
function treeOf(pid: number, table: ProcessRow[]): ProcessRow[] {
  const tree = table.filter((row) => row.pid === pid);
  const seen = new Set(tree.map((row) => row.pid));
  for (let i = 0; i < tree.length; i++) {
    const parent = tree[i].pid;
    for (const row of table) {
      if (row.ppid === parent && !seen.has(row.pid)) {
        seen.add(row.pid);
        tree.push(row);
      }
    }
  }
  return tree;
}

/** The processes descended from `pid`, with their process groups. */
export function descendantsOf(pid: number): { pid: number; pgid: number }[] {
  return treeOf(pid, readProcessTable())
    .filter((row) => row.pid !== pid)
    .map((row) => ({ pid: row.pid, pgid: row.pgid }));
}

/**
 * Whether `pid` runs. A zombie answers signal 0 but is dead, waiting to be
 * reaped. EPERM means a process another user owns holds the pid: it runs.
 */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    if (code !== 'EPERM') throw err;
  }
  const stat = psField(pid, 'stat');
  return stat !== null && !stat.startsWith('Z');
}

function signal(target: number, sig: NodeJS.Signals): void {
  try {
    process.kill(target, sig);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
}

/** SIGKILL `pid` and the process group it leads, for a test's last-resort cleanup. */
export function killProcessAndGroup(pid: number): void {
  signal(-pid, 'SIGKILL');
  signal(pid, 'SIGKILL');
}

/**
 * Stop the shellper `shellperPid` and every process under it, and fail if any
 * of them is still alive afterwards.
 *
 * `marker` is a string unique to the calling test that the shellper's command
 * line carries (its socket path, or the temp dir holding it). A shellper that
 * already exited has nothing left to stop. A running process at `shellperPid`
 * whose command line lacks the marker is not signalled: the teardown fails
 * instead, since that is another process or a wrong marker.
 */
export async function stopShellperTree(shellperPid: number, marker: string): Promise<void> {
  if (!isRunning(shellperPid)) return;
  const args = psField(shellperPid, 'args');
  if (args === null || !args.includes(marker)) {
    // It may have exited (or become a zombie, whose argv is gone) since the check.
    if (!isRunning(shellperPid)) return;
    throw new Error(`process ${shellperPid} is not this test's shellper: its command line lacks ${marker}`);
  }

  signal(shellperPid, 'SIGSTOP');
  let table: ProcessRow[];
  try {
    table = readProcessTable();
  } catch (err) {
    // Never leave the shellper stopped: a stopped process never exits.
    signal(shellperPid, 'SIGKILL');
    throw err;
  }
  const tree = treeOf(shellperPid, table);
  for (const row of tree) {
    if (row.pgid === row.pid) signal(-row.pid, 'SIGKILL');
    signal(row.pid, 'SIGKILL');
  }

  const deadline = Date.now() + GONE_TIMEOUT_MS;
  let left = tree.map((row) => row.pid).filter(isRunning);
  while (left.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    left = left.filter(isRunning);
  }
  if (left.length > 0) {
    throw new Error(`shellper ${shellperPid} teardown left processes running: ${left.join(', ')}`);
  }
}

/**
 * `stopShellperTree` for every pid in `pids`, emptying the set. Every one is
 * stopped before any failure is reported.
 */
export async function stopShellperTrees(pids: Set<number>, marker: string): Promise<void> {
  const failures: string[] = [];
  for (const pid of pids) {
    try {
      await stopShellperTree(pid, marker);
    } catch (err) {
      failures.push((err as Error).message);
    }
  }
  pids.clear();
  if (failures.length > 0) throw new Error(failures.join('; '));
}
