/**
 * Bugfix #2118 — `scripts/local-install.sh`: `--prefix`, `--no-restart`, and the refusal of a
 * build that does not match the checkout.
 *
 * The real script and `scripts/build-stamp.mjs` run against a scratch git repository, with
 * stand-in `pnpm`, `npm`, `afx` and `codev` on PATH that only record how they were called (and,
 * for `npm install`, lay out the folders the script reads after it). Nothing is packed, installed,
 * downloaded or restarted. POSIX only: the script is bash.
 *
 * The stand-ins are the same for every case (each run's log and folders come from its env), so
 * they are written once, with their first run taken there (#2207): on macOS the first exec of a
 * new file can take over 2 s, and a case runs up to five stand-ins inside its 5 s.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { writeWarmExecutables } from './helpers/warm-executables.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const isWindows = process.platform === 'win32';

/** The bins `npm install --prefix` links into `<prefix>/bin`, from the warmed stand-ins in `$PREFIX_BIN_DIR`. */
const PREFIX_BIN_NAMES = ['codev', 'afx'];

const STUBS: Record<string, string> = {
  pnpm: 'echo "pnpm $*" >> "$STUB_LOG"\n',
  afx: 'echo "afx $*" >> "$STUB_LOG"\n',
  codev: 'echo 9.9.9-test\n',
  // `root -g [--prefix P]`, `uninstall`, `install -g [--prefix P] …`; install lays out the forge folder the script chmods.
  npm: `echo "npm $*" >> "$STUB_LOG"
prefix="$FAKE_GLOBAL"
prev=""
for a in "$@"; do [ "$prev" = "--prefix" ] && prefix="$a"; prev="$a"; done
case "$1" in
  root) echo "$prefix/lib/node_modules" ;;
  install)
    mkdir -p "$prefix/lib/node_modules/@cluesmith/codev/scripts/forge" "$prefix/bin"
    for b in codev afx; do ln -s "$PREFIX_BIN_DIR/$b" "$prefix/bin/$b"; done ;;
esac
`,
};

describe.skipIf(isWindows)('bugfix #2118: local-install', () => {
  let stubs: string;
  let root: string;
  let repo: string;
  let log: string;
  let fakeGlobal: string;
  let env: NodeJS.ProcessEnv;

  function git(...args: string[]): void {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, stdio: 'pipe' });
  }

  function stamp(): void {
    execFileSync('node', [path.join(repo, 'scripts/build-stamp.mjs'), 'write', path.join(repo, 'packages/codev/dist/build-stamp.json')], { cwd: repo, env, stdio: 'pipe' });
  }

  function install(...args: string[]): { status: number | null; out: string; calls: string[] } {
    const r = spawnSync('bash', [path.join(repo, 'scripts/local-install.sh'), ...args], { cwd: repo, env, encoding: 'utf-8' });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean) : [];
    return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
  }

  beforeAll(async () => {
    stubs = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2118-stubs-'));
    fs.mkdirSync(path.join(stubs, 'prefix-bin'));
    await writeWarmExecutables({
      ...Object.fromEntries(Object.entries(STUBS).map(([name, body]) => [path.join(stubs, name), `#!/bin/sh\n${body}`])),
      ...Object.fromEntries(PREFIX_BIN_NAMES.map((b) => [path.join(stubs, 'prefix-bin', b), `#!/bin/sh\necho ${b}-from-prefix "$@"\n`])),
    });
  });

  afterAll(() => {
    fs.rmSync(stubs, { recursive: true, force: true });
  });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2118-'));
    repo = path.join(root, 'repo');
    log = path.join(root, 'calls.log');
    fakeGlobal = path.join(root, 'global');
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    for (const f of ['local-install.sh', 'build-stamp.mjs']) fs.copyFileSync(path.join(REPO_ROOT, 'scripts', f), path.join(repo, 'scripts', f));
    env = {
      ...process.env,
      PATH: `${stubs}${path.delimiter}${process.env.PATH ?? ''}`,
      STUB_LOG: log,
      FAKE_GLOBAL: fakeGlobal,
      PREFIX_BIN_DIR: path.join(stubs, 'prefix-bin'),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    };
    fs.mkdirSync(path.join(repo, 'packages/codev/src'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'codev/state'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'packages/codev/src/a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(repo, 'codev/state/thread.md'), 'notes\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n*.tgz\n');
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    fs.mkdirSync(path.join(repo, 'packages/codev/dist'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('refuses when the packages carry no build stamp, naming pnpm build; nothing is installed', () => {
    const r = install();
    expect(r.status).toBe(1);
    expect(r.out).toContain("Run 'pnpm build' first");
    expect(r.calls.some((c) => c.startsWith('npm install'))).toBe(false);
  });

  it('refuses a build made before a source change (the pull-without-build case), and installs it with --allow-stale-build', () => {
    stamp();
    // An edit git's stat cache cannot see: same size, same mtime, ctime not consulted. Linux CI
    // met this by chance (an edit within the same second as the commit); the fingerprint must
    // read the file's content, not trust a stat cache.
    const file = path.join(repo, 'packages/codev/src/a.ts');
    const before = fs.statSync(file);
    git('config', 'core.trustctime', 'false');
    fs.writeFileSync(file, 'export const a = 2;\n');
    fs.utimesSync(file, before.atime, before.mtime);
    const refused = install();
    expect(refused.status).toBe(1);
    expect(refused.out).toContain('does not match the checkout');
    expect(refused.calls).toEqual([]);

    const forced = install('--allow-stale-build');
    expect(forced.status).toBe(0);
    expect(forced.out).toContain('installing anyway (--allow-stale-build)');
    expect(forced.calls.some((c) => c.startsWith('npm install -g'))).toBe(true);
  });

  it('a new commit of the same sources, or an edit under codev/, does not make the build stale', () => {
    stamp();
    fs.writeFileSync(path.join(repo, 'codev/state/thread.md'), 'more notes\n');
    git('commit', '-q', '--allow-empty', '-m', 'empty');
    expect(install('--no-restart').status).toBe(0);
  });

  it('by default: installs into the global prefix and restarts the Tower, as before', () => {
    stamp();
    const r = install();
    expect(r.status).toBe(0);
    const npm = r.calls.filter((c) => c.startsWith('npm'));
    expect(npm.every((c) => !c.includes('--prefix'))).toBe(true);
    expect(r.calls).toContain('afx tower stop');
    expect(r.calls).toContain('afx tower start');
    expect(r.out).toContain('Installed: 9.9.9-test');
  });

  it('--prefix: every npm call acts on that prefix, the Tower is left alone, and the binaries there are named', () => {
    stamp();
    const prefix = path.join(root, 'scratch-install');
    const r = install('--prefix', prefix);
    expect(r.status).toBe(0);
    const npm = r.calls.filter((c) => c.startsWith('npm'));
    expect(npm.length).toBeGreaterThanOrEqual(3);
    expect(npm.every((c) => c.includes(`--prefix ${prefix}`))).toBe(true);
    expect(r.calls.some((c) => c.startsWith('afx'))).toBe(false);
    expect(r.out).toContain(`Installed under ${prefix}: codev-from-prefix --version`);
    expect(r.out).toContain(`Binaries: ${prefix}/bin/codev and ${prefix}/bin/afx`);
    expect(fs.existsSync(path.join(fakeGlobal))).toBe(false);
  });

  it('--no-restart installs without touching the Tower', () => {
    stamp();
    const r = install('--no-restart');
    expect(r.status).toBe(0);
    expect(r.calls.some((c) => c.startsWith('afx'))).toBe(false);
    expect(r.out).toContain('Tower not restarted');
  });
});
