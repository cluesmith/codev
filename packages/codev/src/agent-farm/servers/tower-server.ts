#!/usr/bin/env node

/**
 * Tower server for Agent Farm — orchestrator module.
 * Spec 0105: Tower Server Decomposition
 *
 * Creates HTTP/WS servers, initializes all subsystem modules, and
 * delegates HTTP request handling to tower-routes.ts.
 */

// First: per-process setup that must run before anything else (#1911).
import '../../lib/process-bootstrap.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { WebSocketServer } from 'ws';
import { SessionManager, ORPHAN_SWEEP_TIMEOUT_MS } from '../../terminal/session-manager.js';
import type { SSEClient } from './tower-types.js';
import { startRateLimitCleanup, persistableCommand, logSessionIdentity } from './tower-utils.js';
import { sweepShellperHusks, resolveHuskGraceMs, livenessFromStartTimes } from './shellper-husk-sweep.js';
import { towerSocketDir } from '../../terminal/shellper-cmdline.js';
import { listProcessCensus, type ProcessCensusEntry } from './process-census.js';
import {
  sweepSessionLogs,
  measureSessionLogs,
  resolveLogRetentionDays,
  resolveLogSweepIntervalMs,
  formatBytes,
  MS_PER_DAY,
} from './session-log-sweep.js';
import {
  connectedCloudServerUrl,
  getTunnelPeerSession,
  initTunnel,
  shutdownTunnel,
} from './tower-tunnel.js';
import { initCron, shutdownCron, getTaskId } from './tower-cron.js';
import { reconcileIdeServer } from './ide-server.js';
import {
  initInstances,
  shutdownInstances,
  registerKnownWorkspace,
  getKnownWorkspacePaths,
  getInstances,
  stopTerminal,
} from './tower-instances.js';
import {
  initTerminals,
  shutdownTerminals,
  getWorkspaceTerminals,
  getTerminalManager,
  getWorkspaceTerminalsEntry,
  saveTerminalSession,
  updateTerminalCommand,
  getTerminalSessionById,
  deleteTerminalSession,
  deleteWorkspaceTerminalSessions,
  deleteFileTabsForWorkspace,
  getTerminalsForWorkspace,
  reconcileTerminalSessions,
  pruneBuilderWorktreeWorkspaces,
  processExists,
} from './tower-terminals.js';
import {
  setupUpgradeHandler,
} from './tower-websocket.js';
import { handleRequest, deliverCronMessage, dropSharedBuilds, saveAttentionTabLine, sendQuotaAlarm, stuckHeldInMemory, towerPeerReadSources } from './tower-routes.js';
import { startAttentionComparer, stopAttentionComparer } from './attention/comparer.js';
import { startFollowupDue } from './attention/followup-due.js';
import { startIceDue } from './attention/ice-due.js';
import { runningWorkspacePaths } from './tower-messages.js';
import { startNotifications, stopNotifications, towerNotificationDeps } from './notifications.js';
import { resolveProfileForSession, startMailboxDrainer, stopMailboxDrainer, setMailboxBroadcaster, getMailboxDrainer, makeDeliveryPorts } from './mailbox-wiring.js';
import { startConversationLive, stopConversationView, sweepRememberedRecords } from './conversation/tower.js';
import { shutdownDelayedSends } from './delayed-send.js';
import { getMachineManagerStatus, initMachineManager, shutdownMachineManager, adoptMachineManagerSessions, startMachineManager } from './machine-manager.js';
import { initMachineShells, shutdownMachineShells, adoptMachineShells } from './machine-shells.js';
import { harnessSnapshot, refreshTowerHarness, startHarnessRefresher, stopHarnessRefresher } from './machine-status.js';
import { setAttentionLogWarning } from './machine-decisions.js';
import { initSignInGate, restartSignInScreens, shutdownSignInGate } from './sign-in-gate.js';
import { startAccountDialogCheck, stopAccountDialogCheck } from './account-dialog/wiring.js';
import { signInScreenCandidates, towerBuilderHarnesses } from './sign-in-screens.js';
import { startLoadHistory, stopLoadHistory } from './load-history.js';
import { startOwnerInputRecorder, stopOwnerInputRecorder } from './owner-time.js';
import { machineUnsentKeeping, startTimeReporter, stopTimeReporter } from './time-report.js';
import { startSessionTokens, stopSessionTokens } from './session-tokens/reader.js';
import type { RouteContext } from './tower-routes.js';
import { setCodevConfigNotifier, stopAllCodevConfigWatchers } from './codev-config-watcher.js';
import { agentStateStore, AGENT_STATE_CHANGED } from './agent-state/store.js';
import { coalesceAgentStateChanges } from './agent-state/broadcast.js';
import { registeredAgents, startAgentLiveness, stopAgentLiveness } from './agent-state/liveness.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';
import { getGlobalDb } from '../db/index.js';
import { getArchitectByName, getArchitects, workspaceCopyOf } from '../state.js';
import { pruneAgentSettings, setLifecycleReporterTowerPort } from '../utils/lifecycle-reporter.js';
import {
  claimGlobalDbOwnership,
  defaultLockFile,
  ownershipConflictMessage,
  releaseTowerOwnerIfMine,
} from '../db/tower-owner.js';
import { runBootConsolidation } from '../db/consolidate.js';
import { canonicalizeWorkspacePathRows } from '../db/canonicalize-workspace-paths.js';
import { DEFAULT_TOWER_PORT, AGENT_FARM_DIR } from '../lib/tower-client.js';
import { validateHost, getExpectedKey, selectWsSubprotocol } from '../utils/server-utils.js';
import { version } from '../../version.js';
import { isWindows } from '../../lib/platform.js';
import { loadMachineLayers, machineConfigFiles, resolveQuotaAlarmSettings } from '../../lib/config.js';
import { observeTowerQuota, towerQuotaReaders } from './quota/index.js';
import { resolveUsageHome } from './quota/usage-home.js';
import { QuotaWatch, runningQuotaHarnesses, type AlarmResult } from './quota/watch.js';
import { getOutboxMany, listHeldOutbox, QUOTA_WATCH_OUTBOX_WORKSPACE } from '../peer/store.js';
import { outboxMessageBody } from '../peer/surfaces.js';
import { findRetiredRoleOverride, findRetiredSettings, retiredEnvIn, retiredEnvMessage, retiredRoleMessage, retiredSettingsMessage } from '../../lib/retired-names.js';
import { WindowsJobHelper, getTowerJobHelper, setTowerJobHelper } from '../../lib/platform/windows/job-objects.js';
import { sessionJobNamesToCheck, towerBootSessionWarning, towerSessionJobRefusal } from '../commands/windows/tower-lifecycle.js';
import { PASTE_IMAGE_SWEEP_INTERVAL_MS, sweepPasteImages } from './paste-images.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Rate limiting: cleanup interval for token bucket
const rateLimitCleanupInterval = startRateLimitCleanup();

// Shellper session manager (initialized at startup)
let shellperManager: SessionManager | null = null;
let shellperCleanupInterval: NodeJS.Timeout | null = null;
let shellperHuskSweepInterval: NodeJS.Timeout | null = null;
let terminalPartialMonitorInterval: NodeJS.Timeout | null = null;
let sessionLogSweepInterval: NodeJS.Timeout | null = null;
let pasteImageSweepInterval: NodeJS.Timeout | null = null;
let stopFollowupDue: (() => void) | undefined;
let stopIceDue: (() => void) | undefined;

// Observability for Issue #1047: the ring-buffer partial is kept whole (no
// byte cap) so reconnection replay stays faithful, which means a no-newline
// full-screen TUI grows it without bound. This monitor surfaces that growth so
// we can tell whether it's ever a real memory concern. Logged periodically;
// warned past this size.
const PARTIAL_WARN_BYTES = 4 * 1024 * 1024;
const TERMINAL_MONITOR_INTERVAL_MS = 60_000;

// Parse arguments with Commander
const program = new Command()
  .name('tower-server')
  .description('Tower dashboard for Agent Farm - centralized view of all instances')
  .argument('[port]', 'Port to listen on', String(DEFAULT_TOWER_PORT))
  .option('-p, --port <port>', 'Port to listen on (overrides positional argument)')
  .option('-l, --log-file <path>', 'Log file path for server output')
  .parse(process.argv);

const opts = program.opts();
const args = program.args;
const portArg = opts.port || args[0] || String(DEFAULT_TOWER_PORT);
const port = parseInt(portArg, 10);
const logFilePath = opts.logFile;
// Issue #2274: each agent's own reporter settings file names this Tower's port.
setLifecycleReporterTowerPort(port);

// #983: stamped once at process boot so `GET /api/version` reports when *this*
// running Tower started — distinguishing it from a freshly-installed binary.
const startedAt = new Date().toISOString();

// Bridge mode: Tower binds to non-localhost when explicitly enabled.
// BRIDGE_MODE=1 is the opt-in flag; without it, no non-localhost bind is possible.
// BRIDGE_TOWER_HOST specifies the bind address when bridge mode is enabled
// (default: 127.0.0.1 — the spawned tower-server inherits process.env from the afx CLI).
const bridgeMode = process.env.BRIDGE_MODE === '1';
const bindHost = bridgeMode
  ? validateHost(process.env.BRIDGE_TOWER_HOST || '127.0.0.1')
  : '127.0.0.1';

// Issue #1629: the owner lock file for this global.db (its `.tower-owner` sibling;
// the suffix avoids SQLite's own auxiliary/dotfile-VFS names). Resolved once so the
// boot guard and the graceful-shutdown release use the same path.
const towerLockFile = defaultLockFile();

// Request authentication (advisory GHSA-xvjp-7748-v88v): ensure the shared local
// key exists at boot so HTTP/WS enforcement has an expected value to compare
// against. getExpectedKey() issues the key if missing (Tower owns generation)
// and returns null only if it cannot be created (e.g. an unwritable
// ~/.agent-farm). Enforcement fails closed in that case; under BRIDGE_MODE the
// bind is non-localhost, so refuse to start a network-reachable Tower with no
// request authentication at all.
const expectedKeyAtBoot = getExpectedKey();

// Logging utility
function log(level: 'INFO' | 'ERROR' | 'WARN', message: string): void {
  const timestamp = new Date().toISOString();
  const logLine = `[${timestamp}] [${level}] ${message}`;

  // Always log to console
  if (level === 'ERROR') {
    console.error(logLine);
  } else {
    console.log(logLine);
  }

  // Also log to file if configured
  if (logFilePath) {
    try {
      fs.appendFileSync(logFilePath, logLine + '\n');
    } catch {
      // Ignore file write errors
    }
  }
}

// Global exception handlers to catch uncaught errors
process.on('uncaughtException', (err) => {
  log('ERROR', `Uncaught exception: ${err.message}\n${err.stack}`);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? `${reason.message}\n${reason.stack}` : String(reason);
  log('ERROR', `Unhandled rejection: ${message}`);
  process.exit(1);
});

// Graceful shutdown handler (Phase 2 - Spec 0090)
let shutdownStarted = false;
let quotaWatchTimer: NodeJS.Timeout | undefined;

async function gracefulShutdown(signal: string): Promise<void> {
  // A signal and a shutdown request (Spec 1658) can both arrive; run once.
  if (shutdownStarted) return;
  shutdownStarted = true;
  log('INFO', `Received ${signal}, starting graceful shutdown...`);

  // 1. Stop accepting new connections
  server?.close();

  // 2. Close all WebSocket connections
  if (terminalWss) {
    for (const client of terminalWss.clients) {
      client.close(1001, 'Server shutting down');
    }
    terminalWss.close();
  }

  // 3. Shellper clients: do NOT call shellperManager.shutdown() here.
  // SessionManager.shutdown() disconnects sockets, which triggers ShellperClient
  // 'close' events → PtySession exit(-1) → SQLite row deletion. This would erase
  // the rows that reconcileTerminalSessions() needs on restart.
  // Instead, let the process exit naturally — OS closes all sockets, and shellpers
  // detect the disconnection and keep running. SQLite rows are preserved.
  if (shellperManager) {
    log('INFO', 'Shellper sessions will continue running (sockets close on process exit)');
  }

  // 4. Stop rate limit cleanup, shellper periodic cleanup, and SSE heartbeat
  clearInterval(rateLimitCleanupInterval);
  if (shellperCleanupInterval) clearInterval(shellperCleanupInterval);
  if (shellperHuskSweepInterval) clearInterval(shellperHuskSweepInterval);
  if (terminalPartialMonitorInterval) clearInterval(terminalPartialMonitorInterval);
  if (sessionLogSweepInterval) clearInterval(sessionLogSweepInterval);
  if (pasteImageSweepInterval) clearInterval(pasteImageSweepInterval);
  stopAgentLiveness();
  clearInterval(quotaWatchTimer);
  observeTowerQuota(undefined);
  // Spec 2136: end the conversation streams and stop their record readers.
  stopConversationView();
  clearInterval(sseHeartbeatInterval);
  // Spec 2041: the harness checks' refresh timer.
  stopHarnessRefresher();
  // Spec 2104 S2: the sign-in gate's re-check timer; held starts are not kept across a restart.
  shutdownSignInGate();
  // Spec 2320: an answer to an account dialog under way ends before the terminals go: no further key, and
  // a terminal made wide for it gets its width back. Within about 2 seconds, normally at once.
  await stopAccountDialogCheck();
  // Spec 2093: the load sampler's timer, and the session-token reader's.
  stopLoadHistory();
  stopSessionTokens();
  // Spec 2093: save the owner's input counts of the block in progress, before the terminals go.
  // Issue #2113: stop reporting them first; what is unsent stays owed.
  stopTimeReporter();
  stopOwnerInputRecorder();

  // 4b. Drop pending delayed sends FIRST (Spec 1307 `--delay`). Cancels every timer
  // still waiting to fire and bumps the delayed-send generation, so a timer that
  // fires mid-shutdown is a no-op at its delivery site rather than enqueuing a
  // mailbox row after teardown has begun. Delayed sends are in-memory by design
  // (dropped on restart) — the re-homed due-time callback enqueues to the mailbox
  // only WHEN due, so a not-yet-due send has nothing persisted to recover; re-send
  // if still wanted.
  const droppedDelayed = shutdownDelayedSends();
  if (droppedDelayed > 0) {
    log('INFO', `Dropped ${droppedDelayed} pending delayed send(s) — re-send them if still wanted`);
  }

  // 4c. Stop the mailbox backstop drainer (Spec 1313) — no force-flush; held
  // rows persist in SQLite and redeliver on a clean gate after restart.
  stopFollowupDue?.();
  stopIceDue?.();
  stopMailboxDrainer();

  // 4d. Spec 2296: stop comparing the Attention lists. What was last compared is in global.db.
  stopAttentionComparer();
  // And answer the notifications still waiting for a browser. What waits is in global.db too.
  stopNotifications();

  // 5. Stop cron scheduler (Spec 399)
  shutdownCron();

  // 6. Disconnect tunnel (Spec 0097 Phase 4 / Spec 0105 Phase 2). Awaited (issue #2193): the
  // close frame and the service's answer, bounded by CLOSE_WAIT_MS, so a quick restart does not
  // sign in while the service still holds this connection.
  await shutdownTunnel();

  // 6b. Close per-workspace .codev/config(.local).json watchers.
  stopAllCodevConfigWatchers();

  // 7. Tear down instance module (Spec 0105 Phase 3)
  shutdownInstances();

  // 7b. Spec 2041: forget the Machine Manager's handle. Its shellper keeps running, as every
  // agent's does, and the next Tower reconnects it.
  shutdownMachineManager();

  // 7c. Spec 2225: forget the machine shells' handles. Their session processes keep running, and
  // the next Tower reconnects them.
  shutdownMachineShells();

  // 8. Tear down terminal module (Spec 0105 Phase 4) — shuts down terminal manager. Awaited: a
  // local session's teardown reads the process table before it signals (#1813), and the exit
  // below would otherwise come first.
  await shutdownTerminals();

  // 8b. Spec 1658 Phase 3b: stop the job helper. Session jobs carry no
  // kill-on-close, so this never touches a session.
  getTowerJobHelper()?.stop();

  // 9. Issue #1629: release our global.db owner lock so the next start sees an
  // unowned DB. Best-effort and pid-scoped (never removes a lock we don't own);
  // a hard kill skips this, but the boot liveness check self-clears a dead
  // owner's lock anyway.
  try {
    releaseTowerOwnerIfMine(towerLockFile, process.pid);
  } catch (err) {
    log('WARN', `Failed to release global.db owner lock: ${(err as Error).message}`);
  }

  log('INFO', 'Graceful shutdown complete');
  process.exit(0);
}

// Catch signals for clean shutdown
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

if (isNaN(port) || port < 1 || port > 65535) {
  log('ERROR', `Invalid port "${portArg}". Must be a number between 1 and 65535.`);
  process.exit(1);
}

log('INFO', `Tower server starting on port ${port}`);

// SSE (Server-Sent Events) infrastructure for push notifications
const sseClients: SSEClient[] = [];
let notificationIdCounter = 0;

/** Remove dead SSE clients from the array (by id list). */
function removeDeadSseClients(deadIds: string[]): void {
  for (const id of deadIds) {
    const index = sseClients.findIndex(c => c.id === id);
    if (index !== -1) {
      sseClients.splice(index, 1);
      log('INFO', `SSE client removed (dead): ${id}`);
    }
  }
}

/**
 * Broadcast a notification to all connected SSE clients.
 * Detects and removes dead clients during broadcast.
 */
function broadcastNotification(notification: { type: string; title: string; body: string; workspace?: string }): void {
  // Every window refetches its overview (and the landing page its machine agents, Spec 2045) on every
  // broadcast, whatever its type (builder-spawned, architects-updated, ...), so no refetch may reuse
  // a build from before this event (Issue #2036).
  // Not scoped to `notification.workspace`: a shared build is keyed by the spelling the requesting
  // window used, which need not match the event's, and a missed drop would serve stale state.
  dropSharedBuilds();
  const id = ++notificationIdCounter;
  const data = JSON.stringify({ ...notification, id });
  const message = `id: ${id}\ndata: ${data}\n\n`;

  const deadIds: string[] = [];
  for (const client of sseClients) {
    if (client.res.destroyed || client.res.writableEnded) {
      deadIds.push(client.id);
      continue;
    }
    try {
      client.res.write(message);
    } catch {
      deadIds.push(client.id);
    }
  }
  if (deadIds.length > 0) removeDeadSseClients(deadIds);
}

// Heartbeat interval — detects half-open SSE connections (Bugfix #580)
// Also evicts connections older than max-age to prevent leaks from
// tunnel-proxied clients that don't properly close (clients auto-reconnect).
const SSE_HEARTBEAT_INTERVAL_MS = 30_000;
const SSE_MAX_AGE_BASE_MS = 5 * 60_000; // 5 minutes base
const SSE_MAX_AGE_JITTER_MS = 60_000;    // ±1 minute jitter (Bugfix #1124)
const sseHeartbeatInterval = setInterval(() => {
  if (sseClients.length === 0) return;
  const now = Date.now();
  const deadIds: string[] = [];
  for (const client of sseClients) {
    if (client.res.destroyed || client.res.writableEnded) {
      deadIds.push(client.id);
      continue;
    }
    // Bugfix #1124: per-client jitter prevents synchronized eviction bursts.
    // Each client gets a max-age in the range [4min, 6min] instead of a
    // fixed 5 minutes, so evictions are spread over a 2-minute window.
    const maxAge = SSE_MAX_AGE_BASE_MS + (client.maxAgeJitterMs ?? 0);
    if (now - client.connectedAt > maxAge) {
      try { client.res.end(); } catch { /* already dead */ }
      deadIds.push(client.id);
      continue;
    }
    try {
      client.res.write(':heartbeat\n\n');
    } catch {
      deadIds.push(client.id);
    }
  }
  if (deadIds.length > 0) removeDeadSseClients(deadIds);
}, SSE_HEARTBEAT_INTERVAL_MS);
sseHeartbeatInterval.unref();

/**
 * Find the tower template
 * Template is bundled with agent-farm package in templates/ directory
 */
function findTemplatePath(): string | null {
  // Templates are at package root: packages/codev/templates/
  // From compiled: dist/agent-farm/servers/ -> ../../../templates/
  // From source: src/agent-farm/servers/ -> ../../../templates/
  const pkgPath = path.resolve(__dirname, '../../../templates/tower.html');
  if (fs.existsSync(pkgPath)) {
    return pkgPath;
  }

  return null;
}

// Find template path
const templatePath = findTemplatePath();

// WebSocket server for terminal connections (Phase 2 - Spec 0090)
let terminalWss: WebSocketServer | null = null;

// React dashboard dist path (for serving directly from tower)
// Phase 4 (Spec 0090): Tower serves everything directly, no dashboard-server
const reactDashboardPath = path.resolve(__dirname, '../../../dashboard-dist');
const hasReactDashboard = fs.existsSync(reactDashboardPath);
if (hasReactDashboard) {
  log('INFO', `React dashboard found at: ${reactDashboardPath}`);
} else {
  log('WARN', 'React dashboard not found - workspace dashboards will not work');
}

// ============================================================================
// Route context — wires orchestrator state into route handlers
// ============================================================================

const routeCtx: RouteContext = {
  log,
  port,
  version,
  startedAt,
  templatePath,
  reactDashboardPath,
  hasReactDashboard,
  getShellperManager: () => shellperManager,
  broadcastNotification,
  addSseClient: (client: SSEClient) => {
    // Bugfix #1124: reject instead of evict to prevent thundering herd.
    // Eviction causes the evicted client to reconnect, which pushes the
    // count back to the cap and evicts another — a chain reaction that
    // exhausts ephemeral ports via TIME_WAIT accumulation.
    const SSE_MAX_CLIENTS = 200;
    if (sseClients.length >= SSE_MAX_CLIENTS) {
      log('WARN', `SSE cap reached (${SSE_MAX_CLIENTS}), rejecting client: ${client.id}`);
      return false;
    }
    // Bugfix #1124: assign per-client jitter for max-age eviction
    client.maxAgeJitterMs = Math.floor(Math.random() * SSE_MAX_AGE_JITTER_MS * 2) - SSE_MAX_AGE_JITTER_MS;
    sseClients.push(client);
    return true;
  },
  removeSseClient: (id: string) => {
    const index = sseClients.findIndex(c => c.id === id);
    if (index !== -1) {
      sseClients.splice(index, 1);
    }
  },
  requestShutdown: (reason: string) => {
    gracefulShutdown(reason);
  },
};

// Wire the broadcast function into the codev config-file watcher so edits
// to .codev/config{,.local}.json fan out as `codev-config-updated` SSE
// events. The actual watcher is installed lazily by any config-resolving
// route handler (/api/worktree-config, /api/activity-hooks) on first request.
setCodevConfigNotifier(broadcastNotification);

// Spec 1313 Phase 7: wire the same SSE broadcaster into the mailbox delivery path so
// its held-set events reach clients — `overview-changed` on a held-state change (keeps
// the held-count indicator live) and `mailbox-escalation` when a row crosses the
// escalation age (moves the indicator into its attention state). The pure delivery
// module and the boot-time drainer have no RouteContext, so they fan out through here.
setMailboxBroadcaster(broadcastNotification);

// Spec 1595: an accepted lifecycle report that changes an agent's served state
// fans out as the existing `overview-changed` event, so surfaces refetch the
// overview (which projects agent state per request; no cache to invalidate).
// Changes are coalesced per workspace: reports arrive once per tool call, so a
// change that moves only the report time rides a 30 s lane and a state change a
// 500 ms one (Issue #2036, see broadcast.ts). Liveness flips (started after the
// boot reconcile) share the same coalescer as state changes.
const announceAgentStateChange = coalesceAgentStateChanges((workspacePath) => {
  broadcastNotification({
    type: 'overview-changed',
    title: 'Agent state changed',
    body: 'agent state',
    workspace: workspacePath,
  });
});
agentStateStore.on(AGENT_STATE_CHANGED, announceAgentStateChange);

// ============================================================================
// Readiness gate (Issue #1261)
// ============================================================================
//
// The port must bind first — it is the single-Tower mutex (a second
// `afx tower start` detects EADDRINUSE) and the thing every readiness check
// probes. But binding used to mean "serving", and the boot sequence that wires
// up the request handlers' dependencies ran *after* the bind. Requests landing
// in that window were answered with whatever a half-wired Tower could produce:
// `DELETE /api/terminals/:id` returned 404 for a terminal that plainly existed,
// because the terminal kill (then `killTerminalWithShellper()`, now `stopTerminal()`) bails when `_deps` is null.
//
// So: bind immediately, but hold requests until `bootSequence()` finishes.
// Readiness becomes deterministic instead of a function of how long the boot's
// disk work happens to take on this machine.

// Boot is bounded by the maintenance work that stays *inside* it; anything
// slower than this is a hang, and a held request should not hang with it.
const BOOT_READY_TIMEOUT_MS = 20_000;

const bootStartedAtMs = Date.now();
let bootComplete = false;
const bootWaiters: Array<() => void> = [];

/** Open the gate: release every held request and admit all future ones. */
function markBootComplete(): void {
  if (bootComplete) return;
  bootComplete = true;
  log('INFO', `Tower ready — serving API requests (${Date.now() - bootStartedAtMs}ms after process start)`);
  for (const release of bootWaiters.splice(0)) release();
}

/** Resolves true once boot completes, or false if it takes longer than `timeoutMs`. */
function whenBootComplete(timeoutMs: number): Promise<boolean> {
  if (bootComplete) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      const index = bootWaiters.indexOf(release);
      if (index !== -1) bootWaiters.splice(index, 1);
      resolve(false);
    }, timeoutMs);
    const release = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    bootWaiters.push(release);
  });
}

// ============================================================================
// The Machine Manager's old names (Issue #2126)
// ============================================================================
//
// Codev 4.0.1 renamed the Site Manager's settings to the Machine Manager's and reads only the new
// names. A machine config that still has an old one is refused here, before the port binds or
// anything is touched, naming the file, the old name and the new; `afx tower start` prints it.
// An override of the role under its old name is not read, and is reported.
const retiredSettings = findRetiredSettings(machineConfigFiles());
if (retiredSettings.length > 0) {
  log('ERROR', retiredSettingsMessage(retiredSettings, 'Tower will not start'));
  process.exit(1);
}
// The same for the Machine Manager's test switches under their old names (Issue #2147).
const retiredEnv = retiredEnvIn(process.env);
if (retiredEnv.length > 0) {
  log('ERROR', retiredEnvMessage(retiredEnv, 'Tower will not start'));
  process.exit(1);
}
const retiredRole = findRetiredRoleOverride();
if (retiredRole !== null) log('WARN', retiredRoleMessage(retiredRole));

// ============================================================================
// Create server — delegates all HTTP handling to tower-routes.ts
// ============================================================================

const server = http.createServer(async (req, res) => {
  if (!bootComplete) {
    if (!(await whenBootComplete(BOOT_READY_TIMEOUT_MS))) {
      log('ERROR', `Boot did not complete within ${BOOT_READY_TIMEOUT_MS}ms; rejecting ${req.method} ${req.url} with 503`);
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
      res.end(JSON.stringify({ error: 'STARTING_UP', message: 'Tower is starting up. Try again shortly.' }));
      return;
    }
    // The client may have given up while it was held.
    if (res.destroyed || res.writableEnded) return;
  }
  await handleRequest(req, res, routeCtx);
});

// SECURITY: Bind to configured host (default 127.0.0.1 for localhost-only).
// Bridge mode enables non-localhost binding when BRIDGE_MODE=1 is set.
server.listen(port, bindHost, () => {
  if (bridgeMode) {
    if (!expectedKeyAtBoot) {
      log('ERROR', 'BRIDGE_MODE requires the shared local key at ~/.agent-farm/local-key, which could not be created. Refusing to start a network-reachable Tower without request authentication.');
      process.exit(1);
    }
    log('WARN', `Bridge mode is ENABLED — Tower is listening on ${bindHost} network interfaces. Request authentication is enforced, but the shared key travels in cleartext over plain HTTP — terminate TLS at the tunnel/proxy so the key is not exposed on the wire.`);
  } else if (!expectedKeyAtBoot) {
    log('WARN', 'Shared local key could not be created at ~/.agent-farm/local-key; Tower will reject authenticated requests (fail closed).');
  }
  // Display localhost in URLs for local UX even when bound to all interfaces.
  const displayHost = bindHost === '0.0.0.0' ? 'localhost' : bindHost;
  log('INFO', `Tower server listening at http://${displayHost}:${port}`);

  bootSequence().catch((err) => {
    // Preserve the previous fail-fast behaviour: before Issue #1261 this body
    // was the listen callback, so a throw surfaced as an unhandled rejection
    // and the process-level handler exited. Keep exiting rather than serving
    // from a half-wired Tower.
    log('ERROR', `Tower boot sequence failed: ${(err as Error).message}\n${(err as Error).stack}`);
    process.exit(1);
  });
});

/**
 * Everything that must be wired up before Tower can answer API requests
 * correctly. Runs once, immediately after the port binds; requests are held by
 * the readiness gate above until it calls markBootComplete().
 */
async function bootSequence(): Promise<void> {
  // Issue #1629: global.db owner lock. The port bind above is a SAME-PORT mutex
  // only — a second Tower on a DIFFERENT port can still open this global.db (the
  // #1515 incident: an AGENT_FARM_DIR typo pointed a test Tower at production).
  // Its reconcile would then hijack every live shellper and delete the rows. So
  // BEFORE anything touches the shared DB rows, sockets, or shellper processes
  // (consolidation, reconcile, killOrphanedShellpers), claim ownership via an
  // exclusive lock file next to global.db — and refuse loudly if a live Tower
  // already owns this DB.
  const ownership = await claimGlobalDbOwnership({
    lockFile: towerLockFile,
    pid: process.pid,
    port,
    dbDir: AGENT_FARM_DIR,
    bindHost,
  });
  if (!ownership.ok) {
    log('ERROR', ownershipConflictMessage(ownership.conflict, AGENT_FARM_DIR));
    process.exit(1);
  }
  log('INFO', `Claimed global.db ownership (pid ${process.pid}, port ${port}) at ${AGENT_FARM_DIR}`);

  // Spec 1658 Phase 3b: one job helper per Tower, started now so the first
  // session create finds it warm. It never wraps Tower: it only puts shellper
  // pids in per-session jobs. A failure to bind is logged by the helper once;
  // sessions then start without a job.
  // Spec 1658 Phase 4: a Tower inside a codev session's job stops when that
  // session is torn down. Warn, never refuse: the marker is inherited and can
  // be stale. The launcher is what refuses (commands/windows/tower-lifecycle.ts).
  const sessionWarning = towerBootSessionWarning(process.env, isWindows());
  if (sessionWarning !== null) log('WARN', sessionWarning);

  if (isWindows()) {
    const jobHelper = new WindowsJobHelper({ log: (msg: string) => log('WARN', msg) });
    setTowerJobHelper(jobHelper);
    jobHelper.start().then((failure) => {
      if (failure === null) log('INFO', 'Per-session job objects available');
    });
    // #1915: before any session is touched, refuse to run inside any session's
    // job. Asks the helper only when a session job exists on the machine.
    let census: ProcessCensusEntry[] = [];
    try {
      census = await listProcessCensus();
    } catch (err) {
      log('WARN', `Could not check whether Tower runs inside a session job: ${(err as Error).message}`);
    }
    const refusal = await towerSessionJobRefusal(sessionJobNamesToCheck(process.env, census), (name, pid) => jobHelper.inJob(name, pid));
    if (refusal !== null) {
      log('ERROR', refusal);
      jobHelper.stop();
      releaseTowerOwnerIfMine(towerLockFile, process.pid);
      process.exit(1);
    }
  }

  // Initialize shellper session manager for persistent terminals
  const socketDir = towerSocketDir();
  const shellperScript = path.join(__dirname, '..', '..', 'terminal', 'shellper-main.js');
  shellperManager = new SessionManager({
    socketDir,
    shellperScript,
    nodeExecutable: process.execPath,
    logger: (msg: string) => log('INFO', msg),
  });

  // #1198: a shellper connection that dies must leave a trace. Before this
  // subscription existed, 'session-error' had no consumer anywhere, so a
  // failed reconnect was completely invisible in the Tower log.
  shellperManager.on('session-error', (sessionId: string, err: Error) => {
    log('ERROR', `Shellper session ${sessionId}: ${err.message}`);
  });

  // Spec 2104 S1 (#2102): the relaunch of a crashed agent is held back until its harness signs
  // in. The terminal stays (no restart-wait teardown) and says why.
  shellperManager.on('session-relaunch-held', (sessionId: string, reason: string) => {
    const ptySession = getTerminalManager().findByShellperSessionId(sessionId);
    if (!ptySession) {
      log('WARN', `Shellper session ${sessionId}'s relaunch is held back but no matching terminal session was found to keep`);
      return;
    }
    ptySession.holdRelaunch(reason);
  });

  // #1264: SessionManager stopped respawning a session for a reason the user
  // needs to see. Put it in the terminal itself, not just the Tower log — the
  // person affected is watching a pane that just went quiet, and has no reason
  // to go reading server logs to find out why.
  shellperManager.on('session-gave-up', (sessionId: string, reason: string) => {
    log('ERROR', `Shellper session ${sessionId} gave up: ${reason}`);
    const ptySession = getTerminalManager().findByShellperSessionId(sessionId);
    if (!ptySession) {
      log('WARN', `Shellper session ${sessionId} gave up but no matching terminal session found to notify`);
      return;
    }
    ptySession.notice(reason);
  });

  // #1198: SessionManager re-established a session's connection in place
  // after an unexpected socket close. Re-attach the replacement client to the
  // PtySession so viewer I/O resumes (attachShellper is idempotent and
  // cancels the pending close-grace teardown). Replay is deliberately empty:
  // the ring buffer already holds the session history.
  shellperManager.on('session-reconnected', (sessionId: string, client: import('../../terminal/shellper-client.js').IShellperClient) => {
    const ptySession = getTerminalManager().findByShellperSessionId(sessionId);
    if (!ptySession) {
      log('WARN', `Shellper session ${sessionId} reconnected but no matching terminal session found`);
      return;
    }
    const info = shellperManager!.getSessionInfo(sessionId);
    let pid = -1;
    if (info) {
      pid = info.pid;
    }
    ptySession.attachShellper(client, Buffer.alloc(0), pid, ptySession.shellperSessionId ?? sessionId);
    // PIR #1475: this is the one attach site with no row rewrite behind it, and
    // the client is a FRESH connection — its WELCOME carries the shellper's
    // current argv, which may differ from what the row holds (a relaunch swapped
    // it, or the row was healed from config). Write it back so the fallback SSOT
    // converges instead of drifting. No-ops when unchanged.
    // Read the row BEFORE the write below, so `row=` reports what the reconnect
    // actually found rather than what it left behind. This is the site the log
    // was built for — the one place a fresh WELCOME can disagree with the row —
    // so a hardcoded `row=null` here would misreport exactly the case worth
    // seeing.
    const rowBefore = getTerminalSessionById(ptySession.id)?.command ?? null;
    logSessionIdentity(log, 'session-reconnected', ptySession.id, ptySession, rowBefore);
    updateTerminalCommand(ptySession.id, persistableCommand(ptySession));
    log('INFO', `Shellper session ${sessionId} re-attached to terminal ${ptySession.id}`);
  });
  const staleCleaned = await shellperManager.cleanupStaleSockets();
  if (staleCleaned > 0) {
    log('INFO', `Cleaned up ${staleCleaned} stale shellper socket(s)`);
  }

  // Periodic cleanup: catch orphaned sockets during Tower lifetime (not just at startup)
  const cleanupIntervalMs = Math.max(parseInt(process.env.SHELLPER_CLEANUP_INTERVAL_MS || '60000', 10) || 60000, 1000);
  shellperCleanupInterval = setInterval(async () => {
    try {
      const cleaned = await shellperManager!.cleanupStaleSockets();
      if (cleaned > 0) {
        log('INFO', `Periodic cleanup: removed ${cleaned} stale shellper socket(s)`);
      }
    } catch (err) {
      log('ERROR', `Periodic shellper cleanup failed: ${(err as Error).message}`);
    }
  }, cleanupIntervalMs);

  // Issue #1227: husk sweep — a stricter second pass that reaps shellpers
  // killOrphanedShellpers() can never reach, because it unconditionally
  // protects any shellper whose socket still responds. A husk (child exited,
  // shellper still listening) answers its socket, so it needs the stricter
  // unregistered+childless+aged predicate instead. See shellper-husk-sweep.ts.
  const huskGraceMs = resolveHuskGraceMs();
  const parsedHuskSweepIntervalMs = parseInt(process.env.SHELLPER_HUSK_SWEEP_INTERVAL_MS || '3600000', 10);
  const huskSweepIntervalMs = Math.max(
    Number.isNaN(parsedHuskSweepIntervalMs) ? 3600000 : parsedHuskSweepIntervalMs,
    1000,
  );
  const runHuskSweep = async (): Promise<void> => {
    try {
      const result = await sweepShellperHusks({
        socketDir,
        db: getGlobalDb(),
        graceMs: huskGraceMs,
        log: (msg: string) => log('INFO', msg),
      });
      if (result.swept > 0) {
        log('INFO', `Husk sweep: reaped ${result.swept} shellper husk(s)`);
      }
    } catch (err) {
      log('ERROR', `Husk sweep failed: ${(err as Error).message}`);
    }
  };
  shellperHuskSweepInterval = setInterval(runHuskSweep, huskSweepIntervalMs);

  log('INFO', 'Shellper session manager initialized');

  // Spec 2041: the Machine Manager's module, before the reconcile, which hands it the Machine
  // Manager's persisted row through `adoptMachineManagerSessions`.
  initMachineManager({ log, towerPort: port, shellperManager, agentFarmDir: AGENT_FARM_DIR, notify: broadcastNotification });

  // Spec 2225: the machine shells' module, before the reconcile, which hands it their persisted rows
  // through `adoptMachineShells`. It listens for each shell's exit from here on.
  initMachineShells({
    log,
    towerPort: port,
    shellperManager,
    stopTerminal: (terminalId) => stopTerminal(getTerminalManager(), terminalId, 'Machine shell close'),
  });

  // Spec 0105 Phase 4: Initialize terminal management module
  initTerminals({
    log,
    towerPort: port,
    shellperManager,
    registerKnownWorkspace,
    getKnownWorkspacePaths,
    adoptMachineManagerSessions,
    adoptMachineShells,
  });

  // Spec 2136: the conversation view's live cards, listening for turn starts from now on (they do
  // nothing while the view's setting is off).
  startConversationLive(log);

  // Issue #1047 observability: periodically report terminal ring-buffer
  // partial sizes so a no-newline TUI stream (the freeze trigger) is visible
  // in the Tower log. Cheap (O(sessions) once a minute) and .unref()'d so it
  // never holds the process open.
  terminalPartialMonitorInterval = setInterval(() => {
    try {
      const partials = getTerminalManager().inspectPartials();
      if (partials.length === 0) return;
      let maxBytes = 0;
      for (const p of partials) {
        if (p.partialBytes > maxBytes) maxBytes = p.partialBytes;
        if (p.partialBytes >= PARTIAL_WARN_BYTES) {
          log('WARN', `Terminal ${p.id} (${p.label}) ring-buffer partial at ${Math.round(p.partialBytes / 1024)} KB — large no-newline TUI stream growing unbounded (#1047)`);
        }
      }
      log('INFO', `Terminal partial monitor: ${partials.length} session(s), max partial ${Math.round(maxBytes / 1024)} KB`);
    } catch (err) {
      log('ERROR', `Terminal partial monitor failed: ${(err as Error).message}`);
    }
  }, TERMINAL_MONITOR_INTERVAL_MS);
  terminalPartialMonitorInterval.unref();

  // Spec 1313: start the mailbox backstop drainer (prunes terminal rows, then
  // periodically redelivers held mail on a clean render-gate). Replaces the
  // retired Spec 403 SendBuffer.
  startMailboxDrainer(log);

  // Spec 2303: the Attention log is fed by the reads Tower makes; a failure to store is said here.
  setAttentionLogWarning((message) => log('WARN', message));

  // Issue #1118: one-time state.db → global.db consolidation. Runs once ever
  // (strict `_consolidation` marker), BEFORE initInstances() reads architect /
  // builder rows. Migrates this boot's active state.db; satellite files are
  // recovered on demand via `afx db consolidate <path>`.
  try {
    const consolidation = runBootConsolidation(getGlobalDb());
    if (consolidation?.migrated) {
      const moved = consolidation.stats.reduce((n, s) => n + s.inserted + s.updated, 0);
      log('INFO', `state.db consolidation: migrated ${moved} row(s) from ${consolidation.sourcePath} into global.db; source renamed to ${consolidation.renamedTo}`);
    }
  } catch (err) {
    log('ERROR', `state.db consolidation failed: ${(err as Error).message}`);
  }

  // Spec 1658 (M6): on Windows, collapse every stored spelling of a workspace path
  // (VS Code's `c:\`, Git Bash's `C:\`, any other case) onto its canonical key,
  // BEFORE reconcile and initInstances() read the rows. Every boot, idempotent.
  // POSIX keeps its keys exactly as written (#1870).
  if (isWindows()) {
    try {
      // Liveness must survive PID reuse (a recorded pid now owned by an unrelated
      // process reads as dead), so take one census for start times up front: the
      // canonicalization itself runs synchronously in a transaction.
      const census = await listProcessCensus({ fresh: true });
      const startTimes = new Map<number, number>();
      for (const entry of census) {
        if (entry.creationTime !== undefined) startTimes.set(entry.pid, entry.creationTime);
      }
      const report = canonicalizeWorkspacePathRows(getGlobalDb(), {
        canonicalize: normalizeWorkspacePath,
        cronTaskId: getTaskId,
        isAlive: livenessFromStartTimes(startTimes, processExists),
      });
      for (const move of report.moved) {
        log('INFO', `workspace path canonicalized: ${move.from} -> ${move.to}`);
      }
      for (const drop of report.dropped) {
        log('WARN', `workspace path canonicalization dropped a duplicate ${drop.table} row (${drop.key}); the canonical row was kept`);
      }
      for (const terminalId of report.droppedTerminalIds) {
        log('INFO', `terminal ${terminalId}: duplicate row dropped, its process had already exited`);
      }
      for (const dup of report.liveDuplicates) {
        log('ERROR', `workspace ${dup.workspace}: ${dup.terminalIds.length} live ${dup.type} sessions claim role ${dup.roleId ?? '(none)'} (terminals ${dup.terminalIds.join(', ')}); both kept, only one is addressable; stop the one you do not want`);
      }
    } catch (err) {
      log('ERROR', `workspace path canonicalization failed: ${(err as Error).message}`);
    }
  }

  // TICK-001: Reconcile terminal sessions from previous run.
  // Must run BEFORE initInstances() so that API request handlers
  // (getInstances → getTerminalsForWorkspace) cannot race with reconciliation.
  // Without this ordering, a dashboard poll arriving during reconciliation
  // triggers on-the-fly shellper reconnection that conflicts with the
  // reconciliation's own reconnection — the shellper's single-connection
  // model causes the first client to be replaced, corrupting the session
  // and deleting the architect terminal's socket file (Bugfix #274).
  await reconcileTerminalSessions();

  // Spec 2410, R5.5: the remembered records of agents whose terminal or process the reconcile did not keep.
  sweepRememberedRecords(log);

  // Issue #2274: drop the reporter settings files of agents that are positively gone. Conservative:
  // a folder that cannot be checked, or rows that cannot be read, keep the file.
  try {
    const deleted = pruneAgentSettings({
      architectNames: workspacePath => getArchitects(workspacePath).map(row => row.name),
      folderExists: folder => {
        try {
          fs.statSync(folder);
          return true;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
          throw err;
        }
      },
    });
    if (deleted > 0) log('INFO', `Removed ${deleted} reporter settings file(s) of agents no longer here`);
  } catch (err) {
    log('WARN', `Reporter settings files not pruned: ${(err as Error).message}`);
  }

  // Issue #1809: drop global.db rows that recorded a builder worktree as a
  // workspace. Runs AFTER reconcile (liveness is known) and BEFORE the #341
  // orphan sweep, so liveness is decided before anything is killed; the prune
  // itself never signals a process and only reports live stray architects.
  pruneBuilderWorktreeWorkspaces();

  // Spec 1595: agent liveness, the one place Tower decides whether an agent's
  // process is running. Started after the reconcile so the registry it sweeps
  // is complete; it also drops the reported state of agents no longer registered.
  const agentLiveness = startAgentLiveness({
    agents: () => registeredAgents(
      getWorkspaceTerminals(),
      (terminalId) => getTerminalManager().getSession(terminalId),
      normalizeWorkspacePath,
    ),
    log: (msg: string) => log('ERROR', msg),
  });
  agentLiveness.on(AGENT_STATE_CHANGED, announceAgentStateChange);

  // Bugfix #341: Kill orphaned shellper processes not in active sessions. Must
  // run AFTER reconciliation so reconnected sessions are in the active map and
  // won't be killed. Catches shellpers from crashed tests or previous Tower
  // instances that lost their socket files.
  //
  // Issue #1685: this sweep used to be unbounded and silent on the zero-orphan
  // path, so on a flooded/wedged process table its `ps` scan + per-orphan socket
  // probes stalled here for minutes, tripping the launcher's 30s startup timeout
  // with no trace in the log. It is now time-bounded (killOrphanedShellpers
  // abandons past ORPHAN_SWEEP_TIMEOUT_MS, well under the 30s launcher timeout
  // and the 20s BOOT_READY_TIMEOUT_MS) and logs its entry + duration. It is kept
  // BEFORE markBootComplete() deliberately: an un-aged sweep must not run once
  // requests are served, or it could reap a just-spawned session whose shellper
  // is already in `ps` but not yet registered/socket-listening.
  const orphanSweepStartMs = Date.now();
  log('INFO', 'Sweeping for orphaned shellpers…');
  const orphansKilled = await shellperManager.killOrphanedShellpers();
  const orphanSweepMs = Date.now() - orphanSweepStartMs;
  if (orphansKilled < 0) {
    log('WARN', `Orphan sweep abandoned after ${orphanSweepMs}ms (exceeded ${ORPHAN_SWEEP_TIMEOUT_MS}ms budget); remaining orphans left for the next startup`);
  } else {
    log('INFO', `Orphan sweep done in ${orphanSweepMs}ms (${orphansKilled} killed)`);
  }

  // Issue #1261 test hook: widen the pre-wiring window to a known duration so
  // the startup race is deterministic instead of a function of this machine's
  // process table and session-log volume. Never set outside tests.
  const bootDelayMs = parseInt(process.env.AF_TEST_BOOT_DELAY_MS || '0', 10);
  if (bootDelayMs > 0) {
    log('WARN', `AF_TEST_BOOT_DELAY_MS=${bootDelayMs} — delaying dependency wiring (test hook)`);
    await new Promise((r) => setTimeout(r, bootDelayMs));
  }

  // Spec 0105 Phase 3: Initialize instance lifecycle module.
  // Placed after reconciliation so getInstances() cannot race with it.
  //
  // Issue #1261: this used to be the *last* step of the boot sequence, after
  // the husk sweep and the session-log retention scan — both of which scale
  // with disk state. Every route that touches `_deps` was therefore broken for
  // as long as those scans took. It only needs to follow reconciliation, so it
  // now runs here and the two maintenance sweeps run after readiness instead.
  initInstances({
    log,
    towerPort: port,
    workspaceTerminals: getWorkspaceTerminals(),
    getTerminalManager,
    shellperManager,
    getWorkspaceTerminalsEntry,
    saveTerminalSession,
    deleteTerminalSession,
    deleteWorkspaceTerminalSessions,
    deleteFileTabsForWorkspace,
    getTerminalsForWorkspace,
  });

  // Spec 2104 S1–S2 (#2102): the sign-in gate, which every start of the Machine Manager or an
  // architect asks first. Before boot completes, so no start can run without it.
  const signInShellperManager = shellperManager;
  initSignInGate({
    snapshot: harnessSnapshot,
    refreshHarness: refreshTowerHarness,
    restartSignInScreens: (harness) =>
      restartSignInScreens(harness, signInScreenCandidates(getTerminalManager(), signInShellperManager, towerBuilderHarnesses(() => getWorkspaceTerminals().values())), log),
    log,
  });

  // Spec 2320: answers Claude Code's account dialog where the machine's config says so; without that
  // setting it only reads the config. After the reconcile, so it sees every terminal that came back.
  startAccountDialogCheck({ log, notify: broadcastNotification, logDir: path.join(AGENT_FARM_DIR, 'logs') });

  // Spec 399: Initialize cron scheduler after instances are ready.
  // Spec 1313 (Phase 6): cron delivers through the mailbox + gate via `deliverCronMessage`
  // (the same single gated path as `handleSend`) instead of a blind PTY write.
  initCron({
    log,
    getKnownWorkspacePaths,
    deliver: (task, message) => deliverCronMessage(task, message, log),
    // Spec 2104 (C2): a copy's tasks are held until `afx workspace cutover`.
    isCopy: (workspacePath) => workspaceCopyOf(workspacePath) !== null,
    port,
  });

  // Spec 2296: notifications to the person, before the gate opens, so that their routes always have it.
  startNotifications(towerNotificationDeps({ announce: broadcastNotification, log, stuck: stuckHeldInMemory }));

  // Recover only already-queued quota notices, before initTunnel resumes the peer outbox.
  // Alarm history is still process-local; the outbox row already owns these message bytes.
  const heldQuotaAlarms = new Map<string, string>();
  try {
    for (const row of listHeldOutbox(getGlobalDb())) {
      if (row.fromWorkspacePath !== QUOTA_WATCH_OUTBOX_WORKSPACE) continue;
      try {
        heldQuotaAlarms.set(row.messageId, outboxMessageBody(row));
      } catch (err) {
        log('WARN', `Quota watch: queued alarm was unreadable (${(err as Error).message})`);
      }
    }
  } catch (err) {
    log('WARN', `Quota watch: could not recover queued alarm notices (${(err as Error).message})`);
  }
  const quotaWatch = new QuotaWatch({
    now: Date.now,
    settings: () => resolveQuotaAlarmSettings(loadMachineLayers()),
    send: (to, body) => sendQuotaAlarm(to, body, (message) => log('WARN', message)),
    warn: (message) => log('WARN', message),
    settled: (ids) => {
      const rows = getOutboxMany(getGlobalDb(), ids);
      const results = new Map<string, Exclude<AlarmResult, { outcome: 'queued' }> | { outcome: 'dismissed' }>();
      for (const id of ids) {
        const row = rows.get(id);
        if (row?.state === 'held') continue;
        if (row?.state === 'accepted') results.set(id, { outcome: 'accepted' });
        else if (row?.state === 'refused' || row?.state === 'expired') results.set(id, { outcome: 'refused', reason: row.lastReason ?? row.state });
        else results.set(id, { outcome: 'dismissed' });
      }
      return results;
    },
    poll: () => {
      const home = resolveUsageHome();
      if (home.kind === 'off') return;
      const terminals = getTerminalManager();
      const running = runningQuotaHarnesses(getWorkspaceTerminals(), getMachineManagerStatus(),
        (id) => terminals.getSession(id),
        (scope, name) => agentLiveness.get(normalizeWorkspacePath(scope), name)?.alive === true,
        (session, agent) => resolveProfileForSession(session, agent)?.app,
      );
      if (running.size > 0) towerQuotaReaders(home.paths, log).readers.poll(running);
    },
  }, heldQuotaAlarms);
  observeTowerQuota((reading) => quotaWatch.reading(reading));
  quotaWatchTimer = setInterval(() => quotaWatch.tick(), 60_000).unref();

  // Issue #1261: dependency wiring is complete — open the gate. Everything
  // below is maintenance or background service startup: it must not gate the
  // API, and none of it is a prerequisite for a correct response.
  markBootComplete();

  // Spec 2041: check the machine's harnesses (installed, signed in) for machine status, now and
  // every 10 minutes, off the request path. Never awaited: the checks start CLIs and wait on
  // them, and `GET /api/machine` reads only their last results.
  startHarnessRefresher(log);
  // Spec 2093: sample the machine's load and memory in use now and every minute, kept in memory
  // for 24 h, for the Overview's Machine charts (`GET /api/machine/usage`).
  startLoadHistory(log);
  // Spec 2093: read the harnesses' session records for the tokens each workspace used, now and every
  // 2 minutes, incrementally and within a 5 s budget per pass, for the Overview's Tokens column.
  startSessionTokens(log);
  // Spec 2093: count the owner's input to Tower's terminals and messages through a UI, per 6-minute
  // block and workspace, in global.db (open by now), for the Overview's Your time column.
  // Issue #2113: while `tower.reportTime` is on, unsent counts are kept for 30 days, and sent to
  // Codev Cloud after each block boundary while the tunnel is connected.
  startOwnerInputRecorder(log, machineUnsentKeeping);
  startTimeReporter(log, () => getTunnelPeerSession()?.sessionId ?? null);

  // Issue #1227: run the stricter husk sweep once at startup too, same
  // ordering requirement as killOrphanedShellpers (must run after
  // reconciliation so a reconnected session's shellper is registered).
  // Safe to run post-readiness: the sweep's predicate requires an aged
  // shellper (1h grace by default), so a session created by an incoming
  // request while the sweep runs can never match it.
  await runHuskSweep();

  // Spec 2041: start the Machine Manager unless the reconcile reconnected it or it is turned
  // off. After both startup sweeps: a just-spawned shellper is briefly unregistered and
  // childless, so neither the #341 orphan sweep nor the husk sweep above may run while it
  // starts (the husk grace alone would not cover a grace of 0). Never awaited: a Machine Manager
  // that cannot start never delays or fails Tower's start.
  startMachineManager().catch((err) => log('ERROR', `Machine Manager start failed: ${(err as Error).message}`));

  // Spec 2296: notice what changes on the Attention page, for the Machine Manager to be told. After the
  // startup reconcile, which has found the running workspaces again: before it, none would be compared.
  startAttentionComparer(log, stuckHeldInMemory);

  // Spec 2462: due follow-ups catch up after startup, directed only to their own registered opener.
  const followupDelivery = makeDeliveryPorts(log);
  stopFollowupDue = startFollowupDue(getGlobalDb(), {
    running: runningWorkspacePaths,
    mayNotify: (workspacePath, architect) => workspaceCopyOf(workspacePath) === null && getArchitectByName(workspacePath, architect) !== null,
    queued: (workspacePath, architect) => {
      followupDelivery.onHeldStateChange(workspacePath);
      void getMailboxDrainer().scheduleDrain(workspacePath, architect);
    },
    warn: (message) => log('WARN', message),
  });

  // Spec 2496: items put on ice until a date come back at it, each with its one line, after startup too.
  stopIceDue = startIceDue(getGlobalDb(), {
    running: runningWorkspacePaths,
    isCopy: (workspacePath) => workspaceCopyOf(workspacePath) !== null,
    architects: (workspacePath) => getArchitects(workspacePath).map((architect) => architect.name),
    save: saveAttentionTabLine,
    queued: (workspacePath, architect) => {
      followupDelivery.onHeldStateChange(workspacePath);
      void getMailboxDrainer().scheduleDrain(workspacePath, architect);
    },
    warn: (message) => log('WARN', message),
  });

  // Issue #1668: reconcile the IDE server across a Tower restart — adopt a live
  // one (no orphan) or respawn a recorded-but-dead one. Post-readiness and
  // NOT awaited: a respawn's readiness wait must never delay the rest of boot,
  // and a failure here never affects Tower itself.
  reconcileIdeServer(log).catch((err) => log('ERROR', `IDE server reconcile failed: ${(err as Error).message}`));

  // Issue #1238: PTY session log retention. Session logs are per-session files
  // in ~/.agent-farm/logs that nothing ever deleted, so they accreted forever
  // (19 GB / 29,728 files on an audited machine). Sweep aged-out logs at
  // startup and then daily. Deliberately placed AFTER reconcileTerminalSessions
  // so surviving sessions are in the terminal manager's map and are excluded by
  // id — the sweep must never unlink a log whose fd is still open.
  const logRetentionDays = resolveLogRetentionDays();
  const sessionLogDir = path.join(AGENT_FARM_DIR, 'logs');
  const runSessionLogSweep = (): void => {
    try {
      sweepSessionLogs({
        logDir: sessionLogDir,
        retentionMs: logRetentionDays * MS_PER_DAY,
        activeSessionIds: getTerminalManager().listSessions().map((s) => s.id),
        log: (msg: string) => log('INFO', msg),
      });
    } catch (err) {
      log('ERROR', `Session log sweep failed: ${(err as Error).message}`);
    }
  };
  if (logRetentionDays === 0) {
    log('INFO', 'Session log retention disabled (AGENT_FARM_LOG_RETENTION_DAYS=0)');
  } else {
    runSessionLogSweep();
    const footprint = measureSessionLogs(sessionLogDir);
    log(
      'INFO',
      `Session logs: ${footprint.files} file(s), ${formatBytes(footprint.bytes)} ` +
      `(retention ${logRetentionDays}d)`,
    );
    sessionLogSweepInterval = setInterval(runSessionLogSweep, resolveLogSweepIntervalMs());
    sessionLogSweepInterval.unref();
  }

  // Spec 2337 R1.5: the paste-image route's files are kept a day from their own upload, so a sweep
  // never removes one just pasted. At start, then hourly.
  const runPasteImageSweep = (): void => {
    try {
      const sweep = sweepPasteImages(Date.now());
      if (sweep.removed > 0) log('INFO', `Pasted images: removed ${sweep.removed} a day old`);
      if (sweep.failed.length > 0) log('ERROR', `Pasted images: could not remove ${sweep.failed.length}: ${sweep.failed.join('; ')}`);
    } catch (err) {
      log('ERROR', `Pasted image sweep failed: ${(err as Error).message}`);
    }
  };
  runPasteImageSweep();
  pasteImageSweepInterval = setInterval(runPasteImageSweep, PASTE_IMAGE_SWEEP_INTERVAL_MS);
  pasteImageSweepInterval.unref();

  // Spec 0097 Phase 4 / Spec 0105 Phase 2: Initialize cloud tunnel.
  // Deliberately after markBootComplete(): connectTunnel() talks to a remote
  // service, so gating local API readiness on it would make an unreachable
  // cloud endpoint look like a broken Tower.
  await initTunnel(
    {
      port,
      log,
      workspaceTerminals: getWorkspaceTerminals(),
      terminalManager: getTerminalManager(),
      peerReads: towerPeerReadSources(() => shellperManager?.socketDir ?? null, log),
    },
    { getInstances },
  );
}

// Initialize terminal WebSocket server (Phase 2 - Spec 0090)
// handleProtocols echoes the non-secret marker subprotocol back on the
// handshake (advisory GHSA-xvjp-7748-v88v Layer 2) so strict `ws` clients that
// offer it accept the connection; the `codev-key.<KEY>` token the client also
// offers is validated at the upgrade and never echoed.
terminalWss = new WebSocketServer({
  noServer: true,
  handleProtocols: (protocols: Set<string>) => selectWsSubprotocol(protocols),
});

// Spec 0105 Phase 5: WebSocket upgrade handler extracted to tower-websocket.ts. A terminal
// socket through the tunnel without the key is admitted only from the connected Codev Cloud
// server's Origin (#2403).
setupUpgradeHandler(server, terminalWss, port, connectedCloudServerUrl);

