import { TOWER_KEY_HEADER, PASTE_IMAGE_MAX_BYTES, DECISIONS_HISTORY_ROUTE } from '@cluesmith/codev-types';
import { getApiBase } from './constants.js';
import { PasteImageTooLargeError, PasteImageUploadError } from './paste-image.js';

// Shared types from @cluesmith/codev-types
export type {
  Builder,
  UtilTerminal,
  Annotation,
  ArchitectState,
  DashboardState,
  TeamMemberGitHubData,
  ReviewBlockingEntry,
  TeamApiMember,
  TeamApiMessage,
  TeamApiResponse,
} from '@cluesmith/codev-types';
import { isDecisionFollowupList } from '../machine/reportShapes.js';

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileEntry[];
}

/**
 * An API URL relative to the page's base (`./`), so it works under any path prefix (Codev Cloud's
 * `/t/<name>/`). `base`: another base relative to the page, a workspace's on Tower's landing page (Spec 2294).
 */
export function apiUrl(endpoint: string, base: string = getApiBase()): string {
  const clean = endpoint.startsWith('/') ? endpoint.slice(1) : endpoint;
  return base + clean;
}

/**
 * The key Tower injected into this page when it served it (`window.__CODEV_TOWER_KEY__`), or null on a
 * page Tower did not serve with one: a host's page, such as Codev Cloud's, or a dev server's. Issue
 * #2403: only this key is ever offered on a terminal's socket, and only such a page opens every session
 * inline. A key in storage is not this Tower's for sure: on Codev Cloud's origin it may be another's.
 */
export function servedWebKey(): string | null {
  return (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ || null;
}

/**
 * Resolve the shared local key (advisory GHSA-xvjp-7748-v88v). Prefer the value
 * Tower injects same-origin at serve time (`window.__CODEV_TOWER_KEY__`) so a
 * direct navigation to a workspace URL works without first visiting the Tower
 * shell; fall back to a previously stored value. The injected value is persisted
 * so later same-origin requests keep working.
 */
export function getWebKey(): string | null {
  const injected = servedWebKey();
  if (injected) {
    try { localStorage.setItem('codev-tower-key', injected); } catch { /* storage may be unavailable */ }
    return injected;
  }
  return localStorage.getItem('codev-tower-key');
}

export function getAuthHeaders(): Record<string, string> {
  const token = getWebKey();
  if (token) {
    // Request authentication (advisory GHSA-xvjp-7748-v88v): Tower reads the
    // shared local key from the codev-tower-key header.
    return { [TOWER_KEY_HEADER]: token };
  }
  return {};
}

export async function fetchState(): Promise<DashboardState> {
  const res = await fetch(apiUrl('api/state'), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch state: ${res.status}`);
  return res.json();
}

/**
 * Spec 786 Phase 4: remove a sibling architect from the current workspace.
 *
 * Uses the workspace-scoped `DELETE /api/architects/:name` route which
 * resolves the workspace from the `/workspace/<base64>/` URL prefix. Returns
 * `{ success: true }` on success, `{ success: false, error }` on failure.
 * `main` is rejected server-side (and gated client-side by the modal UX).
 */
export async function removeArchitect(name: string): Promise<{ success: boolean; error?: string }> {
  const res = await fetch(apiUrl(`api/architects/${encodeURIComponent(name)}`), {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (res.ok) return { success: true };
  // Server returns 400/404 with { success: false, error } JSON for both
  // validation and not-found errors.
  try {
    const body = await res.json();
    return { success: false, error: body?.error ?? `HTTP ${res.status}` };
  } catch {
    return { success: false, error: `HTTP ${res.status}` };
  }
}

// Shared types from @cluesmith/codev-types
export type {
  OverviewBuilder,
  OverviewPR,
  OverviewBacklogItem,
  OverviewRecentlyClosed,
  OverviewData,
  HeldMessage,
  PeerOutboxMessage,
  PeerOutboxResponse,
  PeerQueuePause,
  ProtocolStats,
  AnalyticsResponse,
  DecisionStamp,
  DecisionOption,
  DecisionQaEntry,
  DecisionItemProblem,
  DecisionsFileProblem,
  DecisionItem,
  DecisionsDocument,
  DecisionsRuleRequest,
  DecisionsRefusalCode,
  DecisionsReadResponse,
  DecisionsRuleResponse,
} from '@cluesmith/codev-types';

// Re-import for use in function signatures below
import type {
  AnalyticsResponse,
  TeamApiResponse,
  OverviewData,
  HeldMessage,
  PeerOutboxResponse,
  DashboardState,
  DecisionHistoryCard,
  DecisionHistoryTopic,
  DecisionRequests,
  DecisionsAskRequest,
  DecisionsDocument,
  DecisionsIceBody,
  DecisionsRefusalCode,
  DecisionsRequestBody,
  DecisionsRequestTrackBody,
  DecisionsRuleRequest,
  DecisionsUniceBody,
} from '@cluesmith/codev-types';

export async function fetchAnalytics(range: string, refresh?: boolean): Promise<AnalyticsResponse> {
  const params = new URLSearchParams({ range });
  if (refresh) params.set('refresh', '1');
  const res = await fetch(apiUrl(`api/analytics?${params}`), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch analytics: ${res.status}`);
  return res.json();
}

export async function fetchTeam(): Promise<TeamApiResponse> {
  const res = await fetch(apiUrl('api/team'), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch team: ${res.status}`);
  return res.json();
}

// Spec 1819 / #1938: the decisions results the dashboard's host returns. They are the shared
// Decisions view's host contract (Spec 1963), so they are defined with it.
export type {
  DecisionsFetchResult,
  DecisionRuleResult,
  DecisionRulingResult,
  DecisionImageResult,
  DecisionRequestResult,
  DecisionHistoryResult,
  DecisionHistoryTopicResult,
} from '@cluesmith/codev-workspace-views';
import type {
  DecisionsFetchResult,
  DecisionRuleResult,
  DecisionRulingResult,
  DecisionImageResult,
  DecisionRequestResult,
  DecisionHistoryResult,
  DecisionHistoryTopicResult,
} from '@cluesmith/codev-workspace-views';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Spec 2045: where a workspace's decisions routes are, and the headers that authorize a request to
 * them. The dashboard's own workspace is at its page's base; the Tower page reaches each running
 * workspace at `./workspace/<enc>/`, with the pane's key.
 */
export interface DecisionsEndpoint {
  /** The workspace's base URL, ending in `/`; the routes are `api/decisions…` under it. */
  base: string;
  /** Read on every request, so a key stored after the host was made is still sent. */
  authHeaders: () => Record<string, string>;
}

/** The dashboard's own workspace. */
const DASHBOARD_DECISIONS: DecisionsEndpoint = { base: getApiBase(), authHeaders: getAuthHeaders };

/** A decisions route's answer as JSON, with its status; or why there is none. */
type DecisionsReply =
  | { kind: 'reply'; status: number; body: unknown }
  | { kind: 'error'; message: string };

/** One request to a decisions route, read as JSON. Never thrown. */
async function callDecisions(endpoint: DecisionsEndpoint, path: string, init: RequestInit): Promise<DecisionsReply> {
  let res: Response;
  try {
    res = await fetch(endpoint.base + path, init);
  } catch (err) {
    return { kind: 'error', message: `Could not reach Tower: ${err instanceof Error ? err.message : String(err)}` };
  }
  try {
    return { kind: 'reply', status: res.status, body: await res.json() };
  } catch {
    return { kind: 'error', message: unexpectedReply(res.status) };
  }
}

function unexpectedReply(status: number): string {
  return `Unexpected response from Tower (HTTP ${status})`;
}

/**
 * Every decisions route refuses as `{ ok: false, code, message }`; anything else that is not the
 * route's success (a 401's plain-text body, a dispatcher `{ error }`) is an error.
 */
function refusalOrError(reply: { status: number; body: unknown }): Extract<DecisionRulingResult, { kind: 'refused' | 'error' }> {
  const { body } = reply;
  if (isRecord(body) && body.ok === false && typeof body.code === 'string' && typeof body.message === 'string') {
    return { kind: 'refused', code: body.code as DecisionsRefusalCode, message: body.message };
  }
  return { kind: 'error', message: unexpectedReply(reply.status) };
}

/** Spec 1819: one request to a decisions route whose success carries the document. */
async function requestDecisions(endpoint: DecisionsEndpoint, path: string, init: RequestInit): Promise<DecisionRulingResult> {
  const reply = await callDecisions(endpoint, path, init);
  if (reply.kind === 'error') return reply;
  const { body } = reply;
  if (isRecord(body) && body.ok === true && isRecord(body.document)
    && typeof body.document.version === 'string' && Array.isArray(body.document.items)
    && (!isRecord(body.document.requests) || body.document.requests.followups === undefined || isDecisionFollowupList(body.document.requests.followups))) {
    return { kind: 'document', document: body.document as unknown as DecisionsDocument };
  }
  return refusalOrError(reply);
}

/** Spec 2269: whether a value has the shape of the workspace's requests; a Tower older than Track sends no `tracked`. */
function isDecisionRequests(value: unknown): value is DecisionRequests {
  return isRecord(value) && Array.isArray(value.open) && typeof value.workspaceName === 'string'
    && (value.tracked === undefined || Array.isArray(value.tracked))
    && (value.followups === undefined || isDecisionFollowupList(value.followups))
    && (value.to === null || typeof value.to === 'string');
}

/**
 * Spec 2269: one POST to a requests route, whose success carries the id of the request recorded, ended
 * or (Spec 2299) tracked and the workspace's requests.
 */
async function requestRequests(endpoint: DecisionsEndpoint, path: string, request: object): Promise<DecisionRequestResult> {
  const reply = await callDecisions(endpoint, path, postInit(endpoint, request));
  if (reply.kind === 'error') return reply;
  const { body } = reply;
  if (isRecord(body) && body.ok === true && typeof body.id === 'string' && isDecisionRequests(body.requests)) {
    return { kind: 'requests', id: body.id, requests: body.requests };
  }
  return refusalOrError(reply);
}

/** Spec 1819: read the decisions document (Spec 2045: of the workspace at `endpoint`, the dashboard's by default). */
export async function fetchDecisions(endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS): Promise<DecisionsFetchResult> {
  const result = await requestDecisions(endpoint, 'api/decisions', { headers: endpoint.authHeaders() });
  if (result.kind !== 'refused') return result;
  return result.code === 'not-found'
    ? { kind: 'not-found', message: result.message }
    : { kind: 'error', message: result.message };
}

/**
 * #1938: fetch an image from the workspace with the key, which an `<img>` request cannot carry.
 * `path` is as written in the item: relative to the decisions file, or `/`-rooted at the workspace.
 */
export async function fetchDecisionImage(
  path: string,
  signal: AbortSignal,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionImageResult> {
  try {
    const res = await fetch(`${endpoint.base}api/decisions/image?path=${encodeURIComponent(path)}`, { headers: endpoint.authHeaders(), signal });
    if (res.ok && res.headers.get('Content-Type')?.startsWith('image/')) {
      return { kind: 'image', blob: await res.blob() };
    }
    const body: unknown = await res.json().catch(() => null);
    if (isRecord(body) && body.ok === false && typeof body.message === 'string') {
      return { kind: 'not-loaded', message: body.message };
    }
    return { kind: 'not-loaded', message: `Unexpected response from Tower (HTTP ${res.status})` };
  } catch (err) {
    return { kind: 'not-loaded', message: `Could not reach Tower: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function postInit(endpoint: DecisionsEndpoint, request: object): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...endpoint.authHeaders() },
    body: JSON.stringify(request),
  };
}

function postDecisions(endpoint: DecisionsEndpoint, path: string, request: object): Promise<DecisionRulingResult> {
  return requestDecisions(endpoint, path, postInit(endpoint, request));
}

/**
 * Spec 1819: write the owner's ruling into the decisions file; success carries the re-parsed document.
 * Issue #2431: a request that got no readable answer (the fetch threw, the body is not JSON, or it is
 * neither the document nor a refusal) may still have been written, so it answers `not-known` with the
 * same message, never `error`. Reads and questions keep `error`.
 */
export async function postDecisionRuling(
  request: DecisionsRuleRequest,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionRuleResult> {
  const result = await postDecisions(endpoint, 'api/decisions/rule', request);
  return result.kind === 'error' ? { kind: 'not-known', message: result.message } : result;
}

/** Spec 2209: send the owner's question on an item to its architect; success carries the document with it. */
export async function postDecisionQuestion(
  request: DecisionsAskRequest,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionRulingResult> {
  return postDecisions(endpoint, 'api/decisions/ask', request);
}

/**
 * Spec 2269: send the owner's new request to the workspace's `main` (no `id`), or the owner's reply on
 * request `id`; success carries the workspace's open requests.
 */
export async function postDecisionRequest(
  request: DecisionsRequestBody,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionRequestResult> {
  return requestRequests(endpoint, 'api/decisions/requests', request);
}

/** Spec 2269: end request `id` (the owner's Done); success carries the workspace's open requests. */
export async function postDecisionRequestDone(
  id: string,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionRequestResult> {
  return requestRequests(endpoint, 'api/decisions/requests/done', { id });
}

/** Spec 2299: track a request (the owner's Track); success carries the workspace's requests, open and tracked. */
export async function postDecisionRequestTrack(
  request: DecisionsRequestTrackBody,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionRequestResult> {
  return requestRequests(endpoint, 'api/decisions/requests/track', request);
}

/** Spec 2496: put open items on ice, all or none; success carries the document, the items marked `onIce`. */
export async function postDecisionsIce(
  body: DecisionsIceBody,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionRulingResult> {
  return postDecisions(endpoint, 'api/decisions/ice', body);
}

/** Spec 2496: bring items back from ice; success carries the document. */
export async function postDecisionsUnice(
  body: DecisionsUniceBody,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionRulingResult> {
  return postDecisions(endpoint, 'api/decisions/unice', body);
}

/**
 * Spec 2338: read the workspace's History: the latest topics with `q` empty, else those matching it. A
 * Tower without the route answers its dispatcher's 404, which comes back as an error.
 */
export async function fetchDecisionsHistory(
  q: string,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionHistoryResult> {
  const path = q === '' ? DECISIONS_HISTORY_ROUTE : `${DECISIONS_HISTORY_ROUTE}?q=${encodeURIComponent(q)}`;
  const reply = await callDecisions(endpoint, path, { headers: endpoint.authHeaders() });
  if (reply.kind === 'error') return reply;
  const { body } = reply;
  if (isRecord(body) && body.ok === true && Array.isArray(body.topics) && typeof body.more === 'boolean') {
    return { kind: 'topics', topics: body.topics as DecisionHistoryTopic[], more: body.more };
  }
  return refusalOrError(reply);
}

/** Spec 2338: read one History topic's card, by the key an answer of {@link fetchDecisionsHistory} gave it. */
export async function fetchDecisionsHistoryTopic(
  key: string,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionHistoryTopicResult> {
  const reply = await callDecisions(endpoint, `${DECISIONS_HISTORY_ROUTE}?topic=${encodeURIComponent(key)}`, { headers: endpoint.authHeaders() });
  if (reply.kind === 'error') return reply;
  const { body } = reply;
  if (isRecord(body) && body.ok === true && isRecord(body.topic)
    && (body.topic.type === 'item' || body.topic.type === 'request') && typeof body.topic.key === 'string') {
    return { kind: 'topic', topic: body.topic as unknown as DecisionHistoryCard };
  }
  return refusalOrError(reply);
}

export async function fetchOverview(): Promise<OverviewData> {
  const res = await fetch(apiUrl('api/overview'), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch overview: ${res.status}`);
  return res.json();
}

/**
 * Issue 1450: the workspace's currently-held mailbox rows — the payload behind the
 * held-mail popover, and the same projection `afx inbox` renders.
 *
 * Hits the workspace-scoped `GET /api/inbox`, which resolves the workspace server-side from
 * the `/workspace/<base64>/` URL prefix (the dashboard has no absolute workspace path of its
 * own). Metadata only — never message bodies.
 *
 * Called lazily, on popover open, rather than folded into the 2.5s overview poll: this is a
 * cold path that only matters when the user asks.
 */
export async function fetchInbox(): Promise<HeldMessage[]> {
  const res = await fetch(apiUrl('api/inbox'), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch held messages: ${res.status}`);
  return res.json();
}

/**
 * Spec 1967: messages this workspace sent to another Tower that wait on this Tower for it — the
 * held-mail popover's "waiting for a peer" group, the same rows `afx inbox` lists there.
 *
 * Hits the workspace-scoped `GET /api/peer/outbox`, which takes its workspace from the
 * `/workspace/<base64>/` prefix, as `api/inbox` does. Metadata only: the route carries no body.
 * `null` from a Tower older than Spec 1967, which has no such route and no such mail.
 */
export async function fetchWaitingForPeer(): Promise<PeerOutboxResponse | null> {
  const res = await fetch(apiUrl('api/peer/outbox'), { headers: getAuthHeaders() });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to fetch messages waiting for a peer: ${res.status}`);
  return res.json();
}

export async function refreshOverview(): Promise<void> {
  await fetch(apiUrl('api/overview/refresh'), {
    method: 'POST',
    headers: getAuthHeaders(),
  });
}

export async function createShellTab(): Promise<{ id: string; port: number; name: string }> {
  const res = await fetch(apiUrl('api/tabs/shell'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function createFileTab(filePath: string, line?: number, terminalId?: string): Promise<{ id: string; existing: boolean; line?: number }> {
  const res = await fetch(apiUrl('api/tabs/file'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ path: filePath, line, terminalId }),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export interface FileContent {
  path: string;
  name: string;
  content: string | null;
  language: string;
  isMarkdown: boolean;
  isImage: boolean;
  isVideo: boolean;
  size?: number;
}

export async function fetchFileContent(tabId: string): Promise<FileContent> {
  const res = await fetch(apiUrl(`api/file/${tabId}`), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch file: ${res.status}`);
  return res.json();
}

export function getFileRawUrl(tabId: string): string {
  return apiUrl(`api/file/${tabId}/raw`);
}

export async function saveFile(tabId: string, content: string): Promise<void> {
  const res = await fetch(apiUrl(`api/file/${tabId}/save`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ content }),
  });
  if (!res.ok) throw new Error(await res.text());
}

export async function deleteTab(id: string): Promise<void> {
  const res = await fetch(apiUrl(`api/tabs/${id}`), {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await res.text());
}

export async function fetchFiles(): Promise<FileEntry[]> {
  const res = await fetch(apiUrl('api/files'), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch files: ${res.status}`);
  return res.json();
}

export async function stopAll(): Promise<void> {
  const res = await fetch(apiUrl('api/stop'), {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(await res.text());
}

/**
 * Upload a pasted or attached image, or an attached document (Issue #2460), to the server and return the
 * path Tower kept it at (Issue #252, Spec 2337). `name` is the file's own name: Tower keeps a document under
 * it, made safe, and takes a text file only by it. A file over the limit is refused here, with no request (PasteImageTooLargeError): Tower
 * would refuse it with 413 anyway, and an over-limit upload through the cloud tunnel is what can cost the
 * tunnel session on older Node lines (#2161). Tower's refusal comes back as a PasteImageUploadError with
 * Tower's reason when it gave one. `signal` aborts the upload (an image removed while it uploads).
 * `base` is where it goes: by default the page's own routes; a workspace's (`<workspaceBase>api/paste-image`,
 * the same handler) for an agent of a workspace shown on a page that is not its own (Issue #2401).
 */
export async function uploadPasteImage(blob: Blob, signal?: AbortSignal, base?: string, name?: string): Promise<{ path: string }> {
  if (blob.size > PASTE_IMAGE_MAX_BYTES) {
    const document = !blob.type.startsWith('image/') && (Boolean(name) || blob.type === 'application/pdf');
    throw new PasteImageTooLargeError(blob.size, document);
  }
  const named = name === undefined || name === '' ? '' : `?name=${encodeURIComponent(name)}`;
  const res = await fetch(`${apiUrl('api/paste-image', base)}${named}`, {
    method: 'POST',
    headers: {
      'Content-Type': blob.type || 'image/png',
      ...getAuthHeaders(),
    },
    body: blob,
    signal,
  });
  if (!res.ok) throw new PasteImageUploadError(res.status, await refusalReason(res));
  return res.json();
}

/** The `error` of a JSON refusal, or null when the answer carries none. */
async function refusalReason(res: Response): Promise<string | null> {
  try {
    const body: unknown = JSON.parse(await res.text());
    const error = (body as { error?: unknown } | null)?.error;
    return typeof error === 'string' && error !== '' ? error : null;
  } catch {
    return null;
  }
}

/** Get WebSocket path for a terminal tab's node-pty session. */
export function getTerminalWsPath(tab: { type: string; terminalId?: string }): string | null {
  if (tab.terminalId) {
    // Use window.location.pathname for an absolute path that includes any
    // reverse-proxy prefix (e.g. /t/abc123/workspace/xyz/).
    const path = window.location.pathname;
    const base = path.endsWith('/') ? path : path + '/';
    return `${base}ws/terminal/${tab.terminalId}`;
  }
  return null;
}

// Spec 0092: Git status and recent files APIs for enhanced file browser

export interface GitStatus {
  modified: string[];
  staged: string[];
  untracked: string[];
  error?: string;
}

export function getSSEEventsUrl(): string {
  return apiUrl('api/events');
}

export async function fetchGitStatus(): Promise<GitStatus> {
  const res = await fetch(apiUrl('api/git/status'), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch git status: ${res.status}`);
  return res.json();
}

export interface RecentFile {
  id: string;
  path: string;
  name: string;
  relativePath: string;
}

export async function fetchRecentFiles(): Promise<RecentFile[]> {
  const res = await fetch(apiUrl('api/files/recent'), { headers: getAuthHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch recent files: ${res.status}`);
  return res.json();
}

