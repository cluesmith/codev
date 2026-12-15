/**
 * What this Codev was built from (#2322), from the stamp `scripts/build-stamp.mjs` writes into
 * `dist/` and the package ships. Nothing here asks git: the installed program is in no repository,
 * so what the stamp does not say is "not recorded".
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CodevBuild } from '@cluesmith/codev-types';
import { version } from '../version.js';

/** `dist/` of the running package; `src/` when run from source, which carries no stamp. */
const BUILD_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STAMP_FILE = 'build-stamp.json';
/** As many characters as `local-install` names a commit with. */
const SHORT_COMMIT = 9;

type Recorded = Omit<CodevBuild, 'version'>;

const NOT_RECORDED: Recorded = { commit: null, uncommitted: null, builtAt: null, unreadable: null };

/** Why a read failed, with no path: `GET /api/version` answers without a key. */
function readFailure(file: string, err: unknown): string {
  return `${file}: ${(err as NodeJS.ErrnoException).code ?? 'not readable'}`;
}

function readStamp(dir: string): Recorded {
  let text: string;
  try {
    text = readFileSync(join(dir, STAMP_FILE), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return NOT_RECORDED;
    return { ...NOT_RECORDED, unreadable: readFailure(STAMP_FILE, err) };
  }
  let stamp: unknown;
  try {
    stamp = JSON.parse(text);
  } catch {
    return { ...NOT_RECORDED, unreadable: `${STAMP_FILE} is not JSON` };
  }
  if (typeof stamp !== 'object' || stamp === null) return { ...NOT_RECORDED, unreadable: `${STAMP_FILE} is not a stamp` };
  const { tree, commit, uncommitted, builtAt } = stamp as Record<string, unknown>;
  // With no source tree, the commit may not be what was built.
  const known = typeof tree === 'string' && typeof commit === 'string' && /^[0-9a-f]{40,64}$/.test(commit);
  return {
    commit: known ? commit : null,
    uncommitted: known && typeof uncommitted === 'boolean' ? uncommitted : null,
    builtAt: typeof builtAt === 'string' && !Number.isNaN(Date.parse(builtAt)) ? builtAt : null,
    unreadable: null,
  };
}

/** The build whose files are in `dir` now. Throws when the package's manifest cannot be read. */
export function readInstalledBuild(dir: string = BUILD_DIR): CodevBuild {
  let manifest: { version?: unknown } | null;
  try {
    manifest = JSON.parse(readFileSync(join(dir, '..', 'package.json'), 'utf-8'));
  } catch (err) {
    throw new Error(readFailure('package.json', err));
  }
  if (typeof manifest?.version !== 'string') throw new Error('package.json names no version');
  return { version: manifest.version, ...readStamp(dir) };
}

/** This process's build, read as it started: later installs do not change it. */
export const runningBuild: Readonly<CodevBuild> = { version, ...readStamp(BUILD_DIR) };

/**
 * Issue #2375: one opaque value that differs between any two builds (a version alone does not), for an
 * open page to tell whether the Tower it reached runs the build it was loaded from. Null for a build
 * whose stamp records no time, as one run from source, which has none: its pages are then never reloaded.
 */
export function buildId(build: CodevBuild): string | null {
  if (build.builtAt === null) return null;
  const recorded = JSON.stringify([build.version, build.commit, build.uncommitted, build.builtAt]);
  return createHash('sha256').update(recorded).digest('hex').slice(0, 16);
}

/** The commit in words: `565495393`, `565495393 + uncommitted changes`, or `commit not recorded`. */
export function describeCommit(build: CodevBuild): string {
  if (build.commit === null) return 'commit not recorded';
  const short = build.commit.slice(0, SHORT_COMMIT);
  if (build.uncommitted === null) return `${short}, uncommitted changes not recorded`;
  return build.uncommitted ? `${short} + uncommitted changes` : short;
}

/** `4.0.0 · 565495393 · built 2026-12-14 20:31Z`. */
export function describeBuild(build: CodevBuild): string {
  const when = build.builtAt === null ? [] : [`built ${new Date(build.builtAt).toISOString().slice(0, 16).replace('T', ' ')}Z`];
  const why = build.unreadable === null ? '' : ` (its build stamp could not be read: ${build.unreadable})`;
  return [build.version, `${describeCommit(build)}${why}`, ...when].join(' · ');
}

/** The one line for an `installed` build the `running` Tower is not serving. */
export function notLiveWords(running: CodevBuild, installed: CodevBuild): string {
  const newer = running.builtAt !== null && installed.builtAt !== null && Date.parse(installed.builtAt) > Date.parse(running.builtAt);
  const how = newer ? 'is newer than the running Tower' : 'is not the one the running Tower started with';
  return `Installed but not live: the installed build (${describeBuild(installed)}) ${how}. A restart makes it live.`;
}

/**
 * One line when the build installed now is not the `running` one, null when it is. Every install
 * writes its own stamp, so this holds from an install until the restart. Files that cannot be read
 * (an install under way, or one that moved) are said to be so, never taken for a match or a change.
 */
export function notLiveNotice(running: CodevBuild = runningBuild, dir: string = BUILD_DIR): string | null {
  let installed: CodevBuild;
  try {
    installed = readInstalledBuild(dir);
    if (installed.unreadable !== null) throw new Error(installed.unreadable);
  } catch (err) {
    return `Could not tell whether the installed build is live: ${(err as Error).message}`;
  }
  const same = installed.version === running.version && installed.commit === running.commit
    && installed.uncommitted === running.uncommitted && installed.builtAt === running.builtAt;
  return same ? null : notLiveWords(running, installed);
}
