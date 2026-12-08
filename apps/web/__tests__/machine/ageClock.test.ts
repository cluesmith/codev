/**
 * Spec 2045 Phase 5 (R8d): ages refresh every 30 s without a read, and the clock holds still
 * between ticks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AGE_TICK_MS, createAgeClock } from '../../src/machine/ageClock.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the age clock', () => {
  it('ticks every 30 s while listened to, and holds still between ticks', () => {
    const clock = createAgeClock();
    const start = Date.now();
    const listener = vi.fn();
    const unsubscribe = clock.subscribe(listener);

    vi.advanceTimersByTime(AGE_TICK_MS - 1);
    expect(listener).not.toHaveBeenCalled();
    expect(clock.now()).toBe(start);

    vi.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(clock.now()).toBe(start + AGE_TICK_MS);

    vi.advanceTimersByTime(AGE_TICK_MS * 2);
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
  });

  it('stops ticking when the last listener leaves, and catches up when one returns', () => {
    const clock = createAgeClock();
    const listener = vi.fn();
    const unsubscribe = clock.subscribe(listener);
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(10 * AGE_TICK_MS);
    expect(listener).not.toHaveBeenCalled();

    const later = Date.now();
    clock.subscribe(listener);
    expect(clock.now()).toBe(later);
  });

  it('runs one timer however many listen', () => {
    const clock = createAgeClock();
    const a = clock.subscribe(vi.fn());
    const b = clock.subscribe(vi.fn());
    expect(vi.getTimerCount()).toBe(1);
    a();
    expect(vi.getTimerCount()).toBe(1);
    b();
    expect(vi.getTimerCount()).toBe(0);
  });
});
