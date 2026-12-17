/**
 * The account's coordinator as this Tower last saw it (Spec 2125 section 2, "A change of holder is
 * recorded"): which Tower the cloud named as holding the role, when, and every change of holder,
 * which `afx peer log` shows ("the account's coordinator is now devvm, was mbp") and `afx peer
 * grants` names beside a role grant ("the account's coordinator, now devvm").
 *
 * **Authorization never reads this.** Each request is admitted or refused on its own verified
 * statement alone (check 3, in `receiver.ts` and `discovery.ts`). What is remembered here is for
 * display and the record: two observations within the 5-minute freshness window of each other can
 * be ordered wrongly, since a statement is timed by the cloud's clock and a listing by this one's.
 * The one thing a refusal takes from here is its wording ({@link notCoordinatorDetail}).
 *
 * Observations come from verified same-owner statements that name the role (timed by their
 * `issuedAt`) and from listings that speak of roles (timed by this Tower's clock when the listing
 * arrived). One older than the one remembered is ignored, so a delayed statement from the former
 * holder records no change back. Everything is held to one registration: under another, nothing
 * is remembered, as the cached listing is forgotten.
 */

import type Database from 'better-sqlite3';
import { PEER_COORDINATOR_ROLE, type PeerStatement } from '@cluesmith/codev-types';
import { statementRoles } from './contract.js';
import { coordinatorAccess } from './coordinator-access.js';
import {
  readCoordinatorMemory,
  rememberCoordinator,
  type CoordinatorHolder,
  type CoordinatorMemory,
  type PeerCoordinatorSource,
} from './store.js';

/** One sighting of the account's coordinator. */
export interface CoordinatorObservation {
  /** The Tower named as holding the role; `null`: a listing that names none. */
  holder: CoordinatorHolder | null;
  /** A statement's `issuedAt`, or when a listing arrived here (epoch ms). */
  at: number;
  source: PeerCoordinatorSource;
}

/** What an observation came to. */
export type ObservationOutcome =
  /** The holder changed: a line was recorded, `from` the one remembered before (`null`: none was). */
  | { kind: 'changed'; from: CoordinatorHolder | null; to: CoordinatorHolder | null }
  /** The same holder (a rename included, which changes nothing): its time and name were refreshed. */
  | { kind: 'same' }
  /** Older than the observation remembered: ignored. */
  | { kind: 'older' };

/** The memory if it was made under `registration`; under another registration nothing is remembered. */
function memoryUnder(db: Database.Database, registration: string): CoordinatorMemory | null {
  const memory = readCoordinatorMemory(db);
  return memory !== null && memory.registration === registration ? memory : null;
}

/**
 * Take in one observation made under `registration` (the `listingScope` Tower holds now). A change
 * of holder, compared by Tower id, is recorded with the new memory in one transaction. The first
 * observation under a registration is a change only when it names a holder, since nothing was
 * remembered before it.
 */
export function observeCoordinator(db: Database.Database, observation: CoordinatorObservation, registration: string): ObservationOutcome {
  const remembered = memoryUnder(db, registration);
  if (remembered !== null && observation.at < remembered.observedAt) return { kind: 'older' };
  const before = remembered?.holder ?? null;
  const after = observation.holder;
  const memory: CoordinatorMemory = { holder: after, observedAt: observation.at, registration };
  if ((before?.towerId ?? null) === (after?.towerId ?? null)) {
    rememberCoordinator(db, memory, null);
    return { kind: 'same' };
  }
  rememberCoordinator(db, memory, { at: observation.at, from: before, to: after, source: observation.source });
  return { kind: 'changed', from: before, to: after };
}

/** The Tower this Tower last saw holding the role under `registration`, for the displays; `null` when none. */
export function coordinatorNow(db: Database.Database, registration: string | null): CoordinatorHolder | null {
  if (registration === null) return null;
  return memoryUnder(db, registration)?.holder ?? null;
}

/**
 * A refusal's wording when the sender is the Tower last seen holding the role, its statement does
 * not name the role, and the rule gives the role something under this Tower's current registration
 * (Spec 2125 section 9: a cloud that predates the designation, or a role moved and not yet seen
 * moved; Spec 2402: by default, or as set at this machine). Asked only once no grant admitted the
 * request; it never changes the outcome.
 */
export function notCoordinatorDetail(db: Database.Database, statement: PeerStatement, registration: string | null): string | undefined {
  if (registration === null || statementRoles(statement).includes(PEER_COORDINATOR_ROLE)) return undefined;
  if (coordinatorNow(db, registration)?.towerId !== statement.fromTowerId) return undefined;
  if (coordinatorAccess(db, registration).grants.length === 0) return undefined;
  return `Codev Cloud does not name ${statement.fromTowerSlug} as the account's coordinator`;
}

/** A change as a person reads it, for the Tower log. */
export function describeCoordinatorChange(change: { from: CoordinatorHolder | null; to: CoordinatorHolder | null }): string {
  const now = change.to === null ? 'your account names no coordinator now' : `the account's coordinator is now ${change.to.slug}`;
  return change.from === null ? now : `${now}, was ${change.from.slug}`;
}
