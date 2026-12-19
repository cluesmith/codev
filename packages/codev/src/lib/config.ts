/**
 * Unified configuration loader for Codev.
 *
 * Loads and merges config from five layers (lowest → highest priority):
 *   1. Hardcoded defaults
 *   2. <cache>/config.json        (remote framework base config)
 *   3. ~/.codev/config.json       (global, per-user, across all projects)
 *   4. .codev/config.json         (project, committed, shared with the team)
 *   5. .codev/config.local.json   (project, per-engineer, gitignored)
 *
 * Settings of the machine itself (Tower's, the Machine Manager's) come from layers 1 and 3 only:
 * see `loadMachineConfig`.
 *
 * af-config.json is no longer supported — its presence triggers a hard error
 * directing the user to run `codev update` to migrate.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseAddress } from '@cluesmith/codev-sdk/address';
import type { AgentAddress } from '@cluesmith/codev-types';
import { getFrameworkCacheDir } from './skeleton.js';
import { defaultInteractiveShell } from './platform.js';
import { validateCustomHarnessConfig } from '../agent-farm/utils/harness.js';
import { mergeProfilesLayer, validateProfilesLayer } from '../agent-farm/utils/launch-profiles.js';
import { PEER_MIN_RETENTION_DAYS } from '../agent-farm/peer/store.js';
import { findRetiredSettings, retiredSettingsMessage } from './retired-names.js';
import {
  validateConsultModels,
  validateReasoningEffort,
  validatePricing,
  validateCodexPath,
  validateClaudeAuth,
  validateClaudeMaxTurns,
  validateClaudeMaxBudgetUsd,
  validateGeminiTimeoutMinutes,
  validateConsultationConfig,
  type CodexPricing,
  type ClaudeAuthMode,
} from './consult-lanes.js';
import { validateMaxIterationsConfig, type MaxIterationsConfig } from './review-rounds.js';
import type { ModelReasoningEffort } from '@openai/codex-sdk';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CodevConfig {
  shell?: {
    architect?: string | string[];
    architectHarness?: string;
    builder?: string | string[];
    builderHarness?: string;
    shell?: string | string[];
    /**
     * The Machine Manager's command (Spec 2041). Read from the machine config only
     * ({@link loadMachineConfig}); unset, it falls back to `architect`, then the default.
     */
    machineManager?: string | string[];
    /** The Machine Manager's harness: unset, `architectHarness`, then detection from its command. */
    machineManagerHarness?: string;
  };
  /**
   * The Machine Manager (Spec 2041). Machine-level, like `mailbox`: read from
   * `~/.codev/config.json` through {@link loadMachineConfig}, never from a project.
   */
  machineManager?: {
    /** Start the Machine Manager with Tower. Default true. */
    enabled?: boolean;
    /** Where `afx workspace setup` clones a repository when it is given no directory. */
    workspacesDir?: string;
    /**
     * Whether Tower tells the Machine Manager what changes on the Attention page (Spec 2296). Default
     * true. False, nothing is compared, so it is told of no change and chooses no notification.
     */
    attentionChanges?: boolean;
  };
  /**
   * Tower (Spec 2093). Machine-level, like `machineManager`: read from `~/.codev/config.json` through
   * {@link loadMachineConfig}, never from a project.
   */
  tower?: {
    /**
     * Whether Tower may read the Claude and Gemini quota for the Overview (R7f): Claude Code's
     * credential and its usage endpoint, and `agy usage`. Default true. Codex quota, read from its
     * rollout files on the machine, is not covered.
     */
    quotaCalls?: boolean;
    /**
     * Whether Tower sends the owner's input counts, per 6-minute block and workspace, to Codev Cloud
     * (Issue #2113). Default false: nothing is sent unless the owner turns it on.
     */
    reportTime?: boolean;
    /** Address names of workspaces whose counts are never sent (Issue #2113). */
    reportTimeExclude?: string[];
    /**
     * The choice Tower takes for the person in Claude Code's "This session belongs to another account"
     * dialog, and the accounts it may continue under (Spec 2320). Absent, Tower never answers it.
     */
    claudeAccountDialog?: ClaudeAccountDialogSetting;
  };
  /** Issue #2453: machine-only quota watch settings. */
  quota?: { alarmLines?: number[]; alarmTo?: string };
  /** Custom harness provider definitions. Keys are harness names, values define role injection. */
  harness?: Record<string, {
    roleArgs: string[];
    roleEnv?: Record<string, string>;
    roleScriptFragment: string;
    roleScriptEnv?: Record<string, string>;
  }>;
  /**
   * Launch profiles (Spec 2178): a name mapped to `{ command, harness, for?, choose? }`, chosen with
   * `--profile <name>`. Each layer is validated as it is read, so an error names the file; a name in
   * a higher layer replaces the lower entry whole, and `null` removes it (`mergeConfigLayer`).
   * Validated shape: `LaunchProfile` in `agent-farm/utils/launch-profiles.ts`.
   */
  profiles?: Record<string, unknown>;
  porch?: {
    autoOpenArtifacts?: boolean;
    checks?: Record<string, CheckOverride>;
    /**
     * Which lanes run a consultation. Precedence, highest first:
     *   byProtocol[P].modelsByType[T] > byProtocol[P].models > modelsByType[T] > models
     *   > the protocol's own verify.models
     *
     * `byProtocol` exists so widening review coverage globally does not silently inflate lighter
     * protocols (e.g. PIR's 2-model CMAP footprint).
     *
     * A review the protocol marks `opt_in` (SPIR/ASPIR's review per plan step, #2152) runs only
     * when one of the two `modelsByType` keys names its type; the `models` keys alone do not.
     */
    consultation?: {
      models?: string | string[];
      modelsByType?: Record<string, string | string[]>;
      byProtocol?: Record<string, {
        models?: string | string[];
        modelsByType?: Record<string, string | string[]>;
      }>;
    };
    /** Review rounds per protocol phase, overriding the protocol's `max_iterations` (#2152). */
    maxIterations?: MaxIterationsConfig;
  };
  consult?: {
    /**
     * Long-lived integration branch to anchor `consult --type integration`
     * diffs on (e.g. `ci`). When set, integration reviews compute the diff
     * locally as `git diff origin/<integrationBranch>...origin/<head>` instead
     * of `gh pr diff` (the PR's host-recorded base). Overridden per-invocation
     * by the `--base <ref>` flag. Unset → default behavior (`gh pr diff`).
     */
    integrationBranch?: string;
    /**
     * Per-lane model ids. Unset lanes keep the backend's own default.
     *
     * Ids are validated for SYNTAX only — Codev never checks whether a model exists, because any
     * local catalog of ids goes stale the moment a provider ships a new model. The provider is the
     * authority: a rejected id fails the consultation loudly, with no fallback to the default.
     */
    models?: Partial<Record<'claude' | 'codex' | 'gemini', string>>;
    /** Codex-only; a closed enum bound to the SDK's ModelReasoningEffort union. */
    reasoningEffort?: { codex?: ModelReasoningEffort };
    /** Codex-only per-1M token rates; all three required together. */
    pricing?: { codex?: CodexPricing };
    /**
     * Absolute path to the codex binary the codex lane runs. Unset → the Codex CLI bundled with
     * `@openai/codex-sdk`. For when the bundled CLI is too old for a model (#1880). A path that
     * does not run fails the consultation; Codev never falls back to the bundled CLI.
     */
    codexPath?: string;
    /**
     * How the claude lane authenticates (#1912). `"login"` (the default) runs on the claude CLI's
     * own login — the subscription, for most people — and withholds `ANTHROPIC_API_KEY` /
     * `ANTHROPIC_AUTH_TOKEN` from the child, so a stray key cannot switch billing to the metered
     * API. `"api-key"` passes those keys through and requires one; for CI and key-only machines.
     * Honoured from every config layer; the lane's auth line names the file that set it.
     */
    claudeAuth?: ClaudeAuthMode;
    /** The claude lane's turn cap per review (`--max-turns`, #1941). A positive integer; default 200. */
    claudeMaxTurns?: number;
    /**
     * The claude lane's spend cap per review in USD (`--max-budget-usd`, #1941). A positive number;
     * default 25. On a subscription login the dollars are notional, so a large review can reach it
     * without any spend.
     */
    claudeMaxBudgetUsd?: number;
    /**
     * The gemini lane's time limit per review, in minutes (#2049): passed to `agy --print-timeout`,
     * with Codev's own hard cap one minute later. A positive number; default 10.
     */
    geminiTimeoutMinutes?: number;
  };
  forge?: Record<string, string | null> & { provider?: string };
  /**
   * `codev check` (Spec 1951). Every glob is a git pathspec with `:(glob)` magic; arrays
   * replace the defaults. Validated, with the key and file named, by
   * `commands/check/settings.ts`.
   */
  check?: {
    /** Regexes (JavaScript, case-insensitive, per line) for forbidden attribution. Default `[]` (off). */
    attribution?: string[];
    /** Files whose movement is always listed. */
    watch?: string[];
    /** The subset of watched files whose movement needs attention. */
    flag?: string[];
    /** Files excluded from "files a person still has to read". */
    notForReading?: string[];
    deploy?: {
      /** Deploy branch for `codev check deploy`; default: each PR's base branch. */
      branch?: string;
      /** Workflow whose latest green run on the deploy branch must contain the merge. */
      workflow?: string;
    };
    /** Check ids to skip by declaration. */
    skip?: string[];
  };
  templates?: {
    dir?: string;
  };
  roles?: {
    dir?: string;
  };
  artifacts?: {
    backend?: 'local' | 'cli';
    command?: string;
    scope?: string;
  };
  terminal?: {
    backend?: 'node-pty';
  };
  /** Native Windows settings (Spec 1658). Ignored on macOS and Linux. */
  windows?: {
    /**
     * Full path of Git for Windows' `bin\bash.exe`. Overrides the standard
     * install locations and `PATH`; a path that is not a Git Bash (the System32
     * WSL launcher included) is an error, never silently skipped.
     */
    gitBashPath?: string;
  };
  /**
   * Mailbox delivery settings (Spec 1313). Tower-global — the drainer prunes
   * terminal rows across all workspaces in the user-global `global.db`, so this is
   * read from the user-global `~/.codev/config.json` layer, not a per-workspace one.
   */
  mailbox?: {
    /**
     * Days a *terminal* mailbox row (delivered/superseded/dismissed) is retained
     * before the backstop prune drops it. Held rows are never TTL-dropped. Spec
     * default 30.
     */
    retentionDays?: number;
    /**
     * Seconds a row may stay *held* before it crosses the escalation age: the drainer
     * sets `escalated`, emits the escalation broadcast, and moves the dashboard/VSCode
     * indicator into its attention state. Visibility only — escalation NEVER triggers
     * delivery (the row still delivers only on a later clean gate pass, and the
     * attention state clears when it resolves). Spec default 60, matching today's
     * max-age. Tower-global, like `retentionDays`.
     */
    escalationSeconds?: number;
  };
  /**
   * Tower-to-Tower messaging (Spec 1967). Tower-global, like `mailbox`: read from the
   * user-global `~/.codev/config.json` layer. {@link resolvePeerSettings} checks it.
   */
  peer?: {
    /** The limits this Tower enforces itself (the approved spec's defaults). */
    limits?: {
      /** Remote messages accepted from one peer in a minute. Default 30. */
      acceptedPerPeerPerMinute?: number;
      /** Remote messages from one peer accepted and not yet delivered. Default 50. */
      undeliveredPerPeer?: number;
      /** Messages waiting on this Tower for one peer. Default 50. */
      waitingPerPeer?: number;
    };
    /**
     * Days this Tower keeps its record of cross-Tower attempts, and resolved mail it sent.
     * Default 30; a smaller value is used as 30, since a Tower keeps its record at least
     * that long.
     */
    recordRetentionDays?: number;
  };
  cleanup?: {
    /**
     * #1950 (every `afx cleanup` since Spec 1448): globs (git pathspec glob syntax, worktree-relative)
     * of IGNORED files to copy out before a worktree is removed. Replaces the default list
     * (`codev/projects/**`, `codev/state/**`, `.builder-*`, `tmp/**`, `scratch/**`). Untracked
     * files that are not ignored are always kept; dependency and build output never is.
     */
    keepIgnored?: string[];
    /**
     * Spec 1448: machine paths that may point into a builder worktree (an OS symlink or
     * sideload, such as a Stream Deck plugin folder), each absolute or starting with `~/`.
     * `afx cleanup` resolves each through every symlink, and keeps a worktree any of them
     * resolves into. A path that does not exist is not a reason.
     */
    integrationPaths?: string[];
  };
  dashboard?: {
    frontend?: 'react' | 'legacy';
    /**
     * The pending-decisions file the Decisions tab views and writes rulings into
     * (Spec 1819), relative to the workspace root. Default
     * `codev/state/pending-decisions.md`. It must resolve — symlinks followed — to a
     * file inside the workspace; anything else is refused.
     */
    decisionsFile?: string;
  };
  framework?: {
    source?: string;
    ref?: string;
    type?: 'forge' | 'command';
    command?: string;
  };
}

export interface CheckOverride {
  command?: string;
  cwd?: string;
  timeout_ms?: number;
  skip?: boolean;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_CONFIG: CodevConfig = {
  shell: {
    architect: 'claude',
    builder: 'claude',
    shell: 'bash',
  },
  porch: {
    consultation: {
      models: ['gemini', 'codex', 'claude'],
    },
  },
  mailbox: {
    retentionDays: 30,
    escalationSeconds: 60,
  },
  peer: {
    limits: {
      acceptedPerPeerPerMinute: 30,
      undeliveredPerPeer: 50,
      waitingPerPeer: 50,
    },
    recordRetentionDays: PEER_MIN_RETENTION_DAYS,
  },
  framework: {
    source: 'local',
  },
};

// ---------------------------------------------------------------------------
// Deep merge
// ---------------------------------------------------------------------------

/**
 * Deep-merge `override` into `base`.
 *
 * Semantics (per spec):
 *  - Objects: recursively merged.
 *  - Arrays: replaced, not concatenated.
 *  - null value: deletes the key from the result.
 *
 * So a section that gives `null` a meaning of its own cannot be layered with
 * this alone: see `mergeConfigLayer`, which keeps a forge concept's `null`
 * ("disabled") across config layers.
 */
export function deepMerge<T extends Record<string, unknown>>(base: T, override: Record<string, unknown>): T {
  const result = { ...base };

  for (const key of Object.keys(override)) {
    const overrideVal = override[key];

    // null means "delete this key"
    if (overrideVal === null) {
      delete (result as Record<string, unknown>)[key];
      continue;
    }

    const baseVal = (result as Record<string, unknown>)[key];

    // Both objects (and not arrays) → recurse
    if (
      typeof baseVal === 'object' && baseVal !== null && !Array.isArray(baseVal) &&
      typeof overrideVal === 'object' && overrideVal !== null && !Array.isArray(overrideVal)
    ) {
      (result as Record<string, unknown>)[key] = deepMerge(
        baseVal as Record<string, unknown>,
        overrideVal as Record<string, unknown>,
      );
      continue;
    }

    // Everything else (arrays, primitives): replace
    (result as Record<string, unknown>)[key] = overrideVal;
  }

  return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merge one config file over the layers below it.
 *
 * `deepMerge`, except inside the `forge` section, where `null` is a value — "this concept is
 * disabled" — rather than a deletion. Plain `deepMerge` would recurse into `forge` whenever a lower
 * layer has one and delete the null, so the concept would fall through to its default and run.
 * `ForgeConfig` is flat, so a spread is the whole key-wise merge: the higher layer's string or null
 * wins, and a key in only one layer is kept. A whole-section `"forge": null` still deletes the
 * section. When no lower layer has a `forge` object, `deepMerge` assigns the section wholesale and
 * its nulls already survive.
 */
function mergeConfigLayer(base: CodevConfig, layer: Record<string, unknown>): CodevConfig {
  const merged = deepMerge(base as unknown as Record<string, unknown>, layer) as CodevConfig;
  if (isPlainObject(base.forge) && isPlainObject(layer.forge)) {
    merged.forge = { ...base.forge, ...layer.forge } as CodevConfig['forge'];
  }
  // Spec 2178: a profile is replaced whole, never merged key by key, and `null` removes one.
  if (isPlainObject(layer.profiles)) {
    merged.profiles = mergeProfilesLayer(base.profiles, layer.profiles);
  }
  return merged;
}

/** Read one config layer, validating what is checked per file (Spec 2178: `profiles`, so an error names the file). */
function readConfigLayer(filePath: string): Record<string, unknown> | null {
  const layer = readJsonFile(filePath);
  if (layer) validateProfilesLayer(layer.profiles, filePath);
  return layer;
}

// ---------------------------------------------------------------------------
// File reading helpers
// ---------------------------------------------------------------------------

function readJsonFile(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;

  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch (err) {
    // Permission errors: warn and fall back to defaults (per spec)
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') {
      console.warn(`Warning: Cannot read ${filePath} (${code}). Using defaults.`);
      return null;
    }
    throw err;
  }

  try {
    const parsed = JSON.parse(content);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Expected a JSON object, got ${Array.isArray(parsed) ? 'array' : typeof parsed}`);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Failed to parse ${filePath}: ${(err as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Resolve the project-level config path.
 *
 * Returns .codev/config.json if it exists, otherwise null.
 * Hard error if legacy af-config.json is detected — user must run
 * `codev update` to migrate.
 */
export function resolveProjectConfigPath(workspaceRoot: string): string | null {
  const newPath = resolve(workspaceRoot, '.codev', 'config.json');
  const legacyPath = resolve(workspaceRoot, 'af-config.json');

  if (existsSync(legacyPath)) {
    throw new Error(
      `af-config.json is no longer supported. Run 'codev update' to migrate to .codev/config.json.`
    );
  }

  if (existsSync(newPath)) return newPath;
  return null;
}

/**
 * Resolve the project-local override config path.
 *
 * Returns .codev/config.local.json if it exists, otherwise null. No
 * legacy alias to consider — this layer is new. The local file is
 * intended to be gitignored and per-engineer.
 */
export function resolveLocalConfigPath(workspaceRoot: string): string | null {
  const localPath = resolve(workspaceRoot, '.codev', 'config.local.json');
  if (existsSync(localPath)) return localPath;
  return null;
}

/**
 * Load the full merged config for a workspace.
 *
 * Layer order (lowest → highest priority):
 *   1. Hardcoded defaults
 *   2. <cache>/config.json (base config of the framework this workspace's `framework.source` names)
 *   3. ~/.codev/config.json (global, per-user, across all projects)
 *   4. .codev/config.json (project, committed, shared with the team)
 *   5. .codev/config.local.json (project, per-engineer, gitignored)
 *
 * Layer 5 is the place to put preferences that vary between engineers
 * working on the same repo (e.g. different `worktree.devCommand` for
 * web vs mobile roles) — Layer 3 spans every project so can't express
 * "in *this* repo I want X." Add the file to your project's
 * `.gitignore` so it's never accidentally committed.
 *
 * Each layer merges by `deepMerge`, except that a `null` inside `forge` is kept as "concept
 * disabled" (see `mergeConfigLayer`).
 */
export function loadConfig(workspaceRoot: string): CodevConfig {
  let merged = defaultConfigForHost();

  // Layer 2: this workspace's remote framework base config (if cached). Its own `framework` section
  // is not read: which framework a workspace uses is for its own files to say.
  const cacheDir = getFrameworkCacheDir(workspaceRoot);
  const cacheConfig = cacheDir && readConfigLayer(resolve(cacheDir, 'config.json'));
  if (cacheConfig) {
    delete cacheConfig.framework;
    merged = mergeConfigLayer(merged, cacheConfig);
  }

  // Layer 3: global config
  merged = mergeGlobalConfig(merged);

  // Layer 4: project config (also checks for legacy af-config.json)
  const projectPath = resolveProjectConfigPath(workspaceRoot);
  if (projectPath) {
    const projectConfig = readConfigLayer(projectPath);
    if (projectConfig) {
      merged = mergeConfigLayer(merged, projectConfig);
    }
  }

  // Layer 5: project-local override (gitignored, per-engineer).
  const localPath = resolveLocalConfigPath(workspaceRoot);
  if (localPath) {
    const localConfig = readConfigLayer(localPath);
    if (localConfig) {
      merged = mergeConfigLayer(merged, localConfig);
    }
  }

  // Validate custom harness definitions at load time
  if (merged.harness) {
    for (const [name, def] of Object.entries(merged.harness)) {
      validateCustomHarnessConfig(name, def);
    }
  }

  // Validate consult lane config at LOAD time, alongside harness validation above.
  //
  // Deliberately here rather than at the point of use: a typo must fail before anything runs, not
  // when a consultation is finally dispatched. Consequence, accepted: malformed consult config
  // fails unrelated commands (`afx status` etc.), exactly as a malformed `harness` block already
  // does. That is the fail-fast contract, not a regression.
  validateConsultModels(merged.consult?.models);
  validateReasoningEffort(merged.consult?.reasoningEffort);
  validatePricing(merged.consult?.pricing);
  validateCodexPath(merged.consult?.codexPath);
  validateClaudeAuth(merged.consult?.claudeAuth);
  validateClaudeMaxTurns(merged.consult?.claudeMaxTurns);
  validateClaudeMaxBudgetUsd(merged.consult?.claudeMaxBudgetUsd);
  validateGeminiTimeoutMinutes(merged.consult?.geminiTimeoutMinutes);
  validateConsultationConfig(merged.porch?.consultation, workspaceRoot);
  validateMaxIterationsConfig(merged.porch?.maxIterations, workspaceRoot);

  return merged;
}

/** Where the user's global config is: the one file the machine's settings come from. */
function globalConfigPath(): string {
  return resolve(homedir(), '.codev', 'config.json');
}

function mergeGlobalConfig(base: CodevConfig): CodevConfig {
  const globalConfig = readConfigLayer(globalConfigPath());
  return globalConfig ? mergeConfigLayer(base, globalConfig) : base;
}

/**
 * What identifies `files` as they are on disk: each one's path, modification time at the file system's full
 * resolution, size and inode, or that it is not there. While it stays the same a reader that polls need not
 * read them again (Spec 2296). Take it before reading: an edit landing between the two then changes it.
 * Throws when one cannot be looked at.
 */
export function configFilesStamp(files: readonly string[]): string {
  return files
    .map((file) => {
      const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
      return stat === undefined ? `${file}\0none` : `${file}\0${stat.mtimeNs}\0${stat.size}\0${stat.ino}`;
    })
    .join('\n');
}

/**
 * The machine's layers: the defaults and `~/.codev/config.json`. Never a workspace's file, nor the
 * framework cache a workspace's `framework.source` names (Issue #2291).
 *
 * Unchecked: for a reader that checks its own section and must not fail on another's
 * ({@link resolvePeerSettings}, the mailbox's retention). Others want {@link loadMachineConfig}.
 */
export function loadMachineLayers(): CodevConfig {
  return mergeGlobalConfig(defaultConfigForHost());
}

/** The files {@link loadMachineLayers} reads: the user's global file, whether or not it exists. */
export function machineConfigFiles(): string[] {
  return [globalConfigPath()];
}

/**
 * The machine's config (Spec 2041): defaults and `~/.codev/config.json` ({@link loadMachineLayers}),
 * since what reads it (Tower, the Machine Manager) belongs to no project. Validates what a
 * machine-level reader uses: custom harness definitions and the `machineManager` and `tower`
 * sections. A malformed value throws, naming the key, and so does a Machine Manager setting under
 * its old name (`siteManager`, Issue #2126).
 */
export function loadMachineConfig(): CodevConfig {
  // Issue #2126: the Machine Manager's settings were renamed in 4.0.1. An old name is refused, never read.
  const retired = findRetiredSettings(machineConfigFiles());
  if (retired.length > 0) throw new Error(retiredSettingsMessage(retired, 'Codev will not read the machine config'));
  const merged = loadMachineLayers();
  if (merged.harness) {
    for (const [name, def] of Object.entries(merged.harness)) {
      validateCustomHarnessConfig(name, def);
    }
  }
  validateMachineManagerConfig(merged);
  validateTowerConfig(merged);
  return merged;
}

/** A watch setting error safe to repeat to the Machine Manager: its words never quote the value. */
export class QuotaAlarmConfigError extends Error {}

/** Read just the quota watch settings, independently of ordinary quota reads. */
export function resolveQuotaAlarmSettings(config: CodevConfig): { lines: number[]; to: AgentAddress | null } {
  const section: unknown = config.quota;
  if (section === undefined) return { lines: [60, 75, 90], to: null };
  if (!isPlainObject(section)) throw new QuotaAlarmConfigError('quota in ~/.codev/config.json must be an object');
  const { alarmLines, alarmTo } = section;
  if (alarmLines !== undefined && (!Array.isArray(alarmLines)
      || !alarmLines.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100))) {
    throw new QuotaAlarmConfigError('quota.alarmLines in ~/.codev/config.json must be a list of percentages from 0 to 100');
  }
  const parsed = typeof alarmTo === 'string' ? parseAddress(alarmTo.trim()) : null;
  if (alarmTo !== undefined && !parsed?.ok) {
    // The address may contain the owner's identity; name the setting, not the value.
    throw new QuotaAlarmConfigError('quota.alarmTo in ~/.codev/config.json must be an afx send address');
  }
  return { lines: [...new Set<number>(alarmLines ?? [60, 75, 90])].sort((a, b) => a - b), to: parsed?.ok ? parsed.address : null };
}

/** The one choice of Claude Code's account dialog Tower may take, in the dialog's own words (Spec 2320). */
export const CLAUDE_ACCOUNT_DIALOG_CHOICE = "Continue, and don't ask again";

/** `tower.claudeAccountDialog` (Spec 2320). */
export interface ClaudeAccountDialogSetting {
  /** {@link CLAUDE_ACCOUNT_DIALOG_CHOICE}: the only value accepted. */
  choose: string;
  /** What the dialog may name after "Logged in as" for Tower to answer it. Empty allows none. */
  accounts: string[];
}

/** The values are never quoted: they name the person's accounts, and these errors reach Tower's log. */
function validateClaudeAccountDialog(setting: unknown): void {
  if (setting === undefined) return;
  const key = 'tower.claudeAccountDialog';
  if (!isPlainObject(setting)) {
    throw new Error(`${key} in ~/.codev/config.json must be an object with "choose" and "accounts"`);
  }
  if (setting.choose !== CLAUDE_ACCOUNT_DIALOG_CHOICE) {
    throw new Error(`${key}.choose in ~/.codev/config.json must be ${JSON.stringify(CLAUDE_ACCOUNT_DIALOG_CHOICE)}, the one choice Tower may take`);
  }
  const { accounts } = setting;
  if (!Array.isArray(accounts) || !accounts.every((account) => typeof account === 'string' && account.trim() !== '')) {
    throw new Error(`${key}.accounts in ~/.codev/config.json must be a list of accounts, as the dialog names them`);
  }
}

function validateTowerConfig(config: CodevConfig): void {
  const section: unknown = config.tower;
  if (section === undefined) return;
  if (!isPlainObject(section)) {
    // Not quoted: the section may hold tower.claudeAccountDialog's accounts (Spec 2320), and this error reaches Tower's log.
    throw new Error(`tower in ~/.codev/config.json must be an object, got ${Array.isArray(section) ? 'a list' : section === null ? 'null' : typeof section}`);
  }
  if (section.quotaCalls !== undefined && typeof section.quotaCalls !== 'boolean') {
    throw new Error(`tower.quotaCalls in ~/.codev/config.json must be true or false, got ${JSON.stringify(section.quotaCalls)}`);
  }
  if (section.reportTime !== undefined && typeof section.reportTime !== 'boolean') {
    throw new Error(`tower.reportTime in ~/.codev/config.json must be true or false, got ${JSON.stringify(section.reportTime)}`);
  }
  const exclude = section.reportTimeExclude;
  if (exclude !== undefined && !(Array.isArray(exclude) && exclude.every((name) => typeof name === 'string' && name !== ''))) {
    // The value is not quoted: it holds workspace names, and this error reaches Tower's log.
    throw new Error('tower.reportTimeExclude in ~/.codev/config.json must be a list of workspace names');
  }
  validateClaudeAccountDialog(section.claudeAccountDialog);
}

function validateMachineManagerConfig(config: CodevConfig): void {
  const section: unknown = config.machineManager;
  if (section !== undefined) {
    if (!isPlainObject(section)) {
      throw new Error(`machineManager in ~/.codev/config.json must be an object, got ${JSON.stringify(section)}`);
    }
    if (section.enabled !== undefined && typeof section.enabled !== 'boolean') {
      throw new Error(`machineManager.enabled in ~/.codev/config.json must be true or false, got ${JSON.stringify(section.enabled)}`);
    }
    if (section.attentionChanges !== undefined && typeof section.attentionChanges !== 'boolean') {
      throw new Error(`machineManager.attentionChanges in ~/.codev/config.json must be true or false, got ${JSON.stringify(section.attentionChanges)}`);
    }
    if (section.workspacesDir !== undefined && (typeof section.workspacesDir !== 'string' || section.workspacesDir === '')) {
      throw new Error(`machineManager.workspacesDir in ~/.codev/config.json must be a directory path, got ${JSON.stringify(section.workspacesDir)}`);
    }
  }
  const shell = config.shell ?? {};
  const command: unknown = shell.machineManager;
  const commandIsValid = typeof command === 'string'
    || (Array.isArray(command) && command.every((part) => typeof part === 'string'));
  if (command !== undefined && !commandIsValid) {
    throw new Error(`shell.machineManager in ~/.codev/config.json must be a command string or an array of strings, got ${JSON.stringify(command)}`);
  }
  if (shell.machineManagerHarness !== undefined && typeof shell.machineManagerHarness !== 'string') {
    throw new Error(`shell.machineManagerHarness in ~/.codev/config.json must be a harness name, got ${JSON.stringify(shell.machineManagerHarness)}`);
  }
}

/**
 * Report which config file supplied a given key path, for diagnostics.
 *
 * `loadConfig` deep-merges and discards origin, so provenance is recovered by re-reading the layers
 * rather than by threading it through `deepMerge` — that function underpins the whole config system
 * and should not grow this concern for the sake of an error message.
 *
 * Called only on error paths, so the extra reads are irrelevant. Returns null when no file defines
 * the key (i.e. it came from a hardcoded default), in which case there is nothing for a user to fix.
 */
export function findConfigSource(workspaceRoot: string, keyPath: string[]): string | null {
  let found: string | null = null;
  for (const layer of configLayerFiles(workspaceRoot)) {
    let parsed: Record<string, unknown> | null;
    try {
      parsed = readJsonFile(layer);
    } catch {
      continue; // a layer we can't parse can't be the source we name
    }
    if (!parsed) continue;

    let cursor: unknown = parsed;
    let defined = true;
    for (const key of keyPath) {
      if (typeof cursor !== 'object' || cursor === null || !(key in (cursor as Record<string, unknown>))) {
        defined = false;
        break;
      }
      cursor = (cursor as Record<string, unknown>)[key];
    }
    if (defined) found = layer; // later layers win, matching merge precedence
  }
  return found;
}

/**
 * The config files {@link loadConfig} reads for a workspace, lowest precedence first: its framework
 * cache's, the user's global file, the project's and the per-engineer local file. The project and
 * local files are listed only when present; the first two are where they would be.
 */
export function configLayerFiles(workspaceRoot: string): string[] {
  const cacheDir = getFrameworkCacheDir(workspaceRoot);
  const layers = [...(cacheDir ? [resolve(cacheDir, 'config.json')] : []), globalConfigPath()];
  const projectPath = resolveProjectConfigPath(workspaceRoot);
  if (projectPath) layers.push(projectPath);
  const localPath = resolveLocalConfigPath(workspaceRoot);
  if (localPath) layers.push(localPath);
  return layers;
}

/** The peer settings Tower uses, after {@link resolvePeerSettings} has checked them. */
export interface ResolvedPeerSettings {
  limits: {
    acceptedPerPeerPerMinute: number;
    undeliveredPerPeer: number;
    waitingPerPeer: number;
  };
  /** The configured record retention, raised to 30 days. */
  recordRetentionDays: number;
}

/**
 * The `peer` settings of a loaded config, checked (Spec 1967). Each limit must be a whole
 * number of at least 1, and the record retention a number of days; anything else throws,
 * naming the key, so a typo is reported rather than quietly replaced. A retention below 30
 * days is used as 30.
 */
export function resolvePeerSettings(config: CodevConfig): ResolvedPeerSettings {
  const limits = config.peer?.limits ?? {};
  const defaults = DEFAULT_CONFIG.peer!.limits!;
  const limit = (key: keyof NonNullable<NonNullable<CodevConfig['peer']>['limits']>): number => {
    const value: unknown = limits[key] ?? defaults[key];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return value;
    throw new Error(`peer.limits.${key} must be a whole number of at least 1, got ${JSON.stringify(value)}`);
  };
  const retention: unknown = config.peer?.recordRetentionDays ?? DEFAULT_CONFIG.peer!.recordRetentionDays;
  if (typeof retention !== 'number' || !Number.isFinite(retention)) {
    throw new Error(`peer.recordRetentionDays must be a number of days, got ${JSON.stringify(retention)}`);
  }
  return {
    limits: {
      acceptedPerPeerPerMinute: limit('acceptedPerPeerPerMinute'),
      undeliveredPerPeer: limit('undeliveredPerPeer'),
      waitingPerPeer: limit('waitingPerPeer'),
    },
    recordRetentionDays: Math.max(PEER_MIN_RETENTION_DAYS, retention),
  };
}

/**
 * Get the default config (useful for init/adopt to write a starter config).
 */
export function getDefaultConfig(): CodevConfig {
  return defaultConfigForHost();
}

/** A fresh copy of the defaults, with the host's interactive shell. */
function defaultConfigForHost(): CodevConfig {
  const config = structuredClone(DEFAULT_CONFIG);
  config.shell = { ...config.shell, shell: defaultInteractiveShell() };
  return config;
}
