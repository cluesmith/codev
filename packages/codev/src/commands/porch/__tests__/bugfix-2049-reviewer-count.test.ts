/**
 * Bugfix #2049: a gate went ahead on two reviewers of three and nothing said so — the builder had
 * to write it by hand. Porch now counts the reviewers that really ran (a skipped lane's artifact
 * carries a `LANE_SKIPPED:` header field) and reports it at the phase, on the gate record, and in
 * the `afx send` notice it hands the builder.
 *
 * The gemini review file is the REAL artifact consult writes (`_agySkipContent`), so a drift
 * between the writer and porch's reader is caught here.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { next } from '../next.js';
import { done } from '../index.js';
import { writeState, readState, getProjectDir, getStatusPath } from '../state.js';
import { parseLaneSkip } from '../verdict.js';
import { gateNoticeCommand } from '../notify.js';
import { _agySkipContent } from '../../consult/index.js';
import type { ProjectState } from '../types.js';

vi.mock('../../../lib/config.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../lib/config.js')>();
  return {
    ...original,
    loadConfig: (_workspaceRoot: string) => ({
      porch: { consultation: { models: ['gemini', 'codex', 'claude'] } },
    }),
  };
});

const APPROVE = 'Looks correct and complete; nothing blocking here.\n\n---\nVERDICT: APPROVE\nSUMMARY: ok\nCONFIDENCE: HIGH\n---';
const FAILED = 'agy failed (exit code 3, after one retry)';
const COUNT = `2 of 3 reviewers ran; gemini skipped: ${FAILED}`;

const PROTOCOLS = {
  // SPIR-shape: porch runs the review in a verify step and requests the gate itself.
  'verify-proto': {
    name: 'verify-proto',
    version: '1.0.0',
    phases: [{
      id: 'review',
      name: 'Review',
      type: 'build_verify',
      build: { prompt: 'review.md', artifact: 'codev/reviews/${PROJECT_ID}-*.md' },
      verify: { type: 'pr', models: ['gemini', 'codex', 'claude'] },
      gate: 'pr',
      next: null,
    }],
  },
  // BUGFIX-shape: the builder runs the review in a once phase and `porch done` requests the gate.
  'once-proto': {
    name: 'once-proto',
    version: '1.0.0',
    phases: [{
      id: 'pr',
      name: 'Create PR',
      type: 'once',
      consultation: { models: ['gemini', 'codex', 'claude'], type: 'pr' },
      gate: 'pr',
      transition: { on_complete: null },
    }],
  },
};

let testDir: string;

function setup(protocol: keyof typeof PROTOCOLS, overrides: Partial<ProjectState>): ProjectState {
  const protocolDir = path.join(testDir, 'codev', 'protocols', protocol);
  fs.mkdirSync(protocolDir, { recursive: true });
  fs.writeFileSync(path.join(protocolDir, 'protocol.json'), JSON.stringify(PROTOCOLS[protocol]));
  if (protocol === 'once-proto') {
    // As BUGFIX's pr.md does: the builder runs the commands porch renders, so porch can count them (#2241).
    fs.mkdirSync(path.join(protocolDir, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(protocolDir, 'prompts', 'pr.md'), 'Run, each in the background:\n\n{{consult_commands}}\n');
  }
  const state: ProjectState = {
    id: '2049',
    title: 'reviewer-count',
    protocol,
    phase: protocol === 'verify-proto' ? 'review' : 'pr',
    plan_phases: [],
    current_plan_phase: null,
    gates: { pr: { status: 'pending' as const } },
    iteration: 1,
    build_complete: protocol === 'verify-proto',
    history: [],
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
  const statusPath = getStatusPath(testDir, state.id, state.title);
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  writeState(statusPath, state);
  return state;
}

function writeReviews(state: ProjectState, reviews: Record<string, string>): void {
  const projectDir = getProjectDir(testDir, state.id, state.title);
  fs.mkdirSync(projectDir, { recursive: true });
  for (const [model, content] of Object.entries(reviews)) {
    fs.writeFileSync(path.join(projectDir, `${state.id}-${state.phase}-iter${state.iteration}-${model}.txt`), content);
  }
}

function gateRecord(state: ProjectState) {
  return readState(getStatusPath(testDir, state.id, state.title)).gates.pr;
}

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(tmpdir(), 'porch-2049-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(testDir, { recursive: true, force: true });
});

describe('a gate porch requests after its own review (build_verify)', () => {
  it('names the count at the phase, on the gate record, and in the gate notice', async () => {
    const state = setup('verify-proto', {});
    writeReviews(state, { gemini: _agySkipContent(FAILED), codex: APPROVE, claude: APPROVE });

    const res = await next(testDir, '2049');

    expect(res.status).toBe('gate_pending');
    const description = res.tasks![0].description;
    expect(description).toContain(`All reviewers that ran approved. ${COUNT}.`);
    expect(description).toContain(`gemini: SKIPPED (${FAILED})`);
    expect(description).toContain(`afx send architect "Project 2049: pr ready for approval — ${COUNT}"`);
    expect(gateRecord(state)?.reviewers).toBe(COUNT);
  });

  it('keeps the count in the notice when porch next is asked again at the gate', async () => {
    const state = setup('verify-proto', {});
    writeReviews(state, { gemini: _agySkipContent(FAILED), codex: APPROVE, claude: APPROVE });
    await next(testDir, '2049');

    const again = await next(testDir, '2049');

    expect(again.status).toBe('gate_pending');
    expect(again.tasks![0].description).toContain(`ready for approval — ${COUNT}"`);
  });

  it('says all three ran when none skipped', async () => {
    const state = setup('verify-proto', {});
    writeReviews(state, { gemini: APPROVE, codex: APPROVE, claude: APPROVE });

    const res = await next(testDir, '2049');

    expect(res.tasks![0].description).toContain('All reviewers approved! 3 of 3 reviewers ran.');
    expect(gateRecord(state)?.reviewers).toBe('3 of 3 reviewers ran');
  });
});

describe('a gate `porch done` requests after a builder-run review (once phase)', () => {
  it('records the count, counting a lane with no review on file as skipped', async () => {
    const state = setup('once-proto', {});
    writeReviews(state, { gemini: _agySkipContent(FAILED), codex: APPROVE });

    await done(testDir, '2049');

    expect(gateRecord(state)?.reviewers).toBe(
      `1 of 3 reviewers ran; gemini skipped: ${FAILED}; claude skipped: no review on file`,
    );
    const printed = vi.mocked(console.log).mock.calls.map((c) => String(c[0])).join('\n');
    expect(printed).toContain('afx send architect "Project 2049: pr ready for approval — 1 of 3 reviewers ran;');
  });

  it('refreshes the count when done is run again after the reviews land', async () => {
    const state = setup('once-proto', {});
    await done(testDir, '2049');
    expect(gateRecord(state)?.reviewers).toMatch(/^0 of 3 reviewers ran/);

    writeReviews(state, { gemini: _agySkipContent(FAILED), codex: APPROVE, claude: APPROVE });
    await done(testDir, '2049');

    expect(gateRecord(state)?.reviewers).toBe(COUNT);
  });

  it("reads each lane's latest iteration", async () => {
    const state = setup('once-proto', {});
    writeReviews(state, { gemini: _agySkipContent(FAILED), codex: APPROVE, claude: APPROVE });
    writeReviews({ ...state, iteration: 2 }, { gemini: APPROVE });

    await done(testDir, '2049');

    expect(gateRecord(state)?.reviewers).toBe('3 of 3 reviewers ran');
  });
});

describe('the notice is safe to paste into a shell', () => {
  it('drops backticks, dollars and backslashes, and turns double quotes single', () => {
    const notice = gateNoticeCommand('2049', 'pr', 'gemini skipped: run `agy` once; $HOME "x" a\\b');
    expect(notice).toBe(`afx send architect "Project 2049: pr ready for approval — gemini skipped: run agy once; HOME 'x' ab"`);
  });
});

describe('parseLaneSkip', () => {
  it("reads only the artifact's own header, never review prose that quotes the field", () => {
    expect(parseLaneSkip(APPROVE + '\n\nLANE_SKIPPED: quoted in a review\n')).toBeNull();
    expect(parseLaneSkip(`---\nVERDICT: APPROVE\n---\nLANE_SKIPPED: after the header\n`)).toBeNull();
    expect(parseLaneSkip(_agySkipContent(FAILED))).toBe(FAILED);
  });
});
