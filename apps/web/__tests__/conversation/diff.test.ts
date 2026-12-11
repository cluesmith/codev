/**
 * Spec 2136, phase 6: the line diff an Edit is drawn with (R5.5).
 */

import { describe, expect, it } from 'vitest';
import { DIFF_CELL_LIMIT, diffLineText, lineDiff, type DiffLine } from '../../src/conversation/render/diff';

function lines(diff: ReturnType<typeof lineDiff>): DiffLine[] {
  if (diff.kind !== 'diff') throw new Error('expected a line diff');
  return diff.lines;
}

/** The old text is the same and removed lines; the new text the same and added ones. */
function sides(diff: DiffLine[]): { old: string; new: string } {
  return {
    old: diff.filter(line => line.op !== 'added').map(line => line.text).join('\n'),
    new: diff.filter(line => line.op !== 'removed').map(line => line.text).join('\n'),
  };
}

describe('lineDiff', () => {
  it('keeps identical texts as they are', () => {
    expect(lines(lineDiff('a\nb', 'a\nb'))).toEqual([{ op: 'same', text: 'a' }, { op: 'same', text: 'b' }]);
  });

  it('marks a changed line in the middle, removals before additions', () => {
    expect(lines(lineDiff('a\nb\nc', 'a\nB\nc'))).toEqual([
      { op: 'same', text: 'a' },
      { op: 'removed', text: 'b' },
      { op: 'added', text: 'B' },
      { op: 'same', text: 'c' },
    ]);
  });

  it('writes a changed run as all its removals, then all its additions', () => {
    const ops = lines(lineDiff('x\n1\n2\ny', 'x\n3\n4\ny')).map(line => line.op);
    expect(ops).toEqual(['same', 'removed', 'removed', 'added', 'added', 'same']);
  });

  it('shows pure additions and pure removals', () => {
    expect(lines(lineDiff('a\nc', 'a\nb\nc')).map(line => line.op)).toEqual(['same', 'added', 'same']);
    expect(lines(lineDiff('a\nb\nc', 'a\nc')).map(line => line.op)).toEqual(['same', 'removed', 'same']);
  });

  it('treats an empty side as no lines', () => {
    expect(lines(lineDiff('', 'new\nfile'))).toEqual([{ op: 'added', text: 'new' }, { op: 'added', text: 'file' }]);
    expect(lines(lineDiff('gone', ''))).toEqual([{ op: 'removed', text: 'gone' }]);
    expect(lines(lineDiff('', ''))).toEqual([]);
  });

  it('keeps the common middle when lines move around it', () => {
    const diff = lines(lineDiff('a\nkeep\nb', 'c\nkeep\nd'));
    expect(diff.filter(line => line.op === 'same').map(line => line.text)).toEqual(['keep']);
  });

  it('reproduces both texts exactly, over many random edits', () => {
    let seed = 7;
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 200; round++) {
      const old = Array.from({ length: random(12) }, () => 'abcde'[random(5)]);
      const next = Array.from({ length: random(12) }, () => 'abcde'[random(5)]);
      const diff = lines(lineDiff(old.join('\n'), next.join('\n')));
      expect(sides(diff)).toEqual({ old: old.join('\n'), new: next.join('\n') });
    }
  });

  it('shows both texts whole when comparing them would pass the limit', () => {
    const size = Math.ceil(Math.sqrt(DIFF_CELL_LIMIT)) + 1;
    const old = Array.from({ length: size }, (_, i) => `old ${i}`).join('\n');
    const next = Array.from({ length: size }, (_, i) => `new ${i}`).join('\n');
    expect(lineDiff(old, next)).toEqual({ kind: 'whole', old, new: next });
  });

  it('does not count the shared start and end against the limit', () => {
    const shared = Array.from({ length: 5000 }, (_, i) => `line ${i}`);
    const old = [...shared, 'before', ...shared].join('\n');
    const next = [...shared, 'after', ...shared].join('\n');
    const diff = lines(lineDiff(old, next));
    expect(diff.filter(line => line.op !== 'same')).toEqual([{ op: 'removed', text: 'before' }, { op: 'added', text: 'after' }]);
  });

  it('writes each line with its unified-diff mark', () => {
    expect(diffLineText({ op: 'same', text: 'x' })).toBe('  x');
    expect(diffLineText({ op: 'removed', text: 'x' })).toBe('- x');
    expect(diffLineText({ op: 'added', text: 'x' })).toBe('+ x');
  });
});
