/**
 * Spec 2202 on a real PtySession: the size changes the session makes by itself (adoption, the
 * re-assert of a dropped resize, a failed nudge restore) reach every window, the repaint nudge is
 * not an event, and a window's redraw shares the nudge's wiggle without its arm.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import type { TerminalSizePayload } from '@cluesmith/codev-types';
import { PtySession, type RepaintNudgeTiming } from '../pty-session.js';
import type { IShellperClient } from '../shellper-client.js';

const FAST: RepaintNudgeTiming = { firstOutputMs: 60, quietMs: 15, maxMs: 400, restoreRetryMs: [10, 10, 10] };

interface FakeClient extends IShellperClient {
  landing: boolean[];
  resizeCalls: Array<{ cols: number; rows: number }>;
  redrawOnResize: string | null;
}

function makeFakeClient(welcome: { cols: number; rows: number } | null = null): FakeClient {
  const emitter = new EventEmitter() as unknown as FakeClient;
  emitter.landing = [];
  emitter.resizeCalls = [];
  emitter.redrawOnResize = null;
  Object.defineProperty(emitter, 'lastDataAt', { get: () => 0 });
  Object.defineProperty(emitter, 'connected', { get: () => true });
  Object.defineProperty(emitter, 'welcomeCols', { get: () => welcome?.cols ?? null });
  Object.defineProperty(emitter, 'welcomeRows', { get: () => welcome?.rows ?? null });
  emitter.write = () => true;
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

function makeSession(cols = 80, rows = 24): PtySession {
  return new PtySession({
    id: 'sess-size',
    command: '',
    args: [],
    cols,
    rows,
    cwd: os.tmpdir(),
    env: {},
    label: 'test',
    logDir: os.tmpdir(),
    diskLogEnabled: false,
  });
}

/** A window on the session; its `size` frames are collected. */
function window(session: PtySession): { id: string; frames: TerminalSizePayload[] } {
  const frames: TerminalSizePayload[] = [];
  const id = session.sizes.addViewer('dashboard', 'Chrome on macOS', (p) => frames.push(p));
  return { id, frames };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PtySession size events (Spec 2202)', () => {
  it('a fresh spawn: the size was set when it was spawned', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const session = makeSession();
    session.attachShellper(makeFakeClient({ cols: 80, rows: 24 }), Buffer.alloc(0), 1);
    expect(session.sizes.viewersReport()).toMatchObject({ cols: 80, rows: 24, setBy: { how: 'spawned' } });
  });

  it('re-attaching a running session after a restart reports `adopted`, at the size Tower found', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = makeSession(80, 24);
    const seed = Buffer.from('history\r\n');
    session.attachShellper(makeFakeClient({ cols: 120, rows: 40 }), seed, 1, 'id', { mirrorSeed: seed, adopted: true });
    expect(session.sizes.viewersReport()).toMatchObject({ cols: 120, rows: 40, holder: null, setBy: { how: 'adopted' } });
    expect(log).toHaveBeenCalledWith('[terminal-size] sess-size 120x40 holder=none: adopted');
  });

  it('a corrected belief on an in-place reconnect tells the windows, and the holder keeps it', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = makeSession(80, 24);
    session.attachShellper(makeFakeClient({ cols: 80, rows: 24 }), Buffer.alloc(0), 1);
    const a = window(session);
    session.sizes.report(a.id, 100, 30);
    // The process came back at another size than Tower believed.
    session.attachShellper(makeFakeClient({ cols: 90, rows: 28 }), Buffer.alloc(0), 1);
    expect(a.frames[a.frames.length - 1]).toEqual({ cols: 90, rows: 28, holder: 'you' });
    expect(session.sizes.viewersReport()).toMatchObject({ holder: { id: a.id }, setBy: { how: 'adopted' } });
  });

  it('a dropped resize is re-applied on the next attach as `reapplied`', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = makeSession();
    const first = makeFakeClient({ cols: 80, rows: 24 });
    session.attachShellper(first, Buffer.alloc(0), 1);
    const a = window(session);
    first.landing = [false];
    session.sizes.take(a.id, 120, 40, 'asked');
    expect(a.frames[a.frames.length - 1]).toEqual({ cols: 80, rows: 24, holder: 'you' });
    session.attachShellper(makeFakeClient({ cols: 80, rows: 24 }), Buffer.alloc(0), 1);
    expect(a.frames[a.frames.length - 1]).toEqual({ cols: 120, rows: 40, holder: 'you' });
    expect(session.sizes.viewersReport().setBy).toEqual({ how: 'reapplied' });
  });
});

describe('a holder returning to the applied size after a dropped resize (Spec 2202, #1482)', () => {
  // 80x24 applied; the holder asks 120x40 and the shellper drops it, leaving the request
  // outstanding; the holder goes back to 80x24; the shellper reconnects. Without the holder's
  // size replacing the request, the reconnect re-applies 120x40 over the holder's 80x24.
  function setup(): { session: PtySession; first: FakeClient; a: { id: string; frames: TerminalSizePayload[] } } {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = makeSession(80, 24);
    const first = makeFakeClient({ cols: 80, rows: 24 });
    session.attachShellper(first, Buffer.alloc(0), 1);
    first.emit('data', Buffer.from('prompt$ ')); // the gate mirror exists from the first output
    const a = window(session);
    session.sizes.report(a.id, 80, 24);
    first.landing = [false];
    session.sizes.report(a.id, 120, 40);
    expect(session.info).toMatchObject({ cols: 80, rows: 24 });
    return { session, first, a };
  }

  it('the reconnect leaves the applied size and the gate mirror at the holder\'s size', () => {
    const { session, a } = setup();
    session.sizes.report(a.id, 80, 24);
    const next = makeFakeClient({ cols: 80, rows: 24 });
    session.attachShellper(next, Buffer.alloc(0), 1);
    expect(next.resizeCalls).toEqual([]);
    expect(session.info).toMatchObject({ cols: 80, rows: 24 });
    expect(session.gateScreen).not.toBeNull();
    expect([session.gateScreen!.cols, session.gateScreen!.rows]).toEqual([80, 24]);
    expect(session.sizes.viewersReport()).toMatchObject({ cols: 80, rows: 24, holder: { id: a.id } });
    expect(a.frames[a.frames.length - 1]).toEqual({ cols: 80, rows: 24, holder: 'you' });
  });

  it('the same when the holder\'s return is itself dropped (the shellper still down)', () => {
    const { session, first, a } = setup();
    first.landing = [false];
    session.sizes.take(a.id, 80, 24, 'focused');
    const next = makeFakeClient({ cols: 80, rows: 24 });
    session.attachShellper(next, Buffer.alloc(0), 1);
    expect(next.resizeCalls).toEqual([]);
    expect(session.info).toMatchObject({ cols: 80, rows: 24 });
    expect([session.gateScreen!.cols, session.gateScreen!.rows]).toEqual([80, 24]);
    expect(session.sizes.viewersReport().holder?.id).toBe(a.id);
  });
});

describe('the repaint nudge and windows (Spec 2202)', () => {
  function adopted(): { session: PtySession; client: FakeClient } {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = makeSession(100, 30);
    const client = makeFakeClient({ cols: 100, rows: 30 });
    const seed = Buffer.from('transcript\r\n');
    session.attachShellper(client, seed, 1, 'id', { mirrorSeed: seed, adopted: true });
    return { session, client };
  }

  it('is not an event: windows are told nothing, and a window opening mid-nudge is told the size it restores to', async () => {
    const { session, client } = adopted();
    const a = window(session);
    session.sizes.report(a.id, 100, 30);
    const framesBefore = a.frames.length;
    client.redrawOnResize = 'frame';
    const nudge = session.nudgeRepaint(FAST);
    await wait(1);
    expect(client.resizeCalls[client.resizeCalls.length - 1]).toEqual({ cols: 100, rows: 29 });
    const b = window(session);
    expect(session.sizes.sizeFor(b.id)).toEqual({ cols: 100, rows: 30, holder: 'other', by: 'Chrome on macOS' });
    expect(await nudge).toBe('drew');
    expect(a.frames.length).toBe(framesBefore);
    expect(session.info).toMatchObject({ cols: 100, rows: 30 });
  });

  it('a take while a nudge is in flight ends at the taker\'s size', async () => {
    const { session, client } = adopted();
    const a = window(session);
    session.sizes.report(a.id, 100, 30);
    const b = window(session);
    client.redrawOnResize = 'frame';
    const nudge = session.nudgeRepaint(FAST);
    await wait(1);
    session.sizes.take(b.id, 70, 20, 'focused');
    expect(b.frames[b.frames.length - 1]).toEqual({ cols: 70, rows: 20, holder: 'you' });
    await nudge;
    expect(session.info).toMatchObject({ cols: 70, rows: 20 });
    expect(client.resizeCalls[client.resizeCalls.length - 1]).toEqual({ cols: 70, rows: 20 });
  });

  it('a failed restore tells every window the real size; the retry that lands is `reapplied`', async () => {
    const { session, client } = adopted();
    const a = window(session);
    session.sizes.report(a.id, 100, 30);
    // shrink lands, restore fails, first retry lands
    client.landing = [true, false, true];
    expect(await session.nudgeRepaint(FAST)).toBe('restore-failed');
    expect(a.frames[a.frames.length - 1]).toEqual({ cols: 100, rows: 29, holder: 'you' });
    await wait(40);
    expect(a.frames[a.frames.length - 1]).toEqual({ cols: 100, rows: 30, holder: 'you' });
    expect(session.sizes.viewersReport().setBy).toEqual({ how: 'reapplied' });
  });
});

describe('PtySession.redrawForViewer (Spec 2202, rule 9)', () => {
  function launched(): { session: PtySession; client: FakeClient } {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const session = makeSession(100, 30);
    const client = makeFakeClient({ cols: 100, rows: 30 });
    session.attachShellper(client, Buffer.alloc(0), 1);
    return { session, client };
  }

  it('wiggles one row and restores, without the gate\'s arm', async () => {
    const { session, client } = launched();
    expect(session.repaintNudgeArmed).toBe(false);
    client.redrawOnResize = 'frame';
    expect(await session.redrawForViewer(FAST)).toBe('drew');
    expect(client.resizeCalls).toEqual([{ cols: 100, rows: 29 }, { cols: 100, rows: 30 }]);
    expect(session.info).toMatchObject({ cols: 100, rows: 30 });
    expect(session.repaintNudgeArmed).toBe(false);
  });

  it('leaves an armed nudge armed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const session = makeSession(100, 30);
    const client = makeFakeClient({ cols: 100, rows: 30 });
    const seed = Buffer.from('transcript\r\n');
    session.attachShellper(client, seed, 1, 'id', { mirrorSeed: seed, adopted: true });
    expect(session.repaintNudgeArmed).toBe(true);
    expect(await session.redrawForViewer(FAST)).toBe('silent');
    expect(session.repaintNudgeArmed).toBe(true);
  });

  it('does nothing while a nudge or another redraw is changing the size', async () => {
    const { session, client } = launched();
    client.redrawOnResize = 'frame';
    const first = session.redrawForViewer(FAST);
    expect(await session.redrawForViewer(FAST)).toBe('in-flight');
    await first;
    expect(client.resizeCalls.length).toBe(2);
  });

  it('is unavailable when the shrink cannot be sent', async () => {
    const { session, client } = launched();
    client.landing = [false];
    expect(await session.redrawForViewer(FAST)).toBe('unavailable');
    expect(session.info).toMatchObject({ cols: 100, rows: 30 });
  });
});
