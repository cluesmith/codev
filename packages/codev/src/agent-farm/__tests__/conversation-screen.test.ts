/**
 * Spec 2136: the suite's and the replay's screen writer (`e2e/conversation-screen.ts`) draws a turn's
 * prompt as Claude Code 2.1.340 does. In the Codev Cloud trial a 63-character prompt was written as one
 * line into a 48-column terminal: the terminal's own wrap began the second row with text, Tower found
 * no prompt to mark, and the live card showed only the fallback. Claude Code wraps the echo itself.
 */

import { describe, expect, it } from 'vitest';
import { promptRows, replyRows } from './e2e/conversation-screen.js';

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
