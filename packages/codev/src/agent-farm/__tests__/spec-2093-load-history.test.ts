/**
 * Spec 2093 (R6, test scenario 6): Tower's load history, on a fake clock. Samples every 60 s from
 * the start; 5-minute buckets holding each bucket's peak, so a spike survives; the latest sample;
 * a ring of a day's samples; "since" from this run's first sample; a null load where the OS keeps
 * none; a failed memory read leaving a gap, never zero; and a timer that never holds Tower open.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOAD_HISTORY_CAPACITY,
  LOAD_SAMPLE_INTERVAL_MS,
  LoadHistory,
  type LoadHistorySources,
} from '../servers/load-history.js';

const GB = 1024 ** 3;
const MINUTE = 60_000;
/** A bucket boundary: 2026-12-05T10:00:00Z. */
const T0 = Date.parse('2026-12-05T10:00:00.000Z');

/** A machine whose figures the test sets, on a clock the test moves. */
function fakeMachine(extra: Partial<LoadHistorySources> = {}) {
  const machine = {
    now: T0,
    load: 2,
    available: 40 * GB,
    memoryFails: false,
    log: vi.fn<NonNullable<LoadHistorySources['log']>>(),
  };
  const sources: LoadHistorySources = {
    now: () => machine.now,
    loadReason: null,
    load: vi.fn(() => machine.load),
    cpus: () => 18,
    memoryTotal: () => 64 * GB,
    availableMemory: vi.fn(async () => {
      if (machine.memoryFails) throw new Error('sysctl failed');
      return machine.available;
    }),
    log: machine.log,
    ...extra,
  };
  return { machine, sources };
}

/** Take a sample at `at` with the given figures. */
async function sampleAt(history: LoadHistory, machine: ReturnType<typeof fakeMachine>['machine'], at: number, load: number, availableGb = 40) {
  machine.now = at;
  machine.load = load;
  machine.available = availableGb * GB;
  await history.sample();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Spec 2093 — load history', () => {
  it('before its first sample: no since, no buckets, no latest; the reference figures are there', () => {
    const { sources } = fakeMachine();
    expect(new LoadHistory(sources).report()).toEqual({
      since: null,
      bucketMinutes: 5,
      cpus: 18,
      memoryTotal: 64 * GB,
      loadReason: null,
      buckets: [],
      latest: null,
    });
  });

  it('holds each 5-minute bucket\'s peak, so a one-minute spike survives', async () => {
    const { machine, sources } = fakeMachine();
    const history = new LoadHistory(sources);
    // Bucket 10:00: loads 2, 14.1 (a spike), 3; memory in use 24, 30, 26 GB.
    await sampleAt(history, machine, T0, 2, 40);
    await sampleAt(history, machine, T0 + MINUTE, 14.1, 34);
    await sampleAt(history, machine, T0 + 2 * MINUTE, 3, 38);
    // Bucket 10:05: one sample.
    await sampleAt(history, machine, T0 + 5 * MINUTE, 1.5, 44);
    const report = history.report();
    expect(report.buckets).toEqual([
      { at: '2026-12-05T10:00:00.000Z', loadPeak: 14.1, memoryUsedPeak: 30 * GB },
      { at: '2026-12-05T10:05:00.000Z', loadPeak: 1.5, memoryUsedPeak: 20 * GB },
    ]);
  });

  it('serves the latest sample, not a bucket\'s peak', async () => {
    const { machine, sources } = fakeMachine();
    const history = new LoadHistory(sources);
    await sampleAt(history, machine, T0, 9, 40);
    await sampleAt(history, machine, T0 + MINUTE, 6.2, 23);
    expect(history.report().latest).toEqual({ at: '2026-12-05T10:01:00.000Z', load: 6.2, memoryUsed: 41 * GB });
  });

  it('keeps a ring of a day of samples, and serves only the last 24 h', async () => {
    const { machine, sources } = fakeMachine();
    const history = new LoadHistory(sources);
    const total = LOAD_HISTORY_CAPACITY + 60;
    for (let i = 0; i < total; i++) await sampleAt(history, machine, T0 + i * MINUTE, i === 0 ? 50 : 1);
    expect(LOAD_HISTORY_CAPACITY).toBe(1440);
    expect(history.size).toBe(LOAD_HISTORY_CAPACITY);
    const report = history.report();
    // The first hour's samples are gone, the 50 with them; 24 h of 5-minute buckets remain.
    expect(report.buckets).toHaveLength(LOAD_HISTORY_CAPACITY / 5);
    expect(report.buckets[0].at).toBe('2026-12-05T11:00:00.000Z');
    expect(Math.max(...report.buckets.map((b) => b.loadPeak ?? 0))).toBe(1);
    expect(report.latest?.at).toBe(new Date(T0 + (total - 1) * MINUTE).toISOString());
    // "since" stays this run's first sample.
    expect(report.since).toBe('2026-12-05T10:00:00.000Z');
  });

  it('leaves out samples older than 24 h even when the ring is not full (a machine that slept)', async () => {
    const { machine, sources } = fakeMachine();
    const history = new LoadHistory(sources);
    await sampleAt(history, machine, T0, 7);
    await sampleAt(history, machine, T0 + 30 * 60 * MINUTE, 1);
    const report = history.report();
    expect(report.buckets.map((b) => b.at)).toEqual([new Date(T0 + 30 * 60 * MINUTE).toISOString()]);
    expect(report.since).toBe('2026-12-05T10:00:00.000Z');
  });

  it('"since" is the first sample of this run: a fresh start begins again', async () => {
    const { machine, sources } = fakeMachine();
    const first = new LoadHistory(sources);
    await sampleAt(first, machine, T0, 2);
    await sampleAt(first, machine, T0 + MINUTE, 2);
    expect(first.report().since).toBe('2026-12-05T10:00:00.000Z');

    // A Tower restart: a new history, from its own first sample.
    const restarted = new LoadHistory(sources);
    expect(restarted.report().since).toBeNull();
    await sampleAt(restarted, machine, T0 + 90 * MINUTE, 2);
    expect(restarted.report().since).toBe('2026-12-05T11:30:00.000Z');
    expect(restarted.report().buckets).toHaveLength(1);
  });

  it('where the OS keeps no load average: every load is null, with the reason, and the load is never read', async () => {
    const { machine, sources } = fakeMachine({ loadReason: 'Windows keeps no load averages' });
    const history = new LoadHistory(sources);
    await sampleAt(history, machine, T0, 99, 40);
    const report = history.report();
    expect(report.loadReason).toBe('Windows keeps no load averages');
    expect(report.buckets).toEqual([{ at: '2026-12-05T10:00:00.000Z', loadPeak: null, memoryUsedPeak: 24 * GB }]);
    expect(report.latest).toMatchObject({ load: null, memoryUsed: 24 * GB });
    expect(sources.load).not.toHaveBeenCalled();
  });

  it('a failed memory read keeps the load alone: a gap, never zero, logged once until it works again', async () => {
    const { machine, sources } = fakeMachine();
    const history = new LoadHistory(sources);
    await sampleAt(history, machine, T0, 2, 40);
    machine.memoryFails = true;
    // Bucket 10:05 has only failed memory reads; bucket 10:00 one good read beside a failed one.
    await sampleAt(history, machine, T0 + MINUTE, 3);
    await sampleAt(history, machine, T0 + 5 * MINUTE, 4);
    await sampleAt(history, machine, T0 + 6 * MINUTE, 5);
    const report = history.report();
    expect(report.buckets).toEqual([
      { at: '2026-12-05T10:00:00.000Z', loadPeak: 3, memoryUsedPeak: 24 * GB },
      { at: '2026-12-05T10:05:00.000Z', loadPeak: 5, memoryUsedPeak: null },
    ]);
    expect(report.latest).toMatchObject({ load: 5, memoryUsed: null });
    const warnings = machine.log.mock.calls.filter(([level]) => level === 'WARN');
    expect(warnings).toHaveLength(1);
    expect(warnings[0][1]).toMatch(/memory read failed.*sysctl failed/);

    machine.memoryFails = false;
    await sampleAt(history, machine, T0 + 7 * MINUTE, 1, 30);
    expect(history.report().latest).toMatchObject({ memoryUsed: 34 * GB });
    expect(machine.log.mock.calls.filter(([level]) => level === 'INFO')).toHaveLength(1);
  });

  it('samples at once when started, then every 60 s, and stops when stopped', async () => {
    vi.useFakeTimers({ now: T0 });
    const { sources } = fakeMachine({ now: () => Date.now() });
    const history = new LoadHistory(sources);
    history.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(history.size).toBe(1);
    await vi.advanceTimersByTimeAsync(LOAD_SAMPLE_INTERVAL_MS * 3);
    expect(history.size).toBe(4);
    history.stop();
    await vi.advanceTimersByTimeAsync(LOAD_SAMPLE_INTERVAL_MS * 3);
    expect(history.size).toBe(4);
  });

  it('does not double a sample still reading when the timer fires', async () => {
    vi.useFakeTimers({ now: T0 });
    let release: (bytes: number) => void = () => {};
    const availableMemory = vi.fn(() => new Promise<number>((resolve) => { release = resolve; }));
    const { sources } = fakeMachine({ now: () => Date.now(), availableMemory });
    const history = new LoadHistory(sources);
    history.start();
    await vi.advanceTimersByTimeAsync(LOAD_SAMPLE_INTERVAL_MS * 2);
    expect(availableMemory).toHaveBeenCalledTimes(1);
    release(40 * GB);
    await vi.advanceTimersByTimeAsync(0);
    expect(history.size).toBe(1);
    history.stop();
  });

  it("its timer is unref'd, so Tower and the suites that start one can exit", () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const { sources } = fakeMachine();
    const history = new LoadHistory(sources);
    history.start();
    try {
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      const handle = setIntervalSpy.mock.results[0].value as NodeJS.Timeout;
      expect(handle.hasRef()).toBe(false);
    } finally {
      history.stop();
    }
  });
});
