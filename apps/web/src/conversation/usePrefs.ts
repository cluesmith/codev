/**
 * The view's two per-device choices (Spec 2136, R5.3, R5.13): Hide messages, and the fold control's
 * position. One copy per page, shared by every view on it, so a choice made in one pane holds in the
 * other at once; read from storage when the first view mounts (again once every view has gone), and
 * written on every change. The items the person opened or closed by themselves are each view's own,
 * and start afresh when the position moves, in whichever view it was moved.
 */

import { useCallback, useState, useSyncExternalStore } from 'react';
import { initialFold, setPosition, toggle, type Foldable, type FoldPosition, type FoldState } from './model/fold.js';
import { readFoldPosition, readHideMessages, writeFoldPosition, writeHideMessages } from './storage.js';

export interface ConversationPrefs {
  hideMessages: boolean;
  setHideMessages(hide: boolean): void;
  fold: FoldState;
  setFoldPosition(position: FoldPosition): void;
  /** Open a closed item or close an open one, by itself. */
  toggleItem(item: Foldable): void;
}

interface DeviceChoices {
  hideMessages: boolean;
  position: FoldPosition;
}

const listeners = new Set<() => void>();
let choices: DeviceChoices | null = null;

function deviceChoices(): DeviceChoices {
  choices ??= { hideMessages: readHideMessages(), position: readFoldPosition() };
  return choices;
}

function choose(change: Partial<DeviceChoices>): void {
  choices = { ...deviceChoices(), ...change };
  for (const listener of [...listeners]) listener();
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
  const [own, setFold] = useState(() => initialFold(device.position));
  // Another view on the page moved the fold control: this one takes the new position too.
  let fold = own;
  if (own.position !== device.position) {
    fold = setPosition(own, device.position);
    setFold(fold);
  }

  const setHideMessages = useCallback((hide: boolean) => {
    choose({ hideMessages: hide });
    writeHideMessages(hide);
  }, []);
  const setFoldPosition = useCallback((position: FoldPosition) => {
    choose({ position });
    setFold(state => setPosition(state, position));
    writeFoldPosition(position);
  }, []);
  const toggleItem = useCallback((item: Foldable) => setFold(state => toggle(state, item)), []);

  return { hideMessages: device.hideMessages, setHideMessages, fold, setFoldPosition, toggleItem };
}
