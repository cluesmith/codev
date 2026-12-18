/**
 * The view's keys (Spec 2141 C2–C4, details 5 and 9; SC2.20, SC2.26; plan phase 6): Stop, Press Enter
 * and Clear it, decided on a settled reading taken in the same step as the write, over Claude Code's
 * own recorded output, the first-run and account-dialog recordings, and against the lock's other
 * writers.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STOP_WATCH_MS } from '@cluesmith/codev-types';
import { loadMachineConfig } from '../../../../../lib/config.js';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { LINE_LOCK_WAIT_MS, OPERATOR_SUBMIT_WAIT_CEILING_MS, resetSubmissionChains, submitToSession } from '../../../session-submit.js';
import { loadCapture, type Capture } from '../../live/__tests__/harness.js';
import { CLEAR_KEY_GAP_MS, CLEAR_MAX_ROWS, clearKeys } from '../clear-box.js';
import { BOX_LOOK_MS, readBox, type BoxClock, type SettledBox } from '../composer.js';
import { deliverLine, type LineSession } from '../deliver-line.js';
import {
  decideKey,
  holdsLine,
  pressKey,
  watchHandBack,
  type KeyOutcome,
  type LastLine,
  type PressedKey,
} from '../keys.js';
import { drawnBox } from './image-box.js';
import { ALL_CAPTURES } from './replay.js';
import { CLAUDE_INPUT } from '../profiles.js';

const ESC = '\x1b';
const CTRL_U = '\x15';
const BACKSPACE = '\x7f';

/** How long after an Esc Claude Code may still show itself working (measured: about 100 ms). */
const ESC_TAKES_EFFECT_MS = 300;
/** How long before the Stop hook's `idle` Claude Code may already have taken its working signs down. */
const IDLE_REPORTED_LATE_MS = 200;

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
  typed: number;
  refuseFrom: number;
};

let sessions = 0;

/** A terminal as a key sees it: a screen mirror, and writes recorded with their time (as `PtySession.write`). */
function fakeSession(screen: SessionScreen | null, now: () => number = () => Date.now()): FakeSession {
  const session: FakeSession = {
    id: `key-test-${++sessions}`,
    gateScreen: screen,
    lastInputAt: -1e12,
    lastResizeAt: 0,
    input: CLAUDE_INPUT,
    writable: true,
    writes: [],
    typed: 0,
    refuseFrom: Number.POSITIVE_INFINITY,
    write(data: string): boolean {
      session.lastInputAt = now();
      if (session.writes.length >= session.refuseFrom) return false;
      session.writes.push({ at: now(), data });
      return true;
    },
    lineTyped(): void {
      session.typed += 1;
    },
  };
  return session;
}

/** A capture's screen as it stood at `t`, with ways to move it on: parsed at once, or fed for a fake timer to parse. */
async function screenAt(capture: Capture, t: number): Promise<{ screen: SessionScreen; feedUntil(t: number): Promise<void>; feedOnly(t: number): void }> {
  const screen = new SessionScreen(capture.cols, capture.rows);
  let fed = 0;
  const feedOnly = (until: number): void => {
    let chunk = '';
    while (fed < capture.frames.length && capture.frames[fed].t <= until) chunk += capture.frames[fed++].d;
    if (chunk !== '') screen.feed(chunk);
  };
  const feedUntil = async (until: number): Promise<void> => {
    feedOnly(until);
    await screen.read();
  };
  screen.feed(capture.prelude);
  await feedUntil(t);
  return { screen, feedUntil, feedOnly };
}

/** A clock that moves only when slept on, moving the capture on with it. */
function captureClock(start: number, feedUntil: (t: number) => Promise<void>): BoxClock & { at(): number } {
  let now = start;
  return {
    now: () => now,
    at: () => now,
    sleep: async ms => {
      now += ms;
      await feedUntil(now);
    },
  };
}

/** `key` pressed at `at` of a capture: the screen as it stood then, moving on as the key's clock does. */
async function pressAt(capture: Capture, at: number, key: PressedKey, last: LastLine | null): Promise<{ outcome: KeyOutcome; writes: string[] }> {
  const { screen, feedUntil } = await screenAt(capture, at);
  try {
    const clock = captureClock(at, feedUntil);
    const session = fakeSession(screen, clock.now);
    const outcome = await pressKey(session, key, last, { clock });
    if (outcome.status !== 'written') expect(session.writes).toEqual([]);
    return { outcome, writes: session.writes.map(w => w.data) };
  } finally {
    screen.dispose();
  }
}

/** How long after the record's last block of a turn Claude Code may still draw it working (its spinner's last frames). */
const TURN_TAIL_MS = 1_500;

/**
 * Where a turn runs: from each served `working` to the next `idle`, or the Esc; and from each prompt the
 * record shows after the served state went idle (Claude Code taking a queued line as a turn of its own,
 * which the captures' served states do not show) to the record's last block after it.
 */
function turnWindows(capture: Capture): Array<[number, number]> {
  const { states, escapeAt, endAt, blocks } = capture.expected;
  const windows: Array<[number, number]> = [];
  let from: number | null = null;
  for (const state of states) {
    if (state.activity !== 'idle' && from === null) from = state.t;
    if (state.activity === 'idle' && from !== null) {
      windows.push([from, state.t]);
      from = null;
    }
  }
  if (from !== null) windows.push([from, endAt]);
  const lastIdle = states.filter(s => s.activity === 'idle').at(-1)?.t ?? Number.POSITIVE_INFINITY;
  for (const prompt of blocks.filter(b => b.kind === 'prompt' && b.t >= lastIdle - TURN_TAIL_MS)) {
    const lastBlock = Math.max(...blocks.filter(b => b.t >= prompt.t).map(b => b.t));
    windows.push([prompt.t, lastBlock + TURN_TAIL_MS]);
  }
  return windows.map(([start, end]) => [start, escapeAt !== undefined && escapeAt > start ? Math.min(end, escapeAt + ESC_TAKES_EFFECT_MS) : end]);
}

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', '__tests__', 'fixtures');

async function fixtureScreen(dir: string, file: string, cols: number, rows: number): Promise<SessionScreen> {
  const screen = new SessionScreen(cols, rows);
  screen.feed(readFileSync(join(FIXTURES, dir, file), 'utf8'));
  await screen.read();
  return screen;
}

const reading = (box: SettledBox): SettledBox => box;
const EMPTY_WORKING = reading({ settled: true, box: 'empty', working: true });
const EMPTY_IDLE = reading({ settled: true, box: 'empty', working: false });
const text = (body: string, working = false): SettledBox => ({ settled: true, box: 'text', text: body, working, rows: body.split('\n').length, caretAtEnd: true, caretOnLastRow: true, dim: false });
const ASK = reading({ settled: true, box: 'none', working: true, screen: null, ask: true });
const ACCOUNT = reading({ settled: true, box: 'none', working: false, screen: 'dialog:account', ask: false });
const UNKNOWN = reading({ settled: true, box: 'none', working: false, screen: null, ask: false });

const LINE: LastLine = { text: 'please summarise the change', pasted: false };
const PASTED: LastLine = { text: 'a\tpasted line', pasted: true };

afterEach(() => {
  vi.useRealTimers();
  resetSubmissionChains();
});

describe('decideKey (C2–C4)', () => {
  it('Stop: Esc alone while Claude Code shows itself working, or an ask is up; never otherwise', () => {
    expect(decideKey('escape', EMPTY_WORKING, null, CLAUDE_INPUT)).toEqual({ keys: [ESC] });
    expect(decideKey('escape', ASK, null, CLAUDE_INPUT)).toEqual({ keys: [ESC] });
    expect(decideKey('escape', text('a draft', true), null, CLAUDE_INPUT)).toEqual({ keys: [ESC] });
    expect(decideKey('escape', EMPTY_IDLE, null, CLAUDE_INPUT)).toEqual({ refusal: 'not-working' });
    expect(decideKey('escape', text('a draft'), LINE, CLAUDE_INPUT)).toEqual({ refusal: 'box-holds-text' });
    expect(decideKey('escape', ACCOUNT, null, CLAUDE_INPUT)).toEqual({ refusal: 'no-box' });
    expect(decideKey('escape', UNKNOWN, null, CLAUDE_INPUT)).toEqual({ refusal: 'no-box' });
  });

  it('Press Enter: Enter only when the box holds the last line, or its placeholder when pasted', () => {
    expect(decideKey('enter', text('please summarise\nthe change'), LINE, CLAUDE_INPUT)).toEqual({ keys: ['\r'] });
    expect(decideKey('enter', text('[Pasted text #1 +3 lines]'), PASTED, CLAUDE_INPUT)).toEqual({ keys: ['\r'] });
    expect(decideKey('enter', text('[Pasted text #1 +3 lines]'), LINE, CLAUDE_INPUT)).toEqual({ refusal: 'not-the-line' });
    expect(decideKey('enter', text('please summarise the change and more'), LINE, CLAUDE_INPUT)).toEqual({ refusal: 'not-the-line' });
    expect(decideKey('enter', text('please summarise the change'), null, CLAUDE_INPUT)).toEqual({ refusal: 'not-the-line' });
    expect(decideKey('enter', EMPTY_IDLE, LINE, CLAUDE_INPUT)).toEqual({ refusal: 'not-the-line' });
    expect(decideKey('enter', EMPTY_WORKING, LINE, CLAUDE_INPUT)).toEqual({ refusal: 'not-the-line' });
    expect(decideKey('enter', ASK, LINE, CLAUDE_INPUT)).toEqual({ refusal: 'no-box' });
    expect(decideKey('enter', ACCOUNT, LINE, CLAUDE_INPUT)).toEqual({ refusal: 'no-box' });
  });

  it('Clear it: Ctrl+U, then Backspace and Ctrl+U per further row, only on a box holding text', () => {
    expect(decideKey('clear-composer', text('one row'), null, CLAUDE_INPUT)).toEqual({ keys: [CTRL_U] });
    expect(decideKey('clear-composer', text('one\ntwo\nthree'), null, CLAUDE_INPUT)).toEqual({ keys: [CTRL_U, `${BACKSPACE}${CTRL_U}`, `${BACKSPACE}${CTRL_U}`] });
    expect(decideKey('clear-composer', EMPTY_IDLE, null, CLAUDE_INPUT)).toEqual({ refusal: 'box-empty' });
    expect(decideKey('clear-composer', EMPTY_WORKING, null, CLAUDE_INPUT)).toEqual({ refusal: 'box-empty' });
    expect(decideKey('clear-composer', ASK, null, CLAUDE_INPUT)).toEqual({ refusal: 'no-box' });
    expect(decideKey('clear-composer', ACCOUNT, null, CLAUDE_INPUT)).toEqual({ refusal: 'no-box' });
  });

  it(`Clear it takes back at most ${CLEAR_MAX_ROWS} rows, within a line's writing budget`, () => {
    expect(clearKeys(CLEAR_MAX_ROWS + 20, CLAUDE_INPUT)).toHaveLength(CLEAR_MAX_ROWS);
    expect((CLEAR_MAX_ROWS - 1) * CLEAR_KEY_GAP_MS).toBeLessThan(800);
  });
});

describe('holdsLine (C4, R7.3)', () => {
  it('white space aside: rows, no-break spaces and the space after an @ word', () => {
    expect(holdsLine('please summarise the\nchange', LINE, CLAUDE_INPUT)).toBe(true);
    expect(holdsLine('look at @src/a.ts ', { text: 'look at @src/a.ts', pasted: false }, CLAUDE_INPUT)).toBe(true);
  });

  it('a different text, an empty box, or a placeholder for a line not pasted: not the line', () => {
    expect(holdsLine('please summarise', LINE, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('   ', LINE, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('[Pasted text #2 +1 lines]', LINE, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('[Pasted text #2 +1 lines] and more', PASTED, CLAUDE_INPUT)).toBe(false);
  });
});

describe('Press Enter and the hand-back, a line with images (Spec 2337 R5.7; SC8\'s Tower half)', () => {
  const TWO: LastLine = { text: 'what is in these', pasted: false, images: 2 };
  const ALONE: LastLine = { text: '', pasted: false, images: 2 };

  it('holdsLine: exactly as many leading placeholders as the line had images, then its text, white space aside', () => {
    expect(holdsLine('[Image #3] [Image #4] what is in these', TWO, CLAUDE_INPUT)).toBe(true);
    expect(holdsLine('[Image #3] [Image\n#4] what is in\nthese', TWO, CLAUDE_INPUT)).toBe(true);
    expect(holdsLine('[Image #3] what is in these', TWO, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('[Image #3] [Image #4] [Image #5] what is in these', TWO, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('what is in these', TWO, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('[Image #3] [Image #4] what is in these', { ...TWO, images: 1 }, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('[Image #3] [Image #4] what is in these', { text: TWO.text, pasted: false }, CLAUDE_INPUT)).toBe(false);
  });

  it('holdsLine: a line of images alone is its placeholders and nothing after them', () => {
    expect(holdsLine('[Image #3] [Image #4]', ALONE, CLAUDE_INPUT)).toBe(true);
    expect(holdsLine('[Image #3] [Image #4] more', ALONE, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('[Image #3]', ALONE, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('', ALONE, CLAUDE_INPUT)).toBe(false);
  });

  it('holdsLine: a line pasted after its images reads as its paste placeholder after theirs', () => {
    const pasted: LastLine = { text: 'a\tpasted line', pasted: true, images: 2 };
    expect(holdsLine('[Image #1] [Image #2] [Pasted text #1 +3 lines]', pasted, CLAUDE_INPUT)).toBe(true);
    expect(holdsLine('[Image #1] [Pasted text #1 +3 lines]', pasted, CLAUDE_INPUT)).toBe(false);
    expect(holdsLine('[Image #1] [Image #2] [Pasted text #1 +3 lines]', { ...pasted, images: 0 }, CLAUDE_INPUT)).toBe(false);
  });

  it("holdsLine: a person's own [Image #1] after the line's placeholders stays text, and must match", () => {
    const own: LastLine = { text: '[Image #1] is what I typed', pasted: false, images: 1 };
    expect(holdsLine('[Image #3] [Image #1] is what I typed', own, CLAUDE_INPUT)).toBe(true);
    expect(holdsLine('[Image #3] is what I typed', own, CLAUDE_INPUT)).toBe(false);
  });

  it('decideKey: Enter for the line with its images; refused for one image fewer, or for its text alone', () => {
    expect(decideKey('enter', text('[Image #3] [Image #4] what is in these'), TWO, CLAUDE_INPUT)).toEqual({ keys: ['\r'] });
    expect(decideKey('enter', text('[Image #3] [Image #4]'), ALONE, CLAUDE_INPUT)).toEqual({ keys: ['\r'] });
    expect(decideKey('enter', text('[Image #3] what is in these'), TWO, CLAUDE_INPUT)).toEqual({ refusal: 'not-the-line' });
    expect(decideKey('enter', text('[Image #3] [Image #4] what is in these'), { text: TWO.text, pasted: false }, CLAUDE_INPUT)).toEqual({ refusal: 'not-the-line' });
  });

  it('Press Enter on the screen: written once, for the line with its placeholders drawn word-wrapped at 40 columns', async () => {
    const screen = await drawnBox('[Image #100] [Image #101] what is in these', 40);
    try {
      const session = fakeSession(screen);
      expect(await pressKey(session, 'enter', TWO)).toEqual({ status: 'written' });
      expect(session.writes.map(w => w.data)).toEqual(['\r']);
      expect(session.typed).toBe(1);
      const other = fakeSession(screen);
      expect(await pressKey(other, 'enter', { ...TWO, images: 1 })).toEqual({ status: 'not-ready', refusal: 'not-the-line' });
      expect(other.writes).toEqual([]);
    } finally {
      screen.dispose();
    }
  });

  it('the hand-back watch: handedBack when the box comes to hold the line with its images; not for its text alone', async () => {
    const screen = await drawnBox('[Image #10] [Image #11] what is in these', 110);
    try {
      expect(await watchHandBack(fakeSession(screen), TWO)).toEqual({ composerBusy: true, handedBack: true });
      expect(await watchHandBack(fakeSession(screen), { text: TWO.text, pasted: false })).toEqual({ composerBusy: true, handedBack: false });
    } finally {
      screen.dispose();
    }
  });
});

describe("C2's screens: Stop, Press Enter and Clear it write nothing on a screen only a person answers (SC2.20)", () => {
  const screens: Array<[string, string, number, number]> = [
    ['first-run', 'claude-folder-trust.txt', 110, 32],
    ['first-run', 'claude-onboarding.txt', 110, 32],
    ['first-run', 'claude-bypass-permissions-warning.txt', 110, 32],
    ['first-run', 'claude-sign-in.txt', 110, 32],
    ['dialogs', 'claude-account-dialog-98x46.txt', 98, 46],
    ['dialogs', 'claude-account-dialog-168x83.txt', 168, 83],
  ];
  it.each(screens)('%s/%s', async (dir, file, cols, rows) => {
    const screen = await fixtureScreen(dir, file, cols, rows);
    for (const key of ['escape', 'enter', 'clear-composer'] as const) {
      const session = fakeSession(screen);
      expect(await pressKey(session, key, LINE)).toEqual({ status: 'not-ready', refusal: 'no-box' });
      expect(session.writes).toEqual([]);
    }
    screen.dispose();
  });
});

describe('the account dialog, with tower.claudeAccountDialog set (Spec 2320, R12)', () => {
  it('the view still writes neither a key nor a line into it: only Tower answers it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'spec-2320-keys-'));
    mkdirSync(join(home, '.codev'));
    writeFileSync(join(home, '.codev', 'config.json'), JSON.stringify({
      tower: { claudeAccountDialog: { choose: "Continue, and don't ask again", accounts: ['robin@example.com'] } },
    }));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    const screen = await fixtureScreen('dialogs', 'claude-account-dialog-98x46.txt', 98, 46);
    try {
      expect(loadMachineConfig().tower?.claudeAccountDialog).toBeDefined();
      const session = fakeSession(screen);
      for (const key of ['escape', 'enter', 'clear-composer'] as const) {
        expect(await pressKey(session, key, LINE)).toEqual({ status: 'not-ready', refusal: 'no-box' });
      }
      expect(await deliverLine(session, 'hello')).toBe('not-ready');
      expect(session.writes).toEqual([]);
    } finally {
      screen.dispose();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

const PRESS_EVERY_MS = 100;

describe.each(ALL_CAPTURES)('Stop pressed at every 100 ms of the %s capture (C3, SC2.20)', name => {
  it('writes one Esc, and no Enter, only inside a turn; refuses at an idle Claude Code, whatever the served state says', async () => {
    const capture = loadCapture(name);
    const windows = turnWindows(capture);
    const inTurn = (t: number): boolean => windows.some(([from, to]) => t >= from - IDLE_REPORTED_LATE_MS && t <= to);
    const results: Array<{ at: number; outcome: KeyOutcome }> = [];
    for (let at = 0; at <= capture.expected.endAt; at += PRESS_EVERY_MS) {
      const { outcome, writes } = await pressAt(capture, at, 'escape', null);
      if (outcome.status === 'written') expect({ at, writes }).toEqual({ at, writes: [ESC] });
      results.push({ at, outcome });
    }
    for (const { at, outcome } of results) {
      expect({ at, status: ['written', 'not-ready', 'busy'].includes(outcome.status) }).toEqual({ at, status: true });
      if (outcome.status === 'written') expect({ at, inTurn: inTurn(at) }).toEqual({ at, inTurn: true });
    }
    expect(results.some(r => r.outcome.status === 'written')).toBe(true);
    // The capture's last second: Claude Code idle (or holding a handed-back prompt), though after an
    // early Esc the served state still says working (#2128). Stop writes nothing there.
    const last = results.filter(r => r.at >= capture.expected.endAt - 1_000);
    expect(last.length).toBeGreaterThan(0);
    for (const { at, outcome } of last) {
      expect({ at, outcome }).toEqual({ at, outcome: { status: 'not-ready', refusal: expect.stringMatching(/^(?:not-working|box-holds-text)$/) } });
    }
    expect(results.filter(r => r.outcome.status === 'busy').length).toBeLessThanOrEqual(Math.ceil(results.length * 0.05));
  }, 60_000);
});

describe('Stop on the recorded turns (C3)', () => {
  it('on the permission dialog: Esc, the ask cancelled as Claude Code\'s footer says', async () => {
    const capture = loadCapture('permission');
    const states = capture.expected.states;
    const asked = states.find(s => s.activity === 'needs-input')!.t;
    const answered = states.find(s => s.t > asked)!.t;
    const { outcome, writes } = await pressAt(capture, Math.round((asked + answered) / 2), 'escape', null);
    expect(outcome).toEqual({ status: 'written' });
    expect(writes).toEqual([ESC]);
  });

  it('with a draft in the box mid-reply, where Claude Code draws no sign of working: refused, box-holds-text', async () => {
    const { outcome } = await pressAt(loadCapture('draft-while-working'), 4_000, 'escape', null);
    expect(outcome).toEqual({ status: 'not-ready', refusal: 'box-holds-text' });
  });

  it('two Stops: the first writes Esc; the second, half a second after it, finds Claude Code stopped', async () => {
    const capture = loadCapture('stop-text');
    const escapeAt = capture.expected.escapeAt!;
    expect((await pressAt(capture, escapeAt - 1, 'escape', null)).outcome).toEqual({ status: 'written' });
    expect((await pressAt(capture, escapeAt + 500, 'escape', null)).outcome).toEqual({ status: 'not-ready', refusal: 'not-working' });
  });
});

describe('the keys against what changes while they wait (races)', () => {
  /** `key` pressed at `at` of a capture behind a write holding the lock for `heldMs`, the capture moving on meanwhile. */
  async function pressBehind(capture: Capture, at: number, heldMs: number, key: PressedKey, last: LastLine | null) {
    vi.useRealTimers();
    resetSubmissionChains();
    const { screen, feedOnly } = await screenAt(capture, at);
    vi.useFakeTimers({ now: at });
    const session = fakeSession(screen);
    const ahead = submitToSession(session.id, () => heldMs, undefined, { kind: 'delivery-write' });
    const pressed = pressKey(session, key, last);
    // The capture moves on while the key waits for the lock; the mirror parses on the fake timers.
    for (let t = at; t <= at + heldMs + BOX_LOOK_MS; t += 50) {
      feedOnly(t);
      await vi.advanceTimersByTimeAsync(50);
    }
    await ahead;
    const outcome = await pressed;
    screen.dispose();
    return { outcome, writes: session.writes.map(w => w.data) };
  }

  it('the turn ends while Stop waits behind a write: decided on the reading taken with the write, nothing written', async () => {
    const capture = loadCapture('table-code');
    const idleAt = capture.expected.states.find(s => s.activity === 'idle')!.t;
    // Pressed while the turn ran, the lock held until after its end.
    expect((await pressAt(capture, idleAt - 1_000, 'escape', null)).outcome).toEqual({ status: 'written' });
    const { outcome, writes } = await pressBehind(capture, idleAt - 1_000, 1_900, 'escape', null);
    expect(outcome).toEqual({ status: 'not-ready', refusal: 'not-working' });
    expect(writes).toEqual([]);
  });

  it('the box cleared while Press Enter and Clear it wait: neither writes', async () => {
    const capture = loadCapture('draft-while-working');
    const draft: LastLine = { text: capture.expected.draft!, pasted: false };
    // The draft is in the box at 4 s and cleared by Ctrl+U at about 6.6 s.
    const enter = await pressBehind(capture, 5_800, 1_500, 'enter', draft);
    expect(enter).toEqual({ outcome: { status: 'not-ready', refusal: 'not-the-line' }, writes: [] });
    const clear = await pressBehind(capture, 5_800, 1_500, 'clear-composer', null);
    expect(clear).toEqual({ outcome: { status: 'not-ready', refusal: 'box-empty' }, writes: [] });
  });

  it('Press Enter on the box holding the line: one Enter, counted as typing', async () => {
    const capture = loadCapture('draft-while-working');
    const { screen } = await screenAt(capture, 4_000);
    const session = fakeSession(screen);
    expect(await pressKey(session, 'enter', { text: capture.expected.draft!, pasted: false })).toEqual({ status: 'written' });
    expect(session.writes.map(w => w.data)).toEqual(['\r']);
    expect(session.typed).toBe(1);
    screen.dispose();
  });

  it('Press Enter with another text in the box, and Clear it on an empty box: nothing written, not typing', async () => {
    const capture = loadCapture('draft-while-working');
    const { screen } = await screenAt(capture, 4_000);
    const session = fakeSession(screen);
    expect(await pressKey(session, 'enter', LINE)).toEqual({ status: 'not-ready', refusal: 'not-the-line' });
    const idle = (await screenAt(loadCapture('stop-text'), loadCapture('stop-text').expected.endAt)).screen;
    session.gateScreen = idle;
    expect(await pressKey(session, 'clear-composer', null)).toEqual({ status: 'not-ready', refusal: 'box-empty' });
    expect(session.writes).toEqual([]);
    expect(session.typed).toBe(0);
    screen.dispose();
    idle.dispose();
  });

  it('Clear it on one row: Ctrl+U; on several rows: Backspace and Ctrl+U per further row, 15 ms apart', async () => {
    const draft = await screenAt(loadCapture('draft-while-working'), 4_000);
    const one = fakeSession(draft.screen);
    expect(await pressKey(one, 'clear-composer', null)).toEqual({ status: 'written' });
    expect(one.writes.map(w => w.data)).toEqual([CTRL_U]);
    expect(one.typed).toBe(1);
    draft.screen.dispose();

    // The prompt typed into a 40-column box, before its Enter: several rows.
    const narrow = loadCapture('stop-text-40');
    const { screen } = await screenAt(narrow, narrow.expected.enterAt - 100);
    const before = readBox({ gateScreen: screen, lastInputAt: -1e12, lastResizeAt: 0, input: CLAUDE_INPUT }, 1e12);
    expect(before).toMatchObject({ settled: true, box: 'text' });
    const rows = (before as Extract<SettledBox, { box: 'text' }>).text.split('\n').length;
    expect(rows).toBeGreaterThanOrEqual(3);
    vi.useFakeTimers();
    const many = fakeSession(screen);
    const cleared = pressKey(many, 'clear-composer', null);
    await vi.advanceTimersByTimeAsync(rows * CLEAR_KEY_GAP_MS);
    expect(await cleared).toEqual({ status: 'written' });
    expect(many.writes.map(w => w.data)).toEqual([CTRL_U, ...Array.from({ length: rows - 1 }, () => `${BACKSPACE}${CTRL_U}`)]);
    const gaps = many.writes.slice(1).map((w, i) => w.at - many.writes[i].at);
    expect(new Set(gaps)).toEqual(new Set([CLEAR_KEY_GAP_MS]));
    screen.dispose();
  });

  it('a terminal that takes no bytes: not-writable; a Clear it refused partway: not-writable, never written', async () => {
    const capture = loadCapture('stop-text');
    const { screen } = await screenAt(capture, 3_000);
    const session = fakeSession(screen);
    session.writable = false;
    expect(await pressKey(session, 'escape', null)).toEqual({ status: 'not-writable' });
    screen.dispose();

    const narrow = loadCapture('stop-text-40');
    const typed = (await screenAt(narrow, narrow.expected.enterAt - 100)).screen;
    vi.useFakeTimers();
    const partway = fakeSession(typed);
    partway.refuseFrom = 1;
    const cleared = pressKey(partway, 'clear-composer', null);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await cleared).toEqual({ status: 'not-writable' });
    expect(partway.typed).toBe(0);
    typed.dispose();
  });
});

describe('the keys against the lock\'s other writers (SC2.26)', () => {
  it('Stop behind a line waits for its Enter and the input settle, within the operator ceiling', async () => {
    const capture = loadCapture('stop-text');
    const { screen } = await screenAt(capture, 3_000); // working, the box empty
    vi.useFakeTimers();
    const start = Date.now();
    const session = fakeSession(screen);
    const line = deliverLine(session, 'a line from the page');
    let answeredAt = 0;
    const stop = pressKey(session, 'escape', null).then(outcome => {
      answeredAt = Date.now();
      return outcome;
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await line).toBe('written');
    expect(await stop).toEqual({ status: 'written' });
    const data = session.writes.map(w => w.data);
    expect(data.at(-1)).toBe(ESC);
    expect(data.at(-2)).toBe('\r');
    expect(answeredAt - start).toBeLessThan(OPERATOR_SUBMIT_WAIT_CEILING_MS);
    screen.dispose();
  });

  it('the lock held past 2 s: busy, nothing written', async () => {
    const capture = loadCapture('stop-text');
    const { screen } = await screenAt(capture, 3_000);
    vi.useFakeTimers();
    const session = fakeSession(screen);
    const long = submitToSession(session.id, () => 3_000, undefined, { kind: 'delivery-write' });
    const stop = pressKey(session, 'escape', null);
    await vi.advanceTimersByTimeAsync(LINE_LOCK_WAIT_MS);
    expect(await stop).toEqual({ status: 'busy' });
    await vi.advanceTimersByTimeAsync(1_500);
    await long;
    expect(session.writes).toEqual([]);
    screen.dispose();
  });

  it('a screen that never settles: busy after 1 s of looking, nothing written', async () => {
    vi.useFakeTimers();
    const session = fakeSession(null);
    const start = Date.now();
    const stop = pressKey(session, 'escape', null);
    await vi.advanceTimersByTimeAsync(BOX_LOOK_MS);
    expect(await stop).toEqual({ status: 'busy' });
    expect(Date.now() - start).toBe(BOX_LOOK_MS);
    expect(session.writes).toEqual([]);
  });
});

describe('the watch after a Stop (R7.3), on the recorded Stops', () => {
  /** Watch from just after the capture's Esc, as Tower would after writing it. */
  async function watchAfterEsc(name: string, last: LastLine | null) {
    const capture = loadCapture(name);
    const escapeAt = capture.expected.escapeAt!;
    const { screen, feedUntil } = await screenAt(capture, escapeAt);
    const clock = captureClock(escapeAt, feedUntil);
    const session = fakeSession(screen, clock.now);
    session.lastInputAt = escapeAt; // the Esc itself
    const back = await watchHandBack(session, last, { clock });
    screen.dispose();
    return { back, watched: clock.at() - escapeAt };
  }

  it('stop-early: the prompt comes back to the box: handed back when it is the last line', async () => {
    const prompt = loadCapture('stop-early').expected.prompt;
    const { back, watched } = await watchAfterEsc('stop-early', { text: prompt, pasted: false });
    expect(back).toEqual({ composerBusy: true, handedBack: true });
    expect(watched).toBeLessThan(1_000);
  });

  it('stop-early, the turn started from the terminal: the box holds text, not this connection\'s line', async () => {
    expect((await watchAfterEsc('stop-early', LINE)).back).toEqual({ composerBusy: true, handedBack: false });
    expect((await watchAfterEsc('stop-early', null)).back).toEqual({ composerBusy: true, handedBack: false });
  });

  it.each(['stop-text', 'stop-queued'])('%s: the box stays empty, so nothing after the 4 s watch', async name => {
    const { back, watched } = await watchAfterEsc(name, LINE);
    expect(back).toBeNull();
    expect(watched).toBe(STOP_WATCH_MS);
  });

  it('ends early when the connection closed', async () => {
    const session = fakeSession(null);
    expect(await watchHandBack(session, LINE, { stopped: () => true })).toBeNull();
  });
});
