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
import { IMAGE_ATTACH_WAIT_MS, LINE_IMAGES_MAX, LINE_MAX_BYTES, LINE_TYPED_MAX_BYTES, cleanLine, lineAnswerWaitMs } from '@cluesmith/codev-types';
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
import { CLEAR_KEY_GAP_MS, clearKeys } from '../clear-box.js';
import { BOX_LOOK_MS, holdsLine, readBox, type BoxClock, type SettledBox } from '../composer.js';
import {
  LINE_ENTER_DELAY_MS,
  LINE_PIECE_BYTES,
  LINE_PIECE_GAP_MS,
  LINE_WRITE_MS_MAX,
  deliverLine,
  frameLine,
  framePath,
  type DeliveredStatus,
  type LineProgress,
  type LineSession,
} from '../deliver-line.js';
import { ImageBox, type ImageBoxOptions } from './image-box.js';
import { ALL_CAPTURES, STEP2_CAPTURES, TIMELINE_SKEW_MS, knownUntil } from './replay.js';
import { CLAUDE_INPUT } from '../profiles.js';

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
  lastResizeAt: number;
  readonly input: typeof CLAUDE_INPUT;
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
    lastResizeAt: 0,
    input: CLAUDE_INPUT,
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
    expect(frameLine('hello', CLAUDE_INPUT)).toEqual({ pieces: ['hello'], gapMs: LINE_PIECE_GAP_MS, enterDelayMs: LINE_ENTER_DELAY_MS, pasted: false });
    expect([LINE_PIECE_BYTES, LINE_PIECE_GAP_MS, LINE_ENTER_DELAY_MS]).toEqual([100, 15, 80]);
  });

  it('256 and 257 bytes (R8.6\'s old limit): both typed, in 100-byte pieces', () => {
    for (const size of [256, 257]) {
      const framed = frameLine('w'.repeat(size), CLAUDE_INPUT);
      expect(framed.pasted).toBe(false);
      expect(framed.pieces.map(bytes)).toEqual([100, 100, size - 200]);
      expect(framed.pieces.join('')).toBe('w'.repeat(size));
    }
  });

  it('a newline is typed as LF, never as Enter', () => {
    const framed = frameLine('first line\nsecond line', CLAUDE_INPUT);
    expect(framed).toMatchObject({ pieces: ['first line\nsecond line'], pasted: false });
    expect(framed.pieces.join('')).not.toContain('\r');
  });

  it('a tab: one bracketed paste, newlines as CR inside it, the tab inside the bracket', () => {
    expect(frameLine('a\tb\nc', CLAUDE_INPUT)).toEqual({ pieces: [`${PASTE_BEGIN}a\tb\rc${PASTE_END}`], gapMs: 5, enterDelayMs: LINE_ENTER_DELAY_MS, pasted: true });
  });

  it('paste markers: cleanLine has taken their Esc, so they are typed as text', () => {
    const cleaned = cleanLine(`x${PASTE_BEGIN}y${PASTE_END}z`);
    expect(cleaned).toEqual({ text: 'x[200~y[201~z', removed: 2 });
    const framed = frameLine(cleaned!.text, CLAUDE_INPUT);
    expect(framed).toMatchObject({ pieces: ['x[200~y[201~z'], pasted: false });
    expect(framed.pieces.join('')).not.toContain(ESC);
  });

  it('a line ending in an @ word gets one space; no other line does', () => {
    expect(frameLine('@src/a.ts', CLAUDE_INPUT).pieces.join('')).toBe('@src/a.ts ');
    expect(frameLine('look at @src/a.ts', CLAUDE_INPUT).pieces.join('')).toBe('look at @src/a.ts ');
    expect(frameLine('two lines\n@src/a.ts', CLAUDE_INPUT).pieces.join('')).toBe('two lines\n@src/a.ts ');
    expect(frameLine('@', CLAUDE_INPUT).pieces.join('')).toBe('@ ');
    expect(frameLine('mail a@b.c', CLAUDE_INPUT).pieces.join('')).toBe('mail a@b.c');
    expect(frameLine('@src/a.ts then words', CLAUDE_INPUT).pieces.join('')).toBe('@src/a.ts then words');
    expect(frameLine('look at @src/a.ts ', CLAUDE_INPUT).pieces.join('')).toBe('look at @src/a.ts ');
    // Pasted, the space is inside the bracket.
    expect(frameLine('a\tb @c', CLAUDE_INPUT).pieces.join('')).toBe(`${PASTE_BEGIN}a\tb @c ${PASTE_END}`);
  });

  it('typed up to LINE_TYPED_MAX_BYTES, pasted one byte over', () => {
    expect(frameLine('t'.repeat(LINE_TYPED_MAX_BYTES), CLAUDE_INPUT).pasted).toBe(false);
    expect(frameLine('t'.repeat(LINE_TYPED_MAX_BYTES + 1), CLAUDE_INPUT).pasted).toBe(true);
  });

  it('typed at the limit, whatever UTF-8 forces the pieces to, it writes within 0.8 s (detail 7)', () => {
    // The worst cut: each 100-byte piece ends one byte into a 4-byte character, so it carries 97.
    const units = ['t', 'é', '€', '😀', `t${'😀'.repeat(24)}`, `tt${'€'.repeat(32)}`];
    for (const unit of units) {
      let text = '';
      while (bytes(text + unit) <= LINE_TYPED_MAX_BYTES) text += unit;
      const framed = frameLine(text, CLAUDE_INPUT);
      expect({ unit, pasted: framed.pasted }).toEqual({ unit, pasted: false });
      expect(framed.pieces.join('')).toBe(text);
      expect(Math.max(...framed.pieces.map(bytes))).toBeLessThanOrEqual(LINE_PIECE_BYTES);
      expect({ unit, ms: writeMs(framed) <= LINE_WRITE_MS_MAX }).toEqual({ unit, ms: true });
    }
  });

  it('64 KiB: one bracketed paste, no write over 512 bytes, within 0.8 s', () => {
    const text = 'p'.repeat(LINE_MAX_BYTES);
    const framed = frameLine(text, CLAUDE_INPUT);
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
    expect(readBox({ gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, Date.now())).toMatchObject({ settled: true, box: 'text' });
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

/** An upload's path as Tower's route names it (the channel has checked it is Tower's own before this). */
const IMAGE = (n: number): string => `/state/paste-images/paste-${String(n).padStart(8, '0')}-0000-4000-8000-000000000000.png`;

describe('deliverLine with images (Spec 2337 R4; SC6)', () => {
  const boxes: ImageBox[] = [];
  afterEach(() => {
    for (const box of boxes.splice(0)) box.dispose();
  });

  /** Claude Code's box at `options`' size, and a session whose writes reach it as a terminal's reach Claude Code. */
  async function imageBox(options: Partial<ImageBoxOptions> = {}): Promise<{ box: ImageBox; session: FakeSession }> {
    const box = await ImageBox.open({ cols: 110, rows: 30, attachMs: () => 20, ...options });
    boxes.push(box);
    const session = fakeSession(box.screen);
    session.lastInputAt = -1e12;
    const write = session.write;
    session.write = (data, origin) => {
      const ok = write(data, origin);
      if (ok) box.take(data);
      return ok;
    };
    return { box, session };
  }

  const pastes = (...paths: string[]): string[] => paths.flatMap(framePath);

  it('an image\'s path: one bracketed paste of the path alone, as the terminal view pastes it', () => {
    expect(framePath(IMAGE(1))).toEqual([`${PASTE_BEGIN}${IMAGE(1)}${PASTE_END}`]);
  });

  it('two images then text: paste, its placeholder, paste, its placeholder, the text, Enter, in one hold, counted once', async () => {
    const { box, session } = await imageBox();
    vi.useFakeTimers();
    const done = deliverLine(session, 'what is in these', { images: [IMAGE(1), IMAGE(2)] });
    await vi.advanceTimersByTimeAsync(100);
    expect(session.writes.map(w => w.data)).toEqual(pastes(IMAGE(1)));
    // The line holds the lock while it waits for a placeholder: a delivery declines, writing nothing.
    expect(await submitMessagePaced(session, 'mail', false, () => null)).toEqual({ status: 'contended' });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await done).toBe('written');
    expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1), IMAGE(2)), 'what is in these', '\r']);
    expect(session.writes.every(w => w.origin === 'external')).toBe(true);
    // Each write after the placeholder before it was drawn.
    const [, second, text] = session.writes.map(w => w.at);
    expect(box.attachedAt).toHaveLength(2);
    expect(second).toBeGreaterThanOrEqual(box.attachedAt[0]);
    expect(text).toBeGreaterThanOrEqual(box.attachedAt[1]);
    expect(box.taken).toEqual(['[Image #1] [Image #2] what is in these']);
    expect(session.typed).toHaveLength(1);
    expect(isSubmissionInFlight(session.id)).toBe(false);
  });

  it('a line of images alone: paste, paste, Enter, no text', async () => {
    const { box, session } = await imageBox();
    vi.useFakeTimers();
    const done = deliverLine(session, '', { images: [IMAGE(1), IMAGE(2)] });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await done).toBe('written');
    expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1), IMAGE(2)), '\r']);
    expect(box.taken).toEqual(['[Image #1] [Image #2]']);
  });

  it('its text written as a paste (a tab in it; longer than LINE_TYPED_MAX_BYTES): paste, paste, the text\'s paste, Enter', async () => {
    for (const text of ['a\ttab', 'l'.repeat(LINE_TYPED_MAX_BYTES + 1)]) {
      const { box, session } = await imageBox();
      vi.useFakeTimers();
      const done = deliverLine(session, text, { images: [IMAGE(1), IMAGE(2)] });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await done).toBe('written');
      expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1), IMAGE(2)), ...frameLine(text, CLAUDE_INPUT).pieces, '\r']);
      // What Press Enter and the hand-back compare: the box held this line.
      expect(box.taken).toHaveLength(1);
      expect(holdsLine(box.taken[0], { text, pasted: true, images: 2 }, CLAUDE_INPUT)).toBe(true);
      vi.useRealTimers();
      resetSubmissionChains();
    }
  });

  it('a path that stays text: image-not-attached exactly IMAGE_ATTACH_WAIT_MS after its paste, no text and no Enter, not typing', async () => {
    const { box, session } = await imageBox({ attachMs: () => null });
    vi.useFakeTimers();
    let answeredAt = 0;
    const done = deliverLine(session, 'never typed', { images: [IMAGE(1), IMAGE(2)] }).then(status => {
      answeredAt = Date.now();
      return status;
    });
    await vi.advanceTimersByTimeAsync(IMAGE_ATTACH_WAIT_MS + 1_000);
    expect(await done).toBe('image-not-attached');
    expect(answeredAt - session.writes[0].at).toBe(IMAGE_ATTACH_WAIT_MS);
    expect(session.writes.map(w => w.data)).toEqual(pastes(IMAGE(1)));
    // What was written stays in Claude Code's box: Tower empties it only on the person's press.
    expect(box.text()).toBe(IMAGE(1));
    expect(box.taken).toEqual([]);
    expect(session.typed).toEqual([]);
    expect(isSubmissionInFlight(session.id)).toBe(false);
  });

  it('the second image not attached: its paste written after the first\'s placeholder, then image-not-attached', async () => {
    const { box, session } = await imageBox({ attachMs: index => (index === 0 ? 20 : null) });
    vi.useFakeTimers();
    let answeredAt = 0;
    const done = deliverLine(session, 'never typed', { images: [IMAGE(1), IMAGE(2)] }).then(status => {
      answeredAt = Date.now();
      return status;
    });
    await vi.advanceTimersByTimeAsync(2 * IMAGE_ATTACH_WAIT_MS);
    expect(await done).toBe('image-not-attached');
    expect(session.writes.map(w => w.data)).toEqual(pastes(IMAGE(1), IMAGE(2)));
    expect(answeredAt - session.writes[1].at).toBe(IMAGE_ATTACH_WAIT_MS);
    expect(box.text()).toBe(`[Image #1] ${IMAGE(2)}`);
  });

  it('a path drawn as text for 2.5 s, then attached: written; the path as text is no reason to stop early', async () => {
    const { session } = await imageBox({ attachMs: () => 2_500 });
    vi.useFakeTimers();
    const done = deliverLine(session, 'a large one', { images: [IMAGE(1)] });
    await vi.advanceTimersByTimeAsync(IMAGE_ATTACH_WAIT_MS);
    expect(await done).toBe('written');
    expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1)), 'a large one', '\r']);
    expect(session.writes[1].at - session.writes[0].at).toBeGreaterThanOrEqual(2_500);
  });

  it('four images at 40 columns, their placeholders wrapped over two rows, one split across them: each counted, written', async () => {
    const { box, session } = await imageBox({ cols: 40, firstImage: 100 });
    vi.useFakeTimers();
    const images = [1, 2, 3, 4].map(IMAGE);
    const done = deliverLine(session, 'look', { images });
    await vi.advanceTimersByTimeAsync(4 * 1_000);
    expect(await done).toBe('written');
    expect(box.taken).toEqual(['[Image #100] [Image #101] [Image #102] [Image #103] look']);
  });

  it('an operator that passes the lock while the line waits for a placeholder: interrupted, nothing more written', async () => {
    const { session } = await imageBox({ attachMs: index => (index === 0 ? 20 : null) });
    vi.useFakeTimers();
    const done = deliverLine(session, 'never typed', { images: [IMAGE(1), IMAGE(2)] });
    await vi.advanceTimersByTimeAsync(500);
    expect(session.writes.map(w => w.data)).toEqual(pastes(IMAGE(1), IMAGE(2)));
    const stop = submitToSession(session.id, () => {
      session.write(ESC);
      return 0;
    }, undefined, { kind: 'operator', waitCeilingMs: 100 });
    await vi.advanceTimersByTimeAsync(1_000);
    await stop;
    expect(await done).toBe('interrupted');
    await vi.advanceTimersByTimeAsync(IMAGE_ATTACH_WAIT_MS);
    expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1), IMAGE(2)), ESC]);
  });

  it('an operator that passes the lock while the text is typed: interrupted, and no Enter', async () => {
    const { box, session } = await imageBox();
    vi.useFakeTimers();
    const text = 'z'.repeat(LINE_TYPED_MAX_BYTES); // about 0.7 s of typing
    const done = deliverLine(session, text, { images: [IMAGE(1)] });
    // On to the text's first piece, after the image's placeholder.
    for (let tick = 0; tick < 200 && session.writes.length < 2; tick += 1) await vi.advanceTimersByTimeAsync(10);
    expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1)), 'z'.repeat(LINE_PIECE_BYTES)]);
    const stop = submitToSession(session.id, () => {
      session.write(ESC);
      return 0;
    }, undefined, { kind: 'operator', waitCeilingMs: 100 });
    await vi.advanceTimersByTimeAsync(2_000);
    await stop;
    expect(await done).toBe('interrupted');
    expect(session.writes.map(w => w.data)).toContain(ESC);
    expect(session.writes.map(w => w.data)).not.toContain('\r');
    expect(box.taken).toEqual([]);
  });

  it('a box holding text, this very line\'s included: composer-busy, nothing written (no Enter alone with images, R5.8)', async () => {
    for (const held of ['a draft', 'the same line']) {
      const screen = await idleScreen();
      screen.feed(held);
      await screen.read();
      const session = fakeSession(screen);
      expect(await deliverLine(session, 'the same line', { images: [IMAGE(1)] })).toBe('composer-busy');
      expect(session.writes).toEqual([]);
      expect(session.typed).toEqual([]);
    }
  });

  it('its first paste refused: not-writable; a later paste refused: dropped; neither counted as typing', async () => {
    const first = await imageBox();
    first.session.refuseFrom = 0;
    expect(await deliverLine(first.session, 'text', { images: [IMAGE(1), IMAGE(2)] })).toBe('not-writable');
    expect(first.session.writes).toEqual([]);

    const later = await imageBox();
    later.session.refuseFrom = 1;
    vi.useFakeTimers();
    const done = deliverLine(later.session, 'text', { images: [IMAGE(1), IMAGE(2)] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await done).toBe('dropped');
    expect(later.session.writes.map(w => w.data)).toEqual(pastes(IMAGE(1)));
    expect([first.session.typed, later.session.typed]).toEqual([[], []]);
  });

  it(`${LINE_IMAGES_MAX} images, each shown just inside IMAGE_ATTACH_WAIT_MS, behind a 2 s lock and a 1 s look: answered within R4.4's bound, below the page's wait (R4.4)`, async () => {
    const { box, session } = await imageBox({ attachMs: () => IMAGE_ATTACH_WAIT_MS - 100 });
    session.gateScreen = null;
    vi.useFakeTimers();
    const start = Date.now();
    // Another write holds the lock for just under the line's wait; then the screen stays unsettled for
    // just under the line's look; then four slow images and the longest typed text.
    const ahead = submitToSession(session.id, () => 1_990, undefined, { kind: 'delivery-write' });
    setTimeout(() => {
      session.gateScreen = box.screen;
    }, 1_990 + 990);
    let answeredAt = 0;
    const images = Array.from({ length: LINE_IMAGES_MAX }, (_, i) => IMAGE(i + 1));
    const line = deliverLine(session, 'm'.repeat(LINE_TYPED_MAX_BYTES), { images }).then(status => {
      answeredAt = Date.now();
      return status;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await ahead;
    expect(await line).toBe('written');
    expect(box.attachedAt).toHaveLength(LINE_IMAGES_MAX);
    const held = BOX_LOOK_MS + LINE_IMAGES_MAX * IMAGE_ATTACH_WAIT_MS + LINE_WRITE_MS_MAX;
    expect(answeredAt - start).toBeLessThan(LINE_LOCK_WAIT_MS + held);
    expect(answeredAt - (start + 1_990)).toBeLessThan(held);
    // The page's wait for this line's answer before it counts the connection stale.
    expect(LINE_LOCK_WAIT_MS + held).toBeLessThan(lineAnswerWaitMs(LINE_IMAGES_MAX));
  });

  describe('cancelled by the page\'s own Stop (R4.8; SC14)', () => {
    /** A line's delivery to cancel at a moment, its progress as it goes, and when it was answered. */
    function cancellable(session: FakeSession, text: string, images: string[]) {
      const progress: LineProgress = { wrote: false, entered: false };
      const line = { cancel: () => void (cancelled = true), progress, answeredAt: 0, done: Promise.resolve('' as DeliveredStatus) };
      let cancelled = false;
      line.done = deliverLine(session, text, { images, progress, cancelled: () => cancelled }).then(status => {
        line.answeredAt = Date.now();
        return status;
      });
      return line;
    }

    /** The keys that empty the box as drawn now. */
    function keysFor(session: FakeSession): string[] {
      const reading = readBox({ gateScreen: session.gateScreen, lastInputAt: -1e12, lastResizeAt: 0, input: CLAUDE_INPUT }, Date.now()) as Extract<SettledBox, { box: 'text' }>;
      expect(reading).toMatchObject({ settled: true, box: 'text' });
      return clearKeys(reading.rows, CLAUDE_INPUT);
    }

    it('while waiting for the second placeholder: no text, no Enter, no Esc; the box emptied, row by row, and seen empty; counted as typing once', async () => {
      const { box, session } = await imageBox({ cols: 40, attachMs: index => (index === 0 ? 20 : null) });
      vi.useFakeTimers();
      const line = cancellable(session, 'never typed', [IMAGE(1), IMAGE(2)]);
      await vi.advanceTimersByTimeAsync(800);
      expect(session.writes.map(w => w.data)).toEqual(pastes(IMAGE(1), IMAGE(2)));
      const keys = keysFor(session);
      expect(keys.length).toBeGreaterThan(1); // the path wraps at 40 columns
      const at = Date.now();
      line.cancel();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await line.done).toBe('cancelled');
      expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1), IMAGE(2)), ...keys]);
      const gaps = session.writes.slice(3).map((w, i) => w.at - session.writes[i + 2].at);
      expect(new Set(gaps)).toEqual(new Set([CLEAR_KEY_GAP_MS]));
      expect(box.text()).toBe('');
      expect(box.taken).toEqual([]);
      expect(line.progress).toEqual({ wrote: true, entered: false });
      expect(line.answeredAt - at).toBeLessThan(1_500);
      expect(session.typed).toHaveLength(1);
      expect(isSubmissionInFlight(session.id)).toBe(false);
    });

    it('while waiting for the lock: cancelled, nothing written, whether the lock frees in time or not', async () => {
      for (const heldMs of [600, LINE_LOCK_WAIT_MS + 500]) {
        const { session } = await imageBox();
        vi.useFakeTimers();
        const mail = submitToSession(session.id, () => heldMs, undefined, { kind: 'delivery-write' });
        const line = cancellable(session, 'never typed', [IMAGE(1)]);
        await vi.advanceTimersByTimeAsync(100);
        line.cancel();
        await vi.advanceTimersByTimeAsync(5_000);
        await mail;
        expect(await line.done).toBe('cancelled');
        expect(session.writes).toEqual([]);
        expect(session.typed).toEqual([]);
        expect(line.progress).toEqual({ wrote: false, entered: false });
        vi.useRealTimers();
        resetSubmissionChains();
      }
    });

    it('while the look has not settled: cancelled, nothing written, whether it settles later or never', async () => {
      for (const settles of [true, false]) {
        const { box, session } = await imageBox();
        session.gateScreen = null;
        vi.useFakeTimers();
        const line = cancellable(session, 'never typed', [IMAGE(1)]);
        await vi.advanceTimersByTimeAsync(200);
        line.cancel();
        if (settles) session.gateScreen = box.screen;
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await line.done).toBe('cancelled');
        expect(session.writes).toEqual([]);
        expect(session.typed).toEqual([]);
        vi.useRealTimers();
        resetSubmissionChains();
      }
    });

    it('while its text is typed, or between the text and Enter: the box emptied, no Enter', async () => {
      const long = 'words '.repeat(60).trim();
      for (const when of ['first piece', 'last piece']) {
        const { box, session } = await imageBox();
        vi.useFakeTimers();
        const line = cancellable(session, long, [IMAGE(1)]);
        const { pieces } = frameLine(long, CLAUDE_INPUT);
        const upTo = when === 'first piece' ? 2 : 1 + pieces.length;
        for (let tick = 0; tick < 2_000 && session.writes.length < upTo; tick += 1) await vi.advanceTimersByTimeAsync(1);
        expect(session.writes).toHaveLength(upTo);
        line.cancel();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await line.done).toBe('cancelled');
        expect(session.writes.map(w => w.data)).not.toContain('\r');
        expect(session.writes.map(w => w.data)).not.toContain(ESC);
        expect(box.text()).toBe('');
        expect(box.taken).toEqual([]);
        vi.useRealTimers();
        resetSubmissionChains();
      }
    });

    it('once Enter is being written it is too late: entered is set before Enter\'s bytes go, and the line is written', async () => {
      const { box, session } = await imageBox();
      vi.useFakeTimers();
      const enteredAt: boolean[] = [];
      const line = cancellable(session, 'sent', [IMAGE(1)]);
      const write = session.write;
      session.write = (data, origin) => {
        enteredAt.push(line.progress.entered);
        if (data === '\r') line.cancel();
        return write(data, origin);
      };
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await line.done).toBe('written');
      expect(enteredAt).toEqual([false, false, true]);
      expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1)), 'sent', '\r']);
      expect(box.taken).toEqual(['[Image #1] sent']);
    });

    it('a box not seen empty after the keys: dropped, not counted as typing', async () => {
      const { box, session } = await imageBox({ attachMs: () => null, ignoresClear: true });
      vi.useFakeTimers();
      const line = cancellable(session, 'never typed', [IMAGE(1)]);
      await vi.advanceTimersByTimeAsync(500);
      line.cancel();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await line.done).toBe('dropped');
      expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1)), ...clearKeys(1, CLAUDE_INPUT)]);
      expect(box.text()).toBe(IMAGE(1));
      expect(session.typed).toEqual([]);
    });

    it('no settled reading to empty it on, or no box on screen: dropped, no key written', async () => {
      for (const screen of [null, await folderTrustScreen()]) {
        const { session } = await imageBox({ attachMs: () => null });
        vi.useFakeTimers();
        const line = cancellable(session, 'never typed', [IMAGE(1)]);
        await vi.advanceTimersByTimeAsync(500);
        session.gateScreen = screen;
        line.cancel();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await line.done).toBe('dropped');
        expect(session.writes.map(w => w.data)).toEqual(pastes(IMAGE(1)));
        vi.useRealTimers();
        resetSubmissionChains();
      }
    });

    it('a terminal that stops taking bytes at the first key, or at a later one: dropped', async () => {
      for (const refused of [1, 2]) {
        const { session } = await imageBox({ cols: 40, attachMs: () => null });
        vi.useFakeTimers();
        const line = cancellable(session, 'never typed', [IMAGE(1)]);
        await vi.advanceTimersByTimeAsync(500);
        session.refuseFrom = refused;
        line.cancel();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await line.done).toBe('dropped');
        expect(session.writes).toHaveLength(refused);
        vi.useRealTimers();
        resetSubmissionChains();
      }
    });

    it('an operator that passed the lock, before the cancel is seen or while the box is emptied: interrupted, and none of its text taken back', async () => {
      for (const when of ['before', 'during']) {
        const { session } = await imageBox({ attachMs: () => null });
        vi.useFakeTimers();
        const line = cancellable(session, 'never typed', [IMAGE(1)]);
        await vi.advanceTimersByTimeAsync(500);
        const operator = (): Promise<void> => submitToSession(session.id, () => {
          session.write('the operator\'s');
          return 0;
        }, undefined, { kind: 'operator', waitCeilingMs: 10 });
        if (when === 'during') {
          line.cancel();
          for (let tick = 0; tick < 500 && session.writes.length < 2; tick += 1) await vi.advanceTimersByTimeAsync(1);
          expect(session.writes.map(w => w.data)).toEqual([...pastes(IMAGE(1)), ...clearKeys(1, CLAUDE_INPUT)]);
        }
        const passed = operator();
        await vi.advanceTimersByTimeAsync(11);
        if (when === 'before') line.cancel();
        await vi.advanceTimersByTimeAsync(3_000);
        await passed;
        expect(await line.done).toBe('interrupted');
        expect(session.writes.at(-1)!.data).toBe('the operator\'s');
        expect(session.writes.map(w => w.data)).not.toContain('\r');
        vi.useRealTimers();
        resetSubmissionChains();
      }
    });

    it('an image Claude Code attaches after its cancelled line was emptied out: the next line is refused, never sent with a path as words', async () => {
      const { box, session } = await imageBox({ attachMs: index => (index === 0 ? 2_000 : 1_500), lateImages: true });
      vi.useFakeTimers();
      const first = cancellable(session, 'stopped', [IMAGE(1)]);
      await vi.advanceTimersByTimeAsync(400);
      first.cancel();
      await vi.advanceTimersByTimeAsync(900);
      expect(await first.done).toBe('cancelled');
      const again = deliverLine(session, 'again', { images: [IMAGE(1)] });
      await vi.advanceTimersByTimeAsync(IMAGE_ATTACH_WAIT_MS + 1_000);
      expect(box.attachedAt).toHaveLength(2);
      expect(await again).toBe('image-not-attached');
      expect(box.taken).toEqual([]);
    });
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
