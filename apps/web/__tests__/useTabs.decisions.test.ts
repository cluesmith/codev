/**
 * Spec 1819 Phase 4: the Decisions tab in useTabs — present with
 * `decisionsEnabled`, absent without it, and sticky for the page session once shown.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { DashboardState, OverviewAttention } from '@cluesmith/codev-types';
import { useTabs } from '../src/hooks/useTabs.js';

function makeState(overrides: Partial<DashboardState>): DashboardState {
  return {
    architect: null,
    architects: [{ name: 'main', port: 0, pid: 1, terminalId: 'term-main', persistent: false }],
    builders: [],
    utils: [],
    annotations: [],
    ...overrides,
  };
}

beforeEach(() => {
  window.history.replaceState({}, '', '/workspace/Vd29ya3NwYWNl/');
});

describe('useTabs — Decisions tab (Spec 1819)', () => {
  it('shows a non-closable Decisions tab when the workspace has the decisions file', () => {
    const { result } = renderHook(() => useTabs(makeState({ decisionsEnabled: true })));
    const tab = result.current.tabs.find(t => t.type === 'decisions');
    expect(tab).toEqual({ id: 'decisions', type: 'decisions', label: 'Attention', closable: false });
  });

  it("carries the overview's count of what waits beside its label, and no number at none (Spec 2209)", () => {
    const tabWith = (attention?: OverviewAttention | null) => {
      const { result } = renderHook(() => useTabs(makeState({ decisionsEnabled: true }), attention));
      return result.current.tabs.find(t => t.type === 'decisions');
    };
    expect(tabWith({ hasFile: true, waiting: 5 })).toEqual({ id: 'decisions', type: 'decisions', label: 'Attention', closable: false, count: 5 });
    // None waiting, no file, a file that cannot be read, and an older Tower's overview: no number.
    for (const attention of [{ hasFile: true, waiting: 0 }, { hasFile: false, waiting: 0 }, null, undefined]) {
      expect(tabWith(attention)).not.toHaveProperty('count');
    }
    // Issue #2295: the requests being answered are a number of their own, and none shows nothing.
    expect(tabWith({ hasFile: true, waiting: 0, responding: 1 })).toEqual({ id: 'decisions', type: 'decisions', label: 'Attention', closable: false, responding: 1 });
    expect(tabWith({ hasFile: true, waiting: 2, responding: 1 })).toMatchObject({ count: 2, responding: 1 });
    expect(tabWith({ hasFile: true, waiting: 2, responding: 0 })).not.toHaveProperty('responding');
  });

  it('carries the stuck terminals as a number of their own, while the file can be read (Spec 2294)', () => {
    const tabWith = (attention: OverviewAttention | null | undefined, stuck?: number) => {
      const { result } = renderHook(() => useTabs(makeState({ decisionsEnabled: true }), attention, stuck));
      return result.current.tabs.find(t => t.type === 'decisions');
    };
    expect(tabWith({ hasFile: true, waiting: 3, responding: 1 }, 2)).toMatchObject({ count: 3, stuck: 2, responding: 1 });
    expect(tabWith({ hasFile: true, waiting: 0 }, 2)).toEqual({ id: 'decisions', type: 'decisions', label: 'Attention', closable: false, stuck: 2 });
    // None stuck, and an older Tower.
    expect(tabWith({ hasFile: true, waiting: 3 }, 0)).not.toHaveProperty('stuck');
    expect(tabWith({ hasFile: true, waiting: 3 })).not.toHaveProperty('stuck');
    // With no file, or one that cannot be read, the tab lists none.
    expect(tabWith({ hasFile: false, waiting: 0 }, 2)).not.toHaveProperty('stuck');
    expect(tabWith(null, 2)).not.toHaveProperty('stuck');
  });

  it('follows the count as the overview changes', () => {
    const { result, rerender } = renderHook(({ waiting }) => useTabs(makeState({ decisionsEnabled: true }), { hasFile: true, waiting }), {
      initialProps: { waiting: 2 },
    });
    expect(result.current.tabs.find(t => t.type === 'decisions')?.count).toBe(2);
    rerender({ waiting: 0 });
    expect(result.current.tabs.find(t => t.type === 'decisions')?.count).toBeUndefined();
  });

  it('shows no Decisions tab when the flag is false or absent', () => {
    for (const state of [makeState({ decisionsEnabled: false }), makeState({}), null]) {
      const { result } = renderHook(() => useTabs(state));
      expect(result.current.tabs.some(t => t.type === 'decisions')).toBe(false);
    }
  });

  // Issue #1861: Decisions is second, right after Work, ahead of Analytics and Team.
  it.each([
    { decisionsEnabled: true, teamEnabled: true, order: ['work', 'decisions', 'analytics', 'team', 'architect'] },
    { decisionsEnabled: true, teamEnabled: false, order: ['work', 'decisions', 'analytics', 'architect'] },
    { decisionsEnabled: false, teamEnabled: true, order: ['work', 'analytics', 'team', 'architect'] },
    { decisionsEnabled: false, teamEnabled: false, order: ['work', 'analytics', 'architect'] },
  ])('orders the fixed tabs with decisions=$decisionsEnabled, team=$teamEnabled', ({ decisionsEnabled, teamEnabled, order }) => {
    const { result } = renderHook(() => useTabs(makeState({ decisionsEnabled, teamEnabled })));
    expect(result.current.tabs.map(t => t.id)).toEqual(order);
  });

  it('keeps the tab, and the selection, when the flag goes false after it was shown', () => {
    const { result, rerender } = renderHook(({ state }) => useTabs(state), {
      initialProps: { state: makeState({ decisionsEnabled: true }) },
    });
    act(() => result.current.selectTab('decisions'));
    expect(result.current.activeTab.id).toBe('decisions');

    rerender({ state: makeState({ decisionsEnabled: false }) });
    expect(result.current.tabs.some(t => t.type === 'decisions')).toBe(true);
    expect(result.current.activeTab.id).toBe('decisions');
  });

  it('adds the tab when the file appears after page load', () => {
    const { result, rerender } = renderHook(({ state }) => useTabs(state), {
      initialProps: { state: makeState({ decisionsEnabled: false }) },
    });
    expect(result.current.tabs.some(t => t.type === 'decisions')).toBe(false);
    rerender({ state: makeState({ decisionsEnabled: true }) });
    expect(result.current.tabs.some(t => t.type === 'decisions')).toBe(true);
  });

  it('starts without the tab on a fresh mount (a reload) of a workspace without the file', () => {
    const first = renderHook(() => useTabs(makeState({ decisionsEnabled: true })));
    expect(first.result.current.tabs.some(t => t.type === 'decisions')).toBe(true);
    first.unmount();

    const reloaded = renderHook(() => useTabs(makeState({ decisionsEnabled: false })));
    expect(reloaded.result.current.tabs.some(t => t.type === 'decisions')).toBe(false);
  });

  it('selects the tab from a ?tab=decisions deep link', () => {
    window.history.replaceState({}, '', '/workspace/Vd29ya3NwYWNl/?tab=decisions');
    const { result } = renderHook(() => useTabs(makeState({ decisionsEnabled: true })));
    expect(result.current.activeTab.id).toBe('decisions');
  });
});
