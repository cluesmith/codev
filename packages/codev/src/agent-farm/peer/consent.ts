/**
 * The account's coordinator on this Tower as a person sees it and answers for it (Spec 2125
 * sections 4 and 5): who the latest listing names, what the role may do here now, whether a
 * person has answered under the registration Tower holds, and the reminder shown until one has.
 *
 * Everything here reads what this Tower already knows: the cached listing, the grants and the
 * recorded answer. No call is made to Codev Cloud, so `afx tower status` and `codev doctor` can
 * show the reminder without one. Authorization never reads any of it: a request is admitted on
 * its own verified statement (`grants.ts`).
 */

import type Database from 'better-sqlite3';
import type {
  MachineCoordinatorQuestion,
  PeerCoordinatorAnswerView,
  PeerCoordinatorMay,
  PeerCoordinatorNamed,
  PeerCoordinatorResponse,
} from '@cluesmith/codev-types';
import { COORDINATOR_MAY_NOTHING, coordinatorReminderText, maySentence } from './coordinator-words.js';
import { speaksOfRoles } from './contract.js';
import { describeGrant, type GrantWorld } from './grants.js';
import { parseListingScope } from './peer-list.js';
import {
  cachedCoordinator,
  listGrants,
  readCoordinatorAnswer,
  readListing,
  type CachedListing,
  type PeerGrant,
  type PeerGrantKey,
  type PeerGrantMode,
  type PeerGrantSubjects,
} from './store.js';
import { readSwitch } from './switch.js';

/** The role's grants, as {@link listGrants} selects them. */
export const ROLE_GRANTS: PeerGrantSubjects = { towerId: null, coordinator: true };

/** One grant a yes makes: its key and its mode. */
export interface BundleGrant {
  key: PeerGrantKey;
  mode: PeerGrantMode | null;
}

const ROLE_KEY = { subject: 'coordinator', peerTowerId: null, workspacePath: null, architect: null } as const;

/**
 * The yes bundle (Spec 2125 section 3): with the account's coordinator as subject, mail to every
 * architect here, delivered; the `machine` and `agents` reads; the `decisions` read.
 */
export const COORDINATOR_BUNDLE: readonly BundleGrant[] = [
  { key: { ...ROLE_KEY, capability: 'mail', scope: 'every-architect' }, mode: 'deliver' },
  { key: { ...ROLE_KEY, capability: 'read', scope: null }, mode: null },
  { key: { ...ROLE_KEY, capability: 'read-decisions', scope: null }, mode: null },
];

/** Is `grant` the bundle grant `wanted`, by key, mode and registration? */
function isBundleGrant(grant: PeerGrant, wanted: BundleGrant, registration: string): boolean {
  return (
    grant.subject === 'coordinator' &&
    grant.capability === wanted.key.capability &&
    grant.scope === wanted.key.scope &&
    grant.mode === wanted.mode &&
    grant.registration === registration
  );
}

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
 * The role's grants that apply under `registration`, the one Tower holds now: those made under it,
 * and, for mail, those whose recipients are here. None without a registration.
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

/** What the role may do here now, from the role grants that apply under `registration`. */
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

/** Does the whole yes bundle exist under `registration`: nothing a yes would add? */
export function isBundleWhole(roleGrants: readonly PeerGrant[], registration: string | null): boolean {
  if (registration === null) return false;
  return COORDINATOR_BUNDLE.every((wanted) => roleGrants.some((g) => isBundleGrant(g, wanted, registration)));
}

/** The answer a person gave under `registration`; `null` when none was, or it was given under another. */
export function answerUnder(db: Database.Database, registration: string | null): PeerCoordinatorAnswerView | null {
  if (registration === null) return null;
  const answer = readCoordinatorAnswer(db);
  if (answer === null || answer.registration !== registration) return null;
  return { answer: answer.answer, answeredAt: answer.answeredAt, via: answer.via };
}

/**
 * The account's coordinator on this Tower now (`GET /api/peer/coordinator`). The reminder shows
 * while this Tower is connected, its latest listing names a coordinator other than itself, and no
 * person has answered under the registration it holds (Spec 2125 section 4): it depends on the
 * answer, not on which grants exist.
 */
export function coordinatorView(
  db: Database.Database,
  world: GrantWorld,
  registration: string | null,
  towerName: string | null,
): PeerCoordinatorResponse {
  const listing = readListing(db);
  const coordinator = namedCoordinator(listing);
  const roleGrants = listGrants(db, ROLE_GRANTS);
  const may = coordinatorMay(roleGrants, world, registration);
  const answer = answerUnder(db, registration);
  const reminder =
    registration !== null && coordinator.state === 'named' && answer === null ? coordinatorReminderText(coordinator.name, may) : null;
  return {
    coordinator,
    listedAt: listing.refreshedAt,
    registration: registration === null ? null : parseListingScope(registration),
    towerName,
    remoteMessaging: readSwitch(db).state,
    may,
    maySentence: maySentence(may),
    bundleWhole: isBundleWhole(roleGrants, registration),
    answer,
    reminder,
  };
}

/**
 * The coordinator question as the Attention tab asks it (Spec 2388): set exactly while `view` shows
 * the reminder, so the page asks when `afx tower status`, the peer list and `codev doctor` remind, and
 * never otherwise. `null` while there is no reminder.
 */
export function coordinatorQuestion(view: PeerCoordinatorResponse): MachineCoordinatorQuestion | null {
  const { coordinator, registration } = view;
  if (view.reminder === null) return null;
  // The reminder shows only with a registration and a coordinator named; anything else is a bug.
  if (coordinator.state !== 'named' || registration === null) {
    throw new Error(`The coordinator reminder shows without a coordinator named under a registration (${coordinator.state})`);
  }
  return {
    name: coordinator.name,
    towerId: coordinator.towerId,
    registration: { serverUrl: registration.serverUrl, towerId: registration.towerId },
    remoteMessaging: view.remoteMessaging,
  };
}
