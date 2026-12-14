/**
 * One temp folder per test run, removed when the run ends (Issue #2293).
 *
 * Import this first in a vitest or Playwright config:
 *
 *   import '../../scripts/test-run-temp.mjs';
 *
 * The config is loaded by the run's main process before it starts any worker or web server. This
 * makes `codev-run-<pid>-XXXXXX` and points TMPDIR, TEMP and TMP at it, so everything the run's
 * processes make through `os.tmpdir()` or `mktemp` lands inside, and the main process removes it as
 * it exits: after a pass, a failure, a timeout, Ctrl-C or SIGTERM. Nothing is asked of a worker.
 * Vitest ends every worker with SIGTERM, so an `exit` hook inside one never runs, and a hook per
 * folder is lost whenever a worker is killed.
 *
 * A main process that is itself killed outright (SIGKILL, power loss) runs nothing. The next run
 * removes what it left: a run folder whose process no longer exists.
 *
 * A config loaded inside a run (a worker, or a nested run started by a test) uses that run's folder.
 *
 * On POSIX the folder is under /tmp whatever TMPDIR says: tests make Unix sockets in it, whose paths
 * must stay under 104 bytes on macOS, and macOS's per-user temp directory uses half of that.
 */

import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Names the run's folder to every process of the run. */
export const RUN_TEMP_ENV = 'CODEV_TEST_RUN_TEMP';

const RUN_FOLDER = /^codev-run-(\d+)-/;

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // another user's process, so it exists
  }
}

function remove(dir) {
  // Retried: a process the run started may still be writing as it is stopped.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function removeAbandonedRuns(parent) {
  for (const name of readdirSync(parent)) {
    const pid = RUN_FOLDER.exec(name)?.[1];
    if (!pid || isRunning(Number(pid))) continue;
    try {
      remove(join(parent, name));
    } catch (err) {
      console.error(`[test-run-temp] could not remove ${join(parent, name)}, left by an earlier run: ${err.message}`);
    }
  }
}

const inherited = process.env[RUN_TEMP_ENV];
if (!inherited || !existsSync(inherited)) {
  const parent = process.platform === 'win32' ? tmpdir() : '/tmp';
  removeAbandonedRuns(parent);

  const dir = mkdtempSync(join(parent, `codev-run-${process.pid}-`));
  for (const name of [RUN_TEMP_ENV, 'TMPDIR', 'TEMP', 'TMP']) process.env[name] = dir;

  process.on('exit', () => {
    try {
      remove(dir);
    } catch (err) {
      // The guard against this growing back: a run that leaves its folder is a failed run.
      console.error(`[test-run-temp] failed: this run left ${dir} behind: ${err.message}`);
      process.exitCode = 1;
    }
  });
}
