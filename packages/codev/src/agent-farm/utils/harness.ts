/**
 * Agent harness abstraction.
 *
 * Encapsulates how different agent CLI tools (Claude, Codex, etc.)
 * handle role/system prompt injection. Built-in providers cover Claude, Codex,
 * and OpenCode. Custom providers can be defined in .codev/config.json.
 *
 * The built-in Gemini CLI harness was retired in Issue #1338 (Google ended
 * consumer-tier Gemini CLI availability on 2026-06-18); selecting it now fails
 * closed with a retirement message instead of resolving a provider. See
 * RETIRED_HARNESSES below.
 *
 * Two integration patterns exist:
 * - Node spawn() call sites: use buildRoleInjection() → returns args + env
 * - Bash script generation: use buildScriptRoleInjection() → returns fragment + env
 *
 * @see codev/specs/591-af-workspace-failure-with-code.md
 */

import { shellEscapeSingleQuote } from '../../lib/shell-quote.js';
import { findLatestSessionId, sessionsWrittenSince, verifySessionOwnership } from './claude-session-discovery.js';
import { buildWorktreeGuardFiles } from './worktree-write-guard.js';
import { OPENCODE_CONFIG_RELPATH } from '../lib/builder-scaffold.js';
import { codexUpdateCheckArgs } from './codex-update-check.js';

// =============================================================================
// Types
// =============================================================================

export interface HarnessProvider {
  /**
   * For Node spawn() call sites (architect.ts, tower-utils.ts).
   * Returns CLI args and env vars to inject the role.
   */
  buildRoleInjection(roleContent: string, roleFilePath: string): {
    args: string[];
    env: Record<string, string>;
  };

  /**
   * For bash script generation (spawn-worktree.ts).
   * Returns a shell fragment to append after the base command,
   * and env vars the caller should export before the command.
   */
  buildScriptRoleInjection(roleContent: string, roleFilePath: string): {
    fragment: string;
    env: Record<string, string>;
  };

  /**
   * Whether this harness can clear its conversation context in-session, without
   * restarting the process (Spec 1273 — `afx refresh`).
   *
   * Optional, and absence means "no": a harness that has not declared support
   * must not be reset, and defaulting to unsupported is the safe direction. Only
   * Claude declares it today (`/clear`), which is why `afx refresh` refuses other
   * harnesses loudly rather than improvising a substitute mechanism.
   */
  supportsContextReset?: boolean;

  /**
   * Optional: the extra args that launch this harness as an INTERACTIVE session
   * whose first user turn is `prompt` (Spec 1797 — the governance bootstrap pass).
   * The caller appends them after the executable and its configured flags.
   *
   * Absence means "unsupported": a harness that has not declared it must not be
   * handed a prompt by guesswork, and callers fall back to writing the prompt to a
   * file with manual instructions. Use `resolveInteractiveTaskLauncher` rather than
   * reading this directly, so an unrecognised command never inherits Claude's form.
   */
  buildInteractiveTaskLaunch?(prompt: string): { args: string[] };

  /**
   * Optional companion to `buildInteractiveTaskLaunch`: given the configured
   * command's flags (every token after the executable), the reason they would
   * stop the prompt from opening an interactive session (a headless flag, a
   * subcommand, a flag that consumes the positional prompt), else undefined.
   */
  interactiveLaunchBlocker?(flags: string[]): string | undefined;

  /**
   * The roles this harness can run (Spec 2178 R4e), which a start on a launch profile checks before
   * anything is created. Absent means both. OpenCode is builder-only: its role injection is a file
   * in an ephemeral worktree.
   */
  serves?: readonly ('builder' | 'architect')[];

  /**
   * Optional: files to write in the worktree before launching the agent.
   * Used by harnesses that rely on file-based configuration (e.g., OpenCode
   * uses opencode.json's instructions field for role injection; Claude uses it
   * to install the worktree write-guard hook — Issue #1018).
   *
   * `worktreePath` is the absolute path to the builder's worktree, needed by
   * harnesses that bake worktree-specific values into generated files.
   */
  getWorktreeFiles?(roleContent: string, roleFilePath: string, worktreePath: string): Array<{
    relativePath: string;
    content: string;
  }>;

  /**
   * Optional (Spec 2041): role injection by files in the agent's working directory, for a
   * harness whose CLI reads its role from there rather than from its arguments (OpenCode's
   * `opencode.json` `instructions`). `roleFileName` is the role file's name in that directory.
   *
   * Only for a directory Codev owns: the Machine Manager's home (`<agent-farm dir>/site-manager/`).
   * Never an architect's workspace, which is the person's repository: that is why OpenCode's
   * `buildRoleInjection` still refuses. A caller that finds this writes the files and passes no
   * role arguments.
   */
  buildDirectoryRoleFiles?(roleFileName: string): Array<{
    relativePath: string;
    content: string;
  }>;

  /**
   * Optional: conversation-session support, for agents whose CLI can pin and
   * resume a session by id (Issue #832). Harnesses that omit this are treated as
   * having no resumable sessions — architects on those agents always spawn fresh
   * and nothing is persisted. Keeps agent-specific session flags out of Tower.
   *
   * This is the stored-UUID mechanism (architect resume): an id is minted at spawn,
   * pinned via `newSessionArgs`, persisted on the architect row, and replayed via
   * `resumeArgs`. It disambiguates siblings sharing one cwd, which `buildResume`
   * (mtime discovery) cannot. The two coexist: `buildResume` serves builder resume
   * and the legacy sole-architect fallback; `session` serves architect stored-UUID resume.
   */
  session?: {
    /** Args to START a new session pinned to `sessionId` (caller merges role injection). */
    newSessionArgs(sessionId: string): string[];
    /** Args to RESUME an existing session by id (caller skips role injection). */
    resumeArgs(sessionId: string): string[];
    /**
     * Optional (Issue #2275): args to resume session `fromId`'s conversation as a copy under the new id
     * `newId`, leaving `fromId` to whatever process holds it. Without it a held session is never resumed.
     */
    forkResumeArgs?(fromId: string, newId: string): string[];
    /**
     * Optional: script-fragment forms of newSessionArgs/resumeArgs for bash
     * script generation (the builder launch loop — Issue #1233), mirroring the
     * dual-form convention of buildRoleInjection/buildScriptRoleInjection and
     * buildResume's args/scriptFragment pair.
     *
     * `idExpr` is a shell expression the caller has already quoted (e.g.
     * `"$codev_session_id"`), NOT a literal id: the generated loop re-mints ids
     * at runtime (clean-exit relaunch, unresumable-session degrade), so the
     * fragment must reference the script's variable rather than bake a value.
     *
     * BOTH must be present for the session-aware loop; a harness providing
     * neither keeps the historical prompt-replay restart loop.
     */
    newSessionScriptFragment?(idExpr: string): string;
    resumeScriptFragment?(idExpr: string): string;
    /**
     * Optional: verify that `sessionId` still has a resumable session on disk
     * for `cwd` before the caller resumes it (Issue #1145). Returns false when
     * the session file is gone (a stored id can outlive its jsonl); callers
     * then spawn fresh instead of baking a broken resume into a restart loop.
     * Harnesses that omit this are trusted as-is.
     */
    verifyOwnership?(sessionId: string, cwd: string, opts?: { homeDir?: string }): boolean;
    /**
     * Optional: the sessions whose transcripts for `cwd` were written at or after
     * `sinceMs` (epoch ms): what a process running in `cwd` since then can be in
     * (Issue #2252). Throws when the store cannot be read. A harness without it
     * cannot say which conversation a running process is in.
     */
    writtenSince?(cwd: string, sinceMs: number, opts?: { homeDir?: string }): string[];
  };

  /**
   * Optional: discover a resumable prior session for the given working dir and
   * return how to resume it — in BOTH forms, mirroring buildRoleInjection /
   * buildScriptRoleInjection:
   *   - args:           Node argv for spawn() call sites (architect launch)
   *   - scriptFragment: shell-escaped fragment for bash script generation (builder)
   * Returns null when no resumable session exists or this harness has no
   * cwd-keyed session store → callers fall back to a fresh launch. Only Claude
   * implements it (store: ~/.claude/projects/<encoded-cwd>/<uuid>.jsonl).
   *
   * Discovery-based (newest jsonl by mtime): used for builder resume
   * (#831/#929) ONLY. Architect launch never discovers — it resumes solely from
   * the stored session id on the workspace-scoped architect row, else spawns
   * fresh (Issue #1145: discovery on a fresh workspace hijacked whatever Claude
   * conversation the user last held in that directory).
   */
  buildResume?(absolutePath: string, opts?: { homeDir?: string }): {
    sessionId: string;
    args: string[];
    scriptFragment: string;
  } | null;

  /**
   * Optional: make the agent report its lifecycle to Tower (Spec 1595), given
   * the absolute path of the installed reporter settings. Covers both launch
   * shapes in one call, like `buildResume`:
   *   - args:           Node argv for spawn() call sites (architect launch, resume)
   *   - scriptFragment: shell-quoted fragment for the generated builder script
   *   - env:            variables the caller exports beside the command
   *
   * Absence means unsupported: the agent's attention state falls back to the
   * PTY-silence heuristic. Only Claude implements it; callers go through
   * `resolveLifecycleReporterInjection`, which installs the files first.
   */
  buildLifecycleReporterInjection?(settingsPath: string): {
    args: string[];
    scriptFragment: string;
    env: Record<string, string>;
  };

  /**
   * Optional (Spec 2410, R4.4): make the agent report its lifecycle by hooks declared on its command
   * line (Codex's `-c` declarations), not by a settings file. Given the arguments a launch adds (the
   * declarations, and `--no-daemon` when Codex takes it) and the variables beside them, returns the
   * same three shapes as `buildLifecycleReporterInjection`. Callers go through
   * `resolveReporterInjection`, which adds them only when the probe and the trust mark allow.
   */
  buildHookDeclarationInjection?(args: readonly string[], env: Record<string, string>): {
    args: string[];
    scriptFragment: string;
    env: Record<string, string>;
  };

  /**
   * Optional (Issue #2417): words every launch of this harness adds right after its command's own,
   * ahead of role, session, reporter and prompt arguments. `command` is the command's words, its
   * program first, which the provider may probe in `cwd`, the folder the launch runs in;
   * `commandText` is the whole command as written, so nothing it already sets is added. Callers go
   * through {@link harnessLaunchArgs}. Only Codex has one today.
   */
  launchArgs?(command: readonly string[], commandText: string, cwd: string): string[];
}

/** Custom harness definition from .codev/config.json */
export interface CustomHarnessConfig {
  roleArgs: string[];
  roleEnv?: Record<string, string>;
  roleScriptFragment: string;
  roleScriptEnv?: Record<string, string>;
}

// =============================================================================
// Interactive launch blocker helpers (Spec 1797)
// =============================================================================

/** The option name of a token, dropping any `=value` suffix (`--resume=x` → `--resume`). */
function flagName(token: string): string {
  const eq = token.indexOf('=');
  if (token.startsWith('-') && eq > 0) return token.slice(0, eq);
  return token;
}

/**
 * The first token in `flags` that names a subcommand, or undefined. Every token is
 * scanned, not just the first non-flag one, because a flag value (`--model
 * gpt-5-codex`) is indistinguishable from a subcommand without the CLI's own
 * option table. The cost is a false positive when a flag VALUE equals a
 * subcommand name, which falls back to the prompt file: the safe direction.
 */
function findSubcommand(flags: string[], subcommands: readonly string[]): string | undefined {
  return flags.find(token => subcommands.includes(token));
}

// =============================================================================
// Built-in providers
// =============================================================================

/**
 * Claude subcommands from `claude --help` (Claude Code 2.1.296, 2026-10-13),
 * including aliases. None of them opens an interactive session with a prompt.
 */
const CLAUDE_SUBCOMMANDS: readonly string[] = [
  'agents', 'attach', 'auth', 'auto-mode', 'doctor', 'gateway', 'import',
  'install', 'logs', 'mcp', 'plugin', 'plugins', 'purge', 'respawn', 'rm',
  'setup-token', 'stop', 'kill', 'ultrareview', 'update', 'upgrade',
];

/**
 * Claude flags that defeat an interactive prompt launch: `-p/--print` runs
 * headless, `--bg/--background` detaches the session, and `-r/--resume` continues
 * an existing conversation instead of starting the task in a fresh one. Matched
 * with or without an `=value` suffix.
 */
const CLAUDE_INTERACTIVE_BLOCKING_FLAGS: readonly string[] = [
  '-p', '--print', '--bg', '--background', '-r', '--resume',
];

export const CLAUDE_HARNESS: HarnessProvider = {
  // Spec 1273: `/clear` empties the conversation while leaving the process — and
  // therefore the --append-system-prompt role below — intact. That is what makes
  // an in-session reset possible here and nowhere else today.
  supportsContextReset: true,
  // Spec 1797: `claude [options] [prompt]` starts an interactive session with the
  // prompt as its first turn (verified against `claude --help`, Claude Code
  // 2.1.296, 2026-10-13). The `--` ends option parsing so a configured variadic
  // or optional-value flag (`--add-dir`, `--mcp-config`, …) cannot swallow the
  // prompt (verified 2026-10-13: `claude -p --add-dir /tmp -- "<prompt>"`).
  buildInteractiveTaskLaunch: (prompt) => ({ args: ['--', prompt] }),
  interactiveLaunchBlocker: (flags) => {
    const flag = flags.find(token => CLAUDE_INTERACTIVE_BLOCKING_FLAGS.includes(flagName(token)));
    if (flag) return `the configured command passes ${flag}, which stops Claude opening an interactive session with the prompt`;
    const subcommand = findSubcommand(flags, CLAUDE_SUBCOMMANDS);
    if (subcommand) return `the configured command runs the claude "${subcommand}" subcommand, which does not start an interactive session with a prompt`;
    return undefined;
  },
  buildRoleInjection: (content, _filePath) => ({
    args: ['--append-system-prompt', content],
    env: {},
  }),
  buildScriptRoleInjection: (_content, filePath) => ({
    fragment: `--append-system-prompt "$(cat '${shellEscapeSingleQuote(filePath)}')"`,
    env: {},
  }),
  buildResume: (absolutePath, opts) => {
    const sessionId = findLatestSessionId(absolutePath, opts);
    if (!sessionId) return null;
    return {
      sessionId,
      args: ['--resume', sessionId],
      scriptFragment: `--resume '${shellEscapeSingleQuote(sessionId)}'`,
    };
  },
  // Spec 1595: the reporter hook set rides on `--settings`, which concatenates
  // with the worktree's settings.local.json, so the write-guard is untouched.
  // Forward slashes keep a Windows path intact under Git Bash (#1658); argv
  // elements reach the process without a shell, so only the fragment is quoted.
  buildLifecycleReporterInjection: (settingsPath) => ({
    args: ['--settings', toShellPath(settingsPath)],
    scriptFragment: `--settings '${shellEscapeSingleQuote(toShellPath(settingsPath))}'`,
    env: {},
  }),
  // Install the worktree write-guard PreToolUse hook (Issue #1018) so a builder
  // cannot silently write outside its worktree (e.g. into the main checkout).
  getWorktreeFiles: (_content, _filePath, worktreePath) =>
    buildWorktreeGuardFiles(worktreePath),
  // Issue #832: Claude pins/resumes a conversation by UUID and stores each session
  // as ~/.claude/projects/<encoded-cwd>/<id>.jsonl.
  session: {
    newSessionArgs: (sessionId) => ['--session-id', sessionId],
    resumeArgs: (sessionId) => ['--resume', sessionId],
    // Issue #2275: the form Claude Code's own background daemon starts a moved conversation with; the new
    // record's derived-from names `fromId`, and `fromId`'s holder is not disturbed (tried on Claude Code).
    forkResumeArgs: (fromId, newId) => ['--resume', fromId, '--fork-session', '--session-id', newId],
    // Issue #1233: script-fragment forms for the builder crash-resume loop.
    // `idExpr` arrives pre-quoted (a shell variable reference, not a literal).
    newSessionScriptFragment: (idExpr) => `--session-id ${idExpr}`,
    resumeScriptFragment: (idExpr) => `--resume ${idExpr}`,
    // Issue #1145: a stored id is only resumed when its jsonl still exists
    // under this cwd's project dir (stale ids degrade to a fresh spawn).
    verifyOwnership: (sessionId, cwd, opts) => verifySessionOwnership(cwd, sessionId, opts),
    writtenSince: (cwd, sinceMs, opts) => sessionsWrittenSince(cwd, sinceMs, opts),
  },
};

/**
 * Every subcommand listed by `codex --help` (codex-cli 0.162.1, 2026-10-13),
 * including aliases, plus `mcp-server` from earlier releases. Each one either
 * runs non-interactively (`exec`/`e`, `review`, …) or reads its own positional
 * args (`resume`, `fork`), so a configured command carrying any of them must not
 * receive a positional prompt.
 */
const CODEX_SUBCOMMANDS: readonly string[] = [
  'agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'mcp-server',
  'plugin', 'app-server', 'remote-control', 'app', 'completion', 'update',
  'doctor', 'sandbox', 'debug', 'apply', 'a', 'resume', 'queue', 'archive',
  'delete', 'migrate-rollouts', 'unarchive', 'fork', 'cloud', 'exec-server',
  'features', 'help',
];

export const CODEX_HARNESS: HarnessProvider = {
  // Spec 1797: `codex [OPTIONS] [PROMPT]` forwards to the interactive CLI with the
  // prompt as the session's first turn (verified against `codex --help`,
  // codex-cli 0.162.1, 2026-10-13). The `--` ends option parsing so a configured
  // multi-value flag (`-i/--image`) cannot swallow the prompt (verified
  // 2026-10-13: `codex exec -i <file> -- "<prompt>"`).
  buildInteractiveTaskLaunch: (prompt) => ({ args: ['--', prompt] }),
  interactiveLaunchBlocker: (flags) => {
    const subcommand = findSubcommand(flags, CODEX_SUBCOMMANDS);
    if (subcommand) return `the configured command runs the codex "${subcommand}" subcommand, which does not start an interactive session with a prompt`;
    return undefined;
  },
  buildRoleInjection: (_content, filePath) => ({
    args: ['-c', `model_instructions_file=${filePath}`],
    env: {},
  }),
  buildScriptRoleInjection: (_content, filePath) => ({
    fragment: `-c model_instructions_file='${shellEscapeSingleQuote(filePath)}'`,
    env: {},
  }),
  // Spec 2410: the declarations are TOML full of `"`, `=`, `{` and `[`; argv elements reach Codex
  // without a shell, and in the launch script each is one single-quoted word.
  buildHookDeclarationInjection: (args, env) => ({
    args: [...args],
    scriptFragment: args.map(arg => `'${shellEscapeSingleQuote(arg)}'`).join(' '),
    env: { ...env },
  }),
  // Issue #2417: no start-up update question, where this Codex takes the key.
  launchArgs: codexUpdateCheckArgs,
};

export const OPENCODE_HARNESS: HarnessProvider = {
  buildRoleInjection: () => {
    throw new Error(
      'OpenCode is only supported as a builder shell, not as an architect shell. ' +
      'OpenCode uses file-based role injection (opencode.json instructions field) ' +
      'which requires an ephemeral worktree. Configure a different shell for ' +
      'the architect (e.g., "claude --dangerously-skip-permissions").',
    );
  },
  buildScriptRoleInjection: () => ({ fragment: '', env: {} }),
  serves: ['builder'],
  getWorktreeFiles: () => opencodeRoleFiles('.builder-role.md'),
  buildDirectoryRoleFiles: (roleFileName) => opencodeRoleFiles(roleFileName),
};

/** OpenCode's role injection: an `opencode.json` whose `instructions` name the role file. */
function opencodeRoleFiles(roleFileName: string): Array<{ relativePath: string; content: string }> {
  return [{
    relativePath: OPENCODE_CONFIG_RELPATH,
    content: JSON.stringify({ instructions: [roleFileName] }, null, 2) + '\n',
  }];
}

/**
 * Exported for Spec 1273: `afx refresh` identifies a running builder's harness from
 * its launch script and must check `supportsContextReset` before typing into the
 * terminal. It needs the name→provider map, not just the workspace default.
 */
export const BUILTIN_HARNESSES: Record<string, HarnessProvider> = {
  claude: CLAUDE_HARNESS,
  codex: CODEX_HARNESS,
  opencode: OPENCODE_HARNESS,
};

/**
 * The built-in provider for `name`, or `undefined` when `name` is not a built-in
 * harness. Uses an own-property check — the same guard `isRetiredHarness` gives
 * `RETIRED_HARNESSES` — so inherited Object members (`constructor`, `toString`,
 * `hasOwnProperty`, `valueOf`, …) on a *user-controlled* name are never misread as
 * a provider. A bare `BUILTIN_HARNESSES[name]` for `name = 'constructor'` returns
 * `Object`'s constructor (a truthy function), which a `if (builtin) return builtin`
 * check would then hand back as a bogus "provider" that TypeErrors at the first
 * `buildRoleInjection` call. The name reaches here straight from config
 * (`shell.builderHarness` / a builder launch script), so the key is untrusted.
 */
export function getBuiltinHarness(name: string): HarnessProvider | undefined {
  return Object.prototype.hasOwnProperty.call(BUILTIN_HARNESSES, name)
    ? BUILTIN_HARNESSES[name]
    : undefined;
}

/**
 * Issue #2417: the words a launch on `harness`, run in folder `cwd`, adds right after `command`
 * (argv, or a shell line whose program is its first word), or none when the harness has none to
 * add. A shell line is split on white space, as the launch paths split it: a program path with a
 * space in it is probed by its first part, which does not start, so it gets no key. A shell line
 * that sets variables first (`PATH=… codex`) gets none, unprobed: a probe without them might ask
 * another Codex than the one the line starts.
 */
export function harnessLaunchArgs(harness: HarnessProvider, command: readonly string[] | string, cwd: string): string[] {
  if (!harness.launchArgs) return [];
  const words = typeof command === 'string' ? command.trim().split(/\s+/) : command;
  if (!words[0]) return [];
  if (typeof command === 'string' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) return [];
  return harness.launchArgs(words, words.join(' '), cwd);
}

// =============================================================================
// Retired harnesses
// =============================================================================

/**
 * Built-in harness names Codev no longer supports, each mapped to the
 * explanation shown when a user still selects it.
 *
 * A retired name is intercepted on *every* `resolveHarness` exit — the explicit
 * path and the command auto-detect path — so it fails loudly and closed rather
 * than silently falling back to Claude (the Issue #929 mis-injection class) or
 * returning `undefined` (a `BUILTIN_HARNESSES[name]` miss → downstream
 * TypeError). See `resolveHarness` and Issue #1338.
 *
 * Escape hatch: a user who retains access to a retired CLI (e.g. an
 * enterprise/API-key Gemini subscription) can still wire it as a *custom*
 * harness in .codev/config.json — the retirement targets the built-in name,
 * not a user's own definition.
 */
export const RETIRED_HARNESSES: Record<string, string> = {
  gemini:
    'The built-in Gemini CLI harness is retired. Google ended Gemini CLI ' +
    'availability for consumer accounts (free, Pro, and Ultra tiers) on ' +
    '2026-06-18, so it no longer works for most users. Use a supported harness ' +
    'instead: claude, codex, or opencode. If you still have Gemini CLI access ' +
    '(a Standard/Enterprise subscription or API-key auth), define a custom ' +
    'harness named "gemini" in .codev/config.json under the "harness" section ' +
    'and select it explicitly with shell.builderHarness / shell.architectHarness ' +
    '— a bare auto-detected "gemini" command stays retired. See issue #1338.',
};

/**
 * Whether `name` is a retired built-in harness. Uses an own-property check so
 * inherited Object keys (`constructor`, `toString`, …) are never misread as
 * retired.
 */
export function isRetiredHarness(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(RETIRED_HARNESSES, name);
}

/**
 * The retirement explanation for `name`, or `undefined` when `name` is not a
 * retired harness.
 */
export function getRetirement(name: string): string | undefined {
  return isRetiredHarness(name) ? RETIRED_HARNESSES[name] : undefined;
}

/**
 * Error thrown when a retired harness name is selected. A distinct type lets a
 * caller scope a `catch` to the retirement — return a safe default, or abort a
 * spawn before it creates state — and rethrow every other error unchanged. Used
 * by the spawn pre-flight and the Tower-side `siblingRegistrationIsLive`
 * predicate (Issue #1338). `harnessName` is the retired name that triggered it.
 */
export class RetiredHarnessError extends Error {
  constructor(public readonly harnessName: string, message: string) {
    super(message);
    this.name = 'RetiredHarnessError';
  }
}

/**
 * Throw the consistent retirement error for retired harness `name`. Returns
 * `never` so callers can use it as a resolver exit on any branch and keep one
 * identical message regardless of which path selected the retired name.
 */
export function throwRetired(name: string): never {
  throw new RetiredHarnessError(name, getRetirement(name) ?? `The "${name}" harness is retired.`);
}

// =============================================================================
// Template expansion
// =============================================================================

/**
 * Expand template variables in a string.
 * ${ROLE_FILE} → roleFilePath, ${ROLE_CONTENT} → roleContent.
 * Unknown ${...} variables are left unexpanded (makes typos visible).
 */
function expandTemplateVars(template: string, roleContent: string, roleFilePath: string): string {
  // Use replacer functions to avoid $& / $' / $` interpretation in replacement strings
  return template
    .replace(/\$\{ROLE_FILE\}/g, () => roleFilePath)
    .replace(/\$\{ROLE_CONTENT\}/g, () => roleContent);
}

/**
 * A path as bash must see it: forward slashes, so a Windows path
 * (`C:\Users\a b\...`) is never eaten by backslash processing under Git Bash
 * (#1658). Node and Claude accept forward slashes on every platform.
 */
export function toShellPath(path: string): string {
  return path.replace(/\\/g, '/');
}

// =============================================================================
// Custom harness provider
// =============================================================================

/**
 * Build a HarnessProvider from a custom config definition.
 * Template variables (${ROLE_FILE}, ${ROLE_CONTENT}) are expanded at call time.
 */
export function buildCustomHarnessProvider(config: CustomHarnessConfig): HarnessProvider {
  return {
    buildRoleInjection: (content, filePath) => ({
      args: config.roleArgs.map(arg => expandTemplateVars(arg, content, filePath)),
      env: Object.fromEntries(
        Object.entries(config.roleEnv ?? {}).map(
          ([k, v]) => [k, expandTemplateVars(v, content, filePath)],
        ),
      ),
    }),
    buildScriptRoleInjection: (content, filePath) => ({
      fragment: expandTemplateVars(config.roleScriptFragment, content, filePath),
      env: Object.fromEntries(
        Object.entries(config.roleScriptEnv ?? {}).map(
          ([k, v]) => [k, expandTemplateVars(v, content, filePath)],
        ),
      ),
    }),
  };
}

// =============================================================================
// Validation
// =============================================================================

/**
 * Validate a custom harness config entry.
 * Throws a descriptive error if required fields are missing or wrong type.
 */
export function validateCustomHarnessConfig(name: string, config: unknown): CustomHarnessConfig {
  if (typeof config !== 'object' || config === null) {
    throw new Error(`Harness "${name}": expected an object, got ${typeof config}`);
  }

  const obj = config as Record<string, unknown>;

  if (!Array.isArray(obj.roleArgs)) {
    throw new Error(`Harness "${name}": missing required field "roleArgs" (must be a string array)`);
  }
  if (!obj.roleArgs.every((a: unknown) => typeof a === 'string')) {
    throw new Error(`Harness "${name}": "roleArgs" must contain only strings`);
  }

  if (typeof obj.roleScriptFragment !== 'string') {
    throw new Error(`Harness "${name}": missing required field "roleScriptFragment" (must be a string)`);
  }

  if (obj.roleEnv !== undefined) {
    if (typeof obj.roleEnv !== 'object' || obj.roleEnv === null) {
      throw new Error(`Harness "${name}": "roleEnv" must be an object if provided`);
    }
    for (const [k, v] of Object.entries(obj.roleEnv as Record<string, unknown>)) {
      if (typeof v !== 'string') {
        throw new Error(`Harness "${name}": "roleEnv.${k}" must be a string, got ${typeof v}`);
      }
    }
  }

  if (obj.roleScriptEnv !== undefined) {
    if (typeof obj.roleScriptEnv !== 'object' || obj.roleScriptEnv === null) {
      throw new Error(`Harness "${name}": "roleScriptEnv" must be an object if provided`);
    }
    for (const [k, v] of Object.entries(obj.roleScriptEnv as Record<string, unknown>)) {
      if (typeof v !== 'string') {
        throw new Error(`Harness "${name}": "roleScriptEnv.${k}" must be a string, got ${typeof v}`);
      }
    }
  }

  return obj as unknown as CustomHarnessConfig;
}

// =============================================================================
// Auto-detection
// =============================================================================

/**
 * Detect harness type from a command string by extracting the basename of the
 * first token and matching against known CLI names.
 * Returns undefined if no match (caller decides what to do).
 *
 * Spec 1658: a Windows command is a backslash path, often quoted because it
 * sits under `Program Files`, so a leading double-quoted path is one token and
 * both separators end a directory. Matching the whole path would let a
 * directory name (`C:\Users\claude\...\codex.exe`) decide the harness.
 */
export function detectHarnessFromCommand(command: string): string | undefined {
  const trimmed = command.trim();
  let firstToken = trimmed.split(/\s+/)[0];
  const quoted = /^"([^"]+)"/.exec(trimmed);
  if (quoted) firstToken = quoted[1];
  if (!firstToken) return undefined;

  // Extract basename (handles full paths like /opt/homebrew/bin/codex and C:\tools\codex.exe)
  const basename = firstToken.split(/[\\/]/).pop() || firstToken;

  if (basename.includes('claude')) return 'claude';
  if (basename.includes('codex')) return 'codex';
  if (basename.includes('gemini')) return 'gemini';
  if (basename.includes('opencode')) return 'opencode';

  return undefined;
}

// =============================================================================
// Resolution
// =============================================================================

/**
 * Resolve a harness name to a HarnessProvider.
 *
 * Resolution order:
 * 1. Explicit harnessName → built-in provider, else custom provider
 * 2. Retired name → throw the retirement error (fail closed). A same-named
 *    custom harness still wins for an *explicit* name (the escape hatch), but an
 *    auto-detected retired command is always retired — auto-detection never
 *    consults custom harnesses (Issue #1338).
 * 3. Auto-detect from command string basename (if command provided)
 * 4. Default to claude (backward compatible)
 *
 * Throws if harnessName is retired, or is set but doesn't match any provider.
 */
export function resolveHarness(
  harnessName: string | undefined,
  customHarnesses?: Record<string, CustomHarnessConfig>,
  command?: string,
): HarnessProvider {
  // Explicit harness name takes priority
  if (harnessName) {
    // Own-property lookup: `harnessName` is user-controlled, so a bare index could
    // return an inherited Object member (`constructor`, …) as a bogus provider.
    const builtin = getBuiltinHarness(harnessName);
    if (builtin) return builtin;

    if (customHarnesses && harnessName in customHarnesses) {
      return buildCustomHarnessProvider(customHarnesses[harnessName]);
    }

    // A retired name with no custom override fails closed with a clear message.
    // Checked after the custom lookup so an explicit custom `gemini` (the
    // escape hatch for retained enterprise/API-key access) still resolves.
    if (isRetiredHarness(harnessName)) throwRetired(harnessName);

    const knownNames = Object.keys(BUILTIN_HARNESSES);
    const customNames = customHarnesses ? Object.keys(customHarnesses) : [];
    const allNames = [...knownNames, ...customNames];

    throw new Error(
      `Unknown harness "${harnessName}". ` +
      `Available harnesses: ${allNames.join(', ') || '(none)'}. ` +
      `Configure a custom harness in .codev/config.json under the "harness" section.`,
    );
  }

  // Auto-detect from command basename
  if (command) {
    const detected = detectHarnessFromCommand(command);
    if (detected) {
      // Intercept a retired detected name BEFORE the BUILTIN_HARNESSES lookup:
      // it must never return undefined (removed registry entry) nor fall through
      // to the Claude default below (the #929 silent-mismatch class). Auto-detect
      // resolves the built-in namespace only, so a detected `gemini` is retired
      // even when a custom `gemini` exists.
      if (isRetiredHarness(detected)) throwRetired(detected);
      return BUILTIN_HARNESSES[detected];
    }
  }

  // Default to claude
  return CLAUDE_HARNESS;
}

// =============================================================================
// Interactive task launch (Spec 1797)
// =============================================================================

/**
 * How to launch the configured agent interactively with an initial task prompt,
 * or why that is not possible. Unsupported is never an error: the caller falls
 * back to writing the prompt to a file and printing manual instructions.
 */
export type InteractiveTaskLauncher =
  | {
      supported: true;
      harnessName: string;
      /** Executable, configured flags, then the harness's prompt args. */
      buildLaunch(prompt: string): { executable: string; args: string[] };
    }
  | { supported: false; reason: string };

/** Split a configured command the way `afx architect` does (or take the array form). */
function tokenizeCommand(command: string | string[]): string[] {
  if (Array.isArray(command)) return command.filter(token => token.length > 0);
  return command.trim().split(/\s+/).filter(token => token.length > 0);
}

/**
 * Resolve how to launch `command` interactively with an initial task prompt.
 *
 * Supported only when the harness is identified POSITIVELY as a built-in that
 * declares `buildInteractiveTaskLaunch`: an explicit `harnessName`, or
 * `detectHarnessFromCommand(command)`. `resolveHarness`'s fall-through to Claude
 * for an unrecognised command is treated as unsupported, so `aider …` never
 * receives Claude's positional prompt. Custom harnesses, OpenCode, retired names
 * and unknown names resolve to unsupported with a reason; nothing here throws.
 */
export function resolveInteractiveTaskLauncher(
  command: string | string[],
  harnessName: string | undefined,
  customHarnesses?: Record<string, CustomHarnessConfig>,
): InteractiveTaskLauncher {
  const tokens = tokenizeCommand(command);
  if (tokens.length === 0) {
    return { supported: false, reason: 'no agent command is configured' };
  }
  const [executable, ...flags] = tokens;

  const name = harnessName || detectHarnessFromCommand(executable);
  if (!name) {
    return {
      supported: false,
      reason: `the harness for "${executable}" is not recognised, so its interactive prompt form is unknown`,
    };
  }

  let provider: HarnessProvider;
  try {
    provider = resolveHarness(harnessName, customHarnesses, executable);
  } catch (err) {
    return { supported: false, reason: (err as Error).message };
  }

  // A custom harness that shadows a built-in name is still the user's own
  // definition, which declares no interactive launch.
  if (provider !== getBuiltinHarness(name) || !provider.buildInteractiveTaskLaunch) {
    return {
      supported: false,
      reason: `the "${name}" harness does not support launching an interactive session with a prompt`,
    };
  }

  const blocker = provider.interactiveLaunchBlocker?.(flags);
  if (blocker) return { supported: false, reason: blocker };

  const buildPromptArgs = provider.buildInteractiveTaskLaunch;
  return {
    supported: true,
    harnessName: name,
    buildLaunch: (prompt) => ({
      executable,
      args: [...flags, ...buildPromptArgs(prompt).args],
    }),
  };
}
