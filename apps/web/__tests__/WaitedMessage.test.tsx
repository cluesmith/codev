/**
 * Spec 2296: the page's own message with what waited: the latest three and how many more, what a press and a
 * close do, the keyboard, and that an item's words are text.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TakenNotification } from '@cluesmith/codev-types';
import { WaitedMessage } from '../src/pane/notifications/WaitedMessage.js';
import type { PageNotifications, PageNotificationsState, WaitedNotification } from '../src/pane/notifications/pageNotifications.js';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

function waited(id: string, fields: Partial<TakenNotification> = {}): WaitedNotification {
  return { ids: [id], notification: { id, at: '2026-12-14T18:00:00.000Z', title: `shop · ${id}`, text: `Words of ${id}`, workspace: '/w/shop', item: id, ...fields } };
}

function shown(...initial: WaitedNotification[]) {
  let state: PageNotificationsState = { here: 'off', manager: null, justTurnedOn: false, busy: false, error: null, waited: initial };
  const listeners = new Set<() => void>();
  const set = (next: readonly WaitedNotification[]) => {
    state = { ...state, waited: next };
    for (const listener of listeners) listener();
  };
  const notifications = {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    waitedShown: vi.fn(),
    openWaited: vi.fn((one: WaitedNotification) => set(state.waited.filter((other) => other !== one))),
    closeWaited: vi.fn(() => set([])),
  };
  const { container } = render(<WaitedMessage notifications={notifications as unknown as PageNotifications} />);
  return { notifications, container, set };
}

const message = () => screen.queryByRole('region', { name: 'What you missed' });
const lines = () => screen.getAllByRole('listitem').map((line) => line.textContent);
const close = () => screen.getByRole('button', { name: 'Close' });

describe('Spec 2296: WaitedMessage', () => {
  it('nothing waited: nothing shows, and nothing is told', () => {
    const { container, notifications } = shown();
    expect(message()).toBeNull();
    expect(container.textContent).toBe('');
    expect(notifications.waitedShown).not.toHaveBeenCalled();
  });

  it('the latest three, the latest first, a line each, then how many more; all are told as shown', () => {
    const all = ['main-1', 'main-2', 'main-3', 'main-4', 'main-5'].map((id) => waited(id));
    const { notifications } = shown(...all);
    expect(lines()).toEqual(['shop · main-5 Words of main-5', 'shop · main-4 Words of main-4', 'shop · main-3 Words of main-3']);
    expect(message()).toHaveTextContent('and 2 more');
    expect(notifications.waitedShown).toHaveBeenCalledExactlyOnceWith(all);
  });

  it('three or fewer say nothing of more; it takes no focus, and what comes while it shows is added', () => {
    const { set, notifications } = shown(waited('main-1'));
    expect(message()).not.toHaveTextContent('more');
    expect(document.activeElement).toBe(document.body);
    const both = [waited('main-1'), waited('main-2')];
    act(() => set(both));
    expect(lines()).toHaveLength(2);
    expect(notifications.waitedShown).toHaveBeenLastCalledWith(both);
  });

  it('a press on a line opens its item, and that line goes; one about no item is no button', () => {
    const one = waited('main-1');
    const { notifications } = shown(waited('note', { workspace: null, item: null, title: 'Machine Manager' }), one);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['shop · main-1 Words of main-1', 'Close']);
    fireEvent.click(screen.getByRole('button', { name: /main-1/ }));
    expect(notifications.openWaited).toHaveBeenCalledExactlyOnceWith(one);
    expect(lines()).toEqual(['Machine Manager Words of note']);
  });

  it('closed by its button or by Escape while it holds the focus, which goes back where it was', () => {
    const before = document.createElement('button');
    document.body.append(before);
    for (const how of ['button', 'Escape'] as const) {
      const { notifications } = shown(waited('main-1'));
      before.focus();
      close().focus();
      if (how === 'button') fireEvent.click(close());
      else fireEvent.keyDown(close(), { key: 'Escape' });
      expect(notifications.closeWaited, how).toHaveBeenCalledTimes(1);
      expect(message()).toBeNull();
      expect(document.activeElement).toBe(before);
      cleanup();
    }
  });

  it('Escape elsewhere, and another key, leave it', () => {
    const { notifications } = shown(waited('main-1'));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.keyDown(close(), { key: 'a' });
    expect(notifications.closeWaited).not.toHaveBeenCalled();
  });

  it("an item's words are text, never markup", () => {
    const { container } = shown(waited('main-1', { title: '<b>shop</b>', text: '<img src=x onerror=alert(1)>' }));
    expect(container.querySelector('img, b')).toBeNull();
    expect(lines()).toEqual(['<b>shop</b> <img src=x onerror=alert(1)>']);
  });
});
