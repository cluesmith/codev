/**
 * The view's per-device choices (Spec 2136, R5.13; Issue #2258): "Also show" (tool calls, thinking,
 * messages between agents, compaction notes), and the fold control's position. One copy per page,
 * shared by every view on it, so a choice made in one pane holds in the other at once; read from
 * storage when the first view mounts (again once every view has gone), and written on every change.
 * The items the person opened or closed by themselves are each view's own, and start afresh when the
 * position moves, in whichever view it was moved.
 *
 * A hidden run the person opened in place stays open on this page until it reloads, in every view on
 * it; it changes no stored choice.
 */

import { useCallback, useState, useSyncExternalStore } from 'react';
import type { AlsoShow, ShowGroup } from './model/alsoShow.js';
import { initialFold, setPosition, toggle, type Foldable, type FoldPosition, type FoldState } from './model/fold.js';
import { readAlsoShow, readFoldPosition, writeAlsoShow, writeFoldPosition } from './storage.js';

export interface ConversationPrefs {
  alsoShow: AlsoShow;
  setAlsoShow(group: ShowGroup, show: boolean): void;
  /** Items of hidden runs opened in place on this page. */
  opened: ReadonlySet<string>;
  /** Show a hidden run in place, by its items' ids. */
  openRun(itemIds: readonly string[]): void;
  fold: FoldState;
  setFoldPosition(position: FoldPosition): void;
  /** Open a closed item or close an open one, by itself. */
  toggleItem(item: Foldable): void;
}

interface DeviceChoices {
  alsoShow: AlsoShow;
  position: FoldPosition;
}

const listeners = new Set<() => void>();
let choices: DeviceChoices | null = null;
let opened: ReadonlySet<string> = new Set();

function deviceChoices(): DeviceChoices {
  choices ??= { alsoShow: readAlsoShow(), position: readFoldPosition() };
  return choices;
}

function openedRuns(): ReadonlySet<string> {
  return opened;
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function choose(change: Partial<DeviceChoices>): void {
  choices = { ...deviceChoices(), ...change };
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // No view left: the next to mount reads storage, which another page may have written meanwhile.
    if (listeners.size === 0) choices = null;
  };
}

export function useConversationPrefs(): ConversationPrefs {
  const device = useSyncExternalStore(subscribe, deviceChoices);
  const openedNow = useSyncExternalStore(subscribe, openedRuns);
  const [own, setFold] = useState(() => initialFold(device.position));
  // Another view on the page moved the fold control: this one takes the new position too.
  let fold = own;
  if (own.position !== device.position) {
    fold = setPosition(own, device.position);
    setFold(fold);
  }

  const setAlsoShow = useCallback((group: ShowGroup, show: boolean) => {
    choose({ alsoShow: { ...deviceChoices().alsoShow, [group]: show } });
    writeAlsoShow(group, show);
  }, []);
  const openRun = useCallback((itemIds: readonly string[]) => {
    opened = new Set([...opened, ...itemIds]);
    notify();
  }, []);
  const setFoldPosition = useCallback((position: FoldPosition) => {
    choose({ position });
    setFold(state => setPosition(state, position));
    writeFoldPosition(position);
  }, []);
  const toggleItem = useCallback((item: Foldable) => setFold(state => toggle(state, item)), []);

  return { alsoShow: device.alsoShow, setAlsoShow, opened: openedNow, openRun, fold, setFoldPosition, toggleItem };
}
