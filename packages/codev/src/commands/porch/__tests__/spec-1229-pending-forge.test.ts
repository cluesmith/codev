/**
 * Spec 1229, plan phase 3 (S4, S5, test scenarios 6 and 7) — `porch pending` and `porch status`
 * read the gate's PR state from the forge.
 *
 * `porch pending`: a gate that survives the file-only filter and is tied to a PR is hidden when
 * the forge says its PR ended it (contract 2), counted under its own reason; a failed read keeps
 * it listed with the reason; each distinct PR is read once, bounded per read and in total.
 * `porch status`: one read, the same rule, the stranded line, and the `--json` fields.
 *
 * The forge is never touched: answers are injected through `setPrStateReaderForTests`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  pending,
  status,
  PENDING_FORGE_CONCURRENCY,
  PENDING_FORGE_DEADLINE_MS,
  PR_READ_TIMEOUT_MS,
} from '../index.js';
import { writeState } from '../state.js';
import type { ProjectState } from '../types.js';
import { readPrState, setPrStateReaderForTests } from '../../../lib/pr-state-read.js';
import type { PrState } from '../../../lib/pr-state.js';

const MERGED_AT = '2026-06-01T12:00:00Z';
const AFTER_MERGE = '2026-06-01T12:01:00Z';
const FOUR_MIN_BEFORE = '2026-06-01T11:56:00Z';
const TEN_MIN_BEFORE = '2026-06-01T11:50:00Z';

/** SPIR's shape: the `pr` gate on review, `verify-approval` on verify. */
const SPIR_LIKE = {
  name: 'spirlike',
  version: '1.0.0',
  phases: [
    { id: 'specify', name: 'Specify', type: 'build_verify', gate: 'spec-approval', next: 'implement' },
    { id: 'implement', name: 'Implement', type: 'build_verify', next: 'review' },
    { id: 'review', name: 'Review', type: 'build_verify', gate: 'pr', next: 'verify' },
    { id: 'verify', name: 'Verify', type: 'once', gate: 'verify-approval', next: null },
  ],
};

/** BUGFIX's shape: the `pr` gate on the last phase. */
const BUGFIX_LIKE = {
  name: 'bugfixlike',
  version: '1.0.0',
  phases: [
    { id: 'fix', name: 'Fix', type: 'once', next: 'pr' },
    { id: 'pr', name: 'PR', type: 'once', gate: 'pr', next: null },
  ],
};

function writeProtocol(root: string, protocol: { name: string }): void {
  const dir = path.join(root, 'codev', 'protocols', protocol.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'protocol.json'), JSON.stringify(protocol));
}

function makeState(overrides: Partial<ProjectState> & Pick<ProjectState, 'id'>): ProjectState {
  return {
    title: `t${overrides.id}`,
    protocol: 'spirlike',
    phase: 'review',
    plan_phases: [],
    current_plan_phase: null,
    gates: {},
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: '2026-05-01T00:00:00Z',
    updated_at: '2026-05-01T00:00:00Z',
    ...overrides,
  };
}

function writeProject(root: string, state: ProjectState): void {
  const dir = path.join(root, 'codev', 'projects', `${state.id}-${state.title}`);
  fs.mkdirSync(dir, { recursive: true });
  writeState(path.join(dir, 'status.yaml'), state);
}

function prEntry(n: number): NonNullable<ProjectState['pr_history']>[number] {
  return { phase: 'review', pr_number: n, branch: `builder/spir-${n}`, created_at: '2026-05-20T00:00:00Z' };
}

/** A pending, requested gate, optionally tied to a PR. */
function asked(requestedAt: string, pr?: number): ProjectState['gates'][string] {
  return { status: 'pending', requested_at: requestedAt, ...(pr === undefined ? {} : { pr }) };
}

/** A reader answering from a table, recording every PR it is asked about. */
function tableReader(table: Record<number, PrState>): { calls: number[] } {
  const calls: number[] = [];
  setPrStateReaderForTests(async (n) => {
    calls.push(n);
    const answer = table[n];
    if (!answer) throw new Error(`no fixture answer for PR #${n}`);
    return answer;
  });
  return { calls };
}

const OPEN: PrState = { state: 'open' };
const MERGED: PrState = { state: 'merged', mergedAt: MERGED_AT };
const CLOSED: PrState = { state: 'closed' };
const RATE_LIMITED: PrState = { state: 'not checked', reason: 'rate-limited' };

let root: string;
let logSpy: ReturnType<typeof vi.spyOn>;
const output = (): string => logSpy.mock.calls.map((c) => String(c[0] ?? '')).join('\n');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), 'spec-1229-pending-forge-'));
  writeProtocol(root, SPIR_LIKE);
  writeProtocol(root, BUGFIX_LIKE);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  setPrStateReaderForTests(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('porch pending reads the gate\'s PR (S4)', () => {
  it('three gates (open, merged, unreadable): one listed, one hidden and counted, one listed with the note', async () => {
    writeProject(root, makeState({ id: '11', gates: { pr: asked(AFTER_MERGE, 11) } }));
    writeProject(root, makeState({ id: '12', gates: { pr: asked(AFTER_MERGE, 12) } }));
    writeProject(root, makeState({ id: '13', gates: { pr: asked(AFTER_MERGE, 13) } }));
    tableReader({ 11: OPEN, 12: MERGED, 13: RATE_LIMITED });

    await pending(root);
    const out = output();
    expect(out).toContain('2 gates pending approval');
    expect(out).toContain('porch approve 11 pr');
    expect(out).toContain('PR #11 open');
    expect(out).not.toContain('porch approve 12 pr');
    expect(out).toContain('porch approve 13 pr');
    expect(out).toContain('PR #13 — PR state not checked: rate-limited');
    expect(out).toContain('(1 stale pending record hidden: 1 on merged or closed PRs; porch pending --all shows them)');
  });

  it('--all lists all three, as filed, with no forge read', async () => {
    writeProject(root, makeState({ id: '11', gates: { pr: asked(AFTER_MERGE, 11) } }));
    writeProject(root, makeState({ id: '12', gates: { pr: asked(AFTER_MERGE, 12) } }));
    writeProject(root, makeState({ id: '13', gates: { pr: asked(AFTER_MERGE, 13) } }));
    const { calls } = tableReader({ 11: OPEN, 12: MERGED, 13: RATE_LIMITED });

    await pending(root, { all: true });
    const out = output();
    expect(out).toContain('3 gates pending approval');
    for (const id of ['11', '12', '13']) expect(out).toContain(`porch approve ${id} pr`);
    expect(out).toContain('PR #12 (state not read: --all lists records as filed)');
    expect(out).not.toContain('stale pending record');
    expect(calls).toEqual([]);
  });

  it('reads each distinct PR once: two gates on one PR cost one call', async () => {
    writeProject(root, makeState({ id: '21', gates: { pr: asked(AFTER_MERGE, 50) } }));
    writeProject(root, makeState({ id: '22', phase: 'verify', gates: { 'verify-approval': asked(AFTER_MERGE, 50) } }));
    const { calls } = tableReader({ 50: OPEN });

    await pending(root);
    expect(calls).toEqual([50]);
    expect(output()).toContain('2 gates pending approval');
  });

  it('gates the file filter already hid cost no call, and are counted under their own reason', async () => {
    writeProject(root, makeState({ id: '31', phase: 'verified', gates: { pr: asked(AFTER_MERGE, 60) } }));
    writeProject(root, makeState({ id: '32', phase: 'review', gates: { 'spec-approval': asked(AFTER_MERGE, 61) } }));
    writeProject(root, makeState({ id: '33', gates: { pr: asked(AFTER_MERGE, 62) } }));
    const { calls } = tableReader({ 62: CLOSED });

    await pending(root);
    expect(calls).toEqual([62]);
    const out = output();
    expect(out).toContain('No gates pending approval.');
    expect(out).toContain(
      '(3 stale pending records hidden: 2 on finished or advanced projects, 1 on merged or closed PRs; porch pending --all shows them)',
    );
  });

  it('a closed PR ends any gate, not only `pr`', async () => {
    writeProject(root, makeState({ id: '41', phase: 'verify', gates: { 'verify-approval': asked(AFTER_MERGE, 70) } }));
    tableReader({ 70: CLOSED });

    await pending(root);
    expect(output()).toContain('1 on merged or closed PRs');
    expect(output()).not.toContain('porch approve 41');
  });

  it('a read that throws is listed as not checked, never hidden', async () => {
    writeProject(root, makeState({ id: '42', gates: { pr: asked(AFTER_MERGE, 71) } }));
    setPrStateReaderForTests(async () => {
      throw new Error('gh: connection refused\nmore detail');
    });

    await pending(root);
    expect(output()).toContain('PR #71 — PR state not checked: unavailable: gh: connection refused');
    expect(output()).toContain('porch approve 42 pr');
  });
});

describe('porch pending: legacy records (S5, test 7)', () => {
  it('a legacy verify-approval with no `pr` field is listed with no forge read', async () => {
    writeProject(root, makeState({ id: '51', phase: 'verify', pr_history: [prEntry(80)], gates: { 'verify-approval': asked(AFTER_MERGE) } }));
    const { calls } = tableReader({ 80: MERGED });

    await pending(root);
    expect(calls).toEqual([]);
    expect(output()).toContain('porch approve 51 verify-approval');
  });

  it('verify-approval tied to a merged PR: requested after or 4 minutes before the merge is listed; 10 minutes before is hidden', async () => {
    writeProject(root, makeState({ id: '52', phase: 'verify', gates: { 'verify-approval': asked(AFTER_MERGE, 81) } }));
    writeProject(root, makeState({ id: '53', phase: 'verify', gates: { 'verify-approval': asked(FOUR_MIN_BEFORE, 81) } }));
    writeProject(root, makeState({ id: '54', phase: 'verify', gates: { 'verify-approval': asked(TEN_MIN_BEFORE, 81) } }));
    const { calls } = tableReader({ 81: MERGED });

    await pending(root);
    const out = output();
    expect(calls).toEqual([81]);
    expect(out).toContain('porch approve 52 verify-approval');
    expect(out).toContain('porch approve 53 verify-approval');
    expect(out).not.toContain('porch approve 54 verify-approval');
    expect(out).toContain(`PR #81 merged ${MERGED_AT}`);
    expect(out).toContain('1 on merged or closed PRs');
  });

  it('a legacy `pr` gate is tied to the last pr_history entry', async () => {
    writeProject(root, makeState({ id: '55', pr_history: [prEntry(82), prEntry(83)], gates: { pr: asked(AFTER_MERGE) } }));
    const { calls } = tableReader({ 83: MERGED });

    await pending(root);
    expect(calls).toEqual([83]);
    expect(output()).toContain('No gates pending approval.');
  });

  it('a legacy `pr` gate with no PR anywhere is listed with the repair note, and reads nothing', async () => {
    writeProject(root, makeState({ id: '56', protocol: 'bugfixlike', phase: 'pr', gates: { pr: asked(AFTER_MERGE) } }));
    const { calls } = tableReader({});

    await pending(root);
    expect(calls).toEqual([]);
    expect(output()).toContain('(no PR on record; porch repair checks it)');
    expect(output()).toContain('porch approve 56 pr');
  });
});

describe('porch pending: bounds', () => {
  it('a reader that hangs is cut at the per-read bound and listed as timed out', async () => {
    vi.useFakeTimers();
    writeProject(root, makeState({ id: '61', gates: { pr: asked(AFTER_MERGE, 90) } }));
    setPrStateReaderForTests(() => new Promise<PrState>(() => {}));

    const run = pending(root);
    await vi.advanceTimersByTimeAsync(PR_READ_TIMEOUT_MS + 1_000);
    await run;
    expect(output()).toContain(`PR #90 — PR state not checked: timed out after ${PR_READ_TIMEOUT_MS / 1000}s`);
    expect(output()).toContain('porch approve 61 pr');
  });

  it('more PRs than the deadline allows: the rest are not checked, and the pass ends within the deadline plus one bound', async () => {
    vi.useFakeTimers();
    const readMs = PR_READ_TIMEOUT_MS - 1_000;
    const prCount = 20;
    for (let i = 0; i < prCount; i++) {
      writeProject(root, makeState({ id: String(100 + i), gates: { pr: asked(AFTER_MERGE, 200 + i) } }));
    }
    const calls: number[] = [];
    setPrStateReaderForTests((n) => {
      calls.push(n);
      return new Promise<PrState>((resolve) => setTimeout(() => resolve(OPEN), readMs));
    });

    const startedAt = Date.now();
    let finishedAt: number | null = null;
    const run = pending(root).then(() => {
      finishedAt = Date.now();
    });
    await vi.advanceTimersByTimeAsync(PENDING_FORGE_DEADLINE_MS + PR_READ_TIMEOUT_MS + 1_000);
    await run;

    // Rounds of four start at 0, 9, 18 and 27 seconds; none starts at 36, past the deadline.
    const rounds = Math.ceil(PENDING_FORGE_DEADLINE_MS / readMs);
    expect(calls.length).toBe(rounds * PENDING_FORGE_CONCURRENCY);
    expect(finishedAt).not.toBeNull();
    expect((finishedAt as unknown as number) - startedAt).toBeLessThanOrEqual(PENDING_FORGE_DEADLINE_MS + PR_READ_TIMEOUT_MS + 1_000);
    const out = output();
    expect(out).toContain(`${prCount} gates pending approval`);
    const timedOut = out.match(/PR state not checked: timed out: the 30s forge pass ended before this read/g) ?? [];
    expect(timedOut.length).toBe(prCount - calls.length);
  });
});

describe('readPrState under an injected reader', () => {
  it('turns a rejection into a not-checked state with the first line of the reason', async () => {
    setPrStateReaderForTests(async () => {
      throw new Error('\nboom\nsecond line');
    });
    await expect(readPrState(1, { workspaceRoot: root, cwd: root, timeoutMs: 1_000 })).resolves.toEqual({
      state: 'not checked',
      reason: 'unavailable: boom',
    });
  });
});

describe('porch status reads the gate\'s PR', () => {
  it('a stranded project shows the stranded line and no waiting gate', async () => {
    writeProject(root, makeState({
      id: '71', protocol: 'bugfixlike', phase: 'pr', pr_history: [prEntry(300)],
      gates: { pr: { status: 'approved', requested_at: TEN_MIN_BEFORE, approved_at: FOUR_MIN_BEFORE, pr: 300 } },
    }));
    const { calls } = tableReader({ 300: MERGED });

    await status(root, '71');
    const out = output();
    expect(calls).toEqual([300]);
    expect(out).toContain(`PR #300 merged ${MERGED_AT} on the forge — this file stops before the merge; porch repair lists its repair`);
    expect(out).not.toContain('WAITING FOR HUMAN APPROVAL');
    expect(out).toContain("porch repair lists this file's repair");
  });

  it('a stranded project whose pr gate is still pending: not waiting, and the stranded line', async () => {
    writeProject(root, makeState({
      id: '72', protocol: 'bugfixlike', phase: 'pr', pr_history: [prEntry(301)],
      gates: { pr: asked(TEN_MIN_BEFORE, 301) },
    }));
    tableReader({ 301: MERGED });

    await status(root, '72');
    const out = output();
    expect(out).toContain(`Gate pr is not waiting: PR #301 merged ${MERGED_AT}`);
    expect(out).toContain('this file stops before the merge; porch repair lists its repair');
    expect(out).not.toContain('WAITING FOR HUMAN APPROVAL');
  });

  it('a gate on a closed PR shows `PR #N closed` and is not waiting', async () => {
    writeProject(root, makeState({ id: '73', pr_history: [prEntry(302)], gates: { pr: asked(AFTER_MERGE, 302) } }));
    tableReader({ 302: CLOSED });

    await status(root, '73');
    const out = output();
    expect(out).toContain('Gate pr is not waiting: PR #302 closed');
    expect(out).not.toContain('WAITING FOR HUMAN APPROVAL');
    expect(out).not.toContain('stops before the merge');
  });

  it('a failed read keeps the gate waiting, with the note', async () => {
    writeProject(root, makeState({ id: '74', pr_history: [prEntry(303)], gates: { pr: asked(AFTER_MERGE, 303) } }));
    tableReader({ 303: { state: 'not checked', reason: 'unavailable: gh not authenticated' } });

    await status(root, '74');
    const out = output();
    expect(out).toContain('WAITING FOR HUMAN APPROVAL');
    expect(out).toContain('PR #303 — PR state not checked: unavailable: gh not authenticated');
  });

  it('an open PR keeps the gate waiting and names the PR', async () => {
    writeProject(root, makeState({ id: '75', pr_history: [prEntry(304)], gates: { pr: asked(AFTER_MERGE, 304) } }));
    tableReader({ 304: OPEN });

    await status(root, '75');
    expect(output()).toContain('WAITING FOR HUMAN APPROVAL');
    expect(output()).toContain('PR #304 open');
  });

  it('a legacy post-merge verify-approval stays waiting, and the file is named stranded', async () => {
    writeProject(root, makeState({
      id: '76', phase: 'verify', pr_history: [prEntry(305)],
      gates: { pr: { status: 'approved', requested_at: TEN_MIN_BEFORE, approved_at: TEN_MIN_BEFORE }, 'verify-approval': asked(AFTER_MERGE) },
    }));
    const { calls } = tableReader({ 305: MERGED });

    await status(root, '76');
    const out = output();
    expect(calls).toEqual([305]);
    expect(out).toContain('WAITING FOR HUMAN APPROVAL');
    expect(out).toContain('this file stops before the merge');
    expect(out).toContain('Wait for human to approve the gate.');
    expect(out).not.toContain('Nothing here waits on a human');
  });

  it('a checkpoint PR merged before the file reached its merge phase is not called stranded', async () => {
    writeProject(root, makeState({ id: '77', phase: 'implement', pr_history: [{ ...prEntry(306), phase: 'implement' }] }));
    tableReader({ 306: MERGED });

    await status(root, '77');
    const out = output();
    expect(out).toContain(`PR #306 merged ${MERGED_AT}`);
    expect(out).not.toContain('stops before the merge');
  });

  it('no PR on record, or a terminal file, costs no read', async () => {
    writeProject(root, makeState({ id: '78', phase: 'specify', gates: { 'spec-approval': asked(AFTER_MERGE) } }));
    writeProject(root, makeState({ id: '79', phase: 'verified', pr_history: [prEntry(307)], gates: { pr: asked(AFTER_MERGE, 307) } }));
    const { calls } = tableReader({});

    await status(root, '78');
    await status(root, '79');
    expect(calls).toEqual([]);
    expect(output()).not.toContain('PR state not checked');
  });
});

describe('porch status --json carries the gate\'s PR', () => {
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });
  const json = (): Record<string, unknown> => {
    const writes = stdoutSpy.mock.calls.map((c) => String(c[0])).filter((s) => s.trim().length > 0);
    return JSON.parse(writes[writes.length - 1]);
  };

  it.each([
    ['merged', MERGED, { gate_pr_state: 'merged', gate_waiting: false }],
    ['closed', CLOSED, { gate_pr_state: 'closed', gate_waiting: false }],
    ['open', OPEN, { gate_pr_state: 'open', gate_waiting: true }],
    ['unreadable', RATE_LIMITED, { gate_pr_state: 'not checked', gate_pr_reason: 'rate-limited', gate_waiting: true }],
  ])('%s', async (_name, answer, expected) => {
    writeProject(root, makeState({ id: '81', pr_history: [prEntry(400)], gates: { pr: asked(AFTER_MERGE, 400) } }));
    tableReader({ 400: answer });

    await status(root, '81', undefined, { json: true });
    const out = json();
    expect(out).toMatchObject({ gate: 'pr', gate_status: 'pending', gate_pr: 400, ...expected });
    if (answer.state !== 'not checked') expect(out).not.toHaveProperty('gate_pr_reason');
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('a phase with no gate: gate_pr and gate_pr_state null, gate_waiting null', async () => {
    writeProject(root, makeState({ id: '82', phase: 'implement' }));
    tableReader({});

    await status(root, '82', undefined, { json: true });
    expect(json()).toMatchObject({ gate: null, gate_pr: null, gate_pr_state: null, gate_waiting: null });
  });

  it('a gate not yet requested is not waiting', async () => {
    writeProject(root, makeState({ id: '83', phase: 'specify', gates: { 'spec-approval': { status: 'pending' } } }));
    tableReader({});

    await status(root, '83', undefined, { json: true });
    expect(json()).toMatchObject({ gate: 'spec-approval', gate_pr: null, gate_pr_state: null, gate_waiting: false });
  });
});
