/**
 * #2152 — SPIR and ASPIR: one spec review round, one plan review round, no review per plan step
 * by default. Also #2085: a gate reached at the round limit says which verdicts were given.
 *
 * Every test runs the SHIPPED protocol.json (copied from codev-skeleton/) through the real
 * `porch next` / `porch done` / `porch status`, with the real config loader reading a
 * `.codev/config.json` written per test — so the load-time validation of `porch.maxIterations`
 * and `porch.consultation` runs too. HOME points at an empty directory, so the developer's own
 * `~/.codev/config.json` cannot decide an assertion.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { next } from '../next.js';
import { done, status } from '../index.js';
import { loadProtocol } from '../protocol.js';
import { createInitialState } from '../state.js';
import { gateNoticeCommand } from '../notify.js';
import { owedRefresh } from '../context-refresh.js';
import { CHALLENGE_FILE_NAME } from '../../../agent-farm/commands/reset/constants.js';
import { _agySkipContent } from '../../consult/index.js';
import type { ProjectState } from '../types.js';
import {
  PROJECT_ID,
  baseState,
  readState,
  stateDir,
  writePlan,
  writeState,
} from './helpers/spec-1470-fixture.js';

vi.mock('../../../lib/github.js', () => ({
  fetchIssue: vi.fn().mockResolvedValue(null),
}));

const REPO = path.resolve(__dirname, '../../../../../../');

/** Two lanes, and the build/test checks skipped so `porch done` can run in a temp dir. */
const BASE_PORCH = {
  consultation: { models: ['codex', 'claude'] },
  checks: { build: { skip: true }, tests: { skip: true } },
};

let root: string;
let origHome: string | undefined;
let logSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), 'porch-2152-'));
  origHome = process.env.HOME;
  process.env.HOME = path.join(root, 'home');
  fs.mkdirSync(process.env.HOME, { recursive: true });
  for (const name of ['spir', 'aspir', 'air', 'bugfix', 'pir']) installShipped(name);
  writeConfig({});
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number) => {
    throw new Error(`process.exit(${code})`);
  });
});

afterEach(() => {
  logSpy.mockRestore();
  exitSpy.mockRestore();
  process.env.HOME = origHome;
  fs.rmSync(root, { recursive: true, force: true });
});

function installShipped(name: string): void {
  const dir = path.join(root, 'codev/protocols', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(REPO, 'codev-skeleton/protocols', name, 'protocol.json'), path.join(dir, 'protocol.json'));
}

/** `porch` keys merged over BASE_PORCH; `consultation` replaces the base lanes when given. */
function writeConfig(porch: Record<string, unknown>): void {
  fs.mkdirSync(path.join(root, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(root, '.codev/config.json'), JSON.stringify({ porch: { ...BASE_PORCH, ...porch } }));
}

function review(verdict: string): string {
  return `A review long enough to read as one.\n\n---\nVERDICT: ${verdict}\nSUMMARY: s\nCONFIDENCE: HIGH\n---\n`;
}

function writeReviews(phase: string, iteration: number, contents: Record<string, string>): void {
  fs.mkdirSync(stateDir(root), { recursive: true });
  for (const [model, content] of Object.entries(contents)) {
    fs.writeFileSync(path.join(stateDir(root), `${PROJECT_ID}-${phase}-iter${iteration}-${model}.txt`), content);
  }
}

function rebuttalName(phase: string, iteration: number): string {
  return `${PROJECT_ID}-${phase}-iter${iteration}-rebuttals.md`;
}

function writeRebuttal(phase: string, iteration: number): void {
  fs.writeFileSync(path.join(stateDir(root), rebuttalName(phase, iteration)), '## Answers\n\nEach point answered.\n');
}

const APPROVED = { status: 'approved' as const, approved_at: '2026-01-01T00:00:00.000Z' };

/** A project in `specify` or `plan`, with the reviews of `iteration` to come. */
function reviewedPhaseState(protocol: string, phase: 'specify' | 'plan', overrides: Partial<ProjectState> = {}): ProjectState {
  return baseState({
    protocol,
    phase,
    build_complete: true,
    gates: protocol === 'spir'
      ? { 'spec-approval': phase === 'plan' ? APPROVED : { status: 'pending' }, 'plan-approval': { status: 'pending' } }
      : {},
    opt_in_reviews: true,
    ...overrides,
  });
}

/** A SPIR project in `implement` at the given plan phase, spec and plan approved. */
function implementState(current: 'phase_a' | 'phase_b', overrides: Partial<ProjectState> = {}): ProjectState {
  return baseState({
    protocol: 'spir',
    phase: 'implement',
    plan_phases: [
      { id: 'phase_a', title: 'Title for phase_a', status: current === 'phase_a' ? 'in_progress' : 'complete' },
      { id: 'phase_b', title: 'Title for phase_b', status: current === 'phase_b' ? 'in_progress' : 'pending' },
    ],
    current_plan_phase: current,
    gates: { 'spec-approval': APPROVED, 'plan-approval': APPROVED, pr: { status: 'pending' } },
    build_complete: true,
    ...overrides,
  });
}

/** A gate reached with changes still requested must not read as an approval (#2085). */
function expectNoApproval(text: string): void {
  expect(text).not.toContain('All reviewers approved');
  expect(text).not.toContain('reviewers that ran approved');
}

/**
 * The shipped SPIR declares a context refresh at each plan-step advance, owed
 * until done (#1758). These tests are about review shape, so the builder does
 * its refresh: the receipt `afx self-refresh` leaves is what porch reads.
 */
function refreshIfOwed(): void {
  const owed = owedRefresh(readState(root));
  if (!owed) return;
  fs.writeFileSync(
    path.join(root, CHALLENGE_FILE_NAME),
    JSON.stringify({ nonce: 'n', issuedAt: Date.now(), boundary: owed.boundary, consumedAt: Date.now() }),
  );
}

function allText(response: { tasks?: Array<{ subject: string; description: string }> }): string {
  return (response.tasks ?? []).map(t => `${t.subject}\n${t.description}`).join('\n');
}

describe('the shipped SPIR and ASPIR protocols', () => {
  it('declare one spec round, one plan round, an opt-in review per plan phase and three PR rounds, in both trees', () => {
    for (const name of ['spir', 'aspir']) {
      const skeleton = fs.readFileSync(path.join(REPO, 'codev-skeleton/protocols', name, 'protocol.json'), 'utf-8');
      const ours = fs.readFileSync(path.join(REPO, 'codev/protocols', name, 'protocol.json'), 'utf-8');
      expect(ours, name).toBe(skeleton);

      const protocol = loadProtocol(root, name);
      const phase = (id: string) => protocol.phases.find(p => p.id === id)!;
      expect(phase('specify').max_iterations, name).toBe(1);
      expect(phase('plan').max_iterations, name).toBe(1);
      expect(phase('implement').verify?.opt_in, name).toBe(true);
      expect(phase('review').max_iterations, name).toBe(3);
      expect(phase('review').verify?.opt_in, name).toBeUndefined();
    }
  });

  it('porch init fixes the review shape: recorded for SPIR and ASPIR, not for the protocols that do not change', () => {
    expect(createInitialState(loadProtocol(root, 'spir'), PROJECT_ID, 'x').opt_in_reviews).toBe(true);
    expect(createInitialState(loadProtocol(root, 'aspir'), PROJECT_ID, 'x').opt_in_reviews).toBe(true);
    for (const name of ['air', 'bugfix', 'pir']) {
      expect(createInitialState(loadProtocol(root, name), PROJECT_ID, 'x'), name).not.toHaveProperty('opt_in_reviews');
    }
  });
});

describe('one review round for the spec and the plan', () => {
  it.each([
    ['specify', 'spec-approval'],
    ['plan', 'plan-approval'],
  ] as const)('SPIR %s: after the builder answers a REQUEST_CHANGES, porch stops at %s and names the verdicts', async (phase, gate) => {
    writeState(root, reviewedPhaseState('spir', phase));
    writeReviews(phase, 1, { codex: review('REQUEST_CHANGES'), claude: review('COMMENT') });

    const first = await next(root, PROJECT_ID);
    expect(first.tasks?.[0].subject).toBe('Write rebuttal for review feedback (iteration 1)');
    // The one round is the last: the builder is told to revise now, not in a round that never comes.
    expect(first.tasks?.[0].description).toContain('This is the last review round (limit 1');
    expect(first.tasks?.[0].description).toContain('porch will not start another round');
    expect(first.tasks?.[1].description).toContain('porch then requests the gate or moves on without another round');

    writeRebuttal(phase, 1);
    const atGate = await next(root, PROJECT_ID);

    expect(atGate.status).toBe('gate_pending');
    expect(atGate.gate).toBe(gate);
    const description = atGate.tasks![0].description;
    expect(description).toContain(
      'Review round limit (1) reached at round 1 with changes still requested. Verdicts: codex REQUEST_CHANGES, claude COMMENT.',
    );
    expect(description).toContain(`The builder's answers are in ${rebuttalName(phase, 1)}.`);
    expectNoApproval(description);
    const reviewers = '2 of 2 reviewers ran; changes still requested by codex';
    expect(readState(root).gates[gate].reviewers).toBe(reviewers);
    expect(description).toContain(gateNoticeCommand(PROJECT_ID, gate, reviewers));

    // At the gate porch waits: no new round, no loop.
    const again = await next(root, PROJECT_ID);
    expect(again.status).toBe('gate_pending');
    expect(again.gate).toBe(gate);
    expect(readState(root).iteration).toBe(1);
  });

  it('ASPIR specify: after the answers, porch moves on to plan and says the limit was reached', async () => {
    writeState(root, reviewedPhaseState('aspir', 'specify'));
    writeReviews('specify', 1, { codex: review('REQUEST_CHANGES'), claude: review('APPROVE') });
    await next(root, PROJECT_ID);
    writeRebuttal('specify', 1);

    const moved = await next(root, PROJECT_ID);

    const state = readState(root);
    expect(state.phase).toBe('plan');
    expect(state.iteration).toBe(1);
    expect(state.build_complete).toBe(false);
    expect(moved.tasks![0].description).toContain(
      'Review round limit (1) reached at round 1 with changes still requested.',
    );
    expect(moved.tasks![0].description).toContain(rebuttalName('specify', 1));
  });

  it('ASPIR plan: after the answers, porch moves on to implement at the first plan phase', async () => {
    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, reviewedPhaseState('aspir', 'plan'));
    writeReviews('plan', 1, { codex: review('REQUEST_CHANGES'), claude: review('APPROVE') });
    await next(root, PROJECT_ID);
    writeRebuttal('plan', 1);

    const moved = await next(root, PROJECT_ID);

    const state = readState(root);
    expect(state.phase).toBe('implement');
    expect(state.current_plan_phase).toBe('phase_a');
    expect(allText(moved)).toContain('Review round limit (1) reached at round 1');
  });

  it('porch.maxIterations gives a project more rounds without forking protocol.json (alias key accepted)', async () => {
    writeConfig({ maxIterations: { spider: { specify: 2 } } });
    writeState(root, reviewedPhaseState('spir', 'specify'));
    writeReviews('specify', 1, { codex: review('REQUEST_CHANGES'), claude: review('APPROVE') });
    const firstRebuttal = await next(root, PROJECT_ID);
    // Round 1 of 2 is not the last, so the rebuttal task says nothing about a last round.
    expect(firstRebuttal.tasks![0].description).not.toContain('last review round');
    expect(firstRebuttal.tasks![1].description).toContain('re-verification');
    writeRebuttal('specify', 1);

    const second = await next(root, PROJECT_ID);
    expect(second.status).toBe('tasks');
    expect(second.tasks![0].subject).toBe('Specify: Fix issues from iteration 1');
    expect(readState(root).iteration).toBe(2);

    const s = readState(root);
    s.build_complete = true;
    writeState(root, s);
    writeReviews('specify', 2, { codex: review('REQUEST_CHANGES'), claude: review('APPROVE') });
    const lastRebuttal = await next(root, PROJECT_ID);
    expect(lastRebuttal.tasks![0].description).toContain('This is the last review round (limit 2');
    writeRebuttal('specify', 2);

    const atGate = await next(root, PROJECT_ID);
    expect(atGate.gate).toBe('spec-approval');
    expect(atGate.tasks![0].description).toContain('Review round limit (2) reached at round 2');
  });
});

describe('the gate task names the verdicts (#2085)', () => {
  const REASON = 'agy failed (exit code 3)';
  it.each([
    ['every reviewer approves', { codex: review('APPROVE'), claude: review('APPROVE') }, false,
      'All reviewers approved! 2 of 2 reviewers ran.'],
    ['one REQUEST_CHANGES at the limit', { codex: review('REQUEST_CHANGES'), claude: review('APPROVE') }, true,
      'Review round limit (1) reached at round 1 with changes still requested. Verdicts: codex REQUEST_CHANGES, claude APPROVE.'],
    ['one reviewer skipped, the rest approve', { codex: review('APPROVE'), claude: _agySkipContent(REASON) }, false,
      `All reviewers that ran approved. 1 of 2 reviewers ran; claude skipped: ${REASON}.`],
    ['one skipped, one REQUEST_CHANGES', { codex: review('REQUEST_CHANGES'), claude: _agySkipContent(REASON) }, true,
      'Review round limit (1) reached at round 1 with changes still requested. Verdicts: codex REQUEST_CHANGES, claude SKIPPED.'],
  ])('%s', async (_name, reviews, answered, firstLine) => {
    writeState(root, reviewedPhaseState('spir', 'specify'));
    writeReviews('specify', 1, reviews);
    if (answered) {
      await next(root, PROJECT_ID);
      writeRebuttal('specify', 1);
    }

    const atGate = await next(root, PROJECT_ID);

    expect(atGate.gate).toBe('spec-approval');
    expect(atGate.tasks![0].description.startsWith(firstLine)).toBe(true);
    if (answered) expectNoApproval(atGate.tasks![0].description);
  });
});

describe('no review per plan step on a project started under the new default', () => {
  it('a completed plan step advances with no consultation, and the last one moves on to review', async () => {
    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, implementState('phase_a', { opt_in_reviews: true }));

    const first = await next(root, PROJECT_ID);
    expect(allText(first)).not.toContain('consult -m');
    expect(readState(root).current_plan_phase).toBe('phase_b');
    refreshIfOwed();

    const s = readState(root);
    s.build_complete = true;
    writeState(root, s);
    const second = await next(root, PROJECT_ID);
    expect(allText(second)).not.toContain('consult -m');
    expect(readState(root).phase).toBe('review');
  });

  it('porch done then porch next walks each plan step without a dead end (#836)', async () => {
    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, implementState('phase_a', { opt_in_reviews: true, build_complete: false }));

    await done(root, PROJECT_ID);
    expect(readState(root).build_complete).toBe(true);
    expect(logSpy.mock.calls.flat().join('\n')).toContain('BUILD COMPLETE. No consultation for this review.');
    await next(root, PROJECT_ID);
    expect(readState(root).current_plan_phase).toBe('phase_b');
    refreshIfOwed();

    await done(root, PROJECT_ID);
    await next(root, PROJECT_ID);
    expect(readState(root).phase).toBe('review');
  });

  it('the review phase still emits its consultations', async () => {
    writeState(root, baseState({
      protocol: 'spir',
      phase: 'review',
      build_complete: true,
      gates: { 'spec-approval': APPROVED, 'plan-approval': APPROVED, pr: { status: 'pending' } },
      opt_in_reviews: true,
    }));

    const response = await next(root, PROJECT_ID);

    expect(response.tasks![0].subject).toBe('Run 2-way consultation');
    expect(response.tasks![0].description).toContain('consult -m codex --protocol spir --type pr');
    expect(response.tasks![0].description).toContain('consult -m claude --protocol spir --type pr');
  });
});

describe('an explicit setting wins over the default, both ways', () => {
  it('impl lanes for the protocol give a new project a review per plan step', async () => {
    writeConfig({ consultation: { models: ['codex', 'claude'], byProtocol: { spir: { modelsByType: { impl: ['codex'] } } } } });
    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, implementState('phase_a', { opt_in_reviews: true }));

    const response = await next(root, PROJECT_ID);

    expect(response.tasks![0].subject).toBe('Run 1-way consultation');
    expect(response.tasks![0].description).toContain('consult -m codex --protocol spir --type impl --plan-phase phase_a');
    expect(readState(root).current_plan_phase).toBe('phase_a');
  });

  it('a workspace-wide modelsByType.impl turns it on too; the models keys alone do not', async () => {
    writePlan(root, ['phase_a', 'phase_b']);
    writeConfig({ consultation: { models: ['codex', 'claude'], modelsByType: { impl: ['claude'] } } });
    writeState(root, implementState('phase_a', { opt_in_reviews: true }));
    expect((await next(root, PROJECT_ID)).tasks![0].description).toContain('consult -m claude --protocol spir --type impl');

    writeConfig({ consultation: { models: ['codex', 'claude'], byProtocol: { spir: { models: ['claude'] } } } });
    writeState(root, implementState('phase_a', { opt_in_reviews: true }));
    await next(root, PROJECT_ID);
    expect(readState(root).current_plan_phase).toBe('phase_b');
  });

  it('"none" switches the review per step off on a project started before the default changed', async () => {
    writeConfig({ consultation: { models: ['codex', 'claude'], byProtocol: { spir: { modelsByType: { impl: 'none' } } } } });
    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, implementState('phase_a'));

    const response = await next(root, PROJECT_ID);

    expect(allText(response)).not.toContain('consult -m');
    expect(readState(root).current_plan_phase).toBe('phase_b');
  });
});

describe('a project already running when its branch merges main (no opt_in_reviews in status.yaml)', () => {
  it('keeps its review per plan step under the new protocol', async () => {
    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, implementState('phase_a'));

    const response = await next(root, PROJECT_ID);

    expect(response.tasks![0].subject).toBe('Run 2-way consultation');
    expect(response.tasks![0].description).toContain('--type impl --plan-phase phase_a');
  });

  it('does not stop reviewing halfway through a step: a missing review is still asked for', async () => {
    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, implementState('phase_a'));
    writeReviews('phase_a', 1, { codex: review('APPROVE') });

    const response = await next(root, PROJECT_ID);

    expect(response.tasks![0].subject).toBe('Run remaining consultations (claude)');
    expect(readState(root).current_plan_phase).toBe('phase_a');
  });

  it.each([
    ['spir', 'specify', 2],
    ['spir', 'plan', 3],
    ['aspir', 'specify', 3],
    ['aspir', 'plan', 2],
  ] as const)('%s %s at round %i picks up the 1-round limit: answers, then the gate or the next phase', async (protocol, phase, round) => {
    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, reviewedPhaseState(protocol, phase, { iteration: round, opt_in_reviews: undefined }));
    writeReviews(phase, round, { codex: review('REQUEST_CHANGES'), claude: review('APPROVE') });

    const first = await next(root, PROJECT_ID);
    expect(first.tasks?.[0].subject).toBe(`Write rebuttal for review feedback (iteration ${round})`);
    expect(first.tasks?.[0].description).toContain('This is the last review round (limit 1');

    writeRebuttal(phase, round);
    const after = await next(root, PROJECT_ID);

    const state = readState(root);
    const limitLine = `Review round limit (1) reached at round ${round} with changes still requested`;
    expect(state.force_advanced?.iteration).toBe(round);
    expect(state.iteration).toBe(1);
    if (protocol === 'spir') {
      expect(after.status).toBe('gate_pending');
      expect(after.gate).toBe(phase === 'specify' ? 'spec-approval' : 'plan-approval');
      expect(after.tasks![0].description).toContain(`${limitLine}. Verdicts: codex REQUEST_CHANGES, claude APPROVE.`);
      expectNoApproval(after.tasks![0].description);
    } else {
      expect(state.phase).toBe(phase === 'specify' ? 'plan' : 'implement');
      expect(allText(after)).toContain(limitLine);
    }
  });
});

describe('where the protocol comes from (codev update never rewrites a local protocol copy)', () => {
  it('a project with no local copy runs the shipped protocol from the package', () => {
    fs.rmSync(path.join(root, 'codev/protocols/spir'), { recursive: true });

    const protocol = loadProtocol(root, 'spir');

    expect(protocol.phases.find(p => p.id === 'specify')?.max_iterations).toBe(1);
    expect(protocol.phases.find(p => p.id === 'implement')?.verify?.opt_in).toBe(true);
  });

  it('a local copy of the old protocol keeps the old shape, even for a project porch starts now', async () => {
    const file = path.join(root, 'codev/protocols/spir/protocol.json');
    const old = JSON.parse(fs.readFileSync(file, 'utf-8'));
    for (const phase of old.phases) {
      if (phase.id === 'specify' || phase.id === 'plan') phase.max_iterations = 3;
      if (phase.verify) delete phase.verify.opt_in;
    }
    fs.writeFileSync(file, JSON.stringify(old));

    const fresh = createInitialState(loadProtocol(root, 'spir'), PROJECT_ID, 'x');
    expect(fresh).not.toHaveProperty('opt_in_reviews');

    writePlan(root, ['phase_a', 'phase_b']);
    writeState(root, implementState('phase_a'));
    expect((await next(root, PROJECT_ID)).tasks![0].subject).toBe('Run 2-way consultation');
  });
});

describe('porch status shows the review shape', () => {
  async function statusText(): Promise<string> {
    logSpy.mockClear();
    await status(root, PROJECT_ID);
    return logSpy.mock.calls.flat().join('\n');
  }

  it('off, set at init, for a new project; on for one started before; on with configured lanes', async () => {
    writePlan(root, ['phase_a', 'phase_b']);

    writeState(root, implementState('phase_a', { opt_in_reviews: true }));
    expect(await statusText()).toContain(
      'REVIEW PER STEP: off, set at init (porch.consultation.byProtocol.spir.modelsByType.impl turns it on)',
    );

    writeState(root, implementState('phase_a'));
    expect(await statusText()).toContain(
      'REVIEW PER STEP: on, set at init (project started before it became opt-in): codex, claude',
    );

    writeConfig({ consultation: { models: ['codex', 'claude'], byProtocol: { spir: { modelsByType: { impl: ['codex'] } } } } });
    writeState(root, implementState('phase_a', { opt_in_reviews: true }));
    expect(await statusText()).toContain('REVIEW PER STEP: on: codex');
  });

  it('carries it in --json, and leaves it out for a protocol without a plan-step review', async () => {
    const writes: string[] = [];
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      writeState(root, implementState('phase_a', { opt_in_reviews: true }));
      await status(root, PROJECT_ID, undefined, { json: true });
      expect(JSON.parse(writes.pop()!).review_per_step).toMatch(/^off, set at init/);

      writeState(root, baseState({ protocol: 'air', phase: 'implement' }));
      await status(root, PROJECT_ID, undefined, { json: true });
      expect(JSON.parse(writes.pop()!).review_per_step).toBeNull();
    } finally {
      stdoutSpy.mockRestore();
    }
  });
});
