/**
 * Scratch repositories in which porch's git runs for real (Spec 1229).
 *
 * `useRealRepo()` gives each test a bare `origin`, and a clone of it (`checkout`) on `main`
 * whose `origin/HEAD` is recorded, as a clone of a non-empty repository has. For the test's
 * duration it sets `CODEV_PORCH_TEST_REAL_IO=1`, so porch's own git calls run; points git at an
 * empty global config with no system config and a fixed author and date; and points HOME at an
 * empty directory, so `~/.codev/config.json` and anything else read from home is absent.
 *
 * Setup runs git by absolute path. Nothing here reaches a network remote, a Tower, or the
 * developer's home directory.
 *
 * No forge either: porch's forge reads (`readPrState`) answer `not checked: no forge in this
 * test` unless the test injects its own reader with `setPrStateReaderForTests`, so a real-git
 * test never runs `gh`. The post-merge notice's once-per-process read is reset for each test.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, vi } from 'vitest';
import { createFixture, REAL_GIT, type Fixture } from '../../../check/__tests__/helpers/git-fixture.js';
import { setPrStateReaderForTests } from '../../../../lib/pr-state-read.js';
import { resetPostMergeNoticeForTests } from '../../post-merge-notice.js';

export interface RealRepo {
  /** Temp directory holding everything. */
  root: string;
  /** The bare repository `checkout` calls `origin`. */
  origin: string;
  /** A clone of `origin` on `main`, with `origin/HEAD` recorded. */
  checkout: string;
  /** Run git; throws on a non-zero exit. Returns stdout, untrimmed. */
  git(cwd: string, ...args: string[]): string;
  /** Run git; returns trimmed stdout, or null on a non-zero exit. */
  tryGit(cwd: string, ...args: string[]): string | null;
  /** Write files (relative path → content), commit them, and return the SHA. */
  commit(cwd: string, files: Record<string, string>, message: string): string;
  /** Create a bare repository named `name`, add it to `checkout` as remote `name`, push `main` to it. */
  addRemote(name: string): string;
  /** Create and check out `name` in `checkout`; `track` sets its upstream (`origin/main`, or `main` for `.`). */
  cutBranch(name: string, track?: string): void;
  /** Detach HEAD in `checkout` at its current commit. */
  detach(): void;
  /** Delete `refs/remotes/<remote>/HEAD` in `checkout`. */
  dropRemoteHead(remote?: string): void;
  /** The commit `branch` points at in the bare repository `bare`, or null when it does not exist. */
  tip(bare: string, branch: string): string | null;
}

export function useRealRepo(): () => RealRepo {
  let fixture: Fixture | null = null;
  let repo: RealRepo | null = null;

  beforeEach(() => {
    fixture = createFixture();
    const f = fixture;
    const home = path.join(f.root, 'home');
    fs.mkdirSync(home);
    for (const [key, value] of Object.entries(f.env)) vi.stubEnv(key, value);
    vi.stubEnv('CODEV_PORCH_TEST_REAL_IO', '1');
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    setPrStateReaderForTests(async () => ({ state: 'not checked', reason: 'no forge in this test' }));
    resetPostMergeNoticeForTests();

    const tryGit = (cwd: string, ...args: string[]): string | null => {
      try {
        return execFileSync(REAL_GIT, args, {
          cwd,
          env: { ...process.env, ...f.env },
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      } catch {
        return null;
      }
    };
    const checkout = f.clone('checkout');

    repo = {
      root: f.root,
      origin: f.origin,
      checkout,
      git: f.git,
      tryGit,
      commit: (cwd, files, message) => f.commit(cwd, files, message),
      addRemote(name) {
        const bare = path.join(f.root, `${name}.git`);
        f.git(f.root, 'init', '-q', '--bare', '-b', 'main', bare);
        f.git(checkout, 'remote', 'add', name, bare);
        f.git(checkout, 'push', '-q', name, 'main');
        return bare;
      },
      cutBranch(name, track) {
        if (track) f.git(checkout, 'switch', '-q', '-c', name, '--track', track);
        else f.git(checkout, 'switch', '-q', '-c', name);
      },
      detach() {
        f.git(checkout, 'switch', '-q', '--detach');
      },
      dropRemoteHead(remote = 'origin') {
        f.git(checkout, 'symbolic-ref', '-d', `refs/remotes/${remote}/HEAD`);
      },
      tip(bare, branch) {
        return tryGit(bare, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`);
      },
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    setPrStateReaderForTests(null);
    fixture?.cleanup();
    fixture = null;
    repo = null;
  });

  return () => {
    if (!repo) throw new Error('useRealRepo(): the repository exists only inside a test');
    return repo;
  };
}
