/**
 * The lock's line holder (Spec 2141, R8.6 and detail 7; SC2.26's lock half): `holdSessionToRead`
 * against the writers already on the per-terminal lock, on a controlled clock.
 *
 * A line holds the lock while it reads the screen and writes. It waits at most 2 s for what is ahead,
 * then answers `busy` having run nothing and let nothing past; a delivery behind it declines; an
 * operator behind it waits under its own unchanged 2 s ceiling, and passes a hold that overruns it,
 * which the line's own bypass watch then reports.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LINE_LOCK_WAIT_MS,
  OPERATOR_SUBMIT_WAIT_CEILING_MS,
  bypassCountedSessions,
  holdSessionToRead,
  isSubmissionInFlight,
  pendingSubmissionSessions,
  resetSubmissionChains,
  submitToSession,
  trySubmitToSession,
  unserializedWriteCount,
  watchBypasses,
} from '../session-submit.js';

const TERMINAL = 'term-1';

/** What reached the terminal, in order, with the (fake) time it did. */
let writes: Array<{ at: number; what: string }>;
let start: number;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const at = (): number => Date.now() - start;
const wrote = (what: string): void => {
  writes.push({ at: at(), what });
};

/** A write that takes `ms` to finish (its Enter scheduled that far ahead), as the message writer's do. */
const writeTaking = (what: string, ms: number) => (): number => {
  wrote(what);
  return ms;
};

/** A line's hold: it writes, then holds the lock for `ms` more. */
const holdFor = (what: string, ms: number) => async (): Promise<string> => {
  wrote(what);
  await sleep(ms);
  return what;
};

beforeEach(() => {
  vi.useFakeTimers();
  start = Date.now();
  writes = [];
  resetSubmissionChains();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Every chain and counter is back to nothing. */
async function drained(): Promise<void> {
  await vi.advanceTimersByTimeAsync(10_000);
  expect(pendingSubmissionSessions()).toBe(0);
  expect(bypassCountedSessions()).toBe(0);
  expect(isSubmissionInFlight(TERMINAL)).toBe(false);
}

describe('holdSessionToRead: alone', () => {
  it('waits for nothing, runs the hold, answers its value, and releases when it settles', async () => {
    const result = holdSessionToRead(TERMINAL, 'line', holdFor('line', 300), { waitMs: LINE_LOCK_WAIT_MS });
    expect(isSubmissionInFlight(TERMINAL)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toEqual([{ at: 0, what: 'line' }]);
    await vi.advanceTimersByTimeAsync(300);
    await expect(result).resolves.toEqual({ status: 'held', value: 'line' });
    await drained();
  });

  it('has joined the chain before its hold runs, so the hold never finds the lock free', async () => {
    let seen: boolean | undefined;
    const result = holdSessionToRead(TERMINAL, 'line', () => (seen = isSubmissionInFlight(TERMINAL)), { waitMs: 2000 });
    await expect(result).resolves.toEqual({ status: 'held', value: true });
    expect(seen).toBe(true);
    await drained();
  });

  it('a hold that throws rejects, releases the lock, and the next writer runs', async () => {
    const failed = holdSessionToRead(
      TERMINAL,
      'line',
      () => {
        throw new Error('boom');
      },
      { waitMs: 2000 },
    );
    await expect(failed).rejects.toThrow('boom');
    const next = holdSessionToRead(TERMINAL, 'line', holdFor('next', 10), { waitMs: 2000 });
    await vi.advanceTimersByTimeAsync(10);
    await expect(next).resolves.toEqual({ status: 'held', value: 'next' });
    await drained();
  });
});

describe('holdSessionToRead: a line and a delivery, both orders', () => {
  it('a line behind a delivery waits for it, then holds', async () => {
    const delivery = trySubmitToSession(TERMINAL, writeTaking('delivery', 400));
    const line = holdSessionToRead(TERMINAL, 'line', holdFor('line', 100), { waitMs: LINE_LOCK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(delivery).resolves.toBe(true);
    await expect(line).resolves.toEqual({ status: 'held', value: 'line' });
    expect(writes).toEqual([
      { at: 0, what: 'delivery' },
      { at: 400, what: 'line' },
    ]);
    await drained();
  });

  it('a delivery declines, writing nothing, while a line waits and while it holds', async () => {
    const operator = submitToSession(TERMINAL, writeTaking('operator', 500));
    const line = holdSessionToRead(TERMINAL, 'line', holdFor('line', 800), { waitMs: LINE_LOCK_WAIT_MS });
    // The line is waiting behind the operator.
    await vi.advanceTimersByTimeAsync(100);
    await expect(trySubmitToSession(TERMINAL, writeTaking('delivery while the line waits', 0))).resolves.toBe(false);
    // The line holds.
    await vi.advanceTimersByTimeAsync(600);
    expect(writes.map(w => w.what)).toEqual(['operator', 'line']);
    await expect(trySubmitToSession(TERMINAL, writeTaking('delivery while the line holds', 0))).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(operator).resolves.toBeUndefined();
    await expect(line).resolves.toEqual({ status: 'held', value: 'line' });
    expect(writes.map(w => w.what)).toEqual(['operator', 'line']);
    // Once the line has released, a delivery goes ahead.
    await expect(trySubmitToSession(TERMINAL, writeTaking('delivery after', 0))).resolves.toBe(true);
    await drained();
  });
});

describe('holdSessionToRead: a line and an operator, both orders', () => {
  it('a line behind an operator waits for it, then holds', async () => {
    const operator = submitToSession(TERMINAL, writeTaking('operator', 700));
    const line = holdSessionToRead(TERMINAL, 'line', holdFor('line', 100), { waitMs: LINE_LOCK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(operator).resolves.toBeUndefined();
    await expect(line).resolves.toEqual({ status: 'held', value: 'line' });
    expect(writes).toEqual([
      { at: 0, what: 'operator' },
      { at: 700, what: 'line' },
    ]);
    await drained();
  });

  it('an operator behind a 1.9 s hold waits for it and is not bypassed', async () => {
    let watch: ReturnType<typeof watchBypasses> | undefined;
    const line = holdSessionToRead(
      TERMINAL,
      'line',
      async () => {
        watch = watchBypasses(TERMINAL);
        wrote('line');
        await sleep(1900);
        return watch.raced();
      },
      { waitMs: LINE_LOCK_WAIT_MS },
    );
    await vi.advanceTimersByTimeAsync(0);
    const expired = vi.fn();
    const operator = submitToSession(TERMINAL, writeTaking('stop', 0), undefined, {
      waitCeilingMs: OPERATOR_SUBMIT_WAIT_CEILING_MS,
      onCeilingExpired: expired,
    });
    await vi.advanceTimersByTimeAsync(2500);
    await expect(line).resolves.toEqual({ status: 'held', value: false });
    await expect(operator).resolves.toBeUndefined();
    watch?.release();
    expect(expired).not.toHaveBeenCalled();
    expect(writes).toEqual([
      { at: 0, what: 'line' },
      { at: 1900, what: 'stop' },
    ]);
    expect(unserializedWriteCount(TERMINAL)).toBe(0);
    await drained();
  });

  it('an operator behind a hold that overruns its ceiling passes it, and the line\'s watch says so', async () => {
    let raced: boolean | undefined;
    const line = holdSessionToRead(
      TERMINAL,
      'line',
      async () => {
        const watch = watchBypasses(TERMINAL);
        try {
          wrote('line');
          await sleep(2600);
          raced = watch.raced();
        } finally {
          watch.release();
        }
      },
      { waitMs: LINE_LOCK_WAIT_MS },
    );
    await vi.advanceTimersByTimeAsync(0);
    const expired = vi.fn();
    const operator = submitToSession(TERMINAL, writeTaking('stop', 0), undefined, {
      waitCeilingMs: OPERATOR_SUBMIT_WAIT_CEILING_MS,
      onCeilingExpired: expired,
    });
    await vi.advanceTimersByTimeAsync(3000);
    await expect(line).resolves.toEqual({ status: 'held', value: undefined });
    await expect(operator).resolves.toBeUndefined();
    expect(expired).toHaveBeenCalledWith(OPERATOR_SUBMIT_WAIT_CEILING_MS);
    expect(writes).toEqual([
      { at: 0, what: 'line' },
      { at: 2000, what: 'stop' },
    ]);
    expect(raced).toBe(true);
    await drained();
  });
});

describe('holdSessionToRead: the wait ends', () => {
  it('behind a write that lasts past 2 s it answers busy, runs nothing, and lets nobody past', async () => {
    const hold = vi.fn(holdFor('line', 0));
    const operator = submitToSession(TERMINAL, writeTaking('long operator write', 3000));
    const line = holdSessionToRead(TERMINAL, 'line', hold, { waitMs: LINE_LOCK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(LINE_LOCK_WAIT_MS);
    await expect(line).resolves.toEqual({ status: 'busy' });
    expect(hold).not.toHaveBeenCalled();

    // Joined after the expiry: a delivery still declines, and a second line still waits for the write
    // the first one gave up on.
    await expect(trySubmitToSession(TERMINAL, writeTaking('delivery', 0))).resolves.toBe(false);
    const second = holdSessionToRead(TERMINAL, 'line', holdFor('second line', 0), { waitMs: LINE_LOCK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(500);
    expect(writes.map(w => w.what)).toEqual(['long operator write']);
    await vi.advanceTimersByTimeAsync(600);
    await expect(operator).resolves.toBeUndefined();
    await expect(second).resolves.toEqual({ status: 'held', value: 'second line' });
    expect(writes).toEqual([
      { at: 0, what: 'long operator write' },
      { at: 3000, what: 'second line' },
    ]);
    await drained();
  });

  it('waits the full 2 s behind an operator too: operators are not passed by a line', async () => {
    const operator = submitToSession(TERMINAL, writeTaking('operator', 2500));
    const line = holdSessionToRead(TERMINAL, 'line', holdFor('line', 0), { waitMs: LINE_LOCK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(1999);
    expect(writes.map(w => w.what)).toEqual(['operator']);
    await vi.advanceTimersByTimeAsync(1);
    await expect(line).resolves.toEqual({ status: 'busy' });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(operator).resolves.toBeUndefined();
    expect(writes.map(w => w.what)).toEqual(['operator']);
    await drained();
  });
});

describe("holdSessionToRead: the view's keys hold as operators", () => {
  it('an operator behind a key hold waits for it in full, even past its ceiling', async () => {
    const key = holdSessionToRead(TERMINAL, 'operator', holdFor('stop', 2500), { waitMs: LINE_LOCK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(0);
    const expired = vi.fn();
    const operator = submitToSession(TERMINAL, writeTaking('afx interrupt', 0), undefined, {
      waitCeilingMs: OPERATOR_SUBMIT_WAIT_CEILING_MS,
      onCeilingExpired: expired,
    });
    await vi.advanceTimersByTimeAsync(3000);
    await expect(key).resolves.toEqual({ status: 'held', value: 'stop' });
    await expect(operator).resolves.toBeUndefined();
    expect(expired).not.toHaveBeenCalled();
    expect(writes).toEqual([
      { at: 0, what: 'stop' },
      { at: 2500, what: 'afx interrupt' },
    ]);
    await drained();
  });

  it('an operator behind a line hold may still pass it: a line is not counted as an operator', async () => {
    const line = holdSessionToRead(TERMINAL, 'line', holdFor('line', 2500), { waitMs: LINE_LOCK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(0);
    const operator = submitToSession(TERMINAL, writeTaking('afx interrupt', 0), undefined, {
      waitCeilingMs: OPERATOR_SUBMIT_WAIT_CEILING_MS,
    });
    await vi.advanceTimersByTimeAsync(3000);
    await expect(line).resolves.toEqual({ status: 'held', value: 'line' });
    await expect(operator).resolves.toBeUndefined();
    expect(writes.map(w => [w.at, w.what])).toEqual([
      [0, 'line'],
      [2000, 'afx interrupt'],
    ]);
    await drained();
  });
});
