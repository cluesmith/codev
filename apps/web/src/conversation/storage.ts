/**
 * What the conversation view remembers per device (Spec 2136, R2.5, R5.3, R5.13), in the browser's
 * storage under `codev.conversationView.v1.`:
 *
 * - `hideMessages`: `true` or `false` (Hide messages; off by default);
 * - `fold`: `default`, `expanded` or `collapsed` (Expand all / Collapse all; `default` by default);
 * - `tab:<tower path>|<workspace>|<tab id>`: `conversation` or `terminal` (the per-tab switch; no key
 *   means `terminal`: only flipping a tab shows its conversation, Issue #2226).
 *
 * Storage that is unavailable or throws leaves the default in force for the visit: a read gives the
 * default, and a write says it was not stored.
 */

import { FOLD_POSITIONS, type FoldPosition } from './model/positions.js';

export const STORAGE_PREFIX = 'codev.conversationView.v1.';

export type TabMode = 'conversation' | 'terminal';

/** The part of `Storage` the view uses. */
export type ViewStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** The page's local storage, or null where the browser will not give it (it can throw on access). */
function localStorageOrNull(): ViewStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function read(key: string, storage: ViewStorage | null): string | null {
  if (storage === null) return null;
  try {
    return storage.getItem(STORAGE_PREFIX + key);
  } catch {
    return null;
  }
}

/** Whether the value was stored. */
function write(key: string, value: string, storage: ViewStorage | null): boolean {
  if (storage === null) return false;
  try {
    storage.setItem(STORAGE_PREFIX + key, value);
    return true;
  } catch {
    return false;
  }
}

export function readHideMessages(storage: ViewStorage | null = localStorageOrNull()): boolean {
  return read('hideMessages', storage) === 'true';
}

export function writeHideMessages(hide: boolean, storage: ViewStorage | null = localStorageOrNull()): boolean {
  return write('hideMessages', String(hide), storage);
}

export function readFoldPosition(storage: ViewStorage | null = localStorageOrNull()): FoldPosition {
  const value = read('fold', storage);
  return FOLD_POSITIONS.find(position => position === value) ?? 'default';
}

export function writeFoldPosition(position: FoldPosition, storage: ViewStorage | null = localStorageOrNull()): boolean {
  return write('fold', position, storage);
}

/** Where the page is: the Tower's path and the workspace, the per-tab key's first two parts (R2.5). */
export interface PagePlace {
  /** The page's path up to its workspace segment: '' for a Tower served at its root, `/t/<name>` through Codev Cloud. */
  towerPath: string;
  /** The workspace segment, as the page's path spells it. */
  workspace: string;
}

/**
 * The page's place from its path (`/t/box/workspace/L1VzZXJz/` → `/t/box` and `L1VzZXJz`). A path
 * with no workspace segment (a fixture page) is all Tower path, with no workspace.
 */
export function pagePlace(pathname: string): PagePlace {
  const match = /^(.*?)\/workspace\/([^/]+)/.exec(pathname);
  if (match !== null) return { towerPath: match[1], workspace: match[2] };
  const slash = pathname.lastIndexOf('/');
  return { towerPath: slash <= 0 ? '' : pathname.slice(0, slash), workspace: '' };
}

/** The per-tab key's part after the prefix (R2.5). */
export function tabKey(towerPath: string, workspace: string, tabId: string): string {
  return `tab:${towerPath}|${workspace}|${tabId}`;
}

export function readTabMode(
  towerPath: string,
  workspace: string,
  tabId: string,
  storage: ViewStorage | null = localStorageOrNull(),
): TabMode {
  return read(tabKey(towerPath, workspace, tabId), storage) === 'conversation' ? 'conversation' : 'terminal';
}

export function writeTabMode(
  towerPath: string,
  workspace: string,
  tabId: string,
  mode: TabMode,
  storage: ViewStorage | null = localStorageOrNull(),
): boolean {
  return write(tabKey(towerPath, workspace, tabId), mode, storage);
}
