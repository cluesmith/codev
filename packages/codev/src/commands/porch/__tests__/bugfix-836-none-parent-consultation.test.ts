/**
 * Bugfix #836 — `porch.consultation` set to "none" or "parent" dead-ended per-plan-phase protocols.
 *
 * A plan phase advances only on the approved-review path in `porch next`. Both special modes
 * returned before reaching it, and `porch done` hands a phased advance back to `next`, so the
 * builder bounced between the two commands forever. "parent" also named a `phase-review-*` gate
 * it never recorded, so `porch approve` rejected it as unknown.
 *
 * These drive the real `next` / `done` / `approve` / `rollback` the way a builder and an
 * architect do, and assert on the state each step leaves behind.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { next } from '../next.js';
import { approve, done, rollback, skipPhase } from '../index.js';
import type { ProjectState } from '../types.js';
import {
  OMIT,
  PROJECT_ID,
  baseState,
  readState,
  spirLike,
  writePlan,
  writeProtocol,
  writeState,
} from './helpers/spec-1470-fixture.js';

const { configRef } = vi.hoisted(() => ({
  configRef: { models: 'none' as string | string[] },
}));

vi.mock('../../../lib/config.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../lib/config.js')>();
  return {
    ...original,
    loadConfig: (_workspaceRoot: string) => ({
      porch: { consultation: { models: configRef.models } },
    }),
  };
});

vi.mock('../../../lib/github.js', () => ({
  fetchIssue: vi.fn().mockResolvedValue(null),
}));

let root: string;
let logSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), 'porch-836-'));
  // No context_refresh: refresh tasks are Spec 1470's subject, and would interleave here.
  writeProtocol(root, spirLike(OMIT));
  writePlan(root, ['phase_a', 'phase_b']);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number) => {
    throw new Error(`process.exit(${code})`);
  });
});

afterEach(() => {
  logSpy.mockRestore();
  exitSpy.mockRestore();
  fs.rmSync(root, { recursive: true, force: true });
});

/** SPIR-shaped project in `implement`, spec and plan approved, at the given plan phase. */
function implementState(current: 'phase_a' | 'phase_b', overrides: Partial<ProjectState> = {}): ProjectState {
  return baseState({
    phase: 'implement',
    plan_phases: [
      { id: 'phase_a', title: 'Title for phase_a', status: current === 'phase_a' ? 'in_progress' : 'complete' },
      { id: 'phase_b', title: 'Title for phase_b', status: current === 'phase_b' ? 'in_progress' : 'pending' },
    ],
    current_plan_phase: current,
    gates: {
      'spec-approval': { status: 'approved', approved_at: '2026-01-01T00:00:00.000Z' },
      'plan-approval': { status: 'approved', approved_at: '2026-01-01T00:00:00.000Z' },
    },
    ...overrides,
  });
}

describe('porch.consultation "none" on a per-plan-phase protocol (#836)', () => {
  beforeEach(() => { configRef.models = 'none'; });

  it('next advances exactly one plan phase and hands back its build task', async () => {
    writeState(root, implementState('phase_a', { build_complete: true }));

    const response = await next(root, PROJECT_ID);

    const state = readState(root);
    expect(state.phase).toBe('implement');
    expect(state.current_plan_phase).toBe('phase_b');
    expect(state.plan_phases.map(p => p.status)).toEqual(['complete', 'in_progress']);
    expect(state.build_complete).toBe(false);
    expect(response.status).toBe('tasks');
    expect(response.plan_phase).toBe('phase_b');
    expect(response.tasks?.[0].subject).toBe('Implement: Build artifact');
  });

  it('the last plan phase moves on to the next protocol phase', async () => {
    writeState(root, implementState('phase_b', { build_complete: true }));

    const response = await next(root, PROJECT_ID);

    const state = readState(root);
    expect(state.phase).toBe('review');
    expect(state.current_plan_phase).toBeNull();
    expect(state.plan_phases.every(p => p.status === 'complete')).toBe(true);
    expect(response.tasks?.[0].subject).toBe('Review: Build artifact');
  });

  it('done then next, twice, walks both plan phases instead of looping', async () => {
    writeState(root, implementState('phase_a'));

    await done(root, PROJECT_ID);
    expect(readState(root).build_complete).toBe(true);
    await next(root, PROJECT_ID);
    expect(readState(root).current_plan_phase).toBe('phase_b');

    await done(root, PROJECT_ID);
    const response = await next(root, PROJECT_ID);
    expect(readState(root).phase).toBe('review');
    expect(response.tasks?.[0].subject).not.toContain('Consultation skipped');
  });

  it('a repeated done on a built plan phase still leaves next to advance it', async () => {
    writeState(root, implementState('phase_a', { build_complete: true }));

    await done(root, PROJECT_ID);
    expect(readState(root).current_plan_phase).toBe('phase_a');
    await next(root, PROJECT_ID);
    expect(readState(root).current_plan_phase).toBe('phase_b');
  });

  it('a non-phased phase keeps its done-driven task, naming the setting by its section', async () => {
    writeState(root, baseState({ phase: 'specify', build_complete: true }));

    const response = await next(root, PROJECT_ID);

    expect(readState(root).phase).toBe('specify');
    expect(response.tasks?.[0].subject).toBe('Consultation skipped (configured: none)');
    // The mode may be set under byProtocol / modelsByType, not only `models` (#836).
    expect(response.tasks?.[0].description).toContain('porch.consultation');
    expect(response.tasks?.[0].description).not.toContain('porch.consultation.models');

    // ...and the task leads somewhere: `done` requests the phase's own gate.
    await done(root, PROJECT_ID);
    expect(readState(root).gates['spec-approval']?.requested_at).toBeTruthy();
  });

  it('a once phase behaves as before', async () => {
    writeProtocol(root, {
      name: 'fixture-once',
      version: '1.0.0',
      phases: [
        { id: 'investigate', name: 'Investigate', type: 'once', next: 'fix' },
        { id: 'fix', name: 'Fix', type: 'once', next: null },
      ],
    });
    writeState(root, baseState({ protocol: 'fixture-once', phase: 'investigate' }));

    const response = await next(root, PROJECT_ID);

    expect(readState(root).phase).toBe('investigate');
    expect(response.status).toBe('tasks');
    expect(response.tasks?.[0].subject).toBe('Investigate: Complete phase work');
  });
});

describe('porch.consultation "parent" on a per-plan-phase protocol (#836)', () => {
  beforeEach(() => { configRef.models = 'parent'; });

  it('next records the phase-review gate as pending and stops there', async () => {
    writeState(root, implementState('phase_a', { build_complete: true }));

    const response = await next(root, PROJECT_ID);

    expect(response.status).toBe('gate_pending');
    expect(response.gate).toBe('phase-review-phase_a');
    const gate = readState(root).gates['phase-review-phase_a'];
    expect(gate?.status).toBe('pending');
    expect(gate?.requested_at).toBeTruthy();
    expect(response.tasks?.[0].description).toContain(
      `porch approve ${PROJECT_ID} phase-review-phase_a --a-human-explicitly-approved-this`,
    );
    expect(response.tasks?.[0].description).not.toContain('porch.consultation.models');

    // Asking again waits on the same request rather than re-opening it.
    await next(root, PROJECT_ID);
    expect(readState(root).gates['phase-review-phase_a']?.requested_at).toBe(gate?.requested_at);
    expect(readState(root).current_plan_phase).toBe('phase_a');
  });

  it('done refuses to pass an unapproved review on a plan phase', async () => {
    writeState(root, implementState('phase_a'));

    await done(root, PROJECT_ID);
    await next(root, PROJECT_ID);
    await expect(done(root, PROJECT_ID)).rejects.toThrow('process.exit(1)');
    const response = await next(root, PROJECT_ID);

    expect(response.status).toBe('gate_pending');
    expect(readState(root).current_plan_phase).toBe('phase_a');
  });

  it('done refuses to request a phase\'s own gate before its review is approved', async () => {
    writeState(root, baseState({ phase: 'specify', build_complete: true }));

    // Even before `next` has opened the review gate, `done` cannot route around it.
    await expect(done(root, PROJECT_ID)).rejects.toThrow('process.exit(1)');
    await next(root, PROJECT_ID);
    await expect(done(root, PROJECT_ID)).rejects.toThrow('process.exit(1)');

    const output = logSpy.mock.calls.map(c => c.join(' ')).join('\n');
    expect(output).toContain('ARCHITECT REVIEW REQUIRED');
    expect(readState(root).gates['spec-approval']).toBeUndefined();

    await approve(root, PROJECT_ID, 'phase-review-specify', true);
    await done(root, PROJECT_ID);
    expect(readState(root).gates['spec-approval']?.requested_at).toBeTruthy();
  });

  it('names a non-phased phase\'s gate after the phase, not a leftover current_plan_phase', async () => {
    writeState(root, baseState({
      phase: 'review',
      build_complete: true,
      current_plan_phase: 'phase_b',
      gates: { 'phase-review-phase_b': { status: 'approved', approved_at: '2026-01-02T00:00:00.000Z' } },
    }));

    const response = await next(root, PROJECT_ID);

    expect(response.status).toBe('gate_pending');
    expect(response.gate).toBe('phase-review-review');
  });

  it('porch approve accepts the gate, and next then advances one plan phase', async () => {
    writeState(root, implementState('phase_a', { build_complete: true }));
    await next(root, PROJECT_ID);

    await approve(root, PROJECT_ID, 'phase-review-phase_a', true);
    expect(readState(root).gates['phase-review-phase_a']?.status).toBe('approved');

    const response = await next(root, PROJECT_ID);
    const state = readState(root);
    expect(state.current_plan_phase).toBe('phase_b');
    expect(state.plan_phases.map(p => p.status)).toEqual(['complete', 'in_progress']);
    expect(response.plan_phase).toBe('phase_b');
    expect(response.tasks?.[0].subject).toBe('Implement: Build artifact');
  });

  it('the last plan phase, once approved, moves on to the next protocol phase', async () => {
    writeState(root, implementState('phase_b', { build_complete: true }));
    await next(root, PROJECT_ID);
    await approve(root, PROJECT_ID, 'phase-review-phase_b', true);

    await next(root, PROJECT_ID);

    expect(readState(root).phase).toBe('review');
  });

  it('a gated non-phased phase reviews first, then requests its own gate', async () => {
    writeState(root, baseState({ phase: 'specify', build_complete: true }));

    const first = await next(root, PROJECT_ID);
    expect(first.gate).toBe('phase-review-specify');
    await approve(root, PROJECT_ID, 'phase-review-specify', true);

    const second = await next(root, PROJECT_ID);
    expect(second.status).toBe('gate_pending');
    expect(second.gate).toBe('spec-approval');
    expect(readState(root).gates['spec-approval']?.status).toBe('pending');
    expect(second.tasks?.[0].description).toContain('No consult reviewers ran');
  });

  it('rollback drops review approvals for the target phase and later, keeping earlier ones', async () => {
    const approved = { status: 'approved' as const, approved_at: '2026-01-02T00:00:00.000Z' };
    writeState(root, baseState({
      phase: 'review',
      plan_phases: [
        { id: 'phase_a', title: 'Title for phase_a', status: 'complete' },
        { id: 'phase_b', title: 'Title for phase_b', status: 'complete' },
      ],
      gates: {
        'spec-approval': approved,
        'plan-approval': approved,
        'phase-review-specify': approved,
        'phase-review-plan': approved,
        'phase-review-phase_a': approved,
        'phase-review-phase_b': approved,
      },
    }));

    await rollback(root, PROJECT_ID, 'implement');

    const gates = readState(root).gates;
    expect(Object.keys(gates).filter(g => g.startsWith('phase-review-')).sort())
      .toEqual(['phase-review-plan', 'phase-review-specify']);
  });

  it('skip-phase drops the skipped phase\'s undecided review gate', async () => {
    writeState(root, implementState('phase_a', { build_complete: true }));
    await next(root, PROJECT_ID);
    expect(readState(root).gates['phase-review-phase_a']?.status).toBe('pending');

    await skipPhase(root, PROJECT_ID, 'phase_a', 'dropped by owner', true);

    const state = readState(root);
    expect(state.gates['phase-review-phase_a']).toBeUndefined();
    expect(state.current_plan_phase).toBe('phase_b');
    expect(state.build_complete).toBe(false);
  });

  it('skip-phase keeps a review the architect already approved', async () => {
    writeState(root, implementState('phase_a', {
      gates: { 'phase-review-phase_a': { status: 'approved', approved_at: '2026-01-02T00:00:00.000Z' } },
    }));

    await skipPhase(root, PROJECT_ID, 'phase_a', 'dropped by owner', true);

    expect(readState(root).gates['phase-review-phase_a']?.status).toBe('approved');
  });
});
