/**
 * Spec 1819 Phase 4: the Decisions tab in the desktop and mobile layouts —
 * shown with `decisionsEnabled`, mounted for as long as the tab exists, and
 * toggled by `display` like Analytics/Team so its state survives tab switches.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import type { DashboardState, StuckTerminal } from '@cluesmith/codev-types';

const storageMap = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => storageMap.set(key, value),
    removeItem: (key: string) => storageMap.delete(key),
    clear: () => storageMap.clear(),
    get length() { return storageMap.size; },
    key: (index: number) => [...storageMap.keys()][index] ?? null,
  },
  writable: true,
});

const mockUseBuilderStatus = vi.fn();
vi.mock('../src/hooks/useBuilderStatus.js', () => ({
  useBuilderStatus: () => mockUseBuilderStatus(),
}));

let isMobile = false;
vi.mock('../src/hooks/useMediaQuery.js', () => ({
  useMediaQuery: () => isMobile,
}));

vi.mock('../src/components/Terminal.js', () => ({
  Terminal: ({ wsPath, toolbarExtra }: { wsPath: string; toolbarExtra?: React.ReactNode }) => (
    <div data-testid={`terminal-${wsPath}`}>{toolbarExtra}</div>
  ),
}));
vi.mock('../src/components/WorkView.js', () => ({
  WorkView: () => <div data-testid="work-view" />,
}));
vi.mock('../src/components/AnalyticsView.js', () => ({
  AnalyticsView: () => <div data-testid="analytics-view" />,
}));
vi.mock('../src/components/FileViewer.js', () => ({
  FileViewer: () => <div data-testid="file-viewer" />,
}));
vi.mock('../src/components/SplitPane.js', () => ({
  SplitPane: ({ left, right }: { left: React.ReactNode; right: React.ReactNode }) => (
    <div><div>{left}</div><div>{right}</div></div>
  ),
}));
vi.mock('../src/components/DecisionsView.js', () => ({
  DecisionsView: ({ isActive, onOpenSession }: { isActive: boolean; onOpenSession: (terminal: StuckTerminal) => void }) => {
    openers.add(onOpenSession);
    return <div data-testid="decisions-view" data-active={String(isActive)} />;
  },
}));

/** Every function the app has given the view as Open's, over one test. */
const openers = new Set<(terminal: StuckTerminal) => void>();

import { App } from '../src/components/App.js';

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

afterEach(() => {
  cleanup();
  storageMap.clear();
  mockUseBuilderStatus.mockReset();
  isMobile = false;
  openers.clear();
});

describe.each([
  { layout: 'desktop', mobile: false },
  { layout: 'mobile', mobile: true },
])('App Decisions tab — $layout', ({ mobile }) => {
  it('shows the tab and mounts the view hidden and inactive until selected', () => {
    isMobile = mobile;
    mockUseBuilderStatus.mockReturnValue({ state: makeState({ decisionsEnabled: true }), refresh: vi.fn() });
    render(<App />);

    const tab = screen.getByRole('tab', { name: /Attention/ });
    const view = screen.getByTestId('decisions-view');
    expect(view.dataset.active).toBe('false');
    expect(view.parentElement).toHaveStyle({ display: 'none' });

    fireEvent.click(tab);
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(view.dataset.active).toBe('true');
    expect(view.parentElement).not.toHaveStyle({ display: 'none' });

    // Switching away hides the same mounted view rather than unmounting it.
    fireEvent.click(screen.getByRole('tab', { name: /Work/ }));
    expect(screen.getByTestId('decisions-view')).toBe(view);
    expect(view.dataset.active).toBe('false');
  });

  it('shows no tab and mounts no view without the decisions file', () => {
    isMobile = mobile;
    mockUseBuilderStatus.mockReturnValue({ state: makeState({}), refresh: vi.fn() });
    render(<App />);
    expect(screen.queryByRole('tab', { name: /Attention/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('decisions-view')).not.toBeInTheDocument();
  });
});

/** Spec 2294: a stuck terminal's Open on the Attention tab shows that agent's own tab on the page. */
describe("a stuck terminal's Open", () => {
  const state = () => makeState({
    decisionsEnabled: true,
    architects: [
      { name: 'main', port: 0, pid: 1, terminalId: 'term-main', persistent: false },
      { name: 'web', port: 0, pid: 2, terminalId: 'term-web', persistent: false },
    ],
    builders: [{ id: 'air-7', name: 'air-7', port: 0, pid: 3, status: 'implementing', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-air-7' }],
  });
  const stuck = (tabId: string | null): StuckTerminal => ({
    id: `stuck.${tabId}`, kind: 'builder', agent: String(tabId), cause: 'asks', since: '2026-12-14T12:00:00.000Z',
    why: 'w', action: 'a', heldMessages: 0, tabId, terminalId: 'term', harness: 'claude',
  });
  const open = (tabId: string | null) => {
    expect(openers.size).toBe(1);
    act(() => [...openers][0](stuck(tabId)));
  };
  /** The tabs whose terminals are on screen. */
  const shown = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.terminal-tab-pane')]
    .filter(pane => pane.style.display !== 'none').map(pane => pane.dataset.tabId);
  const start = () => {
    const refresh = vi.fn();
    mockUseBuilderStatus.mockReturnValue({ state: state(), refresh });
    const view = render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: /Attention/ }));
    return { ...view, refresh };
  };

  it.each([
    ['a builder', 'air-7'],
    ['an architect', 'architect:web'],
  ])('on a phone, shows the tab of %s in place of the list', (_who, tabId) => {
    isMobile = true;
    const { container } = start();
    open(tabId);
    expect(shown(container)).toEqual([tabId]);
    expect(screen.getByTestId('decisions-view').dataset.active).toBe('false');
  });

  it("on a wide screen, shows a builder's tab in the right pane", () => {
    const { container } = start();
    open('air-7');
    expect(shown(container)).toEqual(['architect', 'air-7']);
    expect(screen.getByRole('tab', { name: /air-7/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('on a wide screen, shows an architect in its own pane, opened if it was collapsed, beside the list', () => {
    const { container } = start();
    expect(shown(container)).toEqual(['architect']);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse architect panel' }));
    expect(screen.queryByRole('button', { name: 'Collapse architect panel' })).not.toBeInTheDocument();
    open('architect:web');
    expect(shown(container)).toEqual(['architect:web']);
    expect(screen.getByRole('button', { name: 'Collapse architect panel' })).toBeInTheDocument();
    expect(screen.getByTestId('decisions-view').dataset.active).toBe('true');
  });

  it('reads again for a tab this page has not heard of, and stays on the list meanwhile', () => {
    const { refresh } = start();
    open('spir-99');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('decisions-view').dataset.active).toBe('true');
  });

  /** The next state lists `builders` beside air-7, and `architects` beside main and web. */
  const arrive = (rerender: (ui: React.ReactElement) => void, { builders = [] as string[], architects = [] as string[] }) => {
    const next = state();
    next.builders.push(...builders.map(id => ({ ...next.builders[0], id, name: id, terminalId: `term-${id}` })));
    next.architects!.push(...architects.map(name => ({ name, port: 0, pid: 4, terminalId: `term-${name}`, persistent: false })));
    mockUseBuilderStatus.mockReturnValue({ state: next, refresh: vi.fn() });
    rerender(<App />);
  };

  it.each([
    ['a phone', true],
    ['a wide screen', false],
  ])('on %s, shows the tab of a builder this page had not heard of when it arrives (Issue #2409)', (_layout, mobile) => {
    isMobile = mobile;
    const { container, rerender } = start();
    open('spir-99');
    arrive(rerender, { builders: ['spir-99'] });
    expect(shown(container)).toEqual(mobile ? ['spir-99'] : ['architect', 'spir-99']);
    expect(screen.getByRole('tab', { name: /spir-99/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('on a wide screen, shows an architect this page had not heard of in its own pane when it arrives (Issue #2409)', () => {
    const { container, rerender } = start();
    open('architect:ops');
    arrive(rerender, { architects: ['ops'] });
    expect(shown(container)).toEqual(['architect:ops']);
    expect(screen.getByTestId('decisions-view').dataset.active).toBe('true');
  });

  it('forgets that tab if the person goes to another tab before it arrives, and shows only the one asked for last (Issue #2409)', () => {
    const { container, rerender } = start();
    open('spir-99');
    fireEvent.click(screen.getByRole('tab', { name: /air-7/ }));
    arrive(rerender, { builders: ['spir-99'] });
    expect(screen.getByRole('tab', { name: /air-7/ })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('tab', { name: /Attention/ }));
    open('spir-100');
    open('spir-101');
    arrive(rerender, { builders: ['spir-99', 'spir-100'] });
    expect(screen.getByTestId('decisions-view').dataset.active).toBe('true');
    arrive(rerender, { builders: ['spir-99', 'spir-100', 'spir-101'] });
    expect(shown(container)).toEqual(['architect', 'spir-101']);
    expect(screen.getByRole('tab', { name: /spir-101/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('is one function for the life of the page, so the view never reloads for it', () => {
    start();
    fireEvent.click(screen.getByRole('tab', { name: /Work/ }));
    fireEvent.click(screen.getByRole('tab', { name: /Attention/ }));
    expect(openers.size).toBe(1);
  });
});
