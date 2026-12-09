/**
 * `porch.maxIterations` — how many review rounds a phase runs (#2152).
 *
 * A protocol's `max_iterations` is the round limit: when a round ends with changes still
 * requested and the builder has answered them, porch requests the phase's gate (SPIR) or moves on
 * (ASPIR) instead of starting another round. SPIR and ASPIR ship one round for `specify` and
 * `plan`; a project that wants more sets them here rather than forking `protocol.json`:
 *
 *   { "porch": { "maxIterations": { "spir": { "specify": 3, "plan": 2 } } } }
 *
 * Protocol keys accept aliases (`spider` for `spir`); phase keys must name a phase that runs
 * reviews in the resolved protocol. Both are checked when config is loaded, like
 * `porch.consultation`: a typo that merely warned would leave the project on the shipped limit.
 */

import { canonicalProtocolName, listProtocolNames, listReviewedPhaseIds } from './skeleton.js';

export type MaxIterationsConfig = Record<string, Record<string, number>>;

function fail(message: string): never {
  throw new Error(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateMaxIterationsConfig(value: unknown, workspaceRoot: string): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    fail(`Invalid porch.maxIterations in Codev config: expected an object mapping protocol name -> { phase id: rounds }.`);
  }
  const knownProtocols = listProtocolNames(workspaceRoot);
  const seenCanonical = new Map<string, string>();
  for (const [name, phases] of Object.entries(value)) {
    if (!knownProtocols.has(name)) {
      fail(
        `Unknown protocol "${name}" in porch.maxIterations. ` +
        `Protocols available here (including aliases): ${[...knownProtocols].sort().map(n => `"${n}"`).join(', ')}.`
      );
    }
    const canonical = canonicalProtocolName(workspaceRoot, name);
    const prior = seenCanonical.get(canonical);
    if (prior !== undefined && prior !== name) {
      fail(`porch.maxIterations contains both "${prior}" and "${name}", which are the same protocol ("${canonical}"). Use one spelling.`);
    }
    seenCanonical.set(canonical, name);
    if (!isPlainObject(phases)) {
      fail(`Invalid porch.maxIterations.${name}: expected an object mapping phase id -> rounds.`);
    }
    const reviewed = listReviewedPhaseIds(workspaceRoot, canonical);
    if (reviewed === null) {
      fail(`Cannot check porch.maxIterations.${name}: the protocol.json of "${canonical}" could not be found or read.`);
    }
    for (const [phaseId, rounds] of Object.entries(phases)) {
      if (!reviewed.has(phaseId)) {
        fail(
          `Unknown phase "${phaseId}" in porch.maxIterations.${name}. ` +
          `Phases of "${canonical}" that run review rounds: ${[...reviewed].map(p => `"${p}"`).join(', ') || 'none'}.`
        );
      }
      if (typeof rounds !== 'number' || !Number.isInteger(rounds) || rounds < 1) {
        fail(`Invalid porch.maxIterations.${name}.${phaseId}: expected a whole number of rounds, 1 or more, got ${JSON.stringify(rounds)}.`);
      }
    }
  }
}

/** The configured round limit for a protocol phase, or undefined to keep the protocol's own. */
export function configuredMaxIterations(
  config: MaxIterationsConfig | undefined,
  protocol: string,
  phaseId: string,
  workspaceRoot: string,
): number | undefined {
  if (!config) return undefined;
  const canonical = canonicalProtocolName(workspaceRoot, protocol);
  for (const [name, phases] of Object.entries(config)) {
    if (canonicalProtocolName(workspaceRoot, name) === canonical) return phases[phaseId];
  }
  return undefined;
}
