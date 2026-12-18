/**
 * Phase prompts for Porch
 *
 * Loads phase-specific prompts from the protocol's prompts/ directory.
 * Prompts are markdown files with {{variable}} placeholders.
 *
 * For build-verify cycles, when iteration > 1, previous build outputs
 * and review files are listed so Claude can read them for context.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ProjectState, Protocol, ProtocolPhase, PlanPhase, IterationRecord, PhaseConsultationConfig } from './types.js';
import { getPhaseConfig, isPhased, isBuildVerify, getBuildConfig } from './protocol.js';
import { findPlanFile, getCurrentPlanPhase, getPhaseContent } from './plan.js';
import { getProjectDir, resolveArtifactBaseName } from './state.js';
import type { ArtifactResolver } from './artifacts.js';
import { fetchIssue, type ForgeIssue } from '../../lib/github.js';
import { issueNumberFromPorchId } from '../../lib/issue-id.js';
import { getForgeCommand, loadForgeConfig } from '../../lib/forge.js';
import { resolveCodevFile, resolveCodevIncludes } from '../../lib/skeleton.js';
import { readHotTierFiles } from '../../lib/managed-block.js';
import { resolveConsultationModels } from './config.js';
import { reviewFileName } from './review-round.js';

/**
 * Get project summary from GitHub Issues, with spec-file fallback.
 *
 * Resolution order:
 * 1. GitHub issue title (via gh CLI) — primary source
 * 2. Spec file first heading — fallback for legacy/offline specs
 * 3. Project title from status.yaml — last resort
 */
export async function getProjectSummary(
  workspaceRoot: string,
  projectId: string,
  projectTitle?: string,
  prefetchedIssue?: ForgeIssue | null,
): Promise<string | null> {
  // 1. Try forge issue lookup (supports numeric and alphanumeric IDs like "ENG-123").
  // A caller that already fetched the issue passes it (null = fetched, not found).
  // `cwd` makes the lookup use the workspace's configured forge, not the GitHub default.
  const issue = prefetchedIssue !== undefined ? prefetchedIssue : await fetchIssue(projectId, { cwd: workspaceRoot });
  if (issue?.title) {
    return issue.title;
  }

  // 2. Fallback: read first heading from spec file
  const specsDir = path.join(workspaceRoot, 'codev', 'specs');
  if (fs.existsSync(specsDir)) {
    try {
      const files = fs.readdirSync(specsDir);
      // Match by project ID prefix (handles zero-padded IDs like 0076)
      const specFile = files.find(f => {
        if (!f.endsWith('.md')) return false;
        // Extract leading numeric prefix (handles both 42-name.md and 0042.name.md)
        const numMatch = f.match(/^(\d+)/);
        if (!numMatch) return false;
        const normalizedPrefix = numMatch[1].replace(/^0+/, '') || '0';
        const normalizedId = projectId.replace(/^0+/, '') || '0';
        return normalizedPrefix === normalizedId;
      });
      if (specFile) {
        const content = fs.readFileSync(path.join(specsDir, specFile), 'utf-8');
        // Extract first heading
        const headingMatch = content.match(/^#\s+(?:Specification:\s*)?(.+)$/m);
        if (headingMatch) {
          return headingMatch[1].trim();
        }
      }
    } catch {
      // Spec file read failed, continue to fallback
    }
  }

  // 3. Last resort: project title from status.yaml
  if (projectTitle) {
    return projectTitle;
  }

  return null;
}

/**
 * Load a prompt file using per-file unified resolution.
 * Each prompt file is resolved independently via .codev/ → codev/ → skeleton/,
 * so partial overrides work correctly (e.g., overriding just one prompt).
 */
function loadPromptFile(workspaceRoot: string, protocolName: string, promptFile: string): string | null {
  const relativePath = `protocols/${protocolName}/prompts/${promptFile}`;
  const resolved = resolveCodevFile(relativePath, workspaceRoot);
  if (!resolved) return null;
  // Resolve `{{> ...}}` includes (e.g. a phase's template) fresh through the
  // resolver, so phase prompts can pull in framework files (like the plan
  // template, with its required machine-readable phases JSON) without a
  // committed copy. Mirrors the spawn-side protocol.md inlining. #1011.
  return resolveCodevIncludes(fs.readFileSync(resolved, 'utf-8'), workspaceRoot);
}

/** The prompt file a phase runs from: its build config's `prompt`, else `<phase>.md`. */
function phasePromptFile(protocol: Protocol, phaseId: string): string {
  return getBuildConfig(protocol, phaseId)?.prompt || `${phaseId}.md`;
}

/**
 * Whether porch hands a phase's builder the `consult` commands for its `consultation` block: the
 * phase's prompt renders `{{consult_commands}}`. Only those commands write review files where
 * porch counts them. RESEARCH declares its lanes but has no phase prompts; its builder runs the
 * reviews from the spawn prompt into `codev/research/`, so porch cannot count them (#2241).
 */
export function promptRendersConsultCommands(
  workspaceRoot: string,
  protocolName: string,
  protocol: Protocol,
  phaseId: string,
): boolean {
  const prompt = loadPromptFile(workspaceRoot, protocolName, phasePromptFile(protocol, phaseId));
  return prompt?.includes('{{consult_commands}}') ?? false;
}

/**
 * Resolve a forge concept command for a prompt: `pr-create` for the PR-opening
 * prompts (#1455), `pr-merge` for PIR's merge step (#1903).
 *
 * Mirrors the `pr-merge` injection in porch/next.ts. Prompts must not hardcode
 * `gh pr create` / `gh pr merge`: a project with `forge.provider` set would
 * otherwise shell out to `gh` at the protocol's most important writes.
 */
function resolveConceptCommand(workspaceRoot: string, concept: 'pr-create' | 'pr-merge', manual: string): string {
  const command = getForgeCommand(concept, loadForgeConfig(workspaceRoot));
  // The disabled form must FAIL, not comment: a `# …` line is valid shell that
  // exits 0, so an agent running the block would read "PR opened" from silence.
  return command ?? `{ echo '${concept} is disabled for this forge — ${manual}' >&2; false; }`;
}

/**
 * The issue a project is driven by, for the `{{issue.*}}` variables (#1903).
 */
interface PromptIssue {
  number: string;
  title?: string;
}

/**
 * Render a builder-run consultation (`{{consult_commands}}` / `{{consult_verdicts}}`).
 *
 * The lanes come from `resolveConsultationModels` — the resolver `porch next` uses for a verify
 * step — so `.codev/config.json` `porch.consultation` decides what the builder runs here too.
 * Before this, the BUGFIX/AIR PR prompts hardcoded three `consult` lines and the project's lane
 * list was silently ignored (#1902).
 */
export function renderConsultation(
  workspaceRoot: string,
  protocol: string,
  consultation: PhaseConsultationConfig,
): { commands: string; verdicts: string } {
  const { models, mode } = resolveConsultationModels(workspaceRoot, consultation.models, protocol, consultation.type);
  if (mode === 'none') {
    return {
      commands: '# .codev/config.json sets porch.consultation to "none": this project runs no consultation.',
      verdicts: 'none (porch.consultation is "none")',
    };
  }
  if (mode === 'parent') {
    return {
      commands: '# .codev/config.json sets porch.consultation to "parent": the architect reviews directly; run no consult.',
      verdicts: 'architect review (porch.consultation is "parent")',
    };
  }
  return {
    commands: models.map(m => `consult -m ${m} --protocol ${protocol} --type ${consultation.type}`).join('\n'),
    verdicts: models.map(m => `${m}=<APPROVE|REQUEST_CHANGES>`).join(', '),
  };
}

/**
 * Substitute template variables in a prompt.
 *
 * Names are `\w+` or dotted (`{{issue.number}}`). An unknown name is left as written.
 */
function substituteVariables(
  prompt: string,
  state: ProjectState,
  artifactBaseName: string,
  workspaceRoot: string,
  planPhase?: PlanPhase | null,
  summary?: string | null,
  issue?: PromptIssue | null,
  consultation?: PhaseConsultationConfig,
): string {
  const variables: Record<string, string> = {
    project_id: state.id,
    title: state.title,
    artifact_name: artifactBaseName,
    current_state: state.phase,
    protocol: state.protocol,
    pr_create_command: resolveConceptCommand(workspaceRoot, 'pr-create', 'open the PR manually'),
    pr_merge_command: resolveConceptCommand(workspaceRoot, 'pr-merge', 'merge the PR manually'),
  };

  if (consultation) {
    const rendered = renderConsultation(workspaceRoot, state.protocol, consultation);
    variables.consult_commands = rendered.commands;
    variables.consult_verdicts = rendered.verdicts;
  }

  // Add summary/goal if available
  if (summary) {
    variables.summary = summary;
    variables.goal = summary;  // Alias for convenience
  }

  if (planPhase) {
    variables.plan_phase_id = planPhase.id;
    variables.plan_phase_title = planPhase.title;
  }

  if (issue) {
    variables['issue.number'] = issue.number;
    if (issue.title) variables['issue.title'] = issue.title;
  }

  // Replace {{variable}} / {{dotted.variable}} with values
  const result = prompt.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (match, varName) => {
    return variables[varName] || match;
  });

  // A prompt that asks for reviewers but got none rendered would hand the builder a PR step with
  // no consult commands. The usual cause is a local protocol.json older than its prompt (no
  // `consultation` block on the phase), so fail here instead of shipping the literal token.
  const unrendered = result.match(/\{\{consult_(?:commands|verdicts)\}\}/);
  if (unrendered) {
    throw new Error(
      `Protocol "${state.protocol}", phase "${state.phase}": the prompt uses ${unrendered[0]} but the phase ` +
        'declares no "consultation" block in protocol.json, so it would reach the builder with no reviewers. ' +
        'Add "consultation": {"type": "<review type>", "models": [...]} to that phase (a local protocol.json ' +
        'older than its prompt is the usual cause).',
    );
  }
  return result;
}

/**
 * Build a header listing all previous iteration files.
 * Claude can read these files to understand the history and feedback.
 */
function buildHistoryHeader(history: IterationRecord[], currentIteration: number, state: ProjectState, workspaceRoot: string): string {
  const lines: string[] = [
    '# REVISION REQUIRED',
    '',
    `This is iteration ${currentIteration}. Previous iterations received feedback from reviewers.`,
    '',
    '**Read the files below to understand the history and address the feedback.**',
    '',
    '## Previous Iterations',
    '',
  ];

  for (const record of history) {
    lines.push(`### Iteration ${record.iteration}`);
    lines.push('');

    if (record.build_output) {
      lines.push(`**Build Output:** \`${record.build_output}\``);
    }

    if (record.reviews.length > 0) {
      lines.push('');
      lines.push('**Reviews:**');
      for (const review of record.reviews) {
        const icon = review.verdict === 'APPROVE' ? '✓' :
                     review.verdict === 'COMMENT' ? '💬' : '✗';
        lines.push(`- ${review.model} (${icon} ${review.verdict}): \`${review.file}\``);
      }
    }
    lines.push('');
  }

  lines.push('## Instructions');
  lines.push('');
  lines.push('1. Read the review files above to understand the feedback');
  lines.push('2. Address any legitimate REQUEST_CHANGES issues');
  lines.push('3. Consider suggestions from COMMENT and APPROVE reviews');
  lines.push('4. **If a reviewer concern is a false positive**, write a rebuttal (see below)');
  lines.push('');

  // Add rebuttal instructions
  const projectDir = getProjectDir(workspaceRoot, state.id, state.title);
  const rebuttalPath = path.join(projectDir, reviewFileName(state, 'rebuttals.md', currentIteration - 1));

  lines.push('## Rebuttals (Dispute False Positives)');
  lines.push('');
  lines.push('If you believe a reviewer concern is a false positive (e.g., based on outdated framework knowledge),');
  lines.push(`write your rebuttal to: \`${rebuttalPath}\``);
  lines.push('');
  lines.push('Format each disputed concern as a section:');
  lines.push('```');
  lines.push('## Disputed: [Brief description of the concern]');
  lines.push('');
  lines.push('[Your explanation of why this is a false positive, with evidence]');
  lines.push('```');
  lines.push('');
  lines.push('Rebuttals are passed as context to reviewers in the next iteration.');
  lines.push('Only dispute genuinely incorrect feedback — still fix legitimate issues.');
  lines.push('');

  return lines.join('\n');
}

/**
 * Build the always-on "hot tier" context block (Spec 987).
 *
 * Resolves the capped `arch-critical.md` and `lessons-critical.md` via the
 * four-tier chain and returns them verbatim, to be prepended to EVERY phase
 * prompt. This is the always-on consumption surface for porch-driven builders:
 * the tiny, hard-capped hot files are unconditionally in context at every phase,
 * not a "go read this file" pointer. Returns '' if neither file resolves (no crash).
 */
export function buildHotTierContext(workspaceRoot: string): string {
  const parts = readHotTierFiles(workspaceRoot);
  if (parts.length === 0) return '';
  return (
    '# Always-On Engineering Context (hot tier)\n\n' +
    'Curated, always-injected guidance — consult before deciding. Use each ' +
    '"consult when…" map to open the full arch.md / lessons-learned.md when relevant.\n\n' +
    parts.join('\n\n') +
    '\n\n---\n\n'
  );
}

/** Spec 2458: the shared "Your estimate" section, a framework file resolved like any other. */
export const ESTIMATE_FRAGMENT_PATH = 'protocols/progress-estimate.md';

/**
 * Spec 2458: the section telling a builder to set its estimate with `porch progress`, with
 * `{{project_id}}` replaced by the project's id. Resolved through the four-tier chain, so an
 * adopter's `.codev/` copy wins. '' when no tier has the file.
 */
export function buildEstimateFragment(workspaceRoot: string, projectId: string): string {
  const resolved = resolveCodevFile(ESTIMATE_FRAGMENT_PATH, workspaceRoot);
  if (!resolved) return '';
  return fs.readFileSync(resolved, 'utf-8').trim().replaceAll('{{project_id}}', projectId);
}

/** Spec 2458: `task` ending with the estimate section, or `task` as it is when there is none. */
export function withEstimateFragment(task: string, workspaceRoot: string, projectId: string): string {
  const fragment = buildEstimateFragment(workspaceRoot, projectId);
  return fragment ? `${task.trimEnd()}\n\n${fragment}\n` : task;
}

/**
 * Build a prompt for the current phase: the composed phase prompt, ending with the estimate
 * section (Spec 2458) on every path, so every phase task of every protocol carries it.
 */
export async function buildPhasePrompt(
  workspaceRoot: string,
  state: ProjectState,
  protocol: Protocol,
  resolver?: ArtifactResolver
): Promise<string> {
  const prompt = await composePhasePrompt(workspaceRoot, state, protocol, resolver);
  return withEstimateFragment(prompt, workspaceRoot, state.id);
}

/**
 * Compose the prompt for the current phase, without the estimate section: for a caller that adds
 * more to the task and then ends it with {@link withEstimateFragment} itself (porch's once-phase
 * tasks). Every other caller takes {@link buildPhasePrompt}.
 * Loads from protocol's prompts/ directory if available, otherwise uses fallback.
 *
 * For build-verify phases with iteration > 1, lists previous build outputs
 * and review files so Claude can read them for context.
 *
 * The always-on hot tier (Spec 987) is prepended to every returned prompt.
 */
export async function composePhasePrompt(
  workspaceRoot: string,
  state: ProjectState,
  protocol: Protocol,
  resolver?: ArtifactResolver
): Promise<string> {
  // Always-on hot tier — prepended to every prompt this function returns.
  const hotTier = buildHotTierContext(workspaceRoot);

  const phaseConfig = getPhaseConfig(protocol, state.phase);
  if (!phaseConfig) {
    return hotTier + buildFallbackPrompt(state, 'unknown');
  }

  // The driving issue, fetched once: it feeds the `{{issue.*}}` variables and the Goal
  // header. The porch id is not always the issue id (BUGFIX uses `bugfix-<N>`), so derive it.
  const issueNumber = issueNumberFromPorchId(state.id);
  const forgeIssue = issueNumber ? await fetchIssue(issueNumber, { cwd: workspaceRoot }) : null;
  const issue: PromptIssue | null = issueNumber ? { number: issueNumber, title: forgeIssue?.title } : null;

  // Get project summary from GitHub Issues (with spec-file fallback)
  const summary = await getProjectSummary(workspaceRoot, state.id, state.title, issueNumber ? forgeIssue : undefined);

  // Get current plan phase for phased protocols
  let currentPlanPhase: PlanPhase | null = null;

  if (isPhased(protocol, state.phase) && state.plan_phases.length > 0) {
    currentPlanPhase = getCurrentPlanPhase(state.plan_phases);
  }

  // Build history header if this is a retry iteration
  // Filter history by current plan phase to avoid mixing context from other phases
  let historyHeader = '';
  if (isBuildVerify(protocol, state.phase) && state.iteration > 1 && state.history.length > 0) {
    const currentPhase = state.current_plan_phase || undefined;
    const phaseHistory = state.history.filter(
      h => (h.plan_phase || undefined) === currentPhase
    );
    if (phaseHistory.length > 0) {
      historyHeader = buildHistoryHeader(phaseHistory, state.iteration, state, workspaceRoot);
    }
  }

  // Build user answers section if they asked clarifying questions
  let userAnswersSection = '';
  if (state.context?.user_answers) {
    userAnswersSection = `# User Answers to Your Questions\n\n${state.context.user_answers}\n\n---\n\n`;
  }

  // Resolve canonical artifact base name (prevents doubled IDs like "364-0364-name")
  const artifactBaseName = resolveArtifactBaseName(workspaceRoot, state.id, state.title, resolver);

  // Try to load prompt using per-file unified resolution
  {
    const promptContent = loadPromptFile(workspaceRoot, state.protocol, phasePromptFile(protocol, state.phase));
    if (promptContent) {
      let result = substituteVariables(promptContent, state, artifactBaseName, workspaceRoot, currentPlanPhase, summary, issue, phaseConfig.consultation);

      // Add goal/summary header if available
      if (summary) {
        result = `## Goal\n\n${summary}\n\n---\n\n` + result;
      }

      // Add user answers if Claude asked clarifying questions
      if (userAnswersSection) {
        result = userAnswersSection + result;
      }

      // Add plan phase context if applicable
      if (currentPlanPhase) {
        result = addPlanPhaseContext(workspaceRoot, state, currentPlanPhase, result, resolver);
      }

      // Prepend history if this is a retry
      if (historyHeader) {
        result = historyHeader + '\n\n---\n\n' + result;
      }

      return hotTier + result;
    }
  }

  // Fallback to generic prompt if no protocol prompt found
  let fallback = buildFallbackPrompt(state, phaseConfig.name, currentPlanPhase, summary);

  // Prepend history if this is a retry
  if (historyHeader) {
    fallback = historyHeader + '\n\n---\n\n' + fallback;
  }

  return hotTier + fallback;
}

/**
 * Add plan phase context from the plan file.
 */
function addPlanPhaseContext(
  workspaceRoot: string,
  state: ProjectState,
  planPhase: PlanPhase,
  prompt: string,
  resolver?: ArtifactResolver
): string {
  // Use resolver if available, otherwise fall back to filesystem
  let planContent: string | null = null;
  if (resolver) {
    planContent = resolver.getPlanContent(state.id, state.title);
  } else {
    const planPath = findPlanFile(workspaceRoot, state.id, state.title);
    if (planPath) {
      try { planContent = fs.readFileSync(planPath, 'utf-8'); } catch { /* ignore */ }
    }
  }
  if (!planContent) {
    return prompt;
  }

  try {
    const phaseContent = getPhaseContent(planContent, planPhase.id);
    if (phaseContent) {
      return prompt + `\n\n## Current Plan Phase Details\n\n**${planPhase.id}: ${planPhase.title}**\n\n${phaseContent}\n`;
    }
  } catch {
    // Ignore errors reading plan
  }

  return prompt;
}


/**
 * Build a fallback prompt when no protocol prompt is found.
 */
function buildFallbackPrompt(
  state: ProjectState,
  phaseName: string,
  planPhase?: PlanPhase | null,
  summary?: string | null
): string {
  let prompt = `# Phase: ${phaseName}

You are executing the ${phaseName} phase of the ${state.protocol.toUpperCase()} protocol.

## Context

- **Project ID**: ${state.id}
- **Project Title**: ${state.title}
- **Protocol**: ${state.protocol}
`;

  if (planPhase) {
    prompt += `- **Plan Phase**: ${planPhase.id} - ${planPhase.title}\n`;
  }

  // Add goal from GitHub issue / spec summary
  if (summary) {
    prompt += `\n## Goal\n\n${summary}\n`;
  }

  prompt += `
## Task

Complete the work for this phase according to the protocol.

`;

  return prompt;
}
