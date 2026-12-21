/**
 * HTTP route handlers for tower server.
 * Spec 0105: Tower Server Decomposition — Phase 6
 *
 * Contains all HTTP request routing and response logic.
 * The orchestrator (tower-server.ts) creates the HTTP server and
 * delegates to handleRequest() for all HTTP requests.
 *
 * NOTE: This file exceeds the 900-line guideline because it contains
 * all HTTP route handlers (~30 routes) which share a single responsibility
 * (HTTP request handling). Splitting would create arbitrary boundaries
 * without improving cohesion. See spec: "cohesion trumps arbitrary ceilings."
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir, networkInterfaces } from 'node:os';
import { decodeWorkspacePath } from '../lib/tower-client.js';
import { readCloudConfig } from '../lib/cloud-config.js';
import { fileURLToPath } from 'node:url';
import { version } from '../../version.js';
import { buildId, describeCommit, notLiveNotice, runningBuild } from '../../lib/build-info.js';
import { sanitizeAgentEnv, withTowerPort } from '../../lib/agent-env.js';

const execAsync = promisify(exec);
import type { SessionManager } from '../../terminal/session-manager.js';
import type { PtySessionInfo } from '../../terminal/pty-session.js';
import type { AddressBookResponse, AgentAddress, BuilderSpawnedPayload, DashboardState, TowerVersionInfo, TowerLiveness, HeldMessage, SetWorkspaceAddressNameResponse, InboxDismissResponse, InboxReleaseResponse, MachineManagerAction } from '@cluesmith/codev-types';
import {
  getArchitectByName,
  getArchitects,
  getBuilders,
  setArchitectByName,
  getRegisteredWorkspaces,
  setWorkspaceAddressName,
  workspaceCopyOf,
  pendingTrustOffer,
  importedBuilderOfCopy,
} from '../state.js';
import { stoppedImportedBuilderText } from '../lib/workspace-import/builder-notices.js';
import { isSameWorkspace, printableAddressName, validateProposedName, workspaceAddressName } from '../utils/workspace-address.js';
import { DEFAULT_ARCHITECT_NAME } from '../utils/architect-name.js';
import { chosenLaunchOf, type ChosenLaunch } from '../utils/launch-profiles.js';
import { DEFAULT_COLS, defaultSessionOptions } from '../../terminal/index.js';
import type { SSEClient, WorkspaceTerminals } from './tower-types.js';
import { isMachineShellSession, isWorkspaceSession } from './tower-types.js';
import { parseJsonBody, BodyTooLargeError, refuseOversizedBody, isRequestAllowed, isAllowedOrigin, isAllowedHost, getExpectedKey, escapeHtml, decideForwardAuthorization, ideForwardSetCookie, PANE_ROUTE_PREFIX, PANE_FILES } from '../utils/server-utils.js';
import {
  TOWER_KEY_HEADER,
  LEGACY_WEB_KEY_HEADER,
  VSCODE_USER_SENDER,
  ATTENTION_CHANGES_SENDER,
  DECISIONS_TAB_SENDER,
  DECISIONS_API,
  TOWER_LIVENESS_ROUTE,
  REMOTE_HELD_ON_FAULT_ERROR,
  DIALOG_SHOWING_ERROR,
  NO_INPUT_BOX_ERROR,
  REMOTE_REFUSED_ERROR,
  PASTE_IMAGE_MAX_BYTES,
  PASTE_IMAGE_MAX_MB,
} from '@cluesmith/codev-types';
import type { RemoteSendAnswer, RemoteSendRefusal, SessionProcessNotEnded, StuckTerminal } from '@cluesmith/codev-types';
import type { MachineShellRefusal, MachineShellRefusalCode, MachineShellResponse, MachineShellsResponse } from '@cluesmith/codev-types';
import { isWindows } from '../../lib/platform.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { expandHomePath } from '../../lib/host-paths.js';
import { isInsideCodevSession } from '../../terminal/shellper-endpoint.js';
import { isAttachViewerId } from '../../terminal/size-holder.js';
import {
  isRateLimited,
  normalizeWorkspacePath,
  getWorkspaceName,
  getLanguageForExt,
  workspaceFileHeaders,
  serveStaticFile,
  persistableCommand,
  logSessionIdentity,
  uniqueShellLabel,
  MIME_TYPES,
} from './tower-utils.js';
import { PaneAssets, acceptsGzip, PANE_IMMUTABLE_CACHE } from './pane-assets.js';
import { handleTunnelEndpoint } from './tower-tunnel.js';
import { TUNNEL_PROXY_HEADER, isOverTunnel, notOverTunnelMessage } from '../lib/tunnel-client.js';
import { logSafe } from '../utils/log-safe.js';
import { handleIdeApi, ensureIdeServerLive, ideAvailability, machineIdeAvailability } from './ide-server.js';
import { matchIdePrefix, forwardIdeHttp } from './ide-forward.js';
import { getWorktreeConfig, getActivityHooks, getResolvedCommands } from '../utils/config.js';
import { windowsShellRequest } from '../../lib/platform/windows/git-bash-launch.js';
import { commandLaunch } from '../../lib/platform/command-launch.js';
import { ensureCodevConfigWatcher } from './codev-config-watcher.js';
import {
  handleDecisionsAnswer,
  handleDecisionsAsk,
  handleDecisionsGet,
  handleDecisionsHistory,
  handleDecisionsIce,
  handleDecisionsImage,
  handleDecisionsRule,
  handleDecisionsUnice,
  handleDecisionsThread,
  handleDecisionsWorkspaceStopped,
  handleRequestsDone,
  handleRequestsGet,
  handleRequestsPost,
  handleRequestsTrack,
  handleFollowupOpen,
  handleFollowupDone,
  type DecisionsRouteKind,
} from './decisions/routes.js';
import type { ThreadPorts } from './decisions/thread.js';
import { activeFollowupSummaries } from '../db/attention-followups.js';
import { decisionsFilePresent } from './decisions/file.js';
import { hasTeam, loadTeamMembers, loadMessages, type TeamMember, type TeamMessage } from '../../lib/team.js';
import { fetchTeamGitHubData, type TeamMemberGitHubData } from '../../lib/team-github.js';
import {
  parseTarget,
  resolveTarget,
  resolveAgentInRegistry,
  broadcastMessage,
  isResolveError,
  crossWorkspaceOrigin,
  runningWorkspacePaths,
  peerSenderOf,
  isMachineManagerSender,
  resolveRemoteWorkspace,
  type MessageRecipient,
  type ResolveError,
  type ResolveResult,
  type SenderContext,
  type MachineManagerResolveResult,
} from './tower-messages.js';
import { machineManagerHoldNote, machineManagerPresence } from './machine-manager-presence.js';
import { addressBook } from './tower-address-book.js';
import { handleCommandRoute, COMMAND_ROUTE } from './command-relay.js';
import { handleCanvasRoute, CANVAS_ROUTE_PREFIX } from './canvas-relay.js';
import { createPeerRouteHandler, PEER_ROUTE_PREFIX, type PeerRouteDeps } from './peer-routes.js';
import { handleNotificationReport, handleNotificationsStatus, handleNotificationsTake, handleNotificationTarget, handleNotifyPerson } from './notification-routes.js';
import { notificationService } from './notifications.js';
import type { PeerReadSources } from '../peer/reads.js';
import { peerCloudRouteDeps, peerOutbox, peerSender } from '../peer/cloud-wiring.js';
import { outboxMessageBody, outboxMessageView, peerNamer } from '../peer/surfaces.js';
import { getOutbox, QUOTA_WATCH_OUTBOX_WORKSPACE } from '../peer/store.js';
import { HUMAN_APPROVAL_FLAG } from '../peer/switch.js';
import { PeerSendHeldOnFaultError, type PeerSendResult } from '../peer/sender.js';
import { agentIdReservationError, isRemoteAddress, localAddressOnlyMessage, namesATower } from '../utils/agent-names.js';
import { formatAddress, MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import { loadMachineLayers, resolvePeerSettings } from '../../lib/config.js';
import {
  formatArchitectMessage,
  formatArchitectToBuilderMessage,
  formatBuilderMessage,
  formatCrossWorkspaceMessage,
  formatMachineManagerMessage,
  formatUserViaVsCodeMessage,
  formatUserViaAttentionTabMessage,
  isArchitectSenderId,
  formatQuotaWatchMessage,
  isSafeSenderId,
  messageLimitError,
  messageTooLargeError,
  MAX_MESSAGE_BYTES,
  remoteSenderText,
} from '../utils/message-format.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { writeEscapeToSession } from './message-write.js';
import { makeDeliveryPorts, getMailboxDrainer, notifyHeldStateChanged, resolveProfileForSession, agentKindOf, noInputBoxFor, predatesOutputFixFor, withHeldFacts } from './mailbox-wiring.js';
import type { AlarmResult } from './quota/watch.js';
import {
  INTERRUPT_KEY_BYTES,
  enterAfterEscape,
  interruptRefusedNote,
  notWrittenNote,
  writeDelayedInterruptKey,
  writeInterrupt,
  type InterruptKey,
  type InterruptOutcome,
} from './interrupt-enter.js';
import { keysRefusedMessage, lockedScreen, submitUnlessRecognisedScreen } from './recognised-screen.js';
import { warnIfMailWillBeHeld } from './agent-profile.js';
import { agentKey, deliverAgentMailSerialized, scopeLabel, type DeliveryOutcome, type DeliveryPorts } from './mailbox-delivery.js';
import { deliverCronMail, CRON_SENDER, type CronDeliveryResult } from './cron-delivery.js';
import {
  enqueue as enqueueMailbox,
  getById as getMailboxById,
  markDelivered as markMailboxDelivered,
  listHeld as listHeldMailbox,
  dismiss as dismissMailbox,
  release as releaseMailbox,
  readRemoteOwnerEmail,
  readRemoteSender,
  reportedReason as reportedMailboxReason,
  reportedDetail as reportedMailboxDetail,
  type EnqueueInput,
  type MailScope,
} from '../db/mailbox.js';
import type { DbMailbox, MailboxReason } from '../db/types.js';
import { formatVerdict, isRecognisedScreen, isUnverifiedScreen, type RecognisedScreenDetail } from '@cluesmith/codev-sdk/hold-verdict';
// Spec 1273 per-terminal submission lock. Originally the anti-fusion lock for the two
// explicit human-bypass paths (escape + interrupt); since Issue #1365 the gated mailbox
// delivery path takes it too, so it now serializes the whole write edge of a terminal.
// The operator paths pass a wait ceiling — see OPERATOR_SUBMIT_WAIT_CEILING_MS.
import { submitToSession, OPERATOR_SUBMIT_WAIT_CEILING_MS, type LockedWrite } from './session-submit.js';
import { writePasteImage } from './paste-images.js';
// Spec 1307 `--delay` — Tower-side deferred delivery, re-homed onto the Spec 1313
// mailbox (the merge that carried this feature was flattened by a later rebase, so it
// is grafted here explicitly): the due-time callback enqueues to the mailbox and
// triggers a gated drain (see handleSend), so a delayed message delivers onto a
// render-verified empty prompt like any normal send — never force-injected.
import { scheduleDelayedSend, validateDelaySeconds } from './delayed-send.js';
import {
  getKnownWorkspacePaths,
  getAllKnownWorkspacePaths,
  getInstances,
  getDirectorySuggestions,
  launchInstance,
  stopTerminal,
  instancesReady,
  isWorkspaceRunning,
  holdsTerminals,
  stopInstance,
  addArchitect,
  removeArchitect,
} from './tower-instances.js';
import { OverviewCache, builderEstimateFor } from './overview.js';
import { handleAgentLifecycle } from './agent-state/route.js';
import { handleConversationViewSetting } from './conversation/setting.js';
import { EVENT_STREAM_HEADERS } from './event-stream-headers.js';
import {
  conversationAgents,
  handleConversationPage,
  handleConversationStream,
  handleMachineConversationPage,
  handleMachineConversationStream,
  harnessOfTerminal,
  askReported,
  interruptWritten,
} from './conversation/tower.js';
import { agentStateStore } from './agent-state/store.js';
import { resolveAgentIdentity } from './agent-state/identity.js';
import { machineManagerAgentState } from './agent-state/machine-scope.js';
import { ForeignSessions, lookupSessionInDirs } from './agent-state/foreign-session.js';
import { derivedFromRecord } from '../utils/session-lineage.js';
import { acceptReportedRecord, claudeHome } from './conversation/record-location.js';
import { claudeProjectDirNames } from '../utils/claude-session-discovery.js';
import { architectsNotStarted } from './architects-not-started.js';
import { applyLiveAgentFacts, liveArchitects, liveBuilderRoleIds } from './live-agents.js';
import {
  fetchIssue,
  fetchPR,
  searchIssues,
  fetchPRList,
  fetchCurrentUser,
  probeGhGraphqlRateLimit,
  parseLinkedIssue,
  parseArea,
} from '../../lib/github.js';
import type { IssueSearchItem, IssueSearchResponse } from '@cluesmith/codev-types';
import { computeAnalytics } from './analytics.js';
import { cronHold, getAllTasks, executeTask, getTaskId } from './tower-cron.js';
import { getGlobalDb, GLOBAL_CURRENT_VERSION } from '../db/index.js';
import { listProcessCensus } from './process-census.js';
import { containsBuildersSegment } from '../utils/builder-worktree-identity.js';
import {
  computeRegisteredShellperPids,
  findHuskShellpers,
  sweepShellperHusks,
  resolveHuskGraceMs,
  startTimeLookupFor,
} from './shellper-husk-sweep.js';
import { fleetMemory, isTowerShellper, readMachineStatus, towerMachineStatusSources } from './machine-status.js';
import { handleAttentionHistory } from './attention-history.js';
import { readMachineDecisions, towerMachineDecisionsSources, towerPeerAttention, towerThreadReader, towerWorkspaceAttention, withMachineStuck, withMachineThreads, withTerminalOverTunnel } from './machine-decisions.js';
import { stuckInWorkspace, stuckInWorkspaces, towerStuckSources } from './stuck-terminals.js';
import { SharedMachineAgentsRead, machineAgentsReport, towerMachineAgentsSources } from './machine-agents.js';
import { readMachineUsage, towerMachineUsageSources } from './machine-usage.js';
import { askTowerQuota, type QuotaDeps } from './quota/index.js';
import { REMOVE_RECORDS_ROUTE, handleRemoveRecords, towerWorkspaceRemovalDeps } from './workspace-removal.js';
import { CUTOVER_ROUTE, IMPORT_RECORDS_ROUTE, handleCutover, handleImportRecords, towerWorkspaceImportDeps } from './workspace-import.js';
import type { CronTask } from './tower-cron.js';
import {
  getWorkspaceTerminals,
  getTerminalManager,
  getWorkspaceTerminalsEntry,
  getNextShellId,
  saveTerminalSession,
  isSessionPersistent,
  deleteTerminalSession,
  removeTerminalFromRegistry,
  deleteWorkspaceTerminalSessions,
  deleteFileTabsForWorkspace,
  saveFileTab,
  deleteFileTab,
  getRehydratedWorkspace,
  isStartupReconcileSettled,
  whenStartupReconcileSettled,
  getTerminalSessionById,
  getActiveShellLabels,
  updateTerminalLabel,
} from './tower-terminals.js';
import { getMachineManagerStatus, isMachineManagerTerminal, machineManagerAction } from './machine-manager.js';
import {
  MachineShellError,
  closeMachineShell,
  isMachineShellRow,
  isMachineShellTerminal,
  listMachineShells,
  machineShellsReady,
  openMachineShell,
  renameMachineShell,
} from './machine-shells.js';
import { signInGate } from './sign-in-gate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Singleton cache for overview endpoint (Spec 0126 Phase 4)
// #1645: the gh reset probe is enabled here, in Tower, and nowhere else.
const overviewCache = new OverviewCache({ probe: probeGhGraphqlRateLimit });

// Spec 2045: the machine's agents read, built from the overview's functions and its cache's held
// forge facts, and shared across callers as the overview's builds are.
const machineAgentsRead = new SharedMachineAgentsRead(towerMachineAgentsSources(overviewCache));

/** What the Stuck items are judged from (Spec 2294). */
const stuckSources = towerStuckSources(overviewCache);

/**
 * Spec 2296: the Stuck items of these workspaces, one list each, for a reader with no page (the Attention
 * comparison and the notifications). The page's judgment, over the terminals Tower holds in memory: never a
 * read that could reconnect a session. The Machine Manager's own record is not among them.
 */
export async function stuckHeldInMemory(workspacePaths: readonly string[]): Promise<StuckTerminal[][]> {
  const held = async (workspaceRoot: string): Promise<WorkspaceTerminals> =>
    getWorkspaceTerminals().get(workspaceRoot) ?? { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: new Map() };
  return (await stuckInWorkspaces({ ...stuckSources, terminals: held }, workspacePaths)).stuck;
}

/** Issue #2274: which lifecycle reports name a session that is not the named agent's. */
const foreignSessions = new ForeignSessions({
  claudeHome: () => claudeHome(process.env),
  acceptRecord: acceptReportedRecord,
  projectDirNames: claudeProjectDirNames,
  lookupSession: (folder, sessionId, home) => lookupSessionInDirs(home, claudeProjectDirNames(folder), sessionId),
  derivedFrom: derivedFromRecord,
  architectRows: workspacePath => getArchitects(workspacePath).map(row => ({ name: row.name, sessionId: row.sessionId ?? null })),
});

/**
 * What the reads of this Tower are built from (Spec 2125 section 6), for the peer routes and for a
 * peer's read alike: the same calls the `/api/machine*` routes make, the agents read's shared build
 * included (without the IDE's availability, which no read carries).
 */
export function towerPeerReadSources(shellperSocketDir: () => string | null, log?: QuotaDeps['log']): PeerReadSources {
  return {
    machine: () => readMachineStatus(towerMachineStatusSources(shellperSocketDir)),
    agents: () => machineAgentsRead.read(),
    // Issue #2449: the Attention page's judgment over the terminals held in memory: a read never
    // reconnects a session.
    stuck: (workspacePaths) => stuckHeldInMemory(workspacePaths),
    // Plain: another Tower is sent no questions or answers (Spec 2209), which would also move the
    // file's version its paging compares.
    decisions: () => readMachineDecisions(towerMachineDecisionsSources()),
    // Issue #2452: the readers the usage read asks, asked the same way: a reading starts only when due.
    quota: async () => ({ generatedAt: new Date().toISOString(), quota: askTowerQuota(log) }),
    attentionLog: (workspacePaths, since) => towerPeerAttention(workspacePaths, since),
    followups: (workspacePaths) => {
      const db = getGlobalDb();
      return db.transaction(() => new Map(workspacePaths.map((path) =>
        [path, activeFollowupSummaries(db, normalizeWorkspacePath(path))] as const)))();
    },
    workspaceNamed: (name) => resolveRemoteWorkspace(name),
  };
}

/**
 * Forget the builds shared across requests: the overview's (Issue #2036) and the machine's agents
 * read (Spec 2045). Tower calls this on every SSE broadcast, so the refetch the broadcast triggers
 * in each window builds from state after the change instead of reusing a build from before it.
 */
export function dropSharedBuilds(): void {
  overviewCache.dropSharedBuilds();
  machineAgentsRead.drop();
}

// Spec 1313: the in-memory SendBuffer (Spec 403) is retired. Every send is now
// persisted to the durable `mailbox` table before the response and delivered only
// through the render-gate; the backstop drainer lifecycle lives in
// `mailbox-wiring.ts` (startMailboxDrainer / stopMailboxDrainer), wired from
// tower-server. There is no shutdown force-flush — held rows survive in SQLite.

// ============================================================================
// Route context — dependencies provided by the orchestrator
// ============================================================================

export interface RouteContext {
  log: (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;
  port: number;
  /** Version of the running Tower process — served by `GET /api/version` (#983). */
  version: string;
  /** ISO-8601 timestamp of when this Tower process started — served by `GET /api/version` (#983). */
  startedAt: string;
  templatePath: string | null;
  reactDashboardPath: string;
  hasReactDashboard: boolean;
  getShellperManager: () => SessionManager | null;
  broadcastNotification: (notification: { type: string; title: string; body: string; workspace?: string }) => void;
  addSseClient: (client: SSEClient) => boolean;
  removeSseClient: (id: string) => void;
  /**
   * Begin a graceful shutdown (Spec 1658): `afx tower stop` on Windows, where a
   * signal is a hard kill that skips the shutdown path. Absent in route tests.
   */
  requestShutdown?: (reason: string) => void;
}

// ============================================================================
// Route dispatch table — exact-match routes (O(1) lookup)
// ============================================================================

type RouteEntry = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: RouteContext,
) => Promise<void> | void;

/**
 * Issue #2126: the Machine Manager's routes under their names before Codev 4.0.1 (the Site
 * Manager's), each with its name now. Each answers 410 `RENAMED`, saying this Tower is newer and
 * naming the new route, so an older client (a 4.0.0 `afx`, or a Tower page loaded before the
 * update) says why it failed. Nothing answers under both names.
 */
export const RETIRED_MACHINE_ROUTES: ReadonlyArray<readonly [retired: string, current: string]> = [
  ['GET /api/site-manager', 'GET /api/machine-manager'],
  ['POST /api/site-manager/start', 'POST /api/machine-manager/start'],
  ['POST /api/site-manager/stop', 'POST /api/machine-manager/stop'],
  ['POST /api/site-manager/restart', 'POST /api/machine-manager/restart'],
  ['GET /api/site', 'GET /api/machine'],
  ['GET /api/site/decisions', 'GET /api/machine/decisions'],
  ['GET /api/site/agents', 'GET /api/machine/agents'],
  ['GET /api/site/usage', 'GET /api/machine/usage'],
];

/** The refusal of a route in {@link RETIRED_MACHINE_ROUTES}. */
function handleRetiredMachineRoute(res: http.ServerResponse, retired: string, current: string): void {
  const routePath = (route: string): string => route.slice(route.indexOf(' ') + 1);
  res.writeHead(410, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: 'RENAMED',
    message: `this Tower is newer (Codev ${version}): the Site Manager is now the Machine Manager, and ` +
      `${routePath(retired)} is ${routePath(current)}. Update the Codev that asked, and run it again`,
  }));
}

const ROUTES: Record<string, RouteEntry> = {
  'GET /health':          (_req, res, _url, ctx) => handleHealthCheck(res, ctx),
  [`GET ${TOWER_LIVENESS_ROUTE}`]: (_req, res, _url, ctx) => handleLiveness(res, ctx),
  'GET /api/shellpers/husks': (_req, res, _url, ctx) => handleHuskPreview(res, ctx),
  'POST /api/shellpers/husks/sweep': (_req, res, _url, ctx) => handleHuskSweep(res, ctx),
  'GET /api/workspaces':  (_req, res) => handleListWorkspaces(res),
  'POST /api/terminals':  (req, res, _url, ctx) => handleTerminalCreate(req, res, ctx),
  'GET /api/terminals':   (_req, res) => handleTerminalList(res),
  'GET /api/status':      (req, res) => handleStatus(req, res),
  // Spec 2041: the Machine Manager's state and controls. Not tunnel-blocked on purpose: the
  // landing page's Start, Stop and Restart work through Codev Cloud's proxy, as launch does.
  'GET /api/machine-manager': (_req, res) => handleMachineManagerState(res),
  'POST /api/machine-manager/start':   (_req, res, url) => handleMachineManagerAction(res, 'start', url),
  'POST /api/machine-manager/stop':    (_req, res, url) => handleMachineManagerAction(res, 'stop', url),
  'POST /api/machine-manager/restart': (_req, res, url) => handleMachineManagerAction(res, 'restart', url),
  // Spec 2041: how the machine stands (machine status), behind the key like every non-public route.
  'GET /api/machine':        (_req, res, _url, ctx) => handleMachineStatus(res, ctx),
  // Spec 2045: every running workspace's open decisions, for the landing page's Machine view. Machine
  // scope and behind the key, like `/api/machine`.
  'GET /api/machine/decisions': (_req, res) => handleMachineDecisions(res),
  // Spec 2303: the kept log of Attention items and requests, for `afx attention` on this machine alone:
  // behind the key, and refused through Codev Cloud's tunnel. Not one of another Tower's reads.
  'GET /api/machine/attention-history': (req, res, url) => handleAttentionHistory(req, res, url, getGlobalDb),
  // Spec 2045: every known workspace's architects and builders, for the Machine view's tree. Machine
  // scope and behind the key, like `/api/machine`.
  'GET /api/machine/agents': (req, res) => handleMachineAgents(req, res),
  // Spec 2093: the machine's load over 24 h and the owner's usage, for the Overview. Machine scope
  // and behind the key, like `/api/machine`; its figures are on this read only, never on `/api/machine`.
  'GET /api/machine/usage': (_req, res, _url, ctx) => handleMachineUsage(res, ctx),
  // Spec 2225: machine shells, opened from the machine page and belonging to no workspace. Behind
  // the key like every non-public route, and not tunnel-blocked: through Codev Cloud they work, as
  // the workspace shell route does. Not one of another Tower's reads.
  'GET /api/machine-shells':  (_req, res, _url, ctx) => handleMachineShellList(res, ctx),
  'POST /api/machine-shells': (_req, res, _url, ctx) => handleMachineShellOpen(res, ctx),
  // Issue #2395: the image upload of Tower's own page (the Machine Manager's conversation and terminal,
  // machine shells, the Attention view), the workspace route's own handler. Behind the key like every
  // non-public route, and not tunnel-blocked: through Codev Cloud it works, as the workspace route does.
  // Another Tower reaches this machine only at the peer entry point, never here.
  'POST /api/paste-image': (req, res, url, ctx) => handlePasteImageUpload(req, res, ctx.log, url),
  // Issue #2126: the same routes under their names before 4.0.1, refused as renamed.
  ...Object.fromEntries(RETIRED_MACHINE_ROUTES.map(([retired, current]): [string, RouteEntry] => [
    retired,
    (_req, res) => handleRetiredMachineRoute(res, retired, current),
  ])),
  'POST /api/shutdown':   (req, res, _url, ctx) => handleShutdown(req, res, ctx),
  'GET /api/version':     (_req, res, _url, ctx) => handleVersion(res, ctx),
  'GET /api/overview':    (_req, res, url, ctx) => handleOverview(res, url, undefined, ctx),
  'GET /api/issue':       (_req, res, url) => handleIssueView(res, url),
  'GET /api/pr':          (_req, res, url) => handlePRView(res, url),
  'GET /api/issue-search': (_req, res, url) => handleIssueSearch(res, url),
  'GET /api/worktree-config': (_req, res, url) => handleWorktreeConfigView(res, url),
  'GET /api/activity-hooks': (_req, res, url) => handleActivityHooksView(res, url),
  'GET /api/analytics':   (_req, res, url) => handleAnalytics(res, url),
  'POST /api/overview/refresh': (_req, res, _url, ctx) => handleOverviewRefresh(res, ctx),
  'GET /api/events':      (req, res, _url, ctx) => handleSSEEvents(req, res, ctx),
  'POST /api/notify':     (req, res, _url, ctx) => handleNotify(req, res, ctx),
  // Spec 2296: notifications to the person. The two routes that carry an id are in handleRequest.
  'GET /api/notifications':       (_req, res) => handleNotificationsStatus(res, notificationService()),
  'POST /api/notifications':      (req, res) => handleNotifyPerson(req, res, notificationService()),
  'POST /api/notifications/take': (req, res) => handleNotificationsTake(req, res, notificationService()),
  // Spec 1595: write-only lifecycle ingestion; key-authenticated like every non-public route.
  'POST /api/agent-lifecycle': (req, res, _url, ctx) => handleAgentLifecycle(req, res, {
    store: agentStateStore,
    resolve: identity => resolveAgentIdentity(identity),
    machine: machineManagerAgentState(),
    log: ctx.log,
    // Spec 2410 (R13.4): the real-session check's capture, only under CODEV_DEBUG.
    traceReceived: process.env.CODEV_DEBUG ? line => ctx.log('INFO', line) : undefined,
    terminalOf: agent => conversationAgents().findByStateKey(agent.workspacePath, agent.agentId)?.terminalId ?? null,
    foreign: (identity, event) => foreignSessions.judge(identity, event.sessionId, event.record) === 'foreign',
  }),
  // Spec 2136: the owner's conversation view setting, one value for the whole Tower; also served
  // under every workspace's base (handleWorkspaceRoutes).
  'GET /api/conversation-view/setting': (req, res, _url, ctx) => handleConversationViewSetting(req, res, ctx),
  'PUT /api/conversation-view/setting': (req, res, _url, ctx) => handleConversationViewSetting(req, res, ctx),
  // Other methods answer 405 here as under a workspace's base, rather than falling through to 404.
  'POST /api/conversation-view/setting': (req, res, _url, ctx) => handleConversationViewSetting(req, res, ctx),
  'PATCH /api/conversation-view/setting': (req, res, _url, ctx) => handleConversationViewSetting(req, res, ctx),
  'DELETE /api/conversation-view/setting': (req, res, _url, ctx) => handleConversationViewSetting(req, res, ctx),
  'GET /api/browse':      (_req, res, url) => handleBrowse(res, url),
  'POST /api/create':     (req, res, _url, ctx) => handleCreateWorkspace(req, res, ctx),
  'POST /api/launch':     (req, res) => handleLaunchInstance(req, res),
  'POST /api/stop':       (req, res) => handleStopInstance(req, res),
  // Spec 2041: the purge after `afx workspace remove` deleted the directory; refuses while it
  // exists or anything runs. `dryRun` reports the same check without changing anything.
  [`POST ${REMOVE_RECORDS_ROUTE}`]: (req, res, _url, ctx) =>
    handleRemoveRecords(req, res, towerWorkspaceRemovalDeps(
      () => ctx.getShellperManager()?.socketDir ?? null,
      // The workspace left Recent, and mail it sent to other workspaces may have been cancelled.
      () => ctx.broadcastNotification({ type: 'overview-changed', title: 'Workspace removed', body: 'records purged' }),
    )),
  // Spec 2104: the rows of `afx workspace import`, written once its files are in place;
  // `dryRun` reports every refusal without writing. Also records the answer to a trust offer.
  [`POST ${IMPORT_RECORDS_ROUTE}`]: (req, res, _url, ctx) =>
    handleImportRecords(req, res, towerWorkspaceImportDeps(
      homedir,
      // A new workspace is listed.
      () => ctx.broadcastNotification({ type: 'overview-changed', title: 'Workspace imported', body: 'records written' }),
    )),
  // Spec 2104 (C6): declare a copy the live workspace. Never sends anything to another Tower.
  [`POST ${CUTOVER_ROUTE}`]: (req, res, _url, ctx) =>
    handleCutover(req, res, towerWorkspaceImportDeps(
      homedir,
      // Its copy label clears in every window.
      () => ctx.broadcastNotification({ type: 'overview-changed', title: 'Workspace cut over', body: 'now the live one' }),
    )),
  'POST /api/send':       (req, res, _url, ctx) => handleSend(req, res, ctx),
  'GET /api/inbox':       (_req, res, url) => handleInboxList(res, url),
  'GET /api/address-book': (_req, res, url) => handleAddressBook(res, url),
  'GET /api/cron/tasks':  (_req, res, url) => handleCronList(res, url),
  'GET /':                (_req, res, _url, ctx) => handleDashboard(res, ctx),
  'GET /index.html':      (_req, res, _url, ctx) => handleDashboard(res, ctx),
};

/**
 * Issue #1261: tell "Tower isn't wired up yet" apart from "no such thing".
 * A route that needs the instances module must not report a missing terminal
 * (404) or a successful kill (204) when the truth is that it could not act at
 * all. 503 + Retry-After says so, and matches what `stopInstance()` already
 * returns in the same situation.
 *
 * Tower's readiness gate holds requests until boot completes, so these guards
 * should be unreachable in practice — they exist so the failure mode, if the
 * gate is ever bypassed, is honest rather than misleading.
 */
function respondStartingUp(res: http.ServerResponse): void {
  res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
  res.end(JSON.stringify({
    error: 'STARTING_UP',
    message: 'Tower is still starting up. Try again shortly.',
  }));
}

/** What the peer routes read in production (Spec 1967): the live Tower, its database and config. */
function peerRouteDeps(ctx: RouteContext): PeerRouteDeps {
  return {
    db: getGlobalDb,
    now: Date.now,
    world: () => ({
      registered: getRegisteredWorkspaces(),
      running: runningWorkspacePaths(),
      architectsOf: (workspacePath) => getArchitects(workspacePath).map((a) => a.name),
    }),
    ownTower: () => {
      const cloud = readCloudConfig();
      return { name: cloud?.tower_name ?? null, towerId: cloud?.tower_id ?? null };
    },
    // Tower-global, from the machine's config, as the mailbox settings are read.
    settings: () => resolvePeerSettings(loadMachineLayers()),
    cloud: peerCloudRouteDeps,
    reads: towerPeerReadSources(() => ctx.getShellperManager()?.socketDir ?? null, ctx.log),
    log: ctx.log,
  };
}

// ============================================================================
// IDE forward cookie (Issue #1869)
// ============================================================================

/** Mints the header-free `/ide` forward credential for a local browser. */
const IDE_SESSION_ROUTE = '/api/ide/session';

/**
 * The log-safe reason for a 401 at the HTTP choke point. `/ide*` paths report
 * the forward seam's own reason (Host, credential, or cross-origin cookie);
 * every other route distinguishes Host from key. Never includes credentials.
 */
function unauthorizedReason(req: http.IncomingMessage): string {
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    return 'malformed URL';
  }
  if (matchIdePrefix(pathname)) {
    const decision = decideForwardAuthorization(req);
    if (!decision.allowed) return decision.reason;
  }
  if (!isAllowedHost(req.headers.host)) return `disallowed Host "${req.headers.host ?? ''}"`;
  return 'missing or invalid key';
}

/**
 * The request target as it may appear in a log line. For the IDE forward this
 * is the PATHNAME only (Issue #1869): the workbench's own requests can carry
 * credentials in the query (`?tkn=`, a reconnection token), and none of that
 * may land in Tower's log. Other routes keep the full target.
 */
function loggableTarget(req: http.IncomingMessage): string {
  const target = req.url ?? '/';
  try {
    const { pathname } = new URL(target, 'http://localhost');
    if (matchIdePrefix(pathname)) return pathname;
  } catch {
    return '(malformed URL)';
  }
  return target;
}

/**
 * `POST /api/ide/session`: set the `/ide` forward cookie (HttpOnly,
 * SameSite=Strict, Path=/ide). Reached only after isRequestAllowed, so the
 * caller already holds the key. Refuses tunnel-borne requests Tower-side as
 * well (belt-and-braces over the tunnel's api/ide/ block): the cloud has no use
 * for a loopback cookie. 204 with no body; the value is never logged.
 *
 * Before answering it makes sure the IDE server is live, respawning a recorded
 * but dead server the same way the forward does. Otherwise the first navigation
 * would land on a 502 while the forward's own respawn ran in the background.
 * 503 when no server can be made live, so the dashboard shows an error instead
 * of opening a dead tab.
 */
async function handleIdeSessionMint(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  log: RouteContext['log'],
): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }
  if (req.headers[TUNNEL_PROXY_HEADER] === '1') {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not available over the tunnel' }));
    return;
  }
  const setCookie = ideForwardSetCookie();
  if (!setCookie) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Local key unavailable' }));
    return;
  }
  const port = await ensureIdeServerLive(log);
  if (port === null) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'IDE server unavailable: run afx ide start' }));
    return;
  }
  res.writeHead(204, { 'Set-Cookie': setCookie });
  res.end();
}

// ============================================================================
// Main request handler
// ============================================================================

export async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
): Promise<void> {
  // CORS headers — reflect only allowlisted origins (advisory Layer 3).
  // INVARIANT (Issue #1869): Tower NEVER sets Access-Control-Allow-Credentials.
  // isAllowedOrigin reflects any http://localhost:<port>, so adding it would let
  // any localhost page READ responses authorized by the ambient /ide forward
  // cookie. Pinned by a route test.
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', `Content-Type, ${TOWER_KEY_HEADER}, ${LEGACY_WEB_KEY_HEADER}`);
  res.setHeader('Cache-Control', 'no-store');

  // A CORS preflight carries no credentials and performs no action, so it is
  // answered before the key check — otherwise browser clients could never
  // complete the preflight that precedes an authenticated request.
  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  // Request authentication (advisory GHSA-xvjp-7748-v88v): every route outside
  // the narrow public-route allowlist must present the shared local key. This
  // is the single HTTP choke point every route passes through. CORS above is
  // defense-in-depth only — a no-preflight "simple" request still lands here.
  if (!isRequestAllowed(req)) {
    // Log the reason so a broken legitimate client (disallowed Host vs missing
    // key) is diagnosable — a bare 401 is indistinguishable from either side.
    // Path + reason only: never the Cookie header or any credential value.
    const reason = unauthorizedReason(req);
    ctx.log('WARN', `401 ${req.method ?? 'GET'} ${loggableTarget(req)} — ${reason}`);
    res.writeHead(401, { 'Content-Type': 'text/plain' });
    res.end('Unauthorized');
    return;
  }

  const url = new URL(req.url || '/', `http://localhost:${ctx.port}`);

  try {
    // Exact-match route dispatch (O(1) lookup)
    const routeKey = `${req.method} ${url.pathname}`;
    const handler = ROUTES[routeKey];
    if (handler) {
      return await handler(req, res, url, ctx);
    }

    // Pattern-based routes (require regex or prefix matching)

    // IDE management endpoint: /api/ide (Issue #1668). Local-only — blocked from
    // the tunnel in tunnel-client (like /api/tunnel/*) — and reached only after
    // the isRequestAllowed key check above. Drives the IDE server lifecycle.
    if (url.pathname === '/api/ide') {
      return await handleIdeApi(req, res, ctx.log);
    }

    // IDE forward cookie mint: /api/ide/session (Issue #1869). Key-gated by
    // isRequestAllowed above and tunnel-blocked by the api/ide/ segment.
    if (url.pathname === IDE_SESSION_ROUTE) {
      return handleIdeSessionMint(req, res, ctx.log);
    }

    // IDE prefix forward: /ide/* → local IDE server (Issue #1668). A post-auth
    // handler: isRequestAllowed above is the whole trust boundary (the forward
    // adds no per-folder authorization). Path + query forwarded unchanged.
    if (matchIdePrefix(url.pathname)) {
      return await forwardIdeHttp(req, res, ctx.log);
    }

    // Tunnel endpoints: /api/tunnel/* (Spec 0097 Phase 4)
    if (url.pathname.startsWith('/api/tunnel/')) {
      const tunnelSub = url.pathname.slice('/api/tunnel/'.length);
      await handleTunnelEndpoint(req, res, tunnelSub);
      return;
    }

    // Command relay: /api/command — the module self-routes and lazily
    // initializes, so this is the only Tower-side seam. Relays a canonical verb
    // to the active editor provider for any controller.
    if (url.pathname === COMMAND_ROUTE) {
      return await handleCommandRoute(req, res, url, ctx);
    }

    // Canvas command channel: /api/canvas/* — same self-routing shape as the command relay, but
    // targeted rather than broadcast: it keeps a registry of live canvas views so it can resolve
    // exactly one and answer when none is open (spec 1401).
    if (url.pathname.startsWith(CANVAS_ROUTE_PREFIX)) {
      return await handleCanvasRoute(req, res, url, ctx);
    }

    // Peers: the remote-messaging switch and grants (Spec 1967). Self-routing, like the
    // command relay. Grant answers name workspaces as they are addressed now, which depends
    // on which are running, so they wait for the startup reconcile as the address-name
    // route does.
    if (url.pathname.startsWith(PEER_ROUTE_PREFIX)) {
      await whenStartupReconcileSettled();
      return await createPeerRouteHandler(peerRouteDeps(ctx))(req, res, url);
    }

    // Workspace API: /api/workspaces/:encodedPath/activate|deactivate|status (Spec 0090 Phase 1)
    const workspaceApiMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/(activate|deactivate|status)$/);
    if (workspaceApiMatch) {
      return await handleWorkspaceAction(req, res, ctx, workspaceApiMatch);
    }

    // Workspace API: PUT /api/workspaces/:encodedPath/address-name (Spec 1940)
    const addressNameMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/address-name$/);
    if (addressNameMatch) {
      return await handleSetWorkspaceAddressName(req, res, addressNameMatch);
    }

    // Workspace API: /api/workspaces/:encodedPath/architects (Spec 755 — multi-architect)
    const architectsMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/architects$/);
    if (architectsMatch) {
      return await handleAddArchitect(req, res, architectsMatch, ctx);
    }

    // Workspace API: DELETE /api/workspaces/:encodedPath/architects/:name (Spec 786)
    const architectRemoveMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/architects\/([^/]+)$/);
    if (architectRemoveMatch) {
      return await handleRemoveArchitect(req, res, architectRemoveMatch, ctx);
    }

    // Spec 2245: the Machine Manager's conversation, by its terminal id at the root (it is in no
    // workspace). Any other terminal is 404 here, and the Machine Manager's is 404 under a workspace.
    const machineConversationMatch = url.pathname.match(/^\/api\/conversation\/([^/]+)\/(stream|entries)$/);
    if (machineConversationMatch) {
      let terminalId: string;
      try {
        terminalId = decodeURIComponent(machineConversationMatch[1]);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_TERMINAL_ID' }));
        return;
      }
      return machineConversationMatch[2] === 'stream'
        ? await handleMachineConversationStream(req, res, ctx.log, terminalId, url)
        : await handleMachineConversationPage(req, res, ctx.log, terminalId, url);
    }

    // Terminal-specific routes: /api/terminals/:id/* (Spec 0090 Phase 2)
    const terminalRouteMatch = url.pathname.match(/^\/api\/terminals\/([^/]+)(\/.*)?$/);
    if (terminalRouteMatch) {
      return await handleTerminalRoutes(req, res, url, terminalRouteMatch, ctx);
    }

    // Spec 2225: DELETE /api/machine-shells/:id closes a machine shell.
    const machineShellMatch = url.pathname.match(/^\/api\/machine-shells\/([^/]+)$/);
    if (machineShellMatch && req.method === 'DELETE') {
      return await handleMachineShellClose(res, ctx, machineShellMatch[1]);
    }

    // Spec 2296: PUT /api/notifications/targets/:browser turns a browser's notifications on or off, and
    // POST /api/notifications/:id/report says what became of one in a browser.
    const notificationTargetMatch = url.pathname.match(/^\/api\/notifications\/targets\/([^/]+)$/);
    if (notificationTargetMatch && req.method === 'PUT') {
      return await handleNotificationTarget(req, res, notificationService(), notificationTargetMatch[1]);
    }
    const notificationReportMatch = url.pathname.match(/^\/api\/notifications\/([^/]+)\/report$/);
    if (notificationReportMatch && req.method === 'POST') {
      return await handleNotificationReport(req, res, notificationService(), notificationReportMatch[1]);
    }

    // Cron task routes: /api/cron/tasks/:name/* (Spec 399)
    const cronTaskMatch = url.pathname.match(/^\/api\/cron\/tasks\/([^/]+)\/(status|run|enable|disable)$/);
    if (cronTaskMatch) {
      return await handleCronTaskAction(req, res, url, cronTaskMatch);
    }

    // Inbox dismiss: POST /api/inbox/:id/dismiss (Spec 1313, Phase 7)
    const inboxDismissMatch = url.pathname.match(/^\/api\/inbox\/([^/]+)\/dismiss$/);
    if (inboxDismissMatch) {
      return await handleInboxDismiss(req, res, ctx, inboxDismissMatch);
    }

    // Inbox release: POST /api/inbox/:id/release (Spec 1967) — a human releases remote mail held for release.
    const inboxReleaseMatch = url.pathname.match(/^\/api\/inbox\/([^/]+)\/release$/);
    if (inboxReleaseMatch) {
      return await handleInboxRelease(req, res, ctx, inboxReleaseMatch);
    }

    // Inbox show: GET /api/inbox/:id — a single row INCLUDING its body (Spec 1313 §178).
    // Checked AFTER the dismiss match, so /:id/dismiss never falls through here (its
    // trailing segment can't match this single-segment pattern anyway).
    const inboxShowMatch = url.pathname.match(/^\/api\/inbox\/([^/]+)$/);
    if (inboxShowMatch) {
      return handleInboxShow(req, res, inboxShowMatch);
    }

    // The Machine Manager pane's two built files (Spec 2041), and nothing else under /pane/.
    if (url.pathname.startsWith(PANE_ROUTE_PREFIX)) {
      return handlePaneRoute(req, res, url, ctx);
    }

    // Workspace routes: /workspace/:base64urlPath/* (Spec 0090 Phase 4)
    if (url.pathname.startsWith('/workspace/')) {
      return await handleWorkspaceRoutes(req, res, ctx, url);
    }

    // 404 for everything else
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  } catch (err) {
    // A body over its reader's limit (#2161): every route that does not answer it itself.
    if (err instanceof BodyTooLargeError) {
      return refuseOversizedBody(req, res, { error: `Request body too large: at most ${err.limit} bytes here.` });
    }
    ctx.log('ERROR', `Request error: ${(err as Error).message}`);
    // A handler may fail after it has answered (the Decisions route keeps working past its
    // `res.end()`); a second writeHead would throw ERR_HTTP_HEADERS_SENT out of here.
    if (res.headersSent) return;
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

// ============================================================================
// Global route handlers
// ============================================================================

/** One `PaneAssets` per built pane directory: one in a running Tower. */
const paneAssetsByDir = new Map<string, PaneAssets>();

function paneAssetsFor(ctx: RouteContext): PaneAssets {
  const paneDir = path.join(ctx.reactDashboardPath, 'pane');
  let assets = paneAssetsByDir.get(paneDir);
  if (!assets) {
    assets = new PaneAssets(paneDir);
    paneAssetsByDir.set(paneDir, assets);
  }
  return assets;
}

/**
 * `GET /pane/<name>` (Spec 2041): the Machine Manager pane's script or stylesheet, built into
 * `dashboard-dist/pane/` beside the dashboard. Only the names in `PANE_FILES` are served, so no
 * part of a request's path reaches the filesystem; anything else is 404, as is a pane that was
 * never built (a source checkout without a dashboard build), which the landing page reports.
 * Any other method is 405.
 *
 * Caching (Spec 2045 R19c): the landing page asks for each file at `?v=<hash of its bytes>`. That
 * URL answers `immutable`; a bare or stale one answers `no-cache`, so a page from before an upgrade
 * never pins new bytes under an old URL. The answer is gzipped when the request accepts it, from a
 * gzip made once per version of the file, and always carries `Vary: Accept-Encoding`. It is never
 * a 304 or a 204: the cloud's proxy cannot pass either.
 */
function handlePaneRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: RouteContext): void {
  if (req.method !== 'GET') {
    res.writeHead(405, { 'Content-Type': 'text/plain', Allow: 'GET' });
    res.end('Method not allowed');
    return;
  }
  const name = url.pathname.slice(PANE_ROUTE_PREFIX.length);
  let asset: ReturnType<PaneAssets['get']>;
  try {
    asset = paneAssetsFor(ctx).get(name);
  } catch (err) {
    // Logged with its path; answered without it, since this route is keyless.
    ctx.log('ERROR', `Pane file ${name} could not be read: ${(err as Error).message}`);
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Pane file could not be read');
    return;
  }
  if (!asset) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }
  const gzip = acceptsGzip(req.headers['accept-encoding']);
  const body = gzip ? asset.gzip : asset.plain;
  // The front door may already vary on Origin (an allowlisted CORS origin); keep it.
  const varyOn = res.getHeader('Vary');
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[path.extname(name)],
    'Content-Length': body.length,
    'Cache-Control': url.searchParams.get('v') === asset.hash ? PANE_IMMUTABLE_CACHE : 'no-cache',
    Vary: varyOn ? `${String(varyOn)}, Accept-Encoding` : 'Accept-Encoding',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
  });
  res.end(body);
}

/**
 * The landing page with each pane file's reference carrying its current hash (Spec 2045 R19c), so
 * the browser keeps that version for good and fetches again only when the bytes change. A pane
 * file that is missing, or cannot be read, leaves its reference bare: the page's missing-script
 * handling then applies, as before.
 */
function withPaneVersions(html: string, ctx: RouteContext): string {
  let page = html;
  for (const name of PANE_FILES) {
    let asset: ReturnType<PaneAssets['get']>;
    try {
      asset = paneAssetsFor(ctx).get(name);
    } catch (err) {
      ctx.log('WARN', `Pane file ${name} could not be read; the landing page references it bare: ${(err as Error).message}`);
      continue;
    }
    if (asset) page = page.replaceAll(`"pane/${name}"`, `"pane/${name}?v=${asset.hash}"`);
  }
  return page;
}

/**
 * Issue #1227: fleet RSS + unregistered-shellper count, scoped to this Tower
 * instance's socketDir. `fleetRssKb` sums every in-scope shellper AND its
 * direct children (the full process-group tree Tower manages) regardless of
 * DB-registration state, so a husk not yet swept still counts toward the
 * visible cost. `unregisteredShellperCount` is the lighter, ungated signal
 * ("N shellpers Tower doesn't currently track") — distinct from the stricter
 * childless+aged reap predicate in shellper-husk-sweep.ts.
 *
 * Best-effort: returns undefined fields (never throws) if `ps` or the DB read
 * fails, so a fleet-accounting hiccup never takes down /health itself.
 */
async function computeFleetHealthFields(
  ctx: RouteContext,
): Promise<{ fleetRssKb?: number; unregisteredShellperCount?: number }> {
  const shellperManager = ctx.getShellperManager();
  if (!shellperManager) return {};
  try {
    const census = await listProcessCensus();

    // The same fleet figure machine status reports (Spec 2041), from one shared definition.
    const { shellperPids: inScopePids, fleetRssKb } = fleetMemory(
      census,
      (entry) => isTowerShellper(entry, shellperManager.socketDir),
      new Map(),
    );

    const registered = await computeRegisteredShellperPids(getGlobalDb(), startTimeLookupFor(census));
    let unregisteredShellperCount = 0;
    for (const pid of inScopePids) {
      if (!registered.has(pid)) unregisteredShellperCount++;
    }

    return { fleetRssKb, unregisteredShellperCount };
  } catch {
    return {};
  }
}

async function handleHealthCheck(res: http.ServerResponse, ctx: RouteContext): Promise<void> {
  const instances = await getInstances();
  const activeCount = instances.filter((i) => i.running).length;
  const fleetFields = await computeFleetHealthFields(ctx);
  // Spec 1658 Phase 4: doctor cannot read another process's environment on
  // Windows, so Tower reports whether it runs inside a codev session itself.
  const platformFields: Record<string, boolean> = {};
  if (isWindows()) platformFields.insideCodevSession = isInsideCodevSession(process.env);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      status: 'healthy',
      // #997: `status` is liveness (process up); `ready` is readiness — true only
      // once the startup reconcile has re-registered persistent sessions, so a
      // client can await a deterministic state read after a Tower restart.
      ready: isStartupReconcileSettled(),
      uptime: process.uptime(),
      activeWorkspaces: activeCount,
      totalWorkspaces: instances.length,
      memoryUsage: process.memoryUsage().heapUsed,
      ...fleetFields,
      ...platformFields,
      timestamp: new Date().toISOString(),
    })
  );
}

/**
 * Issue #1227: GET /api/shellpers/husks — preview, read-only. Returns the
 * husk candidates the next sweep (periodic or `--apply`) would reap, without
 * touching anything.
 */
async function handleHuskPreview(res: http.ServerResponse, ctx: RouteContext): Promise<void> {
  const shellperManager = ctx.getShellperManager();
  if (!shellperManager) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Shellper manager not initialized' }));
    return;
  }
  try {
    const graceMs = resolveHuskGraceMs();
    // One census snapshot, shared between the candidate decision and the
    // displayed RSS — passing it via the `census` seam avoids a second `ps`
    // scan and guarantees the RSS shown is for the exact snapshot that decided
    // candidacy, not a later, possibly-different one (codex #1227 PR review).
    const census = await listProcessCensus();
    const rssByPid = new Map(census.map((entry) => [entry.pid, entry.rssKb]));
    const getStartTime = startTimeLookupFor(census);

    const registered = await computeRegisteredShellperPids(getGlobalDb(), getStartTime);
    const pids = await findHuskShellpers({
      socketDir: shellperManager.socketDir,
      registeredShellperPids: registered,
      graceMs,
      census: () => census,
      getStartTime,
    });

    const now = Date.now();
    const candidates = await Promise.all(
      pids.map(async (pid) => {
        const startTime = await getStartTime(pid);
        return {
          pid,
          rssKb: rssByPid.get(pid) ?? 0,
          ageMs: startTime !== null ? now - startTime : null,
        };
      }),
    );

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ candidates, graceMs }));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

/**
 * Issue #1227: POST /api/shellpers/husks/sweep — apply. Actually reaps the
 * current husk candidates. Destructive; the `afx tower sweep-husks` CLI is
 * the only caller expected in practice, and it gates this behind `--apply`
 * plus a confirmation prompt (unless `--yes`).
 */
async function handleHuskSweep(res: http.ServerResponse, ctx: RouteContext): Promise<void> {
  const shellperManager = ctx.getShellperManager();
  if (!shellperManager) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Shellper manager not initialized' }));
    return;
  }
  try {
    const result = await sweepShellperHusks({
      socketDir: shellperManager.socketDir,
      db: getGlobalDb(),
      graceMs: resolveHuskGraceMs(),
      log: (msg: string) => ctx.log('INFO', msg),
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

/** Loopback peers only: the IPv4, IPv6 and IPv4-mapped forms. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  if (address === '::1') return true;
  let v4 = address;
  if (address.startsWith('::ffff:')) v4 = address.slice('::ffff:'.length);
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/**
 * True when `address` is this machine: loopback, or one of its own interface
 * addresses. A bridge-mode Tower binds a specific LAN address, so a local
 * `afx tower stop` reaches it from that address, not from loopback. A remote
 * host cannot complete a TCP handshake from one of our addresses, so this still
 * admits local callers only.
 */
export function isLocalMachineAddress(
  address: string | undefined,
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): boolean {
  if (!address) return false;
  if (isLoopbackAddress(address)) return true;
  let bare = address;
  if (address.startsWith('::ffff:')) bare = address.slice('::ffff:'.length);
  // A link-local IPv6 peer may carry a zone suffix (`fe80::1%eth0`); the
  // interface list reports the bare address.
  const zone = bare.indexOf('%');
  if (zone !== -1) bare = bare.slice(0, zone);
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.address === bare || entry.address === address) return true;
    }
  }
  return false;
}

/**
 * POST /api/shutdown (Spec 1658 Phase 4): the graceful stop `afx tower stop`
 * uses on Windows. Accepted only when all three hold:
 *
 * 1. keyed, like every route (the shared choke point above);
 * 2. not tunnel-borne: the tunnel client runs inside Tower and forwards cloud
 *    requests over loopback with the real key, so loopback and the key alone
 *    would let a cloud-side actor stop Tower; its proxy marker
 *    (TUNNEL_PROXY_HEADER, which it strips from inbound requests so it cannot
 *    be forged or suppressed) is refused here, and the proxy also blocks the
 *    path (`isBlockedPath`);
 * 3. from this machine (loopback, or one of its own interface addresses for a
 *    bridge-mode Tower bound to a LAN address), so a remote bridge client
 *    holding the key cannot.
 *
 * Registered on every platform, not only Windows: the conditions are the same
 * everywhere, and POSIX keeps it testable; POSIX `tower stop` still uses SIGTERM.
 * Answers with the pid before shutting down, so the caller waits on the right
 * process.
 */
function handleShutdown(req: http.IncomingMessage, res: http.ServerResponse, ctx: RouteContext): void {
  const remote = logSafe(req.socket.remoteAddress ?? 'unknown', 64);
  const ua = logSafe(req.headers['user-agent']) || 'none';
  const sourceText = `remote=${remote} ua="${ua}"`;
  if (isOverTunnel(req)) {
    ctx.log('WARN', `Shutdown request REJECTED — arrived via tunnel proxy (${sourceText} via=tunnel)`);
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'shutdown is local-only' }));
    return;
  }
  if (!isLocalMachineAddress(req.socket.remoteAddress)) {
    ctx.log('WARN', `Shutdown request REJECTED — peer is not this machine (${sourceText})`);
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'shutdown is accepted from this machine only' }));
    return;
  }
  if (!ctx.requestShutdown) {
    res.writeHead(501, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'shutdown is not available' }));
    return;
  }
  const requestShutdown = ctx.requestShutdown;
  res.writeHead(202, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ pid: process.pid }), () => {
    requestShutdown('shutdown request');
  });
}

/**
 * GET /api/version (#983) — report the version of the *running* Tower process.
 *
 * `ctx.version` is read from this process's in-memory `package.json` at boot,
 * so it reflects the code Tower is actually executing — not the on-disk binary
 * `codev --version` inspects. After an `npm install -g` upgrade without a Tower
 * restart, the two diverge; the VS Code preflight probes this to detect that.
 * `build` and `notLive` (#2322) tell builds of one version apart, by their stamps.
 * Read-only, no auth beyond the existing Host/Origin gate (same as /health).
 */
function handleVersion(res: http.ServerResponse, ctx: RouteContext): void {
  const body: TowerVersionInfo = {
    version: ctx.version,
    startedAt: ctx.startedAt,
    build: runningBuild,
    notLive: notLiveNotice(),
  };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * GET /health/live (#1977) — the probe every CLI command makes before it talks to Tower.
 *
 * Answered from what this process already holds: no instance list, no process census, no
 * database read. `/health` does all three, and it is probed most when the machine is busy,
 * which is when the census is slowest and the event loop is already starved. Public, like
 * `/health`.
 */
function handleLiveness(res: http.ServerResponse, ctx: RouteContext): void {
  const body: TowerLiveness = {
    status: 'healthy',
    version: ctx.version,
    startedAt: ctx.startedAt,
    build: runningBuild,
    schemaVersion: GLOBAL_CURRENT_VERSION,
  };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function handleListWorkspaces(res: http.ServerResponse): Promise<void> {
  const instances = await getInstances();
  const workspaces = instances.map((i) => ({
    path: i.workspacePath,
    name: i.workspaceName,
    active: i.running,
    proxyUrl: i.proxyUrl,
    terminals: i.terminals.length,
    // Spec 2104 (C1): null unless the workspace is a copy not yet cut over.
    copyOf: workspaceCopyOf(i.workspacePath),
  }));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ workspaces }));
}

/**
 * POST /api/workspaces/:encodedPath/architects (Spec 755)
 * Body: { name?: string }
 * Adds a named architect terminal to an active workspace.
 * Returns 200 { success: true, name, terminalId } on success,
 * 400 / 404 with { success: false, error } otherwise.
 */
async function handleAddArchitect(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  match: RegExpMatchArray,
  ctx: RouteContext,
): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  const [, encodedPath] = match;
  let workspacePath: string;
  try {
    workspacePath = decodeWorkspacePath(encodedPath);
    if (!workspacePath || (!workspacePath.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(workspacePath))) {
      throw new Error('Invalid path');
    }
    workspacePath = normalizeWorkspacePath(workspacePath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid workspace path encoding' }));
    return;
  }

  let body: { name?: string; launch?: unknown };
  try {
    body = (await parseJsonBody(req)) as { name?: string; launch?: unknown };
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    return;
  }
  // Spec 2178 (R2): what to start it on, checked here for shape only; Tower's resolver applies R3/R4.
  let choice: ChosenLaunch | undefined;
  try {
    choice = chosenLaunchOf(body.launch, 'launch');
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: (err as Error).message }));
    return;
  }

  // A request with no choice is the call it always was.
  const result = choice ? await addArchitect(workspacePath, body.name, choice) : await addArchitect(workspacePath, body.name);
  if (result.success) {
    // Spec 823: emit an `architects-updated` SSE event so VSCode's
    // WorkspaceProvider tree refreshes when the add happens via the CLI
    // (today the tree only refreshes when add is triggered from within
    // VSCode itself). Mirrors `codev-config-updated`'s broadcast shape.
    ctx.broadcastNotification({
      type: 'architects-updated',
      title: 'Architects updated',
      body: JSON.stringify({ workspace: workspacePath }),
      workspace: workspacePath,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      name: result.name,
      terminalId: result.terminalId,
      ...(result.mailNotice ? { mailNotice: result.mailNotice } : {}),
      // Spec 2104 (S1): not started because its harness reports signed out.
      ...(result.held ? { held: result.held } : {}),
      // Spec 2104 (S1): started without a sign-in check, its command naming no known harness.
      ...(result.signInNotChecked ? { signInNotChecked: result.signInNotChecked } : {}),
      // Spec 2178: started on the default with no record before (R6), or on a fresh conversation (R5).
      ...(result.launchNotice ? { launchNotice: result.launchNotice } : {}),
    }));
  } else {
    // Distinguish "workspace not active" (404) from validation errors (400).
    const status = result.error?.includes('not running') ? 404 : 400;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: result.error }));
  }
}

/**
 * DELETE /api/workspaces/:encodedPath/architects/:name (Spec 786)
 *
 * Removes a named sibling architect from an active workspace. Refuses to
 * remove `main` (returns 400). Returns 404 when the workspace isn't active or
 * the named architect isn't registered.
 *
 * Removing an architect with in-flight builders is allowed (per OQ-A) — the
 * builders fall back to `main` via the existing `tower-messages.ts:336` chain.
 */
async function handleRemoveArchitect(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  match: RegExpMatchArray,
  ctx: RouteContext,
): Promise<void> {
  if (req.method !== 'DELETE') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  const [, encodedPath, encodedName] = match;
  let workspacePath: string;
  try {
    workspacePath = decodeWorkspacePath(encodedPath);
    if (!workspacePath || (!workspacePath.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(workspacePath))) {
      throw new Error('Invalid path');
    }
    workspacePath = normalizeWorkspacePath(workspacePath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid workspace path encoding' }));
    return;
  }

  const name = decodeURIComponent(encodedName);
  const result = await removeArchitect(workspacePath, name);
  if (result.success) {
    // Spec 823: emit `architects-updated` so VSCode's WorkspaceProvider
    // refreshes when remove happens via CLI (the dashboard polls and
    // doesn't need an explicit event; VSCode subscribes to this notification).
    ctx.broadcastNotification({
      type: 'architects-updated',
      title: 'Architects updated',
      body: JSON.stringify({ workspace: workspacePath }),
      workspace: workspacePath,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
  } else {
    // Distinguish "not registered" / "not running" (404) from validation
    // errors like "Cannot remove main" (400).
    const status = result.error?.includes('not running') || result.error?.includes('not found') ? 404 : 400;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: result.error }));
  }
}

/**
 * PUT /api/workspaces/:encodedPath/address-name (Spec 1940)
 * Body: { name: string | null }
 *
 * Gives a registered workspace its explicit address name, or clears it with `null`. The
 * workspace need not be running. The rules are `utils/workspace-address.ts`'s; a refused
 * name comes back with the reason: 400 `INVALID_NAME` / `RESERVED_NAME`, 409 `NAME_TAKEN`,
 * 404 `NOT_FOUND` for a workspace Tower has no row for. The change takes effect on the
 * next address resolved: nothing caches a name.
 */
async function handleSetWorkspaceAddressName(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  match: RegExpMatchArray,
): Promise<void> {
  if (req.method !== 'PUT') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  let workspacePath: string;
  try {
    workspacePath = decodeWorkspacePath(match[1]);
    if (!workspacePath || (!workspacePath.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(workspacePath))) {
      throw new Error('Invalid path');
    }
    workspacePath = workspaceKey(normalizeWorkspacePath(workspacePath));
  } catch {
    return sendJson(res, 400, { error: 'INVALID_PARAMS', message: 'Invalid workspace path encoding' });
  }

  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
    return sendJson(res, 400, { error: 'INVALID_PARAMS', message: 'Invalid JSON body' });
  }
  const proposed = (body as { name?: unknown } | null)?.name;
  if (proposed !== null && typeof proposed !== 'string') {
    return sendJson(res, 400, {
      error: 'INVALID_PARAMS',
      message: 'Body must be { "name": <string> } to set a name or { "name": null } to clear it.',
    });
  }

  // Issue #1978: the answer depends on which workspaces are running, which is incomplete
  // until the startup reconcile settles (see handleSend).
  await whenStartupReconcileSettled();
  const active = runningWorkspacePaths();
  const registered = getRegisteredWorkspaces();
  if (!registered.some((w) => isSameWorkspace(w.workspacePath, workspacePath))) {
    return sendJson(res, 404, {
      error: 'NOT_FOUND',
      message: `Workspace ${workspacePath} is not registered with Tower. Start it once first: afx workspace start`,
    });
  }

  let explicitName: string | null = null;
  if (proposed !== null) {
    const checked = validateProposedName(proposed, workspacePath, registered, active);
    if (!checked.ok) {
      return sendJson(res, checked.code === 'NAME_TAKEN' ? 409 : 400, { error: checked.code, message: checked.message });
    }
    explicitName = checked.name;
  }
  // Validation above is the rule; these two are what is left when the table disagrees with
  // it (a row stored under another spelling of this path, which only Windows can have and
  // boot canonicalization removes). Either way nothing was stored, and the caller is told.
  let stored: boolean;
  try {
    stored = setWorkspaceAddressName(workspacePath, explicitName);
  } catch (err) {
    if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
    return sendJson(res, 409, {
      error: 'NAME_TAKEN',
      message: `'${explicitName}' is already the name of another workspace.`,
    });
  }
  if (!stored) {
    return sendJson(res, 500, {
      error: 'INTERNAL_ERROR',
      message: `The name was not stored: Tower has no row for ${workspacePath} under that spelling of its path.`,
    });
  }

  const own = workspaceAddressName(workspacePath, getRegisteredWorkspaces(), active);
  const response: SetWorkspaceAddressNameResponse =
    own.name === null
      ? { explicitName, addressName: null, unaddressableReason: own.reason }
      : { explicitName, addressName: own.name };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(response));
}

/**
 * GET /api/address-book?workspace=<path>&from=<id> (Spec 1940)
 *
 * Every workspace on this Tower and its agents, as addresses for the caller the query
 * names: `workspace` and `from` are what `POST /api/send` takes as the sender's, and both
 * are optional. The answer is `tower-address-book.ts`'s; this only reads the query. `from`
 * is held to the rule `/api/send` holds it to, since it is the same identity.
 */
async function handleAddressBook(res: http.ServerResponse, url: URL): Promise<void> {
  const from = url.searchParams.get('from') ?? undefined;
  if (from !== undefined && !isSafeSenderId(from)) {
    return sendJson(res, 400, {
      error: 'INVALID_PARAMS',
      message:
        'Invalid "from" parameter: a sender identity must be 1-128 characters of ' +
        '[A-Za-z0-9._:-] (no whitespace, brackets or newlines).',
    });
  }
  const workspace = url.searchParams.get('workspace') || undefined;
  // Issue #1978: right after a restart the terminal map fills as the startup reconcile
  // adopts each session, and a workspace whose terminals are still being adopted would be
  // listed as not running. The wait is bounded, as it is for the dashboard.
  await whenStartupReconcileSettled();
  const book: AddressBookResponse = addressBook({ id: from, workspace });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(book));
}

async function handleWorkspaceAction(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
  match: RegExpMatchArray,
): Promise<void> {
  const [, encodedPath, action] = match;
  let workspacePath: string;
  try {
    workspacePath = decodeWorkspacePath(encodedPath);
    if (!workspacePath || (!workspacePath.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(workspacePath))) {
      throw new Error('Invalid path');
    }
    workspacePath = normalizeWorkspacePath(workspacePath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid workspace path encoding' }));
    return;
  }

  // GET /api/workspaces/:path/status
  if (req.method === 'GET' && action === 'status') {
    const instances = await getInstances();
    const instance = instances.find((i) => i.workspacePath === workspacePath);
    if (!instance) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Workspace not found' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        path: instance.workspacePath,
        name: instance.workspaceName,
        active: instance.running,
        terminals: instance.terminals,
        // Spec 2104 (C1): `afx status` labels a copy until it is cut over.
        copyOf: workspaceCopyOf(instance.workspacePath),
        // Spec 2104 (S1): architects held back because their harness reports signed out.
        heldForSignIn: signInGate()?.heldStarts(instance.workspacePath) ?? [],
        // Spec 2178: architects that have yet to start on their launch, and what each waits for.
        architectsNotStarted: architectsNotStarted(
          instance.workspacePath,
          (name) => instance.terminals.some((t) => t.type === 'architect' && t.architectName === name),
        ),
        // Spec 2104 (S1): architects started without a sign-in check (no known harness).
        signInNotChecked: signInGate()?.notCheckedStarts(instance.workspacePath) ?? [],
      })
    );
    return;
  }

  // POST /api/workspaces/:path/activate
  if (req.method === 'POST' && action === 'activate') {
    // Rate limiting: 10 activations per minute per client
    const clientIp = req.socket.remoteAddress || '127.0.0.1';
    if (isRateLimited(clientIp)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Too many activations, try again later' }));
      return;
    }

    // Spec 2178 (R2): what to start `main` on, checked here for shape only; launchInstance applies R3/R4.
    let mainLaunch: ChosenLaunch | undefined;
    try {
      const body = (await parseJsonBody(req)) as { mainLaunch?: unknown };
      mainLaunch = chosenLaunchOf(body.mainLaunch, 'mainLaunch');
    } catch (err) {
      if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: (err as Error).message }));
      return;
    }

    const result = mainLaunch ? await launchInstance(workspacePath, { mainLaunch }) : await launchInstance(workspacePath);
    if (result.success) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        adopted: result.adopted,
        ...(result.mailNotices ? { mailNotices: result.mailNotices } : {}),
        // Spec 2178: R6's and R5's lines (no record before; a fresh conversation; main not on the default).
        ...(result.launchNotices ? { launchNotices: result.launchNotices } : {}),
        // Spec 2104 (C1): `afx workspace start` labels a copy until it is cut over.
        copyOf: workspaceCopyOf(workspacePath),
        // Spec 2104 (F2): a trust offer still waiting for the person. Tower only reports it;
        // `afx workspace start`, in the person's terminal, is what makes the offer.
        pendingTrustOffer: pendingTrustOffer(workspacePath),
        // Spec 2104 (S1): architects held back because their harness reports signed out.
        held: result.held ?? [],
        // Spec 2104 (S1): architects started without a sign-in check (no known harness).
        signInNotChecked: result.signInNotChecked ?? [],
      }));
    } else {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: result.error }));
    }
    return;
  }

  // POST /api/workspaces/:path/deactivate
  if (req.method === 'POST' && action === 'deactivate') {
    // Unfiltered on purpose (#1809): a stray architect left running in a builder
    // worktree is excluded from the listing but must still be stoppable.
    const knownPaths = getAllKnownWorkspacePaths();
    const resolvedPath = fs.existsSync(workspacePath) ? workspaceKey(fs.realpathSync(workspacePath)) : workspacePath;
    const isKnown = knownPaths.some(
      (p) => p === workspacePath || p === resolvedPath
    );

    if (!isKnown) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Workspace not found' }));
      return;
    }

    const result = await stopInstance(workspacePath);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return;
  }
}

function emitBuilderSpawned(ctx: RouteContext, payload: BuilderSpawnedPayload): void {
  ctx.broadcastNotification({
    type: 'builder-spawned',
    title: `Builder ${payload.roleId} spawned`,
    body: JSON.stringify(payload),
    workspace: payload.workspacePath,
  });
}

async function handleTerminalCreate(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
): Promise<void> {
  try {
    const body = await parseJsonBody(req);
    const manager = getTerminalManager();

    // Parse request fields
    let command = typeof body.command === 'string' ? body.command : undefined;
    let args = Array.isArray(body.args) ? body.args as string[] : undefined;
    const cols = typeof body.cols === 'number' ? body.cols : undefined;
    const rows = typeof body.rows === 'number' ? body.rows : undefined;
    const cwd = typeof body.cwd === 'string' ? body.cwd : undefined;
    const env = typeof body.env === 'object' && body.env !== null ? (body.env as Record<string, string>) : undefined;
    const label = typeof body.label === 'string' ? body.label : undefined;

    // Optional session persistence via shellper.
    // The whitelist below is the gate that keeps `'dev'` (ephemeral dev PTYs)
    // out of SQLite and shellper — the dev process dies with Tower, so
    // persisting a row would point at a non-existent process. Add new
    // persistent terminal kinds here if you ever introduce one.
    const workspacePath = typeof body.workspacePath === 'string' ? body.workspacePath : null;
    const termType = typeof body.type === 'string' && ['builder', 'shell'].includes(body.type) ? body.type as 'builder' | 'shell' : null;
    const roleId = typeof body.roleId === 'string' ? body.roleId : null;
    const requestPersistence = body.persistent === true;

    // Spec 2041: `manager` is the Machine Manager's word, never a builder's or a shell's id.
    const reservedId = termType && roleId !== null ? agentIdReservationError(roleId) : null;
    if (reservedId) {
      sendJson(res, 400, { error: 'INVALID_PARAMS', message: reservedId });
      return;
    }

    // Spec 1658: on Windows a client's POSIX shell (`/bin/sh -lc ...`) runs in
    // the resolved Git Bash, never System32's WSL launcher.
    if (isWindows() && command) {
      const launch = windowsShellRequest(command, args ?? [], workspacePath ?? undefined);
      command = launch.command;
      args = launch.args;
    }

    let info: PtySessionInfo | undefined;
    let persistent = false;

    // Try shellper if persistence was requested
    const shellperManager = ctx.getShellperManager();
    if (requestPersistence && shellperManager && command && cwd) {
      try {
        const sessionId = crypto.randomUUID();
        // Strip Claude Code session markers so spawned Claude processes don't
        // detect nesting and disable transcript saving (#1219). `env` is normally
        // absent — `createPtySession` sends no env — so this is the path by which
        // Tower's own environment becomes every builder's environment. Spec 1595:
        // Tower's port is set last, so an inherited value never survives.
        const sessionEnv = withTowerPort(sanitizeAgentEnv(env || process.env), ctx.port);
        const client = await shellperManager.createSession({
          sessionId,
          command,
          args: args || [],
          cwd,
          env: sessionEnv,
          ...defaultSessionOptions(),
          cols: cols || DEFAULT_COLS,
        });

        // Read session info BEFORE awaiting replay: an instantly-exiting
        // child's EXIT frame can remove the session from the manager during
        // the await, and this lookup must not miss (#1198).
        const shellperInfo = shellperManager.getSessionInfo(sessionId)!;
        const replayData = await client.waitForReplay(); // #1198: fresh shellpers always send REPLAY (possibly empty); awaiting avoids racing early child output

        const session = manager.createSessionRaw({
          label: label || `terminal-${sessionId.slice(0, 8)}`,
          cwd,
          // Spec 1313: thread the launch command so the render-gate can resolve
          // this session's profile (builders keep the `.builder-start.sh` backstop
          // too; this makes identity direct and restart-safe via the persisted row).
          command,
          args,
        });
        const ptySession = manager.getSession(session.id);
        if (ptySession) {
          ptySession.attachShellper(client, replayData, shellperInfo.pid, sessionId);
        }

        info = session;
        persistent = true;

        if (workspacePath && termType && roleId) {
          const entry = getWorkspaceTerminalsEntry(normalizeWorkspacePath(workspacePath));
          if (termType === 'builder') {
            entry.builders.set(roleId, session.id);
            emitBuilderSpawned(ctx, { terminalId: session.id, roleId, workspacePath });
          } else {
            entry.shells.set(roleId, session.id);
          }
          // PIR #1475: prefer the identity the shellper reports. A fresh spawn is
          // the no-op case (it reports back what we just asked for), but routing
          // it through the same accessor keeps one rule everywhere: the row
          // records what is RUNNING, not what was requested.
          logSessionIdentity(ctx.log, 'terminal-create', session.id, ptySession, command ?? null);
          saveTerminalSession(session.id, workspacePath, termType, roleId, shellperInfo.pid,
            shellperInfo.socketPath, shellperInfo.pid, shellperInfo.startTime, label ?? null, cwd ?? null,
            persistableCommand(ptySession) ?? command ?? null,
            { sessionId: shellperInfo.shellperSessionId, secret: shellperInfo.secret });
          ctx.log('INFO', `Registered shellper terminal ${session.id} as ${termType} "${roleId}" for workspace ${workspacePath}`);
        }
      } catch (shellperErr) {
        ctx.log('WARN', `Shellper creation failed for terminal, falling back: ${(shellperErr as Error).message}`);
      }
    }

    // Fallback: non-persistent session (graceful degradation per plan)
    // Shellper is the only persistence backend for new sessions.
    if (!info) {
      // Spec 1595: the manager merges this over its own base env, so Tower's port
      // reaches the session whether or not the client supplied an env.
      const sessionEnv = withTowerPort(sanitizeAgentEnv(env ?? {}), ctx.port);
      info = await manager.createSession({ command, args, cols, rows, cwd, env: sessionEnv, label });
      persistent = false;

      if (workspacePath && termType && roleId) {
        const entry = getWorkspaceTerminalsEntry(normalizeWorkspacePath(workspacePath));
        if (termType === 'builder') {
          entry.builders.set(roleId, info.id);
          emitBuilderSpawned(ctx, { terminalId: info.id, roleId, workspacePath });
        } else {
          entry.shells.set(roleId, info.id);
        }
        saveTerminalSession(info.id, workspacePath, termType, roleId, info.pid, null, null, null, null, cwd ?? null, command ?? null);
        ctx.log('WARN', `Terminal ${info.id} for ${workspacePath} is non-persistent (shellper unavailable)`);
      }
    }

    // Issue #2083: a builder whose mail will be held `no-profile` is told so once, at its start:
    // in Tower's log, and in this answer for `afx spawn` to show the person who started it.
    const mailNotice = workspacePath && termType === 'builder' && roleId
      ? warnIfMailWillBeHeld(ctx.log, manager.getSession(info.id), { kind: 'builder', scope: normalizeWorkspacePath(workspacePath), name: roleId }, `builder ${roleId}`)
      : null;
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ...info, wsPath: `/ws/terminal/${info.id}`, persistent, ...(mailNotice ? { mailNotice } : {}) }));
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
    const message = err instanceof Error ? err.message : 'Unknown error';
    ctx.log('ERROR', `Failed to create terminal: ${message}`);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'INTERNAL_ERROR', message }));
  }
}

function handleTerminalList(res: http.ServerResponse): void {
  const manager = getTerminalManager();
  // Spec 2041: the Machine Manager's terminal belongs to no workspace, so it is not listed with
  // the workspace terminals; nor, since Spec 2225, is a machine shell's.
  const terminals = manager.listSessions()
    .filter((session) => !isMachineManagerTerminal(session.id) && !isMachineShellTerminal(session.id));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ terminals }));
}

async function handleTerminalRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  match: RegExpMatchArray,
  ctx: RouteContext,
): Promise<void> {
  const [, terminalId, subpath] = match;
  const manager = getTerminalManager();

  // GET /api/terminals/:id - Get terminal info
  if (req.method === 'GET' && (!subpath || subpath === '')) {
    const session = manager.getSession(terminalId);
    if (!session) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND', message: `Session ${terminalId} not found` }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(session.info));
    return;
  }

  // DELETE /api/terminals/:id - Kill terminal (disable shellper auto-restart if applicable)
  if (req.method === 'DELETE' && (!subpath || subpath === '')) {
    // Issue #1261: without this, a not-yet-wired Tower answers 404 for a
    // terminal that exists — the exact symptom the issue reports.
    if (!instancesReady()) {
      respondStartingUp(res);
      return;
    }
    // Spec 2225: a machine shell is closed exactly as `DELETE /api/machine-shells/<id>` closes it,
    // with the same answers, so no route drops the record of a shell that is still running.
    if (isMachineShellRow(terminalId)) {
      return handleMachineShellClose(res, ctx, terminalId);
    }
    const { found, notEndedPid } = await stopTerminal(manager, terminalId, 'Terminal stop');
    if (!found) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND', message: `Session ${terminalId} not found` }));
      return;
    }

    // TICK-001: Delete from SQLite. Issue #2176: also when the session process
    // outlived the kill; the PtySession is gone, and whoever stops the terminal
    // reaps it by identity (`afx cleanup` stops the worktree's shellpers itself).
    deleteTerminalSession(terminalId);

    // Bugfix #290: Also remove from in-memory registry so dashboard
    // stops showing tabs for cleaned-up builders
    removeTerminalFromRegistry(terminalId);

    // Issue #2176: a stop that left the session process running says so.
    if (notEndedPid !== null) {
      const sessionProcessNotEnded: SessionProcessNotEnded = { terminalId, pid: notEndedPid };
      sendJson(res, 200, { sessionProcessNotEnded });
      return;
    }

    res.writeHead(204);
    res.end();
    return;
  }

  // POST /api/terminals/:id/write - Write data to terminal (Spec 0104)
  if (req.method === 'POST' && subpath === '/write') {
    try {
      const body = await parseJsonBody(req);
      if (typeof body.data !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'data must be a string' }));
        return;
      }
      const session = manager.getSession(terminalId);
      if (!session) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'NOT_FOUND', message: `Session ${terminalId} not found` }));
        return;
      }
      // Deliberately the default `'external'` origin (Issue #1473): this is a foreign writer, so
      // its bytes count as input at the delivery gate and are reply-filtered on the way — both
      // for free, because the recording lives inside `write()` rather than at each call site.
      session.write(body.data);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'Invalid JSON body' }));
    }
    return;
  }

  // POST /api/terminals/:id/resize - Resize terminal
  if (req.method === 'POST' && subpath === '/resize') {
    try {
      const body = await parseJsonBody(req);
      if (typeof body.cols !== 'number' || typeof body.rows !== 'number') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'cols and rows must be numbers' }));
        return;
      }
      // Spec 2202: `viewer` is an `afx attach` run taking the size; REST viewers are attach runs only.
      if (body.viewer !== undefined && !isAttachViewerId(body.viewer)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'viewer must be 1 to 64 of A-Z a-z 0-9 _ -' }));
        return;
      }
      if (body.kind !== undefined && (body.viewer === undefined || body.kind !== 'attach')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'kind must be "attach", with a viewer' }));
        return;
      }
      const session = manager.getSession(terminalId);
      if (!session) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'NOT_FOUND', message: `Session ${terminalId} not found` }));
        return;
      }
      // Spec 2202: with `viewer`, that `afx attach` run takes the size and holds it. Without, the
      // size is set and nobody holds it, so the next window to report a size (or the person's next
      // use of one) takes it.
      const applied = body.viewer === undefined
        ? session.sizes.apiResize(body.cols, body.rows)
        : session.sizes.attachTake(body.viewer, body.cols, body.rows);
      if (applied === 'invalid') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: 'INVALID_PARAMS',
          message: 'cols must be a whole number from 2 to 1000 and rows one from 1 to 500',
        }));
        return;
      }
      if (!applied) {
        // Issue #1482: a resize that did not reach the process is NOT a missing session, and it
        // is not a success either — echoing back the requested dimensions (what a 200 here used
        // to do) is how Tower came to believe a geometry the TUI never adopted.
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: 'RESIZE_DROPPED',
          message: `Session ${terminalId} did not accept the resize (no live process or dropped shellper write); dimensions unchanged`,
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(session.info));
    } catch (err) {
      if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'Invalid JSON body' }));
    }
    return;
  }

  // GET /api/terminals/:id/viewers - Who sets this terminal's size, and every window on it (Spec 2202)
  if (req.method === 'GET' && subpath === '/viewers') {
    const session = manager.getSession(terminalId);
    if (!session) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND', message: `Session ${terminalId} not found` }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(session.sizes.viewersReport()));
    return;
  }

  // DELETE /api/terminals/:id/viewers/:viewer - An `afx attach` run left cleanly (Spec 2202)
  const viewerMatch = subpath?.match(/^\/viewers\/([^/]+)$/);
  if (req.method === 'DELETE' && viewerMatch) {
    let viewer: string;
    try {
      viewer = decodeURIComponent(viewerMatch[1]);
    } catch {
      viewer = '';
    }
    if (!isAttachViewerId(viewer)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'viewer must be 1 to 64 of A-Z a-z 0-9 _ -' }));
      return;
    }
    const session = manager.getSession(terminalId);
    if (!session) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND', message: `Session ${terminalId} not found` }));
      return;
    }
    // If it held the size, nobody does now; the size stays. Leaving twice, or without holding, is fine.
    session.sizes.release(viewer);
    res.writeHead(204);
    res.end();
    return;
  }

  // GET /api/terminals/:id/output - Get terminal output
  if (req.method === 'GET' && subpath === '/output') {
    const lines = parseInt(url.searchParams.get('lines') ?? '100', 10);
    const offset = parseInt(url.searchParams.get('offset') ?? '0', 10);
    const output = manager.getOutput(terminalId, lines, offset);
    if (!output) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND', message: `Session ${terminalId} not found` }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(output));
    return;
  }

  // PATCH /api/terminals/:id/rename - Rename terminal session (Spec 468)
  if (req.method === 'PATCH' && subpath === '/rename') {
    try {
      const body = await parseJsonBody(req);
      let name = body.name as string | undefined;
      if (typeof name !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Name must be 1-100 characters' }));
        return;
      }

      // Strip control characters
      name = name.replace(/[\x00-\x1f\x7f]/g, '');

      if (name.length === 0 || name.length > 100) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Name must be 1-100 characters' }));
        return;
      }

      // Two-step ID lookup: direct PtySession ID match, then shellperSessionId match
      let session = manager.getSession(terminalId);
      if (!session) {
        for (const info of manager.listSessions()) {
          const candidate = manager.getSession(info.id);
          if (candidate?.shellperSessionId === terminalId) {
            session = candidate;
            break;
          }
        }
      }
      if (!session) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }

      // Look up terminal_sessions row to check type
      const dbSession = getTerminalSessionById(session.id);
      if (!dbSession) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }

      // Spec 2225: a machine shell is renamed among machine shells, keeping its number.
      if (isMachineShellSession(dbSession)) {
        try {
          sendJson(res, 200, { id: terminalId, name: await renameMachineShell(session.id, name) });
        } catch (err) {
          respondMachineShellRefusal(res, err, ctx);
        }
        return;
      }

      if (dbSession.type !== 'shell' || !isWorkspaceSession(dbSession)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Cannot rename builder/architect terminals' }));
        return;
      }

      // Dedup: check active shell labels in the same workspace, excluding current session
      const finalName = uniqueShellLabel(name, new Set(getActiveShellLabels(dbSession.workspace_path, session.id)));

      // Update SQLite and in-memory
      updateTerminalLabel(session.id, finalName);
      session.label = finalName;

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: terminalId, name: finalName }));
    } catch (err) {
      if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    }
    return;
  }
}

/**
 * GET /api/status. Also carries the dashboard's IDE signal (Issue #1914): the
 * `api/ide` family is tunnel-blocked, so availability rides this payload, which
 * the tunnel relays. Only a yes/no plus whether this request came over the
 * tunnel (so the page knows to skip the local-only cookie mint) travel; no port,
 * path or token. The marker is Tower's own (`TunnelClient` strips inbound copies).
 */
async function handleStatus(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const viaTunnel = req.headers[TUNNEL_PROXY_HEADER] === '1';
  const [instances, available] = await Promise.all([getInstances(), ideAvailability(viaTunnel)]);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ instances, ide: { available, viaTunnel }, machineManager: getMachineManagerStatus() }));
}

/**
 * `GET /api/machine` (Spec 2041): machine status, the shared `MachineStatus`. Quick reads only: the harness
 * lines come from the background refresher's last run, never a check started here.
 */
async function handleMachineStatus(res: http.ServerResponse, ctx: RouteContext): Promise<void> {
  const status = await readMachineStatus(towerMachineStatusSources(() => ctx.getShellperManager()?.socketDir ?? null));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(status));
}

/**
 * `GET /api/machine/decisions` (Spec 2045): each running workspace's Decisions file, the shared
 * `MachineDecisionsReport`, with the questions and answers on its items (Spec 2209), and each
 * workspace's `terminalOverTunnel` (#2403). A file that has not changed since the last read is only
 * stat'ed.
 */
async function handleMachineDecisions(res: http.ServerResponse): Promise<void> {
  const threaded = withMachineThreads(await readMachineDecisions(towerMachineDecisionsSources()), towerThreadReader);
  const stuck = await withMachineStuck(threaded, (workspacePaths) => stuckInWorkspaces(stuckSources, workspacePaths));
  const report = withTerminalOverTunnel(stuck);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(report));
}

/**
 * `GET /api/machine/agents` (Spec 2045): every known workspace and each running one's agents, the
 * shared `MachineAgentsReport`. One build is shared across callers; the IDE's availability is read
 * per request, since through Codev Cloud it needs the server to answer (as `/api/status`'s does).
 */
async function handleMachineAgents(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const viaTunnel = req.headers[TUNNEL_PROXY_HEADER] === '1';
  const report = await machineAgentsReport(machineAgentsRead, () => machineIdeAvailability(viaTunnel));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(report));
}

/**
 * `GET /api/machine/usage` (Spec 2093): the machine's load over 24 h and the owner's usage, the shared
 * `MachineUsageReport`. Serves at once what the readers last found; asking lets a quota reader whose
 * floor has passed start beside the answer (R7b), never on it.
 */
function handleMachineUsage(res: http.ServerResponse, ctx: RouteContext): void {
  const report = readMachineUsage(towerMachineUsageSources(ctx.log));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(report));
}

// ============================================================================
// Machine shells (Spec 2225)
// ============================================================================

const MACHINE_SHELL_REFUSAL_STATUS: Record<MachineShellRefusalCode, number> = {
  STARTING_UP: 503,
  MAX_SESSIONS: 503,
  SHELL_FAILED: 500,
  NOT_FOUND: 404,
  UNREACHABLE: 409,
};

/** Machine shells are not served until their module is wired, the terminals reconnected and the instances ready. */
function machineShellsStartingUp(): boolean {
  return !machineShellsReady() || !isStartupReconcileSettled() || !instancesReady();
}

/** Answer a machine-shell request that failed: its refusal, or `SHELL_FAILED` with the error. */
function respondMachineShellRefusal(res: http.ServerResponse, err: unknown, ctx: RouteContext): void {
  if (err instanceof MachineShellError) {
    if (err.code === 'STARTING_UP') return respondStartingUp(res);
    const refusal: MachineShellRefusal = { error: err.code, message: err.message };
    sendJson(res, MACHINE_SHELL_REFUSAL_STATUS[err.code], { ...refusal });
    return;
  }
  const message = (err as Error).message;
  ctx.log('ERROR', `Machine shell request failed: ${message}`);
  const refusal: MachineShellRefusal = { error: 'SHELL_FAILED', message };
  sendJson(res, 500, { ...refusal });
}

/** `GET /api/machine-shells` (Spec 2225): every machine shell, by number. */
async function handleMachineShellList(res: http.ServerResponse, ctx: RouteContext): Promise<void> {
  if (machineShellsStartingUp()) return respondStartingUp(res);
  try {
    const body: MachineShellsResponse = { shells: await listMachineShells() };
    sendJson(res, 200, { ...body });
  } catch (err) {
    respondMachineShellRefusal(res, err, ctx);
  }
}

/** `POST /api/machine-shells` (Spec 2225): open a machine shell. */
async function handleMachineShellOpen(res: http.ServerResponse, ctx: RouteContext): Promise<void> {
  if (machineShellsStartingUp()) return respondStartingUp(res);
  try {
    const body: MachineShellResponse = { shell: await openMachineShell() };
    sendJson(res, 201, { ...body });
  } catch (err) {
    respondMachineShellRefusal(res, err, ctx);
  }
}

/** `DELETE /api/machine-shells/<id>` (Spec 2225), and `DELETE /api/terminals/<id>` for one: close it. */
async function handleMachineShellClose(res: http.ServerResponse, ctx: RouteContext, id: string): Promise<void> {
  if (machineShellsStartingUp()) return respondStartingUp(res);
  try {
    await closeMachineShell(id);
    res.writeHead(204);
    res.end();
  } catch (err) {
    respondMachineShellRefusal(res, err, ctx);
  }
}

/** `GET /api/machine-manager` (Spec 2041): the Machine Manager's state, the shared `MachineManagerState`. */
function handleMachineManagerState(res: http.ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(getMachineManagerStatus()));
}

/**
 * `POST /api/machine-manager/<action>` (Spec 2041): start, stop or restart it. Serialised and
 * idempotent in `machine-manager.ts`; the answer is a `MachineManagerActionResponse`, 200 even when a
 * start failed, whose state then says `failed` and why.
 */
async function handleMachineManagerAction(res: http.ServerResponse, action: MachineManagerAction, url: URL): Promise<void> {
  // Issue #2252: `?conversation=new` starts it in a new conversation instead of the recorded one.
  const conversation = url.searchParams.get('conversation');
  if (conversation !== null && (conversation !== 'new' || action === 'stop')) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: action === 'stop' ? 'a stop takes no conversation' : `unknown conversation "${conversation}"; the only one is "new"` }));
    return;
  }
  const result = await machineManagerAction(action, { newConversation: conversation === 'new' });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(result));
}

async function handleOverview(res: http.ServerResponse, url: URL, workspaceOverride?: string, ctx?: RouteContext): Promise<void> {
  // Accept workspace from: explicit override (workspace-scoped route), ?workspace= param, or first known path.
  let workspaceRoot = workspaceOverride || url.searchParams.get('workspace');

  if (!workspaceRoot) {
    const knownPaths = getKnownWorkspacePaths();
    workspaceRoot = knownPaths.find(p => !containsBuildersSegment(p)) || null;
  }
  // Spec 1658 (M6): one spelling per directory on Windows; identity on POSIX.
  if (workspaceRoot) {
    workspaceRoot = workspaceKey(workspaceRoot);
  }

  if (!workspaceRoot) {
    // Honor the full OverviewData contract even on the no-workspace branch:
    // every collection field is required ('never undefined' for `architects`,
    // Issue 1104), so emit them all empty rather than a partial payload.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ builders: [], pendingPRs: [], backlog: [], recentlyClosed: [], architects: [], heldCount: 0, mailboxEscalated: false, heldForReleaseCount: 0, waitingForPeerCount: 0, queuedFeedback: {}, feedbackMode: 'forward' }));
    return;
  }

  // Build set of active builder role_ids (lowercased) from live terminal sessions.
  // Bugfix #718: rehydrate the wsTerminals entry from SQLite + shellper before
  // reading, matching what /api/state has always done. Without this the sidebar
  // diverges from the dashboard after any state-loss event (Tower restart with
  // non-shellper sessions, crashed builders, etc.).
  const { entry, terminals } = await getRehydratedWorkspace(workspaceRoot);
  const activeBuilderRoleIds = liveBuilderRoleIds(entry);

  const data = await overviewCache.getOverview(workspaceRoot, activeBuilderRoleIds);

  // The live facts (each builder's `lastDataAt` and served `agentState`, and the
  // live architects, main-first, for the VSCode Agents tree's architect tier and
  // attribution badge): the same code the dashboard-state handler and the machine's
  // agents read run (`live-agents.ts`).
  const { architects } = applyLiveAgentFacts(data.builders, entry, getTerminalManager(), workspaceRoot);
  data.architects = architects;
  // Spec 2178: an architect that has yet to start is not in that list; say what it waits for.
  const notStarted = architectsNotStarted(workspaceRoot, (name) => architects.some((a) => a.name === name));
  data.architectsNotStarted = notStarted.length > 0 ? notStarted : undefined;
  // Issue #2189: for each no-live-pty hold, what the registry says about its recipient. The owner
  // notice words the same facts, and `afx status` takes its remedy from them.
  if (data.heldReasons !== undefined) data.heldReasons = withHeldFacts(data.heldReasons, workspaceRoot);
  // Spec 2209: what waits on the owner, per request and beside the live facts, never in the shared
  // build. Issue #2156: a stopped workspace's file is not read, so it carries none.
  // Spec 2294: so are its stuck terminals, judged now, as the list a page reads a moment later is.
  if (holdsTerminals(terminals)) {
    data.attention = await towerWorkspaceAttention(workspaceRoot);
    data.stuck = stuckInWorkspace(stuckSources, workspaceRoot, entry).length;
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function handleIssueView(res: http.ServerResponse, url: URL): Promise<void> {
  // Workspace resolution mirrors handleOverview: ?workspace= param, else
  // the first known non-builder workspace path.
  let workspaceRoot = url.searchParams.get('workspace');
  if (!workspaceRoot) {
    const knownPaths = getKnownWorkspacePaths();
    workspaceRoot = knownPaths.find(p => !containsBuildersSegment(p)) || null;
  }
  // Spec 1658 (M6): one spelling per directory on Windows; identity on POSIX.
  if (workspaceRoot) {
    workspaceRoot = workspaceKey(workspaceRoot);
  }

  const number = url.searchParams.get('number');
  if (!workspaceRoot || !number) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing workspace or number' }));
    return;
  }

  // Routes through the `issue-view` forge concept (forge-agnostic).
  const issue = await fetchIssue(number, { cwd: workspaceRoot });
  if (!issue) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Issue #${number} not found or forge unavailable` }));
    return;
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(issue));
}

async function handlePRView(res: http.ServerResponse, url: URL): Promise<void> {
  // Mirror of handleIssueView for PRs: same workspace resolution, same
  // ?number= param, routed through the `pr-view` forge concept. Powers the
  // VSCode `codev.openPRById` / QuickPick "View PR #N" browser-open flow.
  let workspaceRoot = url.searchParams.get('workspace');
  if (!workspaceRoot) {
    const knownPaths = getKnownWorkspacePaths();
    workspaceRoot = knownPaths.find(p => !containsBuildersSegment(p)) || null;
  }
  // Spec 1658 (M6): one spelling per directory on Windows; identity on POSIX.
  if (workspaceRoot) {
    workspaceRoot = workspaceKey(workspaceRoot);
  }

  const number = url.searchParams.get('number');
  if (!workspaceRoot || !number) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing workspace or number' }));
    return;
  }

  const pr = await fetchPR(number, { cwd: workspaceRoot });
  if (!pr) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `PR #${number} not found or forge unavailable` }));
    return;
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(pr));
}

/**
 * GET /api/issue-search — the data source for the VSCode "Search Backlog"
 * editor-tab webview (#920). Returns the issue set for the requested
 * `state`, each row carrying its `body` so the panel can substring-match
 * title + body host-side.
 *
 * Deliberately separate from /api/overview: this does a *fresh* fetch with
 * `body` opted in, so the always-on overview payload stays body-free. The
 * panel hits this on open, on refresh, and when the Status dropdown changes.
 *
 * - `state=open` (default): reproduces the sidebar backlog — open issues
 *   minus those already linked to a PR ("no PR yet"). Matches `deriveBacklog`.
 * - `state=closed|all`: lifts the PR-exclusion (a closed issue usually *has*
 *   a merged PR, so excluding would empty the list) and returns the raw set.
 */
async function handleIssueSearch(res: http.ServerResponse, url: URL): Promise<void> {
  let workspaceRoot = url.searchParams.get('workspace');
  if (!workspaceRoot) {
    const knownPaths = getKnownWorkspacePaths();
    workspaceRoot = knownPaths.find(p => !containsBuildersSegment(p)) || null;
  }
  // Spec 1658 (M6): one spelling per directory on Windows; identity on POSIX.
  if (workspaceRoot) {
    workspaceRoot = workspaceKey(workspaceRoot);
  }
  if (!workspaceRoot) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing workspace' }));
    return;
  }

  const rawState = url.searchParams.get('state');
  const state: 'open' | 'closed' | 'all' =
    rawState === 'closed' || rawState === 'all' ? rawState : 'open';

  const issues = await searchIssues(workspaceRoot, state);
  if (issues === null) {
    const body: IssueSearchResponse = {
      items: [],
      error: 'Forge unavailable — could not fetch issues',
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
    return;
  }

  // Only the open backlog excludes PR-linked issues (the "no PR yet" set the
  // sidebar shows). Closed/all return the raw set — see the doc comment.
  let prLinkedIssues = new Set<string>();
  if (state === 'open') {
    const prs = await fetchPRList(workspaceRoot);
    if (prs) {
      prLinkedIssues = new Set(
        prs
          .map(pr => parseLinkedIssue(pr.body || '', pr.title))
          .filter((id): id is string => id !== null),
      );
    }
  }

  const items: IssueSearchItem[] = issues
    .filter(issue => !prLinkedIssues.has(String(issue.number)))
    .map(issue => {
      const item: IssueSearchItem = {
        id: String(issue.number),
        title: issue.title,
        url: issue.url,
        area: parseArea(issue.labels),
        createdAt: issue.createdAt,
        body: issue.body ?? '',
      };
      if (issue.author?.login) { item.author = issue.author.login; }
      const assignees = issue.assignees?.map(a => a.login) ?? [];
      if (assignees.length > 0) { item.assignees = assignees; }
      return item;
    });

  const response: IssueSearchResponse = { items };
  const currentUser = await fetchCurrentUser(workspaceRoot);
  if (currentUser) { response.currentUser = currentUser; }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(response));
}

/**
 * GET /api/worktree-config — returns the canonical `ResolvedWorktreeConfig`
 * for the requested workspace (defaults / cache / global / project /
 * project-local, deep-merged per `lib/config.ts:loadConfig`). This is
 * the single source of truth for any client that needs to act on
 * worktree config (currently the VSCode extension's "Open Dev URL"
 * surface; the dashboard is welcome to use it too).
 *
 * Side effect: lazily installs a directory watcher on the workspace's
 * `.codev/` so any subsequent edit to `config.json` /
 * `config.local.json` fans out a `codev-config-updated` SSE event
 * — clients refetch via this same endpoint and re-render.
 */
function handleWorktreeConfigView(res: http.ServerResponse, url: URL): void {
  let workspaceRoot = url.searchParams.get('workspace');
  if (!workspaceRoot) {
    const knownPaths = getKnownWorkspacePaths();
    workspaceRoot = knownPaths.find(p => !containsBuildersSegment(p)) || null;
  }
  // Spec 1658 (M6): one spelling per directory on Windows; identity on POSIX.
  if (workspaceRoot) {
    workspaceRoot = workspaceKey(workspaceRoot);
  }
  if (!workspaceRoot) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing workspace' }));
    return;
  }
  try {
    const config = getWorktreeConfig(workspaceRoot);
    ensureCodevConfigWatcher(workspaceRoot);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(config));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Failed to resolve worktree config: ${message}` }));
  }
}

/**
 * GET /api/activity-hooks — returns the canonical `ResolvedActivityHooks` (the
 * `activityHooks` block merged across the loadConfig layer chain). Installs the
 * shared config-file watcher, so an edit to `.codev/config(.local).json` fans out a
 * `codev-config-updated` SSE (the config-file-change signal) and clients re-fetch.
 */
function handleActivityHooksView(res: http.ServerResponse, url: URL): void {
  let workspaceRoot = url.searchParams.get('workspace');
  if (!workspaceRoot) {
    const knownPaths = getKnownWorkspacePaths();
    workspaceRoot = knownPaths.find(p => !containsBuildersSegment(p)) || null;
  }
  // Spec 1658 (M6): one spelling per directory on Windows; identity on POSIX.
  if (workspaceRoot) {
    workspaceRoot = workspaceKey(workspaceRoot);
  }
  if (!workspaceRoot) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing workspace' }));
    return;
  }
  try {
    const config = getActivityHooks(workspaceRoot);
    ensureCodevConfigWatcher(workspaceRoot);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(config));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Failed to resolve activity hooks: ${message}` }));
  }
}

function handleOverviewRefresh(res: http.ServerResponse, ctx?: RouteContext): void {
  overviewCache.invalidate();
  // Bugfix #388: Broadcast SSE event so all connected dashboard clients
  // immediately re-fetch instead of waiting for the next poll cycle.
  if (ctx) {
    ctx.broadcastNotification({ type: 'overview-changed', title: 'Overview updated', body: 'Cache invalidated' });
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true }));
}

async function handleAnalytics(res: http.ServerResponse, url: URL, workspaceOverride?: string): Promise<void> {
  let workspaceRoot = workspaceOverride || url.searchParams.get('workspace');

  if (!workspaceRoot) {
    const knownPaths = getKnownWorkspacePaths();
    workspaceRoot = knownPaths.find(p => !containsBuildersSegment(p)) || null;
  }
  // Spec 1658 (M6): one spelling per directory on Windows; identity on POSIX.
  if (workspaceRoot) {
    workspaceRoot = workspaceKey(workspaceRoot);
  }

  // Validate range parameter (before workspace check so fallback uses correct range)
  const rangeParam = url.searchParams.get('range') ?? '7';
  if (!['1', '7', '30', 'all'].includes(rangeParam)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid range. Must be 1, 7, 30, or all.' }));
    return;
  }

  const rangeLabel = rangeParam === 'all' ? 'all' : rangeParam === '1' ? '24h' : `${rangeParam}d`;

  if (!workspaceRoot) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ timeRange: rangeLabel, activity: { prsMerged: 0, medianTimeToMergeHours: null, issuesClosed: 0, medianTimeToCloseBugsHours: null, projectsByProtocol: {} }, consultation: { totalCount: 0, totalCostUsd: null, costByModel: {}, avgLatencySeconds: null, successRate: null, byModel: [], byReviewType: {}, byProtocol: {} } }));
    return;
  }
  const range = rangeParam as '1' | '7' | '30' | 'all';
  const refresh = url.searchParams.get('refresh') === '1';

  const data = await computeAnalytics(workspaceRoot, range, refresh);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function handleSSEEvents(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
): void {
  const clientId = crypto.randomBytes(8).toString('hex');

  // Bugfix #1124: check capacity BEFORE writing 200 headers.
  // Once headers are sent the client thinks it's connected; rejecting
  // pre-headers lets us return 503 + Retry-After, which is a dead end
  // (no reconnect cascade).
  const client: SSEClient = { res, id: clientId, connectedAt: Date.now() };
  const accepted = ctx.addSseClient(client);
  if (!accepted) {
    res.writeHead(503, {
      'Content-Type': 'text/plain',
      'Retry-After': '5',
    });
    res.end('SSE capacity reached. Retry later.\n');
    return;
  }

  res.writeHead(200, { ...EVENT_STREAM_HEADERS });

  // Bugfix #1124: send retry directive to space out browser reconnections.
  // Without this, browsers default to ~3s which amplifies churn.
  res.write('retry: 5000\n\n');

  // Send initial connection event, naming the build an open page compares its own with (Issue #2375)
  const build = buildId(runningBuild) ?? undefined;
  res.write(`data: ${JSON.stringify({ type: 'connected', id: clientId, build })}\n\n`);

  // Clean up on disconnect — guard against duplicate cleanup (Bugfix #580)
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    ctx.removeSseClient(clientId);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

async function handleNotify(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
): Promise<void> {
  const body = await parseJsonBody(req);
  const type = typeof body.type === 'string' ? body.type : 'info';
  const title = typeof body.title === 'string' ? body.title : '';
  const messageBody = typeof body.body === 'string' ? body.body : '';
  const workspace = typeof body.workspace === 'string' ? body.workspace : undefined;

  if (!title || !messageBody) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Missing title or body' }));
    return;
  }

  // Broadcast to all connected SSE clients
  ctx.broadcastNotification({
    type,
    title,
    body: messageBody,
    workspace,
  });

  ctx.log('INFO', `Notification broadcast: ${title}`);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ success: true }));
}

// ============================================================================
// POST /api/send — send a message to a resolved agent terminal
// ============================================================================

/** Minimal JSON responder for the send route. */
function sendJson(res: http.ServerResponse, status: number, payload: Record<string, unknown>): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

/**
 * The specific architect NAME whose live terminal is `terminalId`, or null when
 * `terminalId` is a builder/shell terminal. Reverse-maps via the routing registry
 * (Spec 1313): storing the canonical architect name on a mailbox row is what lets
 * held mail redeliver to the right terminal after a respawn, and it also tells an
 * architect target from a builder target for message formatting.
 */
function architectNameForTerminal(workspacePath: string, terminalId: string): string | null {
  const entry = getWorkspaceTerminals().get(workspacePath);
  if (!entry) return null;
  for (const [name, tid] of entry.architects) {
    if (tid === terminalId) return name;
  }
  return null;
}

/**
 * Answer a send whose address did not resolve. One mapping for every send path: 409 for
 * an ambiguous name, 400 for text that is not an address, for one that needs a workspace
 * the request did not give, and for one that names a Tower where only a local address is
 * taken; 403 for a recipient this sender may not name; 404 for a recipient that does not
 * exist. `NO_CONTEXT` keeps its older wire name, `INVALID_PARAMS`.
 */
const RESOLVE_ERROR_STATUS: Record<ResolveError['code'], number> = {
  AMBIGUOUS: 409,
  NO_CONTEXT: 400,
  MALFORMED_ADDRESS: 400,
  LOCAL_ADDRESS_ONLY: 400,
  REFUSED: 403,
  NOT_FOUND: 404,
};

/**
 * Answer a send to another Tower (Spec 1967; Decision 5): `delivered`, `held` with where
 * and why, or `refused` with who refused and the reason. A refusal is a 403 whose `message`
 * is for a person, so the CLI exits non-zero printing it. `resolvedTo` is the recipient's
 * full address; `mailboxId` is the message's id, under which this Tower holds it.
 */
function respondToRemoteSend(
  res: http.ServerResponse,
  ctx: RouteContext,
  outcome: Exclude<PeerSendResult, { outcome: 'local' }>,
  to: AgentAddress,
): void {
  const resolvedTo = formatAddress(to);
  if (outcome.outcome === 'refused') {
    ctx.log('INFO', `Send to ${resolvedTo} refused by ${outcome.by} (${outcome.reason})`);
    const refusal: RemoteSendRefusal = {
      refusedBy: outcome.by,
      reason: outcome.reason,
      retryAfterSec: outcome.retryAfterSec,
      mailboxId: outcome.messageId,
      peer: outcome.peer?.name ?? null,
      detail: outcome.detail,
    };
    sendJson(res, 403, { error: REMOTE_REFUSED_ERROR, message: outcome.message, ...refusal });
    return;
  }
  // The top-level `detail` is the local gate's verdict (#1482); what the receiving Tower said
  // goes in `remote.detail`, so the two are never read as one another.
  // `bodyLength` is the body as stored and sent, once normalised, which a person reads as "what was sent".
  const answered = { ok: true, resolvedTo, mailboxId: outcome.messageId, bodyLength: outcome.bytes, detail: null };
  const said = (detail: string | null) => (detail === null ? {} : { detail });
  if (outcome.outcome === 'delivered') {
    const remote: RemoteSendAnswer = { peer: outcome.peer.name, duplicate: outcome.duplicate, ...said(outcome.detail) };
    ctx.log('INFO', `Message delivered to ${resolvedTo} (message ${outcome.messageId})`);
    sendJson(res, 200, { ...answered, delivered: true, held: false, remote });
    return;
  }
  const remote: RemoteSendAnswer =
    outcome.where === 'recipient'
      ? { peer: outcome.peer.name, heldWhere: 'recipient', duplicate: outcome.duplicate, ...said(outcome.detail) }
      : { peer: outcome.peer.name, heldWhere: 'this-tower', ahead: outcome.ahead };
  ctx.log('INFO', `Message to ${resolvedTo} held ${outcome.where === 'recipient' ? `on ${outcome.peer.name}` : 'here'} (${outcome.reason}; message ${outcome.messageId})`);
  sendJson(res, 200, { ...answered, delivered: false, held: true, reason: outcome.reason, remote });
}

function sendResolveError(res: http.ServerResponse, err: ResolveError): void {
  sendJson(res, RESOLVE_ERROR_STATUS[err.code], {
    error: err.code === 'NO_CONTEXT' ? 'INVALID_PARAMS' : err.code,
    message: err.message,
  });
}

/**
 * The canonical mailbox identity of a live-resolved target: architect targets are
 * stored under their SPECIFIC architect name (reverse-mapped from the terminal),
 * everything else under its resolved agent id.
 */
function liveTargetIdentity(result: ResolveResult | MachineManagerResolveResult): { toAgent: string; isArchitectTarget: boolean } {
  // The Machine Manager (Spec 2041) is no architect, and is addressed by its one word.
  if (result.workspacePath === null) return { toAgent: result.agent, isArchitectTarget: false };
  const archName = architectNameForTerminal(result.workspacePath, result.terminalId);
  return { toAgent: archName ?? result.agent, isArchitectTarget: archName !== null };
}

/**
 * What `handleSend` records as the sender's workspace when the caller gave neither
 * `fromWorkspace` nor `workspace`. To a frame it means what an absent value would: Tower
 * does not know where the message came from, so it does not say it came from elsewhere.
 */
const UNKNOWN_SENDER_WORKSPACE = 'unknown';

/** A Tower-generated notice has no sender agent, workspace context, or return address. */
export async function sendQuotaAlarm(to: AgentAddress | null, body: string, warn: (message: string) => void = console.warn): Promise<AlarmResult> {
  let address: AgentAddress = to ?? { kind: 'machine-manager' };
  if (isRemoteAddress(address)) {
    try {
      const result = await peerSender().send({
        to: address, body, from: peerSenderOf(undefined, {}, QUOTA_WATCH_OUTBOX_WORKSPACE),
        options: { raw: false, interrupt: false, noEnter: false, delay: false },
      });
      if (result.outcome === 'refused') return { outcome: 'refused', reason: result.reason };
      if (result.outcome === 'held' && result.where === 'this-tower') return { outcome: 'queued', id: result.messageId };
      if (result.outcome !== 'local') return { outcome: 'accepted' };
      address = result.address;
    } catch (err) {
      if (err instanceof PeerSendHeldOnFaultError) return { outcome: 'queued', id: err.messageId };
      throw err;
    }
  }
  let recipient: { workspacePath: string | null; toAgent: string } = { workspacePath: null, toAgent: MACHINE_MANAGER_ADDRESS };
  if (address.kind === 'machine-manager') {
    // A stopped manager can later drain its inbox. An explicitly disabled manager cannot.
    if (machineManagerPresence()?.state().state === 'off') return { outcome: 'refused', reason: 'machine-manager-off' };
  } else {
    const live = resolveTarget(address);
    if (!isResolveError(live)) {
      const identity = liveTargetIdentity(live);
      if (!identity.isArchitectTarget && !getTerminalManager().getSession(live.terminalId)?.writable
          && importedBuilderOfCopy(live.workspacePath, identity.toAgent) !== null) {
        return { outcome: 'refused', reason: 'STOPPED_IMPORTED' };
      }
      recipient = { workspacePath: live.workspacePath, toAgent: identity.toAgent };
    } else {
      if (live.code !== 'NOT_FOUND') return { outcome: 'refused', reason: live.code };
      const known = resolveAgentInRegistry(address);
      if (isResolveError(known)) return { outcome: 'refused', reason: known.code };
      if (known.kind === 'builder' && importedBuilderOfCopy(known.workspacePath, known.agent) !== null) {
        return { outcome: 'refused', reason: 'STOPPED_IMPORTED' };
      }
      recipient = { workspacePath: known.workspacePath, toAgent: known.agent };
    }
  }
  enqueueMailbox(getGlobalDb(), { ...recipient, body, formattedMessage: formatQuotaWatchMessage(body), fromAgent: null });
  const wakeFault = (err: unknown) => warn(`Quota watch: alarm stored, but the mailbox wake failed (${(err as Error).message})`);
  try {
    notifyHeldStateChanged();
    void getMailboxDrainer().scheduleDrain(recipient.workspacePath, recipient.toAgent).catch(wakeFault);
  } catch (err) {
    // Already accepted; a failed wake must not make the watch send the same mail again.
    wakeFault(err);
  }
  return { outcome: 'accepted' };
}

/**
 * Senders that are not agents: Tower's own cron and message of Attention changes (Spec 2296), and
 * the two UIs that relay the owner's word. None has an address to reply to, so each keeps its own
 * frame whatever workspace the recipient is in.
 */
const NON_AGENT_SENDERS: ReadonlySet<string> = new Set([CRON_SENDER, ATTENTION_CHANGES_SENDER, VSCODE_USER_SENDER, DECISIONS_TAB_SENDER]);

/**
 * Who a frame is from (Spec 1940). `workspace` is REQUIRED by the type so that no path can
 * format a message without saying where it came from: a path that left it out would give a
 * cross-workspace message a same-workspace header on that path only. It is the sender's
 * workspace path, or {@link UNKNOWN_SENDER_WORKSPACE}.
 */
interface FrameSender {
  /** The sender's local id, as `/api/send`'s `from` carries it; absent for an unattributed send. */
  id: string | undefined;
  workspace: string;
}

/**
 * Format a message per sender/target — preserves the pre-1313 formatting rules.
 *
 * #1574: `recipient.agent` is the CANONICAL recipient the mailbox row is keyed on (the
 * architect reverse-map for architect targets, the resolved agent id otherwise),
 * so the header a recipient reads names the same identity the row was addressed
 * to. Passing anything else here would make the frame attest to a fiction.
 *
 * #1478: `sender.id` is the SENDER, and it is threaded on the any → builder path too —
 * that branch used to discard it, so an `architect:<name>` origin reached the
 * builder's composer as a bare `ARCHITECT INSTRUCTION`. The two are complementary:
 * #1574 answers "was this addressed to me?", #1478 answers "who sent it?".
 *
 * Spec 1940: a message from an agent in ANOTHER workspace gets the cross-workspace frame,
 * with the sender's qualified address and a reply command. Everything else, which is every
 * send inside one workspace, runs the code below it exactly as before.
 */
function formatMessageForTarget(
  recipient: MessageRecipient,
  sender: FrameSender,
  message: string,
  raw: boolean,
): string {
  const { agent: toAgent, isArchitect: isArchitectTarget } = recipient;
  const from = sender.id;

  // Spec 2041: a message from the Machine Manager says so, with the reply that reaches it from
  // anywhere on this Tower. It belongs to no workspace, so it sends with none.
  if (from !== undefined && sender.workspace === UNKNOWN_SENDER_WORKSPACE && isMachineManagerSender({ id: from })) {
    return formatMachineManagerMessage(toAgent, message, raw);
  }

  if (!raw && from !== undefined && !NON_AGENT_SENDERS.has(from) && sender.workspace !== UNKNOWN_SENDER_WORKSPACE) {
    const origin = crossWorkspaceOrigin({ id: from, workspace: sender.workspace }, recipient);
    if (origin !== null) return formatCrossWorkspaceMessage(origin, toAgent, isArchitectTarget, message);
  }

  // Spec 2041: to the Machine Manager from a sender with no address to give (none in a workspace,
  // or not an agent): its header names the sender as it can, and carries no reply line, since
  // the Machine Manager writes only workspace-qualified addresses and this sender has none.
  if (recipient.workspacePath === null) {
    if (raw) return message;
    // Spec 2299: the owner's own word from the Attention tab, framed as it is to an architect.
    if (from === DECISIONS_TAB_SENDER) return formatUserViaAttentionTabMessage(toAgent, message);
    // A plain shell sends as `architect` (or `architect:<name>`), and its header says so.
    if (from === undefined || from === 'architect' || from.startsWith('architect:')) {
      return formatArchitectMessage(toAgent, message, undefined, false, from);
    }
    return formatBuilderMessage(from, toAgent, message);
  }

  // #1494: a human's approval relayed by the VS Code extension gets its own
  // header, so the architect can tell it from a peer-architect instruction.
  if (isArchitectTarget && from === VSCODE_USER_SENDER) return formatUserViaVsCodeMessage(toAgent, message, undefined, raw);
  // #1828, Spec 2209: likewise the owner's ruling or question from the Attention tab — never a builder frame.
  if (isArchitectTarget && from === DECISIONS_TAB_SENDER) return formatUserViaAttentionTabMessage(toAgent, message, raw);
  if (isArchitectTarget && from) {
    // builder → architect. Spec 2458: the header carries the builder's own estimate, read here
    // from its worktree as the pages read it. Not for an architect sender, a non-agent sender, a
    // sender of unknown workspace, or a raw send (which has no header).
    const estimate = raw || isArchitectSenderId(from) || NON_AGENT_SENDERS.has(from) || sender.workspace === UNKNOWN_SENDER_WORKSPACE
      ? null
      : builderEstimateFor(sender.workspace, from);
    return formatBuilderMessage(from, toAgent, message, undefined, raw, estimate);
  }
  // any → builder: thread the sender so an `architect:<name>` origin is named in the
  // header (issue #1478) instead of collapsing to a bare `ARCHITECT INSTRUCTION`.
  if (!isArchitectTarget) return formatArchitectToBuilderMessage(toAgent, message, undefined, raw, from); // any → builder
  // unknown → architect: `from` is absent by construction on this branch, so there is
  // no sender to name.
  return raw ? message : formatArchitectMessage(toAgent, message, undefined, false); // unknown → architect
}

/**
 * Route a cron notification through the Spec 1313 mailbox + gate — the Tower-wired
 * front half of {@link deliverCronMail} (Phase 6). Resolves the task's target to a
 * canonical recipient agent: a live terminal via {@link resolveTarget} plus the
 * architect reverse-map ({@link liveTargetIdentity}, because a bare `architect`
 * target resolves to the generic id, which the mailbox can't address), or — when the
 * agent is known but has no live PTY — via {@link resolveAgentInRegistry}, so the
 * message HOLDS as `no-live-pty` instead of vanishing (spec decision 9). Then it
 * hands off to the registry-free core. Cron is a non-builder sender, so no
 * sender-affinity or spoofing check applies. Wired into the cron scheduler as its
 * `deliver` port (see `initCron`), keeping the scheduler ignorant of mailbox
 * internals and giving cron exactly one gated path shared with `handleSend`.
 */
export async function deliverCronMessage(
  task: Pick<CronTask, 'name' | 'target' | 'workspacePath'>,
  message: string,
  log: (level: 'INFO' | 'ERROR' | 'WARN', msg: string) => void,
): Promise<CronDeliveryResult> {
  const db = getGlobalDb();
  const ports = makeDeliveryPorts(log);
  // Preserve the pre-1313 cron framing: a message FROM the `af-cron` pseudo-builder,
  // regardless of whether the target is an architect or a builder.
  //
  // #1574: the frame names its recipient, which is only known AFTER resolution —
  // so it is built per-branch rather than once up front. `base` carries everything
  // that does not depend on the target.
  const base = {
    body: message,
    supersedeKey: task.name,
  };

  // Cron is not an agent: it has a workspace to read the address in, and no sender id.
  const sender: SenderContext = { workspace: task.workspacePath };
  const address = parseTarget(task.target);
  if (isResolveError(address)) {
    log('WARN', `Cron '${task.name}': target '${task.target}' is not an address (${address.message}) — message not delivered`);
    return { outcome: 'unresolved', reason: null, detail: null, mailboxId: null };
  }

  const live = resolveTarget(address, sender);
  if (!isResolveError(live)) {
    const { toAgent } = liveTargetIdentity(live);
    return deliverCronMail(ports, db, {
      ...base,
      formattedMessage: formatBuilderMessage(CRON_SENDER, toAgent, message),
      workspacePath: live.workspacePath,
      toAgent,
      terminalId: live.terminalId,
    });
  }

  // Live resolution failed. A NOT_FOUND target may still be a known agent with no
  // live PTY (Tower restarting, builder between respawns) — hold its mail so a
  // respawn drains it, instead of the old blind drop-with-WARN (decision 9).
  if (live.code === 'NOT_FOUND') {
    const reg = resolveAgentInRegistry(address, sender);
    if (!isResolveError(reg)) {
      return deliverCronMail(ports, db, {
        ...base,
        formattedMessage: formatBuilderMessage(CRON_SENDER, reg.agent, message),
        workspacePath: reg.workspacePath,
        toAgent: reg.agent,
        terminalId: null,
      });
    }
  }

  log('WARN', `Cron '${task.name}': target '${task.target}' not found — message not delivered`);
  return { outcome: 'unresolved', reason: null, detail: null, mailboxId: null };
}

/** Who a message from a workspace's Attention tab goes to: one of its architects, or the Machine Manager (Spec 2299). */
const tabArchitect = (workspacePath: string, name: string): MessageRecipient => ({ workspacePath, agent: name, isArchitect: true });
const TAB_MACHINE_MANAGER: MessageRecipient = { workspacePath: null, agent: MACHINE_MANAGER_ADDRESS, isArchitect: false };

/**
 * Save a message the owner sent from the Attention tab of `fromWorkspace`: a mailbox row, to be
 * offered to its recipient by {@link deliverTabMessage}. Synchronous, so a caller can save it in a
 * transaction of its own.
 */
function saveTabMessage(to: MessageRecipient, fromWorkspace: string, message: string, id?: string): DbMailbox {
  return enqueueMailbox(getGlobalDb(), {
    ...(id !== undefined && { id }),
    workspacePath: to.workspacePath,
    toAgent: to.agent,
    body: message,
    // The owner's own words: no sending agent.
    formattedMessage: formatMessageForTarget(to, { id: DECISIONS_TAB_SENDER, workspace: fromWorkspace }, message, false),
    fromAgent: DECISIONS_TAB_SENDER,
    fromWorkspace,
  });
}

/**
 * Spec 2496: save a line to one of a workspace's architects as the owner's own, from its Attention tab, as the
 * routes save the lines of the owner's presses. For the dated-return sweep, which offers it through the drainer.
 */
export function saveAttentionTabLine(workspacePath: string, architect: string, message: string): void {
  saveTabMessage(tabArchitect(workspacePath, architect), workspacePath, message);
}

/**
 * Offer a saved message to the same gated delivery `handleSend` uses; a busy line holds it for the
 * backstop, and a recipient that is not running holds it (`no-live-pty`).
 */
async function deliverTabMessage({ workspacePath, agent: toAgent }: MessageRecipient, id: string, log: RouteContext['log']): Promise<void> {
  const db = getGlobalDb();
  const ports = makeDeliveryPorts(log);
  ports.onHeldStateChange(workspacePath);
  try {
    const outcome = await deliverAgentMailSerialized(ports, db, workspacePath, toAgent);
    getMailboxDrainer().noteOutcome(workspacePath, toAgent, outcome);
  } catch (err) {
    log('ERROR', `Attention tab message delivery errored for ${toAgent} (row ${id.slice(0, 8)}... stays held): ${(err as Error).message}`);
  }
  const stored = getMailboxById(db, id);
  const fate = stored?.status === 'delivered' ? 'delivered' : `held (${stored?.reason ?? 'unknown'})`;
  log('INFO', `Attention tab message ${fate} → ${toAgent} @ ${scopeLabel(workspacePath)} (message id ${id.slice(0, 8)}...)`);
}

/** Spec 2209: Tower's thread reader ({@link towerThreadReader}), and the inboxes the owner's words are sent through. */
function decisionsThreadPorts(workspacePath: string, log: RouteContext['log']): ThreadPorts {
  const reader = towerThreadReader(workspacePath);
  return {
    ...reader,
    saveMessage: (to, message, messageId) => { saveTabMessage(tabArchitect(reader.workspacePath, to), reader.workspacePath, message, messageId); },
    deliverMessage: (to, messageId) => deliverTabMessage(tabArchitect(reader.workspacePath, to), messageId, log),
    // Saved whatever the Machine Manager's state, unlike `afx send manager`: the owner's press works, and the line waits.
    manager: {
      addressName: () => printableAddressName(reader.workspacePath, getRegisteredWorkspaces(), runningWorkspacePaths()).name,
      save: (message, messageId) => { saveTabMessage(TAB_MACHINE_MANAGER, reader.workspacePath, message, messageId); },
      deliver: (messageId) => deliverTabMessage(TAB_MACHINE_MANAGER, messageId, log),
    },
  };
}

/**
 * Tell a workspace's hub architect about a ruling the owner just wrote from the
 * Attention tab (#1828). The hub is the architect registered as `main` and no other:
 * the registry's "first registered" order is by name (#1633), so a workspace without
 * `main` gets no notice rather than a guess. Throws, persisting nothing, when `main`
 * is not registered or the notice is over the send limit.
 */
async function notifyHubOfRuling(workspacePath: string, message: string, log: RouteContext['log']): Promise<void> {
  const tooLarge = messageLimitError(message);
  if (tooLarge) throw new Error(tooLarge);
  const toAgent = DEFAULT_ARCHITECT_NAME;
  if (!getArchitectByName(workspacePath, toAgent)) {
    throw new Error(`no architect named '${toAgent}' is registered in workspace ${workspacePath}`);
  }

  const to = tabArchitect(workspacePath, toAgent);
  const row = saveTabMessage(to, workspacePath, message);
  await deliverTabMessage(to, row.id, log);
}

/**
 * Persist a `held` mailbox row and write the Spec 1313 `held` send response. Used
 * for both dead-session cases (no live PTY, held `no-live-pty`). The row exists
 * before the response returns, so the backstop drainer will redeliver it once the
 * agent has a clean prompt — nothing is dropped.
 */
function holdAndRespond(
  res: http.ServerResponse,
  ctx: RouteContext,
  input: EnqueueInput,
  reason: MailboxReason,
): void {
  const row = enqueueMailbox(getGlobalDb(), { ...input, reason });
  ctx.log(
    'INFO',
    `Message held (${reason}) → ${input.toAgent} @ ${scopeLabel(input.workspacePath)} (message id ${row.id.slice(0, 8)}...)`,
  );
  // A new held row appeared → refresh the held-count indicator (Spec 1313, Phase 7).
  ctx.broadcastNotification({ type: 'overview-changed', title: 'Held messages changed', body: `held ${reason}`, workspace: input.workspacePath ?? undefined });
  sendJson(res, 200, {
    ok: true,
    terminalId: input.terminalId ?? null,
    resolvedTo: input.toAgent,
    deferred: true, // back-compat: a held message is "deferred" to old binaries
    delivered: false,
    held: true,
    reason,
    // A hold from THIS path is always a non-gate one (no live PTY), so it carries no gate
    // detail (Issue #1482). Reported explicitly rather than omitted so the held response has
    // one shape whichever path produced it.
    detail: null,
    mailboxId: row.id,
    bodyLength: Buffer.byteLength(input.body, 'utf8'),
    ...recipientNoteFor(input.workspacePath),
  });
}

/**
 * Spec 2041 (R1): beside a hold on mail to the Machine Manager, why it cannot take mail now, in
 * words for a person: not ready (waiting on a prompt in its terminal), starting, stopped or
 * failed. Additive and present only then; the hold's reason is unchanged.
 */
function recipientNoteFor(scope: MailScope): { recipientNote?: string } {
  if (scope !== null) return {};
  const presence = machineManagerPresence();
  const note = presence === null ? null : machineManagerHoldNote(presence.state());
  return note === null ? {} : { recipientNote: note };
}

/**
 * The sender's workspace as a mailbox row records it: the Machine Manager's own sends record
 * none, since it belongs to none (Spec 2041); every other sender's is as given.
 */
function storedSenderWorkspace(sender: SenderContext, senderWorkspace: string): string | null {
  return isMachineManagerSender(sender) ? null : senderWorkspace;
}

/** Machine-readable reason paired with `degraded: true` on an operator send response. */
const DEGRADED_SUBMIT_REASON = 'submit-wait-ceiling-expired';

/**
 * Announce that an operator submission gave up waiting for the per-terminal lock and wrote
 * unserialized (Issue #1365).
 *
 * This is the degraded path, and it is deliberately loud. The ceiling arms only against a
 * DELIVERY write (behind another operator the wait stays unbounded, as before #1365), so what
 * expiry falls back to is exactly the pre-#1365 operator-vs-delivery behaviour: two disjoint
 * locks, no serialization. That one pair is therefore no worse than the old status quo — but
 * it used to be invisible, and now it is not, here and in the `degraded` flag on the response.
 */
function logCeilingExpired(
  ctx: RouteContext,
  action: string,
  toAgent: string,
  terminalId: string,
  waitedMs: number,
): void {
  ctx.log(
    'WARN',
    `${action} → ${toAgent} (terminal ${terminalId.slice(0, 8)}...) waited ${waitedMs}ms for an in-flight ` +
      `write and proceeded UNSERIALIZED — it may interleave with that write. A message long enough to ` +
      `hold the line this long is the usual cause.`,
  );
}

/** Inputs for a delayed (`--delay`) send, captured from the parsed request. */
interface DelayedSendParams {
  /** The recipient, already parsed. */
  address: AgentAddress;
  /** Who is asking: the sender's id and workspace, as the immediate path passes them. */
  sender: SenderContext;
  from: string | undefined;
  message: string;
  raw: boolean;
  noEnter: boolean;
  interrupt: boolean;
  deliverAfter: number;
  senderWorkspace: string;
}

/**
 * Handle a delayed (`--delay`) send (Spec 1307, re-homed onto the Spec 1313 mailbox; round 3
 * durable rework). The row is RESOLVED, authorized (the builder-spoofing check inside
 * `resolveTarget`), formatted, and PERSISTED here at REQUEST time with `not_before = now +
 * delay*1000` — the security property the immediate path documents (a delayed send must not
 * defer an authorization check past the conditions that would fail it) is preserved, and only
 * DELIVERY is deferred. Persisting at request time is what makes `--delay` DURABLE across a
 * Tower restart (the conscious, architect+maintainer-approved reversal of Spec 1307's
 * drop-on-restart semantics): the render gate still guarantees a post-restart delivery only
 * ever lands on a verified-empty prompt, and a pre-due row is visible/cancellable in
 * `afx inbox`.
 *
 * Resolution is live-first then registry (a known agent with no live PTY) so a
 * dead/unwritable/registry-only target schedules UNIFORMLY — a delayed send does not require a
 * live session now. reason is left null: the row is SCHEDULED, not held-for-a-reason; the
 * drainer re-evaluates liveness at due time.
 *
 * The body is NEVER written from here. A normal delayed send is delivered by the gated
 * backstop drainer once `not_before` passes (≤ one 1.5 s tick after due — the delay is a lower
 * bound). A delayed `--interrupt` (change 2 reshape) additionally keeps a small in-memory timer
 * that fires ONLY the Ctrl+C at due time (guarded by `isStillLive` + a re-fetched writable
 * session, inside the submission lock); the ^C ends the turn and the body then delivers through
 * the SAME gate every send uses — nothing is marked delivered here, so a #1198 dropped write or
 * a shutdown during the wait can never falsely report delivery or double-deliver. A restart
 * during the wait loses only the ^C nudge, never the message.
 */
function handleDelayedSend(
  res: http.ServerResponse,
  ctx: RouteContext,
  db: ReturnType<typeof getGlobalDb>,
  params: DelayedSendParams,
): void {
  const { address, sender, from, message, raw, noEnter, interrupt, deliverAfter, senderWorkspace } = params;
  const now = Date.now();
  const notBefore = now + deliverAfter * 1000;

  // Resolve to a canonical AGENT — live first, then registry (known agent, no live PTY yet).
  // The scope is null for the Machine Manager (Spec 2041).
  let workspacePath: MailScope;
  let toAgent: string;
  let isArchitectTarget: boolean;
  let terminalId: string | null;

  const live = resolveTarget(address, sender);
  if (!isResolveError(live)) {
    const identity = liveTargetIdentity(live);
    workspacePath = live.workspacePath;
    toAgent = identity.toAgent;
    isArchitectTarget = identity.isArchitectTarget;
    terminalId = live.terminalId;
  } else if (live.code === 'NOT_FOUND') {
    const reg = resolveAgentInRegistry(address, sender);
    if (isResolveError(reg)) {
      sendResolveError(res, reg);
      return;
    }
    workspacePath = reg.workspacePath;
    toAgent = reg.agent;
    isArchitectTarget = reg.kind === 'architect';
    terminalId = null;
  } else {
    sendResolveError(res, live);
    return;
  }

  const formattedMessage = formatMessageForTarget(
    { workspacePath, agent: toAgent, isArchitect: isArchitectTarget },
    { id: from, workspace: senderWorkspace },
    message,
    raw,
  );

  // Persist NOW, at request time, with the due time. reason=null → SCHEDULED, not stuck.
  const row = enqueueMailbox(db, {
    workspacePath,
    toAgent,
    body: message,
    formattedMessage,
    fromAgent: from ?? null,
    fromWorkspace: storedSenderWorkspace(sender, senderWorkspace),
    noEnter,
    terminalId,
    notBefore,
  });
  // A new held (scheduled) row appeared → refresh the held-count indicator (Phase 7).
  ctx.broadcastNotification({ type: 'overview-changed', title: 'Held messages changed', body: 'scheduled', workspace: workspacePath ?? undefined });

  if (interrupt) {
    // Change 2 reshape: an in-memory timer that fires ONLY the Ctrl+C at due time. It writes
    // no message body and marks nothing delivered — the body delivers through the gated
    // drainer after the ^C ends the turn. Everything the ^C depends on — `isStillLive`
    // (delayed-send.ts's generation guard), the session's existence, and its writability — is
    // re-checked INSIDE the submission lock, right before the write, so a shutdown OR a session
    // teardown/respawn during the lock-wait writes nothing (invariant 2; the directive's
    // preferred shape). Diagnostics arg falls back to toAgent when the target has no terminal
    // id yet.
    scheduleDelayedSend(deliverAfter, terminalId ?? toAgent, (isStillLive) => {
      if (!isStillLive()) return; // shutdown before/at due → drop the ^C nudge (body survives)
      if (terminalId) {
        let fired: InterruptKey | null = null;
        let atScreen: string | null = null;
        // Issue #2146: the screen is flushed first, so the locked read below sees a whole frame
        // when the lock is free; output that arrives while it waits leaves it unread, and an
        // unread screen gets no ^C.
        void Promise.resolve(getTerminalManager().getSession(terminalId)?.gateScreen?.read()).then(() => submitToSession(
          terminalId,
          async (bytesGo) => {
            // Re-check EVERYTHING inside the lock: the queued submission can acquire the lock only
            // AFTER a shutdown or a session teardown/respawn that landed while it waited behind an
            // in-flight write. Re-fetch the session and re-check live + writable here; bail with no
            // ^C otherwise (the body still delivers via the gate).
            if (!isStillLive()) return 0;
            const live = getTerminalManager().getSession(terminalId);
            if (!live || !live.writable) return 0;
            // Issue #2146: unattended, so never into a screen only a person answers, where a ^C
            // would answer it for them, nor into one it cannot read; the body still waits for the gate.
            const liveAgent = { kind: agentKindOf(workspacePath, toAgent), scope: workspacePath, name: toAgent };
            const screen = lockedScreen(live, liveAgent);
            if (screen !== 'clear') {
              atScreen = screen;
              return 0;
            }
            // Issue #2300: nor where the body could not follow it: a ^C alone only stops the work. At a
            // permission prompt or a question, which a ^C does not decline, the key is Esc.
            const first = await writeDelayedInterruptKey(live, resolveProfileForSession(live, liveAgent), {
              firstKey: (key) => {
                // It looks for up to a second, so once more right before the write.
                if (!isStillLive() || !live.writable) return false;
                if (!live.write(INTERRUPT_KEY_BYTES[key])) return false; // that key only — end the turn; body follows via the gate
                bytesGo(); // only now: a key that never went raced no delivery
                fired = key;
                // Spec 2141 R7.5 (#2128): Claude Code reports no hook for the turn this ends.
                interruptWritten(terminalId);
                return true;
              },
              askReported: () => askReported(terminalId),
            });
            if ('saw' in first) atScreen = first.saw;
            return 0; // no body, no Enter on this path
          },
          undefined,
          // The same operator ceiling as the immediate paths (Issue #1365). This one fires
          // UNATTENDED, so it is the writer most likely to meet a gated delivery mid-pace —
          // which is precisely why the delayed `^C` must take this lock at all.
          {
            waitCeilingMs: OPERATOR_SUBMIT_WAIT_CEILING_MS,
            onCeilingExpired: (waitedMs) => logCeilingExpired(ctx, 'delayed interrupt ^C', toAgent, terminalId, waitedMs),
          },
        ))
          .then(() =>
            ctx.log('INFO', fired !== null
              ? `Delayed interrupt ${fired === 'esc' ? 'ESC' : '^C'} fired → ${toAgent} (terminal ${terminalId.slice(0, 8)}...); body delivers via the gate`
              : atScreen !== null
                ? atScreen === 'unread'
                  ? `Delayed interrupt for ${toAgent}: no ^C, its screen was still changing when the lock came free — body delivers via the gate`
                  : atScreen === 'no-box' || atScreen === 'no-profile'
                  ? `Delayed interrupt for ${toAgent}: no ^C, Tower reads no input box there (${atScreen}) — body waits for the gate`
                  : `Delayed interrupt for ${toAgent}: no ^C, its screen shows ${atScreen}, which only a person answers — body delivers via the gate once it is answered`
                : `Delayed interrupt for ${toAgent}: session not live/writable at write time — body delivers via the gate on the next clean pass`),
          )
          .catch((err) => ctx.log('ERROR', `Delayed interrupt ^C failed for ${toAgent}: ${(err as Error).message}`));
      } else {
        ctx.log('INFO', `Delayed interrupt for ${toAgent}: no live terminal at due time — body delivers via the gate on the next clean pass`);
      }
      // Nudge the gated drainer so the now-due body delivers promptly (gated — a spurious
      // nudge onto a busy/mid-turn screen simply re-holds; the backstop is the ultimate net).
      void getMailboxDrainer().scheduleDrain(workspacePath, toAgent);
    });
  }
  // A normal delayed send keeps NO timer: the persisted `not_before` row is delivered by the
  // gated backstop drainer once due — durable across restart by construction.

  ctx.log('INFO', `Message scheduled (+${deliverAfter}s): ${from ?? 'unknown'} → ${toAgent} (message id ${row.id.slice(0, 8)}...)`);
  sendJson(res, 200, {
    ok: true,
    terminalId,
    resolvedTo: toAgent,
    deferred: false,
    scheduled: true,
    deliverAfter,
    mailboxId: row.id,
    notBefore,
    bodyLength: Buffer.byteLength(params.message, 'utf8'),
  });
}

/**
 * Spec 2104 C5: a send to a builder with no live terminal, when the builder came by import and
 * its workspace is still a copy, is refused rather than held: its original may still be running
 * on the source Tower, and held mail would wait for a builder nobody has resumed here. Answers
 * `409 STOPPED_IMPORTED` and returns true when it refused; otherwise sends nothing. After
 * cutover, and for a builder that did not come by import, the send is held as before.
 */
function refusedAsStoppedImported(res: http.ServerResponse, workspacePath: string, builderId: string): boolean {
  const imported = importedBuilderOfCopy(workspacePath, builderId);
  if (imported === null) return false;
  sendJson(res, 409, { error: 'STOPPED_IMPORTED', message: stoppedImportedBuilderText(builderId, imported) });
  return true;
}

async function handleSend(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
): Promise<void> {
  const body = await parseJsonBody(req);

  // Validate required fields
  const to = typeof body.to === 'string' ? body.to.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';

  if (!to) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'Missing or empty "to" field' }));
    return;
  }

  if (!message) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: 'Missing or empty "message" field' }));
    return;
  }

  // Issue #1573: refuse an over-large body LOUDLY, here at the route rather than only at the
  // CLI — `/api/send` is a public local route, and the CLI is not its only caller. Nothing
  // downstream bounded message size, so an oversized body used to be paced onto the line one
  // line at a time and reported delivered whatever the composer made of it. Rejecting is the
  // only honest option: truncating would reproduce #1564 on purpose.
  // Spec 1967: a send to another Tower is sized by its sender instead, as contract section 4
  // orders it: check 6, after the switch, the registration, the relay and the options, and on
  // the body once normalised (so CRLF line endings do not count twice). The request itself is
  // still capped by parseJsonBody.
  const bodyLength = Buffer.byteLength(message, 'utf8');
  if (bodyLength > MAX_MESSAGE_BYTES && !namesATower(to)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'MESSAGE_TOO_LARGE', message: messageTooLargeError(bodyLength) }));
    return;
  }

  // Optional fields
  const from = typeof body.from === 'string' ? body.from : undefined;

  // Maintainer review (PR #1486): `from` was the one unguarded field on this route — the
  // body above is bounded by MAX_MESSAGE_BYTES, but the sender was taken verbatim, and
  // `/api/send` is a public local route whose only well-behaved caller is the CLI. It is
  // stored on the mailbox row and rendered by every attribution surface, and `afx inbox`
  // now sizes its `FROM → TO` column to the widest value it holds — so an unbounded
  // identity is a rendering cost paid by every row, not just its own. Enforced with the
  // SAME predicate the header formatter uses, so the boundary and the renderer cannot
  // disagree about what an identity is. Refused rather than silently dropped or
  // truncated: a message delivered under a quietly-discarded sender is exactly the
  // unattributed frame this PR exists to fix.
  if (from !== undefined && !isSafeSenderId(from)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: 'INVALID_PARAMS',
      message:
        'Invalid "from" field: a sender identity must be 1-128 characters of ' +
        '[A-Za-z0-9._:-] (no whitespace, brackets or newlines).',
    }));
    return;
  }
  // Spec 1658 (M6): both workspace fields as one spelling per directory on Windows
  // (they key the registry and are stored in the mailbox); as given on POSIX.
  let workspace: string | undefined;
  if (typeof body.workspace === 'string') {
    workspace = workspaceKey(body.workspace);
  }
  let fromWorkspace: string | undefined;
  if (typeof body.fromWorkspace === 'string') {
    fromWorkspace = workspaceKey(body.fromWorkspace);
  }
  if (workspace === QUOTA_WATCH_OUTBOX_WORKSPACE || fromWorkspace === QUOTA_WATCH_OUTBOX_WORKSPACE) {
    sendJson(res, 400, { error: 'INVALID_PARAMS', message: 'The outbox scope for Tower notices is reserved.' });
    return;
  }
  const options = typeof body.options === 'object' && body.options !== null
    ? (body.options as Record<string, unknown>)
    : {};
  const raw = options.raw === true;
  const noEnter = options.noEnter === true;
  const interrupt = options.interrupt === true;
  const escape = options.escape === true;
  // Issue #2146: write the ESC or interrupt even into a screen only a person answers.
  const force = options.force === true;

  // Spec 1307 `--delay` (re-homed onto the mailbox): optional deferred delivery.
  // Validated here as well as at the CLI boundary — /api/send is a public route, so an
  // unvalidated value would become a setTimeout that fires instantly (NaN) or never
  // (Infinity). `escape` cannot be combined with a delay: an ESC interrupts the CURRENT
  // turn by design, so deferring it is contradictory — refuse rather than silently drop
  // one of the two (a quietly-dropped delay would look like it worked).
  let deliverAfter: number | undefined;
  if (options.deliverAfter !== undefined && options.deliverAfter !== null) {
    const delayError = validateDelaySeconds(options.deliverAfter);
    if (delayError) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'INVALID_PARAMS', message: delayError }));
      return;
    }
    if (escape) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: 'INVALID_PARAMS',
        message: 'escape cannot be combined with a delay: an ESC keystroke bypasses buffering by design so that it interrupts the CURRENT turn. Send the ESC now, or send a delayed message without escape.',
      }));
      return;
    }
    deliverAfter = options.deliverAfter as number;
  }

  const db = getGlobalDb();
  const senderWorkspace = fromWorkspace ?? workspace ?? UNKNOWN_SENDER_WORKSPACE;
  // Who every frame built below is from. One value, so no path can frame the message as
  // coming from somewhere the others do not.
  const frameSender: FrameSender = { id: from, workspace: senderWorkspace };

  // Issue #1978: a workspace counts as running only once Tower holds a terminal for it, and
  // right after a restart the startup reconcile is still adopting them (usually well under a
  // second). Resolving before it settles would refuse a workspace that is coming back as not
  // running, so the send waits for it, bounded as the dashboard's reads are.
  await whenStartupReconcileSettled();

  // Spec 1940: the address is read once, here, by the one shared parser, and every path
  // below resolves the structured form. Text that is not an address is refused before
  // anything is resolved or stored, with the shape that was expected.
  const parsed = parseTarget(to);
  if (isResolveError(parsed)) {
    sendResolveError(res, parsed);
    return;
  }
  let address: AgentAddress = parsed;
  // Who is asking. `workspace` is where the sender reads addresses from, which is its own
  // workspace; `fromWorkspace` says the same for provenance and stands in when the first
  // is absent.
  const sender: SenderContext = { id: from, workspace: workspace ?? fromWorkspace };

  // Spec 1967: an address that names a Tower goes to the sender, which makes the sending
  // Tower's checks, stores the message and queues it for that peer. One naming this Tower
  // comes back as the local address it is, and is resolved below like any other.
  if (isRemoteAddress(address)) {
    // An interrupt (ESC, `afx interrupt`) acts on a terminal of this machine, as stage 1 left it.
    if (escape) {
      sendJson(res, 400, { error: 'LOCAL_ADDRESS_ONLY', message: localAddressOnlyMessage('An interrupt') });
      return;
    }
    let outcome: PeerSendResult;
    try {
      outcome = await peerSender().send({
        to: address,
        body: message,
        options: { raw, interrupt, noEnter, delay: deliverAfter !== undefined },
        // A sender that is not an agent states no sender, as its frames name none (G7).
        from: peerSenderOf(from !== undefined && !NON_AGENT_SENDERS.has(from) ? from : undefined, sender, senderWorkspace),
      });
    } catch (err) {
      if (!(err instanceof PeerSendHeldOnFaultError)) throw err;
      // Stored and held, but not sent now: an error, whose words say not to send it again.
      sendJson(res, 503, { error: REMOTE_HELD_ON_FAULT_ERROR, message: err.message, mailboxId: err.messageId, peer: err.peer.name });
      return;
    }
    if (outcome.outcome !== 'local') {
      respondToRemoteSend(res, ctx, outcome, address);
      return;
    }
    // This Tower's own name: a local send after all, with a local send's size limit.
    if (bodyLength > MAX_MESSAGE_BYTES) {
      sendJson(res, 400, { error: 'MESSAGE_TOO_LARGE', message: messageTooLargeError(bodyLength) });
      return;
    }
    address = outcome.address;
  }

  // Spec 1313 round 3: a delayed send (`--delay`) is RESOLVED, authorized, formatted, and
  // PERSISTED here at REQUEST time, then deferred — it does NOT require a live session now,
  // so it is handled BEFORE the immediate live/dead/unwritable/escape/interrupt branches
  // below (those would 404/503 a delayed send to a target that has no live PTY yet). Only
  // DELIVERY is deferred, through the same render gate every send uses; the row's `not_before`
  // makes the delay durable across a Tower restart.
  if (deliverAfter !== undefined) {
    handleDelayedSend(res, ctx, db, {
      address, sender, from, message, raw, noEnter, interrupt, deliverAfter, senderWorkspace,
    });
    return;
  }

  // Resolve the target address against LIVE terminals.
  // Spec 755: the sender is passed so architect resolution is sender-affinity-aware
  // when the sender is a builder. Non-builder senders see unchanged behavior.
  const result = resolveTarget(address, sender);

  // --- Resolution failed against live terminals ---
  if (isResolveError(result)) {
    // Spec 1313 dead-session seam: a NOT_FOUND target may still be a KNOWN agent
    // with no live PTY (e.g. registered in global.db while Tower restarts). Hold
    // its mail instead of 404ing. escape/interrupt act on a live session only, so
    // an unresolved target keeps the original error for them.
    if (result.code === 'NOT_FOUND' && !escape && !interrupt) {
      const reg = resolveAgentInRegistry(address, sender);
      if (!isResolveError(reg)) {
        if (reg.kind === 'builder' && refusedAsStoppedImported(res, reg.workspacePath, reg.agent)) return;
        holdAndRespond(
          res,
          ctx,
          {
            workspacePath: reg.workspacePath,
            toAgent: reg.agent,
            body: message,
            formattedMessage: formatMessageForTarget(
              { workspacePath: reg.workspacePath, agent: reg.agent, isArchitect: reg.kind === 'architect' },
              frameSender,
              message,
              raw,
            ),
            fromAgent: from ?? null,
            fromWorkspace: storedSenderWorkspace(sender, senderWorkspace),
            noEnter,
            terminalId: null,
          },
          'no-live-pty',
        );
        return;
      }
      if (reg.code === 'AMBIGUOUS') {
        sendJson(res, 409, { error: 'AMBIGUOUS', message: reg.message });
        return;
      }
      // else: fall through to the original live-resolution error below.
    }
    sendResolveError(res, result);
    return;
  }

  // --- Live target resolved; locate its session ---
  const manager = getTerminalManager();
  const session = manager.getSession(result.terminalId);
  const { toAgent, isArchitectTarget } = liveTargetIdentity(result);
  const recipient: MessageRecipient = { workspacePath: result.workspacePath, agent: toAgent, isArchitect: isArchitectTarget };

  // Dead session: the routing entry resolved but the PTY is gone (exited > 30s).
  // Hold a normal message; escape/interrupt need a live session → original 404.
  if (!session) {
    if (escape || interrupt) {
      sendJson(res, 404, {
        error: 'NOT_FOUND',
        message: `Terminal session ${result.terminalId} not found (agent '${result.agent}' resolved but terminal is gone).`,
      });
      return;
    }
    // The Machine Manager (no workspace) and architects never came by import as builders.
    if (result.workspacePath !== null && !isArchitectTarget && refusedAsStoppedImported(res, result.workspacePath, toAgent)) return;
    holdAndRespond(
      res,
      ctx,
      {
        workspacePath: result.workspacePath,
        toAgent,
        body: message,
        formattedMessage: formatMessageForTarget(recipient, frameSender, message, raw),
        fromAgent: from ?? null,
        fromWorkspace: storedSenderWorkspace(sender, senderWorkspace),
        noEnter,
        terminalId: result.terminalId,
      },
      'no-live-pty',
    );
    return;
  }

  // #1198: a session whose shellper connection died still reports status
  // 'running', but every write is dropped. Hold a normal message (it delivers
  // when the connection recovers); keep the loud 503 for escape/interrupt, which
  // are operator actions that require the live PTY here and now.
  if (!session.writable) {
    if (escape || interrupt) {
      ctx.log('ERROR', `Interrupt/ESC not deliverable: ${from ?? 'unknown'} → ${result.agent} (terminal not writable, shellper connection down)`);
      sendJson(res, 503, {
        error: 'TERMINAL_NOT_WRITABLE',
        message: `Terminal for '${result.agent}' is not accepting input (its process connection is down). Retry shortly; if this persists, check Tower logs.`,
      });
      return;
    }
    holdAndRespond(
      res,
      ctx,
      {
        workspacePath: result.workspacePath,
        toAgent,
        body: message,
        formattedMessage: formatMessageForTarget(recipient, frameSender, message, raw),
        fromAgent: from ?? null,
        fromWorkspace: storedSenderWorkspace(sender, senderWorkspace),
        noEnter,
        terminalId: result.terminalId,
      },
      'no-live-pty',
    );
    return;
  }

  // --- Live, writable session ---

  // Issue #2146: an ESC, or a ^C followed by the message and Enter, written into a screen only a
  // person answers would answer it for them (on the account dialog, Enter and Esc both end the
  // session). Unless the sender forces an ESC, the keys are written under the terminal's lock only
  // when the screen, read inside that same lock, is clear (`submitUnlessRecognisedScreen`): a
  // dialog drawn while they waited stops them too, and a screen that never stays still enough to
  // read is refused rather than taken for clear. Issue #2300: nothing forces an interrupt there.
  const screenAgent = { kind: agentKindOf(result.workspacePath, toAgent), scope: result.workspacePath, name: toAgent };
  const submitKeys = async (
    write: LockedWrite,
    label: string,
  ): Promise<{ refused: RecognisedScreenDetail | 'unread' | null; bypassed: boolean }> => {
    const options = {
      waitCeilingMs: OPERATOR_SUBMIT_WAIT_CEILING_MS,
      onCeilingExpired: (waitedMs: number) => logCeilingExpired(ctx, label, toAgent, result.terminalId, waitedMs),
    };
    if (!(force && escape)) return submitUnlessRecognisedScreen(result.terminalId, session, screenAgent, write, options);
    let bypassed = false;
    await submitToSession(result.terminalId, write, undefined, {
      ...options,
      onCeilingExpired: (waitedMs) => { bypassed = true; options.onCeilingExpired(waitedMs); },
    });
    return { refused: null, bypassed };
  };
  const refuseKeys = (screen: RecognisedScreenDetail | 'unread'): void => {
    ctx.log('WARN', `${escape ? 'Interrupt (ESC)' : 'Interrupt'} refused: ${from ?? 'unknown'} → ${toAgent} shows ${screen}`);
    sendJson(res, 409, { error: DIALOG_SHOWING_ERROR, message: keysRefusedMessage(toAgent, screen, escape ? 'the ESC' : 'the interrupt', !escape) });
  };

  // Spec 1273: `escape` delivers a bare ESC keystroke and returns. Explicit human
  // bypass — no gate, no mailbox row. ESC ends the running turn so already-queued
  // messages process; the trailing Enter (default) is what lets them through, and goes
  // only onto an input box seen after the ESC, forced or not (Issue #2290).
  if (escape) {
    // Awaited: the response must not claim delivery before the ESC has actually been
    // written, nor answer for its Enter before that is decided (Spec 1273 verify).
    // Issue #1365: escape is an operator submission — it blocks behind an in-flight write
    // (including a gated mailbox delivery, which now takes this same lock) so its ESC and
    // Enter can no longer truncate a delivery mid-pace, but only up to the wait ceiling.
    let enter: Promise<boolean> | undefined;
    const escapeWrite = await submitKeys(() => {
      const wroteForMs = writeEscapeToSession(session);
      // Spec 2141 R7.5 (#2128): Claude Code reports no hook for the turn the ESC ends; the interrupt
      // watch reads the end off the screen.
      interruptWritten(result.terminalId);
      // Queued here, not after the await: nothing finds the lock free between the ESC and its Enter.
      if (!noEnter) enter = enterAfterEscape(result.terminalId, session, resolveProfileForSession(session, screenAgent));
      return wroteForMs;
    }, 'ESC');
    if (escapeWrite.refused !== null) {
      refuseKeys(escapeWrite.refused);
      return;
    }
    const escapeDegraded = escapeWrite.bypassed;
    const enterSent = await enter;
    if (enterSent === false) ctx.log('INFO', `Interrupt (ESC) → ${toAgent}: no Enter written (no input box seen after the ESC, or something was typed)`);
    broadcastMessage({
      type: 'message',
      from: { project: path.basename(senderWorkspace), agent: from ?? 'unknown' },
      to: { ...(result.workspacePath === null ? {} : { project: path.basename(result.workspacePath) }), agent: toAgent },
      content: '<ESC>',
      metadata: { raw: true, source: 'api', escape: true },
      timestamp: new Date().toISOString(),
    });
    ctx.log('INFO', `Interrupt (ESC) sent: ${from ?? 'unknown'} → ${toAgent} (terminal ${result.terminalId.slice(0, 8)}...)`);
    sendJson(res, 200, {
      ok: true,
      terminalId: result.terminalId,
      resolvedTo: toAgent,
      deferred: false,
      ...(enterSent === undefined ? {} : { enterSent }),
      ...(escapeDegraded ? { degraded: true, degradedReason: DEGRADED_SUBMIT_REASON } : {}),
    });
    return;
  }

  const formattedMessage = formatMessageForTarget(recipient, frameSender, message, raw);

  // NB: `--delay` (deliverAfter) is handled earlier by handleDelayedSend, before this
  // immediate-path block — a delayed send is resolved + persisted at request time and does
  // not fall through here.

  // Every send is a row, made before anything of it is delivered.
  const enqueueRow = (): DbMailbox =>
    enqueueMailbox(db, {
      workspacePath: result.workspacePath,
      toAgent,
      body: message,
      formattedMessage,
      fromAgent: from ?? null,
      fromWorkspace: storedSenderWorkspace(sender, senderWorkspace),
      noEnter,
      terminalId: result.terminalId,
    });

  // Spec 1313: `interrupt` is the explicit human bypass: it waits for no idle prompt. It does look
  // where it writes (Issue #2300): Ctrl+C goes only where Tower sees an input box, Esc only where it
  // sees an ask's dialog the agent has reported, which the Esc declines; the message only onto an input box seen after it. With
  // neither in sight beforehand nothing is sent, and the sender is told why. When only the message could not
  // follow, it goes on below as an ordinary one. `force` is for an app Tower has no profile to read,
  // and there alone: write without looking.
  let interruptedRow = null as DbMailbox | null; // set in the step that writes the first key
  let interruptNote: string | null = null;
  if (interrupt) {
    // ONE critical section under the Spec 1273 per-terminal submission lock: no other submission's
    // keys land between the first key and the message's Enter. The gated delivery takes the same lock
    // (Issue #1365), so the row can be `held` from that key on: no delivery writes it while this
    // holds the lock, and it is marked `delivered` there once all of it has been written, as the
    // gated path marks its own.
    let outcome = null as InterruptOutcome | null;
    const interruptWrite = await submitKeys(async (bytesGo) => {
      outcome = await writeInterrupt(session, resolveProfileForSession(session, screenAgent), {
        firstKey: (key) => {
          interruptedRow = enqueueRow();
          if (!session.write(INTERRUPT_KEY_BYTES[key])) return false;
          bytesGo();
          // Spec 2141 R7.5 (#2128): Claude Code reports no hook for the turn the key ends.
          interruptWritten(result.terminalId);
          return true;
        },
        askReported: () => askReported(result.terminalId),
        message: formattedMessage,
        noEnter,
        withoutLooking: force,
      });
      if (outcome.status === 'written' && interruptedRow !== null) markMailboxDelivered(db, interruptedRow.id);
      return 0;
    }, 'interrupt');
    if (interruptWrite.refused !== null) {
      refuseKeys(interruptWrite.refused);
      return;
    }
    if (outcome === null) throw new Error(`interrupt to ${toAgent}: its locked write did not run`);
    if (outcome.status === 'refused') {
      const { saw } = outcome;
      if (saw !== 'no-box' && saw !== 'no-profile') {
        refuseKeys(isRecognisedScreen(saw) ? saw : 'unread');
        return;
      }
      ctx.log('INFO', `Interrupt refused: ${from ?? 'unknown'} → ${toAgent}: Tower reads no input box there (${saw})`);
      sendJson(res, 409, { error: NO_INPUT_BOX_ERROR, message: interruptRefusedNote(toAgent, saw) });
      return;
    }
    if (interruptedRow === null) throw new Error(`interrupt to ${toAgent}: its first key was written without its row`);
    if (outcome.status === 'written') {
      broadcastMessage({
        type: 'message',
        from: { project: path.basename(senderWorkspace), agent: from ?? 'unknown' },
        to: { ...(result.workspacePath === null ? {} : { project: path.basename(result.workspacePath) }), agent: toAgent },
        content: message,
        metadata: { raw, source: 'api' },
        timestamp: new Date().toISOString(),
      });
      // A backstop pass during the write may have shown the row as held.
      ctx.broadcastNotification({ type: 'overview-changed', title: 'Held messages changed', body: 'delivered', workspace: result.workspacePath ?? undefined });
      ctx.log('INFO', `Message delivered (interrupt): ${from ?? 'unknown'} → ${toAgent} (terminal ${result.terminalId.slice(0, 8)}...)`);
      sendJson(res, 200, {
        ok: true,
        terminalId: result.terminalId,
        resolvedTo: toAgent,
        deferred: false,
        delivered: true,
        held: false,
        mailboxId: interruptedRow.id,
        reason: null,
        detail: null,
        bodyLength,
        // It gave up waiting for a delivery and wrote unserialized (Issue #1365), so the two may have
        // interleaved: the sender is told, not only the Tower log (codex review of PR #1492).
        // Additive and present only when it happened, so older clients are unaffected.
        ...(interruptWrite.bypassed ? { degraded: true, degradedReason: DEGRADED_SUBMIT_REASON } : {}),
      });
      return;
    }
    ctx.log('INFO', `Interrupt → ${toAgent}: the message was not written after the ${outcome.key === 'esc' ? 'ESC' : '^C'} (${outcome.saw}); it goes on as an ordinary one`);
    interruptNote = notWrittenNote(toAgent, outcome.key, outcome.saw);
  }

  // Spec 1313 normal path: PERSIST first (survives a crash), then attempt gated
  // delivery through the single serialized path. The response reports the row's
  // real first outcome — a clean, render-verified empty prompt delivers now;
  // anything else (busy/menu/wrapper/no-profile) stays held for the backstop.
  const row = interruptedRow ?? enqueueRow();
  // Deliver to the session THIS request already resolved rather than re-resolving
  // by agent: the base resolver would repeat the routing-map lookup (redundant) and
  // could target a different terminal if the map changed mid-request. The backstop
  // drainer, which only has the agent, still uses the base resolver.
  const basePorts = makeDeliveryPorts(ctx.log);
  const ports: DeliveryPorts = {
    ...basePorts,
    getSessionForAgent: (ws, agent) =>
      ws === result.workspacePath && agent === toAgent ? session : basePorts.getSessionForAgent(ws, agent),
  };
  // Issue #1584: keep the outcome — it carries whether the delivered message's header was
  // actually seen on the receiving terminal, which is the only thing the sender can act on now
  // that an unconfirmed delivery is recorded rather than re-written.
  let outcome: DeliveryOutcome | null = null;
  try {
    outcome = await deliverAgentMailSerialized(ports, db, result.workspacePath, toAgent);
  } catch (err) {
    // A gate/write error leaves the row HELD (markDelivered only runs on a
    // completed write); the backstop drainer will retry. Report held, not a 500.
    ctx.log('ERROR', `Delivery attempt errored for ${toAgent} (row ${row.id.slice(0, 8)}... stays held): ${(err as Error).message}`);
  }
  // Issue #1473: this pass ran OUTSIDE the drainer, so hand it the outcome — otherwise a hold
  // on recent terminal input arms no re-drain here, and the send an operator is watching falls
  // through to the quiescence trigger or the backstop instead of clearing after one settle.
  // That is exactly the latency the re-drain exists to remove, in the case where somebody is
  // waiting for it. A no-op for every other outcome.
  if (outcome) getMailboxDrainer().noteOutcome(result.workspacePath, toAgent, outcome);
  const stored = getMailboxById(db, row.id);
  if (stored?.status === 'delivered') {
    ctx.log('INFO', `Message delivered: ${from ?? 'unknown'} → ${toAgent} (terminal ${result.terminalId.slice(0, 8)}...)`);
    sendJson(res, 200, {
      ok: true,
      terminalId: result.terminalId,
      resolvedTo: toAgent,
      deferred: false,
      delivered: true,
      held: false,
      mailboxId: row.id,
      reason: null,
      bodyLength,
      // Additive (Issue #1584). `false` means the bytes were written and accepted but the header
      // never appeared on the terminal — delivered, flagged, and NOT re-written. Reported only
      // when THIS row is the one our own pass delivered: a pass picks the agent's OLDEST held
      // row, so without the id check a concurrent drainer delivery of this row could be
      // reported with another message's verification. Absent (verification skipped, or someone
      // else's pass delivered it) reads exactly as it did before this field existed.
      ...(outcome?.delivered.includes(row.id) && outcome.verified !== undefined
        ? { verified: outcome.verified }
        : {}),
      // Issue #1473. `verified` alone was not enough for the SENDER — the case that motivated
      // it is a human's Enter submitting our half-written body, where the header landed, so
      // `verified` is `true` (or absent) and this human read a plain "Message delivered". The
      // cause says which flag it is: `input-raced` (may be truncated or submitted early),
      // `no-echo` (header never appeared) or `not-submitted` (on the line, not seen to leave it
      // after the Enter: Issue #2427). Same id guard as `verified` — reported only when
      // THIS pass is the one that delivered THIS row.
      ...(outcome?.delivered.includes(row.id) && outcome.unverifiedCause !== undefined
        ? { unverifiedCause: outcome.unverifiedCause }
        : {}),
    });
    return;
  }
  const reason: MailboxReason = stored?.reason ?? 'busy';
  // Issue #1482: read the detail back off the row the delivery pass just refreshed, rather
  // than re-deriving it — the row is the record every other surface reads, so the sender's
  // response and `afx inbox` can never disagree about the same hold.
  const detail = stored?.detail ?? null;
  ctx.log(
    'INFO',
    `Message held (${formatVerdict(reason, detail)}): ${from ?? 'unknown'} → ${toAgent} (message id ${row.id.slice(0, 8)}...)`,
  );
  // The message stayed held → a new held row is in the set; refresh the indicator
  // count (Spec 1313, Phase 7). The delivered branch above needs no fire — the
  // delivery path's onHeldStateChange already broadcast when the row left the set.
  ctx.broadcastNotification({ type: 'overview-changed', title: 'Held messages changed', body: `held ${reason}`, workspace: result.workspacePath ?? undefined });
  sendJson(res, 200, {
    ok: true,
    terminalId: result.terminalId,
    resolvedTo: toAgent,
    deferred: true,
    delivered: false,
    held: true,
    reason,
    detail,
    mailboxId: row.id,
    bodyLength,
    ...(interruptNote === null ? {} : { interruptNote }),
    ...recipientNoteFor(result.workspacePath),
    // Issue #2214: no input box on the recipient's screen for a while, beside the verdict that says so;
    // Issue #1897: and whether its session process is older than the lost-output fix (the sender reads it first).
    ...(stored ? heldScreenFactsOf(stored) : {}),
  });
}

/**
 * GET /api/inbox — list held (undelivered) mailbox rows for a workspace. Backs the
 * workspace-scoped `afx inbox` (Spec 1313 decision 8): `?workspace=<path>` selects the
 * workspace (the CLI passes the current one by default); the path is normalized to the
 * same realpath form the enqueue path stores, so a raw workspace root still matches its
 * held rows. Omitting `?workspace=` lists every workspace — an API-level convenience the
 * CLI never triggers, kept for direct callers. Metadata-only projection (Spec 1313
 * redaction rule): id, addresses, why-held reason, escalation flag, and enqueue time —
 * the message BODY is deliberately never surfaced here (it travels only over the live
 * terminal stream on delivery). `escalated` is normalized from SQLite's 0/1 to a bool.
 *
 * Issue 1450: `workspaceOverride` lets the workspace-scoped route
 * (`/workspace/<base64>/api/inbox`, which backs the dashboard's held-mail popover) pass the
 * workspace resolved from the URL prefix, exactly as `handleOverview` / `handleAnalytics` do.
 * The override arrives already normalized by the prefix decoder, so `normalizeWorkspacePath`
 * re-running on it is a safe no-op.
 *
 * Two separate widening hazards are closed here, because a scoped caller must never receive
 * another workspace's held mail:
 *   - `??` (not `||`) means `?workspace=` can never take effect once an override was passed.
 *   - An EMPTY override does not fall through to the unscoped all-workspaces listing; it
 *     scopes to a path that matches nothing. Today the dispatcher 400s a missing prefix so
 *     this is unreachable, but "unreachable" is a property of the caller, not of this
 *     function, and the safe failure for a scoped call is zero rows, never every row.
 * The all-workspaces listing therefore remains reachable only when NO override was passed —
 * the Tower-level route without `?workspace=`, the direct-caller convenience the CLI never uses.
 *
 * NOTE: this lists ALL held rows, including pre-due `--delay` rows, while the badge count
 * (`heldSummaryForWorkspace`) excludes them — see the `HeldMessage` type for why the two
 * legitimately disagree.
 */
// Exported as a narrow test seam (Issue 1450): the empty-override branch below cannot be
// reached through `handleRequest` — the workspace dispatcher rejects a missing or non-absolute
// prefix with a 400 before this runs — so the only way to pin that guard's behaviour is to call
// the handler directly. Production callers go through the two route tables, not this export.
export function handleInboxList(res: http.ServerResponse, url: URL, workspaceOverride?: string): void {
  const scoped = workspaceOverride !== undefined;
  const rawWorkspace = workspaceOverride ?? url.searchParams.get('workspace');
  // Spec 2041: `?scope=machine` lists the machine-scope mail, the Machine Manager's, which no
  // workspace holds; `afx inbox` asks for it from the Machine Manager's terminal. Only on the
  // Tower-level route, never beside a workspace: a scoped call keeps to its workspace.
  const machineScope = !scoped && url.searchParams.get('scope') === 'machine';
  if (machineScope && rawWorkspace) {
    sendJson(res, 400, { error: 'INVALID_PARAMS', message: 'Give either ?scope=machine or ?workspace=, not both.' });
    return;
  }
  // Normalize to the stored realpath key (mailbox workspace_path is normalized at
  // enqueue — tower-routes handleSend / holdAndRespond — matching overview.ts). Without
  // this a symlinked workspace root would miss its own held rows.
  // `scoped ? '' : undefined` on the empty branch: '' matches no workspace_path, so a scoped
  // call with a blank override returns nothing rather than widening to every workspace.
  const workspace: MailScope | undefined = machineScope
    ? null
    : rawWorkspace
      ? normalizeWorkspacePath(rawWorkspace)
      : (scoped ? '' : undefined);
  const rows = listHeldMailbox(getGlobalDb(), workspace);
  // Issue #2214: whether each recipient's screen has shown no input box for a while, read once per agent.
  const screens = new Map<string, boolean>();
  const noInputBoxOnce = (scope: MailScope, toAgent: string): boolean => {
    const key = agentKey(scope, toAgent);
    let missing = screens.get(key);
    if (missing === undefined) {
      missing = noInputBoxFor(scope, toAgent);
      screens.set(key, missing);
    }
    return missing;
  };
  // Annotated, not inferred: `HeldMessage` is the shared contract this route owes its
  // clients, so a projection that drifts from it (a dropped field, or a `body` slipping in)
  // fails the server build rather than only surprising the dashboard at runtime.
  const projected: HeldMessage[] = rows.map((r) => ({
    id: r.id,
    workspacePath: r.workspace_path,
    toAgent: r.to_agent,
    fromAgent: r.from_agent,
    // Spec 1967: a row held for release reports `held-for-release`, not its own reason.
    reason: reportedMailboxReason(r),
    // Issue #1482: the gate verdict behind a `busy` hold, so `afx inbox` and the dashboard
    // popover can distinguish an occupied composer from one the classifier could not read.
    // Spec 1967: none while held for release, which is never paired with a gate detail.
    detail: reportedMailboxDetail(r),
    escalated: r.escalated === 1,
    createdAt: r.created_at,
    // Spec 1313 round 3: due time of a pre-due delayed (`--delay`) row; null = deliver-ASAP.
    // The CLI renders "in Ns" for a row whose notBefore is still in the future.
    notBefore: r.not_before,
    // Spec 1967: mail from another Tower names its sender as its header does.
    ...remoteSenderOf(r),
    ...heldScreenFactsOf(r, noInputBoxOnce),
  }));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(projected));
}

/**
 * Issue #2214: `{ noInputBox: true }` for a held row whose recipient's screen has shown no input box
 * for a while (`noInputBoxFor`), else nothing: added only beside a verdict that says so
 * (`no-composer-marker`, `no-region-end`), and never for a row that has left `held`.
 */
function noInputBoxOf(row: DbMailbox, noInputBox: (scope: MailScope, toAgent: string) => boolean = noInputBoxFor): { noInputBox?: true } {
  if (row.status !== 'held' || reportedMailboxReason(row) !== 'busy' || !isUnverifiedScreen(reportedMailboxDetail(row))) return {};
  return noInputBox(row.workspace_path, row.to_agent) ? { noInputBox: true } : {};
}

/**
 * {@link noInputBoxOf}, and with it (Issue #1897) `predatesOutputFix: true` when the recipient's
 * session process is older than Issue #2234's fix (`predatesOutputFixFor`): only beside
 * `noInputBox`, whose words it replaces, so a hold that has not lasted is never worded as stuck.
 */
function heldScreenFactsOf(
  row: DbMailbox,
  noInputBox: (scope: MailScope, toAgent: string) => boolean = noInputBoxFor,
): { noInputBox?: true; predatesOutputFix?: true } {
  const missing = noInputBoxOf(row, noInputBox);
  if (missing.noInputBox !== true) return missing;
  return predatesOutputFixFor(row.workspace_path, row.to_agent, reportedMailboxDetail(row))
    ? { ...missing, predatesOutputFix: true }
    : missing;
}

/**
 * Spec 1967: who sent a remote mailbox row, as the message's header names it, and the sending
 * Tower's owner; both `null` for local mail. A stored sender or owner that does not fit the
 * rules the statement was verified by throws (`readRemoteSender`, `readRemoteOwnerEmail`),
 * rather than be shown unchecked.
 */
function remoteSenderOf(row: DbMailbox): { remoteSender: string | null; remoteOwnerEmail: string | null } {
  const remote = readRemoteSender(row);
  return {
    remoteSender: remote === null ? null : remoteSenderText({ towerSlug: remote.towerSlug, sender: remote.address }),
    remoteOwnerEmail: remote === null ? null : readRemoteOwnerEmail(row),
  };
}

/** The dismiss request's body carries at most the caller's identity (Issue #2199). */
const INBOX_DISMISS_MAX_BODY_BYTES = 4 * 1024;

/**
 * Who asked for a dismissal, for Tower's log line (Issue #2199): the `from` and `workspace` the
 * request names, which `afx inbox dismiss` resolves as `afx send` does, read as the send route
 * reads them (`isSafeSenderId`; a workspace string, keyed by `workspaceKey`). The caller is named
 * with its workspace, as the log names a workspace (its directory name), since one agent name
 * (`architect:main`, a builder id) recurs across the workspaces of one Tower. The Machine Manager
 * belongs to no workspace and is named alone. `unknown` when the request names no caller; a body
 * that is not JSON, or an identity or workspace that fails its check, is logged with why and never
 * copied into the log, and the dismissal goes ahead. An oversized body is refused before anything
 * is dismissed, as every body reader here refuses one: rethrown for `handleRequest` to drain and
 * answer (#2161).
 */
async function dismissCaller(req: http.IncomingMessage): Promise<string> {
  let body: unknown;
  try {
    body = await parseJsonBody(req, INBOX_DISMISS_MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
    return 'unknown (the request body could not be read)';
  }
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const { from, workspace } = fields;
  if (from === undefined) return 'unknown';
  if (typeof from !== 'string' || !isSafeSenderId(from)) return 'unknown (the request named an invalid identity)';
  if (workspace === undefined) return from === MACHINE_MANAGER_ADDRESS ? from : `${from} (no workspace given)`;
  // A control character would let a workspace forge log lines; refused, never copied.
  if (typeof workspace !== 'string' || workspace === '' || /[\u0000-\u001f\u007f]/.test(workspace)) {
    return `${from} @ unknown (the request named an invalid workspace)`;
  }
  return `${from} @ ${scopeLabel(workspaceKey(workspace))}`;
}

/**
 * POST /api/inbox/:id/dismiss — mark a held row `dismissed` (operator-cleared via
 * `afx inbox dismiss`). Soft transition: the row is marked, not deleted, and NEVER
 * delivered. The dispatch matches this path for ANY method, so the method is guarded
 * here: a non-POST request (e.g. GET) must not mutate state → 405. 404 when the id names
 * no currently-held row (already terminal or unknown), so the CLI reports a clean error.
 * On success, fires `overview-changed` so the held-count indicator drops immediately.
 * Authorized at the workspace-human trust level — any local operator may dismiss any held
 * row (Spec 1313 decision 8); no ownership check.
 */
async function handleInboxDismiss(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
  match: RegExpMatchArray,
): Promise<void> {
  // Dismissal mutates state — only POST may reach it. The path match in the dispatch is
  // method-agnostic, so without this guard a GET (or any method) to this URL would dismiss
  // mail. Matches the method-guard convention used by the cron action routes.
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  const id = decodeURIComponent(match[1]);
  const caller = await dismissCaller(req);
  const db = getGlobalDb();
  const dismissing = getMailboxById(db, id);
  if (dismissMailbox(db, id)) {
    ctx.broadcastNotification({
      type: 'overview-changed', title: 'Held messages changed', body: 'dismissed', workspace: dismissing?.workspace_path ?? undefined,
    });
    const recipient = dismissing === null
      ? 'unknown'
      : `${dismissing.to_agent}${dismissing.workspace_path === null ? '' : ` @ ${path.basename(dismissing.workspace_path)}`}`;
    ctx.log('INFO', `Inbox: dismissed held message ${id.slice(0, 8)}... to ${recipient}, by ${caller}`);
    sendJson(res, 200, { ok: true, kind: 'mailbox' } satisfies InboxDismissResponse);
    return;
  }
  // Spec 1967: an id that names no mailbox row may be a message waiting here for a peer. Its
  // outbox dismisses it, so the peer's queue sees it at once and a waiting sender is told.
  if (getMailboxById(db, id) === null) {
    const outcome = peerOutbox().dismiss(id);
    if (outcome.result !== 'not-held') {
      const peer = peerNamer(db)(outcome.row.peerTowerId);
      if (outcome.result === 'in-flight') {
        sendJson(res, 409, {
          error: 'IN_FLIGHT',
          message: `Message '${id}' is being sent to ${peer ?? 'its peer'} now, and the answer decides it. Look again with: afx inbox`,
        });
        return;
      }
      ctx.broadcastNotification({ type: 'overview-changed', title: 'Held messages changed', body: 'dismissed' });
      ctx.log('INFO', `Inbox: dismissed message ${id.slice(0, 8)}... waiting for a peer; it is not sent`);
      sendJson(res, 200, { ok: true, kind: 'outbox', peer } satisfies InboxDismissResponse);
      return;
    }
  }
  sendJson(res, 404, { error: 'NOT_FOUND', message: `No held message with id '${id}'` });
}

/** The longest body `POST /api/inbox/:id/release` reads: it carries one flag. */
const INBOX_RELEASE_MAX_BODY_BYTES = 4 * 1024;

/**
 * POST /api/inbox/:id/release — a human releases remote mail held for release (Spec 1967,
 * `afx inbox release`). The row becomes ordinary held mail and is delivered through the gate:
 * a drain is scheduled for its agent at once. A release is the owner's decision about that
 * message, so neither the switch nor a grant takes it back afterwards (`released_at`).
 *
 * It widens who may put text into an agent's prompt, so it takes `humanApproved: true`, which
 * the CLI sends only for `--a-human-explicitly-approved-this` (Decision 9), and it is refused
 * through Codev Cloud's tunnel: it is an act of the owner at this machine, as a grant is.
 */
async function handleInboxRelease(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
  match: RegExpMatchArray,
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  const id = decodeURIComponent(match[1]);
  if (isOverTunnel(req)) {
    sendJson(res, 403, { error: 'NOT_OVER_TUNNEL', message: notOverTunnelMessage('Releasing a message') });
    return;
  }
  let body: unknown;
  try {
    body = await parseJsonBody(req, INBOX_RELEASE_MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
    sendJson(res, 400, { error: 'INVALID_PARAMS', message: `Request body refused (${(err as Error).message}).` });
    return;
  }
  if (typeof body !== 'object' || body === null || (body as Record<string, unknown>).humanApproved !== true) {
    sendJson(res, 403, {
      error: 'HUMAN_APPROVAL_REQUIRED',
      message: `Releasing a message is a human's decision. A human runs: afx inbox release ${id} ${HUMAN_APPROVAL_FLAG}`,
    });
    return;
  }
  const db = getGlobalDb();
  // Only remote mail is held for release; it may be machine scope, mail from another Tower to the
  // Machine Manager (Issue #2105), drained in its scope as any of its mail is.
  if (!releaseMailbox(db, id)) {
    sendJson(res, 404, { error: 'NOT_FOUND', message: `No message held for release with id '${id}'` });
    return;
  }
  const row = getMailboxById(db, id)!;
  ctx.broadcastNotification({ type: 'overview-changed', title: 'Held messages changed', body: 'released', workspace: row.workspace_path ?? undefined });
  ctx.log('INFO', `Inbox: released message ${id.slice(0, 8)}... for ${row.to_agent}; it is delivered through the gate`);
  void getMailboxDrainer().scheduleDrain(row.workspace_path, row.to_agent);
  sendJson(res, 200, { id, workspacePath: row.workspace_path, toAgent: row.to_agent } satisfies InboxReleaseResponse);
}

/**
 * GET /api/inbox/:id — return a single mailbox row INCLUDING its body. Backs
 * `afx inbox show <id>` (Spec 1313 §178: `afx inbox` is a UI surface that legitimately
 * displays message bodies over the local Tower connection — the redaction rule applies to
 * logs/diagnostics/telemetry only, never this view). Mirrors dismiss's addressing model:
 * by unique id at the workspace-human trust level, no per-recipient/workspace ownership
 * check (decision 8). GET-only (the path match in the dispatch is method-agnostic, so a
 * non-GET is rejected here); 404 when the id names no row. The body is returned to the
 * caller but never logged.
 */
function handleInboxShow(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  match: RegExpMatchArray,
): void {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  const id = decodeURIComponent(match[1]);
  const db = getGlobalDb();
  const row = getMailboxById(db, id);
  if (!row) {
    // Spec 1967: a message for another Tower, in any state, as `afx send` named it.
    const forPeer = getOutbox(db, id);
    if (forPeer !== null) {
      const outbox = peerOutbox();
      sendJson(res, 200, {
        kind: 'outbox',
        ...outboxMessageView(db, forPeer, outbox),
        paused: forPeer.state === 'held' ? outbox.pausedBecause() : null,
        body: outboxMessageBody(forPeer),
      });
      return;
    }
    sendJson(res, 404, { error: 'NOT_FOUND', message: `No message with id '${id}'` });
    return;
  }
  sendJson(res, 200, {
    kind: 'mailbox',
    id: row.id,
    workspacePath: row.workspace_path,
    toAgent: row.to_agent,
    fromAgent: row.from_agent,
    fromWorkspace: row.from_workspace,
    status: row.status,
    reason: reportedMailboxReason(row),  // Spec 1967: `held-for-release` while held for release
    detail: reportedMailboxDetail(row),  // Issue #1482: the gate verdict behind a `busy` hold; none while held for release
    escalated: row.escalated === 1,
    body: row.body,
    createdAt: row.created_at,
    notBefore: row.not_before,
    resolvedAt: row.resolved_at,
    // Spec 1967: for mail from another Tower, its sender's full address and its owner, and when a human released it.
    ...remoteSenderOf(row),
    releasedAt: row.released_at,
    ...heldScreenFactsOf(row),
  });
}

async function handleBrowse(res: http.ServerResponse, url: URL): Promise<void> {
  const inputPath = url.searchParams.get('path') || '';

  try {
    const suggestions = await getDirectorySuggestions(inputPath);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ suggestions }));
  } catch (err) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ suggestions: [], error: (err as Error).message }));
  }
}

async function handleCreateWorkspace(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
): Promise<void> {
  const body = await parseJsonBody(req);
  const parentPath = body.parent as string;
  const workspaceName = body.name as string;

  if (!parentPath || !workspaceName) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Missing parent or name' }));
    return;
  }

  // Validate workspace name
  if (!/^[a-zA-Z0-9_-]+$/.test(workspaceName)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Invalid workspace name' }));
    return;
  }

  const expandedParent = expandHomePath(parentPath);

  // Validate parent exists
  if (!fs.existsSync(expandedParent)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: `Parent directory does not exist: ${parentPath}` }));
    return;
  }

  const workspacePath = path.join(expandedParent, workspaceName);

  // Check if workspace already exists
  if (fs.existsSync(workspacePath)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: `Directory already exists: ${workspacePath}` }));
    return;
  }

  try {
    // Run codev init (it creates the directory)
    await execAsync(`codev init --yes "${workspaceName}"`, {
      cwd: expandedParent,
      timeout: 60000,
      windowsHide: true,
    });

    // Launch the instance
    const launchResult = await launchInstance(workspacePath);
    if (!launchResult.success) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: launchResult.error }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, workspacePath }));
  } catch (err) {
    // Clean up on failure
    try {
      if (fs.existsSync(workspacePath)) {
        fs.rmSync(workspacePath, { recursive: true });
      }
    } catch {
      // Ignore cleanup errors
    }
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: `Failed to create workspace: ${(err as Error).message}` }));
  }
}

async function handleLaunchInstance(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const body = await parseJsonBody(req);
  let workspacePath = body.workspacePath as string;

  if (!workspacePath) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Missing workspacePath' }));
    return;
  }

  workspacePath = expandHomePath(workspacePath);

  // Reject relative paths — tower daemon CWD is unpredictable
  if (!path.isAbsolute(workspacePath)) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: false,
      error: `Relative paths are not supported. Use an absolute path (e.g., /Users/.../workspace or ~/Development/workspace).`,
    }));
    return;
  }

  // Normalize path (resolve .. segments, trailing slashes)
  workspacePath = path.resolve(workspacePath);

  const result = await launchInstance(workspacePath);
  res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(result));
}

async function handleStopInstance(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const body = await parseJsonBody(req);
  const targetPath = body.workspacePath as string;

  if (!targetPath) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Missing workspacePath' }));
    return;
  }

  const result = await stopInstance(targetPath);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(result));
}

function handleDashboard(res: http.ServerResponse, ctx: RouteContext): void {
  if (!ctx.templatePath) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Template not found. Make sure tower.html exists in agent-farm/templates/');
    return;
  }

  try {
    const template = fs.readFileSync(ctx.templatePath, 'utf-8');
    sendKeyInjectedHtml(res, withPaneVersions(template, ctx));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Error loading template: ' + (err as Error).message);
  }
}

/**
 * Same-origin key injection (advisory GHSA-xvjp-7748-v88v Layer 4). Writes the
 * shared local key into an HTML shell Tower serves (tower.html or the React SPA
 * index.html) so the page can authenticate its own API/WebSocket calls, without
 * embedding a readable secret in the shipped template. The key is hex, so
 * JSON.stringify yields a safe `<script>`-embeddable literal.
 *
 * tower.html carries an explicit placeholder; the built SPA index.html does not,
 * so the script is inserted before `</head>` there — ahead of the deferred SPA
 * module, so `window.__CODEV_TOWER_KEY__` is set before the app's first request.
 *
 * Issue #2375: the build the shell is served from goes in the same way
 * (`window.__CODEV_BUILD__`), for the page to compare with the build each
 * `connected` frame names. Hex as well; absent for a build with no stamp.
 */
function injectWebKey(html: string): string {
  const key = getExpectedKey();
  // Only embed a well-formed hex key. `ensureLocalKey` always produces 64 hex
  // chars; validating before embedding means a hand-edited or third-party-written
  // key file containing e.g. `</script>` can never become stored XSS in a shell.
  // A malformed key yields no key script (clients then fail closed with 401).
  const keyScript = key && /^[0-9a-f]{64}$/.test(key)
    ? `<script>window.__CODEV_TOWER_KEY__ = ${JSON.stringify(key)};</script>`
    : '';
  const build = buildId(runningBuild);
  const buildScript = build !== null ? `<script>window.__CODEV_BUILD__ = ${JSON.stringify(build)};</script>` : '';
  const injection = keyScript + buildScript;
  if (html.includes('<!-- CODEV_TOWER_KEY_INJECTION -->')) {
    return html.replace('<!-- CODEV_TOWER_KEY_INJECTION -->', injection);
  }
  if (injection && html.includes('</head>')) {
    return html.replace('</head>', `${injection}</head>`);
  }
  return html;
}

/**
 * Send a key-injected HTML shell. Strips the CORS `Access-Control-Allow-Origin`
 * header set by the front door: this response body carries the key, and the
 * shell is only ever loaded by a same-origin navigation, so it must never be
 * readable by a cross-origin `fetch` (advisory GHSA-xvjp-7748-v88v). Same-origin
 * reads are unaffected; the key check still guards the actual API routes.
 */
function sendKeyInjectedHtml(res: http.ServerResponse, template: string): void {
  res.removeHeader('Access-Control-Allow-Origin');
  res.removeHeader('Vary');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(injectWebKey(template));
}

/**
 * Serve the React dashboard's index.html with the key injected (SPA shell + SPA
 * client-side-routing fallback). Returns false if the file cannot be read.
 */
function serveDashboardIndex(dashboardPath: string, res: http.ServerResponse): boolean {
  try {
    const html = fs.readFileSync(path.join(dashboardPath, 'index.html'), 'utf-8');
    sendKeyInjectedHtml(res, html);
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// Workspace-scoped route handler
// ============================================================================

/**
 * `POST /api/paste-image`, under a workspace's base and at the root (Issue #2395: Tower's own page, where
 * the Machine Manager's conversation and terminal, machine shells and the Attention view upload). One
 * handler, so both answer alike: only what `ATTACHMENT_TYPES` lists, by Tower's own check (Issue #2460),
 * at most `PASTE_IMAGE_MAX_BYTES`, kept owner-only in Tower's own state folder for a day (Spec 2337 R1);
 * the path is the answer. `?name=` is the file's own name, which a text file needs and a document is kept
 * under, made safe. Nothing about it is a workspace's.
 */
function handlePasteImageUpload(req: http.IncomingMessage, res: http.ServerResponse, log: RouteContext['log'], url: URL): void {
  const name = url.searchParams.get('name');
  // One limit for Tower, the SDK and the page, which refuse an over-limit image before sending (#2161).
  const MAX_IMAGE_SIZE = PASTE_IMAGE_MAX_BYTES;
  let size = 0;
  const chunks: Buffer[] = [];
  let aborted = false;

  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_IMAGE_SIZE) {
      aborted = true;
      refuseOversizedBody(req, res, { error: `File too large (max ${PASTE_IMAGE_MAX_MB} MB)` });
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    try {
      const written = writePasteImage(Buffer.concat(chunks), undefined, undefined, name);
      if (!written.ok) {
        if (written.status === 500) log('ERROR', `paste-image: ${written.error}`);
        res.writeHead(written.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: written.error }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ path: written.path }));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: (err as Error).message }));
      }
    }
  });

  req.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
}

/** The decisions routes under a workspace's base, by method and path, and what each asks for. */
const DECISIONS_ROUTES: Readonly<Record<string, DecisionsRouteKind | undefined>> = {
  'GET decisions': 'read',
  'GET decisions/image': 'read',
  'GET decisions/thread': 'read',
  'GET decisions/history': 'read',
  'POST decisions/rule': 'rule',
  'POST decisions/ask': 'ask',
  'POST decisions/answer': 'answer',
  'GET decisions/requests': 'read',
  'POST decisions/requests': 'request',
  'POST decisions/requests/done': 'done',
  'POST decisions/requests/track': 'track',
  'POST decisions/ice': 'ice',
  'POST decisions/unice': 'unice',
  'POST decisions/followups': 'follow',
  'POST decisions/followups/done': 'follow-done',
};

async function handleWorkspaceRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
  url: URL,
): Promise<void> {
  const pathParts = url.pathname.split('/');
  // ['', 'workspace', base64urlPath, ...rest]
  const encodedPath = pathParts[2];
  const subPath = pathParts.slice(3).join('/');

  if (!encodedPath) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing workspace path' }));
    return;
  }

  // Decode Base64URL (RFC 4648)
  let workspacePath: string;
  try {
    workspacePath = decodeWorkspacePath(encodedPath);
    // Support both POSIX (/) and Windows (C:\) paths
    if (!workspacePath || (!workspacePath.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(workspacePath))) {
      throw new Error('Invalid workspace path');
    }
    // Normalize to resolve symlinks (e.g. /var/folders → /private/var/folders on macOS)
    workspacePath = normalizeWorkspacePath(workspacePath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid workspace path encoding' }));
    return;
  }

  // Phase 4 (Spec 0090): Tower handles everything directly
  const isApiCall = subPath.startsWith('api/') || subPath === 'api';
  const isWsPath = subPath.startsWith('ws/') || subPath === 'ws';

  // Tunnel endpoints are tower-level, not workspace-scoped, but the React
  // dashboard uses relative paths (./api/tunnel/...) which resolve to
  // /workspace/<encoded>/api/tunnel/... in workspace context. Handle here by
  // extracting the tunnel sub-path and dispatching to handleTunnelEndpoint().
  if (subPath.startsWith('api/tunnel/')) {
    const tunnelSub = subPath.slice('api/tunnel/'.length); // e.g. "status", "connect", "disconnect"
    await handleTunnelEndpoint(req, res, tunnelSub);
    return;
  }

  // GET /file?path=<relative-path> — Read file by path (allows files outside workspace — see issue #502)
  if (req.method === 'GET' && subPath === 'file' && url.searchParams.has('path')) {
    const relPath = url.searchParams.get('path')!;
    const fullPath = path.resolve(workspacePath, relPath);
    try {
      const content = fs.readFileSync(fullPath, 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
    return;
  }

  // Serve React dashboard static files directly if:
  // 1. Not an API call
  // 2. Not a WebSocket path
  // 3. React dashboard is available
  // 4. Workspace doesn't need to be running for static files
  if (!isApiCall && !isWsPath && ctx.hasReactDashboard) {
    // The SPA shell (index.html) is served with the shared key injected same-origin
    // (advisory GHSA-xvjp-7748-v88v) so a direct navigation to a workspace URL can
    // authenticate without first visiting the Tower root. Other static assets
    // (JS/CSS/images) carry no secret and stream as-is.
    const isIndex = !subPath || subPath === '' || subPath === 'index.html';
    if (isIndex) {
      if (serveDashboardIndex(ctx.reactDashboardPath, res)) {
        return;
      }
    } else {
      const staticPath = path.join(ctx.reactDashboardPath, subPath);
      if (serveStaticFile(staticPath, res)) {
        return;
      }
    }

    // SPA fallback: serve the (key-injected) index.html for client-side routing.
    if (serveDashboardIndex(ctx.reactDashboardPath, res)) {
      return;
    }
  }

  // Phase 4 (Spec 0090): Handle workspace APIs directly instead of proxying to dashboard-server
  if (isApiCall) {
    const apiPath = subPath.replace(/^api\/?/, '');

    // Spec 2136: the conversation view setting, Tower-wide (the same value as at the root).
    if (apiPath === 'conversation-view/setting') {
      return handleConversationViewSetting(req, res, ctx);
    }

    // Spec 2136 (R13.1, R13.2): an agent's conversation, by its terminal id under this workspace.
    const conversationMatch = apiPath.match(/^conversation\/([^/]+)\/(stream|entries)$/);
    if (conversationMatch) {
      let terminalId: string;
      try {
        terminalId = decodeURIComponent(conversationMatch[1]);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_TERMINAL_ID' }));
        return;
      }
      return conversationMatch[2] === 'stream'
        ? handleConversationStream(req, res, ctx.log, workspacePath, terminalId, url)
        : handleConversationPage(req, res, ctx.log, workspacePath, terminalId, url);
    }

    // GET /api/state - Return workspace state (architect, builders, shells)
    if (req.method === 'GET' && (apiPath === 'state' || apiPath === '')) {
      return handleWorkspaceState(res, ctx, workspacePath);
    }

    // POST /api/tabs/shell - Create a new shell terminal
    if (req.method === 'POST' && apiPath === 'tabs/shell') {
      return handleWorkspaceShellCreate(res, ctx, workspacePath);
    }

    // POST /api/tabs/file - Create a file tab (Spec 0092)
    if (req.method === 'POST' && apiPath === 'tabs/file') {
      return handleWorkspaceFileTabCreate(req, res, ctx, workspacePath);
    }

    // GET /api/file/:id - Get file content as JSON (Spec 0092)
    const fileGetMatch = apiPath.match(/^file\/([^/]+)$/);
    if (req.method === 'GET' && fileGetMatch) {
      return handleWorkspaceFileGet(res, ctx, workspacePath, fileGetMatch[1]);
    }

    // GET /api/file/:id/raw - Get raw file content (for images/video) (Spec 0092)
    const fileRawMatch = apiPath.match(/^file\/([^/]+)\/raw$/);
    if (req.method === 'GET' && fileRawMatch) {
      return handleWorkspaceFileRaw(res, ctx, workspacePath, fileRawMatch[1]);
    }

    // POST /api/file/:id/save - Save file content (Spec 0092)
    const fileSaveMatch = apiPath.match(/^file\/([^/]+)\/save$/);
    if (req.method === 'POST' && fileSaveMatch) {
      return handleWorkspaceFileSave(req, res, ctx, workspacePath, fileSaveMatch[1]);
    }

    // DELETE /api/tabs/:id - Delete a terminal or file tab
    const deleteMatch = apiPath.match(/^tabs\/(.+)$/);
    if (req.method === 'DELETE' && deleteMatch) {
      return handleWorkspaceTabDelete(res, ctx, workspacePath, deleteMatch[1]);
    }

    // POST /api/stop - Stop all terminals for workspace
    if (req.method === 'POST' && apiPath === 'stop') {
      return handleWorkspaceStopAll(res, workspacePath);
    }

    // DELETE /api/architects/:name - Remove a sibling architect (Spec 786 Phase 4)
    // Workspace-scoped variant of /api/workspaces/:encoded/architects/:name —
    // the workspace path comes from the /workspace/<base64>/ URL prefix already
    // resolved above. Used by the dashboard's close-button → confirmation
    // modal flow.
    const archDeleteMatch = apiPath.match(/^architects\/([^/]+)$/);
    if (req.method === 'DELETE' && archDeleteMatch) {
      const name = decodeURIComponent(archDeleteMatch[1]);
      const result = await removeArchitect(workspacePath, name);
      if (result.success) {
        // Spec 823 Phase 4 (iter-1 Codex): emit architects-updated from
        // every successful remove path, not just the /api/workspaces/
        // route, so the VSCode tree refreshes when the dashboard's
        // close-button → confirmation modal triggers the remove.
        ctx.broadcastNotification({
          type: 'architects-updated',
          title: 'Architects updated',
          body: JSON.stringify({ workspace: workspacePath }),
          workspace: workspacePath,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } else {
        const status = result.error?.includes('not running') || result.error?.includes('not found') ? 404 : 400;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: result.error }));
      }
      return;
    }

    // GET /api/files - Return workspace directory tree for file browser (Spec 0092)
    if (req.method === 'GET' && apiPath === 'files') {
      return handleWorkspaceFiles(res, url, workspacePath);
    }

    // GET /api/git/status - Return git status for file browser (Spec 0092)
    if (req.method === 'GET' && apiPath === 'git/status') {
      return handleWorkspaceGitStatus(res, ctx, workspacePath);
    }

    // GET /api/files/recent - Return recently opened file tabs (Spec 0092)
    if (req.method === 'GET' && apiPath === 'files/recent') {
      return handleWorkspaceRecentFiles(res, workspacePath);
    }

    // GET /api/team - Return team members with GitHub data + messages (Spec 587)
    if (req.method === 'GET' && apiPath === 'team') {
      return handleWorkspaceTeam(res, workspacePath);
    }

    // GET /api/decisions, POST /api/decisions/rule — the Attention tab (Spec 1819) — the
    // questions on its items (Spec 2209): POST /api/decisions/ask and /answer, GET /api/decisions/thread —
    // what ended there (Spec 2338): GET /api/decisions/history —
    // and the owner's requests (Specs 2269, 2299): GET and POST /api/decisions/requests, POST …/requests/done and …/track.
    // The file is the configured one; none of these takes a path from the request.
    // Issue #2156: nothing of a stopped workspace is read, so every decisions route refuses
    // one before its config is loaded.
    const decisionsRoute = DECISIONS_ROUTES[`${req.method} ${apiPath}`];
    if (decisionsRoute !== undefined) {
      if (!instancesReady()) return respondStartingUp(res);
      if (!(await isWorkspaceRunning(workspacePath))) {
        return handleDecisionsWorkspaceStopped(res, getWorkspaceName(workspacePath), decisionsRoute);
      }
    }
    // Spec 2294: the workspace's stuck terminals, judged when a decisions document is answered.
    const stuck = async () => stuckInWorkspace(stuckSources, workspacePath, await stuckSources.terminals(workspacePath));
    if (req.method === 'GET' && apiPath === 'decisions') {
      return handleDecisionsGet(res, workspacePath, towerThreadReader(workspacePath), stuck);
    }
    // GET /api/decisions/image?path= — an image an item references (#1938), contained by the route.
    if (req.method === 'GET' && apiPath === 'decisions/image') {
      return handleDecisionsImage(res, workspacePath, url.searchParams.get('path'));
    }
    if (req.method === 'POST' && apiPath === 'decisions/rule') {
      const notify = (message: string) => notifyHubOfRuling(workspacePath, message, ctx.log);
      return handleDecisionsRule(req, res, workspacePath, ctx.log, notify, towerThreadReader(workspacePath), stuck, decisionsThreadPorts(workspacePath, ctx.log));
    }
    // Spec 2496: the owner puts items on ice, and brings them back.
    if (req.method === 'POST' && apiPath === 'decisions/ice') {
      return handleDecisionsIce(req, res, workspacePath, ctx.log, decisionsThreadPorts(workspacePath, ctx.log), stuck);
    }
    if (req.method === 'POST' && apiPath === 'decisions/unice') {
      return handleDecisionsUnice(req, res, workspacePath, ctx.log, decisionsThreadPorts(workspacePath, ctx.log), stuck);
    }
    if (req.method === 'POST' && apiPath === 'decisions/ask') {
      return handleDecisionsAsk(req, res, workspacePath, ctx.log, decisionsThreadPorts(workspacePath, ctx.log), stuck);
    }
    if (req.method === 'POST' && apiPath === 'decisions/answer') {
      return handleDecisionsAnswer(req, res, workspacePath, ctx.log, towerThreadReader(workspacePath), stuck);
    }
    if (req.method === 'GET' && apiPath === 'decisions/thread') {
      return handleDecisionsThread(res, workspacePath, url.searchParams.get('id'), towerThreadReader(workspacePath));
    }
    // Spec 2338: the page's History, read-only, of this workspace alone by its exact key; answered through
    // the tunnel as the routes above are (the machine-wide attention-history stays refused there).
    if (req.method === 'GET' && apiPath === 'decisions/history') {
      return handleDecisionsHistory(res, workspacePath, url.searchParams, towerThreadReader(workspacePath));
    }
    // Spec 2269: the owner's requests to the workspace's `main` architect, which read no decisions file.
    if (req.method === 'GET' && apiPath === 'decisions/requests') {
      return handleRequestsGet(res, towerThreadReader(workspacePath));
    }
    if (req.method === 'POST' && apiPath === 'decisions/requests') {
      return handleRequestsPost(req, res, ctx.log, decisionsThreadPorts(workspacePath, ctx.log));
    }
    if (req.method === 'POST' && apiPath === 'decisions/requests/done') {
      return handleRequestsDone(req, res, ctx.log, decisionsThreadPorts(workspacePath, ctx.log));
    }
    if (req.method === 'POST' && apiPath === 'decisions/requests/track') {
      return handleRequestsTrack(req, res, ctx.log, decisionsThreadPorts(workspacePath, ctx.log));
    }
    if (req.method === 'POST' && apiPath === 'decisions/followups') {
      return handleFollowupOpen(req, res, ctx.log, towerThreadReader(workspacePath));
    }
    if (req.method === 'POST' && apiPath === 'decisions/followups/done') {
      return handleFollowupDone(req, res, ctx.log, towerThreadReader(workspacePath));
    }

    // GET /api/annotate/:tabId/* — Serve rich annotator template and sub-APIs
    const annotateMatch = apiPath.match(/^annotate\/([^/]+)(\/(.*))?$/);
    if (annotateMatch) {
      return handleWorkspaceAnnotate(req, res, ctx, url, workspacePath, annotateMatch);
    }

    // POST /api/paste-image - Upload a pasted or attached image or document (Issue #252, #2460). The
    // machine's route at the root is the same handler (Issue #2395).
    if (req.method === 'POST' && apiPath === 'paste-image') {
      return handlePasteImageUpload(req, res, ctx.log, url);
    }

    // GET /api/overview - Work view overview data (Spec 0126 Phase 4)
    if (req.method === 'GET' && apiPath === 'overview') {
      return handleOverview(res, url, workspacePath, ctx);
    }

    // GET /api/inbox - held mailbox rows for THIS workspace (Issue 1450). Backs the
    // dashboard's clickable held-mail counter. Reuses the Tower-level handler with the
    // workspace resolved from the /workspace/<base64>/ prefix, the same way `overview`
    // and `analytics` above do — the dashboard calls relative `./api/...` and has no
    // absolute workspace path of its own to pass as `?workspace=`.
    //
    // Deliberately an EXACT match on 'inbox', not a prefix: `inbox/:id` (which returns the
    // message BODY) and `inbox/:id/dismiss` (which mutates) do not match, fall through to
    // the 404 below, and so stay off the dashboard surface. That is what keeps this read
    // path inside Spec 1313's redaction rule and decision 8 (dismissal is CLI-only).
    if (req.method === 'GET' && apiPath === 'inbox') {
      return handleInboxList(res, url, workspacePath);
    }

    // GET /api/peer/outbox - mail from THIS workspace waiting here for another Tower (Spec 1967).
    // Backs the held-mail popover's "waiting for a peer" group, as `inbox` above backs the rest.
    // The peer route reads its workspace from the query, so it is handed a URL that carries only
    // the workspace this prefix resolved: no query the caller sends can name another workspace.
    // An exact match, like `inbox`: no other peer route is reachable under the prefix.
    if (req.method === 'GET' && apiPath === 'peer/outbox') {
      await whenStartupReconcileSettled();
      const scoped = new URL(`${PEER_ROUTE_PREFIX}outbox`, url.origin);
      scoped.searchParams.set('workspace', workspacePath);
      return await createPeerRouteHandler(peerRouteDeps(ctx))(req, res, scoped);
    }

    // POST /api/overview/refresh - Invalidate overview cache (Spec 0126 Phase 4)
    if (req.method === 'POST' && apiPath === 'overview/refresh') {
      return handleOverviewRefresh(res, ctx);
    }

    // GET /api/analytics - Dashboard analytics (Spec 456)
    if (req.method === 'GET' && apiPath === 'analytics') {
      return handleAnalytics(res, url, workspacePath);
    }

    // GET /api/events - SSE push notifications (Bugfix #388)
    if (req.method === 'GET' && apiPath === 'events') {
      return handleSSEEvents(req, res, ctx);
    }

    // Unhandled API route
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'API endpoint not found', path: apiPath }));
    return;
  }

  // For WebSocket paths, let the upgrade handler deal with it
  if (isWsPath) {
    // WebSocket paths are handled by the upgrade handler
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('WebSocket connections should use ws:// protocol');
    return;
  }

  // If we get here for non-API, non-WS paths and React dashboard is not available
  if (!ctx.hasReactDashboard) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Overview not available');
    return;
  }

  // Fallback for unmatched paths
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
}

// ============================================================================
// Workspace API sub-handlers
// ============================================================================

async function handleWorkspaceState(
  res: http.ServerResponse,
  ctx: RouteContext,
  workspacePath: string,
): Promise<void> {
  // Rehydrate wsTerminals (SQLite sync + shellper reconnect) before reading.
  // Shared with /api/overview so both endpoints always see a freshly-reconciled
  // entry — see getRehydratedTerminalsEntry doc.
  const { entry, terminals } = await getRehydratedWorkspace(workspacePath);
  // Issue #2156: nothing of a stopped workspace is read, its config and files included.
  const running = holdsTerminals(terminals);
  const manager = getTerminalManager();
  // Spec 761: type as DashboardState directly to prevent inline-literal drift.
  // ArchitectState.name (Spec 761) carries the architect's stable identity.
  const state: DashboardState = {
    architect: null,
    architects: [],
    builders: [],
    utils: [],
    annotations: [],
    workspaceName: path.basename(workspacePath),
    version,
    commit: describeCommit(runningBuild),
    // A human-facing title (Spec 443): the display name the owner chose, not the
    // cloud's routing slug, which tower_name holds since #1871.
    hostname: (() => { try { const c = readCloudConfig(); return c ? (c.display_name ?? c.tower_name) : undefined; } catch { return undefined; } })(),
    teamEnabled: running && await hasTeam(path.join(workspacePath, 'codev', 'team')),
    decisionsEnabled: running && await decisionsFilePresent(workspacePath, ctx.log),
    // #2155: what a page showing the Decisions views reads before calling the routes. A constant,
    // nothing of the workspace, so a stopped workspace answers it too (Issue #2156).
    decisionsApi: DECISIONS_API,
    // Spec 2104 (C1): the dashboard header labels a copy until it is cut over.
    copyOf: workspaceCopyOf(workspacePath),
  };

  // Spec 761: build the architects collection from entry.architects (skip dead
  // sessions, main-first). Shared with /api/overview via `liveArchitects`
  // (Issue 1104) so both payloads list an identical set.
  // Spec 755: the scalar `state.architect` is preserved as a backward-compat
  // pointer to the same default architect (architects[0] when present).
  const architects = liveArchitects(entry, manager, workspacePath);
  state.architects = architects;
  state.architect = architects[0] ?? null;

  // Add shells from refreshed cache
  for (const [shellId, terminalId] of entry.shells) {
    const session = manager.getSession(terminalId);
    if (session) {
      state.utils.push({
        id: shellId,
        name: session.label,
        port: 0,
        pid: session.pid || 0,
        terminalId,
        persistent: isSessionPersistent(terminalId, session),
        lastDataAt: session.lastDataAt,
      });
    }
  }

  // Spec 786 Phase 4: build a lookup from builder id → spawned_by_architect so
  // the dashboard's remove-architect confirmation modal can show which builders
  // would lose their spawning architect (informational; per OQ-A removal
  // proceeds regardless and they fall back to `main` routing). The data lives
  // in `state.db.builders.spawned_by_architect` but the in-memory cache used by
  // /api/state doesn't carry it — we read it explicitly here. Single query
  // amortised across all builders rather than per-builder lookups.
  const spawnedByMap = new Map<string, string | null>();
  try {
    // Issue #1118: scope to this workspace — handleWorkspaceState builds the
    // modal for one workspace, and builder ids can collide across workspaces.
    for (const b of getBuilders(workspacePath)) {
      spawnedByMap.set(b.id, b.spawnedByArchitect ?? null);
    }
  } catch {
    // DB unavailable — modal degrades to "no in-flight builders" display.
    // Acceptable since the modal text is informational per OQ-A.
  }

  // Add builders from refreshed cache
  for (const [builderId, terminalId] of entry.builders) {
    const session = manager.getSession(terminalId);
    if (session) {
      state.builders.push({
        id: builderId,
        name: builderId,
        port: 0,
        pid: session.pid || 0,
        status: 'running',
        phase: '',
        worktree: '',
        branch: '',
        type: 'spec',
        terminalId,
        persistent: isSessionPersistent(terminalId, session),
        // Spec 786 Phase 4: surface spawning architect to the dashboard so the
        // remove-architect modal can show affected builders. May be undefined
        // when the builder row isn't in state.db (e.g. ephemeral test builders).
        spawnedByArchitect: spawnedByMap.get(builderId) ?? null,
      });
    }
  }

  // Spec 2136 (R2.1, R2.4): each agent's harness, so the dashboard offers the view, and with the
  // setting off "Turn on", only on Claude Code tabs. Served whether the setting is on or off (the
  // architect's ruling of 2026-12-09, 12:21 UTC, over plan point 3); remembered per terminal, so a
  // poll costs a lookup, not a read.
  // Spec 2178 (R7): what its launch record names, which `liveArchitects` gives as `harness`, is
  // served here as `launchHarness`.
  for (const architect of state.architects) {
    architect.launchHarness = architect.harness;
    if (architect.terminalId !== undefined) architect.harness = harnessOfTerminal(workspacePath, architect.terminalId, ctx.log);
  }
  for (const builder of state.builders) {
    if (builder.terminalId !== undefined) builder.harness = harnessOfTerminal(workspacePath, builder.terminalId, ctx.log);
  }

  // Add file tabs (Spec 0092 - served through Tower, no separate ports)
  for (const [tabId, tab] of entry.fileTabs) {
    state.annotations.push({
      id: tabId,
      file: tab.path,
      port: 0,  // No separate port - served through Tower
      pid: 0,   // No separate process
    });
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(state));
}

async function handleWorkspaceTeam(
  res: http.ServerResponse,
  workspacePath: string,
): Promise<void> {
  const teamDir = path.join(workspacePath, 'codev', 'team');

  // Single read — avoids double filesystem traversal from hasTeam() + loadTeamMembers()
  const membersResult = await loadTeamMembers(teamDir);
  if (membersResult.items.length < 2) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ enabled: false }));
    return;
  }

  const messagesResult = await loadMessages(path.join(teamDir, 'messages.md'));

  const { data: githubData, error: githubError } = await fetchTeamGitHubData(
    membersResult.items,
    workspacePath,
  );

  const members = membersResult.items.map((m: TeamMember) => ({
    name: m.name,
    github: m.github,
    role: m.role,
    filePath: m.filePath,
    github_data: githubData.get(m.github) ?? null,
  }));

  const messages = messagesResult.items.map((msg: TeamMessage) => ({
    author: msg.author,
    timestamp: msg.timestamp,
    body: msg.body,
    channel: msg.channel,
  }));

  const warnings = [...membersResult.warnings, ...messagesResult.warnings];

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    enabled: true,
    members,
    messages,
    warnings,
    ...(githubError ? { githubError } : {}),
  }));
}

async function handleWorkspaceShellCreate(
  res: http.ServerResponse,
  ctx: RouteContext,
  workspacePath: string,
): Promise<void> {
  try {
    const manager = getTerminalManager();
    const shellId = getNextShellId(workspacePath);
    // `$SHELL` on POSIX; on Windows the configured `shell.shell` (Spec 1658, Area F).
    const workspaceShell = commandLaunch().workspaceShell(workspacePath, () => getResolvedCommands(workspacePath).shell);
    const shellCmd = workspaceShell.command;
    const shellArgs = workspaceShell.args;

    let shellCreated = false;

    // Try shellper first for persistent shell session
    const shellperManager = ctx.getShellperManager();
    if (shellperManager) {
      try {
        const sessionId = crypto.randomUUID();
        // Strip Claude Code session markers so spawned Claude processes don't
        // detect nesting and disable transcript saving (#1219). Spec 2225: told its Tower's
        // port, as every other session is, so `afx` in it reaches this Tower.
        const shellEnv = withTowerPort(sanitizeAgentEnv(process.env), ctx.port);
        // Inject session identity for afx rename (Spec 468)
        shellEnv['SHELLPER_SESSION_ID'] = sessionId;
        shellEnv['TOWER_PORT'] = String(ctx.port);
        const client = await shellperManager.createSession({
          sessionId,
          command: shellCmd,
          args: shellArgs,
          cwd: workspacePath,
          env: shellEnv,
          ...defaultSessionOptions(),
        });

        // Read session info BEFORE awaiting replay: an instantly-exiting
        // child's EXIT frame can remove the session from the manager during
        // the await, and this lookup must not miss (#1198).
        const shellperInfo = shellperManager.getSessionInfo(sessionId)!;
        const replayData = await client.waitForReplay(); // #1198: fresh shellpers always send REPLAY (possibly empty); awaiting avoids racing early child output

        const session = manager.createSessionRaw({
          label: `Shell ${shellId.replace('shell-', '')}`,
          cwd: workspacePath,
          // Spec 1313: thread/persist for reconstruction symmetry with the other
          // createSessionRaw sites. A workspace-root shell resolves to no-profile
          // (its command is a shell, not an agent, and the cwd has no launch script),
          // so `afx send` correctly holds. (A shell whose cwd happened to be a builder
          // worktree would resolve that worktree's harness via the launch-script fallback.)
          command: shellCmd,
          args: shellArgs,
        });
        const ptySession = manager.getSession(session.id);
        if (ptySession) {
          ptySession.attachShellper(client, replayData, shellperInfo.pid, sessionId);
        }

        const entry = getWorkspaceTerminalsEntry(workspacePath);
        entry.shells.set(shellId, session.id);
        // PIR #1475: hydrated identity wins; a fresh spawn reports back `shellCmd`.
        logSessionIdentity(ctx.log, 'shell-create', session.id, ptySession, shellCmd);
        saveTerminalSession(session.id, workspacePath, 'shell', shellId, shellperInfo.pid,
          shellperInfo.socketPath, shellperInfo.pid, shellperInfo.startTime, session.label, workspacePath,
          persistableCommand(ptySession) ?? shellCmd,
          { sessionId: shellperInfo.shellperSessionId, secret: shellperInfo.secret });

        shellCreated = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: shellId,
          port: 0,
          name: session.label,
          terminalId: session.id,
          persistent: true,
        }));
      } catch (shellperErr) {
        ctx.log('WARN', `Shellper creation failed for shell, falling back: ${(shellperErr as Error).message}`);
      }
    }

    // Fallback: non-persistent session (graceful degradation per plan)
    // Shellper is the only persistence backend for new sessions.
    // Note: SHELLPER_SESSION_ID is not set for non-persistent sessions since
    // they don't survive Tower restarts and rename wouldn't persist.
    if (!shellCreated) {
      const session = await manager.createSession({
        command: shellCmd,
        args: shellArgs,
        cwd: workspacePath,
        label: `Shell ${shellId.replace('shell-', '')}`,
        env: withTowerPort(sanitizeAgentEnv(process.env), ctx.port),
      });

      const entry = getWorkspaceTerminalsEntry(workspacePath);
      entry.shells.set(shellId, session.id);
      saveTerminalSession(session.id, workspacePath, 'shell', shellId, session.pid, null, null, null, session.label, workspacePath, shellCmd);
      ctx.log('WARN', `Shell ${shellId} for ${workspacePath} is non-persistent (shellper unavailable)`);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: shellId,
        port: 0,
        name: session.label,
        terminalId: session.id,
        persistent: false,
      }));
    }
  } catch (err) {
    ctx.log('ERROR', `Failed to create shell: ${(err as Error).message}`);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

async function handleWorkspaceFileTabCreate(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
  workspacePath: string,
): Promise<void> {
  try {
    const body = await parseJsonBody(req);
    const filePath = body.path as string | undefined;
    const line = body.line;
    const terminalId = body.terminalId as string | undefined;

    if (!filePath || typeof filePath !== 'string') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing path parameter' }));
      return;
    }

    // Resolve path: use terminal's cwd for relative paths when terminalId is provided
    let fullPath: string;
    if (path.isAbsolute(filePath)) {
      fullPath = filePath;
    } else if (terminalId) {
      const manager = getTerminalManager();
      const session = manager.getSession(terminalId);
      if (session) {
        fullPath = path.join(session.cwd, filePath);
      } else {
        ctx.log('WARN', `Terminal session ${terminalId} not found, falling back to workspace root`);
        fullPath = path.join(workspacePath, filePath);
      }
    } else {
      fullPath = path.join(workspacePath, filePath);
    }

    // Resolve symlinks for canonical path (but allow files outside workspace — see issue #502)
    try {
      fullPath = fs.realpathSync(fullPath);
    } catch {
      try {
        fullPath = path.join(fs.realpathSync(path.dirname(fullPath)), path.basename(fullPath));
      } catch {
        fullPath = path.resolve(fullPath);
      }
    }

    // Non-existent files still create a tab (spec 0101: file viewer shows "File not found")
    const fileExists = fs.existsSync(fullPath);

    const entry = getWorkspaceTerminalsEntry(workspacePath);

    // Check if already open
    for (const [id, tab] of entry.fileTabs) {
      if (tab.path === fullPath) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id, existing: true, line, notFound: !fileExists }));
        return;
      }
    }

    // Create new file tab (write-through: in-memory + SQLite)
    const id = `file-${crypto.randomUUID()}`;
    const createdAt = Date.now();
    entry.fileTabs.set(id, { id, path: fullPath, createdAt });
    saveFileTab(id, workspacePath, fullPath, createdAt);

    ctx.log('INFO', `Created file tab: ${id} for ${path.basename(fullPath)}`);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id, existing: false, line, notFound: !fileExists }));
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
    ctx.log('ERROR', `Failed to create file tab: ${(err as Error).message}`);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

function handleWorkspaceFileGet(
  res: http.ServerResponse,
  ctx: RouteContext,
  workspacePath: string,
  tabId: string,
): void {
  const entry = getWorkspaceTerminalsEntry(workspacePath);
  const tab = entry.fileTabs.get(tabId);

  if (!tab) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'File tab not found' }));
    return;
  }

  try {
    const ext = path.extname(tab.path).slice(1).toLowerCase();
    const isText = !['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'webm', 'mov', 'pdf'].includes(ext);

    if (isText) {
      const content = fs.readFileSync(tab.path, 'utf-8');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        path: tab.path,
        name: path.basename(tab.path),
        content,
        language: getLanguageForExt(ext),
        isMarkdown: ext === 'md',
        isImage: false,
        isVideo: false,
      }));
    } else {
      // For binary files, just return metadata
      const stat = fs.statSync(tab.path);
      const isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext);
      const isVideo = ['mp4', 'webm', 'mov'].includes(ext);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        path: tab.path,
        name: path.basename(tab.path),
        content: null,
        language: ext,
        isMarkdown: false,
        isImage,
        isVideo,
        size: stat.size,
      }));
    }
  } catch (err) {
    ctx.log('ERROR', `GET /api/file/:id failed: ${(err as Error).message}`);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

function handleWorkspaceFileRaw(
  res: http.ServerResponse,
  ctx: RouteContext,
  workspacePath: string,
  tabId: string,
): void {
  const entry = getWorkspaceTerminalsEntry(workspacePath);
  const tab = entry.fileTabs.get(tabId);

  if (!tab) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'File tab not found' }));
    return;
  }

  try {
    const data = fs.readFileSync(tab.path);
    res.writeHead(200, { ...workspaceFileHeaders(tab.path, data.length), 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch (err) {
    ctx.log('ERROR', `GET /api/file/:id/raw failed: ${(err as Error).message}`);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

async function handleWorkspaceFileSave(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
  workspacePath: string,
  tabId: string,
): Promise<void> {
  const entry = getWorkspaceTerminalsEntry(workspacePath);
  const tab = entry.fileTabs.get(tabId);

  if (!tab) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'File tab not found' }));
    return;
  }

  try {
    const { content } = await parseJsonBody(req);

    if (typeof content !== 'string') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing content parameter' }));
      return;
    }

    fs.writeFileSync(tab.path, content, 'utf-8');
    ctx.log('INFO', `Saved file: ${tab.path}`);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err; // answered by handleRequest
    ctx.log('ERROR', `POST /api/file/:id/save failed: ${(err as Error).message}`);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

async function handleWorkspaceTabDelete(
  res: http.ServerResponse,
  ctx: RouteContext,
  workspacePath: string,
  tabId: string,
): Promise<void> {
  const entry = getWorkspaceTerminalsEntry(workspacePath);
  const manager = getTerminalManager();

  // Check if it's a file tab first (Spec 0092, write-through: in-memory + SQLite)
  if (tabId.startsWith('file-')) {
    // Bugfix #474: Always attempt DB deletion even if not in memory (stale tab recovery)
    entry.fileTabs.delete(tabId);
    deleteFileTab(tabId);
    ctx.log('INFO', `Deleted file tab: ${tabId}`);
    res.writeHead(204);
    res.end();
    return;
  }

  // Find and delete the terminal
  let terminalId: string | undefined;

  if (tabId.startsWith('shell-')) {
    terminalId = entry.shells.get(tabId);
    if (terminalId) {
      entry.shells.delete(tabId);
    }
  } else if (tabId.startsWith('builder-')) {
    terminalId = entry.builders.get(tabId);
    if (terminalId) {
      entry.builders.delete(tabId);
    }
  } else if (tabId === 'architect') {
    // Spec 755: tabId 'architect' targets the architect surfaced by /api/state
    // — prefer 'main', else the first registered.
    const name = entry.architects.has('main')
      ? 'main'
      : entry.architects.keys().next().value;
    if (name) {
      terminalId = entry.architects.get(name);
      entry.architects.delete(name);
    }
  } else if (tabId.startsWith('architect:')) {
    // Spec 786 Phase 4 / PR iter-1 review fix: sibling architect tabs (Spec
    // 761 ids `architect:<name>`) are closable from the mobile TabBar, which
    // dispatches `DELETE /api/tabs/<tabId>`. Route the sibling close through
    // `removeArchitect()` so the full lifecycle (kills PTY, deletes state.db
    // row, suppresses cascaded delete via intentional-stop flag) runs the
    // same way as the desktop close button + CLI.
    const name = tabId.slice('architect:'.length);
    const result = await removeArchitect(workspacePath, name);
    if (result.success) {
      // Spec 823 Phase 4 (iter-1 Codex): emit architects-updated so the
      // VSCode tree refreshes when the remove originates from the mobile
      // TabBar close (which doesn't trigger the dashboard's add/remove
      // SSE event from within VSCode).
      ctx.broadcastNotification({
        type: 'architects-updated',
        title: 'Architects updated',
        body: JSON.stringify({ workspace: workspacePath }),
        workspace: workspacePath,
      });
      res.writeHead(204);
      res.end();
    } else {
      const status = result.error?.includes('not found') || result.error?.includes('not running') ? 404 : 400;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: result.error }));
    }
    return;
  }

  if (terminalId) {
    // Issue #1261: this path discards the kill result and answers 204 either
    // way, so a not-yet-wired Tower would report a successful close for a
    // terminal it never touched. Refuse instead.
    if (!instancesReady()) {
      respondStartingUp(res);
      return;
    }
    // Disable shellper auto-restart if applicable, then kill the PtySession
    await stopTerminal(manager, terminalId, 'Tab close');

    // TICK-001: Delete from SQLite
    deleteTerminalSession(terminalId);

    res.writeHead(204);
    res.end();
  } else {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Tab not found' }));
  }
}

async function handleWorkspaceStopAll(
  res: http.ServerResponse,
  workspacePath: string,
): Promise<void> {
  const entry = getWorkspaceTerminalsEntry(workspacePath);
  const manager = getTerminalManager();

  // Spec 786 PR iter-2 race-fix (Codex): explicitly delete every architect's
  // `state.db.architect` row BEFORE killing or clearing the registry. The
  // cascaded architect exit handlers in tower-instances.ts (lines 452-...,
  // 501-..., etc.) and tower-terminals.ts work by scanning
  // `currentEntry.architects` to recover the architect name from a dead
  // terminal id. But stop-all clears that registry synchronously after the
  // kills, before node-pty's async 'exit' events fire — so by the time the
  // exit handlers look up the name, it's already gone, and they silently
  // skip the row deletion. Result: stale `state.db.architect` rows survive
  // what's supposed to be a full wipe, and `launchInstance` reconciliation
  // re-spawns them on the next workspace start.
  //
  // The intentional-stop flag isn't the right tool here either — stop-all
  // explicitly wants the rows gone. Pre-emptive deletion makes it
  // explicit and order-independent: even if the exit handler somehow runs
  // first, `setArchitectByName(name, null)` is idempotent.
  for (const name of entry.architects.keys()) {
    try {
      // Bugfix #826: scoped by workspace_path.
      setArchitectByName(workspacePath, name, null);
    } catch { /* best-effort cleanup */ }
  }

  // Kill all terminals (disable shellper auto-restart if applicable).
  // Spec 755: iterate all named architects, not just the singleton.
  const what = `Stop all in ${workspacePath}`;
  for (const terminalId of entry.architects.values()) {
    await stopTerminal(manager, terminalId, what);
  }
  for (const terminalId of entry.shells.values()) {
    await stopTerminal(manager, terminalId, what);
  }
  for (const terminalId of entry.builders.values()) {
    await stopTerminal(manager, terminalId, what);
  }

  // Clear registry
  getWorkspaceTerminals().delete(workspacePath);

  // TICK-001: Delete all terminal sessions from SQLite
  deleteWorkspaceTerminalSessions(workspacePath);

  // Bugfix #474: Delete all file tabs for this workspace
  deleteFileTabsForWorkspace(workspacePath);

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true }));
}

function handleWorkspaceFiles(
  res: http.ServerResponse,
  url: URL,
  workspacePath: string,
): void {
  const maxDepth = parseInt(url.searchParams.get('depth') || '3', 10);
  const ignore = new Set(['.git', 'node_modules', '.builders', 'dist', '.agent-farm', '.next', '.cache', '__pycache__']);

  function readTree(dir: string, depth: number): Array<{ name: string; path: string; type: 'file' | 'directory'; children?: Array<unknown> }> {
    if (depth <= 0) return [];
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      return entries
        .filter(e => !e.name.startsWith('.') || e.name === '.env.example')
        .filter(e => !ignore.has(e.name))
        .sort((a, b) => {
          // Directories first, then alphabetical
          if (a.isDirectory() && !b.isDirectory()) return -1;
          if (!a.isDirectory() && b.isDirectory()) return 1;
          return a.name.localeCompare(b.name);
        })
        .map(e => {
          const fullPath = path.join(dir, e.name);
          const relativePath = path.relative(workspacePath, fullPath);
          if (e.isDirectory()) {
            return { name: e.name, path: relativePath, type: 'directory' as const, children: readTree(fullPath, depth - 1) };
          }
          return { name: e.name, path: relativePath, type: 'file' as const };
        });
    } catch {
      return [];
    }
  }

  const tree = readTree(workspacePath, maxDepth);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(tree));
}

async function handleWorkspaceGitStatus(
  res: http.ServerResponse,
  ctx: RouteContext,
  workspacePath: string,
): Promise<void> {
  try {
    // Get git status in porcelain format for parsing
    const { stdout: result } = await execAsync('git status --porcelain', {
      cwd: workspacePath,
      encoding: 'utf-8',
      timeout: 5000,
      windowsHide: true,
    });

    // Parse porcelain output: XY filename
    // X = staging area status, Y = working tree status
    const modified: string[] = [];
    const staged: string[] = [];
    const untracked: string[] = [];

    for (const line of result.split('\n')) {
      if (!line) continue;
      const x = line[0]; // staging area
      const y = line[1]; // working tree
      const filepath = line.slice(3);

      if (x === '?' && y === '?') {
        untracked.push(filepath);
      } else {
        if (x !== ' ' && x !== '?') {
          staged.push(filepath);
        }
        if (y !== ' ' && y !== '?') {
          modified.push(filepath);
        }
      }
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ modified, staged, untracked }));
  } catch (err) {
    // Not a git repo or git command failed — return graceful degradation with error field
    ctx.log('WARN', `GET /api/git/status failed: ${(err as Error).message}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ modified: [], staged: [], untracked: [], error: (err as Error).message }));
  }
}

function handleWorkspaceRecentFiles(
  res: http.ServerResponse,
  workspacePath: string,
): void {
  const entry = getWorkspaceTerminalsEntry(workspacePath);

  // Get all file tabs sorted by creation time (most recent first)
  const recentFiles = Array.from(entry.fileTabs.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 10)  // Limit to 10 most recent
    .map(tab => ({
      id: tab.id,
      path: tab.path,
      name: path.basename(tab.path),
      relativePath: path.relative(workspacePath, tab.path),
    }));

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(recentFiles));
}

function handleWorkspaceAnnotate(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RouteContext,
  url: URL,
  workspacePath: string,
  annotateMatch: RegExpMatchArray,
): void {
  const tabId = annotateMatch[1];
  const subRoute = annotateMatch[3] || '';
  const entry = getWorkspaceTerminalsEntry(workspacePath);
  const tab = entry.fileTabs.get(tabId);

  if (!tab) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'File tab not found' }));
    return;
  }

  const filePath = tab.path;
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext);
  const isVideo = ['mp4', 'webm', 'mov'].includes(ext);
  const is3D = ['stl', '3mf'].includes(ext);
  const isPdf = ext === 'pdf';
  const isMarkdown = ext === 'md';
  const isHtml = ['html', 'htm'].includes(ext);

  // Sub-route: GET /file — re-read file content from disk
  if (req.method === 'GET' && subRoute === 'file') {
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(content);
    } catch (err) {
      ctx.log('ERROR', `GET /api/annotate/:id/file failed: ${(err as Error).message}`);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
    return;
  }

  // Sub-route: POST /save — save file content
  if (req.method === 'POST' && subRoute === 'save') {
    // Note: async body reading handled via callback pattern since this function is sync
    let data = '';
    req.on('data', (chunk: Buffer) => data += chunk.toString());
    req.on('end', () => {
      try {
        const parsed = JSON.parse(data || '{}');
        const fileContent = parsed.content;
        if (typeof fileContent !== 'string') {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Missing content');
          return;
        }
        fs.writeFileSync(filePath, fileContent, 'utf-8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        ctx.log('ERROR', `POST /api/annotate/:id/save failed: ${(err as Error).message}`);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: (err as Error).message }));
      }
    });
    return;
  }

  // Sub-route: GET /api/mtime — file modification time
  if (req.method === 'GET' && subRoute === 'api/mtime') {
    try {
      const stat = fs.statSync(filePath);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ mtime: stat.mtimeMs }));
    } catch (err) {
      ctx.log('ERROR', `GET /api/annotate/:id/api/mtime failed: ${(err as Error).message}`);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
    return;
  }

  // Sub-route: GET /api/image, /api/video, /api/model, /api/pdf — raw binary content
  if (req.method === 'GET' && (subRoute === 'api/image' || subRoute === 'api/video' || subRoute === 'api/model' || subRoute === 'api/pdf')) {
    try {
      const data = fs.readFileSync(filePath);
      res.writeHead(200, { ...workspaceFileHeaders(filePath, data.length), 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch (err) {
      ctx.log('ERROR', `GET /api/annotate/:id/${subRoute} failed: ${(err as Error).message}`);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
    return;
  }

  // Sub-route: GET /vendor/* — serve bundled vendor libraries (PrismJS, marked, DOMPurify)
  if (req.method === 'GET' && subRoute.startsWith('vendor/')) {
    const vendorFile = subRoute.slice('vendor/'.length);
    // Security: only allow known file extensions and no path traversal
    if (vendorFile.includes('..') || vendorFile.includes('/') || !/\.(js|css)$/.test(vendorFile)) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad request');
      return;
    }
    const vendorPath = path.resolve(__dirname, `../../../templates/vendor/${vendorFile}`);
    try {
      const content = fs.readFileSync(vendorPath);
      const contentType = vendorFile.endsWith('.css') ? 'text/css' : 'application/javascript';
      res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=86400' });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
    return;
  }

  // Default: serve the annotator HTML template
  if (req.method === 'GET' && (subRoute === '' || subRoute === undefined)) {
    try {
      const templateFile = is3D ? '3d-viewer.html' : 'open.html';
      const tplPath = path.resolve(__dirname, `../../../templates/${templateFile}`);
      let html = fs.readFileSync(tplPath, 'utf-8');

      const fileName = path.basename(filePath);
      const fileSize = fs.statSync(filePath).size;

      // The shell carries the injected key (advisory GHSA-xvjp-7748-v88v), so a
      // maliciously-named file must not become XSS (which would read the key).
      // HTML-escape values that land in markup/attributes (safe in the JS string
      // contexts too — it blocks `<`, `"`, `'`), and for the JSON-in-<script>
      // value escape `<` so a filename containing `</script>` can't break out.
      const safeFileName = escapeHtml(fileName);
      const safeFilePath = escapeHtml(filePath);
      const filePathJson = JSON.stringify(filePath).replace(/</g, '\\u003c');
      if (is3D) {
        html = html.replace(/\{\{FILE\}\}/g, safeFileName);
        html = html.replace(/\{\{FILE_PATH_JSON\}\}/g, filePathJson);
        html = html.replace(/\{\{FORMAT\}\}/g, escapeHtml(ext));
      } else {
        html = html.replace(/\{\{FILE\}\}/g, safeFileName);
        html = html.replace(/\{\{FILE_PATH\}\}/g, safeFilePath);
        html = html.replace(/\{\{BUILDER_ID\}\}/g, '');
        html = html.replace(/\{\{LANG\}\}/g, escapeHtml(getLanguageForExt(ext)));
        html = html.replace(/\{\{IS_MARKDOWN\}\}/g, String(isMarkdown));
        html = html.replace(/\{\{IS_IMAGE\}\}/g, String(isImage));
        html = html.replace(/\{\{IS_VIDEO\}\}/g, String(isVideo));
        html = html.replace(/\{\{IS_PDF\}\}/g, String(isPdf));
        html = html.replace(/\{\{IS_HTML\}\}/g, String(isHtml));
        html = html.replace(/\{\{FILE_SIZE\}\}/g, String(fileSize));

        // Inject initialization script (template loads content via fetch)
        let initScript: string;
        if (isImage) {
          initScript = `initImage(${fileSize});`;
        } else if (isVideo) {
          initScript = `initVideo(${fileSize});`;
        } else if (isPdf) {
          initScript = `initPdf(${fileSize});`;
        } else {
          initScript = `fetch('file',{headers:authHeaders()}).then(r=>r.text()).then(init);`;
        }
        html = html.replace('// FILE_CONTENT will be injected by the server', initScript);
      }

      // Handle ?line= query param for scroll-to-line. Validate as a bare integer
      // before interpolating into the script — untrusted query input must never
      // reach the key-bearing shell's markup unescaped.
      const lineParam = url.searchParams.get('line');
      if (lineParam && /^\d+$/.test(lineParam)) {
        const scrollScript = `<script>window.addEventListener('load',()=>{setTimeout(()=>{const el=document.querySelector('[data-line="${lineParam}"]');if(el){el.scrollIntoView({block:'center'});el.classList.add('highlighted-line');}},200);})</script>`;
        html = html.replace('</body>', `${scrollScript}</body>`);
      }

      // Same-origin key injection so the annotator's fetches can authenticate
      // (advisory GHSA-xvjp-7748-v88v). The shell is public (iframe navigation);
      // its data/media sub-routes stay keyed.
      sendKeyInjectedHtml(res, html);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(`Failed to serve annotator: ${(err as Error).message}`);
    }
    return;
  }
}

// ============================================================================
// Cron route handlers (Spec 399)
// ============================================================================

function handleCronList(res: http.ServerResponse, url: URL): void {
  const workspaceFilter = url.searchParams.get('workspace') || undefined;

  const tasks = getAllTasks();
  const filtered = workspaceFilter
    ? tasks.filter(t => workspaceKey(t.workspacePath) === workspaceKey(workspaceFilter))
    : tasks;

  // Merge with SQLite state
  const db = getGlobalDb();
  const result = filtered.map(task => {
    const taskId = getTaskId(task.workspacePath, task.name);
    const row = db.prepare(
      'SELECT last_run, last_result, enabled FROM cron_tasks WHERE id = ?',
    ).get(taskId) as { last_run: number | null; last_result: string | null; enabled: number } | undefined;

    return {
      name: task.name,
      schedule: task.schedule,
      enabled: row ? row.enabled === 1 : task.enabled,
      last_run: row?.last_run ?? null,
      last_result: row?.last_result ?? null,
      workspacePath: task.workspacePath,
      // Spec 2104 (C2): why the scheduler does not fire it, or null.
      held: cronHold(task.workspacePath),
    };
  });

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(result));
}

async function handleCronTaskAction(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  match: RegExpMatchArray,
): Promise<void> {
  const taskName = decodeURIComponent(match[1]);
  const action = match[2]; // status | run | enable | disable
  const workspace = url.searchParams.get('workspace') || undefined;

  // Find the task across workspaces
  const allTasks = getAllTasks();
  const matchingTasks = allTasks.filter(t => {
    if (t.name !== taskName) return false;
    if (workspace && workspaceKey(t.workspacePath) !== workspaceKey(workspace)) return false;
    return true;
  });

  if (matchingTasks.length === 0) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'NOT_FOUND', message: `Cron task '${taskName}' not found` }));
    return;
  }

  if (matchingTasks.length > 1 && !workspace) {
    res.writeHead(409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: 'AMBIGUOUS',
      message: `Multiple tasks named '${taskName}' found. Specify ?workspace= to disambiguate.`,
      workspaces: matchingTasks.map(t => t.workspacePath),
    }));
    return;
  }

  const task = matchingTasks[0];

  switch (action) {
    case 'status':
      return handleCronTaskStatus(res, task);
    case 'run':
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }
      return await handleCronRun(res, task);
    case 'enable':
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }
      return handleCronEnable(res, task);
    case 'disable':
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }
      return handleCronDisable(res, task);
    default:
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND' }));
  }
}

function handleCronTaskStatus(res: http.ServerResponse, task: CronTask): void {
  const taskId = getTaskId(task.workspacePath, task.name);
  const db = getGlobalDb();
  const row = db.prepare(
    'SELECT last_run, last_result, last_output, enabled FROM cron_tasks WHERE id = ?',
  ).get(taskId) as {
    last_run: number | null;
    last_result: string | null;
    last_output: string | null;
    enabled: number;
  } | undefined;

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    name: task.name,
    schedule: task.schedule,
    command: task.command,
    enabled: row ? row.enabled === 1 : task.enabled,
    last_run: row?.last_run ?? null,
    last_result: row?.last_result ?? null,
    last_output: row?.last_output ?? null,
    workspacePath: task.workspacePath,
    target: task.target,
    timeout: task.timeout,
    held: cronHold(task.workspacePath),
  }));
}

async function handleCronRun(res: http.ServerResponse, task: CronTask): Promise<void> {
  try {
    const { result, output } = await executeTask(task);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result, output }));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'EXECUTION_FAILED', message: (err as Error).message }));
  }
}

function handleCronEnable(res: http.ServerResponse, task: CronTask): void {
  const taskId = getTaskId(task.workspacePath, task.name);
  const db = getGlobalDb();
  db.prepare(`
    INSERT INTO cron_tasks (id, workspace_path, task_name, enabled)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(id) DO UPDATE SET enabled = 1
  `).run(taskId, task.workspacePath, task.name);

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, name: task.name, enabled: true }));
}

function handleCronDisable(res: http.ServerResponse, task: CronTask): void {
  const taskId = getTaskId(task.workspacePath, task.name);
  const db = getGlobalDb();
  db.prepare(`
    INSERT INTO cron_tasks (id, workspace_path, task_name, enabled)
    VALUES (?, ?, ?, 0)
    ON CONFLICT(id) DO UPDATE SET enabled = 0
  `).run(taskId, task.workspacePath, task.name);

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, name: task.name, enabled: false }));
}
