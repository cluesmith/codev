/**
 * What the account's coordinator may do on this Tower (Spec 2402, "The rule"): one rule, read in
 * one place, by every admission path (`grants.ts` {@link grantsFor}, for mail, discovery, the reads
 * and held mail) and every display (`consent.ts`). Under the registration this Tower holds now:
 *
 * | Case, first that applies | What the role may do here | `why` |
 * |---|---|---|
 * | This Tower holds no registration | nothing | `not-connected` |
 * | A no (`deny`) is recorded under this registration | nothing | `denied` |
 * | Any other answer (`allow`, `grant`) is recorded under it, or any role grant is stored under it | exactly what is stored under it; nothing stored means nothing | `this-machine` |
 * | Otherwise | the yes bundle, **not stored** | `connecting` |
 *
 * Nothing here writes. Connecting, an upgrade and a move of the role change what the role may do
 * by reading, so there is no half-written state. Once a choice is made at this machine, what is
 * stored decides and nothing falls back to the bundle: a grant that stops existing (a workspace
 * removed, a revoke of everything after a yes) does not bring it back.
 *
 * The rule decides only which grants count. A request still reaches it only on its own verified
 * statement (`sameOwner`, and the role in `fromTowerRoles`), after the switch (Spec 2125 section
 * 2): the callers check those first. A no is bound to the registration (Codev Cloud's server and
 * this Tower's id), never to the Tower that held the role, so it holds when the role moves, and
 * across restarts, upgrades and `--reauth`, which keep the registration.
 *
 * This module imports only `store.ts` and the shared types, so `grants.ts` and `consent.ts` can
 * both import it.
 */

import type Database from 'better-sqlite3';
import type { PeerCoordinatorAccessWhy } from '@cluesmith/codev-types';
import { listGrants, readCoordinatorAnswer, type PeerGrant, type PeerGrantKey, type PeerGrantMode, type PeerGrantSubjects } from './store.js';

/** The role's grants, as {@link listGrants} selects them. */
export const ROLE_GRANTS: PeerGrantSubjects = { towerId: null, coordinator: true };

/** One grant of the yes bundle: its key and its mode. */
export interface BundleGrant {
  key: PeerGrantKey;
  mode: PeerGrantMode | null;
}

const ROLE_KEY = { subject: 'coordinator', peerTowerId: null, workspacePath: null, architect: null } as const;

/**
 * The yes bundle (Spec 2125 section 3; Issue #2105): with the account's coordinator as subject,
 * mail to every architect here and to the Machine Manager here, delivered; the `machine` and
 * `agents` reads; the `decisions` read. What the role may do by default (Spec 2402), and what a yes
 * stores. A role that said yes before the Machine Manager was in it was given its `manager` grant
 * by migration v37.
 */
export const COORDINATOR_BUNDLE: readonly BundleGrant[] = [
  { key: { ...ROLE_KEY, capability: 'mail', scope: 'every-architect' }, mode: 'deliver' },
  { key: { ...ROLE_KEY, capability: 'mail', scope: 'manager' }, mode: 'deliver' },
  { key: { ...ROLE_KEY, capability: 'read', scope: null }, mode: null },
  { key: { ...ROLE_KEY, capability: 'read-decisions', scope: null }, mode: null },
];

/** What the rule gives the role under one registration. */
export interface CoordinatorAccess {
  /**
   * The role grants that count: those stored under this registration (`this-machine`), the bundle
   * as unstored grants bound to it (`connecting`), or none.
   */
  grants: PeerGrant[];
  /** Which row of the rule applied. */
  why: PeerCoordinatorAccessWhy;
  /**
   * When the choice was made here: the recorded answer's time, or, with stored grants and no
   * answer, the latest time one of them was written. `null` for `not-connected` and `connecting`.
   */
  since: number | null;
}

/**
 * The bundle as grants bound to `registration`, for the matcher. Never written: its times are 0,
 * which no stored grant has, and nothing displays them.
 */
export function unstoredBundle(registration: string): PeerGrant[] {
  return COORDINATOR_BUNDLE.map(({ key, mode }) => ({ ...key, mode, registration, createdAt: 0, updatedAt: 0 }));
}

/** The role grants stored under `registration`; those made under another one never count. */
function storedUnder(db: Database.Database, registration: string): PeerGrant[] {
  return listGrants(db, ROLE_GRANTS).filter((g) => g.registration === registration);
}

/** What the account's coordinator may do here under `registration` (`null`: none held), by the rule. */
export function coordinatorAccess(db: Database.Database, registration: string | null): CoordinatorAccess {
  if (registration === null) return { grants: [], why: 'not-connected', since: null };
  const recorded = readCoordinatorAnswer(db);
  const answer = recorded !== null && recorded.registration === registration ? recorded : null;
  if (answer?.answer === 'deny') return { grants: [], why: 'denied', since: answer.answeredAt };
  const stored = storedUnder(db, registration);
  if (answer !== null) return { grants: stored, why: 'this-machine', since: answer.answeredAt };
  if (stored.length > 0) return { grants: stored, why: 'this-machine', since: Math.max(...stored.map((g) => g.updatedAt)) };
  return { grants: unstoredBundle(registration), why: 'connecting', since: null };
}

/**
 * Does the role have the default under `registration`: no answer recorded and nothing stored under
 * it? A narrowing or widening made then stores the bundle first, so it does not fall back to it.
 */
export function roleHasDefault(db: Database.Database, registration: string): boolean {
  return coordinatorAccess(db, registration).why === 'connecting';
}
