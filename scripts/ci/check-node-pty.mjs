// #2160: fail in seconds, right after `pnpm install`, when node-pty's native module cannot load,
// rather than minutes later as every test that opens a terminal failing.
//
// node-pty's own loader tries build/Release, build/Debug and prebuilds/<platform>-<arch> in turn
// and reports only the last error, usually "Cannot find module './prebuilds/linux-x64//pty.node'".
// That hides why the build that is there did not load. This check loads node-pty the way Codev
// does (resolved from packages/codev) and, when that fails, prints each build's own load error:
// in #2160 that was "version `GLIBC_2.42' not found".
//
// Usage: node scripts/ci/check-node-pty.mjs [package-dir]   (default: packages/codev)

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The builds node-pty's loader tries before its prebuilds, relative to the package. */
export const BUILDS = ['build/Release/pty.node', 'build/Debug/pty.node'];

export const CACHE_HINT =
  'A build that is present but does not load right after install usually came from a pnpm store ' +
  'saved on another runner image: the store cache key must name the image ' +
  '(.github/actions/install-deps, #2160).';

/**
 * Load node-pty as resolved from `packageDir`.
 * @returns {{ ok: boolean, lines: string[] }} what to print; `ok` false means it does not load.
 */
export function checkNodePty(packageDir) {
  const require = createRequire(path.join(packageDir, 'package.json'));
  let ptyDir;
  try {
    ptyDir = path.dirname(require.resolve('node-pty/package.json'));
  } catch (err) {
    return { ok: false, lines: [`node-pty is not installed for ${packageDir}: ${err.message}`] };
  }
  try {
    require('node-pty');
    return { ok: true, lines: [`node-pty loads (${ptyDir})`] };
  } catch (err) {
    const lines = [`node-pty does not load (${ptyDir}): ${err.message}`];
    for (const build of BUILDS) {
      const file = path.join(ptyDir, build);
      if (!existsSync(file)) {
        lines.push(`${build}: not present`);
        continue;
      }
      try {
        require(file);
        lines.push(`${build}: loads on its own`);
      } catch (buildErr) {
        lines.push(`${build}: ${buildErr.message}`);
      }
    }
    lines.push(CACHE_HINT);
    return { ok: false, lines };
  }
}

export function main(argv = process.argv.slice(2)) {
  const packageDir = path.resolve(argv[0] ?? path.join(repoRoot, 'packages', 'codev'));
  const { ok, lines } = checkNodePty(packageDir);
  if (ok) {
    console.log(lines.join('\n'));
    return 0;
  }
  console.error(lines.join('\n'));
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
