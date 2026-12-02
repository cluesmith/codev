import * as vscode from 'vscode';
import type { OverviewData } from '@cluesmith/codev-types';
import type { ConnectionManager } from '../connection-manager.js';
import { WorkspaceScope } from '../sse-workspace-scope.js';
import { overviewSignature } from './overview-signature.js';

/** Window (ms) of the SSE refresh throttle: the first event fetches at once, the rest collapse. */
export const SSE_REFRESH_WINDOW_MS = 300;

/**
 * Longest time (ms) a committed refetch may go without firing `onDidChange` when its signature did
 * not change. The signature carries the clock-derived text of the agent rows and the attention
 * summary (`overviewSignature`). It does not carry the backlog's age column (hour-granular in an
 * issue's first day, then days) and `[new]` marker, or the Code Review panel's sent-comment ages:
 * those can be up to this long late, an accepted cosmetic limit. It acts only when a refetch
 * happens.
 */
export const MAX_SILENT_COMMIT_MS = 10 * 60_000;

/**
 * Shared cache for /api/overview data.
 * Refreshed on SSE events, consumed by all Work View TreeDataProviders.
 *
 * Holds last-known-good data: a transient read — the connection not being
 * `connected`, or a failed `/api/overview` fetch — never overwrites populated
 * data with null. Each data-bearing provider (Builders / Backlog / Pull
 * Requests / Recently Closed) renders a falsy cache read as an empty list, so
 * nulling the cache on a brief SSE drop or reconnect blanked all four views at
 * once until the next event re-populated them (#916). Retaining the last value
 * keeps the views stable across the blip. A genuinely empty workspace still
 * renders empty: `TowerClient.getOverview()` returns null only on request
 * failure, never for a valid-but-empty overview.
 *
 * Refetching is scoped, throttled and change-gated (Issue #2036). Tower broadcasts every
 * event to every window, and an agent used to produce one per tool call, so the cache used to
 * refetch and fire for every event in every window, keeping the views' progress bar lit:
 * - an event whose envelope names another workspace is ignored (`WorkspaceScope`, which fails
 *   open: anything not provably another workspace refetches);
 * - SSE-driven refetches are throttled: the first event fetches at once, and any event inside
 *   the following `SSE_REFRESH_WINDOW_MS` schedules exactly one trailing fetch that starts after
 *   it, so a burst still ends on the final server state;
 * - `onDidChange` fires only when the overview's signature (`overviewSignature`) changed, or
 *   when `MAX_SILENT_COMMIT_MS` passed since the last fire. Data is committed on every
 *   successful fetch either way.
 *
 * Freshen-on-reconnect is handled by the extension's own
 * `connectionManager.onStateChange('connected') -> overviewCache.refresh()`
 * wiring (see `extension.ts`), so this class only needs to react to SSE
 * events — it does not subscribe to state changes itself, to avoid a duplicate
 * refresh on every reconnect.
 */
export class OverviewCache {
  private data: OverviewData | null = null;
  private latestSeq = 0;
  private firedSignature: string | null = null;
  private firedAt = 0;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private trailingPending = false;
  private readonly scope: WorkspaceScope;

  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(
    private connectionManager: ConnectionManager,
    private readonly now: () => number = Date.now,
  ) {
    this.scope = new WorkspaceScope(() => connectionManager.getWorkspacePath());
    // Refresh on every non-heartbeat SSE event this window cannot rule out as another workspace's.
    this.subscriptions.push(
      connectionManager.onSSEEvent(({ data }) => { this.onSSEEvent(data); }),
    );
  }

  /**
   * Throttle an SSE-triggered refresh: fetch at once when no window is open, else mark one
   * trailing fetch for the window's end. A trailing fetch reopens the window, so a sustained
   * stream refetches once per window and the last event is always followed by a fetch.
   */
  private onSSEEvent(data: string): void {
    if (this.scope.isForOtherWorkspace(data)) { return; }
    if (this.throttleTimer !== null) {
      this.trailingPending = true;
      return;
    }
    this.refresh();
    this.openThrottleWindow();
  }

  private openThrottleWindow(): void {
    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      if (!this.trailingPending) { return; }
      this.trailingPending = false;
      this.refresh();
      this.openThrottleWindow();
    }, SSE_REFRESH_WINDOW_MS);
  }

  getData(): OverviewData | null {
    return this.data;
  }

  /**
   * Fetch the latest overview from Tower and notify subscribers.
   *
   * Last-write-wins via a sequence counter rather than a load gate: every
   * call increments `latestSeq` and only commits its result if the seq is
   * still current. This guarantees the cache reflects the most-recently
   * requested state even when SSE bursts (e.g. `porch done --pr` →
   * `porch done --merged` → `afx cleanup`) trigger several refreshes back-
   * to-back. A naive `if (loading) return` gate drops requests #2 and #3
   * and freezes the cache on the mid-transition state from request #1
   * until something else triggers an SSE event — the bug this fixes.
   * Cost: N rapid events → N parallel `/api/overview` requests; on
   * localhost-Tower that's negligible.
   *
   * Transient reads never clobber last-known-good: a not-`connected` state (or
   * absent client) returns without touching the cache, and a failed fetch
   * (null result) is likewise ignored. Only a successful fetch — including a
   * valid empty overview — commits a new value; it fires the change event when the
   * signature changed or the last fire is `MAX_SILENT_COMMIT_MS` old.
   */
  async refresh(): Promise<void> {
    const mySeq = ++this.latestSeq;
    const client = this.connectionManager.getClient();
    if (!client || this.connectionManager.getState() !== 'connected') {
      // Transient (disconnected / reconnecting) — keep last-known-good rather
      // than emptying every data view.
      return;
    }

    const workspacePath = this.connectionManager.getWorkspacePath();
    const result = await client.getOverview(workspacePath ?? undefined);
    if (mySeq !== this.latestSeq) { return; }
    if (!result) {
      // Failed fetch — keep last-known-good.
      return;
    }
    this.data = result;
    const now = this.now();
    const signature = overviewSignature(result, now);
    if (signature === this.firedSignature && now - this.firedAt < MAX_SILENT_COMMIT_MS) { return; }
    this.firedSignature = signature;
    this.firedAt = now;
    this.changeEmitter.fire();
  }

  dispose(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    for (const sub of this.subscriptions) { sub.dispose(); }
    this.changeEmitter.dispose();
  }
}
