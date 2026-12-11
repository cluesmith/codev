/**
 * Issue #2210 on a real PtySession: a window's redraw (Refresh, or a window opening on a picture that
 * cannot be the app's) clears the screen just before the app draws in place again, in Tower's screen
 * copy and every window alike: erased, when the app redraws its whole screen from the top, and pushed
 * into the scrollback first when it redraws only part; it never runs while a person types, nor twice
 * within a few seconds; and a screen Tower rebuilt from a replay is known as one until the app has
 * drawn at a new size.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import {
  PtySession,
  REPAINT_NUDGE_TIMING,
  VIEWER_REDRAW_GAP_MS,
  VIEWER_REDRAW_INPUT_PAUSE_MS,
  drawsInPlace,
  howItRedraws,
  redrawAnswer,
  type RepaintNudgeTiming,
} from '../pty-session.js';
import type { IShellperClient } from '../shellper-client.js';
import { SessionScreen } from '../session-screen.js';

const FAST: RepaintNudgeTiming = { firstOutputMs: 60, quietMs: 15, maxMs: 400, restoreRetryMs: [10, 10, 10] };

interface FakeClient extends IShellperClient {
  resizeCalls: string[];
  /** The app's answer to each resize, written on a later tick; several chunks arrive one after another. */
  answer: ((cols: number, rows: number) => string | string[]) | null;
}

function makeClient(cols: number, rows: number): FakeClient {
  const client = new EventEmitter() as unknown as FakeClient;
  client.resizeCalls = [];
  client.answer = null;
  Object.defineProperty(client, 'lastDataAt', { get: () => 0 });
  Object.defineProperty(client, 'connected', { get: () => true });
  Object.defineProperty(client, 'welcomeCols', { get: () => cols });
  Object.defineProperty(client, 'welcomeRows', { get: () => rows });
  client.write = () => true;
  client.resize = (c: number, r: number) => {
    client.resizeCalls.push(`${c}x${r}`);
    const answer = client.answer;
    if (answer) {
      const chunks = ([] as string[]).concat(answer(c, r));
      chunks.forEach((chunk, i) => setTimeout(() => client.emit('data', Buffer.from(chunk)), 5 + i));
    }
    return true;
  };
  return client;
}

function makeSession(cols = 40, rows = 6, clock?: () => number): PtySession {
  return new PtySession({
    id: 'sess-redraw', command: '', args: [], cols, rows, clock,
    cwd: os.tmpdir(), env: {}, label: 'test', logDir: os.tmpdir(), diskLogEnabled: false,
  });
}

/** A session Tower launched, with a window attached; `seen` is everything the window was sent. */
function launched(cols = 40, rows = 6, clock?: () => number): { session: PtySession; client: FakeClient; seen: () => string } {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const session = makeSession(cols, rows, clock);
  const client = makeClient(cols, rows);
  session.attachShellper(client, Buffer.alloc(0), 1);
  let sent = '';
  session.addClient({ send: (data) => { sent += String(data); } });
  return { session, client, seen: () => sent };
}

/** The screen copy's rows: the scrollback, then the screen. */
async function screenOf(session: PtySession): Promise<{ scrollback: string[]; screen: string[] }> {
  const { term } = await session.gateScreen!.read();
  const buffer = term.buffer.active;
  const line = (i: number) => buffer.getLine(i)?.translateToString(true) ?? '';
  return {
    scrollback: Array.from({ length: buffer.baseY }, (_, i) => line(i)),
    screen: Array.from({ length: term.rows }, (_, i) => line(buffer.baseY + i)),
  };
}

/**
 * Ink's way: hide the cursor (every render), erase the lines drawn last time, bottom up, then draw the
 * frame (newlines as the PTY sends them).
 */
const inkFrame = (lines: string[], drawnBefore: number) =>
  '\x1b[?25l' + '\x1b[2K\x1b[1A'.repeat(drawnBefore - 1) + '\x1b[2K\x1b[G' + lines.join('\r\n');

/**
 * The shape of Claude Code's answer to a resize (bytes made up here): hide the cursor, a move along
 * and down the row it was on, then home, and every row erased and drawn again, top to bottom, never
 * scrolling.
 */
const wholeFrame = (lines: string[], rows: number) =>
  '\x1b[?25l\x1b[2D\x1b[1B\x1b[H' +
  Array.from({ length: rows }, (_, i) => `\x1b[2K${lines[i] ?? ''}`).join('\x1b[1B\r');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('drawsInPlace (Issue #2210)', () => {
  it('names the output of an app drawing over what it drew before', () => {
    expect(drawsInPlace(inkFrame(['a', 'b'], 3))).toBe(true);
    expect(drawsInPlace('\x1b[?2026h frame')).toBe(true);
    expect(drawsInPlace('\x1b[?25l\x1b[2K')).toBe(true);
    expect(drawsInPlace('\x1b[?1049h')).toBe(true);
    expect(drawsInPlace('\x1b[5;1Hpanel')).toBe(true);
    expect(drawsInPlace('\x1b[Hpanel')).toBe(true);
    expect(drawsInPlace('\x1b[5Hpanel')).toBe(true);
    expect(drawsInPlace('\x1b[5dpanel')).toBe(true);
    expect(drawsInPlace('\x1b[2J')).toBe(true);
    expect(drawsInPlace('\x1b[2A')).toBe(true);
  });

  it('does not name a shell redrawing its prompt, or plain output', () => {
    expect(drawsInPlace('\r\x1b[K$ ')).toBe(false);
    expect(drawsInPlace('\x1b[1A\r\x1b[J~/ws\r\n$ ')).toBe(false);
    expect(drawsInPlace('a line of output\r\n')).toBe(false);
    expect(drawsInPlace('\x1b[32mgreen\x1b[0m')).toBe(false);
  });
});

describe('redrawAnswer (Issue #2210)', () => {
  it('output that changes nothing on the screen leaves the clear waiting', () => {
    expect(redrawAnswer('\x1b]0;a title\x07')).toBe('inert');
    expect(redrawAnswer('\x1b]2;a title\x1b\\\x1b[0m\x07')).toBe('inert');
    expect(redrawAnswer('\x1b[?2004h\x1b[?2026l')).toBe('inert');
    expect(redrawAnswer('')).toBe('inert');
  });

  it('leaving a screen, origin mode and text are other output', () => {
    expect(redrawAnswer('\x1b[?1049l')).toBe('other');
    expect(redrawAnswer('\x1b[?6h')).toBe('other');
    expect(redrawAnswer('\x1b[?25;1049l')).toBe('other');
    expect(redrawAnswer('\x1b]0;t\x07text')).toBe('other');
    expect(redrawAnswer('\r\x1b[K$ ')).toBe('other');
  });

  it('drawing in place wins whatever comes with it', () => {
    expect(redrawAnswer('\x1b]0;t\x07\x1b[?2026h')).toBe('draws');
  });
});

describe('howItRedraws (Issue #2210)', () => {
  it('an app that sends the cursor home or erases the screen before it moves up or writes redraws all of it', () => {
    expect(howItRedraws(wholeFrame(['frame'], 6))).toBe('whole');
    expect(howItRedraws('\x1b]0;a title\x07\x1b[?2026h\x1b[38;5;1m\x1b[>4;2m\x1b[1;1Hframe')).toBe('whole');
    expect(howItRedraws('\x1b[2J\x1b[3J\x1b[Hframe')).toBe('whole');
    expect(howItRedraws('\r\x1b[2C\x1b[;Hframe')).toBe('whole');
  });

  it('an app that moves up or writes first redraws part, and so does one that places a row or switches screen', () => {
    expect(howItRedraws(inkFrame(['frame'], 3))).toBe('part');
    expect(howItRedraws('frame\x1b[H')).toBe('part');
    expect(howItRedraws('\r\nframe')).toBe('part');
    expect(howItRedraws('\x1b[5;1Hpanel')).toBe('part');
    expect(howItRedraws('\x1b[1;5Hpanel')).toBe('part');
    expect(howItRedraws('\x1b[?1049h\x1b[H')).toBe('part');
    // An erase before the home: the app has begun to draw, and may keep rows it does not erase.
    expect(howItRedraws('\x1b[?25l\x1b[2K\x1b[Hheader')).toBe('part');
  });

  it('output that settles neither leaves it open', () => {
    expect(howItRedraws('\x1b[?25l\x1b[2D\x1b[4B')).toBe('undecided');
    expect(howItRedraws('')).toBe('undecided');
  });
});

describe('PtySession.redrawForViewer clears before the app draws in place (Issue #2210)', () => {
  it('rows of an earlier frame go into the scrollback; the app\'s new frame is the screen, in the copy and every window', async () => {
    const { session, client, seen } = launched();
    // A narrowing left the top of an older frame above the app's current one.
    client.emit('data', Buffer.from('left over 1\r\nleft over 2\r\n' + inkFrame(['frame A', '> ready'], 1)));
    expect((await screenOf(session)).screen.slice(0, 4)).toEqual(['left over 1', 'left over 2', 'frame A', '> ready']);

    client.answer = () => inkFrame(['frame B', '> ready'], 2);
    expect(await session.redrawForViewer(FAST)).toBe('drew');
    expect(client.resizeCalls).toEqual(['40x5', '40x6']);

    const after = await screenOf(session);
    expect(after.screen.filter(Boolean)).toEqual(['frame B', '> ready']);
    expect(after.scrollback.filter(Boolean)).toEqual(['left over 1', 'left over 2', 'frame A', '> ready']);
    // The window was sent the same bytes: the clear, then the app's answer.
    const clearAt = seen().indexOf('\x1b[2J');
    expect(clearAt).toBeGreaterThan(0);
    expect(seen().indexOf('frame B')).toBeGreaterThan(clearAt);
  });

  it('an answer whose first sequence is cut across two chunks is still cleared for, once', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('left over\r\n' + inkFrame(['frame A'], 1)));
    const frame = inkFrame(['frame B'], 1);
    client.answer = () => [frame.slice(0, 4), frame.slice(4)];
    expect(await session.redrawForViewer(FAST)).toBe('drew');
    const after = await screenOf(session);
    expect(after.screen.filter(Boolean)).toEqual(['frame B']);
    expect(after.scrollback.filter(Boolean)).toEqual(['left over', 'frame A']);
    expect(seen().split('\x1b[2J')).toHaveLength(2);
    expect(seen()).toContain(frame);
  });

  it('a title the app sets first does not cost the clear', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('left over\r\n' + inkFrame(['frame A'], 1)));
    client.answer = () => ['\x1b]0;working\x07', inkFrame(['frame B'], 1)];
    await session.redrawForViewer(FAST);
    expect((await screenOf(session)).screen.filter(Boolean)).toEqual(['frame B']);
    expect(seen()).toContain('\x1b]0;working\x07');
  });

  it('a title whose terminator is cut between its ESC and its backslash does not cost the clear', async () => {
    const { session, client } = launched();
    client.emit('data', Buffer.from('left over\r\n' + inkFrame(['frame A'], 1)));
    client.answer = () => ['\x1b]0;working\x1b', '\\' + inkFrame(['frame B'], 1)];
    await session.redrawForViewer(FAST);
    const after = await screenOf(session);
    expect(after.screen.filter(Boolean)).toEqual(['frame B']);
    expect(after.scrollback.filter(Boolean)).toEqual(['left over', 'frame A']);
  });

  it('a sequence held back when nothing follows it goes out at the end of the redraw', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('text\r\n'));
    client.answer = (_cols, rows) => (rows === 5 ? '\x1b]0;unfinished' : []); // the shrink's answer only
    await session.redrawForViewer(FAST);
    expect(seen().endsWith('\x1b]0;unfinished')).toBe(true);
    client.emit('data', Buffer.from('\x07more'));
    await screenOf(session);
    expect(seen().endsWith('\x1b]0;unfinished\x07more')).toBe(true);
    expect(seen()).not.toContain('\x1b[2J');
  });

  it('the cursor stays where the app left it, so a frame drawn up from it lands where it was', async () => {
    const { session, client } = launched();
    client.emit('data', Buffer.from('one\r\ntwo\r\nthree'));
    const before = (await session.gateScreen!.read()).term.buffer.active;
    const at = { x: before.cursorX, y: before.cursorY };
    client.answer = () => '\x1b[?25l';
    await session.redrawForViewer(FAST);
    const after = (await session.gateScreen!.read()).term.buffer.active;
    expect({ x: after.cursorX, y: after.cursorY }).toEqual(at);
  });

  it('an app that redraws its whole screen from the top gets the screen erased, and no copy of it goes into the scrollback', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('earlier output\r\n'.repeat(8) + wholeFrame(['frame A', '> ready'], 6)));
    const before = await screenOf(session);
    client.answer = () => wholeFrame(['frame B', '> ready'], 6);
    for (let i = 0; i < 3; i += 1) expect(await session.redrawForViewer(FAST)).toBe('drew');
    const after = await screenOf(session);
    expect(after.screen.filter(Boolean)).toEqual(['frame B', '> ready']);
    expect(after.scrollback).toEqual(before.scrollback);
    expect(seen().split('\x1b[2J')).toHaveLength(4);
  });

  it('a whole redraw cut across chunks before its home arrives still gets the erase, not the push', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('earlier output\r\n'.repeat(8) + wholeFrame(['frame A'], 6)));
    const before = await screenOf(session);
    const frame = wholeFrame(['frame B'], 6);
    const home = frame.indexOf('\x1b[H');
    client.answer = () => [frame.slice(0, home - 4), frame.slice(home - 4, home + 1), frame.slice(home + 1)];
    expect(await session.redrawForViewer(FAST)).toBe('drew');
    const after = await screenOf(session);
    expect(after.screen.filter(Boolean)).toEqual(['frame B']);
    expect(after.scrollback).toEqual(before.scrollback);
    expect(seen()).toContain(frame);
  });

  it('a whole redraw cut inside a sequence with a private marker still gets the erase', async () => {
    const { session, client } = launched();
    client.emit('data', Buffer.from('earlier output\r\n'.repeat(8) + wholeFrame(['frame A'], 6)));
    const before = await screenOf(session);
    client.answer = () => ['\x1b[?25l\x1b[>4;', '2m' + wholeFrame(['frame B'], 6)];
    await session.redrawForViewer(FAST);
    expect((await screenOf(session)).scrollback).toEqual(before.scrollback);
  });

  it('an answer that draws in place but never shows how is pushed, at the end of the redraw', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('left over\r\n'));
    client.answer = (_cols, rows) => (rows === 5 ? '\x1b[?25l\x1b[1B' : []);
    await session.redrawForViewer(FAST);
    expect(seen().endsWith('\x1b[2J\x1b[2;1H\x1b[?25l\x1b[1B')).toBe(true);
    expect((await screenOf(session)).scrollback.filter(Boolean)).toEqual(['left over']);
  });

  it('an answer that shows nothing for longer than the hold is pushed at once', async () => {
    const { session, client } = launched();
    client.emit('data', Buffer.from('left over\r\n'));
    client.answer = () => ['\x1b[?25l' + '\x1b[1B'.repeat(150), '\x1b[Hframe'];
    await session.redrawForViewer(FAST);
    expect((await screenOf(session)).scrollback.filter(Boolean)).toEqual(['left over']);
  });

  it('on the alternate screen the screen is erased, with no scrollback to fill', async () => {
    const { session, client } = launched();
    client.emit('data', Buffer.from('\x1b[?1049h\x1b[1;1Hstale row\x1b[4;1Hpanel'));
    client.answer = () => '\x1b[4;1Hpanel again';
    await session.redrawForViewer(FAST);
    const { screen } = await screenOf(session);
    expect(screen.filter(Boolean)).toEqual(['panel again']);
  });

  it('an answer that does not draw in place clears nothing: a shell keeps its screen', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('$ ls\r\nfile-a  file-b\r\n$ '));
    client.answer = () => '\r\x1b[K$ ';
    await session.redrawForViewer(FAST);
    expect(seen()).not.toContain('\x1b[2J');
    expect((await screenOf(session)).screen.slice(0, 3)).toEqual(['$ ls', 'file-a  file-b', '$ ']);
  });

  it('an app that answers nothing keeps its screen, and its next output is not cleared for', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('keep me\r\n'));
    expect(await session.redrawForViewer(FAST)).toBe('silent');
    client.emit('data', Buffer.from(inkFrame(['later'], 2)));
    await screenOf(session);
    expect(seen()).not.toContain('\x1b[2J');
  });

  it('clears nothing while the app is in the middle of an escape sequence', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('text\x1b[3'));
    client.answer = () => '1m' + inkFrame(['frame'], 2);
    await session.redrawForViewer(FAST);
    expect(seen()).not.toContain('\x1b[2J');
  });

  it('clears nothing inside a scrolling region', async () => {
    const { session, client, seen } = launched();
    client.emit('data', Buffer.from('\x1b[2;5rregion'));
    client.answer = () => inkFrame(['frame'], 2);
    await session.redrawForViewer(FAST);
    expect(seen()).not.toContain('\x1b[2J');
  });
});

describe('PtySession.requestRedraw bounds (Issue #2210)', () => {
  it('waits until nobody has typed for a moment, then runs once for every request made meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { session, client } = launched(40, 6, () => Date.now());
    session.write('typing');
    const first = session.requestRedraw();
    const second = session.requestRedraw();
    expect(second).toBe(first);
    await vi.advanceTimersByTimeAsync(VIEWER_REDRAW_INPUT_PAUSE_MS - 100);
    expect(client.resizeCalls).toEqual([]);
    session.write('more'); // still typing: it waits again
    await vi.advanceTimersByTimeAsync(VIEWER_REDRAW_INPUT_PAUSE_MS - 100);
    expect(client.resizeCalls).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(client.resizeCalls).toEqual(['40x5']);
    await vi.advanceTimersByTimeAsync(REPAINT_NUDGE_TIMING.maxMs);
    expect(await first).toBe('silent');
    expect(client.resizeCalls).toEqual(['40x5', '40x6']);
  });

  it('runs at most once in a few seconds; a later request waits for its turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { session, client } = launched(40, 6, () => Date.now());
    client.answer = () => 'drawn';
    const first = session.requestRedraw();
    await vi.advanceTimersByTimeAsync(REPAINT_NUDGE_TIMING.maxMs);
    expect(await first).toBe('drew');
    expect(client.resizeCalls).toHaveLength(2);

    const next = session.requestRedraw();
    await vi.advanceTimersByTimeAsync(VIEWER_REDRAW_GAP_MS - REPAINT_NUDGE_TIMING.maxMs - 100);
    expect(client.resizeCalls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(200 + REPAINT_NUDGE_TIMING.maxMs);
    expect(await next).toBe('drew');
    expect(client.resizeCalls).toHaveLength(4);
  });

  it('a delivery\'s own write is not a person typing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { session, client } = launched(40, 6, () => Date.now());
    session.write('a message', 'delivery');
    void session.requestRedraw();
    await vi.advanceTimersByTimeAsync(1);
    expect(client.resizeCalls).toEqual(['40x5']);
    await vi.advanceTimersByTimeAsync(REPAINT_NUDGE_TIMING.maxMs);
  });
});

describe('PtySession.screenRebuilt (Issue #2210)', () => {
  it('a session Tower adopted from a replay is rebuilt until the app draws at a new size', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const session = makeSession(40, 6);
    const client = makeClient(40, 6);
    const seed = Buffer.from('old frames\r\n');
    session.attachShellper(client, seed, 1, 'id', { mirrorSeed: seed, adopted: true });
    expect(session.screenRebuilt).toBe(true);
    // A window taking the size it already has: no signal reaches the app, so it has drawn nothing.
    session.resize(40, 6);
    expect(session.screenRebuilt).toBe(true);
    session.resize(40, 5);
    expect(session.screenRebuilt).toBe(false);
  });

  it('a session Tower launched, or adopted with nothing to replay, is not', () => {
    const fresh = makeSession();
    fresh.attachShellper(makeClient(80, 24), Buffer.from('booting\r\n'), 1);
    expect(fresh.screenRebuilt).toBe(false);
    const empty = makeSession();
    empty.attachShellper(makeClient(80, 24), Buffer.alloc(0), 1, 'id', { adopted: true });
    expect(empty.screenRebuilt).toBe(false);
  });
});

describe('SessionScreen.clearSequence (Issue #2210)', () => {
  async function screenWith(data: string): Promise<SessionScreen> {
    const screen = new SessionScreen(40, 6);
    screen.feed(data);
    await screen.read();
    return screen;
  }

  it('reads the parser\'s and the scrolling region\'s state, which xterm keeps private', async () => {
    // Between sequences, with the whole screen as the region: a sequence. These fields moving in an
    // xterm upgrade would make every answer null, and Refresh would stop clearing.
    expect((await screenWith('text')).clearSequence()?.push).toMatch(/\x1b\[2J/);
    expect((await screenWith('text\x1b[3')).clearSequence()).toBeNull();
    expect((await screenWith('\x1b[2;5r')).clearSequence()).toBeNull();
    expect((await screenWith('\x1b[?6h')).clearSequence()).toBeNull();
  });

  it('none while output is not parsed yet', () => {
    const screen = new SessionScreen(40, 6);
    screen.feed('text');
    expect(screen.clearSequence()).toBeNull();
  });

  it('an empty screen is erased without pushing blank rows into the scrollback', async () => {
    const screen = await screenWith('');
    expect(screen.clearSequence()).toEqual({ push: '\x1b[6;1H\x1b[2J\x1b[1;1H', erase: '\x1b[2J\x1b[1;1H' });
  });

  it('the push sends the rows shown up first; the erase only erases, the cursor kept', async () => {
    const screen = await screenWith('one\r\ntwo');
    expect(screen.clearSequence()).toEqual({ push: '\x1b[6;1H\n\n\n\x1b[2J\x1b[2;4H', erase: '\x1b[2J\x1b[2;4H' });
  });

  it('an alternate screen, with no scrollback, is erased either way', async () => {
    const screen = await screenWith('\x1b[?1049hpanel');
    expect(screen.clearSequence()).toEqual({ push: '\x1b[2J', erase: '\x1b[2J' });
  });
});
