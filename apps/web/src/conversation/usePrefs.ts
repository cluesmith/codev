/**
 * The view's two per-device choices (Spec 2136, R5.3, R5.13): Hide messages, and the fold control
 * with the items the person opened or closed by themselves. Read from storage once, when the view
 * mounts; written on every change.
 */

import { useCallback, useState } from 'react';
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

export function useConversationPrefs(): ConversationPrefs {
  const [hideMessages, setHide] = useState(() => readHideMessages());
  const [fold, setFold] = useState(() => initialFold(readFoldPosition()));

  const setHideMessages = useCallback((hide: boolean) => {
    setHide(hide);
    writeHideMessages(hide);
  }, []);
  const setFoldPosition = useCallback((position: FoldPosition) => {
    setFold(state => setPosition(state, position));
    writeFoldPosition(position);
  }, []);
  const toggleItem = useCallback((item: Foldable) => setFold(state => toggle(state, item)), []);

  return { hideMessages, setHideMessages, fold, setFoldPosition, toggleItem };
}
