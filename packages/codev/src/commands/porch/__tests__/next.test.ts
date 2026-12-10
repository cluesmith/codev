/**
 * Tests for porch next command
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { next } from '../next.js';
import { writeState, getProjectDir, getStatusPath, PROJECTS_DIR } from '../state.js';
import type { ProjectState, Protocol, PorchNextResponse } from '../types.js';
import { setPrStateReaderForTests } from '../../../lib/pr-state-read.js';

/** A review file path that does not exist (the history entry's file is never written). */
function missingReview(name: string): string {
  return path.join(tmpdir(), 'codev-porch-next-missing-reviews', name);
}

// Mock loadConfig to return defaults, preventing workspace/global config from leaking in.
// Without this, loadConfig reads ~/.codev/config.json and framework cache, which can
// override consultation models (e.g., "parent") and break tests expecting 3-model defaults.
// Use vi.hoisted mutable ref so individual tests can override consultation models.
const { configRef } = vi.hoisted(() => ({
  configRef: { models: ['gemini', 'codex', 'claude'] as string | string[] },
}));

vi.mock('../../../lib/config.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../lib/config.js')>();
  return {
    ...original,
    loadConfig: (_workspaceRoot: string) => ({
      porch: { consultation: { models: configRef.models } },
    }),
  };
});

// Mock fetchIssue so buildPhasePrompt → getProjectSummary doesn't shell out to
// `gh issue view` for every test that hits the build path. Without this, each
// such test pays a ~900ms gh+network round-trip locally and can spike past
// vitest's 5s per-test default on CI — the flake fixed in #894.
vi.mock('../../../lib/github.js', () => ({
  fetchIssue: vi.fn().mockResolvedValue(null),
}));

// ============================================================================
// Test Fixtures
// ============================================================================

function createTestDir(): string {
  const dir = path.join(tmpdir(), `porch-next-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function setupProtocol(testDir: string, protocolName: string, protocol: object): void {
  const protocolDir = path.join(testDir, 'codev', 'protocols', protocolName);
  fs.mkdirSync(protocolDir, { recursive: true });
  fs.writeFileSync(
    path.join(protocolDir, 'protocol.json'),
    JSON.stringify(protocol, null, 2)
  );
}

function setupPrompts(testDir: string, protocolName: string, prompts: Record<string, string>): void {
  const promptsDir = path.join(testDir, 'codev', 'protocols', protocolName, 'prompts');
  fs.mkdirSync(promptsDir, { recursive: true });
  for (const [name, content] of Object.entries(prompts)) {
    fs.writeFileSync(path.join(promptsDir, name), content);
  }
}

function setupState(testDir: string, state: ProjectState): void {
  const statusPath = getStatusPath(testDir, state.id, state.title);
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  writeState(statusPath, state);
}

function makeState(overrides: Partial<ProjectState> = {}): ProjectState {
  return {
    id: '0001',
    title: 'test-feature',
    protocol: 'spir',
    phase: 'specify',
    plan_phases: [],
    current_plan_phase: null,
    gates: {
      'spec-approval': { status: 'pending' as const },
      'plan-approval': { status: 'pending' as const },
      'pr': { status: 'pending' as const },
    },
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

// Minimal SPIR protocol for testing
const spirProtocol = {
  name: 'spir',
  version: '1.0.0',
  phases: [
    {
      id: 'specify',
      name: 'Specify',
      type: 'build_verify',
      build: { prompt: 'specify.md', artifact: 'codev/specs/${PROJECT_ID}-*.md' },
      verify: { type: 'spec', models: ['gemini', 'codex', 'claude'] },
      max_iterations: 1,
      on_complete: { commit: true, push: true },
      gate: 'spec-approval',
    },
    {
      id: 'plan',
      name: 'Plan',
      type: 'build_verify',
      build: { prompt: 'plan.md', artifact: 'codev/plans/${PROJECT_ID}-*.md' },
      verify: { type: 'plan', models: ['gemini', 'codex', 'claude'] },
      max_iterations: 1,
      on_complete: { commit: true, push: true },
      gate: 'plan-approval',
    },
    {
      id: 'implement',
      name: 'Implement',
      type: 'per_plan_phase',
      build: { prompt: 'implement.md', artifact: 'src/**/*.ts' },
      verify: { type: 'impl', models: ['gemini', 'codex', 'claude'] },
      max_iterations: 1,
      on_complete: { commit: true, push: true },
      checks: {
        build: { command: 'npm run build' },
        tests: { command: 'npm test' },
      },
    },
    {
      id: 'review',
      name: 'Review',
      type: 'build_verify',
      build: { prompt: 'review.md', artifact: 'codev/reviews/${PROJECT_ID}-*.md' },
      verify: { type: 'pr', models: ['gemini', 'codex', 'claude'] },
      max_iterations: 1,
      on_complete: { commit: true, push: true },
      gate: 'pr',
    },
  ],
};

// ============================================================================
// Tests
// ============================================================================

describe('porch next', () => {
  let testDir: string;

  beforeEach(() => {
    testDir = createTestDir();
    setupProtocol(testDir, 'spir', spirProtocol);
    setupPrompts(testDir, 'spir', {
      'specify.md': '# Specify\nWrite a spec for project {{project_id}}.',
      'plan.md': '# Plan\nWrite a plan for project {{project_id}}.',
      'implement.md': '# Implement\nImplement phase {{plan_phase_id}} for project {{project_id}}.',
      'review.md': '# Review\nWrite a review for project {{project_id}}.',
    });
  });

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
    configRef.models = ['gemini', 'codex', 'claude'];
    setPrStateReaderForTests(null);
  });

  // --------------------------------------------------------------------------
  // Error cases
  // --------------------------------------------------------------------------

  it('returns error for non-existent project', async () => {
    const result = await next(testDir, '9999');
    expect(result.status).toBe('error');
    expect(result.error).toContain('9999');
  });

  // --------------------------------------------------------------------------
  // Fresh project — specify BUILD tasks
  // --------------------------------------------------------------------------

  it('emits BUILD tasks for fresh specify phase', async () => {
    setupState(testDir, makeState());

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.phase).toBe('specify');
    expect(result.iteration).toBe(1);
    expect(result.tasks).toBeDefined();
    expect(result.tasks!.length).toBeGreaterThanOrEqual(2);
    // First task is the build task with prompt
    expect(result.tasks![0].subject).toContain('Build artifact');
    expect(result.tasks![0].description).toContain('Specify');
    // Last task signals completion
    expect(result.tasks![result.tasks!.length - 1].subject).toContain('Signal build complete');
    expect(result.tasks![result.tasks!.length - 1].description).toContain('porch done');
  });

  // --------------------------------------------------------------------------
  // Build complete — VERIFY tasks
  // --------------------------------------------------------------------------

  it('emits VERIFY tasks when build_complete is true and no reviews exist', async () => {
    setupState(testDir, makeState({ build_complete: true }));

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.phase).toBe('specify');
    expect(result.tasks).toBeDefined();
    expect(result.tasks!.length).toBe(1);
    expect(result.tasks![0].subject).toContain('consultation');
    expect(result.tasks![0].description).toContain('consult');
    expect(result.tasks![0].description).toContain('gemini');
    expect(result.tasks![0].description).toContain('codex');
    expect(result.tasks![0].description).toContain('claude');
  });

  // --------------------------------------------------------------------------
  // Build complete + all approve → gate pending
  // --------------------------------------------------------------------------

  it('requests gate when all reviewers approve', async () => {
    const state = makeState({ build_complete: true });
    setupState(testDir, state);

    // Create review files with APPROVE verdicts
    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });
    for (const model of ['gemini', 'codex', 'claude']) {
      const reviewContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\nSUMMARY: Looks good\nCONFIDENCE: HIGH\n---`;
      fs.writeFileSync(
        path.join(projectDir, `0001-specify-iter1-${model}.txt`),
        reviewContent
      );
    }

    const result = await next(testDir, '0001');

    expect(result.status).toBe('gate_pending');
    expect(result.gate).toBe('spec-approval');
    expect(result.tasks).toBeDefined();
    expect(result.tasks![0].description).toContain('STOP and wait for human approval');
  });

  // --------------------------------------------------------------------------
  // Build complete + request changes → write rebuttal task
  // --------------------------------------------------------------------------

  it('emits write rebuttal task when reviewers request changes', async () => {
    const state = makeState({ build_complete: true });
    setupState(testDir, state);

    // Create review files — one requests changes
    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });

    const approveContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\nSUMMARY: Looks good\nCONFIDENCE: HIGH\n---`;
    const requestChangesContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: REQUEST_CHANGES\nSUMMARY: Missing tests\nCONFIDENCE: HIGH\n---`;

    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-gemini.txt'), approveContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-codex.txt'), requestChangesContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-claude.txt'), approveContent);
    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.iteration).toBe(1); // iteration NOT incremented
    expect(result.tasks).toBeDefined();
    expect(result.tasks![0].subject).toContain('Write rebuttal');
    expect(result.tasks![0].description).toContain('rebuttals.md');
    expect(result.tasks![0].description).toContain('REQUEST_CHANGES');
  });

  // --------------------------------------------------------------------------
  // Gate pending — returns gate_pending status
  // --------------------------------------------------------------------------

  it('returns gate_pending when gate is pending and requested', async () => {
    const state = makeState({
      gates: {
        'spec-approval': { status: 'pending', requested_at: new Date().toISOString() },
        'plan-approval': { status: 'pending' },
        'pr': { status: 'pending' },
      },
    });
    setupState(testDir, state);

    const result = await next(testDir, '0001');

    expect(result.status).toBe('gate_pending');
    expect(result.gate).toBe('spec-approval');
    expect(result.tasks).toBeDefined();
    expect(result.tasks![0].description).toContain('STOP and wait for human approval');
  });

  // --------------------------------------------------------------------------
  // Gate approved — advances to next phase
  // --------------------------------------------------------------------------

  it('advances phase when gate is approved', async () => {
    const state = makeState({
      gates: {
        'spec-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'plan-approval': { status: 'pending' },
        'pr': { status: 'pending' },
      },
    });
    setupState(testDir, state);

    const result = await next(testDir, '0001');

    // Should advance to plan phase and emit BUILD tasks
    expect(result.status).toBe('tasks');
    expect(result.phase).toBe('plan');
    expect(result.iteration).toBe(1);
  });

  // --------------------------------------------------------------------------
  // Pre-approved artifact — skips phase
  // --------------------------------------------------------------------------

  it('skips phase when artifact has approved frontmatter', async () => {
    setupState(testDir, makeState());

    // Create spec with approved frontmatter
    const specsDir = path.join(testDir, 'codev', 'specs');
    fs.mkdirSync(specsDir, { recursive: true });
    fs.writeFileSync(
      path.join(specsDir, '0001-test-feature.md'),
      '---\napproved: 2026-01-29\nvalidated: [gemini, codex, claude]\n---\n\n# Test Spec'
    );

    const result = await next(testDir, '0001');

    // Should skip specify and go to plan
    expect(result.phase).toBe('plan');
    expect(result.status).toBe('tasks');
  });

  // --------------------------------------------------------------------------
  // Per-plan-phase — emits tasks for current plan phase
  // --------------------------------------------------------------------------

  it('emits tasks for current plan phase in implement', async () => {
    const state = makeState({
      phase: 'implement',
      gates: {
        'spec-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'plan-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'pr': { status: 'pending' },
      },
      plan_phases: [
        { id: 'phase_1', title: 'Core types', status: 'in_progress' },
        { id: 'phase_2', title: 'State management', status: 'pending' },
      ],
      current_plan_phase: 'phase_1',
    });
    setupState(testDir, state);

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.phase).toBe('implement');
    expect(result.plan_phase).toBe('phase_1');
    // Should include check tasks for implement phase
    const subjects = result.tasks!.map(t => t.subject);
    expect(subjects.some(s => s.includes('Build artifact'))).toBe(true);
    expect(subjects.some(s => s.includes('Signal build complete'))).toBe(true);
  });

  // --------------------------------------------------------------------------
  // Plan phase advance — moves to next plan phase after approval
  // --------------------------------------------------------------------------

  it('advances plan phase after all reviewers approve', async () => {
    const state = makeState({
      phase: 'implement',
      build_complete: true,
      gates: {
        'spec-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'plan-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'pr': { status: 'pending' },
      },
      plan_phases: [
        { id: 'phase_1', title: 'Core types', status: 'in_progress' },
        { id: 'phase_2', title: 'State management', status: 'pending' },
      ],
      current_plan_phase: 'phase_1',
    });
    setupState(testDir, state);

    // Create review files with APPROVE
    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });
    for (const model of ['gemini', 'codex', 'claude']) {
      const content = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\nSUMMARY: Good\n---`;
      fs.writeFileSync(path.join(projectDir, `0001-phase_1-iter1-${model}.txt`), content);
    }

    const result = await next(testDir, '0001');

    // Should advance to phase_2
    expect(result.phase).toBe('implement');
    expect(result.plan_phase).toBe('phase_2');
    expect(result.iteration).toBe(1);
    expect(result.status).toBe('tasks');
  });

  // --------------------------------------------------------------------------
  // All plan phases complete — moves to review
  // --------------------------------------------------------------------------

  it('moves to review when all plan phases complete', async () => {
    const state = makeState({
      phase: 'implement',
      build_complete: true,
      gates: {
        'spec-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'plan-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'pr': { status: 'pending' },
      },
      plan_phases: [
        { id: 'phase_1', title: 'Core types', status: 'complete' },
        { id: 'phase_2', title: 'State management', status: 'in_progress' },
      ],
      current_plan_phase: 'phase_2',
    });
    setupState(testDir, state);

    // Create review files for phase_2 with APPROVE
    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });
    for (const model of ['gemini', 'codex', 'claude']) {
      const content = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\nSUMMARY: Good\n---`;
      fs.writeFileSync(path.join(projectDir, `0001-phase_2-iter1-${model}.txt`), content);
    }

    const result = await next(testDir, '0001');

    // Should move to review phase
    expect(result.phase).toBe('review');
    expect(result.status).toBe('tasks');
  });

  // --------------------------------------------------------------------------
  // Protocol complete
  // --------------------------------------------------------------------------

  it('returns complete when protocol is finished', async () => {
    // Spec 1229, contract 7: once the forge reads the PR merged there is nothing left to merge.
    setPrStateReaderForTests(async () => ({ state: 'merged', mergedAt: '2026-12-10T08:00:00Z' }));
    const state = makeState({
      phase: 'complete',
      pr_history: [{ phase: 'review', pr_number: 42, branch: 'builder/spir-1', created_at: '2026-12-10T06:00:00Z' }],
    });
    setupState(testDir, state);

    const result = await next(testDir, '0001');

    expect(result.status).toBe('complete');
    expect(result.summary).toContain('completed');
    expect(result.tasks).toBeUndefined();
  });

  // --------------------------------------------------------------------------
  // Idempotency — same output when called twice without changes
  // --------------------------------------------------------------------------

  it('is idempotent when called twice without filesystem changes', async () => {
    setupState(testDir, makeState());

    const result1 = await next(testDir, '0001');
    const result2 = await next(testDir, '0001');

    expect(result1.status).toBe(result2.status);
    expect(result1.phase).toBe(result2.phase);
    expect(result1.iteration).toBe(result2.iteration);
    expect(result1.tasks!.length).toBe(result2.tasks!.length);
    expect(result1.tasks![0].subject).toBe(result2.tasks![0].subject);
  });

  // --------------------------------------------------------------------------
  // Issue #870 — asymmetric COMMENT vs REQUEST_CHANGES policy
  // --------------------------------------------------------------------------

  it('advances when reviewers return only COMMENT verdicts (no REQUEST_CHANGES)', async () => {
    // Asymmetric policy: COMMENT is not a change-request, so any combination
    // of APPROVE and COMMENT (with no REQUEST_CHANGES) must advance directly,
    // not emit a rebuttal task.
    const state = makeState({ build_complete: true });
    setupState(testDir, state);

    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });

    const approveContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\n---`;
    const commentContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: COMMENT\n---`;

    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-gemini.txt'), approveContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-codex.txt'), commentContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-claude.txt'), commentContent);

    const result = await next(testDir, '0001');

    expect(result.status).toBe('gate_pending');
    expect(result.gate).toBe('spec-approval');
    // No rebuttal task should have been emitted
    expect(result.tasks![0].subject).not.toContain('Write rebuttal');
  });

  it('re-iters when rebuttal exists and iteration is below the safety ceiling', async () => {
    // Set up a protocol with max_iterations: 5 so iter=2 is well below the ceiling.
    const reIterProtocol = JSON.parse(JSON.stringify(spirProtocol));
    reIterProtocol.phases.find((p: { id: string }) => p.id === 'specify').max_iterations = 5;
    setupProtocol(testDir, 'spir', reIterProtocol);

    const state = makeState({ build_complete: true, iteration: 2 });
    setupState(testDir, state);

    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });

    const approveContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\n---`;
    const rcContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: REQUEST_CHANGES\n---`;
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter2-gemini.txt'), approveContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter2-codex.txt'), rcContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter2-claude.txt'), approveContent);
    fs.writeFileSync(
      path.join(projectDir, '0001-specify-iter2-rebuttals.md'),
      '## Rebuttal\n\nAddressing codex feedback...'
    );

    const result = await next(testDir, '0001');

    // Re-iter: porch should now emit a fresh build task (iter=3)
    expect(result.status).toBe('tasks');
    expect(result.iteration).toBe(3);
    expect(result.tasks![0].subject).toContain('Specify');
    expect(result.tasks![0].subject).toContain('iteration');

    // State on disk reflects the increment and reset build_complete
    const statusPath = getStatusPath(testDir, '0001', 'test-feature');
    const persisted = JSON.parse(JSON.stringify(
      // status.yaml uses YAML; just match the salient fields
      { content: fs.readFileSync(statusPath, 'utf-8') }
    ));
    expect(persisted.content).toContain('iteration: 3');
    expect(persisted.content).toContain('build_complete: false');
    // No force_advanced field should have been written
    expect(persisted.content).not.toContain('force_advanced:');
  });

  it('force-advances with audit trail when REQUEST_CHANGES persists at the safety ceiling', async () => {
    // Set up a protocol with max_iterations: 2 so iter=2 IS the ceiling.
    const ceilingProtocol = JSON.parse(JSON.stringify(spirProtocol));
    ceilingProtocol.phases.find((p: { id: string }) => p.id === 'specify').max_iterations = 2;
    setupProtocol(testDir, 'spir', ceilingProtocol);

    const state = makeState({ build_complete: true, iteration: 2 });
    setupState(testDir, state);

    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });

    const approveContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\n---`;
    const rcContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: REQUEST_CHANGES\n---`;
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter2-gemini.txt'), approveContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter2-codex.txt'), rcContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter2-claude.txt'), approveContent);
    fs.writeFileSync(
      path.join(projectDir, '0001-specify-iter2-rebuttals.md'),
      '## Rebuttal\n\nThe outstanding feedback is unactionable.'
    );

    const result = await next(testDir, '0001');

    // Force-advance still passes through handleVerifyApproved → gate request
    expect(result.status).toBe('gate_pending');
    expect(result.gate).toBe('spec-approval');
    // The gate task itself says the round limit was reached and names the verdicts (#2085)
    expect(result.tasks![0].description).toContain(
      'Review round limit (2) reached at round 2 with changes still requested. Verdicts: gemini APPROVE, codex REQUEST_CHANGES, claude APPROVE.',
    );
    expect(result.tasks![0].description).not.toContain('All reviewers approved');
    expect(result.tasks![0].description).toContain('0001-specify-iter2-rebuttals.md');

    // Audit trail on status.yaml
    const statusPath = getStatusPath(testDir, '0001', 'test-feature');
    const persisted = fs.readFileSync(statusPath, 'utf-8');
    expect(persisted).toContain('force_advanced:');
    expect(persisted).toContain('max_iterations: 2');
    expect(persisted).toContain('rebuttal_file: 0001-specify-iter2-rebuttals.md');

    // Rebuttal file is preserved on disk
    expect(fs.existsSync(path.join(projectDir, '0001-specify-iter2-rebuttals.md'))).toBe(true);
  });

  // --------------------------------------------------------------------------
  // Rebuttal advancement — advances when rebuttal file exists
  // --------------------------------------------------------------------------

  it('advances when rebuttal file exists after REQUEST_CHANGES', async () => {
    const state = makeState({ build_complete: true });
    setupState(testDir, state);

    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });

    // Create review files — one requests changes
    const approveContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\n---`;
    const rcContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: REQUEST_CHANGES\n---`;
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-gemini.txt'), approveContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-codex.txt'), rcContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-claude.txt'), approveContent);
    // Create rebuttal file
    fs.writeFileSync(
      path.join(projectDir, '0001-specify-iter1-rebuttals.md'),
      '## Rebuttal\n\nThe requested changes are not applicable because...'
    );

    const result = await next(testDir, '0001');

    // Rebuttal exists — should advance to gate (via handleVerifyApproved)
    expect(result.status).toBe('gate_pending');
    expect(result.gate).toBe('spec-approval');
  });

  // --------------------------------------------------------------------------
  // Rebuttal for per_plan_phase advances to next plan phase
  // --------------------------------------------------------------------------

  it('advances plan phase via rebuttal in implement phase', async () => {
    const state = makeState({
      phase: 'implement',
      build_complete: true,
      gates: {
        'spec-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'plan-approval': { status: 'approved', approved_at: new Date().toISOString() },
        'pr': { status: 'pending' },
      },
      plan_phases: [
        { id: 'phase_1', title: 'Core types', status: 'in_progress' },
        { id: 'phase_2', title: 'State management', status: 'pending' },
      ],
      current_plan_phase: 'phase_1',
    });
    setupState(testDir, state);

    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });

    // Reviews with REQUEST_CHANGES for phase_1
    const approveContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\n---`;
    const rcContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: REQUEST_CHANGES\n---`;
    fs.writeFileSync(path.join(projectDir, '0001-phase_1-iter1-gemini.txt'), approveContent);
    fs.writeFileSync(path.join(projectDir, '0001-phase_1-iter1-codex.txt'), rcContent);
    fs.writeFileSync(path.join(projectDir, '0001-phase_1-iter1-claude.txt'), approveContent);
    // Create rebuttal file for phase_1
    fs.writeFileSync(
      path.join(projectDir, '0001-phase_1-iter1-rebuttals.md'),
      '## Rebuttal\n\nCodex concerns are false positives.'
    );

    const result = await next(testDir, '0001');

    // Should advance to phase_2 (via handleVerifyApproved)
    expect(result.phase).toBe('implement');
    expect(result.plan_phase).toBe('phase_2');
    expect(result.iteration).toBe(1);
    expect(result.status).toBe('tasks');
  });

  // --------------------------------------------------------------------------
  // Write rebuttal task includes correct review verdicts
  // --------------------------------------------------------------------------

  it('write rebuttal task lists all review verdicts', async () => {
    const state = makeState({ build_complete: true });
    setupState(testDir, state);

    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });

    // All three request changes
    const rcContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: REQUEST_CHANGES\n---`;
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-gemini.txt'), rcContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-codex.txt'), rcContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-claude.txt'), rcContent);
    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.tasks![0].description).toContain('0001-specify-iter1-gemini.txt');
    expect(result.tasks![0].description).toContain('0001-specify-iter1-codex.txt');
    expect(result.tasks![0].description).toContain('0001-specify-iter1-claude.txt');
  });

  // --------------------------------------------------------------------------
  // Write rebuttal is idempotent
  // --------------------------------------------------------------------------

  it('emits same write rebuttal task on repeated calls', async () => {
    const state = makeState({ build_complete: true });
    setupState(testDir, state);

    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });

    const approveContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\n---`;
    const rcContent = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: REQUEST_CHANGES\n---`;
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-gemini.txt'), approveContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-codex.txt'), rcContent);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-claude.txt'), approveContent);
    const result1 = await next(testDir, '0001');
    const result2 = await next(testDir, '0001');

    expect(result1.status).toBe('tasks');
    expect(result2.status).toBe('tasks');
    expect(result1.tasks![0].subject).toBe(result2.tasks![0].subject);
    expect(result1.iteration).toBe(result2.iteration);
  });

  // --------------------------------------------------------------------------
  // Stateful reviews — generates context file for iteration > 1
  // --------------------------------------------------------------------------

  it('generates context file for consult commands on iteration > 1', async () => {
    const state = makeState({
      build_complete: true,
      iteration: 2,
      history: [{
        iteration: 1,
        build_output: '',
        reviews: [
          { model: 'gemini', verdict: 'REQUEST_CHANGES', file: missingReview('fake-review-gemini.txt') },
          { model: 'codex', verdict: 'REQUEST_CHANGES', file: missingReview('fake-review-codex.txt') },
          { model: 'claude', verdict: 'APPROVE', file: missingReview('fake-review-claude.txt') },
        ],
      }],
    });
    setupState(testDir, state);

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.tasks).toBeDefined();
    expect(result.tasks![0].description).toContain('--context');

    // Verify context file was created
    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    const contextPath = path.join(projectDir, '0001-specify-iter2-context.md');
    expect(fs.existsSync(contextPath)).toBe(true);

    const contextContent = fs.readFileSync(contextPath, 'utf-8');
    expect(contextContent).toContain('Iteration 1 Reviews');
    expect(contextContent).toContain('gemini: REQUEST_CHANGES');
    expect(contextContent).toContain('Stateful Review Context');
  });

  it('includes rebuttals in context file when rebuttal file exists', async () => {
    const state = makeState({
      build_complete: true,
      iteration: 2,
      history: [{
        iteration: 1,
        build_output: '',
        reviews: [
          { model: 'gemini', verdict: 'REQUEST_CHANGES', file: missingReview('fake-review.txt') },
          { model: 'codex', verdict: 'APPROVE', file: missingReview('fake-review2.txt') },
          { model: 'claude', verdict: 'APPROVE', file: missingReview('fake-review3.txt') },
        ],
      }],
    });
    setupState(testDir, state);

    // Create a rebuttal file for iteration 1
    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, '0001-specify-iter1-rebuttals.md'),
      '## Disputed: Missing tailwind.config.ts\n\nTailwind v4 uses CSS-first configuration.'
    );

    const result = await next(testDir, '0001');

    // Verify context file includes rebuttals
    const contextPath = path.join(projectDir, '0001-specify-iter2-context.md');
    expect(fs.existsSync(contextPath)).toBe(true);

    const contextContent = fs.readFileSync(contextPath, 'utf-8');
    expect(contextContent).toContain('Builder Response to Iteration 1');
    expect(contextContent).toContain('Tailwind v4 uses CSS-first configuration');
  });

  // --------------------------------------------------------------------------
  // Partial reviews — asks for remaining
  // --------------------------------------------------------------------------

  it('asks for remaining consultations when partial reviews exist', async () => {
    const state = makeState({ build_complete: true });
    setupState(testDir, state);

    // Only create one review file (out of 3 expected)
    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });
    const content = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\n---`;
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-gemini.txt'), content);

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.tasks![0].description).toContain('codex');
    expect(result.tasks![0].description).toContain('claude');
    // Should not mention gemini (already done)
    expect(result.tasks![0].subject).toContain('remaining');
  });

  it('does not advance when the codex lane failed and left no file, even with every other lane approving (#2037)', async () => {
    const state = makeState({ build_complete: true });
    setupState(testDir, state);

    // A blind codex review now fails the consultation and leaves no file at its review path.
    const projectDir = getProjectDir(testDir, '0001', 'test-feature');
    fs.mkdirSync(projectDir, { recursive: true });
    const content = `Review text that is long enough to pass the minimum length threshold for parsing.\n\n---\nVERDICT: APPROVE\n---`;
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-gemini.txt'), content);
    fs.writeFileSync(path.join(projectDir, '0001-specify-iter1-claude.txt'), content);

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.phase).toBe('specify');
    expect(result.tasks![0].subject).toBe('Run remaining consultations (codex)');
    expect(result.tasks![0].description).toContain('consult -m codex');
  });

  // --------------------------------------------------------------------------
  // Once phase (BUGFIX/verify) — emits single task
  // --------------------------------------------------------------------------

  it('emits single task for once-type phase', async () => {
    // Set up a simple protocol with a 'once' phase
    const onceProtocol = {
      name: 'bugfix',
      version: '1.0.0',
      phases: [
        {
          id: 'investigate',
          name: 'Investigate',
          type: 'once',
          transition: { on_complete: 'fix' },
        },
        {
          id: 'fix',
          name: 'Fix',
          type: 'once',
          transition: { on_complete: null },
        },
      ],
    };
    setupProtocol(testDir, 'bugfix', onceProtocol);

    const state: ProjectState = {
      id: '0002',
      title: 'once-test',
      protocol: 'bugfix',
      phase: 'investigate',
      plan_phases: [],
      current_plan_phase: null,
      gates: {},
      iteration: 1,
      build_complete: false,
      history: [],
      started_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    setupState(testDir, state);

    const result = await next(testDir, '0002');

    expect(result.status).toBe('tasks');
    expect(result.phase).toBe('investigate');
    expect(result.tasks!.length).toBe(1);
    expect(result.tasks![0].subject).toContain('Investigate');
    expect(result.tasks![0].description).toContain('porch done');
  });

  // --------------------------------------------------------------------------
  // Bugfix complete — the merge-task path (#887, Spec 1229)
  // Pre-#887 BUGFIX had no `pr` gate and stopped at `verified` with an
  // "architect takes it from here" summary. After #887 BUGFIX carries the
  // same `gate: "pr"` as AIR and reaches the standard merge-task path. Since
  // Spec 1229 that path names the PR and the head to merge, so a project with
  // no PR on record is told to record it first. The head-bound task itself is
  // tested against real git in spec-1229-merge-task.test.ts.
  // --------------------------------------------------------------------------

  it('a completed bugfix with no PR on record is told to record it, with no merge command (Spec 1229 S6)', async () => {
    const bugfixProtocol = {
      name: 'bugfix',
      version: '1.2.0',
      phases: [
        {
          id: 'investigate',
          name: 'Investigate',
          type: 'once',
          transition: { on_complete: 'fix' },
        },
        {
          id: 'fix',
          name: 'Fix',
          type: 'once',
          transition: { on_complete: 'pr' },
        },
        {
          id: 'pr',
          name: 'Create PR',
          type: 'once',
          gate: 'pr',
          transition: { on_complete: null },
        },
      ],
    };
    setupProtocol(testDir, 'bugfix', bugfixProtocol);

    const state: ProjectState = {
      id: 'builder-bugfix-42',
      title: 'login-spaces',
      protocol: 'bugfix',
      phase: 'verified',
      plan_phases: [],
      current_plan_phase: null,
      // Terminal state retains the approved pr gate (no longer `{}`)
      gates: {
        pr: {
          status: 'approved',
          requested_at: '2026-05-27T00:00:00.000Z',
          approved_at: '2026-05-27T00:30:00.000Z',
        },
      },
      iteration: 1,
      build_complete: false,
      history: [],
      started_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    setupState(testDir, state);

    const result = await next(testDir, 'builder-bugfix-42');

    expect(result.status).toBe('tasks');
    expect(result.tasks!.length).toBe(1);
    expect(result.tasks![0].subject).toBe('Before the merge: record the PR');
    expect(result.tasks![0].description).toContain('porch done builder-bugfix-42 --pr <N> --branch <branch>');
    expect(result.tasks![0].description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  it('a completed project whose head porch cannot read gets no merge command (no manual commit-status task)', async () => {
    // Under test, porch's git is off unless a test opts in: the head cannot be read, so no
    // head is handed. The single task says why; there is no commit-status task either
    // (writeStateAndCommit commits every record).
    setPrStateReaderForTests(async () => ({ state: 'open' }));
    const state = makeState({
      phase: 'complete',
      pr_history: [{ phase: 'review', pr_number: 42, branch: 'builder/spir-1', created_at: '2026-12-10T06:00:00Z' }],
    });
    setupState(testDir, state);

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.tasks!.length).toBe(1);
    expect(result.tasks![0].subject).toBe('Before the merge: read the local head');
    expect(result.tasks![0].description).toContain('git reads are off under test');
    expect(result.tasks![0].description).not.toContain('CODEV_PR_HEAD_SHA');
  });

  // --------------------------------------------------------------------------
  // Regression: config isolation (#639)
  // --------------------------------------------------------------------------

  it('verify tasks use default 3-model consultation regardless of workspace config', async () => {
    // This test ensures the loadConfig mock is active: even if the real workspace
    // has consultation.models set to "parent" or "none", tests always get defaults.
    setupState(testDir, makeState({ build_complete: true }));

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.tasks!.length).toBe(1);
    const desc = result.tasks![0].description!;
    // All 3 default models must appear in the consultation command
    expect(desc).toContain('gemini');
    expect(desc).toContain('codex');
    expect(desc).toContain('claude');
    // Must NOT indicate parent/none delegation
    expect(desc).not.toContain('parent');
  });

  it('includes hermes when explicitly configured as an optional fourth backend', async () => {
    configRef.models = ['gemini', 'codex', 'claude', 'hermes'];
    setupState(testDir, makeState({ build_complete: true }));

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.tasks!.length).toBe(1);
    expect(result.tasks![0].description).toContain('gemini');
    expect(result.tasks![0].description).toContain('codex');
    expect(result.tasks![0].description).toContain('claude');
    expect(result.tasks![0].description).toContain('hermes');
  });

  // --------------------------------------------------------------------------
  // Solo mode — single consultation model (#641, #592, #618)
  // --------------------------------------------------------------------------

  it('emits single VERIFY task when only one model is configured (solo mode)', async () => {
    configRef.models = ['claude'];
    setupState(testDir, makeState({ build_complete: true }));

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.tasks).toBeDefined();
    expect(result.tasks!.length).toBe(1);
    expect(result.tasks![0].subject).toContain('1-way consultation');
    expect(result.tasks![0].description).toContain('claude');
    expect(result.tasks![0].description).not.toContain('gemini');
    expect(result.tasks![0].description).not.toContain('codex');
  });

  // --------------------------------------------------------------------------
  // None mode — consultation disabled (#641, #592)
  // --------------------------------------------------------------------------

  it('skips consultation when mode is "none"', async () => {
    configRef.models = 'none';
    setupState(testDir, makeState({ build_complete: true }));

    const result = await next(testDir, '0001');

    expect(result.status).toBe('tasks');
    expect(result.tasks).toBeDefined();
    expect(result.tasks!.length).toBe(1);
    expect(result.tasks![0].subject).toContain('Consultation skipped');
    expect(result.tasks![0].description).toContain('none');
    // Must NOT contain consult commands
    expect(result.tasks![0].description).not.toContain('consult -m');
  });
});
