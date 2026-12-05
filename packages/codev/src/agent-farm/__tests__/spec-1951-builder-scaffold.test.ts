/**
 * Spec 1951 — spawn's scaffold files as one list, shared by `afx cleanup` and
 * `codev check worktree`, and the cleanup fix it carries (owner decision main-36): a worktree
 * holding only scaffold files, the write guard's included, is not dirty to cleanup.
 *
 * Evidence for the fix: cleanup reported "1 uncommitted file(s)" for two bugfix builders that
 * had nothing uncommitted. The one file was the write guard's `.claude/hooks/` directory,
 * which `git status --porcelain` lists as a directory and the old `.builder-` regex missed.
 * The notice also leaves out the entries spawn linked in from the main checkout, by the rule
 * the check uses (`isSpawnMade`). Since Spec 1448 cleanup reads that check itself.
 */

import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFakeHome } from '../../commands/check/__tests__/helpers/fake-home.js';
import { createFixture, type Fixture } from '../../commands/check/__tests__/helpers/git-fixture.js';
import { addBuilder, SCAFFOLD_FILES, writeFiles } from '../../commands/check/__tests__/helpers/worktree-fixture.js';
import { assessWorktreeLocal } from '../../commands/check/worktree.js';
import { uncommittedReasons } from '../lib/cleanup-verdict.js';
import { symlinkConfigFiles } from '../commands/spawn-worktree.js';
import { isBuilderScaffold, OPENCODE_CONFIG_RELPATH, SCAFFOLD_PATHS, spawnLinkTarget } from '../lib/builder-scaffold.js';
import { DEFAULT_KEEP_IGNORED, isNeverKeep, keepPatterns } from '../lib/keep-list.js';
import * as keepFiles from '../lib/keep-files.js';
import { BUILTIN_HARNESSES } from '../utils/harness.js';
import { GUARD_SCRIPT_RELPATH, GUARD_SETTINGS_RELPATH } from '../utils/worktree-write-guard.js';

describe('Spec 1951 — isBuilderScaffold', () => {
  it('matches root-level .builder-* files and the fixed scaffold paths', () => {
    for (const p of ['.builder-prompt.txt', '.builder-role.md', '.builder-start.sh', '.builder-session-id', '.builder-state.md', '.builder-reorient.md']) {
      expect(isBuilderScaffold(p), p).toBe(true);
    }
    for (const p of [GUARD_SCRIPT_RELPATH, GUARD_SETTINGS_RELPATH, OPENCODE_CONFIG_RELPATH]) expect(isBuilderScaffold(p), p).toBe(true);
  });

  it('matches nothing else: nested .builder-* names, other hook files, look-alikes', () => {
    for (const p of ['src/.builder-x', '.claude/hooks/other.cjs', '.claude/settings.json', '.builder', 'builder-x', 'codev/state/x_thread.md', '.claude/hooks/']) {
      expect(isBuilderScaffold(p), p).toBe(false);
    }
  });

  it('names every file a built-in harness writes into a worktree, so the two cannot drift', () => {
    const written = Object.values(BUILTIN_HARNESSES).flatMap((h) => h.getWorktreeFiles?.('role', '/w/.builder-role.md', '/w') ?? []);
    expect([...new Set(written.map((f) => f.relativePath))].sort()).toEqual([...SCAFFOLD_PATHS].sort());
  });
});

// Native Windows may make a hard link or a copy where POSIX makes a symlink; this is about links.
describe.skipIf(process.platform === 'win32')("Spec 1951 — spawnLinkTarget is the shape of every link spawn makes", { timeout: 30_000 }, () => {
  useFakeHome();
  let base: string;
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'spec-1951-links-')));
  });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  /** Every symbolic link under `dir`, worktree-relative and `/`-separated. */
  const linksUnder = (dir: string): string[] =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((rel) => lstatSync(join(dir, rel)).isSymbolicLink())
      .map((rel) => rel.split(sep).join('/'))
      .sort();

  it('symlinkConfigFiles: the built-in links and each worktree.symlinks entry point at spawnLinkTarget', () => {
    const root = join(base, 'main');
    const worktree = join(base, 'wt');
    const put = (rel: string): void => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), `${rel}\n`);
    };
    put('.env');
    put('.env.local');
    put('packages/web/.env');
    put('.codev/config.json');
    writeFileSync(join(root, '.codev/config.json'), JSON.stringify({ worktree: { symlinks: ['.env.local', 'packages/*/.env', '.local-data/'] } }));
    mkdirSync(worktree);

    symlinkConfigFiles({ workspaceRoot: root } as Parameters<typeof symlinkConfigFiles>[0], worktree);

    const made = linksUnder(worktree);
    expect(made).toEqual(['.codev/config.json', '.env', '.env.local', '.local-data', 'packages/web/.env']);
    for (const rel of made) {
      const abs = join(worktree, ...rel.split('/'));
      expect(resolve(dirname(abs), readlinkSync(abs)), rel).toBe(spawnLinkTarget(root, rel));
    }
    expect(relative(root, spawnLinkTarget(root, 'packages/web/.env'))).toBe(join('packages', 'web', '.env'));
  });
});

describe('Spec 1951 — keep-list.ts is the one definition keep-files.ts uses', () => {
  it('keep-files re-exports the same objects', () => {
    expect(keepFiles.DEFAULT_KEEP_IGNORED).toBe(DEFAULT_KEEP_IGNORED);
    expect(keepFiles.keepPatterns).toBe(keepPatterns);
  });

  it('isNeverKeep: any dependency or build-output segment', () => {
    expect(isNeverKeep('node_modules/x/index.js')).toBe(true);
    expect(isNeverKeep('codev/projects/8/node_modules/a.js')).toBe(true);
    expect(isNeverKeep('packages/x/dist/out.js')).toBe(true);
    expect(isNeverKeep('codev/projects/8/review.txt')).toBe(false);
    expect(isNeverKeep('distribution/notes.md')).toBe(false);
  });
});

// Spec 1448 replaced cleanup's own `git status` reader with the shared `uncommitted` check; its
// re-check before removal reads it through `assessWorktreeLocal`. The scaffold rule, links, hard
// links and copies are covered in check-worktree.test.ts (Scenario 17 and the spawn-link
// cases); these keep the main-36 evidence and the cases only this file pinned.
describe('Spec 1951 — the uncommitted check afx cleanup re-reads (main-36)', { timeout: 60_000 }, () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = createFixture();
  });
  afterEach(() => {
    fx.cleanup();
  });
  const reasons = async (dir: string): Promise<string[]> =>
    uncommittedReasons((await assessWorktreeLocal(dir, { cwd: fx.main, env: fx.env, keepIgnored: DEFAULT_KEEP_IGNORED })).uncommitted);

  it('only scaffold files, the write guard included: nothing uncommitted', async () => {
    const b = addBuilder(fx, 'bugfix-1');
    expect(SCAFFOLD_FILES).toContain(GUARD_SCRIPT_RELPATH);
    expect(await reasons(b.dir)).toEqual([]);
  });

  it('another file next to the write guard is data, counted by itself', async () => {
    const b = addBuilder(fx, 'bugfix-2');
    writeFiles(b.dir, { '.claude/hooks/mine.cjs': 'x\n' });
    expect(await reasons(b.dir)).toEqual(['1 uncommitted file: .claude/hooks/mine.cjs']);
  });

  it('a file whose name git would quote is counted, by its name', async () => {
    const b = addBuilder(fx, 'bugfix-3');
    writeFiles(b.dir, { 'my notes \u00e9.md': 'x\n' });
    expect(await reasons(b.dir)).toEqual(['1 uncommitted file: my notes \u00e9.md']);
  });

  it('git status failing is a reason, never "nothing uncommitted"', async () => {
    const b = addBuilder(fx, 'bugfix-4');
    const gitDir = fx.git(b.dir, 'rev-parse', '--git-dir').trim();
    writeFileSync(join(resolve(b.dir, gitDir), 'index'), 'not an index');
    const got = await reasons(b.dir);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/^uncommitted files could not be read: /);
  });
});
