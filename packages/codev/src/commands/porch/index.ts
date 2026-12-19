/**
 * Porch - Protocol Orchestrator
 *
 * Claude calls porch as a tool; porch returns prescriptive instructions.
 * All commands produce clear, actionable output.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import chalk from 'chalk';
import type { ProjectState, Protocol, PlanPhase } from './types.js';
import { ESTIMATE_VALUES, parseEstimateArg, readEstimate, writeEstimate } from '../../lib/builder-estimate.js';
import {
  stalledRefreshes,
  owedRefresh,
  owedRefreshes,
  offeredAt,
  refreshOutcome,
  shouldRefresh,
  declaresEnter,
  declaresPlanPhaseAdvance,
  enterBoundary,
  planPhaseBoundary,
} from './context-refresh.js';
import {
  listAllProjects,
  readState,
  writeStateAndCommit,
  createInitialState,
  findStatusPath,
  getArtifactRoot,
  getProjectDir,
  getStatusPath,
  detectProjectId,
  resolveProjectId,
  resolveArtifactBaseName,
} from './state.js';
import {
  loadProtocol,
  getPhaseConfig,
  getNextPhase,
  getPhaseChecks,
  getPhaseGate,
  isStalePendingGate,
  isTerminalPhase,
  mergePhaseReached,
  mergePrOnRecord,
  PHASE_REVIEW_GATE_PREFIX,
  phaseReviewGate,
  currentPhaseReviewGate,
  isPhased,
  isBuildVerify,
  getVerifyConfig,
} from './protocol.js';
import {
  findPlanFile,
  extractPlanPhases,
  getCurrentPlanPhase,
  getNextPlanPhase,
  getPhaseContent,
  allPlanPhasesComplete,
  skipPlanPhase,
} from './plan.js';
import { getResolver, LocalResolver, type ArtifactResolver } from './artifacts.js';
import { promptRendersConsultCommands } from './prompts.js';
import {
  runPhaseChecks,
  formatCheckResults,
  allChecksPassed,
  type CheckEnv,
  type CheckLogTarget,
} from './checks.js';
import { loadCheckOverrides, resolveConsultationModels, resolveVerifyLanes } from './config.js';
import { parseLaneSkip, formatReviewerCount } from './verdict.js';
import { findReviewFiles, latestReviewFileThisPass, reviewRoundNumber, reviewRoundsOnFile } from './review-round.js';
import { notifyTerminal, gateApprovedMessage, gateNoticeCommand } from './notify.js';
import { requestGate } from './gate-request.js';
import { repair, repairApply } from './repair.js';
import {
  VERIFY_NOT_REQUESTED,
  VERIFY_PHASE,
  hasVerifyPhase,
  verifyAsked,
  verifyFinishedRefusal,
  verifyGate,
  verifyLine,
} from './verify-outcome.js';
import { gateEnded, gatePrNumber, prStateLine, prStateWords, type PrState } from '../../lib/pr-state.js';
import { readPrState, readPrStates } from '../../lib/pr-state-read.js';
import { loadConfig } from '../../lib/config.js';
import { porchAutoOpenEnabled } from '../../lib/real-io.js';
import { version } from '../../version.js';

// ============================================================================
// Output Helpers
// ============================================================================

function header(text: string): string {
  const line = '═'.repeat(50);
  return `${line}\n  ${text}\n${line}`;
}

function section(title: string, content: string): string {
  return `\n${chalk.bold(title)}:\n${content}`;
}

/**
 * Where a failed check's full output is saved (#1853): `checks/` beside the
 * project's status.yaml, one file per failed run.
 */
function checkLogTarget(statusPath: string, state: ProjectState): CheckLogTarget {
  return {
    dir: path.join(path.dirname(statusPath), 'checks'),
    phase: state.current_plan_phase ? `${state.phase}-${state.current_plan_phase}` : state.phase,
  };
}

/**
 * Return a resolver scoped to `artifactRoot` when it differs from the caller's
 * cwd-rooted resolver. The incoming `resolver` is typically built from
 * `process.cwd()` (the main workspace), but `findStatusPath` may resolve a
 * project to a builder worktree under `.builders/`. Checks like `plan_exists`
 * must read from that worktree, not from the main tree (bugfix #676).
 *
 * For the LOCAL backend we rebuild the resolver against `artifactRoot` so file
 * lookups point at `<artifactRoot>/codev/...`. For other backends (e.g. CLI)
 * artifact location is already independent of the filesystem, so we keep the
 * caller's resolver.
 */
function scopeResolver(
  workspaceRoot: string,
  artifactRoot: string,
  resolver?: ArtifactResolver,
): ArtifactResolver | undefined {
  if (artifactRoot === workspaceRoot) return resolver;
  // Only rebuild if the existing resolver is a LocalResolver (path-dependent).
  if (resolver && !(resolver instanceof LocalResolver)) return resolver;
  return getResolver(workspaceRoot, artifactRoot);
}

/**
 * Log override/skip notices before running checks.
 * Only emits output when overrides are actually in use.
 * @param phaseCheckNames - original check names from the protocol phase
 * @param resolvedChecks - checks after applying overrides (skipped ones absent)
 * @param overrides - raw override map from .codev/config.json (null if not configured)
 */
export function logCheckOverrides(
  phaseCheckNames: string[],
  resolvedChecks: Record<string, import('./types.js').CheckDef>,
  overrides: import('./types.js').CheckOverrides | null
): void {
  if (!overrides) return;

  for (const name of phaseCheckNames) {
    const override = overrides[name];
    if (!override) continue;

    if (override.skip) {
      console.log(chalk.yellow(`  ⚠ Check "${name}" skipped (.codev/config.json)`));
    } else if (override.command || override.cwd || override.timeout_ms !== undefined) {
      const parts: string[] = [];
      if (override.command) parts.push(resolvedChecks[name]?.command ?? override.command);
      if (override.cwd) parts.push(`cwd: ${override.cwd}`);
      if (override.timeout_ms !== undefined) parts.push(`timeout: ${override.timeout_ms}ms`);
      console.log(chalk.yellow(`  ⚠ Check "${name}" overridden: ${parts.join(', ')}`));
    }
  }
}

// ============================================================================
// Commands
// ============================================================================

/** Bounds on the forge reads `porch pending` and `porch status` make (Spec 1229, contract 3). */
export const PR_READ_TIMEOUT_MS = 10_000;
export const PENDING_FORGE_CONCURRENCY = 4;
export const PENDING_FORGE_DEADLINE_MS = 30_000;

/** What `porch status` learns from its one forge read (Spec 1229). */
interface StatusPrRead {
  /** The current phase's gate, or null. */
  gate: string | null;
  /** The PR that gate decides, from the file (`gatePrNumber`). */
  gatePr: number | null;
  /** The PR read and the forge's answer, or null when no read was made. */
  read: { pr: number; state: PrState } | null;
  /** Contract 2's verdict on the current gate; null when the phase has no gate. */
  gateWaiting: boolean | null;
  /** The gate is pending and requested, and its PR's state ended it. */
  gateEndedByPr: boolean;
  /** A non-terminal file whose PR on record merged after the file reached its merge phase. */
  stranded: boolean;
}

/**
 * The one forge read `porch status` makes, and what follows from it. A read is made when the
 * current gate is pending, requested and tied to a PR (that PR), or else when the file is not
 * terminal and has a PR on record (that PR, to tell a stranded file). A project with neither
 * costs nothing.
 */
async function readStatusPr(workspaceRoot: string, state: ProjectState, protocol: Protocol): Promise<StatusPrRead> {
  const gate = getPhaseGate(protocol, state.phase);
  const gateRecord = gate ? state.gates[gate] : undefined;
  const requested = gateRecord?.status === 'pending' && Boolean(gateRecord.requested_at);
  const gatePr = gate ? gatePrNumber(gate, gateRecord, state.pr_history) : null;
  const terminal = isTerminalPhase(state.phase);
  const recordedPr = mergePrOnRecord(protocol, state);
  const readPr = requested && gatePr !== null ? gatePr : terminal ? null : recordedPr;
  const read = readPr === null
    ? null
    : { pr: readPr, state: await readPrState(readPr, { workspaceRoot, cwd: workspaceRoot, timeoutMs: PR_READ_TIMEOUT_MS }) };
  const gateEndedByPr = requested && gate !== null && read !== null && read.pr === gatePr
    && gateEnded(gate, gateRecord?.requested_at, read.state);
  return {
    gate,
    gatePr,
    read,
    gateWaiting: gate ? requested && !gateEndedByPr : null,
    gateEndedByPr,
    stranded: !terminal && read !== null && read.pr === recordedPr && read.state.state === 'merged'
      && mergePhaseReached(protocol, state.phase),
  };
}

/**
 * porch status <id> [--json]
 * Shows current state and prescriptive next steps.
 *
 * `--json`: emits a single-line JSON object with the project's current state
 * and gate status, suppressing all human-readable output. Consumed by the
 * VSCode Needs Attention view (Issue 691) and any other tooling that needs
 * structured access to gate state.
 *
 * JSON shape:
 *   {
 *     "id": string,
 *     "title": string,
 *     "protocol": string,
 *     "phase": string,
 *     "iteration": number,
 *     "build_complete": boolean,
 *     "gate": string | null,
 *     "gate_status": "pending" | "approved" | null,
 *     "gate_requested_at": string | null,   // ISO timestamp
 *     "gate_approved_at": string | null     // ISO timestamp
 *   }
 *
 * `--json` also carries the Spec 1470 refresh fields: `context_refreshes` (the
 * full history as recorded: `boundary`, `offered_at`, then `acknowledged_at` when
 * done or `skipped_at` + `skip_reason` when skipped; a record from before #1758
 * carries `at` instead of `offered_at` and no outcome), `unacknowledged_refreshes`
 * (boundaries offered and still owed, any age, each `{ boundary, at }` with `at`
 * the offer time), and `stalled_refreshes` (those owed past the grace period,
 * each with `ageMs`).
 * Fields are ADDED; nothing pre-existing is removed or retyped.
 *
 * Spec 1229 adds the gate's PR, from the same single forge read the human
 * output makes (`readStatusPr`): `gate_pr` (the PR the gate decides, from the
 * file, or null), `gate_pr_state` (`open` | `merged` | `closed` |
 * `not checked`, or null when that PR was not read), `gate_pr_reason` (only
 * with `not checked`), and `gate_waiting` (contract 2's verdict, or null when
 * the phase has no gate). `gate_status` is still the file's word. It also adds
 * `verify`: for a protocol with a `verify` phase, the verify line the human
 * output prints after `verify: ` (`asked — <reason>`, `not asked (…)`, or the
 * recorded outcome); null for any other protocol.
 */
export async function status(
  workspaceRoot: string,
  projectId: string,
  resolver?: ArtifactResolver,
  options?: { json?: boolean },
): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) {
    if (options?.json) {
      console.error(`Project ${projectId} not found.`);
      process.exit(1);
    }
    throw new Error(`Project ${projectId} not found.\nRun 'porch init' to create a new project.`);
  }

  const state = readState(statusPath);
  const protocol = loadProtocol(workspaceRoot, state.protocol);
  const phaseConfig = getPhaseConfig(protocol, state.phase);

  const prRead = await readStatusPr(workspaceRoot, state, protocol);

  if (options?.json) {
    const gateName = getPhaseGate(protocol, state.phase);
    const gateStatus = gateName ? state.gates[gateName] : undefined;
    const gatePrState = prRead.read !== null && prRead.read.pr === prRead.gatePr ? prRead.read.state : null;
    const out = {
      id: state.id,
      title: state.title,
      protocol: state.protocol,
      phase: state.phase,
      iteration: state.iteration,
      build_complete: state.build_complete,
      gate: gateName ?? null,
      gate_status: gateStatus?.status ?? null,
      gate_requested_at: gateStatus?.requested_at ?? null,
      gate_approved_at: gateStatus?.approved_at ?? null,
      // Spec 1470. Fields ADDED, none removed or retyped, so existing consumers
      // (dashboard, VS Code tree) keep parsing unchanged.
      context_refreshes: state.context_refreshes ?? [],
      // Owed: offered, neither done nor skipped (#1758). Same key and item shape.
      unacknowledged_refreshes: owedRefreshes(state),
      stalled_refreshes: stalledRefreshes(state, Date.now()),
      // #2152: added, like the fields above. Null for a protocol with no plan-step review.
      review_per_step: planStepReviewShape(workspaceRoot, state, protocol),
      // Spec 1229: added, like the fields above.
      gate_pr: prRead.gatePr,
      gate_pr_state: gatePrState?.state ?? null,
      ...(gatePrState?.state === 'not checked' ? { gate_pr_reason: gatePrState.reason } : {}),
      gate_waiting: prRead.gateWaiting,
      // Spec 1229, contract 6: the verify line, after `verify: `; null with no verify phase.
      verify: verifyLine(state, protocol),
    };
    process.stdout.write(JSON.stringify(out) + '\n');
    return;
  }

  // Header
  console.log('');
  console.log(header(`PROJECT: ${state.id} - ${state.title}`));
  console.log(`  PROTOCOL: ${state.protocol}`);
  console.log(`  PHASE: ${state.phase} (${phaseConfig?.name || (isTerminalPhase(state.phase) ? 'complete' : 'unknown')})`);
  const verify = verifyLine(state, protocol);
  if (verify !== null) console.log(`  verify: ${verify}`);
  // Spec 2458: the builder's own estimate, beside porch's state, never part of it.
  const estimate = readEstimate(path.dirname(statusPath));
  console.log(`  estimate: ${estimate ? `${estimate.estimate}% (set ${estimate.setAt})` : 'not set'}`);
  const stepReview = planStepReviewShape(workspaceRoot, state, protocol);
  if (stepReview) console.log(`  REVIEW PER STEP: ${stepReview}`);

  // For phased protocols, show plan phase status. Keep showing it after
  // implement when a phase was skipped, so the drop and its reason stay
  // visible once the project has moved on to review (#1900).
  const hasSkipped = state.plan_phases.some(p => p.status === 'skipped');
  if (state.plan_phases.length > 0 && (isPhased(protocol, state.phase) || hasSkipped)) {
    console.log('');
    console.log(chalk.bold('PLAN PHASES:'));
    console.log('');

    // Status icons
    const icon = (status: string) => {
      switch (status) {
        case 'verified': return chalk.green('✓');
        case 'complete': return chalk.green('✓'); // backward compat
        case 'in_progress': return chalk.yellow('►');
        case 'skipped': return chalk.gray('⊘');
        default: return chalk.gray('○');
      }
    };

    // Show phases
    for (const phase of state.plan_phases) {
      const isCurrent = phase.status === 'in_progress';
      const prefix = isCurrent ? chalk.cyan('→ ') : '  ';
      const title = isCurrent ? chalk.bold(phase.title) : phase.title;

      const skipped = phase.status === 'skipped' ? chalk.gray(` (skipped: ${phase.skip_reason ?? 'no reason recorded'})`) : '';
      console.log(`${prefix}${icon(phase.status)} ${phase.id}: ${title}${skipped}`);
    }
  }

  // Context refreshes (Spec 1470). Shown for any protocol that has them, not
  // only phased ones — a boundary can fire on entering `plan` too.
  const refreshes = state.context_refreshes ?? [];
  if (refreshes.length > 0) {
    const stalled = stalledRefreshes(state, Date.now());
    console.log('');
    console.log(chalk.bold('CONTEXT REFRESHES:'));
    console.log('');
    for (const r of refreshes) {
      // Four states (#1758): done, skipped, owed (in flight or stalled), and a
      // record from before porch kept outcomes, which it cannot call either.
      const outcome = refreshOutcome(r);
      const offered = chalk.gray(`offered ${offeredAt(r) ?? '(no time recorded)'}`);
      let line: string;
      if (outcome === 'done') {
        line = `${chalk.green('✓')} ${r.boundary}  ${offered}${chalk.gray(`, done ${r.acknowledged_at}`)}`;
      } else if (outcome === 'skipped') {
        line = `${chalk.gray('⊘')} ${r.boundary}  ${offered}${chalk.gray(`, skipped ${r.skipped_at}`)}` +
          chalk.gray(` (skipped: ${r.skip_reason ?? 'no reason recorded'})`);
      } else if (outcome === 'owed') {
        // Owed is not a fault while a healthy refresh is in flight; past the
        // grace period it is.
        const isStalled = stalled.some(sr => sr.boundary === r.boundary);
        line = isStalled
          ? `${chalk.yellow('!')} ${r.boundary}  ${offered}${chalk.yellow('  ← still owed: not refreshed, or cleared and not back')}`
          : `${chalk.cyan('…')} ${r.boundary}  ${offered}${chalk.cyan('  ← owed: porch next serves it until done or skipped')}`;
      } else {
        line = `${chalk.gray('?')} ${r.boundary}  ${offered}${chalk.gray(', outcome not recorded (recorded by an older porch)')}`;
      }
      console.log(`  ${line}`);
    }

    if (stalled.length > 0) {
      // The unattended failure this whole field exists to surface: the builder
      // cleared and nothing came back. Say what to do, because the person
      // reading this is not necessarily the person who built the feature.
      console.log('');
      console.log(
        chalk.yellow(
          `  ⚠ ${stalled.length} refresh(es) offered and still owed. Either the builder has not run ` +
            `it, or it cleared and did not return, which looks idle, not broken.`,
        ),
      );
      console.log(
        chalk.gray('    Recover with:  ') +
          `afx send <builder> "If your context was cleared, read .builder-reorient.md first. Then run porch next."`,
      );
    }
  }

  // A finished file can still carry an unsettled plan phase (older records); there is no phase
  // to complete, so no CURRENT line and no banner naming porch done (#2206).
  if (!isTerminalPhase(state.phase)) {
    const currentPlanPhase = getCurrentPlanPhase(state.plan_phases);
    if (currentPlanPhase) {
      console.log('');
      console.log(chalk.bold(`CURRENT: ${currentPlanPhase.id} - ${currentPlanPhase.title}`));

      // Show phase content from plan (via resolver if available)
      const planContent = resolver?.getPlanContent(state.id, state.title)
        ?? (() => { const p = findPlanFile(workspaceRoot, state.id, state.title); return p ? fs.readFileSync(p, 'utf-8') : null; })();
      if (planContent) {
        const phaseContent = getPhaseContent(planContent, currentPlanPhase.id);
        if (phaseContent) {
          console.log(section('FROM THE PLAN', phaseContent.slice(0, 500)));
        }
      }

      // Find the next phase name for the warning
      const nextPlanPhase = getNextPlanPhase(state.plan_phases, currentPlanPhase.id);

      console.log('');
      console.log(chalk.red.bold('╔══════════════════════════════════════════════════════════════╗'));
      console.log(chalk.red.bold('║  🛑 CRITICAL RULES                                           ║'));
      if (nextPlanPhase) {
        console.log(chalk.red.bold(`║  1. DO NOT start ${nextPlanPhase.id} until you run porch again!`.padEnd(63) + '║'));
      } else {
        console.log(chalk.red.bold('║  1. DO NOT start the next phase until you run porch again!   ║'));
      }
      console.log(chalk.red.bold('║  2. Run /compact before starting each new phase              ║'));
      console.log(chalk.red.bold('║  3. After completing this phase, run: porch done ' + state.id.padEnd(12) + '║'));
      console.log(chalk.red.bold('╚══════════════════════════════════════════════════════════════╝'));
    }
  }

  // Show checks status (apply overrides so display matches what will actually run)
  const statusOverrides = loadCheckOverrides(workspaceRoot);
  const checks = getPhaseChecks(protocol, state.phase, statusOverrides ?? undefined);
  if (Object.keys(checks).length > 0) {
    const checkLines = Object.keys(checks).map(name => `  ○ ${name} (not yet run)`);
    console.log(section('CRITERIA', checkLines.join('\n')));
  }

  // Instructions
  const { gate, read } = prRead;
  const gatePrLine = read !== null && read.pr === prRead.gatePr ? prStateLine(read.pr, read.state) : null;
  const strandedLine = prRead.stranded && read !== null
    ? `${prStateLine(read.pr, read.state)} on the forge — this file stops before the merge; porch repair lists its repair`
    : null;
  let gatePrShown = false;
  let strandedShown = false;
  if (gate && prRead.gateWaiting) {
    console.log(section('STATUS', chalk.yellow('WAITING FOR HUMAN APPROVAL')));
    console.log(`\n  Gate: ${gate}`);
    if (gatePrLine) console.log(`  ${gatePrLine}`);
    gatePrShown = gatePrLine !== null;
    console.log('  Do not proceed until gate is approved.');
    console.log(`\n  To approve: porch approve ${state.id} ${gate} --a-human-explicitly-approved-this`);
  } else if (strandedLine || (prRead.gateEndedByPr && gatePrLine)) {
    // Nothing here waits on a human: the gate's PR ended it, or the file stops before its merge.
    const lines: string[] = [];
    if (prRead.gateEndedByPr && gatePrLine) lines.push(`  Gate ${gate} is not waiting: ${gatePrLine}`);
    if (strandedLine) lines.push(`  ${strandedLine}`);
    console.log(section('STATUS', lines.join('\n')));
    gatePrShown = prRead.gateEndedByPr && gatePrLine !== null;
    strandedShown = strandedLine !== null;
  } else {
    console.log(section('INSTRUCTIONS', getInstructions(state, protocol)));
  }

  // The PR on record, when the lines above did not already show it.
  if (read !== null) {
    if (strandedLine && !strandedShown) console.log(section('PR', `  ${strandedLine}`));
    else if (!strandedLine && !gatePrShown) console.log(section('PR', `  ${prStateLine(read.pr, read.state)}`));
  }

  console.log(section('NEXT ACTION', getNextAction(state, protocol, prRead)));
  console.log('');
}

/**
 * porch check <id>
 * Runs the phase checks and reports results.
 */
export async function check(workspaceRoot: string, projectId: string, resolver?: ArtifactResolver): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) {
    throw new Error(`Project ${projectId} not found.`);
  }

  // Scope artifact reads + check cwd to the worktree that owns this status.yaml.
  // `findStatusPath` searches `.builders/*` first; resolver/cwd must match so
  // checks like `plan_exists` see files in the same worktree (bugfix #676).
  const artifactRoot = getArtifactRoot(statusPath);
  const scopedResolver = scopeResolver(workspaceRoot, artifactRoot, resolver);

  const state = readState(statusPath);
  const protocol = loadProtocol(workspaceRoot, state.protocol);
  const overrides = loadCheckOverrides(workspaceRoot);
  const phaseConfig = getPhaseConfig(protocol, state.phase);
  const phaseCheckNames = phaseConfig?.checks ?? [];
  const checks = getPhaseChecks(protocol, state.phase, overrides ?? undefined);

  if (Object.keys(checks).length === 0 && phaseCheckNames.length === 0) {
    console.log(chalk.dim('No checks defined for this phase.'));
    return;
  }

  const checkEnv: CheckEnv = { PROJECT_ID: state.id, PROJECT_TITLE: resolveArtifactBaseName(artifactRoot, state.id, state.title, scopedResolver) };

  console.log('');
  console.log(chalk.bold('RUNNING CHECKS...'));
  logCheckOverrides(phaseCheckNames, checks, overrides);
  console.log('');

  if (Object.keys(checks).length === 0) {
    console.log(chalk.dim('  (all checks skipped via .codev/config.json)'));
    console.log('');
    console.log(chalk.green('RESULT: ALL CHECKS PASSED'));
    console.log(`\n  Run: porch done ${state.id} (to advance)`);
    console.log('');
    return;
  }

  const results = await runPhaseChecks(
    checks, artifactRoot, checkEnv, undefined, scopedResolver, undefined, checkLogTarget(statusPath, state));
  console.log(formatCheckResults(results));

  console.log('');
  if (allChecksPassed(results)) {
    console.log(chalk.green('RESULT: ALL CHECKS PASSED'));
    console.log(`\n  Run: porch done ${state.id} (to advance)`);
  } else {
    console.log(chalk.red('RESULT: CHECKS FAILED'));
    console.log(`\n  Fix the failures and run: porch check ${state.id}`);
  }
  console.log('');
}

/**
 * porch done <id>
 * Advances to next phase if checks pass. Refuses if checks fail.
 */
export async function done(workspaceRoot: string, projectId: string, resolver?: ArtifactResolver, options?: { pr?: number; branch?: string; merged?: number }): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) {
    throw new Error(`Project ${projectId} not found.`);
  }

  let state = readState(statusPath);

  // --merged writes nothing (Spec 1229, S10): a merge is a fact only the forge holds, and a record
  // of it written after the merge would never reach the base. Readers ask the forge instead.
  if (options?.merged !== undefined) {
    console.log(
      `porch no longer records merges: PR #${options.merged}'s merged state is read from the forge. ` +
      'Nothing was written.',
    );
    return;
  }

  // Record-only mode: --pr writes PR metadata and exits immediately.
  // Does NOT run checks, does NOT advance the phase, does NOT mark build_complete.
  if (options?.pr !== undefined) {
    if (!options.branch) throw new Error('--pr requires --branch <name>');
    if (!state.pr_history) state.pr_history = [];
    state.pr_history.push({
      phase: state.phase,
      pr_number: options.pr,
      branch: options.branch,
      created_at: new Date().toISOString(),
    });
    await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} record PR #${options.pr}`);
    console.log(chalk.green(`Recorded PR #${options.pr} (branch: ${options.branch}) in pr_history.`));
    return;
  }

  // Idempotency for terminal state: re-running `porch done` on an already-verified
  // project must be a silent no-op, not a fresh state write + commit (#903).
  if (state.phase === 'verified') {
    console.log(chalk.dim(`Project ${state.id} already verified — nothing to do.`));
    return;
  }

  const protocol = loadProtocol(workspaceRoot, state.protocol);
  const overrides = loadCheckOverrides(workspaceRoot);
  const phaseConfig = getPhaseConfig(protocol, state.phase);
  const phaseCheckNames = phaseConfig?.checks ?? [];
  const checks = getPhaseChecks(protocol, state.phase, overrides ?? undefined);

  // Scope artifact reads + check cwd to the worktree that owns this status.yaml
  // (bugfix #676 — see check() for rationale).
  const artifactRoot = getArtifactRoot(statusPath);
  const scopedResolver = scopeResolver(workspaceRoot, artifactRoot, resolver);

  // Run checks first — but skip if the gate was just approved (approve already ran them)
  if (phaseCheckNames.length > 0) {
    const gate = getPhaseGate(protocol, state.phase);
    const gateStatus = gate ? state.gates[gate] : undefined;
    const recentlyApproved = gateStatus?.status === 'approved' && gateStatus.approved_at &&
      (Date.now() - new Date(gateStatus.approved_at).getTime()) < 60_000;

    if (recentlyApproved) {
      console.log('');
      console.log(chalk.dim('Checks skipped (gate approved <60s ago).'));
    } else {
      const checkEnv: CheckEnv = { PROJECT_ID: state.id, PROJECT_TITLE: resolveArtifactBaseName(artifactRoot, state.id, state.title, scopedResolver) };

      console.log('');
      console.log(chalk.bold('RUNNING CHECKS...'));
      logCheckOverrides(phaseCheckNames, checks, overrides);

      if (Object.keys(checks).length > 0) {
        const results = await runPhaseChecks(
          checks, artifactRoot, checkEnv, undefined, scopedResolver, undefined, checkLogTarget(statusPath, state));
        console.log(formatCheckResults(results));

        if (!allChecksPassed(results)) {
          console.log('');
          console.log(chalk.red('CHECKS FAILED. Cannot advance.'));
          console.log(`\n  Fix the failures and try again.`);
          process.exit(1);
        }
      } else {
        console.log(chalk.dim('  (all checks skipped via .codev/config.json)'));
      }
    }
  }

  // For build_verify phases: mark build as complete for verification
  if (isBuildVerify(protocol, state.phase) && !state.build_complete) {
    state.build_complete = true;
    await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${state.phase} build-complete`);
    const buildVerify = getVerifyConfig(protocol, state.phase);
    const unreviewed = buildVerify && resolveVerifyLanes(workspaceRoot, state, buildVerify).mode === 'none';
    console.log('');
    console.log(chalk.green(unreviewed ? 'BUILD COMPLETE. No consultation for this review.' : 'BUILD COMPLETE. Ready for verification.'));
    console.log(`\n  Run: porch next ${state.id} (${unreviewed ? 'to continue' : 'to get verification tasks'})`);
    return;
  }

  // Enforce verification for build_verify phases (config-aware): the current round's review, as
  // the phase's verify requires it. `porch gate` asks the same question (#2271).
  const verifyConfig = getVerifyConfig(protocol, state.phase);
  const round = currentReviewRound(workspaceRoot, state, protocol);
  if (round.open) refuseOpenReviewRound(round);
  if (round.note) console.log(chalk.dim(round.note));

  // SPIR/ASPIR verify with no ask (Spec 1229, contract 6): the human's verify-approval is asked
  // only when the architect asks. Record the skip and finish in one write; the gate is left as it
  // was, never requested and never approved, so no reader shows it and no approval is invented.
  if (state.phase === VERIFY_PHASE && verifyGate(protocol) && !verifyAsked(state, protocol)) {
    state.phase = 'verified';
    state.context = { ...state.context, verify_skip_reason: VERIFY_NOT_REQUESTED };
    await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} verify ${VERIFY_NOT_REQUESTED}; protocol complete`);
    console.log('');
    console.log(chalk.green.bold('🎉 PROTOCOL COMPLETE'));
    console.log(`\n  verify: skipped: ${VERIFY_NOT_REQUESTED} (the architect did not ask for the human's verify-approval).`);
    console.log(`\n  Run: porch next ${state.id} (for the merge task)`);
    return;
  }

  // Check for gate — auto-request if not yet requested
  const gate = getPhaseGate(protocol, state.phase);
  if (gate && state.gates[gate]?.status !== 'approved') {
    // Auto-request the gate if it hasn't been requested yet
    if (!state.gates[gate]?.requested_at) {
      const warning = requestGate(state, gate, { reviewers: phaseReviewerCount(workspaceRoot, state, protocol) ?? undefined });
      if (warning) console.error(chalk.yellow(warning));
      // Issue #872: AIR / BUGFIX pr (once-phase, gate=pr) reaches the human-review
      // bottleneck here — done auto-requests the `pr` gate. Set the canonical
      // pr-ready signal in the same write so consumers don't have to wait for
      // a subsequent state mutation to learn the PR is ready for a reviewer.
      if (gate === 'pr') {
        state.pr_ready_for_human = true;
      }
      await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${gate} gate-requested`);
    } else {
      // A builder-run review may finish after the first `done` (#2049): keep the count current.
      // A count porch cannot know, recorded before #2241, is dropped rather than repeated.
      const reviewers = phaseReviewerCount(workspaceRoot, state, protocol);
      if (reviewers !== (state.gates[gate].reviewers ?? null)) {
        if (reviewers) state.gates[gate].reviewers = reviewers;
        else delete state.gates[gate].reviewers;
        await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${gate} reviewers updated`);
      }
    }
    console.log('');
    console.log(chalk.yellow(`GATE REQUIRED: ${gate}`));
    if (state.gates[gate].reviewers) {
      console.log(`\n  Reviews: ${state.gates[gate].reviewers}`);
      console.log(`  Tell the architect: ${gateNoticeCommand(state.id, gate, state.gates[gate].reviewers)}`);
    }
    console.log(`\n  Run: porch gate ${state.id}`);
    console.log('  Wait for human approval before advancing.');
    return;
  }

  // For phased protocols: plan phase advancement requires multi-lane review.
  // The isBuildVerify block above already marked build_complete=true.
  // Redirect to porch next for verification (lane review + unanimous verdict).
  if (isPhased(protocol, state.phase) && state.plan_phases.length > 0) {
    const currentPlanPhase = getCurrentPlanPhase(state.plan_phases);
    if (currentPlanPhase && !allPlanPhasesComplete(state.plan_phases)) {
      // Say how many lanes will actually run. "3-way" was hardcoded, which stopped being true the
      // moment config could select lanes — a workspace running a 2-lane PIR was told to expect a
      // 3-way review and had no way to tell whether the third had failed or was never asked for.
      const lanes = verifyConfig ? resolveVerifyLanes(workspaceRoot, state, verifyConfig) : null;
      console.log('');
      if (lanes?.mode === 'none') {
        console.log(chalk.green('BUILD COMPLETE. No review for this plan phase.'));
        console.log(`\n  Run: porch next ${state.id} (to advance)`);
        return;
      }
      const laneCount = lanes?.models.length ?? 0;
      console.log(chalk.green(
        laneCount > 0 ? `BUILD COMPLETE. Ready for ${laneCount}-way review.` : 'BUILD COMPLETE. Ready for review.'
      ));
      console.log(`\n  Run: porch next ${state.id} (to trigger verification)`);
      return;
    }
  }

  // Advance to next protocol phase
  await advanceProtocolPhase(workspaceRoot, state, protocol, statusPath, scopedResolver);
}

/**
 * Whether each plan step gets a review, in words, for `porch status` (#2152). Null when the
 * protocol has no per-plan-phase review. Asks `resolveVerifyLanes`, the function `porch next`
 * acts on, so what status shows is what the next step does.
 */
function planStepReviewShape(workspaceRoot: string, state: ProjectState, protocol: Protocol): string | null {
  const verify = protocol.phases.find(p => p.type === 'per_plan_phase' && p.verify)?.verify;
  if (!verify) return null;
  const { models, mode, offByDefault } = resolveVerifyLanes(workspaceRoot, state, verify);
  if (offByDefault) {
    return `off, set at init (porch.consultation.byProtocol.${state.protocol}.modelsByType.${verify.type} turns it on)`;
  }
  // A project porch started before the protocol marked this review opt-in keeps it on for life.
  const legacy = verify.opt_in && !state.opt_in_reviews ? ', set at init (project started before it became opt-in)' : '';
  if (mode === 'none') return `off (porch.consultation sets "none")`;
  if (mode === 'parent') return `on${legacy}: the architect reviews each step (porch.consultation "parent")`;
  return `on${legacy}: ${models.join(', ')}`;
}

/**
 * Whether a phase's current review round is still open: what its verify requires and is not in.
 * `done` and `gate` both ask, so neither reaches a gate on a round nobody reviewed — after a
 * rollback, the rounds before it are not the current one (#2271, review-round.ts).
 *
 * Lanes resolve through the SAME resolver `porch next` uses, so the lanes demanded here are exactly
 * the lanes it emitted, and a config error surfaces instead of falling back to protocol defaults.
 * A phase with no consultation (configured "none", or an opt-in review not turned on) has nothing
 * to wait for, and a lane that skips without blocking (an unauthenticated agy) still writes its
 * review file, so it counts as in.
 */
type ReviewRound =
  | { open: false; note?: string }
  | { open: true; heading: string; detail: string; run: string };

function currentReviewRound(workspaceRoot: string, state: ProjectState, protocol: Protocol): ReviewRound {
  const verifyConfig = getVerifyConfig(protocol, state.phase);
  if (!verifyConfig) return { open: false };
  const { models, mode, offByDefault } = resolveVerifyLanes(workspaceRoot, state, verifyConfig);

  if (mode === 'none') {
    return {
      open: false,
      note: offByDefault
        ? `  (no consultation — the protocol runs "${verifyConfig.type}" reviews only when porch.consultation names them)`
        : '  (consultation skipped — configured: none)',
    };
  }

  if (mode === 'parent') {
    // The architect's review gate stands in for review files and is enforced the same way.
    // Passing it unapproved skips the review the mode exists for, and strands the gate pending
    // where porch pending and the dashboard keep showing it (#836).
    const reviewGate = currentPhaseReviewGate(protocol, state);
    if (state.gates[reviewGate]?.status !== 'approved') {
      return {
        open: true,
        heading: 'ARCHITECT REVIEW REQUIRED',
        detail: `Gate ${reviewGate} is not approved (porch.consultation: "parent").`,
        run: `porch next ${state.id} (to request it)`,
      };
    }
    return { open: false, note: `  (architect review ${reviewGate} approved — configured: parent)` };
  }

  const reviewed = new Set(findReviewFiles(getProjectDir(workspaceRoot, state.id, state.title), state, models).map(r => r.model));
  const missing = models.filter(m => !reviewed.has(m));
  if (missing.length > 0) {
    return {
      open: true,
      heading: 'VERIFICATION REQUIRED',
      detail: `${models.length}-way review not completed. Missing: ${missing.join(', ')}`,
      run: `porch next ${state.id} (to trigger verification)`,
    };
  }
  return { open: false };
}

function refuseOpenReviewRound(round: Extract<ReviewRound, { open: true }>): never {
  console.log('');
  console.log(chalk.red(round.heading));
  console.log(`\n  ${round.detail}`);
  console.log(`\n  Run: ${round.run}`);
  process.exit(1);
}

/**
 * How many of a phase's reviewers really ran, for a gate `done` requests directly — a once phase's
 * builder-run review, which no verify loop has collected (#2049). Reads each lane's latest review
 * file; a lane with none on file counts as skipped. Null when the phase runs no consultation, or
 * when porch did not hand out the commands that write those files and so cannot know (#2241).
 */
function phaseReviewerCount(workspaceRoot: string, state: ProjectState, protocol: Protocol): string | null {
  const phaseConfig = getPhaseConfig(protocol, state.phase);
  const consultation = phaseConfig?.verify ?? phaseConfig?.consultation;
  if (!consultation) return null;
  if (!phaseConfig?.verify && !promptRendersConsultCommands(workspaceRoot, state.protocol, protocol, state.phase)) {
    return null;
  }
  const { models, mode } = phaseConfig?.verify
    ? resolveVerifyLanes(workspaceRoot, state, phaseConfig.verify)
    : resolveConsultationModels(workspaceRoot, consultation.models, state.protocol, consultation.type);
  if (mode !== 'normal' || models.length === 0) return null;
  const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
  const lanes = models.map((model) => {
    const latest = latestReviewFileThisPass(projectDir, state, model);
    if (!latest) return { model, skipped: 'no review on file' };
    const skipped = parseLaneSkip(fs.readFileSync(path.join(projectDir, latest), 'utf-8'));
    return skipped !== null ? { model, skipped } : { model };
  });
  return formatReviewerCount(lanes);
}

async function advanceProtocolPhase(workspaceRoot: string, state: ProjectState, protocol: Protocol, statusPath: string, resolver?: ArtifactResolver): Promise<void> {
  const nextPhase = getNextPhase(protocol, state.phase);

  if (!nextPhase) {
    state.phase = 'verified';
    await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} protocol complete`);
    console.log('');
    console.log(chalk.green.bold('🎉 PROTOCOL COMPLETE'));
    console.log(`\n  Project ${state.id} has completed the ${state.protocol} protocol.`);
    // The final record is written and pushed; the merge comes after it (Spec 1229, contract 4).
    console.log(`\n  Run: porch next ${state.id} (it hands the merge task, or says there is none)`);
    return;
  }

  state.phase = nextPhase.id;
  state.build_complete = false;
  state.iteration = 1;

  // If entering a phased phase (implement), extract plan phases
  if (isPhased(protocol, nextPhase.id)) {
    const planContent = resolver?.getPlanContent(state.id, state.title)
      ?? (() => { const p = findPlanFile(workspaceRoot, state.id, state.title); return p ? fs.readFileSync(p, 'utf-8') : null; })();
    if (planContent) {
      state.plan_phases = extractPlanPhases(planContent);
      // extractPlanPhases already marks first phase as in_progress
      if (state.plan_phases.length > 0) {
        state.current_plan_phase = state.plan_phases[0].id;
      }
    }
  }

  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${nextPhase.id} phase-transition`);

  console.log('');
  console.log(chalk.green(`ADVANCING TO: ${nextPhase.id} - ${nextPhase.name}`));

  // If we just entered implement phase, show phase 1 info and the critical warning
  if (isPhased(protocol, nextPhase.id) && state.plan_phases.length > 0) {
    const firstPhase = state.plan_phases[0];
    const nextPlanPhase = state.plan_phases[1];

    console.log('');
    console.log(chalk.bold(`YOUR TASK: ${firstPhase.id} - "${firstPhase.title}"`));

    // Show phase content from plan (via resolver if available)
    const planContentForDisplay = resolver?.getPlanContent(state.id, state.title)
      ?? (() => { const p = findPlanFile(workspaceRoot, state.id, state.title); return p ? fs.readFileSync(p, 'utf-8') : null; })();
    if (planContentForDisplay) {
      const phaseContent = getPhaseContent(planContentForDisplay, firstPhase.id);
      if (phaseContent) {
        console.log(section('FROM THE PLAN', phaseContent.slice(0, 800)));
      }
    }

    console.log('');
    console.log(chalk.red.bold('╔══════════════════════════════════════════════════════════════╗'));
    console.log(chalk.red.bold('║  🛑 CRITICAL RULES                                           ║'));
    if (nextPlanPhase) {
      console.log(chalk.red.bold(`║  1. DO NOT start ${nextPlanPhase.id} until you run porch again!`.padEnd(63) + '║'));
    } else {
      console.log(chalk.red.bold('║  1. DO NOT start the next phase until you run porch again!   ║'));
    }
    console.log(chalk.red.bold('║  2. Run /compact before starting each new phase              ║'));
    console.log(chalk.red.bold('║  3. When phase complete, run: porch done ' + state.id.padEnd(20) + '║'));
    console.log(chalk.red.bold('╚══════════════════════════════════════════════════════════════╝'));
  }

  console.log(`\n  Run: porch status ${state.id}`);
}

/**
 * porch gate <id>
 * Requests human approval for current gate.
 */
export async function gate(workspaceRoot: string, projectId: string, resolver?: ArtifactResolver): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) {
    throw new Error(`Project ${projectId} not found.`);
  }

  const state = readState(statusPath);
  const protocol = loadProtocol(workspaceRoot, state.protocol);
  const gateName = getPhaseGate(protocol, state.phase);

  if (!gateName) {
    console.log(chalk.dim('No gate required for this phase.'));
    console.log(`\n  Run: porch done ${state.id}`);
    return;
  }

  // Mark gate as requested — not before the phase's current review round is in (#2271): a gate
  // `porch gate` requests is reached on the same terms as one `porch done` requests.
  if (!state.gates[gateName]?.requested_at) {
    const round = currentReviewRound(workspaceRoot, state, protocol);
    if (round.open) refuseOpenReviewRound(round);
    const warning = requestGate(state, gateName);
    if (warning) console.error(chalk.yellow(warning));
    await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${gateName} gate-requested`);
  }

  console.log('');
  console.log(chalk.bold(`GATE: ${gateName}`));
  console.log('');

  // Show relevant artifact and open it for review
  const artifact = getArtifactForPhase(workspaceRoot, state, resolver);
  if (artifact) {
    const fullPath = path.join(workspaceRoot, artifact);
    if (fs.existsSync(fullPath)) {
      console.log(`  Artifact: ${artifact}`);
      const config = loadConfig(workspaceRoot);
      if (config.porch?.autoOpenArtifacts !== false && porchAutoOpenEnabled()) {
        console.log('');
        console.log(chalk.cyan('  Opening artifact for human review...'));
        // Use afx open to display in annotation viewer
        const { commandLaunch } = await import('../../lib/platform/command-launch.js');
        commandLaunch().spawn('afx', ['open', fullPath], {
          stdio: 'inherit',
          detached: true
        }).unref();
      }
    }
  }

  console.log('');
  console.log(chalk.yellow('  Human approval required. STOP and wait.'));
  console.log('  Do not proceed until gate is approved.');
  console.log('');
  console.log(chalk.bold('STATUS: WAITING FOR HUMAN APPROVAL'));
  console.log('');
  console.log(chalk.dim(`  To approve: porch approve ${state.id} ${gateName} --a-human-explicitly-approved-this`));
  console.log('');
}

/**
 * porch approve <id> <gate> --a-human-explicitly-approved-this
 * Human approves a gate. Requires explicit flag to prevent automated approvals.
 */
export async function approve(
  workspaceRoot: string,
  projectId: string,
  gateName: string,
  hasHumanFlag: boolean,
  resolver?: ArtifactResolver
): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) {
    throw new Error(`Project ${projectId} not found.`);
  }

  // Scope artifact reads + check cwd to the worktree that owns this status.yaml
  // (bugfix #676 — see check() for rationale).
  const artifactRoot = getArtifactRoot(statusPath);
  const scopedResolver = scopeResolver(workspaceRoot, artifactRoot, resolver);

  const state = readState(statusPath);

  // A finished project's verify outcome is final (Spec 1229, contract 6): after a skip, approving
  // verify-approval would invent an approval no human was asked for. Re-opening is a rollback.
  if (gateName === 'verify-approval') {
    const refusal = verifyFinishedRefusal(state, loadProtocol(workspaceRoot, state.protocol), `porch approve ${state.id} verify-approval`);
    if (refusal) throw new Error(refusal);
  }

  // Convenience: for verify-approval, auto-complete porch done if build_complete is false
  if (gateName === 'verify-approval' && state.phase === 'verify' && !state.build_complete) {
    state.build_complete = true;
    await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} verify build-complete (auto)`);
  }

  // Auto-create gate entry for upgraded projects (e.g., verify-approval missing after upgrade)
  if (!state.gates[gateName]) {
    const protocol = loadProtocol(workspaceRoot, state.protocol);
    const phaseGate = getPhaseGate(protocol, state.phase);
    if (phaseGate === gateName) {
      // Gate belongs to the current phase — initialize it
      const warning = requestGate(state, gateName);
      if (warning) console.error(chalk.yellow(warning));
      await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${gateName} gate-created (upgrade)`);
    } else {
      const knownGates = Object.keys(state.gates).join(', ');
      throw new Error(`Unknown gate: ${gateName}\nKnown gates: ${knownGates || 'none'}`);
    }
  }

  if (state.gates[gateName].status === 'approved') {
    console.log(chalk.yellow(`Gate ${gateName} is already approved.`));
    return;
  }

  // Require explicit human flag
  if (!hasHumanFlag) {
    console.log('');
    console.log(chalk.red('ERROR: Human approval required.'));
    console.log('');
    console.log('  To approve, please run:');
    console.log('');
    console.log(chalk.cyan(`    porch approve ${projectId} ${gateName} --a-human-explicitly-approved-this`));
    console.log('');
    process.exit(1);
  }

  // Run phase checks before approving
  const protocol = loadProtocol(workspaceRoot, state.protocol);
  const overrides = loadCheckOverrides(workspaceRoot);
  const phaseConfig = getPhaseConfig(protocol, state.phase);
  const phaseCheckNames = phaseConfig?.checks ?? [];
  const checks = getPhaseChecks(protocol, state.phase, overrides ?? undefined);

  if (phaseCheckNames.length > 0) {
    const checkEnv: CheckEnv = { PROJECT_ID: state.id, PROJECT_TITLE: resolveArtifactBaseName(artifactRoot, state.id, state.title, scopedResolver) };

    console.log('');
    console.log(chalk.bold('RUNNING CHECKS...'));
    logCheckOverrides(phaseCheckNames, checks, overrides);

    if (Object.keys(checks).length > 0) {
      const results = await runPhaseChecks(
        checks, artifactRoot, checkEnv, undefined, scopedResolver, undefined, checkLogTarget(statusPath, state));
      console.log(formatCheckResults(results));

      if (!allChecksPassed(results)) {
        console.log('');
        console.log(chalk.red('CHECKS FAILED. Cannot approve gate.'));
        console.log(`\n  Fix the failures and try again.`);
        process.exit(1);
      }
    } else {
      console.log(chalk.dim('  (all checks skipped via .codev/config.json)'));
    }
  }

  state.gates[gateName].status = 'approved';
  state.gates[gateName].approved_at = new Date().toISOString();
  // Issue #872 / #887: human approving the pr gate means they've acted — the
  // PR is no longer waiting on a reviewer, so the pr-ready signal must go
  // false in the same write that records the approval. Clearing on
  // gate-approval covers all five PR-emitting protocols (SPIR / ASPIR / PIR /
  // AIR / BUGFIX), each of which now carries `gate: "pr"` on its PR-creating
  // phase — #887 closed the BUGFIX special case.
  if (gateName === 'pr') {
    state.pr_ready_for_human = false;
  }
  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${gateName} gate-approved`);

  // Wake the builder iff porch was invoked from OUTSIDE the builder's
  // worktree. The wake-up wakes an *idle* builder; when the builder is
  // the one running `porch approve` (the user typed feedback into the
  // builder's pane and the builder ran the command itself), it's already
  // active and the message would be echoed back as the builder's next
  // input — Claude then "responds" to its own approval message.
  //
  // workspaceRoot is process.cwd() at CLI invocation. When called from
  // inside the worktree it resolves to the same path as artifactRoot.
  const calledFromBuilderWorktree = path.resolve(workspaceRoot) === path.resolve(artifactRoot);
  if (!calledFromBuilderWorktree) {
    notifyTerminal({
      target: state.id,
      message: gateApprovedMessage(gateName),
      worktreeDir: workspaceRoot,
    });
  }

  console.log('');
  console.log(chalk.green(`Gate ${gateName} approved.`));

  // For verify-approval: auto-advance to terminal state (convenience — one command). Verify runs
  // before the merge (Spec 1229), so this record rides the PR to the base; `advanceProtocolPhase`
  // says to run `porch next` for the merge task.
  if (gateName === 'verify-approval') {
    await advanceProtocolPhase(workspaceRoot, state, protocol, statusPath, resolver);
  } else if (gateName.startsWith(PHASE_REVIEW_GATE_PREFIX)) {
    // The architect-review gate stands in for consult lanes, whose verdicts `porch next` reads.
    console.log(`\n  Run: porch next ${state.id} (to advance)`);
  } else {
    console.log(`\n  Run: porch done ${state.id} (to advance)`);
  }
  console.log('');
}

/**
 * porch verify <id> --ask "<reason>"
 * Records the architect's ask for the human's verify-approval (Spec 1229, contract 6). Accepted in
 * any phase until verify's outcome is written; the commit rides the PR to the base. Asking again
 * replaces the reason.
 */
export async function verifyAsk(workspaceRoot: string, projectId: string, reason: string): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) throw new Error(`Project ${projectId} not found.`);
  const state = readState(statusPath);
  const protocol = loadProtocol(workspaceRoot, state.protocol);
  const what = `porch verify ${state.id} --ask`;

  if (reason.trim() === '') throw new Error(`${what} refused: the reason is empty. Say why the human is asked.`);
  if (!hasVerifyPhase(protocol)) {
    throw new Error(`${what} refused: the ${state.protocol} protocol has no ${VERIFY_PHASE} phase, so there is no verify-approval to ask for.`);
  }
  const refusal = verifyFinishedRefusal(state, protocol, what);
  if (refusal) throw new Error(refusal);

  state.context = { ...state.context, verify_ask_reason: reason };
  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} verify asked: ${reason}`);
  console.log('');
  console.log(chalk.green(`verify: asked — ${reason}`));
  console.log(`\n  When verify completes, porch done ${state.id} requests verify-approval and the project waits for the human.`);
}

/**
 * porch verify <id> --skip "<reason>"
 * Finishes the verify phase without the human's verify-approval, on the human's word.
 */
export async function verifySkip(workspaceRoot: string, projectId: string, reason: string): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) throw new Error(`Project ${projectId} not found.`);
  const state = readState(statusPath);
  const protocol = loadProtocol(workspaceRoot, state.protocol);
  const what = `porch verify ${state.id} --skip`;

  if (reason.trim() === '') throw new Error(`${what} refused: the reason is empty.`);
  if (!hasVerifyPhase(protocol)) {
    throw new Error(`${what} refused: the ${state.protocol} protocol has no ${VERIFY_PHASE} phase.`);
  }
  const refusal = verifyFinishedRefusal(state, protocol, what);
  if (refusal) throw new Error(refusal);
  if (state.phase !== VERIFY_PHASE) {
    throw new Error(`${what} can only be used in the ${VERIFY_PHASE} phase (current: ${state.phase}).`);
  }

  state.phase = 'verified';
  state.context = { ...state.context, verify_skip_reason: reason };
  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} verify skipped: ${reason}`);
  console.log('');
  console.log(chalk.green(`VERIFIED (skipped): ${state.id}`));
  console.log(`  Reason: ${reason}`);
  console.log(`\n  Run: porch next ${state.id} (for the merge task)`);
}

/**
 * porch skip-refresh [id] --reason "<why>"  (#1758)
 *
 * Records the owed context refresh as SKIPPED, with the reason, so `porch next`
 * stops serving it and `porch status` shows it skipped, never done. For a
 * refresh that cannot be done (a harness with no in-session clear, a refusal
 * the builder cannot fix) or one the architect said to pass over. The builder
 * runs it; it needs no human flag, and its use is not limited: the reason is
 * the record.
 */
export async function skipRefresh(workspaceRoot: string, projectId: string, reason: string): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) throw new Error(`Project ${projectId} not found.`);
  const state = readState(statusPath);
  const what = `porch skip-refresh ${state.id}`;

  const why = reason.trim();
  if (why === '') throw new Error(`${what} refused: the reason is empty. Say why this refresh is not being done.`);
  const owed = owedRefresh(state);
  if (!owed) {
    throw new Error(`${what} refused: no context refresh is owed. Nothing was written.`);
  }

  owed.skipped_at = new Date().toISOString();
  owed.skip_reason = why;
  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} context refresh skipped at ${owed.boundary}: ${why}`);
  console.log('');
  console.log(chalk.green(`Context refresh at ${owed.boundary} recorded as skipped.`));
  console.log(`  Reason: ${why}`);
  console.log(`\n  Run: porch next ${state.id}`);
}

/** The usage line `porch progress` prints when its arguments name no figure. */
const PROGRESS_USAGE = `Usage: porch progress [id] <percent>   (percent is one of ${ESTIMATE_VALUES.join(', ')})`;

/** The figure `percent` names, or `porch progress`'s refusal of it, naming the allowed values. */
function estimateArgOrRefuse(percent: string): number {
  const value = parseEstimateArg(percent);
  if (value === null) {
    throw new Error(`porch progress refused: ${JSON.stringify(percent)} is not an estimate. ${PROGRESS_USAGE}. Nothing was written.`);
  }
  return value;
}

/**
 * porch progress [id] <percent>  (Spec 2458)
 *
 * Records the builder's own estimate of how far along its project is, in steps of ten. The
 * project is found as every porch command finds it (`findStatusPath`): in a builder's worktree its
 * own, from the main checkout the builder worktree holding it. The record is a file of porch's own
 * beside `status.yaml`, in a folder git ignores, so this commits and pushes nothing, never touches
 * `status.yaml`, and changes nothing git sees, whatever the phase. No porch command requires it.
 */
export async function progress(workspaceRoot: string, projectId: string, percent: string): Promise<void> {
  const value = estimateArgOrRefuse(percent);
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) throw new Error(`Project ${projectId} not found.`);
  const record = writeEstimate(path.dirname(statusPath), value);
  console.log(chalk.green(`Estimate recorded: ${record.estimate}% (${record.setAt})`));
}

/**
 * porch rollback <id> <phase>
 * Rewinds project to an earlier phase, clearing downstream gates and resetting build state.
 */
export async function rollback(
  workspaceRoot: string,
  projectId: string,
  targetPhase: string,
  resolver?: ArtifactResolver
): Promise<void> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) {
    throw new Error(`Project ${projectId} not found.`);
  }

  const state = readState(statusPath);
  const protocol = loadProtocol(workspaceRoot, state.protocol);

  // Validate target phase exists in protocol
  const targetConfig = getPhaseConfig(protocol, targetPhase);
  if (!targetConfig) {
    const validPhases = protocol.phases.map(p => p.id).join(', ');
    throw new Error(`Unknown phase: ${targetPhase}\nValid phases: ${validPhases}`);
  }

  // Find indices to validate rollback direction
  const currentIndex = protocol.phases.findIndex(p => p.id === state.phase);
  const targetIndex = protocol.phases.findIndex(p => p.id === targetPhase);

  // Handle completed projects (phase not in protocol phases array)
  if (state.phase === 'verified' || state.phase === 'complete') {
    // Allow rollback from complete state to any valid phase
  } else if (currentIndex === -1) {
    throw new Error(`Current phase '${state.phase}' not found in protocol.`);
  } else if (targetIndex >= currentIndex) {
    throw new Error(
      `Cannot rollback forward. Current phase: ${state.phase}, target: ${targetPhase}\n` +
      `Use 'porch done' to advance phases.`
    );
  }

  // Clear gates at or after the target phase
  for (let i = targetIndex; i < protocol.phases.length; i++) {
    const phase = protocol.phases[i];
    if (phase.gate && state.gates[phase.gate]) {
      state.gates[phase.gate] = { status: 'pending' };
    }
  }
  // Architect-review gates ("parent" consultation) are keyed by phase or plan phase, not declared
  // in the protocol. Drop every one but those of phases before the target: a stale approval would
  // let redone work advance without the architect seeing it again.
  const keptReviewGates = new Set(protocol.phases.slice(0, targetIndex).map(p => phaseReviewGate(p.id)));
  for (const name of Object.keys(state.gates)) {
    if (name.startsWith(PHASE_REVIEW_GATE_PREFIX) && !keptReviewGates.has(name)) {
      delete state.gates[name];
    }
  }

  // A recorded verify skip is verify's outcome, as an approval is: rolling back to verify or
  // before it re-opens verify, so the skip goes with the gate it stood in for (Spec 1229). An ask
  // stays: it adds a human decision, and the re-opened verify still owes it.
  const verifyIndex = protocol.phases.findIndex(p => p.id === VERIFY_PHASE);
  if (verifyIndex !== -1 && targetIndex <= verifyIndex && state.context?.verify_skip_reason !== undefined) {
    const context = { ...state.context };
    delete context.verify_skip_reason;
    state.context = context;
  }

  // The review rounds already on file for the target phase and every later one (plan phases too)
  // stop counting: each redone phase owes a new round, numbered after them, and the files stay
  // on disk as a record (#2271). Phases before the target keep theirs: they are not redone.
  const earlierPhases = new Set(protocol.phases.slice(0, targetIndex).map(p => p.id));
  const planPhasesRedone = protocol.phases.slice(targetIndex).some(p => isPhased(protocol, p.id));
  const protocolPhases = new Set(protocol.phases.map(p => p.id));
  const priorRounds = { ...state.prior_review_rounds };
  const reviewsOwed: string[] = [];
  const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
  for (const [key, round] of reviewRoundsOnFile(projectDir, state.id)) {
    const redone = protocolPhases.has(key) ? !earlierPhases.has(key) : planPhasesRedone;
    if (!redone) continue;
    priorRounds[key] = Math.max(priorRounds[key] ?? 0, round);
    reviewsOwed.push(key);
  }
  if (reviewsOwed.length > 0) state.prior_review_rounds = priorRounds;
  // In protocol order, plan phases where their phase stands, so the notice reads the same everywhere.
  const phasedIndex = protocol.phases.findIndex(p => isPhased(protocol, p.id));
  const owedOrder = (key: string) => (protocolPhases.has(key) ? protocol.phases.findIndex(p => p.id === key) : phasedIndex + 0.5);
  reviewsOwed.sort((a, b) => owedOrder(a) - owedOrder(b) || a.localeCompare(b));

  // Reset state to target phase
  const previousPhase = state.phase;
  state.phase = targetPhase;
  state.iteration = 1;
  state.build_complete = false;
  state.history = [];
  // Issue #872: rolling back past the PR-creating phase invalidates the
  // pr-ready signal — work is going backwards, so any previously-emitted
  // "ready for human" state no longer reflects reality.
  state.pr_ready_for_human = false;

  // If rolling back to a phased phase, re-extract plan phases
  if (isPhased(protocol, targetPhase)) {
    const planContent = resolver?.getPlanContent(state.id, state.title)
      ?? (() => { const p = findPlanFile(workspaceRoot, state.id, state.title); return p ? fs.readFileSync(p, 'utf-8') : null; })();
    if (planContent) {
      state.plan_phases = extractPlanPhases(planContent);
      if (state.plan_phases.length > 0) {
        state.current_plan_phase = state.plan_phases[0].id;
      } else {
        state.current_plan_phase = null;
      }
    } else {
      state.plan_phases = [];
      state.current_plan_phase = null;
    }
  } else {
    state.plan_phases = [];
    state.current_plan_phase = null;
  }

  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} rollback ${previousPhase} → ${targetPhase}`);

  console.log('');
  console.log(chalk.green(`ROLLED BACK: ${previousPhase} → ${targetPhase}`));
  console.log(`  Project: ${state.id}`);
  console.log(`  Protocol: ${state.protocol}`);
  if (reviewsOwed.length > 0) {
    const nextRounds = reviewsOwed
      .map(key => `${key} (next round: iter${reviewRoundNumber(priorRounds, key, 1)})`)
      .join(', ');
    console.log(`  Reviews owed again: ${nextRounds}.`);
    console.log('  The earlier review files stay on disk as a record and no longer count;');
    console.log('  porch next hands out the new round after the build.');
  }
  console.log(`\n  Run: porch status ${state.id}`);
  console.log('');
}

/**
 * porch skip-phase <id> <plan-phase> --reason "..." --a-human-explicitly-approved-this
 *
 * Drop one unbuilt plan phase after implement has started (#1900). Plan phases
 * are snapshotted into status.yaml on entering implement and never re-read, so
 * editing the plan cannot remove a phase; without this the dropped phase stays
 * pending and the review phase is unreachable. Human-gated because it changes
 * an approved plan. Skipping the last unsettled phase advances to the next
 * protocol phase (review).
 */
export async function skipPhase(
  workspaceRoot: string,
  projectId: string,
  planPhaseId: string,
  reason: string | undefined,
  hasHumanFlag: boolean,
): Promise<void> {
  if (!hasHumanFlag) {
    throw new Error(
      'Human approval required: skipping a plan phase changes an approved plan.\n' +
      '  Run it only after the architect relays a human\'s decision:\n' +
      `    porch skip-phase ${projectId} ${planPhaseId} --reason "..." --a-human-explicitly-approved-this`,
    );
  }
  const why = reason?.trim();
  if (!why) {
    throw new Error('--reason is required: record why this phase is being dropped from the plan.');
  }

  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) {
    throw new Error(`Project ${projectId} not found.`);
  }
  const state = readState(statusPath);
  const protocol = loadProtocol(workspaceRoot, state.protocol);
  if (!isPhased(protocol, state.phase) || state.plan_phases.length === 0) {
    throw new Error(`porch skip-phase only applies while plan phases are being implemented (current phase: ${state.phase}).`);
  }

  const wasCurrent = getCurrentPlanPhase(state.plan_phases)?.id === planPhaseId;
  const { phases, moveToReview } = skipPlanPhase(state.plan_phases, planPhaseId, why, new Date().toISOString());
  state.plan_phases = phases;
  if (wasCurrent) {
    // The in-flight build/verify cycle belonged to the dropped phase.
    state.iteration = 1;
    state.build_complete = false;
  }
  // Nobody will decide the dropped phase's architect review ("parent" consultation); left
  // pending, porch pending and the dashboard would show the builder blocked on it.
  const droppedReview = phaseReviewGate(planPhaseId);
  if (state.gates[droppedReview]?.status === 'pending') {
    delete state.gates[droppedReview];
  }

  const previousPhase = state.phase;
  if (moveToReview) {
    // Same target as the normal advance in next.ts handleVerifyApproved: 'review'
    // is hardcoded there too, because normalizePhase maps a per_plan_phase phase's
    // `transition.on_complete` (itself) to `next` — getNextPhase would loop back
    // to implement. Change the two together.
    if (!getPhaseConfig(protocol, 'review')) {
      throw new Error(`Protocol ${state.protocol} has no 'review' phase to advance to after the last plan phase; skip-phase supports SPIR/ASPIR-shaped protocols only.`);
    }
    state.phase = 'review';
    state.current_plan_phase = null;
  } else {
    state.current_plan_phase = getCurrentPlanPhase(state.plan_phases)?.id ?? null;
  }

  // A skip that hands work on (to the next plan phase, or to review) crosses the
  // same context-refresh boundary the normal advance would. skip-phase records no
  // offer for it, so porch will not serve or track that refresh; it says so here
  // instead (#1900), and the builder runs /builder-refresh on that advice.
  const crossed = moveToReview
    ? { boundary: enterBoundary(state.phase), declared: declaresEnter(protocol, state.phase) }
    : wasCurrent && state.current_plan_phase
      ? { boundary: planPhaseBoundary(state.current_plan_phase), declared: declaresPlanPhaseAdvance(protocol) }
      : null;
  const refreshDue = crossed !== null && shouldRefresh(state, crossed.declared, crossed.boundary);

  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} skip plan phase ${planPhaseId}: ${why}`);

  console.log('');
  console.log(chalk.yellow(`SKIPPED: ${planPhaseId}`));
  console.log(`  Reason: ${why}`);
  if (moveToReview) {
    console.log(chalk.green(`  All plan phases settled: ${previousPhase} → ${state.phase}`));
  } else {
    console.log(`  Current plan phase: ${state.current_plan_phase}`);
  }
  if (refreshDue && crossed) {
    console.log('');
    console.log(chalk.yellow(`  Context refresh due at \`${crossed.boundary}\`. porch next emits refresh tasks only at its own`));
    console.log(chalk.yellow('  transitions, so this skip cannot. The builder should run /builder-refresh, then porch next.'));
  }
  console.log(`\n  Run: porch next ${state.id}`);
  console.log('');
}

/**
 * porch init <protocol> <id> <name>
 * Initialize a new project.
 *
 * Idempotent: if status.yaml already exists, preserves it and reports
 * current state. This supports `afx spawn --resume` where the builder
 * may re-run `porch init` after a session restart.
 */
export async function init(
  workspaceRoot: string,
  protocolName: string,
  projectId: string,
  projectName: string
): Promise<void> {
  const protocol = loadProtocol(workspaceRoot, protocolName);
  const statusPath = getStatusPath(workspaceRoot, projectId, projectName);

  // If status.yaml already exists, preserve it (idempotent for resume)
  if (fs.existsSync(statusPath)) {
    const existingState = readState(statusPath);
    console.log('');
    console.log(chalk.yellow(`Project ${projectId}-${projectName} already exists. Preserving existing state.`));
    console.log(`  Protocol: ${existingState.protocol}`);
    console.log(`  Current phase: ${existingState.phase}`);
    if (existingState.current_plan_phase) {
      console.log(`  Plan phase: ${existingState.current_plan_phase}`);
    }
    console.log(`\n  Run: porch next ${projectId}`);
    console.log('');
    return;
  }

  // Also check if a project with this ID exists under a different name
  const existingPath = findStatusPath(workspaceRoot, projectId);
  if (existingPath) {
    const existingState = readState(existingPath);
    console.log('');
    console.log(chalk.yellow(`Project ${projectId} already exists (as ${existingState.id}-${existingState.title}). Preserving existing state.`));
    console.log(`  Protocol: ${existingState.protocol}`);
    console.log(`  Current phase: ${existingState.phase}`);
    if (existingState.current_plan_phase) {
      console.log(`  Plan phase: ${existingState.current_plan_phase}`);
    }
    console.log(`\n  Run: porch next ${projectId}`);
    console.log('');
    return;
  }

  const state = createInitialState(protocol, projectId, projectName, workspaceRoot);
  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} init ${protocolName}`);

  console.log('');
  console.log(chalk.green(`Project initialized: ${projectId}-${projectName}`));
  console.log(`  Protocol: ${protocolName}`);
  console.log(`  Starting phase: ${state.phase}`);
  console.log(`\n  Run: porch status ${projectId}`);
  console.log('');
}

// ============================================================================
// Helpers
// ============================================================================

function getInstructions(state: ProjectState, protocol: Protocol): string {
  const phase = state.phase;

  if (isTerminalPhase(phase)) {
    return `  The ${state.protocol} protocol is complete: no phase work is left.\n\n` +
      `  For the record of how it ended, run: porch next ${state.id}\n` +
      `  (while its PR is open, that is also where the merge task comes from)`;
  }

  if (isPhased(protocol, phase) && state.plan_phases.length > 0) {
    const current = getCurrentPlanPhase(state.plan_phases);
    if (current) {
      return `  You are implementing ${current.id}: "${current.title}".\n\n  Complete the work, then run: porch check ${state.id}`;
    }
  }

  const phaseConfig = getPhaseConfig(protocol, phase);
  return `  You are in the ${phaseConfig?.name || phase} phase.\n\n  When complete, run: porch done ${state.id}`;
}

function getNextAction(state: ProjectState, protocol: Protocol, prRead: StatusPrRead): string {
  if (isTerminalPhase(state.phase)) {
    return `Nothing is left to do in the protocol. Run: porch next ${state.id} for how it ended ` +
      `(or the merge task, while its PR is open).`;
  }

  const checks = getPhaseChecks(protocol, state.phase);

  const { read } = prRead;
  if (prRead.gateWaiting) {
    return chalk.yellow('Wait for human to approve the gate.');
  }
  if (prRead.stranded && read) {
    return `Nothing here waits on a human: PR #${read.pr} merged. porch repair lists this file's repair.`;
  }
  if (prRead.gateEndedByPr && read) {
    return `Gate ${prRead.gate} is not waiting: ${prStateWords(read.pr, read.state)}.`;
  }

  if (isPhased(protocol, state.phase)) {
    const current = getCurrentPlanPhase(state.plan_phases);
    if (current) {
      return `Implement ${current.title} as specified in the plan.`;
    }
  }

  if (Object.keys(checks).length > 0) {
    return `Complete the phase work, then run: porch check ${state.id}`;
  }

  return `Complete the phase work, then run: porch done ${state.id}`;
}

/**
 * porch pending
 * List all projects with gates awaiting human approval.
 * Scans both the local workspace and any builder worktrees under .builders/*.
 */
/** The hidden-record note under `porch pending`, naming each reason a record was hidden for. */
function pendingHiddenLine(fileHidden: number, prHidden: number): string | null {
  const total = fileHidden + prHidden;
  if (total === 0) return null;
  const reasons: string[] = [];
  if (fileHidden > 0) reasons.push(`${fileHidden} on finished or advanced projects`);
  if (prHidden > 0) reasons.push(`${prHidden} on merged or closed PRs`);
  return `(${total} stale pending record${total === 1 ? '' : 's'} hidden: ${reasons.join(', ')}; porch pending --all shows them)`;
}

/**
 * porch pending [--all]
 * List all projects with gates awaiting human approval.
 *
 * Projects come from `listAllProjects()`: builder worktrees first, then the
 * root copy, one entry per project id (Spec 653 — the root copy of a committed
 * status.yaml goes stale in multi-PR flows, so the worktree copy wins). Stale
 * records (see `isStalePendingGate`) are hidden and counted unless `--all`.
 *
 * Spec 1229: a gate that survives that file-only filter and is tied to a PR
 * (`gatePrNumber`) is judged by the forge's word on the PR (contract 2,
 * `gateEnded`). Each distinct PR is read once, four at a time, each read
 * bounded, the whole pass within a deadline. A gate that has ended is hidden
 * and counted with its own reason; a failed read keeps the gate listed with
 * the reason it could not be checked. `--all` lists every record as filed,
 * with no forge read.
 */
export async function pending(
  workspaceRoot: string,
  options: { all?: boolean } = {},
): Promise<void> {
  type PendingGate = {
    id: string;
    title: string;
    phase: string;
    gate: string;
    requested_at?: string;
    statusPath: string;
    /** The PR the gate decides, from the file; null when the file ties it to none. */
    pr: number | null;
    /** The forge's answer for `pr`; absent when it was not read (`--all`). */
    prState?: PrState;
  };

  const protocols = new Map<string, Protocol | null>();
  const candidates: PendingGate[] = [];
  let fileHidden = 0;

  for (const { statusPath, state } of listAllProjects(workspaceRoot)) {
    if (!protocols.has(state.protocol)) {
      let protocol: Protocol | null = null;
      try {
        protocol = loadProtocol(workspaceRoot, state.protocol);
      } catch {
        protocol = null; // unknown protocol: terminal-phase and merged rules only
      }
      protocols.set(state.protocol, protocol);
    }
    const protocol = protocols.get(state.protocol) ?? null;

    for (const [gateName, gateStatus] of Object.entries(state.gates)) {
      if (gateStatus?.status === 'pending' && gateStatus.requested_at) {
        if (!options.all && isStalePendingGate(state, gateName, protocol)) {
          fileHidden++;
          continue;
        }
        candidates.push({
          id: state.id,
          title: state.title,
          phase: state.phase,
          gate: gateName,
          requested_at: gateStatus.requested_at,
          statusPath,
          pr: gatePrNumber(gateName, gateStatus, state.pr_history),
        });
      }
    }
  }

  let results = candidates;
  let prHidden = 0;
  if (!options.all) {
    const prs = candidates.flatMap((c) => (c.pr === null ? [] : [c.pr]));
    const prStates = prs.length === 0
      ? new Map<number, PrState>()
      : await readPrStates(prs, {
        workspaceRoot,
        cwd: workspaceRoot,
        perReadMs: PR_READ_TIMEOUT_MS,
        concurrency: PENDING_FORGE_CONCURRENCY,
        deadlineMs: PENDING_FORGE_DEADLINE_MS,
      });
    results = [];
    for (const c of candidates) {
      const prState = c.pr === null ? undefined : prStates.get(c.pr);
      if (prState && gateEnded(c.gate, c.requested_at, prState)) {
        prHidden++;
        continue;
      }
      results.push({ ...c, prState });
    }
  }
  const hiddenLine = pendingHiddenLine(fileHidden, prHidden);

  console.log('');
  if (results.length === 0) {
    console.log(chalk.dim('No gates pending approval.'));
    if (hiddenLine) console.log(chalk.dim(hiddenLine));
    console.log('');
    return;
  }

  // Sort oldest-first so the longest-waiting gates surface at the top.
  results.sort((a, b) => (a.requested_at ?? '').localeCompare(b.requested_at ?? ''));

  console.log(chalk.bold(`${results.length} gate${results.length === 1 ? '' : 's'} pending approval:`));
  console.log('');
  for (const r of results) {
    console.log(`  ${chalk.cyan(r.id)} ${chalk.dim('—')} ${r.title}`);
    console.log(`    phase: ${r.phase}  gate: ${chalk.yellow(r.gate)}  requested: ${r.requested_at}`);
    if (r.pr !== null) {
      console.log(`    ${r.prState ? prStateLine(r.pr, r.prState) : `PR #${r.pr} (state not read: --all lists records as filed)`}`);
    } else if (r.gate === 'pr') {
      console.log('    (no PR on record; porch repair checks it)');
    }
    console.log(chalk.dim(`    approve: porch approve ${r.id} ${r.gate} --a-human-explicitly-approved-this`));
    console.log('');
  }
  if (hiddenLine) {
    console.log(chalk.dim(hiddenLine));
    console.log('');
  }
}

function getArtifactForPhase(workspaceRoot: string, state: ProjectState, resolver?: ArtifactResolver): string | null {
  const baseName = resolveArtifactBaseName(workspaceRoot, state.id, state.title, resolver);
  switch (state.phase) {
    case 'specify':
      return `codev/specs/${baseName}.md`;
    case 'plan':
      return `codev/plans/${baseName}.md`;
    case 'review':
      return `codev/reviews/${baseName}.md`;
    default:
      return null;
  }
}

// ============================================================================
// CLI
// ============================================================================

function printHelp(): void {
  console.log('porch - Protocol Orchestrator');
  console.log('');
  console.log('Commands:');
  console.log('  next [id]                Emit next tasks as JSON (planner mode)');
  console.log('  status [id]              Show current state and instructions');
  console.log('  check [id]               Run checks for current phase');
  console.log('  done [id]                Signal build complete (validates checks, advances)');
  console.log('  done [id] --pr N --branch NAME   Record PR creation (no phase advancement)');
  console.log('  done [id] --merged N             Writes nothing: a PR\'s merged state is read from the forge');
  console.log('  gate [id]                Request human approval');
  console.log('  pending [--all]          List gates awaiting approval across projects; gates on merged or closed PRs are hidden (--all lists every record as filed)');
  console.log('  approve <id> <gate> --a-human-explicitly-approved-this');
  console.log('  verify <id> --ask "reason"       Record the architect\'s ask for the human\'s verify-approval (SPIR/ASPIR)');
  console.log('  verify <id> --skip "reason"      In the verify phase, on the human\'s word: finish verify without verify-approval');
  console.log('  repair                   List every stranded record in this checkout, its merged PR and its repair (a dry run: writes nothing)');
  console.log('  repair --apply           On a branch cut from the base for it: commit the repairs listed, push, print the pr-create command');
  console.log('  rollback <id> <phase>    Rewind project to an earlier phase');
  console.log('  skip-phase <id> <plan-phase> --reason "..." --a-human-explicitly-approved-this');
  console.log('                           Drop one unbuilt plan phase from an approved plan');
  console.log('  skip-refresh [id] --reason "..."  Record the owed context refresh as skipped: one that cannot be done, or the architect said to pass over');
  console.log('  progress [id] <percent>  Record your own estimate of how far along the project is: 0, 10, ... 100 (commits nothing)');
  console.log('  init <protocol> <id> <name>  Initialize a new project');
  console.log('');
  console.log('Flags:');
  console.log('  -C <dir>                 Run as if porch was started in <dir> (before the command, like git -C)');
  console.log('  --version, -v            Print porch (codev) version');
  console.log('');
  console.log('Project ID is auto-detected from worktree path or when exactly one project exists.');
  console.log('');
}

/**
 * #1950 `porch -C <dir>`: like `git -C`, run as if porch had been started in `<dir>`. Leading
 * and repeatable, each resolved against the last. It changes where porch runs, nothing else —
 * `approve` and `skip-phase` still require their human-approval flag.
 */
function applyDirectoryFlags(args: string[]): string[] {
  let i = 0;
  while (args[i] === '-C') {
    const dir = args[i + 1];
    if (!dir) throw new Error('-C requires a directory');
    const resolved = path.resolve(dir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`-C ${dir}: not a directory (${resolved})`);
    }
    process.chdir(resolved);
    i += 2;
  }
  if (i > 0) console.error(chalk.dim(`[porch -C: running in ${process.cwd()}]`));
  return args.slice(i);
}

export async function cli(args: string[]): Promise<void> {
  let located: string[];
  try {
    located = applyDirectoryFlags(args);
  } catch (err) {
    console.error(chalk.red(`Error: ${(err as Error).message}`));
    process.exit(1);
  }
  const [command, ...rest] = located;

  // `porch <command> --help` prints help and exits. Without this, the subcommand ran:
  // `porch done --help` executed `porch done` on the auto-detected project — checks and all —
  // and `porch gate --help` requested a gate (#1902).
  if (command && (rest.includes('--help') || rest.includes('-h'))) {
    printHelp();
    return;
  }

  // Handle --version / -v before any project resolution — version output
  // must work from any directory and never require a project context.
  if (command === '--version' || command === '-v') {
    console.log(version);
    return;
  }

  const workspaceRoot = process.cwd();
  const resolver = getResolver(workspaceRoot);

  // Auto-detect project ID for commands that need it
  function getProjectId(provided?: string): string {
    const { id, source } = resolveProjectId(provided, process.cwd(), workspaceRoot);
    if (source === 'cwd') {
      console.log(chalk.dim(`[auto-detected project from worktree: ${id}]`));
    } else if (source === 'filesystem') {
      console.log(chalk.dim(`[auto-detected project: ${id}]`));
    }
    return id;
  }

  // Commands that mutate state. After dispatching, we fire a Tower
  // overview-refresh so subscribed clients (VSCode sidebar, dashboard)
  // pick up the change immediately instead of waiting for an unrelated
  // SSE event to incidentally cause a re-fetch.
  const MUTATING_COMMANDS = new Set(['next', 'done', 'gate', 'approve', 'rollback', 'skip-phase', 'skip-refresh', 'verify', 'init', 'progress']);

  try {
    switch (command) {
      case 'pending':
        await pending(workspaceRoot, { all: rest.includes('--all') });
        break;

      case 'next': {
        const { next: porchNext } = await import('./next.js');
        const result = await porchNext(workspaceRoot, getProjectId(rest[0]));
        console.log(JSON.stringify(result, null, 2));
        break;
      }

      case 'run':
        console.error("Error: 'porch run' has been removed. Use 'porch next <id>' instead.");
        console.error("See: porch --help");
        process.exit(1);
        break;

      case 'status': {
        const json = rest.includes('--json');
        const positional = rest.find(a => !a.startsWith('--'));
        await status(workspaceRoot, getProjectId(positional), resolver, { json });
        break;
      }

      case 'check':
        await check(workspaceRoot, getProjectId(rest[0]), resolver);
        break;

      case 'done': {
        const doneOpts: { pr?: number; branch?: string; merged?: number } = {};
        const prIdx = rest.indexOf('--pr');
        const brIdx = rest.indexOf('--branch');
        const mergedIdx = rest.indexOf('--merged');
        if (prIdx !== -1) {
          const val = parseInt(rest[prIdx + 1], 10);
          if (!Number.isInteger(val) || val <= 0) throw new Error('--pr requires a positive integer PR number');
          doneOpts.pr = val;
        }
        if (brIdx !== -1) {
          if (!rest[brIdx + 1] || rest[brIdx + 1].startsWith('--')) throw new Error('--branch requires a branch name');
          doneOpts.branch = rest[brIdx + 1];
        }
        if (mergedIdx !== -1) {
          const val = parseInt(rest[mergedIdx + 1], 10);
          if (!Number.isInteger(val) || val <= 0) throw new Error('--merged requires a positive integer PR number');
          doneOpts.merged = val;
        }
        if (doneOpts.pr !== undefined && doneOpts.merged !== undefined) {
          throw new Error('--pr and --merged are mutually exclusive');
        }
        const hasRecordFlags = doneOpts.pr !== undefined || doneOpts.merged !== undefined;
        // For project ID: use first positional arg, or fall back to auto-detection
        const projectIdArg = rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined;
        await done(workspaceRoot, getProjectId(projectIdArg), resolver, hasRecordFlags ? doneOpts : undefined);
        break;
      }

      case 'gate':
        await gate(workspaceRoot, getProjectId(rest[0]), resolver);
        break;

      case 'approve':
        if (!rest[0] || !rest[1]) throw new Error('Usage: porch approve <id> <gate> --a-human-explicitly-approved-this');
        const hasHumanFlag = rest.includes('--a-human-explicitly-approved-this');
        await approve(workspaceRoot, rest[0], rest[1], hasHumanFlag, resolver);
        break;

      case 'rollback':
        if (!rest[0] || !rest[1]) throw new Error('Usage: porch rollback <id> <phase>');
        await rollback(workspaceRoot, rest[0], rest[1], resolver);
        break;

      case 'skip-phase': {
        const usage = 'Usage: porch skip-phase <id> <plan-phase> --reason "..." --a-human-explicitly-approved-this';
        if (!rest[0] || !rest[1] || rest[0].startsWith('--') || rest[1].startsWith('--')) throw new Error(usage);
        const reasonIdx = rest.indexOf('--reason');
        const reasonArg = reasonIdx !== -1 ? rest[reasonIdx + 1] : undefined;
        // A missing reason is reported by skipPhase AFTER the human-flag check — the more useful error first.
        const skipPhaseReason = reasonArg && !reasonArg.startsWith('--') ? reasonArg : undefined;
        await skipPhase(workspaceRoot, rest[0], rest[1], skipPhaseReason, rest.includes('--a-human-explicitly-approved-this'));
        break;
      }

      case 'skip-refresh': {
        const skipRefreshProjectId = rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined;
        const reasonIdx = rest.indexOf('--reason');
        const skipRefreshReason = reasonIdx === -1 ? undefined : rest[reasonIdx + 1];
        if (skipRefreshReason === undefined || skipRefreshReason.startsWith('--')) {
          throw new Error('Usage: porch skip-refresh [id] --reason "why this refresh is not being done"');
        }
        await skipRefresh(workspaceRoot, getProjectId(skipRefreshProjectId), skipRefreshReason);
        break;
      }

      case 'verify': {
        const usage = 'Usage: porch verify <id> --ask "reason"  |  porch verify <id> --skip "reason"';
        const verifyProjectId = rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined;
        const askIdx = rest.indexOf('--ask');
        const skipIdx = rest.indexOf('--skip');
        if (askIdx !== -1 && skipIdx !== -1) throw new Error('--ask and --skip are mutually exclusive');
        if (askIdx === -1 && skipIdx === -1) throw new Error(usage);
        const flag = askIdx !== -1 ? '--ask' : '--skip';
        // An empty string is passed through, so the refusal names it; a missing value is a usage error.
        const reason = rest[(askIdx !== -1 ? askIdx : skipIdx) + 1];
        if (reason === undefined || reason.startsWith('--')) throw new Error(`${flag} requires a reason`);
        const pid = getProjectId(verifyProjectId);
        if (flag === '--ask') await verifyAsk(workspaceRoot, pid, reason);
        else await verifySkip(workspaceRoot, pid, reason);
        break;
      }

      case 'progress': {
        // One positional is the percent (the id auto-detected); two are the id and the percent.
        const positional = rest.filter(a => !a.startsWith('--'));
        if (positional.length === 0 || positional.length > 2 || rest.length !== positional.length) throw new Error(PROGRESS_USAGE);
        const [idArg, percentArg] = positional.length === 2 ? positional : [undefined, positional[0]];
        // The figure is checked before the project is found, so a bad figure is refused as one.
        estimateArgOrRefuse(percentArg);
        await progress(workspaceRoot, getProjectId(idArg), percentArg);
        break;
      }

      case 'repair': {
        // Not a mutating command: the dry run writes nothing, and --apply commits only on a branch
        // cut for the repair, whose records reach the base (and Tower's readers) when its PR merges.
        const apply = rest.length === 1 && rest[0] === '--apply';
        if (rest.length > 0 && !apply) {
          throw new Error('Usage: porch repair [--apply]   (a dry run by default; --apply commits the repairs on a branch cut for them, pushes it and prints the pr-create command)');
        }
        if (apply) await repairApply(workspaceRoot);
        else await repair(workspaceRoot);
        break;
      }

      case 'init':
        if (!rest[0] || !rest[1] || !rest[2]) {
          throw new Error('Usage: porch init <protocol> <id> <name>');
        }
        await init(workspaceRoot, rest[0], rest[1], rest[2]);
        break;

      default:
        printHelp();
        process.exit(command && command !== '--help' && command !== '-h' ? 1 : 0);
    }

    // After a successful mutating command, broadcast `overview-changed`
    // via Tower so VSCode / dashboard refresh without a manual reload.
    // Best-effort — silently no-ops if Tower isn't running.
    if (command && MUTATING_COMMANDS.has(command)) {
      try {
        const { TowerClient } = await import('../../agent-farm/lib/tower-client.js');
        await new TowerClient().refreshOverview();
      } catch {
        // Tower not running / unreachable — non-fatal.
      }
    }
  } catch (err) {
    console.error(chalk.red(`Error: ${(err as Error).message}`));
    process.exit(1);
  }
}
