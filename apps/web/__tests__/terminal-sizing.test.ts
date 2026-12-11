/**
 * Spec 2202, rule 7: how a window draws a terminal size it does not hold.
 */
import { describe, it, expect } from 'vitest';
import {
  BASE_FONT_SIZE,
  MIN_FONT_SIZE,
  drawingFor,
  fitAt,
  nextSmallerFont,
  overflowAt,
  sameSize,
} from '../src/lib/terminal-sizing.js';

// A 13 px Menlo cell, roughly.
const CELL = { width: 8, height: 15 };

describe('fitAt', () => {
  it('is the whole cells that fit, like the fit addon', () => {
    expect(fitAt({ width: 700, height: 450 }, CELL)).toEqual({ cols: 87, rows: 30 });
  });

  it('never goes under 2 columns and 1 row', () => {
    expect(fitAt({ width: 0, height: 0 }, CELL)).toEqual({ cols: 2, rows: 1 });
    expect(fitAt({ width: -5, height: -5 }, CELL)).toEqual({ cols: 2, rows: 1 });
  });
});

describe('drawingFor', () => {
  const pane = { width: 700, height: 450 }; // fits 87x30

  it('draws a smaller real size at the normal font, without scrolling', () => {
    expect(drawingFor(pane, CELL, { cols: 60, rows: 20 })).toEqual({ fontSize: BASE_FONT_SIZE, scrollX: false, scrollY: false });
  });

  it('draws the same size at the normal font', () => {
    expect(drawingFor(pane, CELL, { cols: 87, rows: 30 })).toEqual({ fontSize: BASE_FONT_SIZE, scrollX: false, scrollY: false });
  });

  it('shrinks a bigger real size until it fits both ways', () => {
    // 120 cols need 960 px at 13 px: 700/960 → 9.47 → 9 px.
    const drawing = drawingFor(pane, CELL, { cols: 120, rows: 30 });
    expect(drawing).toEqual({ fontSize: 9, scrollX: false, scrollY: false });
    // Height is the tighter axis here: 40 rows need 600 px; 450/600 → 9.75 → 9 px.
    expect(drawingFor(pane, CELL, { cols: 90, rows: 40 }).fontSize).toBe(9);
  });

  it('stops at 8 px and scrolls the axis that still does not fit', () => {
    // The owner's case: a 177x60 desktop size on a 390 px phone.
    const phone = { width: 380, height: 700 };
    const drawing = drawingFor(phone, CELL, { cols: 177, rows: 60 });
    expect(drawing.fontSize).toBe(MIN_FONT_SIZE);
    expect(drawing.scrollX).toBe(true); // 177 * 8 * 8/13 ≈ 871 px > 380
    expect(drawing.scrollY).toBe(false); // 60 * 15 * 8/13 ≈ 554 px ≤ 700
  });

  it('never draws larger than the normal font', () => {
    expect(drawingFor({ width: 5000, height: 5000 }, CELL, { cols: 10, rows: 5 }).fontSize).toBe(BASE_FONT_SIZE);
  });
});

describe('nextSmallerFont', () => {
  const space = { width: 700, height: 450 };

  it('steps down one px when the renderer rounded the cells up and the grid overflows', () => {
    const drawing = overflowAt(space, CELL, { cols: 120, rows: 30 }, 9);
    expect(nextSmallerFont(drawing, { width: 720, height: 300 }, space)).toBe(8);
  });

  it('stops when it fits, at the floor, or when scrolling was expected anyway', () => {
    const fits = overflowAt(space, CELL, { cols: 120, rows: 30 }, 9);
    expect(nextSmallerFont(fits, { width: 690, height: 300 }, space)).toBeNull();
    const floor = overflowAt(space, CELL, { cols: 120, rows: 30 }, MIN_FONT_SIZE);
    expect(nextSmallerFont({ ...floor, scrollX: false }, { width: 720, height: 300 }, space)).toBeNull();
    const scrolling = overflowAt(space, CELL, { cols: 400, rows: 30 }, MIN_FONT_SIZE);
    expect(nextSmallerFont(scrolling, { width: 2000, height: 300 }, space)).toBeNull();
  });
});

describe('sameSize', () => {
  it('compares by value and treats a missing size as different', () => {
    expect(sameSize({ cols: 1, rows: 2 }, { cols: 1, rows: 2 })).toBe(true);
    expect(sameSize({ cols: 1, rows: 2 }, { cols: 2, rows: 2 })).toBe(false);
    expect(sameSize(null, { cols: 1, rows: 2 })).toBe(false);
  });
});
