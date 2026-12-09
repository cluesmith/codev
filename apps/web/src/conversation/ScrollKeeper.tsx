/**
 * The conversation's scroller (Spec 2136, R5.6, R5.11, R3.5, R2.6): keeps the reader's place by
 * `anchoring.ts`'s rules. It measures just before React changes the list (`getSnapshotBeforeUpdate`) and
 * places the reader just after, so nothing is drawn in between. While it is not drawn (another tab in
 * view, or the terminal shown) it keeps the place it last saw, and goes back to it when drawn again.
 */

import { Component, createRef, type ReactNode } from 'react';
import { anchorsInView, isAtBottom, restoredScrollTop, type RowPlace, type SavedPlace } from './anchoring.js';

/** The list's rows, each an `article` carrying its item's id. */
const ROWS = '.cv-list > article[data-item-id]';

export interface ScrollKeeperProps {
  /** Bumped whenever the conversation's entries change. */
  entriesRevision: number;
  /** Whether the view is drawn for the person (its tab in view, in Conversation mode). */
  shown: boolean;
  /** Items arrived below a reader who is not at the bottom (true); the reader reached the bottom (false). */
  onNewBelow(newBelow: boolean): void;
  children: ReactNode;
}

interface Snapshot {
  place: SavedPlace;
  lastRow: string | null;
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

  componentDidMount(): void {
    const element = this.scroller.current;
    if (element !== null && drawn(element)) element.scrollTop = element.scrollHeight;
  }

  getSnapshotBeforeUpdate(): Snapshot | null {
    const element = this.scroller.current;
    if (element === null || !drawn(element)) return null;
    return { place: this.measure(element), lastRow: lastRowId(element) };
  }

  componentDidUpdate(previous: ScrollKeeperProps, _state: unknown, snapshot: Snapshot | null): void {
    const element = this.scroller.current;
    if (element === null || !drawn(element)) return;
    const entriesChanged = this.props.entriesRevision !== previous.entriesRevision;
    if (snapshot === null || (this.props.shown && !previous.shown)) {
      // Drawn again: back to where the reader was.
      this.place(element, restoredScrollTop(this.saved, element, id => rowTop(element, id)));
    } else if (entriesChanged && snapshot.place.atBottom) {
      this.place(element, element.scrollHeight - element.clientHeight);
    } else {
      const top = restoredScrollTop({ atBottom: false, anchors: snapshot.place.anchors }, element, id => rowTop(element, id));
      if (snapshot.place.anchors.length > 0) this.place(element, top);
      if (entriesChanged && lastRowId(element) !== snapshot.lastRow) this.props.onNewBelow(true);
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

function rowTop(element: HTMLElement, id: string): number | null {
  const row = element.querySelector(`.cv-list > article[data-item-id="${CSS.escape(id)}"]`);
  return row === null ? null : placeOf(element, row).top;
}

function lastRowId(element: HTMLElement): string | null {
  const rows = element.querySelectorAll(ROWS);
  return rows.length === 0 ? null : (rows[rows.length - 1] as HTMLElement).dataset.itemId ?? null;
}
