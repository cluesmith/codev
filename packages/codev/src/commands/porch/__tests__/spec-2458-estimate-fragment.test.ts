/**
 * Spec 2458, phase 5: every phase task porch hands out ends with the "Your estimate" section.
 *
 * buildPhasePrompt() appends the shared fragment (`protocols/progress-estimate.md`, resolved
 * through the four-tier chain) once, on each of its three paths: a phase with a prompt file, a
 * phase with none (the fallback prompt), and a phase the protocol does not define. These tests
 * drive it over temp workspaces, as hot-tier-injection.test.ts does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { buildPhasePrompt, buildEstimateFragment, withEstimateFragment, ESTIMATE_FRAGMENT_PATH } from '../prompts.js';
import { getSkeletonDir } from '../../../lib/skeleton.js';
import type { ProjectState, Protocol } from '../types.js';

// Avoid a real `gh issue view` round-trip when buildPhasePrompt → getProjectSummary runs.
vi.mock('../../../lib/github.js', () => ({
  fetchIssue: vi.fn().mockResolvedValue(null),
}));

// One switch: when set, no tier has the fragment (the resolver answers null for it alone).
const noTierHasFragment = vi.hoisted(() => ({ on: false }));
vi.mock('../../../lib/skeleton.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/skeleton.js')>();
  return {
    ...actual,
    resolveCodevFile: (relativePath: string, workspaceRoot?: string) =>
      noTierHasFragment.on && relativePath === 'protocols/progress-estimate.md'
        ? null
        : actual.resolveCodevFile(relativePath, workspaceRoot),
  };
});

const PROTOCOL_NAME = 'spec2458-proto';
const HEADING = '## Your estimate';

const protocol = {
  name: PROTOCOL_NAME,
  version: '1.0.0',
  phases: [
    {
      id: 'implement',
      name: 'Implement',
      type: 'per_plan_phase',
      build: { prompt: 'implement.md', artifact: 'src/**/*.ts' },
      max_iterations: 1,
    },
    // No prompt file anywhere for this one: buildPhasePrompt takes the fallback prompt.
    { id: 'review', name: 'Review', type: 'once' },
  ],
} as unknown as Protocol;

function makeState(phase: string, id = '2458'): ProjectState {
  return {
    id,
    title: 'estimate-fragment',
    protocol: PROTOCOL_NAME,
    phase,
    plan_phases: [],
    current_plan_phase: null,
    gates: {},
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: '2026-12-18T00:00:00.000Z',
    updated_at: '2026-12-18T00:00:00.000Z',
  } as unknown as ProjectState;
}

/** How many times `needle` occurs in `text`. */
function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('Spec 2458: the estimate section ends every phase prompt', () => {
  let tmp: string;

  beforeEach(() => {
    noTierHasFragment.on = false;
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2458-fragment-'));
    const prompts = path.join(tmp, 'codev', 'protocols', PROTOCOL_NAME, 'prompts');
    fs.mkdirSync(prompts, { recursive: true });
    fs.writeFileSync(path.join(prompts, 'implement.md'), 'IMPLEMENT_BODY for {{project_id}}\n');
  });

  afterEach(() => {
    noTierHasFragment.on = false;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('the fragment ships in the skeleton, the tier every workspace falls back to', () => {
    expect(
      fs.existsSync(path.join(getSkeletonDir(), ESTIMATE_FRAGMENT_PATH)),
      'skeleton fragment missing — run `pnpm build` (copy-skeleton) first',
    ).toBe(true);
  });

  it.each([
    ['a phase with a prompt file', 'implement', 'IMPLEMENT_BODY'],
    ['a phase with no prompt file (the fallback prompt)', 'review', '# Phase: Review'],
    ['a phase the protocol does not define', 'no-such-phase', '# Phase: unknown'],
  ])('appends it once, last, on %s', async (_label, phase, body) => {
    const prompt = await buildPhasePrompt(tmp, makeState(phase), protocol);

    expect(prompt).toContain(body);
    expect(occurrences(prompt, HEADING)).toBe(1);
    expect(prompt.indexOf(body)).toBeLessThan(prompt.indexOf(HEADING));
    // Nothing after it: the section is the prompt's end.
    expect(prompt.trimEnd().endsWith(buildEstimateFragment(tmp, '2458'))).toBe(true);
  });

  it('names the project: {{project_id}} is substituted with its id', async () => {
    const prompt = await buildPhasePrompt(tmp, makeState('implement', 'bugfix-77'), protocol);

    expect(prompt).toContain('Run `porch progress bugfix-77 <percent>`');
    expect(prompt).not.toContain('{{project_id}}');
  });

  it('the text says when to set it, in steps of ten, and that it may go down', () => {
    const fragment = buildEstimateFragment(tmp, '2458');

    expect(fragment.startsWith(HEADING)).toBe(true);
    expect(fragment).toContain('when you start this phase and before every message\nto your architect');
    expect(fragment).toContain('0, 10, … 100');
    expect(fragment).toContain('It may go down');
  });

  it('an override in .codev/ wins over every other tier', async () => {
    const override = path.join(tmp, '.codev', 'protocols');
    fs.mkdirSync(override, { recursive: true });
    fs.writeFileSync(path.join(override, 'progress-estimate.md'), '## Ours\n\nSay it: porch progress {{project_id}} <n>\n');

    const prompt = await buildPhasePrompt(tmp, makeState('implement'), protocol);

    expect(prompt.trimEnd().endsWith('## Ours\n\nSay it: porch progress 2458 <n>')).toBe(true);
    expect(prompt).not.toContain(HEADING);
  });

  it('appends nothing when no tier has the file', async () => {
    noTierHasFragment.on = true;

    const prompt = await buildPhasePrompt(tmp, makeState('implement'), protocol);

    expect(buildEstimateFragment(tmp, '2458')).toBe('');
    expect(prompt).toContain('IMPLEMENT_BODY');
    expect(prompt).not.toContain(HEADING);
    expect(prompt).not.toContain('porch progress');
    // The task as composed, unchanged: not even its trailing newline is touched.
    expect(withEstimateFragment('TASK\n', tmp, '2458')).toBe('TASK\n');
  });
});
