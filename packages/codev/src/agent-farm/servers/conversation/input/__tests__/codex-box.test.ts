/**
 * Codex's box, read with Codex's input profile (Spec 2414, Phase 1): empty, text or none; working or
 * not; never an ask; never empty while the box holds text.
 *
 * Every check runs on the captured Codex sessions in `codex-captures/` (codex-cli 0.177.4), replayed by
 * `codex-replay.ts` and read at every cut 2141's tests read Claude Code's captures at. Each check names
 * its capture and the measuring script's mark. No test launches Codex.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { CODEX_PROFILE } from '../../../gate-profiles.js';
import { classifyBuffer } from '../../../render-gate.js';
import { readBox, readableDraft, type BoxReading, type TextReading } from '../composer.js';
import { CODEX_INPUT } from '../profiles.js';
import { CODEX_CAPTURES, readingAt, replayCodex, type CodexCaptureName, type CodexReplay } from './codex-replay.js';

const replays = new Map<CodexCaptureName, CodexReplay>();
beforeAll(() => {
  for (const name of CODEX_CAPTURES) replays.set(name, replayCodex(name));
}, 60_000);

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

  it('a line wrapped at 40 columns reads as its text, never empty (edges: narrow-two-rows)', () => {
    expect(textAt('edges', 'narrow-two-rows').text.startsWith('one logical line that is long enough')).toBe(true);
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

describe('Codex at work: the footer\'s `esc to interrupt`', () => {
  it('working through each captured turn, with the box empty (turn)', () => {
    for (const mark of ['steer', 'queue', 't2-after-tab#12', 't3-working', 't3-after-esc#1']) expect(at('turn', mark)).toEqual(EMPTY_WORKING);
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

describe('every cut of every capture', () => {
  it('a reading with the cursor hidden is unsettled `drawing`, but for Codex\'s approval dialog', () => {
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
        else expect(entry.reading.why).toBe('drawing');
      });
    }
    expect(hidden).toBeGreaterThan(1_000);
  });

  it('never an empty box while the box holds text: an empty reading\'s screen has nothing at normal intensity between Codex\'s two rules', () => {
    // Judged on the screen the reader saw. Two stretches of one capture show Codex's box behind what it held, so the screen is
    // the only truth there is: `edges` leaves out the `@` popup's frames (they list other sessions), and after its resize Codex
    // drew nothing for 2 s while a pasted line sat in its box. That resize's quiet is Phase 2's to wait out.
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
      expect(readBox({ gateScreen: screen, lastInputAt: 0, input: CODEX_INPUT }, 1e12)).toMatchObject({ settled: true, box: 'none' });
      screen.dispose();
    }
  });

  it('the idle frame drawn by hand reads empty, so the guard above is all that differs', async () => {
    const screen = await drawn(['', RULE, `› ${DIM('Ask Codex to do anything')}`, RULE, STATUS, `  ${DIM('? for shortcuts')}`], { row: 2, col: 2 });
    expect(readBox({ gateScreen: screen, lastInputAt: 0, input: CODEX_INPUT }, 1e12)).toEqual(EMPTY_IDLE);
    screen.dispose();
  });

  it('a line under the `@` popup reads as text (the capture leaves the popup\'s frames out)', async () => {
    const popup = [`  ${DIM('README.md')}`, `  ${DIM('enter/tab insert · esc close')}`];
    const screen = await drawn([...popup, RULE, '› look at @READ', RULE, STATUS, ''], { row: 3, col: 15 });
    expect(readBox({ gateScreen: screen, lastInputAt: 0, input: CODEX_INPUT }, 1e12)).toMatchObject({ settled: true, box: 'text', text: 'look at @READ' });
    screen.dispose();
  });
});
