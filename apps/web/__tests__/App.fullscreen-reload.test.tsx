/**
 * Issue #2357: a fullscreen page survives a reload. `?tab=<id>&fullscreen=1` keeps its `tab=`, so the
 * page opened again at the address its first load left draws the same tab, mounting its terminal once.
 * A fullscreen page whose tab is not there says so in one line; while it waits for the dashboard state
 * it still draws nothing, so no terminal is mounted only to be unmounted. It stays on its own tab: a
 * new tab, a file opened from its terminal included, is not shown there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

interface Builder {
  id: string;
  /** Absent: Tower lists the builder before its terminal has started. */
  terminal?: boolean;
}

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
    fileOpeners: new Map<string, (path: string) => Promise<void>>(),
    filesOpened: [] as string[],
  };
});

function dashboardState(builders: Array<string | Builder> = ['B1'], files: string[] = []) {
  return {
    architects: [{ name: 'main', port: 0, pid: 1, terminalId: 'arch-1' }],
    builders: builders.map(entry => {
      const { id, terminal = true } = typeof entry === 'string' ? { id: entry } : entry;
      return { id, name: id, port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec', terminalId: terminal ? `term-${id}` : undefined };
    }),
    utils: [{ id: 'U1', name: 'shell', port: 0, pid: 0, terminalId: 'term-u1' }],
    annotations: files.map((file, index) => ({ id: `F${index + 1}`, file, port: 0, pid: 0 })),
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

// A file link clicked in a terminal: Tower opens a file tab, and the next state lists it.
vi.mock('../src/lib/api.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/lib/api.js')>()),
  createFileTab: async (path: string) => {
    hoisted.filesOpened.push(path);
    const current = hoisted.state.get() as ReturnType<typeof dashboardState>;
    hoisted.state.set({ ...current, annotations: [...current.annotations, { id: 'F1', file: path, port: 0, pid: 0 }] });
    return { id: 'F1', existing: false };
  },
}));

vi.mock('../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: ({ wsPath, onFileOpen }: { wsPath: string; onFileOpen?: (path: string) => Promise<void> }) => {
      if (onFileOpen) hoisted.fileOpeners.set(wsPath, onFileOpen);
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
vi.mock('../src/components/FileViewer.js', () => ({ FileViewer: () => <div data-testid="file-viewer">File</div> }));

const { App } = await import('../src/components/App.js');

const MISSING = 'This address names no open tab.';
const B1 = '/ws/terminal/term-B1';
const B2 = '/ws/terminal/term-B2';

/** Open the dashboard at `search`; its state arrives after the first render, as Tower's does. */
function open(search: string, builders?: Array<string | Builder>): void {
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
  hoisted.fileOpeners.clear();
  hoisted.filesOpened.length = 0;
}

/** Every text the page has drawn since this was called, including drawings replaced a frame later. */
function watchTexts(): () => string[] {
  const texts: string[] = [];
  const keep = (records: MutationRecord[]) => {
    for (const record of records) for (const node of record.addedNodes) texts.push(node.textContent ?? '');
  };
  const observer = new MutationObserver(keep);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => {
    keep(observer.takeRecords());
    observer.disconnect();
    return texts;
  };
}

beforeEach(() => close());

afterEach(() => {
  close();
  window.history.replaceState({}, '', '/');
});

describe('fullscreen: a reload draws the same tab again (Issue #2357)', () => {
  it.each([
    ['a builder', 'B1', B1],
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
  it('on a slow first load, draws nothing until the state comes, and never the line on the way to its tab', async () => {
    const drawn = watchTexts();
    window.history.replaceState({}, '', '/?tab=B1&fullscreen=1');
    render(<App />);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
    });
    expect(document.querySelector('.fullscreen-terminal')!.childElementCount).toBe(0);

    act(() => hoisted.state.set(dashboardState(['B1'])));
    await waitFor(() => expect(screen.getByTestId(`terminal-${B1}`)).toBeTruthy());
    expect(drawn().some(text => text.includes(MISSING))).toBe(false);
    expect(Object.fromEntries(hoisted.mounts)).toEqual({ [B1]: 1 });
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
    await waitFor(() => expect(screen.getByTestId(`terminal-${B1}`)).toBeTruthy());
    act(() => hoisted.state.set(dashboardState([])));
    await waitFor(() => expect(screen.getByText(MISSING)).toBeTruthy());
    expect(Object.fromEntries(hoisted.mounts)).toEqual({ [B1]: 1 });
  });

  it('shows its tab, without a reload, when the agent is listed after the page opened', async () => {
    open('?tab=B2&fullscreen=1', ['B1']);
    await waitFor(() => expect(screen.getByText(MISSING)).toBeTruthy());
    act(() => hoisted.state.set(dashboardState(['B1', 'B2'])));
    await waitFor(() => expect(screen.getByTestId(`terminal-${B2}`)).toBeTruthy());
    expect(screen.queryByText(MISSING)).toBeNull();
    expect(Object.fromEntries(hoisted.mounts)).toEqual({ [B2]: 1 });
  });

  it('shows its tab, without a reload, when the agent\'s terminal starts after the page opened', async () => {
    open('?tab=B2&fullscreen=1', ['B1', { id: 'B2', terminal: false }]);
    await waitFor(() => expect(screen.getByText('No terminal session')).toBeTruthy());
    act(() => hoisted.state.set(dashboardState(['B1', 'B2'])));
    await waitFor(() => expect(screen.getByTestId(`terminal-${B2}`)).toBeTruthy());
    expect(Object.fromEntries(hoisted.mounts)).toEqual({ [B2]: 1 });
  });
});

describe('fullscreen: the page stays on its own tab (Issue #2357)', () => {
  it('when another builder arrives', async () => {
    open('?tab=B1&fullscreen=1');
    await waitFor(() => expect(screen.getByTestId(`terminal-${B1}`)).toBeTruthy());
    act(() => hoisted.state.set(dashboardState(['B1', 'B2'])));
    await act(async () => {});
    expect(screen.getByTestId(`terminal-${B1}`)).toBeTruthy();
    expect(Object.fromEntries(hoisted.mounts)).toEqual({ [B1]: 1 });
    expect(Object.fromEntries(hoisted.unmounts)).toEqual({});
  });

  it('when a file link in its terminal is clicked: the file tab opens unseen, the terminal stays', async () => {
    open('?tab=B1&fullscreen=1');
    await waitFor(() => expect(screen.getByTestId(`terminal-${B1}`)).toBeTruthy());
    await act(async () => {
      await hoisted.fileOpeners.get(B1)!('src/a.ts');
    });
    expect(hoisted.filesOpened).toEqual(['src/a.ts']);
    expect(screen.getByTestId(`terminal-${B1}`)).toBeTruthy();
    expect(screen.queryByTestId('file-viewer')).toBeNull();
    expect(Object.fromEntries(hoisted.unmounts)).toEqual({});
  });
});

describe('fullscreen: a page on main never shows another architect (Issue #2357)', () => {
  const MAIN = '/ws/terminal/arch-1';
  const SECOND = '/ws/terminal/arch-2';
  const main = { name: 'main', port: 0, pid: 1, terminalId: 'arch-1' };
  const second = { name: 'second', port: 0, pid: 2, terminalId: 'arch-2' };
  // While main is not up, `second` is the first architect, with the id `architect`.
  const architects = (...list: Array<typeof main>) => ({ ...dashboardState(), architects: list });

  it.each([
    ['architect:main', '?tab=architect:main&fullscreen=1'],
    ['the bare architect', '?tab=architect&fullscreen=1'],
  ])('with %s: the line before main is up, main once it is, the line while it is gone, never the other', async (_name, search) => {
    window.history.replaceState({}, '', `/${search}`);
    render(<App />);
    act(() => hoisted.state.set(architects(second)));
    await waitFor(() => expect(screen.getByText(MISSING)).toBeTruthy());

    act(() => hoisted.state.set(architects(main, second)));
    await waitFor(() => expect(screen.getByTestId(`terminal-${MAIN}`)).toBeTruthy());

    act(() => hoisted.state.set(architects(second)));
    await waitFor(() => expect(screen.getByText(MISSING)).toBeTruthy());

    act(() => hoisted.state.set(architects(main, second)));
    await waitFor(() => expect(screen.getByTestId(`terminal-${MAIN}`)).toBeTruthy());
    expect(hoisted.mounts.has(SECOND)).toBe(false);
    expect(window.location.search).toBe(search);
  });
});
