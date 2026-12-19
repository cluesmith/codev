/**
 * `afx workspace remove <workspace> [--yes] [--force]` (Spec 2041, open point 5): remove a stopped
 * workspace's directory, then Tower's records of it.
 *
 * Without `--yes` it deletes nothing: it reports what it would delete (with a summary of the
 * files git ignores, which are not counted as work) and everything that blocks it. With `--yes`
 * it runs every check again, here and now, before deleting; an earlier dry run is never trusted.
 *
 * Refused always, whatever the flags:
 * - a target Tower does not know as a workspace (a builder worktree never is; `afx cleanup`
 *   owns those), and one that is running: a live terminal, a terminal-session row, or a shellper
 *   of Tower's working in its tree (Tower answers this, see `servers/workspace-removal.ts`);
 * - a target that is itself a symbolic link; a filesystem root, the home directory, the Machine
 *   Manager's home or the agent-farm directory, or anything inside or holding one of them;
 * - a target inside another known workspace, or holding one (these places and this nesting are
 *   `lib/workspace-places.ts`; Tower refuses to add a workspace at the same places, though not
 *   for nesting, Issue #2343);
 * - a target holding its repository's git data while a worktree of that repository lies outside
 *   it: deleting the target would leave that checkout without its git data (architect's ruling,
 *   2 Dec 2026). Each is named, with how to remove it first;
 * - a path whose existence cannot be checked: only ENOENT and ENOTDIR mean missing, and any other
 *   error is a refusal naming the path and its code, never read as missing;
 * - a tree holding a mount point (an entry on another device than the root), or an entry whose
 *   kind cannot be determined: its directory listing and `lstat` disagree (on Windows, a reparse
 *   point that is not a symlink or junction, such as a mounted volume or a cloud placeholder), a
 *   link whose target cannot be read, or an entry that cannot be read at all.
 *
 * Links (symlinks, and on Windows junctions: architect's ruling, 2 Dec 2026) are removed as links,
 * never followed; the report lists them with their targets before anything is deleted.
 *
 * Refused unless `--force`: unsaved work, judged from local state only (nothing is fetched).
 * Uncommitted changes and untracked files; stashes; commits on a local branch or a detached HEAD
 * that no remote-tracking ref reaches (with no remote, every commit); each in every worktree of
 * the repository and every initialized submodule. A directory that is not the top of a git
 * repository, or any git command that fails, counts as unsaved: work that cannot be checked.
 *
 * Deletion removes links as links, never what they point at, never enters another device, and
 * fails at an entry whose kind it cannot be certain of (`checkKinds`).
 * Only once the tree is gone does Tower purge its records (and Tower checks that for itself). A
 * deletion that fails part-way exits non-zero, lists what remains, and keeps the records.
 *
 * `--records-only` (Issue #2362): Tower forgets an entry at a protected place, recorded before Tower
 * refused those places (#2343), which can then be neither started nor deleted. The same purge, and
 * nothing on disk is touched: not its directory, not a conversation folder. Refused for any other
 * workspace, and while anything of it runs; a target holding other workspaces is not refused, since
 * nothing is deleted. With `--yes` it is a person's act: it also needs `--a-human-explicitly-approved-this`.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isBuilderWorktreePath } from '@cluesmith/codev-sdk/builder-worktree';
import { expandHomePath } from '../../lib/host-paths.js';
import { formatBytes } from '../../lib/migration-backup-audit.js';
import { TowerClient, AGENT_FARM_DIR } from '../lib/tower-client.js';
import { removeWorktreeDirectory } from '../lib/worktree-links.js';
import { conversationsRoot } from '../lib/workspace-export/conversations.js';
import {
  REMOVE_RECORDS_ROUTE,
  isWithin,
  type AttentionKept,
  type PurgeCounts,
  type RemoveRecordsRequest,
  type RemoveRecordsResponse,
  type UnsentMail,
} from '../lib/workspace-removal-contract.js';
import { nestingRefusals, protectedRefusals } from '../lib/workspace-places.js';
import { HUMAN_APPROVAL_FLAG } from '../peer/switch.js';
import { shellWord } from '../../lib/shell-quote.js';
import { logger } from '../utils/logger.js';
import { machineManagerHome } from '../utils/machine-manager-home.js';
import { workspaceKey } from '../utils/workspace-path.js';

// ============================================================================
// Git, read-only
// ============================================================================

export type GitResult = { ok: true; stdout: string } | { ok: false; error: string };

/** Runs git in a directory with the given arguments. Never throws. */
export type GitRunner = (cwd: string, args: string[]) => Promise<GitResult>;

/** No repository setting may run a program while removal inspects it. */
const GIT_INSPECT_CONFIG = ['-c', 'core.fsmonitor=false'];

/** git with no shell, no optional locks (status may not write the index) and no prompt. */
export const runGit: GitRunner = (cwd, args) =>
  new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, ...GIT_INSPECT_CONFIG, ...args],
      {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr.trim().split('\n')[0] || err.message;
          resolve({ ok: false, error: `git ${args.join(' ')}: ${detail}` });
        } else {
          resolve({ ok: true, stdout });
        }
      },
    );
  });

interface WorktreeEntry {
  path: string;
  head: string | null;
  detached: boolean;
  bare: boolean;
  prunable: boolean;
}

/** `git worktree list --porcelain`: blocks separated by a blank line. */
export function parseWorktreeList(output: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  for (const block of output.split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((line) => line !== '');
    const first = lines[0];
    if (!first?.startsWith('worktree ')) continue;
    const head = lines.find((line) => line.startsWith('HEAD '))?.slice('HEAD '.length) ?? null;
    entries.push({
      path: first.slice('worktree '.length),
      head,
      detached: lines.includes('detached'),
      bare: lines.includes('bare'),
      prunable: lines.some((line) => line === 'prunable' || line.startsWith('prunable ')),
    });
  }
  return entries;
}

/** `git status --porcelain=v1 -z`: the path of each entry (a rename's source is skipped). */
export function parseStatusZ(output: string): string[] {
  const fields = output.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field.length < 4) continue;
    const xy = field.slice(0, 2);
    paths.push(field.slice(3));
    if (xy.includes('R') || xy.includes('C')) i++;
  }
  return paths;
}

/** `git ls-files --stage -z`: the paths whose mode is a gitlink (160000), the submodules. */
export function parseGitlinks(output: string): string[] {
  return output
    .split('\0')
    .filter((record) => record.startsWith('160000 '))
    .map((record) => record.slice(record.indexOf('\t') + 1));
}

const SHOWN = 5;

function sample(items: string[]): string {
  const shown = items.slice(0, SHOWN).join(', ');
  return items.length > SHOWN ? `${shown} (+${items.length - SHOWN} more)` : shown;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Files git ignores in one tree, which removal deletes but does not count as work. */
export interface IgnoredSummary {
  where: string;
  entries: string[];
}

/**
 * Whether a path exists, not following a link. Only ENOENT and ENOTDIR mean missing; any other
 * failure is `cannotCheck` with its code, which removal refuses rather than read as missing.
 */
export type Presence = 'present' | 'missing' | { cannotCheck: string };

export function presenceNoFollow(p: string): Presence {
  try {
    fs.lstatSync(p);
    return 'present';
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    return { cannotCheck: code ?? (err as Error).message };
  }
}

interface InspectContext {
  git: GitRunner;
  presence: (p: string) => Presence;
  realpath: (p: string) => string;
  /** The workspace root, for naming trees relative to it. */
  workspaceRoot: string;
  /** The other workspaces Tower knows, to name one an outside worktree is. */
  otherWorkspaces: string[];
  refusals: string[];
  unsaved: string[];
  ignored: IgnoredSummary[];
  notes: Set<string>;
  builderWorktrees: string[];
}

const MAX_SUBMODULE_DEPTH = 8;

function samePath(a: string, b: string, realpath: (p: string) => string): boolean {
  return workspaceKey(path.resolve(realpath(a))) === workspaceKey(path.resolve(realpath(b)));
}

/** How the report names a tree: relative to the workspace when inside it. */
function nameOf(treePath: string, ctx: InspectContext): string {
  const root = workspaceKey(ctx.workspaceRoot);
  const tree = workspaceKey(path.resolve(ctx.realpath(treePath)));
  if (tree === root) return 'the workspace';
  return isWithin(root, tree) ? path.relative(root, tree) : tree;
}

async function countNotOnRemotes(ctx: InspectContext, repo: string, revision: string): Promise<number | string> {
  const result = await ctx.git(repo, ['rev-list', '--count', revision, '--not', '--remotes']);
  if (!result.ok) return result.error;
  const count = Number.parseInt(result.stdout.trim(), 10);
  return Number.isNaN(count) ? `git rev-list printed ${JSON.stringify(result.stdout.trim())}` : count;
}

/** One worktree's uncommitted work, detached commits, ignored files and submodules. */
async function inspectWorktree(entry: WorktreeEntry, repo: string, ctx: InspectContext, depth: number): Promise<void> {
  const where = nameOf(entry.path, ctx);

  const status = await ctx.git(entry.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']);
  if (!status.ok) {
    ctx.unsaved.push(`${where}: its changes cannot be checked (${status.error})`);
  } else {
    const changed = parseStatusZ(status.stdout);
    if (changed.length > 0) {
      ctx.unsaved.push(`${where}: ${plural(changed.length, 'uncommitted change or untracked file', 'uncommitted changes or untracked files')}: ${sample(changed)}`);
    }
  }

  if (entry.detached && entry.head !== null) {
    const count = await countNotOnRemotes(ctx, repo, entry.head);
    if (typeof count === 'string') ctx.unsaved.push(`${where}: its detached HEAD cannot be checked (${count})`);
    else if (count > 0) ctx.unsaved.push(`${where}: detached HEAD with ${plural(count, 'commit')} on no remote-tracking ref`);
  }

  const ignored = await ctx.git(entry.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  if (!ignored.ok) {
    // The report could not say what removal deletes beyond the tracked work: a git failure, so unsaved.
    ctx.unsaved.push(`${where}: its ignored files cannot be listed (${ignored.error})`);
  } else {
    const entries = ignored.stdout.split('\0').filter((e) => e !== '');
    if (entries.length > 0) ctx.ignored.push({ where, entries });
  }

  const staged = await ctx.git(entry.path, ['ls-files', '--stage', '-z']);
  if (!staged.ok) {
    ctx.unsaved.push(`${where}: its submodules cannot be listed (${staged.error})`);
    return;
  }
  for (const gitlink of parseGitlinks(staged.stdout)) {
    const submodule = path.join(entry.path, gitlink);
    // An uninitialized submodule has no repository of its own: nothing in it to lose.
    const initialized = ctx.presence(path.join(submodule, '.git'));
    if (initialized === 'missing') continue;
    if (initialized !== 'present') {
      ctx.refusals.push(`${path.join(submodule, '.git')} cannot be checked (${initialized.cannotCheck}), so whether the submodule ${nameOf(submodule, ctx)} holds work is not known`);
      continue;
    }
    if (depth >= MAX_SUBMODULE_DEPTH) {
      ctx.unsaved.push(`${nameOf(submodule, ctx)}: submodules nest deeper than ${MAX_SUBMODULE_DEPTH} levels and were not checked`);
      continue;
    }
    await inspectRepository(submodule, ctx, depth + 1);
  }
}

/** Every worktree, branch and stash of the repository whose top is `repo`, and its submodules. */
async function inspectRepository(repo: string, ctx: InspectContext, depth: number): Promise<void> {
  const where = nameOf(repo, ctx);
  const top = await ctx.git(repo, ['rev-parse', '--show-toplevel']);
  if (!top.ok) {
    ctx.unsaved.push(`${where}: not a git repository, or git failed (${top.error}); work that cannot be checked counts as unsaved`);
    return;
  }
  if (!samePath(top.stdout.trim(), repo, ctx.realpath)) {
    ctx.unsaved.push(`${where}: lies inside the repository at ${top.stdout.trim()}, not at the top of its own, so its work cannot be checked on its own`);
    return;
  }

  const remotes = await ctx.git(repo, ['remote']);
  if (!remotes.ok) {
    ctx.unsaved.push(`${where}: its remotes cannot be listed (${remotes.error})`);
  } else if (remotes.stdout.trim() === '') {
    ctx.notes.add(`${where === 'the workspace' ? 'The workspace' : where} has no remote, so every commit in it counts as unsaved.`);
  }

  const branches = await ctx.git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads']);
  if (!branches.ok) {
    ctx.unsaved.push(`${where}: its branches cannot be listed (${branches.error})`);
  } else {
    for (const ref of branches.stdout.split('\n').filter((line) => line !== '')) {
      const count = await countNotOnRemotes(ctx, repo, ref);
      const branch = ref.replace(/^refs\/heads\//, '');
      if (typeof count === 'string') ctx.unsaved.push(`${where}: branch ${branch} cannot be checked (${count})`);
      else if (count > 0) ctx.unsaved.push(`${where}: branch ${branch} has ${plural(count, 'commit')} on no remote-tracking ref`);
    }
  }

  const stashes = await ctx.git(repo, ['stash', 'list']);
  if (!stashes.ok) {
    ctx.unsaved.push(`${where}: its stashes cannot be listed (${stashes.error})`);
  } else {
    const count = stashes.stdout.split('\n').filter((line) => line !== '').length;
    if (count > 0) ctx.unsaved.push(`${where}: ${plural(count, 'stash entry', 'stash entries')}`);
  }

  const list = await ctx.git(repo, ['worktree', 'list', '--porcelain']);
  if (!list.ok) {
    ctx.unsaved.push(`${where}: its worktrees cannot be listed (${list.error})`);
    return;
  }
  // Whether deleting the workspace deletes the repository's git data, on which every worktree of it
  // depends: the common git directory lies inside the workspace (it is the main checkout).
  const holdsGitData = depth === 0 ? await holdsCommonGitDir(repo, ctx) : false;
  // git lists the repository's main checkout first. A submodule's main checkout is listed by its
  // git directory (`.git/modules/<path>`), not where it is checked out: when no entry is the
  // repository inspected, the first is, so its work is named and its own submodules found there.
  const entries = parseWorktreeList(list.stdout);
  if (entries.length > 0 && !entries.some((entry) => samePath(entry.path, repo, ctx.realpath))) {
    entries[0] = { ...entries[0], path: repo };
  }
  for (const [index, entry] of entries.entries()) {
    // A bare entry has no files; a prunable one is gone from disk, with nothing left to lose.
    if (entry.bare || entry.prunable) continue;
    const presence = ctx.presence(entry.path);
    if (presence === 'missing') continue;
    if (presence !== 'present') {
      ctx.refusals.push(`${entry.path}, a worktree of ${where === 'the workspace' ? "the workspace's repository" : where}, cannot be checked (${presence.cannotCheck})`);
      continue;
    }
    const isInspected = samePath(entry.path, repo, ctx.realpath);
    if (!isInspected && depth === 0) {
      const name = nameOf(entry.path, ctx);
      if (isWithin(workspaceKey(ctx.workspaceRoot), workspaceKey(path.resolve(ctx.realpath(entry.path))))) {
        ctx.builderWorktrees.push(name);
      } else if (holdsGitData !== false) {
        ctx.refusals.push(outsideWorktreeRefusal(name, entry.path, holdsGitData, ctx));
      } else if (index === 0) {
        ctx.notes.add(
          `The workspace is a linked worktree; its repository's main checkout, ${name}, is not deleted (git keeps a stale `
          + 'worktree record, which `git worktree prune` clears), but it is checked too, so its unsaved work also counts.',
        );
      } else {
        ctx.notes.add(`The worktree ${name} lies outside the workspace and is not deleted; it is checked too, so its unsaved work also counts.`);
      }
    }
    await inspectWorktree(entry, repo, ctx, depth);
  }
}

/**
 * Whether the repository's common git directory lies inside the workspace, so that deleting the
 * workspace deletes it: true, false, or why it cannot be told (then it is taken as true, and a
 * worktree outside is refused).
 */
async function holdsCommonGitDir(repo: string, ctx: InspectContext): Promise<boolean | string> {
  const common = await ctx.git(repo, ['rev-parse', '--git-common-dir']);
  if (!common.ok) return common.error;
  const dir = path.resolve(repo, common.stdout.trim());
  return isWithin(workspaceKey(ctx.workspaceRoot), workspaceKey(path.resolve(ctx.realpath(dir))));
}

/**
 * A worktree of the workspace's repository that lies outside the workspace, while the workspace
 * holds the repository's git data (architect's ruling, 2 Dec 2026): deleting the workspace would
 * leave that checkout on disk without its git data, and a workspace Tower knows there broken with
 * its records intact. The filesystem nesting checks cannot see this. No flag overrides it.
 */
function outsideWorktreeRefusal(name: string, worktree: string, holdsGitData: true | string, ctx: InspectContext): string {
  const why = holdsGitData === true
    ? 'the workspace holds the git data it depends on, so deleting the workspace would leave it broken'
    : `whether the workspace holds the git data it depends on cannot be checked (${holdsGitData})`;
  const known = ctx.otherWorkspaces.some((other) => samePath(other, worktree, ctx.realpath));
  const first = known
    ? `It is a workspace Tower knows: remove it first with \`afx workspace remove ${name}\`.`
    : `Remove it first with \`git worktree remove ${name}\`.`;
  return `${name} is a worktree of the workspace's repository outside the workspace, and ${why}. ${first}`;
}

// ============================================================================
// The tree
// ============================================================================

/**
 * The calls the walk makes; injectable, so a test can stand in a mount point or a reparse point.
 * `readdir` gives each entry's kind as the directory listing has it: on Windows that marks every
 * reparse point as a link, from its attributes, where `lstat` reports only symlinks and junctions
 * as links. The walk needs both to agree.
 */
export interface TreeFs {
  lstat(p: string): Promise<{ isDirectory(): boolean; isSymbolicLink(): boolean; dev: number; size: number }>;
  readdir(p: string): Promise<Array<{ name: string; isSymbolicLink(): boolean }>>;
  readlink(p: string): Promise<string>;
  /**
   * The native real path: long names on Windows, as a junction's target reads. (`fs.promises.realpath`
   * is the native one: it calls libuv's realpath, unlike the callback `fs.realpath`.)
   */
  realpath(p: string): Promise<string>;
}

const nodeTreeFs: TreeFs = {
  lstat: (p) => fsp.lstat(p),
  readdir: (p) => fsp.readdir(p, { withFileTypes: true }),
  readlink: (p) => fsp.readlink(p),
  realpath: (p) => fsp.realpath(p),
};

/** `p`'s real path, or `p` itself when it has none (a dangling target). */
async function realOrSelf(treeFs: TreeFs, p: string): Promise<string> {
  try {
    return await treeFs.realpath(p);
  } catch {
    return p;
  }
}

/** A link in the tree: removed as a link; `target` as the link holds it, `outside` if it leads out. */
export interface TreeLink {
  path: string;
  target: string;
  outside: boolean;
}

/** What the walk found: what would be deleted, and every boundary deletion must not cross. */
export interface TreeFacts {
  files: number;
  directories: number;
  links: TreeLink[];
  bytes: number;
  /** Directories on another device than the root: mount points. */
  mountPoints: string[];
  /** Entries whose kind cannot be determined, each with the reason. */
  uncertain: string[];
  /** Entries the walk could not read, so it cannot vouch for what is under them. */
  unreadable: string[];
}

/**
 * Walk the tree: nothing is followed, no other device is entered, and no entry's kind is guessed.
 * A link (listing and `lstat` both say so) is recorded with its target and not entered.
 */
export async function walkTree(root: string, treeFs: TreeFs): Promise<TreeFacts> {
  const facts: TreeFacts = { files: 0, directories: 1, links: [], bytes: 0, mountPoints: [], uncertain: [], unreadable: [] };
  const rootDevice = (await treeFs.lstat(root)).dev;
  // Whether a link leads out is judged on real paths, so a short (8.3) or differently cased root
  // compares with a junction's long target. It is for the report: deletion never follows a link.
  const realRoot = await realOrSelf(treeFs, root);
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop()!;
    let listing: Array<{ name: string; isSymbolicLink(): boolean }>;
    try {
      listing = await treeFs.readdir(dir);
    } catch (err) {
      facts.unreadable.push(`${dir} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`);
      continue;
    }
    const entries = await Promise.all(listing.map(async (listed) => {
      const entryPath = path.join(dir, listed.name);
      try {
        return { entryPath, listedAsLink: listed.isSymbolicLink(), stats: await treeFs.lstat(entryPath) };
      } catch (err) {
        return { entryPath, error: (err as NodeJS.ErrnoException).code ?? (err as Error).message };
      }
    }));
    for (const entry of entries) {
      if ('error' in entry) {
        facts.unreadable.push(`${entry.entryPath} (${entry.error})`);
      } else if (entry.listedAsLink !== entry.stats.isSymbolicLink()) {
        facts.uncertain.push(entry.listedAsLink
          ? `${entry.entryPath} is a reparse point that is not a symlink or junction (its listing says link, lstat does not)`
          : `${entry.entryPath} is a link to lstat but not to its directory listing`);
      } else if (entry.stats.isSymbolicLink()) {
        try {
          const target = await treeFs.readlink(entry.entryPath);
          const leadsTo = await realOrSelf(treeFs, path.resolve(path.dirname(entry.entryPath), target));
          const outside = !isWithin(realRoot, leadsTo);
          facts.links.push({ path: entry.entryPath, target, outside });
        } catch (err) {
          facts.uncertain.push(`${entry.entryPath} is a link whose target cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`);
        }
      } else if (entry.stats.isDirectory()) {
        // Mount points are looked for among directories, which are what the walk would enter. A
        // file mounted over another (a bind mount) counts as a file: unlinking it fails busy,
        // which deletion reports as a part-way failure, keeping Tower's records.
        if (entry.stats.dev !== rootDevice) {
          facts.mountPoints.push(entry.entryPath);
        } else {
          facts.directories++;
          pending.push(entry.entryPath);
        }
      } else {
        facts.files++;
        facts.bytes += entry.stats.size;
      }
    }
  }
  return facts;
}

// ============================================================================
// The report
// ============================================================================

export interface RemovalReport {
  /** The directory: its real path while it exists, else as given, made absolute. */
  target: string;
  /**
   * How the argument was read: as a workspace's name (as `afx workspace list` prints it), as a
   * path, or not at all (refused as ambiguous before anything else was checked).
   */
  resolvedBy: 'name' | 'path' | null;
  /** The argument as written. */
  written: string;
  exists: boolean;
  /** The workspace as Tower keys its records; null when Tower does not know it. */
  workspacePath: string | null;
  /** Refused always, whatever the flags. */
  refusals: string[];
  /** Refused unless `--force`. */
  unsaved: string[];
  notes: string[];
  tree: TreeFacts | null;
  builderWorktrees: string[];
  ignored: IgnoredSummary[];
  /** Mail its agents sent that has not left yet, which the purge cancels; null when Tower does not say. */
  unsent: UnsentMail | null;
  /** Spec 2303: the Attention history that stays; null when there is none, or Tower does not say. */
  attentionKept: AttentionKept | null;
  /** Spec 2104 C7: the conversation folders its import created; null when it did not come by import. */
  importedConversations: ImportedConversations | null;
  /** Issue #2362: `--records-only`, which forgets Tower's records and touches nothing on disk. */
  recordsOnly: boolean;
  /** Issue #2362: with `--records-only`, why the target is a protected place; empty otherwise. */
  protectedPlace: string[];
}

/**
 * The conversation folders a workspace's import created (Spec 2104 C7). For a copy, removal
 * deletes them after the tree; once cut over, they are the workspace's own history and are kept.
 */
export interface ImportedConversations {
  /** Still a copy (not cut over). */
  copy: boolean;
  /** Every folder the import record lists. */
  folders: string[];
  /** Of a copy's folders, those already gone (an earlier run, or by hand); nothing to delete for them. */
  gone: string[];
}

/** Ask Tower: the check (`dryRun`), or the purge. Throws when Tower gives no answer of its own. */
export type TowerRemovalCall = (request: RemoveRecordsRequest) => Promise<RemoveRecordsResponse>;

export interface WorkspaceRemoveDeps {
  tower?: TowerRemovalCall;
  git?: GitRunner;
  treeFs?: TreeFs;
  /** Whether a path exists, not following a link (default {@link presenceNoFollow}). */
  presence?: (p: string) => Presence;
  /** Delete the tree. Default: link-safe, never crossing a device, never guessing an entry's kind. */
  removeTree?: (p: string) => Promise<void>;
  cwd?: string;
  homeDir?: string;
  agentFarmDir?: string;
  machineManagerHome?: string;
}

function realpathOr(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

type ResolvedTarget = { ok: true; path: string; by: 'name' | 'path' } | { ok: false; refusal: string };

/**
 * The directory the argument names (architect's ruling, 2 Dec 2026): a workspace's name, as
 * `afx workspace list` prints it, which Tower looks up as `afx send` looks up a workspace; or a
 * path from the working directory. This command deletes, so it never picks between the two: a
 * name that also leads, as a path, to something that exists and is not that workspace is
 * refused as ambiguous, and so is a name several workspaces answer to.
 */
async function resolveTarget(
  written: string,
  given: string,
  tower: TowerRemovalCall,
  presence: (p: string) => Presence,
): Promise<ResolvedTarget> {
  // No name holds a path separator, so this is a path, and Tower is not asked.
  if (path.isAbsolute(written) || /[\\/]/.test(written)) return { ok: true, path: given, by: 'path' };
  const answer = await tower({ workspacePath: given, dryRun: true, name: written });
  if (!answer.ok) throw new Error(`Tower refused the check: ${answer.error}`);
  if (!answer.dryRun) throw new Error('Tower answered the check with a purge result');
  const named = answer.check.named;
  if (named === undefined) throw new Error(`Tower did not look up "${written}" as a workspace's name`);

  const fullPath = 'Pass the full path of the one you mean.';
  if (named.ok) {
    const asPath = presence(given);
    if (asPath === 'missing') return { ok: true, path: named.workspacePath, by: 'name' };
    if (asPath !== 'present') {
      return {
        ok: false,
        refusal: `"${written}" is the name of the workspace ${named.workspacePath}, but whether it is also the path ${given} `
          + `from this directory cannot be checked (${asPath.cannotCheck}). ${fullPath}`,
      };
    }
    // The name and the path agree: the path, as written.
    if (samePath(given, named.workspacePath, realpathOr)) return { ok: true, path: given, by: 'path' };
    return {
      ok: false,
      refusal: `"${written}" is ambiguous: it is the name of the workspace ${named.workspacePath} (see \`afx workspace list\`), `
        + `and from this directory it is also the path ${given}. ${fullPath}`,
    };
  }
  if (named.code === 'AMBIGUOUS') return { ok: false, refusal: `${named.message} ${fullPath}` };
  return { ok: true, path: given, by: 'path' };
}

/**
 * Every check, run now: what would be deleted, and everything that blocks it. Changes nothing.
 * Throws only when Tower gives no answer, since then nothing can be said about what runs.
 * `recordsOnly` (Issue #2362): what forgetting the records alone needs, and nothing under the target.
 */
export async function inspectRemoval(
  workspace: string,
  deps: WorkspaceRemoveDeps = {},
  options: { recordsOnly?: boolean } = {},
): Promise<RemovalReport> {
  const recordsOnly = options.recordsOnly === true;
  const tower = deps.tower ?? towerRemovalCall();
  const git = deps.git ?? runGit;
  const asPath = path.resolve(deps.cwd ?? process.cwd(), expandHomePath(workspace));
  const presence = deps.presence ?? presenceNoFollow;
  const resolved = await resolveTarget(workspace, asPath, tower, presence);
  const given = resolved.ok ? resolved.path : asPath;

  const report: RemovalReport = {
    target: given,
    resolvedBy: resolved.ok ? resolved.by : null,
    written: workspace,
    exists: false,
    workspacePath: null,
    refusals: [],
    unsaved: [],
    notes: [],
    tree: null,
    builderWorktrees: [],
    ignored: [],
    unsent: null,
    attentionKept: null,
    importedConversations: null,
    recordsOnly,
    protectedPlace: [],
  };
  if (!resolved.ok) {
    report.refusals.push(resolved.refusal);
    report.notes.push('Nothing was inspected.');
    return report;
  }

  let stats: fs.Stats | null = null;
  try {
    stats = fs.lstatSync(given);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // Only ENOENT and ENOTDIR mean it is not there.
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      report.refusals.push(`${given} cannot be checked (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`);
      return report;
    }
  }
  if (stats !== null) {
    report.exists = true;
    if (stats.isSymbolicLink()) {
      report.refusals.push(`${given} is a symbolic link; give the workspace's own directory`);
      return report;
    }
    if (!stats.isDirectory()) {
      report.refusals.push(`${given} is not a directory`);
      return report;
    }
    report.target = fs.realpathSync(given);
  }
  const target = report.target;

  const homeDir = deps.homeDir ?? os.homedir();
  const guarded = protectedRefusals(target, {
    homeDir,
    agentFarmDir: deps.agentFarmDir ?? AGENT_FARM_DIR,
    machineManagerHome: deps.machineManagerHome ?? machineManagerHome(deps.agentFarmDir ?? AGENT_FARM_DIR),
  });
  if (recordsOnly) {
    if (guarded.length === 0) {
      report.refusals.push(
        `${target} is not at a protected place, and --records-only forgets only an entry at one: `
        + `\`afx workspace remove ${shellWord(target)}\` removes any other workspace, its directory first`,
      );
      report.notes.push('Nothing under it was inspected.');
      return report;
    }
    report.protectedPlace = guarded;
  } else if (guarded.length > 0) {
    report.refusals.push(...guarded);
    report.notes.push('Nothing under it was inspected.');
    report.notes.push(
      `If Tower lists it as a workspace, recorded before Tower refused these places, \`afx workspace remove ${shellWord(target)} --records-only\` `
      + 'makes Tower forget it and touches nothing on disk.',
    );
    return report;
  }

  const answer = await tower({ workspacePath: target, dryRun: true, ...(recordsOnly ? { recordsOnly: true } : {}) });
  if (!answer.ok) throw new Error(`Tower refused the check: ${answer.error}`);
  if (!answer.dryRun) throw new Error('Tower answered the check with a purge result');
  const check = answer.check;
  report.workspacePath = check.workspacePath;
  report.unsent = check.unsent ?? null;
  report.attentionKept = check.attentionKept ?? null;

  if (check.workspacePath === null) {
    report.refusals.push(
      isBuilderWorktreePath(target)
        ? `${target} is a builder worktree, never a workspace: \`afx cleanup\` removes builder worktrees`
        : `${target} is not a workspace Tower knows (see \`afx workspace list\` or \`afx machine\`)`,
    );
    report.notes.push('Nothing under it was inspected.');
    return report;
  }

  for (const remain of check.remains) report.refusals.push(`still running: ${remain}`);
  if (check.remains.length > 0) {
    report.notes.push(`Stop it first (\`cd ${target} && afx workspace stop\`), then check again; anything a stop leaves behind is listed here.`);
  }
  // Nothing on disk is touched, so neither the nesting nor anything under the target matters.
  if (recordsOnly) return report;

  report.refusals.push(...nestingRefusals(target, check.otherWorkspaces));

  if (check.importRecord !== undefined) {
    report.importedConversations = importedConversations(check.importRecord.copy, check.importRecord.conversationFolders, homeDir, presence, report.refusals);
  }

  if (!report.exists) {
    report.notes.push('The directory is already gone; only Tower\'s records of it remain.');
    return report;
  }

  const tree = await walkTree(target, deps.treeFs ?? nodeTreeFs);
  report.tree = tree;
  for (const mount of tree.mountPoints) report.refusals.push(`${mount} is a mount point (another file system); deletion never crosses one`);
  for (const uncertain of tree.uncertain) report.refusals.push(`${uncertain}: its kind cannot be determined, and removal never guesses`);
  for (const unreadable of tree.unreadable) report.refusals.push(`${unreadable} cannot be read, so what is under it cannot be checked`);

  const ctx: InspectContext = {
    git,
    presence,
    realpath: realpathOr,
    workspaceRoot: target,
    otherWorkspaces: check.otherWorkspaces,
    refusals: report.refusals,
    unsaved: report.unsaved,
    ignored: report.ignored,
    notes: new Set(),
    builderWorktrees: report.builderWorktrees,
  };
  await inspectRepository(target, ctx, 0);
  report.notes.push(...ctx.notes);
  report.notes.push('Unsaved work is judged from local state only: nothing was fetched, so a remote-tracking ref may be behind its remote.');
  return report;
}

/**
 * Spec 2104 C7: the import's conversation folders as removal treats them. A copy's are deleted, so
 * each must be a folder directly under this home's conversation root, the only place import
 * creates one, and its presence must be known; anything else is a refusal, and nothing is deleted.
 */
function importedConversations(
  copy: boolean,
  folders: readonly string[],
  homeDir: string,
  presence: (p: string) => Presence,
  refusals: string[],
): ImportedConversations {
  const gone: string[] = [];
  if (copy) {
    const root = conversationsRoot(homeDir);
    for (const folder of folders) {
      const name = path.basename(folder);
      if (folder !== path.join(root, name) || name === '' || name === '.' || name === '..') {
        refusals.push(`the import record lists ${folder}, which is not a folder directly under ${root}: removal deletes conversation folders only there`);
        continue;
      }
      const state = presence(folder);
      if (state === 'missing') gone.push(folder);
      else if (state !== 'present') refusals.push(`conversation folder ${folder} cannot be checked (${state.cannotCheck})`);
    }
  }
  return { copy, folders: [...folders], gone };
}

/** What the purge removes, for both forms of the command. */
const TOWER_RECORDS = "Tower's records of it: its registry entry (it is no longer listed), architect and builder records, "
  + 'file tabs, cron state and peer grants; messages still held for its agents are dismissed.';

/** The report as lines for a person. */
export function formatReport(report: RemovalReport, options: { force?: boolean }): string[] {
  const lines: string[] = [];
  // The full path first, whichever way the argument was read (architect's ruling, 2 Dec 2026).
  if (report.resolvedBy === 'name') lines.push(`Workspace "${report.written}": ${report.target}`);
  else if (report.resolvedBy === 'path') lines.push(`Path: ${report.target}`);
  if (report.recordsOnly) {
    lines.push(...formatRecordsOnly(report));
  } else {
    lines.push(...formatDeletion(report));
  }
  if (report.refusals.length > 0) {
    lines.push('Refused (no flag overrides these):');
    for (const refusal of report.refusals) lines.push(`  - ${refusal}`);
  }
  if (report.unsaved.length > 0) {
    lines.push(options.force ? 'Unsaved work (deleted anyway: --force):' : 'Unsaved work (refused unless --force):');
    for (const unsaved of report.unsaved) lines.push(`  - ${unsaved}`);
  }
  for (const note of report.notes) lines.push(note);
  return lines;
}

/** Issue #2362: what `--records-only` would forget, and that it touches nothing on disk. */
function formatRecordsOnly(report: RemovalReport): string[] {
  const lines: string[] = [];
  if (report.protectedPlace.length > 0) {
    lines.push(`It is at a protected place, so Tower neither starts it nor deletes it: ${report.protectedPlace.join('; ')}.`);
  }
  if (report.workspacePath !== null) {
    lines.push(`Would remove only ${TOWER_RECORDS}`);
    lines.push(`Nothing on disk is touched: not ${report.target}, nothing under it, no conversation folder.`);
    const unsent = formatUnsent(report.unsent);
    if (unsent !== null) lines.push(unsent);
    if (report.attentionKept !== null) lines.push(formatAttentionKept(report.attentionKept));
  }
  return lines;
}

/** What removal would delete: the tree, a copy's conversation folders, then Tower's records. */
function formatDeletion(report: RemovalReport): string[] {
  const lines: string[] = [];
  if (report.exists && report.tree !== null) {
    const tree = report.tree;
    lines.push(
      `Would delete ${report.target}, the whole tree: ${plural(tree.files, 'file')}, ${plural(tree.directories, 'directory', 'directories')}, `
      + `${plural(tree.links.length, 'link')} (removed as links, never followed), ${formatBytes(tree.bytes)}.`,
    );
    lines.push(...formatLinks(tree.links, report.target));
    if (report.builderWorktrees.length > 0) lines.push(`  Including builder worktrees: ${report.builderWorktrees.join(', ')}.`);
    for (const summary of report.ignored) {
      lines.push(`  Ignored by git in ${summary.where} (deleted, not counted as work): ${sample(summary.entries)}.`);
    }
  } else if (report.workspacePath !== null && !report.exists) {
    lines.push(`${report.target} is already gone; nothing on disk to delete.`);
  }
  lines.push(...formatImportedConversations(report.importedConversations));
  if (report.workspacePath !== null) {
    lines.push(`Then ${TOWER_RECORDS}`);
    const unsent = formatUnsent(report.unsent);
    if (unsent !== null) lines.push(unsent);
    if (report.attentionKept !== null) lines.push(formatAttentionKept(report.attentionKept));
  }
  return lines;
}

/** Spec 2104 C7: the import's conversation folders, as deleted (a copy) or kept (cut over). */
function formatImportedConversations(imported: ImportedConversations | null): string[] {
  if (imported === null || imported.folders.length === 0) return [];
  if (!imported.copy) {
    return [
      "Kept: the conversation folders its import created, which since its cutover are the workspace's own history:",
      ...imported.folders.map((folder) => `    ${folder}`),
    ];
  }
  return [
    'Then the conversation folders its import created (it is a copy, not cut over), deleted as the tree is:',
    ...imported.folders.map((folder) => `    ${folder}${imported.gone.includes(folder) ? ' (already gone)' : ''}`),
  ];
}

/**
 * Spec 2303: what removal keeps, before it and after it. Only questions asked on items that closed
 * before the history was kept have neither an item nor a request to count.
 */
function formatAttentionKept({ name, items, requests, followups }: AttentionKept): string {
  if (items === 0 && requests === 0 && !followups) return 'Kept: the questions and answers on its Attention items. They are not deleted.';
  const extra = followups ? `, plus ${plural(followups, 'follow-up')}` : '';
  return `Kept: its Attention history, ${plural(items, 'item')} and ${plural(requests, 'request')}${extra}. It is not deleted. `
    + `Read it with: afx attention history --workspace ${shellWord(name)}`;
}

/** The unsent mail the purge would cancel, as a line; null when there is none, or Tower does not say. */
function formatUnsent(unsent: UnsentMail | null): string | null {
  if (unsent === null) return null;
  const parts: string[] = [];
  if (unsent.peerMessages > 0) parts.push(`${plural(unsent.peerMessages, 'message')} waiting for another Tower`);
  if (unsent.delayedSends > 0) parts.push(`${plural(unsent.delayedSends, 'delayed send')} not yet due`);
  if (parts.length === 0) return null;
  return `Messages its agents sent that have not left yet are cancelled (dismissed, kept as history, never sent): ${parts.join(' and ')}.`;
}

/** How many links inside the tree the report lists by name; every link leading out is listed. */
const INSIDE_LINKS_LISTED = 20;

/**
 * The links the deletion removes as links, with their targets: every one that leads out of the
 * tree, then up to {@link INSIDE_LINKS_LISTED} of those that stay inside it (a pnpm install has
 * thousands), with a count of the rest.
 */
function formatLinks(links: readonly TreeLink[], root: string): string[] {
  const lines: string[] = [];
  const name = (link: TreeLink) => `    ${path.relative(root, link.path)} -> ${link.target}`;
  const outside = links.filter((link) => link.outside);
  const inside = links.filter((link) => !link.outside);
  if (outside.length > 0) {
    lines.push(`  ${plural(outside.length, 'link leads', 'links lead')} out of the tree; each is removed as a link, and what it points at is not touched:`);
    lines.push(...outside.map(name));
  }
  if (inside.length > 0) {
    lines.push(`  ${plural(inside.length, 'link points', 'links point')} inside the tree, removed as links:`);
    lines.push(...inside.slice(0, INSIDE_LINKS_LISTED).map(name));
    if (inside.length > INSIDE_LINKS_LISTED) lines.push(`    and ${inside.length - INSIDE_LINKS_LISTED} more inside the tree`);
  }
  return lines;
}

/** Whether the report blocks removal under these flags. */
export function isBlocked(report: RemovalReport, options: { force?: boolean }): boolean {
  return report.refusals.length > 0 || (report.unsaved.length > 0 && options.force !== true);
}

// ============================================================================
// The command
// ============================================================================

export interface WorkspaceRemoveOptions {
  workspace: string;
  yes?: boolean;
  force?: boolean;
  /** Tower's port; absent, `CODEV_TOWER_PORT`, else 4100 (Spec 2041). */
  port?: number;
  /** Issue #2362: forget Tower's records of an entry at a protected place; touch nothing on disk. */
  recordsOnly?: boolean;
  /** Issue #2362: `--a-human-explicitly-approved-this`, which `--records-only --yes` needs. */
  humanApproved?: boolean;
}

export type WorkspaceRemoveResult =
  | { outcome: 'dry-run'; report: RemovalReport }
  /** Issue #2362: `--records-only --yes`; nothing on disk was touched. */
  | { outcome: 'forgotten'; report: RemovalReport; purged: PurgeCounts }
  /** `conversationFoldersRemoved`: the copy's conversation folders this run deleted (Spec 2104 C7). */
  | { outcome: 'removed'; report: RemovalReport; purged: PurgeCounts; conversationFoldersRemoved: string[] };

/** Tower's purge route on `port` (absent: `CODEV_TOWER_PORT`, else 4100), as {@link TowerRemovalCall}. */
export function towerRemovalCall(port?: number): TowerRemovalCall {
  return async (request) => {
    const result = await new TowerClient({ port }).request<RemoveRecordsResponse>(REMOVE_RECORDS_ROUTE, {
      method: 'POST',
      body: JSON.stringify(request),
    });
    if (result.ok && result.data !== undefined) return result.data;
    const body = result.errorBody;
    if (body !== undefined && body.ok === false && typeof body.code === 'string' && typeof body.error === 'string') {
      return body as RemoveRecordsResponse;
    }
    if (result.status === 0) {
      throw new Error(`Tower is not answering (${result.error}); removal needs Tower, to check that nothing of the workspace runs`);
    }
    throw new Error(`Tower could not answer (${result.status}: ${result.error})`);
  };
}

/** What is left of a tree after a deletion failed part-way, for the report. */
function remainingEntries(target: string): string {
  try {
    const left = fs.readdirSync(target);
    return left.length === 0 ? `${target} (empty)` : `${target}: ${sample(left)}`;
  } catch {
    const presence = presenceNoFollow(target);
    if (presence === 'missing') return 'nothing';
    return presence === 'present' ? `${target} (cannot be listed)` : `${target} (cannot be checked: ${presence.cannotCheck})`;
  }
}

/** Why the report blocks the act, for the one-line refusal that ends the command. */
function blockedReason(report: RemovalReport, act: string): string {
  const n = report.refusals.length;
  return n > 0
    ? `${plural(n, 'check')} ${n === 1 ? 'blocks' : 'block'} ${act} ${report.target}`
    : `${report.target} has unsaved work (${plural(report.unsaved.length, 'item')}); --force removes it anyway, so ask its owner first`;
}

/**
 * `afx workspace remove <workspace> [--yes] [--force]`, or with `--records-only` (Issue #2362).
 * Throws, with the reason, on any refusal or failure.
 */
export async function workspaceRemove(options: WorkspaceRemoveOptions, deps: WorkspaceRemoveDeps = {}): Promise<WorkspaceRemoveResult> {
  if (options.recordsOnly) return forgetRecords(options, deps);
  if (options.humanApproved) {
    throw new Error(`${HUMAN_APPROVAL_FLAG} is for --records-only; removing a workspace with its directory does not take it. Nothing was deleted.`);
  }
  const tower = deps.tower ?? towerRemovalCall(options.port);
  const report = await inspectRemoval(options.workspace, { ...deps, tower });
  for (const line of formatReport(report, options)) console.log(line);

  if (isBlocked(report, options)) {
    throw new Error(`Refused: ${blockedReason(report, 'removing')}, listed above. Nothing was deleted.`);
  }
  if (!options.yes) {
    logger.info('Dry run: nothing was deleted. Run it again with --yes to delete; every check runs again then.');
    return { outcome: 'dry-run', report };
  }

  // Not null: an unknown workspace is refused above.
  const workspacePath = report.workspacePath!;
  const removeTree = deps.removeTree ?? ((p: string) => removeWorktreeDirectory(p, { stayOnDevice: true, checkKinds: true }));
  if (report.exists) {
    try {
      await removeTree(report.target);
    } catch (err) {
      throw new Error(
        `Deleting ${report.target} failed part-way: ${(err as Error).message}. What remains: ${remainingEntries(report.target)}. `
        + "Tower's records are kept, so the workspace stays listed; deal with the cause and run this again.",
      );
    }
  }

  // Spec 2104 C7: a copy's conversation folders, after the tree and before the records, so a run
  // that fails here keeps the import record that lists them and a second run finds them again.
  const imported = report.importedConversations;
  const conversationFoldersRemoved: string[] = [];
  for (const folder of imported?.copy ? imported.folders.filter((f) => !imported.gone.includes(f)) : []) {
    try {
      await removeTree(folder);
    } catch (err) {
      throw new Error(
        `${report.exists ? `${report.target} was deleted, but deleting` : 'Deleting'} the conversation folder ${folder} failed part-way: `
        + `${(err as Error).message}. What remains: ${remainingEntries(folder)}. `
        + "Tower's records are kept, so the workspace stays listed; deal with the cause and run this again.",
      );
    }
    conversationFoldersRemoved.push(folder);
  }

  const answer = await tower({ workspacePath });
  if (!answer.ok) {
    throw new Error(`${report.target} was deleted, but Tower kept its records: ${answer.error}. Run this again once that is resolved.`);
  }
  if (answer.dryRun) throw new Error('Tower answered the purge with a check');
  const p = answer.purged;
  logger.success(`Removed ${report.target}.`);
  if (conversationFoldersRemoved.length > 0) {
    logger.info(`Conversation folders its import created, deleted: ${conversationFoldersRemoved.join(', ')}.`);
  }
  logPurged(p);
  return { outcome: 'removed', report, purged: p, conversationFoldersRemoved };
}

/**
 * Issue #2362: `afx workspace remove <workspace> --records-only [--yes --a-human-explicitly-approved-this]`.
 * Tower forgets an entry at a protected place; nothing on disk is touched. Tower checks the place,
 * and that nothing of the workspace runs, again for itself before it purges.
 */
async function forgetRecords(options: WorkspaceRemoveOptions, deps: WorkspaceRemoveDeps): Promise<WorkspaceRemoveResult> {
  if (options.force) throw new Error('--force does not apply to --records-only, which deletes nothing on disk. Nothing was changed.');
  if (options.yes && !options.humanApproved) {
    throw new Error(
      `Refused: forgetting a workspace's records is a person's act, so --records-only --yes also needs ${HUMAN_APPROVAL_FLAG}, `
      + 'which a person adds; an agent never runs it on its own initiative. Nothing was changed.',
    );
  }
  const tower = deps.tower ?? towerRemovalCall(options.port);
  const report = await inspectRemoval(options.workspace, { ...deps, tower }, { recordsOnly: true });
  for (const line of formatReport(report, options)) console.log(line);

  if (isBlocked(report, options)) {
    throw new Error(`Refused: ${blockedReason(report, 'forgetting')}, listed above. Nothing was changed.`);
  }
  if (!options.yes) {
    logger.info(`Dry run: nothing was changed. A person forgets it with --yes ${HUMAN_APPROVAL_FLAG}; every check runs again then.`);
    return { outcome: 'dry-run', report };
  }

  // Not null: an unknown workspace is refused above.
  const answer = await tower({ workspacePath: report.workspacePath!, recordsOnly: true });
  if (!answer.ok) throw new Error(`Tower kept its records of ${report.target}: ${answer.error}. Nothing was changed.`);
  if (answer.dryRun) throw new Error('Tower answered the purge with a check');
  logger.success(`Tower forgot ${report.target}; nothing on disk was touched.`);
  logPurged(answer.purged);
  return { outcome: 'forgotten', report, purged: answer.purged };
}

/** What Tower's purge removed, kept and cancelled, as `afx workspace remove` prints it after either form. */
function logPurged(p: PurgeCounts): void {
  logger.info(
    `Tower's records removed: registry ${p.registry}, architects ${p.architects}, builders ${p.builders}, terminal sessions ${p.terminalSessions}, `
    + `file tabs ${p.fileTabs}, cron tasks ${p.cronTasks}, peer grants ${p.peerGrants}`
    + `${p.importRecords ? `, import record ${p.importRecords}` : ''}`
    + `${p.threadEntries ? `, questions and answers ${p.threadEntries}` : ''}`
    + `${p.requestsEnded ? `, ended requests ${p.requestsEnded}` : ''}`
    + `${p.trackRecords ? `, Track records ${p.trackRecords}` : ''}`
    + `${p.attentionSeen ? `, Attention items last compared ${p.attentionSeen}` : ''}`
    + `${p.attentionChanges ? `, Attention changes ${p.attentionChanges}` : ''}`
    + `${p.notifications ? `, notifications ${p.notifications}` : ''}; held messages dismissed ${p.heldMailDismissed}.`,
  );
  if (p.attentionKept !== undefined) logger.info(formatAttentionKept(p.attentionKept));
  if (p.cancelled !== undefined) {
    const c = p.cancelled;
    if (c.peerMessages > 0 || c.delayedSends > 0) {
      logger.info(`Unsent messages cancelled: ${plural(c.peerMessages, 'message')} for another Tower, ${plural(c.delayedSends, 'delayed send')}.`);
    }
    for (const id of c.peerMessagesInFlight) {
      logger.warn(
        `Message ${id} was being sent to another Tower at that moment, so its answer decides it. If it stays held, \`afx inbox dismiss ${id}\` ends it.`,
      );
    }
  }
}
