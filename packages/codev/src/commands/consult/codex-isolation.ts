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
import type { CodexOptions } from '@openai/codex-sdk';
import { excerpt } from '../../lib/claude-cli.js';
import { shellEscapeSingleQuote } from '../../lib/shell-quote.js';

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
 * The SDK's `config` for a review: the role file, the features off and each listed MCP server
 * disabled. The SDK flattens it into `--config` overrides. Every name is checked again here, so no
 * caller can pass one that would address another key.
 */
export function buildCodexReviewConfig(instructionsFile: string, mcpServerNames: readonly string[]): CodexConfig {
  mcpServerNames.forEach(assertOverrideSafe);
  return {
    model_instructions_file: instructionsFile,
    features: { ...CODEX_REVIEW_FEATURES },
    ...(mcpServerNames.length > 0 && {
      mcp_servers: Object.fromEntries(mcpServerNames.map((name) => [name, { enabled: false }])),
    }),
  };
}

/** The `[CODEX] isolation:` line: what the reviewer starts without. */
export function describeCodexIsolation(disabledMcpServers: number): string {
  const servers = `${disabledMcpServers} user MCP server${disabledMcpServers === 1 ? '' : 's'}`;
  return `[CODEX] isolation: apps off, plugins off, ${servers} disabled`;
}
