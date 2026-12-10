/**
 * Spec 1229, contract 8: porch never commits a state record on the base branch or a detached
 * HEAD, and pushes a builder's branch to the remote git itself would push it to (S12, S13).
 *
 * Real git, in scratch repositories with bare remotes (`helpers/real-repo.ts`): every claim
 * about a commit or a push is checked on the repositories themselves. The writes are driven
 * through `porch approve` and `porch done`, as a person would run them.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { approve, done } from '../index.js';
import { writeState, writeStateAndCommit, readState, getStatusPath } from '../state.js';
import { StateWriteRefusedError } from '../git-target.js';
import type { ProjectState } from '../types.js';
import { useRealRepo, type RealRepo } from './helpers/real-repo.js';

const PROTOCOL = {
  name: 'spec1229-guard',
  version: '1.0.0',
  phases: [{ id: 'build', name: 'Build', gate: 'build-approval', next: null }],
};
const ID = '1229';
const TITLE = 'base-guard';
const GATE = 'build-approval';
const APPROVED_SUBJECT = `chore(porch): ${ID} ${GATE} gate-approved`;
const REQUESTED_SUBJECT = `chore(porch): ${ID} ${GATE} gate-requested`;

function projectState(requested: boolean): ProjectState {
  return {
    id: ID,
    title: TITLE,
    protocol: PROTOCOL.name,
    phase: 'build',
    plan_phases: [],
    current_plan_phase: null,
    gates: {
      [GATE]: requested ? { status: 'pending', requested_at: '2026-01-01T00:00:00.000Z' } : { status: 'pending' },
    },
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

/**
 * Commit the test protocol and the project's status.yaml on `main` in the checkout and push
 * them, so the checkout starts clean and `origin` holds the project. Returns the status path.
 */
function seedProject(repo: RealRepo, requested: boolean): string {
  const protocolPath = path.join(repo.checkout, 'codev', 'protocols', PROTOCOL.name, 'protocol.json');
  fs.mkdirSync(path.dirname(protocolPath), { recursive: true });
  fs.writeFileSync(protocolPath, JSON.stringify(PROTOCOL, null, 2));
  const statusPath = getStatusPath(repo.checkout, ID, TITLE);
  writeState(statusPath, projectState(requested));
  repo.git(repo.checkout, 'add', '--', 'codev');
  repo.git(repo.checkout, 'commit', '-q', '-m', 'seed project');
  repo.git(repo.checkout, 'push', '-q', 'origin', 'main');
  return statusPath;
}

interface Snapshot {
  file: string;
  head: string | null;
  status: string;
  remotes: Record<string, string>;
}

function snapshot(repo: RealRepo, statusPath: string, bares: string[]): Snapshot {
  const remotes: Record<string, string> = {};
  for (const bare of bares) remotes[bare] = repo.git(bare, 'for-each-ref', '--format=%(refname) %(objectname)');
  return {
    file: fs.readFileSync(statusPath, 'utf-8'),
    head: repo.tryGit(repo.checkout, 'rev-parse', 'HEAD'),
    status: repo.git(repo.checkout, 'status', '--porcelain'),
    remotes,
  };
}

/** The write is refused with `reason`, and nothing changed: file, commit, tree or any remote. */
async function expectRefused(
  repo: RealRepo,
  statusPath: string,
  bares: string[],
  write: () => Promise<void>,
  reason: StateWriteRefusedError['reason'],
): Promise<StateWriteRefusedError> {
  const before = snapshot(repo, statusPath, bares);
  const error = await write().then(
    () => {
      throw new Error('expected the write to be refused');
    },
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(StateWriteRefusedError);
  const refusal = error as StateWriteRefusedError;
  expect(refusal.reason).toBe(reason);
  expect(refusal.message).toContain(`Checkout: ${repo.checkout}`);
  expect(snapshot(repo, statusPath, bares)).toEqual(before);
  expect(before.status).toBe('');
  return refusal;
}

const approveGate = (repo: RealRepo) => () => approve(repo.checkout, ID, GATE, true);
const doneBuild = (repo: RealRepo) => () => done(repo.checkout, ID);

function lastSubject(repo: RealRepo): string {
  return repo.git(repo.checkout, 'log', '-1', '--format=%s').trim();
}

function headSha(repo: RealRepo): string {
  return repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
}

let logSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  logSpy.mockRestore();
});

describe('Spec 1229 S12: porch refuses to commit a state record on the base or a detached HEAD', () => {
  const realRepo = useRealRepo();

  it('refuses on main, in a checkout that holds the project\'s only copy', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const refusal = await expectRefused(repo, statusPath, [repo.origin], approveGate(repo), 'base-branch');
    expect(refusal.message).toContain('base branch main');
    expect(refusal.message).toContain('refs/remotes/origin/HEAD');
    expect(readState(statusPath).gates[GATE].status).toBe('pending');
  });

  it('refuses on main in a fork layout: origin/HEAD records the upstream, the push remote is the fork', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const fork = repo.addRemote('fork');
    repo.git(repo.checkout, 'config', 'remote.pushDefault', 'fork');
    const refusal = await expectRefused(repo, statusPath, [repo.origin, fork], approveGate(repo), 'base-branch');
    expect(refusal.message).toContain('Branch:   main');
  });

  it('refuses on main when the only recorded default belongs to a remote whose name holds a slash', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const upstream = repo.addRemote('up/stream');
    repo.git(repo.checkout, 'symbolic-ref', 'refs/remotes/up/stream/HEAD', 'refs/remotes/up/stream/main');
    repo.dropRemoteHead('origin');
    const refusal = await expectRefused(repo, statusPath, [repo.origin, upstream], approveGate(repo), 'base-branch');
    expect(refusal.message).toContain('base branch main');
    expect(refusal.message).toContain('refs/remotes/up/stream/HEAD');
  });

  it('refuses on a detached HEAD', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, false);
    repo.cutBranch('builder/spir-1229');
    repo.detach();
    const refusal = await expectRefused(repo, statusPath, [repo.origin], doneBuild(repo), 'detached-head');
    expect(refusal.message).toContain('detached HEAD');
  });

  it('refuses when no remote records a default branch, printing both fixes; after the offline fix the write lands', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    repo.cutBranch('builder/spir-1229');
    repo.dropRemoteHead('origin');
    const refusal = await expectRefused(repo, statusPath, [repo.origin], approveGate(repo), 'no-remote-head');
    expect(refusal.message).toContain('Branch:   builder/spir-1229');
    expect(refusal.message).toContain('git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/<default-branch>');
    expect(refusal.message).toContain('git remote set-head origin --auto');

    repo.git(repo.checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    await approveGate(repo)();
    expect(readState(statusPath).gates[GATE].status).toBe('approved');
    expect(lastSubject(repo)).toBe(APPROVED_SUBJECT);
    expect(repo.tip(repo.origin, 'builder/spir-1229')).toBe(headSha(repo));
    expect(repo.git(repo.checkout, 'status', '--porcelain')).toBe('');
  });

  it('refuses with no remote at all, asking for one and offering no origin/HEAD fix', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    repo.cutBranch('builder/spir-1229');
    repo.git(repo.checkout, 'remote', 'remove', 'origin');
    const refusal = await expectRefused(repo, statusPath, [repo.origin], approveGate(repo), 'no-remote');
    expect(refusal.message).toContain('has no remote');
    expect(refusal.message).toContain('git remote add');
    expect(refusal.message).not.toContain('symbolic-ref');
    expect(refusal.message).not.toContain('set-head');
  });

  it('fails without writing when a remote HEAD points outside its own remote', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    repo.addRemote('fork');
    repo.cutBranch('builder/spir-1229');
    repo.git(repo.checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/fork/main');
    const before = fs.readFileSync(statusPath, 'utf-8');
    await expect(approveGate(repo)()).rejects.toThrow(/points at refs\/remotes\/fork\/main.*git remote set-head origin --auto/s);
    expect(fs.readFileSync(statusPath, 'utf-8')).toBe(before);
    expect(lastSubject(repo)).toBe('seed project');
  });
});

describe('Spec 1229 S13: porch pushes to the branch\'s push remote by git\'s precedence', () => {
  const realRepo = useRealRepo();

  it('with branch.<b>.pushRemote=fork, lands on fork; origin and branch.<b>.remote are unchanged', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const fork = repo.addRemote('fork');
    repo.cutBranch('builder/spir-1229', 'origin/main');
    repo.git(repo.checkout, 'config', 'branch.builder/spir-1229.pushRemote', 'fork');
    const originRefs = repo.git(repo.origin, 'for-each-ref', '--format=%(refname) %(objectname)');

    await approveGate(repo)();

    expect(readState(statusPath).gates[GATE].status).toBe('approved');
    expect(lastSubject(repo)).toBe(APPROVED_SUBJECT);
    expect(repo.tip(fork, 'builder/spir-1229')).toBe(headSha(repo));
    expect(repo.git(repo.origin, 'for-each-ref', '--format=%(refname) %(objectname)')).toBe(originRefs);
    expect(repo.git(repo.checkout, 'config', '--get', 'branch.builder/spir-1229.remote').trim()).toBe('origin');
    expect(repo.git(repo.checkout, 'rev-parse', '--abbrev-ref', 'builder/spir-1229@{upstream}').trim()).toBe('origin/main');
  });

  it('with nothing configured and no upstream, pushes to origin and sets upstream tracking', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, false);
    repo.cutBranch('builder/spir-1229');
    expect(repo.tryGit(repo.checkout, 'rev-parse', '--abbrev-ref', 'builder/spir-1229@{upstream}')).toBeNull();

    await doneBuild(repo)();

    expect(readState(statusPath).gates[GATE].requested_at).toBeDefined();
    expect(lastSubject(repo)).toBe(REQUESTED_SUBJECT);
    expect(repo.tip(repo.origin, 'builder/spir-1229')).toBe(headSha(repo));
    expect(repo.git(repo.checkout, 'rev-parse', '--abbrev-ref', 'builder/spir-1229@{upstream}').trim())
      .toBe('origin/builder/spir-1229');
  });

  it('for a branch cut from origin/main with remote.pushDefault=fork, pushes to fork and keeps upstream origin/main', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const fork = repo.addRemote('fork');
    repo.git(repo.checkout, 'config', 'remote.pushDefault', 'fork');
    repo.cutBranch('builder/spir-1229', 'origin/main');
    const originMain = repo.tip(repo.origin, 'main');

    await approveGate(repo)();

    expect(readState(statusPath).gates[GATE].status).toBe('approved');
    expect(repo.tip(fork, 'builder/spir-1229')).toBe(headSha(repo));
    expect(repo.tip(repo.origin, 'builder/spir-1229')).toBeNull();
    expect(repo.tip(repo.origin, 'main')).toBe(originMain);
    expect(repo.git(repo.checkout, 'rev-parse', '--abbrev-ref', 'builder/spir-1229@{upstream}').trim()).toBe('origin/main');
  });

  it('branch.<b>.pushRemote takes precedence over remote.pushDefault', async () => {
    const repo = realRepo();
    seedProject(repo, true);
    const fork = repo.addRemote('fork');
    const other = repo.addRemote('other');
    repo.git(repo.checkout, 'config', 'remote.pushDefault', 'other');
    repo.cutBranch('builder/spir-1229', 'origin/main');
    repo.git(repo.checkout, 'config', 'branch.builder/spir-1229.pushRemote', 'fork');

    await approveGate(repo)();

    expect(repo.tip(fork, 'builder/spir-1229')).toBe(headSha(repo));
    expect(repo.tip(other, 'builder/spir-1229')).toBeNull();
  });

  it('with only branch.<b>.remote set, pushes to that remote', async () => {
    const repo = realRepo();
    seedProject(repo, true);
    const fork = repo.addRemote('fork');
    repo.cutBranch('builder/spir-1229', 'fork/main');

    await approveGate(repo)();

    expect(repo.tip(fork, 'builder/spir-1229')).toBe(headSha(repo));
    expect(repo.tip(repo.origin, 'builder/spir-1229')).toBeNull();
    expect(repo.git(repo.checkout, 'rev-parse', '--abbrev-ref', 'builder/spir-1229@{upstream}').trim()).toBe('fork/main');
  });

  it('refuses a push remote of "." (a branch tracking a local branch)', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    repo.cutBranch('builder/spir-1229', 'main');
    expect(repo.git(repo.checkout, 'config', '--get', 'branch.builder/spir-1229.remote').trim()).toBe('.');
    const refusal = await expectRefused(repo, statusPath, [repo.origin], approveGate(repo), 'local-push-remote');
    expect(refusal.message).toContain('branch.builder/spir-1229.remote');
  });
});

describe('Spec 1229: porch\'s git stays off under vitest without the opt-in', () => {
  let dir = '';
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'porch-1229-noio-')));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes status.yaml in a directory that is not a git repository, with no git and no target check', async () => {
    vi.stubEnv('CODEV_PORCH_TEST_REAL_IO', '');
    const statusPath = getStatusPath(dir, ID, TITLE);
    await writeStateAndCommit(statusPath, projectState(true), 'chore(porch): test');
    expect(readState(statusPath).gates[GATE].requested_at).toBe('2026-01-01T00:00:00.000Z');
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
  });

  it('with the opt-in, a directory that is not a git repository fails naming git, and writes nothing', async () => {
    vi.stubEnv('CODEV_PORCH_TEST_REAL_IO', '1');
    const statusPath = getStatusPath(dir, ID, TITLE);
    await expect(writeStateAndCommit(statusPath, projectState(true), 'chore(porch): test'))
      .rejects.toThrow(/porch could not read git state in .*git symbolic-ref -q --short HEAD exited 128/s);
    expect(fs.existsSync(statusPath)).toBe(false);
  });
});
