/**
 * Porch Protocol Loading
 *
 * Loads protocol definitions from JSON files.
 * Fails loudly if protocol not found or invalid.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Protocol, ProtocolPhase, BuildConfig, VerifyConfig, OnCompleteConfig, PhaseConsultationConfig, CheckDef, CheckOverrides, ContextRefreshConfig, ProjectState } from './types.js';
import { resolveCodevFile, getSkeletonDir } from '../../lib/skeleton.js';
import { getCurrentPlanPhase } from './plan.js';
import { prOnRecord } from '../../lib/pr-state.js';

// ============================================================================
// Protocol Loading
// ============================================================================

/**
 * Find and load a protocol by name.
 * Uses the unified file resolver (.codev/ → codev/ → skeleton/).
 * Fails loudly if not found or invalid.
 */
export function loadProtocol(workspaceRoot: string, protocolName: string): Protocol {
  const protocolFile = findProtocolFile(workspaceRoot, protocolName);

  if (!protocolFile) {
    throw new Error(
      `Protocol '${protocolName}' not found.\n` +
      `Searched in: .codev/protocols/${protocolName}/, codev/protocols/${protocolName}/, <package>/skeleton/protocols/${protocolName}/`
    );
  }

  try {
    const content = fs.readFileSync(protocolFile, 'utf-8');
    const json = JSON.parse(content);
    return normalizeProtocol(json);
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new Error(`Invalid protocol '${protocolName}': JSON parse error\n${err.message}`);
    }
    throw err;
  }
}

/**
 * Find protocol.json file using the unified resolver.
 * Falls back to alias lookup: scans protocol directories for a matching "alias" field.
 */
function findProtocolFile(workspaceRoot: string, protocolName: string): string | null {
  // Direct lookup via unified resolver
  const resolved = resolveCodevFile(`protocols/${protocolName}/protocol.json`, workspaceRoot);
  if (resolved) return resolved;

  // Alias lookup: scan protocol directories for matching alias
  // Check each tier in resolution order
  const protocolDirs = [
    path.resolve(workspaceRoot, '.codev', 'protocols'),
    path.resolve(workspaceRoot, 'codev', 'protocols'),
  ];
  // Add embedded skeleton dir
  protocolDirs.push(path.join(getSkeletonDir(), 'protocols'));

  for (const protocolsDir of protocolDirs) {
    if (!fs.existsSync(protocolsDir)) continue;
    try {
      const dirs = fs.readdirSync(protocolsDir, { withFileTypes: true })
        .filter(d => d.isDirectory());
      for (const dir of dirs) {
        const jsonPath = path.join(protocolsDir, dir.name, 'protocol.json');
        if (!fs.existsSync(jsonPath)) continue;
        try {
          const content = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
          if (content.alias === protocolName) {
            return jsonPath;
          }
        } catch { /* skip invalid JSON */ }
      }
    } catch { /* skip unreadable dirs */ }
  }

  return null;
}

/**
 * Parse and validate a protocol's `context_refresh` block (Spec 1470).
 *
 * ## Why this rejects rather than ignores
 *
 * There is no runtime schema validation anywhere in porch — `loadProtocol` is
 * `JSON.parse` plus this hand-rolled normalizer, and `protocol-schema.json` is
 * editor tooling that validates nothing at run time. So an unresolvable
 * declaration has no other layer to catch it: a boundary naming a phase the
 * protocol does not have would simply never match a transition, and the protocol
 * author would see a feature that is configured, reports no error, and silently
 * never fires.
 *
 * A context refresh that does not happen is invisible by nature — the builder
 * just keeps accumulating context — so this is the ONLY place the mistake can
 * be made loud. Every rejection names the offending value, because "invalid
 * context_refresh" sends the author back to guess which of several keys is wrong.
 *
 * @param raw   The `context_refresh` value as it appears in protocol.json
 * @param phases Already-normalized phases, used to prove each boundary resolves
 * @param protocolName For error messages
 */
function normalizeContextRefresh(
  raw: unknown,
  phases: ProtocolPhase[],
  protocolName: string,
): ContextRefreshConfig | undefined {
  // ONLY `undefined` means "omitted". An explicit `null` is a configuration
  // act that would silently do nothing, which is the same silent no-op this
  // function exists to reject — and all three schemas type this key as an
  // object, so `null` violates them too. An author who wants no refreshes omits
  // the key.
  if (raw === undefined) return undefined;

  const fail = (msg: string): never => {
    throw new Error(`Invalid protocol '${protocolName}': context_refresh ${msg}`);
  };

  if (raw === null) {
    return fail('is null; omit the key entirely to declare no refresh boundaries');
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return fail(`must be an object, got ${Array.isArray(raw) ? 'array' : typeof raw}`);
  }

  const obj = raw as Record<string, unknown>;

  // Unknown keys are rejected rather than ignored: a typo'd key
  // ("on_entry" for "on_enter") is indistinguishable from "declared nothing"
  // if we skip it, which is the silent-no-op failure this whole function exists
  // to prevent.
  const KNOWN = new Set(['on_enter', 'on_plan_phase_advance']);
  for (const key of Object.keys(obj)) {
    if (!KNOWN.has(key)) {
      return fail(`has unknown key '${key}' (expected one of: ${[...KNOWN].join(', ')})`);
    }
  }

  let on_enter: string[] | undefined;
  if (obj.on_enter !== undefined) {
    if (!Array.isArray(obj.on_enter)) {
      return fail(`on_enter must be an array of phase ids, got ${typeof obj.on_enter}`);
    }
    const phaseIds = new Set(phases.map(p => p.id));
    for (const entry of obj.on_enter) {
      if (typeof entry !== 'string') {
        return fail(`on_enter entries must be strings, got ${typeof entry}`);
      }
      if (!phaseIds.has(entry)) {
        return fail(
          `on_enter names phase '${entry}', which this protocol does not have ` +
            `(phases: ${[...phaseIds].join(', ')})`,
        );
      }
      // The protocol's FIRST phase is never transitioned INTO — `porch init`
      // sets it directly as the starting state, and every transition site moves
      // to a SUCCESSOR. So an entry boundary on it would validate cleanly and
      // then never fire: the same silent no-op rejected just above for
      // `on_plan_phase_advance`, and the reason this validator exists.
      if (entry === phases[0]?.id) {
        return fail(
          `on_enter names '${entry}', which is this protocol's first phase. A project ` +
            `STARTS there rather than transitioning into it, so the boundary could never fire`,
        );
      }
    }
    // Duplicates resolve fine but say something the author did not mean — a
    // boundary cannot fire twice on one transition. Rejecting keeps the runtime
    // in step with the schemas' `uniqueItems`, so the two cannot disagree.
    const seen = new Set<string>();
    for (const entry of obj.on_enter as string[]) {
      if (seen.has(entry)) return fail(`on_enter lists phase '${entry}' more than once`);
      seen.add(entry);
    }
    on_enter = obj.on_enter as string[];
  }

  let on_plan_phase_advance: boolean | undefined;
  if (obj.on_plan_phase_advance !== undefined) {
    if (typeof obj.on_plan_phase_advance !== 'boolean') {
      return fail(
        `on_plan_phase_advance must be a boolean, got ${typeof obj.on_plan_phase_advance}`,
      );
    }
    // A protocol with no per_plan_phase phase never advances between plan
    // phases, so `true` here is a declaration that can never fire — the exact
    // silent no-op this validator exists to reject.
    if (obj.on_plan_phase_advance && !phases.some(p => p.type === 'per_plan_phase')) {
      return fail(
        `on_plan_phase_advance is true, but this protocol has no 'per_plan_phase' phase, ` +
          `so the boundary could never fire`,
      );
    }
    on_plan_phase_advance = obj.on_plan_phase_advance;
  }

  return { on_enter, on_plan_phase_advance };
}

/** setTimeout's ceiling; a larger delay overflows and fires after 1ms. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * Validate a check's optional `timeout_ms` (#1814). Absent stays absent, so the
 * runner's 5-minute default applies. Anything but a positive integer fails
 * loudly: silently reverting to the default is the failure this key exists to fix.
 */
function parseTimeoutMs(value: unknown, where: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > MAX_TIMEOUT_MS) {
    throw new Error(
      `${where}: timeout_ms must be a positive integer of milliseconds (at most ${MAX_TIMEOUT_MS}), ` +
        `got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/**
 * Normalize protocol JSON to our simplified Protocol type
 */
function normalizeProtocol(json: unknown): Protocol {
  const obj = json as Record<string, unknown>;

  if (!obj.name || typeof obj.name !== 'string') {
    throw new Error('Invalid protocol: missing "name" field');
  }

  if (!obj.phases || !Array.isArray(obj.phases)) {
    throw new Error('Invalid protocol: missing "phases" array');
  }

  const phases: ProtocolPhase[] = obj.phases.map((p: unknown) => normalizePhase(p));

  // Set next phase based on array order (if not explicitly set)
  for (let i = 0; i < phases.length; i++) {
    if (!phases[i].next && i + 1 < phases.length) {
      phases[i].next = phases[i + 1].id;
    }
  }

  // Extract default checks
  const checks: Record<string, CheckDef> = {};
  const defaults = obj.defaults as Record<string, unknown> | undefined;
  if (defaults?.checks) {
    for (const [name, val] of Object.entries(defaults.checks as Record<string, unknown>)) {
      if (typeof val === 'string') {
        checks[name] = { command: val };
      } else if (typeof val === 'object' && val !== null && 'command' in val) {
        const checkObj = val as Record<string, unknown>;
        checks[name] = {
          command: checkObj.command as string,
          cwd: checkObj.cwd as string | undefined,
          timeout_ms: parseTimeoutMs(checkObj.timeout_ms, `Invalid protocol: check "${name}"`),
        };
      }
    }
  }

  // Also collect per-phase checks (override defaults)
  for (const phase of obj.phases as Array<Record<string, unknown>>) {
    if (phase.checks && typeof phase.checks === 'object') {
      for (const [name, check] of Object.entries(phase.checks as Record<string, unknown>)) {
        if (typeof check === 'object' && check !== null && 'command' in check) {
          const checkObj = check as Record<string, unknown>;
          checks[name] = {
            command: checkObj.command as string,
            cwd: checkObj.cwd as string | undefined,
            timeout_ms: parseTimeoutMs(checkObj.timeout_ms, `Invalid protocol: check "${name}"`),
          };
        } else if (typeof check === 'string') {
          checks[name] = { command: check };
        }
      }
    }
  }

  // Extract phase_completion checks (string predicates)
  let phase_completion: Record<string, string> | undefined;
  if (obj.phase_completion && typeof obj.phase_completion === 'object') {
    phase_completion = {};
    for (const [name, val] of Object.entries(obj.phase_completion as Record<string, unknown>)) {
      if (typeof val === 'string') {
        phase_completion[name] = val;
      }
    }
  }

  return {
    name: obj.name as string,
    version: obj.version as string | undefined,
    description: obj.description as string | undefined,
    phases,
    checks,
    phase_completion,
    context_refresh: normalizeContextRefresh(obj.context_refresh, phases, obj.name as string),
  };
}

/**
 * Normalize a phase from JSON
 */
function normalizePhase(p: unknown): ProtocolPhase {
  const phase = p as Record<string, unknown>;

  if (!phase.id || typeof phase.id !== 'string') {
    throw new Error('Invalid protocol phase: missing "id"');
  }

  // Determine next phase from transition or gate
  let next: string | null | undefined;
  const transition = phase.transition as Record<string, unknown> | undefined;

  // Gate can be a string (gate name) or object { name, next }
  let gateName: string | undefined;
  if (typeof phase.gate === 'string') {
    gateName = phase.gate;
  } else if (typeof phase.gate === 'object' && phase.gate !== null) {
    const gateObj = phase.gate as Record<string, unknown>;
    gateName = gateObj.name as string | undefined;
    if (gateObj.next !== undefined) {
      next = gateObj.next as string | null;
    }
  }

  if (transition?.on_complete) {
    next = transition.on_complete as string;
  }

  // Collect check names
  const checks: string[] = [];
  if (phase.checks && typeof phase.checks === 'object') {
    checks.push(...Object.keys(phase.checks as Record<string, unknown>));
  }

  // Parse build config (for build_verify phases)
  let build: BuildConfig | undefined;
  const buildRaw = phase.build as Record<string, unknown> | undefined;
  if (buildRaw) {
    build = {
      prompt: buildRaw.prompt as string,
      artifact: buildRaw.artifact as string,
    };
  }

  // Parse verify config (for build_verify phases)
  let verify: VerifyConfig | undefined;
  const verifyRaw = phase.verify as Record<string, unknown> | undefined;
  if (verifyRaw) {
    if (verifyRaw.opt_in !== undefined && typeof verifyRaw.opt_in !== 'boolean') {
      throw new Error(`Invalid protocol phase "${phase.id}": verify "opt_in" must be true or false`);
    }
    verify = {
      type: verifyRaw.type as string,
      models: verifyRaw.models as string[],
      parallel: (verifyRaw.parallel as boolean) ?? true,
      ...(verifyRaw.opt_in === true ? { opt_in: true } : {}),
    };
  }

  // Parse a builder-run consultation (once phases). Malformed is an error, not a silent skip:
  // a dropped block would quietly render no review commands into the prompt.
  let consultation: PhaseConsultationConfig | undefined;
  const consultationRaw = phase.consultation as Record<string, unknown> | undefined;
  if (consultationRaw !== undefined) {
    const { type, models } = consultationRaw;
    if (typeof type !== 'string' || !Array.isArray(models) || !models.every(m => typeof m === 'string')) {
      throw new Error(`Invalid protocol phase "${phase.id}": consultation needs a string "type" and a "models" string array`);
    }
    // `enabled` / `parallel` are not read for a phase block. A `false` is an intent porch would
    // silently drop, so it fails here; a legacy `true` is a no-op and tolerated (older local copies
    // of RESEARCH carried one).
    for (const key of ['enabled', 'parallel'] as const) {
      if (consultationRaw[key] === false) {
        throw new Error(
          `Invalid protocol phase "${phase.id}": consultation "${key}": false is not supported — porch does not read it. ` +
            'To change or turn off a phase\'s reviewers, set porch.consultation in .codev/config.json (e.g. "none").',
        );
      }
    }
    consultation = { type, models: models as string[] };
  }

  // Parse on_complete config
  let on_complete: OnCompleteConfig | undefined;
  const onCompleteRaw = phase.on_complete as Record<string, unknown> | undefined;
  if (onCompleteRaw) {
    on_complete = {
      commit: onCompleteRaw.commit as boolean | undefined,
      push: onCompleteRaw.push as boolean | undefined,
    };
  }

  return {
    id: phase.id as string,
    name: (phase.name as string) || phase.id as string,
    type: phase.type as 'once' | 'per_plan_phase' | 'build_verify' | undefined,
    build,
    verify,
    max_iterations: (phase.max_iterations as number) ?? 8,
    on_complete,
    gate: gateName,
    consultation,
    checks: checks.length > 0 ? checks : undefined,
    next,
  };
}

// ============================================================================
// Phase Queries
// ============================================================================

/**
 * Get phase configuration by id
 */
export function getPhaseConfig(protocol: Protocol, phaseId: string): ProtocolPhase | null {
  return protocol.phases.find(p => p.id === phaseId) || null;
}

/**
 * Get the next phase after the given phase
 */
export function getNextPhase(protocol: Protocol, currentPhaseId: string): ProtocolPhase | null {
  const current = getPhaseConfig(protocol, currentPhaseId);
  if (!current || !current.next) {
    return null;
  }
  return getPhaseConfig(protocol, current.next);
}

/**
 * Get check definitions for a phase, optionally merging in .codev/config.json overrides.
 *
 * Override semantics (applied per check name):
 *   - skip: true      → check is omitted from the result
 *   - command set     → replaces the protocol's command
 *   - cwd set         → replaces the protocol's cwd
 *   - timeout_ms set  → replaces the protocol's timeout
 *
 * Unknown override names (not found in this phase's check list) are warned
 * via a chalk.yellow log line. All existing call sites that pass no overrides
 * continue to work unchanged.
 */
export function getPhaseChecks(
  protocol: Protocol,
  phaseId: string,
  overrides?: CheckOverrides
): Record<string, CheckDef> {
  const phase = getPhaseConfig(protocol, phaseId);
  if (!phase || !phase.checks) {
    return {};
  }

  // Warn about override keys that don't exist anywhere in the protocol.
  // Keys valid in other phases or phase_completion are silently accepted here.
  if (overrides) {
    const phaseNames = new Set(phase.checks);
    const allProtocolChecks = new Set([
      ...Object.keys(protocol.checks ?? {}),
      ...Object.keys(protocol.phase_completion ?? {}),
    ]);
    for (const name of Object.keys(overrides)) {
      if (phaseNames.has(name)) continue; // In this phase — normal case
      if (allProtocolChecks.has(name)) continue; // Valid elsewhere in protocol
      process.stderr.write(
        `\x1b[33m  ⚠ Unknown check override "${name}" (not found in protocol)\x1b[0m\n`
      );
    }
  }

  const result: Record<string, CheckDef> = {};
  for (const checkName of phase.checks) {
    const base = protocol.checks?.[checkName];
    if (!base) continue;

    const override = overrides?.[checkName];
    if (override) {
      if (override.skip) continue; // Omit this check
      result[checkName] = {
        command: override.command ?? base.command,
        cwd: override.cwd ?? base.cwd,
        timeout_ms:
          parseTimeoutMs(override.timeout_ms, `.codev/config.json porch.checks.${checkName}`) ??
          base.timeout_ms,
      };
    } else {
      result[checkName] = base;
    }
  }
  return result;
}

/**
 * Get gate name for a phase (if any)
 */
export function getPhaseGate(protocol: Protocol, phaseId: string): string | null {
  const phase = getPhaseConfig(protocol, phaseId);
  return phase?.gate || null;
}

/**
 * The index of the phase whose gate decides the merge (Spec 1229): the first phase carrying the
 * `pr` gate, or, for a protocol with none (MAINTAIN), its last phase. -1 for a protocol with no
 * phases.
 */
export function mergeDecidingPhaseIndex(protocol: Protocol): number {
  const prPhase = protocol.phases.findIndex((phase) => phase.gate === 'pr');
  return prPhase === -1 ? protocol.phases.length - 1 : prPhase;
}

/** A phase a finished protocol ends in. */
export function isTerminalPhase(phase: string): boolean {
  return phase === 'verified' || phase === 'complete';
}

/**
 * Decide whether a `pending` gate record is still a live ask (listing filter
 * for `porch pending`; never changes a record — approval stays a human, named act).
 *
 * Stale when:
 * - the protocol finished (`verified` / `complete`), for every gate;
 * - the project has moved past the phase that owns the gate;
 * - for the `pr` gate only: the LAST `pr_history` entry is merged (#966 reads
 *   the last entry because a merged checkpoint PR followed by a later open PR
 *   is a normal shape). Scoped to `pr` because SPIR/ASPIR records from before
 *   Spec 1229 ran verify AFTER the merge, so a merged PR must never hide such a
 *   `verify-approval`.
 *
 * Fails open: an unknown protocol, a gate the protocol does not declare, or a
 * current phase the protocol does not list (an upgrade, a custom protocol, a
 * legacy state) all keep the ask visible.
 */
export function isStalePendingGate(
  state: ProjectState,
  gateName: string,
  protocol: Protocol | null,
): boolean {
  if (state.phase === 'verified' || state.phase === 'complete') return true;
  if (gateName === 'pr') {
    const last = state.pr_history?.[state.pr_history.length - 1];
    if (last?.merged === true) return true;
  }
  if (!protocol) return false;
  const gatePhaseIndex = protocol.phases.findIndex((ph) => ph.gate === gateName);
  const currentIndex = protocol.phases.findIndex((ph) => ph.id === state.phase);
  if (gatePhaseIndex === -1 || currentIndex === -1) return false;
  return currentIndex > gatePhaseIndex;
}

/**
 * Whether the file has reached the phase whose gate decides the merge: the first phase carrying
 * the `pr` gate, or, for a protocol with none (MAINTAIN), its last phase. A PR that merged while
 * the file is still before that phase is a checkpoint PR, not the one the file stops short of.
 * A phase the protocol does not list counts as reached. One rule for `porch status`'s stranded
 * line and `porch repair`'s scope.
 */
export function mergePhaseReached(protocol: Protocol, phase: string): boolean {
  const current = protocol.phases.findIndex((ph) => ph.id === phase);
  if (current === -1) return true;
  return current >= mergeDecidingPhaseIndex(protocol);
}

/** The gate that decides the merge (`pr`, or MAINTAIN's `maintain-complete`), or null. */
export function mergeDecidingGate(protocol: Protocol): string | null {
  return protocol.phases[mergeDecidingPhaseIndex(protocol)]?.gate || null;
}

/**
 * The PR the project's merge is about: the merge-deciding gate's recorded `pr`, else the last
 * `pr_history` entry. Null with neither. One rule for the merge task, the post-merge notice and
 * `porch status`.
 */
export function mergePrOnRecord(protocol: Protocol, state: Pick<ProjectState, 'gates' | 'pr_history'>): number | null {
  const gate = mergeDecidingGate(protocol);
  return prOnRecord(gate ? state.gates[gate] : undefined, state.pr_history);
}

/** Prefix of the gate `porch.consultation: "parent"` opens in place of consult lanes (#614, #836). */
export const PHASE_REVIEW_GATE_PREFIX = 'phase-review-';

/**
 * The architect-review gate for what is being verified now: the plan phase in progress, else the
 * protocol phase. One spelling for `porch next` (which opens it), `porch approve` and `rollback`.
 */
export function phaseReviewGate(planPhaseOrPhase: string): string {
  return `${PHASE_REVIEW_GATE_PREFIX}${planPhaseOrPhase}`;
}

/**
 * The review gate for what is being verified now. `porch next` opens it and `porch done` refuses to
 * pass it unapproved, so both name it here: from the plan phase in progress in a per-plan-phase
 * phase, never from a `current_plan_phase` left over from an earlier one.
 */
export function currentPhaseReviewGate(protocol: Protocol, state: ProjectState): string {
  const planPhase = isPhased(protocol, state.phase) ? getCurrentPlanPhase(state.plan_phases) : null;
  return phaseReviewGate(planPhase?.id ?? state.phase);
}

/**
 * Check if a phase runs per plan phase
 */
export function isPhased(protocol: Protocol, phaseId: string): boolean {
  const phase = getPhaseConfig(protocol, phaseId);
  return phase?.type === 'per_plan_phase';
}

/**
 * Get checks to run when a plan phase completes (after evaluate stage).
 *
 * Accepts optional overrides from .codev/config.json:
 *   - skip: true   → condition removed from gating (does NOT auto-pass)
 *   - command set  → replaces the protocol's command string
 *
 * Note: phase_completion checks are simple string predicates, not CheckDef
 * objects. Skipping one removes that gating condition entirely.
 */
export function getPhaseCompletionChecks(
  protocol: Protocol,
  overrides?: CheckOverrides
): Record<string, string> {
  const base = protocol.phase_completion ?? {};
  if (!overrides) return base;

  // Warn about override keys that don't exist anywhere in the protocol.
  const allProtocolChecks = new Set([
    ...Object.keys(protocol.checks ?? {}),
    ...Object.keys(protocol.phase_completion ?? {}),
  ]);
  for (const name of Object.keys(overrides)) {
    if (allProtocolChecks.has(name)) continue;
    process.stderr.write(
      `\x1b[33m  ⚠ Unknown check override "${name}" (not found in protocol)\x1b[0m\n`
    );
  }

  const result: Record<string, string> = {};
  for (const [name, command] of Object.entries(base)) {
    const override = overrides[name];
    if (override?.skip) continue; // Remove this gating condition
    if (override?.command) {
      result[name] = override.command;
    } else {
      result[name] = command;
    }
  }
  return result;
}

/**
 * Check if a phase uses the build-verify cycle.
 * A phase uses build-verify if it has both build and verify configs,
 * regardless of whether type is 'build_verify' or 'per_plan_phase'.
 */
export function isBuildVerify(protocol: Protocol, phaseId: string): boolean {
  const phase = getPhaseConfig(protocol, phaseId);
  return !!(phase?.build && phase?.verify);
}

/**
 * Get build config for a phase
 */
export function getBuildConfig(protocol: Protocol, phaseId: string): BuildConfig | null {
  const phase = getPhaseConfig(protocol, phaseId);
  return phase?.build || null;
}

/**
 * Get verify config for a phase
 */
export function getVerifyConfig(protocol: Protocol, phaseId: string): VerifyConfig | null {
  const phase = getPhaseConfig(protocol, phaseId);
  return phase?.verify || null;
}

/**
 * Get the protocol's round limit for a build_verify phase (default 8).
 *
 * When a round ends with REQUEST_CHANGES and the builder has answered, porch
 * starts another round below this limit and requests the gate or moves on at
 * it. Config can override it (`porch.maxIterations`): callers that act on the
 * limit use `resolveMaxIterations` in config.ts, not this.
 */
export function getMaxIterations(protocol: Protocol, phaseId: string): number {
  const phase = getPhaseConfig(protocol, phaseId);
  return phase?.max_iterations ?? 8;
}

/**
 * Get on_complete config for a phase
 */
export function getOnCompleteConfig(protocol: Protocol, phaseId: string): OnCompleteConfig | null {
  const phase = getPhaseConfig(protocol, phaseId);
  return phase?.on_complete || null;
}

/**
 * Is this phase the one that creates the PR and runs CMAP at PR time?
 *
 * All five PR-emitting protocols (SPIR / ASPIR / PIR / AIR / BUGFIX) mark
 * their PR-creating phase with `gate: "pr"`. BUGFIX was the historical
 * exception (gateless once-phase, identified via `consultation.on === 'review'`
 * as a secondary marker) until issue #887 normalized it onto the same gate
 * shape as AIR; the single-marker invariant now holds across all bundled
 * protocols. Adding a new PR-emitting protocol means landing `gate: "pr"`
 * on its PR-creating phase.
 *
 * Used by porch to set `pr_ready_for_human` on transitions out of this phase's
 * CMAP-emitting state.
 */
export function isPrCreatingPhase(protocol: Protocol, phaseId: string): boolean {
  const phase = getPhaseConfig(protocol, phaseId);
  return phase?.gate === 'pr';
}
