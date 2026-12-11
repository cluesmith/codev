/**
 * Write executable scripts for a test, and take macOS's first-run cost for them before the test's
 * clock starts (#2207).
 *
 * On macOS the first exec of a newly written executable file takes from about 0.3 s to over 2 s;
 * every later exec of the same file takes a few ms. The likely cause is the system's
 * execution-policy check of a new, unsigned file: the system log shows that check around a fresh
 * exec, but which service spends the time was not established. A test that writes a script and
 * runs it under a short limit, its own or vitest's 5 s default, races that first exec. Measured,
 * the cost follows the file itself (its inode), not its contents or its path:
 *
 *   - a rename, a hard link, or a symlink to a file that has run is fast; a copy is slow again;
 *   - a file that has run stays fast when rewritten in place, with other contents and a chmod;
 *     deleted and written again at the same path, it is slow again;
 *   - `sh <file>` reads the file and never execs it, so it never pays the cost.
 *
 * So each file is written first as a stub that exits at once, run once, and then given its real
 * contents in place. Call this from a hook, or before the timed call, never inside the part a
 * limit measures. The files are run concurrently: four take about as long as two in a row.
 *
 * Linux has no such cost and the extra run takes a few ms there; it still runs, so a broken helper
 * fails in CI too. Windows cannot exec a `#!` file, so there the files are only written.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';

const EXIT_AT_ONCE = '#!/bin/sh\nexit 0\n';

function runOnce(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`the warm-up run of ${file} ended with ${signal ?? `exit code ${code}`}`));
    });
  });
}

/** Write each file (absolute path → final contents) with mode 0755, its first run already taken. */
export async function writeWarmExecutables(files: Record<string, string>): Promise<void> {
  const paths = Object.keys(files);
  for (const file of paths) {
    fs.writeFileSync(file, EXIT_AT_ONCE);
    fs.chmodSync(file, 0o755); // writeFileSync's mode is narrowed by the umask
  }
  if (process.platform !== 'win32') await Promise.all(paths.map(runOnce));
  // In place: the same file, so it stays warm.
  for (const file of paths) fs.writeFileSync(file, files[file]);
}
