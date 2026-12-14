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
 * A stub that a test makes again and again should use `writeShScript` instead (#2277). The check
 * takes new files one at a time for the whole machine, so under load each waits for every other
 * process's new files too, and hooks that warmed two files a test ran past their 10 s.
 *
 * Linux has no such cost and the extra run takes a few ms there; it still runs, so a broken helper
 * fails in CI too. Windows cannot exec a `#!` file, so there the files are only written.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const SH = '#!/bin/sh\n';
const RUN_BESIDE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run-beside.sh');

// One run as the helper loads, outside every test's time: the first in a new checkout takes the
// first-run cost for them all. Required, not imported: some tests that use this mock the import.
if (process.platform !== 'win32') {
  const { spawnSync } = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');
  const warmUp = spawnSync(RUN_BESIDE, { env: { ...process.env, CODEV_STUB_WARM_UP: '1' } });
  if (warmUp.status !== 0) throw new Error(`the warm-up run of ${RUN_BESIDE} failed`, { cause: warmUp.error });
  // Read-only, so a test that writes to its stub, and so through the link, fails instead of changing
  // the script every other test runs. Set here: git keeps no write permission.
  fs.chmodSync(RUN_BESIDE, 0o555);
}

/**
 * Write a `#!/bin/sh` script that can be executed at `file`, with no new executable file and so no
 * first-run cost, however many are written (#2277). `file` is a symlink to one committed script,
 * which runs the contents, written beside it as `<file>.body`, with `sh`: there `$0` is that path.
 * To change the script, call this again: writing to `file` itself fails, as the committed script is
 * made read-only. Nothing may chmod it.
 *
 * On Windows `file` is the script itself: Git Bash runs one by its path, and a symlink needs a
 * privilege there.
 */
export function writeShScript(file: string, script: string): void {
  if (!script.startsWith(SH)) throw new Error(`${file} must start with #!/bin/sh: its #! line is not what starts it`);
  if (process.platform === 'win32') {
    fs.writeFileSync(file, script);
    return;
  }
  fs.writeFileSync(`${file}.body`, script);
  fs.rmSync(file, { force: true });
  fs.symlinkSync(RUN_BESIDE, file);
}

/**
 * As {@link writeShScript}, for a stand-in written in JavaScript (CommonJS): `file` execs node on
 * `<file>.cjs`, so the program keeps the PID its caller started.
 */
export function writeNodeScript(file: string, source: string): void {
  fs.writeFileSync(`${file}.cjs`, source);
  writeShScript(file, `#!/bin/sh\nexec "${process.execPath}" "\${0%.body}.cjs" "$@"\n`);
}
