/**
 * Spec 2136, plan phase 7: "off means today" for the terminals now drawn through AgentPane (the
 * architect's condition (1) on the deviation that every architect and builder tab renders through it,
 * whatever its harness or the setting).
 *
 * With the setting off, and on a non-Claude tab with it on, each terminal mounts once (also when Tower's
 * identification of the harness arrives after the first state), gets the props a bare Terminal gets
 * from App (the shell tab's, the unchanged path: the same handlers, the same values), and no element
 * of the view is in the page. The one addition by design: a Claude Code tab carries the Conversation
 * control, over its terminal (R2.4, with the setting off as well as on). The terminal's size and resize
 * count are the browser scenario's (`view.scenarios.ts`).
 *
 * Spec 2410: a Codex tab is one the view reads, so it is drawn as a Claude Code tab is (the control; the
 * view when flipped); the tab left untouched is a harness the view does not read. Spec 2414: flipped, it
 * lends its terminal's link to the view's box, as a Claude Code tab does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

interface TerminalProps {
  wsPath: string;
  onFileOpen?: unknown;
  persistent?: boolean;
  toolbarExtra?: unknown;
  onPermanentClose?: unknown;
  link?: unknown;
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
    latest: new Map<string, unknown>(),
    viewLoads: { count: 0 },
  };
});

function dashboardState(harness: boolean) {
  return {
    architects: [{ name: 'main', port: 4201, pid: 1234, terminalId: 'arch-1', ...(harness ? { harness: 'claude' } : {}) }],
    builders: [
      { id: 'B1', name: 'builder-spir-1', port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-b1', ...(harness ? { harness: 'claude' } : {}) },
      { id: 'B2', name: 'builder-air-2', port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-b2', ...(harness ? { harness: 'agy' } : {}) },
      { id: 'B3', name: 'builder-air-3', port: 0, pid: 0, status: 'running', phase: '', worktree: '', branch: '', type: 'spec', terminalId: 'term-b3', ...(harness ? { harness: 'codex' } : {}) },
    ],
    utils: [{ id: 'U1', name: 'shell', port: 0, pid: 0, terminalId: 'term-u1' }],
    annotations: [],
  };
}

const stateStore = hoisted.store(dashboardState(false));
const settingStore = hoisted.store<'on' | 'off'>('off');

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

vi.mock('../src/conversation/ConversationView.js', () => {
  hoisted.viewLoads.count += 1;
  return {
    default: ({ terminalId }: { terminalId: string }) => <div className="cv-view" data-testid={`view-${terminalId}`} />,
  };
});

vi.mock('../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: (props: TerminalProps) => {
      hoisted.latest.set(props.wsPath, props);
      useEffect(() => {
        hoisted.mounts.set(props.wsPath, (hoisted.mounts.get(props.wsPath) ?? 0) + 1);
      }, []);
      return <div data-testid={`terminal-${props.wsPath}`} />;
    },
  };
});

vi.mock('../src/hooks/useMediaQuery.js', () => ({ useMediaQuery: () => false }));
vi.mock('../src/components/WorkView.js', () => ({ WorkView: () => <div data-testid="work-view">Work</div> }));
vi.mock('../src/components/FileViewer.js', () => ({ FileViewer: () => <div>File</div> }));
vi.mock('../src/components/SplitPane.js', () => ({
  SplitPane: ({ left, right }: { left: React.ReactNode; right: React.ReactNode }) => (
    <div>
      <div data-testid="split-left">{left}</div>
      <div data-testid="split-right">{right}</div>
    </div>
  ),
}));
vi.mock('../src/components/TabBar.js', () => ({
  TabBar: ({ tabs, onSelectTab }: { tabs: Array<{ id: string; label: string }>; onSelectTab: (id: string) => void }) => (
    <div>
      {tabs.map(tab => (
        <button key={tab.id} type="button" data-testid={`tab-${tab.id}`} onClick={() => onSelectTab(tab.id)}>{tab.label}</button>
      ))}
    </div>
  ),
}));

const { App } = await import('../src/components/App.js');
const { writeTabMode } = await import('../src/conversation/storage.js');

const ARCHITECT = '/ws/terminal/arch-1';
const CLAUDE_BUILDER = '/ws/terminal/term-b1';
/** A harness the view does not read. */
const OTHER_BUILDER = '/ws/terminal/term-b2';
const CODEX_BUILDER = '/ws/terminal/term-b3';
const SHELL = '/ws/terminal/term-u1';
const ALL = [ARCHITECT, CLAUDE_BUILDER, OTHER_BUILDER, CODEX_BUILDER, SHELL];

function propsOf(wsPath: string): TerminalProps {
  const props = hoisted.latest.get(wsPath) as TerminalProps | undefined;
  if (props === undefined) throw new Error(`no terminal for ${wsPath}`);
  return props;
}

/** The props given a value, by name: what the Terminal is actually given. */
function given(props: TerminalProps): Record<string, unknown> {
  return Object.fromEntries(Object.entries(props).filter(([, value]) => value !== undefined));
}

/**
 * Each terminal's props compared with the shell tab's, which App gives a bare Terminal as it always has.
 * `before`: props App gave this terminal before as well (the architect's collapse buttons, Spec 761).
 */
function expectSamePropsAsBare(wsPath: string, { before = [] }: { before?: string[] } = {}): void {
  const bare = given(propsOf(SHELL));
  const props = given(propsOf(wsPath));
  expect(Object.keys(props).sort()).toEqual([...Object.keys(bare), ...before].sort());
  expect(props.onFileOpen).toBe(bare.onFileOpen);
  expect(props.onPermanentClose).toBe(bare.onPermanentClose);
  expect(props.wsPath).toBe(wsPath);
}

function expectNoView(): void {
  expect(document.querySelector('.cv-view, .agent-pane-view, .agent-pane-terminal-covered, [inert]')).toBeNull();
}

async function openEveryTab(): Promise<void> {
  render(<App />);
  for (const tab of ['B1', 'B2', 'B3', 'U1']) fireEvent.click(screen.getByTestId(`tab-${tab}`));
  await waitFor(() => {
    for (const path of ALL) expect(screen.getByTestId(`terminal-${path}`)).toBeTruthy();
  });
}

beforeEach(() => {
  stateStore.set(dashboardState(false));
  settingStore.set('off');
  hoisted.mounts.clear();
  hoisted.latest.clear();
  window.localStorage.clear();
});

afterEach(cleanup);

describe('off means today for the agent terminals', () => {
  it('with the setting off: each terminal mounts once, also when the harness arrives later, with the bare props, and no view anywhere', async () => {
    await openEveryTab();
    // Tower's identification arrives in a later state.
    act(() => stateStore.set(dashboardState(true)));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Conversation view', hidden: true })).toHaveLength(3));

    for (const path of ALL) expect(hoisted.mounts.get(path), path).toBe(1);
    expectSamePropsAsBare(OTHER_BUILDER);
    // A Codex tab carries the control too (Spec 2410, R3.3), outside its terminal, whose props are bare.
    expectSamePropsAsBare(CODEX_BUILDER);
    // A Claude Code tab carries the control (R2.4, with the setting off as well), outside its terminal.
    expectSamePropsAsBare(ARCHITECT, { before: ['toolbarExtra'] });
    expectSamePropsAsBare(CLAUDE_BUILDER);
    expectNoView();
    expect(hoisted.viewLoads.count).toBe(0);
  });

  // Issue #2226: turning it on, anywhere, shows no tab's conversation; flipping that tab does.
  it('with the setting turned on and no tab flipped: every terminal as it was, with the bare props, and no view anywhere', async () => {
    stateStore.set(dashboardState(true));
    await openEveryTab();
    act(() => settingStore.set('on'));
    await act(async () => {});
    for (const path of ALL) expect(hoisted.mounts.get(path), path).toBe(1);
    expectSamePropsAsBare(ARCHITECT, { before: ['toolbarExtra'] });
    expectSamePropsAsBare(CLAUDE_BUILDER);
    expectSamePropsAsBare(OTHER_BUILDER);
    expectSamePropsAsBare(CODEX_BUILDER);
    expectNoView();
    expect(hoisted.viewLoads.count).toBe(0);
  });

  it('with the setting on: a tab the view does not read is untouched while the Claude Code and Codex tabs flipped get the view', async () => {
    for (const tab of ['architect', 'B1', 'B2', 'B3']) writeTabMode('', '', tab, 'conversation');
    stateStore.set(dashboardState(true));
    settingStore.set('on');
    await openEveryTab();
    await waitFor(() => expect(screen.getByTestId('view-term-b1')).toBeTruthy());
    expect(screen.getByTestId('view-arch-1')).toBeTruthy();

    for (const path of ALL) expect(hoisted.mounts.get(path), path).toBe(1);
    expectSamePropsAsBare(OTHER_BUILDER);
    const otherPane = screen.getByTestId(`terminal-${OTHER_BUILDER}`).closest('.agent-pane')!;
    expect(otherPane.querySelector('.cv-view, .agent-pane-view, .agent-pane-terminal-covered, [inert]')).toBeNull();
    expect(otherPane.querySelector('button')).toBeNull();
    // Spec 2410: the Codex tab flipped shows its view over a terminal that sizes nothing; Spec 2414: lending
    // its link to the view's box.
    expect(screen.getByTestId('view-term-b3')).toBeTruthy();
    expectSamePropsAsBare(CODEX_BUILDER, { before: ['covered', 'link'] });
    expect(propsOf(CODEX_BUILDER).link).toBeDefined();
    const shellPane = screen.getByTestId(`terminal-${SHELL}`).closest('.terminal-tab-pane')!;
    expect(shellPane.querySelector('.agent-pane, .cv-view')).toBeNull();

    // And off again: every Claude Code terminal is as it was, still the first mount.
    act(() => settingStore.set('off'));
    await waitFor(() => expectNoView());
    for (const path of ALL) expect(hoisted.mounts.get(path), path).toBe(1);
  });
});
