/**
 * porch next - Pure planner for protocol execution.
 *
 * Given the current state (status.yaml + filesystem), emits structured
 * JSON task definitions for the builder to execute. No subprocess spawning,
 * no while loop — just read state, compute tasks, output JSON.
 *
 * The builder loop:
 *   porch next → execute tasks → porch done → porch next → ...
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { readState, writeStateAndCommit, findStatusPath, getProjectDir, resolveArtifactBaseName, getArtifactRoot } from './state.js';
import { buildMergeTask } from './merge-task.js';
import { VERIFY_NOT_REQUESTED, VERIFY_PHASE, verifyAsked, verifyGate, verifyLine } from './verify-outcome.js';
import {
  loadProtocol,
  getPhaseConfig,
  getNextPhase,
  getPhaseGate,
  currentPhaseReviewGate,
  isPhased,
  isBuildVerify,
  getBuildConfig,
  getVerifyConfig,
  getOnCompleteConfig,
  getPhaseChecks,
  isTerminalPhase,
} from './protocol.js';
import {
  extractPlanPhases,
  getCurrentPlanPhase,
  advancePlanPhase,
  allPlanPhasesComplete,
} from './plan.js';
import { buildPhasePrompt } from './prompts.js';
import { parseVerdict, parseLaneSkip, formatReviewerCount, allApprove } from './verdict.js';
import { gateNoticeCommand } from './notify.js';
import { requestGate } from './gate-request.js';
import { loadCheckOverrides, resolveMaxIterations, resolveVerifyLanes } from './config.js';
import { getResolver, type ArtifactResolver } from './artifacts.js';
import {
  buildRefreshTask,
  checkRefreshReceipt,
  declaresEnter,
  declaresPlanPhaseAdvance,
  enterBoundary,
  owedRefresh,
  planPhaseBoundary,
  recordOffer,
  shouldRefresh,
} from './context-refresh.js';

import type {
  ProjectState,
  Protocol,
  ProtocolPhase,
  PorchNextResponse,
  PorchTask,
  ReviewResult,
} from './types.js';


/**
 * Find review files for the current iteration in the project directory.
 * Review files are created by the `consult` CLI and follow the pattern:
 *   <id>-<phase>-iter<N>-<model>.txt
 */
function findReviewFiles(
  workspaceRoot: string,
  state: ProjectState,
  verifyModels: string[]
): ReviewResult[] {
  const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
  if (!fs.existsSync(projectDir)) return [];

  const results: ReviewResult[] = [];
  const phase = state.current_plan_phase || state.phase;

  for (const model of verifyModels) {
    const fileName = `${state.id}-${phase}-iter${state.iteration}-${model}.txt`;
    const filePath = path.join(projectDir, fileName);

    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf-8');
      const verdict = parseVerdict(content);
      const skipped = parseLaneSkip(content);
      results.push({ model, verdict, file: filePath, ...(skipped !== null ? { skipped } : {}) });
    }
  }

  return results;
}

/**
 * Compute the expected review file path for a given model.
 * This must match the pattern used by findReviewFiles().
 */
function getReviewFilePath(
  workspaceRoot: string,
  state: ProjectState,
  model: string
): string {
  const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
  const phase = state.current_plan_phase || state.phase;
  const fileName = `${state.id}-${phase}-iter${state.iteration}-${model}.txt`;
  return path.join(projectDir, fileName);
}

/**
 * Find a rebuttal file for a given iteration.
 * Rebuttals are written by the builder to dispute false positive reviewer concerns.
 */
function findRebuttalFile(
  workspaceRoot: string,
  state: ProjectState,
  iteration: number
): string | null {
  const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
  const phase = state.current_plan_phase || state.phase;
  const fileName = `${state.id}-${phase}-iter${iteration}-rebuttals.md`;
  const filePath = path.join(projectDir, fileName);
  return fs.existsSync(filePath) ? filePath : null;
}

/**
 * Extract SUMMARY line from a review file.
 */
function extractReviewSummary(filePath: string): string {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const match = content.match(/SUMMARY:\s*(.+)/);
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

/**
 * Build review context for stateful consultations.
 * Includes previous iteration reviews and builder rebuttals so consultants
 * can see what was raised before and how the builder responded.
 */
function buildReviewContext(
  workspaceRoot: string,
  state: ProjectState,
): string | null {
  if (state.history.length === 0) return null;

  const currentPhase = state.current_plan_phase || undefined;
  const phaseHistory = state.history.filter(
    h => (h.plan_phase || undefined) === currentPhase
  );
  if (phaseHistory.length === 0) return null;

  const lines: string[] = [];

  for (const record of phaseHistory) {
    lines.push(`### Iteration ${record.iteration} Reviews`);
    for (const review of record.reviews) {
      const summary = extractReviewSummary(review.file);
      const summaryStr = summary ? ` — ${summary}` : '';
      lines.push(`- ${review.model}: ${review.verdict}${summaryStr}`);
    }
    lines.push('');

    // Check for builder rebuttals
    const rebuttalFile = findRebuttalFile(workspaceRoot, state, record.iteration);
    if (rebuttalFile) {
      try {
        const rebuttals = fs.readFileSync(rebuttalFile, 'utf-8');
        lines.push(`### Builder Response to Iteration ${record.iteration}`);
        lines.push(rebuttals);
        lines.push('');
      } catch { /* ignore read errors */ }
    }
  }

  lines.push('### IMPORTANT: Stateful Review Context');
  lines.push('This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.');
  lines.push('Before re-raising a previous concern:');
  lines.push('1. Check if the builder has already addressed it in code');
  lines.push('2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting');
  lines.push('3. Do not re-raise concerns that have been explained as false positives with valid justification');
  lines.push('4. Check package.json and config files for version numbers before flagging missing configuration');
  lines.push('');

  return lines.join('\n');
}

/**
 * Compute the next tasks for a project.
 *
 * This is a pure planner — it reads state and filesystem, infers what
 * happened since the last call, and emits the next batch of tasks.
 *
 * State is only mutated when completed work is detected (filesystem-as-truth).
 * If called twice without filesystem changes, returns the same output.
 */
/**
 * Fold a context-refresh boundary into a pending transition (Spec 1470).
 *
 * Called by every transition site AFTER the phase fields are mutated but BEFORE
 * `writeStateAndCommit`, so the offer and the transition land in one write. That
 * atomicity is what keeps a boundary from being offered twice: there is no
 * moment at which the state says "transitioned" but not "offered here". What
 * the offer is NOT is the outcome (#1758): the boundary is owed until it is done
 * or skipped, and {@link owedRefreshResponse} serves it again until then.
 *
 * Returns the response to hand back when a refresh fires, or `null` to continue
 * the normal path. A firing boundary returns INSTEAD of recursing into `next()`,
 * so a single `porch next` no longer chains several transitions at once — each
 * refresh gets its own turn, which is the point.
 *
 * Uses `status: 'tasks'` rather than a new status variant: dashboards, the VS Code
 * tree and any other consumer parse the existing set, and a refresh IS actionable
 * work, so it needs no new category.
 */
function refreshResponse(
  state: ProjectState,
  boundary: string,
  declared: boolean,
): PorchNextResponse | null {
  if (!shouldRefresh(state, declared, boundary)) return null;
  recordOffer(state, boundary, new Date().toISOString());
  return {
    status: 'tasks',
    phase: state.phase,
    iteration: state.iteration,
    plan_phase: state.current_plan_phase || undefined,
    tasks: [buildRefreshTask(boundary, state.id)],
  };
}

/**
 * An offered boundary stays owed until it is done or skipped (#1758).
 *
 * Returns the refresh task, served again with what porch could not see, while
 * the boundary is owed. When the receipt `afx self-refresh` leaves as it clears
 * shows the refresh done, records `acknowledged_at` and returns `null` so the
 * normal path runs: the re-oriented builder's first `porch next` gets its work.
 *
 * Runs before every transition, so nothing advances behind an owed refresh and
 * no second boundary can be offered while one is owed.
 */
async function owedRefreshResponse(
  state: ProjectState,
  statusPath: string,
): Promise<PorchNextResponse | null> {
  const owed = owedRefresh(state);
  if (!owed) return null;

  // The receipt is at the root of the worktree that owns status.yaml, which is
  // where `afx self-refresh` ran.
  const receipt = checkRefreshReceipt(getArtifactRoot(statusPath), owed);
  if (!receipt.done) {
    return {
      status: 'tasks',
      phase: state.phase,
      iteration: state.iteration,
      plan_phase: state.current_plan_phase || undefined,
      tasks: [buildRefreshTask(owed.boundary, state.id, receipt.why)],
    };
  }

  owed.acknowledged_at = new Date().toISOString();
  try {
    await writeStateAndCommit(
      statusPath,
      state,
      `chore(porch): ${state.id} context refresh done at ${owed.boundary}`,
    );
  } catch (err) {
    // Not fatal, and the only write in `next()` treated so. The refresh DID
    // happen (the receipt says so), so the builder gets its work now; failing
    // here would hold a refreshed builder back because a push failed. The
    // receipt stays on disk, so the next `porch next` records it again.
    console.error(
      `porch: the context refresh at ${owed.boundary} is done, but its record could not be ` +
        `committed (${err instanceof Error ? err.message : String(err)}). ` +
        'The next porch next records it again.',
    );
  }
  return null;
}

export async function next(workspaceRoot: string, projectId: string): Promise<PorchNextResponse> {
  const statusPath = findStatusPath(workspaceRoot, projectId);
  if (!statusPath) {
    return {
      status: 'error',
      phase: 'unknown',
      iteration: 0,
      error: `Project ${projectId} not found. Run 'porch init' to create a new project.`,
    };
  }

  const state = readState(statusPath);
  const protocol = loadProtocol(workspaceRoot, state.protocol);
  const phaseConfig = getPhaseConfig(protocol, state.phase);
  const resolver = getResolver(workspaceRoot);

  // Protocol complete: the final record is written and pushed (writeStateAndCommit commits it at
  // every transition). Every protocol that carries a PR gets the head-bound merge task from here
  // (Spec 1229, contract 4); a PR that already merged or closed ends the project with no task.
  if (isTerminalPhase(state.phase) || !phaseConfig) {
    return buildMergeTask(workspaceRoot, getArtifactRoot(statusPath), state, protocol);
  }

  // An owed context refresh comes before anything else, the next build task and
  // every transition included (#1758).
  const owedRefreshTask = await owedRefreshResponse(state, statusPath);
  if (owedRefreshTask) return owedRefreshTask;

  // Check for pre-approved artifacts (skip build+verify)
  if (isBuildVerify(protocol, state.phase) && !state.build_complete && state.iteration === 1) {
    const buildConfig = getBuildConfig(protocol, state.phase);
    if (buildConfig?.artifact) {
      const artifactBaseName = resolveArtifactBaseName(workspaceRoot, state.id, state.title, resolver);
      const artifactGlob = buildConfig.artifact
        .replace('${PROJECT_ID}', state.id)
        .replace('${PROJECT_TITLE}', artifactBaseName);
      if (resolver.hasPreApproval(artifactGlob)) {
        // Auto-approve gate and advance
        const gateName = getPhaseGate(protocol, state.phase);
        if (gateName) {
          state.gates[gateName] = { status: 'approved', approved_at: new Date().toISOString() };
        }
        // Advance to next phase
        const nextPhase = getNextPhase(protocol, state.phase);
        if (nextPhase) {
          state.phase = nextPhase.id;
          // If entering phased protocol, extract plan phases
          if (isPhased(protocol, nextPhase.id)) {
            const planContent = resolver.getPlanContent(state.id, state.title);
            if (planContent) {
              state.plan_phases = extractPlanPhases(planContent);
              if (state.plan_phases.length > 0) {
                state.current_plan_phase = state.plan_phases[0].id;
              }
            }
          }
          state.iteration = 1;
          state.build_complete = false;
          state.history = [];
          // NO context refresh here, deliberately: a SKIP IS NOT WORK.
          //
          // This branch only runs at iteration 1 with `build_complete` false —
          // i.e. before the builder has done anything in the phase being
          // skipped. There is no context to refresh, and firing anyway is
          // actively harmful in this repo's documented default shape ("Approved
          // specs and plans need frontmatter and must be committed to main
          // before spawning"): a project whose spec AND plan are both
          // pre-approved skips two phases on consecutive `porch next` calls, so
          // firing at each would clear the builder twice back to back with no
          // work in between. That violates the spec's "never emitted twice in a
          // row", and at both moments the context is near-empty, so the
          // >=1000-byte save gate would either be padded or abort.
          //
          // The boundary that matters is not lost: whenever the builder
          // actually writes the plan, `enter:implement` fires from the
          // gate-approved transition below.
          await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} skip pre-approved ${state.phase}`);
          // Recurse to compute tasks for the new phase
          return next(workspaceRoot, projectId);
        }
      }
    }
  }

  // Check gate status
  const gateName = getPhaseGate(protocol, state.phase);
  if (gateName) {
    const gateStatus = state.gates[gateName];

    // Gate pending and requested — tell builder to wait
    if (gateStatus?.status === 'pending' && gateStatus?.requested_at) {
      return {
        status: 'gate_pending',
        phase: state.phase,
        iteration: state.iteration,
        plan_phase: state.current_plan_phase || undefined,
        gate: gateName,
        tasks: [{
          subject: `Request human approval: ${gateName}`,
          activeForm: `Requesting ${gateName} approval`,
          // Porch does not notify the architect at a gate (notify.ts) — the builder does.
          description: `Gate ${gateName} is pending. Porch does not notify the architect; if you have not told them yet, run:\n\n${gateNoticeCommand(state.id, gateName, gateStatus.reviewers)}\n\nSTOP and wait for human approval before proceeding. When the architect relays it, run: porch approve ${state.id} ${gateName} --a-human-explicitly-approved-this`,
        }],
      };
    }

    // Gate approved — advance to next phase
    if (gateStatus?.status === 'approved') {
      const nextPhase = getNextPhase(protocol, state.phase);
      if (!nextPhase) {
        state.phase = 'verified';
        await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} protocol complete`);
        return next(workspaceRoot, projectId);
      }

      state.phase = nextPhase.id;
      state.iteration = 1;
      state.build_complete = false;
      state.history = [];

      // Ensure gate entry exists for the new phase (needed for upgraded projects)
      const newGate = getPhaseGate(protocol, nextPhase.id);
      if (newGate && !state.gates[newGate]) {
        state.gates[newGate] = { status: 'pending' as const };
      }

      // If entering phased protocol, extract plan phases
      if (isPhased(protocol, nextPhase.id)) {
        const planContent = resolver.getPlanContent(state.id, state.title);
        if (planContent) {
          state.plan_phases = extractPlanPhases(planContent);
          if (state.plan_phases.length > 0) {
            state.current_plan_phase = state.plan_phases[0].id;
          }
        }
      }

      // Post-approval, per the spec: the gate outcome is durable in status.yaml
      // before any refresh fires, so a refreshed builder cannot mistake
      // "waiting at a gate" for "approved".
      const gateBoundary = enterBoundary(nextPhase.id);
      const gateRefresh = refreshResponse(
        state,
        gateBoundary,
        declaresEnter(protocol, nextPhase.id),
      );
      await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${state.phase} phase-transition`);
      if (gateRefresh) return gateRefresh;
      return next(workspaceRoot, projectId);
    }
  }

  // Handle build_verify / per_plan_phase phases
  if (isBuildVerify(protocol, state.phase)) {
    return await handleBuildVerify(workspaceRoot, projectId, state, protocol, phaseConfig, statusPath, resolver);
  }

  // Handle 'once' phases (BUGFIX, verify)
  return await handleOncePhase(workspaceRoot, state, protocol, phaseConfig, resolver);
}

/**
 * Handle build_verify and per_plan_phase phases.
 */
async function handleBuildVerify(
  workspaceRoot: string,
  projectId: string,
  state: ProjectState,
  protocol: Protocol,
  phaseConfig: ProtocolPhase,
  statusPath: string,
  resolver?: ArtifactResolver,
): Promise<PorchNextResponse> {
  const verifyConfig = getVerifyConfig(protocol, state.phase);
  const overrides = loadCheckOverrides(workspaceRoot);

  // Determine plan phase context for per_plan_phase protocols
  const planPhase = isPhased(protocol, state.phase)
    ? getCurrentPlanPhase(state.plan_phases)
    : null;

  const baseResponse = {
    phase: state.phase,
    iteration: state.iteration,
    plan_phase: planPhase?.id || state.current_plan_phase || undefined,
  };

  // --- NEED BUILD ---
  if (!state.build_complete) {
    const prompt = await buildPhasePrompt(workspaceRoot, state, protocol, resolver);
    const tasks: PorchTask[] = [];

    // Main build task with full phase prompt
    if (state.iteration === 1) {
      tasks.push({
        subject: `${phaseConfig.name}: Build artifact`,
        activeForm: `Building ${phaseConfig.name.toLowerCase()} artifact`,
        description: prompt,
        sequential: true,
      });
    } else {
      tasks.push({
        subject: `${phaseConfig.name}: Fix issues from iteration ${state.iteration - 1}`,
        activeForm: `Fixing ${phaseConfig.name.toLowerCase()} issues (iteration ${state.iteration})`,
        description: prompt,
        sequential: true,
      });
    }

    // Add check tasks (with overrides applied)
    const checks = getPhaseChecks(protocol, state.phase, overrides ?? undefined);
    // Also show skipped checks as informational tasks
    const phaseConfig_ = phaseConfig.checks ?? [];
    for (const name of phaseConfig_) {
      const override = overrides?.[name];
      if (override?.skip) {
        tasks.push({
          subject: `Check "${name}" skipped`,
          activeForm: `Skipping ${name} check`,
          description: `Check "${name}" is skipped via .codev/config.json porch.checks override.`,
          sequential: true,
        });
        continue;
      }
      const checkDef = checks[name];
      if (!checkDef) continue;
      const cwdNote = checkDef.cwd ? `\n\nIMPORTANT: Run this from the \`${checkDef.cwd}\` subdirectory (relative to project root).` : '';
      const overrideNote = override?.command ? `\n\n(Command overridden via .codev/config.json)` : '';
      tasks.push({
        subject: `Run check: ${name}`,
        activeForm: `Running ${name} check`,
        description: `Run: ${checkDef.command}${cwdNote}${overrideNote}\n\nFix any failures before proceeding.`,
        sequential: true,
      });
    }

    // Signal completion
    tasks.push({
      subject: `Signal build complete`,
      activeForm: 'Signaling build complete',
      description: `Run: porch done ${state.id}\n\nThis validates checks and marks the build as complete for verification.`,
      sequential: true,
    });

    return { status: 'tasks', ...baseResponse, tasks };
  }

  // --- NEED VERIFY ---
  if (state.build_complete && verifyConfig) {
    // Resolve effective models from config (overrides protocol defaults). A review the protocol
    // marks opt_in — SPIR/ASPIR's review per plan step — resolves to "none" unless config turns it
    // on (#2152).
    const { models: effectiveModels, mode: consultMode, offByDefault } = resolveVerifyLanes(
      workspaceRoot, state, verifyConfig,
    );

    // "none" mode: no reviewers, so verification passes as if every reviewer approved.
    // A plan phase advances ONLY on that path (handleVerifyApproved) — `porch done` hands a
    // phased advance back to `next` — so take it here. Answering "run porch done" instead
    // bounced between the two commands forever (#836). Other phases keep that task: `done`
    // requests their gate or advances them itself.
    if (consultMode === 'none') {
      if (planPhase) {
        return await handleVerifyApproved(workspaceRoot, projectId, state, protocol, statusPath, [], resolver);
      }
      const tasks: PorchTask[] = [{
        subject: offByDefault ? 'No consultation (off unless configured)' : 'Consultation skipped (configured: none)',
        activeForm: 'Skipping consultation',
        description: `${offByDefault
          ? `The protocol runs this review only when .codev/config.json names "${verifyConfig.type}" in porch.consultation.`
          : 'Consultation for this review is set to "none" in .codev/config.json (porch.consultation).'} Verification passes without reviewers.\n\nRun: porch done ${state.id}`,
        sequential: true,
      }];
      return { status: 'tasks', ...baseResponse, tasks };
    }

    // "parent" mode: the architect reviews in place of consult lanes, at a gate named for the
    // plan phase or phase (#614). The gate lives in state.gates like any other: `porch approve`
    // accepts only gates it finds there, and porch pending / the dashboard read them from there.
    // Emitting the name without recording it left a gate nobody could approve (#836).
    if (consultMode === 'parent') {
      const reviewGate = currentPhaseReviewGate(protocol, state);
      const gateStatus = state.gates[reviewGate];
      if (gateStatus?.status === 'approved') {
        return await handleVerifyApproved(workspaceRoot, projectId, state, protocol, statusPath, [], resolver);
      }
      if (!gateStatus?.requested_at) {
        const warning = requestGate(state, reviewGate);
        if (warning) console.error(warning);
        await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${reviewGate} gate-requested`);
      }
      return {
        status: 'gate_pending',
        ...baseResponse,
        gate: reviewGate,
        tasks: [{
          subject: `Request architect review: ${reviewGate}`,
          activeForm: `Requesting ${reviewGate} approval`,
          description: `Consultation for this review is set to "parent" in .codev/config.json (porch.consultation): the architect reviews this phase instead of consult lanes.\n\nGate ${reviewGate} is pending. Porch does not notify the architect; if you have not told them yet, run:\n\n${gateNoticeCommand(state.id, reviewGate)}\n\nSTOP and wait for approval. When the architect relays it, run: porch approve ${state.id} ${reviewGate} --a-human-explicitly-approved-this\n\nThen run: porch next ${state.id}`,
        }],
      };
    }

    const reviews = findReviewFiles(workspaceRoot, state, effectiveModels);

    // No review files yet — emit consultation tasks
    if (reviews.length === 0) {
      const tasks: PorchTask[] = [];

      // Build consultation commands with --output so review files land where porch expects them
      const planPhaseFlag = state.current_plan_phase ? ` --plan-phase ${state.current_plan_phase}` : '';

      // For iteration > 1, generate context file with previous reviews + rebuttals
      let contextFlag = '';
      if (state.iteration > 1) {
        const context = buildReviewContext(workspaceRoot, state);
        if (context) {
          const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
          const contextPath = path.join(
            projectDir,
            `${state.id}-${state.current_plan_phase || state.phase}-iter${state.iteration}-context.md`
          );
          fs.writeFileSync(contextPath, context);
          contextFlag = ` --context "${contextPath}"`;
        }
      }

      const consultCmds = effectiveModels.map(
        m => `consult -m ${m} --protocol ${state.protocol} --type ${verifyConfig.type}${planPhaseFlag}${contextFlag} --project-id ${state.id} --output "${getReviewFilePath(workspaceRoot, state, m)}"`
      );

      tasks.push({
        subject: `Run ${effectiveModels.length}-way consultation`,
        activeForm: `Running ${effectiveModels.length}-way consultation`,
        description: `Run these commands in parallel in the background:\n\n${consultCmds.join('\n')}\n\nWait for all to complete, then call \`porch next ${state.id}\` to get the next step.`,
      });

      return { status: 'tasks', ...baseResponse, tasks };
    }

    // Review files exist — check if all models reviewed
    if (reviews.length < effectiveModels.length) {
      // Partial reviews — still waiting. Emit same consultation tasks (idempotent).
      const missingModels = effectiveModels.filter(
        m => !reviews.find(r => r.model === m)
      );
      const planPhaseFlagPartial = state.current_plan_phase ? ` --plan-phase ${state.current_plan_phase}` : '';

      // Reuse context file from full consultation emission (if it exists)
      let contextFlagPartial = '';
      if (state.iteration > 1) {
        const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
        const contextPath = path.join(
          projectDir,
          `${state.id}-${state.current_plan_phase || state.phase}-iter${state.iteration}-context.md`
        );
        if (fs.existsSync(contextPath)) {
          contextFlagPartial = ` --context "${contextPath}"`;
        }
      }

      const consultCmds = missingModels.map(
        m => `consult -m ${m} --protocol ${state.protocol} --type ${verifyConfig.type}${planPhaseFlagPartial}${contextFlagPartial} --project-id ${state.id} --output "${getReviewFilePath(workspaceRoot, state, m)}"`
      );

      return {
        status: 'tasks',
        ...baseResponse,
        tasks: [{
          subject: `Run remaining consultations (${missingModels.join(', ')})`,
          activeForm: `Running remaining consultations`,
          description: `Some consultations are still missing. Run:\n\n${consultCmds.join('\n')}\n\nThen call \`porch next ${state.id}\` again.`,
        }],
      };
    }

    // All reviews in — parse verdicts and decide
    if (allApprove(reviews)) {
      // All approve — advance
      return await handleVerifyApproved(workspaceRoot, projectId, state, protocol, statusPath, reviews, resolver);
    }

    // At least one reviewer returned REQUEST_CHANGES (allApprove above
    // already advanced when verdicts were all APPROVE-or-COMMENT, per
    // verdict.ts:57). Policy: re-iter on any REQUEST_CHANGES until the
    // phase's round limit (resolveMaxIterations: protocol max_iterations or
    // porch.maxIterations), then request the gate or move on. See #870, #2152.
    const rebuttalFile = findRebuttalFile(workspaceRoot, state, state.iteration);
    if (rebuttalFile) {
      // Record reviews in history for audit trail.
      const currentPhase = state.current_plan_phase || undefined;
      const existingRecord = state.history.find(
        h => h.iteration === state.iteration &&
             (h.plan_phase || undefined) === currentPhase
      );
      if (existingRecord) {
        existingRecord.reviews = reviews;
      } else {
        state.history.push({
          iteration: state.iteration,
          plan_phase: currentPhase,
          build_output: '',
          reviews,
        });
      }

      const maxIterations = resolveMaxIterations(workspaceRoot, protocol, state.phase);

      // Round limit (`max_iterations`, or `porch.maxIterations` in config): after the builder has
      // answered the reviewers, request the gate or move on instead of starting another round.
      // The latest rebuttal file is preserved on disk as audit trail; the force_advanced record
      // on state points reviewers at it.
      if (state.iteration >= maxIterations) {
        // Captured before handleVerifyApproved, which resets state.iteration to 1.
        const round = state.iteration;
        state.force_advanced = {
          phase: state.current_plan_phase || state.phase,
          iteration: round,
          max_iterations: maxIterations,
          rebuttal_file: path.basename(rebuttalFile),
          at: new Date().toISOString(),
        };
        await writeStateAndCommit(
          statusPath,
          state,
          `chore(porch): ${state.id} ${state.phase} force-advance (round limit ${maxIterations} reached at round ${round})`,
        );
        // A gate requested on this path says itself why it was requested (#2085); anything else
        // — the next plan step, or the next phase in ASPIR — gets the notice prepended.
        const requestsGate = !!getPhaseGate(protocol, state.phase) &&
          !(isPhased(protocol, state.phase) && state.plan_phases.length > 0);
        const response = await handleVerifyApproved(workspaceRoot, projectId, state, protocol, statusPath, reviews, resolver);
        if (requestsGate) return response;
        const ceilingNotice =
          `⚠️ Review round limit (${maxIterations}) reached at round ${round} with changes still requested. ` +
          `Porch moved on without another round; the builder's answers are in ${path.basename(rebuttalFile)}.\n` +
          `Verdicts in round ${round}:\n${formatVerdicts(reviews)}`;
        if (response.tasks && response.tasks.length > 0) {
          response.tasks[0] = {
            ...response.tasks[0],
            description: `${ceilingNotice}\n\n---\n\n${response.tasks[0].description}`,
          };
        }
        return response;
      }

      // Normal flow: re-iter. Increment iteration and clear build_complete
      // so the next porch-next emits a fresh build task. The rebuttal
      // file (still on disk at the previous iteration) is incorporated
      // as context by buildPhasePrompt when iteration > 1.
      state.iteration += 1;
      state.build_complete = false;
      await writeStateAndCommit(
        statusPath,
        state,
        `chore(porch): ${state.id} ${state.phase} re-iter (iter ${state.iteration})`,
      );
      return next(workspaceRoot, projectId);
    }

    // No rebuttal yet — emit "write rebuttal" task (do NOT increment iteration).
    // Rebuttals are required even when we will re-iter; they record the
    // builder's response to feedback and become part of the audit trail.
    const reviewInfo = reviews.map(r => {
      const phase = state.current_plan_phase || state.phase;
      const fileName = `${state.id}-${phase}-iter${state.iteration}-${r.model}.txt`;
      return `- ${fileName} (${r.skipped !== undefined ? `SKIPPED: ${r.skipped}` : r.verdict})`;
    }).join('\n');

    const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
    const phase = state.current_plan_phase || state.phase;
    const rebuttalFileName = `${state.id}-${phase}-iter${state.iteration}-rebuttals.md`;
    const rebuttalPath = path.join(projectDir, rebuttalFileName);
    // At the round limit there is no next round, so the builder must revise now (#2152): with
    // SPIR/ASPIR specify and plan at one round, the first round is the last.
    const maxIterations = resolveMaxIterations(workspaceRoot, protocol, state.phase);
    const lastRound = state.iteration >= maxIterations;
    const lastRoundNote = lastRound
      ? `\n\nThis is the last review round (limit ${maxIterations}: protocol max_iterations or porch.maxIterations). ` +
        'Make your changes now where you agree with a reviewer: porch will not start another round. ' +
        'After your answers it requests the gate or moves on, naming the verdicts.'
      : '';

    return {
      status: 'tasks',
      phase: state.phase,
      iteration: state.iteration,
      plan_phase: state.current_plan_phase || undefined,
      tasks: [
        {
          subject: `Write rebuttal for review feedback (iteration ${state.iteration})`,
          activeForm: `Writing rebuttal for iteration ${state.iteration}`,
          description: `Reviews requested changes. Read the feedback and write a rebuttal.\n\n${formatReviewerCount(reviews)}.\n\nReview files:\n${reviewInfo}\n\nWrite your rebuttal to:\n  ${rebuttalPath}\n\nIn the rebuttal:\n- Address each REQUEST_CHANGES point\n- Note what you changed (if anything)\n- Explain why you disagree (if applicable)${lastRoundNote}\n\nThen run: porch done ${state.id}`,
          sequential: true,
        },
        {
          subject: `Signal build complete`,
          activeForm: 'Signaling build complete',
          description: `Run: porch done ${state.id}\n\n${lastRound
            ? 'This records your answers; porch then requests the gate or moves on without another round.'
            : 'This marks the rebuttal as complete for re-verification.'}`,
          sequential: true,
        },
      ],
    };
  }

  // build_complete but no verifyConfig — shouldn't happen for build_verify, but handle gracefully
  return {
    status: 'error',
    phase: state.phase,
    iteration: state.iteration,
    error: `Phase ${state.phase} has build_complete=true but no verify config.`,
  };
}

/**
 * Handle the case where all reviewers approve.
 * Advances plan phase or requests gate.
 */
async function handleVerifyApproved(
  workspaceRoot: string,
  projectId: string,
  state: ProjectState,
  protocol: Protocol,
  statusPath: string,
  reviews: ReviewResult[],
  resolver?: ArtifactResolver,
): Promise<PorchNextResponse> {
  const gateName = getPhaseGate(protocol, state.phase);

  // For per_plan_phase: advance to next plan phase (no gate between phases)
  if (isPhased(protocol, state.phase) && state.plan_phases.length > 0) {
    const currentPlanPhase = getCurrentPlanPhase(state.plan_phases);
    if (currentPlanPhase) {
      const { phases: updatedPhases, moveToReview } = advancePlanPhase(
        state.plan_phases,
        currentPlanPhase.id,
      );

      state.plan_phases = updatedPhases;
      state.build_complete = false;
      state.iteration = 1;
      // Preserve history across plan phases for audit trail
      // (plan_phase field on each entry disambiguates iterations)

      if (moveToReview) {
        // All plan phases done — move to review.
        //
        // This boundary is a QUALITY feature as much as a context one: a builder
        // that enters review in a fresh context reads its own diff cold, without
        // the memory of intending the code to be correct.
        //
        // NOTE the coupling: the successor phase is hardcoded `'review'` here
        // (pre-existing), and the boundary id is derived from the same literal.
        // Record and event therefore cannot disagree — but a protocol whose
        // per_plan_phase phase transitions to a differently-named successor
        // would silently mis-target BOTH. Change them together, or derive both
        // from `getNextPhase`.
        state.phase = 'review';
        state.current_plan_phase = null;
        const reviewRefresh = refreshResponse(
          state,
          enterBoundary('review'),
          declaresEnter(protocol, 'review'),
        );
        await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} all plan phases complete → review`);
        if (reviewRefresh) return reviewRefresh;
        return next(workspaceRoot, projectId);
      }

      // Next plan phase
      const newCurrent = getCurrentPlanPhase(state.plan_phases);
      state.current_plan_phase = newCurrent?.id || null;
      // Fires on ADVANCE BETWEEN plan phases, which excludes the first one by
      // construction: entering `implement` IS entering plan phase 1, and this
      // code only runs when a phase completes and hands off to a successor. So
      // two refresh tasks can never fire back to back at that moment, without a
      // dedup rule anyone has to remember.
      const advanceRefresh = state.current_plan_phase
        ? refreshResponse(
            state,
            planPhaseBoundary(state.current_plan_phase),
            declaresPlanPhaseAdvance(protocol),
          )
        : null;
      await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} advance plan phase → ${state.current_plan_phase}`);
      if (advanceRefresh) return advanceRefresh;
      return next(workspaceRoot, projectId);
    }
  }

  // Request gate (for non-phased phases like specify, plan, review)
  if (gateName) {
    const changesRequested = reviews.filter(r => r.verdict === 'REQUEST_CHANGES').map(r => r.model);
    const reviewers = reviews.length > 0
      ? formatReviewerCount(reviews) +
        (changesRequested.length > 0 ? `; changes still requested by ${changesRequested.join(', ')}` : '')
      : undefined;
    // stdout carries porch next's JSON, so the no-PR warning goes to stderr.
    const warning = requestGate(state, gateName, { reviewers });
    if (warning) console.error(warning);
    state.build_complete = false;
    state.iteration = 1;
    state.history = [];
    // Issue #872: when CMAP completes for the PR-creating phase, expose a
    // canonical `pr_ready_for_human=true` so consumers don't have to derive
    // it from the protocol-specific gate shape. All five PR-emitting protocols
    // carry `gate: "pr"` on their PR-creating phase (#887 closed the BUGFIX gap).
    if (gateName === 'pr') {
      state.pr_ready_for_human = true;
    }
    await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${gateName} gate-requested`);

    return {
      status: 'gate_pending',
      phase: state.phase,
      iteration: 1,
      gate: gateName,
      tasks: [{
        subject: `Request human approval: ${gateName}`,
        activeForm: `Requesting ${gateName} approval`,
        description:
          (reviews.length === 0
            ? 'No consult reviewers ran for this phase (porch.consultation is "none" or "parent").\n\n'
            : `${reviewOutcome(state, reviews)} ${formatReviewerCount(reviews)}.\n\nReviewer verdicts:\n${formatVerdicts(reviews)}\n\n`) +
          `Porch does not notify the architect; run:\n\n${gateNoticeCommand(state.id, gateName, reviewers)}\n\n` +
          'STOP and wait for human approval.',
      }],
    };
  }

  // No gate — advance to next phase directly.
  const nextPhase = getNextPhase(protocol, state.phase);
  if (!nextPhase) {
    state.phase = 'verified';
    await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} protocol complete`);
    return next(workspaceRoot, projectId);
  }

  state.phase = nextPhase.id;
  state.iteration = 1;
  state.build_complete = false;
  state.history = [];

  // Extract plan phases when entering a per_plan_phase phase.
  //
  // PRE-EXISTING BUG, fixed here because Spec 1470 depends on it: the gated
  // (`next()`) and pre-approved paths both do this, but this ungated path did
  // not. ASPIR has no spec/plan gates, so plan→implement ALWAYS comes through
  // here — meaning ASPIR entered `implement` with an empty `plan_phases` and
  // never reached the per-plan-phase advance branch at all. That silently cost
  // ASPIR its per-phase iteration long before this project; it surfaces now
  // because ASPIR's declared `plan-phase:*` refresh boundaries could never fire
  // without it.
  if (isPhased(protocol, nextPhase.id)) {
    const planContent = (resolver ?? getResolver(workspaceRoot)).getPlanContent(state.id, state.title);
    if (planContent) {
      state.plan_phases = extractPlanPhases(planContent);
      if (state.plan_phases.length > 0) {
        state.current_plan_phase = state.plan_phases[0].id;
      }
    }
  }

  // ASPIR's path: no spec/plan gates, so the transition happens here rather than
  // on gate approval. Same boundary, same atomicity — and this is the protocol
  // that runs UNSUPERVISED, which is the case the fail-safes exist for.
  const directRefresh = refreshResponse(
    state,
    enterBoundary(nextPhase.id),
    declaresEnter(protocol, nextPhase.id),
  );
  await writeStateAndCommit(statusPath, state, `chore(porch): ${state.id} ${state.phase} phase-transition`);
  if (directRefresh) return directRefresh;
  return next(workspaceRoot, projectId);
}

/**
 * The verify task (Spec 1229, S9c): the same work whether or not the human is asked, then the
 * verify line and what `porch done` will do with it. Exported for its tests.
 */
export function verifyTaskDescription(state: ProjectState, protocol: Protocol): string {
  const line = verifyLine(state, protocol) ?? 'not asked';
  // The same rule porch done applies, so the task never says "nobody is asked" of a project that
  // done will hold at verify-approval (a legacy request with no reason recorded, for one).
  const asked = verifyAsked(state, protocol);
  const gate = verifyGate(protocol);
  const alreadyRequested = Boolean(gate && state.gates[gate]?.requested_at);
  const after = asked
    ? `${alreadyRequested ? `${gate} is already requested: porch done keeps the request` : 'porch done requests verify-approval'} ` +
      `and the project waits for the human; the architect relays the answer, ` +
      `and you then run: porch approve ${state.id} verify-approval --a-human-explicitly-approved-this\n` +
      `If the human says to skip it instead: porch verify ${state.id} --skip "<reason>"`
    : `porch done records verify as skipped ("${VERIFY_NOT_REQUESTED}") and finishes the protocol; nobody is asked.\n` +
      `If the architect asks for the human's verify-approval, record the ask first: porch verify ${state.id} --ask "<reason>"`;
  return [
    '## Verify before the merge',
    '',
    'The PR is approved and not merged. Do not merge it yet: porch hands the merge task once verify is recorded.',
    '',
    'Asked or not, every time:',
    '',
    "1. Show the PR's head running: `afx dev` on this worktree, or an install of the head, whatever runs this change.",
    '2. Write what you ran and what you saw in your thread (`codev/state/<builder-id>_thread.md`), then commit and push it.',
    '   It rides the PR to the base.',
    `3. Then run: porch done ${state.id}`,
    '',
    `verify: ${line}`,
    '',
    after,
    '',
    `After that, run porch next ${state.id} for the merge task.`,
  ].join('\n');
}

/**
 * Handle 'once' phases (BUGFIX, verify).
 * These don't have build/verify config — emit a single task.
 */
async function handleOncePhase(
  workspaceRoot: string,
  state: ProjectState,
  protocol: Protocol,
  phaseConfig: ProtocolPhase,
  resolver?: ArtifactResolver,
): Promise<PorchNextResponse> {
  // Try to load a prompt file for this phase
  const prompt = await buildPhasePrompt(workspaceRoot, state, protocol, resolver);

  // If prompt is just a generic fallback, try to use phase steps from protocol
  let description = prompt;
  if (phaseConfig.checks && phaseConfig.checks.length > 0) {
    description += `\n\nAfter completing the work, run these checks:\n${phaseConfig.checks.map(c => `- ${c}`).join('\n')}`;
  }

  // Verify phase (Spec 1229, contract 6): before the merge, on the PR's head. The builder always
  // shows the head running and writes it in its thread; the human is asked only on request. The
  // merge task comes from the terminal branch once verify's outcome is written.
  if (state.phase === VERIFY_PHASE) {
    return {
      status: 'tasks',
      phase: state.phase,
      iteration: state.iteration,
      tasks: [{
        subject: 'Verify: show the PR head running, before the merge',
        activeForm: 'Verifying the PR head before the merge',
        description: verifyTaskDescription(state, protocol),
        sequential: true,
      }],
    };
  }

  description += `\n\nWhen complete, run: porch done ${state.id}`;

  return {
    status: 'tasks',
    phase: state.phase,
    iteration: state.iteration,
    tasks: [{
      subject: `${phaseConfig.name}: Complete phase work`,
      activeForm: `Working on ${phaseConfig.name.toLowerCase()}`,
      description,
      sequential: true,
    }],
  };
}

/**
 * The first line of a gate task: what the reviews said (#2085). Derived from the verdicts — the
 * same code serves the approved path and the round-limit path, so it must not assume approval.
 */
function reviewOutcome(state: ProjectState, reviews: ReviewResult[]): string {
  const requested = reviews.filter(r => r.verdict === 'REQUEST_CHANGES');
  if (requested.length > 0) {
    const verdicts = reviews
      .map(r => `${r.model} ${r.skipped !== undefined ? 'SKIPPED' : r.verdict}`)
      .join(', ');
    const limit = state.force_advanced?.phase === (state.current_plan_phase || state.phase)
      ? state.force_advanced
      : undefined;
    const where = limit
      ? `Review round limit (${limit.max_iterations}) reached at round ${limit.iteration} with changes still requested`
      : 'Changes still requested';
    const answers = limit ? ` The builder's answers are in ${limit.rebuttal_file}.` : '';
    return `${where}. Verdicts: ${verdicts}.${answers} The gate is requested so a human decides.`;
  }
  return reviews.some(r => r.skipped !== undefined) ? 'All reviewers that ran approved.' : 'All reviewers approved!';
}

/**
 * Format review verdicts for display.
 */
function formatVerdicts(reviews: ReviewResult[]): string {
  return reviews
    .map(r => `  ${r.model}: ${r.skipped !== undefined ? `SKIPPED (${r.skipped})` : r.verdict}`)
    .join('\n');
}
