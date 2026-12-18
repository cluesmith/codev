/**
 * Moving a draft between the view's box and Claude Code's input box (Issue #2260).
 *
 * - what a settled reading decides for a take and a put, pure: every case a person can meet;
 * - a take and a put against an idle Claude Code's screen (the stop-text capture's end, text typed after
 *   its caret): what is written, the confirming reading, and when the box's emptying counts as typing;
 * - against the per-terminal lock's other writers, on a controlled clock: a draft waits behind an
 *   operator's hold, answers busy when the lock is held past 2 s, and a message offered while a draft
 *   holds the lock declines, as it does for a line (the same lock, in the same order).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { submitMessagePaced } from '../../../message-write.js';
import { LINE_LOCK_WAIT_MS, isSubmissionInFlight, pendingSubmissionSessions, resetSubmissionChains, submitToSession } from '../../../session-submit.js';
import { loadCapture } from '../../live/__tests__/harness.js';
import { clearKeys } from '../clear-box.js';
import { readBox, type SettledBox } from '../composer.js';
import type { LineSession } from '../deliver-line.js';
import { DRAFT_CONFIRM_MS, decidePut, decideTake, putDraft, takeDraft } from '../draft.js';
import { CLAUDE_INPUT } from '../profiles.js';

const ESC = '\x1b';
const CTRL_U = '\x15';

interface Written {
  at: number;
  data: string;
}

type FakeSession = LineSession & {
  gateScreen: SessionScreen | null;
  lastInputAt: number;
  lastResizeAt: number;
  readonly input: typeof CLAUDE_INPUT;
  writable: boolean;
  writes: Written[];
  typed: number[];
  refuseFrom: number;
  /** Run on each write accepted, as Claude Code would redraw. */
  onWrite: (data: string) => void;
};

let sessions = 0;

function fakeSession(screen: SessionScreen): FakeSession {
  const session: FakeSession = {
    id: `draft-test-${++sessions}`,
    gateScreen: screen,
    lastInputAt: 0,
    lastResizeAt: 0,
    input: CLAUDE_INPUT,
    writable: true,
    writes: [],
    typed: [],
    refuseFrom: Number.POSITIVE_INFINITY,
    onWrite: () => {},
    // As `PtySession.write` for the person's typing: the input signal moves.
    write(data: string): boolean {
      session.lastInputAt = Date.now();
      if (session.writes.length >= session.refuseFrom) return false;
      session.writes.push({ at: Date.now(), data });
      session.onWrite(data);
      return true;
    },
    lineTyped(): void {
      session.typed.push(Date.now());
    },
  };
  return session;
}

/** The end of the stop-text capture, an idle Claude Code, with `typed` after its caret. */
async function idleScreen(typed = ''): Promise<SessionScreen> {
  const capture = loadCapture('stop-text');
  const screen = new SessionScreen(capture.cols, capture.rows);
  screen.feed(capture.prelude + capture.frames.map(f => f.d).join('') + typed);
  await screen.read();
  return screen;
}

/** Claude Code emptying its box on Ctrl+U: the screen becomes the idle one. */
async function emptiesOnCtrlU(session: FakeSession): Promise<void> {
  const empty = await idleScreen();
  session.onWrite = data => {
    if (data.includes(CTRL_U)) session.gateScreen = empty;
  };
}

const text = (body: string, facts: Partial<Extract<SettledBox, { box: 'text' }>> = {}): SettledBox => ({
  settled: true,
  box: 'text',
  text: body,
  working: false,
  rows: body.split('\n').length,
  caretAtEnd: true,
  caretOnLastRow: true,
  dim: false,
  ...facts,
});
const EMPTY: SettledBox = { settled: true, box: 'empty', working: false };
const NONE: SettledBox = { settled: true, box: 'none', working: false, screen: null, ask: false };

afterEach(() => {
  vi.useRealTimers();
  resetSubmissionChains();
});

describe('decideTake: what a settled reading decides for a take', () => {
  it('no box: not-ready; an empty box: empty; nothing to write', () => {
    expect(decideTake(NONE, { own: '' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'not-ready' } });
    expect(decideTake(EMPTY, { own: 'mine' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'empty' } });
  });

  it('the view empty, a draft read whole: emptied there, and it comes into the view', () => {
    expect(decideTake(text('half a thought'), { own: '' }, CLAUDE_INPUT)).toEqual({ clear: [CTRL_U], text: 'half a thought', held: 'half a thought' });
    expect(decideTake(text('half a thought'), { own: '   ' }, CLAUDE_INPUT)).toEqual({ clear: [CTRL_U], text: 'half a thought', held: 'half a thought' });
  });

  it('the same text on both sides: the terminal\'s copy emptied, the view keeps its own', () => {
    expect(decideTake(text('same words'), { own: 'same words ' }, CLAUDE_INPUT)).toEqual({ clear: [CTRL_U], text: 'same words ', held: 'same words ' });
  });

  it('text that differs only in white space the screen shows is other text: differs, nothing emptied', () => {
    expect(decideTake(text('foobar'), { own: 'foo bar' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'differs', text: 'foobar' } });
    expect(decideTake(text('foo bar'), { own: 'foo  bar' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'differs', text: 'foo bar' } });
    expect(decideTake(text('foobar'), { own: 'mine', discard: 'foo bar' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'differs', text: 'foobar' } });
  });

  it('Keep this one with the caret not at the end: not-cleared, naming the text still there, not the view\'s', () => {
    expect(decideTake(text('theirs', { caretAtEnd: false }), { own: 'mine', discard: 'theirs' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'not-cleared', text: 'theirs' } });
    expect(decideTake(text('theirs'), { own: 'mine', discard: 'theirs' }, CLAUDE_INPUT)).toEqual({ clear: [CTRL_U], text: 'mine', held: 'theirs' });
    expect(decidePut(text('foobar'), 'foo bar', CLAUDE_INPUT)).toEqual({ status: 'differs', text: 'foobar' });
  });

  it('both hold text that differs: differs, with the terminal\'s draft, nothing written', () => {
    expect(decideTake(text('theirs'), { own: 'mine' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'differs', text: 'theirs' } });
  });

  it('a draft not read whole (rows, a placeholder, dim): unreadable, unless it is the view\'s own', () => {
    for (const reading of [text('one\ntwo'), text('[Pasted text #3 +40 lines]'), text('typed', { dim: true })]) {
      expect(decideTake(reading, { own: '' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'unreadable' } });
      expect(decideTake(reading, { own: 'mine' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'unreadable' } });
    }
    expect(decideTake(text('one two\nthree'), { own: 'one two three' }, CLAUDE_INPUT)).toEqual({ clear: clearKeys(2, CLAUDE_INPUT), text: 'one two three', held: 'one two three' });
  });

  it('the draft the view put there, wrapped onto rows: emptied, and it comes back', () => {
    const put = 'a draft long enough to wrap onto a second row of the box';
    expect(decideTake(text('a draft long enough to wrap onto\na second row of the box'), { own: '', put }, CLAUDE_INPUT)).toEqual({ clear: clearKeys(2, CLAUDE_INPUT), text: put, held: put });
  });

  it('a placeholder is never taken as the view\'s own: it does not say which paste it stands for', () => {
    // A put pasted whole (it holds a tab) shows as a placeholder; so would another the person pasted.
    const pasted = `a\t${'x'.repeat(50)}`;
    expect(decideTake(text('[Pasted text #1 +0 lines]'), { own: '', put: pasted }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'unreadable' } });
    expect(decideTake(text('[Pasted text #1 +0 lines]'), { own: pasted }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'unreadable' } });
    expect(decidePut(text('[Pasted text #1 +0 lines]'), pasted, CLAUDE_INPUT)).toEqual({ status: 'unreadable' });
  });

  it('the put draft counts only while the view is empty: typed into since, the box differs', () => {
    expect(decideTake(text('put earlier'), { own: 'typed since', put: 'put earlier' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'differs', text: 'put earlier' } });
  });

  it('Keep this one: the terminal\'s text the person dropped is emptied, the view keeps its own', () => {
    expect(decideTake(text('theirs'), { own: 'mine', discard: 'theirs' }, CLAUDE_INPUT)).toEqual({ clear: [CTRL_U], text: 'mine', held: 'theirs' });
    // Changed there since the notice: not what was dropped, so not touched.
    expect(decideTake(text('theirs, more'), { own: 'mine', discard: 'theirs' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'differs', text: 'theirs, more' } });
  });

  it('the caret away from the end: Ctrl+U would leave text after it, so not-cleared, nothing written', () => {
    expect(decideTake(text('half a thought', { caretAtEnd: false }), { own: '' }, CLAUDE_INPUT)).toEqual({ outcome: { status: 'not-cleared', text: 'half a thought' } });
  });
});

describe('decidePut: what a settled reading decides for a put', () => {
  it('no box: not-ready; an empty box: write it', () => {
    expect(decidePut(NONE, 'mine', CLAUDE_INPUT)).toEqual({ status: 'not-ready' });
    expect(decidePut(EMPTY, 'mine', CLAUDE_INPUT)).toBe('write');
  });

  it('the box holds it already: put, nothing written', () => {
    expect(decidePut(text('mine'), 'mine', CLAUDE_INPUT)).toEqual({ status: 'put' });
    expect(decidePut(text('a long draft that\nwraps'), 'a long draft that wraps', CLAUDE_INPUT)).toEqual({ status: 'put' });
  });

  it('other text there: differs or unreadable, nothing written', () => {
    expect(decidePut(text('theirs'), 'mine', CLAUDE_INPUT)).toEqual({ status: 'differs', text: 'theirs' });
    expect(decidePut(text('one\ntwo'), 'mine', CLAUDE_INPUT)).toEqual({ status: 'unreadable' });
  });
});

describe('takeDraft on an idle Claude Code', () => {
  it('a draft read whole: Ctrl+U, a settled reading shows the box empty, taken; then counted as typing, once', async () => {
    const session = fakeSession(await idleScreen('half a thought'));
    await emptiesOnCtrlU(session);
    vi.useFakeTimers();
    const start = Date.now();
    const taken = takeDraft(session, { own: '' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await taken).toEqual({ status: 'taken', text: 'half a thought' });
    expect(session.writes.map(w => [w.at - start, w.data])).toEqual([[0, CTRL_U]]);
    expect(session.typed).toHaveLength(1);
    expect(isSubmissionInFlight(session.id)).toBe(false);
  });

  it('the box not emptied: not-cleared once the confirming look runs out, still counted as typing', async () => {
    const session = fakeSession(await idleScreen('half a thought'));
    vi.useFakeTimers();
    const start = Date.now();
    let answeredAt = 0;
    const taken = takeDraft(session, { own: '' }).then(outcome => {
      answeredAt = Date.now();
      return outcome;
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await taken).toEqual({ status: 'not-cleared', text: 'half a thought' });
    expect(answeredAt - start).toBeGreaterThanOrEqual(DRAFT_CONFIRM_MS);
    expect(answeredAt - start).toBeLessThan(DRAFT_CONFIRM_MS + 100);
    expect(session.typed).toHaveLength(1);
  });

  it('differs, unreadable, empty, no box: nothing written, nothing counted', async () => {
    const differs = fakeSession(await idleScreen('theirs'));
    expect(await takeDraft(differs, { own: 'mine' })).toEqual({ status: 'differs', text: 'theirs' });
    const unreadable = fakeSession(await idleScreen('see [Pasted text #1 +12 lines]'));
    expect(await takeDraft(unreadable, { own: '' })).toEqual({ status: 'unreadable' });
    const empty = fakeSession(await idleScreen());
    expect(await takeDraft(empty, { own: '' })).toEqual({ status: 'empty' });
    for (const session of [differs, unreadable, empty]) {
      expect(session.writes).toEqual([]);
      expect(session.typed).toEqual([]);
    }
  });

  it('Keep this one, the box not emptied: not-cleared naming the terminal\'s text still there, not the view\'s', async () => {
    const session = fakeSession(await idleScreen('theirs'));
    vi.useFakeTimers();
    const taken = takeDraft(session, { own: 'mine', discard: 'theirs' });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await taken).toEqual({ status: 'not-cleared', text: 'theirs' });
    expect(session.writes.map(w => w.data)).toEqual([CTRL_U]);
  });

  it('the caret moved back into the text: not-cleared, nothing written', async () => {
    const session = fakeSession(await idleScreen('half a thought\x1b[3D'));
    expect(await takeDraft(session, { own: '' })).toEqual({ status: 'not-cleared', text: 'half a thought' });
    expect(session.writes).toEqual([]);
    expect(session.typed).toEqual([]);
  });

  it('a terminal that takes no bytes: not-writable, nothing written, nothing counted', async () => {
    const session = fakeSession(await idleScreen('half a thought'));
    session.writable = false;
    expect(await takeDraft(session, { own: '' })).toEqual({ status: 'not-writable' });
    expect(session.writes).toEqual([]);
    expect(session.typed).toEqual([]);
  });

  it('a screen that never settles: busy after the look, nothing written', async () => {
    const screen = await idleScreen('half a thought');
    screen.feed('\x1b[?25l');
    await screen.read();
    const session = fakeSession(screen);
    vi.useFakeTimers();
    const taken = takeDraft(session, { own: '' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await taken).toEqual({ status: 'busy' });
    expect(session.writes).toEqual([]);
  });
});

describe('putDraft on an idle Claude Code', () => {
  it('an empty box: the draft typed as a line is, with no Enter, put; not counted as typing (nothing was sent)', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const start = Date.now();
    const draft = 'p'.repeat(150);
    const put = putDraft(session, draft);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await put).toEqual({ status: 'put' });
    expect(session.writes.map(w => [w.at - start, w.data])).toEqual([[0, 'p'.repeat(100)], [15, 'p'.repeat(50)]]);
    expect(session.writes.some(w => w.data.includes('\r'))).toBe(false);
    expect(session.typed).toEqual([]);
  });

  it('a draft ending in an @ word: typed exactly as written, no space added (that space is for a line\'s Enter)', async () => {
    const session = fakeSession(await idleScreen());
    expect(await putDraft(session, 'look at @src/a.ts')).toEqual({ status: 'put' });
    expect(session.writes.map(w => w.data).join('')).toBe('look at @src/a.ts');
  });

  it('the box holds it already: put, nothing written', async () => {
    const session = fakeSession(await idleScreen('my draft'));
    expect(await putDraft(session, 'my draft')).toEqual({ status: 'put' });
    expect(session.writes).toEqual([]);
  });

  it('other text there: differs or unreadable, nothing written', async () => {
    const differs = fakeSession(await idleScreen('theirs'));
    expect(await putDraft(differs, 'mine')).toEqual({ status: 'differs', text: 'theirs' });
    const unreadable = fakeSession(await idleScreen('[Pasted text #4 +9 lines]'));
    expect(await putDraft(unreadable, 'mine')).toEqual({ status: 'unreadable' });
    expect([...differs.writes, ...unreadable.writes]).toEqual([]);
  });

  it('its first write refused: not-writable; a later one: dropped', async () => {
    const first = fakeSession(await idleScreen());
    first.refuseFrom = 0;
    expect(await putDraft(first, 'mine')).toEqual({ status: 'not-writable' });
    const later = fakeSession(await idleScreen());
    later.refuseFrom = 1;
    vi.useFakeTimers();
    const put = putDraft(later, 'q'.repeat(250));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await put).toEqual({ status: 'dropped' });
  });
});

describe('a draft against the lock\'s other writers (the same per-terminal lock as a line, in the same order)', () => {
  it('an operator holding the lock: the take waits, then runs; the put likewise', async () => {
    const session = fakeSession(await idleScreen('half a thought'));
    await emptiesOnCtrlU(session);
    vi.useFakeTimers();
    const start = Date.now();
    const operator = submitToSession(session.id, () => {
      session.write(ESC);
      return 500;
    });
    const taken = takeDraft(session, { own: '' });
    await vi.advanceTimersByTimeAsync(3_000);
    await operator;
    expect(await taken).toEqual({ status: 'taken', text: 'half a thought' });
    const [escAt, ctrlUAt] = session.writes.map(w => w.at - start);
    expect(session.writes.map(w => w.data)).toEqual([ESC, CTRL_U]);
    expect(escAt).toBe(0);
    // After the hold, and after the input settle Esc started.
    expect(ctrlUAt).toBeGreaterThanOrEqual(500);
  });

  it('the lock held past 2 s: busy, nothing written, the lock left to its holder', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const start = Date.now();
    const long = submitToSession(session.id, () => 3_000, undefined, { kind: 'delivery-write' });
    const answered: number[] = [];
    const put = putDraft(session, 'mine').then(outcome => {
      answered.push(Date.now() - start);
      return outcome;
    });
    const taken = takeDraft(session, { own: '' }).then(outcome => {
      answered.push(Date.now() - start);
      return outcome;
    });
    await vi.advanceTimersByTimeAsync(LINE_LOCK_WAIT_MS);
    expect([await put, await taken]).toEqual([{ status: 'busy' }, { status: 'busy' }]);
    expect(answered).toEqual([LINE_LOCK_WAIT_MS, LINE_LOCK_WAIT_MS]);
    await vi.advanceTimersByTimeAsync(1_500);
    await long;
    await vi.advanceTimersByTimeAsync(10);
    expect(session.writes).toEqual([]);
    expect(pendingSubmissionSessions()).toBe(0);
  });

  it('a message offered while a draft holds the lock declines, writing nothing (as for a line)', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const put = putDraft(session, 'w'.repeat(1_000)); // ten pieces, 15 ms apart
    await vi.advanceTimersByTimeAsync(50);
    expect(session.writes.length).toBeGreaterThan(0);
    expect(await submitMessagePaced(session, 'a message', false, () => null)).toEqual({ status: 'contended' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await put).toEqual({ status: 'put' });
    expect(session.writes.map(w => w.data).join('')).toBe('w'.repeat(1_000));
  });

  it('an operator whose ceiling passes a put: dropped (part of it may be in the box)', async () => {
    const session = fakeSession(await idleScreen());
    vi.useFakeTimers();
    const put = putDraft(session, 'q'.repeat(2_000));
    const stop = submitToSession(session.id, () => {
      session.write(ESC);
      return 0;
    }, undefined, { kind: 'operator', waitCeilingMs: 100 });
    await vi.advanceTimersByTimeAsync(2_000);
    await stop;
    expect(await put).toEqual({ status: 'dropped' });
    expect(session.writes.map(w => w.data)).toContain(ESC);
  });
});

describe('the box as read in these tests', () => {
  it('the idle screen with text typed reads that text, one row, the caret at its end', async () => {
    expect(readBox({ gateScreen: await idleScreen('half a thought'), lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, 1e12)).toMatchObject({
      settled: true,
      box: 'text',
      text: 'half a thought',
      rows: 1,
      caretAtEnd: true,
    });
  });
});
