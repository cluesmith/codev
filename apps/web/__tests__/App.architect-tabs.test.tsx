/**
 * Spec 761: App multi-architect rendering tests.
 *
 * Verifies:
 *  - N=0: existing empty-state, no architect strip.
 *  - N=1: bare Terminal in the left pane, no architect strip (DOM-snapshot stability).
 *  - N=2: ArchitectTabStrip with two entries; clicking each toggles which terminal
 *         pane is visible (display:none vs visible); both terminals remain mounted.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

// localStorage mock for jsdom (same pattern as TipBanner/useTabs tests)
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

// --- Mocks (hoisted by vitest) ---

const mockUseBuilderStatus = vi.fn();
vi.mock('../src/hooks/useBuilderStatus.js', () => ({
  useBuilderStatus: () => mockUseBuilderStatus(),
}));

vi.mock('../src/hooks/useMediaQuery.js', () => ({
  useMediaQuery: () => false, // desktop layout
}));

vi.mock('../src/components/Terminal.js', () => ({
  Terminal: ({ wsPath }: { wsPath: string }) => (
    <div data-testid={`terminal-${wsPath}`}>Terminal: {wsPath}</div>
  ),
}));

vi.mock('../src/components/WorkView.js', () => ({
  WorkView: () => <div data-testid="work-view">Work</div>,
}));

vi.mock('../src/components/AnalyticsView.js', () => ({
  AnalyticsView: () => <div data-testid="analytics-view">Analytics</div>,
}));

vi.mock('../src/components/FileViewer.js', () => ({
  FileViewer: () => <div data-testid="file-viewer">File</div>,
}));

vi.mock('../src/components/SplitPane.js', () => ({
  SplitPane: ({ left, right }: { left: React.ReactNode; right: React.ReactNode }) => (
    <div data-testid="split-pane">
      <div data-testid="split-left">{left}</div>
      <div data-testid="split-right">{right}</div>
    </div>
  ),
}));

vi.mock('../src/components/MobileLayout.js', () => ({
  MobileLayout: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="mobile-layout">{children}</div>
  ),
}));

vi.mock('../src/components/TabBar.js', () => ({
  TabBar: ({ tabs, activeTabId, onSelectTab }: { tabs: Array<{ id: string; label: string }>; activeTabId: string; onSelectTab: (id: string) => void }) => (
    <div data-testid="tab-bar" data-active={activeTabId}>
      {tabs.map(t => <button key={t.id} onClick={() => onSelectTab(t.id)}>{t.label}</button>)}
    </div>
  ),
}));

import { App } from '../src/components/App.js';

afterEach(() => {
  cleanup();
  storageMap.clear();
  mockUseBuilderStatus.mockReset();
});

function archEntry(name: string, terminalId: string) {
  return { name, port: 0, pid: 1, terminalId, persistent: false };
}

describe('App multi-architect dashboard (Spec 761)', () => {
  it('N=0: renders empty-state, no architect strip', () => {
    mockUseBuilderStatus.mockReturnValue({
      state: {
        architect: null,
        architects: [],
        builders: [],
        utils: [],
        annotations: [],
      },
      refresh: vi.fn(),
    });

    render(<App />);

    expect(screen.getByText(/No architect terminal/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Architect tabs')).toBeNull();
  });

  it('N=1: renders bare Terminal in the left pane, no architect strip', () => {
    mockUseBuilderStatus.mockReturnValue({
      state: {
        architect: archEntry('main', 'term-main'),
        architects: [archEntry('main', 'term-main')],
        builders: [],
        utils: [],
        annotations: [],
      },
      refresh: vi.fn(),
    });

    render(<App />);

    // Architect strip should NOT be rendered when N=1 (DOM-snapshot stability)
    expect(screen.queryByLabelText('Architect tabs')).toBeNull();
    // The left pane should render exactly one architect Terminal.
    const leftPane = screen.getByTestId('split-left');
    expect(leftPane).toHaveTextContent('Terminal:');
  });

  it('N=2: renders ArchitectTabStrip with two entries', () => {
    mockUseBuilderStatus.mockReturnValue({
      state: {
        architect: archEntry('main', 'term-main'),
        architects: [
          archEntry('main', 'term-main'),
          archEntry('sibling', 'term-sibling'),
        ],
        builders: [],
        utils: [],
        annotations: [],
      },
      refresh: vi.fn(),
    });

    render(<App />);

    const strip = screen.getByLabelText('Architect tabs');
    expect(strip).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'main' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'sibling' })).toBeInTheDocument();
  });

  it('N=2: clicking a strip tab flips display style; both terminals remain mounted', () => {
    mockUseBuilderStatus.mockReturnValue({
      state: {
        architect: archEntry('main', 'term-main'),
        architects: [
          archEntry('main', 'term-main'),
          archEntry('sibling', 'term-sibling'),
        ],
        builders: [],
        utils: [],
        annotations: [],
      },
      refresh: vi.fn(),
    });

    render(<App />);

    // Both terminals should be in the DOM (persistent rendering pattern).
    const mainTerm = screen.getByTestId('terminal-/ws/terminal/term-main');
    const siblingTerm = screen.getByTestId('terminal-/ws/terminal/term-sibling');
    expect(mainTerm).toBeInTheDocument();
    expect(siblingTerm).toBeInTheDocument();

    // Initially: main visible (first architect), sibling hidden.
    expect(mainTerm.closest('.terminal-tab-pane')!).not.toHaveStyle({ display: 'none' });
    expect(siblingTerm.closest('.terminal-tab-pane')!).toHaveStyle({ display: 'none' });

    // Click sibling tab in the strip.
    fireEvent.click(screen.getByRole('tab', { name: 'sibling' }));

    // After click: visibility flipped, both still mounted.
    expect(mainTerm.closest('.terminal-tab-pane')!).toHaveStyle({ display: 'none' });
    expect(siblingTerm.closest('.terminal-tab-pane')!).not.toHaveStyle({ display: 'none' });

    // Both elements are the same DOM nodes — not remounted.
    expect(screen.getByTestId('terminal-/ws/terminal/term-main')).toBe(mainTerm);
    expect(screen.getByTestId('terminal-/ws/terminal/term-sibling')).toBe(siblingTerm);
  });

  it('N=2: persists clicked architect to localStorage', () => {
    mockUseBuilderStatus.mockReturnValue({
      state: {
        architect: archEntry('main', 'term-main'),
        architects: [
          archEntry('main', 'term-main'),
          archEntry('sibling', 'term-sibling'),
        ],
        builders: [],
        utils: [],
        annotations: [],
      },
      refresh: vi.fn(),
    });

    render(<App />);
    fireEvent.click(screen.getByRole('tab', { name: 'sibling' }));

    expect(storageMap.get(`codev-active-architect:${window.location.pathname}`)).toBe('sibling');
  });

  it('N=2: restores persisted active architect on initial render', () => {
    storageMap.set(`codev-active-architect:${window.location.pathname}`, 'sibling');
    mockUseBuilderStatus.mockReturnValue({
      state: {
        architect: archEntry('main', 'term-main'),
        architects: [
          archEntry('main', 'term-main'),
          archEntry('sibling', 'term-sibling'),
        ],
        builders: [],
        utils: [],
        annotations: [],
      },
      refresh: vi.fn(),
    });

    render(<App />);

    const mainTerm = screen.getByTestId('terminal-/ws/terminal/term-main');
    const siblingTerm = screen.getByTestId('terminal-/ws/terminal/term-sibling');
    // sibling should be visible because it was persisted as the active architect.
    expect(siblingTerm.closest('.terminal-tab-pane')!).not.toHaveStyle({ display: 'none' });
    expect(mainTerm.closest('.terminal-tab-pane')!).toHaveStyle({ display: 'none' });
  });

  it('N=2: reload with persisted architect keeps work view active on the right pane (Claude iter-1 bug fix)', () => {
    // Spec 761 regression guard: previously, useTabs restored the persisted
    // architect into activeTabId on mount, which blanked the entire right
    // pane (work/analytics/team all hidden since activeTab.type === 'architect').
    // The fix removed useTabs's localStorage read; App.tsx handles left-pane
    // restoration independently.
    storageMap.set(`codev-active-architect:${window.location.pathname}`, 'sibling');
    mockUseBuilderStatus.mockReturnValue({
      state: {
        architect: archEntry('main', 'term-main'),
        architects: [
          archEntry('main', 'term-main'),
          archEntry('sibling', 'term-sibling'),
        ],
        builders: [],
        utils: [],
        annotations: [],
      },
      refresh: vi.fn(),
    });

    render(<App />);

    // Right pane: work view should be visible (default activeTabId === 'work').
    const workView = screen.getByTestId('work-view');
    expect(workView.parentElement).not.toHaveStyle({ display: 'none' });
    // Left pane: sibling is still the active architect.
    const siblingTerm = screen.getByTestId('terminal-/ws/terminal/term-sibling');
    expect(siblingTerm.closest('.terminal-tab-pane')!).not.toHaveStyle({ display: 'none' });
  });

  it('N=2: deep-link ?tab=architect:<name> syncs the left pane selection', () => {
    // Simulate a deep-link by setting the search string before render. Leave
    // pathname at the default '/' to keep getTerminalWsPath()'s output
    // matching the existing terminal-/ws/terminal/<id> testids.
    window.history.replaceState({}, '', '/?tab=architect:sibling');
    mockUseBuilderStatus.mockReturnValue({
      state: {
        architect: archEntry('main', 'term-main'),
        architects: [
          archEntry('main', 'term-main'),
          archEntry('sibling', 'term-sibling'),
        ],
        builders: [],
        utils: [],
        annotations: [],
      },
      refresh: vi.fn(),
    });

    render(<App />);

    const mainTerm = screen.getByTestId('terminal-/ws/terminal/term-main');
    const siblingTerm = screen.getByTestId('terminal-/ws/terminal/term-sibling');
    expect(siblingTerm.closest('.terminal-tab-pane')!).not.toHaveStyle({ display: 'none' });
    expect(mainTerm.closest('.terminal-tab-pane')!).toHaveStyle({ display: 'none' });

    // Restore the URL for subsequent tests.
    window.history.replaceState({}, '', '/');
  });

  // Issue #2349: on a desktop an architect is shown in the left pane. The right pane has nothing to draw
  // for one, so it went blank, with no tab selected, whenever an architect became the active tab.
  describe('Issue #2349 — an architect becoming the active tab leaves the right pane as it was', () => {
    const shell = { id: 'shell-1', name: 'Shell 1', port: 0, pid: 1, terminalId: 'term-shell', persistent: false };

    function show(architects: string[], utils: Array<typeof shell> = []) {
      const entries = architects.map(name => archEntry(name, `term-${name}`));
      mockUseBuilderStatus.mockReturnValue({
        state: { architect: entries[0] ?? null, architects: entries, builders: [], utils, annotations: [] },
        refresh: vi.fn(),
      });
    }

    const hidden = (testId: string) => screen.getByTestId(testId).parentElement!.style.display === 'none';
    const selected = () => screen.getByTestId('tab-bar').dataset.active;

    it('main starts again while the owner is on another tab', () => {
      show([]);
      const { rerender } = render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'Analytics' }));
      expect(hidden('analytics-view')).toBe(false);

      show(['main']);
      rerender(<App />);

      expect(screen.getByTestId('split-left')).toContainElement(screen.getByTestId('terminal-/ws/terminal/term-main'));
      expect(hidden('analytics-view')).toBe(false);
      expect(hidden('work-view')).toBe(true);
      expect(selected()).toBe('analytics');
    });

    it('a second architect is added while the owner is in a shell: main stays on the left, the shell on the right (Issue #2409)', () => {
      show(['main'], [shell]);
      const { rerender } = render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'Shell 1' }));

      show(['main', 'sibling'], [shell]);
      rerender(<App />);

      expect(screen.getByTestId('terminal-/ws/terminal/term-main').closest('.terminal-tab-pane')).not.toHaveStyle({ display: 'none' });
      expect(screen.getByTestId('terminal-/ws/terminal/term-sibling').closest('.terminal-tab-pane')).toHaveStyle({ display: 'none' });
      expect(screen.getByTestId('terminal-/ws/terminal/term-shell').closest('.terminal-tab-pane')).not.toHaveStyle({ display: 'none' });
      expect(selected()).toBe('shell-1');
    });

    it('the tab on the right is closed: the right pane shows Work', () => {
      show(['main'], [shell]);
      const { rerender } = render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'Shell 1' }));

      show(['main']);
      rerender(<App />);

      expect(hidden('work-view')).toBe(false);
      expect(selected()).toBe('work');
    });

    it('a link to an architect: the right pane shows Work', () => {
      window.history.replaceState({}, '', '/?tab=architect');
      show(['main']);
      render(<App />);

      expect(hidden('work-view')).toBe(false);
      expect(selected()).toBe('work');
      window.history.replaceState({}, '', '/');
    });
  });

  // Spec 786 Phase 4: remove-architect confirmation modal flow.
  describe('Spec 786 Phase 4 — remove-architect modal', () => {
    function setupTwoArchitects(builders: Array<{ id: string; spawnedByArchitect?: string | null }> = []) {
      mockUseBuilderStatus.mockReturnValue({
        state: {
          architect: archEntry('main', 'term-main'),
          architects: [
            archEntry('main', 'term-main'),
            archEntry('sibling', 'term-sibling'),
          ],
          builders: builders.map(b => ({
            id: b.id,
            name: b.id,
            port: 0,
            pid: 1,
            status: 'running',
            phase: '',
            worktree: '',
            branch: '',
            type: 'spec',
            terminalId: `term-${b.id}`,
            spawnedByArchitect: b.spawnedByArchitect ?? null,
          })),
          utils: [],
          annotations: [],
        },
        refresh: vi.fn(),
      });
    }

    it('opens the modal when a sibling tab close-button is clicked', () => {
      setupTwoArchitects();
      render(<App />);

      // Modal not visible initially.
      expect(screen.queryByRole('alertdialog')).toBeNull();

      // Click the close button on the sibling tab.
      const closeBtn = screen.getByRole('button', { name: /Close sibling/ });
      fireEvent.click(closeBtn);

      // Modal opens with the architect name in the heading.
      const dialog = screen.getByRole('alertdialog', { name: /Remove architect sibling/ });
      expect(dialog).toHaveAccessibleDescription('This architect has no in-flight builders.');
    });

    it('shows "no in-flight builders" when no builders were spawned by this architect', () => {
      setupTwoArchitects(); // no builders
      render(<App />);

      fireEvent.click(screen.getByRole('button', { name: /Close sibling/ }));
      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent(/no in-flight builders/i);
    });

    it('lists in-flight builders that were spawned by this architect', () => {
      // Two builders: one spawned by 'sibling' (the one we're removing) and one
      // spawned by 'main' (should not appear in the modal).
      setupTwoArchitects([
        { id: 'b1', spawnedByArchitect: 'sibling' },
        { id: 'b2', spawnedByArchitect: 'main' },
      ]);
      render(<App />);

      fireEvent.click(screen.getByRole('button', { name: /Close sibling/ }));
      const dialog = screen.getByRole('alertdialog');
      // The builder spawned by sibling appears.
      expect(dialog).toHaveTextContent('1 in-flight builder');
      expect(dialog).toHaveTextContent('b1');
      // The builder spawned by main does NOT appear in this modal.
      expect(dialog).not.toHaveTextContent('b2');
    });

    it('closes the modal on Cancel without removing', () => {
      setupTwoArchitects();
      const refresh = vi.fn();
      mockUseBuilderStatus.mockReturnValue({
        state: {
          architect: archEntry('main', 'term-main'),
          architects: [archEntry('main', 'term-main'), archEntry('sibling', 'term-sibling')],
          builders: [],
          utils: [],
          annotations: [],
        },
        refresh,
      });
      render(<App />);

      fireEvent.click(screen.getByRole('button', { name: /Close sibling/ }));
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();

      // Click Cancel.
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      // Modal closes.
      expect(screen.queryByRole('alertdialog')).toBeNull();
      // No refresh triggered (no RPC call).
      expect(refresh).not.toHaveBeenCalled();
    });
  });
});
