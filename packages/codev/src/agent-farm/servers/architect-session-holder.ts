/**
 * Issue #1224: detect and reclaim live processes that hold an architect's
 * conversation session id, so an architect launch never bakes a colliding
 * `claude --resume <id>` into a permanent crash loop.
 *
 * Two holder classes were observed after a workspace restart (forensic timeline
 * on the issue):
 *   1. OUR OWN superseded shellper for the same architect identity — a remnant
 *      from before the restart, or a previous crash-looping instance. Its claude
 *      child dies within seconds of every respawn, so the child is absent most
 *      of the time; the durable evidence is the *shellper parent's* argv, which
 *      carries the session id in its JSON config (`"--session-id","<id>"`).
 *   2. A FOREIGN process — e.g. an interactive `claude` the user started by hand
 *      on their own tty (holder case in incident 3). This must NEVER be touched:
 *      it is not ours to kill.
 *
 * The policy: reclaim (kill + resume) only OUR OWN superseded shellper, proven
 * by shellper-main.js + matching session id + matching cwd + matching
 * CODEV_ARCHITECT_NAME. Anything else that holds the id is foreign → mint fresh.
 *
 * Spec 2041: the Machine Manager resumes the same way and has no workspace or
 * architect name, so its identity is machine scope: shellper-main.js + matching
 * session id + cwd equal to its home + its identity variable `CODEV_MACHINE_MANAGER`.
 */

import { isWindows } from '../../lib/platform.js';
import { hostPaths } from '../../lib/platform/host-paths.js';
import { processes, type CensusReadOptions } from '../../lib/platform/processes.js';
import { killSessionTree } from '../../lib/process-tree.js';
import { listProcessCensus } from './process-census.js';
import { shellperArgvText, shellperConfigOf, shellperTeardownIdentities, type ProcessLine } from '../../terminal/shellper-cmdline.js';
import { readJsonStringField } from '../../terminal/shellper-config-field.js';
import { MACHINE_MANAGER_ENV, MACHINE_MANAGER_ENV_VALUE, RETIRED_MACHINE_MANAGER_ENV } from '../utils/machine-manager-identity.js';

export interface ProcessEntry extends ProcessLine {
  pid: number;
  /** As the census reports it: the joined argv on POSIX, the raw command line on Windows. */
  cmdline: string;
  /** POSIX: what the process runs (`ProcessCensusEntry.program`); a shellper is a node program (#2201). */
  program?: string;
  /** Windows: creation time from the census (epoch ms), so a reap can check the pid is still this process. */
  creationTime?: number;
}

/**
 * The session-flag needle forms a live holder's argv can carry the id in:
 *   - `--session-id <id>` / `--resume <id>` — a claude CHILD's shell argv
 *   - `--session-id=<id>` / `--resume=<id>` — the `=`-joined shell variant
 *   - `"--session-id","<id>"` / `"--resume","<id>"` — the shellper PARENT's
 *     JSON config argv (Issue #1224: catches a remnant shellper whose child is
 *     dead between crash-loop respawns).
 */
export function sessionIdNeedles(sessionId: string): string[] {
  return ['--session-id', '--resume'].flatMap((flag) => [
    `${flag} ${sessionId}`,
    `${flag}=${sessionId}`,
    `"${flag}","${sessionId}"`,
  ]);
}

/** True when a process's argv references `sessionId` as a session-flag argument. */
export function cmdlineHoldsSession(cmdline: string, sessionId: string): boolean {
  const needles = sessionIdNeedles(sessionId);
  return needles.some((needle) => cmdline.includes(needle));
}

export interface ArchitectIdentity {
  /** Absolute workspace path the shellper runs in (`cwd` in its config). */
  workspacePath: string;
  /** The architect name (shellper config env `CODEV_ARCHITECT_NAME`). */
  architectName: string;
}

/** Spec 2041: the Machine Manager's identity, in machine scope. */
export interface MachineManagerHolderIdentity {
  /** Its home directory, the shellper's `cwd`. */
  machineManagerHome: string;
}

/** Whose superseded shellper may be reclaimed: an architect's or the Machine Manager's. */
export type SessionHolderIdentity = ArchitectIdentity | MachineManagerHolderIdentity;

function isMachineManagerIdentity(identity: SessionHolderIdentity): identity is MachineManagerHolderIdentity {
  return 'machineManagerHome' in identity;
}

/** How a log line names the identity: `Architect 'main'` or `Machine Manager`. */
function describeIdentity(identity: SessionHolderIdentity): string {
  return isMachineManagerIdentity(identity) ? 'Machine Manager' : `Architect '${identity.architectName}'`;
}

/** The directory a log line names: the workspace, or the Machine Manager's home. */
function identityDirectory(identity: SessionHolderIdentity): string {
  return isMachineManagerIdentity(identity) ? identity.machineManagerHome : identity.workspacePath;
}

/**
 * True when `proc` is one of OUR OWN shellper processes for `identity`:
 * a shellper (by what it runs, `shellperConfigOf`) whose JSON config
 * argument carries the matching workspace cwd and `CODEV_ARCHITECT_NAME`. The cwd match tolerates symlink variants (macOS
 * `/tmp` vs `/private/tmp`), mirroring verifySessionOwnership.
 *
 * This is the airtight-identity gate before any kill: if any field cannot be
 * positively confirmed, this returns false and the caller must not reclaim.
 */
export function isOwnArchitectShellper(proc: ProcessLine, identity: ArchitectIdentity): boolean {
  const config = shellperConfigOf(proc);
  if (config === null) return false;

  const cfgName = readJsonStringField(config, 'CODEV_ARCHITECT_NAME');
  if (cfgName !== identity.architectName) return false;

  const cfgCwd = readJsonStringField(config, 'cwd');
  if (!cfgCwd) return false;
  return hostPaths().sameDirectory(cfgCwd, identity.workspacePath);
}

/**
 * Spec 2041: true when `proc` is one of OUR OWN shellpers for the Machine Manager: a
 * shellper whose JSON config argument carries `CODEV_MACHINE_MANAGER=1` and a cwd equal to its
 * home. The same airtight gate as for architects: anything not positively confirmed is false.
 *
 * Issue #2126: a shellper a Codev 4.0.0 Tower started carries that version's name for the variable,
 * `CODEV_SITE_MANAGER=1`, in the same home (kept, so its conversation resumes). It is ours too, so
 * it is reclaimed rather than left running beside a second Machine Manager.
 */
export function isOwnMachineManagerShellper(proc: ProcessLine, identity: MachineManagerHolderIdentity): boolean {
  const config = shellperConfigOf(proc);
  if (config === null) return false;
  if (
    readJsonStringField(config, MACHINE_MANAGER_ENV) !== MACHINE_MANAGER_ENV_VALUE &&
    readJsonStringField(config, RETIRED_MACHINE_MANAGER_ENV) !== MACHINE_MANAGER_ENV_VALUE
  ) {
    return false;
  }
  const cfgCwd = readJsonStringField(config, 'cwd');
  if (!cfgCwd) return false;
  return hostPaths().sameDirectory(cfgCwd, identity.machineManagerHome);
}

/** Whether `proc` is our own shellper for `identity`, an architect or the Machine Manager. */
export function isOwnShellper(proc: ProcessLine, identity: SessionHolderIdentity): boolean {
  return isMachineManagerIdentity(identity)
    ? isOwnMachineManagerShellper(proc, identity)
    : isOwnArchitectShellper(proc, identity);
}

/**
 * Snapshot every running process for the matchers here, from the census: on POSIX its strict
 * read (both `ps` reads, what each process runs and its argv, #2201), on Windows the census (Spec
 * 1658). Command lines are as the census reports them (raw on Windows: `shellperConfigOf` splits
 * them exactly). Rejects on failure; callers decide how to degrade. `read.fresh` bypasses the
 * Windows census's short TTL cache (POSIX always reads now): a check that must see a process
 * started or ended a moment ago asks for it (#2252).
 */
export async function listProcessEntries(read?: CensusReadOptions): Promise<ProcessEntry[]> {
  const census = isWindows() ? await listProcessCensus(read) : await processes().strictCensus(5000);
  return census.map((entry) => ({
    pid: entry.pid,
    cmdline: entry.cmdline,
    program: entry.program,
    creationTime: entry.creationTime,
  }));
}

export interface SessionHolderClassification {
  /** PIDs of OUR OWN superseded shellpers holding this session (safe to reap). */
  reclaimable: number[];
  /** True when some holder is NOT positively ours — must not be touched. */
  foreign: boolean;
  /** PIDs of those foreign holders, to name them (Issue #2252). */
  foreignPids: number[];
}

/**
 * Classify every live holder of `sessionId` into reclaimable-own vs foreign.
 * A holder is reclaimable only when it is one of our own architect shellpers
 * (identity-matched); any other holder (a bare `claude`, a shellper for a
 * different identity, an unparseable match) is foreign.
 *
 * On `ps` failure returns `{reclaimable: [], foreign: false, foreignPids: []}` — no positive
 * evidence, so the caller resumes as it would have before this guard existed.
 */
export function classifyArchitectSessionHolder(opts: {
  sessionId: string;
  identity: SessionHolderIdentity;
  /** Exclude this pid (e.g. Tower's own) from consideration. */
  selfPid?: number;
  /** The process snapshot (see `listProcessEntries`). */
  list: () => ProcessEntry[];
}): SessionHolderClassification {
  const list = opts.list;
  let entries: ProcessEntry[];
  try {
    entries = list();
  } catch {
    return { reclaimable: [], foreign: false, foreignPids: [] };
  }

  const reclaimable: number[] = [];
  const foreignPids: number[] = [];
  for (const entry of entries) {
    const { pid } = entry;
    if (opts.selfPid !== undefined && pid === opts.selfPid) continue;
    // The session needles are argv text: Windows argv quoting undone first (a no-op on POSIX).
    if (!cmdlineHoldsSession(shellperArgvText(entry.cmdline), opts.sessionId)) continue;
    if (isOwnShellper(entry, opts.identity)) {
      reclaimable.push(pid);
    } else {
      foreignPids.push(pid);
    }
  }
  return { reclaimable, foreign: foreignPids.length > 0, foreignPids };
}

/**
 * Find PIDs of OUR OWN architect shellpers for `identity`, regardless of which
 * session they hold. Used by remove-architect to reap a live-process-without-a-
 * registry-row zombie (Issue #1224 symptom B) — there is no stored session id to
 * key on, so identity (shellper-main.js + cwd + CODEV_ARCHITECT_NAME) is the key.
 */
export async function findOwnArchitectShellpers(opts: {
  identity: ArchitectIdentity;
  selfPid?: number;
  list?: () => ProcessEntry[] | Promise<ProcessEntry[]>;
}): Promise<number[]> {
  const list = opts.list ?? listProcessEntries;
  let entries: ProcessEntry[];
  try {
    entries = await list();
  } catch {
    return [];
  }
  const pids: number[] = [];
  for (const entry of entries) {
    if (opts.selfPid !== undefined && entry.pid === opts.selfPid) continue;
    if (isOwnArchitectShellper(entry, opts.identity)) pids.push(entry.pid);
  }
  return pids;
}

/** Whether a pid is still alive (signal 0 probe). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH → gone; EPERM → alive but not ours to signal (treat as alive).
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Kill a shellper's whole session tree: on POSIX its process group (falling back
 * to the single pid) and every descendant the process table ties to it, the PTY
 * child included (#1813); on Windows the census snapshot and taskkill. Resolves
 * once the teardown has run, which the reap must not outrun. Rejects when the
 * process table (POSIX) or the census (Windows) could not be read, so the reap
 * can report it.
 */
async function killProcessGroup(pid: number, signal: NodeJS.Signals, startTime?: number, jobName?: string): Promise<void> {
  const { jobError } = await killSessionTree(pid, { signal, fallbackToPid: true, rootStartTime: startTime, jobName });
  if (jobError !== undefined) throw new Error(jobError);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Reap the given superseded-shellper PIDs: SIGTERM the process group, poll for
 * death, then SIGKILL any survivor. Resolves once every pid is gone. The wait
 * matters: the killed shellper's child must release the session lock before the
 * caller's fresh `claude --resume` runs, else the collision recurs.
 *
 * Rejects, after every kill and the death polls have run, when any teardown
 * failed (a process table or census that could not be read) or a pid is still
 * alive when the SIGKILL grace elapses (#2252; `isAlive` counts a pid we may not
 * signal, and a dead process not yet waited for, as alive), so a caller never
 * reports a reap that did not happen.
 *
 * Seams (`isAlive`, `kill`, `wait`) keep it unit-testable without real signals.
 */
export async function reapShellpers(
  pids: number[],
  opts?: {
    isAlive?: (pid: number) => boolean;
    kill?: (pid: number, signal: NodeJS.Signals) => void | Promise<void>;
    /** Windows: each pid's census creation time, so teardown refuses a reused pid. */
    startTimes?: Map<number, number>;
    /** Windows: each pid's session Job Object, terminated with it (Spec 1658 Phase 3b). */
    jobNames?: Map<number, string>;
    wait?: (ms: number) => Promise<void>;
    graceMs?: number;
    killGraceMs?: number;
    pollMs?: number;
  },
): Promise<void> {
  if (pids.length === 0) return;
  const isAlive = opts?.isAlive ?? pidAlive;
  const startTimes = opts?.startTimes;
  const jobNames = opts?.jobNames;
  const kill = opts?.kill ?? ((pid: number, signal: NodeJS.Signals) => killProcessGroup(pid, signal, startTimes?.get(pid), jobNames?.get(pid)));
  const wait = opts?.wait ?? sleep;
  const graceMs = opts?.graceMs ?? 3000;
  const killGraceMs = opts?.killGraceMs ?? 2000;
  const pollMs = opts?.pollMs ?? 100;

  const pollUntilDead = async (deadlineMs: number): Promise<void> => {
    let waited = 0;
    while (waited < deadlineMs && pids.some((pid) => isAlive(pid))) {
      await wait(pollMs);
      waited += pollMs;
    }
  };

  // Every kill runs and the poll still happens when a teardown fails; the
  // failures are reported once the reap is over.
  const failures: string[] = [];
  const killAll = (targets: number[], signal: NodeJS.Signals) => Promise.all(targets.map(async (pid) => {
    try {
      await kill(pid, signal);
    } catch (err) {
      failures.push(`pid ${pid}: ${(err as Error).message}`);
    }
  }));

  await killAll(pids, 'SIGTERM');
  await pollUntilDead(graceMs);

  const survivors = pids.filter((pid) => isAlive(pid));
  if (survivors.length > 0) {
    await killAll(survivors, 'SIGKILL');
    // Confirm SIGKILL actually took effect before returning: the caller resumes
    // `claude --resume <id>` next, and a holder still in the kernel's exit path
    // has not yet released the session lock — returning early would re-open the
    // very collision race this reap exists to close (codex review, Issue #1224).
    await pollUntilDead(killGraceMs);
    // #2252: one still alive after that is not reaped, and the caller must not take it as reaped:
    // an architect would resume beside it, a Machine Manager start would make a second one.
    for (const pid of survivors) {
      if (isAlive(pid)) failures.push(`pid ${pid}: still running after SIGKILL`);
    }
  }

  if (failures.length > 0) {
    throw new Error(`shellper teardown incomplete: ${failures.join('; ')}`);
  }
}

export type ArchitectLogger = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;

/**
 * Reconcile a stored architect session id against the live process table before
 * launch, resolving whether the caller may resume it.
 *
 * - A FOREIGN holder → `{ foreignHolder: true }`: the caller must mint fresh
 *   (the session is genuinely in use by something we must not touch).
 * - Only OUR OWN superseded shellper(s) hold it → reap them and return
 *   `{ foreignHolder: false }`: the session is now free, resume it (mint-or-
 *   RECLAIM, preserving the conversation instead of abandoning it).
 * - No holder → `{ foreignHolder: false }`: resume as usual.
 */
export async function reconcileArchitectSessionHolder(opts: {
  sessionId: string;
  identity: SessionHolderIdentity;
  selfPid?: number;
  log?: ArchitectLogger;
  list?: () => ProcessEntry[] | Promise<ProcessEntry[]>;
  reap?: (pids: number[]) => Promise<void>;
}): Promise<{ foreignHolder: boolean; reclaimedPids: number[] }> {
  // Snapshot first (asynchronously: on Windows it is a PowerShell census), then
  // classify. A failed snapshot classifies as "no holder", as before.
  const list = opts.list ?? listProcessEntries;
  let snapshot: ProcessEntry[] | null = null;
  try {
    snapshot = await list();
  } catch (err) {
    if (isWindows()) {
      opts.log?.('WARN', `${describeIdentity(opts.identity)} session-holder check skipped: ${(err as Error).message}`);
    }
  }
  const { reclaimable, foreign } = classifyArchitectSessionHolder({
    sessionId: opts.sessionId,
    identity: opts.identity,
    selfPid: opts.selfPid,
    list: () => {
      if (snapshot === null) throw new Error('process snapshot unavailable');
      return snapshot;
    },
  });

  const shortId = opts.sessionId.slice(0, 8);
  if (foreign) {
    opts.log?.(
      'WARN',
      `${describeIdentity(opts.identity)} session ${shortId}… is held by a foreign process; minting a fresh session (holder left untouched) in ${identityDirectory(opts.identity)}`,
    );
    return { foreignHolder: true, reclaimedPids: [] };
  }

  if (reclaimable.length === 0) {
    return { foreignHolder: false, reclaimedPids: [] };
  }

  opts.log?.(
    'WARN',
    `${describeIdentity(opts.identity)} session ${shortId}… is held by our own superseded shellper(s) [${reclaimable.join(', ')}]; reaping to reclaim the conversation in ${identityDirectory(opts.identity)}`,
  );
  const { startTimes, jobNames } = shellperTeardownIdentities(snapshot ?? [], reclaimable);
  const reap = opts.reap ?? ((pids: number[]) => reapShellpers(pids, { startTimes, jobNames }));
  try {
    await reap(reclaimable);
  } catch (err) {
    // The holder may still be alive: resuming would collide, so mint fresh.
    opts.log?.(
      'WARN',
      `${describeIdentity(opts.identity)} session ${shortId}… could not be reclaimed (${(err as Error).message}); minting a fresh session in ${identityDirectory(opts.identity)}`,
    );
    return { foreignHolder: true, reclaimedPids: [] };
  }
  return { foreignHolder: false, reclaimedPids: reclaimable };
}
