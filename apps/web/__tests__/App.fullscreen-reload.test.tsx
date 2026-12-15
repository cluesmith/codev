/**
 * Issue #2357: a fullscreen page survives a reload. `?tab=<id>&fullscreen=1` keeps its `tab=`, so the
 * page opened again at the address its first load left draws the same tab, mounting its terminal once.
 * A fullscreen page whose tab is not there says so in one line; while it waits for the dashboard state
 * it still draws nothing, so no terminal is mounted only to be unmounted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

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
    mounts: new Map<string, number>(),
    unmounts: new Map<string, number>(),
  };
});

function dashboardState(builders: string[] = ['B1']) {
  return {
    architects: [{ name: 'main', port: 0, pid: 1, terminalId: 'arch-1' }],
    builders: builders.map(id => ({ id, name: id, port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec', terminalId: `term-${id}` })),
    utils: [{ id: 'U1', name: 'shell', port: 0, pid: 0, terminalId: 'term-u1' }],
    annotations: [],
  };
}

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

vi.mock('../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: ({ wsPath }: { wsPath: string }) => {
      useEffect(() => {
        hoisted.mounts.set(wsPath, (hoisted.mounts.get(wsPath) ?? 0) + 1);
        return () => {
          hoisted.unmounts.set(wsPath, (hoisted.unmounts.get(wsPath) ?? 0) + 1);
        };
      }, []);
      return <div data-testid={`terminal-${wsPath}`} />;
    },
  };
});

vi.mock('../src/hooks/useMediaQuery.js', () => ({ useMediaQuery: () => false }));
vi.mock('../src/components/WorkView.js', () => ({ WorkView: () => <div data-testid="work-view">Work</div> }));

const { App } = await import('../src/components/App.js');

const MISSING = 'This tab no longer exists.';

/** Open the dashboard at `search`; its state arrives after the first render, as Tower's does. */
function open(search: string, builders?: string[]): void {
  window.history.replaceState({}, '', `/${search}`);
  render(<App />);
  act(() => hoisted.state.set(dashboardState(builders)));
}

/** The page closed, as a reload closes it: unmounted, its counts and its state gone. */
function close(): void {
  cleanup();
  hoisted.state.set(null);
  hoisted.mounts.clear();
  hoisted.unmounts.clear();
}

beforeEach(() => close());

afterEach(() => {
  close();
  window.history.replaceState({}, '', '/');
});

describe('fullscreen: a reload draws the same tab again (Issue #2357)', () => {
  it.each([
    ['a builder', 'B1', '/ws/terminal/term-B1'],
    ['a shell', 'U1', '/ws/terminal/term-u1'],
  ])('%s, with its terminal mounted once each time', async (_name, tab, wsPath) => {
    const address = `?tab=${tab}&fullscreen=1&view=conversation`;
    open(address);
    await waitFor(() => expect(screen.getByTestId(`terminal-${wsPath}`)).toBeTruthy());
    expect(window.location.search).toBe(address);

    const left = window.location.search;
    close();
    open(left);
    await waitFor(() => expect(screen.getByTestId(`terminal-${wsPath}`)).toBeTruthy());
    await act(async () => {});
    expect(Object.fromEntries(hoisted.mounts)).toEqual({ [wsPath]: 1 });
    expect(Object.fromEntries(hoisted.unmounts)).toEqual({});
    expect(window.location.search).toBe(address);
  });
});

describe('fullscreen: a tab that is not there (Issue #2357)', () => {
  it('draws nothing, and says nothing, before the dashboard state arrives', () => {
    window.history.replaceState({}, '', '/?tab=B9&fullscreen=1');
    render(<App />);
    expect(document.querySelector('.fullscreen-terminal')!.childElementCount).toBe(0);
  });

  it.each([
    ['a tab of no such id', '?tab=B9&fullscreen=1'],
    ['no tab named', '?fullscreen=1'],
  ])('says so in one line with %s, and mounts no terminal', async (_name, search) => {
    open(search);
    await waitFor(() => expect(screen.getByText(MISSING)).toBeTruthy());
    expect(document.querySelector('.fullscreen-terminal')!.textContent).toBe(MISSING);
    expect(hoisted.mounts.size).toBe(0);
  });

  it('says so when its tab goes while it is open, rather than showing another', async () => {
    open('?tab=B1&fullscreen=1');
    await waitFor(() => expect(screen.getByTestId('terminal-/ws/terminal/term-B1')).toBeTruthy());
    act(() => hoisted.state.set(dashboardState([])));
    await waitFor(() => expect(screen.getByText(MISSING)).toBeTruthy());
    expect(Object.fromEntries(hoisted.mounts)).toEqual({ '/ws/terminal/term-B1': 1 });
  });

  it('stays on its tab when another builder arrives', async () => {
    open('?tab=B1&fullscreen=1');
    await waitFor(() => expect(screen.getByTestId('terminal-/ws/terminal/term-B1')).toBeTruthy());
    act(() => hoisted.state.set(dashboardState(['B1', 'B2'])));
    await act(async () => {});
    expect(screen.getByTestId('terminal-/ws/terminal/term-B1')).toBeTruthy();
    expect(Object.fromEntries(hoisted.mounts)).toEqual({ '/ws/terminal/term-B1': 1 });
    expect(Object.fromEntries(hoisted.unmounts)).toEqual({});
  });
});
