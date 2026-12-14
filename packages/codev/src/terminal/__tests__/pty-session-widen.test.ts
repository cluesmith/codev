/**
 * Spec 2320 (R3): a terminal given more columns for a moment, and put back.
 *
 * `PtySession.widen` shares the repaint nudge's temporary-size flag, so what is pinned here is the
 * sharing as much as the widening: windows are told nothing, a window's own size always wins, and no
 * nudge or redraw starts while it stands.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import type { TerminalSizePayload } from '@cluesmith/codev-types';
import { PtySession, REPAINT_RESTORE_RETRY_MS, WIDEN_TIMING, type RepaintNudgeTiming } from '../pty-session.js';
import type { IShellperClient } from '../shellper-client.js';

const FAST = { firstOutputMs: 60, quietMs: 15, maxMs: 200 };
const NUDGE: RepaintNudgeTiming = { ...FAST, restoreRetryMs: [10], retryAfterMs: 0 };

interface FakeClient extends IShellperClient {
  /** Whether each successive resize lands; past the end of the list, every resize lands. */
  landing: boolean[];
  resizes: string[];
  writes: string[];
  /** What the app draws in answer to a resize, and after how long; null draws nothing. */
  redraw: { text: string; afterMs: number } | null;
}

function makeClient(): FakeClient {
  const client = new EventEmitter() as unknown as FakeClient;
  Object.assign(client, { landing: [], resizes: [], writes: [], redraw: { text: '\x1b[Hredrawn', afterMs: 5 } });
  for (const [name, value] of Object.entries({ lastDataAt: 0, connected: true, welcomeCols: null, welcomeRows: null, reportsGaps: true })) {
    Object.defineProperty(client, name, { get: () => value });
  }
  client.write = (data: string | Buffer) => { client.writes.push(String(data)); return true; };
  client.resize = (cols: number, rows: number) => {
    client.resizes.push(`${cols}x${rows}`);
    const lands = client.landing.length > 0 ? client.landing.shift()! : true;
    if (lands && client.redraw) {
      const { text, afterMs } = client.redraw;
      setTimeout(() => client.emit('data', Buffer.from(text)), afterMs);
    }
    return lands;
  };
  return client;
}

function setup(cols = 47, rows = 30) {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const session = new PtySession({
    id: 'sess-widen', command: '', args: [], cols, rows, cwd: os.tmpdir(), env: {}, label: 'test',
    logDir: os.tmpdir(), diskLogEnabled: false,
  });
  const client = makeClient();
  const seed = Buffer.from('transcript\r\n');
  session.attachShellper(client, seed, 4242, 'shellper-id', { mirrorSeed: seed, adopted: true });
  const frames: TerminalSizePayload[] = [];
  const window = session.sizes.addViewer('dashboard', 'Safari on iPhone', (frame) => frames.push(frame));
  return { session, client, frames, window };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const size = (session: PtySession) => `${session.info.cols}x${session.info.rows}`;

afterEach(() => vi.restoreAllMocks());

describe('PtySession.widen (Spec 2320)', () => {
  it('sends one resize, waits for the redraw, and puts the size back; no window is told and no byte is typed', async () => {
    const { session, client, frames } = setup();
    const wide = (await session.widen(168, FAST))!;
    expect(wide.drew).toBe(true);
    expect(wide.stands()).toBe(true);
    expect(client.resizes).toEqual(['168x30']);
    expect((await session.gateScreen!.read()).cols).toBe(168);
    expect(session.settledSize).toEqual({ cols: 47, rows: 30 });

    wide.restore();
    wide.restore();
    expect(wide.stands()).toBe(false);
    expect(client.resizes).toEqual(['168x30', '47x30']);
    expect(size(session)).toBe('47x30');
    expect(session.pendingSize).toBeNull();
    expect(frames).toEqual([]);
    expect(client.writes).toEqual([]);
    expect(session.inputSeq).toBe(0);
  });

  it('says when the app drew nothing', async () => {
    const { session, client } = setup();
    client.redraw = null;
    const wide = (await session.widen(168, FAST))!;
    expect(wide.drew).toBe(false);
    wide.restore();
    expect(size(session)).toBe('47x30');
  });

  it('waits no longer than its limit for an app that never stops drawing', async () => {
    const { session, client } = setup();
    const busy = setInterval(() => client.emit('data', Buffer.from('.')), 5);
    try {
      const began = Date.now();
      const wide = (await session.widen(168, FAST))!;
      expect(Date.now() - began).toBeLessThan(FAST.maxMs + 150);
      wide.restore();
    } finally {
      clearInterval(busy);
    }
    expect(WIDEN_TIMING.maxMs).toBe(2_000);
  });

  it('a size a window asks for meanwhile applies at once, ends the widening, and is not undone', async () => {
    const { session, client, window } = setup();
    const wide = (await session.widen(168, FAST))!;
    session.sizes.report(window, 120, 40);
    expect(size(session)).toBe('120x40');
    expect(wide.stands()).toBe(false);
    wide.restore();
    expect(size(session)).toBe('120x40');
    expect(client.resizes).toEqual(['168x30', '120x40']);
  });

  it('a window that reports the size it already had changes nothing', async () => {
    const { session, client, window } = setup();
    session.sizes.report(window, 47, 30);
    client.resizes.length = 0;
    const wide = (await session.widen(168, FAST))!;
    session.sizes.report(window, 47, 30);
    expect(wide.stands()).toBe(true);
    wide.restore();
    expect(client.resizes).toEqual(['168x30', '47x30']);
  });

  it('a restore that cannot be sent is retried, and says so to the windows', async () => {
    vi.useFakeTimers();
    try {
      const { session, client, frames } = setup();
      client.redraw = null;
      const widening = session.widen(168, FAST);
      await vi.advanceTimersByTimeAsync(FAST.maxMs);
      const wide = (await widening)!;
      client.landing = [false];
      wide.restore();
      expect(size(session)).toBe('168x30');
      expect(frames.at(-1)).toMatchObject({ cols: 168, rows: 30 });
      expect(session.pendingSize).toEqual({ cols: 47, rows: 30 });
      await vi.advanceTimersByTimeAsync(REPAINT_RESTORE_RETRY_MS[0]);
      expect(size(session)).toBe('47x30');
      expect(frames.at(-1)).toMatchObject({ cols: 47, rows: 30 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a reconnect to the session process meanwhile puts the window\'s size back', async () => {
    const { session } = setup();
    const wide = (await session.widen(168, FAST))!;
    const next = makeClient();
    session.attachShellper(next, Buffer.alloc(0), 4242, 'shellper-id');
    expect(next.resizes).toEqual(['47x30']);
    expect(wide.stands()).toBe(false);
    wide.restore();
    expect(size(session)).toBe('47x30');
  });

  it('the process ending meanwhile ends it', async () => {
    const { session, client } = setup();
    const wide = (await session.widen(168, FAST))!;
    client.emit('exit', { code: 0, signal: null });
    expect(wide.stands()).toBe(false);
    wide.restore();
  });

  it('no nudge, no viewer redraw and no second widening start while it stands; all run after it', async () => {
    const { session, client } = setup();
    const wide = (await session.widen(168, FAST))!;
    expect(await session.nudgeRepaint(NUDGE)).toBe('not-armed');
    expect(await session.redrawForViewer(NUDGE)).toBe('in-flight');
    expect(await session.widen(180, FAST)).toBeNull();
    expect(client.resizes).toEqual(['168x30']);
    wide.restore();
    await wait(20);
    expect(await session.nudgeRepaint(NUDGE)).toBe('drew');
    expect(await session.redrawForViewer(NUDGE)).toBe('drew');
    expect(size(session)).toBe('47x30');
  });

  it('does not start during a nudge or a viewer redraw', async () => {
    const { session } = setup();
    for (const wiggle of [() => session.nudgeRepaint(NUDGE), () => session.redrawForViewer(NUDGE)]) {
      const running = wiggle();
      await wait(0);
      expect(await session.widen(168, FAST)).toBeNull();
      await running;
      expect(size(session)).toBe('47x30');
    }
  });

  it('changes nothing for a terminal that is that wide, an ended process, or a resize that is not sent', async () => {
    const wideAlready = setup(168);
    expect(await wideAlready.session.widen(168, FAST)).toBeNull();
    expect(wideAlready.client.resizes).toEqual([]);

    const dropped = setup();
    dropped.client.landing = [false];
    expect(await dropped.session.widen(168, FAST)).toBeNull();
    expect(size(dropped.session)).toBe('47x30');
    expect(dropped.session.settledSize).toEqual({ cols: 47, rows: 30 });
    expect(dropped.session.pendingSize).toBeNull();

    const ended = setup();
    ended.client.emit('exit', { code: 0, signal: null });
    expect(await ended.session.widen(168, FAST)).toBeNull();
    expect(ended.client.resizes).toEqual([]);
  });
});
