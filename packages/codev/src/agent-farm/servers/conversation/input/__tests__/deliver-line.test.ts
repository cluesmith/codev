/**
 * Writing a line into Claude Code's input box (Spec 2141; R8.6 as amended by C1 and details 7, 8 and
 * 11; SC2.3, SC2.19 and SC2.26).
 *
 * - framing, byte for byte (detail 11);
 * - one line against an idle Claude Code: the pacing, the refusals, the look and the first byte as one
 *   step; the box holding this very line already, Enter alone (Issue #2260);
 * - against the other writers of the per-terminal lock, on a controlled clock: a delivery before and
 *   after a line, a lock held past 2 s, an operator behind a line, and the bound on every answer;
 * - over Claude Code's recorded output: a line offered at every 100 ms of every capture is written only
 *   where the box is empty, and refused where it holds text or a dialog is up.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE_MAX_BYTES, LINE_TYPED_MAX_BYTES, cleanLine } from '@cluesmith/codev-types';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { PASTE_BEGIN, PASTE_CHUNK_BYTES, PASTE_END, submitMessagePaced } from '../../../message-write.js';
import {
  LINE_LOCK_WAIT_MS,
  OPERATOR_SUBMIT_WAIT_CEILING_MS,
  isSubmissionInFlight,
  pendingSubmissionSessions,
  resetSubmissionChains,
  submitToSession,
  unserializedWriteCount,
} from '../../../session-submit.js';
import { loadCapture, type Capture } from '../../live/__tests__/harness.js';
import { BOX_LOOK_MS, readBox, type BoxClock } from '../composer.js';
import {
  LINE_ENTER_DELAY_MS,
  LINE_PIECE_BYTES,
  LINE_PIECE_GAP_MS,
  LINE_WRITE_MS_MAX,
  deliverLine,
  frameLine,
  type DeliveredStatus,
  type LineSession,
} from '../deliver-line.js';
import { ALL_CAPTURES, STEP2_CAPTURES, TIMELINE_SKEW_MS, knownUntil } from './replay.js';

const ESC = '\x1b';
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

/** How long a framed line takes to write, first byte to Enter. */
const writeMs = (framed: ReturnType<typeof frameLine>): number => (framed.pieces.length - 1) * framed.gapMs + framed.enterDelayMs;

interface Written {
  at: number;
  data: string;
  origin: string;
}

/** A terminal as a line sees it: a screen mirror, and writes recorded with their time. */
type FakeSession = LineSession & {
  gateScreen: SessionScreen | null;
  lastInputAt: number;
  writable: boolean;
  inputSeq: number;
  writes: Written[];
  /** When `lineTyped` was called. */
  typed: number[];
  /** Writes from this index on are refused (the terminal stopped taking bytes). */
  refuseFrom: number;
};

let sessions = 0;

function fakeSession(screen: SessionScreen | null, now: () => number = () => Date.now()): FakeSession {
  const session: FakeSession = {
    id: `line-test-${++sessions}`,
    gateScreen: screen,
    lastInputAt: 0,
    writable: true,
    inputSeq: 0,
    writes: [],
    typed: [],
    refuseFrom: Number.POSITIVE_INFINITY,
    // As `PtySession.write`: an external writer's bytes move the input signal; a delivery's do not.
    write(data: string, origin: 'external' | 'delivery' = 'external'): boolean {
      if (origin === 'external') {
        session.lastInputAt = now();
        session.inputSeq += data.length;
      }
      if (session.writes.length >= session.refuseFrom) return false;
      session.writes.push({ at: now(), data, origin });
      return true;
    },
    lineTyped(): void {
      session.typed.push(now());
    },
  };
  return session;
}

/** The end of the stop-text capture: an idle Claude Code, its box empty, the cursor shown. */
async function idleScreen(): Promise<SessionScreen> {
  const capture = loadCapture('stop-text');
  const screen = new SessionScreen(capture.cols, capture.rows);
  screen.feed(capture.prelude + capture.frames.map(f => f.d).join(''));
  await screen.read();
  return screen;
}

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', '__tests__', 'fixtures');

/** A first-run screen (folder trust): no input box. */
async function folderTrustScreen(): Promise<SessionScreen> {
  const screen = new SessionScreen(110, 32);
  screen.feed(readFileSync(join(FIXTURES, 'first-run', 'claude-folder-trust.txt'), 'utf8'));
  await screen.read();
  return screen;
}

/** The text of a line's writes, the Enter included. */
const textOf = (writes: readonly Written[]): string => writes.map(w => w.data).join('');

afterEach(() => {
  vi.useRealTimers();
  resetSubmissionChains();
});

describe('frameLine (detail 11)', () => {
  it('a short line: one typed piece, then Enter after 80 ms', () => {
    expect(frameLine('hello')).toEqual({ pieces: ['hello'], gapMs: LINE_PIECE_GAP_MS, enterDelayMs: LINE_ENTER_DELAY_MS, pasted: false });
    expect([LINE_PIECE_BYTES, LINE_PIECE_GAP_MS, LINE_ENTER_DELAY_MS]).toEqual([100, 15, 80]);
  });

  it('256 and 257 bytes (R8.6\'s old limit): both typed, in 100-byte pieces', () => {
    for (const size of [256, 257]) {
      const framed = frameLine('w'.repeat(size));
      expect(framed.pasted).toBe(false);
      expect(framed.pieces.map(bytes)).toEqual([100, 100, size - 200]);
      expect(framed.pieces.join('')).toBe('w'.repeat(size));
    }
  });

  it('a newline is typed as LF, never as Enter', () => {
    const framed = frameLine('first line\nsecond line');
    expect(framed).toMatchObject({ pieces: ['first line\nsecond line'], pasted: false });
    expect(framed.pieces.join('')).not.toContain('\r');
  });

  it('a tab: one bracketed paste, newlines as CR inside it, the tab inside the bracket', () => {
    expect(frameLine('a\tb\nc')).toEqual({ pieces: [`${PASTE_BEGIN}a\tb\rc${PASTE_END}`], gapMs: 5, enterDelayMs: LINE_ENTER_DELAY_MS, pasted: true });
  });

  it('paste markers: cleanLine has taken their Esc, so they are typed as text', () => {
    const cleaned = cleanLine(`x${PASTE_BEGIN}y${PASTE_END}z`);
    expect(cleaned).toEqual({ text: 'x[200~y[201~z', removed: 2 });
    const framed = frameLine(cleaned!.text);
    expect(framed).toMatchObject({ pieces: ['x[200~y[201~z'], pasted: false });
    expect(framed.pieces.join('')).not.toContain(ESC);
  });

  it('a line ending in an @ word gets one space; no other line does', () => {
    expect(frameLine('@src/a.ts').pieces.join('')).toBe('@src/a.ts ');
    expect(frameLine('look at @src/a.ts').pieces.join('')).toBe('look at @src/a.ts ');
    expect(frameLine('two lines\n@src/a.ts').pieces.join('')).toBe('two lines\n@src/a.ts ');
    expect(frameLine('@').pieces.join('')).toBe('@ ');
    expect(frameLine('mail a@b.c').pieces.join('')).toBe('mail a@b.c');
    expect(frameLine('@src/a.ts then words').pieces.join('')).toBe('@src/a.ts then words');
    expect(frameLine('look at @src/a.ts ').pieces.join('')).toBe('look at @src/a.ts ');
    // Pasted, the space is inside the bracket.
    expect(frameLine('a\tb @c').pieces.join('')).toBe(`${PASTE_BEGIN}a\tb @c ${PASTE_END}`);
  });

  it('typed up to LINE_TYPED_MAX_BYTES, pasted one byte over', () => {
    expect(frameLine('t'.repeat(LINE_TYPED_MAX_BYTES)).pasted).toBe(false);
    expect(frameLine('t'.repeat(LINE_TYPED_MAX_BYTES + 1)).pasted).toBe(true);
  });

  it('typed at the limit, whatever UTF-8 forces the pieces to, it writes within 0.8 s (detail 7)', () => {
    // The worst cut: each 100-byte piece ends one byte into a 4-byte character, so it carries 97.
    const units = ['t', 'é', '€', '😀', `t${'😀'.repeat(24)}`, `tt${'€'.repeat(32)}`];
    for (const unit of units) {
      let text = '';
      while (bytes(text + unit) <= LINE_TYPED_MAX_BYTES) text += unit;
      const framed = frameLine(text);
      expect({ unit, pasted: framed.pasted }).toEqual({ unit, pasted: false });
      expect(framed.pieces.join('')).toBe(text);
      expect(Math.max(...framed.pieces.map(bytes))).toBeLessThanOrEqual(LINE_PIECE_BYTES);
      expect({ unit, ms: writeMs(framed) <= LINE_WRITE_MS_MAX }).toEqual({ unit, ms: true });
    }
  });

  it('64 KiB: one bracketed paste, no write over 512 bytes, within 0.8 s', () => {
    const text = 'p'.repeat(LINE_MAX_BYTES);
    const framed = frameLine(text);
    expect(framed.pasted).toBe(true);
    expect(framed.pieces[0].startsWith(PASTE_BEGIN)).toBe(true);
    expect(framed.pieces.at(-1)!.endsWith(PASTE_END)).toBe(true);
    expect(Math.max(...framed.pieces.map(bytes))).toBeLessThanOrEqual(PASTE_CHUNK_BYTES);
    expect(framed.pieces.join('').length).toBe(PASTE_BEGIN.length + LINE_MAX_BYTES + PASTE_END.length);
    expect(writeMs(framed)).toBeLessThanOrEqual(LINE_WRITE_MS_MAX);
  });
});

describe('deliverLine on an idle Claude Code', () => {
  it('types the pieces 15 ms apart, Enter 80 ms after, then counts it as typing, once', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const start = Date.now();
    const text = 'x'.repeat(250);
    const done = deliverLine(session, text);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe('written');
    expect(session.writes.map(w => [w.at - start, w.data])).toEqual([
      [0, 'x'.repeat(100)],
      [15, 'x'.repeat(100)],
      [30, 'x'.repeat(50)],
      [110, '\r'],
    ]);
    expect(session.writes.every(w => w.origin === 'external')).toBe(true);
    expect(session.typed).toEqual([start + 110]);
    expect(isSubmissionInFlight(session.id)).toBe(false);
  });

  it('a line typed after it waits out the input settle the first one started', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const start = Date.now();
    const first = deliverLine(session, 'one');
    const second = deliverLine(session, 'two');
    await vi.advanceTimersByTimeAsync(2_000);
    expect([await first, await second]).toEqual(['written', 'written']);
    const [oneAt, oneEnter, twoAt] = session.writes.map(w => w.at - start);
    expect([oneAt, oneEnter]).toEqual([0, 80]);
    // The first line's Enter moved the input signal: the second reads the box 300 ms later at the earliest.
    expect(twoAt).toBeGreaterThanOrEqual(80 + 300);
    expect(textOf(session.writes)).toBe('one\rtwo\r');
  });

  it('text in the box: composer-busy, nothing written, not counted', async () => {
    const screen = await idleScreen();
    screen.feed('a draft typed at the terminal');
    await screen.read();
    expect(readBox({ gateScreen: screen, lastInputAt: 0 }, Date.now())).toMatchObject({ settled: true, box: 'text' });
    const session = fakeSession(screen);
    expect(await deliverLine(session, 'hello')).toBe('composer-busy');
    expect(session.writes).toEqual([]);
    expect(session.typed).toEqual([]);
  });

  it('the box holds this very line (typed at the terminal, or the view\'s draft put there): Enter alone, written, counted (Issue #2260)', async () => {
    const screen = await idleScreen();
    screen.feed('the same line');
    await screen.read();
    const session = fakeSession(screen);
    expect(await deliverLine(session, 'the same line ')).toBe('written');
    expect(session.writes.map(w => w.data)).toEqual(['\r']);
    expect(session.typed).toHaveLength(1);
  });

  it('the box holds this line but for white space the screen shows: composer-busy, nothing written, never Enter on other text (Issue #2260)', async () => {
    for (const [typed, line] of [['foobar', 'foo bar'], ['foo bar', 'foobar'], ['foo bar', 'foo  bar']]) {
      const screen = await idleScreen();
      screen.feed(typed);
      await screen.read();
      const session = fakeSession(screen);
      expect(await deliverLine(session, line), `${typed} / ${line}`).toBe('composer-busy');
      expect(session.writes).toEqual([]);
    }
  });

  it('the box holds this line, which ends in an @ word (Claude Code\'s file picker may be open): a space, then Enter (Issue #2260)', async () => {
    const screen = await idleScreen();
    screen.feed('look at @src/a.ts');
    await screen.read();
    const session = fakeSession(screen);
    expect(await deliverLine(session, 'look at @src/a.ts')).toBe('written');
    expect(session.writes.map(w => w.data)).toEqual([' ', '\r']);
    expect(session.typed).toHaveLength(1);
  });

  it('the box holds the start of this line, or more than it: composer-busy, nothing written (Issue #2260)', async () => {
    for (const typed of ['the same', 'the same line and more']) {
      const screen = await idleScreen();
      screen.feed(typed);
      await screen.read();
      const session = fakeSession(screen);
      expect(await deliverLine(session, 'the same line')).toBe('composer-busy');
      expect(session.writes).toEqual([]);
    }
  });

  it('a placeholder in the box, the line pasted whole: composer-busy (which paste it stands for is not known)', async () => {
    const screen = await idleScreen();
    screen.feed('[Pasted text #1 +0 lines]');
    await screen.read();
    const session = fakeSession(screen);
    expect(await deliverLine(session, `a\t${'x'.repeat(40)}`)).toBe('composer-busy');
    expect(session.writes).toEqual([]);
  });

  it('no input box (a first-run screen): not-ready, nothing written', async () => {
    const session = fakeSession(await folderTrustScreen());
    expect(await deliverLine(session, 'hello')).toBe('not-ready');
    expect(session.writes).toEqual([]);
  });

  it('a terminal that takes no bytes: not-writable, nothing written', async () => {
    const session = fakeSession(await idleScreen());
    session.writable = false;
    expect(await deliverLine(session, 'hello')).toBe('not-writable');
    expect(session.writes).toEqual([]);
    expect(session.typed).toEqual([]);
  });

  it('its first write refused: not-writable; a later one: dropped; neither counted as typing', async () => {
    const screen = await idleScreen();
    const first = fakeSession(screen);
    first.refuseFrom = 0;
    expect(await deliverLine(first, 'hello')).toBe('not-writable');
    expect(first.typed).toEqual([]);

    const later = fakeSession(screen);
    later.refuseFrom = 1;
    vi.useFakeTimers();
    const done = deliverLine(later, 'y'.repeat(250));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe('dropped');
    expect(later.writes.map(w => w.data)).toEqual(['y'.repeat(100)]);
    expect(later.typed).toEqual([]);
  });

  it('a screen that never settles: busy after 1 s of looking, nothing written (C1)', async () => {
    const session = fakeSession(null);
    vi.useFakeTimers();
    const start = Date.now();
    let answeredAt = 0;
    const done = deliverLine(session, 'hello').then(status => {
      answeredAt = Date.now();
      return status;
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await done).toBe('busy');
    expect(answeredAt - start).toBe(BOX_LOOK_MS);
    expect(session.writes).toEqual([]);
  });

  it('a box that settles inside the second: written at the first settled reading', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const start = Date.now();
    session.lastInputAt = start + 400; // a keystroke 400 ms from now: settled from 700 ms
    const done = deliverLine(session, 'hello');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await done).toBe('written');
    expect(session.writes[0].at - start).toBe(700);
  });

  it('reads the box and writes its first byte in one synchronous step', async () => {
    const screen = await idleScreen();
    // Every look at the mirror is followed, at the first chance, by output: a keystroke's echo. Were
    // anything awaited between the reading and the first byte, that byte would land on output the
    // reading never saw.
    const peek = screen.peek.bind(screen);
    screen.peek = () => {
      queueMicrotask(() => screen.feed('x'));
      return peek();
    };
    const session = fakeSession(screen);
    const unparsedAtWrite: boolean[] = [];
    const write = session.write;
    session.write = (data, origin) => {
      unparsedAtWrite.push(screen.hasUnparsedOutput);
      return write(data, origin);
    };
    expect(await deliverLine(session, 'hello')).toBe('written');
    expect(unparsedAtWrite[0]).toBe(false);
  });
});

describe('deliverLine against the lock\'s other writers (SC2.3, SC2.26)', () => {
  it('a delivery in flight, then a line: the line waits, and writes after the delivery\'s Enter', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const delivery = submitMessagePaced(session, 'a message', false, () => null);
    const line = deliverLine(session, 'a line');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await delivery).toEqual({ status: 'written' });
    expect(await line).toBe('written');
    expect(session.writes.map(w => [w.origin, w.data])).toEqual([
      ['delivery', 'a message'],
      ['delivery', '\r'],
      ['external', 'a line'],
      ['external', '\r'],
    ]);
  });

  it('a line holding the lock, or waiting for it, then a delivery: the delivery declines, writing nothing', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    // Waiting: an operator holds the lock for 500 ms.
    const operator = submitToSession(session.id, () => {
      session.write(ESC);
      return 500;
    });
    const text = 'h'.repeat(1_000); // ten pieces: written from 500 ms to 715 ms
    const line = deliverLine(session, text);
    expect(await submitMessagePaced(session, 'waiting', false, () => null)).toEqual({ status: 'contended' });
    await vi.advanceTimersByTimeAsync(600);
    // Holding: its pieces are going out.
    expect(session.writes.length).toBeGreaterThan(1);
    expect(await submitMessagePaced(session, 'holding', false, () => null)).toEqual({ status: 'contended' });
    await vi.advanceTimersByTimeAsync(1_000);
    await operator;
    expect(await line).toBe('written');
    expect(textOf(session.writes)).toBe(`${ESC}${text}\r`);
  });

  it('the lock held past 2 s: busy, nothing written, and nothing behind it let past', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const start = Date.now();
    const long = submitToSession(session.id, () => 3_000, undefined, { kind: 'delivery-write' });
    let answeredAt = 0;
    const line = deliverLine(session, 'a line').then(status => {
      answeredAt = Date.now();
      return status;
    });
    await vi.advanceTimersByTimeAsync(LINE_LOCK_WAIT_MS);
    expect(await line).toBe('busy');
    expect(answeredAt - start).toBe(LINE_LOCK_WAIT_MS);
    // The line's link still follows the write it waited for.
    expect(await submitMessagePaced(session, 'behind', false, () => null)).toEqual({ status: 'contended' });
    await vi.advanceTimersByTimeAsync(1_500);
    await long;
    await vi.advanceTimersByTimeAsync(10);
    expect(session.writes).toEqual([]);
    expect(pendingSubmissionSessions()).toBe(0);
  });

  it('an operator behind a line waits for its Enter, within its ceiling, and is no bypass', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const start = Date.now();
    const text = 'z'.repeat(LINE_TYPED_MAX_BYTES); // the longest typed line
    const line = deliverLine(session, text);
    const ceilingExpired = vi.fn();
    const stop = submitToSession(session.id, () => {
      session.write(ESC);
      return 0;
    }, undefined, {
      kind: 'operator',
      waitCeilingMs: OPERATOR_SUBMIT_WAIT_CEILING_MS,
      onCeilingExpired: ceilingExpired,
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await line).toBe('written');
    await stop;
    expect(ceilingExpired).not.toHaveBeenCalled();
    expect(unserializedWriteCount(session.id)).toBe(0);
    expect(textOf(session.writes)).toBe(`${text}\r${ESC}`);
    const escAt = session.writes.at(-1)!.at - start;
    expect(escAt).toBeLessThan(OPERATOR_SUBMIT_WAIT_CEILING_MS);
  });

  it('an operator whose ceiling passes the line: the line answers interrupted', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const line = deliverLine(session, 'q'.repeat(2_000));
    const stop = submitToSession(session.id, () => {
      session.write(ESC);
      return 0;
    }, undefined, { kind: 'operator', waitCeilingMs: 100 });
    await vi.advanceTimersByTimeAsync(2_000);
    await stop;
    expect(await line).toBe('interrupted');
    expect(session.writes.map(w => w.data)).toContain(ESC);
    expect(session.writes.at(-1)!.data).toBe('\r');
  });

  it('every line is answered within about 4 s, and holds the lock under 2 s (detail 7)', async () => {
    const screen = await idleScreen();
    const session = fakeSession(null);
    vi.useFakeTimers();
    const start = Date.now();
    // Another write holds the lock for just under the line's wait; then the screen stays unsettled for
    // just under the line's look; then the largest line.
    const ahead = submitToSession(session.id, () => 1_990, undefined, { kind: 'delivery-write' });
    setTimeout(() => {
      session.gateScreen = screen;
    }, 1_990 + 990);
    let answeredAt = 0;
    const line = deliverLine(session, 'm'.repeat(LINE_MAX_BYTES)).then(status => {
      answeredAt = Date.now();
      return status;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await ahead;
    expect(await line).toBe('written');
    expect(answeredAt - start).toBeLessThan(LINE_LOCK_WAIT_MS + BOX_LOOK_MS + LINE_WRITE_MS_MAX);
    // Held from the end of the wait to the answer.
    expect(answeredAt - (start + 1_990)).toBeLessThan(2_000);
  });
});

/** A line offered at `at` of a capture: the screen as it stood then, moving on as the delivery's clock does. */
async function offer(capture: Capture, at: number): Promise<{ status: DeliveredStatus; decidedAt: number | null }> {
  const screen = new SessionScreen(capture.cols, capture.rows);
  let fed = 0;
  const feedUntil = (t: number): void => {
    let chunk = '';
    while (fed < capture.frames.length && capture.frames[fed].t <= t) chunk += capture.frames[fed++].d;
    if (chunk !== '') screen.feed(chunk);
  };
  try {
    screen.feed(capture.prelude);
    feedUntil(at);
    await screen.read();
    let now = at;
    const clock: BoxClock = {
      now: () => now,
      sleep: async ms => {
        now += ms;
        feedUntil(now);
        await screen.read();
      },
    };
    const session = fakeSession(screen, () => now);
    session.lastInputAt = -1e12; // the replay has no input of its own
    let decidedAt: number | null = null;
    const status = await deliverLine(session, 'a line from the page', { clock });
    if (status === 'written') decidedAt = session.writes[0].at;
    else if (status !== 'busy') decidedAt = now; // a refusal answers at once, in the reading's step
    if (status !== 'written') expect(session.writes).toEqual([]);
    return { status, decidedAt };
  } finally {
    screen.dispose();
  }
}

/** What the capture's timeline knows the box held at `t`, or null where it does not know. */
function knownBox(capture: Capture, t: number): 'empty' | 'text' | null {
  for (const entry of capture.expected.box ?? []) {
    if (t >= entry.t + TIMELINE_SKEW_MS && t < knownUntil(entry, capture.expected)) return entry.box;
  }
  return null;
}

const OFFER_EVERY_MS = 100;

describe.each(ALL_CAPTURES)('a line offered at every 100 ms of the %s capture (SC2.19)', name => {
  it('is written only into an empty box, refused on text and on a dialog, and nothing else', async () => {
    const capture = loadCapture(name);
    const results: Array<{ at: number; status: DeliveredStatus; known: 'empty' | 'text' | null }> = [];
    for (let at = 0; at <= capture.expected.endAt; at += OFFER_EVERY_MS) {
      const { status, decidedAt } = await offer(capture, at);
      results.push({ at, status, known: decidedAt === null ? null : knownBox(capture, decidedAt) });
    }
    for (const { at, status, known } of results) {
      expect({ at, status: ['written', 'composer-busy', 'not-ready', 'busy'].includes(status) }).toEqual({ at, status: true });
      // A line is refused for a dialog only where one is up: the permission capture's.
      if (status === 'not-ready') expect({ at, name }).toEqual({ at, name: 'permission' });
      if (known !== null && status === 'written') expect({ at, status, known }).toEqual({ at, status, known: 'empty' });
      if (known !== null && status === 'composer-busy') expect({ at, status, known }).toEqual({ at, status, known: 'text' });
    }
    expect(results.filter(r => r.status === 'written').length).toBeGreaterThan(0);
    if (name === 'permission') expect(results.some(r => r.status === 'not-ready')).toBe(true);
    if ((STEP2_CAPTURES as readonly string[]).includes(name)) {
      expect(results.some(r => r.known === 'text' && r.status === 'composer-busy')).toBe(true);
    }
    // C1: a line is seldom refused for want of a settled reading, the agent working or not.
    expect(results.filter(r => r.status === 'busy').length).toBeLessThanOrEqual(Math.ceil(results.length * 0.05));
  }, 60_000);
});
