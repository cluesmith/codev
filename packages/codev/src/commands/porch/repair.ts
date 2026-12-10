/**
 * `porch repair`: the records stranded before Spec 1229 (contract 9, S14).
 *
 * Before Spec 1229 porch wrote a project's last records after its PR merged, so they stayed on
 * the builder branch and the base's `status.yaml` stops short of the end. `planRepair` lists
 * every such record in a checkout: its PR, the forge's merged time, where its repair comes from
 * and the result proposed. It reads and fetches only. No file is written and no ref moves: the
 * objects of a remote branch it inspects are fetched with no refspec destination, no ref map and
 * no `FETCH_HEAD`.
 *
 * **Scope.** Every `codev/projects/<dir>/status.yaml` in the checkout whose phase is not
 * terminal. Its PR is the file's (`mergePrOnRecord`). Failing that, it is the one merged PR whose
 * head branch is `builder/<protocol>-<n>` or starts with `builder/<protocol>-<n>-`: first from one
 * `recently-merged` list, then, for a provider whose PRs live on GitHub, one `pr-search` per
 * project still unmatched. Each PR is confirmed with one `pr-view`.
 *
 * **Left alone, with the reason:** an open or closed-unmerged PR, no PR found, several
 * candidates, a failed read, a PR that merged before the file reached its merge phase (a
 * checkpoint PR, not the project's last), a record porch cannot read, and a project with a live
 * worktree (its builder may still be working): a worktree with the PR's head branch checked out,
 * or a builder worktree whose path names the project.
 *
 * **The repaired file.** (1) The newest record on any remote's copy of the PR's head branch (a
 * remote-tracking ref, or the remote's live tip) whose commit descends from the merged head and
 * whose file differs from the one the PR carried. It must parse, name the same id and protocol,
 * be at no earlier phase than the base's copy, and the base's copy must be one of the branch's
 * own (the PR's, or one written on the branch since): a copy changed on the base after the merge
 * is left for a human, since writing over it would drop that change. A finished record is
 * restored byte for byte. An unfinished one is restored byte for byte when it holds an open ask
 * (by `porch pending`'s rule), which then shows as waiting; with no open ask it is finished:
 * `phase: verified` and `context.repair` naming its commit, plus `verify_skip_reason: not
 * requested` when it sat in `verify` never asked (ruling main, 2026-12-10: a change from the
 * spec's "restored byte for byte", listed for the owner at the PR gate). (2) Only when the branch
 * recorded nothing after the merge: the base's copy with `phase: verified` and `context.repair`
 * naming the PR, its merge time, and that no later record was found. Gates, approvals and
 * `verify_skip_reason` are never changed, so no human decision is invented or skipped.
 *
 * **Two guards on a terminal record (ruling main, 2026-12-10).** A pr gate naming no PR is taken
 * as decided by the project's PR only when that PR was tied as the one merged PR from the
 * project's branch; tied by a search alone, the gate stays open. And a project with a `verify`
 * phase whose record decides nothing about verify is written terminal (finished or synthesised)
 * only when its PR merged `VERIFY_UNDER_WAY_DAYS` or more before the run; a younger one is left
 * alone, since under the earlier flow its verify ran after the merge and may still be under way.
 *
 * **`--apply`** (`applyRepair`) commits the files on the current branch, which a human cut fresh
 * from the base, pushes it, and prints the `pr-create` command. The PR body carries one line per record; the commit message
 * carries the full listing.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import * as yaml from 'js-yaml';
import chalk from 'chalk';
import { stripLeadingZeros } from '@cluesmith/codev-sdk/agent-names';
import type { ProjectState, Protocol } from './types.js';
import {
  isStalePendingGate, isTerminalPhase, loadProtocol, mergeDecidingGate, mergeDecidingPhaseIndex, mergePhaseReached, mergePrOnRecord,
} from './protocol.js';
import { PROJECTS_DIR, STATE_YAML_OPTIONS } from './state.js';
import { executeForgeCommandDetailed, forgeEnvForPrintedCommand, getForgeCommand, isHybridProvider, loadForgeConfig, type ForgeConfig } from '../../lib/forge.js';
import { isRateLimitError } from '../../lib/forge-rate-limit.js';
import { gateEnded, gatePrNumber, normalizePrState, type PrState } from '../../lib/pr-state.js';
import { readPrView, type PrView } from '../../lib/pr-state-read.js';
import { porchRealIoEnabled } from '../../lib/real-io.js';
import { shellWord } from '../../lib/shell-quote.js';
import { resolveWriteTarget, type WriteTarget, type WriteTargetResult } from './git-target.js';
import { detectProjectIdFromCwd } from '../../lib/worktree-project-id.js';
import { VERIFY_NOT_REQUESTED, VERIFY_PHASE, verifyAsked, verifyGate } from './verify-outcome.js';

/** Bound on each `pr-view` read. */
export const REPAIR_PR_VIEW_TIMEOUT_MS = 10_000;
/** `pr-view` reads in flight at once. */
export const REPAIR_PR_VIEW_CONCURRENCY = 4;
/** Bound on each `pr-search` (they run one at a time: GitHub's search API allows about 30 a minute). */
export const REPAIR_PR_SEARCH_TIMEOUT_MS = 10_000;
/** Bound on the one `recently-merged` list (up to 1,000 PRs). */
const MERGED_LIST_TIMEOUT_MS = 60_000;
const MERGED_LIST_MAX_BUFFER = 64 * 1024 * 1024;
/** Bound on a git command that talks to a remote (`ls-remote`, `fetch`). */
const GIT_REMOTE_TIMEOUT_MS = 60_000;
/**
 * How long ago a project with a `verify` phase must have merged before the repair writes it a
 * terminal record that decides nothing about its verify (finished or synthesised, its
 * `verify-approval` neither approved nor skipped). Under the flow before Spec 1229 a SPIR/ASPIR
 * project verified AFTER its merge, so a recent merge with no verify decision may be a verify
 * still under way, with the human's answer not yet given (ruling main, 2026-12-10).
 */
export const VERIFY_UNDER_WAY_DAYS = 14;
const DAY_MS = 86_400_000;

/** Where the project's PR came from. */
export type PrSource = 'the file' | 'recently-merged' | 'pr-search';

export type RepairOutcome =
  | {
    kind: 'restore';
    /** The refs that hold the record, e.g. `origin/builder/aspir-1210`. */
    source: string;
    commit: string;
    /** The commit's committer date. */
    committedAt: string;
    /** The restored record's phase. */
    phase: string;
    /** Asks the restored record still holds open, by `porch pending`'s rule; they show as waiting. */
    stillWaiting: string[];
    /** The file's new bytes, exactly as on the branch. */
    content: Buffer;
  }
  | {
    kind: 'finish';
    /** Where the newest branch record was found, e.g. `builder/spir-723 on origin`. */
    source: string;
    commit: string;
    committedAt: string;
    /** The branch record's phase, before it was finished. */
    fromPhase: string;
    /** It sat in `verify` with `verify-approval` never asked: the skip is recorded as `not requested`. */
    verifyNotRequested: boolean;
    /** The `context.repair` line. */
    repairLine: string;
    /** The file's new bytes: the branch record with `phase: verified` and `context.repair`. */
    content: Buffer;
  }
  | {
    kind: 'synthesise';
    /** The `context.repair` line. */
    repairLine: string;
    /** The file's new bytes: the base's copy with `phase` and `context.repair` set. */
    content: Buffer;
  }
  | { kind: 'left alone'; reason: string };

export interface RepairEntry {
  /** The project's directory under `codev/projects/`. */
  dir: string;
  /** `codev/projects/<dir>/status.yaml`, relative to the checkout. */
  file: string;
  /** From the base's copy; null when it could not be read. */
  id: string | null;
  protocol: string | null;
  phase: string | null;
  /** The PR the project is tied to; null when none was. `mergedAt` once the forge said merged. */
  pr: { number: number; from: PrSource; mergedAt?: string } | null;
  outcome: RepairOutcome;
}

/** The forge calls actually made. */
export interface RepairForgeCalls {
  recentlyMerged: number;
  prView: number;
  prSearch: number;
  /** Searches not made because an earlier one was refused for the rate limit. */
  prSearchSkipped: number;
}

export interface RepairPlan {
  /** The checkout's top level. */
  checkout: string;
  /** Records read under `codev/projects/`. */
  scanned: number;
  /** Of those, records already terminal (`verified`, `complete`). */
  terminal: number;
  /** One entry per record that is not terminal, in directory order. */
  entries: RepairEntry[];
  forgeCalls: RepairForgeCalls;
  gitCalls: { lsRemote: number; fetch: number };
  /**
   * Remotes whose branches could not be listed, with git's answer. A merged project whose
   * branch such a remote might hold is left alone: its copy could hold the newest record.
   */
  unreadableRemotes: Array<{ remote: string; reason: string }>;
}

// ============================================================================
// Records
// ============================================================================

type ParsedRecord =
  | { ok: true; record: ProjectState; id: string; protocol: string; phase: string }
  | { ok: false; reason: string };

function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A status.yaml's bytes as a record porch can reason about, or why not. */
function parseRecord(raw: Buffer): ParsedRecord {
  let data: unknown;
  try {
    data = yaml.load(raw.toString('utf-8'));
  } catch (err) {
    return { ok: false, reason: `does not parse: ${firstLine(err instanceof Error ? err.message : String(err))}` };
  }
  if (!isMapping(data)) return { ok: false, reason: 'is not a YAML mapping' };
  const id = typeof data.id === 'string' || typeof data.id === 'number' ? String(data.id) : '';
  const protocol = typeof data.protocol === 'string' ? data.protocol : '';
  const phase = typeof data.phase === 'string' ? data.phase : '';
  if (!id || !protocol || !phase) return { ok: false, reason: 'lacks an id, a protocol or a phase' };
  if (data.gates !== undefined && data.gates !== null && !isMapping(data.gates)) return { ok: false, reason: 'has gates that are not a mapping' };
  if (data.pr_history !== undefined && data.pr_history !== null && !Array.isArray(data.pr_history)) {
    return { ok: false, reason: 'has a pr_history that is not a list' };
  }
  if (data.context !== undefined && data.context !== null && !isMapping(data.context)) return { ok: false, reason: 'has a context that is not a mapping' };
  return { ok: true, record: data as unknown as ProjectState, id, protocol, phase };
}

/** A phase's place in the protocol's order, `verified` and `complete` last; null for a phase it does not list. */
function phaseRank(protocol: Protocol, phase: string): number | null {
  if (isTerminalPhase(phase)) return protocol.phases.length;
  const index = protocol.phases.findIndex((ph) => ph.id === phase);
  return index === -1 ? null : index;
}

/** The builder branch `afx spawn` cut for the project: `builder/<protocol>-<n>`. */
export function builderBranchStem(protocol: string, id: string): string {
  const prefix = `${protocol.toLowerCase()}-`;
  const n = id.toLowerCase().startsWith(prefix) ? id.slice(prefix.length) : id;
  return `builder/${protocol}-${stripLeadingZeros(n)}`;
}

/** Whether a PR's head branch is the project's: the stem itself, or the stem and a `-` suffix. */
export function isProjectBranch(headRefName: string, stem: string): boolean {
  return headRefName === stem || headRefName.startsWith(`${stem}-`);
}

/** A project id compared by key: case and a number's leading zeros ignored. */
function idKey(id: string): string {
  return id.toLowerCase().replace(/(^|-)0+(?=\d)/g, '$1');
}

function short(sha: string): string {
  return sha.slice(0, 10);
}

// ============================================================================
// Git
// ============================================================================

interface GitRun {
  code: number;
  stdout: Buffer;
  stderr: string;
}

function runGit(cwd: string, args: string[], timeoutMs = 0): Promise<GitRun> {
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd,
      encoding: 'buffer',
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs,
      // A credential prompt could never be answered here: fail instead of hanging (#1919).
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }, (err, stdout, stderr) => {
      const stderrText = Buffer.isBuffer(stderr) ? stderr.toString('utf-8') : String(stderr ?? '');
      const out = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ''));
      if (!err) {
        resolve({ code: 0, stdout: out, stderr: stderrText });
        return;
      }
      const e = err as { code?: unknown; killed?: boolean; message?: string };
      if (e.killed) {
        reject(new Error(`git ${args.join(' ')} timed out after ${Math.round(timeoutMs / 1000)}s`));
        return;
      }
      if (typeof e.code === 'number') {
        resolve({ code: e.code, stdout: out, stderr: stderrText });
        return;
      }
      reject(new Error(`porch could not run git ${args.join(' ')} in ${cwd}: ${e.message ?? String(err)}`));
    });
  });
}

function gitFailure(args: string[], result: GitRun): Error {
  const detail = firstLine(result.stderr) || firstLine(result.stdout.toString('utf-8')) || '(no output)';
  return new Error(`git ${args.join(' ')} exited ${result.code}: ${detail}`);
}

async function gitText(cwd: string, args: string[], timeoutMs = 0): Promise<string> {
  const result = await runGit(cwd, args, timeoutMs);
  if (result.code !== 0) throw gitFailure(args, result);
  return result.stdout.toString('utf-8');
}

interface Worktree {
  path: string;
  /** `refs/heads/<b>`, or null for a detached HEAD. */
  branch: string | null;
}

/** Git reads for one run: each list read once, each remote listed once, every call counted. */
class GitReader {
  readonly calls = { lsRemote: 0, fetch: 0 };
  /** Remotes `ls-remote` could not list, with the error. */
  readonly unreadable = new Map<string, string>();
  private remotes: Promise<string[]> | null = null;
  private trackingRefs: Promise<Map<string, string>> | null = null;
  private readonly liveTips = new Map<string, Promise<Map<string, string> | Error>>();
  private worktreeList: Promise<Worktree[]> | null = null;

  constructor(private readonly checkout: string) {}

  remoteNames(): Promise<string[]> {
    this.remotes ??= gitText(this.checkout, ['remote']).then((out) => out.split('\n').map((l) => l.trim()).filter(Boolean));
    return this.remotes;
  }

  /** The commit a remote-tracking ref points at, if the ref exists. */
  async trackingRef(ref: string): Promise<string | undefined> {
    this.trackingRefs ??= gitText(this.checkout, ['for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/remotes/']).then((out) => {
      const refs = new Map<string, string>();
      for (const line of out.split('\n')) {
        const [name, sha] = line.split('\0');
        if (name && sha) refs.set(name, sha);
      }
      return refs;
    });
    return (await this.trackingRefs).get(ref);
  }

  /** A remote's live branch tips (`refs/heads/<b>` → commit), or the error that stopped the read. */
  remoteTips(remote: string): Promise<Map<string, string> | Error> {
    let tips = this.liveTips.get(remote);
    if (!tips) {
      this.calls.lsRemote++;
      tips = gitText(this.checkout, ['ls-remote', '--heads', remote], GIT_REMOTE_TIMEOUT_MS).then(
        (out) => {
          const heads = new Map<string, string>();
          for (const line of out.split('\n')) {
            const [sha, ref] = line.trim().split(/\s+/);
            if (sha && ref) heads.set(ref, sha);
          }
          return heads;
        },
        (err: unknown) => {
          const error = err instanceof Error ? err : new Error(String(err));
          this.unreadable.set(remote, firstLine(error.message));
          return error;
        },
      );
      this.liveTips.set(remote, tips);
    }
    return tips;
  }

  /** Whether the object is in the repository as a commit. */
  async hasCommit(sha: string): Promise<boolean> {
    const args = ['cat-file', '-e', `${sha}^{commit}`];
    const result = await runGit(this.checkout, args);
    return result.code === 0;
  }

  /**
   * Fetch a remote branch's objects, moving no ref: no destination in the refspec, an empty ref
   * map (so the configured fetch refspecs update nothing), no `FETCH_HEAD`, no maintenance.
   */
  async fetchObjects(remote: string, branch: string): Promise<void> {
    this.calls.fetch++;
    await gitText(this.checkout, [
      'fetch', '--quiet', '--refmap=', '--no-write-fetch-head', '--no-auto-maintenance', '--no-recurse-submodules',
      remote, `refs/heads/${branch}`,
    ], GIT_REMOTE_TIMEOUT_MS);
  }

  /** Whether `ancestor` is `commit` or one of its ancestors. */
  async isAncestor(ancestor: string, commit: string): Promise<boolean> {
    const args = ['merge-base', '--is-ancestor', ancestor, commit];
    const result = await runGit(this.checkout, args);
    if (result.code === 0) return true;
    if (result.code === 1) return false;
    throw gitFailure(args, result);
  }

  async committerDate(sha: string): Promise<{ epoch: number; iso: string }> {
    const [epoch, iso] = (await gitText(this.checkout, ['show', '-s', '--format=%ct%n%cI', sha])).trim().split('\n');
    return { epoch: Number(epoch), iso };
  }

  /** The file's bytes at `sha`, or null when the commit has no such file. */
  async blob(sha: string, file: string): Promise<Buffer | null> {
    const exists = await runGit(this.checkout, ['rev-parse', '--verify', '-q', `${sha}:${file}`]);
    if (exists.code !== 0) return null;
    const args = ['cat-file', 'blob', `${sha}:${file}`];
    const result = await runGit(this.checkout, args);
    if (result.code !== 0) throw gitFailure(args, result);
    return result.stdout;
  }

  /** The commits after `from` up to `to` that change `file`, newest first. */
  async commitsTouching(from: string, to: string, file: string): Promise<string[]> {
    const out = await gitText(this.checkout, ['rev-list', to, `^${from}`, '--', file]);
    return out.split('\n').map((line) => line.trim()).filter(Boolean);
  }

  /** The repository's worktrees, a prunable one (its directory gone) left out. */
  worktrees(): Promise<Worktree[]> {
    this.worktreeList ??= gitText(this.checkout, ['worktree', 'list', '--porcelain', '-z']).then((out) => {
      const list: Worktree[] = [];
      let current: (Worktree & { prunable: boolean }) | null = null;
      for (const field of out.split('\0')) {
        if (field.startsWith('worktree ')) {
          if (current && !current.prunable) list.push(current);
          current = { path: field.slice('worktree '.length), branch: null, prunable: false };
        } else if (current && field.startsWith('branch ')) {
          current.branch = field.slice('branch '.length);
        } else if (current && (field === 'prunable' || field.startsWith('prunable '))) {
          current.prunable = true;
        }
      }
      if (current && !current.prunable) list.push(current);
      return list.map(({ path: p, branch }) => ({ path: p, branch }));
    });
    return this.worktreeList;
  }
}

// ============================================================================
// Forge
// ============================================================================

interface MergedListItem {
  number: number;
  headRefName: string;
}

type MergedList = { ok: true; items: MergedListItem[] } | { ok: false; reason: string };

function forgeErrorReason(error: { stderr: string; message: string; timedOut: boolean }, timeoutMs: number): string {
  if (error.timedOut) return `timed out after ${Math.round(timeoutMs / 1000)}s`;
  if (isRateLimitError(`${error.stderr}\n${error.message}`)) return 'rate-limited';
  return firstLine(error.stderr) || firstLine(error.message) || 'failed';
}

/** One `recently-merged` list with no since-date, every item checked for a number and head branch. */
async function readMergedList(checkout: string, config: ForgeConfig | null, calls: RepairForgeCalls): Promise<MergedList> {
  if (getForgeCommand('recently-merged', config) === null) return { ok: false, reason: 'recently-merged is disabled' };
  calls.recentlyMerged++;
  const result = await executeForgeCommandDetailed('recently-merged', { CODEV_SINCE_DATE: '' }, {
    cwd: checkout,
    workspaceRoot: checkout,
    forgeConfig: config,
    timeoutMs: MERGED_LIST_TIMEOUT_MS,
    maxBuffer: MERGED_LIST_MAX_BUFFER,
  });
  if (result.error) return { ok: false, reason: `recently-merged: ${forgeErrorReason(result.error, MERGED_LIST_TIMEOUT_MS)}` };
  if (!Array.isArray(result.data)) return { ok: false, reason: 'recently-merged returned something other than a JSON list' };
  const items: MergedListItem[] = [];
  for (const item of result.data as unknown[]) {
    if (!isMapping(item) || !Number.isInteger(item.number) || (item.number as number) <= 0 || typeof item.headRefName !== 'string') {
      // A match cannot be called the only one when an item's branch cannot be read.
      return { ok: false, reason: 'recently-merged returned an item without a PR number and head branch' };
    }
    items.push({ number: item.number as number, headRefName: item.headRefName });
  }
  return { ok: true, items };
}

/** Whether `pr-search` can ask by head branch (`head:<b>` is GitHub's search syntax). */
function prSearchByHead(config: ForgeConfig | null): { ok: true } | { ok: false; why: string } {
  const provider = (config?.provider ?? 'github').toLowerCase();
  // Hybrid providers (Linear, Jira) keep their PRs on GitHub.
  if (provider !== 'github' && !isHybridProvider(provider)) return { ok: false, why: `cannot search by head branch on ${provider}` };
  if (getForgeCommand('pr-search', config) === null) return { ok: false, why: 'is disabled' };
  return { ok: true };
}

type SearchAnswer =
  | { kind: 'one'; number: number }
  | { kind: 'left alone'; reason: string };

async function searchMergedPr(checkout: string, config: ForgeConfig | null, stem: string): Promise<SearchAnswer & { rateLimited?: boolean }> {
  const result = await executeForgeCommandDetailed('pr-search', { CODEV_SEARCH_QUERY: `head:${stem}` }, {
    cwd: checkout,
    workspaceRoot: checkout,
    forgeConfig: config,
    timeoutMs: REPAIR_PR_SEARCH_TIMEOUT_MS,
  });
  if (result.error) {
    const reason = forgeErrorReason(result.error, REPAIR_PR_SEARCH_TIMEOUT_MS);
    return { kind: 'left alone', reason: `forge read failure (pr-search: ${reason})`, rateLimited: reason === 'rate-limited' };
  }
  if (!Array.isArray(result.data)) return { kind: 'left alone', reason: 'forge read failure (pr-search returned something other than a JSON list)' };
  const matching: Array<{ number: number; state: string }> = [];
  for (const item of result.data as unknown[]) {
    if (!isMapping(item) || !Number.isInteger(item.number) || typeof item.headRefName !== 'string') {
      return { kind: 'left alone', reason: 'forge read failure (pr-search returned an item without a PR number and head branch)' };
    }
    if (!isProjectBranch(item.headRefName, stem)) continue;
    if (typeof item.state !== 'string' || item.state === '') {
      return { kind: 'left alone', reason: `forge read failure (pr-search returned PR #${item.number} with no state)` };
    }
    matching.push({ number: item.number as number, state: normalizePrState(item.state, null) });
  }
  const merged = [...new Set(matching.filter((m) => m.state === 'MERGED').map((m) => m.number))];
  if (merged.length === 1) return { kind: 'one', number: merged[0] };
  if (merged.length > 1) return { kind: 'left alone', reason: `several merged PRs from ${stem}: ${merged.map((n) => `#${n}`).join(', ')}` };
  const others = matching.map((m) => `#${m.number} ${m.state.toLowerCase()}`);
  return { kind: 'left alone', reason: `no merged PR found from ${stem}${others.length ? ` (pr-search found ${others.join(', ')})` : ''}` };
}

// ============================================================================
// The plan
// ============================================================================

interface Work {
  entry: Omit<RepairEntry, 'outcome'>;
  outcome?: RepairOutcome;
  raw: Buffer;
  record: ProjectState;
  protocol: Protocol;
  stem: string;
  view?: PrView;
}

function leaveAlone(work: Work, reason: string): void {
  work.outcome = { kind: 'left alone', reason };
}

async function eachInPool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker));
}

type BranchRecord =
  | {
    kind: 'record';
    source: string;
    commit: string;
    committedAt: string;
    content: Buffer;
    parsed: Extract<ParsedRecord, { ok: true }>;
    /** The base's copy is already this record. */
    baseHolds: boolean;
  }
  | { kind: 'none' }
  | { kind: 'left alone'; reason: string };

/** Where a commit was seen: for each remote, as its tracking ref, its live tip, or both. */
type Sightings = Map<string, { tracking: boolean; live: boolean }>;

/** `builder/x on origin, fork`; a remote that holds the commit only in its tracking ref says so. */
function sourceLabel(headRefName: string, sightings: Sightings): string {
  const remotes = [...sightings].map(([remote, seen]) => (seen.live ? remote : `${remote} (tracking ref only)`));
  return `${headRefName} on ${remotes.join(', ')}`;
}

/**
 * The newest record for `work` on any remote's copy of `headRefName` whose commit descends from
 * the merged head, checked; `none` when the branch recorded nothing after the merge (no copy
 * descends from the merged head, or the newest one holds the file as the PR carried it).
 *
 * The base's copy must be one of the branch's own: the PR's, the newest record, or one written on
 * the branch between them. Any other copy was changed on the base after the merge (by hand, or by
 * an earlier repair), and writing the branch's record over it would drop that change.
 */
async function findBranchRecord(git: GitReader, work: Work, headRefName: string, mergedHead: string): Promise<BranchRecord> {
  const candidates = new Map<string, Sightings>();
  const see = (sha: string, remote: string, how: 'tracking' | 'live'): void => {
    const sightings: Sightings = candidates.get(sha) ?? new Map();
    const seen = sightings.get(remote) ?? { tracking: false, live: false };
    seen[how] = true;
    sightings.set(remote, seen);
    candidates.set(sha, sightings);
  };
  for (const remote of await git.remoteNames()) {
    const tracking = await git.trackingRef(`refs/remotes/${remote}/${headRefName}`);
    if (tracking) see(tracking, remote, 'tracking');
    const tips = await git.remoteTips(remote);
    if (tips instanceof Error) {
      // Its copy of the branch could hold the newest record: unread, nothing can be called newest.
      return { kind: 'left alone', reason: `remote ${remote} could not be read; its copy of ${headRefName} may hold a later record` };
    }
    const live = tips.get(`refs/heads/${headRefName}`);
    if (live) {
      if (!(await git.hasCommit(live))) {
        await git.fetchObjects(remote, headRefName);
        if (!(await git.hasCommit(live))) {
          return { kind: 'left alone', reason: `${headRefName} on ${remote} moved while it was read (${short(live)} not fetched)` };
        }
      }
      see(live, remote, 'live');
    }
  }

  // In a full clone every ancestor of a present commit is present: a merged head the repository
  // lacks is an ancestor of none of the candidates.
  if (candidates.size === 0 || !(await git.hasCommit(mergedHead))) return { kind: 'none' };

  const descendants: Array<{ sha: string; source: string; epoch: number; iso: string }> = [];
  for (const [sha, sightings] of candidates) {
    if (!(await git.isAncestor(mergedHead, sha))) continue;
    const date = await git.committerDate(sha);
    descendants.push({ sha, source: sourceLabel(headRefName, sightings), ...date });
  }
  if (descendants.length === 0) return { kind: 'none' };
  descendants.sort((a, b) => b.epoch - a.epoch || a.source.localeCompare(b.source));
  const newest = descendants[0];
  const at = `${newest.source} @ ${short(newest.sha)}`;
  const file = work.entry.file;

  const content = await git.blob(newest.sha, file);
  if (content === null) return { kind: 'left alone', reason: `the newest branch record (${at}) has no ${file}` };
  // The branch's newest copy is the one the PR carried: nothing was recorded after the merge.
  const atMerge = await git.blob(mergedHead, file);
  if (atMerge !== null && content.equals(atMerge)) return { kind: 'none' };

  const baseHolds = content.equals(work.raw);
  if (!baseHolds && !(atMerge !== null && work.raw.equals(atMerge))) {
    let onBranch = false;
    for (const sha of await git.commitsTouching(mergedHead, newest.sha, file)) {
      const copy = await git.blob(sha, file);
      if (copy !== null && copy.equals(work.raw)) {
        onBranch = true;
        break;
      }
    }
    if (!onBranch) {
      return {
        kind: 'left alone',
        reason: `the base's copy was changed after the merge and is none of the branch's records: writing ${at} would drop that change, so which stands is for a human`,
      };
    }
  }

  const parsed = parseRecord(content);
  if (!parsed.ok) return { kind: 'left alone', reason: `the branch record ${at} ${parsed.reason}` };
  if (parsed.id !== work.entry.id) return { kind: 'left alone', reason: `the branch record ${at} names id ${parsed.id}, not ${work.entry.id}` };
  if (parsed.protocol !== work.entry.protocol) {
    return { kind: 'left alone', reason: `the branch record ${at} names protocol ${parsed.protocol}, not ${work.entry.protocol}` };
  }
  const rank = phaseRank(work.protocol, parsed.phase);
  if (rank === null) return { kind: 'left alone', reason: `the branch record ${at} is at ${parsed.phase}, not a ${work.entry.protocol} phase` };
  if (rank < (phaseRank(work.protocol, work.entry.phase as string) ?? Infinity)) {
    return { kind: 'left alone', reason: `the branch record ${at} is at ${parsed.phase}, earlier than the base's ${work.entry.phase}` };
  }
  return { kind: 'record', source: newest.source, commit: newest.sha, committedAt: newest.iso, content, parsed, baseHolds };
}

/**
 * The asks a record still holds, by `porch pending`'s own rule: a gate pending and requested is
 * open unless the file ends it (`isStalePendingGate`) or its PR does (`gateEnded`, the project's
 * merged PR being the one PR read). An ask the architect recorded for verify (`verify --ask`) and
 * not yet decided is open too. A gate with a status porch never writes, or tied to another PR,
 * cannot be classified here.
 *
 * The merge-deciding gate with no PR on record (the case `porch pending` lists as "porch repair
 * checks it") is decided by the project's PR only when the repair tied that PR by exactly one
 * merged PR from the project's own branch (`recently-merged`); tied any other way (a search
 * alone), it stays open and says why (ruling main, 2026-12-10).
 */
function classifyAsks(
  record: ProjectState,
  protocol: Protocol,
  pr: { number: number; from: PrSource },
  prState: PrState,
): { open: string[]; unclassified: string[] } {
  const prNumber = pr.number;
  const mergeGate = mergeDecidingGate(protocol);
  const open: string[] = [];
  const unclassified: string[] = [];
  for (const [name, gate] of Object.entries((record.gates ?? {}) as Record<string, unknown>)) {
    if (!isMapping(gate) || (gate.status !== 'pending' && gate.status !== 'approved')) {
      unclassified.push(`gate ${name} (status ${isMapping(gate) ? String(gate.status) : 'missing'})`);
      continue;
    }
    if (gate.status === 'approved' || !gate.requested_at) continue;
    if (isStalePendingGate(record, name, protocol)) continue;
    const requestedAt = typeof gate.requested_at === 'string' ? gate.requested_at : undefined;
    let gatePr = gatePrNumber(name, gate as { pr?: number }, record.pr_history);
    if (gatePr === null && name === mergeGate) {
      if (pr.from === 'recently-merged') gatePr = prNumber;
      else {
        open.push(`${name} (no PR on record; PR #${prNumber} is tied to the project by ${pr.from}, not by one merged PR from its branch)`);
        continue;
      }
    }
    if (gatePr === null) open.push(name);
    else if (gatePr !== prNumber) unclassified.push(`gate ${name} (tied to PR #${gatePr}, which was not read)`);
    else if (!gateEnded(name, requestedAt, prState)) open.push(name);
  }
  const verify = verifyGate(protocol);
  if (verify && record.context?.verify_ask_reason && record.gates?.[verify]?.status !== 'approved' && !open.includes(verify)) {
    open.push(verify);
  }
  return { open, unclassified };
}

/**
 * The newest branch record, finished: `phase: verified` and `context.repair` naming its source;
 * every gate, approval and skip reason as found. A record in `verify` whose `verify-approval` was
 * never asked gets the outcome `porch done` records for that case (`verify_skip_reason: not
 * requested`), so a repaired project reads as a new one does.
 */
function finish(w: Work, found: Extract<BranchRecord, { kind: 'record' }>, prNumber: number, mergedAt: string): RepairOutcome {
  const record = yaml.load(found.content.toString('utf-8')) as Record<string, unknown>;
  const context = { ...((record.context as Record<string, unknown> | null | undefined) ?? {}) };
  const verifyNotRequested = found.parsed.phase === VERIFY_PHASE
    && verifyGate(w.protocol) !== null
    && !verifyAsked(found.parsed.record, w.protocol)
    && context.verify_skip_reason === undefined;
  if (verifyNotRequested) context.verify_skip_reason = VERIFY_NOT_REQUESTED;
  const repairLine = `PR #${prNumber} merged ${mergedAt}; finished from the newest branch record ${short(found.commit)} ` +
    `(at ${found.parsed.phase}, no open ask)` +
    (verifyNotRequested ? `; verify-approval never asked, recorded as ${VERIFY_NOT_REQUESTED}` : '') +
    ' (porch repair)';
  context.repair = repairLine;
  record.phase = 'verified';
  record.context = context;
  return {
    kind: 'finish',
    source: found.source,
    commit: found.commit,
    committedAt: found.committedAt,
    fromPhase: found.parsed.phase,
    verifyNotRequested,
    repairLine,
    content: Buffer.from(yaml.dump(record, STATE_YAML_OPTIONS), 'utf-8'),
  };
}

/**
 * What the newest branch record becomes. A finished record is restored byte for byte. An
 * unfinished one holding an open ask is restored as it is, and waits (unless the base already
 * holds it: then there is nothing to write). One holding no open ask is finished. One holding an
 * ask porch cannot classify is left alone.
 */
function branchOutcome(
  w: Work,
  found: Extract<BranchRecord, { kind: 'record' }>,
  pr: { number: number; from: PrSource },
  prState: Extract<PrState, { state: 'merged' }>,
  now: number,
): RepairOutcome {
  const prNumber = pr.number;
  const at = `${found.source} @ ${short(found.commit)}`;
  const restore = (stillWaiting: string[]): RepairOutcome => ({
    kind: 'restore',
    source: found.source,
    commit: found.commit,
    committedAt: found.committedAt,
    phase: found.parsed.phase,
    stillWaiting,
    content: found.content,
  });
  if (isTerminalPhase(found.parsed.phase)) return restore([]);
  const asks = classifyAsks(found.parsed.record, w.protocol, pr, prState);
  if (asks.unclassified.length > 0) {
    return { kind: 'left alone', reason: `the branch record ${at} holds what porch cannot classify as an open ask or not: ${asks.unclassified.join(', ')}` };
  }
  if (asks.open.length > 0) {
    if (found.baseHolds) {
      return { kind: 'left alone', reason: `the base already holds the newest branch record (${at}), which waits on ${asks.open.join(', ')}` };
    }
    return restore(asks.open);
  }
  const underWay = verifyMayBeUnderWay(w.protocol, found.parsed.record, prNumber, prState.mergedAt, now);
  if (underWay) return { kind: 'left alone', reason: underWay };
  return finish(w, found, prNumber, prState.mergedAt);
}

/**
 * Why a terminal record may not be written yet: the protocol has a `verify` phase, the record
 * decides nothing about it (its gate not approved, no skip reason), and the PR merged less than
 * `VERIFY_UNDER_WAY_DAYS` before the run. Null when it may be written.
 */
function verifyMayBeUnderWay(protocol: Protocol, record: ProjectState, prNumber: number, mergedAt: string, now: number): string | null {
  const gate = verifyGate(protocol);
  if (!gate) return null;
  if (record.gates?.[gate]?.status === 'approved' || record.context?.verify_skip_reason !== undefined) return null;
  const merged = Date.parse(mergedAt);
  if (!Number.isFinite(merged)) {
    return `PR #${prNumber}'s merge time (${mergedAt}) could not be read, so whether its verify may be under way cannot be told`;
  }
  const days = Math.floor((now - merged) / DAY_MS);
  if (days >= VERIFY_UNDER_WAY_DAYS) return null;
  return `PR #${prNumber} merged ${plural(days, 'day')} ago under the earlier flow; its verify may be under way: ` +
    'finish it with porch, or run the repair again later';
}

/** The base's copy, terminal: `phase: verified` and `context.repair`; nothing else changes. */
function synthesise(work: Work, prNumber: number, mergedAt: string): RepairOutcome {
  const record = yaml.load(work.raw.toString('utf-8')) as Record<string, unknown>;
  const repairLine = `PR #${prNumber} merged ${mergedAt}; no later record found (porch repair)`;
  record.phase = 'verified';
  record.context = { ...((record.context as Record<string, unknown> | null | undefined) ?? {}), repair: repairLine };
  return { kind: 'synthesise', repairLine, content: Buffer.from(yaml.dump(record, STATE_YAML_OPTIONS), 'utf-8') };
}

/**
 * List every record in the checkout that is not terminal, with its PR and its repair. Reads and
 * fetches only: nothing is written and no ref moves.
 */
export async function planRepair(workspaceRoot: string): Promise<RepairPlan> {
  if (!porchRealIoEnabled()) {
    throw new Error('porch repair reads git and the forge, which are off under test without CODEV_PORCH_TEST_REAL_IO=1');
  }
  const checkout = (await gitText(workspaceRoot, ['rev-parse', '--show-toplevel'])).trim();
  if ((await gitText(checkout, ['rev-parse', '--is-shallow-repository'])).trim() === 'true') {
    throw new Error(`porch repair needs the full history, and ${checkout} is a shallow clone (git fetch --unshallow)`);
  }
  const projectsDir = path.join(checkout, PROJECTS_DIR);
  if (!fs.existsSync(projectsDir)) throw new Error(`porch repair: no ${PROJECTS_DIR}/ in ${checkout}`);
  const forgeConfig = loadForgeConfig(checkout);
  const git = new GitReader(checkout);
  const forgeCalls: RepairForgeCalls = { recentlyMerged: 0, prView: 0, prSearch: 0, prSearchSkipped: 0 };
  const now = Date.now();

  const dirs = fs.readdirSync(projectsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(projectsDir, d.name, 'status.yaml')))
    .map((d) => d.name)
    .sort();

  const protocols = new Map<string, Protocol | Error>();
  const loadOnce = (name: string): Protocol | Error => {
    let loaded = protocols.get(name);
    if (!loaded) {
      try {
        loaded = loadProtocol(checkout, name);
      } catch (err) {
        loaded = err instanceof Error ? err : new Error(String(err));
      }
      protocols.set(name, loaded);
    }
    return loaded;
  };

  const unreadable: RepairEntry[] = [];
  const work: Work[] = [];
  let terminal = 0;
  for (const dir of dirs) {
    const file = `${PROJECTS_DIR}/${dir}/status.yaml`;
    const raw = fs.readFileSync(path.join(checkout, file));
    const parsed = parseRecord(raw);
    if (!parsed.ok) {
      unreadable.push({ dir, file, id: null, protocol: null, phase: null, pr: null, outcome: { kind: 'left alone', reason: `status.yaml ${parsed.reason}` } });
      continue;
    }
    if (isTerminalPhase(parsed.phase)) {
      terminal++;
      continue;
    }
    const protocol = loadOnce(parsed.protocol);
    const entry = { dir, file, id: parsed.id, protocol: parsed.protocol, phase: parsed.phase, pr: null };
    if (protocol instanceof Error) {
      unreadable.push({ ...entry, outcome: { kind: 'left alone', reason: `protocol ${parsed.protocol} could not be loaded: ${firstLine(protocol.message)}` } });
      continue;
    }
    const w: Work = { entry, raw, record: parsed.record, protocol, stem: builderBranchStem(parsed.protocol, parsed.id) };
    work.push(w);
    if (phaseRank(protocol, parsed.phase) === null) leaveAlone(w, `phase ${parsed.phase} is not one of ${parsed.protocol}'s phases`);
  }

  // A builder worktree whose path names the project: its builder may still be working.
  const worktrees = await git.worktrees();
  for (const w of work) {
    if (w.outcome) continue;
    const live = worktrees.find((wt) => {
      const pid = detectProjectIdFromCwd(wt.path);
      return pid !== null && idKey(pid) === idKey(w.entry.id as string);
    });
    if (live) leaveAlone(w, `a live worktree: ${live.path}`);
  }

  // The PR: the file's, else the forge's one merged PR from the project's branch.
  const prNumbers = new Map<Work, { number: number; from: PrSource }>();
  for (const w of work) {
    if (w.outcome) continue;
    const onRecord = mergePrOnRecord(w.protocol, { gates: w.record.gates ?? {}, pr_history: w.record.pr_history ?? undefined });
    if (onRecord !== null) prNumbers.set(w, { number: onRecord, from: 'the file' });
  }
  const unmatched = work.filter((w) => !w.outcome && !prNumbers.has(w));
  if (unmatched.length > 0) {
    const list = await readMergedList(checkout, forgeConfig, forgeCalls);
    const toSearch: Work[] = [];
    for (const w of unmatched) {
      if (!list.ok) {
        toSearch.push(w);
        continue;
      }
      const found = [...new Set(list.items.filter((item) => isProjectBranch(item.headRefName, w.stem)).map((item) => item.number))];
      if (found.length === 1) prNumbers.set(w, { number: found[0], from: 'recently-merged' });
      else if (found.length > 1) leaveAlone(w, `several merged PRs from ${w.stem}: ${found.map((n) => `#${n}`).join(', ')}`);
      else toSearch.push(w);
    }
    const searchable = prSearchByHead(forgeConfig);
    let rateLimited = false;
    for (const w of toSearch) {
      if (!searchable.ok) {
        leaveAlone(w, list.ok
          ? `no PR found (recently-merged lists no merged PR from ${w.stem}; pr-search ${searchable.why})`
          : `forge read failure (${list.reason})`);
        continue;
      }
      if (rateLimited) {
        forgeCalls.prSearchSkipped++;
        leaveAlone(w, 'forge read failure (pr-search skipped after a rate-limit answer)');
        continue;
      }
      forgeCalls.prSearch++;
      const answer = await searchMergedPr(checkout, forgeConfig, w.stem);
      if (answer.rateLimited) rateLimited = true;
      if (answer.kind === 'one') prNumbers.set(w, { number: answer.number, from: 'pr-search' });
      else leaveAlone(w, answer.reason);
    }
  }

  // One pr-view per distinct PR, four at a time.
  const views = new Map<number, PrView>();
  const toView = [...new Set([...prNumbers.entries()].filter(([w]) => !w.outcome).map(([, pr]) => pr.number))];
  await eachInPool(toView, REPAIR_PR_VIEW_CONCURRENCY, async (n) => {
    forgeCalls.prView++;
    views.set(n, await readPrView(n, { workspaceRoot: checkout, cwd: checkout, timeoutMs: REPAIR_PR_VIEW_TIMEOUT_MS }));
  });

  for (const w of work) {
    const pr = prNumbers.get(w);
    if (w.outcome || !pr) continue;
    w.entry.pr = { ...pr };
    const view = views.get(pr.number) as PrView;
    const state = view.state;
    if (state.state === 'not checked') {
      leaveAlone(w, `forge read failure (PR #${pr.number}: ${state.reason})`);
      continue;
    }
    if (state.state === 'open') {
      leaveAlone(w, `PR #${pr.number} is open`);
      continue;
    }
    if (state.state === 'closed') {
      leaveAlone(w, `PR #${pr.number} was closed without merging`);
      continue;
    }
    w.entry.pr.mergedAt = state.mergedAt;
    if (!mergePhaseReached(w.protocol, w.entry.phase as string)) {
      const mergePhase = w.protocol.phases[mergeDecidingPhaseIndex(w.protocol)]?.id;
      leaveAlone(w, `PR #${pr.number} merged while the file is at ${w.entry.phase}, before ${mergePhase}, where the merge is decided: whether it ended the project is for a human (it may be a checkpoint PR)`);
      continue;
    }
    if (!state.headSha || !view.headRefName) {
      leaveAlone(w, `forge read failure (pr-view named no head ${state.headSha ? 'branch' : 'commit'} for merged PR #${pr.number})`);
      continue;
    }
    const checkedOut = worktrees.find((wt) => wt.branch === `refs/heads/${view.headRefName}`);
    if (checkedOut) {
      leaveAlone(w, `a live worktree: ${checkedOut.path} has ${view.headRefName} checked out`);
      continue;
    }
    let found: BranchRecord;
    try {
      found = await findBranchRecord(git, w, view.headRefName, state.headSha);
    } catch (err) {
      leaveAlone(w, `the branch record could not be read: ${firstLine(err instanceof Error ? err.message : String(err))}`);
      continue;
    }
    if (found.kind === 'left alone') {
      leaveAlone(w, found.reason);
    } else if (found.kind === 'record') {
      w.outcome = branchOutcome(w, found, pr, state, now);
    } else {
      const underWay = verifyMayBeUnderWay(w.protocol, w.record, pr.number, state.mergedAt, now);
      w.outcome = underWay ? { kind: 'left alone', reason: underWay } : synthesise(w, pr.number, state.mergedAt);
    }
  }

  const entries: RepairEntry[] = [
    ...unreadable,
    ...work.map((w): RepairEntry => ({ ...w.entry, outcome: w.outcome as RepairOutcome })),
  ].sort((a, b) => a.dir.localeCompare(b.dir));
  return {
    checkout,
    scanned: dirs.length,
    terminal,
    entries,
    forgeCalls,
    gitCalls: { ...git.calls },
    unreadableRemotes: [...git.unreadable].map(([remote, reason]) => ({ remote, reason })),
  };
}

// ============================================================================
// The listing
// ============================================================================

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function describeProject(entry: RepairEntry): string {
  if (entry.id === null) return entry.dir;
  return `${entry.dir}  (${entry.protocol} ${entry.id}, ${entry.phase})`;
}

function describePr(entry: RepairEntry): string {
  const pr = entry.pr as NonNullable<RepairEntry['pr']>;
  return `PR #${pr.number} merged ${pr.mergedAt} (PR from ${pr.from})`;
}

/**
 * The listing, one block per outcome, ending with the calls made. `apply` heads it for the repair
 * commit's PR, whose body it is, and leaves out the checkout's own path, which names the
 * person's machine.
 */
export function formatRepairPlan(plan: RepairPlan, mode: 'dry run' | 'apply' = 'dry run'): string[] {
  const restore = plan.entries.filter((e) => e.outcome.kind === 'restore');
  const finished = plan.entries.filter((e) => e.outcome.kind === 'finish');
  const synthesised = plan.entries.filter((e) => e.outcome.kind === 'synthesise');
  const leftAlone = plan.entries.filter((e) => e.outcome.kind === 'left alone');
  const lines: string[] = [];
  if (mode === 'apply') {
    lines.push(chalk.bold('porch repair --apply: one commit writes every record listed to restore, finish or write; those left alone are unchanged.'));
  } else {
    lines.push(chalk.bold('porch repair: dry run. Nothing is written and no ref moves.'));
  }
  const where = mode === 'apply' ? `${PROJECTS_DIR}/` : plan.checkout;
  lines.push(`${where}: ${plural(plan.scanned, 'record')}, ${plan.terminal} terminal, ${plan.entries.length} not terminal.`);
  for (const { remote, reason } of plan.unreadableRemotes) {
    lines.push('', chalk.yellow(`Remote ${remote} could not be read: ${reason}`));
    lines.push(
      `  A merged project whose branch it might hold is left alone until it can be read. If its URL is wrong, fix it ` +
      `(git remote set-url ${remote} <url>); if the remote no longer exists, removing it (git remote remove ${remote}) ` +
      'lets the repair go on without it.',
    );
  }

  lines.push('', chalk.bold(`Restore the newest branch record (${restore.length}):`));
  for (const e of restore) {
    const o = e.outcome as Extract<RepairOutcome, { kind: 'restore' }>;
    lines.push(`  ${describeProject(e)} → ${o.phase}`);
    lines.push(`    ${describePr(e)}`);
    lines.push(`    source: ${o.source} @ ${short(o.commit)}, committed ${o.committedAt}; restored byte for byte`);
    if (o.stillWaiting.length > 0) lines.push(`    still waiting after the restore: ${o.stillWaiting.join(', ')}`);
  }

  lines.push('', chalk.bold(`Restored and finished: no open ask (${finished.length}):`));
  for (const e of finished) {
    const o = e.outcome as Extract<RepairOutcome, { kind: 'finish' }>;
    lines.push(`  ${describeProject(e)} → verified`);
    lines.push(`    ${describePr(e)}`);
    lines.push(`    source: ${o.source} @ ${short(o.commit)}, committed ${o.committedAt}, at ${o.fromPhase}; phase: verified, context.repair: "${o.repairLine}"`);
  }

  lines.push('', chalk.bold(`Write a terminal record (${synthesised.length}):`));
  for (const e of synthesised) {
    const o = e.outcome as Extract<RepairOutcome, { kind: 'synthesise' }>;
    lines.push(`  ${describeProject(e)} → verified`);
    lines.push(`    ${describePr(e)}`);
    lines.push(`    source: no later record on any remote; phase: verified, context.repair: "${o.repairLine}"`);
  }

  lines.push('', chalk.bold(`Left alone (${leftAlone.length}):`));
  for (const e of leftAlone) {
    lines.push(`  ${describeProject(e)}: ${(e.outcome as Extract<RepairOutcome, { kind: 'left alone' }>).reason}`);
  }

  const f = plan.forgeCalls;
  lines.push('');
  lines.push(chalk.dim(
    `Forge calls made: ${f.recentlyMerged} recently-merged, ${f.prView} pr-view, ${f.prSearch} pr-search` +
    (f.prSearchSkipped > 0 ? ` (${plural(f.prSearchSkipped, 'search', 'searches')} skipped after a rate-limit answer)` : '') + '.',
  ));
  lines.push(chalk.dim(`Git: ${plan.gitCalls.lsRemote} ls-remote, ${plural(plan.gitCalls.fetch, 'fetch', 'fetches')} of branch objects (no ref moved).`));
  return mode === 'apply' ? withoutCheckout(plan, lines) : lines;
}

/** Lines with the checkout's own path left out (it names the person's machine): paths inside it become relative. */
function withoutCheckout(plan: RepairPlan, lines: string[]): string[] {
  const local = `${plan.checkout}${path.sep}`;
  return lines.map((line) => line.split(local).join(''));
}

/**
 * The repair PR's body: one line per record under the listing's group headings (the project, its
 * phase before and after, its PR and where the record came from). The repair commit's message
 * holds the full listing.
 */
export function formatRepairBody(plan: RepairPlan): string[] {
  const lines: string[] = [];
  lines.push('porch repair --apply: this PR writes every record listed to restore, finish or write; those left alone are unchanged. Its commit message holds the full listing.');
  lines.push('', `${PROJECTS_DIR}/: ${plural(plan.scanned, 'record')}, ${plan.terminal} terminal, ${plan.entries.length} not terminal.`);
  for (const { remote, reason } of plan.unreadableRemotes) {
    lines.push(`Remote ${remote} could not be read (${reason}): a merged project whose branch it might hold is left alone.`);
  }
  const prOf = (e: RepairEntry): string => {
    const pr = e.pr as NonNullable<RepairEntry['pr']>;
    return `PR #${pr.number} merged ${pr.mergedAt}`;
  };
  const group = (heading: string, kind: RepairOutcome['kind'], line: (e: RepairEntry) => string): void => {
    const entries = plan.entries.filter((e) => e.outcome.kind === kind);
    lines.push('', `${heading} (${entries.length}):`);
    for (const e of entries) lines.push(`- ${line(e)}`);
  };
  group('Restore the newest branch record', 'restore', (e) => {
    const o = e.outcome as Extract<RepairOutcome, { kind: 'restore' }>;
    const waiting = o.stillWaiting.length > 0 ? `; still waiting: ${o.stillWaiting.join(', ')}` : '';
    return `${e.dir}: ${e.phase} → ${o.phase}, ${prOf(e)}, from ${o.source} @ ${short(o.commit)}${waiting}`;
  });
  group('Restored and finished: no open ask', 'finish', (e) => {
    const o = e.outcome as Extract<RepairOutcome, { kind: 'finish' }>;
    const verify = o.verifyNotRequested ? '; verify recorded as not requested' : '';
    return `${e.dir}: ${e.phase} → verified (branch record at ${o.fromPhase}), ${prOf(e)}, from ${o.source} @ ${short(o.commit)}${verify}`;
  });
  group('Write a terminal record', 'synthesise', (e) => `${e.dir}: ${e.phase} → verified, ${prOf(e)}, no later record`);
  group('Left alone', 'left alone', (e) => {
    const reason = (e.outcome as Extract<RepairOutcome, { kind: 'left alone' }>).reason;
    return `${e.dir}${e.phase ? ` (${e.phase})` : ''}: ${reason}`;
  });
  return withoutCheckout(plan, lines);
}

/** `porch repair`: print the dry run's listing. */
export async function repair(workspaceRoot: string): Promise<RepairPlan> {
  const plan = await planRepair(workspaceRoot);
  console.log('');
  for (const line of formatRepairPlan(plan)) console.log(line);
  console.log('');
  return plan;
}

// ============================================================================
// --apply
// ============================================================================

/** GitHub's cap on a PR body, in characters: a longer listing is refused before anything is written. */
export const PR_BODY_MAX_CHARS = 65_536;

/** `--apply` refused; nothing has been written. */
export class RepairRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RepairRefusedError';
  }
}

export interface RepairApplied {
  plan: RepairPlan;
  /** The branch the repair is committed on. */
  branch: string;
  /** The base the branch was found at: a remote that records it as its default branch, and its tip. */
  base: { remote: string; name: string; tip: string };
  /** The PR's title and body (one line per record), and the full listing (the commit message's body). */
  title: string;
  body: string;
  listing: string;
  /** The files written, relative to the checkout; empty when nothing needed a repair. */
  files: string[];
  /** The repair commit; null when nothing needed a repair. */
  commit: string | null;
  /** The push; null with no commit. A failed push keeps the commit, and names the command that retries it. */
  push: { ok: true; remote: string } | { ok: false; remote: string; error: string; retry: string } | null;
  /**
   * The command that opens the PR, its variables set; null with no commit, or when `pr-create` is
   * disabled. It carries only the forge settings the command reads (Spec 1229).
   */
  prCreate: string | null;
  /** Forge variables the `pr-create` command reads that neither the configuration nor porch sets. */
  prCreateUnset: string[];
}

const CUT_A_BRANCH = [
  '  Cut a branch for the repair from the base as it is now, and run it there:',
  '    git fetch <remote> && git switch -c porch-repair <remote>/<base>',
];

function refusal(checkout: string, branch: string | null, result: Extract<WriteTargetResult, { ok: false }>): RepairRefusedError {
  if (result.reason === 'detached-head') {
    return new RepairRefusedError(['porch repair --apply refuses: HEAD is detached, and the repair is committed on a branch.', `  Checkout: ${checkout}`, ...CUT_A_BRANCH].join('\n'));
  }
  if (result.reason === 'base-branch') {
    return new RepairRefusedError([
      `porch repair --apply refuses: ${branch} is the base branch, and a repair reaches the base only through a PR.`,
      `  Checkout: ${checkout}`,
      ...CUT_A_BRANCH,
    ].join('\n'));
  }
  return new RepairRefusedError(`porch repair --apply refuses:\n${result.message}`);
}

/**
 * The base the branch must be: for each remote recording a default branch, that branch's live tip
 * (`ls-remote`, its objects fetched with no ref moved when missing). The branch qualifies when it
 * is at one of them: no commit of its own, and none of the base's missing, so the listing is the
 * base's as it is now.
 */
async function freshBase(checkout: string, target: WriteTarget): Promise<{ remote: string; name: string; tip: string }> {
  const git = new GitReader(checkout);
  const head = (await gitText(checkout, ['rev-parse', 'HEAD'])).trim();
  const found: string[] = [];
  for (const [name, remotes] of target.baseNames) {
    for (const remote of remotes) {
      const tips = await git.remoteTips(remote);
      if (tips instanceof Error) {
        found.push(`  ${remote}/${name}: could not be read (${firstLine(tips.message)})`);
        continue;
      }
      const tip = tips.get(`refs/heads/${name}`);
      if (!tip) {
        found.push(`  ${remote}/${name}: ${remote} has no branch ${name}`);
        continue;
      }
      if (tip === head) return { remote, name, tip };
      if (!(await git.hasCommit(tip))) await git.fetchObjects(remote, name);
      const own = Number((await gitText(checkout, ['rev-list', '--count', `${tip}..HEAD`])).trim());
      const missing = Number((await gitText(checkout, ['rev-list', '--count', `HEAD..${tip}`])).trim());
      const remedy = own > 0
        ? `cut a branch from it: git fetch ${shellWord(remote)} && git switch -c porch-repair ${shellWord(`${remote}/${name}`)}`
        : `bring the branch up to it: git fetch ${shellWord(remote)} && git merge --ff-only ${shellWord(`${remote}/${name}`)}`;
      found.push(`  ${remote}/${name} is at ${short(tip)}: ${target.branch} has ${plural(own, 'commit')} of its own and lacks ${missing} of the base's; ${remedy}`);
    }
  }
  throw new RepairRefusedError([
    `porch repair --apply refuses: ${target.branch} is not at the base as it is now.`,
    '  The repair lists the base\'s records and commits them on a branch of its own: a branch with other',
    '  commits would carry them into the repair PR, and one behind the base would list records it has since changed.',
    ...found,
  ].join('\n'));
}

/**
 * `porch repair --apply`: the listing, committed. Refuses, before anything is written, unless the
 * branch may carry a state record (`resolveWriteTarget`: not the base, not detached, a remote to
 * push to), the working tree is clean, and the branch is at the base's live tip. Then it writes
 * only the files the listing repairs, stages each by path, commits once, pushes with the same
 * `-u` rule as `writeStateAndCommit`, and returns the `pr-create` command for a person to run. A
 * failed push keeps the commit.
 */
export async function applyRepair(workspaceRoot: string): Promise<RepairApplied> {
  if (!porchRealIoEnabled()) {
    throw new Error('porch repair --apply runs git and the forge, which are off under test without CODEV_PORCH_TEST_REAL_IO=1');
  }
  const checkout = (await gitText(workspaceRoot, ['rev-parse', '--show-toplevel'])).trim();
  const resolved = await resolveWriteTarget(checkout);
  if (!resolved.ok) {
    const branch = (await runGit(checkout, ['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.toString('utf-8').trim() || null;
    throw refusal(checkout, branch, resolved);
  }
  const target = resolved.target;
  const dirty = (await gitText(checkout, ['--no-optional-locks', 'status', '--porcelain=v1'])).split('\n').filter(Boolean);
  if (dirty.length > 0) {
    throw new RepairRefusedError([
      `porch repair --apply refuses: the working tree has ${plural(dirty.length, 'change')}, and the repair commits only the records it lists.`,
      ...dirty.slice(0, 5).map((line) => `    ${line}`),
      ...(dirty.length > 5 ? [`    … and ${dirty.length - 5} more`] : []),
      '  Commit them elsewhere or set them aside, or cut the repair branch in a clean worktree.',
    ].join('\n'));
  }
  const base = await freshBase(checkout, target);

  const plan = await planRepair(checkout);
  const repaired = plan.entries.filter((e): e is RepairEntry & { outcome: Exclude<RepairOutcome, { kind: 'left alone' }> } => e.outcome.kind !== 'left alone');
  const files = repaired.map((e) => e.file);
  const title = `chore(porch): repair ${plural(files.length, 'stranded project record')}`;
  const listing = formatRepairPlan(plan, 'apply').map((line) => stripVTControlCharacters(line)).join('\n') + '\n';
  const body = formatRepairBody(plan).join('\n') + '\n';
  const nothing = { plan, branch: target.branch, base, title, body, listing, files: [], commit: null, push: null, prCreate: null, prCreateUnset: [] };
  if (files.length === 0) return nothing;
  const bodyChars = [...body].length;
  if (bodyChars > PR_BODY_MAX_CHARS) {
    throw new RepairRefusedError(
      `porch repair --apply refuses: the PR body (one line per record) is ${bodyChars} characters, over the ${PR_BODY_MAX_CHARS} GitHub accepts. Nothing was written.`,
    );
  }
  const originals = new Map<string, Buffer>();
  for (const e of repaired) {
    const current = fs.readFileSync(path.join(checkout, e.file));
    if (current.equals(e.outcome.content)) {
      throw new Error(`porch repair --apply: ${e.file} would not change (${e.outcome.kind}); nothing was written`);
    }
    originals.set(e.file, current);
  }

  for (const e of repaired) fs.writeFileSync(path.join(checkout, e.file), e.outcome.content);
  try {
    await gitText(checkout, ['add', '--', ...files]);
    // `whitespace`, not the default `strip`: a listing line may begin with `#`. A failure names
    // the listing by its place, not by its text, which would fill the error.
    const committed = await runGit(checkout, ['commit', '-q', '--cleanup=whitespace', '-m', title, '-m', listing]);
    if (committed.code !== 0) throw gitFailure(['commit', '-q', '-m', shellWord(title), '-m', '<the listing>'], committed);
  } catch (err) {
    // The tree was clean: put back each file as it was, and unstage it.
    for (const [file, bytes] of originals) fs.writeFileSync(path.join(checkout, file), bytes);
    await runGit(checkout, ['reset', '-q', '--', ...files]);
    throw new Error(`porch repair --apply: the commit failed, and the files were put back as they were: ${err instanceof Error ? err.message : String(err)}`);
  }
  const commit = (await gitText(checkout, ['rev-parse', 'HEAD'])).trim();
  const committed = (await gitText(checkout, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', commit])).split('\0').filter(Boolean).sort();
  if (committed.join('\n') !== [...files].sort().join('\n')) {
    const extra = committed.filter((f) => !files.includes(f));
    const absent = files.filter((f) => !committed.includes(f));
    throw new Error(
      `porch repair --apply: commit ${short(commit)} on ${target.branch} holds other files than the ones listed ` +
      `(${[...extra.map((f) => `+${f}`), ...absent.map((f) => `-${f}`)].join(', ')}); it was not pushed. Look at it before anything else.`,
    );
  }

  const pushArgs = ['push', ...(target.hasUpstream ? [] : ['-u']), target.pushRemote, 'HEAD'];
  const pushed = await runGit(checkout, pushArgs);
  const push: RepairApplied['push'] = pushed.code === 0
    ? { ok: true, remote: target.pushRemote }
    : {
      ok: false,
      remote: target.pushRemote,
      error: firstLine(pushed.stderr) || `git push exited ${pushed.code}`,
      retry: ['git', 'push', ...(target.hasUpstream ? [] : ['-u']), shellWord(target.pushRemote), shellWord(target.branch)].join(' '),
    };

  const forgeConfig = loadForgeConfig(checkout);
  const command = getForgeCommand('pr-create', forgeConfig);
  const given = { CODEV_PR_TITLE: title, CODEV_PR_BODY: body, CODEV_PR_HEAD: target.branch, CODEV_PR_BASE: base.name };
  const printed = command === null ? null : forgeEnvForPrintedCommand(command, forgeConfig, checkout, Object.keys(given));
  const prCreate = command === null || printed === null ? null : [
    ...Object.entries({ ...printed.env, ...given }).map(([key, value]) => `${key}=${shellWord(value)}`),
    command,
  ].join(' ');
  return { plan, branch: target.branch, base, title, body, listing, files, commit, push, prCreate, prCreateUnset: printed?.unset ?? [] };
}

/** What `--apply` did, after the listing: the commit, the push, and the command that opens the PR. */
export function formatRepairApplied(applied: RepairApplied): string[] {
  const lines: string[] = [];
  if (applied.commit === null) {
    lines.push(chalk.bold('Nothing to repair: no commit made.'));
    return lines;
  }
  lines.push(chalk.bold(`Committed ${short(applied.commit)} on ${applied.branch}: ${applied.title} (${plural(applied.files.length, 'file')}).`));
  const push = applied.push as NonNullable<RepairApplied['push']>;
  if (push.ok) {
    lines.push(`Pushed to ${push.remote}.`);
  } else {
    lines.push(chalk.red(`The push to ${push.remote} failed: ${push.error}`));
    lines.push(`The commit stays on ${applied.branch}. Retry the push with:`, '', `  ${push.retry}`, '');
  }
  if (applied.prCreate === null) {
    lines.push(
      `pr-create is disabled for this forge: open a PR from ${applied.branch} into ${applied.base.name} by hand, titled "${applied.title}", with this body:`,
      '',
      ...applied.body.trimEnd().split('\n'),
    );
    return lines;
  }
  lines.push(
    `${push.ok ? 'Open' : 'Once it is pushed, open'} the PR from ${applied.plan.checkout} (a person reviews and merges it):`,
    '',
    applied.prCreate,
  );
  if (applied.prCreateUnset.length > 0) {
    lines.push(
      '',
      `The command reads ${applied.prCreateUnset.join(', ')}, which this workspace's forge configuration does not set: the line above leaves ${applied.prCreateUnset.length === 1 ? 'it' : 'them'} unset.`,
    );
  }
  return lines;
}

/** `porch repair --apply`: print the listing and what was done; a failed push fails the command. */
export async function repairApply(workspaceRoot: string): Promise<RepairApplied> {
  const applied = await applyRepair(workspaceRoot);
  console.log('');
  for (const line of applied.listing.trimEnd().split('\n')) console.log(line);
  console.log('');
  for (const line of formatRepairApplied(applied)) console.log(line);
  console.log('');
  if (applied.push && !applied.push.ok) {
    throw new Error(`the repair commit ${short(applied.commit as string)} was not pushed; it stays on ${applied.branch} (retry: ${applied.push.retry})`);
  }
  return applied;
}
