/**
 * Issue #2354: the fullscreen page (`?tab=<id>&fullscreen=1`) draws an architect's or builder's tab
 * through AgentPane, as the other layouts do, and a shell as a bare Terminal; `view=conversation`, with
 * `fullscreen=1` only, opens the agent tab on its conversation where that view is offered, and writes
 * nothing to what the browser remembers.
 *
 * And the fullscreen page's first rule, kept: nothing is drawn until the tab the address names is
 * selected, so no terminal is mounted (and its WebSocket opened) only to be unmounted a frame later.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

interface TerminalProps {
  wsPath: string;
  onFileOpen?: unknown;
  persistent?: boolean;
  toolbarExtra?: unknown;
  onPermanentClose?: unknown;
}

const hoisted = vi.hoisted(() => {
  type Listener = () => void;
  function store<T>(initial: T) {
    let value = initial;
    const listeners = new Set<Listener>();
    return {
      get: () => value,
      set(next: T) {
        value = next;
        for (const listener of listeners) listener();
      },
      subscribe(listener: Listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  }
  return {
    store,
    mounts: new Map<string, number>(),
    unmounts: new Map<string, number>(),
    latest: new Map<string, unknown>(),
  };
});

function dashboardState() {
  return {
    architects: [{ name: 'main', port: 4201, pid: 1234, terminalId: 'arch-1', harness: 'claude' }],
    builders: [
      { id: 'B1', name: 'builder-spir-1', port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-b1', harness: 'claude' },
      { id: 'B2', name: 'builder-air-2', port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-b2', harness: 'agy' },
    ],
    utils: [{ id: 'U1', name: 'shell', port: 0, pid: 0, terminalId: 'term-u1' }],
    annotations: [],
  };
}

const stateStore = hoisted.store<ReturnType<typeof dashboardState> | null>(null);
const settingStore = hoisted.store<'on' | 'off'>('on');

vi.mock('../src/hooks/useBuilderStatus.js', async () => {
  const { useSyncExternalStore } = await import('react');
  const refresh = () => {};
  return {
    useBuilderStatus: () => ({ state: useSyncExternalStore(stateStore.subscribe, stateStore.get), refresh }),
  };
});

vi.mock('../src/conversation/useConversationSetting.js', async () => {
  const { useMemo, useSyncExternalStore } = await import('react');
  return {
    useConversationSetting: () => {
      const value = useSyncExternalStore(settingStore.subscribe, settingStore.get);
      return useMemo(() => ({ value, status: 'ready', writing: false, error: null, set: async () => true, retry: () => {} }), [value]);
    },
  };
});

vi.mock('../src/conversation/ConversationView.js', () => ({
  default: ({ terminalId }: { terminalId: string }) => <div className="cv-view" data-testid={`view-${terminalId}`} />,
}));

vi.mock('../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: (props: TerminalProps) => {
      hoisted.latest.set(props.wsPath, props);
      useEffect(() => {
        hoisted.mounts.set(props.wsPath, (hoisted.mounts.get(props.wsPath) ?? 0) + 1);
        return () => {
          hoisted.unmounts.set(props.wsPath, (hoisted.unmounts.get(props.wsPath) ?? 0) + 1);
        };
      }, []);
      return <div data-testid={`terminal-${props.wsPath}`} />;
    },
  };
});

vi.mock('../src/hooks/useMediaQuery.js', () => ({ useMediaQuery: () => false }));
vi.mock('../src/components/WorkView.js', () => ({ WorkView: () => <div data-testid="work-view">Work</div> }));
vi.mock('../src/components/FileViewer.js', () => ({ FileViewer: () => <div>File</div> }));

const { App } = await import('../src/components/App.js');
const { readTabMode, writeTabMode, STORAGE_PREFIX } = await import('../src/conversation/storage.js');

const ARCHITECT = '/ws/terminal/arch-1';
const CLAUDE_BUILDER = '/ws/terminal/term-b1';
// Spec 2410: a harness the view does not read (Codex's is read now).
const UNREAD_BUILDER = '/ws/terminal/term-b2';
const SHELL = '/ws/terminal/term-u1';

/** The keys the conversation view keeps in this browser. */
function rememberedKeys(): string[] {
  return Object.keys(window.localStorage).filter(key => key.startsWith(STORAGE_PREFIX)).sort();
}

/** Open the dashboard at `search`; its state arrives after the first render, as Tower's does. */
async function open(search: string): Promise<void> {
  window.history.replaceState({}, '', `/${search}`);
  render(<App />);
  act(() => stateStore.set(dashboardState()));
}

function expectOnlyMounted(wsPath: string): void {
  expect(Object.fromEntries(hoisted.mounts)).toEqual({ [wsPath]: 1 });
  expect(Object.fromEntries(hoisted.unmounts)).toEqual({});
}

function agentPane(): Element {
  const pane = document.querySelector('.fullscreen-terminal .agent-pane');
  if (pane === null) throw new Error('no agent pane in the fullscreen page');
  return pane;
}

beforeEach(() => {
  stateStore.set(null);
  settingStore.set('on');
  hoisted.mounts.clear();
  hoisted.unmounts.clear();
  hoisted.latest.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('fullscreen: no terminal before the tab is selected', () => {
  it('draws nothing before the dashboard state arrives', () => {
    window.history.replaceState({}, '', '/?tab=B1&fullscreen=1');
    render(<App />);
    expect(document.querySelector('.fullscreen-terminal')).not.toBeNull();
    expect(document.querySelector('.fullscreen-terminal')!.childElementCount).toBe(0);
    expect(hoisted.mounts.size).toBe(0);
  });

  it.each([
    ['a builder', 'B1', CLAUDE_BUILDER],
    ['the architect', 'architect', ARCHITECT],
    ['a shell', 'U1', SHELL],
  ])('mounts only %s\'s terminal, once, and never unmounts one', async (_name, tab, wsPath) => {
    await open(`?tab=${tab}&fullscreen=1`);
    await waitFor(() => expect(screen.getByTestId(`terminal-${wsPath}`)).toBeTruthy());
    await act(async () => {});
    expectOnlyMounted(wsPath);
  });
});

describe('fullscreen: an agent tab through AgentPane', () => {
  it('an architect\'s tab carries the Conversation control and flips as in the other layouts', async () => {
    await open('?tab=architect&fullscreen=1');
    await waitFor(() => expect(agentPane().getAttribute('data-mode')).toBe('terminal'));
    expect(screen.queryByTestId('view-arch-1')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Conversation view' }));
    await waitFor(() => expect(screen.getByTestId('view-arch-1')).toBeTruthy());
    expect(agentPane().getAttribute('data-mode')).toBe('conversation');
    // The person's own flip is remembered, as it is anywhere.
    expect(readTabMode('', '', 'architect')).toBe('conversation');
    expectOnlyMounted(ARCHITECT);
  });

  it('opens on the view this browser remembers for the tab', async () => {
    writeTabMode('', '', 'B1', 'conversation');
    await open('?tab=B1&fullscreen=1');
    await waitFor(() => expect(screen.getByTestId('view-term-b1')).toBeTruthy());
    expect(agentPane().getAttribute('data-mode')).toBe('conversation');
  });

  it('a shell stays a bare terminal, with the props it always had', async () => {
    await open('?tab=U1&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId(`terminal-${SHELL}`)).toBeTruthy());
    expect(document.querySelector('.agent-pane, .cv-view, button')).toBeNull();
    const props = hoisted.latest.get(SHELL) as TerminalProps;
    const given = Object.keys(props).filter(key => props[key as keyof TerminalProps] !== undefined).sort();
    expect(given).toEqual(['onFileOpen', 'onPermanentClose', 'wsPath']);
    expect(rememberedKeys()).toEqual([]);
  });
});

describe('fullscreen: view=conversation', () => {
  it('opens a Claude Code tab on its conversation and writes nothing this browser remembers', async () => {
    writeTabMode('', '', 'architect', 'terminal');
    await open('?tab=architect&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId('view-arch-1')).toBeTruthy());
    expect(agentPane().getAttribute('data-mode')).toBe('conversation');
    expect(readTabMode('', '', 'architect')).toBe('terminal');
    expect(rememberedKeys()).toEqual([`${STORAGE_PREFIX}tab:||architect`]);
    expectOnlyMounted(ARCHITECT);
  });

  it('leaves the ordinary layout on the view remembered', async () => {
    await open('?tab=architect&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId('view-arch-1')).toBeTruthy());
    cleanup();
    await open('?tab=architect');
    await waitFor(() => expect(screen.getByTestId(`terminal-${ARCHITECT}`)).toBeTruthy());
    expect(document.querySelector('.agent-pane')!.getAttribute('data-mode')).toBe('terminal');
    expect(screen.queryByTestId('view-arch-1')).toBeNull();
    expect(rememberedKeys()).toEqual([]);
  });

  it('with the setting off: the terminal, no view, no notice, and nothing written', async () => {
    settingStore.set('off');
    await open('?tab=architect&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId(`terminal-${ARCHITECT}`)).toBeTruthy());
    await act(async () => {});
    expect(agentPane().getAttribute('data-mode')).toBe('terminal');
    expect(document.querySelector('.cv-view, .agent-pane-view, [role="alert"]')).toBeNull();
    expect(rememberedKeys()).toEqual([]);
  });

  it('Issue #2371: off when the page loads, then turned on: the conversation, with no reload, and nothing written', async () => {
    settingStore.set('off');
    await open('?tab=architect&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId(`terminal-${ARCHITECT}`)).toBeTruthy());
    await act(async () => {});
    expect(agentPane().getAttribute('data-mode')).toBe('terminal');

    act(() => settingStore.set('on'));
    await waitFor(() => expect(screen.getByTestId('view-arch-1')).toBeTruthy());
    expect(agentPane().getAttribute('data-mode')).toBe('conversation');
    expect(rememberedKeys()).toEqual([]);
    expectOnlyMounted(ARCHITECT);

    // The person's own switch to the terminal wins from then on, and is remembered as anywhere.
    fireEvent.click(screen.getByRole('button', { name: 'Conversation view' }));
    await waitFor(() => expect(agentPane().getAttribute('data-mode')).toBe('terminal'));
    expect(readTabMode('', '', 'architect')).toBe('terminal');
    act(() => settingStore.set('off'));
    act(() => settingStore.set('on'));
    await act(async () => {});
    expect(agentPane().getAttribute('data-mode')).toBe('terminal');
  });

  it('Issue #2371: off when the page loads, turned on, then off while the page is open, then on again: the terminal, as #2226 has it', async () => {
    settingStore.set('off');
    await open('?tab=architect&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId(`terminal-${ARCHITECT}`)).toBeTruthy());
    act(() => settingStore.set('on'));
    await waitFor(() => expect(screen.getByTestId('view-arch-1')).toBeTruthy());

    act(() => settingStore.set('off'));
    await waitFor(() => expect(agentPane().getAttribute('data-mode')).toBe('terminal'));
    act(() => settingStore.set('on'));
    await act(async () => {});
    expect(agentPane().getAttribute('data-mode')).toBe('terminal');
    expect(rememberedKeys()).toEqual([]);
    expectOnlyMounted(ARCHITECT);
  });

  it('Issue #2371: off when the page loads, with the conversation remembered for the tab: that is reset, and turned on the page still opens on its conversation', async () => {
    // Remembered here, then the setting turned off on another device while no page here had the tab.
    writeTabMode('', '', 'architect', 'conversation');
    settingStore.set('off');
    await open('?tab=architect&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId(`terminal-${ARCHITECT}`)).toBeTruthy());
    await act(async () => {});
    expect(agentPane().getAttribute('data-mode')).toBe('terminal');
    // As #2226 has it: off, every tab is its terminal again.
    expect(readTabMode('', '', 'architect')).toBe('terminal');

    act(() => settingStore.set('on'));
    await waitFor(() => expect(screen.getByTestId('view-arch-1')).toBeTruthy());
    expect(agentPane().getAttribute('data-mode')).toBe('conversation');
    expect(readTabMode('', '', 'architect')).toBe('terminal');
  });

  it('Issue #2371: on, turned off while the page is open, then on again: the terminal, as #2226 has it, and nothing written', async () => {
    await open('?tab=architect&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId('view-arch-1')).toBeTruthy());
    expect(agentPane().getAttribute('data-mode')).toBe('conversation');

    act(() => settingStore.set('off'));
    await waitFor(() => expect(agentPane().getAttribute('data-mode')).toBe('terminal'));
    act(() => settingStore.set('on'));
    await act(async () => {});
    expect(agentPane().getAttribute('data-mode')).toBe('terminal');
    expect(rememberedKeys()).toEqual([]);
    expectOnlyMounted(ARCHITECT);
  });

  it('with a harness that has no conversation view: the terminal, and no control', async () => {
    await open('?tab=B2&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId(`terminal-${UNREAD_BUILDER}`)).toBeTruthy());
    expect(agentPane().getAttribute('data-mode')).toBe('terminal');
    expect(document.querySelector('.cv-view, .agent-pane-view, button, [role="alert"]')).toBeNull();
    expect(rememberedKeys()).toEqual([]);
  });

  it('flipped back by the person, the tab shows its terminal and that choice is remembered', async () => {
    await open('?tab=architect&fullscreen=1&view=conversation');
    await waitFor(() => expect(screen.getByTestId('view-arch-1')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Conversation view' }));
    await waitFor(() => expect(agentPane().getAttribute('data-mode')).toBe('terminal'));
    expect(readTabMode('', '', 'architect')).toBe('terminal');
    expect(rememberedKeys()).toEqual([`${STORAGE_PREFIX}tab:||architect`]);
  });

  it.each([
    ['without fullscreen=1', '?tab=architect&view=conversation'],
    ['with another value of view', '?tab=architect&fullscreen=1&view=terminal'],
    ['with a misspelt value', '?tab=architect&fullscreen=1&view=Conversation'],
  ])('is ignored %s', async (_name, search) => {
    await open(search);
    await waitFor(() => expect(screen.getByTestId(`terminal-${ARCHITECT}`)).toBeTruthy());
    await act(async () => {});
    expect(document.querySelector('.agent-pane')!.getAttribute('data-mode')).toBe('terminal');
    expect(screen.queryByTestId('view-arch-1')).toBeNull();
  });
});
