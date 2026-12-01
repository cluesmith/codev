import type * as vscode from 'vscode';
import { BuilderTreeItem } from './builder-tree-item.js';
import { BUILDER_DIFF_TTL_MS } from './builder-diff-cache.js';

/**
 * How often an expanded builder row's changed-file list is re-queried (ms). Just past the diff
 * cache's TTL: the cache stamps an entry when its git work finishes, a little after the tick that
 * started it, so an interval equal to the TTL would hit the cache on every second tick and halve
 * the refresh rate.
 */
export const EXPANDED_BUILDER_REFRESH_MS = BUILDER_DIFF_TTL_MS + 1_000;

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
 * view is visible and a builder row is expanded, every `intervalMs` it fires a targeted change for
 * that row only, which re-queries its files without redrawing the rest of the tree.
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
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly options: ExpandedBuilderRefresherOptions<T>) {
    const { view } = options;
    this.subscriptions = [
      view.onDidExpandElement(({ element }) => {
        if (element instanceof BuilderTreeItem && element.id !== undefined) {
          this.expanded.set(element.id, element);
          this.reconcile();
        }
      }),
      view.onDidCollapseElement(({ element }) => {
        if (element instanceof BuilderTreeItem && element.id !== undefined) {
          this.expanded.delete(element.id);
          this.reconcile();
        }
      }),
      view.onDidChangeVisibility(() => this.reconcile()),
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

  /** True while the periodic refresh is running. */
  isRunning(): boolean {
    return this.timer !== undefined;
  }

  dispose(): void {
    this.stop();
    this.expanded.clear();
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
    for (const [id, row] of this.expanded) {
      if (!this.options.builderExists(row.builderId)) {
        this.expanded.delete(id);
        continue;
      }
      this.options.fire(row as unknown as T);
    }
    this.reconcile();
  }

  private stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
