/**
 * What the codex reviewer starts without (#2021).
 *
 * The codex lane's sandbox makes files read-only. It does not cover the other tools a Codex process
 * starts with: the apps of the signed-in ChatGPT account, enabled plugins, and every configured MCP
 * server. A reviewer needs none of them, so it starts with apps and plugins off and with no MCP
 * server from any config layer, the project layer included.
 *
 * Everything here is per-process `--config`, passed through the SDK. The user's Codex home and
 * config files are never written, copied or linked. What the bundled Codex CLI (0.167.0) offers,
 * read from its source:
 * - `features.apps=false` keeps the account's apps out of the session.
 * - `features.plugins=false` is the general plugin switch: the plugin manager loads no plugin.
 * - Configured MCP servers have no general switch. Config layers merge table by table, so
 *   `mcp_servers={}` removes nothing. Each server is disabled by name instead. The names come from
 *   `codex mcp list --json`, run by the same binary in the thread's working directory so a
 *   project-layer server is caught. The listing starts no stdio server and runs no headers helper.
 *   It may contact a configured HTTP server for its auth status.
 * - `web_search` is left alone: it follows the user's own Codex settings (owner decision).
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CodexOptions } from '@openai/codex-sdk';
import { excerpt } from '../../lib/claude-cli.js';
import { shellEscapeSingleQuote } from '../../lib/shell-quote.js';
import { hostPlatform } from '../../lib/platform.js';

type CodexConfig = NonNullable<CodexOptions['config']>;

/** Codex features the reviewer starts with turned off, whatever the user's Codex config says. */
export const CODEX_REVIEW_FEATURES = { apps: false, plugins: false } as const;

/** How long `codex mcp list` may take before the codex lane fails. */
export const CODEX_MCP_LIST_TIMEOUT_MS = 30_000;

/** A codex binary as a command line, for running it outside the SDK: `command ...args <subcommand>`. */
export interface CodexLaunch {
  command: string;
  args: string[];
}

/**
 * A server name that `mcp_servers.<name>.enabled=false` addresses exactly. Codex splits an
 * override on its first `=`, trims the key and splits it on `.`, so a name holding `=`, `.` or
 * outer whitespace would address another key. This is Codex's own name alphabet without `.`.
 */
const OVERRIDE_SAFE_SERVER_NAME = /^[A-Za-z0-9_\-:@/]+$/;

function assertOverrideSafe(name: string): void {
  if (!OVERRIDE_SAFE_SERVER_NAME.test(name)) {
    throw new Error(
      `The codex lane cannot disable the MCP server ${excerpt(name)}: a --config override can only ` +
      `name a server whose name has letters, digits and - _ : @ / in it. Rename the server in your ` +
      `Codex config, or remove it, to run a codex review.`
    );
  }
}

/** The listing's argv after `launch.command`: the binary, the reviewer's features, `mcp list --json`. */
export function codexMcpListArgs(launch: CodexLaunch): string[] {
  const features = Object.entries(CODEX_REVIEW_FEATURES).flatMap(([name, on]) => ['-c', `features.${name}=${on}`]);
  return [...launch.args, ...features, 'mcp', 'list', '--json'];
}

/**
 * `arg` as a pasted command passes it, literally: in POSIX single quotes, or on Windows in
 * PowerShell's, where nothing inside is expanded either. A plain argument stays bare.
 */
function quoteForShell(arg: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return /^[\w%+=:./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "''")}'`;
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${shellEscapeSingleQuote(arg)}'`;
}

/**
 * The listing as a command to run by hand in `workspaceRoot`: a POSIX shell line, or a PowerShell
 * one on Windows. Every path is quoted so that nothing in it is expanded when it is pasted.
 */
export function codexMcpListByHand(
  launch: CodexLaunch,
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const command = [launch.command, ...codexMcpListArgs(launch)].map((arg) => quoteForShell(arg, platform)).join(' ');
  const dir = quoteForShell(workspaceRoot, platform);
  return platform === 'win32' ? `Set-Location -LiteralPath ${dir}; & ${command}` : `cd ${dir} && ${command}`;
}

/**
 * Why the listing failed, never quoting what it printed: a config error can echo a line of the
 * user's Codex config, as the listing itself carries each server's env. The command to run by hand
 * shows the rest.
 */
function describeListFailure(err: unknown): string {
  const e = err as { code?: unknown; signal?: unknown; status?: unknown };
  if (e.code === 'ETIMEDOUT') return `no answer within ${CODEX_MCP_LIST_TIMEOUT_MS / 1000}s`;
  if (typeof e.code === 'string') return e.code;
  if (typeof e.signal === 'string') return `killed by ${e.signal}`;
  if (typeof e.status === 'number') return `exit ${e.status}`;
  return 'the command did not run';
}

/**
 * The server names in `codex mcp list --json` output. Only the names leave this function. The
 * output is never quoted back, because each entry also carries the server's command, env and headers.
 */
export function parseCodexMcpList(stdout: string): string[] {
  let entries: unknown;
  try {
    entries = JSON.parse(stdout);
  } catch {
    throw new Error(`\`codex mcp list --json\` printed ${stdout.length} bytes that are not JSON.`);
  }
  if (!Array.isArray(entries)) {
    throw new Error('`codex mcp list --json` printed JSON that is not a list of servers.');
  }
  return entries.map((entry) => {
    const name = typeof entry === 'object' && entry !== null ? (entry as { name?: unknown }).name : undefined;
    if (typeof name !== 'string') {
      throw new Error('`codex mcp list --json` printed a server entry without a string name.');
    }
    assertOverrideSafe(name);
    return name;
  });
}

/**
 * The names of the MCP servers a codex review would start: `codex mcp list --json`, run by the
 * thread's binary in the thread's working directory. Fails on a timeout, a non-zero exit or output
 * it cannot read, with the command to run by hand. The lane never starts a review without the list.
 */
export function listCodexMcpServers(launch: CodexLaunch, workspaceRoot: string): string[] {
  const args = codexMcpListArgs(launch);
  const byHand = `To see why, run: ${codexMcpListByHand(launch, workspaceRoot)}`;
  const refusal = 'so the codex lane cannot disable them and does not start the review.';
  let stdout: string;
  try {
    stdout = execFileSync(launch.command, args, {
      cwd: workspaceRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: CODEX_MCP_LIST_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    throw new Error(
      `Cannot list the MCP servers a codex review would start (${describeListFailure(err)}), ${refusal}\n${byHand}`
    );
  }
  try {
    return parseCodexMcpList(stdout);
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)} The listing failed, ${refusal}\n${byHand}`);
  }
}

/**
 * The Windows sandbox selection the reviewer gets when the user has none (#2037).
 *
 * On Windows, Codex starts commands in read-only mode only under a selected Windows sandbox. With
 * none, every command is refused ("blocked by policy") and the reviewer reads nothing. `unelevated`
 * is the selection that needs no admin setup: `elevated` needs a one-time admin step and `mxc` is
 * gated by machine requirements. Provisional until verified on a native Windows host.
 */
export const CODEX_DEFAULT_WINDOWS_SANDBOX = 'unelevated';

/**
 * TEST-ONLY switch: `CODEV_CODEX_WINDOWS_SANDBOX=off` skips the default Windows sandbox selection,
 * so the Windows check for #2037 can reproduce a blind run on purpose. It does not touch the
 * blind-run rule (codex-commands.ts): a review that cannot read the workspace still fails. Not a
 * user setting; a user who wants another selection sets `[windows] sandbox` in their Codex config.
 */
export const CODEX_WINDOWS_SANDBOX_TEST_SWITCH = 'CODEV_CODEX_WINDOWS_SANDBOX';

/** Where the reviewer's Windows sandbox selection comes from. */
export type WindowsSandboxChoice =
  /** Not Windows: Codex's own platform sandbox applies, nothing to select. */
  | { kind: 'not-windows' }
  /** The user's Codex config selects one (or might: the scan errs toward this). Left alone. */
  | { kind: 'user'; source: string }
  /** No user selection: the lane passes `CODEX_DEFAULT_WINDOWS_SANDBOX`. */
  | { kind: 'default'; mode: string }
  /** The test-only switch is set: nothing is passed. */
  | { kind: 'test-switch-off' };

/** Keys Codex reads as a Windows sandbox selection: `windows.sandbox` and the legacy feature flags. */
const LEGACY_WINDOWS_SANDBOX_FEATURES = ['experimental_windows_sandbox', 'elevated_windows_sandbox'];

/** A TOML key path as written (`a.b`, `"a".b`), with quotes and spaces removed. */
function normalizeKeyPath(raw: string): string[] {
  return raw.split('.').map((part) => part.trim().replace(/^["']|["']$/g, ''));
}

/**
 * Whether one Codex config file's text selects a Windows sandbox, read line by line (the repo has
 * no TOML parser, and this needs one key). It errs toward "selected": anything it cannot read with
 * certainty, such as an inline `windows = { ... }` table, counts as a selection, so the user's own
 * config is never overridden by mistake.
 *
 * A selection under `[profiles.<name>...]` counts only when `<name>` is the active profile (the
 * root `profile = "<name>"` key): the reviewer runs with no `--profile`, so an inactive profile's
 * selection does not apply, and counting it would withhold the default and leave the reviewer blind.
 */
export function configTextSelectsWindowsSandbox(text: string): boolean {
  let table: string[] = [];
  let activeProfile: string | null = null;
  const selectionScopes: Array<string | null> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s+/, '');
    if (line === '' || line.startsWith('#')) continue;
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?/.exec(line);
    if (header) {
      table = normalizeKeyPath(header[1]);
      continue;
    }
    const assignment = /^([A-Za-z0-9_\-."' ]+?)\s*=\s*(.*)$/.exec(line);
    if (!assignment) continue;
    const keyPath = [...table, ...normalizeKeyPath(assignment[1])];
    const value = assignment[2].trim();
    if (keyPath.length === 1 && keyPath[0] === 'profile') {
      activeProfile = value.replace(/\s+#.*$/, '').replace(/^["']|["']$/g, '');
      continue;
    }
    const last = keyPath[keyPath.length - 1];
    const parent = keyPath[keyPath.length - 2];
    const selects = (last === 'sandbox' && parent === 'windows')
      || (last === 'windows' && value.startsWith('{'))
      || LEGACY_WINDOWS_SANDBOX_FEATURES.includes(last);
    if (!selects) continue;
    selectionScopes.push(keyPath[0] === 'profiles' && keyPath.length > 2 ? keyPath[1] : null);
  }
  return selectionScopes.some((scope) => scope === null || scope === activeProfile);
}

/** The Codex config files whose Windows selection the reviewer would inherit: user, then project. */
export function codexConfigFiles(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const codexHome = env.CODEX_HOME && env.CODEX_HOME.trim() !== ''
    ? env.CODEX_HOME
    : path.join(os.homedir(), '.codex');
  return [path.join(codexHome, 'config.toml'), path.join(workspaceRoot, '.codex', 'config.toml')];
}

/**
 * The reviewer's Windows sandbox selection: the user's own if their Codex config has one, else
 * `CODEX_DEFAULT_WINDOWS_SANDBOX`. A config file that exists but cannot be read counts as a
 * selection. Managed (admin) requirements still win inside Codex over any `--config` override.
 */
export function resolveWindowsSandboxChoice(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = hostPlatform(),
): WindowsSandboxChoice {
  if (platform !== 'win32') return { kind: 'not-windows' };
  if (env[CODEX_WINDOWS_SANDBOX_TEST_SWITCH] === 'off') return { kind: 'test-switch-off' };
  for (const file of codexConfigFiles(workspaceRoot, env)) {
    if (!fs.existsSync(file)) continue;
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf-8');
    } catch {
      return { kind: 'user', source: file };
    }
    if (configTextSelectsWindowsSandbox(text)) return { kind: 'user', source: file };
  }
  return { kind: 'default', mode: CODEX_DEFAULT_WINDOWS_SANDBOX };
}

/**
 * The SDK's `config` for a review: the role file, the features off, each listed MCP server
 * disabled, and on Windows the default sandbox selection when the user has none. The SDK flattens
 * it into `--config` overrides. Every name is checked again here, so no caller can pass one that
 * would address another key.
 */
export function buildCodexReviewConfig(
  instructionsFile: string,
  mcpServerNames: readonly string[],
  windowsSandbox: WindowsSandboxChoice = { kind: 'not-windows' },
): CodexConfig {
  mcpServerNames.forEach(assertOverrideSafe);
  return {
    model_instructions_file: instructionsFile,
    features: { ...CODEX_REVIEW_FEATURES },
    ...(mcpServerNames.length > 0 && {
      mcp_servers: Object.fromEntries(mcpServerNames.map((name) => [name, { enabled: false }])),
    }),
    ...(windowsSandbox.kind === 'default' && { windows: { sandbox: windowsSandbox.mode } }),
  };
}

/** The isolation line's Windows part, or nothing off Windows. */
function describeWindowsSandbox(choice: WindowsSandboxChoice): string {
  switch (choice.kind) {
    case 'not-windows':
      return '';
    case 'user':
      return `, windows sandbox from your config (${choice.source})`;
    case 'default':
      return `, windows sandbox ${choice.mode} (default)`;
    case 'test-switch-off':
      return `, windows sandbox not selected (${CODEX_WINDOWS_SANDBOX_TEST_SWITCH}=off, test only)`;
  }
}

/** The `[CODEX] isolation:` line: what the reviewer starts without, and its Windows sandbox. */
export function describeCodexIsolation(
  disabledMcpServers: number,
  windowsSandbox: WindowsSandboxChoice = { kind: 'not-windows' },
): string {
  const servers = `${disabledMcpServers} user MCP server${disabledMcpServers === 1 ? '' : 's'}`;
  return `[CODEX] isolation: apps off, plugins off, ${servers} disabled${describeWindowsSandbox(windowsSandbox)}`;
}

// ── The sandboxed read (#2037) ─────────────────────────────────────────────────────────────────
//
// One read of a workspace file under `codex sandbox`, with no model call and the review's own
// `--config` overrides. It decides whether a code review that ran no command was blind (the
// sandbox cannot read) or not, and `codev doctor` runs the same check on Windows.

/** How long the sandboxed read may take. */
export const CODEX_SANDBOX_PROBE_TIMEOUT_MS = 30_000;

/** The outcome of the sandboxed read. */
export type CodexSandboxProbe =
  | { ok: true; file: string }
  /** The read ran and failed: the sandbox refused it, or the file could not be read under it. */
  | { ok: false; kind: 'denied'; file: string; detail: string }
  /** The read could not be run at all (no file to read, timeout, binary error). */
  | { ok: false; kind: 'could-not-run'; file: string | null; detail: string };

/** `--config` overrides as `-c key=value` pairs, flattened the way the SDK flattens them. */
export function codexConfigArgs(config: CodexConfig): string[] {
  const args: string[] = [];
  const walk = (value: unknown, prefix: string): void => {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (child !== undefined) walk(child, prefix ? `${prefix}.${key}` : key);
      }
      return;
    }
    const rendered = typeof value === 'string' ? JSON.stringify(value) : String(value);
    args.push('-c', `${prefix}=${rendered}`);
  };
  walk(config, '');
  return args;
}

/**
 * The first regular file at the workspace root, by name: what the sandboxed read reads. A file
 * whose name does not start with a dot comes first, so the read does not touch `.env` and the like
 * when an ordinary file is there. Its content is discarded either way.
 */
export function pickProbeFile(workspaceRoot: string): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(workspaceRoot).sort();
  } catch {
    return null;
  }
  const ordered = [...names.filter((n) => !n.startsWith('.')), ...names.filter((n) => n.startsWith('.'))];
  for (const name of ordered) {
    try {
      if (fs.statSync(path.join(workspaceRoot, name)).isFile()) return name;
    } catch {
      // A file that vanished or cannot be stat'ed is no use as a probe target.
    }
  }
  return null;
}

/** The read command for this platform: `cat` on POSIX, `cmd /c type` on Windows. */
function readCommand(file: string, platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['cmd', '/c', 'type', file] : ['cat', file];
}

/**
 * The built-in permission profile matching the review thread's `sandboxMode: 'read-only'`. Named
 * explicitly so the user's own `default_permissions` cannot change what the read tests. Codex
 * 0.167.0 also requires a profile for `-C`.
 */
export const CODEX_READ_ONLY_PROFILE = ':read-only';

/**
 * The probe's argv after `launch.command`: the binary, `sandbox` under the read-only profile, the
 * review's overrides (without the role file, which a read does not use), the workspace as cwd,
 * then the read.
 */
export function codexSandboxReadArgs(
  launch: CodexLaunch,
  workspaceRoot: string,
  reviewConfig: CodexConfig,
  file: string,
  platform: NodeJS.Platform = hostPlatform(),
): string[] {
  const { model_instructions_file: _role, ...overrides } = reviewConfig as Record<string, unknown>;
  return [
    ...launch.args,
    'sandbox',
    '-P', CODEX_READ_ONLY_PROFILE,
    ...codexConfigArgs(overrides as CodexConfig),
    '-C', workspaceRoot,
    '--',
    ...readCommand(file, platform),
  ];
}

/** The probe as a command to paste, like `codexMcpListByHand`. */
export function codexSandboxReadByHand(
  launch: CodexLaunch,
  workspaceRoot: string,
  reviewConfig: CodexConfig,
  file: string,
  platform: NodeJS.Platform = hostPlatform(),
): string {
  return [launch.command, ...codexSandboxReadArgs(launch, workspaceRoot, reviewConfig, file, platform)]
    .map((arg) => quoteForShell(arg, platform))
    .join(' ');
}

/** The first non-empty line of a failed read's stderr, bounded. */
function firstLine(text: unknown): string {
  const line = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '');
  return line ? excerpt(line) : '';
}

/** Run the sandboxed read once. Never throws: every outcome is a `CodexSandboxProbe`. */
export function probeCodexSandboxRead(
  launch: CodexLaunch,
  workspaceRoot: string,
  reviewConfig: CodexConfig,
  platform: NodeJS.Platform = hostPlatform(),
): CodexSandboxProbe {
  const file = pickProbeFile(workspaceRoot);
  if (file === null) {
    return { ok: false, kind: 'could-not-run', file: null, detail: `no file at ${workspaceRoot} to read` };
  }
  try {
    execFileSync(launch.command, codexSandboxReadArgs(launch, workspaceRoot, reviewConfig, file, platform), {
      cwd: workspaceRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: CODEX_SANDBOX_PROBE_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, file };
  } catch (err) {
    const e = err as { code?: unknown; signal?: unknown; status?: unknown; stderr?: unknown };
    if (typeof e.status === 'number') {
      const detail = firstLine(e.stderr) || `exit ${e.status}`;
      return { ok: false, kind: 'denied', file, detail };
    }
    return { ok: false, kind: 'could-not-run', file, detail: describeProbeFailure(e) };
  }
}

function describeProbeFailure(e: { code?: unknown; signal?: unknown }): string {
  if (e.code === 'ETIMEDOUT') return `no answer within ${CODEX_SANDBOX_PROBE_TIMEOUT_MS / 1000}s`;
  if (typeof e.code === 'string') return e.code;
  if (typeof e.signal === 'string') return `killed by ${e.signal}`;
  return 'the command did not run';
}
