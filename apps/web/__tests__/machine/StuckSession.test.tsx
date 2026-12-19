/**
 * Spec 2294, Issue #2401: a stuck agent's session opened on the landing page's Attention tab, as the panel
 * draws it: unfolded under its card, the list around it, one at a time; on its terminal whatever is
 * remembered for that agent, through the workspace's own routes, its pictures included; the conversation
 * view one press away and the choice not remembered; what the card says as the cause clears, the session
 * ends or another replaces it, the card kept until it is folded; nothing a new read, the menu or a press
 * elsewhere does to it; and its height, a share of what is seen of the list, the grid kept through the
 * keyboard.
 *
 * The terminal and the conversation view are stand-ins that record their props. The terminal's code loads
 * at the first Open (`agentPaneLoader.ts`); the line in its place meanwhile is `StuckSession.loading.test.tsx`'s.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MachineDecisionsReport, StuckTerminal } from '@cluesmith/codev-types';
import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';

const terminal = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>>, mounts: [] as string[], unmounts: [] as string[], late: false }));
vi.mock('../../src/components/Terminal.js', async () => {
  const { useEffect } = await import('react');
  return {
    Terminal: (props: Record<string, unknown>) => {
      terminal.props.push(props);
      const path = String(props.wsPath);
      useEffect(() => {
        // `late`: the mount recorded on a later task, as when React runs the commit's effects after the
        // element is already in the page (Issue #2442).
        let timer: ReturnType<typeof setTimeout> | undefined;
        if (terminal.late) timer = setTimeout(() => terminal.mounts.push(path), 20);
        else terminal.mounts.push(path);
        return () => { clearTimeout(timer); terminal.unmounts.push(path); };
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
import { SESSION_SHARE, sessionHeight, sessionWords } from '../../src/machine/StuckSession.js';
import { buildDecisionsList } from '../../src/machine/decisionsList.js';
import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';
import { decisionsReport, decisionsWorkspace, HOUR, item, MIN, NOW, stuckManager, stuckTerminal } from './fixtures.js';

const ALPHA = '/Users/dev/alpha';
const BETA = '/Users/dev/beta';
const BASE = `./workspace/${encodeWorkspacePath(ALPHA)}/`;
const WHY = 'main is at a sign-in screen.';
const ALPHA_KEY = `stuck:${JSON.stringify([ALPHA, 'stuck.architect.main'])}`;
const BETA_KEY = `stuck:${JSON.stringify([BETA, 'stuck.architect.main'])}`;

/** Alpha's stuck terminals, beside beta's main, stuck for an hour: older, so its card stands above alpha's. */
const alpha = (stuck: StuckTerminal[], betaStuck: StuckTerminal[] = [stuckTerminal('main', HOUR, { terminalId: 'term-beta' })]) => decisionsReport([
  decisionsWorkspace('alpha', [item('main-1')], { stuck }),
  decisionsWorkspace('beta', [], { hasFile: false, open: null, stuck: betaStuck }),
]);
const before = () => alpha([stuckTerminal('main', 4 * MIN)]);

let setting: ConversationSettingStore;
let read: ReturnType<typeof vi.fn<() => Promise<'on' | 'off'>>>;

/** Whether the pointer is fine: a mouse, against a finger. */
function pointer(fine: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: fine && query === '(pointer: fine)', addEventListener: () => {}, removeEventListener: () => {} }));
}

/** The resize observers alive, to tell them a size changed (jsdom lays nothing out). */
const observers = new Set<{ callback: () => void; targets: Element[] }>();
class FakeResizeObserver {
  private readonly entry: { callback: () => void; targets: Element[] };
  constructor(callback: () => void) {
    this.entry = { callback, targets: [] };
    observers.add(this.entry);
  }
  observe(target: Element) { this.entry.targets.push(target); }
  unobserve() {}
  disconnect() { observers.delete(this.entry); }
}
const resized = () => act(() => { for (const observer of [...observers]) observer.callback(); });

beforeEach(() => {
  terminal.props.length = 0;
  terminal.mounts.length = 0;
  terminal.unmounts.length = 0;
  terminal.late = false;
  view.props.length = 0;
  observers.clear();
  pointer(true);
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
  // Tower's landing page, served with its key: it opens every session inline (Issue #2403).
  vi.stubGlobal('__CODEV_TOWER_KEY__', 'a'.repeat(64));
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  read = vi.fn(async () => 'on' as const);
  setting = new ConversationSettingStore({ read, write: async (value) => value });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function renderPanel(report: MachineDecisionsReport = before(), overrides: Partial<DecisionsPanelProps> = {}) {
  // The tab's panel, which scrolls.
  const panel = document.createElement('div');
  panel.style.overflowY = 'auto';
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
  let current = props;
  const { rerender } = render(<DecisionsPanel {...props} />, { container: panel });
  return {
    panel,
    props,
    update: (next: MachineDecisionsReport, more: Partial<DecisionsPanelProps> = {}) => {
      current = { ...current, ...more, snapshot: { data: next, readAt: NOW + 1_000, failure: null } };
      rerender(<DecisionsPanel {...current} />);
    },
  };
}

const list = () => document.querySelector<HTMLElement>('.codev-machine-decisions')!;
const session = (name = 'alpha › main') => screen.queryByRole('region', { name });
const card = (name = 'alpha › main') => screen.getByRole('article', { name });
const says = (name = 'alpha › main') => card(name).querySelector('.decisions-stuck-why')!.textContent;
const openButton = (name = 'alpha › main') => screen.getByRole('button', { name: `Open ${name}` });
const closeButton = (name = 'alpha › main') => screen.getByRole('button', { name: `Close ${name}` });
const itemOf = (key: string) => [...document.querySelectorAll<HTMLElement>('[data-row-key]')].find((element) => element.dataset.rowKey === key)!;
/**
 * Open it, and wait for the terminal's code and for that terminal's mount to be recorded. The terminal that
 * arrives with its code (the file's first Open) is drawn outside the click, and React may run its effects,
 * the stand-in's record among them, after its element is in the page (Issue #2442).
 */
const open = async (name = 'alpha › main') => {
  const mounted = terminal.mounts.length;
  act(() => { fireEvent.click(openButton(name)); });
  await waitFor(() => {
    const field = within(session(name)!).getByTestId('terminal');
    expect(terminal.mounts.slice(mounted)).toEqual([field.dataset.wsPath]);
  });
};
const close = (name = 'alpha › main') => act(() => { fireEvent.click(closeButton(name)); });
const lastTerminal = () => terminal.props.at(-1)!;

describe('opening a stuck session', () => {
  it("unfolds that agent's terminal under its card, the list around it, on its workspace's own route; Open reads Close", async () => {
    renderPanel();
    expect(openButton()).toHaveAttribute('aria-expanded', 'false');
    await open();
    // Under its own card, in its item of the list, which stays as it was.
    expect(itemOf(ALPHA_KEY)).toContainElement(session());
    expect(card().compareDocumentPosition(session()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list()).toBeVisible();
    expect(card('beta › main')).toBeVisible();
    expect(screen.getByRole('button', { name: /^(Show|Hide) alpha › main-1$/ })).toBeVisible();
    // The same button, now Close, says what it opened; no second header, no way back.
    expect(closeButton()).toHaveAttribute('aria-expanded', 'true');
    expect(closeButton()).toHaveAttribute('aria-controls', session()!.id);
    expect(screen.queryByRole('button', { name: 'Back to the list' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: 'alpha › main' })).toBeNull();
    expect(says()).toBe(WHY);
    expect(terminal.mounts).toEqual([`/workspace/${encodeWorkspacePath(ALPHA)}/ws/terminal/term-main`]);
    expect(lastTerminal()).toMatchObject({ autoFocus: true, uploadBase: BASE });
    // Issue #2395: image paste at the terminal's default, on, as on the workspace's own page.
    expect(lastTerminal()).not.toHaveProperty('allowImagePaste');
    expect(terminal.unmounts).toEqual([]);
  });

  it('is opened once its terminal is mounted, also when the mount is recorded after its element is in the page (Issue #2442)', async () => {
    terminal.late = true;
    renderPanel();
    await open();
    expect(terminal.mounts).toEqual([`/workspace/${encodeWorkspacePath(ALPHA)}/ws/terminal/term-main`]);
  });

  it.each([
    ['/', ''],
    ['/index.html', ''],
    ['/t/tower-a/', '/t/tower-a'],
  ])('from a page at %s the route keeps the page\'s prefix', async (page, prefix) => {
    window.history.replaceState(null, '', page);
    renderPanel();
    await open();
    expect(lastTerminal().wsPath).toBe(`${prefix}/workspace/${encodeWorkspacePath(ALPHA)}/ws/terminal/term-main`);
  });

  it("is on the workspace's base: under the panel's baseUrl, or where the host's workspaceBase puts it (Issue #2344), its pictures there too", async () => {
    renderPanel(before(), { baseUrl: '/t/tower-b/' });
    await open();
    expect(lastTerminal().wsPath).toBe(`/t/tower-b/workspace/${encodeWorkspacePath(ALPHA)}/ws/terminal/term-main`);
    expect(lastTerminal().uploadBase).toBe(`/t/tower-b/workspace/${encodeWorkspacePath(ALPHA)}/`);
    cleanup();
    renderPanel(before(), { workspaceBase: (path) => (path === ALPHA ? '/elsewhere/w/alpha/' : BASE) });
    await open();
    expect(lastTerminal().wsPath).toBe('/elsewhere/w/alpha/ws/terminal/term-main');
    expect(lastTerminal().uploadBase).toBe('/elsewhere/w/alpha/');
  });

  it('starts on the terminal whatever was last chosen for that agent, the conversation one press away; what is chosen here is not remembered', async () => {
    const key = `codev.conversationView.v1.tab:|${encodeWorkspacePath(ALPHA)}|architect`;
    window.localStorage.setItem(key, 'conversation');
    // What this page's own place would be remembered under, for a tab of the same id.
    window.localStorage.setItem('codev.conversationView.v1.tab:||architect', 'conversation');
    renderPanel();
    await open();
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

  it("reads the conversation setting from the host's store for the workspace, asked for once for its base (Issue #2401)", async () => {
    const alphaRead = vi.fn(async () => 'off' as const);
    const alphaStore = new ConversationSettingStore({ read: alphaRead, write: async (value) => value });
    const storeFor = vi.fn((path: string) => (path === ALPHA ? alphaStore : setting));
    const { update } = renderPanel(before(), { conversationSettingFor: storeFor });
    expect(storeFor).not.toHaveBeenCalled();
    await open();
    await waitFor(() => expect(alphaRead).toHaveBeenCalledTimes(1));
    expect(read).not.toHaveBeenCalled();
    update(before());
    update(before());
    close();
    await open();
    expect(storeFor).toHaveBeenCalledTimes(1);
    expect(storeFor).toHaveBeenCalledWith(ALPHA);
  });

  it('offers no conversation view for an agent on a harness the view does not read', async () => {
    // Spec 2410: Codex's is read now; `agy`'s is not.
    renderPanel(alpha([stuckTerminal('main', MIN, { harness: 'agy' })]));
    await open();
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Conversation view' })).toBeNull();
  });

  it('is not offered for a terminal with no running session, nor for the Machine Manager, whose Open shows its pane', () => {
    const { props } = renderPanel({ ...alpha([stuckTerminal('main', MIN, { terminalId: null })]), machineManagerStuck: stuckManager(MIN) });
    expect(screen.queryByRole('button', { name: 'Open alpha › main' })).toBeNull();
    expect(openButton('Machine Manager')).not.toHaveAttribute('aria-expanded');
    act(() => { fireEvent.click(openButton('Machine Manager')); });
    expect(props.onShowMachineManager).toHaveBeenCalledTimes(1);
    expect(terminal.mounts).toEqual([]);
    expect(document.querySelector('.codev-machine-session')).toBeNull();
  });

  it("on a touch screen the terminal does not take the focus, which would raise the keyboard over it: Close does", async () => {
    pointer(false);
    renderPanel();
    await open();
    expect(lastTerminal().autoFocus).toBe(false);
    expect(document.activeElement).toBe(closeButton());
  });

  it("brings its item's top to the top of the view", async () => {
    const scrolled: Array<{ element: Element; options: unknown }> = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element, options?: unknown) { scrolled.push({ element: this, options }); });
    renderPanel();
    await open();
    expect(scrolled).toEqual([{ element: itemOf(ALPHA_KEY), options: { block: 'start' } }]);
  });

  it('one at a time: opening another folds the first, its terminal taken down', async () => {
    renderPanel();
    await open();
    await open('beta › main');
    expect(session()).toBeNull();
    expect(terminal.unmounts).toEqual([`/workspace/${encodeWorkspacePath(ALPHA)}/ws/terminal/term-main`]);
    expect(openButton()).toHaveAttribute('aria-expanded', 'false');
    expect(lastTerminal().wsPath).toBe(`/workspace/${encodeWorkspacePath(BETA)}/ws/terminal/term-beta`);
    expect(document.querySelectorAll('.codev-machine-session')).toHaveLength(1);
  });

  it('streams no conversation while another tab is in view', async () => {
    const { update } = renderPanel();
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Conversation view' }));
    expect(await screen.findByTestId('conversation')).toHaveAttribute('data-shown', 'true');
    update(before(), { active: false });
    expect(screen.getByTestId('conversation')).toHaveAttribute('data-shown', 'false');
    // Still open, when the person comes back to the tab.
    expect(terminal.unmounts).toEqual([]);
  });
});

describe('the person folds it, nothing else does (rule 1)', () => {
  it('no longer stuck: the card stays where it is and says so, with Close and nothing else; stuck again, why', async () => {
    const { update } = renderPanel();
    await open();
    update(alpha([]));
    expect(says()).toBe('It is no longer stuck.');
    expect(card().querySelector('.decisions-stuck-why')).toHaveAttribute('role', 'status');
    expect(card().querySelector('.decisions-stuck-why')).toHaveAttribute('data-state', 'cleared');
    // The card itself too, for its border: no longer marked stuck.
    expect(card()).toHaveAttribute('data-state', 'cleared');
    expect(card()).not.toHaveTextContent('Sign in there.');
    expect(card().querySelector('time')).toBeNull();
    expect(closeButton()).toBeVisible();
    expect(within(session()!).getByTestId('terminal')).toBeInTheDocument();
    // Nothing else counts it: the group's count is the list's.
    expect(within(screen.getByRole('group', { name: 'Stuck' })).getByText('1', { selector: '.codev-machine-decisions__group-count' })).toBeInTheDocument();
    update(alpha([stuckTerminal('main', 0, { why: 'main asks permission to run npm test.' })]));
    expect(says()).toBe('main asks permission to run npm test.');
    expect(card()).not.toHaveAttribute('data-state');
    expect(card()).toHaveTextContent('Sign in there.');
    expect(terminal.mounts).toHaveLength(1);
    expect(terminal.unmounts).toEqual([]);
  });

  it('the session ends, or another takes its place: it says so, keeps the terminal and opens nothing by itself', async () => {
    const { update } = renderPanel();
    await open();
    update(alpha([stuckTerminal('main', 4 * MIN, { terminalId: 'term-next' })]));
    expect(says()).toBe('Another session has taken the place of this one. Close it to open the new one.');
    expect(card()).toHaveAttribute('data-state', 'replaced');
    update(alpha([stuckTerminal('main', 4 * MIN, { terminalId: null })]));
    expect(says()).toBe('This session has ended.');
    expect(card()).toHaveAttribute('data-state', 'ended');
    expect(closeButton()).toBeVisible();
    expect(terminal.mounts).toHaveLength(1);
    expect(terminal.unmounts).toEqual([]);
  });

  it('Tower knows the session no more: it says so, stuck or not, and the terminal keeps its last screen', async () => {
    const { update } = renderPanel();
    await open();
    act(() => { (lastTerminal().onPermanentClose as () => void)(); });
    expect(says()).toBe('This session has ended, or another has taken its place.');
    update(alpha([]));
    expect(says()).toBe('This session has ended, or another has taken its place.');
    expect(terminal.unmounts).toEqual([]);
  });

  it('opened afresh after Tower knew it no more, it says why it is stuck until its terminal is told again', async () => {
    const { update } = renderPanel();
    await open();
    act(() => { (lastTerminal().onPermanentClose as () => void)(); });
    expect(says()).toBe('This session has ended, or another has taken its place.');
    await close();
    // Still listed with the same terminal (a read not yet caught up): opened again, nothing ended yet.
    update(alpha([stuckTerminal('main', 4 * MIN)]));
    await open();
    expect(says()).toBe(stuckTerminal('main', 4 * MIN).why);
    act(() => { (lastTerminal().onPermanentClose as () => void)(); });
    expect(says()).toBe('This session has ended, or another has taken its place.');
  });

  it('a failed read keeps the words of the last good one', async () => {
    const report = before();
    const { update } = renderPanel(report);
    await open();
    update(report, { showReadProblem: false });
    expect(says()).toBe(WHY);
  });

  it('a card kept only because it is open leaves the list once folded, the focus going to the list', async () => {
    const { update } = renderPanel(alpha([stuckTerminal('main', 4 * MIN)], []));
    await open();
    update(alpha([], []));
    expect(card()).toBeVisible();
    // Nothing waits but it is still open: the list does not say nothing needs attention.
    expect(screen.queryByText('Nothing needs your attention.')).toBeNull();
    close();
    expect(screen.queryByRole('article', { name: 'alpha › main' })).toBeNull();
    expect(document.activeElement).toBe(list());
    expect(terminal.unmounts).toHaveLength(1);
  });

  it('a session replaced is said before one that is unknown to Tower', () => {
    const [row] = buildDecisionsList(alpha([stuckTerminal('main', MIN, { terminalId: 'term-next' })]), NOW).stuck.filter((r) => r.name === 'alpha › main');
    expect(sessionWords({ terminalId: 'term-main' }, row, true).state).toBe('replaced');
    expect(sessionWords({ terminalId: 'term-next' }, row, false)).toEqual({ state: 'stuck', text: row.terminal.why });
    expect(sessionWords({ terminalId: 'term-next' }, null, false).state).toBe('cleared');
  });
});

describe('a new read never disturbs it (rule 2)', () => {
  /** Every item element taken out of the Stuck list from now on (a move is one too). */
  function watchTakenOut(): Element[] {
    const taken: Element[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) taken.push(...[...record.removedNodes].filter((node): node is Element => node instanceof Element));
    });
    observer.observe(document.querySelector('.codev-machine-decisions__stuck')!, { childList: true });
    return taken;
  }
  const flushed = () => act(async () => {});

  it('items leave above it, arrive above and under it, and change: its item is never moved or drawn again, nor its terminal', async () => {
    const { update } = renderPanel();
    await open();
    const kept = itemOf(ALPHA_KEY);
    const field = within(session()!).getByTestId('terminal');
    const taken = watchTakenOut();
    // Beta, above it, leaves.
    update(alpha([stuckTerminal('main', 4 * MIN)], []));
    // An older one arrives above it, a newer under it, and one changes its words.
    update(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1')], { stuck: [stuckTerminal('main', 4 * MIN), stuckTerminal('review', MIN)] }),
      decisionsWorkspace('gamma', [], { hasFile: false, open: null, stuck: [stuckTerminal('main', 2 * HOUR, { terminalId: 'term-gamma' })] }),
    ]));
    update(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1'), item('main-2')], { stuck: [stuckTerminal('main', 4 * MIN), stuckTerminal('review', MIN, { why: 'review asks permission to run ls.' })] }),
      decisionsWorkspace('gamma', [], { hasFile: false, open: null, stuck: [stuckTerminal('main', 2 * HOUR, { terminalId: 'term-gamma' })] }),
    ]));
    await flushed();
    expect([...document.querySelectorAll<HTMLElement>('.codev-machine-decisions__stuck > li')].map((element) => element.dataset.rowKey)).toEqual([
      `stuck:${JSON.stringify(['/Users/dev/gamma', 'stuck.architect.main'])}`,
      ALPHA_KEY,
      `stuck:${JSON.stringify([ALPHA, 'stuck.architect.review'])}`,
    ]);
    expect(taken).not.toContain(kept);
    expect(itemOf(ALPHA_KEY)).toBe(kept);
    expect(within(session()!).getByTestId('terminal')).toBe(field);
    expect(terminal.mounts).toHaveLength(1);
    expect(terminal.unmounts).toEqual([]);
  });

  it('keeps the place it had when opened: stuck again since, it does not move to the end until it is folded', async () => {
    const { update } = renderPanel(alpha([stuckTerminal('main', 4 * MIN)], [stuckTerminal('main', MIN, { terminalId: 'term-beta' })]));
    await open();
    const kept = itemOf(ALPHA_KEY);
    const taken = watchTakenOut();
    // Answered and stuck again: newer than beta now.
    update(alpha([stuckTerminal('main', 0, { why: 'main asks permission to run ls.' })], [stuckTerminal('main', MIN, { terminalId: 'term-beta' })]));
    await flushed();
    const order = () => [...document.querySelectorAll<HTMLElement>('.codev-machine-decisions__stuck > li')].map((element) => element.dataset.rowKey);
    expect(order()).toEqual([ALPHA_KEY, BETA_KEY]);
    expect(taken).not.toContain(kept);
    expect(says()).toBe('main asks permission to run ls.');
    close();
    expect(order()).toEqual([BETA_KEY, ALPHA_KEY]);
  });

  it('the page holds still: what goes from above it is made up for by scrolling its container as far', async () => {
    const { panel, update } = renderPanel();
    // jsdom lays nothing out: the item starts `above` px down the panel's content, which is scrolled.
    let above = 600;
    const item = itemOf(ALPHA_KEY);
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 390, 700));
    vi.spyOn(item, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 100 + above - panel.scrollTop, 390, 500));
    await open();
    // Opened, it is brought to the top of the view.
    panel.scrollTop = 590;
    update(before());
    expect(panel.scrollTop).toBe(590);
    // Beta's card, 210 px with its gap, leaves from above it.
    above = 390;
    update(alpha([stuckTerminal('main', 4 * MIN)], []));
    expect(panel.scrollTop).toBe(380);
    expect(item.getBoundingClientRect().top).toBe(110);
    // A held draft appears above it, drawn without the panel drawing again: its size changes.
    above = 470;
    resized();
    expect(panel.scrollTop).toBe(460);
    // The person scrolls: nothing is made up for.
    panel.scrollTop = 200;
    update(alpha([stuckTerminal('main', 4 * MIN)], []));
    expect(panel.scrollTop).toBe(200);
  });

  it('a list at its end holds still too: made up for from where it was, not from where the browser left it', async () => {
    const { panel, update } = renderPanel();
    let above = 600;
    const item = itemOf(ALPHA_KEY);
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 390, 700));
    vi.spyOn(item, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 100 + above - panel.scrollTop, 390, 500));
    await open();
    panel.scrollTop = 590;
    update(before());
    // Beta's card leaves from above, and the list, shorter, is scrolled back to its new end (450) by the
    // browser before the change is seen: scrolled to 380, as far from 590 as the item moved.
    above = 390;
    panel.scrollTop = 450;
    resized();
    expect(panel.scrollTop).toBe(380);
    expect(item.getBoundingClientRect().top).toBe(110);
    // Seen first through the scroll that clamping sends: the same.
    above = 600;
    update(before());
    expect(panel.scrollTop).toBe(590);
    above = 390;
    panel.scrollTop = 450;
    act(() => { fireEvent.scroll(panel); });
    expect(panel.scrollTop).toBe(380);
    // The person's own scroll, the item unmoved, is kept, and later changes are made up for from it.
    panel.scrollTop = 300;
    act(() => { fireEvent.scroll(panel); });
    above = 470;
    resized();
    expect(panel.scrollTop).toBe(380);
  });

  it('a hidden list holds what it held: shown again, it is where it was, with nothing made up for', async () => {
    const { panel, update } = renderPanel();
    const above = 600;
    let hidden = false;
    const item = itemOf(ALPHA_KEY);
    vi.spyOn(panel, 'getBoundingClientRect').mockImplementation(() => (hidden ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 100, 390, 700)));
    vi.spyOn(item, 'getBoundingClientRect').mockImplementation(() => (hidden ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 100 + above - panel.scrollTop, 390, 500)));
    await open();
    panel.scrollTop = 590;
    update(before());
    // Its tab is hidden (display:none): every box measures 0 and the panel reads as not scrolled.
    hidden = true;
    panel.scrollTop = 0;
    resized();
    update(before());
    expect(panel.scrollTop).toBe(0);
    // Shown again, the browser gives the panel its scroll back: nothing is made up for.
    hidden = false;
    panel.scrollTop = 590;
    resized();
    expect(panel.scrollTop).toBe(590);
    expect(item.getBoundingClientRect().top).toBe(110);
  });

  it("the list's drafts and open rows are untouched by opening and folding", async () => {
    renderPanel(decisionsReport([
      decisionsWorkspace('alpha', [item('main-1'), item('main-2')], { stuck: [stuckTerminal('main', 4 * MIN)] }),
    ]));
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Show alpha › main-2' })); });
    const comment = screen.getByRole('textbox', { name: /^Your own answer/ });
    act(() => { fireEvent.change(comment, { target: { value: 'half a thou' } }); });
    await open();
    close();
    expect(screen.getByRole('textbox', { name: /^Your own answer/ })).toBe(comment);
    expect(comment).toHaveValue('half a thou');
  });
});

describe('the menu and a press elsewhere leave it open (rules 3, 4)', () => {
  it('narrowed to another workspace, its card stays shown, open, until it is folded', async () => {
    renderPanel();
    await open();
    const menu = screen.getByRole('combobox', { name: 'Workspace' });
    act(() => { fireEvent.change(menu, { target: { value: BETA } }); });
    expect(screen.queryByRole('button', { name: 'Show alpha › main-1' })).toBeNull();
    expect(card()).toBeVisible();
    expect(session()).toBeVisible();
    expect(terminal.unmounts).toEqual([]);
    close();
    expect(screen.queryByRole('article', { name: 'alpha › main' })).toBeNull();
    expect(card('beta › main')).toBeVisible();
  });

  it('a row the Overview sends the person to is shown and takes the focus; the session stays open', async () => {
    const { update } = renderPanel();
    await open();
    update(before(), { reveal: { key: BETA_KEY, seq: 1 } });
    expect(document.activeElement).toBe(card('beta › main'));
    expect(session()).toBeVisible();
    expect(terminal.unmounts).toEqual([]);
  });

  it('a notification that leads to an item gone says so at the list\'s top; the session stays open (Spec 2296)', async () => {
    const { update } = renderPanel();
    await open();
    update(before(), { notFound: 'main-9 is no longer open.' });
    expect(within(list()).getByText('main-9 is no longer open.')).toBeVisible();
    expect(session()).toBeVisible();
    expect(terminal.unmounts).toEqual([]);
  });
});

describe('folding', () => {
  it("takes the terminal down, so the page stops holding the agent's size, and puts the focus on Open; a second Open connects afresh", async () => {
    renderPanel();
    await open();
    close();
    expect(session()).toBeNull();
    expect(terminal.unmounts).toHaveLength(1);
    expect(document.activeElement).toBe(openButton());
    expect(openButton()).toHaveAttribute('aria-expanded', 'false');
    await open();
    expect(terminal.mounts).toHaveLength(2);
    expect(says()).toBe(WHY);
  });

  it('leaves the page where it is', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { panel } = renderPanel();
    await open();
    scrolled.mockClear();
    panel.scrollTop = 321;
    close();
    expect(scrolled).not.toHaveBeenCalled();
    expect(panel.scrollTop).toBe(321);
  });
});

describe('its height (rule 6)', () => {
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 0, scale: 1 });
  /**
   * What is laid out: the panel `top` px down a page `page` tall and `height` px tall, ending above the
   * keyboard when it covers `covered` px, as the page does; the visual viewport above the keyboard.
   */
  function layout(panel: HTMLElement, { page, top, height, covered = 0, scale = 1 }: { page: number; top: number; height: number; covered?: number; scale?: number }) {
    Object.assign(viewport, { offsetTop: 0, height: page - covered, scale });
    vi.stubGlobal('visualViewport', viewport);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(page);
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList);
    const shown = Math.min(height, page - covered - top);
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 390, shown));
    vi.spyOn(panel, 'clientHeight', 'get').mockReturnValue(shown);
    return viewport;
  }
  const keyboardInset = () => session()!.style.getPropertyValue('--keyboard-inset');

  it('is a share of what is seen of the list, and follows it as the keyboard comes and goes, the grid kept', async () => {
    const panel = document.createElement('div');
    layout(panel, { page: 844, top: 140, height: 704 });
    // The panel the page renders the list into, before the panel is drawn.
    panel.style.overflowY = 'auto';
    document.body.appendChild(panel);
    render(<DecisionsPanel {...{
      snapshot: { data: before(), readAt: NOW, failure: null }, now: NOW, ide: { available: true, reason: null }, onOpenIde: vi.fn(), onRuled: vi.fn(),
      onShowMachineManager: vi.fn(), conversationSetting: setting, active: true, showReadProblem: true,
    }} />, { container: panel });
    await open();
    expect(session()!.style.height).toBe(`${sessionHeight(704)}px`);
    expect(sessionHeight(704)).toBe(Math.round(704 * SESSION_SHARE));
    expect(keyboardInset()).toBe('0px');
    // The keyboard covers 300 px: the page ends above it, and so the panel.
    layout(panel, { page: 844, top: 140, height: 704, covered: 300 });
    act(() => { viewport.dispatchEvent(new Event('resize')); });
    expect(session()!.style.height).toBe(`${sessionHeight(404)}px`);
    // The grid's box stays as tall as with no keyboard: taller than the session by what the keyboard took.
    expect(keyboardInset()).toBe(`${sessionHeight(704) - sessionHeight(404)}px`);
    // Gone again.
    layout(panel, { page: 844, top: 140, height: 704 });
    resized();
    expect(session()!.style.height).toBe(`${sessionHeight(704)}px`);
    expect(keyboardInset()).toBe('0px');
  });

  it('is not laid out again for a pinch-zoom, nor while its tab is hidden', async () => {
    const panel = document.createElement('div');
    layout(panel, { page: 844, top: 140, height: 704 });
    panel.style.overflowY = 'auto';
    document.body.appendChild(panel);
    render(<DecisionsPanel {...{
      snapshot: { data: before(), readAt: NOW, failure: null }, now: NOW, ide: { available: true, reason: null }, onOpenIde: vi.fn(), onRuled: vi.fn(),
      onShowMachineManager: vi.fn(), conversationSetting: setting, active: true, showReadProblem: true,
    }} />, { container: panel });
    await open();
    // Zoomed in, the visual viewport is a part of the page: the layout viewport stands for it.
    layout(panel, { page: 844, top: 140, height: 704, scale: 2 });
    viewport.height = 300;
    act(() => { viewport.dispatchEvent(new Event('resize')); });
    expect(session()!.style.height).toBe(`${sessionHeight(704)}px`);
    // Hidden, it keeps what it had.
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([] as unknown as DOMRectList);
    vi.spyOn(panel, 'clientHeight', 'get').mockReturnValue(0);
    resized();
    expect(session()!.style.height).toBe(`${sessionHeight(704)}px`);
  });
});
