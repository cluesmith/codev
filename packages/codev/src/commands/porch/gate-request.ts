/**
 * Requesting a gate (Spec 1229, contract 1). Every site that asks a human for a gate goes through
 * `requestGate`, so every request ties the gate to the PR it decides.
 */

import type { ProjectState } from './types.js';

export interface GateRequestExtras {
  /** How many reviewers ran for the phase this gate closes (#2049). */
  reviewers?: string;
}

/**
 * Mark `gateName` pending and requested now. When the project has a PR on record (the last
 * `pr_history` entry), the gate records it as `pr`. Returns a warning to print when a `pr` gate
 * is requested with no PR on record: the request still goes out, but nothing ties the gate to a
 * PR until `porch done --pr` records one. Returns null otherwise.
 */
export function requestGate(state: ProjectState, gateName: string, extras: GateRequestExtras = {}): string | null {
  const last = state.pr_history?.[state.pr_history.length - 1];
  state.gates[gateName] = {
    status: 'pending',
    requested_at: new Date().toISOString(),
    ...(extras.reviewers ? { reviewers: extras.reviewers } : {}),
    ...(last ? { pr: last.pr_number } : {}),
  };
  if (gateName === 'pr' && !last) {
    return `Warning: gate pr was requested with no PR on record for project ${state.id}, so nothing ties it to the PR ` +
      `it decides. Record the PR: porch done ${state.id} --pr <N> --branch <branch>`;
  }
  return null;
}
