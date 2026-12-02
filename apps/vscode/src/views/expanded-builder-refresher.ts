import type * as vscode from 'vscode';
import { BuilderTreeItem } from './builder-tree-item.js';
import type { OverviewData } from '@cluesmith/codev-types';
import { BUILDER_DIFF_TTL_MS, builderFileListKey, type BuilderDiffCache } from './builder-diff-cache.js';

/**
 * How often an expanded builder row's changed-file list is re-queried (ms). Just past the diff
 * cache's TTL: the cache stamps an entry when its git work finishes, a little after the tick that
 * started it, so an interval equal to the TTL would hit the cache on every second tick and halve
 * the refresh rate.
 */
export const EXPANDED_BUILDER_REFRESH_MS = BUILDER_DIFF_TTL_MS + 1_000;

/**
 * The file-list key of a builder in `data`, read through the diff cache (no tree work), or `null`
 * when the builder or its worktree is not in the overview.
 */
export async function builderFileListKeyFor(
  data: OverviewData | null,
  diffCache: Pick<BuilderDiffCache, 'getDiff'>,
  builderId: string,
): Promise<string | null> {
  const builder = data?.builders.find(b => b.id === builderId);
  if (!builder?.worktreePath) { return null; }
  return builderFileListKey(await diffCache.getDiff(builderId, builder.worktreePath));
}

/** The parts of a `vscode.TreeView` the refresher reads. */
export interface RefresherView<T> {
  readonly visible: boolean;
  readonly onDidChangeVisibility: vscode.Event<unknown>;
  readonly onDidExpandElement: vscode.Event<vscode.TreeViewExpansionEvent<T>>;
  readonly onDidCollapseElement: vscode.Event<vscode.TreeViewExpansionEvent<T>>;
}

export interface ExpandedBuilderRefresherOptions<T> {
  view: RefresherView<T>;
  /** Fire the host's `onDidChangeTreeData` for one row: VS Code then re-queries only its children. */
  fire(node: T): void;
  /** Whether the builder is still in the overview this view renders. */
  builderExists(builderId: string): boolean;
  /**
   * A key of the builder's current changed-file list (paths and statuses), computed off-tree
   * through the diff cache, or `null` when it cannot be read. The row is refreshed only when the
   * key changes, so an unchanged list costs no tree work.
   */
  fileListKey(builderId: string): Promise<string | null>;
  intervalMs?: number;
}

/**
 * Keeps an expanded builder row's changed-file list current (Issue #2036). A row counts as
 * expanded from `onDidExpandElement` or from VS Code asking the host for its children
 * (`childrenRequested`), which also covers an expansion VS Code restored after a reload.
 *
 * The list used to refresh as a side effect: every agent tool call redrew the whole tree, and
 * VS Code re-queries an expanded row's children on each redraw (behind the 15 s diff cache). Now
 * a redraw happens only when the overview visibly changes, so this timer takes over: while the
 * view is visible and a builder row is expanded, every `intervalMs` it reads the builder's file
 * list off-tree (through the diff cache) and, only when that list changed, fires a targeted change
 * for that row, which re-queries its files without redrawing the rest of the tree. An unchanged
 * list costs no tree work: in the web IDE every re-queried level is a round trip, and refreshing
 * an expanded row on every tick lit the view's progress bar on a cycle.
 *
 * Used by every view whose rows can expand a builder (act mode): the Agents view and the
 * Cockpit's tree for this window's workspace. Navigate-mode builder rows are leaves.
 *
 * VS Code resolves a targeted change by element identity, and each redraw makes new row objects,
 * so the host passes every rendered child list to `observe()`, which keeps the latest object for
 * each expanded row. A row the accordion re-versioned (same builder, new id) was collapsed by
 * that, so its entry is dropped. The timer stops on collapse, while the view is hidden, on
 * `dispose()`, and when the row's builder leaves the overview.
 */
export class ExpandedBuilderRefresher<T> implements vscode.Disposable {
  /** Expanded builder rows by row id: the latest rendered object for each. */
  private readonly expanded = new Map<string, BuilderTreeItem>();
  /** Row id → the file-list key its rendered children were built from (the last one seen). */
  private readonly keys = new Map<string, string>();
  private ticking = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly options: ExpandedBuilderRefresherOptions<T>) {
    const { view } = options;
    this.subscriptions = [
      view.onDidExpandElement(({ element }) => {
        if (element instanceof BuilderTreeItem && element.id !== undefined) {
          this.expanded.set(element.id, element);
          this.recordBaseline(element.id, element.builderId);
          this.reconcile();
        }
      }),
      view.onDidCollapseElement(({ element }) => {
        if (element instanceof BuilderTreeItem && element.id !== undefined) {
          this.expanded.delete(element.id);
          this.keys.delete(element.id);
          this.reconcile();
        }
      }),
      // Back in view: check at once, so a change made while hidden shows without waiting a tick.
      view.onDidChangeVisibility(() => {
        this.reconcile();
        if (this.options.view.visible && this.expanded.size > 0) { this.tick(); }
      }),
    ];
  }

  /**
   * The host was asked for `node`'s children. VS Code asks only for an expanded row's children,
   * and it restores a row's expanded state after a window reload without firing
   * `onDidExpandElement`, so this is the evidence for a row that came back expanded.
   */
  childrenRequested(node: T): void {
    if (node instanceof BuilderTreeItem && node.id !== undefined && !this.expanded.has(node.id)) {
      this.expanded.set(node.id, node);
      this.recordBaseline(node.id, node.builderId);
      this.reconcile();
    }
  }

  /** Record a rendered child list, so a targeted change names the object VS Code holds now. */
  observe(nodes: readonly T[]): void {
    if (this.expanded.size === 0) { return; }
    for (const node of nodes) {
      if (!(node instanceof BuilderTreeItem) || node.id === undefined) { continue; }
      if (this.expanded.has(node.id)) {
        this.expanded.set(node.id, node);
        continue;
      }
      for (const [id, row] of this.expanded) {
        if (row.builderId === node.builderId && row.scope === node.scope) { this.expanded.delete(id); }
      }
    }
    this.reconcile();
  }

  /**
   * Record the file list the row's children were just built from (the diff cache answers from the
   * render's own computation), so the first tick can tell a change, including one made while the
   * view was hidden.
   */
  private recordBaseline(id: string, builderId: string): void {
    this.options.fileListKey(builderId).then((key) => {
      if (key !== null && this.expanded.has(id) && !this.keys.has(id)) { this.keys.set(id, key); }
    }, () => {});
  }

  /** True while the periodic refresh is running. */
  isRunning(): boolean {
    return this.timer !== undefined;
  }

  dispose(): void {
    this.stop();
    this.expanded.clear();
    this.keys.clear();
    for (const subscription of this.subscriptions) { subscription.dispose(); }
  }

  private reconcile(): void {
    if (this.expanded.size === 0 || !this.options.view.visible) {
      this.stop();
      return;
    }
    if (this.timer === undefined) {
      this.timer = setInterval(() => this.tick(), this.options.intervalMs ?? EXPANDED_BUILDER_REFRESH_MS);
    }
  }

  private tick(): void {
    if (this.ticking) { return; }
    this.ticking = true;
    this.refreshChanged().finally(() => {
      this.ticking = false;
      this.reconcile();
    });
  }

  /** Fire each expanded row whose file list changed since the last tick; drop rows whose builder left. */
  private async refreshChanged(): Promise<void> {
    for (const [id, row] of [...this.expanded]) {
      if (!this.options.builderExists(row.builderId)) {
        this.expanded.delete(id);
        this.keys.delete(id);
        continue;
      }
      const key = await this.options.fileListKey(row.builderId);
      if (key === null || !this.expanded.has(id)) { continue; }
      const previous = this.keys.get(id);
      this.keys.set(id, key);
      if (previous !== undefined && previous !== key) {
        this.options.fire(this.expanded.get(id) as unknown as T);
      }
    }
  }

  private stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
