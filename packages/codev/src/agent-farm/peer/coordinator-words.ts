/**
 * The words about the account's coordinator that the routes, the CLI and the Peers panel share
 * (Spec 2125 section 4, Spec 2402 "What every display says"): what the role may do on this Tower
 * now, as one sentence built from the grants the rule gives it, never a fixed phrase; the one line
 * every display prints; and the spec's other exact words, kept here so they are said one way.
 *
 * Pure: no database and no I/O, so the CLI and the Tower routes say the same thing.
 */

import type {
  PeerCoordinatorAccess,
  PeerCoordinatorAccessWhy,
  PeerCoordinatorMay,
  PeerCoordinatorNamed,
  PeerCoordinatorResponse,
} from '@cluesmith/codev-types';

/** The command that turns the role off for this machine: anyone may run it, agents included. */
export const COORDINATOR_DENY_COMMAND = 'afx peer coordinator deny';

/** The command that turns it back on after a no: a person's, at this machine. */
export const COORDINATOR_ALLOW_COMMAND = 'afx peer coordinator allow';

/** The command a person runs to turn remote messaging on, as every line that names it spells it. */
export const SWITCH_ON_COMMAND = 'afx peer on --a-human-explicitly-approved-this';

/** The turn-off command, as the sentence gives it while the role is not denied. */
export const COORDINATOR_TURN_OFF = `To turn it off for this machine: ${COORDINATOR_DENY_COMMAND}`;

/** The undo command, as the sentence gives it while the role is denied. */
export const COORDINATOR_UNDO = `A person at this machine turns it back on with: ${COORDINATOR_ALLOW_COMMAND}`;

/** Said wherever the switch reads off (it rewords Spec 1967's note, which said "a human" and left out the flag). */
export const SWITCH_OFF_NOTE = `Remote messaging is off on this Tower: nothing arrives until a person turns it on with: ${SWITCH_ON_COMMAND}`;

/** After `allow` while the switch reads off: the access is not working yet. */
export const STILL_REFUSED_LINE =
  `Remote messaging is off on this Tower, so the account's coordinator is still refused. A person turns it on with: ${SWITCH_ON_COMMAND}`;

/** `allow`'s confirmation at a terminal. Only `y` or `yes`, in any case, is a yes. */
export const ALLOW_CONFIRMATION =
  "Turn the account's coordinator back on here? It may then message every architect and the Machine Manager here and read this Tower, your answers on the Attention page and each harness's quota shares included. [y/N]";

/** Said when a confirmation is answered with anything but a yes. */
export const NOTHING_CHANGED = 'Nothing was changed.';

/** `allow` off a terminal without the flag. */
export const ALLOW_IS_A_PERSONS =
  "Turning the account's coordinator back on is a person's decision. A person runs it at a terminal: afx peer coordinator allow (off a terminal, with --a-human-explicitly-approved-this)";

/** Every change to the role (a no, a yes, a grant, a revoke) is bound to a registration; this Tower holds none. */
export const COORDINATOR_NOT_CONNECTED = "This Tower is not connected to Codev Cloud: there is no account's coordinator to change here.";

/** `afx tower connect --deny-coordinator` with Tower not running here, before sign-in. */
export const DENY_NEEDS_TOWER =
  'Tower is not running here, so the no could not be recorded. Start Tower, then connect again with --deny-coordinator.';

/** The line every display prints when this Tower holds the role itself. */
export const SELF_SENTENCE = "This Tower is your account's coordinator.";

/**
 * The role itself as a subject, naming no Tower: where the Tower holding it is this one, and the
 * sentence must still say what the role may do here (a no recorded on the coordinator itself).
 */
export const ROLE_SUBJECT = "The account's coordinator";

/** The subject of the sentence when the listing names no coordinator (or does not speak of roles). */
export const NO_COORDINATOR_YET_SUBJECT = 'Your account has no coordinator yet. One named later';

/**
 * The subject of the sentence when the listing names a coordinator. Displays say `now`, since they
 * name it as this Tower last learned it; connect names it from the listing it has just read.
 */
export function namedSubject(name: string, as: 'display' | 'connect'): string {
  return as === 'display' ? `The account's coordinator (now ${name})` : `The account's coordinator (${name})`;
}

/** Connect's subject when the listing could not be read. */
export function unreadableSubject(why: string): string {
  return `Could not learn whether your account has a coordinator (${why}). Whichever Tower it names`;
}

/** Why the running Tower cannot say, at connect, what the role may do here. */
export type TowerCannotSayReason = 'not-running' | 'older' | 'not-taken-up';

const CANNOT_SAY_REASONS: Record<TowerCannotSayReason, string> = {
  'not-running': 'it is not running',
  older: 'it is older than this command: restart it',
  'not-taken-up': 'it has not taken up the new registration',
};

/** Connect's line when the running Tower cannot say what the role may do here. */
export function towerCannotSayLine(reason: TowerCannotSayReason): string {
  return (
    `Tower here cannot say yet what the account's coordinator may do here (${CANNOT_SAY_REASONS[reason]}). ` +
    `Once it can, see: afx peer coordinator. ${COORDINATOR_TURN_OFF}`
  );
}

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
 * A time in the sentence, as a person reads it: the date and the minute, in UTC
 * (`2026-12-16 18:30 UTC`). The sentence is read by people in the CLI, `afx tower status` and the
 * Peers panel alike, so it is said one way everywhere; the log keeps ISO 8601.
 */
export function coordinatorTimeText(ms: number): string {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** The why, as the sentence says it; `null` for `connecting` when it is left out (at connect). */
function whyText(why: Exclude<PeerCoordinatorAccessWhy, 'not-connected'>, since: number | null, includeConnectingWhy: boolean): string | null {
  switch (why) {
    case 'connecting':
      return includeConnectingWhy ? 'by connecting to Codev Cloud' : null;
    case 'this-machine':
      return since === null ? 'as set at this machine' : `as set at this machine on ${coordinatorTimeText(since)}`;
    case 'denied':
      return since === null ? 'turned off at this machine' : `turned off at this machine on ${coordinatorTimeText(since)}`;
  }
}

/** The why as displays say it (`by connecting to Codev Cloud` included); `null` while not connected. */
export function coordinatorWhy(access: PeerCoordinatorAccess): string | null {
  return access.why === 'not-connected' ? null : whyText(access.why, access.since, true);
}

export interface CoordinatorSentenceInput {
  /** Who, from the listing: {@link namedSubject}, {@link NO_COORDINATOR_YET_SUBJECT} or {@link unreadableSubject}. */
  subject: string;
  /** What the rule gives the role here ({@link maySentence}). */
  maySentence: string;
  /** Which row of the rule applies; never `not-connected`, which has no sentence. */
  why: Exclude<PeerCoordinatorAccessWhy, 'not-connected'>;
  /** When the choice was made here, for `this-machine` and `denied`. */
  since: number | null;
  remoteMessaging: 'on' | 'off';
  /**
   * Whether to say `by connecting to Codev Cloud`. Displays do; connect does not, since its own
   * line is printed by the connecting.
   */
  includeConnectingWhy: boolean;
}

/**
 * The one line every display prints (Spec 2402): `<subject> <may sentence>: <why>.`, then the
 * turn-off command, or the undo command while the role is denied, then the switch note when the
 * switch reads off. This Tower holding the role is {@link SELF_SENTENCE}, which the caller says
 * instead.
 */
export function coordinatorSentence(input: CoordinatorSentenceInput): string {
  const why = whyText(input.why, input.since, input.includeConnectingWhy);
  const parts = [
    `${input.subject} ${input.maySentence}${why === null ? '' : `: ${why}`}`,
    input.why === 'denied' ? COORDINATOR_UNDO : COORDINATOR_TURN_OFF,
  ];
  if (input.remoteMessaging === 'off') parts.push(SWITCH_OFF_NOTE);
  return parts.join('. ');
}

/**
 * The line a display prints, from the subject this Tower last learned and the rule's case:
 * {@link SELF_SENTENCE} when this Tower holds the role, `null` when it holds no registration. Tower
 * composes `sentence` with it. A change to the role is answered with {@link roleChangeSentence}.
 */
export function displaySentence(
  coordinator: PeerCoordinatorNamed,
  access: PeerCoordinatorAccess,
  may: PeerCoordinatorMay,
  remoteMessaging: 'on' | 'off',
): string | null {
  if (access.why === 'not-connected') return null;
  if (coordinator.state === 'self') return SELF_SENTENCE;
  return coordinatorSentence({
    subject: coordinator.state === 'named' ? namedSubject(coordinator.name, 'display') : NO_COORDINATOR_YET_SUBJECT,
    maySentence: maySentence(may),
    why: access.why,
    since: access.since,
    remoteMessaging,
    includeConnectingWhy: true,
  });
}

/**
 * The sentence a change to the role is answered with (`afx peer coordinator deny` and `allow`, and a
 * revoke refused while the role is denied): Tower's own sentence, and on the Tower that holds the
 * role itself, whose display says only {@link SELF_SENTENCE}, the same words with
 * {@link ROLE_SUBJECT} as subject, so the answer still says what the role may do here now. A no
 * recorded there holds once the role moves. `remoteMessaging` is the switch as the sentence says
 * it (`allow` reads it as on, since it says the switch is off in its own line). `null` while this
 * Tower holds no registration.
 */
export function roleChangeSentence(
  state: PeerCoordinatorResponse,
  remoteMessaging: 'on' | 'off' = state.remoteMessaging,
): string | null {
  if (state.access.why === 'not-connected') return null;
  return coordinatorSentence({
    subject:
      state.coordinator.state === 'self'
        ? ROLE_SUBJECT
        : state.coordinator.state === 'named'
          ? namedSubject(state.coordinator.name, 'display')
          : NO_COORDINATOR_YET_SUBJECT,
    maySentence: state.maySentence,
    why: state.access.why,
    since: state.access.since,
    remoteMessaging,
    includeConnectingWhy: true,
  });
}

/**
 * The sentence a display prints first (`afx peer grants`, `afx peer log`, `afx tower status`): only
 * when this Tower is connected and is not itself the coordinator. `null` from a Tower older than it.
 */
export function sentenceFirst(coordinator: PeerCoordinatorResponse | null | undefined): string | null {
  if (coordinator === null || coordinator === undefined || coordinator.coordinator.state === 'self') return null;
  return coordinator.sentence ?? null;
}
