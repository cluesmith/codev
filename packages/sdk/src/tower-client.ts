/**
 * Tower API Client
 *
 * Provides a client for interacting with the Tower daemon.
 * Handles authentication and common API operations.
 *
 * Environment-agnostic (issue #1189): runs unmodified in browser, Node, and
 * React Native. Auth and transport arrive as injected adapters; there is no
 * disk, environment, or fetch-implementation assumption in this module. Node
 * consumers that want the local-key default compose it themselves (the CLI
 * wrapper in packages/codev injects `ensureLocalKey`; the VS Code extension
 * injects its SecretStorage-cached reader; `@cluesmith/codev-sdk/node` offers
 * the read-only reader for standalone Node controllers).
 */

import type { ArchitectNotStarted, AttentionHistoryQuery, AttentionHistoryResponse, DashboardState, OverviewData, IssueView, PRView, IssueSearchResponse, ResolvedWorktreeConfig, ResolvedActivityHooks, TowerVersionInfo, TowerLiveness, CommandRequest, CanvasCommand, CanvasCommandRequest, CanvasCommandResult, CanvasCommandClientResult, CanvasCommandErrorCode, DecisionsDocument, DecisionsReadResponse, DecisionsRefusalCode, DecisionsRuleRequest, DecisionsRuleResponse, DecisionsAskRequest, DecisionsAskResponse, DecisionsAnswerRequest, DecisionsAnswerResponse, DecisionsThreadResponse, DecisionsRequestsResponse, DecisionsRequestTrackBody, DecisionsIceBody, DecisionsUniceBody, DecisionRequests, MachineDecisionsReport, SetWorkspaceAddressNameRequest, SetWorkspaceAddressNameResponse, AddressBookResponse, PeerSwitchRequest, PeerSwitchResponse, PeerGrantsResponse, PeerGrantRequest, PeerGrantResponse, PeerRevokeRequest, PeerRevokeResponse, PeerLimitsResponse, PeerTowersResponse, PeerShowResponse, PeerReadName, PeerReadResponse, PeerStatusResponse, PeerLogResponse, RemoteSendAnswer, RemoteSendRefusal, REMOTE_HELD_ON_FAULT_ERROR, REMOTE_REFUSED_ERROR, DIALOG_SHOWING_ERROR, NO_INPUT_BOX_ERROR, MAX_REQUEST_BODY_BYTES, PASTE_IMAGE_MAX_BYTES, MachineManagerState, MachineManagerAction, MachineManagerActionResponse, MachineStatus, TimeReporting, WorkspaceCopyOf, HeldStart, SignInNotChecked, SessionProcessNotEnded, PeerCoordinatorResponse, PeerCoordinatorRequest, PeerCoordinatorAnswerResponse, LaunchChoiceRequest, AgentLaunchFields, NotifyRequest, NotifyResponse, NotificationsResponse, NotificationRefusalCode } from '@cluesmith/codev-types';
import { DEFAULT_TOWER_PORT } from './constants.js';
import type { DecisionsFollowupOpenBody, DecisionsFollowupDoneBody, DecisionsFollowupNewsBody, DecisionsFollowupWriteResponse } from '@cluesmith/codev-types';
import { isRemoteAddress, parseAddress } from './address.js';
import { parseSseText, type SseEnvelope } from './sse.js';

/*
 * `getOverview` returns `OverviewData`, so the subpath carries the contract
 * with the client (issue #1357). `export type` only — erased at build, keeping
 * the zero-runtime-deps posture; the import-boundary test pins the form.
 */
export type { OverviewData } from '@cluesmith/codev-types';

const REQUEST_TIMEOUT_MS = 10000;

/**
 * How long a Machine Manager control may take to answer (Spec 2041): Tower serialises them, so a
 * start can wait behind Tower's own start, and a start spawns the harness's shellper.
 */
const MACHINE_MANAGER_ACTION_TIMEOUT_MS = 60_000;

/**
 * How long a notification to the person may take to answer (Spec 2296): Tower waits 5 seconds for a browser
 * to show it. A call given up sooner would report as failed one that was recorded.
 */
const NOTIFY_PERSON_TIMEOUT_MS = 20_000;

/**
 * How long a send to another Tower may take to answer (Spec 1967). The sending Tower may
 * fetch its peer list to resolve the name, wait for a relay call ahead of this one, and make
 * this one, each bounded by its own 20-second timeout; the margin covers the rest.
 */
const REMOTE_SEND_TIMEOUT_MS = 65_000;

/**
 * How long `afx peer show` may take to answer (Spec 1967): the sending Tower may fetch its
 * peer list to resolve the name, then makes one relay call, each bounded by its own
 * 20-second timeout; the margin covers the rest. A query never waits behind messages.
 */
const PEER_SHOW_TIMEOUT_MS = 45_000;

/** How long the Attention history may take to answer (Spec 2303): the whole log is one answer, every text in it. */
const ATTENTION_HISTORY_TIMEOUT_MS = 120_000;

/**
 * How long a read of another Tower may take to answer (Spec 2125 section 7): the asking Tower may
 * fetch its peer list to resolve the name, then makes one relay call per page, each bounded by its
 * own 20-second timeout. The receiving Tower answers at most ten queries a minute from one peer, so a
 * read of more pages than that ends incomplete by its rate limit: this allows the listing and ten
 * pages, and the margin covers the rest.
 */
const PEER_READ_TIMEOUT_MS = 11 * 20_000 + 5_000;

/** `GET /api/peer/read`'s own code for a workspace name no workspace answers to (Spec 2125); any other `404` there is a Tower without the route. */
const NO_SUCH_AGENT = 'NO_SUCH_AGENT';

/** `POST /api/send`'s code for a refused send to another Tower; the value itself, as the SDK carries no runtime import. */
const REMOTE_REFUSED: typeof REMOTE_REFUSED_ERROR = 'REMOTE_REFUSED';

/** The largest request body Tower reads; mirrored the same way. Past it, Tower drops the request unanswered. */
const TOWER_MAX_REQUEST_BYTES: typeof MAX_REQUEST_BODY_BYTES = 1_048_576;

/**
 * Tower's paste-image limit (#2161). A mirror, as this package loads nothing from codev-types at
 * runtime: the type pins it to codev-types' PASTE_IMAGE_MAX_BYTES, so the build fails if they
 * drift. The message matches codev-types' pasteImageTooLargeMessage (pinned by a test).
 */
const PASTE_IMAGE_LIMIT_BYTES: typeof PASTE_IMAGE_MAX_BYTES = 10_485_760;
function pasteImageTooLargeMessage(bytes: number): string {
  const mb = Math.ceil((bytes / (1024 * 1024)) * 10) / 10;
  return `Image too large: ${mb.toFixed(1)} MB, and the limit is ${PASTE_IMAGE_LIMIT_BYTES / (1024 * 1024)} MB`;
}

/** `sendMessage`'s code for a send it did not make: its request is larger than Tower reads. */
const REQUEST_TOO_LARGE = 'REQUEST_TOO_LARGE';

/** `POST /api/send`'s code for a message stored and held on the sending Tower but not sent now; mirrored the same way. */
const REMOTE_HELD_ON_FAULT: typeof REMOTE_HELD_ON_FAULT_ERROR = 'REMOTE_HELD_ON_FAULT';
/** Issue #2146: an ESC or interrupt Tower refused to write into a dialog only a person answers. */
const DIALOG_SHOWING: typeof DIALOG_SHOWING_ERROR = 'DIALOG_SHOWING';
/** Issue #2300: an interrupt Tower refused because it saw no input box to write the message in. */
const NO_INPUT_BOX: typeof NO_INPUT_BOX_ERROR = 'NO_INPUT_BOX';
/** Refusals whose words are whole as Tower wrote them. */
const KEYS_REFUSED: readonly string[] = [DIALOG_SHOWING, NO_INPUT_BOX];

/** Is `to` an address that names a Tower? Text that is not an address is not, and Tower refuses it. */
function namesATower(to: string): boolean {
  const parsed = parseAddress(to);
  return parsed.ok && isRemoteAddress(parsed.address);
}

/** The refusal fields of a `REMOTE_REFUSED` answer, each only if it has its type. */
function readRemoteRefusal(body: Record<string, unknown> | undefined): RemoteSendRefusal | undefined {
  if (body === undefined) return undefined;
  const { refusedBy, reason, retryAfterSec, mailboxId, peer, detail } = body;
  if (refusedBy !== 'this-tower' && refusedBy !== 'cloud' && refusedBy !== 'peer') return undefined;
  if (typeof reason !== 'string') return undefined;
  return {
    refusedBy,
    reason,
    retryAfterSec: typeof retryAfterSec === 'number' ? retryAfterSec : null,
    mailboxId: typeof mailboxId === 'string' ? mailboxId : null,
    peer: typeof peer === 'string' ? peer : null,
    detail: typeof detail === 'string' ? detail : null,
  };
}

/** The `remote` part of an answer from a send to another Tower, each field only if it has its type. */
function readRemoteAnswer(remote: unknown): RemoteSendAnswer | undefined {
  if (typeof remote !== 'object' || remote === null) return undefined;
  const { peer, heldWhere, ahead, duplicate, detail } = remote as Record<string, unknown>;
  if (typeof peer !== 'string') return undefined;
  return {
    peer,
    ...(heldWhere === 'recipient' || heldWhere === 'this-tower' ? { heldWhere } : {}),
    ...(typeof ahead === 'number' ? { ahead } : {}),
    ...(typeof duplicate === 'boolean' ? { duplicate } : {}),
    ...(typeof detail === 'string' ? { detail } : {}),
  };
}

/**
 * The command-relay route. Mirrors `COMMAND_ROUTE` in `@cluesmith/codev-types`
 * (the provider side) rather than importing it: the sdk's zero-runtime-deps
 * contract keeps codev-types type-only, and the mirror is one string literal.
 * Recorded in issue #1189; the boundary test enforces the type-only rule.
 */
export const COMMAND_ROUTE = '/api/command';

/**
 * The canvas command channel (spec 1401). Mirrored from `@cluesmith/codev-types` for the same
 * reason as `COMMAND_ROUTE` above.
 *
 * Separate from the command relay on purpose: that one broadcasts a verb and answers `ok`
 * regardless, while this one resolves a single target view and reports which — or that none is
 * open, which is the whole point of the channel.
 */
export const CANVAS_COMMAND_ROUTE = '/api/canvas/command';
/** Host-side view lifecycle: register, heartbeat, unregister. */
export const CANVAS_VIEWS_ROUTE = '/api/canvas/views';

/** The liveness route (#1977). Mirrored from `@cluesmith/codev-types` for the same reason as `COMMAND_ROUTE`. */
export const TOWER_LIVENESS_ROUTE = '/health/live';

/**
 * The failure codes Tower itself can answer with. Mirrored from `CanvasCommandErrorCode` (the
 * sdk keeps codev-types type-only), and pinned to it by the assertion below so a code added to
 * the contract cannot silently go unrecognized here — an unrecognized code is treated as an
 * unreadable answer, which would turn a real Tower verdict into a spurious `unreachable`.
 */
const CANVAS_WIRE_ERROR_CODES = ['no-canvas', 'invalid-request'] as const;

/** Fails to instantiate unless the mirror above covers the contract exactly. */
type AssertTrue<T extends true> = T;
type _WireCodesMatchContract = AssertTrue<
  [Exclude<CanvasCommandErrorCode, (typeof CANVAS_WIRE_ERROR_CODES)[number]>] extends [never]
    ? true
    : false
>;

/**
 * Validate a canvas command response against the wire contract.
 *
 * Checking only for an `ok` field would let `{ok:true}` with no target, or a failure carrying an
 * unknown code, pass through as a typed result — the caller would then read `target.viewId` off
 * undefined, or switch on a code that is not in its union. A response we cannot fully verify is
 * not a verdict, so it is reported as unreadable instead.
 */
function parseCanvasCommandResult(body: unknown): CanvasCommandResult | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;

  if (raw.ok === true) {
    const target = raw.target as Record<string, unknown> | undefined;
    if (!target || typeof target !== 'object') return null;
    if (typeof target.viewId !== 'string' || typeof target.file !== 'string') return null;
    return { ok: true, target: { viewId: target.viewId, file: target.file } };
  }

  if (raw.ok === false) {
    if (typeof raw.code !== 'string') return null;
    if (!(CANVAS_WIRE_ERROR_CODES as readonly string[]).includes(raw.code)) return null;
    let error = 'Canvas command failed';
    if (typeof raw.error === 'string') error = raw.error;
    return { ok: false, code: raw.code as CanvasCommandErrorCode, error };
  }

  return null;
}

// ── Types ──────────────────────────────────────────────────────

/**
 * All terminal kinds Tower can host. Used wherever a terminal is created or
 * enumerated. `'dev'` is the ephemeral dev-server PTY spawned by `afx dev`;
 * it is intentionally kept out of SQLite by the runtime filter at
 * `tower-routes.ts` (search for `['builder', 'shell'].includes(body.type)`).
 */
export type TerminalType = 'architect' | 'builder' | 'shell' | 'dev' | 'machine-manager';

export interface TowerWorkspace {
  path: string;
  name: string;
  active: boolean;
  proxyUrl: string;
  terminals: number;
  /**
   * Spec 2104 (C1): the original this workspace is a copy of, until `afx workspace cutover`;
   * null for a workspace that is not a copy. Absent from a Tower that predates it.
   */
  copyOf?: WorkspaceCopyOf | null;
}

export interface TowerWorkspaceStatus {
  path: string;
  name: string;
  active: boolean;
  /** Spec 2178 (R7): an `architect` entry also carries its launch fields; absent from an older Tower. */
  terminals: Array<AgentLaunchFields & {
    type: TerminalType;
    id: string;
    label: string;
    url: string;
    active: boolean;
    /**
     * Spec 786 Phase 5: when `type === 'architect'`, the architect's stable
     * name (`'main'` or a sibling). Older clients ignore this field.
     */
    architectName?: string;
    /**
     * Spec 786 Phase 5: live process ID from Tower's in-memory `PtySession`,
     * surfaced for `afx status`. Not persisted in `state.db.architect` (the
     * row stores `pid: 0` — see state.ts:79, :103), so this field is only
     * available when Tower is running.
     */
    pid?: number;
    /**
     * Spec 786 Phase 5: port assigned to the architect terminal, if any.
     * Same Tower-only constraint as `pid`.
     */
    port?: number;
    /**
     * Spec 786 Phase 5: the actual PtySession id. The `id` field above
     * carries the tab identifier (`'architect'` or `'architect:<name>'`) per
     * Spec 761's deep-link convention; this field exposes the underlying
     * session id so consumers like `afx status` can show it for terminal-
     * attach correlation. Optional for backward compat with older clients
     * that only emit `id`.
     */
    terminalId?: string;
  }>;
  /**
   * Spec 2104 (C1): the original this workspace is a copy of, until `afx workspace cutover`;
   * null for a workspace that is not a copy. Absent from a Tower that predates it.
   */
  copyOf?: WorkspaceCopyOf | null;
  /**
   * Spec 2104 (S1): its architects Tower holds back because their harness reports signed out,
   * one per architect. Absent from a Tower that predates it.
   */
  heldForSignIn?: HeldStart[];
  /**
   * Spec 2178: its architects that have yet to start on their launch, and what each waits for.
   * Absent from a Tower that predates it.
   */
  architectsNotStarted?: ArchitectNotStarted[];
  /**
   * Spec 2104 (S1): its architects Tower started without a sign-in check, because their command
   * names no harness Codev knows. Absent from a Tower that predates it.
   */
  signInNotChecked?: SignInNotChecked[];
}

export interface TowerHealth {
  status: 'healthy' | 'degraded';
  /**
   * Readiness (#997): true once the startup terminal-session reconcile has
   * completed. Distinct from `status` (process liveness) — after a Tower
   * restart, `/api/state` only reflects the full role→terminalId mapping once
   * `ready` is true. Optional for back-compat with older Tower builds that
   * predate the field.
   */
  ready?: boolean;
  uptime: number;
  activeWorkspaces: number;
  totalWorkspaces: number;
  memoryUsage: number;
  /**
   * Issue #1227: total RSS (KB) of every shellper process in this Tower
   * instance's scope plus their direct children — the real OS-level memory
   * cost of the process fleet, as opposed to `memoryUsage` (Tower's own V8
   * heap). Includes not-yet-swept husks, since the point is surfacing the
   * true cost regardless of registration state. Omitted (not `undefined`)
   * when the underlying `ps` scan or DB read fails — a fleet-accounting
   * hiccup never fails `/health` itself. Optional for back-compat with older
   * Tower builds that predate the field.
   */
  fleetRssKb?: number;
  /**
   * Issue #1227: count of in-scope shellper processes not currently tracked
   * in `terminal_sessions` — a lighter, ungated signal than the husk-sweep
   * predicate (no childless/aged requirement), purely informational. Same
   * omit-on-failure and back-compat notes as `fleetRssKb`.
   */
  unregisteredShellperCount?: number;
  timestamp: string;
}

/**
 * One liveness probe, classified (#1901). `not-running`: the connection was refused, so
 * nothing is listening. `unresponsive`: something accepted the connection but did not answer
 * healthily; `error` carries the reason and `route` the route that went unanswered.
 * `liveness` is absent when a Tower from before the liveness route (#1977) answered `/health`.
 */
export type TowerHealthProbe =
  | { state: 'running'; liveness?: TowerLiveness }
  | { state: 'not-running' }
  | { state: 'unresponsive'; error: string; route: string };

/** Issue #1227: a shellper the husk sweep would reap (or has reaped). */
export interface HuskCandidate {
  pid: number;
  rssKb: number;
  /** Milliseconds since the shellper process started, or null if undeterminable. */
  ageMs: number | null;
}

export interface HuskPreview {
  candidates: HuskCandidate[];
  /** The grace period (ms) that gated this preview — same value the sweep itself uses. */
  graceMs: number;
}

export interface HuskSweepResult {
  swept: number;
  pids: number[];
}

/**
 * `pasteImage`'s result. `code: 'image-too-large'`: the image is over PASTE_IMAGE_MAX_BYTES and was
 * refused before any request was made (#2161); `error` says so in words a person can read.
 */
export interface PasteImageResult {
  ok: boolean;
  path?: string;
  error?: string;
  code?: 'image-too-large';
}

export interface TowerTunnelStatus {
  registered: boolean;
  state: string;
  uptime: number | null;
  towerId: string | null;
  /** The cloud's slug: the routing identity in `/t/<slug>/` (Issue #1871). */
  towerName: string | null;
  displayName?: string | null;
  serverUrl: string | null;
  accessUrl: string | null;
  /** Set when the cloud rejected the key after it had connected (Issue #1871). */
  deregisteredAt?: string;
  /**
   * Why the cloud connection is down, while it is: the last attempt's failure, e.g. the
   * remote-messaging switch unreadable from global.db (Spec 1967). `null` when connected.
   * Absent from a Tower that predates it.
   */
  lastFailure?: string | null;
  /**
   * Issue #2180: connections in a row the service closed within a minute of sign-in, and when
   * the first signed in (ISO); null while the link is not flapping. Absent from a Tower that
   * predates it.
   */
  flapping?: { closes: number; since: string } | null;
  /**
   * Issue #2180: since when another Tower's sign-in displaced this one (ISO), and the slow
   * retries it has made since; null once a connection lasts, or never displaced.
   */
  displaced?: { since: string; tries: number } | null;
  /** When the client tries to connect next (ISO), while it waits to; null otherwise. */
  nextAttemptAt?: string | null;
  /**
   * Issue #2180: what is wrong with the cloud connection, in words and with the remedy (displaced,
   * rate limited, flapping); null when nothing is. Absent from a Tower that predates it.
   */
  notice?: string | null;
  /**
   * Issue #2113: this Tower's reporting of the owner's time to Codev Cloud, while it is on; null
   * while it is off. Absent from a Tower that predates it.
   */
  timeReporting?: TimeReporting | null;
}

/** Longer than the 8 s a retry's answer waits for its attempt (issue #2193). */
const TUNNEL_RETRY_TIMEOUT_MS = 20_000;

/**
 * Issue #2193: the answer to a retry of the cloud connection, `POST /api/tunnel/connect` with no
 * body. `tried` is false when nothing was tried (already connected or signing in); it is absent,
 * with only `state`, when the Tower had no connection of its own to retry and started a new one.
 */
export interface TowerTunnelRetry {
  success: boolean;
  tried?: boolean;
  state: string;
  lastFailure?: string | null;
  /** As `TowerTunnelStatus.flapping`. */
  flapping?: { closes: number; since: string } | null;
  /** As `TowerTunnelStatus.displaced`. */
  displaced?: { since: string; tries: number } | null;
  nextAttemptAt?: string | null;
  notice?: string | null;
}

export interface TowerStatus {
  instances?: Array<{ workspaceName: string; running: boolean; terminals: unknown[] }>;
  /** The Machine Manager's state (Spec 2041). Absent from a Tower that predates it. */
  machineManager?: MachineManagerState;
}

export interface TowerTerminal {
  id: string;
  pid: number;
  cols: number;
  rows: number;
  label: string;
  status: 'running' | 'exited';
  createdAt: string;
  wsPath: string;
  /**
   * Epoch ms of the last PTY output (Spec 1273). Lets a client measure output
   * quiescence — an agent mid-turn emits continuously, so a stretch with no
   * advance means the turn ended. Optional: terminals served by an older Tower
   * omit it, and a consumer that needs it must say so rather than assume 0.
   */
  lastDataAt?: number;
  /**
   * Whether input can actually reach the process right now (Spec 1273).
   *
   * Distinct from `status`, and they disagree in the case that matters: a
   * session whose shellper connection died reports `status: 'running'` while
   * every write to it is dropped (#1198). Optional for the same reason
   * `lastDataAt` is — an older Tower omits it, and a consumer that needs it
   * must handle absence rather than assume `false`.
   */
  writable?: boolean;
  /**
   * Set only on the answer to creating a builder whose mail Tower will hold `no-profile`
   * (Issue #2083): one line naming what it cannot identify and the setting that fixes it, for
   * the client to show the person who started the builder.
   */
  mailNotice?: string;
}

// ── Client Options ─────────────────────────────────────────────

/**
 * The answer of a decisions route (Spec 1819), or why there was none. Never thrown:
 * - `verdict`: Tower answered with a decisions body, a document or a refusal with its `code` and
 *   `message`, whatever the HTTP status;
 * - `unreachable`: no answer at all (Tower down, a timeout, a reset);
 * - `unreadable`: an answer that is not a decisions body, such as a 401's plain text.
 */
export type DecisionsRouteResult<T> =
  | { kind: 'verdict'; status: number; verdict: T }
  | { kind: 'unreachable'; error: string }
  | { kind: 'unreadable'; status: number };

/** A decisions route's refusal: its machine `code` and the message the owner reads. */
export interface DecisionsRefusal {
  ok: false;
  code: DecisionsRefusalCode;
  message: string;
}

/**
 * The answer of the decisions image route (#1938): the image's bytes and type, Tower's refusal,
 * or why there was none (as in {@link DecisionsRouteResult}). Never thrown.
 */
export type DecisionImageRouteResult =
  | { kind: 'image'; bytes: Uint8Array; contentType: string }
  | { kind: 'verdict'; status: number; verdict: DecisionsRefusal }
  | { kind: 'unreachable'; error: string }
  | { kind: 'unreadable'; status: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** A decisions refusal body, or null. */
function asDecisionsRefusal(body: unknown): DecisionsRefusal | null {
  if (isRecord(body) && body.ok === false && typeof body.code === 'string' && typeof body.message === 'string') {
    return { ok: false, code: body.code as DecisionsRefusalCode, message: body.message };
  }
  return null;
}

/**
 * A decisions document or refusal body, checked as far as the dashboard checks it (the document's
 * `version` and `items`), or null.
 */
function asDecisionsVerdict(body: unknown): DecisionsReadResponse | null {
  if (isRecord(body) && body.ok === true) {
    const doc = body['document'];
    if (isRecord(doc) && typeof doc.version === 'string' && Array.isArray(doc.items)) {
      return { ok: true, document: doc as unknown as DecisionsDocument };
    }
    return null;
  }
  return asDecisionsRefusal(body);
}

/** A thread or refusal body, checked as far as its readers rely on it, or null. */
function asThreadVerdict(body: unknown): DecisionsThreadResponse | null {
  if (isRecord(body) && body.ok === true) {
    const thread = body['thread'];
    if (isRecord(thread) && typeof thread.id === 'string' && typeof thread.open === 'boolean' && Array.isArray(thread.qa)) {
      return { ok: true, thread: thread as unknown as Extract<DecisionsThreadResponse, { ok: true }>['thread'] };
    }
    return null;
  }
  return asDecisionsRefusal(body);
}

/**
 * An answer's body (Spec 2269): for an item, the document; for a request, which the document does
 * not carry, the request's thread; or a refusal. Null for anything else.
 */
function asAnswerVerdict(body: unknown): DecisionsAnswerResponse | null {
  return asDecisionsVerdict(body) ?? asThreadVerdict(body);
}

/** The Attention history or a refusal body (Spec 2303), checked as far as its readers rely on it, or null. */
function asHistoryVerdict(body: unknown): AttentionHistoryResponse | null {
  if (!isRecord(body)) return null;
  if (body.ok === true && Array.isArray(body.entries) && typeof body.more === 'boolean') return body as unknown as AttentionHistoryResponse;
  if (body.ok === false && typeof body.code === 'string' && typeof body.message === 'string') return body as unknown as AttentionHistoryResponse;
  return null;
}

/** A workspace's open requests or a refusal body (Spec 2269), checked as far as its readers rely on it, or null. */
function asRequestsVerdict(body: unknown): DecisionsRequestsResponse | null {
  if (isRecord(body) && body.ok === true) {
    const requests = body['requests'];
    if (isRecord(requests) && Array.isArray(requests.open) && typeof requests.workspaceName === 'string'
      && (requests.to === null || typeof requests.to === 'string')) {
      return { ok: true, ...(typeof body.id === 'string' ? { id: body.id } : {}), requests: requests as unknown as DecisionRequests };
    }
    return null;
  }
  return asDecisionsRefusal(body);
}

function asFollowupWriteVerdict(body: unknown): DecisionsFollowupWriteResponse | null {
  if (isRecord(body) && body.ok === true && typeof body.id === 'string') return { ok: true, id: body.id };
  return asDecisionsRefusal(body);
}

export interface TowerClientOptions {
  port?: number;
  host?: string;
  /**
   * Injectable auth key provider. Defaults to no auth (requests carry no
   * `codev-tower-key` header). Consumers entitled to the local key inject a
   * reader; see the module header for the per-environment profiles.
   */
  getAuthKey?: () => string | null;
  /**
   * Injectable transport (the test seam and the environment seam). Defaults
   * to the global fetch, which exists in browsers, Node 18+, and React Native.
   */
  fetchFn?: typeof fetch;
  /**
   * How long one request may wait for Tower's answer, in ms. Defaults to 10 000. A test against
   * a deliberately stalled server sets it short (#1901).
   */
  requestTimeoutMs?: number;
}

// ── Client ─────────────────────────────────────────────────────

import { encodeWorkspacePath } from './workspace.js';

/**
 * Whether a fetch failure was a refused TCP connection: nothing was listening, so the
 * request provably never reached Tower. Node's fetch reports it as `fetch failed` with the
 * `ECONNREFUSED` on `err.cause`, which a check of `err.message` alone never sees (#1950).
 *
 * `localhost` resolves to both `::1` and `127.0.0.1`, and when every address fails Node's cause
 * is an AggregateError whose `code` is copied from the FIRST attempt only. So each attempt is
 * judged (#1901): the connection counts as refused when at least one attempt was refused and
 * every other one also failed before reaching a server (an unreachable `::1` on a machine with
 * broken IPv6, say). A refused `::1` must not mask a `127.0.0.1` that was reached and then
 * failed, such as a reset.
 */
const NEVER_REACHED_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL']);

function isConnectionRefused(err: unknown): boolean {
  if (!(err instanceof Error)) return String(err).includes('ECONNREFUSED');
  const cause = (err as { cause?: { code?: unknown; message?: unknown; errors?: unknown } }).cause;
  if (Array.isArray(cause?.errors) && cause.errors.length > 0) {
    const codes = cause.errors.map((attempt) => (attempt as { code?: unknown } | null)?.code);
    return codes.includes('ECONNREFUSED') && codes.every((code) => typeof code === 'string' && NEVER_REACHED_CODES.has(code));
  }
  return (
    err.message.includes('ECONNREFUSED') ||
    cause?.code === 'ECONNREFUSED' ||
    (typeof cause?.message === 'string' && cause.message.includes('ECONNREFUSED'))
  );
}

/**
 * Extract a human-facing error string from a Tower error response body (#1333).
 *
 * Tower error responses carry a machine `error` code and, for many cases, a
 * human-readable `message` explaining *why* (e.g. the builder spoofing guard:
 * "builder <id> may only address its own spawning architect"). The previous
 * extraction preferred the bare code and discarded the message, so the CLI
 * surfaced an opaque `NOT_FOUND` with no reason. Surface the descriptive
 * message when present, keeping the code as a parenthetical suffix so both the
 * human reason and the machine code reach the caller. Falls back to the code
 * alone, then to the raw (non-JSON) body text.
 */
function extractTowerError(text: string): string {
  try {
    const json = JSON.parse(text) as { error?: unknown; message?: unknown };
    const code = typeof json.error === 'string' ? json.error : undefined;
    const detail = typeof json.message === 'string' ? json.message : undefined;
    return detail && code && detail !== code
      ? `${detail} (${code})`
      : detail || code || text;
  } catch {
    return text;
  }
}

/**
 * The machine-readable code of a Tower error body (`{ error: 'REFUSED', message }`), when
 * it has one. {@link extractTowerError} folds the code into the text for people; a caller
 * that must act on WHICH failure it was reads this, and never matches the text.
 */
function extractTowerErrorCode(text: string): string | undefined {
  try {
    const json = JSON.parse(text) as { error?: unknown };
    return typeof json.error === 'string' ? json.error : undefined;
  } catch {
    return undefined;
  }
}

/** A Tower error body as an object, when it is one. */
function extractTowerErrorBody(text: string): Record<string, unknown> | undefined {
  try {
    const json: unknown = JSON.parse(text);
    return typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True for the answer a Tower gives to a route it does not have: its catch-all 404, which
 * is plain text and so carries no code. Asked only of routes whose own 404s carry one
 * (or that never answer 404), where it means the Tower is older than this client.
 */
function isUnknownRoute(result: { status: number; errorCode?: string }): boolean {
  return result.status === 404 && result.errorCode === undefined;
}

/** A failed Machine Manager request, said the way the address-book read says it. */
/**
 * A Machine Manager call that failed. `unanswered`: Tower gave no answer (not running, or timed
 * out); `notRunning`, with it: the connection was refused, so Tower is provably not running.
 */
export type MachineManagerFailure = { ok: false; error: string; unknownRoute?: true; unanswered?: true; notRunning?: true };

function machineManagerFailure(result: { status: number; error?: string; errorCode?: string; connectionRefused?: boolean }): MachineManagerFailure {
  const failure = { ok: false as const, error: result.error ?? `Tower answered ${result.status}` };
  if (isUnknownRoute(result)) return { ...failure, unknownRoute: true };
  if (result.connectionRefused) return { ...failure, unanswered: true, notRunning: true };
  return result.status === 0 ? { ...failure, unanswered: true } : failure;
}

/** A notifications call that failed (Spec 2296). `code` and `retryAt` are Tower's, when it refused. */
export type NotificationsFailure = MachineManagerFailure & { code?: NotificationRefusalCode; retryAt?: string };

function notificationsFailure(result: TowerRequestResult<unknown>): NotificationsFailure {
  const { code, retryAt } = result.errorBody ?? {};
  return {
    ...machineManagerFailure(result),
    ...(typeof code === 'string' ? { code: code as NotificationRefusalCode } : {}),
    ...(typeof retryAt === 'string' ? { retryAt } : {}),
  };
}

/** What {@link TowerClient.request} returns. */
export interface TowerRequestResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  errorCode?: string;
  /** A failed answer's body, when it was a JSON object. */
  errorBody?: Record<string, unknown>;
  connectionRefused?: boolean;
}

/** A refused or unanswered call to a peer route (Spec 1967). */
export interface PeerRouteFailure {
  ok: false;
  /** The HTTP status; 0 when no answer came. */
  status: number;
  error: string;
  errorCode?: string;
  /** The Tower has no peer routes, or not this one: it is older than this client. */
  unknownRoute?: true;
  /** Beside a refused read (Spec 2125): the other Tower's own words, when it gave any. */
  detail?: string;
  /**
   * Beside a refused `afx peer show` (`REMOTE_REFUSED`): who refused it, its reason code and the
   * Tower's name, when Tower's answer carried them (Issue #2263). `mailboxId` and `detail` are null.
   */
  refusal?: RemoteSendRefusal;
  /** Nothing is listening on the Tower's port. */
  notRunning?: true;
}

/** What a peer route call returns. */
export type PeerRouteResult<T> = { ok: true; result: T } | PeerRouteFailure;

/**
 * A Tower from before the liveness route (#1977) answers it 404, or 401 to a client without the
 * key, since the route is not on its public list. Either way its `/health` is the one to ask.
 */
function lacksLivenessRoute(result: { status: number }): boolean {
  return result.status === 404 || result.status === 401;
}

/**
 * What is wrong with a liveness body, or null when it is a whole {@link TowerLiveness}. Every
 * field is checked, so a `{ status: 'healthy' }` from something that is not this Tower's route
 * is never handed on as a version.
 */
function livenessProblem(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return `body is ${JSON.stringify(data)}`;
  const body = data as Record<string, unknown>;
  if (body.status !== 'healthy') return `status is ${JSON.stringify(body.status)}`;
  if (typeof body.version !== 'string' || body.version === '') return `version is ${JSON.stringify(body.version)}`;
  if (typeof body.startedAt !== 'string' || Number.isNaN(Date.parse(body.startedAt))) {
    return `startedAt is ${JSON.stringify(body.startedAt)}`;
  }
  if (!Number.isInteger(body.schemaVersion) || (body.schemaVersion as number) < 1) {
    return `schemaVersion is ${JSON.stringify(body.schemaVersion)}`;
  }
  return null;
}

/** One answer to a liveness or `/health` request, classified as a {@link TowerHealthProbe}. */
function classifyProbe(
  result: { ok: boolean; status: number; data?: unknown; error?: string; connectionRefused?: boolean },
  route: string,
): TowerHealthProbe {
  const status = typeof result.data === 'object' && result.data !== null ? (result.data as { status?: unknown }).status : undefined;
  if (result.ok && status === 'healthy') return { state: 'running' };
  if (result.connectionRefused) return { state: 'not-running' };
  if (result.status === 0) return { state: 'unresponsive', route, error: result.error ?? 'no response' };
  if (!result.ok) return { state: 'unresponsive', route, error: `HTTP ${result.status}: ${result.error}` };
  return { state: 'unresponsive', route, error: `reported status ${JSON.stringify(status)}` };
}

export class TowerClient {
  private readonly baseUrl: string;
  private readonly getAuthKey: () => string | null;
  private readonly fetchFn: typeof fetch;
  private readonly requestTimeoutMs: number;

  constructor(portOrOptions?: number | TowerClientOptions) {
    let options: TowerClientOptions;
    if (typeof portOrOptions === 'number') {
      options = { port: portOrOptions };
    } else {
      options = portOrOptions ?? {};
    }
    const host = options.host ?? 'localhost';
    const port = options.port ?? DEFAULT_TOWER_PORT;
    this.baseUrl = `http://${host}:${port}`;
    this.getAuthKey = options.getAuthKey ?? (() => null);
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  /**
   * `connectionRefused` is set only when the connection was refused: the request provably
   * never reached Tower, so resending it cannot duplicate anything (#1950). A timeout or a
   * reset leaves it unset — that request may have arrived.
   */
  async request<T>(
    path: string,
    options: RequestInit = {},
    timeoutMs: number = this.requestTimeoutMs,
  ): Promise<TowerRequestResult<T>> {
    try {
      const authKey = this.getAuthKey();
      const headers: Record<string, string> = {
        ...options.headers as Record<string, string>,
        'Content-Type': 'application/json',
      };
      if (authKey) {
        headers['codev-tower-key'] = authKey;
      }

      const response = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...options,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const text = await response.text();
        const error = extractTowerError(text);
        const errorCode = extractTowerErrorCode(text);
        const errorBody = extractTowerErrorBody(text);
        return {
          ok: false,
          status: response.status,
          error,
          ...(errorCode === undefined ? {} : { errorCode }),
          ...(errorBody === undefined ? {} : { errorBody }),
        };
      }

      if (response.status === 204) {
        return { ok: true, status: 204 };
      }

      const data = (await response.json()) as T;
      return { ok: true, status: response.status, data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isConnectionRefused(err)) {
        return { ok: false, status: 0, error: 'Tower not running', connectionRefused: true };
      }
      if (message.includes('timeout')) {
        return { ok: false, status: 0, error: 'Request timeout' };
      }
      // Node's fetch says only `fetch failed`; the reason (ECONNRESET, …) is on the cause (#1901).
      const causeCode = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
      return { ok: false, status: 0, error: typeof causeCode === 'string' ? `${message}: ${causeCode}` : message };
    }
  }

  /**
   * Probe Tower's liveness once and say why it failed, not just that it did (#1901). Only a
   * refused connection means nothing is listening; a timeout, a reset, an error status or an
   * unreadable body all come from something that accepted the connection, which under load is
   * usually a live Tower whose event loop is starved. Retrying, and wording the result for a
   * person, is the caller's policy.
   *
   * Asks the liveness route, which costs Tower nothing (#1977), and `/health` only when a Tower
   * from before that route answers that it has none.
   */
  async probeHealth(): Promise<TowerHealthProbe> {
    const live = await this.request<unknown>(TOWER_LIVENESS_ROUTE);
    if (lacksLivenessRoute(live)) return classifyProbe(await this.request<TowerHealth>('/health'), '/health');
    if (!live.ok) return classifyProbe(live, TOWER_LIVENESS_ROUTE);
    const problem = livenessProblem(live.data);
    if (problem !== null) return { state: 'unresponsive', route: TOWER_LIVENESS_ROUTE, error: `malformed liveness body: ${problem}` };
    return { state: 'running', liveness: live.data as TowerLiveness };
  }

  /**
   * Tower's version from the liveness route (#1977), at no cost to Tower. `unknownRoute` is set
   * when the Tower is older than the route, with or without the key; `unanswered` when nothing
   * answered at all (timeout, reset, refused), which says nothing about which Tower it is. A
   * malformed body is a failure with neither flag.
   */
  async getLiveness(): Promise<
    { ok: true; liveness: TowerLiveness } | { ok: false; error: string; unknownRoute?: true; unanswered?: true }
  > {
    const result = await this.request<unknown>(TOWER_LIVENESS_ROUTE);
    if (result.ok) {
      const problem = livenessProblem(result.data);
      if (problem === null) return { ok: true, liveness: result.data as TowerLiveness };
      return { ok: false, error: `malformed liveness body: ${problem}` };
    }
    const failure = { ok: false as const, error: result.error ?? `Tower answered ${result.status}` };
    if (isUnknownRoute(result)) return { ...failure, unknownRoute: true };
    // An older Tower answers a keyless client 401, the route not being on its public list. Its
    // `/health` is public, so a healthy answer there says which Tower it is; a refused Host
    // header, the only 401 a current Tower gives this route, refuses `/health` too.
    if (result.status === 401) {
      const health = await this.request<TowerHealth>('/health');
      if (health.ok && health.data?.status === 'healthy') return { ...failure, unknownRoute: true };
    }
    return result.status === 0 ? { ...failure, unanswered: true } : failure;
  }

  async isRunning(): Promise<boolean> {
    return (await this.probeHealth()).state === 'running';
  }

  async getHealth(): Promise<TowerHealth | null> {
    const result = await this.request<TowerHealth>('/health');
    return result.ok ? result.data! : null;
  }

  /**
   * Probe the *running* Tower process's version (#983, `GET /api/version`).
   *
   * Returns the raw request result rather than a bare `TowerVersionInfo | null`
   * so the caller can tell the cases apart: `status === 404` means the Tower is
   * too old to expose the endpoint (a divergence signal in its own right),
   * while `status === 0` means unreachable. Keeping that distinction here would
   * bake preflight policy into the wire client — the VS Code preflight owns the
   * interpretation.
   */
  async getVersion(): Promise<{ ok: boolean; status: number; data?: TowerVersionInfo; error?: string }> {
    return this.request<TowerVersionInfo>('/api/version');
  }

  /**
   * Issue #1227: preview which shellpers the husk sweep would reap, without
   * killing anything. Backs `afx tower sweep-husks`'s default (no-flags) mode.
   */
  async findHuskCandidates(): Promise<HuskPreview | null> {
    const result = await this.request<HuskPreview>('/api/shellpers/husks');
    return result.ok ? result.data! : null;
  }

  /**
   * Issue #1227: actually reap the current husk candidates. Backs `afx tower
   * sweep-husks --apply`.
   */
  async sweepHusks(): Promise<HuskSweepResult | null> {
    const result = await this.request<HuskSweepResult>('/api/shellpers/husks/sweep', { method: 'POST' });
    return result.ok ? result.data! : null;
  }

  async listWorkspaces(): Promise<TowerWorkspace[]> {
    const result = await this.request<{ workspaces: TowerWorkspace[] }>('/api/workspaces');
    return result.ok ? result.data!.workspaces : [];
  }

  /**
   * `mailNotices` (Issue #2083): one line per architect this activation started whose mail Tower
   * will hold `no-profile`, naming the setting that fixes it — for the caller to show.
   * `copyOf` (Spec 2104 C1): the original the workspace is a copy of, null when it is not one,
   * absent from a Tower that predates it.
   * `pendingTrustOffer` (Spec 2104 F2): the paths of a trust offer still waiting for the person's
   * answer, null when there is none, absent from a Tower that predates it.
   * `held` (Spec 2104 S1): the architects Tower did not start because their harness reports signed
   * out, one per architect; absent from a Tower that predates it.
   * `launchNotices` (Spec 2178): one line per architect started on the workspace default because its
   * row had no launch record (R6), started on another harness than it last ran, not started because
   * its recorded launch cannot run, or `main` not on the current default (R5); absent from a Tower
   * that predates it.
   *
   * `mainLaunch` (Spec 2178 R2) is what to start `main` on. A Tower that predates profiles ignores
   * it, so the caller confirms the Tower supports them first (R11, `getLiveness`).
   */
  async activateWorkspace(
    workspacePath: string,
    opts: { mainLaunch?: LaunchChoiceRequest } = {},
  ): Promise<{
    ok: boolean; adopted?: boolean; error?: string; mailNotices?: string[]; copyOf?: WorkspaceCopyOf | null; pendingTrustOffer?: string[] | null; held?: HeldStart[];
    signInNotChecked?: SignInNotChecked[]; launchNotices?: string[];
  }> {
    const encoded = encodeWorkspacePath(workspacePath);
    const result = await this.request<{
      success: boolean; adopted?: boolean; error?: string; mailNotices?: string[]; copyOf?: WorkspaceCopyOf | null; pendingTrustOffer?: string[] | null; held?: HeldStart[];
      signInNotChecked?: SignInNotChecked[]; launchNotices?: string[];
    }>(
      `/api/workspaces/${encoded}/activate`,
      opts.mainLaunch
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mainLaunch: opts.mainLaunch }) }
        : { method: 'POST' },
    );

    if (!result.ok) {
      return { ok: false, error: result.error };
    }

    return {
      ok: result.data?.success ?? true,
      adopted: result.data?.adopted,
      error: result.data?.error,
      mailNotices: result.data?.mailNotices,
      copyOf: result.data?.copyOf,
      pendingTrustOffer: result.data?.pendingTrustOffer,
      held: result.data?.held,
      signInNotChecked: result.data?.signInNotChecked,
      launchNotices: result.data?.launchNotices,
    };
  }

  /**
   * Register a new named architect terminal in an active workspace (Spec 755).
   *
   * Without `name`, Tower auto-assigns the next available `architect-<N>`
   * (smallest unused integer ≥ 2). With `name`, the value is validated against
   * `[a-z][a-z0-9-]*` (max 64 chars) and rejected with a 4xx if the name is
   * already in use or malformed.
   *
   * `launch` (Spec 2178 R2) is what to start it on. A Tower that predates profiles ignores it, so
   * the caller confirms the Tower supports them first (R11, `getLiveness`).
   */
  async addArchitect(
    workspacePath: string,
    name?: string,
    launch?: LaunchChoiceRequest,
  ): Promise<{
    ok: boolean; name?: string; terminalId?: string; error?: string; mailNotice?: string; held?: HeldStart; signInNotChecked?: SignInNotChecked;
    launchNotice?: string;
  }> {
    const encoded = encodeWorkspacePath(workspacePath);
    // Spec 755: distinguish `undefined` (auto-number) from `""` (server
    // must reject as invalid). Truthiness check would swallow the empty
    // string and silently auto-number — wrong. Send the name iff it was
    // explicitly supplied.
    const body = { ...(name === undefined ? {} : { name }), ...(launch ? { launch } : {}) };
    const result = await this.request<{
      success: boolean; name?: string; terminalId?: string; error?: string; mailNotice?: string; held?: HeldStart; signInNotChecked?: SignInNotChecked;
      launchNotice?: string;
    }>(
      `/api/workspaces/${encoded}/architects`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );

    if (!result.ok) {
      return { ok: false, error: result.error };
    }

    return {
      ok: result.data?.success ?? false,
      name: result.data?.name,
      terminalId: result.data?.terminalId,
      error: result.data?.error,
      // Issue #2083: set when Tower will hold this architect's mail `no-profile`.
      mailNotice: result.data?.mailNotice,
      // Spec 2104 (S1): set when Tower did not start it because its harness reports signed out.
      held: result.data?.held,
      // Spec 2104 (S1): set when Tower started it without a sign-in check (no known harness).
      signInNotChecked: result.data?.signInNotChecked,
      // Spec 2178: set when it started with no record before (R6), or on a fresh conversation (R5).
      launchNotice: result.data?.launchNotice,
    };
  }

  /**
   * Spec 786: remove a named sibling architect from a workspace.
   *
   * REST: `DELETE /api/workspaces/:encoded/architects/:name`. The name is URI-
   * encoded in the path. `main` is rejected server-side (and validated
   * client-side by the CLI before this call). Removing an architect with
   * in-flight builders is permitted — those builders fall back to `main`
   * routing via the existing `tower-messages.ts:336` chain (OQ-A).
   */
  async removeArchitect(
    workspacePath: string,
    name: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const encodedWorkspace = encodeWorkspacePath(workspacePath);
    const encodedName = encodeURIComponent(name);
    const result = await this.request<{ success: boolean; error?: string }>(
      `/api/workspaces/${encodedWorkspace}/architects/${encodedName}`,
      { method: 'DELETE' },
    );

    if (!result.ok) {
      return { ok: false, error: result.error };
    }

    return {
      ok: result.data?.success ?? false,
      error: result.data?.error,
    };
  }

  async deactivateWorkspace(
    workspacePath: string
  ): Promise<{
    ok: boolean;
    stopped?: number[];
    error?: string;
    status?: number;
    connectionRefused?: boolean;
    /** Issue #2176: terminals Tower stopped whose session process it did not see end. */
    sessionProcessesNotEnded?: SessionProcessNotEnded[];
  }> {
    const encoded = encodeWorkspacePath(workspacePath);
    const result = await this.request<{ success: boolean; stopped?: number[]; error?: string; sessionProcessesNotEnded?: SessionProcessNotEnded[] }>(
      `/api/workspaces/${encoded}/deactivate`,
      { method: 'POST' }
    );

    if (!result.ok) {
      // `status` 0 without `connectionRefused` means Tower took the request and never answered,
      // so the caller cannot know whether it deactivated (#1901).
      return { ok: false, error: result.error, status: result.status, connectionRefused: result.connectionRefused };
    }

    return {
      ok: result.data?.success ?? true,
      stopped: result.data?.stopped,
      error: result.data?.error,
      ...(result.data?.sessionProcessesNotEnded ? { sessionProcessesNotEnded: result.data.sessionProcessesNotEnded } : {}),
    };
  }

  /**
   * Set a workspace's explicit address name, or clear it with `null` (Spec 1940). A refusal
   * carries Tower's reason in `error` and its code (`INVALID_NAME`, `RESERVED_NAME`,
   * `NAME_TAKEN`, `NOT_FOUND`) in `errorCode`. `unknownRoute` is set when the Tower has no
   * such route at all: it is older than this client.
   */
  async setWorkspaceAddressName(
    workspacePath: string,
    name: string | null,
  ): Promise<
    | { ok: true; result: SetWorkspaceAddressNameResponse }
    | { ok: false; error: string; errorCode?: string; unknownRoute?: true }
  > {
    const encoded = encodeWorkspacePath(workspacePath);
    const body: SetWorkspaceAddressNameRequest = { name };
    const result = await this.request<SetWorkspaceAddressNameResponse>(
      `/api/workspaces/${encoded}/address-name`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    if (!result.ok || result.data === undefined) {
      const failure = { ok: false as const, error: result.error ?? `Tower answered ${result.status}` };
      if (isUnknownRoute(result)) return { ...failure, unknownRoute: true };
      return result.errorCode === undefined ? failure : { ...failure, errorCode: result.errorCode };
    }
    return { ok: true, result: result.data };
  }

  /**
   * Every workspace on this Tower and its agents, as addresses for `caller` (Spec 1940):
   * the caller's workspace and sender id, as `sendMessage` gives them. A caller that
   * gives neither is treated as a sender outside every workspace. `unknownRoute` is set
   * when the Tower has no address book at all: it is older than this client.
   */
  async getAddressBook(
    caller: { workspace?: string; from?: string } = {},
  ): Promise<{ ok: true; result: AddressBookResponse } | { ok: false; error: string; unknownRoute?: true; unanswered?: true }> {
    const query = new URLSearchParams();
    if (caller.workspace !== undefined) query.set('workspace', caller.workspace);
    if (caller.from !== undefined) query.set('from', caller.from);
    const text = query.toString();
    const result = await this.request<AddressBookResponse>(`/api/address-book${text === '' ? '' : `?${text}`}`);
    if (!result.ok || result.data === undefined) {
      const failure = { ok: false as const, error: result.error ?? `Tower answered ${result.status}` };
      if (isUnknownRoute(result)) return { ...failure, unknownRoute: true };
      // No HTTP answer at all (timeout, reset, refused): says nothing about which Tower it is (#1901).
      return result.status === 0 ? { ...failure, unanswered: true } : failure;
    }
    return { ok: true, result: result.data };
  }

  // ── The Machine Manager (Spec 2041) ──

  /**
   * The Machine Manager's state (`GET /api/machine-manager`). `unknownRoute` is set when the Tower is
   * older than the Machine Manager; `unanswered` when nothing answered at all (Tower down, a
   * timeout, a reset).
   */
  async getMachineManager(): Promise<
    { ok: true; machineManager: MachineManagerState } | MachineManagerFailure
  > {
    const result = await this.request<MachineManagerState>('/api/machine-manager');
    if (!result.ok || result.data === undefined) return machineManagerFailure(result);
    return { ok: true, machineManager: result.data };
  }

  /**
   * Start, stop or restart the Machine Manager (`POST /api/machine-manager/<action>`). Tower serialises
   * them and each is idempotent: an action with nothing to do answers `changed: false` with the
   * current state. A start that fails still answers, with `state: 'failed'` and its reason, so
   * the caller reads the state to judge the outcome.
   */
  async machineManagerAction(action: MachineManagerAction, choice: { newConversation?: boolean } = {}): Promise<
    { ok: true; result: MachineManagerActionResponse } | MachineManagerFailure
  > {
    // Issue #2252: a start or restart in a new conversation instead of the recorded one.
    const query = choice.newConversation && action !== 'stop' ? '?conversation=new' : '';
    const result = await this.request<MachineManagerActionResponse>(
      `/api/machine-manager/${action}${query}`,
      { method: 'POST' },
      MACHINE_MANAGER_ACTION_TIMEOUT_MS,
    );
    if (!result.ok || result.data === undefined) return machineManagerFailure(result);
    return { ok: true, result: result.data };
  }

  /**
   * Machine status (`GET /api/machine`): how the machine stands, in one answer. `unknownRoute` is set
   * when the Tower is older than machine status; `unanswered` when nothing answered at all.
   */
  async getMachineStatus(): Promise<{ ok: true; machine: MachineStatus } | MachineManagerFailure> {
    const result = await this.request<MachineStatus>('/api/machine');
    if (!result.ok || result.data === undefined) return machineManagerFailure(result);
    return { ok: true, machine: result.data };
  }

  /**
   * Every running workspace's Attention (`GET /api/machine/decisions`): its open items and the owner's
   * requests. `unknownRoute` is set when the Tower is older than the read; `unanswered` when nothing
   * answered at all.
   */
  async getMachineDecisions(): Promise<{ ok: true; report: MachineDecisionsReport } | MachineManagerFailure> {
    const result = await this.request<MachineDecisionsReport>('/api/machine/decisions');
    if (!result.ok || result.data === undefined) return machineManagerFailure(result);
    return { ok: true, report: result.data };
  }

  // ── Notifications to the person (Spec 2296) ──

  /**
   * Send the person a notification (`POST /api/notifications`). Tower answers once a browser has shown it,
   * or after 5 seconds with none, so this waits longer than other calls do. `unknownRoute` is set when the
   * Tower is older than the route. Unlike {@link sendNotification}, which shows an event in the open pages.
   */
  async notifyPerson(request: NotifyRequest): Promise<{ ok: true; result: NotifyResponse } | NotificationsFailure> {
    const timeoutMs = Math.max(NOTIFY_PERSON_TIMEOUT_MS, this.requestTimeoutMs);
    const result = await this.request<NotifyResponse>('/api/notifications', { method: 'POST', body: JSON.stringify(request) }, timeoutMs);
    if (!result.ok || result.data === undefined) return notificationsFailure(result);
    return { ok: true, result: result.data };
  }

  /** The browsers with notifications on, the last notifications, and how many more may be sent (`GET /api/notifications`). */
  async getNotifications(): Promise<{ ok: true; notifications: NotificationsResponse } | NotificationsFailure> {
    const result = await this.request<NotificationsResponse>('/api/notifications');
    if (!result.ok || result.data === undefined) return notificationsFailure(result);
    return { ok: true, notifications: result.data };
  }

  // ── Peers: the remote-messaging switch and grants (Spec 1967) ──

  /**
   * One call to a `/api/peer/…` route. A refusal carries Tower's reason in `error` and its
   * code in `errorCode` (see `PeerSwitchResponse` and its neighbours in codev-types for the
   * codes). `unknownRoute` is set when the Tower has no peer routes at all: it is older than
   * this client. `notRunning` is set when nothing answered on the Tower's port.
   */
  private async peerCall<T>(path: string, init: RequestInit = {}): Promise<PeerRouteResult<T>> {
    return this.peerResult(await this.request<T>(path, init));
  }

  /** A peer route's answer as {@link peerCall} returns it. */
  private peerResult<T>(result: TowerRequestResult<T>): PeerRouteResult<T> {
    if (result.ok && result.data !== undefined) return { ok: true, result: result.data };
    const failure: PeerRouteFailure = { ok: false, status: result.status, error: result.error ?? `Tower answered ${result.status}` };
    if (result.connectionRefused) return { ...failure, notRunning: true };
    if (isUnknownRoute(result)) return { ...failure, unknownRoute: true };
    return result.errorCode === undefined ? failure : { ...failure, errorCode: result.errorCode };
  }

  private peerPost<T>(path: string, method: 'POST' | 'PUT', body: unknown): Promise<PeerRouteResult<T>> {
    return this.peerCall<T>(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  /** The remote-messaging switch. */
  getPeerSwitch(): Promise<PeerRouteResult<PeerSwitchResponse>> {
    return this.peerCall<PeerSwitchResponse>('/api/peer/switch');
  }

  /** Turn remote messaging on or off. Tower refuses `on` unless `humanApproved` is true. */
  setPeerSwitch(request: PeerSwitchRequest): Promise<PeerRouteResult<PeerSwitchResponse>> {
    return this.peerPost<PeerSwitchResponse>('/api/peer/switch', 'PUT', request);
  }

  /** This Tower's grants, or one peer's (named by a tower-ref). */
  getPeerGrants(tower?: string): Promise<PeerRouteResult<PeerGrantsResponse>> {
    const query = tower === undefined ? '' : `?${new URLSearchParams({ tower }).toString()}`;
    return this.peerCall<PeerGrantsResponse>(`/api/peer/grants${query}`);
  }

  /** Add grants. Tower refuses unless `humanApproved` is true. */
  addPeerGrants(request: PeerGrantRequest): Promise<PeerRouteResult<PeerGrantResponse>> {
    return this.peerPost<PeerGrantResponse>('/api/peer/grants', 'POST', request);
  }

  /** Remove grants: those named, or every grant for the peer when none are. */
  revokePeerGrants(request: PeerRevokeRequest): Promise<PeerRouteResult<PeerRevokeResponse>> {
    return this.peerPost<PeerRevokeResponse>('/api/peer/grants/revoke', 'POST', request);
  }

  /** The limits this Tower enforces itself, and Codev Cloud's as its last peer list gave them. */
  getPeerLimits(): Promise<PeerRouteResult<PeerLimitsResponse>> {
    return this.peerCall<PeerLimitsResponse>('/api/peer/limits');
  }

  /** My other Towers: Tower asks Codev Cloud, within its call budget, and answers from its cache otherwise. */
  getPeerTowers(): Promise<PeerRouteResult<PeerTowersResponse>> {
    return this.peerCall<PeerTowersResponse>('/api/peer/towers');
  }

  /** Remote messaging at a glance, from what Tower already knows: it makes no call to Codev Cloud. */
  getPeerStatus(): Promise<PeerRouteResult<PeerStatusResponse>> {
    return this.peerCall<PeerStatusResponse>('/api/peer/status');
  }

  /**
   * The account's coordinator on this Tower (Spec 2125, Spec 2402): who the latest listing names,
   * what it may do here and why, and the sentence every display prints. A Tower older than the route answers `404`
   * (from its peer routes' "no such route", or from before it had any), which is `unknownRoute`.
   * With `refresh`, Tower fetches its peer listing again first, within its call budget.
   */
  async getPeerCoordinator(options: { refresh?: boolean } = {}): Promise<PeerRouteResult<PeerCoordinatorResponse>> {
    const path = options.refresh === true ? '/api/peer/coordinator?refresh=1' : '/api/peer/coordinator';
    return this.coordinatorResult(await this.request<PeerCoordinatorResponse>(path));
  }

  /**
   * Turn the account's coordinator off here (`deny`: anyone's, always recorded), or back on
   * (`allow`: a person's, at this machine) (Spec 2402). `allow` needs `humanApproved`, which the
   * CLI sends only after a yes typed at a terminal or with `--a-human-explicitly-approved-this`.
   */
  async answerPeerCoordinator(request: PeerCoordinatorRequest): Promise<PeerRouteResult<PeerCoordinatorAnswerResponse>> {
    return this.coordinatorResult(
      await this.request<PeerCoordinatorAnswerResponse>('/api/peer/coordinator', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      }),
    );
  }

  /** The coordinator route never answers `404` itself: any `404` there is a Tower without it. */
  private coordinatorResult<T>(result: TowerRequestResult<T>): PeerRouteResult<T> {
    const outcome = this.peerResult(result);
    if (outcome.ok || outcome.unknownRoute || outcome.status !== 404) return outcome;
    return { ok: false, status: 404, error: outcome.error, unknownRoute: true };
  }

  /** The record of cross-Tower attempts, newest first: every peer's, or one peer's (a tower-ref). */
  getPeerLog(options: { tower?: string; limit?: number } = {}): Promise<PeerRouteResult<PeerLogResponse>> {
    const params = new URLSearchParams();
    if (options.tower !== undefined) params.set('tower', options.tower);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const query = params.toString();
    return this.peerCall<PeerLogResponse>(`/api/peer/log${query === '' ? '' : `?${query}`}`);
  }

  /**
   * What one of my other Towers (a tower-ref) lets this Tower message, as it answered a
   * discovery query. Every other outcome, an offline peer included, is a refusal with
   * `errorCode` `REMOTE_REFUSED` and the words in `error`: a query is never held.
   */
  async getPeerShow(tower: string): Promise<PeerRouteResult<PeerShowResponse>> {
    const path = `/api/peer/show?${new URLSearchParams({ tower }).toString()}`;
    const timeoutMs = Math.max(PEER_SHOW_TIMEOUT_MS, this.requestTimeoutMs);
    const result = await this.request<PeerShowResponse>(path, {}, timeoutMs);
    // A refusal's words as Tower wrote them, as a refused send's are, with no code after them.
    const message = result.errorBody?.message;
    if (!result.ok && result.errorCode === REMOTE_REFUSED && typeof message === 'string') {
      const refusal = readRemoteRefusal(result.errorBody);
      return { ok: false, status: result.status, error: message, errorCode: result.errorCode, ...(refusal === undefined ? {} : { refusal }) };
    }
    return this.peerResult(result);
  }

  /**
   * One read (Spec 2125 section 7): `machine`, `agents`, `decisions` or `quota` (Issue #2452), of this
   * Tower, or with `tower` of another of my Towers, asked through Codev Cloud. `workspace` narrows it to
   * the workspace that answers to that name on the Tower read; `quota` takes none. A refusal of another Tower's read carries
   * `errorCode` `REMOTE_REFUSED`, its words in `error`, and the other Tower's own in `detail`: a read
   * is never held. A workspace name nothing answers to here is `NO_SUCH_AGENT`.
   */
  async getPeerRead(request: { read: PeerReadName; tower?: string; workspace?: string }): Promise<PeerRouteResult<PeerReadResponse>> {
    const params = new URLSearchParams({ read: request.read });
    if (request.tower !== undefined) params.set('tower', request.tower);
    if (request.workspace !== undefined) params.set('workspace', request.workspace);
    const timeoutMs = request.tower === undefined ? this.requestTimeoutMs : Math.max(PEER_READ_TIMEOUT_MS, this.requestTimeoutMs);
    const result = await this.request<PeerReadResponse>(`/api/peer/read?${params.toString()}`, {}, timeoutMs);
    const message = result.errorBody?.message;
    if (!result.ok && result.errorCode === REMOTE_REFUSED && typeof message === 'string') {
      const detail = result.errorBody?.detail;
      const refusal = readRemoteRefusal(result.errorBody);
      return {
        ok: false,
        status: result.status,
        error: message,
        errorCode: result.errorCode,
        ...(typeof detail === 'string' ? { detail } : {}),
        ...(refusal === undefined ? {} : { refusal }),
      };
    }
    // The route answers `404` itself only with its own code; any other is a Tower without it.
    if (!result.ok && result.status === 404 && result.errorCode !== NO_SUCH_AGENT) {
      return { ok: false, status: 404, error: result.error ?? 'Tower answered 404', unknownRoute: true };
    }
    return this.peerResult(result);
  }

  async getWorkspaceStatus(workspacePath: string): Promise<TowerWorkspaceStatus | null> {
    const encoded = encodeWorkspacePath(workspacePath);
    const result = await this.request<TowerWorkspaceStatus>(`/api/workspaces/${encoded}/status`);
    return result.ok ? result.data! : null;
  }

  async getOverview(workspacePath?: string): Promise<OverviewData | null> {
    const query = workspacePath ? `?workspace=${encodeURIComponent(workspacePath)}` : '';
    const result = await this.request<OverviewData>(`/api/overview${query}`);
    return result.ok ? result.data! : null;
  }

  /**
   * Fetch a single issue's title/body/state/comments via Tower's
   * forge-backed GET /api/issue. Returns null if the issue can't be
   * resolved (forge unavailable, bad number) so callers can degrade.
   */
  async getIssue(issueNumber: string, workspacePath?: string): Promise<IssueView | null> {
    const params = new URLSearchParams({ number: issueNumber });
    if (workspacePath) { params.set('workspace', workspacePath); }
    const result = await this.request<IssueView>(`/api/issue?${params.toString()}`);
    return result.ok ? result.data! : null;
  }

  /**
   * Fetch a single PR's title/state/url via Tower's forge-backed
   * GET /api/pr — the PR counterpart of getIssue. Returns null if the PR
   * can't be resolved (forge unavailable, bad number) so callers can
   * degrade.
   */
  async getPR(prNumber: string, workspacePath?: string): Promise<PRView | null> {
    const params = new URLSearchParams({ number: prNumber });
    if (workspacePath) { params.set('workspace', workspacePath); }
    const result = await this.request<PRView>(`/api/pr?${params.toString()}`);
    return result.ok ? result.data! : null;
  }

  /**
   * Fetch the searchable issue dataset (incl. body) from Tower's
   * GET /api/issue-search. Powers the VSCode "Search Backlog" panel,
   * which filters/sorts the returned rows host-side. `state` selects the
   * issue set (default `open` = the sidebar backlog; `closed`/`all` lift
   * the PR-exclusion). Returns null on transport failure so callers degrade.
   */
  async searchIssues(
    workspacePath?: string,
    state?: 'open' | 'closed' | 'all',
  ): Promise<IssueSearchResponse | null> {
    const params = new URLSearchParams();
    if (workspacePath) { params.set('workspace', workspacePath); }
    if (state) { params.set('state', state); }
    const qs = params.toString();
    const result = await this.request<IssueSearchResponse>(
      `/api/issue-search${qs ? `?${qs}` : ''}`,
    );
    return result.ok ? result.data! : null;
  }

  /**
   * Fetch the canonical resolved worktree config (defaults / cache /
   * global / project / project-local layers, deep-merged) from Tower's
   * GET /api/worktree-config. The single source of truth for any client
   * that needs to act on `.codev/config(.local).json` — e.g. the VSCode
   * "Open Dev URL" surface — without parsing or merging the files
   * locally. Tower lazily installs a directory watcher on first call;
   * subsequent edits fan out a `codev-config-updated` SSE event so
   * subscribed clients refetch and re-render. Returns null on failure
   * so callers can degrade.
   */
  async getWorktreeConfig(workspacePath?: string): Promise<ResolvedWorktreeConfig | null> {
    const query = workspacePath ? `?workspace=${encodeURIComponent(workspacePath)}` : '';
    const result = await this.request<ResolvedWorktreeConfig>(`/api/worktree-config${query}`);
    return result.ok ? result.data! : null;
  }

  /**
   * Resolved `activityHooks` from Tower's GET /api/activity-hooks. Single source of
   * truth for the extension's activity hooks — no local file parsing. SECURITY: Tower
   * resolves these from the PERSONAL config layers only (`~/.codev/config.json` +
   * `.codev/config.local.json`), never the committed `.codev/config.json` — hooks open
   * URLs, so a committed hook would be a zero-click RCE (do NOT widen to loadConfig).
   * Shares the config-file watcher with worktree-config, so a `.codev/config(.local).json`
   * edit fans out a `codev-config-updated` SSE and subscribed clients refetch. Null on failure.
   */
  async getActivityHooks(workspacePath?: string): Promise<ResolvedActivityHooks | null> {
    const query = workspacePath ? `?workspace=${encodeURIComponent(workspacePath)}` : '';
    const result = await this.request<ResolvedActivityHooks>(`/api/activity-hooks${query}`);
    return result.ok ? result.data! : null;
  }

  /**
   * Invalidate Tower's in-memory overview cache and broadcast an
   * `overview-changed` SSE event. Subscribed clients (VSCode sidebar,
   * dashboard) re-fetch /api/overview on any SSE event, so this is
   * what makes them notice out-of-band mutations to builder state —
   * e.g., `afx cleanup` invoked from a shell or the architect. Without
   * it, the change is invisible to clients until some other SSE event
   * happens to fire. Best-effort: returns false if Tower isn't running.
   */
  async refreshOverview(): Promise<boolean> {
    const result = await this.request<{ ok: boolean }>('/api/overview/refresh', { method: 'POST' });
    return result.ok;
  }

  async getWorkspaceState(workspacePath: string): Promise<DashboardState | null> {
    const encoded = encodeWorkspacePath(workspacePath);
    const result = await this.request<DashboardState>(`/workspace/${encoded}/api/state`);
    return result.ok ? result.data! : null;
  }

  async createShellTab(workspacePath: string): Promise<{ id: string; name: string; terminalId: string } | null> {
    const encoded = encodeWorkspacePath(workspacePath);
    const result = await this.request<{ id: string; name: string; terminalId: string }>(
      `/workspace/${encoded}/api/tabs/shell`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    return result.ok ? result.data! : null;
  }

  async createTerminal(options: {
    command?: string;
    args?: string[];
    cols?: number;
    rows?: number;
    cwd?: string;
    label?: string;
    env?: Record<string, string>;
    persistent?: boolean;
    workspacePath?: string;
    type?: TerminalType;
    roleId?: string;
  }): Promise<TowerTerminal | null> {
    const result = await this.request<TowerTerminal>('/api/terminals', {
      method: 'POST',
      body: JSON.stringify(options),
    });
    return result.ok ? result.data! : null;
  }

  async listTerminals(): Promise<TowerTerminal[]> {
    const result = await this.request<{ terminals: TowerTerminal[] }>('/api/terminals');
    return result.ok ? result.data!.terminals : [];
  }

  async getTerminal(terminalId: string): Promise<TowerTerminal | null> {
    const result = await this.request<TowerTerminal>(`/api/terminals/${terminalId}`);
    return result.ok ? result.data! : null;
  }

  /**
   * Recent PTY output for a terminal (Spec 1273).
   *
   * The `/output` route has existed since the terminal manager was written; it
   * simply had no client binding. Reset uses it for the best-effort `/clear`
   * confirmation — without it that check can never succeed outside tests, and
   * every real run would report the clear as unconfirmed while looking like it
   * had tried.
   */
  async getTerminalOutput(
    terminalId: string,
    lines = 100,
  ): Promise<{ lines: string[]; total: number; hasMore: boolean } | null> {
    const result = await this.request<{ lines: string[]; total: number; hasMore: boolean }>(
      `/api/terminals/${terminalId}/output?lines=${lines}`,
    );
    return result.ok ? result.data! : null;
  }

  async writeTerminal(terminalId: string, data: string): Promise<boolean> {
    const result = await this.request(`/api/terminals/${terminalId}/write`, {
      method: 'POST',
      body: JSON.stringify({ data }),
    });
    return result.ok;
  }

  async killTerminal(terminalId: string): Promise<boolean> {
    return (await this.stopTerminal(terminalId)).stopped;
  }

  /**
   * Stop a terminal, as `killTerminal` does, and report a session process Tower stopped the
   * terminal of but did not see end (Issue #2176): Tower answers 200 naming it, 204 otherwise.
   */
  async stopTerminal(terminalId: string): Promise<{ stopped: boolean; sessionProcessNotEnded?: SessionProcessNotEnded }> {
    const result = await this.request<{ sessionProcessNotEnded?: SessionProcessNotEnded }>(
      `/api/terminals/${terminalId}`,
      { method: 'DELETE' },
    );
    if (!result.ok) return { stopped: false };
    const notEnded = result.data?.sessionProcessNotEnded;
    return notEnded ? { stopped: true, sessionProcessNotEnded: notEnded } : { stopped: true };
  }

  async resizeTerminal(
    terminalId: string,
    cols: number,
    rows: number
  ): Promise<TowerTerminal | null> {
    const result = await this.request<TowerTerminal>(`/api/terminals/${terminalId}/resize`, {
      method: 'POST',
      body: JSON.stringify({ cols, rows }),
    });
    return result.ok ? result.data! : null;
  }

  async renameTerminal(
    sessionId: string,
    name: string,
  ): Promise<{ ok: boolean; status: number; data?: { id: string; name: string }; error?: string; connectionRefused?: boolean }> {
    return this.request<{ id: string; name: string }>(`/api/terminals/${sessionId}/rename`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
  }

  /**
   * Upload a clipboard image to Tower and get back a temp file path.
   *
   * Deliberately does NOT route through request<T>(): that helper force-sets
   * `Content-Type: application/json` after spreading options.headers, so a
   * binary content-type can't pass through. This mirrors request()'s auth
   * (codev-tower-key), timeout, and error-normalization for a raw binary body.
   */
  async pasteImage(
    workspacePath: string,
    bytes: Uint8Array,
    mime: string,
  ): Promise<PasteImageResult> {
    // Over the limit Tower would refuse it with 413 anyway: refuse it here, with no request, so an
    // over-limit upload never travels (#2161).
    if (bytes.byteLength > PASTE_IMAGE_LIMIT_BYTES) {
      return { ok: false, code: 'image-too-large', error: pasteImageTooLargeMessage(bytes.byteLength) };
    }
    try {
      const authKey = this.getAuthKey();
      const headers: Record<string, string> = { 'Content-Type': mime };
      if (authKey) {
        headers['codev-tower-key'] = authKey;
      }
      // A typed-array view isn't reliably assignable to fetch's BodyInit
      // across lib versions; an ArrayBuffer slice always is.
      const body = bytes.buffer.slice(
        bytes.byteOffset, bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      // The paste-image handler is workspace-scoped (same router as
      // /workspace/<enc>/api/state) — a global /api/paste-image has no route.
      const encoded = encodeWorkspacePath(workspacePath);
      const response = await this.fetchFn(`${this.baseUrl}/workspace/${encoded}/api/paste-image`, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      if (!response.ok) {
        const text = await response.text();
        const error = extractTowerError(text);
        return { ok: false, error };
      }
      const data = (await response.json()) as { path: string };
      return { ok: true, path: data.path };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isConnectionRefused(err)) {
        return { ok: false, error: 'Tower not running' };
      }
      if (message.includes('timeout')) {
        return { ok: false, error: 'Request timeout' };
      }
      return { ok: false, error: message };
    }
  }

  getWorkspaceUrl(workspacePath: string): string {
    const encoded = encodeWorkspacePath(workspacePath);
    return `${this.baseUrl}/workspace/${encoded}/`;
  }

  async sendMessage(
    to: string,
    message: string,
    options?: {
      from?: string;
      workspace?: string;
      fromWorkspace?: string;
      raw?: boolean;
      noEnter?: boolean;
      interrupt?: boolean;
      /**
       * Spec 1273: deliver the message as a bare ESC keystroke (`\x1b`) written
       * straight to the PTY — no formatting, no send-buffer deferral. This is the
       * verified mid-turn recovery: ESC ends the running turn so queued messages
       * can process. Distinct from `interrupt`, which sends Ctrl+C (`\x03`).
       */
      escape?: boolean;
      /**
       * Issue #2146: write the `escape` key even when the recipient's screen shows a dialog or
       * first-run screen only a person answers. Without it Tower refuses such a write
       * (`DIALOG_SHOWING`), saying what the screen is and what to do instead. With `interrupt`
       * (Issue #2300) it overrides neither that nor an open panel: it only writes, without looking,
       * to an app whose screen Tower has no profile to read, which is otherwise refused (`NO_INPUT_BOX`).
       */
      force?: boolean;
      /**
       * Spec 1307: hold the message in Tower and deliver it after this many
       * seconds. Resolution and authorization still happen at request time —
       * only delivery is deferred.
       *
       * Tower-side rather than a sleeping client because the caller may be the
       * session being written to: `/arch-save` sends its own `/clear` and then a
       * delayed re-init, and the process issuing them does not survive the
       * clear. Spec 1313 round 3: the row is PERSISTED at request time with a
       * `not_before` due time, so the delay is durable across a Tower restart and
       * the pending send is listable/cancellable via `afx inbox`.
       */
      deliverAfter?: number;
    },
  ): Promise<{
    ok: boolean;
    resolvedTo?: string;
    /**
     * #1950: the connection was refused, so this request never reached Tower and a resend
     * cannot duplicate it. Absent on every other failure, a timeout included.
     */
    connectionRefused?: boolean;
    /** Tower is holding this for later delivery (`deliverAfter`). */
    scheduled?: boolean;
    /** Tower buffered this because the user was typing (Spec 403). */
    deferred?: boolean;
    error?: string;
    /**
     * Spec 1940: Tower's code for a failed send, when it gave one, so a caller can tell the
     * failures apart without matching {@link error}'s text: `MALFORMED_ADDRESS` (the text
     * is not an address), `REFUSED` (this sender may not name that recipient),
     * `REMOTE_REFUSED` (a send to another Tower was refused; see {@link refusal}),
     * `LOCAL_ADDRESS_ONLY` (an interrupt names another Tower), and the older `NOT_FOUND`,
     * `AMBIGUOUS` and `INVALID_PARAMS`. Absent when Tower could not be reached.
     */
    errorCode?: string;
    /**
     * Spec 1967: with `REMOTE_REFUSED`, who refused the send to another Tower and why.
     * {@link error} is then the refusal in words for a person, with no code after it.
     */
    refusal?: RemoteSendRefusal;
    /**
     * Spec 1967: a send to another Tower that was not refused. `resolvedTo` is the
     * recipient's full address and `mailboxId` the message's id; `held` says where.
     */
    remote?: RemoteSendAnswer;
    /**
     * Spec 1313 mailbox-first delivery. `delivered` = written to the PTY now;
     * `held` = persisted to the durable mailbox and awaiting a clean prompt
     * (`reason` says why: `busy` | `no-profile` | `no-live-pty`), with `mailboxId`
     * the row id. Older Tower binaries omit all four — a bare `{ ok, resolvedTo }`
     * response then reads as delivered (`held` undefined), preserving behavior.
     */
    delivered?: boolean;
    held?: boolean;
    reason?: string;
    /**
     * Issue #1482: the render gate's detail behind a `busy` reason —
     * `'user-text'` (a draft or menu occupies the composer; a human is at the line and the
     * hold clears by itself) vs `'no-region-end'` / `'no-composer-marker'` (the classifier
     * could not verify the composer at all — a drifted profile, a torn frame, or Tower's
     * dimensions diverging from the real PTY, and this hold does NOT clear on its own).
     * Absent/null for a non-gate hold and from older Tower binaries.
     */
    detail?: string;
    mailboxId?: string;
    /**
     * Issue #1365: an `interrupt`/`escape` submission that gave up waiting for the terminal's
     * submission lock and wrote UNSERIALIZED, so its bytes may have interleaved with the
     * delivery write it skipped. Present only when it happened; absent means normally
     * serialized. It matters most for `interrupt`, whose mailbox row is claimed `delivered`
     * BEFORE the write (un-claiming would risk a double delivery), so `delivered: true` alone
     * would otherwise be an unqualified success for a possibly-mangled body.
     */
    degraded?: boolean;
    /** Machine-readable companion to {@link degraded} (`submit-wait-ceiling-expired`). */
    degradedReason?: string;
    /**
     * Issue #2290, an `escape` that asked for its Enter: whether Tower wrote it. False when no input
     * box was seen after the ESC (a panel or dialog, an app Tower cannot read) or something was typed
     * there since. Omitted by older Towers, which always wrote it.
     */
    enterSent?: boolean;
    /**
     * Issue #2300: on a held `interrupt`, which key went (or that none did) and why its message did not: in
     * words for a person, saying that the message waits. Absent otherwise.
     */
    interruptNote?: string;
    /**
     * Spec 1313 round 3: due time (epoch ms) of a scheduled (`deliverAfter`) send. Present
     * only when `scheduled` — the row is persisted at request time and delivers not before
     * this instant. Omitted by older Tower binaries.
     */
    notBefore?: number;
    /**
     * Issue #1573: the exact byte length Tower accepted for this message body. Echoed back so
     * the sender can see WHAT was sent, not just that a send happened — the failures behind
     * this field (#1564) all looked like unqualified successes at the sender. Omitted by older
     * Tower binaries.
     */
    bodyLength?: number;
    /**
     * Issue #1584: whether the delivered message's header was actually SEEN on the receiving
     * terminal. `false` = the bytes were written and accepted, but the terminal never showed
     * them — the message is recorded as delivered and flagged, and is deliberately NOT
     * re-written (re-writing is what re-injected one message dozens of times in #1583).
     * Absent = verification was skipped or does not apply; older Tower binaries omit it, and
     * absent reads exactly as `true` always did.
     */
    verified?: boolean;
    /**
     * Issue #1473: why a delivered message could not be confirmed. `'input-raced'` — the
     * terminal received human input while the body was going out, so it may have been truncated
     * (`^U`/`^W`/`^C`) or submitted early (their Enter); `'no-echo'` — the write completed but
     * the header never appeared. Absent means confirmed, or not verifiable in the first place.
     *
     * Present alongside {@link verified} rather than folded into it, because the raced case
     * frequently reports `verified: true` — the HEADER landed; it was the tail that was lost —
     * which is exactly why that case used to reach the sender as an unqualified success. Older
     * Tower binaries omit it.
     */
    unverifiedCause?: 'no-echo' | 'input-raced' | 'not-submitted';
    /**
     * Spec 2041: beside a hold on mail to the Machine Manager, why it cannot take mail now, in
     * words for a person: not ready (waiting on a prompt in its terminal), starting, stopped
     * or failed. The hold's `reason` is unchanged. Absent otherwise, and from older Towers.
     */
    recipientNote?: string;
    /**
     * Issue #2214: on a `busy:no-composer-marker` or `busy:no-region-end` hold, true when Tower has
     * found no input box on the recipient's screen for the liveness threshold (ten checks over at least
     * 150 s since Issue #2505; the sdk's
     * `NO_INPUT_BOX_WORDS`). Absent otherwise, and from older Towers.
     */
    noInputBox?: true;
    /**
     * Issue #1897: on such a hold, true when the recipient's session process is older than Issue
     * #2234's fix and can drop the end of a redraw on its way to Tower (the sdk's
     * `OLD_SESSION_PROCESS_WORDS`). Absent otherwise, and from older Towers.
     */
    predatesOutputFix?: true;
  }> {
    const body = JSON.stringify({
      to,
      message,
      from: options?.from,
      workspace: options?.workspace,
      fromWorkspace: options?.fromWorkspace,
      options: {
        raw: options?.raw,
        noEnter: options?.noEnter,
        interrupt: options?.interrupt,
        escape: options?.escape,
        force: options?.force,
        deliverAfter: options?.deliverAfter,
      },
    });
    // Tower drops a request past its ceiling unanswered, before any check could refuse it in
    // words; the request is measured here, as it will be sent, and not sent at all.
    const requestBytes = new TextEncoder().encode(body).length;
    if (requestBytes > TOWER_MAX_REQUEST_BYTES) {
      return {
        ok: false,
        error: `Not sent: the request would be ${requestBytes} bytes, and Tower reads none over ${TOWER_MAX_REQUEST_BYTES}.`,
        errorCode: REQUEST_TOO_LARGE,
      };
    }
    const result = await this.request<{
      ok: boolean;
      resolvedTo: string;
      scheduled?: boolean;
      deferred?: boolean;
      delivered?: boolean;
      held?: boolean;
      reason?: string | null;
      detail?: string | null;
      mailboxId?: string;
      degraded?: boolean;
      degradedReason?: string;
      enterSent?: boolean;
      interruptNote?: string;
      notBefore?: number;
      bodyLength?: number;
      verified?: boolean;
      unverifiedCause?: 'no-echo' | 'input-raced' | 'not-submitted';
      remote?: RemoteSendAnswer;
      recipientNote?: string;
      noInputBox?: boolean;
      predatesOutputFix?: boolean;
    }>(
      '/api/send',
      { method: 'POST', body },
      namesATower(to) ? Math.max(REMOTE_SEND_TIMEOUT_MS, this.requestTimeoutMs) : this.requestTimeoutMs,
    );

    if (!result.ok) {
      const failure = { ok: false, error: result.error, connectionRefused: result.connectionRefused };
      if (result.errorCode === undefined) return failure;
      const message = result.errorBody?.message;
      // Words that say the message is stored and not to send it again, or why Tower wrote no key
      // into a dialog (Issue #2146, whose words end on how to force it) or a screen with no input box
      // (Issue #2300): those, and nothing appended.
      if ((result.errorCode === REMOTE_HELD_ON_FAULT || KEYS_REFUSED.includes(result.errorCode)) && typeof message === 'string') {
        // Issue #2263: a message held on a fault is stored, under an id, for a Tower named beside it.
        const { mailboxId, peer } = result.errorBody ?? {};
        const held =
          result.errorCode === REMOTE_HELD_ON_FAULT
            ? {
                ...(typeof mailboxId === 'string' ? { mailboxId } : {}),
                ...(typeof peer === 'string' ? { remote: { peer, heldWhere: 'this-tower' as const } } : {}),
              }
            : {};
        return { ...failure, error: message, errorCode: result.errorCode, ...held };
      }
      const refusal = result.errorCode === REMOTE_REFUSED ? readRemoteRefusal(result.errorBody) : undefined;
      if (refusal === undefined || typeof message !== 'string') return { ...failure, errorCode: result.errorCode };
      return { ...failure, error: message, errorCode: result.errorCode, refusal };
    }

    const remote = readRemoteAnswer(result.data!.remote);
    return {
      ok: true,
      resolvedTo: result.data!.resolvedTo,
      scheduled: result.data!.scheduled === true,
      deferred: result.data!.deferred === true,
      delivered: result.data!.delivered,
      held: result.data!.held,
      reason: result.data!.reason ?? undefined,
      detail: result.data!.detail ?? undefined,
      mailboxId: result.data!.mailboxId,
      degraded: result.data!.degraded,
      degradedReason: result.data!.degradedReason,
      ...(typeof result.data!.enterSent === 'boolean' ? { enterSent: result.data!.enterSent } : {}),
      ...(typeof result.data!.interruptNote === 'string' ? { interruptNote: result.data!.interruptNote } : {}),
      notBefore: result.data!.notBefore,
      bodyLength: result.data!.bodyLength,
      verified: result.data!.verified,
      unverifiedCause: result.data!.unverifiedCause,
      ...(typeof result.data!.recipientNote === 'string' ? { recipientNote: result.data!.recipientNote } : {}),
      ...(result.data!.noInputBox === true ? { noInputBox: true as const } : {}),
      ...(result.data!.predatesOutputFix === true ? { predatesOutputFix: true as const } : {}),
      ...(remote === undefined ? {} : { remote }),
    };
  }

  async signalTunnel(action: 'connect' | 'disconnect'): Promise<void> {
    await this.request(`/api/tunnel/${action}`, { method: 'POST' }).catch(() => {});
  }

  /**
   * Issue #2193: a registered Tower tries its cloud connection again at once, keeping its waits, and
   * answers with the attempt's outcome (it waits up to 8 s for it). A Tower that is not registered,
   * or was deregistered, refuses with 400 and says so.
   */
  async retryTunnel(): Promise<TowerRequestResult<TowerTunnelRetry>> {
    return this.request<TowerTunnelRetry>('/api/tunnel/connect', { method: 'POST' }, TUNNEL_RETRY_TIMEOUT_MS);
  }

  async getTunnelStatus(): Promise<TowerTunnelStatus | null> {
    const result = await this.request<TowerTunnelStatus>('/api/tunnel/status');
    return result.ok ? result.data! : null;
  }

  async getStatus(): Promise<TowerStatus | null> {
    const result = await this.request<TowerStatus>('/api/status');
    return result.ok ? result.data! : null;
  }

  async sendNotification(payload: {
    type: string;
    title: string;
    body: string;
    workspace: string;
  }): Promise<boolean> {
    const result = await this.request('/api/notify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return result.ok;
  }

  getTerminalWsUrl(terminalId: string): string {
    return `ws://localhost:${new URL(this.baseUrl).port}/ws/terminal/${terminalId}`;
  }

  /**
   * POST /api/command: ask the active provider to run a canonical verb.
   * `workspace` (when known) scopes it so a multi-workspace Tower routes to
   * the right provider. Lifted from `@cluesmith/codev-client` (issue #1189
   * absorption); this client owns the controller side of the command relay.
   */
  async sendCommand(
    verb: string,
    args: unknown[] = [],
    workspace?: string,
  ): Promise<{ ok: boolean; status: number; data?: { ok: boolean }; error?: string }> {
    const body: CommandRequest = { verb, args };
    if (workspace) {
      body.workspace = workspace;
    }
    return this.request<{ ok: boolean }>(COMMAND_ROUTE, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /**
   * Like `request`, but keeps the parsed body on a non-2xx response.
   *
   * `request` runs failures through `extractTowerError`, which reduces the body to a message and
   * discards everything else. The canvas channel answers with a machine-readable `code`, and a
   * controller has to act on it (render "no canvas open" versus "Tower is down"), so that code
   * must survive the trip. Never throws: a transport failure comes back as `status: 0`, matching
   * the never-reject invariant the rest of this client holds.
   */
  private async requestPreservingBody(
    path: string,
    options: RequestInit = {},
    timeoutMs: number = this.requestTimeoutMs,
  ): Promise<{ status: number; body: unknown; error?: string }> {
    try {
      const authKey = this.getAuthKey();
      const headers: Record<string, string> = {
        ...(options.headers as Record<string, string>),
        'Content-Type': 'application/json',
      };
      if (authKey) {
        headers['codev-tower-key'] = authKey;
      }
      const response = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...options,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null; // an unparseable body is reported by the caller as an unusable answer
      }
      return { status: response.status, body };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isConnectionRefused(err)) return { status: 0, body: null, error: 'Tower not running' };
      if (message.includes('timeout')) return { status: 0, body: null, error: 'Request timeout' };
      return { status: 0, body: null, error: message };
    }
  }

  /**
   * Like `requestPreservingBody`, for a route that answers with bytes (an image). That helper
   * reads the body as text, which would destroy binary bytes and drop the `Content-Type`. Same key
   * header, base URL and timeout as every other request. A 2xx comes back as its bytes and type; any
   * other status as its JSON-parsed body (null when it is not JSON), so a refusal keeps its code and
   * message. Never throws: a transport failure comes back as `status: 0`.
   */
  private async requestBinary(
    path: string,
  ): Promise<{ status: number; bytes: Uint8Array; contentType: string } | { status: number; body: unknown; error?: string }> {
    try {
      const authKey = this.getAuthKey();
      const headers: Record<string, string> = {};
      if (authKey) {
        headers['codev-tower-key'] = authKey;
      }
      const response = await this.fetchFn(`${this.baseUrl}${path}`, {
        headers,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      if (response.ok) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        return { status: response.status, bytes, contentType: response.headers.get('Content-Type') ?? '' };
      }
      const text = await response.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null; // an unparseable body is reported by the caller as an unusable answer
      }
      return { status: response.status, body };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isConnectionRefused(err)) return { status: 0, body: null, error: 'Tower not running' };
      if (message.includes('timeout')) return { status: 0, body: null, error: 'Request timeout' };
      return { status: 0, body: null, error: message };
    }
  }

  /** One decisions route's answer, read by `read`, as a {@link DecisionsRouteResult}. */
  private async requestDecisionsAs<T>(
    read: (body: unknown) => T | null,
    path: string,
    options: RequestInit = {},
    timeoutMs: number = this.requestTimeoutMs,
  ): Promise<DecisionsRouteResult<T>> {
    const outcome = await this.requestPreservingBody(path, options, timeoutMs);
    if (outcome.status === 0) return { kind: 'unreachable', error: outcome.error ?? 'Tower unreachable' };
    const verdict = read(outcome.body);
    if (!verdict) return { kind: 'unreadable', status: outcome.status };
    return { kind: 'verdict', status: outcome.status, verdict };
  }

  /** One decisions document route's answer. */
  private requestDecisions(path: string, options: RequestInit = {}): Promise<DecisionsRouteResult<DecisionsReadResponse>> {
    return this.requestDecisionsAs(asDecisionsVerdict, path, options);
  }

  /**
   * GET /workspace/<enc>/api/decisions: the workspace's decisions document, or Tower's refusal
   * (`not-found` when there is no decisions file) with its code and message (Spec 1819).
   */
  async getDecisions(workspacePath: string): Promise<DecisionsRouteResult<DecisionsReadResponse>> {
    return this.requestDecisions(`/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions`);
  }

  /**
   * POST /workspace/<enc>/api/decisions/rule: write the owner's ruling into the decisions file.
   * Success carries the document re-parsed from the bytes written; a refusal keeps its code and
   * message (Spec 1819). Tower then tells the hub architect (#1828).
   */
  async ruleDecision(workspacePath: string, request: DecisionsRuleRequest): Promise<DecisionsRouteResult<DecisionsRuleResponse>> {
    return this.requestDecisions(`/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/rule`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  /**
   * POST /workspace/<enc>/api/decisions/ask (Spec 2209): the owner's question on an item, recorded
   * and sent to the item's architect. The same `requestId` again records and sends nothing more.
   * A Tower older than questions answers `unreadable`, with status 404.
   */
  async askDecision(workspacePath: string, request: DecisionsAskRequest): Promise<DecisionsRouteResult<DecisionsAskResponse>> {
    return this.requestDecisions(`/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/ask`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  /**
   * POST /workspace/<enc>/api/decisions/answer (Spec 2209): an architect's answer to one of an open
   * item's questions, answered with the document; or to one of a request's (Spec 2269), answered
   * with the request's thread.
   */
  async answerDecision(workspacePath: string, request: DecisionsAnswerRequest | DecisionsFollowupNewsBody): Promise<DecisionsRouteResult<DecisionsAnswerResponse>> {
    return this.requestDecisionsAs(asAnswerVerdict, `/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/answer`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  /** Start an architect-owned follow-up. Older Towers answer 404. */
  async openDecisionFollowup(workspacePath: string, request: DecisionsFollowupOpenBody): Promise<DecisionsRouteResult<DecisionsFollowupWriteResponse>> {
    return this.requestDecisionsAs(asFollowupWriteVerdict, `/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/followups`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  /** End a follow-up from its opener's terminal. The owner's Done uses the request Done route. */
  async endDecisionFollowup(workspacePath: string, request: DecisionsFollowupDoneBody): Promise<DecisionsRouteResult<DecisionsFollowupWriteResponse>> {
    return this.requestDecisionsAs(asFollowupWriteVerdict, `/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/followups/done`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  /**
   * GET /workspace/<enc>/api/decisions/requests (Spec 2269): the workspace's open requests to its
   * `main` architect, oldest first. A Tower older than requests answers `unreadable`, with status 404.
   */
  async getDecisionRequests(workspacePath: string): Promise<DecisionsRouteResult<DecisionsRequestsResponse>> {
    return this.requestDecisionsAs(asRequestsVerdict, `/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/requests`);
  }

  /**
   * POST /workspace/<enc>/api/decisions/requests/track (Spec 2299): the owner tracks a request, which
   * sets it aside until an architect answers it again. Answered with the workspace's requests. A Tower
   * older than Track answers `unreadable`, with status 404.
   */
  async trackDecisionRequest(workspacePath: string, request: DecisionsRequestTrackBody): Promise<DecisionsRouteResult<DecisionsRequestsResponse>> {
    return this.requestDecisionsAs(asRequestsVerdict, `/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/requests/track`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  /**
   * POST /workspace/<enc>/api/decisions/ice (Spec 2496): the owner puts items on ice, all or none. Answered
   * with the workspace's document. A Tower older than ice answers `unreadable`, with status 404.
   */
  async iceDecisionItems(workspacePath: string, body: DecisionsIceBody): Promise<DecisionsRouteResult<DecisionsReadResponse>> {
    return this.requestDecisionsAs(asDecisionsVerdict, `/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/ice`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /** POST /workspace/<enc>/api/decisions/unice (Spec 2496): the owner brings items back from ice, answered as {@link iceDecisionItems}. */
  async uniceDecisionItems(workspacePath: string, body: DecisionsUniceBody): Promise<DecisionsRouteResult<DecisionsReadResponse>> {
    return this.requestDecisionsAs(asDecisionsVerdict, `/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/unice`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /** GET /workspace/<enc>/api/decisions/thread?id= (Spec 2209): one item's questions and answers, open or closed. */
  async getDecisionThread(workspacePath: string, id: string): Promise<DecisionsRouteResult<DecisionsThreadResponse>> {
    return this.requestDecisionsAs(
      asThreadVerdict,
      `/workspace/${encodeWorkspacePath(workspacePath)}/api/decisions/thread?id=${encodeURIComponent(id)}`,
    );
  }

  /**
   * GET /api/machine/attention-history (Spec 2303): the kept log of Attention items and requests, of
   * every workspace Tower has a record of, newest first. A Tower older than the log answers
   * `unreadable`, with status 404.
   */
  async getAttentionHistory(query: AttentionHistoryQuery = {}): Promise<DecisionsRouteResult<AttentionHistoryResponse>> {
    const params = new URLSearchParams();
    if (query.workspace !== undefined) params.set('workspace', query.workspace);
    if (query.id !== undefined) params.set('id', query.id);
    if (query.since !== undefined) params.set('since', query.since);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.open) params.set('open', '1');
    const search = params.toString();
    return this.requestDecisionsAs(
      asHistoryVerdict,
      `/api/machine/attention-history${search === '' ? '' : `?${search}`}`,
      {},
      Math.max(ATTENTION_HISTORY_TIMEOUT_MS, this.requestTimeoutMs),
    );
  }

  /**
   * GET /workspace/<enc>/api/decisions/image?path=: one image a decisions item references (#1938),
   * as bytes and type. `imagePath` is as written in the item: relative to the decisions file, or
   * `/`-rooted at the workspace. Tower contains it to the workspace; a refusal keeps its code and
   * message. A 2xx answer that is not an image is `unreadable`.
   */
  async getDecisionImage(workspacePath: string, imagePath: string): Promise<DecisionImageRouteResult> {
    const encoded = encodeWorkspacePath(workspacePath);
    const outcome = await this.requestBinary(`/workspace/${encoded}/api/decisions/image?path=${encodeURIComponent(imagePath)}`);
    if ('bytes' in outcome) {
      if (!outcome.contentType.toLowerCase().startsWith('image/')) return { kind: 'unreadable', status: outcome.status };
      return { kind: 'image', bytes: outcome.bytes, contentType: outcome.contentType };
    }
    if (outcome.status === 0) return { kind: 'unreachable', error: outcome.error ?? 'Tower unreachable' };
    const refusal = asDecisionsRefusal(outcome.body);
    if (!refusal) return { kind: 'unreadable', status: outcome.status };
    return { kind: 'verdict', status: outcome.status, verdict: refusal };
  }

  /**
   * POST /api/canvas/command: drive one open artifact-canvas view (spec 1401).
   *
   * `target.workspace` is required and scopes the lookup; `target.file` narrows to one document,
   * and omitting it targets the workspace's most recently active view. `options.count` repeats a
   * traversal command and is rejected by Tower on any other.
   *
   * Never rejects. A resolved promise always carries Tower's verdict, except for `unreachable`,
   * which this client synthesizes when there was no answer at all — that distinction is the
   * reason the call exists in this shape, since "no canvas is open" and "Tower is down" must not
   * look alike to a controller.
   */
  async sendCanvasCommand(
    command: CanvasCommand,
    target: { workspace: string; file?: string },
    options?: { count?: number },
  ): Promise<CanvasCommandClientResult> {
    const payload: CanvasCommandRequest = { workspace: target.workspace, command };
    if (target.file !== undefined) payload.file = target.file;
    if (options?.count !== undefined) payload.count = options.count;

    const outcome = await this.requestPreservingBody(CANVAS_COMMAND_ROUTE, {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (outcome.status === 0) {
      return { ok: false, code: 'unreachable', error: outcome.error ?? 'Tower unreachable' };
    }
    const verdict = parseCanvasCommandResult(outcome.body);
    if (verdict) return verdict;
    // A response we cannot fully verify is not a verdict, so it is reported as such rather than
    // being flattened into a success or an arbitrary failure code.
    return {
      ok: false,
      code: 'unreachable',
      error: `Unreadable response from Tower (HTTP ${outcome.status})`,
    };
  }

  /**
   * POST /api/canvas/views: a HOST registers one live canvas view and receives its Tower-minted
   * id. Host-side lifecycle, deliberately absent from the controller subpath — controllers drive
   * views, hosts own them.
   */
  async registerCanvasView(
    workspace: string,
    file: string,
  ): Promise<{ ok: boolean; viewId?: string; file?: string; error?: string }> {
    const result = await this.request<{ ok: boolean; viewId: string; file: string }>(
      CANVAS_VIEWS_ROUTE,
      { method: 'POST', body: JSON.stringify({ workspace, file }) },
    );
    if (!result.ok || !result.data) return { ok: false, error: result.error ?? 'Registration failed' };
    return { ok: true, viewId: result.data.viewId, file: result.data.file };
  }

  /**
   * POST /api/canvas/views/:viewId/heartbeat: keep a view's lease alive, and with
   * `focused: true` mark it the most recently active target.
   *
   * `unknownView` distinguishes "Tower has forgotten this id" (a restart, an expired lease) from
   * a transport problem, because the host's response to the two differs: re-register, versus try
   * again later.
   */
  async heartbeatCanvasView(
    viewId: string,
    focused?: boolean,
  ): Promise<{ ok: boolean; unknownView: boolean; error?: string }> {
    const body: { focused?: boolean } = {};
    if (focused !== undefined) body.focused = focused;
    const result = await this.request<{ ok: boolean }>(
      `${CANVAS_VIEWS_ROUTE}/${encodeURIComponent(viewId)}/heartbeat`,
      { method: 'POST', body: JSON.stringify(body) },
    );
    if (result.ok) return { ok: true, unknownView: false };
    return { ok: false, unknownView: result.status === 404, error: result.error };
  }

  /** DELETE /api/canvas/views/:viewId: the host's view is gone. */
  async unregisterCanvasView(viewId: string): Promise<{ ok: boolean; error?: string }> {
    const result = await this.request<{ ok: boolean }>(
      `${CANVAS_VIEWS_ROUTE}/${encodeURIComponent(viewId)}`,
      { method: 'DELETE' },
    );
    if (result.ok) return { ok: true };
    return { ok: false, error: result.error };
  }

  /**
   * Subscribe to Tower's SSE stream (`/api/events`). Calls `onEnvelope` for
   * each decoded event and `onStatus(true|false)` as the connection comes up
   * or drops. Reconnects with backoff until the returned disposer is called.
   * Consumers typically ignore the event body and re-fetch overview on any
   * event (the established Tower-client pattern). `sleep` is injectable for
   * tests. Lifted from `@cluesmith/codev-client` (issue #1189 absorption).
   */
  subscribeEvents(handlers: {
    onEnvelope?: (env: SseEnvelope) => void;
    onStatus?: (online: boolean) => void;
    sleep?: (ms: number) => Promise<void>;
  }): () => void {
    const sleep = handlers.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    let stopped = false;
    let abort: AbortController | null = null;

    const run = async (): Promise<void> => {
      let backoffMs = 500;
      while (!stopped) {
        abort = new AbortController();
        try {
          const authKey = this.getAuthKey();
          const headers: Record<string, string> = { Accept: 'text/event-stream' };
          if (authKey) {
            headers['codev-tower-key'] = authKey;
          }
          const res = await this.fetchFn(`${this.baseUrl}/api/events`, {
            headers,
            signal: abort.signal,
          });
          if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`);
          handlers.onStatus?.(true);
          backoffMs = 500;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            buffer = parseSseText(buffer, (env) => handlers.onEnvelope?.(env));
          }
        } catch {
          // fall through to reconnect
        }
        if (stopped) break;
        handlers.onStatus?.(false);
        await sleep(backoffMs);
        backoffMs = Math.min(backoffMs * 2, 10_000);
      }
    };

    run();
    return () => {
      stopped = true;
      abort?.abort();
    };
  }

  /** The base URL, exposed for opening browser links (e.g. a PR url) and tests. */
  get url(): string {
    return this.baseUrl;
  }
}
