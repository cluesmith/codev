/**
 * Issue #2403: what a stuck agent's Open does, decided by the panel alone. A page Tower served with its
 * key (`window.__CODEV_TOWER_KEY__`) opens the session inline whatever the report says; any other page
 * (a host's, such as Codev Cloud's) opens it inline when the workspace's `terminalOverTunnel` is true,
 * and otherwise Open is a link, in a new tab, to the agent's tab on its workspace's page, and no socket is
 * tried. A key left in storage changes none of it. The Machine Manager's card is as before.
 *
 * The terminal is a stand-in that records its props, as in StuckSession.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MachineDecisionsReport } from '@cluesmith/codev-types';
import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';

const terminal = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }));
vi.mock('../../src/components/Terminal.js', () => ({
  Terminal: (props: Record<string, unknown>) => {
    terminal.props.push(props);
    return <div data-testid="terminal" data-ws-path={String(props.wsPath)} />;
  },
}));
vi.mock('../../src/conversation/ConversationView.js', () => ({ default: () => <div data-testid="conversation" /> }));

import { DecisionsPanel } from '../../src/machine/DecisionsPanel.js';
import type { DecisionsPanelProps } from '../../src/machine/DecisionsPanel.js';
import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';
import { decisionsReport, decisionsWorkspace, MIN, NOW, stuckManager, stuckTerminal } from './fixtures.js';

const ALPHA = '/Users/dev/alpha';
const SERVED_KEY = 'a'.repeat(64);
/** Another of the person's Towers' key, as a page on Codev Cloud's origin can hold in its storage. */
const STORED_KEY = 'b'.repeat(64);

/** Alpha's main, stuck, with or without the field; the Machine Manager stuck too. */
function report(terminalOverTunnel: boolean): MachineDecisionsReport {
  return decisionsReport(
    [decisionsWorkspace('alpha', [], { hasFile: false, open: null, stuck: [stuckTerminal('main', 4 * MIN)], ...(terminalOverTunnel && { terminalOverTunnel: true }) })],
    { machineManagerStuck: stuckManager(9 * MIN) },
  );
}

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  terminal.props.length = 0;
  vi.stubGlobal('ResizeObserver', NoResizeObserver);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.body.innerHTML = '';
});

function renderPanel(data: MachineDecisionsReport, overrides: Partial<DecisionsPanelProps> = {}) {
  const props: DecisionsPanelProps = {
    snapshot: { data, readAt: NOW, failure: null },
    now: NOW,
    ide: { available: true, reason: null },
    onOpenIde: vi.fn(),
    onRuled: vi.fn(),
    onShowMachineManager: vi.fn(),
    conversationSetting: new ConversationSettingStore({ read: async () => 'off', write: async (value) => value }),
    active: true,
    showReadProblem: true,
    ...overrides,
  };
  render(<DecisionsPanel {...props} />);
  return props;
}

const openButton = () => screen.queryByRole('button', { name: 'Open alpha › main' });
const openLink = () => screen.queryByRole('link', { name: 'Open alpha › main in a new tab' });

async function expectInline(): Promise<void> {
  expect(openLink()).toBeNull();
  fireEvent.click(openButton()!);
  await waitFor(() => expect(screen.getByTestId('terminal')).toBeInTheDocument());
  expect(screen.getByRole('button', { name: 'Close alpha › main' })).toBeInTheDocument();
}

describe('a page Tower served with its key', () => {
  beforeEach(() => vi.stubGlobal('__CODEV_TOWER_KEY__', SERVED_KEY));

  it.each([true, false])('opens the session inline, whatever the field says (terminalOverTunnel: %s)', async (field) => {
    renderPanel(report(field));
    await expectInline();
  });
});

describe('a page without a served key (a host\'s)', () => {
  it('opens the session inline when its workspace takes the terminal through the tunnel', async () => {
    renderPanel(report(true));
    await expectInline();
  });

  it("is a link, in a new tab, to the agent's tab on its workspace's page, and opens no terminal, without the field", () => {
    renderPanel(report(false));
    expect(openButton()).toBeNull();
    const link = openLink()!;
    expect(link).toHaveAttribute('href', `./workspace/${encodeWorkspacePath(ALPHA)}/?tab=architect`);
    expect(link).toHaveAttribute('target', '_blank');
    fireEvent.click(link);
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(terminal.props).toEqual([]);
  });

  it("links under the host's workspaceBase", () => {
    renderPanel(report(false), { workspaceBase: (path) => `https://cloud.example.com/towers/one/workspace/${encodeWorkspacePath(path)}/` });
    expect(openLink()).toHaveAttribute('href', `https://cloud.example.com/towers/one/workspace/${encodeWorkspacePath(ALPHA)}/?tab=architect`);
  });

  it('is not made inline by a key left in storage, nor made a link with the field', async () => {
    window.localStorage.setItem('codev-tower-key', STORED_KEY);
    renderPanel(report(false));
    expect(openButton()).toBeNull();
    expect(openLink()).not.toBeNull();
    cleanup();
    renderPanel(report(true));
    await expectInline();
  });
});

describe("the Machine Manager's card", () => {
  it.each([[true, 'with'], [false, 'without']])('shows its own pane, %s a served key', (served) => {
    if (served) vi.stubGlobal('__CODEV_TOWER_KEY__', SERVED_KEY);
    const props = renderPanel(report(false));
    fireEvent.click(screen.getByRole('button', { name: 'Open Machine Manager' }));
    expect(props.onShowMachineManager).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('link', { name: /Machine Manager/ })).toBeNull();
  });
});
