/**
 * The account's coordinator on this Tower as a person sees it (Spec 2125 section 4, Spec 2402):
 * who the latest listing names, what the role may do here now and why, by the rule in
 * `coordinator-access.ts`, and the one sentence every display prints.
 *
 * Everything here reads what this Tower already knows: the cached listing, the grants and the
 * recorded answer. No call is made to Codev Cloud, so `afx tower status` and the Peers panel can
 * show the sentence without one. Authorization never reads the listing: a request is admitted on
 * its own verified statement (`grants.ts`).
 */

import type Database from 'better-sqlite3';
import type { PeerCoordinatorMay, PeerCoordinatorNamed, PeerCoordinatorResponse } from '@cluesmith/codev-types';
import { COORDINATOR_MAY_NOTHING, displaySentence, maySentence } from './coordinator-words.js';
import { coordinatorAccess } from './coordinator-access.js';
import { speaksOfRoles } from './contract.js';
import { describeGrant, type GrantWorld } from './grants.js';
import { parseListingScope } from './peer-list.js';
import { cachedCoordinator, readListing, type CachedListing, type PeerGrant } from './store.js';
import { readSwitch } from './switch.js';

/**
 * Who the cached listing names as the account's coordinator. A listing that does not speak of
 * roles ({@link speaksOfRoles}: a cloud that predates the designation), and no listing at all, are
 * `not-said`; one that speaks of roles and names nobody is `none`.
 */
export function namedCoordinator(listing: CachedListing): PeerCoordinatorNamed {
  if (listing.refreshedAt === null) return { state: 'not-said' };
  const named = cachedCoordinator(listing);
  if (named === 'self') return { state: 'self' };
  if (named !== null) return { state: 'named', towerId: named.towerId, name: named.slug };
  return speaksOfRoles(listing.selfRoles, listing.towers) ? { state: 'none' } : { state: 'not-said' };
}

/**
 * The role's grants that apply under `registration`, the one Tower holds now: those the rule gives
 * it under that registration, and, for mail, those whose recipients are here. None without one.
 */
function applyingRoleGrants(roleGrants: readonly PeerGrant[], world: GrantWorld, registration: string | null): PeerGrant[] {
  if (registration === null) return [];
  return roleGrants.filter((g) => g.registration === registration && describeGrant(g, world, registration).matchesNothing === null);
}

/** A phrase of the may sentence, with what a hold adds to it. */
function heldWords(whom: string, mode: PeerGrant['mode']): string {
  return mode === 'hold' ? `${whom} (held for release)` : whom;
}

/** Whom one of the role's mail grants, other than `manager`, lets it message, as the may sentence says it. */
function messageWords(grant: PeerGrant, world: GrantWorld, registration: string): string {
  const whom =
    grant.scope === 'every-architect'
      ? 'every architect here'
      : grant.scope === 'all'
        ? 'everything here'
        : describeGrant(grant, world, registration).recipient;
  return heldWords(whom, grant.mode);
}

/**
 * Whom the role's mail grants let it message, as the may sentence says it (Issue #2105): the
 * phrases of the grants other than `manager`, joined with `, ` (O); the `manager` grant's phrase
 * (M). No `manager` grant: O. No other: M. The every-architect grant alone beside `manager`, in the
 * same mode: one phrase, `every architect and the Machine Manager here`. Otherwise `O and M`.
 * `null` when the role may message nothing here.
 */
export function messagePhrase(mail: readonly PeerGrant[], world: GrantWorld, registration: string): string | null {
  const manager = mail.find((g) => g.scope === 'manager');
  const others = mail.filter((g) => g.scope !== 'manager');
  const o = [...new Set(others.map((g) => messageWords(g, world, registration)))].join(', ');
  if (manager === undefined) return o === '' ? null : o;
  const m = heldWords('the Machine Manager here', manager.mode);
  if (others.length === 0) return m;
  const merged = others.every((g) => g.scope === 'every-architect' && g.mode === manager.mode);
  if (merged) return heldWords('every architect and the Machine Manager here', manager.mode);
  return `${o} and ${m}`;
}

/** What the role may do here now, from the role grants the rule gives it under `registration` ({@link coordinatorAccess}). */
export function coordinatorMay(roleGrants: readonly PeerGrant[], world: GrantWorld, registration: string | null): PeerCoordinatorMay {
  const applying = applyingRoleGrants(roleGrants, world, registration);
  if (registration === null || applying.length === 0) return COORDINATOR_MAY_NOTHING;
  return {
    message: messagePhrase(applying.filter((g) => g.capability === 'mail'), world, registration),
    read: applying.some((g) => g.capability === 'read'),
    readDecisions: applying.some((g) => g.capability === 'read-decisions'),
  };
}

/**
 * The account's coordinator on this Tower now (`GET /api/peer/coordinator`, and `coordinator` in
 * the list, status and grants responses): who the cached listing names, what the rule gives the
 * role under the registration Tower holds and why, and the sentence.
 */
export function coordinatorView(
  db: Database.Database,
  world: GrantWorld,
  registration: string | null,
  towerName: string | null,
): PeerCoordinatorResponse {
  const listing = readListing(db);
  const coordinator = namedCoordinator(listing);
  const access = coordinatorAccess(db, registration);
  const may = coordinatorMay(access.grants, world, registration);
  const remoteMessaging = readSwitch(db).state;
  return {
    coordinator,
    listedAt: listing.refreshedAt,
    registration: registration === null ? null : parseListingScope(registration),
    towerName,
    remoteMessaging,
    access: { why: access.why, since: access.since },
    may,
    maySentence: maySentence(may),
    sentence: displaySentence(coordinator, access, may, remoteMessaging),
  };
}
