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
 * remote-tracking ref, or the remote's live tip) whose commit descends from the merged head,
 * restored byte for byte once it parses, names the same id and protocol, and is at no earlier
 * phase than the base's copy. A record that fails a check leaves the project alone. (2) Only when
 * no later record exists: the base's copy with `phase: verified` and `context.repair` naming the
 * PR, its merge time, and that no later record was found. Gates, approvals and
 * `verify_skip_reason` are never touched, so no human decision is invented or skipped.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import * as yaml from 'js-yaml';
import chalk from 'chalk';
import { stripLeadingZeros } from '@cluesmith/codev-sdk/agent-names';
import type { ProjectState, Protocol } from './types.js';
import { isTerminalPhase, loadProtocol, mergeDecidingPhaseIndex, mergePhaseReached, mergePrOnRecord } from './protocol.js';
import { PROJECTS_DIR, STATE_YAML_OPTIONS } from './state.js';
import { executeForgeCommandDetailed, getForgeCommand, isHybridProvider, loadForgeConfig, type ForgeConfig } from '../../lib/forge.js';
import { isRateLimitError } from '../../lib/forge-rate-limit.js';
import { normalizePrState } from '../../lib/pr-state.js';
import { readPrView, type PrView } from '../../lib/pr-state-read.js';
import { porchRealIoEnabled } from '../../lib/real-io.js';
import { detectProjectIdFromCwd } from '../../lib/worktree-project-id.js';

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
    /** Gates the restored record still has requested and undecided; they show as waiting. */
    stillWaiting: string[];
    /** The file's new bytes, exactly as on the branch. */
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
  | { kind: 'record'; source: string; commit: string; committedAt: string; content: Buffer; parsed: Extract<ParsedRecord, { ok: true }> }
  | { kind: 'none' }
  | { kind: 'left alone'; reason: string };

/**
 * The newest record for `work` on any remote's copy of `headRefName` whose commit descends from
 * the merged head, checked; `none` when no commit after the merged head holds a record other than
 * the base's own.
 */
async function findBranchRecord(git: GitReader, work: Work, headRefName: string, mergedHead: string): Promise<BranchRecord> {
  const candidates = new Map<string, string[]>();
  const add = (sha: string, label: string): void => {
    candidates.set(sha, [...(candidates.get(sha) ?? []), label]);
  };
  for (const remote of await git.remoteNames()) {
    const tracking = await git.trackingRef(`refs/remotes/${remote}/${headRefName}`);
    if (tracking) add(tracking, `${remote}/${headRefName}`);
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
      add(live, `${headRefName} on ${remote}`);
    }
  }

  // In a full clone every ancestor of a present commit is present: a merged head the repository
  // lacks is an ancestor of none of the candidates.
  if (candidates.size === 0 || !(await git.hasCommit(mergedHead))) return { kind: 'none' };

  const descendants: Array<{ sha: string; source: string; epoch: number; iso: string }> = [];
  for (const [sha, labels] of candidates) {
    if (!(await git.isAncestor(mergedHead, sha))) continue;
    const date = await git.committerDate(sha);
    descendants.push({ sha, source: [...new Set(labels)].join(', '), ...date });
  }
  if (descendants.length === 0) return { kind: 'none' };
  descendants.sort((a, b) => b.epoch - a.epoch || a.source.localeCompare(b.source));
  const newest = descendants[0];
  const at = `${newest.source} @ ${short(newest.sha)}`;

  const content = await git.blob(newest.sha, work.entry.file);
  if (content === null) return { kind: 'left alone', reason: `the newest branch record (${at}) has no ${work.entry.file}` };
  // The branch's newest copy is the base's own: nothing was recorded after the merge.
  if (content.equals(work.raw)) return { kind: 'none' };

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
  return { kind: 'record', source: newest.source, commit: newest.sha, committedAt: newest.iso, content, parsed };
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
      const gates = found.parsed.record.gates ?? {};
      w.outcome = {
        kind: 'restore',
        source: found.source,
        commit: found.commit,
        committedAt: found.committedAt,
        phase: found.parsed.phase,
        stillWaiting: Object.entries(gates).filter(([, g]) => g?.status === 'pending' && Boolean(g.requested_at)).map(([name]) => name),
        content: found.content,
      };
    } else {
      w.outcome = synthesise(w, pr.number, state.mergedAt);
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

/** The dry run's listing, one block per outcome, ending with the calls made. */
export function formatRepairPlan(plan: RepairPlan): string[] {
  const restore = plan.entries.filter((e) => e.outcome.kind === 'restore');
  const synthesised = plan.entries.filter((e) => e.outcome.kind === 'synthesise');
  const leftAlone = plan.entries.filter((e) => e.outcome.kind === 'left alone');
  const lines: string[] = [];
  lines.push(chalk.bold('porch repair: dry run. Nothing is written and no ref moves.'));
  lines.push(`${plan.checkout}: ${plural(plan.scanned, 'record')}, ${plan.terminal} terminal, ${plan.entries.length} not terminal.`);
  for (const { remote, reason } of plan.unreadableRemotes) {
    lines.push('', chalk.yellow(`Remote ${remote} could not be read: ${reason}`));
    lines.push(
      `  A merged project whose branch it might hold is left alone until it can be read. If the remote no longer exists, ` +
      `removing it (git remote remove ${remote}) lets the repair go on without it.`,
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
  return lines;
}

/** `porch repair`: print the dry run's listing. */
export async function repair(workspaceRoot: string): Promise<RepairPlan> {
  const plan = await planRepair(workspaceRoot);
  console.log('');
  for (const line of formatRepairPlan(plan)) console.log(line);
  console.log('');
  return plan;
}
