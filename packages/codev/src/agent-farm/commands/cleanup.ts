/**
 * `afx cleanup` (Spec 1448): remove a finished builder's worktree and local branch, for every
 * protocol, only when the four-part rule holds (`lib/cleanup-verdict.ts`): the PR is merged,
 * nothing in the worktree would be lost, nothing uses it, and no hold is set. Otherwise it keeps
 * them, changes nothing, and names every reason.
 *
 * Evaluation is read-only. Action runs only after it passes, in this order, each step checked
 * before the next:
 *
 *   1. settle the kept folder (the verdict refuses one this worktree did not write);
 *   2. stop the builder's own session: its terminal and the shellpers the verdict named, then
 *      wait for them to exit;
 *   3. re-check the hold, the branch tip, the processes, and the uncommitted and keep-list files;
 *   4. copy the keep-list files and spawn's own files out, checksum-verified, with a record;
 *   5. delete spawn's files (a link is unlinked, never followed);
 *   6. remove the worktree without `--force` (POSIX), or link-safely and prune (Windows);
 *   7. delete the local branch, only while it is still at the judged tip;
 *   8. verify the worktree and branch are gone;
 *   9. leave the remote branch alone, always;
 *  10. remove the registry row and the rest, and only then print the success line.
 *
 * A worktree already gone resumes: its local branch is judged and deleted, then the row.
 * `--keep-worktree` deregisters without evaluating anything. A builder with no worktree (`shell`)
 * has its terminal stopped and its row removed.
 *
 * Exit codes follow `codev check`: 0 done; 1 kept by the rule; 2 the command failed. A failure
 * after action began prints what remains and keeps the row, so a re-run reaches the builder.
 */

import { existsSync, readdirSync } from 'node:fs';
import { lstat, rm, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import type { Builder, Config } from '../types.js';
import { getConfig } from '../utils/config.js';
import { logger } from '../utils/logger.js';
import { removeBuilder } from '../state.js';
import { TowerClient } from '../lib/tower-client.js';
import { getGlobalDb } from '../db/index.js';
import { deleteFileTabsByPathPrefix } from '../utils/file-tabs.js';
import { dismissHeldForAgent } from '../db/mailbox.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';
import { taskBuilderId } from '../utils/agent-names.js';
import { isWindows } from '../../lib/platform.js';
import { killSessionTree, waitForTreeExit, TreeTableUnreadableError, type KillSessionTreeOptions, type TreeSnapshot } from '../../lib/process-tree.js';
import { processes, type StartTimeLookup } from '../../lib/platform/processes.js';
import { commandText } from '../lib/worktree-users.js';
import { removeWorktreeDirectory } from '../lib/worktree-links.js';
import { WindowsJobHelper, sessionJobName } from '../../lib/platform/windows/job-objects.js';
import { listProcessCensus, type ProcessCensusEntry } from '../servers/process-census.js';
import { shellperConfigArgument, shellperConfigOf } from '../../terminal/shellper-cmdline.js';
import { readJsonStringField } from '../../terminal/shellper-config-field.js';
import { sameWindowsPath } from '../../lib/platform/windows/host-paths.js';
import { CheckCommandError, type CommandOptions } from '../../commands/check/report.js';
import { NoOriginError } from '../../commands/check/roots.js';
import { assessBranch, assessWorktreeLocal, type LocalAssessment } from '../../commands/check/worktree.js';
import { comparablePath } from '../lib/builder-scaffold.js';
import { describeTarget, resolveCleanupTarget, TargetError, targetLabel, type TargetSelector, type WorktreeTarget } from '../lib/cleanup-target.js';
import {
  blockerReason,
  checkErrorText,
  CleanupFailure,
  commitsReasons,
  evaluateCleanup,
  ignoredReasons,
  NO_ORIGIN_REASON,
  prReason,
  readCensus,
  readWorktreeUsers,
  uncommittedReasons,
  type CleanupFacts,
  type VerdictDeps,
} from '../lib/cleanup-verdict.js';
import { cleanupKeepList, keepFiles, writeKeptRecord, type CleanupKeepList } from '../lib/keep-files.js';
import { describeHold, parseHold, readWorktreeList } from '../lib/worktree-hold.js';
import { gitArgv, gitComplaint } from '../lib/git-argv.js';

/**
 * Clean porch review artifacts for a project from codev/projects/,
 * preserving status.yaml for analytics and historical tracking.
 */
async function cleanupPorchState(projectId: string, config: Config): Promise<void> {
  const projectsDir = join(config.codevDir, 'projects');

  if (!existsSync(projectsDir)) {
    return;
  }

  try {
    const entries = readdirSync(projectsDir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(`${projectId}-`)) {
        const projectDir = join(projectsDir, entry.name);
        const children = readdirSync(projectDir);

        // Delete review artifacts but preserve status.yaml
        for (const child of children) {
          if (child === 'status.yaml') continue;
          await rm(join(projectDir, child), { recursive: true, force: true });
        }

        // Log what we did
        const hasStatus = children.includes('status.yaml');
        if (hasStatus) {
          logger.info(`Cleaned porch artifacts: ${entry.name} (preserved status.yaml)`);
        } else {
          // No status.yaml — remove the empty directory
          await rm(projectDir, { recursive: true, force: true });
          logger.info(`Removed porch state: ${entry.name}`);
        }
      }
    }
  } catch (error) {
    logger.warn(`Warning: Failed to cleanup porch state: ${error}`);
  }
}

// =============================================================================
// Stopping shellpers
// =============================================================================

/** A session tree that was signalled, for waiting on its exit. */
export interface StoppedTree {
  pid: number;
  snapshot: TreeSnapshot;
}

export interface KillShellperOptions {
  /**
   * Spec 1448: kill only these census entries (the shellpers the cleanup verdict named), each
   * only while it is still a shellper in this worktree, and on Windows still the same process
   * (its creation time). Without it, every shellper whose config `cwd` is the worktree (#389).
   */
  only?: readonly ProcessCensusEntry[];
}

/**
 * Find and kill shellper processes associated with a worktree path (Bugfix #389).
 *
 * When Tower is not running (or the terminal was already removed from Tower's
 * registry), the Tower API kill path silently fails, leaving shellper processes
 * orphaned. This function searches `ps` output for shellper-main.js processes
 * whose JSON config contains the worktree path as `cwd`, and kills them directly.
 *
 * Kills each shellper's session tree (`killSessionTree`): on POSIX its process group and every
 * descendant outside it, the PTY child included (#1813); on Windows, a snapshot-backed tree kill
 * found through the census (Spec 1658).
 */
export async function killShellperProcesses(worktreePath: string, options: KillShellperOptions = {}): Promise<number> {
  return (await stopShellperTrees(worktreePath, options)).length;
}

/** `killShellperProcesses`, resolving each tree it signalled. */
export async function stopShellperTrees(worktreePath: string, options: KillShellperOptions = {}): Promise<StoppedTree[]> {
  if (isWindows()) return killWindowsShellperProcesses(worktreePath, options.only);
  const wanted = options.only ? new Set(options.only.map((e) => e.pid)) : null;
  const stopped: StoppedTree[] = [];
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      // -ww prevents arg truncation on macOS/Linux. Every process's whole argv passes a megabyte
      // on a busy machine, execFile's default limit, which failed the read (#1813): the census's limit.
      // windows-console: posix-only (Windows returned above via killWindowsShellperProcesses)
      execFile('ps', ['-ww', '-eo', 'pid,args'], { maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
        if (err) { reject(err); return; }
        resolve(out);
      });
    });

    // Match shellpers whose JSON config's cwd is this worktree, read from the config argument
    // alone: a process whose command line only mentions the script, or the path, is not one (#2201).
    for (const line of stdout.split('\n')) {
      const row = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!row) continue;
      const config = shellperConfigArgument(row[2]);
      if (config === null || readJsonStringField(config, 'cwd') !== worktreePath) continue;

      const pid = parseInt(row[1], 10);
      if (pid <= 0 || pid === process.pid) continue;
      if (wanted && !wanted.has(pid)) continue;

      // Kill the shellper's tree: its process group (it was spawned detached), its PTY child,
      // which runs in a session of its own, and every other descendant (#1813). If the group
      // signal fails, the individual PID is tried.
      try {
        const { signaled, snapshot } = await killSessionTree(pid, { fallbackToPid: true });
        if (signaled) stopped.push({ pid, snapshot });
      } catch (err) {
        // The process table could not be read; the message says what was signalled. The other
        // shellpers are still stopped, and a group that was signalled is still waited on.
        logger.warn(`Shellper pid ${pid}: ${(err as Error).message}`);
        if (err instanceof TreeTableUnreadableError && err.signaled) stopped.push({ pid, snapshot: err.snapshot });
      }
    }
  } catch (err) {
    // Non-fatal: cleanup's re-check reads the processes strictly. Said, not read as "no shellpers".
    logger.warn(`Could not check for running shellpers in ${worktreePath}: ${(err as Error).message}`);
  }
  return stopped;
}

/**
 * Windows variant of `killShellperProcesses`: the census, matching the decoded
 * `cwd` of each shellper's JSON config. A census failure is reported, not read
 * as "no shellpers" (Spec 1658), and cleanup carries on.
 */
async function killWindowsShellperProcesses(worktreePath: string, only?: readonly ProcessCensusEntry[]): Promise<StoppedTree[]> {
  let census: ProcessCensusEntry[];
  try {
    census = await listProcessCensus();
  } catch (err) {
    logger.warn(`Could not check for running shellpers in ${worktreePath}: ${(err as Error).message}`);
    return [];
  }
  // One helper for the whole pass, started on the first job: its cold start is paid once.
  const jobs: { helper: WindowsJobHelper | null } = { helper: null };
  const terminateJob = (name: string, rootPid: number) => {
    if (!jobs.helper) jobs.helper = new WindowsJobHelper({ log: (message) => logger.warn(message) });
    return jobs.helper.terminate(name, rootPid);
  };
  try {
    return await killMatchingShellpers(census, worktreePath, terminateJob, only);
  } finally {
    jobs.helper?.stop();
  }
}

async function killMatchingShellpers(
  census: ProcessCensusEntry[],
  worktreePath: string,
  terminateJob: KillSessionTreeOptions['terminateJob'],
  only?: readonly ProcessCensusEntry[],
): Promise<StoppedTree[]> {
  const stopped: StoppedTree[] = [];
  for (const entry of census) {
    if (entry.pid === process.pid) continue;
    const config = shellperConfigOf(entry.cmdline, true);
    if (config === null) continue;
    if (only) {
      // The same process the verdict named: its pid, and its creation time when both have one.
      const named = only.find((o) => o.pid === entry.pid);
      if (!named) continue;
      if (named.creationTime !== undefined && entry.creationTime !== undefined && named.creationTime !== entry.creationTime) continue;
    }
    const cwd = readJsonStringField(config, 'cwd');
    if (cwd === null || !sameWindowsPath(cwd, worktreePath)) continue;
    // The session job (Spec 1658 Phase 3b) also ends descendants with no live
    // parent; this pass has its own helper, since cleanup runs outside Tower.
    const opts: KillSessionTreeOptions = { rootStartTime: entry.creationTime, terminateJob };
    const shellperSessionId = readJsonStringField(config, 'sessionId');
    if (shellperSessionId) opts.jobName = sessionJobName(shellperSessionId);
    try {
      const { signaled, snapshot, jobError } = await killSessionTree(entry.pid, opts);
      if (jobError !== undefined) logger.warn(`Shellper pid ${entry.pid}: ${jobError}`);
      if (signaled) stopped.push({ pid: entry.pid, snapshot });
    } catch (err) {
      logger.warn(`Shellper pid ${entry.pid}: ${(err as Error).message}`);
    }
  }
  return stopped;
}

// =============================================================================
// Options, seams, and the selectors kept for their tests
// =============================================================================

export type CleanupExitCode = 0 | 1 | 2;

export interface CleanupOptions {
  project?: string;
  issue?: number | string;
  task?: string;
  /** Waive part 1 (the merged PR) only, and skip the PR lookup. */
  force?: boolean;
  /** Accepted for old scripts: the keep list is always copied now, so it only prints a note. */
  keepIgnored?: boolean;
  /** Stop the session and remove the row, leaving the worktree and branches as they are. */
  keepWorktree?: boolean;
}

/** What cleanup reads and stops outside git, injectable for tests. */
export interface CleanupDeps {
  /** The verdict's reads: the process table, working directories, Tower's terminals, cwd, home, the agent-farm directory. */
  verdict: Partial<VerdictDeps>;
  /** The git and forge reads' environment and time limit. */
  check: Pick<CommandOptions, 'env' | 'spawn' | 'timeoutMs'>;
  /** Stop the shellpers the verdict named, resolving the trees signalled. */
  stopShellpers(worktree: string, only: readonly ProcessCensusEntry[]): Promise<StoppedTree[]>;
  waitForTreeExit(rootPid: number, snapshot: TreeSnapshot, timeoutMs: number): Promise<boolean>;
  /** A process's start time, recorded before the stop so the wait can tell it from a reused pid. */
  startTime: StartTimeLookup;
  /** Runs after the session is stopped, before the re-check (tests change the worktree here). */
  afterStop(): Promise<void>;
  /** Runs after the re-check, the copy and the scaffold deletion, just before removal. */
  beforeRemove(): Promise<void>;
  /** How often a removal still running says so (REMOVAL_PROGRESS_MS). */
  removalProgressMs: number;
}

function defaultDeps(): CleanupDeps {
  return {
    verdict: {},
    check: {},
    stopShellpers: (worktree, only) => stopShellperTrees(worktree, { only }),
    waitForTreeExit: (pid, snapshot, ms) => waitForTreeExit(pid, snapshot, ms),
    startTime: (pid) => processes().startTime(pid),
    afterStop: async () => {},
    beforeRemove: async () => {},
    removalProgressMs: REMOVAL_PROGRESS_MS,
  };
}

/** The longest cleanup waits for the stopped session to exit; a survivor then fails the re-check. */
export const SESSION_EXIT_LIMIT_MS = 10_000;

/** How often a removal still running says so. */
export const REMOVAL_PROGRESS_MS = 15_000;

/**
 * The builder `afx cleanup --task <name>` names (`task-bEPd` or `bEPd`): by its
 * builder id, else by its worktree directory.
 */
export function findTaskBuilder(builders: Builder[], taskName: string): Builder | undefined {
  const id = taskBuilderId(taskName);
  return builders.find((b) => b.id === id)
    ?? builders.find((b) => b.worktree.endsWith(`/${taskName}`) || b.worktree.endsWith(`/${taskName}/`));
}

/**
 * The builder `afx cleanup --project <id>` names: by builder id, then (for a
 * `task-…` name) by the task builder id, then by a builder name containing it.
 */
export function findProjectBuilder(builders: Builder[], projectId: string): Builder | undefined {
  return builders.find((b) => b.id === projectId)
    ?? (projectId.startsWith('task-') ? builders.find((b) => b.id === taskBuilderId(projectId)) : undefined)
    ?? builders.find((b) => b.name.includes(projectId));
}

// =============================================================================
// Small reads and writes
// =============================================================================

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function short(sha: string): string {
  return sha.slice(0, 7);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Print why a worktree is kept: one line naming it, then each reason. */
function printKept(target: WorktreeTarget, note: string, reasons: readonly string[]): void {
  logger.warn([`Kept ${describeTarget(target)}. ${note}`, ...reasons.map((r) => `  - ${r}`)].join('\n'));
}

type BranchTip = { ok: true; tip: string | null } | { ok: false; reason: string };

/** The local branch's tip; null when there is no such local branch. */
async function localBranchTip(mainRoot: string, branch: string): Promise<BranchTip> {
  const result = await gitArgv(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], mainRoot);
  if (result.exitCode === 0) return { ok: true, tip: result.stdout.trim() };
  if (result.exitCode === 1) return { ok: true, tip: null };
  return { ok: false, reason: `could not read local branch ${branch}: ${gitComplaint(result)}` };
}

type BranchDeletion = { ok: true; deleted: boolean } | { ok: false; reason: string };

/** Delete the local branch, only while it is still at `tip` (the commit the rule judged). */
async function deleteBranchAt(mainRoot: string, branch: string, tip: string): Promise<BranchDeletion> {
  const now = await localBranchTip(mainRoot, branch);
  if (!now.ok) return now;
  if (now.tip === null) return { ok: true, deleted: false };
  if (now.tip !== tip) return { ok: false, reason: `local branch ${branch} moved to ${short(now.tip)} after it was judged at ${short(tip)}, so it is kept` };
  const result = await gitArgv(['branch', '-D', '--', branch], mainRoot, { timeoutMs: null });
  if (result.exitCode !== 0) return { ok: false, reason: `could not delete local branch ${branch}: ${gitComplaint(result)}` };
  return { ok: true, deleted: true };
}

/** `git worktree prune`; its failure is reported by the verification that follows. */
async function prune(mainRoot: string): Promise<string | null> {
  const result = await gitArgv(['worktree', 'prune'], mainRoot, { timeoutMs: null });
  return result.exitCode === 0 ? null : gitComplaint(result);
}

/**
 * What is left of the worktree and its local branch, one line each; empty when both are gone.
 * A read that fails is a line too: it never reads as "gone".
 */
async function leftOver(target: WorktreeTarget, branch: string | null): Promise<string[]> {
  const label = targetLabel(target);
  const lines: string[] = [];
  const onDisk = existsSync(target.worktree);
  const list = await readWorktreeList(target.mainRoot);
  let listed = false;
  if (!list.ok) lines.push(`git's worktree list could not be read: ${list.reason}`);
  else {
    const wanted = comparablePath(target.worktree);
    listed = list.entries.slice(1).some((e) => comparablePath(e.path) === wanted);
  }
  if (listed) lines.push(`git still lists the worktree ${label}${onDisk ? '' : ' (its directory is gone: git worktree prune drops it)'}`);
  if (onDisk) {
    lines.push(
      listed || !list.ok
        ? `the worktree directory ${label} is still on disk`
        : `the directory ${label} is still on disk, but git no longer lists it as a worktree: what is left was checked before removal; delete it by hand, then re-run afx cleanup`,
    );
  }
  if (branch) {
    const tip = await localBranchTip(target.mainRoot, branch);
    if (!tip.ok) lines.push(tip.reason);
    else if (tip.tip !== null) lines.push(`local branch ${branch} at ${short(tip.tip)}`);
  }
  return lines;
}

/** A failure after action began: name it and what remains, keep the row (exit 2). */
async function failAfterAction(target: WorktreeTarget, branch: string | null, what: string, spawnFilesIn: string | null = null): Promise<2> {
  const lines = await leftOver(target, branch);
  // A worktree still on disk after step 5 has lost spawn's files, its write guard among them.
  if (spawnFilesIn !== null && existsSync(target.worktree)) {
    lines.push(`spawn's files, its write guard among them, were deleted from the worktree; copies are in ${spawnFilesIn}`);
  }
  if (target.row) lines.push(`registry row ${target.row.id} (kept, so afx cleanup reaches it again)`);
  logger.error([`Could not finish cleaning up ${describeTarget(target)}: ${what}`, 'What remains:', ...lines.map((l) => `  - ${l}`)].join('\n'));
  return 2;
}

/**
 * Stop the builder's recorded terminal through Tower. Tower down is not an error: the shellper
 * kill covers it. Issue #2176: a session process Tower did not see end is named here, before
 * the re-check meets it.
 */
async function stopRecordedTerminal(row: Builder | null): Promise<void> {
  if (!row?.terminalId) return;
  try {
    const result = await new TowerClient().stopTerminal(row.terminalId);
    if (!result.stopped) return;
    logger.info(`Stopped terminal ${row.terminalId}`);
    const notEnded = result.sessionProcessNotEnded;
    if (notEnded) {
      logger.warn(`Tower stopped terminal ${row.terminalId}, but did not see its session process (pid ${notEnded.pid}) end`);
    }
  } catch {
    // Tower is not running: the session's shellper is stopped directly.
  }
}

/** A process of a session cleanup stops, recorded before the stop (#2100). */
interface SessionProcess {
  pid: number;
  creationTime: number | null;
  command: string;
}

/**
 * Every descendant of each shellper about to be stopped, with its start time, by shellper pid.
 * The PTY child (the agent) runs in a session of its own, outside the shellper's process group:
 * waiting on the group alone ended with the shellper, before the agent had exited on the hangup,
 * and the re-check then kept a finished builder for its own agent (#2100). A table that cannot be
 * read records nothing; the re-check reads it strictly anyway.
 */
async function recordSessions(stop: readonly ProcessCensusEntry[], deps: CleanupDeps): Promise<Map<number, SessionProcess[]>> {
  const sessions = new Map<number, SessionProcess[]>();
  let census: ProcessCensusEntry[];
  try {
    census = await readCensus(deps.verdict);
  } catch {
    return sessions;
  }
  const children = new Map<number, ProcessCensusEntry[]>();
  for (const e of census) if (e.ppid !== e.pid) children.set(e.ppid, [...(children.get(e.ppid) ?? []), e]);
  for (const root of stop) {
    const found: ProcessCensusEntry[] = [];
    const seen = new Set([root.pid]);
    const queue = [...(children.get(root.pid) ?? [])];
    for (let e = queue.shift(); e; e = queue.shift()) {
      if (seen.has(e.pid)) continue;
      seen.add(e.pid);
      found.push(e);
      queue.push(...(children.get(e.pid) ?? []));
    }
    sessions.set(root.pid, await Promise.all(found.map(async (e) => ({ pid: e.pid, creationTime: e.creationTime ?? (await deps.startTime(e.pid)), command: e.cmdline }))));
  }
  return sessions;
}

/**
 * Stop the shellpers named, then wait (up to the limit) for every one of them, and every process
 * recorded in their sessions, to exit. Returns the recorded processes of a session that was still
 * running at the limit, by pid, so the re-check can name them as the stopped session's.
 */
async function stopShellpers(worktree: string, stop: readonly ProcessCensusEntry[], deps: CleanupDeps): Promise<Map<number, SessionProcess>> {
  const survivors = new Map<number, SessionProcess>();
  if (stop.length === 0) return survivors;
  const sessions = await recordSessions(stop, deps);
  const trees = await deps.stopShellpers(worktree, stop);
  if (trees.length > 0) logger.info(`Stopped ${plural(trees.length, 'shellper')} in the worktree`);
  const deadline = Date.now() + SESSION_EXIT_LIMIT_MS;
  for (const entry of stop) {
    // A shellper Tower already ended has no snapshot here; its process group is still waited on.
    const tree = trees.find((t) => t.pid === entry.pid) ?? { pid: entry.pid, snapshot: { rootPid: entry.pid, members: [] } };
    const recorded = sessions.get(entry.pid) ?? [];
    const known = new Set(tree.snapshot.members.map((m) => m.pid));
    const members = [...tree.snapshot.members, ...recorded.filter((p) => !known.has(p.pid)).map(({ pid, creationTime }) => ({ pid, creationTime }))];
    if (!(await deps.waitForTreeExit(tree.pid, { ...tree.snapshot, members }, Math.max(0, deadline - Date.now())))) {
      for (const p of recorded) survivors.set(p.pid, p);
    }
  }
  return survivors;
}

/**
 * The registry side of cleanup: stale file tabs, held mail, the row, porch artifacts, Tower's
 * overview. Only the row's removal is checked: the rest is best-effort, as it always was.
 * Returns why the row could not be removed, or null.
 */
async function deregister(target: WorktreeTarget | null, row: Builder | null, config: Config): Promise<string | null> {
  if (target) {
    // Bugfix #474: delete file tabs whose file_path points into this worktree.
    try {
      const deleted = deleteFileTabsByPathPrefix(getGlobalDb(), target.worktree);
      if (deleted > 0) logger.info(`Removed ${plural(deleted, 'stale file tab')}`);
    } catch {
      // Non-fatal — Tower may handle cleanup on its own
    }
  }
  if (row) {
    // Spec 1313 round 3 (take-now B): dismiss this agent's still-HELD mailbox rows. The
    // terminal-row prune only removes delivered/superseded/dismissed rows, never held ones, so a
    // removed agent's orphaned held mail would otherwise pin `heldCount`/escalated (and the
    // starvation alarm) forever. Soft transition (audit-preserving); keyed by the same normalized
    // workspace path the mailbox stores under, and by the canonical agent id (`row.id`).
    try {
      const dismissed = dismissHeldForAgent(getGlobalDb(), normalizeWorkspacePath(config.workspaceRoot), row.id);
      if (dismissed > 0) logger.info(`Dismissed ${dismissed} held message(s) for ${row.id}`);
    } catch {
      // Non-fatal — the prune/backstop will not resurrect a removed agent's rows regardless.
    }
    // Issue #1118: scoped by workspace (the row was resolved in this workspace).
    try {
      removeBuilder(row.id, config.workspaceRoot);
    } catch (err) {
      return `the registry row ${row.id} could not be removed: ${messageOf(err)}`;
    }
    if (target) await cleanupPorchState(row.id, config);
  }
  // Invalidate Tower's overview cache and broadcast `overview-changed`, so the VS Code sidebar
  // and the dashboard drop the builder now. Best-effort: a no-op when Tower is not running.
  try {
    await new TowerClient().refreshOverview();
  } catch {
    // Tower not running or unreachable — non-fatal.
  }
  return null;
}

// =============================================================================
// The kept folder, spawn's files, and removal
// =============================================================================

interface KeptCopy {
  dir: string;
  keep: number;
  spawn: number;
}

/**
 * Step 4: copy the keep-list files and spawn's own files into the kept folder, then write its
 * record. Into this worktree's own earlier copy when the verdict found one; otherwise a new
 * folder, removed again if the record cannot be written. Null when there is nothing to keep.
 */
async function copyOut(target: WorktreeTarget, facts: CleanupFacts, list: CleanupKeepList): Promise<KeptCopy | null> {
  const files = [...list.keep, ...list.scaffold];
  if (files.length === 0 && facts.kept.kind === 'none') return null;
  const into = facts.kept.kind === 'own' ? 'existing' : 'new';
  const result = await keepFiles(target.worktree, facts.keptDir, files, { into });
  if (result.skippedSymlinks.length > 0) {
    throw new Error(`${result.skippedSymlinks.join(', ')} became a symbolic link after it was read, so it was not copied`);
  }
  try {
    writeKeptRecord(facts.keptDir, { worktree: target.worktree, branch: facts.branch, tip: facts.tip, at: new Date().toISOString() });
  } catch (err) {
    if (into === 'new') await rm(facts.keptDir, { recursive: true, force: true });
    throw new Error(`could not write the kept folder's record: ${messageOf(err)}`);
  }
  return { dir: facts.keptDir, keep: list.keep.length, spawn: list.scaffold.length };
}

/** Unlink a link, never its target; a directory link Windows refuses to unlink is removed with rmdir. */
async function unlinkLink(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EISDIR') throw err;
    await rmdir(path);
  }
}

/** Step 5: delete the paths the shared classifier calls scaffold. Each is a file or a link; anything else stops cleanup. */
async function deleteScaffold(worktree: string, paths: readonly string[]): Promise<number> {
  let deleted = 0;
  for (const rel of paths) {
    const abs = join(worktree, ...rel.split('/'));
    let stats;
    try {
      stats = await lstat(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    if (stats.isSymbolicLink()) await unlinkLink(abs);
    else if (stats.isFile()) await unlink(abs);
    else throw new Error(`${rel} is not a file or a link; cleanup deletes only spawn's files and links`);
    deleted++;
  }
  return deleted;
}

/** The scaffold the re-check found: spawn's files and links, ignored or not. */
function scaffoldPaths(local: LocalAssessment): string[] {
  const of = (detail: unknown): string[] => (Array.isArray(detail) ? detail.filter((p): p is string => typeof p === 'string') : []);
  return [...new Set([...of(local.uncommitted.details.scaffold), ...of(local.ignored.details.scaffold)])].sort();
}

/**
 * Step 6. POSIX: `git worktree remove` without `--force`, so git itself refuses an untracked or
 * modified file, or a lock, that appeared after the re-check. It runs with no time limit: a large
 * worktree takes minutes, and a removal killed part-way leaves the folder half deleted (#2137);
 * a line every `progressMs` says it is still running. Windows (Spec 1658): the directory is
 * removed without following its links, then the entry is pruned.
 */
async function removeWorktree(target: WorktreeTarget, progressMs: number): Promise<string | null> {
  if (!isWindows()) {
    const started = Date.now();
    logger.info(`Removing ${targetLabel(target)}…`);
    const progress = setInterval(() => {
      logger.info(`Still removing ${targetLabel(target)} (${Math.round((Date.now() - started) / 1000)} s so far)…`);
    }, progressMs);
    let result: Awaited<ReturnType<typeof gitArgv>>;
    try {
      result = await gitArgv(['worktree', 'remove', '--', target.worktree], target.mainRoot, { timeoutMs: null });
    } finally {
      clearInterval(progress);
    }
    if (result.exitCode === 0) return null;
    return result.exitCode === null ? `git worktree remove did not finish: ${gitComplaint(result)}` : `git worktree remove refused: ${gitComplaint(result)}`;
  }
  try {
    await removeWorktreeDirectory(target.worktree);
  } catch (err) {
    return `${messageOf(err)}. Close what holds it and re-run afx cleanup`;
  }
  const pruned = await prune(target.mainRoot);
  return pruned === null ? null : `git worktree prune failed: ${pruned}`;
}

// =============================================================================
// The re-check (step 3)
// =============================================================================

interface Recheck {
  /** What changed since evaluation, or could not be read again: each keeps the worktree. */
  changes: string[];
  /** The worktree's own data, read again; null when it could not be. */
  local: LocalAssessment | null;
}

async function recheck(target: WorktreeTarget, facts: CleanupFacts, deps: CleanupDeps, survivors: ReadonlyMap<number, SessionProcess>): Promise<Recheck> {
  const changes: string[] = [];

  const list = await readWorktreeList(target.mainRoot);
  if (!list.ok) changes.push(`the worktree list could not be read again: ${list.reason}`);
  else {
    const wanted = comparablePath(target.worktree);
    const entry = list.entries.slice(1).find((e) => comparablePath(e.path) === wanted);
    if (!entry) changes.push('git no longer lists the worktree');
    else {
      if (entry.locked !== undefined) changes.push(describeHold(parseHold(entry.locked)));
      if (entry.branch !== facts.branch) changes.push(`its checkout changed to ${entry.branch ?? 'a detached HEAD'} (judged on ${facts.branch})`);
      else if (entry.head !== facts.tip) changes.push(`new commit on ${facts.branch}: ${entry.head === null ? 'unknown' : short(entry.head)} (judged at ${short(facts.tip)})`);
    }
  }

  const users = await readWorktreeUsers(target, deps.verdict);
  if (!users.part.ok) changes.push(`process check could not run: ${users.part.reason}`);
  else {
    const limit = `${SESSION_EXIT_LIMIT_MS / 1000} s`;
    changes.push(
      ...users.part.blockers.map((b) =>
        b.kind === 'process' && survivors.has(b.pid)
          ? `process ${b.pid} of the stopped session still running from it ${limit} after the stop: ${commandText(b.command)}`
          : blockerReason(b),
      ),
    );
    changes.push(...users.stop.map((e) => `shellper ${e.pid} still running from it after its session was stopped`));
  }

  let local: LocalAssessment | null = null;
  try {
    local = await assessWorktreeLocal(target.worktree, { cwd: target.mainRoot, ...deps.check, keepIgnored: facts.keepIgnored });
    changes.push(...uncommittedReasons(local.uncommitted), ...ignoredReasons(local.ignored));
  } catch (err) {
    changes.push(`uncommitted and keep-list files could not be read again: ${err instanceof CheckCommandError ? checkErrorText(err) : messageOf(err)}`);
  }
  return { changes, local };
}

// =============================================================================
// The paths
// =============================================================================

/** A builder with no worktree (`shell`): stop its terminal and remove its row. */
async function cleanupNoWorktree(row: Builder, config: Config): Promise<CleanupExitCode> {
  logger.header(`Cleaning up ${row.type === 'shell' ? 'shell' : 'builder'} ${row.id}`);
  await stopRecordedTerminal(row);
  const failed = await deregister(null, row, config);
  if (failed !== null) {
    logger.error(`Could not finish cleaning up ${row.id}: ${failed}`);
    return 2;
  }
  logger.success(`Removed ${row.id}: terminal stopped, registry row removed`);
  return 0;
}

/** `--keep-worktree`: stop the session and deregister, without evaluating or touching the worktree or any branch. */
async function keepWorktree(target: WorktreeTarget, config: Config, deps: CleanupDeps): Promise<CleanupExitCode> {
  const label = targetLabel(target);
  const row = target.row;
  if (!row) {
    logger.info(`${label} has no registry row, so --keep-worktree has nothing to deregister; nothing was changed`);
    return 0;
  }
  await stopRecordedTerminal(row);
  if (target.present) {
    // The builder's own session and orphan shellpers, as removal would stop them; never another terminal's.
    const users = await readWorktreeUsers(target, deps.verdict);
    if (users.part.ok) {
      const trees = await deps.stopShellpers(target.worktree, users.stop);
      if (trees.length > 0) logger.info(`Stopped ${plural(trees.length, 'shellper')} in the worktree`);
    } else {
      logger.warn(`Could not check ${label} for shellpers left running: ${users.part.reason}`);
    }
  }
  const failed = await deregister(target, row, config);
  if (failed !== null) {
    logger.error(`Could not finish deregistering ${row.id}: ${failed}`);
    return 2;
  }
  logger.success(
    `Deregistered ${row.id}: session stopped, registry row removed; ${label} and its branches are kept (afx cleanup -p ${target.key} reaches it later)`,
  );
  return 0;
}

/** Judge a local branch whose worktree is gone: parts 1 and 2's commits condition, against its tip. */
async function judgeBranch(target: WorktreeTarget, branch: string, tip: string, force: boolean, deps: CleanupDeps): Promise<string[]> {
  let assessment;
  try {
    assessment = await assessBranch(branch, tip, { cwd: target.mainRoot, ...deps.check, lookupPr: !force });
  } catch (err) {
    if (err instanceof NoOriginError) return [NO_ORIGIN_REASON];
    if (err instanceof CheckCommandError) return [`data checks could not run: ${checkErrorText(err)}`];
    throw new CleanupFailure(`could not judge local branch ${branch}: ${messageOf(err)}`);
  }
  const reasons: string[] = [];
  const pr = force ? null : prReason(assessment.pr, branch);
  if (pr !== null) reasons.push(pr);
  if (!assessment.commitsSafe) reasons.push(...commitsReasons(assessment.commits, false, force));
  return reasons;
}

/**
 * Resume: the worktree's directory is gone. A lock git still lists is a hold. Otherwise the
 * local branch, if there is one, is judged and deleted, then the row is removed.
 */
async function resume(target: WorktreeTarget, force: boolean, config: Config, deps: CleanupDeps): Promise<CleanupExitCode> {
  const label = targetLabel(target);
  if (target.listed && target.locked !== null) {
    printKept(target, `Its directory is gone, but git still holds the worktree. Nothing was changed.`, [describeHold(parseHold(target.locked))]);
    return 1;
  }
  if (target.listed && !target.prunable) {
    throw new CleanupFailure(`git lists ${label} as a worktree, but its directory is missing and git does not report it prunable`);
  }

  // The branch comes from git while it still lists the worktree; otherwise the row's, only if that local branch exists.
  const branch = target.branch ?? (target.row?.branch || null);
  let tip: string | null = null;
  if (branch) {
    const read = await localBranchTip(target.mainRoot, branch);
    if (!read.ok) throw new CleanupFailure(read.reason);
    tip = read.tip;
  }
  if (branch && tip) {
    const reasons = await judgeBranch(target, branch, tip, force, deps);
    if (reasons.length > 0) {
      printKept(target, `Its worktree is already gone; its local branch ${branch} is kept. Nothing was changed.`, reasons);
      return 1;
    }
  }

  await stopRecordedTerminal(target.row);
  if (target.listed) {
    const pruned = await prune(target.mainRoot);
    if (pruned !== null) return failAfterAction(target, branch, `git worktree prune failed: ${pruned}`);
  }
  let branchDone = 'no local branch';
  if (branch && tip) {
    const deletion = await deleteBranchAt(target.mainRoot, branch, tip);
    if (!deletion.ok) return failAfterAction(target, branch, deletion.reason);
    branchDone = deletion.deleted ? 'local branch deleted' : 'local branch already gone';
  }
  const left = await leftOver(target, branch);
  if (left.length > 0) return failAfterAction(target, branch, 'the worktree or its local branch is still there after removal');

  const failed = await deregister(target, target.row, config);
  if (failed !== null) return failAfterAction(target, branch, failed);
  logger.success(`Removed ${label}: worktree already gone, ${branchDone}, remote branch kept`);
  return 0;
}

/** A worktree on disk: evaluate, then act in the spec's ten steps. */
async function removeFinished(target: WorktreeTarget, force: boolean, config: Config, deps: CleanupDeps): Promise<CleanupExitCode> {
  const label = targetLabel(target);
  const verdict = await evaluateCleanup(target, { force, check: deps.check, deps: deps.verdict });
  if (verdict.reasons.length > 0) {
    printKept(target, 'Nothing was changed.', verdict.reasons);
    return 1;
  }
  const { facts } = verdict;

  // 1. The kept folder is settled: the verdict refused one this worktree did not write.
  // 2. Stop the builder's own session.
  await stopRecordedTerminal(target.row);
  const survivors = await stopShellpers(target.worktree, facts.stop, deps);
  await deps.afterStop();

  // 3. Re-check, as close to removal as possible.
  const again = await recheck(target, facts, deps, survivors);
  if (again.changes.length > 0 || again.local === null) {
    printKept(target, 'The re-check before removal kept it: its session was stopped; nothing else was changed.', again.changes);
    return 1;
  }
  const local = again.local;

  // 4. Copy the keep-list files (as read just now, with the session stopped) and spawn's own files out.
  let kept: KeptCopy | null;
  try {
    kept = await copyOut(target, facts, cleanupKeepList(target.worktree, [local.ignored, local.uncommitted]));
  } catch (err) {
    return failAfterAction(target, facts.branch, `could not copy the keep-list files out: ${messageOf(err)}. Nothing was removed`);
  }

  // 5. Delete spawn's files, so git's non-force removal can succeed.
  const spawnFilesIn = kept !== null && kept.spawn > 0 ? kept.dir : null;
  try {
    await deleteScaffold(target.worktree, scaffoldPaths(local));
  } catch (err) {
    return failAfterAction(target, facts.branch, `could not delete spawn's files: ${messageOf(err)}`, spawnFilesIn);
  }
  await deps.beforeRemove();

  // 6. Remove the worktree.
  const removal = await removeWorktree(target, deps.removalProgressMs);
  if (removal !== null) return failAfterAction(target, facts.branch, removal, spawnFilesIn);

  // 7. Delete the local branch, only at the judged tip.
  const deletion = await deleteBranchAt(target.mainRoot, facts.branch, facts.tip);
  if (!deletion.ok) return failAfterAction(target, facts.branch, deletion.reason, spawnFilesIn);

  // 8. Verify.
  const left = await leftOver(target, facts.branch);
  if (left.length > 0) return failAfterAction(target, facts.branch, 'the worktree or its local branch is still there after removal', spawnFilesIn);

  // 9. The remote branch is never touched. 10. Finish.
  const failed = await deregister(target, target.row, config);
  if (failed !== null) return failAfterAction(target, null, failed);
  await prune(target.mainRoot); // stale entries of other worktrees; best-effort, as before
  const branchDone = deletion.deleted ? 'local branch deleted' : 'local branch already gone';
  const keptLine = kept === null ? 'nothing to keep' : `kept ${plural(kept.keep, 'keep-list file')} and ${plural(kept.spawn, 'spawn file')} in ${kept.dir}`;
  logger.success(`Removed ${label}: worktree removed, ${branchDone}, remote branch kept; ${keptLine}`);
  return 0;
}

// =============================================================================
// The command
// =============================================================================

function selectorOf(options: CleanupOptions): TargetSelector {
  const given = (v: string | number | undefined): v is string | number => v !== undefined && v !== '';
  const count = [options.project, options.issue, options.task].filter(given).length;
  if (count !== 1) throw new CleanupFailure('Must specify exactly one of --project (-p), --issue (-i), or --task (-t)');
  if (given(options.issue)) return { issue: options.issue };
  if (given(options.task)) return { task: options.task };
  return { project: options.project };
}

/**
 * `afx cleanup`. Returns the exit code; a failure of the command itself (a target that cannot be
 * resolved, a refused working directory, configuration that prevents evaluation) is printed and
 * returned as 2.
 */
export async function cleanup(options: CleanupOptions, overrides: Partial<CleanupDeps> = {}): Promise<CleanupExitCode> {
  const deps: CleanupDeps = { ...defaultDeps(), ...overrides };
  try {
    const config = getConfig();
    const selector = selectorOf(options);
    if (options.keepIgnored) logger.info('keep-list files are always kept now; --keep-ignored is no longer needed');
    const resolved = await resolveCleanupTarget(selector, { workspaceRoot: config.workspaceRoot, command: 'afx cleanup' });
    if (resolved.kind === 'no-worktree') return await cleanupNoWorktree(resolved.row, config);
    logger.header(`Cleaning up ${describeTarget(resolved)}`);
    if (options.keepWorktree) return await keepWorktree(resolved, config, deps);
    if (!resolved.present) return await resume(resolved, options.force === true, config, deps);
    return await removeFinished(resolved, options.force === true, config, deps);
  } catch (err) {
    if (err instanceof TargetError || err instanceof CleanupFailure) {
      logger.error(err.message);
      return 2;
    }
    throw err;
  }
}
