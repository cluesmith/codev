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
import {
  COORDINATOR_MAY_NOTHING,
  NO_COORDINATOR_YET_SUBJECT,
  SELF_SENTENCE,
  coordinatorSentence,
  maySentence,
  namedSubject,
} from './coordinator-words.js';
import { coordinatorAccess, type CoordinatorAccess } from './coordinator-access.js';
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

/** Whom one of the role's mail grants lets it message, as the may sentence says it. */
function messageWords(grant: PeerGrant, world: GrantWorld, registration: string): string {
  const whom =
    grant.scope === 'every-architect'
      ? 'every architect here'
      : grant.scope === 'all'
        ? 'everything here'
        : describeGrant(grant, world, registration).recipient;
  return grant.mode === 'hold' ? `${whom} (held for release)` : whom;
}

/** What the role may do here now, from the role grants the rule gives it under `registration` ({@link coordinatorAccess}). */
export function coordinatorMay(roleGrants: readonly PeerGrant[], world: GrantWorld, registration: string | null): PeerCoordinatorMay {
  const applying = applyingRoleGrants(roleGrants, world, registration);
  if (registration === null || applying.length === 0) return COORDINATOR_MAY_NOTHING;
  const whom = [...new Set(applying.filter((g) => g.capability === 'mail').map((g) => messageWords(g, world, registration)))];
  return {
    message: whom.length === 0 ? null : whom.join(', '),
    read: applying.some((g) => g.capability === 'read'),
    readDecisions: applying.some((g) => g.capability === 'read-decisions'),
  };
}

/**
 * The line every display prints (Spec 2402, "What every display says"), from the cached listing's
 * subject and the rule's case; `null` when this Tower holds no registration.
 */
function displaySentence(
  coordinator: PeerCoordinatorNamed,
  access: CoordinatorAccess,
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
