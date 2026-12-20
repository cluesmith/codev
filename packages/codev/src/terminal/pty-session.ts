/**
 * Single PTY session: wraps node-pty with ring buffer, disk logging,
 * WebSocket broadcast, and reconnection support.
 */

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { IPty } from 'node-pty';
import { RingBuffer } from './ring-buffer.js';
import { SessionScreen, type ScreenClear } from './session-screen.js';
import { stripTerminalReplies, terminalReplyMatches, escapeBytes } from './terminal-replies.js';

/**
 * Set `AF_LOG_INPUT_SIGNAL=1` to trace every external write's effect on the delivery gate's
 * input signal (Issue #1473): the raw chunk, what the reply filter removed, and what survived
 * as human input.
 *
 * It exists because the filter's correctness is otherwise INVISIBLE. An under-strip shows up as
 * a hold with nobody at the keyboard and an over-strip shows up as nothing at all, and neither
 * can be told apart from normal operation by watching the outside of the system. The one
 * measurement that settles it — sit with hands off the keyboard and see whether anything is
 * recorded as input — needs this trace to be readable.
 *
 * Read once at module load: this is on the write path for every keystroke, and a per-write
 * `process.env` lookup is a string-map hit on the hottest line in the terminal layer.
 *
 * ## SENSITIVE DATA — this logs what a human types, verbatim
 *
 * `survived="..."` is literal keystrokes. Everything typed into any composer on this Tower goes
 * to the log while the flag is on: prompts, pasted content, and anything a person types into a
 * password or token field an app happens to be showing. It is off by default and must stay a
 * short, deliberate, supervised diagnostic session — never a setting left on in a shared or
 * long-lived Tower, never enabled in an environment whose logs are shipped or retained. Delete
 * or truncate the captured output when the session ends.
 */
const LOG_INPUT_SIGNAL = process.env.AF_LOG_INPUT_SIGNAL === '1';
import type { IShellperClient, ReplayRead } from './shellper-client.js';
import { isDeliberateExit } from './shellper-protocol.js';
import { killSessionTree } from '../lib/process-tree.js';
import { PTY_TERMINAL_TYPE, withPtyTerminalType } from '../lib/agent-env.js';
import { ptyCommand } from '../lib/pty-command.js';
import { withNativeLoadExplanation } from '../lib/native-deps.js';
import { loadNodePty } from './node-pty-loader.js';
import { SizeHolder } from './size-holder.js';

/**
 * Terminal delivery-signal bus (Spec 1313, Phase 5).
 *
 * Sessions emit two fast delivery triggers on this module-singleton emitter, each
 * carrying only the signalling session's id:
 *   - `'submit'`     — the user pressed Enter (submitting any draft), so the composer
 *                      may now be a clean prompt.
 *   - `'quiescence'` — PTY output has been idle for {@link QUIESCENCE_DEBOUNCE_MS}, so
 *                      an agent that was streaming has likely settled.
 *
 * The mailbox wiring subscribes once and schedules a coalesced, gated drain for the
 * signalling session's agent. A single global bus (mirroring the single global
 * drainer) is what lets `pty-session` stay ignorant of the mailbox layer: it only
 * announces occupancy-relevant transitions and never decides delivery. A signal with
 * no subscriber is a no-op, and the quiescence timer is armed only while a subscriber
 * is present, so this is zero-cost when the drainer is not running.
 */
export const terminalDeliverySignals = new EventEmitter();

/**
 * Output-idle window after which a session emits `'quiescence'` (Spec 1313 Phase 5).
 * Comfortably under the backstop interval so held mail delivers sooner, yet long
 * enough to ride over the sub-second gaps in a streaming agent's output (a premature
 * fire is harmless — the gate still decides — so this favours fewer wasted checks).
 */
export const QUIESCENCE_DEBOUNCE_MS = 500;

/**
 * Who is putting bytes on this session's line (Issue #1473) — the only thing that decides
 * whether a write moves the delivery gate's INPUT signal.
 *
 * The default is `'external'` on purpose: the failure this closes is a new input path that
 * forgets to announce itself, and an opt-OUT makes that impossible — a forgotten origin
 * over-counts (a spurious hold, self-correcting) instead of under-counting (a delivery
 * written onto a draft, the corruption). Exactly one caller opts out, and it hard-codes the
 * value rather than forwarding a parameter: a 1-arg function is assignable to a 2-arg
 * function type, so a wrapper that dropped the argument would compile cleanly and present as
 * "mail never delivers".
 */
export type WriteOrigin =
  /** An unknown or foreign writer — a live client's keystrokes, the raw write route, an
   *  operator `^C`/ESC. Counts as input. */
  | 'external'
  /** The gated mailbox delivery's own paced write. Must never trip the input signal: its
   *  bytes are the thing the gate just authorised, and counting them would make every
   *  delivery block the next one. */
  | 'delivery';

export interface PtySessionConfig {
  id: string;
  command: string;
  args: string[];
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
  label: string;
  logDir: string; // e.g., .agent-farm/logs/
  ringBufferLines?: number; // Default: 1000
  diskLogEnabled?: boolean; // Default: true
  diskLogMaxBytes?: number; // Default: 50MB
  reconnectTimeoutMs?: number; // Default: 300_000 (5 min)
  /**
   * Injectable clock for the input-signal timestamps (Issue #1473). Defaults to `Date.now`.
   *
   * It exists because the delivery gate reads `lastInputAt` through its own `ports.now()`,
   * which tests replace with a fake clock, while `recordUserInput` was hard-wired to
   * `Date.now()`. Any test pairing a fake gate clock with a REAL `PtySession` therefore
   * compares two unrelated time bases, and no amount of adding fields fixes it — the two
   * clocks have to be the same one. `lastDataAt` never needed this seam because
   * {@link attachShellper} hydrates it from the shellper's tracker; the input timestamps have
   * no such hydration path, so this is theirs.
   */
  clock?: () => number;
  /**
   * Called for each chunk a live terminal client sends ({@link PtySession.handleUserInput}) that
   * is more than terminal replies: what Tower counts as the owner's time (Spec 2093 R4). Not called
   * for {@link PtySession.write}'s other writers (mailbox deliveries, the raw write route), and it
   * changes nothing the delivery gate records.
   */
  onLiveInput?: () => void;
}

export interface PtySessionInfo {
  id: string;
  pid: number;
  cols: number;
  rows: number;
  label: string;
  status: 'running' | 'exited';
  createdAt: string;
  exitCode?: number;
  persistent?: boolean;
  /**
   * Whether input can actually reach the process RIGHT NOW (Spec 1273).
   *
   * Serialised alongside `status` because the two disagree in the case that
   * matters: a session whose shellper connection died reports status 'running'
   * until teardown while every write to it is dropped (#1198). `afx refresh`
   * preflights on this so it refuses a terminal it cannot write to BEFORE
   * touching anything, rather than discovering it on the first send.
   */
  writable?: boolean;
  /**
   * Epoch ms of the last PTY output (Spec 467's tracking, surfaced by Spec 1273).
   *
   * Serialised by `GET /api/terminals/:id`, which makes output quiescence
   * *measurable* by a client: an agent mid-turn emits continuously (spinner
   * frames, streamed tokens), so a stretch with no advance means the turn ended.
   * `afx refresh` uses this to avoid typing into a terminal that is still working.
   */
  lastDataAt: number;
  /**
   * Spec 2136 (SC1.3): how many resizes have reached the process since Tower made this session —
   * every one that landed (`applyGeometry`): a viewer's, the re-assertion on re-attach, and
   * #2164's repaint nudge (its shrink and its restore) alike. A resize that did not land is not
   * counted. The conversation view's switch must never move it.
   */
  resizeCount: number;
}

/**
 * #1198: how long an unexpected shellper disconnect may remain unresolved
 * before the session is torn down. Sized above SessionManager's full
 * in-place-reconnect budget (3 rounds of backoff plus connect time) so a
 * successful recovery always lands before the teardown fires.
 */
export const SHELLPER_CLOSE_GRACE_MS = 15_000;

/**
 * Bound on {@link PtySession.replaySnapshot}'s flush-until-quiescent loop. Each retry
 * means output arrived during the previous parser flush; three consecutive busy flushes
 * (each typically <100ms even for MB-scale backlogs) indicate a pathologically streaming
 * session, for which the raw-tail fallback (whose correctness the client nudge already
 * recovers) is the right answer rather than an unbounded wait (PIR #1354).
 */
export const REPLAY_FLUSH_ATTEMPTS = 3;

/**
 * Outcome of {@link PtySession.replaySnapshot} (PIR #1354). On `ok`, `data` is the
 * serialized O(screen) replay payload and `token` is the `bytesWritten` value the
 * snapshot is provably current to — the caller re-checks it (and attaches the client)
 * with NO intervening await, so no output byte can fall between snapshot and live
 * stream. On failure, `reason` feeds the attach path's fallback log line.
 */
export type ReplaySnapshotResult =
  | { ok: true; data: string; token: number }
  | { ok: false; reason: 'no-mirror' | 'flush-timeout' | 'serialize-error' | 'empty-snapshot'; error?: unknown };

/**
 * What {@link PtySession.nudgeRepaint} did (Issue #2164): `drew` — the app wrote output after
 * a resize and has gone quiet, so the mirror holds a fresh frame; `silent` — the size was
 * changed and restored but the app wrote nothing; `restore-failed` — the size was changed but
 * the restore could not be sent (it is retried in the background); `not-armed` — Tower launched
 * the session itself rather than adopting it, the gate has read a composer on its screen since
 * the adopt, this attach was already nudged twice or once too recently (Issue #2234), or a nudge
 * is in progress; `unavailable` — nothing
 * was changed and the nudge stays armed: the process has exited (or waits to be restarted, or
 * its relaunch is held), or the first resize could not be sent. For the last two,
 * {@link PtySession.repaintNudgeSkipReason} says which (Issue #2199).
 */
export type RepaintNudgeOutcome = 'drew' | 'silent' | 'restore-failed' | 'not-armed' | 'unavailable';

/**
 * What {@link PtySession.redrawForViewer} did (Spec 2202): the same wiggle as the repaint nudge,
 * or `in-flight` when a nudge or redraw is already changing the size (its redraw serves this
 * window too), or `unavailable` when nothing could be changed.
 */
export type ViewerRedrawOutcome = 'drew' | 'silent' | 'restore-failed' | 'in-flight' | 'unavailable';

/**
 * Where an attach stands with its repaint nudges (Issues #2164, #2199, #2234). `launched`: Tower
 * started the session process itself, so the gate mirror was fed live from the first byte and
 * there is nothing to fix; `armed`: the mirror may be missing the app's screen (see
 * {@link RepaintNudgeCause}); `asked-once`: one nudge has run, and one more may run
 * {@link RepaintNudgeTiming.retryAfterMs} after it ended; `composer-shown`: the gate has since
 * read a composer on that mirror; `nudged`: both nudges have run, and the gate has read no
 * composer since.
 */
type RepaintNudgeArm = 'launched' | 'armed' | 'asked-once' | 'composer-shown' | 'nudged';

/**
 * Why the gate's nudges were armed (Issue #2234), named in Tower's log: `adopted`: Tower adopted a
 * session process that was already running, so the mirror is only what its replay could rebuild;
 * `gap`: the session process said it dropped output on its way here (a GAP frame);
 * `composer-lost`: a session process older than #2234, which drops output without saying so, and
 * a composer the gate had read is gone while a message waits.
 */
export type RepaintNudgeCause = 'adopted' | 'gap' | 'composer-lost';

/**
 * What {@link PtySession.rereadFromSessionProcess} did (Issue #1897). `reread`: the gate's screen
 * copy was rebuilt from the session process's replay; `unchanged`: the app has drawn nothing since
 * the last re-read, so the replay would rebuild the same screen; `drawing`: the app drew within the
 * quiet window, so more may be on its way; `drew-during`: the app drew while the replay was read or
 * just after it was taken, so the replay may not be the screen now and was not used; `empty`: the
 * session process sent no
 * replay; `failed`: the second connection or its replay did not come in time; `unavailable`: no
 * session process to read, Tower's connection to it is down, its output reaches Tower whole (only a
 * shellper older than Issue #2234's fix is re-read), or a re-read is already in progress. Only
 * `reread` changes anything.
 */
export type ReplayRereadOutcome = 'reread' | 'unchanged' | 'drawing' | 'drew-during' | 'empty' | 'failed' | 'unavailable';

/** Issue #1897: how long the app's output must have been quiet before its replay is re-read. */
export const REREAD_QUIET_MS = 1_500;

/** Why a nudge is not armed, worded for Tower's log (Issue #2199). */
const NUDGE_NOT_ARMED: Record<Exclude<RepaintNudgeArm, 'armed' | 'asked-once'>, string> = {
  launched: 'Tower launched this session itself, so its screen copy was fed live rather than rebuilt from a replay',
  'composer-shown': 'the gate has read a composer on its screen copy since Tower adopted it or was told output was dropped',
  nudged: 'it was already asked to redraw twice, and the gate has read no composer on its screen copy since',
};

/** How Tower is attaching a session process (see {@link PtySession.attachShellper}). */
export interface AttachShellperOptions {
  /**
   * PIR #1354: the UNCAPPED replay for the screen mirror, when the caller capped `replayData`
   * for the ring (`capRingSeed`). Omitted, the mirror is seeded with `replayData`.
   */
  mirrorSeed?: Buffer;
  /**
   * Issue #2199: Tower is adopting a session process that was already running (after a restart,
   * or a reconnect from the database), so the mirror holds only what the replay could rebuild.
   * Arms the repaint nudge whether or not a separate `mirrorSeed` is passed. Omitted (a fresh
   * spawn, or the in-place reconnect) leaves the arm as it was.
   */
  adopted?: boolean;
}

/** How long {@link PtySession.nudgeRepaint} waits at each step (Issue #2164). */
export interface RepaintNudgeTiming {
  /** For the app's first output after the one-row shrink, before restoring the size anyway. */
  firstOutputMs: number;
  /** Output silence that counts as the redraw having finished. */
  quietMs: number;
  /** Upper bound on the whole nudge, so a streaming app cannot hold a delivery pass open. */
  maxMs: number;
  /** Delays between retries of a restore that could not be sent, one entry per retry. */
  restoreRetryMs: readonly number[];
  /**
   * Issue #2234: how long after a nudge whose answer left no composer the second and last one may
   * run. Default {@link REPAINT_RETRY_AFTER_MS}.
   */
  retryAfterMs?: number;
}

/**
 * Issue #2234: the second nudge waits this long after the first ended. Its answer can be cut on
 * the way to Tower (a session process older than #2234 drops output while the socket is full, and
 * only a full-screen redraw fills it), so a later, separate ask has a fresh chance. Not "once the
 * screen has been still": an idle app may tick a status row every few seconds and never be still.
 */
export const REPAINT_RETRY_AFTER_MS = 10_000;

/** Retries of a failed post-nudge restore: four attempts in all, over about four seconds. */
export const REPAINT_RESTORE_RETRY_MS: readonly number[] = [250, 1_000, 3_000];

/**
 * The live timing. `firstOutputMs` is generous because the measured apps answer a resize in
 * tens of milliseconds, but a loaded machine stretches that; a nudge runs at most once per
 * attach, so waiting a second costs one held message one second.
 */
export const REPAINT_NUDGE_TIMING: RepaintNudgeTiming = {
  firstOutputMs: 1_000,
  quietMs: 150,
  maxMs: 3_000,
  restoreRetryMs: REPAINT_RESTORE_RETRY_MS,
};

/**
 * How long {@link PtySession.widen} waits for the app's redraw (Spec 2320). It runs under the terminal's
 * submit lock, so it is bounded on its own and not by the nudge's timing.
 */
export const WIDEN_TIMING: Pick<RepaintNudgeTiming, 'firstOutputMs' | 'quietMs' | 'maxMs'> = {
  firstOutputMs: 1_500,
  quietMs: 150,
  maxMs: 2_000,
};

/** A terminal at a temporary width (Spec 2320, {@link PtySession.widen}). */
export interface Widened {
  /** Whether the app drew anything after the change: without it, the screen is the old picture re-wrapped. */
  readonly drew: boolean;
  /** Whether the terminal still has the temporary size: no resize has reached it since. */
  stands(): boolean;
  /**
   * Back to the size last asked for; a size asked for meanwhile is already applied and stays. One that
   * cannot be sent is retried as a nudge's is. Does nothing the second time.
   */
  restore(): void;
}

/**
 * A window's request for a redraw (Issue #2210) waits until nobody has typed for this long, and
 * until this long after the last such redraw began, which is more than one can take
 * ({@link REPAINT_NUDGE_TIMING}).
 */
export const VIEWER_REDRAW_INPUT_PAUSE_MS = 1_000;
export const VIEWER_REDRAW_GAP_MS = 4_000;

/**
 * Whether output is an app drawing its screen in place, over what it drew before (Issue #2210): it
 * hides the cursor, opens a synchronized frame, enters the alternate screen, erases the screen,
 * puts the cursor at a row (home included), or moves it up more than one row. A shell redrawing a
 * one- or two-line prompt does none of these (it returns to the line start and moves by one row),
 * and the lines above its prompt are not cleared for a redraw that would not bring them back.
 */
export function drawsInPlace(data: string): boolean {
  if (/\x1b\[(?:\?(?:25l|2026h|1049h)|2J|\d*(?:;\d*)?[Hf]|\d*d)/.test(data)) return true;
  let up = 0;
  for (const [, n] of data.matchAll(/\x1b\[(\d*)[AF]/g)) up += Number(n || 1);
  return up >= 2;
}

/** Complete sequences that change nothing on the screen or where the cursor is: a title or other OSC, colours, a bell, a mode. */
const INERT_OUTPUT = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[\d;:]*m|\x1b\[\?[\d;]*[hl]|\x07/g;
/** Modes that switch the screen, or move or save the cursor: not inert. */
const SCREEN_MODE = /\x1b\[\?(?:[\d;]*;)?(?:3|6|47|69|1047|1048|1049)(?:;[\d;]*)?[hl]/;
/** An escape sequence that a chunk ends in the middle of (an OSC's terminator `ESC \` included). */
const UNFINISHED_ESCAPE = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?)?$/;
/** The longest output a pending clear holds back (a window title, or the start of an answer, is far shorter). */
const MAX_HELD_ESCAPE = 512;

/** One piece of output: a whole escape sequence or a single character. */
const OUTPUT_TOKEN = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\s\S]?|[^\x1b]/g;
/** The cursor sent home, or the screen erased: a redraw from the top. */
const FROM_THE_TOP = /^\x1b\[(?:1?(?:;1?)?[Hf]|2J)$/;
/**
 * Output that settles nothing yet: what changes nothing on the screen (a title, colours, a bell, a
 * mode), a move down or along the row, a return. Erasing anything first is not among them: the app
 * has begun to draw.
 */
const NOT_YET = /^(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[<=>?]?[\d;:]*m|\x1b\[\?[\d;]*[hl]|\x1b\[\d*[BCDG]|\r|\x07)$/;

/**
 * How an app that draws in place redraws (Issue #2210): its whole screen, when it sends the cursor
 * home or erases the screen before it moves up or writes anything (Claude Code's answer to a
 * resize); part of it, when it moves up or writes first (Ink's way: erase the lines it drew, from
 * the bottom up); not known yet, when the output so far settles neither.
 */
export function howItRedraws(data: string): 'whole' | 'part' | 'undecided' {
  for (const [token] of data.matchAll(OUTPUT_TOKEN)) {
    if (FROM_THE_TOP.test(token)) return 'whole';
    if (!NOT_YET.test(token) || SCREEN_MODE.test(token)) return 'part';
  }
  return 'undecided';
}

/**
 * What output after a redraw's shrink is to the clear waiting for it (Issue #2210): the app drawing
 * in place, output that changes nothing on the screen (it may come first, as a title does), or
 * anything else.
 */
export function redrawAnswer(data: string): 'draws' | 'inert' | 'other' {
  if (drawsInPlace(data)) return 'draws';
  if (SCREEN_MODE.test(data)) return 'other';
  return data.replace(INERT_OUTPUT, '') === '' ? 'inert' : 'other';
}

export class PtySession extends EventEmitter {
  readonly id: string;
  label: string;
  readonly createdAt: string;
  /** When this session's own process was started, epoch ms; null when it has none (shellper-backed). */
  startedAt: number | null = null;
  readonly ringBuffer: RingBuffer;
  // Spec 1313 (render-gate round 2): the persistent bounded gate mirror, fed the same
  // output bytes as the ring buffer from this session's birth. The render gate reads its
  // current viewport to decide "is the composer a clean empty prompt?" — replacing the old
  // whole-ring re-render that #1205's partial cap could hand a torn frame. Lazily created on
  // the first output byte (see feedGateScreen); null until then and after teardown.
  private _gateScreen: SessionScreen | null = null;
  /** Issue #1897: the ring's byte count when the gate's copy was last rebuilt from the replay, or null. */
  private _rereadAtBytes: number | null = null;
  private _rereadInFlight = false;
  private _lastReread: { bytes: number; ms: number; error?: string } | null = null;

  private pty: IPty | null = null;
  private shellperClient: IShellperClient | null = null;
  private _shellperBacked = false;
  private _shellperSessionId: string | null = null;
  private _restartOnExit = false;
  private _restartCleanupTimeout: ReturnType<typeof setTimeout> | null = null;
  private _restartCancelFn: (() => void) | null = null;
  // Spec 2104 S1: the session manager holds this terminal's relaunch back (its harness reports
  // signed out). While set, the restart wait never times out: the terminal, its clients and its
  // rows stay until the relaunched process draws.
  private _relaunchHeld = false;
  // #1198: pending teardown after an unexpected shellper disconnect. Started
  // by the client 'close' handler, cancelled by attachShellper() when
  // SessionManager's in-place reconnect delivers a replacement client.
  private _closeGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private shellperPid = -1;
  // APPLIED geometry (Issue #1482): the dimensions a resize actually reached the process with.
  // Everything that must agree with the real TUI reads these — `info`, and above all the gate
  // mirror, whose classification is only valid if it wraps the way the app's own layout does.
  // They move in `resize()` ONLY after the underlying resize is confirmed; see that method.
  private cols: number;
  private rows: number;
  // REQUESTED geometry (Issue #1482): the last dimensions anyone ASKED for, applied or not.
  // Kept separately so a resize that arrives before the process exists — or one dropped by a
  // disconnected shellper — is not simply lost: `spawn()` starts the process at the requested
  // size, and the attach path re-sends it once a connection is back. Without this pair, the
  // fix for a dropped resize (don't commit dims) would regress the pre-spawn resize, which
  // used to work precisely because the assignment was unconditional.
  private requestedCols: number;
  private requestedRows: number;
  // Is `requested` an OUTSTANDING request — one somebody made that could not be applied?
  // (Issue #1482.) Set when a resize is dropped, cleared when one lands. The attach path needs
  // exactly this distinction: re-sending on "requested !== applied" alone would also re-send
  // the constructor's own defaults, which would immediately overwrite the geometry just
  // adopted from the shellper — trading a measurement back for the memory it corrected.
  private resizePending = false;
  /** Resizes committed (Spec 2136, `PtySessionInfo.resizeCount`). */
  private committedResizes = 0;
  // Issue #2164: may {@link nudgeRepaint} still run for this attach? Armed by an adopting
  // `attachShellper`, a GAP frame, or, for a session process that reports no gaps, a composer the
  // gate had read going missing (Issue #2234). Spent by the gate reading a composer on the mirror
  // (`noteComposerShown`) or by the nudges themselves (two). Not by output (Issue #2199): an idle
  // app's status tick is output that leaves the mirror exactly as composer-less as it was.
  private _repaintNudge: RepaintNudgeArm = 'launched';
  private _repaintNudgeCause: RepaintNudgeCause | null = null;
  // Issue #2199: why the last `nudgeRepaint` call changed nothing, for Tower's log.
  private _repaintNudgeSkip: string | null = null;
  // Issue #2234: nudges run since the session was last armed, and when the last one ended.
  private _repaintNudgesRun = 0;
  private _repaintNudgeEndedAt = Number.NEGATIVE_INFINITY;
  // Issue #2164: a nudge is between its two resizes; a second concurrent call does nothing. A viewer's
  // redraw (Issue #2210) and {@link widen} (Spec 2320) set it too: whichever set it is the one to clear it.
  private _repaintNudgeInFlight = false;
  // Issue #2210: the screen mirror was rebuilt from a replay and the app has not been asked to draw
  // since, so what a window is sent may be a mix of old frames. See {@link screenRebuilt}.
  private _screenRebuilt = false;
  private adoptedRedrawQuietUntil = Number.NEGATIVE_INFINITY;
  // Issue #2210: the redraw a window asked for, until it is done, and when the last one began.
  private viewerRedraw: Promise<ViewerRedrawOutcome> | null = null;
  private viewerRedrawAt = Number.NEGATIVE_INFINITY;
  // Issue #2210: what a redraw writes just before the app's answer, if the app draws in place, and
  // output held back meanwhile: the start of an escape sequence until the rest of it arrives, or the
  // start of an answer until it shows whether the app redraws its whole screen.
  private clearBeforeAnswer: ScreenClear | null = null;
  private heldAnswer = '';
  private exitCode: number | undefined;
  private logFd: number | null = null;
  private logBytes: number = 0;
  private logPath: string;
  private readonly diskLogEnabled: boolean;
  private readonly diskLogMaxBytes: number;
  private readonly reconnectTimeoutMs: number;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  // Spec 1313 Phase 5: self-rescheduling output-quiescence trigger (see armQuiescence).
  private _quiescenceTimer: ReturnType<typeof setTimeout> | null = null;
  private clients: Set<{ send: (data: Buffer | string) => void }> = new Set();
  private _lastInputAt = 0;
  // Spec 2414 (R4.4): when a resize that changed the size last reached the process; 0 for none.
  private _lastResizeAt = 0;
  // Issue #1473: the gate's MONOTONE input-change counter. Never reset — not on respawn, not
  // on re-attach — see the `inputSeq` getter.
  private _inputSeq = 0;
  private _lastDataAt = Date.now();
  private _composing = false;
  private readonly clock: () => number;
  /**
   * Which window sets this terminal's size, and what every window is told (Spec 2202). Sizes from
   * windows reach {@link resize} only through it.
   */
  readonly sizes: SizeHolder;

  constructor(private readonly config: PtySessionConfig) {
    super();
    this.id = config.id;
    this.label = config.label;
    this.cols = config.cols;
    this.rows = config.rows;
    this.requestedCols = config.cols;
    this.requestedRows = config.rows;
    this.createdAt = new Date().toISOString();
    this.ringBuffer = new RingBuffer(config.ringBufferLines ?? 1000);
    this.diskLogEnabled = config.diskLogEnabled ?? true;
    this.diskLogMaxBytes = config.diskLogMaxBytes ?? 50 * 1024 * 1024; // DEFAULT_DISK_LOG_MAX_BYTES
    this.reconnectTimeoutMs = config.reconnectTimeoutMs ?? 300_000;
    this.clock = config.clock ?? Date.now;
    this.logPath = path.join(config.logDir, `${config.id}.log`);
    this.sizes = new SizeHolder(this, { clock: this.clock });
  }

  /** Spawn the PTY process. Must be called after construction. */
  async spawn(): Promise<void> {
    // Loaded at spawn time through the one node-pty loader (#1944: never a dynamic import).
    const nodePty = loadNodePty();

    // Ensure log directory exists
    if (this.diskLogEnabled) {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      this.logFd = fs.openSync(this.logPath, 'a');
    }

    // Spawn at the REQUESTED geometry (Issue #1482): a viewer that resized before the process
    // existed had its resize dropped by the `status === 'running'` guard in `resize()`, and the
    // request is honoured here instead. Applied and requested are equal for a session nobody
    // resized, so this is a no-op in the common case.
    this.cols = this.requestedCols;
    this.rows = this.requestedRows;
    this.resizePending = false;
    // Spec 1658: on Windows a bare or `.cmd` command becomes one ConPTY can start.
    // Issue #1920: the child's TERM names the terminal it runs in (see withPtyTerminalType).
    const env = withPtyTerminalType(this.config.env);
    const launch = ptyCommand(this.config.command, this.config.args, env);
    this.startedAt = Date.now();
    this.pty = withNativeLoadExplanation(() => nodePty.spawn(launch.file, launch.args, {
      name: PTY_TERMINAL_TYPE,
      cols: this.cols,
      rows: this.rows,
      cwd: this.config.cwd,
      env,
    }));

    this.pty.onData((data: string) => {
      this.onPtyData(data);
    });

    this.pty.onExit(({ exitCode, signal }) => {
      this.exitCode = exitCode;
      this.emit('exit', exitCode, signal);
      this.cleanup();
    });
  }

  /**
   * Attach a shellper client as the I/O backend instead of node-pty.
   * Data flows: shellper → ring buffer → WebSocket clients.
   * User input flows: WebSocket → write() → shellper.
   *
   * `options.mirrorSeed` (PIR #1354): the UNCAPPED replay for the screen mirror, when the
   * caller capped `replayData` for the ring (`capRingSeed`). The two seeds diverge
   * deliberately — ring contents are shipped raw to clients only on the fallback
   * path, so the 1 MiB client-payload cap stays; the mirror folds its seed into a
   * fixed-size grid, so feeding it the full (wire-capped, ≤8 MB) history costs
   * bounded parse time and shrinks the #1361 born-torn window from 1 MiB to the
   * shellper's whole retention. Omitted → the mirror gets `replayData`, i.e. the
   * pre-#1354 behavior (fresh spawns, whose replay is never capped).
   *
   * `options.adopted` (Issue #2199): this attach adopts a session process that was already
   * running; it arms the repaint nudge (see {@link AttachShellperOptions.adopted}).
   */
  attachShellper(client: IShellperClient, replayData: Buffer, shellperPid: number, shellperSessionId?: string, options: AttachShellperOptions = {}): void {
    // Idempotent re-attach (Issue #1047 Fix E): if a previous client is still
    // attached, drop our listeners on it before subscribing to the new one so
    // a re-attach can't double the per-byte data fan-out (each leaked 'data'
    // listener would re-run onPtyData for every PTY byte).
    if (this.shellperClient && this.shellperClient !== client) {
      this.shellperClient.removeAllListeners('data');
      this.shellperClient.removeAllListeners('exit');
      this.shellperClient.removeAllListeners('close');
    }
    // #1198: a replacement client arriving means the connection recovered.
    // Cancel any pending unexpected-close teardown.
    if (this._closeGraceTimer) {
      clearTimeout(this._closeGraceTimer);
      this._closeGraceTimer = null;
    }
    this._shellperBacked = true;
    this.shellperClient = client;
    this.shellperPid = shellperPid;
    this._shellperSessionId = shellperSessionId ?? null;
    // Hydrate Spec 467's lastDataAt from the shellper's own tracker if
    // it has a value (WELCOME-side hydration carries genuine activity
    // history across Tower restart). The data-frame subscription below
    // keeps it bumped going forward via onPtyData.
    //
    // The INPUT signals (`_inputSeq`, `_lastInputAt`) get no such hydration and must be left
    // strictly alone here (Issue #1473). The shellper has no view of them, and this object
    // survives the re-attach — so resetting the counter could reproduce an earlier gate token
    // on the same session identity and alias a stale CLEAN verdict, while resetting the
    // timestamp would erase a keystroke that is still un-echoed on the line.
    this._lastDataAt = client.lastDataAt;

    // Ensure log directory exists. Guarded on logFd: with #1198 re-attach is
    // a routine recovery step, and reopening unconditionally would leak one
    // append handle per reconnect. cleanupShellper() closes and nulls the fd,
    // so a post-teardown attach still reopens.
    if (this.diskLogEnabled && this.logFd === null) {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      this.logFd = fs.openSync(this.logPath, 'a');
    }

    // Reconcile our geometry against the PROCESS before seeding anything (Issue #1482).
    //
    // The render gate classifies the mirror seeded just below, and its verdict is only valid
    // if that mirror wraps the way the real TUI does. Until now the seed was rendered at
    // whatever Tower believed — which after a restart is a value read back out of the
    // database, and after a dropped resize was never true at all. The shellper, meanwhile,
    // has always reported the geometry it actually applied to the kernel winsize in its
    // WELCOME frame, and Tower has always thrown it away. Adopt it: a measurement beats a
    // memory, and this is the only measurement available.
    //
    // Adoption is not the last word — a live viewer's geometry still wins. It is re-sent
    // immediately below, and only takes effect (per `resize`) if it reaches the process.
    const reportedCols = client.welcomeCols ?? null;
    const reportedRows = client.welcomeRows ?? null;
    const diverged = Boolean(reportedCols && reportedRows && (reportedCols !== this.cols || reportedRows !== this.rows));
    if (reportedCols && reportedRows && diverged) {
      // This log line is the one that would have made #1482 self-evident in the field: it
      // names both geometries at the moment they are known to disagree.
      console.warn(
        `[pty-session ${this.id}] dimension divergence on attach: Tower believed ` +
          `${this.cols}x${this.rows}, shellper reports ${reportedCols}x${reportedRows} — ` +
          `adopting the shellper's (the render gate classifies at these dimensions)`,
      );
      this.cols = reportedCols;
      this.rows = reportedRows;
      // Adoption re-bases the REQUEST too, unless one is genuinely outstanding. Without this
      // the constructor's defaults would count as a request to undo the correction we just
      // made — see `resizePending`.
      if (!this.resizePending) {
        this.requestedCols = reportedCols;
        this.requestedRows = reportedRows;
      }
      // A mirror that outlived a disconnect was built at the stale geometry; re-wrap it now,
      // BEFORE the seed below is fed into it. A null mirror is created at the corrected dims.
      this._gateScreen?.resize(reportedCols, reportedRows);
    }
    // Spec 2202: the size is the one Tower found, not one a window set: a corrected belief, or a
    // session Tower adopted from a running process (after a restart; the caller says so).
    // Windows are told; nobody's hold changes.
    if (diverged || options.adopted) {
      this.sizes.noteGeometry('adopted');
    }

    // Populate the ring buffer and seed the screen mirror so both reflect the session's
    // history from the moment Tower (re)attaches — a mirror seeded only from live output
    // after this point would be born torn (Spec 1313 render-gate round 2). The mirror may
    // receive a LONGER seed than the ring (see `mirrorSeed` above); that superset is safe
    // for the `bytesWritten` token protocol, which only ever compares the token against
    // itself across a flush — every LIVE byte after this point still feeds both in
    // lockstep via onPtyData.
    if (replayData.length > 0) {
      this.ringBuffer.pushData(replayData.toString('utf-8'));
    }
    const screenSeed = options.mirrorSeed ?? replayData;
    if (screenSeed.length > 0) {
      this.feedGateScreen(screenSeed.toString('utf-8'));
      // Spec 2136 (R6.2): a seed may leave the mirror torn, so the conversation view's live card
      // drops any turn mark set before it.
      this._gateScreen?.markSeeded();
    }
    // Issue #2164: an adopted session's mirror holds only what the replay could rebuild, which
    // for an idle full-screen app may be no current frame at all. Until the gate has read a
    // composer on it, the gate may ask the app to redraw. Said by the caller, not inferred from
    // the seed (Issue #2199): whether a separate mirror seed was passed says nothing about where
    // the mirror came from. A fresh spawn's mirror is fed live from the first byte, so it is not
    // armed. The in-place reconnect keeps its mirror and leaves the arm as it was: a session
    // adopted moments before still holds the rebuilt mirror.
    if (options.adopted) this.armRepaintNudge('adopted');
    if (options.adopted && screenSeed.length > 0) {
      this._screenRebuilt = true;
      if (client.reportsGaps) this.adoptedRedrawQuietUntil = this.clock() + VIEWER_REDRAW_INPUT_PAUSE_MS;
    }

    // Re-assert an OUTSTANDING resize now that a connection exists (Issue #1482). A viewer's
    // size is the one Tower should be driving toward; adopting the shellper's above only fixed
    // our BELIEF, and a resize dropped while the socket was down was never delivered at all.
    // Gated on `resizePending` rather than on "requested !== applied": the latter is also true
    // for a session whose constructor defaults simply differ from the running geometry, and
    // re-sending THOSE would undo the adoption above. Routed through `resize`, so it commits
    // only if it lands and cannot re-introduce the divergence it exists to close.
    if (this.resizePending && (this.requestedCols !== this.cols || this.requestedRows !== this.rows)) {
      if (!this.resize(this.requestedCols, this.requestedRows)) {
        console.warn(
          `[pty-session ${this.id}] could not re-apply requested ${this.requestedCols}x${this.requestedRows} ` +
            `on attach; running at ${this.cols}x${this.rows}`,
        );
      } else {
        this.sizes.noteGeometry('reapplied');
      }
    }

    // Forward shellper data to ring buffer + WebSocket clients
    client.on('data', (buf: Buffer) => {
      this.onPtyData(buf.toString('utf-8'));
    });

    // Issue #2234: the session process dropped output on its way here, so the mirror, the ring and
    // every window miss part of what the app drew, and an idle app will not draw it again. Treat
    // the mirror as a rebuilt one: the gate may ask the app to redraw, and a window opened on it is
    // owed a redraw. Only a GAP frame says so; a shellper older than #2234 sends none.
    client.on('gap', (gap: { droppedBytes?: number; droppedFrames?: number }) => {
      if (this.shellperClient !== client) return;
      console.warn(
        `[pty-session ${this.id}] its session process dropped ${gap.droppedBytes ?? '?'} bytes of output on the way to ` +
          'Tower; the screen copy may be missing part of the screen, so the app may be asked to redraw',
      );
      this.armRepaintNudge('gap');
      this._screenRebuilt = true;
    });

    // Handle shellper exit (process inside shellper exited)
    client.on('exit', (exitInfo: { code: number; signal: string | null }) => {
      this.exitCode = exitInfo.code;
      // Issue #1264: a clean exit reruns the harness in this same PTY with a
      // fresh conversation, so it takes the restart path below exactly like a
      // crash does — same wait-for-the-respawn window, same suppressed 'exit'
      // so WebSocket clients and the terminal's identity survive. Only the
      // notice differs, because "restarting" would misdescribe what the user
      // gets back: a new conversation, not the one they just left.
      // (#1241 ended the session here; #1264 reversed that — a session now
      // ends only on an explicit kill.)
      if (this._restartOnExit && isDeliberateExit(exitInfo)) {
        this.startRestartWait(client, exitInfo, '\r\n\x1b[90m[Agent exited — starting a fresh session...]\x1b[0m\r\n');
        return;
      }
      if (this._restartOnExit) {
        // Process will auto-restart via SessionManager — keep WebSocket clients
        // connected and don't emit 'exit' so Tower doesn't clear references.
        this.startRestartWait(client, exitInfo, '\r\n\x1b[90m[Process exited — restarting...]\x1b[0m\r\n');
        return;
      }
      this.emit('exit', exitInfo.code, exitInfo.signal);
      // For shellper-backed sessions, cleanup closes disk log and clients
      // but doesn't clear the ring buffer (shellper may still have replay data)
      this.cleanupShellper();
    });

    // Handle shellper disconnect (socket closed without EXIT)
    client.on('close', () => {
      if (this.exitCode !== undefined) return;
      if (this.shellperClient !== client) return;
      if (this._closeGraceTimer) return;
      // #1198: SessionManager attempts an in-place reconnect first, so give
      // it a grace window instead of tearing down immediately. A successful
      // re-attach cancels the timer; expiry means the connection is truly
      // gone and the historical teardown proceeds.
      this._closeGraceTimer = setTimeout(() => {
        this._closeGraceTimer = null;
        if (this.exitCode !== undefined) return;
        this.exitCode = -1;
        this.emit('exit', -1);
        this.cleanupShellper();
      }, SHELLPER_CLOSE_GRACE_MS);
    });
  }

  /**
   * Hold the session open while SessionManager respawns the child, printing
   * `notice` in its place.
   *
   * Shared by both relaunch paths (#1264): an unnatural exit restarting with
   * recovery, and a clean exit rerunning the harness fresh. They differ only in
   * wording — structurally both keep WebSocket clients attached, suppress
   * 'exit' so Tower doesn't clear its references, and arm a bounded wait. If
   * new data arrives the child is back and the teardown is cancelled; if
   * nothing arrives within the window (e.g. max restarts exhausted) the session
   * falls through to normal exit cleanup.
   */
  private startRestartWait(
    client: IShellperClient,
    exitInfo: { code: number; signal: string | null },
    notice: string,
  ): void {
    // Clear any pending restart state from a previous exit (crash loop guard), including the
    // listener of a wait whose relaunch was held (Spec 2104 S1), which armed no timer.
    if (this._restartCleanupTimeout) clearTimeout(this._restartCleanupTimeout);
    this._restartCleanupTimeout = null;
    if (this._restartCancelFn) client.removeListener('data', this._restartCancelFn);
    this.onPtyData(notice);
    // Spec 2104 S1: a relaunch already held back on this exit (the session manager's exit listener
    // runs before this one) arms no teardown; `holdRelaunch` disarms one armed before it is called.
    if (!this._relaunchHeld) {
      this._restartCleanupTimeout = setTimeout(() => {
        client.removeListener('data', cancelCleanup);
        this._restartCleanupTimeout = null;
        this._restartCancelFn = null;
        this.emit('exit', exitInfo.code, exitInfo.signal);
        this.cleanupShellper();
      }, 10_000);
    }
    const cancelCleanup = () => {
      if (this._restartCleanupTimeout) clearTimeout(this._restartCleanupTimeout);
      client.removeListener('data', cancelCleanup);
      this._restartCleanupTimeout = null;
      this._restartCancelFn = null;
      this._relaunchHeld = false;
      // Process restarted — reset exitCode so write/resize work again
      this.exitCode = undefined;
    };
    this._restartCancelFn = cancelCleanup;
    client.on('data', cancelCleanup);
  }

  /**
   * Write an out-of-band notice into the terminal, as if the process had
   * printed it. Goes to the ring buffer and every attached client, so it
   * survives reconnects and is visible to whoever is watching.
   *
   * For lifecycle news the process itself cannot report — #1264's give-up
   * being the motivating case, where a broken harness would otherwise leave a
   * silently dead terminal.
   */
  notice(text: string): void {
    this.onPtyData(`\r\n\x1b[33m${text}\x1b[0m\r\n`);
  }

  /**
   * Spec 2104 S1 (#2102): the session manager holds this terminal's relaunch back until its
   * harness signs in. The restart wait no longer times out (the terminal, its clients and its rows
   * stay until the relaunched process draws), and `reason` is written into the terminal.
   */
  holdRelaunch(reason: string): void {
    this._relaunchHeld = true;
    if (this._restartCleanupTimeout) {
      clearTimeout(this._restartCleanupTimeout);
      this._restartCleanupTimeout = null;
    }
    this.notice(reason);
  }

  /**
   * Whether the session is in restart wait: its process exited and the wait for the
   * relaunched process is armed, or the relaunch is held back (Spec 1595 reads this as not alive).
   */
  get awaitingRestart(): boolean {
    return this._restartCleanupTimeout !== null || this._relaunchHeld;
  }

  /** Whether this session is backed by a shellper process. */
  get shellperBacked(): boolean {
    return this._shellperBacked;
  }

  /** The SessionManager session ID for this shellper-backed session, or null. */
  get shellperSessionId(): string | null {
    return this._shellperSessionId;
  }

  /**
   * Whether this session's process is a shellper from before Issue #2234's fix (Issue #1897): one
   * that does not say on WELCOME that it reports dropped output. Such a process drops every output
   * frame to Tower from the moment its socket backs up until it drains, and says nothing, so a
   * redraw larger than that backlog reaches Tower's copy of the screen without its end. A relaunch
   * of the app keeps the process (Tower sends it SPAWN); only a new terminal replaces it. False for
   * a session with no shellper.
   */
  get predatesOutputFix(): boolean {
    // Said by the process, not inferred: the real client reads it off WELCOME (false for an old
    // process), and a client that does not carry the field at all claims nothing.
    return this._shellperBacked && this.shellperClient?.reportsGaps === false;
  }

  /**
   * Issue #1897: rebuild the gate's screen copy from the session process's own replay, for a session
   * whose process is older than Issue #2234's fix ({@link predatesOutputFix}). Such a process drops
   * its output to Tower from the moment Tower's connection backs up until it drains, without a word,
   * so any large draw (the app's own, or its answer to a redraw request) can reach the copy without
   * its end. It keeps every byte in its replay first, though, and sends the replay whole on a new
   * connection. So this reads it over a second, read-only connection
   * ({@link IShellperClient.readReplay}) and rebuilds the copy from it, as an adoption does: no key,
   * no resize, nothing to the app, and Tower's own connection and every window are left as they are.
   *
   * Bounded by what can change its answer: it runs only after the app has been quiet for
   * `quietMs`, and only when the app has drawn since the last re-read (the same bytes rebuild the
   * same screen). Both are read on Tower's connection, which an old process drops output to, and
   * still hold: the write that finds the socket full is itself sent, and the drop lasts only until
   * 'drain', which comes once Tower has read what was queued. So output Tower never got is older than
   * the last byte it did get, and a new drop starts with a byte that arrives. It changes nothing when
   * the app drew while the replay was read or just after it was taken (`bytesAfter`, counted on the
   * second connection, which receives every byte written after its replay), or when no replay came;
   * a later call tries again.
   */
  async rereadFromSessionProcess(quietMs: number = REREAD_QUIET_MS): Promise<ReplayRereadOutcome> {
    const client = this.shellperClient;
    // A dead Tower connection would get a whole copy of a screen it no longer follows.
    if (!this.canRereadReplay || !client?.readReplay || !client.connected || this._rereadInFlight) return 'unavailable';
    const before = this.ringBuffer.bytesWritten;
    if (before === this._rereadAtBytes) return 'unchanged';
    if (Date.now() - this._lastDataAt < quietMs) return 'drawing';
    this._rereadInFlight = true; // held until the rebuilt copy is parsed, so passes never overlap
    try {
      return await this.rereadWith(client, before);
    } finally {
      this._rereadInFlight = false;
    }
  }

  /** The read and the rebuild of {@link rereadFromSessionProcess}, once its checks have passed. */
  private async rereadWith(client: IShellperClient, before: number): Promise<ReplayRereadOutcome> {
    const started = Date.now();
    let read: ReplayRead;
    try {
      read = await client.readReplay!();
    } catch (err) {
      this._lastReread = { bytes: 0, ms: Date.now() - started, error: err instanceof Error ? err.message : String(err) };
      return 'failed';
    }
    const { replay } = read;
    this._lastReread = { bytes: replay.length, ms: Date.now() - started };
    if (this.shellperClient !== client) return 'unavailable';
    // The app drew after the replay was taken (seen on the second connection, which an old process
    // never drops output to before its first frame), or just before it (on its way to Tower when the
    // replay came): the replay is not the screen now. Tower's connection alone cannot tell, as an old
    // process drops output to it while it is backed up.
    if (read.bytesAfter > 0 || this.ringBuffer.bytesWritten !== before) return 'drew-during';
    if (replay.length === 0) return 'empty';
    // A full reset (RIS) first, so the copy is rebuilt from nothing as an adoption's is: nothing of
    // the cut copy survives, and ESC ends any sequence a cut left unfinished in the parser. Fed, not
    // swapped: live output after this point queues behind it in the same parser, in order.
    this.feedGateScreen('\x1bc' + replay.toString('utf-8'));
    this._gateScreen?.markSeeded();
    this._rereadAtBytes = before;
    await this._gateScreen?.read();
    this._lastReread.ms = Date.now() - started;
    return 'reread';
  }


  /**
   * Issue #1897: whether the gate's copy is rebuilt from the session process's replay
   * ({@link rereadFromSessionProcess}) rather than by asking the app to redraw: a process older
   * than #2234's fix, through a client that can read its replay a second time.
   */
  get canRereadReplay(): boolean {
    return this.predatesOutputFix && typeof this.shellperClient?.readReplay === 'function';
  }

  /** Issue #1897: the last re-read's replay size and time (read and rebuilt), or why it failed; null before any. */
  get lastReread(): { bytes: number; ms: number; error?: string } | null {
    return this._lastReread;
  }

  /**
   * How long this session's terminal log file is right now, in bytes (Issue #1897), or null when
   * the session keeps none or its length cannot be read. Live output is appended as it arrives, the
   * same bytes the gate's screen copy is fed, so a replay of the file up to this length stops at
   * the moment it was read (a reattach's replay seed is not in the file). Read from the file, not
   * counted: the count starts again at each Tower start while the file is appended to.
   */
  get diskLogLength(): number | null {
    if (!this.diskLogEnabled || this.logFd === null) return null;
    try {
      return fs.fstatSync(this.logFd).size;
    } catch {
      return null;
    }
  }


  /**
   * Whether this session should suppress exit cleanup because the process
   * will auto-restart via SessionManager. When true, the exit handler
   * keeps WebSocket clients connected and does not emit 'exit'.
   */
  get restartOnExit(): boolean {
    return this._restartOnExit;
  }

  set restartOnExit(value: boolean) {
    this._restartOnExit = value;
  }

  /**
   * Detach from shellper client during Tower shutdown.
   * Removes all event listeners so that SessionManager.shutdown() disconnecting
   * the client doesn't cascade into exit events and SQLite row deletion.
   */
  detachShellper(): void {
    if (this.shellperClient) {
      this.shellperClient.removeAllListeners();
      this.shellperClient = null;
    }
    this.cleanupShellper();
  }

  private cleanupShellper(): void {
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (this._closeGraceTimer) {
      clearTimeout(this._closeGraceTimer);
      this._closeGraceTimer = null;
    }
    this.clients.clear();
    // Close disk log handle
    if (this.logFd !== null) {
      try { fs.closeSync(this.logFd); } catch { /* ignore */ }
      this.logFd = null;
    }
    // Release the gate mirror's headless Terminal (Spec 1313). Unlike the ring buffer (kept
    // for shellper replay), the mirror serves only the gate and this is a real teardown, so
    // free it; a later re-attach lazily builds a fresh one from the replay seed.
    this._gateScreen?.dispose();
    this._gateScreen = null;
    // Spec 2202: an `afx attach` hold on this session no longer lapses later.
    this.sizes.dispose();
    // Note: ring buffer is NOT cleared — shellper handles replay
    // Note: shellper client is NOT disconnected — SessionManager owns that lifecycle
  }

  private onPtyData(chunk: string): void {
    const data = this.clearBeforeAnswer === null ? chunk : this.answerToRedraw(chunk);
    if (data.length > 0) this.emitOutput(data);
  }

  /**
   * Output while a redraw's clear waits (Issue #2210). The clear goes in front of the first output
   * that draws in place, for every window; output that changes nothing on the screen passes and
   * leaves it waiting, and anything else ends the wait. An app that redraws its whole screen gets
   * the erase, an app that redraws part of it the push, so the rows it does not redraw are kept in
   * the scrollback ({@link howItRedraws}). A chunk boundary has no meaning: a sequence cut off at the
   * end of a chunk, or an answer that has not yet shown which it is, is held back until the next
   * chunk settles it.
   */
  private answerToRedraw(chunk: string): string {
    const clear = this.clearBeforeAnswer!;
    const data = this.heldAnswer + chunk;
    this.heldAnswer = '';
    const cut = UNFINISHED_ESCAPE.exec(data)?.[0] ?? '';
    const head = data.slice(0, data.length - cut.length);
    const answer = redrawAnswer(head);
    if (answer === 'inert' && cut.length <= MAX_HELD_ESCAPE) {
      this.heldAnswer = cut;
      return head;
    }
    if (answer !== 'draws') {
      this.clearBeforeAnswer = null;
      return data;
    }
    const how = howItRedraws(head);
    if (how === 'undecided' && data.length <= MAX_HELD_ESCAPE) {
      this.heldAnswer = data;
      return '';
    }
    this.clearBeforeAnswer = null;
    return (how === 'whole' ? clear.erase : clear.push) + data;
  }

  /**
   * The end of a redraw's wait: nothing more is cleared for, and output held back goes out, after
   * the push if it was an answer that drew in place but never showed how.
   */
  private endRedrawAnswer(): void {
    const clear = this.clearBeforeAnswer;
    this.clearBeforeAnswer = null;
    const held = this.heldAnswer;
    this.heldAnswer = '';
    if (held.length === 0) return;
    this.emitOutput(clear && drawsInPlace(held) ? clear.push + held : held);
  }

  /** One piece of the app's output, to the ring, the mirror, the log and every window. */
  private emitOutput(data: string): void {
    // Track last output activity for idle detection (Spec 467)
    this._lastDataAt = Date.now();

    // Spec 1313 Phase 5: (re)arm the output-quiescence trigger so held mail drains
    // shortly after a streaming agent settles, rather than at the next backstop tick.
    this.armQuiescence();

    // Store in ring buffer + fold into the gate mirror (Spec 1313 render-gate round 2).
    // Both are fed the SAME bytes here (the single live-output chokepoint), keeping the
    // mirror's screen and `ringBuffer.bytesWritten` (the gate's change token) in lockstep.
    this.ringBuffer.pushData(data);
    this.feedGateScreen(data);

    // Write to disk log
    if (this.diskLogEnabled && this.logFd !== null) {
      const buf = Buffer.from(data, 'utf-8');
      if (this.logBytes + buf.length <= this.diskLogMaxBytes) {
        fs.writeSync(this.logFd, buf);
        this.logBytes += buf.length;
      } else {
        this.rotateDiskLog();
        fs.writeSync(this.logFd!, buf);
        this.logBytes = buf.length;
      }
    }

    // Broadcast to all connected WebSocket clients
    for (const client of this.clients) {
      try {
        client.send(data);
      } catch {
        this.clients.delete(client);
      }
    }

    this.emit('data', data);
  }

  /**
   * Fold one output chunk into the persistent gate mirror (Spec 1313 render-gate round 2),
   * creating it lazily on the first byte. Called at EVERY point the mirror is fed —
   * `onPtyData` (live output, in lockstep with the ring), the `attachShellper` seed, and the
   * re-read of an old session process's replay ({@link rereadFromSessionProcess}, Issue #1897) —
   * so the mirror's rendered screen and `ringBuffer.bytesWritten` (the gate's monotone change
   * token) can never drift apart on the live path. The re-read is the one feed that moves the
   * screen without moving the token: it runs only inside the gate's redraw step, whose caller
   * classifies again and replaces its cached verdict as soon as it returns. Creating it on the first byte (not at
   * construction) means a session that never emits output costs nothing, while any session
   * that does is mirrored from its very first LIVE byte. On adopt/reconnect the seed is the
   * FULL shellper replay (≤8 MB wire cap), not the ring's 1 MiB `capRingSeed` tail
   * (PIR #1354) — so a long-lived alt-screen frame is only born torn when its coherent
   * start predates the shellper's whole retention (#1361's residual case); the gate then
   * HOLDS (fail-safe) until the next repaint heals it.
   */
  private feedGateScreen(data: string): void {
    if (!this._gateScreen) this._gateScreen = new SessionScreen(this.cols, this.rows);
    this._gateScreen.feed(data);
  }

  /**
   * Arm (or leave armed) the output-quiescence trigger (Spec 1313 Phase 5). Uses a
   * single self-rescheduling timer keyed on {@link lastDataAt} instead of a
   * clear/reset on every byte, so high-throughput output costs nothing extra: when it
   * fires it either emits `'quiescence'` (output idle long enough) or re-arms for the
   * remaining window. Armed only while a subscriber is present, so idle/unwatched
   * sessions pay nothing. The timer is unref'd — a pending quiescence check never
   * keeps the process alive.
   */
  private armQuiescence(): void {
    if (this._quiescenceTimer) return;
    if (terminalDeliverySignals.listenerCount('quiescence') === 0) return;
    const check = (): void => {
      const idleMs = Date.now() - this._lastDataAt;
      if (idleMs >= QUIESCENCE_DEBOUNCE_MS) {
        this._quiescenceTimer = null;
        terminalDeliverySignals.emit('quiescence', this.id);
      } else {
        this._quiescenceTimer = setTimeout(check, QUIESCENCE_DEBOUNCE_MS - idleMs);
        if (typeof this._quiescenceTimer.unref === 'function') this._quiescenceTimer.unref();
      }
    };
    this._quiescenceTimer = setTimeout(check, QUIESCENCE_DEBOUNCE_MS);
    if (typeof this._quiescenceTimer.unref === 'function') this._quiescenceTimer.unref();
  }

  private rotateDiskLog(): void {
    if (this.logFd !== null) {
      fs.closeSync(this.logFd);
    }
    const rotatedPath = this.logPath + '.1';
    // Remove old rotation if exists
    try { fs.unlinkSync(rotatedPath + '.1'); } catch { /* ignore */ }
    try { fs.renameSync(rotatedPath, rotatedPath + '.1'); } catch { /* ignore */ }
    try { fs.renameSync(this.logPath, rotatedPath); } catch { /* ignore */ }
    this.logFd = fs.openSync(this.logPath, 'a');
    this.logBytes = 0;
  }

  /**
   * Whether input can actually reach the underlying process right now.
   * For shellper-backed sessions this checks the live socket connection, not
   * just the session status: a session whose shellper connection died reports
   * status 'running' until teardown, and writes to it are dropped (#1198).
   */
  get writable(): boolean {
    if (this.status !== 'running') return false;
    if (this._shellperBacked) {
      return this.shellperClient !== null && this.shellperClient.connected;
    }
    return this.pty !== null;
  }

  /**
   * Write user input to the PTY or shellper.
   * Returns false when the input was dropped (#1198).
   *
   * THE GATE'S INPUT OBSERVATION POINT (Issue #1473). This is the single funnel every write
   * to a session passes through, so it is where the delivery gate learns that somebody put
   * something on the line. Until now it recorded nothing: `bytesWritten` counts OUTPUT and
   * `lastDataAt` tracks OUTPUT, so a keystroke was invisible to the gate until the TUI
   * happened to echo it — which is the whole of the echo-lag hole.
   *
   * Two things are deliberate here:
   *
   *   - **The filter, not just the counter.** xterm forwards terminal REPLIES (DA, CPR,
   *     DECRPM, focus, …) through the same upstream path as keystrokes, so counting the raw
   *     chunk would hold mail with nobody at the keyboard — and would SELF-TRIP, since our own
   *     delivery repaints the TUI, which queries the client, which answers. Only the human
   *     residue is recorded; see {@link stripTerminalReplies}. The PTY still receives the
   *     chunk VERBATIM, because the application asked for the reply and blocks on it.
   *   - **The bump ignores the return value.** The question the gate asks is "did a foreign
   *     writer put input at this session?", not "did it land". A dropped write cannot
   *     misreport itself as `busy` instead of `no-live-pty` either, because the delivery
   *     precheck tests `writable` BEFORE the token.
   *
   * Record-then-write is atomic with respect to the event loop: this method has no await.
   */
  write(data: string, origin: WriteOrigin = 'external'): boolean {
    if (origin === 'external') {
      const human = stripTerminalReplies(data);
      if (LOG_INPUT_SIGNAL) this.logInputSignal(data, human);
      if (human) this.recordUserInput(human);
    } else {
      // Not input to the gate's signal, but input to the app all the same: a message written before the
      // app has drawn since a resize is held as a person's keys are (Spec 2414, R4.4).
      this._gateScreen?.noteInput();
    }
    if (this._shellperBacked) {
      if (this.shellperClient && this.status === 'running') {
        return this.shellperClient.write(data);
      }
      return false;
    }
    if (this.pty && this.status === 'running') {
      this.pty.write(data);
      return true;
    }
    return false;
  }

  /**
   * Resize the PTY or shellper.
   * Returns false when the resize was dropped (#1198).
   *
   * COMMIT-ON-SUCCESS (Issue #1482). This used to assign `this.cols`/`this.rows` and resize the
   * gate mirror on entry, BEFORE finding out whether the resize could reach the process. When
   * it could not — a dropped shellper write, or no live process at all — Tower's dimensions and
   * the classification mirror moved while the kernel winsize, and therefore the TUI's own
   * layout, did not. The render gate then classified a screen re-wrapped at a geometry the app
   * never adopted: the composer's bounding rule lands on a different row, `findRegionEnd`
   * returns -1, and every message to that agent holds `busy`/`no-region-end` FOREVER. That is
   * the indefinite false-busy this issue is named for, and it starts with a boolean nobody read.
   *
   * So: record the request, attempt the resize, and move the applied geometry only if it
   * landed. The request survives in `requestedCols`/`requestedRows` for `spawn()` and for the
   * re-send on re-attach, so nothing is lost by declining to commit — only the false belief is.
   *
   * Callers must not ignore the return value; a dropped resize means Tower and the process now
   * disagree about the geometry until something re-sends it.
   */
  resize(cols: number, rows: number): boolean {
    // The request stands whether or not it lands — see the field comments.
    this.requestedCols = cols;
    this.requestedRows = rows;
    const applied = this.applyGeometry(cols, rows);
    this.resizePending = !applied;
    return applied;
  }

  /**
   * Send a resize to the process and, only if it lands, move the APPLIED geometry and the gate
   * mirror with it (Issue #1482's commit-on-success). The REQUESTED geometry is `resize()`'s and
   * is left alone here, which is what lets {@link nudgeRepaint} change the size and change it
   * back without the request ever naming its temporary size.
   */
  private applyGeometry(cols: number, rows: number): boolean {
    let applied = false;
    if (this._shellperBacked) {
      applied = this.shellperClient !== null && this.status === 'running'
        ? this.shellperClient.resize(cols, rows)
        : false;
    } else if (this.pty && this.status === 'running') {
      this.pty.resize(cols, rows);
      applied = true;
    }
    if (!applied) return false;

    this.committedResizes += 1;
    // The app draws at a new size; the same size raises no signal and makes it draw nothing.
    if (cols !== this.cols || rows !== this.rows) {
      this._screenRebuilt = false;
      this.adoptedRedrawQuietUntil = Number.NEGATIVE_INFINITY;
      this._lastResizeAt = this.clock();
    }
    this.cols = cols;
    this.rows = rows;
    // Keep the gate mirror at the live geometry (Spec 1313) so the classified screen wraps
    // identically to what the user sees; no-op before the mirror's first output / after
    // teardown. Safe to do after the process resize rather than before it: the app's repaint
    // arrives as output on a later tick, so the mirror is always re-sized before the first byte
    // drawn at the new geometry reaches it.
    this._gateScreen?.resize(cols, rows);
    return true;
  }

  /**
   * The requested size while a resize that did not land is outstanding (#1482), else null. Spec
   * 2202's holder reads it so that a holder returning to the applied size replaces the request
   * rather than leaving it to be re-applied over its size on the next attach.
   */
  get pendingSize(): { cols: number; rows: number } | null {
    return this.resizePending ? { cols: this.requestedCols, rows: this.requestedRows } : null;
  }

  /**
   * The size windows are told (Spec 2202): the applied size, except while a repaint nudge, a viewer
   * redraw or {@link widen} has changed it for a moment, when it is the size about to be restored. The
   * wiggle is not a change of size anyone should draw at.
   */
  get settledSize(): { cols: number; rows: number } {
    if (this._repaintNudgeInFlight) return { cols: this.requestedCols, rows: this.requestedRows };
    return { cols: this.cols, rows: this.rows };
  }

  /** Whether {@link nudgeRepaint} would run now (Issue #2164). */
  get repaintNudgeArmed(): boolean {
    return this._repaintNudge === 'armed';
  }

  /**
   * How many times the app has been asked to redraw since the session was last armed (Issue
   * #2234): 0, 1 or 2, and 0 again once the gate reads a composer. The LIVENESS line says so when
   * the screen copy still has no input box.
   */
  get repaintNudgesRun(): number {
    return this._repaintNudgesRun;
  }

  /** Why the gate's nudges were last armed (Issue #2234); null for a session never armed. */
  get repaintNudgeCause(): RepaintNudgeCause | null {
    return this._repaintNudgeCause;
  }

  /** Allow the gate's two nudges afresh, for the reason given (Issue #2234). */
  private armRepaintNudge(cause: RepaintNudgeCause): void {
    this._repaintNudge = 'armed';
    this._repaintNudgeCause = cause;
    this._repaintNudgesRun = 0;
    this._repaintNudgeEndedAt = Number.NEGATIVE_INFINITY;
  }

  /** Why the last {@link nudgeRepaint} call changed nothing; null after one that did (Issue #2199). */
  get repaintNudgeSkipReason(): string | null {
    return this._repaintNudgeSkip;
  }

  /**
   * The gate read a composer on this session's screen mirror (a clean or a typed-text verdict),
   * so the mirror is no longer the composer-less replay rebuild a nudge exists to fix: spend the
   * arm (Issue #2199). Called by the gate's classify binding; a no-op unless armed. A screen the
   * gate names as a dialog or first-run screen is not a composer and does not spend it. After both
   * nudges have run it marks the composer as read again: for a session process that reports no
   * gaps, only a composer read re-opens the way to two more (Issue #2234), never a failed nudge.
   */
  noteComposerShown(): void {
    if (this._repaintNudge === 'armed' || this._repaintNudge === 'asked-once' || this._repaintNudge === 'nudged') {
      this._repaintNudge = 'composer-shown';
      // The asks so far were for a screen the gate has now read whole: a later hold's LIVENESS
      // line must not say Tower asked about it.
      this._repaintNudgesRun = 0;
    }
  }

  /**
   * Ask the app to redraw its whole screen by changing the terminal's size by one row and
   * changing it back (Issue #2164). Runs at most twice per arming (Issue #2234: the second no
   * sooner than {@link RepaintNudgeTiming.retryAfterMs} after the first ended, since the first
   * one's answer can be cut on its way to Tower), and only while the gate has read no composer on
   * the mirror since it was armed ({@link RepaintNudgeCause}: an adoption, a GAP frame, or a
   * composer lost on a session process that reports no gaps); otherwise `'not-armed'`. Output
   * does not spend the arm (Issue #2199): an idle app that ticks a status line, a title or its
   * cursor writes bytes without ever redrawing its prompt row, and the mirror stays as
   * composer-less as the replay left it. The caller asks only for a hold on a screen the gate
   * could not verify, so a session that keeps streaming without a composer gets these two
   * nudges, not one per delivery pass.
   *
   * Why: after a Tower restart the gate mirror is rebuilt from the session process's replay,
   * which keeps at most 10,000 lines. A full-screen app that repaints in place joins its rows
   * with CRLF, so 10,000 lines is a few hundred frames, and a row it has not redrawn within
   * them (its prompt, while a reply streams above it) is not in the replay at all. An idle app
   * never redraws on its own, so the mirror shows no prompt and its mail is held for good.
   *
   * Why a resize and not a signal: the kernel delivers SIGWINCH to the terminal's foreground
   * process group, so it reaches an agent that runs under a wrapper script, which a signal to
   * the PTY's own child does not; it reaches apps that redraw only when the size really
   * changed (Node's tty emits `resize` only then); and on Windows a pseudoconsole resize
   * needs no signal at all. Every session process ever shipped accepts RESIZE.
   *
   * The wiggle shrinks by one row; a terminal already at the one-row minimum grows by one row
   * instead. No wiggle at all for a process that has exited, including one waiting to be
   * restarted or whose relaunch is held: `'unavailable'`, and the relaunched app draws afresh
   * (live, so the gate reads its composer, which spends the arm).
   *
   * The restore waits for the app's redraw after the first resize to start and finish: an app
   * that reads the size only after both resizes have landed sees no change and draws nothing
   * (measured). If the app writes nothing within `firstOutputMs` the size is restored anyway.
   * The restore is a size change too, so its redraw is waited for the same way; the whole nudge
   * is capped at `maxMs`. The restore goes to the REQUESTED geometry, so a resize somebody else
   * asked for meanwhile is what the terminal ends at. A restore that cannot be sent is retried a
   * few times over seconds ({@link REPAINT_RESTORE_RETRY_MS}), each attempt logged, and a final
   * failure is a warning naming the terminal; it also stays outstanding for `attachShellper`'s
   * re-assert (Issue #1482). The result is then `'restore-failed'`. The arm is spent only once
   * the first resize has landed. No byte is written to the app's input. When nothing is changed,
   * {@link repaintNudgeSkipReason} says why (Issue #2199).
   */
  async nudgeRepaint(timing: RepaintNudgeTiming = REPAINT_NUDGE_TIMING): Promise<RepaintNudgeOutcome> {
    if (this._repaintNudgeInFlight) return this.skipNudge('not-armed', 'a nudge is already in progress');
    // Issue #2234: a session process older than #2234 drops output on its way here without a word,
    // so a composer the gate had read and no longer finds may be one it cut. The caller asks only
    // for a held message on such a screen. Two nudges for that loss; only the gate reading a
    // composer again returns the arm to `composer-shown`, so a nudge whose own answer is cut cannot
    // arm the next.
    if (this._repaintNudge === 'composer-shown' && this.shellperClient && !this.shellperClient.reportsGaps) {
      this.armRepaintNudge('composer-lost');
    }
    if (this._repaintNudge === 'asked-once') {
      const wait = this._repaintNudgeEndedAt + (timing.retryAfterMs ?? REPAINT_RETRY_AFTER_MS) - this.clock();
      if (wait > 0) {
        return this.skipNudge(
          'not-armed',
          `it was asked to redraw once and the gate still reads no composer; it is asked once more ${Math.ceil(wait / 1000)} s from now`,
        );
      }
    } else if (this._repaintNudge !== 'armed') {
      return this.skipNudge('not-armed', NUDGE_NOT_ARMED[this._repaintNudge]);
    }
    // Nothing is attempted, and the arm is kept for a later pass, while the process is not
    // running or the shrink cannot be sent (a socket blip): spending it here would leave the
    // session in #2164's state with no second chance, since the in-place reconnect never re-arms.
    if (this._relaunchHeld) return this.skipNudge('unavailable', 'its relaunch is held back');
    if (this._restartCancelFn !== null) return this.skipNudge('unavailable', 'its process exited and is waiting to be restarted');
    if (this.status !== 'running') return this.skipNudge('unavailable', 'its process has exited');
    const cols = this.cols;
    const rows = this.rows;
    const deadline = Date.now() + timing.maxMs;
    const left = (): number => Math.max(0, deadline - Date.now());
    const bytesBefore = this.bytesWritten;
    const shrunk = rows >= 2 ? rows - 1 : rows + 1;
    if (!this.applyGeometry(cols, shrunk)) {
      return this.skipNudge('unavailable', `the resize to ${cols}x${shrunk} could not be sent to its session process`);
    }
    // The size changed: this nudge is spent. The gate reading a composer meanwhile spends the rest.
    this._repaintNudge = this._repaintNudge === 'armed' ? 'asked-once' : 'nudged';
    this._repaintNudgesRun += 1;
    this._repaintNudgeSkip = null;
    try {
      return await this.restoreAfterWiggle(bytesBefore, timing, left);
    } finally {
      this._repaintNudgeEndedAt = this.clock();
    }
  }

  /**
   * Whether the screen mirror is a rebuild: Tower adopted the running session and filled it from
   * the replay, and no resize has made the app draw since (Issue #2210). A snapshot of it may be a
   * mix of old frames, so a window that opens on it is owed a redraw.
   */
  get screenRebuilt(): boolean {
    return this._screenRebuilt;
  }

  /** A seeded adoption can look occupied because its lower rule never made it into the replay. */
  get needsAdoptedRedraw(): boolean {
    return this._screenRebuilt && this.adoptedRedrawQuietUntil !== Number.NEGATIVE_INFINITY
      && this.shellperClient?.reportsGaps === true;
  }

  async requestAdoptedRedraw(): Promise<boolean | undefined> {
    if (!this.needsAdoptedRedraw) return undefined;
    // Leave the hold alone until the next drain instead of blocking the drainer behind typing.
    if (!this.adoptedRedrawSettled() || this.clock() < this.viewerRedrawAt + VIEWER_REDRAW_GAP_MS) return false;
    const outcome = await this.requestRedraw();
    if (!this._screenRebuilt && this._repaintNudgeCause === 'adopted') this.noteComposerShown();
    return outcome === 'drew';
  }

  noteDeliveredFromComposer(): void {
    if (!this.needsAdoptedRedraw) return;
    this.adoptedRedrawQuietUntil = Number.NEGATIVE_INFINITY;
    this.noteComposerShown();
  }

  private adoptedRedrawSettled(): boolean {
    return this.clock() >= Math.max(this.adoptedRedrawQuietUntil, this._lastInputAt + VIEWER_REDRAW_INPUT_PAUSE_MS);
  }

  /**
   * A window asks for the app's real picture (Issue #2210): the person pressed Refresh, or the
   * replay it opened on could not be one. Runs {@link redrawForViewer}, but never while a person is
   * typing, and not again within {@link VIEWER_REDRAW_GAP_MS}: it waits. Requests made meanwhile
   * get the same redraw.
   */
  requestRedraw(): Promise<ViewerRedrawOutcome> {
    this.viewerRedraw ??= this.redrawWhenAllowed().finally(() => { this.viewerRedraw = null; });
    return this.viewerRedraw;
  }

  private async redrawWhenAllowed(): Promise<ViewerRedrawOutcome> {
    for (;;) {
      // Like manual Refresh, this only sees input observed by this Tower. After adoption
      // the previous Tower's input clock is unavailable, so allow a full quiet window first.
      const allowedAt = Math.max(this._lastInputAt + VIEWER_REDRAW_INPUT_PAUSE_MS,
        this.viewerRedrawAt + VIEWER_REDRAW_GAP_MS, this.adoptedRedrawQuietUntil);
      const wait = allowedAt - this.clock();
      if (wait <= 0) break;
      await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref?.(); });
    }
    this.viewerRedrawAt = this.clock();
    return this.redrawForViewer();
  }

  /**
   * Ask the app to redraw its whole screen for a window whose picture may not be it: raw history
   * lines were replayed instead of a snapshot (Spec 2202, rule 9), the snapshot was of a rebuilt
   * screen, or the person pressed Refresh ({@link requestRedraw}). The same one-row wiggle as
   * {@link nudgeRepaint}, but not the render gate's: it neither needs nor spends that arm.
   *
   * An app that draws in place leaves whatever it does not draw over (Issue #2210): after a
   * narrowing, rows of its last frame that the terminal wrapped into more than it erases. So the
   * screen is cleared ({@link SessionScreen.clearSequence}), in the mirror and every window alike,
   * just before the app's first output after the shrink: erased, when the app redraws its whole
   * screen from the top, and otherwise pushed into the scrollback first, so the rows it does not
   * redraw are kept there. An app that answers nothing, or does not draw in place, keeps its screen. The bytes are worked out at
   * the size before the shrink and land one row shorter: the move to the bottom row stops at the
   * new bottom row, where the app's own cursor is too, and at most one more empty row goes up.
   */
  async redrawForViewer(timing: RepaintNudgeTiming = REPAINT_NUDGE_TIMING): Promise<ViewerRedrawOutcome> {
    if (this._gateScreen) await this._gateScreen.read();
    // A keystroke can arrive while the screen write queue is flushing.
    if (this.needsAdoptedRedraw && !this.adoptedRedrawSettled()) return 'unavailable';
    if (this._repaintNudgeInFlight) return 'in-flight';
    if (this.status !== 'running' || this._relaunchHeld || this._restartCancelFn !== null) return 'unavailable';
    const cols = this.cols;
    const rows = this.rows;
    const deadline = Date.now() + timing.maxMs;
    const left = (): number => Math.max(0, deadline - Date.now());
    const bytesBefore = this.bytesWritten;
    const clear = this._gateScreen?.clearSequence() ?? null;
    if (!this.applyGeometry(cols, rows >= 2 ? rows - 1 : rows + 1)) return 'unavailable';
    this.clearBeforeAnswer = clear;
    try {
      return await this.restoreAfterWiggle(bytesBefore, timing, left);
    } finally {
      this.endRedrawAnswer();
    }
  }

  /**
   * The second half of a wiggle, once its first resize has landed: wait for the app's redraw,
   * restore the requested size, wait for that redraw too (Issue #2164).
   */
  private async restoreAfterWiggle(
    bytesBefore: number,
    timing: RepaintNudgeTiming,
    left: () => number,
  ): Promise<'drew' | 'silent' | 'restore-failed'> {
    // Until the restore lands, the requested size is outstanding (#1482): a reconnect in the
    // meantime then re-asserts it rather than re-basing the request on the shrunken size.
    this.resizePending = true;
    this._repaintNudgeInFlight = true;
    try {
      // The app's answer to the first resize, then its end, so the restore is a second change the
      // app sees on its own rather than one folded into a redraw still in progress.
      let drew = await this.waitForOutputAfter(bytesBefore, Math.min(timing.firstOutputMs, left()));
      if (drew) await this.waitForQuiet(timing.quietMs, left());
      const bytesBeforeRestore = this.bytesWritten;
      if (!this.restoreRequestedGeometry()) {
        this._repaintNudgeInFlight = false;
        // The terminal stays at the wiggled size until a retry lands: windows draw at that.
        this.sizes.noteGeometry('restore-failed');
        this.retryRestore(0, timing.restoreRetryMs);
        return 'restore-failed';
      }
      // The restore is a real size change too: wait for that redraw and its end, or the screen
      // read next could be the shrunken frame re-wrapped to the restored size.
      if (await this.waitForOutputAfter(bytesBeforeRestore, Math.min(timing.firstOutputMs, left()))) {
        drew = true;
        await this.waitForQuiet(timing.quietMs, left());
      }
      return drew ? 'drew' : 'silent';
    } finally {
      this._repaintNudgeInFlight = false;
    }
  }

  /**
   * Give the terminal `cols` columns for a moment and wait for the app to draw at them (Spec 2320), so a
   * line too long for the window's own width can be read whole. The caller puts the size back with
   * {@link Widened.restore}, whatever happens. Windows are told nothing ({@link settledSize}); a size one
   * of them asks for meanwhile is applied at once and ends the temporary one ({@link Widened.stands}).
   * Null, with nothing changed, when the terminal is that wide already, another temporary size is in
   * place, its process is not running, or the resize could not be sent.
   */
  async widen(cols: number, timing: typeof WIDEN_TIMING = WIDEN_TIMING): Promise<Widened | null> {
    if (this._repaintNudgeInFlight || cols <= this.cols) return null;
    if (this.status !== 'running' || this._relaunchHeld || this._restartCancelFn !== null) return null;
    const deadline = Date.now() + timing.maxMs;
    const left = (): number => Math.max(0, deadline - Date.now());
    const bytesBefore = this.bytesWritten;
    if (!this.applyGeometry(cols, this.rows)) return null;
    // As for a nudge: until it is put back, the requested size is outstanding (#1482).
    this.resizePending = true;
    this._repaintNudgeInFlight = true;
    const resizes = this.committedResizes;
    let restored = false;
    const drew = await this.waitForOutputAfter(bytesBefore, Math.min(timing.firstOutputMs, left()));
    if (drew) await this.waitForQuiet(timing.quietMs, left());
    return {
      drew,
      stands: () => !restored && this.status === 'running' && this.committedResizes === resizes,
      restore: () => {
        if (restored) return;
        restored = true;
        const landed = this.restoreRequestedGeometry();
        this._repaintNudgeInFlight = false;
        if (landed) return;
        this.sizes.noteGeometry('restore-failed');
        this.retryRestore(0, REPAINT_RESTORE_RETRY_MS);
      },
    };
  }

  /** A {@link nudgeRepaint} that changed nothing, recording why (Issue #2199). */
  private skipNudge(outcome: 'not-armed' | 'unavailable', reason: string): RepaintNudgeOutcome {
    this._repaintNudgeSkip = reason;
    return outcome;
  }

  /**
   * Bring the applied geometry back to the requested one after a repaint nudge. True when they
   * already match (nothing to do, or a resize landed meanwhile) or the resize landed.
   */
  private restoreRequestedGeometry(): boolean {
    if (this.cols === this.requestedCols && this.rows === this.requestedRows) {
      this.resizePending = false;
      return true;
    }
    const restored = this.applyGeometry(this.requestedCols, this.requestedRows);
    this.resizePending = !restored;
    return restored;
  }

  /** Retry a failed restore of a temporary size on the given delays, logging each attempt (Issue #2164). */
  private retryRestore(attempt: number, delaysMs: readonly number[]): void {
    const wanted = `${this.requestedCols}x${this.requestedRows}`;
    if (attempt >= delaysMs.length) {
      console.warn(
        `[pty-session ${this.id}] repaint nudge: terminal is running at ${this.cols}x${this.rows}, not ` +
          `${wanted}; the restore failed ${delaysMs.length + 1} times and is re-applied at the next attach or resize`,
      );
      return;
    }
    console.log(`[pty-session ${this.id}] repaint nudge: restore to ${wanted} failed; retry ${attempt + 1} of ${delaysMs.length} in ${delaysMs[attempt]}ms`);
    const timer = setTimeout(() => {
      // A session that has ended for good (not waiting to be restarted) has no size to restore.
      if (this.status !== 'running' && this._restartCancelFn === null && !this._relaunchHeld) {
        console.log(`[pty-session ${this.id}] repaint nudge: session ended; restore to ${wanted} dropped`);
        return;
      }
      if (this.restoreRequestedGeometry()) {
        console.log(`[pty-session ${this.id}] repaint nudge: restored ${this.cols}x${this.rows} on retry ${attempt + 1}`);
        this.sizes.noteGeometry('reapplied');
        return;
      }
      this.retryRestore(attempt + 1, delaysMs);
    }, delaysMs[attempt]);
    timer.unref?.();
  }

  /** Resolve true at the first output byte past `bytesBefore`, false on timeout or exit. */
  private waitForOutputAfter(bytesBefore: number, timeoutMs: number): Promise<boolean> {
    if (this.bytesWritten > bytesBefore) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (drew: boolean): void => {
        clearTimeout(timer);
        this.off('data', onData);
        this.off('exit', onExit);
        resolve(drew);
      };
      const onData = (): void => finish(true);
      const onExit = (): void => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      this.on('data', onData);
      this.on('exit', onExit);
    });
  }

  /** Resolve once no output has arrived for `quietMs`, or after `maxMs`, or on exit. */
  private waitForQuiet(quietMs: number, maxMs: number): Promise<void> {
    return new Promise((resolve) => {
      let quiet = setTimeout(() => finish(), quietMs);
      const deadline = setTimeout(() => finish(), maxMs);
      quiet.unref?.();
      deadline.unref?.();
      const onData = (): void => {
        clearTimeout(quiet);
        quiet = setTimeout(() => finish(), quietMs);
        quiet.unref?.();
      };
      const finish = (): void => {
        clearTimeout(quiet);
        clearTimeout(deadline);
        this.off('data', onData);
        this.off('exit', finish);
        resolve();
      };
      this.on('data', onData);
      this.on('exit', finish);
    });
  }

  /**
   * Kill the PTY process or send signal to shellper. Resolves once the teardown has signalled:
   * it reads the process table first (#1813), so a caller about to exit must await it.
   */
  kill(): Promise<void> {
    if (this._shellperBacked) {
      if (this.shellperClient && this.status === 'running') {
        this.shellperClient.signal(15); // SIGTERM
      }
      this.cleanupShellper();
      return Promise.resolve();
    }
    let teardown = Promise.resolve();
    if (this.pty && this.status === 'running') {
      // Kill the whole session tree to prevent orphans (SIGTERM, then SIGKILL
      // after 5s on POSIX; a snapshot-backed tree kill on Windows).
      teardown = killSessionTree(this.pty.pid, { escalateAfterMs: 5000 }).then(
        () => {},
        () => {
          // Teardown incomplete; the orphan sweep is the backstop
        },
      );
    }
    this.cleanup();
    return teardown;
  }

  /**
   * Register a live client for output broadcast without producing any replay.
   * The replay-payload decision (snapshot vs raw lines) belongs to the attach
   * path (PIR #1354); this is the shared registration step every variant uses.
   */
  addClient(client: { send: (data: Buffer | string) => void }): void {
    this.clients.add(client);
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  /** Attach a WebSocket client. Returns ring buffer contents for replay. */
  attach(client: { send: (data: Buffer | string) => void }): string[] {
    this.addClient(client);
    return this.ringBuffer.getAll();
  }

  /** Attach with resume from a specific sequence number. */
  attachResume(client: { send: (data: Buffer | string) => void }, sinceSeq: number): string[] {
    this.addClient(client);
    return this.ringBuffer.getSince(sinceSeq);
  }

  /**
   * Which buffer the session's emulated screen is in: 'alternate' means a
   * full-screen TUI, the case whose reconnect is unservable from the line ring
   * (a caught-up client's delta resume returns [] — `ring-buffer.ts` getSince)
   * and so must be served the snapshot. Null before the first output byte and
   * after teardown.
   */
  get screenBufferType(): 'normal' | 'alternate' | null {
    if (!this._gateScreen) return null;
    return this._gateScreen.bufferType;
  }

  /**
   * Produce the O(screen) viewer-attach replay payload from the session's mirror
   * (PIR #1354): the serialized current screen plus bounded scrollback, replacing
   * the raw ring-tail replay whose truncation the client-side resize nudge papered
   * over. Does NOT attach the client — the caller must, and the split is what makes
   * the byte partition airtight:
   *
   * The flush loop samples `ringBuffer.bytesWritten` (the same monotone token the
   * render gate uses), flushes the mirror's parser, and re-checks; an unchanged token
   * proves every byte ever fed is parsed into the grid. Serialization then happens
   * synchronously, and the caller's continuation (token re-check + `addClient` +
   * replay send) runs in a microtask — PTY output only arrives via I/O macrotasks, so
   * nothing can interleave before the client is attached. Every output byte is
   * therefore either in the snapshot or broadcast live to the attached client:
   * no gap, no duplication.
   *
   * Failure never degrades availability: callers fall back to the raw-ring replay
   * (today's behavior, nudge-recovered), logging the `reason`.
   */
  async replaySnapshot(): Promise<ReplaySnapshotResult> {
    const screen = this._gateScreen;
    if (!screen) {
      // Lazily created on the first output byte, so no mirror simply means a
      // session that has never produced output (or was torn down) — benign.
      return { ok: false, reason: 'no-mirror' };
    }
    for (let attempt = 0; attempt < REPLAY_FLUSH_ATTEMPTS; attempt++) {
      const token = this.ringBuffer.bytesWritten;
      await screen.read();
      if (this._gateScreen !== screen) {
        // Torn down mid-flush; the freed term has no coherent frame.
        return { ok: false, reason: 'no-mirror' };
      }
      if (this.ringBuffer.bytesWritten !== token) continue;
      let data: string;
      try {
        data = screen.serialize();
      } catch (error) {
        return { ok: false, reason: 'serialize-error', error };
      }
      if (!data) {
        // A live mirror exists only for sessions that produced output, so an
        // empty serialization is the desync canary, not an idle session.
        return { ok: false, reason: 'empty-snapshot' };
      }
      return { ok: true, data, token };
    }
    return { ok: false, reason: 'flush-timeout' };
  }

  /** Detach a WebSocket client. Starts disconnect timer if no clients remain (non-shellper only). */
  detach(client: { send: (data: Buffer | string) => void }): void {
    this.clients.delete(client);
    // Shellper-backed sessions don't need a disconnect timer — the shellper
    // keeps the process alive independently of WebSocket connections.
    if (this._shellperBacked) return;
    if (this.clients.size === 0 && this.status === 'running') {
      this.disconnectTimer = setTimeout(() => {
        this.emit('timeout');
        this.kill();
      }, this.reconnectTimeoutMs);
    }
  }

  /** Working directory of the PTY session. */
  get cwd(): string {
    return this.config.cwd;
  }

  /**
   * The identity the attached shellper reported for its CURRENT PTY, or null
   * when there is none to be had — no shellper attached (a local node-pty
   * session), an older shellper that omits the WELCOME fields, or a payload that
   * failed validation (PIR #1475).
   *
   * Read THROUGH to the live client on every access rather than snapshotted at
   * `attachShellper`. An ordinary SPAWN relaunch (the #1149 crash-loop fallback,
   * the #1264 clean-exit rerun) replaces the PTY without a socket reconnect, so
   * `attachShellper` never runs again — a snapshot would freeze at the
   * pre-relaunch identity for the rest of the session. `detachShellper` nulls
   * `shellperClient`, so falling back is automatic with no extra state.
   *
   * Command and args are resolved as ONE unit: with no usable command there is
   * no usable identity, and `config` supplies both. That keeps the atomicity the
   * client's validation establishes, and lets a legitimately empty argv stay `[]`
   * instead of silently falling back to the config's args.
   */
  private get hydratedIdentity(): { command: string; args: string[] } | null {
    // Falsy, not `!= null`: interface members are optional, so a test double or
    // an unhydrated client yields `undefined`, and a rejected payload yields
    // `null`. Empty string means "unknown" everywhere in this codebase.
    const command = this.shellperClient?.welcomeCommand;
    if (!command) return null;
    return { command, args: this.shellperClient?.welcomeArgs ?? [] };
  }

  /**
   * Launch command of this session's process (Spec 1313 — render-gate identity seam).
   *
   * The render-gate's `resolveProfile` needs an authoritative source to map a
   * session to its classifier profile (claude/codex/agy/unknown). Precedence
   * (PIR #1475): the shellper's own WELCOME report — what actually got spawned —
   * then the launch command Tower recorded in `config` (restored from
   * `terminal_sessions.command` on reconnect, with the Spec 1313 legacy
   * self-heal behind it). Exposed as read-only getters so the gate never guesses
   * app identity from the label alone.
   */
  get command(): string {
    return this.hydratedIdentity?.command ?? this.config.command;
  }

  /** Launch arguments of this session's process (Spec 1313 — paired with `command`). */
  get launchArgs(): string[] {
    return this.hydratedIdentity?.args ?? this.config.args;
  }

  /**
   * Which source {@link PtySession.command} is currently answering from
   * (PIR #1475) — `'welcome'` when the shellper stated its own identity,
   * `'config'` when we fell back to the recorded launch command. Exists so the
   * fallback is observable in logs and tests rather than inferred.
   */
  get identitySource(): 'welcome' | 'config' {
    return this.hydratedIdentity ? 'welcome' : 'config';
  }

  get status(): 'running' | 'exited' {
    return this.exitCode === undefined ? 'running' : 'exited';
  }

  get pid(): number {
    if (this._shellperBacked) return this.shellperPid;
    return this.pty?.pid ?? -1;
  }

  get info(): PtySessionInfo {
    return {
      id: this.id,
      pid: this.pid,
      cols: this.cols,
      rows: this.rows,
      label: this.label,
      status: this.status,
      createdAt: this.createdAt,
      exitCode: this.exitCode,
      persistent: this._shellperBacked,
      lastDataAt: this._lastDataAt,
      writable: this.writable,
      resizeCount: this.committedResizes,
    };
  }

  get clientCount(): number {
    return this.clients.size;
  }

  /** Bytes held in the ring buffer's incomplete-line partial (observability, #1047). */
  get partialBytes(): number {
    return this.ringBuffer.partialBytes;
  }

  /**
   * The persistent gate mirror (Spec 1313 render-gate round 2), or null before this session's
   * first output byte (and after teardown). The mailbox delivery gate reads its CURRENT
   * viewport to classify the composer, instead of re-rendering the (capped, tear-prone) ring.
   * A null mirror means the session has produced no output yet → not a verified-empty prompt →
   * the gate holds, exactly as an empty replay always did.
   */
  get gateScreen(): SessionScreen | null {
    return this._gateScreen;
  }

  /**
   * Cumulative output bytes ever fed to this session (Spec 1313 render-gate round 2) — the
   * gate's MONOTONE change token. Sourced from the ring buffer's `bytesWritten`, which the
   * mirror is fed in lockstep with, so an unchanged value proves the mirror's screen has not
   * moved. Monotone (never falls on a partial trim), unlike the retired `partialBytes` token.
   */
  get bytesWritten(): number {
    return this.ringBuffer.bytesWritten;
  }

  /**
   * One `AF_LOG_INPUT_SIGNAL` trace line. See {@link LOG_INPUT_SIGNAL}.
   *
   * `survived=<NOTHING>` is the line to look for with hands off the keyboard: it means the
   * chunk was entirely terminal replies and moved no input signal. A line with a non-empty
   * `survived` while nobody is typing names the exact bytes the filter failed to recognise —
   * which is the whole finding, so they are printed escaped rather than summarised.
   *
   * SENSITIVE: that same fidelity means a `survived` run is the operator's literal keystrokes.
   * The diagnostic is only useful if it prints the bytes exactly, so there is no redaction to
   * add here without destroying it — the control is the flag, which is off by default. See
   * {@link LOG_INPUT_SIGNAL}.
   */
  private logInputSignal(raw: string, survived: string): void {
    const stripped = terminalReplyMatches(raw);
    console.log(
      `[input-signal ${this.id.slice(0, 8)}] raw="${escapeBytes(raw)}" ` +
        `stripped=${stripped.length === 0 ? '<none>' : stripped.map((r) => `"${escapeBytes(r)}"`).join(' ')} ` +
        `survived=${survived === '' ? '<NOTHING>' : `"${escapeBytes(survived)}"`} ` +
        `inputSeq=${this._inputSeq}→${this._inputSeq + survived.length}`,
    );
  }

  /**
   * The gate's MONOTONE input-change counter (Issue #1473) — the input-side twin of
   * {@link bytesWritten}.
   *
   * *A change counter, not a total.* It exists to DIFFER between two samples, never to be
   * read as a byte count: it advances by the recorded chunk's `.length`, which is UTF-16 code
   * units, so an emoji moves it by two and a stripped reply by nothing. Naming it `inputBytes`
   * would have been a lie.
   *
   * The delivery path folds it into the gate's change token, which is what makes a keystroke
   * landing during the async classify invalidate the clean verdict instead of being written
   * over — and, just as importantly, what keeps a memoized CLEAN verdict from being reused
   * across one.
   *
   * NEVER RESET. Not on `spawn()`, not on {@link attachShellper}: those replace the PTY while
   * KEEPING this `PtySession` object, and the gate's verdict memo is keyed on object identity
   * plus the token — so a counter that fell back to 0 could reproduce an earlier token value
   * on the same object and alias a stale verdict. (`attachShellper` does hydrate
   * `_lastDataAt` from the shellper's tracker; the input signals get no such hydration, and
   * must not.)
   */
  get inputSeq(): number {
    return this._inputSeq;
  }

  /**
   * Record that a user sent input to this session.
   *
   * `chunk` is the HUMAN residue of the write — replies already stripped by
   * {@link stripTerminalReplies} — and is what advances {@link inputSeq}. Called with no
   * argument (Spec 403's original typing-awareness contract) it still moves
   * {@link lastInputAt}, so an existing caller keeps working; it just contributes no change
   * to the counter, since there is no chunk to measure.
   */
  recordUserInput(chunk = ''): void {
    this._lastInputAt = this.clock();
    this._inputSeq += chunk.length;
    this._gateScreen?.noteInput();
  }

  /**
   * Handle one chunk of user keyboard input from a live terminal client: record it for
   * typing-awareness (Spec 403), track composing/submit state (Bugfix #450 — Enter
   * submits any draft), then write it to the PTY. This is the single chokepoint every
   * live terminal input path routes through — the Tower WS handler and the standalone
   * pty-manager server — so submit detection (and thus the Spec 1313 Phase 5 `'submit'`
   * fast-delivery trigger emitted by {@link stopComposing}) can never diverge between
   * clients. Automated mailbox delivery calls {@link write} directly and so, correctly,
   * never trips a submit signal.
   *
   * The input RECORDING moved down into {@link write} (Issue #1473), so it covers every
   * writer rather than only this one — the raw `POST /api/terminals/:id/write` route and the
   * operator `^C`/ESC bypasses are counted for free, and a future input path is counted by
   * default. What stays here is what only a live client can tell us: whether the chunk ends a
   * draft. Composing state is tracked on the RAW chunk deliberately — a reply already called
   * `startComposing()` before this change, `stopComposing` drives the `'submit'` delivery
   * trigger, and perturbing a delivery trigger inside a delivery-safety fix is not a trade
   * worth making for a getter with no production consumer.
   *
   * The owner's-time count (Spec 2093 R4) is taken here, not in {@link write}: only a live client
   * reaches this method, while `write()` also serves the raw write route and the operator bypasses.
   * The same reply filter applies, so a chunk of terminal replies alone is not counted.
   */
  handleUserInput(data: string): void {
    if (data.includes('\r') || data.includes('\n')) {
      this.stopComposing();
    } else {
      this.startComposing();
    }
    if (this.config.onLiveInput && stripTerminalReplies(data)) this.config.onLiveInput();
    this.write(data);
  }

  /**
   * A line from the conversation view was typed into this terminal, its Enter included (Spec 2141,
   * R8.6). Its bytes went through {@link write}, which moved the input signal as typing does; this is
   * the rest of what {@link handleUserInput} does for a person's Enter: the owner's-time count and the
   * end of composing, which fires the `'submit'` trigger. It writes nothing. Called once per line,
   * after the line's hold of the submit lock has ended.
   */
  lineTyped(): void {
    this.config.onLiveInput?.();
    this.stopComposing();
  }

  /** Whether the user has been idle (no input) for at least thresholdMs. */
  isUserIdle(thresholdMs: number): boolean {
    return this.clock() - this._lastInputAt >= thresholdMs;
  }

  /**
   * Timestamp (epoch ms) of the last user input, or 0 if none.
   *
   * Beyond Spec 403's typing-awareness, this is now the delivery gate's INPUT-SETTLE signal
   * (Issue #1473). A change counter can only catch input that arrives AFTER the gate sampled
   * it; input that landed just BEFORE the sample and has not been echoed yet moves no counter
   * — both samples agree, correctly — and the classifier reads a genuinely empty composer.
   * Only a clock can see that, so the delivery path requires a quiet interval here before it
   * writes. `0` for a session that has never received input, which reads as settled from
   * birth.
   */
  get lastInputAt(): number {
    return this._lastInputAt;
  }

  /**
   * When (on the session's clock, as {@link lastInputAt}) a resize that changed the size last reached
   * the process, or 0 if none has (Spec 2414, R4.4). Every committed resize takes `applyGeometry`: a
   * viewer's, the re-assertion on attach, and each half of a repaint nudge or a viewer's redraw. A
   * dropped resize, or one to the size the process already has, sends the app no signal and sets
   * nothing. The conversation view reads Codex's box only once Codex has drawn after it, with no input
   * given before (`SessionScreen.drawnSinceResize`), or its quiet has passed.
   */
  get lastResizeAt(): number {
    return this._lastResizeAt;
  }

  /** Timestamp (epoch ms) of the last PTY output data. Initialized to creation time. */
  get lastDataAt(): number {
    return this._lastDataAt;
  }

  /** Mark the user as composing input (has typed but not pressed Enter). */
  startComposing(): void {
    this._composing = true;
  }

  /** Mark the user as done composing (pressed Enter to submit). */
  stopComposing(): void {
    this._composing = false;
    // Spec 1313 Phase 5: the submit may have cleared a draft, exposing a clean
    // prompt — announce it so held mail can drain now, not at the next backstop tick.
    terminalDeliverySignals.emit('submit', this.id);
  }

  /** Whether the user is currently composing input (typed but not yet submitted). */
  get composing(): boolean {
    return this._composing;
  }

  private cleanup(): void {
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (this._quiescenceTimer) {
      clearTimeout(this._quiescenceTimer);
      this._quiescenceTimer = null;
    }
    // Release all WebSocket clients
    this.clients.clear();
    // Release ring buffer memory
    this.ringBuffer.clear();
    // Release the gate mirror's headless Terminal (Spec 1313).
    this._gateScreen?.dispose();
    this._gateScreen = null;
    // Spec 2202: an `afx attach` hold on this session no longer lapses later.
    this.sizes.dispose();
    // Close disk log handle
    if (this.logFd !== null) {
      try { fs.closeSync(this.logFd); } catch { /* ignore */ }
      this.logFd = null;
    }
  }
}
