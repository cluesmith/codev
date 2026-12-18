/**
 * Claude Code's image placeholders (Spec 2337 R2.2, R4.1, R5.2, R5.7, R6.3): the `codev-types` helpers
 * the page and Tower share, and Tower's count of them in a box read off the screen, drawn as the
 * stand-in's drawer draws Claude Code's box (word-wrapped, as 2.1.345 wraps it).
 */

import { describe, expect, it } from 'vitest';
import { IMAGE_PLACEHOLDER, leadingImagePlaceholders, lineIsCommand } from '@cluesmith/codev-types';
import { countImagePlaceholders, readBox } from '../composer.js';
import { drawnBox } from './image-box.js';
import { CLAUDE_INPUT } from '../profiles.js';

/** Claude Code's box holding `box`, drawn idle by the stand-in's drawer at `cols` columns, then read. */
async function boxReading(box: string, cols: number) {
  const screen = await drawnBox(box, cols);
  try {
    return readBox({ gateScreen: screen, lastInputAt: -1e12, lastResizeAt: 0, input: CLAUDE_INPUT }, Date.now());
  } finally {
    screen.dispose();
  }
}

describe('IMAGE_PLACEHOLDER', () => {
  it('matches a placeholder as drawn, wrapped over two rows, and with its white space taken out', () => {
    expect('[Image #3] [Image #4] text'.match(IMAGE_PLACEHOLDER)).toEqual(['[Image #3]', '[Image #4]']);
    expect('[Image\n#3]'.match(IMAGE_PLACEHOLDER)).toEqual(['[Image\n#3]']);
    expect('[Image#3][Image#4]text'.match(IMAGE_PLACEHOLDER)).toEqual(['[Image#3]', '[Image#4]']);
    expect('[Pasted text #1 +3 lines] [Image] [Image #] Image #3'.match(IMAGE_PLACEHOLDER)).toBeNull();
  });
});

describe('leadingImagePlaceholders', () => {
  it('takes off exactly that many leading placeholders and the white space around them', () => {
    expect(leadingImagePlaceholders('[Image #3] [Image #4] marker-c words', 2)).toBe('marker-c words');
    expect(leadingImagePlaceholders('[Image #3] [Image #4] marker-c words', 1)).toBe('[Image #4] marker-c words');
    expect(leadingImagePlaceholders('  [Image #1]\n  [Image\n#2]  text', 2)).toBe('text');
    expect(leadingImagePlaceholders('[Image #7]', 1)).toBe('');
  });

  it('null when the text starts with fewer; the text as it is for none', () => {
    expect(leadingImagePlaceholders('[Image #3] text', 2)).toBeNull();
    expect(leadingImagePlaceholders('text [Image #3] [Image #4]', 1)).toBeNull();
    expect(leadingImagePlaceholders('', 1)).toBeNull();
    expect(leadingImagePlaceholders(' [Image #1] text', 0)).toBe(' [Image #1] text');
  });

  it("a person's own placeholder after the line's stays text", () => {
    expect(leadingImagePlaceholders('[Image #5] [Image #1] is what I typed', 1)).toBe('[Image #1] is what I typed');
  });
});

describe('lineIsCommand (R2.2, R3.7)', () => {
  it('a line whose text, as cleanLine leaves it and trimmed, starts with /', () => {
    expect(lineIsCommand('/model haiku')).toBe(true);
    expect(lineIsCommand(' \n /model foo')).toBe(true);
    expect(lineIsCommand('\x1b/compact')).toBe(true);
    expect(lineIsCommand('look at /tmp/a.png')).toBe(false);
    expect(lineIsCommand('')).toBe(false);
    expect(lineIsCommand('   ')).toBe(false);
  });
});

describe('countImagePlaceholders on the box as read off the screen (R4.1)', () => {
  it('one placeholder after its paste, the path gone', async () => {
    const reading = await boxReading('[Image #1] ', 110);
    expect(reading).toMatchObject({ settled: true, box: 'text' });
    expect(countImagePlaceholders((reading as { text: string }).text)).toBe(1);
  });

  it('a pasted path still drawn as text: none', async () => {
    const reading = await boxReading('/home/me/.agent-farm/paste-images/paste-0b6f.png', 110);
    expect(countImagePlaceholders((reading as { text: string }).text)).toBe(0);
  });

  it('four placeholders wrapped over two rows of a 40-column box count as four (SC6)', async () => {
    // A session's numbering goes on (the measurement): at these numbers the wrap falls inside one.
    const box = '[Image #100] [Image #101] [Image #102] [Image #103] ';
    const reading = await boxReading(box, 40);
    expect(reading).toMatchObject({ settled: true, box: 'text', rows: 2 });
    const text = (reading as { text: string }).text;
    // `[Image` ends the first row and `#102]` starts the second.
    expect(text.split('\n')[0].endsWith('[Image')).toBe(true);
    expect(text.split('\n')[1].startsWith('#102]')).toBe(true);
    expect(countImagePlaceholders(text)).toBe(4);
  });

  it('four placeholders wrapped between two of them, at 40 columns: four', async () => {
    const reading = await boxReading('[Image #1] [Image #2] [Image #3] [Image #4] ', 40);
    expect(reading).toMatchObject({ settled: true, box: 'text', rows: 2 });
    expect(countImagePlaceholders((reading as { text: string }).text)).toBe(4);
  });

  it('a paste placeholder is not an image', async () => {
    const reading = await boxReading('[Image #1] [Pasted text #1 +3 lines]', 110);
    expect(countImagePlaceholders((reading as { text: string }).text)).toBe(1);
  });
});
