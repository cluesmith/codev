import { TOWER_KEY_HEADER, PASTE_IMAGE_MAX_BYTES } from '@cluesmith/codev-types';
import { getApiBase } from './constants.js';
import { PasteImageTooLargeError } from './paste-image.js';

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

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileEntry[];
}

/** An API URL relative to the page's base (`./`), so it works under any path prefix (Codev Cloud's `/t/<name>/`). */
export function apiUrl(endpoint: string): string {
  const base = getApiBase();
  const clean = endpoint.startsWith('/') ? endpoint.slice(1) : endpoint;
  return base + clean;
}

/**
 * Resolve the shared local key (advisory GHSA-xvjp-7748-v88v). Prefer the value
 * Tower injects same-origin at serve time (`window.__CODEV_TOWER_KEY__`) so a
 * direct navigation to a workspace URL works without first visiting the Tower
 * shell; fall back to a previously stored value. The injected value is persisted
 * so later same-origin requests keep working.
 */
export function getWebKey(): string | null {
  const injected = (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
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
  DecisionsDocument,
  DecisionsRefusalCode,
  DecisionsRuleRequest,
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
export type { DecisionsFetchResult, DecisionRulingResult, DecisionImageResult } from '@cluesmith/codev-workspace-views';
import type { DecisionsFetchResult, DecisionRulingResult, DecisionImageResult } from '@cluesmith/codev-workspace-views';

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

/**
 * Spec 1819: one request to a decisions route. Every decisions response carries `ok`;
 * anything else (a 401's plain-text body, a dispatcher `{ error }`) is an error.
 */
async function requestDecisions(endpoint: DecisionsEndpoint, path: string, init: RequestInit): Promise<DecisionRulingResult> {
  let res: Response;
  try {
    res = await fetch(endpoint.base + path, init);
  } catch (err) {
    return { kind: 'error', message: `Could not reach Tower: ${err instanceof Error ? err.message : String(err)}` };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { kind: 'error', message: `Unexpected response from Tower (HTTP ${res.status})` };
  }
  if (isRecord(body) && body.ok === true && isRecord(body.document)
    && typeof body.document.version === 'string' && Array.isArray(body.document.items)) {
    return { kind: 'document', document: body.document as unknown as DecisionsDocument };
  }
  if (isRecord(body) && body.ok === false && typeof body.code === 'string' && typeof body.message === 'string') {
    return { kind: 'refused', code: body.code as DecisionsRefusalCode, message: body.message };
  }
  return { kind: 'error', message: `Unexpected response from Tower (HTTP ${res.status})` };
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

/** Spec 1819: write the owner's ruling into the decisions file; success carries the re-parsed document. */
export async function postDecisionRuling(
  request: DecisionsRuleRequest,
  endpoint: DecisionsEndpoint = DASHBOARD_DECISIONS,
): Promise<DecisionRulingResult> {
  return requestDecisions(endpoint, 'api/decisions/rule', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...endpoint.authHeaders() },
    body: JSON.stringify(request),
  });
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
 * Upload a pasted image to the server and return the temp file path (Issue #252). An image over
 * the limit is refused here, with no request (PasteImageTooLargeError): Tower would refuse it with
 * 413 anyway, and an over-limit upload through the cloud tunnel is what can cost the tunnel
 * session on older Node lines (#2161).
 */
export async function uploadPasteImage(blob: Blob): Promise<{ path: string }> {
  if (blob.size > PASTE_IMAGE_MAX_BYTES) throw new PasteImageTooLargeError(blob.size);
  const res = await fetch(apiUrl('api/paste-image'), {
    method: 'POST',
    headers: {
      'Content-Type': blob.type || 'image/png',
      ...getAuthHeaders(),
    },
    body: blob,
  });
  if (!res.ok) throw new Error(`Image upload failed: ${res.status}`);
  return res.json();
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

// Spec 0097: Tunnel status and control APIs for cloud connection
export type { TunnelStatus } from '@cluesmith/codev-types';
import type { TunnelStatus } from '@cluesmith/codev-types';

const ERROR_STATUS: TunnelStatus = {
  registered: false, state: 'error', uptime: null,
  towerId: null, towerName: null, serverUrl: null, accessUrl: null,
};

export async function fetchTunnelStatus(): Promise<TunnelStatus | null> {
  try {
    const res = await fetch(apiUrl('api/tunnel/status'), { headers: getAuthHeaders() });
    if (res.status === 404) return null; // Tunnel not configured
    if (!res.ok) return ERROR_STATUS; // Server error — distinct from not-registered
    return res.json();
  } catch {
    return ERROR_STATUS; // Network error
  }
}

export async function connectTunnel(): Promise<void> {
  const res = await fetch(apiUrl('api/tunnel/connect'), {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(`Connect failed: ${res.status}`);
}

export async function disconnectTunnel(): Promise<void> {
  const res = await fetch(apiUrl('api/tunnel/disconnect'), {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!res.ok) throw new Error(`Disconnect failed: ${res.status}`);
}
