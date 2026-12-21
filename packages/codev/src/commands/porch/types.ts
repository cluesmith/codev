/**
 * Porch - Protocol Orchestrator
 *
 * Simplified type definitions. Claude calls porch as a tool;
 * porch returns prescriptive instructions.
 */

// ============================================================================
// Protocol Definition Types (loaded from protocol.json)
// ============================================================================

/**
 * Build config for build_verify phases
 */
export interface BuildConfig {
  prompt: string;           // Prompt file (e.g., "specify.md")
  artifact: string;         // Artifact path pattern (e.g., "codev/specs/${PROJECT_ID}-*.md")
}

/**
 * Verify config for build_verify phases - 3-way consultation
 */
export interface VerifyConfig {
  type: string;             // Review type (e.g., "spec", "plan", "impl", "pr")
  models: string[];         // ["gemini", "codex", "claude"]
  parallel?: boolean;       // Run consultations in parallel (default: true)
  /**
   * Off unless configured (#2152). The review runs only when `.codev/config.json` names its type in
   * `porch.consultation.byProtocol.<protocol>.modelsByType` or `porch.consultation.modelsByType`,
   * and only for a project porch started under this mark (`ProjectState.opt_in_reviews`).
   */
  opt_in?: boolean;
}

/**
 * On-complete actions
 */
export interface OnCompleteConfig {
  commit?: boolean;         // Commit artifact after successful verify
  push?: boolean;           // Push after commit
}

/**
 * Phase definition in a protocol
 */
export interface ProtocolPhase {
  id: string;
  name: string;
  type?: 'once' | 'per_plan_phase' | 'build_verify';
  build?: BuildConfig;           // Build config (for build_verify phases)
  verify?: VerifyConfig;         // Verify config (for build_verify phases)
  max_iterations?: number;       // Review rounds before porch requests the gate or moves on with changes still requested (default: 8). Config `porch.maxIterations` overrides it.
  on_complete?: OnCompleteConfig; // Actions after successful verify
  gate?: string;                 // Gate name that blocks after this phase
  checks?: string[];             // Check names to run (keys into protocol.checks)
  next?: string | null;          // Next phase id, or null if terminal
  consultation?: PhaseConsultationConfig; // Builder-run review in a once phase (BUGFIX/AIR PR phase)
}

/**
 * A review the builder runs from the phase prompt, rather than one porch runs in a verify step.
 * `models` is the protocol default; `.codev/config.json` `porch.consultation` overrides it, the
 * same way it overrides a verify step's lanes. Rendered into the prompt as `{{consult_commands}}`.
 */
export interface PhaseConsultationConfig {
  type: string;     // consult review type, e.g. 'pr'
  models: string[]; // default lanes
}

/**
 * Check definition with optional working directory
 */
export interface CheckDef {
  command: string;             // Command to run (e.g., "npm run build")
  cwd?: string;               // Working directory relative to project root (e.g., "packages/codev")
  timeout_ms?: number;        // Kill the check after this long (default: 5 minutes)
}

/**
 * Per-check override from .codev/config.json porch.checks section.
 * Any or all fields may be specified; absent fields use the protocol default.
 */
export interface CheckOverride {
  command?: string;    // Replace the protocol's check command
  cwd?: string;        // Replace the protocol's working directory
  timeout_ms?: number; // Replace the protocol's timeout
  skip?: boolean;      // Omit this check entirely when true
}

/** Map of check name → override, from .codev/config.json `porch.checks` */
export type CheckOverrides = Record<string, CheckOverride>;

/**
 * Context-refresh boundaries a protocol declares (Spec 1470).
 *
 * A "boundary" is a moment porch already transitions the state machine, at which
 * a builder's context can be refreshed without losing anything: the artifacts,
 * `status.yaml`, the thread narrative and git carry the durable state, so a
 * refreshed builder re-orients from disk rather than from memory.
 *
 * Keyed by porch's OWN transition points rather than by protocol-shaped literal
 * names (`after-spec`, `before-review`). A literal name has to be mapped onto a
 * real transition somewhere, and that mapping is exactly what goes stale when a
 * protocol changes shape — leaving a boundary that can be declared but never
 * fires. Naming the transition directly removes the translation layer.
 *
 * Absent key means no refreshes, which is the default for every protocol that
 * does not opt in.
 */
export interface ContextRefreshConfig {
  /**
   * Protocol phase ids to refresh on ENTRY to.
   *
   * Entry, not exit: the spec requires the refresh to happen after the gate
   * outcome and the phase transition are durable in `status.yaml`, so a
   * refreshed builder cannot mistake "waiting at a gate" for "approved".
   */
  on_enter?: string[];
  /**
   * Refresh when advancing from one plan phase to the NEXT one.
   *
   * "Advance between", not "enter each": entering the `implement` phase IS
   * entering the first plan phase, so a per-plan-phase boundary that fired on
   * entry would fire twice in a row at that moment. Defining it as advancement
   * excludes the first plan phase by construction rather than by a dedup rule
   * somebody has to remember.
   */
  on_plan_phase_advance?: boolean;
}

/**
 * Protocol definition (loaded from protocol.json)
 */
export interface Protocol {
  name: string;
  version?: string;
  description?: string;
  phases: ProtocolPhase[];
  checks?: Record<string, CheckDef>;           // Check name -> definition
  phase_completion?: Record<string, string>; // Checks run when a plan phase completes (after evaluate)
  context_refresh?: ContextRefreshConfig;    // Boundaries at which builders refresh context (Spec 1470)
}

// ============================================================================
// Project State Types (stored in status.yaml)
// ============================================================================

/**
 * Gate status
 */
export interface GateStatus {
  status: 'pending' | 'approved';
  requested_at?: string;
  approved_at?: string;
  /** How many reviewers really ran for the phase this gate closes, and why any skipped (#2049). */
  reviewers?: string;
  /**
   * The PR this gate decides (Spec 1229, contract 1): the last `pr_history` entry when porch
   * requested the gate. Readers ask the forge for this PR's state to tell a gate still waiting on a
   * human from one its PR's merge or close has ended. Absent on gates requested with no PR on
   * record and on gates an older porch wrote; for the `pr` gate only, readers then fall back to the
   * last `pr_history` entry.
   */
  pr?: number;
}

/**
 * Plan phase status
 */
export type PlanPhaseStatus = 'pending' | 'in_progress' | 'complete' | 'skipped';

/**
 * Plan phase extracted from plan.md
 * Each plan phase is a single unit - implement, defend, evaluate happen together
 */
export interface PlanPhase {
  id: string;
  title: string;
  status: PlanPhaseStatus;
  /** Why a human dropped this phase from the approved plan (`porch skip-phase`, #1900). */
  skip_reason?: string;
  skipped_at?: string;                     // ISO timestamp of the skip
}

/**
 * Verdict from a 3-way review
 *
 * CONSULT_ERROR: Consultation failed (API key missing, network error, timeout)
 *                Not a valid review - triggers retry, not REQUEST_CHANGES
 */
export type Verdict = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT' | 'CONSULT_ERROR';

/**
 * Review result with file path
 */
export interface ReviewResult {
  model: string;
  verdict: Verdict;
  file: string;           // Path to review output file
  skipped?: string;       // Why the lane skipped instead of reviewing (#2049); absent when it ran
}

/**
 * Record of a single build-verify iteration
 */
export interface IterationRecord {
  iteration: number;
  plan_phase?: string;      // Which plan phase this belongs to (for per_plan_phase protocols)
  build_output: string;     // Path to Claude's build output file
  reviews: ReviewResult[];  // Reviews from verification
}

/**
 * Project state (stored in status.yaml)
 */
export interface ProjectState {
  id: string;
  title: string;
  protocol: string;
  phase: string;                           // Current protocol phase (e.g., "implement")
  plan_phases: PlanPhase[];                // Phases from plan.md
  current_plan_phase: string | null;       // Current plan phase id
  gates: Record<string, GateStatus>;       // Gate statuses
  iteration: number;                       // Current build-verify iteration (1-based)
  build_complete: boolean;                 // Has build finished this iteration?
  history: IterationRecord[];              // History of all iterations (for context)
  awaiting_input?: boolean;                 // Worker signaled it needs human input
  awaiting_input_output?: string;           // Output file path when AWAITING_INPUT was set (for resume guard)
  awaiting_input_hash?: string;            // SHA-256 hash of output at time of AWAITING_INPUT (for resume guard)
  context?: Record<string, string>;        // User-provided context (e.g., answers to questions)
  pr_history?: Array<{                     // PR history — one entry per stage (spec 653)
    phase: string;                         // porch phase when PR was created
    pr_number: number;
    branch: string;
    created_at: string;
    merged?: boolean;
    merged_at?: string;
  }>;
  force_advanced?: {                       // Set when a phase reaches its review round limit with changes still requested (#870, #2152)
    phase: string;                         // Protocol phase or plan phase the force-advance occurred in
    iteration: number;                     // Round at which the limit was reached
    max_iterations: number;                // The round limit (max_iterations or porch.maxIterations)
    rebuttal_file: string;                 // Basename of the latest rebuttal file preserved as audit trail
    at: string;                            // ISO timestamp
  };
  /**
   * Review rounds already on file, by phase or plan phase, when a rollback reset it (#2271). The
   * current pass's round N is written and read as iter<prior + N> (review-round.ts), so a redone
   * phase owes a new review and the old files stay on disk as a record. Absent means none.
   */
  prior_review_rounds?: Record<string, number>;
  /**
   * Canonical signal that CMAP for the PR-creating phase has completed and a
   * human reviewer is now the bottleneck. Set true the moment porch auto-requests
   * the `pr` gate (all five PR-emitting protocols carry `gate: "pr"` on their
   * PR-creating phase as of #887). Reset to false on `pr` gate approval, on
   * rollback, and when the rebuttal cycle re-enters CMAP after REQUEST_CHANGES.
   *
   * Consumers (dashboard NeedsAttentionList, VSCode tree, future surfaces) read
   * this single boolean instead of deriving "is the PR waiting?" from the
   * protocol-specific shape of state. Optional so legacy status files that
   * pre-date this field stay parseable.
   */
  pr_ready_for_human?: boolean;
  /**
   * Context-refresh boundaries offered to this project (Spec 1470, #1758).
   *
   * Appended in the SAME state write as the transition that triggered the
   * boundary, which is what makes "offered once per boundary" a property of the
   * control flow rather than a guard. A refresh is destructive (`/clear` has no
   * undo) and porch transitions can loop — #1408 reset every plan phase to
   * `pending` — so a boundary is never offered twice, whatever its outcome.
   *
   * Three facts, each written by PORCH (never by the builder):
   *   - `offered_at`: porch served the refresh task. Until one of the next two
   *     is set the boundary is OWED, and `porch next` serves the task again.
   *   - `acknowledged_at`: DONE. Set only when porch finds the receipt
   *     `afx self-refresh` leaves as it clears (its challenge, marked consumed).
   *   - `skipped_at` + `skip_reason`: SKIPPED, by `porch skip-refresh`.
   *
   * `at` is the LEGACY offer time, written before #1758 when the offer and the
   * outcome were one fact. A record carrying `at` and no `offered_at` is read
   * under that contract: consumed at the offer, never served again, outcome not
   * recorded. Its `acknowledged_at`, if any, meant "a builder asked for work
   * since", not "refreshed".
   *
   * Optional so status files predating this field stay parseable.
   */
  context_refreshes?: Array<{
    boundary: string;
    at?: string;
    offered_at?: string;
    acknowledged_at?: string;
    skipped_at?: string;
    skip_reason?: string;
  }>;
  /**
   * Set by `porch init` when the protocol the project starts with marks a review `opt_in` (#2152):
   * those reviews then run only when config names their type. Absent means the project started
   * before the mark, and its reviews keep the protocol's lanes for the project's whole life, even
   * after its branch picks up a protocol carrying the mark — so a review can never switch off
   * halfway through a plan step.
   */
  opt_in_reviews?: boolean;
  started_at: string;
  updated_at: string;
  /**
   * When the current (`phase`, `current_plan_phase`) pair began: an ISO 8601 UTC instant (Spec 2492).
   * Set by `writeState` whenever a write changes that pair, kept otherwise. Absent in state written
   * by a porch older than Spec 2492, until its next change of phase; readers then show no time,
   * never one guessed from `started_at` or `updated_at`.
   */
  phase_since?: string;
}

// ============================================================================
// Porch Next Response Types (output of `porch next`)
// ============================================================================

/**
 * Response from `porch next <id>`.
 * Tells the builder what to do next.
 */
export interface PorchNextResponse {
  status: 'tasks' | 'gate_pending' | 'complete' | 'error';
  phase: string;
  iteration: number;
  plan_phase?: string;

  /** Present when status === 'tasks' or 'gate_pending' (gate tasks are actionable) */
  tasks?: PorchTask[];

  /** Present when status === 'gate_pending' */
  gate?: string;

  /** Present when status === 'error' */
  error?: string;

  /** Present when status === 'complete' */
  summary?: string;
}

/**
 * A task for the builder to execute.
 * Claude Code creates these via TaskCreate.
 */
export interface PorchTask {
  subject: string;            // Imperative title (e.g., "Run 3-way consultation on spec")
  activeForm: string;         // Present continuous (e.g., "Running spec consultation")
  description: string;        // Full instructions for Claude to execute
  sequential?: boolean;       // If true, must complete before next task starts (default: false)
}

// ============================================================================
// Check Results
// ============================================================================

/** The stream of a check's output that a line was written to */
export type CheckStream = 'stdout' | 'stderr';

/**
 * Result of running a check
 */
export interface CheckResult {
  name: string;
  command: string;
  passed: boolean;
  output?: string;
  error?: string;
  duration_ms?: number;
  /** A failed shell check's stdout and stderr, interleaved in the order porch read them (#1853) */
  transcript?: string;
  /** The stream each line of `transcript` came from: one entry per line, in the same order (#2288) */
  transcript_streams?: CheckStream[];
  /** Where porch saved a failed shell check's full output (#1853) */
  log_path?: string;
  /** Why that output could not be saved, when it could not */
  log_error?: string;
}
