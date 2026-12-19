/**
 * Issue #2164 — the repaint nudge: one resize wiggle for an app Tower adopted from a replay.
 *
 * After a Tower restart the gate mirror is rebuilt from the session process's replay, which keeps
 * at most 10,000 lines; an idle full-screen app whose last full frame is older than that leaves
 * the mirror with no composer, and its mail is held for good. `PtySession.nudgeRepaint` changes
 * the terminal's size by one row and back so the app redraws. These tests pin its contract:
 *   - armed only by an attach that adopts a running session, never by a fresh spawn;
 *   - kept through output, spent by a composer the gate has read (Issue #2199) or by its nudges
 *     (two per attach, the second after a delay: Issue #2234);
 *   - the restore waits for the app's first output after the shrink, and ends at the requested
 *     size, with the mirror following both resizes (#1482's applied-geometry rule);
 *   - a failed restore is retried over seconds, each attempt logged, then a warning naming the
 *     terminal, and still re-asserted by the next attach;
 *   - a 1-row terminal grows instead of shrinking; an exited process gets no wiggle;
 *   - no byte is written to the app's input.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { PtySession, type PtySessionConfig, type RepaintNudgeTiming } from '../pty-session.js';
import type { IShellperClient } from '../shellper-client.js';

/** Short waits so the suite stays fast; the live values are pinned separately below. */
const FAST: RepaintNudgeTiming = { firstOutputMs: 60, quietMs: 15, maxMs: 400, restoreRetryMs: [10, 10, 10] };

interface FakeClient extends IShellperClient {
  /** Whether each successive resize lands; past the end of the list, every resize lands. */
  landing: boolean[];
  resizeCalls: Array<{ cols: number; rows: number }>;
  writes: string[];
  /** When set, the fake app answers every LANDED resize with this output, on a later tick. */
  redrawOnResize: string | null;
}

function makeFakeClient(welcome: { cols: number; rows: number } | null = null): FakeClient {
  const emitter = new EventEmitter() as unknown as FakeClient;
  emitter.landing = [];
  emitter.resizeCalls = [];
  emitter.writes = [];
  emitter.redrawOnResize = null;
  Object.defineProperty(emitter, 'lastDataAt', { get: () => 0 });
  Object.defineProperty(emitter, 'connected', { get: () => true });
  Object.defineProperty(emitter, 'welcomeCols', { get: () => welcome?.cols ?? null });
  Object.defineProperty(emitter, 'welcomeRows', { get: () => welcome?.rows ?? null });
  // A session process that reports dropped output (Issue #2234); one that does not is tested in
  // bugfix-2234-cut-output.test.ts.
  Object.defineProperty(emitter, 'reportsGaps', { get: () => true });
  emitter.write = (data: string | Buffer) => {
    emitter.writes.push(String(data));
    return true;
  };
  emitter.signal = () => {
    throw new Error('the nudge must not signal the process');
  };
  emitter.resize = (cols: number, rows: number) => {
    emitter.resizeCalls.push({ cols, rows });
    const lands = emitter.landing.length > 0 ? emitter.landing.shift()! : true;
    if (lands && emitter.redrawOnResize !== null) {
      const frame = emitter.redrawOnResize;
      setTimeout(() => emitter.emit('data', Buffer.from(frame)), 5);
    }
    return lands;
  };
  return emitter;
}

function makeSession(cols = 80, rows = 24, clock?: () => number): PtySession {
  const config: PtySessionConfig = {
    id: 'sess-nudge',
    command: '',
    args: [],
    cols,
    rows,
    cwd: os.tmpdir(),
    env: {},
    label: 'test',
    logDir: os.tmpdir(), // never written: disk logging is off
    diskLogEnabled: false,
    clock,
  };
  return new PtySession(config);
}

/** The adopt-from-replay attach: Tower reattaching a running session after a restart. */
function adopt(session: PtySession, client: FakeClient, replay = 'transcript only\r\n'): void {
  const seed = Buffer.from(replay);
  session.attachShellper(client, seed, 4242, 'shellper-id', { mirrorSeed: seed, adopted: true });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PtySession.nudgeRepaint arming (Issue #2164)', () => {
  it('a fresh spawn is not armed: no resize is sent', async () => {
    const session = makeSession();
    const client = makeFakeClient();
    session.attachShellper(client, Buffer.from('booting\r\n'), 4242, 'shellper-id');
    expect(session.repaintNudgeArmed).toBe(false);
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(client.resizeCalls).toEqual([]);
  });

  it('an adopt from the replay arms it; output alone keeps the arm, a composer the gate has read spends it', async () => {
    const session = makeSession();
    const client = makeFakeClient();
    adopt(session, client);
    expect(session.repaintNudgeArmed).toBe(true);
    client.emit('data', Buffer.from('the app drew something'));
    expect(session.repaintNudgeArmed).toBe(true);
    session.noteComposerShown();
    expect(session.repaintNudgeArmed).toBe(false);
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(client.resizeCalls).toEqual([]);
  });

  it('the in-place reconnect (no mirror seed) keeps an unspent arm', async () => {
    const session = makeSession();
    const client = makeFakeClient();
    adopt(session, client);
    session.attachShellper(makeFakeClient(), Buffer.alloc(0), 4242, 'shellper-id');
    expect(session.repaintNudgeArmed).toBe(true);
  });

  it('runs twice per attach at most (Issue #2234), and a later adopt arms it again', async () => {
    const session = makeSession();
    const client = makeFakeClient();
    adopt(session, client);
    const noWait = { ...FAST, retryAfterMs: 0 };
    expect(await session.nudgeRepaint(noWait)).toBe('silent');
    expect(await session.nudgeRepaint(noWait)).toBe('silent');
    expect(await session.nudgeRepaint(noWait)).toBe('not-armed');
    expect(session.repaintNudgeSkipReason).toBe('it was already asked to redraw twice, and the gate has read no composer on its screen copy since');
    expect(client.resizeCalls).toHaveLength(4);

    adopt(session, client);
    expect(session.repaintNudgeArmed).toBe(true);
  });
});

describe('PtySession.nudgeRepaint wiggle (Issue #2164)', () => {
  it('shrinks one row, waits for the redraw, restores; the mirror follows and ends where it began', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    const mirror = session.gateScreen!;
    const mirrorSizes: Array<[number, number]> = [];
    const realResize = mirror.resize.bind(mirror);
    vi.spyOn(mirror, 'resize').mockImplementation((c: number, r: number) => {
      mirrorSizes.push([c, r]);
      realResize(c, r);
    });
    client.redrawOnResize = '\x1b[H\x1b[2Jredrawn';
    const resizesBefore = session.info.resizeCount;

    expect(await session.nudgeRepaint(FAST)).toBe('drew');
    expect(client.resizeCalls).toEqual([{ cols: 80, rows: 23 }, { cols: 80, rows: 24 }]);
    // Spec 2136's resizeCount counts every resize that reached the process: the shrink and the restore.
    expect(session.info.resizeCount - resizesBefore).toBe(2);
    expect(mirrorSizes).toEqual([[80, 23], [80, 24]]);
    expect(session.info.cols).toBe(80);
    expect(session.info.rows).toBe(24);
    const view = await mirror.read();
    expect([view.cols, view.rows]).toEqual([80, 24]);
    // Nothing was written to the app's input, and the input counter did not move.
    expect(client.writes).toEqual([]);
    expect(session.inputSeq).toBe(0);
  });

  it('each half is a resize the app goes quiet after: lastResizeAt moves at the shrink and at the restore (Spec 2414, R4.4)', async () => {
    let now = 1_000;
    const session = makeSession(80, 24, () => (now += 10));
    const client = makeFakeClient();
    adopt(session, client);
    const mirror = session.gateScreen!;
    const atResize: number[] = [];
    const realResize = mirror.resize.bind(mirror);
    vi.spyOn(mirror, 'resize').mockImplementation((c: number, r: number) => {
      atResize.push(session.lastResizeAt);
      realResize(c, r);
    });
    client.redrawOnResize = '\x1b[H\x1b[2Jredrawn';

    expect(await session.nudgeRepaint(FAST)).toBe('drew');
    expect(atResize).toHaveLength(2);
    expect(atResize[0]).toBeGreaterThan(1_000);
    expect(atResize[1]).toBeGreaterThan(atResize[0]!);
    expect(session.lastResizeAt).toBe(atResize[1]);
  });

  it('waits for the app to answer the shrink before restoring (a change-only app needs the gap)', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    const order: string[] = [];
    const realResize = client.resize;
    client.resize = (c: number, r: number) => {
      order.push(`resize ${c}x${r}`);
      return realResize(c, r);
    };
    // The app answers 30 ms after the shrink; the restore must come after that, not before.
    setTimeout(() => {
      order.push('app output');
      client.emit('data', Buffer.from('frame at 23 rows'));
    }, 30);

    expect(await session.nudgeRepaint({ ...FAST, firstOutputMs: 500 })).toBe('drew');
    expect(order).toEqual(['resize 80x23', 'app output', 'resize 80x24']);
  });

  it('waits for the redraw the restore causes too, before reporting', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    client.redrawOnResize = '\x1b[H\x1b[2Jredrawn';
    let frames = 0;
    session.on('data', () => (frames += 1));

    expect(await session.nudgeRepaint(FAST)).toBe('drew');
    // One redraw for the shrink and one for the restore, both in before the nudge returns.
    expect(frames).toBe(2);
  });

  it('a shrink that cannot be sent changes nothing and keeps the arm for a later pass', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    client.landing = [false];
    const resizesBefore = session.info.resizeCount;
    expect(await session.nudgeRepaint(FAST)).toBe('unavailable');
    expect([session.info.cols, session.info.rows]).toEqual([80, 24]);
    expect(session.repaintNudgeArmed).toBe(true);
    // A shrink that did not land is not counted (Spec 2136's resizeCount).
    expect(session.info.resizeCount).toBe(resizesBefore);

    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(client.resizeCalls.map((c) => c.rows)).toEqual([23, 23, 24]);
  });

  it('a second call while a nudge is in progress does nothing', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    const first = session.nudgeRepaint(FAST);
    expect(await session.nudgeRepaint(FAST)).toBe('not-armed');
    expect(await first).toBe('silent');
    expect(client.resizeCalls).toHaveLength(2);
  });

  it('a reconnect during the nudge re-asserts the requested size instead of adopting the shrunken one', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    // Mid-nudge the socket blips; the session process reports the size it is at: 80x23.
    const next = makeFakeClient({ cols: 80, rows: 23 });
    setTimeout(() => session.attachShellper(next, Buffer.alloc(0), 4242, 'shellper-id'), 10);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(next.resizeCalls).toEqual([{ cols: 80, rows: 24 }]);
    expect([session.info.cols, session.info.rows]).toEqual([80, 24]);
  });

  it('an app that writes nothing: the size is restored anyway and the result is silent', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(client.resizeCalls).toEqual([{ cols: 80, rows: 23 }, { cols: 80, rows: 24 }]);
    expect([session.info.cols, session.info.rows]).toEqual([80, 24]);
  });

  it('a viewer resize made during the wait wins: the terminal ends at the viewer size', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    setTimeout(() => session.resize(100, 30), 10);
    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(client.resizeCalls).toEqual([{ cols: 80, rows: 23 }, { cols: 100, rows: 30 }]);
    expect([session.info.cols, session.info.rows]).toEqual([100, 30]);
  });

  it('a terminal at the one-row minimum grows by one row instead, and comes back', async () => {
    const session = makeSession(80, 1);
    const client = makeFakeClient();
    adopt(session, client);
    expect(await session.nudgeRepaint(FAST)).toBe('silent');
    expect(client.resizeCalls).toEqual([{ cols: 80, rows: 2 }, { cols: 80, rows: 1 }]);
  });

  it('an exited process gets no wiggle', async () => {
    const session = makeSession();
    const client = makeFakeClient();
    adopt(session, client);
    client.emit('exit', { code: 0, signal: null });
    expect(await session.nudgeRepaint(FAST)).toBe('unavailable');
    expect(client.resizeCalls).toEqual([]);
    // Nothing was attempted, so nothing was spent.
    expect(session.repaintNudgeArmed).toBe(true);
  });

  it('a process waiting to be restarted gets no wiggle either', async () => {
    const session = makeSession();
    session.restartOnExit = true;
    const client = makeFakeClient();
    adopt(session, client);
    client.emit('exit', { code: 1, signal: null });
    // The process is waiting to be restarted, so nothing is attempted (Issue #2199: the restart
    // notice is output, which no longer spends the arm).
    expect(await session.nudgeRepaint(FAST)).not.toBe('drew');
    expect(client.resizeCalls).toEqual([]);
  });

  it('the live timing waits up to a second for the app and retries a failed restore over seconds', async () => {
    const { REPAINT_NUDGE_TIMING } = await import('../pty-session.js');
    expect(REPAINT_NUDGE_TIMING.firstOutputMs).toBe(1_000);
    expect(REPAINT_NUDGE_TIMING.restoreRetryMs.length).toBeGreaterThanOrEqual(2);
    expect(REPAINT_NUDGE_TIMING.restoreRetryMs.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1_000);
  });
});

describe('PtySession.nudgeRepaint failed restore (Issue #2164)', () => {
  it('retries the restore, logging each attempt, until it lands', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => void logs.push(String(m)));
    // The shrink lands, the restore and its first retry are dropped, the second retry lands.
    client.landing = [true, false, false, true];

    expect(await session.nudgeRepaint(FAST)).toBe('restore-failed');
    expect([session.info.cols, session.info.rows]).toEqual([80, 23]); // the truth, for now
    await wait(80);
    expect([session.info.cols, session.info.rows]).toEqual([80, 24]);
    expect(client.resizeCalls.map((c) => c.rows)).toEqual([23, 24, 24, 24]);
    expect(logs.filter((l) => l.includes('sess-nudge') && l.includes('retry'))).toHaveLength(3);
    expect(logs.some((l) => l.includes('restored 80x24 on retry 2'))).toBe(true);
  });

  it('stops retrying quietly once the session has ended for good', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => void logs.push(String(m)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    client.landing = [true, false];

    expect(await session.nudgeRepaint(FAST)).toBe('restore-failed');
    client.emit('exit', { code: 0, signal: null });
    await wait(80);
    expect(client.resizeCalls.map((c) => c.rows)).toEqual([23, 24]);
    expect(logs.some((l) => l.includes('session ended'))).toBe(true);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('repaint nudge'))).toBe(false);
  });

  it('when every retry fails it warns with the terminal id, and the next attach re-asserts the size', async () => {
    const session = makeSession(80, 24);
    const client = makeFakeClient();
    adopt(session, client);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warns: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((m: unknown) => void warns.push(String(m)));
    client.landing = [true, false, false, false, false];

    expect(await session.nudgeRepaint(FAST)).toBe('restore-failed');
    await wait(100);
    expect(client.resizeCalls.map((c) => c.rows)).toEqual([23, 24, 24, 24, 24]);
    expect(warns.some((w) => w.includes('sess-nudge') && w.includes('80x23') && w.includes('80x24'))).toBe(true);

    // The next attach (a reconnect) sends the outstanding size: the #1482 re-assert.
    const next = makeFakeClient();
    adopt(session, next);
    expect(next.resizeCalls).toEqual([{ cols: 80, rows: 24 }]);
    expect([session.info.cols, session.info.rows]).toEqual([80, 24]);
  });
});
