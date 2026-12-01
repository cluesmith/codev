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
  const refresher = new ExpandedBuilderRefresher<unknown>({
    view: v.view as never,
    fire,
    builderExists: (id) => builders.has(id),
  });
  return { ...v, fire, refresher, builders };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('ExpandedBuilderRefresher', () => {
  it('ticks just past the diff cache TTL, so every tick recomputes the file list', () => {
    // The cache stamps an entry after its git work finishes; an interval equal to the TTL would
    // land inside the previous entry's lifetime on every second tick.
    expect(EXPANDED_BUILDER_REFRESH_MS).toBeGreaterThan(BUILDER_DIFF_TTL_MS);
  });

  it('fires a targeted refresh for an expanded, visible builder row every interval', () => {
    const s = setup();
    const r = row('b1');
    s.expand(r);
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS);
    expect(s.fire).toHaveBeenCalledTimes(1);
    expect(s.fire).toHaveBeenLastCalledWith(r);
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS);
    expect(s.fire).toHaveBeenCalledTimes(2);
  });

  it('tracks a row whose children were requested without an expand event (VS Code restored it)', () => {
    const s = setup();
    const r = row('b1');
    s.refresher.childrenRequested(r);              // no onDidExpandElement: state restored on reload
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS);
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

  it('does nothing for non-builder rows, or while nothing is expanded', () => {
    const s = setup();
    s.expand(new vscode.TreeItem('group'));
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS * 3);
    expect(s.fire).not.toHaveBeenCalled();
    expect(s.refresher.isRunning()).toBe(false);
  });

  it('stops on collapse', () => {
    const s = setup();
    const r = row('b1');
    s.expand(r);
    s.collapse(r);
    expect(s.refresher.isRunning()).toBe(false);
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS * 3);
    expect(s.fire).not.toHaveBeenCalled();
  });

  it('pauses while the view is hidden and resumes when shown', () => {
    const s = setup();
    s.expand(row('b1'));
    s.setVisible(false);
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS * 3);
    expect(s.fire).not.toHaveBeenCalled();
    s.setVisible(true);
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS);
    expect(s.fire).toHaveBeenCalledTimes(1);
  });

  it('stops on dispose', () => {
    const s = setup();
    s.expand(row('b1'));
    s.refresher.dispose();
    expect(s.refresher.isRunning()).toBe(false);
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS * 3);
    expect(s.fire).not.toHaveBeenCalled();
  });

  it('stops when the row\'s builder leaves the overview', () => {
    const s = setup();
    s.expand(row('b1'));
    s.builders.delete('b1');
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS);
    expect(s.fire).not.toHaveBeenCalled();
    expect(s.refresher.isRunning()).toBe(false);
  });

  it('fires the latest rendered object for the row, and drops a row the accordion re-versioned', () => {
    const s = setup();
    s.expand(row('b1'));
    const rerendered = row('b1');
    s.refresher.observe([new vscode.TreeItem('header'), rerendered, row('b2')]);
    vi.advanceTimersByTime(EXPANDED_BUILDER_REFRESH_MS);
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
