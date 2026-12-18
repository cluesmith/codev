/**
 * The `--json` outputs of `afx send`, `afx peer list`, `afx peer show` and `afx inbox` (Issue #2263),
 * and every reason code they carry, in one place.
 *
 * They are a contract for programs, so a caller never reads the lines printed for people. Each
 * command prints exactly one JSON object on stdout and nothing else there; notices go to stderr. A
 * command that cannot answer (Tower is not running, or is older than the command and lacks a route it
 * needs) prints an {@link AfxJsonError} instead and exits non-zero, so a caller never parses half an
 * answer. A value Tower cannot determine is `null` or `"unknown"`, never a guess. Field names and
 * codes here are not renamed or removed: `afx-json-2263.test.ts` fails when one is.
 *
 * Times are epoch milliseconds, as the routes these outputs are read from give them.
 */

import type { HeldMailReason, PeerCoordinatorResponse, PeerGrantView, PeerListedTowerView, PeerMarkView, PeerOutboxStateName, PeerQueuePause, PeerShownAddress, PeerTowersResponse } from './api.js';
import { REMOTE_HELD_ON_FAULT_ERROR, type RemoteHeldWhere, type RemoteRefuser } from './messaging.js';
import type { PeerReadName } from './peer-wire.js';

/** What a command prints, with a non-zero exit, when it cannot answer at all. */
export interface AfxJsonError {
  /** For a person; not a code. */
  error: string;
}

// ---------------------------------------------------------------------------
// Reason codes: the codes Tower already uses, listed once.
// ---------------------------------------------------------------------------

/**
 * Tower's codes for a send it would not take (`POST /api/send`'s `error`), and the SDK's own
 * `REQUEST_TOO_LARGE` for one it would not send. `REMOTE_REFUSED` is a send to another Tower that was
 * refused; its reason is then one of {@link REMOTE_REASON_CODES}, and `remote.refusedBy` says whose.
 */
export const SEND_REFUSAL_CODES = [
  'MALFORMED_ADDRESS',
  'INVALID_PARAMS',
  'NOT_FOUND',
  'AMBIGUOUS',
  'REFUSED',
  'LOCAL_ADDRESS_ONLY',
  'MESSAGE_TOO_LARGE',
  'REQUEST_TOO_LARGE',
  'TERMINAL_NOT_WRITABLE',
  'DIALOG_SHOWING',
  'NO_INPUT_BOX',
  'STOPPED_IMPORTED',
  'REMOTE_REFUSED',
] as const;
export type SendRefusalCode = (typeof SEND_REFUSAL_CODES)[number];

/**
 * A send to another Tower that is stored and held on this Tower, but could not be sent now: its
 * outbox has stopped or failed (`POST /api/send`'s `REMOTE_HELD_ON_FAULT`). It is sent once the
 * fault clears; sending it again would deliver it twice.
 */
export const REMOTE_HELD_ON_FAULT_CODE = REMOTE_HELD_ON_FAULT_ERROR;

/**
 * Why a delivery is `unverified`: the header never appeared (`no-echo`), input raced the write
 * (`input-raced`), the write was not serialized (`submit-wait-ceiling-expired`), or the message was
 * not seen to leave the recipient's input line after its Enter (`not-submitted`, Issue #2427).
 */
export const UNVERIFIED_CAUSES = ['no-echo', 'input-raced', 'submit-wait-ceiling-expired', 'not-submitted'] as const;
export type UnverifiedCause = (typeof UNVERIFIED_CAUSES)[number];

/**
 * This Tower's own checks before a send to another Tower, in the contract's order (section 4): the
 * first that applies refuses it, and no call is made.
 */
export const PEER_SENDER_CHECKS = [
  'address',
  'remote-off',
  'not-connected',
  'not-registered',
  'no-relay',
  'option-not-allowed',
  'too-large',
  'unknown-tower',
  'builder-rule',
  'rate-limited',
] as const;
export type PeerSenderCheck = (typeof PEER_SENDER_CHECKS)[number];

/**
 * The reason a send or a query to another Tower was refused or waits: this Tower's own checks and
 * stops, Codev Cloud's refusals, the receiving Tower's, and why the cloud could not reach it. Which
 * party gave it is `refusedBy` (`this-tower`, `cloud`, `peer`) beside it.
 */
export const REMOTE_REASON_CODES = [
  ...PEER_SENDER_CHECKS,
  // This Tower, beyond its checks: an unreadable body, a registration that changed mid-call, an
  // answer that did not fit, a cloud that did not answer.
  'malformed',
  'registration-changed',
  'invalid-answer',
  'cloud-unreachable',
  // The receiving Tower (contract section 6).
  'no-grant',
  'no-such-agent',
  'not-addressable',
  'expired',
  'clock-skew',
  'unsupported-version',
  'mismatch',
  'dismissed',
  'busy',
  // The receiving Tower, as this Tower reads its answer (Issue #2105): too old to carry the
  // Machine Manager's address.
  'peer-too-old',
  // Codev Cloud.
  'unauthenticated',
  'peer-unsupported',
  // Codev Cloud could not reach the receiving Tower.
  'cloud-error',
  'tower-error',
  'tower-offline',
  'no-answer',
  // Waiting on this Tower for a peer: before its first try, and after an answer that did not verify.
  'queued',
  'not-verified',
] as const;
export type RemoteReasonCode = (typeof REMOTE_REASON_CODES)[number];

/**
 * Every reason a `--json` output carries: a hold on this Tower ({@link HeldMailReason}), a refused
 * send, an unverified delivery, and a send or query to another Tower. Tower passes a code it adds
 * later through unchanged, so the type admits any string beside the listed ones.
 */
export type AfxReasonCode =
  | HeldMailReason
  | SendRefusalCode
  | typeof REMOTE_HELD_ON_FAULT_CODE
  | UnverifiedCause
  | RemoteReasonCode
  | (string & {});

// ---------------------------------------------------------------------------
// afx send --json
// ---------------------------------------------------------------------------

/**
 * What became of one message:
 * - `delivered`: written to the recipient, and seen there;
 * - `scheduled`: stored for delivery after `--delay`;
 * - `held`: stored, and delivered when it can be (`reason` says why it waits). Never resend it;
 * - `unverified`: written, but not confirmed clean (`reason` says why). Recorded as delivered; never resend it;
 * - `refused`: Tower would not take it (`reason` is its code). Nothing was stored, unless `messageId` is set;
 * - `unknown`: Tower gave no answer this command could read (a timeout, a refused connection, an
 *   error with no code). Whether it is stored is not known: look in `afx inbox` before sending again.
 */
export const SEND_JSON_OUTCOMES = ['delivered', 'scheduled', 'held', 'unverified', 'refused', 'unknown'] as const;
export type SendJsonOutcome = (typeof SEND_JSON_OUTCOMES)[number];

/** For a message to another Tower: what is known of its far end. Each field is `null` when it is not. */
export interface SendJsonRemote {
  /** The receiving Tower's current name. */
  tower: string | null;
  /** A held message: where it waits, on the receiving Tower (`recipient`) or on this one (`this-tower`). */
  heldWhere: RemoteHeldWhere | null;
  /** Held on this Tower: how many messages for that Tower wait ahead of it. */
  ahead: number | null;
  /** The receiving Tower had taken this message before, and its first answer was lost. */
  duplicate: boolean | null;
  /** A refusal: who refused it. */
  refusedBy: RemoteRefuser | null;
  /** A refusal for a limit: seconds until a send may be tried again. */
  retryAfterSec: number | null;
}

/** One message's outcome: what `afx send --json` prints, and each entry of `--all`'s `results`. */
export interface SendJsonResult {
  /** The recipient as addressed. */
  to: string;
  /** The recipient as Tower resolved it; `null` when Tower did not say. */
  resolvedTo: string | null;
  outcome: SendJsonOutcome;
  /** With `held`, `unverified` and `refused`: the code. `null` otherwise, and when Tower gave none. */
  reason: AfxReasonCode | null;
  /** With a `busy` hold: the render gate's code for what it saw (`user-text`, `tower-frame`, `no-composer-marker`, `dialog:account`, …). */
  detail: string | null;
  /** The message's id, which `afx inbox show` takes; `null` when nothing was stored, or Tower did not say. */
  messageId: string | null;
  /** For a recipient on another Tower; `null` for one on this Tower. */
  remote: SendJsonRemote | null;
}

/** `afx send --all --json`: one entry per builder, in the order sent. */
export interface SendAllJson {
  results: SendJsonResult[];
}

// ---------------------------------------------------------------------------
// afx peer list --json, afx peer show --json
// ---------------------------------------------------------------------------

/** Whether this Tower can message another Tower's architects: `yes`, `no`, or `unknown`. */
export const PEER_REACH_ANSWERS = ['yes', 'no', 'unknown'] as const;
export type PeerReachAnswer = (typeof PEER_REACH_ANSWERS)[number];

/**
 * Can this Tower reach that Tower's architects? With `no`, why, and whose state or answer it is; with
 * `unknown`, why when that is known (an offline Tower, a cloud that did not answer). This is the
 * Tower's answer: a builder is still refused by the builder rule, whatever it says.
 *
 * In `afx peer list`, `not-connected` and `not-registered` are read from the listing's last refresh
 * (`listing.problem`), where the sender reads its registration at the moment of sending, so the two
 * can differ for as long as that listing is stale.
 */
export interface PeerArchitectsReach {
  reach: PeerReachAnswer;
  reason: RemoteReasonCode | (string & {}) | null;
  by: RemoteRefuser | null;
}

/** One Tower in `afx peer list --json`: as Tower lists it, with `architects`. Fields an older Tower leaves out are `null`. */
export interface PeerListTowerJson extends Omit<PeerListedTowerView, 'mayRead' | 'coordinator' | 'asCoordinator' | 'marks'> {
  mayRead: PeerGrantView[] | null;
  coordinator: boolean | null;
  asCoordinator: string | null;
  marks: PeerMarkView[] | null;
  /**
   * `no` when this Tower's own state refuses every send (its switch, its Codev Cloud registration, a
   * cloud with no relay), or that Tower's switch is listed off; otherwise `unknown`, since that
   * Tower's grants are known only by asking it (`afx peer show`). Never `yes`.
   */
  architects: PeerArchitectsReach;
}

/**
 * `afx peer list --json`: this Tower's switch (`remoteMessaging`), its listing of your other Towers,
 * and each Tower with what it may message and read here, its grants with their scope, and `architects`.
 */
export interface PeerListJson extends Omit<PeerTowersResponse, 'towers' | 'clockSkewSince' | 'coordinator'> {
  towers: PeerListTowerJson[];
  clockSkewSince: number | null;
  /** The account's coordinator here (Spec 2402); `null` from a Tower older than it. */
  coordinator: PeerCoordinatorResponse | null;
}

/** An address `afx peer show --json` lists, and whether it names an architect. */
export interface PeerShowAddressJson extends PeerShownAddress {
  architect: boolean;
}

/**
 * `afx peer show <tower> --json`: what that Tower answered, or its refusal. A refusal exits 1, as
 * without `--json`. With a refusal, `answered` is false and the answer's fields are `null`.
 */
export interface PeerShowJson {
  /** The Tower as asked. */
  asked: string;
  /** Its id; `null` when the query was refused before it resolved. */
  towerId: string | null;
  /** Its current name; `null` when it is not known. */
  tower: string | null;
  answered: boolean;
  addresses: PeerShowAddressJson[] | null;
  /** That Tower trimmed its answer to fit: some addresses are not listed. */
  truncated: boolean | null;
  /** What this Tower may read there; `null` when that Tower did not say. */
  reads: PeerReadName[] | null;
  /**
   * `yes` when an address it answered names an architect; `no` (`no-grant`, by the `peer`) when none
   * does and the list is whole; `unknown` when none does in a trimmed list. A refusal is `no` with its
   * reason, or `unknown` with it when it may pass (an offline Tower, a limit, no answer).
   */
  architects: PeerArchitectsReach;
  /**
   * Whether this Tower may message that Tower's Machine Manager (Issue #2105): `yes`; `no` with
   * `no-grant` or `no-such-agent` (by the `peer`), or `peer-too-old` when its answer did not say,
   * which a Tower too old to carry the Machine Manager's address is. A refusal carries what
   * `architects` carries for it. `null` from a Tower older than this field.
   */
  manager: PeerArchitectsReach | null;
  /** With a refusal for a limit: seconds until it may be asked again. */
  retryAfterSec: number | null;
}

// ---------------------------------------------------------------------------
// afx inbox --json
// ---------------------------------------------------------------------------

/** A held message on this Tower: never its text, which only `afx inbox show <id>` gives. */
export interface InboxHeldJson {
  id: string;
  /** The recipient. */
  to: string;
  /** The sender: for mail from another Tower, its full address; `null` when it had none. */
  from: string | null;
  /** The workspace's path; `null` for mail to the Machine Manager, which belongs to none. */
  workspacePath: string | null;
  reason: HeldMailReason | (string & {}) | null;
  /** With a `busy` hold: the render gate's code for what it saw. */
  detail: string | null;
  /** Held past the age at which Tower escalates it. */
  escalated: boolean;
  /** Since when it has been held: when it was sent. */
  since: number;
  /** A message sent with `--delay`: when it is due. `null` for one to deliver at once. */
  notBefore: number | null;
}

/** A message from this workspace to another Tower, waiting on this Tower. */
export interface InboxPeerJson {
  id: string;
  /** The recipient's full address, `afx://<tower>/<address>`. */
  to: string;
  from: string | null;
  /** The receiving Tower's name, as this Tower last listed it. */
  tower: string | null;
  state: PeerOutboxStateName;
  /** Why it waits: `queued`, the last answer's reason (`tower-offline`, `rate-limited`, …), or `not-verified`. */
  reason: RemoteReasonCode | (string & {});
  /** Since when it has waited: when it was sent. */
  since: number;
  expiresAt: number;
  /** When it is tried next; `null` while the queues are paused, or for a message behind another. */
  nextAttemptAt: number | null;
  inFlight: boolean;
  attempts: number;
}

/** `afx inbox --json`: the held messages, in the three groups `afx inbox` prints. */
export interface InboxJson {
  /** The workspace listed; `null` for the Machine Manager's own mail. */
  workspace: string | null;
  waitingForLocalAgent: InboxHeldJson[];
  heldForRelease: InboxHeldJson[];
  waitingForPeer: InboxPeerJson[];
  /** Why no message for another Tower leaves now; `null` when the queues run. */
  peerPaused: PeerQueuePause | null;
}

// ---------------------------------------------------------------------------
// afx machine [agents|attention|quota] --all-towers --json (Issue #2451)
// ---------------------------------------------------------------------------

/** What became of one Tower's read in `afx machine [agents|attention|quota] --all-towers`. */
export const ALL_TOWERS_READ_OUTCOMES = ['read', 'not-connected', 'refused', 'failed'] as const;
export type AllTowersReadOutcome = (typeof ALL_TOWERS_READ_OUTCOMES)[number];

/**
 * Fixed `code` values `afx machine --all-towers --json` emits when an unread Tower has no wire
 * reason code from {@link REMOTE_REASON_CODES}:
 * - `incomplete`: a multi-page remote read stopped before its last page;
 * - `older-tower`: this Tower is older than a route the read needs (`/api/peer/read`, `/api/machine`, `/api/machine/decisions`);
 * - `tower-down`: this Tower did not answer while reading that Tower.
 */
export const ALL_TOWERS_LOCAL_CODES = ['incomplete', 'older-tower', 'tower-down'] as const;
export type AllTowersLocalCode = (typeof ALL_TOWERS_LOCAL_CODES)[number];

/**
 * Machine-readable reason code on an unread Tower entry in `afx machine --all-towers --json`:
 * a wire code from {@link REMOTE_REASON_CODES} (`no-grant`, `remote-off`, `rate-limited`,
 * `tower-offline`, `no-answer`, `busy`, `no-such-agent`, `unsupported-version`, …) or one of
 * {@link ALL_TOWERS_LOCAL_CODES}. Tower passes any code added later through unchanged, so the type
 * admits any string beside the listed ones.
 */
export type AllTowersReadCode = RemoteReasonCode | AllTowersLocalCode | (string & {});

/**
 * One Tower's outcome in `afx machine [agents|attention|quota] --all-towers --json`:
 * - `read`: the read succeeded (`read` is exactly what the single-Tower `--json` prints; `code`, `reason` and `remedy` are `null`);
 * - `not-connected`: the Tower is offline / not connected to Codev Cloud (`read` is `null`);
 * - `refused`: this Tower, Codev Cloud, or the peer refused the read (missing grant, remote messaging off, missing `--workspace`, rate limit, older peer, etc.; `code` is the wire reason code, `reason` says why, `remedy` carries the command or action the refusal names when known, else `null`; `read` is `null`);
 * - `failed`: the read failed, timed out, could not be built in time (`busy`), or stopped incomplete (`code` is the wire or local code when known, `reason` says why, `remedy` when known; `read` is `null`).
 */
export interface AllTowersTowerReadJson<TRead = Record<string, unknown>> {
  /** The Tower's name. */
  tower: string;
  /** `true` for this Tower (listed first); `false` for each other Tower on the account. */
  self: boolean;
  outcome: AllTowersReadOutcome;
  /** Machine-readable code for an unread Tower (`no-grant`, `tower-offline`, `incomplete`, …); `null` when `outcome` is `read` or no known code applies. */
  code: AllTowersReadCode | null;
  /** Why the Tower was not read, for a person; `null` when `outcome` is `read`. */
  reason: string | null;
  /** The command or action that fixes it when known, for a person; `null` otherwise. */
  remedy: string | null;
  /** Exactly what the single-Tower `--json` gives; `null` unless `outcome` is `read`. */
  read: TRead | null;
}

/** `afx machine [agents|attention|quota] --all-towers --json`: this Tower first, then each other Tower by name. */
export interface AllTowersReadJson<TRead = Record<string, unknown>> {
  /** When this multi-Tower read was generated (ISO 8601). */
  generatedAt: string;
  /** This Tower first (`self: true`), then every other Tower on the account in name order (`self: false`). */
  towers: Array<AllTowersTowerReadJson<TRead>>;
}
