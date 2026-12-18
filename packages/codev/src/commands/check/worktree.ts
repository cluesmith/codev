/**
 * `codev check worktree <builder-id|path>` (Spec 1951): would removing a builder's worktree
 * and its local branch lose data, and, separately, is the builder finished.
 *
 *   uncommitted  staged, unstaged and untracked-not-ignored files (`status`, without optional
 *                locks); spawn's scaffold files and links (`builder-scaffold.ts`) are counted
 *                apart and are not data
 *   commits      local commits on neither the live base tip nor the live remote branch tip,
 *                unless the PR is merged and the local tip is its merged head (squash or rebase)
 *   remote       the local tip against `origin/<branch>`: context only
 *   pr           the branch's PR: OPEN is attention ("builder not finished")
 *   ignored      ignored files matching `cleanup.keepIgnored` that are not dependency or build
 *                output: the definitions `afx cleanup` uses (`keep-list.ts`).
 *                What spawn linked in (`isSpawnMade`) is scaffold. A symbolic link among the
 *                rest is listed apart: one to a keep-list file inside the worktree is judged as
 *                that file; any other is data cleanup cannot keep (it never copies a link), so
 *                it blocks removal. So does a nested repository (#2347), listed apart too: it can
 *                hold work of its own, and cleanup never copies one
 *
 * An entry cleanup would copy but cannot read makes its check `not-run`, which blocks removal:
 * cleanup reads the same answer, so nothing first fails at the copy, after the session is stopped.
 *
 * The verdict word describes data only. The exit code also counts the lifecycle and anything
 * that could not run, so "removable" never silently means "finished". The target is
 * resolved against the main checkout, so the command reads the same from any worktree.
 */

import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { comparablePath, isBuilderScaffold, isSpawnMade, linkAt, readableAt, realPath } from '../../agent-farm/lib/builder-scaffold.js';
import type { WorktreeLink } from '../../agent-farm/lib/builder-scaffold.js';
import { isNeverKeep, isPorchLocalState } from '../../agent-farm/lib/keep-list.js';
import {
  ancestry,
  ensureCommits,
  failureReason,
  gitVersion,
  liveTip,
  pathspecArgs,
  remoteDefaultBranch,
  type GitVersion,
  type Lookup,
} from './git-facts.js';
import { normalizePrState } from '../../lib/pr-state.js';
import { parsePrView } from './pr.js';
import { defaultLabel, renderHuman, short } from './render.js';
import {
  check,
  errorReport,
  exitCodeOf,
  fitList,
  needsAttention,
  notRun,
  off,
  skipped,
  verdictOf,
  CheckCommandError,
  type Check,
  type CommandOptions,
  type CommandResult,
  type Removable,
  type WorktreeReport,
} from './report.js';
import { listWorktrees, requireOrigin, resolveRoots, type Roots } from './roots.js';
import { createRunner, type GitResult, type Runner } from './runner.js';
import { loadCheckSettings, loadKeepIgnored } from './settings.js';
import { hasControlChars, InputError, isFullSha, isRefName, validateBuilderId } from './validate.js';

/** Characters a file list may take on a check's line before it is cut to `… +N`. */
const LIST_WIDTH = 72;

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`;
}

/** `1 nested repository`, `2 nested repositories`: the check's wording and `afx cleanup`'s reason. */
export function nestedRepositoryCount(n: number): string {
  return plural(n, 'nested repository', 'nested repositories');
}

function splitNul(output: string): string[] {
  return output.split('\0').filter((entry) => entry !== '');
}

// =============================================================================
// The target
// =============================================================================

export interface Target {
  /**
   * The path as `git worktree list` gives it. Every comparison uses real paths (`realPath`).
   * Null for a branch judged without its worktree (`assessBranch`, Spec 1448's resume), which
   * runs only the checks that read no worktree.
   */
  path: string | null;
  builderId: string | null;
  branch: string;
  /** The worktree's HEAD, which is its branch's tip. */
  tip: string;
}

/** A builder id is a bare name; anything with a separator, or `.`/`..`, is a path. */
function isPathArgument(raw: string): boolean {
  return raw === '.' || raw === '..' || raw.includes('/') || raw.includes('\\') || isAbsolute(raw);
}

/** The argument, validated before any subprocess runs. */
export type TargetArgument = { kind: 'id'; id: string } | { kind: 'path'; path: string };

export function parseTargetArgument(raw: string, cwd: string): TargetArgument {
  if (raw.trim() === '') throw new InputError('no builder id or worktree path given');
  if (!isPathArgument(raw)) return { kind: 'id', id: validateBuilderId(raw) };
  if (hasControlChars(raw)) throw new InputError(`invalid worktree path ${JSON.stringify(raw)}: contains a control character`);
  return { kind: 'path', path: resolve(cwd, raw) };
}

/**
 * Resolve a builder id (`<mainRoot>/.builders/<id>`) or a path to a registered worktree that
 * is not the main one. Anything else is exit 2.
 */
async function resolveTarget(runner: Runner, roots: Roots, argument: TargetArgument): Promise<Target & { path: string }> {
  let builderId: string | null = null;
  let wanted: string | null;
  if (argument.kind === 'path') {
    wanted = realPath(argument.path);
    if (wanted === null) throw new CheckCommandError(`worktree not found: ${argument.path} does not exist`);
  } else {
    builderId = argument.id;
    const dir = join(roots.mainRoot, '.builders', builderId);
    wanted = realPath(dir);
    if (wanted === null) throw new CheckCommandError(`builder ${builderId} not found: there is no worktree at ${dir}`);
  }

  const [main, ...others] = await listWorktrees(runner);
  if (wanted === realPath(main.path)) throw new CheckCommandError(`${main.path} is the main worktree, not a builder's`);
  const entry = others.find((e) => realPath(e.path) === wanted);
  if (!entry) throw new CheckCommandError(`${wanted} is not a registered worktree of ${roots.mainRoot} (git worktree list)`);
  if (entry.branch === null) throw new CheckCommandError(`${entry.path} has a detached HEAD; check worktree judges a builder's branch`);
  if (!isRefName(entry.branch)) throw new CheckCommandError(`${entry.path} is on branch ${JSON.stringify(entry.branch)}, which codev check cannot pass to git`);
  if (entry.head === null || !isFullSha(entry.head)) throw new CheckCommandError(`git worktree list gave no commit for ${entry.path}`);

  if (builderId === null && dirname(wanted) === realPath(join(main.path, '.builders'))) builderId = basename(entry.path);
  return { path: entry.path, builderId, branch: entry.branch, tip: entry.head };
}

// =============================================================================
// Parsers
// =============================================================================

export interface StatusEntry {
  path: string;
  /** `modified`, `added`, `deleted`, `renamed`, `copied`, `type changed`, `conflicted` or `untracked`. */
  change: string;
}

const CHANGE_WORDS: Record<string, string> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'type changed',
};

function changeWord(xy: string): string {
  if (xy === '??') return 'untracked';
  if (xy.includes('U') || xy === 'AA' || xy === 'DD') return 'conflicted';
  const letter = [...xy].find((c) => c !== ' ' && c !== '.');
  return (letter && CHANGE_WORDS[letter]) ?? 'changed';
}

/** Parse `status --porcelain=v1 -z`. A rename or copy carries its source as the next entry, which is dropped. */
export function parseStatus(output: string): StatusEntry[] {
  const tokens = splitNul(output);
  const entries: StatusEntry[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.length < 4 || token[2] !== ' ') throw new CheckCommandError(`unexpected git status output ${JSON.stringify(token.slice(0, 80))}`);
    const xy = token.slice(0, 2);
    entries.push({ path: token.slice(3), change: changeWord(xy) });
    if (xy.includes('R') || xy.includes('C')) i++;
  }
  return entries;
}

/**
 * The PR to judge the branch by, from `pr-search`: only exact head-branch matches, OPEN first,
 * then the newest MERGED, then the newest CLOSED, then any whose state the search left blank.
 * Null when there is none.
 */
export function pickPr(data: unknown, branch: string): Lookup<number | null> {
  if (!Array.isArray(data)) return { ok: false, reason: 'pr-search returned something other than a JSON array' };
  const rank: Record<string, number> = { OPEN: 0, MERGED: 1, CLOSED: 2 };
  const candidates: Array<{ number: number; rank: number }> = [];
  for (const [index, raw] of data.entries()) {
    const where = `pr-search item ${index + 1}`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: `${where} is not an object` };
    const { number, headRefName, state } = raw as Record<string, unknown>;
    if (headRefName !== branch) continue;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) return { ok: false, reason: `${where} has no valid number` };
    candidates.push({ number, rank: rank[typeof state === 'string' ? state.toUpperCase() : ''] ?? 3 });
  }
  candidates.sort((a, b) => a.rank - b.rank || b.number - a.number);
  return { ok: true, value: candidates[0]?.number ?? null };
}

// =============================================================================
// What the checks share
// =============================================================================

export interface BranchPr {
  number: number;
  state: string;
  baseRef: string;
  /** The forge's head SHA for the PR: the merged head when it is merged. */
  head: string;
}

/** The PR found for the branch, none, or why its state is not available. */
export type PrLookup = { kind: 'found'; pr: BranchPr } | { kind: 'none' } | { kind: 'unavailable'; reason: string; number?: number };

async function lookupPr(runner: Runner, branch: string): Promise<PrLookup> {
  const search = await runner.forge('pr-search', { CODEV_SEARCH_QUERY: `head:${branch}` });
  if (!search.ok) return { kind: 'unavailable', reason: search.reason };
  const picked = pickPr(search.data, branch);
  if (!picked.ok) return { kind: 'unavailable', reason: picked.reason };
  if (picked.value === null) return { kind: 'none' };
  const number = picked.value;
  const outcome = await runner.forge('pr-view', { CODEV_PR_NUMBER: String(number) });
  const view = outcome.ok ? parsePrView(outcome.data) : { ok: false as const, reason: outcome.reason };
  if (!view.ok) return { kind: 'unavailable', reason: view.reason, number };
  if (view.value.state === null || view.value.state === '') return { kind: 'unavailable', reason: 'pr-view did not return state', number };
  const state = normalizePrState(view.value.state, view.value.mergedAt);
  return { kind: 'found', pr: { number, state, baseRef: view.value.baseRef, head: view.value.head } };
}

/** A tip read with `ls-remote` and made available locally, or why it is not. */
type Tip = Lookup<string | null>;

interface Facts {
  runner: Runner;
  /** The main checkout, where spawn's links point. */
  mainRoot: string;
  target: Target;
  pr: PrLookup | null;
  /** The base branch, or why there is none. */
  base: Lookup<string>;
  /** The live base tip; null when origin has no such branch. */
  baseTip: Tip;
  /** The live `origin/<branch>` tip; null when origin has no such branch. */
  remoteTip: Tip;
}

/** Each tip found is made available locally; one that cannot be is a failed lookup. */
async function available(runner: Runner, tips: Tip[], version: GitVersion): Promise<Tip[]> {
  const shas = tips.flatMap((t) => (t.ok && t.value !== null ? [t.value] : []));
  const problems = shas.length > 0 ? await ensureCommits(runner, shas, version) : new Map<string, string | null>();
  return tips.map((t) => {
    if (!t.ok || t.value === null) return t;
    const problem = problems.get(t.value);
    return problem ? { ok: false, reason: problem } : t;
  });
}

async function revList(runner: Runner, args: string[]): Promise<Lookup<string[]>> {
  const result = await runner.git(['rev-list', ...args]);
  if (result.exitCode !== 0) return { ok: false, reason: failureReason('rev-list', result, runner.timeoutLabel) };
  const shas = result.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const bad = shas.find((sha) => !isFullSha(sha));
  if (bad !== undefined) return { ok: false, reason: `unexpected git rev-list output: ${JSON.stringify(bad)} is not a commit SHA` };
  return { ok: true, value: shas };
}

/** The inspected worktree's path. Only the checks that read a worktree call this, and only when there is one. */
function worktreeOf(facts: Facts): string {
  if (facts.target.path === null) throw new CheckCommandError(`no worktree to read for ${facts.target.branch}`);
  return facts.target.path;
}

/** The worktree-relative path a link resolves to, or null when it resolves outside the worktree or to nothing. */
function insideTarget(facts: Facts, link: WorktreeLink): string | null {
  const real = realPath(link.resolved);
  if (real === null) return null;
  const rel = relative(comparablePath(worktreeOf(facts)), real);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel.split(sep).join('/');
}

/** Git in the inspected worktree, for the reads that are per worktree. */
function gitIn(facts: Facts, args: string[]): Promise<GitResult> {
  return facts.runner.git(['-C', worktreeOf(facts), ...args]);
}

/**
 * A directory git could not open while listing files, or null. Git only warns (exit 0) and lists
 * nothing under it, so what it holds would go unseen (#2347).
 */
function unopenedDirectory(result: GitResult): string | null {
  const warning = /^warning: could not open directory '(.+)': (.+)$/m.exec(result.stderr);
  return warning ? `could not read the directory ${warning[1]}: ${warning[2].trim()}` : null;
}

// =============================================================================
// The checks
// =============================================================================

async function checkUncommitted(facts: Facts): Promise<Check> {
  const result = await gitIn(facts, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (result.exitCode !== 0) return notRun('uncommitted', failureReason('status', result, facts.runner.timeoutLabel));
  const unopened = unopenedDirectory(result);
  if (unopened !== null) return notRun('uncommitted', unopened);
  const entries = parseStatus(result.stdout);
  const scaffold: string[] = [];
  const files: StatusEntry[] = [];
  for (const e of entries) {
    let isScaffold = false;
    if (e.change === 'untracked') {
      isScaffold = isBuilderScaffold(e.path);
      if (!isScaffold) {
        const link = linkAt(worktreeOf(facts), e.path);
        if (!link.ok) return notRun('uncommitted', link.reason);
        const made = isSpawnMade(facts.mainRoot, worktreeOf(facts), e.path, link.value);
        if (!made.ok) return notRun('uncommitted', made.reason);
        isScaffold = made.value;
      } else {
        // Cleanup copies spawn's own files out with the keep list.
        const readable = readableAt(worktreeOf(facts), e.path);
        if (!readable.ok) return notRun('uncommitted', readable.reason);
      }
    }
    if (isScaffold) scaffold.push(e.path);
    else files.push(e);
  }
  scaffold.sort();
  files.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  const note = scaffold.length > 0 ? `   [${plural(scaffold.length, 'scaffold file')} not counted]` : '';
  const details = { files, scaffold };
  if (files.length === 0) return check('uncommitted', 'ok', `nothing uncommitted${note}`, details);
  const list = fitList(files.map((f) => `${f.path} (${f.change})`), LIST_WIDTH);
  return check('uncommitted', 'attention', `${plural(files.length, 'file')}: ${list}${note}`, details);
}

/** Why the base cannot be judged against, or null when it can. */
function baseProblem(facts: Facts): string | null {
  if (!facts.base.ok) return facts.base.reason;
  if (!facts.baseTip.ok) return facts.baseTip.reason;
  return facts.baseTip.value === null ? `origin has no branch ${facts.base.value}` : null;
}

async function checkCommits(facts: Facts): Promise<Check> {
  const problem = baseProblem(facts);
  if (problem !== null) return notRun('commits', `base not read: ${problem}`);
  const base = facts.base.ok ? facts.base.value : '';
  const baseTip = facts.baseTip.ok ? (facts.baseTip.value as string) : '';
  const { tip, branch } = facts.target;

  const notOnBase = await revList(facts.runner, [tip, '--not', baseTip]);
  if (!notOnBase.ok) return notRun('commits', notOnBase.reason);
  const total = notOnBase.value.length;
  if (total === 0) return check('commits', 'ok', `every commit is on origin/${base}`, { total, notOnBase: [], unsafe: [] });

  const remote = facts.remoteTip;
  const merged = facts.pr?.kind === 'found' && facts.pr.pr.state === 'MERGED' ? facts.pr.pr : null;
  let unsafe = notOnBase.value;
  if (remote.ok && remote.value !== null) {
    const off = await revList(facts.runner, [tip, '--not', baseTip, remote.value]);
    if (!off.ok) return notRun('commits', off.reason);
    unsafe = off.value;
  }
  const details = { total, notOnBase: notOnBase.value, unsafe };
  const commits = plural(total, 'commit');
  if (unsafe.length > 0 && merged !== null && merged.head === tip) {
    return check('commits', 'ok', `${commits} not on origin/${base}; the local tip is PR #${merged.number}'s merged head (squash or rebase merge)`, {
      ...details,
      unsafe: [],
    });
  }
  if (unsafe.length === 0) return check('commits', 'ok', `${commits} not on origin/${base}, all on origin/${branch}`, details);
  // Without the remote branch's tip, whether these commits were pushed cannot be told.
  if (!remote.ok) {
    return notRun('commits', `${commits} not on origin/${base}, and origin/${branch} could not be read to check them: ${remote.reason}`, {
      total,
      notOnBase: notOnBase.value,
    });
  }
  const listed = fitList(unsafe.map(short), LIST_WIDTH);
  return check('commits', 'attention', `${plural(unsafe.length, 'commit')} on no remote branch: ${listed}`, details);
}

async function checkRemote(facts: Facts): Promise<Check> {
  const { branch, tip } = facts.target;
  const remote = facts.remoteTip;
  if (!remote.ok) return notRun('remote', remote.reason);
  if (remote.value === null) return check('remote', 'info', `origin has no branch ${branch}`, { remoteSha: null, relation: 'absent' });
  const remoteSha = remote.value;
  if (remoteSha === tip) return check('remote', 'ok', `origin/${branch} matches local (${short(tip)})`, { remoteSha, relation: 'matches' });
  const remoteInLocal = await ancestry(facts.runner, remoteSha, tip);
  if (!remoteInLocal.ok) return notRun('remote', remoteInLocal.reason, { remoteSha });
  const localInRemote = await ancestry(facts.runner, tip, remoteSha);
  if (!localInRemote.ok) return notRun('remote', localInRemote.reason, { remoteSha });
  const relation = remoteInLocal.value ? 'ahead' : localInRemote.value ? 'behind' : 'diverged';
  const words = {
    ahead: `local ${short(tip)} is ahead of origin/${branch} @ ${short(remoteSha)} (not pushed)`,
    behind: `local ${short(tip)} is behind origin/${branch} @ ${short(remoteSha)}`,
    diverged: `local ${short(tip)} and origin/${branch} @ ${short(remoteSha)} have diverged`,
  }[relation];
  return check('remote', 'info', words, { remoteSha, relation });
}

function checkPrState(lookup: PrLookup, branch: string): Check {
  if (lookup.kind === 'unavailable') {
    return notRun('pr', `PR state not available: ${lookup.reason}`, lookup.number === undefined ? {} : { number: lookup.number });
  }
  if (lookup.kind === 'none') return check('pr', 'attention', `no PR found for ${branch}`, {});
  const { number, state, head } = lookup.pr;
  if (state === 'MERGED') return check('pr', 'ok', `#${number} MERGED`, { number, state, mergedHead: head });
  if (state === 'CLOSED') return check('pr', 'ok', `#${number} CLOSED without merging`, { number, state });
  if (state === 'OPEN') return check('pr', 'attention', `#${number} OPEN: builder not finished`, { number, state });
  return check('pr', 'attention', `#${number} ${state}`, { number, state });
}

async function checkIgnored(facts: Facts, patterns: readonly string[]): Promise<Check> {
  const keep: string[] = [];
  const links: Array<{ path: string; target: string; missing: boolean }> = [];
  const nestedRepositories: string[] = [];
  const scaffold: string[] = [];
  let matched: string[] = [];
  const pathspecs = pathspecArgs({ include: patterns });
  if (pathspecs !== null) {
    const result = await gitIn(facts, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', ...pathspecs]);
    if (result.exitCode !== 0) return notRun('ignored', failureReason('ls-files', result, facts.runner.timeoutLabel));
    const unopened = unopenedDirectory(result);
    if (unopened !== null) return notRun('ignored', unopened);
    // Without `--directory`, the one thing git prints as a directory (a path ending in `/`) is a
    // nested repository, whose files it does not list (#2347). Its own name does not make it
    // build output (a clone called `build`); lying inside dependency output does.
    const isNested = (p: string): boolean => p.endsWith('/');
    // Porch's own uncommitted state (Spec 2458) is not work: it falls to the regenerable count.
    matched = splitNul(result.stdout).filter((p) => !isPorchLocalState(p) && !isNeverKeep(isNested(p) ? dirname(p) : p));
    const linked: Array<[string, WorktreeLink]> = [];
    for (const p of matched) {
      if (isNested(p)) {
        nestedRepositories.push(p);
        continue;
      }
      const link = linkAt(worktreeOf(facts), p);
      if (!link.ok) return notRun('ignored', link.reason);
      const made = isSpawnMade(facts.mainRoot, worktreeOf(facts), p, link.value);
      if (!made.ok) return notRun('ignored', made.reason);
      if (made.value) scaffold.push(p);
      else if (link.value !== null) linked.push([p, link.value]);
      else {
        const readable = readableAt(worktreeOf(facts), p);
        if (!readable.ok) return notRun('ignored', readable.reason);
        keep.push(p);
      }
    }
    const key = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
    const kept = new Set(keep.map(key));
    for (const [p, link] of linked) {
      // A link to a keep-list file inside the worktree is judged as that file, which is kept.
      const inside = insideTarget(facts, link);
      if (inside !== null && kept.has(key(inside))) continue;
      links.push({ path: p, target: link.target, missing: link.missing });
    }
    keep.sort();
    nestedRepositories.sort();
    links.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
    scaffold.sort();
  }
  const all = await gitIn(facts, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  if (all.exitCode !== 0) return notRun('ignored', failureReason('ls-files', all, facts.runner.timeoutLabel));
  // Every other ignored path, directories collapsed, is treated as regenerable.
  const holdsMatch = (entry: string): boolean => matched.some((k) => k === entry || (entry.endsWith('/') && k.startsWith(entry)));
  const others = splitNul(all.stdout).filter((entry) => !holdsMatch(entry)).sort();
  const details = { keep, regenerable: others.length, links, nestedRepositories, scaffold };
  const examples = others.length > 0 ? `: ${fitList(others, 40)}` : '';
  const note = scaffold.length > 0 ? `   [${plural(scaffold.length, 'scaffold link')} not counted]` : '';

  if (keep.length === 0 && links.length === 0 && nestedRepositories.length === 0) {
    const none = patterns.length === 0 ? 'no keep list (cleanup.keepIgnored is empty)' : 'no keep-list files';
    const rest = others.length === 0 ? 'no other ignored files' : `${plural(others.length, 'ignored path')} treated as regenerable${examples}`;
    return check('ignored', 'ok', `${none}; ${rest}${note}`, details);
  }
  const lines: string[] = [];
  if (keep.length > 0) lines.push(`${plural(keep.length, 'keep-list file')} would be lost: ${fitList(keep, LIST_WIDTH)}`);
  // Data `afx cleanup` does not copy: only a person keeps it. Each item is printed in full, so
  // the reader can judge what is at stake.
  const lost = (count: string, each: readonly string[]): void => {
    if (each.length === 1) lines.push(`${count} would be lost: ${each[0]}`);
    else if (each.length > 1) lines.push(`${count} would be lost:`, ...each.map((e) => `  ${e}`));
  };
  lost(nestedRepositoryCount(nestedRepositories.length), nestedRepositories);
  lost(plural(links.length, 'keep-list symlink'), links.map((l) => `${l.path} -> ${l.target}${l.missing ? ' (target missing)' : ''}`));
  lines[0] += note;
  if (others.length > 0) lines.push(`(${plural(others.length, 'other ignored path')} treated as regenerable${examples})`);
  if (nestedRepositories.length > 0) {
    lines.push('→ push any work in it, then move it out of the worktree or delete it (`afx cleanup` does not copy a nested repository)');
  }
  if (links.length > 0) {
    lines.push(
      keep.length === 0 && nestedRepositories.length === 0
        ? '→ copy them out first (`afx cleanup` never copies a link)'
        : '→ copy the symlinks out first (`afx cleanup` keeps the files, never a link)',
    );
  }
  if (links.length === 0 && nestedRepositories.length === 0) lines.push('→ `afx cleanup` copies them out before it removes the worktree');
  return check('ignored', 'attention', lines.join('\n'), details);
}

// =============================================================================
// The verdict
// =============================================================================

/**
 * Data only. A data check that could not run makes the verdict conservative: NOT REMOVABLE,
 * except `commits` when the local tip is on the live remote branch, which keeps every commit.
 * Keep-list symlinks and nested repositories are data `afx cleanup` does not copy, so they block removal.
 */
export function removability(checks: readonly Check[], localOnRemote: boolean): Removable {
  const status = (id: string): Check['status'] | undefined => checks.find((c) => c.id === id)?.status;
  const uncommitted = status('uncommitted');
  const commits = status('commits');
  const ignored = checks.find((c) => c.id === 'ignored');
  const notCopied = detailCount(ignored, 'links') + detailCount(ignored, 'nestedRepositories');
  if (uncommitted === 'attention' || uncommitted === 'not-run' || status('ignored') === 'not-run' || notCopied > 0) return 'not-removable';
  if (commits === 'attention' || (commits === 'not-run' && !localOnRemote)) return 'not-removable';
  return status('ignored') === 'attention' ? 'removable-after-keeping' : 'removable';
}

function detailCount(ignored: Check | undefined, key: 'links' | 'nestedRepositories'): number {
  const value = ignored?.details[key];
  return Array.isArray(value) ? value.length : 0;
}

/** Whether the local tip is reachable from the live remote branch tip. */
async function onRemote(facts: Facts): Promise<boolean> {
  const remote = facts.remoteTip;
  if (!remote.ok || remote.value === null) return false;
  const answer = await ancestry(facts.runner, facts.target.tip, remote.value);
  return answer.ok && answer.value;
}

// =============================================================================
// The shared evaluation (Spec 1448: `codev check worktree` and `afx cleanup`)
// =============================================================================

/** How a caller runs the data checks. */
export interface AssessOptions extends CommandOptions {
  /**
   * Honour `check.skip`. `codev check worktree` does; `afx cleanup` does not (Spec 1448): a
   * skipped check cannot vouch for data, so cleanup always runs every data check, and reads no
   * `check.*` setting at all.
   */
  honourSkips: boolean;
  /** Read the worktree's initialized submodules (`git submodule status`). Only cleanup asks. */
  submodules: boolean;
  /** Look up the PR. Default true; false when cleanup's `--force` waives the merged-PR part. */
  lookupPr?: boolean;
  /** The keep list, already loaded and validated by the caller; read from the configuration when absent. */
  keepIgnored?: readonly string[];
}

export interface WorktreeAssessment {
  mainRoot: string;
  target: Target & { path: string };
  /** The PR lookup; null when it was skipped or not asked for. */
  pr: PrLookup | null;
  /** The base branch, or why there is none. */
  base: Lookup<string>;
  /** The live base tip `ls-remote` read; null when it was not read or could not be. */
  baseTip: string | null;
  checks: Check[];
  removable: Removable;
  /** Whether the local tip is on the live remote branch. Read only when `commits` could not run. */
  localOnRemote: boolean;
  /** The initialized submodules' paths; null when not read (`submodules: false`). */
  submodules: Lookup<string[]> | null;
}

/** The PR decides the base; without one (or with no PR looked up), origin's default branch does. */
async function baseFor(runner: Runner, pr: PrLookup | null): Promise<Lookup<string>> {
  if (pr?.kind === 'found') return { ok: true, value: pr.pr.baseRef };
  const fallback = await remoteDefaultBranch(runner);
  if (!fallback.ok) return fallback;
  if (fallback.value === null) return { ok: false, reason: 'no PR names a base, and origin does not name a default branch' };
  return { ok: true, value: fallback.value };
}

/** The live base and remote-branch tips, each made available locally. */
async function liveTips(runner: Runner, base: Lookup<string>, branch: string, needBase: boolean, needRemote: boolean): Promise<[Tip, Tip]> {
  const version = await gitVersion(runner);
  const [baseTip, remoteTip] = await available(
    runner,
    [
      needBase && base.ok ? await liveTip(runner, base.value) : { ok: true, value: null },
      needRemote ? await liveTip(runner, branch) : { ok: true, value: null },
    ],
    version,
  );
  return [baseTip, remoteTip];
}

function runnersFor(options: CommandOptions): { discovery: Runner; at: (mainRoot: string) => Runner } {
  const runnerOptions = { timeoutMs: options.timeoutMs, env: options.env, spawn: options.spawn };
  return {
    discovery: createRunner({ cwd: options.cwd, workspaceRoot: options.cwd, ...runnerOptions }),
    at: (mainRoot) => createRunner({ cwd: mainRoot, workspaceRoot: mainRoot, ...runnerOptions }),
  };
}

const NO_SKIPS: ReadonlySet<string> = new Set();

/**
 * The data checks for one worktree, read-only. Throws `CheckCommandError` (a `NoOriginError`
 * when there is no `origin`) for anything that prevents an answer.
 */
export async function assessWorktree(argument: TargetArgument, options: AssessOptions): Promise<WorktreeAssessment> {
  const runners = runnersFor(options);
  const roots = await resolveRoots(runners.discovery);
  const runner = runners.at(roots.mainRoot);
  const skips = options.honourSkips ? loadCheckSettings(roots.mainRoot).skip : NO_SKIPS;
  const skip = (id: string): boolean => skips.has(id);
  // A skipped check reads nothing of its own, its configuration included.
  const patterns = skip('ignored') ? [] : (options.keepIgnored ?? loadKeepIgnored(roots.mainRoot));
  await requireOrigin(runner);
  const target = await resolveTarget(runner, roots, argument);

  const pr = skip('pr') || options.lookupPr === false ? null : await lookupPr(runner, target.branch);
  const base = await baseFor(runner, pr);
  const needBase = !skip('commits');
  const [baseTip, remoteTip] = await liveTips(runner, base, target.branch, needBase, !skip('commits') || !skip('remote'));
  const facts: Facts = { runner, mainRoot: roots.mainRoot, target, pr, base, baseTip, remoteTip };

  const run = async (id: string, fn: () => Check | Promise<Check>): Promise<Check> => (skip(id) ? skipped(id) : fn());
  const checks = [
    await run('uncommitted', () => checkUncommitted(facts)),
    await run('commits', () => checkCommits(facts)),
    await run('remote', () => checkRemote(facts)),
    pr === null ? (skip('pr') ? skipped('pr') : off('pr', 'PR not looked up')) : checkPrState(pr, target.branch),
    await run('ignored', () => checkIgnored(facts, patterns)),
  ];
  const commitsNotRun = checks.some((c) => c.id === 'commits' && c.status === 'not-run');
  const localOnRemote = commitsNotRun ? await onRemote(facts) : false;
  return {
    mainRoot: roots.mainRoot,
    target,
    pr,
    base,
    baseTip: needBase && baseTip.ok ? baseTip.value : null,
    checks,
    removable: removability(checks, localOnRemote),
    localOnRemote,
    submodules: options.submodules ? await readSubmodules(facts) : null,
  };
}

export interface BranchAssessment {
  mainRoot: string;
  branch: string;
  tip: string;
  /** The PR lookup; null when not asked for (`lookupPr: false`). */
  pr: PrLookup | null;
  /** The `commits` check, run against the branch tip. */
  commits: Check;
  /** Part 2's commits condition: every commit is on a remote branch, or (the check could not run) the tip is on the live remote branch. */
  commitsSafe: boolean;
}

/**
 * The PR lookup and the `commits` check for a local branch whose worktree is gone (Spec 1448's
 * resume): the checks that read no worktree. Throws as `assessWorktree` does.
 */
export async function assessBranch(branch: string, tip: string, options: CommandOptions & { lookupPr?: boolean }): Promise<BranchAssessment> {
  if (!isRefName(branch)) throw new CheckCommandError(`branch ${JSON.stringify(branch)} cannot be passed to git`);
  if (!isFullSha(tip)) throw new CheckCommandError(`${JSON.stringify(tip)} is not a full commit SHA`);
  const runners = runnersFor(options);
  const roots = await resolveRoots(runners.discovery);
  const runner = runners.at(roots.mainRoot);
  await requireOrigin(runner);
  const pr = options.lookupPr === false ? null : await lookupPr(runner, branch);
  const base = await baseFor(runner, pr);
  const [baseTip, remoteTip] = await liveTips(runner, base, branch, true, true);
  const facts: Facts = { runner, mainRoot: roots.mainRoot, target: { path: null, builderId: null, branch, tip }, pr, base, baseTip, remoteTip };
  const commits = await checkCommits(facts);
  const commitsSafe = commits.status === 'ok' || (commits.status === 'not-run' && (await onRemote(facts)));
  return { mainRoot: roots.mainRoot, branch, tip, pr, commits, commitsSafe };
}

/** The data checks that read only the worktree itself. */
export interface LocalAssessment {
  uncommitted: Check;
  ignored: Check;
}

/**
 * The `uncommitted` and `ignored` checks for one worktree, read locally: no remote, no forge
 * (Spec 1448). `afx cleanup` re-reads them just before removal, once the builder's session is
 * stopped, through the same rules its evaluation used. Throws `CheckCommandError` when the
 * worktree cannot be resolved.
 */
export async function assessWorktreeLocal(worktree: string, options: CommandOptions & { keepIgnored: readonly string[] }): Promise<LocalAssessment> {
  const runners = runnersFor(options);
  const roots = await resolveRoots(runners.discovery);
  const runner = runners.at(roots.mainRoot);
  const target = await resolveTarget(runner, roots, { kind: 'path', path: worktree });
  const notRead: Tip = { ok: true, value: null };
  const facts: Facts = { runner, mainRoot: roots.mainRoot, target, pr: null, base: { ok: false, reason: 'not read' }, baseTip: notRead, remoteTip: notRead };
  return { uncommitted: await checkUncommitted(facts), ignored: await checkIgnored(facts, options.keepIgnored) };
}

/**
 * `git submodule status` lines: a prefix (` ` checked out, `+` at another commit, `U` conflicted,
 * `-` not initialized), the commit, the path, and an optional `(describe)`.
 */
export function parseSubmoduleStatus(output: string): Lookup<Array<{ path: string; initialized: boolean }>> {
  const entries: Array<{ path: string; initialized: boolean }> = [];
  for (const line of output.replace(/\r\n/g, '\n').split('\n')) {
    if (line === '') continue;
    const match = /^([ +U-])([0-9a-f]{40}|[0-9a-f]{64}) (.+?)(?: \(.*\))?$/.exec(line);
    if (!match) return { ok: false, reason: `unexpected git submodule status output ${JSON.stringify(line.slice(0, 80))}` };
    entries.push({ path: match[3], initialized: match[1] !== '-' });
  }
  return { ok: true, value: entries };
}

/** The worktree's initialized submodules: git refuses to remove a worktree holding one without `--force`. */
async function readSubmodules(facts: Facts): Promise<Lookup<string[]>> {
  const result = await gitIn(facts, ['--no-optional-locks', 'submodule', 'status']);
  if (result.exitCode !== 0) return { ok: false, reason: failureReason('submodule status', result, facts.runner.timeoutLabel) };
  const parsed = parseSubmoduleStatus(result.stdout);
  if (!parsed.ok) return parsed;
  return { ok: true, value: parsed.value.filter((s) => s.initialized).map((s) => s.path).sort() };
}

// =============================================================================
// The command
// =============================================================================

async function buildWorktreeReport(argument: TargetArgument, options: CommandOptions): Promise<WorktreeReport> {
  const assessment = await assessWorktree(argument, { ...options, honourSkips: true, submodules: false });
  const { target, base, checks } = assessment;
  return {
    schema: 1,
    command: 'worktree',
    verdict: verdictOf(checks),
    generatedAt: new Date().toISOString(),
    removable: assessment.removable,
    worktree: {
      path: target.path,
      builderId: target.builderId,
      branch: target.branch,
      baseRef: base.ok ? base.value : null,
      baseTip: assessment.baseTip,
    },
    checks,
  };
}

/** `codev check worktree <builder-id|path>`. Never throws: a failure that prevents a report is exit 2 with an `ErrorReport`. */
export async function checkWorktree(raw: string, options: CommandOptions): Promise<CommandResult<WorktreeReport>> {
  try {
    const report = await buildWorktreeReport(parseTargetArgument(raw, options.cwd), options);
    return { report, exitCode: exitCodeOf(report.verdict) };
  } catch (err) {
    return { report: errorReport('worktree', err), exitCode: 2 };
  }
}

// =============================================================================
// Human form
// =============================================================================

const VERDICT_WORDS: Record<Removable, (keep: number) => string> = {
  removable: () => 'REMOVABLE',
  'removable-after-keeping': (keep) => `REMOVABLE AFTER KEEPING ${plural(keep, 'file').toUpperCase()}`,
  'not-removable': () => 'NOT REMOVABLE',
};

/**
 * What a check needing attention means, in a few words for the verdict line. Keep-list files
 * are left out: the verdict word, or the data that blocks removal anyway, already says it.
 * Nested repositories and keep-list symlinks are named, as either alone makes the verdict NOT REMOVABLE.
 */
function reasonWords(c: Check): string | null {
  if (c.status === 'not-run') return `${defaultLabel(c.id)} not run`;
  const d = c.details;
  switch (c.id) {
    case 'uncommitted':
      return `${plural((d.files as unknown[]).length, 'uncommitted file')}`;
    case 'commits':
      return `${plural((d.unsafe as unknown[]).length, 'unpushed commit')}`;
    case 'ignored': {
      const nested = detailCount(c, 'nestedRepositories');
      const links = detailCount(c, 'links');
      const words = [...(nested > 0 ? [nestedRepositoryCount(nested)] : []), ...(links > 0 ? [plural(links, 'keep-list symlink')] : [])];
      return words.length > 0 ? words.join(', ') : null;
    }
    case 'pr':
      if (d.number === undefined) return 'no PR found';
      return d.state === 'OPEN' ? `PR #${String(d.number)} open: builder not finished` : `PR #${String(d.number)} ${String(d.state)}`;
    default:
      return defaultLabel(c.id);
  }
}

export function renderWorktreeHuman(report: WorktreeReport): string {
  const { worktree } = report;
  // A builder's worktree reads by its place under the main checkout; any other by its path.
  const where = worktree.builderId === null ? worktree.path : `.builders/${worktree.builderId}`;
  const name = worktree.builderId ?? worktree.path;
  const keep = report.checks.find((c) => c.id === 'ignored');
  const keepCount = Array.isArray(keep?.details.keep) ? keep.details.keep.length : 0;
  const reasons = report.checks
    .filter(needsAttention)
    .map(reasonWords)
    .filter((r): r is string => r !== null);
  const verdictLine = `${VERDICT_WORDS[report.removable](keepCount)}  ${name}${reasons.length > 0 ? ` — ${reasons.join(', ')}` : ''}`;
  // With `commits` skipped the base tip is never read, so there is nothing to say about it.
  const tipSkipped = report.checks.some((c) => c.id === 'commits' && c.status === 'skip');
  const base =
    worktree.baseRef === null
      ? 'base not read'
      : worktree.baseTip !== null
        ? `base ${worktree.baseRef} @ ${short(worktree.baseTip)} (origin, live)`
        : tipSkipped
          ? `base ${worktree.baseRef}`
          : `base ${worktree.baseRef} (live tip not read)`;
  return renderHuman({
    verdictLine,
    header: [`worktree  ${where}   branch ${worktree.branch}   ${base}`],
    sections: [{ checks: report.checks }],
  });
}
