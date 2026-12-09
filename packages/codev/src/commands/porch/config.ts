/**
 * Porch config reader — loads porch.checks from .codev/config.json.
 *
 * Delegates to the unified config loader in lib/config.ts.
 */

import { loadConfig } from '../../lib/config.js';
import { namesReviewType, resolveLaneComposition, type ConsultMode } from '../../lib/consult-lanes.js';
import { configuredMaxIterations } from '../../lib/review-rounds.js';
import { getMaxIterations } from './protocol.js';
import type { CheckOverrides, ProjectState, Protocol, VerifyConfig } from './types.js';

/**
 * Resolve which consultation lanes run for a protocol + review type.
 *
 * THE single implementation. `porch next` (which emits the consult commands) and `porch done`
 * (which enforces that a review file exists per lane) previously each carried their own copy, and
 * the copies had drifted in three ways: `done` did no lane-name validation, did not normalize a
 * single-string value into a list, and wrapped config loading in a bare `catch` that turned any
 * config error into a silent fall-back to protocol defaults. Drift between them is not cosmetic —
 * `next` emitting one lane set while `done` demands another is a deadlock the user cannot debug,
 * because neither command prints the set it derived.
 *
 * Precedence is `resolveLaneComposition`'s (config > protocol, most specific first); this wrapper
 * only supplies the config. Validation happens in `loadConfig`, so a malformed lane list throws
 * here rather than resolving to something plausible.
 */
export function resolveConsultationModels(
  workspaceRoot: string,
  protocolModels: string[],
  protocol: string,
  reviewType: string | undefined,
): { models: string[]; mode: ConsultMode } {
  const config = loadConfig(workspaceRoot);
  return resolveLaneComposition(
    config.porch?.consultation,
    protocol,
    reviewType,
    protocolModels,
    workspaceRoot,
  );
}

/**
 * Resolve the lanes for a phase's verify step — the one function `porch next`, `porch done` and
 * `porch status` all ask, so they cannot disagree about whether a plan step is reviewed.
 *
 * A review the protocol marks `opt_in` (#2152) is off unless config names its type
 * (`namesReviewType`); then the usual precedence picks its lanes, so an explicit setting always
 * wins over the default, `"none"` included. The mark binds only a project porch started under it
 * (`state.opt_in_reviews`): one started before keeps its reviews for its whole life.
 *
 * `offByDefault` says the review is off because nothing turned it on, as opposed to config saying
 * `"none"`.
 */
export function resolveVerifyLanes(
  workspaceRoot: string,
  state: Pick<ProjectState, 'protocol' | 'opt_in_reviews'>,
  verify: VerifyConfig,
): { models: string[]; mode: ConsultMode; offByDefault: boolean } {
  const consultation = loadConfig(workspaceRoot).porch?.consultation;
  if (
    verify.opt_in &&
    state.opt_in_reviews &&
    !namesReviewType(consultation, state.protocol, verify.type, workspaceRoot)
  ) {
    return { models: [], mode: 'none', offByDefault: true };
  }
  return {
    ...resolveLaneComposition(consultation, state.protocol, verify.type, verify.models, workspaceRoot),
    offByDefault: false,
  };
}

/** A phase's round limit: `porch.maxIterations` in config, else the protocol's `max_iterations`. */
export function resolveMaxIterations(workspaceRoot: string, protocol: Protocol, phaseId: string): number {
  const configured = configuredMaxIterations(
    loadConfig(workspaceRoot).porch?.maxIterations, protocol.name, phaseId, workspaceRoot,
  );
  return configured ?? getMaxIterations(protocol, phaseId);
}

/**
 * Load check overrides from the unified config (.codev/config.json).
 *
 * Reads only the `porch.checks` section; all other keys are ignored.
 * Returns null when no `porch.checks` key is configured.
 *
 * Throws when config exists but cannot be parsed as JSON,
 * or when the legacy af-config.json is found.
 */
export function loadCheckOverrides(workspaceRoot: string): CheckOverrides | null {
  const config = loadConfig(workspaceRoot);

  if (typeof config.porch !== 'object' || config.porch === null) {
    return null;
  }

  const checks = config.porch.checks;
  if (typeof checks !== 'object' || checks === null || Array.isArray(checks)) {
    return null;
  }

  return checks as CheckOverrides;
}
