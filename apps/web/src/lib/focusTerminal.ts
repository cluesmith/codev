/**
 * Spec 2294: put the cursor in the terminal shown inside `root`, for an Open whose terminal may already
 * have been on screen: the cursor is then what shows where it went. Nothing for a terminal under the
 * conversation view, which is inert, and nothing without a fine pointer, where taking the focus would
 * raise the on-screen keyboard over the screen the person is about to read.
 */
export function focusShownTerminal(root: ParentNode | null): void {
  if (root === null || !window.matchMedia?.('(pointer: fine)').matches) return;
  const boxes = [...root.querySelectorAll<HTMLElement>('.xterm-helper-textarea')];
  boxes.find((box) => box.offsetParent !== null)?.focus();
}
