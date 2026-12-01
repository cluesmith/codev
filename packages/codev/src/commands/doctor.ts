/**
 * codev doctor - Check system dependencies
 *
 * Port of codev/bin/codev-doctor to TypeScript
 */

import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import { executeForgeCommandSync, loadForgeConfig, validateForgeConfig, resolveAllConcepts, resolveOverviewPlan, isHybridProvider, type ConceptResolution } from '../lib/forge.js';
import { projectHourlyForgeCalls, type OverviewPlan } from '../lib/overview-budget.js';
import { detectHarnessFromCommand, getRetirement } from '../agent-farm/utils/harness.js';
import { auditPrGates, formatPrGateWarning } from '../lib/pr-gate-audit.js';
import { auditStateFileIgnore } from '../lib/gitignore.js';
import { auditFrameworkRefs, formatFrameworkRefFinding, hasFrameworkOverrides } from '../lib/framework-ref-audit.js';
import {
  auditProtocolDrift,
  checkSkeletonStaleness,
  formatDriftFinding,
  formatStaleness,
} from '../lib/protocol-drift-audit.js';
import {
  findMigrationBackups,
  formatMigrationBackup,
  formatBytes,
  totalBytes,
  STALE_BACKUP_AGE_DAYS,
} from '../lib/migration-backup-audit.js';
import { resolveAgyBin, AGY_OAUTH_MARKERS, resolveCodexBinary } from './consult/index.js';
import {
  buildCodexReviewConfig,
  codexSandboxReadByHand,
  probeCodexSandboxRead,
  resolveWindowsSandboxChoice,
  type CodexSandboxProbe,
  type WindowsSandboxChoice,
} from './consult/codex-isolation.js';
import { windowsSandboxRemedy } from './consult/windows/codex-sandbox.js';
import { checkCachedAgyAuth, recordAgyAuthState } from './consult/agy-auth-cache.js';
import { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';
import { findClaudeSessionMarkers } from '../lib/agent-env.js';
import {
  assertApiKeyPresent,
  assertClaudeVersion,
  assertLoggedIn,
  buildClaudeChildEnv,
  describeWithheldKeys,
  readClaudeAuthStatus,
  readClaudeVersion,
  resolveClaudeAuthMode,
  resolveClaudeBin,
  type ClaudeAuthMode,
  type ClaudeAuthStatus,
} from '../lib/claude-cli.js';
import { readDotenvFile } from '../lib/dotenv.js';
import { getProcessesOnPort } from '../agent-farm/utils/port.js';
import { hostPlatform, isWindows } from '../lib/platform.js';
import { isHostPathAtOrUnder } from '../lib/host-paths.js';
import { commandLaunch } from '../lib/platform/command-launch.js';
import { getWorktreeConfig } from '../agent-farm/utils/config.js';
import type { CodevConfig } from '../lib/config.js';
import { resolveGitBash, GitBashError, type GitBash } from '../lib/platform/windows/git-bash.js';
import { findExecutable } from '@cluesmith/codev-sdk/node/executable';
import { listProcessCensus } from '../agent-farm/servers/process-census.js';
import { WindowsJobHelper } from '../lib/platform/windows/job-objects.js';
import { SUPPORTED_TOWER_LAUNCH_PATHS, TOWER_IN_SESSION_WARNING } from '../agent-farm/commands/windows/tower-lifecycle.js';
import http from 'node:http';
import { DEFAULT_TOWER_PORT } from '@cluesmith/codev-sdk/constants';
import {
  measureSessionLogs,
  resolveLogRetentionDays,
  formatBytes as formatLogBytes,
} from '../agent-farm/servers/session-log-sweep.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

interface Dependency {
  name: string;
  command: string;
  versionArg: string;
  versionExtract: (output: string) => string | null;
  minVersion?: string;
  required: boolean;
  installHint: {
    macos: string;
    linux: string;
  };
  /** Shown when the installed version is below `minVersion` (an install hint may not upgrade). */
  upgradeHint?: {
    macos: string;
    linux: string;
  };
}

interface CheckResult {
  status: 'ok' | 'warn' | 'fail' | 'skip';
  version: string;
  note?: string;
}

const isMacOS = process.platform === 'darwin';

/**
 * Footprint at which the PTY session log directory becomes a reportable warning
 * rather than an informational line (#1238). Well past what a healthy retention
 * sweep leaves behind, and well under the 19 GB that prompted the issue.
 */
export const SESSION_LOG_WARN_BYTES = 2 * 1024 * 1024 * 1024;

export interface SessionLogCheck {
  status: 'ok' | 'warn';
  files: number;
  bytes: number;
  retentionDays: number;
  /** Human-readable footprint, e.g. `741 file(s), 2.1 GB`. No colour codes. */
  summary: string;
  /** e.g. `retention 30d` / `retention disabled`. */
  retentionNote: string;
  /** Present only when `status === 'warn'`. */
  recommendation?: string;
}

/**
 * Decide what the "Session Logs" doctor section should say (#1238).
 *
 * Split out from `doctor()` so the decision — thresholds, the retention-disabled
 * wording, the remediation hint — is unit-testable against a temp directory.
 * `doctor()` itself passes the real user-global `~/.agent-farm/logs`, which is
 * the whole point of the check, so the *reporting* path is deliberately not
 * hermetic; this function is where the logic lives and is pinned by tests.
 */
export function checkSessionLogs(
  logDir: string,
  env: NodeJS.ProcessEnv = process.env,
): SessionLogCheck {
  const { files, bytes } = measureSessionLogs(logDir);
  const retentionDays = resolveLogRetentionDays(env);
  const retentionNote = retentionDays === 0 ? 'retention disabled' : `retention ${retentionDays}d`;

  if (files === 0) {
    return {
      status: 'ok',
      files,
      bytes,
      retentionDays,
      summary: 'No PTY session logs on disk',
      retentionNote,
    };
  }

  const summary = `${files} file(s), ${formatLogBytes(bytes)}`;
  if (bytes < SESSION_LOG_WARN_BYTES) {
    return { status: 'ok', files, bytes, retentionDays, summary, retentionNote };
  }

  return {
    status: 'warn',
    files,
    bytes,
    retentionDays,
    summary,
    retentionNote,
    recommendation: retentionDays === 0
      ? 'retention is disabled (AGENT_FARM_LOG_RETENTION_DAYS=0) — unset it and restart Tower to let the sweep run'
      : 'restart Tower to run the retention sweep (afx tower stop && afx tower start)',
  };
}

export interface TowerEnvCheck {
  status: 'ok' | 'warn' | 'skipped';
  /** Claude Code session markers found on the running Tower daemon. */
  markers: string[];
  /** Running shellper daemons whose own env still carries markers. */
  contaminatedSessions: number;
  /** Human-readable one-liner. No colour codes. */
  summary: string;
  /** Present only when `status === 'warn'`. */
  recommendation?: string;
}

/**
 * Remediation for a Tower daemon that inherited the markers (#1219).
 *
 * A plain restart is enough for the *daemon*, but deliberately not for what it
 * already spawned: `towerStop` leaves shellpers running on purpose
 * (`commands/tower.ts` — they are detached so terminals survive a restart), so
 * their agent processes keep the markers until each is restarted. Saying only
 * "restart Tower" would be a half-truth that reads as a full fix.
 */
export const TOWER_ENV_RESTART_HINT =
  'restart Tower (afx tower stop && afx tower start), then restart each affected agent — '
  + 'a plain restart leaves existing shellper sessions running with the markers';

/**
 * Remediation when Tower itself is clean but sessions it spawned earlier are not.
 *
 * The force-kill flag is named but not recommended outright: it ends every
 * running agent on the machine, which is a bigger hammer than most cases need.
 */
export const TOWER_ENV_SESSION_HINT =
  'restart each affected agent to clear them (or, to end every running session at once, '
  + 'afx tower stop --force-kill-all-child-processes — this kills all agents)';

/**
 * Decide what the "Tower environment" doctor section should say (#1219).
 *
 * A Tower started from inside a Claude Code session inherits that session's
 * markers and hands them to every agent it spawns, which turns transcript
 * saving — and therefore resume — off for all of them. Newly started Towers
 * scrub themselves, but a *long-running* daemon started before this fix (or by
 * something other than `afx tower start`) can still be carrying them, and that
 * is invisible until a crash-recovery attempt fails.
 *
 * The readers are injected so the decision is unit-testable without a live
 * daemon; `doctor()` passes the real `ps eww` ones. A `null` Tower env means no
 * Tower is running (or its env could not be read) — reported as `skipped`, never
 * a warning, since "no Tower" is not a fault.
 *
 * `readSessionEnvs` covers what a daemon-only check would miss (CMAP review):
 * shellpers are detached and survive `afx tower stop` by design, so after a
 * plain restart Tower reads clean while the agents it spawned earlier are still
 * carrying the markers — and still unresumable.
 */
export interface TowerSessionCheck {
  status: 'ok' | 'warn' | 'skipped';
  summary: string;
  recommendation?: string;
}

/**
 * Windows (Spec 1658 Phase 4): whether the running Tower sits inside a codev
 * session, as Tower reports it in `/health` (doctor cannot read its
 * environment). `null` health means no Tower answered: skipped, not a fault.
 */
export function checkWindowsTowerSession(health: { insideCodevSession?: unknown } | null): TowerSessionCheck {
  if (health === null) return { status: 'skipped', summary: 'Tower is not running' };
  if (health.insideCodevSession === true) {
    return {
      status: 'warn',
      summary: TOWER_IN_SESSION_WARNING,
      recommendation: `Stop Tower, then ${SUPPORTED_TOWER_LAUNCH_PATHS}`,
    };
  }
  return { status: 'ok', summary: 'Tower is not running inside a codev session' };
}

/** GET /health on the local Tower; null when nothing answers with JSON. */
function fetchTowerHealth(port: number): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/health', method: 'GET', timeout: 15_000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (body.length < 64_000) body += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body) as Record<string, unknown>);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });
}

export function checkTowerEnv(
  readTowerEnv: () => Record<string, string> | null,
  readSessionEnvs: () => Array<Record<string, string>> = () => [],
): TowerEnvCheck {
  const env = readTowerEnv();
  const markers = env ? findClaudeSessionMarkers(env) : [];
  const contaminatedSessions = readSessionEnvs()
    .filter((sessionEnv) => findClaudeSessionMarkers(sessionEnv).length > 0)
    .length;

  if (markers.length > 0) {
    const sessionNote = contaminatedSessions > 0
      ? `; ${contaminatedSessions} running session(s) already carry them`
      : '';
    return {
      status: 'warn',
      markers,
      contaminatedSessions,
      summary: `Tower inherited ${markers.length} Claude Code session marker(s): ${markers.join(', ')}${sessionNote}`,
      recommendation: TOWER_ENV_RESTART_HINT,
    };
  }

  // Sessions spawned before the restart are still contaminated — the case a
  // daemon-only check would call "ok" while agents stay unresumable. Shellpers
  // outlive Tower, so this holds whether or not a Tower is running now; only
  // the wording changes, since "Tower is clean" is not true of an absent Tower.
  if (contaminatedSessions > 0) {
    const lead = env ? 'Tower is clean, but' : 'No Tower running, but';
    return {
      status: 'warn',
      markers,
      contaminatedSessions,
      summary: `${lead} ${contaminatedSessions} running session(s) still carry Claude Code session markers`,
      recommendation: TOWER_ENV_SESSION_HINT,
    };
  }

  if (!env) {
    return { status: 'skipped', markers: [], contaminatedSessions: 0, summary: 'Tower not running' };
  }

  return { status: 'ok', markers, contaminatedSessions, summary: 'Tower environment is clean' };
}

/**
 * PIDs of the running shellper daemons — the processes that outlive Tower and
 * so can still be carrying markers after Tower itself has been restarted clean.
 */
export function findShellperPids(): number[] {
  const out = runCommand('pgrep', ['-f', 'shellper-main.js']);
  if (!out) return [];
  return out
    .split('\n')
    .map((line) => parseInt(line.trim(), 10))
    .filter((pid) => !isNaN(pid));
}

/**
 * Read a running process's environment via `ps eww`.
 *
 * `ps eww -o command=` prints the argv followed by the environment on one line,
 * and `ps ww -o command=` prints the argv alone — so subtracting the second from
 * the first leaves the environment with no argv tokens to misparse. Returns
 * `null` when the process is gone or the two readings disagree (a race), rather
 * than guessing. macOS has no `/proc`, so `ps` is the portable reader here.
 *
 * `ps` separates environment entries with spaces and does not quote them, so a
 * *value* containing a space is truncated at that space. Names are unaffected,
 * and this check only ever asks which variables are present — but that is why
 * the result is not a general-purpose environment reader.
 */
export function readProcessEnv(pid: number): Record<string, string> | null {
  // `ww` in both: without it `ps` truncates to the terminal width when stdout is
  // a tty, and a truncated argv would break the prefix subtraction below.
  const command = runCommand('ps', ['ww', '-o', 'command=', '-p', String(pid)]);
  const withEnv = runCommand('ps', ['eww', '-o', 'command=', '-p', String(pid)]);
  if (command === null || withEnv === null) return null;
  if (!withEnv.startsWith(command)) return null;

  const env: Record<string, string> = {};
  for (const token of withEnv.slice(command.length).trim().split(' ')) {
    const eq = token.indexOf('=');
    if (eq <= 0) continue;
    env[token.slice(0, eq)] = token.slice(eq + 1);
  }
  // No pairs parsed means `ps` showed us no environment at all — another user's
  // process, or a platform where `e` is not honoured. Returning `{}` here would
  // read downstream as "an environment with no markers", i.e. a clean bill of
  // health for a process we never actually inspected. Say "unknown" instead.
  if (Object.keys(env).length === 0) return null;
  return env;
}

/** One line of the Windows prerequisites section (Spec 1658). */
export interface WindowsPrereqResult {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  version: string;
  note?: string;
}

/** Host seams for `checkWindowsPrerequisites`. */
export interface WindowsPrereqDeps {
  /** Resolve Git Bash; throws `GitBashError` when there is none or an override is invalid. */
  resolveGitBash: () => GitBash;
  /** Full path of `jq.exe` on `PATH` or in the Git install (`gitRoot` when Git Bash resolved), or null. */
  findJq: (gitRoot: string | null) => string | null;
  /** `jq --version` output, or null. */
  jqVersion: (jqPath: string) => string | null;
  /** Workspace-relative paths of user-authored `postSpawn`/`devCommand` script files with CRLF line endings. */
  crlfScripts: () => string[];
}

export const JQ_INSTALL_HINT = 'install jq: winget install jqlang.jq (or choco install jq), then open a new terminal';

/**
 * The Windows prerequisites: Git for Windows (never the System32 WSL launcher)
 * and jq are required, each a named failure when missing; a user-authored hook
 * script with CRLF line endings is a warning, because Git Bash runs it with the
 * `\r` still on every line.
 */
export function checkWindowsPrerequisites(deps: WindowsPrereqDeps): WindowsPrereqResult[] {
  const results: WindowsPrereqResult[] = [];

  let gitRoot: string | null = null;
  try {
    const gitBash = deps.resolveGitBash();
    gitRoot = gitBash.root;
    results.push({ name: 'Git Bash', status: 'ok', version: gitBash.gitVersion.replace(/^git version /, ''), note: gitBash.path });
  } catch (err) {
    if (!(err instanceof GitBashError)) {
      throw err;
    }
    let version = 'invalid override';
    if (err.failure === 'not-found') {
      version = 'not found';
    }
    results.push({ name: 'Git Bash', status: 'fail', version, note: err.message });
  }

  const jq = deps.findJq(gitRoot);
  if (jq === null) {
    results.push({ name: 'jq', status: 'fail', version: 'not found', note: `forge scripts need jq; ${JQ_INSTALL_HINT}` });
  } else {
    const output = deps.jqVersion(jq);
    if (output === null) {
      results.push({ name: 'jq', status: 'fail', version: 'not working', note: `${jq} --version failed; ${JQ_INSTALL_HINT}` });
    } else {
      results.push({ name: 'jq', status: 'ok', version: output.replace(/^jq-/, ''), note: jq });
    }
  }

  for (const script of deps.crlfScripts()) {
    results.push({
      name: 'Hook script',
      status: 'warn',
      version: `${script} has CRLF line endings`,
      note: 'Git Bash fails on CRLF scripts; convert it to LF (for example `git add --renormalize` with `*.sh text eol=lf` in .gitattributes)',
    });
  }

  return results;
}

/** Windows' path limit with the admin-only `LongPathsEnabled` off (Spec 1658). */
export const WINDOWS_MAX_PATH = 260;

/**
 * What a builder worktree adds to the workspace root: `\.builders\<id>\`
 * with room for a long builder id (`spir-1234-some-feature-name`).
 */
export const BUILDER_WORKTREE_PATH_BUDGET = 42;

/**
 * Room left for paths inside a worktree: source trees and, above all,
 * dependency trees (`node_modules\.pnpm\<scope>+<name>@<version>\node_modules\...`).
 */
export const WORKTREE_CONTENT_PATH_BUDGET = 150;

/** The longest workspace root that leaves both budgets inside MAX_PATH. */
export const MAX_SAFE_WORKSPACE_ROOT_LENGTH =
  WINDOWS_MAX_PATH - BUILDER_WORKTREE_PATH_BUDGET - WORKTREE_CONTENT_PATH_BUDGET;

/** Host seams for `checkWindowsPathsAndState`. */
export interface WindowsPathDeps {
  /** The workspace root doctor runs in, or null outside a workspace. */
  workspaceRoot: string | null;
  /** The per-user `git config --global core.longpaths` value, or null when unset. */
  gitLongPaths: () => string | null;
  /** `CODEV_AGENT_FARM_DIR` resolved, or null when state is in its default place. */
  relocatedStateDir: string | null;
  /** `%USERPROFILE%`, or null when unset. */
  userProfile: string | null;
}

/**
 * Long-path and state-location checks for native Windows (Spec 1658). A deep
 * workspace root risks MAX_PATH overruns in builder worktrees and their
 * dependency trees; Git needs the per-user `core.longpaths` to check out long
 * paths at all; and state relocated outside the user profile loses the
 * owner-only protection that the profile's default permissions provide.
 */
export function checkWindowsPathsAndState(deps: WindowsPathDeps): WindowsPrereqResult[] {
  const results: WindowsPrereqResult[] = [];

  if (deps.workspaceRoot !== null) {
    const length = deps.workspaceRoot.length;
    if (length > MAX_SAFE_WORKSPACE_ROOT_LENGTH) {
      results.push({
        name: 'Workspace depth',
        status: 'warn',
        version: `root is ${length} characters (over ${MAX_SAFE_WORKSPACE_ROOT_LENGTH})`,
        note: `builder worktrees and their dependency trees may exceed Windows' ${WINDOWS_MAX_PATH}-character path limit; move the workspace to a shorter root, for example C:\\src\\<repo>`,
      });
    } else {
      results.push({ name: 'Workspace depth', status: 'ok', version: `root is ${length} characters` });
    }
  }

  const longPaths = deps.gitLongPaths();
  if (longPaths !== null && longPaths.toLowerCase() === 'true') {
    results.push({ name: 'Git core.longpaths', status: 'ok', version: 'true' });
  } else {
    let version = 'not set';
    if (longPaths !== null) {
      version = longPaths;
    }
    results.push({
      name: 'Git core.longpaths',
      status: 'warn',
      version,
      note: `Git cannot check out paths over ${WINDOWS_MAX_PATH} characters without it; run: git config --global core.longpaths true`,
    });
  }

  if (deps.relocatedStateDir !== null) {
    const insideProfile = deps.userProfile !== null && isHostPathAtOrUnder(deps.relocatedStateDir, deps.userProfile);
    if (!insideProfile) {
      results.push({
        name: 'State directory',
        status: 'warn',
        version: `CODEV_AGENT_FARM_DIR is outside the user profile (${deps.relocatedStateDir})`,
        note: 'the local key and state rely on the user profile being private to you; keep CODEV_AGENT_FARM_DIR under %USERPROFILE%',
      });
    }
  }

  return results;
}

/** The real-host seams for `checkWindowsPathsAndState`. */
export function windowsPathDeps(workspaceRoot: string | null): WindowsPathDeps {
  let relocatedStateDir: string | null = null;
  if (process.env.CODEV_AGENT_FARM_DIR) {
    relocatedStateDir = AGENT_FARM_DIR;
  }
  return {
    workspaceRoot,
    gitLongPaths: () => {
      // The per-user setting (spec: doctor reports whether Git's per-user core.longpaths
      // is set): a repository-local value would not cover other clones and new worktrees.
      const value = runCommand('git', ['config', '--global', '--get', 'core.longpaths']);
      if (value === null || value === '') {
        return null;
      }
      return value;
    },
    relocatedStateDir,
    userProfile: process.env.USERPROFILE ?? null,
  };
}

/**
 * The words of a shell command, quote-aware: `'...'` and `"..."` group (a
 * backslash escapes the next character outside single quotes), and `;`, `&`,
 * `|` separate words as whitespace does. Enough to find script paths in hook
 * commands; not a full shell parser.
 */
export function splitShellWords(command: string): string[] {
  const words: string[] = [];
  let current = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        i++;
        current += command[i];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === '\\' && i + 1 < command.length) {
      i++;
      current += command[i];
      inWord = true;
    } else if (/[\s;&|]/.test(ch)) {
      if (inWord) {
        words.push(current);
      }
      current = '';
      inWord = false;
    } else {
      current += ch;
      inWord = true;
    }
  }
  if (inWord) {
    words.push(current);
  }
  return words;
}

/**
 * Script files named in `postSpawn`/`devCommand` commands that exist inside
 * `workspaceRoot` and contain CRLF line endings, as workspace-relative paths.
 * A word is treated as a file reference when it contains a path separator or
 * ends in `.sh`/`.bash`; files outside the workspace are not user-authored
 * hooks and are skipped.
 */
export function findCrlfHookScripts(
  commands: string[],
  workspaceRoot: string,
  readFile: (file: string) => string | null = defaultReadText,
): string[] {
  const found: string[] = [];
  for (const command of commands) {
    for (const word of splitShellWords(command)) {
      if (!(/[\\/]/.test(word) || /\.(sh|bash)$/.test(word))) {
        continue;
      }
      const file = resolve(workspaceRoot, word);
      const rel = relative(workspaceRoot, file);
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || found.includes(rel)) {
        continue;
      }
      const text = readFile(file);
      if (text !== null && text.includes('\r\n')) {
        found.push(rel);
      }
    }
  }
  return found;
}

function defaultReadText(file: string): string | null {
  try {
    return readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

/** The real-host seams for `checkWindowsPrerequisites`. */
export function windowsPrereqDeps(workspaceRoot: string | null, config: CodevConfig | null): WindowsPrereqDeps {
  return {
    resolveGitBash: () => resolveGitBash({ configPath: config?.windows?.gitBashPath }),
    findJq: (gitRoot) => {
      const onPath = findExecutable('jq', { platform: hostPlatform() });
      if (onPath !== null || gitRoot === null) {
        return onPath;
      }
      for (const rel of ['usr\\bin\\jq.exe', 'mingw64\\bin\\jq.exe']) {
        const candidate = win32.join(gitRoot, rel);
        if (existsSync(candidate)) {
          return candidate;
        }
      }
      return null;
    },
    jqVersion: (jqPath) => runCommand(jqPath, ['--version']),
    crlfScripts: () => {
      if (workspaceRoot === null) {
        return [];
      }
      let worktree;
      try {
        worktree = getWorktreeConfig(workspaceRoot);
      } catch {
        return [];
      }
      const commands = [...worktree.postSpawn];
      if (worktree.devCommand !== null) {
        commands.push(worktree.devCommand);
      }
      return findCrlfHookScripts(commands, workspaceRoot);
    },
  };
}

/**
 * Compare semantic versions: returns true if v1 >= v2
 */
function versionGte(v1: string, v2: string): boolean {
  const v1Parts = v1.split('.').map(p => parseInt(p.replace(/[^0-9]/g, ''), 10) || 0);
  const v2Parts = v2.split('.').map(p => parseInt(p.replace(/[^0-9]/g, ''), 10) || 0);

  for (let i = 0; i < 3; i++) {
    const p1 = v1Parts[i] || 0;
    const p2 = v2Parts[i] || 0;
    if (p1 > p2) return true;
    if (p1 < p2) return false;
  }
  return true;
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
 * Run a command and get its output
 */
function runCommand(cmd: string, args: string[]): string | null {
  try {
    const result = commandLaunch().spawnSync(cmd, args, { encoding: 'utf-8', timeout: 5000 });
    if (result.status === 0) {
      return result.stdout.trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Print status line with color
 */
function printStatus(name: string, result: CheckResult): void {
  const { status, version, note } = result;

  let icon: string;
  let color: typeof chalk;

  switch (status) {
    case 'ok':
      icon = chalk.green('✓');
      color = chalk;
      break;
    case 'warn':
      icon = chalk.yellow('⚠');
      color = chalk;
      break;
    case 'fail':
      icon = chalk.red('✗');
      color = chalk;
      break;
    case 'skip':
      icon = chalk.blue('○');
      color = chalk;
      break;
  }

  let line = `  ${icon} ${name.padEnd(12)} ${version}`;
  if (note) {
    line += chalk.blue(` (${note})`);
  }
  console.log(line);
}

// Core dependencies
const CORE_DEPENDENCIES: Dependency[] = [
  {
    name: 'Node.js',
    command: 'node',
    versionArg: '--version',
    versionExtract: (output) => output.replace(/^v/, ''),
    minVersion: '22.0.0',
    required: true,
    installHint: {
      macos: 'brew install node',
      linux: 'curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs',
    },
    upgradeHint: {
      macos: 'brew upgrade node (or install Node.js 22+ from https://nodejs.org)',
      linux: 'curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs',
    },
  },
  {
    name: 'git',
    command: 'git',
    versionArg: '--version',
    versionExtract: (output) => {
      const match = output.match(/(\d+\.\d+\.\d+)/);
      return match ? match[1] : null;
    },
    minVersion: '2.5.0',
    required: true,
    installHint: {
      macos: 'xcode-select --install',
      linux: 'apt install git',
    },
  },
];

// AI CLI dependencies - at least one required
// Note: the claude lane's CLI is checked separately via checkClaude, which resolves
// and version-checks the binary exactly as the lane does (#1912).
// Note: the gemini lane now uses the Antigravity CLI (agy) — checked separately
// via resolveAgyBin (the bare `which agy` resolves to the IDE symlink, not the CLI).
const AI_DEPENDENCIES: Dependency[] = [
  {
    name: 'Codex',
    command: 'codex',
    versionArg: '--version',
    versionExtract: () => 'working',
    required: false,
    installHint: {
      macos: 'npm i -g @openai/codex',
      linux: 'npm i -g @openai/codex',
    },
  },
  {
    name: 'OpenCode',
    command: 'opencode',
    versionArg: '--version',
    versionExtract: () => 'working',
    required: false,
    installHint: {
      macos: 'npm install -g opencode-ai',
      linux: 'npm install -g opencode-ai',
    },
  },
];

/**
 * Check a single dependency
 */
function checkDependency(dep: Dependency): CheckResult {
  if (!commandExists(dep.command)) {
    const hint = isMacOS ? dep.installHint.macos : dep.installHint.linux;
    return {
      status: dep.required ? 'fail' : 'skip',
      version: 'not installed',
      note: hint,
    };
  }

  // Get version
  const output = runCommand(dep.command, dep.versionArg.split(' '));
  if (!output) {
    return {
      status: 'warn',
      version: '(version unknown)',
      note: 'may be incompatible',
    };
  }

  const version = dep.versionExtract(output);
  if (!version) {
    return {
      status: 'warn',
      version: '(version unknown)',
      note: 'may be incompatible',
    };
  }

  // Check minimum version if specified
  if (dep.minVersion) {
    if (versionGte(version, dep.minVersion)) {
      return { status: 'ok', version };
    } else {
      let note = `need >= ${dep.minVersion}`;
      if (dep.upgradeHint) {
        note += `; upgrade: ${isMacOS ? dep.upgradeHint.macos : dep.upgradeHint.linux}`;
      }
      return {
        status: dep.required ? 'fail' : 'warn',
        version,
        note,
      };
    }
  }

  return { status: 'ok', version };
}

/**
 * CLI-specific verification commands
 * Each CLI has its own way to verify authentication without running a full query
 */
interface VerifyConfig {
  command: string;
  args: string[];
  timeout: number;
  successCheck: (result: { status: number | null; stdout: string; stderr: string }) => boolean;
  authHint: string;
}

const VERIFY_CONFIGS: Record<string, VerifyConfig> = {
  'Codex': {
    // codex login status exits 0 when logged in
    command: 'codex',
    args: ['login', 'status'],
    timeout: 10000,
    successCheck: (r) => r.status === 0,
    authHint: 'Run "codex login status" in this directory and confirm it works without codev first',
  },
  // OpenCode: multi-provider, so we just verify the CLI works (no auth check)
  'OpenCode': {
    command: 'opencode',
    args: ['--version'],
    timeout: 10000,
    successCheck: (r) => r.status === 0,
    authHint: 'Run "opencode --version" to verify installation',
  },
  // Claude is verified via verifyClaudeViaCli() and the gemini lane (Antigravity
  // `agy`) via verifyAgy() — not here.
};

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Presence and version check for the installed `claude` CLI, the claude consult lane's backend
 * (#1912). It resolves and version-checks the binary exactly as the lane does, so a row that is ok
 * here is a binary the lane will accept. Local and model-free.
 *
 * Any problem is a warning whose note is the lane's own message, which already says what to do:
 * the install hint when `claude` is not on PATH, the update hint when it is below the floor.
 * `bin` is set only on an ok row, and only then is the login checked.
 *
 * `env` is `process.env` with the workspace `.env` merged under it (`envWithWorkspaceDotenv`), so a
 * `CODEV_CLAUDE_BIN` set only in `.env` is honoured here as it is by consult.
 *
 * Unlike `checkAgy`, this also catches the test-isolation guard (#1323) that `resolveClaudeBin`
 * throws for an unpinned lookup under a test runner. The guard has already done its job by then
 * (nothing was resolved or run), and its message lands in the row, where a test asserting on the
 * rows sees it.
 */
function checkClaude(env: NodeJS.ProcessEnv): { result: CheckResult; bin: string | null } {
  let bin: string;
  try {
    bin = resolveClaudeBin(env);
  } catch (err) {
    return { result: { status: 'warn', version: 'not found', note: errorMessage(err) }, bin: null };
  }

  let version: string;
  try {
    version = readClaudeVersion(bin, env);
  } catch (err) {
    return { result: { status: 'warn', version: '(version unknown)', note: errorMessage(err) }, bin: null };
  }

  try {
    assertClaudeVersion(version);
  } catch (err) {
    return { result: { status: 'warn', version, note: errorMessage(err) }, bin: null };
  }
  return { result: { status: 'ok', version }, bin };
}

/**
 * `process.env` with `<workspace>/.env` merged under it, as consult loads it, in a copy: doctor
 * never mutates its own `process.env`. `fromDotenv` names the keys the file supplied. With no
 * workspace root, no `.env` is read.
 */
function envWithWorkspaceDotenv(workspaceRoot: string | null): { env: NodeJS.ProcessEnv; fromDotenv: Set<string> } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const fromDotenv = new Set<string>();
  if (workspaceRoot) {
    for (const [key, value] of Object.entries(readDotenvFile(workspaceRoot))) {
      // The shell wins, as in consult's loader.
      if (key in env) continue;
      env[key] = value;
      fromDotenv.add(key);
    }
  }
  return { env, fromDotenv };
}

/**
 * Verify the claude lane's login without a model call (#1912): `claude auth status`, run with the
 * child env the lane would build from this workspace (its `.env`, its `consult.claudeAuth`). So a
 * key the lane would withhold is reported as withheld, naming where it came from, and a login the
 * review would not see is not reported as working.
 *
 * Any problem is a warning carrying the lane's own message: the mode's remedy when logged out
 * (`claude auth login`, or the key in `api-key` mode),
 * the output excerpt when `auth status` is unparseable, the missing key in `api-key` mode, and a
 * config error for an unknown `consult.claudeAuth`.
 */
function verifyClaudeViaCli(
  bin: string,
  workspaceRoot: string | null,
  { env: processEnv, fromDotenv }: { env: NodeJS.ProcessEnv; fromDotenv: Set<string> },
): CheckResult {
  let status: ClaudeAuthStatus;
  let withheld: string[];
  let mode: ClaudeAuthMode;
  let modeSource: string | null;
  try {
    ({ mode, source: modeSource } = resolveClaudeAuthMode(workspaceRoot ?? process.cwd()));
    const child = buildClaudeChildEnv(processEnv, mode);
    withheld = child.withheld;
    assertApiKeyPresent(child.env, mode, modeSource);
    status = readClaudeAuthStatus(bin, child.env);
  } catch (err) {
    return { status: 'warn', version: 'auth unknown', note: errorMessage(err) };
  }

  try {
    assertLoggedIn(status, { mode, modeSource, withheld });
  } catch (err) {
    return { status: 'warn', version: 'not logged in', note: errorMessage(err) };
  }

  const withheldNote = describeWithheldKeys(withheld, fromDotenv);
  return { status: 'ok', version: `logged in (${status.authMethod})`, ...(withheldNote ? { note: withheldNote } : {}) };
}

/**
 * Verify an AI model is operational using CLI-specific auth checks
 */
function verifyAiModel(modelName: string): CheckResult {
  const config = VERIFY_CONFIGS[modelName];
  if (!config) {
    return { status: 'skip', version: 'unknown model' };
  }

  try {
    const result = commandLaunch().spawnSync(config.command, config.args, {
      encoding: 'utf-8',
      timeout: config.timeout,
      stdio: 'pipe',
    });

    const stdout = result.stdout || '';
    const stderr = result.stderr || '';

    if (config.successCheck({ status: result.status, stdout, stderr })) {
      return { status: 'ok', version: 'operational' };
    }

    // Check for common auth-related error patterns
    const combined = (stdout + stderr).toLowerCase();
    if (combined.includes('not logged in') ||
        combined.includes('authentication') ||
        combined.includes('api key') ||
        combined.includes('api_key') ||
        combined.includes('unauthorized') ||
        combined.includes('invalid key') ||
        combined.includes('credential')) {
      return { status: 'fail', version: 'auth error', note: config.authHint };
    }

    // Check for timeout
    if (result.signal === 'SIGTERM' || combined.includes('timeout')) {
      return { status: 'fail', version: 'timeout', note: 'check network connection' };
    }

    // Generic failure - include a snippet of the error for debugging
    const errorSnippet = (stderr || stdout).trim().split('\n').slice(-2).join(' ').substring(0, 60);
    const note = errorSnippet ? `${config.authHint} (${errorSnippet}...)` : config.authHint;
    return { status: 'fail', version: 'not responding', note };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'unknown error';
    return { status: 'fail', version: 'error', note: `${config.authHint} (${errMsg})` };
  }
}

/** How to log in to each hybrid provider's tracker, for the doctor auth line (#1740). */
const TRACKER_LOGIN_HINTS: Record<string, string> = {
  jira: 'run: acli jira auth login (with a standard user account; service accounts are not supported)',
  linear: 'set LINEAR_API_KEY',
};

/** How doctor reports the codex lane's Windows sandbox read. Pure, so a test drives every outcome. */
export function describeCodexSandboxCheck(
  choice: WindowsSandboxChoice,
  probe: CodexSandboxProbe,
  byHand: string | null,
): CheckResult {
  let selection = 'no selection';
  if (choice.kind === 'default') selection = `${choice.mode} (codev default)`;
  if (choice.kind === 'user') selection = 'from your Codex config';
  // `codex sandbox` checks the sandbox mechanism, not a review: the two take different paths on
  // Windows (#2037), so the line says what it measured and no more.
  if (probe.ok) {
    return { status: 'ok', version: `sandbox mechanism reads under windows sandbox ${selection} (not a check of a codex review)` };
  }
  const check = byHand ? ` Check with: ${byHand}` : '';
  if (probe.kind === 'could-not-run') {
    return { status: 'warn', version: `sandboxed read did not run: ${probe.detail}`, note: `Codex reviews may not be able to read files.${check}` };
  }
  const remedy = choice.kind === 'not-windows' ? [] : windowsSandboxRemedy(choice);
  return {
    status: 'warn',
    version: `sandbox mechanism refused a read under windows sandbox ${selection}: ${probe.detail}`,
    note: ['Codex reviews will likely not read files, so codex code reviews would fail.', ...remedy.map((l) => l.trim())].join(' ') + check,
  };
}

/** The codex lane's sandboxed read, run once with the lane's binary and Windows selection. */
function checkCodexWindowsSandbox(workspaceRoot: string): CheckResult {
  try {
    const binary = resolveCodexBinary(workspaceRoot);
    const choice = resolveWindowsSandboxChoice(workspaceRoot);
    const config = buildCodexReviewConfig('', [], choice);
    const probe = probeCodexSandboxRead(binary.launch, workspaceRoot, config);
    const byHand = probe.file ? codexSandboxReadByHand(binary.launch, workspaceRoot, config, probe.file) : null;
    return describeCodexSandboxCheck(choice, probe, byHand);
  } catch (err) {
    return { status: 'skip', version: `codex lane unavailable: ${errorMessage(err)}` };
  }
}

/** "a", "a and b", "a, b and c". */
function joinWithAnd(items: readonly string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Why this workspace's overview fetches the way it does (Spec 1647). */
export function describeOverviewPlan(plan: OverviewPlan): string {
  if (plan.mode === 'bundled') {
    if (plan.bypassed.length === 0) return 'bundled';
    const overridden = plan.bypassed.filter((b) => b.how === 'overridden').map((b) => b.concept);
    const disabled = plan.bypassed.filter((b) => b.how === 'disabled').map((b) => b.concept);
    const hidden = [
      ...(overridden.length > 0 ? [`the ${joinWithAnd(overridden)} ${overridden.length === 1 ? 'override' : 'overrides'}`] : []),
      ...(disabled.length > 0 ? [`the disabled ${joinWithAnd(disabled)}`] : []),
    ];
    return `bundled (overview-bundle override; bypasses ${hidden.join(' and ')})`;
  }
  const { cause } = plan;
  switch (cause.kind) {
    case 'bundle-disabled':
      return 'four calls: overview-bundle disabled';
    case 'preset-disabled':
      return `four calls: disabled by the ${cause.provider} preset`;
    case 'constituents': {
      const parts = [
        ...(cause.overridden.length > 0 ? [`${joinWithAnd(cause.overridden)} overridden`] : []),
        ...(cause.disabled.length > 0 ? [`${joinWithAnd(cause.disabled)} disabled`] : []),
      ];
      return `four calls: ${parts.join(', ')}`;
    }
  }
}

/** The doctor `overview` line: the mode, its reason, and the projected forge calls per hour. */
export function formatOverviewLine(plan: OverviewPlan): string {
  const { idle, churn } = projectHourlyForgeCalls(plan);
  return `${describeOverviewPlan(plan)} — ${idle} forge calls/h idle, ${churn} under constant invalidation`;
}

const AGY_INSTALL_HINT = 'install: curl -fsSL https://antigravity.google/cli/install.sh | bash, then run `agy` once to sign in';

/**
 * Presence check for the Antigravity CLI (agy) — the gemini lane's backend.
 * Uses resolveAgyBin (rejects the IDE symlink); never a bare `which agy`.
 */
function checkAgy(): CheckResult {
  const bin = resolveAgyBin();
  if (!bin) {
    return { status: 'skip', version: 'not installed', note: AGY_INSTALL_HINT };
  }
  return { status: 'ok', version: 'CLI' };
}

/**
 * Verify agy is authenticated via a tiny non-interactive --print probe.
 * Streams output and detects the OAuth URL on the *early* stream so an
 * unauthenticated agy reports "needs login" promptly (it would otherwise print
 * the URL and wait ~30s) — rather than stalling `codev doctor` for the full
 * auth wait.
 *
 * Resolves rather than rejecting for every agy outcome. The one exception is the
 * test-isolation guard inside `resolveAgyBin` (#1323), which throws
 * *synchronously* — before the promise exists — when a suite reaches this path
 * with no pinned `CODEV_AGY_BIN`. That is intentional loudness, but it means a
 * caller cannot catch it via `.catch()` on the returned promise.
 *
 * Shares the consult lane's auth cache (#1077): a fresh verdict is reported
 * without probing, so `codev doctor` on an unauthenticated agy does not open yet
 * another OAuth browser tab. When it does probe, it records the result for the
 * consult lane's benefit.
 */
function verifyAgy(): Promise<CheckResult> {
  const bin = resolveAgyBin();
  if (!bin) return Promise.resolve({ status: 'skip', version: 'not installed', note: AGY_INSTALL_HINT });

  const cached = checkCachedAgyAuth(bin);
  if (cached === 'unauth') {
    return Promise.resolve({ status: 'fail', version: 'needs login', note: 'run `agy` once to sign in (OAuth)' });
  }
  if (cached === 'auth') {
    return Promise.resolve({ status: 'ok', version: 'operational (cached)' });
  }

  return new Promise<CheckResult>((resolve) => {
    const proc = commandLaunch().spawn(bin, ['--print-timeout', '20s', '--print', 'Reply with just OK'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let settled = false;
    let scan = '';
    const out: string[] = [];
    let timer: ReturnType<typeof setTimeout>;

    const finish = (r: CheckResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { proc.kill('SIGTERM'); } catch { /* already gone */ }
      resolve(r);
    };

    timer = setTimeout(
      () => finish({ status: 'fail', version: 'timeout', note: 'check network connection / run `agy` to verify sign-in' }),
      30000,
    );

    const watch = (buf: Buffer, isStdout: boolean) => {
      const s = buf.toString('utf-8');
      if (isStdout) out.push(s);
      if (scan.length < 8192) {
        scan += s;
        // Fast path: OAuth URL appears immediately on an unauthenticated run.
        if (AGY_OAUTH_MARKERS.some((m) => scan.includes(m))) {
          // Share the verdict so a concurrent CMAP burst skips without spawning.
          recordAgyAuthState('unauth', bin);
          finish({ status: 'fail', version: 'needs login', note: 'run `agy` once to sign in (OAuth)' });
        }
      }
    };
    proc.stdout?.on('data', (b: Buffer) => watch(b, true));
    proc.stderr?.on('data', (b: Buffer) => watch(b, false));
    proc.on('error', () => finish({ status: 'fail', version: 'error', note: 'run `agy` to verify sign-in' }));
    proc.on('close', (code) => {
      const text = out.join('').trim();
      if (code === 0 && text.length > 0) {
        recordAgyAuthState('auth', bin);
        finish({ status: 'ok', version: 'operational' });
      } else {
        // Neither authenticated nor proven signed-out — record nothing, so the
        // consult lane re-probes rather than skipping a lane that may work.
        finish({ status: 'fail', version: 'not responding', note: 'run `agy` to verify sign-in' });
      }
    });
  });
}

/**
 * Find the project root with a codev/ directory
 */
function findWorkspaceRoot(): string | null {
  let current = process.cwd();
  while (current !== dirname(current)) {
    if (existsSync(resolve(current, 'codev'))) {
      return current;
    }
    if (existsSync(resolve(current, '.git'))) {
      return current;
    }
    current = dirname(current);
  }
  return null;
}

/**
 * Check if git remote is configured
 */
function checkGitRemote(): { hasRemote: boolean; remoteName?: string; remoteUrl?: string } {
  try {
    const result = spawnSync('git', ['remote', '-v'], { encoding: 'utf-8', timeout: 5000 });
    if (result.status === 0 && result.stdout.trim()) {
      const lines = result.stdout.trim().split('\n');
      if (lines.length > 0) {
        const match = lines[0].match(/^(\S+)\s+(\S+)/);
        if (match) {
          return { hasRemote: true, remoteName: match[1], remoteUrl: match[2] };
        }
      }
    }
    return { hasRemote: false };
  } catch {
    return { hasRemote: false };
  }
}

/**
 * Check codev directory structure
 */
function checkCodevStructure(workspaceRoot: string): { warnings: string[] } {
  const warnings: string[] = [];
  const codevDir = resolve(workspaceRoot, 'codev');

  // Check for deprecated roles/review-types/ directory
  const oldReviewTypes = resolve(codevDir, 'roles', 'review-types');
  if (existsSync(oldReviewTypes)) {
    warnings.push('Deprecated: roles/review-types/ still exists. Move contents to consult-types/');
  }

  // Check for git remote (required for builders to create PRs)
  const remoteCheck = checkGitRemote();
  if (!remoteCheck.hasRemote) {
    warnings.push('No git remote configured - builders cannot push branches or create PRs. Run: git remote add origin <url>');
  }

  // Architect state files must be gitignored; builder thread files versioned (#1192)
  warnings.push(...auditStateFileIgnore(workspaceRoot));

  return { warnings };
}

/**
 * Check if @cluesmith/codev is installed
 */
function checkNpmDependencies(): CheckResult {
  // If we're running as `codev doctor`, codev is definitely installed!
  // Get our own version from package.json
  try {
    // Find our own package.json (relative to this file's location in dist/commands/)
    const ownPkgPath = resolve(__dirname, '..', '..', 'package.json');
    if (existsSync(ownPkgPath)) {
      const pkgJson = JSON.parse(readFileSync(ownPkgPath, 'utf-8'));
      return { status: 'ok', version: pkgJson.version || 'installed' };
    }
  } catch {
    // Fall through to other checks
  }

  // Fallback: check if codev/afx commands exist
  if (commandExists('codev')) {
    const output = runCommand('codev', ['--version']);
    if (output) {
      return { status: 'ok', version: output.trim() };
    }
    return { status: 'ok', version: 'installed' };
  }

  if (commandExists('afx')) {
    return { status: 'ok', version: 'installed (via afx)' };
  }

  return {
    status: 'warn',
    version: 'not installed',
    note: 'npm i -g @cluesmith/codev',
  };
}

interface WarningInfo {
  name: string;
  issue: string;
  recommendation?: string;
}

/**
 * Main doctor function
 */
export async function doctor(): Promise<number> {
  let errors = 0;
  let warnings = 0;
  const warningDetails: WarningInfo[] = [];

  console.log(chalk.bold('Codev Doctor') + ' - Checking your environment');
  console.log('============================================');
  console.log('');

  // Check core dependencies
  console.log(chalk.bold('Core Dependencies') + ' (required for Agent Farm)');
  console.log('');

  for (const dep of CORE_DEPENDENCIES) {
    const result = checkDependency(dep);
    printStatus(dep.name, result);
    if (result.status === 'fail') errors++;
    if (result.status === 'warn') {
      warnings++;
      warningDetails.push({
        name: dep.name,
        issue: result.version,
        recommendation: result.note || (dep.minVersion ? `upgrade to >= ${dep.minVersion}` : undefined),
      });
    }
  }

  // Check npm package
  const npmResult = checkNpmDependencies();
  printStatus('@cluesmith/codev', npmResult);
  if (npmResult.status === 'warn') {
    warnings++;
    warningDetails.push({
      name: '@cluesmith/codev',
      issue: npmResult.version,
      recommendation: npmResult.note,
    });
  }

  console.log('');

  // Native Windows prerequisites (Spec 1658): Git Bash runs every Codev
  // script, and the forge scripts need jq. Neither ships with Windows.
  if (isWindows()) {
    console.log(chalk.bold('Windows Prerequisites') + ' (required on native Windows)');
    console.log('');
    const prereqRoot = findWorkspaceRoot();
    let prereqConfig: CodevConfig | null = null;
    if (prereqRoot !== null) {
      try {
        const { loadConfig } = await import('../lib/config.js');
        prereqConfig = loadConfig(prereqRoot);
      } catch {
        prereqConfig = null;
      }
    }
    const windowsResults = [
      ...checkWindowsPrerequisites(windowsPrereqDeps(prereqRoot, prereqConfig)),
      ...checkWindowsPathsAndState(windowsPathDeps(prereqRoot)),
    ];
    for (const result of windowsResults) {
      printStatus(result.name, result);
      if (result.status === 'fail') errors++;
      if (result.status === 'warn') {
        warnings++;
        warningDetails.push({ name: result.name, issue: result.version, recommendation: result.note });
      }
    }
    console.log('');
  }

  // Check AI CLI dependencies
  console.log(chalk.bold('AI CLI Dependencies') + ' (at least one required)');
  console.log('');

  let aiCliCount = 0;
  const installedAiClis: string[] = [];

  // Claude: the installed CLI the claude lane runs (#1912). Not a bundled
  // dependency, so it can be absent, and then it does not count as installed.
  // Both Claude rows read the workspace `.env` as consult does, so they see the same pin and keys.
  const claudeWorkspaceRoot = findWorkspaceRoot();
  const claudeEnv = envWithWorkspaceDotenv(claudeWorkspaceRoot);
  const claude = checkClaude(claudeEnv.env);
  printStatus('Claude', claude.result);
  if (claude.bin) {
    installedAiClis.push('Claude');
  } else {
    warnings++;
    warningDetails.push({ name: 'Claude', issue: claude.result.version, recommendation: claude.result.note });
  }

  // Check CLI-based AI dependencies (Codex, OpenCode)
  for (const dep of AI_DEPENDENCIES) {
    const result = checkDependency(dep);
    if (result.status === 'ok') {
      installedAiClis.push(dep.name);
    }
    printStatus(dep.name, result);
  }

  // gemini lane → Antigravity CLI (agy): custom presence check (resolveAgyBin
  // rejects the IDE symlink; a bare `which agy` would resolve the wrong binary).
  const agyPresence = checkAgy();
  if (agyPresence.status === 'ok') installedAiClis.push('Gemini (agy)');
  printStatus('Gemini (agy)', agyPresence);

  // Verify installed CLIs are actually operational
  console.log('');
  console.log(chalk.bold('AI Model Verification') + ' (checking auth & connectivity)');
  console.log('');

  // Verify Claude's login via the CLI, with no model call
  if (claude.bin) {
    console.log(chalk.blue(`  ⋯ ${'Claude'.padEnd(12)} verifying...`));
    process.stdout.write('\x1b[1A\x1b[2K');
    const claudeResult = verifyClaudeViaCli(claude.bin, claudeWorkspaceRoot, claudeEnv);
    printStatus('Claude', claudeResult);
    if (claudeResult.status === 'ok') {
      aiCliCount++;
    } else {
      warnings++;
      warningDetails.push({
        name: 'Claude',
        issue: claudeResult.version,
        recommendation: claudeResult.note,
      });
    }
  }

  // Verify CLI-based models (agy handled separately below — custom OAuth probe)
  for (const cliName of installedAiClis.filter(n => n !== 'Claude' && n !== 'Gemini (agy)')) {
    console.log(chalk.blue(`  ⋯ ${cliName.padEnd(12)} verifying...`));
    process.stdout.write('\x1b[1A\x1b[2K');

    const result = verifyAiModel(cliName);
    printStatus(cliName, result);

    if (result.status === 'ok') {
      aiCliCount++;
    } else if (result.status === 'fail') {
      warnings++;
      warningDetails.push({
        name: cliName,
        issue: result.version,
        recommendation: result.note,
      });
    }
  }

  // Verify the gemini lane (agy) via its custom OAuth-aware probe so an
  // agy-only setup still counts as an operational model.
  if (installedAiClis.includes('Gemini (agy)')) {
    console.log(chalk.blue(`  ⋯ ${'Gemini (agy)'.padEnd(12)} verifying...`));
    process.stdout.write('\x1b[1A\x1b[2K');
    const agyVerify = await verifyAgy();
    printStatus('Gemini (agy)', agyVerify);
    if (agyVerify.status === 'ok') {
      aiCliCount++;
    } else if (agyVerify.status === 'fail') {
      warnings++;
      warningDetails.push({
        name: 'Gemini (agy)',
        issue: agyVerify.version,
        recommendation: agyVerify.note,
      });
    }
  }

  // Windows: can the codex lane's sandbox read the workspace? (#2037). One sandboxed read with
  // the lane's own binary and settings, no model call. Gated like the other AI-CLI checks: only
  // when Codex is installed, the same condition under which doctor verifies the Codex login.
  if (isWindows() && claudeWorkspaceRoot && installedAiClis.includes('Codex')) {
    const sandboxCheck = checkCodexWindowsSandbox(claudeWorkspaceRoot);
    printStatus('Codex sandbox', sandboxCheck);
    if (sandboxCheck.status === 'warn') {
      warnings++;
      warningDetails.push({ name: 'Codex sandbox', issue: sandboxCheck.version, recommendation: sandboxCheck.note });
    }
  }

  if (aiCliCount === 0) {
    console.log('');
    console.log(chalk.red('  ✗') + ' No AI model operational! Check API keys and authentication.');
    errors++;
  }

  // Warn if OpenCode is configured as architect shell (unsupported)
  try {
    const { loadConfig } = await import('../lib/config.js');
    const root = findWorkspaceRoot();
    if (root) {
      const config = loadConfig(root) as Record<string, unknown>;
      const shell = config?.shell as Record<string, unknown> | undefined;
      // Diagnose the harness a PERSISTED shell config selects for a role, WITHOUT
      // CLI/env overrides (doctor reports on the persisted config, not a one-off
      // `--architect-cmd`/`TOWER_*_CMD` run). Mirrors resolveHarness's precedence
      // but never throws (doctor reports; it does not launch), and is shared by
      // both role branches so they can't drift:
      //   • explicit shell.<role>Harness — a same-named CUSTOM harness is the
      //     sanctioned escape hatch and wins over retirement (built-in → custom →
      //     retired), so an explicit `gemini` backed by a `harness.gemini`
      //     definition is NOT flagged (following doctor's own advice clears it);
      //   • auto-detected shell.<role> command — retirement applies regardless of
      //     custom harnesses, because auto-detection resolves the built-in
      //     namespace only (Issue #1338), so a bare `gemini …` command is flagged.
      const customHarnesses = config?.harness as Record<string, unknown> | undefined;
      const resolveShell = (role: 'architect' | 'builder'): { name: string | undefined; retirement: string | undefined } => {
        const explicit = shell?.[`${role}Harness`] as string | undefined;
        if (explicit) {
          const hasCustom = !!customHarnesses && Object.prototype.hasOwnProperty.call(customHarnesses, explicit);
          return { name: explicit, retirement: hasCustom ? undefined : getRetirement(explicit) };
        }
        const raw = shell?.[role];
        const cmd = Array.isArray(raw) ? (raw as string[]).join(' ') : (raw as string ?? '');
        const detected = cmd ? detectHarnessFromCommand(cmd) : undefined;
        return { name: detected, retirement: detected ? getRetirement(detected) : undefined };
      };
      const architect = resolveShell('architect');
      const builder = resolveShell('builder');

      // --- Architect shell ---
      if (architect.name === 'opencode') {
        console.log('');
        console.log(chalk.yellow('  ⚠') + ' OpenCode is configured as architect shell — this is unsupported.');
        console.log(chalk.yellow('    ') + 'OpenCode uses file-based role injection that requires an ephemeral worktree.');
        console.log(chalk.yellow('    ') + 'Use a different shell for the architect (e.g., "claude --dangerously-skip-permissions").');
        warnings++;
        warningDetails.push({
          name: 'Shell config',
          issue: 'OpenCode configured as architect shell (unsupported)',
          recommendation: 'Set shell.architect to "claude --dangerously-skip-permissions" in .codev/config.json',
        });
      } else if (architect.retirement) {
        // Issue #1338: the built-in gemini harness is retired for BOTH roles
        // (Google ended consumer Gemini CLI access 2026-06-18). This branch
        // previously claimed gemini was "supported for builders, not architects";
        // that premise is now wrong — it is retired for builders too.
        console.log('');
        console.log(chalk.yellow('  ⚠') + ` ${architect.name} is configured as the architect shell — this harness is retired.`);
        console.log(chalk.yellow('    ') + architect.retirement);
        console.log(chalk.yellow('    ') + 'Use codex or claude for the architect (e.g., "codex" or "claude --dangerously-skip-permissions").');
        warnings++;
        warningDetails.push({
          name: 'Shell config',
          issue: `${architect.name} configured as architect shell (harness retired)`,
          // Cover both selectors: an explicit shell.architectHarness beats the
          // shell.architect command, so switching only the command wouldn't help.
          // The custom-harness name is the configured (retired) harness, not a
          // hard-coded "gemini", so the advice stays correct if another harness is
          // ever retired (RETIRED_HARNESSES is extensible).
          recommendation: `Set shell.architect / shell.architectHarness to "codex" or "claude --dangerously-skip-permissions" in .codev/config.json, or define a custom "${architect.name}" harness and select it explicitly via shell.architectHarness (a bare shell.architect command stays retired)`,
        });
      } else if (architect.name === 'codex') {
        // Issue #929: codex is a supported architect (config-driven).
        console.log('');
        console.log(chalk.green('  ✓') + ' codex is configured as architect shell — supported.');
        console.log(chalk.gray('    ') + 'Conversation resume is Claude-main-only; codex architects relaunch fresh with role injection.');
        console.log(chalk.gray('    ') + 'Select the architect harness via .codev/config.json (shell.architect / shell.architectHarness).');
      }

      // --- Builder shell (#1338) ---
      // A retired builder harness fails closed at spawn (Phase 2); doctor flags
      // the persisted config proactively so users learn before a spawn is rejected.
      if (builder.retirement) {
        console.log('');
        console.log(chalk.yellow('  ⚠') + ` ${builder.name} is configured as the builder shell — this harness is retired.`);
        console.log(chalk.yellow('    ') + builder.retirement);
        console.log(chalk.yellow('    ') + 'Use claude, codex, or opencode for builders (set shell.builder / shell.builderHarness in .codev/config.json).');
        warnings++;
        warningDetails.push({
          name: 'Shell config',
          issue: `${builder.name} configured as builder shell (harness retired)`,
          // Cover both selectors: an explicit shell.builderHarness beats the
          // shell.builder command, so switching only the command wouldn't help.
          // The custom-harness name is the configured (retired) harness, not a
          // hard-coded "gemini", so the advice stays correct if another harness is
          // ever retired (RETIRED_HARNESSES is extensible).
          recommendation: `Set shell.builder / shell.builderHarness to a supported harness (claude, codex, or opencode) in .codev/config.json, or define a custom "${builder.name}" harness and select it explicitly via shell.builderHarness (a bare shell.builder command stays retired)`,
        });
      }
    }
  } catch {
    // Config loading may fail in non-project contexts — skip warning
  }

  console.log('');

  const workspaceRoot = findWorkspaceRoot();

  // Migration backups (#1239): state migrations leave copies of the pre-migration
  // state behind — whole-directory `~/.agent-farm.bak-*` copies and the
  // `*.pre-merge-*` renames from db/consolidate.ts — and nothing ever removes
  // them. One was found at 18 GB three weeks after the migration that made it.
  // Report-only: these are the user's own state copies, so doctor surfaces age +
  // size + the removal command and leaves the decision to the human. QUIET BY
  // DEFAULT — the section prints only when a leftover exists.
  const migrationBackups = findMigrationBackups({ workspaceRoot });
  if (migrationBackups.length > 0) {
    const reclaimable = totalBytes(migrationBackups);
    console.log(chalk.bold('Migration Backups') + ' (leftover copies of pre-migration state)');
    console.log('');
    for (const backup of migrationBackups) {
      if (backup.stale) {
        console.log(`  ${chalk.yellow('⚠')} ${formatMigrationBackup(backup)}`);
        warnings++;
        warningDetails.push({
          name: 'Migration backup',
          issue: formatMigrationBackup(backup),
          recommendation: `nothing reaps these — if the migrated state is healthy, run: rm -rf "${backup.path}"`,
        });
      } else {
        console.log(
          `  ${chalk.dim('○')} ${formatMigrationBackup(backup)}` +
          chalk.dim(` (within the ${STALE_BACKUP_AGE_DAYS}-day verification window)`)
        );
      }
    }
    if (reclaimable > 0) {
      console.log('');
      console.log(chalk.dim(`  ${formatBytes(reclaimable)} reclaimable across ${migrationBackups.length} backup(s).`));
    }
    console.log('');
  }

  // Check codev directory structure (only if we're in a codev project)
  if (workspaceRoot && existsSync(resolve(workspaceRoot, 'codev'))) {
    console.log(chalk.bold('Codev Structure') + ' (project configuration)');
    console.log('');

    const structureCheck = checkCodevStructure(workspaceRoot);
    if (structureCheck.warnings.length === 0) {
      console.log(`  ${chalk.green('✓')} Project structure OK`);
    } else {
      for (const warning of structureCheck.warnings) {
        console.log(`  ${chalk.yellow('⚠')} ${warning}`);
        warnings++;
        warningDetails.push({
          name: 'Project structure',
          issue: warning,
        });
      }
    }
    console.log('');

    // Framework-file reference audit (#1011): the user's OWN codev/ overrides
    // (codev/protocols, codev/roles) must not instruct shell reads of framework
    // docs by literal path, which bypass the resolver and fail in fresh installs.
    // Scans the project's local overrides only (the shipped skeleton is the
    // framework's responsibility, guarded by its own CI). Warn-not-error, and a
    // true no-op (no output) when the project ships no protocol/role overrides.
    const codevRoot = resolve(workspaceRoot, 'codev');
    if (hasFrameworkOverrides(codevRoot)) {
      const frameworkRefs = auditFrameworkRefs(codevRoot);
      if (frameworkRefs.length === 0) {
        console.log(`  ${chalk.green('✓')} No literal-path shell reads of framework files in codev/ overrides`);
      } else {
        for (const finding of frameworkRefs) {
          console.log(`  ${chalk.yellow('⚠')} ${formatFrameworkRefFinding(finding)}`);
          warnings++;
          warningDetails.push({
            name: 'Framework refs',
            issue: `codev/${formatFrameworkRefFinding(finding)}`,
            recommendation: 'Deliver framework content via spawn/porch inline; see the "Framework files" convention in CLAUDE.md / AGENTS.md',
          });
        }
      }
      console.log('');
    }

    // Protocol PR-gate audit (#943): a PR-producing protocol whose resolved
    // definition (local override included) lost its `pr` gate will silently
    // stop surfacing PRs in Needs Attention (post-#927). Warn loudly; non-fatal.
    console.log(chalk.bold('Protocol PR Gates') + ' (Needs Attention surfacing)');
    console.log('');
    const prGateWarnings = auditPrGates(workspaceRoot);
    if (prGateWarnings.length === 0) {
      console.log(`  ${chalk.green('✓')} All PR-producing protocols are pr-gated`);
    } else {
      for (const w of prGateWarnings) {
        console.log(`  ${chalk.yellow('⚠')} ${formatPrGateWarning(w)}`);
        warnings++;
        warningDetails.push({
          name: `Protocol ${w.protocol}`,
          issue: 'no `pr` gate on PR-creating phase — PRs will not surface in Needs Attention',
          recommendation: 'Add "gate": "pr" to its PR-creating phase, or remove the local override',
        });
      }
    }
    console.log('');

    // Framework drift (#1210): a project-local copy (tier-1 `.codev/` or tier-2 `codev/`) of a
    // framework file that also ships in the installed skeleton silently shadows the package — a
    // stale snapshot of an old default keeps winning resolution forever, with no signal. And the
    // installed skeleton can itself be a version behind. Both are invisible in normal operation.
    // Report-only (never mutates a user file), and QUIET BY DEFAULT: the section prints only when it
    // has something actionable to say — a shadow exists OR the skeleton is behind. No overrides +
    // up-to-date/offline => true no-op (no section at all).
    const drift = auditProtocolDrift(workspaceRoot);
    // Test seam: `CODEV_DOCTOR_FAKE_LATEST` injects the npm-latest version so the
    // staleness-only "behind" integration branch is e2e-testable without a live
    // registry. Unset in real use → the actual `npm view` lookup runs.
    const fakeLatest = process.env.CODEV_DOCTOR_FAKE_LATEST;
    const staleness = checkSkeletonStaleness(fakeLatest ? () => fakeLatest : undefined);
    if (drift.length > 0 || staleness.behind) {
      // Header parenthetical reflects the actual finding: the shadowing subtitle is only accurate
      // when a local shadow exists; in the staleness-only path (no shadows, skeleton behind) it
      // would be false, so use a staleness-specific subtitle instead.
      const subtitle = drift.length > 0
        ? 'local copies shadowing the installed skeleton'
        : 'installed skeleton is behind npm latest';
      console.log(chalk.bold('Framework Drift') + ` (${subtitle})`);
      console.log('');

      // Staleness line. Only `behind` is a warning; up-to-date / uncheckable lines are informational
      // and shown only because the section is already open (a shadow or a behind result opened it).
      if (staleness.behind) {
        console.log(`  ${chalk.yellow('⚠')} ${formatStaleness(staleness)}`);
        warnings++;
        warningDetails.push({
          name: 'Skeleton staleness',
          issue: `installed ${staleness.installed} < latest ${staleness.latest}`,
          recommendation: 'run: codev update (and reinstall @cluesmith/codev if globally out of date)',
        });
      } else {
        console.log(`  ${chalk.dim('○')} ${formatStaleness(staleness)}`);
      }

      // Shadow drift. `differs` => adjudicate warning; `identical` => informational (redundant copy).
      // The skeleton version IS the installed package version (the skeleton ships with the
      // package), which staleness already resolved — name it in each drift line per the spec.
      const skeletonVersion = staleness.installed;
      const differs = drift.filter((f) => f.status === 'differs');
      const identical = drift.filter((f) => f.status === 'identical');
      for (const f of differs) {
        console.log(`  ${chalk.yellow('⚠')} ${formatDriftFinding(f, skeletonVersion)}`);
        warnings++;
        warningDetails.push({
          name: 'Framework drift',
          issue: `${f.tier}/${f.relativePath} differs from installed skeleton v${skeletonVersion} (customized or stale?)`,
          recommendation: 'review vs the installed skeleton; if unintentional, remove the local copy so resolution falls back to the package',
        });
      }
      for (const f of identical) {
        console.log(`  ${chalk.dim('○')} ${formatDriftFinding(f, skeletonVersion)}`);
      }
      console.log('');
    }

    // Full forge concept reporting: every known concept with resolution source and executable check
    const forgeConfig = loadForgeConfig(workspaceRoot);
    const provider = forgeConfig?.provider ?? 'github';
    console.log(chalk.bold('Forge Concepts') + ` (provider: ${provider})`);
    console.log('');

    // Validate user overrides first
    if (forgeConfig && Object.keys(forgeConfig).length > 0) {
      const validationResults = validateForgeConfig(forgeConfig);
      for (const r of validationResults) {
        if (r.status === 'unknown_concept' || r.status === 'empty_command') {
          console.log(`  ${chalk.yellow('⚠')} ${r.message}`);
          warnings++;
          warningDetails.push({ name: 'Forge concepts', issue: r.message });
        }
      }
    }

    // Report every known concept with source and executable availability
    const resolutions = resolveAllConcepts(forgeConfig);
    const missingExecs = new Set<string>();

    for (const r of resolutions) {
      if (r.source === 'disabled') {
        console.log(`  ${chalk.dim('○')} ${r.concept.padEnd(20)} ${chalk.dim('disabled')}`);
        continue;
      }

      const sourceLabel = r.source === 'override' ? chalk.cyan('override') : r.source === 'preset' ? chalk.blue('preset') : chalk.dim('default');
      const execName = r.executable ?? '—';
      const execInstalled = r.executable ? commandExists(r.executable) : true;

      if (execInstalled) {
        console.log(`  ${chalk.green('✓')} ${r.concept.padEnd(20)} ${sourceLabel}  ${chalk.dim(execName)}`);
      } else {
        console.log(`  ${chalk.yellow('⚠')} ${r.concept.padEnd(20)} ${sourceLabel}  ${chalk.red(execName + ' not found')}`);
        missingExecs.add(r.executable!);
      }
    }

    // How the overview will fetch, why, and what it costs (Spec 1647).
    console.log(`  ${chalk.blue('-')} ${'overview'.padEnd(20)} ${formatOverviewLine(resolveOverviewPlan(forgeConfig))}`);

    if (missingExecs.size > 0) {
      warnings++;
      warningDetails.push({
        name: 'Forge executables',
        issue: `${missingExecs.size} executable(s) not found: ${[...missingExecs].join(', ')}`,
        recommendation: `Install missing tools or adjust forge config`,
      });
    }

    // Tracker auth for hybrid providers (spec 719, #1740): they hold the issues,
    // so report their own login. Skipped when the tracker's CLI is missing (the
    // executable warning above already says so) or auth-status is disabled.
    const trackerAuth = resolutions.find((r) => r.concept === 'auth-status');
    if (isHybridProvider(provider) && trackerAuth?.command && (!trackerAuth.executable || !missingExecs.has(trackerAuth.executable))) {
      const label = `${provider} auth`;
      const recommendation = TRACKER_LOGIN_HINTS[provider.toLowerCase()] ?? `check the ${provider} credentials`;
      let authOutput: unknown = null;
      try {
        authOutput = executeForgeCommandSync('auth-status', {}, { raw: true, forgeConfig, cwd: workspaceRoot });
      } catch {
        authOutput = null;
      }
      if (authOutput !== null) {
        const accountMatch = typeof authOutput === 'string' ? authOutput.match(/^\s*Email:\s*(\S+)/m) : null;
        console.log(`  ${chalk.green('✓')} ${label.padEnd(20)} ${accountMatch ? `authenticated as ${accountMatch[1]}` : 'authenticated'}`);
      } else {
        console.log(`  ${chalk.yellow('⚠')} ${label.padEnd(20)} not authenticated`);
        warnings++;
        warningDetails.push({ name: label, issue: 'not authenticated', recommendation });
      }
    }

    // gh auth check — for GitHub, and for hybrid providers, whose PR concepts
    // all run gh (the github default scripts), so a missing gh login means no PRs.
    const hybrid = isHybridProvider(provider);
    if ((provider === 'github' || hybrid) && commandExists('gh')) {
      try {
        const ghOptions = hybrid ? { raw: true, forgeConfig: { provider: 'github' }, cwd: workspaceRoot } : { raw: true };
        const result = executeForgeCommandSync('auth-status', {}, ghOptions);
        if (result) {
          const authOutput = typeof result === 'string' ? result : '';
          const accountMatch = authOutput.match(/Logged in to .+ account (\S+)/);
          const username = accountMatch ? accountMatch[1] : null;
          console.log(`  ${chalk.green('✓')} ${'gh auth'.padEnd(20)} ${username ? `authenticated as ${username}` : 'authenticated'}`);
        } else {
          console.log(`  ${chalk.yellow('⚠')} ${'gh auth'.padEnd(20)} not authenticated`);
          warnings++;
          warningDetails.push({ name: 'gh auth', issue: 'not authenticated', recommendation: 'run: gh auth login' });
        }
      } catch {
        console.log(`  ${chalk.yellow('⚠')} ${'gh auth'.padEnd(20)} not authenticated`);
        warnings++;
        warningDetails.push({ name: 'gh auth', issue: 'not authenticated', recommendation: 'run: gh auth login' });
      }
    }

    console.log('');
  }

  // Session log footprint (#1238). User-global (~/.agent-farm/logs), so this is
  // reported outside the project-scoped section. Tower sweeps aged-out logs, but
  // a machine that has not run a recent Tower — or has retention disabled — can
  // still be sitting on many GB, and that was invisible until this line existed.
  const sessionLogs = checkSessionLogs(resolve(AGENT_FARM_DIR, 'logs'));
  console.log(chalk.bold('Session Logs') + ' (~/.agent-farm/logs)');
  console.log('');
  if (sessionLogs.status === 'warn') {
    console.log(`  ${chalk.yellow('⚠')} ${sessionLogs.summary} ${chalk.blue(`(${sessionLogs.retentionNote})`)}`);
    warnings++;
    warningDetails.push({
      name: 'Session logs',
      issue: `${sessionLogs.summary} in ~/.agent-farm/logs`,
      recommendation: sessionLogs.recommendation,
    });
  } else if (sessionLogs.files === 0) {
    console.log(`  ${chalk.green('✓')} ${sessionLogs.summary}`);
  } else {
    console.log(`  ${chalk.green('✓')} ${sessionLogs.summary} ${chalk.blue(`(${sessionLogs.retentionNote})`)}`);
  }
  console.log('');

  // Process census (Spec 1658). On Windows, session teardown and the orphan
  // and husk sweeps read the process table through an inline PowerShell CIM
  // query; a machine where that is blocked (for example by policy) runs Tower
  // without them, which is not a supported configuration.
  if (isWindows()) {
    console.log(chalk.bold('Process Census') + ' (PowerShell CIM)');
    console.log('');
    try {
      const census = await listProcessCensus();
      console.log(`  ${chalk.green('✓')} Process census available (${census.length} processes)`);
    } catch (err) {
      const issue = `Process census unavailable: ${(err as Error).message}`;
      console.log(`  ${chalk.yellow('⚠')} ${issue}`);
      warnings++;
      warningDetails.push({
        name: 'Process census',
        issue,
        recommendation: 'Allow powershell.exe to run Get-CimInstance Win32_Process; without it Tower cannot tear down session trees or reap orphaned shellpers',
      });
    }

    // Per-session Job Objects (Phase 3b): the same helper Tower starts at boot,
    // bound here once. A failure means sessions run without a job, and a
    // process whose parent exited can outlive its session.
    const jobHelper = new WindowsJobHelper();
    try {
      const failure = await jobHelper.start();
      if (failure === null) {
        console.log(`  ${chalk.green('✓')} Per-session job objects available`);
      } else {
        const issue = `Per-session job objects unavailable: ${failure}`;
        console.log(`  ${chalk.yellow('⚠')} ${issue}`);
        warnings++;
        warningDetails.push({
          name: 'Per-session job objects',
          issue,
          recommendation: 'Allow powershell.exe in FullLanguage mode; without it a process whose parent exited can outlive its session',
        });
      }
    } finally {
      jobHelper.stop();
    }
    console.log('');
  }

  // Tower environment hygiene (#1219). A Tower that inherited a Claude Code
  // session's markers spawns agents whose transcripts are never saved, so they
  // cannot be resumed after a crash — silent until recovery time. Windows
  // exposes no way to read another process's environment, so the check is
  // reported as not available there rather than guessed (Spec 1658).
  console.log(chalk.bold('Tower Environment') + ` (port ${DEFAULT_TOWER_PORT})`);
  console.log('');
  if (isWindows()) {
    console.log(`  ${chalk.blue('-')} Session markers: not available on Windows (a process's environment cannot be read)`);
    const towerSession = checkWindowsTowerSession(await fetchTowerHealth(DEFAULT_TOWER_PORT));
    if (towerSession.status === 'warn') {
      console.log(`  ${chalk.yellow('⚠')} ${towerSession.summary}`);
      warnings++;
      warningDetails.push({ name: 'Tower session', issue: towerSession.summary, recommendation: towerSession.recommendation });
    } else if (towerSession.status === 'skipped') {
      console.log(`  ${chalk.blue('-')} ${towerSession.summary}`);
    } else {
      console.log(`  ${chalk.green('✓')} ${towerSession.summary}`);
    }
  } else {
    const towerPids = getProcessesOnPort(DEFAULT_TOWER_PORT);
    const towerEnv = checkTowerEnv(
      () => (towerPids.length > 0 ? readProcessEnv(towerPids[0]) : null),
      () => findShellperPids()
        .map(readProcessEnv)
        .filter((e): e is Record<string, string> => e !== null),
    );
    if (towerEnv.status === 'warn') {
      console.log(`  ${chalk.yellow('⚠')} ${towerEnv.summary}`);
      warnings++;
      warningDetails.push({
        name: 'Tower environment',
        issue: towerEnv.summary,
        recommendation: towerEnv.recommendation,
      });
    } else if (towerEnv.status === 'skipped') {
      console.log(`  ${chalk.blue('-')} ${towerEnv.summary}`);
    } else {
      console.log(`  ${chalk.green('✓')} ${towerEnv.summary}`);
    }
  }
  console.log('');

  // Summary
  console.log('============================================');
  if (errors > 0) {
    console.log(chalk.red.bold('FAILED') + ` - ${errors} required dependency/dependencies missing`);
    console.log('');
    console.log('Install missing dependencies and run this command again.');
    return 1;
  } else if (warnings > 0) {
    const issueWord = warnings === 1 ? 'issue' : 'issues';
    console.log(chalk.yellow.bold('OK with warnings') + ` - ${warnings} ${issueWord} detected`);
    console.log('');
    for (const w of warningDetails) {
      let line = `  ${chalk.yellow('⚠')} ${w.name}: ${w.issue}`;
      if (w.recommendation) {
        line += chalk.blue(` → ${w.recommendation}`);
      }
      console.log(line);
    }
    return 0;
  } else {
    console.log(chalk.green.bold('ALL OK') + ' - Your environment is ready for Codev!');
    return 0;
  }
}
