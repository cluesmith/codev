/**
 * OSC 52 clipboard writes in the web terminal (Issue #2149).
 *
 * A program that tracks the mouse (a harness's full-screen renderer) makes its own selection
 * and puts it on the clipboard with `ESC ] 52 ; c ; <base64> BEL`. xterm.js has no handler for
 * it, so without this the selection reached nothing. Handled with xterm's own
 * `parser.registerOscHandler(52, …)` rather than `@xterm/addon-clipboard`: the addon is not a
 * dependency here, and it also answers read requests, which this terminal must never do.
 *
 * The rules, each bounding what a program printing to the terminal can do to the clipboard:
 * 1. Only the pane the person is looking at writes (`paneIsSeen`): the page is shown and has
 *    focus, the pane holds focus, and nothing hides it (a background tab is `display: none`).
 *    A write from any other pane is dropped when it is parsed, never kept for later.
 * 2. At most 1 MiB decoded. A larger write is dropped whole, with a note; it is never cut.
 * 3. Writes only. A read request (`?`) is never answered: answering would let anything printing
 *    to the terminal read the person's clipboard. Only the `c` (clipboard) selection.
 * 4. Plain text only: written with `writeText` (text/plain, never HTML or an image), and a
 *    selection holding a control character other than tab, line feed and carriage return is
 *    dropped whole, with a note, so an escape sequence never reaches the clipboard to act when
 *    pasted into a terminal.
 * A browser may also refuse the write (some allow one only shortly after a click or key press,
 * and only in a secure context). The clipboard then keeps what it had, and the pane says how to
 * select with the browser instead; nothing fails silently.
 *
 * Accepted risk, as in every terminal that supports OSC 52: what prints to the pane the person is
 * looking at can replace the clipboard's contents with up to 1 MiB of plain text.
 */

/** The largest decoded selection put on the clipboard. */
export const OSC52_MAX_BYTES = 1024 * 1024;

/** C0 and C1 control characters, and DEL, except tab, line feed and carriage return. */
const CONTROL_CHARACTER = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

/**
 * Whether the person is looking at `pane` (rule 1): the page is shown and has focus, the pane
 * holds focus, and neither it nor any element holding it is hidden.
 */
export function paneIsSeen(pane: Element | null, doc: Document = document): boolean {
  if (!pane || doc.visibilityState !== 'visible' || !doc.hasFocus() || !pane.contains(doc.activeElement)) return false;
  const view = doc.defaultView;
  if (!view) return false;
  for (let el: Element | null = pane; el; el = el.parentElement) {
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

/**
 * The key a person holds while dragging to select with the browser when the program tracks the
 * mouse: xterm's rule (Option on macOS, with `macOptionClickForcesSelection` on; Shift elsewhere).
 */
export function nativeSelectKey(platform: string): 'Option' | 'Shift' {
  return /Mac/.test(platform) ? 'Option' : 'Shift';
}

export interface Osc52Context {
  /** Whether the person is looking at the pane the sequence was printed in (`paneIsSeen`). */
  seen: boolean;
  /** The browser's clipboard write, or null where there is none (a page not in a secure context). */
  writeText: ((text: string) => Promise<void>) | null;
  selectKey: 'Option' | 'Shift';
}

/**
 * Handle one OSC 52 sequence's data (`<selection>;<payload>`). Resolves to the note the pane shows
 * ("Copied", or why not), or null when there is nothing to say: a read request, another
 * selection, a pane the person is not looking at, an empty or malformed payload.
 */
export async function handleOsc52(data: string, context: Osc52Context): Promise<string | null> {
  const separator = data.indexOf(';');
  if (separator < 0) return null;
  const selection = data.slice(0, separator);
  const payload = data.slice(separator + 1);
  if (selection !== 'c' || payload === '?' || payload === '' || !context.seen) return null;
  const tooLarge = 'Not copied: the selection is larger than 1 MiB';
  // Refuse by the encoded length before decoding anything that large.
  if (payload.length > Math.ceil(OSC52_MAX_BYTES / 3) * 4) return tooLarge;
  let text: string;
  try {
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    if (bytes.length > OSC52_MAX_BYTES) return tooLarge;
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (CONTROL_CHARACTER.test(text)) return 'Not copied: the selection holds control characters';
  const refused = `Could not copy: hold ${context.selectKey} and drag to select with the browser instead`;
  if (!context.writeText) return refused;
  try {
    await context.writeText(text);
    return 'Copied';
  } catch {
    return refused;
  }
}
