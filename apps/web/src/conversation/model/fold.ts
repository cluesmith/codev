/**
 * Expand all / Collapse all (Spec 2136, R5.13): one control with three positions, and any single
 * item opened or closed by itself in every position, by an override keyed by its id.
 */

import { KIND_DEFAULTS, type FoldKind } from './defaults.js';

export type FoldPosition = 'default' | 'expanded' | 'collapsed';

export const FOLD_POSITIONS: readonly FoldPosition[] = ['default', 'expanded', 'collapsed'];

export interface FoldState {
  position: FoldPosition;
  /** Items the person opened (true) or closed (false) by themselves, by item id. */
  overrides: ReadonlyMap<string, boolean>;
}

/** What the fold needs of an item: its id and its kind. */
export interface Foldable {
  id: string;
  kind: FoldKind;
}

export function initialFold(position: FoldPosition = 'default'): FoldState {
  return { position, overrides: new Map() };
}

/** Is the item drawn open? A kind that cannot close is always open. */
export function isOpen(state: FoldState, item: Foldable): boolean {
  const row = KIND_DEFAULTS[item.kind];
  if (!row.canClose) return true;
  const override = state.overrides.get(item.id);
  if (override !== undefined) return override;
  switch (state.position) {
    case 'default':
      return row.open;
    case 'expanded':
      return true;
    case 'collapsed':
      return false;
  }
}

/** Open a closed item or close an open one, by itself. A kind that cannot close is left as it is. */
export function toggle(state: FoldState, item: Foldable): FoldState {
  if (!KIND_DEFAULTS[item.kind].canClose) return state;
  const overrides = new Map(state.overrides);
  overrides.set(item.id, !isOpen(state, item));
  return { position: state.position, overrides };
}

/** Move the control: every item takes the new position, so the items opened or closed by themselves start afresh. */
export function setPosition(state: FoldState, position: FoldPosition): FoldState {
  if (state.position === position && state.overrides.size === 0) return state;
  return { position, overrides: new Map() };
}
