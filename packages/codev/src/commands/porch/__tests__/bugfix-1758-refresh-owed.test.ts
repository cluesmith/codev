/**
 * Issue #1758 — a context-refresh boundary was consumed by the `porch next` that
 * followed it, whether or not the refresh ever ran.
 *
 * Seen at plan-phase boundaries: porch offered the refresh task, the builder ran
 * `porch next` again before acting on it, and got the next build task. The offer
 * and the "done" were one recorded fact, and the next normal-path call stamped
 * `acknowledged_at`, so `porch status` showed a tick for a refresh that never
 * happened.
 *
 * Three recorded facts now: offered (`offered_at`), done (`acknowledged_at`, set
 * only on the receipt `afx self-refresh` leaves when it clears), and skipped
 * (`skipped_at` + `skip_reason`, set by `porch skip-refresh`). An offered boundary
 * is served again until it is one of the other two.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { next } from '../next.js';
import { skipRefresh, status } from '../index.js';
import { CHALLENGE_FILE_NAME } from '../../../agent-farm/commands/reset/constants.js';
import type { ProjectState } from '../types.js';
import {
  baseState as makeBaseState,
  isRefreshTask,
  readState as readStateAt,
  spirLike,
  writeApprovingReviews as writeApprovingReviewsAt,
  writePlan as writePlanAt,
  writeProtocol as writeProtocolAt,
  writeState as writeStateAt,
} from './helpers/spec-1470-fixture.js';

vi.mock('../../../lib/config.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../lib/config.js')>();
  return {
    ...original,
    loadConfig: (_workspaceRoot: string) => ({
      porch: { consultation: { models: ['codex', 'claude'] } },
    }),
  };
});

vi.mock('../../../lib/github.js', () => ({
  fetchIssue: vi.fn().mockResolvedValue(null),
}));

let root: string;
const writeState = (state: ProjectState) => writeStateAt(root, state);
const readState = () => readStateAt(root);
const receiptPath = () => path.join(root, CHALLENGE_FILE_NAME);

/** What `afx self-refresh` leaves as it clears: its challenge, consumed. */
function writeReceipt(fields: Record<string, unknown>): void {
  fs.writeFileSync(receiptPath(), JSON.stringify({ nonce: 'n', issuedAt: Date.now(), ...fields }));
}

/** Silence porch's console output for commands that print (skip-refresh, status). */
function captureLog(): string[] {
  const logged: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.join(' '));
  });
  return logged;
}

/** A project finishing plan phase 1 of 2, its reviews in: the next call advances. */
function atPlanPhaseAdvance(): void {
  writeProtocolAt(root, spirLike());
  writePlanAt(root, ['phase_1_a', 'phase_2_b']);
  writeState(
    makeBaseState({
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
  writeApprovingReviewsAt(root, 'phase_1_a', 1);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), 'porch-1758-'));
  fs.mkdirSync(path.join(root, 'codev'), { recursive: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('#1758: an offered refresh is not consumed by the next porch next', () => {
  it('serves the refresh task again when the builder re-runs porch next without refreshing', async () => {
    atPlanPhaseAdvance();

    const offered = await next(root, '9001');
    expect(isRefreshTask(offered)).toBe(true);
    expect(offered.tasks?.[0].description).toContain('plan-phase:phase_2_b');

    // The builder runs porch next again without having run the refresh.
    const rerun = await next(root, '9001');
    expect(isRefreshTask(rerun)).toBe(true);
    expect(rerun.tasks?.[0].description).toContain('plan-phase:phase_2_b');

    // And the record does not claim it happened.
    const record = readState().context_refreshes?.[0];
    expect(record?.boundary).toBe('plan-phase:phase_2_b');
    expect(record?.acknowledged_at).toBeUndefined();
  });

  it('makes no transition behind an owed refresh, even with the next phase ready', async () => {
    // Owed at plan phase 2, and phase 2's build and reviews are in: without the
    // owed check first, porch would advance to review and offer a second
    // boundary behind the first.
    atPlanPhaseAdvance();
    await next(root, '9001');
    const owed = readState();
    owed.build_complete = true;
    writeState(owed);
    writeApprovingReviewsAt(root, 'phase_2_b', 1);

    const response = await next(root, '9001');

    expect(isRefreshTask(response)).toBe(true);
    expect(response.tasks?.[0].description).toContain('plan-phase:phase_2_b');
    const after = readState();
    expect(after.current_plan_phase).toBe('phase_2_b');
    expect(after.context_refreshes).toHaveLength(1);
  });
});

describe('#1758: done is the receipt afx self-refresh leaves as it clears', () => {
  it('records the boundary done from the receipt, returns the work, and never serves it again', async () => {
    atPlanPhaseAdvance();
    await next(root, '9001');
    writeReceipt({ boundary: 'plan-phase:phase_2_b', consumedAt: Date.now() });

    const back = await next(root, '9001');
    expect(isRefreshTask(back)).toBe(false);
    const record = readState().context_refreshes?.[0];
    expect(record?.acknowledged_at).toBeTruthy();
    expect(record?.skipped_at).toBeUndefined();

    expect(isRefreshTask(await next(root, '9001'))).toBe(false);
  });

  // One test per reason porch cannot read the receipt as done: each leaves the
  // boundary owed, and the served task says which.
  const unreadable: Array<{ name: string; arrange: () => void; why: RegExp }> = [
    {
      name: 'missing (never run, removed by hand, or an older afx deleted it)',
      arrange: () => {},
      why: /no refresh receipt at .*an `afx` older than this porch/s,
    },
    {
      name: 'for another boundary',
      arrange: () => writeReceipt({ boundary: 'enter:implement', consumedAt: Date.now() }),
      why: /is for `enter:implement`, not `plan-phase:phase_2_b`/,
    },
    {
      name: 'run without --boundary',
      arrange: () => writeReceipt({ consumedAt: Date.now() }),
      why: /is for no boundary/,
    },
    {
      name: 'begun but not cleared (not consumed)',
      arrange: () => writeReceipt({ boundary: 'plan-phase:phase_2_b' }),
      why: /begun but did not reach its clear/,
    },
    {
      name: 'consumed before this boundary was offered',
      arrange: () => writeReceipt({ boundary: 'plan-phase:phase_2_b', consumedAt: Date.parse('2020-01-01T00:00:00Z') }),
      why: /consumed before this boundary was offered/,
    },
    {
      name: 'not valid JSON',
      arrange: () => fs.writeFileSync(receiptPath(), '{ not json'),
      why: /is not valid JSON/,
    },
    {
      name: 'unreadable (a directory where the file should be)',
      arrange: () => fs.mkdirSync(receiptPath()),
      why: /could not be read/,
    },
  ];

  for (const c of unreadable) {
    it(`keeps the boundary owed when the receipt is ${c.name}, and says why`, async () => {
      atPlanPhaseAdvance();
      await next(root, '9001');
      c.arrange();

      const response = await next(root, '9001');

      expect(isRefreshTask(response)).toBe(true);
      const description = response.tasks?.[0].description ?? '';
      expect(description).toMatch(/This refresh is still owed\./);
      expect(description).toMatch(c.why);
      // What to run if the refresh DID happen: the skip, reason written.
      expect(description).toContain(
        'porch skip-refresh 9001 --reason "refreshed at plan-phase:phase_2_b; porch could not read the receipt"',
      );
      expect(readState().context_refreshes?.[0].acknowledged_at).toBeUndefined();
    });
  }
});

describe('#1758: skipped, on the record', () => {
  it('records skipped with the reason; porch next moves on and never serves it again', async () => {
    atPlanPhaseAdvance();
    await next(root, '9001');
    captureLog();

    await skipRefresh(root, '9001', 'harness codex has no in-session clear');

    const record = readState().context_refreshes?.[0];
    expect(record?.skipped_at).toBeTruthy();
    expect(record?.skip_reason).toBe('harness codex has no in-session clear');
    expect(record?.acknowledged_at).toBeUndefined();
    expect(isRefreshTask(await next(root, '9001'))).toBe(false);
  });

  it('refuses an empty reason and writes nothing', async () => {
    atPlanPhaseAdvance();
    await next(root, '9001');
    const before = fs.readFileSync(path.join(root, 'codev/projects/9001-refresh-fixture/status.yaml'), 'utf-8');

    await expect(skipRefresh(root, '9001', '   ')).rejects.toThrow(/reason is empty/);
    expect(fs.readFileSync(path.join(root, 'codev/projects/9001-refresh-fixture/status.yaml'), 'utf-8')).toBe(before);
  });

  it('refuses when no refresh is owed, and writes nothing', async () => {
    atPlanPhaseAdvance();
    const before = fs.readFileSync(path.join(root, 'codev/projects/9001-refresh-fixture/status.yaml'), 'utf-8');

    await expect(skipRefresh(root, '9001', 'no reason to')).rejects.toThrow(/no context refresh is owed/);
    expect(fs.readFileSync(path.join(root, 'codev/projects/9001-refresh-fixture/status.yaml'), 'utf-8')).toBe(before);
  });

  it('does not re-offer a skipped boundary when a #1408-style reset re-walks the advance', async () => {
    atPlanPhaseAdvance();
    await next(root, '9001');
    captureLog();
    await skipRefresh(root, '9001', 'architect said pass over this one');

    // Re-walk the same advance: phase 1 in progress again, its reviews in.
    const reset = readState();
    reset.plan_phases = reset.plan_phases.map(p => ({ ...p, status: p.id === 'phase_1_a' ? 'in_progress' as const : 'pending' as const }));
    reset.current_plan_phase = 'phase_1_a';
    reset.build_complete = true;
    reset.iteration = 1;
    writeState(reset);

    const response = await next(root, '9001');

    expect(isRefreshTask(response)).toBe(false);
    expect(readState().context_refreshes).toHaveLength(1);
  });
});

describe('#1758: the refresh task says what skip is for', () => {
  it('names the skip with the project id, its two uses, and the no-clear harness case', async () => {
    atPlanPhaseAdvance();
    const response = await next(root, '9001');
    const description = response.tasks?.[0].description ?? '';

    expect(description).toMatch(/Every `porch next` serves this task again until the refresh is done or skipped/);
    expect(description).toMatch(/Skip only a refresh that cannot be done .* or one the\s+architect told you to pass over/s);
    expect(description).toContain('porch skip-refresh 9001 --reason "<why>"');
    expect(description).toContain('porch skip-refresh 9001 --reason "harness has no in-session clear"');
    // A first offer has nothing to explain.
    expect(description).not.toMatch(/still owed/);
    // The old promise is gone.
    expect(description).not.toMatch(/will NOT fire again/);
  });
});

describe('#1758: porch status shows done, skipped and owed apart', () => {
  it('shows an offered-but-not-run refresh as owed, never with a tick', async () => {
    atPlanPhaseAdvance();
    await next(root, '9001');
    await next(root, '9001'); // the issue's re-run
    const logged = captureLog();

    await status(root, '9001');

    const line = logged.find(l => l.includes('plan-phase:phase_2_b') && l.includes('offered')) ?? '';
    expect(line).toMatch(/owed/);
    expect(line).not.toMatch(/✓/);
  });

  it('shows a skipped refresh with its reason, never as done', async () => {
    atPlanPhaseAdvance();
    await next(root, '9001');
    const logged = captureLog();
    await skipRefresh(root, '9001', 'harness codex has no in-session clear');

    await status(root, '9001');

    const line = logged.find(l => l.includes('plan-phase:phase_2_b') && l.includes('offered')) ?? '';
    expect(line).toMatch(/⊘/);
    expect(line).toMatch(/skipped: harness codex has no in-session clear/);
    expect(line).not.toMatch(/✓/);
  });
});
