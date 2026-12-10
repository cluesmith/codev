/**
 * SPIR's and ASPIR's `verify`, before the merge, with the human asked only on request
 * (Spec 1229, contract 6; ruling main-190).
 *
 * The builder always shows the PR's head running and writes it in its thread. The human's
 * `verify-approval` is asked only when the architect asks, which the builder records with
 * `porch verify <id> --ask "<reason>"` (`context.verify_ask_reason`). With no ask, `porch done`
 * in `verify` records `context.verify_skip_reason: "not requested"` and leaves the gate as it was.
 *
 * Every porch command that shows or checks this state asks the functions here, so `porch status`,
 * the verify task and the refusals cannot disagree about it.
 */

import type { ProjectState, Protocol } from './types.js';
import { getPhaseGate } from './protocol.js';

/** The phase id SPIR and ASPIR give their verify phase. */
export const VERIFY_PHASE = 'verify';

/** What `porch done` records as the skip reason when the architect never asked. */
export const VERIFY_NOT_REQUESTED = 'not requested';

/** Whether the protocol has a `verify` phase. */
export function hasVerifyPhase(protocol: Protocol): boolean {
  return protocol.phases.some((p) => p.id === VERIFY_PHASE);
}

/** The gate the protocol's `verify` phase carries (`verify-approval`), or null. */
export function verifyGate(protocol: Protocol): string | null {
  return hasVerifyPhase(protocol) ? getPhaseGate(protocol, VERIFY_PHASE) : null;
}

function isFinished(state: ProjectState): boolean {
  return state.phase === 'verified' || state.phase === 'complete';
}

/**
 * The outcome recorded once the project finished: `approved at T`, `skipped: <reason>`, or, for a
 * project that finished without either (a protocol with no verify gate, an old record),
 * `no outcome recorded`. Null while the project has not finished.
 */
export function verifyOutcome(state: ProjectState, protocol: Protocol): string | null {
  if (!isFinished(state)) return null;
  const gate = verifyGate(protocol);
  const record = gate ? state.gates[gate] : undefined;
  if (record?.status === 'approved') return record.approved_at ? `approved at ${record.approved_at}` : 'approved';
  const skip = state.context?.verify_skip_reason;
  if (skip) return `skipped: ${skip}`;
  return 'no outcome recorded';
}

/**
 * The one verify line `porch status` and the verify task show, after `verify: `. Null for a
 * protocol with no `verify` phase.
 */
export function verifyLine(state: ProjectState, protocol: Protocol): string | null {
  if (!hasVerifyPhase(protocol)) return null;
  const outcome = verifyOutcome(state, protocol);
  if (outcome !== null) return outcome;
  const ask = state.context?.verify_ask_reason;
  if (ask) return `asked — ${ask}`;
  const gate = verifyGate(protocol);
  const requestedAt = gate ? state.gates[gate]?.requested_at : undefined;
  // A project whose verify-approval was requested before asks carried a reason keeps waiting on it.
  if (requestedAt) return `asked — ${gate} requested at ${requestedAt}, no reason recorded`;
  return 'not asked (recorded as skipped when verify completes)';
}

/**
 * Whether `porch done` in `verify` should request the human's verify-approval: the architect
 * asked, or the gate was already requested or approved (a project from before the ask existed).
 * Otherwise `done` records the skip as `not requested`.
 */
export function verifyAsked(state: ProjectState, protocol: Protocol): boolean {
  if (state.context?.verify_ask_reason) return true;
  const gate = verifyGate(protocol);
  const record = gate ? state.gates[gate] : undefined;
  return Boolean(record?.requested_at) || record?.status === 'approved';
}

/**
 * The refusal for an ask, a skip or a verify-approval on a project whose verify outcome is
 * already written: it names the outcome and the command that re-opens verify. Null while the
 * project has not finished, and for a protocol with no `verify` phase.
 */
export function verifyFinishedRefusal(state: ProjectState, protocol: Protocol, what: string): string | null {
  if (!hasVerifyPhase(protocol)) return null;
  const outcome = verifyOutcome(state, protocol);
  if (outcome === null) return null;
  return (
    `${what} refused: project ${state.id} is ${state.phase}, and verify's outcome is recorded (${outcome}).\n` +
    `To re-open verify, on the architect's word: porch rollback ${state.id} ${VERIFY_PHASE}`
  );
}
