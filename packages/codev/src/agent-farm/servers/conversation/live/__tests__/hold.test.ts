/**
 * The live card's held text (Spec 2136, R6.4, R6.5) over hand-built rows: unwrapping at two widths,
 * box-drawn rows kept, continuation by overlap only, never a hole, and the 64 KiB cap.
 */

import { describe, expect, it } from 'vitest';
import { HeldReply, LIVE_TEXT_CAP_BYTES, cleanRow, unwrapRows } from '../hold.js';

describe('unwrapping (R6.5)', () => {
  it('joins a row the terminal wrapped, and keeps a break the reply made, at 38 columns', () => {
    const rows = [
      'Canals are built to carry boats across', // 38: the next word could not fit
      'land, but land is rarely flat.',
      'A new line the reply made.',
    ];
    expect(unwrapRows(rows, 38)).toBe('Canals are built to carry boats across land, but land is rarely flat.\nA new line the reply made.');
  });

  it('the same rule at 108 columns', () => {
    const first = 'Long before any ship carried an electronic position fix, a lighthouse was often the most useful thing a';
    expect(first.length).toBe(103);
    expect(unwrapRows([first, 'navigator could see.'], 108)).toBe(`${first} navigator could see.`);
    expect(unwrapRows(['A short line.', 'navigator could see.'], 108)).toBe('A short line.\nnavigator could see.');
  });

  it('a word that would have ended exactly at the edge was wrapped too (measured on 2.1.340)', () => {
    expect(unwrapRows(['land, but land is rarely flat. A', 'canal that climbs'], 38)).toBe('land, but land is rarely flat. A canal that climbs');
  });

  it('an empty row is a paragraph break; box-drawn rows are kept as they are', () => {
    const table = ['┌──────┬───────┐', '│ Name │ Depth │', '└──────┴───────┘'];
    expect(unwrapRows(['A paragraph.', '', ...table, '', 'After.'], 15)).toBe(`A paragraph.\n\n${table.join('\n')}\n\nAfter.`);
  });

  it('control characters are removed', () => {
    expect(cleanRow('a\u0000b\u0007c\u001bd\u009be')).toBe('abcde');
  });
});

describe('continuing the held text (R6.4)', () => {
  const rows = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => `row ${from + i}`);

  it('the first reading sets it; a reading holding its end extends it', () => {
    const held = new HeldReply(rows(5), 80);
    expect(held.value).toBe(rows(5).join('\n'));
    expect(held.apply(rows(8), true)).toBe('extended');
    expect(held.heldRows).toEqual(rows(8));
    expect(held.more).toBe(false);
  });

  it('a reading from the top of the turn, after the start has scrolled away, extends it by overlap', () => {
    const held = new HeldReply(rows(10), 80);
    expect(held.apply(rows(10, 6), false)).toBe('extended');
    expect(held.heldRows).toEqual(rows(16));
  });

  it('the last held row may have grown', () => {
    const held = new HeldReply(['one', 'two', 'thr'], 80);
    expect(held.apply(['one', 'two', 'three', 'four'], true)).toBe('extended');
    expect(held.value).toBe('one\ntwo\nthree\nfour');
  });

  it('the same reading again changes nothing', () => {
    const held = new HeldReply(rows(5), 80);
    expect(held.apply(rows(5), true)).toBe('unchanged');
  });

  it('a reading that does not continue it adds nothing, sets the closing line, and nothing is added after', () => {
    const held = new HeldReply(rows(5), 80);
    expect(held.apply(['something', 'else entirely'], true)).toBe('not-continued');
    expect(held.more).toBe(true);
    expect(held.value).toBe(rows(5).join('\n'));
    expect(held.apply(rows(9), true)).toBe('unchanged');
    expect(held.value).toBe(rows(5).join('\n'));
  });

  it('a reading that skipped past the held end (a gap) is not continued', () => {
    const held = new HeldReply(rows(5), 80);
    expect(held.apply(rows(5, 20), false)).toBe('not-continued');
    expect(held.value).toBe(rows(5).join('\n'));
  });

  it('an ambiguous overlap, the end found twice in a reading with no alignment, is not continued', () => {
    const held = new HeldReply(['a', 'b', 'c'], 80);
    expect(held.apply(['a', 'b', 'c', 'x', 'a', 'b', 'c', 'y'], false)).toBe('not-continued');
    const aligned = new HeldReply(['a', 'b', 'c'], 80);
    expect(aligned.apply(['a', 'b', 'c', 'x', 'a', 'b', 'c', 'y'], true)).toBe('extended');
    expect(aligned.value).toBe('a\nb\nc\nx\na\nb\nc\ny');
  });

  it('empty rows do not count toward the overlap of three', () => {
    const held = new HeldReply(['p1', '', 'p2', '', 'p3'], 80);
    expect(held.apply(['p1', '', 'p2', '', 'p3', '', 'p4'], true)).toBe('extended');
  });
});

describe('the 64 KiB cap', () => {
  it('stops growing at the cap, with the closing line, keeping a start of the reply', () => {
    const row = 'x'.repeat(99);
    const many = Array.from({ length: 1_000 }, (_, i) => `${i} ${row}`);
    const held = new HeldReply(many.slice(0, 10), 200);
    expect(held.apply(many, true)).toBe('extended');
    expect(held.more).toBe(true);
    expect(Buffer.byteLength(held.value, 'utf8')).toBeLessThanOrEqual(LIVE_TEXT_CAP_BYTES);
    expect(Buffer.byteLength(held.value, 'utf8')).toBeGreaterThan(LIVE_TEXT_CAP_BYTES - 200);
    expect(held.heldRows).toEqual(many.slice(0, held.heldRows.length));
  });
});
