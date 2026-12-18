/**
 * The receiving Tower's half of a relayed request (Spec 1967, contract section 5, steps 9 to
 * 16): what it does with a request the entry point verified (steps 1 to 8, in
 * `lib/tunnel-client.ts`). From there the statement is used up, whatever the outcome.
 *
 *  9. Accepted once: a second arrival is told the first message's current state.
 * 10. The switch.   11. The same owner.   12. The payload's rules.
 * 13. The recipient, its workspace running or not. 14. A grant (hold wins).   15. This Tower's limits.
 * 16. Persist, then one gate attempt as a local send makes, answered within the deadline.
 *
 * The recipient may be this Tower's Machine Manager (Issue #2105): found unless the Tower runs
 * none or it is off, admitted only by a `manager` grant, and its mail is machine scope. While it
 * is not running its mail is held, and the answer's `detail` says why, as a local send is told.
 *
 * The deadline is the contract's: R answers within 5 seconds of receiving the body and never
 * makes C wait past it. An attempt that has not finished by then is answered with the
 * message's state at that moment (`held`, `busy` while it waits or writes) and runs on.
 *
 * Mailbox first (Spec 1313): the message is stored, with its accepted-once row, in one
 * transaction before any wait, so a missed deadline answers `held` and never loses mail. It
 * never writes a terminal: delivery is the mailbox's, through the render gate under the
 * per-agent then per-terminal locks. A body is never logged or recorded.
 *
 * A query (discovery, Decision 6, or a read, Spec 2125) is handed to `discovery.ts`, which stores
 * nothing. A read is built within the same deadline, and is never held: one not built in time is
 * refused `busy`.
 *
 * Spec 2125, check 3: the grants considered for a request are the sending Tower's, plus the
 * account's coordinator role's when the request's own verified statement names the sender as the
 * coordinator, and then what the rule gives the role under the registration this Tower holds now
 * (Spec 2402: the role grants stored under it, the yes bundle unstored, or none). Every
 * verified same-owner statement naming the role is also an observation of who holds it
 * (`coordinator.ts`), taken before the switch is read so the record stays current while it is
 * off; what is remembered there words a refusal and never decides one.
 *
 * Also here: whether held remote mail may still be delivered, asked at the delivery instant
 * and when the switch or a grant changes ({@link remoteMailAllowed}, {@link withdrawRemoteMail}).
 * A row that arrived from the coordinator records the roles its statement vouched for, and what the
 * rule gives the role still covers it whoever holds the role at delivery, as nothing can vouch for
 * that then.
 */

import type Database from 'better-sqlite3';
import { PEER_COORDINATOR_ROLE, type AgentAddress, type PeerStatement, type PeerWireRecipient, type PeerWireSender } from '@cluesmith/codev-types';
import { formatAddress, MACHINE_MANAGER_ADDRESS, tryFormatAddress } from '@cluesmith/codev-sdk/address';
import type { PeerRequestHandler, VerifiedPeerRequest } from '../lib/tunnel-client.js';
import { enqueueRemote, holdForRelease, listHeldRemote, readRemoteSender, type MailScope } from '../db/mailbox.js';
import type { DbMailbox } from '../db/types.js';
import { formatRemoteMessage, normalizeRemoteFrameBody, remoteReplyRoute, type RemoteOrigin } from '../utils/message-format.js';
import {
  encodeDiscoveryAnswer,
  encodeReadAnswer,
  encodeReceiverAnswer,
  readMessagePayload,
  statementRoles,
  type EncodedAnswer,
  type ReceiverAnswer,
} from './contract.js';
import { describeCoordinatorChange, notCoordinatorDetail, observeCoordinator } from './coordinator.js';
import { settlesWithin } from './deadline.js';
import { answerQuery, QueryLimit, type DiscoveryAnswer, type DiscoveryWorkspace, type ReadAnswer } from './discovery.js';
import {
  admittingSubject,
  grantsConsideredFor,
  grantsFor,
  MACHINE_MANAGER_RECIPIENT,
  matchGrant,
  type GrantRecipient,
  type GrantWorld,
  type MachineManagerGrantRecipient,
  type WorkspaceGrantRecipient,
} from './grants.js';
import type { PeerReadSources } from './reads.js';
import { recordInbound, recordUnanswered, type InboundFacts } from './records.js';
import { countUndeliveredAccepted, currentAnswer, duplicateAnswer, getAccepted, type PeerAcceptedRow } from './store.js';
import { isRemoteMessagingOn } from './switch.js';

/** Where an arriving message's address points on this Tower (step 13). */
export type RecipientLookup = WorkspaceRecipientFound | MachineManagerFound | RecipientNotFound;

/** An agent of one of this Tower's workspaces. */
export interface WorkspaceRecipientFound {
  found: true;
  recipient: WorkspaceGrantRecipient;
  /** Whether its workspace is running now; mail for an agent of one that is not is held (#2034). */
  workspaceRunning: boolean;
}

/**
 * This Tower's Machine Manager (Issue #2105): it runs one, and it is not off. Found whether or not
 * it is running; mail to one that is not is held until it can take it.
 */
export interface MachineManagerFound {
  found: true;
  recipient: MachineManagerGrantRecipient;
  /** Whether it has a live terminal now. */
  live: boolean;
  /**
   * Why it cannot take mail now, in words for a person (`machineManagerHoldNote`), read when it is
   * asked; `null` while it is running.
   */
  holdNote(): string | null;
}

/**
 * `no-such-agent`: nothing answers to it, or the Machine Manager is absent or off (said in
 * `detail`, in the local send's words); `not-addressable`: a shell, which is never a recipient.
 */
export interface RecipientNotFound {
  found: false;
  reason: 'no-such-agent' | 'not-addressable';
  detail?: string;
}

/** Is this lookup the Machine Manager found? */
export function isMachineManagerFound(lookup: RecipientLookup): lookup is MachineManagerFound {
  return lookup.found && lookup.recipient.kind === 'machine-manager';
}

/** This Tower's limits on mail from one peer (contract section 7; `peer.limits` in the config). */
export interface ReceiverLimits {
  acceptedPerPeerPerMinute: number;
  undeliveredPerPeer: number;
}

export type ReceiverLogLevel = 'INFO' | 'WARN' | 'ERROR';

/** What the receiver reads and calls; the live Tower's in `servers/tower-tunnel.ts`. */
export interface ReceiverDeps {
  db(): Database.Database;
  now(): number;
  world(): GrantWorld;
  /**
   * The registration this Tower holds now (`listingScope`: the cloud's server URL and its Tower id),
   * read per request; `null` when it has none. Role grants count only under it (Spec 2125).
   */
  registration(): string | null;
  /** Throws when the configured limits are invalid, which fails the request rather than guessing. */
  limits(): ReceiverLimits;
  /** Step 13: a workspace's agent by its address, or this Tower's Machine Manager (Issue #2105). */
  resolveRecipient(address: PeerWireRecipient): RecipientLookup;
  /** This Tower's workspaces and the agents discovery may list (plan phase 10). */
  discoverable(): readonly DiscoveryWorkspace[];
  /** What the reads are built from (Spec 2125): the local machine reads, as the `/api/machine*` routes make them. */
  reads: PeerReadSources;
  /**
   * One gate attempt for the agent, as a local send makes, if its turn on the per-agent
   * serializer comes within `ms`. Not started: the row stays held for the backstop.
   */
  deliverWithin(workspacePath: MailScope, toAgent: string, ms: number): Promise<{ started: boolean }>;
  /** A held row appeared: refresh what shows held mail. */
  onHeldChanged(): void;
  log(level: ReceiverLogLevel, message: string): void;
}

const MINUTE_MS = 60_000;

/** The receiver as the entry point's handler. Its query limit lasts as long as it does. */
export function createReceiver(deps: ReceiverDeps): PeerRequestHandler {
  const queryLimit = new QueryLimit();
  return (request) => receive(deps, queryLimit, request);
}

/** What the receiver answers: a message's answer, a refusal of a query, discovery's answer, or a read's page. */
type Answer = ReceiverAnswer | DiscoveryAnswer | ReadAnswer;

function encodeAnswer(answer: Answer): EncodedAnswer {
  if ('page' in answer) return encodeReadAnswer(answer.page, answer.json);
  if ('addresses' in answer) return encodeDiscoveryAnswer(answer.addresses, answer.reads, answer.manager);
  return encodeReceiverAnswer(answer);
}

/** What the record and the log may say of a request: never its body. */
interface Known {
  facts: InboundFacts;
  /** For the log: the sending Tower and the message id, which are not secret. */
  label: string;
}

async function receive(deps: ReceiverDeps, queryLimit: QueryLimit, request: VerifiedPeerRequest): Promise<EncodedAnswer> {
  const { statement } = request;
  const known: Known = {
    facts: {
      at: request.receivedAt,
      kind: statement.kind,
      peerTowerId: statement.fromTowerId,
      peerSlug: statement.fromTowerSlug,
      messageId: statement.requestId,
      fromAddress: null,
      toAddress: null,
      payloadSize: request.payload.length,
      admittedBy: null,
      queryWhat: null,
      answerSize: null,
    },
    label: `${statement.kind} ${statement.requestId} from ${statement.fromTowerSlug}`,
  };
  // Read once, so the observation, check 3 and a refusal's wording all see one registration.
  const registration = deps.registration();
  observeStatement(deps, known, statement, registration);
  let answer: Answer;
  let encoded: EncodedAnswer;
  try {
    if (statement.kind === 'query') {
      const queried = await answerQuery(
        {
          db: deps.db,
          now: deps.now,
          world: deps.world,
          registration: () => registration,
          workspaces: deps.discoverable,
          resolveRecipient: deps.resolveRecipient,
          limit: queryLimit,
          reads: deps.reads,
          log: deps.log,
        },
        request,
      );
      known.facts.admittedBy = queried.admittedBy;
      known.facts.queryWhat = queried.what;
      if ('failed' in queried) throw queried.failed;
      answer = queried.answer;
    } else {
      answer = await decide(deps, request, known, registration);
    }
    encoded = encodeAnswer(answer);
  } catch (err) {
    // The tunnel client resets the stream, and the cloud tells the sender `no-answer`; the
    // sender holds the message and retries, and step 9 answers the retry if it was stored.
    deps.log('ERROR', `Peer: ${known.label} failed (${errorKind(err)}); not answered`);
    guarded(deps, known, () => recordUnanswered(deps.db(), known.facts));
    throw err;
  }
  // Every query's answer size, refusals included, never its content (Spec 2125 section 8). A
  // counted rate-limited row has none: it stands for many answers.
  if (statement.kind === 'query') known.facts.answerSize = encoded.body.length;
  guarded(deps, known, () => recordInbound(deps.db(), known.facts, answer));
  deps.log('INFO', `Peer: ${known.label}${known.facts.toAddress ? ` → ${known.facts.toAddress}` : ''}: ${describe(answer)}`);
  return encoded;
}

/**
 * A verified same-owner statement naming the role is a sighting of who holds it (Spec 2125
 * section 2), timed by its `issuedAt`. Taken whatever the switch says; never changes the answer.
 */
function observeStatement(deps: ReceiverDeps, known: Known, statement: PeerStatement, registration: string | null): void {
  if (registration === null || !statement.sameOwner || !statementRoles(statement).includes(PEER_COORDINATOR_ROLE)) return;
  guarded(deps, known, () => {
    const outcome = observeCoordinator(
      deps.db(),
      { holder: { towerId: statement.fromTowerId, slug: statement.fromTowerSlug }, at: statement.issuedAt, source: 'statement' },
      registration,
    );
    if (outcome.kind === 'changed') deps.log('INFO', `Peer: ${describeCoordinatorChange(outcome)}`);
  });
}

/** Steps 9 to 16. Everything up to the persist is synchronous, so two arrivals never interleave there. */
async function decide(deps: ReceiverDeps, request: VerifiedPeerRequest, known: Known, registration: string | null): Promise<ReceiverAnswer> {
  const { statement } = request;
  const db = deps.db();
  const peer = statement.fromTowerId;

  // 9. Accepted once. A row past its 30-day lifetime is one the prune has yet to remove: a
  // message that old is refused as expired at step 12, whether or not the prune has run.
  const accepted = getAccepted(db, peer, statement.requestId);
  if (accepted !== null && accepted.expiresAt > request.receivedAt) return answerForArrival(accepted, statement);

  // 10, 11.
  if (!isRemoteMessagingOn(db)) return { outcome: 'refused', reason: 'remote-off' };
  if (!statement.sameOwner) return { outcome: 'refused', reason: 'no-grant' };

  // 12. A `sentAt` ahead of this clock is recorded as `clock-skew`, which the clock surface reads.
  const read = readMessagePayload(request.payload, request.receivedAt);
  if (!read.ok) return { outcome: 'refused', reason: read.reason, ...(read.detail === undefined ? {} : { detail: read.detail }) };
  const payload = read.payload;
  known.facts.fromAddress = remoteAddressText(statement.fromTowerSlug, payload.from);
  known.facts.toAddress = formatAddress(payload.to as AgentAddress);

  // 13, 14. The Machine Manager absent or off is `no-such-agent`, said in the local send's words:
  // mail is never held where nothing will deliver it.
  const lookup = deps.resolveRecipient(payload.to);
  if (!lookup.found) return { outcome: 'refused', reason: lookup.reason, ...(lookup.detail === undefined ? {} : { detail: lookup.detail }) };
  const { recipient } = lookup;
  const scope = mailScopeOf(recipient);
  // Spec 2125, check 3: the sending Tower's grants, and the role's when this statement names it.
  const considered = grantsConsideredFor(peer, statementRoles(statement), registration);
  const match = matchGrant(grantsFor(db, considered), considered, recipient, deps.world());
  if (match === null) {
    const detail = notCoordinatorDetail(db, statement, registration);
    return { outcome: 'refused', reason: 'no-grant', ...(detail === undefined ? {} : { detail }) };
  }
  known.facts.admittedBy = admittingSubject(match.grants);

  // 15.
  const limits = deps.limits();
  const now = deps.now();
  const minuteStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  if (acceptedSince(db, peer, minuteStart) >= limits.acceptedPerPeerPerMinute) {
    return { outcome: 'refused', reason: 'rate-limited', retryAfterSec: Math.max(1, Math.ceil((minuteStart + MINUTE_MS - now) / 1000)) };
  }
  if (countUndeliveredAccepted(db, peer) >= limits.undeliveredPerPeer) {
    return { outcome: 'refused', reason: 'rate-limited' };
  }

  // 16. Persist: the accepted-once row first, then the mailbox row, in one transaction.
  const body = normalizeRemoteFrameBody(payload.body);
  const origin: RemoteOrigin = { towerSlug: statement.fromTowerSlug, sender: payload.from };
  const releaseHold = match.mode === 'hold';
  const stored = enqueueRemote(
    db,
    {
      workspacePath: scope.workspacePath,
      toAgent: scope.toAgent,
      body,
      // The Machine Manager may write to every sender it can get mail from (an architect or a
      // Machine Manager), so it replies by the sender's address, as an architect does.
      formattedMessage: formatRemoteMessage(origin, scope.toAgent, remoteReplyRoute(origin, recipient.kind === 'architect' || recipient.kind === 'machine-manager'), body),
      reason: null,
      releaseHold,
      remote: {
        // The roles the statement vouched for, kept so held mail is re-checked as it arrived.
        sender: { towerId: peer, towerSlug: statement.fromTowerSlug, address: payload.from, ...vouchedRoles(statement, registration) },
        messageId: statement.requestId,
        ownerEmail: statement.fromOwnerEmail,
        payloadSha256: statement.payloadSha256,
        sentAt: payload.sentAt,
      },
    },
    now,
  );
  // Another arrival of this message committed between step 9 and here.
  if (!stored.accepted) return answerForArrival(stored.existing, statement);
  deps.onHeldChanged();
  if (releaseHold) return { outcome: 'held', reason: 'held-for-release' };

  // One gate attempt, if the agent's turn comes within what is left of the deadline. The
  // answer is that attempt's outcome if it finishes by the deadline. If not (it is still
  // writing, or its turn never came), the answer is the message's state at the deadline and the
  // attempt runs on. One that fails leaves the row held, as a local send's does.
  const msLeft = Math.max(0, request.answerBy - deps.now());
  const attempt = deps.deliverWithin(scope.workspacePath, scope.toAgent, msLeft).then(
    (outcome) => {
      if (!outcome.started) deps.log('INFO', `Peer: ${known.label}: the agent was busy past the deadline; held for the backstop`);
    },
    (err: unknown) => {
      deps.log('ERROR', `Peer: ${known.label}: the delivery attempt failed (${errorKind(err)}); the message stays held`);
    },
  );
  if (!(await settlesWithin(attempt, msLeft)).settled) {
    deps.log('INFO', `Peer: ${known.label}: the delivery was still running at the deadline; answered with its state then`);
  }
  const current = getAccepted(db, peer, statement.requestId);
  if (current === null) throw new Error('receiver: an accepted message has no accepted-once row');
  const answer = currentAnswer(current);
  if (answer.outcome !== 'held' || answer.reason === 'held-for-release') return answer;
  if (isMachineManagerFound(lookup)) {
    // Why the Machine Manager cannot take mail now (not ready, starting, stopped, failed), as a
    // local send to it is told; nothing beside the gate's reason while it is running.
    const note = lookup.holdNote();
    return note === null ? answer : { ...answer, detail: note };
  }
  if (answer.reason === 'no-live-pty' && !lookup.workspaceRunning && payload.to.kind !== 'machine-manager') {
    return { ...answer, detail: workspaceNotRunning(payload.to.workspace) };
  }
  return answer;
}

/** Where a recipient's mail is addressed: its workspace and its name, or machine scope and `manager` (Spec 2041). */
function mailScopeOf(recipient: GrantRecipient): { workspacePath: MailScope; toAgent: string } {
  return recipient.kind === 'machine-manager'
    ? { workspacePath: null, toAgent: MACHINE_MANAGER_ADDRESS }
    : { workspacePath: recipient.workspacePath, toAgent: recipient.name };
}

/** A held answer's `detail` when the recipient's workspace is not running: not a busy prompt (#2034). */
function workspaceNotRunning(workspace: string): string {
  return `The workspace ${workspace} is not running here. The message is delivered once it starts and the recipient's prompt is clear.`;
}

/** A second arrival (step 9): its current state, or `mismatch` for a different payload. */
function answerForArrival(accepted: PeerAcceptedRow, statement: PeerStatement): ReceiverAnswer {
  if (accepted.payloadSha256 !== statement.payloadSha256) return { outcome: 'refused', reason: 'mismatch' };
  return duplicateAnswer(accepted);
}

/** Messages from `peer` accepted here since `since` (the per-minute limit's count). */
function acceptedSince(db: Database.Database, peer: string, since: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM peer_accepted WHERE peer_tower_id = ? AND accepted_at >= ?')
    .get(peer, since) as { n: number };
  return row.n;
}

/**
 * The sender as the recipient writes it, `afx://<tower>/<address>` (the Machine Manager's is
 * `afx://<tower>/manager`), or null when it has none.
 */
function remoteAddressText(towerSlug: string, sender: PeerWireSender | null): string | null {
  if (sender === null || (sender.kind !== 'machine-manager' && sender.workspace === undefined)) return null;
  const formatted = tryFormatAddress({ ...(sender as AgentAddress), tower: towerSlug });
  return formatted.ok ? formatted.text : null;
}

function describe(answer: Answer): string {
  if ('page' in answer) return `answered, the ${answer.page.read} read`;
  if (answer.outcome === 'answered') {
    const reads = answer.reads.length === 0 ? '' : `, may read ${answer.reads.join(', ')}`;
    return `answered, ${answer.addresses.length} address${answer.addresses.length === 1 ? '' : 'es'}${reads}`;
  }
  const parts: string[] = [answer.outcome];
  if ('reason' in answer) parts.push(answer.reason);
  if ('duplicate' in answer && answer.duplicate) parts.push('duplicate');
  return parts.join(', ');
}

/** A record write never changes the answer: its failure is logged by class. */
function guarded(deps: ReceiverDeps, known: Known, write: () => void): void {
  try {
    write();
  } catch (err) {
    deps.log('WARN', `Peer: ${known.label} not recorded (${errorKind(err)})`);
  }
}

/** An error as a log line may name it: its class only, since a message could quote a value. */
function errorKind(err: unknown): string {
  return err instanceof Error ? err.constructor.name : typeof err;
}

// ===========================================================================
// Permission over held remote mail
// ===========================================================================

/**
 * The roles a remote row keeps (Spec 2125): those the statement vouched for, with the registration
 * this Tower held when it did. None without a registration, under which no role grant counts.
 */
function vouchedRoles(statement: PeerStatement, registration: string | null): { roles?: string[]; registration?: string } {
  const roles = statementRoles(statement);
  return registration === null || roles.length === 0 ? {} : { roles, registration };
}

/** The roles a stored row's sender counts as holding under `registration`: none under another one. */
function rolesUnder(mail: Pick<DbMailbox, 'remote_sender'>, registration: string | null): string[] {
  const sender = readRemoteSender(mail);
  return sender?.registration !== undefined && sender.registration === registration ? (sender.roles ?? []) : [];
}

/**
 * May this remote row be delivered now? Yes if its owner released it: what the owner does with
 * a message already in the mailbox is their own decision, which the switch and the grants do
 * not take back (spec 1940, Withdrawal). Otherwise only while the switch is on and a grant
 * covers its recipient in `deliver` mode: hold wins, so a covering hold grant makes the answer
 * no. The grants considered are its sending Tower's, plus the role's under `registration` (the
 * one Tower holds now) when the row arrived from the account's coordinator (the roles it
 * recorded, Spec 2125, under the registration it recorded them under); the sender need not hold
 * the role now, but this Tower must hold that registration still. The recipient's kind is read from
 * the world: a name among the workspace's architects is an architect; anything else is a
 * builder, which only an `all` grant covers, and that is also the answer for an architect since
 * removed. A machine-scope row is the Machine Manager's, which only a `manager` grant covers
 * (Issue #2105).
 */
export function remoteMailAllowed(
  db: Database.Database,
  world: GrantWorld,
  registration: string | null,
  mail: Pick<DbMailbox, 'workspace_path' | 'to_agent' | 'remote_tower_id' | 'remote_sender' | 'released_at'>,
): boolean {
  if (mail.remote_tower_id === null) throw new Error('receiver: a local row has no remote permission to check');
  if (mail.released_at !== null) return true;
  if (!isRemoteMessagingOn(db)) return false;
  // Machine scope is the Machine Manager's mail (the mailbox's CHECK), which only a `manager`
  // grant covers (Issue #2105).
  const recipient: GrantRecipient =
    mail.workspace_path === null
      ? MACHINE_MANAGER_RECIPIENT
      : {
          workspacePath: mail.workspace_path,
          kind: world.architectsOf(mail.workspace_path).includes(mail.to_agent) ? 'architect' : 'builder',
          name: mail.to_agent,
        };
  const considered = grantsConsideredFor(mail.remote_tower_id, rolesUnder(mail, registration), registration);
  const match = matchGrant(grantsFor(db, considered), considered, recipient, world);
  return match !== null && match.mode === 'deliver';
}

/**
 * Withdrawal (eager, by the architect's ruling): move every held remote row that may no longer
 * be delivered to held for release, one peer's when `peerTowerId` is given. Called in the
 * transaction that turns the switch off or changes a grant. Turning the switch on again
 * releases nothing: a human releases mail held for release. A row the owner released is never
 * moved back ({@link remoteMailAllowed}). `registration` is the one Tower holds now, which role
 * grants count under. A change to the role's grants concerns every peer's rows, since whichever
 * Tower held the role when a message arrived, they cover it. Returns how many rows moved.
 */
export function withdrawRemoteMail(
  db: Database.Database,
  world: GrantWorld,
  registration: string | null,
  now: number,
  peerTowerId?: string,
): number {
  let moved = 0;
  for (const row of listHeldRemote(db, peerTowerId)) {
    if (!remoteMailAllowed(db, world, registration, row) && holdForRelease(db, row.id, now)) moved++;
  }
  return moved;
}
