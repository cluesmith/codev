/**
 * The conversation view's setting in the page (Spec 2136, R2.3, R2.7, R13.5): one per Tower, read once
 * when the page loads, updated by Tower's `conversation-view-setting` broadcast on the dashboard's event
 * stream, and read again when that stream connects after a time without it (it is closed while the page
 * is hidden, and not opened until a page loaded hidden is shown), as a change may have been missed then.
 * One store per page, shared by every pane.
 *
 * A read that fails is `unreadable`, never read as off: the Conversation control says so and offers to
 * try again. A write reports whether Tower holds the new value, and keeps the old one when it does not.
 *
 * A store made without a write is read-only (Issue #2404), for a host that may read the setting and not
 * change it: the setting it gives has no `set`, and calling the store's own `set` is a programming error.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ConversationViewSettingValue } from '@cluesmith/codev-types';
import { useSSE, type SSEFrameInfo } from '../hooks/useSSE.js';
import { fetchConversationSetting, isConnectedEvent, putConversationSetting, settingFromEvent } from './api.js';

export interface SettingSnapshot {
  /** The value Tower holds, as last learned; null until first read. */
  value: ConversationViewSettingValue | null;
  /** `loading` until the first read answers; `unreadable` when the last read failed. */
  status: 'loading' | 'ready' | 'unreadable';
  /** A change is being written. */
  writing: boolean;
  /** Why the last read or write failed, said by the Conversation control; null after a success. */
  error: string | null;
}

export interface SettingDeps {
  read(): Promise<ConversationViewSettingValue>;
  /** Absent for a setting this page may read and not change: the store is then read-only. */
  write?(value: ConversationViewSettingValue): Promise<ConversationViewSettingValue>;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class ConversationSettingStore {
  private state: SettingSnapshot = { value: null, status: 'loading', writing: false, error: null };
  private readonly listeners = new Set<() => void>();
  private started = false;
  private reading: Promise<void> | null = null;
  /** A read to begin once the one in flight answers, as that one began before what it must follow. */
  private readingAgain: Promise<void> | null = null;
  /** Bumped by every value learned from an event or a write: a read begun before one is stale. */
  private learned = 0;

  constructor(private readonly deps: SettingDeps = { read: fetchConversationSetting, write: putConversationSetting }) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = (): SettingSnapshot => this.state;

  /** The store was given a write: false for a read-only one (Issue #2404). */
  get changeable(): boolean {
    return this.deps.write !== undefined;
  }

  /** The page's one read at load. Later calls do nothing. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.load();
  }

  /**
   * Read the setting from Tower (again). A read already in flight is shared, unless `begunNow`: the
   * caller needs a read begun after now (the stream came back after a gap, in which a change may have
   * been missed, and the read in flight may predate it), so one more read follows it.
   */
  load(begunNow = false): Promise<void> {
    if (this.reading !== null) {
      if (!begunNow) return this.reading;
      this.readingAgain ??= this.reading.then(() => {
        this.readingAgain = null;
        return this.load();
      });
      return this.readingAgain;
    }
    const learnedBefore = this.learned;
    this.reading = this.deps.read().then(
      value => {
        // A broadcast or a write answered while this read was out is newer than it.
        if (this.learned === learnedBefore) this.update({ value, status: 'ready', error: null });
        else if (this.state.status !== 'ready') this.update({ status: 'ready' });
      },
      (err: unknown) => {
        if (this.learned === learnedBefore) this.update({ status: 'unreadable', error: messageOf(err) });
      },
    ).finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  /**
   * Turn the view on or off. Resolves true when Tower holds `value`, false (with `error`) when not.
   * Rejects on a read-only store, whose state it leaves as it is: no Tower refused anything.
   */
  async set(value: ConversationViewSettingValue): Promise<boolean> {
    if (this.deps.write === undefined) throw new Error('The conversation view setting is read-only here: its store was made without a write');
    this.update({ writing: true, error: null });
    try {
      const held = await this.deps.write(value);
      this.learned += 1;
      const error = held === value ? null : `Turning the conversation view ${value}: Tower kept it ${held}`;
      this.update({ value: held, status: 'ready', writing: false, error });
      return held === value;
    } catch (err) {
      this.update({ writing: false, error: messageOf(err) });
      return false;
    }
  }

  /** A frame on the dashboard's event stream: the setting's broadcast, or `connected` after a gap. */
  onEvent(payload: unknown, info: SSEFrameInfo | undefined): void {
    const value = settingFromEvent(payload);
    if (value !== null) {
      this.learned += 1;
      this.update({ value, status: 'ready', error: null });
      return;
    }
    // A connection opened at once with the page needs no read beyond `start`'s.
    if (isConnectedEvent(payload) && info?.afterGap === true && this.started) void this.load(true);
  }

  private update(change: Partial<SettingSnapshot>): void {
    this.state = { ...this.state, ...change };
    for (const listener of [...this.listeners]) listener();
  }
}

let store: ConversationSettingStore | null = null;

/** The page's one store. */
export function conversationSettingStore(): ConversationSettingStore {
  store ??= new ConversationSettingStore();
  return store;
}

export interface ConversationSetting extends SettingSnapshot {
  /** Absent when the setting can be read and not changed here (a read-only store, Issue #2404). */
  set?(value: ConversationViewSettingValue): Promise<boolean>;
  retry(): void;
}

/**
 * The setting held by `settingStore`, read once when first used, with no event stream of its own: the
 * caller hands the store its stream's frames (`onEvent`). The Machine Manager's pane on Tower's landing
 * page uses this (Spec 2245), as the page's own stream is handed to it.
 */
export function useConversationSettingFrom(settingStore: ConversationSettingStore): ConversationSetting {
  const snapshot = useSyncExternalStore(settingStore.subscribe, settingStore.snapshot);
  useEffect(() => settingStore.start(), [settingStore]);
  return useMemo(() => ({
    ...snapshot,
    ...(settingStore.changeable ? { set: (value: ConversationViewSettingValue) => settingStore.set(value) } : {}),
    retry: () => {
      void settingStore.load();
    },
  }), [snapshot, settingStore]);
}

/** The setting, for the dashboard (one use per page: the App, or a fixture page), kept current from its `api/events`. */
export function useConversationSetting(): ConversationSetting {
  const settingStore = conversationSettingStore();
  const setting = useConversationSettingFrom(settingStore);
  const onEvent = useCallback((payload?: unknown, info?: SSEFrameInfo) => settingStore.onEvent(payload, info), [settingStore]);
  useSSE(onEvent);
  return setting;
}
