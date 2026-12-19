/**
 * Spec 1229, contract 6: SPIR's and ASPIR's verify runs before the merge, and the human's
 * verify-approval is asked only when the architect asks (`porch verify --ask`). S9a, S9b, S9c;
 * test scenario 11a.
 *
 * Real git (`helpers/real-repo.ts`): the project sits on a builder branch in a scratch clone with
 * a bare `origin`, so "one commit", "pushed" and "byte-identical, no commit" are git's own
 * answers. The forge is the injected reader; no test runs `gh`.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import { approve, cli, done, rollback, status, verifyAsk, verifySkip } from '../index.js';
import { next, verifyTaskDescription } from '../next.js';
import { loadProtocol } from '../protocol.js';
import { writeState, readState, getStatusPath } from '../state.js';
import { setPrStateReaderForTests } from '../../../lib/pr-state-read.js';
import type { ProjectState } from '../types.js';
import { useRealRepo, type RealRepo } from './helpers/real-repo.js';

const ID = '77';
const TITLE = 'verify-ask';
const BRANCH = 'builder/spir-77';
const PR = 42;
const APPROVED_AT = '2026-12-10T07:30:00.000Z';

const PROTOCOLS: Record<string, object> = {
  'spec1229-spir': {
    name: 'spec1229-spir',
    version: '1.0.0',
    phases: [
      { id: 'implement', name: 'Implement', type: 'once', next: 'review' },
      { id: 'review', name: 'Review', type: 'once', gate: 'pr', next: 'verify' },
      { id: 'verify', name: 'Verify', type: 'once', gate: 'verify-approval', next: null },
    ],
  },
  'spec1229-bugfix': {
    name: 'spec1229-bugfix',
    version: '1.0.0',
    phases: [
      { id: 'fix', name: 'Fix', type: 'once', next: 'pr' },
      { id: 'pr', name: 'PR', type: 'once', gate: 'pr', next: null },
    ],
  },
};

function projectState(overrides: Partial<ProjectState>): ProjectState {
  return {
    id: ID,
    title: TITLE,
    protocol: 'spec1229-spir',
    phase: 'verify',
    plan_phases: [],
    current_plan_phase: null,
    gates: {
      pr: { status: 'approved', requested_at: '2026-12-10T07:00:00.000Z', approved_at: '2026-12-10T07:10:00.000Z', pr: PR },
      'verify-approval': { status: 'pending' },
    },
    iteration: 1,
    build_complete: false,
    history: [],
    pr_history: [{ phase: 'review', pr_number: PR, branch: BRANCH, created_at: '2026-12-10T06:00:00.000Z' }],
    started_at: '2026-12-10T06:00:00.000Z',
    updated_at: '2026-12-10T07:10:00.000Z',
    ...overrides,
  };
}

/** The protocols on `main`, pushed; the builder branch carrying the project, pushed with tracking. */
function seedProject(repo: RealRepo, state: ProjectState): string {
  const files: Record<string, string> = {};
  for (const [name, protocol] of Object.entries(PROTOCOLS)) {
    files[`codev/protocols/${name}/protocol.json`] = JSON.stringify(protocol, null, 2);
  }
  repo.commit(repo.checkout, files, 'protocols');
  repo.git(repo.checkout, 'push', '-q', 'origin', 'main');
  repo.cutBranch(BRANCH);
  writeState(statusPath(repo), state);
  repo.git(repo.checkout, 'add', '--', 'codev/projects');
  repo.git(repo.checkout, 'commit', '-q', '-m', `chore(porch): ${ID} seed`);
  repo.git(repo.checkout, 'push', '-q', '-u', 'origin', BRANCH);
  return head(repo);
}

function statusPath(repo: RealRepo): string {
  return getStatusPath(repo.checkout, ID, TITLE);
}

function head(repo: RealRepo): string {
  return repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
}

/** The commits on the branch after `since`, newest first, by subject. */
function commitsSince(repo: RealRepo, since: string): string[] {
  const out = repo.git(repo.checkout, 'log', '--format=%s', `${since}..HEAD`).trim();
  return out === '' ? [] : out.split('\n');
}

function expectPushed(repo: RealRepo): void {
  expect(repo.tip(repo.origin, BRANCH)).toBe(head(repo));
}

/** Run `fn` with console output captured, ANSI colour stripped. */
async function captured(fn: () => Promise<unknown>): Promise<string> {
  const out: string[] = [];
  const push = (...a: unknown[]) => { out.push(a.map(String).join(' ')); };
  const log = vi.spyOn(console, 'log').mockImplementation(push);
  const err = vi.spyOn(console, 'error').mockImplementation(push);
  try {
    await fn();
  } finally {
    log.mockRestore();
    err.mockRestore();
  }
  // eslint-disable-next-line no-control-regex
  return out.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
}

async function statusJson(repo: RealRepo): Promise<Record<string, unknown>> {
  const writes: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { writes.push(chunk); return true; }) as never);
  try {
    await status(repo.checkout, ID, undefined, { json: true });
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(writes.join(''));
}

/** Whether `fn` refused, with nothing written and no commit made; returns the refusal. */
async function expectRefusedUnchanged(repo: RealRepo, fn: () => Promise<unknown>): Promise<string> {
  const before = fs.readFileSync(statusPath(repo), 'utf-8');
  const headBefore = head(repo);
  const refused: { message?: string } = {};
  await captured(async () => {
    try { await fn(); } catch (err) { refused.message = (err as Error).message; }
  });
  expect(refused.message, 'expected a refusal').toBeDefined();
  expect(fs.readFileSync(statusPath(repo), 'utf-8')).toBe(before);
  expect(head(repo)).toBe(headBefore);
  return refused.message!;
}

describe('Spec 1229 S9a: porch verify --ask', () => {
  const realRepo = useRealRepo();

  it('in implement: recorded, one commit, pushed, and shown by porch status', async () => {
    const repo = realRepo();
    const seeded = seedProject(repo, projectState({ phase: 'implement', gates: { pr: { status: 'pending' }, 'verify-approval': { status: 'pending' } } }));

    expect(await captured(() => status(repo.checkout, ID))).toContain('verify: not asked (recorded as skipped when verify completes)');

    await captured(() => verifyAsk(repo.checkout, ID, 'touches the installer'));

    expect(commitsSince(repo, seeded)).toEqual([`chore(porch): ${ID} verify asked: touches the installer`]);
    expectPushed(repo);
    const state = readState(statusPath(repo));
    expect(state.context?.verify_ask_reason).toBe('touches the installer');
    expect(state.phase).toBe('implement');
    expect(await captured(() => status(repo.checkout, ID))).toContain('verify: asked — touches the installer');
    expect((await statusJson(repo)).verify).toBe('asked — touches the installer');
  });

  it('in verify: recorded, one commit, pushed', async () => {
    const repo = realRepo();
    const seeded = seedProject(repo, projectState({}));

    await captured(() => verifyAsk(repo.checkout, ID, 'owner wants to see it'));

    expect(commitsSince(repo, seeded)).toEqual([`chore(porch): ${ID} verify asked: owner wants to see it`]);
    expectPushed(repo);
    expect(readState(statusPath(repo)).context?.verify_ask_reason).toBe('owner wants to see it');
  });

  it('refuses an empty reason, writing nothing', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({}));

    expect(await expectRefusedUnchanged(repo, () => verifyAsk(repo.checkout, ID, ''))).toContain('the reason is empty');
    expect(await expectRefusedUnchanged(repo, () => verifyAsk(repo.checkout, ID, '   '))).toContain('the reason is empty');
  });

  it('refuses a protocol with no verify phase (BUGFIX), writing nothing', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({ protocol: 'spec1229-bugfix', phase: 'pr', gates: { pr: { status: 'pending' } } }));

    const refusal = await expectRefusedUnchanged(repo, () => verifyAsk(repo.checkout, ID, 'why not'));
    expect(refusal).toContain('has no verify phase');
    expect(await captured(() => status(repo.checkout, ID))).not.toContain('verify:');
    expect((await statusJson(repo)).verify).toBeNull();
  });

  it('refuses a verified project, naming "not requested" and the rollback; accepted after porch rollback <id> verify', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({ phase: 'verified', context: { verify_skip_reason: 'not requested' } }));

    const refusal = await expectRefusedUnchanged(repo, () => verifyAsk(repo.checkout, ID, 'late ask'));
    expect(refusal).toContain('skipped: not requested');
    expect(refusal).toContain(`porch rollback ${ID} verify`);

    await captured(() => rollback(repo.checkout, ID, 'verify'));
    const rolledBack = readState(statusPath(repo));
    expect(rolledBack.phase).toBe('verify');
    // The skip was verify's outcome; re-opening verify drops it with the gate.
    expect(rolledBack.context?.verify_skip_reason).toBeUndefined();

    const before = head(repo);
    await captured(() => verifyAsk(repo.checkout, ID, 'late ask'));
    expect(commitsSince(repo, before)).toEqual([`chore(porch): ${ID} verify asked: late ask`]);
    expect(await captured(() => status(repo.checkout, ID))).toContain('verify: asked — late ask');
  });

  it('refuses a project verified by approval, naming the approval time', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({
      phase: 'verified',
      gates: {
        pr: { status: 'approved', approved_at: '2026-12-10T07:10:00.000Z' },
        'verify-approval': { status: 'approved', requested_at: '2026-12-10T07:20:00.000Z', approved_at: APPROVED_AT },
      },
    }));

    expect(await expectRefusedUnchanged(repo, () => verifyAsk(repo.checkout, ID, 'again'))).toContain(`approved at ${APPROVED_AT}`);
    expect(await captured(() => status(repo.checkout, ID))).toContain(`verify: approved at ${APPROVED_AT}`);
  });
});

describe('Spec 1229 S9b: porch done in verify', () => {
  const realRepo = useRealRepo();

  it('with no ask: one commit holding phase verified and verify_skip_reason "not requested"; the gate untouched', async () => {
    const repo = realRepo();
    const seeded = seedProject(repo, projectState({}));

    const out = await captured(() => done(repo.checkout, ID));

    expect(commitsSince(repo, seeded)).toEqual([`chore(porch): ${ID} verify not requested; protocol complete`]);
    expectPushed(repo);
    const state = readState(statusPath(repo));
    expect(state.phase).toBe('verified');
    expect(state.context?.verify_skip_reason).toBe('not requested');
    expect(state.gates['verify-approval']).toEqual({ status: 'pending' });
    expect(out).toContain(`porch next ${ID}`);
    expect(await captured(() => status(repo.checkout, ID))).toContain('verify: skipped: not requested');
  });

  it('a later porch approve verify-approval is refused, naming the skip and the rollback; nothing written', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({}));
    await captured(() => done(repo.checkout, ID));

    const refusal = await expectRefusedUnchanged(repo, () => approve(repo.checkout, ID, 'verify-approval', true));
    expect(refusal).toContain('skipped: not requested');
    expect(refusal).toContain(`porch rollback ${ID} verify`);
  });

  it('with no ask, porch next then hands the merge task', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({}));
    await captured(() => done(repo.checkout, ID));
    setPrStateReaderForTests(async () => ({ state: 'open', headSha: head(repo) }));

    const result = await next(repo.checkout, ID);

    expect(result.status).toBe('complete');
    expect(result.tasks?.[0]?.subject).toBe(`Merge PR #${PR} at ${head(repo).slice(0, 12)}`);
  });

  it('with an ask: verify-approval is requested with pr: N, and porch next waits at it', async () => {
    const repo = realRepo();
    const seeded = seedProject(repo, projectState({ context: { verify_ask_reason: 'owner wants to see it' } }));

    await captured(() => done(repo.checkout, ID));

    expect(commitsSince(repo, seeded)).toEqual([`chore(porch): ${ID} verify-approval gate-requested`]);
    const state = readState(statusPath(repo));
    expect(state.phase).toBe('verify');
    expect(state.context?.verify_skip_reason).toBeUndefined();
    expect(state.gates['verify-approval'].status).toBe('pending');
    expect(state.gates['verify-approval'].requested_at).toBeDefined();
    expect(state.gates['verify-approval'].pr).toBe(PR);

    const result = await next(repo.checkout, ID);
    expect(result.status).toBe('gate_pending');
    expect(result.gate).toBe('verify-approval');
  });

  it('with an ask, the human\'s approval finishes the protocol and later asks are refused naming it', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({ context: { verify_ask_reason: 'owner wants to see it' } }));
    await captured(() => done(repo.checkout, ID));

    const out = await captured(() => approve(repo.checkout, ID, 'verify-approval', true));

    const state = readState(statusPath(repo));
    expect(state.phase).toBe('verified');
    expect(state.gates['verify-approval'].status).toBe('approved');
    expect(state.context?.verify_skip_reason).toBeUndefined();
    expect(out).toContain(`porch next ${ID}`);
    const approvedAt = state.gates['verify-approval'].approved_at!;
    expect(await expectRefusedUnchanged(repo, () => verifyAsk(repo.checkout, ID, 'again'))).toContain(`approved at ${approvedAt}`);
  });

  it('a legacy project with verify-approval already requested and no ask keeps waiting; it is not auto-skipped', async () => {
    const repo = realRepo();
    const seeded = seedProject(repo, projectState({
      gates: {
        pr: { status: 'approved', approved_at: '2026-12-10T07:10:00.000Z' },
        'verify-approval': { status: 'pending', requested_at: '2026-12-10T07:20:00.000Z' },
      },
    }));

    await captured(() => done(repo.checkout, ID));

    expect(commitsSince(repo, seeded)).toEqual([]);
    const state = readState(statusPath(repo));
    expect(state.phase).toBe('verify');
    expect(state.context?.verify_skip_reason).toBeUndefined();
    expect((await next(repo.checkout, ID)).status).toBe('gate_pending');
  });
});

describe('Spec 1229: porch verify --skip', () => {
  const realRepo = useRealRepo();

  it('outside verify is refused without claiming the PR must be merged first', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({ phase: 'implement' }));

    const refusal = await expectRefusedUnchanged(repo, () => verifySkip(repo.checkout, ID, 'not needed'));
    expect(refusal).toContain('can only be used in the verify phase (current: implement)');
    expect(refusal).not.toContain('merged');
  });

  it('in verify finishes the protocol with the reason, and points at porch next', async () => {
    const repo = realRepo();
    const seeded = seedProject(repo, projectState({ context: { verify_ask_reason: 'asked' } }));

    const out = await captured(() => verifySkip(repo.checkout, ID, 'human said skip'));

    expect(commitsSince(repo, seeded)).toEqual([`chore(porch): ${ID} verify skipped: human said skip`]);
    const state = readState(statusPath(repo));
    expect(state.phase).toBe('verified');
    expect(state.context?.verify_skip_reason).toBe('human said skip');
    expect(out).toContain(`porch next ${ID}`);
  });

  it('on a verified project is refused, naming the recorded outcome', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({ phase: 'verified', context: { verify_skip_reason: 'not requested' } }));

    expect(await expectRefusedUnchanged(repo, () => verifySkip(repo.checkout, ID, 'again'))).toContain('skipped: not requested');
  });
});

describe('Spec 1229: porch verify CLI flags', () => {
  const realRepo = useRealRepo();
  afterEach(() => vi.restoreAllMocks());

  async function runCli(repo: RealRepo, args: string[]): Promise<{ exited: number | null; stderr: string }> {
    const errors: string[] = [];
    let exited: number | null = null;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      if (exited === null) exited = code ?? 0;
      throw new Error('__process_exit__');
    }) as never);
    const cwd = process.cwd();
    try {
      process.chdir(repo.checkout);
      await cli(args).catch(() => { /* __process_exit__ */ });
    } finally {
      process.chdir(cwd);
      vi.restoreAllMocks();
    }
    return { exited, stderr: errors.join('\n') };
  }

  it('refuses --ask with --skip, --ask with no value, and --ask "" — writing nothing', async () => {
    const repo = realRepo();
    seedProject(repo, projectState({}));
    const before = fs.readFileSync(statusPath(repo), 'utf-8');
    const headBefore = head(repo);

    const both = await runCli(repo, ['verify', ID, '--ask', 'a', '--skip', 'b']);
    expect(both.exited).toBe(1);
    expect(both.stderr).toContain('--ask and --skip are mutually exclusive');

    const missing = await runCli(repo, ['verify', ID, '--ask']);
    expect(missing.exited).toBe(1);
    expect(missing.stderr).toContain('--ask requires a reason');

    const empty = await runCli(repo, ['verify', ID, '--ask', '']);
    expect(empty.exited).toBe(1);
    expect(empty.stderr).toContain('the reason is empty');

    const neither = await runCli(repo, ['verify', ID]);
    expect(neither.exited).toBe(1);
    expect(neither.stderr).toContain('porch verify <id> --ask "reason"');

    expect(fs.readFileSync(statusPath(repo), 'utf-8')).toBe(before);
    expect(head(repo)).toBe(headBefore);
  });
});

describe('Spec 1229 S9c: the verify task', () => {
  const realRepo = useRealRepo();

  it('a legacy verify-approval request with no reason: the task says porch done keeps it and waits, never "nobody is asked"', async () => {
    const repo = realRepo();
    const legacy = projectState({
      gates: {
        pr: { status: 'approved', approved_at: '2026-12-10T07:10:00.000Z' },
        'verify-approval': { status: 'pending', requested_at: '2026-12-10T07:20:00.000Z' },
      },
    });
    seedProject(repo, legacy);
    // porch next itself holds such a project at the gate; the task text must agree with porch done anyway.
    expect((await next(repo.checkout, ID)).status).toBe('gate_pending');

    const text = verifyTaskDescription(legacy, loadProtocol(repo.checkout, legacy.protocol));

    expect(text).toContain('verify: asked — verify-approval requested at 2026-12-10T07:20:00.000Z, no reason recorded');
    expect(text).toContain('verify-approval is already requested: porch done keeps the request and the project waits for the human');
    expect(text).toContain(`porch approve ${ID} verify-approval --a-human-explicitly-approved-this`);
    expect(text).not.toContain('nobody is asked');
    expect(text).not.toContain('records verify as skipped');
  });

  for (const asked of [false, true]) {
    it(`${asked ? 'asked' : 'not asked'}: show the PR head running and write it in the thread before porch done; no merge yet`, async () => {
      const repo = realRepo();
      seedProject(repo, projectState(asked ? { context: { verify_ask_reason: 'owner wants to see it' } } : {}));

      const result = await next(repo.checkout, ID);

      expect(result.status).toBe('tasks');
      expect(result.tasks).toHaveLength(1);
      const task = result.tasks![0];
      expect(task.subject).toBe('Verify: show the PR head running, before the merge');
      expect(task.description).toContain('The PR is approved and not merged. Do not merge it yet');
      expect(task.description).toContain("Show the PR's head running: `afx dev` on this worktree, or an install of the head");
      expect(task.description).toContain('Write what you ran and what you saw in your thread');
      expect(task.description).toContain('commit and push it');
      expect(task.description).toContain(`Then run: porch done ${ID}`);
      expect(task.description).not.toMatch(/pr-merge|gh pr merge|Merge the PR/);
      // Spec 2458: like every phase task, it ends with the estimate section, for this project.
      expect(task.description.trimEnd()).toMatch(/## Your estimate\n\nRun `porch progress 77 <percent>`[^]*in your messages to the architect\.$/);
      if (asked) {
        expect(task.description).toContain('verify: asked — owner wants to see it');
        expect(task.description).toContain('porch done requests verify-approval');
        expect(task.description).toContain(`porch verify ${ID} --skip "<reason>"`);
      } else {
        expect(task.description).toContain('verify: not asked (recorded as skipped when verify completes)');
        expect(task.description).toContain('porch done records verify as skipped ("not requested")');
        expect(task.description).toContain(`porch verify ${ID} --ask "<reason>"`);
      }
    });
  }
});
