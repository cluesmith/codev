/**
 * Codev: View Diff — open a builder worktree's delta vs the default branch
 * as a single in-window multi-file diff editor (file list on the left,
 * matching VSCode's built-in "Working Tree" view).
 *
 * This replaces the previously-removed `review-diff.ts`, which drove the
 * same `vscode.changes` editor but resolved file content through `git:`
 * URIs. The `git:` scheme is owned by VSCode's built-in Git extension, and
 * that extension never discovers a worktree living inside the host repo's
 * `.gitignore`d `.builders/<id>/` directory — so it returned empty content
 * ("(N files)" in the title, "No Changed Files" in the body).
 *
 * The fix: never touch the `git:` scheme. The *base* (left) side is backed
 * by our own read-only `codev-diff:` TextDocumentContentProvider (the same
 * pattern as `view-issue.ts`'s `codev-issue:` scheme), populated by running
 * `git` directly against the worktree path; the *worktree* (right) side is
 * a plain `file:` URI. Nothing depends on the Git extension's repository
 * discovery.
 *
 * Base content is keyed by the immutable merge-base SHA, so VSCode's
 * content cache stays correct without a manual `onDidChange`. The right
 * side reads live from disk, so it always reflects committed + uncommitted
 * tracked changes (the full builder delta a reviewer wants mid-flight).
 */

import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as path from 'node:path';
import type { ConnectionManager } from '../connection-manager.js';
import { parseHunkRanges, parseUnifiedDiff } from '../diff-inject-ref.js';
import { setDiffInjectSession, upsertDiffInjectEntry, type DiffInjectSessionEntry } from '../diff-inject-codelens.js';
import { ensureDiffEditorCodeLens } from '../ensure-diff-codelens.js';
import { builderById } from '../builder-lookup.js';
import { issueRef } from '../issue-id.js';
import { DIFF_SCHEME, encodeDiffQuery, decodeDiffQuery, type DiffQuery, type DiffSide } from '../diff-query.js';

const execFileAsync = promisify(execFile);

export { DIFF_SCHEME, encodeDiffQuery, decodeDiffQuery };

// ── Pure helpers (exported for unit testing — no vscode/git dependency) ──

export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';

export interface ChangeEntry {
  status: ChangeStatus;
  /** Source path for renames/copies; null otherwise. */
  oldPath: string | null;
  /** Current path (the file as it lives in the worktree). */
  path: string;
}

/**
 * Parse `git diff --name-status -M <ref>` output. Rename/copy lines are
 * `R<score>\told\tnew`; everything else is `<status>\tpath`.
 */
export function parseNameStatus(stdout: string): ChangeEntry[] {
  return stdout
    .split('\n')
    .map(l => l.replace(/\r$/, ''))
    .filter(Boolean)
    .map(line => {
      const parts = line.split('\t');
      const status = parts[0]![0]! as ChangeStatus;
      if ((status === 'R' || status === 'C') && parts.length >= 3) {
        return { status, oldPath: parts[1]!, path: parts[parts.length - 1]! };
      }
      return { status, oldPath: null, path: parts[parts.length - 1]! };
    });
}

/**
 * Strip git's rename rendering from a `--numstat` path field:
 *   `src/{old => new}/f.ts` → `src/new/f.ts`
 *   `old/path => new/path`  → `new/path`
 */
export function normalizeNumstatPath(raw: string): string {
  const brace = raw.replace(/\{[^}]*? => ([^}]*?)\}/g, '$1');
  const arrow = brace.includes(' => ') ? brace.split(' => ').pop()! : brace;
  return arrow.trim();
}

/**
 * Paths whose `git diff --numstat -M <ref>` row is `-\t-\t…` (binary).
 */
export function parseBinaryPaths(numstat: string): Set<string> {
  const out = new Set<string>();
  for (const line of numstat.split('\n')) {
    const parts = line.split('\t');
    if (parts.length >= 3 && parts[0] === '-' && parts[1] === '-') {
      out.add(normalizeNumstatPath(parts.slice(2).join('\t')));
    }
  }
  return out;
}

export interface SideSpec {
  /** `base` → git blob at merge-base; `file` → on-disk worktree file;
   *  `head` → git blob at a second commit (a pull request's head);
   *  `empty` → empty doc; `binary` → "not shown" placeholder. */
  kind: 'base' | 'file' | 'head' | 'empty' | 'binary';
  /** Repo-relative path for `base`/`file` sides. */
  path?: string;
}

export interface ResourcePlan {
  /** New path — drives the file-list icon/label. */
  resourcePath: string;
  left: SideSpec;
  right: SideSpec;
}

/**
 * Decide, per changed file, what the left (original) and right (modified)
 * sides of the diff should be. Pure — no vscode/git.
 *
 * `rightKind` picks where the modified side comes from: `file` (the default,
 * a builder's live worktree) or `head` (a pull request's head commit, a
 * read-only blob).
 */
export function planResources(
  changes: ChangeEntry[],
  binaryPaths: Set<string>,
  rightKind: 'file' | 'head' = 'file',
): ResourcePlan[] {
  return changes.map(c => {
    const resourcePath = c.path;
    if (binaryPaths.has(c.path) || (c.oldPath && binaryPaths.has(c.oldPath))) {
      return { resourcePath, left: { kind: 'binary' }, right: { kind: 'binary' } };
    }
    switch (c.status) {
      case 'A':
        return { resourcePath, left: { kind: 'empty' }, right: { kind: rightKind, path: c.path } };
      case 'D':
        return { resourcePath, left: { kind: 'base', path: c.path }, right: { kind: 'empty' } };
      case 'R':
      case 'C':
        return {
          resourcePath,
          left: { kind: 'base', path: c.oldPath ?? c.path },
          right: { kind: rightKind, path: c.path },
        };
      default: // M, T, U
        return {
          resourcePath,
          left: { kind: 'base', path: c.path },
          right: { kind: rightKind, path: c.path },
        };
    }
  });
}

// ── codev-diff: content provider ────────────────────────────────────────

class DiffContentProvider implements vscode.TextDocumentContentProvider {
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    let q: DiffQuery;
    try {
      q = decodeDiffQuery(uri.query);
    } catch {
      return '';
    }
    if (q.empty) { return ''; }
    if (q.binary) { return '// Binary file — not shown\n'; }
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', q.wt, 'show', `${q.ref}:${q.path}`],
        { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      );
      return stdout;
    } catch {
      // File didn't exist at the base ref (e.g. added file) → empty side.
      return '';
    }
  }
}

const provider = new DiffContentProvider();

export function activateDiffView(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, provider),
  );
}

// ── URI construction (thin wrappers over the pure encoder) ──────────────

/**
 * Diff context for `diffUrisForChange`. `wt` + `ref` are the repository and the
 * base (merge-base) commit. A pull-request diff adds `headRef` (the head commit
 * the `head` side reads) and `prId`, which marks every side URI with the PR id
 * and its side so the document's identity is recoverable from the URI alone.
 */
export interface DiffUriContext {
  wt: string;
  ref: string;
  headRef?: string;
  prId?: string;
}

/** The PR marker fields for one side, or nothing for a builder diff. */
function prMarker(ctx: DiffUriContext, side: DiffSide): Pick<DiffQuery, 'pr' | 'side'> {
  if (ctx.prId === undefined) { return {}; }
  return { pr: ctx.prId, side };
}

function blobUri(wt: string, ref: string, repoPath: string, marker: Pick<DiffQuery, 'pr' | 'side'>): vscode.Uri {
  return vscode.Uri.from({
    scheme: DIFF_SCHEME,
    path: `/${repoPath}`,
    query: encodeDiffQuery({ wt, ref, path: repoPath, ...marker }),
  });
}

/**
 * An empty/binary side. A builder placeholder carries no repo or commit (its
 * query is unchanged). A PR placeholder carries the commit of its side — the
 * merge-base for `base`, the head for `head` — so even a deleted or binary
 * file's document identity (PR, commit, path, side) is recoverable from the URI.
 */
function placeholderUri(
  repoPath: string,
  kind: 'empty' | 'binary',
  marker: Pick<DiffQuery, 'pr' | 'side'>,
  commit = '',
): vscode.Uri {
  const q: DiffQuery = { wt: '', ref: commit, path: repoPath, [kind]: true, ...marker };
  return vscode.Uri.from({
    scheme: DIFF_SCHEME,
    path: `/${repoPath}`,
    query: encodeDiffQuery(q),
  });
}

function sideUri(spec: SideSpec, ctx: DiffUriContext, resourcePath: string, side: DiffSide): vscode.Uri {
  const marker = prMarker(ctx, side);
  let placeholderCommit = '';
  if (ctx.prId !== undefined) {
    if (side === 'base') {
      placeholderCommit = ctx.ref;
    } else {
      placeholderCommit = ctx.headRef ?? '';
    }
  }
  switch (spec.kind) {
    case 'file':
      return vscode.Uri.file(path.join(ctx.wt, spec.path!));
    case 'base':
      return blobUri(ctx.wt, ctx.ref, spec.path!, marker);
    case 'head':
      // No head commit → an empty side, never `git show :<path>` (the index).
      if (!ctx.headRef) { return placeholderUri(resourcePath, 'empty', marker, placeholderCommit); }
      return blobUri(ctx.wt, ctx.headRef, spec.path!, marker);
    case 'binary':
      return placeholderUri(resourcePath, 'binary', marker, placeholderCommit);
    default:
      return placeholderUri(resourcePath, 'empty', marker, placeholderCommit);
  }
}

/**
 * Left/right URIs for one changed file — the shared seam used by the
 * multi-file `vscode.changes` editor, the per-file `vscode.diff` opened from
 * the Builders tree, and the per-file pull-request diff. Left = base blob (or
 * empty/binary placeholder); right = the on-disk worktree file for a builder,
 * the head-commit blob for a pull request (or a placeholder for deletes/binary).
 */
export function diffUrisForChange(
  plan: ResourcePlan,
  ctx: DiffUriContext,
): { left: vscode.Uri; right: vscode.Uri } {
  return {
    left: sideUri(plan.left, ctx, plan.resourcePath, 'base'),
    right: sideUri(plan.right, ctx, plan.resourcePath, 'head'),
  };
}

// ── Git: a builder's delta vs the default branch ────────────────────────

export interface BuilderChanges {
  /** Branch name resolved from origin/HEAD (e.g. `main`); for titles. */
  defaultBranch: string;
  /** Immutable merge-base SHA used as the base-content cache key. */
  baseRef: string;
  changes: ChangeEntry[];
  binaryPaths: Set<string>;
}

/**
 * Resolve a builder worktree's full delta vs its default branch:
 * default branch (origin/HEAD, fallback `main`) → merge-base SHA (fallback
 * branch name) → `git diff --name-status -M` + `--numstat` against the
 * working tree (committed + uncommitted tracked changes).
 *
 * Throws on git failure so each caller picks its own UX — the command
 * surfaces a toast; the Builders tree shows a placeholder row.
 */
export async function getBuilderChanges(wt: string): Promise<BuilderChanges> {
  // Default branch from origin/HEAD; fall back to `main`.
  let defaultBranch = 'main';
  try {
    const { stdout } = await execFileAsync('git', [
      '-C', wt, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD',
    ], { windowsHide: true });
    const ref = stdout.trim().replace(/^origin\//, '');
    if (ref) { defaultBranch = ref; }
  } catch {
    // origin/HEAD not set — keep `main`.
  }

  // Merge-base SHA → immutable cache key for base content. Fall back to the
  // branch name if merge-base fails (e.g. unrelated histories).
  let baseRef = defaultBranch;
  try {
    const { stdout } = await execFileAsync('git', [
      '-C', wt, 'merge-base', defaultBranch, 'HEAD',
    ], { windowsHide: true });
    const sha = stdout.trim();
    if (sha) { baseRef = sha; }
  } catch {
    // keep defaultBranch
  }

  const [nameStatus, numstat] = await Promise.all([
    execFileAsync('git', ['-C', wt, 'diff', '--name-status', '-M', baseRef], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }),
    execFileAsync('git', ['-C', wt, 'diff', '--numstat', '-M', baseRef], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }),
  ]);
  return {
    defaultBranch,
    baseRef,
    changes: parseNameStatus(nameStatus.stdout),
    binaryPaths: parseBinaryPaths(numstat.stdout),
  };
}

/**
 * A pull request's changed files: commit-to-commit, merge-base → head, the
 * diff the forge shows. Never reads a working tree. Both commits must already
 * be present in `repo` (see `ensurePullRequestHead`). Throws on git failure.
 */
export async function getPullRequestChanges(
  repo: string,
  mergeBase: string,
  headSha: string,
): Promise<{ changes: ChangeEntry[]; binaryPaths: Set<string> }> {
  const [nameStatus, numstat] = await Promise.all([
    execFileAsync('git', ['-C', repo, 'diff', '--name-status', '-M', mergeBase, headSha], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }),
    execFileAsync('git', ['-C', repo, 'diff', '--numstat', '-M', mergeBase, headSha], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }),
  ]);
  return {
    changes: parseNameStatus(nameStatus.stdout),
    binaryPaths: parseBinaryPaths(numstat.stdout),
  };
}

// ── Command ─────────────────────────────────────────────────────────────

export async function viewDiff(
  connectionManager: ConnectionManager,
  builderIdArg: string | undefined,
): Promise<void> {
  const client = connectionManager.getClient();
  const workspacePath = connectionManager.getWorkspacePath();
  if (!client || !workspacePath || connectionManager.getState() !== 'connected') {
    vscode.window.showErrorMessage('Codev: Not connected to Tower');
    return;
  }

  const overview = await client.getOverview(workspacePath);
  const builders = overview?.builders ?? [];
  if (builders.length === 0) {
    vscode.window.showInformationMessage('Codev: No builders to diff');
    return;
  }

  const builder = builderIdArg
    ? builderById(overview, builderIdArg)
    : await pickBuilder(builders);
  if (!builder) {
    if (builderIdArg) {
      vscode.window.showErrorMessage(`Codev: No builder found for "${builderIdArg}"`);
    }
    return;
  }
  if (!builder.worktreePath) {
    vscode.window.showErrorMessage(`Codev: Builder ${builder.id} has no worktree on record`);
    return;
  }
  const wt = builder.worktreePath;

  let delta: BuilderChanges;
  try {
    delta = await getBuilderChanges(wt);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Codev: git diff failed — ${message}`);
    return;
  }
  const { defaultBranch, baseRef, changes, binaryPaths } = delta;

  if (changes.length === 0) {
    vscode.window.showInformationMessage(
      `Codev: No changes to review yet for ${issueRef(builder.issueId ?? builder.id)}`,
    );
    return;
  }

  const plans = planResources(changes, binaryPaths);

  const resources: Array<[vscode.Uri, vscode.Uri, vscode.Uri]> = plans.map(plan => {
    const { left, right } = diffUrisForChange(plan, { wt, ref: baseRef });
    return [
      vscode.Uri.file(path.join(wt, plan.resourcePath)),
      left,
      right,
    ];
  });

  // CodeLens "Forward to Builder" actions (#789): register the right-side fs
  // paths + owning builder now (no hunks yet) so symbol/file lenses and the
  // selection menu work as soon as a file is opened — without blocking the
  // editor on a git call.
  const filePlans = plans.filter(plan => plan.right.kind === 'file');
  setDiffInjectSession(
    filePlans.map(plan => ({
      fsPath: path.join(wt, plan.resourcePath),
      builderId: builder.id,
      relPath: plan.resourcePath,
      hunks: [],
      baseRef,
      worktreePath: wt,
    })),
  );

  await vscode.commands.executeCommand(
    'vscode.changes',
    `Reviewing ${issueRef(builder.issueId ?? builder.id)} (${defaultBranch} ↔ HEAD)`,
    resources,
  );

  // Fill per-hunk ranges after the editor is open; the provider's change event
  // refreshes the lenses. Non-fatal on git failure — symbol/file lenses remain.
  try {
    const { stdout: patch } = await execFileAsync(
      'git',
      ['-C', wt, 'diff', '-M', '--unified=3', baseRef],
      { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
    );
    const hunksByPath = parseUnifiedDiff(patch);
    setDiffInjectSession(
      filePlans.map(plan => ({
        fsPath: path.join(wt, plan.resourcePath),
        builderId: builder.id,
        relPath: plan.resourcePath,
        hunks: hunksByPath.get(plan.resourcePath) ?? [],
        baseRef,
        worktreePath: wt,
      })),
    );
  } catch {
    // keep the hunk-less entries already registered
  }
}

/**
 * Open one builder changed-file as a per-file `vscode.diff` and register its
 * inject-codelens session. This is the shared seam behind both the Builders
 * tree's `codev.openBuilderFileDiff` command (a single sidebar-row click) and
 * the cross-file navigation commands (`codev.diffNextFile` / `diffPreviousFile`,
 * #1060), so a navigated file opens exactly like a clicked one.
 *
 * The diff opens FIRST so it appears instantly; the lens registration + git
 * hunk computation happen after (the entry registers synchronously so the
 * symbol/file lenses render right away, and the hunk lenses refresh once git
 * resolves — #789). `showOptions` is forwarded to `vscode.diff`: navigation
 * passes `{ preview: true }` so a walk reuses one preview tab instead of piling
 * up a tab per file (#1060). The sidebar click passes nothing, preserving its
 * existing open behavior exactly.
 */
export async function openBuilderFileDiff(
  context: vscode.ExtensionContext,
  args: { worktreePath: string; baseRef: string; builderId: string; plan: ResourcePlan },
  showOptions?: vscode.TextDocumentShowOptions,
): Promise<void> {
  const { left, right } = diffUrisForChange(args.plan, { wt: args.worktreePath, ref: args.baseRef });
  const title = `${args.plan.resourcePath} (#${args.builderId})`;
  if (showOptions) {
    await vscode.commands.executeCommand('vscode.diff', left, right, title, showOptions);
  } else {
    await vscode.commands.executeCommand('vscode.diff', left, right, title);
  }
  await registerFileInjectSession({
    worktreePath: args.worktreePath,
    baseRef: args.baseRef,
    builderId: args.builderId,
    plan: args.plan,
  });
  // Offer to enable diffEditor.codeLens (off by default — VS Code hides CodeLens
  // in diff editors). After the open, so it never delays it.
  await ensureDiffEditorCodeLens(context);
}

/**
 * Register the inject-codelens entry for a single changed file — the per-file
 * `vscode.diff` opened from the Builders tree (`openBuilderFileDiff`). Mirrors
 * what `viewDiff` does for the whole delta, but for one file, so the "Forward
 * to Builder" lenses appear even when the reviewer opens a file diff without
 * first running View Diff. Symbol lenses resolve lazily in the provider; the
 * per-hunk ranges are computed here (non-fatal on git failure).
 */
export async function registerFileInjectSession(args: {
  worktreePath: string;
  baseRef: string;
  builderId: string;
  plan: ResourcePlan;
}): Promise<void> {
  // Deleted/binary files have no right-side `file:` document to host a lens.
  if (args.plan.right.kind !== 'file') { return; }
  const relPath = args.plan.resourcePath;
  const fsPath = path.join(args.worktreePath, relPath);
  // Register immediately with no hunks so the symbol/file lenses render right
  // away — the git hunk computation below must not gate them.
  upsertDiffInjectEntry({
    fsPath, builderId: args.builderId, relPath, hunks: [],
    baseRef: args.baseRef, worktreePath: args.worktreePath,
  });
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', args.worktreePath, 'diff', '-M', '--unified=3', args.baseRef, '--', relPath],
      { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
    );
    // Re-upsert with hunks; the provider's change event refreshes the lenses,
    // adding the per-hunk ones.
    upsertDiffInjectEntry({
      fsPath, builderId: args.builderId, relPath, hunks: parseHunkRanges(stdout),
      baseRef: args.baseRef, worktreePath: args.worktreePath,
    });
  } catch {
    // keep the symbol/file lenses already registered
  }
}

/**
 * Open one pull-request changed file as a read-only per-file `vscode.diff`:
 * merge-base blob ↔ head-commit blob, both `codev-diff:` documents.
 *
 * Deliberately registers NOTHING in the diff-inject registry and never offers
 * the diff CodeLens setting: a PR is not a builder, so the forward-to-builder
 * lenses, comment-for-builder ranges and the review queue (all keyed off that
 * registry) can't attach to it. `showOptions` is forwarded like
 * `openBuilderFileDiff`'s (navigation passes `{ preview: true }`).
 */
export async function openPullRequestFileDiff(
  args: { repo: string; prId: string; baseRef: string; headSha: string; plan: ResourcePlan },
  showOptions?: vscode.TextDocumentShowOptions,
): Promise<void> {
  const { left, right } = diffUrisForChange(args.plan, {
    wt: args.repo, ref: args.baseRef, headRef: args.headSha, prId: args.prId,
  });
  const title = `${args.plan.resourcePath} (PR #${args.prId})`;
  if (showOptions) {
    await vscode.commands.executeCommand('vscode.diff', left, right, title, showOptions);
  } else {
    await vscode.commands.executeCommand('vscode.diff', left, right, title);
  }
}

interface BuilderLike {
  id: string;
  issueId: string | null;
  issueTitle: string | null;
}

async function pickBuilder<T extends BuilderLike>(builders: T[]): Promise<T | undefined> {
  const picked = await vscode.window.showQuickPick(
    builders.map(b => ({
      label: `${issueRef(b.issueId ?? b.id)} ${b.issueTitle ?? ''}`,
      builder: b,
    })),
    { placeHolder: 'Select builder to diff against the default branch' },
  );
  return picked?.builder;
}
