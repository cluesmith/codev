/**
 * Spec 2045 (R8a, as Issue #2138 changed it): the order of the Workspaces tab's rows. Pure; each rule is
 * one comparator, so a change the owner asks for once he sees the page stays local.
 *
 * - Workspaces, running and stopped alike: by the name the row shows, then by path. Each group (the
 *   running rows, the stopped group) is in this order. Open decisions, an agent asking and recent
 *   activity do not move a row (Issue #2138: rows that kept moving could not be found); the row's own
 *   chips and state show them.
 * - Architects: `main` first, then by name; the "no architect" row last.
 * - Builders: asking, then at a gate, then working, then idle, then exited; then by id.
 */

import type { MachineActivity } from '@cluesmith/codev-sdk/builder-helpers';

/** Text order that does not depend on the browser's locale: case-blind, numbers by value, then exact. */
export function compareText(a: string, b: string): number {
  const folded = a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });
  if (folded !== 0) return folded;
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface WorkspaceOrderFacts {
  /** The name its row shows. */
  name: string;
  path: string;
}

/** By the name the row shows, then by path, so two rows showing one name keep a stable order. */
export function compareWorkspaces(a: WorkspaceOrderFacts, b: WorkspaceOrderFacts): number {
  return compareText(a.name, b.name) || compareText(a.path, b.path);
}

/** `main` first, then by name; null (the "no architect" row) last. */
export function compareArchitectNames(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (a === 'main') return -1;
  if (b === 'main') return 1;
  return compareText(a, b);
}

export interface BuilderOrderFacts {
  id: string;
  activity: MachineActivity;
  /** Waiting at a human gate. */
  atGate: boolean;
}

/** Asking first (at a gate or not), then the rest at a gate, then working, idle, exited. */
function builderRank(b: BuilderOrderFacts): number {
  if (b.activity === 'asking') return 0;
  if (b.atGate) return 1;
  if (b.activity === 'working') return 2;
  if (b.activity === 'idle') return 3;
  return 4;
}

export function compareBuilders(a: BuilderOrderFacts, b: BuilderOrderFacts): number {
  return builderRank(a) - builderRank(b) || compareText(a.id, b.id);
}
