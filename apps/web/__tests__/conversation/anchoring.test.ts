/**
 * Spec 2136: keeping the reader's place (R3.5, R5.6, R5.11), as pure functions over measured positions.
 */

import { describe, expect, it } from 'vitest';
import {
  BOTTOM_SLACK_PX,
  CARD_KEY_CHARS,
  PARAGRAPH_KEY_CHARS,
  anchoredScrollTop,
  anchorsInView,
  blockMatches,
  cardKey,
  isAtBottom,
  lineKey,
  normalizeForFinding,
  paragraphAtTop,
  restoredScrollTop,
  swapScrollTop,
  type RowPlace,
  type SwapAnchor,
} from '../../src/conversation/anchoring.js';

/** Rows of `height` px stacked from the top, ids r0, r1, … */
function stacked(count: number, height = 50): RowPlace[] {
  return Array.from({ length: count }, (_, index) => ({ id: `r${index}`, top: index * height, bottom: (index + 1) * height }));
}

const topsOf = (rows: RowPlace[]) => (id: string): number | null => rows.find(row => row.id === id)?.top ?? null;

describe('at the bottom', () => {
  it('within the slack of the end counts as at the bottom', () => {
    expect(isAtBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 500 })).toBe(true);
    expect(isAtBottom({ scrollTop: 500 - BOTTOM_SLACK_PX, scrollHeight: 1000, clientHeight: 500 })).toBe(true);
    expect(isAtBottom({ scrollTop: 500 - BOTTOM_SLACK_PX - 1, scrollHeight: 1000, clientHeight: 500 })).toBe(false);
    // A list shorter than its view is at the bottom.
    expect(isAtBottom({ scrollTop: 0, scrollHeight: 200, clientHeight: 500 })).toBe(true);
  });
});

describe('the rows in view', () => {
  it('lists the rows the view shows, top to bottom, with their distance from its top', () => {
    expect(anchorsInView(stacked(10), 120, 100)).toEqual([
      { id: 'r2', offset: -20 },
      { id: 'r3', offset: 30 },
      { id: 'r4', offset: 80 },
    ]);
    expect(anchorsInView(stacked(10), 100, 100)).toEqual([
      { id: 'r2', offset: 0 },
      { id: 'r3', offset: 50 },
    ]);
    expect(anchorsInView([], 0, 100)).toEqual([]);
  });
});

describe('keeping the reader\'s place', () => {
  it('earlier items added above: the first row in view keeps its distance from the top', () => {
    const before = stacked(10);
    const anchors = anchorsInView(before, 120, 100);
    // Three rows of 50 px are added above: every row moves down 150 px.
    const after = [...stacked(3).map(row => ({ ...row, id: `e${row.id}` })), ...before.map(row => ({ ...row, top: row.top + 150, bottom: row.bottom + 150 }))];
    expect(anchoredScrollTop(anchors, topsOf(after))).toBe(270);
  });

  it('items added below: nothing moves', () => {
    const before = stacked(10);
    const anchors = anchorsInView(before, 120, 100);
    expect(anchoredScrollTop(anchors, topsOf(stacked(14)))).toBe(120);
  });

  it('the first row in view gone (a reset): the next one still present is used, else the top', () => {
    const anchors = anchorsInView(stacked(10), 120, 100);
    const without = stacked(10).filter(row => row.id !== 'r2');
    expect(anchoredScrollTop(anchors, topsOf(without))).toBe(150 - 30);
    expect(anchoredScrollTop(anchors, () => null)).toBeNull();
    expect(restoredScrollTop({ atBottom: false, anchors }, { scrollTop: 0, scrollHeight: 900, clientHeight: 100 }, () => null)).toBe(0);
  });

  it('never above the top', () => {
    expect(anchoredScrollTop([{ id: 'r0', offset: 40 }], () => 0)).toBe(0);
  });

  it('a reader who was at the bottom goes back to the bottom', () => {
    expect(restoredScrollTop({ atBottom: true, anchors: [] }, { scrollTop: 0, scrollHeight: 900, clientHeight: 100 }, () => null)).toBe(800);
  });
});

describe('the swap (plan phase 8, R6.8)', () => {
  it('compares text by its letters and digits only, so the terminal\'s formatting and the markdown\'s do not matter', () => {
    expect(normalizeForFinding('**Bold**, `code` — and Ünïcode 42!')).toBe('boldcodeandünïcode42');
    // A list item's marker, a heading's and a quote's are not text on the formatted side.
    expect(lineKey('1. First step')).toBe(lineKey('First step'));
    expect(lineKey('- A bullet')).toBe('abullet');
    expect(lineKey('• A bullet')).toBe('abullet');
    expect(lineKey('## A heading')).toBe('aheading');
    expect(lineKey('> quoted')).toBe('quoted');
    expect(lineKey('x'.repeat(100))).toHaveLength(PARAGRAPH_KEY_CHARS);
    expect(cardKey('1. One\n2. Two')).toBe('onetwo');
    expect(cardKey('word '.repeat(50))).toHaveLength(CARD_KEY_CHARS);
    expect(blockMatches('paragraphoneandmore', 'paragraphone')).toBe(true);
    expect(blockMatches('anything', '')).toBe(false);
  });

  it('the paragraph at the top of the screen is the first not wholly above it, counted among those with its key', () => {
    const paragraphs = [
      { key: 'same', top: 0, bottom: 40 },
      { key: 'other', top: 50, bottom: 90 },
      { key: 'same', top: 100, bottom: 160 },
      { key: 'last', top: 170, bottom: 200 },
    ];
    expect(paragraphAtTop(paragraphs, 0, 100)).toEqual({ key: 'same', occurrence: 0, offset: 0 });
    // Cut by the top: its offset is negative.
    expect(paragraphAtTop(paragraphs, 120, 100)).toEqual({ key: 'same', occurrence: 1, offset: -20 });
    // Between paragraphs: the next one.
    expect(paragraphAtTop(paragraphs, 95, 100)).toEqual({ key: 'same', occurrence: 1, offset: 5 });
    // None in view.
    expect(paragraphAtTop(paragraphs, 300, 100)).toBeNull();
    expect(paragraphAtTop([{ key: 'k', top: 500, bottom: 520 }], 0, 100)).toBeNull();
  });

  it('places the paragraph where it was; else the reply\'s top where the card\'s was; else leaves it to the general rule', () => {
    const anchor: SwapAnchor = { cardId: 'live:a', cardOffset: -300, key: 'k', paragraph: { key: 'p', occurrence: 0, offset: -12 } };
    expect(swapScrollTop(anchor, 900, 400)).toBe(912);
    expect(swapScrollTop(anchor, null, 400)).toBe(700);
    expect(swapScrollTop({ ...anchor, paragraph: null }, 900, 400)).toBe(700);
    expect(swapScrollTop(anchor, null, null)).toBeNull();
    expect(swapScrollTop({ ...anchor, cardOffset: 50 }, null, 10)).toBe(0);
  });
});
