/**
 * Spec 2202: one window holds a terminal's size, or none does. The holder logic on a fake session.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { TerminalSizePayload } from '@cluesmith/codev-types';
import { ATTACH_HOLD_LAPSE_MS, SizeHolder, isAttachViewerId, takeReason, type SizedSession } from '../size-holder.js';

class FakeSession implements SizedSession {
  readonly id = 'term-1';
  cols = 80;
  rows = 24;
  /** While true, a resize does not reach the process (#1482's dropped write). */
  drop = false;
  /** A nudge in flight reports this size instead of the applied one. */
  settling: { cols: number; rows: number } | null = null;
  readonly resizes: Array<[number, number]> = [];
  /** A request that did not land and is still outstanding, as PtySession keeps one (#1482). */
  pendingSize: { cols: number; rows: number } | null = null;

  get settledSize(): { cols: number; rows: number } {
    return this.settling ?? { cols: this.cols, rows: this.rows };
  }

  resize(cols: number, rows: number): boolean {
    this.resizes.push([cols, rows]);
    if (this.drop) {
      this.pendingSize = { cols, rows };
      return false;
    }
    this.pendingSize = null;
    this.cols = cols;
    this.rows = rows;
    return true;
  }
}

describe('SizeHolder (Spec 2202)', () => {
  let session: FakeSession;
  let holder: SizeHolder;
  let logs: string[];
  let now: number;

  /** A window; its `size` frames are collected. */
  function window(kind: 'dashboard' | 'vscode' | 'other' = 'dashboard', label = 'Chrome on macOS') {
    const frames: TerminalSizePayload[] = [];
    const id = holder.addViewer(kind, label, (payload) => frames.push(payload));
    return { id, frames, last: () => frames[frames.length - 1] };
  }

  beforeEach(() => {
    session = new FakeSession();
    logs = [];
    now = Date.parse('2026-12-10T20:00:00.000Z');
    holder = new SizeHolder(session, { clock: () => now, log: (line) => logs.push(line) });
  });

  it('starts with nobody holding the size, set when the terminal was spawned', () => {
    const report = holder.viewersReport();
    expect(report).toEqual({
      cols: 80,
      rows: 24,
      holder: null,
      setBy: { how: 'spawned' },
      setAt: '2026-12-10T20:00:00.000Z',
      viewers: [],
    });
  });

  it('lists a window that has sent no size with wants null, and tells it nothing yet', () => {
    const a = window();
    expect(a.frames).toEqual([]);
    expect(holder.viewersReport().viewers).toEqual([
      { id: a.id, kind: 'dashboard', label: 'Chrome on macOS', wants: null, holds: false },
    ]);
    expect(holder.sizeFor(a.id)).toEqual({ cols: 80, rows: 24, holder: 'none' });
  });

  describe('rule 3: when nobody holds the size, any report takes it', () => {
    it('applies the first report and makes its window the holder', () => {
      const a = window();
      const b = window('vscode', 'VS Code');
      now += 1000;
      expect(holder.report(a.id, 177, 60)).toBe(true);
      expect(session.resizes).toEqual([[177, 60]]);
      expect(a.last()).toEqual({ cols: 177, rows: 60, holder: 'you' });
      expect(b.last()).toEqual({ cols: 177, rows: 60, holder: 'other', by: 'Chrome on macOS' });
      const report = holder.viewersReport();
      expect(report.holder).toEqual({ id: a.id, kind: 'dashboard', label: 'Chrome on macOS' });
      expect(report.setBy).toEqual({ id: a.id, kind: 'dashboard', label: 'Chrome on macOS', how: 'unheld' });
      expect(report.setAt).toBe('2026-12-10T20:00:01.000Z');
      expect(logs).toEqual([`[terminal-size] term-1 177x60 holder=dashboard "Chrome on macOS" (${a.id}): unheld`]);
    });
  });

  describe('rule 1: only the holder\'s reports apply', () => {
    it('records another window\'s report as what it wants, and changes nothing', () => {
      const a = window();
      const b = window('dashboard', 'Safari on iPhone');
      holder.report(a.id, 177, 60);
      const framesBefore = a.frames.length + b.frames.length;
      const logsBefore = logs.length;
      expect(holder.report(b.id, 87, 30)).toBe(true);
      expect(session.resizes).toEqual([[177, 60]]);
      expect(a.frames.length + b.frames.length).toBe(framesBefore);
      expect(logs.length).toBe(logsBefore);
      const viewers = holder.viewersReport().viewers;
      expect(viewers.find((v) => v.id === b.id)).toEqual({
        id: b.id, kind: 'dashboard', label: 'Safari on iPhone', wants: { cols: 87, rows: 30 }, holds: false,
      });
    });

    it('applies the holder\'s own new size as `resized`', () => {
      const a = window();
      holder.report(a.id, 177, 60);
      holder.report(a.id, 174, 60);
      expect(session.resizes).toEqual([[177, 60], [174, 60]]);
      expect(holder.viewersReport().setBy?.how).toBe('resized');
      expect(a.last()).toEqual({ cols: 174, rows: 60, holder: 'you' });
    });

    it('treats the holder re-sending its current size as no change', () => {
      const a = window();
      holder.report(a.id, 177, 60);
      const logsBefore = logs.length;
      holder.report(a.id, 177, 60);
      expect(session.resizes).toEqual([[177, 60]]);
      expect(logs.length).toBe(logsBefore);
    });
  });

  describe('rule 2: using a window takes the size', () => {
    it('takes the size on `take`, recording the reason', () => {
      const a = window();
      const b = window('vscode', 'VS Code');
      holder.report(a.id, 177, 60);
      expect(holder.take(b.id, 87, 30, 'focused')).toBe(true);
      expect(session.resizes).toEqual([[177, 60], [87, 30]]);
      expect(holder.viewersReport().setBy).toEqual({ id: b.id, kind: 'vscode', label: 'VS Code', how: 'focused' });
      expect(a.last()).toEqual({ cols: 87, rows: 30, holder: 'other', by: 'VS Code' });
      expect(b.last()).toEqual({ cols: 87, rows: 30, holder: 'you' });
      holder.take(a.id, 177, 60, 'asked');
      expect(holder.viewersReport().setBy?.how).toBe('asked');
      expect(logs[logs.length - 1]).toBe(`[terminal-size] term-1 177x60 holder=dashboard "Chrome on macOS" (${a.id}): asked`);
    });

    it('treats a take by the holder at its current size as no change', () => {
      const a = window();
      holder.take(a.id, 100, 30, 'focused');
      const logsBefore = logs.length;
      holder.take(a.id, 100, 30, 'focused');
      expect(logs.length).toBe(logsBefore);
      expect(session.resizes).toEqual([[100, 30]]);
    });

    it('typing takes the size at the size the window last reported', () => {
      const a = window();
      const b = window();
      holder.report(a.id, 177, 60);
      holder.report(b.id, 87, 30);
      holder.input(b.id);
      expect(session.resizes).toEqual([[177, 60], [87, 30]]);
      expect(holder.viewersReport().setBy?.how).toBe('typed');
      expect(holder.viewersReport().holder?.id).toBe(b.id);
    });

    it('typing in a window that has sent no size takes it at the current size; its first report applies', () => {
      const a = window();
      const b = window();
      holder.report(a.id, 177, 60);
      holder.input(b.id);
      expect(session.resizes).toEqual([[177, 60]]);
      expect(holder.viewersReport().holder?.id).toBe(b.id);
      expect(b.last()).toEqual({ cols: 177, rows: 60, holder: 'you' });
      holder.report(b.id, 87, 30);
      expect(session.resizes).toEqual([[177, 60], [87, 30]]);
      expect(holder.viewersReport().setBy?.how).toBe('resized');
    });

    it('typing in the window that holds the size changes nothing', () => {
      const a = window();
      holder.report(a.id, 177, 60);
      const logsBefore = logs.length;
      holder.input(a.id);
      expect(logs.length).toBe(logsBefore);
    });

    it('two takes arriving together: the last holds, and both are told', () => {
      const a = window();
      const b = window();
      holder.take(a.id, 120, 40, 'focused');
      holder.take(b.id, 90, 30, 'focused');
      expect(holder.viewersReport().holder?.id).toBe(b.id);
      expect(a.last()).toEqual({ cols: 90, rows: 30, holder: 'other', by: 'Chrome on macOS' });
      expect(b.last()).toEqual({ cols: 90, rows: 30, holder: 'you' });
    });
  });

  describe('rule 5: the holder leaving lets go', () => {
    it('leaves nobody holding and the size unchanged, and tells the others', () => {
      const a = window();
      const b = window();
      holder.report(a.id, 177, 60);
      holder.removeViewer(a.id);
      expect(session.resizes).toEqual([[177, 60]]);
      expect(b.last()).toEqual({ cols: 177, rows: 60, holder: 'none' });
      const report = holder.viewersReport();
      expect(report.holder).toBeNull();
      expect(report.setBy).toEqual({ how: 'left' });
      expect(report.viewers.map((v) => v.id)).toEqual([b.id]);
      expect(logs[logs.length - 1]).toBe('[terminal-size] term-1 177x60 holder=none: left');
      // The next report takes it.
      holder.report(b.id, 87, 30);
      expect(holder.viewersReport().setBy?.how).toBe('unheld');
    });

    it('a window that did not hold the size leaving is not an event', () => {
      const a = window();
      const b = window();
      holder.report(a.id, 177, 60);
      const logsBefore = logs.length;
      holder.removeViewer(b.id);
      holder.removeViewer(b.id);
      expect(logs.length).toBe(logsBefore);
      expect(holder.viewersReport().holder?.id).toBe(a.id);
    });

    it('ignores a window that has already left', () => {
      const a = window();
      holder.removeViewer(a.id);
      expect(holder.report(a.id, 100, 30)).toBe(false);
      expect(holder.take(a.id, 100, 30, 'asked')).toBe(false);
      holder.input(a.id);
      expect(session.resizes).toEqual([]);
    });
  });

  describe('a REST resize that names no window', () => {
    it('sets the size and leaves nobody holding it', () => {
      const a = window();
      holder.report(a.id, 177, 60);
      expect(holder.apiResize(100, 30)).toBe(true);
      expect(session.resizes).toEqual([[177, 60], [100, 30]]);
      expect(holder.viewersReport().holder).toBeNull();
      expect(holder.viewersReport().setBy).toEqual({ how: 'api' });
      expect(a.last()).toEqual({ cols: 100, rows: 30, holder: 'none' });
    });

    it('says when the process did not take it, and the size stays', () => {
      session.drop = true;
      expect(holder.apiResize(100, 30)).toBe(false);
      expect(holder.viewersReport().cols).toBe(80);
    });

    it('rejects a size out of range without changing anything', () => {
      expect(holder.apiResize(0, 30)).toBe('invalid');
      expect(holder.apiResize(100.5, 30)).toBe('invalid');
      expect(session.resizes).toEqual([]);
      expect(holder.viewersReport().setBy).toEqual({ how: 'spawned' });
    });
  });

  describe('bounds', () => {
    it.each([
      [1, 24], [1001, 24], [80, 0], [80, 501], [80.5, 24], ['80', 24], [Number.NaN, 24], [null, null],
    ])('ignores and logs %s x %s', (cols, rows) => {
      const a = window();
      expect(holder.report(a.id, cols, rows)).toBe(false);
      expect(holder.take(a.id, cols, rows, 'asked')).toBe(false);
      expect(session.resizes).toEqual([]);
      expect(holder.viewersReport().viewers[0].wants).toBeNull();
      expect(logs.length).toBe(2);
      expect(logs[0]).toMatch(/^\[terminal-size\] term-1 ignored resize .* from dashboard "Chrome on macOS" \(v1\): out of range$/);
    });

    it.each([[2, 1], [1000, 500]])('accepts the edge %s x %s', (cols, rows) => {
      const a = window();
      expect(holder.report(a.id, cols, rows)).toBe(true);
      expect(session.resizes).toEqual([[cols, rows]]);
    });
  });

  describe('the session changing its own size', () => {
    it('a dropped resize leaves the real size, told as it is; re-applied later as `reapplied`', () => {
      const a = window();
      session.drop = true;
      holder.take(a.id, 120, 40, 'asked');
      expect(holder.viewersReport()).toMatchObject({ cols: 80, rows: 24, holder: { id: a.id } });
      expect(a.last()).toEqual({ cols: 80, rows: 24, holder: 'you' });
      // The change line names only the real size: the drop is logged on its own (#1482's diagnostic).
      expect(logs).toContain('[terminal-size] term-1 resize to 120x40 dropped (no live process or a dropped write): still 80x24 until it is re-applied');
      // attachShellper re-asserts the outstanding request (#1482).
      session.drop = false;
      session.resize(120, 40);
      holder.noteGeometry('reapplied');
      expect(holder.viewersReport().setBy).toEqual({ how: 'reapplied' });
      expect(holder.viewersReport().holder?.id).toBe(a.id);
      expect(a.last()).toEqual({ cols: 120, rows: 40, holder: 'you' });
    });

    it('logs a dropped resize on every path a window or attach takes, and nothing when it lands', () => {
      const a = window();
      const b = window();
      session.drop = true;
      holder.report(a.id, 100, 30);
      holder.report(a.id, 101, 30);
      holder.input(b.id);
      holder.attachTake('run-1', 90, 20);
      const dropped = logs.filter((line) => line.includes(' dropped '));
      expect(dropped.map((line) => line.split(' dropped ')[0])).toEqual([
        '[terminal-size] term-1 resize to 100x30',
        '[terminal-size] term-1 resize to 101x30',
        '[terminal-size] term-1 resize to 90x20',
      ]);
      session.drop = false;
      logs.length = 0;
      holder.report(a.id, 100, 30);
      expect(logs.some((line) => line.includes(' dropped '))).toBe(false);
    });

    describe('the holder returning to the applied size replaces a request that did not land', () => {
      // 80x24 applied; the holder asks 120x40 and it is dropped (outstanding); it goes back to
      // 80x24. Unless that replaces the request, the next attach re-applies 120x40 over it (#1482).
      it('on a window\'s resize: the request is replaced, no event', () => {
        const a = window();
        holder.report(a.id, 80, 24);
        session.drop = true;
        holder.report(a.id, 120, 40);
        expect(session.pendingSize).toEqual({ cols: 120, rows: 40 });
        session.drop = false;
        const events = logs.length;
        const frames = a.frames.length;
        holder.report(a.id, 80, 24);
        expect(session.pendingSize).toBeNull();
        expect(session.resizes[session.resizes.length - 1]).toEqual([80, 24]);
        expect(logs.length).toBe(events);
        expect(a.frames.length).toBe(frames);
        expect(holder.viewersReport()).toMatchObject({ cols: 80, rows: 24, holder: { id: a.id } });
      });

      it('on a take by the holder: the request is replaced, no event', () => {
        const a = window();
        holder.take(a.id, 80, 24, 'focused');
        session.drop = true;
        holder.take(a.id, 120, 40, 'asked');
        session.drop = false;
        const events = logs.length;
        holder.take(a.id, 80, 24, 'focused');
        expect(session.pendingSize).toBeNull();
        expect(logs.length).toBe(events);
      });

      it('on an afx attach take by the holding run: the request is replaced, no event', () => {
        holder.attachTake('run-1', 80, 24);
        session.drop = true;
        expect(holder.attachTake('run-1', 120, 40)).toBe(false);
        session.drop = false;
        const events = logs.length;
        expect(holder.attachTake('run-1', 80, 24)).toBe(true);
        expect(session.pendingSize).toBeNull();
        expect(logs.length).toBe(events);
      });

      it('while the process is still unreachable, the request becomes the holder\'s size', () => {
        const a = window();
        holder.report(a.id, 80, 24);
        session.drop = true;
        holder.report(a.id, 120, 40);
        holder.report(a.id, 80, 24);
        expect(session.pendingSize).toEqual({ cols: 80, rows: 24 });
      });

      it('a size equal to both the applied size and the outstanding request sends nothing', () => {
        const a = window();
        holder.report(a.id, 80, 24);
        session.pendingSize = { cols: 80, rows: 24 };
        const sent = session.resizes.length;
        holder.report(a.id, 80, 24);
        holder.take(a.id, 80, 24, 'focused');
        expect(session.resizes.length).toBe(sent);
      });
    });

    it('adoption is an event with no window, and keeps the holder', () => {
      const a = window();
      holder.report(a.id, 120, 40);
      session.cols = 100;
      holder.noteGeometry('adopted');
      expect(holder.viewersReport().setBy).toEqual({ how: 'adopted' });
      expect(a.last()).toEqual({ cols: 100, rows: 40, holder: 'you' });
      expect(logs[logs.length - 1]).toBe(`[terminal-size] term-1 100x40 holder=dashboard "Chrome on macOS" (${a.id}): adopted`);
    });

    it('a failed nudge restore tells every window the real size without an event', () => {
      const a = window();
      holder.report(a.id, 120, 40);
      const logsBefore = logs.length;
      session.rows = 39;
      holder.noteGeometry('restore-failed');
      expect(a.last()).toEqual({ cols: 120, rows: 39, holder: 'you' });
      expect(logs.length).toBe(logsBefore);
      expect(holder.viewersReport().setBy?.how).toBe('unheld');
    });

    it('during a nudge, windows are told the size it restores to', () => {
      const a = window();
      holder.report(a.id, 120, 40);
      session.rows = 39;
      session.settling = { cols: 120, rows: 40 };
      expect(holder.sizeFor(a.id)).toEqual({ cols: 120, rows: 40, holder: 'you' });
      expect(holder.viewersReport()).toMatchObject({ cols: 120, rows: 40 });
    });
  });

  describe('afx attach: a holder with no connection', () => {
    const ATTACH = { id: 'attach:4242-ab12', kind: 'attach', label: 'afx attach' };

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('takes the size as `attach:<id>`, tells every window, and is not listed as a window', () => {
      const a = window();
      holder.report(a.id, 177, 60);
      expect(holder.attachTake('4242-ab12', 120, 40)).toBe(true);
      expect(session.resizes).toEqual([[177, 60], [120, 40]]);
      expect(a.last()).toEqual({ cols: 120, rows: 40, holder: 'other', by: 'afx attach' });
      const report = holder.viewersReport();
      expect(report.holder).toEqual(ATTACH);
      expect(report.setBy).toEqual({ ...ATTACH, how: 'asked' });
      expect(report.viewers.map((v) => [v.id, v.holds])).toEqual([[a.id, false]]);
      expect(logs[logs.length - 1]).toBe('[terminal-size] term-1 120x40 holder=attach "afx attach" (attach:4242-ab12): asked');
    });

    it('its own window resizing is `resized`; a take at the size it has is no event', () => {
      const a = window();
      holder.attachTake('4242-ab12', 120, 40);
      holder.attachTake('4242-ab12', 100, 30);
      expect(holder.viewersReport().setBy?.how).toBe('resized');
      const framesBefore = a.frames.length;
      const logsBefore = logs.length;
      expect(holder.attachTake('4242-ab12', 100, 30)).toBe(true);
      expect(session.resizes).toEqual([[120, 40], [100, 30]]);
      expect(a.frames.length).toBe(framesBefore);
      expect(logs.length).toBe(logsBefore);
    });

    it('while it holds, a window\'s report is only recorded; using a window takes it back', () => {
      const a = window();
      holder.attachTake('4242-ab12', 120, 40);
      holder.report(a.id, 177, 60);
      expect(session.resizes).toEqual([[120, 40]]);
      expect(holder.viewersReport().holder).toEqual(ATTACH);
      holder.take(a.id, 177, 60, 'focused');
      expect(holder.viewersReport().holder?.id).toBe(a.id);
      expect(a.last()).toEqual({ cols: 177, rows: 60, holder: 'you' });
      // Its hold is over, so nothing lapses later.
      vi.advanceTimersByTime(ATTACH_HOLD_LAPSE_MS);
      expect(holder.viewersReport().holder?.id).toBe(a.id);
      expect(logs.map((line) => line.split(': ').pop())).toEqual(['asked', 'focused']);
    });

    it('says whether an attach holds it: until a window takes it, it lapses, or the size is taken again (Spec 2320)', () => {
      const a = window();
      holder.report(a.id, 177, 60);
      expect(holder.heldByAttach).toBe(false);
      holder.attachTake('4242-ab12', 120, 40);
      expect(holder.heldByAttach).toBe(true);
      holder.input(a.id);
      expect(holder.heldByAttach).toBe(false);
      holder.attachTake('4242-ab12', 120, 40);
      expect(holder.heldByAttach).toBe(true);
      vi.advanceTimersByTime(ATTACH_HOLD_LAPSE_MS);
      expect(holder.heldByAttach).toBe(false);
    });

    it('typing in a window takes it from attach too', () => {
      const a = window();
      holder.report(a.id, 177, 60);
      holder.attachTake('4242-ab12', 120, 40);
      holder.input(a.id);
      expect(holder.viewersReport().holder?.id).toBe(a.id);
      expect(session.resizes).toEqual([[177, 60], [120, 40], [177, 60]]);
    });

    it('releasing lets go: nobody holds, the size stays, every window is told', () => {
      const a = window();
      holder.attachTake('4242-ab12', 120, 40);
      holder.release('4242-ab12');
      expect(session.resizes).toEqual([[120, 40]]);
      expect(a.last()).toEqual({ cols: 120, rows: 40, holder: 'none' });
      expect(holder.viewersReport()).toMatchObject({ holder: null, setBy: { how: 'left' } });
      expect(logs[logs.length - 1]).toBe('[terminal-size] term-1 120x40 holder=none: left');
      // The next window to report takes it (rule 3), and no lapse follows.
      holder.report(a.id, 177, 60);
      vi.advanceTimersByTime(ATTACH_HOLD_LAPSE_MS);
      expect(logs.map((line) => line.split(': ').pop())).toEqual(['asked', 'left', 'unheld']);
    });

    it('a release by a run that does not hold the size, or a second release, changes nothing', () => {
      const a = window();
      holder.report(a.id, 177, 60);
      const logsBefore = logs.length;
      holder.release('4242-ab12');
      holder.attachTake('4242-ab12', 120, 40);
      holder.release('4242-ab12');
      holder.release('4242-ab12');
      expect(logs.slice(logsBefore).map((line) => line.split(': ').pop())).toEqual(['asked', 'left']);
    });

    it('lapses ten minutes after its last take, and every take restarts the ten minutes', () => {
      const a = window();
      holder.attachTake('4242-ab12', 120, 40);
      vi.advanceTimersByTime(ATTACH_HOLD_LAPSE_MS - 60_000);
      holder.attachTake('4242-ab12', 120, 40); // typing: the same size
      vi.advanceTimersByTime(ATTACH_HOLD_LAPSE_MS - 1);
      expect(holder.viewersReport().holder).toEqual(ATTACH);
      vi.advanceTimersByTime(1);
      expect(holder.viewersReport()).toMatchObject({ cols: 120, rows: 40, holder: null, setBy: { how: 'lapsed' } });
      expect(a.last()).toEqual({ cols: 120, rows: 40, holder: 'none' });
      expect(logs[logs.length - 1]).toBe('[terminal-size] term-1 120x40 holder=none: lapsed');
      expect(session.resizes).toEqual([[120, 40]]);
    });

    it('a second attach run taking the size ends the first one\'s hold and lapse', () => {
      holder.attachTake('run-a', 120, 40);
      vi.advanceTimersByTime(5 * 60_000);
      holder.attachTake('run-b', 100, 30);
      vi.advanceTimersByTime(5 * 60_000); // run-a's ten minutes
      expect(holder.viewersReport().holder?.id).toBe('attach:run-b');
      holder.release('run-a');
      expect(holder.viewersReport().holder?.id).toBe('attach:run-b');
      vi.advanceTimersByTime(5 * 60_000); // run-b's ten minutes
      expect(holder.viewersReport()).toMatchObject({ holder: null, setBy: { how: 'lapsed' } });
    });

    it('an attach id never names a connected window, even one spelled the same', () => {
      const a = window();
      expect(a.id).toBe('v1');
      holder.attachTake('v1', 120, 40);
      expect(a.last()).toEqual({ cols: 120, rows: 40, holder: 'other', by: 'afx attach' });
      expect(holder.viewersReport().viewers).toEqual([
        { id: 'v1', kind: 'dashboard', label: 'Chrome on macOS', wants: null, holds: false },
      ]);
      // The window leaving is not the attach run leaving, and the attach run leaving is not the window.
      holder.release('v1');
      expect(holder.viewersReport().viewers.map((v) => v.id)).toEqual(['v1']);
      holder.attachTake('v1', 120, 40);
      holder.removeViewer('v1');
      expect(holder.viewersReport().holder?.id).toBe('attach:v1');
    });

    it('a size out of range is ignored and logged', () => {
      expect(holder.attachTake('4242-ab12', 0, 40)).toBe('invalid');
      expect(holder.attachTake('4242-ab12', 120.5, 40)).toBe('invalid');
      expect(session.resizes).toEqual([]);
      expect(holder.viewersReport()).toMatchObject({ holder: null, setBy: { how: 'spawned' } });
      expect(logs).toEqual([
        '[terminal-size] term-1 ignored take 0x40 from attach (attach:4242-ab12): out of range',
        '[terminal-size] term-1 ignored take 120.5x40 from attach (attach:4242-ab12): out of range',
      ]);
      vi.advanceTimersByTime(ATTACH_HOLD_LAPSE_MS);
      expect(logs.length).toBe(2);
    });

    it('a size the process did not take: it holds, says so, and windows are told the real size', () => {
      const a = window();
      session.drop = true;
      expect(holder.attachTake('4242-ab12', 120, 40)).toBe(false);
      expect(holder.viewersReport()).toMatchObject({ cols: 80, rows: 24, holder: ATTACH });
      expect(a.last()).toEqual({ cols: 80, rows: 24, holder: 'other', by: 'afx attach' });
    });

    it('nothing lapses after the session is gone', () => {
      holder.attachTake('4242-ab12', 120, 40);
      holder.dispose();
      vi.advanceTimersByTime(ATTACH_HOLD_LAPSE_MS);
      expect(logs.map((line) => line.split(': ').pop())).toEqual(['asked']);
    });

    it.each([
      ['4242-ab12', true], ['a', true], ['A_z-0', true], ['x'.repeat(64), true],
      ['', false], ['x'.repeat(65), false], ['attach:1', false], ['a b', false], ['a/b', false], ['é', false],
      [42, false], [undefined, false], [null, false],
    ])('isAttachViewerId(%j) is %s', (value, expected) => {
      expect(isAttachViewerId(value)).toBe(expected);
    });
  });

  it('one log line and one frame per window for each event', () => {
    const a = window();
    const b = window();
    holder.report(a.id, 177, 60); // unheld
    holder.report(b.id, 87, 30); // recorded only
    holder.take(b.id, 87, 30, 'focused'); // focused
    holder.input(a.id); // typed
    holder.removeViewer(a.id); // left
    expect(logs.map((line) => line.split(': ').pop())).toEqual(['unheld', 'focused', 'typed', 'left']);
    expect(a.frames.length).toBe(3);
    expect(b.frames.length).toBe(4);
  });

  it('a take reason other than focused or asked counts as asked', () => {
    expect(takeReason('focused')).toBe('focused');
    expect(takeReason('asked')).toBe('asked');
    expect(takeReason(undefined)).toBe('asked');
    expect(takeReason('typed')).toBe('asked');
    expect(takeReason(1)).toBe('asked');
  });
});
