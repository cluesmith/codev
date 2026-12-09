/**
 * Spec 2104, Row validation (Containment): the one rule for a builder's worktree lying under
 * its workspace. Import refuses a row that breaks it; export warns about the same rows, so both
 * read it from here. A leaf module: export's row reader imports it without the validators.
 */

import path from 'node:path';

/** An absolute POSIX path written the one way: no `.`, `..`, doubled or trailing `/`. */
export function isPlainPosixPath(p: string): boolean {
  return p.startsWith('/') && !p.includes('\0') && path.posix.normalize(p) === p && (p === '/' || !p.endsWith('/'));
}

/** True when `worktree` lies under `workspacePath`, as import's Containment rule requires. */
export function worktreeInsideWorkspace(worktree: string, workspacePath: string): boolean {
  return isPlainPosixPath(worktree) && worktree.startsWith(`${workspacePath}/`);
}
