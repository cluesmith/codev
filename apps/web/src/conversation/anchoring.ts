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

// --- The swap: the live card replaced by the formatted reply (R6.8) ---
//
// Three readers, and where each is after the swap:
//
// - following the bottom: still at the bottom (the general rule above);
// - reading above the card: the first item on screen keeps its screen position (the general rule);
// - reading inside the card (the card is the first item on screen): the paragraph at the top of the
//   screen keeps its screen position, found in the formatted item by its first words; when it cannot
//   be found, the formatted item's top keeps the card's top position.

/** How many normalised characters of a paragraph find it in the formatted reply. */
export const PARAGRAPH_KEY_CHARS = 40;

/** How many normalised characters of a card find the reply that replaced it. */
export const CARD_KEY_CHARS = 60;

/**
 * A list item's marker, a heading's or a quote's, at a line's start, as the terminal draws them; the
 * formatted reply's list numbers and bullets are not text, so they are left out of both sides.
 */
const LINE_MARKER = /^\s*(?:[-*+•◦▪‣⁃]|\d+[.)]|#{1,6}|>)\s+/u;

/** Text as the swap compares it: letters and digits only, lower case, so formatting does not matter. */
export function normalizeForFinding(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** One line of the card (or a paragraph of the reply), its markers left out, normalised. */
export function lineKey(line: string): string {
  return normalizeForFinding(line.replace(LINE_MARKER, '')).slice(0, PARAGRAPH_KEY_CHARS);
}

/** A card's text, each line's marker left out, normalised: the start of the reply it shows. */
export function cardKey(text: string): string {
  return normalizeForFinding(text.split('\n').map(line => line.replace(LINE_MARKER, '')).join(' ')).slice(0, CARD_KEY_CHARS);
}

/** Whether a block of the formatted reply (its text, normalised) is the paragraph with this key. */
export function blockMatches(blockText: string, key: string): boolean {
  return key !== '' && blockText.startsWith(key);
}

/** The paragraph at the top of the screen inside the card: its key, which of the card's paragraphs with that key it is, and its offset. */
export interface ParagraphAnchor {
  key: string;
  /** Earlier paragraphs of the card with the same key: the same count of matches is skipped in the reply. */
  occurrence: number;
  offset: number;
}

/** What the view saw of a reader inside a card, just before the swap. */
export interface SwapAnchor {
  cardId: string;
  /** The card's top, from the top of the view (negative: above it). */
  cardOffset: number;
  /** The card's text as `cardKey` gives it ('' for the fallback, which holds none). */
  key: string;
  paragraph: ParagraphAnchor | null;
}

/** A paragraph of the card: its key and where it is in the scroller's content. */
export interface ParagraphPlace {
  key: string;
  top: number;
  bottom: number;
}

/**
 * The paragraph at the top of the screen: the first whose bottom is below the view's top (it is cut
 * by the top, or is the first wholly in view). Null when none is in view.
 */
export function paragraphAtTop(paragraphs: readonly ParagraphPlace[], scrollTop: number, clientHeight: number): ParagraphAnchor | null {
  const seen = new Map<string, number>();
  for (const paragraph of paragraphs) {
    const occurrence = seen.get(paragraph.key) ?? 0;
    seen.set(paragraph.key, occurrence + 1);
    if (paragraph.bottom <= scrollTop) continue;
    if (paragraph.top >= scrollTop + clientHeight) return null;
    return { key: paragraph.key, occurrence, offset: paragraph.top - scrollTop };
  }
  return null;
}

/**
 * Where the reader goes after the swap, given where the formatted reply's matching paragraph is now
 * (`paragraphTop`, null when not found) and where the reply itself is (`replyTop`, null when not
 * found). Null when neither is found: the general rule then applies.
 */
export function swapScrollTop(anchor: SwapAnchor, paragraphTop: number | null, replyTop: number | null): number | null {
  if (paragraphTop !== null && anchor.paragraph !== null) return Math.max(0, paragraphTop - anchor.paragraph.offset);
  if (replyTop !== null) return Math.max(0, replyTop - anchor.cardOffset);
  return null;
}
