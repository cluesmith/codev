/**
 * Discovery at the receiving Tower (Spec 1967, plan phase 10; approved spec Decision 6;
 * contract section 6, "From R, kind `query`"): what runs on this Tower that a peer may
 * message, answered from that peer's grants. The receiver hands a verified query here
 * (contract section 5, steps 1 to 8, are the entry point's).
 *
 * The answer covers exactly what the asker's grants cover, through the matcher a message
 * meets at step 14: one architect, a workspace's architects (the front door's grant lists
 * the architect it reaches now, by name), or under `--all` every workspace's architects by
 * name and builders by id. Never a shell. Each address is also read back through step 13,
 * as a message to it would be, so an address listed is one a message to it gets past both
 * steps: the listing and the receiver cannot drift apart. `live` says whether the agent has
 * a live terminal; mail for one without is accepted and held.
 *
 * The steps, in the order a message meets them where they apply (a query stores nothing,
 * so step 9 does not):
 *
 * 10. The switch: otherwise `remote-off`.
 * 11. The same owner: otherwise `no-grant`.
 * 12. The payload's rules: `malformed`, `clock-skew`, `expired`.
 * 14. The peer holds a grant here: otherwise `no-grant`, and the asking Tower names the
 *     command that adds one (Departures, C8). A peer whose grants cover nothing now is
 *     answered, with no address. The grants considered are those of check 3 (Spec 2125): the
 *     sending Tower's, plus the coordinator role's when the statement names the sender as the
 *     account's coordinator, under the registration this Tower holds now. A read grant is a
 *     grant: a peer that holds only read grants is answered, with no address.
 * 15. At most {@link QUERIES_PER_PEER_PER_MINUTE} answered queries from one peer a minute:
 *     otherwise `rate-limited`, with the seconds left in that minute.
 *
 * The answer also says which reads the asker may make (`reads`: `machine`, `agents`,
 * `decisions`; Spec 2125 section 3), so it learns that without spending a query on a refusal.
 * It is trimmed to the 65 536-byte cap and marked `truncated` by its encoder
 * (`encodeDiscoveryAnswer`).
 */

import type Database from 'better-sqlite3';
import type { PeerDiscoveredAddress, PeerReadName, PeerStatement, PeerWireAddress } from '@cluesmith/codev-types';
import { isSameWorkspace } from '../utils/workspace-address.js';
import { isWireAddress, readQueryPayload, statementRoles, type ReceiverAnswer } from './contract.js';
import { notCoordinatorDetail } from './coordinator.js';
import {
  admittingSubject,
  countedGrants,
  grantsConsideredFor,
  grantSubjectsOf,
  matchGrant,
  readsAllowed,
  type GrantsConsidered,
  type GrantWorld,
} from './grants.js';
import { listGrants, type PeerGrant, type PeerGrantSubject } from './store.js';
import { isRemoteMessagingOn } from './switch.js';
import type { RecipientLookup } from './receiver.js';

/** The most discovery queries from one peer this Tower answers in a minute (contract section 7). */
export const QUERIES_PER_PEER_PER_MINUTE = 10;

const MINUTE_MS = 60_000;

/** One agent of a workspace on this Tower that discovery may list. A shell is never one. */
export interface DiscoverySeat {
  kind: 'architect' | 'builder';
  /** An architect's name, or a builder's id. */
  name: string;
  /** Whether it has a live terminal now. */
  live: boolean;
}

/** A workspace on this Tower, with the agents it has now. */
export interface DiscoveryWorkspace {
  workspacePath: string;
  /** The name an address reaches it by; `null` when it has none, and then nothing in it is listed. */
  addressName: string | null;
  /** Its architects in front-door order, then its builders. */
  seats: readonly DiscoverySeat[];
}

/** R's answer to a query it answers. Encoded by `encodeDiscoveryAnswer`, which trims it to the cap. */
export interface DiscoveryAnswer {
  outcome: 'answered';
  addresses: PeerDiscoveredAddress[];
  /** The reads the asker may make here (Spec 2125). */
  reads: PeerReadName[];
}

/** What a query came to: the answer, and which grant subject let it be answered (for the record). */
export interface QueryOutcome {
  answer: ReceiverAnswer | DiscoveryAnswer;
  /** Set once the asker was found to hold a grant here (step 14), whatever came after. */
  admittedBy: PeerGrantSubject | null;
}

/**
 * The answered queries of each peer in the current minute. In memory: a restart starts a
 * fresh minute for every peer, which lets a peer at most one more minute's worth, and the
 * cloud's own per-pair limit stands in front of it. Counted when a query is answered, in
 * the same synchronous step as the check, so two queries at once cannot both take the last
 * place.
 */
export class QueryLimit {
  private readonly windows = new Map<string, { minuteStart: number; answered: number }>();

  constructor(private readonly perMinute: number = QUERIES_PER_PEER_PER_MINUTE) {}

  /** One answer for `peer` now, or the seconds until its next minute starts. */
  take(peer: string, now: number): { ok: true } | { ok: false; retryAfterSec: number } {
    const minuteStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
    // Only this minute's counts are kept: the map holds at most one entry per peer that asked.
    for (const [key, window] of this.windows) if (window.minuteStart !== minuteStart) this.windows.delete(key);
    const window = this.windows.get(peer) ?? { minuteStart, answered: 0 };
    if (window.answered >= this.perMinute) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((minuteStart + MINUTE_MS - now) / 1000)) };
    }
    window.answered++;
    this.windows.set(peer, window);
    return { ok: true };
  }
}

/** The wire address of a seat, `workspace` in front. */
function addressOf(seat: DiscoverySeat, workspace: string): PeerWireAddress {
  return seat.kind === 'architect' ? { workspace, kind: 'architect', name: seat.name } : { workspace, kind: 'id', name: seat.name };
}

/**
 * Every address on this Tower that the grants `considered` let the asker message now, in the
 * order of `workspaces` and their seats. An address is listed only if it fits the wire's address
 * rules, a message to it resolves here to that very agent (step 13), and a grant covers that
 * agent (step 14), through the matcher a message meets. Hold grants count: mail they cover is
 * accepted and held for release. `covering` is every grant that covered a listed address.
 */
export function discoverAddresses(input: {
  grants: readonly PeerGrant[];
  considered: GrantsConsidered;
  workspaces: readonly DiscoveryWorkspace[];
  world: Pick<GrantWorld, 'architectsOf'>;
  resolveRecipient(address: PeerWireAddress): RecipientLookup;
}): { addresses: PeerDiscoveredAddress[]; covering: PeerGrant[] } {
  const found: PeerDiscoveredAddress[] = [];
  const covering = new Set<PeerGrant>();
  const listed = new Set<string>();
  for (const workspace of input.workspaces) {
    if (workspace.addressName === null) continue;
    for (const seat of workspace.seats) {
      const address = addressOf(seat, workspace.addressName);
      if (!isWireAddress(address)) continue;
      const lookup = input.resolveRecipient(address);
      if (!lookup.found) continue;
      const { recipient } = lookup;
      const same =
        isSameWorkspace(recipient.workspacePath, workspace.workspacePath) && recipient.kind === seat.kind && recipient.name === seat.name;
      const match = same ? matchGrant(input.grants, input.considered, recipient, input.world) : null;
      if (match === null) continue;
      const key = JSON.stringify(address);
      if (listed.has(key)) continue;
      listed.add(key);
      found.push({ address, live: seat.live });
      for (const grant of match.grants) covering.add(grant);
    }
  }
  return { addresses: found, covering: [...covering] };
}

/** What answering a query reads. */
export interface DiscoveryDeps {
  db(): Database.Database;
  now(): number;
  world(): GrantWorld;
  /** The registration this Tower holds now (`listingScope`), which role grants count under; `null` when none. */
  registration(): string | null;
  /** This Tower's workspaces and their agents now. */
  workspaces(): readonly DiscoveryWorkspace[];
  resolveRecipient(address: PeerWireAddress): RecipientLookup;
  limit: QueryLimit;
}

/** A verified query, as the receiver holds it. */
export interface VerifiedQuery {
  statement: PeerStatement;
  payload: Uint8Array;
  receivedAt: number;
}

/** Steps 10 to 15 for a query, then the answer. Synchronous: nothing waits, and nothing is stored. */
export function answerQuery(deps: DiscoveryDeps, request: VerifiedQuery): QueryOutcome {
  const { statement } = request;
  const db = deps.db();
  const peer = statement.fromTowerId;
  const refused = (answer: ReceiverAnswer, admittedBy: PeerGrantSubject | null = null): QueryOutcome => ({ answer, admittedBy });

  if (!isRemoteMessagingOn(db)) return refused({ outcome: 'refused', reason: 'remote-off' });
  if (!statement.sameOwner) return refused({ outcome: 'refused', reason: 'no-grant' });

  const read = readQueryPayload(request.payload, request.receivedAt);
  if (!read.ok) return refused({ outcome: 'refused', reason: read.reason });

  // Check 3 (Spec 2125), as a message meets it.
  const registration = deps.registration();
  const considered = grantsConsideredFor(peer, statementRoles(statement), registration);
  const grants = countedGrants(listGrants(db, grantSubjectsOf(considered)), considered);
  if (grants.length === 0) {
    const detail = notCoordinatorDetail(db, statement, registration);
    return refused({ outcome: 'refused', reason: 'no-grant', ...(detail === undefined ? {} : { detail }) });
  }
  const taken = deps.limit.take(peer, deps.now());
  // Refused here, the query was admitted by every grant that counted.
  if (!taken.ok) return refused({ outcome: 'refused', reason: 'rate-limited', retryAfterSec: taken.retryAfterSec }, admittingSubject(grants));

  const discovered = discoverAddresses({
    grants,
    considered,
    workspaces: deps.workspaces(),
    world: deps.world(),
    resolveRecipient: (address) => deps.resolveRecipient(address),
  });
  // Answered, it was admitted by the grants that put something in the answer: those covering a
  // listed address, and the read grants, each of which adds what may be read. An answer with
  // nothing in it was admitted by every grant that counted.
  const contributing = [...discovered.covering, ...grants.filter((g) => g.capability !== 'mail')];
  return {
    answer: { outcome: 'answered', addresses: discovered.addresses, reads: readsAllowed(grants, considered) },
    admittedBy: admittingSubject(contributing.length > 0 ? contributing : grants),
  };
}
