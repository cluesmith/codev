/**
 * #2322: what a build says it was made from, and when the installed one is not live.
 *
 * Every case is a folder laid out as the package is installed: `package.json`, and beside it a
 * `dist/` with the stamp the real `scripts/build-stamp.mjs` writes, or a broken one, or none.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodevBuild } from '@cluesmith/codev-types';
import { describeBuild, describeCommit, notLiveNotice, readInstalledBuild } from '../lib/build-info.js';

const STAMP_TOOL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../scripts/build-stamp.mjs');
const COMMIT = '0123abcdef0123abcdef0123abcdef0123abcdef';
const TREE = 'fedcba9876fedcba9876fedcba9876fedcba9876';

let root: string;
let dist: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'air-2322-'));
  dist = path.join(root, 'dist');
  fs.mkdirSync(dist);
  install('4.0.0');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function install(version: string, stamp?: unknown): void {
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version }));
  fs.rmSync(path.join(dist, 'build-stamp.json'), { force: true });
  if (stamp !== undefined) fs.writeFileSync(path.join(dist, 'build-stamp.json'), typeof stamp === 'string' ? stamp : JSON.stringify(stamp));
}

const stampOf = (extra: Record<string, unknown> = {}) => ({
  tree: TREE, commit: COMMIT, uncommitted: false, builtAt: '2026-12-14T20:31:07.000Z', unknown: null, ...extra,
});

describe('what each stamp prints', () => {
  it.each([
    ['a commit', stampOf(), '4.0.0 · 0123abcde · built 2026-12-14 20:31Z'],
    ['a commit with uncommitted changes', stampOf({ uncommitted: true }), '4.0.0 · 0123abcde + uncommitted changes · built 2026-12-14 20:31Z'],
    ['an unknown tree, even beside a commit', stampOf({ tree: null, uncommitted: null, unknown: 'no git' }), '4.0.0 · commit not recorded · built 2026-12-14 20:31Z'],
    ['no commit', stampOf({ commit: null, uncommitted: null }), '4.0.0 · commit not recorded · built 2026-12-14 20:31Z'],
    ['a stamp from before the uncommitted field', stampOf({ uncommitted: undefined }), '4.0.0 · 0123abcde, uncommitted changes not recorded · built 2026-12-14 20:31Z'],
    ['no stamp', undefined, '4.0.0 · commit not recorded'],
  ])('%s', (_name, stamp, words) => {
    install('4.0.0', stamp);
    expect(describeBuild(readInstalledBuild(dist))).toBe(words);
  });

  it.each([['not JSON', '{"tree":'], ['not an object', '7']])('a stamp that is %s says it could not be read, and is no commit', (_name, text) => {
    install('4.0.0', text);
    const build = readInstalledBuild(dist);
    expect(describeCommit(build)).toBe('commit not recorded');
    expect(describeBuild(build)).toMatch(/^4\.0\.0 · commit not recorded \(its build stamp could not be read: .+\)$/);
  });
});

describe('installed but not live', () => {
  const started = (stamp?: unknown): CodevBuild => {
    install('4.0.0', stamp);
    return readInstalledBuild(dist);
  };

  it('says nothing while the installed files are the ones Tower started with, recorded or not', () => {
    expect(notLiveNotice(started(stampOf()), dist)).toBeNull();
    expect(notLiveNotice(started(), dist)).toBeNull();
  });

  it('names a newer build in one line, and is gone after a restart', () => {
    const running = started(stampOf());
    install('4.0.0', stampOf({ commit: TREE, builtAt: '2026-12-14T21:00:00.000Z' }));
    expect(notLiveNotice(running, dist)).toBe(
      'Installed but not live: the installed build (4.0.0 · fedcba987 · built 2026-12-14 21:00Z) is newer than the running Tower. A restart makes it live.',
    );
    expect(notLiveNotice(readInstalledBuild(dist), dist)).toBeNull();
  });

  it('a rebuild of the same commit is another build', () => {
    const running = started(stampOf());
    install('4.0.0', stampOf({ builtAt: '2026-12-14T21:00:00.000Z' }));
    expect(notLiveNotice(running, dist)).toContain('is newer than the running Tower');
  });

  it('never calls an older build, or one that cannot be dated, newer', () => {
    const running = started(stampOf());
    for (const stamp of [stampOf({ builtAt: '2026-12-01T00:00:00.000Z' }), undefined]) {
      install('3.9.0', stamp);
      const notice = notLiveNotice(running, dist);
      expect(notice).toContain('Installed but not live: the installed build (3.9.0');
      expect(notice).toContain('is not the one the running Tower started with');
    }
  });

  it('installed files that cannot be read are said to be so, with no path, not taken for a match or a change', () => {
    const running = started(stampOf());
    const words = 'Could not tell whether the installed build is live: ';
    install('4.0.0', '{"tree":');
    expect(notLiveNotice(running, dist)).toBe(`${words}build-stamp.json is not JSON`);
    install('4.0.0');
    fs.mkdirSync(path.join(dist, 'build-stamp.json'));
    expect(notLiveNotice(running, dist)).toMatch(/: build-stamp\.json: E[A-Z]+$/);
    fs.rmSync(path.join(root, 'package.json'));
    expect(notLiveNotice(running, dist)).toBe(`${words}package.json: ENOENT`);
    fs.writeFileSync(path.join(root, 'package.json'), '{"version":');
    expect(notLiveNotice(running, dist)).toBe(`${words}package.json: not readable`);
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    expect(notLiveNotice(running, dist)).toBe(`${words}package.json names no version`);
  });
});

describe('the stamp says whether the build had uncommitted changes', () => {
  let repo: string;

  function git(...args: string[]): string {
    return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf-8', stdio: 'pipe' }).trim();
  }
  function write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  /** The build's own call, then what the package would read. */
  function build(): CodevBuild {
    execFileSync(process.execPath, [path.join(repo, 'scripts/build-stamp.mjs'), 'write', path.join(dist, 'build-stamp.json')], { cwd: repo, stdio: 'pipe' });
    return readInstalledBuild(dist);
  }

  beforeEach(() => {
    repo = path.join(root, 'repo');
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    fs.copyFileSync(STAMP_TOOL, path.join(repo, 'scripts/build-stamp.mjs'));
    write('packages/a.ts', 'export const a = 1;\n');
    write('README.md', 'read me\n');
    write('codev/state/thread.md', 'notes\n');
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
  });

  it('none: nothing changed, or only what no build reads', () => {
    expect(build()).toMatchObject({ commit: git('rev-parse', 'HEAD'), uncommitted: false });
    write('codev/state/thread.md', 'more notes\n');
    write('.af-cron/watch.yaml', 'a stray file\n');
    expect(build().uncommitted).toBe(false);
  });

  it.each([
    ['an edit to a tracked file', () => write('README.md', 'changed\n')],
    ['a deleted tracked file', () => fs.rmSync(path.join(repo, 'packages/a.ts'))],
    ['a new file among the sources', () => write('packages/b.ts', 'export const b = 1;\n')],
  ])('some: %s', (_name, change) => {
    change();
    expect(build()).toMatchObject({ commit: git('rev-parse', 'HEAD'), uncommitted: true });
  });

  it('not recorded: built with no repository to ask', () => {
    fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true });
    const recorded = build();
    expect(recorded).toMatchObject({ commit: null, uncommitted: null, unreadable: null });
    expect(recorded.builtAt).not.toBeNull();
  });
});
