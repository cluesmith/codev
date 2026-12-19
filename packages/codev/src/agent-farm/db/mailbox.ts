/**
 * Mailbox repository (Spec 1313 — mailbox-first delivery).
 *
 * Pure, unit-testable data operations over the `mailbox` table. Every `afx send`
 * is persisted here *before* the send response returns, so nothing is lost to a
 * Tower crash, restart, or shutdown. This module is deliberately decoupled from
 * delivery: it never writes to a PTY and never runs the render-gate. The delivery
 * orchestration (Phase 4) wires against these proven operations.
 *
 * Design notes:
 * - Functions take an explicit `db` handle first (matching `db/consolidate.ts`),
 *   which keeps them trivially testable against any better-sqlite3 database.
 * - Timestamps are epoch-ms integers supplied by the caller (defaulting to
 *   `Date.now()`), so ordering and age math are deterministic and test-injectable.
 * - `workspace_path` is treated as an opaque addressing key: callers pass a
 *   canonical path (the send boundary canonicalizes in Phase 4), mirroring how
 *   `cron_tasks` scopes by workspace. This module does not canonicalize.
 * - The lifecycle state machine (`held → delivered | superseded | dismissed`) is
 *   enforced here: every transition targets only `held` rows, so a terminal row
 *   can never revert (no `delivered → held`) and `supersede` only replaces a row
 *   that is still `held`.
 *
 * Remote mail (Spec 1967). A message that arrived from another Tower is a mailbox row like
 * any other, carrying its provenance in the `remote_*` columns. Two rules make it safe:
 * - **Accepted once, mirrored.** Every remote row has an accepted-once row in `peer_accepted`
 *   (written by `peer/store.ts`), inserted with it by {@link enqueueRemote} in one transaction.
 *   Every writer here that changes what a duplicate of that message would be told (its
 *   status, its reported reason, `release_hold`) mirrors the change into that row in the same
 *   transaction, through {@link mirrorChanged}, for exactly the rows the write changed.
 * - **Held for release.** A row with `release_hold = 1` is held mail that no automatic path
 *   delivers: the drainer's query, the escalation, the starved-agent notice and the held
 *   counts all exclude it; `listHeld` (behind `afx inbox`) and `getById` do not. It is only
 *   ever set on a held row, and release, delivery and every dismissal clear it.
 * Every query that reads held mail is in this file; a structural test holds it to that.
 */

import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { ATTENTION_CHANGES_SENDER, DECISIONS_TAB_SENDER, PEER_COORDINATOR_ROLE, type PeerHeldReason } from '@cluesmith/codev-types';
import { isRoleList, readWireSenderAddress, SLUG_PATTERN, STATEMENT_FIELD_RULES } from '../peer/contract.js';
import {
  getAccepted,
  insertAccepted,
  mirrorAcceptedState,
  type PeerAcceptedRow,
  type PeerAcceptedState,
} from '../peer/store.js';
import type {
  DbMailbox,
  MailboxGateDetail,
  MailboxReason,
  MailboxRemoteSender,
  MailboxReportedReason,
} from './types.js';

/**
 * The scope mail is addressed in (Spec 2041): a workspace path, or `null` for machine scope,
 * mail to the Machine Manager, which belongs to no workspace. Every query here that selects or
 * updates rows by scope matches with {@link SCOPE_MATCH}, so a machine-scope row is matched
 * explicitly: an equality on `workspace_path` never matches NULL, which would hold the Machine
 * Manager's mail forever without a reason.
 */
export type MailScope = string | null;

/**
 * The one scope predicate. `IS` is SQL's null-safe equality: bound to a workspace path it
 * matches that workspace's rows, as `=` does (and can use the same index); bound to `null` it
 * matches the machine-scope rows, which `=` never would. A structural test holds every
 * scoped query in this file to it.
 */
const SCOPE_MATCH = 'workspace_path IS ?';

/**
 * Fields a caller supplies to persist a new held row. The repository fills in the
 * id, `held` status, `escalated=0`, and the timestamps.
 */
export interface EnqueueInput {
  /** The recipient's scope: its workspace, or null for the Machine Manager (Spec 2041). */
  workspacePath: MailScope;
  toAgent: string;
  /** Raw message body (never logged). */
  body: string;
  /** Exact bytes written to the PTY on delivery. */
  formattedMessage: string;
  /** Last-known PTY hint; the recipient is the agent, not this terminal. */
  terminalId?: string | null;
  fromAgent?: string | null;
  fromWorkspace?: string | null;
  /** Stage the text without submitting (no trailing Enter). */
  noEnter?: boolean;
  /** Initial why-held reason; null if it will be delivered immediately. */
  reason?: MailboxReason | null;
  /**
   * The key one held row at a time has in its scope: a cron task's, a held-mail notice's or the Attention
   * changes' (Spec 2296). Null for direct sends.
   */
  supersedeKey?: string | null;
  /**
   * Delayed-send due time in epoch-ms (Spec 1313 round 3 — `--delay`). null means
   * deliver-ASAP (every non-delayed send). A row is deliverable only once
   * `not_before IS NULL OR not_before <= now`; a delayed send persists this at REQUEST
   * time so the delay is durable across a Tower restart.
   */
  notBefore?: number | null;
  /** The row's id, when the caller recorded it beforehand (Spec 2209); one is made otherwise. */
  id?: string;
}

const INSERT_SQL = `
  INSERT INTO mailbox (
    id, workspace_path, to_agent, terminal_id, from_agent, from_workspace,
    body, formatted_message, no_enter, status, reason, detail, supersede_key,
    escalated, not_before, created_at, updated_at, resolved_at,
    remote_tower_id, remote_message_id, remote_sender, remote_owner_email, release_hold, released_at
  ) VALUES (
    @id, @workspace_path, @to_agent, @terminal_id, @from_agent, @from_workspace,
    @body, @formatted_message, @no_enter, @status, @reason, @detail, @supersede_key,
    @escalated, @not_before, @created_at, @updated_at, @resolved_at,
    @remote_tower_id, @remote_message_id, @remote_sender, @remote_owner_email, @release_hold, @released_at
  )
`;

function buildRow(input: EnqueueInput, now: number): DbMailbox {
  return {
    id: input.id ?? randomUUID(),
    workspace_path: input.workspacePath,
    to_agent: input.toAgent,
    terminal_id: input.terminalId ?? null,
    from_agent: input.fromAgent ?? null,
    from_workspace: input.fromWorkspace ?? null,
    body: input.body,
    formatted_message: input.formattedMessage,
    no_enter: input.noEnter ? 1 : 0,
    status: 'held',
    reason: input.reason ?? null,
    // A brand-new row has no gate verdict yet: the only reasons available at enqueue are the
    // non-gate ones (`no-live-pty` from holdAndRespond), which never carry a detail. The first
    // delivery pass sets it (Issue #1482).
    detail: null,
    supersede_key: input.supersedeKey ?? null,
    escalated: 0,
    not_before: input.notBefore ?? null,
    created_at: now,
    updated_at: now,
    resolved_at: null,
    // Local mail: no remote provenance, never held for release. Only enqueueRemote sets these.
    remote_tower_id: null,
    remote_message_id: null,
    remote_sender: null,
    remote_owner_email: null,
    release_hold: 0,
    released_at: null,
  };
}

/**
 * Persist a new `held` row and return it. This is the persist-first step: the row
 * exists (and survives a crash) before any delivery is attempted. Local mail only: a
 * message from another Tower goes through {@link enqueueRemote}, which also writes its
 * accepted-once row.
 */
export function enqueue(db: Database.Database, input: EnqueueInput, now: number = Date.now()): DbMailbox {
  const row = buildRow(input, now);
  db.prepare(INSERT_SQL).run(row);
  notifyLocalEnqueue({ fromAgent: row.from_agent, workspacePath: row.workspace_path, at: now });
  return row;
}

/** A local message just persisted (Spec 2093 R4): who sent it, the recipient's scope, and when. */
export interface LocalEnqueueEvent {
  fromAgent: string | null;
  workspacePath: MailScope;
  /** Epoch ms. */
  at: number;
}

let localEnqueueObserver: ((event: LocalEnqueueEvent) => void) | null = null;

/**
 * Spec 2093 (R4): the observer told of each local message {@link enqueue} persists, once, after its
 * row is written; null to stop. Every accepted local message passes through `enqueue` exactly once
 * and a refused one never does, so this is where the owner's messages through a UI are counted. An
 * observer that throws is logged and never refuses or loses the message. (The callers inside a
 * transaction are {@link supersede}, cron's and the Attention changes' (Spec 2296), and workspace
 * import's first messages (Spec 2104), whose senders are never counted, and an Attention question
 * (Spec 2209), which is the owner's and is counted: it calls this last, so nothing after it can roll
 * back what was counted.)
 */
export function setLocalEnqueueObserver(observer: ((event: LocalEnqueueEvent) => void) | null): void {
  localEnqueueObserver = observer;
}

function notifyLocalEnqueue(event: LocalEnqueueEvent): void {
  if (localEnqueueObserver === null) return;
  try {
    localEnqueueObserver(event);
  } catch (err) {
    console.error(`[inbox] enqueue observer failed: ${(err as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Remote mail (Spec 1967)
// ---------------------------------------------------------------------------

/**
 * The reason this module reports for a row: `held-for-release` while a held row carries
 * `release_hold = 1`, else the row's own `reason`. The one mapping; every surface that shows
 * a held row's reason, and the accepted-once mirror, go through it.
 */
export function reportedReason(
  row: Pick<DbMailbox, 'status' | 'reason' | 'release_hold'>
): MailboxReportedReason | null {
  if (row.status === 'held' && row.release_hold === 1) return 'held-for-release';
  return row.reason;
}

/**
 * The gate detail this module reports beside {@link reportedReason}: none while a row is held
 * for release, since `held-for-release` is a human's hold and never paired with a gate detail;
 * else the row's own `detail`. The row keeps its detail underneath, reported again once it is
 * released, as its reason is.
 */
export function reportedDetail(
  row: Pick<DbMailbox, 'status' | 'detail' | 'release_hold'>
): MailboxGateDetail | null {
  if (row.status === 'held' && row.release_hold === 1) return null;
  return row.detail;
}

/**
 * What a duplicate of a remote row's message is told, derived from the row alone.
 * `superseded` cannot happen to a remote row (it never has a `supersede_key`, and only rows
 * with one are superseded), so meeting it is an invariant broken and throws.
 */
function acceptedStateOf(
  row: Pick<DbMailbox, 'id' | 'status' | 'reason' | 'release_hold'>
): { state: PeerAcceptedState; reason: PeerHeldReason | null } {
  switch (row.status) {
    case 'held':
      // A held row with no gate verdict yet (accepted and not yet attempted, or released and
      // not yet attempted) keeps reason NULL in the mailbox, which is the truth there. What a
      // duplicate is told is `busy`: the contract's answer for an accepted message whose write
      // has not started (section 5, "R answers held with reason busy").
      return { state: 'held', reason: reportedReason(row) ?? NOT_YET_ATTEMPTED };
    case 'delivered':
      return { state: 'delivered', reason: null };
    case 'dismissed':
      return { state: 'dismissed', reason: null };
    case 'superseded':
      throw new Error(`inbox: remote row ${row.id} is superseded, which no remote row can be`);
  }
}

/** What a duplicate of a remote row with no gate verdict yet is told (see acceptedStateOf). */
const NOT_YET_ATTEMPTED: PeerHeldReason = 'busy';

/** The post-image a mirrored write returns for each row it changed. */
const RETURNING_CHANGED = 'RETURNING id, status, reason, release_hold, remote_tower_id';
type ChangedRow = Pick<DbMailbox, 'id' | 'status' | 'reason' | 'release_hold' | 'remote_tower_id'>;

/**
 * Mirror the rows a write actually changed into their accepted-once rows. Called inside the
 * write's own transaction, so a failure after the mailbox write rolls both back. Local rows
 * have no accepted-once row and are skipped; remote rows are grouped by the state they now
 * report, one statement per group.
 */
function mirrorChanged(db: Database.Database, changed: readonly ChangedRow[], now: number): void {
  const groups = new Map<string, { state: PeerAcceptedState; reason: PeerHeldReason | null; ids: string[] }>();
  for (const row of changed) {
    if (row.remote_tower_id === null) continue;
    const { state, reason } = acceptedStateOf(row);
    const key = JSON.stringify([state, reason]);
    const group = groups.get(key) ?? { state, reason, ids: [] };
    group.ids.push(row.id);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    mirrorAcceptedState(db, group.ids, group.state, group.reason, now);
  }
}

/** A remote sender as stored: validated, and rebuilt from its own fields only. */
function checkRemoteSender(value: unknown): MailboxRemoteSender {
  const v = value as Partial<Record<keyof MailboxRemoteSender, unknown>> | null;
  if (typeof v !== 'object' || v === null) throw new Error('inbox: a remote sender must be an object');
  if (typeof v.towerId !== 'string' || v.towerId.length === 0) {
    throw new Error('inbox: a remote sender needs the sending Tower id');
  }
  // The slug rule the statement was verified by, and the frame's formatter checks: a stored
  // name that does not fit it is refused here too, rather than printed by `afx inbox`.
  if (typeof v.towerSlug !== 'string' || !SLUG_PATTERN.test(v.towerSlug)) {
    throw new Error('inbox: a remote sender needs a sending Tower slug that fits the slug rule');
  }
  let address: MailboxRemoteSender['address'] = null;
  if (v.address !== null) {
    address = readWireSenderAddress(v.address);
    if (address === null) throw new Error('inbox: a remote sender address does not fit the payload rules');
  }
  // Spec 2125: the statement's role rule (C-4). Absent reads as none; none is not stored. Roles
  // are stored with the registration they were vouched under, and only with it.
  if (v.roles !== undefined && !isRoleList(v.roles)) throw new Error('mailbox: a remote sender\'s roles do not fit the role rule');
  const roles = v.roles ?? [];
  if (roles.length === 0) {
    if (v.registration !== undefined) throw new Error('mailbox: a remote sender names a registration only with the roles vouched under it');
    return { towerId: v.towerId, towerSlug: v.towerSlug, address };
  }
  if (typeof v.registration !== 'string' || v.registration.length === 0) {
    throw new Error('mailbox: a remote sender\'s roles need the registration they were vouched under');
  }
  return { towerId: v.towerId, towerSlug: v.towerSlug, address, roles: [...roles], registration: v.registration };
}

/**
 * The sender of a remote row, read back and validated; `null` for a local row. Throws if a
 * stored value does not fit, rather than passing on a value nothing checked.
 */
export function readRemoteSender(row: Pick<DbMailbox, 'remote_sender'>): MailboxRemoteSender | null {
  if (row.remote_sender === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.remote_sender);
  } catch {
    throw new Error('inbox: a stored remote sender is not valid JSON');
  }
  return checkRemoteSender(parsed);
}

/**
 * The sending Tower's owner as stored: `null`, or an email that fits the rule the statement's
 * `fromOwnerEmail` was verified by (no excluded code point, at most 254 bytes). Checked as it is
 * written and as it is read, so `afx inbox` never prints one nothing checked.
 */
function checkRemoteOwnerEmail(value: unknown): string | null {
  if (value === null) return null;
  if (!STATEMENT_FIELD_RULES.fromOwnerEmail(value)) {
    throw new Error("inbox: a remote owner email must fit the statement's email rule, or be null");
  }
  return value as string;
}

/** The owner of a remote row's sending Tower, read back and checked; `null` for a local row or none. */
export function readRemoteOwnerEmail(row: Pick<DbMailbox, 'remote_owner_email'>): string | null {
  return checkRemoteOwnerEmail(row.remote_owner_email);
}

/** A message from another Tower, verified and ready to persist (phase 6's receiver builds it). */
export interface RemoteEnqueueInput {
  /** The recipient's scope: its workspace, or null for the Machine Manager (Issue #2105). */
  workspacePath: MailScope;
  toAgent: string;
  /** Raw message body (never logged), normalised for a remote sender. */
  body: string;
  /** Exact bytes written to the PTY on delivery. */
  formattedMessage: string;
  terminalId?: string | null;
  /**
   * The row's own why-held reason at insert: null until a gate attempt sets one. Mail held for
   * release has had no attempt, so it is always null there (stored as `reason = NULL`,
   * `release_hold = 1`).
   */
  reason: MailboxReason | null;
  /** Admitted by a hold-for-release grant: stored with `release_hold = 1`, never drained. */
  releaseHold: boolean;
  remote: {
    sender: MailboxRemoteSender;
    /** The message id: the statement's requestId. */
    messageId: string;
    ownerEmail: string | null;
    /** The statement's `payloadSha256`, which a duplicate is compared against. */
    payloadSha256: string;
    /** The payload's `sentAt`: the accepted-once row expires 30 days after it. */
    sentAt: number;
  };
}

export type RemoteEnqueueResult =
  | { accepted: true; row: DbMailbox }
  /** This peer's message id was accepted before; nothing was written. */
  | { accepted: false; existing: PeerAcceptedRow };

/**
 * Persist a message from another Tower: its accepted-once row FIRST, then its mailbox row, in
 * one transaction. The accepted-once row's primary key (peer Tower id, message id) decides a
 * race between two arrivals of one message: if it already exists, nothing is written and the
 * existing row is returned for the caller to answer from. So no remote mailbox row exists
 * without its accepted-once row, and no accepted-once row without its mailbox row.
 *
 * A remote row never has a `supersede_key` (so it can never be superseded), a `not_before`,
 * or `no_enter`: the options that would set them are refused for a remote recipient.
 */
export function enqueueRemote(
  db: Database.Database,
  input: RemoteEnqueueInput,
  now: number = Date.now()
): RemoteEnqueueResult {
  const sender = checkRemoteSender(input.remote.sender);
  if (input.releaseHold && input.reason !== null) {
    throw new Error('inbox: a message held for release has had no gate attempt, so it has no reason');
  }
  if (typeof input.remote.messageId !== 'string' || input.remote.messageId.length === 0) {
    throw new Error('inbox: a remote row needs its message id');
  }
  const ownerEmail = checkRemoteOwnerEmail(input.remote.ownerEmail);
  const row: DbMailbox = {
    ...buildRow(
      {
        workspacePath: input.workspacePath,
        toAgent: input.toAgent,
        body: input.body,
        formattedMessage: input.formattedMessage,
        terminalId: input.terminalId ?? null,
        fromAgent: null,
        fromWorkspace: null,
        reason: input.reason,
      },
      now
    ),
    remote_tower_id: sender.towerId,
    remote_message_id: input.remote.messageId,
    remote_sender: JSON.stringify(sender),
    remote_owner_email: ownerEmail,
    release_hold: input.releaseHold ? 1 : 0,
  };
  return db.transaction((): RemoteEnqueueResult => {
    const { state, reason } = acceptedStateOf(row);
    const inserted = insertAccepted(
      db,
      {
        peerTowerId: sender.towerId,
        messageId: input.remote.messageId,
        payloadSha256: input.remote.payloadSha256,
        mailboxId: row.id,
        sentAt: input.remote.sentAt,
        state,
        reason,
      },
      now
    );
    if (!inserted) {
      const existing = getAccepted(db, sender.towerId, input.remote.messageId);
      if (!existing) throw new Error('inbox: an accepted-once insert conflicted with no row to answer from');
      return { accepted: false, existing };
    }
    db.prepare(INSERT_SQL).run(row);
    return { accepted: true, row };
  })();
}

/**
 * Hold a remote row for release (Spec 1967): the drainer, the escalation, the starved-agent
 * notice and the held counts stop seeing it until a human releases it. Phase 6's drain-time
 * check calls this when the switch or the grant no longer allows the delivery. Held remote
 * rows only; returns true if the row moved, mirroring `held-for-release` into its
 * accepted-once row in the same transaction.
 */
export function holdForRelease(db: Database.Database, id: string, now: number = Date.now()): boolean {
  return db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE mailbox SET release_hold = 1, updated_at = ? WHERE id = ? AND status = 'held' AND release_hold = 0 AND remote_tower_id IS NOT NULL ${RETURNING_CHANGED}`
      )
      .all(now, id) as ChangedRow[];
    mirrorChanged(db, changed, now);
    return changed.length > 0;
  })();
}

/**
 * Release a row held for release (`afx inbox release`, phase 11): it becomes ordinary held
 * mail, which the gate then drains, and reports its own reason again. `released_at` records
 * the owner's decision, so the switch and the grants no longer take it back: neither the
 * check at the delivery instant nor a withdrawal holds it for release again (spec 1940,
 * Withdrawal). Returns true if the row moved, mirroring the reason into its accepted-once row
 * in the same transaction.
 */
export function release(db: Database.Database, id: string, now: number = Date.now()): boolean {
  return db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE mailbox SET release_hold = 0, released_at = ?, updated_at = ?
         WHERE id = ? AND status = 'held' AND release_hold = 1 AND remote_tower_id IS NOT NULL ${RETURNING_CHANGED}`
      )
      .all(now, now, id) as ChangedRow[];
    mirrorChanged(db, changed, now);
    return changed.length > 0;
  })();
}

/**
 * Held remote rows a delivery could still pick (`release_hold = 0`), oldest first; one peer's
 * when `peerTowerId` is given. What a withdrawal re-evaluates when the switch goes off or a
 * grant changes (Spec 1967).
 */
export function listHeldRemote(db: Database.Database, peerTowerId?: string): DbMailbox[] {
  const where = "status = 'held' AND release_hold = 0 AND remote_tower_id IS NOT NULL";
  return (
    peerTowerId === undefined
      ? db.prepare(`SELECT * FROM mailbox WHERE ${where} ORDER BY created_at ASC, id ASC`).all()
      : db.prepare(`SELECT * FROM mailbox WHERE ${where} AND remote_tower_id = ? ORDER BY created_at ASC, id ASC`).all(peerTowerId)
  ) as DbMailbox[];
}

/** Fetch a single row by id, or null if it does not exist. */
export function getById(db: Database.Database, id: string): DbMailbox | null {
  const row = db.prepare('SELECT * FROM mailbox WHERE id = ?').get(id) as DbMailbox | undefined;
  return row ?? null;
}

/**
 * List all currently-held rows, oldest first. Scoped to `scope` when provided (a workspace,
 * or `null` for machine scope: the Machine Manager's mail, Spec 2041), else every scope (the
 * backstop's agent set). `id` breaks created_at ties
 * for deterministic ordering. Includes rows held for release (Spec 1967), which `afx inbox`
 * shows in their own group; the backstop takes its agent set from here, where such a row
 * costs one empty drain pass.
 */
export function listHeld(db: Database.Database, scope?: MailScope): DbMailbox[] {
  if (scope !== undefined) {
    return db
      .prepare(
        `SELECT * FROM mailbox WHERE ${SCOPE_MATCH} AND status = 'held' ORDER BY created_at ASC, id ASC`
      )
      .all(scope) as DbMailbox[];
  }
  return db
    .prepare("SELECT * FROM mailbox WHERE status = 'held' ORDER BY created_at ASC, id ASC")
    .all() as DbMailbox[];
}

/**
 * ELIGIBLE held rows addressed to a specific agent, in enqueue order (`created_at ASC`).
 * This is the per-agent drain order a delivery pass walks.
 *
 * Spec 1313 round 3 (`--delay`): a row is deliverable only when
 * `not_before IS NULL OR not_before <= now` — a pre-due delayed send is EXCLUDED here, so it
 * neither delivers early nor blocks a later normal message (the drainer picks `held[0]`, the
 * oldest ELIGIBLE row). It becomes eligible on the first pass at/after its due time. `now`
 * defaults to `Date.now()` and is injectable for deterministic tests.
 *
 * Spec 1967: a row held for release (`release_hold = 1`) is never returned, so the drainer
 * never tries to deliver it; it becomes eligible only once a human releases it.
 */
export function findHeldForAgent(
  db: Database.Database,
  scope: MailScope,
  toAgent: string,
  now: number = Date.now()
): DbMailbox[] {
  return db
    .prepare(
      `SELECT * FROM mailbox WHERE ${SCOPE_MATCH} AND to_agent = ? AND status = 'held' AND release_hold = 0 AND (not_before IS NULL OR not_before <= ?) ORDER BY created_at ASC, id ASC`
    )
    .all(scope, toAgent, now) as DbMailbox[];
}

/**
 * SQL for a held row's escalation-age START — the moment it became *deliverable-but-stuck*.
 * For a normal row that is `created_at` (born held then). For a delayed row (`not_before`
 * set) it is the DUE time, so a still-scheduled row's clock has not started (Spec 1313 round
 * 3: "measure escalation age from max(created_at, not_before)"). `not_before` is always ≥
 * `created_at` when set (due = created + delay), so MAX == COALESCE(not_before, created_at);
 * MAX is kept so a hand-written earlier not_before can never move the start before enqueue.
 *
 * Spec 1967: for a row a human released from held for release, it is the release
 * (`released_at`). Until then the row waited for the human, not for its agent, so a message
 * held for release for a day does not escalate the moment it is released.
 */
const ESCALATION_START_SQL = 'MAX(created_at, COALESCE(not_before, created_at), COALESCE(released_at, created_at))';

/**
 * Held rows whose escalation age ({@link ESCALATION_START_SQL} → now) has crossed `maxAgeMs`
 * and that have NOT yet been escalated. Tower-global (every workspace) — the drainer's
 * escalation pass walks these once per tick to flip `escalated` and emit the visibility
 * broadcast. Bounded by the (small) held set, so a full scan is fine. Oldest effective-start
 * escalates first.
 *
 * Spec 1313 round 3: a PRE-DUE delayed row never escalates — its effective start is its
 * future `not_before`, which cannot be `< cutoff` (cutoff = now − maxAgeMs ≤ now), so the
 * age filter excludes it by construction. A delayed row escalates only after it has been
 * deliverable-but-stuck (past its due time) for the window.
 *
 * Spec 1967: a row held for release never escalates. It is held by a human's decision, not
 * stuck, and nothing but a human's release would move it.
 */
export function findEscalatable(
  db: Database.Database,
  maxAgeMs: number,
  now: number = Date.now()
): DbMailbox[] {
  const cutoff = now - maxAgeMs;
  return db
    .prepare(
      `SELECT * FROM mailbox WHERE status = 'held' AND release_hold = 0 AND escalated = 0 AND ${ESCALATION_START_SQL} < ? ORDER BY ${ESCALATION_START_SQL} ASC, id ASC`
    )
    .all(cutoff) as DbMailbox[];
}

/** Per-agent held tally within a workspace (drives the overview's live indicator). */
export interface HeldAgentCount {
  toAgent: string;
  count: number;
  /** True if any of this agent's held rows has crossed the escalation age. */
  escalated: boolean;
  /**
   * Spec 2104 (F1): the gate detail of this agent's most recently updated counted row, or null
   * when it has none. It names a harness first-run screen when the gate last saw one.
   */
  latestDetail: MailboxGateDetail | null;
  /** Issue #2189: the gate's reason on that same newest counted row, or null when it has none. */
  latestReason: MailboxReason | null;
}

/** Workspace-level held summary: total, whether any row is escalated, and the per-agent split. */
export interface WorkspaceHeldSummary {
  total: number;
  escalated: boolean;
  byAgent: HeldAgentCount[];
}

/**
 * Count currently-held rows for a workspace, grouped by recipient agent, with an
 * escalation flag. Counts only — **no message bodies** are read or returned, so this is
 * safe to fold into the overview payload that the dashboard/VSCode indicator renders
 * (spec: the indicator is count-only; bodies live only in `afx inbox`). Aggregated in
 * SQL so cost is bounded by the (small) held set, not the row bodies.
 *
 * ELIGIBLE rows only (Spec 1313 round 3): a PRE-DUE delayed send (`not_before` in the
 * future) is "scheduled, not stuck" and must NOT inflate the attention count/indicator —
 * this is the same `not_before IS NULL OR not_before <= now` eligibility every other
 * count/alarm surface uses (`findHeldForAgent`, `findEscalatable`, `findStarvingAgents`),
 * so `afx status` / the dashboard badge report deliverable-but-stuck mail, not scheduled
 * sends. (Pre-due rows are still visible in `afx inbox`, which lists ALL held rows and
 * labels these "scheduled" — only the count/alarm surfaces exclude them.) The `escalated`
 * flag was already pre-due-safe (a pre-due row never escalates); this aligns the raw count.
 *
 * Spec 1967: rows held for release are not waiting for a local agent, so they are not
 * counted here either (phase 11 gives them a count of their own).
 */
export function heldSummaryForWorkspace(
  db: Database.Database,
  scope: MailScope,
  now: number = Date.now()
): WorkspaceHeldSummary {
  const eligible = `${SCOPE_MATCH} AND status = 'held' AND release_hold = 0 AND (not_before IS NULL OR not_before <= ?)`;
  const rows = db
    .prepare(
      `SELECT to_agent AS toAgent, COUNT(*) AS count, MAX(escalated) AS esc FROM mailbox WHERE ${eligible} GROUP BY to_agent`
    )
    .all(scope, now) as Array<{ toAgent: string; count: number; esc: number }>;
  // Each agent's newest counted row (Spec 2104 F1): its detail is the gate's latest reading of that screen.
  const latest = db.prepare(
    `SELECT reason, detail FROM mailbox WHERE ${eligible} AND to_agent = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1`
  );
  let total = 0;
  let escalated = false;
  const byAgent: HeldAgentCount[] = rows.map((r) => {
    total += r.count;
    const rowEsc = r.esc === 1;
    if (rowEsc) escalated = true;
    const newest = latest.get(scope, now, r.toAgent) as { reason: MailboxReason | null; detail: MailboxGateDetail | null } | undefined;
    return {
      toAgent: r.toAgent,
      count: r.count,
      escalated: rowEsc,
      latestDetail: newest?.detail ?? null,
      latestReason: newest?.reason ?? null,
    };
  });
  return { total, escalated, byAgent };
}

/**
 * Every held row in this scope, held for release included: the mail that stays on this
 * machine when the workspace is exported (Spec 2104). Counts only, never bodies.
 */
export function countHeld(db: Database.Database, scope: MailScope): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM mailbox WHERE ${SCOPE_MATCH} AND status = 'held'`)
    .get(scope) as { n: number };
  return row.n;
}

/**
 * Rows held for release for recipients in this workspace (Spec 1967): mail from another Tower
 * that waits for a human's `afx inbox release`. Counted apart from {@link heldSummaryForWorkspace},
 * which counts mail waiting for a local agent. Counts only, never bodies.
 */
export function countHeldForRelease(db: Database.Database, scope: MailScope): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM mailbox WHERE ${SCOPE_MATCH} AND status = 'held' AND release_hold = 1`)
    .get(scope) as { n: number };
  return row.n;
}

/**
 * Remote rows a human released (`afx inbox release`) that are still held, waiting to be
 * delivered: every peer's, or one peer's (Spec 1967). A release is the owner's decision, so
 * neither the switch nor a grant takes one back; `afx peer off` and `afx peer revoke` say how
 * many such messages still wait, since only a dismissal stops one.
 */
export function countReleasedWaiting(db: Database.Database, peerTowerId?: string): number {
  const where = "status = 'held' AND release_hold = 0 AND released_at IS NOT NULL AND remote_tower_id IS NOT NULL";
  const row = (
    peerTowerId === undefined
      ? db.prepare(`SELECT COUNT(*) AS n FROM mailbox WHERE ${where}`).get()
      : db.prepare(`SELECT COUNT(*) AS n FROM mailbox WHERE ${where} AND remote_tower_id = ?`).get(peerTowerId)
  ) as { n: number };
  return row.n;
}

/**
 * Of {@link countReleasedWaiting}'s rows, those that arrived from the account's coordinator (Spec
 * 2125: the roles their statement vouched for, as the row recorded them), whichever Tower held the
 * role then: what `afx peer revoke --coordinator` says still waits. Only rows vouched under
 * `registration`, the one Tower holds now, count: a coordinator vouched under an earlier
 * registration (possibly another account's) is not this account's. With none, nothing counts.
 */
export function countReleasedWaitingFromCoordinator(db: Database.Database, registration: string | null): number {
  if (registration === null) return 0;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM mailbox
       WHERE status = 'held' AND release_hold = 0 AND released_at IS NOT NULL AND remote_tower_id IS NOT NULL
         AND json_extract(remote_sender, '$.registration') = ?
         AND EXISTS (SELECT 1 FROM json_each(remote_sender, '$.roles') WHERE value = ?)`,
    )
    .get(registration, PEER_COORDINATOR_ROLE) as { n: number };
  return row.n;
}

/**
 * Transition a held row to `delivered` (clearing its why-held reason and stamping
 * `resolved_at`). Returns true if it transitioned; false if the row was already
 * terminal or does not exist — so a re-delivery attempt (backstop racing a submit
 * trigger) is a safe no-op and can never revert or double-deliver a row.
 *
 * Spec 1967: it clears `release_hold` too. The drainer never picks a row held for release,
 * but one moved there while its write was already under way has reached the terminal, and is
 * recorded as delivered rather than left to be delivered a second time on release. A remote
 * row's accepted-once row is told `delivered` in the same transaction.
 */
export function markDelivered(db: Database.Database, id: string, now: number = Date.now()): boolean {
  return db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE mailbox SET status = 'delivered', reason = NULL, detail = NULL, release_hold = 0, updated_at = ?, resolved_at = ? WHERE id = ? AND status = 'held' ${RETURNING_CHANGED}`
      )
      .all(now, now, id) as ChangedRow[];
    mirrorChanged(db, changed, now);
    return changed.length > 0;
  })();
}

/**
 * Refresh the why-held verdict — `reason` AND its gate `detail` — on a still-held row
 * (informational: the values `afx inbox`, the send response, the escalation broadcast and the
 * owner starvation notice report). Only touches `held` rows, so it can never relabel or
 * resurrect a terminal row. Returns true if a held row was updated. The delivery pass calls
 * this so a held row's verdict tracks the current gate verdict (e.g. `busy` → `no-live-pty`
 * when the terminal dies).
 *
 * ONE statement, not two (Issue #1482): the pair is a single verdict, and writing it in two
 * updates would leave a window — and a second `updated_at` bump — where a reader could see a
 * new reason beside the previous reason's detail. Callers that hold for a NON-gate cause pass
 * `detail: null` so a stale detail can never outlive the verdict that produced it.
 *
 * `updated_at` therefore keeps meaning "when this row's verdict last MOVED", and that is
 * enforced HERE, by the `(reason IS NOT ? OR detail IS NOT ?)` predicate — not merely by the
 * callers that happen to check first. The delivery pass does guard before calling (see
 * `mailbox-delivery.ts`), but a guard living only at the call site is one new caller away from
 * silently breaking the starvation notice, which reads elapsed time off `updated_at` to say how
 * long a composer has been occupied. `IS NOT` rather than `<>` because both columns are
 * nullable and SQL's `<>` is not null-safe: `NULL <> NULL` is NULL, not false, so a
 * `null`→`null` no-op would slip through the predicate and bump the timestamp anyway.
 *
 * Returns true only when a held row's verdict actually moved. A repeat of the same pair, a
 * terminal row, and an unknown id are all `false` — callers wanting "does this row exist"
 * should ask {@link getById}, not this.
 *
 * Spec 1967: on a remote row, a move of the reason is mirrored into its accepted-once row in
 * the same transaction. A move of the detail alone, or of the reason underneath a row held for
 * release (which still reports `held-for-release`), changes nothing a duplicate is told, and
 * the mirror leaves the accepted-once row as it is.
 */
export function setHeldVerdict(
  db: Database.Database,
  id: string,
  reason: MailboxReason | null,
  detail: MailboxGateDetail | null,
  now: number = Date.now()
): boolean {
  return db.transaction(() => {
    const changed = db
      .prepare(
        "UPDATE mailbox SET reason = ?, detail = ?, updated_at = ? " +
          `WHERE id = ? AND status = 'held' AND (reason IS NOT ? OR detail IS NOT ?) ${RETURNING_CHANGED}`
      )
      .all(reason, detail, now, id, reason, detail) as ChangedRow[];
    mirrorChanged(db, changed, now);
    return changed.length > 0;
  })();
}

/**
 * Flag a still-held row as escalated — **visibility only, NEVER affects delivery**. The
 * drainer's escalation pass calls this when a row crosses the escalation age, then emits
 * the escalation broadcast; the row still delivers only on a later clean gate pass.
 * Held-only and idempotent (the `escalated = 0` guard), so a terminal or already-escalated
 * row is untouched. Returns true if it flipped.
 */
export function markEscalated(db: Database.Database, id: string, now: number = Date.now()): boolean {
  const info = db
    .prepare("UPDATE mailbox SET escalated = 1, updated_at = ? WHERE id = ? AND status = 'held' AND escalated = 0")
    .run(now, id);
  return info.changes > 0;
}

/**
 * Flag an already-DELIVERED row as escalated (Issue #1584) — visibility only, and the
 * counterpart to {@link markEscalated} for the one case that flags a row *after* it has left
 * the held set: a delivery whose write completed but whose echo never confirmed.
 *
 * A separate function rather than a relaxed guard on {@link markEscalated}, because that one's
 * held-only contract is what makes the drainer's escalation pass safe to call blindly. Here the
 * ordering is the point: the row is marked `delivered` FIRST (that commit is what makes the
 * write un-repeatable even across a crash), so by the time the verdict is known the held-only
 * guard would silently no-op and the flag would be lost.
 *
 * Delivered-only and idempotent (the `escalated = 0` guard). Returns true if it flipped.
 */
export function markEscalatedDelivered(db: Database.Database, id: string, now: number = Date.now()): boolean {
  const info = db
    .prepare("UPDATE mailbox SET escalated = 1, updated_at = ? WHERE id = ? AND status = 'delivered' AND escalated = 0")
    .run(now, id);
  return info.changes > 0;
}

/** A delivered message's id and the start of what Tower wrote for it ({@link recentDeliveredHeads}). */
export interface DeliveredHead {
  id: string;
  /** The first {@link DELIVERED_HEAD_CHARS} characters of `formatted_message`: its header line and more. */
  head: string;
}

/** How much of each formatted message {@link recentDeliveredHeads} reads: well past any header line. */
const DELIVERED_HEAD_CHARS = 1024;

/**
 * The starts of the messages most recently delivered to one agent with an Enter (Issue #2427), newest
 * first: what the delivery path compares an occupied input line against, to tell one of Tower's own
 * frames left there from a person's draft. A `--no-enter` message is left out, since it is written to
 * stay on the line. Reads only the start of each message, so a long body costs nothing here.
 */
export function recentDeliveredHeads(db: Database.Database, scope: MailScope, toAgent: string, limit: number): DeliveredHead[] {
  return db
    .prepare(
      `SELECT id, substr(formatted_message, 1, ${DELIVERED_HEAD_CHARS}) AS head FROM mailbox
        WHERE ${SCOPE_MATCH} AND to_agent = ? AND status = 'delivered' AND no_enter = 0
        ORDER BY resolved_at DESC, id DESC LIMIT ?`,
    )
    .all(scope, toAgent, limit) as DeliveredHead[];
}

/**
 * Supersede-key prefix for architect starvation notices (Spec 1313 round 3, change 3). A
 * notice row carries `${NOTICE_SUPERSEDE_PREFIX}<starving-agent>` so (a) one pending notice
 * per starving agent coalesces via {@link supersede}, and (b) notice rows are recognizable by
 * prefix and EXCLUDED from {@link findStarvingAgents} — a notice can never itself trigger a
 * notice ("no notice about a notice"). Cron uses bare task names as keys, which never collide
 * with this prefix.
 */
export const NOTICE_SUPERSEDE_PREFIX = 'mailbox-notice:';

/**
 * Leaves two kinds of message to the Machine Manager out of every query a held-mail notice is judged by:
 * Tower's message of Attention changes (Spec 2296), and the owner's lines from the Attention tab (Spec 2299).
 * The Machine Manager's senders are the ones told, and neither Tower nor the owner is an agent: the notice
 * would have no one to go to, or would put the owner's line to an architect as a message it sent; and one that
 * has waited long would have an agent told at once that its own new message is stuck. `IS`, not `IN`, so that a
 * row with no sender is kept.
 */
const NOT_FROM_TOWER_OR_OWNER_SQL =
  `NOT (workspace_path IS NULL AND (from_agent IS '${ATTENTION_CHANGES_SENDER}' OR from_agent IS '${DECISIONS_TAB_SENDER}'))`;

/** Per-agent aggregate over an agent's ELIGIBLE, non-notice held rows (Spec 1313 round 3). */
export interface StarvingAgent {
  /** NULL is machine scope: the Machine Manager (Spec 2041). */
  workspacePath: string | null;
  toAgent: string;
  /**
   * Escalation-start ({@link ESCALATION_START_SQL}) of the OLDEST eligible held row — the
   * moment this agent's oldest deliverable mail became stuck. Its age is `now - stuckSince`.
   */
  stuckSince: number;
  /** How many eligible non-notice rows are held for this agent. */
  count: number;
  /** Representative why-held reason (held rows for one agent share the gate's verdict). */
  reason: MailboxReason | null;
  /**
   * Representative gate detail beside {@link reason} (Issue #1482) — the same MAX() aggregate,
   * for the same reason: an agent's held rows all carry the verdict of the last delivery pass.
   * It is what lets the owner starvation notice distinguish "a human is at the composer" from
   * "the classifier cannot verify this composer", which have different remedies.
   */
  detail: MailboxGateDetail | null;
}

/**
 * Per-agent view of currently-STARVING mail (Spec 1313 round 3, change 3): agents with at
 * least one ELIGIBLE (`not_before IS NULL OR not_before <= now`) held row that is NOT itself a
 * notice ({@link NOTICE_SUPERSEDE_PREFIX}). Tower-global (every workspace), aggregated in SQL
 * so cost is bounded by the (small) held set. The drainer's notice pass compares each agent's
 * `stuckSince` against the owner-notice threshold to decide whether to alarm, and uses the
 * membership of the returned set to decide when a prior notice can be cleared (agent no longer
 * has any eligible non-notice held row → drained). PRE-DUE delayed rows are excluded (not
 * stuck), so a scheduled send never trips the alarm nor keeps one alive. So are rows held for
 * release (Spec 1967): an agent is not starving for mail a human has chosen to hold; and the messages to the
 * Machine Manager from Tower and the owner ({@link NOT_FROM_TOWER_OR_OWNER_SQL}).
 */
export function findStarvingAgents(db: Database.Database, now: number = Date.now()): StarvingAgent[] {
  return db
    .prepare(
      `SELECT workspace_path AS workspacePath, to_agent AS toAgent,
              MIN(${ESCALATION_START_SQL}) AS stuckSince,
              COUNT(*) AS count,
              MAX(reason) AS reason,
              MAX(detail) AS detail
         FROM mailbox
        WHERE status = 'held'
          AND release_hold = 0
          AND (not_before IS NULL OR not_before <= ?)
          AND (supersede_key IS NULL OR supersede_key NOT LIKE ?)
          AND ${NOT_FROM_TOWER_OR_OWNER_SQL}
        GROUP BY workspace_path, to_agent`
    )
    .all(now, `${NOTICE_SUPERSEDE_PREFIX}%`) as StarvingAgent[];
}

/**
 * Dismiss every still-`held` row matching `(workspacePath, supersedeKey)` (Spec 1313 round 3).
 * Used to clear a pending architect notice once its starving agent recovers (the notice is
 * moot). Audit-preserving (soft transition), and a no-op on an already-delivered notice.
 * Returns the number of rows dismissed. Never reaches a remote row, which has no
 * `supersede_key`, so nothing is mirrored.
 */
export function dismissHeldWithKey(
  db: Database.Database,
  scope: MailScope,
  supersedeKey: string,
  now: number = Date.now()
): number {
  const info = db
    .prepare(
      // A remote row never has a supersede_key; the last clause says so in the statement too,
      // which is why this writer needs no accepted-once mirror (Spec 1967).
      `UPDATE mailbox SET status = 'dismissed', updated_at = ?, resolved_at = ? WHERE ${SCOPE_MATCH} AND supersede_key = ? AND status = 'held' AND remote_tower_id IS NULL`
    )
    .run(now, now, scope, supersedeKey);
  return info.changes;
}

/**
 * Dismiss every still-`held` local row whose `supersede_key` begins with `keyPrefix`, in any
 * scope (Spec 2041). The notices about the Machine Manager's held mail go to its senders, in
 * their own workspaces, each under its own key with this prefix; once its mail drains they
 * are all moot. The prefix is compared as text, never as a LIKE pattern. Returns the number
 * of rows dismissed. Never reaches a remote row, which has no `supersede_key`, so nothing is
 * mirrored (Spec 1967): the statement says so too.
 */
export function dismissHeldWithKeyPrefix(db: Database.Database, keyPrefix: string, now: number = Date.now()): number {
  const info = db
    .prepare(
      "UPDATE mailbox SET status = 'dismissed', updated_at = ?, resolved_at = ? WHERE substr(supersede_key, 1, length(?)) = ? AND status = 'held' AND remote_tower_id IS NULL"
    )
    .run(now, now, keyPrefix, keyPrefix);
  return info.changes;
}

/** One sender of held mail to an agent, as {@link findHeldSenders} groups them. */
export interface HeldSender {
  fromAgent: string | null;
  fromWorkspace: string | null;
  /** How many eligible held rows from this sender wait for the agent. */
  count: number;
  /** Escalation-start of the oldest of them ({@link ESCALATION_START_SQL}). */
  stuckSince: number;
}

/**
 * Who sent the ELIGIBLE held mail waiting for one agent, grouped by sender, oldest first
 * (Spec 2041). The Machine Manager has no owner to tell that its mail is stuck, so its senders
 * are told instead. The same rows as {@link findStarvingAgents} counts: due, not held for
 * release, not themselves notices, and not the messages to the Machine Manager from Tower or the owner;
 * but not mail from another Tower (Issue #2105): its sender is on that Tower, which was answered
 * that the message is held and why, and there is no one here to tell.
 */
export function findHeldSenders(
  db: Database.Database,
  scope: MailScope,
  toAgent: string,
  now: number = Date.now()
): HeldSender[] {
  return db
    .prepare(
      `SELECT from_agent AS fromAgent, from_workspace AS fromWorkspace, COUNT(*) AS count,
              MIN(${ESCALATION_START_SQL}) AS stuckSince
         FROM mailbox
        WHERE ${SCOPE_MATCH}
          AND to_agent = ?
          AND status = 'held'
          AND release_hold = 0
          AND (not_before IS NULL OR not_before <= ?)
          AND (supersede_key IS NULL OR supersede_key NOT LIKE ?)
          AND ${NOT_FROM_TOWER_OR_OWNER_SQL}
          AND remote_tower_id IS NULL
        GROUP BY from_agent, from_workspace
        ORDER BY stuckSince ASC`
    )
    .all(scope, toAgent, now, `${NOTICE_SUPERSEDE_PREFIX}%`) as HeldSender[];
}

/**
 * Dismiss every still-`held` row addressed to an agent (Spec 1313 round 3, take-now B). Called
 * when an agent is cleaned up (`afx cleanup`) so its orphaned held rows stop pinning
 * `heldCount`/escalated forever — the terminal-row prune only removes delivered/superseded/
 * dismissed rows, never held ones. Audit-preserving. Returns the number of rows dismissed.
 *
 * Spec 1967: remote rows among them, held for release or not, are dismissed too, and their
 * accepted-once rows are told `dismissed` by one statement over exactly the rows this one
 * changed, in the same transaction.
 */
export function dismissHeldForAgent(
  db: Database.Database,
  scope: MailScope,
  toAgent: string,
  now: number = Date.now()
): number {
  return db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE mailbox SET status = 'dismissed', release_hold = 0, updated_at = ?, resolved_at = ? WHERE ${SCOPE_MATCH} AND to_agent = ? AND status = 'held' ${RETURNING_CHANGED}`
      )
      .all(now, now, scope, toAgent) as ChangedRow[];
    mirrorChanged(db, changed, now);
    return changed.length;
  })();
}

/**
 * Dismiss every still-`held` row addressed into a workspace, to any of its agents (Spec 2041:
 * the workspace was removed, so none of them will ever drain). Audit-preserving, as
 * {@link dismissHeldForAgent}: the rows stay as history, delivered rows are untouched, and a
 * remote row's accepted-once row is told `dismissed` in the same transaction. Returns the
 * number of rows dismissed.
 */
export function dismissHeldForWorkspace(
  db: Database.Database,
  workspacePath: string,
  now: number = Date.now()
): number {
  return db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE mailbox SET status = 'dismissed', release_hold = 0, updated_at = ?, resolved_at = ? WHERE ${SCOPE_MATCH} AND status = 'held' ${RETURNING_CHANGED}`
      )
      .all(now, now, workspacePath) as ChangedRow[];
    mirrorChanged(db, changed, now);
    return changed.length;
  })();
}

/**
 * The delayed sends not yet due, with the workspace each was sent from (Spec 2041: removing a
 * workspace cancels its agents' unsent mail). A remote row never has a `not_before`.
 */
export function listUndueSends(db: Database.Database, now: number = Date.now()): Array<{ id: string; fromWorkspace: string }> {
  return db
    .prepare(
      "SELECT id, from_workspace AS fromWorkspace FROM mailbox WHERE status = 'held' AND not_before > ? AND from_workspace IS NOT NULL ORDER BY created_at ASC, id ASC"
    )
    .all(now) as Array<{ id: string; fromWorkspace: string }>;
}

/**
 * Transition a held row to `dismissed` (operator-cleared via `afx inbox dismiss`).
 * The why-held reason is preserved for audit. Returns true if it transitioned;
 * a dismissed row is never delivered. Spec 1967: it clears `release_hold`, and a remote
 * row's accepted-once row is told `dismissed` in the same transaction.
 */
export function dismiss(db: Database.Database, id: string, now: number = Date.now()): boolean {
  return db.transaction(() => {
    const changed = db
      .prepare(
        `UPDATE mailbox SET status = 'dismissed', release_hold = 0, updated_at = ?, resolved_at = ? WHERE id = ? AND status = 'held' ${RETURNING_CHANGED}`
      )
      .all(now, now, id) as ChangedRow[];
    mirrorChanged(db, changed, now);
    return changed.length > 0;
  })();
}

/**
 * Count currently-`held` rows sharing `(workspacePath, supersedeKey)`. Cron reads
 * this immediately before {@link supersede} — with no `await` between the two calls,
 * so on better-sqlite3's synchronous, single-threaded handle the pair cannot
 * interleave with another run — to log an honest outcome: a newer run that finds a
 * prior held row of the same task reports `superseded`, otherwise `held`. The
 * `(supersede_key)` index keeps this cheap.
 */
export function countHeldWithKey(
  db: Database.Database,
  scope: MailScope,
  supersedeKey: string
): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM mailbox WHERE ${SCOPE_MATCH} AND supersede_key = ? AND status = 'held'`
    )
    .get(scope, supersedeKey) as { n: number };
  return row.n;
}

/** The held row sharing `(scope, supersedeKey)`, or null: {@link supersede} keeps it to one. */
export function findHeldWithKey(db: Database.Database, scope: MailScope, supersedeKey: string): DbMailbox | null {
  const row = db
    .prepare(`SELECT * FROM mailbox WHERE ${SCOPE_MATCH} AND supersede_key = ? AND status = 'held' ORDER BY created_at DESC LIMIT 1`)
    .get(scope, supersedeKey) as DbMailbox | undefined;
  return row ?? null;
}

/** When the last row sharing `(scope, supersedeKey)` was delivered; null when none was, or none is kept. */
export function lastDeliveredWithKey(db: Database.Database, scope: MailScope, supersedeKey: string): number | null {
  const { at } = db
    .prepare(`SELECT MAX(resolved_at) AS at FROM mailbox WHERE ${SCOPE_MATCH} AND supersede_key = ? AND status = 'delivered'`)
    .get(scope, supersedeKey) as { at: number | null };
  return at;
}

/**
 * Whether a notice about `toAgent` was already sent in its CURRENT episode (Issue #2182).
 * Read from the rows, so it holds across a Tower restart, which empties the drainer's in-memory
 * guard. An episode is an unbroken run in which the agent always has eligible held mail; it ends
 * the moment none is left. So the newest notice (keyed `noticeKey` in `noticeScope`, in ANY
 * status: held, delivered, superseded or dismissed) belongs to the current episode only if the
 * agent's eligible mail has covered every moment from that notice until now. Which row is the
 * OLDEST does not matter, so a later message that keeps the episode going after an earlier one
 * resolves keeps it told.
 *
 * A row covers from its {@link ESCALATION_START_SQL} until it resolved (still held: until now),
 * as {@link findStarvingAgents} counts it; never a notice row. A row held for release (Spec 1967)
 * leaves the set at a moment no column records, so it covers nothing while parked, and a released
 * one only from its release (its escalation start). Dismissing or delivering a parked row clears
 * its flag and records no release, so a FINISHED row from another Tower that was never released
 * may have been parked for any part of its life: it covers nothing. Each of these can find a gap
 * that was not there, so the error is one notice too many, never one too few. Gaps are found where they would begin: at
 * the notice itself, or where a covering row resolved.
 *
 * Terminal rows are pruned after the retention window, so a delivered notice is the record for
 * that long; once it is pruned the episode is told once more. `scope` is the agent's mail;
 * `noticeScope` is where the notice lives, which differs for the Machine Manager, whose notices
 * sit in each sender's workspace (Spec 2041).
 */
export function noticedThisEpisode(
  db: Database.Database,
  scope: MailScope,
  toAgent: string,
  noticeScope: MailScope,
  noticeKey: string
): boolean {
  const notice = db
    .prepare(`SELECT MAX(created_at) AS sentAt FROM mailbox WHERE ${SCOPE_MATCH} AND supersede_key = ?`)
    .get(noticeScope, noticeKey) as { sentAt: number | null };
  if (notice.sentAt === null) return false;
  const gap = db
    .prepare(
      `WITH covering AS (
         SELECT ${ESCALATION_START_SQL} AS since, resolved_at AS until FROM mailbox
          WHERE ${SCOPE_MATCH} AND to_agent = ?
            AND (supersede_key IS NULL OR supersede_key NOT LIKE ?)
            AND ${NOT_FROM_TOWER_OR_OWNER_SQL}
            AND release_hold = 0
            AND NOT (remote_tower_id IS NOT NULL AND resolved_at IS NOT NULL AND released_at IS NULL)
       ),
       moments AS (
         SELECT ? AS at
         UNION SELECT until FROM covering WHERE until >= ?
       )
       SELECT 1 AS found FROM moments m
        WHERE NOT EXISTS (SELECT 1 FROM covering c WHERE c.since <= m.at AND (c.until IS NULL OR c.until > m.at))
        LIMIT 1`
    )
    .get(scope, toAgent, `${NOTICE_SUPERSEDE_PREFIX}%`, notice.sentAt, notice.sentAt);
  return gap === undefined;
}

/**
 * Replace the held row sharing `(workspacePath, supersedeKey)` — if any — with a
 * fresh held row carrying the same key, atomically. Only `held` rows are
 * superseded (a delivered/dismissed row is untouched), so a newer cron run
 * collapses a stale backlog without disturbing history. When no held row matches,
 * this is just an enqueue. Returns the newly-enqueued replacement row.
 */
export function supersede(
  db: Database.Database,
  scope: MailScope,
  supersedeKey: string,
  input: EnqueueInput,
  now: number = Date.now()
): DbMailbox {
  const run = db.transaction(() => {
    db.prepare(
      // Local rows only, as for dismissHeldWithKey: no remote row is ever superseded (Spec 1967).
      `UPDATE mailbox SET status = 'superseded', updated_at = ?, resolved_at = ? WHERE ${SCOPE_MATCH} AND supersede_key = ? AND status = 'held' AND remote_tower_id IS NULL`
    ).run(now, now, scope, supersedeKey);
    return enqueue(db, { ...input, workspacePath: scope, supersedeKey }, now);
  });
  return run();
}

/**
 * Delete terminal rows (delivered/superseded/dismissed) whose `resolved_at` is
 * older than `retentionDays`. Held rows are never removed — the `status != 'held'`
 * and `resolved_at IS NOT NULL` guards make that impossible even if a held row
 * somehow carried a stale timestamp. Returns the number of rows deleted.
 *
 * Spec 1967: a remote row's accepted-once row is not deleted with it. It outlives the
 * mailbox row by design, until its own expiry, so a duplicate is still answered after this
 * retention (which may be shorter than 30 days) has removed the row.
 */
export function pruneTerminal(
  db: Database.Database,
  retentionDays: number,
  now: number = Date.now()
): number {
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
  const info = db
    .prepare(
      "DELETE FROM mailbox WHERE status != 'held' AND resolved_at IS NOT NULL AND resolved_at < ?"
    )
    .run(cutoff);
  return info.changes;
}
