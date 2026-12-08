/**
 * Spec 2045 (R8b): which of the Machine tree's rows are open.
 *
 * - **Defaults.** A running workspace is open when it has an open decision, an agent asking or an
 *   agent working; the others start collapsed to their row. Architect rows are open. The
 *   finished-builder folds and the stopped group start closed.
 * - **Remembered.** What the person opens or closes is kept in the browser per row (storage key
 *   `codev-machine-expansion`, a JSON object from row key to boolean) and wins over the default. Each
 *   entry is checked as it is read: junk JSON, a key of no known row shape, or a value that is not
 *   a boolean is dropped, so that row falls back to its default.
 *
 * Storage is injected (the page passes `localStorage`). A browser that refuses storage (disabled,
 * full) keeps the person's choices for the life of the page: a preference is not worth an error.
 */

import { machineRowKey } from './machineTree.js';
import type { MachineTree, MachineWorkspaceNode } from './machineTree.js';

export const MACHINE_EXPANSION_STORAGE_KEY = 'codev-machine-expansion';

/** The part of `Storage` this module uses. */
export interface ExpansionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type RememberedExpansion = ReadonlyMap<string, boolean>;

/** The JSON parts each remembered row kind's key carries after its `kind:` prefix. */
const REMEMBERED_KEY_SHAPES: Record<string, (parts: unknown[]) => boolean> = {
  ws: (parts) => parts.length === 1 && isNonEmptyString(parts[0]),
  arch: (parts) => parts.length === 2 && isNonEmptyString(parts[0]) && (parts[1] === null || isNonEmptyString(parts[1])),
  fold: (parts) => parts.length === 2 && isNonEmptyString(parts[0]) && (parts[1] === null || isNonEmptyString(parts[1])),
};

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** Whether `key` is the key of a row whose expansion is remembered: a workspace, an architect, a fold, the stopped group. */
export function isRememberedRowKey(key: string): boolean {
  if (key === machineRowKey.stoppedGroup) return true;
  const colon = key.indexOf(':');
  if (colon === -1) return false;
  const shape = REMEMBERED_KEY_SHAPES[key.slice(0, colon)];
  if (!shape) return false;
  let parts: unknown;
  try {
    parts = JSON.parse(key.slice(colon + 1));
  } catch {
    return false;
  }
  return Array.isArray(parts) && shape(parts);
}

/** The remembered expansion from its stored text: only well-formed entries; none from junk. */
export function parseRememberedExpansion(raw: string | null): Map<string, boolean> {
  const remembered = new Map<string, boolean>();
  if (raw === null) return remembered;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return remembered;
  }
  if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return remembered;
  for (const [key, value] of Object.entries(stored)) {
    if (typeof value === 'boolean' && isRememberedRowKey(key)) remembered.set(key, value);
  }
  return remembered;
}

/** A workspace row's default: open when it has an open decision, an agent asking, or an agent working. */
export function defaultWorkspaceExpanded(ws: Pick<MachineWorkspaceNode, 'decisions' | 'asking' | 'working'>): boolean {
  return ws.decisions > 0 || ws.asking > 0 || ws.working;
}

/**
 * The open rows of `tree`: each row's remembered state, else its default. `forced` (the filter's
 * ancestors of a match) opens rows on top, without touching what is remembered.
 */
export function machineExpandedKeys(
  tree: MachineTree,
  remembered: RememberedExpansion,
  forced: ReadonlySet<string> = new Set(),
): Set<string> {
  const open = new Set<string>(forced);
  const decide = (key: string, byDefault: boolean) => {
    if (remembered.get(key) ?? byDefault) open.add(key);
  };
  for (const ws of tree.running) {
    decide(ws.key, defaultWorkspaceExpanded(ws));
    for (const architect of ws.architects) {
      decide(architect.key, true);
      if (architect.finished) decide(architect.finished.key, false);
    }
  }
  decide(tree.stopped.key, false);
  return open;
}

/** The remembered expansion, read once and written through on each change. */
export interface ExpansionMemory {
  get(): RememberedExpansion;
  /** Remember that the person opened (true) or closed (false) the row `key`. A key of no remembered row kind is refused. */
  set(key: string, expanded: boolean): void;
  subscribe(listener: () => void): () => void;
}

export function createExpansionMemory(storage: ExpansionStorage | null): ExpansionMemory {
  let current: RememberedExpansion = readStored(storage);
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(key, expanded) {
      if (!isRememberedRowKey(key)) throw new Error(`Not a remembered Machine row: ${JSON.stringify(key)}`);
      if (current.get(key) === expanded) return;
      const next = new Map(current);
      next.set(key, expanded);
      current = next;
      writeStored(storage, next);
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

function readStored(storage: ExpansionStorage | null): Map<string, boolean> {
  if (storage === null) return new Map();
  let raw: string | null;
  try {
    raw = storage.getItem(MACHINE_EXPANSION_STORAGE_KEY);
  } catch {
    return new Map();
  }
  return parseRememberedExpansion(raw);
}

function writeStored(storage: ExpansionStorage | null, remembered: RememberedExpansion): void {
  if (storage === null) return;
  try {
    storage.setItem(MACHINE_EXPANSION_STORAGE_KEY, JSON.stringify(Object.fromEntries(remembered)));
  } catch {
    // Refused (storage disabled or full): the choice holds for this page, as the module says.
  }
}
