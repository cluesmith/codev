/**
 * Spec 2041 (plan phase 4, test 4a's classifier half): how Tower reads the Machine Manager's
 * readiness from its screen.
 *
 * - Recorded real screens (`fixtures/machine-manager-readiness/`; how they were recorded:
 *   `codev/evidence/2041-site-manager-readiness/README.md`) go through the
 *   production reader, `readScreenReadiness`, on the same SessionScreen mirror Tower keeps: a
 *   claude ready prompt and codex 0.167's read ready (codex's since #1858 taught its profile the
 *   capitalised status line); claude's folder-trust and first-run screens and codex's sign-in
 *   screen read not ready; codex's update dialog (at 110x32 and at Tower's 80x24) reads
 *   unreadable (`no-region-end`), never not ready.
 * - A session with no output yet (no mirror) reads not yet ready.
 * - The stub harness's own screens read as the e2e tests rely on.
 * - The watch: a ready prompt inside the grace period raises nothing; past it, a readable
 *   screen is reported not ready and an unreadable one is reported with its reason, each once
 *   per change; it keeps reading so it can still become ready; cancelled, it calls nothing.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SessionScreen } from '../../terminal/session-screen.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { CLAUDE_PROFILE, CODEX_PROFILE } from '../servers/gate-profiles.js';
import type { GateProfile } from '../servers/render-gate.js';
import {
  NOT_READY_SAMPLE_MS,
  READY_SAMPLE_MS,
  MACHINE_MANAGER_READY_GRACE_MS,
  notReadyReason,
  readScreenReadiness,
  readinessGraceMs,
  watchReadiness,
  type ReadinessReading,
} from '../servers/machine-manager.js';
import { STUB_SCREENS } from './helpers/machine-manager-stub-screens.mjs';

const FIXTURE_DIR = fileURLToPath(new URL('./fixtures/machine-manager-readiness', import.meta.url));
/** The geometry the fixtures were recorded at (`codev/evidence/2041-site-manager-readiness/capture.mjs`). */
const COLS = 110;
const ROWS = 32;

/** A stand-in for the live session: only its screen mirror is read. */
function sessionShowing(raw: string, cols = COLS, rows = ROWS): PtySession {
  const screen = new SessionScreen(cols, rows);
  screen.feed(raw);
  return { gateScreen: screen } as unknown as PtySession;
}

function profileFor(fixture: string): GateProfile {
  return fixture.startsWith('codex') ? CODEX_PROFILE : CLAUDE_PROFILE;
}

describe('Spec 2041 — readiness read from recorded real screens', () => {
  const fixtures = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.txt')).sort();

  it('every state the spec names was recorded, for both harnesses', () => {
    expect(fixtures).toEqual([
      'claude-firstrun.not-ready.txt',
      'claude-prompt.ready.txt',
      'claude-trust.not-ready.txt',
      'codex-prompt.ready.txt',
      'codex-signin.not-ready.txt',
      'codex-update-80x24.unreadable.txt',
      'codex-update.unreadable.txt',
    ]);
  });

  // codex's "Update available" dialog (`codex-update*`) is what an unwatched codex Machine Manager
  // meets when a newer codex exists. It must read unknown at Tower's own 80x24 as at 110x32,
  // never not ready; and nothing is ever typed into it (architect's ruling, phase 4).
  for (const fixture of fixtures) {
    const expected = fixture.split('.')[1] as ReadinessReading['kind'];
    // A `-<cols>x<rows>` suffix names a fixture recorded at another size.
    const size = /-(\d+)x(\d+)\./.exec(fixture);
    const [cols, rows] = size ? [Number(size[1]), Number(size[2])] : [COLS, ROWS];
    it(`${fixture} reads ${expected}`, async () => {
      const raw = readFileSync(`${FIXTURE_DIR}/${fixture}`, 'utf8');
      const reading = await readScreenReadiness(sessionShowing(raw, cols, rows), profileFor(fixture));
      expect(reading.kind).toBe(expected);
      if (reading.kind === 'unreadable') expect(reading.reason).toContain('no-region-end');
    });
  }

  it('a session that has shown nothing yet (no mirror) is not yet ready', async () => {
    const session = { gateScreen: null } as unknown as PtySession;
    expect(await readScreenReadiness(session, CLAUDE_PROFILE)).toEqual({ kind: 'not-ready', screen: null });
  });
});

describe("Spec 2041 — the stub harness's screens read as the e2e tests expect", () => {
  const expected: Record<keyof typeof STUB_SCREENS, ReadinessReading['kind']> = {
    trust: 'not-ready',
    ready: 'ready',
    unreadable: 'unreadable',
    // Spec 2104 (F1): named first-run screens; the screen each names is pinned in
    // spec-2104-first-run-screens.test.ts.
    'folder-trust': 'not-ready',
    onboarding: 'not-ready',
    'sign-in': 'not-ready',
  };
  for (const [name, kind] of Object.entries(expected)) {
    it(`${name} reads ${kind} at Tower's default 80x24`, async () => {
      const raw = STUB_SCREENS[name as keyof typeof STUB_SCREENS];
      expect((await readScreenReadiness(sessionShowing(raw, 80, 24), CLAUDE_PROFILE)).kind).toBe(kind);
    });
  }
});

describe('Spec 2041 — the readiness watch', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Run a watch over a scripted series of readings, by elapsed ms; the last applies after. */
  function scripted(script: Array<[atMs: number, reading: ReadinessReading]>) {
    const start = Date.now();
    const calls: string[] = [];
    const sample = vi.fn(async (): Promise<ReadinessReading> => {
      const elapsed = Date.now() - start;
      let current = script[0][1];
      for (const [at, reading] of script) if (elapsed >= at) current = reading;
      return current;
    });
    const watch = watchReadiness({
      graceMs: 45_000,
      sample,
      onReady: () => calls.push('ready'),
      onNotReady: () => calls.push('not-ready'),
      onUnreadable: (reason) => calls.push(`unreadable: ${reason}`),
    });
    return { calls, sample, watch };
  }

  const NOT_READY: ReadinessReading = { kind: 'not-ready', screen: null };
  const READY: ReadinessReading = { kind: 'ready' };
  const UNREADABLE: ReadinessReading = { kind: 'unreadable', reason: 'no-region-end' };

  it('reads at once, and a ready prompt ends the watch', async () => {
    vi.useFakeTimers();
    const { calls, sample } = scripted([[0, READY]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(['ready']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sample).toHaveBeenCalledTimes(1);
  });

  it('a slow boot that reaches its prompt inside the grace period raises nothing', async () => {
    vi.useFakeTimers();
    const { calls, sample } = scripted([[0, NOT_READY], [44_000, READY]]);
    await vi.advanceTimersByTimeAsync(44_500);
    expect(calls).toEqual(['ready']);
    // Read every second until then.
    expect(sample.mock.calls.length).toBeGreaterThanOrEqual(44_000 / READY_SAMPLE_MS);
  });

  it('past the grace period a readable screen that is not a prompt is reported once; it then reads every 5 s and can still become ready', async () => {
    vi.useFakeTimers();
    const { calls, sample } = scripted([[0, NOT_READY], [70_000, READY]]);
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS + 1_000);
    expect(calls).toEqual(['not-ready']);
    const atNotReady = sample.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toEqual(['not-ready']);
    expect(sample.mock.calls.length - atNotReady).toBeLessThanOrEqual(20_000 / NOT_READY_SAMPLE_MS);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual(['not-ready', 'ready']);
  });

  it('past the grace period an unreadable screen is reported with its reason, never as not ready', async () => {
    vi.useFakeTimers();
    const { calls } = scripted([[0, UNREADABLE]]);
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS + 30_000);
    expect(calls).toEqual(['unreadable: no-region-end']);
  });

  it('an unreadable screen inside the grace period, then a ready prompt, raises nothing', async () => {
    vi.useFakeTimers();
    const { calls } = scripted([[0, UNREADABLE], [10_000, READY]]);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(calls).toEqual(['ready']);
  });

  it('past the grace period each change of reading is reported once', async () => {
    vi.useFakeTimers();
    const { calls } = scripted([[0, NOT_READY], [50_000, UNREADABLE], [65_000, NOT_READY], [80_000, READY]]);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(calls).toEqual(['not-ready', 'unreadable: no-region-end', 'not-ready', 'ready']);
  });

  it('a classifier that throws is unreadable, with its message', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    watchReadiness({
      graceMs: 0,
      sample: async () => { throw new Error('torn frame'); },
      onReady: () => calls.push('ready'),
      onNotReady: () => calls.push('not-ready'),
      onUnreadable: (reason) => calls.push(reason),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["the render gate's classifier failed: torn frame"]);
  });

  it('a cancelled watch calls nothing more and stops reading', async () => {
    vi.useFakeTimers();
    const { calls, sample, watch } = scripted([[0, NOT_READY]]);
    await vi.advanceTimersByTimeAsync(2_000);
    watch.cancel();
    const read = sample.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toEqual([]);
    expect(sample.mock.calls.length).toBe(read);
  });
});

describe('Spec 2041 — the grace period and its reason', () => {
  it("is the plan's 45 s, and a test may shorten it with a whole number of ms", () => {
    expect(MACHINE_MANAGER_READY_GRACE_MS).toBe(45_000);
    expect(readinessGraceMs({})).toBe(45_000);
    expect(readinessGraceMs({ CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS: '3000' })).toBe(3_000);
    expect(() => readinessGraceMs({ CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS: 'soon' })).toThrow(/whole number/);
  });

  it('the not-ready reason names the likely cause and the remedy', () => {
    const reason = notReadyReason(45_000);
    expect(reason).toContain('has not reached its ready prompt within 45 s');
    expect(reason).toContain('folder-trust or sign-in prompt');
    expect(reason).toContain('afx manager attach');
  });
});
