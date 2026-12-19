/**
 * What the box says when a line was not sent, or may not have been (Spec 2136 R8.8, R8.9; Spec 2141
 * details 1 and 2; plan phase 5), and what became of a key (Stop, Press Enter, Clear it: detail 5,
 * R7.3; plan phase 6). Pure.
 *
 * A line Tower did not write comes back to the person: into the box when it is empty, else as the newest
 * history entry. Its images come back into the box either way (Spec 2337 R5.3). It is never sent again by
 * itself.
 */

import { LINE_IMAGES_MAX } from '@cluesmith/codev-types';
import type { HandBack, KeyAnswer, LineProgress, PageKey, SendRefusal } from './lineChannel.js';

export interface BoxNotice {
  text: string;
  /** Offer Open terminal: the cause is on the terminal's screen. */
  openTerminal: boolean;
  /** Offer Clear it: Claude Code's input box holds text (R7.3, R8.8). */
  clearIt?: boolean;
  /**
   * About what the terminal's box holds of the draft (Issue #2260): the next take that finds that box empty
   * clears it. Not for a draft that stayed here by rule: that is still so, and is read only on coming back.
   */
  draft?: true;
  /**
   * Both boxes hold text, and they differ (Issue #2260): offer Use the terminal's (`theirs` into this box)
   * and Keep this one (the terminal's box emptied). Whichever text leaves goes to the typing history.
   */
  differs?: { theirs: string };
}

/** Where a line that came back was put. */
export type ReturnedTo = 'box' | 'history';

/** What came back with a line (Spec 2337 R5.3): its text alone, its text and images, or images alone. */
export type ReturnedWhat = 'text' | 'text-and-images' | 'images';

const CAUSE: Partial<Record<LineProgress, { text: string; openTerminal: boolean; clearIt?: boolean }>> = {
  busy: { text: 'Not sent: the terminal was busy (a message being delivered, or its screen still changing).', openTerminal: false },
  'composer-busy': { text: "Not sent: Claude Code's input box holds text.", openTerminal: true, clearIt: true },
  'not-ready': { text: 'Not sent: Claude Code is showing something in the terminal.', openTerminal: true },
  'not-writable': { text: 'Not sent: the terminal is not taking input.', openTerminal: false },
  dropped: { text: "Not sent whole: the terminal stopped taking input partway, so part of it may be in Claude Code's input box.", openTerminal: true },
  interrupted: { text: 'Interrupted: something else was written to the terminal while this line was.', openTerminal: true },
  rejected: { text: 'Not sent: Tower did not take this line.', openTerminal: false },
  unknown: { text: 'The connection dropped: this may not have been sent.', openTerminal: false },
  'not-sent': { text: 'Not sent: the connection dropped, or the line before it was not sent.', openTerminal: false },
  // Spec 2337 R5.4, R5.5.
  'image-missing': { text: 'Not sent: an image was no longer on Tower. Try again on it, then Send.', openTerminal: false },
  'image-not-attached': { text: 'Not sent: Claude Code did not take an image. Its input box holds what was written.', openTerminal: true, clearIt: true },
  cancelled: { text: 'Not sent: you stopped it.', openTerminal: false },
};

/**
 * A line with images `dropped`: a write failed partway, or the page's Stop cancelled it and Claude Code's
 * box could not be seen empty (Spec 2337 R4.8). Either way that box may hold part of it.
 */
const DROPPED_WITH_IMAGES = { text: "Not sent whole: part of it may be in Claude Code's input box.", openTerminal: true, clearIt: true };

/** Whether a line's progress means it came back to the person (everything but in flight and written). */
export function cameBack(progress: LineProgress): boolean {
  return progress !== 'waiting' && progress !== 'sending' && progress !== 'written';
}

/**
 * Where what came back with a line went: its text into the box or the history, its images into the box.
 * `many` names them: `images`, or `files` once any is a document (Issue #2460).
 */
function returnedWhere(to: ReturnedTo, what: ReturnedWhat, many: string): string {
  if (what === 'text') return to === 'box' ? 'Your text is back in the box.' : 'Press ↑ to get it back.';
  if (what === 'images') return `Its ${many} are back in the box.`;
  return to === 'box' ? `Your line and its ${many} are back in the box.` : `Its ${many} are back in the box: press ↑ to get its text back.`;
}

/** R5.4 for a line with a document (Issue #2460): the file gone may not be an image. */
const FILE_MISSING = 'Not sent: a file was no longer on Tower. Try again on it, then Send.';

/**
 * The notice for lines that came back together: the first one's cause, where it went, and how many more
 * came back behind it.
 */
export function returnedNotice(progress: LineProgress, to: ReturnedTo, more: number, what: ReturnedWhat = 'text', many = 'images'): BoxNotice {
  const cause = progress === 'dropped' && what !== 'text' ? DROPPED_WITH_IMAGES : CAUSE[progress] ?? { text: 'Not sent.', openTerminal: false };
  const said = progress === 'image-missing' && many !== 'images' ? FILE_MISSING : cause.text;
  const where = returnedWhere(to, what, many);
  const behind = more === 0 ? '' : ` ${more === 1 ? 'The line' : `${more} lines`} waiting behind it ${more === 1 ? 'was' : 'were'} not sent either: press ↑ to get ${more === 1 ? 'it' : 'them'} back.`;
  return { text: `${said} ${where}${behind}`, openTerminal: cause.openTerminal, clearIt: cause.clearIt };
}

/** What the box says when Send sent nothing; null when there is nothing to say (an empty box). */
export function refusedNotice(reason: SendRefusal, many = 'images'): BoxNotice | null {
  switch (reason) {
    case 'empty':
      return null;
    case 'too-long':
      return { text: 'Too long to send from here (over 64 KiB). Nothing was sent.', openTerminal: false };
    case 'no-images':
      return { text: `${many.charAt(0).toUpperCase()}${many.slice(1)} cannot be sent on this connection: nothing was sent. Your line and its ${many} are still here.`, openTerminal: false };
    case 'too-many-images':
      return { text: `At most ${LINE_IMAGES_MAX} ${many} go in one line: nothing was sent.`, openTerminal: false };
    case 'not-connected':
      return { text: 'Not connected, so nothing was sent. Your text is still here: press Enter again once reconnected.', openTerminal: false };
    case 'checking':
      return { text: 'Connecting, so nothing was sent. Your text is still here: press Enter again in a moment.', openTerminal: false };
    case 'unsupported':
      return { text: 'This Tower does not support typing from the conversation view yet: update Tower.', openTerminal: false };
  }
}

/** Each key's verb in a refusal: "Not stopped", "Not pressed", "Not cleared". */
const NOT: Record<PageKey, string> = { escape: 'Not stopped', enter: 'Not pressed', 'clear-composer': 'Not cleared' };

/**
 * What the box says about a key's answer; null when there is nothing to say (it was pressed, or its
 * fate is not known: a Stop then shows as stopping until the agent's state changes).
 */
export function keyNotice(key: PageKey, answer: KeyAnswer): BoxNotice | null {
  const not = NOT[key];
  switch (answer.status) {
    case 'written':
    case 'unknown':
      return null;
    case 'not-sent':
      switch (answer.reason) {
        case 'unsupported':
          return { text: 'This Tower does not support typing from the conversation view yet: update Tower.', openTerminal: false };
        case 'checking':
          return { text: `${not}: connecting. Press again in a moment.`, openTerminal: false };
        case 'not-connected':
          return { text: `${not}: not connected. Press again once reconnected.`, openTerminal: false };
      }
      return null;
    case 'busy':
      return { text: `${not}: try again.`, openTerminal: false };
    case 'not-writable':
      return { text: `${not}: the terminal is not taking input.`, openTerminal: false };
    case 'rejected':
      return { text: `${not}: Tower did not take it.`, openTerminal: false };
    case 'not-ready':
      break;
  }
  switch (answer.refusal) {
    case 'not-working':
      return { text: 'Not stopped: Claude Code is not working.', openTerminal: false };
    case 'box-holds-text':
      return { text: "Not stopped: Claude Code's input box holds text, so the terminal does not show whether it is working.", openTerminal: true, clearIt: true };
    case 'box-empty':
      return { text: "Claude Code's input box is already empty.", openTerminal: false };
    case 'not-the-line':
      return { text: "Not pressed: Claude Code's input box does not hold this line.", openTerminal: true };
    case 'no-box':
    default:
      return { text: `${not}: Claude Code is showing something in the terminal.`, openTerminal: true };
  }
}

/** After a Stop, Claude Code's box holds text (R7.3): the line handed back, or someone's text. */
export function handBackNotice(handBack: HandBack, to: ReturnedTo | null): BoxNotice {
  if (handBack.line === null) return { text: "Claude Code's input box holds text.", openTerminal: true, clearIt: true };
  const where = to === 'history' ? ' Press ↑ to get it back here.' : '';
  return { text: `Claude Code's input box holds your stopped line.${where}`, openTerminal: true, clearIt: true };
}
