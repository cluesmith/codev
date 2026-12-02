/**
 * Issue #2036: an expanded builder row keeps its changed-file list current on a timer, now that
 * agent tool calls no longer redraw the whole tree. Covers the timer's start/stop rules and the
 * wiring in both act-mode views (the Agents view and the Cockpit).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('vscode', () => {
  class FakeEventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    readonly event = (listener: (e: T) => void): { dispose: () => void } => {
      this.listeners.push(listener);
      return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
    };
    fire = (e: T) => { this.listeners.forEach((l) => l(e)); };
  }
  class TreeItem {
    id?: string;
    constructor(public label: string, public collapsibleState?: number) {}
  }
  return { EventEmitter: FakeEventEmitter, TreeItem, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 } };
});

const vscode = await import('vscode');
const { ExpandedBuilderRefresher, EXPANDED_BUILDER_REFRESH_MS } = await import('../views/expanded-builder-refresher.js');
const { BuilderTreeItem } = await import('../views/builder-tree-item.js');
const { BUILDER_DIFF_TTL_MS } = await import('../views/builder-diff-cache.js');

function row(builderId: string, version = 0) {
  const item = new BuilderTreeItem(builderId, builderId);
  item.id = `builder:${builderId}#${version}`;
  return item;
}

function fakeView() {
  const expand = new vscode.EventEmitter<{ element: unknown }>();
  const collapse = new vscode.EventEmitter<{ element: unknown }>();
  const visibility = new vscode.EventEmitter<unknown>();
  const view = {
    visible: true,
    onDidExpandElement: expand.event,
    onDidCollapseElement: collapse.event,
    onDidChangeVisibility: visibility.event,
  };
  return {
    view,
    expand: (element: unknown) => expand.fire({ element }),
    collapse: (element: unknown) => collapse.fire({ element }),
    setVisible: (visible: boolean) => { view.visible = visible; visibility.fire({ visible }); },
  };
}

function setup(builders = new Set(['b1', 'b2'])) {
  const v = fakeView();
  const fire = vi.fn();
  /** Each builder's current file-list key; a test changes one to simulate edited files. */
  const files = new Map<string, string>([['b1', 'v1'], ['b2', 'v1']]);
  const fileListKey = vi.fn(async (id: string) => files.get(id) ?? null);
  const refresher = new ExpandedBuilderRefresher<unknown>({
    view: v.view as never,
    fire,
    builderExists: (id) => builders.has(id),
    fileListKey,
  });
  return { ...v, fire, refresher, builders, files, fileListKey };
}

const tick = (n = 1) => vi.advanceTimersByTimeAsync(EXPANDED_BUILDER_REFRESH_MS * n);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('ExpandedBuilderRefresher', () => {
  it('ticks just past the diff cache TTL, so every tick recomputes the file list', () => {
    // The cache stamps an entry after its git work finishes; an interval equal to the TTL would
    // land inside the previous entry's lifetime on every second tick.
    expect(EXPANDED_BUILDER_REFRESH_MS).toBeGreaterThan(BUILDER_DIFF_TTL_MS);
  });

  it('refreshes an expanded, visible row only when its file list changed (no tree work otherwise)', async () => {
    const s = setup();
    const r = row('b1');
    s.expand(r);
    await tick(3);
    expect(s.fileListKey).toHaveBeenCalled();
    expect(s.fire).not.toHaveBeenCalled();         // unchanged list: no targeted refresh
    s.files.set('b1', 'v2');
    await tick();
    expect(s.fire).toHaveBeenCalledTimes(1);
    expect(s.fire).toHaveBeenLastCalledWith(r);
    await tick(2);
    expect(s.fire).toHaveBeenCalledTimes(1);
  });

  it('tracks a row whose children were requested without an expand event (VS Code restored it)', async () => {
    const s = setup();
    const r = row('b1');
    s.refresher.childrenRequested(r);              // no onDidExpandElement: state restored on reload
    await tick();
    s.files.set('b1', 'v2');
    await tick();
    expect(s.fire).toHaveBeenCalledTimes(1);
    expect(s.fire).toHaveBeenLastCalledWith(r);
    s.collapse(r);
    expect(s.refresher.isRunning()).toBe(false);
  });

  it('a children request for a non-builder row starts nothing', () => {
    const s = setup();
    s.refresher.childrenRequested(new vscode.TreeItem('group'));
    expect(s.refresher.isRunning()).toBe(false);
  });

  it('does nothing for non-builder rows, or while nothing is expanded', async () => {
    const s = setup();
    s.expand(new vscode.TreeItem('group'));
    await tick(3);
    expect(s.fire).not.toHaveBeenCalled();
    expect(s.refresher.isRunning()).toBe(false);
  });

  it('stops on collapse', async () => {
    const s = setup();
    const r = row('b1');
    s.expand(r);
    s.collapse(r);
    expect(s.refresher.isRunning()).toBe(false);
    s.files.set('b1', 'v2');
    await tick(3);
    expect(s.fire).not.toHaveBeenCalled();
  });

  it('pauses while the view is hidden; a change made meanwhile shows as soon as it is visible again', async () => {
    const s = setup();
    s.expand(row('b1'));
    await vi.advanceTimersByTimeAsync(0);          // baseline recorded at expansion
    s.setVisible(false);
    s.files.set('b1', 'v2');
    await tick(3);
    expect(s.fire).not.toHaveBeenCalled();
    s.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);          // no tick needed: checked on becoming visible
    expect(s.fire).toHaveBeenCalledTimes(1);
  });

  it('stops on dispose', async () => {
    const s = setup();
    s.expand(row('b1'));
    s.refresher.dispose();
    expect(s.refresher.isRunning()).toBe(false);
    s.files.set('b1', 'v2');
    await tick(3);
    expect(s.fire).not.toHaveBeenCalled();
  });

  it('stops when the row\'s builder leaves the overview', async () => {
    const s = setup();
    s.expand(row('b1'));
    s.builders.delete('b1');
    await tick();
    expect(s.fire).not.toHaveBeenCalled();
    expect(s.refresher.isRunning()).toBe(false);
  });

  it('fires the latest rendered object for the row, and drops a row the accordion re-versioned', async () => {
    const s = setup();
    s.expand(row('b1'));
    await vi.advanceTimersByTimeAsync(0);
    const rerendered = row('b1');
    s.refresher.observe([new vscode.TreeItem('header'), rerendered, row('b2')]);
    s.files.set('b1', 'v2');
    await tick();
    expect(s.fire).toHaveBeenLastCalledWith(rerendered);

    s.refresher.observe([row('b1', 1)]);           // same builder, new id: collapsed by the accordion
    expect(s.refresher.isRunning()).toBe(false);
  });
});

describe('wiring: both act-mode views get the refresher', () => {
  it('BuildersProvider and CockpitProvider expose attachView and observe their rendered rows', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = (f: string) => readFileSync(join(__dirname, '..', 'views', f), 'utf8');
    const ext = readFileSync(join(__dirname, '..', 'extension.ts'), 'utf8');
    for (const file of ['builders.ts', 'cockpit.ts']) {
      expect(src(file), file).toMatch(/attachView\(view: RefresherView</);
      expect(src(file), file).toMatch(/this\.expandedBuilders\?\.observe\(children\)/);
      expect(src(file), file).toMatch(/this\.expandedBuilders\?\.childrenRequested\(/);
    }
    expect(ext).toMatch(/buildersProvider\.attachView\(buildersView\)/);
    expect(ext).toMatch(/cockpitProvider\.attachView\(cockpitView\)/);
  });
});
