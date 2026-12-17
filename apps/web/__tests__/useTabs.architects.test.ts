/**
 * Spec 761: per-architect tabs in useTabs.
 *
 * Verifies:
 *  - Architects emit one tab each; the first uses bare `id: 'architect'`.
 *  - Subsequent architects use `id: 'architect:<name>'`.
 *  - Each architect tab carries `architectName`.
 *  - The fallback `state.architect` scalar populates a one-element tab list
 *    when `state.architects` is absent (deploy-window safety).
 *  - localStorage round-trip restores the persisted active architect on mount.
 *  - The `?tab=architect:<name>` deep-link selects the named architect tab.
 *  - The bare `?tab=architect` deep-link still selects the first architect.
 *  - Unknown architect names fall back to the first architect tab.
 *  - Issue #2409: a tab that appears after load is not selected, unless it is a file or a shell.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { DashboardState } from '@cluesmith/codev-types';

// localStorage mock for jsdom (same pattern as TipBanner.test.tsx)
const storageMap = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => storageMap.get(key) ?? null,
  setItem: (key: string, value: string) => storageMap.set(key, value),
  removeItem: (key: string) => storageMap.delete(key),
  clear: () => storageMap.clear(),
  get length() { return storageMap.size; },
  key: (index: number) => [...storageMap.keys()][index] ?? null,
};
Object.defineProperty(window, 'localStorage', { value: localStorageMock, writable: true });

import { useTabs } from '../src/hooks/useTabs.js';

function makeState(overrides: Partial<DashboardState>): DashboardState {
  return {
    architect: null,
    architects: [],
    builders: [],
    utils: [],
    annotations: [],
    ...overrides,
  };
}

function archEntry(name: string, overrides: Partial<{ pid: number; terminalId: string; persistent: boolean }> = {}) {
  return {
    name,
    port: 0,
    pid: overrides.pid ?? 1,
    terminalId: overrides.terminalId ?? `term-${name}`,
    persistent: overrides.persistent ?? false,
  };
}

const STORAGE_KEY = `codev-active-architect:/workspace/Vd29ya3NwYWNl/`;

beforeEach(() => {
  // Ensure clean URL state for each test
  window.history.replaceState({}, '', '/workspace/Vd29ya3NwYWNl/');
  storageMap.clear();
});

afterEach(() => {
  storageMap.clear();
});

describe('useTabs — architect tabs (Spec 761)', () => {
  it('emits no architect tab when state has no architects', () => {
    const { result } = renderHook(() => useTabs(makeState({})));
    expect(result.current.tabs.filter(t => t.type === 'architect')).toHaveLength(0);
  });

  it('emits one architect tab with bare id "architect" and label "Architect" when N=1 (Spec 786 / #764)', () => {
    const { result } = renderHook(() => useTabs(makeState({
      architects: [archEntry('main')],
    })));

    const archTabs = result.current.tabs.filter(t => t.type === 'architect');
    expect(archTabs).toHaveLength(1);
    expect(archTabs[0].id).toBe('architect');
    // Spec 786 / Issue #764: solo-architect tab label is 'Architect', not
    // the internal 'main' identifier. The architectName property still
    // carries the internal name for deep-link/persistence purposes.
    expect(archTabs[0].label).toBe('Architect');
    expect(archTabs[0].architectName).toBe('main');
    // Spec 786 Phase 4: `main` is non-closable.
    expect(archTabs[0].closable).toBe(false);
  });

  it('emits N architect tabs with the first using bare id "architect" and rest prefixed', () => {
    const { result } = renderHook(() => useTabs(makeState({
      architects: [archEntry('main'), archEntry('sibling'), archEntry('architect-3')],
    })));

    const archTabs = result.current.tabs.filter(t => t.type === 'architect');
    expect(archTabs.map(t => t.id)).toEqual([
      'architect',
      'architect:sibling',
      'architect:architect-3',
    ]);
    expect(archTabs.map(t => t.architectName)).toEqual(['main', 'sibling', 'architect-3']);
    // Spec 786 / Issue #764: with N>1, labels use the architect name (not the
    // solo-architect 'Architect' literal).
    expect(archTabs.map(t => t.label)).toEqual(['main', 'sibling', 'architect-3']);
    // Spec 786 Phase 4: `main` is non-closable; siblings are closable.
    expect(archTabs.map(t => t.closable)).toEqual([false, true, true]);
  });

  it('reads the recorded harness for the profile label and the running one for the conversation view (Spec 2178, Spec 2136)', () => {
    const state = makeState({
      architects: [
        // A custom harness Tower cannot identify, and a default naming none that runs Claude Code.
        { ...archEntry('main'), profile: 'bot', launchHarness: 'my-harness', harness: null },
        { ...archEntry('review'), profile: 'default', launchHarness: null, harness: 'claude' },
      ],
    });
    const { result } = renderHook(() => useTabs(state));
    const archTabs = result.current.tabs.filter((t) => t.type === 'architect');
    expect(archTabs.map((t) => [t.launch?.full, t.harness])).toEqual([
      ['bot · my-harness', null],
      ['default · (none named)', 'claude'],
    ]);
  });

  it('falls back to label "Architect" when state.architect (scalar shim) provides only one architect (Spec 786 #764)', () => {
    // The N=1 detection counts the resolved `architects` array length, so the
    // scalar-shim fallback at N=1 still triggers the 'Architect' label.
    const { result } = renderHook(() => useTabs({
      architect: archEntry('main'),
      builders: [],
      utils: [],
      annotations: [],
    } as unknown as DashboardState));

    const archTabs = result.current.tabs.filter(t => t.type === 'architect');
    expect(archTabs).toHaveLength(1);
    expect(archTabs[0].label).toBe('Architect');
  });

  it('falls back to scalar state.architect when state.architects is absent (deploy-window safety)', () => {
    // Simulate older server response shape — only the scalar field is present
    // and architects is undefined. The hook should treat it as a one-arch list.
    const { result } = renderHook(() => useTabs({
      architect: archEntry('main'),
      builders: [],
      utils: [],
      annotations: [],
      // architects intentionally omitted (cast through unknown to satisfy TS)
    } as unknown as DashboardState));

    const archTabs = result.current.tabs.filter(t => t.type === 'architect');
    expect(archTabs).toHaveLength(1);
    expect(archTabs[0].architectName).toBe('main');
    expect(archTabs[0].id).toBe('architect');
  });

  it('does NOT restore active architect from localStorage into activeTabId', () => {
    // Spec 761 (post Claude iter-1 review): useTabs deliberately does not
    // read localStorage. Architect restoration is App.tsx's responsibility,
    // in the left pane. (The desktop right pane no longer blanks when an
    // architect is the active tab: Issue #2349.)
    localStorage.setItem(STORAGE_KEY, 'sibling');

    const { result } = renderHook(() => useTabs(makeState({
      architects: [archEntry('main'), archEntry('sibling')],
    })));

    expect(result.current.activeTabId).toBe('work');
  });

  it('honors ?tab=architect:<name> deep-link', () => {
    window.history.replaceState({}, '', '/workspace/Vd29ya3NwYWNl/?tab=architect:sibling');
    const { result } = renderHook(() => useTabs(makeState({
      architects: [archEntry('main'), archEntry('sibling')],
    })));

    expect(result.current.activeTabId).toBe('architect:sibling');
    // URL parameter is cleaned up to avoid sticky behaviour on refresh
    expect(window.location.search).toBe('');
  });

  it('?tab=architect:<unknown> falls back to first architect tab', () => {
    window.history.replaceState({}, '', '/workspace/Vd29ya3NwYWNl/?tab=architect:ghost');
    const { result } = renderHook(() => useTabs(makeState({
      architects: [archEntry('main'), archEntry('sibling')],
    })));

    expect(result.current.activeTabId).toBe('architect');
  });

  it('?tab=architect still works (matches first architect by type)', () => {
    window.history.replaceState({}, '', '/workspace/Vd29ya3NwYWNl/?tab=architect');
    const { result } = renderHook(() => useTabs(makeState({
      architects: [archEntry('main'), archEntry('sibling')],
    })));

    expect(result.current.activeTabId).toBe('architect');
  });

  it('selectTab does NOT write localStorage from useTabs (App.tsx owns architect persistence)', () => {
    // Spec 761 (post Claude iter-1 review): persistence is App.tsx's
    // responsibility via the strip handler. useTabs.selectTab is symmetric
    // for all tab types: it only updates activeTabId.
    const { result } = renderHook(() => useTabs(makeState({
      architects: [archEntry('main'), archEntry('sibling')],
    })));

    act(() => {
      result.current.selectTab('architect:sibling');
    });

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('Issue #2409: does not switch to a newly-added architect or builder tab', () => {
    let stateRef = makeState({ architects: [archEntry('main')] });
    const { result, rerender } = renderHook(() => useTabs(stateRef));
    expect(result.current.activeTabId).toBe('work');

    stateRef = makeState({ architects: [archEntry('main'), archEntry('sibling')] });
    rerender();
    expect(result.current.tabs.map(t => t.id)).toContain('architect:sibling');
    expect(result.current.activeTabId).toBe('work');

    stateRef = makeState({
      architects: [archEntry('main'), archEntry('sibling')],
      builders: [{ id: 'spir-8', name: 'spir-8', port: 0, pid: 0, status: 'implementing', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-spir-8' }],
    });
    rerender();
    expect(result.current.tabs.map(t => t.id)).toContain('spir-8');
    expect(result.current.activeTabId).toBe('work');
  });

  it('Issue #2409: still switches to a newly-opened shell or file tab', () => {
    let stateRef = makeState({ architects: [archEntry('main')] });
    const { result, rerender } = renderHook(() => useTabs(stateRef));

    stateRef = makeState({ architects: [archEntry('main')], utils: [{ id: 'U1', name: 'Shell 1', port: 0, pid: 1, terminalId: 'term-u1' }] });
    rerender();
    expect(result.current.activeTabId).toBe('U1');

    stateRef = makeState({
      architects: [archEntry('main')],
      utils: [{ id: 'U1', name: 'Shell 1', port: 0, pid: 1, terminalId: 'term-u1' }],
      annotations: [{ id: 'F1', file: '/repo/a.ts', port: 0, pid: 0 }],
    });
    rerender();
    expect(result.current.activeTabId).toBe('F1');
  });

  it('Issue #2409: a shell opened while the tab the person was on is away is where they stay when it returns', () => {
    const builder = { id: 'spir-8', name: 'spir-8', port: 0, pid: 0, status: 'implementing', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-spir-8' };
    let stateRef = makeState({ architects: [archEntry('main')], builders: [builder] });
    const { result, rerender } = renderHook(() => useTabs(stateRef));
    act(() => {
      result.current.selectTab('spir-8');
    });

    stateRef = makeState({ architects: [archEntry('main')] });
    rerender();
    expect(result.current.activeTabId).toBe('architect');

    stateRef = makeState({ architects: [archEntry('main')], utils: [{ id: 'U1', name: 'Shell 1', port: 0, pid: 1, terminalId: 'term-u1' }] });
    rerender();
    expect(result.current.activeTabId).toBe('U1');

    stateRef = makeState({ architects: [archEntry('main')], builders: [builder], utils: [{ id: 'U1', name: 'Shell 1', port: 0, pid: 1, terminalId: 'term-u1' }] });
    rerender();
    expect(result.current.activeTabId).toBe('U1');
  });

  // Spec 786 Phase 4: when the active tab disappears (sibling removed),
  // useTabs falls back to 'architect' (main's bare id per Spec 761).
  it('Spec 786: falls back active tab to "architect" when active sibling is removed', () => {
    // Seed with main only, add `sibling` post-load and select it. Then
    // remove the sibling to exercise the fallback.
    let stateRef = makeState({ architects: [archEntry('main')] });
    const { result, rerender } = renderHook(() => useTabs(stateRef));

    stateRef = makeState({ architects: [archEntry('main'), archEntry('sibling')] });
    rerender();
    act(() => {
      result.current.selectTab('architect:sibling');
    });
    expect(result.current.activeTabId).toBe('architect:sibling');

    // Remove sibling. The active tab id no longer matches any current tab.
    stateRef = makeState({ architects: [archEntry('main')] });
    rerender();

    // The fallback must land on 'architect' (main's bare id), NOT 'tabs[0]'
    // (which could be 'work' or vary by ordering) or some stale value.
    expect(result.current.activeTabId).toBe('architect');
  });

  it('Spec 786: does NOT switch active tab when an inactive sibling is removed', () => {
    let stateRef = makeState({ architects: [archEntry('main')] });
    const { result, rerender } = renderHook(() => useTabs(stateRef));

    stateRef = makeState({ architects: [archEntry('main'), archEntry('sibling')] });
    rerender();
    act(() => {
      result.current.selectTab('architect:sibling');
    });
    expect(result.current.activeTabId).toBe('architect:sibling');

    // Click main to make it active.
    act(() => {
      result.current.selectTab('architect');
    });
    expect(result.current.activeTabId).toBe('architect');

    // Remove the inactive sibling — main should stay active.
    stateRef = makeState({ architects: [archEntry('main')] });
    rerender();

    expect(result.current.activeTabId).toBe('architect');
  });
});
