/**
 * Spawn command — orchestrator module.
 * Spec 0126: Project Management Rework — Phase 2 (Spawn CLI Rework)
 *
 * Modes (protocol-driven for issue-based spawns):
 * - spec:     afx spawn 315 --protocol spir     (feature)
 * - bugfix:   afx spawn 315 --protocol bugfix   (bug fix)
 * - task:     afx spawn --task "..."             (ad-hoc task)
 * - protocol: afx spawn --protocol maintain      (protocol-only run)
 * - shell:    afx spawn --shell                  (bare session)
 * - worktree: afx spawn --worktree              (worktree, no prompt)
 *
 * Role/prompt logic extracted to spawn-roles.ts.
 * Worktree/git logic extracted to spawn-worktree.ts.
 */

import { resolve, basename } from 'node:path';
import { existsSync, writeFileSync, readdirSync } from 'node:fs';
import type { SpawnOptions, BuilderType, Config } from '../types.js';
import { getConfig, ensureDirectories, getResolvedCommands, assertBuilderHarnessNotRetired } from '../utils/index.js';
import { CHECKED_HARNESSES, checkHarness, signInCommand, signInNotCheckedWords, type CheckedHarness, type HarnessCheck } from '../../lib/harness-checks.js';
import type { HarnessProvider } from '../utils/harness.js';
import { configLayerFiles, loadConfig } from '../../lib/config.js';
import { launchRequestOf } from '../utils/architect-launch-flags.js';
import {
  chosenLaunchOf,
  defaultLaunchRecord,
  describeLaunch,
  PERSON_APPROVAL_FLAG,
  programOf,
  providerForRecord,
  recordedLaunchRefusal,
  recordedProvider,
  resolveLaunchChoice,
  runsOnHarness,
  type ChosenLaunch,
  type LaunchRecord,
} from '../utils/launch-profiles.js';
import {
  BUILDER_LAUNCH_FILE,
  builderLaunchOf,
  readBuilderLaunchRecord,
  writeBuilderLaunchRecord,
  type BuilderLaunch,
} from '../utils/builder-launch-record.js';
import { logger, fatal } from '../utils/logger.js';
import { run } from '../utils/shell.js';
import { hasUncommittedTrackedChanges } from '../utils/git.js';
import { importedBuilderOfCopy, upsertBuilder } from '../state.js';
import { resumeCopyWarningText } from '../lib/workspace-import/builder-notices.js';
import { DEFAULT_ARCHITECT_NAME } from '../utils/architect-name.js';

/**
 * Spec 755: the spawning architect's name comes from the env var that Tower
 * injects into every architect terminal it starts (`CODEV_ARCHITECT_NAME`).
 * Falls back to 'main' when `afx spawn` runs outside any architect terminal —
 * the legacy single-architect case stays correct.
 *
 * Read once at module load. `afx spawn` is one-shot per CLI invocation, and
 * the env var doesn't change mid-run.
 */
const SPAWNING_ARCHITECT_NAME =
  (process.env.CODEV_ARCHITECT_NAME && process.env.CODEV_ARCHITECT_NAME.trim()) || DEFAULT_ARCHITECT_NAME;
import { loadRolePrompt } from '../utils/roles.js';
import { buildAgentName, stripLeadingZeros } from '../utils/agent-names.js';
import { fetchIssue as fetchIssueNonFatal, type ForgeIssue } from '../../lib/github.js';
import {
  type TemplateContext,
  buildPromptFromTemplate,
  buildResumeNotice,
  loadProtocolRole,
  findSpecFile,
  validateProtocol,
  loadProtocol,
  resolveMode,
} from './spawn-roles.js';
import { getResolver } from '../../commands/porch/artifacts.js';
import {
  checkDependencies,
  createWorktree,
  createWorktreeFromBranch,
  initPorchInWorktree,
  checkBugfixCollisions,
  fetchGitHubIssue,
  executePreSpawnHooks,
  slugify,
  findExistingIssueWorktree,
  issueDirName,
  builderPromptPath,
  porchProjectName,
  validateResumeWorktree,
  createPtySession,
  builderScriptLaunch,
  startBuilderSession,
  startShellSession,
  buildWorktreeLaunchScript,
  builderProgram,
} from './spawn-worktree.js';
import { readyReporterProbe } from '../utils/reporter-injection.js';
import { getTowerClient } from '../lib/tower-client.js';
import { executeForgeCommand, loadForgeConfig } from '../../lib/forge.js';
import { ISSUE_KEY_SOURCE, isIssueKey, issueRef } from '../../lib/issue-id.js';

// =============================================================================
// ID and Session Management
// =============================================================================

/**
 * Spec 2104 C4: before resuming a builder that came by import into a workspace that is still a
 * copy, say that its original may still be running on the source Tower and that two builders on
 * one branch will conflict; then the resume goes on. Says nothing after cutover or for a builder
 * that did not come by import.
 */
export function warnIfResumingImportedBuilder(workspaceRoot: string, builderId: string): void {
  const imported = importedBuilderOfCopy(workspaceRoot, builderId);
  if (imported !== null) logger.warn(resumeCopyWarningText(builderId, imported));
}

/**
 * On --resume, ask the builder's harness for a resumable prior session for the
 * worktree so the revived builder can pick up the saved conversation (e.g.
 * `claude --resume <uuid>`) instead of starting fresh with a resume-notice
 * prompt. (Issues #831 / #929.) Returns undefined when not resuming, when the
 * harness has no resumable session, or when the harness doesn't support resume
 * (codex/gemini → buildResume undefined); callers fall back to the fresh-spawn
 * path in that case. Returning the harness's bundled resume object (with the
 * shell-escaped `scriptFragment`) keeps the resume flag-shape owned by the
 * provider rather than the bash-script generator.
 */
export function discoverResumeSession(
  worktreePath: string,
  isResume: boolean | undefined,
  harness: HarnessProvider,
): { sessionId: string; args: string[]; scriptFragment: string } | undefined {
  if (!isResume) return undefined;
  if (!harness.buildResume) {
    logger.info('This harness does not support conversation resume; starting a fresh session.');
    return undefined;
  }
  const resume = harness.buildResume(worktreePath);
  if (resume) {
    logger.kv('Session', `${resume.sessionId.slice(0, 8)}… (resuming conversation)`);
    return resume;
  }
  logger.info('No prior conversation found for this worktree; starting a fresh session.');
  return undefined;
}

/**
 * Whether this spawn writes the builder prompt, and so needs what the prompt is
 * built from, the issue among it (#2101). A fresh spawn does. A resume launches
 * from the prompt its spawn saved (#1267), whether it picks up the conversation
 * or starts a fresh one; it rebuilds only when there is no conversation to pick
 * up and no saved prompt to start from.
 */
function writesBuilderPrompt(
  options: SpawnOptions,
  worktreePath: string,
  resume: ReturnType<typeof discoverResumeSession>,
): boolean {
  if (!options.resume) return true;
  return !resume && !existsSync(builderPromptPath(worktreePath));
}

/** Why a resume fetches the issue at all (#2101). Completes "Failed to fetch issue #N, needed …". */
const PROMPT_REBUILD_NEED =
  'to rebuild the builder prompt: no conversation was found to resume, and the worktree has no saved .builder-prompt.txt';

function logSpawnSuccess(label: string, terminalId: string, mode?: string): void {
  const client = getTowerClient();
  logger.blank();
  logger.success(`${label} spawned!`);
  if (mode) logger.kv('Mode', mode === 'strict' ? 'Strict (porch-driven)' : 'Soft (protocol-guided)');
  logger.kv('Terminal', client.getTerminalWsUrl(terminalId));
}

/**
 * Generate a short 4-character base64-encoded ID
 * Uses URL-safe base64 (a-z, A-Z, 0-9, -, _) for filesystem-safe IDs.
 *
 * Never key-shaped (#1740): about 0.24% of raw draws look like a tracker key
 * (`Ab-3`), and an issue-less spawn named `pir-Ab-3` would collide with issue
 * AB-3's worktree, role id and porch project. Such a draw is redrawn. `random`
 * is injectable for tests.
 */
export function generateShortId(random: () => number = Math.random): string {
  let id = drawShortId(random);
  while (isIssueKey(id)) {
    id = drawShortId(random);
  }
  return id;
}

function drawShortId(random: () => number): string {
  // Generate random 24-bit number and base64 encode to 4 chars
  const num = Math.floor(random() * 0xFFFFFF);
  const bytes = new Uint8Array([num >> 16, (num >> 8) & 0xFF, num & 0xFF]);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '')
    .substring(0, 4);
}

/**
 * Validate spawn options for the new positional-arg interface.
 *
 * Rules:
 * - issueNumber, task, shell, worktree are mutually exclusive
 * - --protocol is required when issueNumber is present (unless --resume or --soft)
 * - --protocol alone (no issueNumber) is valid as a protocol-only run
 * - TICK protocol removed (spec 653)
 */
function validateSpawnOptions(options: SpawnOptions): void {
  // Count primary input modes
  const inputModes = [
    options.issueNumber,
    options.task,
    options.shell,
    options.worktree,
  ].filter(Boolean);

  // --protocol alone (no other input) is a valid mode
  const protocolAlone = options.protocol && inputModes.length === 0;

  if (inputModes.length === 0 && !protocolAlone) {
    fatal(
      'Must specify an issue number or one of: --task, --protocol, --shell, --worktree\n\n' +
      'Usage:\n' +
      '  afx spawn 315 --protocol spir      # Feature with SPIR protocol\n' +
      '  afx spawn 315 --protocol bugfix    # Bug fix\n' +
      '  afx spawn --task "fix the bug"     # Ad-hoc task\n' +
      '  afx spawn --protocol maintain      # Protocol-only run\n' +
      '  afx spawn --shell                  # Bare session\n\n' +
      'Run "afx spawn --help" for more options.'
    );
  }

  if (inputModes.length > 1) {
    fatal('Issue number, --task, --shell, and --worktree are mutually exclusive');
  }

  // --protocol is required for issue-based spawns (unless --resume or --soft)
  if (options.issueNumber && !options.protocol && !options.resume && !options.soft) {
    fatal(
      '--protocol is required when spawning with an issue number.\n\n' +
      'Usage:\n' +
      '  afx spawn 315 --protocol spir      # Feature\n' +
      '  afx spawn 315 --protocol bugfix    # Bug fix\n' +
      '  afx spawn 315 --resume             # Resume (reads protocol from worktree)\n' +
      '  afx spawn 315 --soft               # Soft mode (defaults to SPIR)'
    );
  }

  if (options.files && !options.task) {
    fatal('--files requires --task');
  }

  if (options.noComment && !options.issueNumber) {
    fatal('--no-comment requires an issue number');
  }

  if (options.force && !options.issueNumber && !options.task && !options.protocol) {
    fatal('--force requires an issue number, --task, or --protocol');
  }

  // --protocol cannot be used with --shell or --worktree
  if (options.protocol && (options.shell || options.worktree)) {
    fatal('--protocol cannot be used with --shell or --worktree');
  }

  // --amends is no longer supported (TICK protocol removed, spec 653)
  if (options.amends) {
    fatal('--amends is no longer supported. The TICK protocol has been removed.');
  }

  // --strict and --soft are mutually exclusive
  if (options.strict && options.soft) {
    fatal('--strict and --soft are mutually exclusive');
  }

  // --branch mutual exclusions (Spec 609)
  if (options.branch) {
    if (options.resume) {
      fatal('--branch and --resume are mutually exclusive');
    }
    if (options.shell || options.worktree || options.task) {
      fatal('--branch requires an issue number and protocol (cannot be used with --shell, --worktree, or --task)');
    }
    if (!options.issueNumber) {
      fatal('--branch requires an issue number');
    }
    if (!options.protocol) {
      fatal('--branch requires --protocol (protocol cannot be auto-detected for existing branches)');
    }
  }

  // --remote requires --branch
  if (options.remote && !options.branch) {
    fatal('--remote requires --branch (specifies which remote to fetch the branch from)');
  }
}

/**
 * Determine the spawn mode from options.
 * Protocol drives the mode for issue-based spawns.
 */
function getSpawnMode(options: SpawnOptions): BuilderType {
  if (options.task) return 'task';
  if (options.shell) return 'shell';
  if (options.worktree) return 'worktree';

  if (options.issueNumber) {
    // Protocol drives the mode for issue-based spawns. Each issue-driven
    // protocol has its own mode value and its own dispatch entry — they share
    // an implementation through `spawnIssueDrivenBuilder`, not through the
    // dispatcher.
    if (options.protocol === 'bugfix') return 'bugfix';
    if (options.protocol === 'pir') return 'pir';
    return 'spec';
  }

  // --protocol alone (no issue number) is protocol mode
  if (options.protocol) return 'protocol';
  throw new Error('No mode specified');
}

/**
 * Resolve the protocol for issue-based spawns.
 * For --soft without --protocol, defaults to SPIR when a spec file exists.
 * For --resume without --protocol, infers from existing worktree directory.
 */
async function resolveIssueProtocol(
  options: SpawnOptions,
  config: Config,
): Promise<string> {
  // Explicit --protocol always wins
  if (options.protocol) {
    validateProtocol(config, options.protocol);
    return options.protocol.toLowerCase();
  }

  // --resume without --protocol: infer from existing worktree. Ahead of the
  // --soft guess below: a resume continues the worktree's protocol (#782).
  if (options.resume && options.issueNumber) {
    const inferred = inferProtocolFromWorktree(config, options.issueNumber);
    if (inferred) return inferred;
    fatal(
      `Cannot infer protocol for issue #${options.issueNumber}.\n` +
      'No matching worktree found in .builders/. Specify --protocol explicitly.'
    );
  }

  // --soft without --protocol: SPIR if spec file exists, bugfix otherwise
  if (options.soft && options.issueNumber) {
    const specFile = await findSpecFile(config.codevDir, String(options.issueNumber));
    return specFile ? 'spir' : 'bugfix';
  }

  fatal('--protocol is required');
  throw new Error('unreachable');
}

/**
 * Infer protocol from an existing worktree directory name.
 * Worktree naming: <protocol>-<id>-<slug> or bugfix-<id>-<slug>
 * Handles legacy zero-padded IDs: worktree `spir-0076-feature` matches issueNumber=76.
 */
function inferProtocolFromWorktree(config: Config, issueNumber: number | string): string | null {
  if (!existsSync(config.buildersDir)) return null;
  return inferProtocolFromDirs(readdirSync(config.buildersDir), issueNumber);
}

/**
 * The protocol prefix of the worktree directory spawned for `issueNumber`, or
 * null. Matches spir-315-feature-name, bugfix-315-slug, spir-0076-feature,
 * and tracker keys: pir-ENG-123, bugfix-ENG-123-slug (#1740). The id is the
 * whole segment after the protocol, so a key's own dash isn't split.
 */
export function inferProtocolFromDirs(dirs: string[], issueNumber: number | string): string | null {
  const strippedId = stripLeadingZeros(String(issueNumber));
  for (const d of dirs) {
    const m = d.match(WORKTREE_ISSUE_SEGMENT);
    if (m && issueDirName(stripLeadingZeros(m[2]), strippedId) === issueDirName(strippedId, strippedId)) {
      return m[1];
    }
  }
  return null;
}

const WORKTREE_ISSUE_SEGMENT = new RegExp(`^([a-z]+)-(\\d+|${ISSUE_KEY_SOURCE})(?:-|$)`, 'i');

// =============================================================================
// Launch choice (Spec 2178)
// =============================================================================

/**
 * What a spawn's command line names for its builder to run (R2): a profile or one-off, or the
 * global `--builder-cmd` (the default's place taken by another command, recorded as `default`).
 */
type NamedBuilderLaunch = { chosen: ChosenLaunch } | { builderCmd: string };

/**
 * What a handler starts its builder on: a fresh spawn's launch, resolved before anything was
 * created; or what a resume names (undefined when it names none), resolved once its worktree is known.
 */
type RequestedLaunch = { fresh: BuilderLaunch } | { resume: NamedBuilderLaunch | undefined };

/**
 * The launch `options` name, or undefined when they name none. Exits, naming the flags, on a
 * combination that cannot be honoured: a choosing flag with `--shell` (it has no worktree to record
 * the choice in), `--builder-cmd` with `--profile` or `--cmd`, and whatever `launchRequestOf` refuses.
 */
function namedBuilderLaunch(options: SpawnOptions): NamedBuilderLaunch | undefined {
  const choosing = options.profile !== undefined || options.cmd !== undefined
    || options.harness !== undefined || options.approved === true;
  if (options.shell && choosing) {
    fatal(`--profile, --cmd, --harness and ${PERSON_APPROVAL_FLAG} choose what a builder's worktree records; --shell has no worktree to record it in.`);
  }
  if (options.builderCmd !== undefined && (options.profile !== undefined || options.cmd !== undefined)) {
    fatal('--builder-cmd cannot be given with --profile or --cmd: choose one.');
  }
  let request: ReturnType<typeof launchRequestOf>;
  try {
    request = launchRequestOf(options);
  } catch (err) {
    fatal((err as Error).message);
  }
  if (request) return { chosen: chosenLaunchOf(request, 'launch')! };
  if (options.builderCmd !== undefined && !options.shell) return { builderCmd: options.builderCmd };
  return undefined;
}

/**
 * Resolve the launch a spawn names, or a fresh spawn's default, before anything is created (R3,
 * R4): a profile or one-off that cannot start exits with R4's message, naming what is missing; it
 * never falls back to the default. The program is looked up on this CLI's `PATH`, or, given as a
 * relative path, from `runFrom` (R4h): a resumed builder's worktree, or the workspace for a fresh
 * one, whose worktree does not exist yet. A retired default harness throws, as the default always
 * has (#1338).
 */
function resolveBuilderLaunch(workspaceRoot: string, named: NamedBuilderLaunch | undefined, runFrom: string): BuilderLaunch {
  const config = loadConfig(workspaceRoot);
  if (named && 'builderCmd' in named) {
    const record = defaultLaunchRecord('builder', config, named.builderCmd);
    return builderLaunchOf(record, providerForRecord(record, config.harness));
  }
  const chosen: ChosenLaunch = named?.chosen ?? { choice: { kind: 'default' }, approved: false };
  const resolution = resolveLaunchChoice('builder', chosen.choice, config, {
    approved: chosen.approved,
    configFiles: configLayerFiles(workspaceRoot),
    runFrom,
  });
  if (!resolution.ok) fatal(resolution.message);
  return builderLaunchOf(resolution.record, resolution.provider);
}

/** How a resumed builder chooses its launch again, for a refusal to name. */
function rechooseBuilderWords(options: SpawnOptions): string {
  return `choose again: \`afx spawn ${options.issueNumber ?? '<id>'} --resume --profile <name>\``;
}

/**
 * The launch builder `builderId` in `worktreePath` runs at this spawn (R5, R6), and whether its
 * conversation starts fresh. A fresh spawn runs what was resolved before dispatch. A resume runs the
 * worktree's record, never current config:
 * - a launch named on the command line is checked (R3, R4) and replaces the record (R5); on another
 *   harness than the builder ran, the conversation cannot follow, so the resume starts a fresh one
 *   and says so;
 * - no record (an older worktree, R6): the workspace default, said in one line, then recorded;
 * - a record that cannot be read refuses, naming the file and how to choose again;
 * - a record whose harness config no longer defines refuses (a retired one throws, as at spawn), as
 *   does a profile or one-off that cannot start here (R4: its program is gone).
 * A resume's harness is checked for sign-in here; a fresh spawn's was before dispatch.
 */
async function builderLaunchFor(
  worktreePath: string,
  builderId: string,
  options: SpawnOptions,
  workspaceRoot: string,
  requested: RequestedLaunch,
): Promise<{ launch: BuilderLaunch; freshConversation: boolean }> {
  if ('fresh' in requested) {
    logger.kv('Launch', describeLaunch(requested.fresh.record));
    return { launch: requested.fresh, freshConversation: false };
  }
  const read = readBuilderLaunchRecord(worktreePath);
  const config = loadConfig(workspaceRoot);
  const who = `Builder ${builderId}`;

  if (requested.resume) {
    const named = resolveBuilderLaunch(workspaceRoot, requested.resume, worktreePath);
    await refuseIfBuilderSignedOut(workspaceRoot, named.record);
    logger.kv('Launch', describeLaunch(named.record));
    const after = runsOnHarness(named.record);
    if ('unreadable' in read) {
      logger.info(`${who}'s earlier launch record could not be read (${read.unreadable}), so it starts a fresh conversation on harness ${after}.`);
      return { launch: named, freshConversation: true };
    }
    // An older worktree ran the default.
    const before = runsOnHarness('record' in read ? read.record : defaultLaunchRecord('builder', config));
    if (before === after) return { launch: named, freshConversation: false };
    logger.info(`${who} moves from harness ${before} to ${after}: a conversation cannot move between harnesses, so it starts a fresh one.`);
    return { launch: named, freshConversation: true };
  }

  if ('unreadable' in read) {
    fatal(`${who}'s launch record cannot be read (${read.unreadable}). It is not resumed on the default in its place; ${rechooseBuilderWords(options)}.`);
  }
  let launch: BuilderLaunch;
  if ('missing' in read) {
    const record = defaultLaunchRecord('builder', config);
    launch = builderLaunchOf(record, providerForRecord(record, config.harness));
    logger.info(
      `${who} had no launch record (${BUILDER_LAUNCH_FILE}; it was spawned before profiles, or on another machine): ` +
      `it resumes on the workspace default, ${describeLaunch(record)}, and keeps it from now on.`,
    );
  } else {
    let provider: HarnessProvider;
    try {
      provider = recordedProvider(read.record, config.harness, who, rechooseBuilderWords(options));
    } catch (err) {
      fatal((err as Error).message);
    }
    const refusal = recordedLaunchRefusal('builder', read.record, provider, who, rechooseBuilderWords(options), { runFrom: worktreePath });
    if (refusal !== null) fatal(refusal);
    launch = builderLaunchOf(read.record, provider);
  }
  logger.kv('Launch', describeLaunch(launch.record));
  await refuseIfBuilderSignedOut(workspaceRoot, launch.record);
  return { launch, freshConversation: false };
}

// =============================================================================
// Mode-specific spawn implementations
// =============================================================================

/**
 * Spawn builder for a spec (SPIR, ASPIR, AIR, and other non-bugfix protocols)
 */
async function spawnSpec(options: SpawnOptions, config: Config, requested: RequestedLaunch): Promise<void> {
  const issueNumber = options.issueNumber!;
  const projectId = String(issueNumber);
  const strippedId = stripLeadingZeros(projectId);
  const protocol = await resolveIssueProtocol(options, config);
  const forgeConfig = loadForgeConfig(config.workspaceRoot);

  // Load protocol definition early — needed for input.required check
  const protocolDef = loadProtocol(config, protocol);

  const specLookupId = projectId;

  // Resolve spec file (supports legacy zero-padded IDs)
  const specFile = await findSpecFile(config.codevDir, specLookupId);

  // Try artifact resolver as fallback when no local spec file exists.
  // CLI backend users may store specs externally.
  let resolverSpecName: string | null = null;
  if (!specFile) {
    try {
      const resolver = getResolver(config.workspaceRoot);
      resolverSpecName = resolver.findSpecBaseName(specLookupId, '');
    } catch {
      // Resolver unavailable — fall through to normal error handling
    }
  }

  // When no spec file exists (and resolver didn't find one), check if the protocol allows spawning without one.
  if (!specFile && !resolverSpecName) {
    if (protocolDef?.input?.required === false) {
      // Protocol allows no-spec spawn — will derive naming from GitHub issue title
      logger.info('No spec file found. Protocol allows spawning without one (Specify phase will create it).');
    } else {
      fatal(`Spec not found for issue #${issueNumber}. Expected spec ID: ${specLookupId}`);
    }
  }

  const builderId = buildAgentName('spec', projectId, protocol);

  // Spec 653: worktree path uses project ID only — no title suffix.
  // This decouples the worktree from the issue title so renames don't break --resume.
  let worktreeName: string;
  let branchName: string;
  if (options.branch) {
    branchName = options.branch;
    worktreeName = `${protocol}-${strippedId}`;
  } else if (options.resume) {
    // Migration: try ID-only path first, fall back to old title-based path
    const idOnlyName = `${protocol}-${strippedId}`;
    const idOnlyPath = resolve(config.buildersDir, idOnlyName);
    if (existsSync(idOnlyPath)) {
      worktreeName = idOnlyName;
    } else {
      // Search for the ID-only name in another case (a tracker key spawned
      // before canonicalization), then the old-format <protocol>-<id>-<title-slug>.
      const prefix = `${protocol}-${strippedId}-`;
      try {
        const entries = readdirSync(config.buildersDir, { withFileTypes: true }).filter(e => e.isDirectory());
        const sameId = entries.find(e => issueDirName(e.name, strippedId) === issueDirName(idOnlyName, strippedId));
        const withSlug = entries.find(e => issueDirName(e.name, strippedId).startsWith(issueDirName(prefix, strippedId)));
        worktreeName = (sameId ?? withSlug)?.name ?? idOnlyName;
      } catch {
        worktreeName = idOnlyName;
      }
    }
    branchName = `builder/${worktreeName}`;
  } else {
    worktreeName = `${protocol}-${strippedId}`;
    branchName = `builder/${worktreeName}`;
  }
  const worktreePath = resolve(config.buildersDir, worktreeName);

  logger.header(`${options.resume ? 'Resuming' : 'Spawning'} Builder ${builderId} (${protocol})`);
  logger.kv('Issue', `#${issueNumber}`);
  logger.kv('Spec', specFile ?? '(will be created by Specify phase)');
  if (options.branch) logger.kv('Existing Branch', branchName);
  else logger.kv('Branch', branchName);
  logger.kv('Worktree', worktreePath);

  if (options.resume) {
    validateResumeWorktree(worktreePath);
    warnIfResumingImportedBuilder(config.workspaceRoot, builderId);
  }
  const { launch, freshConversation } = await builderLaunchFor(worktreePath, builderId, options, config.workspaceRoot, requested);
  const resume = freshConversation ? undefined : discoverResumeSession(worktreePath, options.resume, launch.provider);
  const writesPrompt = writesBuilderPrompt(options, worktreePath, resume);

  // Fetch forge issue context — only for a spawn that writes the prompt: a
  // resume launches from its saved prompt and needs nothing from the forge (#2101).
  // When no spec file exists, this is fatal (we need a project name, and a
  // resume with no saved prompt needs the issue to rebuild it).
  // When spec file exists, this is non-fatal (spec filename is the fallback).
  let forgeIssue: Awaited<ReturnType<typeof fetchIssueNonFatal>> = null;
  if (writesPrompt) {
    if (!specFile && !resolverSpecName) {
      forgeIssue = await fetchGitHubIssue(issueNumber, {
        cwd: config.workspaceRoot, forgeConfig, neededFor: options.resume ? PROMPT_REBUILD_NEED : undefined,
      });
    } else {
      forgeIssue = await fetchIssueNonFatal(issueNumber, { forgeConfig });
    }
  }

  // Derive specName for naming.
  // Priority: GitHub issue title > porch project (resume) > resolver spec name > spec filename
  const resumedName = options.resume ? porchProjectName(worktreePath, projectId) : null;
  let specName: string;
  if (forgeIssue) {
    specName = `${strippedId}-${slugify(forgeIssue.title)}`;
  } else if (resumedName) {
    specName = `${strippedId}-${resumedName}`;
  } else if (resolverSpecName) {
    specName = resolverSpecName;
  } else if (specFile) {
    specName = basename(specFile, '.md');
  } else {
    // Only a resume gets here: every fresh spawn without a spec fetched the issue.
    specName = worktreeName;
  }

  // For file references (template context, plan lookup), use the actual spec filename
  // when it exists. specName drives naming (worktree/branch/porch) but actual files
  // on disk may have a different name (e.g., "444-spawn-improvements" vs "444-af-spawn-should-not").
  const actualSpecName = specFile ? basename(specFile, '.md') : specName;

  // Check for corresponding plan file
  const planFile = resolve(config.codevDir, 'plans', `${actualSpecName}.md`);
  const hasPlan = existsSync(planFile);

  await ensureDirectories(config);
  await checkDependencies();

  // A resumed worktree was validated above, before the session lookup.
  if (options.branch) {
    await createWorktreeFromBranch(config, branchName, worktreePath, { remote: options.remote });
  } else if (!options.resume) {
    await createWorktree(config, branchName, worktreePath);
  }

  const mode = resolveMode(options, protocolDef);

  logger.kv('Protocol', protocol.toUpperCase());
  logger.kv('Mode', mode.toUpperCase());

  // Pre-initialize porch so the builder doesn't need to figure out project ID
  if (!options.resume) {
    const porchName = specName.replace(/^[0-9]+-/, '');
    await initPorchInWorktree(worktreePath, protocol, projectId, porchName);
  }

  if (forgeIssue) {
    logger.kv('Issue', `#${issueNumber}: ${forgeIssue.title}`);
  }

  const specRelPath = `codev/specs/${actualSpecName}.md`;
  const planRelPath = `codev/plans/${actualSpecName}.md`;
  const templateContext: TemplateContext = {
    protocol_name: protocol.toUpperCase(), mode,
    mode_soft: mode === 'soft', mode_strict: mode === 'strict',
    project_id: projectId,
    input_description: `the feature specified in ${specRelPath}`,
    spec: { path: specRelPath, name: actualSpecName },
    spec_missing: !specFile,
  };
  if (hasPlan) templateContext.plan = { path: planRelPath, name: actualSpecName };
  if (forgeIssue) {
    templateContext.issue = {
      number: issueNumber,
      title: forgeIssue.title,
      body: forgeIssue.body || '(No description provided)',
    };
  }
  if (options.branch) {
    templateContext.existing_branch = options.branch;
  }

  const branchNotice = options.branch
    ? `\n## Existing Branch\nYou are continuing work on existing branch \`${options.branch}\`. This branch may have commits from another contributor. Review the existing commits before making changes.\n`
    : '';
  const builderPrompt = writesPrompt
    ? `You are a Builder. Read codev/roles/builder.md for your full role definition.\n${branchNotice}\n${buildPromptFromTemplate(config, protocol, templateContext)}`
    : null;
  const resumeNotice = options.resume && !resume ? buildResumeNotice(projectId) : undefined;

  const role = options.noRole ? null : loadRolePrompt(config, 'builder');
  writeBuilderLaunchRecord(worktreePath, launch.record);
  const { terminalId } = await startBuilderSession(
    config, builderId, worktreePath, launch.scriptCommand,
    builderPrompt, role?.content ?? null, role?.source ?? null,
    resume, resumeNotice, launch,
  );

  upsertBuilder({
    id: builderId, name: specName, status: 'implementing', phase: 'init',
    worktree: worktreePath, branch: branchName, type: 'spec', issueNumber, terminalId,
    spawnedByArchitect: SPAWNING_ARCHITECT_NAME,
  });

  logSpawnSuccess(`Builder ${builderId}`, terminalId, mode);
}

/**
 * The reply channel, stated in the task-lane spawn prompt (#1574).
 *
 * Exported so a test pins the literal a task builder is actually given, rather than
 * a paraphrase that could drift away from it.
 */
export const TASK_REPLY_CHANNEL =
  'To reply to the architect, run `afx send architect "..."` — typing a reply as ordinary ' +
  'assistant text in your own terminal reaches nobody.';

/**
 * Spawn builder for an ad-hoc task
 */
async function spawnTask(options: SpawnOptions, config: Config, requested: RequestedLaunch): Promise<void> {
  const taskText = options.task!;
  const shortId = generateShortId();
  const builderId = buildAgentName('task', shortId);
  const worktreeName = `task-${shortId}`;
  const branchName = `builder/${worktreeName}`;
  const worktreePath = resolve(config.buildersDir, worktreeName);

  logger.header(`${options.resume ? 'Resuming' : 'Spawning'} Builder ${builderId} (task)`);
  logger.kv('Task', taskText.substring(0, 60) + (taskText.length > 60 ? '...' : ''));
  logger.kv('Branch', branchName);
  logger.kv('Worktree', worktreePath);

  if (options.files && options.files.length > 0) {
    logger.kv('Files', options.files.join(', '));
  }

  await ensureDirectories(config);
  await checkDependencies();

  if (options.resume) {
    validateResumeWorktree(worktreePath);
  } else {
    await createWorktree(config, branchName, worktreePath);
  }
  const { launch } = await builderLaunchFor(worktreePath, builderId, options, config.workspaceRoot, requested);

  let taskDescription = taskText;
  if (options.files && options.files.length > 0) {
    taskDescription += `\n\nRelevant files to consider:\n${options.files.map(f => `- ${f}`).join('\n')}`;
  }

  const hasExplicitProtocol = !!options.protocol;
  const resumeNotice = options.resume ? `\n${buildResumeNotice(builderId)}\n` : '';
  let builderPrompt: string;

  if (hasExplicitProtocol) {
    validateProtocol(config, options.protocol!);
    const protocol = options.protocol!.toLowerCase();
    const protocolDef = loadProtocol(config, protocol);
    const mode = resolveMode(options, protocolDef);
    const templateContext: TemplateContext = {
      protocol_name: protocol.toUpperCase(), mode,
      mode_soft: mode === 'soft', mode_strict: mode === 'strict',
      project_id: builderId, input_description: 'an ad-hoc task', task_text: taskDescription,
    };
    const prompt = buildPromptFromTemplate(config, protocol, templateContext);
    builderPrompt = `You are a Builder. Read codev/roles/builder.md for your full role definition.\n${resumeNotice}\n${prompt}`;
    if (!options.resume) {
      await initPorchInWorktree(worktreePath, protocol, builderId, worktreeName);
    }
  } else {
    // #1574: the task lane gets no porch phase prompts, so nothing else ever tells
    // it how to reach the architect. A builder that types a reply as assistant text
    // into its own terminal is talking to nobody, with no feedback (the real defect
    // behind #1530). State the reply channel once, here.
    builderPrompt = `You are a Builder. Read codev/roles/builder.md for your full role definition.\n${resumeNotice}\n${TASK_REPLY_CHANNEL}\n\n# Task\n\n${taskDescription}`;
  }

  const role = options.noRole ? null : loadRolePrompt(config, 'builder');
  writeBuilderLaunchRecord(worktreePath, launch.record);
  const { terminalId } = await startBuilderSession(
    config, builderId, worktreePath, launch.scriptCommand,
    builderPrompt, role?.content ?? null, role?.source ?? null,
    undefined, undefined, launch,
  );

  upsertBuilder({
    id: builderId,
    name: `Task: ${taskText.substring(0, 30)}${taskText.length > 30 ? '...' : ''}`,
    status: 'implementing', phase: 'init',
    worktree: worktreePath, branch: branchName, type: 'task', taskText, terminalId,
    spawnedByArchitect: SPAWNING_ARCHITECT_NAME,
  });

  logSpawnSuccess(`Builder ${builderId}`, terminalId);
}

/**
 * Spawn builder to run a protocol (no issue number)
 */
async function spawnProtocol(options: SpawnOptions, config: Config, requested: RequestedLaunch): Promise<void> {
  const protocolName = options.protocol!;
  validateProtocol(config, protocolName);

  const shortId = generateShortId();
  const builderId = buildAgentName('protocol', shortId, protocolName);
  const worktreeName = `${protocolName}-${shortId}`;
  const branchName = `builder/${worktreeName}`;
  const worktreePath = resolve(config.buildersDir, worktreeName);

  logger.header(`${options.resume ? 'Resuming' : 'Spawning'} Builder ${builderId} (protocol)`);
  logger.kv('Protocol', protocolName);
  logger.kv('Branch', branchName);
  logger.kv('Worktree', worktreePath);

  await ensureDirectories(config);
  await checkDependencies();

  if (options.resume) {
    validateResumeWorktree(worktreePath);
  } else {
    await createWorktree(config, branchName, worktreePath);
  }
  const { launch } = await builderLaunchFor(worktreePath, builderId, options, config.workspaceRoot, requested);

  const protocolDef = loadProtocol(config, protocolName);
  const mode = resolveMode(options, protocolDef);
  logger.kv('Mode', mode.toUpperCase());

  const templateContext: TemplateContext = {
    protocol_name: protocolName.toUpperCase(), mode,
    mode_soft: mode === 'soft', mode_strict: mode === 'strict',
    project_id: builderId,
    input_description: `running the ${protocolName.toUpperCase()} protocol`,
  };
  const promptContent = buildPromptFromTemplate(config, protocolName, templateContext);
  const resumeNotice = options.resume ? `\n${buildResumeNotice(builderId)}\n` : '';
  const prompt = resumeNotice ? `${resumeNotice}\n${promptContent}` : promptContent;

  const role = options.noRole ? null : loadProtocolRole(config, protocolName);
  writeBuilderLaunchRecord(worktreePath, launch.record);
  const { terminalId } = await startBuilderSession(
    config, builderId, worktreePath, launch.scriptCommand,
    prompt, role?.content ?? null, role?.source ?? null,
    undefined, undefined, launch,
  );

  upsertBuilder({
    id: builderId, name: `Protocol: ${protocolName}`,
    status: 'implementing', phase: 'init',
    worktree: worktreePath, branch: branchName, type: 'protocol', protocolName, terminalId,
    spawnedByArchitect: SPAWNING_ARCHITECT_NAME,
  });

  logSpawnSuccess(`Builder ${builderId}`, terminalId);
}

/**
 * Spawn a bare shell session (no worktree, no prompt)
 */
async function spawnShell(options: SpawnOptions, config: Config): Promise<void> {
  const shortId = generateShortId();
  const shellId = `shell-${shortId}`;

  logger.header(`Spawning Shell ${shellId}`);

  await ensureDirectories(config);
  await checkDependencies();

  const commands = getResolvedCommands();
  const { terminalId } = await startShellSession(config, shortId, commands.builder);

  upsertBuilder({
    id: shellId, name: 'Shell session',
    status: 'implementing', phase: 'interactive',
    worktree: '', branch: '', type: 'shell', terminalId,
    spawnedByArchitect: SPAWNING_ARCHITECT_NAME,
  });

  logSpawnSuccess(`Shell ${shellId}`, terminalId);
}

/**
 * Spawn a worktree session (has worktree/branch, but no initial prompt)
 */
async function spawnWorktree(options: SpawnOptions, config: Config, requested: RequestedLaunch): Promise<void> {
  const shortId = generateShortId();
  const builderId = `worktree-${shortId}`;
  const branchName = `builder/worktree-${shortId}`;
  const worktreePath = resolve(config.buildersDir, builderId);

  logger.header(`${options.resume ? 'Resuming' : 'Spawning'} Worktree ${builderId}`);
  logger.kv('Branch', branchName);
  logger.kv('Worktree', worktreePath);

  await ensureDirectories(config);
  await checkDependencies();

  if (options.resume) {
    validateResumeWorktree(worktreePath);
  } else {
    await createWorktree(config, branchName, worktreePath);
  }
  const { launch } = await builderLaunchFor(worktreePath, builderId, options, config.workspaceRoot, requested);

  const role = options.noRole ? null : loadRolePrompt(config, 'builder');

  logger.info('Creating terminal session...');
  writeBuilderLaunchRecord(worktreePath, launch.record);
  // Spec 2410 (R4.5): what Codex takes, learned before the script is written.
  await readyReporterProbe(launch.provider, builderProgram(launch.scriptCommand, launch));
  const scriptContent = buildWorktreeLaunchScript(worktreePath, launch.scriptCommand, role, config.workspaceRoot, launch);
  const scriptPath = resolve(worktreePath, '.builder-start.sh');
  writeFileSync(scriptPath, scriptContent, { mode: 0o755 });

  logger.info('Creating PTY terminal session for worktree...');
  const scriptLaunch = builderScriptLaunch(scriptPath, config.workspaceRoot);
  const { terminalId: worktreeTerminalId } = await createPtySession(
    config,
    scriptLaunch.command,
    scriptLaunch.args,
    worktreePath,
    { workspacePath: config.workspaceRoot, type: 'builder', roleId: builderId },
  );
  logger.info(`Worktree terminal session created: ${worktreeTerminalId}`);

  upsertBuilder({
    id: builderId, name: 'Worktree session',
    status: 'implementing', phase: 'interactive',
    worktree: worktreePath, branch: branchName, type: 'worktree',
    terminalId: worktreeTerminalId,
    spawnedByArchitect: SPAWNING_ARCHITECT_NAME,
  });

  logSpawnSuccess(`Worktree ${builderId}`, worktreeTerminalId);
}

/**
 * Spawn builder for an issue-driven protocol (BUGFIX, PIR, …).
 *
 * Implements the shared spawn pattern: fetch the issue from the forge, derive the
 * builder ID / worktree / branch from `prefix`, run pre-spawn hooks, create
 * or resume the worktree, initialize porch, render the builder prompt from
 * the protocol's template, and start the PTY session.
 *
 * Each calling protocol owns a one-line wrapper (`spawnBugfix`, `spawnPir`)
 * that passes its prefix. The dispatcher (`getSpawnMode` + `handlers`) routes
 * each protocol to its dedicated wrapper — there is no shared dispatch entry.
 */
async function spawnIssueDrivenBuilder(
  options: SpawnOptions,
  config: Config,
  prefix: 'bugfix' | 'pir',
  requested: RequestedLaunch,
): Promise<void> {
  const protocolLabel = prefix === 'pir' ? 'PIR' : 'Bugfix';
  const issueNumber = options.issueNumber!;
  const protocol = await resolveIssueProtocol(options, config);
  const forgeConfig = loadForgeConfig(config.workspaceRoot);

  logger.header(`${options.resume ? 'Resuming' : 'Spawning'} ${protocolLabel} Builder for Issue #${issueNumber}`);

  const builderId = buildAgentName(prefix, String(issueNumber));

  // When resuming, find the existing worktree by issue number pattern
  // instead of recomputing from the current title (which may have changed).
  let worktreeName: string;
  // Spec 653: worktree path uses project ID only — no title suffix.
  let branchName: string;
  if (options.branch) {
    branchName = options.branch;
    worktreeName = `${prefix}-${issueNumber}`;
  } else if (options.resume) {
    // Migration: try ID-only path first, fall back to old title-based path
    const idOnlyName = `${prefix}-${issueNumber}`;
    const idOnlyPath = resolve(config.buildersDir, idOnlyName);
    if (existsSync(idOnlyPath)) {
      worktreeName = idOnlyName;
    } else {
      const existing = findExistingIssueWorktree(config.buildersDir, prefix, issueNumber);
      if (existing) {
        worktreeName = existing;
      } else {
        worktreeName = idOnlyName;
      }
    }
    branchName = `builder/${worktreeName}`;
  } else {
    worktreeName = `${prefix}-${issueNumber}`;
    branchName = `builder/${worktreeName}`;
  }

  const worktreePath = resolve(config.buildersDir, worktreeName);

  // Porch project ID:
  //   - PIR uses the bare issue number (matches SPIR's convention, so
  //     artifacts land at codev/{plans,reviews}/<N>-<slug>.md).
  //   - BUGFIX uses <prefix>-<N> (historical, kept untouched).
  //
  // Distinct from the worktree dir (.builders/<prefix>-<N>/), the branch
  // (builder/<prefix>-<N>), and the Tower agent name (builder-<prefix>-<N>).
  // All four are namespaced differently — porch state ID lines up with
  // artifacts; the other three encode protocol for collision-free worktree
  // / branch / agent management.
  const porchProjectId = prefix === 'pir' ? String(issueNumber) : `${prefix}-${issueNumber}`;

  if (options.resume) {
    validateResumeWorktree(worktreePath);
    warnIfResumingImportedBuilder(config.workspaceRoot, builderId);
  }
  const { launch, freshConversation } = await builderLaunchFor(worktreePath, builderId, options, config.workspaceRoot, requested);
  const resume = freshConversation ? undefined : discoverResumeSession(worktreePath, options.resume, launch.provider);
  const writesPrompt = writesBuilderPrompt(options, worktreePath, resume);

  // Fetch issue from GitHub — only for a spawn that writes the prompt: a resume
  // launches from its saved prompt and needs nothing from the forge (#2101).
  // Every fresh spawn fetches, so the fresh-spawn steps below assert `issue!`.
  let issue: ForgeIssue | null = null;
  if (writesPrompt) {
    logger.info(`Fetching issue ${issueRef(issueNumber)}...`);
    issue = await fetchGitHubIssue(issueNumber, {
      cwd: config.workspaceRoot, forgeConfig, neededFor: options.resume ? PROMPT_REBUILD_NEED : undefined,
    });
  }
  const title = issue?.title ?? porchProjectName(worktreePath, porchProjectId);

  const protocolDef = loadProtocol(config, protocol);
  const mode = resolveMode(options, protocolDef);

  if (title) logger.kv('Title', title);
  if (options.branch) logger.kv('Existing Branch', branchName);
  else logger.kv('Branch', branchName);
  logger.kv('Worktree', worktreePath);
  logger.kv('Protocol', protocol.toUpperCase());
  logger.kv('Mode', mode.toUpperCase());

  // Execute pre-spawn hooks (skip in resume and branch modes)
  if (!options.resume && !options.branch) {
    if (protocolDef?.hooks?.['pre-spawn']) {
      await executePreSpawnHooks(protocolDef, {
        issueNumber,
        issue: issue!,
        worktreePath,
        force: options.force,
        noComment: options.noComment,
        forgeConfig,
      });
    } else {
      // Fallback: hardcoded behavior for backwards compatibility
      await checkBugfixCollisions(issueNumber, worktreePath, issue!, !!options.force, forgeConfig);
      if (!options.noComment) {
        logger.info('Commenting on issue...');
        try {
          await executeForgeCommand('issue-comment', {
            CODEV_ISSUE_ID: String(issueNumber),
            CODEV_COMMENT_BODY: 'On it! Working on a fix now.',
          }, { forgeConfig, raw: true });
        } catch {
          logger.warn('Warning: Failed to comment on issue (continuing anyway)');
        }
      }
    }
  }

  await ensureDirectories(config);
  await checkDependencies();

  // A resumed worktree was validated above, before the session lookup.
  if (options.branch) {
    await createWorktreeFromBranch(config, branchName, worktreePath, { remote: options.remote });
    const slug = slugify(issue!.title);
    await initPorchInWorktree(worktreePath, protocol, porchProjectId, slug);
  } else if (!options.resume) {
    await createWorktree(config, branchName, worktreePath);
    const slug = slugify(issue!.title);
    await initPorchInWorktree(worktreePath, protocol, porchProjectId, slug);
  }

  const templateContext: TemplateContext = {
    protocol_name: protocol.toUpperCase(), mode,
    mode_soft: mode === 'soft', mode_strict: mode === 'strict',
    // The porch project ID — what `porch next/done/approve` expects.
    // NOT the builder agent name (which includes the `builder-` prefix).
    project_id: porchProjectId,
    input_description: `work for issue ${issueRef(issueNumber)}`,
  };
  if (options.branch) {
    templateContext.existing_branch = options.branch;
  }
  const branchNotice = options.branch
    ? `\n## Existing Branch\nYou are continuing work on existing branch \`${options.branch}\`. This branch may have commits from another contributor. Review the existing commits before making changes.\n`
    : '';
  let builderPrompt: string | null = null;
  if (writesPrompt) {
    templateContext.issue = { number: issueNumber, title: issue!.title, body: issue!.body || '(No description provided)' };
    builderPrompt = `You are a Builder. Read codev/roles/builder.md for your full role definition.\n${branchNotice}\n${buildPromptFromTemplate(config, protocol, templateContext)}`;
  }
  const resumeNotice = options.resume && !resume ? buildResumeNotice(builderId) : undefined;

  const role = options.noRole ? null : loadRolePrompt(config, 'builder');
  writeBuilderLaunchRecord(worktreePath, launch.record);
  const { terminalId } = await startBuilderSession(
    config, builderId, worktreePath, launch.scriptCommand,
    builderPrompt, role?.content ?? null, role?.source ?? null,
    resume, resumeNotice, launch,
  );

  upsertBuilder({
    id: builderId,
    name: `${protocolLabel} #${issueNumber}${title ? `: ${title.substring(0, 40)}${title.length > 40 ? '...' : ''}` : ''}`,
    status: 'implementing', phase: 'init',
    worktree: worktreePath, branch: branchName, type: prefix, issueNumber, terminalId,
    spawnedByArchitect: SPAWNING_ARCHITECT_NAME,
  });

  logSpawnSuccess(`${protocolLabel} builder for issue #${issueNumber}`, terminalId, mode);
}

/** Spawn a BUGFIX builder via the shared issue-driven helper. */
async function spawnBugfix(options: SpawnOptions, config: Config, requested: RequestedLaunch): Promise<void> {
  return spawnIssueDrivenBuilder(options, config, 'bugfix', requested);
}

/** Spawn a PIR builder via the shared issue-driven helper. */
async function spawnPir(options: SpawnOptions, config: Config, requested: RequestedLaunch): Promise<void> {
  return spawnIssueDrivenBuilder(options, config, 'pir', requested);
}

// =============================================================================
// Main entry point
// =============================================================================

/** One harness's check, as `checkHarness` runs it (a seam for tests). */
export type BuilderHarnessCheck = (name: CheckedHarness, opts: { root: string; env: NodeJS.ProcessEnv }) => Promise<HarnessCheck>;

/** Spec 2104 S3: where a person names the builders' harness, for the not-checked words. */
const BUILDER_HARNESS_SETTING = "`shell.builderHarness` in the workspace's .codev/config.json";

/**
 * Spec 2104 S3 (#2102): what the builder harness's sign-in means for `afx spawn`. `refuse` when
 * its check reports signed out (a builder started signed out stops at the harness's sign-in
 * screen), naming the sign-in command. `note` when the builder command names no harness Codev
 * knows: Tower cannot tell which sign-in it needs, so it spawns as before and says the sign-in was
 * not checked, naming the setting that tells Tower its harness. Null when it may spawn: signed
 * in, or a harness whose sign-in its check cannot read (OpenCode, a custom one such as agy, a
 * check that failed).
 *
 * Spec 2178 (R5): checked on the harness of `record`, what this builder runs: its profile's, its
 * worktree's record's, or by default the workspace's.
 */
export async function builderSignIn(
  workspaceRoot: string,
  check: BuilderHarnessCheck = checkHarness,
  record: LaunchRecord = defaultLaunchRecord('builder', loadConfig(workspaceRoot)),
): Promise<{ refuse: string } | { note: string } | null> {
  const name = record.harness;
  if (name === null) return { note: `Builder ${signInNotCheckedWords(programOf(record.command), BUILDER_HARNESS_SETTING)}.` };
  if (!(CHECKED_HARNESSES as readonly string[]).includes(name)) return null;
  let result: HarnessCheck;
  try {
    result = await check(name as CheckedHarness, { root: workspaceRoot, env: process.env });
  } catch (err) {
    logger.debug(`[spawn preflight] the ${name} sign-in check failed (${(err as Error).message}); spawning as before`);
    return null;
  }
  if (result.signedIn !== false) return null;
  const command = signInCommand(name);
  return {
    refuse: `The builder harness ${name} is signed out on this machine, so a builder would stop at its sign-in screen. `
      + `${command === null ? `Sign ${name} in` : `Run \`${command}\``}, then spawn again.`,
  };
}

/** Spec 2104 S3 on the harness of `record` (Spec 2178 R5): exit while it is signed out, else say what was not checked. */
async function refuseIfBuilderSignedOut(workspaceRoot: string, record: LaunchRecord): Promise<void> {
  const signIn = await builderSignIn(workspaceRoot, checkHarness, record);
  if (signIn && 'refuse' in signIn) fatal(signIn.refuse);
  if (signIn) logger.info(signIn.note);
}

/**
 * Spawn a new builder
 */
export async function spawn(options: SpawnOptions): Promise<void> {
  validateSpawnOptions(options);
  const named = namedBuilderLaunch(options);

  const config = getConfig();

  // Refuse to spawn if the main worktree has uncommitted changes to tracked files.
  // Builders work in git worktrees branched from HEAD — uncommitted modifications
  // (specs, plans, codev updates) won't be visible to the builder.
  //
  // Skip this check entirely for:
  //   - --force: explicit override
  //   - --resume: worktree already exists with its own branch
  //   - --task: ephemeral tasks don't depend on committed specs/plans
  if (!options.force && !options.resume && !options.task && !options.branch) {
    if (await hasUncommittedTrackedChanges(config.workspaceRoot)) {
      fatal(
        'Uncommitted changes to tracked files detected in main worktree.\n\n' +
        '  Builders branch from HEAD, so uncommitted modifications (specs,\n' +
        '  plans, codev updates) will NOT be visible to the builder.\n\n' +
        '  Untracked files are ignored — only modifications and staged\n' +
        '  changes to tracked files trigger this check.\n\n' +
        '  Please commit or stash your changes first, then retry.\n' +
        '  Use --force to skip this check.'
      );
    }
  }

  // Prune stale worktrees before spawning to prevent "can't find session" errors
  try {
    await run('git worktree prune', { cwd: config.workspaceRoot });
  } catch {
    // Non-fatal - continue with spawn even if prune fails
  }

  // A resume without --protocol takes the protocol from the worktree. Resolve
  // it before dispatch, so a BUGFIX or PIR worktree resumes through its own
  // handler rather than spawnSpec's (#782: a PIR resume died "Spec not found").
  if (options.resume && options.issueNumber && !options.protocol) {
    options = { ...options, protocol: await resolveIssueProtocol(options, config) };
  }

  const mode = getSpawnMode(options);

  // Everything below runs BEFORE dispatch, for every mode: worktree modes create worktree, porch
  // and db state, so a refusal placed below dispatch would orphan a half-built worktree.
  // A resume creates nothing before its handler has found its worktree, so what it names, or its
  // worktree's record, is read and refused there.
  let launch: RequestedLaunch = { resume: named };
  if (mode === 'shell') {
    // `--shell` has no worktree, so nothing is chosen or recorded: it runs the default command via
    // `startShellSession` and persists a shell row, so a retired `gemini` shell.builder would launch
    // the retired CLI AND leave a shell row (Issue #1338). Only the retirement aborts here; the
    // retirement decision (including the custom-harness escape hatch) is `getBuilderHarness`'s.
    assertBuilderHarnessNotRetired(config.workspaceRoot);
    // Spec 2104 S3 (#2102): refuse when the builder harness reports signed out.
    await refuseIfBuilderSignedOut(
      config.workspaceRoot,
      defaultLaunchRecord('builder', loadConfig(config.workspaceRoot), options.builderCmd),
    );
  } else if (!options.resume) {
    // Spec 2178 (R3, R4): what this builder runs, resolved and refused before anything exists; a
    // retired default harness throws here (#1338). Then Spec 2104 S3 on that launch's own harness.
    const fresh = resolveBuilderLaunch(config.workspaceRoot, named, config.workspaceRoot);
    await refuseIfBuilderSignedOut(config.workspaceRoot, fresh.record);
    launch = { fresh };
  }

  const handlers: Record<BuilderType, () => Promise<void>> = {
    spec: () => spawnSpec(options, config, launch),
    bugfix: () => spawnBugfix(options, config, launch),
    pir: () => spawnPir(options, config, launch),
    task: () => spawnTask(options, config, launch),
    protocol: () => spawnProtocol(options, config, launch),
    shell: () => spawnShell(options, config),
    worktree: () => spawnWorktree(options, config, launch),
  };
  await handlers[mode]();
}
