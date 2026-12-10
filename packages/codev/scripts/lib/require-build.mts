/**
 * A script that runs Codev's build (`dist/`) stops before loading any of it when the build is not there,
 * with one plain line naming `pnpm build`, not a missing-module error (Spec 2136: the release runs the
 * contract check, perhaps from a fresh checkout). Such a script calls `requireBuild` as its first
 * statement and loads everything that reaches `dist/` after it, with `await import()`: Node resolves
 * every static import before the script's first statement runs, so a missing file named in one would
 * end the run there.
 *
 * Only that the files are there is checked, not that they were built from the sources beside them. A
 * file's time says when it was written, not what it was built from, and the Tower such a script starts
 * loads the other packages' builds as well. When `dist/build-stamp.json` is on main (added by PR #2187,
 * the batch PR), refuse here too a build whose stamp does not match the sources.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** The line to stop with when any of `files` (paths under `dist`) is missing; null when all are there. */
export function missingBuild(dist: string, files: readonly string[]): string | null {
  const missing = files.filter(file => !existsSync(join(dist, file)));
  if (missing.length === 0) return null;
  const more = missing.length > 1 ? ` and ${missing.length - 1} more` : '';
  return `Codev is not built here (no dist/${missing[0]}${more}): run \`pnpm build\` in packages/codev, then run this again.`;
}

/** Stop the run, with that line, when any of `files` (paths under `dist`) is missing. */
export function requireBuild(script: string, dist: string, files: readonly string[]): void {
  const problem = missingBuild(dist, files);
  if (problem === null) return;
  console.error(`${script}: ${problem}`);
  process.exit(1);
}
