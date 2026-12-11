/**
 * A script that runs Codev's build (`dist/`) stops before loading any of it when the build is not there,
 * or was made from other sources than the checkout's, with one plain line naming `pnpm build`, not a
 * missing-module error or a result about old code (Spec 2136: the release runs the contract check,
 * perhaps from a fresh checkout). Such a script calls `requireBuild` as its first
 * statement and loads everything that reaches `dist/` after it, with `await import()`: Node resolves
 * every static import before the script's first statement runs, so a missing file named in one would
 * end the run there.
 *
 * Whether the build matches the checkout is the build stamp's answer (`scripts/build-stamp.mjs`, #2118):
 * `pnpm build` writes `dist/build-stamp.json` last, with the source tree it was made from. So a source
 * edited after the build, the contract check's own list of versions included, needs a build again.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BUILD_AGAIN = 'run `pnpm build` in packages/codev, then run this again.';

/** The line to stop with when any of `files` (paths under `dist`) is missing; null when all are there. */
export function missingBuild(dist: string, files: readonly string[]): string | null {
  const missing = files.filter(file => !existsSync(join(dist, file)));
  if (missing.length === 0) return null;
  const more = missing.length > 1 ? ` and ${missing.length - 1} more` : '';
  return `Codev is not built here (no dist/${missing[0]}${more}): ${BUILD_AGAIN}`;
}

/** The line to stop with when `dist` was not built from this checkout as it is now; null when it was. */
export function staleBuild(dist: string): string | null {
  const tool = resolve(dist, '../../../scripts/build-stamp.mjs');
  const check = spawnSync(process.execPath, [tool, 'check', join(dist, 'build-stamp.json')], { encoding: 'utf8' });
  if (check.status === 0) return null;
  const why = (check.error?.message ?? check.stderr).trim() || 'The build could not be checked against the checkout.';
  return `${why} To go on, ${BUILD_AGAIN}`;
}

/**
 * Stop the run, with that line, when any of `files` (paths under `dist`, the codev package's) is
 * missing, or the build does not match the checkout.
 */
export function requireBuild(script: string, dist: string, files: readonly string[]): void {
  const problem = missingBuild(dist, files) ?? staleBuild(dist);
  if (problem === null) return;
  console.error(`${script}: ${problem}`);
  process.exit(1);
}
