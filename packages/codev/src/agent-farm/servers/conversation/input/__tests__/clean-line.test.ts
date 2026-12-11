/**
 * `cleanLine` (Spec 2141, detail 3; SC2.22's half): the one function the page and Tower both use to take
 * out of a line every character that would act as a key in a terminal.
 */

import { describe, expect, it } from 'vitest';
import { LINE_MAX_BYTES, LINE_TYPED_MAX_BYTES, cleanLine, lineIsPasted } from '@cluesmith/codev-types';

describe('cleanLine', () => {
  it('keeps a plain line, its newlines and tabs, untouched', () => {
    expect(cleanLine('hello')).toEqual({ text: 'hello', removed: 0 });
    expect(cleanLine('one\ntwo\tthree')).toEqual({ text: 'one\ntwo\tthree', removed: 0 });
    expect(cleanLine('  leading and trailing  ')).toEqual({ text: '  leading and trailing  ', removed: 0 });
  });

  it('turns \\r\\n and \\r into newlines, counting neither as removed', () => {
    expect(cleanLine('a\r\nb\rc\nd')).toEqual({ text: 'a\nb\nc\nd', removed: 0 });
    expect(cleanLine('a\r\r\nb')).toEqual({ text: 'a\n\nb', removed: 0 });
  });

  it('removes Esc, Ctrl+C and every other C0 control character, counting each', () => {
    for (let code = 0; code < 0x20; code += 1) {
      if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
      const ch = String.fromCharCode(code);
      expect({ code, cleaned: cleanLine(`a${ch}b`) }).toEqual({ code, cleaned: { text: 'ab', removed: 1 } });
    }
  });

  it('removes DEL and the C1 controls (a C1 CSI acts as Esc [ in a terminal)', () => {
    for (let code = 0x7f; code <= 0x9f; code += 1) {
      const ch = String.fromCharCode(code);
      expect({ code, cleaned: cleanLine(`a${ch}b`) }).toEqual({ code, cleaned: { text: 'ab', removed: 1 } });
    }
    expect(cleanLine('a b')).toEqual({ text: 'a b', removed: 0 }); // the first character past C1
  });

  it('defuses what pasted terminal output carries: an escape sequence keeps its text, loses its Esc', () => {
    expect(cleanLine('red \x1b[31mtext\x1b[0m and \x03 a paste \x1b[201~ end')).toEqual({
      text: 'red [31mtext[0m and  a paste [201~ end',
      removed: 4,
    });
  });

  it('a line of control characters alone, or of white space alone, is no line', () => {
    expect(cleanLine('')).toBeNull();
    expect(cleanLine('\x1b\x03\x7f')).toBeNull();
    expect(cleanLine('  \n\t \r\n ')).toBeNull();
    expect(cleanLine('\x1b \x03\n')).toBeNull();
  });

  it('leaves everything else alone: emoji, other scripts, zero-width characters', () => {
    const text = 'naïve café 日本語 👋🏽 a​b';
    expect(cleanLine(text)).toEqual({ text, removed: 0 });
  });

  it('the line limit is 64 KiB', () => {
    expect(LINE_MAX_BYTES).toBe(65_536);
  });
});

describe('lineIsPasted (detail 11): what Tower writes as a paste, and the box says so', () => {
  it('a line holding a tab', () => {
    expect(lineIsPasted('a\tb')).toBe(true);
    expect(lineIsPasted('no tab\nhere')).toBe(false);
  });

  it('a line longer than LINE_TYPED_MAX_BYTES, counted in UTF-8 bytes', () => {
    expect(LINE_TYPED_MAX_BYTES).toBe(4_700);
    expect(lineIsPasted('t'.repeat(LINE_TYPED_MAX_BYTES))).toBe(false);
    expect(lineIsPasted('t'.repeat(LINE_TYPED_MAX_BYTES + 1))).toBe(true);
    // 1,175 four-byte characters: 4,700 bytes; one more is over.
    expect(lineIsPasted('😀'.repeat(1_175))).toBe(false);
    expect(lineIsPasted('😀'.repeat(1_176))).toBe(true);
  });
});
