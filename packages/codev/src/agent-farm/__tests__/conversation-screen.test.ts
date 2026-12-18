/**
 * Spec 2136: the suite's and the replay's screen writer (`e2e/conversation-screen.ts`) draws a turn's
 * prompt as Claude Code 2.1.340 does. In the Codev Cloud trial a 63-character prompt was written as one
 * line into a 48-column terminal: the terminal's own wrap began the second row with text, Tower found
 * no prompt to mark, and the live card showed only the fallback. Claude Code wraps the echo itself.
 *
 * Issue #2260: its input box, too, is drawn as Claude Code 2.1.345 draws it (word-wrapped, the cursor
 * left at the caret), so a draft reads off the stand-in's screen as it reads off Claude Code's.
 */

import { describe, expect, it } from 'vitest';
import { SessionScreen } from '../../terminal/session-screen.js';
import { readBox, readableDraft } from '../servers/conversation/input/composer.js';
import { replayReadings } from '../servers/conversation/input/__tests__/replay.js';
import { loadCapture } from '../servers/conversation/live/__tests__/harness.js';
import { ClaudeScreen, boxRows, promptRows, replyRows } from './e2e/conversation-screen.js';
import { CLAUDE_INPUT } from '../servers/conversation/input/profiles.js';

/** The 40-column capture `long-40` (servers/conversation/live/__tests__/captures), its prompt as drawn after Enter. */
const LONG_40_PROMPT =
  'Do not use any tools. Write about 1,000 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how canal locks move boats between different water levels.';
const LONG_40_ROWS = [
  '❯ Do not use any tools. Write about',
  '  1,000 words of plain prose in',
  '  paragraphs (no headings, no lists, no',
  '  bold, no code) about how canal locks',
  '  move boats between different water',
  '  levels.',
];

describe('the screen writer', () => {
  it('wraps a prompt as Claude Code echoes it: the 40-column capture, row for row', () => {
    expect(promptRows(LONG_40_PROMPT, 40)).toEqual(LONG_40_ROWS);
  });

  it('keeps a prompt that fits on one row, and never draws a row wider than the terminal', () => {
    expect(promptRows('An invented prompt, turn 1', 48)).toEqual(['❯ An invented prompt, turn 1']);
    const prompt = 'An invented prompt, turn 2: tell me about the sample project.';
    for (const cols of [40, 48, 80]) {
      const rows = promptRows(prompt, cols);
      for (const row of rows) expect(row.length).toBeLessThanOrEqual(cols);
      expect(rows.slice(1).every(row => row.startsWith('  '))).toBe(true);
    }
  });

  it('draws a reply as before: a bullet, then rows indented two spaces', () => {
    expect(replyRows('One two three four five six seven', 14)).toEqual(['⏺ One two', '  three four', '  five six', '  seven']);
  });
});

/** The stop-text-40 capture's prompt, typed into the box at 40 columns before its Enter. */
const STOP_TEXT_40_PROMPT =
  'Do not use any tools. Write about 500 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how windmills grind grain.';

describe('the box as the stand-in draws it (Issue #2260)', () => {
  it('word-wraps as Claude Code 2.1.345 does: the stop-text-40 capture\'s box, row for row', () => {
    const drawn = replayReadings(loadCapture('stop-text-40'))
      .flatMap(r => (r.reading.settled && r.reading.box === 'text' ? [r.reading.text] : []))
      .filter(text => text.replace(/\s+/gu, ' ') === STOP_TEXT_40_PROMPT);
    expect(drawn.length).toBeGreaterThan(0);
    const rows = boxRows(STOP_TEXT_40_PROMPT, 40).map(row => row.replace(/^(?:❯\u00a0| {2})/u, ''));
    expect(rows).toEqual(drawn[0].split('\n'));
  });

  it('breaks a word wider than the box where it must, and draws no row wider than the terminal', () => {
    expect(boxRows(`short ${'w'.repeat(70)} end`, 40)).toEqual(['❯\u00a0short', `  ${'w'.repeat(36)}`, `  ${'w'.repeat(34)}`, '  end']);
  });

  it('leaves the cursor at the caret, so the box reads as typed there; and clears itself from the caret', async () => {
    const cols = 60;
    const screen = new SessionScreen(cols, 20);
    const stand = new ClaudeScreen(async data => screen.feed(data), async () => ({ cols, rows: 20 }));
    const read = async () => {
      await screen.read();
      return readBox({ gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, 1e12);
    };
    await stand.rows([], null);
    expect(await read()).toMatchObject({ settled: true, box: 'empty' });
    stand.box = 'half a thought';
    await stand.rows([], null);
    const one = await read();
    expect(one).toMatchObject({ settled: true, box: 'text', text: 'half a thought', rows: 1, caretAtEnd: true });
    expect(one.settled && one.box === 'text' && readableDraft(one, CLAUDE_INPUT)).toBe('half a thought');
    stand.box = 'a longer draft that the box will wrap onto a second row at sixty columns';
    await stand.rows([], null);
    expect(await read()).toMatchObject({ settled: true, box: 'text', rows: 2, caretAtEnd: true });
    stand.box = '';
    await stand.rows([], null);
    expect(await read()).toMatchObject({ settled: true, box: 'empty' });
    // Each frame cleared the last from where it left the cursor: no earlier box is left on screen.
    expect(screen.serialize()).not.toContain('half a thought');
    expect(screen.serialize()).not.toContain('second row');
  });
});
