/**
 * The page follows the part of it the person can see (Issue #2253). A phone's on-screen keyboard, and
 * its browser's toolbar, cover the bottom of the layout viewport without resizing it (Safari; Chrome on
 * Android since 108, `resizes-visual`): only the visual viewport shrinks. So the page reads the visual
 * viewport and writes, on `<html>`, `--keyboard-inset`: how much of the layout viewport's bottom is not
 * seen, in CSS pixels. Each page's root is `calc(100% - var(--keyboard-inset, 0px))` tall, so every
 * place a person types (the terminal and its key row, the conversation view's box, the Attention tab's
 * boxes) ends above the keyboard; when the keyboard goes, the inset is 0 and the layout is as before.
 *
 * One mechanism for both pages: the dashboard installs it (`main.tsx`), and Tower's landing page through
 * the Machine Manager's pane bundle (`pane/main.tsx`). The terminal is never resized by it: its grid
 * keeps the rows it has and is scrolled within its pane instead (`Terminal.tsx`).
 */

export const KEYBOARD_INSET = '--keyboard-inset';

/** The visual viewport's numbers the inset is read from. */
export interface ViewportArea {
  offsetTop: number;
  height: number;
  scale: number;
}

/**
 * How much of the layout viewport's bottom the visual viewport does not show. 0 while the page is
 * pinch-zoomed: zooming moves the visual viewport over the page, and must never lay the page out again.
 */
export function keyboardInset(layoutHeight: number, viewport: ViewportArea): number {
  if (Math.abs(viewport.scale - 1) > 0.01) return 0;
  return Math.max(0, Math.round(layoutHeight - (viewport.offsetTop + viewport.height)));
}

/** A field a person types into, other than the terminal's (the terminal keeps its own cursor line in view). */
function textField(element: Element | null): HTMLElement | null {
  if (!(element instanceof HTMLElement) || element.closest('.xterm') !== null) return null;
  if (element instanceof HTMLTextAreaElement || element.isContentEditable) return element;
  if (element instanceof HTMLInputElement && /^(text|search|url|email|tel|password|number)$/.test(element.type)) return element;
  return null;
}

/**
 * The focused field, and its form's submit control, scrolled into view within their scroll containers:
 * the control first, then the field, so the field wins where both do not fit. A box that shrank under
 * what was typed in it (the phone turned) shows the line being typed, its last, again.
 */
export function keepFocusedFieldInView(): void {
  const field = textField(document.activeElement);
  if (field === null) return;
  if (field instanceof HTMLTextAreaElement && field.selectionEnd === field.value.length) field.scrollTop = field.scrollHeight;
  const form = field.closest('form');
  form?.querySelector<HTMLElement>('[type="submit"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Start following the visual viewport; returns what stops it. A browser without one is left as it is. */
export function followVisibleArea(): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  const root = document.documentElement;
  let inset = -1;
  const update = () => {
    const next = keyboardInset(root.clientHeight, viewport);
    if (next === inset) return;
    inset = next;
    root.style.setProperty(KEYBOARD_INSET, `${next}px`);
    // The page's scroll containers end at the keyboard now: bring the field being typed in back into them.
    keepFocusedFieldInView();
  };
  update();
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  window.addEventListener('resize', update);
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
    window.removeEventListener('resize', update);
    root.style.removeProperty(KEYBOARD_INSET);
  };
}
