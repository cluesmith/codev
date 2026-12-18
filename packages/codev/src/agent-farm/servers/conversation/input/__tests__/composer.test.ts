/**
 * A settled reading of Claude Code's box (Spec 2141, detail 8 and 9; SC2.19), over Claude Code's own
 * recorded output: step 1's six captures and phase 1's five, read after every byte through each stretch
 * where the cursor is shown (`replay.ts`).
 *
 * Ground truth, from the captures themselves:
 *   - what was written into the box: the turn's prompt, a queued line, a delivered message, a draft. A
 *     reading of the box's text is always one of those, or the start of one (never a half-drawn mix);
 *   - the box's timeline phase 1 recorded from its script's own keys: where it held text, no reading
 *     says empty; where it was empty, none says text or no box;
 *   - the turn's served states and the Esc: an empty box reads working while the turn runs, and not
 *     once the Esc has stopped it;
 *   - the permission capture's dialog, and the first-run and account-dialog recordings: no box, named.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { firstRunGateDetail, type FirstRunScreen } from '@cluesmith/codev-sdk/hold-verdict';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from '../../../mailbox-delivery.js';
import { loadCapture, type Capture, type Expected } from '../../live/__tests__/harness.js';
import {
  BOX_LOOK_INTERVAL_MS,
  BOX_LOOK_MS,
  holdsDraft,
  lookForSettledBox,
  readAboveBox,
  readBox,
  readableDraft,
  waitForPlaceholders,
  type BoxClock,
  type BoxReading,
  type SettledBox,
} from '../composer.js';
import { IMAGE_ATTACH_WAIT_MS } from '@cluesmith/codev-types';
import { ClaudeScreen } from '../../../../__tests__/e2e/conversation-screen.js';
import { ALL_CAPTURES, STEP2_CAPTURES, TIMELINE_SKEW_MS, knownUntil, replayReadings, type Reading } from './replay.js';
import { CLAUDE_INPUT } from '../profiles.js';

/** How long before the Stop hook's `idle` Claude Code may already have taken its working signs down. */
const IDLE_REPORTED_LATE_MS = 200;
/** How long after an Esc Claude Code may still show itself working (measured: about 100 ms). */
const ESC_TAKES_EFFECT_MS = 300;

const replays = new Map<string, { capture: Capture; readings: Reading[] }>();
function replayed(name: string): { capture: Capture; readings: Reading[] } {
  let run = replays.get(name);
  if (run === undefined) {
    const capture = loadCapture(name);
    run = { capture, readings: replayReadings(capture) };
    replays.set(name, run);
  }
  return run;
}

const settled = (readings: readonly Reading[]): Array<Reading & { reading: SettledBox }> =>
  readings.filter((r): r is Reading & { reading: SettledBox } => r.reading.settled);

/** White space of every kind as one space: the box wraps a line onto rows, and draws no-break spaces. */
const words = (text: string): string => text.replace(/[\s ]+/gu, ' ').trim();

/** Everything written into the box during the capture: its prompts, and a draft that was cleared. */
function typedTexts(expected: Expected): string[] {
  const texts = [expected.prompt, expected.queuedLine, expected.draft, ...expected.blocks.filter(b => b.kind === 'prompt').map(b => b.text)];
  return texts.filter((text): text is string => typeof text === 'string' && text !== '').map(words);
}

/** The readings that show the screen from `from` until `until`: the state at `from`, and every reading after it. */
function readingsBetween(readings: readonly Reading[], from: number, until: number): Reading[] {
  const atStart = readings.filter(r => r.t <= from).at(-1);
  const after = readings.filter(r => r.t > from && r.t < until);
  return atStart === undefined ? after : [atStart, ...after];
}

/** Where the served states and the Esc say a turn runs: from each `working` to the next `idle`, or the Esc. */
function workingWindows(expected: Expected): Array<[number, number]> {
  const windows: Array<[number, number]> = [];
  const escapeAt = expected.escapeAt ?? null;
  let from: number | null = null;
  for (const state of expected.states) {
    if (state.activity !== 'idle' && from === null) from = state.t;
    if (state.activity === 'idle' && from !== null) {
      windows.push([from, state.t - IDLE_REPORTED_LATE_MS]);
      from = null;
    }
  }
  if (from !== null) windows.push([from, escapeAt !== null && escapeAt > from ? escapeAt : expected.endAt]);
  return windows.map(([start, end]): [number, number] => [start, escapeAt !== null && escapeAt > start ? Math.min(end, escapeAt) : end]);
}

describe.each(ALL_CAPTURES)('the box over the %s capture, read after every byte', name => {
  it('settles often, and never reads "no box" on a half-drawn screen (only on the permission dialog)', () => {
    const { readings } = replayed(name);
    const reads = settled(readings);
    expect(reads.length).toBeGreaterThan(50);
    expect(reads.filter(r => r.fine).length).toBeGreaterThan(50);
    for (const { t, reading } of reads) {
      if (reading.box !== 'none') continue;
      // A line is refused on `none`. The only one in these recordings is the permission dialog.
      expect({ name, t, reading }).toMatchObject({ name: 'permission', reading: { ask: true, working: true, screen: null } });
    }
  });

  it('reads as the box\'s text only what was written into the box, or the start of it', () => {
    const { capture, readings } = replayed(name);
    const typed = typedTexts(capture.expected);
    const texts = settled(readings).flatMap(r => (r.reading.box === 'text' ? [r.reading.text] : []));
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(words(text)).not.toBe('');
      expect({ text, matches: typed.some(whole => whole.startsWith(words(text))) }).toEqual({ text, matches: true });
    }
  });

  it('reads Claude Code working on an empty box while its turn runs', () => {
    const { capture, readings } = replayed(name);
    const windows = workingWindows(capture.expected);
    expect(windows.length).toBeGreaterThan(0);
    for (const [from, until] of windows) {
      const reads = settled(readingsBetween(readings, from, until)).filter(r => r.reading.box !== 'text');
      expect(reads.length).toBeGreaterThan(0);
      for (const { t, reading } of reads) expect({ t, working: reading.working }).toEqual({ t, working: true });
    }
  });
});

describe.each(STEP2_CAPTURES)('the box over the %s capture, against its timeline', name => {
  it('never reads empty while the box holds text, nor text or no box while it is empty', () => {
    const { capture, readings } = replayed(name);
    const timeline = capture.expected.box ?? [];
    expect(timeline.length).toBeGreaterThan(1);
    const spans = timeline.filter(entry => knownUntil(entry, capture.expected) > entry.t + TIMELINE_SKEW_MS);
    expect(spans.length).toBeGreaterThan(0);
    for (const entry of spans) {
      const reads = settled(readingsBetween(readings, entry.t + TIMELINE_SKEW_MS, knownUntil(entry, capture.expected)));
      // At least the screen as it stood then: each entry was noted at a quiet moment.
      expect({ after: entry.after, t: entry.t, checked: reads.length > 0 }).toEqual({ after: entry.after, t: entry.t, checked: true });
      for (const { t, reading } of reads) {
        expect({ t, after: entry.after, box: reading.box }).toEqual({ t, after: entry.after, box: entry.box });
      }
    }
  });

  it('reads Claude Code not working once an Esc has taken effect', () => {
    const { capture, readings } = replayed(name);
    const escapeAt = capture.expected.escapeAt ?? null;
    if (escapeAt === null) return;
    const reads = settled(readingsBetween(readings, escapeAt + ESC_TAKES_EFFECT_MS, capture.expected.endAt));
    expect(reads.length).toBeGreaterThan(0);
    for (const { t, reading } of reads) expect({ t, working: reading.working }).toEqual({ t, working: false });
  });
});

describe('the permission capture: the ask\'s dialog (detail 9)', () => {
  it('reads no box, an ask, and working, though Claude Code leaves the cursor hidden under the dialog', () => {
    const { readings } = replayed('permission');
    const dialog = settled(readings).filter(r => r.reading.box === 'none');
    expect(dialog.length).toBeGreaterThan(0);
    for (const { reading } of dialog) expect(reading).toEqual({ settled: true, box: 'none', working: true, screen: null, ask: true });
    expect(dialog.every(r => !r.fine)).toBe(true);
  });

  it('never reads a box under the dialog', () => {
    const { readings } = replayed('permission');
    const firstDialog = settled(readings).find(r => r.reading.box === 'none');
    const lastDialog = settled(readings).filter(r => r.reading.box === 'none').at(-1);
    expect(firstDialog && lastDialog).toBeTruthy();
    const under = readings.filter(r => r.t >= firstDialog!.t && r.t <= lastDialog!.t);
    for (const { t, reading } of under) {
      expect({ t, box: reading.settled ? reading.box : 'unsettled' }).not.toMatchObject({ box: expect.stringMatching(/^(?:empty|text)$/) });
    }
  });
});

/** A mirror showing `raw` at `cols`×`rows`, parsed. */
async function showing(raw: string, cols: number, rows: number): Promise<{ gateScreen: SessionScreen; lastInputAt: number; lastResizeAt: number; input: typeof CLAUDE_INPUT }> {
  const screen = new SessionScreen(cols, rows);
  screen.feed(raw);
  await screen.read();
  return { gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT };
}

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', '__tests__', 'fixtures');
const fixture = (dir: string, file: string): string => readFileSync(join(FIXTURES, dir, file), 'utf8');
/** The size a fixture was recorded at: `-<cols>x<rows>` in its name, else 110x32 (the first-run set's). */
function recordedSize(file: string): [number, number] {
  const size = /-(\d+)x(\d+)\./.exec(file);
  return size ? [Number(size[1]), Number(size[2])] : [110, 32];
}

const FIRST_RUN: Record<string, FirstRunScreen> = {
  'claude-folder-trust.txt': 'folder-trust',
  'claude-folder-trust-80x24.txt': 'folder-trust',
  'claude-onboarding.txt': 'onboarding',
  'claude-onboarding-80x24.txt': 'onboarding',
  'claude-bypass-permissions-warning.txt': 'bypass-permissions-warning',
  'claude-bypass-permissions-warning-80x24.txt': 'bypass-permissions-warning',
  'claude-sign-in.txt': 'sign-in',
  'claude-sign-in-80x24.txt': 'sign-in',
};

describe("C2's screens: those only a person answers read no box, named", () => {
  it.each(Object.entries(FIRST_RUN))('%s reads no box, named as %s, not working', async (file, screen) => {
    const [cols, rows] = recordedSize(file);
    const session = await showing(fixture('first-run', file), cols, rows);
    expect(readBox(session, 1e12)).toEqual({ settled: true, box: 'none', working: false, screen: firstRunGateDetail(screen), ask: false });
  });

  it.each(['claude-account-dialog-98x46.txt', 'claude-account-dialog-168x83.txt'])('%s reads no box, the account dialog', async file => {
    const [cols, rows] = recordedSize(file);
    const session = await showing(fixture('dialogs', file), cols, rows);
    expect(readBox(session, 1e12)).toEqual({ settled: true, box: 'none', working: false, screen: 'dialog:account', ask: false });
  });

  it.each([
    ['first-run', 'claude-quoted-trust.written.negative.txt'],
    ['first-run', 'claude-signed-out-composer.negative.txt'],
    ['dialogs', 'claude-account-dialog-quoted-168x83.negative.txt'],
  ])('a screen that only quotes one (%s/%s) is never named', async (dir, file) => {
    const [cols, rows] = recordedSize(file);
    const reading = readBox(await showing(fixture(dir, file), cols, rows), 1e12);
    expect(reading.settled && reading.box === 'none' ? reading.screen : null).toBeNull();
  });
});

describe('readBox: what makes a reading settled (detail 8)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The end of the stop-text capture: an idle Claude Code, its box empty, the cursor shown. */
  async function idleBox(): Promise<{ gateScreen: SessionScreen; lastInputAt: number; lastResizeAt: number; input: typeof CLAUDE_INPUT }> {
    const capture = loadCapture('stop-text');
    return showing(capture.prelude + capture.frames.map(f => f.d).join(''), capture.cols, capture.rows);
  }

  it('the idle box reads empty and not working', async () => {
    expect(readBox(await idleBox(), 1e12)).toEqual({ settled: true, box: 'empty', working: false });
  });

  it('no mirror: no-screen', () => {
    expect(readBox({ gateScreen: null, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, 1e12)).toEqual({ settled: false, why: 'no-screen' });
  });

  it('output fed but not yet parsed: unparsed', async () => {
    const session = await idleBox();
    session.gateScreen.feed('x');
    expect(readBox(session, 1e12)).toEqual({ settled: false, why: 'unparsed' });
    await session.gateScreen.read();
    expect(readBox(session, 1e12).settled).toBe(true);
  });

  it('input within the delivery gate\'s settle: input; from the settle on: settled', async () => {
    const session = await idleBox();
    session.lastInputAt = 5_000;
    expect(readBox(session, 5_000 + INPUT_SETTLE_BEFORE_WRITE_MS - 1)).toEqual({ settled: false, why: 'input' });
    expect(readBox(session, 5_000 + INPUT_SETTLE_BEFORE_WRITE_MS)).toMatchObject({ settled: true, box: 'empty' });
    session.lastInputAt = Number.NaN;
    expect(readBox(session, 1e12)).toEqual({ settled: false, why: 'input' });
  });

  it('the cursor hidden over a box: drawing, until Claude Code shows it again', async () => {
    const session = await idleBox();
    session.gateScreen.feed('\x1b[?25l');
    await session.gateScreen.read();
    expect(readBox(session, 1e12)).toEqual({ settled: false, why: 'drawing' });
    session.gateScreen.feed('\x1b[?25h');
    await session.gateScreen.read();
    expect(readBox(session, 1e12)).toMatchObject({ settled: true, box: 'empty' });
  });

  it('a draft in the box: its text, marker and indent off', () => {
    const { readings } = replayed('draft-while-working');
    const drafts = settled(readings).flatMap(r => (r.reading.box === 'text' ? [r.reading.text] : []));
    expect(drafts).toContain('A draft line that is not sent yet');
  });
});

describe('lookForSettledBox (C1)', () => {
  /** A clock that moves only when slept on, recording what happened in order. */
  function fakeClock(start: number, events: string[]): BoxClock & { at(): number } {
    let now = start;
    return {
      now: () => now,
      at: () => now,
      sleep: async (ms: number) => {
        events.push(`sleep ${ms}`);
        now += ms;
      },
    };
  }

  it('acts on the first settled reading, at once, and answers its value', async () => {
    const session = await (async () => {
      const capture = loadCapture('stop-text');
      return showing(capture.prelude + capture.frames.map(f => f.d).join(''), capture.cols, capture.rows);
    })();
    const events: string[] = [];
    const act = vi.fn((reading: SettledBox) => reading.box);
    const outcome = await lookForSettledBox(session, 10_000 + BOX_LOOK_MS, act, fakeClock(10_000, events));
    expect(outcome).toEqual({ settled: true, value: 'empty' });
    expect(act).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
  });

  it('looks again every 50 ms until the box settles, then acts once', async () => {
    const capture = loadCapture('stop-text');
    const session = await showing(capture.prelude + capture.frames.map(f => f.d).join(''), capture.cols, capture.rows);
    session.lastInputAt = 10_000; // a keystroke now: settled 300 ms from now
    const events: string[] = [];
    const clock = fakeClock(10_000, events);
    const act = vi.fn((reading: SettledBox) => {
      events.push(`act at ${clock.at()}`);
      return reading.box;
    });
    const outcome = await lookForSettledBox(session, 10_000 + BOX_LOOK_MS, act, clock);
    expect(outcome).toEqual({ settled: true, value: 'empty' });
    expect(events).toEqual([...Array.from({ length: 6 }, () => `sleep ${BOX_LOOK_INTERVAL_MS}`), 'act at 10300']);
  });

  it('a box that never settles: no act, and why, after looking until the deadline', async () => {
    const session = { gateScreen: null, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT };
    const events: string[] = [];
    const clock = fakeClock(10_000, events);
    const act = vi.fn();
    const outcome = await lookForSettledBox(session, 10_000 + BOX_LOOK_MS, act, clock);
    expect(outcome).toEqual({ settled: false, why: 'no-screen' });
    expect(act).not.toHaveBeenCalled();
    expect(clock.at()).toBe(10_000 + BOX_LOOK_MS);
    expect(events.length).toBe(BOX_LOOK_MS / BOX_LOOK_INTERVAL_MS);
  });

  it('a deadline already past: one look, no wait', async () => {
    const events: string[] = [];
    const outcome = await lookForSettledBox({ gateScreen: null, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, 9_000, vi.fn(), fakeClock(10_000, events));
    expect(outcome).toEqual({ settled: false, why: 'no-screen' });
    expect(events).toEqual([]);
  });

  it('acts in the same synchronous step as the reading: output landing a moment later is not part of it', async () => {
    const capture = loadCapture('stop-text');
    const session = await showing(capture.prelude + capture.frames.map(f => f.d).join(''), capture.cols, capture.rows);
    // Output that lands at the first chance after this call's synchronous step: a draft typed at the
    // terminal. Were anything awaited between the reading and the act, the act would see it unparsed.
    queueMicrotask(() => session.gateScreen.feed('typed at the terminal'));
    let again: BoxReading | undefined;
    const outcome = await lookForSettledBox(session, Date.now() + BOX_LOOK_MS, reading => {
      again = readBox(session, Date.now());
      return reading.box;
    });
    expect(outcome).toEqual({ settled: true, value: 'empty' });
    expect(again).toMatchObject({ settled: true, box: 'empty' });
    expect(readBox(session, Date.now())).toEqual({ settled: false, why: 'unparsed' });
  });
});

describe('waitForPlaceholders (Spec 2337 R4.1, R4.2)', () => {
  const PATH = '/state/paste-images/paste-00000001-0000-4000-8000-000000000000.png';
  const START = 10_000;
  const screens: SessionScreen[] = [];
  afterEach(() => {
    for (const screen of screens.splice(0)) screen.dispose();
  });

  /**
   * Claude Code's box holding `box`, drawn by the stand-in's drawer, its path pasted at {@link START};
   * and a clock that moves only when slept on, drawing `change.box` once it reaches `change.at`.
   */
  async function pasted(box: string, change: { at: number; box: string } | null) {
    const screen = new SessionScreen(110, 30);
    screens.push(screen);
    const drawer = new ClaudeScreen(async data => screen.feed(data), async () => ({ cols: 110, rows: 30 }));
    drawer.box = box;
    await drawer.status(null);
    await screen.read();
    const readings = vi.spyOn(screen, 'peek');
    let now = START;
    let sleeps = 0;
    const clock: BoxClock & { at(): number; sleeps(): number } = {
      now: () => now,
      at: () => now,
      sleeps: () => sleeps,
      sleep: async ms => {
        sleeps += 1;
        now += ms;
        if (change !== null && now >= change.at && drawer.box !== change.box) {
          drawer.box = change.box;
          await drawer.status(null);
        }
        await screen.read();
      },
    };
    return { session: { gateScreen: screen, lastInputAt: START, lastResizeAt: 0, input: CLAUDE_INPUT }, clock, readings };
  }

  it('shown at the first settled reading that holds the placeholder, after settled readings that did not', async () => {
    const { session, clock, readings } = await pasted(PATH, { at: START + 700, box: '[Image #1] ' });
    expect(await waitForPlaceholders(session, 1, START + IMAGE_ATTACH_WAIT_MS, clock)).toBe('shown');
    expect(clock.at()).toBe(START + 700);
    // Read every 50 ms from the paste: unsettled for the input settle, then the path as text, then the placeholder.
    expect(readings).toHaveBeenCalledTimes(700 / BOX_LOOK_INTERVAL_MS + 1);
  });

  it('counts the line\'s placeholders: two wanted, one shown, then two', async () => {
    const box = `[Image #1] ${PATH}`;
    const { session, clock } = await pasted(box, { at: START + 400, box: '[Image #1] [Image #2] ' });
    expect(await waitForPlaceholders(session, 2, START + IMAGE_ATTACH_WAIT_MS, clock)).toBe('shown');
    expect(clock.at()).toBe(START + 400);
  });

  it('a placeholder that is not the line\'s stands for none of its paths: not-shown, whether its own path is still text or attached (R4.8)', async () => {
    // An image Claude Code finished reading after its cancelled line was emptied out of the box.
    const stillText = await pasted(`[Image #1] ${PATH}`, null);
    expect(await waitForPlaceholders(stillText.session, 1, START + 1_000, stillText.clock)).toBe('not-shown');
    const attached = await pasted(`[Image #1] ${PATH}`, { at: START + 400, box: '[Image #1] [Image #2] ' });
    expect(await waitForPlaceholders(attached.session, 1, START + 1_000, attached.clock)).toBe('not-shown');
  });

  it('text typed at the terminal beside the placeholder: not-shown, so the line is never joined to it', async () => {
    const { session, clock } = await pasted('[Image #1] typed there', null);
    expect(await waitForPlaceholders(session, 1, START + 1_000, clock)).toBe('not-shown');
  });

  it('not-shown at exactly its deadline, never earlier, while the path stays drawn as text', async () => {
    const { session, clock } = await pasted(PATH, null);
    expect(await waitForPlaceholders(session, 1, START + IMAGE_ATTACH_WAIT_MS, clock)).toBe('not-shown');
    expect(clock.at()).toBe(START + IMAGE_ATTACH_WAIT_MS);
  });

  it('stopped when told, before its next reading, writing nothing', async () => {
    const { session, clock, readings } = await pasted(PATH, null);
    expect(await waitForPlaceholders(session, 1, START + IMAGE_ATTACH_WAIT_MS, clock, () => clock.sleeps() === 3)).toBe('stopped');
    expect(clock.at()).toBe(START + 3 * BOX_LOOK_INTERVAL_MS);
    expect(readings).toHaveBeenCalledTimes(3);
  });

  it('a screen that never settles: not-shown at the deadline', async () => {
    let now = START;
    const clock: BoxClock = { now: () => now, sleep: async ms => void (now += ms) };
    expect(await waitForPlaceholders({ gateScreen: null, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, 1, START + 500, clock)).toBe('not-shown');
    expect(now).toBe(START + 500);
  });
});

describe('readAboveBox: the turn\'s prompt and its interrupt row (Spec 2141 R7.5)', () => {
  /** A capture's mirror as it stood at `t`, read above its box. */
  async function aboveAt(name: string, t: number) {
    const capture = loadCapture(name);
    const screen = new SessionScreen(capture.cols, capture.rows);
    screen.feed(capture.prelude);
    for (const frame of capture.frames) if (frame.t <= t) screen.feed(frame.d);
    const above = readAboveBox(await screen.read());
    screen.dispose();
    return { above, capture };
  }

  it('while the turn runs: its prompt as echoed, no interrupt row', async () => {
    const { above, capture } = await aboveAt('stop-early', loadCapture('stop-early').expected.escapeAt!);
    expect(above).toEqual({ interrupted: false, prompt: expect.any(String) });
    expect(words(above!.prompt!)).toBe(words(capture.expected.prompt));
  });

  it('stop-text, after its Esc: the interrupt row under the turn\'s prompt, the reply between them', async () => {
    const { above, capture } = await aboveAt('stop-text', loadCapture('stop-text').expected.escapeAt! + 1_000);
    expect(above?.interrupted).toBe(true);
    expect(words(above!.prompt!)).toBe(words(capture.expected.prompt));
  });

  it('stop-text-40: an earlier turn\'s interrupt row above the turn\'s prompt is not this turn\'s; the new one under it is', async () => {
    const escapeAt = loadCapture('stop-text-40').expected.escapeAt!;
    expect((await aboveAt('stop-text-40', escapeAt)).above?.interrupted).toBe(false);
    expect((await aboveAt('stop-text-40', escapeAt + 1_000)).above?.interrupted).toBe(true);
  });

  it('stop-early, after its Esc: the prompt left the echo for the box, and nothing above names it', async () => {
    const { above } = await aboveAt('stop-early', loadCapture('stop-early').expected.escapeAt! + 1_000);
    expect(above).toEqual({ interrupted: false, prompt: null });
  });

  it('a line queued in the turn is its latest prompt, without Claude Code\'s Queued row under it', async () => {
    // At 4 s the queued line is drawn under the reply, "Queued" hanging from it, while the turn runs.
    const { above, capture } = await aboveAt('stop-queued', 4_000);
    expect(above).toEqual({ interrupted: false, prompt: capture.expected.queuedLine });
  });

  it('no box on screen: null', async () => {
    const screen = new SessionScreen(80, 24);
    screen.feed('just a shell $ ');
    expect(readAboveBox(await screen.read())).toBeNull();
    screen.dispose();
  });
});

describe('what a reading of text says of the box (Issue #2260)', () => {
  const texts = (name: string) => settled(replayed(name).readings).flatMap(r => (r.reading.box === 'text' ? [r.reading] : []));

  it.each(ALL_CAPTURES)('%s: its rows are the rows drawn, the caret at their end, nothing dim; only one row reads whole', name => {
    const readings = texts(name);
    expect(readings.length).toBeGreaterThan(0);
    for (const reading of readings) {
      expect(reading.rows).toBe(reading.text.split('\n').length);
      expect(reading.caretAtEnd).toBe(true);
      expect(reading.dim).toBe(false);
      expect(readableDraft(reading, CLAUDE_INPUT)).toBe(reading.rows === 1 ? reading.text : null);
    }
  });

  it('draft-while-working: the draft typed at the terminal reads whole, one row', () => {
    const drafts = texts('draft-while-working').filter(r => r.text === 'A draft line that is not sent yet');
    expect(drafts.length).toBeGreaterThan(100);
    for (const reading of drafts) expect(readableDraft(reading, CLAUDE_INPUT)).toBe('A draft line that is not sent yet');
  });

  it('stop-text-40: the prompt word-wrapped onto five rows does not read whole (a wrap and a new line look alike)', () => {
    const prompt = texts('stop-text-40').filter(r => words(r.text).endsWith('about how windmills grind grain.'));
    expect(prompt.length).toBeGreaterThan(0);
    for (const reading of prompt) {
      expect(reading.rows).toBe(5);
      expect(readableDraft(reading, CLAUDE_INPUT)).toBeNull();
    }
  });

  /** The stop-text capture's idle box with `typed` fed after its caret. */
  async function typedAtIdle(typed: string): Promise<SettledBox> {
    const capture = loadCapture('stop-text');
    const session = await showing(capture.prelude + capture.frames.map(f => f.d).join('') + typed, capture.cols, capture.rows);
    const reading = readBox(session, 1e12);
    if (!reading.settled) throw new Error(`not settled: ${reading.why}`);
    return reading;
  }

  it('one row typed: read whole, the caret at its end', async () => {
    expect(await typedAtIdle('a draft typed at the terminal')).toMatchObject({ box: 'text', text: 'a draft typed at the terminal', rows: 1, caretAtEnd: true, dim: false });
    const reading = await typedAtIdle('a draft typed at the terminal');
    expect(reading.box === 'text' && readableDraft(reading, CLAUDE_INPUT)).toBe('a draft typed at the terminal');
  });

  it('a paste placeholder: the text it stands for is not on screen, so not read whole', async () => {
    const reading = await typedAtIdle('see [Pasted text #1 +12 lines]');
    expect(reading).toMatchObject({ box: 'text', rows: 1 });
    expect(reading.box === 'text' && readableDraft(reading, CLAUDE_INPUT)).toBeNull();
    const image = await typedAtIdle('[Image #2]');
    expect(image.box === 'text' && readableDraft(image, CLAUDE_INPUT)).toBeNull();
  });

  it('a character drawn dim (a suggestion, not the person\'s): not read whole', async () => {
    const reading = await typedAtIdle('typed \x1b[2msuggested\x1b[22m');
    expect(reading).toMatchObject({ box: 'text', dim: true });
    expect(reading.box === 'text' && readableDraft(reading, CLAUDE_INPUT)).toBeNull();
  });

  it('the caret moved back into the text: not at its end', async () => {
    expect(await typedAtIdle('a draft\x1b[3D')).toMatchObject({ box: 'text', text: 'a draft', caretAtEnd: false });
  });
});

describe('holdsDraft: the box holds exactly this text (Issue #2260)', () => {
  it('exact, but for white space the screen does not show: at a row break, at the end, a no-break space', () => {
    expect(holdsDraft('foo bar', 'foo bar')).toBe(true);
    expect(holdsDraft('foo bar', 'foo bar  ')).toBe(true);
    expect(holdsDraft('foo\u00a0bar', 'foo bar')).toBe(true);
    expect(holdsDraft('please summarise the\nchange', 'please summarise the change')).toBe(true);
    expect(holdsDraft('please summarise the\nchange', 'please summarise the\nchange')).toBe(true);
    expect(holdsDraft('averyveryverylongwo\nrd', 'averyveryverylongword')).toBe(true);
    expect(holdsDraft('one\n\ntwo', 'one\n\ntwo')).toBe(true);
    expect(holdsDraft('  indented', '  indented')).toBe(true);
    expect(holdsDraft('foo\n  bar', 'foo\n  bar')).toBe(true);
    expect(holdsDraft('foo\nbar', 'foo   bar')).toBe(true);
  });

  it('white space the screen shows is part of the text; a prefix, more, a placeholder or nothing is not the text', () => {
    expect(holdsDraft('foobar', 'foo bar')).toBe(false);
    expect(holdsDraft('foo bar', 'foobar')).toBe(false);
    expect(holdsDraft('foo bar', 'foo  bar')).toBe(false);
    expect(holdsDraft('foo bar', 'foo\nbar')).toBe(false);
    expect(holdsDraft('  indented', 'indented')).toBe(false);
    // A continuation row's own leading spaces are text: Claude Code's indent is already off.
    expect(holdsDraft('foo\n  bar', 'foo bar')).toBe(false);
    expect(holdsDraft('foo\n  bar', 'foo\nbar')).toBe(false);
    expect(holdsDraft('the same', 'the same line')).toBe(false);
    expect(holdsDraft('the same line and more', 'the same line')).toBe(false);
    expect(holdsDraft('[Pasted text #2 +1 lines]', 'a\tb')).toBe(false);
    expect(holdsDraft('', '')).toBe(false);
    expect(holdsDraft('   ', 'x')).toBe(false);
    expect(holdsDraft('x', '   ')).toBe(false);
  });
});
