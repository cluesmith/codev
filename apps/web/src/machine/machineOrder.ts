/**
 * Spec 2045 (R8a): the order of the Workspaces tab's rows. Pure; each rule is one comparator, so a change
 * the owner asks for once he sees the page stays local.
 *
 * - Workspaces: those with open decisions first, then those with an agent asking, then by most
 *   recent activity; ties by name.
 * - Architects: `main` first, then by name; the "no architect" row last.
 * - Builders: asking, then at a gate, then working, then idle, then exited; then by id.
 * - Stopped workspaces: those with open decisions first, then the most recently used; ties by name.
 */

import type { MachineActivity, MachineActivityReading } from '@cluesmith/codev-sdk/builder-helpers';

/** Text order that does not depend on the browser's locale: case-blind, numbers by value, then exact. */
export function compareText(a: string, b: string): number {
  const folded = a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });
  if (folded !== 0) return folded;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * A workspace's activity time (epoch ms): `now` while any of its agents is working; otherwise the
 * newest time one of them changed state (went idle, asking or exited: the reading's `since`). So a
 * workspace at work ranks above one that just went idle, and working workspaces tie and order by
 * name rather than reshuffling on every PTY frame. Null when no agent's time is known.
 */
export function workspaceActivityTime(readings: readonly MachineActivityReading[], now: number): number | null {
  if (readings.some((reading) => reading.state === 'working')) return now;
  let newest: number | null = null;
  for (const reading of readings) {
    if (reading.since === null) continue;
    const at = Date.parse(reading.since);
    if (Number.isNaN(at)) continue;
    if (newest === null || at > newest) newest = at;
  }
  return newest;
}

export interface WorkspaceOrderFacts {
  name: string;
  path: string;
  /** Its open decisions. */
  decisions: number;
  /** Its agents asking. */
  asking: number;
  /** See {@link workspaceActivityTime}. */
  activityAt: number | null;
}

export function compareWorkspaces(a: WorkspaceOrderFacts, b: WorkspaceOrderFacts): number {
  const byDecisions = Number(b.decisions > 0) - Number(a.decisions > 0);
  if (byDecisions !== 0) return byDecisions;
  const byAsking = Number(b.asking > 0) - Number(a.asking > 0);
  if (byAsking !== 0) return byAsking;
  const byActivity = (b.activityAt ?? -Infinity) - (a.activityAt ?? -Infinity);
  if (byActivity !== 0 && !Number.isNaN(byActivity)) return byActivity;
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

export interface StoppedWorkspaceOrderFacts {
  name: string;
  path: string;
  decisions: number;
  /** When it was last used (ISO 8601); null when unknown. */
  lastUsed: string | null;
}

function usedAt(w: StoppedWorkspaceOrderFacts): number {
  if (w.lastUsed === null) return -Infinity;
  const at = Date.parse(w.lastUsed);
  return Number.isNaN(at) ? -Infinity : at;
}

export function compareStoppedWorkspaces(a: StoppedWorkspaceOrderFacts, b: StoppedWorkspaceOrderFacts): number {
  const byDecisions = Number(b.decisions > 0) - Number(a.decisions > 0);
  if (byDecisions !== 0) return byDecisions;
  const aUsed = usedAt(a);
  const bUsed = usedAt(b);
  if (aUsed !== bUsed) return bUsed > aUsed ? 1 : -1;
  return compareText(a.name, b.name) || compareText(a.path, b.path);
}
