/**
 * Regression tests for #2271: a rollback to a reviewed phase must make that phase's review round
 * owed again, for the target phase and every later one.
 *
 * Before the fix, rollback reset `iteration` to 1, and porch reads a round's verdicts from the
 * files `<id>-<phase>-iter<N>-<model>.txt` on disk. The redone phase's round 1 was the old round 1,
 * so `porch next`, `porch done` and `porch gate` all reached the gate on the verdicts of a text
 * that no longer exists. Now rollback records the rounds already on file (`prior_review_rounds`)
 * and the redone phase reviews in a new round numbered after them; the old files stay on disk.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { rollback, done, gate } from '../index.js';
import { next } from '../next.js';
import { writeState, readState, getStatusPath, getProjectDir } from '../state.js';
import {
  _agySkipContent,
  _computePersistentOutputPath as computePersistentOutputPath,
  _getBuilderProjectState as getBuilderProjectState,
} from '../../consult/index.js';
import { latestReviewFileThisPass, reviewRoundsOnFile } from '../review-round.js';
import type { PorchNextResponse, ProjectState } from '../types.js';

const configRef: { consultation: unknown } = { consultation: { models: ['gemini', 'codex', 'claude'] } };

// autoOpenArtifacts off: `porch gate` would otherwise spawn a real `afx open` on each request, which
// reaches whatever Tower answers on this machine.
vi.mock('../../../lib/config.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../lib/config.js')>();
  return {
    ...original,
    loadConfig: () => ({ porch: { consultation: configRef.consultation, autoOpenArtifacts: false } }),
  };
});
vi.mock('../../../lib/github.js', () => ({ fetchIssue: vi.fn().mockResolvedValue(null) }));

const MODELS = ['gemini', 'codex', 'claude'];
const APPROVE = 'Review text long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\nSUMMARY: ok\nCONFIDENCE: HIGH\n---';
const ID = '0042';
const TITLE = 'rollback-rounds';

const SPIR = {
  name: 'spir',
  version: '1.0.0',
  phases: [
    {
      id: 'specify', name: 'Specify', type: 'build_verify',
      build: { prompt: 'specify.md', artifact: 'codev/specs/${PROJECT_ID}-*.md' },
      verify: { type: 'spec', models: MODELS }, max_iterations: 1, gate: 'spec-approval',
    },
    {
      id: 'plan', name: 'Plan', type: 'build_verify',
      build: { prompt: 'plan.md', artifact: 'codev/plans/${PROJECT_ID}-*.md' },
      verify: { type: 'plan', models: MODELS }, max_iterations: 1, gate: 'plan-approval',
    },
    {
      id: 'implement', name: 'Implement', type: 'per_plan_phase',
      build: { prompt: 'implement.md' },
      verify: { type: 'impl', models: MODELS }, max_iterations: 1,
    },
    {
      id: 'review', name: 'Review', type: 'build_verify',
      build: { prompt: 'review.md', artifact: 'codev/reviews/${PROJECT_ID}-*.md' },
      verify: { type: 'pr', models: MODELS }, max_iterations: 1, gate: 'pr',
    },
  ],
};

let testDir: string;
let statusPath: string;
let projectDir: string;

function writeRound(key: string, round: number, content = APPROVE, models = MODELS): void {
  for (const m of models) fs.writeFileSync(path.join(projectDir, `${ID}-${key}-iter${round}-${m}.txt`), content);
}

function approveGateAsFixture(gateName: string): void {
  // Stands in for the human's decision, which these tests do not exercise.
  const s = readState(statusPath);
  s.gates[gateName] = { status: 'approved', approved_at: new Date().toISOString() };
  writeState(statusPath, s);
}

function consultOutputs(r: PorchNextResponse): string[] {
  const text = (r.tasks ?? []).map(t => t.description).join('\n');
  return [...text.matchAll(/--output "([^"]+)"/g)].map(m => path.basename(m[1]));
}

beforeEach(() => {
  testDir = path.join(tmpdir(), `porch-2271-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(path.join(testDir, 'codev', 'protocols', 'spir'), { recursive: true });
  fs.writeFileSync(path.join(testDir, 'codev', 'protocols', 'spir', 'protocol.json'), JSON.stringify(SPIR));
  fs.mkdirSync(path.join(testDir, 'codev', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(testDir, 'codev', 'specs', `${ID}-${TITLE}.md`), '# Spec\n');
  fs.mkdirSync(path.join(testDir, 'codev', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(testDir, 'codev', 'plans', `${ID}-${TITLE}.md`), '# Plan\n\n### Phase 1: Core\n\n### Phase 2: Tests\n');
  statusPath = getStatusPath(testDir, ID, TITLE);
  projectDir = getProjectDir(testDir, ID, TITLE);
  fs.mkdirSync(projectDir, { recursive: true });
  const state: ProjectState = {
    id: ID, title: TITLE, protocol: 'spir', phase: 'specify',
    plan_phases: [], current_plan_phase: null,
    gates: {
      'spec-approval': { status: 'pending' },
      'plan-approval': { status: 'pending' },
      pr: { status: 'pending' },
    },
    iteration: 1, build_complete: true, history: [],
    started_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  writeState(statusPath, state);
  configRef.consultation = { models: MODELS };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new Error(`process.exit(${code})`);
  });
});

afterEach(() => {
  fs.rmSync(testDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Specify reviewed and approved, the project in plan, then rolled back to specify. */
async function reviewSpecifyEnterPlanRollBack(firstRound = APPROVE): Promise<void> {
  writeRound('specify', 1, firstRound);
  expect((await next(testDir, ID)).gate).toBe('spec-approval');
  approveGateAsFixture('spec-approval');
  expect((await next(testDir, ID)).phase).toBe('plan');
  await rollback(testDir, ID, 'specify');
}

describe('rollback to specify (#2271 acceptance)', () => {
  it('porch next asks for the build, then a new review round, then the gate', async () => {
    await reviewSpecifyEnterPlanRollBack();
    expect(readState(statusPath).prior_review_rounds).toEqual({ specify: 1 });

    const build = await next(testDir, ID);
    expect(build.status).toBe('tasks');
    expect(build.tasks?.[0].subject).toBe('Specify: Build artifact');

    await done(testDir, ID);
    const review = await next(testDir, ID);
    expect(review.status).toBe('tasks');
    expect(review.gate).toBeUndefined();
    expect(consultOutputs(review)).toEqual(MODELS.map(m => `${ID}-specify-iter2-${m}.txt`));
    expect(readState(statusPath).gates['spec-approval'].requested_at).toBeUndefined();

    writeRound('specify', 2);
    const gated = await next(testDir, ID);
    expect(gated.status).toBe('gate_pending');
    expect(gated.gate).toBe('spec-approval');
  });

  it('keeps the old round on disk, untouched', async () => {
    await reviewSpecifyEnterPlanRollBack(`${APPROVE}\nold text`);
    await done(testDir, ID);
    await next(testDir, ID);
    writeRound('specify', 2);
    await next(testDir, ID);
    for (const m of MODELS) {
      expect(fs.readFileSync(path.join(projectDir, `${ID}-specify-iter1-${m}.txt`), 'utf-8')).toContain('old text');
    }
  });

  it('porch done does not request the gate on the old round', async () => {
    await reviewSpecifyEnterPlanRollBack();
    await done(testDir, ID); // build complete
    await expect(done(testDir, ID)).rejects.toThrow('process.exit(1)');
    expect(readState(statusPath).gates['spec-approval'].requested_at).toBeUndefined();

    writeRound('specify', 2);
    await done(testDir, ID);
    const gateRecord = readState(statusPath).gates['spec-approval'];
    expect(gateRecord.requested_at).toBeDefined();
    expect(gateRecord.reviewers).toBe('3 of 3 reviewers ran');
  });

  it('porch gate does not request the gate before the new round is in', async () => {
    await reviewSpecifyEnterPlanRollBack();
    await expect(gate(testDir, ID)).rejects.toThrow('process.exit(1)');
    expect(readState(statusPath).gates['spec-approval'].requested_at).toBeUndefined();

    await done(testDir, ID);
    writeRound('specify', 2);
    await gate(testDir, ID);
    expect(readState(statusPath).gates['spec-approval'].requested_at).toBeDefined();
  });

  it('a later rollback numbers the next pass after every round on file', async () => {
    await reviewSpecifyEnterPlanRollBack();
    await done(testDir, ID);
    writeRound('specify', 2);
    await next(testDir, ID);
    approveGateAsFixture('spec-approval');
    expect((await next(testDir, ID)).phase).toBe('plan');

    await rollback(testDir, ID, 'specify');
    expect(readState(statusPath).prior_review_rounds).toEqual({ specify: 2 });
    await done(testDir, ID);
    expect(consultOutputs(await next(testDir, ID))).toEqual(MODELS.map(m => `${ID}-specify-iter3-${m}.txt`));
  });
});

describe('rollback to plan (#2271 acceptance)', () => {
  it('porch next asks for the build, then a new review round, then the gate; plan phases owe theirs too', async () => {
    writeRound('specify', 1);
    await next(testDir, ID);
    approveGateAsFixture('spec-approval');
    await next(testDir, ID); // → plan
    await done(testDir, ID); // plan build complete
    writeRound('plan', 1);
    expect((await next(testDir, ID)).gate).toBe('plan-approval');
    approveGateAsFixture('plan-approval');
    const implement = await next(testDir, ID);
    expect(implement.phase).toBe('implement');
    expect(readState(statusPath).current_plan_phase).toBe('phase_1');
    writeRound('phase_1', 1);

    await rollback(testDir, ID, 'plan');
    // specify comes before the target: not redone, so its rounds keep counting.
    expect(readState(statusPath).prior_review_rounds).toEqual({ plan: 1, phase_1: 1 });
    const printed = vi.mocked(console.log).mock.calls.map(c => c.join(' ')).join('\n');
    expect(printed).toContain('Reviews owed again: plan (next round: iter2), phase_1 (next round: iter2).');
    expect(printed).toContain('The earlier review files stay on disk as a record and no longer count');

    const build = await next(testDir, ID);
    expect(build.tasks?.[0].subject).toBe('Plan: Build artifact');
    await done(testDir, ID);
    const review = await next(testDir, ID);
    expect(review.gate).toBeUndefined();
    expect(consultOutputs(review)).toEqual(MODELS.map(m => `${ID}-plan-iter2-${m}.txt`));

    writeRound('plan', 2);
    expect((await next(testDir, ID)).gate).toBe('plan-approval');
    approveGateAsFixture('plan-approval');
    expect((await next(testDir, ID)).phase).toBe('implement');

    // The redone plan phase 1 reviews in a new round too.
    await done(testDir, ID);
    expect(consultOutputs(await next(testDir, ID))).toEqual(MODELS.map(m => `${ID}-phase_1-iter2-${m}.txt`));
  });
});

describe('the gate check follows what the phase verify requires (#2271)', () => {
  it('consultation off: porch gate requests the gate as before, with no review on file', async () => {
    configRef.consultation = { models: 'none' };
    const s = readState(statusPath);
    s.build_complete = false;
    writeState(statusPath, s);

    await gate(testDir, ID);
    expect(readState(statusPath).gates['spec-approval'].requested_at).toBeDefined();
  });

  it('consultation off after a rollback: the redone phase reaches its gate as before', async () => {
    await reviewSpecifyEnterPlanRollBack();
    configRef.consultation = { models: 'none' };
    await done(testDir, ID); // build complete
    await done(testDir, ID);
    expect(readState(statusPath).gates['spec-approval'].requested_at).toBeDefined();
  });

  it('a lane that skips without blocking still counts as in, for porch gate and porch done', async () => {
    await reviewSpecifyEnterPlanRollBack();
    await done(testDir, ID);
    writeRound('specify', 2, APPROVE, ['codex', 'claude']);
    writeRound('specify', 2, _agySkipContent('agy is not authenticated'), ['gemini']);

    await gate(testDir, ID);
    expect(readState(statusPath).gates['spec-approval'].requested_at).toBeDefined();
    await done(testDir, ID);
    expect(readState(statusPath).gates['spec-approval'].reviewers).toBe(
      '2 of 3 reviewers ran; gemini skipped: agy is not authenticated',
    );
  });

  it('a phase without a verify step is not checked: porch gate requests as before', async () => {
    const s = readState(statusPath);
    s.protocol = 'oncegate';
    writeState(statusPath, s);
    const dir = path.join(testDir, 'codev', 'protocols', 'oncegate');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'protocol.json'), JSON.stringify({
      name: 'oncegate', version: '1.0.0',
      phases: [{ id: 'specify', name: 'Specify', type: 'once', gate: 'spec-approval' }],
    }));
    await gate(testDir, ID);
    expect(readState(statusPath).gates['spec-approval'].requested_at).toBeDefined();
  });
});

describe('a status.yaml written before the fix (#2271)', () => {
  it('has no prior_review_rounds and reads its rounds from iter1, as before', async () => {
    writeRound('specify', 1);
    expect(readState(statusPath).prior_review_rounds).toBeUndefined();
    expect((await next(testDir, ID)).gate).toBe('spec-approval');
  });
});

describe("consult's own output path numbers the round as porch does (#2271)", () => {
  it('writes the redone round after the old one instead of over it', async () => {
    await reviewSpecifyEnterPlanRollBack();
    const consultState = getBuilderProjectState(testDir, ID);
    expect(consultState.priorReviewRounds).toEqual({ specify: 1 });
    expect(path.basename(computePersistentOutputPath(consultState, 'claude'))).toBe(`${ID}-specify-iter2-claude.txt`);
    await done(testDir, ID);
    expect(consultOutputs(await next(testDir, ID))).toContain(`${ID}-specify-iter2-claude.txt`);
  });

  it('a project never rolled back keeps iter<iteration>', () => {
    const consultState = getBuilderProjectState(testDir, ID);
    expect(consultState.priorReviewRounds).toBeUndefined();
    expect(path.basename(computePersistentOutputPath(consultState, 'claude'))).toBe(`${ID}-specify-iter1-claude.txt`);
  });
});

describe('review-round helpers (#2271)', () => {
  it('reads the highest round per key from review, rebuttal and context files of this project only', () => {
    for (const name of [
      `${ID}-specify-iter1-claude.txt`, `${ID}-specify-iter3-rebuttals.md`, `${ID}-phase_1-iter2-context.md`,
      `0043-specify-iter9-claude.txt`, 'status.yaml', 'notes.md',
    ]) fs.writeFileSync(path.join(projectDir, name), 'x');
    expect(Object.fromEntries(reviewRoundsOnFile(projectDir, ID))).toEqual({ specify: 3, phase_1: 2 });
  });

  it('holds no rounds for a directory that does not exist', () => {
    expect(reviewRoundsOnFile(path.join(testDir, 'absent'), ID).size).toBe(0);
  });

  it('throws for a directory it cannot read, rather than reading it as none', () => {
    const notADir = path.join(testDir, 'a-file');
    fs.writeFileSync(notADir, 'x');
    expect(() => reviewRoundsOnFile(notADir, ID)).toThrow();
  });

  it("finds a model's latest round of this pass, leaving out rounds before the last rollback", () => {
    writeRound('specify', 1, APPROVE, ['claude']);
    writeRound('specify', 2, APPROVE, ['claude']);
    writeRound('specify', 4, APPROVE, ['codex']);
    const state = readState(statusPath);
    expect(latestReviewFileThisPass(projectDir, state, 'claude')).toBe(`${ID}-specify-iter2-claude.txt`);
    state.prior_review_rounds = { specify: 2 };
    expect(latestReviewFileThisPass(projectDir, state, 'claude')).toBeNull();
    expect(latestReviewFileThisPass(projectDir, state, 'codex')).toBe(`${ID}-specify-iter4-codex.txt`);
  });

  it("consult names the status file when it cannot parse it, instead of numbering from zero", () => {
    fs.writeFileSync(statusPath, "id: '0042'\ntitle: x\nphase: specify\niteration: 1\nprior_review_rounds: [unclosed\n");
    expect(() => getBuilderProjectState(testDir, ID)).toThrow(/Could not read .*status\.yaml/);
  });
});
