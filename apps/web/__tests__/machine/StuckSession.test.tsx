/**
 * Spec 2294, plan phase 6: a stuck agent's session opened on the landing page's Attention tab, as the
 * panel draws it: in place of the list, on its terminal whatever is remembered for that agent, through
 * the workspace's own routes; the conversation view one press away and the choice not remembered; what
 * the header says as the cause clears, the session ends or another replaces it; and going back to the
 * list as it was left, with its drafts and its scroll position, the terminal taken down.
 *
 * The terminal and the conversation view are stand-ins that record their props.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MachineDecisionsReport, StuckTerminal } from '@cluesmith/codev-types';
import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';

const terminal = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>>, mounts: [] as string[], unmounts: [] as string[] }));
vi.mock('../../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: (props: Record<string, unknown>) => {
      terminal.props.push(props);
      const path = String(props.wsPath);
      useEffect(() => {
        terminal.mounts.push(path);
        return () => { terminal.unmounts.push(path); };
      }, [path]);
      return <div data-testid="terminal" data-ws-path={path} />;
    },
  };
});
const view = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }));
vi.mock('../../src/conversation/ConversationView.js', () => ({
  default: (props: Record<string, unknown>) => {
    view.props.push(props);
    return <div data-testid="conversation" data-shown={String(props.shown)} />;
  },
}));

import { DecisionsPanel } from '../../src/machine/DecisionsPanel.js';
import type { DecisionsPanelProps } from '../../src/machine/DecisionsPanel.js';
import { sessionWords } from '../../src/machine/StuckSession.js';
import { buildDecisionsList } from '../../src/machine/decisionsList.js';
import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';
import { decisionsReport, decisionsWorkspace, HOUR, item, MIN, NOW, stuckManager, stuckTerminal } from './fixtures.js';

const ALPHA = '/Users/dev/alpha';
const BASE = `./workspace/${encodeWorkspacePath(ALPHA)}/`;
const WHY = 'main is at a sign-in screen.';

const alpha = (stuck: StuckTerminal[]) => decisionsReport([
  decisionsWorkspace('alpha', [item('main-1')], { stuck }),
  decisionsWorkspace('beta', [], { hasFile: false, open: null, stuck: [stuckTerminal('main', HOUR, { terminalId: 'term-beta' })] }),
]);
const before = () => alpha([stuckTerminal('main', 4 * MIN)]);

let setting: ConversationSettingStore;
let read: ReturnType<typeof vi.fn<() => Promise<'on' | 'off'>>>;

/** Whether the pointer is fine: a mouse, against a finger. */
function pointer(fine: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: fine && query === '(pointer: fine)', addEventListener: () => {}, removeEventListener: () => {} }));
}

beforeEach(() => {
  terminal.props.length = 0;
  terminal.mounts.length = 0;
  terminal.unmounts.length = 0;
  view.props.length = 0;
  pointer(true);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  read = vi.fn(async () => 'on' as const);
  setting = new ConversationSettingStore({ read, write: async (value) => value });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function renderPanel(report: MachineDecisionsReport = before(), overrides: Partial<DecisionsPanelProps> = {}) {
  // The tab's panel, which scrolls.
  const panel = document.createElement('div');
  document.body.appendChild(panel);
  const props: DecisionsPanelProps = {
    snapshot: { data: report, readAt: NOW, failure: null },
    now: NOW,
    ide: { available: true, reason: null },
    onOpenIde: vi.fn(),
    onRuled: vi.fn(),
    onShowMachineManager: vi.fn(),
    conversationSetting: setting,
    active: true,
    showReadProblem: true,
    ...overrides,
  };
  const { rerender } = render(<DecisionsPanel {...props} />, { container: panel });
  return {
    panel,
    props,
    update: (next: MachineDecisionsReport, more: Partial<DecisionsPanelProps> = {}) =>
      rerender(<DecisionsPanel {...props} {...more} snapshot={{ data: next, readAt: NOW + 1_000, failure: null }} />),
  };
}

const list = () => document.querySelector<HTMLElement>('.codev-machine-decisions')!;
const session = () => screen.queryByRole('region', { name: 'alpha › main' });
const says = () => within(session()!).getAllByRole('status').find((el) => el.classList.contains('codev-machine-session__why'))!.textContent;
const open = (name = 'alpha › main') => act(() => { fireEvent.click(screen.getByRole('button', { name: `Open ${name}` })); });
const back = () => act(() => { fireEvent.click(screen.getByRole('button', { name: 'Back to the list' })); });
const lastTerminal = () => terminal.props.at(-1)!;

describe('opening a stuck session', () => {
  it("shows that agent's terminal in place of the list, on its workspace's own route, under who it is and why", () => {
    renderPanel();
    open();
    expect(session()).toBeVisible();
    expect(list()).not.toBeVisible();
    expect(says()).toBe(WHY);
    expect(terminal.mounts).toEqual([`/workspace/${encodeWorkspacePath(ALPHA)}/ws/terminal/term-main`]);
    expect(lastTerminal()).toMatchObject({ autoFocus: true });
    // Issue #2395: image paste at the terminal's default, on, as on the workspace's own page.
    expect(lastTerminal()).not.toHaveProperty('allowImagePaste');
    // Nothing else was opened or taken down.
    expect(terminal.unmounts).toEqual([]);
  });

  it.each([
    ['/', ''],
    ['/index.html', ''],
    ['/t/tower-a/', '/t/tower-a'],
  ])('from a page at %s the route keeps the page\'s prefix', (page, prefix) => {
    window.history.replaceState(null, '', page);
    renderPanel();
    open();
    expect(lastTerminal().wsPath).toBe(`${prefix}/workspace/${encodeWorkspacePath(ALPHA)}/ws/terminal/term-main`);
  });

  it("is on the workspace's base: under the panel's baseUrl, or where the host's workspaceBase puts it (Issue #2344)", () => {
    renderPanel(before(), { baseUrl: '/t/tower-b/' });
    open();
    expect(lastTerminal().wsPath).toBe(`/t/tower-b/workspace/${encodeWorkspacePath(ALPHA)}/ws/terminal/term-main`);
    cleanup();
    renderPanel(before(), { workspaceBase: (path) => (path === ALPHA ? '/elsewhere/w/alpha/' : BASE) });
    open();
    expect(lastTerminal().wsPath).toBe('/elsewhere/w/alpha/ws/terminal/term-main');
  });

  it('starts on the terminal whatever was last chosen for that agent, the conversation one press away; what is chosen here is not remembered', async () => {
    const key = `codev.conversationView.v1.tab:|${encodeWorkspacePath(ALPHA)}|architect`;
    window.localStorage.setItem(key, 'conversation');
    // What this page's own place would be remembered under, for a tab of the same id.
    window.localStorage.setItem('codev.conversationView.v1.tab:||architect', 'conversation');
    renderPanel();
    open();
    const control = await screen.findByRole('button', { name: 'Conversation view' });
    expect(control).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('conversation')).toBeNull();
    const held = { ...window.localStorage };

    act(() => { fireEvent.click(control); });
    expect(await screen.findByTestId('conversation')).toHaveAttribute('data-shown', 'true');
    expect(view.props.at(-1)).toMatchObject({ terminalId: 'term-main', tabId: 'architect', pane: 'right', workspaceBase: BASE });
    act(() => { fireEvent.click(control); });
    expect(screen.getByTestId('conversation')).toHaveAttribute('data-shown', 'false');
    expect({ ...window.localStorage }).toEqual(held);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('offers no conversation view for an agent on a harness the view does not read', async () => {
    // Spec 2410: Codex's is read now; `agy`'s is not.
    renderPanel(alpha([stuckTerminal('main', MIN, { harness: 'agy' })]));
    open();
    await act(async () => {});
    expect(screen.getByTestId('terminal')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
  });

  it('is not offered for a terminal with no running session, nor for the Machine Manager, whose Open shows its pane', () => {
    const { props } = renderPanel({ ...alpha([stuckTerminal('main', MIN, { terminalId: null })]), machineManagerStuck: stuckManager(MIN) });
    expect(screen.queryByRole('button', { name: 'Open alpha › main' })).toBeNull();
    open('Machine Manager');
    expect(props.onShowMachineManager).toHaveBeenCalledTimes(1);
    expect(terminal.mounts).toEqual([]);
    expect(list()).toBeVisible();
  });

  it("on a touch screen the terminal does not take the focus, which would raise the keyboard over it: the way back does", () => {
    pointer(false);
    renderPanel();
    open();
    expect(lastTerminal().autoFocus).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back to the list' }));
  });

  it('streams no conversation while another tab is in view', async () => {
    const { update } = renderPanel();
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Conversation view' }));
    expect(await screen.findByTestId('conversation')).toHaveAttribute('data-shown', 'true');
    update(before(), { active: false });
    expect(screen.getByTestId('conversation')).toHaveAttribute('data-shown', 'false');
    // Still open, when the person comes back to the tab.
    expect(terminal.unmounts).toEqual([]);
  });
});

describe('what the header says while the session is open', () => {
  it('the cause clears: it says so, and the session stays; stuck again, why', () => {
    const { update } = renderPanel();
    open();
    update(alpha([]));
    expect(says()).toBe('It is no longer stuck.');
    expect(screen.getByTestId('terminal')).toBeInTheDocument();
    update(alpha([stuckTerminal('main', 0, { why: 'main asks permission to run npm test.' })]));
    expect(says()).toBe('main asks permission to run npm test.');
    expect(terminal.mounts).toHaveLength(1);
    expect(terminal.unmounts).toEqual([]);
  });

  it('the session ends, or another takes its place: it says so, and opens nothing by itself', () => {
    const { update } = renderPanel();
    open();
    update(alpha([stuckTerminal('main', 4 * MIN, { terminalId: 'term-next' })]));
    expect(says()).toBe('Another session has taken the place of this one. Go back to open it.');
    update(alpha([stuckTerminal('main', 4 * MIN, { terminalId: null })]));
    expect(says()).toBe('This session has ended.');
    expect(terminal.mounts).toHaveLength(1);
  });

  it('Tower knows the session no more: it says so, stuck or not', () => {
    const { update } = renderPanel();
    open();
    act(() => { (lastTerminal().onPermanentClose as () => void)(); });
    expect(says()).toBe('This session has ended, or another has taken its place.');
    update(alpha([]));
    expect(says()).toBe('This session has ended, or another has taken its place.');
    expect(terminal.unmounts).toEqual([]);
  });

  it('a failed read keeps the words of the last good one', () => {
    const report = before();
    const { update } = renderPanel(report);
    open();
    update(report, { showReadProblem: false });
    expect(says()).toBe(WHY);
  });

  it('a session replaced is said before one that is unknown to Tower', () => {
    const [row] = buildDecisionsList(alpha([stuckTerminal('main', MIN, { terminalId: 'term-next' })]), NOW).stuck.filter((r) => r.name === 'alpha › main');
    expect(sessionWords({ terminalId: 'term-main' }, row, true).state).toBe('replaced');
    expect(sessionWords({ terminalId: 'term-next' }, row, false)).toEqual({ state: 'stuck', text: row.terminal.why });
    expect(sessionWords({ terminalId: 'term-next' }, null, false).state).toBe('cleared');
  });
});

describe('going back to the list', () => {
  it('finds it as it was left: the words typed, the rows open, the scroll position, and the focus on the Open that was pressed', () => {
    const { panel } = renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1'), item('main-2')], { stuck: [stuckTerminal('main', 4 * MIN)] }),
    ]));
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Show alpha › main-2' })); });
    const comment = screen.getByRole('textbox', { name: 'Comment' });
    act(() => { fireEvent.change(comment, { target: { value: 'half a thou' } }); });
    panel.scrollTop = 480;
    open();
    // Hidden, the list has no height: the browser takes the panel to its top.
    panel.scrollTop = 0;
    back();
    expect(session()).toBeNull();
    expect(list()).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Comment' })).toBe(comment);
    expect(comment).toHaveValue('half a thou');
    expect(panel.scrollTop).toBe(480);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open alpha › main' }));
  });

  it("takes the terminal down, so the page stops holding the agent's size; a second Open connects afresh", () => {
    renderPanel();
    open();
    back();
    expect(terminal.unmounts).toHaveLength(1);
    expect(screen.queryByTestId('terminal')).toBeNull();
    open();
    expect(terminal.mounts).toHaveLength(2);
    expect(says()).toBe(WHY);
  });

  it('with its item gone meanwhile, puts the focus on the list', () => {
    const { update } = renderPanel();
    open();
    update(alpha([]));
    back();
    expect(document.activeElement).toBe(list());
  });

  it('a row the Overview sends the person to is shown, the session giving way to the list', () => {
    const { update } = renderPanel();
    open();
    update(before(), { reveal: { key: `stuck:${JSON.stringify(['/Users/dev/beta', 'stuck.architect.main'])}`, seq: 1 } });
    expect(session()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('article', { name: 'beta › main' }));
    expect(terminal.unmounts).toHaveLength(1);
  });

  it('a notification that leads to an item gone shows the list too, whose line says so (Spec 2296)', () => {
    const { update } = renderPanel();
    open();
    update(before(), { notFound: 'main-9 is no longer open.' });
    expect(session()).toBeNull();
    expect(list()).toBeVisible();
    expect(within(list()).getByText('main-9 is no longer open.')).toBeVisible();
  });

  it('two agents, one after the other: each session is its own', async () => {
    renderPanel();
    open();
    back();
    open('beta › main');
    expect(lastTerminal().wsPath).toBe(`/workspace/${encodeWorkspacePath('/Users/dev/beta')}/ws/terminal/term-beta`);
    await waitFor(() => expect(screen.getByRole('region', { name: 'beta › main' })).toBeVisible());
  });
});
