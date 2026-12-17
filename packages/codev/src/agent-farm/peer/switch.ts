/**
 * The remote-messaging switch (Spec 1967; approved spec Decision 4, "The switch"; Spec 2402).
 *
 * One switch covers sending and receiving. A switch nobody ever touched reads on (Spec 2402): a
 * fresh install, and one upgraded from a release where nobody turned it on or off. One turned off
 * stays off, whatever happens after: off always wins (`peer/store.ts` reads it). While it is off
 * this Tower makes no relay call and accepts none. Turning it on is a human's act, made with the
 * flag `porch approve` takes (Decision 9); turning it off only narrows access and needs nothing.
 *
 * Turning it off always records, also on a switch nobody touched: that writes 0 with the time, so
 * it reads off from then on. The route that turns it off withdraws held remote mail and reports
 * the change to Codev Cloud. This module only reads and sets it.
 */

import type Database from 'better-sqlite3';
import type { PeerSwitchState } from '@cluesmith/codev-types';
import { readRemoteMessaging, writeRemoteMessaging, type RemoteMessagingSetting } from './store.js';

/**
 * The flag that marks a trust-widening act as a human's (Decision 9): `afx peer on` and
 * `afx peer grant` take it, as `porch approve` does. A convention, not a barrier
 * (Decision 4): role files tell agents not to run these unprompted.
 */
export const HUMAN_APPROVAL_FLAG = '--a-human-explicitly-approved-this';

/** What a request to set the switch did. */
export interface SwitchChange {
  state: PeerSwitchState;
  /** False when the switch was already in the state asked for; nothing is written then. */
  changed: boolean;
  /** When it was last turned on or off; `null` if nobody ever touched it. */
  changedAt: number | null;
}

/** The switch as it stands. */
export function readSwitch(db: Database.Database): RemoteMessagingSetting {
  return readRemoteMessaging(db);
}

/** Is remote messaging on? On unless it was turned off (Spec 2402: a switch nobody touched reads on). */
export function isRemoteMessagingOn(db: Database.Database): boolean {
  return readRemoteMessaging(db).state === 'on';
}

/**
 * Turn the switch on or off, compared with what it reads now. Asking for the state it already
 * reads changes nothing and writes nothing, so turning on a switch nobody touched leaves it
 * untouched, and the time it last changed stays the time someone last changed it. Turning off a
 * switch nobody touched is a change: it writes 0 with the time. Whether the caller may turn it on
 * is the route's check, not this function's.
 */
export function setSwitch(db: Database.Database, state: PeerSwitchState, now: number): SwitchChange {
  return db.transaction((): SwitchChange => {
    const current = readRemoteMessaging(db);
    if (current.state === state) return { state, changed: false, changedAt: current.changedAt };
    writeRemoteMessaging(db, state, now);
    return { state, changed: true, changedAt: now };
  })();
}
