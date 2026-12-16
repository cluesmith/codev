/**
 * Issue #2424 — a long message's pieces reached the terminal out of order, and the sender was told
 * `delivered`.
 *
 * The paced write gave every 500-byte piece of a long frame a timer of its own, all set at the start
 * (`setTimeout(write piece i, i × 5 ms)`), and the Enter another. Node keeps one timer list per
 * distinct delay, and a loop that wakes late runs a due list whole before the next, lists ordered by
 * their OLDEST timer. So on a held-up event loop piece k+1 ran before piece k whenever its list held
 * an older timer: another delivery's piece (four long deliveries in the same second, in the field)
 * or anyone's timeout of the same delay. The field specimen arrived as pieces 0, 1, 4, 2, 3, 5 … 14.
 *
 * These tests use REAL timers and hold the event loop up with a busy wait, because the reordering is
 * a property of Node's own timer lists: fake timers fire strictly by due time and cannot show it.
 * The end-to-end harness (`scripts/bugfix-2424-long-paste-harness.mts`) shows the same through a
 * real Tower, shellper and pseudo-terminal.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  framePieces,
  submitMessagePaced,
  writeMessageToSession,
  BRACKETED_PASTE,
  PASTE_ENTER_DELAY_MS,
  type WritableSession,
} from '../servers/message-write.js';
import { pendingSubmissionSessions, resetSubmissionChains, submitToSession } from '../servers/session-submit.js';
import { writeInterrupt, type EnterSession } from '../servers/interrupt-enter.js';
import type { BoxClock } from '../servers/conversation/input/composer.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Hold the event loop up, as garbage collection, a synchronous write or a busy machine does. */
const holdLoop = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end) { /* held */ }
};

/** A long frame whose pieces can be told apart: 40 lines of 250 bytes, about 20 pieces. */
const frame = (tag: string) =>
  Array.from({ length: 40 }, (_, i) => `${tag}${String(i).padStart(3, '0')}`.padEnd(250, '.')).join('\n');

interface Recorder extends WritableSession {
  id: string;
  inputSeq: number;
  writes: string[];
  times: number[];
}
function recorder(id: string, take: (data: string, index: number) => boolean = () => true): Recorder {
  const writes: string[] = [];
  const times: number[] = [];
  return {
    id,
    inputSeq: 0,
    writes,
    times,
    write(data: string): boolean {
      const index = writes.length;
      writes.push(data);
      times.push(performance.now());
      return take(data, index);
    },
  };
}

/** What the terminal must receive, in this order: every piece, then the Enter. */
const expected = (message: string) => [...framePieces(message, BRACKETED_PASTE), '\r'];

describe('Issue #2424: a long message is written in order, whatever the event loop does', () => {
  beforeEach(() => resetSubmissionChains());

  it('two deliveries in flight and a held-up loop: each terminal gets its pieces in order', async () => {
    // The field condition: several long deliveries at once on one Tower, and a delayed loop.
    for (const [startGap, holdAfter] of [[6, 3], [7, 4], [8, 9], [9, 6], [11, 13]]) {
      const a = recorder('a');
      const b = recorder('b');
      const first = writeMessageToSession(a, frame('A'), false);
      await sleep(startGap);
      const second = writeMessageToSession(b, frame('B'), false);
      await sleep(holdAfter);
      holdLoop(60);
      await Promise.all([first.done, second.done]);
      expect(a.writes).toEqual(expected(frame('A')));
      expect(b.writes).toEqual(expected(frame('B')));
    }
  });

  it('one delivery and an unrelated timer of the same delay, set a moment earlier: still in order', async () => {
    // Any 50 ms timeout set shortly before (a short send's Enter, say) put the 50 ms list ahead of
    // the 45 ms one, so piece 10 ran before piece 9.
    for (const before of [6, 8, 12]) {
      setTimeout(() => {}, 50);
      await sleep(before);
      const a = recorder('a');
      const write = writeMessageToSession(a, frame('A'), false);
      await sleep(30);
      holdLoop(60);
      await write.done;
      expect(a.writes).toEqual(expected(frame('A')));
    }
  });

  it('a held-up loop never shortens the settle before the Enter', async () => {
    const a = recorder('a');
    const write = writeMessageToSession(a, frame('A'), false);
    await sleep(20);
    holdLoop(150); // longer than the whole planned write: everything is due at once
    await write.done;
    const enterAt = a.times[a.times.length - 1];
    const lastPieceAt = a.times[a.times.length - 2];
    expect(a.writes[a.writes.length - 1]).toBe('\r');
    // Timers may fire a fraction of a millisecond early by `performance.now()`; never by a whole one.
    expect(enterAt - lastPieceAt).toBeGreaterThan(PASTE_ENTER_DELAY_MS - 1);
  });

  it('the terminal stays locked until the Enter has really been written, not for the planned time', async () => {
    const a = recorder('a');
    const delivery = submitMessagePaced(a, frame('A'), false, () => null);
    // Queued behind the delivery on the same terminal: an operator's Ctrl+C.
    const interrupt = submitToSession('a', () => {
      a.write('\x03');
      return 0;
    });
    await sleep(20);
    holdLoop(150);
    expect(await delivery).toEqual({ status: 'written' });
    await interrupt;
    // Whole frame, its Enter, and only then the Ctrl+C.
    expect(a.writes).toEqual([...expected(frame('A')), '\x03']);
  });

  it('a session that stops taking bytes mid-write ends the frame there, releases the lock, and says dropped', async () => {
    // Condition 1 of the fix: a write that cannot finish must not hold the terminal's queue.
    const a = recorder('a', (_data, index) => index < 3);
    const result = await submitMessagePaced(a, frame('A'), false, () => null);
    expect(result).toEqual({ status: 'dropped' });
    expect(a.writes).toHaveLength(4); // three taken, the fourth dropped, nothing after it
    expect(a.writes).not.toContain('\r');
    expect(pendingSubmissionSessions()).toBe(0);
    // The terminal is free for the next submission at once.
    const next = recorder('a');
    expect(await submitMessagePaced(next, 'hello', false, () => null)).toEqual({ status: 'written' });
    expect(next.writes).toEqual(['hello', '\r']);
  });

  it('a write that throws mid-frame releases the lock: the delivery fails, the next one runs', async () => {
    const a = recorder('a', (_data, index) => {
      if (index === 2) throw new Error('session gone');
      return true;
    });
    await expect(submitMessagePaced(a, frame('A'), false, () => null)).rejects.toThrow('session gone');
    expect(a.writes).toHaveLength(3); // nothing written after the write that threw
    expect(pendingSubmissionSessions()).toBe(0);
    const next = recorder('a');
    expect(await submitMessagePaced(next, 'hello', false, () => null)).toEqual({ status: 'written' });
  });

  it("an interrupt's message: written in order, and the interrupt ends only after its Enter", async () => {
    const writes: string[] = [];
    const session: EnterSession = {
      gateScreen: undefined,
      lastInputAt: 0,
      inputSeq: 0,
      write: (data) => {
        writes.push(data);
        return true;
      },
    } as unknown as EnterSession;
    const clock: BoxClock = { now: () => Date.now(), sleep };
    const outcome = writeInterrupt(
      session,
      null,
      { firstKey: () => session.write('\x03'), askReported: () => true, message: frame('I'), noEnter: false, withoutLooking: true },
      clock,
    );
    await sleep(110); // the message starts 100 ms after the Ctrl+C
    holdLoop(150);
    expect(await outcome).toEqual({ status: 'written' });
    expect(writes).toEqual(['\x03', ...expected(frame('I'))]);
  });

  it("an interrupt whose message the terminal stops taking: it ends there, at once, and says dropped", async () => {
    const writes: string[] = [];
    const session: EnterSession = {
      gateScreen: undefined,
      lastInputAt: 0,
      inputSeq: 0,
      // The Ctrl+C and the first two pieces are taken; the third is dropped (the socket died).
      write: (data) => {
        writes.push(data);
        return writes.length <= 3;
      },
    } as unknown as EnterSession;
    const clock: BoxClock = { now: () => Date.now(), sleep };
    const started = performance.now();
    const outcome = await writeInterrupt(
      session,
      null,
      { firstKey: () => session.write('\x03'), askReported: () => true, message: frame('I'), noEnter: false, withoutLooking: true },
      clock,
    );
    expect(outcome).toEqual({ status: 'held', key: 'ctrl-c', saw: 'dropped' });
    expect(writes).toEqual(['\x03', ...framePieces(frame('I'), BRACKETED_PASTE).slice(0, 3)]);
    // Not the planned whole: 100 ms to the message, then three pieces 5 ms apart, no Enter's 80 ms.
    const plannedWhole = 100 + (framePieces(frame('I'), BRACKETED_PASTE).length - 1) * 5 + 80;
    expect(performance.now() - started).toBeLessThan(plannedWhole);
  });
});
