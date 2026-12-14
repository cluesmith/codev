/**
 * The terminal with the on-screen keyboard up (Issue #2253). The page ends above the keyboard
 * (`visibleArea.ts`), but the terminal's grid is never resized for it: a resize would make the agent
 * redraw its whole screen on every keyboard open and close, and, the phone holding the size while it is
 * typed in (Spec 2202), resize the agent for every other window too. So the grid's box stays the
 * keyboard's height taller than the space left to it (`terminal.css`), inside a window that clips it, and
 * the window shows the top of the grid unless that would hide the cursor's line, which it then shows
 * at its foot. The key row under the window stays above the keyboard. With the keyboard gone the window
 * is the grid's height again, there is nothing to scroll, and the terminal is exactly as before.
 */

import type { Terminal } from '@xterm/xterm';

/** How far to scroll the window so the cursor's line, ending `lineBottom` px down the grid, shows. */
export function windowScrollFor(lineBottom: number, windowHeight: number, hidden: number): number {
  return Math.min(hidden, Math.max(0, Math.ceil(lineBottom - windowHeight)));
}

/** Keep the cursor's line in the window while the keyboard hides part of the grid; returns what stops it. */
export function keepCursorLineInView(term: Terminal, clip: HTMLElement): () => void {
  let frame: number | null = null;
  const keep = () => {
    frame = null;
    const hidden = clip.scrollHeight - clip.clientHeight;
    if (hidden <= 0) return;
    const buffer = term.buffer.active;
    // Reading back through the history: the window stays where the person put the grid.
    if (buffer.viewportY !== buffer.baseY) return;
    const screen = term.element?.querySelector('.xterm-screen');
    if (!screen) return;
    const grid = screen.getBoundingClientRect();
    if (grid.height === 0 || term.rows === 0) return;
    const top = grid.top - clip.getBoundingClientRect().top + clip.scrollTop;
    const lineBottom = top + ((buffer.cursorY + 1) * grid.height) / term.rows;
    clip.scrollTop = windowScrollFor(lineBottom, clip.clientHeight, hidden);
  };
  // Once a frame, however many times output moves the cursor in it.
  const schedule = () => {
    if (frame === null) frame = requestAnimationFrame(keep);
  };
  const disposables = [term.onCursorMove(schedule), term.onScroll(schedule), term.onResize(schedule)];
  const observer = new ResizeObserver(schedule);
  observer.observe(clip);
  return () => {
    if (frame !== null) cancelAnimationFrame(frame);
    observer.disconnect();
    for (const disposable of disposables) disposable.dispose();
  };
}
