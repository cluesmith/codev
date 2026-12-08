/**
 * Environment sanitation for agent processes Tower spawns (Issue #1219).
 *
 * Claude Code plants session markers — `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`,
 * `CLAUDE_CODE_SESSION_ID`, … — into every subprocess it creates, so a nested
 * `claude` can tell it was launched from inside another session and turn
 * transcript saving off. Tower is a daemon, but it inherits the environment of
 * whoever started it, and starting Tower from inside a Claude session is routine
 * (`afx tower start`, `pnpm -w run local-install`, an architect recovering from a
 * crash). The markers then cascade:
 *
 *     claude session → Bash → afx tower start → Tower → shellper → agent claude
 *
 * Every agent Tower spawns believes it is a nested child session, and a session
 * with transcript saving off **cannot be resumed** — which quietly guts the
 * crash-recovery story (#1145, #1149) and only shows up at recovery time, when
 * it is too late.
 *
 * ## Why this strips named families rather than the whole namespace
 *
 * The first version of this module denied `CLAUDE_CODE_*` wholesale and kept a
 * short allowlist, on the theory that a *missed marker* is worse than a missed
 * config var. The CMAP review (codex) rejected that, and checking the shipped
 * `claude` binary settled it: it reads **594** distinct `CLAUDE_CODE_*`
 * variables, and they are overwhelmingly configuration — provider selection
 * (`USE_BEDROCK`, `USE_VERTEX`, `USE_FOUNDRY`, `USE_MANTLE`,
 * `USE_ANTHROPIC_AWS`, `USE_GATEWAY`), the matching `SKIP_*_AUTH` switches,
 * credentials (`OAUTH_TOKEN`, `OAUTH_REFRESH_TOKEN`, `OAUTH_SCOPES`,
 * `CLIENT_CERT`), routing (`API_BASE_URL`, `PROXY_URL`, `HTTPS_PROXY`), and
 * policy (`MANAGED_SETTINGS_PATH`). No hand-maintained allowlist survives that,
 * and dropping any of them is not the harmless failure the original reasoning
 * assumed — it silently routes an agent at the wrong provider, or strips the
 * subscription credential and reroutes CMAP to the metered API (the #985 scar).
 *
 * So the rule is: **strip what is per-session identity, keep everything else.**
 * Identity is a small, stable, nameable set; configuration is not.
 *
 * The cost of that direction is real and worth stating plainly: a marker added
 * upstream that this list has not caught up with will pass through, and nothing
 * here will notice. `codev doctor`'s Tower Environment check is not a backstop
 * for that case — it classifies with this same list, so it is blind to exactly
 * what it would need to catch. Claude Code's own "transcript saving is off"
 * banner is the only real signal, and it is how #1219 was found in the first
 * place. Adding the new name here is the fix when that happens.
 */

import { DEFAULT_TOWER_PORT } from '@cluesmith/codev-sdk/constants';
import { MACHINE_MANAGER_ENV, RETIRED_MACHINE_MANAGER_ENV } from '../agent-farm/utils/machine-manager-identity.js';

/**
 * Whole families of per-session identity. Every variable Claude Code ships
 * under these prefixes describes *this* session — its id, its socket, its
 * bridge — and inheriting one into a different agent is always wrong.
 */
export const CLAUDE_SESSION_MARKER_PREFIXES: readonly string[] = [
  // SESSION_ID / _KIND / _LOG / _NAME / _ORIGIN / _ACCESS_TOKEN
  'CLAUDE_CODE_SESSION_',
  // REMOTE_SESSION_ID / _ORIGIN / _UUID
  'CLAUDE_CODE_REMOTE_SESSION_',
  // BRIDGE_SESSION_ID / _PROMPT_SHA256 / _OWNER_* / _MCP_CARRIER
  'CLAUDE_CODE_BRIDGE_',
  // MESSAGING_SOCKET / _TOKEN — a live socket path and its bearer token
  'CLAUDE_CODE_MESSAGING_',
];

/**
 * Individually named session markers that do not fall under a prefix family.
 *
 * `CLAUDECODE` was already being deleted ad hoc at each Tower spawn site; it
 * lives here now so there is one list rather than six copies of one `delete`.
 * `CHILD_SESSION`, `ENTRYPOINT` and `EXECPATH` are the nesting-detection triple
 * that #1219 is actually about.
 *
 * `CLAUDE_PID` sits outside the `CLAUDE_CODE_` namespace but belongs here on the
 * merits: the shipped binary builds its child environment as
 * `{CLAUDECODE:"1", CLAUDE_CODE_SESSION_ID:…, CLAUDE_CODE_CHILD_SESSION:"1",
 * CLAUDE_PID:String(process.pid)}` — one object literal, so it is identity by
 * construction, not by namespace. Nothing reads it for nesting detection; its
 * only reader is the `pkill` guard in the Bash tool's shell prelude, which
 * refuses a pattern matching the Claude CLI's own pid. An inherited stale value
 * points that guard at a dead or unrelated pid, which is its own small bug.
 *
 * `CLAUDE_EFFORT` is planted by that same function and is deliberately NOT here:
 * being planted by Claude Code is not the test — it carries a *setting* (the
 * effort level), not an identity, so it is configuration and passes through.
 */
export const CLAUDE_SESSION_MARKER_NAMES: readonly string[] = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_SESSION',
  // Not in the CLAUDE_CODE_ namespace, but planted by the same object literal
  // as CHILD_SESSION and set to `String(process.pid)` — see the note below.
  'CLAUDE_PID',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_CLOUD_SESSION_ID',
  'CLAUDE_CODE_RESUME_FROM_SESSION',
  'CLAUDE_CODE_SPAWN_TIMESTAMP_MS',
  'CLAUDE_CODE_TRIGGER_ID',
  'CLAUDE_CODE_WORKER_EPOCH',
];

const MARKER_NAMES = new Set(CLAUDE_SESSION_MARKER_NAMES);

/** Whether `name` is a Claude Code session marker that must not reach an agent. */
export function isClaudeSessionMarker(name: string): boolean {
  if (MARKER_NAMES.has(name)) return true;
  return CLAUDE_SESSION_MARKER_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * Codev's own per-session identity: the worktree of the builder a process belongs
 * to (Issue #1783). Exported by `.builder-start.sh`, so every process a builder
 * runs inherits it and `afx send` / `afx whoami` resolve the builder from any
 * cwd. Stripped below for the same reason as the Claude markers: a Tower started
 * from a builder's shell must not hand that builder's identity to every terminal
 * it spawns.
 */
export const BUILDER_WORKTREE_ENV = 'CODEV_BUILDER_WORKTREE';

/**
 * The workspace an architect terminal belongs to (Spec 1595), set beside
 * `CODEV_ARCHITECT_NAME` at every architect launch so the agent's lifecycle
 * reporter can name itself as `{ workspacePath, name }`. Stripped below like the
 * builder identity: a Tower started from an architect's shell must not hand that
 * architect's workspace to every terminal it spawns.
 */
export const ARCHITECT_WORKSPACE_ENV = 'CODEV_ARCHITECT_WORKSPACE';

/**
 * The port of the Tower that created an agent session (Spec 1595), read by the
 * agent's lifecycle reporter. Tower sets it on the final environment of every
 * session it creates, so an inherited value is always overwritten; it is
 * therefore not stripped by `sanitizeAgentEnv`.
 */
export const TOWER_PORT_ENV = 'CODEV_TOWER_PORT';

/**
 * `env` with `CODEV_TOWER_PORT` set to Tower's listening `port`, overwriting any
 * inherited value. `DEFAULT_TOWER_PORT` is the only default, for callers built
 * without a port (tests).
 */
export function withTowerPort(env: Record<string, string>, port: number | undefined): Record<string, string> {
  return { ...env, [TOWER_PORT_ENV]: String(port ?? DEFAULT_TOWER_PORT) };
}

/**
 * The terminal type every Tower-launched PTY is created as (node-pty's `name`).
 */
export const PTY_TERMINAL_TYPE = 'xterm-256color';

/**
 * Copy `env` with `TERM` set to the terminal type the PTY really is (Issue #1920).
 *
 * node-pty derives `TERM` from its `name` option on POSIX, but not on Windows: there a child
 * gets only the `TERM` its env carries. Agents launched straight into ConPTY (the architect's
 * bare `claude`) therefore inherited whatever Tower's own console happened to set, often
 * nothing. With no `TERM` (and no `WT_SESSION` / `TERM_PROGRAM`), claude decides the terminal
 * cannot render Unicode and draws ASCII fallbacks, including a `>` composer marker. Builders
 * never showed it because Git Bash sets `TERM=xterm-256color` itself before `claude` starts.
 *
 * Set unconditionally, not only when absent: an inherited value such as mintty's `xterm`
 * describes a different terminal from the one Tower created, and claude's win32 Unicode check
 * does not accept it.
 */
export function withPtyTerminalType(env: Record<string, string>): Record<string, string> {
  return { ...env, TERM: PTY_TERMINAL_TYPE };
}

/**
 * Copy `env` with Claude Code session markers (and codev's agent identity) removed.
 *
 * Returns a plain `Record<string, string>` — `undefined`-valued entries (which
 * `NodeJS.ProcessEnv` permits and node-pty rejects) are dropped — so callers can
 * hand the result straight to a spawn call.
 */
export function sanitizeAgentEnv(
  env: NodeJS.ProcessEnv | Record<string, string> = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (isClaudeSessionMarker(key)) continue;
    if (key === BUILDER_WORKTREE_ENV) continue;
    if (key === ARCHITECT_WORKSPACE_ENV) continue;
    // Spec 2041: a Tower started from the Machine Manager's own shell must not make every
    // terminal it spawns the Machine Manager. Tower sets it again in that terminal only. Nor
    // does Codev 4.0.0's name for it pass on (Issue #2126).
    if (key === MACHINE_MANAGER_ENV || key === RETIRED_MACHINE_MANAGER_ENV) continue;
    out[key] = value;
  }
  return out;
}

/** The session markers present in `env`, for diagnostics (`codev doctor`). */
export function findClaudeSessionMarkers(
  env: NodeJS.ProcessEnv | Record<string, string> = process.env,
): string[] {
  return Object.keys(env).filter(isClaudeSessionMarker).sort();
}
