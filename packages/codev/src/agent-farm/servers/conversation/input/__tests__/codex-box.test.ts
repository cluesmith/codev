/**
 * Codex's box, read with Codex's input profile (Spec 2414, Phase 1): empty, text or none; working or
 * not; never an ask; never empty while the box holds text; no reading in a resize's quiet (Phase 2, R4.4).
 *
 * Every check runs on the captured Codex sessions in `codex-captures/` (codex-cli 0.177.4), replayed by
 * `codex-replay.ts` and read at every cut 2141's tests read Claude Code's captures at. Each check names
 * its capture and the measuring script's mark. No test launches Codex.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { CODEX_PROFILE } from '../../../gate-profiles.js';
import { classifyBuffer } from '../../../render-gate.js';
import { BOX_LOOK_MS, lookForSettledBox, readBox, readableDraft, type BoxClock, type BoxReading, type SettledBox, type TextReading } from '../composer.js';
import { CLAUDE_INPUT, CODEX_INPUT } from '../profiles.js';
import { CODEX_CAPTURES, readingAt, replayCodex, type CodexCaptureName, type CodexReplay } from './codex-replay.js';

// One hook per capture, each with its own limit. A replay reads the box after every byte: about 7 s for all
// nine on a developer's machine, and ten times that in CI's coverage run, where one hook for all nine ran
// past 60 s.
const replays = new Map<CodexCaptureName, CodexReplay>();
for (const name of CODEX_CAPTURES) {
  beforeAll(() => {
    replays.set(name, replayCodex(name));
  }, 120_000);
}

const replay = (name: CodexCaptureName): CodexReplay => replays.get(name)!;
const at = (name: CodexCaptureName, mark: string): BoxReading => readingAt(replay(name), mark).reading;

function textAt(name: CodexCaptureName, mark: string): TextReading {
  const reading = at(name, mark);
  if (!reading.settled || reading.box !== 'text') throw new Error(`${name} ${mark}: not text: ${JSON.stringify(reading)}`);
  return reading;
}

const EMPTY_IDLE = { settled: true, box: 'empty', working: false };
const EMPTY_WORKING = { settled: true, box: 'empty', working: true };

describe('Codex\'s box, empty', () => {
  it('the idle box, its dim placeholder drawn (box: startup-idle)', () => {
    expect(at('box', 'startup-idle')).toEqual(EMPTY_IDLE);
  });

  it('after /new, Codex\'s logo drawn again (slash-2: slash-new-settled)', () => {
    expect(at('slash-2', 'slash-new-settled')).toEqual(EMPTY_IDLE);
  });

  it('after each line Codex was given ends its turn (box, extra)', () => {
    for (const mark of ['one-row-done', 'three-rows-done', 'long-six-rows-done', 'image-done']) expect(at('box', mark)).toEqual(EMPTY_IDLE);
    for (const mark of ['at-word-done', 'after-esc-done']) expect(at('extra', mark)).toEqual(EMPTY_IDLE);
  });
});

describe('Codex\'s box, holding text', () => {
  it('a half-typed line (box: half-typed), and the same after an Esc at idle (box: esc-on-half-typed)', () => {
    for (const mark of ['half-typed', 'esc-on-half-typed']) {
      expect(textAt('box', mark)).toMatchObject({ text: 'hello wor', working: false, rows: 1, caretAtEnd: true, caretOnLastRow: true, dim: false });
    }
    expect(readableDraft(textAt('box', 'half-typed'), CODEX_INPUT)).toBe('hello wor');
  });

  it('two pasted rows, the continuation\'s two-space indent taken off (box: draft-two-rows; extra: three-rows-pasted)', () => {
    expect(textAt('box', 'draft-two-rows')).toMatchObject({ text: 'first row of a draft\nsecond row of a draft', rows: 2, caretAtEnd: true });
    expect(textAt('extra', 'three-rows-pasted')).toMatchObject({ text: 'row one\nrow two\nrow three', rows: 3 });
  });

  it('a 1,000-character paste shows as its text (extra: paste-1000)', () => {
    const reading = textAt('extra', 'paste-1000');
    expect(reading.text.replace(/\n/gu, '')).toBe('c'.repeat(1_000));
  });

  it('a 1,001-character paste shows as Codex\'s placeholder, and is no draft the page can take (extra: paste-1001)', () => {
    const reading = textAt('extra', 'paste-1001');
    expect(reading).toMatchObject({ text: '[Pasted Content 1001 chars]', rows: 1 });
    expect(readableDraft(reading, CODEX_INPUT)).toBeNull();
    expect(textAt('box', 'paste-1200').text).toBe('[Pasted Content 1200 chars]');
  });

  it('an image\'s path pasted shows as [Image #1], for each of the four types (images)', () => {
    for (const kind of ['png', 'jpeg', 'gif', 'webp']) {
      const reading = textAt('images', `image-${kind}`);
      expect(reading.text).toBe('[Image #1]');
      expect(readableDraft(reading, CODEX_INPUT)).toBeNull();
    }
  });

  it('`/` and `/st` with Codex\'s command list open above the box, its selected row also marked `›` (box: slash-popup; edges: slash-st-pasted)', () => {
    expect(textAt('box', 'slash-popup').text).toBe('/');
    expect(textAt('edges', 'slash-st-pasted').text).toBe('/st');
  });

  it('an unknown command left in the box after Enter, the cursor at its start (slash-1: slash-unknown-after-enter)', () => {
    expect(textAt('slash-1', 'slash-unknown-after-enter')).toMatchObject({
      text: '/arch-init',
      caretAtEnd: false,
      caretOnLastRow: true,
    });
  });

  it('a line wrapped at 40 columns reads as its text, never empty (edges: narrow-two-rows-before-ctrl-u-3, past the resize\'s quiet)', () => {
    expect(textAt('edges', 'narrow-two-rows-before-ctrl-u-3')).toMatchObject({
      text: 'one logical line that is long enough\nto wrap over three rows at forty\ncolumnsfirst row',
      rows: 3,
    });
  });
});

describe('Codex\'s approval dialog: none, never an ask', () => {
  it('reads none while it shows, with the cursor hidden (approval: approval, approval-5s)', () => {
    for (const mark of ['approval', 'approval-5s']) {
      const reading = readingAt(replay('approval'), mark);
      expect(reading.reading).toEqual({ settled: true, box: 'none', working: false, screen: null, ask: false });
      expect(reading.hidden).toBe(true);
    }
  });

  it('no reading in any capture is an ask', () => {
    for (const name of CODEX_CAPTURES) {
      for (const { reading } of replay(name).readings) if (reading.settled && reading.box === 'none') expect(reading.ask).toBe(false);
    }
  });
});

describe('Codex at work: `esc to interrupt` in its Working row above the box, or in the footer under it (R4.3)', () => {
  it('working through each captured turn, with the box empty (turn)', () => {
    for (const mark of ['steer', 'queue', 't2-after-tab#12', 't3-working', 't3-after-esc#1']) expect(at('turn', mark)).toEqual(EMPTY_WORKING);
  });

  it('working before the reply streams, by the Working row alone: the footer does not say so yet (turn: t1-working)', () => {
    expect(at('turn', 't1-working')).toEqual(EMPTY_WORKING);
  });

  it('working 250 ms after each line\'s Enter, whichever of the two shows it then (box, extra, turn)', () => {
    let enters = 0;
    for (const name of ['box', 'extra', 'turn'] as const) {
      const { readings, inputs } = replay(name);
      for (const { t } of inputs.filter(input => input.data === '\r')) {
        const after = readings.find(entry => entry.t >= t + 250 && entry.reading.settled);
        expect({ name, t, working: after?.reading.settled === true && after.reading.working }).toEqual({ name, t, working: true });
        enters += 1;
      }
    }
    expect(enters).toBe(11);
  });

  it('working with a draft in the box (turn: t1-working-with-draft, t2-after-tab#1, t4-working-with-draft)', () => {
    expect(textAt('turn', 't1-working-with-draft')).toMatchObject({ text: 'a draft wh', working: true });
    expect(textAt('turn', 't2-after-tab#1')).toMatchObject({ working: true });
    expect(textAt('turn', 't4-working-with-draft')).toMatchObject({ text: 'half typ', working: true });
  });

  it('idle once each turn ends, the draft kept where there was one (turn)', () => {
    for (const mark of ['t1-done', 't2-and-queued-done', 't3-after-esc#12', 't3-done', 't4-done']) expect(at('turn', mark)).toEqual(EMPTY_IDLE);
    expect(textAt('turn', 't4-after-esc#12')).toMatchObject({ text: 'half typ', working: false });
  });

  it('idle after an Esc at the idle box, whose footer reads `esc again to edit previous message` (box, turn, extra)', () => {
    expect(at('box', 'esc-empty-after-turn')).toEqual(EMPTY_IDLE);
    expect(at('turn', 'esc-empty-after-turns')).toEqual(EMPTY_IDLE);
    expect(at('extra', 'esc-at-idle')).toEqual(EMPTY_IDLE);
  });
});

/** Whether a reading at capture time `t` is within the quiet of a resize `replay` records (R4.4). */
const inQuiet = ({ resizes }: CodexReplay, t: number): boolean => resizes.some(resize => t >= resize.t && t < resize.t + CODEX_INPUT.resizeQuietMs);

describe('every cut of every capture', () => {
  it('a reading with the cursor hidden is unsettled `drawing` (`resize` in a resize\'s quiet), but for Codex\'s approval dialog', () => {
    let hidden = 0;
    for (const name of CODEX_CAPTURES) {
      const { readings, inputs } = replay(name);
      // The dialog opens on the turn the line asked for: nothing before that line may read settled with the cursor hidden.
      const dialogFrom = name === 'approval' ? inputs.find(input => input.who === 'tower')!.t : Infinity;
      readings.forEach((entry, i) => {
        if (!entry.hidden) return;
        hidden += 1;
        if (entry.reading.settled && entry.t < dialogFrom) throw new Error(`${name} reading ${i} (after ${entry.mark}): settled with the cursor hidden`);
        if (entry.reading.settled) expect(entry.reading).toEqual({ settled: true, box: 'none', working: false, screen: null, ask: false });
        else expect(entry.reading.why).toBe(inQuiet(replay(name), entry.t) ? 'resize' : 'drawing');
      });
    }
    expect(hidden).toBeGreaterThan(1_000);
  });

  it('never an empty box while the box holds text: an empty reading\'s screen has nothing at normal intensity between Codex\'s two rules', () => {
    // Judged on the screen the reader saw. Two stretches of one capture show Codex's box behind what it held, so the screen is
    // the only truth there is: `edges` leaves out the `@` popup's frames (they list other sessions), and after its resize Codex
    // drew nothing for 2 s while a pasted line sat in its box. No reading in that resize's quiet settles (R4.4, below).
    let empties = 0;
    for (const name of CODEX_CAPTURES) {
      for (const entry of replay(name).readings) {
        if (!entry.reading.settled || entry.reading.box !== 'empty') continue;
        empties += 1;
        expect({ name, t: entry.t, mark: entry.mark, textBetweenRules: entry.textBetweenRules }).toMatchObject({ textBetweenRules: false });
      }
    }
    expect(empties).toBeGreaterThan(50_000);
  });
});

/** Codex's 120×40 screen, `bottom` drawn at its foot and the cursor at `cursor` (row from the top of `bottom`). */
async function drawn(bottom: string[], cursor: { row: number; col: number }): Promise<SessionScreen> {
  const cols = 120;
  const rows = 40;
  const screen = new SessionScreen(cols, rows);
  const top = rows - bottom.length;
  let raw = '\x1b[2J';
  bottom.forEach((line, i) => {
    raw += `\x1b[${top + i + 1};1H${line}`;
  });
  raw += `\x1b[${top + cursor.row + 1};${cursor.col + 1}H\x1b[?25h`;
  screen.feed(raw);
  await screen.read();
  return screen;
}

const RULE = '─'.repeat(120);
const DIM = (text: string): string => `\x1b[2m${text}\x1b[22m`;
const STATUS = '  GPT-6-Luna low · ~/x';

describe('constructed screens', () => {
  it('an empty first row over a row Codex\'s status line patterns match reads none, where the gate alone reads clean', async () => {
    for (const second of ['  ~/notes', '  gpt-5 notes']) {
      const screen = await drawn(['', RULE, '›', second, RULE, STATUS, `  ${DIM('? for shortcuts')}`], { row: 3, col: second.length });
      const view = screen.peek()!;
      expect(classifyBuffer(view.term, view.cols, view.rows, CODEX_PROFILE).clean).toBe(true);
      expect(readBox({ gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CODEX_INPUT }, 1e12)).toMatchObject({ settled: true, box: 'none' });
      screen.dispose();
    }
  });

  it('the idle frame drawn by hand reads empty, so the guard above is all that differs', async () => {
    const screen = await drawn(['', RULE, `› ${DIM('Ask Codex to do anything')}`, RULE, STATUS, `  ${DIM('? for shortcuts')}`], { row: 2, col: 2 });
    expect(readBox({ gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CODEX_INPUT }, 1e12)).toEqual(EMPTY_IDLE);
    screen.dispose();
  });

  it('a line under the `@` popup reads as text (the capture leaves the popup\'s frames out)', async () => {
    const popup = [`  ${DIM('README.md')}`, `  ${DIM('enter/tab insert · esc close')}`];
    const screen = await drawn([...popup, RULE, '› look at @READ', RULE, STATUS, ''], { row: 3, col: 15 });
    expect(readBox({ gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CODEX_INPUT }, 1e12)).toMatchObject({ settled: true, box: 'text', text: 'look at @READ' });
    screen.dispose();
  });
});

describe('after a resize (R4.4, SC6)', () => {
  it('edges: from the 120→40 resize until 3 s after it no reading settles, the line pasted in the quiet keeping Codex\'s first frame from counting (narrow-idle)', () => {
    const edges = replay('edges');
    const [resize] = edges.resizes;
    expect(resize).toMatchObject({ cols: 40, rows: 40 });
    expect(edges.inputs.filter(input => input.t > resize!.t && input.t < resize!.t + 2000)).toHaveLength(1);
    expect(at('edges', 'narrow-idle')).toEqual({ settled: false, why: 'resize' });
    const after = edges.readings.filter(entry => entry.t >= resize!.t);
    const quiet = after.filter(entry => entry.t < resize!.t + CODEX_INPUT.resizeQuietMs);
    // The quiet holds readings with the cursor shown, which read the old frame re-wrapped, and Codex's first frame.
    expect(quiet.filter(entry => !entry.hidden).length).toBeGreaterThan(5);
    for (const entry of quiet) expect(entry.reading).toEqual({ settled: false, why: 'resize' });
    const first = after.find(entry => entry.reading.settled)!;
    expect(first.t).toBeGreaterThanOrEqual(resize!.t + CODEX_INPUT.resizeQuietMs);
    expect(first.reading).toMatchObject({ settled: true, box: 'text', text: 'one logical line that is long enough\nto wrap over three rows at forty\ncolumnsfirst row' });
  });

  it('edges, the paste not given in the quiet: the readings settle at Codex\'s first frame, 2.0 s after the resize, and that frame draws the box empty with the paste held', () => {
    const edges = replayCodex('edges', { noteInputs: false });
    const [resize] = edges.resizes;
    const after = edges.readings.filter(entry => entry.t >= resize!.t);
    const first = after.findIndex(entry => entry.reading.settled);
    for (const entry of after.slice(0, first)) expect(entry.reading).toEqual({ settled: false, why: 'resize' });
    expect(after[first]!.t - resize!.t).toBeGreaterThanOrEqual(2000);
    expect(after[first]!.t - resize!.t).toBeLessThan(2100);
    expect(after[first]!.reading).toEqual(EMPTY_IDLE);
    // Codex drew the paste it held 2 ms later: a frame after input given in the quiet does not show the box.
    const drawnAt = after.find(entry => entry.reading.settled && entry.reading.box === 'text')!;
    expect(drawnAt.t - after[first]!.t).toBeLessThan(10);
    expect(drawnAt.reading).toMatchObject({ text: 'one logical line that is long enough\nto wrap over three rows at forty\ncolumns' });
  }, 30_000);

  const T0 = 10_000;
  const screens: SessionScreen[] = [];
  afterEach(() => {
    for (const screen of screens.splice(0)) screen.dispose();
  });

  /** Codex's idle frame at `cols` by 40 as Codex draws one: in a synchronized update, the cursor hidden, then shown at its end. */
  function idleFrame(cols: number): string {
    const rule = '─'.repeat(cols);
    const bottom = ['', rule, `› ${DIM('Ask Codex to do anything')}`, rule, STATUS, `  ${DIM('? for shortcuts')}`];
    let raw = '\x1b[?2026h\x1b[?25l\x1b[2J';
    bottom.forEach((line, i) => {
      raw += `\x1b[${40 - bottom.length + i + 1};1H${line}`;
    });
    return `${raw}\x1b[${40 - bottom.length + 3};3H\x1b[?25h\x1b[?2026l`;
  }

  /** Codex idle at 120 columns, then resized to 40 at {@link T0}: its session, read with `input`. */
  async function resized(input = CODEX_INPUT) {
    const screen = new SessionScreen(120, 40);
    screens.push(screen);
    screen.feed(idleFrame(120));
    await screen.read();
    const session = { gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input };
    expect(readBox(session, T0)).toEqual(EMPTY_IDLE);
    screen.resize(40, 40);
    session.lastResizeAt = T0;
    return { screen, session };
  }

  /** A clock that moves only when slept on, running each of `events` once it reaches the event's time. */
  function clockWith(start: number, events: Array<{ at: number; run: () => unknown }>): BoxClock {
    let now = start;
    const due = [...events];
    return {
      now: () => now,
      sleep: async (ms: number) => {
        now += ms;
        while (due.length > 0 && due[0]!.at <= now) await due.shift()!.run();
      },
    };
  }

  it('a reading in the quiet is unsettled `resize`; Codex\'s next frame settles it', async () => {
    const { screen, session } = await resized();
    expect(readBox(session, T0 + 100)).toEqual({ settled: false, why: 'resize' });
    expect(readBox(session, T0 + 2900)).toEqual({ settled: false, why: 'resize' });
    screen.feed(idleFrame(40));
    await screen.read();
    expect(readBox(session, T0 + 2000)).toEqual(EMPTY_IDLE);
  });

  it('3 s after the resize a reading counts, whether Codex has drawn or not', async () => {
    const { session } = await resized();
    expect(readBox(session, T0 + CODEX_INPUT.resizeQuietMs - 1)).toEqual({ settled: false, why: 'resize' });
    expect(readBox(session, T0 + CODEX_INPUT.resizeQuietMs).settled).toBe(true);
  });

  it('input given before Codex draws: its next frame does not end the quiet, the 3 s do', async () => {
    const { screen, session } = await resized();
    screen.noteInput();
    screen.feed(idleFrame(40));
    await screen.read();
    expect(readBox(session, T0 + 2000)).toEqual({ settled: false, why: 'resize' });
    expect(readBox(session, T0 + CODEX_INPUT.resizeQuietMs)).toEqual(EMPTY_IDLE);
  });

  it('a Claude Code session never reads `resize`', async () => {
    const { session } = await resized(CLAUDE_INPUT);
    for (let t = T0; t <= T0 + 3000; t += 100) expect(readBox(session, t)).not.toEqual({ settled: false, why: 'resize' });
  });

  it('a look started 0.5 s into the quiet waits it out and acts at Codex\'s frame, past its own deadline', async () => {
    const { screen, session } = await resized();
    const clock = clockWith(T0 + 500, [{ at: T0 + 2000, run: () => { screen.feed(idleFrame(40)); return screen.read(); } }]);
    const actedAt: number[] = [];
    const outcome = await lookForSettledBox(session, T0 + 500 + BOX_LOOK_MS, (reading: SettledBox) => {
      actedAt.push(clock.now());
      return reading.box;
    }, clock);
    expect(outcome).toEqual({ settled: true, value: 'empty' });
    expect(actedAt).toEqual([T0 + 2000]);
  });

  it('a look in a quiet Codex never draws in reads once the 3 s have passed', async () => {
    const { session } = await resized();
    const clock = clockWith(T0 + 500, []);
    const actedAt: number[] = [];
    const outcome = await lookForSettledBox(session, T0 + 500 + BOX_LOOK_MS, () => actedAt.push(clock.now()), clock);
    expect(outcome.settled).toBe(true);
    expect(actedAt).toEqual([T0 + CODEX_INPUT.resizeQuietMs]);
  });

  it('a resize in the quiet: the look ends unsettled at its deadline plus the quiet, never later', async () => {
    const { screen, session } = await resized();
    const clock = clockWith(T0 + 500, [{ at: T0 + 2500, run: () => { screen.resize(120, 40); session.lastResizeAt = T0 + 2500; } }]);
    const act = vi.fn();
    const outcome = await lookForSettledBox(session, T0 + 500 + BOX_LOOK_MS, act, clock);
    expect(outcome).toEqual({ settled: false, why: 'resize' });
    expect(act).not.toHaveBeenCalled();
    expect(clock.now()).toBe(T0 + 500 + BOX_LOOK_MS + CODEX_INPUT.resizeQuietMs);
  });
});
