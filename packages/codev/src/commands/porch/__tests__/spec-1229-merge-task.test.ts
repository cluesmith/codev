/**
 * Spec 1229, contracts 4 and 7: the merge task `porch next` hands at a project's final record
 * (S6, S7, S8's "never a head that is not a full commit id").
 *
 * Real git (`helpers/real-repo.ts`): the project sits on a builder branch in a scratch clone
 * with a bare `origin`, so the local head and the pushed tip are git's own answers. The forge's
 * answer for the PR is injected with `setPrStateReaderForTests`. Every case is driven through
 * `porch next`, as a builder would run it.
 */

import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { next } from '../next.js';
import { writeState, readState, getStatusPath } from '../state.js';
import { setPrStateReaderForTests, type PrStateReader } from '../../../lib/pr-state-read.js';
import type { PrState } from '../../../lib/pr-state.js';
import type { ProjectState } from '../types.js';
import { REAL_GIT } from '../../check/__tests__/helpers/git-fixture.js';
import { useRealRepo, type RealRepo } from './helpers/real-repo.js';

const ID = '77';
const TITLE = 'merge-task';
const BRANCH = 'builder/bugfix-77';
const PR = 42;
const MERGED_AT = '2026-12-10T08:00:00Z';

const PROTOCOLS: Record<string, object> = {
  'spec1229-bugfix': {
    name: 'spec1229-bugfix',
    version: '1.0.0',
    phases: [
      { id: 'fix', name: 'Fix', type: 'once', next: 'pr' },
      { id: 'pr', name: 'PR', type: 'once', gate: 'pr', next: null },
    ],
  },
  'spec1229-spir': {
    name: 'spec1229-spir',
    version: '1.0.0',
    phases: [
      { id: 'review', name: 'Review', type: 'once', gate: 'pr', next: 'verify' },
      { id: 'verify', name: 'Verify', type: 'once', gate: 'verify-approval', next: null },
    ],
  },
  'spec1229-maintain': {
    name: 'spec1229-maintain',
    version: '1.0.0',
    phases: [
      { id: 'maintain', name: 'Maintain', type: 'once', next: 'review' },
      { id: 'review', name: 'Review', type: 'once', gate: 'maintain-complete', next: null },
    ],
  },
  'spec1229-experiment': {
    name: 'spec1229-experiment',
    version: '1.0.0',
    phases: [
      { id: 'execute', name: 'Execute', type: 'once', next: 'analyze' },
      { id: 'analyze', name: 'Analyze', type: 'once', gate: 'experiment-complete', next: null },
    ],
  },
};

interface Seed {
  protocol?: keyof typeof PROTOCOLS;
  /** The PR on record; null for none. */
  pr?: number | null;
  /** The merge-deciding gate's name. */
  gate?: string;
}

function terminalState(seed: Seed): ProjectState {
  const pr = seed.pr === undefined ? PR : seed.pr;
  const gate = seed.gate ?? 'pr';
  return {
    id: ID,
    title: TITLE,
    protocol: seed.protocol ?? 'spec1229-bugfix',
    phase: 'verified',
    plan_phases: [],
    current_plan_phase: null,
    gates: {
      [gate]: {
        status: 'approved',
        requested_at: '2026-12-10T07:00:00.000Z',
        approved_at: '2026-12-10T07:30:00.000Z',
        ...(pr === null ? {} : { pr }),
      },
    },
    iteration: 1,
    build_complete: false,
    history: [],
    ...(pr === null ? {} : { pr_history: [{ phase: 'pr', pr_number: pr, branch: BRANCH, created_at: '2026-12-10T06:00:00.000Z' }] }),
    started_at: '2026-12-10T06:00:00.000Z',
    updated_at: '2026-12-10T07:30:00.000Z',
  };
}

/**
 * The protocols on `main`, pushed; then the builder branch carrying the project at its final
 * record, pushed with upstream tracking. Returns the branch head, which is also the pushed tip.
 */
function seedProject(repo: RealRepo, seed: Seed = {}): string {
  const files: Record<string, string> = {};
  for (const [name, protocol] of Object.entries(PROTOCOLS)) {
    files[`codev/protocols/${name}/protocol.json`] = JSON.stringify(protocol, null, 2);
  }
  repo.commit(repo.checkout, files, 'protocols');
  repo.git(repo.checkout, 'push', '-q', 'origin', 'main');
  repo.cutBranch(BRANCH);
  writeState(getStatusPath(repo.checkout, ID, TITLE), terminalState(seed));
  repo.git(repo.checkout, 'add', '--', 'codev/projects');
  repo.git(repo.checkout, 'commit', '-q', '-m', `chore(porch): ${ID} protocol complete`);
  repo.git(repo.checkout, 'push', '-q', '-u', 'origin', BRANCH);
  return repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
}

/** Answer every forge read with `state`, recording the PR numbers asked for. */
function forgeAnswers(state: PrState): ReturnType<typeof vi.fn<PrStateReader>> {
  const reader = vi.fn<PrStateReader>(async () => state);
  setPrStateReaderForTests(reader);
  return reader;
}

function writeForgeConfig(repo: RealRepo, forge: Record<string, string | null>): void {
  fs.mkdirSync(path.join(repo.checkout, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(repo.checkout, '.codev', 'config.json'), JSON.stringify({ forge }));
}

/** A `git` first on PATH that answers `rev-parse --verify HEAD` / `ls-remote` from the environment, else runs the real git. */
function stubGit(repo: RealRepo, answers: { head?: string; lsRemote?: string }): void {
  const bin = path.join(repo.root, 'stub-bin');
  fs.mkdirSync(bin, { recursive: true });
  const script = [
    '#!/bin/sh',
    'if [ "$1" = rev-parse ] && [ "$2" = --verify ] && [ "$3" = HEAD ] && [ -n "$STUB_GIT_HEAD" ]; then',
    '  if [ "$STUB_GIT_HEAD" = FAIL ]; then echo "fatal: stub git refuses rev-parse" >&2; exit 128; fi',
    '  printf "%s\\n" "$STUB_GIT_HEAD"; exit 0',
    'fi',
    'if [ "$1" = ls-remote ] && [ -n "$STUB_GIT_LS_REMOTE" ]; then printf "%s\\n" "$STUB_GIT_LS_REMOTE"; exit 0; fi',
    `exec "${REAL_GIT}" "$@"`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(bin, 'git'), script, { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH ?? ''}`);
  if (answers.head !== undefined) vi.stubEnv('STUB_GIT_HEAD', answers.head);
  if (answers.lsRemote !== undefined) vi.stubEnv('STUB_GIT_LS_REMOTE', answers.lsRemote);
}

function only<T>(items: T[] | undefined): T {
  expect(items).toHaveLength(1);
  return items![0];
}

describe('Spec 1229 S7: the merge task names the PR and the head, and only when the three heads agree', () => {
  const realRepo = useRealRepo();

  it('with the local head, the pushed tip and the forge head equal, names N and S, CLEAR, and both variables', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    const reader = forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    const task = only(result.tasks);
    expect(task.subject).toBe(`Merge PR #${PR} at ${head.slice(0, 12)}`);
    expect(task.description).toContain(`codev check pr ${PR}`);
    expect(task.description).toContain(`Merge only when it reports CLEAR for head ${head}`);
    expect(task.description).toMatch(new RegExp(`CODEV_PR_NUMBER=${PR} CODEV_PR_HEAD_SHA=${head} \\S*pr-merge\\.sh`));
    expect(task.description).toContain('Do NOT squash merge');
    expect(task.description).toContain(`The forge reports the same head for PR #${PR}.`);
    expect(task.description).toContain(`afx send architect "Project ${ID} complete. PR merged. Ready for cleanup."`);
    expect(reader.mock.calls.map(([n]) => n)).toEqual([PR]);
  });

  it('an unpushed local commit gives no merge command: "push first", naming both SHAs', async () => {
    const repo = realRepo();
    const pushed = seedProject(repo);
    const local = repo.commit(repo.checkout, { 'notes.md': 'one more thing\n' }, 'unpushed');
    forgeAnswers({ state: 'open', headSha: pushed });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('tasks');
    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: push first');
    expect(task.description).toContain(`Local head: ${local}`);
    expect(task.description).toContain(`Pushed tip: ${pushed} (origin/${BRANCH})`);
    expect(task.description).toContain(`porch next ${ID}`);
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  it('a branch the push remote does not have gives no merge command and says so', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    repo.git(repo.checkout, 'push', '-q', 'origin', '--delete', BRANCH);
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('tasks');
    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: push first');
    expect(task.description).toContain(`Local head: ${head}`);
    expect(task.description).toContain(`Pushed tip: none: origin has no branch ${BRANCH}`);
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  it('a forge head that differs gives no merge command, naming both SHAs', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    const other = 'f'.repeat(40);
    forgeAnswers({ state: 'open', headSha: other });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('tasks');
    const task = only(result.tasks);
    expect(task.subject).toBe(`Before the merge: PR #${PR} points at another head`);
    expect(task.description).toContain(`PR #${PR} head (forge): ${other}`);
    expect(task.description).toContain(`Local head = pushed tip: ${head} (origin/${BRANCH})`);
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  it('an unreadable pr-view hands the task marked "forge head not checked", with the read\'s reason', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    forgeAnswers({ state: 'not checked', reason: 'rate-limited' });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    const task = only(result.tasks);
    expect(task.description).toContain('forge head not checked: rate-limited.');
    expect(task.description).toContain(`CODEV_PR_NUMBER=${PR} CODEV_PR_HEAD_SHA=${head} `);
  });

  it('a pr-view answer with no head hands the task marked "forge head not checked"', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    forgeAnswers({ state: 'open' });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    const task = only(result.tasks);
    expect(task.description).toContain(`forge head not checked: pr-view supplied no head for PR #${PR}.`);
    expect(task.description).toContain(`CODEV_PR_HEAD_SHA=${head} `);
  });

  it('with pr-merge set to null in config, the maintainers merge: no merge command', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    writeForgeConfig(repo, { 'pr-merge': null });
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    const task = only(result.tasks);
    expect(task.subject).toBe(`PR #${PR} is complete for review`);
    expect(task.description).toContain(`PR #${PR} is complete for review at head ${head}.`);
    expect(task.description).toContain(`the project ends when the maintainers merge PR #${PR}`);
    expect(task.description).toContain(
      `afx send architect "Project ${ID} complete for review: PR #${PR} at ${head.slice(0, 12)}. The project ends when the maintainers merge it."`,
    );
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  it('a pr-merge override is handed with only the forge settings it reads; any other key\'s value appears nowhere', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    // The script reads CODEV_REPO; the command line itself reads CODEV_MERGE_NOTE.
    const script = path.join(path.dirname(repo.checkout), 'merge.sh');
    // Its comment names the token, and once read it: neither is a read, so the token stays unprinted.
    fs.writeFileSync(
      script,
      '#!/bin/sh\n# CODEV_API_TOKEN is not needed here (it was: --token "$CODEV_API_TOKEN")\n' +
        'gh pr merge "$CODEV_PR_NUMBER" --repo "$CODEV_REPO" --match-head-commit "$CODEV_PR_HEAD_SHA"\n',
    );
    const SECRET = 'tok-SECRET-1229-never-printed';
    writeForgeConfig(repo, {
      'pr-merge': `sh ${script} --note "$CODEV_MERGE_NOTE"`,
      repo: 'acme/widgets',
      'merge-note': "it's merged",
      'api-token': SECRET,
    });
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.description).toContain(
      `CODEV_MERGE_NOTE='it'\\''s merged' CODEV_REPO=acme/widgets CODEV_PR_NUMBER=${PR} CODEV_PR_HEAD_SHA=${head} sh ${script} --note "$CODEV_MERGE_NOTE"`,
    );
    const everything = JSON.stringify(result);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain('CODEV_API_TOKEN');
    expect(task.description).not.toContain('does not set');
    expect(task.description).toContain('A hand-written pr-merge override binds the head only if it uses CODEV_PR_HEAD_SHA.');
    expect(task.description).toContain('The line carries only the forge settings the command reads as shell variables');
  });

  it('a variable the merge command reads that the configuration does not set is named, never printed empty', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    writeForgeConfig(repo, { 'pr-merge': 'my-merge --method "$CODEV_MERGE_METHOD"', 'api-token': 'tok-unread' });
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.description).toContain(`CODEV_PR_NUMBER=${PR} CODEV_PR_HEAD_SHA=${head} my-merge --method "$CODEV_MERGE_METHOD"`);
    expect(task.description).not.toContain('CODEV_MERGE_METHOD=');
    expect(task.description).toContain(
      "The command reads CODEV_MERGE_METHOD, which this workspace's forge configuration does not set: the line above leaves it unset.",
    );
    expect(JSON.stringify(result)).not.toContain('tok-unread');
  });

  it('a script the merge command sources that porch cannot find is named in the task', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    const script = path.join(path.dirname(repo.checkout), 'merge.sh');
    fs.writeFileSync(script, '#!/bin/sh\n. "$FORGE_LIB"\ngh pr merge "$CODEV_PR_NUMBER" --match-head-commit "$CODEV_PR_HEAD_SHA"\n');
    writeForgeConfig(repo, { 'pr-merge': `sh ${script}`, 'api-token': 'tok-unfound' });
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.description).toContain(`CODEV_PR_NUMBER=${PR} CODEV_PR_HEAD_SHA=${head} sh ${script}`);
    expect(task.description).toContain(
      'The command\'s script sources "$FORGE_LIB", which porch could not find to read: a forge setting read only there is not on the line above.',
    );
    expect(JSON.stringify(result)).not.toContain('tok-unfound');
  });

  it('the Gitea preset reads CODEV_REPO through the helper it sources: a configured repo is printed, a token is not', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    writeForgeConfig(repo, { provider: 'gitea', repo: 'acme/widgets', 'api-token': 'tok-gitea' });
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.description).toMatch(new RegExp(`   CODEV_REPO=acme/widgets CODEV_PR_NUMBER=${PR} CODEV_PR_HEAD_SHA=${head} \\S*gitea\\S*pr-merge\\.sh`));
    expect(JSON.stringify(result)).not.toContain('tok-gitea');
    expect(task.description).not.toContain('does not set');
  });

  it('the preset pr-merge reads no forge setting: a configured repo or token is not printed', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    writeForgeConfig(repo, { repo: 'acme/widgets', 'api-token': 'tok-preset' });
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.description).toMatch(new RegExp(`   CODEV_PR_NUMBER=${PR} CODEV_PR_HEAD_SHA=${head} \\S*pr-merge\\.sh`));
    expect(JSON.stringify(result)).not.toContain('tok-preset');
    expect(JSON.stringify(result)).not.toContain('CODEV_REPO');
  });

  it('names the PR the gate decides, not a PR recorded after it', async () => {
    const repo = realRepo();
    seedProject(repo);
    const statusPath = getStatusPath(repo.checkout, ID, TITLE);
    const state = readState(statusPath);
    state.pr_history!.push({ phase: 'verified', pr_number: 43, branch: BRANCH, created_at: '2026-12-10T08:00:00.000Z' });
    writeState(statusPath, state);
    repo.git(repo.checkout, 'commit', '-q', '-am', `chore(porch): ${ID} record PR #43`);
    repo.git(repo.checkout, 'push', '-q', 'origin', BRANCH);
    const head = repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
    const reader = forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    expect(reader.mock.calls.map(([n]) => n)).toEqual([PR]);
    expect(only(result.tasks).subject).toBe(`Merge PR #${PR} at ${head.slice(0, 12)}`);
  });

  it('MAINTAIN, with no pr gate, gets the merge task for the PR on its maintain-complete gate', async () => {
    const repo = realRepo();
    const head = seedProject(repo, { protocol: 'spec1229-maintain', gate: 'maintain-complete' });
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    expect(only(result.tasks).subject).toBe(`Merge PR #${PR} at ${head.slice(0, 12)}`);
  });
});

describe('Spec 1229 S7: a head porch cannot read, or that is not a full commit id, is never handed', () => {
  const realRepo = useRealRepo();
  const posixOnly = process.platform === 'win32' ? it.skip : it;

  posixOnly('a local head that is not a full commit id gives no merge command', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    forgeAnswers({ state: 'open', headSha: head });
    stubGit(repo, { head: head.slice(0, 12) });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('tasks');
    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: read the local head');
    expect(task.description).toContain(`git rev-parse HEAD gave "${head.slice(0, 12)}", not a full commit id`);
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  posixOnly('a local head git cannot read gives no merge command, with git\'s words', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    forgeAnswers({ state: 'open', headSha: head });
    stubGit(repo, { head: 'FAIL' });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: read the local head');
    expect(task.description).toContain('fatal: stub git refuses rev-parse');
  });

  posixOnly('a pushed tip that is not a full commit id gives no merge command', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    forgeAnswers({ state: 'open', headSha: head });
    stubGit(repo, { lsRemote: `${head.slice(0, 12)}\trefs/heads/${BRANCH}` });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: read the pushed branch');
    expect(task.description).toContain(`gave "${head.slice(0, 12)}", not a full commit id`);
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  it('a push remote git cannot reach gives no merge command, naming the failed read', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    repo.git(repo.checkout, 'config', `branch.${BRANCH}.pushRemote`, 'gone');
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('tasks');
    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: read the pushed branch');
    expect(task.description).toContain(`git ls-remote gone refs/heads/${BRANCH} failed:`);
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  it('a remote HEAD git cannot make sense of gives no merge command, naming the problem', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    repo.git(repo.checkout, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
    repo.git(repo.checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/fork/main');
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: read the pushed branch');
    expect(task.description).toContain('porch could not read the default branch of remote origin');
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  it('a checkout porch would not write from (a detached HEAD) gives no merge command, saying why', async () => {
    const repo = realRepo();
    const head = seedProject(repo);
    repo.detach();
    forgeAnswers({ state: 'open', headSha: head });

    const result = await next(repo.checkout, ID);

    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: read the pushed branch');
    expect(task.description).toContain('detached HEAD');
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
  });
});

describe('Spec 1229 S6 and contract 7: no PR on record, and a PR that already ended', () => {
  const realRepo = useRealRepo();

  it('a protocol with a pr gate and no PR on record gets the --pr instruction as a task, with no merge command and no forge read', async () => {
    const repo = realRepo();
    seedProject(repo, { pr: null });
    const reader = forgeAnswers({ state: 'open' });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('tasks');
    const task = only(result.tasks);
    expect(task.subject).toBe('Before the merge: record the PR');
    expect(task.description).toContain(`porch done ${ID} --pr <N> --branch <branch>`);
    expect(task.description).toContain(`Then run: porch next ${ID}`);
    expect(task.description).not.toContain('CODEV_PR_HEAD_SHA');
    expect(reader).not.toHaveBeenCalled();
  });

  it('a protocol with no pr gate and no PR on record (EXPERIMENT) returns complete with no task and the one-line note', async () => {
    const repo = realRepo();
    seedProject(repo, { protocol: 'spec1229-experiment', gate: 'experiment-complete', pr: null });
    const reader = forgeAnswers({ state: 'open' });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    expect(result.tasks).toBeUndefined();
    expect(result.summary).toBe(
      `Project ${ID} has completed the spec1229-experiment protocol. If this project opened a PR, record it with ` +
      `porch done ${ID} --pr <N> --branch <branch> and run porch next ${ID} for the merge task.`,
    );
    expect(reader).not.toHaveBeenCalled();
  });

  it('at verified with the PR read as merged, porch next returns complete and no task (contract 7)', async () => {
    const repo = realRepo();
    seedProject(repo, { protocol: 'spec1229-spir' });
    forgeAnswers({ state: 'merged', mergedAt: MERGED_AT, headSha: 'a'.repeat(40) });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    expect(result.tasks).toBeUndefined();
    expect(result.summary).toContain(`PR #${PR} merged at ${MERGED_AT}; there is nothing left to merge.`);
  });

  it('a PR read as closed returns complete with no task: nothing to merge', async () => {
    const repo = realRepo();
    seedProject(repo);
    forgeAnswers({ state: 'closed' });

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    expect(result.tasks).toBeUndefined();
    expect(result.summary).toContain(`PR #${PR} is closed without merge; nothing to merge.`);
  });
});
