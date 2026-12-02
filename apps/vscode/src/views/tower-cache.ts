import * as vscode from 'vscode';
import { deriveAttention } from '@cluesmith/codev-sdk/builder-helpers';
import type { AttentionSummary } from '@cluesmith/codev-sdk/builder-helpers';
import type { TowerWorkspace } from '@cluesmith/codev-sdk/tower-client';
import type { OverviewData } from '@cluesmith/codev-types';
import type { ConnectionManager } from '../connection-manager.js';
import { eventWorkspace } from '../sse-workspace-scope.js';
import { overviewSignature } from './overview-signature.js';

/**
 * A workspace paired with its derived attention roll-up (the Tower view's per-row datum) and the
 * overview that attention was derived from.
 */
export interface FleetEntry {
  workspace: TowerWorkspace;
  attention: AttentionSummary;
  /**
   * The workspace's last-known-good overview: the latest successful fetch, kept across a failed
   * one. `null` for a dormant workspace (never fetched) and for an active one whose overview has
   * not yet been fetched successfully. The object is the cache's own copy, shared by every reader:
   * treat it as read-only (copy before sorting or otherwise mutating).
   */
  overview: OverviewData | null;
}

/** How often the fallback poll re-fetches the fleet when SSE isn't delivering (ms). */
const POLL_INTERVAL_MS = 20_000;

/** Trailing debounce (ms) collapsing SSE/poll-triggered refreshes so a burst is one fetch. */
export const REFRESH_DEBOUNCE_MS = 300;

/**
 * Longest a pending refresh may wait (ms), however often events keep coming. Without it, events
 * less than `REFRESH_DEBOUNCE_MS` apart restart the debounce forever and the fleet never updates
 * (Issue #2036).
 */
export const REFRESH_MAX_WAIT_MS = 1_000;

/**
 * Longest a committed refresh may go without firing when no signature changed (ms): bounds only
 * clock-derived text coarser than the signature carries (see `OverviewCache`'s constant).
 */
const MAX_SILENT_COMMIT_MS = 10 * 60_000;

/**
 * Cross-workspace attention cache for the Tower view.
 *
 * Tower is machine-global (one daemon serving every workspace), so this window's shared
 * `TowerClient` can read *every* workspace: `listWorkspaces()` for the set, then a per-workspace
 * `getOverview(path)` fan-out for the active ones, each projected through the SDK's `deriveAttention`
 * (never re-derived here). The single-workspace `OverviewCache` can't serve this — hence a second
 * cache — but there is still exactly **one** SSE stream: this cache subscribes to
 * `connectionManager.onSSEEvent`, the stream ConnectionManager already owns, and never opens its own
 * `EventSource` (the #1211 connection-pool lesson).
 *
 * Refresh triggers (Issue #2036 made them proportionate, because every window's fan-out is
 * synchronous work on Tower's event loop that stalls every relayed terminal):
 * - an SSE event naming a workspace this fleet holds as **active** refetches that workspace's
 *   overview only (a *targeted* refresh);
 * - an unscoped event, one naming an unknown or dormant workspace (a start arrives that way), a
 *   reconnect, the fallback poll, and a manual `refresh()` do the *full* fan-out; so does a
 *   targeted fetch that fails, since a stopped workspace answers that way;
 * - triggers collect behind a trailing debounce with a maximum wait, so a burst is one fetch and a
 *   sustained stream still refreshes once per `REFRESH_MAX_WAIT_MS`.
 *
 * Ordering: a list sequence lets only the newest full fan-out commit the list (membership, names,
 * `active`, order), and a per-workspace sequence lets only the newest fetch of a workspace commit
 * its overview and attention, whichever path made it. `getOverview` failures never clobber a
 * workspace's last-known attention or overview (the #916 last-known-good pattern).
 *
 * `onDidChange` fires only when the list, an attention summary or an overview's signature changed,
 * or `MAX_SILENT_COMMIT_MS` (10 min) passed since the last fire.
 *
 * Each active workspace's overview is kept, not just its attention, so other views can render any
 * workspace's architects and builders from the fan-out this cache already makes — no extra request.
 */
export class TowerFleetCache {
  private entries: FleetEntry[] = [];
  private lastAttention = new Map<string, AttentionSummary>();
  private lastOverview = new Map<string, OverviewData>();
  /** One counter for every sequence, so any two fetches are ordered by when they started. */
  private seqCounter = 0;
  /** The sequence of the newest full fan-out: only it may commit the list. */
  private listSeq = 0;
  /** Per workspace path, the sequence of the newest fetch of its overview. */
  private readonly workspaceSeq = new Map<string, number>();
  private loaded = false;
  private firedSignature: string | null = null;
  private firedAt = 0;

  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  private readonly subscriptions: vscode.Disposable[] = [];
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingFull = false;
  private readonly pendingTargets = new Set<string>();
  /** Workspaces an event named that were not in the fleet, awaiting the fan-out that should list them. */
  private readonly unlistedNames = new Set<string>();
  /** Workspaces already reported as never matching the fleet, so each is logged once. */
  private readonly reportedUnmatched = new Set<string>();
  private refreshing = false;
  private rerunQueued = false;

  /**
   * @param log receives a one-time note per workspace when an event names a workspace that even a
   *   full fan-out does not list. That means Tower spelled one workspace two ways, and the
   *   targeted refetch never engages for it; without this note the fallback would be silent.
   */
  constructor(
    private connectionManager: ConnectionManager,
    private readonly now: () => number = Date.now,
    private readonly log: (message: string) => void = () => {},
  ) {
    this.subscriptions.push(
      connectionManager.onSSEEvent(({ data }) => { this.onSSEEvent(data); }),
      // Recovery from a dropped connection is reconnect-driven: an SSE drop flips the state to
      // disconnected/reconnecting (connection-manager.ts), and the return to `connected` after the
      // health-checked reconnect re-fetches the fleet here. (Fetching *while* disconnected is a
      // deliberate no-op — Tower is unreachable, so it would only fail into last-known-good.)
      connectionManager.onStateChange((state) => { if (state === 'connected') { this.scheduleFull(); } }),
    );
    // Low-frequency poll for the two cases SSE events don't cover while the connection is up: list
    // changes Tower never pushes and a silently-stalled stream. `fetchFleet()` self-guards on
    // `connected`, so a tick while disconnected is a cheap no-op.
    this.pollTimer = setInterval(() => { this.scheduleFull(); }, POLL_INTERVAL_MS);
  }

  /** Route an SSE event: targeted for an active workspace this fleet holds, else a full fan-out. */
  private onSSEEvent(data: string): void {
    const named = eventWorkspace(data);
    if (named !== null && this.isActiveInFleet(named)) {
      this.pendingTargets.add(named);
      this.scheduleFlush();
      return;
    }
    if (named !== null && !this.entries.some(entry => entry.workspace.path === named)) {
      this.unlistedNames.add(named);
    }
    this.scheduleFull();
  }

  private isActiveInFleet(path: string): boolean {
    return this.entries.some(entry => entry.workspace.path === path && entry.workspace.active);
  }

  private scheduleFull(): void {
    this.pendingFull = true;
    this.scheduleFlush();
  }

  /**
   * Coalesce refresh triggers behind a trailing debounce, bounded by a maximum wait. Tower
   * broadcasts SSE stream-wide and this cache runs in every window, so an un-debounced refresh
   * would fetch on *every* event in *every* window; the maximum wait keeps a sustained stream from
   * postponing the refresh indefinitely. Direct callers (the activate/deactivate actions) use
   * `refresh()` for an immediate update.
   */
  private scheduleFlush(): void {
    if (this.debounceTimer !== null) { clearTimeout(this.debounceTimer); }
    this.debounceTimer = setTimeout(() => { this.flush(); }, REFRESH_DEBOUNCE_MS);
    if (this.maxWaitTimer === null) {
      this.maxWaitTimer = setTimeout(() => { this.flush(); }, REFRESH_MAX_WAIT_MS);
    }
  }

  /** Run what is pending: one full fan-out (which covers any targets), else each target. */
  private flush(): void {
    this.clearDebounce();
    if (this.pendingFull) {
      this.pendingFull = false;
      this.pendingTargets.clear();
      this.refresh();
      return;
    }
    const targets = [...this.pendingTargets];
    this.pendingTargets.clear();
    for (const path of targets) { this.refreshWorkspace(path); }
  }

  private clearDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer !== null) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
  }

  /** Current fleet, in Tower's list order. The Tower view applies label + urgency ordering. */
  getFleet(): FleetEntry[] {
    return this.entries;
  }

  /**
   * The last-known-good overview of the workspace at `path` (Tower's spelling, as in
   * `FleetEntry.workspace.path`). `null` when the workspace is dormant, not in the fleet, or has
   * not yet been fetched successfully. Returned by reference, the same object as the fleet entry's
   * `overview`: read-only for callers.
   */
  getOverview(path: string): OverviewData | null {
    return this.lastOverview.get(path) ?? null;
  }

  /** True once the first successful fetch has populated the cache (drives the loading vs empty state). */
  isLoaded(): boolean {
    return this.loaded;
  }

  /** Number of workspaces that currently need a human — the machine-wide badge count. */
  getAttentionCount(): number {
    let count = 0;
    for (const entry of this.entries) {
      if (!entry.attention.isEmpty) { count++; }
    }
    return count;
  }

  /**
   * Re-fetch the fleet, coalescing concurrent calls. Only one fan-out runs at a time; a call that
   * arrives while one is in flight schedules exactly one trailing rerun (so a poll tick or action
   * during a slow ~20s fan-out can't stack parallel fan-outs or invalidate each other).
   */
  async refresh(): Promise<void> {
    if (this.refreshing) {
      this.rerunQueued = true;
      return;
    }
    this.refreshing = true;
    try {
      await this.fetchFleet();
    } finally {
      this.refreshing = false;
      if (this.rerunQueued) {
        this.rerunQueued = false;
        await this.refresh();
      }
    }
  }

  /**
   * The full fan-out. A not-`connected` state or absent client returns without touching the cache
   * (keep last-known-good). A transient list failure — `listWorkspaces()` returns `[]` for any
   * HTTP/timeout error, indistinguishable from a genuinely empty registry — is not allowed to blank
   * a populated fleet; only the first load may commit an empty list. That rule is checked at commit
   * time, against the list held then. A dormant workspace contributes an empty summary and a `null`
   * overview without a fetch; an active workspace whose overview fetch fails keeps its previous
   * attention and overview. Workspaces that are dormant or gone from the list drop their retained
   * overview with the commit.
   *
   * Commit (only while this is the newest fan-out, `listSeq`): the list metadata is this fan-out's.
   * For each workspace, this fan-out's overview is used only while its per-workspace sequence is
   * still the newest; a targeted fetch that started later and already landed keeps its result.
   */
  private async fetchFleet(): Promise<void> {
    const client = this.connectionManager.getClient();
    if (!client || this.connectionManager.getState() !== 'connected') {
      return;
    }
    const mySeq = ++this.seqCounter;
    this.listSeq = mySeq;

    const workspaces = await client.listWorkspaces();
    if (mySeq !== this.listSeq) { return; }

    const fetched = await Promise.all(workspaces.map(async (workspace) => {
      if (!workspace.active) { return { workspace, seq: 0, overview: null }; }
      const seq = ++this.seqCounter;
      this.workspaceSeq.set(workspace.path, seq);
      return { workspace, seq, overview: await client.getOverview(workspace.path) };
    }));
    if (mySeq !== this.listSeq) { return; }
    if (workspaces.length === 0 && this.entries.length > 0) {
      // Almost certainly a transient list failure (registered workspaces persist across
      // deactivation), so keep last-known-good rather than flashing "No workspaces".
      return;
    }

    const entries = fetched.map(({ workspace, seq, overview }): FleetEntry => {
      if (!workspace.active) {
        return { workspace, attention: deriveAttention(null), overview: null };
      }
      const superseded = this.workspaceSeq.get(workspace.path) !== seq;
      if (superseded || overview === null) {
        // A newer targeted result already landed, or a transient fetch failure: keep this
        // workspace's current attention and overview rather than regress or blank it.
        return {
          workspace,
          attention: this.lastAttention.get(workspace.path) ?? deriveAttention(null),
          overview: this.lastOverview.get(workspace.path) ?? null,
        };
      }
      return { workspace, attention: deriveAttention(overview), overview };
    });

    this.entries = entries;
    this.lastAttention = new Map(entries.map((e) => [e.workspace.path, e.attention]));
    this.lastOverview = new Map();
    for (const entry of entries) {
      if (entry.overview !== null) { this.lastOverview.set(entry.workspace.path, entry.overview); }
    }
    for (const path of [...this.workspaceSeq.keys()]) {
      if (!this.isActiveInFleet(path)) { this.workspaceSeq.delete(path); }
    }
    this.loaded = true;
    this.reportUnmatchedNames();
    this.fireIfChanged();
  }

  /**
   * After a full fan-out, an event-named workspace that the list still does not hold was spelled
   * differently from the list. Say so once per name: the targeted refetch can never engage for it.
   */
  private reportUnmatchedNames(): void {
    for (const named of this.unlistedNames) {
      if (this.entries.some(entry => entry.workspace.path === named) || this.reportedUnmatched.has(named)) { continue; }
      this.reportedUnmatched.add(named);
      this.log(`[Fleet] Tower named workspace ${named} in an event, but /api/workspaces does not list that spelling; events for it will refresh the whole fleet.`);
    }
    this.unlistedNames.clear();
  }

  /**
   * A targeted refresh: one workspace's overview. Commits only while it is the newest fetch of that
   * workspace and the committed list still holds the workspace as active. A failed fetch keeps
   * last-known-good and asks for one full fan-out, since a workspace that just stopped answers this
   * way and only the list can show it dormant.
   */
  private async refreshWorkspace(path: string): Promise<void> {
    const client = this.connectionManager.getClient();
    if (!client || this.connectionManager.getState() !== 'connected') {
      return;
    }
    const seq = ++this.seqCounter;
    this.workspaceSeq.set(path, seq);
    const overview = await client.getOverview(path);
    if (this.workspaceSeq.get(path) !== seq) { return; }
    const index = this.entries.findIndex(entry => entry.workspace.path === path && entry.workspace.active);
    if (index < 0) { return; }
    if (overview === null) {
      this.scheduleFull();
      return;
    }
    const attention = deriveAttention(overview);
    this.entries = this.entries.map((entry, i) => {
      if (i !== index) { return entry; }
      return { ...entry, attention, overview };
    });
    this.lastAttention.set(path, attention);
    this.lastOverview.set(path, overview);
    this.fireIfChanged();
  }

  /** Fire when the fleet's signature changed, or when the last fire is `MAX_SILENT_COMMIT_MS` old. */
  private fireIfChanged(): void {
    const now = this.now();
    const signature = JSON.stringify(this.entries.map(entry => {
      let overview: string | null = null;
      if (entry.overview !== null) { overview = overviewSignature(entry.overview, now); }
      return [entry.workspace, entry.attention, overview];
    }));
    if (signature === this.firedSignature && now - this.firedAt < MAX_SILENT_COMMIT_MS) { return; }
    this.firedSignature = signature;
    this.firedAt = now;
    this.changeEmitter.fire();
  }

  dispose(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.clearDebounce();
    for (const sub of this.subscriptions) { sub.dispose(); }
    this.changeEmitter.dispose();
  }
}
