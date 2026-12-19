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
 *     sending Tower's, plus what the rule gives the coordinator role (Spec 2402) when the
 *     statement names the sender as the account's coordinator, under the registration this
 *     Tower holds now. A read grant is a
 *     grant: a peer that holds only read grants is answered, with no address.
 * 15. At most {@link QUERIES_PER_PEER_PER_MINUTE} answered queries from one peer a minute:
 *     otherwise `rate-limited`, with the seconds left in that minute.
 *
 * The answer also says which reads the asker may make (`reads`: `machine`, `agents`,
 * `decisions`; Spec 2125 section 3), so it learns that without spending a query on a refusal, and
 * whether it may message this Tower's Machine Manager (`manager`, Issue #2105), through the same
 * matcher and step 13 a message to it meets. The Machine Manager is never among the addresses,
 * which an older asker would refuse whole over it. The answer is trimmed to the 65 536-byte cap
 * and marked `truncated` by its encoder (`encodeDiscoveryAnswer`), which never trims `reads` or
 * `manager`.
 *
 * A query may instead ask for a read (Spec 2125 sections 6 and 7), answered here too, after the
 * same steps 10 to 12:
 *
 * 1. The grant union: a grant of the read's capability (`read` for `machine` and `agents`,
 *    `read-decisions` for `decisions`) among those of check 3; otherwise `no-grant`, with `detail`
 *    naming the capability.
 * 2. The same per-peer limit as discovery, taken before the read is built, so a refusal past
 *    this point (`malformed`, `no-such-agent`, `busy`) counts against it: each page is one query.
 * 3. A `page` cursor this Tower did not make for the asking Tower, made for another read or
 *    `workspace`, or made more than 10 minutes ago, is `malformed`, said in `detail` (`openCursor` in `reads.ts`).
 * 4. A `workspace` that no workspace here answers to is `no-such-agent`, said in `detail`.
 * 5. The read is built from this Tower's projection (`reads.ts`) within 4 seconds, or what is left
 *    of the answer deadline if less; past that, `busy` with `retryAfterSec`, and the build runs on.
 *    A read is never held.
 * 6. The answer is one page of it (`pageRead`): whole entries under the answer cap, and `next`, a
 *    cursor signed with this Tower's key, unless it is the last.
 */

import type Database from 'better-sqlite3';
import {
  PEER_READ_CAPABILITY,
  type PeerDiscoveredAddress,
  type PeerDiscoveredManager,
  type PeerQueryPayload,
  type PeerQueryWhat,
  type PeerReadName,
  type PeerStatement,
  type PeerWireAddress,
  type PeerWireMachineManager,
  type PeerWireRecipient,
} from '@cluesmith/codev-types';
import { isSameWorkspace } from '../utils/workspace-address.js';
import { isWireAddress, readQueryPayload, statementRoles, type ReceiverAnswer } from './contract.js';
import { notCoordinatorDetail } from './coordinator.js';
import { settlesWithin } from './deadline.js';
import {
  admittingSubject,
  countedGrants,
  grantsConsideredFor,
  grantsCounted,
  grantsFor,
  MACHINE_MANAGER_RECIPIENT,
  matchGrant,
  readsAllowed,
  type GrantsConsidered,
  type GrantWorld,
} from './grants.js';
import { buildProjection, openCursor, pageRead, ReadOutOfBound, ReadUnpageable, type CursorPosition, type PeerReadSources, type ReadPageAnswer } from './reads.js';
import { readCursorKey, type PeerGrant, type PeerGrantSubject } from './store.js';
import { isRemoteMessagingOn } from './switch.js';
import type { RecipientLookup } from './receiver.js';

/** The most queries from one peer this Tower answers in a minute, discovery and reads together (contract section 7). */
export const QUERIES_PER_PEER_PER_MINUTE = 10;

/** How long a read may take to build: inside the 5-second answer deadline, with room to answer (Spec 2125). */
export const READ_BUILD_MS = 4_000;

/** The seconds a read refused `busy` asks its asker to wait before asking again. */
export const READ_BUSY_RETRY_AFTER_SEC = 10;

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
  /** Whether the asker may message this Tower's Machine Manager (Issue #2105). */
  manager: PeerDiscoveredManager;
}

/** R's answer to a read it answers: one page, and its JSON as measured against the cap. Encoded by `encodeReadAnswer`. */
export type ReadAnswer = { outcome: 'answered' } & ReadPageAnswer;

/**
 * What a query came to: the answer, or a read that failed to build in time (`failed`, which the
 * receiver does not answer); with which grant subject let it be answered and what it asked, for the
 * record either way.
 */
export type QueryOutcome = QueryResult & {
  /** What it asked, once its payload was read: `addresses`, or the read's name. */
  what: PeerQueryWhat | null;
};

/** A query's outcome before what it asked is added. */
type QueryResult = ({ answer: ReceiverAnswer | DiscoveryAnswer | ReadAnswer } | { failed: unknown }) & {
  /** Set once the asker was found to hold a grant here (step 14), whatever came after. */
  admittedBy: PeerGrantSubject | null;
};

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
      if (recipient.kind === 'machine-manager') continue;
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

/**
 * Whether the grants `considered` let the asker message this Tower's Machine Manager now (Issue
 * #2105), as a message to it meets steps 13 and 14: `no-grant` when no grant admits it (only a
 * `manager` grant can); `no-such-agent` when one does but step 13 finds none (this Tower runs
 * none, or it is off); otherwise `yes`, with whether it has a live terminal. Hold grants count, as
 * for an address: mail they admit is accepted and held for release. `covering` is the grants that
 * admitted it when it is `yes`, else none.
 */
export function discoverManager(input: {
  grants: readonly PeerGrant[];
  considered: GrantsConsidered;
  world: Pick<GrantWorld, 'architectsOf'>;
  resolveRecipient(address: PeerWireMachineManager): RecipientLookup;
}): { reach: PeerDiscoveredManager; covering: PeerGrant[] } {
  const match = matchGrant(input.grants, input.considered, MACHINE_MANAGER_RECIPIENT, input.world);
  if (match === null) return { reach: { reach: 'no', reason: 'no-grant' }, covering: [] };
  const lookup = input.resolveRecipient({ kind: 'machine-manager' });
  if (!lookup.found) return { reach: { reach: 'no', reason: 'no-such-agent' }, covering: [] };
  if (!('live' in lookup)) {
    throw new Error("discovery: step 13 resolved the Machine Manager's address to another recipient");
  }
  return { reach: { reach: 'yes', live: lookup.live }, covering: match.grants };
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
  /** Step 13, as a message meets it: a workspace's agent, or this Tower's Machine Manager. */
  resolveRecipient(address: PeerWireRecipient): RecipientLookup;
  limit: QueryLimit;
  /** What the reads are built from (Spec 2125). */
  reads: PeerReadSources;
  log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void;
}

/** A verified query, as the receiver holds it. */
export interface VerifiedQuery {
  statement: PeerStatement;
  payload: Uint8Array;
  receivedAt: number;
  /** When the answer is due (contract section 5: within 5 seconds of the body), on `now()`'s clock. */
  answerBy: number;
}

/**
 * Steps 10 to 15 for a query, then the answer: discovery's, or a read's (Spec 2125). Nothing is
 * stored. Only a read waits, on its build, and never past its deadline.
 */
export async function answerQuery(deps: DiscoveryDeps, request: VerifiedQuery): Promise<QueryOutcome> {
  const { statement } = request;
  const db = deps.db();
  let what: PeerQueryWhat | null = null;
  const refused = (answer: ReceiverAnswer, admittedBy: PeerGrantSubject | null = null): QueryOutcome => ({ answer, admittedBy, what });

  if (!isRemoteMessagingOn(db)) return refused({ outcome: 'refused', reason: 'remote-off' });
  if (!statement.sameOwner) return refused({ outcome: 'refused', reason: 'no-grant' });

  const read = readQueryPayload(request.payload, request.receivedAt);
  if (!read.ok) return refused({ outcome: 'refused', reason: read.reason });
  const payload = read.payload;
  what = payload.what;

  // Check 3 (Spec 2125), as a message meets it.
  const registration = deps.registration();
  const considered = grantsConsideredFor(statement.fromTowerId, statementRoles(statement), registration);
  const grants = countedGrants(grantsFor(db, considered), considered);
  const context: QueryContext = { deps, request, registration, considered, grants };
  return payload.what === 'addresses'
    ? { ...discover(context, refused), what }
    : { ...(await answerRead(context, { ...payload, what: payload.what }, refused)), what };
}

/** What both kinds of query have once the payload has been read and the grants gathered. */
interface QueryContext {
  deps: DiscoveryDeps;
  request: VerifiedQuery;
  registration: string | null;
  considered: GrantsConsidered;
  /** Every grant that counts for the asker, of any capability. */
  grants: PeerGrant[];
}

type Refuse = (answer: ReceiverAnswer, admittedBy?: PeerGrantSubject | null) => QueryOutcome;

/** Discovery: steps 14 and 15, then the addresses the grants cover and the reads they allow. */
function discover({ deps, request, registration, considered, grants }: QueryContext, refused: Refuse): QueryResult {
  const { statement } = request;
  if (grants.length === 0) {
    const detail = notCoordinatorDetail(deps.db(), statement, registration);
    return refused({ outcome: 'refused', reason: 'no-grant', ...(detail === undefined ? {} : { detail }) });
  }
  const taken = deps.limit.take(statement.fromTowerId, deps.now());
  // Refused here, the query was admitted by every grant that counted.
  if (!taken.ok) return refused({ outcome: 'refused', reason: 'rate-limited', retryAfterSec: taken.retryAfterSec }, admittingSubject(grants));

  const world = deps.world();
  const discovered = discoverAddresses({
    grants,
    considered,
    workspaces: deps.workspaces(),
    world,
    resolveRecipient: (address) => deps.resolveRecipient(address),
  });
  const manager = discoverManager({ grants, considered, world, resolveRecipient: (address) => deps.resolveRecipient(address) });
  // Answered, it was admitted by the grants that put something in the answer: those covering a
  // listed address or a reachable Machine Manager, and the read grants, each of which adds what
  // may be read. An answer with nothing in it was admitted by every grant that counted.
  const contributing = [...discovered.covering, ...manager.covering, ...grants.filter((g) => g.capability !== 'mail')];
  return {
    answer: { outcome: 'answered', addresses: discovered.addresses, reads: readsAllowed(grants, considered), manager: manager.reach },
    admittedBy: admittingSubject(contributing.length > 0 ? contributing : grants),
  };
}

/** A read's payload: what discovery's is not. */
type ReadPayload = PeerQueryPayload & { what: PeerReadName };

/** A read (Spec 2125): the capability, the shared limit, the cursor, the workspace, then the build within its deadline, and one page of it. */
async function answerRead({ deps, request, registration, considered, grants }: QueryContext, payload: ReadPayload, refused: Refuse): Promise<QueryResult> {
  const { statement } = request;
  const capability = PEER_READ_CAPABILITY[payload.what];
  const admitting = grantsCounted(grants, considered, capability);
  if (admitting.length === 0) {
    const detail =
      notCoordinatorDetail(deps.db(), statement, registration) ??
      `No grant here lets ${statement.fromTowerSlug} make the ${payload.what} read: it needs the ${capability} capability`;
    return refused({ outcome: 'refused', reason: 'no-grant', detail });
  }
  const admittedBy = admittingSubject(admitting);
  const taken = deps.limit.take(statement.fromTowerId, deps.now());
  if (!taken.ok) return refused({ outcome: 'refused', reason: 'rate-limited', retryAfterSec: taken.retryAfterSec }, admittedBy);
  // The key signs this page's cursor and reads back the one the query carries; kept in global.db.
  let key: Buffer;
  try {
    key = readCursorKey(deps.db());
  } catch (err) {
    deps.log('ERROR', `Peer: the ${payload.what} read for ${statement.fromTowerSlug} has no cursor key (${failureOf(err)})`);
    return { failed: err, admittedBy };
  }
  let position: CursorPosition | null = null;
  if (payload.page !== undefined) {
    const opened = openCursor(payload.page, {
      read: payload.what,
      workspace: payload.workspace ?? null,
      key,
      now: deps.now(),
      asker: statement.fromTowerId,
    });
    if (!opened.ok) return refused({ outcome: 'refused', reason: 'malformed', detail: opened.detail }, admittedBy);
    position = opened.position;
  }

  let workspacePath: string | null = null;
  if (payload.workspace !== undefined) {
    workspacePath = deps.reads.workspaceNamed(payload.workspace);
    if (workspacePath === null) {
      return refused({ outcome: 'refused', reason: 'no-such-agent', detail: `No workspace here answers to ${payload.workspace}` }, admittedBy);
    }
  }

  // A failure becomes a value, so one that comes after the deadline is logged, not left unhandled.
  const attempt = buildProjection(deps.reads, payload.what, workspacePath).then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const ms = Math.max(0, Math.min(READ_BUILD_MS, request.answerBy - deps.now()));
  const settled = await settlesWithin(attempt, ms);
  if (!settled.settled) {
    void attempt.then((late) => {
      if (!late.ok) deps.log('WARN', `Peer: the ${payload.what} read for ${statement.fromTowerSlug} failed after its deadline (${failureOf(late.error)})`);
    });
    return refused(
      {
        outcome: 'refused',
        reason: 'busy',
        retryAfterSec: READ_BUSY_RETRY_AFTER_SEC,
        detail: `This Tower could not build the ${payload.what} read in time to answer`,
      },
      admittedBy,
    );
  }
  if (!settled.value.ok) {
    deps.log('ERROR', `Peer: the ${payload.what} read for ${statement.fromTowerSlug} could not be built (${failureOf(settled.value.error)})`);
    return { failed: settled.value.error, admittedBy };
  }

  let answer: ReadPageAnswer;
  try {
    answer = pageRead(settled.value.result, { workspace: payload.workspace ?? null, position, key, now: deps.now(), asker: statement.fromTowerId });
  } catch (err) {
    deps.log('ERROR', `Peer: a page of the ${payload.what} read for ${statement.fromTowerSlug} could not be made (${failureOf(err)})`);
    return { failed: err, admittedBy };
  }
  return { answer: { outcome: 'answered', ...answer }, admittedBy };
}

/**
 * A failed read as a log line may name it: its class only, since a message could quote a value;
 * for a value outside its bound, also the field's path, which quotes none.
 */
function failureOf(err: unknown): string {
  if (err instanceof ReadOutOfBound) return `a value outside its bound at ${err.field}`;
  if (err instanceof ReadUnpageable) return err.message;
  return err instanceof Error ? err.constructor.name : typeof err;
}
