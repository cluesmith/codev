/**
 * Regression for GitHub Issue #2206: `porch status` told a FINISHED project to run `porch done`.
 *
 * `getInstructions` and `getNextAction` gave every phase the generic "When complete, run: porch
 * done" line, a terminal phase included, and the boxed CRITICAL RULES banner printed for any file
 * carrying an unsettled plan phase, finished or not. For a finished project (`isTerminalPhase`,
 * the test the rest of porch uses), status now says the protocol is complete and points at
 * `porch next` for how it ended. An unfinished project's output is unchanged.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { status } from '../index.js';
import { writeState, getStatusPath } from '../state.js';
import type { PlanPhase, ProjectState } from '../types.js';

// The REAL shipped protocols, so the phase list and gates are the ones adopters run.
const SKELETON_PROTOCOLS = path.resolve(__dirname, '../../../../../../codev-skeleton/protocols');

function plan(...statuses: PlanPhase['status'][]): PlanPhase[] {
  return statuses.map((s, i) => ({ id: `phase_${i + 1}`, title: `Phase ${i + 1}`, status: s }));
}

function makeState(overrides: Partial<ProjectState>): ProjectState {
  return {
    id: '0042',
    title: 'demo',
    protocol: 'spir',
    phase: 'verified',
    plan_phases: [],
    current_plan_phase: null,
    gates: {},
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

describe('porch status on a finished project (issue #2206)', () => {
  let testDir: string;
  let logSpy: ReturnType<typeof vi.spyOn>;

  async function statusOf(state: ProjectState): Promise<string> {
    const statusPath = getStatusPath(testDir, state.id, state.title);
    fs.mkdirSync(path.dirname(statusPath), { recursive: true });
    writeState(statusPath, state);
    await status(testDir, state.id);
    return logSpy.mock.calls.map(c => c.join(' ')).join('\n');
  }

  beforeEach(() => {
    testDir = path.join(tmpdir(), `porch-2206-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    for (const name of ['spir', 'bugfix']) {
      const dir = path.join(testDir, 'codev', 'protocols', name);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(SKELETON_PROTOCOLS, name, 'protocol.json'), path.join(dir, 'protocol.json'));
    }
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('a finished SPIR project is told it is complete, not to run porch done', async () => {
    const out = await statusOf(makeState({
      protocol: 'spir',
      phase: 'verified',
      plan_phases: plan('complete', 'complete'),
      gates: { 'spec-approval': { status: 'approved' }, 'plan-approval': { status: 'approved' }, pr: { status: 'approved' } },
    }));

    expect(out).not.toContain('porch done');
    expect(out).toContain('PHASE: verified (complete)');
    expect(out).toContain('The spir protocol is complete: no phase work is left.');
    expect(out).toContain('For the record of how it ended, run: porch next 0042');
    expect(out).toContain('Nothing is left to do in the protocol. Run: porch next 0042');
  });

  it('a finished BUGFIX project is told it is complete, not to run porch done', async () => {
    const out = await statusOf(makeState({
      id: 'bugfix-42',
      protocol: 'bugfix',
      phase: 'complete',
      gates: { pr: { status: 'approved' } },
    }));

    expect(out).not.toContain('porch done');
    expect(out).toContain('The bugfix protocol is complete: no phase work is left.');
    expect(out).toContain('For the record of how it ended, run: porch next bugfix-42');
    expect(out).toContain('Nothing is left to do in the protocol. Run: porch next bugfix-42');
  });

  it('a finished file still carrying an unsettled plan phase prints no CURRENT line and no banner', async () => {
    const out = await statusOf(makeState({
      protocol: 'spir',
      phase: 'verified',
      plan_phases: plan('complete', 'pending'),
    }));

    expect(out).not.toContain('CRITICAL RULES');
    expect(out).not.toContain('CURRENT:');
    expect(out).not.toContain('porch done');
    expect(out).toContain('The spir protocol is complete');
  });

  it('an unfinished BUGFIX project keeps the phase instructions', async () => {
    const out = await statusOf(makeState({
      id: 'bugfix-42',
      protocol: 'bugfix',
      phase: 'investigate',
      gates: { pr: { status: 'pending' } },
    }));

    expect(out).toContain('PHASE: investigate (Investigate)');
    expect(out).toContain('You are in the Investigate phase.\n\n  When complete, run: porch done bugfix-42');
    expect(out).toContain('Complete the phase work, then run: porch done bugfix-42');
    expect(out).not.toContain('protocol is complete');
  });

  it('an unfinished SPIR project mid-implement keeps the banner and the plan-phase instructions', async () => {
    const out = await statusOf(makeState({
      protocol: 'spir',
      phase: 'implement',
      plan_phases: plan('complete', 'in_progress'),
      current_plan_phase: 'phase_2',
      gates: { 'spec-approval': { status: 'approved' }, 'plan-approval': { status: 'approved' } },
    }));

    expect(out).toContain('CURRENT: phase_2 - Phase 2');
    expect(out).toContain('CRITICAL RULES');
    expect(out).toContain('After completing this phase, run: porch done 0042');
    expect(out).toContain('Implement Phase 2 as specified in the plan.');
    expect(out).not.toContain('protocol is complete');
  });
});
