/**
 * `afx cleanup`'s verdict (Spec 1448): may this builder worktree and its local branch be
 * removed? Read-only. All four parts must hold, and every part that fails is named:
 *
 *   1. the builder's PR is merged (waived by `--force`, which then skips the PR lookup);
 *   2. nothing would be lost: `codev check worktree`'s data checks, through the same code
 *      (`assessWorktree`) with no `check.skip`, plus initialized submodules;
 *   3. nothing uses the worktree: processes running from it (`worktree-users.ts`) and
 *      `cleanup.integrationPaths` resolving into it;
 *   4. no hold (a git worktree lock) is set on it.
 *
 * A kept folder this worktree did not write also keeps it, so a removal never overwrites
 * someone else's kept files. Every read that cannot be completed is a reason, never a pass.
 *
 * Failures of the command itself, as opposed to reasons to keep (a run from inside the
 * worktree, a configuration that cannot be loaded, a target that is not a worktree on disk),
 * throw `CleanupFailure`: exit 2 in phase 3's command.
 */

import { homedir } from 'node:os';
import { findConfigSource, loadConfig } from '../../lib/config.js';
import { processes, type ProcessCensusEntry, type WorkingDirectories } from '../../lib/platform/processes.js';
import { withTimeLimit } from '../../lib/platform/time-limit.js';
import { fitList, CheckCommandError, type Check, type CommandOptions } from '../../commands/check/report.js';
import { NoOriginError } from '../../commands/check/roots.js';
import { parseKeepIgnored } from '../../commands/check/settings.js';
import { assessWorktree, nestedRepositoryCount, type PrLookup, type WorktreeAssessment } from '../../commands/check/worktree.js';
import { getGlobalDb } from '../db/index.js';
import { comparablePath } from './builder-scaffold.js';
import { targetLabel, type WorktreeTarget } from './cleanup-target.js';
import { cleanupKeepList, keptDirFor, keptFolderState, type CleanupKeepList, type KeptFolderState } from './keep-files.js';
import { AGENT_FARM_DIR, TowerClient } from './tower-client.js';
import { describeHold, parseHold, printable, type ParsedHold } from './worktree-hold.js';
import {
  classifyWorktreeUsers,
  commandText,
  DEV_TERMINAL_PREFIX,
  hostKind,
  integrationPathsSetting,
  isPathInside,
  parseTerminalList,
  probeIntegrationPaths,
  type IntegrationFinding,
  type IntegrationSetting,
  type TerminalsRead,
  type WorktreeBlocker,
} from './worktree-users.js';

/** The longest the process table and the working directories may take to read (spec: 15 s, then part 3 fails closed). */
export const PROCESS_READ_LIMIT_MS = 15_000;

/** Tower's terminal list is local and quick; past this it counts as unreadable. */
const TOWER_READ_LIMIT_MS = 5_000;

/** The width a file list takes on a reason line before it is cut to `… +N`. */
const LIST_WIDTH = 72;

/** The command failed: no verdict could be given (exit 2). */
export class CleanupFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CleanupFailure';
  }
}

/** Everything the verdict reads outside git, injectable for tests. */
export interface VerdictDeps {
  strictCensus(timeoutMs: number): Promise<ProcessCensusEntry[]>;
  workingDirectories(timeoutMs: number): Promise<WorkingDirectories>;
  towerTerminals(): Promise<TerminalsRead>;
  /** The shellper pid `terminal_sessions` records for a terminal id; null when there is none or it cannot be read. */
  recordedShellperPid(terminalId: string): number | null;
  cwd(): string;
  selfPid: number;
  homeDir(): string;
  agentFarmDir: string;
  /** The process reads' limit: PROCESS_READ_LIMIT_MS (tests shorten it). */
  processReadLimitMs: number;
}

export interface EvaluateOptions {
  /** `--force`: waive part 1, and skip the PR lookup. */
  force: boolean;
  /** The git and forge reads' environment, spawn and time limit (tests isolate git config). */
  check?: Pick<CommandOptions, 'env' | 'spawn' | 'timeoutMs'>;
  deps?: Partial<VerdictDeps>;
}

/** What the action needs from the evaluation. */
export interface CleanupFacts {
  /** The branch and tip the rule judged: the local branch is deleted only while it still points here. */
  branch: string;
  tip: string;
  /** The shared data checks; null when they could not run. */
  assessment: WorktreeAssessment | null;
  /** What to copy out first; null when the data checks could not run. */
  keepList: CleanupKeepList | null;
  /** The keep list (`cleanup.keepIgnored`) the data checks used: the re-check before removal reads with it again. */
  keepIgnored: readonly string[];
  /** The shellpers cleanup stops itself (the builder's own session and orphans); empty when processes could not be read. */
  stop: ProcessCensusEntry[];
  keptDir: string;
  kept: KeptFolderState;
}

export interface CleanupVerdict {
  /** Every reason to keep the worktree, in part order; empty when it may be removed. */
  reasons: string[];
  facts: CleanupFacts;
}

// =============================================================================
// The reasons, worded in one place
// =============================================================================

export type DataPart =
  | { kind: 'assessed'; assessment: WorktreeAssessment }
  | { kind: 'no-origin' }
  | { kind: 'failed'; reason: string };

export type ProcessPart = { ok: true; blockers: WorktreeBlocker[] } | { ok: false; reason: string };

export type IntegrationPart = { ok: true; findings: IntegrationFinding[] } | { ok: false; reason: string };

export interface VerdictParts {
  branch: string;
  force: boolean;
  data: DataPart;
  processes: ProcessPart;
  integration: IntegrationPart;
  hold: ParsedHold | null;
  kept: { dir: string; state: KeptFolderState };
}

const FORCE_HINT = "(--force skips the PR lookup; run without --force to count the merged PR's head)";

function plural(n: number, word: string): string {
  return `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
}

/** Part 1, from the PR lookup; null when it holds or was not looked up. */
export function prReason(pr: PrLookup | null, branch: string): string | null {
  if (pr === null) return null;
  if (pr.kind === 'unavailable') return `PR state could not be read: ${pr.reason}`;
  if (pr.kind === 'none') return `PR not merged: no PR found for ${branch}`;
  const { number, state } = pr.pr;
  if (state === 'MERGED') return null;
  if (state === 'CLOSED') return `PR not merged: #${number} closed without merging`;
  return `PR not merged: #${number} is ${state}`;
}

/** The `uncommitted` check's reasons: the evaluation's, and the re-check's before removal. */
export function uncommittedReasons(uncommitted: Check | undefined): string[] {
  if (uncommitted?.status === 'not-run') return [`uncommitted files could not be read: ${uncommitted.reason ?? uncommitted.summary}`];
  if (uncommitted?.status !== 'attention') return [];
  const files = (uncommitted.details.files as Array<{ path: string }>).map((f) => f.path);
  return [`${plural(files.length, 'uncommitted file')}: ${fitList(files, LIST_WIDTH)}`];
}

/**
 * The `commits` check's reason, or none when every commit is safe (the check passed, or could
 * not run while the local tip is on the live remote branch): the evaluation's, and the resume's
 * judgement of a branch whose worktree is gone.
 */
export function commitsReasons(commits: Check | undefined, localOnRemote: boolean, force: boolean): string[] {
  const hint = force ? ` ${FORCE_HINT}` : '';
  if (commits?.status === 'attention') return [`${commits.summary}${hint}`];
  if (commits?.status === 'not-run' && !localOnRemote) return [`commits could not be checked: ${commits.reason ?? commits.summary}${hint}`];
  return [];
}

/** Part 2 with no `origin` to verify commits against. */
export const NO_ORIGIN_REASON = 'no origin remote: cannot verify that commits are saved';

/** A data check that could not run, in its own words and git's or the forge's. */
export function checkErrorText(err: CheckCommandError): string {
  return err.causeText ? `${err.message}: ${err.causeText}` : err.message;
}

/** The `ignored` check's reasons (what cleanup does not copy out of the keep list): the evaluation's, and the re-check's. */
export function ignoredReasons(ignored: Check | undefined): string[] {
  if (ignored?.status === 'not-run') return [`keep-list files could not be read: ${ignored.reason ?? ignored.summary}`];
  const links = Array.isArray(ignored?.details.links) ? (ignored.details.links as Array<{ path: string; target: string; missing: boolean }>) : [];
  const nested = Array.isArray(ignored?.details.nestedRepositories) ? (ignored.details.nestedRepositories as string[]) : [];
  return [
    // #2347: named in full, never cut: each can hold work of its own.
    ...(nested.length > 0
      ? [
          `${nestedRepositoryCount(nested.length)} would be lost: ${nested.join(', ')} ` +
            '(cleanup does not copy one: push any work in it, move it out of the worktree or delete it, then run afx cleanup again)',
        ]
      : []),
    ...links.map((l) => `keep-list symlink would be lost: ${l.path} -> ${l.target}${l.missing ? ' (target missing)' : ''}`),
  ];
}

/** Part 2, from the shared data checks and the submodule read. */
export function dataReasons(assessment: WorktreeAssessment, force: boolean): string[] {
  const lines: string[] = [];
  const byId = (id: string): Check | undefined => assessment.checks.find((c) => c.id === id);

  lines.push(...uncommittedReasons(byId('uncommitted')));
  lines.push(...commitsReasons(byId('commits'), assessment.localOnRemote, force));
  lines.push(...ignoredReasons(byId('ignored')));

  const submodules = assessment.submodules;
  if (submodules !== null) {
    if (!submodules.ok) lines.push(`submodule check could not run: ${submodules.reason}`);
    else for (const p of submodules.value) lines.push(`initialized submodule ${p}: remove by hand after checking`);
  }

  // The shared rule said no, so something above must say why; never keep without a reason.
  if (lines.length === 0 && assessment.removable === 'not-removable') lines.push('data checks: NOT REMOVABLE by codev check worktree');
  return lines;
}

/** One process, terminal or shellper that uses the worktree. */
export function blockerReason(blocker: WorktreeBlocker): string {
  switch (blocker.kind) {
    case 'process':
      return `process ${blocker.pid} running from it: ${commandText(blocker.command)}`;
    case 'terminal': {
      const { id, label } = blocker.terminal;
      if (label.startsWith(DEV_TERMINAL_PREFIX)) return `afx dev server running from it (terminal ${id}); stop it with afx dev --stop`;
      return `Codev terminal "${printable(label)}" running in it (terminal ${id})`;
    }
    case 'unowned-shellper':
      return blocker.towerUnreachable
        ? `shellper ${blocker.pid} in the worktree; start Tower so cleanup can tell whose it is`
        : `shellper ${blocker.pid} in the worktree; Tower's terminal list could not be read, so cleanup cannot tell whose it is`;
  }
}

export function integrationReason(finding: IntegrationFinding): string {
  return finding.kind === 'resolves-into'
    ? `integration path ${finding.path} resolves into it`
    : `integration path ${finding.path} could not be read: ${finding.why}`;
}

/** Every reason to keep, in part order (1, 2, 3, 4, then the kept folder). The one source of the wording. */
export function reasonLines(parts: VerdictParts): string[] {
  const lines: string[] = [];
  const { data } = parts;
  if (data.kind === 'no-origin') lines.push(NO_ORIGIN_REASON);
  else if (data.kind === 'failed') lines.push(`data checks could not run: ${data.reason}`);
  else {
    const pr = parts.force ? null : prReason(data.assessment.pr, parts.branch);
    if (pr !== null) lines.push(pr);
    lines.push(...dataReasons(data.assessment, parts.force));
  }

  if (!parts.processes.ok) lines.push(`process check could not run: ${parts.processes.reason}`);
  else lines.push(...parts.processes.blockers.map(blockerReason));
  if (!parts.integration.ok) lines.push(parts.integration.reason);
  else lines.push(...parts.integration.findings.map(integrationReason));

  if (parts.hold !== null) lines.push(describeHold(parts.hold));
  if (parts.kept.state.kind === 'foreign') lines.push(`kept folder already exists: ${parts.kept.dir} (not from this worktree)`);
  return lines;
}

// =============================================================================
// Reading each part
// =============================================================================

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function readTowerTerminals(): Promise<TerminalsRead> {
  const result = await new TowerClient().request<unknown>('/api/terminals', {}, TOWER_READ_LIMIT_MS);
  if (!result.ok) {
    return { ok: false, unreachable: result.connectionRefused === true, reason: result.error ?? `Tower answered ${result.status}` };
  }
  return parseTerminalList(result.data);
}

/**
 * The recorded shellper of a terminal, from `terminal_sessions`. Unknown (null) when it cannot be
 * read: the builder's own shellper then only goes unrecognised while Tower is down, where it
 * blocks, so the unknown errs toward keeping.
 */
function recordedShellperPidFor(terminalId: string): number | null {
  try {
    const row = getGlobalDb().prepare('SELECT shellper_pid FROM terminal_sessions WHERE id = ?').get(terminalId) as
      | { shellper_pid: number | null }
      | undefined;
    return typeof row?.shellper_pid === 'number' ? row.shellper_pid : null;
  } catch {
    return null;
  }
}

function defaultDeps(): VerdictDeps {
  return {
    strictCensus: (ms) => processes().strictCensus(ms),
    workingDirectories: (ms) => processes().workingDirectories(ms),
    towerTerminals: readTowerTerminals,
    recordedShellperPid: recordedShellperPidFor,
    cwd: () => process.cwd(),
    selfPid: process.pid,
    homeDir: () => homedir(),
    agentFarmDir: AGENT_FARM_DIR,
    processReadLimitMs: PROCESS_READ_LIMIT_MS,
  };
}

interface CleanupSettings {
  keepIgnored: readonly string[];
  integration: IntegrationSetting;
}

/**
 * `cleanup.keepIgnored` and `cleanup.integrationPaths`. A configuration that cannot be loaded, or
 * an invalid keep list, prevents evaluation (a failure); an invalid integration-path setting is a
 * part 3 reason, so it only keeps the worktree.
 */
function loadCleanupSettings(mainRoot: string): CleanupSettings {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(mainRoot);
  } catch (err) {
    throw new CleanupFailure(`could not load configuration: ${messageOf(err)}`);
  }
  const keepRaw = config.cleanup?.keepIgnored;
  let keepIgnored: readonly string[];
  try {
    keepIgnored = parseKeepIgnored(keepRaw, keepRaw === undefined ? null : findConfigSource(mainRoot, ['cleanup', 'keepIgnored']));
  } catch (err) {
    throw new CleanupFailure(messageOf(err));
  }
  const pathsRaw = config.cleanup?.integrationPaths;
  const integration = integrationPathsSetting(pathsRaw, pathsRaw === undefined ? null : findConfigSource(mainRoot, ['cleanup', 'integrationPaths']));
  return { keepIgnored, integration };
}

/** What uses the worktree, and the shellpers cleanup stops itself. */
export interface WorktreeUsersRead {
  part: ProcessPart;
  stop: ProcessCensusEntry[];
}

/**
 * The process table as the verdict reads it (strict, with its limit): cleanup records the session
 * it is about to stop from it (#2100).
 */
export function readCensus(deps: Partial<VerdictDeps> = {}): Promise<ProcessCensusEntry[]> {
  const merged = { ...defaultDeps(), ...deps };
  return withTimeLimit(merged.strictCensus(merged.processReadLimitMs), merged.processReadLimitMs);
}

/**
 * Part 3's process read on its own, with the verdict's strict reads and limits: cleanup's
 * re-check before removal reads it again, and `--keep-worktree` takes the shellpers to stop
 * from it.
 */
export function readWorktreeUsers(target: WorktreeTarget, deps: Partial<VerdictDeps> = {}): Promise<WorktreeUsersRead> {
  return readProcessPart(target, comparablePath(target.worktree), { ...defaultDeps(), ...deps });
}

async function readProcessPart(target: WorktreeTarget, worktreeReal: string, deps: VerdictDeps): Promise<WorktreeUsersRead> {
  const limit = deps.processReadLimitMs;
  const [census, dirs, terminals] = await Promise.allSettled([
    withTimeLimit(deps.strictCensus(limit), limit),
    withTimeLimit(deps.workingDirectories(limit), limit),
    deps.towerTerminals(),
  ]);
  if (census.status === 'rejected') return { part: { ok: false, reason: messageOf(census.reason) }, stop: [] };
  if (dirs.status === 'rejected') return { part: { ok: false, reason: messageOf(dirs.reason) }, stop: [] };
  const tower: TerminalsRead =
    terminals.status === 'fulfilled' ? terminals.value : { ok: false, unreachable: false, reason: messageOf(terminals.reason) };
  const ownTerminalId = target.row?.terminalId || null;
  const users = classifyWorktreeUsers({
    census: census.value,
    cwds: dirs.value.supported ? dirs.value.cwds : null,
    worktree: target.worktree,
    worktreeReal,
    terminals: tower,
    ownTerminalId,
    recordedOwnPid: ownTerminalId === null ? null : deps.recordedShellperPid(ownTerminalId),
    selfPid: deps.selfPid,
    host: hostKind(),
  });
  return { part: { ok: true, blockers: users.blockers }, stop: users.stop };
}

async function readDataPart(target: WorktreeTarget, options: EvaluateOptions, keepIgnored: readonly string[]): Promise<DataPart> {
  try {
    const assessment = await assessWorktree(
      { kind: 'path', path: target.worktree },
      { cwd: target.mainRoot, ...options.check, honourSkips: false, submodules: true, lookupPr: !options.force, keepIgnored },
    );
    return { kind: 'assessed', assessment };
  } catch (err) {
    if (err instanceof NoOriginError) return { kind: 'no-origin' };
    if (err instanceof CheckCommandError) return { kind: 'failed', reason: checkErrorText(err) };
    throw new CleanupFailure(`could not evaluate ${targetLabel(target)}: ${messageOf(err)}`);
  }
}

// =============================================================================
// The verdict
// =============================================================================

/**
 * Judge a worktree that is on disk and listed by git. Read-only: no git write, no kill, no
 * file written. Parts run independently, so one that cannot be read never hides another's
 * reason.
 */
export async function evaluateCleanup(target: WorktreeTarget, options: EvaluateOptions): Promise<CleanupVerdict> {
  const deps: VerdictDeps = { ...defaultDeps(), ...options.deps };
  const label = targetLabel(target);
  if (!target.present || !target.listed) throw new CleanupFailure(`${label} is not a worktree on disk, so there is nothing to evaluate`);
  if (target.branch === null || target.head === null) throw new CleanupFailure(`${label} has a detached HEAD; afx cleanup judges a builder's branch`);
  const worktreeReal = comparablePath(target.worktree);
  if (isPathInside(comparablePath(deps.cwd()), worktreeReal)) {
    throw new CleanupFailure(`run afx cleanup from the main workspace root (${target.mainRoot}), not from inside ${label}`);
  }
  const settings = loadCleanupSettings(target.mainRoot);

  // Part 4 is already in hand: the lock came with the target's worktree list.
  const hold = target.locked === null ? null : parseHold(target.locked);
  const [data, processRead] = await Promise.all([readDataPart(target, options, settings.keepIgnored), readProcessPart(target, worktreeReal, deps)]);
  const integration: IntegrationPart = settings.integration.ok
    ? { ok: true, findings: probeIntegrationPaths(settings.integration.paths, worktreeReal, deps.homeDir()) }
    : settings.integration;

  const assessment = data.kind === 'assessed' ? data.assessment : null;
  const branch = assessment?.target.branch ?? target.branch;
  const tip = assessment?.target.tip ?? target.head;
  const keptDir = keptDirFor(deps.agentFarmDir, target.mainRoot, target.key);
  const kept = keptFolderState(keptDir, target.worktree, branch, tip);

  const reasons = reasonLines({
    branch,
    force: options.force,
    data,
    processes: processRead.part,
    integration,
    hold,
    kept: { dir: keptDir, state: kept },
  });
  return {
    reasons,
    facts: {
      branch,
      tip,
      assessment,
      keepList: assessment === null ? null : cleanupKeepList(target.worktree, assessment.checks),
      keepIgnored: settings.keepIgnored,
      stop: processRead.stop,
      keptDir,
      kept,
    },
  };
}
