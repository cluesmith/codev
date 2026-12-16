/**
 * SessionManager: orchestrates shellper process lifecycle.
 *
 * Responsibilities:
 * - Spawn shellper processes as detached children
 * - Connect ShellperClient to each shellper
 * - Kill sessions (SIGTERM → wait → SIGKILL)
 * - Detect and clean up stale sockets
 * - Auto-restart on exit (configurable per session)
 * - Reconnect to existing shellpers after Tower restart
 *
 * Process start time validation prevents PID reuse reconnection on POSIX. On
 * Windows (Spec 1658) the reconnect identity is the authenticated WELCOME over
 * the session's secret-gated named pipe instead.
 */

import { spawn as cpSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { defaultSessionOptions } from './index.js';
import { sanitizeAgentEnv, withPtyTerminalType } from '../lib/agent-env.js';
import type { Readable } from 'node:stream';
import {
  ShellperClient,
  ShellperIdentityError,
  type IShellperClient,
  type ShellperClientAuth,
} from './shellper-client.js';
import {
  SHELLPER_SECRET_ENV,
  endpointMayExist,
  probeEndpoint,
  removeStaleEndpoint,
  shellperLogPath,
  waitForEndpoint,
} from './shellper-endpoint.js';
import { isWindows } from '../lib/platform.js';
import { ptyCommand } from '../lib/pty-command.js';
import { processes } from '../lib/platform/processes.js';
import { shellperTransport } from '../lib/platform/shellper-transport.js';
import { PID_REUSE_TOLERANCE_MS } from './pid-reuse.js';
import { killSessionTree, waitForTreeExit, TreeTableUnreadableError, type TreeSnapshot } from '../lib/process-tree.js';
import { getTowerJobHelper, sessionJobName, type JobAssignOutcome, type WindowsJobHelper } from '../lib/platform/windows/job-objects.js';
import { listProcessCensus } from '../agent-farm/servers/process-census.js';
import { WINDOWS_CENSUS_TIMEOUT_MS } from '../lib/platform/windows/process-census.js';
import { isShellperInScope, isUnreadShellperInScope, shellperConfigOf, shellperSocketPath } from './shellper-cmdline.js';
import { readJsonStringField } from './shellper-config-field.js';
import { shellperCommandLineConfig, writeShellperLaunch, type ShellperIdentity, type ShellperLaunch } from './shellper-launch.js';
import { isDeliberateExit, type ExitMessage } from './shellper-protocol.js';
import { DEFER_PTY_DEADLINE_MS } from './shellper-process.js';

export interface SessionManagerConfig {
  socketDir: string;
  shellperScript: string;
  nodeExecutable: string;
  logger?: (message: string) => void;
  /**
   * Windows (Spec 1658 Phase 3b): the helper that puts each new shellper in its
   * per-session Job Object. Defaults to Tower's helper; null runs sessions
   * without a job.
   */
  jobHelper?: () => WindowsJobHelper | null;
}

/**
 * Alternate launch config applied once if the session crash-loops (Issue #1149:
 * CRASH_LOOP_THRESHOLD failing exits inside CRASH_LOOP_WINDOW_MS). The caller
 * precomputes it; this layer stays agnostic of what the args mean.
 */
export interface CrashLoopFallback {
  args: string[];
  env: Record<string, string>;
  /** Fired once when the fallback is applied (caller repairs persisted state, logs). */
  onApply?: () => void;
}

/**
 * Issue #1264: how to relaunch the harness after a *clean* exit.
 *
 * A clean exit means the user ended the harness on purpose (double Ctrl-C,
 * `/quit`, `exit`). The session and its shellper survive that — only the
 * harness is rerun, and it is rerun **without recovery**: a fresh
 * conversation, not a `--resume` of the one just abandoned. Restarting a
 * crash is the opposite: that one *should* resume, which is what recovery
 * exists for.
 *
 * A factory rather than a precomputed arg list, because every clean exit
 * starts a genuinely new conversation and so needs its own freshly minted
 * session id. This layer stays agnostic of what the args mean; the caller
 * mints, persists, and returns them.
 *
 * Returning null (or omitting the option entirely) means "relaunch with the
 * args as they stand" — correct for sessions that have no recovery concept,
 * such as plain shells.
 *
 * Returning `{ stop: true }` means "do NOT relaunch — end the session instead."
 * next() can only influence the args/env; the launch `command` is retained by
 * SessionManager. So when the harness has become invalid since launch (Issue
 * #1338: a retired harness, whose retained command may itself be the retired
 * binary), rerunning would be fail-open. `stop` lets the factory fail closed:
 * SessionManager tears the session down with a visible reason rather than
 * respawning the retired command.
 */
export interface FreshLaunch {
  /** `reason`, when given, is what the pane is told instead of the retired-harness words. */
  next: () => { args: string[]; env?: Record<string, string> } | { stop: true; reason?: string } | null;
}

/**
 * Issue #2066: how to relaunch the harness after a *failing* exit (a crash or
 * a kill), asked again on every failing exit.
 *
 * A launch that pins a new conversation id is refused by its harness once that
 * conversation exists: Claude rejects `--session-id <id>` after the first
 * message and accepts only `--resume <id>`. Whether the conversation exists is
 * known only at exit time, so the caller decides then. This layer stays
 * agnostic of what the args mean.
 *
 * Returning null means "relaunch with the args as they stand". Returning
 * `{ stop: true, reason }` means "do NOT relaunch — end the session instead"
 * (Spec 2178: the agent's recorded harness can no longer run, and running its
 * command on another harness would be the fail-open case #1338 closed).
 */
export interface CrashRelaunch {
  next: () => { args: string[]; env?: Record<string, string> } | { stop: true; reason: string } | null;
  /**
   * Spec 2104 S1 (#2102): asked on a failing exit that will relaunch, after `next`. A function
   * returned holds the relaunch back: nothing is scheduled, `session-relaunch-held` is emitted with
   * the reason, and the function is handed the relaunch, which spawns the harness when it is called
   * (if the session still exists). Null relaunches as usual.
   */
  holdBack?: () => { reason: string; hold: (relaunch: () => void) => void } | null;
}

export interface CreateSessionOptions {
  sessionId: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  restartOnExit?: boolean;
  restartDelay?: number;
  maxRestarts?: number;
  restartResetAfter?: number;
  crashLoopFallback?: CrashLoopFallback;
  freshLaunch?: FreshLaunch;
  crashRelaunch?: CrashRelaunch;
}

/**
 * What a Windows reconnect needs from the DB row (Spec 1658): the shellper
 * session id to expect in WELCOME and the secret to present in HELLO. Unused on
 * POSIX, where the start-time check is the identity proof.
 */
export interface ReconnectAuth {
  shellperSessionId: string | null;
  secret: string | null;
}

/**
 * Reconnect reached a verdict, not a transient failure: the endpoint does not
 * belong to the recorded session (Spec 1658, Windows). Callers clean the row
 * even though the recorded PID is alive, because that PID is not our shellper,
 * and never signal it. A `null` reconnect result stays "unconfirmed" (#1686).
 */
export interface ReconnectIdentityRefused {
  identityRefused: true;
  reason: string;
}

export type ReconnectResult = IShellperClient | ReconnectIdentityRefused | null;

export function isIdentityRefused(result: unknown): result is ReconnectIdentityRefused {
  return typeof result === 'object' && result !== null && (result as ReconnectIdentityRefused).identityRefused === true;
}

export interface ReconnectRestartOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  restartDelay?: number;
  maxRestarts?: number;
  restartResetAfter?: number;
  crashLoopFallback?: CrashLoopFallback;
  freshLaunch?: FreshLaunch;
  crashRelaunch?: CrashRelaunch;
}

/**
 * Issue #1264 safety valve. Clean-exit reruns are deliberately unlimited —
 * quitting your agent is a gesture, not a failure, and a long-lived architect
 * can out-quit any budget. But "unlimited" must not become an infinite spawn
 * loop when the harness is broken rather than being quit: a misconfigured
 * command that exits 0 immediately would otherwise respawn forever.
 *
 * A human cannot produce a deliberate quit within a couple of seconds of the
 * harness starting, so a clean exit that fast is evidence of a broken command,
 * not a gesture. Only those count, and only consecutively — a single fast exit
 * followed by a healthy session resets the counter. This restores the bound
 * that both #1241 (end the session) and pre-3.2.4 (maxRestarts) had, without
 * charging real gestures for it.
 */
export const FAST_CLEAN_EXIT_MS = 2_000;
export const MAX_FAST_CLEAN_EXITS = 5;

/** Failing exits inside this window count toward crash-loop detection. */
export const CRASH_LOOP_WINDOW_MS = 30_000;
/** Failing exits within the window needed to declare a crash loop. */
export const CRASH_LOOP_THRESHOLD = 3;

/**
 * #1198 in-place reconnect tuning. When a session's socket closes without an
 * EXIT frame but the shellper process is still alive, the connection is
 * re-established instead of tearing the session down: backoff per attempt
 * within one recovery round, a stability window that resets the round
 * counter, and a cap on consecutive unstable rounds.
 */
export const RECONNECT_BACKOFF_MS = [500, 1000, 2000];
export const RECONNECT_STABILITY_MS = 30_000;
export const MAX_RECOVERY_ROUNDS = 3;

/**
 * Bugfix #1685: budget for `killOrphanedShellpers`. The sweep runs `ps` over the
 * whole process table and probes each orphan's socket (up to 2s each,
 * sequentially), so on a flooded or wedged table it can stall for minutes. It is
 * hygiene, not correctness — past this budget the sweep is abandoned so it can
 * never block startup, and the next Tower start retries it.
 */
export const ORPHAN_SWEEP_TIMEOUT_MS = 10_000;

/**
 * The orphan-sweep budget for this host. On Windows the scan is the PowerShell
 * census, which carries its own timeout (up to WINDOWS_CENSUS_TIMEOUT_MS, ~4 s
 * cold measured), so the budget adds that on top of the POSIX budget rather than
 * letting the scan alone consume it (Spec 1658).
 */
export function orphanSweepBudgetMs(): number {
  if (isWindows()) return WINDOWS_CENSUS_TIMEOUT_MS + ORPHAN_SWEEP_TIMEOUT_MS;
  return ORPHAN_SWEEP_TIMEOUT_MS;
}

export { PID_REUSE_TOLERANCE_MS };

/**
 * Bugfix #1877: positive proof that `pid` is no longer the shellper recorded
 * with `recordedStartTime` — the live process under that pid started at a
 * different time, so the OS reused the pid (typically after a reboot). An
 * unknown start time on either side is NOT proof and returns false, so the
 * caller keeps the #1686 "a live pid is never signaled" stance.
 *
 * The comparison is between two clocks: the shellper's own `Date.now()` at
 * startup (recorded in the row) and the OS view from `getProcessStartTime`
 * (`ps -o lstart` on macOS; boot time plus `/proc/<pid>/stat`'s starttime on
 * Linux, never the `/proc/<pid>` ctime, Issue #2109; both truncated to the
 * second). `PID_REUSE_TOLERANCE_MS` is the skew budget between them, not a
 * magic number. Skew past it gives a false "reused" verdict, which now deletes
 * the row instead of keeping and retrying it. That is bounded: nothing is
 * signaled, and `reconnectSession` applies the same check, so such a row could
 * never be reconnected anyway.
 */
export async function isShellperPidReused(pid: number, recordedStartTime: number | null): Promise<boolean> {
  if (recordedStartTime === null) return false;
  const actualStartTime = await getProcessStartTime(pid);
  return actualStartTime !== null && Math.abs(actualStartTime - recordedStartTime) > PID_REUSE_TOLERANCE_MS;
}

/**
 * Issue #1149: true when the recorded failing-exit timestamps amount to a
 * crash loop (>= CRASH_LOOP_THRESHOLD failures inside the trailing
 * CRASH_LOOP_WINDOW_MS ending at `now`). Pure so the policy is testable
 * without spawning processes.
 */
export function isCrashLooping(failingExitTimes: number[], now: number): boolean {
  let recent = 0;
  for (const t of failingExitTimes) {
    if (now - t <= CRASH_LOOP_WINDOW_MS) {
      recent++;
    }
  }
  return recent >= CRASH_LOOP_THRESHOLD;
}

/**
 * Ring buffer for stderr lines. Retains the last `maxLines` lines,
 * each truncated at `maxLineLength` chars. Non-UTF-8 bytes (decoded as
 * U+FFFD by Node) are replaced with '?'.
 */
export class StderrBuffer {
  private lines: string[] = [];
  private partial = '';
  readonly maxLines: number;
  readonly maxLineLength: number;

  constructor(maxLines = 500, maxLineLength = 10000) {
    this.maxLines = maxLines;
    this.maxLineLength = maxLineLength;
  }

  /** Push a chunk of UTF-8 text, splitting on newlines. */
  push(chunk: string): void {
    // Replace U+FFFD (invalid UTF-8 replacement char) with '?'
    const cleaned = chunk.replace(/\uFFFD/g, '?');
    const parts = (this.partial + cleaned).split('\n');
    // Last element is the incomplete line (or '' if chunk ends with \n)
    this.partial = parts.pop()!;
    for (const line of parts) {
      const truncated = line.length > this.maxLineLength ? line.slice(0, this.maxLineLength) : line;
      this.lines.push(truncated);
      if (this.lines.length > this.maxLines) {
        this.lines.shift();
      }
    }
  }

  /** Flush the partial line (if any) into the buffer. */
  flush(): void {
    if (this.partial) {
      const truncated = this.partial.length > this.maxLineLength
        ? this.partial.slice(0, this.maxLineLength)
        : this.partial;
      this.lines.push(truncated);
      if (this.lines.length > this.maxLines) {
        this.lines.shift();
      }
      this.partial = '';
    }
  }

  /** Get all buffered lines. */
  getLines(): string[] {
    return [...this.lines];
  }

  /** Whether the buffer has any content (including partial). */
  hasContent(): boolean {
    return this.lines.length > 0 || this.partial.length > 0;
  }
}

interface ManagedSession {
  client: IShellperClient;
  /** The shellper's endpoint: a socket path (POSIX) or pipe name (Windows). */
  socketPath: string;
  /** The shellper's stderr log, decoupled from the endpoint (Spec 1658). */
  logPath: string;
  /** The id the shellper was created with; reported in its WELCOME on Windows. */
  shellperSessionId: string;
  /** Per-session connection secret (Windows only; null on POSIX). */
  secret: string | null;
  pid: number;
  startTime: number;
  options: CreateSessionOptions;
  restartCount: number;
  restartResetTimer: ReturnType<typeof setTimeout> | null;
  /** Timestamps of nonzero-code exits, pruned to CRASH_LOOP_WINDOW_MS (Issue #1149). */
  failingExitTimes: number[];
  stderrBuffer: StderrBuffer | null;
  stderrStream: Readable | null;
  stderrTailLogged: boolean;
  /** Consecutive close-triggered recovery rounds without a stable connection (#1198). */
  recoveryRounds: number;
  /** Epoch of the last successful in-place reconnect, for the stability reset (#1198). */
  lastRecoveryAt: number;
  /** Epoch of the most recent (re)spawn, for #1264's fast-clean-exit guard. */
  lastSpawnAt: number;
  /** Consecutive clean exits too fast to be a user gesture (#1264). */
  fastCleanExits: number;
}

/**
 * Client credentials for a session: none on POSIX (null secret); on Windows the
 * secret plus the WELCOME identity to expect (Spec 1658).
 */
function clientAuthFor(secret: string | null, shellperSessionId: string, shellperPid: number): ShellperClientAuth | null {
  if (secret === null) {
    return null;
  }
  return { secret, expectedSessionId: shellperSessionId, expectedShellperPid: shellperPid };
}

/**
 * Spec 1658 Phase 3b: the most a session create waits for its job assign
 * (a cold helper's start plus the request), leaving the shellper's PTY-less
 * deadline room for the connect. Past it, the session starts without a job.
 */
export const JOB_ASSIGN_BUDGET_MS = DEFER_PTY_DEADLINE_MS - 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SessionManager extends EventEmitter {
  private sessions = new Map<string, ManagedSession>();
  private readonly log: (msg: string) => void;
  private loggedNoJobHelper = false;

  constructor(private readonly config: SessionManagerConfig) {
    super();
    this.log = config.logger ?? (() => {});
  }

  /**
   * This instance's socket directory. Issue #1227: the husk sweep and fleet
   * observability route handlers need it to reuse the exact scope-marker
   * technique findShellperProcesses() uses, so they never touch (or count)
   * another Tower instance's shellpers.
   */
  get socketDir(): string {
    return this.config.socketDir;
  }

  /**
   * Spawn a new shellper process and connect to it.
   * Returns the connected client.
   */
  async createSession(opts: CreateSessionOptions): Promise<IShellperClient> {
    const socketPath = shellperTransport().resolveEndpoint(this.config.socketDir, opts.sessionId);
    this.log(`Creating session ${opts.sessionId}: command=${opts.command}, socket=${socketPath}`);

    // Issue #2389: a launch the shellper's PTY cannot start (on Windows, a `cmd.exe` line past
    // its limit) fails here with its reason, before a shellper exists to fail in its own log.
    // The relaunch SPAWN frames below are not checked: one that fails does so in the shellper.
    ptyCommand(opts.command, opts.args, withPtyTerminalType(opts.env));

    // Ensure socket directory exists with 0700 permissions (it also holds the
    // shellper logs on Windows)
    fs.mkdirSync(this.config.socketDir, { recursive: true, mode: 0o700 });

    // Redirect shellper stderr to a log file instead of a pipe.
    // Using 'pipe' for stderr creates a parent→child pipe dependency: when Tower
    // exits, the pipe breaks, and the async EPIPE error on process.stderr crashes
    // the shellper (Bugfix #324). A file FD has no such dependency.
    const stderrLogPath = shellperLogPath(socketPath, this.config.socketDir, opts.sessionId);

    // Clean up any stale socket file
    this.cleanupEndpoint(socketPath, stderrLogPath);

    // Spec 1658: a Windows shellper's pipe is gated on a per-session secret.
    // It travels in the shellper's environment, never its argv.
    const secret = shellperTransport().mintSecret();
    const shellperEnv = sanitizeAgentEnv(process.env);
    if (secret !== null) {
      shellperEnv[SHELLPER_SECRET_ENV] = secret;
    }

    // #1697: what the shellper acts on goes over its standard input, never its
    // command line, which every `ps` shows: the argument list and environment can
    // hold secrets, and on Windows they made the line too long to start.
    const launch: ShellperLaunch = {
      command: opts.command,
      args: opts.args,
      cwd: opts.cwd,
      // Issue #1920: the PTY child's TERM must name the terminal it runs in (see
      // withPtyTerminalType). Applied here and at both relaunch SPAWN frames below,
      // the only three places a shellper is told what env to give its child.
      env: withPtyTerminalType(opts.env),
      cols: opts.cols,
      rows: opts.rows,
    };
    // The command line carries only what identifies the process to readers of the
    // process table (`shellperCommandLineConfig`'s allowlist); the shellper acts on
    // none of its copies of the launch. On Windows the pipe name does not contain
    // the socket directory, so it is carried as its own field, the Tower-instance
    // scope marker.
    const identity: ShellperIdentity = { socketPath };
    if (secret !== null) {
      identity.socketDir = this.config.socketDir;
      identity.sessionId = opts.sessionId;
      // Phase 3b: the PTY waits for our HELLO, so the job is in place first.
      identity.deferPty = true;
    }
    const shellperConfig = shellperCommandLineConfig(identity, launch);
    let stderrFd: number | null = null;
    try {
      stderrFd = fs.openSync(stderrLogPath, 'a');
    } catch {
      // Fall back to /dev/null if log file can't be opened
    }

    // Issue #1219: the shellper daemon outlives Tower, so anything in its env at
    // spawn time persists across Tower restarts. Scrub Claude Code session markers
    // here too — the agent PTY's env is set explicitly above, but a marker-carrying
    // shellper is still a marker-carrying ancestor for anything else it starts.
    const child = cpSpawn(this.config.nodeExecutable, [this.config.shellperScript, shellperConfig], {
      detached: true,
      // Spec 1658: no console window for the detached shellper (ignored on POSIX).
      windowsHide: true,
      env: shellperEnv,
      stdio: ['pipe', 'pipe', stderrFd ?? 'ignore'],
    });
    // A shellper that ends before reading its launch fails below, by its exit.
    writeShellperLaunch(child.stdin, launch, (err) => {
      this.log(`Session ${opts.sessionId}: the launch could not be written to the shellper: ${err.message}`);
    });

    // Close our copy of the stderr log FD — child has its own after fork
    if (stderrFd !== null) {
      try { fs.closeSync(stderrFd); } catch { /* ignore */ }
    }

    // Read PID + startTime from stdout
    let info: { pid: number; startTime: number };
    try {
      info = await this.readShellperInfo(child, stderrLogPath);
    } catch (err) {
      this.log(`Session ${opts.sessionId} creation failed: ${(err as Error).message}`);
      // Kill orphaned child process using handle (not PID — may not be available yet)
      try { child.kill('SIGKILL'); } catch { /* already dead or no permission */ }
      this.cleanupEndpoint(socketPath, stderrLogPath);
      throw err;
    }
    child.unref();

    // Post-spawn setup with rollback: if anything fails after the shellper
    // is spawned, kill the orphaned process and clean up the socket.
    let client: ShellperClient;
    try {
      // Wait briefly for socket to be ready
      await waitForEndpoint(socketPath);

      // Windows: put the shellper in its job before the HELLO that spawns its PTY.
      if (secret !== null) await this.assignSessionJob(opts.sessionId, info.pid);

      // Connect client
      client = new ShellperClient(socketPath, 'tower', clientAuthFor(secret, opts.sessionId, info.pid));
      await client.connect();
    } catch (err) {
      // Rollback: kill the orphaned shellper process
      this.log(`Session ${opts.sessionId} creation failed: ${(err as Error).message}`);
      try { process.kill(info.pid, 'SIGKILL'); } catch { /* already dead */ }
      this.cleanupEndpoint(socketPath, stderrLogPath);
      throw err;
    }

    const session: ManagedSession = {
      client,
      socketPath,
      logPath: stderrLogPath,
      shellperSessionId: opts.sessionId,
      secret,
      pid: info.pid,
      startTime: info.startTime,
      options: opts,
      restartCount: 0,
      restartResetTimer: null,
      failingExitTimes: [],
      stderrBuffer: null, // stderr goes to file, not pipe (Bugfix #324)
      stderrStream: null,
      stderrTailLogged: false,
      recoveryRounds: 0,
      lastRecoveryAt: 0,
      lastSpawnAt: Date.now(),
      fastCleanExits: 0,
    };

    this.sessions.set(opts.sessionId, session);
    this.log(`Session ${opts.sessionId} created: pid=${info.pid}`);

    this.wireClientEvents(opts.sessionId, session);

    // Start restart reset timer if configured
    if (opts.restartOnExit) {
      this.startRestartResetTimer(session);
    }

    return client;
  }

  /**
   * Subscribe to a session client's lifecycle events (exit, error, close) and
   * set up auto-restart when configured. Called on session creation, on
   * reconnection after a Tower restart, and again for the replacement client
   * after an in-place reconnect (#1198), so all three paths behave identically.
   */
  private wireClientEvents(sessionId: string, session: ManagedSession): void {
    const client = session.client;

    // Forward exit events and clean up dead sessions
    client.on('exit', (exitInfo: ExitMessage) => {
      this.log(`Session ${sessionId} exited (code=${exitInfo.code})`);
      this.logStderrTail(sessionId, session, exitInfo.code ?? -1);
      this.emit('session-exit', sessionId, exitInfo);
      // If not auto-restarting, remove the dead session from the map
      // so listSessions() doesn't report it and cleanupStaleSockets()
      // can clean its socket file.
      if (!session.options.restartOnExit) {
        this.removeDeadSession(sessionId);
      }
    });

    client.on('error', (err: Error) => {
      this.emit('session-error', sessionId, err);
    });

    client.on('frame-skipped', (info: { type: number; size: number }) => {
      this.log(`Session ${sessionId} skipped oversized frame (type=${info.type}, ${info.size} bytes)`);
    });

    // #1215: surfaces when waitForReplay() actually burned its timeout
    // instead of getting a REPLAY frame — observability for the next
    // shellper/Tower protocol-behavior skew, so it shows up in logs
    // instead of presenting as unexplained adoption lag.
    client.on('replay-timeout', (info: { alwaysSendsReplay: boolean; timeoutMs: number }) => {
      this.log(`Session ${sessionId} waitForReplay timed out after ${info.timeoutMs}ms (alwaysSendsReplay=${info.alwaysSendsReplay})`);
    });

    // Socket closed without an EXIT frame. Historically treated as "shellper
    // crashed", but #1198 showed it also fires for a transient socket error
    // against a perfectly healthy shellper, so try to reconnect in place
    // before declaring the session dead.
    client.on('close', () => {
      if (!this.sessions.has(sessionId)) return;
      // A replaced client's stale wiring must not trigger recovery again.
      if (session.client !== client) return;
      this.log(`Session ${sessionId} shellper connection lost unexpectedly`);
      this.recoverSession(sessionId, session).catch((err) => {
        this.log(`Session ${sessionId} recovery failed unexpectedly: ${(err as Error).message}`);
        this.declareSessionDead(sessionId, session);
      });
    });

    if (session.options.restartOnExit) {
      this.setupAutoRestart(session, sessionId);
    }
  }

  /**
   * #1198: attempt to re-establish a session's shellper connection after an
   * unexpected socket close. The shellper protocol is built for reconnection
   * (that is how sessions survive Tower restarts), so a transient socket
   * error must not tear down a healthy shellper: doing so unlinks the live
   * socket and orphans the process. Falls through to the historical
   * dead-session path when the process is gone or every attempt fails.
   */
  private async recoverSession(sessionId: string, session: ManagedSession): Promise<void> {
    if (Date.now() - session.lastRecoveryAt > RECONNECT_STABILITY_MS) {
      session.recoveryRounds = 0;
    }
    session.recoveryRounds++;

    if (session.recoveryRounds > MAX_RECOVERY_ROUNDS) {
      this.log(`Session ${sessionId} gave up reconnecting after ${MAX_RECOVERY_ROUNDS} unstable recovery rounds`);
      this.declareSessionDead(sessionId, session);
      return;
    }

    for (let attempt = 0; attempt < RECONNECT_BACKOFF_MS.length; attempt++) {
      await sleep(RECONNECT_BACKOFF_MS[attempt]);
      // The session may have been killed or shut down while we waited.
      if (this.sessions.get(sessionId) !== session) return;
      if (!(await this.canReachShellper(session))) {
        break;
      }

      const client = new ShellperClient(
        session.socketPath,
        'tower',
        clientAuthFor(session.secret, session.shellperSessionId, session.pid),
      );
      try {
        await client.connect();
      } catch (err) {
        this.log(`Session ${sessionId} reconnect attempt ${attempt + 1}/${RECONNECT_BACKOFF_MS.length} failed: ${(err as Error).message}`);
        // Spec 1658: a verified identity mismatch will not heal with retries.
        if (err instanceof ShellperIdentityError) {
          break;
        }
        continue;
      }

      if (this.sessions.get(sessionId) !== session) {
        // Killed while we were connecting
        client.disconnect();
        return;
      }

      session.client = client;
      session.lastRecoveryAt = Date.now();
      this.wireClientEvents(sessionId, session);
      this.log(`Session ${sessionId} shellper connection re-established (round ${session.recoveryRounds}, attempt ${attempt + 1})`);
      this.emit('session-reconnected', sessionId, client);
      return;
    }

    this.declareSessionDead(sessionId, session);
  }

  /**
   * Whether the session's recorded shellper process is still the one running
   * under its PID: alive, and with a matching start time (guards PID reuse).
   *
   * On Windows (Spec 1658) start time is not the identity proof; the
   * authenticated WELCOME is, and every reconnect verifies it. Here, liveness is
   * the cheap precondition.
   */
  private async isShellperProcessCurrent(session: ManagedSession): Promise<boolean> {
    if (!this.isProcessAlive(session.pid)) return false;
    return shellperTransport().isProcessCurrent(session.pid, session.startTime);
  }

  /**
   * Whether an in-place reconnect can possibly succeed: the shellper process
   * is current (alive, same start time) and its socket file still exists.
   */
  private async canReachShellper(session: ManagedSession): Promise<boolean> {
    if (!(await this.isShellperProcessCurrent(session))) return false;
    return endpointMayExist(session.socketPath);
  }

  /**
   * The historical unexpected-death path: remove the session, clean up its
   * socket, and emit 'session-error' so the Tower layer can log the loss.
   */
  private declareSessionDead(sessionId: string, session: ManagedSession): void {
    if (this.sessions.get(sessionId) !== session) return;
    this.log(`Session ${sessionId} shellper disconnected unexpectedly`);
    this.logStderrTail(sessionId, session, -1);
    this.removeUnreachableSession(sessionId);
    this.emit('session-error', sessionId, new Error('Shellper disconnected unexpectedly'));
  }

  /**
   * Reconnect to an existing shellper process after Tower restart.
   *
   * POSIX validates that the PID is alive and its start time matches. Windows
   * (Spec 1658) validates that the PID is alive, then connects with the row's
   * secret and verifies the WELCOME names the row's session and shellper PID.
   *
   * Returns the connected client; `null` when the shellper is dead or the
   * attempt failed for a reason that may be transient; or an identity-refused
   * result when the endpoint provably does not belong to this session.
   */
  async reconnectSession(
    sessionId: string,
    socketPath: string,
    pid: number,
    startTime: number,
    restartOptions?: ReconnectRestartOptions,
    auth?: ReconnectAuth,
  ): Promise<ReconnectResult> {
    this.log(`Reconnecting session ${sessionId}: pid=${pid}, socket=${socketPath}`);

    // Check if process is alive
    if (!this.isProcessAlive(pid)) {
      this.log(`Session ${sessionId} reconnect failed: process ${pid} is dead`);
      return null;
    }

    const refuse = (reason: string): ReconnectIdentityRefused => {
      this.log(`Session ${sessionId} reconnect refused: ${reason}`);
      return { identityRefused: true, reason };
    };

    // The pre-connect gate: POSIX checks the start time and the socket file;
    // Windows needs the row's secret and session id (Spec 1658).
    const admission = await shellperTransport().admitReconnect({
      sessionId,
      socketPath,
      pid,
      startTime,
      auth,
      log: (message) => this.log(message),
    });
    if (!admission.admitted) {
      if (admission.refusal !== null) {
        return refuse(admission.refusal);
      }
      return null;
    }
    const { secret, shellperSessionId } = admission;

    // Connect client
    const client = new ShellperClient(socketPath, 'tower', clientAuthFor(secret, shellperSessionId, pid));
    try {
      await client.connect();
    } catch (err) {
      if (err instanceof ShellperIdentityError) {
        return refuse(err.message);
      }
      // On Windows a missing pipe means no shellper, so the live PID is someone else's.
      const refusal = shellperTransport().connectErrorRefusal(err, socketPath);
      if (refusal !== null) {
        return refuse(refusal);
      }
      this.log(`Session ${sessionId} reconnect failed: connect error: ${(err as Error).message}`);
      return null;
    }

    const hasRestart = !!restartOptions;
    const session: ManagedSession = {
      client,
      socketPath,
      logPath: shellperLogPath(socketPath, this.config.socketDir, shellperSessionId),
      shellperSessionId,
      secret,
      pid,
      startTime,
      options: {
        sessionId,
        command: restartOptions?.command ?? '',
        args: restartOptions?.args ?? [],
        cwd: restartOptions?.cwd ?? '',
        env: restartOptions?.env ?? {},
        ...defaultSessionOptions({
          restartOnExit: hasRestart,
          restartDelay: restartOptions?.restartDelay,
          maxRestarts: restartOptions?.maxRestarts,
          restartResetAfter: restartOptions?.restartResetAfter,
        }),
        crashLoopFallback: restartOptions?.crashLoopFallback,
        // #1264: must be carried across reconnect. A reconnected architect's
        // args already contain `--resume` (baked by the #832 restart
        // resolution), so dropping the factory here would make every clean exit
        // after a Tower restart relaunch INTO the conversation the user just
        // quit — the exact thing the fix exists to prevent.
        freshLaunch: restartOptions?.freshLaunch,
        // #2066: carried for the same reason — a clean-exit rerun after a Tower
        // restart pins a new conversation id, which a later crash must resume.
        crashRelaunch: restartOptions?.crashRelaunch,
      },
      restartCount: 0,
      restartResetTimer: null,
      failingExitTimes: [],
      stderrBuffer: null,
      stderrStream: null,
      stderrTailLogged: false,
      recoveryRounds: 0,
      lastRecoveryAt: 0,
      lastSpawnAt: Date.now(),
      fastCleanExits: 0,
    };

    this.sessions.set(sessionId, session);
    this.log(`Session ${sessionId} reconnected: pid=${pid}`);

    this.wireClientEvents(sessionId, session);

    // Start restart reset timer if auto-restart is enabled
    if (hasRestart) {
      this.startRestartResetTimer(session);
    }

    return client;
  }

  /**
   * The map key of the session held under `id`, which may be the key itself or
   * the session's shellper session id; null when no session matches either.
   *
   * Issue #2176: the two are the same for a session this manager created, but a
   * session reconnected after a Tower restart is held under the id Tower passed
   * to `reconnectSession` (its terminal id), while Tower's PtySession carries the
   * shellper session id. A lookup by that id alone missed the session.
   */
  private resolveSessionKey(id: string): string | null {
    if (this.sessions.has(id)) return id;
    for (const [key, session] of this.sessions) {
      if (session.shellperSessionId === id) return key;
    }
    return null;
  }

  /** Whether a session is held under `id`: its map key or its shellper session id. */
  holdsSession(id: string): boolean {
    return this.resolveSessionKey(id) !== null;
  }

  /**
   * Kill a session for good: remove it from the map first, so its auto-restart
   * cannot relaunch anything, then tear down its process tree. On POSIX that
   * signals every process the teardown recorded (#1813), SIGKILLs what is left
   * after 5s, and waits up to 7s for all of it; on Windows it kills the tree
   * through the session's job. Cleans up socket file. `id` is the session's map key or its shellper
   * session id (see `resolveSessionKey`).
   *
   * Resolves true once the shellper process has exited; false when no session
   * is held under `id` (nothing was signalled) or the process outlived the kill.
   */
  async killSession(id: string): Promise<boolean> {
    const sessionId = this.resolveSessionKey(id);
    if (sessionId === null) return false;
    const session = this.sessions.get(sessionId)!;

    this.log(`Killing session ${sessionId}: pid=${session.pid}`);

    // Clear restart timer
    if (session.restartResetTimer) {
      clearTimeout(session.restartResetTimer);
      session.restartResetTimer = null;
    }

    // Disable auto-restart by removing the session from the map before killing
    this.sessions.delete(sessionId);

    let ended: boolean;
    if (isWindows()) {
      // A Windows SIGTERM is a hard kill, so the shellper never gets to stop
      // its PTY child; tear the whole tree down instead (Spec 1658).
      ended = await this.killWindowsSessionTree(sessionId, session.pid, session.startTime, session.shellperSessionId);
    } else {
      ended = await this.killPosixSessionTree(sessionId, session.pid);
    }

    // Log exit and stderr tail if available
    if (ended) {
      this.log(`Session ${sessionId} exited (code=-1)`);
    } else {
      this.log(`Session ${sessionId}: shellper pid=${session.pid} is still running after the kill`);
    }
    this.logStderrTail(sessionId, session, -1);

    // Disconnect client
    session.client.disconnect();

    // Clean up socket file
    this.cleanupEndpoint(session.socketPath, session.logPath);
    return ended;
  }

  /**
   * Put a new Windows shellper in the per-session Job Object (Spec 1658 Phase
   * 3b). Never throws: without a job the session still starts, and teardown
   * falls back to the snapshot kill. Helper-wide degradation (cannot bind,
   * timeouts, restarts spent) is logged once by the helper; a refusal for this
   * session alone (the name already exists, a Win32 failure) is logged here.
   */
  private async assignSessionJob(sessionId: string, shellperPid: number): Promise<void> {
    let helper: WindowsJobHelper | null = getTowerJobHelper();
    if (this.config.jobHelper) helper = this.config.jobHelper();
    if (!helper) {
      if (!this.loggedNoJobHelper) {
        this.loggedNoJobHelper = true;
        this.log('No job helper: Windows sessions start without a per-session job');
      }
      return;
    }
    let budgetTimer: ReturnType<typeof setTimeout> | undefined;
    const overBudget = new Promise<JobAssignOutcome>((resolve) => {
      budgetTimer = setTimeout(() => {
        resolve({ assigned: false, reason: `no job assigned within ${JOB_ASSIGN_BUDGET_MS}ms`, helperFailure: false });
      }, JOB_ASSIGN_BUDGET_MS);
    });
    const outcome = await Promise.race([helper.assign(sessionJobName(sessionId), shellperPid), overBudget]);
    clearTimeout(budgetTimer);
    if (!outcome.assigned && !outcome.helperFailure) {
      this.log(`Session ${sessionId}: started without a job object: ${outcome.reason}`);
    }
  }

  /**
   * Windows teardown of a shellper and everything under it, waiting up to 5s.
   * Resolves whether the tree exited; after a failed teardown, whether the
   * shellper itself is gone.
   */
  private async killWindowsSessionTree(sessionId: string, pid: number, startTime: number, shellperSessionId: string): Promise<boolean> {
    try {
      const { snapshot, jobError } = await killSessionTree(pid, { rootStartTime: startTime, jobName: sessionJobName(shellperSessionId) });
      if (jobError !== undefined) this.log(`Session ${sessionId}: ${jobError}`);
      if (!(await waitForTreeExit(pid, snapshot, 5000))) {
        this.log(`Session ${sessionId}: processes still alive 5s after tree teardown of pid=${pid}`);
        return false;
      }
      return true;
    } catch (err) {
      this.log(`Session ${sessionId}: ${(err as Error).message}`);
      return !this.isProcessAlive(pid);
    }
  }

  /**
   * POSIX teardown of a shellper and everything under it (#1813). The PTY child
   * runs in a session of its own, outside the shellper's process group, so the
   * tree teardown signals it and every other descendant too: SIGTERM, then
   * SIGKILL after 5s to whatever is still the process recorded, waiting up to
   * 7s for all of it. Resolves whether the shellper exited; processes of its
   * tree still running are logged.
   */
  private async killPosixSessionTree(sessionId: string, pid: number): Promise<boolean> {
    // Never this process's own tree, as cleanup and the orphan sweep refuse it too.
    if (pid === process.pid) {
      this.log(`Session ${sessionId}: pid ${pid} is this process; not signalled`);
      return false;
    }
    let snapshot: TreeSnapshot = { rootPid: pid, members: [] };
    // The SIGKILL is for a tree still running after 5s: once the wait sees it gone, it is called off.
    const escalation = new AbortController();
    try {
      ({ snapshot } = await killSessionTree(pid, { fallbackToPid: true, escalateAfterMs: 5000, cancelEscalation: escalation.signal }));
    } catch (err) {
      this.log(`Session ${sessionId}: ${(err as Error).message}`);
    }
    const ended = await waitForTreeExit(pid, snapshot, 7000);
    escalation.abort();
    if (ended) return true;
    this.log(`Session ${sessionId}: processes still alive 7s after tree teardown of pid=${pid}`);
    return !this.isProcessAlive(pid);
  }

  /**
   * List all active sessions.
   */
  listSessions(): Map<string, IShellperClient> {
    const result = new Map<string, IShellperClient>();
    for (const [id, session] of this.sessions) {
      result.set(id, session.client);
    }
    return result;
  }

  /**
   * Get session metadata for a session. `shellperSessionId` and `secret` are
   * persisted with the row so a Windows reconnect can authenticate (Spec 1658);
   * `secret` is null on POSIX.
   */
  getSessionInfo(sessionId: string): {
    pid: number;
    startTime: number;
    socketPath: string;
    shellperSessionId: string;
    secret: string | null;
  } | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return {
      pid: session.pid,
      startTime: session.startTime,
      socketPath: session.socketPath,
      shellperSessionId: session.shellperSessionId,
      secret: session.secret,
    };
  }

  /**
   * Scan socket directory for stale sockets (no live process).
   * A socket is stale if nothing is listening on it (connection refused).
   * Returns the number of sockets cleaned up.
   */
  async cleanupStaleSockets(): Promise<number> {
    let cleaned = 0;
    let files: string[];
    try {
      files = fs.readdirSync(this.config.socketDir);
    } catch {
      return 0;
    }

    for (const file of files) {
      if (!file.startsWith('shellper-') || !file.endsWith('.sock')) continue;

      const fullPath = path.join(this.config.socketDir, file);

      // Safety: reject symlinks
      try {
        const stat = fs.lstatSync(fullPath);
        if (stat.isSymbolicLink()) continue;
        if (!stat.isSocket()) continue;
      } catch {
        continue;
      }

      // Extract session ID from filename: shellper-{sessionId}.sock
      const sessionId = file.replace('shellper-', '').replace('.sock', '');

      // Skip if we have an active session for this
      if (this.sessions.has(sessionId)) continue;

      // Probe the socket: try connecting to see if a shellper is alive.
      // If connection is refused, the socket is stale and safe to delete.
      // If connection succeeds, a shellper is still running — leave it alone.
      const isAlive = await this.probeSocket(fullPath);
      if (isAlive) continue;

      // No live process — it's stale
      try {
        fs.unlinkSync(fullPath);
        cleaned++;
      } catch {
        // Permission error or already gone
      }
      // Also clean up companion stderr log file (Bugfix #324)
      const logPath = fullPath.replace('.sock', '.log');
      try { fs.unlinkSync(logPath); } catch { /* ignore */ }
    }

    if (cleaned > 0) {
      this.log(`Cleaned ${cleaned} stale sockets`);
    }
    return cleaned;
  }

  /**
   * Test if a shellper endpoint has a listener by attempting a brief connection.
   * Returns true if connection succeeds, false if refused/timed out.
   */
  private probeSocket(socketPath: string): Promise<boolean> {
    return probeEndpoint(socketPath);
  }

  /**
   * Bugfix #341: Kill orphaned shellper-main.js processes.
   *
   * Finds shellper-main.js processes scoped to THIS Tower instance's socketDir
   * and kills any whose PIDs are NOT in the active sessions map. This catches
   * shellpers that lost their socket file but are still running (reparented to
   * init/launchd).
   *
   * IMPORTANT: Only kills shellpers belonging to this instance (identified by
   * socketDir in their command line args). Other Tower instances' shellpers
   * are left untouched.
   *
   * Safety: Before killing, probes the shellper's socket. If the socket is
   * responsive, the shellper is serving a live session that this Tower lost
   * track of (e.g., SQLite was corrupt/empty during reconciliation). In that
   * case, the shellper is NOT killed — reality (live socket) trumps SQLite.
   *
   * Returns the number of orphans killed, or -1 if the sweep was abandoned
   * because it exceeded `timeoutMs` (Bugfix #1685) — the caller logs a WARN and
   * proceeds; the next startup retries the sweep.
   */
  async killOrphanedShellpers(timeoutMs = orphanSweepBudgetMs()): Promise<number> {
    const activePids = new Set<number>();
    for (const session of this.sessions.values()) {
      activePids.add(session.pid);
    }

    let killed = 0;

    // Bugfix #1685: bound the sweep against a wall-clock deadline and cancel
    // COOPERATIVELY, so it can never keep running (and killing) in the
    // background past its budget. The `ps` scan hangs on a flooded/wedged
    // process table (the field trigger) and the per-orphan socket probes are
    // sequential (up to 2s each), so an unbounded sweep stalls startup for
    // minutes. The sweep is hygiene, not correctness: once the budget is spent
    // we stop and return -1, and the next Tower start retries it.
    const deadline = Date.now() + Math.max(0, timeoutMs);

    // The `ps` scan is a single await with no inner loop to break out of, so
    // bound its wait explicitly. It performs no kills, so abandoning it is safe.
    let entries: Array<{ pid: number; socketPath?: string; creationTime?: number; jobName?: string }>;
    try {
      const remaining = deadline - Date.now();
      const scan = await this.withDeadline(
        // Give the execFile child ~1s of headroom over `withDeadline` so the
        // wrapper (not execFile) is what wins on a wedged scan — otherwise a
        // timed-out `ps` resolves to `[]` and the sweep would log a false
        // "0 killed" success instead of the WARN. execFile's own timeout then
        // serves purely to reap the `ps` child. On Windows the census has its
        // own fixed timeout, shorter than the Windows budget, and a timed-out
        // census rejects rather than resolving to `[]`, so the same holds there.
        this.findShellperProcesses(remaining + 1_000),
        remaining,
      );
      if (!scan.ok) return -1;  // process-table scan exceeded the budget
      entries = scan.value;
    } catch (err) {
      // `ps` not available or failed — non-fatal, matching pre-#1685 behavior.
      // On Windows the census reports its failure (Spec 1658): say that the
      // sweep did not run rather than look like a clean table.
      if (isWindows()) {
        this.log(`Orphan shellper sweep disabled: ${(err as Error).message}`);
      }
      return 0;
    }

    for (const { pid, socketPath, creationTime, jobName } of entries) {
      // Cooperative cancellation: stop at the deadline rather than continue.
      // Because we STOP here (no background tail), a bounded sweep never kills
      // past its budget, so it cannot race a session created after startup.
      if (Date.now() >= deadline) return -1;
      if (pid === process.pid) continue;  // Don't kill ourselves
      if (activePids.has(pid)) continue;  // Known active session

      // Safety: before killing, probe the socket to check if the shellper
      // is serving a live session that this Tower instance lost track of
      // (e.g., SQLite was corrupt/empty during reconciliation). Bound the probe
      // by the remaining budget so a single slow probe cannot push a kill past
      // the deadline; if the budget is spent mid-probe, abandon WITHOUT killing
      // (we can no longer confirm the socket is dead, and we are out of time).
      if (socketPath) {
        const probe = await this.withDeadline(this.probeSocket(socketPath), deadline - Date.now());
        if (!probe.ok) return -1;
        if (probe.value) {
          this.log(`Orphan pid=${pid} has responsive socket ${socketPath} — skipping kill`);
          continue;
        }
      }

      this.log(`Killing orphaned shellper process: pid=${pid}`);
      // Kill the session tree (shellper + its PTY child) to prevent orphaned
      // PTY processes. Shellper is spawned with detached:true, so on POSIX it
      // is a process group leader; if the group signal fails (already dead or
      // permission error), the individual PID is tried.
      try {
        const { signaled, jobError } = await killSessionTree(pid, { fallbackToPid: true, rootStartTime: creationTime, jobName });
        if (jobError !== undefined) this.log(`Orphan pid=${pid}: ${jobError}`);
        if (signaled) killed++;
      } catch (err) {
        this.log(`Orphan pid=${pid}: ${(err as Error).message}`);
        // The table could not be read, but the shellper's group was still signalled.
        if (err instanceof TreeTableUnreadableError && err.signaled) killed++;
      }
    }

    if (killed > 0) {
      this.log(`Killed ${killed} orphaned shellper process(es)`);
    }
    return killed;
  }

  /**
   * Await `p`, but give up after `ms` and report `{ ok: false }` rather than
   * block indefinitely (Bugfix #1685). A rejection from `p` is propagated so the
   * caller can tell "failed" from "timed out". `p` may still settle later — the
   * caller must ensure abandoning it is safe.
   */
  private withDeadline<T>(p: Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; resolve({ ok: false }); }
      }, Math.max(0, ms));
      p.then(
        (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ ok: true, value }); } },
        (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } },
      );
    });
  }

  /**
   * Find shellper-main.js processes belonging to THIS Tower instance.
   *
   * Reads the census (its argv table, then what each process runs) and keeps the shellpers (by what they run, #2201) whose socket is in
   * this instance's socketDir. Returns PID and socketPath (from the config
   * argument) for each match. A process with a shellper's line whose program
   * could not be read is named in the log and left alone.
   *
   * The socketPath is used by killOrphanedShellpers() to probe the socket
   * before killing — if the socket is responsive, the process is spared.
   *
   * Bugfix #1685: `ps` can hang on a flooded/wedged process table, so each
   * read is bounded by `timeoutMs` (execFile kills the child on overrun); a
   * timed-out or failed scan resolves to `[]` and is non-fatal.
   */
  private findShellperProcesses(timeoutMs = ORPHAN_SWEEP_TIMEOUT_MS): Promise<Array<{ pid: number; socketPath?: string; creationTime?: number; jobName?: string }>> {
    if (isWindows()) return this.findWindowsShellperProcesses();
    // `timeout: 0` disables execFile's timeout, so floor it at 1ms to keep the bound meaningful.
    return processes().strictCensus(Math.max(1, timeoutMs)).then((census) => {
      const results: Array<{ pid: number; socketPath?: string }> = [];
      // A shellper of this instance by what the process runs, with its socket directly in this
      // socketDir (`/run` never matches `/run2`). A process whose command line only mentions the
      // script or the directory is not one, nor is one that does not run node (#2201).
      for (const entry of census) {
        if (isUnreadShellperInScope(entry, this.config.socketDir)) {
          this.log(`Orphan scan: pid ${entry.pid} has a shellper's command line but what it runs could not be read; left running`);
          continue;
        }
        if (!isShellperInScope(entry, this.config.socketDir)) continue;
        results.push({ pid: entry.pid, socketPath: shellperSocketPath(entry) ?? undefined });
      }
      return results;
    }, () => []);
  }

  /**
   * Windows variant of `findShellperProcesses` (Spec 1658): the census, scoped
   * by the `socketDir` field of the shellper's JSON config, with the pipe name
   * decoded from it. A census failure rejects; the caller reports it. The
   * census carries its own timeout, and `killOrphanedShellpers` still bounds
   * the wait with its deadline.
   */
  private async findWindowsShellperProcesses(): Promise<Array<{ pid: number; socketPath?: string; creationTime?: number; jobName?: string }>> {
    const results: Array<{ pid: number; socketPath?: string; creationTime?: number; jobName?: string }> = [];
    for (const entry of await listProcessCensus()) {
      const config = shellperConfigOf(entry, true);
      if (config === null || !isShellperInScope(entry, this.config.socketDir)) continue;
      const socketPath = readJsonStringField(config, 'socketPath');
      const shellperSessionId = readJsonStringField(config, 'sessionId');
      const found: { pid: number; socketPath?: string; creationTime?: number; jobName?: string } = {
        pid: entry.pid,
        socketPath: socketPath ?? undefined,
        creationTime: entry.creationTime,
      };
      if (shellperSessionId) found.jobName = sessionJobName(shellperSessionId);
      results.push(found);
    }
    return results;
  }

  /**
   * Disconnect from all sessions without killing shellper processes.
   * Per spec: "When Tower intentionally stops, Tower closes its socket
   * connections to shellpers. Shellpers continue running."
   */
  shutdown(): void {
    for (const [id, session] of this.sessions) {
      if (session.restartResetTimer) {
        clearTimeout(session.restartResetTimer);
        session.restartResetTimer = null;
      }
      session.client.disconnect();
    }
    this.sessions.clear();
  }

  // --- Private helpers ---

  /**
   * Remove a dead session from the map, clear its timers, and clean up socket.
   * Called when a session exits naturally (no restart) or exhausts maxRestarts.
   */
  /**
   * Removal for sessions whose CHILD process ended (clean exit, or restart
   * exhaustion). The shellper deliberately lingers after its child exits to
   * serve late connections (#905), so it is a spent husk here: unlink the
   * socket unconditionally — that is what marks the lingering shellper
   * unresponsive so killOrphanedShellpers reaps it. Preserving the socket on
   * this path leaks an immortal empty shellper per exited session (#1198
   * e2e regression).
   */
  private removeDeadSession(sessionId: string): void {
    const session = this.detachSessionFromMap(sessionId);
    if (!session) return;
    this.cleanupEndpoint(session.socketPath, session.logPath);
  }

  /**
   * #1198: removal for sessions whose CONNECTION died (recovery exhausted or
   * shellper unreachable). Unlike the child-exit path, the shellper may
   * still host a live conversation, and unlinking a live shellper's socket
   * makes it unreachable AND flags it for the orphan sweeper's kill path —
   * so this path preserves the socket while the recorded process is current,
   * degrading to a recoverable orphan (re-adoptable, attachable), never a
   * killed live process.
   */
  private removeUnreachableSession(sessionId: string): void {
    const session = this.detachSessionFromMap(sessionId);
    if (!session) return;
    this.cleanupDeadSessionSocket(sessionId, session).catch((err) => {
      this.log(`Session ${sessionId} socket cleanup failed: ${(err as Error).message}`);
    });
  }

  private detachSessionFromMap(sessionId: string): ManagedSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    if (session.restartResetTimer) {
      clearTimeout(session.restartResetTimer);
      session.restartResetTimer = null;
    }
    this.sessions.delete(sessionId);
    return session;
  }

  /**
   * Socket cleanup for the connection-failure path: unlink only when the
   * recorded shellper process is gone. The check uses the same start-time
   * guard as reconnection, so a reused PID counts as "gone" and a dead
   * shellper's socket/log files do not leak. Async and best-effort by
   * design; the map mutation stays sync in the caller.
   */
  private async cleanupDeadSessionSocket(sessionId: string, session: ManagedSession): Promise<void> {
    if (await this.isShellperProcessCurrent(session)) {
      this.log(`Session ${sessionId} removed but shellper pid=${session.pid} is alive; preserving socket`);
      return;
    }
    // Socket paths are keyed by session id, so if a new session claimed this
    // id while we awaited (an in-process re-create/re-adopt), the path now
    // belongs to the new occupant — leave it alone. The caller already
    // deleted OUR map entry, so any present entry is a successor's.
    if (this.sessions.has(sessionId)) {
      return;
    }
    this.cleanupEndpoint(session.socketPath, session.logPath);
  }

  /** Remove a session's stale socket file (none for a pipe) and its stderr log. */
  private cleanupEndpoint(socketPath: string, logPath: string): void {
    removeStaleEndpoint(socketPath);
    // Also clean up the companion stderr log file (Bugfix #324)
    try {
      fs.unlinkSync(logPath);
    } catch {
      // Doesn't exist — fine
    }
  }

  private readShellperInfo(
    child: ReturnType<typeof cpSpawn>,
    stderrLogPath: string,
  ): Promise<{ pid: number; startTime: number }> {
    return new Promise((resolve, reject) => {
      let data = '';
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new Error(this.withShellperDiagnostics(message, data, stderrLogPath)));
      };
      const timeout = setTimeout(() => {
        fail('Timed out reading shellper info from stdout');
      }, 10_000);

      const parseInfo = (): { pid: number; startTime: number } | null => {
        try {
          const info = JSON.parse(data) as { pid: number; startTime: number };
          if (typeof info.pid !== 'number' || typeof info.startTime !== 'number') {
            return null;
          }
          return info;
        } catch {
          return null;
        }
      };

      // On Windows, resolve as soon as the complete info object has arrived
      // rather than on EOF (Spec 1658; see the transport). Our end of the pipe
      // is released once the info is in. POSIX keeps the EOF read below unchanged.
      const resolveOnData = shellperTransport().spawnInfoResolvesOnData;
      child.stdout!.on('data', (chunk: Buffer) => {
        data += chunk.toString();
        if (settled || !resolveOnData) return;
        const info = parseInfo();
        if (info) {
          settled = true;
          clearTimeout(timeout);
          child.stdout!.destroy();
          resolve(info);
        }
      });

      child.stdout!.on('end', () => {
        if (settled) return;
        const info = parseInfo();
        if (!info) {
          fail('Invalid shellper info JSON');
          return;
        }
        settled = true;
        clearTimeout(timeout);
        resolve(info);
      });

      child.on('error', (err) => {
        fail(err.message);
      });

      child.on('exit', (code) => {
        if (code !== null && code !== 0 && data === '') {
          fail(`Shellper exited with code ${code} before writing info`);
        }
      });
    });
  }

  private withShellperDiagnostics(message: string, stdout: string, stderrLogPath: string): string {
    const details: string[] = [message];
    const stdoutSnippet = this.safeDiagnosticSnippet(stdout);
    if (stdoutSnippet) {
      details.push(`stdout: ${stdoutSnippet}`);
    }

    const stderrTail = this.readTextTail(stderrLogPath, 4000);
    if (stderrTail) {
      details.push(`stderr log (${stderrLogPath}): ${stderrTail}`);
    }

    return details.join('\n');
  }

  private safeDiagnosticSnippet(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) return '';
    try {
      return JSON.stringify(this.redactDiagnosticValue(JSON.parse(trimmed))).slice(0, 1000);
    } catch {
      return '';
    }
  }

  private redactDiagnosticValue(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.redactDiagnosticValue(item));
    }
    if (!value || typeof value !== 'object') {
      return value;
    }

    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === 'env' || key === 'args') {
        result[key] = '[redacted]';
      } else {
        result[key] = this.redactDiagnosticValue(child);
      }
    }
    return result;
  }

  private readTextTail(filePath: string, maxChars: number): string {
    try {
      const content = fs.readFileSync(filePath, 'utf-8').trim();
      if (!content) return '';
      return content.length > maxChars ? content.slice(-maxChars) : content;
    } catch {
      return '';
    }
  }

  private isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private setupAutoRestart(session: ManagedSession, sessionId: string): void {
    session.client.on('exit', (exit: ExitMessage) => {
      // Check if session was removed (killed intentionally)
      if (!this.sessions.has(sessionId)) return;

      // Cancel the reset timer while the process is down — it should only
      // run while the process is alive, preventing restartResetAfter < restartDelay
      // from resetting the counter during downtime.
      if (session.restartResetTimer) {
        clearTimeout(session.restartResetTimer);
        session.restartResetTimer = null;
      }

      // Issue #1264: a clean exit ends the *harness*, not the session. The
      // shellper and terminal survive and the harness is rerun in the same PTY
      // with recovery disabled — a fresh conversation, because the user just
      // deliberately walked away from the old one. (#1241 ended the session
      // here instead, which made a double Ctrl-C unrecoverable without a manual
      // respawn; only an explicit kill via afx/UI/DELETE ends a session now.)
      //
      // This is NOT counted as a restart: it consumes no part of the
      // maxRestarts budget and never enters the crash-loop history. Those exist
      // to stop a *failing* process from spinning forever, and a user quitting
      // their agent is not a failure — a long-lived architect can easily do it
      // more times than the restart budget allows.
      if (isDeliberateExit(exit)) {
        // Safety valve: a clean exit this soon after launch is a broken command,
        // not a user gesture (see FAST_CLEAN_EXIT_MS). Bound those so a harness
        // that exits 0 on startup can't respawn forever.
        const uptime = Date.now() - session.lastSpawnAt;
        session.fastCleanExits = uptime < FAST_CLEAN_EXIT_MS ? session.fastCleanExits + 1 : 0;
        if (session.fastCleanExits >= MAX_FAST_CLEAN_EXITS) {
          const reason =
            `The harness exited immediately (cleanly, within ${FAST_CLEAN_EXIT_MS / 1000}s of launch) ` +
            `${session.fastCleanExits} times in a row. This looks like a broken or misconfigured ` +
            `command rather than you quitting it, so respawning has stopped.`;
          this.log(`Session ${sessionId} gave up: ${reason}`);
          // The give-up must be visible to the person watching the terminal —
          // otherwise a misconfigured command reads as a mysteriously dead
          // session. `session-error` is not a substitute: it also fires for
          // transient client errors that do NOT end the session, so it cannot
          // be surfaced to the user as a teardown notice.
          this.emit('session-gave-up', sessionId, reason);
          this.emit(
            'session-error',
            sessionId,
            new Error(`Harness exited cleanly ${session.fastCleanExits} times immediately after launch`),
          );
          this.removeDeadSession(sessionId);
          return;
        }
        const fresh = session.options.freshLaunch?.next() ?? null;
        if (fresh && 'stop' in fresh) {
          // Issue #1338: the harness resolved to a RETIRED one after this session
          // launched (a custom `gemini` harness later removed, or a config edit
          // before this clean exit). next() cannot change the launch `command`,
          // only the args/env — and the retained command may itself be the retired
          // binary, so rerunning it would be fail-open. Fail closed: do not respawn.
          // End the session and surface the reason in the pane (session-gave-up →
          // PtySession.notice), the same visible-teardown UX as the fast-exit valve.
          const reason = fresh.reason ??
            (`Not relaunching '${session.options.command}' after a clean exit: its harness has been ` +
            `retired. Reconfigure the architect to a supported harness and respawn.`);
          this.log(`Session ${sessionId} not rerun (harness retired): ${reason}`);
          this.emit('session-gave-up', sessionId, reason);
          this.removeDeadSession(sessionId);
          return;
        }
        if (fresh) {
          session.options.args = fresh.args;
          if (fresh.env) session.options.env = fresh.env;
        }
        this.log(
          `Session ${sessionId} exited cleanly (code 0, no signal); rerunning harness without recovery${fresh ? '' : ' (no fresh-launch factory; reusing current args)'}`,
        );
        this.emit('session-fresh-restart', sessionId, exit);
        setTimeout(() => {
          if (!this.sessions.has(sessionId)) return;
          session.lastSpawnAt = Date.now();
          session.client.spawn({
            command: session.options.command,
            args: session.options.args,
            cwd: session.options.cwd,
            env: withPtyTerminalType(session.options.env),
          });
          this.startRestartResetTimer(session);
        }, session.options.restartDelay ?? 2000);
        return;
      }

      // Issue #2066: a failing exit asks the caller for the relaunch args (a
      // pinned conversation that now exists must be resumed, not re-pinned).
      // Asked before the crash-loop check, so a #1149 fallback applied on this
      // same exit replaces them, and not on the exit that gives up below, which
      // relaunches nothing.
      if (session.restartCount < (session.options.maxRestarts ?? 50)) {
        const stopped = this.applyCrashRelaunch(session, sessionId);
        if (stopped !== null) {
          // Spec 2178: the caller says this session cannot be relaunched (its recorded
          // harness is gone). End it with the reason in the pane, as the clean-exit stop does.
          this.log(`Session ${sessionId} not relaunched after a failing exit: ${stopped}`);
          this.emit('session-gave-up', sessionId, stopped);
          this.removeDeadSession(sessionId);
          return;
        }
      }

      // Issue #1149: a fast-failing process (e.g. an unresumable `--resume`
      // replayed verbatim) never lives long enough for the reset timer to
      // clear the counter, so it would burn all restarts on identical args.
      // Count failing exits and swap to the caller-provided fallback launch
      // once they amount to a crash loop. Clean exits (code 0) never count:
      // a user quitting a healthy session repeatedly must not trigger it.
      if (exit.code !== 0) {
        const now = Date.now();
        session.failingExitTimes = session.failingExitTimes.filter(
          (t) => now - t <= CRASH_LOOP_WINDOW_MS,
        );
        session.failingExitTimes.push(now);
        this.maybeApplyCrashLoopFallback(session, sessionId, now);
      }

      const maxRestarts = session.options.maxRestarts ?? 50;
      if (session.restartCount >= maxRestarts) {
        this.log(`Session ${sessionId} exhausted max restarts (${maxRestarts}); giving up (last exit code=${exit.code ?? -1}, signal=${exit.signal ?? null})`);
        // Issue #1224: capture the dying child's stderr for the wedge-after-free
        // diagnosis. Reset the once-only guard so the give-up tail logs even if
        // an earlier failing exit already emitted one — the give-up child's
        // reason is the one worth having.
        session.stderrTailLogged = false;
        this.logStderrTail(sessionId, session, exit.code ?? -1);
        // Issue #1224 (symptom B): reap the crash-looped shellper husk so
        // give-up does not leave a live-process-without-a-registry-row zombie
        // (the divergence remove-architect then failed to clear). Kill the whole
        // process group — the shellper is a detached group leader. This SIGTERM
        // is the only signal sent here (no SIGKILL escalation): the
        // terminal_sessions row is NOT cleared at give-up time, so a rare
        // SIGTERM-ignoring survivor stays DB-registered and is NOT eligible for
        // Issue #1227's husk sweep (which only reaps unregistered shellpers). It
        // is caught on the next Tower restart's reconciliation +
        // killOrphanedShellpers pass, or immediately for architects via `afx
        // workspace remove-architect`'s identity-matched zombie reap
        // (tower-instances.ts).
        killSessionTree(session.pid, { rootStartTime: session.startTime, jobName: sessionJobName(session.shellperSessionId) }).then(
          ({ jobError }) => {
            if (jobError !== undefined) this.log(`Session ${sessionId}: ${jobError}`);
          },
          (err: Error) => {
            this.log(`Session ${sessionId}: ${err.message}`);
          },
        );
        this.emit('session-error', sessionId, new Error(`Max restarts (${maxRestarts}) exceeded`));
        // Remove the exhausted session from the map
        this.removeDeadSession(sessionId);
        return;
      }

      // Spec 2104 S1 (#2102): the caller may hold the relaunch back (its harness reports signed
      // out). Nothing is scheduled; the holder runs the relaunch when it may go ahead.
      const held = this.crashRelaunchHold(session, sessionId);
      if (held) {
        this.log(`Session ${sessionId} relaunch held back: ${held.reason}`);
        this.emit('session-relaunch-held', sessionId, held.reason);
        held.hold(() => this.relaunchAfterFailure(session, sessionId, 0));
        return;
      }

      this.relaunchAfterFailure(session, sessionId, session.options.restartDelay ?? 2000);
    });
  }

  /** Relaunch the harness after a failing exit, `delay` ms from now, counting it as a restart. */
  private relaunchAfterFailure(session: ManagedSession, sessionId: string, delay: number): void {
    if (!this.sessions.has(sessionId)) return;
    const maxRestarts = session.options.maxRestarts ?? 50;
    session.restartCount++;
    this.log(`Session ${sessionId} auto-restart #${session.restartCount}/${maxRestarts} in ${delay}ms`);

    this.emit('session-restart', sessionId, {
      restartCount: session.restartCount,
      delay,
    });

    setTimeout(() => {
      // Re-check session still exists after delay
      if (!this.sessions.has(sessionId)) return;

      session.lastSpawnAt = Date.now();
      session.client.spawn({
        command: session.options.command,
        args: session.options.args,
        cwd: session.options.cwd,
        env: withPtyTerminalType(session.options.env),
      });

      // Only restart the reset timer after a successful spawn
      this.startRestartResetTimer(session);
    }, delay);
  }

  /**
   * Spec 2104 S1: the caller's hold on this failing exit's relaunch, or null to relaunch as usual.
   * A throw is logged and relaunches as usual: it runs inside the exit handler, where an escaped
   * error would skip the respawn altogether.
   */
  private crashRelaunchHold(session: ManagedSession, sessionId: string): ReturnType<NonNullable<CrashRelaunch['holdBack']>> {
    const holdBack = session.options.crashRelaunch?.holdBack;
    if (!holdBack) return null;
    try {
      return holdBack();
    } catch (err) {
      this.log(`Session ${sessionId} relaunch hold check failed: ${(err as Error).message}; relaunching as usual`);
      return null;
    }
  }

  /**
   * Issue #2066: swap the session's launch options to what the caller's
   * `crashRelaunch` returns for this failing exit; null keeps them. A throw is
   * logged and keeps them too: it runs inside the exit handler, where an
   * escaped error would skip the respawn altogether. Returns the reason when
   * the caller says not to relaunch at all (Spec 2178), else null.
   */
  private applyCrashRelaunch(session: ManagedSession, sessionId: string): string | null {
    const relaunch = session.options.crashRelaunch;
    if (!relaunch) return null;
    let next: ReturnType<CrashRelaunch['next']>;
    try {
      next = relaunch.next();
    } catch (err) {
      this.log(`Session ${sessionId} crash relaunch failed: ${(err as Error).message}; relaunching with the current args`);
      return null;
    }
    if (!next) return null;
    if ('stop' in next) return next.reason;
    session.options.args = next.args;
    if (next.env) session.options.env = next.env;
    return null;
  }

  /**
   * Issue #1149: swap the session's launch options to the caller-provided
   * fallback when the failing-exit history amounts to a crash loop. One-shot:
   * the fallback is consumed on application, so a fallback that itself
   * crash-loops proceeds to the ordinary maxRestarts cap. The next scheduled
   * restart picks the swapped options up automatically because spawn() reads
   * session.options.
   */
  private maybeApplyCrashLoopFallback(session: ManagedSession, sessionId: string, now: number): void {
    const fallback = session.options.crashLoopFallback;
    if (!fallback) return;
    if (!isCrashLooping(session.failingExitTimes, now)) return;

    session.options.args = fallback.args;
    session.options.env = fallback.env;
    session.options.crashLoopFallback = undefined;
    this.log(`Session ${sessionId} crash-looping; applying fallback launch args`);
    if (fallback.onApply) {
      try {
        fallback.onApply();
      } catch (err) {
        this.log(`Session ${sessionId} crash-loop fallback onApply failed: ${(err as Error).message}`);
      }
    }
  }

  private startRestartResetTimer(session: ManagedSession): void {
    if (session.restartResetTimer) {
      clearTimeout(session.restartResetTimer);
    }

    const restartDelay = session.options.restartDelay ?? 2000;
    const resetAfter = session.options.restartResetAfter ?? 300_000; // 5 minutes
    // Enforce minimum: reset window must be at least as long as restartDelay
    // to prevent the counter from resetting while the process is restarting
    const effectiveResetAfter = Math.max(resetAfter, restartDelay);
    session.restartResetTimer = setTimeout(() => {
      session.restartCount = 0;
    }, effectiveResetAfter);
  }

  /**
   * Wire stderr capture on a child process. Sets encoding to UTF-8
   * and pushes decoded chunks into the buffer.
   */
  private wireStderrCapture(stderr: Readable, buffer: StderrBuffer): void {
    stderr.setEncoding('utf8');
    stderr.on('data', (chunk: string) => {
      buffer.push(chunk);
    });
    stderr.on('error', () => {
      // Silently ignore EPIPE and other stderr errors
    });
  }

  /**
   * Log the tail of a session's stderr buffer after exit/crash/kill.
   * Waits up to 1000ms for stderr stream to close (to capture all data),
   * then logs with the session's logger. Deduplicates via stderrTailLogged flag.
   */
  private logStderrTail(sessionId: string, session: ManagedSession, exitCode: number): void {
    if (session.stderrTailLogged) return;
    session.stderrTailLogged = true;
    if (!session.stderrBuffer) return;

    const emitLog = (incomplete: boolean) => {
      session.stderrBuffer!.flush();
      const lines = session.stderrBuffer!.getLines();
      if (lines.length === 0) return;
      const suffix = incomplete ? ' (stderr incomplete)' : '';
      this.log(`Session ${sessionId} last stderr${suffix}:\n  ${lines.join('\n  ')}`);
    };

    // If no stream reference or stream already destroyed/closed, log immediately
    if (!session.stderrStream || session.stderrStream.destroyed) {
      emitLog(false);
      return;
    }

    // Wait up to 1000ms for stderr stream to close
    let resolved = false;
    const timeout = setTimeout(() => {
      if (!resolved) { resolved = true; emitLog(true); }
    }, 1000);
    const check = setInterval(() => {
      if (session.stderrStream!.destroyed && !resolved) {
        resolved = true;
        clearTimeout(timeout);
        clearInterval(check);
        emitLog(false);
      }
    }, 50);
    // Ensure interval is cleaned up after timeout
    setTimeout(() => { clearInterval(check); }, 1100);
  }
}

/**
 * Get the start time of a process by PID.
 * Returns epoch milliseconds, or null if the process doesn't exist or can't be queried.
 *
 * Platform-specific:
 * - macOS: parse `ps -p {pid} -o lstart=`
 * - Linux: `btime` from `/proc/stat` plus `/proc/{pid}/stat` field 22 (starttime in clock ticks)
 */
export function getProcessStartTime(pid: number): Promise<number | null> {
  return processes().startTime(pid);
}
