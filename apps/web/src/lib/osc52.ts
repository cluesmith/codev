/**
 * OSC 52 clipboard writes in the web terminal (Issue #2149).
 *
 * A program that tracks the mouse (a harness's full-screen renderer) makes its own selection
 * and puts it on the clipboard with `ESC ] 52 ; c ; <base64> BEL`. xterm.js has no handler for
 * it, so without this the selection reached nothing. Handled with xterm's own
 * `parser.registerOscHandler(52, …)` rather than `@xterm/addon-clipboard`: the addon is not a
 * dependency here, and it also answers read requests, which this terminal must never do.
 *
 * The rules:
 * - Writes only. A read request (`?`) is never answered: answering would let anything printing
 *   to the terminal read the person's clipboard.
 * - Only the `c` (clipboard) selection, only in the pane that has focus, at most 1 MiB decoded.
 * - A browser allows a clipboard write only shortly after a gesture (the program sends the
 *   sequence on mouse-up, so it normally lands in time) and only in a secure context. A refused
 *   write says how to select with the browser instead; nothing fails silently.
 *
 * Accepted risk, as in every terminal that supports OSC 52: whatever prints to the terminal can
 * replace the clipboard's contents. The gesture requirement, the focus rule and the size cap bound it.
 */

/** The largest decoded selection put on the clipboard. */
export const OSC52_MAX_BYTES = 1024 * 1024;

/**
 * The key a person holds while dragging to select with the browser when the program tracks the
 * mouse: xterm's rule (Option on macOS, with `macOptionClickForcesSelection` on; Shift elsewhere).
 */
export function nativeSelectKey(platform: string): 'Option' | 'Shift' {
  return /Mac/.test(platform) ? 'Option' : 'Shift';
}

export interface Osc52Context {
  /** Whether the pane the sequence was printed in has focus. */
  focused: boolean;
  /** The browser's clipboard write, or null where there is none (a page not in a secure context). */
  writeText: ((text: string) => Promise<void>) | null;
  selectKey: 'Option' | 'Shift';
}

/**
 * Handle one OSC 52 sequence's data (`<selection>;<payload>`). Resolves to the note the pane shows
 * ("Copied", or why not), or null when there is nothing to say: a read request, another
 * selection, an unfocused pane, an empty or malformed payload.
 */
export async function handleOsc52(data: string, context: Osc52Context): Promise<string | null> {
  const separator = data.indexOf(';');
  if (separator < 0) return null;
  const selection = data.slice(0, separator);
  const payload = data.slice(separator + 1);
  if (selection !== 'c' || payload === '?' || payload === '' || !context.focused) return null;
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
  const refused = `Could not copy: hold ${context.selectKey} and drag to select with the browser instead`;
  if (!context.writeText) return refused;
  try {
    await context.writeText(text);
    return 'Copied';
  } catch {
    return refused;
  }
}
