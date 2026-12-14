/**
 * Spec 1448 — `afx hold` / `afx unhold`, and the target resolution they share with cleanup.
 *
 * Real git in scratch repositories (the `codev check` fixtures: a temp bare origin plus a main
 * clone, builder worktrees under `<main>/.builders/`). Faked: the registry rows (state module),
 * Tower's terminal table (db module, empty), the caller's identity (`resolveIdentity`), and the
 * logger. Nothing here reads this workspace's `.builders/`, global.db or registry.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Builder, BuilderType } from '../types.js';
import { createFixture, REAL_GIT, type Fixture } from '../../commands/check/__tests__/helpers/git-fixture.js';
import { useFakeHome } from '../../commands/check/__tests__/helpers/fake-home.js';
import { parseWorktreeList } from '../../commands/check/roots.js';
import { writeShScript } from '../../__tests__/helpers/warm-executables.js';

const shared = vi.hoisted(() => ({
  workspaceRoot: '',
  builders: [] as Array<import('../types.js').Builder>,
  identity: (() => {
    throw new Error('identity not set by the test');
  }) as () => unknown,
  logged: [] as string[],
}));

vi.mock('../state.js', () => ({
  getBuilders: () => shared.builders,
  getBuilder: (id: string) => shared.builders.find((b) => b.id === id) ?? null,
}));
vi.mock('../db/index.js', () => {
  const db = { prepare: () => ({ all: () => [], get: () => undefined, run: () => ({ changes: 0 }) }) };
  return { getDb: () => db, getGlobalDb: () => db, closeDb: () => {}, closeGlobalDb: () => {}, getGlobalDbPath: () => '/nonexistent/global.db' };
});
vi.mock('../utils/config.js', () => ({ getConfig: () => ({ workspaceRoot: shared.workspaceRoot }) }));
vi.mock('../commands/whoami.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/whoami.js')>()),
  resolveIdentity: () => shared.identity(),
}));
vi.mock('../utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/logger.js')>();
  const capture = Object.fromEntries(
    Object.keys(actual.logger).map((k) => [k, (msg?: unknown) => { shared.logged.push(`${k}: ${String(msg)}`); }]),
  );
  return { ...actual, logger: capture };
});

const { hold, unhold, holdSetter } = await import('../commands/hold.js');
const { WhoamiError } = await import('../commands/whoami.js');
const { BuilderIdResolutionError } = await import('../commands/send.js');
const { resolveCleanupTarget, TargetError } = await import('../lib/cleanup-target.js');
const { parseHold, validateHoldReason, formatHoldReason, describeHold } = await import('../lib/worktree-hold.js');

let fx: Fixture;
const savedEnv: Record<string, string | undefined> = {};

useFakeHome();

beforeEach(() => {
  fx = createFixture();
  shared.workspaceRoot = fx.main;
  shared.builders = [];
  shared.logged = [];
  shared.identity = architect('main');
  // The code under test runs git from process.env: isolate it from the developer's git config too.
  for (const [key, value] of Object.entries(fx.env)) {
    savedEnv[key] = process.env[key];
    process.env[key] = value;
  }
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fx.cleanup();
});

function architect(name: string) {
  return () => ({ type: 'architect', workspace: 'w', name, address: `w:architect:${name}` });
}

function row(id: string, dir: string, type: BuilderType = 'spec', extra: Partial<Builder> = {}): Builder {
  return { id, name: id, status: 'implementing', phase: 'implement', worktree: path.join(fx.main, '.builders', dir), branch: `builder/${dir}`, type, ...extra };
}

/** The lock git reports for a worktree directory name: its reason, or null. */
function lockOf(dir: string): string | null {
  const wanted = path.join(fx.main, '.builders', dir);
  const entry = parseWorktreeList(fx.git(fx.main, 'worktree', 'list', '--porcelain')).find((e) => e.path === wanted);
  if (!entry) throw new Error(`${dir} is not listed`);
  return entry.locked ?? null;
}

function output(): string {
  return shared.logged.join('\n');
}

function gitRefuses(...args: string[]): boolean {
  try {
    fx.git(fx.main, ...args);
    return false;
  } catch {
    return true;
  }
}

describe('Spec 1448 — afx hold', () => {
  it('sets a Codev hold, visible in git worktree list, that git itself honours; a second hold is refused', async () => {
    fx.addWorktree('air-2071', 'builder/air-2071');
    shared.builders = [row('builder-air-2071', 'air-2071', 'protocol')];

    expect(await hold({ target: 'air-2071', reason: 'Elgato sideload target' })).toBe(0);
    const lock = lockOf('air-2071');
    expect(lock).not.toBeNull();
    const parsed = parseHold(lock!);
    expect(parsed.kind).toBe('codev');
    if (parsed.kind !== 'codev') return;
    expect(parsed.record.by).toBe('architect:main');
    expect(parsed.record.reason).toBe('Elgato sideload target');
    expect(parsed.record.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(output()).toContain('Held .builders/air-2071 (builder-air-2071): hold set by architect:main');

    // Git refuses removal of a held worktree, with and without --force.
    const worktree = path.join(fx.main, '.builders', 'air-2071');
    expect(gitRefuses('worktree', 'remove', worktree)).toBe(true);
    expect(gitRefuses('worktree', 'remove', '--force', worktree)).toBe(true);
    expect(fs.existsSync(worktree)).toBe(true);

    shared.logged = [];
    expect(await hold({ target: 'air-2071', reason: 'another reason' })).toBe(1);
    expect(output()).toContain('is already held: hold set by architect:main');
    expect(output()).toContain('Elgato sideload target');
    expect(parseHold(lockOf('air-2071')!)).toEqual(parsed);
  });

  it('records `human` when there is no identity signal at all', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    shared.identity = () => { throw new WhoamiError('no signal', 'none'); };
    expect(await hold({ target: 'spir-3', reason: 'owner testing' })).toBe(0);
    const parsed = parseHold(lockOf('spir-3')!);
    expect(parsed.kind === 'codev' && parsed.record.by).toBe('human');
  });

  it('refuses conflicting or unverifiable identity signals with exit 2, setting nothing', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    shared.identity = () => { throw new WhoamiError('both CODEV_MACHINE_MANAGER and CODEV_ARCHITECT_NAME are set', 'invalid'); };
    expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(2);
    expect(output()).toContain('cannot tell who is asking');
    shared.identity = () => { throw new BuilderIdResolutionError('cannot verify this worktree'); };
    expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(2);
    expect(lockOf('spir-3')).toBeNull();
  });

  it('refuses a builder caller and the Machine Manager, for hold and for unhold', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    shared.identity = () => ({ type: 'builder', workspace: 'w', name: 'builder-spir-3', address: 'w:builder-spir-3' });
    expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(1);
    expect(output()).toContain('a builder (builder-spir-3) cannot set or lift a hold');
    shared.identity = () => ({ type: 'machine-manager', name: 'manager', address: 'manager' });
    expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(1);
    expect(output()).toContain('the Machine Manager cannot set or lift a hold');
    expect(lockOf('spir-3')).toBeNull();

    fx.git(fx.main, 'worktree', 'lock', '--reason', 'x', path.join(fx.main, '.builders', 'spir-3'));
    expect(await unhold({ target: 'spir-3', humanApproved: true })).toBe(1);
    shared.identity = () => ({ type: 'builder', workspace: 'w', name: 'builder-spir-3', address: 'w:builder-spir-3' });
    expect(await unhold({ target: 'spir-3', humanApproved: true })).toBe(1);
    expect(lockOf('spir-3')).toBe('x');
  });

  it('refuses a target with no worktree (a shell builder)', async () => {
    shared.builders = [{ id: 'shell-1', name: 'shell', status: 'implementing', phase: '', worktree: '', branch: '', type: 'shell' }];
    expect(await hold({ target: 'shell-1', reason: 'r' })).toBe(2);
    expect(output()).toContain('shell-1 has no worktree to hold');
  });

  it('validates the reason before anything else', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    for (const reason of ['', '   ', 'x'.repeat(201), 'two\nlines', 'cr\rhere', 'esc \u001b[31m', 'bidi \u202e', 'sep \u2028']) {
      expect(await hold({ target: 'spir-3', reason }), JSON.stringify(reason)).toBe(2);
    }
    expect(lockOf('spir-3')).toBeNull();
    expect(validateHoldReason('x'.repeat(200))).toBeNull();
    // Two bad reasons in a row: a global regex's lastIndex would let the second through.
    expect(validateHoldReason('a\u001bb')).not.toBeNull();
    expect(validateHoldReason('c\u001bd')).not.toBeNull();
  });

  it('stores quotes, $(…) and backticks verbatim, executing nothing', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    const reason = 'say "hi" $(touch PWNED) `touch PWNED2` \\ café';
    expect(await hold({ target: 'spir-3', reason })).toBe(0);
    const parsed = parseHold(lockOf('spir-3')!);
    expect(parsed.kind === 'codev' && parsed.record.reason).toBe(reason);
    for (const dir of [fx.main, process.cwd(), path.join(fx.main, '.builders', 'spir-3')]) {
      expect(fs.existsSync(path.join(dir, 'PWNED'))).toBe(false);
      expect(fs.existsSync(path.join(dir, 'PWNED2'))).toBe(false);
    }
  });

  it('holds a worktree left behind with no registry row, by directory name and by id', async () => {
    fx.addWorktree('air-2071', 'builder/air-2071');
    expect(await hold({ target: 'air-2071', reason: 'by name' })).toBe(0);
    expect(output()).toContain('Held .builders/air-2071:');
    expect(await unhold({ target: '2071' })).toBe(0);
    expect(await hold({ target: '2071', reason: 'by id' })).toBe(0);
    expect(parseHold(lockOf('air-2071')!)).toMatchObject({ kind: 'codev', record: { reason: 'by id' } });
  });

  it('refuses a target that cannot be resolved with exit 2', async () => {
    expect(await hold({ target: '404', reason: 'r' })).toBe(2);
    expect(output()).toContain('no builder matches "404"');
  });
});

describe('Spec 1448 — afx unhold', () => {
  it('the setter lifts their own hold', async () => {
    fx.addWorktree('pir-1463', 'builder/pir-1463');
    shared.identity = architect('streamdeck');
    expect(await hold({ target: 'pir-1463', reason: 'Elgato sideload target' })).toBe(0);
    expect(await unhold({ target: 'pir-1463' })).toBe(0);
    expect(lockOf('pir-1463')).toBeNull();
    expect(output()).toContain('Lifted from .builders/pir-1463: hold set by architect:streamdeck');
    expect(gitRefuses('worktree', 'remove', path.join(fx.main, '.builders', 'pir-1463'))).toBe(false);
  });

  it("another architect is refused, naming the setter, then allowed on a human's explicit decision", async () => {
    fx.addWorktree('pir-1463', 'builder/pir-1463');
    shared.identity = architect('streamdeck');
    expect(await hold({ target: 'pir-1463', reason: 'Elgato sideload target' })).toBe(0);
    shared.identity = architect('main');
    shared.logged = [];
    expect(await unhold({ target: 'pir-1463' })).toBe(1);
    expect(output()).toContain('Only architect:streamdeck lifts it');
    expect(output()).toContain('--a-human-explicitly-approved-this');
    expect(lockOf('pir-1463')).not.toBeNull();

    expect(await unhold({ target: 'pir-1463', humanApproved: true })).toBe(0);
    expect(lockOf('pir-1463')).toBeNull();
    expect(output()).toContain("Lifted on a human's explicit approval");
  });

  it('a lock set outside Codev needs the flag, even for the owner; holding it is refused', async () => {
    const worktree = fx.addWorktree('air-1709', 'builder/air-1709');
    fx.git(fx.main, 'worktree', 'lock', '--reason', 'kept for bisect', worktree);
    shared.identity = () => { throw new WhoamiError('no signal', 'none'); };

    expect(await hold({ target: 'air-1709', reason: 'mine' })).toBe(1);
    expect(output()).toContain('is already held: locked outside Codev: kept for bisect');
    expect(await unhold({ target: 'air-1709' })).toBe(1);
    expect(output()).toContain('locked outside Codev: kept for bisect');
    expect(lockOf('air-1709')).toBe('kept for bisect');
    expect(await unhold({ target: 'air-1709', humanApproved: true })).toBe(0);
    expect(lockOf('air-1709')).toBeNull();
  });

  it('a worktree with no hold has nothing to lift', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    expect(await unhold({ target: 'spir-3' })).toBe(1);
    expect(output()).toContain('has no hold to lift');
  });

  it('lifts a hold git still lists for a directory that is gone', async () => {
    const worktree = fx.addWorktree('spir-3', 'builder/spir-3');
    expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(0);
    fs.rmSync(worktree, { recursive: true, force: true });
    expect(await hold({ target: 'spir-3', reason: 'again' })).toBe(2);
    expect(output()).toContain('no longer exists; there is no worktree to hold');
    expect(await unhold({ target: 'spir-3' })).toBe(0);
    expect(lockOf('spir-3')).toBeNull();
  });
});

const POSIX_NON_ROOT = process.platform !== 'win32' && process.getuid?.() !== 0;

/**
 * A `git` first on PATH that runs the real one, except as STUB_MODE says:
 *   nolocklines — `worktree list` without its `locked` lines (git before 2.31);
 *   fakeunlock  — `worktree unlock` succeeds without unlocking;
 *   listfails   — `worktree list` fails once a lock or unlock has run.
 */
const GIT_STUB = `#!/bin/sh
case "$1 $2" in
  "worktree list")
    if [ "$STUB_MODE" = listfails ] && [ -f "$STUB_DIR/written" ]; then echo "fatal: simulated list failure" >&2; exit 1; fi
    if [ "$STUB_MODE" = nolocklines ]; then "$REAL_GIT" "$@" | grep -v '^locked'; exit 0; fi ;;
  "worktree unlock")
    if [ "$STUB_MODE" = fakeunlock ]; then exit 0; fi ;;
esac
"$REAL_GIT" "$@"
code=$?
case "$1 $2" in "worktree lock"|"worktree unlock") touch "$STUB_DIR/written" ;; esac
exit $code
`;

function withGitStub(mode: string): () => void {
  const dir = fs.mkdtempSync(path.join(fx.root, 'stub-'));
  writeShScript(path.join(dir, 'git'), GIT_STUB);
  const saved = { PATH: process.env.PATH, STUB_DIR: process.env.STUB_DIR, STUB_MODE: process.env.STUB_MODE, REAL_GIT: process.env.REAL_GIT };
  Object.assign(process.env, { PATH: `${dir}${path.delimiter}${process.env.PATH ?? ''}`, STUB_DIR: dir, STUB_MODE: mode, REAL_GIT });
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

describe.skipIf(!POSIX_NON_ROOT)('Spec 1448 — hold and unhold report what git did not do (POSIX)', () => {
  const adminDir = (name: string) => path.join(fx.main, '.git', 'worktrees', name);

  it('git refusing the lock is a failure (exit 2), not a hold', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    fs.chmodSync(adminDir('spir-3'), 0o555);
    try {
      expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(2);
      expect(output()).toContain('could not hold .builders/spir-3: ');
    } finally {
      fs.chmodSync(adminDir('spir-3'), 0o755);
    }
    expect(lockOf('spir-3')).toBeNull();
  });

  it('git refusing the unlock is a failure (exit 2), and the hold stays', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(0);
    fs.chmodSync(adminDir('spir-3'), 0o555);
    try {
      expect(await unhold({ target: 'spir-3' })).toBe(2);
      expect(output()).toContain('could not lift the hold on .builders/spir-3: ');
    } finally {
      fs.chmodSync(adminDir('spir-3'), 0o755);
    }
    expect(lockOf('spir-3')).not.toBeNull();
  });

  it('a git whose worktree list hides locks (before 2.31) makes afx hold fail loudly', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    const restore = withGitStub('nolocklines');
    try {
      expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(2);
    } finally {
      restore();
    }
    expect(output()).toContain('set a hold on .builders/spir-3, but git now reports no lock');
  });

  it('an unlock git claims but did not do is a failure', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(0);
    const restore = withGitStub('fakeunlock');
    try {
      expect(await unhold({ target: 'spir-3' })).toBe(2);
    } finally {
      restore();
    }
    expect(output()).toContain('lifted the hold on .builders/spir-3, but git still reports it hold set by architect:main');
  });

  it('a worktree list that fails after the change is reported, for hold and unhold', async () => {
    fx.addWorktree('spir-3', 'builder/spir-3');
    let restore = withGitStub('listfails');
    try {
      expect(await hold({ target: 'spir-3', reason: 'r' })).toBe(2);
    } finally {
      restore();
    }
    expect(output()).toContain('set a hold on .builders/spir-3, but could not read it back: git worktree list failed: simulated list failure');
    restore = withGitStub('listfails');
    try {
      expect(await unhold({ target: 'spir-3' })).toBe(2);
    } finally {
      restore();
    }
    expect(output()).toContain('lifted the hold on .builders/spir-3, but could not read the worktree back');
  });
});

describe('Spec 1448 — target resolution shared with cleanup', () => {
  const resolveFor = (selector: Parameters<typeof resolveCleanupTarget>[0]) =>
    resolveCleanupTarget(selector, { workspaceRoot: fx.main, command: 'afx cleanup' });

  it('-i 7 and -p 7 resolve the same bugfix builder, even when its row carries no issue number (#1445)', async () => {
    fx.addWorktree('bugfix-7', 'builder/bugfix-7');
    shared.builders = [row('builder-bugfix-7', 'bugfix-7', 'bugfix'), row('builder-spir-8', 'spir-8')];
    const byProject = await resolveFor({ project: '7' });
    const byIssue = await resolveFor({ issue: 7 });
    expect(byProject.kind === 'worktree' && byProject.row?.id).toBe('builder-bugfix-7');
    expect(byIssue).toEqual(byProject);
  });

  it('-i prefers the bugfix builder over another builder carrying the same issue number', async () => {
    fx.addWorktree('bugfix-7', 'builder/bugfix-7');
    fx.addWorktree('spir-7', 'builder/spir-7');
    shared.builders = [row('builder-spir-7', 'spir-7', 'spec', { issueNumber: 7 }), row('builder-bugfix-7', 'bugfix-7', 'bugfix', { issueNumber: 7 })];
    const byIssue = await resolveFor({ issue: 7 });
    expect(byIssue.kind === 'worktree' && byIssue.key).toBe('bugfix-7');
  });

  it('a left-behind bugfix worktree is found by -i, and attached to a row that names its path', async () => {
    fx.addWorktree('bugfix-12', 'builder/bugfix-12');
    expect(await resolveFor({ issue: 12 })).toMatchObject({ kind: 'worktree', key: 'bugfix-12', row: null, present: true, listed: true, branch: 'builder/bugfix-12' });
    shared.builders = [row('odd-id', 'bugfix-12', 'bugfix')];
    expect(await resolveFor({ issue: 12 })).toMatchObject({ row: { id: 'odd-id' } });
  });

  it('the branch and lock come from git, never from the row', async () => {
    const worktree = fx.addWorktree('air-5', 'builder/air-5');
    fx.git(fx.main, 'worktree', 'lock', '--reason', 'x', worktree);
    shared.builders = [row('builder-air-5', 'air-5', 'protocol', { branch: '' })];
    expect(await resolveFor({ project: 'air-5' })).toMatchObject({ branch: 'builder/air-5', locked: 'x', head: fx.git(worktree, 'rev-parse', 'HEAD').trim() });
  });

  it('two directories matching an id are refused, both listed', async () => {
    fx.addWorktree('spir-9', 'builder/spir-9');
    fx.addWorktree('air-9', 'builder/air-9');
    const error = await resolveFor({ project: '9' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TargetError);
    expect((error as Error).message).toContain('.builders/air-9, .builders/spir-9');
    expect(await hold({ target: '9', reason: 'r' })).toBe(2);
  });

  it('an id that tail-matches several rows is refused, not resolved by directory', async () => {
    fx.addWorktree('spir-9', 'builder/spir-9');
    shared.builders = [row('builder-spir-9', 'spir-9'), row('builder-bugfix-9', 'bugfix-9', 'bugfix')];
    await expect(resolveFor({ project: '9' })).rejects.toThrow('"9" matches more than one builder: builder-spir-9, builder-bugfix-9');
  });

  it('a detached-HEAD worktree is refused (exit 2)', async () => {
    fx.git(fx.main, 'worktree', 'add', '-q', '--detach', path.join(fx.main, '.builders', 'spir-5'));
    await expect(resolveFor({ project: 'spir-5' })).rejects.toThrow('.builders/spir-5 has a detached HEAD');
    expect(await hold({ target: 'spir-5', reason: 'r' })).toBe(2);
  });

  it('a plain directory under .builders/ is refused and left on disk', async () => {
    const plain = path.join(fx.main, '.builders', 'spir-6');
    fs.mkdirSync(plain, { recursive: true });
    fs.writeFileSync(path.join(plain, 'file.txt'), 'x');
    await expect(resolveFor({ project: '6' })).rejects.toThrow('.builders/spir-6 is not a git worktree');
    shared.builders = [row('builder-spir-6', 'spir-6')];
    await expect(resolveFor({ project: '6' })).rejects.toThrow('.builders/spir-6 is not a git worktree');
    expect(fs.existsSync(path.join(plain, 'file.txt'))).toBe(true);
  });

  it('a row whose worktree is gone and unlisted resolves as absent, for resume', async () => {
    shared.builders = [row('builder-air-4', 'air-4', 'protocol')];
    expect(await resolveFor({ project: '4' })).toMatchObject({ kind: 'worktree', key: 'air-4', present: false, listed: false, branch: null, locked: null });
  });

  it('a task builder resolves by its short id and by its worktree name', async () => {
    fx.addWorktree('task-bEPd', 'builder/task-bEPd');
    shared.builders = [row('builder-task-bepd', 'task-bEPd', 'task')];
    expect(await resolveFor({ task: 'bEPd' })).toMatchObject({ key: 'task-bEPd', row: { id: 'builder-task-bepd' } });
    shared.builders = [];
    expect(await resolveFor({ task: 'task-bEPd' })).toMatchObject({ key: 'task-bEPd', row: null });
  });

  it('a worktree list that cannot be read is a failure, not "not found"', async () => {
    const notARepo = fs.mkdtempSync(path.join(fx.root, 'norepo-'));
    await expect(resolveCleanupTarget({ project: '3' }, { workspaceRoot: notARepo, command: 'afx cleanup' })).rejects.toThrow(/^git worktree list failed: /);
  });

  it('a .builders/ that cannot be read is a failure, not "not found"', async () => {
    fs.writeFileSync(path.join(fx.main, '.builders'), 'not a folder');
    await expect(resolveFor({ project: '3' })).rejects.toThrow(/^could not read .*\.builders: /);
  });

  it('a row naming the main checkout is refused', async () => {
    shared.builders = [{ ...row('builder-spir-1', 'spir-1'), worktree: fx.main }];
    await expect(resolveFor({ project: '1' })).rejects.toThrow('is the main checkout, not a builder');
  });

  it('refuses a run from anywhere but the main workspace root', async () => {
    const worktree = fx.addWorktree('spir-3', 'builder/spir-3');
    await expect(resolveCleanupTarget({ project: '3' }, { workspaceRoot: worktree, command: 'afx hold' })).rejects.toThrow(
      `run afx hold from the main workspace root (${fx.main})`,
    );
  });
});

describe('Spec 1448 — the hold record', () => {
  it('reads back what it writes; anything else is foreign', () => {
    const record = { by: 'architect:streamdeck', at: '2026-12-04T18:00:00Z', reason: 'Elgato sideload target' };
    const text = formatHoldReason(record);
    expect(text).toBe('{"codevHold":1,"by":"architect:streamdeck","at":"2026-12-04T18:00:00Z","reason":"Elgato sideload target"}');
    expect(parseHold(text)).toEqual({ kind: 'codev', record });
    for (const foreign of [
      '',
      'kept for bisect',
      '{"codevHold":2,"by":"human","at":"2026-12-04T18:00:00Z","reason":"r"}',
      '{"codevHold":1,"by":"human","at":"2026-12-04T18:00:00Z","reason":"r","extra":1}',
      '{"codevHold":1,"by":"someone","at":"2026-12-04T18:00:00Z","reason":"r"}',
      '{"codevHold":1,"by":"human","at":"not a time","reason":"r"}',
      // A time not spelled exactly as afx hold writes it: a number, a date alone, no zone, an
      // offset, milliseconds, a day that does not exist.
      '{"codevHold":1,"by":"human","at":"1","reason":"r"}',
      '{"codevHold":1,"by":"human","at":"2026-12-04","reason":"r"}',
      '{"codevHold":1,"by":"human","at":"2026-12-04T18:00:00","reason":"r"}',
      '{"codevHold":1,"by":"human","at":"2026-12-04T18:00:00+01:00","reason":"r"}',
      '{"codevHold":1,"by":"human","at":"2026-12-04T18:00:00.000Z","reason":"r"}',
      '{"codevHold":1,"by":"human","at":"2026-02-30T18:00:00Z","reason":"r"}',
      '{"codevHold":1,"by":"human","at":"2026-12-04T18:00:00Z","reason":"\\u001b[31m"}',
      '[1]',
    ]) {
      expect(parseHold(foreign), foreign).toEqual({ kind: 'foreign', text: foreign });
    }
  });

  it("prints a foreign lock's control characters as escapes", () => {
    expect(describeHold({ kind: 'foreign', text: 'a\u001b[2Jb' })).toBe('locked outside Codev: a\\u001b[2Jb');
    expect(describeHold({ kind: 'foreign', text: '' })).toBe('locked outside Codev: (no reason given)');
  });

  it('holdSetter maps identities to a setter spelling', () => {
    expect(holdSetter(architect('ob-refine') as never)).toEqual({ ok: true, by: 'architect:ob-refine' });
    expect(holdSetter(() => { throw new WhoamiError('none', 'none'); })).toEqual({ ok: true, by: 'human' });
    expect(holdSetter(() => { throw new WhoamiError('bad', 'invalid'); })).toMatchObject({ ok: false, code: 2 });
    expect(holdSetter(architect('two words') as never)).toMatchObject({ ok: false, code: 2 });
  });
});
