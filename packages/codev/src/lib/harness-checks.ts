/**
 * The harness CLIs' install and sign-in checks (Spec 2041): claude, codex and opencode. One module
 * that `codev doctor` and Tower both call, so a machine never has two detectors that disagree.
 *
 * Doctor prints the rows (`CheckResult`) these return, as it always has. Tower reads them through
 * `checkHarnesses`, which reduces each harness to installed / signed in, for `GET /api/machine`.
 *
 * Every check is asynchronous: Tower runs them while it serves, and a CLI that takes its full
 * timeout must never stall Tower's event loop. Spawning goes through `commandLaunch()` (the
 * claude reads through `claudeLaunch`), which keeps Windows `.cmd` wrapping.
 *
 * "Signed in" means the harness CLI's own login: `claude auth status` (with the child env the
 * claude lane builds), `codex login status`. opencode is multi-provider and has no login of its
 * own to ask about, so doctor only checks that it runs and Tower reports its sign-in as not
 * checked.
 */

import { spawn } from 'node:child_process';
import { commandLaunch } from './platform/command-launch.js';
import {
  assertApiKeyPresent,
  assertClaudeVersion,
  assertLoggedIn,
  buildClaudeChildEnv,
  describeWithheldKeys,
  readClaudeAuthStatusAsync,
  readClaudeVersionAsync,
  resolveClaudeAuthMode,
  resolveClaudeBin,
  type ClaudeAuthMode,
  type ClaudeAuthStatus,
} from './claude-cli.js';
import { claudePlanName } from './claude-plan.js';

/** One row of `codev doctor`. */
export interface CheckResult {
  status: 'ok' | 'warn' | 'fail' | 'skip';
  version: string;
  note?: string;
}

/** A CLI doctor checks for presence and version. */
export interface Dependency {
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

const isMacOS = process.platform === 'darwin';

/** How long a version probe may take before it counts as no answer. */
const VERSION_PROBE_TIMEOUT_MS = 5000;

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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

/** What a finished CLI run left: `spawnSync`'s fields, read asynchronously. */
interface RunResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** How long a CLI sent SIGTERM at its timeout has to exit before it is killed outright. */
const KILL_GRACE_MS = 2000;

/**
 * Run `command args` with no shell, collecting its output. Past `timeout` it is sent SIGTERM and
 * reported with that signal, as `spawnSync`'s timeout reports it; one that ignores SIGTERM is
 * killed outright after a grace period, so a hung CLI never leaves a check pending. A command that
 * cannot be started resolves with no status and no signal. Throws only when the launch itself
 * cannot be built.
 */
function runCli(command: string, args: string[], options: { timeout: number; env: NodeJS.ProcessEnv }): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = commandLaunch().spawn(command, args, { env: options.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        finish({ status: null, signal: 'SIGTERM', stdout, stderr });
      }, KILL_GRACE_MS);
    }, options.timeout);
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf-8'); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf-8'); });
    child.on('error', () => finish({ status: null, signal: null, stdout, stderr }));
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => finish({ status: code, signal, stdout, stderr }));
  });
}

/**
 * Whether `cmd` is on `env`'s PATH. POSIX asks `which`, as doctor always has; Windows walks PATH
 * with PATHEXT.
 */
function commandExists(cmd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return commandLaunch().commandExistsAsync(cmd, () => new Promise((resolve) => {
    // windows-console: posix-only (the POSIX probe; Windows uses the PATHEXT lookup)
    const child = spawn('which', [cmd], { stdio: 'ignore', env });
    child.on('close', (code) => resolve(code === 0));
    child.on('error', () => resolve(false));
  }), env);
}

/** Run a command and get its trimmed stdout, or null when it fails or cannot start. */
async function runCommand(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  try {
    const result = await runCli(cmd, args, { timeout: VERSION_PROBE_TIMEOUT_MS, env });
    if (result.status === 0) {
      return result.stdout.trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Check a single dependency: installed, and at or above its minimum version.
 */
export async function checkDependency(dep: Dependency, env: NodeJS.ProcessEnv = process.env): Promise<CheckResult> {
  if (!(await commandExists(dep.command, env))) {
    const hint = isMacOS ? dep.installHint.macos : dep.installHint.linux;
    return {
      status: dep.required ? 'fail' : 'skip',
      version: 'not installed',
      note: hint,
    };
  }

  // Get version
  const output = await runCommand(dep.command, dep.versionArg.split(' '), env);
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

// AI CLI dependencies - at least one required
// Note: the claude lane's CLI is checked separately via checkClaude, which resolves
// and version-checks the binary exactly as the lane does (#1912).
// Note: the gemini lane now uses the Antigravity CLI (agy) — checked separately
// via resolveAgyBin (the bare `which agy` resolves to the IDE symlink, not the CLI).
export const AI_DEPENDENCIES: Dependency[] = [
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

/** What `verifyAiModel` makes of a run: the row, and whether it is a sign-in failure. */
interface ModelVerification {
  result: CheckResult;
  /** True when the CLI said it is not signed in. */
  authError: boolean;
}

async function verifyModel(modelName: string, env: NodeJS.ProcessEnv): Promise<ModelVerification> {
  const config = VERIFY_CONFIGS[modelName];
  if (!config) {
    return { result: { status: 'skip', version: 'unknown model' }, authError: false };
  }

  try {
    const result = await runCli(config.command, config.args, { timeout: config.timeout, env });

    const stdout = result.stdout || '';
    const stderr = result.stderr || '';

    if (config.successCheck({ status: result.status, stdout, stderr })) {
      return { result: { status: 'ok', version: 'operational' }, authError: false };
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
      return { result: { status: 'fail', version: 'auth error', note: config.authHint }, authError: true };
    }

    // Check for timeout
    if (result.signal === 'SIGTERM' || combined.includes('timeout')) {
      return { result: { status: 'fail', version: 'timeout', note: 'check network connection' }, authError: false };
    }

    // Generic failure - include a snippet of the error for debugging
    const errorSnippet = (stderr || stdout).trim().split('\n').slice(-2).join(' ').substring(0, 60);
    const note = errorSnippet ? `${config.authHint} (${errorSnippet}...)` : config.authHint;
    return { result: { status: 'fail', version: 'not responding', note }, authError: false };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'unknown error';
    return { result: { status: 'fail', version: 'error', note: `${config.authHint} (${errMsg})` }, authError: false };
  }
}

/**
 * Verify an AI model is operational using CLI-specific auth checks
 */
export async function verifyAiModel(modelName: string, env: NodeJS.ProcessEnv = process.env): Promise<CheckResult> {
  return (await verifyModel(modelName, env)).result;
}

/** What `checkClaude` found: the row, the binary when it is usable, and whether one was found. */
export interface ClaudePresence {
  result: CheckResult;
  /** Set only on an ok row; only then is the login checked. */
  bin: string | null;
  /** A claude binary was resolved, whatever its version. */
  found: boolean;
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
 * `env` is where the pin and `PATH` are read: doctor passes `process.env` with the workspace `.env`
 * merged under it, so a `CODEV_CLAUDE_BIN` set only in `.env` is honoured here as it is by consult.
 *
 * This also catches the test-isolation guard (#1323) that `resolveClaudeBin` throws for an
 * unpinned lookup under a test runner. The guard has already done its job by then (nothing was
 * resolved or run), and its message lands in the row, where a test asserting on the rows sees it.
 */
export async function checkClaude(env: NodeJS.ProcessEnv): Promise<ClaudePresence> {
  let bin: string;
  try {
    bin = resolveClaudeBin(env);
  } catch (err) {
    return { result: { status: 'warn', version: 'not found', note: errorMessage(err) }, bin: null, found: false };
  }

  let version: string;
  try {
    version = await readClaudeVersionAsync(bin, env);
  } catch (err) {
    return { result: { status: 'warn', version: '(version unknown)', note: errorMessage(err) }, bin: null, found: true };
  }

  try {
    assertClaudeVersion(version);
  } catch (err) {
    return { result: { status: 'warn', version, note: errorMessage(err) }, bin: null, found: true };
  }
  return { result: { status: 'ok', version }, bin, found: true };
}

/** What `verifyClaudeViaCli` found: the row, and the login it read (null when none was read). */
export interface ClaudeLogin {
  result: CheckResult;
  /** True or false as claude reported it; null when it could not be read. */
  loggedIn: boolean | null;
  /** The login's plan, named by `claudePlanName` (`Ultra`, `Pro`); null when claude reported none. */
  plan: string | null;
}

/**
 * Verify the claude lane's login without a model call (#1912): `claude auth status`, run with the
 * child env the lane would build from `workspaceRoot` (its `consult.claudeAuth`) and `env`. So a
 * key the lane would withhold is reported as withheld, naming where it came from, and a login the
 * review would not see is not reported as working.
 *
 * `workspaceRoot` decides the auth mode: doctor passes its workspace root, and Tower the home
 * directory, so Tower reads machine config only, whatever its cwd.
 *
 * Any problem is a warning carrying the lane's own message: the mode's remedy when logged out
 * (`claude auth login`, or the key in `api-key` mode),
 * the output excerpt when `auth status` is unparseable, the missing key in `api-key` mode, and a
 * config error for an unknown `consult.claudeAuth`.
 */
export async function verifyClaudeViaCli(
  bin: string,
  workspaceRoot: string | null,
  { env: processEnv, fromDotenv }: { env: NodeJS.ProcessEnv; fromDotenv: Set<string> },
): Promise<ClaudeLogin> {
  let status: ClaudeAuthStatus;
  let withheld: string[];
  let mode: ClaudeAuthMode;
  let modeSource: string | null;
  try {
    ({ mode, source: modeSource } = resolveClaudeAuthMode(workspaceRoot ?? process.cwd()));
    const child = buildClaudeChildEnv(processEnv, mode);
    withheld = child.withheld;
    assertApiKeyPresent(child.env, mode, modeSource);
    status = await readClaudeAuthStatusAsync(bin, child.env);
  } catch (err) {
    return { result: { status: 'warn', version: 'auth unknown', note: errorMessage(err) }, loggedIn: null, plan: null };
  }

  try {
    assertLoggedIn(status, { mode, modeSource, withheld });
  } catch (err) {
    return { result: { status: 'warn', version: 'not logged in', note: errorMessage(err) }, loggedIn: false, plan: null };
  }

  const withheldNote = describeWithheldKeys(withheld, fromDotenv);
  return {
    result: { status: 'ok', version: `logged in (${status.authMethod})`, ...(withheldNote ? { note: withheldNote } : {}) },
    loggedIn: true,
    plan: claudePlanName(status),
  };
}

// ---------------------------------------------------------------------------
// Tower's reading: installed and signed in, per harness
// ---------------------------------------------------------------------------

/** The harnesses Tower reports on. */
export const CHECKED_HARNESSES = ['claude', 'codex', 'opencode'] as const;
export type CheckedHarness = (typeof CHECKED_HARNESSES)[number];

/** One harness, as Tower reports it: the outcome of doctor's checks, reduced. */
export interface HarnessCheck {
  name: CheckedHarness;
  installed: boolean;
  /** True or false as the CLI reported it; null when not checked or not readable. */
  signedIn: boolean | null;
  /** The plan the login reports (Spec 2093): claude's, named by `claudePlanName`; null for the others. */
  plan: string | null;
  /** For a person: why `signedIn` is null, or what the check said when either is false. */
  reason: string | null;
}

/**
 * The command that signs a harness in (Spec 2104 I7, #2102), or null for one with no login of
 * its own (opencode is multi-provider) or one Codev does not check.
 */
export function signInCommand(name: string): string | null {
  if (name === 'claude') return 'claude auth login';
  if (name === 'codex') return 'codex login';
  return null;
}

/**
 * What every surface says of an agent Tower holds back because `name` reports signed out (Spec 2104
 * S1, #2102): `not signed in`, the sign-in command, and that Tower starts it once signed in.
 */
export function notSignedInWords(name: string): string {
  const command = signInCommand(name);
  const how = command === null ? `sign ${name} in` : `run \`${command}\``;
  return `not signed in: ${how} on this machine, and Tower starts it within a minute`;
}

/**
 * Spec 2104 S1: the words for an agent whose sign-in Tower did not check because its command names
 * no harness Codev knows. `command` is the command's first word; `setting` is where a person names
 * its harness (`shell.architectHarness` in .codev/config.json, …).
 */
export function signInNotCheckedWords(command: string, setting: string): string {
  return `sign-in not checked: its command \`${command}\` names no harness Codev knows, so Tower cannot tell ` +
    `which sign-in it needs; set ${setting} to name its harness`;
}

/** A row's version and note, as one line for a person. */
function rowText(result: CheckResult): string {
  return result.note ? `${result.version}: ${result.note}` : result.version;
}

async function checkClaudeHarness(root: string, env: NodeJS.ProcessEnv): Promise<HarnessCheck> {
  const presence = await checkClaude(env);
  if (!presence.found) {
    return { name: 'claude', installed: false, signedIn: null, plan: null, reason: rowText(presence.result) };
  }
  if (!presence.bin) {
    return { name: 'claude', installed: true, signedIn: null, plan: null, reason: `sign-in not checked: ${rowText(presence.result)}` };
  }
  const login = await verifyClaudeViaCli(presence.bin, root, { env, fromDotenv: new Set() });
  return {
    name: 'claude',
    installed: true,
    signedIn: login.loggedIn,
    plan: login.plan,
    reason: login.loggedIn === true ? null : rowText(login.result),
  };
}

async function checkCliHarness(name: 'codex' | 'opencode', env: NodeJS.ProcessEnv): Promise<HarnessCheck> {
  const dep = AI_DEPENDENCIES.find((d) => d.command === name);
  if (!dep) throw new Error(`no install check for ${name}`);
  const presence = await checkDependency(dep, env);
  // An optional CLI's row is skipped only when it is not on PATH.
  if (presence.status === 'skip') {
    return { name, installed: false, signedIn: null, plan: null, reason: rowText(presence) };
  }
  if (name === 'opencode') {
    return { name, installed: true, signedIn: null, plan: null, reason: 'sign-in not checked: opencode is multi-provider and has no login of its own' };
  }
  if (presence.status !== 'ok') {
    return { name, installed: true, signedIn: null, plan: null, reason: `sign-in not checked: ${rowText(presence)}` };
  }
  const verification = await verifyModel(dep.name, env);
  if (verification.result.status === 'ok') return { name, installed: true, signedIn: true, plan: null, reason: null };
  if (verification.authError) return { name, installed: true, signedIn: false, plan: null, reason: rowText(verification.result) };
  return { name, installed: true, signedIn: null, plan: null, reason: rowText(verification.result) };
}

/**
 * Run one harness's checks. `root` decides claude's auth mode (Tower passes the home directory);
 * `env` is where every CLI is looked up and run.
 */
export function checkHarness(name: CheckedHarness, { root, env }: { root: string; env: NodeJS.ProcessEnv }): Promise<HarnessCheck> {
  return name === 'claude' ? checkClaudeHarness(root, env) : checkCliHarness(name, env);
}
