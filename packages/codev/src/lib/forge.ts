/**
 * Forge concept command dispatcher.
 *
 * Routes forge operations (issue fetch, PR list, etc.) through configurable
 * external commands. Default commands wrap the `gh` CLI for GitHub repos.
 * Projects override commands via the `forge` section in .codev/config.json.
 *
 * Concept commands are executed via shell (`sh -c`; the resolved Git Bash on
 * native Windows) to support pipes, redirects, and variable expansion in
 * user-configured commands.
 * Environment variables (CODEV_*) are set before invocation.
 *
 * @see codev/specs/589-non-github-repository-support.md
 */

import { closeSync, constants as fsConstants, existsSync, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { resolve, dirname, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IssueIdKind } from '@cluesmith/codev-types';
import { loadConfig as loadCodevConfig } from './config.js';
import { commandLaunch } from './platform/command-launch.js';
import { OVERVIEW_CONSTITUENTS, type FourCallCause, type OverviewConstituent, type OverviewPlan } from './overview-budget.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Resolve the path to a provider's on-disk concept script.
 * Scripts live at `scripts/forge/<provider>/<concept>.sh` relative to the package root.
 * At runtime, __dirname is `dist/lib/` — the package root is two levels up.
 */
function resolveScriptPath(provider: string, concept: string): string {
  return resolve(__dirname, '..', '..', 'scripts', 'forge', provider, `${concept}.sh`);
}

/** Default maxBuffer for forge commands (10MB). Prevents truncation for large diffs. */
const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024;
/** Default time limit for one concept command (ms). */
const DEFAULT_TIMEOUT_MS = 30_000;

// =============================================================================
// Types
// =============================================================================

/** Forge config from .codev/config.json `forge` section (concept overrides + optional provider). */
export type ForgeConfig = Record<string, string | null> & { provider?: string };

/** Options for forge command execution. */
export interface ForgeCommandOptions {
  /** Working directory for command execution. */
  cwd?: string;
  /** Workspace root for loading .codev/config.json (only used if forgeConfig not provided). */
  workspaceRoot?: string;
  /** Pre-loaded forge config. Avoids repeated .codev/config.json reads. */
  forgeConfig?: ForgeConfig | null;
  /** If true, return stdout as raw string instead of parsing as JSON. */
  raw?: boolean;
  /** Maximum stdout buffer size in bytes. Defaults to 10MB. */
  maxBuffer?: number;
  /** Kill the command after this many milliseconds. Defaults to 30 000. */
  timeoutMs?: number;
}

// =============================================================================
// Known concept names
// =============================================================================

const KNOWN_CONCEPTS = [
  'issue-view', 'pr-list', 'issue-list', 'issue-search', 'issue-comment', 'pr-exists',
  'recently-closed', 'recently-merged', 'user-identity', 'team-activity',
  'on-it-timestamps', 'pr-create', 'pr-merge', 'pr-search', 'pr-view', 'pr-diff',
  'auth-status', 'repo-archive', 'commit-checks', 'workflow-runs', 'overview-bundle',
] as const;

// =============================================================================
// Default concept commands — resolved lazily from on-disk scripts
// =============================================================================

let _defaultCommands: Record<string, string> | null = null;

/**
 * Build default commands from on-disk scripts (github provider).
 * Each concept maps to `scripts/forge/github/<concept>.sh`.
 * Lazily computed and cached.
 */
function getDefaultCommands(): Record<string, string> {
  if (_defaultCommands) return _defaultCommands;
  _defaultCommands = {};
  for (const concept of KNOWN_CONCEPTS) {
    _defaultCommands[concept] = resolveScriptPath('github', concept);
  }
  return _defaultCommands;
}

// =============================================================================
// Provider presets
// =============================================================================

/**
 * Build a provider preset from on-disk scripts.
 * Concepts without a script file are omitted (fall through to default).
 * Explicitly disabled concepts are set to null.
 */
function buildPresetFromScripts(provider: string, disabledConcepts: string[] = []): Record<string, string | null> {
  const preset: Record<string, string | null> = {};
  for (const concept of KNOWN_CONCEPTS) {
    if (disabledConcepts.includes(concept)) {
      preset[concept] = null;
      continue;
    }
    const scriptPath = resolveScriptPath(provider, concept);
    if (existsSync(scriptPath)) {
      preset[concept] = scriptPath;
    }
  }
  return preset;
}

let _providerPresets: Record<string, Record<string, string | null>> | null = null;

/**
 * Built-in presets for common forges. Resolved lazily from on-disk scripts.
 *
 * NOTE: Non-GitHub presets are best-effort. Their output schemas may not conform
 * to the contracts in forge-contracts.ts. Consumers must handle null returns
 * gracefully since JSON parse failures now return null instead of raw strings.
 */
function getProviderPresets(): Record<string, Record<string, string | null>> {
  if (_providerPresets) return _providerPresets;
  _providerPresets = {
    github: getDefaultCommands(),
    // commit-checks / workflow-runs (Spec 1951) are disabled, not omitted: an omitted
    // concept falls through to the github default and would run `gh` on a GitLab or
    // Gitea workspace. Neither could be verified against a real glab or Gitea server, so
    // `codev check` reports them as "not run" by name until a project supplies an override.
    // overview-bundle (Spec 1647) is disabled on every non-GitHub preset for the same reason:
    // the overview then makes its four per-section calls through the preset's own scripts.
    gitlab: buildPresetFromScripts('gitlab', ['team-activity', 'on-it-timestamps', 'commit-checks', 'workflow-runs', 'overview-bundle']),
    gitea: buildPresetFromScripts('gitea', ['team-activity', 'on-it-timestamps', 'pr-search', 'pr-diff', 'commit-checks', 'workflow-runs', 'overview-bundle']),
    // Linear is a hybrid forge (spec 719): it owns *issues*, while every PR
    // concept — pr-create included — deliberately falls through to the github
    // default. Disabling pr-create here would leave Linear the one provider
    // that can merge a PR but not open one.
    // For the hybrids, disabling overview-bundle is a correctness requirement, not a
    // capability gap: the github bundle would fill the backlog with GitHub issues instead
    // of the tracker's (Spec 1647).
    linear: buildPresetFromScripts('linear', ['team-activity', 'on-it-timestamps', 'overview-bundle']),
    // Jira Cloud via Atlassian's `acli` (#1740) is hybrid on the Linear model:
    // issue concepts only, every PR concept (pr-create included) on the github
    // default.
    jira: buildPresetFromScripts('jira', ['team-activity', 'on-it-timestamps', 'overview-bundle']),
  };
  return _providerPresets;
}

/** Get known provider names. */
export function getKnownProviders(): string[] {
  return Object.keys(getProviderPresets());
}

/**
 * Providers that hold only the issues (spec 719). Their PR concepts run `gh`,
 * so a workspace on one needs a working `gh` login as well as the tracker's.
 */
const HYBRID_PROVIDERS: ReadonlySet<string> = new Set(['linear', 'jira']);

export function isHybridProvider(provider: string | undefined): boolean {
  return provider !== undefined && HYBRID_PROVIDERS.has(provider.toLowerCase());
}

const ISSUE_ID_KIND_BY_PROVIDER: Record<string, IssueIdKind> = {
  github: 'number',
  gitlab: 'number',
  gitea: 'number',
  linear: 'key',
  jira: 'key',
};

const ISSUE_CONCEPTS = ['issue-view', 'issue-list', 'issue-search', 'issue-comment', 'recently-closed', 'overview-bundle'];

/**
 * The shape of the workspace's issue ids, from its provider (#1740). Undefined
 * when a hand-written override replaces an issue concept: the provider then no
 * longer says what the ids look like, so this reports nothing rather than guess.
 * An overridden `overview-bundle` counts: it supplies the overview's issues (Spec 1647).
 */
export function resolveIssueIdKind(forgeConfig: ForgeConfig | null | undefined): IssueIdKind | undefined {
  if (forgeConfig && ISSUE_CONCEPTS.some((concept) => typeof forgeConfig[concept] === 'string')) {
    return undefined;
  }
  return ISSUE_ID_KIND_BY_PROVIDER[(forgeConfig?.provider ?? 'github').toLowerCase()];
}

/** Resolution source for a concept command. */
export type ConceptSource = 'override' | 'preset' | 'default' | 'disabled';

export interface ConceptResolution {
  concept: string;
  command: string | null;
  source: ConceptSource;
  executable: string | null;
}

/**
 * Every known concept's command and where it came from, with no file I/O. The
 * overview resolves its plan from this on every poll (Spec 1647), so it must not
 * read the concept scripts the way the executable lookup does.
 */
function resolveConceptSources(forgeConfig?: ForgeConfig | null): Array<Omit<ConceptResolution, 'executable'>> {
  const concepts = Object.keys(getDefaultCommands());
  return concepts.map((concept) => {
    // Check manual override first
    if (forgeConfig && concept !== 'provider' && concept in forgeConfig) {
      const cmd = forgeConfig[concept];
      return cmd === null
        ? { concept, command: null, source: 'disabled' as ConceptSource }
        : { concept, command: cmd, source: 'override' as ConceptSource };
    }

    // Check provider preset
    if (forgeConfig?.provider) {
      const preset = getProviderPresets()[forgeConfig.provider];
      if (preset && concept in preset) {
        const cmd = preset[concept];
        return cmd === null
          ? { concept, command: null, source: 'disabled' as ConceptSource }
          : { concept, command: cmd, source: 'preset' as ConceptSource };
      }
    }

    // Default
    return { concept, command: getDefaultCommands()[concept] ?? null, source: 'default' as ConceptSource };
  });
}

/**
 * Resolve every known concept with its source and executable.
 * Used by `codev doctor` for full concept reporting.
 */
export function resolveAllConcepts(forgeConfig?: ForgeConfig | null): ConceptResolution[] {
  return resolveConceptSources(forgeConfig).map((r) => {
    let executable: string | null;
    if (r.source === 'disabled') executable = null;
    else if (r.source === 'default') executable = r.command ? extractExecutable(r.command) : null;
    else executable = extractExecutable(r.command as string);
    return { ...r, executable };
  });
}

/**
 * Whether the overview uses `overview-bundle` or its four constituents, decided
 * from configuration alone; there is no runtime fallback (Spec 1647). The bundle
 * is used when it resolves to a command and either the project overrides it, or
 * no constituent is overridden or disabled, so a project's own `issue-list`
 * stays in force. An overridden bundle discloses the constituent settings it hides.
 */
export function resolveOverviewPlan(forgeConfig?: ForgeConfig | null): OverviewPlan {
  const sources = new Map(resolveConceptSources(forgeConfig).map((r) => [r.concept, r.source]));
  const sourceOf = (concept: OverviewConstituent) => sources.get(concept);
  const overridden = OVERVIEW_CONSTITUENTS.filter((c) => sourceOf(c) === 'override');
  const disabled = OVERVIEW_CONSTITUENTS.filter((c) => sourceOf(c) === 'disabled');
  const runnable = OVERVIEW_CONSTITUENTS.filter((c) => sourceOf(c) !== 'disabled');

  const bundleSource = sources.get('overview-bundle');
  if (bundleSource === 'disabled') {
    // Only a project null or a preset can disable it, so a missing provider means the
    // project's own null; that arm exists for type narrowing and is otherwise unreachable.
    const provider = forgeConfig?.provider;
    const cause: FourCallCause = forgeConfig?.['overview-bundle'] === null || provider === undefined
      ? { kind: 'bundle-disabled' }
      : { kind: 'preset-disabled', provider };
    return { mode: 'four-call', cause, runnable };
  }
  if (bundleSource === 'override') {
    return {
      mode: 'bundled',
      bypassed: [
        ...overridden.map((concept) => ({ concept, how: 'overridden' as const })),
        ...disabled.map((concept) => ({ concept, how: 'disabled' as const })),
      ],
    };
  }
  if (overridden.length > 0 || disabled.length > 0) {
    return { mode: 'four-call', cause: { kind: 'constituents', overridden, disabled }, runnable };
  }
  return { mode: 'bundled', bypassed: [] };
}

/**
 * Extract the executable name from a command string or script path.
 *
 * For script paths (ending in .sh): reads the script and finds the first
 * substantive command (after `exec`, or in `if/then` blocks).
 *
 * For inline commands: handles `if [ ... ]; then cmd ...` patterns and pipes.
 */
/** Shell builtins and keywords that are never the executable a concept needs on PATH. */
const SHELL_BUILTINS = ['if', 'then', 'else', 'fi', 'test', '[', '[[', 'set', 'export', 'readonly', 'local', 'shift', ':', '.', 'source'];

function extractExecutable(command: string): string | null {
  const trimmed = command.trim();

  // Script path: read and extract the underlying tool
  if (trimmed.endsWith('.sh') && existsSync(trimmed)) {
    try {
      const content = readFileSync(trimmed, 'utf-8');
      // An explicit `# forge-executable: <tool>` declaration wins. The heuristic
      // below reads the first substantive line, which is wrong for any script
      // that opens with `set -e` or an input guard — it would tell `codev
      // doctor` to look for `set` or `echo` instead of `gh`/`tea`/`glab`, and a
      // missing forge CLI would go unreported (#1455).
      const declared = content.match(/^#\s*forge-executable:\s*(\S+)/m);
      if (declared) return declared[1];
      // Look for `exec <tool>` or first non-comment, non-shebang, non-blank line
      for (const line of content.split('\n')) {
        const l = line.trim();
        if (!l || l.startsWith('#') || l.startsWith('if') || l.startsWith('else') || l.startsWith('fi') || /^\w+=/.test(l)) continue;
        const execMatch = l.match(/^exec\s+(\S+)/);
        if (execMatch) return execMatch[1];
        // First substantive command. Shell builtins are skipped, not returned:
        // a script opening with `set -e` would otherwise report `set` as its
        // executable, and `codev doctor` would then warn that `set` is missing
        // instead of checking for the real CLI (#1455).
        const token = l.split(/\s+/)[0];
        if (token && !SHELL_BUILTINS.includes(token)) {
          return token;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  // Inline command: extract first real executable
  // Shell conditional: extract first command after "then"
  const thenMatch = trimmed.match(/then\s+(\S+)/);
  if (thenMatch) return thenMatch[1];
  // First substantive segment of a pipe/sequence. Builtins are *skipped*, not
  // returned as null: `doctor` treats a null executable as "nothing to check"
  // (doctor.ts, `execInstalled`), so bailing at the first builtin would report
  // `. env.sh; gh issue view "$1"` as healthy without ever checking for `gh` —
  // the silent success #1455 is about, inside the reporter for it. This mirrors
  // the script-file branch above, which also scans past builtins to the real CLI.
  for (const segment of trimmed.split(/[|;]/)) {
    const token = segment.trim().split(/\s+/)[0];
    if (token && !SHELL_BUILTINS.includes(token)) return token;
  }
  return null;
}

// =============================================================================
// Configuration loading
// =============================================================================

/**
 * Load forge configuration from .codev/config.json (via unified config loader).
 * Returns the forge section or null if not configured.
 *
 * Prefer passing forge config directly via ForgeCommandOptions.forgeConfig
 * when config is already loaded (e.g., from loadConfig in lib/config.ts).
 */
export function loadForgeConfig(workspaceRoot: string): ForgeConfig | null {
  const config = loadCodevConfig(workspaceRoot);
  return (config.forge as ForgeConfig) ?? null;
}

/** Resolve forge config from options: explicit > loaded from workspace > loaded from cwd > null. */
function resolveForgeConfig(options?: ForgeCommandOptions): ForgeConfig | null {
  if (options?.forgeConfig !== undefined) return options.forgeConfig;
  if (options?.workspaceRoot) return loadForgeConfig(options.workspaceRoot);
  if (options?.cwd) return loadForgeConfig(options.cwd);
  return null;
}

/**
 * Get the command string for a concept.
 * Resolution order: manual concept override > provider preset > default (github).
 * Returns null if concept is explicitly disabled (set to null in config).
 */
export function getForgeCommand(
  concept: string,
  forgeConfig?: ForgeConfig | null,
): string | null {
  // Check manual concept overrides first (excluding 'provider' key)
  if (forgeConfig && concept !== 'provider' && concept in forgeConfig) {
    return forgeConfig[concept]; // null means explicitly disabled
  }

  // Check provider preset
  if (forgeConfig?.provider) {
    const preset = getProviderPresets()[forgeConfig.provider];
    if (preset && concept in preset) {
      return preset[concept]; // null means not supported by this provider
    }
  }

  // Fall back to default (github)
  return getDefaultCommands()[concept] ?? null;
}

/**
 * Check if a concept is explicitly disabled (set to null in config).
 */
export function isConceptDisabled(
  concept: string,
  forgeConfig?: ForgeConfig | null,
): boolean {
  if (!forgeConfig) return false;
  return concept in forgeConfig && forgeConfig[concept] === null;
}

// =============================================================================
// Execution
// =============================================================================

/**
 * Execute a forge concept command asynchronously.
 *
 * Sets CODEV_* environment variables, executes the configured command
 * via shell, and parses stdout as JSON. Returns null on failure.
 *
 * @param concept - The concept name (e.g., 'issue-view', 'pr-list')
 * @param env - Additional environment variables to set (CODEV_* prefix recommended)
 * @param options - Execution options
 * @returns Parsed JSON from stdout, raw string for non-JSON concepts, or null on failure
 */
export async function executeForgeCommand(
  concept: string,
  env?: Record<string, string>,
  options?: ForgeCommandOptions,
): Promise<unknown | null> {
  return (await executeForgeCommandDetailed(concept, env, options)).data;
}

/** Why a forge command produced no data (#1645). `null` on the result means it exited 0. */
export interface ForgeCommandError {
  message: string;
  stderr: string;
  /** Process exit code; null when the command was disabled, timed out, or config failed to load. */
  exitCode: number | null;
  /** True when the command was killed for running past its time limit. */
  timedOut: boolean;
}

export interface ForgeCommandResult {
  data: unknown | null;
  error: ForgeCommandError | null;
}

/**
 * Like `executeForgeCommand`, but keeps the failure (#1645). Callers that must
 * tell "rate limited" from "CLI missing" need stderr and the exit code; the
 * plain variant collapses every failure to `null`. Never throws — a malformed
 * `.codev/config.json` is reported as an error, not raised into Tower's
 * `unhandledRejection` handler.
 */
export async function executeForgeCommandDetailed(
  concept: string,
  env?: Record<string, string>,
  options?: ForgeCommandOptions,
): Promise<ForgeCommandResult> {
  try {
    const forgeConfig = resolveForgeConfig(options);
    const command = getForgeCommand(concept, forgeConfig);
    if (command === null) {
      return { data: null, error: { message: `concept '${concept}' is disabled or unknown`, stderr: '', exitCode: null, timedOut: false } };
    }

    const execEnv = { ...process.env, ...buildForgeEnv(forgeConfig), ...env };
    const maxBuffer = options?.maxBuffer ?? DEFAULT_MAX_BUFFER;
    const stdout = await commandLaunch().execShellString(command, {
      cwd: options?.cwd,
      env: execEnv,
      timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer,
      workspaceRoot: options?.workspaceRoot ?? options?.cwd,
      msysPathEnvKeys: PATH_INPUTS,
    });
    return { data: parseOutput(stdout, options?.raw), error: null };
  } catch (err: unknown) {
    logDebug(concept, err);
    const e = err as { message?: string; stderr?: string; code?: unknown; killed?: boolean };
    return {
      data: null,
      error: {
        message: e?.message ?? String(err),
        stderr: typeof e?.stderr === 'string' ? e.stderr : '',
        exitCode: typeof e?.code === 'number' ? e.code : null,
        // Node kills the child on timeout and on maxBuffer overflow; only the former is a timeout.
        timedOut: e?.killed === true && e?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      },
    };
  }
}

/**
 * Executables that name a transport, not a forge account. A concept run through
 * one of these is keyed by its provider (`linear`), because `curl` has no budget.
 */
const GENERIC_TRANSPORTS = new Set(['curl', 'wget', 'sh', 'bash', 'zsh', 'node', 'python', 'python3', 'npx', 'env']);
const FORGE_CLIS = new Set(['gh', 'glab', 'tea']);

/**
 * The backend a concept actually spends budget on (#1645): the resolved
 * executable's lowercased basename (`gh`, whether configured as `gh` or
 * `/usr/local/bin/gh`), never the configured provider — a Linear workspace's
 * `pr-list` falls through to the GitHub script and spends GitHub's budget.
 * Generic transports and custom script paths key by provider instead.
 * Returns null when the concept is disabled or unknown.
 */
export function resolveForgeBackend(concept: string, options?: ForgeCommandOptions): string | null {
  let forgeConfig: ForgeConfig | null;
  try {
    forgeConfig = resolveForgeConfig(options);
  } catch {
    forgeConfig = null;
  }
  const command = getForgeCommand(concept, forgeConfig);
  if (command === null) return null;
  const provider = (forgeConfig?.provider ?? 'github').toLowerCase();
  const executable = extractExecutable(command);
  if (!executable) return provider;
  const base = basename(executable).toLowerCase();
  if (GENERIC_TRANSPORTS.has(base)) return provider;
  if (executable.includes('/') && !FORGE_CLIS.has(base)) return provider;
  return base;
}

/**
 * Execute a forge concept command synchronously.
 *
 * Same as executeForgeCommand but blocks until completion.
 * Use sparingly — prefer the async variant.
 */
export function executeForgeCommandSync(
  concept: string,
  env?: Record<string, string>,
  options?: ForgeCommandOptions,
): unknown | null {
  const forgeConfig = resolveForgeConfig(options);
  const command = getForgeCommand(concept, forgeConfig);

  if (command === null) {
    return null;
  }

  const forgeEnv = buildForgeEnv(forgeConfig);

  try {
    const execEnv = { ...process.env, ...forgeEnv, ...env };
    const maxBuffer = options?.maxBuffer ?? DEFAULT_MAX_BUFFER;
    const stdout = commandLaunch().execShellStringSync(command, {
      cwd: options?.cwd,
      env: execEnv,
      timeout: DEFAULT_TIMEOUT_MS,
      maxBuffer,
      workspaceRoot: options?.workspaceRoot ?? options?.cwd,
      msysPathEnvKeys: PATH_INPUTS,
    });

    return parseOutput(stdout, options?.raw);
  } catch (err: unknown) {
    logDebug(concept, err, true);
    return null;
  }
}

// =============================================================================
// Internal helpers
// =============================================================================

const _knownConceptSet = new Set<string>(KNOWN_CONCEPTS);

/**
 * Concept inputs that carry a local path. Scripts hand them to MSYS tools
 * (`tar -C`), which need POSIX form. Add any new CODEV_* input whose value is a
 * host file-system path; identifiers, URLs and API paths stay out (they must
 * pass through unchanged).
 */
const PATH_INPUTS: readonly string[] = ['CODEV_OUTPUT_DIR'];

/**
 * Build environment variables from non-concept forge config keys.
 * E.g., `forge.linear-team: "ENG"` → `CODEV_LINEAR_TEAM=ENG`.
 */
export function buildForgeEnv(forgeConfig: ForgeConfig | null): Record<string, string> {
  if (!forgeConfig) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(forgeConfig)) {
    if (key === 'provider' || _knownConceptSet.has(key) || value === null) continue;
    const envKey = 'CODEV_' + key.toUpperCase().replace(/-/g, '_');
    result[envKey] = value;
  }
  return result;
}

/** A script file read for its CODEV_* references is read only up to this size. */
const REFERENCE_SCAN_MAX_BYTES = 1024 * 1024;
/**
 * A shell read of a CODEV_* variable: `$CODEV_X`, `${CODEV_X}`, `${CODEV_X:-…}`, `${#CODEV_X}`.
 * A bare name (in a comment, a usage line, a literal argument) is not a read.
 */
const CODEV_EXPANSION = /\$\{?#?(CODEV_[A-Z0-9_]+)/g;

function expandedNames(text: string, into: Set<string>): void {
  for (const match of text.matchAll(CODEV_EXPANSION)) into.add(match[1]);
}

/**
 * The text of `file` when it is a regular file within the scan cap, or null. Opened once and
 * read through that descriptor: no device is opened (a stat comes first), a FIFO swapped in after
 * the stat cannot block the open (O_NONBLOCK) and fails the descriptor's own check, and the read
 * stops at the size checked, so a file that changes meanwhile is skipped rather than read past it.
 */
function readScannableFile(file: string): string | null {
  try {
    const before = statSync(file);
    if (!before.isFile() || before.size > REFERENCE_SCAN_MAX_BYTES) return null;
  } catch {
    return null; // not a file: a program name, a flag
  }
  let fd: number;
  try {
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > REFERENCE_SCAN_MAX_BYTES) return null;
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length !== stat.size) return null; // changed while read
    const content = bytes.subarray(0, length);
    if (content.includes(0)) return null; // a binary
    return content.toString('utf-8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** At most this many files are scanned for one command: the script, what it sources, and theirs. */
const REFERENCE_SCAN_MAX_FILES = 16;

/**
 * The files a `. file` / `source file` line may name. A path with no expansion is taken as
 * written (against `cwd`, as the shell would). The usual idiom names a helper beside the script
 * through an expansion (`"$(dirname "$0")/_lib.sh"`, `"$DIR/lib.sh"`), so each plain name on the
 * line is also looked for in the script's own directory; a name that is no file there adds nothing.
 */
function sourcedFiles(line: string, scriptDir: string, cwd: string): string[] {
  const match = /^\s*(?:\.|source)\s+(.*)$/.exec(line);
  if (!match) return [];
  const files: string[] = [];
  const first = match[1].split(/\s+/)[0].replace(/^["']|["']$/g, '');
  if (first && !/[$`]/.test(first)) files.push(resolve(cwd, first));
  for (const name of match[1].match(/[^\s"'`/$(){};|&]+/g) ?? []) files.push(join(scriptDir, name));
  return files;
}

/**
 * Spec 1229: the CODEV_* variables a concept command reads as shell variables: the expansions in
 * the command line, in each word of it that names a regular text file (the preset's script, or an
 * override's), resolved against `cwd`, and in the files those source (`sourcedFiles`; the Gitea
 * presets read CODEV_REPO in their sourced `_lib.sh`), comment lines skipped. Static and
 * conservative by design: a variable read any other way (a node or python script's own
 * environment API) is not found, so its value is never printed; a commented-out or merely named
 * variable is not counted.
 */
export function referencedForgeNames(command: string, cwd: string): Set<string> {
  const names = new Set<string>();
  expandedNames(command, names);
  const queue = (command.match(/'[^']*'|"[^"]*"|\S+/g) ?? [])
    .map((word) => resolve(cwd, /^(['"]).*\1$/s.test(word) ? word.slice(1, -1) : word));
  const scanned = new Set<string>();
  while (queue.length > 0 && scanned.size < REFERENCE_SCAN_MAX_FILES) {
    const file = queue.shift() as string;
    if (scanned.has(file)) continue;
    const text = readScannableFile(file);
    if (text === null) continue;
    scanned.add(file);
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*#/.test(line)) continue;
      expandedNames(line, names);
      queue.push(...sourcedFiles(line, dirname(file), cwd));
    }
  }
  return names;
}

/**
 * Spec 1229: the forge settings to print beside a concept command a person will paste, and only
 * those. Every non-concept key of the forge configuration becomes a CODEV_* variable when porch
 * runs a concept, and an adopter's key may hold a secret, so a printed command carries only the
 * variables that command reads (`referencedForgeNames`). `given` are the inputs the caller sets
 * itself. A name the command reads that neither the configuration nor the caller sets is returned
 * in `unset`, for the caller to say so rather than print an empty value.
 */
export function forgeEnvForPrintedCommand(
  command: string,
  forgeConfig: ForgeConfig | null,
  cwd: string,
  given: Iterable<string>,
): { env: Record<string, string>; unset: string[] } {
  const configured = buildForgeEnv(forgeConfig);
  const supplied = new Set(given);
  const env: Record<string, string> = {};
  const unset: string[] = [];
  for (const name of [...referencedForgeNames(command, cwd)].sort()) {
    if (supplied.has(name)) continue;
    if (Object.hasOwn(configured, name)) env[name] = configured[name];
    else unset.push(name);
  }
  return { env, unset };
}

/** Parse command stdout: try JSON when raw=false (null on parse failure), raw string otherwise. */
function parseOutput(stdout: string, raw?: boolean): unknown | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;

  if (raw) return trimmed;

  try {
    return JSON.parse(trimmed);
  } catch {
    // Not valid JSON — return null so downstream code doesn't cast a raw
    // string to typed objects (e.g. IssueViewResult, PrListItem[]).
    return null;
  }
}

/** Log concept failure at debug level. */
function logDebug(concept: string, err: unknown, sync = false): void {
  if (process.env.CODEV_DEBUG) {
    const msg = err instanceof Error ? err.message : String(err);
    const suffix = sync ? ' (sync)' : '';
    console.warn(`[forge] concept '${concept}'${suffix} failed: ${msg}`);
  }
}

// =============================================================================
// Convenience helpers
// =============================================================================

/**
 * Get the list of all known concept names.
 */
export function getKnownConcepts(): string[] {
  return Object.keys(getDefaultCommands());
}

/**
 * Get the default command for a concept (ignoring user config).
 * Useful for documentation and doctor checks.
 */
export function getDefaultCommand(concept: string): string | null {
  return getDefaultCommands()[concept] ?? null;
}

/**
 * Validate forge configuration.
 * Returns an array of diagnostic messages.
 * Used by `codev doctor`.
 */
/**
 * Non-concept settings each provider's scripts read, passed through as
 * `CODEV_<KEY>` (see buildForgeEnv). Listed so validation can tell a real
 * setting from a typo'd concept name.
 */
const PROVIDER_SETTINGS: Record<string, readonly string[]> = {
  linear: ['linear-team'],
  jira: ['jira-site', 'jira-project'],
};

function providerOwningSetting(key: string): string | null {
  for (const [provider, settings] of Object.entries(PROVIDER_SETTINGS)) {
    if (settings.includes(key)) return provider;
  }
  return null;
}

export function validateForgeConfig(
  forgeConfig: ForgeConfig,
): { concept: string; status: 'ok' | 'disabled' | 'unknown_concept' | 'empty_command' | 'provider'; message: string }[] {
  const results: { concept: string; status: 'ok' | 'disabled' | 'unknown_concept' | 'empty_command' | 'provider'; message: string }[] = [];

  // Report provider if set
  if (forgeConfig.provider) {
    const providerName = forgeConfig.provider;
    if (getProviderPresets()[providerName]) {
      results.push({ concept: 'provider', status: 'provider', message: `Provider: ${providerName}` });
    } else {
      results.push({ concept: 'provider', status: 'unknown_concept', message: `Unknown provider '${providerName}' (known: ${Object.keys(getProviderPresets()).join(', ')})` });
    }
  }

  for (const [concept, command] of Object.entries(forgeConfig)) {
    if (concept === 'provider') continue; // Already handled above
    if (command === null) {
      results.push({ concept, status: 'disabled', message: `Concept '${concept}' is explicitly disabled` });
    } else if (command === '') {
      results.push({ concept, status: 'empty_command', message: `Concept '${concept}' has an empty command string` });
    } else if (!(concept in getDefaultCommands())) {
      const owner = providerOwningSetting(concept);
      if (owner !== null && owner === forgeConfig.provider?.toLowerCase()) {
        results.push({ concept, status: 'ok', message: `Setting '${concept}': ${command}` });
      } else if (owner !== null) {
        results.push({ concept, status: 'unknown_concept', message: `Setting '${concept}' only applies to provider '${owner}'` });
      } else {
        results.push({ concept, status: 'unknown_concept', message: `Concept '${concept}' is not a known forge concept` });
      }
    } else {
      results.push({ concept, status: 'ok', message: `Concept '${concept}' overridden: ${command}` });
    }
  }

  return results;
}
