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
 *
 * Issue #2365: a box that grows as it is typed in (the Attention tab's) keeps the line being typed and its
 * Send in view too, with no change to the inset: its height is limited to what the visible area holds,
 * and it is brought back into view after each input.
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
 * What sends `field`, below or beside it: its form's submit control. Issue #2431: the views' ruling form is
 * no `<form>` (nothing but its buttons send), so a field in it outside any `<form>` (its one box) is sent by
 * that form's row of buttons. Issue #2439: the row, not the send button alone, since `Ask its architect`
 * sends the same box and wraps under the send button where the row is too narrow for both.
 */
export function submitOf(field: HTMLElement): HTMLElement | null {
  const form = field.closest('form');
  if (form !== null) return form.querySelector<HTMLElement>('[type="submit"]');
  return field.closest('.decisions-form')?.querySelector<HTMLElement>(':scope > .decisions-form-actions') ?? null;
}

/** A box a person types lines in, whose form sends it: the one whose height is limited and that is followed as it is typed in. */
function boxWithSend(element: Element | null): { box: HTMLTextAreaElement; send: HTMLElement } | null {
  const box = textField(element);
  const send = box instanceof HTMLTextAreaElement ? submitOf(box) : null;
  return box instanceof HTMLTextAreaElement && send !== null ? { box, send } : null;
}

/** Whether the keyboard covers the screen's bottom: the visual viewport is shorter than the page, not zoomed. */
function keyboardUp(): boolean {
  const viewport = window.visualViewport;
  if (!viewport) return false;
  return keyboardInset(document.documentElement.clientHeight, { offsetTop: 0, height: viewport.height, scale: viewport.scale }) > 0;
}

/** Issue #2401: how much of the layout viewport's bottom the keyboard covers now; 0 without a visual viewport. */
export function currentKeyboardInset(): number {
  const viewport = window.visualViewport;
  return viewport ? keyboardInset(document.documentElement.clientHeight, viewport) : 0;
}

/**
 * How tall the part of `element`'s scroll containers is that the person sees: the visual viewport, cut by
 * each. Only scroll containers count: a box that clips (`overflow: hidden`) but grows with what it holds
 * would give the room the box has now, not the room it may grow into. While the page is pinch-zoomed, and
 * in a browser without a visual viewport, the layout viewport stands for it: zooming must never lay the
 * page out again (Issue #2401).
 */
export function seenHeight(element: HTMLElement): number {
  const viewport = window.visualViewport;
  const whole = viewport === null || viewport === undefined || Math.abs(viewport.scale - 1) > 0.01;
  let top = whole ? 0 : viewport.offsetTop;
  let bottom = whole ? document.documentElement.clientHeight : viewport.offsetTop + viewport.height;
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (!/^(auto|scroll)$/.test(getComputedStyle(around).overflowY)) continue;
    const rect = around.getBoundingClientRect();
    top = Math.max(top, rect.top + around.clientTop);
    bottom = Math.min(bottom, rect.top + around.clientTop + around.clientHeight);
  }
  return bottom - top;
}

/** The box whose height is limited, if one is. */
let limited: HTMLTextAreaElement | null = null;

/**
 * Issue #2365: with the keyboard up, the focused box may grow only as tall as lets it, and what stands
 * under it down to its Send, show in the visible part of its list; past that it scrolls inside itself.
 * Its own limit (`50vh`) does not shrink for the keyboard. Never shorter than its rows: where even that
 * does not fit, the line being typed wins, and Send is a scroll of the list away. Measured when the
 * keyboard comes or goes and when a box takes the focus, never as the text grows, so it holds still while
 * the person types. Any other box, and every box once the keyboard is gone, grows as far as it did.
 */
function limitHeight(): void {
  const focused = boxWithSend(document.activeElement);
  if (limited !== null && limited !== focused?.box) limited.style.maxHeight = '';
  limited = null;
  if (focused === null) return;
  const { box, send } = focused;
  box.style.maxHeight = '';
  if (!keyboardUp()) return;
  const { scrollTop } = box;
  const height = box.style.height;
  box.style.height = 'auto';
  const rows = box.offsetHeight;
  box.style.height = height;
  const under = Math.max(0, send.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom);
  const room = Math.max(rows, Math.floor(seenHeight(box) - under));
  const own = parseFloat(getComputedStyle(box).maxHeight); // NaN: none
  if (Number.isNaN(own) || room < own) {
    box.style.maxHeight = `${room}px`;
    limited = box;
  }
  box.scrollTop = scrollTop;
}

/**
 * The focused field, and its form's submit control, scrolled into view within their scroll containers:
 * the control first, then the field, so the field wins where both do not fit. A box that shrank under
 * what was typed in it (the phone turned) shows the line being typed, its last, again.
 */
function showFocusedField(): void {
  const field = textField(document.activeElement);
  if (field === null) return;
  if (field instanceof HTMLTextAreaElement && field.selectionEnd === field.value.length) field.scrollTop = field.scrollHeight;
  submitOf(field)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** The focused box's height limited to the visible area, then it and its submit control scrolled into view. */
export function keepFocusedFieldInView(): void {
  limitHeight();
  showFocusedField();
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
  // Issue #2365: a box that takes the focus with the keyboard up is limited at once. Focus that leaves
  // for anything else (Send itself, as it is pressed) leaves the limit where it is, so nothing moves
  // under the press; the keyboard going takes it away.
  const focused = () => {
    if (boxWithSend(document.activeElement) !== null) limitHeight();
  };
  // As the person types, the box grows and the browser scrolls the list to the caret its own way, which
  // can take Send under the keyboard; neither changes the inset. After each input, before the frame is
  // drawn, the box and its Send are brought back into view.
  let frame = 0;
  const typed = (event: Event) => {
    if (event.target !== document.activeElement || boxWithSend(event.target as Element) === null || !keyboardUp()) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(showFocusedField);
  };
  update();
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  window.addEventListener('resize', update);
  document.addEventListener('focusin', focused);
  document.addEventListener('input', typed);
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
    window.removeEventListener('resize', update);
    document.removeEventListener('focusin', focused);
    document.removeEventListener('input', typed);
    cancelAnimationFrame(frame);
    if (limited !== null) limited.style.maxHeight = '';
    limited = null;
    root.style.removeProperty(KEYBOARD_INSET);
  };
}
