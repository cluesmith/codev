/**
 * Issue #2357: a fullscreen page (`?tab=<id>&fullscreen=1`) shows the one tab its address names. `tab=`
 * stays in its address, so a reload shows that tab again; the ordinary layout still removes it once the
 * tab is selected. Other params are kept in both. A fullscreen page whose tab is not among the tabs says
 * so (`tabMissing`), is not moved to a new tab, and does not fall back to another when its own goes.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { DashboardState } from '@cluesmith/codev-types';
import { useTabs } from '../src/hooks/useTabs.js';

function architect(name: string) {
  return { name, port: 0, pid: 1, terminalId: `term-${name}`, persistent: false };
}

function builder(id: string) {
  return { id, name: id, port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec' as const, terminalId: `term-${id}` };
}

function makeState(builders: string[] = ['B1'], overrides: Partial<DashboardState> = {}): DashboardState {
  return {
    architect: null,
    architects: [architect('main'), architect('second')],
    builders: builders.map(builder),
    utils: [{ id: 'U1', name: 'shell', port: 0, pid: 0, terminalId: 'term-u1' }],
    annotations: [],
    ...overrides,
  } as DashboardState;
}

const BASE = '/workspace/Vd29ya3NwYWNl/';

function open(search: string) {
  window.history.replaceState({}, '', `${BASE}${search}`);
}

beforeEach(() => {
  open('');
});

describe('useTabs — the address of a fullscreen page (Issue #2357)', () => {
  it.each([
    ['a builder', '?tab=B1&fullscreen=1', 'B1'],
    ['a shell', '?tab=U1&fullscreen=1', 'U1'],
    ['an architect by name', '?tab=architect:second&fullscreen=1', 'architect:second'],
    ['with view=conversation', '?tab=architect&fullscreen=1&view=conversation', 'architect'],
  ])('selects %s and leaves the address as it was', (_name, search, id) => {
    open(search);
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.activeTab.id).toBe(id);
    expect(result.current.tabMissing).toBe(false);
    expect(window.location.search).toBe(search);
  });

  it('a reload, at the address the first load left, selects the same tab again', () => {
    open('?tab=B1&fullscreen=1&view=conversation');
    const first = renderHook(() => useTabs(makeState()));
    first.unmount();
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.activeTab.id).toBe('B1');
    expect(window.location.search).toBe('?tab=B1&fullscreen=1&view=conversation');
  });

  it.each([
    ['a builder', '?tab=B1&view=conversation&other=1', 'B1', '?view=conversation&other=1'],
    ['an architect by name', '?tab=architect:second&other=1', 'architect:second', '?other=1'],
  ])('the ordinary layout still removes tab= once %s is selected, and keeps other params', (_name, search, id, left) => {
    open(search);
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.activeTab.id).toBe(id);
    expect(window.location.search).toBe(left);
  });
});

describe('useTabs — a fullscreen page whose tab is not there (Issue #2357)', () => {
  it('is not missing while it waits for the first state', () => {
    open('?tab=B9&fullscreen=1');
    const { result } = renderHook(() => useTabs(null));
    expect(result.current.tabMissing).toBe(false);
  });

  it.each([
    ['a tab of no such id', '?tab=B9&fullscreen=1'],
    ['no tab named', '?fullscreen=1'],
  ])('is missing with %s, and selects no terminal', (_name, search) => {
    open(search);
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.tabMissing).toBe(true);
    expect(['architect', 'builder', 'shell']).not.toContain(result.current.activeTab.type);
    expect(window.location.search).toBe(search);
  });

  it('is missing for an architect of no such name, rather than showing the first architect', () => {
    open('?tab=architect:gone&fullscreen=1');
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.tabMissing).toBe(true);
    expect(result.current.activeTab.type).not.toBe('architect');
    expect(window.location.search).toBe('?tab=architect:gone&fullscreen=1');
  });

  it('a reload after its named architect closed says so, and shows the architect if it comes back', () => {
    open('?tab=architect:second&fullscreen=1');
    const first = renderHook(() => useTabs(makeState()));
    expect(first.result.current.activeTab.id).toBe('architect:second');
    first.unmount();

    const alone = makeState(['B1'], { architects: [architect('main')] } as Partial<DashboardState>);
    const { result, rerender } = renderHook(({ state }) => useTabs(state), { initialProps: { state: alone } });
    expect(result.current.tabMissing).toBe(true);
    expect(result.current.activeTab.type).not.toBe('architect');

    rerender({ state: makeState() });
    expect(result.current.tabMissing).toBe(false);
    expect(result.current.activeTab.id).toBe('architect:second');
  });

  it('the ordinary layout still falls back to the first architect for a name it does not have', () => {
    open('?tab=architect:gone');
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.activeTab.id).toBe('architect');
    expect(result.current.tabMissing).toBe(false);
  });
});

describe('useTabs — a fullscreen page on main, which another architect never stands in for (Issue #2357)', () => {
  // While main is not up, the first architect is another, and has the bare id `architect`.
  const withoutMain = () => makeState(['B1'], { architects: [architect('second')] } as Partial<DashboardState>);

  it.each([
    ['architect:main', '?tab=architect:main&fullscreen=1'],
    ['the bare architect', '?tab=architect&fullscreen=1'],
  ])('with %s, opened before main is up: the line, then main without a reload', (_name, search) => {
    open(search);
    const { result, rerender } = renderHook(({ state }) => useTabs(state), { initialProps: { state: withoutMain() } });
    expect(result.current.tabMissing).toBe(true);
    expect(result.current.activeTab.type).not.toBe('architect');

    rerender({ state: makeState() });
    expect(result.current.tabMissing).toBe(false);
    expect(result.current.activeTab.architectName).toBe('main');
    expect(window.location.search).toBe(search);
  });

  it.each([
    ['architect:main', '?tab=architect:main&fullscreen=1'],
    ['the bare architect', '?tab=architect&fullscreen=1'],
  ])('with %s: main gone while another architect takes the id architect, the line; main back, main', (_name, search) => {
    open(search);
    const { result, rerender } = renderHook(({ state }) => useTabs(state), { initialProps: { state: makeState() } });
    expect(result.current.activeTab.architectName).toBe('main');

    rerender({ state: withoutMain() });
    expect(result.current.tabMissing).toBe(true);
    expect(result.current.activeTab.type).not.toBe('architect');

    rerender({ state: makeState() });
    expect(result.current.tabMissing).toBe(false);
    expect(result.current.activeTab.architectName).toBe('main');
  });

  it('a kind of tab is not a tab: ?tab=builder names none, rather than the first builder', () => {
    open('?tab=builder&fullscreen=1');
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.tabMissing).toBe(true);
    expect(result.current.activeTab.type).not.toBe('builder');
  });

  it('the ordinary layout\'s bare architect is still the first architect, main or not', () => {
    open('?tab=architect');
    const { result } = renderHook(() => useTabs(withoutMain()));
    expect(result.current.activeTab.architectName).toBe('second');
  });

  it('is never missing in the ordinary layout', () => {
    for (const search of ['?tab=B9', '']) {
      open(search);
      const { result, unmount } = renderHook(() => useTabs(makeState()));
      expect(result.current.tabMissing).toBe(false);
      unmount();
    }
  });

  it('goes missing when its tab goes, with no other selected, and shows it again if it comes back', () => {
    open('?tab=B1&fullscreen=1');
    const { result, rerender } = renderHook(({ state }) => useTabs(state), { initialProps: { state: makeState(['B1']) } });
    expect(result.current.activeTab.id).toBe('B1');

    rerender({ state: makeState([]) });
    expect(result.current.tabMissing).toBe(true);
    expect(result.current.activeTab.type).not.toBe('architect');

    rerender({ state: makeState(['B1']) });
    expect(result.current.tabMissing).toBe(false);
    expect(result.current.activeTab.id).toBe('B1');
  });

  it('shows a tab that comes after the address was read', () => {
    open('?tab=B2&fullscreen=1');
    const { result, rerender } = renderHook(({ state }) => useTabs(state), { initialProps: { state: makeState(['B1']) } });
    expect(result.current.tabMissing).toBe(true);
    rerender({ state: makeState(['B1', 'B2']) });
    expect(result.current.tabMissing).toBe(false);
    expect(result.current.activeTab.id).toBe('B2');
  });

  it('stays on its tab when a new one is added (a builder, a file)', () => {
    open('?tab=B1&fullscreen=1');
    const { result, rerender } = renderHook(({ state }) => useTabs(state), { initialProps: { state: makeState(['B1']) } });
    rerender({ state: makeState(['B1', 'B2'], { annotations: [{ id: 'F1', file: '/tmp/a.ts', port: 0, pid: 0 }] }) });
    expect(result.current.activeTab.id).toBe('B1');
  });

  it('the ordinary layout still moves to a new file tab, though not to a new builder (Issue #2409), and falls back to the architect when its own goes', () => {
    open('?tab=B1');
    const { result, rerender } = renderHook(({ state }) => useTabs(state), { initialProps: { state: makeState(['B1']) } });
    rerender({ state: makeState(['B1', 'B2']) });
    expect(result.current.activeTab.id).toBe('B1');
    rerender({ state: makeState(['B1', 'B2'], { annotations: [{ id: 'F1', file: '/tmp/a.ts', port: 0, pid: 0 }] }) });
    expect(result.current.activeTab.id).toBe('F1');
    rerender({ state: makeState(['B1', 'B2']) });
    expect(result.current.activeTab.id).toBe('architect');
  });
});
