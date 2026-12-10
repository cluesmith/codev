/**
 * Spec 1229, plan phase 2 (S6, first half) — every gate porch requests while a PR is on record
 * carries that PR's number.
 *
 * Drives each of the five request sites through the real command: `porch next` for an architect
 * review gate ("parent" consultation) and for a build_verify gate after its reviews, and `porch
 * done`, `porch gate` and `porch approve` (its upgrade path) for a once phase's gate. Each site is
 * run with a PR on record (the gate records `pr`) and without one (a `pr` gate still goes out, with
 * a warning naming `porch done --pr`; any other gate gets no `pr` and no warning).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { next } from '../next.js';
import { approve, done, gate } from '../index.js';
import { getProjectDir } from '../state.js';
import type { ProjectState } from '../types.js';
import { baseState, OMIT, PROJECT_ID, readState, spirLike, writePlan, writeProtocol, writeState } from './helpers/spec-1470-fixture.js';

const { configRef } = vi.hoisted(() => ({
  configRef: { models: ['codex', 'claude'] as string | string[] },
}));

vi.mock('../../../lib/config.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../lib/config.js')>();
  return {
    ...original,
    loadConfig: (_workspaceRoot: string) => ({
      porch: { consultation: { models: configRef.models }, autoOpenArtifacts: false },
    }),
  };
});

vi.mock('../../../lib/github.js', () => ({
  fetchIssue: vi.fn().mockResolvedValue(null),
}));

const PR_HISTORY: NonNullable<ProjectState['pr_history']> = [
  { phase: 'implement', pr_number: 40, branch: 'builder/spir-9001', created_at: '2026-01-02T00:00:00.000Z' },
  { phase: 'review', pr_number: 41, branch: 'builder/spir-9001-b', created_at: '2026-01-03T00:00:00.000Z' },
];

/** A once-phase protocol whose last phase carries the `pr` gate (AIR / BUGFIX shape). */
const ONCE_PR_PROTOCOL = {
  name: 'fixture-once-pr',
  version: '1.0.0',
  phases: [
    { id: 'implement', name: 'Implement', type: 'once', next: 'pr' },
    { id: 'pr', name: 'PR', type: 'once', gate: 'pr', next: null },
  ],
};

/** A once phase with a gate of another name. */
const ONCE_OTHER_PROTOCOL = {
  name: 'fixture-once-other',
  version: '1.0.0',
  phases: [{ id: 'deliver', name: 'Deliver', type: 'once', gate: 'deliver-approval', next: null }],
};

let root: string;
let errors: string[];
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), 'spec-1229-gate-pr-'));
  writeProtocol(root, spirLike(OMIT));
  writeProtocol(root, ONCE_PR_PROTOCOL);
  writeProtocol(root, ONCE_OTHER_PROTOCOL);
  writePlan(root, ['phase_a', 'phase_b']);
  errors = [];
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  });
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number) => {
    throw new Error(`process.exit(${code})`);
  });
});

afterEach(() => {
  logSpy.mockRestore();
  errorSpy.mockRestore();
  exitSpy.mockRestore();
  fs.rmSync(root, { recursive: true, force: true });
});

function withHistory(onRecord: boolean): Partial<ProjectState> {
  return onRecord ? { pr_history: PR_HISTORY.map((e) => ({ ...e })) } : {};
}

function writeReviews(state: ProjectState, models: string[]): void {
  const dir = getProjectDir(root, state.id, state.title);
  fs.mkdirSync(dir, { recursive: true });
  for (const model of models) {
    fs.writeFileSync(
      path.join(dir, `${state.id}-${state.current_plan_phase || state.phase}-iter${state.iteration}-${model}.txt`),
      'Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\nSUMMARY: ok\nCONFIDENCE: HIGH\n---',
    );
  }
}

const warningFor = (id: string) => `porch done ${id} --pr <N> --branch <branch>`;

describe('porch next: the architect review gate ("parent" consultation)', () => {
  beforeEach(() => { configRef.models = 'parent'; });

  function implementState(overrides: Partial<ProjectState>): ProjectState {
    return baseState({
      phase: 'implement',
      plan_phases: [
        { id: 'phase_a', title: 'A', status: 'in_progress' },
        { id: 'phase_b', title: 'B', status: 'pending' },
      ],
      current_plan_phase: 'phase_a',
      build_complete: true,
      gates: {
        'spec-approval': { status: 'approved', approved_at: '2026-01-01T00:00:00.000Z' },
        'plan-approval': { status: 'approved', approved_at: '2026-01-01T00:00:00.000Z' },
      },
      ...overrides,
    });
  }

  it('with a PR on record, the gate records it', async () => {
    writeState(root, implementState(withHistory(true)));
    await next(root, PROJECT_ID);
    const gateStatus = readState(root).gates['phase-review-phase_a'];
    expect(gateStatus).toMatchObject({ status: 'pending', pr: 41 });
    expect(gateStatus.requested_at).toBeTruthy();
    expect(errors).toEqual([]);
  });

  it('with no PR on record, the gate has no pr and nothing is warned', async () => {
    writeState(root, implementState({}));
    await next(root, PROJECT_ID);
    const gateStatus = readState(root).gates['phase-review-phase_a'];
    expect(gateStatus.requested_at).toBeTruthy();
    expect(gateStatus).not.toHaveProperty('pr');
    expect(errors).toEqual([]);
  });
});

describe('porch next: a build_verify gate after its reviews', () => {
  beforeEach(() => { configRef.models = ['codex', 'claude']; });

  it('with a PR on record, the pr gate records it, alongside its reviewers', async () => {
    const state = baseState({ phase: 'review', build_complete: true, ...withHistory(true) });
    writeState(root, state);
    writeReviews(state, ['codex', 'claude']);
    const response = await next(root, PROJECT_ID);
    expect(response.status).toBe('gate_pending');
    const gateStatus = readState(root).gates.pr;
    expect(gateStatus).toMatchObject({ status: 'pending', pr: 41, reviewers: expect.any(String) });
    expect(errors).toEqual([]);
  });

  it('with no PR on record, the pr gate still goes out, the warning on stderr naming the --pr command', async () => {
    const state = baseState({ phase: 'review', build_complete: true });
    writeState(root, state);
    writeReviews(state, ['codex', 'claude']);
    const response = await next(root, PROJECT_ID);
    expect(response.status).toBe('gate_pending');
    expect(response.gate).toBe('pr');
    const gateStatus = readState(root).gates.pr;
    expect(gateStatus.status).toBe('pending');
    expect(gateStatus.requested_at).toBeTruthy();
    expect(gateStatus).not.toHaveProperty('pr');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('no PR on record');
    expect(errors[0]).toContain(warningFor(PROJECT_ID));
    // The JSON response itself carries no warning text: stdout stays parseable.
    expect(JSON.stringify(response)).not.toContain('no PR on record');
  });

  it('a gate of another name with a PR on record records it', async () => {
    const state = baseState({ phase: 'specify', build_complete: true, ...withHistory(true) });
    writeState(root, state);
    writeReviews(state, ['codex', 'claude']);
    await next(root, PROJECT_ID);
    expect(readState(root).gates['spec-approval']).toMatchObject({ status: 'pending', pr: 41 });
  });

  it('a gate of another name with no PR on record gets no pr and no warning', async () => {
    const state = baseState({ phase: 'specify', build_complete: true });
    writeState(root, state);
    writeReviews(state, ['codex', 'claude']);
    await next(root, PROJECT_ID);
    const gateStatus = readState(root).gates['spec-approval'];
    expect(gateStatus.requested_at).toBeTruthy();
    expect(gateStatus).not.toHaveProperty('pr');
    expect(errors).toEqual([]);
  });
});

describe('porch done, porch gate and porch approve on a once phase', () => {
  beforeEach(() => { configRef.models = 'none'; });

  const prPhase = (onRecord: boolean) => baseState({ protocol: 'fixture-once-pr', phase: 'pr', ...withHistory(onRecord) });
  const otherPhase = (onRecord: boolean) => baseState({ protocol: 'fixture-once-other', phase: 'deliver', ...withHistory(onRecord) });

  describe.each([
    ['done', () => done(root, PROJECT_ID)],
    ['gate', () => gate(root, PROJECT_ID)],
  ] as const)('porch %s', (_name, run) => {
    it('with a PR on record, the pr gate records it', async () => {
      writeState(root, prPhase(true));
      await run();
      expect(readState(root).gates.pr).toMatchObject({ status: 'pending', pr: 41 });
      expect(errors).toEqual([]);
    });

    it('with no PR on record, the pr gate is still requested and the warning names the --pr command', async () => {
      writeState(root, prPhase(false));
      await run();
      const gateStatus = readState(root).gates.pr;
      expect(gateStatus.status).toBe('pending');
      expect(gateStatus.requested_at).toBeTruthy();
      expect(gateStatus).not.toHaveProperty('pr');
      expect(errors.join('\n')).toContain(warningFor(PROJECT_ID));
    });

    it('a gate of another name records the PR when there is one, and warns of nothing when not', async () => {
      writeState(root, otherPhase(true));
      await run();
      expect(readState(root).gates['deliver-approval']).toMatchObject({ status: 'pending', pr: 41 });

      writeState(root, otherPhase(false));
      await run();
      const gateStatus = readState(root).gates['deliver-approval'];
      expect(gateStatus.requested_at).toBeTruthy();
      expect(gateStatus).not.toHaveProperty('pr');
      expect(errors).toEqual([]);
    });

    it('a gate already requested is not re-requested, so its pr stays the PR it was asked for', async () => {
      writeState(root, prPhase(true));
      await run();
      const first = readState(root).gates.pr;
      const later = readState(root);
      later.pr_history!.push({ phase: 'pr', pr_number: 99, branch: 'follow-on', created_at: '2026-01-04T00:00:00.000Z' });
      writeState(root, later);
      await run();
      expect(readState(root).gates.pr).toMatchObject({ pr: 41, requested_at: first.requested_at });
    });
  });

  describe('porch approve, creating a gate missing after an upgrade', () => {
    it('with a PR on record, the created gate records it and keeps it once approved', async () => {
      writeState(root, prPhase(true));
      await approve(root, PROJECT_ID, 'pr', true);
      expect(readState(root).gates.pr).toMatchObject({ status: 'approved', pr: 41 });
      expect(errors).toEqual([]);
    });

    it('with no PR on record, the pr gate is created and approved, with the warning', async () => {
      writeState(root, prPhase(false));
      await approve(root, PROJECT_ID, 'pr', true);
      const gateStatus = readState(root).gates.pr;
      expect(gateStatus.status).toBe('approved');
      expect(gateStatus).not.toHaveProperty('pr');
      expect(errors.join('\n')).toContain(warningFor(PROJECT_ID));
    });

    it('a gate of another name with no PR on record gets no pr and no warning', async () => {
      writeState(root, otherPhase(false));
      await approve(root, PROJECT_ID, 'deliver-approval', true);
      const gateStatus = readState(root).gates['deliver-approval'];
      expect(gateStatus.status).toBe('approved');
      expect(gateStatus).not.toHaveProperty('pr');
      expect(errors).toEqual([]);
    });
  });
});
