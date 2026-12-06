/**
 * The agy CLI's binary, resolved without trusting a bare PATH lookup (#1323, #1338): the consult
 * lane's and `codev doctor`'s, and since Spec 2093 Tower's, which reports Gemini in its harness
 * checks. On its own, out of `consult/index.ts`, so Tower can use it without loading the consult
 * command's module graph into its own process.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { assertAgyLaneAllowedUnderTest } from '../../lib/test-env.js';
import { findOnHostPath, spawnableOnHost } from '../../lib/host-executable.js';
import { isWindows } from '../../lib/platform.js';

/**
 * Verify a path is the real headless `agy` CLI, not the Antigravity IDE
 * launcher. The IDE ships `~/.antigravity/.../bin/agy` as a symlink to the
 * Electron app binary (`Antigravity.app/.../antigravity`); resolving it and
 * launching it would open the IDE, never produce a `--print` review. We reject
 * by realpath WITHOUT executing anything (no risk of launching the GUI).
 */
export function isRealAgyCli(p: string): boolean {
  try {
    if (!fs.existsSync(p)) return false;
    const real = fs.realpathSync(p);
    if (real.includes('Antigravity.app')) return false;     // IDE app bundle
    if (/[/\\]antigravity(\.exe)?$/.test(real)) return false; // IDE launcher binary
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the real `agy` CLI binary deterministically — never trust a bare
 * PATH lookup (a stale shell or the IDE symlink shadows the CLI). Prefers the
 * official installer path, then a PATH `agy` verified not to be the IDE.
 * Returns null if no valid headless CLI is found.
 */
/**
 * Positively verify a candidate behaves like the real headless agy CLI by
 * running `--version` (read-only, fast). `isRealAgyCli` rejects the IDE launcher
 * by realpath; this adds behavioral verification for an *untrusted* PATH
 * candidate so we only run a binary proven to be the CLI.
 */
export function agyRespondsToVersion(bin: string): boolean {
  if (isWindows()) {
    const probe = spawnableOnHost(bin, ['--version']);
    const result = spawnSync(probe.command, probe.args, {
      encoding: 'utf-8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      windowsVerbatimArguments: probe.windowsVerbatimArguments,
    });
    return result.status === 0 && typeof result.stdout === 'string' && result.stdout.trim().length > 0;
  }
  try {
    // windows-console: POSIX only; Windows takes the hidden spawnSync above.
    const out = execSync(`"${bin}" --version 2>/dev/null`, { encoding: 'utf-8', timeout: 5000 }).trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

export function resolveAgyBin(): string | null {
  // Explicit override (advanced users / tests): use it if valid, never silently
  // fall back to a different binary the user didn't ask for.
  const override = process.env.CODEV_AGY_BIN;
  if (override) return isRealAgyCli(override) ? override : null;

  // Past this point we go looking for the developer's real install, so this is
  // the true chokepoint for the test-isolation guard (#1323) — not the spawn
  // sites. Resolution is not passive: the PATH branch below runs
  // `agyRespondsToVersion`, which *executes* the candidate binary. Guarding only
  // the spawn would still let a suite run the real agy.
  assertAgyLaneAllowedUnderTest();

  // Canonical install path — trusted location; realpath-reject the IDE only.
  const preferred = path.join(homedir(), '.local', 'bin', 'agy');
  if (isRealAgyCli(preferred)) return preferred;

  // A bare PATH `agy` is untrusted: require it to NOT be the IDE (realpath) AND
  // to behave like the headless CLI (`--version`) before we'll run it.
  if (isWindows()) {
    const found = findOnHostPath('agy');
    if (found && isRealAgyCli(found) && agyRespondsToVersion(found)) return found;
    return null;
  }
  try {
    // windows-console: POSIX only; Windows looks agy up on its PATH above, without a process.
    const found = execSync('command -v agy 2>/dev/null', { encoding: 'utf-8' }).trim();
    if (found && isRealAgyCli(found) && agyRespondsToVersion(found)) return found;
  } catch {
    // not on PATH
  }
  return null;
}
