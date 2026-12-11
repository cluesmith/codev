/**
 * Spec 1448 — afx cleanup's verdict (`evaluateCleanup`), read-only, on real scratch worktrees.
 *
 * Git is real: the `codev check` fixtures make a temp bare `origin`, a main clone with isolated
 * git config, and builder worktrees under `<main>/.builders/`. The forge is the `pr-search` /
 * `pr-view` override scripts. The process table, working directories and Tower's terminal list
 * are injected; HOME is a temp directory and the agent-farm directory is under the fixture, so
 * nothing reads or writes the real `.builders/`, `~/.agent-farm/global.db` or kept folder.
 *
 * Every evaluation is checked to have changed nothing (refs, HEAD, index, FETCH_HEAD and status
 * of the main checkout and the worktree, and no kept folder made) and to have run only
 * allow-listed read-only git argv.
 */

import { spawn as realSpawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/index.js', () => ({
  getGlobalDb: () => {
    throw new Error('test must not open global.db');
  },
}));
vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  TowerClient: class {
    constructor() {
      throw new Error('test must not reach Tower');
    }
  },
}));

import { assertGitArgvAllowed } from '../../commands/check/allow-list.js';
import { assessBranch, parseSubmoduleStatus } from '../../commands/check/worktree.js';
import { useFakeHome } from '../../commands/check/__tests__/helpers/fake-home.js';
import { createFixture, recordingSpawn, snapshotRepoState, type Fixture } from '../../commands/check/__tests__/helpers/git-fixture.js';
import { prViewOverride, writeConfig, type PrViewOverride } from '../../commands/check/__tests__/helpers/pr-fixture.js';
import {
  addBuilder,
  builderView,
  deleteRemoteBranch,
  mergeBuilder,
  prSearchOverride,
  SCAFFOLD_FILES,
  squashBuilder,
  writeFiles,
  type Builder,
  type PrSearchOverride,
} from '../../commands/check/__tests__/helpers/worktree-fixture.js';
import type { SpawnFn } from '../../commands/check/runner.js';
import type { ProcessCensusEntry } from '../../lib/platform/processes.js';
import { formatLimit } from '../../lib/platform/time-limit.js';
import { windowsShellperCmdline } from '../../terminal/__tests__/windows-cmdline-fixtures.js';
import type { Builder as BuilderRow } from '../types.js';
import { comparablePath } from '../lib/builder-scaffold.js';
import type { WorktreeTarget } from '../lib/cleanup-target.js';
import { CleanupFailure, evaluateCleanup, PROCESS_READ_LIMIT_MS, type CleanupVerdict, type VerdictDeps } from '../lib/cleanup-verdict.js';
import { keptDirFor, keptRecordFor, writeKeptRecord } from '../lib/keep-files.js';
import { formatHoldReason, readWorktreeList } from '../lib/worktree-hold.js';

const isWindows = process.platform === 'win32';
const s = (sha: string): string => sha.slice(0, 7);

const home = useFakeHome();
let fx: Fixture;
let view: PrViewOverride;
let search: PrSearchOverride;
let agentFarmDir: string;

beforeEach(() => {
  fx = createFixture();
  view = prViewOverride(fx);
  search = prSearchOverride(fx);
  agentFarmDir = path.join(fx.root, 'agent-farm');
  // Ignore rules every builder branch inherits: a keep-list folder and dependency output.
  fx.commit(fx.main, { '.gitignore': 'tmp/\nnode_modules/\n' }, 'ignore rules');
  fx.git(fx.main, 'push', '-q', 'origin', 'main');
});

afterEach(() => {
  fx.cleanup();
});

function configure(cleanup?: Record<string, unknown>): string {
  return writeConfig(fx, {
    forge: { 'pr-view': view.script, 'pr-search': search.script },
    ...(cleanup ? { cleanup } : {}),
  });
}

function prIs(builder: Builder, number: number, state: 'OPEN' | 'MERGED' | 'CLOSED', head = builder.head): void {
  search.answer([{ number, headRefName: builder.branch, baseRefName: 'main', state }]);
  view.answerFor(number, builderView(builder, state, head));
}

/** A finished lane: merged with a merge commit, PR #7 MERGED. */
function finished(id = 'air-17'): Builder {
  const b = addBuilder(fx, id);
  mergeBuilder(fx, b);
  prIs(b, 7, 'MERGED');
  return b;
}

/** The target as `resolveCleanupTarget` gives it, read from git's worktree list. */
async function targetFor(dir: string, row: BuilderRow | null = null): Promise<WorktreeTarget> {
  const list = await readWorktreeList(fx.main);
  if (!list.ok) throw new Error(list.reason);
  const entry = list.entries.slice(1).find((e) => comparablePath(e.path) === comparablePath(dir));
  return {
    kind: 'worktree',
    row,
    key: path.basename(dir),
    worktree: entry?.path ?? dir,
    present: fs.existsSync(dir),
    listed: entry !== undefined,
    prunable: entry?.prunable === true,
    branch: entry?.branch ?? null,
    head: entry?.head ?? null,
    locked: entry?.locked ?? null,
    mainRoot: list.mainRoot,
  };
}

function row(b: Builder, terminalId?: string): BuilderRow {
  return { id: `builder-${b.id}`, name: b.id, status: 'complete', phase: 'review', worktree: b.dir, branch: b.branch, type: 'protocol', terminalId };
}

const LAUNCHD: ProcessCensusEntry = { pid: 1, ppid: 0, rssKb: 1, cmdline: '/sbin/launchd' };

/** A machine where nothing runs in the worktree and Tower lists no terminal. */
function quiet(): Partial<VerdictDeps> {
  return {
    strictCensus: async () => [LAUNCHD],
    workingDirectories: async () => ({ supported: true, cwds: new Map() }),
    towerTerminals: async () => ({ ok: true, terminals: [] }),
    recordedShellperPid: () => null,
    cwd: () => fx.main,
    selfPid: process.pid,
    homeDir: () => home.dir(),
    agentFarmDir,
  };
}

/** A shellper as this host's process table reports it: on Windows its JSON config carries Node's argv quoting. */
const shellper = (pid: number, cwd: string, ppid = 1): ProcessCensusEntry => {
  const config = { command: 'claude', args: [], cwd, socketPath: `/s/shellper-${pid}.sock` };
  return {
    pid,
    ppid,
    rssKb: 1,
    cmdline: isWindows ? windowsShellperCmdline(config) : `node /opt/codev/dist/terminal/shellper-main.js ${JSON.stringify(config)}`,
    ...(isWindows ? {} : { program: 'node' }),
  };
};

/** Evaluate, and check that nothing changed and only read-only git ran. */
async function evaluate(target: WorktreeTarget, options: { force?: boolean; deps?: Partial<VerdictDeps> } = {}): Promise<CleanupVerdict> {
  const watched = [fx.main, target.worktree].filter((d) => fs.existsSync(d));
  const before = watched.map((dir) => snapshotRepoState(fx, dir));
  const keptBefore = fs.existsSync(path.join(agentFarmDir, 'kept'));
  const recorder = recordingSpawn();
  const verdict = await evaluateCleanup(target, {
    force: options.force ?? false,
    check: { env: fx.env, timeoutMs: 20_000, spawn: recorder.spawn },
    deps: { ...quiet(), ...options.deps },
  });
  expect(watched.map((dir) => snapshotRepoState(fx, dir))).toEqual(before);
  expect(fs.existsSync(path.join(agentFarmDir, 'kept'))).toBe(keptBefore);
  for (const call of recorder.calls) {
    expect(call[0]).toBe('git');
    expect(() => assertGitArgvAllowed(call.slice(1))).not.toThrow();
  }
  return verdict;
}

describe('Spec 1448 — the cleanup verdict', { timeout: 40_000 }, () => {
  describe('a finished lane', () => {
    it('is removable: no reasons; the facts name the judged tip, what to keep and nothing to stop', async () => {
      configure();
      const b = finished();
      writeFiles(b.dir, { 'tmp/notes.md': 'evidence\n', 'node_modules/dep/index.js': 'module.exports = 1;\n' });

      const verdict = await evaluate(await targetFor(b.dir));

      expect(verdict.reasons).toEqual([]);
      expect(verdict.facts).toMatchObject({
        branch: b.branch,
        tip: b.head,
        keepList: { keep: ['tmp/notes.md'], scaffold: [...SCAFFOLD_FILES].sort() },
        stop: [],
        keptDir: keptDirFor(agentFarmDir, fx.main, 'air-17'),
        kept: { kind: 'none' },
      });
      expect(search.calls()).toEqual([`head:${b.branch}`]);
    });

    it.skipIf(isWindows)('a spawn link into the main checkout is scaffold, never in the keep list', async () => {
      configure();
      const b = finished();
      fs.writeFileSync(path.join(fx.main, '.env'), 'SECRET=1\n');
      fs.symlinkSync(path.join(fx.main, '.env'), path.join(b.dir, '.env'));
      const verdict = await evaluate(await targetFor(b.dir));
      expect(verdict.reasons).toEqual([]);
      expect(verdict.facts.keepList?.scaffold).not.toContain('.env');
      expect(verdict.facts.keepList?.keep).toEqual([]);
    });
  });

  describe('part 1: the PR is merged', () => {
    it.each([
      ['open', 'OPEN', 'PR not merged: #7 is OPEN'],
      ['closed', 'CLOSED', 'PR not merged: #7 closed without merging'],
    ] as const)('%s PR', async (_name, state, reason) => {
      configure();
      const b = addBuilder(fx, 'air-17');
      prIs(b, 7, state);
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual([reason]);
    });

    it('no PR', async () => {
      configure();
      const b = addBuilder(fx, 'air-17');
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['PR not merged: no PR found for builder/air-17']);
    });

    it('the forge cannot be read: fails closed', async () => {
      configure();
      const b = addBuilder(fx, 'air-17');
      search.fail();
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['PR state could not be read: pr-search failed: pr-search stub: forge unreachable']);
    });

    it('--force waives part 1 and skips the PR lookup', async () => {
      configure();
      const b = addBuilder(fx, 'air-17');
      prIs(b, 7, 'OPEN');
      expect((await evaluate(await targetFor(b.dir), { force: true })).reasons).toEqual([]);
      expect(search.calls()).toEqual([]);
    });

    it("--force on a squash-merged lane whose remote branch was deleted: the merged head is not counted, and the reason says so", async () => {
      configure();
      const b = addBuilder(fx, 'air-17');
      squashBuilder(fx, b);
      deleteRemoteBranch(fx, b.branch);
      prIs(b, 7, 'MERGED');
      const target = await targetFor(b.dir);

      expect((await evaluate(target)).reasons).toEqual([]);
      expect((await evaluate(target, { force: true })).reasons).toEqual([
        `1 commit on no remote branch: ${s(b.head)} (--force skips the PR lookup; run without --force to count the merged PR's head)`,
      ]);
    });
  });

  describe('part 2: nothing would be lost', () => {
    it('an untracked source file', async () => {
      configure();
      const b = finished();
      writeFiles(b.dir, { 'src/new.ts': 'export {};\n' });
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['1 uncommitted file: src/new.ts']);
    });

    it('a modified tracked file', async () => {
      configure();
      const b = finished();
      fs.appendFileSync(path.join(b.dir, 'codev/state/air-17_thread.md'), 'more\n');
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['1 uncommitted file: codev/state/air-17_thread.md']);
    });

    it('a commit on no remote branch', async () => {
      configure();
      const b = finished();
      const local = fx.commit(b.dir, { 'later.txt': 'x\n' }, 'not pushed');
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual([`1 commit on no remote branch: ${s(local)}`]);
    });

    it.skipIf(isWindows)('a keep-list symlink', async () => {
      configure();
      const b = finished();
      fs.mkdirSync(path.join(b.dir, 'tmp'));
      fs.symlinkSync(path.join(fx.root, 'elsewhere'), path.join(b.dir, 'tmp/link'));
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual([`keep-list symlink would be lost: tmp/link -> ${path.join(fx.root, 'elsewhere')} (target missing)`]);
    });

    it('origin unreachable: the commits cannot be checked, so it fails closed', async () => {
      configure();
      const b = finished();
      fs.renameSync(fx.origin, `${fx.origin}.moved`);
      const { reasons } = await evaluate(await targetFor(b.dir));
      expect(reasons).toHaveLength(1);
      expect(reasons[0]).toMatch(/^commits could not be checked: base not read: /);
    });

    it('no origin remote', async () => {
      configure();
      const b = finished();
      fx.git(fx.main, 'remote', 'remove', 'origin');
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['no origin remote: cannot verify that commits are saved']);
    });

    it('an initialized submodule', async () => {
      configure();
      const sub = path.join(fx.root, 'sub-repo');
      fx.git(fx.root, 'init', '-q', '-b', 'main', sub);
      fx.commit(sub, { 'lib.txt': 'sub\n' }, 'sub');
      const b = addBuilder(fx, 'air-17');
      fx.git(b.dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/sub');
      fx.git(b.dir, 'commit', '-q', '-m', 'add submodule');
      fx.git(b.dir, 'push', '-q', 'origin', b.branch);
      const head = fx.git(b.dir, 'rev-parse', 'HEAD').trim();
      const merged = { ...b, head };
      mergeBuilder(fx, merged);
      prIs(merged, 7, 'MERGED');
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['initialized submodule vendor/sub: remove by hand after checking']);
    });
  });

  describe('part 3: nothing uses the worktree', () => {
    it('a process whose working directory is a subdirectory', async () => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir);
      const server: ProcessCensusEntry = { pid: 4121, ppid: 1, rssKb: 1, cmdline: 'node dist/server.js' };
      const verdict = await evaluate(t, {
        deps: { strictCensus: async () => [LAUNCHD, server], workingDirectories: async () => ({ supported: true, cwds: new Map([[4121, path.join(t.worktree, 'src')]]) }) },
      });
      expect(verdict.reasons).toEqual(['process 4121 running from it: node dist/server.js']);
    });

    it('a process whose command line names a file in it', async () => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir);
      const editor: ProcessCensusEntry = { pid: 4122, ppid: 1, rssKb: 1, cmdline: `vim ${path.join(t.worktree, 'README.md')}` };
      const verdict = await evaluate(t, { deps: { strictCensus: async () => [LAUNCHD, editor] } });
      expect(verdict.reasons).toEqual([`process 4122 running from it: vim ${path.join(t.worktree, 'README.md')}`]);
    });

    it('an afx dev server, named as its terminal', async () => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir);
      const dev = shellper(600, t.worktree);
      const verdict = await evaluate(t, {
        deps: {
          strictCensus: async () => [LAUNCHD, dev, { pid: 601, ppid: 600, rssKb: 1, cmdline: 'npm run dev' }],
          workingDirectories: async () => ({ supported: true, cwds: new Map([[600, t.worktree], [601, t.worktree]]) }),
          towerTerminals: async () => ({ ok: true, terminals: [{ id: 't-dev', pid: 600, label: 'Dev: air-17' }] }),
        },
      });
      expect(verdict.reasons).toEqual(['afx dev server running from it (terminal t-dev); stop it with afx dev --stop']);
    });

    it('a shell opened in it, named as its terminal', async () => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir);
      const verdict = await evaluate(t, {
        deps: {
          strictCensus: async () => [LAUNCHD, shellper(610, t.worktree)],
          towerTerminals: async () => ({ ok: true, terminals: [{ id: 't-sh', pid: 610, label: 'Shell 2' }] }),
        },
      });
      expect(verdict.reasons).toEqual(['Codev terminal "Shell 2" running in it (terminal t-sh)']);
    });

    it("the builder's own session is not a reason, and is in the facts to stop", async () => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir, row(b, 't-own'));
      const own = shellper(700, t.worktree);
      const verdict = await evaluate(t, {
        deps: {
          strictCensus: async () => [LAUNCHD, own, { pid: 701, ppid: 700, rssKb: 1, cmdline: 'claude --session-id x' }],
          workingDirectories: async () => ({ supported: true, cwds: new Map([[700, t.worktree], [701, t.worktree]]) }),
          towerTerminals: async () => ({ ok: true, terminals: [{ id: 't-own', pid: 700, label: 'air-17' }] }),
        },
      });
      expect(verdict.reasons).toEqual([]);
      expect(verdict.facts.stop).toEqual([own]);
    });

    it('an orphan shellper is not a reason, and is in the facts to stop', async () => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir);
      const orphan = shellper(800, t.worktree);
      const verdict = await evaluate(t, { deps: { strictCensus: async () => [LAUNCHD, orphan] } });
      expect(verdict.reasons).toEqual([]);
      expect(verdict.facts.stop).toEqual([orphan]);
    });

    it('Tower down: a shellper that is not the builder\'s own blocks; the recorded own one does not', async () => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir, row(b, 't-own'));
      const own = shellper(700, t.worktree);
      const verdict = await evaluate(t, {
        deps: {
          strictCensus: async () => [LAUNCHD, own, shellper(800, t.worktree)],
          towerTerminals: async () => ({ ok: false, unreachable: true, reason: 'Tower not running' }),
          recordedShellperPid: (id) => (id === 't-own' ? 700 : null),
        },
      });
      expect(verdict.reasons).toEqual(['shellper 800 in the worktree; start Tower so cleanup can tell whose it is']);
      expect(verdict.facts.stop).toEqual([own]);
    });

    it.each([
      ['answered but unreadable', async () => ({ ok: false as const, unreachable: false, reason: 'Tower returned a terminal list cleanup cannot read' })],
      ['a read that threw', async () => Promise.reject(new Error('socket hang up'))],
    ])("Tower's list %s: a shellper in the worktree blocks, saying its owner cannot be told", async (_name, towerTerminals) => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir);
      const verdict = await evaluate(t, { deps: { strictCensus: async () => [LAUNCHD, shellper(800, t.worktree)], towerTerminals } });
      expect(verdict.reasons).toEqual(["shellper 800 in the worktree; Tower's terminal list could not be read, so cleanup cannot tell whose it is"]);
      expect(verdict.facts.stop).toEqual([]);
    });

    it('a process table that cannot be read fails closed', async () => {
      configure();
      const b = finished();
      const verdict = await evaluate(await targetFor(b.dir), { deps: { strictCensus: async () => Promise.reject(new Error('ps failed: boom')) } });
      expect(verdict.reasons).toEqual(['process check could not run: ps failed: boom']);
      expect(verdict.facts.stop).toEqual([]);
    });

    it('a working-directory read past the limit fails closed, naming the limit', async () => {
      configure();
      const b = finished();
      const verdict = await evaluate(await targetFor(b.dir), {
        deps: { workingDirectories: () => new Promise(() => {}), processReadLimitMs: 50 },
      });
      expect(verdict.reasons).toEqual(['process check could not run: timed out after 50ms']);
      expect(PROCESS_READ_LIMIT_MS).toBe(15_000);
      expect(formatLimit(PROCESS_READ_LIMIT_MS)).toBe('15s');
    });
  });

  describe('part 3: integration paths', () => {
    it('a symlink that resolves into the worktree', async () => {
      const b = finished();
      fs.mkdirSync(path.join(b.dir, 'plugin'));
      fs.mkdirSync(path.join(home.dir(), 'Plugins'));
      fs.symlinkSync(path.join(b.dir, 'plugin'), path.join(home.dir(), 'Plugins', 'x.sdPlugin'), 'junction');
      configure({ integrationPaths: ['~/Plugins/x.sdPlugin'] });
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['integration path ~/Plugins/x.sdPlugin resolves into it']);
    });

    it.skipIf(isWindows)('a dangling symlink whose target text points into the worktree', async () => {
      const b = finished();
      fs.symlinkSync(path.join(b.dir, 'dist', 'not-built-yet'), path.join(home.dir(), 'sideload'));
      configure({ integrationPaths: ['~/sideload'] });
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['integration path ~/sideload resolves into it']);
    });

    it.skipIf(isWindows || process.getuid?.() === 0)('a path that cannot be read fails closed', async () => {
      const b = finished();
      const locked = path.join(home.dir(), 'locked');
      fs.mkdirSync(path.join(locked, 'inner'), { recursive: true });
      fs.chmodSync(locked, 0o000);
      try {
        configure({ integrationPaths: ['~/locked/inner/plugin'] });
        expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['integration path ~/locked/inner/plugin could not be read: permission denied']);
      } finally {
        fs.chmodSync(locked, 0o755);
      }
    });

    it('a path that does not exist is not a reason', async () => {
      const b = finished();
      configure({ integrationPaths: ['~/Library/Nothing/here', path.join(fx.root, 'absent')] });
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual([]);
    });

    it('an invalid setting keeps the worktree, naming the key and the file', async () => {
      const b = finished();
      const file = configure({ integrationPaths: ['relative/plugin'] });
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual([
        `cleanup.integrationPaths entry "relative/plugin" is relative; each must be absolute or start with ~/ (in ${file})`,
      ]);
    });
  });

  describe('part 4: the hold', () => {
    it('a Codev hold', async () => {
      configure();
      const b = finished();
      const record = { by: 'architect:streamdeck', at: '2026-12-04T18:00:00Z', reason: 'Elgato sideload target' };
      fx.git(fx.main, 'worktree', 'lock', '--reason', formatHoldReason(record), b.dir);
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['hold set by architect:streamdeck at 2026-12-04T18:00:00Z: Elgato sideload target']);
    });

    it('a lock set outside Codev', async () => {
      configure();
      const b = finished();
      fx.git(fx.main, 'worktree', 'lock', '--reason', 'kept for bisect', b.dir);
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual(['locked outside Codev: kept for bisect']);
    });

    it('--force never waives a hold', async () => {
      configure();
      const b = finished();
      fx.git(fx.main, 'worktree', 'lock', b.dir);
      expect((await evaluate(await targetFor(b.dir), { force: true })).reasons).toEqual(['locked outside Codev: (no reason given)']);
    });
  });

  describe('the kept folder', () => {
    function keptDir(): string {
      const dir = keptDirFor(agentFarmDir, fx.main, 'air-17');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    }

    it('one with no record is not this worktree\'s', async () => {
      configure();
      const b = finished();
      const dir = keptDir();
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual([`kept folder already exists: ${dir} (not from this worktree)`]);
    });

    it.each([
      ['another worktree', (b: Builder) => ({ worktree: path.join(fx.main, '.builders', 'air-18'), branch: b.branch, tip: b.head })],
      ['another tip', (b: Builder) => ({ worktree: b.dir, branch: b.branch, tip: 'f'.repeat(40) })],
    ])('one whose record names %s is not this worktree\'s', async (_name, made) => {
      configure();
      const b = finished();
      const dir = keptDir();
      writeKeptRecord(dir, { ...made(b), at: '2026-12-05T00:00:00Z' });
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual([`kept folder already exists: ${dir} (not from this worktree)`]);
    });

    it('one whose record cannot be read as a record is not this worktree\'s', async () => {
      configure();
      const b = finished();
      const dir = keptDir();
      fs.writeFileSync(keptRecordFor(dir), '{ not json');
      expect((await evaluate(await targetFor(b.dir))).reasons).toEqual([`kept folder already exists: ${dir} (not from this worktree)`]);
    });

    it("this worktree's own earlier copy is not a reason", async () => {
      configure();
      const b = finished();
      const dir = keptDir();
      writeKeptRecord(dir, { worktree: b.dir, branch: b.branch, tip: b.head, at: '2026-12-05T00:00:00Z' });
      const verdict = await evaluate(await targetFor(b.dir));
      expect(verdict.reasons).toEqual([]);
      expect(verdict.facts.kept).toMatchObject({ kind: 'own' });
      expect(fs.existsSync(keptRecordFor(dir))).toBe(true);
    });
  });

  it('several parts failing: every reason, in part order', async () => {
    configure();
    const b = addBuilder(fx, 'air-17');
    prIs(b, 7, 'OPEN');
    writeFiles(b.dir, { 'src/a.ts': 'a\n', 'src/b.ts': 'b\n', 'notes.md': 'n\n' });
    const record = { by: 'architect:streamdeck', at: '2026-12-04T18:00:00Z', reason: 'Elgato sideload target' };
    fx.git(fx.main, 'worktree', 'lock', '--reason', formatHoldReason(record), b.dir);
    const t = await targetFor(b.dir);
    const server: ProcessCensusEntry = { pid: 4121, ppid: 1, rssKb: 1, cmdline: 'node dist/server.js' };

    const verdict = await evaluate(t, {
      deps: { strictCensus: async () => [LAUNCHD, server], workingDirectories: async () => ({ supported: true, cwds: new Map([[4121, t.worktree]]) }) },
    });

    expect(verdict.reasons).toEqual([
      'PR not merged: #7 is OPEN',
      '3 uncommitted files: notes.md, src/a.ts, src/b.ts',
      'process 4121 running from it: node dist/server.js',
      'hold set by architect:streamdeck at 2026-12-04T18:00:00Z: Elgato sideload target',
    ]);
  });

  describe('a data read that fails is a reason, never a pass', () => {
    /** A spawn that runs git, except that the call `match` picks fails with git's own complaint. */
    function failing(match: (args: readonly string[]) => boolean): SpawnFn {
      return (command, args, options) => realSpawn(command, match(args) ? [...args, '--no-such-flag'] : [...args], options);
    }

    it('the worktree list: the data checks could not run', async () => {
      configure();
      const b = finished();
      const verdict = await evaluateCleanup(await targetFor(b.dir), {
        force: false,
        check: { env: fx.env, spawn: failing((a) => a[0] === 'worktree') },
        deps: quiet(),
      });
      expect(verdict.reasons).toHaveLength(1);
      expect(verdict.reasons[0]).toMatch(/^data checks could not run: could not list worktrees: /);
      expect(verdict.facts).toMatchObject({ assessment: null, keepList: null, branch: b.branch, tip: b.head });
    });

    it('git submodule status: the submodule check could not run', async () => {
      configure();
      const b = finished();
      const verdict = await evaluateCleanup(await targetFor(b.dir), {
        force: false,
        check: { env: fx.env, spawn: failing((a) => a.includes('submodule')) },
        deps: quiet(),
      });
      expect(verdict.reasons).toHaveLength(1);
      expect(verdict.reasons[0]).toMatch(/^submodule check could not run: submodule status failed: /);
    });
  });

  describe('failures of the command, not reasons', () => {
    it('run from inside the worktree: refused', async () => {
      configure();
      const b = finished();
      const t = await targetFor(b.dir);
      await expect(evaluateCleanup(t, { force: false, deps: { ...quiet(), cwd: () => path.join(b.dir, 'codev') } })).rejects.toThrow(
        new CleanupFailure(`run afx cleanup from the main workspace root (${t.mainRoot}), not from inside .builders/air-17`),
      );
    });

    it('a detached HEAD: refused', async () => {
      configure();
      const b = finished();
      fx.git(b.dir, 'checkout', '-q', '--detach');
      await expect(evaluateCleanup(await targetFor(b.dir), { force: false, deps: quiet() })).rejects.toThrow(/has a detached HEAD/);
    });

    it('a configuration that cannot be loaded prevents evaluation', async () => {
      const b = finished();
      fs.mkdirSync(path.join(fx.main, '.codev'), { recursive: true });
      fs.writeFileSync(path.join(fx.main, '.codev', 'config.json'), '{ not json');
      await expect(evaluateCleanup(await targetFor(b.dir), { force: false, check: { env: fx.env }, deps: quiet() })).rejects.toThrow(
        /^could not load configuration: /,
      );
    });

    it('an invalid keep list prevents evaluation', async () => {
      configure({ keepIgnored: 'tmp/**' });
      const b = finished();
      await expect(evaluateCleanup(await targetFor(b.dir), { force: false, check: { env: fx.env }, deps: quiet() })).rejects.toThrow(
        /cleanup\.keepIgnored must be an array of non-empty glob strings/,
      );
    });
  });
});

describe('Spec 1448 — assessBranch: a branch whose worktree is gone (the resume path)', { timeout: 40_000 }, () => {
  function gone(b: Builder): void {
    fx.git(fx.main, 'worktree', 'remove', '--force', b.dir);
  }

  it('a merged, pushed branch: its commits are safe, and the PR is read', async () => {
    configure();
    const b = finished();
    gone(b);
    const a = await assessBranch(b.branch, b.head, { cwd: fx.main, env: fx.env, timeoutMs: 20_000 });
    expect(a).toMatchObject({ branch: b.branch, tip: b.head, commitsSafe: true, pr: { kind: 'found', pr: { number: 7, state: 'MERGED' } } });
    expect(a.commits.status).toBe('ok');
  });

  it('a commit on no remote branch is not safe; with lookupPr false no PR is read', async () => {
    configure();
    const b = finished();
    const local = fx.commit(b.dir, { 'later.txt': 'x\n' }, 'not pushed');
    gone(b);
    const a = await assessBranch(b.branch, local, { cwd: fx.main, env: fx.env, timeoutMs: 20_000, lookupPr: false });
    expect(a).toMatchObject({ commitsSafe: false, pr: null });
    expect(a.commits.summary).toBe(`1 commit on no remote branch: ${s(local)}`);
    expect(search.calls()).toEqual([]);
  });

  it('refuses a branch or tip git cannot be handed', async () => {
    await expect(assessBranch('-x', 'a'.repeat(40), { cwd: fx.main, env: fx.env })).rejects.toThrow('cannot be passed to git');
    await expect(assessBranch('builder/x', 'abc', { cwd: fx.main, env: fx.env })).rejects.toThrow('is not a full commit SHA');
  });
});

describe('Spec 1448 — parseSubmoduleStatus', () => {
  it('initialized, changed and conflicted submodules count; an uninitialized one does not', () => {
    const sha = 'a'.repeat(40);
    const out = [` ${sha} vendor/a (heads/main)`, `+${sha} vendor/b (v1.0-2-gabc)`, `U${sha} vendor/c`, `-${sha} vendor/d`, ''].join('\n');
    expect(parseSubmoduleStatus(out)).toEqual({
      ok: true,
      value: [
        { path: 'vendor/a', initialized: true },
        { path: 'vendor/b', initialized: true },
        { path: 'vendor/c', initialized: true },
        { path: 'vendor/d', initialized: false },
      ],
    });
    expect(parseSubmoduleStatus('')).toEqual({ ok: true, value: [] });
    expect(parseSubmoduleStatus('garbage')).toMatchObject({ ok: false });
  });
});
