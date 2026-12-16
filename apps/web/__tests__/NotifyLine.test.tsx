/**
 * Spec 2296: the line at the foot of the Attention tab: each state's exact words, its one button by mouse
 * and keyboard and where the focus goes, and the line as the page's script mounts it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
import type { NotificationsManagerState } from '@cluesmith/codev-types';
import { NotifyLine } from '../src/pane/notifications/NotifyLine.js';
import { BROWSER_ID_KEY, type PageNotifications, type PageNotificationsState } from '../src/pane/notifications/pageNotifications.js';
import { createMachineManagerPaneApi } from '../src/pane/paneApi.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const TURN_ON = 'Turn on notifications in this browser';
const ON = 'Notifications show in this browser while this page is open in a tab.';

function store(initial: Partial<PageNotificationsState>) {
  let state: PageNotificationsState = { here: 'off', manager: null, justTurnedOn: false, busy: false, error: null, waited: [], ...initial };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: vi.fn(),
    stop: vi.fn(),
    turnOn: vi.fn(async () => {}),
    turnOff: vi.fn(async () => {}),
    towerEvent: vi.fn(),
    managerChanged: vi.fn(),
    waitedShown: vi.fn(),
    openWaited: vi.fn(),
    closeWaited: vi.fn(),
    set(next: Partial<PageNotificationsState>) {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
  } satisfies PageNotifications & { set(next: Partial<PageNotificationsState>): void };
}

function shown(initial: Partial<PageNotificationsState>) {
  const notifications = store(initial);
  const { container } = render(<NotifyLine notifications={notifications} />);
  return { notifications, container, button: () => screen.queryByRole('button') };
}

describe('Spec 2296: the line about this browser', () => {
  it.each([
    ['off', null, TURN_ON],
    ['on', ON, 'Turn off'],
    ['blocked', 'This browser blocks notifications for this page. Its site settings can allow them.', null],
    ['cannot-show', 'This browser cannot show notifications from a page. What you missed shows here when you open it.', null],
    ['not-secure', 'Browsers allow notifications only on https, or on the computer Tower runs on.', null],
  ] as const)('%s', (here, words, label) => {
    const { container, button } = shown({ here });
    expect(button()?.textContent ?? null).toBe(label);
    expect(container.textContent).toBe(`${words ?? ''}${label ?? ''}`);
    expect(screen.getByRole('region', { name: 'Notifications in this browser' })).toBeInTheDocument();
  });

  it.each([
    ['listening', ''],
    ['not-listening', 'The Machine Manager is not listening now, so it is not choosing any.'],
    ['off', 'The Machine Manager is off on this Tower, so none are sent.'],
    ['not-told', "The Machine Manager is not told of changes (attentionChanges is off in this Tower's configuration)."],
  ] as Array<[NotificationsManagerState, string]>)('on, with the Machine Manager %s', (manager, words) => {
    const { container } = shown({ here: 'on', manager });
    expect(container.textContent).toBe(`${ON}Turn off${words}`);
  });

  it('just turned on: what to do when none was seen', () => {
    const { container } = shown({ here: 'on', manager: 'listening', justTurnedOn: true });
    expect(container.textContent).toBe(`${ON}Turn offYou should have just seen one. If not, this computer's settings hide this browser's notifications.`);
  });

  it('nothing until Tower has answered; what could not be read is said, with no button that would guess', () => {
    const { notifications, container, button } = shown({ here: 'unread' });
    expect(container).toBeEmptyDOMElement();
    act(() => notifications.set({ error: 'Whether notifications are on in this browser could not be read: Tower answered 500.' }));
    expect(screen.getByRole('status')).toHaveTextContent('could not be read: Tower answered 500.');
    expect(button()).toBeNull();
  });

  it('an error is text, never markup', () => {
    const { container } = shown({ error: 'Notifications could not be turned on: <img src=x onerror=alert(1)>.' });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('<img src=x onerror=alert(1)>');
  });

  it('the one button turns them on, and then off, and keeps the focus', () => {
    const { notifications, button } = shown({ here: 'off' });
    const element = button()!;
    element.focus();
    fireEvent.click(element);
    expect(notifications.turnOn).toHaveBeenCalledTimes(1);
    act(() => notifications.set({ busy: true }));
    expect(element).toHaveAttribute('aria-disabled', 'true');
    act(() => notifications.set({ here: 'on', busy: false }));
    expect(button()).toBe(element);
    expect(document.activeElement).toBe(element);
    expect(element).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(element);
    expect(notifications.turnOff).toHaveBeenCalledTimes(1);
    expect(notifications.turnOn).toHaveBeenCalledTimes(1);
  });

  it('a press that the browser refuses takes the button away, and leaves the focus on the words', () => {
    const { notifications, button } = shown({ here: 'off' });
    button()!.focus();
    fireEvent.click(button()!);
    act(() => notifications.set({ here: 'blocked' }));
    expect(document.activeElement).toHaveTextContent('This browser blocks notifications for this page.');
  });

  it('a change with no press moves no focus', () => {
    const { notifications } = shown({ here: 'on' });
    act(() => notifications.set({ here: 'blocked' }));
    expect(document.activeElement).toBe(document.body);
  });
});

describe("Spec 2296: codevMachineManagerPane.notifications, the page's hold on it", () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const requested = vi.fn(async () => 'granted');

  beforeEach(() => {
    requests.length = 0;
    requested.mockClear();
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('Notification', Object.assign(class { close() {} }, { permission: 'granted', requestPermission: requested }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify(url.endsWith('/take') ? { notifications: [], manager: 'off' } : { ok: true, on: true }), { status: 200 });
    }));
  });

  function mounted({ tabs = false } = {}) {
    const api = createMachineManagerPaneApi();
    const element = document.createElement('div');
    const message = document.createElement('div');
    document.body.append(element, message);
    const host = { open: vi.fn(), hasTabs: () => tabs };
    const mount = () => api.notifications.mount({ line: element, message }, host);
    act(mount);
    return { api, element, message, host, mount };
  }

  it('mounts once, asks nothing of the browser, and shows its button', async () => {
    const { element, mount } = mounted();
    await waitFor(() => expect(within(element).getByRole('button', { name: TURN_ON })).toBeInTheDocument());
    expect(mount).toThrow('The notifications are already mounted');
    expect(requested).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    element.remove();
  });

  it('the press makes a random id of the kind Tower takes, and every request stays under the page with its key', async () => {
    vi.stubGlobal('__CODEV_TOWER_KEY__', 'line-test-key');
    const { element } = mounted();
    fireEvent.click(await within(element).findByRole('button', { name: TURN_ON }));
    await waitFor(() => expect(element).toHaveTextContent('The Machine Manager is off on this Tower, so none are sent.'));
    const id = window.localStorage.getItem(BROWSER_ID_KEY)!;
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(requests.map((r) => `${r.init.method} ${r.url}`)).toEqual([`PUT ./api/notifications/targets/${id}`, 'POST ./api/notifications/take']);
    for (const { init } of requests) expect(init.headers).toMatchObject({ 'codev-tower-key': 'line-test-key' });
    element.remove();
  });

  it('mounts with nothing less than it needs', () => {
    const { notifications } = createMachineManagerPaneApi();
    const line = document.createElement('div');
    const host = { open() {}, hasTabs: () => true };
    expect(() => notifications.mount(line as never, host)).toThrow('an element for their line');
    expect(() => notifications.mount({ line } as never, host)).toThrow('an element for their message');
    expect(() => notifications.mount({ line, message: line }, undefined as never)).toThrow("host lacks open");
    expect(() => notifications.mount({ line, message: line }, { open() {} } as never)).toThrow("host lacks hasTabs");
    expect(requests).toEqual([]);
  });

  it('what waited shows in the message, is told as shown, and a press on it goes to the page', async () => {
    const one = { id: 'n1', at: '2026-12-14T18:00:00.000Z', title: 'shop · main-1', text: 'Which cover?', workspace: '/w/shop', item: 'main-1' };
    const waits = [one];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      const asPage = JSON.parse(init.body as string).as === 'page';
      return new Response(JSON.stringify(asPage ? { notifications: waits.splice(0), manager: 'listening' } : { ok: true }), { status: 200 });
    }));
    const { message, element, host } = mounted({ tabs: true });
    const line = await within(message).findByRole('button', { name: 'shop · main-1 Which cover?' });
    const reports = () => requests.filter((r) => r.url === './api/notifications/n1/report').map((r) => JSON.parse(r.init.body as string).state);
    await waitFor(() => expect(reports()).toEqual(['shown']));
    fireEvent.click(line);
    expect(host.open).toHaveBeenCalledExactlyOnceWith({ to: 'item', workspace: '/w/shop', item: 'main-1' });
    await waitFor(() => expect(reports()).toEqual(['shown', 'pressed']));
    expect(message).toHaveTextContent('');
    expect(within(element).getByRole('button', { name: TURN_ON })).toBeInTheDocument();
    element.remove();
    message.remove();
  });

  it("the item the page's address names is opened once, and taken out of the address; a malformed one is only taken out", () => {
    const at = window.location.pathname;
    try {
      window.history.replaceState({ kept: 1 }, '', `?pane=tabs&workspace=${encodeWorkspacePath('/w/shop')}&item=main-1`);
      expect(mounted().host.open.mock.calls).toEqual([[{ to: 'item', workspace: '/w/shop', item: 'main-1' }]]);
      expect(window.location.search).toBe('?pane=tabs');
      expect(window.history.state).toEqual({ kept: 1 });
      expect(mounted().host.open).not.toHaveBeenCalled();
      window.history.replaceState(null, '', '?workspace=!&item=main-1');
      expect(mounted().host.open).not.toHaveBeenCalled();
      expect(window.location.search).toBe('');
    } finally {
      window.history.replaceState(null, '', at);
    }
  });

  it("takes the stream's events and the Machine Manager's state, and before mounting neither does anything", async () => {
    window.localStorage.setItem(BROWSER_ID_KEY, 'browser-0001');
    const early = createMachineManagerPaneApi();
    early.notifications.towerEvent({ type: 'notification-waiting' });
    early.notifications.managerChanged(null);
    const { api, element } = mounted();
    await waitFor(() => expect(requests).toHaveLength(1));
    act(() => api.notifications.towerEvent({ type: 'notification-waiting' }));
    await waitFor(() => expect(requests).toHaveLength(2));
    act(() => {
      api.notifications.managerChanged({ state: 'running' } as never);
      api.notifications.managerChanged(null);
    });
    await waitFor(() => expect(requests).toHaveLength(3));
    element.remove();
  });
});
