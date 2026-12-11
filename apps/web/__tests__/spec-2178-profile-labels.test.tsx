/**
 * Spec 2178 (R7): the dashboard's architect list shows the profile each architect was started on.
 * Several architects: in each tab, with the profile and its harness in the tab's title. One
 * architect (no tab strip): in its terminal toolbar. An architect from a Tower that serves no launch
 * fields renders as before; one started before profiles carries no tag. Issue #2229: the tag is the
 * icon of the program the architect runs, its words in the icon's title and accessible name, on
 * every architect with a record, the workspace default included (the owner's ruling).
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

// Unlike the Spec 761 tests' stub, this one renders the toolbar the App hands each terminal.
vi.mock('../src/components/Terminal.js', () => ({
  Terminal: ({ wsPath, toolbarExtra }: { wsPath: string; toolbarExtra?: React.ReactNode }) => (
    <div data-testid={`terminal-${wsPath}`}>
      <div data-testid={`toolbar-${wsPath}`}>{toolbarExtra}</div>
    </div>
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
  TabBar: ({ tabs }: { tabs: Array<{ id: string; label: string }> }) => (
    <div data-testid="tab-bar">{tabs.map(t => <span key={t.id}>{t.label}</span>)}</div>
  ),
}));

import { App } from '../src/components/App.js';

afterEach(() => {
  cleanup();
  storageMap.clear();
  mockUseBuilderStatus.mockReset();
});

/** As `/api/state` serves it: `launchHarness` is the recorded harness, `harness` the one Tower sees running. */
type Launch = { profile?: string | null; launchHarness?: string | null; harness?: string | null; launchUnreadable?: string | null };

function archEntry(name: string, terminalId: string, launch: Launch = {}) {
  return { name, port: 0, pid: 1, terminalId, persistent: false, ...launch };
}

function showArchitects(architects: ReturnType<typeof archEntry>[]) {
  mockUseBuilderStatus.mockReturnValue({
    state: { architect: architects[0] ?? null, architects, builders: [], utils: [], annotations: [] },
    refresh: vi.fn(),
  });
  render(<App />);
}

describe('App: architect profiles (Spec 2178 R7)', () => {
  it('N=1: shows its program\'s icon in the terminal toolbar, with the profile and harness in its title (#2229)', () => {
    showArchitects([archEntry('main', 'term-main', { profile: 'agy', launchHarness: 'agy', harness: 'agy', launchUnreadable: null })]);
    expect(screen.queryByLabelText('Architect tabs')).toBeNull();
    const label = document.querySelector('[data-testid="split-left"] .architect-profile');
    expect(label?.textContent).toBe('');
    expect(label?.getAttribute('role')).toBe('img');
    expect(label?.getAttribute('aria-label')).toBe('Gemini (profile agy · agy)');
    expect(label?.getAttribute('title')).toBe('Gemini (profile agy · agy)');
    expect(label?.classList.contains('launch-icon--gemini')).toBe(true);
    expect(screen.queryByText('agy')).toBeNull();
  });

  it('N=1: its title names the recorded harness, not the one Tower sees running (Spec 2136)', () => {
    // A custom harness, which Tower identifies as none.
    showArchitects([archEntry('main', 'term-main', { profile: 'bot', launchHarness: 'my-harness', harness: null, launchUnreadable: null })]);
    const label = document.querySelector('.architect-profile');
    expect(label?.getAttribute('title')).toBe('my-harness (profile bot · my-harness)');
    expect(label?.classList.contains('launch-icon--other')).toBe(true);
  });

  it('N=1: an architect on the default carries its program\'s icon; an unrecorded one carries none (#2229)', () => {
    showArchitects([archEntry('main', 'term-main', { profile: 'default', launchHarness: 'claude', harness: 'claude', launchUnreadable: null })]);
    expect(screen.getByRole('img', { name: 'Claude Code (profile default · claude)' }).className)
      .toBe('architect-profile launch-icon launch-icon--claude-code');
    expect(screen.queryByText('default')).toBeNull();
    cleanup();

    // A default whose command names no harness: the generic icon, never a guess at the program.
    showArchitects([archEntry('main', 'term-main', { profile: 'default', launchHarness: null, harness: 'claude', launchUnreadable: null })]);
    expect(screen.getByRole('img', { name: 'Unnamed program (profile default · (none named))' }).className)
      .toBe('architect-profile launch-icon launch-icon--other');
    cleanup();

    showArchitects([archEntry('main', 'term-main', { profile: null, launchHarness: null, harness: null, launchUnreadable: null })]);
    expect(document.querySelector('.architect-profile')).toBeNull();
    expect(screen.queryByText('unrecorded')).toBeNull();
  });

  it('N=1: a one-off, or a record that could not be read, says so', () => {
    showArchitects([archEntry('main', 'term-main', { profile: 'one-off', launchHarness: 'codex', harness: 'codex', launchUnreadable: null })]);
    expect(screen.getByRole('img', { name: 'Codex (profile one-off · codex)' }).className)
      .toBe('architect-profile launch-icon launch-icon--codex');
    cleanup();

    showArchitects([archEntry('main', 'term-main', { profile: null, launchHarness: null, harness: null, launchUnreadable: 'locked' })]);
    expect(screen.getByRole('img', { name: 'launch record unreadable: locked' }).className)
      .toBe('architect-profile launch-icon launch-icon--unreadable');
  });

  it('N=1: an architect from an older Tower renders no label', () => {
    showArchitects([archEntry('main', 'term-main')]);
    expect(document.querySelector('.architect-profile')).toBeNull();
  });

  it('N>1: each tab with a record shows its architect\'s program icon, and both values in its title', () => {
    showArchitects([
      archEntry('main', 'term-main', { profile: 'default', launchHarness: 'claude', harness: 'claude', launchUnreadable: null }),
      archEntry('review', 'term-review', { profile: 'agy', launchHarness: 'agy', harness: 'agy', launchUnreadable: null }),
      archEntry('older', 'term-older', { profile: null, launchHarness: null, harness: 'claude', launchUnreadable: null }),
      archEntry('broken', 'term-broken', { profile: null, launchHarness: null, harness: null, launchUnreadable: 'the architect rows could not be read: locked' }),
    ]);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => [t.querySelector('.tab-label')?.textContent, t.querySelector('.tab-profile')?.getAttribute('aria-label'), t.getAttribute('title')])).toEqual([
      ['main', 'Claude Code (profile default · claude)', 'main: profile default · claude'],
      ['review', 'Gemini (profile agy · agy)', 'review: profile agy · agy'],
      ['older', undefined, 'older: profile unrecorded'],
      ['broken', 'launch record unreadable: the architect rows could not be read: locked', 'broken: profile launch record unreadable: the architect rows could not be read: locked'],
    ]);
    // The icon carries no words of its own: the tab's text is its label (and a sibling's close glyph).
    expect(tabs.map((t) => t.textContent)).toEqual(['main', 'review×', 'older×', 'broken×']);
    expect(tabs[3].querySelector('.tab-profile')?.className).toBe('tab-profile launch-icon launch-icon--unreadable');
    // The toolbar label is for one architect only: several carry theirs in their tabs.
    expect(document.querySelector('.architect-profile')).toBeNull();
  });

  it('N>1: tabs from an older Tower render as before', () => {
    showArchitects([archEntry('main', 'term-main'), archEntry('review', 'term-review')]);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('title'))).toEqual(['main', 'review']);
    expect(document.querySelector('.tab-profile')).toBeNull();
  });
});
