/**
 * What a key does in the conversation view's box (Spec 2136 R8.2; Spec 2141 plan phase 5): one pure
 * function of the key, the box and the composition state.
 *
 * | Key | Box has text | Box empty |
 * |---|---|---|
 * | Enter | Send the line | Nothing |
 * | Shift+Enter | New line | New line |
 * | Esc | While walking history: back to the draft. Otherwise nothing | Stop, while its button takes a press. Otherwise nothing |
 * | Up / Down | From the first / last line of the box: previous / next history entry, ending at the draft | Previous / next history entry |
 * | Tab, Shift+Tab | The browser's own focus movement | Same |
 * | Ctrl+C | The browser's copy; never sent | Nothing |
 * | Anything else | Native editing | Same |
 *
 * A key that commits an IME composition (`isComposing`, or `keyCode` 229) is never one of these: the
 * browser's. Enter on an empty box sends nothing (a blind Enter could confirm a dialog the page cannot
 * see), and nothing here ever reaches the terminal as a key.
 */

/**
 * - `send`: send the box's text;
 * - `stop`: Stop, as the button does;
 * - `history-previous`, `history-next`: walk the history (ending at the draft);
 * - `back-to-draft`: leave the history for the draft;
 * - `nothing`: the key does nothing (its default is prevented);
 * - `native`: the browser's own behaviour.
 */
export type BoxKeyAction = 'send' | 'stop' | 'history-previous' | 'history-next' | 'back-to-draft' | 'nothing' | 'native';

/** The parts of a keyboard event the rule reads. */
export interface BoxKey {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode: number;
}

/** The box as the key finds it. */
export interface BoxState {
  /** Nothing but white space in it. */
  empty: boolean;
  /** The caret, with nothing selected, is on the box's first line / last line. */
  caretOnFirstLine: boolean;
  caretOnLastLine: boolean;
  /** An entry of the history is in the box, not the draft. */
  walkingHistory: boolean;
  /** Stop takes a press (the agent works, or this page's line is attaching its images): Esc in an empty box is it. */
  canStop: boolean;
}

/** The IME's keyCode for a key that is part of a composition. */
const COMPOSING_KEY_CODE = 229;

export function boxKeyAction(key: BoxKey, box: BoxState): BoxKeyAction {
  if (key.isComposing || key.keyCode === COMPOSING_KEY_CODE) return 'native';
  const modified = key.ctrlKey || key.metaKey || key.altKey;
  switch (key.key) {
    case 'Enter':
      if (key.shiftKey || modified) return 'native';
      return box.empty ? 'nothing' : 'send';
    case 'Escape':
      if (key.shiftKey || modified) return 'native';
      if (box.walkingHistory) return 'back-to-draft';
      if (box.empty && box.canStop) return 'stop';
      return 'nothing';
    case 'ArrowUp':
      if (key.shiftKey || modified) return 'native';
      return box.empty || box.caretOnFirstLine ? 'history-previous' : 'native';
    case 'ArrowDown':
      if (key.shiftKey || modified) return 'native';
      return box.empty || box.caretOnLastLine ? 'history-next' : 'native';
    default:
      return 'native';
  }
}

/** Whether the caret (with nothing selected) is on the first and on the last line of `text`. */
export function caretLines(text: string, selectionStart: number, selectionEnd: number): { first: boolean; last: boolean } {
  if (selectionStart !== selectionEnd) return { first: false, last: false };
  return {
    first: !text.slice(0, selectionStart).includes('\n'),
    last: !text.slice(selectionEnd).includes('\n'),
  };
}
