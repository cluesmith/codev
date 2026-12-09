/**
 * Spec 2104 (X2, "Archive contents"): which files of the workspace folder an export writes.
 *
 * Everything under the workspace path travels except dependency and build folders git
 * ignores, credential files git does not track (always), `.env*` files git does not track (unless
 * asked), `--exclude` matches, the
 * output file, and sockets, FIFOs and devices. A file git tracks travels whatever its name: the
 * archive carries `.git`, which holds its content already, and git on the copy then sees what it
 * saw (architect's ruling, 2026-12-08). The walk never follows a link: a symbolic link
 * travels as a link. Every exclusion a person would want to know about is reported, and so is
 * every `.env*` link, with whether its target travels (a builder folder's `.env` is often a
 * link to the workspace's, which dangles on the copy when that file is left out).
 */

import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, type Dirent, type Stats } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { compileIgnoreRule, type IgnoreRule } from '../../../lib/tree-snapshot.js';
import { DEPENDENCY_FOLDER_NAMES, credentialFileRule, isEnvFile } from '../workspace-archive/exclusions.js';

export interface WalkOptions {
  /** Carry `.env`, `.env.*` and `.envrc` files (`--include-env`). */
  includeEnv: boolean;
  /** `--exclude` patterns: gitignore-style, relative to the workspace path. */
  exclude: readonly string[];
  /** The archive being written, skipped when it lies inside the workspace. */
  outputPath?: string;
}

/** One entry of the workspace part, in write order (a folder before its contents). */
export type WalkEntry =
  | { type: 'directory'; relPath: string; absPath: string }
  | { type: 'file'; relPath: string; absPath: string; size: number }
  | { type: 'symlink'; relPath: string; absPath: string };

export type SpecialKind = 'socket' | 'FIFO' | 'block device' | 'character device';

/**
 * A `.env*` link and what its target does: `carried` travels too; `left-out` lies in the
 * workspace but does not travel (`targetPath` names it); `outside` lies outside the workspace,
 * which never travels; `missing` does not exist here either. Any but `carried` dangles on the copy.
 */
export interface EnvLink {
  path: string;
  linkTarget: string;
  target: 'carried' | 'left-out' | 'outside' | 'missing';
  /** The target's path in the workspace, for `carried` and `left-out`. */
  targetPath: string | null;
}

export interface WalkResult {
  entries: WalkEntry[];
  /**
   * Every credential-named file found, by the deny-list rule that matched: carried when git
   * tracks it (`tracked`), else left out.
   */
  credentialFiles: { path: string; rule: string; tracked: boolean }[];
  /**
   * Every `.env*` file found: carried when git tracks it (`tracked`) or with `includeEnv`, else
   * left out.
   */
  envFiles: { path: string; included: boolean; tracked: boolean }[];
  /** Every `.env*` symbolic link. It travels as a link (it holds a path, not a secret). */
  envLinks: EnvLink[];
  /** Dependency and build folders git ignores, with the bytes of the files in them. */
  folders: { path: string; bytes: number; partial: boolean }[];
  /** Paths left out by an `--exclude` pattern (the topmost match only). */
  patternExcluded: { path: string; pattern: string }[];
  /** Sockets, FIFOs and devices, skipped. */
  special: { path: string; kind: SpecialKind }[];
  /** True when the output file lay inside the workspace and was skipped. */
  outputFileSkipped: boolean;
}

export class ExcludePatternError extends Error {
  constructor(readonly pattern: string) {
    super(`--exclude ${JSON.stringify(pattern)} is not a pattern export can apply (empty, a comment, or a "!" negation)`);
    this.name = 'ExcludePatternError';
  }
}

export class WalkGitError extends Error {
  constructor(readonly repository: string, detail: string) {
    super(`git could not check ${repository}: ${detail}. Export stopped rather than guess which folders git ignores.`);
    this.name = 'WalkGitError';
  }
}

interface Pattern {
  source: string;
  rule: IgnoreRule;
}

/** git with no shell, no optional locks and no prompt; settings that run programs off. */
function git(repository: string, args: string[], input?: string): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('git', ['-C', repository, '-c', 'core.fsmonitor=false', ...args], {
    input,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error) throw new WalkGitError(repository, result.error.message);
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function nulSeparated(text: string): string[] {
  return text.split('\0').filter((s) => s.length > 0);
}

/**
 * The repository-relative paths among `paths` that git ignores. `paths` are relative to
 * `repository`; a folder's path ends in `/`. A folder holding a tracked file is not ignored
 * (git never reports it). Exit 1 means none is ignored; any other failure throws.
 */
function checkIgnored(repository: string, paths: readonly string[]): Set<string> {
  if (paths.length === 0) return new Set();
  const result = git(repository, ['check-ignore', '-z', '--stdin'], paths.map((p) => `${p}\0`).join(''));
  if (result.status === 1) return new Set();
  if (result.status !== 0) throw new WalkGitError(repository, result.stderr.trim() || `check-ignore exited ${result.status}`);
  return new Set(nulSeparated(result.stdout));
}

const LS_FILES_BATCH = 500;

/** The repository-relative paths among `paths` that git tracks. */
function checkTracked(repository: string, paths: readonly string[]): Set<string> {
  const tracked = new Set<string>();
  for (let i = 0; i < paths.length; i += LS_FILES_BATCH) {
    const batch = paths.slice(i, i + LS_FILES_BATCH);
    const result = git(repository, ['--literal-pathspecs', 'ls-files', '-z', '--', ...batch]);
    if (result.status !== 0) throw new WalkGitError(repository, result.stderr.trim() || `ls-files exited ${result.status}`);
    for (const p of nulSeparated(result.stdout)) tracked.add(p);
  }
  return tracked;
}

function relativeTo(repositoryRel: string, relPath: string): string {
  return repositoryRel === '' ? relPath : relPath.slice(repositoryRel.length + 1);
}

interface Candidate {
  relPath: string;
  /** The workspace-relative path of the repository it belongs to ('' for the workspace). */
  repository: string;
}

/**
 * Walk `root` (the workspace path) for export. Reads only: git is asked which folders it
 * ignores and which credential files it tracks, with optional locks off.
 */
export function walkWorkspace(root: string, opts: WalkOptions): WalkResult {
  const patterns: Pattern[] = opts.exclude.map((source) => {
    const rule = compileIgnoreRule(source);
    if (rule === null) throw new ExcludePatternError(source);
    return { source, rule };
  });
  const outputPath = opts.outputPath === undefined ? undefined : resolve(opts.outputPath);
  const result: WalkResult = {
    entries: [], credentialFiles: [], envFiles: [], envLinks: [], folders: [], patternExcluded: [], special: [],
    outputFileSkipped: false,
  };
  const envLinks: { relPath: string; absPath: string }[] = [];

  const excludedByPattern = (relPath: string, isDirectory: boolean): Pattern | undefined =>
    patterns.find((p) => (!p.rule.directoryOnly || isDirectory) && p.rule.regex.test(relPath));

  // Pass 1: find every dependency-folder candidate, without entering one, and ask each
  // repository once per round which of them it ignores. A candidate git does not ignore is
  // entered in the next round, since it may hold candidates of its own.
  const ignored = new Set<string>();
  let roots: { relPath: string; repository: string }[] = [{ relPath: '', repository: '' }];
  while (roots.length > 0) {
    const candidates: Candidate[] = [];
    for (const start of roots) discoverCandidates(root, start.relPath, start.repository, excludedByPattern, candidates);
    const byRepository = new Map<string, Candidate[]>();
    for (const c of candidates) byRepository.set(c.repository, [...(byRepository.get(c.repository) ?? []), c]);
    const kept: Candidate[] = [];
    for (const [repository, group] of byRepository) {
      const answer = checkIgnored(join(root, repository), group.map((c) => `${relativeTo(repository, c.relPath)}/`));
      for (const c of group) {
        const asked = `${relativeTo(repository, c.relPath)}/`;
        if (answer.has(asked)) ignored.add(c.relPath);
        else kept.push(c);
      }
    }
    roots = kept;
  }

  // Pass 2: emit, in order. A credential or `.env*` file is emitted in its place and dropped
  // afterwards unless git tracks it (or, for `.env*`, `includeEnv` carries it), so the write order
  // stays a folder before its contents.
  const credentialCandidates: { path: string; rule: string; repository: string }[] = [];
  const envCandidates: { path: string; repository: string }[] = [];
  const visit = (absDir: string, relDir: string, repository: string) => {
    const names = readdirSync(absDir).sort();
    for (const name of names) {
      const relPath = relDir === '' ? name : `${relDir}/${name}`;
      const absPath = join(absDir, name);
      const st = lstatSync(absPath);

      if (outputPath !== undefined && absPath === outputPath) {
        result.outputFileSkipped = true;
        continue;
      }
      const pattern = excludedByPattern(relPath, st.isDirectory());
      if (pattern !== undefined) {
        result.patternExcluded.push({ path: relPath, pattern: pattern.source });
        continue;
      }

      if (st.isDirectory()) {
        if (ignored.has(relPath)) {
          result.folders.push({ path: relPath, ...folderBytes(absPath) });
          continue;
        }
        result.entries.push({ type: 'directory', relPath, absPath });
        visit(absPath, relPath, isRepositoryRoot(absPath) ? relPath : repository);
      } else if (st.isSymbolicLink()) {
        result.entries.push({ type: 'symlink', relPath, absPath });
        if (isEnvFile(relPath)) envLinks.push({ relPath, absPath });
      } else if (st.isFile()) {
        const rule = credentialFileRule(relPath, () => readTextOrNull(absPath));
        if (rule !== null) {
          credentialCandidates.push({ path: relPath, rule, repository });
          result.entries.push({ type: 'file', relPath, absPath, size: st.size });
        } else if (isEnvFile(relPath)) {
          envCandidates.push({ path: relPath, repository });
          result.entries.push({ type: 'file', relPath, absPath, size: st.size });
        } else {
          result.entries.push({ type: 'file', relPath, absPath, size: st.size });
        }
      } else {
        result.special.push({ path: relPath, kind: specialKind(st) });
      }
    }
  };
  visit(root, '', '');

  const trackedEnv = trackedAmong(root, envCandidates);
  result.envFiles = envCandidates.map((c) => {
    const tracked = trackedEnv.has(c.path);
    return { path: c.path, included: tracked || opts.includeEnv, tracked };
  });
  const trackedCredentials = trackedAmong(root, credentialCandidates);
  result.credentialFiles = credentialCandidates.map((c) => ({
    path: c.path, rule: c.rule, tracked: trackedCredentials.has(c.path),
  }));
  const leftOut = new Set([
    ...result.envFiles.filter((e) => !e.included).map((e) => e.path),
    ...result.credentialFiles.filter((c) => !c.tracked).map((c) => c.path),
  ]);
  if (leftOut.size > 0) result.entries = result.entries.filter((e) => e.type !== 'file' || !leftOut.has(e.relPath));
  result.envLinks = envLinks.map((link) => classifyEnvLink(root, link, new Set(result.entries.map((e) => e.relPath))));
  return result;
}

/** The workspace-relative paths among `candidates` that their repository's git tracks. */
function trackedAmong(root: string, candidates: readonly { path: string; repository: string }[]): Set<string> {
  const byRepository = new Map<string, string[]>();
  for (const c of candidates) byRepository.set(c.repository, [...(byRepository.get(c.repository) ?? []), c.path]);
  const tracked = new Set<string>();
  for (const [repository, paths] of byRepository) {
    const answer = checkTracked(join(root, repository), paths.map((p) => relativeTo(repository, p)));
    for (const p of paths) if (answer.has(relativeTo(repository, p))) tracked.add(p);
  }
  return tracked;
}

/**
 * What an `.env*` link's target does, judged by real path, so a target reached through another
 * link inside the workspace is found where it is carried. A target that does not resolve is
 * `missing`; one that cannot be read for another reason stops the walk, rather than guess.
 */
function classifyEnvLink(root: string, link: { relPath: string; absPath: string }, carried: ReadonlySet<string>): EnvLink {
  const linkTarget = readlinkSync(link.absPath);
  let real: string;
  try {
    real = realpathSync(link.absPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return { path: link.relPath, linkTarget, target: 'missing', targetPath: null };
    throw err;
  }
  const rel = relative(realpathSync(root), real);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { path: link.relPath, linkTarget, target: 'outside', targetPath: null };
  }
  const targetPath = rel.split(sep).join('/');
  // '' is the workspace folder itself, which travels.
  return { path: link.relPath, linkTarget, target: targetPath === '' || carried.has(targetPath) ? 'carried' : 'left-out', targetPath };
}

/** Collect dependency-folder candidates under `startRel`, entering no candidate. */
function discoverCandidates(
  root: string,
  startRel: string,
  startRepository: string,
  excludedByPattern: (relPath: string, isDirectory: boolean) => Pattern | undefined,
  out: Candidate[],
): void {
  const stack: { relPath: string; repository: string }[] = [{ relPath: startRel, repository: startRepository }];
  while (stack.length > 0) {
    const { relPath: relDir, repository: parentRepository } = stack.pop()!;
    const absDir = join(root, relDir);
    const repository = isRepositoryRoot(absDir) ? relDir : parentRepository;
    let entries: Dirent[];
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue; // pass 2 reads every folder again and reports one it cannot read
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const relPath = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (excludedByPattern(relPath, true) !== undefined) continue;
      // git never ignores its own folder; a branch named `build/x` makes `.git/refs/heads/build`.
      if (entry.name === '.git') continue;
      if (DEPENDENCY_FOLDER_NAMES.has(entry.name)) out.push({ relPath, repository });
      else stack.push({ relPath, repository });
    }
  }
}

/** A folder holding a `.git` entry is a repository's top: the workspace, a worktree or a nested repository. */
function isRepositoryRoot(absDir: string): boolean {
  try {
    lstatSync(join(absDir, '.git'));
    return true;
  } catch {
    return false;
  }
}

/** The bytes of the regular files under `absDir`; `partial` when a part could not be read. */
function folderBytes(absDir: string): { bytes: number; partial: boolean } {
  let bytes = 0;
  let partial = false;
  const stack = [absDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      partial = true;
      continue;
    }
    for (const name of names) {
      const path = join(dir, name);
      let st: Stats;
      try {
        st = lstatSync(path);
      } catch {
        partial = true;
        continue;
      }
      if (st.isDirectory()) stack.push(path);
      else if (st.isFile()) bytes += st.size;
    }
  }
  return { bytes, partial };
}

function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function specialKind(st: Stats): SpecialKind {
  if (st.isSocket()) return 'socket';
  if (st.isFIFO()) return 'FIFO';
  if (st.isBlockDevice()) return 'block device';
  return 'character device';
}
