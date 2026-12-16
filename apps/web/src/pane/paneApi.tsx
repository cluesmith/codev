import { createRoot, type Root } from 'react-dom/client';
import type { MachineManagerState } from '@cluesmith/codev-types';
import { ConversationSettingStore } from '../conversation/useConversationSetting.js';
import { getAuthHeaders } from '../lib/api.js';
import type { BuildWatch } from '../lib/buildReload.js';
import { getApiBase } from '../lib/constants.js';
import { createAgeClock } from '../machine/ageClock.js';
import { createExpansionMemory } from '../machine/machineExpansion.js';
import type { ExpansionStorage } from '../machine/machineExpansion.js';
import { createMachineInputStore } from '../machine/machineInput.js';
import type { MachineViewHost, MachineViewInput } from '../machine/machineInput.js';
import { createMachineReads } from '../machine/machineReads.js';
import { MachineView } from '../machine/MachineView.js';
import type { MachineViewPanels } from '../machine/MachineView.js';
import { MachinePane } from './MachinePane.js';
import { createMachineManagerStore } from './machineManagerStore.js';
import { createManagerRequests } from './managerRequests.js';
import { createMachineShellsStore } from './machineShellsStore.js';
import { browserName } from './notifications/browserName.js';
import { readItemAddress } from './notifications/itemAddress.js';
import { NotifyLine } from './notifications/NotifyLine.js';
import { createPageNotifications, type NotificationApi, type PageNotifications, type PageNotificationsDeps } from './notifications/pageNotifications.js';
import { WaitedMessage } from './notifications/WaitedMessage.js';

/**
 * Spec 2045, Issue #2060: the Machine view, mounted by the Tower page into its Overview, Decisions and
 * Workspaces tabs' panels (`panels`), one view with one set of reads. `host` is what the view does
 * through the page; `update` hands it what the page reads (any part of `MachineViewInput`, before or
 * after mounting); `nudge` says an event arrived on the page's one stream, so the agents may have
 * changed; `unmount` takes the view down once the page has replaced it with its fallback (R19b), so
 * its reads stop.
 */
export interface CodevMachinePaneApi {
  mount(panels: MachineViewMountPanels, host: MachineViewHost): void;
  update(input: Partial<MachineViewInput>): void;
  nudge(): void;
  unmount(): void;
}

/** What the notifications do through the page. */
export type NotificationsHost = Pick<PageNotificationsDeps, 'open' | 'hasTabs'>;

/** Where the page has them drawn: their line (the foot of the Attention tab), and their own message (the page's corner). */
export interface NotificationsMountElements {
  line: HTMLElement;
  message: HTMLElement;
}

/**
 * Spec 2296: the notifications this browser shows while the page is open in it. `mount` draws their line and
 * their message into the page's elements and starts asking Tower for what waits, whether or not the line can
 * be seen; then it opens the item the page's address names, if any, and takes that out of the address.
 * Mount the Machine view first. `towerEvent` hands over an event from the page's one stream, its `connected`
 * and `notification-waiting` (any other is ignored); `managerChanged` the Machine Manager's state from each
 * status poll.
 */
export interface CodevNotificationsApi {
  mount(elements: NotificationsMountElements, host: NotificationsHost): void;
  towerEvent(payload: unknown): void;
  managerChanged(state: MachineManagerState | null): void;
}

/**
 * What the pane's script gives the page that hosts it (Spec 2041), as `window.codevMachineManagerPane`,
 * the bundle's one global: `mount` renders the Machine Manager's pane into an element, once: the Machine Manager's
 * terminal and, since Spec 2225, the machine shells', calling `onShellsPresent` with whether there is a
 * machine shell, at first and whenever that changes (the page names its phone switch's button by it);
 * `update` hands it the Machine Manager's state from the page's status poll (`/api/status`'s
 * `machineManager`), before or after mounting; `machine` is the Machine view (Spec 2045; its three tabs
 * since #2060); `notifications` is this browser's notifications (Spec 2296).
 *
 * Spec 2245: `towerEvent` hands the pane an event from the page's own stream, with whether that stream
 * came back after being down (`afterGap`): the conversation view's setting broadcast, or the stream's
 * `connected` frame, after which the pane reads the setting again, and whose build the page's build
 * watch compares with its own (Issue #2375). Any other payload is ignored; it answers nothing.
 *
 * Spec 2294: `showMachineManager` chooses the Machine Manager in the pane, where a machine shell may be
 * chosen, and puts the cursor in its terminal.
 *
 * Issue #2376: `unmount` takes the pane down where the page stops showing it; its terminal's connection and
 * the shells' reads end with it. It is not mounted again.
 */
export interface CodevMachineManagerPaneApi {
  mount(element: HTMLElement, onShellsPresent?: (present: boolean) => void): void;
  update(state: MachineManagerState | null): void;
  towerEvent(payload: unknown, afterGap: boolean): void;
  showMachineManager(): void;
  unmount(): void;
  machine: CodevMachinePaneApi;
  notifications: CodevNotificationsApi;
}

/** The page's panels for the view's three tabs. */
export interface MachineViewMountPanels extends MachineViewPanels {
  overview: HTMLElement;
}

const HOST_METHODS = ['openIde', 'startWorkspace', 'stopWorkspace', 'selectTab', 'showTabCounts', 'showMachineManager', 'showFallback'] as const;
const PANEL_NAMES = ['overview', 'decisions', 'workspaces'] as const;

function checkPanels(panels: unknown): asserts panels is MachineViewMountPanels {
  if (panels === null || typeof panels !== 'object') throw new TypeError("The Machine view needs its tabs' panels");
  const missing = PANEL_NAMES.filter((name) => !((panels as Record<string, unknown>)[name] instanceof HTMLElement));
  if (missing.length > 0) throw new TypeError(`The Machine view's panels lack ${missing.join(', ')}`);
}

function checkHost(host: unknown): asserts host is MachineViewHost {
  if (host === null || typeof host !== 'object') throw new TypeError('The Machine view needs a host object');
  const missing = HOST_METHODS.filter((name) => typeof (host as Record<string, unknown>)[name] !== 'function');
  if (missing.length > 0) throw new TypeError(`The Machine view's host lacks ${missing.join(', ')}`);
}

/** The browser's storage for remembered expansion; none when the browser refuses it (the choices then last for the page). */
function browserStorage(): ExpansionStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** `settingStore`: the bundle's one store of the conversation view's setting (Spec 2294). */
function createMachinePaneApi(settingStore: ConversationSettingStore): CodevMachinePaneApi {
  const input = createMachineInputStore();
  let root: Root | null = null;
  let nudge: (() => void) | null = null;
  // React has taken the view down after a failure nothing caught (and the page is told).
  let failed = false;
  return {
    mount(panels, host) {
      if (root !== null) throw new Error('The Machine view is already mounted');
      checkPanels(panels);
      checkHost(host);
      const reads = createMachineReads({
        fetch: (url, init) => window.fetch(url, init),
        authHeaders: getAuthHeaders,
        baseUrl: getApiBase(),
      });
      nudge = () => reads.nudge();
      root = createRoot(panels.overview, {
        // A failure no section's boundary catches unmounts the whole view (its reads stop with it).
        // React reports it here, after `mount` has returned, so the page's try/catch around `mount`,
        // `update` and `nudge` never sees it: the page is told, and shows its fallback (R19b).
        onUncaughtError: (error) => {
          console.error('The Machine view failed:', error);
          if (failed) return;
          failed = true;
          host.showFallback(error instanceof Error ? error.message : String(error));
        },
      });
      root.render(
        <MachineView
          host={host}
          input={input}
          reads={reads}
          clock={createAgeClock()}
          expansion={createExpansionMemory(browserStorage())}
          panels={{ decisions: panels.decisions, workspaces: panels.workspaces }}
          conversationSetting={settingStore}
        />,
      );
    },
    update(patch) {
      input.update(patch);
    },
    nudge() {
      // Before mounting there is nothing to read yet: the first read happens on mounting.
      nudge?.();
    },
    unmount() {
      // The view's reads stop with it (its effects' cleanup). It is not mounted again. After a
      // failure React has already taken it down, and the page may be asking from within that report.
      if (!failed) root?.unmount();
      nudge = null;
    },
  };
}

const pageVisibility = {
  visible: () => document.visibilityState === 'visible',
  subscribe(listener: () => void) {
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
};

/** 32 hex digits. `crypto.randomUUID` is missing from a page that is not secure. */
function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function createNotificationsApi(): CodevNotificationsApi {
  let notifications: PageNotifications | null = null;
  return {
    mount(elements, host) {
      if (notifications !== null) throw new Error('The notifications are already mounted');
      for (const name of ['line', 'message'] as const) {
        if (!(elements?.[name] instanceof HTMLElement)) throw new TypeError(`The notifications need an element for their ${name}`);
      }
      for (const name of ['open', 'hasTabs'] as const) {
        if (typeof host?.[name] !== 'function') throw new TypeError(`The notifications' host lacks ${name}`);
      }
      notifications = createPageNotifications({
        secure: window.isSecureContext,
        notificationApi: () => (window as { Notification?: NotificationApi }).Notification ?? null,
        name: browserName(navigator),
        userAgent: navigator.userAgent,
        storage: browserStorage(),
        newId: randomId,
        fetch: (url, init) => window.fetch(url, init),
        authHeaders: getAuthHeaders,
        baseUrl: getApiBase(),
        pagePath: new URL(getApiBase(), window.location.href).pathname,
        visibility: pageVisibility,
        hasTabs: () => host.hasTabs(),
        open: (target) => host.open(target),
      });
      createRoot(elements.line).render(<NotifyLine notifications={notifications} />);
      createRoot(elements.message).render(<WaitedMessage notifications={notifications} />);
      notifications.start();
      const address = readItemAddress(window.location.href);
      if (address === null) return;
      window.history.replaceState(window.history.state, '', address.href);
      if (address.item !== null) host.open({ to: 'item', ...address.item });
    },
    towerEvent(payload) {
      notifications?.towerEvent(payload);
    },
    managerChanged(state) {
      notifications?.managerChanged(state);
    },
  };
}

/** `buildWatch` (Issue #2375) is the page's: the pane's entry makes it, and hands it the stream's frames. */
export function createMachineManagerPaneApi(buildWatch?: BuildWatch): CodevMachineManagerPaneApi {
  const store = createMachineManagerStore();
  // The conversation view's setting on this page: the bundle's own store, read when the pane mounts, or
  // when a session is opened on the Attention tab of a page that shows no pane (Spec 2294).
  const settingStore = new ConversationSettingStore();
  const managerRequests = createManagerRequests();
  let root: Root | null = null;
  return {
    mount(element, onShellsPresent) {
      if (root !== null) throw new Error('The Machine Manager pane is already mounted');
      if (onShellsPresent !== undefined && typeof onShellsPresent !== 'function') {
        throw new TypeError("The pane's onShellsPresent must be a function");
      }
      const shellsStore = createMachineShellsStore({
        fetch: (url, init) => window.fetch(url, init),
        authHeaders: getAuthHeaders,
        baseUrl: getApiBase(),
        isVisible: pageVisibility.visible,
        onVisibilityChange: pageVisibility.subscribe,
      });
      root = createRoot(element);
      root.render(
        <MachinePane
          managerStore={store}
          settingStore={settingStore}
          shellsStore={shellsStore}
          storage={browserStorage()}
          onShellsPresent={onShellsPresent}
          managerRequests={managerRequests}
        />,
      );
    },
    update(state) {
      store.set(state);
    },
    towerEvent(payload, afterGap) {
      settingStore.onEvent(payload, { afterGap: afterGap === true });
      buildWatch?.onEvent(payload);
    },
    showMachineManager() {
      managerRequests.ask();
    },
    unmount() {
      root?.unmount();
    },
    machine: createMachinePaneApi(settingStore),
    notifications: createNotificationsApi(),
  };
}
