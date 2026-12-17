/**
 * The Machine Manager's session (Spec 2041): the one agent of a machine, in machine scope.
 *
 * Tower starts one Machine Manager when it starts, in its home `<agent-farm dir>/site-manager/`,
 * with the command and harness from the machine config only. It persists its terminal
 * session in machine scope (a `terminal_sessions` row with a NULL workspace, type
 * `machine-manager`) and its resumable conversation id in the one-row `machine_manager` table. The
 * shellper restarts its harness when it exits, with the architects' crash-loop guard; on a
 * Tower restart the startup reconcile hands its row here and it is reconnected to the same
 * live process, before the #341 orphan sweep.
 *
 * Its live terminal handle is held here, never in `workspaceTerminals`, whose keys are listed
 * as workspaces. Nothing here registers a workspace.
 *
 * Its state is the shared `MachineManagerState` contract: `starting` from each launch until its
 * ready prompt is seen, `running` once it is (or at once, for a harness whose screen cannot be
 * read), `not-ready` when no ready prompt appeared within the grace period, `stopped`, `off` and
 * `failed`. A person starts, stops and restarts it through {@link machineManagerAction}; those and
 * Tower's own start run one at a time, so there is never more than one Machine Manager.
 *
 * Spec 2245: every launch carries the harness's lifecycle reporter, which names it
 * `machine-manager`. Its reports go to the machine-scope store (`agent-state/machine-scope.ts`),
 * whose runs this module begins and ends: a run begins before each launch's process can report
 * (a spawn, a reconnect, a relaunch of its harness) and ends when it stops or ends.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadMachineConfig } from '../../lib/config.js';
import { isUnderTestRunner } from '../../lib/test-env.js';
import { isWindows } from '../../lib/platform.js';
import { findOnHostPath } from '../../lib/host-executable.js';
import { sanitizeAgentEnv, withTowerPort } from '../../lib/agent-env.js';
import { getGlobalDb } from '../db/index.js';
import { getMachineManagerRecord, setMachineManagerRecord } from '../state.js';
import { resolveMachineManagerShell, type MachineManagerShell } from '../utils/config.js';
import { findMachineManagerRolePath } from '../utils/roles.js';
import { copySkills, SKILL_PROVIDERS } from '../../lib/scaffold.js';
import { getSkeletonDir } from '../../lib/skeleton.js';
import { skillRelDir } from '../../lib/skill-refresh.js';
import { MACHINE_MANAGER_ENV, MACHINE_MANAGER_ENV_VALUE } from '../utils/machine-manager-identity.js';
import { machineManagerHome } from '../utils/machine-manager-home.js';
import { defaultSessionOptions } from '../../terminal/index.js';
import {
  isIdentityRefused,
  isShellperPidReused,
  type CrashLoopFallback,
  type CrashRelaunch,
  type FreshLaunch,
  type ReconnectRestartOptions,
  type SessionManager,
} from '../../terminal/session-manager.js';
import type { PtySession } from '../../terminal/pty-session.js';
import {
  MACHINE_MANAGER_NOT_READY_EVENT,
  type MachineManagerAction,
  type MachineManagerActionResponse,
  type MachineManagerState,
  type MachineManagerStateName,
} from '@cluesmith/codev-types';
import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import { firstRunScreenOfDetail, firstRunScreenWords, type FirstRunScreen } from '@cluesmith/codev-sdk/hold-verdict';
import type { GateProfile } from './render-gate.js';
import { resolveProfile } from './gate-profiles.js';
import { classifyAgentScreen, resolveProfileForSession } from './mailbox-wiring.js';
import { warnIfMailWillBeHeld, type SessionAgent } from './agent-profile.js';
import {
  classifyArchitectSessionHolder,
  listProcessEntries,
  reconcileArchitectSessionHolder,
  type ProcessEntry,
} from './architect-session-holder.js';
import { persistableCommand } from './tower-utils.js';
import {
  capRingSeed,
  deleteTerminalSession,
  getTerminalManager,
  processExists,
  rowReconnectAuth,
  rowShellperAuth,
  rowShellperSessionId,
  saveMachineManagerSession,
} from './tower-terminals.js';
import type { DbTerminalSession } from './tower-types.js';
import { setMachineManagerPresence } from './machine-manager-presence.js';
import { MACHINE_MANAGER_KEY, signInGate } from './sign-in-gate.js';
import { notSignedInWords, signInNotCheckedWords } from '../../lib/harness-checks.js';
import { harnessLaunchArgs } from '../utils/harness.js';
import { resolveLifecycleReporterInjection } from '../utils/lifecycle-reporter.js';
import { machineManagerAgentState } from './agent-state/machine-scope.js';
import { AGENT_LIFECYCLE_EVENT, type AgentLifecycleNotice } from './agent-state/store.js';

// ============================================================================
// Names and switches
// ============================================================================

/** The test switch: `off` keeps the Machine Manager off whatever the config says. */
export const MACHINE_MANAGER_SWITCH_ENV = 'CODEV_TOWER_MACHINE_MANAGER';
/** The test stub: replaces the Machine Manager's command, never its harness config. */
export const MACHINE_MANAGER_COMMAND_ENV = 'CODEV_TOWER_MACHINE_MANAGER_COMMAND';
/** The role file Tower writes into the Machine Manager's home on every launch. */
export const MACHINE_MANAGER_ROLE_FILE = '.machine-manager-role.md';
const MACHINE_MANAGER_LABEL = 'Machine Manager';
/** The architects' restart policy (`launchInstance`), so the crash-loop guard is theirs. */
const RESTART_DELAY_MS = 2000;
const MAX_RESTARTS = 50;
/**
 * #2252: how long a start that resumes the conversation waits for another process to let go of it,
 * and how often it looks. A restart's start can run while what its stop ended still holds it.
 */
export const CONVERSATION_HOLDER_WAIT_MS = 10_000;
const CONVERSATION_HOLDER_POLL_MS = 250;

// The home has its own module, so a CLI command can name it without loading Tower.
export { machineManagerHome };

// ============================================================================
// Settings
// ============================================================================

/** Whether this Tower runs a Machine Manager, and with what. */
export type MachineManagerSettings =
  | { enabled: false; reason: string }
  | { enabled: true; shell: MachineManagerShell };

/**
 * Read the Machine Manager's settings: the test switch, then the machine config's
 * `machineManager.enabled`, then its command and harness. Throws, naming the cause, on a
 * malformed config, a retired or unknown harness, or a test Tower that would start a real
 * harness.
 *
 * `startedByPerson`: a person's Start overrides `machineManager.enabled: false` for this Tower
 * session (the config is unchanged). It never overrides the test switch or the test-runner
 * guard, which keep a test Tower from ever starting a real harness.
 */
export function resolveMachineManagerSettings(
  env: NodeJS.ProcessEnv = process.env,
  loadConfig: typeof loadMachineConfig = loadMachineConfig,
  options: { startedByPerson?: boolean } = {},
): MachineManagerSettings {
  const testSwitch = env[MACHINE_MANAGER_SWITCH_ENV] ?? '';
  if (testSwitch === 'off') {
    return { enabled: false, reason: `turned off for this Tower (${MACHINE_MANAGER_SWITCH_ENV}=off)` };
  }
  if (testSwitch !== '') {
    throw new Error(`${MACHINE_MANAGER_SWITCH_ENV} must be "off" or unset, got ${JSON.stringify(testSwitch)}`);
  }
  const config = loadConfig();
  if (config.machineManager?.enabled === false && !options.startedByPerson) {
    return {
      enabled: false,
      reason: 'turned off in ~/.codev/config.json (machineManager.enabled: false); set it to true, or remove it, to start it with Tower',
    };
  }
  const commandOverride = env[MACHINE_MANAGER_COMMAND_ENV] || undefined;
  if (!commandOverride && isUnderTestRunner()) {
    throw new Error(
      `a Tower under a test runner never starts a real harness for the Machine Manager; ` +
      `set ${MACHINE_MANAGER_SWITCH_ENV}=off, or ${MACHINE_MANAGER_COMMAND_ENV} to a stub`,
    );
  }
  return { enabled: true, shell: resolveMachineManagerShell(config, commandOverride) };
}

// ============================================================================
// Status
// ============================================================================

/**
 * How long after a launch its ready prompt may take before it is *not ready*. The plan's figure,
 * confirmed by the cold starts measured in phase 4 (claude and codex in a fresh directory; see
 * the builder thread). A slow boot inside it raises nothing.
 */
export const MACHINE_MANAGER_READY_GRACE_MS = 45_000;
/** A test's grace period in ms, so a test need not wait out the real one. */
export const MACHINE_MANAGER_READY_GRACE_ENV = 'CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS';
/** How often its screen is read from a launch until it is ready, and once it is *not ready*. */
export const READY_SAMPLE_MS = 1_000;
export const NOT_READY_SAMPLE_MS = 5_000;

/** The remedy for a Machine Manager that is not ready, as `afx status` and `afx manager status` print it. */
export const MACHINE_MANAGER_ATTACH_COMMAND = 'afx manager attach';

/** The grace period in force: the test override when it is a whole number of ms, else the plan's. */
export function readinessGraceMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[MACHINE_MANAGER_READY_GRACE_ENV];
  if (raw === undefined || raw === '') return MACHINE_MANAGER_READY_GRACE_MS;
  const ms = Number(raw);
  if (!Number.isInteger(ms) || ms < 0) {
    throw new Error(`${MACHINE_MANAGER_READY_GRACE_ENV} must be a whole number of milliseconds, got ${JSON.stringify(raw)}`);
  }
  return ms;
}

/**
 * Why a Machine Manager is not ready: the text `afx status`, `afx manager status`, `afx machine`,
 * `GET /api/machine` and the notification carry. On a first-run screen the render gate recognized
 * (Spec 2104 F1), its words name the screen; on any other screen, today's wording.
 */
export function notReadyReason(graceMs: number, screen: FirstRunScreen | null = null): string {
  if (screen !== null) {
    return `${firstRunScreenWords(screen)}. Run \`${MACHINE_MANAGER_ATTACH_COMMAND}\` to answer it, ` +
      'or answer it in its pane on Tower\'s page';
  }
  return `it has not reached its ready prompt within ${Math.round(graceMs / 1000)} s of starting; ` +
    `its terminal is often showing the harness's folder-trust or sign-in prompt. ` +
    `Run \`${MACHINE_MANAGER_ATTACH_COMMAND}\` to answer it`;
}

/** Whether the render gate can read this harness's screen (it has a screen profile for it). */
function harnessHasScreenProfile(harness: string | null): boolean {
  return harness !== null && resolveProfile({ command: harness }) !== null;
}

// ============================================================================
// Readiness
// ============================================================================

/**
 * One reading of its screen by the render gate's classifier:
 * - `ready`: a clean, empty composer, its ready prompt;
 * - `not-ready`: a screen the classifier reads that is not a ready prompt: a folder-trust or
 *   sign-in dialog, a menu or text in the composer (no composer marker, or user text), or no
 *   output yet. `screen` names a harness first-run screen the render gate positively identified
 *   (Spec 2104 F1), null for any other;
 * - `unreadable`: a screen the classifier cannot read at all: it finds a composer but not where
 *   it ends (`no-region-end`, as on a harness whose status line has drifted from its profile,
 *   #1858), or the classifier failed. Nothing is guessed from it either way.
 */
export type ReadinessReading =
  | { kind: 'ready' }
  | { kind: 'not-ready'; screen: FirstRunScreen | null }
  | { kind: 'unreadable'; reason: string };

/** The reason a harness's readiness cannot be read, as `afx status` and `afx manager status` print it. */
export function unknownReadinessReason(why: string): string {
  return `readiness cannot be read for this harness: ${why}`;
}

/** Why the classifier gave no verdict on a screen it found a composer on. */
const NO_REGION_END_REASON =
  "the render gate's classifier finds its composer but not where the composer ends (no-region-end)";

/** Why there is no reading at all: the render gate has no screen profile for the harness. */
const NO_PROFILE_REASON = 'the render gate has no screen profile for it';

/** The Machine Manager, as the mailbox's profile resolution knows it: machine scope, its own harness setting. */
const MACHINE_MANAGER_AGENT: SessionAgent & { kind: 'machine-manager' } = { kind: 'machine-manager', scope: null, name: null };

export interface ReadinessWatchOptions {
  graceMs: number;
  /** Read the screen now. A throw counts as unreadable, with its message. */
  sample: () => Promise<ReadinessReading>;
  /** Called once, when the ready prompt is first seen; the watch then ends. */
  onReady: () => void;
  /**
   * Whenever the reading turns to a readable screen that is not a ready prompt (or from one such
   * screen to another): past the grace period, or at once for a first-run screen the render gate
   * named (Spec 2104 F1, #2047), which only a person answers, so waiting out the grace tells nobody
   * anything.
   */
  onNotReady: (screen: FirstRunScreen | null) => void;
  /** Past the grace period, whenever the reading turns to (or between reasons of) an unreadable screen. */
  onUnreadable: (reason: string) => void;
  sampleMs?: number;
  notReadySampleMs?: number;
}

export interface ReadinessWatch {
  cancel(): void;
}

/**
 * Watch a launch for its first ready prompt: read the screen at once and then every `sampleMs`
 * until it is ready. Past the grace period, report each change of reading (not ready, with the
 * first-run screen it names if any, or unreadable with its reason) and read every
 * `notReadySampleMs`, so it can still become ready. A named first-run screen ends the grace
 * period at once (Spec 2104 F1). Launch-scoped: it ends once ready, and a cancelled watch calls
 * nothing more.
 */
export function watchReadiness(opts: ReadinessWatchOptions): ReadinessWatch {
  const sampleMs = opts.sampleMs ?? READY_SAMPLE_MS;
  const notReadySampleMs = opts.notReadySampleMs ?? NOT_READY_SAMPLE_MS;
  const startedAt = Date.now();
  let cancelled = false;
  let pastGrace = false;
  /** The last reading reported past the grace period, to report changes only. */
  let reported: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = async (): Promise<void> => {
    timer = null;
    let reading: ReadinessReading;
    try {
      reading = await opts.sample();
    } catch (err) {
      reading = { kind: 'unreadable', reason: `the render gate's classifier failed: ${(err as Error).message}` };
    }
    if (cancelled) return;
    if (reading.kind === 'ready') {
      cancelled = true;
      opts.onReady();
      return;
    }
    if (!pastGrace && (Date.now() - startedAt >= opts.graceMs || (reading.kind === 'not-ready' && reading.screen !== null))) {
      pastGrace = true;
    }
    if (pastGrace) {
      const key = reading.kind === 'unreadable' ? `unreadable:${reading.reason}` : `not-ready:${reading.screen ?? ''}`;
      if (key !== reported) {
        reported = key;
        if (reading.kind === 'unreadable') opts.onUnreadable(reading.reason);
        else opts.onNotReady(reading.screen);
        if (cancelled) return;
      }
    }
    timer = setTimeout(() => { void tick(); }, pastGrace ? notReadySampleMs : sampleMs);
    timer.unref?.();
  };
  void tick();
  return {
    cancel(): void {
      cancelled = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * Read a session's screen with the render gate's own verdict on its screen mirror. Only a
 * clean, empty composer is a ready prompt; `no-region-end` is a screen the classifier cannot
 * read; anything else it reads (no composer marker, text in the composer, no output yet) is
 * not a ready prompt, naming the first-run screen the gate recognized (Spec 2104 F1), if any.
 */
export async function readScreenReadiness(session: PtySession, profile: GateProfile): Promise<ReadinessReading> {
  const verdict = await classifyAgentScreen(session, profile);
  if (verdict.clean) return { kind: 'ready' };
  if (verdict.detail === 'no-region-end') return { kind: 'unreadable', reason: NO_REGION_END_REASON };
  return { kind: 'not-ready', screen: firstRunScreenOfDetail(verdict.detail) };
}

// ============================================================================
// Module state
// ============================================================================

export interface MachineManagerDeps {
  log: (level: 'INFO' | 'ERROR' | 'WARN', msg: string) => void;
  /** Tower's port, set as `CODEV_TOWER_PORT` in its terminal. */
  towerPort?: number;
  shellperManager: SessionManager | null;
  /** Tower's agent-farm directory; its home is `site-manager/` under it. */
  agentFarmDir: string;
  /** Tower's notifications (its SSE broadcast), which the landing page shows. */
  notify?: (notification: { type: string; title: string; body: string }) => void;
  /** The start's wait for a held conversation ({@link CONVERSATION_HOLDER_WAIT_MS}); tests shorten it. */
  conversationHolderWait?: { boundMs: number; pollMs: number };
}

/** The live Machine Manager: its terminal, and the key its shellper session has in the SessionManager. */
interface LiveMachineManager {
  terminalId: string;
  sessionKey: string;
  harness: string | null;
  /** The render gate's profile for its screen; null when its readiness cannot be read. */
  profile: GateProfile | null;
  /** Its terminal, whose screen mirror readiness reads; null when none was found. */
  ptySession: PtySession | null;
  readiness: ReadinessWatch | null;
}

let _deps: MachineManagerDeps | null = null;
let _live: LiveMachineManager | null = null;
/**
 * #2252: Tower cannot tell which conversation the live Machine Manager is in (its reconnect found
 * several it could be). Cleared by a report, which names it, and by a relaunch or an end.
 */
let _conversationUndetermined = false;
let _status: MachineManagerState = initialStatus();
/**
 * Every start, stop, restart and reconnect runs after the one before it has finished, so two
 * at once (a person's Start racing Tower's own, two browser tabs) never make two Machine Managers.
 */
let _queue: Promise<unknown> = Promise.resolve();
/**
 * Every terminal that has been the Machine Manager's in this Tower. Listings leave these out for
 * as long as the terminal manager holds them: an exited terminal stays there a while after
 * `_live` clears, and a stop clears `_live` before its terminal is gone. Terminal ids are never
 * reused, so remembering them is safe.
 */
const _machineManagerTerminals = new Set<string>();

function initialStatus(): MachineManagerState {
  return {
    state: 'stopped',
    harness: null,
    reason: 'Tower has not started it yet',
    firstRunScreen: null,
    signInNotChecked: null,
    readinessKnown: false,
    address: MACHINE_MANAGER_ADDRESS,
    since: new Date().toISOString(),
    terminalId: null,
  };
}

/**
 * Spec 2104 S1: the words for a Machine Manager started without a sign-in check (its command names
 * no harness Codev knows), carried on every state of that launch; null otherwise.
 */
let _signInNotChecked: string | null = null;

/** Spec 2104 S1: where a person names the Machine Manager's harness, for the not-checked words. */
const MACHINE_MANAGER_HARNESS_SETTING = '`shell.machineManagerHarness` in ~/.codev/config.json';

/** Run `op` after every earlier control has finished; its own failure does not block the next. */
function serialise<T>(op: () => Promise<T>): Promise<T> {
  const run = _queue.then(op, op);
  _queue = run.catch(() => undefined);
  return run;
}

/**
 * The shellper manager relaunches a harness that exits (`session-restart` after a failing exit,
 * `session-fresh-restart` after a clean one). Each relaunch of the Machine Manager's harness is a
 * launch: it is watched for its ready prompt again, with its own grace period and notification.
 */
const RELAUNCH_EVENTS = ['session-restart', 'session-fresh-restart'] as const;

function onHarnessRelaunch(sessionKey: string): void {
  const live = _live;
  if (!live || live.sessionKey !== sessionKey) return;
  // Spec 2245: a relaunch is a new run of the Machine Manager, whatever its screen can tell. Both
  // relaunch events fire before the delayed respawn, so the run begins before the new child.
  machineManagerAgentState().beginRun(Date.now());
  // #2252: the relaunched harness runs the conversation its arguments name, which the record names.
  _conversationUndetermined = false;
  if (!live.ptySession || !live.profile) return;
  const ptySession = live.ptySession;
  _deps?.log('INFO', "The Machine Manager's harness is being relaunched; watching for its ready prompt again");
  // The terminal draws its own restart notice in the same exit dispatch, after this event, and
  // that bumps its last-output time. The baseline is taken once the dispatch has run, so only the
  // new harness's output counts; until then every reading is stale.
  const relaunch: Relaunch = { outputAfter: null };
  setImmediate(() => { relaunch.outputAfter = ptySession.lastDataAt; });
  watchLaunch(live, ptySession, live.profile, relaunch);
}

/**
 * #2252: the record follows the running conversation. Each report applied to the Machine Manager's
 * run names the session its harness is in now, which a `/clear`, an in-session resume or a harness
 * that re-executes itself changes without Tower launching anything. The record takes it, so a
 * restart or a crash relaunch resumes that conversation, and the view, which reads the record until
 * a report names one, shows it.
 *
 * Under #1149's `CODEV_SKIP_RESUME` the record names only what Tower launched, as before #2252: a
 * reconnect records a new conversation for the next run, and a report from the harness still in the
 * one skipped must not put that back for a crash relaunch to resume. The view still follows reports.
 */
function followReportedSession(notice: AgentLifecycleNotice): void {
  const deps = _deps;
  const live = _live;
  if (!deps || !live) return;
  _conversationUndetermined = false;
  if (process.env['CODEV_SKIP_RESUME'] === '1') return;
  try {
    const record = getMachineManagerRecord();
    if (record?.sessionId === notice.sessionId) return;
    setMachineManagerRecord({ sessionId: notice.sessionId, harness: record?.harness ?? live.harness });
  } catch (err) {
    deps.log('WARN', `Could not record the Machine Manager's conversation ${notice.sessionId.slice(0, 8)}…: ${(err as Error).message}`);
    return;
  }
  deps.log('INFO', `The Machine Manager is in conversation ${notice.sessionId.slice(0, 8)}… now; recorded`);
}

export function initMachineManager(deps: MachineManagerDeps): void {
  _deps = deps;
  for (const event of RELAUNCH_EVENTS) deps.shellperManager?.on(event, onHarnessRelaunch);
  machineManagerAgentState().store.on(AGENT_LIFECYCLE_EVENT, followReportedSession);
  // The mail path finds it through this, not by importing this module (Spec 2041, phase 5).
  setMachineManagerPresence({
    terminalId: getMachineManagerTerminalId,
    state: getMachineManagerStatus,
    conversationUndetermined: () => _conversationUndetermined,
  });
}

/** Forget the module state. The Machine Manager's shellper outlives Tower, as every agent's does. */
export function shutdownMachineManager(): void {
  _live?.readiness?.cancel();
  for (const event of RELAUNCH_EVENTS) _deps?.shellperManager?.off(event, onHarnessRelaunch);
  machineManagerAgentState().store.off(AGENT_LIFECYCLE_EVENT, followReportedSession);
  setMachineManagerPresence(null);
  machineManagerAgentState().endRun();
  _deps = null;
  _live = null;
  _conversationUndetermined = false;
  _queue = Promise.resolve();
  _machineManagerTerminals.clear();
  _status = initialStatus();
}

export function getMachineManagerStatus(): MachineManagerState {
  return { ..._status };
}

/** The Machine Manager's terminal id while it is live, else null. */
export function getMachineManagerTerminalId(): string | null {
  return _live?.terminalId ?? null;
}

/**
 * Whether `terminalId` is, or was, the Machine Manager's: listings that show workspace terminals
 * leave it out, live or exited.
 */
export function isMachineManagerTerminal(terminalId: string): boolean {
  return _machineManagerTerminals.has(terminalId);
}

/**
 * Enter a state. Each caller names the harness it is in this state with, so nothing carries
 * over from the state before. `readinessKnown`, unless the caller says (a screen the classifier
 * cannot read), is the live terminal's own (its screen profile) while there is one, else
 * whether the harness has a screen profile.
 */
function setState(
  state: MachineManagerStateName,
  details: { harness: string | null; reason?: string; readinessKnown?: boolean; firstRunScreen?: FirstRunScreen | null },
): void {
  _status = {
    state,
    harness: details.harness,
    reason: details.reason ?? null,
    firstRunScreen: details.firstRunScreen ?? null,
    signInNotChecked: _signInNotChecked,
    readinessKnown: details.readinessKnown ?? (_live ? _live.profile !== null : harnessHasScreenProfile(details.harness)),
    address: MACHINE_MANAGER_ADDRESS,
    since: new Date().toISOString(),
    terminalId: _live?.terminalId ?? null,
  };
  const suffix = details.reason ? `: ${details.reason}` : '';
  _deps?.log(state === 'failed' ? 'ERROR' : state === 'not-ready' ? 'WARN' : 'INFO', `Machine Manager ${state}${suffix}`);
}

/**
 * The Machine Manager is live on `ptySession`: hold it, and watch this launch for its ready
 * prompt. It is *starting* until the prompt is seen, then *running*. Past the grace period with
 * no ready prompt: on a screen the classifier reads, *not ready*, with one notification per
 * launch; on a screen it cannot read, *running* with `readinessKnown: false` and the
 * classifier's reason, and no notification. A harness the render gate has no screen profile
 * for is *running*, readiness not known, at once.
 */
function goLive(terminalId: string, sessionKey: string, harness: string | null, ptySession: PtySession | undefined): void {
  let profile: GateProfile | null = null;
  let profileFailure: string | null = null;
  try {
    profile = ptySession ? resolveProfileForSession(ptySession, MACHINE_MANAGER_AGENT) : null;
  } catch (err) {
    // Readiness is a report, never a reason to fail a live Machine Manager.
    profileFailure = `its screen profile could not be resolved: ${(err as Error).message}`;
  }
  const live: LiveMachineManager = { terminalId, sessionKey, harness, profile, ptySession: ptySession ?? null, readiness: null };
  _live = live;
  if (!ptySession || !profile) {
    // Issue #2083: its mail will be held too; say so, and what fixes it, where its state is read.
    const notice = profileFailure || !_deps ? null : warnIfMailWillBeHeld(_deps.log, ptySession, MACHINE_MANAGER_AGENT, 'the Machine Manager');
    const reason = unknownReadinessReason(profileFailure ?? NO_PROFILE_REASON);
    setState('running', { harness, reason: notice ? `${reason}. ${notice}` : reason });
    return;
  }
  watchLaunch(live, ptySession, profile, null);
}

/** A relaunch's output baseline: null until it is taken. */
interface Relaunch { outputAfter: number | null }

/**
 * Watch one launch of the live Machine Manager's harness for its ready prompt: *starting* until it
 * appears, *not ready* past the grace period (one notification for this launch), *unknown*
 * when the screen cannot be read. For a relaunch, readings count only once the terminal has
 * drawn after its baseline, so the screen the exited harness left behind is never read as the
 * new launch's.
 */
function watchLaunch(live: LiveMachineManager, ptySession: PtySession, profile: GateProfile, relaunch: Relaunch | null): void {
  const { harness } = live;
  live.readiness?.cancel();
  live.readiness = null;
  setState('starting', { harness });
  let graceMs = MACHINE_MANAGER_READY_GRACE_MS;
  try {
    graceMs = readinessGraceMs();
  } catch (err) {
    _deps?.log('WARN', `${(err as Error).message}; using ${MACHINE_MANAGER_READY_GRACE_MS} ms`);
  }
  let notified = false;
  const watch = watchReadiness({
    graceMs,
    sample: async () => (relaunch && (relaunch.outputAfter === null || ptySession.lastDataAt <= relaunch.outputAfter)
      ? { kind: 'not-ready', screen: null }
      : readScreenReadiness(ptySession, profile)),
    onReady: () => {
      if (_live !== live || live.readiness !== watch) return;
      live.readiness = null;
      setState('running', { harness });
    },
    onNotReady: (screen) => {
      if (_live !== live || live.readiness !== watch) return;
      const reason = notReadyReason(graceMs, screen);
      setState('not-ready', { harness, reason, firstRunScreen: screen });
      if (notified) return;
      notified = true;
      _deps?.notify?.({ type: MACHINE_MANAGER_NOT_READY_EVENT, title: 'Machine Manager not ready', body: reason });
    },
    onUnreadable: (why) => {
      if (_live !== live || live.readiness !== watch) return;
      setState('running', { harness, reason: unknownReadinessReason(why), readinessKnown: false });
    },
  });
  live.readiness = watch;
}

/** Stop watching the live Machine Manager and forget it, leaving its terminal and shellper alone. */
function dropLive(): LiveMachineManager | null {
  const live = _live;
  live?.readiness?.cancel();
  _live = null;
  _conversationUndetermined = false;
  if (live) machineManagerAgentState().endRun();
  return live;
}

// ============================================================================
// Launch arguments
// ============================================================================

type Log = MachineManagerDeps['log'];

/** The environment of the Machine Manager's terminal: its identity, never an architect's. */
export function machineManagerEnv(baseEnv: NodeJS.ProcessEnv, towerPort: number | undefined): Record<string, string> {
  const env = sanitizeAgentEnv(baseEnv);
  delete env.CODEV_ARCHITECT_NAME;
  env[MACHINE_MANAGER_ENV] = MACHINE_MANAGER_ENV_VALUE;
  return withTowerPort(env, towerPort);
}

/** Create the home if it is missing, and return it. */
export function ensureMachineManagerHome(agentFarmDir: string): string {
  const home = machineManagerHome(agentFarmDir);
  fs.mkdirSync(home, { recursive: true });
  return home;
}

/**
 * Write the role into the home, and return how the harness injects it. Throws when the role
 * cannot be found, which only a broken install can give.
 */
export function writeMachineManagerRole(home: string, opts: { homeDir?: string; skeletonDir?: string } = {}): { content: string; file: string } {
  const found = findMachineManagerRolePath(opts);
  if (!found) {
    throw new Error('the Machine Manager role (roles/machine-manager.md) was not found in ~/.codev/roles/ or the installed package');
  }
  const content = fs.readFileSync(found.path, 'utf-8');
  const file = path.join(home, MACHINE_MANAGER_ROLE_FILE);
  fs.writeFileSync(file, content);
  return { content, file };
}

/** The package's skills the Machine Manager is given: the commands it runs (Spec 2041, owner's request 2 Dec). */
export const MACHINE_MANAGER_SKILLS = ['afx', 'codev'] as const;

/**
 * Put the package's `afx` and `codev` skills into the home, for each provider codev init installs
 * (`.claude/skills/`, `.codex/skills/`), by codev init's own copier. The home is Codev's own
 * directory, so Tower owns these copies and refreshes them on every launch, as it does the role.
 * Throws when the package lacks one, which only a broken install can give, and then copies none.
 * Returns the home-relative directories copied.
 */
export function writeMachineManagerSkills(home: string, opts: { skeletonDir?: string } = {}): string[] {
  const skeletonDir = opts.skeletonDir ?? getSkeletonDir();
  for (const provider of SKILL_PROVIDERS) {
    for (const name of MACHINE_MANAGER_SKILLS) {
      const rel = skillRelDir(provider, name);
      if (!fs.existsSync(path.join(skeletonDir, rel, 'SKILL.md'))) {
        throw new Error(`the Machine Manager's ${name} skill (${rel}/SKILL.md) was not found in the installed package`);
      }
    }
  }
  return copySkills(home, skeletonDir, { names: MACHINE_MANAGER_SKILLS }).copied;
}

/**
 * Ready the home for a launch: the role, and the skills beside it. Both spawn paths (a fresh
 * start and a reconnect's restart) call this, so every launch refreshes both.
 */
export function prepareMachineManagerHome(home: string, opts: { homeDir?: string; skeletonDir?: string } = {}): { content: string; file: string } {
  const role = writeMachineManagerRole(home, opts);
  writeMachineManagerSkills(home, { skeletonDir: opts.skeletonDir });
  return role;
}

/**
 * The launch's arguments and environment with the role given to the harness. A harness that
 * reads its role from its working directory (OpenCode) gets its files written into the home,
 * which is Codev's own directory, and no role arguments; any other gets its role arguments.
 * A harness that can take the role neither way stops the launch with the Machine Manager's reason.
 */
function withRole(
  shell: MachineManagerShell,
  args: string[],
  role: { content: string; file: string },
  home: string,
): { args: string[]; env: Record<string, string> } {
  if (shell.harness.buildDirectoryRoleFiles) {
    writeHomeRoleFiles(home, shell.harness.buildDirectoryRoleFiles(path.basename(role.file)));
    const reporter = reporterLaunch(shell);
    return { args: [...args, ...reporter.args], env: reporter.env };
  }
  let injection: { args: string[]; env: Record<string, string> };
  try {
    injection = shell.harness.buildRoleInjection(role.content, role.file);
  } catch (err) {
    // The harness's own refusal is written for architects or builders; the reason the person
    // reads is the Machine Manager's, and the harness's stays on the error as its cause.
    throw new Error(
      `the Machine Manager cannot run on the ${shell.harnessName} harness, which has no way to take its role. ` +
      'Choose another in ~/.codev/config.json (shell.machineManager and shell.machineManagerHarness), such as claude or codex',
      { cause: err },
    );
  }
  const reporter = reporterLaunch(shell);
  return { args: [...args, ...injection.args, ...reporter.args], env: { ...injection.env, ...reporter.env } };
}

/**
 * Spec 2245: the lifecycle reporter's arguments and environment for a launch on the shell's harness
 * (`--settings <path>` for Claude Code), empty for a harness without one or when its files could
 * not be installed. Every launch's arguments are made by {@link withRole} or {@link resumeLaunch},
 * and both append it: the fresh start, the resume, the crash-loop fallback, the clean-exit rerun,
 * the crash relaunch and the restart options built at reconnect.
 */
function reporterLaunch(shell: MachineManagerShell): { args: string[]; env: Record<string, string> } {
  // Issue #2274: its own settings file names it, wherever Claude Code moves its conversation.
  const injection = resolveLifecycleReporterInjection(shell.harness, undefined, { kind: 'machine-manager' });
  if (!injection) return { args: [], env: {} };
  return { args: injection.args, env: injection.env };
}

/**
 * Write a harness's role files into the Machine Manager's home. A JSON file already there keeps
 * its other keys (a person may choose the harness's model in it), and its `instructions` keep
 * their entries, with the role's added; one that does not parse as a JSON object stops the
 * launch, naming it, rather than being overwritten.
 */
export function writeHomeRoleFiles(home: string, files: Array<{ relativePath: string; content: string }>): void {
  for (const file of files) {
    const target = path.join(home, file.relativePath);
    let content = file.content;
    if (file.relativePath.endsWith('.json') && fs.existsSync(target)) {
      let existing: unknown;
      try {
        existing = JSON.parse(fs.readFileSync(target, 'utf-8'));
      } catch (err) {
        throw new Error(`${target} is not valid JSON, so the Machine Manager's role cannot be added to it: ${(err as Error).message}`);
      }
      if (existing === null || typeof existing !== 'object' || Array.isArray(existing)) {
        throw new Error(`${target} is not a JSON object, so the Machine Manager's role cannot be added to it`);
      }
      const incoming = JSON.parse(file.content) as Record<string, unknown>;
      const merged: Record<string, unknown> = { ...(existing as Record<string, unknown>), ...incoming };
      const before = (existing as Record<string, unknown>).instructions;
      if (Array.isArray(before) && Array.isArray(incoming.instructions)) {
        merged.instructions = [...new Set([...before, ...incoming.instructions])];
      }
      content = JSON.stringify(merged, null, 2) + '\n';
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

/** Whether a stored conversation may be resumed: the harness's ownership check, if it has one. */
function sessionIsOwned(shell: MachineManagerShell, sessionId: string, home: string, homeDir?: string): boolean {
  const verify = shell.harness.session?.verifyOwnership;
  if (!verify) return true;
  try {
    return verify(sessionId, home, { homeDir });
  } catch {
    return false;
  }
}

/** The command and its base arguments, as architects split theirs. */
export function splitCommand(command: string): { command: string; baseArgs: string[] } {
  const parts = command.trim().split(/\s+/);
  return { command: parts[0], baseArgs: parts.slice(1) };
}

/**
 * The base arguments every launch of the Machine Manager runs on: its command's, then its harness's
 * launch words (Issue #2417), for the fresh start, the resume, the clean-exit rerun and the crash
 * relaunch alike.
 */
function launchBaseArgs(shell: MachineManagerShell, home: string): string[] {
  const { baseArgs } = splitCommand(shell.command);
  return [...baseArgs, ...harnessLaunchArgs(shell.harness, shell.command, home)];
}

export interface MachineManagerLaunch {
  args: string[];
  env: Record<string, string>;
  /** The conversation this launch runs, to persist; null for a harness without resume. */
  sessionId: string | null;
  resumed: boolean;
  /** When resuming: the fresh launch the crash-loop guard degrades to. */
  fallback?: { args: string[]; env: Record<string, string>; sessionId: string };
}

/**
 * Resume the stored conversation, or start a fresh one: `resolveArchitectLaunch`'s rules for
 * the Machine Manager. A harness without resume starts fresh with nothing to persist. A stored id
 * is resumed only when the harness confirms it (its transcript exists for this home); otherwise a
 * new id is minted and pinned, or, with `keepUnownedId`, the stored one is pinned again. A resume
 * carries no role injection (the conversation has it) and a precomputed fresh fallback for the
 * crash-loop guard. Whether another process holds the conversation is the start's to settle
 * (#2252: it waits, and never mints over a held one).
 */
export function resolveMachineManagerLaunch(opts: {
  shell: MachineManagerShell;
  home: string;
  role: { content: string; file: string };
  storedSessionId: string | null;
  /**
   * #2252: a stored id with no transcript yet is pinned again rather than replaced. At a reconnect
   * the running harness may still be the one that writes it: minting belongs to a launch.
   */
  keepUnownedId?: boolean;
  homeDir?: string;
}): MachineManagerLaunch {
  const { shell, home, role, storedSessionId } = opts;
  const baseArgs = launchBaseArgs(shell, home);
  const session = shell.harness.session;
  if (!session) {
    return { ...withRole(shell, baseArgs, role, home), sessionId: null, resumed: false };
  }
  const skipResume = process.env['CODEV_SKIP_RESUME'] === '1';
  const owned = storedSessionId !== null && sessionIsOwned(shell, storedSessionId, home, opts.homeDir);
  if (!skipResume && owned) {
    const fallbackSessionId = crypto.randomUUID();
    const fresh = withRole(shell, [...baseArgs, ...session.newSessionArgs(fallbackSessionId)], role, home);
    return {
      ...resumeLaunch(shell, home, session, storedSessionId!),
      sessionId: storedSessionId,
      resumed: true,
      fallback: { args: fresh.args, env: fresh.env, sessionId: fallbackSessionId },
    };
  }
  const sessionId = opts.keepUnownedId && !skipResume && storedSessionId !== null && !owned ? storedSessionId : crypto.randomUUID();
  return { ...withRole(shell, [...baseArgs, ...session.newSessionArgs(sessionId)], role, home), sessionId, resumed: false };
}

/** The launch that resumes conversation `sessionId`: no role, the conversation holds it; its reporter. */
function resumeLaunch(
  shell: MachineManagerShell,
  home: string,
  session: NonNullable<MachineManagerShell['harness']['session']>,
  sessionId: string,
): { args: string[]; env: Record<string, string> } {
  const baseArgs = launchBaseArgs(shell, home);
  const reporter = reporterLaunch(shell);
  return { args: [...baseArgs, ...session.resumeArgs(sessionId), ...reporter.args], env: reporter.env };
}

/** Record the Machine Manager's conversation; false (logged) when it could not be written. */
function persistSessionId(sessionId: string | null, harness: string, log: Log): boolean {
  try {
    setMachineManagerRecord({ sessionId, harness });
    return true;
  } catch (err) {
    log('WARN', `Failed to persist the Machine Manager's session id: ${(err as Error).message}`);
    return false;
  }
}

/** #1149: when a resumed conversation crash-loops, degrade to the fresh fallback and record it. */
function crashLoopFallbackFor(launch: MachineManagerLaunch, baseEnv: Record<string, string>, shell: MachineManagerShell, log: Log): CrashLoopFallback | undefined {
  if (!launch.resumed || !launch.fallback) return undefined;
  const fallback = launch.fallback;
  return {
    args: fallback.args,
    env: { ...baseEnv, ...fallback.env },
    onApply: () => {
      log('WARN', `Machine Manager resume of session ${launch.sessionId!.slice(0, 8)}… is unrecoverable; falling back to a fresh session`);
      persistSessionId(fallback.sessionId, shell.harnessName, log);
    },
  };
}

/**
 * #1264: a clean exit (the person quit the harness) reruns it fresh, never resumed, with the
 * role injected again and a new conversation id recorded.
 */
function freshLaunchFor(shell: MachineManagerShell, home: string, role: { content: string; file: string }, baseEnv: Record<string, string>, log: Log): FreshLaunch {
  return {
    next: () => {
      const baseArgs = launchBaseArgs(shell, home);
      const session = shell.harness.session;
      if (!session) {
        const built = withRole(shell, baseArgs, role, home);
        return { args: built.args, env: { ...baseEnv, ...built.env } };
      }
      const sessionId = crypto.randomUUID();
      const built = withRole(shell, [...baseArgs, ...session.newSessionArgs(sessionId)], role, home);
      persistSessionId(sessionId, shell.harnessName, log);
      log('INFO', `Machine Manager exited cleanly; rerunning with a fresh session ${sessionId.slice(0, 8)}… in ${home}`);
      return { args: built.args, env: { ...baseEnv, ...built.env } };
    },
  };
}

/**
 * #2066: a failing exit (a crash or a kill) resumes the recorded conversation once it exists,
 * since the harness refuses a replayed `--session-id` then; until it exists the current args
 * stand. The id is read at each exit, because the clean-exit rerun and the crash-loop fallback
 * record the conversation they start. A failed read is logged and keeps the current args.
 */
function crashRelaunchFor(shell: MachineManagerShell, home: string, baseEnv: Record<string, string>, log: Log): CrashRelaunch {
  return {
    next: () => {
      const session = shell.harness.session;
      if (!session) return null;
      let sessionId: string | null;
      try {
        sessionId = getMachineManagerRecord()?.sessionId ?? null;
      } catch (err) {
        log('WARN', `Machine Manager crash relaunch could not read its conversation id (${(err as Error).message}); relaunching with the current args`);
        return null;
      }
      if (!sessionId || !sessionIsOwned(shell, sessionId, home)) return null;
      log('INFO', `Machine Manager exited abnormally; resuming session ${sessionId.slice(0, 8)}… in ${home}`);
      const resume = resumeLaunch(shell, home, session, sessionId);
      return { args: resume.args, env: { ...baseEnv, ...resume.env } };
    },
  };
}

/**
 * The restart options for a reconnected Machine Manager: when its harness exits, the shellper
 * reruns it resuming the stored conversation (no live-holder check: the holder at this point
 * is its own child, as for architects), with the crash-loop fallback and, when asked, the
 * clean-exit rerun. A stored conversation with no transcript is pinned again, never replaced by
 * a minted one (#2252): the running harness may be the one that writes it, as the architects'
 * reconnect keeps theirs (#2066). Only a record with no conversation, or `CODEV_SKIP_RESUME`,
 * gets a fresh id here. Nothing is recorded: {@link machineManagerRestartPlan} says what to.
 */
export function buildMachineManagerRestartOptions(opts: MachineManagerRestartPlanOptions): ReconnectRestartOptions {
  return machineManagerRestartPlan(opts).restart;
}

interface MachineManagerRestartPlanOptions {
  shell: MachineManagerShell;
  home: string;
  towerPort: number | undefined;
  includeFreshLaunch: boolean;
  log: Log;
  /**
   * #2252: the conversation the running harness is in ({@link findRunningConversation}), taken in
   * place of the record's. The reconnect records it once the shellper has answered.
   */
  runningSessionId?: string;
}

/**
 * #2252: the restart options for a reconnected Machine Manager, and the conversation the record
 * must name for them (`toRecord`: the one found running, or a fresh id; null for a harness with no
 * conversations to resume, as the reconnect has always recorded it; undefined when the record names
 * it already). The reconnect records it only once the row's shellper has answered as the Machine
 * Manager's, so a dead or impostor row never rewrites the record. It is recorded then, not at the
 * relaunch: the crash relaunch reads the record to resume what the relaunched harness writes.
 */
function machineManagerRestartPlan(opts: MachineManagerRestartPlanOptions): { restart: ReconnectRestartOptions; toRecord: string | null | undefined } {
  const { shell, home, log } = opts;
  const role = prepareMachineManagerHome(home);
  const recorded = getMachineManagerRecord()?.sessionId ?? null;
  const storedSessionId = opts.runningSessionId ?? recorded;
  const launch = resolveMachineManagerLaunch({ shell, home, role, storedSessionId, keepUnownedId: true });
  const baseEnv = machineManagerEnv(process.env, opts.towerPort);
  const restart: ReconnectRestartOptions = {
    command: splitCommand(shell.command).command,
    args: launch.args,
    cwd: home,
    env: { ...baseEnv, ...launch.env },
    restartDelay: RESTART_DELAY_MS,
    maxRestarts: MAX_RESTARTS,
  };
  if (opts.includeFreshLaunch) restart.freshLaunch = freshLaunchFor(shell, home, role, baseEnv, log);
  restart.crashRelaunch = crashRelaunchFor(shell, home, baseEnv, log);
  const crashLoopFallback = crashLoopFallbackFor(launch, baseEnv, shell, log);
  if (crashLoopFallback) restart.crashLoopFallback = crashLoopFallback;
  return { restart, toRecord: launch.sessionId !== recorded ? launch.sessionId : undefined };
}

// ============================================================================
// Reconnect (the startup reconcile's machine-scope branch, and on the fly)
// ============================================================================

/** What {@link findRunningConversation} found: keep the record, the conversation the harness is in, or not known. */
export type RunningConversation =
  | { kind: 'kept' }
  | { kind: 'found'; sessionId: string }
  | { kind: 'undetermined' };

/**
 * #2252: before a running Machine Manager is reconnected, a record naming a conversation with no
 * transcript is matched to the one its harness is writing. The harness can move to another session
 * while Tower is not told (a `/clear`, an in-session resume, a harness that re-executes itself, all
 * before Spec 2245's reporter or while Tower was down), and the record then names a conversation
 * that does not exist.
 *
 * - One transcript in its home's project folder written since its shellper started (`runningSince`,
 *   epoch ms): that is the conversation it is in (`found`).
 * - None: the record stays (`kept`); its harness may yet write the conversation it names.
 * - Several, or a store that cannot be read: the record stays, and which conversation it is in is
 *   `undetermined`. One is never guessed between several.
 *
 * A record whose conversation has a transcript, a harness that cannot list its transcripts, or
 * `CODEV_SKIP_RESUME` (the restart options then start a new conversation), keeps the record.
 *
 * It writes nothing: the row may yet prove dead or not the Machine Manager's, so the reconnect
 * records a found conversation only once its shellper has answered.
 */
export function findRunningConversation(opts: {
  shell: MachineManagerShell;
  home: string;
  runningSince: number;
  log: Log;
  homeDir?: string;
}): RunningConversation {
  const { shell, home, log } = opts;
  const kept: RunningConversation = { kind: 'kept' };
  const undetermined: RunningConversation = { kind: 'undetermined' };
  const writtenSince = shell.harness.session?.writtenSince;
  if (!writtenSince || process.env['CODEV_SKIP_RESUME'] === '1') return kept;
  const stored = getMachineManagerRecord()?.sessionId ?? null;
  if (stored !== null && sessionIsOwned(shell, stored, home, opts.homeDir)) return kept;
  let written: string[];
  try {
    written = writtenSince(home, opts.runningSince, { homeDir: opts.homeDir });
  } catch (err) {
    log('WARN', `The Machine Manager's conversations could not be listed, so the one it is in is not known: ${(err as Error).message}`);
    return undetermined;
  }
  if (written.length === 0) return kept;
  if (written.length > 1) {
    log('WARN', `The Machine Manager's recorded conversation has no transcript, and ${written.length} were written since it started; which one it is in is not known`);
    return undetermined;
  }
  return { kind: 'found', sessionId: written[0] };
}

/** #2252: records the conversation a reconnected Machine Manager was found in; false (logged) when it could not be. */
function recordFoundConversation(sessionId: string, harness: string, log: Log): boolean {
  if (!persistSessionId(sessionId, harness, log)) return false;
  log('INFO', `The Machine Manager's recorded conversation has no transcript; it is in ${sessionId.slice(0, 8)}…, recorded`);
  return true;
}

/** The Machine Manager's terminal rows. Asked for by type: a machine shell's row has no workspace either (Spec 2225). */
function persistedMachineManagerRows(): DbTerminalSession[] {
  return getGlobalDb()
    .prepare("SELECT * FROM terminal_sessions WHERE workspace_path IS NULL AND type = 'machine-manager'")
    .all() as DbTerminalSession[];
}

function deleteRow(id: string): void {
  getGlobalDb().prepare('DELETE FROM terminal_sessions WHERE id = ?').run(id);
}

/** Whether a row's shellper is provably gone (dead, or its pid reused), so its row may go (#1686, #1877). */
async function rowIsProvablyDead(row: DbTerminalSession): Promise<boolean> {
  if (row.shellper_pid === null || !processExists(row.shellper_pid)) return true;
  return isShellperPidReused(row.shellper_pid, row.shellper_start_time);
}

/**
 * Reconnect the persisted Machine Manager, or stop it when it is configured off. Called by the
 * startup reconcile with the machine-scope rows it set aside, before the #341 orphan sweep;
 * a start reconnects a row the reconcile could not reach the same way. Runs in turn with the
 * controls.
 *
 * - Enabled: the first row whose shellper answers becomes the live Machine Manager, with restart
 *   options from the machine config. Any further live one is stopped: there is one Machine Manager.
 * - Configured off: each live one is stopped and its row removed; the identity record stays.
 * - Settings unreadable (a malformed config, a retired harness): a live one is reconnected
 *   without an auto-restart, never killed on uncertainty (#1338's fail-closed rule).
 *
 * A row whose shellper is provably gone, or refused on identity, is deleted and its pid never
 * signaled. A row whose reconnect failed while its pid is alive is kept, as the workspace
 * reconcile keeps one (#1686).
 */
export function adoptMachineManagerSessions(rows: DbTerminalSession[]): Promise<void> {
  return serialise(async () => {
    const deps = _deps;
    if (!deps) return;
    let settings: MachineManagerSettings | null = null;
    try {
      settings = resolveMachineManagerSettings();
    } catch (err) {
      deps.log('WARN', `Machine Manager settings unreadable; a live Machine Manager is reconnected without restarting it: ${(err as Error).message}`);
    }
    await adoptSessions(deps, rows, settings);
  });
}

/**
 * {@link adoptMachineManagerSessions}'s work, for a caller already in turn. `settings` null means
 * they could not be read: a live Machine Manager is then reconnected without an auto-restart.
 */
async function adoptSessions(deps: MachineManagerDeps, rows: DbTerminalSession[], settings: MachineManagerSettings | null): Promise<void> {
  const shellperManager = deps.shellperManager;
  if (!shellperManager) {
    deps.log('WARN', 'Shellper manager not initialized; cannot reconnect the Machine Manager');
    return;
  }
  const home = machineManagerHome(deps.agentFarmDir);

  for (const row of rows) {
    if (!row.shellper_socket || row.shellper_pid === null || row.shellper_start_time === null) {
      deps.log('INFO', `Removing Machine Manager row ${row.id}: it records no shellper`);
      deleteRow(row.id);
      continue;
    }
    // Adopt the first live one unless it is configured off; unknown settings still adopt.
    const keep = _live === null && settings?.enabled !== false;
    let restartOptions: ReconnectRestartOptions | undefined;
    let conversation: RunningConversation = { kind: 'kept' };
    let toRecord: string | null | undefined;
    if (keep && settings?.enabled) {
      try {
        // Recreated if it went missing, so the restart options (which write the role there)
        // can be built and a reconnected Machine Manager keeps its auto-restart.
        ensureMachineManagerHome(deps.agentFarmDir);
        // #2252: first, so the restart options resume the conversation it is in.
        conversation = findRunningConversation({ shell: settings.shell, home, runningSince: row.shellper_start_time, log: deps.log });
        // Recorded even when the restart options below cannot be built: it is the conversation the
        // running harness is in, whatever restarts it later.
        if (conversation.kind === 'found') toRecord = conversation.sessionId;
        const plan = machineManagerRestartPlan({
          shell: settings.shell, home, towerPort: deps.towerPort, includeFreshLaunch: true, log: deps.log,
          ...(conversation.kind === 'found' ? { runningSessionId: conversation.sessionId } : {}),
        });
        restartOptions = plan.restart;
        toRecord = plan.toRecord;
      } catch (err) {
        deps.log('WARN', `Machine Manager restart options unavailable; reconnecting without an auto-restart: ${(err as Error).message}`);
      }
    }

    const client = await shellperManager.reconnectSession(
      row.id, row.shellper_socket, row.shellper_pid, row.shellper_start_time, restartOptions, rowReconnectAuth(row),
    );
    if (isIdentityRefused(client)) {
      deps.log('WARN', `Machine Manager row ${row.id} refused reconnect on identity; removing the row without signaling pid ${row.shellper_pid}`);
      deleteRow(row.id);
      continue;
    }
    if (!client) {
      if (await rowIsProvablyDead(row)) {
        deps.log('INFO', `Machine Manager row ${row.id}: its shellper is gone; removing the row`);
        deleteRow(row.id);
      } else {
        deps.log('WARN', `Machine Manager row ${row.id}: reconnect failed but pid ${row.shellper_pid} is alive; leaving the row, retried on the next start`);
      }
      continue;
    }

    if (!keep) {
      const why = settings?.enabled === false ? settings.reason : 'a Machine Manager is already live';
      deps.log('INFO', `Stopping Machine Manager session ${row.id} (shellper ${row.shellper_pid}): ${why}`);
      await shellperManager.killSession(row.id);
      deleteRow(row.id);
      continue;
    }

    // #2252: its shellper has answered as the Machine Manager's, so the conversation it was found in,
    // or the fresh one its restart options start, is recorded now, not before.
    let undetermined = conversation.kind === 'undetermined';
    if (toRecord !== undefined && settings?.enabled) {
      if (toRecord !== null && conversation.kind === 'found' && toRecord === conversation.sessionId) {
        undetermined = !recordFoundConversation(toRecord, settings.shell.harnessName, deps.log);
      } else {
        persistSessionId(toRecord, settings.shell.harnessName, deps.log);
      }
    }

    const replay = await client.waitForReplay();
    const manager = getTerminalManager();
    const identitySeed = row.command ?? restartOptions?.command ?? null;
    _machineManagerTerminals.add(row.id);
    manager.createSessionRaw({ label: MACHINE_MANAGER_LABEL, cwd: row.cwd ?? home, id: row.id, command: identitySeed ?? undefined });
    const ptySession = manager.getSession(row.id);
    if (ptySession) {
      ptySession.attachShellper(client, capRingSeed(replay, row.id), row.shellper_pid, rowShellperSessionId(row), { mirrorSeed: replay, adopted: true });
      if (restartOptions) ptySession.restartOnExit = true;
      watchExit(ptySession, row.id);
    }
    deleteRow(row.id);
    saveMachineManagerSession({
      terminalId: row.id,
      pid: row.shellper_pid,
      shellperSocket: row.shellper_socket,
      shellperPid: row.shellper_pid,
      shellperStartTime: row.shellper_start_time,
      cwd: row.cwd ?? home,
      command: ptySession ? persistableCommand(ptySession) : identitySeed,
      shellperAuth: rowShellperAuth(row),
    });
    // Spec 2245: a reconnect begins a run. The process is already running; a report it sent
    // while Tower was down is lost, as for any agent.
    machineManagerAgentState().beginRun(Date.now());
    // Tower keeps no readiness across its own restart, so a reconnect is watched as a launch
    // is: a Machine Manager already at its prompt reads ready on the first sample.
    goLive(row.id, row.id, settings?.enabled ? settings.shell.harnessName : null, ptySession);
    _conversationUndetermined = undetermined;
    deps.log('INFO', `Reconnected the Machine Manager → ${row.id} (shellper ${row.shellper_pid})`);
  }

  if (settings && !settings.enabled && _live === null) setState('off', { harness: null, reason: settings.reason });
}

// ============================================================================
// Start, stop, restart
// ============================================================================

/**
 * Tower's own start, when it starts: start the Machine Manager unless the reconcile reconnected it
 * or the config turns it off. Never throws and never blocks Tower: a Machine Manager that cannot
 * start leaves its reason in its state.
 */
export function startMachineManager(): Promise<void> {
  return serialise(async () => { await startOnce(false); });
}

/** Whether the Machine Manager has a terminal now: starting, running or not ready. */
function isLive(): boolean {
  return _live !== null;
}

/** A person's choices for a start or restart. */
export interface MachineManagerStartChoice {
  /**
   * Issue #2252: start in a new conversation, recorded in place of the one before, instead of
   * resuming it (`afx manager start --new-conversation`). The way on when the recorded conversation
   * is held by another process; the one before stays on disk and is not resumed.
   */
  newConversation?: boolean;
}

/**
 * A person's start, stop or restart (`afx manager`, the landing page). Each waits for any
 * control already running, and is idempotent: Start on a live Machine Manager and Stop on one that
 * is not live change nothing and answer the current state. Start overrides
 * `machineManager.enabled: false` for this Tower session. Restart is a stop followed by a start.
 * Never throws: a start that fails answers `failed` with its reason.
 */
export function machineManagerAction(action: MachineManagerAction, choice: MachineManagerStartChoice = {}): Promise<MachineManagerActionResponse> {
  return serialise(async () => {
    let changed = false;
    if (action === 'stop' || action === 'restart') changed = (await stopOnce()) || changed;
    if (action === 'start' || action === 'restart') changed = (await startOnce(true, choice)) || changed;
    return { action, changed, machineManager: getMachineManagerStatus() };
  });
}

/**
 * Start the Machine Manager unless it is live. A persisted session the reconcile could not reach
 * is reconnected first; one whose process is alive but cannot be reached is not started twice.
 * Returns whether a Machine Manager was started or reconnected.
 */
async function startOnce(startedByPerson: boolean, choice: MachineManagerStartChoice = {}): Promise<boolean> {
  const deps = _deps;
  if (!deps || isLive()) return false;
  let settings: MachineManagerSettings;
  try {
    settings = resolveMachineManagerSettings(process.env, loadMachineConfig, { startedByPerson });
  } catch (err) {
    setState('failed', { harness: null, reason: (err as Error).message });
    return false;
  }
  if (!settings.enabled) {
    setState('off', { harness: null, reason: settings.reason });
    return false;
  }
  const harness = settings.shell.harnessName;
  try {
    const leftover = persistedMachineManagerRows();
    if (leftover.length > 0) {
      await adoptSessions(deps, leftover, settings);
      if (isLive()) return true;
      const remaining = persistedMachineManagerRows();
      if (remaining.length > 0) {
        setState('failed', {
          harness,
          reason: `a Machine Manager process (shellper pid ${remaining[0].shellper_pid}) is alive but Tower could not reconnect to it; it is not started twice`,
        });
        return false;
      }
    }
    const { command } = splitCommand(settings.shell.command);
    if (findOnHostPath(command) === null) {
      setState('failed', { harness, reason: `its command "${command}" was not found on PATH; install the ${harness} harness, or set shell.machineManager in ~/.codev/config.json` });
      return false;
    }
    // Spec 2104 S1 (#2102): not started while its harness reports signed out. The gate starts it
    // once the harness signs in, as this start would have (a person's start keeps overriding
    // `machineManager.enabled: false`).
    // Its command names no harness Codev knows: not held, since Tower cannot tell which sign-in it
    // needs. It starts as before, and its state says its sign-in was not checked.
    const gate = signInGate();
    _signInNotChecked = null;
    if (gate && settings.shell.identifiedHarness === null) {
      const words = signInNotCheckedWords(splitCommand(settings.shell.command).command, MACHINE_MANAGER_HARNESS_SETTING);
      gate.noteNotChecked({ key: MACHINE_MANAGER_KEY, workspacePath: null, agents: [MACHINE_MANAGER_ADDRESS], who: 'the Machine Manager', words });
      _signInNotChecked = words;
    } else if (gate) {
      if ((await gate.mayStart(harness, 'the Machine Manager')) === 'no') {
        gate.holdBack({
          key: MACHINE_MANAGER_KEY,
          harness,
          agents: [MACHINE_MANAGER_ADDRESS],
          workspacePath: null,
          start: () => serialise(async () => { await startOnce(startedByPerson, choice); }),
        });
        setState('not-signed-in', { harness, reason: notSignedInWords(harness) });
        return false;
      }
      gate.release(MACHINE_MANAGER_KEY);
    }
    await spawnMachineManager(deps, settings.shell, choice);
    return true;
  } catch (err) {
    setState('failed', { harness, reason: (err as Error).message });
    return false;
  }
}

/**
 * Stop the live Machine Manager: end its shellper (so it is not restarted), its terminal and its
 * row. Its identity record stays, so the next start resumes the conversation where the harness
 * can. Returns whether there was one to stop.
 */
async function stopOnce(): Promise<boolean> {
  const deps = _deps;
  const live = dropLive();
  // Spec 2104 S1: a stop ends the launch its not-checked note was about.
  if (live) {
    _signInNotChecked = null;
    signInGate()?.release(MACHINE_MANAGER_KEY);
  }
  // Spec 2104 S1: a start held for sign-in is a start a stop cancels.
  if (deps && !live && signInGate()?.release(MACHINE_MANAGER_KEY)) {
    setState('stopped', { harness: _status.harness, reason: 'stopped on request before it could start; `afx manager start` starts it again' });
    return true;
  }
  if (!deps || !live) return false;
  deps.log('INFO', `Stopping the Machine Manager (terminal ${live.terminalId})`);
  try {
    await deps.shellperManager?.killSession(live.sessionKey);
  } catch (err) {
    deps.log('WARN', `Could not end the Machine Manager's shellper session ${live.sessionKey}: ${(err as Error).message}`);
  }
  try {
    await getTerminalManager().killSession(live.terminalId);
  } catch (err) {
    deps.log('WARN', `Could not remove the Machine Manager's terminal ${live.terminalId}: ${(err as Error).message}`);
  }
  deleteTerminalSession(live.terminalId);
  setState('stopped', { harness: live.harness, reason: `stopped on request; \`afx manager start\` starts it again` });
  return true;
}

/**
 * Settle who holds the recorded conversation before a start runs. Our own superseded shellper
 * holding it is reclaimed (#1224); one that cannot be (its reap failed, or a foreign holder kept the
 * reconcile from reaping) fails the start, resumed or not, so two Machine Managers never run.
 * Another process holding it, when the start resumes it, is waited for, bounded (#2252): a
 * restart's start can run while what its stop ended still holds it, and a fresh conversation in its
 * place would lose this one. Still held at the bound, the start fails, naming the holder and the
 * ways on: a refused start can be tried again, a lost conversation cannot be got back. A process
 * table that cannot be read is tried again within the same bound when the start resumes, then fails
 * it the same way; a start that does not resume logs it and goes on, as before, and leaves another
 * holder alone.
 */
async function settleConversationHolders(sessionId: string, home: string, resuming: boolean, deps: MachineManagerDeps): Promise<void> {
  const identity = { machineManagerHome: home };
  const wait = deps.conversationHolderWait ?? { boundMs: CONVERSATION_HOLDER_WAIT_MS, pollMs: CONVERSATION_HOLDER_POLL_MS };
  const deadline = Date.now() + wait.boundMs;
  let waiting = false;
  let unreadable = false;
  for (;;) {
    let snapshot: ProcessEntry[];
    try {
      // Fresh: Windows' census caches its table for a moment, and a holder that has just appeared,
      // or just gone, must be seen as it is now.
      snapshot = await listProcessEntries({ fresh: true });
    } catch (err) {
      if (!resuming) {
        deps.log('WARN', `Machine Manager session-holder check skipped: ${(err as Error).message}`);
        return;
      }
      // #2252: who holds the conversation to resume cannot be read, so it is not resumed blind.
      if (Date.now() >= deadline) throw new Error(CONVERSATION_UNREADABLE_WORDS);
      if (!unreadable) {
        unreadable = true;
        deps.log('WARN', `Whether another process holds Machine Manager conversation ${sessionId.slice(0, 8)}… could not be read (${(err as Error).message}); trying again for up to ${Math.round(wait.boundMs / 1000)} s`);
      }
      await new Promise((resolve) => setTimeout(resolve, wait.pollMs));
      continue;
    }
    const { reclaimable, foreignPids } = classifyArchitectSessionHolder({ sessionId, identity, selfPid: process.pid, list: () => snapshot });
    const holders = (pids: number[]) => snapshot.filter((entry) => pids.includes(entry.pid));
    if (resuming && foreignPids.length > 0) {
      if (Date.now() >= deadline) throw new Error(conversationHeldWords(holders(foreignPids)));
      if (!waiting) {
        waiting = true;
        deps.log('INFO', `Machine Manager conversation ${sessionId.slice(0, 8)}… is held by ${namedList(holders(foreignPids))}; waiting up to ${Math.round(wait.boundMs / 1000)} s for it to let go`);
      }
      await new Promise((resolve) => setTimeout(resolve, wait.pollMs));
      continue;
    }
    if (reclaimable.length === 0) return;
    const reclaimed = await reconcileArchitectSessionHolder({ sessionId, identity, selfPid: process.pid, log: deps.log, list: () => snapshot });
    // Our own superseded shellper is still running: a start now would make a second Machine Manager.
    if (reclaimed.foreignHolder) throw new Error(earlierManagerRunningWords(holders(reclaimable)));
    return;
  }
}

/**
 * A process holding the conversation, for a person: its pid, and the name of the program it runs
 * where the census read that from the kernel (`ProcessEntry.program`: macOS for every process,
 * Linux for a shellper), else the pid alone. `pid 4242 (claude)`, or `pid 4242`. Never its command
 * line: argv[0] and the arguments are whatever the process was given, and can carry a token or
 * private prompt text, and these words are shown on the page and logged.
 */
export function describeHolder(entry: Pick<ProcessEntry, 'pid' | 'program'>): string {
  return entry.program ? `pid ${entry.pid} (${entry.program})` : `pid ${entry.pid}`;
}

/** Processes as a person reads a list of them: `pid 1`, `pid 1 and pid 2`, `pid 1, pid 2 and pid 3`. */
function namedList(entries: Pick<ProcessEntry, 'pid' | 'program'>[]): string {
  const named = entries.map(describeHolder);
  return named.length <= 2 ? named.join(' and ') : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
}

/**
 * Why a start that would resume did not start when the process table could not be read. Short:
 * shown on a phone. Each of these refusals gives the way on as a line of its own, so on a phone it
 * starts at the left edge and takes at most two lines, whatever ends the line before it.
 */
export const CONVERSATION_UNREADABLE_WORDS =
  'whether another process has its conversation open could not be read, so it was kept and not started.\n' +
  'Start it again, or run `afx manager start --new-conversation`';

/**
 * Why a start did not start when an earlier Machine Manager of ours could not be stopped. Short:
 * shown on a phone. A new conversation would not help: the earlier one would still be running.
 */
export function earlierManagerRunningWords(shellpers: Pick<ProcessEntry, 'pid' | 'program'>[]): string {
  const named = namedList(shellpers);
  const those = shellpers.length === 1 ? 'that process' : 'those processes';
  return `an earlier Machine Manager is still running in ${named} and could not be stopped, so another was not started.\n` +
    `End ${those}, then start it again`;
}

/**
 * Why a start that would resume a conversation another process holds did not start, and the ways
 * on. Short: the landing page shows it on a phone.
 */
export function conversationHeldWords(holders: Pick<ProcessEntry, 'pid' | 'program'>[]): string {
  const named = namedList(holders);
  const those = holders.length === 1 ? 'that process' : 'those processes';
  return `its conversation is open in ${named}, so it was kept and not started.\n` +
    `End ${those}, or run \`afx manager start --new-conversation\``;
}

async function spawnMachineManager(deps: MachineManagerDeps, shell: MachineManagerShell, choice: MachineManagerStartChoice = {}): Promise<void> {
  const shellperManager = deps.shellperManager;
  if (!shellperManager) {
    throw new Error('Tower has no shellper session manager, and the Machine Manager runs only in a persistent terminal');
  }
  const home = ensureMachineManagerHome(deps.agentFarmDir);
  const role = prepareMachineManagerHome(home);
  const recordedSessionId = getMachineManagerRecord()?.sessionId ?? null;
  // #2252: a person's choice of a new conversation: the recorded one is neither resumed nor waited
  // for, and the new one is recorded in its place below.
  const storedSessionId = choice.newConversation ? null : recordedSessionId;
  if (choice.newConversation && recordedSessionId) {
    deps.log('INFO', `Starting the Machine Manager in a new conversation, on request; ${recordedSessionId.slice(0, 8)}… is left as it is`);
  }

  const launch = resolveMachineManagerLaunch({ shell, home, role, storedSessionId });
  // #1224: our own superseded shellper holding the recorded conversation is reclaimed, in a new
  // conversation too, so two Machine Managers never run. #2252: a conversation to resume that another
  // process holds is waited for, never replaced by a fresh one.
  if (recordedSessionId && shell.harness.session) await settleConversationHolders(recordedSessionId, home, launch.resumed, deps);
  if (launch.resumed) deps.log('INFO', `Resuming the Machine Manager's session ${launch.sessionId!.slice(0, 8)}…`);

  const { command } = splitCommand(shell.command);
  const baseEnv = machineManagerEnv(process.env, deps.towerPort);
  const env = { ...baseEnv, ...launch.env };
  const sessionKey = crypto.randomUUID();
  // Spec 2245: the run begins before its process exists, so the hooks of a fast first turn (which
  // can fire before the replay wait below ends) are applied, not refused as from no run.
  machineManagerAgentState().beginRun(Date.now());
  let client: Awaited<ReturnType<SessionManager['createSession']>>;
  try {
    client = await shellperManager.createSession({
      sessionId: sessionKey,
      command,
      args: launch.args,
      cwd: home,
      env,
      crashLoopFallback: crashLoopFallbackFor(launch, baseEnv, shell, deps.log),
      freshLaunch: freshLaunchFor(shell, home, role, baseEnv, deps.log),
      crashRelaunch: crashRelaunchFor(shell, home, baseEnv, deps.log),
      ...defaultSessionOptions({ restartOnExit: true, restartDelay: RESTART_DELAY_MS, maxRestarts: MAX_RESTARTS }),
    });
  } catch (err) {
    machineManagerAgentState().endRun();
    throw err;
  }
  // From here on a failure must not leave a shellper running untracked: the next start would
  // make a second Machine Manager. It is rolled back, and the error goes on to the caller.
  let terminalId: string | null = null;
  try {
    // Read before awaiting the replay: an instantly-exiting child can remove the session (#1198).
    const info = shellperManager.getSessionInfo(sessionKey);
    if (!info) throw new Error('its shellper session ended as soon as it started');
    const replay = await client.waitForReplay();

    const manager = getTerminalManager();
    const created = manager.createSessionRaw({ label: MACHINE_MANAGER_LABEL, cwd: home, command, args: launch.args });
    terminalId = created.id;
    _machineManagerTerminals.add(created.id);
    const ptySession = manager.getSession(created.id);
    if (ptySession) {
      ptySession.attachShellper(client, replay, info.pid, sessionKey);
      ptySession.restartOnExit = true;
      watchExit(ptySession, created.id);
    }
    saveMachineManagerSession({
      terminalId: created.id,
      pid: info.pid,
      shellperSocket: info.socketPath,
      shellperPid: info.pid,
      shellperStartTime: info.startTime,
      cwd: home,
      command: (ptySession ? persistableCommand(ptySession) : null) ?? command,
      shellperAuth: { sessionId: info.shellperSessionId, secret: info.secret },
    });
    persistSessionId(launch.sessionId, shell.harnessName, deps.log);
    goLive(created.id, sessionKey, shell.harnessName, ptySession);
    deps.log('INFO', `Started the Machine Manager (${shell.harnessName}) in ${home} → ${created.id}${isWindows() ? '' : ` (shellper ${info.pid})`}`);
  } catch (err) {
    await rollbackSpawn(deps.log, shellperManager, sessionKey, terminalId);
    throw err;
  }
}

/**
 * Undo a spawn that failed after its shellper started: end the shellper session, drop the
 * terminal and any row saved for it. Nothing is left that a later start could not see, so the
 * next start makes the only Machine Manager. Each step is attempted whatever the others do.
 */
async function rollbackSpawn(log: Log, shellperManager: SessionManager, sessionKey: string, terminalId: string | null): Promise<void> {
  log('WARN', `Machine Manager start failed after its shellper started; ending shellper session ${sessionKey}`);
  // Spec 2245: the run its start began is over.
  machineManagerAgentState().endRun();
  if (terminalId) {
    try {
      await getTerminalManager().killSession(terminalId);
    } catch (err) {
      log('WARN', `Could not remove the Machine Manager's terminal ${terminalId}: ${(err as Error).message}`);
    }
  }
  try {
    await shellperManager.killSession(sessionKey);
  } catch (err) {
    log('WARN', `Could not end the Machine Manager's shellper session ${sessionKey}: ${(err as Error).message}`);
  }
  if (terminalId) deleteTerminalSession(terminalId);
}

/**
 * The terminal's permanent end (the shellper gave up restarting, or it was killed outside a
 * stop): forget it and its row. The identity record stays, so the next start resumes the
 * conversation. A stop forgets the terminal before ending it, so its own exit lands here as
 * no longer live and changes nothing.
 */
function watchExit(ptySession: PtySession, terminalId: string): void {
  ptySession.on('exit', (exitCode?: number, signal?: number | string | null) => {
    if (_live?.terminalId !== terminalId) return;
    const live = dropLive();
    deleteTerminalSession(terminalId);
    setState('failed', {
      harness: live?.harness ?? null,
      reason: `its terminal ended (exit code ${exitCode ?? 'none'}, signal ${signal ?? 'none'}) and was not restarted`,
    });
  });
}
