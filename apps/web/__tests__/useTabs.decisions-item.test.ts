/**
 * Spec 2045 Phase 4 (R10): `?tab=decisions&item=<id>` in useTabs. The tab is selected and both
 * params leave the URL at once, while the item is kept in state until the Decisions view says it
 * has brought it into view.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { DashboardState } from '@cluesmith/codev-types';
import { useTabs } from '../src/hooks/useTabs.js';

function makeState(overrides: Partial<DashboardState> = {}): DashboardState {
  return {
    architect: null,
    architects: [{ name: 'main', port: 0, pid: 1, terminalId: 'term-main', persistent: false }],
    builders: [],
    utils: [],
    annotations: [],
    decisionsEnabled: true,
    ...overrides,
  };
}

const BASE = '/workspace/Vd29ya3NwYWNl/';

function open(search: string) {
  window.history.replaceState({}, '', `${BASE}${search}`);
}

beforeEach(() => {
  open('');
});

describe('useTabs — the Decisions item deep link (R10)', () => {
  it('selects the tab, keeps the item, and removes both params from the URL', () => {
    open('?tab=decisions&item=main-3');
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.activeTab.id).toBe('decisions');
    expect(result.current.decisionsFocusItem).toBe('main-3');
    expect(window.location.pathname + window.location.search).toBe(BASE);
  });

  it('keeps other params', () => {
    open('?tab=decisions&item=main-3&other=1');
    renderHook(() => useTabs(makeState()));
    expect(window.location.search).toBe('?other=1');
  });

  // Issue #2357: this asserted `?fullscreen=1`, which a reload could not draw. A fullscreen page leaves
  // its address as it is (it never draws the Decisions view, so the item has nothing to focus).
  it('leaves a fullscreen page\'s address as it is', () => {
    open('?tab=decisions&item=main-3&fullscreen=1');
    renderHook(() => useTabs(makeState()));
    expect(window.location.search).toBe('?tab=decisions&item=main-3&fullscreen=1');
  });

  it('holds no item without one, or with an empty one', () => {
    for (const search of ['?tab=decisions', '?tab=decisions&item=']) {
      open(search);
      const { result, unmount } = renderHook(() => useTabs(makeState()));
      expect(result.current.activeTab.id).toBe('decisions');
      expect(result.current.decisionsFocusItem).toBeNull();
      expect(window.location.search).toBe('');
      unmount();
    }
  });

  it('drops the item once it is consumed', () => {
    open('?tab=decisions&item=main-3');
    const { result } = renderHook(() => useTabs(makeState()));
    act(() => result.current.consumeDecisionsFocusItem());
    expect(result.current.decisionsFocusItem).toBeNull();
    expect(result.current.activeTab.id).toBe('decisions');
  });

  it('keeps the item across new states until it is consumed', () => {
    open('?tab=decisions&item=main-3');
    const { result, rerender } = renderHook(({ state }) => useTabs(state), { initialProps: { state: makeState() } });
    rerender({ state: makeState({ teamEnabled: true }) });
    expect(result.current.decisionsFocusItem).toBe('main-3');
  });

  it('waits for the first state, as the tab link does', () => {
    open('?tab=decisions&item=main-3');
    const { result, rerender } = renderHook(({ state }) => useTabs(state), {
      initialProps: { state: null as DashboardState | null },
    });
    expect(result.current.decisionsFocusItem).toBeNull();
    expect(window.location.search).toBe('?tab=decisions&item=main-3');

    rerender({ state: makeState() });
    expect(result.current.activeTab.id).toBe('decisions');
    expect(result.current.decisionsFocusItem).toBe('main-3');
  });

  it('takes no item for another tab, and leaves its param alone', () => {
    open('?tab=analytics&item=main-3');
    const { result } = renderHook(() => useTabs(makeState()));
    expect(result.current.activeTab.id).toBe('analytics');
    expect(result.current.decisionsFocusItem).toBeNull();
    expect(window.location.search).toBe('?item=main-3');
  });
});
