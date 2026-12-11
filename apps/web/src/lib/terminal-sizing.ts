/**
 * How a terminal window draws a size it does not hold (Spec 2202, rule 7).
 *
 * A terminal has one size, set by the window the person is using. Every other window draws the
 * terminal at that real size, never re-wrapped to its own: a bigger real size is drawn with a
 * smaller font until it fits both ways (down to 60% of the normal font, 8 px of 13 px), and past
 * that it scrolls; a smaller real size is drawn at the normal font, top-left. What a window tells
 * Tower is always the size its own space would fit at the normal font, never the grid it draws.
 *
 * Pure: the caller measures the space and the cell, this decides.
 */

/** The terminal's normal font size, in CSS px. */
export const BASE_FONT_SIZE = 13;

/** The smallest font a bigger real size is shrunk to before the view scrolls (60% of 13 px). */
export const MIN_FONT_SIZE = 8;

const MINIMUM_COLS = 2;
const MINIMUM_ROWS = 1;

export interface Size {
  cols: number;
  rows: number;
}

/** Space for the grid, in CSS px, as the fit addon measures it (padding and scrollbar removed). */
export interface Space {
  width: number;
  height: number;
}

/** One character cell at {@link BASE_FONT_SIZE}, in CSS px. */
export interface Cell {
  width: number;
  height: number;
}

/** The size this space fits at the normal font: what a window reports to Tower. */
export function fitAt(space: Space, cell: Cell): Size {
  return {
    cols: Math.max(MINIMUM_COLS, Math.floor(Math.max(0, space.width) / cell.width)),
    rows: Math.max(MINIMUM_ROWS, Math.floor(Math.max(0, space.height) / cell.height)),
  };
}

export interface Drawing {
  /** Font size in whole CSS px. */
  fontSize: number;
  /** Whether the grid is wider / taller than the space at that font, so the view scrolls that way. */
  scrollX: boolean;
  scrollY: boolean;
}

/**
 * How to draw `real` in `space`: the largest whole font size up to the normal one at which the
 * grid fits both ways, but not below {@link MIN_FONT_SIZE}; then whether it still overflows.
 * Cells are assumed to scale with the font; the caller checks the drawn result and steps the
 * font down if the renderer rounded a cell up ({@link nextSmallerFont}).
 */
export function drawingFor(space: Space, cell: Cell, real: Size): Drawing {
  const widthAtBase = real.cols * cell.width;
  const heightAtBase = real.rows * cell.height;
  const scale = Math.min(1, space.width / widthAtBase, space.height / heightAtBase);
  const fontSize = Math.max(MIN_FONT_SIZE, Math.min(BASE_FONT_SIZE, Math.floor(BASE_FONT_SIZE * scale)));
  return overflowAt(space, cell, real, fontSize);
}

/** Whether `real` overflows `space` at `fontSize`, cells scaled from the normal font. */
export function overflowAt(space: Space, cell: Cell, real: Size, fontSize: number): Drawing {
  const ratio = fontSize / BASE_FONT_SIZE;
  return {
    fontSize,
    scrollX: real.cols * cell.width * ratio > space.width,
    scrollY: real.rows * cell.height * ratio > space.height,
  };
}

/**
 * The next font to try when the drawn grid (`drawn`, the renderer's real cell size times the grid)
 * does not fit the space although {@link drawingFor} expected it to; null at the floor.
 */
export function nextSmallerFont(drawing: Drawing, drawn: Space, space: Space): number | null {
  const fits = drawn.width <= space.width && drawn.height <= space.height;
  if (fits || drawing.scrollX || drawing.scrollY) return null;
  return drawing.fontSize > MIN_FONT_SIZE ? drawing.fontSize - 1 : null;
}

/** Whether two sizes are the same. */
export function sameSize(a: Size | null | undefined, b: Size | null | undefined): boolean {
  return Boolean(a && b && a.cols === b.cols && a.rows === b.rows);
}
