/**
 * Mailbox delivery orchestration (Spec 1313, Phase 4).
 *
 * The single gate-checked delivery path: **persist → serialize → gate → deliver |
 * hold**. Both the send request (`handleSend`, after it enqueues) and the periodic
 * backstop drainer route every GATED delivery through {@link deliverAgentMail}, so for
 * gate-checked delivery a message body reaches a PTY in exactly one place — and only
 * onto a prompt the render-gate has proven empty. This is what eliminates corruption by
 * construction for that path: a message can never fuse with a draft, because it is never
 * delivered while one exists; and there is no force path.
 *
 * TWO deliberate exceptions write a body OUTSIDE this path, both explicit human
 * gate-bypasses documented at their `tower-routes.ts` call sites: immediate `--interrupt`
 * (Ctrl+C then the message) and `--escape` (a bare ESC). They are the operator's "I am at
 * this terminal now" actions — every autonomous/scheduled/held send, by contrast, delivers
 * through this gate.
 *
 * They are no longer on a DISJOINT lock, though (Issue #1365). This path's write edge takes
 * the same per-terminal submission lock (`session-submit.ts`) those bypasses take, as a leaf
 * inside the per-agent serializer below — so a `^C`/ESC can no longer land inside a
 * delivery's own text→Enter window, clear or truncate the composer, and leave the row marked
 * `delivered` for a message the agent never saw whole. Lock order is always per-agent →
 * per-terminal; see `session-submit.ts` for the full boundary, including what the lock does
 * NOT cover.
 *
 * This module replaces the in-memory `SendBuffer` (retired in this phase): held
 * messages now live in the durable `mailbox` table, so nothing is lost to a Tower
 * crash/restart, and shutdown no longer force-flushes onto the line.
 *
 * Everything the delivery logic touches at the edges — resolving the live session
 * for an agent, resolving its classifier profile (incl. the wrapped-launch
 * fallback), running the gate, writing, broadcasting — is injected via
 * {@link DeliveryPorts}, so the orchestration is unit-testable without a live Tower.
 */

import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  findHeldForAgent,
  getById,
  listHeld,
  markDelivered,
  setHeldVerdict,
  pruneTerminal,
  findEscalatable,
  markEscalated,
  markEscalatedDelivered,
  findStarvingAgents,
  holdForRelease,
  recentDeliveredHeads,
  type MailScope,
} from '../db/mailbox.js';
import { PEER_MIN_RETENTION_DAYS, prunePeerStorage } from '../peer/store.js';
import type { DbMailbox, MailboxGateDetail, MailboxReason } from '../db/types.js';
import type { GateProfile, GateVerdict } from './render-gate.js';
import { writeStrategyForApp, type PacedSubmitResult, type WriteStrategy } from './message-write.js';
import { KeyedSerializer, type WithinResult } from './write-queue.js';
import { FRAME_MARKER } from '../utils/message-format.js';
import { formatVerdict, isUnverifiableVerdict, isUnverifiedScreen, TOWER_FRAME_DETAIL } from '@cluesmith/codev-sdk/hold-verdict';

/**
 * The structural view of a live PTY session the delivery path needs. `PtySession`
 * satisfies this (ringBuffer + info getter + the Spec 1313 identity getters +
 * write); tests pass a fake. Kept minimal and structural so the module never
 * imports the terminal layer.
 */
export interface DeliverySession {
  /**
   * The live terminal/session id — the key of the per-terminal submission lock the write
   * edge takes (Issue #1365). `PtySession` already carries it; a test double MUST supply a
   * real, distinct one, and {@link submitMessagePaced} throws if it is missing rather than
   * letting every lock collapse onto a single `undefined` key.
   */
  readonly id: string;
  /**
   * The session's MONOTONE cumulative output-byte counter (Spec 1313 render-gate round 2) —
   * the gate's change token. It advances on ANY new output and NEVER decreases, so two samples
   * that match prove the classified screen is byte-for-byte unchanged. This replaces the old
   * `currentSeq:partialBytes` pair, which was non-monotone once #1205 capped the ring's partial:
   * a `trimPartial` makes `partialBytes` FALL, so two distinct screens could produce the same
   * token and alias a stale memoized verdict. The delivery path samples it around the async
   * classify to re-validate the screen hasn't moved (a keystroke landing mid-classify) before
   * writing onto it, and the drainer memoizes the gate verdict on it so a STATIC screen is
   * classified once, not re-checked every backstop tick (see {@link ringToken} and
   * {@link MailboxDrainer}). `PtySession` exposes it (sourced from `RingBuffer.bytesWritten`).
   */
  readonly bytesWritten: number;
  /**
   * Epoch ms of the session's most recent OUTPUT byte (Issue #1573 settle-before-write).
   * `PtySession` tracks it at the same chokepoint that feeds the ring and the gate mirror.
   * The delivery path requires a quiet interval here before it writes: the render gate
   * proves a screen IS a clean prompt, but says nothing about whether it is still being
   * PAINTED — a composer that repainted 1 ms ago classifies identically to one idle a
   * minute, and writing into a settling composer is what ate the leading bytes in #1521.
   */
  readonly lastDataAt: number;
  /**
   * The session's MONOTONE cumulative INPUT-change counter (Issue #1473) — the input-side twin
   * of {@link bytesWritten}, and the half of the gate's change token that a keystroke moves.
   *
   * `bytesWritten` counts OUTPUT, so until this existed a human keystroke landing in the
   * gate→write window moved nothing the gate compared: both samples agreed, the verdict stayed
   * CLEAN, and the message fused into the draft the human had started. Folding this into
   * {@link ringToken} closes that, and — the case that earns it on its own — stops a memoized
   * CLEAN verdict from being reused across a keystroke, which a token of output alone cannot
   * see because PTY input does not advance the ring.
   *
   * REQUIRED, not optional, and test doubles must supply a real number: an optional field would
   * let production compile a port that silently reads "no input ever" while presenting as a
   * working gate.
   */
  readonly inputSeq: number;
  /**
   * Epoch ms of the session's most recent HUMAN input (Issue #1473) — the input-side twin of
   * {@link lastDataAt}, and the only signal that can see input which landed BEFORE the gate
   * sampled anything and has not been echoed yet. No counter comparison can catch that case:
   * both samples agree, correctly, and the classifier reads a genuinely empty composer because
   * the character is still in flight to the TUI. `0` on a session that has never had input,
   * which reads as settled.
   */
  readonly lastInputAt: number;
  readonly info: { cols: number; rows: number };
  readonly command: string;
  readonly launchArgs: string[];
  readonly cwd: string;
  /**
   * Whether input can reach the process right now (Spec 1313 iter-1 review). A
   * shellper-backed session whose socket died still reports status 'running' until
   * teardown, and writes to it are silently dropped (#1198) — `PtySession.writable`
   * checks the live connection, not just status. The delivery path re-checks this at
   * the write instant so a torn-down PTY holds the row (spec: "an errored PTY write
   * leaves the row held") instead of being marked delivered off the paced-write timer.
   */
  readonly writable: boolean;
  /**
   * Epoch ms at which Tower adopted this session's already-running process after a restart (Issue
   * #2505), when it seeded its screen copy from a cut of the process's replay; absent or null for a
   * session Tower started. Until output arrives after it ({@link drawnSinceAdopt}), the copy is only
   * what that replay could rebuild, so the liveness mark does not count it ({@link REATTACH_GRACE_MS}).
   */
  readonly adoptedAt?: number | null;
  /**
   * Whether the app has output since that adopt (Issue #2505), set by the output itself rather than
   * read off two clocks, so a draw in the adopt's own millisecond counts. Absent reads as not yet.
   */
  readonly drawnSinceAdopt?: boolean;
  write(data: string): boolean;
}

/**
 * Why a gated write abandoned inside the per-terminal lock (Issue #1365), decided by
 * {@link deliverAgentMail}'s precheck at the write instant rather than before the lock.
 */
export type WriteAbort =
  /**
   * Re-hold the row for this reason and retry on a later clean pass.
   *
   * `detail` carries the gate detail when the in-lock refusal has one to give (Issue #1473's
   * `recent-input`); absent/null keeps the detail-nulling behaviour every other refusal wants.
   * `retryAfterMs` is set when the refusal clears on a known interval of its own — an input
   * settle, or a composer redraw — see {@link DeliveryOutcome.retryAfterMs}.
   */
  | { kind: 'hold'; reason: MailboxReason; detail?: MailboxGateDetail | null; retryAfterMs?: number }
  /** The row was dismissed/superseded under us — a terminal state, so it must NOT be re-held. */
  | { kind: 'row-resolved' };

/** Outcome of the gated write edge. See {@link PacedSubmitResult}. */
export type WriteResult = PacedSubmitResult<WriteAbort>;

/** Broadcast frame for a delivered message (the dashboard/inbox message event). */
export interface DeliveredBroadcast {
  type: 'message';
  from: { project?: string; agent?: string };
  /** `project` is absent for machine-scope mail, to the Machine Manager (Spec 2041). */
  to: { project?: string; agent: string };
  content: string;
  metadata: { source: 'mailbox' };
  timestamp: number;
}

/** Injected edges — everything the orchestration calls into the live system through. */
export interface DeliveryPorts {
  /** The currently-live session for an agent, or null when no PTY is live (→ held `no-live-pty`). */
  getSessionForAgent(scope: MailScope, toAgent: string): DeliverySession | null;
  /**
   * The classifier profile for a session (incl. wrapped-launch resolution, and the harness the
   * owner's config names for the agent addressed — Issue #2083), or null (→ held `no-profile`).
   */
  resolveProfile(session: DeliverySession, scope: MailScope, toAgent: string): GateProfile | null;
  /**
   * The render-gate: classify the session's CURRENT screen against a profile (Spec 1313
   * render-gate round 2). The live binding reads the session's persistent {@link SessionScreen}
   * mirror and runs the classifier on its bounded viewport — no whole-ring re-render, so the
   * capped ring can no longer hand the gate a torn frame. A session with no mirror yet (no
   * output) classifies not-clean (`no-composer-marker`), exactly as an empty replay always did.
   */
  classify(session: DeliverySession, profile: GateProfile): Promise<GateVerdict>;
  /**
   * A fingerprint of the session's composer REGION as rendered right now (Issue #1664) — the
   * signal that replaced whole-screen output quiescence as the "has it stopped being painted?"
   * test. See `composerRegionFingerprint` for what it covers; `null` means no composer region
   * could be located, which every caller here treats as MOVED (fail-toward-hold).
   *
   * SYNCHRONOUS, deliberately. Its second consumer is the in-lock precheck, which runs inside
   * the per-terminal submission lock immediately before the first byte and cannot await. The
   * live binding therefore reads the gate mirror without flushing its parser; the cost is one
   * parse turn of lag, and the caller's stability requirement — the region unchanged across two
   * samples a settle apart — is what carries the safety.
   *
   * REQUIRED, not optional, for the reason {@link DeliverySession.inputSeq} is: an optional
   * port would let production compile a binding that silently answers "the composer never
   * moves" while presenting as a working gate.
   */
  composerFingerprint(session: DeliverySession, profile: GateProfile): string | null;
  /**
   * Ask the app to redraw its screen once, for a screen the gate could not verify (Issue #2164).
   * The live binding shrinks the terminal by a row and restores it, at most once per Tower
   * attach and only while the gate has read no composer on the screen since Tower adopted the
   * session from its process's replay (Issue #2199: output alone does not count); at any other
   * time it does nothing, and says why in Tower's log once per hold, with a masked description
   * of the screen read under `profile` (Issue #2199: which anchor failed, never text). Resolves `true` when it
   * changed the terminal's size (so the screen may now differ and is worth reading again),
   * `false` when it did nothing. Writes no byte to the app's input. Optional so that test ports need not model
   * it; a port without it never nudges.
   */
  requestRepaint?(session: DeliverySession, profile: GateProfile): Promise<boolean>;
  /**
   * Write a formatted message (text + Enter, unless `noEnter`) to the session as ONE
   * submission on the session's per-terminal lock, and report what actually happened.
   * Resolves only once the paced write — trailing Enter included — has completed.
   *
   * The delivery `await`s it for two reasons: (1) completion chaining — the per-agent
   * serializer holds the line until the submit is entirely on the wire, so the next
   * delivery never starts mid-write; (2) the result gates markDelivered — anything but
   * `written` must never be reported as delivered (Spec 1313 integration review — the
   * silent-loss finding; Issue #1365 extended the same rule to in-lock refusals).
   *
   * `precheck` is invoked by the binding INSIDE the lock, immediately before the first
   * byte, and returning non-null aborts with nothing written. It exists because taking
   * the lock alone would only move the race: a delivery that classified a clean screen
   * and then waited behind another submission would write onto the screen that
   * submission just changed. All of the reason authority stays here in the delivery
   * module — the binding only relays the verdict.
   */
  writeMessage(
    session: DeliverySession,
    formattedMessage: string,
    noEnter: boolean,
    precheck: () => WriteAbort | null,
    /**
     * Issue #1567: how the frame is put on the wire (bracketed paste + chunking, or the
     * per-line opt-out), resolved from the recipient's gate profile. Optional so unit fakes
     * written before #1567 keep compiling; the live binding forwards it.
     */
    strategy?: WriteStrategy,
  ): WriteResult | Promise<WriteResult>;
  /** Emit the delivered-message broadcast frame. */
  broadcast(frame: DeliveredBroadcast): void;
  /**
   * Fire the SSE `overview-changed` event so the held-count indicator refetches (Spec
   * 1313, Phase 7). Called whenever the held SET changes via this module — a delivery
   * here removes a held row; the other transitions (hold/supersede/dismiss) fire it
   * from their own call sites. Cheap and idempotent (it only triggers a refetch), so an
   * extra fire is harmless. A no-op in unit fakes. `workspacePath` scopes the broadcast to the
   * workspace whose held set changed, so only that workspace's views refetch (Issue #2036);
   * omitted for a change spanning workspaces. Machine scope (`null`, Spec 2041) is no one
   * workspace's, so its broadcast goes unscoped, like an omitted one.
   */
  onHeldStateChange(workspacePath?: MailScope): void;
  /**
   * Fire the SSE `mailbox-escalation` event when a held row crosses the escalation age
   * (Spec 1313, Phase 7). VISIBILITY ONLY — the caller never delivers as a result. A
   * no-op in unit fakes.
   */
  onEscalation(info: EscalationInfo): void;
  /**
   * Raise the liveness-telemetry diagnostic when an agent's mail has been held
   * `no-profile` for a sustained streak (Spec 1313, Phase 7 — spec line 91). The pure
   * module just reports the streak crossing; the live binding applies the spec's "with
   * recent output" condition (only a session actively producing output is a genuinely
   * broken/unknown classifier worth alarming) and does the loud log + broadcast. A
   * no-op in unit fakes.
   */
  onLiveness(info: LivenessInfo): void;
  /**
   * Raise a starvation notice to a starving agent's OWNER (Spec 1313 round 3, change 3).
   * Fired once per episode when the agent's oldest eligible held row has been stuck past the
   * owner-notice threshold. The live binding resolves the recipient architect (spawning →
   * workspace `main` → first-registered, mirroring `afx send architect`) and enqueues ONE
   * coalesced (supersede-keyed), gate-delivered mailbox row — never a force path. An agent that
   * is itself an architect is noticed only for a screen the gate cannot verify, and to the
   * workspace's front door (Issue #1897); never to itself, whose mailbox is the starved one.
   * OPTIONAL: unit fakes that don't exercise the notice omit it, so the drainer calls it via `?.`.
   *
   * RETURNS `true` iff this episode has its notice: enqueued now, or already by an earlier Tower
   * lifetime (Issue #2182, read from the notice rows); `false` on a no-op (recipient is itself
   * an architect, or no architect is registered yet). The drainer only records the agent as
   * notified on `true` — a no-op must NOT arm the once-per-episode guard, or the alarm would be
   * suppressed for the whole episode even after an architect later registers (it retries each
   * tick until one enqueues).
   */
  escalateHeldToOwner?(info: HeldOwnerNoticeInfo): boolean;
  /**
   * Clear (dismiss) any pending owner notice for an agent whose eligible held set has drained
   * (Spec 1313 round 3) — the starvation is over, so the alarm is moot. A no-op on an
   * already-delivered notice. OPTIONAL, like {@link escalateHeldToOwner}.
   */
  clearHeldOwnerNotice?(scope: MailScope, toAgent: string): void;
  /**
   * Begin watching for evidence that a message actually LANDS on the receiving terminal
   * (Issue #1573). Called with the normalized needle from {@link echoNeedle} immediately
   * BEFORE the write; the returned {@link EchoWatch} is consulted AFTER `markDelivered`
   * (Issue #1584 — the delivery is committed first, so verification cannot leave the row in a
   * re-writable state), and its answer becomes the `verified` report, not a retry decision.
   *
   * This is the only end-to-end evidence the delivery path has. Everything upstream of it
   * proves the bytes were QUEUED, never that the terminal absorbed them: `session.write`
   * returns true whenever the socket object is connected, so a receiving composer that ate
   * the leading bytes (#1564) still produced a clean `written`, and the row was marked
   * delivered for a message the agent never saw whole.
   *
   * Split into watch-then-verify rather than a single after-the-fact check because mere
   * PRESENCE of the header proves nothing (CMAP round 1 — codex): a prior attempt's echo
   * sits in the same scrollback, so a redelivery whose bytes were swallowed would match the
   * copy the FIRST attempt left behind and be certified. The watch samples what the screen
   * already showed, so verification can require evidence the write itself produced.
   *
   * DELIBERATELY NARROW: presence of the header line, nothing else. No screen diffing, no
   * repair, no per-harness branches. A negative therefore means "could not confirm", not
   * "definitely lost".
   *
   * What the caller does with a negative CHANGED in Issue #1584: it no longer holds the row for
   * redelivery. The bytes are already out, so a redelivery is a re-injection — and because the
   * residuals below recur for the same message every time, holding produced an unbounded loop
   * (#1583). The row is committed as delivered, flagged `escalated`, and reported to the sender
   * as `verified: false`. This watch is evidence for a REPORT, never a retry decision.
   */
  watchEcho(session: DeliverySession, needle: string): Promise<EchoWatch>;
  /**
   * Did the message just written LEAVE the input line after its Enter (Issue #2427)? Asked after the
   * echo check has seen the message arrive, of every delivery with an Enter. Resolves `true` once the
   * input box has been read free of every one of `evidence` (normalized text: the frame's header, its
   * last words, the paste placards) twice in a row, and `false` when that is not seen within a short
   * bounded wait: the frame is still on the line, or no input box could be read.
   *
   * The echo check alone answered "delivered" for a frame whose Enter did nothing: the header is on
   * the input line as soon as it is typed or pasted, before any Enter. A `false` here is reported
   * (`not-submitted`), never retried: the bytes are out (#1584).
   *
   * Optional so that unit fakes with no screen need not model it; a port without it makes no claim
   * either way, as before this existed. The live binding always provides it.
   */
  confirmSubmitted?(session: DeliverySession, profile: GateProfile, evidence: readonly string[]): Promise<boolean>;
  /**
   * Spec 1967: may this REMOTE row be delivered now? Asked at the delivery instant of every
   * row from another Tower, because the switch and the grants can change while it is held.
   * False when the switch is off or no grant admits the delivery any longer (or a grant now
   * holds it), and the row then moves to held for release instead of being written. Always
   * true for a row its owner released (`released_at`): that is the owner's decision.
   */
  remoteDeliveryAllowed(row: DbMailbox): boolean;
  /**
   * Raise a human-visible notice for a delivery whose write completed but whose echo never
   * confirmed (Issue #1584). The row is marked `delivered` + `escalated`, and a DELIVERED row
   * is invisible to every held-scoped surface — `afx inbox`, the held-count indicator,
   * `heldSummaryForWorkspace` — so without this the only trace of an unconfirmed delivery is a
   * log line. That is fine for an interactive `afx send` (the sender gets `verified: false`)
   * and not fine for a cron or backstop delivery, which has no sender waiting.
   *
   * Deliberately NOT `onEscalation`: that event means "held past the escalation age" and its
   * binding says so in its title, which would be a false statement about a delivered row.
   *
   * Metadata only (no message body), per the spec's redaction rule. OPTIONAL, so unit fakes
   * that do not exercise it may omit it.
   */
  onUnverifiedDelivery?(info: UnverifiedDeliveryInfo): void;
  /**
   * Tower log line. `level` defaults to `INFO`; the delivery path passes `WARN` for the one
   * case an operator must be able to find after the fact — a delivery whose echo never
   * confirmed (Issue #1584), which is recorded as delivered rather than re-written.
   */
  log(message: string, level?: 'INFO' | 'WARN'): void;
  now(): number;
}

/**
 * Metadata for a starving agent whose owner should be alarmed (Spec 1313 round 3, change 3).
 * Carries NO message body (metadata only, per the redaction rule) — the live binding formats a
 * human notice naming the agent, its held count, how long it has been stuck, and the remedy.
 */
export interface HeldOwnerNoticeInfo {
  /**
   * The starving agent's workspace (the notice is enqueued within it), or null for the Machine
   * Manager (Spec 2041), whose senders are told instead.
   */
  workspacePath: MailScope;
  /** The starving agent: a builder id, or an architect's name (Issue #1897). */
  toAgent: string;
  /** Its current why-held reason (busy/no-profile/no-live-pty), if the gate set one. */
  reason: MailboxReason | null;
  /**
   * The gate detail behind a `busy` reason (Issue #1482), if one is recorded. This is what
   * decides WHICH notice the owner gets: `user-text` means a human is legitimately at the
   * composer (it will clear when they finish), while `no-region-end`/`no-composer-marker`
   * means the classifier cannot verify the composer at all and the mail will never deliver
   * on its own. Different situations, different remedies, so different wording.
   */
  detail: MailboxGateDetail | null;
  /** How long the oldest eligible held row has been stuck, in ms. */
  ageMs: number;
  /** How many eligible held rows are backed up for the agent. */
  heldCount: number;
  /**
   * How many CONSECUTIVE not-clean gate checks this agent's mail has seen (Issue #1482) — the
   * drainer's existing per-agent streak, not new state. It turns "held ~7m" into "held ~7m,
   * re-confirmed across 41 checks", which is the difference between a plausible pause and a
   * composer that is genuinely, continuously occupied. 0 when no streak is being tracked
   * (e.g. a notice pass on a Tower that just restarted).
   */
  streak: number;
}

/**
 * A sustained classifier-stuck hold streak for an agent — carried to the liveness-telemetry
 * binding (Spec 1313, Phase 7). Metadata only (no body): the diagnostic names the agent,
 * how many consecutive checks failed to classify, and the verdict at the crossing, so a
 * broken/unknown classifier is discoverable rather than silent.
 */
export interface LivenessInfo {
  /** null for machine scope: the Machine Manager (Spec 2041). */
  workspacePath: MailScope;
  toAgent: string;
  /** Consecutive not-clean checks at the moment the streak crossed the threshold. */
  streak: number;
  /**
   * The held verdict at the crossing (Issue #2015): `no-profile` (no profile matches the app)
   * or `busy` with a can't-verify gate `detail` (a profile matched, but its composer is not on
   * the screen). The warning names whichever it was; they point at different fixes.
   */
  reason: MailboxReason | null;
  detail?: DeliveryDetail;
  /**
   * Set when every one of those checks found no input box on a recognized app's screen (Issue
   * #2214), and so not when some of them were `no-profile`, which looked at no screen.
   */
  noInputBox?: true;
}

/**
 * Metadata for a delivery that completed its write but could not be confirmed on the receiving
 * terminal (Issue #1584). Ids and addresses only — no message body, per the spec's redaction
 * rule — since this rides the SSE bus to the dashboard's notification surface.
 */
export interface UnverifiedDeliveryInfo {
  /** null for machine scope: the Machine Manager (Spec 2041). */
  workspacePath: MailScope;
  toAgent: string;
  mailboxId: string;
  /** The terminal the bytes were written to, for correlating against its transcript. */
  terminalId: string;
  /**
   * Why it could not be confirmed (Issue #1473) — the notification text branches on it, since
   * "its header never appeared on that screen" is a false statement about a delivery whose
   * header DID appear and whose tail was eaten by a human keystroke.
   */
  cause: UnverifiedCause;
}

/**
 * Metadata for a held row that has crossed the escalation age. Carries NO message body
 * (ids + metadata only, per the spec's redaction rule) — this rides the SSE bus to the
 * dashboard/VSCode indicator, which is count/attention only.
 */
export interface EscalationInfo {
  /** null for machine scope: the Machine Manager (Spec 2041). */
  workspacePath: MailScope;
  toAgent: string;
  mailboxId: string;
  /** How long the row had been held when it escalated, in ms. */
  ageMs: number;
  reason: MailboxReason | null;
  /**
   * The gate detail behind a `busy` reason (Issue #1482), read off the row. Null for a
   * non-gate hold. Carried onto the SSE payload so a dashboard/VSCode toast can say WHY the
   * row is stuck, not merely that it is.
   */
  detail: MailboxGateDetail | null;
}

/**
 * A hold's diagnostic detail as this module reports it: the render gate's own verdict details,
 * plus two the delivery path decides for itself: `'recent-input'` (Issue #1473), read from the
 * session's input signals rather than from anything on the screen, and `'composer-redraw'`
 * (Issue #1664), read from the composer region's stability across samples — a property no
 * single classify can see.
 *
 * Both stay inert in {@link isUnverifiableVerdict} by construction: that predicate is an
 * allow-list of the two can't-verify details, so a value it does not name can never escalate.
 * They must stay outside it — `'recent-input'` is the same self-clearing "a human is at the
 * line" class as `user-text` and escalating it would false-alarm on every ordinary typist, and
 * `'composer-redraw'` clears one settle after the composer stops moving.
 *
 * A third, {@link TOWER_FRAME_DETAIL} (Issue #2427), renames a `user-text` verdict whose line
 * starts with a message Tower delivered to that agent ({@link framesLeftOnLine}). It is outside
 * {@link isUnverifiableVerdict} too, since the gate read that screen fine; it reaches the owner by
 * its own rule instead (reported at once: {@link MailboxDrainer.isPastReporting}).
 */
export type DeliveryDetail = GateVerdict['detail'] | 'recent-input' | 'composer-redraw' | typeof TOWER_FRAME_DETAIL;

/** Outcome of one delivery pass over an agent's held mail. */
export interface DeliveryOutcome {
  /** Row ids delivered this pass — 0 or 1 (one message per clean gate; its Enter makes the line busy). */
  delivered: string[];
  /** When nothing was delivered, why the agent's mail stays held; null if delivered or the mailbox was empty. */
  reason: MailboxReason | null;
  /**
   * Issue #1584: whether the delivered message's header was actually SEEN on the receiving
   * terminal. Present only when a delivery happened AND the message had a needle worth
   * matching ({@link echoNeedle}) — `true` when the echo confirmed, `false` when it did not.
   * Absent means verification was skipped (a body with no distinctive first line) or nothing
   * was delivered, and reads exactly as it did before this field existed.
   *
   * A `false` is "could not confirm", never "definitely lost". The row is delivered and
   * flagged `escalated` either way, because a completed write must never be re-written — the
   * #1573 hold-and-redeliver it replaces is what re-injected one message dozens of times
   * (#1583). This field is how the sender is told, instead.
   */
  verified?: boolean;
  /**
   * The gate's internal detail when a `busy` hold came from the render-gate (Spec 1313
   * render-gate hardening) — telemetry only. Distinguishes a legitimately-occupied line
   * (`user-text`, a human present) from a classifier that CANNOT verify the composer
   * (`no-region-end`/`no-composer-marker` = a drifted profile or an unrenderable frame),
   * which {@link MailboxDrainer.recordStreak} escalates to liveness telemetry. Absent
   * for non-gate holds (`no-live-pty`/`no-profile`) and deliveries.
   */
  detail?: DeliveryDetail;
  /**
   * Why a completed delivery could not be confirmed (Issue #1473). Present only alongside a
   * delivery that was flagged — absent means confirmed, or not verifiable in the first place.
   *
   *   - `'input-raced'` — human input landed on the terminal DURING the paced write, so the
   *     body may have been truncated (`^U`/`^W`/`^C`) or submitted early (their Enter);
   *   - `'no-echo'` — the write completed but the message's header never appeared on screen;
   *   - `'not-submitted'` (Issue #2427) — the header appeared, but the message was not seen to
   *     leave the input line after its Enter, or was later found back on it.
   *
   * `'input-raced'` WINS when both are true: it names the more actionable remedy, and a missing
   * echo is often just the downstream symptom of the race.
   *
   * Deliberately NOT overloaded onto {@link verified}, which would make one field mean two
   * different things — and the input-raced case frequently has `verified: true` (the header did
   * land; it was the tail that was lost), which is exactly why the sender was being told plain
   * "Message delivered" for it.
   */
  unverifiedCause?: UnverifiedCause;
  /**
   * Present when this pass held on a signal that clears by ITSELF after a known interval — the
   * terminal's recent input (Issue #1473: the ms after which {@link inputSettled} would pass) or
   * the composer still being repainted (Issue #1664: the ms after which the current region
   * sample counts as stable). The drainer arms one coalesced, generation-guarded re-drain for
   * it, so the row delivers roughly one settle after the movement stops rather than on the next
   * 1.5 s backstop tick. Which of the two it was is in {@link detail}.
   *
   * It is not a speculative optimisation: the `'submit'` fast trigger fires SYNCHRONOUSLY from
   * `stopComposing`, and the drain it schedules runs in a microtask — so at that pass
   * `lastInputAt` is always `now`, and the submit trigger is now provably always held. Without
   * the re-drain, pressing Enter to clear the line would reliably cost a full backstop period.
   * It also shortens the escalation-blind hold below from "forever" to "one settle".
   */
  retryAfterMs?: number;
}

/**
 * Why a committed delivery is flagged unconfirmed (Issue #1473) — carried to every operator
 * surface, the SENDER included. Before this, `tower-routes` surfaced only `verified` and the
 * CLI warned only on `verified === false`, so the truncation case this exists for — where the
 * header landed and `verified` is `true` — reported an unqualified success to the one human who
 * was standing there.
 */
export type UnverifiedCause = 'no-echo' | 'input-raced' | 'not-submitted';

/**
 * A gate outcome the render gate CANNOT bound to a decision — an unrecognized app
 * (`no-profile`) or a recognized app whose composer region can't be found
 * (`no-region-end`/`no-composer-marker` = a drifted TUI layout or an unrenderable #1047
 * ring). A sustained streak of these means the mail will NEVER deliver on its own, so it
 * is the class {@link MailboxDrainer.recordStreak} escalates to liveness telemetry; a
 * `busy`/`user-text` streak is deliberately excluded (a human legitimately at the line).
 * Shared by `recordStreak` and the cooldown branch of {@link MailboxDrainer.tick} so a
 * skipped tick and a real pass agree on what counts as classifier-stuck (CMAP round 3).
 *
 * This is the POLICY-side name for the same question `isUnverifiableVerdict` answers for the
 * presentation surfaces, so it delegates rather than restating the rule (maintainer review,
 * PR #1604). Two copies of "which verdicts never clear on their own" is one edit away from an
 * escalation policy and an operator-facing remedy disagreeing about the same row. The wrapper
 * is kept rather than collapsed to a single function because the two callers want different
 * types: this one is typed on the DB/gate unions and reads naturally beside the escalation
 * policy it serves, while the shared predicate takes the plain strings the CLI, the dashboard
 * and the VS Code toast actually hold.
 */
function isClassifierStuck(
  reason: MailboxReason | null,
  detail: DeliveryDetail | undefined
): boolean {
  return isUnverifiableVerdict(reason, detail);
}

/**
 * How long the receiving session's screen must have been QUIET before a gated delivery may
 * write onto it (Issue #1573).
 *
 * The render gate answers "is this a clean prompt?" and nothing else — it has no stability
 * requirement, so a composer captured 1 ms into its post-turn repaint passes exactly like one
 * idle for a minute. Writing into that window is how #1521's leading bytes were eaten
 * (`[USER via VS Code]` arriving as `ER via VS Code`). The quiescence drain trigger happened to
 * be safe because it only fires after an output-idle debounce; the request path (`handleSend`'s
 * immediate delivery attempt) and the `'submit'` fast trigger had no such gap. This gives all
 * three the same floor.
 *
 * A hold here is cheap and self-correcting: the backstop drainer retries on its existing
 * schedule, so the cost of being early is at most one tick of latency.
 */
export const SETTLE_BEFORE_WRITE_MS = 250;

/**
 * A pre-write sample of the receiving terminal, plus the confirmation that the write added
 * something to it (Issue #1573). Returned by {@link DeliveryPorts.watchEcho}.
 */
export interface EchoWatch {
  /**
   * Did the message's header appear on the terminal as a result of the write this watch was
   * opened for? Bounded — it waits a short interval and then answers false, which the caller
   * treats as "could not confirm" and REPORTS (Issue #1584): the row is delivered and flagged,
   * never re-written. Callable more than once; each call opens a fresh window against the same
   * pre-write sample, and the delivery path uses a second one to give a slow renderer more time
   * without putting a byte on the line.
   */
  verify(): Promise<boolean>;
}

/**
 * Has the session's screen been quiet long enough to write onto (Issue #1573)?
 *
 * Phrased as a positive `>=` rather than a negated `<` so that a session carrying no usable
 * timestamp — the comparison yields NaN, and every NaN comparison is false — reads as NOT
 * settled and holds. An unknown screen age is exactly the case that must not be written into.
 */
function settled(ports: DeliveryPorts, session: DeliverySession): boolean {
  return ports.now() - session.lastDataAt >= SETTLE_BEFORE_WRITE_MS;
}

/**
 * One session's last observation of its composer region (Issue #1664) — the second sample the
 * stability test compares against.
 *
 * Keyed by the live session OBJECT in a WeakMap, for the same reason {@link CachedVerdict}
 * carries a session identity: a replacement `PtySession` for the same agent is a different
 * object, so it cannot inherit its predecessor's stability claim, and the entry is collected
 * with the session rather than needing a prune. It is module state rather than a port because
 * every caller must share it — the request path, the backstop drainer and the cron path all
 * deliver to the same terminals, and a per-caller record would mean each of them separately
 * waiting for its own second sample.
 */
interface ComposerSample {
  fingerprint: string;
  /** When this fingerprint was FIRST observed — the stability clock starts here, not at the last sample. */
  since: number;
  /** When it was LAST observed — how the chain of observations is proven to have no long gap. */
  at: number;
}
const composerSamples = new WeakMap<DeliverySession, ComposerSample>();

/**
 * The longest gap between two observations that can still be treated as ONE continuous run of
 * the composer holding still (Issue #1664).
 *
 * Two equal fingerprints far apart in time prove nothing on their own: between them the
 * composer could have changed and changed back, which is exactly #1521's turn-end redraw. An
 * agent with no held mail is not sampled at all, so without this bound a sample taken minutes
 * ago would authorise an immediate write onto a composer that had just been repainted —
 * observed in the #1664 acceptance harness, where consecutive trials reused a stale sample and
 * delivered on their very first pass.
 *
 * Set above the drainer's 1.5 s backstop so an ordinary chain of passes always counts as
 * continuous, and the delivery of a held row never depends on a faster trigger existing. In
 * practice the gap is far smaller: a `composer-redraw` hold carries a `retryAfterMs`, so the
 * next observation lands about a settle later.
 */
export const MAX_COMPOSER_SAMPLE_GAP_MS = 2_000;

/**
 * Record the composer region as it looks now, and answer whether it has been UNCHANGED for at
 * least {@link SETTLE_BEFORE_WRITE_MS} (Issue #1664).
 *
 * This is the composer-scoped replacement for {@link settled}. The render gate proves the
 * composer is EMPTY; this proves it has stopped being PAINTED, which is the property #1521
 * actually needed and #1573 approximated with whole-screen output quiescence. The
 * approximation is what this issue exists to remove: measured on a real streaming claude PTY,
 * the screen repainted a median of 8 times a second — so the whole-screen quiet never arrived —
 * while the composer region sat byte-identical for minutes at a time. Mail waited a mean of
 * 54 s, and up to 561 s, for a turn to end, and the recipient was safe to write to the whole
 * time: Claude Code and codex accept input mid-turn and queue it for the next one.
 *
 * A `null` fingerprint (no locatable composer) is never stable — the classifier will have held
 * on the same screen anyway, and an indeterminate region must not start a stability clock.
 *
 * Called on every delivery pass, INCLUDING the ones that go on to hold, so the clock advances
 * across passes rather than restarting each time.
 */
function noteComposer(session: DeliverySession, fingerprint: string | null, now: number): boolean {
  if (fingerprint === null) {
    composerSamples.delete(session);
    return false;
  }
  const prev = composerSamples.get(session);
  // A different region, or a gap too long to call one continuous observation, restarts the
  // clock: both mean we cannot say what the composer did in between.
  if (!prev || prev.fingerprint !== fingerprint || now - prev.at > MAX_COMPOSER_SAMPLE_GAP_MS) {
    composerSamples.set(session, { fingerprint, since: now, at: now });
    return false;
  }
  prev.at = now;
  return now - prev.since >= SETTLE_BEFORE_WRITE_MS;
}

/**
 * How long until {@link noteComposer} would report the current sample stable, in ms — what the
 * drainer arms its one-shot re-drain for (Issue #1664), so a message for a working agent lands
 * about a settle after the composer stops moving rather than on the next backstop tick.
 * Clamped at 0, and {@link SETTLE_BEFORE_WRITE_MS} when there is no sample to measure from.
 */
function msUntilComposerSettled(session: DeliverySession, now: number): number {
  const prev = composerSamples.get(session);
  if (!prev) return SETTLE_BEFORE_WRITE_MS;
  const remaining = SETTLE_BEFORE_WRITE_MS - (now - prev.since);
  return Number.isFinite(remaining) && remaining > 0 ? remaining : 0;
}

/**
 * How long the receiving session must have been free of HUMAN INPUT before a gated delivery
 * may write onto it (Issue #1473) — the input-side counterpart of {@link SETTLE_BEFORE_WRITE_MS}.
 *
 * The change token catches input that arrives after the gate sampled it. It cannot catch input
 * that arrived just BEFORE the sample and has not been echoed yet: nothing has moved, both
 * samples agree — correctly — and the classifier reads a genuinely empty composer while the
 * character is still travelling to the TUI. Only elapsed time can see that.
 *
 * One notch above the output settle because the round trip it covers is strictly the longer
 * one: an echo has to reach the TUI, be processed, be painted, and come back as output, whereas
 * the output settle only waits for painting to stop.
 *
 * **This BOUNDS the echo-lag window; it does not close it.** Input older than this interval
 * whose echo is still delayed, and input in flight from the browser at sample time, both
 * survive by construction. A larger constant buys coverage at the price of latency on every
 * delivery, which is why the next tightening (if measurement wants one) is a BOUNDED
 * `lastInputAt > lastDataAt` hold rather than a bigger number here.
 */
export const INPUT_SETTLE_BEFORE_WRITE_MS = 300;

/**
 * Has the session been free of human input long enough to write onto (Issue #1473)?
 *
 * Positive `>=` for the same reason {@link settled} is: a session carrying no usable timestamp
 * yields NaN, every NaN comparison is false, and an unknown input age must read as NOT settled.
 */
function inputSettled(ports: DeliveryPorts, session: DeliverySession): boolean {
  return ports.now() - session.lastInputAt >= INPUT_SETTLE_BEFORE_WRITE_MS;
}

/**
 * How long until {@link inputSettled} would pass, in ms — what the drainer arms its one-shot
 * re-drain for (Issue #1473). Clamped at 0 so a clock skew can never schedule into the past.
 */
function msUntilInputSettled(ports: DeliveryPorts, session: DeliverySession): number {
  const remaining = INPUT_SETTLE_BEFORE_WRITE_MS - (ports.now() - session.lastInputAt);
  return Number.isFinite(remaining) && remaining > 0 ? remaining : 0;
}

/**
 * Minimum length of a normalized {@link echoNeedle} for it to be worth matching. Below this a
 * needle is not distinctive enough to prove anything — a two-character raw message would match
 * incidental screen text and turn verification into a rubber stamp. Short raw sends therefore
 * skip verification (today's behavior) rather than being confirmed by an accident.
 */
const MIN_ECHO_NEEDLE_LENGTH = 12;

/**
 * Reduce text to its alphanumeric skeleton for echo matching (Issue #1573).
 *
 * Matching the header line literally does not survive contact with real harnesses. Measured
 * 2026-09-01 against live PTYs: claude echoes `### [ARCHITECT INSTRUCTION | <ts>] ###`
 * verbatim into its composer, then — once the message is SUBMITTED — re-renders it as
 * `[ARCHITECT INSTRUCTION | <ts>]`, the `###` fences consumed as a markdown H3. codex keeps the
 * fences. Dropping every non-alphanumeric byte makes both forms the same string, and
 * incidentally absorbs the other three ways a TUI mangles a line it is only *displaying*: a
 * `> `/`❯ ` quote prefix, indentation, and wrapping at the viewport width (line breaks vanish
 * with everything else, so a header split across two rows still matches).
 *
 * It is a presence probe, not a fidelity check — it deliberately cannot tell you the body
 * arrived intact, only that the head of the message reached the screen.
 */
export function normalizeForEcho(text: string): string {
  return text.replace(/[^A-Za-z0-9]/g, '');
}

/**
 * The paste placards a TUI renders in place of a long bracketed paste (Issue #1567), in
 * {@link normalizeForEcho} form: claude shows `[Pasted text #N +M lines]`, codex
 * `[Pasted Content N chars]` (both measured, `codev/evidence/1567-head-loss/`). A long frame
 * now travels as a bracketed paste, so until it is submitted the composer shows one of these
 * instead of the header — and a `--no-enter` send never submits. The echo watch therefore
 * counts these alongside the header needle; a NEW occurrence of either is evidence the write
 * landed. Counted, not merely matched, for the same reason as the header: a previous paste's
 * placard may already be on screen.
 */
export const PASTE_PLACARD_NEEDLES: readonly string[] = ['Pastedtext', 'PastedContent'];

/**
 * The needle {@link DeliveryPorts.watchEcho} opens on: the formatted message's FIRST line,
 * normalized. Returns `''` when it is too short to be distinctive (see
 * {@link MIN_ECHO_NEEDLE_LENGTH}), which the caller reads as "skip verification".
 *
 * The first line and only the first line. A formatted send puts its `### [ARCHITECT
 * INSTRUCTION | <iso timestamp>] ###` header there — long, and unique per message thanks to the
 * timestamp. The TAIL would be the easier thing to find on a scrolled screen and is exactly the
 * wrong choice: #1564's message arrived as its FINAL ~30 characters, so a footer needle would
 * have certified the very corruption this check exists to catch.
 */
export function echoNeedle(formattedMessage: string): string {
  const needle = normalizeForEcho(formattedMessage.split('\n', 1)[0]);
  return needle.length >= MIN_ECHO_NEEDLE_LENGTH ? needle : '';
}

/** How many of a frame's last letters and digits {@link submitEvidence} looks for. */
const FRAME_TAIL_CHARS = 24;

/**
 * What would show that a frame is still on the input line after its Enter (Issue #2427), in
 * {@link normalizeForEcho} form: its header ({@link echoNeedle}), its last words, and the paste
 * placards. The tail is there because an input box taller than the screen allows shows its END,
 * the cursor's end, and a frame stranded there may have its header out of view. The footer is only
 * `#`s, so the tail is the body's last letters and digits.
 */
export function submitEvidence(formattedMessage: string, needle: string): string[] {
  const all = normalizeForEcho(formattedMessage);
  const tail = all.length >= needle.length + FRAME_TAIL_CHARS ? [all.slice(-FRAME_TAIL_CHARS)] : [];
  return [needle, ...tail, ...PASTE_PLACARD_NEEDLES];
}

/** How many of an agent's most recent deliveries {@link framesLeftOnLine} compares a line against. */
const STRANDED_LOOKBACK = 50;

/**
 * The messages Tower delivered to this agent whose frames are on its input line (Issue #2427), when
 * the line STARTS with one: Tower's header shape (`### [`) followed by the whole header of a message
 * it delivered to this agent with an Enter, timestamp included. No person types that, so the line is
 * Tower's own frame, left there unsubmitted or put back by the app, not a person's draft. Empty when
 * the line starts any other way: a person who types `###`, or pastes a header that was never this
 * agent's, is still a person. Every delivered frame whose header appears further along the line is
 * returned too: codex puts back several messages at once, one after another.
 *
 * The database is read only for a line that starts with the header shape, so a person's ordinary
 * draft costs no query.
 *
 * What it does not see, and one thing it sees wrongly (both left as they are):
 *   - a long frame codex shows as a `[Pasted Content N chars]` placard, and a frame whose header has
 *     scrolled out of view in an input box taller than the screen: the line does not start with the
 *     header, so later mail is held `user-text`. The after-Enter check still reports that frame
 *     `not-submitted` at its own delivery (the placards and the frame's last words are in its evidence);
 *   - a person who recalls Tower's last message from the app's history (Up arrow) puts that header
 *     back on the line: the hold reads `tower-frame` and the long-submitted row is flagged once. The
 *     words of that hold say to look at the line before pressing anything.
 */
export function framesLeftOnLine(db: Database.Database, scope: MailScope, toAgent: string, line: string): string[] {
  if (!line.startsWith(`${FRAME_MARKER} [`)) return [];
  const onLine = normalizeForEcho(line);
  const heads = recentDeliveredHeads(db, scope, toAgent, STRANDED_LOOKBACK)
    .map((row) => ({ id: row.id, needle: echoNeedle(row.head) }))
    .filter((row) => row.needle !== '');
  if (!heads.some((row) => onLine.startsWith(row.needle))) return [];
  return heads.filter((row) => onLine.includes(row.needle)).map((row) => row.id);
}

/**
 * Composite key identifying an agent within a workspace, used to dedupe the
 * backstop's per-agent work and to key the liveness-telemetry streak map (which
 * Phase 7 consumes). Joined on a NUL — a byte that can appear in neither a
 * filesystem path nor an agent id — so the key is collision-proof (a space
 * separator would be ambiguous for paths/ids that contain spaces). Kept explicit
 * (visible `\0`) and shared so callers never hand-roll the separator.
 */
export function agentKey(scope: MailScope, toAgent: string): string {
  // Machine scope (the Machine Manager, Spec 2041) keys as the empty scope: a workspace path is
  // never empty, so the two cannot collide, and {@link splitAgentKey} reads it back as null.
  return `${scope ?? ''}\0${toAgent}`;
}

/** The scope and agent an {@link agentKey} was made from. */
export function splitAgentKey(key: string): { scope: MailScope; toAgent: string } {
  const at = key.indexOf('\0');
  const scope = key.slice(0, at);
  return { scope: scope === '' ? null : scope, toAgent: key.slice(at + 1) };
}

/**
 * How a log line names a scope: the workspace's directory name, or `(machine)` for the Machine
 * Manager's mail (Spec 2041), as `afx inbox` shows it.
 */
export function scopeLabel(scope: MailScope): string {
  return scope === null ? '(machine)' : path.basename(scope);
}

/**
 * A cheap, MONOTONE token of the session's rendered state plus the classify inputs
 * (dimensions + resolved app). `bytesWritten` advances on ANY new output and never falls
 * (Spec 1313 render-gate round 2 — the fix for the non-monotone `currentSeq:partialBytes`
 * pair, which aliased once #1205's partial trim made `partialBytes` decrease), and the
 * geometry catches a resize that reflows the screen without new output. So two samples that
 * match mean the classified screen is byte-for-byte unchanged.
 *
 * ONE consumer relies on that now — the drainer's verdict memo ({@link CachedVerdict}): a cached
 * verdict is reused only while this token is unchanged, so a static screen is classified once
 * instead of re-checked every 1.5 s backstop tick. Issue #1664 retired the second consumer, the
 * gate→write TOCTOU re-validation, because its OUTPUT half held on every repaint of a working
 * agent — the defect that issue is named for. That re-validation now compares the composer-region
 * fingerprint (output side) and `inputSeq` directly (input side); see `noteComposer` and the
 * in-lock precheck.
 *
 * `inputSeq` stays in this token because the MEMO earns it on its own (Issue #1473). A
 * `CachedVerdict` survives across backstop ticks, so the gap between the cached classify and its
 * reuse is bounded by no settle at all. Without an input term a CLEAN verdict would be reusable
 * ACROSS a keystroke — PTY input never advances the ring, so the output token is genuinely
 * unchanged.
 *
 * (The delivery's OWN paced write is excluded by construction — it writes with the `'delivery'`
 * origin, which moves no input signal — so folding this in cannot make a delivery block itself.)
 *
 * Monotonicity, precisely: the TOKEN is not globally monotone (geometry and app can change back
 * and forth), but both COUNTERS in it are, and that plus {@link CachedVerdict}'s session-identity
 * guard is what makes non-aliasing hold.
 */
function ringToken(session: DeliverySession, profile: GateProfile): string {
  return `${session.bytesWritten}:${session.inputSeq}:${session.info.cols}x${session.info.rows}:${profile.app}`;
}

/**
 * A gate verdict cached against BOTH the live session instance and the {@link ringToken}
 * that produced it (Spec 1313 render-gate verdict memo). Reuse requires the SAME session
 * object AND an unchanged token, so a cached verdict can never be served for a screen that
 * has moved. The `session` guard closes the RESPAWN route: a replacement `PtySession` for the
 * same `agentKey` starts a fresh `bytesWritten` at 0 and could transiently reproduce a low
 * token value — but it is a DIFFERENT object, so `cached.session === session` misses. (The old
 * `RingBuffer.clear()`-during-teardown aliasing route — which left `currentSeq` untouched while
 * wiping content — is now closed by the token itself: `bytesWritten` is monotone and `clear()`
 * does NOT reset it, so a cleared ring's token can only advance, never collide with a prior
 * value; the `!session.writable` filter still keeps a torn-down session out of the memo anyway.)
 * CMAP round 1/2: Gemini/Codex/Claude. Holding the session pins it for at most one tick (the
 * drainer prunes to the held-agent set each tick).
 * One feed moves the screen without moving the token: `requestRepaint`'s re-read of an old
 * session process's replay (Issue #1897). It is safe because {@link deliverAgentMail} classifies
 * again and replaces this entry whenever `requestRepaint` reports the screen rebuilt.
 * Keyed/bounded by {@link MailboxDrainer}; see {@link deliverAgentMail}.
 */
interface CachedVerdict {
  session: DeliverySession;
  token: string;
  verdict: GateVerdict;
}

/** Reconstruct the delivered-message broadcast frame from a persisted row. */
export function broadcastForRow(row: DbMailbox, now: number): DeliveredBroadcast {
  return {
    type: 'message',
    from: {
      project: row.from_workspace ? path.basename(row.from_workspace) : undefined,
      agent: row.from_agent ?? undefined,
    },
    // Spec 2041: machine-scope mail (to the Machine Manager) belongs to no project.
    to: { project: row.workspace_path === null ? undefined : scopeLabel(row.workspace_path), agent: row.to_agent },
    content: row.body,
    metadata: { source: 'mailbox' },
    timestamp: now,
  };
}

/**
 * A delivered message found back on its recipient's input line, unsubmitted (Issue #2427): flag the
 * row `delivered` + `escalated`, as an unconfirmed delivery is, and say so once, in Tower's log and
 * on the unverified-delivery notice. Nothing is written again (#1584): a person submits or clears
 * the line. Once per row, by `markEscalatedDelivered`'s own guard, so a hold re-read on every pass
 * raises it once, and a row already flagged at its delivery is not raised twice.
 */
function flagLeftOnLine(
  ports: DeliveryPorts,
  db: Database.Database,
  workspacePath: MailScope,
  toAgent: string,
  id: string,
  terminalId: string,
): void {
  if (!markEscalatedDelivered(db, id, ports.now())) return;
  ports.log(
    `[inbox] delivered-unverified ${id.slice(0, 8)}… → ${toAgent} @ ${scopeLabel(workspacePath)} ` +
      `(terminal ${terminalId}, not-submitted): its frame is on the input line, not submitted. Flagged, ` +
      `NOT re-written (Issue #1584); later messages are held as ${TOWER_FRAME_DETAIL} until the line is clear.`,
    'WARN',
  );
  ports.onUnverifiedDelivery?.({ workspacePath, toAgent, mailboxId: id, terminalId, cause: 'not-submitted' });
}

/**
 * Run one delivery pass for a single agent against the live gate.
 *
 * Delivers the **oldest** held message when — and only when — the composer is a
 * render-verified empty prompt; the rest wait for the next clean gate (the just-
 * delivered message's Enter submits and makes the line busy, so at most one lands
 * per pass — never a blob). When it cannot deliver, it refreshes every held row's
 * `reason` to the current gate verdict so `afx inbox` and the send response stay
 * accurate. Idempotent and race-safe: `markDelivered` only transitions a still-held
 * row, so a backstop tick racing a request-path delivery can never double-send.
 */
export async function deliverAgentMail(
  ports: DeliveryPorts,
  db: Database.Database,
  workspacePath: MailScope,
  toAgent: string,
  memo?: Map<string, CachedVerdict>
): Promise<DeliveryOutcome> {
  // Spec 1313 round 3: ELIGIBLE held rows only — a pre-due delayed send (`not_before > now`)
  // is excluded, so it neither delivers early nor blocks a later normal message. An agent
  // whose only mail is pre-due looks "empty" here (reason null → not stuck), and the row
  // becomes eligible on the first pass at/after its due time (backstop granularity is fine —
  // the delay is a lower bound).
  const held = findHeldForAgent(db, workspacePath, toAgent, ports.now());
  if (held.length === 0) return { delivered: [], reason: null };

  // Every NON-gate hold, plus the post-classify re-holds (token moved / not settled). `detail`
  // defaults to null (Issue #1482): a detail describes a gate verdict, and holding for
  // `no-live-pty` — or re-holding a screen that moved under us — is not one. Leaving the
  // previous detail in place would let `afx inbox` keep asserting "a human is at the composer"
  // about a session whose PTY has since died.
  //
  // The one caller that passes a detail is the input hold (Issue #1473). It needs one because
  // `hold('busy')` with a null detail is invisible to #1482's whole diagnostic axis AND to
  // `isClassifierStuck`, which excludes plain `busy` — so an input hold that RECURRED (an app
  // polling geometry every repaint, say, whose reply this module failed to recognise) would
  // hold indefinitely with nothing to escalate it and nothing on any surface saying why. With
  // the detail, `afx inbox` and the send response read `busy:recent-input` through the existing
  // shared formatter, no formatter change required.
  const hold = (reason: MailboxReason, detail: MailboxGateDetail | null = null): DeliveryOutcome => {
    for (const row of held) {
      if (row.reason !== reason || row.detail !== detail) setHeldVerdict(db, row.id, reason, detail, ports.now());
    }
    return { delivered: [], reason, ...(detail ? { detail } : {}) };
  };

  const session = ports.getSessionForAgent(workspacePath, toAgent);
  if (!session) return hold('no-live-pty');

  const profile = ports.resolveProfile(session, workspacePath, toAgent);
  if (!profile) return hold('no-profile');

  /** {@link hold} for the input-settle case, carrying the drainer's one-shot re-drain delay. */
  const holdOnInput = (): DeliveryOutcome => ({
    ...hold('busy', 'recent-input'),
    retryAfterMs: msUntilInputSettled(ports, session),
  });

  // Sample the ring's change-token BEFORE the (possibly memoized) classify — the memo's reuse
  // key (Issue #1664 retired its second job, the post-classify screen re-validation; the
  // composer fingerprint below does that now, scoped to the rows that matter).
  let tokenBefore = ringToken(session, profile);
  // …and the input counter on its own: it is what catches a human keystroke landing in the
  // gate→write window, and it is the only signal that can, since PTY input advances nothing on
  // the screen the classifier read (Issue #1473).
  let inputSeqBefore = session.inputSeq;

  // Verdict memo (Spec 1313 render-gate follow-up). The 1.5 s backstop re-checks every held
  // agent's screen each tick; for a STATIC screen that classify is pure waste. Reuse the
  // cached verdict while BOTH the live session instance AND the token are unchanged — the token
  // advances on ANY new output, so a match means the screen is byte-for-byte what we already
  // classified, and the session guard closes the PTY-respawn aliasing route (a replacement
  // session is a DIFFERENT object); the monotone token closes the old `RingBuffer.clear()` route
  // (see {@link CachedVerdict}). A memo hit does NO await, so no keystroke can land in a
  // classify window that never opened. The memo is owned + bounded by the drainer's backstop
  // {@link MailboxDrainer.tick} (pruned to the held-agent set each tick); every OTHER caller —
  // the request/cron paths and the fast scheduleDrain trigger — passes none and classifies
  // fresh, so an event-driven re-check is never served a cached verdict.
  const cacheKey = agentKey(workspacePath, toAgent);
  const cached = memo?.get(cacheKey);
  let verdict: GateVerdict;
  if (cached && cached.session === session && cached.token === tokenBefore) {
    verdict = cached.verdict;
  } else {
    verdict = await ports.classify(session, profile);
    memo?.set(cacheKey, { session, token: tokenBefore, verdict });
  }

  // Issue #2164: a screen with no bounded composer never changes while the app is idle, so
  // this hold would never clear by itself. After a Tower restart that is usually not the app's
  // screen at all but the mirror's rebuild from a replay too short to hold the app's last full
  // frame. Ask the app to redraw (the port decides whether this session qualifies: at most twice,
  // the second 10 s after the first, Issue #2234), then
  // read the screen again and carry on as usual: deliver if it is clean, hold if not. The
  // TOCTOU samples are re-taken for the new read; nothing between them has been written.
  if (!verdict.clean && isUnverifiedScreen(verdict.detail) && ports.requestRepaint) {
    if (await ports.requestRepaint(session, profile)) {
      tokenBefore = ringToken(session, profile);
      inputSeqBefore = session.inputSeq;
      verdict = await ports.classify(session, profile);
      memo?.set(cacheKey, { session, token: tokenBefore, verdict });
    }
  }

  if (!verdict.clean) {
    // Carry the gate detail so a sustained classifier-stuck streak (a drifted profile
    // or an unrenderable frame) escalates to liveness telemetry instead of holding silently.
    const reason = verdict.reason ?? 'busy';
    // `empty` is the CLEAN detail and cannot reach here (a clean verdict does not take this
    // branch); narrowing it away keeps the persisted set to the three not-clean values the
    // column's type admits.
    let detail: MailboxGateDetail | null = verdict.detail === 'empty' ? null : verdict.detail;
    // Issue #2427: a line that starts with a message Tower delivered to this agent is Tower's own
    // frame, not a person's draft. Name it as that, so nobody waits for a typist who is not there,
    // and stop calling those messages delivered: they are on the line, not submitted. Tower sends
    // no key there (the architect's ruling); a person submits or clears it.
    if (verdict.detail === 'user-text' && verdict.inputBoxText !== undefined) {
      const stranded = framesLeftOnLine(db, workspacePath, toAgent, verdict.inputBoxText);
      if (stranded.length > 0) {
        detail = TOWER_FRAME_DETAIL;
        for (const id of stranded) flagLeftOnLine(ports, db, workspacePath, toAgent, id, session.id);
      }
    }
    // Discard the composer STABILITY sample (Issue #1664, CMAP round 1 — claude). A not-clean
    // verdict is positive EVIDENCE that the composer moved or cannot be read: a draft appeared,
    // a dialog opened, a frame arrived mid-repaint. Keeping the previous sample would let a
    // later clean pass with a coincidentally identical fingerprint claim the region "held still"
    // across the very interval we watched it move — writing onto a composer we know changed.
    // Evidence against stability must reset the clock, not be skipped over.
    composerSamples.delete(session);
    for (const row of held) {
      if (row.reason !== reason || row.detail !== detail) {
        setHeldVerdict(db, row.id, reason, detail, ports.now());
      }
    }
    return { delivered: [], reason, detail: detail ?? verdict.detail };
  }

  // Settle-before-write (Issue #1573, rescoped by Issue #1664). A clean verdict says the
  // composer is EMPTY, not that it has finished being DRAWN, and writing into a composer
  // mid-repaint is what ate the leading bytes in #1521. The proof used to be whole-screen
  // output quiescence — which a working agent never offers, because it is repainting a spinner
  // and a streaming transcript several times a second — so mail queued behind entire turns for
  // a hazard that lives only in the composer. Ask the composer instead: deliver when its region
  // has been byte-identical across two samples a settle apart, OR when the whole screen is
  // quiet (the original proof, kept because it is strictly stronger and lets an IDLE recipient
  // deliver on the very first pass, with no second sample to wait for).
  //
  // Sampled here rather than inside `classify` so it is the FRESHEST reading of the composer:
  // the classify may have awaited (the mirror flushes its parser, and xterm yields between
  // parse slices), and this fingerprint is taken after that await returns. So it doubles as the
  // output half of the gate→write TOCTOU: a draft that appeared during the classify moves the
  // region, which cannot then be stable, and we hold rather than fusing the message into it.
  const fingerprint = ports.composerFingerprint(session, profile);
  // One clock reading for the whole decision: `noteComposer` records against it and
  // `msUntilComposerSettled` measures from it, so the recorded sample and the retry delay can
  // never describe two different instants.
  const sampledAt = ports.now();
  const composerStable = noteComposer(session, fingerprint, sampledAt);
  // …and composer stability is only a licence to write for an app MEASURED to accept input
  // mid-turn and queue it (`GateProfile.queuesInputMidTurn`). For any other app the original
  // whole-screen settle stands: an app that DROPS input arriving mid-turn must only ever be
  // written to while it is quiet, and the cost of being wrong there is a silently lost message,
  // not a slow one. The capability is per-app measurement, never inheritance.
  const mayWriteWhileTalking = profile.queuesInputMidTurn === true && composerStable;
  if (fingerprint === null || (!mayWriteWhileTalking && !settled(ports, session))) {
    return {
      ...hold('busy', 'composer-redraw'),
      retryAfterMs: msUntilComposerSettled(session, sampledAt),
    };
  }

  // Re-validate the INPUT half of the change token (Issue #1473). A human keystroke landing
  // during the classify moves nothing on the screen the classifier read — PTY input does not
  // advance the ring, and the character may not be echoed yet — so only this counter sees it.
  // The output half is gone (Issue #1664): it re-held on every repaint above, which is the
  // whole defect, and the composer fingerprint sampled above is a strictly better answer to
  // the question it was asking.
  if (session.inputSeq !== inputSeqBefore) return hold('busy', 'recent-input');

  // Input-settle (Issue #1473). The token above sees input that arrived AFTER we sampled it;
  // this sees input that arrived just BEFORE and has not been echoed yet — nothing moved, both
  // samples agree, and the classifier read a genuinely empty composer while the character was
  // still in flight. Only elapsed time can catch that. Re-checked in the lock below for the
  // same reason the output settle is.
  if (!inputSettled(ports, session)) return holdOnInput();

  // Clean, verified-empty prompt → deliver the oldest held message. Await the
  // write's paced completion so a serialized follow-up delivery never begins
  // until this message's text + Enter is fully on the wire.
  const row = held[0];

  // Re-validate at the delivery instant (Spec 1313 iter-1 review, Codex). The held
  // list and the gate verdict were read before this point, and dismiss/supersede are
  // independent DB writes NOT routed through the per-agent delivery serializer — so a
  // resolve that landed in the gate→write window must not still put bytes on the wire.
  // better-sqlite3 is synchronous, so this re-read reflects any dismiss/supersede
  // committed up to now; the irreducible residual (a resolve during the paced write
  // itself) is the accepted gate→write race in the spec's Risks table.
  const current = getById(db, row.id);
  if (!current || current.status !== 'held' || current.release_hold === 1) {
    ports.onHeldStateChange(workspacePath); // the held set changed under us → refresh the indicator
    return { delivered: [], reason: null };
  }
  // Spec 1967: a row from another Tower is delivered only while the switch and a grant still
  // allow it, or its owner released it, asked now, at the instant of the write. Otherwise it is
  // held for release: a human decides what happens to mail whose permission was withdrawn
  // while it waited.
  if (current.remote_tower_id !== null && !ports.remoteDeliveryAllowed(current)) {
    holdForRelease(db, current.id, ports.now());
    ports.onHeldStateChange(workspacePath);
    return { delivered: [], reason: null };
  }

  // Fast-path an already-dead session (#1198: a dead shellper socket still reports
  // status 'running', and its writes are dropped). This t=0 precheck avoids a pointless
  // paced write when the PTY is unwritable before we even start; it is NOT the whole
  // guard — a socket that dies DURING the paced text→…→Enter sequence is invisible here
  // and surfaces instead as a dropped-write `false` from writeMessage (handled below).
  // Either way the row is held ("an errored PTY write leaves the row held"), never marked
  // delivered off the paced-write timer.
  if (!session.writable) return hold('no-live-pty');

  // Re-validate EVERYTHING at the write instant, inside the per-terminal lock (Issue #1365).
  // The three checks above (screen unchanged, session writable, row still held) were made
  // before the lock; between them and the first byte another writer may hold the terminal,
  // and this delivery may have waited. Without this, routing the write through the lock would
  // merely relocate the race it exists to close: a delivery could write onto a screen that an
  // `--interrupt`/`--escape` had just cleared. Cheap enough to repeat — a synchronous ring
  // read and one indexed better-sqlite3 lookup.
  //
  // Issue #1473 narrowed the residual this block used to describe. `inputSeq` moves for input
  // from a writer that does NOT take this lock — the raw `/api/terminals/:id/write` passthrough,
  // a human's keystrokes over the WebSocket, the delayed `^C` — even while it sits un-echoed on
  // the line, and the `inputSettled` check below covers input that landed before we sampled.
  // Issue #1664 replaced the OUTPUT half of that re-check (a whole-screen `bytesWritten`
  // comparison plus the settle) with the composer-region fingerprint, so a spinner frame landing
  // during the lock wait no longer aborts a delivery the recipient was never unsafe to receive.
  // What SURVIVES, and must not be claimed closed:
  //
  //   • input older than the input-settle interval whose echo is still delayed, and input in
  //     flight from the browser at sample time — the settle bounds this window, it does not
  //     close it;
  //   • an `afx attach` client entirely: it speaks to the shellper socket directly and never
  //     touches `PtySession`, so neither its input nor its terminal's replies are observed here;
  //   • a reply shape `stripTerminalReplies` does not recognise, which counts as input — a
  //     spurious hold, now visible as `busy:recent-input` rather than silent;
  //   • a race DURING the paced write, which is reported (`racedByInput`) rather than prevented,
  //     because by then the bytes are already out;
  //   • (Issue #1664) a composer that redraws and returns to a byte-identical rendering entirely
  //     inside this lock wait — the whole-screen settle this replaced did cover it, at the price
  //     of never delivering to a working agent at all; `MAX_COMPOSER_SAMPLE_GAP_MS` bounds it,
  //     and `SessionScreen.peek()` refuses to answer at all while any fed byte is unparsed, so
  //     a redraw cannot hide in the parse queue;
  //   • (Issue #1664, NEW with this change) a turn ending DURING the paced write. The write
  //     spans ~100 ms across setTimeout gaps and is fingerprint-checked once, at its first byte.
  //     Under the old settle this could not arise — a delivery only ever wrote to an agent that
  //     had been silent for 250 ms — whereas a delivery to a WORKING agent can now be overtaken
  //     by that agent's own turn-end repaint.
  //
  //     NOT fully detected, and the detection it does have must not be overstated: `watchEcho`
  //     matches the message's HEADER (or a paste placard) and nothing else, so it catches a
  //     redraw that eats the LEADING bytes (#1521's shape → `verified: false`) and is blind to
  //     one that truncates the TAIL — the header rendered, so the delivery reports confirmed
  //     while the body is short. That gap is not new to this issue (the watch has always been
  //     header-only) but this issue widens the window in which it can be hit, so it is worth
  //     naming rather than leaving inside a general "detected, not prevented". Tracked as a
  //     follow-up under #1578; a tail oracle would need the write edge to know what it sent and
  //     the watch to look for the END of it.
  //
  //     Measured across 100 delivering trials against a real claude — the #1664 streaming,
  //     turn-end and re-run acceptance runs — head-loss was 0/100. Those trials DO check the
  //     tail: each body carries a unique trailing token and the harness asserts it rendered, so
  //     the empirical bound covers the case the production watch cannot see.
  const precheck = (): WriteAbort | null => {
    if (!session.writable) return { kind: 'hold', reason: 'no-live-pty' };
    if (session.inputSeq !== inputSeqBefore) {
      return { kind: 'hold', reason: 'busy', detail: 'recent-input' };
    }
    // For an app NOT measured to queue input mid-turn, the whole-screen settle is still the
    // rule, and it is re-checked here exactly as it was before Issue #1664 — that app's delivery
    // path is unchanged end to end.
    if (profile.queuesInputMidTurn !== true && !settled(ports, session)) {
      return { kind: 'hold', reason: 'busy' };
    }
    // Issue #1664: the composer region, not the whole screen. An `--interrupt`/`--escape` that
    // cleared the line during our lock wait, or a turn-end box redraw, moves this; the spinner
    // and the streaming transcript above it do not. A `null` fingerprint (no locatable
    // composer) can never equal the sample, so it holds — the fail-safe direction.
    if (ports.composerFingerprint(session, profile) !== fingerprint) {
      return {
        kind: 'hold',
        reason: 'busy',
        detail: 'composer-redraw',
        retryAfterMs: SETTLE_BEFORE_WRITE_MS,
      };
    }
    if (!inputSettled(ports, session)) {
      return {
        kind: 'hold',
        reason: 'busy',
        detail: 'recent-input',
        retryAfterMs: msUntilInputSettled(ports, session),
      };
    }
    const stillHeld = getById(db, row.id);
    if (!stillHeld || stillHeld.status !== 'held') return { kind: 'row-resolved' };
    return null;
  };

  // Open the echo watch BEFORE the write (Issue #1573). It samples what the terminal already
  // shows, so the check after the write can require evidence THIS write produced rather than
  // accepting a copy an earlier attempt left in scrollback. Null when the message has no
  // header distinctive enough to look for (see {@link echoNeedle}).
  const needle = echoNeedle(current.formatted_message);
  const echo = needle ? await ports.watchEcho(session, needle) : null;

  // Default to a hold so an unobserved result is the SAFE failure mode (hold, never a false
  // delivery); the try either assigns the real result or throws past this point.
  let result: WriteResult = { status: 'aborted', abort: { kind: 'hold', reason: 'busy' } };
  try {
    result = await ports.writeMessage(
      session,
      current.formatted_message,
      current.no_enter === 1,
      precheck,
      writeStrategyForApp(profile.app),
    );
  } finally {
    // Invalidate the memo on EVERY write outcome — a clean `true`, a dropped-write `false`, OR a
    // rejection — and BEFORE the markDelivered/held decisions below (CMAP round 3 moved it above the
    // guard; round 4 — Codex — made it rejection-safe via this finally). The write is what makes the
    // cached CLEAN verdict stale (it put the submitted line + a fresh prompt on the wire, or some of
    // its bytes), regardless of whether the row then transitions, holds, or the write completes
    // cleanly. Ways a leftover CLEAN would leak, all closed here: (a) a dismiss/supersede lands during
    // the paced write → markDelivered returns false and we early-return below, bytes already out;
    // (b) a dropped write reports `false` (Spec 1313 integration review — silent-loss fix) after
    // putting SOME bytes on the wire, e.g. the text landed but the Enter dropped → we hold below;
    // (c) writeMessage REJECTS after partial bytes — its port contract (`boolean | Promise<boolean>`)
    // permits a binding to throw, and a bare throw would skip a delete placed after the await. In
    // every case a leftover CLEAN would let a follow-up held message memo-hit the SAME token and
    // write onto the not-yet-echoed line, so the memo must die here. (A DELIVERY's own bytes still
    // advance no signal by design — it writes with the `'delivery'` origin — so this delete, not
    // the token, is what covers our own write.) Issue #1473 closed the sibling case, a HUMAN
    // keystroke: `ringToken` now carries the session's input counter, so a memoized CLEAN verdict
    // can no longer be reused across one. What survives is the echo-lag window the input-settle
    // interval BOUNDS rather than closes — input older than the settle whose echo is still
    // delayed, and input in flight from the client at sample time.
    memo?.delete(cacheKey);
    // …and the composer STABILITY sample, for the same reason and in the same breath (Issue
    // #1664, CMAP round 1 — codex). This delivery's own bytes are a composer change we KNOW
    // happened: the body lands on the line, the Enter submits it, and the TUI paints a fresh
    // prompt. Left in place, that pre-write observation is proof of stability for a composer
    // that has since been rewritten twice — so a second delivery arriving inside
    // `MAX_COMPOSER_SAMPLE_GAP_MS`, finding the same empty-composer fingerprint, would be
    // authorised to write IMMEDIATELY into the redraw following our own submit. That is #1521's
    // window, reopened by our own hand. The gap bound cannot help here (the reuse is well
    // inside it), and unlike a third-party write this one needs no inference to detect.
    composerSamples.delete(session);
  }

  // Anything short of a complete submit holds the row — a delivery is marked delivered only when
  // every byte, Enter included, reached the terminal.
  //
  //   • `dropped` — a PTY write was dropped (#1198): zero-or-partial bytes reached the terminal,
  //     the exact silent loss this spec exists to prevent (Spec 1313 integration review — Codex).
  //     The t=0 `writable` precheck cannot catch a socket that dies mid-pace (the text/lines/Enter
  //     fire across setTimeout gaps). Any bytes already on the wire only make the line dirty; the
  //     render gate then holds on that draft until the session recovers or is torn down.
  //   • `contended` — another submission (an `--interrupt`/`--escape`, or a delivery to an agent
  //     sharing this terminal) held the lock, so nothing was written. `busy` is the honest reason:
  //     the line is occupied. Declining rather than queueing is deliberate — see
  //     {@link trySubmitToSession}: the drainer walks agents sequentially, so a blocking wait here
  //     would stall every OTHER agent's delivery behind this one terminal.
  //   • `aborted` — the in-lock precheck refused, with nothing written. A `hold` abort re-holds for
  //     the stated reason; `row-resolved` means the row was dismissed/superseded while we waited,
  //     which is a TERMINAL state and must not be re-held (same handling as the pre-lock check
  //     above, which this one backstops for the duration of the lock wait).
  //   • `preempted` — the bytes went out, but an operator submission whose wait ceiling expired
  //     wrote unserialized while they did, so the composer may have been cleared or truncated
  //     under them. Hold rather than mark delivered. This trades a possible DUPLICATE (if the
  //     message did land intact, the gate re-delivers it later) for never reporting a delivery
  //     that did not happen — the same call the `dropped` branch already makes, and the failure
  //     this whole issue exists to remove. It is the one hole the ceiling opens, and it is
  //     detected by counting lock bypasses, not by re-reading the screen.
  if (result.status === 'dropped') return hold('no-live-pty');
  if (result.status === 'preempted') {
    ports.log(
      `[inbox] write to ${toAgent} @ ${scopeLabel(workspacePath)} was raced by an unserialized ` +
        `operator write — holding ${row.id.slice(0, 8)}… for redelivery rather than reporting it delivered`,
    );
    return hold('busy');
  }
  if (result.status === 'contended') return hold('busy');
  if (result.status === 'aborted') {
    if (result.abort.kind === 'row-resolved') {
      ports.onHeldStateChange(workspacePath); // the held set changed under us → refresh the indicator
      return { delivered: [], reason: null };
    }
    // Carry the in-lock refusal's detail and re-drain delay through (Issue #1473): an input
    // hold decided inside the lock is the same hold as one decided before it, and must reach
    // the operator surfaces and the drainer's retry timer identically.
    const outcome = hold(result.abort.reason, result.abort.detail ?? null);
    return result.abort.retryAfterMs === undefined
      ? outcome
      : { ...outcome, retryAfterMs: result.abort.retryAfterMs };
  }

  // THE POINT OF NO RETURN (Issue #1584). Past this line the write COMPLETED — every byte,
  // Enter included, was accepted by the session — so the row is at-least-once delivered and
  // must NEVER be written again. Nothing below may `hold(...)`: a hold puts the row back in
  // the drainer's held set, and the next clean-prompt pass re-writes the WHOLE message with
  // no attempt cap anywhere in this module. That is exactly what #1583 saw in the field —
  // one `afx send --file` re-injected dozens of times, byte-identical, silently (a `busy`
  // hold is excluded from {@link isClassifierStuck}, so no streak ever escalates it).
  //
  // Only PRE-write prechecks may hold, and every hold above this point is one: the branches
  // between the write and here wrote NOTHING (`contended`, `aborted`) or produced a write that
  // cannot be trusted to have landed (`dropped` — bytes lost mid-pace to a dead socket;
  // `preempted` — an unserialized operator submission may have cleared or truncated the
  // composer under them). Only `written` reaches this line, and only `written` is the
  // at-least-once guarantee that forbids a re-write.
  //
  // COMMIT THE DELIVERY FIRST, before any further await or fallible call (CMAP round 1 — Codex).
  // The point of no return is only real if it is DURABLE: while the row still reads `held` in
  // the database it is re-writable by the next drainer tick, so leaving it held across ~1.2 s of
  // verification would reopen the loop for any interruption of that window — a Tower crash or
  // restart, or a `verify()` that rejects instead of answering. `markDelivered` is synchronous
  // (better-sqlite3), so ordering it here leaves no window at all.
  //
  // markDelivered is guarded (held→delivered only). If it did NOT transition, the row was
  // dismissed/superseded during the paced write — accept that terminal state and do not
  // broadcast a delivery for it.
  if (!markDelivered(db, row.id, ports.now())) {
    ports.onHeldStateChange(workspacePath);
    return { delivered: [], reason: null };
  }
  ports.broadcast(broadcastForRow(current, ports.now()));
  ports.onHeldStateChange(workspacePath); // a held row left the set → refresh the indicator count
  ports.log(`[inbox] delivered ${row.id} → ${toAgent} @ ${scopeLabel(workspacePath)}`);

  // Echo verification (Issue #1573) still runs — it is the only end-to-end evidence the bytes
  // reached the terminal — but it is now pure REPORTING, downstream of a delivery that is
  // already committed. `false` means "could not confirm", never "definitely lost".
  let verified: boolean | undefined;
  if (echo) {
    // One bounded RE-verify window before giving up. `verify()` polls to its own deadline and
    // then answers false; a second call opens a fresh window against the SAME pre-write sample,
    // so it still requires evidence THIS write produced. It accommodates a slow renderer
    // without writing a single byte. The request path awaits this and the after-Enter check below
    // (Issue #2427): at worst two 600 ms echo windows and its 1.2 s, about 2.7 s with the polls,
    // well inside the send request's 10 s timeout.
    //
    // A REJECTION is unconfirmed, not an error to propagate: the bytes are out and the row is
    // committed, so throwing here would only deny the sender the `verified` answer and log a
    // spurious delivery failure.
    try {
      verified = (await echo.verify()) || (await echo.verify());
    } catch (err) {
      verified = false;
      ports.log(`[inbox] echo verification errored for ${row.id.slice(0, 8)}…: ${String(err)}`, 'WARN');
    }
  }

  // Delivered means SUBMITTED (Issue #2427). The echo above passes as soon as the header is on the
  // input line, which it is before any Enter, so a frame whose Enter did nothing (or that the app
  // left there) read `delivered`, `verified: true`. Ask whether the frame then LEFT the line. Only
  // for a message that had an Enter and whose arrival the echo saw: with no echo there is nothing
  // to see leave, and that delivery is already reported unverified. A rejection is a `false`, like
  // the echo's: the bytes are out and the row is committed, so it is reported, never retried.
  let submitted: boolean | undefined;
  if (verified === true && current.no_enter !== 1 && ports.confirmSubmitted) {
    try {
      submitted = await ports.confirmSubmitted(session, profile, submitEvidence(current.formatted_message, needle));
    } catch (err) {
      submitted = false;
      ports.log(`[inbox] submit check errored for ${row.id.slice(0, 8)}…: ${String(err)}`, 'WARN');
    }
  }

  // The escalation decision sits OUTSIDE `if (echo)` (Issue #1473). A during-write input race
  // is a reason to flag a delivery whether or not it had a needle worth matching — and in its
  // most common shape (a human's Enter submitting our half-written body) the header DID land,
  // so `verified` is `true` and the old `if (!verified)` inside the echo block never fired.
  // Computed once, so a delivery that is both raced AND unechoed escalates exactly once.
  const racedByInput = result.racedByInput === true;
  const unverified = racedByInput || verified === false || submitted === false;
  if (unverified) {
    // `'input-raced'` takes precedence: it names the more actionable remedy, and a missing echo
    // is frequently just the downstream symptom of the race. A frame not seen to leave the line
    // (Issue #2427) is asked only once its echo was seen, so it never competes with `no-echo`.
    const cause: UnverifiedCause = racedByInput ? 'input-raced' : verified === false ? 'no-echo' : 'not-submitted';
    // The row is already `delivered`, so this is the delivered-only counterpart of the
    // drainer's held-only `markEscalated`.
    markEscalatedDelivered(db, row.id, ports.now());
    // BRANCH the text rather than appending to it. The no-echo wording asserts the header never
    // appeared, which is false for the raced case; and its `needle N chars` clause would run
    // with no needle at all here and print "needle 0 chars".
    const what =
      cause === 'input-raced'
        ? `the write completed, but the terminal received input while it was in flight, so the ` +
          `body may have been truncated or submitted early`
        : cause === 'no-echo'
          ? `the write completed but neither its header nor a paste placard appeared on the ` +
            `terminal (needle ${needle ? needle.length : 0} chars)`
          : `the write completed and its header appeared, but Tower did not see it leave the input ` +
            `line after its Enter: it may still be there, unsubmitted`;
    ports.log(
      `[inbox] delivered-unverified ${row.id.slice(0, 8)}… → ${toAgent} @ ` +
        `${scopeLabel(workspacePath)} (terminal ${session.id}, ${cause}): ${what}. Recorded as ` +
        `delivered and flagged — NOT re-written (Issue #1584).`,
      'WARN',
    );
    // Raise it where a human will see it. The sender's response covers an interactive
    // `afx send`, but a cron or backstop delivery has no sender waiting on a response, and a
    // DELIVERED row is invisible to every held-scoped surface (`afx inbox`, the held-count
    // indicator) — without this its only trace is a log line (CMAP round 1 — Codex).
    ports.onUnverifiedDelivery?.({
      workspacePath,
      toAgent,
      mailboxId: row.id,
      terminalId: session.id,
      cause,
    });
    return {
      delivered: [row.id],
      reason: null,
      unverifiedCause: cause,
      ...(verified === undefined ? {} : { verified }),
    };
  }
  return { delivered: [row.id], reason: null, ...(verified === undefined ? {} : { verified }) };
}

/**
 * Shared per-agent delivery serializer (Spec 1313, Phase 4). Every live caller —
 * the `afx send` request path and the backstop drainer — funnels delivery for a
 * given agent through this one instance, so a `pick → gate → write → mark`
 * critical section can never overlap another for the same agent. That is what
 * makes the spike `w1a` blob (two concurrent sends fusing into one submit)
 * impossible: the second delivery cannot even read the gate until the first has
 * fully written its text + Enter (see {@link KeyedSerializer}).
 */
const deliverySerializer = new KeyedSerializer();

/**
 * {@link deliverAgentMail}, serialized per agent through the shared
 * {@link KeyedSerializer}. This is the entry point every live caller must use;
 * the bare `deliverAgentMail` is exported only so unit tests can drive a single
 * pass deterministically.
 */
export function deliverAgentMailSerialized(
  ports: DeliveryPorts,
  db: Database.Database,
  workspacePath: MailScope,
  toAgent: string,
  memo?: Map<string, CachedVerdict>
): Promise<DeliveryOutcome> {
  return deliverySerializer.run(agentKey(workspacePath, toAgent), () =>
    deliverAgentMail(ports, db, workspacePath, toAgent, memo)
  );
}

/**
 * {@link deliverAgentMailSerialized} with a deadline on the wait for the agent's turn (Spec
 * 1967, the receiver's 5-second answer). Queued on the same serializer, so the lock order is
 * unchanged. If the turn has not come within `ms`, it resolves `{ started: false }` and the
 * pass never runs: the row stays held, and the backstop delivers it once the agent is free.
 */
export function deliverAgentMailSerializedWithin(
  ports: DeliveryPorts,
  db: Database.Database,
  workspacePath: MailScope,
  toAgent: string,
  ms: number,
): Promise<WithinResult<DeliveryOutcome>> {
  return deliverySerializer.runWithin(agentKey(workspacePath, toAgent), ms, () =>
    deliverAgentMail(ports, db, workspacePath, toAgent)
  );
}

const DEFAULT_BACKSTOP_INTERVAL_MS = 1500;
// Spec 1313 (baked decision 7): terminal rows are pruned after a bounded window,
// default 30 days, configurable via `.codev/config.json` (mailbox.retentionDays) —
// `startMailboxDrainer` reads it and passes it in. This constant is the fallback
// when the drainer is constructed without an explicit value (e.g. unit tests).
const DEFAULT_PRUNE_RETENTION_DAYS = 30;
// Spec 1313 (Phase 7): a held row older than this crosses the escalation age — the
// drainer flags it `escalated` and emits the visibility broadcast (NEVER delivers).
// Default 60s (matches today's max-age); `startMailboxDrainer` overrides from config.
const DEFAULT_ESCALATION_MS = 60_000;
// Spec 1313 (Phase 7): after this many consecutive not-clean gate verdicts for an agent
// whose verdict is classifier-stuck (`isClassifierStuck`), the drainer logs a loud liveness
// warning — an unrecognized app (`no-profile`) or a recognized one whose composer is not on
// the screen (a drifted profile), so its mail will never deliver. The threshold filters
// transient boot/relaunch screens, which resolve well before it.
const LIVENESS_STREAK_THRESHOLD = 10;
// Issue #2505: and the run must have lasted this long on the clock. Ten checks alone took ~14 s,
// because the fast retries feed the same count as the backstop tick, and every false alarm after the
// 2026-12-19 restart cleared within ~90 s of its hold beginning (warned at ~14 s, delivered 18-75 s
// later). 150 s outlasts that with a margin and stays under the owner notice (3 x escalation, 180 s)
// at the default escalation. A `mailbox.escalationSeconds` under 50 s brings the owner notice before
// the mark, so that notice is worded as a screen not verified rather than as no input box found.
export const LIVENESS_MIN_MS = 150_000;
// Issue #2505: a session Tower adopted after a restart is not counted toward the liveness mark until
// it has produced output since the adopt, or this long has passed: its screen copy is rebuilt from the
// process's replay, only its most recent bytes, which may hold no input box until the app next draws one.
export const REATTACH_GRACE_MS = 150_000;
// Spec 1313 round 3 (change 3): the owner-notice threshold is a small MULTIPLE of the
// escalation age — a row must be deliverable-but-stuck for this much longer than the basic
// `escalated` flag before its owner architect is alarmed, so a briefly-busy line does not
// spam owners. Derived from escalationMs (default 60s → 180s), so it scales with the
// configured `mailbox.escalationSeconds` without a separate config knob.
const DEFAULT_OWNER_NOTICE_MULTIPLE = 3;
// Issue #1473: slack added to a pass's `retryAfterMs` when arming the one-shot input re-drain,
// so the retry lands just PAST the settle boundary rather than exactly on it (where a timer
// firing a millisecond early would re-hold and cost another full cycle).
const INPUT_RETRY_MARGIN_MS = 25;
// Issue #1473: how long an agent must hold on recent input, UNBROKEN, before the drainer logs a
// diagnostic. A human types in BURSTS, so a run this long without a single gap is a machine, not
// a person — most likely a reply shape the filter does not recognise, arriving on every repaint.
// Deliberately a log line and not an escalation: the hold class it describes is the same "a human
// is at the line" class as `user-text`, and wiring it to the escalation path would false-alarm on
// every ordinary typist. This is the trace that makes the otherwise-silent case findable later.
//
// ELAPSED TIME, not a pass count. It was a count of 60, documented as "~90s at the 300ms re-drain
// cadence" — but the arithmetic was wrong (60 x ~325ms is ~20s) and, worse, a count silently
// re-scales whenever the drain cadence changes: the backstop, the quiescence trigger and the
// submit trigger all drive passes too, so the real interval is bounded above by the re-drain and
// has no fixed floor. Twenty seconds of unbroken cursor-key or mouse activity is something a
// person genuinely does — the manual verification for this very issue ran 15-20s of continuous
// arrow presses per repetition — so the old threshold would have libelled a human as a machine.
// A wall-clock bound says what the comment always meant and cannot drift with the cadence.
const CONSECUTIVE_INPUT_HOLD_WARN_MS = 90_000;

/**
 * One agent's unbroken run of passes the gate could not verify (Issue #2214), with when each run
 * began on the drainer's clock (Issue #2505), and whether the liveness alarm has been raised for it.
 */
interface UnverifiedRun {
  passes: number;
  since: number;
  /** The latest of those passes that found no input box, and when the first of them was. */
  noInputBox: number;
  noInputBoxSince: number;
  reported: boolean;
}

/** Has a run of `count` passes begun at `since` lasted the liveness mark, the count and the time (Issue #2505)? */
function lastedLivenessMark(count: number, since: number, now: number): boolean {
  return count >= LIVENESS_STREAK_THRESHOLD && now - since >= LIVENESS_MIN_MS;
}

/** One agent's unbroken run of input-holds (Issue #1473). See {@link CONSECUTIVE_INPUT_HOLD_WARN_MS}. */
interface InputHoldStreak {
  count: number;
  /** Epoch ms of the FIRST hold in this run — the warning is measured from here. */
  since: number;
  /** Set once the warning has fired for this run, so it reports at the crossing only. */
  warned: boolean;
}

/**
 * The poll backstop that replaces `SendBuffer`'s flush timer. On each tick it walks
 * every agent with held mail and runs {@link deliverAgentMail}, so a message held
 * on a busy line delivers on the first tick after the line clears (Phase 5 adds the
 * fast submit/quiescence triggers on top). It also prunes terminal rows on boot and
 * per tick, and tracks a per-agent consecutive-not-clean streak for liveness
 * telemetry (Phase 7 surfaces it as a loud log/broadcast). Shutdown just stops the
 * timer — nothing is force-flushed, because every held row is already persisted.
 */
export class MailboxDrainer {
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking = false;
  private ports: DeliveryPorts | undefined;
  private db: Database.Database | undefined;
  private readonly intervalMs: number;
  private readonly retentionDays: number;
  // Spec 1967: the peer tables' retention (`peer.recordRetentionDays`), pruned in the same pass
  // as terminal mailbox rows. `prunePeerStorage` raises it to 30 days whatever is passed.
  private readonly peerRecordRetentionDays: number;
  private readonly escalationMs: number;
  private readonly ownerNoticeMs: number;
  private readonly notCleanStreak = new Map<string, number>();
  /**
   * Each agent's unbroken run of passes the gate could not verify ({@link isClassifierStuck}), which
   * the liveness alarm counts, and how many of the latest of them found no input box on its screen
   * ({@link isUnverifiedScreen}; Issue #2214, see {@link noInputBoxPastThreshold}).
   */
  private readonly unverifiedRuns = new Map<string, UnverifiedRun>();
  // Spec 1313 round 3 (change 3): agents for which an owner starvation notice has already been
  // raised this Tower lifetime — so the notice fires ONCE per episode, not once per tick. An
  // entry is cleared when the agent's eligible held set drains (its starvation is over), which
  // also fires `clearHeldOwnerNotice`. In-memory (like the streak map), so it starts empty after a
  // restart; the binding then finds the notice row this episode already has and reports it sent
  // without a second one (Issue #2182: each Tower restart used to re-notify a still-held episode).
  private readonly notifiedAgents = new Set<string>();
  // Spec 1313 Phase 5: agents with a fast-trigger drain already queued. A burst of
  // submit/quiescence signals for one agent coalesces onto the same pending promise
  // (one gate check, not one per trigger); the slot is released when the pass begins.
  private readonly scheduledDrains = new Map<string, Promise<void>>();
  // Spec 1313 render-gate verdict memo: a cached gate verdict per agent, keyed on the session
  // instance + monotone change-token, so a STATIC held screen skips its re-classify every tick.
  // Owned here so it stays bounded — {@link tick} prunes it to the current held-agent set. (The
  // CMAP-round-1 big-ring backstop backoff that used to sit alongside this is retired in round 2:
  // with the persistent bounded mirror, a classify is O(viewport) regardless of history, so there
  // is no expensive whole-ring render left to throttle — every tick just re-classifies cheaply.)
  private readonly verdictMemo = new Map<string, CachedVerdict>();
  // Issue #1473: the one-shot input re-drain. At most one pending timer per agent (a later
  // hold coalesces onto the timer already armed), generation-guarded exactly like
  // `scheduleDrain`, and cleared in `stop()` alongside the backstop timer.
  private readonly inputRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Issue #1473: each agent's unbroken run of input-holds — the diagnostic behind
  // {@link CONSECUTIVE_INPUT_HOLD_WARN_MS}. Reset by any outcome that is not an input hold,
  // delivery included; that reset is what makes the run UNBROKEN rather than cumulative.
  private readonly consecutiveInputHolds = new Map<string, InputHoldStreak>();
  // Lifecycle generation (CMAP round 2 — Codex/Claude): the drainer instance is REUSED across
  // stop()/start() (mailbox-wiring `ensureDrainer`), and the tests do start/stop/start. Bumped on
  // stop() so an in-flight tick/scheduleDrain that resumes after a restart bails before mutating
  // this generation's state.
  private generation = 0;

  constructor(
    opts: {
      intervalMs?: number;
      pruneRetentionDays?: number;
      peerRecordRetentionDays?: number;
      escalationMs?: number;
      ownerNoticeMs?: number;
    } = {},
  ) {
    this.intervalMs = opts.intervalMs ?? DEFAULT_BACKSTOP_INTERVAL_MS;
    this.retentionDays = opts.pruneRetentionDays ?? DEFAULT_PRUNE_RETENTION_DAYS;
    this.peerRecordRetentionDays = opts.peerRecordRetentionDays ?? PEER_MIN_RETENTION_DAYS;
    this.escalationMs = opts.escalationMs ?? DEFAULT_ESCALATION_MS;
    this.ownerNoticeMs = opts.ownerNoticeMs ?? this.escalationMs * DEFAULT_OWNER_NOTICE_MULTIPLE;
  }

  start(ports: DeliveryPorts, db: Database.Database): void {
    if (this.timer) clearInterval(this.timer);
    this.ports = ports;
    this.db = db;
    pruneTerminal(db, this.retentionDays, ports.now()); // boot prune
    prunePeerStorage(db, this.peerRecordRetentionDays, ports.now());
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.ports = undefined;
    this.db = undefined;
    // Drop all per-agent transient state (CMAP round 1/2 — Codex/Claude): the drainer instance is
    // REUSED across stop()/start(), so a restart must not carry a stale verdict/streak/backoff, nor
    // let a post-restart trigger coalesce onto a dead scheduled-drain promise. NB clearing
    // `scheduledDrains` does NOT cancel an already-running drain — its promise captured the old
    // ports/db and runs to completion; it only stops a new trigger from coalescing onto it. Two
    // guards make that resumption safe (CMAP round 3): (1) the `generation` bump below — checked by
    // both `tick` and `scheduleDrain` right after each await — stops an in-flight pass from re-seeding
    // THIS generation's freshly-cleared streak/scheduled-drain slot. (The verdict memo can still be
    // seeded from INSIDE a resumed `deliverAgentMail`, before that check, but that is benign: the memo
    // is bound to its session instance + change token and re-pruned to the held-agent set at the top of
    // every tick, so a cross-generation entry is self-correcting, not a leak.) And (2) both passes now
    // run their work under a try/catch, so a throw on the old (closed) DB is logged, not an
    // unhandledRejection that would exit(1). (Pre-round-3, `tick` had no catch, so a closed-DB throw
    // there was NOT harmless.)
    this.verdictMemo.clear();
    this.notCleanStreak.clear();
    this.unverifiedRuns.clear();
    this.scheduledDrains.clear();
    this.notifiedAgents.clear();
    // Issue #1473: the input re-drain timers are real pending timers, not just map entries, so
    // they must be CLEARED here and not merely dropped — the generation guard inside each one
    // would make a survivor harmless, but leaving it pending keeps the event loop alive.
    for (const timer of this.inputRetryTimers.values()) clearTimeout(timer);
    this.inputRetryTimers.clear();
    this.consecutiveInputHolds.clear();
    this.generation++;
  }

  /** Per-agent consecutive not-clean count (liveness telemetry; Phase 7 reads this). */
  get streaks(): ReadonlyMap<string, number> {
    return this.notCleanStreak;
  }

  /**
   * Has the gate found no input box on this agent's screen for the liveness mark: the threshold of
   * consecutive passes (Issue #2214) over at least {@link LIVENESS_MIN_MS} (Issue #2505)? Short of it, a
   * screen without one is an app caught mid-redraw. Only those passes count: ten held on a person's
   * draft, or on an app no profile matches, say nothing about the one torn frame after them.
   */
  noInputBoxPastThreshold(scope: MailScope, toAgent: string): boolean {
    const run = this.unverifiedRuns.get(agentKey(scope, toAgent));
    if (run === undefined) return false;
    return lastedLivenessMark(run.noInputBox, run.noInputBoxSince, this.ports?.now() ?? Date.now());
  }

  /**
   * Issue #2505: may this pass count toward the liveness mark? Not for a session Tower adopted after a
   * restart that has drawn nothing since, until {@link REATTACH_GRACE_MS} has passed: its screen copy
   * is a rebuild from the replay, not a frame the app drew. A session Tower started always counts.
   */
  private screenCounts(scope: MailScope, toAgent: string, now: number): boolean {
    const session = this.ports?.getSessionForAgent(scope, toAgent) ?? null;
    const adoptedAt = session?.adoptedAt;
    if (session === null || adoptedAt === undefined || adoptedAt === null) return true;
    return session.drawnSinceAdopt === true || now - adoptedAt >= REATTACH_GRACE_MS;
  }

  /**
   * Whether mail stuck since `stuckSince` has waited past the time Tower reports it: when the owner
   * notice is due, and when the Stuck item (Spec 2294) counts it.
   *
   * A hold on one of Tower's own frames left on the line (`detail` {@link TOWER_FRAME_DETAIL}, Issue
   * #2427) is reported at once: no person is typing there, so there is nothing to wait out, and it
   * does not clear until someone acts.
   */
  isPastReporting(stuckSince: number, now: number, detail?: MailboxGateDetail | null): boolean {
    return detail === TOWER_FRAME_DETAIL || stuckSince <= now - this.ownerNoticeMs;
  }

  /** Agents with a pending input re-drain timer (Issue #1473; test/observability). */
  get pendingInputRetries(): ReadonlyArray<string> {
    return [...this.inputRetryTimers.keys()];
  }

  /** Per-agent consecutive input-hold count (Issue #1473; test/observability). */
  get inputHoldStreaks(): ReadonlyMap<string, number> {
    return new Map([...this.consecutiveInputHolds].map(([k, v]) => [k, v.count]));
  }

  /**
   * Arm the input re-drain for a pass this drainer did not itself run (Issue #1473).
   *
   * The `afx send` REQUEST path calls `deliverAgentMailSerialized` directly rather than going
   * through the drainer, so its outcome — `retryAfterMs` included — never reached
   * {@link armInputRetry}. The visible consequence was that a send arriving while the terminal
   * had just been typed at fell through to the quiescence trigger or the backstop, which is
   * precisely the latency the re-drain exists to remove, in the one case an operator is sitting
   * there watching. Measured, not theorised: the dev-approval evidence run timed that pass at
   * the quiescence debounce rather than one settle.
   *
   * A no-op before the drainer is started, and idempotent per agent — the timer coalesces, so a
   * request-path arm and a backstop arm for the same agent cannot stack.
   */
  noteOutcome(workspacePath: MailScope, toAgent: string, outcome: DeliveryOutcome): void {
    if (!this.ports || !this.db) return;
    this.armInputRetry(agentKey(workspacePath, toAgent), workspacePath, toAgent, outcome, this.generation);
  }

  /**
   * Arm the one-shot input re-drain and track the consecutive-input-hold diagnostic
   * (Issue #1473). Called from both pass sites, exactly where {@link recordStreak} is, so the
   * backstop tick and the fast trigger behave identically.
   *
   * The retry exists because the `'submit'` fast trigger is now provably ALWAYS held: it fires
   * synchronously from `stopComposing`, and the drain it schedules runs in a microtask, so at
   * that pass the input timestamp is `now` by construction. Without a retry, the single most
   * common "the line just cleared, deliver now" path would silently degrade to the 1.5 s
   * backstop — as would any navigation key that provokes no output of its own.
   *
   * COALESCED: while a timer is pending for an agent, later input holds do not stack another.
   * GENERATION-GUARDED like {@link scheduleDrain}, so a timer that survives a stop()/start()
   * bails instead of driving the new generation's state.
   */
  private armInputRetry(
    key: string,
    workspacePath: MailScope,
    toAgent: string,
    outcome: DeliveryOutcome,
    gen: number,
  ): void {
    if (outcome.retryAfterMs === undefined) {
      this.consecutiveInputHolds.delete(key);
      return;
    }
    // The timer serves BOTH self-clearing holds (Issue #1664 added `composer-redraw`), but the
    // streak diagnostic below is about a human at the keyboard specifically — its warning text
    // says so — and a repainting composer is not that. Arm the retry, break the input streak.
    if (outcome.detail !== 'recent-input') {
      this.consecutiveInputHolds.delete(key);
      this.armRetryTimer(key, workspacePath, toAgent, outcome.retryAfterMs, gen);
      return;
    }
    const now = this.ports?.now() ?? Date.now();
    // `since` is the START of the unbroken run, so the warning measures wall-clock, not passes.
    // `warned` makes it report once at the crossing rather than on every pass past it — the
    // streak can run for hours and the operator needs one line, not a stream.
    const streak = this.consecutiveInputHolds.get(key) ?? { count: 0, since: now, warned: false };
    streak.count += 1;
    this.consecutiveInputHolds.set(key, streak);
    const heldForMs = now - streak.since;
    if (!streak.warned && heldForMs >= CONSECUTIVE_INPUT_HOLD_WARN_MS) {
      streak.warned = true;
      this.ports?.log(
        `[inbox] ${toAgent} @ ${scopeLabel(workspacePath)} has held on recent terminal input ` +
          `continuously for ${Math.round(heldForMs / 1000)}s (${streak.count} checks). A human types ` +
          `in bursts, so an unbroken run this long usually means something is emitting input-shaped ` +
          `bytes continuously — most likely a terminal reply the gate's filter does not recognise ` +
          `(Issue #1473). Messages for this agent are NOT being delivered while this persists.`,
        'WARN',
      );
    }
    this.armRetryTimer(key, workspacePath, toAgent, outcome.retryAfterMs, gen);
  }

  /**
   * The one-shot re-drain timer shared by both self-clearing holds (Issue #1473's input settle
   * and Issue #1664's composer redraw). COALESCED — while a timer is pending for an agent, a
   * later hold does not stack another — and GENERATION-GUARDED, so a timer that survives a
   * stop()/start() bails instead of driving the new generation's state.
   */
  private armRetryTimer(
    key: string,
    workspacePath: MailScope,
    toAgent: string,
    retryAfterMs: number,
    gen: number,
  ): void {
    if (this.inputRetryTimers.has(key)) return; // a retry is already pending for this agent
    const timer = setTimeout(() => {
      this.inputRetryTimers.delete(key);
      if (this.generation !== gen) return; // stop() ran while we waited → old ports/db
      void this.scheduleDrain(workspacePath, toAgent);
    }, retryAfterMs + INPUT_RETRY_MARGIN_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.inputRetryTimers.set(key, timer);
  }

  /**
   * Agent keys that currently hold a cached gate verdict (render-gate memo).
   * Observability/test only: {@link tick} prunes this to the current held-agent set, so
   * it never grows past the number of agents holding mail.
   */
  get memoizedAgents(): ReadonlyArray<string> {
    return [...this.verdictMemo.keys()];
  }

  /** One backstop pass. Guarded against re-entry so a slow gate can't overlap ticks. */
  async tick(): Promise<void> {
    const ports = this.ports;
    const db = this.db;
    if (!ports || !db || this.ticking) return;
    this.ticking = true;
    const gen = this.generation; // bail if stop() runs mid-tick (the drainer instance is reused)
    try {
      const agents = new Map<string, { workspacePath: MailScope; toAgent: string }>();
      for (const row of listHeld(db)) {
        // A machine-scope row (mail to the Machine Manager, Spec 2041) is drained as any other:
        // its scope is null, and the ports find its session by that scope.
        agents.set(agentKey(row.workspace_path, row.to_agent), {
          workspacePath: row.workspace_path,
          toAgent: row.to_agent,
        });
      }
      // Prune the verdict memo to the current held-agent set before the pass: an agent whose
      // mail all delivered/dismissed is no longer walked here, so its cached verdict would
      // otherwise leak for the life of the process. Bounds the memo to |held agents|.
      for (const key of this.verdictMemo.keys()) {
        if (!agents.has(key)) this.verdictMemo.delete(key);
      }
      // As is the unverified run (Issue #2214): mail dismissed unread leaves no pass to clear it.
      for (const key of this.unverifiedRuns.keys()) {
        if (!agents.has(key)) this.unverifiedRuns.delete(key);
      }
      for (const [key, { workspacePath, toAgent }] of agents) {
        if (this.generation !== gen) return; // stop() ran mid-tick → bail before more work
        // Isolate each agent's pass (CMAP round 3 — Claude): a throw from classify/writeMessage/DB
        // for ONE agent must not abort the others, and — critically — must never escape this
        // setInterval-invoked tick, where the tower-server `unhandledRejection` handler would
        // exit(1) and take Tower + every terminal down. scheduleDrain already wraps its drain the
        // same way; this mirrors it so the round-2 stop() comment's "throws harmlessly" is true
        // for the backstop tick too, not just the scheduled drain.
        try {
          // Every tick re-classifies cheaply now (Spec 1313 round 2): the persistent mirror makes a
          // classify O(viewport), independent of history, so there is no expensive whole-ring render
          // to throttle — the CMAP-round-1 big-ring cooldown is retired. The verdict memo still skips
          // the re-classify for a STATIC screen (unchanged token); a moving screen just re-checks.
          const outcome = await deliverAgentMailSerialized(ports, db, workspacePath, toAgent, this.verdictMemo);
          if (this.generation !== gen) return; // stop() landed during the await → do NOT mutate the
                                               // NEW generation's freshly-cleared streak map
          this.recordStreak(key, outcome);
          this.armInputRetry(key, workspacePath, toAgent, outcome, gen);
        } catch (err) {
          ports.log(`[inbox] backstop delivery failed for ${toAgent}: ${String(err)}`);
        }
      }
      if (this.generation !== gen) return; // stop() ran during the loop → skip escalation/prune
      this.escalateOverdue(ports, db);
      this.noticeOverdue(ports, db);
      pruneTerminal(db, this.retentionDays, ports.now());
      prunePeerStorage(db, this.peerRecordRetentionDays, ports.now());
    } catch (err) {
      // Backstop for escalateOverdue/pruneTerminal (DB ops) or anything the per-agent guard missed:
      // a tick runs under setInterval, so an unhandled throw becomes an unhandledRejection → exit(1)
      // (tower-server). Log and let the next tick retry (CMAP round 3 — Claude).
      ports?.log(`[inbox] backstop tick failed: ${String(err)}`);
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Escalation pass (Spec 1313, Phase 7). Flags every held row that has crossed the
   * escalation age (`escalationMs`, default 60s) as `escalated` and emits the
   * `onEscalation` visibility broadcast + a loud log. **VISIBILITY ONLY — it never
   * delivers.** `findEscalatable` returns only not-yet-escalated held rows and
   * `markEscalated` is idempotent, so each row escalates (and broadcasts) exactly
   * once; the row still delivers only on a later clean gate pass, and the attention
   * state clears when it resolves (the row leaves the held set).
   */
  private escalateOverdue(ports: DeliveryPorts, db: Database.Database): void {
    const now = ports.now();
    let escalatedAny = false;
    for (const row of findEscalatable(db, this.escalationMs, now)) {
      // Machine-scope rows (Spec 2041) escalate as any other, with a null scope.
      if (!markEscalated(db, row.id, now)) continue;
      escalatedAny = true;
      // Age from the escalation START (max(created_at, not_before)) so a delayed row's clock
      // runs from its DUE time, not its enqueue time (Spec 1313 round 3). For a normal row
      // not_before is null → this is created_at, unchanged from before.
      const ageMs = now - Math.max(row.created_at, row.not_before ?? row.created_at);
      ports.onEscalation({
        workspacePath: row.workspace_path,
        toAgent: row.to_agent,
        mailboxId: row.id,
        ageMs,
        reason: row.reason,
        detail: row.detail,
      });
      ports.log(
        `[inbox] ESCALATED ${row.id.slice(0, 8)}… → ${row.to_agent} @ ${scopeLabel(row.workspace_path)} ` +
          `(held ${Math.round(ageMs / 1000)}s, reason ${formatVerdict(row.reason, row.detail)}) — visibility only, not delivered`
      );
    }
    // A row's escalated flag flipped → the overview-derived `mailboxEscalated` attention
    // bit changed. Fire the held-state-change event too (in addition to the per-row
    // `mailbox-escalation` above) so a client that refetches /api/overview on
    // `overview-changed` picks up the new attention state and never shows a stale flag.
    if (escalatedAny) ports.onHeldStateChange();
  }

  /** Agents with a pending owner starvation notice this lifetime (test/observability). */
  get notifiedOwnerAgents(): ReadonlyArray<string> {
    return [...this.notifiedAgents];
  }

  /**
   * Owner starvation-notice pass (Spec 1313 round 3, change 3). When an agent's OLDEST eligible
   * held row has been deliverable-but-stuck past the owner-notice threshold, alarm the agent's
   * OWNER exactly once per episode via {@link DeliveryPorts.escalateHeldToOwner} — the live
   * binding resolves the recipient architect (spawning → workspace `main` → first-registered),
   * notices an architect only for a screen it cannot verify (Issue #1897) or a dialog (Issue #2286), and enqueues ONE coalesced, gate-delivered
   * notice. When a previously-notified agent's eligible held set drains, the pending notice is
   * cleared via {@link DeliveryPorts.clearHeldOwnerNotice}. VISIBILITY ONLY — never delivers.
   *
   * The two spec guards hold by construction: {@link findStarvingAgents} excludes PRE-DUE
   * delayed rows (a scheduled send is not stuck) and NOTICE rows themselves (a notice can never
   * trigger a notice). The once-per-episode guard is {@link notifiedAgents}, armed ONLY after a
   * notice is actually enqueued (an `escalateHeldToOwner` that no-ops — no architect yet, or the
   * held agent is an architect whose hold is not one to notice — leaves the guard unset and retries next tick). The guard
   * is in memory, so `escalateHeldToOwner` also answers true, without enqueuing, for an episode an
   * earlier Tower lifetime already told (Issue #2182).
   */
  private noticeOverdue(ports: DeliveryPorts, db: Database.Database): void {
    // No notice wiring (a unit fake without these ports) → nothing to do.
    if (!ports.escalateHeldToOwner && !ports.clearHeldOwnerNotice) return;
    const now = ports.now();
    const withEligibleHeld = new Set<string>();
    for (const agent of findStarvingAgents(db, now)) {
      // Machine-scope mail (the Machine Manager's, Spec 2041) is noticed as any other; the
      // binding tells its senders, since it has no owner.
      const key = agentKey(agent.workspacePath, agent.toAgent);
      withEligibleHeld.add(key);
      if (this.isPastReporting(agent.stuckSince, now, agent.detail) && !this.notifiedAgents.has(key)) {
        // Arm the once-per-episode guard ONLY when a notice was actually enqueued. The binding
        // no-ops (returns false) when the held agent is an architect whose hold is not noticed, or no architect is
        // registered yet; marking the agent notified on that no-op would suppress the alarm for
        // the rest of the episode even after an architect appears. A falsy/absent return leaves
        // the key unset so the next tick retries.
        const enqueued = ports.escalateHeldToOwner?.({
          workspacePath: agent.workspacePath,
          toAgent: agent.toAgent,
          reason: agent.reason,
          // Issue #1482: the gate detail decides which notice the owner gets, and the streak
          // says how many consecutive checks confirmed it. Both are already tracked — the
          // detail on the row (aggregated by findStarvingAgents), the streak in the drainer's
          // own map — so this costs no new state, just carrying what we have to where the
          // human reads it.
          detail: agent.detail,
          ageMs: now - agent.stuckSince,
          heldCount: agent.count,
          streak: this.notCleanStreak.get(key) ?? 0,
        });
        if (enqueued) this.notifiedAgents.add(key);
      }
    }
    // A previously-notified agent with no eligible non-notice held row left has drained
    // (delivered/dismissed, or only pre-due scheduled rows remain) → clear the moot notice.
    for (const key of [...this.notifiedAgents]) {
      if (withEligibleHeld.has(key)) continue;
      this.notifiedAgents.delete(key);
      const { scope, toAgent } = splitAgentKey(key);
      ports.clearHeldOwnerNotice?.(scope, toAgent);
    }
  }

  /**
   * Update the per-agent liveness streak from a delivery outcome (Phase 7 surfaces
   * it): a delivered or empty pass clears the streak; a held pass grows it. Shared by
   * the backstop {@link tick} and the fast {@link scheduleDrain} trigger so both feed
   * the same telemetry.
   */
  private recordStreak(key: string, outcome: DeliveryOutcome): void {
    if (outcome.delivered.length > 0 || outcome.reason === null) {
      this.notCleanStreak.delete(key);
      this.unverifiedRuns.delete(key);
      return;
    }
    this.notCleanStreak.set(key, (this.notCleanStreak.get(key) ?? 0) + 1);
    // Liveness telemetry (Spec 1313, Phase 7 — spec line 91; extended in the render-gate
    // hardening): a sustained streak that the gate CANNOT verify means the mail will
    // NEVER deliver on its own — surface it instead of holding silently. Two such classes:
    //   • `no-profile` — the app is unrecognized (a net-new or drifted classifier);
    //   • a classifier-stuck gate detail — a recognized app whose composer can't be bounded
    //     (`no-region-end`/`no-composer-marker` = a drifted TUI layout or an unrenderable
    //     frame — e.g. a pathological #1047 ring whose whole-render yields no bounded
    //     composer; this is the liveness net that replaced the removed over-ceiling hold).
    // Scoped to those on purpose: a `busy`/`user-text` streak is a human legitimately at the
    // line (Constraint 1 — must not false-alarm), and `no-live-pty` is no session at all.
    // Only passes of those classes count (Issue #2214): a message already held on a draft when the
    // screen became unreadable is reported once that has lasted.
    // Reported once at the crossing (not per tick); the threshold, a count AND a time on the clock
    // (Issue #2505), filters transient boot/relaunch screens and a fast retry's burst of checks.
    // The pure module only reports the crossing — the live binding
    // ({@link DeliveryPorts.onLiveness}) applies the spec's "with recent output" gate and
    // does the loud log + broadcast, so an idle unknown session does not false-alarm.
    if (!isClassifierStuck(outcome.reason, outcome.detail)) {
      this.unverifiedRuns.delete(key);
      return;
    }
    const now = this.ports?.now() ?? Date.now();
    const { scope, toAgent } = splitAgentKey(key);
    // Issue #2505: a reattached session's copy, not yet redrawn, is not counted at all.
    if (!this.screenCounts(scope, toAgent, now)) {
      this.unverifiedRuns.delete(key);
      return;
    }
    const before = this.unverifiedRuns.get(key);
    const noBox = isUnverifiedScreen(outcome.detail);
    const run: UnverifiedRun = {
      passes: (before?.passes ?? 0) + 1,
      since: before?.since ?? now,
      noInputBox: noBox ? (before?.noInputBox ?? 0) + 1 : 0,
      noInputBoxSince: noBox && before !== undefined && before.noInputBox > 0 ? before.noInputBoxSince : now,
      reported: before?.reported ?? false,
    };
    this.unverifiedRuns.set(key, run);
    if (!run.reported && lastedLivenessMark(run.passes, run.since, now)) {
      run.reported = true;
      this.ports?.onLiveness({
        workspacePath: scope,
        toAgent,
        streak: run.passes,
        reason: outcome.reason,
        detail: outcome.detail,
        ...(lastedLivenessMark(run.noInputBox, run.noInputBoxSince, now) ? { noInputBox: true as const } : {}),
      });
    }
  }

  /**
   * Fast, event-driven delivery trigger (Spec 1313, Phase 5). A submit (Enter) or
   * output-quiescence signal for a session schedules a single coalesced delivery pass
   * for that agent, so a held message delivers within a microtask of the line
   * clearing instead of waiting up to one backstop interval.
   *
   * Triggers are schedulers, never authority (spec Constraint): this runs the SAME
   * gated {@link deliverAgentMailSerialized} the backstop does, so a spurious trigger
   * on a still-busy screen simply re-holds, and a missed trigger only defers delivery
   * to the next backstop tick — a trigger can never corrupt anything.
   *
   * Coalescing: while a pass is already queued for an agent, further triggers return
   * the same in-flight promise (the gate runs once, not once per trigger). The slot is
   * released just before the pass runs, so a trigger arriving *during* a pass queues
   * exactly one follow-up; the per-agent {@link KeyedSerializer} keeps passes from
   * overlapping. No-op (resolved) until the drainer is started, and never rejects — a
   * gate/write error is logged and left for the backstop, mirroring the tick.
   */
  scheduleDrain(workspacePath: MailScope, toAgent: string): Promise<void> {
    const ports = this.ports;
    const db = this.db;
    if (!ports || !db) return Promise.resolve();
    const gen = this.generation; // bail if stop() runs before this queued drain executes
    const key = agentKey(workspacePath, toAgent);
    const existing = this.scheduledDrains.get(key);
    if (existing) return existing;
    const run = Promise.resolve().then(async () => {
      // Bail before touching ANY shared state if the generation moved (stopped/restarted before we
      // ran → old ports/db), and release our coalescing slot only if it is still OURS (CMAP round 3
      // — Codex). The old code deleted `scheduledDrains[key]` unconditionally and BEFORE the
      // generation check: a stop()/start()+new scheduleDrain for the same key installs a NEW-
      // generation run in that slot, and the unconditional delete would drop that live slot.
      if (this.generation !== gen) return;
      if (this.scheduledDrains.get(key) === run) this.scheduledDrains.delete(key);
      try {
        // NB: the fast trigger classifies FRESH (no verdict memo). A submit/quiescence
        // trigger fires precisely because the ring just changed, so it must re-check the
        // gate — the memo is the backstop tick's optimization for a STATIC ring, not this
        // event-driven re-check. tick owns and prunes the memo alone.
        const outcome = await deliverAgentMailSerialized(ports, db, workspacePath, toAgent);
        if (this.generation !== gen) return; // stop() landed during the await → do NOT mutate the
                                             // NEW generation's freshly-cleared streak map
        this.recordStreak(key, outcome);
        this.armInputRetry(key, workspacePath, toAgent, outcome, gen);
      } catch (err) {
        ports.log(`[inbox] scheduled drain failed for ${toAgent}: ${String(err)}`);
      }
    });
    this.scheduledDrains.set(key, run);
    return run;
  }
}
