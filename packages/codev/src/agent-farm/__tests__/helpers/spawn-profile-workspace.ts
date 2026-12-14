/**
 * Spec 2178: a scratch workspace for driving the real `spawn()` on launch profiles.
 *
 * A git repository with the skeleton's roles and the protocols the suites spawn, `.builders/` and
 * `.codev/` ignored, HOME isolated (so no `~/.codev/config.json` reaches the config layers), and a
 * fake forge whose `issue-view` answers one issue without any network. Stand-ins named `codex`,
 * `agy`, `claude` and `opencode` are executables in their own directory that print the argv they
 * were run with as JSON and exit; profiles name them by absolute path, so R4h finds them and no
 * real agent program is ever looked up.
 *
 * The Tower client, the builder row and the sign-in checks are each test file's `vi.mock`: this
 * helper starts nothing. POSIX only (the stand-ins are `/bin/sh` scripts).
 */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeShScript } from '../../../__tests__/helpers/warm-executables.js';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..');

/** The issue the fake forge answers for any id. */
export const FORGE_ISSUE = { title: 'Profiles everywhere', body: 'The issue body.' };

export type StandIn = 'codex' | 'agy' | 'claude' | 'opencode';

export interface SpawnWorkspace {
  /** The workspace root (a real path). */
  ws: string;
  /** The absolute path of a stand-in program. */
  bin(name: StandIn): string;
  /** Write `.codev/config.json`: `config`, with the fake forge always configured. */
  writeConfig(config: Record<string, unknown>): void;
  /** The directories under `.builders/`, sorted. */
  worktrees(): string[];
  /** A file in worktree `dir`. */
  inWorktree(dir: string, file: string): string;
  /** A file's text in worktree `dir`. */
  read(dir: string, file: string): string;
  /** Add a real git worktree at `.builders/<dir>` on branch `builder/<dir>`, as a spawn leaves one. */
  addWorktree(dir: string): void;
  /** Remove everything this workspace made. */
  cleanup(): void;
}

/** Make the workspace and chdir into it; `cleanup` restores nothing but the files (callers restore cwd and HOME). */
export function makeSpawnWorkspace(prefix: string): SpawnWorkspace {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const ws = join(root, 'ws');
  const bins = join(root, 'bin');
  mkdirSync(join(ws, '.codev'), { recursive: true });
  mkdirSync(bins);
  for (const dir of ['roles', 'protocols/spir', 'protocols/bugfix', 'protocols/maintain']) {
    cpSync(join(REPO_ROOT, 'codev-skeleton', dir), join(ws, 'codev', dir), { recursive: true });
  }
  mkdirSync(join(ws, 'codev', 'specs'), { recursive: true });
  writeFileSync(join(ws, 'codev', 'specs', '42-profiles-everywhere.md'), '# Spec 42\n');

  const git = (...args: string[]) => execFileSync('git', args, { cwd: ws, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 'test@test.local');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(ws, '.gitignore'), '.builders/\n.codev/\n');
  git('add', '.gitignore', 'codev');
  git('commit', '-q', '-m', 'init');

  const printer = join(bins, 'print-argv.mjs');
  writeFileSync(printer, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  for (const name of ['codex', 'agy', 'claude', 'opencode'] as const) {
    writeShScript(join(bins, name), `#!/bin/sh\nexec "${process.execPath}" "${printer}" "$@"\n`);
  }

  const forge = join(root, 'fake-forge.cjs');
  writeFileSync(forge, `process.stdout.write(${JSON.stringify(JSON.stringify(FORGE_ISSUE))});\n`);
  const forgeConfig = { 'issue-view': `"${process.execPath}" "${forge}"`, 'issue-comment': 'true' };

  const workspace: SpawnWorkspace = {
    ws,
    bin: (name) => join(bins, name),
    writeConfig: (config) => {
      writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({ forge: forgeConfig, ...config }));
    },
    worktrees: () => (existsSync(join(ws, '.builders')) ? readdirSync(join(ws, '.builders')).sort() : []),
    inWorktree: (dir, file) => join(ws, '.builders', dir, file),
    read: (dir, file) => readFileSync(join(ws, '.builders', dir, file), 'utf8'),
    addWorktree: (dir) => git('worktree', 'add', '-q', join('.builders', dir), '-b', `builder/${dir}`),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
  workspace.writeConfig({});
  return workspace;
}
