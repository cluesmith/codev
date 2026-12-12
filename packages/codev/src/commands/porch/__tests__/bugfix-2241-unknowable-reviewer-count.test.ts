/**
 * Bugfix #2241: at RESEARCH's `research-complete` gate porch said "0 of 3 reviewers ran" although
 * all three critiques ran. Porch counts its own review files
 * (`<id>-<phase>-iter<N>-<model>.txt` in the project's directory), which land there only when the
 * builder runs the `consult` commands porch renders into the phase prompt as
 * `{{consult_commands}}`. RESEARCH has no phase prompts: its builder runs the critiques from the
 * spawn prompt and writes them to `codev/research/<topic>-critique-<model>.md`, so porch cannot
 * know how many ran and must not state a count.
 *
 * Every test runs a SHIPPED protocol (copied from codev-skeleton/), so a protocol that starts
 * rendering, or stops rendering, its reviewers' commands is caught here.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { next } from '../next.js';
import { done } from '../index.js';
import { writeState, readState, getProjectDir, getStatusPath } from '../state.js';
import type { ProjectState } from '../types.js';

// No real `gh issue view` round-trip from the BUGFIX prompt's issue lookup.
vi.mock('../../../lib/github.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/github.js')>()),
  fetchIssue: vi.fn().mockResolvedValue(null),
}));

const REPO = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..');
const APPROVE = 'Looks correct and complete; nothing blocking here.\n\n---\nVERDICT: APPROVE\nSUMMARY: ok\nCONFIDENCE: HIGH\n---';
const CRITIQUE = 'The synthesis is sound; two sources are thin and the cost section needs a date.\n';

let root: string;
let origHome: string | undefined;

function setup(protocol: string, state: Partial<ProjectState>): ProjectState {
  fs.cpSync(path.join(REPO, 'codev-skeleton', 'protocols', protocol), path.join(root, 'codev', 'protocols', protocol), { recursive: true });
  const full: ProjectState = {
    id: '2241',
    title: 'reviewer-count',
    protocol,
    phase: 'pr',
    plan_phases: [],
    current_plan_phase: null,
    gates: {},
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...state,
  };
  const statusPath = getStatusPath(root, full.id, full.title);
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  writeState(statusPath, full);
  return full;
}

function printed(): string {
  return vi.mocked(console.log).mock.calls.map((c) => String(c[0])).join('\n');
}

function gate(state: ProjectState, name: string) {
  return readState(getStatusPath(root, state.id, state.title)).gates[name];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), 'porch-2241-'));
  origHome = process.env.HOME;
  process.env.HOME = path.join(root, 'fake-home'); // no user-global config leaks in
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  if (origHome === undefined) delete process.env.HOME;
  else process.env.HOME = origHome;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('RESEARCH research-complete: critiques the builder ran from the spawn prompt', () => {
  function atCritique(gates: ProjectState['gates'] = {}): ProjectState {
    const state = setup('research', { phase: 'critique', gates: { 'scope-approval': { status: 'approved' }, ...gates } });
    fs.mkdirSync(path.join(root, 'codev', 'research'), { recursive: true });
    for (const model of ['gemini', 'codex', 'claude']) {
      fs.writeFileSync(path.join(root, 'codev', 'research', `llm-topic-critique-${model}.md`), CRITIQUE);
    }
    return state;
  }

  it('porch done requests the gate without a reviewer count', async () => {
    const state = atCritique();

    await done(root, '2241');

    expect(gate(state, 'research-complete')?.status).toBe('pending');
    expect(gate(state, 'research-complete')?.reviewers).toBeUndefined();
    expect(printed()).toContain('GATE REQUIRED: research-complete');
    expect(printed()).not.toContain('reviewers ran');
  });

  it('porch next at the gate hands a notice with no count', async () => {
    atCritique();
    await done(root, '2241');

    const res = await next(root, '2241');

    expect(res.status).toBe('gate_pending');
    expect(res.tasks![0].description).toContain('afx send architect "Project 2241: research-complete ready for approval"');
    expect(res.tasks![0].description).not.toContain('reviewers ran');
  });

  it('a count recorded before this fix is dropped the next time porch done runs', async () => {
    const stale = '0 of 3 reviewers ran; gemini skipped: no review on file; codex skipped: no review on file; claude skipped: no review on file';
    const state = atCritique({ 'research-complete': { status: 'pending', requested_at: new Date().toISOString(), reviewers: stale } });

    await done(root, '2241');

    expect(gate(state, 'research-complete')?.reviewers).toBeUndefined();
    expect(printed()).not.toContain('reviewers ran');
  });
});

describe.each(['bugfix', 'air'])('%s pr: reviews the builder ran from the commands porch rendered', (protocol) => {
  it('keeps the count', async () => {
    // AIR's pr phase checks the forge for its PR first; this test is about the gate line only.
    fs.mkdirSync(path.join(root, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(root, '.codev', 'config.json'), JSON.stringify({
      porch: { checks: { pr_exists: { skip: true }, e2e_tests: { skip: true } } },
    }));
    const state = setup(protocol, { id: `${protocol}-2241` });
    const projectDir = getProjectDir(root, state.id, state.title);
    fs.mkdirSync(projectDir, { recursive: true });
    for (const model of ['gemini', 'codex']) {
      fs.writeFileSync(path.join(projectDir, `${state.id}-pr-iter1-${model}.txt`), APPROVE);
    }

    await done(root, state.id);

    const count = '2 of 3 reviewers ran; claude skipped: no review on file';
    expect(gate(state, 'pr')?.reviewers).toBe(count);
    expect(printed()).toContain(`afx send architect "Project ${state.id}: pr ready for approval — ${count}"`);
  });
});
