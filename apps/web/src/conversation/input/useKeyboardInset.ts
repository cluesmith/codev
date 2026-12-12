/**
 * How much of an element's bottom the on-screen keyboard, or Safari's toolbar, covers (Spec 2141 plan
 * phase 5; SC2.18): the element's bottom against the bottom of the browser's visual viewport, in CSS
 * pixels, 0 when nothing covers it. The conversation view pads its own bottom by it, so the box, Send
 * and Stop stay above the keyboard. The dashboard's layout is not touched, so no terminal changes size.
 */

import { useEffect, useState, type RefObject } from 'react';

/** The covered height, from the element's rectangle and the visual viewport. */
export function coveredBottom(elementBottom: number, viewport: { offsetTop: number; height: number }): number {
  return Math.max(0, Math.round(elementBottom - (viewport.offsetTop + viewport.height)));
}

export function useKeyboardInset(ref: RefObject<HTMLElement | null>): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = ref.current;
    if (!viewport || element === null) return;
    const measure = () => {
      const covered = coveredBottom(element.getBoundingClientRect().bottom, viewport);
      setInset(previous => (previous === covered ? previous : covered));
    };
    measure();
    viewport.addEventListener('resize', measure);
    viewport.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
    // The padding is inside the element, so its own rectangle does not move with it; a pane resized does.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      viewport.removeEventListener('resize', measure);
      viewport.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [ref]);
  return inset;
}
