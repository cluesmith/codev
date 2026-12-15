/**
 * What the conversation view remembers per device (Spec 2136, R2.5, R5.3, R5.13), in the browser's
 * storage under `codev.conversationView.v1.`:
 *
 * - `show.tools`, `show.thinking`, `show.messages`, `show.compaction`: `true` or `false` (View
 *   options' "Also show", Issue #2258; each off by default). With no `show.messages`, the earlier
 *   `hideMessages` (Hide messages) is its choice the other way round, so a device keeps what it chose;
 * - `fold`: `default`, `expanded` or `collapsed` (Expand all / Collapse all; `default` by default);
 * - `tab:<tower path>|<workspace>|<tab id>`: `conversation` or `terminal` (the per-tab switch; no key
 *   means `terminal`: only flipping a tab shows its conversation, Issue #2226).
 *
 * Storage that is unavailable or throws leaves the default in force for the visit: a read gives the
 * default, and a write says it was not stored.
 */

import { SHOW_GROUPS, type AlsoShow, type ShowGroup } from './model/alsoShow.js';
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

/** A stored `true` or `false`, or null for anything else. */
function readBoolean(key: string, storage: ViewStorage | null): boolean | null {
  const value = read(key, storage);
  return value === 'true' ? true : value === 'false' ? false : null;
}

/** One "Also show" choice: stored, else (messages) the earlier Hide messages turned round, else off. */
function readShow(group: ShowGroup, storage: ViewStorage | null): boolean {
  const stored = readBoolean(`show.${group}`, storage);
  if (stored !== null) return stored;
  if (group === 'messages') {
    const hideMessages = readBoolean('hideMessages', storage);
    if (hideMessages !== null) return !hideMessages;
  }
  return false;
}

export function readAlsoShow(storage: ViewStorage | null = localStorageOrNull()): AlsoShow {
  return Object.fromEntries(SHOW_GROUPS.map(group => [group, readShow(group, storage)])) as Record<ShowGroup, boolean>;
}

export function writeAlsoShow(group: ShowGroup, show: boolean, storage: ViewStorage | null = localStorageOrNull()): boolean {
  return write(`show.${group}`, String(show), storage);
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

/**
 * The place of the workspace a conversation is in: the page's own, or the one at `base`, relative to the
 * page, on Tower's landing page (Spec 2294). Both give the same place for the same workspace, so what a
 * device keeps for an agent's tab is the same from either page.
 */
export function workspacePlace(base?: string): PagePlace {
  return pagePlace(base === undefined ? window.location.pathname : new URL(base, window.location.href).pathname);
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
