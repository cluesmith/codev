/**
 * `afx cleanup` (#1950; on every removal since Spec 1448): copy a worktree's evidence out before it
 * is removed.
 *
 * Kept: every untracked file that is not ignored, and the ignored files matching the keep list
 * (`cleanup.keepIgnored` in `.codev/config.json`). Never kept: dependency and build output,
 * whatever the list says (both defined in `keep-list.ts`, which `codev check worktree` shares),
 * and symlinks (a worktree's links point back into the workspace, and
 * following one could copy a secret such as `.env`). `afx cleanup` does not copy a nested
 * repository either: the shared check lists it apart, and the verdict keeps the worktree for it
 * (#2347). Every copy is checked by SHA-256; any failure removes the partial kept folder (or,
 * copying into this worktree's own earlier copy, only its temporary files) and throws, so the
 * caller stops before removing anything.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { comparablePath, isBuilderScaffold } from './builder-scaffold.js';
import { isNeverKeep, isPorchLocalState } from './keep-list.js';

export { DEFAULT_KEEP_IGNORED, keepPatterns } from './keep-list.js';

export function keptDirFor(agentFarmDir: string, workspaceRoot: string, builderId: string): string {
  return join(agentFarmDir, 'kept', basename(workspaceRoot), builderId);
}

function gitList(worktree: string, args: string[]): string[] {
  const out = execFileSync('git', ['-C', worktree, 'ls-files', '--others', '-z', ...args], {
    encoding: 'utf-8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  return out.split('\0').filter(Boolean);
}

/**
 * For `listKeepCandidates` only: a directory entry (`dir/`, a nested repository) expands to the
 * files under it. `afx cleanup` never expands one; it keeps the worktree (#2347). Walked by hand
 * on purpose: `readdirSync({ recursive: true })` also returns directories and joins names
 * with `path.sep`, while this keeps regular files only and builds `/`-separated paths.
 */
function expand(worktree: string, rel: string): string[] {
  if (!rel.endsWith('/')) return [rel];
  return readdirSync(join(worktree, rel), { withFileTypes: true }).flatMap((entry) => {
    const child = rel + entry.name;
    if (entry.isDirectory()) return expand(worktree, `${child}/`);
    return entry.isFile() ? [child] : [];
  });
}

export interface KeepCandidates {
  /** Worktree-relative paths (`/`-separated), sorted; symlinks included for `keepFiles` to skip. */
  files: string[];
  /** How many matched but are dependency or build output, and so are never kept. */
  excluded: number;
}

export function listKeepCandidates(worktree: string, patterns: readonly string[]): KeepCandidates {
  const untracked = gitList(worktree, ['--exclude-standard']);
  const ignored = patterns.length
    ? gitList(worktree, ['--ignored', '--exclude-standard', '--', ...patterns.map((p) => `:(glob)${p}`)])
    : [];
  // Porch's own uncommitted state (Spec 2458) is not a candidate at all, so it is neither kept nor
  // counted among the dependency and build output in `excluded`.
  const all = [...new Set([...untracked, ...ignored])].flatMap((rel) => expand(worktree, rel)).filter((rel) => !isPorchLocalState(rel));
  const files = all.filter((rel) => !isNeverKeep(rel)).sort();
  return { files, excluded: all.length - files.length };
}

function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

export interface KeepResult {
  copied: number;
  skippedSymlinks: string[];
}

export interface KeepOptions {
  /**
   * `new` (the default): `keptDir` must not exist; it is created, and removed again on any
   * failure. `existing` (Spec 1448): copy into a folder that already holds this worktree's own
   * earlier copy, each file through a temporary file renamed over the old one; on failure only
   * those temporary files are removed, never the folder.
   */
  into?: 'new' | 'existing';
  copy?(src: string, dst: string): Promise<void>;
}

/** Copy `src` to `dst` and verify the copy by checksum. */
async function copyVerified(copy: (src: string, dst: string) => Promise<void>, src: string, dst: string, rel: string): Promise<void> {
  await copy(src, dst);
  const [expected, actual] = await Promise.all([sha256(src), sha256(dst)]);
  if (expected !== actual) {
    throw new Error(`checksum mismatch after copying ${rel} (source ${expected.slice(0, 12)}, copy ${actual.slice(0, 12)})`);
  }
}

/**
 * Copy `files` from `worktree` into `keptDir`, verifying each by checksum. In `new` mode (the
 * default) it refuses if `keptDir` exists, and on any failure the partial `keptDir` is removed
 * and the error rethrown. In `existing` mode see {@link KeepOptions.into}.
 */
export async function keepFiles(worktree: string, keptDir: string, files: readonly string[], options: KeepOptions = {}): Promise<KeepResult> {
  const copy = options.copy ?? ((src: string, dst: string) => copyFile(src, dst));
  const existing = options.into === 'existing';
  if (!existing && existsSync(keptDir)) throw new Error(`kept folder already exists: ${keptDir}`);
  mkdirSync(dirname(keptDir), { recursive: true });
  if (existing) mkdirSync(keptDir, { recursive: true });
  else mkdirSync(keptDir); // not recursive: a folder that appeared since the check fails here, atomically
  const result: KeepResult = { copied: 0, skippedSymlinks: [] };
  const temporaries: string[] = [];
  try {
    for (const rel of files) {
      const src = join(worktree, rel);
      if (lstatSync(src).isSymbolicLink()) {
        result.skippedSymlinks.push(rel);
        continue;
      }
      const dst = join(keptDir, rel);
      mkdirSync(dirname(dst), { recursive: true });
      if (existing) {
        const temp = `${dst}.tmp-${process.pid}`;
        temporaries.push(temp);
        await copyVerified(copy, src, temp, rel);
        renameSync(temp, dst);
        temporaries.pop();
      } else {
        await copyVerified(copy, src, dst, rel);
      }
      result.copied++;
    }
  } catch (err) {
    if (existing) for (const temp of temporaries) rmSync(temp, { force: true });
    else rmSync(keptDir, { recursive: true, force: true });
    throw err;
  }
  return result;
}

// =============================================================================
// Spec 1448: what `afx cleanup` keeps, and the kept folder's record
// =============================================================================

/** The keep-list files and spawn's regular files cleanup copies out of a worktree, each sorted. */
export interface CleanupKeepList {
  /** Part 2's keep-list files: the same list `codev check worktree` reports. */
  keep: string[];
  /** Spawn's own regular files (`.builder-prompt.txt` and the rest): they record what the builder was told. */
  scaffold: string[];
}

/**
 * What cleanup copies, read from the shared data checks' details: the `ignored` check's
 * keep-list files, plus the `uncommitted` check's scaffold files that are spawn's own files
 * (`isBuilderScaffold`) and regular files. Never a link, and never an entry spawn linked or copied
 * in from the main checkout (such as `.env`): those are the main checkout's files, not the
 * builder's.
 */
export function cleanupKeepList(worktree: string, checks: ReadonlyArray<{ id: string; details: Record<string, unknown> }>): CleanupKeepList {
  const detail = (id: string, key: string): string[] => {
    const value = checks.find((c) => c.id === id)?.details[key];
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  };
  const keep = [...detail('ignored', 'keep')].sort();
  const already = new Set(keep);
  const scaffold = detail('uncommitted', 'scaffold')
    .filter((rel) => isBuilderScaffold(rel) && !already.has(rel))
    .filter((rel) => {
      try {
        return lstatSync(join(worktree, ...rel.split('/'))).isFile();
      } catch {
        return false;
      }
    })
    .sort();
  return { keep, scaffold };
}

/** What a kept folder holds a copy of: written beside the folder only after a complete, verified copy. */
export interface KeptRecord {
  /** The worktree's path. */
  worktree: string;
  branch: string;
  /** The branch tip the rule judged. */
  tip: string;
  /** ISO-8601 time of the copy. */
  at: string;
}

/** The record beside a kept folder: `<dir>.kept.json`, outside it, so no copied file can collide with it. */
export function keptRecordFor(dir: string): string {
  return `${dir}.kept.json`;
}

export type KeptRecordRead = { ok: true; record: KeptRecord | null } | { ok: false; reason: string };

/** The record for `dir`: null when there is none; a file that is not a record is a failed read. */
export function readKeptRecord(dir: string): KeptRecordRead {
  const file = keptRecordFor(dir);
  let text: string;
  try {
    text = readFileSync(file, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, record: null };
    return { ok: false, reason: `could not read ${file}: ${(err as Error).message}` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: `${file} is not JSON` };
  }
  const r = value as Record<string, unknown> | null;
  const fields = ['worktree', 'branch', 'tip', 'at'] as const;
  if (typeof r !== 'object' || r === null || Array.isArray(r) || !fields.every((k) => typeof r[k] === 'string')) {
    return { ok: false, reason: `${file} is not a kept-folder record` };
  }
  return { ok: true, record: { worktree: r.worktree as string, branch: r.branch as string, tip: r.tip as string, at: r.at as string } };
}

/** Write the record for `dir` whole: to a temporary file beside it, then renamed over the old one. */
export function writeKeptRecord(dir: string, record: KeptRecord): void {
  const file = keptRecordFor(dir);
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(temp, file);
}

/**
 * Whether cleanup may copy into `dir`: there is nothing there, or it is this worktree's own
 * earlier copy (its record names this worktree, branch and tip). Anything else is `foreign`.
 */
export type KeptFolderState = { kind: 'none' } | { kind: 'own'; record: KeptRecord } | { kind: 'foreign'; why: string };

export function keptFolderState(dir: string, worktree: string, branch: string, tip: string): KeptFolderState {
  try {
    lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'none' };
    return { kind: 'foreign', why: `could not be read: ${(err as Error).message}` };
  }
  const read = readKeptRecord(dir);
  if (!read.ok) return { kind: 'foreign', why: read.reason };
  const { record } = read;
  if (record === null) return { kind: 'foreign', why: 'no record of what it holds' };
  if (comparablePath(record.worktree) !== comparablePath(worktree) || record.branch !== branch || record.tip !== tip) {
    return { kind: 'foreign', why: `its record names ${record.worktree} on ${record.branch} @ ${record.tip.slice(0, 7)}` };
  }
  return { kind: 'own', record };
}
