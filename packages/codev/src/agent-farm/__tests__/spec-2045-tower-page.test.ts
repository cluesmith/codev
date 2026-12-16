// @vitest-environment jsdom
/**
 * Spec 2045 (plan phase 8), Issue #2060: the Tower page's right pane as the Machine view. The
 * template's own functions are evaluated against its own markup (jsdom), as
 * `peer-panel-template.test.ts` and `pir-1914-ide-cloud-availability.test.ts` evaluate theirs:
 *
 * - the tabs are Overview, Decisions, Workspaces and Machine, and a tab remembered as `home` or `site`
 *   reads as Overview (R18, #2060); the Decisions and Workspaces labels carry what the view says;
 * - an `overview-changed` event refreshes the Machine view and pops no toast or notification (R15), and no
 *   event at all pops a browser notification or asks for permission to (Spec 2296);
 * - the escape hatch (R19b) on Overview when the pane's script is missing, offers no Machine view, or
 *   its mount, an update or a nudge throws; what it lists; and what Decisions and Workspaces then say;
 * - the page says "workspace" (Spec 2093 R2, the owner's ruling): the tab, the Machine tab, the hatch;
 * - what R15 removes is gone from the page, and Peers is on the Machine tab (R14).
 *
 * The browser checks of the same (the hatch with the script blocked, Machine still working) are the
 * migrated `spec-2041-two-pane` suite.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { RATE_LIMITED_FAILURE } from '@cluesmith/codev-types';

const towerHtmlPath = path.resolve(import.meta.dirname, '../../../templates/tower.html');
const html = fs.readFileSync(towerHtmlPath, 'utf-8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];

function fnSource(signature: string): string {
  const escaped = signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = script.match(new RegExp(`(async )?function ${escaped} \\{[\\s\\S]*?\\n    \\}`));
  expect(match, signature).not.toBeNull();
  return match![0];
}

/** The page's body as served, without its script. */
function loadBody(): void {
  const body = html.match(/<body>([\s\S]*)<\/body>/)![1].replace(/<script[\s\S]*?<\/script>/g, '');
  document.body.innerHTML = body;
}

interface StatusInstance {
  workspacePath: string;
  workspaceName: string;
  running: boolean;
  proxyUrl: string;
}

interface MachinePage {
  mountMachineView(): void;
  updateMachineView(patch: Record<string, unknown>): void;
  nudgeMachineView(): void;
  renderMachineHatch(): void;
  setInstances(instances: StatusInstance[] | null): void;
  mounted(): boolean;
}

/**
 * The template's Machine-view functions, with the page state they read. `paneMode` and the host's
 * functions are stand-ins: the host is checked by identity of its methods' names.
 */
/** A `const NAME = …;` declaration of the page's script, as written. */
function constSource(name: string): string {
  const match = script.match(new RegExp(`const ${name} = [^;]*;`));
  expect(match, name).not.toBeNull();
  return match![0];
}

function machinePage(mode = 'both'): MachinePage {
  const sources = [
    constSource('MACHINE_NOUN'),
    constSource('VIEW_TABS'),
    'capitalized(word)',
    'showMachineTabCounts(counts)',
    'machineTabLabelHtml(tab)',
    'reasonOf(err)',
    'mountMachineView()',
    'updateMachineView(patch)',
    'nudgeMachineView()',
    'machineViewInput()',
    'cloudForMachineView(status)',
    'showMachineHatch(reason)',
    'renderMachineHatch()',
    'machineHatchHtml(instances)',
    'machineReading()',
    'machineTabShown()',
    'escapeHtml(str)',
    'relUrl(path)',
    'machineManagerRow(state)',
    'machineManagerPageUrl()',
  ].map((source) => (source.startsWith('const ') ? source : fnSource(source)));
  return new Function('mode', `
    let machineViewMounted = false;
    let machineHatchReason = null;
    let machineHatchListHtml = null;
    let statusInstances = null;
    let machineStatus = null;
    let machineStatusAt = null;
    let machineError = null;
    let lastCloudStatus = { registered: true, state: 'connected', towerName: 'x' };
    let lastPeerWarnings = null;
    let streamConnected = true;
    let activeMachineTab = 'overview';
    let machineManagerState = null;
    const machineTabs = [];
    const paneMode = () => mode;
    const tabsShown = () => true;
    function openIde() {}
    function startWorkspace() {}
    function stopWorkspace() {}
    function showMachineTabFocused() {}
    function showMachineManager() {}
    ${sources.join('\n')}
    return {
      mountMachineView, updateMachineView, nudgeMachineView, renderMachineHatch,
      setInstances(instances) { statusInstances = instances; },
      mounted: () => machineViewMounted,
    };
  `)(mode) as MachinePage;
}

type PaneGlobal = { machine?: Record<string, unknown> } & Record<string, unknown>;

function setPane(pane: PaneGlobal | undefined): void {
  (window as unknown as { codevMachineManagerPane?: PaneGlobal }).codevMachineManagerPane = pane;
}

/** A Machine view stand-in that records what it is given. */
function machineDouble(overrides: Record<string, unknown> = {}) {
  const calls = { mount: [] as unknown[][], update: [] as unknown[], nudge: 0, unmount: 0 };
  const machine = {
    mount: (element: unknown, host: unknown) => { calls.mount.push([element, host]); },
    update: (patch: unknown) => { calls.update.push(patch); },
    nudge: () => { calls.nudge++; },
    unmount: () => { calls.unmount++; },
    ...overrides,
  };
  return { machine, calls };
}

const hatch = () => document.getElementById('machine-hatch')!;
const hatchReason = () => document.getElementById('machine-hatch-reason')!.textContent;
const view = () => document.getElementById('machine-view')!;
/** The view's three elements, one per tab: Overview's, Decisions', Workspaces'. */
const views = () => ['machine-view', 'machine-decisions-view', 'machine-workspaces-view'].map((id) => document.getElementById(id)!);
/** What the Decisions and Workspaces tabs say while the hatch is on Overview. */
const elsewhere = () => [...document.querySelectorAll<HTMLElement>('.machine-hatch-elsewhere')];

const INSTANCES: StatusInstance[] = [
  { workspacePath: '/w/alpha', workspaceName: 'alpha', running: true, proxyUrl: '/workspace/L3cvYWxwaGE/' },
  { workspacePath: '/w/beta', workspaceName: 'beta <b>', running: true, proxyUrl: '/workspace/L3cvYmV0YQ/' },
  { workspacePath: '/w/gamma', workspaceName: 'gamma', running: false, proxyUrl: '/workspace/L3cvZ2FtbWE/' },
];

beforeEach(() => {
  loadBody();
  setPane(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

interface TabsPage {
  initMachineTabs(): void;
  selectMachineTab(id: string): void;
  showMachineTabCounts(counts: Record<string, unknown>): void;
  synced: string[];
}

/** The page's tab strip, from its own MACHINE_TABS, registration and selection. */
function tabsPage(): TabsPage {
  const sources = [
    constSource('MACHINE_NOUN'),
    constSource('MACHINE_TAB_KEY'),
    'capitalized(word)',
    'rememberedMachineTab(stored)',
    'initMachineTabs()',
    'registerMachineTab(tab)',
    'machineTabLabelHtml(tab)',
    'showMachineTabCounts(counts)',
    'selectMachineTab(id)',
    'onMachineTabKeydown(event)',
    'escapeHtml(str)',
  ].map((source) => (source.startsWith('const ') ? source : fnSource(source)));
  const tabs = script.match(/const MACHINE_TABS = \[[\s\S]*?\n    \];/);
  expect(tabs, 'MACHINE_TABS').not.toBeNull();
  return new Function(`
    const synced = [];
    const showMachineViewTab = () => {};
    const hideMachineViewTab = () => {};
    const renderMachineTab = () => {};
    const showMachineTab = () => {};
    const hideMachineTab = () => {};
    const syncMachineShown = () => { synced.push(activeMachineTab); };
    const machineTabs = [];
    const renderedMachineTabs = new Set();
    let activeMachineTab = null;
    ${sources.join('\n')}
    ${tabs![0]}
    return { initMachineTabs, selectMachineTab, showMachineTabCounts, synced };
  `)() as TabsPage;
}

const tabButtons = () => [...document.querySelectorAll<HTMLButtonElement>('#machine-tabs [role="tab"]')];

describe('Issue #2060: the tabs are Overview, Decisions, Workspaces and Machine', () => {
  it('in that order, each with its panel, Overview shown by default', () => {
    tabsPage().initMachineTabs();
    expect(tabButtons().map((b) => b.textContent)).toEqual(['Overview', 'Attention', 'Workspaces', 'Machine']);
    expect(tabButtons().map((b) => b.getAttribute('aria-controls'))).toEqual([
      'machine-tab-panel-overview', 'machine-tab-panel-decisions', 'machine-tab-panel-workspaces', 'machine-tab-panel-machine',
    ]);
    expect(tabButtons()[0].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('machine-tab-panel-overview')!.hidden).toBe(false);
    for (const id of ['decisions', 'workspaces', 'machine']) expect(document.getElementById(`machine-tab-panel-${id}`)!.hidden).toBe(true);
    expect(document.getElementById('machine-tab-panel-site')).toBeNull();
    expect(document.getElementById('machine-tab-panel-home')).toBeNull();
  });

  it("a tab remembered as 'home' or 'site' from before either rename reads as Overview; others are as stored", () => {
    const remembered = new Function(`${fnSource('rememberedMachineTab(stored)')}\nreturn rememberedMachineTab;`)() as (s: string | null) => string | null;
    expect(remembered('home')).toBe('overview');
    expect(remembered('site')).toBe('overview');
    expect(remembered('machine')).toBe('machine');
    expect(remembered('workspaces')).toBe('workspaces');
    expect(remembered(null)).toBeNull();
    expect(remembered('no-such-tab')).toBe('no-such-tab');
  });

  it('tells the Machine view each change of tab', () => {
    const page = tabsPage();
    page.initMachineTabs();
    page.selectMachineTab('workspaces');
    page.selectMachineTab('machine');
    page.selectMachineTab('machine');
    expect(page.synced).toEqual(['overview', 'workspaces', 'machine']);
  });

  it('the Attention label carries the open count, what is stuck (Spec 2294) and what is being answered (Issue #2295), each alone or beside the others, and drops each; no other label carries a number', () => {
    const page = tabsPage();
    page.initMachineTabs();
    const [, decisions, workspaces] = tabButtons();
    decisions.focus();
    page.showMachineTabCounts({ decisions: '3', stuck: null, responding: null });
    expect(decisions.textContent).toBe('Attention 3');
    expect(decisions.querySelector('.machine-tab-count--stuck')).toBeNull();
    // The very same button, so a focused tab keeps its focus.
    expect(document.activeElement).toBe(decisions);
    page.showMachineTabCounts({ decisions: null, stuck: null, responding: null });
    expect(decisions.textContent).toBe('Attention');
    page.showMachineTabCounts({ decisions: '3', stuck: '2 stuck', responding: '1 responding' });
    expect(decisions.textContent).toBe('Attention 3 2 stuck 1 responding');
    expect(decisions.querySelector('.machine-tab-count--stuck')?.textContent).toBe('2 stuck');
    page.showMachineTabCounts({ decisions: null, stuck: '1 stuck', responding: null });
    expect(decisions.textContent).toBe('Attention 1 stuck');
    page.showMachineTabCounts({ decisions: '3', stuck: null, responding: '1 responding' });
    expect(decisions.textContent).toBe('Attention 3 1 responding');
    expect(decisions.querySelector('.machine-tab-count--responding')?.textContent).toBe('1 responding');
    page.showMachineTabCounts({ decisions: null, stuck: null, responding: '2 responding' });
    expect(decisions.textContent).toBe('Attention 2 responding');
    page.showMachineTabCounts({ decisions: '4', stuck: '', responding: null });
    expect(decisions.textContent).toBe('Attention 4');
    page.showMachineTabCounts({ decisions: '<b>', stuck: '<i>', responding: null });
    expect(decisions.querySelector('b, i')).toBeNull();
    expect(decisions.textContent).toBe('Attention <b> <i>');
    expect(workspaces.textContent).toBe('Workspaces');
  });
});

describe("Spec 2294: a stuck Machine Manager's Open, as the page answers it", () => {
  /** The page's `showMachineManager`, in a page that shows `mode`; `calls` in the order made. */
  function runShow(mode: 'both' | 'tabs' | 'manager', href = 'https://tower.example/t/tower-a/') {
    const calls: unknown[][] = [];
    const fakeWindow = {
      location: { href },
      open: (...args: unknown[]) => { calls.push(['open', ...args]); },
      codevMachineManagerPane: { showMachineManager: () => { calls.push(['pane']); } },
    };
    new Function('window', 'paneMode', 'showNarrowPane', `${fnSource('machineManagerPageUrl()')}\n${fnSource('showMachineManager()')}\nshowMachineManager();`)(
      fakeWindow, () => mode, (pane: string) => { calls.push(['narrow', pane]); },
    );
    return calls;
  }

  it('with ?pane=both, shows the Machine Manager\'s pane, which a narrow page hides behind its switch, then the Machine Manager in it', () => {
    expect(runShow('both')).toEqual([['narrow', 'manager'], ['pane']]);
  });

  it("with the tabs alone, the page as served, opens the Machine Manager's page in another tab, from the page's own base (Issue #2376)", () => {
    expect(runShow('tabs')).toEqual([['open', 'https://tower.example/t/tower-a/?pane=manager', '_blank', 'noopener']]);
    expect(runShow('tabs', 'https://tower.example/t/tower-a/index.html?pane=tabs&workspace=x&item=main-1#top')).toEqual([
      ['open', 'https://tower.example/t/tower-a/?pane=manager', '_blank', 'noopener'],
    ]);
  });
});

describe('Spec 2045 R15: the event stream', () => {
  /**
   * The page's `handleTowerEvent`, with its own `setStreamConnected` assigning the page's
   * `streamConnected` (from `streamConnected` before the event), and `handToPane` (Spec 2245) and
   * `handToNotifications` (Spec 2296) spies.
   */
  function runEvent(data: Record<string, unknown>, streamConnected: boolean | null = null) {
    const seen = {
      toasts: [] as string[],
      notifications: [] as string[],
      refreshes: 0,
      nudges: 0,
      connected: [] as boolean[],
      handed: [] as Array<[unknown, boolean]>,
      toNotifications: [] as Array<[string, unknown]>,
    };
    class FakeNotification {
      static permission = 'granted';
      constructor(title: string) { seen.notifications.push(title); }
      close() {}
    }
    const fakeWindow = { Notification: FakeNotification };
    const handle = new Function(
      'window', 'Notification', 'showToast', 'refresh', 'nudgeMachineView', 'updateMachineView', 'handToPane', 'handToNotifications', 'setTimeout', 'initialStreamConnected',
      `let streamConnected = initialStreamConnected;\n${fnSource('setStreamConnected(connected)')}\n${fnSource('handleTowerEvent(data)')}\nreturn handleTowerEvent;`,
    )(
      fakeWindow,
      FakeNotification,
      (message: string) => seen.toasts.push(message),
      () => { seen.refreshes++; },
      () => { seen.nudges++; },
      (patch: { streamConnected: boolean }) => seen.connected.push(patch.streamConnected),
      (payload: unknown, afterGap: boolean) => seen.handed.push([payload, afterGap]),
      (method: string, value: unknown) => seen.toNotifications.push([method, value]),
      () => 0,
      streamConnected,
    ) as (d: Record<string, unknown>) => void;
    handle(data);
    return seen;
  }

  it('overview-changed refreshes the Machine view and nothing else: no toast, no notification', () => {
    const seen = runEvent({ type: 'overview-changed', title: 'Agent state', body: 'main is idle', id: 1 });
    expect(seen.nudges).toBe(1);
    expect(seen.toasts).toEqual([]);
    expect(seen.notifications).toEqual([]);
    expect(seen.refreshes).toBe(0);
  });

  it('any other event still toasts as before, and also refreshes the Machine view; it shows no browser notification (Spec 2296)', () => {
    const seen = runEvent({ type: 'info', title: 'Builder spawned', body: 'aspir-2045', id: 2 });
    expect(seen.toasts).toEqual(['Builder spawned: aspir-2045']);
    expect(seen.notifications).toEqual([]);
    expect(seen.refreshes).toBe(1);
    expect(seen.nudges).toBe(1);
    expect(seen.toNotifications).toEqual([]);
  });

  it("Spec 2296: that a notification waits is handed to the page's notifications, and nothing else is done", () => {
    const data = { type: 'notification-waiting', title: 'The Machine Manager has a notification', body: 'reload this page', id: 4 };
    const seen = runEvent(data);
    expect(seen.toNotifications).toEqual([['towerEvent', data]]);
    expect(seen).toMatchObject({ toasts: [], notifications: [], handed: [], refreshes: 0, nudges: 0 });
  });

  it('Spec 2296: so is each connection of the stream, after which what waited meanwhile is asked for', () => {
    expect(runEvent({ type: 'connected', id: 'c1' }).toNotifications).toEqual([['towerEvent', { type: 'connected' }]]);
    expect(runEvent({ type: 'connected', id: 'c2' }, false).toNotifications).toEqual([['towerEvent', { type: 'connected' }]]);
  });

  it('Spec 2296: the page itself never touches the browser\'s notifications or asks permission for them', () => {
    expect(script).not.toMatch(/\bNotification\b(?!s)/);
    expect(script).not.toContain('requestPermission');
  });

  it("the stream's own hello marks it connected, and is not an event to show", () => {
    const seen = runEvent({ type: 'connected', id: 'c1' });
    expect(seen.connected).toEqual([true]);
    expect(seen.nudges).toBe(0);
    expect(seen.toasts).toEqual([]);
  });

  it('Spec 2245: the conversation view setting is handed to the pane once, and never toasted, notified or refreshed for', () => {
    const data = { type: 'conversation-view-setting', title: 'Conversation view', body: '{"conversationView":"on"}', id: 3 };
    const seen = runEvent(data);
    expect(seen.handed).toEqual([[data, false]]);
    expect(seen.toasts).toEqual([]);
    expect(seen.notifications).toEqual([]);
    expect(seen.refreshes).toBe(0);
    // The Machine view's nudge, as every event but the hello gets.
    expect(seen.nudges).toBe(1);
  });

  it("Spec 2245: the hello is handed to the pane, after a gap only when the stream had failed (read before it is marked connected)", () => {
    expect(runEvent({ type: 'connected', id: 'c2' }, false).handed).toEqual([[{ type: 'connected' }, true]]);
    expect(runEvent({ type: 'connected', id: 'c1' }, null).handed).toEqual([[{ type: 'connected' }, false]]);
    expect(runEvent({ type: 'connected', id: 'c3' }, true).handed).toEqual([[{ type: 'connected' }, false]]);
  });

  it("Issue #2375: the hello's build is handed to the pane, which compares it with the page's own", () => {
    expect(runEvent({ type: 'connected', id: 'c1', build: '0123456789abcdef' }, null).handed)
      .toEqual([[{ type: 'connected', build: '0123456789abcdef' }, false]]);
  });

  it('Spec 2245: no other event is handed to the pane', () => {
    expect(runEvent({ type: 'overview-changed', title: 'Agent state', body: 'main is idle', id: 1 }).handed).toEqual([]);
    expect(runEvent({ type: 'info', title: 'Builder spawned', body: 'aspir-2045', id: 2 }).handed).toEqual([]);
  });
});

describe("Spec 2245: handToPane, the page's guarded hand-off to the pane", () => {
  function handToPane(mounted: boolean, pane: unknown, viewMounted = false) {
    const errors: unknown[][] = [];
    const fakeConsole = { error: (...args: unknown[]) => errors.push(args) };
    const hand = new Function(
      'window', 'machineManagerPaneMounted', 'machineViewMounted', 'console',
      `let missedConnected = null;\n${fnSource('handToPane(data, afterGap)')}\nreturn handToPane;`,
    )({ codevMachineManagerPane: pane }, mounted, viewMounted, fakeConsole) as (data: unknown, afterGap: boolean) => void;
    return { hand, errors };
  }

  it('hands the event and whether it came after a gap to a mounted pane', () => {
    const towerEvent = vi.fn();
    const { hand, errors } = handToPane(true, { towerEvent });
    hand({ type: 'connected' }, true);
    expect(towerEvent).toHaveBeenCalledWith({ type: 'connected' }, true);
    expect(errors).toEqual([]);
  });

  it('does nothing when the pane is not mounted', () => {
    const towerEvent = vi.fn();
    handToPane(false, { towerEvent }).hand({ type: 'connected' }, false);
    expect(towerEvent).not.toHaveBeenCalled();
  });

  it('hands the event when only the Machine view is mounted, whose Attention tab can hold a session (Spec 2294)', () => {
    const towerEvent = vi.fn();
    handToPane(false, { towerEvent }, true).hand({ type: 'conversation-view-setting', value: 'off' }, false);
    expect(towerEvent).toHaveBeenCalledWith({ type: 'conversation-view-setting', value: 'off' }, false);
  });

  it('does nothing for an older pane script, with no towerEvent, or no script at all', () => {
    for (const pane of [{ mount() {}, update() {} }, undefined]) {
      const { hand, errors } = handToPane(true, pane);
      expect(() => hand({ type: 'connected' }, false)).not.toThrow();
      expect(errors).toEqual([]);
    }
  });

  it("logs a pane's throw, and lets the page's stream go on", () => {
    const { hand, errors } = handToPane(true, { towerEvent() { throw new Error('pane broke'); } });
    expect(() => hand({ type: 'connected' }, false)).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0][0]).toBe('Machine Manager pane event failed:');
    expect((errors[0][1] as Error).message).toBe('pane broke');
  });
});

describe("Issue #2376: a 'connected' frame that comes before any pane mounts is handed once, as they mount", () => {
  // The page as it loads: nothing mounted until mount() says which; the stream may answer first.
  function loadingPage(pane: unknown) {
    const run = new Function('window', 'console', `
      let machineManagerPaneMounted = false;
      let machineViewMounted = false;
      let missedConnected = null;
      ${fnSource('handToPane(data, afterGap)')}
      ${fnSource('handMissedConnected()')}
      return {
        hand: handToPane,
        mount(paneToo, viewToo) {
          machineManagerPaneMounted = paneToo;
          machineViewMounted = viewToo;
          handMissedConnected();
        },
        missed: () => missedConnected,
      };`);
    return run({ codevMachineManagerPane: pane }, { error() {} }) as {
      hand: (data: unknown, afterGap: boolean) => void;
      mount: (paneToo: boolean, viewToo: boolean) => void;
      missed: () => unknown;
    };
  }

  it('the frame before mounting reaches the pane once, as the panes mount, with whether it came after a gap', () => {
    const towerEvent = vi.fn();
    const page = loadingPage({ towerEvent });
    page.hand({ type: 'connected', build: 'aaaa' }, false);
    expect(towerEvent).not.toHaveBeenCalled();
    page.mount(true, true);
    expect(towerEvent.mock.calls).toEqual([[{ type: 'connected', build: 'aaaa' }, false]]);
    expect(page.missed()).toBeNull();
    // A later frame is handed as it comes, and nothing is handed twice.
    page.hand({ type: 'connected', build: 'bbbb' }, true);
    page.mount(true, true);
    expect(towerEvent.mock.calls).toEqual([[{ type: 'connected', build: 'aaaa' }, false], [{ type: 'connected', build: 'bbbb' }, true]]);
  });

  it('the last such frame only, and no other frame', () => {
    const towerEvent = vi.fn();
    const page = loadingPage({ towerEvent });
    page.hand({ type: 'connected', build: 'aaaa' }, false);
    page.hand({ type: 'conversation-view-setting', value: 'off' }, false);
    page.hand({ type: 'connected', build: 'bbbb' }, true);
    page.mount(false, true);
    expect(towerEvent.mock.calls).toEqual([[{ type: 'connected', build: 'bbbb' }, true]]);
  });

  it('nothing when no frame came first, and kept while nothing mounts (no script)', () => {
    const towerEvent = vi.fn();
    const page = loadingPage({ towerEvent });
    page.mount(true, false);
    expect(towerEvent).not.toHaveBeenCalled();

    const unmounted = loadingPage(undefined);
    unmounted.hand({ type: 'connected', build: 'aaaa' }, false);
    unmounted.mount(false, false);
    expect(unmounted.missed()).toEqual({ data: { type: 'connected', build: 'aaaa' }, afterGap: false });
  });
});

describe("Spec 2296: the page's hold on this browser's notifications", () => {
  const openFromNotification = vi.fn();
  function notificationsPage(pane: PaneGlobal | undefined, mode = 'both') {
    setPane(pane);
    const errors: unknown[][] = [];
    const page = new Function(
      'window', 'document', 'console', 'openFromNotification', 'paneMode',
      `let notificationsMounted = false;\n${fnSource('mountNotifications()')}\n${fnSource('handToNotifications(method, value)')}\nreturn { mountNotifications, handToNotifications };`,
    )(window, document, { error: (...args: unknown[]) => errors.push(args) }, openFromNotification, () => mode) as { mountNotifications(): void; handToNotifications(method: string, value: unknown): void };
    return { ...page, errors };
  }
  const double = () => ({ mount: vi.fn(), towerEvent: vi.fn(), managerChanged: vi.fn() });

  it('mounts their line at the foot of the Attention tab, their message at the corner, and then hands over what it is told to', () => {
    loadBody();
    const notifications = double();
    const page = notificationsPage({ notifications });
    page.handToNotifications('towerEvent', { type: 'connected' });
    expect(notifications.towerEvent).not.toHaveBeenCalled();
    page.mountNotifications();
    type Mounted = [{ line: HTMLElement; message: HTMLElement }, { open: unknown; hasTabs(): boolean }];
    const [[elements, host]] = notifications.mount.mock.calls as [Mounted];
    const panel = document.getElementById('machine-tab-panel-decisions')!;
    expect(panel.lastElementChild).toBe(elements.line);
    expect(elements.message.parentElement!.id).toBe('toast-container');
    expect(host.open).toBe(openFromNotification);
    expect(host.hasTabs()).toBe(true);
    page.handToNotifications('towerEvent', { type: 'connected' });
    expect(notifications.towerEvent).toHaveBeenCalledWith({ type: 'connected' });
    page.handToNotifications('managerChanged', null);
    expect(notifications.managerChanged).toHaveBeenCalledWith(null);
    expect(page.errors).toEqual([]);

    const alone = double();
    notificationsPage({ notifications: alone }, 'manager').mountNotifications();
    expect((alone.mount.mock.calls[0] as Mounted)[1].hasTabs()).toBe(false);
  });

  it('a script that is missing or older, or that throws, takes nothing of the page down', () => {
    loadBody();
    for (const pane of [undefined, { mount() {} }]) {
      const page = notificationsPage(pane);
      page.mountNotifications();
      page.handToNotifications('towerEvent', { type: 'connected' });
      expect(page.errors).toEqual([]);
    }
    const notifications = double();
    const page = notificationsPage({ notifications });
    page.mountNotifications();
    notifications.towerEvent.mockImplementation(() => { throw new Error('broke'); });
    page.handToNotifications('towerEvent', { type: 'connected' });
    expect(page.errors).toHaveLength(1);
    notifications.mount.mockImplementation(() => { throw new Error('broke'); });
    const other = notificationsPage({ notifications });
    other.mountNotifications();
    notifications.managerChanged.mockClear();
    other.handToNotifications('managerChanged', null);
    expect(notifications.managerChanged).not.toHaveBeenCalled();
    expect(other.errors).toHaveLength(1);
  });
});

describe('Spec 2045 R19b: the Machine view is mounted, and the hatch stands in when it cannot be', () => {
  it("mounts the view into the Overview, Decisions and Workspaces tabs' panels with a host, and hands it everything at once", () => {
    const { machine, calls } = machineDouble();
    setPane({ mount() {}, update() {}, machine });
    const page = machinePage();
    page.mountMachineView();
    expect(calls.mount).toHaveLength(1);
    const [panels, host] = calls.mount[0] as [Record<string, HTMLElement>, Record<string, unknown>];
    expect(panels).toEqual({ overview: view(), decisions: views()[1], workspaces: views()[2] });
    expect(panels.overview.closest('#machine-tab-panel-overview')).not.toBeNull();
    expect(panels.decisions.closest('#machine-tab-panel-decisions')).not.toBeNull();
    expect(panels.workspaces.closest('#machine-tab-panel-workspaces')).not.toBeNull();
    expect(Object.keys(host).sort()).toEqual(['openIde', 'selectTab', 'showFallback', 'showMachineManager', 'showTabCounts', 'startWorkspace', 'stopWorkspace']);
    expect(Object.values(host).every((fn) => typeof fn === 'function')).toBe(true);
    expect(calls.update).toEqual([{
      reading: null,
      readError: null,
      cloud: { registered: true, state: 'connected', lastFailure: null, flapping: null },
      peers: null,
      shown: true,
      tab: 'overview',
      streamConnected: true,
      // Beside the Machine Manager's own pane (?pane=both), no row for it (Issue #2376).
      machineManager: null,
    }]);
    expect(page.mounted()).toBe(true);
    expect(hatch().hidden).toBe(true);
    expect(views().every((v) => !v.hidden)).toBe(true);
    expect(elsewhere().every((e) => e.hidden)).toBe(true);
  });

  it("shows the hatch when the view reports, after mounting, that it could not be drawn (host.showFallback), and hands it nothing after", () => {
    const { machine, calls } = machineDouble();
    setPane({ mount() {}, update() {}, machine });
    const page = machinePage();
    page.mountMachineView();
    expect(hatch().hidden).toBe(true);
    const host = calls.mount[0][1] as { showFallback(reason: string): void };
    host.showFallback('test: a render failed');
    expect(hatchReason()).toBe('The Machine view could not be shown: test: a render failed');
    expect(views().every((v) => v.hidden)).toBe(true);
    // Decisions and Workspaces say why, and where the list is.
    expect(elsewhere().map((e) => [e.hidden, e.textContent])).toEqual([
      [false, 'The Machine view could not be shown: test: a render failed. Overview lists the workspaces.'],
      [false, 'The Machine view could not be shown: test: a render failed. Overview lists the workspaces.'],
    ]);
    expect(page.mounted()).toBe(false);
    // The view is taken down, so its reads stop behind the hatch.
    expect(calls.unmount).toBe(1);
    const updates = calls.update.length;
    page.updateMachineView({ shown: true });
    page.nudgeMachineView();
    expect(calls.update).toHaveLength(updates);
    expect(calls.nudge).toBe(0);
  });

  it('is mounted with ?pane=tabs too, and not with ?pane=manager, where the tabs are never shown', () => {
    const tabs = machineDouble();
    setPane({ mount() {}, update() {}, machine: tabs.machine });
    machinePage('tabs').mountMachineView();
    expect(tabs.calls.mount).toHaveLength(1);

    loadBody();
    const manager = machineDouble();
    setPane({ mount() {}, update() {}, machine: manager.machine });
    machinePage('manager').mountMachineView();
    expect(manager.calls.mount).toHaveLength(0);
    expect(hatch().hidden).toBe(true);
  });

  it.each([
    ['the pane\'s script is missing', undefined, "the pane's script did not load"],
    ['its global lacks machine (a 2041 pane)', { mount() {}, update() {} }, "the pane's script has no Machine view"],
    ['its machine lacks nudge', { mount() {}, update() {}, machine: { mount() {}, update() {} } }, "the pane's script has no Machine view"],
  ])('shows the hatch when %s', (_name, pane, reason) => {
    setPane(pane as PaneGlobal | undefined);
    const page = machinePage();
    page.mountMachineView();
    expect(hatch().hidden).toBe(false);
    expect(hatch().closest('#machine-tab-panel-overview')).not.toBeNull();
    expect(views().every((v) => v.hidden)).toBe(true);
    expect(hatchReason()).toBe(`The Machine view could not be shown: ${reason}`);
    expect(elsewhere().every((e) => !e.hidden && e.textContent === `The Machine view could not be shown: ${reason}. Overview lists the workspaces.`)).toBe(true);
    expect(page.mounted()).toBe(false);
  });

  it('shows the hatch when mount throws, with its reason (nothing mounted, so nothing to take down)', () => {
    const { machine, calls } = machineDouble({ mount: () => { throw new Error('test: mount failed'); } });
    setPane({ mount() {}, update() {}, machine });
    machinePage().mountMachineView();
    expect(hatchReason()).toBe('The Machine view could not be shown: test: mount failed');
    expect(view().hidden).toBe(true);
    expect(calls.unmount).toBe(0);
  });

  it('a view whose unmount throws too still leaves the hatch shown', () => {
    const { machine } = machineDouble({
      update: () => { throw new Error('test: update failed'); },
      unmount: () => { throw new Error('test: unmount failed'); },
    });
    setPane({ mount() {}, update() {}, machine });
    machinePage().mountMachineView();
    expect(hatchReason()).toBe('The Machine view could not be shown: test: update failed');
    expect(hatch().hidden).toBe(false);
  });

  it('shows the hatch when the first update throws, right after mounting', () => {
    const { machine } = machineDouble({ update: () => { throw new TypeError('test: update failed'); } });
    setPane({ mount() {}, update() {}, machine });
    const page = machinePage();
    page.mountMachineView();
    expect(hatchReason()).toBe('The Machine view could not be shown: test: update failed');
    expect(page.mounted()).toBe(false);
  });

  it('shows the hatch when a later update or a nudge throws, and hands the view nothing after', () => {
    let failing = false;
    const { machine, calls } = machineDouble({
      update: (patch: unknown) => {
        if (failing) throw new TypeError('test: a later update failed');
        calls.update.push(patch);
      },
    });
    setPane({ mount() {}, update() {}, machine });
    const page = machinePage();
    page.mountMachineView();
    page.updateMachineView({ shown: false });
    page.nudgeMachineView();
    expect(calls.update).toHaveLength(2);
    expect(calls.nudge).toBe(1);

    failing = true;
    page.updateMachineView({ shown: true });
    expect(hatchReason()).toBe('The Machine view could not be shown: test: a later update failed');
    // Taken down once, so its reads stop behind the hatch.
    expect(calls.unmount).toBe(1);
    page.nudgeMachineView();
    expect(calls.nudge).toBe(1);

    loadBody();
    const nudging = machineDouble({ nudge: () => { throw new Error('test: nudge failed'); } });
    setPane({ mount() {}, update() {}, machine: nudging.machine });
    const other = machinePage();
    other.mountMachineView();
    other.nudgeMachineView();
    expect(hatchReason()).toBe('The Machine view could not be shown: test: nudge failed');
  });

  it("a thrown value that is not an Error still gives a reason", () => {
    const { machine } = machineDouble({ mount: () => { throw 'a bare string'; } });
    setPane({ mount() {}, update() {}, machine });
    machinePage().mountMachineView();
    expect(hatchReason()).toBe('The Machine view could not be shown: a bare string');
  });
});

describe("Spec 2045 R19b: the Machine Manager pane's failure does not stop the Machine view", () => {
  it("a Machine Manager pane whose first update throws is shown missing, and the Machine view still mounts", () => {
    const sources = ['mountMachineManagerPane()', 'nameManagerPaneSwitch(shellsPresent)', 'updateMachineManagerPane(state)'].map(fnSource);
    const missing: Array<string | null> = [];
    const page = new Function('showMachineManagerPaneMissing', `
      let machineManagerPaneMounted = false;
      let machineManagerState = null;
      const paneMode = () => 'both';
      ${sources.join('\n')}
      return { mountMachineManagerPane, mounted: () => machineManagerPaneMounted };
    `)((reason: string | null) => missing.push(reason)) as { mountMachineManagerPane(): void; mounted(): boolean };
    const { machine, calls } = machineDouble();
    setPane({ mount() {}, update() { throw new Error('test: pane update failed'); }, machine });

    expect(() => page.mountMachineManagerPane()).not.toThrow();
    expect(missing).toEqual(['test: pane update failed']);
    expect(page.mounted()).toBe(false);
    // The page mounts the Machine view after the pane (mountPanes): it is reached, and mounts.
    machinePage().mountMachineView();
    expect(calls.mount).toHaveLength(1);
    expect(hatch().hidden).toBe(true);
  });
});

describe('Spec 2045 R19b: what the hatch lists', () => {
  function hatchWith(instances: StatusInstance[] | null): HTMLElement {
    setPane(undefined);
    const page = machinePage();
    page.setInstances(instances);
    page.mountMachineView();
    return document.getElementById('machine-hatch-list')!;
  }

  it('says it is reading before the status poll has answered', () => {
    expect(hatchWith(null).textContent).toContain('Reading the workspaces…');
  });

  it('heads its lists with the page\'s noun: Running workspaces, Stopped workspaces', () => {
    const headings = [...hatchWith(INSTANCES).querySelectorAll('h2')].map((h) => h.textContent);
    expect(headings).toEqual(['Running workspaces', 'Stopped workspaces']);
  });

  it('the running workspaces, each a link to its dashboard in another tab with no opener', () => {
    const list = hatchWith(INSTANCES);
    const links = [...list.querySelectorAll('a')];
    expect(links.map((a) => a.textContent)).toEqual(['alpha', 'beta <b>']);
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['./workspace/L3cvYWxwaGE/', './workspace/L3cvYmV0YQ/']);
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener');
    }
    expect(links[0].getAttribute('title')).toBe('/w/alpha');
    // Escaped, never markup.
    expect(list.querySelector('b')).toBeNull();
  });

  it('the stopped ones each with one Start, through launchPath with the path in a data attribute', () => {
    const list = hatchWith(INSTANCES);
    const buttons = [...list.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Start']);
    expect(buttons[0].getAttribute('aria-label')).toBe('Start gamma');
    expect(buttons[0].dataset.workspacePath).toBe('/w/gamma');
    expect(buttons[0].getAttribute('onclick')).toBe('launchPath(this.dataset.workspacePath)');
  });

  it('no tree, no decisions, no icons: links and Start buttons only', () => {
    const list = hatchWith(INSTANCES);
    expect(list.querySelector('[role="treegrid"], [role="tree"], svg, img')).toBeNull();
    expect(list.textContent).not.toMatch(/Decisions/);
    expect([...list.querySelectorAll('a, button')]).toHaveLength(3);
  });

  it('says when no workspace is running', () => {
    const list = hatchWith([INSTANCES[2]]);
    expect(list.textContent).toContain('No workspace is running.');
    expect(list.querySelectorAll('button')).toHaveLength(1);
  });

  it('follows the status poll while it is shown', () => {
    setPane(undefined);
    const page = machinePage();
    page.mountMachineView();
    page.setInstances([INSTANCES[0]]);
    page.renderMachineHatch();
    expect([...document.querySelectorAll('#machine-hatch-list a')].map((a) => a.textContent)).toEqual(['alpha']);
  });

  it('leaves its list, and the keyboard focus in it, alone when a poll changes nothing', () => {
    setPane(undefined);
    const page = machinePage();
    page.setInstances(INSTANCES);
    page.mountMachineView();
    const link = document.querySelector<HTMLAnchorElement>('#machine-hatch-list a')!;
    link.focus();
    expect(document.activeElement).toBe(link);

    // The same answer again, as a fresh array: the very same elements, focus kept.
    page.setInstances(INSTANCES.map((i) => ({ ...i })));
    page.renderMachineHatch();
    expect(document.querySelector('#machine-hatch-list a')).toBe(link);
    expect(document.activeElement).toBe(link);

    // A change re-renders it.
    page.setInstances([INSTANCES[1], INSTANCES[2]]);
    page.renderMachineHatch();
    expect([...document.querySelectorAll('#machine-hatch-list a')].map((a) => a.textContent)).toEqual(['beta <b>']);
  });
});

describe('Spec 2045 R14, R15: what the page no longer has, and where Peers went', () => {
  it("Peers is on the Machine tab, below its figures, and on none of the Machine view's tabs", () => {
    const peers = document.getElementById('peers-container')!;
    expect(peers.closest('#machine-tab-panel-machine')).not.toBeNull();
    expect(peers.closest('#machine-tab-panel-overview, #machine-tab-panel-decisions, #machine-tab-panel-workspaces')).toBeNull();
    expect(peers.previousElementSibling?.id).toBe('machine-content');
  });

  it('has no Stop, Restart, New Shell, copy path or Launch control in its own markup or script; Stop and Add are the view\'s (Issue #2061)', () => {
    const buttons = [...document.querySelectorAll('button')].map((b) => b.textContent?.trim());
    for (const label of ['Stop', 'Restart', 'Launch', '+ Create']) expect(buttons).not.toContain(label);
    expect(document.getElementById('project-path')).toBeNull();
    expect(document.querySelector('.launch-section, .instance, .recent-item, .copy-btn, .new-shell-row')).toBeNull();
    for (const gone of ['stopInstance', 'restartInstance', 'launchInstance', 'createShell', 'copyPath', 'renderInstance', 'renderRecentItem', 'renderMachineSummary', './api/browse', 'api/restart', 'api/tabs/shell']) {
      expect(script, gone).not.toContain(gone);
    }
    // The page posts a stop only from the host function the view's Stop calls after its confirmation.
    expect(script.split("'./api/stop'")).toHaveLength(2);
    expect(fnSource('stopWorkspace(workspacePath)')).toContain("postWorkspace('./api/stop', workspacePath)");
  });

  it('keeps what the view and the hatch start workspaces and open the IDE with', () => {
    for (const kept of ['startWorkspace(workspacePath)', 'launchPath(workspacePath)', 'openIde(workspacePath)', 'ideTargetUrl(workspacePath)', 'ideFolderUriPath(workspacePath)']) {
      expect(fnSource(kept)).toBeTruthy();
    }
  });

  describe("Issue #2061: the host's launch and stop", () => {
    type Answer = { status: number; body: string };
    /** The page's three functions over a stand-in `authFetch` answering `answer`; the posts it saw. */
    function workspaceRoutes(answer: Answer) {
      const posts: Array<{ url: string; body: unknown }> = [];
      const refreshes: number[] = [];
      const fns = new Function('authFetch', 'setTimeout', 'refresh', `
        ${fnSource('postWorkspace(route, workspacePath)')}
        ${fnSource('startWorkspace(workspacePath)')}
        ${fnSource('stopWorkspace(workspacePath)')}
        return { startWorkspace, stopWorkspace };
      `)(
        async (url: string, init: { body: string }) => {
          posts.push({ url, body: JSON.parse(init.body) });
          return new Response(answer.body, { status: answer.status });
        },
        (fn: () => void, ms: number) => { refreshes.push(ms); },
        () => {},
      ) as { startWorkspace(path: string): Promise<unknown>; stopWorkspace(path: string): Promise<void> };
      return { ...fns, posts, refreshes };
    }

    it("stop posts the path to ./api/stop and resolves on Tower's success, refreshing the page's status", async () => {
      const page = workspaceRoutes({ status: 200, body: JSON.stringify({ success: true, stopped: [101] }) });
      await expect(page.stopWorkspace('/w/alpha')).resolves.toBeUndefined();
      expect(page.posts).toEqual([{ url: './api/stop', body: { workspacePath: '/w/alpha' } }]);
      expect(page.refreshes).toEqual([2000]);
    });

    it("rejects with Tower's reason, or its status for an answer that is not the route's JSON", async () => {
      await expect(workspaceRoutes({ status: 200, body: JSON.stringify({ success: false, error: 'Tower is still starting up.' }) }).stopWorkspace('/w/a'))
        .rejects.toThrow('Tower is still starting up.');
      await expect(workspaceRoutes({ status: 502, body: '<html>Bad gateway</html>' }).stopWorkspace('/w/a')).rejects.toThrow('Tower answered 502');
      const refused = workspaceRoutes({ status: 400, body: JSON.stringify({ success: false, error: 'Path does not exist: /nowhere' }) });
      await expect(refused.startWorkspace('/nowhere')).rejects.toThrow('Path does not exist: /nowhere');
      expect(refused.refreshes).toEqual([]);
    });

    it("launch resolves with Tower's answer, which names the workspace by its key", async () => {
      const answer = { success: true, adopted: true, workspacePath: '/Volumes/work/fresh' };
      const page = workspaceRoutes({ status: 200, body: JSON.stringify(answer) });
      await expect(page.startWorkspace('/work/fresh')).resolves.toEqual(answer);
      expect(page.posts).toEqual([{ url: './api/launch', body: { workspacePath: '/work/fresh' } }]);
    });
  });
});

describe("Spec 2093 R2: the page says \"workspace\" (the owner's ruling)", () => {
  /** The Machine tab drawn from `machine`, with the page's own functions. */
  function machineTab(machine: Record<string, unknown>): HTMLElement {
    const sources = [constSource('MACHINE_NOUN'), 'capitalized(word)', 'renderMachineTab()', 'unavailableHtml(reason)', 'formatBytes(bytes)', 'escapeHtml(str)']
      .map((source) => (source.startsWith('const ') ? source : fnSource(source)));
    new Function('machineStatus', `
      const machineStatusAt = new Date();
      const machineError = null;
      const MACHINE_REFRESH_MS = 10000;
      ${sources.join('\n')}
      renderMachineTab();
    `)(machine);
    return document.getElementById('machine-content')!;
  }

  const MACHINE = {
    load: { one: 1, five: 1, fifteen: 1 },
    loadReason: null,
    cpus: 8,
    memory: { total: 1024, available: 512, availableBasis: 'the OS', availableReason: null, free: 256, fleetRss: 128, reason: null, byWorkspace: [] },
    volumes: [],
    harnesses: [],
    codevVersion: '3.3.8',
  };

  it("the Machine tab's section heads Workspaces, its column Workspace, and its empty line says workspaces", () => {
    const content = machineTab({ ...MACHINE, workspaces: [{ path: '/w/alpha', name: 'alpha', running: true, agents: [], repository: null, repositoryReason: 'none' }] });
    const section = content.querySelector('section[aria-labelledby="machine-workspaces-heading"]')!;
    expect(section.querySelector('h2')!.textContent).toBe('Workspaces');
    expect(section.querySelector('th')!.textContent).toBe('Workspace');
    expect(machineTab({ ...MACHINE, workspaces: [] }).textContent).toContain('Tower knows no workspaces.');
  });

  it("each Machine tab cell names its column, so a phone's narrow layout can stack a row's cells under their names", () => {
    const content = machineTab({
      ...MACHINE,
      volumes: [
        { path: '/', free: 1, total: 2, reason: null, agentFarm: true, workspaces: [] },
        { path: '/Volumes/x', free: null, total: null, reason: 'statfs failed', agentFarm: false, workspaces: [] },
      ],
      workspaces: [{ path: '/w/alpha', name: 'alpha', running: true, agents: [], repository: null, repositoryReason: 'none' }],
      harnesses: [{ name: 'claude', installed: true, signedIn: true, plan: null, reason: null, checkedAt: null, error: null }],
    });
    const tables = [...content.querySelectorAll('table.machine-table')];
    expect(tables).toHaveLength(3);
    for (const table of tables) {
      const headings = [...table.querySelectorAll('th')].map((th) => th.textContent);
      for (const row of table.querySelectorAll('tbody tr')) {
        const labels = [...row.querySelectorAll('td')].map((td) => td.getAttribute('data-label'));
        expect(labels.every((label) => label !== null && label !== '')).toBe(true);
        if (labels.length === headings.length) expect(labels.map((l, i) => headings[i]!.startsWith(l!))).toEqual(labels.map(() => true));
      }
    }
    expect([...tables[0].querySelectorAll('tbody tr')[1].querySelectorAll('td')].map((td) => td.getAttribute('data-label'))).toEqual(['Volume', 'Free and size', 'Holds']);
    expect(tables[1].querySelector('td')!.getAttribute('data-label')).toBe('Workspace');
  });

  it("the hatch's Start says a workspace is launching", async () => {
    const toasts: string[] = [];
    const launchPath = new Function('startWorkspace', 'showToast', `
      ${constSource('MACHINE_NOUN')}
      ${fnSource('capitalized(word)')}
      ${fnSource('launchPath(workspacePath)')}
      return launchPath;
    `)(async () => ({ adopted: false }), (message: string) => toasts.push(message)) as (path: string) => Promise<void>;
    await launchPath('/w/gamma');
    expect(toasts).toEqual(['Workspace launching...']);
  });
});

describe('Issue #2193: the machine line hears why the cloud is down', () => {
  const cloudForMachineView = new Function(`${fnSource('cloudForMachineView(status)')}; return cloudForMachineView;`)() as
    (status: Record<string, unknown> | null) => Record<string, unknown> | null;

  it('hands the line the last failure and any flap beside registered and state, and not the long notice', () => {
    const flapping = { closes: 3, since: '2026-12-10T10:00:00.000Z' };
    expect(cloudForMachineView({
      registered: true, state: 'disconnected', lastFailure: RATE_LIMITED_FAILURE, flapping,
      notice: 'The service is refusing this Tower\'s sign-ins for now (rate limited); …', towerName: 'scratch',
    })).toEqual({ registered: true, state: 'disconnected', lastFailure: RATE_LIMITED_FAILURE, flapping });
  });

  it('hands null for both from a Tower that predates them, and nothing for no status', () => {
    expect(cloudForMachineView({ registered: true, state: 'disconnected' }))
      .toEqual({ registered: true, state: 'disconnected', lastFailure: null, flapping: null });
    expect(cloudForMachineView(null)).toBeNull();
  });
});

describe('Issue #2376: the tabs alone are the page, and the Machine Manager is the first row of Workspaces', () => {
  function paneModeAt(search: string): string {
    return new Function('window', `${constSource('PANE_MODES')}\n${fnSource('paneMode()')}\nreturn paneMode();`)({ location: { search } }) as string;
  }

  it('the page shows the tabs alone, as served and with no ?pane= or ?pane=tabs; ?pane=manager and ?pane=both stay', () => {
    expect(document.getElementById('machine-frame')!.dataset.pane).toBe('tabs');
    expect(paneModeAt('')).toBe('tabs');
    expect(paneModeAt('?pane=tabs')).toBe('tabs');
    expect(paneModeAt('?pane=left')).toBe('tabs');
    expect(paneModeAt('?x=1&pane=manager')).toBe('manager');
    expect(paneModeAt('?pane=both')).toBe('both');
  });

  it("the divider and the phone's switch show only with ?pane=both; the tabs alone hide the Machine Manager's column", () => {
    const style = html.match(/<style>([\s\S]*?)<\/style>/)![1];
    const rules = [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
    const shown = (part: string) => rules.filter((r) => r.selector.includes(part) && /display:\s*(flex|block)/.test(r.body)).map((r) => r.selector);
    expect(shown('.pane-switch')).toEqual(['.machine-frame[data-pane="both"] .pane-switch']);
    const hidden = rules.filter((r) => /display:\s*none/.test(r.body)).flatMap((r) => r.selector.split(/,\s*/));
    expect(hidden).toEqual(expect.arrayContaining([
      '.machine-frame[data-pane="tabs"] .machine-manager-column',
      '.machine-frame[data-pane="tabs"] .pane-divider',
      '.machine-frame[data-pane="manager"] .pane-divider',
    ]));
  });

  function rowAt(mode: string, href: string, state: unknown) {
    return new Function('window', 'paneMode', `${fnSource('machineManagerPageUrl()')}\n${fnSource('machineManagerRow(state)')}\nreturn machineManagerRow;`)(
      { location: { href } }, () => mode,
    )(state);
  }

  it("the row: the Machine Manager's state and its page, from the page's own base, so under Codev Cloud's prefix too", () => {
    const state = { state: 'running' };
    expect(rowAt('tabs', 'https://cloud.example/t/tower-a/', state)).toEqual({ state, href: 'https://cloud.example/t/tower-a/?pane=manager' });
    expect(rowAt('tabs', 'http://localhost:4100/index.html?pane=tabs#x', null)).toEqual({ state: null, href: 'http://localhost:4100/?pane=manager' });
  });

  it("no row with ?pane=both, where the Machine Manager's pane is beside the tabs", () => {
    expect(rowAt('both', 'https://cloud.example/t/tower-a/?pane=both', { state: 'running' })).toBeNull();
  });

  it('the view is handed the row as it mounts, with the state the page last read', () => {
    const { machine, calls } = machineDouble();
    setPane({ mount() {}, update() {}, machine });
    machinePage('tabs').mountMachineView();
    expect((calls.update[0] as { machineManager: unknown }).machineManager).toEqual({
      state: null,
      href: new URL('./?pane=manager', window.location.href).href,
    });
  });

  it("each status poll hands the view the row with the Machine Manager's state, then the pane and the notifications", async () => {
    const calls: unknown[][] = [];
    const failed = { state: 'failed', reason: 'gone' };
    const refresh = new Function('window', 'paneMode', 'record', `
      let ideViaTunnel = false;
      let statusInstances = null;
      const authFetch = async () => ({ ok: true, json: async () => ({ instances: [], machineManager: ${JSON.stringify(failed)} }) });
      const fetchCloudStatus = async () => null;
      const renderMachineHatch = () => {};
      const renderCloudStatus = () => {};
      const cloudForMachineView = () => null;
      const updateMachineView = (patch) => record(['view', patch]);
      const updateMachineManagerPane = (state) => record(['pane', state]);
      const handToNotifications = (method, value) => record(['notifications', method, value]);
      const showToast = (message) => record(['toast', message]);
      ${fnSource('machineManagerPageUrl()')}
      ${fnSource('machineManagerRow(state)')}
      ${fnSource('refresh()')}
      return refresh;
    `)({ location: { href: 'https://cloud.example/t/tower-a/' } }, () => 'tabs', (call: unknown[]) => calls.push(call)) as () => Promise<void>;
    await refresh();
    expect(calls).toEqual([
      ['view', { cloud: null, machineManager: { state: failed, href: 'https://cloud.example/t/tower-a/?pane=manager' } }],
      ['pane', failed],
      ['notifications', 'managerChanged', failed],
    ]);
  });

  describe("a press that turns the Machine Manager's page into the tabs takes its pane down", () => {
    function showTabsAt(search: string, mounted: boolean, unmount: () => void) {
      const calls: string[] = [];
      const errors: unknown[][] = [];
      const frame = { dataset: { pane: search.includes('pane=manager') ? 'manager' : 'tabs' } };
      const win = {
        location: { href: `https://tower.example/t/tower-a/${search}`, search },
        history: {
          state: null,
          replaceState(_state: unknown, _title: string, url: URL) {
            win.location.href = url.href;
            win.location.search = url.search;
          },
        },
        codevMachineManagerPane: { unmount: () => { calls.push('unmount'); unmount(); } },
      };
      const run = new Function(
        'window', 'document', 'console', 'mountMachineView', 'startMachinePolling', 'showNarrowPane', 'mounted',
        `let machineManagerPaneMounted = mounted;
        ${constSource('PANE_MODES')}
        ${fnSource('paneMode()')}
        ${fnSource('unmountMachineManagerPane()')}
        ${fnSource('showTabsPane()')}
        showTabsPane();
        return machineManagerPaneMounted;`,
      );
      const stillMounted = run(
        win, { getElementById: () => frame }, { error: (...args: unknown[]) => errors.push(args) },
        () => calls.push('view'), () => calls.push('polling'), (which: string) => calls.push(`narrow:${which}`), mounted,
      ) as boolean;
      return { calls, errors, stillMounted, pane: frame.dataset.pane, href: win.location.href };
    }

    it('on ?pane=manager: the pane is unmounted before the tabs are drawn, and the address loses pane=', () => {
      const { calls, errors, stillMounted, pane, href } = showTabsAt('?pane=manager&x=1', true, () => {});
      expect(calls).toEqual(['unmount', 'view', 'polling', 'narrow:tabs']);
      expect(stillMounted).toBe(false);
      expect(pane).toBe('tabs');
      expect(href).toBe('https://tower.example/t/tower-a/?x=1');
      expect(errors).toEqual([]);
    });

    it('on the tabs alone or ?pane=both nothing is unmounted; a pane never mounted is not asked to', () => {
      expect(showTabsAt('', false, () => {}).calls).toEqual(['narrow:tabs']);
      expect(showTabsAt('?pane=both', true, () => {}).calls).toEqual(['narrow:tabs']);
      expect(showTabsAt('?pane=manager', false, () => {}).calls).toEqual(['view', 'polling', 'narrow:tabs']);
    });

    it("a pane whose unmount throws is logged, and the tabs are drawn all the same", () => {
      const { calls, errors, stillMounted } = showTabsAt('?pane=manager', true, () => { throw new Error('pane broke'); });
      expect(calls).toEqual(['unmount', 'view', 'polling', 'narrow:tabs']);
      expect(stillMounted).toBe(false);
      expect(errors).toHaveLength(1);
      expect(errors[0][0]).toBe('Machine Manager pane unmount failed:');
    });
  });
});
