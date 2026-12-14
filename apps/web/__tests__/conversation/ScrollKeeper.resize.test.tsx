/**
 * Issue #2253: a reader at the bottom of the conversation stays there when the list's own height shrinks
 * (the keyboard opening), even when a scroll event queued by the last placing is measured in the same frame
 * as the shrink, against the new height. The order is the browser's: that frame's scroll events, then its
 * resize observations. In a browser this happened about once in forty runs of SC2.18; here it is played in
 * that order, every time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ScrollKeeper } from '../../src/conversation/ScrollKeeper.js';

let observe: (() => void) | null = null;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) {
      observe = callback;
    }
    observe(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  observe = null;
});

/** The scroller, with the geometry a browser would give it: `height` tall over 1372 px of content. */
function scroller(element: HTMLElement, height: { value: number }) {
  let top = 0;
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => height.value });
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => 1372 });
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
  element.getClientRects = () => [{}] as unknown as DOMRectList;
  return { get top() { return top; }, set top(value: number) { top = value; } };
}

describe('ScrollKeeper, the list shrinking under a reader at the bottom (Issue #2253)', () => {
  function mount() {
    const { container } = render(
      <ScrollKeeper contentRevision="r1" swapRevision={0} swappedIds={[]} shown onNewBelow={() => {}}>
        <div />
      </ScrollKeeper>,
    );
    const element = container.querySelector<HTMLElement>('.cv-scroll')!;
    const height = { value: 670 };
    const scroll = scroller(element, height);
    // The observer's first look, then the reader at the bottom: 702 + 670 = 1372.
    observe!();
    scroll.top = 702;
    fireEvent.scroll(element);
    return { element, height, scroll };
  }

  it('stays at the bottom when the shrink is observed first', () => {
    const { height, scroll } = mount();
    height.value = 370;
    observe!();
    expect(scroll.top).toBe(1372 - 370);
  });

  it('stays at the bottom when a queued scroll event is measured against the new height first', () => {
    const { element, height, scroll } = mount();
    height.value = 370;
    fireEvent.scroll(element);
    observe!();
    expect(scroll.top).toBe(1372 - 370);
  });

  it('leaves a reader who had scrolled up where they were', () => {
    const { element, height, scroll } = mount();
    scroll.top = 300;
    fireEvent.scroll(element);
    height.value = 370;
    fireEvent.scroll(element);
    observe!();
    expect(scroll.top).toBe(300);
  });
});
