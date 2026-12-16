/**
 * The words about the account's coordinator that the routes, the CLI and the Peers panel share
 * (Spec 2125 section 4): what the role may do on this Tower now, as one sentence built from the
 * role grants that exist, never a fixed phrase, and the reminder built from it.
 *
 * Pure: no database and no I/O, so the CLI and the Tower routes say the same thing.
 */

import type { PeerCoordinatorMay, PeerCoordinatorVia } from '@cluesmith/codev-types';

/** The one command a person runs on a machine already connected (Spec 2125 section 4). */
export const COORDINATOR_ALLOW_COMMAND = 'afx peer coordinator allow';

/** What the role may do when no role grant applies. */
export const COORDINATOR_MAY_NOTHING: PeerCoordinatorMay = { message: null, read: false, readDecisions: false };

/**
 * What the role may do here, as the words after "The account's coordinator": "may message every
 * architect here and read this Tower", "may read this Tower; may not message it or read
 * decisions", "may not message or read this Tower". `read` is reading this Tower's status;
 * `readDecisions` the decisions read alone, which is said apart only when `read` is missing.
 */
export function maySentence(may: PeerCoordinatorMay): string {
  const can: string[] = [];
  const cannot: string[] = [];
  if (may.message !== null) can.push(`message ${may.message}`);
  else cannot.push('message it');
  if (may.read) can.push('read this Tower');
  else if (may.readDecisions) can.push('read the decisions here');
  if (!may.read && !may.readDecisions) cannot.push('read it');
  else if (!may.read) cannot.push('read its status');
  else if (!may.readDecisions) cannot.push('read decisions');
  if (can.length === 0) return 'may not message or read this Tower';
  return cannot.length === 0 ? `may ${can.join(' and ')}` : `may ${can.join(' and ')}; may not ${cannot.join(' or ')}`;
}

/**
 * The reminder (Spec 2125 section 4), two lines: what the coordinator (named as this Tower last
 * learned it) may do here now, and where a person answers: the Attention tab of this Tower's page
 * (Spec 2388), or the command. The second line ends with the command, which the Peers panel shows in
 * its code face.
 */
export function coordinatorReminderText(name: string, may: PeerCoordinatorMay): string {
  return `The account's coordinator (${name}) ${maySentence(may)}.\nA person allows it on the Attention tab of this Tower's page, or with: ${COORDINATOR_ALLOW_COMMAND}`;
}

/**
 * Which way an answer came (Spec 2388), as the words after a comma or in parentheses: "through Codev
 * Cloud's address", "on this Tower's page at its own address", "at this machine, with the command".
 * What a way does and does not prove is `PeerCoordinatorVia`'s.
 */
export function answerViaWords(via: PeerCoordinatorVia): string {
  switch (via) {
    case 'cloud':
      return "through Codev Cloud's address";
    case 'page':
      return "on this Tower's page at its own address";
    case 'command':
      return 'at this machine, with the command';
  }
}
