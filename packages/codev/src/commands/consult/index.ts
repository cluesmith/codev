/**
 * consult - AI consultation with external models
 *
 * Three modes:
 * 1. General — ad-hoc prompts via --prompt or --prompt-file
 * 2. Protocol — structured reviews via --protocol + --type
 * 3. Stats — consultation metrics (delegated to stats.ts, handled in cli.ts)
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, execSync, execFileSync, type ChildProcess } from 'node:child_process';
import { tmpdir, homedir } from 'node:os';
import { createRequire } from 'node:module';
import chalk from 'chalk';
import * as yaml from 'js-yaml';
import { Codex } from '@openai/codex-sdk';
import { readCodevFile, findWorkspaceRoot } from '../../lib/skeleton.js';
import { resolveDefaultBranch } from '../../lib/default-branch.js';
import { loadConfig, findConfigSource } from '../../lib/config.js';
import {
  resolveLaneModel,
  resolveReasoningEffort,
  validateModelId,
  assertLaneAcceptsModelOverride,
  type ConfigurableLane,
} from '../../lib/consult-lanes.js';
import type { ModelReasoningEffort } from '@openai/codex-sdk';
import { getResolver, GitRefResolver, type ArtifactResolver } from '../porch/artifacts.js';
import { LANE_SKIPPED_FIELD } from '../porch/verdict.js';
import { reviewRoundNumber } from '../porch/review-round.js';
import { MetricsDB } from './metrics.js';
import {
  buildCodexReviewConfig,
  codexSandboxReadByHand,
  describeCodexIsolation,
  listCodexMcpServers,
  pickProbeFile,
  probeCodexSandboxRead,
  resolveWindowsSandboxChoice,
  type CodexLaunch,
  type WindowsSandboxChoice,
} from './codex-isolation.js';
import {
  NO_COMMANDS_BUT_SANDBOX_READS_WARNING,
  blindRunMessage,
  describeCommandTally,
  emptyCommandTally,
  judgeCodexCommands,
  probeCouldNotRunWarning,
  reviewNeedsWorkspace,
  tallyCodexCommand,
  type CodexCommandTally,
} from './codex-commands.js';
import { windowsZeroCommandsMessage } from './windows/codex-sandbox.js';
import { extractUsage, extractReviewText, type ClaudeResultLike, type UsageData } from './usage-extractor.js';
import { executeForgeCommandDetailed } from '../../lib/forge.js';
import { preflightAgyAuth, recordAgyAuthState, type AgyAuthPreflight, type AgyAuthState } from './agy-auth-cache.js';
import { readDotenvFile } from '../../lib/dotenv.js';
import {
  CLAUDE_BIN_ENV,
  CLAUDE_UPDATE_HINT,
  ClaudePreflightError,
  claudeLaunch,
  claudeLoginRemedy,
  credentialOrigin,
  excerpt,
  preflightClaude,
  type ClaudePreflight,
} from '../../lib/claude-cli.js';
import {
  snapshotTree,
  diffTreeSnapshots,
  diffRepositoryIdentity,
  relativeOutputPath,
  formatTreeChangeWarning,
  formatRepositoryMovedWarning,
  formatSnapshotLostWarning,
  appendTreeChangeWarningToOutput,
} from './tree-tripwire.js';
import { containsBuildersSegment } from '../../agent-farm/utils/builder-worktree-identity.js';
import { commandLaunch } from '../../lib/platform/command-launch.js';
// The agy resolver lives on its own so Tower can use it without this module (Spec 2093).
import { agyRespondsToVersion, isRealAgyCli, resolveAgyBin } from './agy-bin.js';
export { agyRespondsToVersion, isRealAgyCli, resolveAgyBin };
import { detectProjectIdFromCwd } from '../../lib/worktree-project-id.js';
import { branchBase, phaseScope, type PhaseScope } from './phase-scope.js';

// Content reference — resolved artifact content with a display label
interface ContentRef {
  content: string;
  label: string;
}

// Model configuration
interface ModelConfig {
  cli: string;
  args: string[];
  envVar: string | null;
}

const MODEL_CONFIGS: Record<string, ModelConfig> = {
  // gemini dispatches to the Antigravity CLI (`agy`) via runAgyConsultation —
  // this entry exists only for model validation and the `pro` alias; its
  // cli/args are NOT used for dispatch (agy's binary path is resolved at runtime).
  gemini: { cli: 'agy', args: [], envVar: null },
  hermes: { cli: 'hermes', args: ['chat', '-q'], envVar: null },
};

// Lanes with a dedicated runner (runClaudeConsultation, runCodexConsultation) rather than a
// MODEL_CONFIGS entry. Listed so model validation accepts them.
const RUNNER_LANES = ['claude', 'codex'];

// Prevent E2BIG when passing very large prompts to CLI backends.
// Large payloads are written to a temp file and referenced in the query.
const CLI_PROMPT_INLINE_MAX_CHARS = 100_000;

// Model aliases
const MODEL_ALIASES: Record<string, string> = {
  pro: 'gemini',
  gpt: 'codex',
  opus: 'claude',
};

export interface ConsultOptions {
  model: string;
  // General mode
  prompt?: string;
  promptFile?: string;
  // Protocol mode
  protocol?: string;
  type?: string;
  issue?: string;
  // Read spec/plan from this git ref instead of the local workspace.
  // Defaults to the PR's headRefName when --issue resolves to a PR.
  // Closes #777 Defect A.
  branch?: string;
  // For `--type integration` (#1113) and `--type pr` (#2304). When set, the diff
  // is computed locally as a three-dot diff anchored on this base
  // (origin/<base>...origin/<head>) instead of read from the forge (the PR's
  // host-recorded base). Only an integration review falls back to config
  // `consult.integrationBranch`.
  base?: string;
  // Per-invocation model override (spec 1286). Outranks `consult.models.<lane>`; applies to
  // whichever lane `-m` selected, so there are deliberately no per-lane variants of this flag.
  modelId?: string;
  // Porch flags
  output?: string;
  planPhase?: string;
  context?: string;
  projectId?: string;
}

// Metrics context for passing invocation metadata to recording functions
interface MetricsContext {
  timestamp: string;
  model: string;
  reviewType: string | null;
  subcommand: string;
  protocol: string;
  projectId: string | null;
  workspacePath: string;
}

// Helper to record a metrics entry, opening and closing the DB
function recordMetrics(ctx: MetricsContext, extra: {
  /**
   * The provider model id that actually ran; null when no model was chosen (spec 1286).
   *
   * Required, not optional, so the compiler names every call site that produces a metrics row —
   * an optional field would let a lane silently record NULL and look like a data bug later.
   */
  modelId: string | null;
  durationSeconds: number;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  exitCode: number;
  errorMessage: string | null;
}): void {
  try {
    const db = new MetricsDB();
    try {
      db.record({
        timestamp: ctx.timestamp,
        model: ctx.model,
        modelId: extra.modelId,
        reviewType: ctx.reviewType,
        subcommand: ctx.subcommand,
        protocol: ctx.protocol,
        projectId: ctx.projectId,
        durationSeconds: extra.durationSeconds,
        inputTokens: extra.inputTokens,
        cachedInputTokens: extra.cachedInputTokens,
        outputTokens: extra.outputTokens,
        costUsd: extra.costUsd,
        exitCode: extra.exitCode,
        workspacePath: ctx.workspacePath,
        errorMessage: extra.errorMessage,
      });
    } finally {
      db.close();
    }
  } catch (err) {
    console.error(`[warn] Failed to record metrics: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Validate name to prevent directory traversal attacks.
 * Only allows alphanumeric, hyphen, and underscore characters.
 */
function isValidRoleName(name: string): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(name);
}

/**
 * Load the consultant role.
 * Checks local codev/roles/consultant.md first, then falls back to embedded skeleton.
 */
function loadRole(workspaceRoot: string): string {
  const role = readCodevFile('roles/consultant.md', workspaceRoot);
  if (!role) {
    throw new Error(
      'consultant.md not found.\n' +
      'Checked: local codev/roles/consultant.md and embedded skeleton.\n' +
      'Run from a codev-enabled project or install @cluesmith/codev globally.'
    );
  }
  return role;
}

/**
 * Resolve protocol prompt template.
 * 1. If --protocol given → codev/protocols/<protocol>/consult-types/<type>-review.md
 * 2. If --type alone → codev/consult-types/<type>-review.md
 * 3. Error if file not found
 */
function resolveProtocolPrompt(workspaceRoot: string, protocol: string | undefined, type: string): string {
  const templateName = `${type}-review.md`;

  const relativePath = protocol
    ? `protocols/${protocol}/consult-types/${templateName}`
    : `consult-types/${templateName}`;

  const content = readCodevFile(relativePath, workspaceRoot);

  if (!content) {
    const location = protocol
      ? `codev/protocols/${protocol}/consult-types/${templateName}`
      : `codev/consult-types/${templateName}`;
    throw new Error(`Prompt template not found: ${location}`);
  }

  return content;
}

/**
 * Keys this process took from `<workspace>/.env` rather than the shell. `process.env` cannot say
 * where a value came from, and a credential injected from `.env` silently outranks the stored
 * login — so the lanes' auth lines read this to name the file (#1754).
 */
const dotenvKeys = new Set<string>();

/**
 * Load `<workspace>/.env` into `process.env`, for any key the shell has not set. The parsing rules
 * live in `readDotenvFile`, which `codev doctor` shares without touching its own `process.env`.
 */
function loadDotenv(workspaceRoot: string): void {
  for (const [key, value] of Object.entries(readDotenvFile(workspaceRoot))) {
    // Only set if not already in environment
    if (!(key in process.env)) {
      process.env[key] = value;
      dotenvKeys.add(key);
    }
  }
}

/**
 * Find spec content by project ID using the artifact resolver.
 * Returns a ContentRef with content and label, or null if not found.
 *
 * Accepts an explicit `resolver` to support reading from a git ref (#777
 * Defect A) instead of the architect's local workspace. When omitted,
 * falls back to the workspace-root resolver from `.codev/config.json`.
 */
function findSpecContent(workspaceRoot: string, id: string, resolver?: ArtifactResolver): ContentRef | null {
  const r = resolver ?? getResolver(workspaceRoot);
  const content = r.getSpecContent(id, '');
  if (!content) return null;
  const label = r.findSpecBaseName(id, '') ?? id;
  return { content, label };
}

/**
 * Find plan content by project ID using the artifact resolver.
 * Returns a ContentRef with content and label, or null if not found.
 *
 * Accepts an explicit `resolver` to support reading from a git ref (#777
 * Defect A) instead of the architect's local workspace.
 */
function findPlanContent(workspaceRoot: string, id: string, resolver?: ArtifactResolver): ContentRef | null {
  const r = resolver ?? getResolver(workspaceRoot);
  const content = r.getPlanContent(id, '');
  if (!content) return null;
  const baseName = r.findSpecBaseName(id, '') ?? id;
  return { content, label: baseName };
}

/**
 * Check if running in a builder worktree
 */
function isBuilderContext(): boolean {
  return containsBuildersSegment(process.cwd());
}

interface BuilderProjectState {
  id: string;
  title: string;
  currentPlanPhase: string | null;
  phase: string;
  iteration: number;
  projectDir: string;
  /** Rounds on file before the last rollback, by phase or plan phase (#2271); absent means none. */
  priorReviewRounds?: Record<string, number>;
}

/**
 * Get builder project state from status.yaml
 */
function getBuilderProjectState(workspaceRoot: string, projectId?: string): BuilderProjectState {
  const projectsDir = path.join(workspaceRoot, 'codev', 'projects');
  if (!fs.existsSync(projectsDir)) {
    throw new Error('No project state found. Are you in a builder worktree?');
  }

  // As porch's findProjectInDir: a project dir is one holding a status.yaml.
  const entries = fs.readdirSync(projectsDir);
  const projectDirs = entries.filter(e => {
    return fs.statSync(path.join(projectsDir, e)).isDirectory() && fs.existsSync(path.join(projectsDir, e, 'status.yaml'));
  });

  if (projectDirs.length === 0) {
    throw new Error('No project found in codev/projects/');
  }
  // Never list the project dirs in an error: a long-lived repo has thousands (#1898).
  const hint = `${projectDirs.length} projects in codev/projects/; pass --issue <N> or --project-id <id>`;
  // Same rule as porch's findProjectInDir: the dir is `<id>` or `<id>-<slug>`.
  const dirFor = (id: string): string | undefined => {
    const lower = id.toLowerCase();
    return projectDirs.find(d => {
      const name = d.toLowerCase();
      return name === lower || name.startsWith(`${lower}-`);
    });
  };
  let dir: string;
  if (projectId) {
    // Direct lookup by project ID (passed via --project-id from porch). A hand-typed bare
    // number may mean a bugfix project, so fall back to `bugfix-<id>`; a worktree-derived ID
    // below is already exact and gets no fallback.
    const matched = dirFor(projectId) ?? dirFor(`bugfix-${projectId}`);
    if (!matched) {
      throw new Error(`Project ${projectId} not found (${hint})`);
    }
    dir = matched;
  } else if (projectDirs.length > 1) {
    // Multiple project dirs — resolve the worktree's project exactly as porch does,
    // which covers slugless worktrees (.builders/bugfix-N), subdirs, and tracker keys.
    const cwd = process.cwd();
    const worktreeId = detectProjectIdFromCwd(cwd);
    if (!worktreeId) {
      throw new Error(`Multiple projects found and no project ID in worktree path ${cwd} (${hint})`);
    }
    const matched = dirFor(worktreeId);
    if (!matched) {
      throw new Error(`Multiple projects found and none match worktree ID ${worktreeId} (${hint})`);
    }
    dir = matched;
  } else {
    dir = projectDirs[0];
  }
  const statusPath = path.join(projectsDir, dir, 'status.yaml');
  if (!fs.existsSync(statusPath)) {
    throw new Error(`status.yaml not found in ${dir}`);
  }

  const content = fs.readFileSync(statusPath, 'utf-8');

  // Simple YAML parsing for the fields we need
  // Handles both numeric IDs (e.g., '0042') and prefixed IDs (e.g., 'bugfix-512')
  const idMatch = content.match(/^id:\s*'?([^\s']+)'?\s*$/m);
  const titleMatch = content.match(/^title:\s*(.+)$/m);
  const planPhaseMatch = content.match(/^current_plan_phase:\s*(.+)$/m);
  const phaseMatch = content.match(/^phase:\s*(.+)$/m);
  const iterationMatch = content.match(/^iteration:\s*(\d+)/m);

  const id = idMatch?.[1] ?? '';
  const title = titleMatch?.[1]?.trim() ?? '';
  const rawPlanPhase = planPhaseMatch?.[1]?.trim() ?? 'null';
  const currentPlanPhase = rawPlanPhase === 'null' ? null : rawPlanPhase;
  const phase = phaseMatch?.[1]?.trim() ?? '';
  const iteration = parseInt(iterationMatch?.[1] ?? '1', 10);
  const projectDir = path.join(projectsDir, dir);
  // A map, so read with the YAML parser rather than a line pattern. A file that will not parse is
  // an error, never "no earlier rounds": that would number the round over the old record.
  let parsed: { prior_review_rounds?: Record<string, number> } | null;
  try {
    parsed = yaml.load(content) as typeof parsed;
  } catch (err) {
    throw new Error(`Could not read ${statusPath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const priorReviewRounds = parsed?.prior_review_rounds;

  return { id, title, currentPlanPhase, phase, iteration, projectDir, ...(priorReviewRounds ? { priorReviewRounds } : {}) };
}

/**
 * Compute a persistent output path for consultation results.
 *
 * When --output is not explicitly provided, this generates a path in the
 * project directory so results survive Claude Code's temp file cleanup.
 *
 * Pattern: codev/projects/<id>-<name>/<id>-<phase>-iter<N>-<model>.txt
 *
 * This matches the name porch's review-round.ts gives the round (reviewFileName),
 * so porch can find the results.
 */
function computePersistentOutputPath(state: BuilderProjectState, model: string): string {
  const phase = state.currentPlanPhase || state.phase;
  // Numbered as porch numbers the round, so after a rollback the old round's file is not overwritten.
  const fileName = `${state.id}-${phase}-iter${reviewRoundNumber(state.priorReviewRounds, phase, state.iteration)}-${model}.txt`;
  return path.join(state.projectDir, fileName);
}

/**
 * Log query to history file
 */
function logQuery(workspaceRoot: string, model: string, query: string, duration?: number): void {
  try {
    const logDir = path.join(workspaceRoot, '.consult');
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }

    const logFile = path.join(logDir, 'history.log');
    const timestamp = new Date().toISOString();
    const queryPreview = query.substring(0, 100).replace(/\n/g, ' ');
    const durationStr = duration !== undefined ? ` duration=${duration.toFixed(1)}s` : '';

    fs.appendFileSync(logFile, `${timestamp} model=${model}${durationStr} query=${queryPreview}...\n`);
  } catch {
    // Logging failure should not block consultation
  }
}

/**
 * Check if a command exists
 */
function commandExists(cmd: string): boolean {
  return commandLaunch().commandExists(cmd, () => {
    try {
      execSync(`which ${cmd}`, { stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Shipped default model id for the codex consult lane (#1288).
 *
 * The `-sol` suffix is LOAD-BEARING. Both plain `gpt-5.6` and `gpt-5.6-codex`
 * were live-probed on 2026-07-29 and rejected by Codex with a ChatGPT account
 * ("The '<id>' model is not supported when using Codex with a ChatGPT
 * account."). Do not "simplify" this id — `default-models.test.ts` guards it.
 */
export const DEFAULT_CODEX_MODEL = 'gpt-5.6-sol';

/** Shipped default reasoning effort for the codex consult lane. */
export const DEFAULT_CODEX_REASONING_EFFORT = 'medium' as const;

/** Shipped default model id for the claude consult lane (#1288). */
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5';

interface CodexModelPricing {
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
}

/**
 * Per-1M-token codex rates, keyed by model id. Verified against
 * https://developers.openai.com/api/docs/pricing on 2026-07-30.
 *
 * Only OpenAI's *standard* tier is modelled; the separate long-context tier
 * (charged above the standard context threshold) is not, so cost is
 * under-reported for unusually large consultations.
 *
 * A model id absent from this table yields `costUsd: null` rather than a cost
 * computed from some other model's rates — a confidently wrong number is worse
 * than none.
 */
const CODEX_PRICING: Record<string, CodexModelPricing> = {
  'gpt-5.6-sol': { inputPer1M: 5.00, cachedInputPer1M: 0.50, outputPer1M: 30.00 },
};

/**
 * Compute codex consultation cost in USD, or null when the model's published
 * rates are unknown.
 */
export function computeCodexCost(
  model: string,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number,
  workspaceRoot?: string,
): number | null {
  // `consult.pricing.codex` (spec 1286) outranks the shipped table, so a workspace running a model
  // Codev has no rates for can still get real costs instead of nulls. Optional param: main's
  // 4-arg callers and tests are unaffected.
  const configured = workspaceRoot ? loadConfig(workspaceRoot).consult?.pricing?.codex : undefined;
  const pricing = configured ?? CODEX_PRICING[model];
  if (!pricing) return null;
  const uncached = inputTokens - cachedInputTokens;
  return (uncached / 1_000_000) * pricing.inputPer1M
       + (cachedInputTokens / 1_000_000) * pricing.cachedInputPer1M
       + (outputTokens / 1_000_000) * pricing.outputPer1M;
}


/** A lane's resolved model id plus enough provenance to name the source in an error. */
export interface LaneModelChoice {
  id: string;
  /** The config key that supplied the id, or null for the flag / shipped default. */
  key: string | null;
  /** The config file that supplied it, or null when it wasn't config. */
  source: string | null;
  /** Set when `--model-id` supplied the id. */
  fromFlag: boolean;
}

/**
 * Resolve which model id a lane with a built-in default runs, and record where it came from.
 *
 * Precedence: `--model-id` > `consult.models.<lane>` > the shipped default constant.
 *
 * The provenance is not decoration: with five config layers, telling a user their
 * `consult.models.codex` is wrong doesn't tell them which of five files to edit.
 */
export function resolveLaneModelChoice(
  workspaceRoot: string,
  lane: ConfigurableLane,
  defaultId: string,
  modelIdOverride?: string,
): LaneModelChoice {
  if (modelIdOverride !== undefined) {
    validateModelId(modelIdOverride, '--model-id');
    return { id: modelIdOverride, key: '--model-id', source: null, fromFlag: true };
  }

  const { id, key } = resolveLaneModel(loadConfig(workspaceRoot).consult, lane);
  if (id === undefined || key === undefined) {
    return { id: defaultId, key: null, source: null, fromFlag: false };
  }
  return { id, key, source: findConfigSource(workspaceRoot, ['consult', 'models', lane]), fromFlag: false };
}

/**
 * Remove a stale review file before failing a consultation.
 *
 * "No review file" has to mean none *exists*, not merely that this run declined to write one.
 * Porch keys off the file's presence, and consult writes to a deterministic per-iteration path — so
 * a review left by an earlier run of the same iteration would be accepted as though the failed run
 * had succeeded, and the phase would advance on a stale verdict. Found by codex reviewing the agy
 * lane; applied to all three lanes because the exposure is identical wherever a runner throws after
 * a previous run wrote output.
 */
function discardStaleOutput(outputPath?: string): void {
  if (!outputPath) return;
  try {
    if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
  } catch (err) {
    // Best-effort — failing to unlink must not mask the underlying error. But it must not be
    // silent either: this is precisely the state where porch could accept a stale review, so it
    // has to be visible rather than undetectable.
    console.error(
      `\n[warning] could not remove stale review at ${outputPath}: ` +
      `${err instanceof Error ? err.message : String(err)}\n` +
      `Delete it manually — porch may otherwise accept it as this iteration's review.`
    );
  }
}

/**
 * Resolve a model for a lane that has **no built-in default** — agy picks its own model when
 * `--model` is absent, so there is nothing to fall back to.
 *
 * `null` means "omit the flag entirely", which is what preserves zero-config parity: an
 * unconfigured gemini lane must produce byte-identical argv to before this spec.
 */
export function resolveOptionalLaneModelChoice(
  workspaceRoot: string,
  lane: ConfigurableLane,
  modelIdOverride?: string,
): LaneModelChoice | null {
  if (modelIdOverride !== undefined) {
    validateModelId(modelIdOverride, '--model-id');
    return { id: modelIdOverride, key: '--model-id', source: null, fromFlag: true };
  }

  const { id, key } = resolveLaneModel(loadConfig(workspaceRoot).consult, lane);
  if (id === undefined || key === undefined) return null;
  return { id, key, source: findConfigSource(workspaceRoot, ['consult', 'models', lane]), fromFlag: false };
}

/**
 * Attach model provenance to a provider rejection.
 *
 * Deliberately does NOT substitute a working id or otherwise recover — a bad model id must fail
 * loudly. The provider's own text is preserved verbatim and merely annotated, because paraphrasing
 * a provider error is how you lose the one detail that identifies the real problem.
 */
function annotateModelError(err: unknown, lane: string, choice: LaneModelChoice, ranBinary?: string): unknown {
  const notes: string[] = [];
  // A shipped default can't be misconfigured by the user — nothing useful to add about the id.
  if (choice.key !== null) {
    const where = choice.fromFlag
      ? 'passed via --model-id'
      : `from \`${choice.key}\`${choice.source ? ` in ${choice.source}` : ''}`;
    notes.push(
      `The ${lane} lane requested model "${choice.id}" (${where}).\n` +
      `If the provider rejected that id, correct it at the source above. ` +
      `Codev does not fall back to a default model.`
    );
  }
  // A provider can reject a valid id because the client is too old ("requires a newer version of
  // Codex", #1880) — so name the client, which is otherwise invisible to the user.
  if (ranBinary) notes.push(`The ${lane} lane ran ${ranBinary}.`);
  if (notes.length === 0) return err;

  const providerText = err instanceof Error ? err.message : String(err);
  const annotated = new Error(`${providerText}\n\n${notes.join('\n')}`);
  if (err instanceof Error && err.stack) annotated.stack = err.stack;
  return annotated;
}

/**
 * Name the credential the codex lane authenticates with. The Codex SDK hands `process.env` to its
 * subprocess, and `CODEX_API_KEY` there overrides the stored ChatGPT login. `OPENAI_API_KEY` does
 * not — codex ignores it for auth — so it is deliberately not reported (#1754).
 */
export function describeCodexAuth(env: NodeJS.ProcessEnv, fromDotenv: ReadonlySet<string>): string {
  return env.CODEX_API_KEY ? credentialOrigin('CODEX_API_KEY', fromDotenv) : 'stored codex login (no CODEX_API_KEY)';
}

/** The codex binary the codex lane runs, and how to say so. */
export interface CodexBinary {
  /** Passed to the SDK as `codexPathOverride`; undefined runs the SDK's bundled CLI. */
  pathOverride?: string;
  /** Which binary, which version, and where that choice came from. */
  description: string;
  /** The same binary as a command line, for `codex mcp list` before the review (#2021). */
  launch: CodexLaunch;
}

/**
 * The version of the Codex CLI the SDK runs when no override is set.
 *
 * The SDK resolves `@openai/codex` from its OWN install location — never PATH — and pins it to its
 * own version, so upgrading the user's `codex` changes nothing (#1880). Resolved the same way here.
 */
export function bundledCodexVersion(): string {
  return JSON.parse(fs.readFileSync(bundledCodexPackageJson(), 'utf-8')).version;
}

/** The `package.json` of the `@openai/codex` package the SDK resolves its CLI from. */
function bundledCodexPackageJson(): string {
  // Walk the lookup paths rather than `require.resolve('@openai/codex-sdk')`: the SDK exports only
  // an `import` condition, so require-resolution throws ERR_PACKAGE_PATH_NOT_EXPORTED.
  const localRequire = createRequire(import.meta.url);
  for (const dir of localRequire.resolve.paths('@openai/codex-sdk') ?? []) {
    const sdkPackageJson = path.join(dir, '@openai', 'codex-sdk', 'package.json');
    if (!fs.existsSync(sdkPackageJson)) continue;
    // realpath: under pnpm the SDK is a symlink, and its `@openai/codex` sits beside the real path.
    const sdkRequire = createRequire(fs.realpathSync(sdkPackageJson));
    return sdkRequire.resolve('@openai/codex/package.json');
  }
  throw new Error('Cannot locate @openai/codex-sdk to find its bundled Codex CLI.');
}

/**
 * The bundled CLI as a command line: node running the package's own `codex` launcher. The launcher
 * starts the platform binary of the same `@openai/codex` package the SDK resolves, so it is the
 * binary the review thread runs.
 */
function bundledCodexLaunch(): CodexLaunch {
  const packageJson = bundledCodexPackageJson();
  const { bin } = JSON.parse(fs.readFileSync(packageJson, 'utf-8')) as { bin?: unknown };
  const launcher = typeof bin === 'string' ? bin : (bin as { codex?: unknown } | undefined)?.codex;
  if (typeof launcher !== 'string') {
    throw new Error(`${packageJson} names no \`codex\` launcher in its \`bin\`, so the codex lane cannot run the bundled CLI.`);
  }
  return { command: process.execPath, args: [path.join(path.dirname(packageJson), launcher)] };
}

/**
 * Pick the codex binary: `consult.codexPath` if set, else the SDK's bundled CLI.
 *
 * A configured path is run once with `--version` before the consultation. That reports the version
 * actually in use and makes a missing or non-executable path fail here, loudly — Codev never falls
 * back to the bundled CLI, which is exactly the binary the user configured their way around.
 */
export function resolveCodexBinary(workspaceRoot: string): CodexBinary {
  const codexPath = loadConfig(workspaceRoot).consult?.codexPath;
  if (codexPath === undefined) {
    return {
      description: `Codex CLI ${bundledCodexVersion()} bundled with codev ` +
        `(set \`consult.codexPath\` to run your own codex)`,
      launch: bundledCodexLaunch(),
    };
  }

  const source = findConfigSource(workspaceRoot, ['consult', 'codexPath']);
  const from = `from \`consult.codexPath\`${source ? ` in ${source}` : ''}`;
  let version: string;
  try {
    version = execFileSync(codexPath, ['--version'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    }).trim();
  } catch (err) {
    throw new Error(
      `Cannot run the codex binary ${codexPath} (${from}): ` +
      `${err instanceof Error ? err.message : String(err)}\n` +
      `Point consult.codexPath at an executable codex, or remove it to use the bundled CLI. ` +
      `Codev does not fall back to the bundled CLI.`
    );
  }
  return { pathOverride: codexPath, description: `${codexPath}, ${version} (${from})`, launch: { command: codexPath, args: [] } };
}

/** What the codex lane needs to know about the review to judge whether it read the workspace. */
export interface CodexReviewScope {
  /** The prompt does not carry the code (`impl`, `pr`, `integration`), so the reviewer must read it. */
  needsWorkspace: boolean;
}

/**
 * Throw when the reviewer could not read the workspace (#2037). Commands that were all refused fail
 * the review outright, on every platform. A code review that ran no command at all:
 * - on Windows fails on the review type alone. `codex sandbox` and a review take different paths
 *   there (measured on the Windows runners), so a sandboxed read is no evidence about the review.
 * - elsewhere is decided by one sandboxed read: refused fails the review; works keeps it with a
 *   warning; cannot run keeps it with a warning (there the read is a safety net, not the fix).
 */
function assertCodexReviewSawWorkspace(
  commands: CodexCommandTally,
  review: CodexReviewScope,
  launch: CodexLaunch,
  workspaceRoot: string,
  reviewConfig: ReturnType<typeof buildCodexReviewConfig>,
  windowsSandbox: WindowsSandboxChoice,
): void {
  const judgement = judgeCodexCommands(commands, review.needsWorkspace);
  if (judgement === 'pass') return;
  if (judgement === 'probe' && windowsSandbox.kind !== 'not-windows') {
    throw new Error(windowsZeroCommandsMessage(windowsSandbox));
  }
  // `codex sandbox` is no check of a review on Windows, so the message offers it only elsewhere.
  const probeFile = windowsSandbox.kind === 'not-windows' ? pickProbeFile(workspaceRoot) : null;
  const byHand = probeFile ? codexSandboxReadByHand(launch, workspaceRoot, reviewConfig, probeFile) : null;
  if (judgement === 'blind') {
    throw new Error(blindRunMessage(commands, null, byHand, windowsSandbox));
  }
  const probe = probeCodexSandboxRead(launch, workspaceRoot, reviewConfig);
  if (probe.ok) {
    console.error(NO_COMMANDS_BUT_SANDBOX_READS_WARNING);
    return;
  }
  if (probe.kind === 'could-not-run') {
    console.error(probeCouldNotRunWarning(probe.detail));
    return;
  }
  throw new Error(blindRunMessage(commands, probe, byHand, windowsSandbox));
}

/**
 * Run Codex consultation via @openai/codex-sdk.
 * Streams events, captures usage and records metrics, like runClaudeConsultation().
 */
export async function runCodexConsultation(
  queryText: string,
  role: string,
  workspaceRoot: string,
  outputPath?: string,
  metricsCtx?: MetricsContext,
  modelChoice?: LaneModelChoice,
  reasoningEffort?: ModelReasoningEffort,
  review: CodexReviewScope = { needsWorkspace: false },
): Promise<void> {
  // Absent an explicit choice (direct callers), resolve from config so behavior is identical
  // whether the caller threads it through or not.
  const choice = modelChoice ?? resolveLaneModelChoice(workspaceRoot, 'codex', DEFAULT_CODEX_MODEL);
  const effort = reasoningEffort
    ?? resolveReasoningEffort(loadConfig(workspaceRoot).consult)
    ?? DEFAULT_CODEX_REASONING_EFFORT;
  const chunks: string[] = [];
  const commands = emptyCommandTally();
  const startTime = Date.now();
  let usageData: UsageData | null = null;
  let errorMessage: string | null = null;
  let exitCode = 0;

  console.error(`[CODEX] auth: ${describeCodexAuth(process.env, dotenvKeys)}`);

  // Write role to temp file — SDK requires file path for instructions
  const tempFile = path.join(consultSandboxDir(), `codev-role-${Date.now()}.md`);
  fs.writeFileSync(tempFile, role);

  let binary: CodexBinary | undefined;
  let threadStarted = false;
  try {
    // Inside the guarded lifecycle: a binary that fails its preflight must still discard a stale
    // review file and record the failure, like any other failed consultation.
    binary = resolveCodexBinary(workspaceRoot);
    console.error(`[CODEX] binary: ${binary.description}`);

    // The reviewer starts without the account's apps, plugins or configured MCP servers (#2021).
    const mcpServers = listCodexMcpServers(binary.launch, workspaceRoot);
    // On Windows, a read-only reviewer needs a sandbox selection or it reads nothing (#2037).
    const windowsSandbox = resolveWindowsSandboxChoice(workspaceRoot);
    console.error(describeCodexIsolation(mcpServers.length, windowsSandbox));
    const reviewConfig = buildCodexReviewConfig(tempFile, mcpServers, windowsSandbox);

    // Never pass `apiKey`: the SDK would export it as CODEX_API_KEY and move the lane off the
    // stored ChatGPT login onto metered API billing.
    const codex = new Codex({
      codexPathOverride: binary.pathOverride,
      config: reviewConfig,
    });

    const thread = codex.startThread({
      model: choice.id,
      sandboxMode: 'read-only',
      modelReasoningEffort: effort,
      workingDirectory: workspaceRoot,
    });

    threadStarted = true;
    const { events } = await thread.runStreamed(queryText);

    for await (const event of events) {
      if (event.type === 'item.completed') {
        const item = event.item;
        if (item.type === 'agent_message') {
          process.stdout.write(item.text);
          chunks.push(item.text);
        }
        if (item.type === 'command_execution') {
          tallyCodexCommand(commands, item);
        }
      }
      if (event.type === 'turn.completed') {
        const input = event.usage.input_tokens;
        const cached = event.usage.cached_input_tokens;
        // output_tokens already includes reasoning_output_tokens (OpenAI Responses-API
        // convention) — do NOT add the latter to cost or reasoning is double-billed.
        const output = event.usage.output_tokens;
        const cost = computeCodexCost(choice.id, input, cached, output, workspaceRoot);
        usageData = { inputTokens: input, cachedInputTokens: cached, outputTokens: output, costUsd: cost };
      }
      if (event.type === 'turn.failed') {
        errorMessage = event.error.message ?? 'Codex turn failed';
        exitCode = 1;
        throw new Error(errorMessage);
      }
      if (event.type === 'error') {
        errorMessage = event.message ?? 'Codex stream error';
        exitCode = 1;
        throw new Error(errorMessage);
      }
    }

    // A review that could not read the workspace is a failed consultation, not a COMMENT (#2037).
    console.error(describeCommandTally(commands));
    assertCodexReviewSawWorkspace(commands, review, binary.launch, workspaceRoot, reviewConfig, windowsSandbox);

    // Write output file
    if (outputPath) {
      const outputDir = path.dirname(outputPath);
      if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
      fs.writeFileSync(outputPath, chunks.join(''));
      console.error(`\nOutput written to: ${outputPath}`);
    }
  } catch (err) {
    if (!errorMessage) {
      errorMessage = (err instanceof Error ? err.message : String(err)).substring(0, 500);
      exitCode = 1;
    }
    discardStaleOutput(outputPath);
    // A thread that never started cannot have rejected the model, so there is nothing to annotate.
    throw binary && threadStarted ? annotateModelError(err, 'codex', choice, binary.description) : err;
  } finally {
    // Clean up temp file
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);

    // Record metrics (always, even on error)
    if (metricsCtx) {
      const duration = (Date.now() - startTime) / 1000;
      recordMetrics(metricsCtx, {
        modelId: choice.id,
        durationSeconds: duration,
        inputTokens: usageData?.inputTokens ?? null,
        cachedInputTokens: usageData?.cachedInputTokens ?? null,
        outputTokens: usageData?.outputTokens ?? null,
        costUsd: usageData?.costUsd ?? null,
        exitCode,
        errorMessage,
      });
    }
  }
}

// ── The claude lane: the installed `claude` CLI in print mode (#1912) ──────────────────────────
//
// The lane runs the user's own `claude`, so upgrading `claude` upgrades the lane and there is no
// bundled copy to drift (#1906). Everything decided before the review (binary, version floor, auth
// mode, the child's env, the login) is `preflightClaude` in lib/claude-cli.ts; this half spawns the
// review, reads its stream-json and classifies how it ended.

/**
 * The only tools the claude reviewer session has. They go to `--tools`, which decides which tools
 * *exist* in the session, unlike `--allowedTools`, which only pre-approves. Write, edit, shell, web
 * and MCP tools are absent, not merely unapproved.
 */
export const CLAUDE_REVIEW_TOOLS = ['Read', 'Glob', 'Grep'] as const;

/**
 * Default turn cap for a review; `consult.claudeMaxTurns` overrides it. Claude explores the codebase
 * with Read/Glob/Grep before producing its verdict, so it needs a generous turn budget.
 */
export const DEFAULT_CLAUDE_MAX_TURNS = 200;

/**
 * Default spend cap for a review, in USD; `consult.claudeMaxBudgetUsd` overrides it.
 * `--max-budget-usd` works in print mode only, which is how the lane runs. On a subscription login
 * the dollars are notional, which is why the cap is configurable.
 */
export const DEFAULT_CLAUDE_MAX_BUDGET_USD = 25;

/** The caps one review runs under. */
export interface ClaudeReviewCaps {
  maxTurns: number;
  maxBudgetUsd: number;
}

/** `consult.claudeMaxTurns` and `consult.claudeMaxBudgetUsd`, or their defaults. Config load validates both. */
export function resolveClaudeReviewCaps(workspaceRoot: string): ClaudeReviewCaps {
  const consult = loadConfig(workspaceRoot).consult;
  return {
    maxTurns: consult?.claudeMaxTurns ?? DEFAULT_CLAUDE_MAX_TURNS,
    maxBudgetUsd: consult?.claudeMaxBudgetUsd ?? DEFAULT_CLAUDE_MAX_BUDGET_USD,
  };
}

/** The stderr tail a failure message quotes, bounded like `AGY_FAILURE_TAIL_MAX_CHARS`. */
const CLAUDE_STDERR_TAIL_MAX_CHARS = 2000;

/** How long a `claude` child gets to exit after SIGTERM before it is sent SIGKILL. */
const CLAUDE_KILL_GRACE_MS = 5000;

/**
 * Appended to the claude lane's system prompt, after the role. `consultant.md` and the review
 * prompts mention shell commands, and the codex and gemini lanes do have a shell, so the shared
 * text is left alone and only this lane is told what it actually has.
 */
export const CLAUDE_CAPABILITY_NOTE = [
  '---',
  '',
  '## Tools in this review session',
  '',
  'This session has exactly three tools: Read, Glob and Grep. There is no shell, and no tool that ' +
    'edits or writes files.',
  '',
  'Wherever the instructions above or the review request mention a shell command (`cat`, `git diff`, ' +
    '`git log`, `git show`, `git status`, `ls`, `grep`), that command is not available here. Use ' +
    'Read, Glob and Grep instead: read the changed files themselves, and any diff or prompt file the ' +
    'request names.',
].join('\n');

/**
 * The Claude config directory the reviewer's CLI uses, as the CLI finds it: `CLAUDE_CONFIG_DIR`,
 * else `~/.claude`. Its real path is listed too when a link leads elsewhere, so a deny rule
 * covers both spellings.
 */
export function resolveClaudeConfigDirs(env: Record<string, string | undefined>): string[] {
  const dir = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'));
  let real = dir;
  try {
    real = fs.realpathSync(dir);
  } catch {
    // Not there yet: the path as written is the only spelling.
  }
  return real === dir ? [dir] : [dir, real];
}

/** Characters a gitignore pattern reads as syntax. A rule path holding one would not match as written. */
const GITIGNORE_SYNTAX = /[*?[\]\\!#]/;

/**
 * `Read` deny rules for `dir` and everything below it. Rule paths are gitignore patterns: `//`
 * starts an absolute path, and on Windows the path is written in POSIX form (`C:\x` is `//c/x`).
 * A Read deny rule binds Glob and Grep as well.
 */
export function claudeReadDenyRules(dir: string, platform: NodeJS.Platform = process.platform): string[] {
  const posix = platform === 'win32'
    ? dir.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)
    : dir;
  if (!/^\/(?!\/)/.test(posix) || GITIGNORE_SYNTAX.test(posix)) {
    const nameable = platform === 'win32'
      ? 'a path on a drive letter with none of the characters * ? [ ] ! # in it'
      : 'an absolute path with none of the characters * ? [ ] \\ ! # in it';
    throw new Error(
      `The claude review lane cannot keep the reviewer out of ${dir}: a deny rule can only name ` +
      `${nameable}. Set CLAUDE_CONFIG_DIR to such a path to run claude reviews.`
    );
  }
  const root = posix.replace(/\/+$/, '');
  return [`Read(/${root})`, `Read(/${root}/**)`];
}

/**
 * Settings passed inline with `--settings`. The CLI honours them although `--setting-sources ""`
 * loads no settings file.
 * - The read block refuses any Read, Glob or Grep outside the working directories (the workspace
 *   and `--add-dir`), and the refusal is listed in `permission_denials`.
 * - The block still lets the file tools reach the files Claude Code keeps for the session. The
 *   lane gives the reviewer a private temp directory for its share of those, and the deny rules
 *   keep the file tools out of the Claude config directory, which holds the rest (#2021). Deny
 *   rules are checked before anything else.
 */
export function buildClaudeReviewSettings(claudeConfigDirs: readonly string[]) {
  return {
    permissions: {
      blockFileToolReadsOutsideWorkingDirectories: true,
      deny: claudeConfigDirs.flatMap((dir) => claudeReadDenyRules(dir)),
    },
  };
}

/**
 * The reviewer's environment: the lane's child env plus two variables (#2021).
 * - `CLAUDE_CODE_TMPDIR`: a private temp directory inside the sandbox dir. The read block still
 *   lets the file tools reach the files Claude Code keeps for the session, and the temp directory
 *   holds some of them, so it must hold this run's files only.
 * - `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`: no auto-memory. Otherwise the CLI puts the workspace's
 *   memory into the reviewer's context with no tool call at all. The variable outranks the
 *   `autoMemoryEnabled` setting, and a `0` inherited from the shell would turn memory on.
 *
 * It also drops the variables the CLI names as moving a memory folder of its own outside the
 * Claude config directory, where the deny rules from `buildClaudeReviewSettings` would not reach.
 */
export function buildClaudeReviewEnv(childEnv: Record<string, string>, claudeTmpDir: string): Record<string, string> {
  const env: Record<string, string> = { ...childEnv, CLAUDE_CODE_TMPDIR: claudeTmpDir, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  for (const key of CLAUDE_MEMORY_FOLDER_VARS) delete env[key];
  return env;
}

/** Variables that move one of Claude Code's own memory folders, as the CLI lists them. */
export const CLAUDE_MEMORY_FOLDER_VARS = ['CLAUDE_COWORK_MEMORY_PATH_OVERRIDE', 'CLAUDE_CODE_REMOTE_MEMORY_DIR'] as const;

/**
 * The argv for one review: `claude <these args>`, with the prompt on stdin.
 *
 * - `--tools` is the hard read-only guarantee (see `CLAUDE_REVIEW_TOOLS`).
 * - `--permission-mode dontAsk` + `--allowedTools`: print mode has no human, so nothing may wait on
 *   a permission prompt. `dontAsk` denies what is not pre-approved instead of asking.
 * - `--setting-sources ""`, `--strict-mcp-config` with no `--mcp-config`, `--disable-slash-commands`
 *   and `--no-session-persistence` isolate the reviewer the way the Agent SDK's isolation mode did:
 *   none of the user's settings, hooks, plugins, MCP servers, skills or CLAUDE.md, and no session
 *   left behind for `claude --resume`.
 * - `--add-dir <sandboxDir>` grants consult's private temp dir, where the PR diff and the system
 *   prompt file live. The workspace is the cwd and needs no grant.
 * - `--settings` with `buildClaudeReviewSettings` confines Read, Glob and Grep to those two
 *   directories and keeps them out of the Claude config directory. `--allowedTools` approves the
 *   tools by name with no path limit, so without it a reviewer could read any file on the machine
 *   (#2021).
 *
 * `--tools`, `--allowedTools` and `--add-dir` are variadic. Each takes one comma-joined value and is
 * followed by another flag or the end of argv; nothing positional follows, because the prompt
 * arrives on stdin.
 *
 * Floor discipline: every flag here, and each variable `buildClaudeReviewEnv` sets, is present at
 * `CLAUDE_MIN_VERSION`. The `blockFileToolReadsOutsideWorkingDirectories` setting is what sets that
 * floor (2.1.323, #2021); the flags themselves were already present at 2.1.105. A flag, setting or
 * variable added later must be verified at the floor, or the floor raised in the same commit.
 */
export function buildClaudeReviewArgs(opts: {
  model: string;
  systemPromptFile: string;
  sandboxDir: string;
  caps: ClaudeReviewCaps;
  /** From `resolveClaudeConfigDirs`. */
  claudeConfigDirs: readonly string[];
}): string[] {
  const tools = CLAUDE_REVIEW_TOOLS.join(',');
  return [
    '-p',
    '--output-format', 'stream-json',
    // Print mode requires --verbose for stream-json.
    '--verbose',
    '--tools', tools,
    '--permission-mode', 'dontAsk',
    '--allowedTools', tools,
    '--setting-sources', '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--max-turns', String(opts.caps.maxTurns),
    '--max-budget-usd', String(opts.caps.maxBudgetUsd),
    '--model', opts.model,
    '--system-prompt-file', opts.systemPromptFile,
    '--add-dir', opts.sandboxDir,
    '--settings', JSON.stringify(buildClaudeReviewSettings(opts.claudeConfigDirs)),
  ];
}

/** The stream-json `result` event, as far as the lane reads it. Validated before it is stored. */
interface ClaudeResultEvent extends ClaudeResultLike {
  is_error: boolean;
  result?: unknown;
  errors?: unknown;
  /** Tool calls the CLI refused: `{ tool_name, tool_use_id, tool_input }` each. */
  permission_denials?: unknown;
}

const PERMISSION_DENIALS_LISTED = 5;

/**
 * The `[CLAUDE] warning:` line for tool calls the CLI denied, or null when it denied none.
 *
 * Under `--permission-mode dontAsk` a denial is silent: the reviewer is told no and carries on, so a
 * denied read of the PR diff would leave the review blind with nothing to show for it. Naming the
 * denials on every run makes that visible. A denial is not a failure: the settings from
 * `buildClaudeReviewSettings` refuse a Read, Glob or Grep outside the workspace and the sandbox
 * dir, or in the Claude config directory, and this line is where that refusal shows.
 */
export function describeClaudePermissionDenials(denials: unknown): string | null {
  if (!Array.isArray(denials) || denials.length === 0) return null;
  const described = denials.map((denial) => {
    if (!isRecord(denial) || typeof denial.tool_name !== 'string') return 'an unrecognised tool call';
    const input = isRecord(denial.tool_input) ? denial.tool_input : {};
    const target = [input.file_path, input.path, input.pattern].find((v): v is string => typeof v === 'string');
    return target ? `${denial.tool_name} ${excerpt(target)}` : denial.tool_name;
  });
  const listed = described.slice(0, PERMISSION_DENIALS_LISTED).join(', ');
  const more = described.length > PERMISSION_DENIALS_LISTED ? `, and ${described.length - PERMISSION_DENIALS_LISTED} more` : '';
  return `[CLAUDE] warning: claude denied ${denials.length} tool call${denials.length === 1 ? '' : 's'} ` +
    `(${listed}${more}). The review did not see what those calls asked for.`;
}

/** How a review child ended. The caller classifies it (`classifyClaudeRun`). */
interface ClaudeReviewRun {
  /** The stream's `result` event, if one arrived. */
  result?: ClaudeResultEvent;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stderrTail: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** SIGTERM now, SIGKILL if the child is still alive after `CLAUDE_KILL_GRACE_MS`. */
function terminateChild(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const escalate = setTimeout(() => child.kill('SIGKILL'), CLAUDE_KILL_GRACE_MS);
  escalate.unref();
  child.once('exit', () => clearTimeout(escalate));
}

/**
 * Spawn one review and read its stream-json until the child exits.
 *
 * Each stdout line must be a JSON event. Assistant text blocks go to `onText`; the `result` event is
 * kept; any other event type is ignored. The first `system`/`init` event must list only
 * `CLAUDE_REVIEW_TOOLS`, and no assistant event may come before it: that is the one check that would
 * catch a future CLI silently ignoring `--tools`.
 *
 * `finished` rejects on a spawn error, and on any protocol failure mid-stream (a non-JSON line, an
 * unexpected event shape, the init guard, an `onText` throw). A mid-stream failure terminates the
 * child and waits for it to exit before rejecting, so a protocol error never leaves a review running
 * unattended. Otherwise `finished` resolves with however the child ended; deciding whether that was
 * a review is `classifyClaudeRun`'s job.
 */
function startClaudeReview(opts: {
  bin: string;
  args: string[];
  prompt: string;
  cwd: string;
  env: Record<string, string>;
  onText: (text: string) => void;
}): { child: ChildProcess; finished: Promise<ClaudeReviewRun> } {
  // Spec 1658 (M16): an npm claude.cmd on Windows starts as `node <entry>`; unchanged on POSIX.
  const launch = claudeLaunch(opts.bin, opts.args, opts.env);
  const child = spawn(launch.command, launch.args, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...launch.options,
  });

  const finished = new Promise<ClaudeReviewRun>((resolve, reject) => {
    let settled = false;
    let failure: Error | null = null;
    let pending = '';
    let stderrTail = '';
    let sawInit = false;
    let result: ClaudeResultEvent | undefined;

    const abort = (err: Error) => {
      if (failure) return;
      failure = err;
      pending = '';
      terminateChild(child);
    };

    const unexpected = (what: string, line: string) =>
      new Error(`claude printed ${what} on stdout: ${excerpt(line)}. ${CLAUDE_UPDATE_HINT}; if this persists, the CLI's stream-json format has changed.`);

    // A claude release that changes the session's tools stops every review at once, so each guard
    // failure names the way out.
    const toolsFailure = (why: string, detail: string) => new Error(
      `claude did not honour --tools; refusing a review ${why}. ${detail} If a claude release ` +
      `changed the session's tools, pin a known-good claude with ${CLAUDE_BIN_ENV}=/path/to/claude.`
    );

    const handleLine = (line: string) => {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        abort(unexpected('a line that is not stream-json', line));
        return;
      }
      if (!isRecord(event) || typeof event.type !== 'string') {
        abort(unexpected('a JSON line that is not a stream-json event', line));
        return;
      }

      if (event.type === 'system' && event.subtype === 'init') {
        // The session must have exactly the review tools, compared as sets: an extra one could
        // write or run a shell, and a missing one means the reviewer reads less than the review
        // assumes. A tool listed twice is still the same tool, so a cosmetic duplicate in a claude
        // release must not stop every review (#1941).
        const tools = event.tools;
        const allowed: readonly unknown[] = CLAUDE_REVIEW_TOOLS;
        const reported = `The session reported tools: ${excerpt(JSON.stringify(tools ?? null))}; expected exactly ${CLAUDE_REVIEW_TOOLS.join(', ')}.`;
        if (!Array.isArray(tools)) {
          abort(toolsFailure('whose tools it cannot see', reported));
          return;
        }
        const extra = tools.filter((tool) => !allowed.includes(tool));
        if (extra.length > 0) {
          abort(toolsFailure(`with tools consult did not grant: ${excerpt(extra.map(String).join(', '))}`, reported));
          return;
        }
        const missing = CLAUDE_REVIEW_TOOLS.filter((tool) => !tools.includes(tool));
        if (missing.length > 0) {
          abort(toolsFailure(`without ${missing.join(', ')}`, reported));
          return;
        }
        sawInit = true;
      } else if (event.type === 'assistant') {
        if (!sawInit) {
          abort(toolsFailure(
            'whose tools it cannot see',
            'An assistant event arrived before the init event that lists the session\'s tools.',
          ));
          return;
        }
        const content = isRecord(event.message) ? event.message.content : undefined;
        if (!Array.isArray(content)) {
          abort(unexpected('an assistant event with no message.content array', line));
          return;
        }
        for (const block of content) {
          if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
            try {
              opts.onText(block.text);
            } catch (err) {
              abort(new Error(`Cannot write the review to stdout: ${err instanceof Error ? err.message : String(err)}`));
              return;
            }
          }
        }
      } else if (event.type === 'result') {
        if (typeof event.subtype !== 'string' || typeof event.is_error !== 'boolean') {
          abort(unexpected('a result event without a string subtype and a boolean is_error', line));
          return;
        }
        result = event as unknown as ClaudeResultEvent;
      }
      // Any other event (rate_limit_event, user tool results, other system events) is not the lane's.
    };

    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      outcome();
    };

    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      if (failure) return;
      pending += chunk;
      let newline: number;
      while (!failure && (newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.trim()) handleLine(line);
      }
    });

    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-CLAUDE_STDERR_TAIL_MAX_CHARS);
    });

    // EPIPE here means the child exited without reading its whole prompt. The exit classification
    // reports why it exited, with its stderr.
    child.stdin!.on('error', () => {});
    child.stdin!.end(opts.prompt);

    child.on('error', (err) => {
      // No pid: the process never started (ENOENT, EACCES), and no 'close' is guaranteed.
      if (child.pid === undefined) {
        settle(() => reject(new Error(
          `Cannot start ${opts.bin}: ${err.message}. Check that it is an executable claude, or set ` +
          `${CLAUDE_BIN_ENV} to one.`
        )));
        return;
      }
      abort(err);
    });

    child.on('close', (exitCode, signal) => {
      // A final line with no trailing newline is still an event.
      if (!failure && pending.trim()) handleLine(pending);
      pending = '';
      settle(() => (failure ? reject(failure) : resolve({ result, exitCode, signal, stderrTail })));
    });
  });

  return { child, finished };
}

const PROMPT_TOO_LONG = /prompt is too long/i;

/** A result saying the session has no login, e.g. `Not logged in · Please run /login` (2.1.330). */
const NOT_LOGGED_IN = /not logged in|run \/login/i;

/**
 * Whether a finished review child produced a review, or why not. Null means success.
 *
 * Checked in this order, so each failure gets its own message:
 *   no result event (exit non-zero, or exit 0) → "Prompt is too long" → an error subtype
 *   (`error_max_turns`, …) → an error result (`is_error` with subtype `success`) → a non-zero exit
 *   after a successful result.
 * `is_error` is checked before a `success` subtype is trusted: the CLI reports an API error (a usage
 * limit, a bad credential) as subtype `success` with `is_error: true`.
 */
function classifyClaudeRun(
  run: ClaudeReviewRun,
  modelId: string,
  preflight: Pick<ClaudePreflight, 'authLine' | 'mode' | 'modeSource'>,
  caps: ClaudeReviewCaps,
): Error | null {
  const exited = run.signal ? `was killed by ${run.signal}` : `exited with code ${run.exitCode}`;
  const stderr = run.stderrTail.trim()
    ? `\n\nclaude stderr (last ${CLAUDE_STDERR_TAIL_MAX_CHARS} chars):\n${run.stderrTail.trim()}`
    : '';
  const { result } = run;

  if (!result) {
    if (run.exitCode === 0) {
      return new Error(`claude exited 0 but ended without a result event, so there is no review.${stderr}`);
    }
    return new Error(`claude ${exited} before reporting a result.${stderr}`);
  }

  const resultText = typeof result.result === 'string' ? result.result : '';
  const errors = Array.isArray(result.errors)
    ? result.errors.filter((e): e is string => typeof e === 'string')
    : [];

  if ((result.is_error || result.subtype !== 'success') && [resultText, ...errors].some((t) => PROMPT_TOO_LONG.test(t))) {
    return new Error(
      `Claude ran out of context: the reviewer's context window filled while it read files ` +
      `("Prompt is too long") on model ${modelId}. Consult does not retry. A larger-context default ` +
      `for this lane is tracked in #1641.`
    );
  }

  if (result.subtype !== 'success') {
    const cap = result.subtype === 'error_max_turns'
      ? ` The review used all ${caps.maxTurns} turns. To allow more, raise consult.claudeMaxTurns in .codev/config.json.`
      : result.subtype === 'error_max_budget_usd'
        ? ` The review reached the $${caps.maxBudgetUsd} budget cap. To allow more, raise consult.claudeMaxBudgetUsd in .codev/config.json.`
        : '';
    return new Error(`Claude CLI error (${result.subtype})${errors.length ? `: ${errors.join(', ')}` : ''}.${cap}`);
  }

  if (result.is_error) {
    // The CLI's own advice for a missing login is its interactive `/login`, which is wrong in
    // `api-key` mode, so the lane adds the remedy for the mode it ran in (#1941).
    const remedy = NOT_LOGGED_IN.test(resultText) ? `\n${claudeLoginRemedy(preflight.mode, preflight.modeSource)}` : '';
    return new Error(
      `Claude returned an error instead of a review: ${resultText}\nCredential in use: ${preflight.authLine}${remedy}`
    );
  }

  if (run.exitCode !== 0) {
    return new Error(`claude reported a successful review but ${exited}.${stderr}`);
  }
  return null;
}

/**
 * Run a review on the claude lane: `claude -p` from the user's installed CLI (#1912).
 *
 * The prompt goes on stdin and the role, plus `CLAUDE_CAPABILITY_NOTE`, in a `0600` system-prompt
 * file in consult's sandbox dir, so neither appears on argv. Assistant text streams to stdout and,
 * on success, is written verbatim to `outputPath`.
 *
 * Any failure (preflight or review) throws, writes no output, removes a stale one and records a
 * metrics row with exit code 1. SIGINT/SIGTERM mid-review terminates the child, removes the temp
 * file and any stale output, and exits 130/143 without a metrics row, as the other lanes do.
 * `process.env` is never modified: the child gets its own env from the preflight.
 */
export async function runClaudeConsultation(
  queryText: string,
  role: string,
  workspaceRoot: string,
  outputPath?: string,
  metricsCtx?: MetricsContext,
  modelChoice?: LaneModelChoice,
): Promise<void> {
  // Absent an explicit choice (direct callers), resolve from config so behavior is identical
  // whether the caller threads it through or not.
  const choice = modelChoice ?? resolveLaneModelChoice(workspaceRoot, 'claude', DEFAULT_CLAUDE_MODEL);
  const chunks: string[] = [];
  const startTime = Date.now();
  let result: ClaudeResultEvent | undefined;
  let errorMessage: string | null = null;
  let exitCode = 0;
  let preflight: ClaudePreflight | undefined;
  let systemPromptFile: string | undefined;
  let child: ChildProcess | undefined;

  let claudeTmpDir: string | undefined;
  // `claudeTmpDir` is a path `mkdtempSync` returned, never empty: removing it touches nothing else.
  const removeClaudeTmpDir = () => {
    if (!claudeTmpDir) return;
    try {
      fs.rmSync(claudeTmpDir, { recursive: true, force: true });
    } catch (err) {
      console.error(`[warning] could not remove ${claudeTmpDir}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const removeSystemPromptFile = () => {
    if (!systemPromptFile) return;
    try {
      fs.unlinkSync(systemPromptFile);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`[warning] could not remove ${systemPromptFile}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    systemPromptFile = undefined;
  };

  let interrupted = false;
  const onSignal = (signal: NodeJS.Signals) => {
    const exit = () => {
      removeSystemPromptFile();
      discardStaleOutput(outputPath);
      process.exit(signal === 'SIGINT' ? 130 : 143);
    };
    if (interrupted || !child || child.exitCode !== null || child.signalCode !== null) {
      exit();
      return;
    }
    interrupted = true;
    console.error(`\n[CLAUDE] ${signal} received: stopping the review`);
    child.once('exit', exit);
    terminateChild(child);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    try {
      preflight = preflightClaude({ workspaceRoot, processEnv: process.env, fromDotenv: dotenvKeys });
    } catch (err) {
      // Whatever was known before the failure is still worth showing. A failure before auth status
      // parsed has no auth line: its message is the explanation.
      if (err instanceof ClaudePreflightError) {
        if (err.binaryLine) console.error(`[CLAUDE] binary: ${err.binaryLine}`);
        if (err.authLine) console.error(`[CLAUDE] auth: ${err.authLine}`);
      }
      throw err;
    }
    console.error(`[CLAUDE] binary: ${preflight.binaryLine}`);
    console.error(`[CLAUDE] auth: ${preflight.authLine}`);

    const sandboxDir = consultSandboxDir();
    systemPromptFile = path.join(sandboxDir, `claude-system-prompt-${process.pid}-${Date.now()}.md`);
    fs.writeFileSync(systemPromptFile, `${role}\n\n${CLAUDE_CAPABILITY_NOTE}\n`, { mode: 0o600, flag: 'wx' });

    // The reviewer's private temp directory (see buildClaudeReviewEnv).
    claudeTmpDir = fs.mkdtempSync(path.join(sandboxDir, 'claude-tmp-'));

    const caps = resolveClaudeReviewCaps(workspaceRoot);
    const review = startClaudeReview({
      bin: preflight.bin,
      args: buildClaudeReviewArgs({
        model: choice.id, systemPromptFile, sandboxDir, caps,
        claudeConfigDirs: resolveClaudeConfigDirs(preflight.env),
      }),
      prompt: queryText,
      cwd: workspaceRoot,
      env: buildClaudeReviewEnv(preflight.env, claudeTmpDir),
      onText: (text) => {
        process.stdout.write(text);
        chunks.push(text);
      },
    });
    child = review.child;
    const run = await review.finished;
    result = run.result;

    const denials = describeClaudePermissionDenials(result?.permission_denials);
    if (denials) console.error(denials);

    const failure = classifyClaudeRun(run, choice.id, preflight, caps);
    if (failure) throw failure;
    // A successful result with no assistant text has no VERDICT block to save.
    if (chunks.join('').trim() === '') {
      throw new Error('claude reported a successful review but wrote no review text, so there is no VERDICT.');
    }

    if (outputPath) {
      const outputDir = path.dirname(outputPath);
      if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
      fs.writeFileSync(outputPath, chunks.join(''));
      console.error(`\nOutput written to: ${outputPath}`);
    }
  } catch (err) {
    errorMessage = (err instanceof Error ? err.message : String(err)).substring(0, 500);
    exitCode = 1;
    discardStaleOutput(outputPath);
    // Only a binary that passed its preflight can have rejected the model.
    throw preflight ? annotateModelError(err, 'claude', choice, preflight.binaryLine) : err;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    removeSystemPromptFile();
    removeClaudeTmpDir();

    // Record metrics (always, even on error)
    if (metricsCtx) {
      const duration = (Date.now() - startTime) / 1000;
      const usage = result ? extractUsage('claude', '', result) : null;
      recordMetrics(metricsCtx, {
        modelId: choice.id,
        durationSeconds: duration,
        inputTokens: usage?.inputTokens ?? null,
        cachedInputTokens: usage?.cachedInputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        costUsd: usage?.costUsd ?? null,
        exitCode,
        errorMessage,
      });
    }
  }
}

// ── Antigravity CLI (`agy`) backend for the `gemini` lane ──────────────────
// Replaces the retiring Gemini CLI. agy is an agent (reads files from disk via
// --add-dir under --sandbox), OAuth-only, default model = Flash, plain-text
// output (no usage JSON). See spec/plan 778.

// Markers that indicate agy is NOT authenticated (it prints an OAuth URL and
// waits ~30s for an interactive login that can't complete headlessly). When
// seen, we terminate early and emit a non-blocking COMMENT skip.
export const AGY_OAUTH_MARKERS = [
  'accounts.google.com/o/oauth2',
  'Authentication required',
  'paste the authorization code',
  'Waiting for authentication',
];
/** The gemini lane's time limit per review; `consult.geminiTimeoutMinutes` overrides it (#2049). */
export const DEFAULT_GEMINI_TIMEOUT_MINUTES = 10;
// Codev's own hard cap runs this long past the limit passed to `agy --print-timeout`.
const AGY_HARD_CAP_GRACE_MS = 60 * 1000;
// A run that exits non-zero within this much of the limit stopped AT the limit. Codev set the
// timer, so it knows a timeout without agy saying so: agy's wording changes under us (#2049).
const AGY_TIMEOUT_SLACK_MS = 5000;
// OAuth banner appears before any review text; only scan the early stream.
const AGY_MARKER_SCAN_LIMIT = 8192;
// Bounded tail of agy's own output retained for a configured-lane hard failure. agy's rejection
// text is the only thing that explains WHY a model id was refused, but it lands in an error
// message, so it is capped rather than accumulated.
const AGY_FAILURE_TAIL_MAX_CHARS = 2000;
/**
 * How long a prober waits, marker-free, before publishing `auth` to the shared
 * cache (#1077). The OAuth banner is the very first thing an unauthenticated agy
 * emits, so silence this far in is good evidence we are signed in — and it lets
 * the processes waiting on our verdict get moving instead of stalling behind a
 * review that may run for minutes.
 */
const AGY_AUTH_GRACE_MS = 3000;
// An older agy's print-timeout message: on an agentic task that outruns --print-timeout,
// it returned this (often with a "monitoring the task" note) instead of a review.
// Treat it as a non-response → non-blocking skip rather than a garbage "review".
const AGY_NONRESPONSE_MARKER = 'timed out waiting for response';
// agy's words for a print timeout — a SECOND signal; the clock is the first. agy 1.5.22, captured
// live: exit 3, stderr `[agy] print timeout after 8s with turn in progress; returning partial
// output` and `AGY_ERROR: {…,"status":"DEADLINE_EXCEEDED",…,"reason":"print_timeout"}`.
const AGY_TIMEOUT_MARKERS = [AGY_NONRESPONSE_MARKER, 'print timeout after', '"reason":"print_timeout"'];
// The provider's quota refusal as agy relays it, verbatim from agy's log: `Individual quota
// reached. Please upgrade your subscription to increase your limits. Resets in 116h44m59s.`
// (transport error `ResourceExhausted, HTTP 429`). Waiting is the only cure, so it is never retried.
const AGY_QUOTA_PATTERN = /quota reached|RESOURCE_EXHAUSTED|ResourceExhausted/i;
const AGY_QUOTA_RESET_PATTERN = /Resets in ((?:\d+[hms])+)/i;

/** `consult.geminiTimeoutMinutes`, or the default, in milliseconds. Config load validates it. */
export function resolveGeminiTimeoutMs(workspaceRoot: string): number {
  const minutes = loadConfig(workspaceRoot).consult?.geminiTimeoutMinutes ?? DEFAULT_GEMINI_TIMEOUT_MINUTES;
  return Math.round(minutes * 60_000);
}

/** A limit as a Go duration agy accepts and a person reads: `10m`, or `90s` off the minute. */
function formatAgyLimit(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
}

/** What a skip artifact says beyond its reason. Advice is given only for the cause detected. */
interface AgySkipDetail {
  advice?: 'install' | 'sign-in';
  /** Paragraphs explaining the cause (the setting to raise, the model that ran). */
  notes?: string[];
  /** agy's exit code, when it ran and exited. */
  exitCode?: number | null;
  /** The tail of agy's own stdout and stderr, when it ran. */
  outputTail?: string;
}

const AGY_ADVICE = {
  install: 'To enable the Gemini lane, install the CLI (https://antigravity.google/cli/install.sh) and run `agy` once to sign in.',
  'sign-in': 'To enable the Gemini lane, run `agy` once in a terminal and sign in.',
} as const;

/**
 * Non-blocking skip artifact: porch's verdict parser treats COMMENT as non-blocking, and reads the
 * `LANE_SKIPPED:` line to count the lane as one that did not run (#2049).
 */
function agySkipContent(reason: string, detail: AgySkipDetail = {}): string {
  const lines = [
    '---',
    'VERDICT: COMMENT',
    `SUMMARY: Gemini lane skipped — ${reason}`,
    `${LANE_SKIPPED_FIELD} ${reason}`,
    'CONFIDENCE: LOW',
    '---',
    '',
    `The Gemini (Antigravity \`agy\`) reviewer was skipped: ${reason}.`,
    'This is a non-blocking skip; the remaining reviewers still apply.',
  ];
  if (detail.advice) lines.push('', AGY_ADVICE[detail.advice]);
  for (const note of detail.notes ?? []) lines.push('', note);
  if (detail.exitCode !== undefined) {
    lines.push('', detail.exitCode === null ? 'agy was killed by a signal.' : `agy exit code: ${detail.exitCode}`);
  }
  const tail = detail.outputTail?.trim();
  if (tail) {
    // Quoted line by line: a partial review in the tail may carry its own `VERDICT:` line, and
    // porch's parser reads the LAST one — it must find this artifact's COMMENT, never agy's.
    lines.push('', `agy output (last ${AGY_FAILURE_TAIL_MAX_CHARS} chars):`, '');
    lines.push(...tail.split('\n').map((l) => `> ${l}`));
  }
  return lines.join('\n');
}

/**
 * Per-process sandbox temp dir for consult artifacts: the PR diff written by
 * buildPRQuery, the large-prompt files, and codex's role file. A name in the shared
 * temp dir would collide between reviews started in the same millisecond (#2304).
 *
 * Created once per CLI invocation (each `consult` run is its own process), so the
 * sandboxed `agy` reviewer can be granted exactly this directory via `--add-dir`
 * instead of the entire OS temp dir — keeping the grant scoped to the artifacts
 * this flow creates. `mkdtempSync` yields a private, user-owned dir; callers still
 * write with mode 0o600 / flag 'wx' to defeat symlink/clobber races.
 */
let _consultSandboxDir: string | null = null;
function consultSandboxDir(): string {
  if (!_consultSandboxDir) {
    _consultSandboxDir = fs.mkdtempSync(path.join(tmpdir(), 'codev-consult-'));
  }
  return _consultSandboxDir;
}

function writeConsultOutput(outputPath: string | undefined, content: string): void {
  if (!outputPath || content.length === 0) return;
  const outputDir = path.dirname(outputPath);
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(outputPath, content);
  console.error(`\nOutput written to: ${outputPath}`);
}

function recordAgyMetrics(
  metricsCtx: MetricsContext | undefined,
  startTime: number,
  exitCode: number,
  errorMessage: string | null,
  // No default: every caller states the id or states null. A default would quietly reintroduce
  // the silent-NULL path that making modelId required on MetricsRecord exists to prevent.
  modelId: string | null,
): void {
  if (!metricsCtx) return;
  recordMetrics(metricsCtx, {
    // Null on a skip with no model configured — "no model was chosen", not "we forgot".
    modelId,
    durationSeconds: (Date.now() - startTime) / 1000,
    // agy --print emits plain text, no token usage → cost rows degrade gracefully (null).
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    costUsd: null,
    exitCode,
    errorMessage,
  });
}

/**
 * How one agy run ended. Only `failed` earns a second attempt: a missing binary, a signed-out agy,
 * a timeout and a quota refusal would all fail again the same way (#2049).
 */
type AgyAttempt =
  | { kind: 'review'; text: string }
  | { kind: 'spawn-error'; message: string }
  | { kind: 'unauth' }
  | { kind: 'timeout'; exitCode: number | null; outputTail: string }
  | { kind: 'quota'; resetsIn: string | null; exitCode: number | null; outputTail: string }
  | { kind: 'failed'; exitCode: number | null; outputTail: string };

/** Classify a run that exited on its own. Environment causes are told apart BEFORE "failed". */
function classifyAgyExit(
  code: number | null,
  raw: string,
  outputTail: string,
  elapsedMs: number,
  limitMs: number,
): AgyAttempt {
  if (code === 0) {
    // An older agy exited 0 with its non-response notice in place of a review.
    if (raw.includes(AGY_NONRESPONSE_MARKER)) return { kind: 'timeout', exitCode: code, outputTail };
    return raw ? { kind: 'review', text: raw } : { kind: 'failed', exitCode: code, outputTail };
  }
  // Codev set the limit, so a non-zero exit at it IS a timeout, whatever agy printed. agy's own
  // words (checked against both streams: `outputTail` is capped, `raw` is stdout) are a second signal.
  const atLimit = elapsedMs >= limitMs - Math.min(AGY_TIMEOUT_SLACK_MS, limitMs / 10);
  if (atLimit || AGY_TIMEOUT_MARKERS.some((m) => raw.includes(m) || outputTail.includes(m))) {
    return { kind: 'timeout', exitCode: code, outputTail };
  }
  if (AGY_QUOTA_PATTERN.test(raw) || AGY_QUOTA_PATTERN.test(outputTail)) {
    const resetsIn = (outputTail.match(AGY_QUOTA_RESET_PATTERN) ?? raw.match(AGY_QUOTA_RESET_PATTERN))?.[1] ?? null;
    return { kind: 'quota', resetsIn, exitCode: code, outputTail };
  }
  return { kind: 'failed', exitCode: code, outputTail };
}

/** One spawn of agy, resolved (never rejected) with how it ended. */
function runAgyOnce(
  bin: string,
  args: string[],
  workspaceRoot: string,
  preflight: AgyAuthPreflight,
  limitMs: number,
): Promise<AgyAttempt> {
  const startTime = Date.now();
  return new Promise<AgyAttempt>((resolve) => {
    const proc = commandLaunch().spawn(bin, args, {
      cwd: workspaceRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const outChunks: Buffer[] = [];
    let scanBuf = '';
    let settled = false;
    // A bounded tail of BOTH streams: agy's own text is the only thing that explains why a run
    // failed (a rejected model, a quota refusal, a timeout), and it lands in a skip artifact or an
    // error message, so it must not be unbounded.
    let outputTail = '';

    // When we hold the probe lock, other consult processes are polling the cache
    // for our verdict — publish it as soon as it is knowable, and always release
    // the lock, whatever this run turns into. Both are idempotent, so a retry's
    // second attempt publishes nothing.
    const graceTimer = preflight.isProber
      ? setTimeout(() => preflight.publish('auth'), AGY_AUTH_GRACE_MS)
      : null;
    const publishAuth = (state?: AgyAuthState) => {
      if (graceTimer) clearTimeout(graceTimer);
      if (state) preflight.publish(state);
      else preflight.release();
    };

    const settle = (attempt: AgyAttempt, kill = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (kill) {
        try { proc.kill('SIGTERM'); } catch { /* already gone */ }
      }
      // A real review is conclusive proof agy is signed in. Any other ending tells us nothing
      // about auth — release without a verdict and let the next call re-probe. (The OAuth-marker
      // path has already published `unauth`, so this is a no-op there. So is a retry's review:
      // the first attempt's release closed the probe, which is fail-open and harmless.)
      if (attempt.kind === 'review') publishAuth('auth');
      else publishAuth();
      resolve(attempt);
    };

    // Codev's own hard cap, a minute past the limit agy was given: agy normally stops first.
    const timer = setTimeout(
      () => settle({ kind: 'timeout', exitCode: null, outputTail }, true),
      limitMs + AGY_HARD_CAP_GRACE_MS,
    );

    const watch = (buf: Buffer, isStdout: boolean) => {
      if (isStdout) outChunks.push(buf);
      outputTail = (outputTail + buf.toString('utf-8')).slice(-AGY_FAILURE_TAIL_MAX_CHARS);
      if (scanBuf.length < AGY_MARKER_SCAN_LIMIT) {
        scanBuf += buf.toString('utf-8');
        if (AGY_OAUTH_MARKERS.some((m) => scanBuf.includes(m))) {
          // The one place we have positive proof of being signed out, so it is
          // written unconditionally rather than through the once-only publish:
          //   - If our own grace timer already guessed `auth` (agy took longer
          //     than AGY_AUTH_GRACE_MS to emit its banner), that guess would
          //     otherwise stand for the full auth TTL and every burst in that
          //     window would spawn tabs again.
          //   - A non-prober that failed open and spawned holds real evidence
          //     too; discarding it would leave a misfired guess uncorrected
          //     until the TTL lapsed, instead of on the very next spawn.
          // recordAgyAuthState carries its own disabled-guard, so this is safe
          // on every path.
          recordAgyAuthState('unauth', bin);
          publishAuth('unauth');
          settle({ kind: 'unauth' }, true);
        }
      }
    };
    proc.stdout?.on('data', (b: Buffer) => watch(b, true));
    proc.stderr?.on('data', (b: Buffer) => watch(b, false));

    proc.on('error', (err) => settle({ kind: 'spawn-error', message: err.message }, true));

    proc.on('close', (code) => {
      if (settled) return;
      const raw = Buffer.concat(outChunks).toString('utf-8').trim();
      settle(classifyAgyExit(code, raw, outputTail, Date.now() - startTime, limitMs));
    });
  });
}

function describeAgyExit(code: number | null): string {
  return code === null ? 'killed by a signal' : `exit code ${code}`;
}

/**
 * Run the `gemini` consult lane via the Antigravity CLI (`agy --print`).
 * Preserves agentic file-reading (--sandbox --add-dir), folds the role into the
 * prompt, and NEVER blocks the run on an environment cause: a missing or signed-out
 * CLI, a timeout, a quota refusal, or a run that fails twice produces a non-blocking
 * COMMENT skip that says which it was, with agy's own output (#2049).
 */
async function runAgyConsultation(
  queryText: string,
  role: string,
  workspaceRoot: string,
  outputPath?: string,
  metricsCtx?: MetricsContext,
  modelChoice?: LaneModelChoice | null,
): Promise<void> {
  const startTime = Date.now();

  // `undefined` means "resolve it yourself" (direct callers); an explicit `null` means "no model
  // configured", which must stay distinguishable from "not yet resolved".
  const choice = modelChoice === undefined
    ? resolveOptionalLaneModelChoice(workspaceRoot, 'gemini')
    : modelChoice;
  const limitMs = resolveGeminiTimeoutMs(workspaceRoot);
  const limit = formatAgyLimit(limitMs);

  const skip = (reason: string, detail: AgySkipDetail, exitCode: number, how = 'skipped') => {
    const content = agySkipContent(reason, detail);
    process.stdout.write(content);
    writeConsultOutput(outputPath, content);
    recordAgyMetrics(metricsCtx, startTime, exitCode, reason, choice?.id ?? null);
    console.error(`\n[gemini (agy) ${how}: ${reason}]`);
  };

  // The test-isolation guard (#1323) lives inside resolveAgyBin, at the point
  // where an unpinned lookup would reach the real install. It throws rather than
  // falling through to the non-blocking skip below — deliberately: a misconfigured
  // test must fail loudly instead of passing on a machine that happens not to have
  // agy installed while spawning the real CLI on one that does.
  const bin = resolveAgyBin();
  if (!bin) {
    skip('agy CLI not found (install: https://antigravity.google/cli/install.sh)', { advice: 'install' }, 0);
    return;
  }

  // Pre-flight the shared auth cache BEFORE spawning (#1077). An unauthenticated
  // agy opens a browser tab before it prints the OAuth URL we detect below, so
  // post-spawn detection cannot prevent the tab — only not spawning can. Across a
  // CMAP burst this collapses N stranded tabs into at most one per TTL window.
  const preflight = await preflightAgyAuth(bin);
  if (preflight.action === 'skip') {
    skip(preflight.reason ?? 'agy unauthenticated (cached)', { advice: 'sign-in' }, 0, 'skipped without spawning');
    return;
  }

  // agy has no system-prompt flag — fold the role into the prompt (hermes precedent).
  // Prepend strict constraint directive to force agy to remain on-task, prevent exploratory actions
  // that lead to wandering off-task, and avoid unrelated local skills/directories (Issue #1032).
  const prependConstraints = [
    '=== CRITICAL: READ-ONLY HEADLESS MODE ===',
    'You are running in a non-interactive headless test harness.',
    '1. Do NOT list directories, check git status, check permissions, or run exploratory shell commands.',
    '2. Do NOT explore, read, or activate local skills or plugins (including google-antigravity-sdk) unless explicitly asked.',
    '3. Focus strictly on the review/consultation query. Read ONLY the target files specified in the prompt.',
    '4. You MUST output your response directly. If a review verdict is requested, end your response with a parseable verdict: VERDICT: APPROVE, VERDICT: REQUEST_CHANGES, or VERDICT: COMMENT.',
    '========================================='
  ].join('\n');

  const prompt = `${prependConstraints}\n\n${role}\n\n---\n\n${queryText}`;
  // Grant the sandboxed agent read access to the workspace AND the dedicated consult
  // sandbox dir (where buildPRQuery writes the diff and, below, a large-prompt file
  // lands) — NOT the entire OS temp dir, which would over-expose unrelated /tmp files.
  const addDirs = [workspaceRoot, consultSandboxDir()];
  let tempFile: string | null = null;
  let promptArg = prompt;
  // Large prompts can exceed ARG_MAX (E2BIG) — write to a temp file and point agy at it.
  if (prompt.length > CLI_PROMPT_INLINE_MAX_CHARS) {
    tempFile = path.join(consultSandboxDir(), `codev-consult-prompt-${Date.now()}.md`);
    fs.writeFileSync(tempFile, prompt);
    promptArg = [
      prependConstraints,
      `Read the full consultation prompt from this file: ${tempFile}`,
      'You have file access. Read files directly from disk to review code.',
    ].join('\n\n');
  }

  const args = ['--sandbox', '--print-timeout', limit];
  for (const d of addDirs) args.push('--add-dir', d);
  // Omitted entirely when unconfigured, so an unconfigured lane's argv is byte-identical to
  // pre-1286 and agy keeps choosing its own model. Must precede --print: agy parses --print as a
  // string-valued option, so its value has to be the immediately following argument.
  if (choice) args.push('--model', choice.id);
  // agy 1.0.10 defines --print as a string-valued option, so its prompt must
  // immediately follow the flag rather than another option such as --sandbox.
  args.push('--print', promptArg);

  let attempt: AgyAttempt;
  try {
    attempt = await runAgyOnce(bin, args, workspaceRoot, preflight, limitMs);
    if (attempt.kind === 'failed') {
      console.error(`\n[gemini (agy) failed (${describeAgyExit(attempt.exitCode)}); retrying once]`);
      attempt = await runAgyOnce(bin, args, workspaceRoot, preflight, limitMs);
    }
  } finally {
    if (tempFile && fs.existsSync(tempFile)) {
      try { fs.unlinkSync(tempFile); } catch { /* best-effort */ }
    }
  }

  // agy reports the model it used in neither its text nor its JSON output (1.5.22), so an
  // unconfigured lane can only say whose default it was and how to pin one.
  const modelNote = choice
    ? `This lane ran the model ${choice.id}${choice.key ? ` (from ${choice.key})` : ''}.`
    : 'No model is configured for this lane, so agy ran its own default model, which you set in ' +
      'agy itself. To pin a model for reviews, set consult.models.gemini in .codev/config.json.';

  switch (attempt.kind) {
    case 'review':
      // Plain-text stdout IS the review.
      process.stdout.write(attempt.text);
      writeConsultOutput(outputPath, attempt.text);
      recordAgyMetrics(metricsCtx, startTime, 0, null, choice?.id ?? null);
      console.error(`\n[gemini (agy) completed in ${((Date.now() - startTime) / 1000).toFixed(1)}s]`);
      return;
    case 'spawn-error':
      skip(`agy failed to start: ${attempt.message}`, { advice: 'install' }, 1);
      return;
    case 'unauth':
      skip('agy not authenticated — run `agy` once to sign in (OAuth)', { advice: 'sign-in' }, 1);
      return;
    case 'timeout':
      skip(`agy stopped at the ${limit} limit with the review unfinished`, {
        notes: [
          `Codev gives the Gemini lane ${limit} per review. To allow longer, raise ` +
            'consult.geminiTimeoutMinutes in .codev/config.json.',
          modelNote,
        ],
        exitCode: attempt.exitCode,
        outputTail: attempt.outputTail,
      }, attempt.exitCode ?? 1);
      return;
    case 'quota': {
      const resets = attempt.resetsIn ? `resets in ${attempt.resetsIn}, ` : '';
      skip(`Gemini quota reached (${resets}by the provider's message)`, {
        notes: [modelNote],
        exitCode: attempt.exitCode,
        outputTail: attempt.outputTail,
      }, attempt.exitCode ?? 1);
      return;
    }
    case 'failed': {
      const { exitCode, outputTail } = attempt;
      // THE PHASE 3 INVARIANT: a skip may only be reached for an ENVIRONMENT cause.
      //
      // Configuring `consult.models.gemini` is opting out of "quietly proceed without this lane" —
      // a non-zero exit then means the model was probably rejected, and swallowing that as a
      // COMMENT skip would let a typo'd model id silently reduce every review to two lanes.
      //
      // Deliberately narrow: ONLY a non-zero exit that is neither a timeout nor a quota refusal
      // hard-fails — those were classified above, so a degraded agy (#1032/#1033) keeps its
      // non-blocking property. Auth and empty output stay skips too. Widening this to "any
      // failure" would wedge phases for workspaces whose agy is merely unauthenticated.
      // `exitCode === null` means agy was killed by a signal (OOM, external kill) — an environment
      // cause, not a rejected model, so it must not hard-fail either.
      if (choice && exitCode !== null && exitCode !== 0) {
        recordAgyMetrics(metricsCtx, startTime, exitCode, `agy exited with code ${exitCode}`, choice.id);
        console.error(`\n[gemini (agy) FAILED: configured model "${choice.id}" — see error]`);
        // "No review file" must mean none EXISTS, not merely that this run wrote none.
        discardStaleOutput(outputPath);
        const providerError = new Error(
          `agy exited with code ${exitCode}.` +
          (outputTail.trim() ? `\n\nagy output (last ${AGY_FAILURE_TAIL_MAX_CHARS} chars):\n${outputTail.trim()}` : '')
        );
        throw annotateModelError(providerError, 'gemini', choice);
      }
      const reason = exitCode === 0
        ? 'agy produced no review output (after one retry)'
        : `agy failed (${describeAgyExit(exitCode)}, after one retry)`;
      skip(reason, { notes: [modelNote], exitCode, outputTail }, exitCode ?? 1);
      return;
    }
  }
}

/**
 * Record the model a lane actually ran, so a transcript answers "what did this use?".
 *
 * Logged from the dispatch branch that owns the resolved `choice`, NOT re-derived for display: a
 * second resolution path is exactly how `--model-id` came to be documented, parsed, and inert.
 * Naming the source too means a surprising id points at the file to edit.
 */
function logResolvedModel(lane: string, id: string, key: string | null, effort?: string): void {
  const from = key ? ` (from ${key})` : '';
  const at = effort ? ` at ${effort} reasoning effort` : '';
  console.error(`[${lane.toUpperCase()}] model: ${id}${at}${from}`);
}

/**
 * Run one consultation lane, with the working-tree tripwire wrapped around it (#1649).
 *
 * A consultant reviews the tree and never writes to it — `consultant.md` says so
 * outright now. This wrapper is the check on that instruction rather than a
 * substitute for it: it snapshots the tree either side of the lane and says
 * loudly, on stderr and in the review file, if anything moved. Nothing is
 * blocked; a review that ran is still a review, and the reader now knows to
 * check `git status` before trusting it.
 *
 * Wrapping the dispatcher rather than one lane covers every lane at once. The
 * claude lane has had no write tools since #1912 (`--tools Read,Glob,Grep`), but
 * "which lane is sandboxed" is a property of three separate tools that no one
 * here controls, so the check stays on all of them.
 */
async function runConsultation(
  model: string,
  query: string,
  workspaceRoot: string,
  role: string,
  outputPath?: string,
  metricsCtx?: MetricsContext,
  generalMode?: boolean,
  modelIdOverride?: string,
): Promise<void> {
  const before = snapshotTree(workspaceRoot);
  if (!before.available) {
    console.error(chalk.dim(`[tripwire unavailable: ${before.reason ?? 'not a git repository'}]`));
  }

  try {
    await dispatchConsultation(
      model, query, workspaceRoot, role, outputPath, metricsCtx, generalMode, modelIdOverride,
    );
  } finally {
    // In the `finally` because a lane that threw mid-turn is exactly when an
    // unrestored edit is most likely to still be sitting in the tree.
    if (before.available) {
      const after = snapshotTree(workspaceRoot);
      if (!after.available) {
        // Not "no changes". A second `git status` that fails after the first one
        // worked means something happened to the repository during the review,
        // which is more alarming than the mutation this is watching for — and
        // `diffTreeSnapshots` would otherwise report `[]` and say nothing.
        const warning = formatSnapshotLostWarning(model, after.reason);
        console.error(`\n${chalk.red.bold(warning)}\n`);
        appendTreeChangeWarningToOutput(outputPath, warning);
      } else {
        const own = relativeOutputPath(workspaceRoot, outputPath);
        const changed = diffTreeSnapshots(before, after, own ? [own] : []);
        if (changed.length > 0) {
          const warning = formatTreeChangeWarning(model, changed);
          console.error(`\n${chalk.red.bold(warning)}\n`);
          appendTreeChangeWarningToOutput(outputPath, warning);
        }

        // Reported separately from the file list, and after it, because it is a
        // different fact: a lane that commits or switches refs can leave every
        // file byte-identical while the review is of a different commit than the
        // builder thinks it is.
        const moved = diffRepositoryIdentity(before, after);
        if (moved.length > 0) {
          const warning = formatRepositoryMovedWarning(model, moved);
          console.error(`\n${chalk.red.bold(warning)}\n`);
          appendTreeChangeWarningToOutput(outputPath, warning);
        }
      }
    }
  }
}

/**
 * Dispatch to the correct model runner. The tripwire lives in `runConsultation`
 * above; this is the lane switch and nothing else.
 */
async function dispatchConsultation(
  model: string,
  query: string,
  workspaceRoot: string,
  role: string,
  outputPath?: string,
  metricsCtx?: MetricsContext,
  generalMode?: boolean,
  modelIdOverride?: string,
): Promise<void> {
  // Fail before dispatch if the selected lane cannot honour the override. Checked here rather than
  // per-branch so a lane that never reads it can't silently ignore it (codex caught exactly that for
  // hermes). Syntax is validated per-lane in resolveLaneModelChoice.
  if (modelIdOverride !== undefined) {
    assertLaneAcceptsModelOverride(model);
  }

  // claude: the installed claude CLI (#1912)
  if (model === 'claude') {
    const startTime = Date.now();
    const choice = resolveLaneModelChoice(workspaceRoot, 'claude', DEFAULT_CLAUDE_MODEL, modelIdOverride);
    logResolvedModel(model, choice.id, choice.key);
    await runClaudeConsultation(query, role, workspaceRoot, outputPath, metricsCtx, choice);
    const duration = (Date.now() - startTime) / 1000;
    logQuery(workspaceRoot, model, query, duration);
    console.error(`\n[${model} completed in ${duration.toFixed(1)}s]`);
    return;
  }

  if (model === 'codex') {
    const startTime = Date.now();
    const choice = resolveLaneModelChoice(workspaceRoot, 'codex', DEFAULT_CODEX_MODEL, modelIdOverride);
    const effort = resolveReasoningEffort(loadConfig(workspaceRoot).consult) ?? DEFAULT_CODEX_REASONING_EFFORT;
    logResolvedModel(model, choice.id, choice.key, effort);
    await runCodexConsultation(query, role, workspaceRoot, outputPath, metricsCtx, choice, effort, {
      needsWorkspace: reviewNeedsWorkspace(metricsCtx?.reviewType),
    });
    const duration = (Date.now() - startTime) / 1000;
    logQuery(workspaceRoot, model, query, duration);
    console.error(`\n[${model} completed in ${duration.toFixed(1)}s]`);
    return;
  }

  // gemini lane → Antigravity CLI (`agy`); handles its own logging, metrics,
  // and non-blocking skip (see runAgyConsultation).
  if (model === 'gemini') {
    const startTime = Date.now();
    const choice = resolveOptionalLaneModelChoice(workspaceRoot, 'gemini', modelIdOverride);
    // No configured id means agy chooses; say so rather than printing a value we did not set.
    logResolvedModel(model, choice?.id ?? "agy's own default", choice?.key ?? null);
    await runAgyConsultation(query, role, workspaceRoot, outputPath, metricsCtx, choice);
    logQuery(workspaceRoot, model, query, (Date.now() - startTime) / 1000);
    return;
  }

  const config = MODEL_CONFIGS[model];

  if (!config) {
    throw new Error(`Unknown model: ${model}`);
  }

  // Check if CLI exists
  if (!commandExists(config.cli)) {
    throw new Error(`${config.cli} not found. Please install it first.`);
  }

  let tempFile: string | null = null;
  let cmd: string[];

  if (model === 'hermes') {
    // Hermes does not have a dedicated system prompt flag for single-shot mode.
    // Include role context at the top of the prompt.
    const hermesPrompt = `${role}\n\n---\n\n${query}`;

    // Large inline CLI args can exceed OS ARG_MAX and fail with E2BIG.
    // For very large prompts, write the full prompt to a temp file and pass
    // an instruction that points Hermes at that file.
    if (hermesPrompt.length > CLI_PROMPT_INLINE_MAX_CHARS) {
      tempFile = path.join(consultSandboxDir(), `codev-consult-prompt-${Date.now()}.md`);
      fs.writeFileSync(tempFile, hermesPrompt);
      const instruction = [
        `Read the full consultation prompt from this file: ${tempFile}`,
        'You have file access. Read files directly from disk to review code.',
      ].join('\n\n');
      cmd = [config.cli, ...config.args, instruction];
    } else {
      cmd = [config.cli, ...config.args, hermesPrompt];
    }
  } else {
    throw new Error(`Unknown model: ${model}`);
  }

  // Execute with passthrough stdio. stdin is 'ignore' (hermes passes its prompt
  // via argv) — prevents blocking when spawned as a subprocess.
  const startTime = Date.now();

  return new Promise((resolve, reject) => {
    const proc = commandLaunch().spawn(cmd[0], cmd.slice(1), {
      cwd: workspaceRoot,
      stdio: ['ignore', 'pipe', 'inherit'],
    });

    const chunks: Buffer[] = [];

    if (proc.stdout) {
      proc.stdout.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
    }

    proc.on('close', (code) => {
      const duration = (Date.now() - startTime) / 1000;
      logQuery(workspaceRoot, model, query, duration);

      if (tempFile && fs.existsSync(tempFile)) {
        fs.unlinkSync(tempFile);
      }

      const rawOutput = Buffer.concat(chunks).toString('utf-8');

      // Extract review text from structured output (JSON/JSONL → plain text)
      const reviewText = extractReviewText(model, rawOutput);
      const outputContent = reviewText ?? rawOutput; // Fallback to raw on parse failure

      // Write text to stdout (was fully buffered)
      process.stdout.write(outputContent);

      // Write to output file
      if (outputPath && outputContent.length > 0) {
        const outputDir = path.dirname(outputPath);
        if (!fs.existsSync(outputDir)) {
          fs.mkdirSync(outputDir, { recursive: true });
        }
        fs.writeFileSync(outputPath, outputContent);
        console.error(`\nOutput written to: ${outputPath}`);
      }

      // Record metrics
      if (metricsCtx) {
        const usage = extractUsage(model, rawOutput);
        recordMetrics(metricsCtx, {
          // Subprocess lanes (hermes) expose no model selector — see MODEL_CONFIGURABLE_LANES.
          modelId: null,
          durationSeconds: duration,
          inputTokens: usage?.inputTokens ?? null,
          cachedInputTokens: usage?.cachedInputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          costUsd: usage?.costUsd ?? null,
          exitCode: code ?? 1,
          errorMessage: code !== 0 ? `Process exited with code ${code}` : null,
        });
      }

      console.error(`\n[${model} completed in ${duration.toFixed(1)}s]`);

      if (code !== 0) {
        reject(new Error(`Process exited with code ${code}`));
      } else {
        resolve();
      }
    });

    proc.on('error', (error) => {
      if (tempFile && fs.existsSync(tempFile)) {
        fs.unlinkSync(tempFile);
      }

      // Record metrics for spawn failures
      if (metricsCtx) {
        const duration = (Date.now() - startTime) / 1000;
        recordMetrics(metricsCtx, {
          modelId: null,
          durationSeconds: duration,
          inputTokens: null,
          cachedInputTokens: null,
          outputTokens: null,
          costUsd: null,
          exitCode: 1,
          errorMessage: (error.message || String(error)).substring(0, 500),
        });
      }

      reject(error);
    });
  });
}

/**
 * Get a compact diff stat summary and list of changed files.
 *
 * `ref` is passed as a single argv element so branch names with shell
 * metacharacters can't break out of the command (#777 cmap-3 follow-up).
 */
function getDiffStat(workspaceRoot: string, ref: string): { stat: string; files: string[] } {
  const stat = execFileSync('git', ['diff', '--stat', ref], { cwd: workspaceRoot, encoding: 'utf-8' });
  const nameOnly = execFileSync('git', ['diff', '--name-only', ref], { cwd: workspaceRoot, encoding: 'utf-8' });
  const files = nameOnly.trim().split('\n').filter(Boolean);
  return { stat, files };
}

/**
 * One forge read for a review, with the command this workspace's forge settings name (#2304).
 * Null means the command succeeded and printed nothing (or, unless `raw`, nothing that is JSON).
 *
 * @throws when the command fails, times out or is disabled, naming it: a failed read must never
 * reach a reviewer as an empty one.
 */
async function readForge(
  workspaceRoot: string,
  concept: string,
  env: Record<string, string>,
  raw = false,
): Promise<unknown | null> {
  const { data, error } = await executeForgeCommandDetailed(concept, env, { cwd: workspaceRoot, workspaceRoot, raw });
  if (error) {
    const reason = error.timedOut ? 'it timed out' : error.stderr.trim() || error.message;
    throw new Error(`The ${concept} forge command failed: ${reason}`);
  }
  return data;
}

/**
 * Fetch PR metadata via forge concept commands (no diff — that's fetched separately).
 */
async function fetchPRData(workspaceRoot: string, prId: string): Promise<{ view: Record<string, unknown>; comments: string }> {
  console.error(`Fetching PR #${prId} data...`);

  const view = await readForge(workspaceRoot, 'pr-view', { CODEV_PR_NUMBER: prId });
  if (view === null || typeof view !== 'object') {
    throw new Error(`The pr-view forge command printed no JSON for PR #${prId}.`);
  }

  // A review can do without the comments, but the prompt must not say there are none when the read failed.
  let comments: string;
  try {
    const text = await readForge(workspaceRoot, 'pr-view', { CODEV_PR_NUMBER: prId, CODEV_INCLUDE_COMMENTS: '1' }, true);
    comments = typeof text === 'string' ? text : '(No comments)';
  } catch (err) {
    comments = `(Comments could not be read. ${err instanceof Error ? err.message : String(err)})`;
  }

  return { view: view as Record<string, unknown>, comments };
}

/**
 * The full diff of PR `prId`: from git when `localDiff` holds it (`--base`), else via the pr-diff
 * forge concept command. It is empty only when `view`, the PR as `pr-view` reported it, says that
 * no file changed.
 *
 * @throws when the diff cannot be read or is empty for a PR that may have changes. A forge can
 * refuse a diff outright (GitHub's limit is 20,000 lines), so the error names the way past that.
 */
async function readPRDiff(
  workspaceRoot: string,
  prId: string,
  view: Record<string, unknown>,
  localDiff?: { diff: string },
): Promise<string> {
  const base = typeof view.baseRefName === 'string' ? view.baseRefName : '<the branch the PR merges into>';
  const wayThrough = `To review the diff from git instead, run the same command with --base ${base}`;
  let diff: unknown;
  try {
    diff = localDiff ? localDiff.diff : await readForge(workspaceRoot, 'pr-diff', { CODEV_PR_NUMBER: prId }, true);
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}\n${wayThrough}`);
  }
  if (typeof diff === 'string' && diff !== '') return diff;
  if (view.changedFiles === 0) return '';
  const count = typeof view.changedFiles === 'number'
    ? `pr-view counts ${view.changedFiles} changed file(s)`
    : 'pr-view does not say that the PR has no changes (it reports no `changedFiles` count)';
  throw new Error(localDiff
    ? `Git finds no difference between PR #${prId} and the base branch given, but ${count}.`
    : `The pr-diff forge command printed nothing for PR #${prId}, but ${count}.\n${wayThrough}`);
}

/**
 * The files a unified diff changes, from its file headers. Read from the diff rather than asked
 * for separately: not every `pr-diff` command has a names-only form (GitLab's `glab` has none).
 * Hunks are skipped by their line counts, so a changed line that looks like a header is not one.
 */
function filesInDiff(diff: string): string[] {
  const files: string[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  let oldPath = '';
  let fromGitLine = false;
  for (const line of diff.split(/\r?\n/)) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('\\')) continue;
      if (!line.startsWith('+')) oldLeft--;
      if (!line.startsWith('-')) newLeft--;
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    const gitLine = /^diff --git .* "?b\/(.*?)"?$/.exec(line);
    const oldFile = /^--- "?a\/(.*?)"?\t?$/.exec(line);
    const newFile = /^\+\+\+ (?:"?b\/(.*?)"?|\/dev\/null)\t?$/.exec(line);
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
    } else if (gitLine) {
      // The only header of a rename, a mode change or a binary file; `+++` is exact where there is one.
      files.push(gitLine[1]);
      fromGitLine = true;
    } else if (oldFile) {
      oldPath = oldFile[1];
    } else if (newFile) {
      if (fromGitLine) files.pop();
      files.push(newFile[1] ?? oldPath);
      fromGitLine = false;
    }
  }
  return [...new Set(files)];
}

/**
 * Compose the PR review prompt text from already-fetched pieces.
 *
 * Split from the I/O wrapper so it can be tested without mocking the forge
 * layer. Points the model at a temp-file path rather than inlining the diff:
 * large (~800KB+) inlined diffs blow past the gemini-cli JSON path and bloat
 * prompts for all models (#684).
 */
function composePRQueryText(params: {
  prId: string;
  info: string;
  changedFiles: string[];
  comments: string;
  diffPath: string;
  diffBytes: number;
  diffLines: number;
}): string {
  const { prId, info, changedFiles, comments, diffPath, diffBytes, diffLines } = params;
  const fileList = changedFiles.length === 0 && diffBytes > 0
    ? '(No file header was recognized in the diff; see the diff file for the files it changes.)'
    : changedFiles.map(f => `- ${f}`).join('\n');
  const diffSizeKb = (diffBytes / 1024).toFixed(1);

  return `Review Pull Request #${prId}

## PR Info
\`\`\`json
${info}
\`\`\`

## Changed Files (${changedFiles.length})
${fileList}

## PR Diff
The full PR diff is **not inlined** in this prompt to keep the payload small. It has been written to this path on disk:

**Diff file**: \`${diffPath}\`
**Size**: ${diffSizeKb} KB (${diffBytes} bytes, ${diffLines} lines)

## How to Review
1. **Read the diff file** from \`${diffPath}\` to see the exact changes (use the Read tool or \`cat\`).
2. You have **full filesystem access** — read any project files from disk for surrounding context beyond what the diff shows.

## Comments
${comments}

---

Please review:
1. Code quality and correctness
2. Alignment with spec/plan (if provided)
3. Test coverage and quality
4. Edge cases and error handling
5. Documentation and comments
6. Any security concerns

End your review with a verdict in this EXACT format:

---
VERDICT: [APPROVE | REQUEST_CHANGES | COMMENT]
SUMMARY: [One-line summary of your review]
CONFIDENCE: [HIGH | MEDIUM | LOW]
---

KEY_ISSUES: [List of critical issues if any, or "None"]`;
}

/**
 * Resolve the integration-branch base override for `--type integration`.
 *
 * Precedence: explicit `--base <ref>` flag → `consult.integrationBranch` from
 * the merged config (.codev/config.json etc.) → undefined (default behavior,
 * `gh pr diff`). Returns a bare branch name (e.g. `ci`), which the local-diff
 * machinery prefixes with `origin/`. (#1113)
 *
 * Config-load errors (malformed `.codev/config.json`, legacy `af-config.json`,
 * invalid harness config) are NOT swallowed — they propagate, matching every
 * other `loadConfig` caller. Swallowing them would let a broken
 * `consult.integrationBranch` silently revert to `gh pr diff` (the overflow this
 * fix prevents) with no signal why. The explicit `--base` flag short-circuits
 * before the config read, so it still works even with a broken config.
 */
function resolveIntegrationBase(workspaceRoot: string, baseOption?: string): string | undefined {
  if (baseOption) return baseOption;
  return loadConfig(workspaceRoot).consult?.integrationBranch;
}

/**
 * Compute the PR diff locally as a three-dot diff anchored on a base-branch
 * override, instead of relying on the host's `gh pr diff` (which is anchored on
 * the PR's host-recorded base). Mirrors the `--type impl` machinery: fetch both
 * refs, verify both resolve, then `git diff origin/<base>...origin/<head>`.
 *
 * Three-dot (`A...B`) is `git diff $(git merge-base A B) B` — the meaningful
 * change set, excluding commits the base branch picked up since head forked.
 * This is what keeps the diff small in a `ci`-ahead-of-`main` topology (#1113).
 *
 * Fails loudly with an actionable `git fetch` hint if either ref is
 * unresolvable — it never silently degrades to reviewing the checked-out tree
 * (the cmap-3 degradation guarded against in the impl path). Refs are passed as
 * single argv elements (execFileSync) so branch names with shell metacharacters
 * can't break out (#777 cmap-3 follow-up).
 */
function computeLocalPRDiff(
  workspaceRoot: string,
  baseRef: string,
  headRef: string,
): { diff: string; changedFiles: string[] } {
  // Fetch both refs so the diff has fresh local tracking refs. Fetch failures
  // are non-fatal (a locally-cached copy may suffice) but surfaced as warnings.
  for (const ref of [baseRef, headRef]) {
    try {
      execFileSync('git', ['fetch', 'origin', ref], { cwd: workspaceRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      const stderr = err instanceof Error && 'stderr' in err ? String((err as { stderr: unknown }).stderr).trim() : '';
      console.error(
        `Warning: \`git fetch origin ${ref}\` failed; proceeding with any locally-cached copy. ` +
        `Stale refs may produce misleading diffs.` +
        (stderr ? ` Underlying: ${stderr}` : '')
      );
    }
  }

  // Verify both refs resolve up front. Without this, a later `git diff` against
  // a missing ref would fail and (in buildImplQuery's case) silently drop the
  // reviewer into "explore the filesystem" — degrading to whatever's checked
  // out locally. Crash explicitly with an actionable message instead.
  try {
    for (const ref of [baseRef, headRef]) {
      execFileSync('git', ['rev-parse', '--verify', `origin/${ref}`], {
        cwd: workspaceRoot,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
  } catch (err) {
    throw new Error(
      `Cannot compute the diff from git (origin/${baseRef}...origin/${headRef}). ` +
      `Ensure both refs are fetched: \`git fetch origin ${baseRef} ${headRef}\`. ` +
      `Underlying error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const range = `origin/${baseRef}...origin/${headRef}`;
  const diff = execFileSync('git', ['diff', range], {
    cwd: workspaceRoot,
    encoding: 'utf-8',
    maxBuffer: 50 * 1024 * 1024,
  });
  const nameOnly = execFileSync('git', ['diff', '--name-only', range], { cwd: workspaceRoot, encoding: 'utf-8' });
  const changedFiles = nameOnly.trim().split('\n').filter(Boolean);
  return { diff, changedFiles };
}

/**
 * Build query for PR review.
 *
 * Writes the full PR diff to a temp file and points the model at the path
 * instead of inlining it. Inlining large diffs (~800KB+) caused gemini-cli's
 * JSON output path to fail with "Unexpected end of JSON input" in 0.3s
 * (#684); it also bloats prompts for Claude/Codex. This mirrors the pattern
 * used by buildImplQuery.
 *
 * The temp file is left in place for the model to read during consultation.
 * OS /tmp rotation handles cleanup.
 *
 * When `localDiff` is provided (the base-override path, #1113), its diff and
 * changed-file list are used and the forge's `pr-diff` is not run: the host's
 * diff can be too large to read there. PR info and comments are still fetched
 * normally.
 */
async function buildPRQuery(
  workspaceRoot: string,
  prId: string,
  localDiff?: { diff: string; changedFiles: string[] },
): Promise<string> {
  const { view, comments } = await fetchPRData(workspaceRoot, prId);
  const diff = await readPRDiff(workspaceRoot, prId, view, localDiff);
  const changedFiles = localDiff ? localDiff.changedFiles : filesInDiff(diff);

  // Private-per-user dir to avoid world-readable /tmp diffs + symlink/clobber
  // races: consultSandboxDir() is a fresh mkdtempSync dir owned by us (and the
  // only temp dir granted to the sandboxed agy reviewer); writeFileSync with
  // flag 'wx' refuses to follow a symlink or overwrite an existing file.
  const diffDir = consultSandboxDir();
  const diffPath = path.join(diffDir, `pr-${prId}.diff`);
  fs.writeFileSync(diffPath, diff, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });

  const diffBytes = Buffer.byteLength(diff, 'utf-8');
  const diffLines = diff ? diff.split('\n').length : 0;

  return composePRQueryText({
    prId,
    info: JSON.stringify(view),
    changedFiles,
    comments,
    diffPath,
    diffBytes,
    diffLines,
  });
}

/**
 * Build the query for a `pr` or `integration` review of PR `prId`, whose head branch is `headRef`.
 * Both take the diff from git when given `--base`; only an integration review reads a base from
 * the config.
 */
async function buildPRReviewQuery(
  workspaceRoot: string,
  type: 'pr' | 'integration',
  prId: string,
  headRef: string,
  baseOption?: string,
): Promise<string> {
  console.error(`PR: #${prId}${type === 'integration' ? ' (integration review)' : ''}`);
  const base = type === 'integration' ? resolveIntegrationBase(workspaceRoot, baseOption) : baseOption;
  if (!base) return buildPRQuery(workspaceRoot, prId);
  console.error(`Diff base: origin/${base} (three-dot diff vs origin/${headRef})`);
  return buildPRQuery(workspaceRoot, prId, computeLocalPRDiff(workspaceRoot, base, headRef));
}

/**
 * Build query for spec review
 */
function buildSpecQuery(spec: ContentRef, plan: ContentRef | null): string {
  let query = `Review Specification: ${spec.label}

## Specification

${spec.content}

`;

  if (plan) {
    query += `## Plan

${plan.content}

`;
  }

  query += `Please review:
1. Clarity and completeness of requirements
2. Technical feasibility
3. Edge cases and error scenarios
4. Security considerations
5. Testing strategy
6. Any ambiguities or missing details

End your review with a verdict in this EXACT format:

---
VERDICT: [APPROVE | REQUEST_CHANGES | COMMENT]
SUMMARY: [One-line summary of your review]
CONFIDENCE: [HIGH | MEDIUM | LOW]
---

KEY_ISSUES: [List of critical issues if any, or "None"]`;

  return query;
}

/**
 * Build query for implementation review.
 * Accepts spec/plan paths and optional diff reference override.
 */
function buildImplQuery(
  workspaceRoot: string,
  spec: ContentRef | null,
  plan: ContentRef | null,
  planPhase?: string,
  diffRef?: string,
  scope?: PhaseScope,
): string {
  // Get compact diff summary. A phase review starts where the previous phase was recorded done
  // (Issue #2135); anything else at the branch's base.
  let diffStat = '';
  let changedFiles: string[] = [];
  let scopeLines = '';
  try {
    const ref = diffRef
      ?? (scope ? (scope.kind === 'phase' ? scope.start : scope.base) : branchBase(workspaceRoot, resolveDefaultBranch(workspaceRoot)));
    const result = getDiffStat(workspaceRoot, ref);
    diffStat = result.stat;
    changedFiles = result.files;
    if (!diffRef && scope) scopeLines = phaseScopeLines(workspaceRoot, planPhase ?? '', scope);
  } catch {
    // If git diff fails, reviewer will explore filesystem
  }

  let query = `Review Implementation`;
  if (planPhase) {
    query += ` — Phase: ${planPhase}`;
  }

  query += '\n\n';

  if (spec) {
    query += `## Specification\n\n${spec.content}\n\n`;
  }
  if (plan) {
    query += `## Plan\n\n${plan.content}\n\n`;
  }

  if (planPhase) {
    query += `## REVIEW SCOPE — CURRENT PLAN PHASE ONLY\n`;
    query += `You are reviewing **plan phase "${planPhase}" ONLY**.\n`;
    query += `Read the plan, find the section for "${planPhase}", and scope your review to ONLY the work described in that phase.\n\n`;
    query += `**DO NOT** request changes for work that belongs to other plan phases.\n`;
    query += `**DO NOT** flag missing functionality that is scheduled for a later phase.\n`;
    query += `**DO** verify that this phase's deliverables are complete and correct.\n`;
  }

  if (changedFiles.length > 0) {
    query += `\n## Changed Files (${changedFiles.length} files)\n`;
    query += scopeLines;
    query += `\`\`\`\n${diffStat}\`\`\`\n`;
    query += `\n### File List\n`;
    query += changedFiles.map(f => `- ${f}`).join('\n');
    query += `\n\n## How to Review\n`;
    query += `**Read the changed files from disk** to review their actual content. You have full filesystem access.\n`;
    query += `For each file listed above, read it and evaluate the implementation against the spec/plan.\n`;
    query += `\n### Scope is the file list above\n`;
    if (!diffRef && scope?.kind === 'phase') {
      query += `The files above are the canonical scope of this phase's review. `;
    } else {
      query += `The files above are the canonical scope of this PR (three-dot diff against the PR's base, equivalent to GitHub's PR view). `;
      query += `If this PR targets an integration branch, the file list reflects the diff against that integration branch — not necessarily \`main\`. `;
    }
    query += `Do not flag files outside this list, even if you see other changes in the worktree. `;
    query += `If you compute a diff yourself, use \`git diff <base>...HEAD\` (three-dot) — never two-dot, which over-includes commits the base branch picked up since this branch was created.\n`;
  } else {
    query += `\n## Instructions\n\n`;
    query += `Explore the filesystem to find and review the implementation changes. `;
    query += `If you compute a diff yourself, use \`git diff <base>...HEAD\` (three-dot, anchored at the merge-base) — never two-dot, which over-includes commits the base branch picked up since this branch was created.\n`;
  }

  query += `
Please review:
1. **Spec Adherence**: Does the code fulfill the spec requirements${planPhase ? ' for this phase' : ''}?
2. **Code Quality**: Is the code readable, maintainable, and bug-free?
3. **Test Coverage**: Are there adequate tests for the changes${planPhase ? ' in this phase' : ''}?
4. **Error Handling**: Are edge cases and errors handled properly?
5. **Plan Alignment**: Does the implementation follow the plan${planPhase ? ` for phase "${planPhase}"` : ''}?

End your review with a verdict in this EXACT format:

---
VERDICT: [APPROVE | REQUEST_CHANGES | COMMENT]
SUMMARY: [One-line summary of your review]
CONFIDENCE: [HIGH | MEDIUM | LOW]
---

KEY_ISSUES: [List of critical issues if any, or "None"]`;

  return query;
}

/**
 * Build query for plan review
 */
function buildPlanQuery(plan: ContentRef, spec: ContentRef | null): string {
  let query = `Review Implementation Plan: ${plan.label}

## Plan

${plan.content}

`;

  if (spec) {
    query += `## Specification (for context)

${spec.content}

`;
  }

  query += `Please review:
1. Alignment with specification requirements
2. Implementation approach and architecture
3. Task breakdown and ordering
4. Risk identification and mitigation
5. Testing strategy
6. Any missing steps or considerations

End your review with a verdict in this EXACT format:

---
VERDICT: [APPROVE | REQUEST_CHANGES | COMMENT]
SUMMARY: [One-line summary of your review]
CONFIDENCE: [HIGH | MEDIUM | LOW]
---

KEY_ISSUES: [List of critical issues if any, or "None"]`;

  return query;
}

/**
 * Build query for phase-scoped review.
 * Uses git show HEAD for the phase's atomic commit diff.
 */
function buildPhaseQuery(
  workspaceRoot: string,
  planPhase: string,
  spec: ContentRef | null,
  plan: ContentRef | null,
): string {
  let phaseDiff = '';
  try {
    phaseDiff = execSync('git show HEAD', { cwd: workspaceRoot, encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 });
  } catch {
    // If git show fails, reviewer explores filesystem
  }

  let query = `Review Phase Implementation: "${planPhase}"\n\n`;

  if (spec) query += `## Specification\n\n${spec.content}\n\n`;
  if (plan) query += `## Plan\n\n${plan.content}\n\n`;

  query += `
## REVIEW SCOPE — CURRENT PLAN PHASE ONLY
You are reviewing **plan phase "${planPhase}" ONLY**.
Read the plan, find the section for "${planPhase}", and scope your review to ONLY the work described in that phase.

**DO NOT** request changes for work that belongs to other plan phases.
**DO NOT** flag missing functionality that is scheduled for a later phase.
**DO** verify that this phase's deliverables are complete and correct.

## Phase Commit Diff
\`\`\`
${phaseDiff}
\`\`\`

## How to Review
The diff above shows the atomic commit for this phase. You also have **full filesystem access** — read files from disk to understand surrounding code.

Please review:
1. **Spec Adherence**: Does the code fulfill the spec requirements for this phase?
2. **Code Quality**: Is the code readable, maintainable, and bug-free?
3. **Test Coverage**: Are there adequate tests for the changes in this phase?
4. **Error Handling**: Are edge cases and errors handled properly?
5. **Plan Alignment**: Does the implementation follow the plan for phase "${planPhase}"?

End your review with a verdict in this EXACT format:

---
VERDICT: [APPROVE | REQUEST_CHANGES | COMMENT]
SUMMARY: [One-line summary of your review]
CONFIDENCE: [HIGH | MEDIUM | LOW]
---

KEY_ISSUES: [List of critical issues if any, or "None"]`;

  return query;
}

/**
 * Search PRs via the pr-search forge concept. An empty list is the forge's answer, never a failed read.
 */
async function searchPRs(workspaceRoot: string, query: string): Promise<Array<{ number: number; headRefName: string; baseRefName?: string }>> {
  const prs = await readForge(workspaceRoot, 'pr-search', { CODEV_SEARCH_QUERY: query });
  if (!Array.isArray(prs)) throw new Error('The pr-search forge command printed no JSON list.');
  return prs;
}

/**
 * Find PR number for the current branch via pr-search forge concept.
 */
async function findPRForCurrentBranch(workspaceRoot: string): Promise<string> {
  const branchName = execSync('git branch --show-current', { cwd: workspaceRoot, encoding: 'utf-8' }).trim();
  const prs = await searchPRs(workspaceRoot, `head:${branchName}`);
  if (prs.length === 0 || !prs[0]?.number) {
    throw new Error(`No PR found for branch: ${branchName}`);
  }

  return String(prs[0].number);
}

/**
 * Find PR number for a given issue number (architect mode) via pr-search forge concept.
 *
 * Returns the PR's `baseRefName` alongside `headRefName` so the architect-mode
 * impl path can compute the merge-base against the PR's *actual* base, not the
 * repo's default branch. This matters when the PR targets a non-default
 * integration branch — same #777 false-positive class as Layer 1, one layer
 * deeper. Found by cmap-3 review.
 *
 * Defensive fallback: if a project ships its own `pr-search.sh` override at
 * `.codev/scripts/forge/github/pr-search.sh` that pre-dates the baseRefName
 * addition, the JSON won't include it. Rather than crashing on a stale
 * override (which is the kind of thing users only discover at the worst
 * possible moment), substitute the repo's default branch and warn loudly.
 */
async function findPRForIssue(workspaceRoot: string, issueId: string): Promise<{ number: number; headRefName: string; baseRefName: string }> {
  const prs = await searchPRs(workspaceRoot, issueId);
  if (prs.length === 0 || !prs[0]?.number) {
    throw new Error(`No PR found for issue #${issueId}`);
  }

  const pr = prs[0];
  if (!pr.baseRefName) {
    const defaultBranch = resolveDefaultBranch(workspaceRoot);
    console.error(
      `Warning: forge pr-search did not return baseRefName for PR #${pr.number}; ` +
      `falling back to repo default branch \`${defaultBranch}\`. ` +
      `This usually means a stale \`pr-search.sh\` override exists at ` +
      `.codev/scripts/forge/github/pr-search.sh — refresh it (see the bundled version under ` +
      `\`packages/codev/scripts/forge/github/pr-search.sh\` for the current shape).`
    );
    return { number: pr.number, headRefName: pr.headRefName, baseRefName: defaultBranch };
  }

  return { number: pr.number, headRefName: pr.headRefName, baseRefName: pr.baseRefName };
}

/** A commit as the prompt names it: its short form. */
function shortCommit(workspaceRoot: string, commit: string): string {
  return execFileSync('git', ['rev-parse', '--short', commit], { cwd: workspaceRoot, encoding: 'utf-8' }).trim();
}

/**
 * Issue #2135: the lines under a phase review's "Changed Files" heading: whose files they are and
 * from which commit; for a later phase, how many files earlier phases changed and the command that
 * lists them (not listed); or, when the phase's start is not known, that this is the whole branch.
 */
export function phaseScopeLines(workspaceRoot: string, planPhase: string, scope: PhaseScope): string {
  const base = shortCommit(workspaceRoot, scope.base);
  if (scope.kind === 'branch') {
    return `This is the whole branch's file list, since its base ${base}: where plan phase "${planPhase}" starts is not known (${scope.reason}).\n`;
  }
  if (scope.previousPhase === null) {
    return `These are plan phase "${planPhase}"'s files: changed since the branch's base ${base} (it is the first phase).\n`;
  }
  const start = shortCommit(workspaceRoot, scope.start);
  const earlier = execFileSync('git', ['diff', '--name-only', scope.base, scope.start], { cwd: workspaceRoot, encoding: 'utf-8' })
    .split('\n').filter(Boolean).length;
  return `These are plan phase "${planPhase}"'s files: changed since ${start}, where porch recorded plan phase "${scope.previousPhase}" done.\n`
    + `Earlier phases changed ${earlier} file${earlier === 1 ? '' : 's'}, not listed; \`git diff --stat ${base} ${start}\` lists them.\n`;
}

/**
 * Resolve query for builder context (auto-detected from porch state)
 */
async function resolveBuilderQuery(workspaceRoot: string, type: string, options: ConsultOptions): Promise<string> {
  const projectState = getBuilderProjectState(workspaceRoot, options.projectId);
  const projectId = projectState.id;

  switch (type) {
    case 'spec': {
      const spec = findSpecContent(workspaceRoot, projectId);
      if (!spec) throw new Error(`Spec ${projectId} not found`);
      const plan = findPlanContent(workspaceRoot, projectId);
      console.error(`Spec: ${spec.label}`);
      if (plan) console.error(`Plan: ${plan.label}`);
      return buildSpecQuery(spec, plan);
    }

    case 'plan': {
      const plan = findPlanContent(workspaceRoot, projectId);
      if (!plan) throw new Error(`Plan ${projectId} not found`);
      const spec = findSpecContent(workspaceRoot, projectId);
      console.error(`Plan: ${plan.label}`);
      if (spec) console.error(`Spec: ${spec.label}`);
      return buildPlanQuery(plan, spec);
    }

    case 'impl': {
      const spec = findSpecContent(workspaceRoot, projectId);
      const plan = findPlanContent(workspaceRoot, projectId);
      console.error(`Project: ${projectId}`);
      if (spec) console.error(`Spec: ${spec.label}`);
      if (plan) console.error(`Plan: ${plan.label}`);
      if (options.planPhase) console.error(`Plan phase: ${options.planPhase}`);
      // Issue #2135: a phase review lists that phase's files, from porch's record.
      const scope = options.planPhase
        ? phaseScope(workspaceRoot, path.join(projectState.projectDir, 'status.yaml'), options.planPhase, resolveDefaultBranch(workspaceRoot))
        : undefined;
      return buildImplQuery(workspaceRoot, spec, plan, options.planPhase, undefined, scope);
    }

    case 'phase': {
      const currentPhase = options.planPhase ?? projectState.currentPlanPhase;
      if (!currentPhase) {
        throw new Error('No current plan phase detected. Use --plan-phase to specify.');
      }
      const spec = findSpecContent(workspaceRoot, projectId);
      const plan = findPlanContent(workspaceRoot, projectId);
      console.error(`Phase: ${currentPhase}`);
      if (spec) console.error(`Spec: ${spec.label}`);
      if (plan) console.error(`Plan: ${plan.label}`);
      return buildPhaseQuery(workspaceRoot, currentPhase, spec, plan);
    }

    case 'pr':
    case 'integration': {
      const prId = await findPRForCurrentBranch(workspaceRoot);
      // Head is the builder's current branch (== the PR's head by construction).
      const headRef = execSync('git branch --show-current', { cwd: workspaceRoot, encoding: 'utf-8' }).trim();
      return buildPRReviewQuery(workspaceRoot, type, prId, headRef, options.base);
    }

    default:
      throw new Error(`Unknown review type: ${type}\nValid types: spec, plan, impl, pr, phase, integration`);
  }
}

/**
 * Pick the artifact resolver for an architect-mode consult.
 *
 * Closes #777 Defect A. Resolution order:
 *   1. Explicit `--branch <ref>` → read from that ref.
 *   2. PR exists for the issue → read from `origin/<headRefName>`. This is
 *      the routine "architect supplying missing consult" case.
 *   3. Neither, or the PR search failed → fall back to the local workspace,
 *      with a warning that says which, so the architect knows the verdict may
 *      target a stale artifact.
 */
async function resolveArtifactSource(
  workspaceRoot: string,
  issueId: string,
  branchOption: string | undefined,
): Promise<{ resolver: ArtifactResolver; sourceLabel: string }> {
  if (branchOption) {
    return {
      resolver: new GitRefResolver(workspaceRoot, branchOption),
      sourceLabel: `--branch ${branchOption}`,
    };
  }

  try {
    const pr = await findPRForIssue(workspaceRoot, issueId);
    const ref = `origin/${pr.headRefName}`;
    return {
      resolver: new GitRefResolver(workspaceRoot, ref),
      sourceLabel: `${ref} (PR #${pr.number})`,
    };
  } catch (err) {
    console.error(
      `Warning: ${err instanceof Error ? err.message : String(err)}\nNo --branch given; ` +
      `reading spec/plan from local workspace. Verdicts may not reflect ` +
      `the in-progress version.`,
    );
    return {
      resolver: getResolver(workspaceRoot),
      sourceLabel: 'local workspace',
    };
  }
}

/**
 * Resolve query for architect context (requires --issue)
 */
async function resolveArchitectQuery(workspaceRoot: string, type: string, options: ConsultOptions): Promise<string> {
  if (type === 'phase') {
    throw new Error('--type phase requires a builder worktree. Phases only exist in builders and require the phase commit to exist.');
  }

  if (!options.issue) {
    throw new Error(
      `--issue is required from architect context for --type ${type}.\n` +
      `Example: consult -m gemini --protocol spir --type ${type} --issue 42`
    );
  }

  const issueId = options.issue;

  switch (type) {
    case 'spec': {
      const { resolver, sourceLabel } = await resolveArtifactSource(workspaceRoot, issueId, options.branch);
      const spec = findSpecContent(workspaceRoot, issueId, resolver);
      if (!spec) throw new Error(`Spec ${issueId} not found at ${sourceLabel}`);
      const plan = findPlanContent(workspaceRoot, issueId, resolver);
      console.error(`Source: ${sourceLabel}`);
      console.error(`Spec: ${spec.label}`);
      if (plan) console.error(`Plan: ${plan.label}`);
      return buildSpecQuery(spec, plan);
    }

    case 'plan': {
      const { resolver, sourceLabel } = await resolveArtifactSource(workspaceRoot, issueId, options.branch);
      const plan = findPlanContent(workspaceRoot, issueId, resolver);
      if (!plan) throw new Error(`Plan ${issueId} not found at ${sourceLabel}`);
      const spec = findSpecContent(workspaceRoot, issueId, resolver);
      console.error(`Source: ${sourceLabel}`);
      console.error(`Plan: ${plan.label}`);
      if (spec) console.error(`Spec: ${spec.label}`);
      return buildPlanQuery(plan, spec);
    }

    case 'impl': {
      const pr = await findPRForIssue(workspaceRoot, issueId);
      // Fetch both the PR head and its base so the diff has local refs to
      // work with. Fetch failures are non-fatal in the already-cached case,
      // but auth/network failures can leave us with stale local tracking
      // refs — surface them so the architect knows the diff may be
      // misleading.
      for (const ref of [pr.headRefName, pr.baseRefName]) {
        try {
          execFileSync('git', ['fetch', 'origin', ref], { cwd: workspaceRoot, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (err) {
          const stderr = err instanceof Error && 'stderr' in err ? String((err as { stderr: unknown }).stderr).trim() : '';
          console.error(
            `Warning: \`git fetch origin ${ref}\` failed; proceeding with any locally-cached copy. ` +
            `Stale refs may produce misleading diffs.` +
            (stderr ? ` Underlying: ${stderr}` : '')
          );
        }
      }

      // Use the PR's actual base (not the repo's default branch) as the
      // merge-base anchor. cmap-3 finding: when a PR targets a non-default
      // integration branch, defaultBranch was the wrong anchor and produced
      // phantom scope-creep verdicts of the same shape as the hardcoded-
      // `main` bug — one layer deeper.
      //
      // Three-dot in `git diff A...B` is documented as `git diff
      // $(git merge-base A B) B` — git computes the merge-base internally,
      // so an explicit `git merge-base` call would be redundant. We just
      // verify the base ref is locally resolvable and let the three-dot
      // form do the rest. If verification fails, crash explicitly rather
      // than silently degrade to reviewing the architect's checked-out
      // tree (cmap-3 Gemini finding).
      // Verify both refs up front. Without verifying head, getDiffStat would
      // fail later inside buildImplQuery, which swallows diff errors and drops
      // the reviewer into "explore the filesystem" — silently degrading the
      // architect-mode review against whatever's checked out locally. Verify
      // both so the failure surfaces here with an actionable message.
      // cmap-3 round-2 finding (Codex).
      let diffRef: string;
      try {
        for (const refName of [pr.baseRefName, pr.headRefName]) {
          execFileSync('git', ['rev-parse', '--verify', `origin/${refName}`], {
            cwd: workspaceRoot,
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        }
        diffRef = `origin/${pr.baseRefName}...origin/${pr.headRefName}`;
      } catch (err) {
        throw new Error(
          `Cannot compute diff scope for PR #${pr.number} (${pr.headRefName} → ${pr.baseRefName}). ` +
          `Ensure both refs are fetched: \`git fetch origin ${pr.baseRefName} ${pr.headRefName}\`. ` +
          `Underlying error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      // Read spec/plan from the PR's branch by default so they match the
      // diff source (#777 Defect A). --branch overrides the PR default; the
      // diff scope itself is always the PR's head→base (--branch does not
      // change diff scope, only artifact source — cmap-3 finding).
      const ref = options.branch ?? `origin/${pr.headRefName}`;
      const resolver = new GitRefResolver(workspaceRoot, ref);
      const spec = findSpecContent(workspaceRoot, issueId, resolver);
      const plan = findPlanContent(workspaceRoot, issueId, resolver);
      console.error(`Project: ${issueId} (PR #${pr.number}, ${pr.headRefName} → ${pr.baseRefName})`);
      console.error(`Source: ${ref}`);
      if (spec) console.error(`Spec: ${spec.label}`);
      if (plan) console.error(`Plan: ${plan.label}`);
      return buildImplQuery(workspaceRoot, spec, plan, options.planPhase, diffRef);
    }

    case 'pr':
    case 'integration': {
      const pr = await findPRForIssue(workspaceRoot, issueId);
      return buildPRReviewQuery(workspaceRoot, type, String(pr.number), pr.headRefName, options.base);
    }

    default:
      throw new Error(`Unknown review type: ${type}\nValid types: spec, plan, impl, pr, phase, integration`);
  }
}

/**
 * Main consult entry point
 */
export async function consult(options: ConsultOptions): Promise<void> {
  const hasPrompt = !!options.prompt || !!options.promptFile;
  const hasType = !!options.type;

  // --- Input validation ---

  // Mode conflict: --prompt/--prompt-file + --type
  if (hasPrompt && hasType) {
    throw new Error(
      'Mode conflict: cannot use --prompt/--prompt-file with --type.\n' +
      'Use --prompt or --prompt-file for general queries.\n' +
      'Use --type (with optional --protocol) for protocol reviews.'
    );
  }

  // --prompt + --prompt-file together
  if (options.prompt && options.promptFile) {
    throw new Error('Cannot use both --prompt and --prompt-file. Choose one.');
  }

  // --protocol without --type
  if (options.protocol && !options.type) {
    throw new Error('--protocol requires --type. Example: consult -m gemini --protocol spir --type spec');
  }

  // --base is for the two PR reviews (#1113, #2304). Reject it on other types
  // rather than silently ignoring it (fail-fast).
  if (options.base && options.type !== 'integration' && options.type !== 'pr') {
    throw new Error(
      '--base only applies to --type integration and --type pr.\n' +
      'It takes the PR\'s diff from git, against this branch, e.g. consult -m codex --type integration --issue 42 --base ci'
    );
  }

  // Neither mode specified
  if (!hasPrompt && !hasType) {
    throw new Error(
      'No mode specified.\n' +
      'General mode: consult -m <model> --prompt "question"\n' +
      'Protocol mode: consult -m <model> --protocol <name> --type <type>\n' +
      'Stats mode: consult stats'
    );
  }

  // Validate --protocol and --type for path traversal
  if (options.protocol && !isValidRoleName(options.protocol)) {
    throw new Error(`Invalid protocol name: '${options.protocol}'. Only alphanumeric characters, hyphens, and underscores allowed.`);
  }
  if (options.type && !isValidRoleName(options.type)) {
    throw new Error(`Invalid type name: '${options.type}'. Only alphanumeric characters, hyphens, and underscores allowed.`);
  }

  // --- Resolve model ---
  const model = MODEL_ALIASES[options.model.toLowerCase()] || options.model.toLowerCase();
  if (!MODEL_CONFIGS[model] && !RUNNER_LANES.includes(model)) {
    const validModels = [...Object.keys(MODEL_CONFIGS), ...RUNNER_LANES, ...Object.keys(MODEL_ALIASES)];
    throw new Error(`Unknown model: ${options.model}\nValid models: ${validModels.join(', ')}`);
  }

  // --- Setup ---
  const workspaceRoot = findWorkspaceRoot();
  loadDotenv(workspaceRoot);

  const timestamp = new Date().toISOString();
  const metricsCtx: MetricsContext = {
    timestamp,
    model,
    reviewType: options.type ?? null,
    subcommand: options.type ?? 'general',
    protocol: options.protocol ?? 'manual',
    projectId: options.projectId ?? null,
    workspacePath: workspaceRoot,
  };

  console.error(`Model: ${model}`);

  let query: string;
  let role = loadRole(workspaceRoot);

  // --- Build query based on mode ---
  if (hasType) {
    // Protocol mode
    const type = options.type!;

    // Load and append protocol prompt template
    const promptTemplate = resolveProtocolPrompt(workspaceRoot, options.protocol, type);
    role = role + '\n\n---\n\n' + promptTemplate;
    console.error(`Review type: ${type}${options.protocol ? ` (protocol: ${options.protocol})` : ''}`);

    // Determine context: builder (auto-detect) vs architect (--issue or not in builder)
    const inBuilder = isBuilderContext() && !options.issue;

    try {
      if (inBuilder) {
        query = await resolveBuilderQuery(workspaceRoot, type, options);
      } else {
        query = await resolveArchitectQuery(workspaceRoot, type, options);
      }
    } catch (err) {
      // No review is run, so an earlier one at this path must not pass for it (as in the lanes).
      discardStaleOutput(options.output);
      throw err;
    }
  } else {
    // General mode
    if (options.prompt) {
      query = options.prompt;
    } else {
      const filePath = options.promptFile!;
      if (!fs.existsSync(filePath)) {
        throw new Error(`Prompt file not found: ${filePath}`);
      }
      query = fs.readFileSync(filePath, 'utf-8');
    }
  }

  // Prepend iteration context if provided (for stateful reviews)
  if (options.context) {
    try {
      const contextContent = fs.readFileSync(options.context, 'utf-8');
      query = `## Previous Iteration Context\n\n${contextContent}\n\n---\n\n${query}`;
      console.error(`Context: ${options.context}`);
    } catch {
      console.error(chalk.yellow(`Warning: Could not read context file: ${options.context}`));
    }
  }

  // Add file access instruction for Gemini
  if (model === 'gemini' || model === 'hermes') {
    query += '\n\nYou have file access. Read files directly from disk to review code.';
  }

  // Show the query/prompt being sent
  console.error('');
  console.error('='.repeat(60));
  console.error('PROMPT:');
  console.error('='.repeat(60));
  console.error(query);
  console.error('');
  console.error('='.repeat(60));
  console.error(`[${model.toUpperCase()}] Starting consultation...`);
  console.error('='.repeat(60));
  console.error('');

  // Auto-generate persistent output path when --output is not provided.
  // In builder context with protocol mode, write results to the project
  // directory so they survive Claude Code's temp file cleanup (#512).
  // Skip when --issue is set (architect-mode query from builder worktree).
  let outputPath = options.output;
  const shouldAutoPersist = isBuilderContext() && !options.issue;
  if (!outputPath && hasType && shouldAutoPersist) {
    try {
      const projectState = getBuilderProjectState(workspaceRoot, options.projectId);
      outputPath = computePersistentOutputPath(projectState, model);
      const outputDir = path.dirname(outputPath);
      if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
      console.error(`Auto-persist: ${outputPath}`);
    } catch {
      // If we can't compute a persistent path (e.g., no project state),
      // continue without — output will still go to stdout.
    }
  }

  const isGeneralMode = !hasType;
  await runConsultation(model, query, workspaceRoot, role, outputPath, metricsCtx, isGeneralMode, options.modelId);
}

// Exported for testing
export {
  getDiffStat as _getDiffStat,
  buildSpecQuery as _buildSpecQuery,
  buildPlanQuery as _buildPlanQuery,
  buildPRQuery as _buildPRQuery,
  composePRQueryText as _composePRQueryText,
  computeLocalPRDiff as _computeLocalPRDiff,
  resolveIntegrationBase as _resolveIntegrationBase,
  resolveArchitectQuery as _resolveArchitectQuery,
  computePersistentOutputPath as _computePersistentOutputPath,
  getBuilderProjectState as _getBuilderProjectState,
  resolveBuilderQuery as _resolveBuilderQuery,
  filesInDiff as _filesInDiff,
  MODEL_CONFIGS as _MODEL_CONFIGS,
  MODEL_ALIASES as _MODEL_ALIASES,
  runAgyConsultation as _runAgyConsultation,
  loadDotenv as _loadDotenv,
  agySkipContent as _agySkipContent,
};
