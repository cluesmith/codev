/**
 * Keeping the reader's place in the conversation (Spec 2136, R3.5, R5.6, R5.11), as pure functions over
 * measured positions, so every browser behaves alike: the view's scroller sets `overflow-anchor: none`
 * and places the reader itself (Safari has no CSS scroll anchoring, and the others' would fight this).
 *
 * - A reader at the bottom stays at the bottom as items arrive.
 * - Otherwise the first row in view keeps its distance from the top of the view: items added below,
 *   earlier items added above ("Show earlier") and an item opened or closed above do not move the
 *   reader. When that row is gone (a reset's new window), the next row that was in view and is still
 *   present is used; when none is, the reader goes to the top.
 */

/** How close to the bottom counts as at the bottom: within a line's rounding. */
export const BOTTOM_SLACK_PX = 8;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function isAtBottom({ scrollTop, scrollHeight, clientHeight }: ScrollMetrics): boolean {
  return scrollHeight - scrollTop - clientHeight <= BOTTOM_SLACK_PX;
}

/** A row's place in the scroller's content (its top and bottom, in px from the content's top). */
export interface RowPlace {
  id: string;
  top: number;
  bottom: number;
}

/** A row in view, and how far its top is below the top of the view (negative when cut off above). */
export interface Anchor {
  id: string;
  offset: number;
}

/** The rows in view, top to bottom, with their offsets. `rows` are in drawing order. */
export function anchorsInView(rows: readonly RowPlace[], scrollTop: number, clientHeight: number): Anchor[] {
  const anchors: Anchor[] = [];
  const bottom = scrollTop + clientHeight;
  for (const row of rows) {
    if (row.bottom <= scrollTop) continue;
    if (row.top >= bottom) break;
    anchors.push({ id: row.id, offset: row.top - scrollTop });
  }
  return anchors;
}

/**
 * Where to scroll so the first anchor still present keeps its offset: `topOf` gives a row's top now,
 * or null when it is gone. Null when no anchor is present.
 */
export function anchoredScrollTop(anchors: readonly Anchor[], topOf: (id: string) => number | null): number | null {
  for (const anchor of anchors) {
    const top = topOf(anchor.id);
    if (top !== null) return Math.max(0, top - anchor.offset);
  }
  return null;
}

/** What the view remembers of the reader's place while it is not drawn (another tab, or the terminal). */
export interface SavedPlace {
  atBottom: boolean;
  anchors: Anchor[];
}

/** Where the reader goes back to: the bottom, the saved anchors, or the top when none is left. */
export function restoredScrollTop(saved: SavedPlace, metrics: ScrollMetrics, topOf: (id: string) => number | null): number {
  if (saved.atBottom) return Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  return anchoredScrollTop(saved.anchors, topOf) ?? 0;
}
