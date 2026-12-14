/**
 * The conversation's scroller (Spec 2136, R5.6, R5.11, R3.5, R2.6, R6.8): keeps the reader's place by
 * `anchoring.ts`'s rules. It measures just before React changes the list (`getSnapshotBeforeUpdate`) and
 * places the reader just after, so nothing is drawn in between. While it is not drawn (another tab in
 * view, or the terminal shown) it keeps the place it last saw, and goes back to it when drawn again.
 *
 * At the swap (a live card replaced by the formatted reply), a reader inside the card keeps the
 * paragraph at the top of the screen where it was, found in the reply by its first words.
 */

import { Component, createRef, type ReactNode } from 'react';
import {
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
  type SavedPlace,
  type SwapAnchor,
} from './anchoring.js';

/** The list's rows, each an `article` carrying its item's id. */
const ROWS = '.cv-list > article[data-item-id]';

/** The formatted reply's blocks a paragraph of the card is looked for among. */
const REPLY_BLOCKS = '.cv-md :is(p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, tr, dt, dd)';

/** How many of the newest replies are looked through for the one that replaced a card. */
const REPLIES_SEARCHED = 20;

export interface ScrollKeeperProps {
  /** Changes whenever what the list draws changes: its entries, a live card, a card appearing or going. */
  contentRevision: string;
  /** Bumped at each swap; `swappedIds` are the live cards it replaced (R6.8). */
  swapRevision: number;
  swappedIds: readonly string[];
  /** Whether the view is drawn for the person (its tab in view, in Conversation mode). */
  shown: boolean;
  /** Items arrived below a reader who is not at the bottom (true); the reader reached the bottom (false). */
  onNewBelow(newBelow: boolean): void;
  children: ReactNode;
}

interface Snapshot {
  place: SavedPlace;
  lastRow: string | null;
  /** The reader is inside a live card: where, should the card be replaced by its reply. */
  swap: SwapAnchor | null;
}

export class ScrollKeeper extends Component<ScrollKeeperProps> {
  private readonly scroller = createRef<HTMLDivElement>();
  private saved: SavedPlace = { atBottom: true, anchors: [] };

  /** "New below ↓": to the bottom. */
  scrollToBottom(): void {
    const element = this.scroller.current;
    if (element !== null) element.scrollTop = element.scrollHeight;
    this.saved = { atBottom: true, anchors: [] };
    this.props.onNewBelow(false);
  }

  /** The scroller's own height changing (the keyboard up, the box growing): a reader at the bottom stays there. */
  private resizes: ResizeObserver | null = null;
  /** The scroller's height when the observer last saw it. */
  private observedHeight: number | null = null;

  componentDidMount(): void {
    const element = this.scroller.current;
    if (element !== null && drawn(element)) element.scrollTop = element.scrollHeight;
    if (element !== null && typeof ResizeObserver !== 'undefined') {
      this.resizes = new ResizeObserver(() => {
        if (!drawn(element)) return;
        const before = this.observedHeight;
        this.observedHeight = element.clientHeight;
        // At the bottom before this resize. The saved place can be newer than the resize: a scroll event
        // queued by the last placing is measured in the frame the scroller shrank (the keyboard opening as
        // a reply arrives; Issue #2253), against the new height, so it reads "not at the bottom". The
        // height the scroller had says where the reader was.
        const wasAtBottom = this.saved.atBottom
          || (before !== null && isAtBottom({ scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: before }));
        if (!wasAtBottom) return;
        this.place(element, element.scrollHeight - element.clientHeight);
      });
      this.resizes.observe(element);
    }
  }

  componentWillUnmount(): void {
    this.resizes?.disconnect();
    this.resizes = null;
  }

  getSnapshotBeforeUpdate(): Snapshot | null {
    const element = this.scroller.current;
    if (element === null || !drawn(element)) return null;
    const place = this.measure(element);
    return { place, lastRow: lastRowId(element), swap: swapAnchor(element, place) };
  }

  componentDidUpdate(previous: ScrollKeeperProps, _state: unknown, snapshot: Snapshot | null): void {
    const element = this.scroller.current;
    if (element === null || !drawn(element)) return;
    const contentChanged = this.props.contentRevision !== previous.contentRevision;
    const swapped = this.props.swapRevision !== previous.swapRevision;
    if (snapshot === null || (this.props.shown && !previous.shown)) {
      // Drawn again: back to where the reader was. A swap in the same update is placed this way too: the
      // place saved when the view was last shown is the reader's, and the snapshot was taken hidden.
      this.place(element, restoredScrollTop(this.saved, element, id => rowTop(element, id)));
    } else if (snapshot.place.atBottom) {
      // A reader at the bottom stays there: new content, or the view's own height changing (the
      // keyboard's padding, the box growing; Spec 2141).
      this.place(element, element.scrollHeight - element.clientHeight);
    } else {
      const swap = snapshot.swap;
      const swapTop = swapped && swap !== null && this.props.swappedIds.some(id => `live:${id}` === swap.cardId) && rowTop(element, swap.cardId) === null
        ? swapPlace(element, swap)
        : null;
      if (swapTop !== null) this.place(element, swapTop);
      else if (snapshot.place.anchors.length > 0) {
        this.place(element, restoredScrollTop({ atBottom: false, anchors: snapshot.place.anchors }, element, id => rowTop(element, id)));
      }
      // A swap replaces the card where it was: nothing new arrived below the reader.
      if (contentChanged && !swapped && lastRowId(element) !== snapshot.lastRow) this.props.onNewBelow(true);
    }
    this.saved = this.measure(element);
    if (this.saved.atBottom) this.props.onNewBelow(false);
  }

  private readonly onScroll = (): void => {
    const element = this.scroller.current;
    if (element === null || !drawn(element)) return;
    this.saved = this.measure(element);
    if (this.saved.atBottom) this.props.onNewBelow(false);
  };

  private place(element: HTMLDivElement, top: number): void {
    if (Math.abs(element.scrollTop - top) > 0.5) element.scrollTop = top;
  }

  private measure(element: HTMLDivElement): SavedPlace {
    return {
      atBottom: isAtBottom(element),
      anchors: anchorsInView(rowsAround(element), element.scrollTop, element.clientHeight),
    };
  }

  render(): ReactNode {
    return (
      <div className="cv-scroll" ref={this.scroller} onScroll={this.onScroll}>
        {this.props.children}
      </div>
    );
  }
}

/** Whether the scroller is laid out (not inside a hidden tab). */
function drawn(element: HTMLElement): boolean {
  return element.clientHeight > 0 && element.getClientRects().length > 0;
}

function placeOf(element: HTMLElement, row: Element): RowPlace {
  const box = row.getBoundingClientRect();
  const top = box.top - element.getBoundingClientRect().top + element.scrollTop;
  return { id: (row as HTMLElement).dataset.itemId ?? '', top, bottom: top + box.height };
}

/**
 * The rows from the first one in view to the last: found by halving (rows are in drawing order), so a
 * long conversation costs a handful of measurements per scroll.
 */
function rowsAround(element: HTMLElement): RowPlace[] {
  const rows = element.querySelectorAll(ROWS);
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (placeOf(element, rows[middle]).bottom <= element.scrollTop) low = middle + 1;
    else high = middle;
  }
  const places: RowPlace[] = [];
  const bottom = element.scrollTop + element.clientHeight;
  for (let index = low; index < rows.length; index += 1) {
    const place = placeOf(element, rows[index]);
    places.push(place);
    if (place.top >= bottom) break;
  }
  return places;
}

/**
 * When the first row in view is a live card: the card's place, its text's key, and the paragraph at
 * the top of the screen in it (its first words, which of the card's paragraphs with those words it
 * is, and where it is). Null otherwise.
 */
function swapAnchor(element: HTMLElement, place: SavedPlace): SwapAnchor | null {
  const first = place.anchors[0];
  if (first === undefined || place.atBottom) return null;
  const card = element.querySelector<HTMLElement>(`.cv-list > article[data-kind="live"][data-item-id="${CSS.escape(first.id)}"]`);
  if (card === null) return null;
  const blocks = [...card.querySelectorAll<HTMLElement>('.cv-live-block')];
  const paragraphs = blocks.map(block => {
    const { top, bottom } = placeOf(element, block);
    return { key: lineKey((block.textContent ?? '').split('\n')[0]), top, bottom };
  });
  const text = blocks.map(block => block.textContent ?? '').join('\n');
  return {
    cardId: first.id,
    cardOffset: first.offset,
    key: cardKey(text),
    paragraph: paragraphAtTop(paragraphs, element.scrollTop, element.clientHeight),
  };
}

/** Where a reader inside a replaced card goes (R6.8), or null when its reply is not found. */
function swapPlace(element: HTMLElement, swap: SwapAnchor): number | null {
  const reply = findReply(element, swap.key);
  if (reply === null) return null;
  const paragraph = swap.paragraph === null ? null : findParagraph(reply, swap.paragraph.key, swap.paragraph.occurrence);
  return swapScrollTop(swap, paragraph === null ? null : placeOf(element, paragraph).top, placeOf(element, reply).top);
}

/** The reply that replaced a card: the newest whose text starts as the card's did, else the newest. */
function findReply(element: HTMLElement, key: string): HTMLElement | null {
  const replies = [...element.querySelectorAll<HTMLElement>('.cv-list > article[data-kind="text"]')];
  for (const reply of replies.slice(-REPLIES_SEARCHED).reverse()) {
    if (blockMatches(normalizeForFinding(reply.textContent ?? ''), key)) return reply;
  }
  return replies.at(-1) ?? null;
}

/** The reply's block with this key, skipping `occurrence` earlier ones (a block inside a match is the same paragraph). */
function findParagraph(reply: HTMLElement, key: string, occurrence: number): HTMLElement | null {
  let skip = occurrence;
  let matched: HTMLElement | null = null;
  for (const block of reply.querySelectorAll<HTMLElement>(REPLY_BLOCKS)) {
    if (matched?.contains(block)) continue;
    if (!blockMatches(normalizeForFinding(block.textContent ?? ''), key)) continue;
    matched = block;
    if (skip === 0) return block;
    skip -= 1;
  }
  return null;
}

function rowTop(element: HTMLElement, id: string): number | null {
  const row = element.querySelector(`.cv-list > article[data-item-id="${CSS.escape(id)}"]`);
  return row === null ? null : placeOf(element, row).top;
}

function lastRowId(element: HTMLElement): string | null {
  const rows = element.querySelectorAll(ROWS);
  return rows.length === 0 ? null : (rows[rows.length - 1] as HTMLElement).dataset.itemId ?? null;
}
