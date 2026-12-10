/**
 * Consult lane configuration — per-lane model ids and per-review-type lane selection.
 *
 * Two distinct concerns live here (spec 1286):
 *
 *  1. WHICH MODEL a lane runs — `consult.models.<lane>` / `consult.reasoningEffort.codex`.
 *  2. WHICH LANES run for a given protocol + review type — `porch.consultation.*`.
 *
 * Validation philosophy, which differs deliberately between the two value kinds:
 *
 *  - Model **ids** are NEVER validated against a local catalog. A list of known ids goes stale the
 *    day a provider ships a model, which is the exact problem this feature exists to fix. Ids are
 *    checked for *syntax* only; the provider is the sole authority on whether an id exists, and a
 *    rejection fails loudly with no fallback to a hardcoded default.
 *  - Reasoning **effort** IS validated locally, because it is a closed union shipped as a type by a
 *    dependency we pin (`ModelReasoningEffort`). That is a compile-time fact, not a remote one.
 *    The `satisfies` clause below is what keeps the two in sync: if the SDK changes the union, this
 *    file stops compiling rather than silently diverging.
 */

import { isAbsolute } from 'node:path';
import type { ModelReasoningEffort } from '@openai/codex-sdk';
import { canonicalProtocolName, listProtocolNames, listReviewTypes } from './skeleton.js';

// ---------------------------------------------------------------------------
// Lane / value spaces
// ---------------------------------------------------------------------------

/** Lanes whose model id can be configured. `hermes` is absent: `hermes chat -q` has no model selector. */
export const MODEL_CONFIGURABLE_LANES = ['claude', 'codex', 'gemini'] as const;
export type ConfigurableLane = (typeof MODEL_CONFIGURABLE_LANES)[number];

/** Lanes exposing a reasoning-effort knob. Deliberately narrower than MODEL_CONFIGURABLE_LANES. */
export const REASONING_EFFORT_LANES = ['codex'] as const;

/**
 * Accepted reasoning-effort values, bound to the SDK's union in BOTH directions.
 *
 * `satisfies` proves every value here is legal in the SDK, so a member the SDK **removes or
 * renames** is a compile error. On its own that is only half the binding, and the missing half is
 * the one that fails open: a member the SDK **adds** leaves this list a valid subset, so it still
 * compiles — and `validateReasoningEffort` then hard-rejects a value the SDK considers legal, with
 * nothing to indicate why. The spec requires drift in *either* direction to break the build.
 * (Found by codex at PR review; the original comment here claimed "adds/removes/renames" while the
 * code caught only two of the three.)
 *
 * `UncoveredEffort` closes it: it is `never` exactly when this list covers the whole union, and
 * assigning `true` to `never` is a compile error otherwise. A type-level check rather than a test,
 * because no runtime test can enumerate a union that exists only at compile time — see the circular
 * test this replaced.
 */
export const REASONING_EFFORTS = [
  'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent',
] as const satisfies readonly ModelReasoningEffort[];

type UncoveredEffort = Exclude<ModelReasoningEffort, (typeof REASONING_EFFORTS)[number]>;
const _REASONING_EFFORTS_ARE_EXHAUSTIVE: UncoveredEffort extends never ? true : never = true;
void _REASONING_EFFORTS_ARE_EXHAUSTIVE;

/** Lane names accepted in `porch.consultation.*` lists (includes hermes — it IS a review backend). */
export const VALID_LANE_NAMES = ['gemini', 'codex', 'claude', 'hermes'];

/** Whole-value special modes, accepted wherever a lane list is accepted. */
export const SPECIAL_MODES = ['none', 'parent'] as const;

/**
 * How the claude lane authenticates (`consult.claudeAuth`, #1912). An enum rather than a boolean
 * so a third mode can be added later.
 *
 * - `login` (default): the claude CLI's own login, which is the subscription for most people.
 *   `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` are withheld from the child, so a stray key in the
 *   shell or `.env` cannot silently switch billing to metered API tokens.
 * - `api-key`: those keys pass through, and at least one must be set. For CI and key-only machines.
 */
export const CLAUDE_AUTH_MODES = ['login', 'api-key'] as const;
export type ClaudeAuthMode = (typeof CLAUDE_AUTH_MODES)[number];

/**
 * Model-id syntax. Deliberately permissive: ASCII alphanumerics plus `. _ : / @ + -`, 1–200 chars,
 * not starting with `-`.
 *
 * Covers the id conventions in use across providers — dotted/namespaced
 * (`us.anthropic.claude-opus-5`), vendor-prefixed (`openai/gpt-5.6`), tagged (`gpt-5.6:latest`),
 * and suffixed (`gpt-5.6-sol`). The leading-`-` exclusion is the one hard safety requirement: the
 * gemini lane passes the id as an argv element, and a leading `-` would be parsed by `agy` as a flag.
 *
 * If a provider ever adopts a character outside this set, widen the class. That is a change to
 * SYNTAX (slow, safe) rather than to a catalog of IDS (stale immediately).
 */
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CodexPricing {
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
}

export interface ConsultLaneConfig {
  models?: Partial<Record<ConfigurableLane, string>>;
  reasoningEffort?: { codex?: ModelReasoningEffort };
  pricing?: { codex?: CodexPricing };
}

export type LaneList = string | string[];

export interface ConsultationConfig {
  models?: LaneList;
  modelsByType?: Record<string, LaneList>;
  byProtocol?: Record<string, { models?: LaneList; modelsByType?: Record<string, LaneList> }>;
}

export type ConsultMode = 'normal' | 'none' | 'parent';

export interface ResolvedLaneModel {
  /** Configured id, or undefined meaning "use the backend's own default". */
  id?: string;
  /** Dotted config key that supplied the id, for diagnostics. */
  key?: string;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function fail(message: string): never {
  throw new Error(message);
}

function quoted(values: readonly string[]): string {
  return values.map(v => `"${v}"`).join(', ');
}

/**
 * Validate a model id's syntax. Never validates existence — that is the provider's job.
 *
 * `key` is either a config path (`consult.models.codex`) or a CLI flag (`--model-id`). Only the
 * former lives in a config file, so the "in Codev config" clause is suppressed for flags — telling
 * someone their `--model-id` is invalid "in Codev config" sends them to the wrong place to fix it.
 */
export function validateModelId(id: unknown, key: string): asserts id is string {
  const location = key.startsWith('-') ? '' : ' in Codev config';
  if (typeof id !== 'string') {
    fail(`Invalid ${key}${location}: expected a string, got ${id === null ? 'null' : typeof id}.`);
  }
  if (!MODEL_ID_RE.test(id)) {
    fail(
      `Invalid model id ${JSON.stringify(id)} for ${key}${location}.\n` +
      `Model ids must be 1-200 characters of letters, digits, and ". _ : / @ + -", ` +
      `and must not start with "-".\n` +
      `Note: Codev does not check whether a model exists — the provider does. This is a syntax error.`
    );
  }
}

/**
 * Reject a per-invocation model override for a lane that cannot honour it.
 *
 * Without this, `consult -m hermes --model-id foo` parses, appears in `--help`, and does exactly
 * nothing — the same "registered, documented, inert" failure this spec's own `--model-id` shipped
 * with once already. A flag that cannot take effect must say so rather than be quietly ignored.
 */
export function assertLaneAcceptsModelOverride(lane: string, flag = '--model-id'): void {
  if ((MODEL_CONFIGURABLE_LANES as readonly string[]).includes(lane)) return;
  const extra = lane === 'hermes'
    ? `\nThe "hermes" backend is invoked as \`hermes chat -q\` and exposes no model selector, ` +
      `so there is nothing for a model id to set. ` +
      `("hermes" is still valid in porch.consultation lane lists.)`
    : '';
  fail(
    `${flag} is not supported for the "${lane}" lane. ` +
    `Lanes that accept a model id: ${quoted(MODEL_CONFIGURABLE_LANES)}.${extra}`
  );
}

export function validateConsultModels(models: unknown): void {
  if (models === undefined) return;
  if (typeof models !== 'object' || models === null || Array.isArray(models)) {
    fail(`Invalid consult.models in Codev config: expected an object mapping lane -> model id.`);
  }
  for (const [lane, id] of Object.entries(models as Record<string, unknown>)) {
    if (!(MODEL_CONFIGURABLE_LANES as readonly string[]).includes(lane)) {
      const extra = lane === 'hermes'
        ? `\nThe "hermes" backend is invoked as \`hermes chat -q\` and exposes no model selector, ` +
          `so configuring a model for it would silently do nothing. ` +
          `("hermes" is still valid in porch.consultation lane lists.)`
        : '';
      fail(
        `Unknown lane "${lane}" in consult.models. ` +
        `Lanes that accept a model id: ${quoted(MODEL_CONFIGURABLE_LANES)}.${extra}`
      );
    }
    validateModelId(id, `consult.models.${lane}`);
  }
}

export function validateReasoningEffort(effort: unknown): void {
  if (effort === undefined) return;
  if (typeof effort !== 'object' || effort === null || Array.isArray(effort)) {
    fail(`Invalid consult.reasoningEffort in Codev config: expected an object mapping lane -> effort.`);
  }
  for (const [lane, value] of Object.entries(effort as Record<string, unknown>)) {
    if (!(REASONING_EFFORT_LANES as readonly string[]).includes(lane)) {
      fail(
        `Unknown lane "${lane}" in consult.reasoningEffort. ` +
        `Only ${quoted(REASONING_EFFORT_LANES)} exposes a reasoning-effort setting.\n` +
        `(This key space is narrower than consult.models', which also accepts ` +
        `${quoted(MODEL_CONFIGURABLE_LANES.filter(l => l !== 'codex'))}.)`
      );
    }
    if (typeof value !== 'string' || !(REASONING_EFFORTS as readonly string[]).includes(value)) {
      fail(
        `Invalid consult.reasoningEffort.${lane} value ${JSON.stringify(value)}. ` +
        `Valid values: ${quoted(REASONING_EFFORTS)}.`
      );
    }
  }
}

/**
 * `consult.codexPath` — run this codex binary instead of the CLI bundled with the SDK (#1880).
 *
 * Syntax only, at load time. Whether the binary actually runs is checked when the codex lane
 * starts, and a failure there is fatal: there is no fallback to the bundled CLI.
 */
export function validateCodexPath(codexPath: unknown): void {
  if (codexPath === undefined) return;
  if (typeof codexPath !== 'string' || !isAbsolute(codexPath)) {
    fail(
      `Invalid consult.codexPath in Codev config: expected an absolute path to a codex binary ` +
      `(e.g. the output of \`which codex\`), got ${JSON.stringify(codexPath)}.`
    );
  }
}

/** `consult.claudeAuth` — which credential the claude lane bills (#1912). See CLAUDE_AUTH_MODES. */
export function validateClaudeAuth(claudeAuth: unknown): void {
  if (claudeAuth === undefined) return;
  if (typeof claudeAuth !== 'string' || !(CLAUDE_AUTH_MODES as readonly string[]).includes(claudeAuth)) {
    fail(
      `Invalid consult.claudeAuth in Codev config: got ${JSON.stringify(claudeAuth)}. ` +
      `Valid values: ${quoted(CLAUDE_AUTH_MODES)}. "login" (the default) uses your claude CLI ` +
      `login; "api-key" bills ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN instead.`
    );
  }
}

/**
 * `consult.claudeMaxTurns` — the claude lane's turn cap, passed to `--max-turns` (#1941). A
 * positive integer; unset → the lane's default.
 */
export function validateClaudeMaxTurns(maxTurns: unknown): void {
  if (maxTurns === undefined) return;
  if (typeof maxTurns !== 'number' || !Number.isInteger(maxTurns) || maxTurns < 1) {
    fail(
      `Invalid consult.claudeMaxTurns in Codev config: expected a positive whole number of turns, ` +
      `got ${JSON.stringify(maxTurns)}.`
    );
  }
}

/**
 * `consult.claudeMaxBudgetUsd` — the claude lane's spend cap in USD, passed to `--max-budget-usd`
 * (#1941). A positive number; unset → the lane's default.
 */
export function validateClaudeMaxBudgetUsd(maxBudgetUsd: unknown): void {
  if (maxBudgetUsd === undefined) return;
  if (typeof maxBudgetUsd !== 'number' || !Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0) {
    fail(
      `Invalid consult.claudeMaxBudgetUsd in Codev config: expected a positive number of US ` +
      `dollars, got ${JSON.stringify(maxBudgetUsd)}.`
    );
  }
}

/**
 * `consult.geminiTimeoutMinutes` — the gemini lane's time limit, passed to `agy --print-timeout`
 * (#2049). A positive number of minutes (fractions allowed); unset → the lane's default.
 */
export function validateGeminiTimeoutMinutes(minutes: unknown): void {
  if (minutes === undefined) return;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    fail(
      `Invalid consult.geminiTimeoutMinutes in Codev config: expected a positive number of minutes, ` +
      `got ${JSON.stringify(minutes)}.`
    );
  }
}

export function validatePricing(pricing: unknown): void {
  if (pricing === undefined) return;
  if (typeof pricing !== 'object' || pricing === null || Array.isArray(pricing)) {
    fail(`Invalid consult.pricing in Codev config: expected an object.`);
  }
  for (const [lane, rates] of Object.entries(pricing as Record<string, unknown>)) {
    if (lane !== 'codex') {
      fail(
        `Unknown lane "${lane}" in consult.pricing. Only "codex" needs a pricing override ` +
        `(Claude reports its own cost; the gemini/agy lane reports no usage data).`
      );
    }
    if (typeof rates !== 'object' || rates === null || Array.isArray(rates)) {
      fail(`Invalid consult.pricing.codex: expected an object with per-1M token rates.`);
    }
    const required = ['inputPer1M', 'cachedInputPer1M', 'outputPer1M'];
    const present = Object.keys(rates as Record<string, unknown>);
    const missing = required.filter(k => !present.includes(k));
    if (missing.length > 0) {
      fail(
        `Incomplete consult.pricing.codex: missing ${quoted(missing)}. ` +
        `All of ${quoted(required)} must be supplied together — defaulting any one of them to a ` +
        `stale built-in rate would reintroduce the wrong-cost problem this override exists to fix.`
      );
    }
    for (const k of required) {
      const v = (rates as Record<string, unknown>)[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        fail(`Invalid consult.pricing.codex.${k}: expected a non-negative number, got ${JSON.stringify(v)}.`);
      }
    }
  }
}

/** Validate a lane list (or a whole-value special mode) wherever one is accepted. */
export function validateLaneList(value: unknown, key: string): void {
  if (value === undefined) return;
  if (typeof value === 'string') {
    if ((SPECIAL_MODES as readonly string[]).includes(value)) return;
    if (VALID_LANE_NAMES.includes(value)) return;
    fail(
      `Invalid consultation model "${value}" in ${key}. ` +
      `Valid models: ${quoted(VALID_LANE_NAMES)}. Special modes: ${quoted(SPECIAL_MODES)}.`
    );
  }
  if (!Array.isArray(value)) {
    fail(`Invalid ${key} in Codev config: expected a lane name, an array of lane names, or ${quoted(SPECIAL_MODES)}.`);
  }
  // An empty array would validate and resolve to "zero lanes, normal mode" — a second, undocumented
  // way to spell "skip consultation". The spec gives exactly one way to say that, so reject `[]`
  // and point at it rather than silently honouring an ambiguous synonym.
  //
  // DELIBERATE ASYMMETRY: this rejection applies to USER-AUTHORED CONFIG only. The shipped
  // EXPERIMENT and SPIKE protocols declare `defaults.consultation.models: []` (with
  // `enabled: false`) to mean "this protocol runs no consultations", and that has always been
  // their meaning. Protocol JSON is a shipped artifact with established semantics; config is user
  // input where an ambiguous synonym is a usability bug. Protocol models reach
  // `resolveLaneComposition` as `protocolModels` and never pass through this validator — so
  // EXPERIMENT/SPIKE keep working. If you ever route protocol models through here, those two
  // protocols break on the day it ships.
  if (value.length === 0) {
    fail(`Invalid ${key} in Codev config: an empty list is not a valid lane selection. Use "none" to skip consultation.`);
  }
  for (const lane of value) {
    if (typeof lane !== 'string' || !VALID_LANE_NAMES.includes(lane)) {
      fail(
        `Invalid consultation model ${JSON.stringify(lane)} in ${key}. ` +
        `Valid models: ${quoted(VALID_LANE_NAMES)}. Special modes: ${quoted(SPECIAL_MODES)}.`
      );
    }
  }
}

/**
 * Validate `porch.consultation`, including the discovered key spaces for `modelsByType` and
 * `byProtocol`.
 *
 * Key-space discovery is deliberately asymmetric (see spec):
 *   - protocol names: UNION across all four resolver tiers (any visible name is runnable)
 *   - review types:   from the RESOLVED protocol.json per name only (a shadowed copy never runs)
 *
 * Discovery touches the filesystem, so it runs only when the relevant keys are actually present —
 * zero-config workspaces pay nothing.
 */
export function validateConsultationConfig(consultation: unknown, workspaceRoot: string): void {
  if (consultation === undefined) return;
  if (typeof consultation !== 'object' || consultation === null || Array.isArray(consultation)) {
    fail(`Invalid porch.consultation in Codev config: expected an object.`);
  }
  const c = consultation as ConsultationConfig;

  validateLaneList(c.models, 'porch.consultation.models');

  if (c.modelsByType !== undefined) {
    if (typeof c.modelsByType !== 'object' || c.modelsByType === null || Array.isArray(c.modelsByType)) {
      fail(`Invalid porch.consultation.modelsByType: expected an object mapping review type -> lanes.`);
    }
    const knownTypes = listReviewTypes(workspaceRoot);
    for (const [type, lanes] of Object.entries(c.modelsByType)) {
      if (!knownTypes.has(type)) {
        fail(
          `Unknown review type "${type}" in porch.consultation.modelsByType. ` +
          `Review types declared by the protocols available here: ${quoted([...knownTypes].sort())}.`
        );
      }
      validateLaneList(lanes, `porch.consultation.modelsByType.${type}`);
    }
  }

  if (c.byProtocol !== undefined) {
    if (typeof c.byProtocol !== 'object' || c.byProtocol === null || Array.isArray(c.byProtocol)) {
      fail(`Invalid porch.consultation.byProtocol: expected an object mapping protocol name -> overrides.`);
    }
    const knownProtocols = listProtocolNames(workspaceRoot);
    const seenCanonical = new Map<string, string>();

    for (const [name, overrides] of Object.entries(c.byProtocol)) {
      if (!knownProtocols.has(name)) {
        fail(
          `Unknown protocol "${name}" in porch.consultation.byProtocol. ` +
          `Protocols available here (including aliases): ${quoted([...knownProtocols].sort())}.`
        );
      }
      // An alias and its canonical name are the SAME entry. Accepting both would make review
      // cost depend on which spelling won, so it is an error rather than a silent coin flip.
      const canonical = canonicalProtocolName(workspaceRoot, name);
      const prior = seenCanonical.get(canonical);
      if (prior !== undefined && prior !== name) {
        fail(
          `porch.consultation.byProtocol contains both "${prior}" and "${name}", which are the same ` +
          `protocol ("${canonical}"). Use one spelling.`
        );
      }
      seenCanonical.set(canonical, name);

      if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) {
        fail(`Invalid porch.consultation.byProtocol.${name}: expected an object.`);
      }
      validateLaneList(overrides.models, `porch.consultation.byProtocol.${name}.models`);
      if (overrides.modelsByType !== undefined) {
        // `=== null` is load-bearing: typeof null === 'object', so without it a null slips through
        // to Object.entries() and raises a bare TypeError instead of a keyed config error.
        if (
          typeof overrides.modelsByType !== 'object' ||
          overrides.modelsByType === null ||
          Array.isArray(overrides.modelsByType)
        ) {
          fail(`Invalid porch.consultation.byProtocol.${name}.modelsByType: expected an object mapping review type -> lanes.`);
        }
        const knownTypes = listReviewTypes(workspaceRoot);
        for (const [type, lanes] of Object.entries(overrides.modelsByType)) {
          if (!knownTypes.has(type)) {
            fail(
              `Unknown review type "${type}" in porch.consultation.byProtocol.${name}.modelsByType. ` +
              `Review types declared by the protocols available here: ${quoted([...knownTypes].sort())}.`
            );
          }
          validateLaneList(lanes, `porch.consultation.byProtocol.${name}.modelsByType.${type}`);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the model id for a lane.
 *
 * Returns `{}` when unconfigured — callers keep their own hardcoded default, so zero-config
 * behavior is preserved by construction rather than by a default duplicated here.
 */
export function resolveLaneModel(
  consult: ConsultLaneConfig | undefined,
  lane: ConfigurableLane,
): ResolvedLaneModel {
  const id = consult?.models?.[lane];
  if (id === undefined) return {};
  return { id, key: `consult.models.${lane}` };
}

/** Resolve codex reasoning effort; undefined means "keep the backend's current default". */
export function resolveReasoningEffort(consult: ConsultLaneConfig | undefined): ModelReasoningEffort | undefined {
  return consult?.reasoningEffort?.codex;
}

function normalizeLaneList(value: LaneList): { models: string[]; mode: ConsultMode } {
  if (typeof value === 'string') {
    if (value === 'none') return { models: [], mode: 'none' };
    if (value === 'parent') return { models: [], mode: 'parent' };
    return { models: [value], mode: 'normal' };
  }
  return { models: value, mode: 'normal' };
}

/**
 * Resolve which lanes run, for a protocol + review type.
 *
 * Precedence (highest first):
 *   1. porch.consultation.byProtocol[P].modelsByType[T]
 *   2. porch.consultation.byProtocol[P].models
 *   3. porch.consultation.modelsByType[T]
 *   4. porch.consultation.models
 *   5. the protocol's own verify.models
 *
 * `protocol` is canonicalized so an alias key (`byProtocol.spider`) matches a project running under
 * the canonical name (`spir`) and vice versa — otherwise the key would validate and silently no-op.
 */
export function resolveLaneComposition(
  consultation: ConsultationConfig | undefined,
  protocol: string,
  reviewType: string | undefined,
  protocolModels: string[],
  workspaceRoot: string,
): { models: string[]; mode: ConsultMode } {
  const fallback = { models: protocolModels, mode: 'normal' as const };
  if (!consultation) return fallback;

  const scoped = protocolOverrides(consultation, protocol, workspaceRoot);

  const candidates: (LaneList | undefined)[] = [
    reviewType ? scoped?.modelsByType?.[reviewType] : undefined,
    scoped?.models,
    reviewType ? consultation.modelsByType?.[reviewType] : undefined,
    consultation.models,
  ];

  for (const candidate of candidates) {
    if (candidate === undefined) continue;
    return normalizeLaneList(candidate);
  }

  return fallback;
}

/** The `byProtocol` entry for a protocol, matched by canonical name so an alias key applies. */
function protocolOverrides(
  consultation: ConsultationConfig,
  protocol: string,
  workspaceRoot: string,
): { models?: LaneList; modelsByType?: Record<string, LaneList> } | undefined {
  const canonical = canonicalProtocolName(workspaceRoot, protocol);
  for (const [name, overrides] of Object.entries(consultation.byProtocol ?? {})) {
    if (canonicalProtocolName(workspaceRoot, name) === canonical) return overrides;
  }
  return undefined;
}

/**
 * Whether config names this review type for the protocol: `byProtocol[P].modelsByType[T]` or
 * `modelsByType[T]`. That is what turns on a review the protocol marks `opt_in` (#2152). The
 * protocol-wide `models` keys do not: they choose the lanes of reviews that run, and turning on
 * a review per plan step is a decision about that review type alone.
 */
export function namesReviewType(
  consultation: ConsultationConfig | undefined,
  protocol: string,
  reviewType: string,
  workspaceRoot: string,
): boolean {
  if (!consultation) return false;
  return protocolOverrides(consultation, protocol, workspaceRoot)?.modelsByType?.[reviewType] !== undefined ||
    consultation.modelsByType?.[reviewType] !== undefined;
}
