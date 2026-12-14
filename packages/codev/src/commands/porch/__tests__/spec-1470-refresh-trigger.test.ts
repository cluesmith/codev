/**
 * Spec 1470, Phase 2 — porch emits a refresh task at declared boundaries,
 * exactly once each.
 *
 * ## What these tests are actually protecting
 *
 * The refresh ends in `/clear`, which has no undo. So the negatives here matter
 * more than the positives: a boundary that fails to fire costs some context,
 * while a boundary that fires twice — or fires mid-task — destroys a builder's
 * working memory with nobody watching. Every non-boundary state is therefore
 * asserted explicitly rather than left to be implied by the positives.
 *
 * The #1408 case is reproduced directly rather than described: that issue saw
 * verify-approval reset all plan phases to `pending`, which would replay every
 * plan-phase advance. If at-most-once were inferred from phase or iteration
 * instead of recorded, that loop would clear a builder once per plan phase.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import * as yaml from 'js-yaml';
import { next } from '../next.js';
import {
  declaresEnter,
  declaresPlanPhaseAdvance,
  enterBoundary,
  isRecorded,
  planPhaseBoundary,
  recordOffer,
  shouldRefresh,
} from '../context-refresh.js';
import { CHALLENGE_FILE_NAME } from '../../../agent-farm/commands/reset/constants.js';
import type { ProjectState, Protocol } from '../types.js';
import {
  OMIT,
  PROJECT_ID,
  PROJECT_TITLE,
  SPIR_ON_ENTER,
  aspirLike,
  baseState as makeBaseState,
  isRefreshTask,
  readState as readStateAt,
  spirLike as makeSpirLike,
  writeApprovedSpec as writeApprovedSpecAt,
  writeApprovingReviews as writeApprovingReviewsAt,
  writePlan as writePlanAt,
  writeProtocol as writeProtocolAt,
  writeState as writeStateAt,
} from './helpers/spec-1470-fixture.js';

// Mock loadConfig, following the convention in next.test.ts.
//
// `resolveConsultationModels` does NOT read the phase's `verify.models` — it
// reads workspace/global config, which in a temp root falls back to the
// three-model default. So porch sat waiting for a `gemini` review that the
// fixture never writes, and every transition-site test returned "Run remaining
// consultations" instead of transitioning. Pinning the models here makes the
// fixture's two review files sufficient.
vi.mock('../../../lib/config.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../lib/config.js')>();
  return {
    ...original,
    loadConfig: (_workspaceRoot: string) => ({
      porch: { consultation: { models: ['codex', 'claude'] } },
    }),
  };
});

// Mock fetchIssue so buildPhasePrompt does not shell out to `gh issue view`
// once per test (the flake fixed in #894).
vi.mock('../../../lib/github.js', () => ({
  fetchIssue: vi.fn().mockResolvedValue(null),
}));

/**
 * Count `writeStateAndCommit` calls.
 *
 * Inspecting only the FINAL state cannot distinguish one atomic write from a
 * transition write followed by a separate boundary write — and that distinction
 * is the entire at-most-once mechanism. If the record could land in a second
 * write, a crash between the two would leave a project transitioned but not
 * marked, and the next `porch next` would clear the builder again.
 */
const { writeCounter, writeShouldThrow } = vi.hoisted(() => ({
  writeCounter: { count: 0 },
  writeShouldThrow: { value: false },
}));

vi.mock('../state.js', async importOriginal => {
  const original = await importOriginal<typeof import('../state.js')>();
  return {
    ...original,
    writeStateAndCommit: async (...args: Parameters<typeof original.writeStateAndCommit>) => {
      writeCounter.count += 1;
      // Simulates the real failure mode: writeStateAndCommit commits and pushes,
      // and throws when git does.
      if (writeShouldThrow.value) throw new Error('simulated push failure');
      return original.writeStateAndCommit(...args);
    },
  };
});

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let root: string;

// Thin wrappers binding the shared fixture to this file's `root`. The fixture
// itself lives in ./helpers/spec-1470-fixture.ts so the Phase 8 simulation
// drives the SAME protocol shape rather than a near-copy that can drift.
const spirLike = makeSpirLike;
const baseState = makeBaseState;
const writeProtocol = (json: Record<string, unknown>) => writeProtocolAt(root, json);
const writeState = (state: ProjectState) => writeStateAt(root, state);
const readState = () => readStateAt(root);
const writePlan = (ids: string[], approved = false) => writePlanAt(root, ids, approved);
const writeApprovedSpec = () => writeApprovedSpecAt(root);
const writeApprovingReviews = (phase: string, iteration: number) =>
  writeApprovingReviewsAt(root, phase, iteration);

const OFFERED = '2026-01-01T00:00:00.000Z';

/** The receipt `afx self-refresh` leaves as it clears: its challenge, consumed (#1758). */
function writeReceipt(boundary: string, consumedAt = Date.parse(OFFERED) + 1000): void {
  fs.writeFileSync(
    path.join(root, CHALLENGE_FILE_NAME),
    JSON.stringify({ nonce: 'n', issuedAt: consumedAt - 1, boundary, consumedAt }),
  );
}

beforeEach(() => {
  writeCounter.count = 0;
  root = fs.mkdtempSync(path.join(tmpdir(), 'porch-1470-trigger-'));
  // git init so writeStateAndCommit has a repo to commit into
  fs.mkdirSync(path.join(root, 'codev'), { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Pure helpers — the decision logic, isolated from porch's I/O
// ---------------------------------------------------------------------------

describe('boundary declaration lookup', () => {
  const withFields = { context_refresh: { on_enter: ['plan'], on_plan_phase_advance: true } } as Protocol;
  const empty = { context_refresh: {} } as Protocol;
  const none = {} as Protocol;

  it('reads on_enter membership, not object presence', () => {
    expect(declaresEnter(withFields, 'plan')).toBe(true);
    expect(declaresEnter(withFields, 'review')).toBe(false);
  });

  it('treats an EMPTY context_refresh as declaring nothing', () => {
    // `{}` is valid config and truthy. A presence check would report every
    // boundary as declared for a protocol that opted into none.
    expect(declaresEnter(empty, 'plan')).toBe(false);
    expect(declaresPlanPhaseAdvance(empty)).toBe(false);
  });

  it('treats an absent context_refresh as declaring nothing', () => {
    expect(declaresEnter(none, 'plan')).toBe(false);
    expect(declaresPlanPhaseAdvance(none)).toBe(false);
  });
});

describe('offered-once record', () => {
  it('records a boundary once and is idempotent on repeat', () => {
    const state = baseState();
    recordOffer(state, 'enter:plan', 'T1');
    recordOffer(state, 'enter:plan', 'T2');
    expect(state.context_refreshes).toHaveLength(1);
    expect(state.context_refreshes?.[0]).toEqual({ boundary: 'enter:plan', offered_at: 'T1' });
  });

  it('shouldRefresh is false once recorded, and false when undeclared', () => {
    const state = baseState();
    expect(shouldRefresh(state, true, 'enter:plan')).toBe(true);
    recordOffer(state, 'enter:plan', 'T1');
    expect(shouldRefresh(state, true, 'enter:plan')).toBe(false);
    expect(shouldRefresh(baseState(), false, 'enter:plan')).toBe(false);
  });

  it('shouldRefresh is false for a record from before #1758 too', () => {
    // A legacy record (`at`, no `offered_at`) is never offered again.
    const state = baseState({ context_refreshes: [{ boundary: 'enter:plan', at: 'T1' }] });
    expect(shouldRefresh(state, true, 'enter:plan')).toBe(false);
  });

  it('isRecorded tolerates a state predating the field', () => {
    const legacy = baseState();
    delete legacy.context_refreshes;
    expect(isRecorded(legacy, 'enter:plan')).toBe(false);
  });

  it('derives ids from the transition', () => {
    expect(enterBoundary('implement')).toBe('enter:implement');
    expect(planPhaseBoundary('phase_2_x')).toBe('plan-phase:phase_2_x');
  });
});

// ---------------------------------------------------------------------------
// Site 2: gate-approved transition (SPIR)
// ---------------------------------------------------------------------------

describe('gate-approved transition', () => {
  it('emits a refresh on entering plan after spec-approval', async () => {
    writeProtocol(spirLike());
    writeState(
      baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }),
    );

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(true);
    expect(response.status).toBe('tasks');
    expect(response.tasks?.[0].description).toContain('enter:plan');
    // The transition happened in the SAME write as the record.
    const after = readState();
    expect(after.phase).toBe('plan');
    expect(after.context_refreshes?.map(r => r.boundary)).toEqual(['enter:plan']);
  });

  it('uses status "tasks" rather than a new status variant', async () => {
    // Dashboards and the VS Code tree parse the existing set; a refresh is
    // actionable work and needs no new category.
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }));
    const response = await next(root, PROJECT_ID);
    expect(response.status).toBe('tasks');
  });

  it('does NOT instruct porch done', async () => {
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }));
    const response = await next(root, PROJECT_ID);
    const description = response.tasks?.[0].description ?? '';
    // Assert the prohibition is present, and that no line INSTRUCTS running it.
    // A naive /run `porch done`/ negative would match the prohibition's own text.
    expect(description).toMatch(/do not run `porch done`/i);
    const instructsPorchDone = description
      .split('\n')
      .some(line => /(^|[^t] )run `porch done`/i.test(line) && !/do not/i.test(line));
    expect(instructsPorchDone).toBe(false);
  });

  it('serves the SAME refresh on the second call while it is owed, and records it once (#1758)', async () => {
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }));

    const first = await next(root, PROJECT_ID);
    expect(isRefreshTask(first)).toBe(true);

    writeCounter.count = 0;
    const second = await next(root, PROJECT_ID);
    expect(isRefreshTask(second)).toBe(true);
    expect(second.tasks?.[0].description).toContain('enter:plan');
    // Served again, not offered again: no write, still one record.
    expect(writeCounter.count).toBe(0);
    expect(readState().context_refreshes).toHaveLength(1);
  });

  it('emits no refresh when the protocol declares none', async () => {
    writeProtocol(spirLike(OMIT));
    writeState(baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }));
    const response = await next(root, PROJECT_ID);
    expect(isRefreshTask(response)).toBe(false);
    expect(readState().context_refreshes ?? []).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Site 4: no-gate direct advance (ASPIR)
// ---------------------------------------------------------------------------

describe('ungated transition (ASPIR shape)', () => {
  /**
   * Drive the no-gate advance through `next()` for real.
   *
   * Reaching it requires a completed verify round, so the fixture writes review
   * files whose verdicts porch parses. An earlier version of this test only
   * called the pure helpers — which is why it missed the plan_phases defect
   * below entirely. Testing the decision without the wiring proves nothing
   * about whether the wiring runs.
   */
  it('emits a refresh entering implement, and extracts plan phases there', async () => {
    // ASPIR runs UNSUPERVISED — the case the fail-safes exist for — so it must
    // get the same boundaries as SPIR.
    writeProtocol(aspirLike());
    writePlan(['phase_1_a', 'phase_2_b']);
    writeState(
      baseState({
        protocol: 'fixture-aspir',
        phase: 'plan',
        build_complete: true,
        iteration: 1,
      }),
    );
    writeApprovingReviews('plan', 1);

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(true);
    expect(response.tasks?.[0].description).toContain('enter:implement');

    const after = readState();
    expect(after.phase).toBe('implement');
    // REGRESSION GUARD (pre-existing bug, fixed in this phase): the ungated
    // path did not extract plan_phases, unlike the gated and pre-approved
    // paths. ASPIR always reaches implement through here, so it entered with an
    // empty plan_phases and never reached the per-plan-phase advance branch —
    // silently costing ASPIR its per-phase iteration, and making its declared
    // plan-phase:* boundaries unreachable.
    expect(after.plan_phases.map(p => p.id)).toEqual(['phase_1_a', 'phase_2_b']);
    expect(after.current_plan_phase).toBe('phase_1_a');
  });
});

// ---------------------------------------------------------------------------
// Site 1: pre-approval skip — the path CLAUDE.md documents as normal
// ---------------------------------------------------------------------------

describe('pre-approval transition', () => {
  it('transitions and extracts plan phases, but does NOT refresh', async () => {
    // A skip is not work. The branch runs at iteration 1 with build_complete
    // false — before the builder has done anything in the skipped phase — so
    // there is no context to refresh. The transition itself must still be
    // complete, including plan-phase extraction.
    writeProtocol(spirLike());
    writePlan(['phase_1_a', 'phase_2_b'], true);
    writeState(baseState({ phase: 'plan', iteration: 1, build_complete: false }));

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
    const after = readState();
    expect(after.phase).toBe('implement');
    expect(after.gates['plan-approval'].status).toBe('approved');
    expect(after.plan_phases.map(p => p.id)).toEqual(['phase_1_a', 'phase_2_b']);
    expect(after.current_plan_phase).toBe('phase_1_a');
    expect(after.context_refreshes ?? []).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Site 3: plan-phase advance, and entering review
// ---------------------------------------------------------------------------

describe('plan-phase advance and review entry', () => {
  it('emits a refresh advancing from plan phase 1 to 2', async () => {
    writeProtocol(spirLike());
    writePlan(['phase_1_a', 'phase_2_b']);
    writeState(
      baseState({
        phase: 'implement',
        plan_phases: [
          { id: 'phase_1_a', title: 'A', status: 'in_progress' },
          { id: 'phase_2_b', title: 'B', status: 'pending' },
        ],
        current_plan_phase: 'phase_1_a',
        build_complete: true,
        iteration: 1,
      }),
    );
    writeApprovingReviews('phase_1_a', 1);

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(true);
    expect(response.tasks?.[0].description).toContain('plan-phase:phase_2_b');
    const after = readState();
    expect(after.current_plan_phase).toBe('phase_2_b');
    // NOT plan-phase:phase_1_a — the first plan phase coincides with entering
    // `implement`, and this boundary fires only on advance BETWEEN phases.
    expect(after.context_refreshes?.map(r => r.boundary)).toEqual(['plan-phase:phase_2_b']);
  });

  it('emits a refresh entering review when the last plan phase completes', async () => {
    // The quality boundary: a builder entering review in a fresh context reads
    // its own diff cold.
    writeProtocol(spirLike());
    writePlan(['phase_1_a']);
    writeState(
      baseState({
        phase: 'implement',
        plan_phases: [{ id: 'phase_1_a', title: 'A', status: 'in_progress' }],
        current_plan_phase: 'phase_1_a',
        build_complete: true,
        iteration: 1,
      }),
    );
    writeApprovingReviews('phase_1_a', 1);

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(true);
    expect(response.tasks?.[0].description).toContain('enter:review');
    const after = readState();
    expect(after.phase).toBe('review');
    expect(after.context_refreshes?.map(r => r.boundary)).toEqual(['enter:review']);
  });
});

// ---------------------------------------------------------------------------
// Timing safety — the negatives that matter most
// ---------------------------------------------------------------------------

describe('never fires at an unsafe moment', () => {
  it('does not fire while parked at a pending gate', async () => {
    // Post-approval only: a builder refreshed while parked could not tell
    // "waiting" from "approved".
    writeProtocol(spirLike());
    writeState(
      baseState({
        phase: 'specify',
        gates: { 'spec-approval': { status: 'pending', requested_at: '2026-01-01T00:00:00Z' } },
      }),
    );

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
    expect(response.status).toBe('gate_pending');
    expect(readState().context_refreshes ?? []).toHaveLength(0);
  });

  it('does not fire mid-iteration on a rebuttal round', async () => {
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'plan', iteration: 2, build_complete: false }));

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
    expect(readState().context_refreshes ?? []).toHaveLength(0);
  });

  it('does not fire between build and verify (build done, no reviews yet)', async () => {
    // Unreachable by control flow — handleBuildVerify returns consultation
    // tasks before reaching any transition site — but this project has shipped
    // five tests that passed without exercising what they named, so the
    // criterion is closed by assertion rather than by reading the code.
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'plan', iteration: 1, build_complete: true }));

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
    expect(readState().context_refreshes ?? []).toHaveLength(0);
    // Prove we really are in the between-build-and-verify state, not somewhere
    // else that trivially cannot refresh.
    expect(response.tasks?.[0].subject).toMatch(/consultation/i);
  });

  it('does not fire during a partially-complete consultation round', async () => {
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'plan', iteration: 1, build_complete: true }));
    // Only ONE of the two configured models has reported.
    const dir = path.join(root, 'codev/projects', PROJECT_TITLE);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${PROJECT_ID}-plan-iter1-codex.txt`),
      '---\nVERDICT: APPROVE\nSUMMARY: ok\nCONFIDENCE: HIGH\n---\nKEY_ISSUES:\n- None\n',
    );

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
    expect(readState().context_refreshes ?? []).toHaveLength(0);
    expect(readState().phase).toBe('plan');
  });

  it('does not fire on a plain build task', async () => {
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'plan', iteration: 1, build_complete: false }));

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Idempotency under the #1408 transition loop
// ---------------------------------------------------------------------------

describe('#1408 transition loop', () => {
  it('advances into an already-recorded plan-phase boundary WITHOUT re-firing', async () => {
    // The real shape of #1408: verify-approval reset every plan phase to
    // `pending`, so the project re-walks advances it already made. An earlier
    // version of this test left `build_complete: false`, so porch returned a
    // build task and never re-entered a transition at all — it asserted "no
    // refresh" about a call that could not have produced one.
    //
    // This drives a genuine approving verify round that ADVANCES into a
    // boundary already present in context_refreshes, which is the only way to
    // prove the record (not the control flow) is what suppresses the second
    // refresh.
    writeProtocol(spirLike());
    writePlan(['phase_1_a', 'phase_2_b']);
    writeState(
      baseState({
        phase: 'implement',
        plan_phases: [
          { id: 'phase_1_a', title: 'A', status: 'in_progress' },
          { id: 'phase_2_b', title: 'B', status: 'pending' },
        ],
        current_plan_phase: 'phase_1_a',
        build_complete: true,
        iteration: 1,
        // The boundary we are about to advance into is ALREADY recorded.
        context_refreshes: [{ boundary: 'plan-phase:phase_2_b', at: 'T-earlier' }],
      }),
    );
    writeApprovingReviews('phase_1_a', 1);

    const response = await next(root, PROJECT_ID);

    // The transition MUST still happen — suppressing the refresh must not
    // suppress protocol progress.
    const after = readState();
    expect(after.current_plan_phase).toBe('phase_2_b');
    expect(isRefreshTask(response)).toBe(false);
    // Still exactly one record, with its ORIGINAL timestamp: not re-appended,
    // not overwritten.
    expect(after.context_refreshes).toHaveLength(1);
    expect(after.context_refreshes?.[0].at).toBe('T-earlier');
  });

  it('does not re-fire an entry boundary re-entered after a reset', async () => {
    writeProtocol(spirLike());
    writePlan(['phase_1_a']);
    writeState(
      baseState({
        phase: 'specify',
        gates: { 'spec-approval': { status: 'approved' } },
        context_refreshes: [{ boundary: 'enter:plan', at: 'T-earlier' }],
      }),
    );

    const response = await next(root, PROJECT_ID);

    expect(readState().phase).toBe('plan');
    expect(isRefreshTask(response)).toBe(false);
    expect(readState().context_refreshes).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// One write per boundary transition
// ---------------------------------------------------------------------------

describe('atomicity', () => {
  it('records the boundary and the transition in ONE state write', async () => {
    // Final-state inspection cannot tell one atomic write from two sequential
    // ones. If the record landed in a second write, a crash between them would
    // leave a project transitioned but unmarked — and the next porch next would
    // clear the builder a second time.
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }));

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(true);
    expect(writeCounter.count).toBe(1);
    const after = readState();
    expect(after.phase).toBe('plan');
    expect(after.context_refreshes).toHaveLength(1);
  });

  it('writes once for a plan-phase advance too', async () => {
    writeProtocol(spirLike());
    writePlan(['phase_1_a', 'phase_2_b']);
    writeState(
      baseState({
        phase: 'implement',
        plan_phases: [
          { id: 'phase_1_a', title: 'A', status: 'in_progress' },
          { id: 'phase_2_b', title: 'B', status: 'pending' },
        ],
        current_plan_phase: 'phase_1_a',
        build_complete: true,
        iteration: 1,
      }),
    );
    writeApprovingReviews('phase_1_a', 1);

    await next(root, PROJECT_ID);

    expect(writeCounter.count).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Transition matrix — every declared boundary reached by every route
// ---------------------------------------------------------------------------

describe('transition matrix', () => {
  /**
   * Each case names the ROUTE as well as the boundary, because the same
   * boundary reached by a different route is a different code path — and the
   * first plan draft shipped three of the four routes precisely because the
   * boundary list looked complete.
   */
  interface MatrixCase {
    name: string;
    setUp: () => void;
    expectBoundary: string;
    expectPhase?: string;
    expectPlanPhase?: string | null;
  }

  const cases: MatrixCase[] = [
    {
      name: 'gated: specify → plan',
      setUp: () => {
        writeProtocol(spirLike());
        writeState(
          baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }),
        );
      },
      expectBoundary: 'enter:plan',
      expectPhase: 'plan',
    },
    {
      name: 'gated: plan → implement (extracts plan phases, no first-phase refresh)',
      setUp: () => {
        writeProtocol(spirLike());
        writePlan(['phase_1_a', 'phase_2_b']);
        writeState(
          baseState({ phase: 'plan', gates: { 'plan-approval': { status: 'approved' } } }),
        );
      },
      expectBoundary: 'enter:implement',
      expectPhase: 'implement',
      expectPlanPhase: 'phase_1_a',
    },
    {
      name: 'ungated (ASPIR): specify → plan',
      setUp: () => {
        writeProtocol(aspirLike());
        writeState(
          baseState({
            protocol: 'fixture-aspir',
            phase: 'specify',
            build_complete: true,
            iteration: 1,
          }),
        );
        writeApprovingReviews('specify', 1);
      },
      expectBoundary: 'enter:plan',
      expectPhase: 'plan',
    },
    {
      name: 'ungated (ASPIR): plan → implement (extracts plan phases)',
      setUp: () => {
        writeProtocol(aspirLike());
        writePlan(['phase_1_a', 'phase_2_b']);
        writeState(
          baseState({
            protocol: 'fixture-aspir',
            phase: 'plan',
            build_complete: true,
            iteration: 1,
          }),
        );
        writeApprovingReviews('plan', 1);
      },
      expectBoundary: 'enter:implement',
      expectPhase: 'implement',
      expectPlanPhase: 'phase_1_a',
    },
    {
      name: 'ungated (ASPIR): plan-phase advance',
      setUp: () => {
        writeProtocol(aspirLike());
        writePlan(['phase_1_a', 'phase_2_b']);
        writeState(
          baseState({
            protocol: 'fixture-aspir',
            phase: 'implement',
            plan_phases: [
              { id: 'phase_1_a', title: 'A', status: 'in_progress' },
              { id: 'phase_2_b', title: 'B', status: 'pending' },
            ],
            current_plan_phase: 'phase_1_a',
            build_complete: true,
            iteration: 1,
          }),
        );
        writeApprovingReviews('phase_1_a', 1);
      },
      expectBoundary: 'plan-phase:phase_2_b',
      expectPhase: 'implement',
      expectPlanPhase: 'phase_2_b',
    },
    {
      name: 'ungated (ASPIR): last plan phase → review',
      setUp: () => {
        writeProtocol(aspirLike());
        writePlan(['phase_1_a']);
        writeState(
          baseState({
            protocol: 'fixture-aspir',
            phase: 'implement',
            plan_phases: [{ id: 'phase_1_a', title: 'A', status: 'in_progress' }],
            current_plan_phase: 'phase_1_a',
            build_complete: true,
            iteration: 1,
          }),
        );
        writeApprovingReviews('phase_1_a', 1);
      },
      expectBoundary: 'enter:review',
      expectPhase: 'review',
      expectPlanPhase: null,
    },
  ];

  for (const c of cases) {
    it(`fires ${c.expectBoundary} via ${c.name}`, async () => {
      c.setUp();

      const response = await next(root, PROJECT_ID);

      expect(isRefreshTask(response), `${c.name} did not emit a refresh`).toBe(true);
      expect(response.tasks?.[0].description).toContain(c.expectBoundary);

      const after = readState();
      expect(after.context_refreshes?.map(r => r.boundary)).toEqual([c.expectBoundary]);
      if (c.expectPhase) expect(after.phase).toBe(c.expectPhase);
      if (c.expectPlanPhase !== undefined) {
        expect(after.current_plan_phase).toBe(c.expectPlanPhase);
      }
      // Never two boundaries at one moment: entering `implement` IS entering
      // plan phase 1, and only the entry boundary may be recorded there.
      expect(after.context_refreshes).toHaveLength(1);
      // And one write for the whole thing.
      expect(writeCounter.count).toBe(1);
    });
  }
});

// ---------------------------------------------------------------------------
// A skip is not work
// ---------------------------------------------------------------------------

describe('pre-approval chains', () => {
  it('emits NO refresh when both spec and plan are pre-approved', async () => {
    // This repo's documented default shape: "Approved specs and plans need
    // frontmatter and must be committed to main before spawning."
    //
    // Such a project skips specify AND plan on consecutive `porch next` calls,
    // with no builder work in between. Firing at both would clear a builder
    // twice back to back — violating the spec's "never emitted twice in a row"
    // — and at both moments the context is near-empty, so the >=1000-byte save
    // gate would be padded or would abort.
    //
    // The rule: a pre-approval SKIP means the builder did no work in that phase
    // (the branch only runs at iteration 1 with build_complete false), so there
    // is nothing to refresh. The valuable enter:implement boundary still fires
    // from the gate-approved site whenever the builder actually wrote the plan.
    writeProtocol(spirLike());
    writeApprovedSpec();
    writePlan(['phase_1_a', 'phase_2_b'], true);
    writeState(baseState({ phase: 'specify' }));

    const first = await next(root, PROJECT_ID);
    expect(isRefreshTask(first)).toBe(false);

    const second = await next(root, PROJECT_ID);
    expect(isRefreshTask(second)).toBe(false);

    const after = readState();
    expect(after.phase).toBe('implement');
    expect(after.current_plan_phase).toBe('phase_1_a');
    expect(after.context_refreshes ?? []).toHaveLength(0);
  });

  it('still refreshes entering implement when the builder actually wrote the plan', async () => {
    // Spec pre-approved (no refresh — the builder had done nothing yet), plan
    // written by the builder, so the gate-approved transition into implement
    // DOES refresh. Suppressing the skip must not cost the boundary that matters.
    writeProtocol(spirLike());
    writeApprovedSpec();
    writePlan(['phase_1_a', 'phase_2_b']);
    writeState(baseState({ phase: 'specify' }));

    expect(isRefreshTask(await next(root, PROJECT_ID))).toBe(false);
    expect(readState().phase).toBe('plan');
    expect(readState().context_refreshes ?? []).toHaveLength(0);

    // Builder finishes the plan; the human approves the gate.
    const state = readState();
    state.gates['plan-approval'] = { status: 'approved' };
    writeState(state);

    const response = await next(root, PROJECT_ID);
    expect(isRefreshTask(response)).toBe(true);
    expect(response.tasks?.[0].description).toContain('enter:implement');
    expect(readState().context_refreshes?.map(r => r.boundary)).toEqual(['enter:implement']);
  });
});

// ---------------------------------------------------------------------------
// Porch acknowledges a refresh when the builder comes back
// ---------------------------------------------------------------------------

describe('refresh done (#1758: the receipt, not a request for work)', () => {
  const owedPlan = () =>
    baseState({
      phase: 'plan',
      iteration: 1,
      build_complete: false,
      context_refreshes: [{ boundary: 'enter:plan', offered_at: OFFERED }],
    });

  it('records the boundary done when the receipt is there, and returns the work', async () => {
    // Asserts the WIRING, not only the helper: next() must read the receipt.
    writeProtocol(spirLike());
    writeState(owedPlan());
    writeReceipt('enter:plan');

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
    const after = readState();
    expect(after.context_refreshes?.[0].acknowledged_at).toBeTruthy();
    expect(after.context_refreshes?.[0].offered_at).toBe(OFFERED);
  });

  it('does NOT record done while the refresh task is still being emitted', async () => {
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }));

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(true);
    const after = readState();
    expect(after.context_refreshes).toHaveLength(1);
    expect(after.context_refreshes?.[0].acknowledged_at).toBeUndefined();
  });

  it('records done only once, not on every subsequent call', async () => {
    writeProtocol(spirLike());
    writeState(owedPlan());
    writeReceipt('enter:plan');

    await next(root, PROJECT_ID);
    const firstAck = readState().context_refreshes?.[0].acknowledged_at;
    expect(firstAck).toBeTruthy();

    writeCounter.count = 0;
    await next(root, PROJECT_ID);

    expect(readState().context_refreshes?.[0].acknowledged_at).toBe(firstAck);
    expect(writeCounter.count).toBe(0);
  });

  it('never lets a failed done-record break porch next, and records it on the next call', async () => {
    // The refresh happened (the receipt says so), so a push failure must not
    // hold a refreshed builder back. The receipt stays, so the next call
    // records it.
    writeProtocol(spirLike());
    writeState(owedPlan());
    writeReceipt('enter:plan');

    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeShouldThrow.value = true;
    try {
      const response = await next(root, PROJECT_ID);
      expect(response.status).toBe('tasks');
      expect(isRefreshTask(response)).toBe(false);
    } finally {
      writeShouldThrow.value = false;
      vi.restoreAllMocks();
    }
    expect(readState().context_refreshes?.[0].acknowledged_at).toBeUndefined();

    await next(root, PROJECT_ID);
    expect(readState().context_refreshes?.[0].acknowledged_at).toBeTruthy();
  });

  it('a record from before #1758 is neither served again nor stamped', async () => {
    // Written when the offer WAS the outcome. A running project must not repeat
    // it, and porch no longer infers "acknowledged" from a request for work.
    writeProtocol(spirLike());
    writeState(
      baseState({ phase: 'plan', context_refreshes: [{ boundary: 'enter:plan', at: 'T1' }] }),
    );

    writeCounter.count = 0;
    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
    expect(writeCounter.count).toBe(0);
    expect(readState().context_refreshes?.[0]).toEqual({ boundary: 'enter:plan', at: 'T1' });
  });

  it('leaves a project with no refreshes untouched', async () => {
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'plan' }));

    writeCounter.count = 0;
    await next(root, PROJECT_ID);

    expect(writeCounter.count).toBe(0);
    expect(readState().context_refreshes ?? []).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Backward compatibility
// ---------------------------------------------------------------------------

describe('states predating this feature', () => {
  it('loads and does not retroactively refresh a boundary already passed', async () => {
    // A project mid-implement that never had the field: entering `implement`
    // is in its past, and porch must not fire for a transition that already
    // happened before the feature existed.
    writeProtocol(spirLike());
    writePlan(['phase_1_a', 'phase_2_b']);
    const legacy = baseState({
      phase: 'implement',
      plan_phases: [
        { id: 'phase_1_a', title: 'A', status: 'in_progress' },
        { id: 'phase_2_b', title: 'B', status: 'pending' },
      ],
      current_plan_phase: 'phase_1_a',
    });
    delete legacy.context_refreshes;
    writeState(legacy);

    const response = await next(root, PROJECT_ID);

    expect(isRefreshTask(response)).toBe(false);
    expect(readState().context_refreshes ?? []).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Non-blocking: a refresh never gates the phase's normal work
// ---------------------------------------------------------------------------

describe('non-blocking', () => {
  it('normal tasks are reachable in one further call once the refresh is done', async () => {
    // The builder-side command never writes status.yaml; the receipt it leaves
    // is what porch reads (#1758). One completed refresh, one call, the work.
    writeProtocol(spirLike());
    writeState(baseState({ phase: 'specify', gates: { 'spec-approval': { status: 'approved' } } }));

    expect(isRefreshTask(await next(root, PROJECT_ID))).toBe(true);
    writeReceipt('enter:plan', Date.now());
    const second = await next(root, PROJECT_ID);
    expect(isRefreshTask(second)).toBe(false);
    expect(second.tasks?.length).toBeGreaterThan(0);
  });
});
