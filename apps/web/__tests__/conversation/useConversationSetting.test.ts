/**
 * Spec 2136, plan phase 7: the setting in the page (R2.3, R2.7, R13.5): read once per page load, kept
 * current by Tower's broadcast, read again when the event stream reconnects, never read as off when it
 * cannot be read, and a write that reports whether Tower took it.
 */

import { describe, expect, it, vi } from 'vitest';
import type { ConversationViewSettingValue } from '@cluesmith/codev-types';
import { isConnectedEvent, settingFromEvent } from '../../src/conversation/api.js';
import { ConversationSettingStore, type SettingDeps } from '../../src/conversation/useConversationSetting.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function storeWith(read: SettingDeps['read'], write: SettingDeps['write'] = vi.fn()) {
  const deps = { read: vi.fn(read), write: vi.fn(write) };
  return { store: new ConversationSettingStore(deps), deps };
}

const settingEvent = (value: string) => ({ type: 'conversation-view-setting', title: 'Conversation view', body: JSON.stringify({ conversationView: value }), id: 3 });

describe('reading the setting', () => {
  it('is read once when the page loads, however many times it is started', async () => {
    const { store, deps } = storeWith(async () => 'off');
    expect(store.snapshot()).toMatchObject({ value: null, status: 'loading' });
    store.start();
    store.start();
    await vi.waitFor(() => expect(store.snapshot().status).toBe('ready'));
    expect(store.snapshot()).toMatchObject({ value: 'off', error: null });
    expect(deps.read).toHaveBeenCalledTimes(1);
  });

  it('a read that fails is unreadable with its reason, never off; trying again reads it', async () => {
    let fail = true;
    const { store } = storeWith(async () => {
      if (fail) throw new Error('Reading the conversation view setting: Tower answered 500');
      return 'on';
    });
    store.start();
    await vi.waitFor(() => expect(store.snapshot().status).toBe('unreadable'));
    expect(store.snapshot()).toMatchObject({ value: null, error: 'Reading the conversation view setting: Tower answered 500' });
    fail = false;
    await store.load();
    expect(store.snapshot()).toMatchObject({ value: 'on', status: 'ready', error: null });
  });

  it('the event stream connected after a gap reads it again; one opened at once with the page does not', async () => {
    const { store, deps } = storeWith(async () => 'off');
    store.start();
    await vi.waitFor(() => expect(store.snapshot().status).toBe('ready'));
    store.onEvent({ type: 'connected', id: 'c1' }, { afterGap: false });
    store.onEvent({ type: 'overview-changed' }, { afterGap: true });
    store.onEvent(undefined, undefined);
    expect(deps.read).toHaveBeenCalledTimes(1);
    store.onEvent({ type: 'connected', id: 'c2' }, { afterGap: true });
    await vi.waitFor(() => expect(deps.read).toHaveBeenCalledTimes(2));
  });

  it('a read already out is shared by another load, not repeated', async () => {
    const answer = deferred<ConversationViewSettingValue>();
    const { store, deps } = storeWith(() => answer.promise);
    store.start();
    void store.load();
    answer.resolve('on');
    await vi.waitFor(() => expect(store.snapshot().value).toBe('on'));
    expect(deps.read).toHaveBeenCalledTimes(1);
  });

  it('a gap while a read is out reads again once that read answers, as it may predate a change missed in the gap', async () => {
    const beforeGap = deferred<ConversationViewSettingValue>();
    const answers: Array<Promise<ConversationViewSettingValue>> = [beforeGap.promise, Promise.resolve('on')];
    const { store, deps } = storeWith(() => answers.shift()!);
    store.start();
    // The stream comes back after a gap, twice, while the page's first read is still out.
    store.onEvent({ type: 'connected', id: 'c2' }, { afterGap: true });
    store.onEvent({ type: 'connected', id: 'c3' }, { afterGap: true });
    expect(deps.read).toHaveBeenCalledTimes(1);
    beforeGap.resolve('off');
    await vi.waitFor(() => expect(store.snapshot().value).toBe('on'));
    // One read begun after both gaps covers them.
    expect(deps.read).toHaveBeenCalledTimes(2);
  });

  it('a read out at the gap that fails is still followed by the read after the gap', async () => {
    const beforeGap = deferred<ConversationViewSettingValue>();
    const answers: Array<Promise<ConversationViewSettingValue>> = [beforeGap.promise, Promise.resolve('on')];
    const { store, deps } = storeWith(() => answers.shift()!);
    store.start();
    store.onEvent({ type: 'connected', id: 'c2' }, { afterGap: true });
    beforeGap.reject(new Error('Tower answered 500'));
    await vi.waitFor(() => expect(store.snapshot()).toMatchObject({ value: 'on', status: 'ready', error: null }));
    expect(deps.read).toHaveBeenCalledTimes(2);
  });
});

describe('the broadcast (R13.5)', () => {
  it('applies the value Tower broadcasts, at once', async () => {
    const { store } = storeWith(async () => 'off');
    store.start();
    await vi.waitFor(() => expect(store.snapshot().value).toBe('off'));
    store.onEvent(settingEvent('on'), { afterGap: false });
    expect(store.snapshot()).toMatchObject({ value: 'on', status: 'ready' });
  });

  it('a read begun before a broadcast does not undo it', async () => {
    const answer = deferred<ConversationViewSettingValue>();
    const { store } = storeWith(() => answer.promise);
    store.start();
    store.onEvent(settingEvent('on'), { afterGap: false });
    answer.resolve('off');
    await vi.waitFor(() => expect(store.snapshot().status).toBe('ready'));
    await Promise.resolve();
    expect(store.snapshot().value).toBe('on');
  });

  it('reads only its own event, with a body that is a setting', () => {
    expect(settingFromEvent(settingEvent('on'))).toBe('on');
    expect(settingFromEvent(settingEvent('off'))).toBe('off');
    expect(settingFromEvent(settingEvent('maybe'))).toBeNull();
    expect(settingFromEvent({ type: 'conversation-view-setting', body: 'not json' })).toBeNull();
    expect(settingFromEvent({ type: 'overview-changed', body: JSON.stringify({ conversationView: 'on' }) })).toBeNull();
    expect(settingFromEvent(undefined)).toBeNull();
    expect(isConnectedEvent({ type: 'connected' })).toBe(true);
    expect(isConnectedEvent({ type: 'heartbeat' })).toBe(false);
  });
});

describe('turning it on and off', () => {
  it('holds the value Tower answers with', async () => {
    const { store, deps } = storeWith(async () => 'off', async value => value);
    store.start();
    await vi.waitFor(() => expect(store.snapshot().value).toBe('off'));
    const writing = store.set('on');
    expect(store.snapshot().writing).toBe(true);
    expect(await writing).toBe(true);
    expect(deps.write).toHaveBeenCalledWith('on');
    expect(store.snapshot()).toMatchObject({ value: 'on', writing: false, error: null });
  });

  it('a write Tower did not take keeps the old value and says why', async () => {
    const { store } = storeWith(async () => 'off', async () => {
      throw new Error('Turning the conversation view on: Tower answered 500');
    });
    store.start();
    await vi.waitFor(() => expect(store.snapshot().value).toBe('off'));
    expect(await store.set('on')).toBe(false);
    expect(store.snapshot()).toMatchObject({ value: 'off', writing: false, error: 'Turning the conversation view on: Tower answered 500' });
  });

  it('a write Tower answers with the other value says so (#2226)', async () => {
    const { store } = storeWith(async () => 'off', async () => 'off');
    store.start();
    await vi.waitFor(() => expect(store.snapshot().value).toBe('off'));
    expect(await store.set('on')).toBe(false);
    expect(store.snapshot()).toMatchObject({ value: 'off', writing: false, error: 'Turning the conversation view on: Tower kept it off' });
  });
});

describe('a store made without a write (Issue #2404)', () => {
  const readOnly = (read: SettingDeps['read']) => {
    const deps = { read: vi.fn(read) };
    return { store: new ConversationSettingStore(deps), deps };
  };

  it('is read-only, and reads, reads again and takes the broadcast as any store does', async () => {
    const { store, deps } = readOnly(async () => 'off');
    expect(store.changeable).toBe(false);
    expect(storeWith(async () => 'off').store.changeable).toBe(true);
    store.start();
    await vi.waitFor(() => expect(store.snapshot()).toMatchObject({ value: 'off', status: 'ready' }));
    store.onEvent(settingEvent('on'), undefined);
    expect(store.snapshot()).toMatchObject({ value: 'on', status: 'ready', error: null });
    store.onEvent({ type: 'connected', id: 'c2' }, { afterGap: true });
    await vi.waitFor(() => expect(deps.read).toHaveBeenCalledTimes(2));
  });

  it('set fails loudly, and is never taken for a Tower that refused: the state is left as it was', async () => {
    const { store } = readOnly(async () => 'off');
    store.start();
    await vi.waitFor(() => expect(store.snapshot().value).toBe('off'));
    const before = store.snapshot();
    const listener = vi.fn();
    store.subscribe(listener);
    await expect(store.set('on')).rejects.toThrow('The conversation view setting is read-only here');
    expect(store.snapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });
});
