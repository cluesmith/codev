/**
 * A terminal as the conversation view's line path writes to it (Spec 2141), with its program's input
 * profile (Spec 2414): the line, the keys and the drafts read the box with the profile's rules and write
 * through the terminal.
 */

import type { PtySession } from '../../../../terminal/pty-session.js';
import type { BoxScreen } from './composer.js';
import type { InputProfile } from './profiles.js';

/** What a line's terminal must offer: its screen, input and resize times, its id (the lock's key), and its writes. */
export type LineTerminal = BoxScreen & Pick<PtySession, 'id' | 'writable' | 'write' | 'lineTyped'>;

/** A line's terminal with its program's input profile (Spec 2414): what the line path reads and writes. */
export type LineSession = LineTerminal & { readonly input: InputProfile };

/**
 * `terminal` written to and read with `input`'s rules: everything read through to it at each use, never
 * copied, and every write its own.
 */
export function lineSession(terminal: LineTerminal, input: InputProfile): LineSession {
  return {
    get id() {
      return terminal.id;
    },
    get gateScreen() {
      return terminal.gateScreen;
    },
    get lastInputAt() {
      return terminal.lastInputAt;
    },
    get lastResizeAt() {
      return terminal.lastResizeAt;
    },
    get writable() {
      return terminal.writable;
    },
    write: (data: string) => terminal.write(data),
    lineTyped: () => terminal.lineTyped(),
    input,
  };
}
