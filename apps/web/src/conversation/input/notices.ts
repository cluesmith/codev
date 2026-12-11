/**
 * What the box says when a line was not sent, or may not have been (Spec 2136 R8.8, R8.9; Spec 2141
 * details 1 and 2; plan phase 5). Pure.
 *
 * A line Tower did not write comes back to the person: into the box when it is empty, else as the newest
 * history entry. It is never sent again by itself.
 */

import type { LineProgress, SendRefusal } from './lineChannel.js';

export interface BoxNotice {
  text: string;
  /** Offer Open terminal: the cause is on the terminal's screen. */
  openTerminal: boolean;
}

/** Where a line that came back was put. */
export type ReturnedTo = 'box' | 'history';

const CAUSE: Partial<Record<LineProgress, { text: string; openTerminal: boolean }>> = {
  busy: { text: 'Not sent: the terminal was busy (a message being delivered, or its screen still changing).', openTerminal: false },
  'composer-busy': { text: "Not sent: Claude Code's input box holds text.", openTerminal: true },
  'not-ready': { text: 'Not sent: Claude Code is showing something in the terminal.', openTerminal: true },
  'not-writable': { text: 'Not sent: the terminal is not taking input.', openTerminal: false },
  dropped: { text: "Not sent whole: the terminal stopped taking input partway, so part of it may be in Claude Code's input box.", openTerminal: true },
  interrupted: { text: 'Interrupted: something else was written to the terminal while this line was.', openTerminal: true },
  rejected: { text: 'Not sent: Tower did not take this line.', openTerminal: false },
  unknown: { text: 'The connection dropped: this may not have been sent.', openTerminal: false },
  'not-sent': { text: 'Not sent: the connection dropped, or the line before it was not sent.', openTerminal: false },
};

/** Whether a line's progress means it came back to the person (everything but in flight and written). */
export function cameBack(progress: LineProgress): boolean {
  return progress !== 'waiting' && progress !== 'sending' && progress !== 'written';
}

/**
 * The notice for lines that came back together: the first one's cause, where its text went, and how
 * many more came back behind it.
 */
export function returnedNotice(progress: LineProgress, to: ReturnedTo, more: number): BoxNotice {
  const cause = CAUSE[progress] ?? { text: 'Not sent.', openTerminal: false };
  const where = to === 'box' ? 'Your text is back in the box.' : 'Press ↑ to get it back.';
  const behind = more === 0 ? '' : ` ${more === 1 ? 'The line' : `${more} lines`} waiting behind it ${more === 1 ? 'was' : 'were'} not sent either: press ↑ to get ${more === 1 ? 'it' : 'them'} back.`;
  return { text: `${cause.text} ${where}${behind}`, openTerminal: cause.openTerminal };
}

/** What the box says when Send sent nothing; null when there is nothing to say (an empty box). */
export function refusedNotice(reason: SendRefusal): BoxNotice | null {
  switch (reason) {
    case 'empty':
      return null;
    case 'too-long':
      return { text: 'Too long to send from here (over 64 KiB). Nothing was sent.', openTerminal: false };
    case 'not-connected':
      return { text: 'Not connected, so nothing was sent. Your text is still here: press Enter again once reconnected.', openTerminal: false };
    case 'checking':
      return { text: 'Connecting, so nothing was sent. Your text is still here: press Enter again in a moment.', openTerminal: false };
    case 'unsupported':
      return { text: 'This Tower does not support typing from the conversation view yet: update Tower.', openTerminal: false };
  }
}
