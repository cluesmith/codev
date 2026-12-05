/**
 * Which builder worktree a command names (Spec 1448): one chain shared by `afx hold`,
 * `afx unhold` and `afx cleanup`, so the three always agree on the target.
 *
 *   1. A registry row: by id and tail match (`findBuilderById`), and for an issue, the bugfix
 *      builder's id first, then the issue number (`findBuilderByIssue`). Both selectors go
 *      through the same lookups, which is what fixes #1445.
 *   2. Failing that, a git worktree under `<main>/.builders/`: a directory named exactly as
 *      given, or exactly one directory `<protocol>-<id>[-<slug>]` for the id (for an issue,
 *      `bugfix-<issue>`). Two matches refuse and are listed. A directory git does not list as a
 *      worktree is refused, never treated as one.
 *
 * The branch and lock always come from `git worktree list`, never from the registry row: a row
 * Tower rebuilt can carry an empty branch. The target's stable identity (`key`) is the
 * worktree's directory name, with or without a row.
 */

import { existsSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Builder } from '../types.js';
import { getBuilders } from '../state.js';
import { findBuilderById, findBuilderByIssue } from './builder-lookup.js';
import { comparablePath } from './builder-scaffold.js';
import { builderWorktrees, readWorktreeList, type WorktreeListRead } from './worktree-hold.js';
import { taskBuilderId } from '../utils/agent-names.js';
import { resolveAgentName, stripLeadingZeros } from '@cluesmith/codev-sdk/agent-names';

/** Exactly one of the three is set (the CLI enforces it). */
export interface TargetSelector {
  project?: string;
  issue?: number | string;
  task?: string;
}

export interface WorktreeTarget {
  kind: 'worktree';
  /** The registry row, or null for a worktree left behind with no row. */
  row: Builder | null;
  /** The worktree's directory name under `.builders/`: the target's stable identity. */
  key: string;
  /** The worktree's absolute path. */
  worktree: string;
  /** Whether the worktree's directory exists. */
  present: boolean;
  /** Whether git lists the worktree (it may list one whose directory is gone). */
  listed: boolean;
  /** Whether git reports the listed entry as prunable. */
  prunable: boolean;
  /** The branch git reports checked out in it; null when git does not list it. */
  branch: string | null;
  /** The commit git reports checked out in it; null when git does not list it. */
  head: string | null;
  /** The lock's reason, unquoted (`''` for a lock with no reason); null when not locked. */
  locked: string | null;
  /** The main checkout, as git names it. */
  mainRoot: string;
}

/** A registry row that has no worktree at all (a `shell` builder). */
export interface NoWorktreeTarget {
  kind: 'no-worktree';
  row: Builder;
}

export type ResolvedTarget = WorktreeTarget | NoWorktreeTarget;

/** The target could not be resolved: a failure of the command (exit 2), never a verdict. */
export class TargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TargetError';
  }
}

/** How a selector reads in a message. */
export function describeSelector(selector: TargetSelector): string {
  if (selector.issue !== undefined) return `issue ${selector.issue}`;
  if (selector.task !== undefined) return `task ${selector.task}`;
  return `"${selector.project ?? ''}"`;
}

/**
 * A row by id or tail match. An id that tail-matches several of this workspace's rows refuses,
 * listing them, rather than going on to look for a directory by the same id.
 */
function rowById(id: string, workspaceRoot: string): Builder | null {
  const local = resolveAgentName(id, getBuilders(workspaceRoot));
  if (local.ambiguous) {
    throw new TargetError(`"${id}" matches more than one builder: ${local.ambiguous.map((b) => b.id).join(', ')}; name one exactly`);
  }
  return findBuilderById(id);
}

/** Step 1: the registry row the selector names, or null. */
function findRow(selector: TargetSelector, workspaceRoot: string): Builder | null {
  if (selector.issue !== undefined) {
    // The bugfix builder's own id first, so an issue that also has a spir/air builder
    // (whose row carries the same issue number) still resolves to the bugfix one, as -p does.
    return rowById(`bugfix-${selector.issue}`, workspaceRoot) ?? findBuilderByIssue(selector.issue);
  }
  if (selector.task !== undefined) return rowById(taskBuilderId(selector.task), workspaceRoot);
  if (selector.project !== undefined) return rowById(selector.project, workspaceRoot);
  return null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A numeric id matches with or without leading zeros; any other id literally. */
function idPattern(id: string): string {
  return /^\d+$/.test(id) ? `0*${stripLeadingZeros(id)}` : escapeRegExp(id);
}

/** Step 2's name rule: the directory names under `.builders/` the selector names. */
function directoryMatcher(selector: TargetSelector): { exact: string; pattern: RegExp } {
  if (selector.issue !== undefined) {
    const issue = String(selector.issue);
    return { exact: `bugfix-${issue}`, pattern: new RegExp(`^bugfix-${idPattern(issue)}(-.+)?$`, 'i') };
  }
  if (selector.task !== undefined) {
    const name = selector.task.startsWith('task-') ? selector.task : `task-${selector.task}`;
    return { exact: name, pattern: new RegExp(`^${escapeRegExp(name)}$`, 'i') };
  }
  // A builder id (`builder-spir-7`) names the directory without its `builder-` prefix.
  const project = (selector.project ?? '').replace(/^builder-/i, '');
  return { exact: project, pattern: new RegExp(`^[a-z][a-z0-9]*-${idPattern(project)}(-.+)?$`, 'i') };
}

/** Directory names under `.builders/` on disk: an absent folder has none, any other failure is an error. */
function namesOnDisk(buildersDir: string): string[] {
  try {
    return readdirSync(buildersDir, { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new TargetError(`could not read ${buildersDir}: ${(err as Error).message}`);
  }
}

export interface ResolveOptions {
  /** The workspace's root as afx knows it (`getConfig().workspaceRoot`). */
  workspaceRoot: string;
  /** The command, for messages (`afx cleanup`, `afx hold`). */
  command: string;
  /** A worktree list already read, to read it once per command. */
  list?: WorktreeListRead;
}

/**
 * Resolve the selector to a worktree (or to a row with none). Throws {@link TargetError} for
 * everything that is not a target: not found, ambiguous, a plain directory, a detached HEAD,
 * the main checkout, or a run from outside the main workspace root.
 */
export async function resolveCleanupTarget(selector: TargetSelector, options: ResolveOptions): Promise<ResolvedTarget> {
  const list = options.list ?? (await readWorktreeList(options.workspaceRoot));
  if (!list.ok) throw new TargetError(list.reason);
  if (comparablePath(list.mainRoot) !== comparablePath(options.workspaceRoot)) {
    throw new TargetError(`run ${options.command} from the main workspace root (${list.mainRoot}), not ${options.workspaceRoot}`);
  }
  const buildersDir = join(list.mainRoot, '.builders');
  const listed = builderWorktrees(list);
  const mainReal = comparablePath(list.mainRoot);

  const row = findRow(selector, options.workspaceRoot);
  let worktree: string;
  let matchedRow: Builder | null = row;
  if (row) {
    if (row.type === 'shell' || !row.worktree) return { kind: 'no-worktree', row };
    worktree = resolve(row.worktree);
  } else {
    const { exact, pattern } = directoryMatcher(selector);
    const names = [...new Set([...namesOnDisk(buildersDir), ...listed.map((e) => basename(e.path))])];
    const exactName = names.find((n) => n.toLowerCase() === exact.toLowerCase());
    const matches = exactName !== undefined ? [exactName] : names.filter((n) => pattern.test(n)).sort();
    if (matches.length === 0) {
      throw new TargetError(`no builder matches ${describeSelector(selector)}: no registry row, and no worktree under ${buildersDir} by that name`);
    }
    if (matches.length > 1) {
      throw new TargetError(`${describeSelector(selector)} matches more than one worktree: ${matches.map((m) => `.builders/${m}`).join(', ')}; name one exactly`);
    }
    worktree = join(buildersDir, matches[0]);
    const wanted = comparablePath(worktree);
    matchedRow = getBuilders(options.workspaceRoot).find((b) => b.worktree && comparablePath(b.worktree) === wanted) ?? null;
  }

  const wanted = comparablePath(worktree);
  if (wanted === mainReal) throw new TargetError(`${worktree} is the main checkout, not a builder's worktree`);
  const entry = list.entries.slice(1).find((e) => comparablePath(e.path) === wanted);
  const present = existsSync(worktree);
  const display = worktreeLabel(worktree, list.mainRoot);
  if (!entry && present) {
    throw new TargetError(`${display} is not a git worktree (git worktree list does not list it); ${options.command} acts only on worktrees`);
  }
  if (entry && present && entry.branch === null) {
    throw new TargetError(`${display} has a detached HEAD; ${options.command} judges a builder's branch`);
  }
  return {
    kind: 'worktree',
    row: matchedRow,
    key: basename(worktree),
    worktree: entry?.path ?? worktree,
    present,
    listed: entry !== undefined,
    prunable: entry?.prunable === true,
    branch: entry?.branch ?? null,
    head: entry?.head ?? null,
    locked: entry?.locked ?? null,
    mainRoot: list.mainRoot,
  };
}

/** `.builders/<name>` for a worktree under the builders folder, its full path otherwise. */
export function worktreeLabel(worktree: string, mainRoot: string): string {
  const underBuilders = comparablePath(resolve(worktree, '..')) === comparablePath(join(mainRoot, '.builders'));
  return underBuilders ? `.builders/${basename(worktree)}` : worktree;
}

export function targetLabel(target: WorktreeTarget): string {
  return worktreeLabel(target.worktree, target.mainRoot);
}

/** The target as the commands name it: its worktree, and its builder id when it has a registry row. */
export function describeTarget(target: WorktreeTarget): string {
  return target.row ? `${targetLabel(target)} (${target.row.id})` : targetLabel(target);
}
