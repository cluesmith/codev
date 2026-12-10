/**
 * Spec 1229, contract 7: after the merge, porch records nothing that reaches the base.
 *
 * - S11: a porch write for a project whose PR already merged still lands on the branch, and
 *   says on stderr that it stays there; the forge read behind that is bounded, made only once
 *   the merge-deciding gate has been requested, and never fails or holds the write.
 * - S10: `porch done <id> --merged N` writes nothing and exits 0.
 *
 * Real git (`helpers/real-repo.ts`), with the forge's answer injected.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import { approve, cli, done } from '../index.js';
import { writeState, writeStateAndCommit, readState, getStatusPath } from '../state.js';
import { POST_MERGE_READ_TIMEOUT_MS } from '../post-merge-notice.js';
import { setPrStateReaderForTests, type PrStateReader } from '../../../lib/pr-state-read.js';
import type { PrState } from '../../../lib/pr-state.js';
import type { ProjectState } from '../types.js';
import { useRealRepo, type RealRepo } from './helpers/real-repo.js';

const ID = '77';
const TITLE = 'post-merge';
const BRANCH = 'builder/bugfix-77';
const PR = 42;
const MERGED_AT = '2026-12-10T08:00:00Z';
const PROTOCOL = {
  name: 'spec1229-notice',
  version: '1.0.0',
  phases: [
    { id: 'fix', name: 'Fix', type: 'once', next: 'pr' },
    { id: 'pr', name: 'PR', type: 'once', gate: 'pr', next: null },
  ],
};
const NOTICE = 'reaches the base only through porch repair';

/** BUGFIX-shaped, with PR #42 on record; `requested` says whether the `pr` gate was asked. */
function projectState(requested: boolean): ProjectState {
  return {
    id: ID,
    title: TITLE,
    protocol: PROTOCOL.name,
    phase: requested ? 'pr' : 'fix',
    plan_phases: [],
    current_plan_phase: null,
    gates: { pr: requested ? { status: 'pending', requested_at: '2026-12-10T07:00:00.000Z', pr: PR } : { status: 'pending' } },
    iteration: 1,
    build_complete: false,
    history: [],
    pr_history: [{ phase: 'fix', pr_number: PR, branch: BRANCH, created_at: '2026-12-10T06:00:00.000Z' }],
    started_at: '2026-12-10T06:00:00.000Z',
    updated_at: '2026-12-10T07:00:00.000Z',
  };
}

/** The protocol on `main`; the project on the builder branch, pushed with upstream. Returns the status path. */
function seedProject(repo: RealRepo, requested: boolean): string {
  repo.commit(repo.checkout, { [`codev/protocols/${PROTOCOL.name}/protocol.json`]: JSON.stringify(PROTOCOL, null, 2) }, 'protocol');
  repo.git(repo.checkout, 'push', '-q', 'origin', 'main');
  repo.cutBranch(BRANCH);
  const statusPath = getStatusPath(repo.checkout, ID, TITLE);
  writeState(statusPath, projectState(requested));
  repo.git(repo.checkout, 'add', '--', 'codev/projects');
  repo.git(repo.checkout, 'commit', '-q', '-m', 'seed project');
  repo.git(repo.checkout, 'push', '-q', '-u', 'origin', BRANCH);
  return statusPath;
}

function forgeAnswers(answer: PrState | (() => Promise<PrState>)): ReturnType<typeof vi.fn<PrStateReader>> {
  const reader = vi.fn<PrStateReader>(typeof answer === 'function' ? answer : async () => answer);
  setPrStateReaderForTests(reader);
  return reader;
}

function head(repo: RealRepo): string {
  return repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
}

function lastSubject(repo: RealRepo): string {
  return repo.git(repo.checkout, 'log', '-1', '--format=%s').trim();
}

let stderr: string[];
let stdout: string[];
beforeEach(() => {
  stderr = [];
  stdout = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(' '));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('Spec 1229 S11: a write after the merge lands on the branch and says it stays there', () => {
  const realRepo = useRealRepo();

  it('with the PR read as merged, approving the pr gate commits and pushes, and stderr carries the notice', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const reader = forgeAnswers({ state: 'merged', mergedAt: MERGED_AT });

    await approve(repo.checkout, ID, 'pr', true);

    expect(readState(statusPath).gates.pr.status).toBe('approved');
    expect(lastSubject(repo)).toBe(`chore(porch): ${ID} pr gate-approved`);
    expect(repo.tip(repo.origin, BRANCH)).toBe(head(repo));
    expect(reader.mock.calls.map(([n]) => n)).toEqual([PR]);
    const notice = stderr.join('');
    expect(notice).toContain(`porch: PR #${PR} merged at ${MERGED_AT}, before this record.`);
    expect(notice).toContain(`The record is committed and pushed to ${BRANCH}`);
    expect(notice).toContain(NOTICE);
  });

  it('with the PR read as open, the write lands and there is no notice', async () => {
    const repo = realRepo();
    seedProject(repo, true);
    const reader = forgeAnswers({ state: 'open' });

    await approve(repo.checkout, ID, 'pr', true);

    expect(repo.tip(repo.origin, BRANCH)).toBe(head(repo));
    expect(reader).toHaveBeenCalledTimes(1);
    expect(stderr.join('')).not.toContain(NOTICE);
  });

  it('a forge read that hangs past its bound gives a completed write and no notice (test 9a)', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const reader = forgeAnswers(() => new Promise<PrState>(() => {}));
    const startedAt = Date.now();

    await approve(repo.checkout, ID, 'pr', true);

    const elapsed = Date.now() - startedAt;
    expect(readState(statusPath).gates.pr.status).toBe('approved');
    expect(repo.tip(repo.origin, BRANCH)).toBe(head(repo));
    expect(reader).toHaveBeenCalledTimes(1);
    expect(stderr.join('')).not.toContain(NOTICE);
    // Abandoned at the bound plus readPrState's one-second grace, not held open.
    expect(elapsed).toBeLessThan(POST_MERGE_READ_TIMEOUT_MS + 4_000);
  }, 20_000);

  it('before the pr gate is requested, the reader is not called', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, false);
    const reader = forgeAnswers({ state: 'merged', mergedAt: MERGED_AT });

    await done(repo.checkout, ID, undefined, { pr: 43, branch: BRANCH });

    expect(readState(statusPath).pr_history?.map((entry) => entry.pr_number)).toEqual([PR, 43]);
    expect(repo.tip(repo.origin, BRANCH)).toBe(head(repo));
    expect(reader).not.toHaveBeenCalled();
    expect(stderr.join('')).not.toContain(NOTICE);
  });

  it('a protocol porch cannot load gives a completed write, no read and no notice', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const reader = forgeAnswers({ state: 'merged', mergedAt: MERGED_AT });
    const state = readState(statusPath);
    state.protocol = 'no-such-protocol';

    await writeStateAndCommit(statusPath, state, `chore(porch): ${ID} unknown protocol`);

    expect(lastSubject(repo)).toBe(`chore(porch): ${ID} unknown protocol`);
    expect(repo.tip(repo.origin, BRANCH)).toBe(head(repo));
    expect(reader).not.toHaveBeenCalled();
    expect(stderr.join('')).not.toContain(NOTICE);
  });

  it('a second project written in the same process gets its own read and its own notice', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const reader = forgeAnswers({ state: 'merged', mergedAt: MERGED_AT });
    const other: ProjectState = { ...projectState(true), id: '78', title: 'second' };
    other.gates = { pr: { status: 'pending', requested_at: '2026-12-10T07:00:00.000Z', pr: 43 } };
    other.pr_history = [{ phase: 'fix', pr_number: 43, branch: BRANCH, created_at: '2026-12-10T06:00:00.000Z' }];

    await writeStateAndCommit(statusPath, readState(statusPath), `chore(porch): ${ID} first`);
    await writeStateAndCommit(getStatusPath(repo.checkout, '78', 'second'), other, 'chore(porch): 78 second');

    expect(reader.mock.calls.map(([n]) => n)).toEqual([PR, 43]);
    const notices = stderr.join('');
    expect(notices).toContain(`porch: PR #${PR} merged`);
    expect(notices).toContain('porch: PR #43 merged');
  });

  it('the read is made at most once per process: a second write neither reads nor repeats the notice', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const reader = forgeAnswers({ state: 'merged', mergedAt: MERGED_AT });

    await approve(repo.checkout, ID, 'pr', true);
    const state = readState(statusPath);
    state.phase = 'verified';
    await writeStateAndCommit(statusPath, state, `chore(porch): ${ID} protocol complete`);

    expect(lastSubject(repo)).toBe(`chore(porch): ${ID} protocol complete`);
    expect(repo.tip(repo.origin, BRANCH)).toBe(head(repo));
    expect(reader).toHaveBeenCalledTimes(1);
    expect(stderr.join('').split(NOTICE)).toHaveLength(2);
  });
});

describe('Spec 1229 S10: porch done --merged writes nothing', () => {
  const realRepo = useRealRepo();

  it('exits 0, leaves status.yaml byte-identical, makes no commit and pushes nothing, and says why', async () => {
    const repo = realRepo();
    const statusPath = seedProject(repo, true);
    const before = { file: fs.readFileSync(statusPath, 'utf-8'), head: head(repo), tip: repo.tip(repo.origin, BRANCH) };
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const reader = forgeAnswers({ state: 'merged', mergedAt: MERGED_AT });

    const cwd = process.cwd();
    try {
      await cli(['-C', repo.checkout, 'done', ID, '--merged', String(PR)]);
    } finally {
      process.chdir(cwd);
    }

    expect(exit).not.toHaveBeenCalled();
    expect(fs.readFileSync(statusPath, 'utf-8')).toBe(before.file);
    expect(head(repo)).toBe(before.head);
    expect(repo.tip(repo.origin, BRANCH)).toBe(before.tip);
    expect(repo.git(repo.checkout, 'status', '--porcelain')).toBe('');
    expect(reader).not.toHaveBeenCalled();
    expect(stdout.join('\n')).toContain(`porch no longer records merges: PR #${PR}'s merged state is read from the forge. Nothing was written.`);
  });
});
