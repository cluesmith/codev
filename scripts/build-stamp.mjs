#!/usr/bin/env node
// The build stamp (#2118): which source tree a build was made from, so `local-install` can refuse
// to pack a build that no longer matches the checkout.
//
//   node scripts/build-stamp.mjs write <stamp-file>   written by the codev package's build, last
//   node scripts/build-stamp.mjs check <stamp-file>   exit 0 when the build matches the checkout,
//                                                     1 when it does not (or cannot be told),
//                                                     printing why
//
// The fingerprint is the git tree id of the working tree as it is now, committed or not,
// untracked files included (ignored ones, such as every dist/, left out), minus `codev/`: our
// instance's specs, plans and state are never part of a build, so editing them after a build
// does not make it stale. It is computed through a scratch index that starts empty, so the real
// index is never touched and every file's content is read (about a second for this repository).
// Starting from a copy of the real index would reuse git's file-stat cache, which misses an edit
// that keeps a file's size within the same second where git compares whole seconds: the build
// would then pass for current when it is not. Staging does write a loose object into the
// repository for each file not already in it, as `git add` would, which git's own gc prunes once
// nothing refers to it. Writing never fails a build: without git it records that the tree is unknown,
// and `check` then refuses with that reason.
//
// The stamp ships in the package and is what `codev doctor`, `afx status` and Tower show (#2322,
// `packages/codev/src/lib/build-info.ts`). `uncommitted` is for them: whether the build's sources
// differed from `commit`. It counts any tracked file (again without `codev/`) and, of the files the
// commit does not have, only those in the folders a build reads, so a stray note beside the
// packages does not mark a build made from committed sources.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function git(args, env = process.env) {
  return execFileSync('git', args, { cwd: repoRoot, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** The working tree's fingerprint, or throws when git cannot give one. */
function fingerprint() {
  const scratch = mkdtempSync(join(tmpdir(), 'codev-build-stamp-'));
  try {
    // An empty index: every file is read, none trusted from a stat cache (see the header).
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    git(['add', '-A', '--', '.'], env);
    git(['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', 'codev'], env);
    return git(['write-tree'], env);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function headCommit() {
  try {
    return git(['rev-parse', 'HEAD']);
  } catch {
    return null;
  }
}

/** Where a file the commit does not have can still enter a build. */
const BUILD_SOURCES = ['packages', 'apps', 'scripts', 'codev-skeleton'];

/** Whether `tree` (a {@link fingerprint}) holds changes `commit` does not; null when git cannot say. */
function hasUncommitted(commit, tree) {
  const differs = (filter, paths) => git(['diff-tree', '-r', '--name-only', `--diff-filter=${filter}`, commit, tree, '--', ...paths]) !== '';
  try {
    return differs('a', ['.', ':(exclude)codev']) || differs('A', BUILD_SOURCES);
  } catch {
    return null;
  }
}

const [mode, stampFile] = process.argv.slice(2);
if ((mode !== 'write' && mode !== 'check') || !stampFile) {
  console.error('usage: build-stamp.mjs write|check <stamp-file>');
  process.exit(2);
}

if (mode === 'write') {
  let tree = null;
  let unknown = null;
  try {
    tree = fingerprint();
  } catch (err) {
    unknown = `the source tree could not be read when it was built: ${String(err.message ?? err).split('\n')[0]}`;
  }
  const commit = headCommit();
  const uncommitted = commit === null || tree === null ? null : hasUncommitted(commit, tree);
  writeFileSync(stampFile, `${JSON.stringify({ tree, commit, uncommitted, builtAt: new Date().toISOString(), unknown }, null, 2)}\n`);
  process.exit(0);
}

// check
let stamp;
try {
  stamp = JSON.parse(readFileSync(stampFile, 'utf-8'));
} catch {
  console.error(`No build stamp at ${stampFile}: the packages were built before builds carried one, or not built at all.`);
  process.exit(1);
}
if (!stamp.tree) {
  console.error(`The build cannot be matched to the checkout: ${stamp.unknown ?? 'its stamp names no source tree'}.`);
  process.exit(1);
}
let now;
try {
  now = fingerprint();
} catch (err) {
  console.error(`The checkout's source tree could not be read: ${String(err.message ?? err).split('\n')[0]}`);
  process.exit(1);
}
if (now !== stamp.tree) {
  const at = stamp.commit ? ` at ${stamp.commit.slice(0, 9)}` : '';
  console.error(`The build (made${at}, ${stamp.builtAt}) does not match the checkout: sources changed since it was built.`);
  process.exit(1);
}
process.exit(0);
