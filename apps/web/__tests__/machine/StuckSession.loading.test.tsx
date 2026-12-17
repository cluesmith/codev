/**
 * Issue #2401: the terminal's code loads at the first Open of a stuck session (`agentPaneLoader.ts`). Until
 * it has, a line stands in the session's place; if it cannot, the line says so, and that reloading loses
 * what is typed in the list, with one button, Reload the page. Close, then Open, asks again.
 *
 * The loader is a stand-in whose loads the test answers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';
import { decisionsReport, decisionsWorkspace, item, MIN, NOW, stuckTerminal } from './fixtures.js';

const loader = vi.hoisted(() => ({
  asked: [] as Array<{ resolve: (component: unknown) => void; reject: (err: unknown) => void }>,
  loaded: null as unknown,
  reloads: 0,
}));
vi.mock('../../src/machine/agentPaneLoader.js', () => ({
  loadedAgentPane: () => loader.loaded,
  loadAgentPane: () => new Promise((resolve, reject) => { loader.asked.push({ resolve, reject }); }),
  reloadPage: () => { loader.reloads += 1; },
}));

import { DecisionsPanel } from '../../src/machine/DecisionsPanel.js';

/** The terminal's code once loaded: a stand-in that says which terminal it shows. */
function LoadedPane(props: { terminalId: string }) {
  return <div data-testid="agent-pane">{props.terminalId}</div>;
}

class NoResizeObserver {
  observe() {}
  disconnect() {}
}

beforeEach(() => {
  loader.asked.length = 0;
  loader.loaded = null;
  loader.reloads = 0;
  vi.stubGlobal('ResizeObserver', NoResizeObserver);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  // Tower's landing page, served with its key: it opens every session inline (Issue #2403).
  vi.stubGlobal('__CODEV_TOWER_KEY__', 'a'.repeat(64));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPanel() {
  render(
    <DecisionsPanel
      snapshot={{ data: decisionsReport([decisionsWorkspace('alpha', [item('main-1')], { stuck: [stuckTerminal('main', 4 * MIN)] })]), readAt: NOW, failure: null }}
      now={NOW}
      ide={{ available: true, reason: null }}
      onOpenIde={vi.fn()}
      onRuled={vi.fn()}
      onShowMachineManager={vi.fn()}
      conversationSetting={new ConversationSettingStore({ read: async () => 'off', write: async (value) => value })}
      active
      showReadProblem
    />,
  );
}

const session = () => screen.queryByRole('region', { name: 'alpha › main' });
const open = () => act(() => { fireEvent.click(screen.getByRole('button', { name: 'Open alpha › main' })); });
const close = () => act(() => { fireEvent.click(screen.getByRole('button', { name: 'Close alpha › main' })); });

describe("the terminal's code, loaded at the first Open", () => {
  it('nothing is loaded with the list; at Open a line stands in its place until it has loaded, then the terminal', async () => {
    renderPanel();
    expect(loader.asked).toHaveLength(0);
    open();
    expect(loader.asked).toHaveLength(1);
    expect(within(session()!).getByRole('status')).toHaveTextContent('Loading the terminal…');
    await act(async () => loader.asked[0].resolve(LoadedPane));
    expect(within(session()!).getByTestId('agent-pane')).toHaveTextContent('term-main');
    expect(within(session()!).queryByRole('status')).toBeNull();
  });

  it('already loaded, it is shown at once', () => {
    loader.loaded = LoadedPane;
    renderPanel();
    open();
    expect(within(session()!).getByTestId('agent-pane')).toBeInTheDocument();
    expect(loader.asked).toHaveLength(0);
  });

  it("cannot be loaded: the line says so, and that a reload loses what is typed in the list, with one button, Reload the page", async () => {
    renderPanel();
    open();
    await act(async () => loader.asked[0].reject(new TypeError('Failed to fetch dynamically imported module')));
    const line = within(session()!).getByRole('alert');
    expect(line).toHaveTextContent('The terminal could not be loaded. Reloading the page loses what is typed in this list and not yet sent.');
    expect(within(line).getAllByRole('button').map((button) => button.textContent)).toEqual(['Reload the page']);
    act(() => { fireEvent.click(within(line).getByRole('button', { name: 'Reload the page' })); });
    expect(loader.reloads).toBe(1);
    // The card's Close is still there.
    expect(screen.getByRole('button', { name: 'Close alpha › main' })).toBeVisible();
  });

  it('Close, then Open, asks again', async () => {
    renderPanel();
    open();
    await act(async () => loader.asked[0].reject(new TypeError('Failed to fetch dynamically imported module')));
    close();
    open();
    expect(loader.asked).toHaveLength(2);
    await act(async () => loader.asked[1].resolve(LoadedPane));
    expect(within(session()!).getByTestId('agent-pane')).toBeInTheDocument();
  });

  it('folded while it loads, nothing is drawn when it arrives', async () => {
    renderPanel();
    open();
    close();
    await act(async () => loader.asked[0].resolve(LoadedPane));
    expect(screen.queryByTestId('agent-pane')).toBeNull();
  });
});
