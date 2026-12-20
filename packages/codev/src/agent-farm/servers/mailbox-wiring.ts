/**
 * Live-Tower wiring for mailbox delivery (Spec 1313, Phase 4).
 *
 * `mailbox-delivery.ts` holds the PURE orchestration (persist → gate → deliver |
 * hold) behind the {@link DeliveryPorts} seam. This module binds those ports to
 * the real Tower — the live terminal registry, the render-gate, paced PTY writes,
 * and the WebSocket message bus — and owns the backstop drainer's lifecycle,
 * which replaces the retired in-memory `SendBuffer`.
 *
 * Keeping the wiring here (not in the pure module) is what lets the orchestration
 * be unit-tested without a live Tower, and lets `handleSend` and the drainer share
 * exactly one delivery path (and one per-agent write serializer).
 */

import { loadMachineLayers, resolvePeerSettings } from '../../lib/config.js';
import { PEER_MIN_RETENTION_DAYS } from '../peer/store.js';
import { terminalDeliverySignals, type PtySession, type RepaintNudgeCause, type ReplayRereadOutcome } from '../../terminal/pty-session.js';
import type { SessionScreen } from '../../terminal/session-screen.js';
import { getWorkspaceTerminals, getTerminalManager } from './tower-terminals.js';
import { broadcastMessage, resolveAgentInRegistry, isResolveError, liveGrantWorld, senderAgent } from './tower-messages.js';
import { remoteMailAllowed } from '../peer/receiver.js';
import { currentRegistration } from '../peer/cloud-wiring.js';
import { submitMessagePaced } from './message-write.js';
import {
  bufferLines,
  classifyBuffer,
  composerRegionFingerprint,
  describeScreenShape,
  readInputBox,
  type GateProfile,
  type GateVerdict,
} from './render-gate.js';
import { noProfileCauses, resolveAgentProfile, type ConfiguredAgentKind } from './gate-profiles.js';
import { formatOwnerNoticeBody, isStuckHold, type HoldFacts } from './held-words.js';
import { sessionProfileSources, type SessionAgent } from './agent-profile.js';
import { getGlobalDb } from '../db/index.js';
import { getArchitectByName, getBuilder } from '../state.js';
import { resumeCommandFor } from '../lib/workspace-import/builder-notices.js';
import { formatBuilderMessage } from '../utils/message-format.js';
import { workspaceKey } from '../utils/workspace-path.js';
import {
  dialogOfDetail,
  formatVerdict,
  isRecognisedScreen,
  isUnverifiableVerdict,
  isUnverifiedScreen,
  NO_INPUT_BOX_WORDS,
  OLD_SESSION_PROCESS_WORDS,
  OPEN_PANEL_REMEDY,
  TOWER_FRAME_REMEDY,
} from '@cluesmith/codev-sdk/hold-verdict';
import { othersAtScreen, type OthersAtScreen, type ScreenPeer } from './recognised-screen.js';
import {
  enqueue as enqueueMailbox,
  supersede as supersedeMailbox,
  dismissHeldWithKey,
  dismissHeldWithKeyPrefix,
  findHeldSenders,
  noticedThisEpisode,
  NOTICE_SUPERSEDE_PREFIX,
  type HeldSender,
  type MailScope,
} from '../db/mailbox.js';
import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import { machineManagerHoldNote, machineManagerPresence } from './machine-manager-presence.js';
import path from 'node:path';
import {
  MailboxDrainer,
  normalizeForEcho,
  PASTE_PLACARD_NEEDLES,
  type EchoWatch,
  type UnverifiedDeliveryInfo,
  type DeliveryPorts,
  type DeliverySession,
  type DeliveredBroadcast,
  type EscalationInfo,
  type LivenessInfo,
  type HeldOwnerNoticeInfo,
  deliverAgentMailSerializedWithin,
  scopeLabel,
} from './mailbox-delivery.js';
import type { HeldAgentReason, MailboxEscalationPayload, NoSessionFacts } from '@cluesmith/codev-types';

export { formatOwnerNoticeBody } from './held-words.js';

/**
 * "Recent output" window for the liveness diagnostic (Spec 1313, Phase 7 — spec line
 * 91). A classifier-stuck streak only raises the loud log/broadcast when the session emitted
 * output within this window: that distinguishes a genuinely broken/unknown classifier on
 * a LIVE, producing app (worth alarming) from a dormant unknown session (still visible in
 * `afx inbox`, but no loud alarm). Not asked of a recognized app whose screen has shown no input
 * box throughout (Issue #2214): that app is idle by nature. Sized well above the streak's own duration
 * (threshold × backstop interval ≈ 15s) so an actively-failing app comfortably qualifies.
 */
const LIVENESS_RECENT_OUTPUT_MS = 30_000;

type LogFn = (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;

/**
 * The SSE broadcast fn (Tower's `broadcastNotification`), wired once at boot via
 * {@link setMailboxBroadcaster}. Mirrors `codev-config-watcher.ts`'s
 * `setCodevConfigNotifier` pattern: the pure delivery module and the boot-time drainer
 * have no `RouteContext`, so the two held-set SSE events they raise
 * (`overview-changed` on a held-state change, `mailbox-escalation` on an age crossing)
 * are fanned out through this module singleton instead. Undefined until boot wires it,
 * so `makeDeliveryPorts` is safe to call before Tower is up (unit tests never set it,
 * making the ports genuine no-ops).
 */
type MailboxBroadcastFn = (n: { type: string; title: string; body: string; workspace?: string }) => void;
let mailboxBroadcaster: MailboxBroadcastFn | undefined;

/** Wire the SSE broadcast fn once at Tower startup (see {@link MailboxBroadcastFn}). */
export function setMailboxBroadcaster(fn: MailboxBroadcastFn): void {
  mailboxBroadcaster = fn;
}

/**
 * The live, writable {@link PtySession} for an agent in a workspace, or `null`
 * when there is no usable live PTY — unknown agent, an exited session (the
 * PtyManager keeps an exited session for 30 s, so a stale hit is still filtered
 * here), or a session whose shellper connection is down (#1198). A `null` result
 * makes the delivery hold `no-live-pty` rather than write into the void.
 *
 * `toAgent` is the canonical identity stored on the row (a builder id or a
 * specific architect name), so an exact key match against the routing sub-maps is
 * correct — and because rows address the AGENT, a respawned terminal (new id, same
 * builder id) transparently drains its predecessor's held mail.
 */
export function resolveLiveSessionForAgent(scope: MailScope, toAgent: string): PtySession | null {
  const tid = scope === null ? machineManagerTerminalFor(toAgent) : workspaceTerminalFor(scope, toAgent);
  if (!tid) return null;
  const session = getTerminalManager().getSession(tid);
  if (!session || !session.writable) return null;
  return session;
}

/** An agent's terminal on the workspace map. */
function workspaceTerminalFor(workspacePath: string, toAgent: string): string | undefined {
  const entry = getWorkspaceTerminals().get(workspacePath);
  if (!entry) return undefined;
  return entry.builders.get(toAgent) ?? entry.architects.get(toAgent) ?? entry.shells.get(toAgent);
}

/**
 * The machine-scope branch (Spec 2041): the one agent in machine scope is the Machine Manager,
 * whose live terminal its own module holds, never the workspace map.
 */
function machineManagerTerminalFor(toAgent: string): string | undefined {
  if (toAgent !== MACHINE_MANAGER_ADDRESS) return undefined;
  return machineManagerPresence()?.terminalId() ?? undefined;
}

/**
 * The inverse of {@link resolveLiveSessionForAgent}: reverse-map a live session id to
 * the agent it serves (`{ workspacePath, toAgent }`), or `null` when the id belongs to
 * no registered agent — a plain shell nobody addresses, or a session already torn
 * down. Drives the Phase 5 fast triggers: a submit/quiescence signal carries only the
 * session id, and delivery is keyed on the canonical agent, so the id must be resolved
 * back before scheduling a drain. Iterates the routing registry (agents per active
 * workspace — small) which is cheap at trigger frequency and coalesced downstream. The
 * agent name it returns is the same canonical identity the row is addressed to, so a
 * respawned terminal's signal still resolves to the right held mail.
 */
export function resolveAgentForSession(
  sessionId: string
): { workspacePath: MailScope; toAgent: string } | null {
  // The Machine Manager's terminal is on no workspace's map (Spec 2041): its mail is machine scope.
  if (machineManagerPresence()?.terminalId() === sessionId) return { workspacePath: null, toAgent: MACHINE_MANAGER_ADDRESS };
  for (const [workspacePath, entry] of getWorkspaceTerminals()) {
    for (const registry of [entry.builders, entry.architects, entry.shells]) {
      for (const [agent, tid] of registry) {
        if (tid === sessionId) return { workspacePath, toAgent: agent };
      }
    }
  }
  return null;
}

/**
 * The classifier profile for a session, resolving the wrapped-launch case. A real
 * builder runs through `.builder-start.sh`, so `session.command` is the shell, not
 * the agent, and the command alone resolves no profile. We then read the
 * launch script (exactly as `afx refresh` does) to recover the underlying harness
 * command and resolve against that. When neither names a harness — an agent started
 * through a wrapper script — the harness the owner's config names for that kind of
 * agent decides, as it does on the launch side (Issue #2083; `agent` says which kind,
 * and callers without one skip that tier). Still `null` → the delivery holds
 * `no-profile` (fail-safe by construction: an unknown agent is held and surfaced,
 * never guessed). See {@link resolveAgentProfile}.
 *
 * Identity precedence (PIR #1475): `session.command` is AUTHORITATIVE where it can
 * be — it reads through to the identity the attached shellper states in its WELCOME
 * frame, i.e. the argv the process that owns the PTY actually spawned, refreshed
 * across reconnects and SPAWN relaunches. Only when no shellper identity is
 * available (a local node-pty session, a pre-#1475 shellper still running from
 * before an upgrade, or a payload that failed validation) does it fall back to the
 * Spec 1313 chain: the persisted `terminal_sessions.command`, then the legacy
 * self-heal from config. So the stale-row hazard this comment used to describe — a
 * user re-points `shell.architect` at a different harness while the row still names
 * the old one — no longer decides the profile for a shellper-backed session; the
 * running process does.
 *
 * The fallback tier keeps its original safety property, and it is worth knowing why
 * it is thin: a stale command fails CLOSED rather than misdelivering only because
 * CLAUDE_PROFILE and CODEX_PROFILE are behaviourally identical (same marker + region
 * patterns) and any cross-family mismatch (e.g. agy's `> ` marker) fails the
 * composer-marker test → not clean → held. That is a property of the current profile
 * TABLE, not of the design. It matters less now that the authoritative tier exists,
 * but it is still what protects the fallback the day codex/claude markers diverge.
 */
export function resolveProfileForSession(session: DeliverySession, agent?: SessionAgent): GateProfile | null {
  return resolveAgentProfile(sessionProfileSources(session, agent));
}

/** The kind of agent `toAgent` is in `scope`, by the registry Tower routes mail on (Issue #2083). */
export function agentKindOf(scope: MailScope, toAgent: string): ConfiguredAgentKind | null {
  if (scope === null) return toAgent === MACHINE_MANAGER_ADDRESS ? 'machine-manager' : null;
  const entry = getWorkspaceTerminals().get(scope);
  if (entry?.builders.has(toAgent)) return 'builder';
  if (entry?.architects.has(toAgent)) return 'architect';
  return null;
}

/**
 * Classify a session's CURRENT screen for the gate (Spec 1313 render-gate round 2). Reads the
 * session's persistent {@link SessionScreen} mirror — a bounded headless Terminal fed the
 * session's output from birth — and runs the shared classifier on its viewport. This replaces
 * the old whole-ring re-render (`classifyScreen(ringBuffer.getAll()…)`), which #1205's 2 MiB
 * partial cap could hand a TORN frame → a permanent false-`busy` hold for the busiest agents.
 *
 * The delivery path only ever calls this with a live session resolved by
 * {@link resolveLiveSessionForAgent} — always a `PtySession`, which carries the mirror — so the
 * cast is sound. A session that has produced NO output yet has no mirror (`gateScreen` is null);
 * that is not a verified-empty prompt, so it classifies not-clean (`no-composer-marker`), exactly
 * as an empty replay always did. `SessionScreen.read()` flushes the parser, so the buffer the
 * shared {@link classifyBuffer} reads reflects every byte the session had emitted when this was
 * called — which is what makes the composer fingerprint the delivery path takes immediately
 * afterwards (with no intervening await) the freshest reading of the composer available to it.
 * Issue #1664 retired the whole-screen `bytesWritten` TOCTOU this note used to name.
 *
 * Issue #2199: this is where the gate's verdict on the live mirror is produced (delivery, the
 * sign-in screens and the Machine Manager's readiness all come here; `recognised-screen.ts` also
 * runs the classifier, only to name a first-run screen for display). So it is also where the
 * session learns that the gate has read a composer (a clean or a typed-text verdict), which
 * spends its repaint nudge, and where an unverified-screen hold episode ends for the log.
 */
export async function classifyAgentScreen(session: DeliverySession, profile: GateProfile): Promise<GateVerdict> {
  const screen = (session as PtySession).gateScreen;
  let verdict: GateVerdict;
  if (screen) {
    const { term, cols, rows } = await screen.read();
    verdict = classifyBuffer(term, cols, rows, profile);
  } else {
    verdict = { clean: false, reason: 'busy', detail: 'no-composer-marker' };
  }
  const pty = session as PtySession;
  if (!pty.needsAdoptedRedraw && (verdict.clean || verdict.detail === 'user-text') && typeof pty.noteComposerShown === 'function') {
    pty.noteComposerShown();
  }
  if (!isUnverifiedScreen(verdict.detail)) repaintSkipLogged.delete(session);
  return verdict;
}

/**
 * Issue #2214: has Tower found no input box on `toAgent`'s screen for a while? True when its held
 * mail has met a screen the gate cannot verify for the liveness threshold of passes, and the screen
 * copy still classifies so (`no-composer-marker` / `no-region-end`). Read live from the mirror as
 * parsed so far, never stored, so it ends when the app draws its input box again or the hold ends.
 * False with no session, mirror, profile or drainer, and while output is still unparsed.
 *
 * It says no more than that: an open panel, a picker, an app whose look has changed and one that
 * exited to a shell all read this way, and Tower does not guess which (`NO_INPUT_BOX_WORDS`).
 */
export function noInputBoxFor(scope: MailScope, toAgent: string, session?: DeliverySession | null): boolean {
  if (!noInputBoxRunFor(scope, toAgent)) return false;
  const live = session === undefined ? resolveLiveSessionForAgent(scope, toAgent) : session;
  const view = (live as PtySession | null)?.gateScreen?.peek();
  if (!live || !view) return false;
  const profile = resolveProfileForSession(live, { kind: agentKindOf(scope, toAgent), scope, name: toAgent });
  return profile !== null && isUnverifiedScreen(classifyBuffer(view.term, view.cols, view.rows, profile).detail);
}

/**
 * The part of {@link noInputBoxFor} that is the drainer's memory alone: `toAgent` has held mail, and its
 * latest passes, for the liveness threshold, found no input box. False once that mail is gone.
 */
export function noInputBoxRunFor(scope: MailScope, toAgent: string): boolean {
  return drainer?.noInputBoxPastThreshold(scope, toAgent) === true;
}

/**
 * Issue #1897: is `toAgent`'s held mail on a screen the gate cannot verify, at a session whose
 * process predates Issue #2234's fix ({@link PtySession.predatesOutputFix})? Such a process can
 * drop the end of a redraw on its way to Tower without a word, so every surface that words the
 * hold names that cause and its remedy (the sdk's `OLD_SESSION_PROCESS_WORDS`) in place of the
 * no-input-box guess. `detail` is the hold's gate detail; false for any other hold, and with no
 * live session.
 */
export function predatesOutputFixFor(
  scope: MailScope,
  toAgent: string,
  detail: string | null | undefined,
  session?: DeliverySession | null,
): boolean {
  return isUnverifiedScreen(detail) && sessionPredatesOutputFix(scope, toAgent, session);
}

/** Issue #1897: does `toAgent`'s live session run on a process older than Issue #2234's fix? False with none. */
function sessionPredatesOutputFix(scope: MailScope, toAgent: string, session?: DeliverySession | null): boolean {
  const live = session === undefined ? resolveLiveSessionForAgent(scope, toAgent) : session;
  return (live as PtySession | null)?.predatesOutputFix === true;
}

/** Issue #1897: where the session's terminal log stood, so a replay can stop at this moment. */
function diskLogWords(pty: PtySession): string {
  const length = typeof pty.diskLogLength === 'undefined' ? null : pty.diskLogLength;
  return length === null ? 'no terminal log length for it' : `its terminal log stood at byte ${length}`;
}

/**
 * The live binding for {@link DeliveryPorts.composerFingerprint} (Issue #1664) — the delivery
 * path's composer-stability signal.
 *
 * Reads the SAME `SessionScreen` mirror {@link classifyAgentScreen} classifies, so stability
 * and emptiness can never be answered about different screens. SYNCHRONOUS, via
 * `SessionScreen.peek()`: the in-lock precheck that consumes it cannot await (see the port's
 * contract). A session with no mirror has produced no output and shows no composer, so it
 * fingerprints `null` — indeterminate, which the delivery path treats as moved.
 */
export function composerFingerprintForSession(session: DeliverySession, profile: GateProfile): string | null {
  const screen = (session as PtySession).gateScreen;
  if (!screen) return null;
  // `peek()` answers `null` while any fed byte is still unparsed (CMAP round 2 — codex): a grid
  // that is missing the very redraw we are checking for would compare EQUAL and permit the
  // write. Pass the refusal straight through — the delivery path reads `null` as "the composer
  // moved" and holds, which self-clears a parse turn later.
  const view = screen.peek();
  if (!view) return null;
  return composerRegionFingerprint(view.term, view.cols, view.rows, profile);
}

/**
 * Sessions whose current unverified-screen hold episode has already logged why it was not nudged
 * (Issue #2199). An episode ends when the gate reads anything but an unverified screen
 * ({@link classifyAgentScreen}) or a nudge runs. An adoption is a new session object, so it
 * starts afresh; the in-place reconnect keeps the session, its mirror and its episode.
 */
const repaintSkipLogged = new WeakSet<DeliverySession>();

/**
 * The live binding for {@link DeliveryPorts.requestRepaint} (Issue #2164): run the session's
 * one-row resize wiggle and log what came of it. `PtySession.nudgeRepaint` itself decides
 * whether this session qualifies (adopted from a replay or told output was dropped, no composer
 * read on it since, not yet asked twice; Issue #2234), so a call for any other session changes
 * nothing and answers `false`; that is logged with its reason once per hold episode (Issue
 * #2199), so a hold that stays can be read from the log. The same entry carries a masked
 * description of the screen copy the gate read ({@link describeScreenShape}: shape only, never
 * text), naming which of `profile`'s anchors failed, so a hold nothing will redraw explains itself
 * without anyone reading the screen.
 */
export async function requestRepaintForSession(
  session: DeliverySession, log: LogFn, profile: GateProfile, detail?: GateVerdict['detail'],
): Promise<boolean> {
  const pty = session as PtySession;
  if (detail !== undefined && pty.needsAdoptedRedraw) {
    const redrew = await pty.requestAdoptedRedraw();
    if (redrew !== undefined) {
      if (redrew) log('INFO', `[inbox] redrew adopted terminal ${pty.id} before rechecking ${detail}`);
      return redrew;
    }
  }
  // An ordinary draft is not a request for the old mailbox nudge or replay reread.
  if (detail === 'user-text') return false;
  // Issue #1897: a session process older than #2234's fix cuts large draws short on their way here,
  // its answer to a redraw request included, so asking would only cut the copy again. Its replay
  // holds every byte: rebuild the copy from that instead, and never ask.
  if (pty.canRereadReplay === true) {
    return rereadForSession(pty, log, profile);
  }
  if (typeof pty.nudgeRepaint !== 'function') return false;
  // Issue #1897: taken before the ask, whose answer the log then holds too; the gate's no-composer
  // read was just before this call.
  const readAt = diskLogWords(pty);
  const outcome = await pty.nudgeRepaint();
  // Nothing was changed: nothing new on the screen to read.
  if (outcome === 'not-armed' || outcome === 'unavailable') {
    if (!repaintSkipLogged.has(session)) {
      repaintSkipLogged.add(session);
      let shape = ['no screen copy: the session has drawn nothing'];
      if (pty.gateScreen) {
        const { term, cols, rows } = await pty.gateScreen.read();
        shape = describeScreenShape(term, cols, rows, profile);
      }
      log(
        'INFO',
        `[inbox] terminal ${pty.id}: no composer on the screen copy the gate reads (${diskLogWords(pty)}); did not ask the app ` +
          `to redraw (${outcome}): ${pty.repaintNudgeSkipReason}. What the gate read (masked, shape only):\n` +
          shape.map((line) => `  ${line}`).join('\n'),
      );
    }
    return false;
  }
  repaintSkipLogged.delete(session);
  const cause = pty.repaintNudgeCause;
  log(
    outcome === 'restore-failed' ? 'WARN' : 'INFO',
    `[inbox] terminal ${pty.id}: no composer on the screen copy the gate reads (${readAt}); asked the app to redraw` +
      `${pty.repaintNudgesRun > 1 ? ' again, the last time' : ''} (one-row resize and back): ${outcome}` +
      `${cause ? `. Why: ${REPAINT_CAUSE_WORDS[cause]}` : ''}`,
  );
  return true;
}

/** Issue #1897: why a re-read changed nothing, for Tower's log (`drawing` is not logged: the next pass tries). */
const REREAD_SKIP_WORDS: Record<Exclude<ReplayRereadOutcome, 'reread' | 'drawing'>, string> = {
  unchanged: 'the app has drawn nothing since the last re-read, so its replay would rebuild the same screen',
  'drew-during': 'the app drew while the replay was read, so the replay was not used; the next pass reads it again',
  empty: 'the session process sent no replay',
  failed: 'the second connection or its replay did not come',
  unavailable: "the session cannot be re-read now (Tower's connection to its session process is down or changed, or a re-read is already in progress)",
};

/**
 * Issue #1897: the re-read in place of a redraw request, for a session whose process predates
 * #2234's fix ({@link PtySession.rereadFromSessionProcess}), and its line in Tower's log: what it
 * cost when it ran, and once per hold why it did not (with the masked shape of what the gate read).
 * Resolves true only when the copy was rebuilt, so the gate reads it again.
 */
async function rereadForSession(pty: PtySession, log: LogFn, profile: GateProfile): Promise<boolean> {
  const readAt = diskLogWords(pty);
  const outcome = await pty.rereadFromSessionProcess();
  if (outcome === 'reread') {
    repaintSkipLogged.delete(pty);
    const cost = pty.lastReread;
    log(
      'INFO',
      `[inbox] terminal ${pty.id}: no composer on the screen copy the gate reads (${readAt}); its session process predates ` +
        "Issue #2234's fix and can cut a draw short on its way to Tower, so Tower rebuilt the copy from that process's " +
        `replay instead of asking the app to redraw (${cost ? `${cost.bytes} bytes in ${cost.ms} ms, ` : ''}` +
        'over a second read-only connection: no key, no resize)',
    );
    return true;
  }
  if (outcome === 'drawing' || repaintSkipLogged.has(pty)) return false;
  repaintSkipLogged.add(pty);
  let shape = ['no screen copy: the session has drawn nothing'];
  if (pty.gateScreen) {
    const { term, cols, rows } = await pty.gateScreen.read();
    shape = describeScreenShape(term, cols, rows, profile);
  }
  const error = outcome === 'failed' && pty.lastReread?.error ? ` (${pty.lastReread.error})` : '';
  log(
    outcome === 'failed' || outcome === 'empty' ? 'WARN' : 'INFO',
    `[inbox] terminal ${pty.id}: no composer on the screen copy the gate reads (${readAt}); did not rebuild it from its ` +
      `session process's replay (${outcome}): ${REREAD_SKIP_WORDS[outcome]}${error}. What the gate read (masked, shape only):\n` +
      shape.map((line) => `  ${line}`).join('\n'),
  );
  return false;
}

/** Why the app was asked to redraw, for the line that says it was (Issue #2234). */
export const REPAINT_CAUSE_WORDS: Record<RepaintNudgeCause, string> = {
  adopted: 'Tower adopted the session after a restart, so its screen copy was rebuilt from a replay',
  gap: 'its session process said it dropped output on the way to Tower',
  'composer-lost':
    'a composer the gate had read is gone, and its session process predates Issue #2234 so drops output without saying so',
};

/**
 * How long {@link watchEchoOnScreen}'s verification waits for a delivered message's header to
 * show up, and how often it re-reads while waiting (Issue #1573).
 *
 * Measured 2026-09-01 against live claude and codex PTYs: the header is on screen from the
 * first sample after the write completes (the composer echoes it as it is typed, before the
 * Enter that submits it), and remains present at every sample out to +5 s. The budget is
 * therefore slack for a loaded machine, not the expected cost — the common case returns on the
 * first read with no added latency. It is bounded because the `afx send` request path awaits
 * this before answering the sender.
 *
 * Issue #1584: the delivery path calls `verify()` at most TWICE (a second window for a slow
 * renderer, no bytes written), so this constant is half the worst-case wait a sender sees —
 * ~1.2 s. Raising it raises that, and the answer is no longer a retry decision: an unconfirmed
 * delivery is recorded as delivered-unverified, never re-written.
 */
const ECHO_VERIFY_TIMEOUT_MS = 600;
const ECHO_VERIFY_POLL_MS = 50;

/**
 * How many times each of `needles` appears in the session's rendered mirror right now.
 *
 * A COUNT rather than a boolean because presence alone is not evidence (CMAP round 1 — codex):
 * a previous delivery attempt's echo sits in the same scrollback, so "the header is on screen"
 * would certify a retry whose bytes the composer swallowed. Comparing against a pre-write
 * sample is what ties the evidence to the write that is being judged.
 *
 * Reads the SAME `SessionScreen` the render gate classifies, so verification and gating can
 * never disagree about what the terminal shows, and scans its full retained buffer rather than
 * the viewport — a long message scrolls its own header into scrollback while it types.
 */
async function countEchoOnScreen(screen: SessionScreen, needles: readonly string[]): Promise<number[]> {
  const { term } = await screen.read();
  const text = normalizeForEcho(bufferLines(term).join('\n'));
  return needles.map((needle) => {
    let count = 0;
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++;
    return count;
  });
}

/**
 * Open an echo watch on a session (Issue #1573) — the live binding for
 * {@link DeliveryPorts.watchEcho}.
 *
 * Samples the terminal BEFORE the write, then `verify()` polls until the needle — or a paste
 * placard (Issue #1567, {@link PASTE_PLACARD_NEEDLES}) — appears MORE often than it did in that
 * sample. New evidence, not mere presence.
 *
 * A session with no mirror has produced no output and therefore cannot echo anything, so its
 * watch verifies `false` rather than passing.
 *
 * Known residuals — these are why a negative is "could not confirm", not "not delivered". Issue
 * #1584: they are also why a negative must NOT trigger a redelivery. Each recurs for the same
 * message on every attempt, so holding-and-rewriting on one of them is a loop that cannot
 * converge — #1583 saw a message re-injected dozens of times on exactly the second one. The
 * caller now commits the delivery and reports it unverified instead. None is designed around
 * here; #1578 tracks smarter verification:
 *   - a harness on the ALTERNATE screen buffer has no scrollback, so a message longer than one
 *     viewport can scroll its header out of reach and never confirm. The agy profile boots into
 *     the alternate buffer and was not measurable here (unauthenticated).
 *   - a very long write can evict the pre-write copy from the 1000-line mirror, so the count
 *     comes back equal rather than greater and a genuine delivery reads as unconfirmed.
 *   - an unconfirmed delivery re-reads and re-normalizes the retained buffer once per poll
 *     while the `afx send` request waits. Bounded by the timeout (and by the delivery path's
 *     two windows, ~1.2 s total), and off the happy path entirely — the measured case confirms
 *     on the first read.
 */
export async function watchEchoOnScreen(session: DeliverySession, needle: string): Promise<EchoWatch> {
  const screen = (session as PtySession).gateScreen;
  if (!screen) return { verify: () => Promise.resolve(false) };
  // Issue #1567: a long frame is a bracketed paste, which the composer shows as a placard
  // until it is submitted — so a new placard is as much evidence as a new header.
  const needles = [needle, ...PASTE_PLACARD_NEEDLES];
  const before = await countEchoOnScreen(screen, needles);
  return {
    verify: async (): Promise<boolean> => {
      const deadline = Date.now() + ECHO_VERIFY_TIMEOUT_MS;
      for (;;) {
        const after = await countEchoOnScreen(screen, needles);
        if (after.some((n, i) => n > before[i])) return true;
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, ECHO_VERIFY_POLL_MS));
      }
    },
  };
}

/**
 * How long {@link confirmSubmittedOnScreen} waits to see a delivered frame leave the input line after
 * its Enter, and how often it reads (Issue #2427). An app clears its line in the frame after the
 * Enter, so the common case answers on its second read; the wait is slack for a loaded machine, and
 * bounded because the `afx send` request path awaits it.
 */
const SUBMIT_CONFIRM_TIMEOUT_MS = 1_200;
const SUBMIT_CONFIRM_POLL_MS = 50;

/**
 * Did a frame just written leave the input line after its Enter (Issue #2427)? The live binding for
 * {@link DeliveryPorts.confirmSubmitted}.
 *
 * Reads the gate's own screen copy and its own input-box reader (`readInputBox`), so this check and
 * the gate cannot disagree about what is on the line. `true` once two reads in a row find an input
 * box holding none of `evidence`: two, so one frame caught mid-repaint cannot answer for the line.
 * `false` at the deadline: the frame is still on the line, or no input box could be read, and either
 * way Tower cannot say it was submitted. A session with no screen copy answers `false` for the same
 * reason.
 */
export async function confirmSubmittedOnScreen(
  session: DeliverySession,
  profile: GateProfile,
  evidence: readonly string[],
): Promise<boolean> {
  const screen = (session as PtySession).gateScreen;
  if (!screen) return false;
  const deadline = Date.now() + SUBMIT_CONFIRM_TIMEOUT_MS;
  let clearReads = 0;
  for (;;) {
    const { term, rows } = await screen.read();
    const box = readInputBox(term, rows, profile);
    const text = box === null ? null : normalizeForEcho(box);
    const onLine = text === null || evidence.some((needle) => text.includes(needle));
    clearReads = onLine ? 0 : clearReads + 1;
    if (clearReads >= 2) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, SUBMIT_CONFIRM_POLL_MS));
  }
}

/** Convert a delivered-message frame to the WebSocket bus shape and broadcast it. */
function broadcastDelivered(frame: DeliveredBroadcast): void {
  broadcastMessage({
    type: 'message',
    from: { project: frame.from.project ?? 'unknown', agent: frame.from.agent ?? 'unknown' },
    to: frame.to,
    content: frame.content,
    metadata: { source: 'mailbox' },
    timestamp: new Date(frame.timestamp).toISOString(),
  });
}

/**
 * Build the {@link DeliveryPorts} bound to the live Tower. Cheap (closures over
 * module singletons), so `handleSend` may construct one per request and the
 * drainer one at boot; the shared state that matters (the per-agent write
 * serializer) lives in `mailbox-delivery.ts`, not here.
 */
export function makeDeliveryPorts(log: LogFn): DeliveryPorts {
  return {
    getSessionForAgent: (ws, agent) => resolveLiveSessionForAgent(ws, agent),
    resolveProfile: (session, scope, toAgent) =>
      resolveProfileForSession(session, { kind: agentKindOf(scope, toAgent), scope, name: toAgent }),
    classify: (session, profile) => classifyAgentScreen(session, profile),
    // Issue #1664: the composer-stability signal that replaced whole-screen output quiescence.
    // Same mirror as `classify`, read synchronously so the in-lock precheck can use it too.
    composerFingerprint: (session, profile) => composerFingerprintForSession(session, profile),
    // Issue #2164: one redraw for an app Tower adopted from a replay that holds no current frame.
    requestRepaint: (session, profile, detail) => requestRepaintForSession(session, log, profile, detail),
    // Issue #1365: the write edge takes the session's per-terminal submission lock as a
    // LEAF inside the per-agent serializer, so a gated delivery and a concurrent
    // `--interrupt`/`--escape` can no longer interleave. The precheck is the delivery
    // module's, re-run inside that lock.
    writeMessage: (session, msg, noEnter, precheck, strategy) =>
      submitMessagePaced(session, msg, noEnter, precheck, undefined, strategy),
    // Issue #1573: the only end-to-end evidence that the bytes reached the terminal — opened
    // before the write. Issue #1584: consulted AFTER the row is marked delivered, because the
    // commit is what makes a completed write un-repeatable; this only decides what we report.
    watchEcho: (session, needle) => watchEchoOnScreen(session, needle),
    // Issue #2427: and after the Enter, whether the frame left the input line, on the same screen copy.
    confirmSubmitted: (session, profile, evidence) => confirmSubmittedOnScreen(session, profile, evidence),
    broadcast: (frame) => broadcastDelivered(frame),
    onHeldStateChange: (workspacePath) => broadcastHeldStateChange(workspacePath ?? undefined),
    onEscalation: (info) => broadcastEscalation(info),
    onLiveness: (info) => surfaceLiveness(info, log),
    // Issue #1584: an unconfirmed delivery is committed, not retried, so this notice is the
    // only human-facing trace for a cron/backstop send with no sender waiting on a response.
    onUnverifiedDelivery: (info) => surfaceUnverifiedDelivery(info),
    escalateHeldToOwner: (info) => escalateHeldToOwner(info, log),
    clearHeldOwnerNotice: (ws, agent) => clearHeldOwnerNotice(ws, agent),
    // Spec 1967: the switch and the grants as they are at the instant of the write; Spec 2125: and
    // the registration role grants count under.
    remoteDeliveryAllowed: (row) => remoteMailAllowed(getGlobalDb(), liveGrantWorld(), currentRegistration(), row),
    log: (m, level) => log(level ?? 'INFO', m),
    now: () => Date.now(),
  };
}

/** Pseudo-sender identity for Tower's own notices: starvation (Spec 1313 round 3, change 3) and late refusal (#2034). */
const NOTICE_SENDER = 'af-mailbox';

/** Supersede key for the single pending owner notice ABOUT a starving `toAgent`. */
function noticeSupersedeKey(toAgent: string): string {
  return `${NOTICE_SUPERSEDE_PREFIX}${toAgent}`;
}

/**
 * Issue #2189: an overview's `heldReasons` with the facts Tower's registry holds that word each
 * hold: a `no-live-pty` entry's session facts, a `no-profile` entry's agent kind, and (Issue #2214)
 * a `busy` entry's `noInputBox` when its screen has shown no input box for a while. The owner notice
 * words the same holds from the same facts. Applied on each request, as the live agent facts are,
 * because the registry changes without the overview being rebuilt. Returns a new record and leaves
 * `heldReasons` as it was, because the overview's nested objects are shared between callers and
 * read-only (`OverviewCache.getOverview`).
 */
export function withHeldFacts(heldReasons: Record<string, HeldAgentReason>, workspacePath: string): Record<string, HeldAgentReason> {
  return Object.fromEntries(
    Object.entries(heldReasons).map(([key, held]): [string, HeldAgentReason] => {
      if (held.reason === 'no-live-pty') return [key, { ...held, session: noSessionFacts(workspacePath, held.agent) }];
      if (held.reason === 'no-profile') return [key, { ...held, agentKind: agentKindOf(workspacePath, held.agent) }];
      // Issue #2214: no input box on its screen for a while, read live as the owner notice reads it.
      if (held.reason !== 'busy' || !noInputBoxFor(workspacePath, held.agent)) return [key, held];
      // Issue #1897: and its session process is older than #2234's fix, so the cause that fits is named.
      const old = sessionPredatesOutputFix(workspacePath, held.agent) ? { predatesOutputFix: true as const } : {};
      return [key, { ...held, noInputBox: true, ...old }];
    }),
  );
}

/**
 * {@link NoSessionFacts} for a recipient whose mail is held `no-live-pty` (Issue #2182). They come
 * from the workspace registry and the builder row, the same lookup delivery used
 * ({@link resolveLiveSessionForAgent}).
 */
function noSessionFacts(workspacePath: string, toAgent: string): NoSessionFacts {
  const listed = workspaceTerminalFor(workspacePath, toAgent) !== undefined;
  const entry = getWorkspaceTerminals().get(workspacePath);
  const builder = getBuilder(toAgent, workspacePath);
  if (builder !== null || entry?.builders.has(toAgent)) {
    const issue = builder?.issueNumber;
    return { kind: 'builder', listed, resume: resumeCommandFor(toAgent, issue != null ? String(issue) : null) };
  }
  return { kind: entry?.shells.has(toAgent) ? 'shell' : 'other', listed, resume: null };
}

/**
 * The live terminals of this machine, each with the workspace and agent it belongs to when it is a
 * workspace's builder or architect (in the registry's key spelling), for {@link othersAtScreen} and for
 * the account dialog's check (Spec 2320).
 */
export function screenPeers(): ScreenPeer[] {
  const owners = new Map<string, { workspacePath: string; agent: string }>();
  for (const [workspacePath, entry] of getWorkspaceTerminals()) {
    for (const [agent, terminalId] of [...entry.builders, ...entry.architects]) owners.set(terminalId, { workspacePath, agent });
  }
  const manager = getTerminalManager();
  const peers: ScreenPeer[] = [];
  for (const info of manager.listSessions()) {
    const session = manager.getSession(info.id);
    if (!session || session.status !== 'running') continue;
    const owner = owners.get(info.id);
    peers.push({
      terminalId: info.id,
      workspacePath: owner?.workspacePath ?? null,
      agent: owner?.agent ?? null,
      session,
      ...(owner ? { sessionAgent: { kind: agentKindOf(owner.workspacePath, owner.agent), scope: owner.workspacePath, name: owner.agent } } : {}),
    });
  }
  return peers;
}

/** Who else shows the dialog a starving agent's held mail waits at (Issue #2146); undefined for any other hold. */
function othersAtStarvingScreen(workspacePath: string, toAgent: string, detail: string | null): OthersAtScreen | undefined {
  if (!isRecognisedScreen(detail) || dialogOfDetail(detail) === null) return undefined;
  const key = workspaceKey(workspacePath);
  const entry = getWorkspaceTerminals().get(key);
  const self = entry?.builders.get(toAgent) ?? entry?.architects.get(toAgent) ?? null;
  return othersAtScreen(detail, screenPeers(), key, self);
}

/**
 * The facts of `toAgent`'s hold, as the owner notice and the Stuck item (Spec 2294) both judge and word
 * it (`held-words.ts`): `reason` and `detail` are the held rows' own, the rest is read now.
 */
export function holdFactsFor(
  workspacePath: string,
  toAgent: string,
  reason: HoldFacts['reason'],
  detail: HoldFacts['detail'],
): HoldFacts {
  return {
    toAgent,
    reason,
    detail,
    recipientKind: getArchitectByName(workspacePath, toAgent) !== null ? 'architect' : 'builder',
    session: reason === 'no-live-pty' ? noSessionFacts(workspacePath, toAgent) : undefined,
    // Only beside a verdict that says so, so the words never contradict the verdict they follow.
    noInputBox: isUnverifiedScreen(detail) && noInputBoxFor(workspacePath, toAgent),
    predatesOutputFix: predatesOutputFixFor(workspacePath, toAgent, detail),
  };
}

/**
 * Raise a starvation notice to a starving agent's OWNER architect (Spec 1313 round 3, change
 * 3). An agent that is itself an architect is noticed only when Tower cannot verify its screen
 * (Issue #1897) or finds it at a dialog (Issue #2286), to the workspace's front door, and never when it is the front door: the alarm
 * would land in the same starved mailbox. The recipient is the starving builder's spawning
 * architect (affinity), else the workspace's `main`, else the first-registered architect — via
 * the shared registry resolver. The last step is this notice's own: the builder's own
 * `afx send architect` is refused there (Spec 755), where a notice still needs a reader. Then enqueues
 * ONE coalesced (supersede-keyed), GATE-delivered mailbox row: visibility only, never a force
 * path. No-op when no architect can be resolved (nowhere to send).
 *
 * RETURNS `true` iff this episode has its notice: enqueued now, or already, by an earlier Tower
 * lifetime (Issue #2182); `false` on every no-op path (an architect whose hold is not one to notice /
 * no architect resolvable / would notify the agent about itself, as for a stuck front door). The
 * drainer arms its once-per-episode guard only on `true`, so a no-op retries next tick rather
 * than silently suppressing the alarm for the episode.
 */
function escalateHeldToOwner(info: HeldOwnerNoticeInfo, log: LogFn): boolean {
  // The Machine Manager has no owner: its senders are told instead (Spec 2041).
  if (info.workspacePath === null) return escalateHeldToSenders({ ...info, workspacePath: null }, log);
  const workspace: string = info.workspacePath;
  const hold = holdFactsFor(workspace, info.toAgent, info.reason, info.detail);
  // An architect's held mail is noticed only when Tower calls it stuck (`isStuckHold`, which says for
  // which screens). The notice goes to the workspace's front door, never to the architect itself, whose
  // mailbox is the one that is stuck; when the stuck one IS the front door, there is no one to tell.
  const architect = hold.recipientKind === 'architect';
  if (architect && !isStuckHold(hold)) return false;
  // Issue #2182: once per episode, across Tower restarts. The drainer's guard is in memory and
  // starts empty on boot; the rows say whether this episode was already told (a notice since
  // which the agent's mail has stayed held), so a restart (an install, say) does not tell it again.
  if (noticedThisEpisode(getGlobalDb(), info.workspacePath, info.toAgent, info.workspacePath, noticeSupersedeKey(info.toAgent))) {
    log('INFO', `[inbox] starvation notice about ${info.toAgent} @ ${path.basename(info.workspacePath)} already sent for this episode; not repeated`);
    return true;
  }
  // The owner is the architect `afx send architect` from the starving builder would reach:
  // its spawning architect, else `main`. A builder with neither (a legacy row, or an architect
  // that has gone, in a workspace with no `main`) has no architect of its own, and its own send
  // is refused; this notice is Tower's, not the builder's, so it goes to the workspace's front
  // door, which is then the first registered. Someone must hear that mail is starving.
  let owner = architect
    ? resolveAgentInRegistry({ kind: 'architect' }, { workspace })
    : resolveAgentInRegistry({ kind: 'architect' }, { id: info.toAgent, workspace });
  if (isResolveError(owner) && !architect) owner = resolveAgentInRegistry({ kind: 'architect' }, { workspace });
  if (isResolveError(owner)) {
    log('INFO', `[inbox] starvation notice for ${info.toAgent} skipped: no architect to notify (${owner.message})`);
    return false;
  }
  if (owner.agent === info.toAgent) return false; // defensive: never notify an agent about itself
  const body = formatOwnerNoticeBody({
    ...info,
    ...hold,
    workspacePath: workspace,
    othersAtScreen: othersAtStarvingScreen(workspace, info.toAgent, info.detail),
  });
  supersedeMailbox(getGlobalDb(), info.workspacePath, noticeSupersedeKey(info.toAgent), {
    workspacePath: info.workspacePath,
    toAgent: owner.agent,
    body,
    formattedMessage: formatBuilderMessage(NOTICE_SENDER, owner.agent, body),
    fromAgent: NOTICE_SENDER,
    fromWorkspace: info.workspacePath,
  });
  broadcastHeldStateChange(info.workspacePath);
  // Deliver the notice promptly through the SAME gate (it holds if the architect is busy).
  void ensureDrainer().scheduleDrain(owner.workspacePath, owner.agent);
  // A stopped builder's hold is by design (Issue #2182), and a recipient that is not a builder has
  // nothing to resume: each is logged as what it is, not as starvation.
  const kind = isStuckHold(hold) ? 'STARVATION' : hold.session?.kind === 'builder' ? 'held-until-resumed' : 'held-no-session';
  log(
    kind === 'STARVATION' ? 'WARN' : 'INFO',
    `[inbox] ${kind} notice → ${owner.agent} about ${info.toAgent} @ ${path.basename(info.workspacePath)} ` +
      `(${info.heldCount} held ~${Math.round(info.ageMs / 1000)}s, ${formatVerdict(info.reason, info.detail)}` +
      `${info.streak > 1 ? `, streak ${info.streak}` : ''})`,
  );
  return true;
}

/**
 * The supersede-key prefix of the notices about a machine-scope agent's held mail (Spec 2041):
 * one notice per recipient, each in its own workspace, under this prefix and its name, so a
 * second notice to the same sender replaces the first and every one of them can be cleared
 * together once the mail drains.
 */
export function machineScopeNoticeKeyPrefix(toAgent: string): string {
  return `${NOTICE_SUPERSEDE_PREFIX}${toAgent}@machine:`;
}

/**
 * The held-mail notice for the Machine Manager's mail (Spec 2041, R1 and "held-mail notices reach
 * its senders"). Metadata only, never a body. `note` is why the Machine Manager cannot take mail
 * now ({@link machineManagerHoldNote}), and decides the text: while it is not ready, starting,
 * stopped or failed, that is what the sender is told.
 *
 * Like the owner notice, it names no command that touches the Machine Manager's terminal for an
 * agent to run: a person answers its prompt, or starts it.
 */
export function formatMachineManagerNoticeBody(
  info: Pick<HeldOwnerNoticeInfo, 'reason' | 'detail' | 'streak'> & { heldCount: number; ageMs: number; noInputBox?: boolean },
  note: string | null,
): string {
  const mins = Math.max(1, Math.round(info.ageMs / 60_000));
  const [noun, verb] = info.heldCount === 1 ? ['message', 'is'] : ['messages', 'are'];
  const confirmed = info.streak > 1 ? `, re-confirmed across ${info.streak} consecutive gate checks` : '';
  const head =
    `${info.heldCount} ${noun} you sent to the Machine Manager (${MACHINE_MANAGER_ADDRESS}) ${verb} held ~${mins}m ` +
    `(${formatVerdict(info.reason, info.detail)}${confirmed}).`;
  const after = 'Nothing needs resending: held messages are delivered by themselves once they can be. `afx manager status` shows its state.';
  if (note !== null) return `${head} ${note} ${after}`;
  // Issue #2214: no input box on its screen for a while; a person looks (`afx manager attach`).
  if (info.noInputBox === true) return `${head} ${NO_INPUT_BOX_WORDS}; \`afx manager attach\` shows it here. ${after}`;
  if (info.reason === 'no-profile') {
    // Issue #2083: attaching to its terminal cannot clear this; name what does, as the builder
    // owner notice does.
    return (
      `${head} Tower has no screen profile for the app in the Machine Manager's terminal, so this ` +
      `does not clear by itself: ${noProfileCauses('machine-manager')}. Nothing needs resending. ` +
      '`afx manager status` shows its state.'
    );
  }
  if (isUnverifiableVerdict(info.reason, info.detail)) {
    return (
      `${head} The render gate cannot verify the Machine Manager's composer, so this does not clear by itself; ` +
      'a person can look at its terminal with `afx manager attach`.'
    );
  }
  if (isRecognisedScreen(info.detail)) {
    // Spec 2104 (F1): a first-run screen, named in `head`, while its state reads running (a
    // relaunch Tower has not read yet); or a dialog (Issue #2146). A person answers it; the
    // sender only waits.
    return `${head} A person answers that in its terminal (\`afx manager attach\`). ${after}`;
  }
  return `${head} Its prompt is in use; delivery resumes by itself when the line clears. ${after}`;
}

/**
 * Who hears about held mail one sender wrote: the sender itself when Tower still has it on
 * record, else its workspace's front door (as {@link noticeToSender} does); null when the
 * sender gave no workspace or is not an agent, so there is nobody to tell.
 */
function senderNoticeRecipient(sender: HeldSender): { workspacePath: string; agent: string } | null {
  if (sender.fromWorkspace === null || sender.fromAgent === null) return null;
  const from = { workspace: sender.fromWorkspace };
  const agent = senderAgent(sender.fromAgent);
  let to = resolveAgentInRegistry(agent ?? { kind: 'architect' }, from);
  if (isResolveError(to)) to = resolveAgentInRegistry({ kind: 'architect' }, from);
  return isResolveError(to) ? null : { workspacePath: to.workspacePath, agent: to.agent };
}

/**
 * Raise the held-mail notice for a machine-scope agent, the Machine Manager (Spec 2041): it has no
 * owner architect, so each agent that sent it mail now stuck is told, once per episode, in its
 * own workspace, through the gate. A sender in no workspace has no one to tell, and the log
 * says so. The owner's lines from the Attention tab (Spec 2299) are not among the mail it is raised
 * for ({@link findHeldSenders}). Returns true if any sender has its notice, enqueued now or already by an earlier
 * Tower lifetime (Issue #2182), as {@link escalateHeldToOwner} does.
 */
function escalateHeldToSenders(info: HeldOwnerNoticeInfo & { workspacePath: null }, log: LogFn): boolean {
  const db = getGlobalDb();
  const now = Date.now();
  const presence = machineManagerPresence();
  const note = presence === null ? null : machineManagerHoldNote(presence.state());
  const noInputBox = isUnverifiedScreen(info.detail) && noInputBoxFor(null, info.toAgent);
  let told = 0;
  let enqueued = 0;
  for (const sender of findHeldSenders(db, null, info.toAgent, now)) {
    const to = senderNoticeRecipient(sender);
    if (to === null) {
      log('INFO', `[inbox] held-message notice for ${info.toAgent} skipped for sender ${sender.fromAgent ?? '?'}: it gave no workspace to reach it in`);
      continue;
    }
    const key = `${machineScopeNoticeKeyPrefix(info.toAgent)}${to.agent}`;
    // Issue #2182: a sender this episode already told (by an earlier Tower lifetime) is not told again.
    // The episode is the Machine Manager's, not the sender's: a sender told once is not retold while
    // the Manager's mail stays held, even if its own resolved and re-starved. Two senders that share
    // a recipient (both fall back to the workspace architect) share this key, so the first one's
    // counts stand for the episode.
    if (noticedThisEpisode(db, null, info.toAgent, to.workspacePath, key)) {
      told++;
      log('INFO', `[inbox] held-message notice → ${to.agent} @ ${path.basename(to.workspacePath)} about ${info.toAgent} already sent for this episode; not repeated`);
      continue;
    }
    const body = formatMachineManagerNoticeBody(
      { reason: info.reason, detail: info.detail, streak: info.streak, heldCount: sender.count, ageMs: now - sender.stuckSince, noInputBox },
      note,
    );
    supersedeMailbox(db, to.workspacePath, key, {
      workspacePath: to.workspacePath,
      toAgent: to.agent,
      body,
      formattedMessage: formatBuilderMessage(NOTICE_SENDER, to.agent, body),
      fromAgent: NOTICE_SENDER,
      fromWorkspace: to.workspacePath,
    });
    void ensureDrainer().scheduleDrain(to.workspacePath, to.agent);
    told++;
    enqueued++;
    log(
      'WARN',
      `[inbox] held-message notice → ${to.agent} @ ${path.basename(to.workspacePath)} about its messages to ${info.toAgent} ` +
        `(${sender.count} held, ${formatVerdict(info.reason, info.detail)}${note === null ? '' : `; ${presence?.state().state}`})`,
    );
  }
  if (enqueued > 0) broadcastHeldStateChange();
  return told > 0;
}

/**
 * Tell the agent that sent a message to another Tower what became of it after its send
 * returned (#2034): one ordinary held message, delivered through the gate. A sender no longer
 * on record, or one that is no agent, leaves it to its workspace's front door. With no
 * architect on record either, nobody is left to tell, and the log says so. A `null` workspace
 * is the Machine Manager's (Issue #2105): the notice is its own, in machine scope, unless it is
 * off or this Tower runs none, when nobody is left to tell either.
 *
 * Runs inside the transaction that ends the outbox row: it stores and schedules, and delivery
 * starts after the commit.
 */
export function noticeToSender(log: LogFn, sender: { workspacePath: string | null; agent: string | null }, notice: string): void {
  if (sender.workspacePath === null) {
    noticeToMachineManager(log, notice);
    return;
  }
  const from = { workspace: sender.workspacePath };
  const agent = sender.agent === null ? null : senderAgent(sender.agent);
  let to = resolveAgentInRegistry(agent ?? { kind: 'architect' }, from);
  if (isResolveError(to)) to = resolveAgentInRegistry({ kind: 'architect' }, from);
  if (isResolveError(to)) {
    log('WARN', `[inbox] a notice for ${sender.agent ?? 'a sender'} @ ${path.basename(sender.workspacePath)} has no one to go to (${to.message})`);
    return;
  }
  enqueueMailbox(getGlobalDb(), {
    workspacePath: to.workspacePath,
    toAgent: to.agent,
    body: notice,
    formattedMessage: formatBuilderMessage(NOTICE_SENDER, to.agent, notice),
    fromAgent: NOTICE_SENDER,
    fromWorkspace: to.workspacePath,
  });
  broadcastHeldStateChange(to.workspacePath);
  void ensureDrainer().scheduleDrain(to.workspacePath, to.agent);
}

/** {@link noticeToSender} for the Machine Manager: its own mailbox, machine scope (Issue #2105). */
function noticeToMachineManager(log: LogFn, notice: string): void {
  const to = resolveAgentInRegistry({ kind: 'machine-manager' });
  if (isResolveError(to)) {
    log('WARN', `[inbox] a notice for the Machine Manager has no one to go to (${to.message})`);
    return;
  }
  enqueueMailbox(getGlobalDb(), {
    workspacePath: null,
    toAgent: to.agent,
    body: notice,
    formattedMessage: formatBuilderMessage(NOTICE_SENDER, to.agent, notice),
    fromAgent: NOTICE_SENDER,
    fromWorkspace: null,
  });
  broadcastHeldStateChange();
  void ensureDrainer().scheduleDrain(null, to.agent);
}

/**
 * Clear (dismiss) any still-held owner notice about `toAgent` once its starvation is over
 * (Spec 1313 round 3). A no-op on an already-delivered notice — the architect already saw it.
 */
function clearHeldOwnerNotice(scope: MailScope, toAgent: string): void {
  // A machine-scope agent's notices sit in its senders' workspaces (Spec 2041), so dismissing them
  // is no one workspace's change: that broadcast goes unscoped, to every window.
  const dismissed =
    scope === null
      ? dismissHeldWithKeyPrefix(getGlobalDb(), machineScopeNoticeKeyPrefix(toAgent))
      : dismissHeldWithKey(getGlobalDb(), scope, noticeSupersedeKey(toAgent));
  if (dismissed > 0) broadcastHeldStateChange(scope ?? undefined);
}

/**
 * Fire the `overview-changed` SSE event so the held-count indicator refetches its
 * count (Spec 1313, Phase 7). Cheap and idempotent (it only triggers a refetch), so
 * the delivery path fires it freely on any held-set change. No-op until the broadcaster
 * is wired at boot.
 */
function broadcastHeldStateChange(workspacePath?: string): void {
  mailboxBroadcaster?.({
    type: 'overview-changed',
    title: 'Held messages changed',
    body: 'held messages changed',
    // Scoped when the change is one workspace's, so other workspaces' windows skip it (Issue #2036).
    ...(workspacePath !== undefined ? { workspace: workspacePath } : {}),
  });
}

/**
 * Fire the `mailbox-escalation` SSE event when a held row crosses the escalation age
 * (Spec 1313, Phase 7) — a VISIBILITY signal that moves the dashboard/VSCode indicator
 * into its attention state; it never triggers delivery. Carries metadata only (ids +
 * age + reason), never the message body, per the spec's redaction rule. No-op until the
 * broadcaster is wired at boot.
 */
function broadcastEscalation(info: EscalationInfo): void {
  // Spec 2041: the event moves a workspace's held-mail indicator, and machine-scope mail (the
  // Machine Manager's) is in no workspace. Its escalation is flagged on the row (`afx inbox` shows
  // it), logged, and its senders get the held-mail notice; the event is not raised for it.
  if (info.workspacePath === null) return;
  const payload: MailboxEscalationPayload = {
    workspacePath: info.workspacePath,
    toAgent: info.toAgent,
    mailboxId: info.mailboxId,
    ageMs: info.ageMs,
    reason: info.reason,
    // Issue #1482: a client showing only `busy` cannot tell an occupied composer from one the
    // gate could not read. The wire is additive — an older client that ignores the field is
    // unaffected — but the TYPE is required, so this producer cannot forget it.
    detail: info.detail,
  };
  mailboxBroadcaster?.({
    type: 'mailbox-escalation',
    title: 'Message held past escalation age',
    body: JSON.stringify(payload),
    workspace: info.workspacePath,
  });
}

/**
 * Surface the liveness diagnostic (Spec 1313, Phase 7 — spec line 91). Applies the spec's
 * "with recent output" gate: only when the agent's live session emitted output within
 * {@link LIVENESS_RECENT_OUTPUT_MS} — proving a genuinely broken/unknown classifier on a
 * PRODUCING app, not a dormant unknown session — does it raise the loud log AND a broadcast.
 * The broadcast rides the existing generic `notification` SSE channel (human title/body, no
 * body-of-message), so it is immediately visible in the dashboard's notification surface
 * without any new event type or client wiring. An idle unknown session raises nothing here —
 * its held row is still discoverable in `afx inbox`, per the metadata-only visibility model.
 *
 * Issue #2214: a recognized app whose screen has shown no input box for that long is raised whether
 * or not it is producing: an idle app with a panel open holds its mail until a person closes it.
 */
function surfaceLiveness(info: LivenessInfo, log: LogFn): void {
  const session = resolveLiveSessionForAgent(info.workspacePath, info.toAgent);
  if (session === null) return; // it ended since the pass that crossed: there is no screen to speak of
  const hasRecentOutput = Date.now() - session.lastDataAt <= LIVENESS_RECENT_OUTPUT_MS;
  if (!hasRecentOutput && info.noInputBox !== true) return; // dormant unknown session → no loud alarm (still in `afx inbox`)
  const warning = formatLivenessWarning(
    info,
    (session as PtySession).repaintNudgesRun ?? 0,
    predatesOutputFixFor(info.workspacePath, info.toAgent, info.detail, session),
  );
  log('WARN', warning.log);
  mailboxBroadcaster?.({ type: 'notification', title: warning.title, body: warning.body, ...workspaceOf(info.workspacePath) });
}

/**
 * The liveness warning's wording, chosen by the verdict that crossed the threshold (Issue #2015).
 *
 * Two different holds reach this one alarm. `no-profile` means no classifier profile matches the
 * app: an unrecognized app. `busy:no-composer-marker` / `busy:no-region-end` means a profile DID
 * match, but no input box it describes is on the screen. The warning used to say `no-profile` and
 * "unrecognized app" for both, which sent the reader looking for a missing profile.
 *
 * Issue #2214: the second used to be called a drifted profile, which is only one of the things it
 * may be, so it is worded as every other surface words it. It may be raised for an idle app, so it
 * does not claim recent output. When some of the run's checks were `no-profile`, which looks at no
 * screen, "for a while" is not true yet, so it says only that the screen could not be verified.
 */
export function formatLivenessWarning(
  info: LivenessInfo,
  redrawsAsked = 0,
  predatesOutputFix = false,
): { log: string; title: string; body: string } {
  const where = `${info.toAgent} @ ${scopeLabel(info.workspacePath)}`;
  const held = `[inbox] LIVENESS: ${where} held ${formatVerdict(info.reason, info.detail)} for ${info.streak} consecutive checks`;
  if (info.reason === 'no-profile') {
    // Issue #2083: the causes are an agent started through a wrapper script, whose command names
    // no harness (its kind's harness setting fixes it), or a harness with no profile (nothing does).
    const kind = agentKindOf(info.workspacePath, info.toAgent);
    const fix = kind ? noProfileCauses(kind) : 'check for a TUI update';
    return {
      log: `${held} with recent output — unrecognized app; its messages will not deliver until a classifier profile matches (${fix})`,
      title: 'Message delivery blocked (unrecognized app)',
      body: `${where} — its screen never classifies as a ready prompt, so held messages will not deliver. ${fix[0].toUpperCase()}${fix.slice(1)}.`,
    };
  }
  if (info.noInputBox !== true) {
    const unverified =
      `Tower could not verify its screen on ${info.streak} consecutive checks, ` +
      `the last ${formatVerdict(info.reason, info.detail)}; 'afx inbox' lists its messages`;
    return {
      log: `[inbox] LIVENESS: ${where}: ${unverified}`,
      title: 'Messages held: screen not verified',
      body: `${where}: ${unverified}.`,
    };
  }
  // Issue #1897: a session process older than #2234's fix is never asked to redraw (its answer would
  // be cut); its copy is rebuilt from its replay, and the remedy differs.
  const words = predatesOutputFix
    ? OLD_SESSION_PROCESS_WORDS
    : redrawsAsked > 0
      ? redrawnNoInputBoxWords(redrawsAsked)
      : NO_INPUT_BOX_WORDS;
  return {
    log: `${held}: ${words}`,
    title: 'Messages held: no input box found',
    body: `${where}: ${words}.`,
  };
}

/**
 * Issue #2234: the no-input-box words for an app Tower has already asked to redraw
 * ({@link requestRepaintForSession}), `asked` times since it adopted the session or found output
 * missing. What Tower saw comes first: it asked, and its copy still shows no input box. The likelier
 * cause then is a copy missing part of the screen (output lost on its way to Tower, or an answer
 * the app cut short), so Refresh, which asks the app to draw again with no key, comes before the
 * open-panel guess.
 */
export function redrawnNoInputBoxWords(asked: number): string {
  const times = asked === 1 ? 'once' : asked === 2 ? 'twice' : `${asked} times`;
  return (
    `Tower asked the app to redraw its screen ${times} (a resize; Tower sends no key) and its copy of the screen still ` +
    "shows no input box. If that terminal shows the app's normal input box, Tower's copy is missing part of the " +
    "screen: press Refresh in the terminal's toolbar in the Tower dashboard, which asks the app to draw it again. " +
    `Otherwise, look at that terminal before pressing any key there: ${OPEN_PANEL_REMEDY}`
  );
}

/** The unverified-delivery notice's words for each cause. */
const UNVERIFIED_NOTICE: Record<UnverifiedDeliveryInfo['cause'], { title: string; what: string; check: string }> = {
  'input-raced': {
    title: 'Message delivered, but raced by terminal input',
    what:
      'every byte was accepted, but the terminal received input while the message was going out, so ' +
      'the body may have been truncated or submitted early',
    check: "Check the agent's transcript.",
  },
  'no-echo': {
    title: 'Message delivered but not confirmed on screen',
    what: 'every byte was accepted, but its header never appeared on that screen',
    check: "Check the agent's transcript.",
  },
  'not-submitted': {
    title: 'Message delivered but left on the input line',
    what: 'its header appeared, but it is on the agent\'s input line, not submitted (it did not leave the line after its Enter, or the app put it back there)',
    check: `Check that agent's input line: ${TOWER_FRAME_REMEDY}.`,
  },
};

/**
 * Surface an unconfirmed delivery (Issue #1584) on the generic `notification` SSE channel that
 * {@link surfaceLiveness} already uses — human title/body, no message body.
 *
 * Deliberately NOT the `mailbox-escalation` event: that one means "held past the escalation
 * age", and saying that about a row we just delivered would be false. The wording here states
 * exactly what is and is not known — the bytes went out, the screen never showed them, and it
 * will not be sent again.
 */
function surfaceUnverifiedDelivery(info: UnverifiedDeliveryInfo): void {
  const where = `${info.toAgent} @ ${scopeLabel(info.workspacePath)}`;
  // Issue #1473: the body branches on the cause. The no-echo wording asserts the header never
  // appeared, and saying that about a delivery whose header DID appear — and whose tail a human
  // keystroke truncated or submitted early — points the reader at the wrong thing entirely.
  // Issue #2427: a message on the input line, not submitted, is a third case, with its own remedy.
  const words = UNVERIFIED_NOTICE[info.cause];
  mailboxBroadcaster?.({
    type: 'notification',
    title: words.title,
    body:
      `${where} — the message was written to terminal ${info.terminalId.slice(0, 8)}… and ${words.what}. It is ` +
      `recorded as delivered and will NOT be sent again (message id ${info.mailboxId.slice(0, 8)}…). ` +
      words.check,
    ...workspaceOf(info.workspacePath),
  });
}

/** A notification's workspace field: absent for machine scope (Spec 2041), which is in none. */
function workspaceOf(scope: MailScope): { workspace?: string } {
  return scope === null ? {} : { workspace: scope };
}

// The single backstop drainer instance (replaces the retired SendBuffer). Created
// lazily so it picks up the configured retention window (below) at first use.
let drainer: MailboxDrainer | undefined;

/**
 * The terminal-row retention window (days) for the prune. This is a Tower-GLOBAL
 * policy — the drainer prunes rows across every workspace in the user-global
 * `global.db` — so it is read from the machine's config (`~/.codev/config.json`), not
 * any single workspace's. Spec default 30
 * (already `DEFAULT_CONFIG.mailbox.retentionDays`). A malformed config never stops
 * the drainer from booting — it falls back to the default.
 */
function configuredRetentionDays(): number {
  try {
    return loadMachineLayers().mailbox?.retentionDays ?? 30;
  } catch {
    return 30;
  }
}

/**
 * The held-row escalation age in ms (Spec 1313, Phase 7). Like the retention window
 * this is a Tower-GLOBAL policy read from the user-global config layer, default 60s
 * (matching today's max-age; `DEFAULT_CONFIG.mailbox.escalationSeconds`). A malformed
 * config never stops the drainer from booting — it falls back to the default.
 */
function configuredEscalationMs(): number {
  try {
    return (loadMachineLayers().mailbox?.escalationSeconds ?? 60) * 1000;
  } catch {
    return 60_000;
  }
}

/**
 * The peer record retention (days) for the same prune pass (Spec 1967): Tower-global, read
 * from the user-global config layer like `mailbox.retentionDays`, and raised to 30 by
 * {@link resolvePeerSettings}. A malformed config falls back to 30, as the mailbox's does,
 * so it never stops the drainer from booting; `afx peer limits` reports the error.
 */
function configuredPeerRecordRetentionDays(): number {
  try {
    return resolvePeerSettings(loadMachineLayers()).recordRetentionDays;
  } catch {
    return PEER_MIN_RETENTION_DAYS;
  }
}

function ensureDrainer(): MailboxDrainer {
  if (!drainer) {
    drainer = new MailboxDrainer({
      pruneRetentionDays: configuredRetentionDays(),
      peerRecordRetentionDays: configuredPeerRecordRetentionDays(),
      escalationMs: configuredEscalationMs(),
    });
  }
  return drainer;
}

// Phase 5 fast-trigger bus handler. Held at module scope so `stopMailboxDrainer` can
// detach it: re-subscribing on every start would accumulate duplicate listeners across
// Tower restarts within one process (and the tests do start/stop/start).
let deliverySignalHandler: ((sessionId: string) => void) | undefined;

/**
 * Subscribe the fast submit/quiescence triggers (Spec 1313 Phase 5) to the drainer.
 * Each signal names only the emitting session; we reverse-map it to its agent and
 * schedule a coalesced, gated drain. Idempotent — a second call while already
 * subscribed is a no-op, so the single-listener invariant (which arms the
 * per-session quiescence timers) holds.
 */
function subscribeDeliverySignals(): void {
  if (deliverySignalHandler) return;
  const handler = (sessionId: string): void => {
    const target = resolveAgentForSession(sessionId);
    if (target) void ensureDrainer().scheduleDrain(target.workspacePath, target.toAgent);
  };
  deliverySignalHandler = handler;
  terminalDeliverySignals.on('submit', handler);
  terminalDeliverySignals.on('quiescence', handler);
}

/** Detach the Phase 5 trigger handler so a subsequent start re-subscribes cleanly. */
function unsubscribeDeliverySignals(): void {
  if (!deliverySignalHandler) return;
  terminalDeliverySignals.off('submit', deliverySignalHandler);
  terminalDeliverySignals.off('quiescence', deliverySignalHandler);
  deliverySignalHandler = undefined;
}

/**
 * Start the mailbox drainer (replaces `startSendBuffer`). Called once on Tower boot:
 * prunes terminal rows, begins the periodic held-row backstop that redelivers on the
 * first clean gate after a line clears, and subscribes the Phase 5 fast triggers so a
 * held message drains within a microtask of a user submit or output quiescence rather
 * than waiting for the next backstop tick.
 */
export function startMailboxDrainer(log: LogFn): void {
  ensureDrainer().start(makeDeliveryPorts(log), getGlobalDb());
  subscribeDeliverySignals();
  log('INFO', '[inbox] backstop drainer started');
}

/**
 * Stop the mailbox drainer (replaces `stopSendBuffer`). Detaches the fast triggers and
 * stops the backstop timer — there is NO shutdown force-flush, because every held row
 * is already persisted in SQLite and will be redelivered after restart on a clean gate.
 */
export function stopMailboxDrainer(): void {
  unsubscribeDeliverySignals();
  drainer?.stop();
}

/** The live drainer (liveness-telemetry streaks; Phase 7 surfaces them). */
export function getMailboxDrainer(): MailboxDrainer {
  return ensureDrainer();
}

/** The held set changed outside a delivery pass (Spec 1967: a remote message was stored). */
export function notifyHeldStateChanged(): void {
  broadcastHeldStateChange();
}

/**
 * One gate attempt for a remote message's agent, as `/api/send` makes for a local one, if
 * the agent's turn on the per-agent serializer comes within `ms` (Spec 1967). A pass that
 * ran hands its outcome to the drainer, so a hold on recent input arms the same re-drain.
 * `workspacePath` is null for the Machine Manager's mail (machine scope, Issue #2105).
 */
export async function deliverRemoteWithin(
  log: LogFn,
  workspacePath: MailScope,
  toAgent: string,
  ms: number,
): Promise<{ started: boolean }> {
  const result = await deliverAgentMailSerializedWithin(makeDeliveryPorts(log), getGlobalDb(), workspacePath, toAgent, ms);
  if (result.started) getMailboxDrainer().noteOutcome(workspacePath, toAgent, result.value);
  return { started: result.started };
}
