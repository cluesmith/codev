/**
 * Issue #2409: a builder or an architect that appears while the page is open (created, added, or started
 * again) changes nothing about what is shown, on a phone and on a desktop: the tab shown, the left pane's
 * architect and the keyboard focus stay as they were, so the next keys a person types reach the terminal
 * they were typing in. The new agent's tab appears in the strip and is reached by pressing it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const hoisted = vi.hoisted(() => {
  let value: unknown = null;
  const listeners = new Set<() => void>();
  return {
    state: {
      get: () => value,
      set(next: unknown) {
        value = next;
        for (const listener of listeners) listener();
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    mobile: false,
    /** What each terminal received, as `<terminal>:<key>`. */
    keys: [] as string[],
    mounts: new Map<string, number>(),
  };
});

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

vi.mock('../src/hooks/useBuilderStatus.js', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useBuilderStatus: () => ({ state: useSyncExternalStore(hoisted.state.subscribe, hoisted.state.get), refresh: () => {} }),
  };
});
vi.mock('../src/conversation/useConversationSetting.js', () => {
  const setting = { value: 'on', status: 'ready', writing: false, error: null, set: async () => true, retry: () => {} };
  return { useConversationSetting: () => setting };
});
vi.mock('../src/hooks/useMediaQuery.js', () => ({ useMediaQuery: () => hoisted.mobile }));

// A terminal is the box keys go to: it records each key it receives, and how often it was mounted.
vi.mock('../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: ({ wsPath }: { wsPath: string }) => {
      const name = wsPath.split('/').pop()!;
      useEffect(() => {
        hoisted.mounts.set(name, (hoisted.mounts.get(name) ?? 0) + 1);
      }, []);
      return <textarea data-testid={`terminal-${name}`} onKeyDown={e => hoisted.keys.push(`${name}:${e.key}`)} />;
    },
  };
});
vi.mock('../src/components/SplitPane.js', () => ({
  SplitPane: ({ left, right }: { left: React.ReactNode; right: React.ReactNode }) => (
    <div><div className="split-left">{left}</div><div className="split-right">{right}</div></div>
  ),
}));
vi.mock('../src/components/WorkView.js', () => ({ WorkView: () => <div data-testid="work-view">Work</div> }));
vi.mock('../src/components/AnalyticsView.js', () => ({ AnalyticsView: () => <div /> }));
vi.mock('../src/components/FileViewer.js', () => ({ FileViewer: () => <div data-testid="file-viewer" /> }));

const { App } = await import('../src/components/App.js');

function dashboardState({ architects = ['main'], builders = ['air-7'] }: { architects?: string[]; builders?: string[] } = {}) {
  return {
    architect: null,
    architects: architects.map(name => ({ name, port: 0, pid: 1, terminalId: `arch-${name}`, persistent: false })),
    builders: builders.map(id => ({
      id, name: id, port: 0, pid: 0, status: 'implementing', phase: '', worktree: '', branch: '', type: 'spec', terminalId: `term-${id}`,
    })),
    utils: [],
    annotations: [],
  };
}

/** The page opened; its state arrives after the first render, as Tower's does. */
function open(state = dashboardState()): void {
  window.history.replaceState({}, '', '/workspace/d3M/');
  render(<App />);
  act(() => hoisted.state.set(state));
}

/** Whether `el` is drawn: no box around it is hidden. */
function shown(el: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.style.display === 'none') return false;
  }
  return el.isConnected;
}

/** The person clicks into `terminal` and types `key` there. */
function typeInto(terminal: HTMLElement, key: string): void {
  terminal.focus();
  fireEvent.keyDown(terminal, { key });
}

/** The person types `key` wherever the keyboard focus is. */
function typeOn(key: string): void {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
}

/** The label of the selected tab in the strip named `strip`, without a close button's sign. */
function selected(strip: string): string | null {
  const list = screen.getByRole('tablist', { name: strip });
  return list.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.replace('×', '').trim() ?? null;
}

afterEach(() => {
  cleanup();
  hoisted.state.set(null);
  hoisted.keys.length = 0;
  hoisted.mounts.clear();
  hoisted.mobile = false;
  storageMap.clear();
});

describe.each([
  { layout: 'a phone', mobile: true },
  { layout: 'a desktop', mobile: false },
])('on $layout, typing in a builder while another builder is created', ({ mobile }) => {
  it('keeps the same tab, the same focus, and the next keys reach the same terminal', () => {
    hoisted.mobile = mobile;
    open();
    fireEvent.click(screen.getByRole('tab', { name: /air-7/ }));
    const terminal = screen.getByTestId('terminal-term-air-7');
    typeInto(terminal, 'a');

    act(() => hoisted.state.set(dashboardState({ builders: ['air-7', 'spir-8'] })));

    expect(screen.getByRole('tab', { name: /spir-8/ })).toHaveAttribute('aria-selected', 'false');
    expect(selected('Content tabs')).toMatch(/air-7/);
    expect(document.activeElement).toBe(terminal);
    expect(shown(terminal)).toBe(true);
    typeOn('b');
    expect(hoisted.keys).toEqual(['term-air-7:a', 'term-air-7:b']);
  });
});

describe('on a phone, typing in a builder while an architect is added', () => {
  it('keeps the same tab, the same focus, and the next keys reach the same terminal', () => {
    hoisted.mobile = true;
    open();
    fireEvent.click(screen.getByRole('tab', { name: /air-7/ }));
    const terminal = screen.getByTestId('terminal-term-air-7');
    typeInto(terminal, 'a');

    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web'] })));

    expect(screen.getByRole('tab', { name: /web/ })).toHaveAttribute('aria-selected', 'false');
    expect(selected('Content tabs')).toMatch(/air-7/);
    expect(document.activeElement).toBe(terminal);
    expect(shown(terminal)).toBe(true);
    typeOn('b');
    expect(hoisted.keys).toEqual(['term-air-7:a', 'term-air-7:b']);
  });
});

describe('on a desktop, typing in the architect while another architect is added', () => {
  it('the one architect: the left pane keeps it, its terminal is not drawn again, and the next keys reach it', () => {
    open();
    const terminal = screen.getByTestId('terminal-arch-main');
    typeInto(terminal, 'a');

    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web'] })));

    expect(selected('Architect tabs')).toBe('main');
    expect(selected('Content tabs')).toMatch(/Work/);
    expect(screen.getByTestId('terminal-arch-main')).toBe(terminal);
    expect(hoisted.mounts.get('arch-main')).toBe(1);
    expect(document.activeElement).toBe(terminal);
    expect(shown(terminal)).toBe(true);
    typeOn('b');
    expect(hoisted.keys).toEqual(['arch-main:a', 'arch-main:b']);
  });

  it('one of two: the left pane keeps the one picked, and the next keys reach it', () => {
    open(dashboardState({ architects: ['main', 'web'] }));
    fireEvent.click(screen.getByRole('tab', { name: 'web' }));
    const terminal = screen.getByTestId('terminal-arch-web');
    typeInto(terminal, 'a');

    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web', 'ops'] })));

    expect(selected('Architect tabs')).toBe('web');
    expect(selected('Content tabs')).toMatch(/Work/);
    expect(document.activeElement).toBe(terminal);
    expect(shown(terminal)).toBe(true);
    typeOn('b');
    expect(hoisted.keys).toEqual(['arch-web:a', 'arch-web:b']);
  });

  it('an architect picked on an earlier visit, absent when the page opened: its return does not take the left pane', () => {
    storageMap.set('codev-active-architect:/workspace/d3M/', 'web');
    open();
    const terminal = screen.getByTestId('terminal-arch-main');
    typeInto(terminal, 'a');

    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web'] })));

    expect(selected('Architect tabs')).toBe('main');
    expect(document.activeElement).toBe(terminal);
    expect(shown(terminal)).toBe(true);
    typeOn('b');
    expect(hoisted.keys).toEqual(['arch-main:a', 'arch-main:b']);
  });
});

describe('on a desktop, typing in a builder while an architect is added', () => {
  it('keeps the same tab on the right and the same architect on the left; the next keys reach the builder', () => {
    open();
    fireEvent.click(screen.getByRole('tab', { name: /air-7/ }));
    const terminal = screen.getByTestId('terminal-term-air-7');
    typeInto(terminal, 'a');

    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web'] })));

    expect(selected('Architect tabs')).toBe('main');
    expect(selected('Content tabs')).toMatch(/air-7/);
    expect(document.activeElement).toBe(terminal);
    expect(shown(terminal)).toBe(true);
    typeOn('b');
    expect(hoisted.keys).toEqual(['term-air-7:a', 'term-air-7:b']);
  });
});

/**
 * Issue #2409: a tab that goes away while the person is on it, as when its workspace is stopped and
 * started, is shown again when it comes back, unless the person pressed or typed somewhere in the
 * meantime: then they stay where they went.
 */
describe('a tab that goes away and comes back', () => {
  const stopped = () => dashboardState({ architects: [], builders: [] });

  it('on a phone: brought back to an architect when it comes back, not to another before it', () => {
    hoisted.mobile = true;
    open(dashboardState({ architects: ['main', 'web'] }));
    fireEvent.click(screen.getByRole('tab', { name: /^web/ }));

    act(() => hoisted.state.set(stopped()));
    expect(selected('Content tabs')).toMatch(/Work/);
    act(() => hoisted.state.set(dashboardState({ architects: ['main'], builders: [] })));
    expect(selected('Content tabs')).toMatch(/Work/);
    // Keys typed on after the terminal was hidden land on the page itself and choose no place.
    fireEvent.keyDown(document.body, { key: 'x' });
    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web'] })));
    expect(selected('Content tabs')).toMatch(/web$/);
  });

  it('on a phone: stays on what is shown in its place, once the person pressed there in the meantime', () => {
    hoisted.mobile = true;
    open(dashboardState({ architects: ['main', 'web'] }));
    fireEvent.click(screen.getByRole('tab', { name: /^web/ }));

    act(() => hoisted.state.set(stopped()));
    expect(selected('Content tabs')).toMatch(/Work/);
    fireEvent.pointerDown(screen.getByTestId('work-view'));
    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web'] })));
    expect(selected('Content tabs')).toMatch(/Work/);
  });

  it('on a desktop: the left pane is brought back to its architect, and the right pane to its builder', () => {
    open(dashboardState({ architects: ['main', 'web'] }));
    fireEvent.click(screen.getByRole('tab', { name: 'web' }));
    fireEvent.click(screen.getByRole('tab', { name: /air-7/ }));

    act(() => hoisted.state.set(stopped()));
    act(() => hoisted.state.set(dashboardState({ architects: ['main'], builders: [] })));
    expect(screen.getByTestId('terminal-arch-main')).toBeTruthy();
    expect(selected('Content tabs')).toMatch(/Work/);

    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web'], builders: ['air-7'] })));
    expect(selected('Architect tabs')).toBe('web');
    expect(selected('Content tabs')).toMatch(/air-7/);
  });

  it('on a desktop: stays on what the person typed into in the meantime, in both panes', () => {
    open(dashboardState({ architects: ['main', 'web'] }));
    fireEvent.click(screen.getByRole('tab', { name: 'web' }));
    fireEvent.click(screen.getByRole('tab', { name: /air-7/ }));

    act(() => hoisted.state.set(stopped()));
    act(() => hoisted.state.set(dashboardState({ architects: ['main'], builders: [] })));
    const terminal = screen.getByTestId('terminal-arch-main');
    typeInto(terminal, 'a');

    act(() => hoisted.state.set(dashboardState({ architects: ['main', 'web'], builders: ['air-7'] })));
    expect(selected('Architect tabs')).toBe('main');
    expect(selected('Content tabs')).toMatch(/Work/);
    expect(document.activeElement).toBe(terminal);
    typeOn('b');
    expect(hoisted.keys).toEqual(['arch-main:a', 'arch-main:b']);
  });
});
