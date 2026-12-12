/**
 * Spec 2136: a scratch Tower running the person's own Claude Code, for recording live-card captures
 * (phase 4) and for the end-to-end and contract runs (phase 9). The measurements' `scratch-tower.sh`
 * (codev/experiments/2136-conversation-view-measurements/) as a module.
 *
 * - One short run folder, `/tmp/c2136-<port>` (a shellper socket path must stay under 104 bytes),
 *   holding Tower's HOME, state directory, socket directory, log and a scratch workspace. Port 4100,
 *   the machine's own Tower, is refused; nothing under `~/.agent-farm` is touched.
 * - Tower is given `CLAUDE_CONFIG_DIR=<the person's ~/.claude>`, so it reads the records Claude Code
 *   writes there.
 * - Claude Code is the person's own binary on their own HOME (its sign-in), started through a wrapper
 *   with `env -u CLAUDE_CONFIG_DIR`, the model fixed by `--model` on its command line (never `/model`),
 *   `--setting-sources project,local` (the person's user settings stay out), `--strict-mcp-config`
 *   (no MCP servers), and `DISABLE_AUTOUPDATER=1`. Tower adds its lifecycle reporter with `--settings`.
 * - `~/.claude/settings.json`'s `model` key is read before the run; `checkModelKeyUnchanged` fails the
 *   run if it changed. Nothing here writes under `~/.claude`; what Claude Code writes there in normal
 *   use (the session record, the folder trust) is its own.
 * - The workspace is neutral: a short path under `/tmp`, a fresh git repository named `sample-project`
 *   on branch `main`, a neutral identity set in the repository itself, no remote.
 * - Spec 2141: with `standIn`, no Claude Code starts. The wrapper runs Claude Code's scripted stand-in
 *   (`claude-stand-in-scripted.ts`) on Tower's own HOME, and Tower's Claude home and the stand-in's are
 *   the run folder's (`claude-home`): nothing is read or written under the person's `~/.claude`. Tower's
 *   PATH starts with a `claude` that answers only `--version` and `auth status` (Tower checks the
 *   sign-in before it starts an architect), so Tower never runs the real one either.
 */

import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, closeSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The built Tower this helper starts (with the Machine Manager off), under `dist/`. */
export const TOWER_ENTRY = 'agent-farm/servers/tower-server.js';
const DEFAULT_TOWER_JS = resolve(HERE, '../../dist', TOWER_ENTRY);
const LIVE_TOWER_PORT = 4100;
const OWNER_LINE = 'spec-2136 scratch claude tower';
/** The version the stand-in pass's `claude` reports: the scripted stand-in's record version (`RECORD_VERSION`). */
const STAND_IN_VERSION = '2.1.340';

export interface ScratchClaudeTowerOptions {
  port: number;
  /** A plain model alias, such as `haiku`, put on Claude Code's command line. */
  model: string;
  /** Tower's entry point; this package's build by default. */
  towerJs?: string;
  /** `alwaysThinkingEnabled` in the scratch workspace's own settings. */
  thinking?: boolean;
  /**
   * Launch Claude Code with `--dangerously-skip-permissions`, as Codev's own agents run (Spec 2141's
   * measurement of which asks still reach the PermissionRequest hook), in place of `--permission-mode default`.
   */
  skipPermissions?: boolean;
  /**
   * Keys merged into the settings file Tower passes Claude Code with `--settings` (the lifecycle
   * reporter's, which lives in this run's own state directory), just before Claude Code starts: for this
   * run only. Spec 2141: `skipDangerousModePermissionPrompt`, which Claude Code does not take from a
   * project's own settings. A `--settings` path outside the run folder stops the launch.
   */
  flagSettings?: Record<string, unknown>;
  /** More environment for Tower (test switches); never its state or socket directory, which stay the run folder's. */
  towerEnv?: Record<string, string>;
  /** More of the scratch workspace's own `.claude/settings.json` (hooks, permissions), merged over the defaults. */
  projectSettings?: Record<string, unknown>;
  /** More files for the scratch workspace, by path inside it; committed with the rest. */
  files?: Record<string, string | Buffer>;
  /**
   * Spec 2141: the path of Claude Code's stand-in (`claude-stand-in.ts`), run in its scripted mode in place
   * of Claude Code, for a pass of the contract check with no real session. Tower's Claude home and the
   * stand-in's are then the run folder's own.
   */
  standIn?: string;
  log?: (message: string) => void;
}

export interface ScratchClaudeTower {
  port: number;
  base: string;
  runDir: string;
  workspace: string;
  /** The workspace path as Tower's URLs encode it. */
  encodedWorkspace: string;
  key: string;
  /** The Claude Code directory the session records are in: the person's, or the run folder's with a stand-in. */
  claudeHome: string;
  /** Headers for Tower's HTTP routes. */
  headers(): Record<string, string>;
  /** The websocket subprotocols carrying the key. */
  wsProtocols(): string[];
  /** Stop Tower and every process of this run; `clean` removes the run folder afterwards. */
  stop(options?: { clean?: boolean }): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** The person's home directory, from the account database (not `$HOME`, which a caller may have set). */
export function realHome(): string {
  return userInfo().homedir;
}

/** The person's Claude Code directory: `~/.claude` under their real home. */
export function realClaudeHome(): string {
  return join(realHome(), '.claude');
}

/** `~/.claude/settings.json`'s `model` key: its value, `undefined` when absent, `null` when there is no file. */
export function readModelKey(): string | undefined | null {
  const path = join(realClaudeHome(), 'settings.json');
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const model = parsed.model;
  if (model === undefined) return undefined;
  if (typeof model !== 'string') throw new Error(`~/.claude/settings.json: model is not a string (${typeof model})`);
  return model;
}

/** Throws when the `model` key differs from `before` (the run must not have changed it). */
export function checkModelKeyUnchanged(before: string | undefined | null): void {
  const after = readModelKey();
  if (after !== before) {
    throw new Error(`~/.claude/settings.json's model key changed during the run: ${String(before)} → ${String(after)}`);
  }
}

function encodeWorkspacePath(path: string): string {
  return Buffer.from(path, 'utf8').toString('base64url');
}

function claudeBinary(): string {
  const found = execFileSync('/bin/sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim();
  if (!found) throw new Error('claude is not on PATH');
  return realpathSync(found);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Processes whose command line names this run's folder. */
function processesOf(tag: string): number[] {
  let out = '';
  try {
    out = execFileSync('pgrep', ['-f', tag], { encoding: 'utf8' });
  } catch (err) {
    if ((err as { status?: number }).status === 1) return [];
    throw err;
  }
  return out.split('\n').map(line => Number(line.trim())).filter(pid => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
}

async function portAnswers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) });
    return true;
  } catch {
    return false;
  }
}

interface WorkspaceExtras {
  projectSettings?: Record<string, unknown>;
  files?: Record<string, string | Buffer>;
}

function writeNeutralWorkspace(ws: string, wrapper: string, thinking: boolean, extras: WorkspaceExtras = {}): void {
  mkdirSync(join(ws, '.codev'), { recursive: true });
  mkdirSync(join(ws, 'src'), { recursive: true });
  mkdirSync(join(ws, '.claude'), { recursive: true });
  writeFileSync(join(ws, '.codev', 'config.json'), `${JSON.stringify({
    shell: { architect: wrapper, architectHarness: 'claude', shell: 'bash --noprofile --norc -i' },
  }, null, 2)}\n`);
  writeFileSync(join(ws, 'README.md'), '# Sample project\n\nA small fixture project. It holds one source file, src/fixture.ts.\n');
  writeFileSync(join(ws, 'src', 'fixture.ts'), 'export const fixture = 1;\nexport function double(n: number): number {\n  return n * 2;\n}\n');
  writeFileSync(join(ws, '.claude', 'settings.json'), `${JSON.stringify({ alwaysThinkingEnabled: thinking, ...extras.projectSettings }, null, 2)}\n`);
  writeFileSync(join(ws, '.gitignore'), '.claude/\n');
  const extraFiles = Object.keys(extras.files ?? {});
  for (const name of extraFiles) {
    const path = join(ws, name);
    if (!path.startsWith(`${ws}/`)) throw new Error(`a workspace file must be inside the workspace: ${name}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, extras.files![name]);
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ws, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Sample Author');
  git('config', 'user.email', 'sample-author');
  git('add', 'README.md', 'src', '.codev', '.gitignore', ...extraFiles);
  git('commit', '-qm', 'Sample project');
}

/** Start a scratch Tower and launch its workspace's architect (Claude Code). */
export async function startScratchClaudeTower(options: ScratchClaudeTowerOptions): Promise<ScratchClaudeTower> {
  const { port, model } = options;
  const log = options.log ?? (() => {});
  if (port === LIVE_TOWER_PORT) throw new Error('refusing: port 4100 is the machine\'s own Tower');
  if (!/^[a-z0-9.-]+$/.test(model)) throw new Error(`refusing: --model must be a plain alias such as haiku (${model})`);
  const towerJs = options.towerJs ?? DEFAULT_TOWER_JS;
  if (!existsSync(towerJs)) throw new Error(`no Tower build at ${towerJs} (run the build first)`);
  if (await portAnswers(port)) throw new Error(`port ${port} is in use`);

  const run = `/tmp/c2136-${port}`;
  if (existsSync(run)) throw new Error(`${run} exists: stop and clean the earlier run first`);
  for (const dir of ['agent-farm', 'home/.codev', 'usage-home', 'bin', 's']) mkdirSync(join(run, dir), { recursive: true });
  const runDir = realpathSync(run);
  writeFileSync(join(runDir, '.owner'), `${OWNER_LINE}, port ${port}\n`);
  writeFileSync(join(runDir, 'home', '.codev', 'config.json'), `${JSON.stringify({ machineManager: { enabled: false } }, null, 2)}\n`);

  const home = realHome();
  const user = userInfo().username;
  const wrapper = join(runDir, 'bin', 'cc');
  const flagLines: string[] = [];
  if (options.flagSettings !== undefined) {
    const extra = join(runDir, 'claude-flag-settings.json');
    writeFileSync(extra, `${JSON.stringify(options.flagSettings, null, 2)}\n`);
    const merge = 'const fs=require("fs");const [f,e]=process.argv.slice(1);const s=JSON.parse(fs.readFileSync(f,"utf8"));Object.assign(s,JSON.parse(fs.readFileSync(e,"utf8")));fs.writeFileSync(f,JSON.stringify(s,null,2)+"\\n");';
    flagLines.push(
      '# Spec 2141: keys for this run only, merged into the --settings file Tower passes (in this run folder).',
      'set -e',
      'args=("$@"); merged=0',
      'for ((i = 0; i < ${#args[@]}; i++)); do',
      '  if [ "${args[$i]}" = "--settings" ]; then',
      '    f="${args[$((i + 1))]}"',
      `    case "$f" in ${shellQuote(runDir)}/*) ;; *) echo "refusing: --settings outside the run folder" >&2; exit 1 ;; esac`,
      `    ${shellQuote(process.execPath)} -e ${shellQuote(merge)} "$f" ${shellQuote(extra)}`,
      '    merged=1',
      '  fi',
      'done',
      `if [ "$merged" = 0 ]; then set -- --settings ${shellQuote(extra)} "$@"; fi`,
    );
  }
  const claudeHome = options.standIn === undefined ? realClaudeHome() : join(runDir, 'claude-home');
  if (options.standIn !== undefined) {
    if (options.flagSettings !== undefined) throw new Error('flagSettings are for Claude Code, not its stand-in');
    mkdirSync(claudeHome, { recursive: true });
    mkdirSync(join(runDir, 'stand-in-bin'), { recursive: true });
    writeFileSync(join(runDir, 'stand-in-bin', 'claude'), [
      '#!/bin/sh',
      '# Spec 2141: the stand-in pass\'s claude, for Tower\'s install and sign-in checks only.',
      'case "$*" in',
      `  --version) echo '${STAND_IN_VERSION} (Claude Code)' ;;`,
      '  "auth status --json") echo \'{"loggedIn":true,"authMethod":"stand-in"}\' ;;',
      '  *) echo "the stand-in pass runs no Claude Code" >&2; exit 2 ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });
    const tsx = createRequire(import.meta.url).resolve('tsx/cli');
    writeFileSync(wrapper, [
      '#!/usr/bin/env bash',
      '# Spec 2141: Claude Code\'s scripted stand-in, on Tower\'s HOME and the run folder\'s Claude home: no real session.',
      `export CODEV_CLAUDE_STAND_IN=scripted CLAUDE_CONFIG_DIR=${shellQuote(claudeHome)}`,
      `exec ${shellQuote(process.execPath)} ${shellQuote(tsx)} ${shellQuote(options.standIn)} --model ${model} "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
  } else writeFileSync(wrapper, [
    '#!/usr/bin/env bash',
    '# Spec 2136: the person\'s own Claude Code, on their own HOME, in a scratch workspace.',
    ...flagLines,
    `export HOME=${shellQuote(home)} USER=${shellQuote(user)} LOGNAME=${shellQuote(user)}`,
    'export DISABLE_AUTOUPDATER=1',
    `exec env -u CLAUDE_CONFIG_DIR ${shellQuote(claudeBinary())} --model ${model} ${options.skipPermissions ? '--dangerously-skip-permissions' : '--permission-mode default'} \\`,
    '  --setting-sources project,local --strict-mcp-config "$@"',
    '',
  ].join('\n'), { mode: 0o755 });

  const workspace = join(runDir, 'sample-project');
  writeNeutralWorkspace(workspace, wrapper, options.thinking ?? true, { projectSettings: options.projectSettings, files: options.files });

  const logFd = openSync(join(runDir, 'tower.log'), 'a');
  const tower: ChildProcess = spawn('node', [towerJs, String(port)], {
    stdio: ['ignore', logFd, logFd],
    env: {
      PATH: `${options.standIn === undefined ? '' : `${join(runDir, 'stand-in-bin')}:`}${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: join(runDir, 'home'),
      TERM: 'xterm-256color',
      LANG: 'en_US.UTF-8',
      PS1: '$ ',
      BASH_SILENCE_DEPRECATION_WARNING: '1',
      CODEV_TOWER_PORT: String(port),
      CODEV_TOWER_KEY: '',
      CODEV_TOWER_USAGE_HOME: join(runDir, 'usage-home'),
      CODEV_TOWER_MACHINE_MANAGER: 'off',
      ...options.towerEnv,
      CLAUDE_CONFIG_DIR: claudeHome,
      // Last, so no caller's towerEnv can change them: a Tower with its own state directory but the
      // default socket directory sweeps ~/.codev/run against its empty database and can reap the live
      // Tower's session processes (#2166). Both are always the run folder's own.
      CODEV_AGENT_FARM_DIR: join(runDir, 'agent-farm'),
      SHELLPER_SOCKET_DIR: join(runDir, 's'),
    },
  });
  closeSync(logFd);
  writeFileSync(join(runDir, 'tower.pid'), `${tower.pid}\n`);

  const tag = `c2136-${port}/`;
  const stop = async (stopOptions: { clean?: boolean } = {}): Promise<void> => {
    if (tower.exitCode === null) tower.kill('SIGTERM');
    await sleep(500);
    for (const pid of processesOf(tag)) {
      try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
    }
    for (let i = 0; i < 40 && processesOf(tag).length > 0; i += 1) await sleep(250);
    for (const pid of processesOf(tag)) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    }
    for (let i = 0; i < 20 && processesOf(tag).length > 0; i += 1) await sleep(250);
    const left = processesOf(tag);
    if (left.length > 0) throw new Error(`processes of ${runDir} still running: ${left.join(' ')}; folder kept`);
    if (stopOptions.clean) {
      if (!readFileSync(join(runDir, '.owner'), 'utf8').startsWith(OWNER_LINE)) throw new Error(`not ours: ${runDir}`);
      rmSync(runDir, { recursive: true, force: true });
    }
  };

  try {
    for (let i = 0; i < 80 && !(await portAnswers(port)); i += 1) await sleep(250);
    if (!(await portAnswers(port))) throw new Error(`Tower did not start (log: ${join(runDir, 'tower.log')})`);
    const key = readFileSync(join(runDir, 'agent-farm', 'local-key'), 'utf8').trim();
    const base = `http://127.0.0.1:${port}`;
    const headers = () => ({ 'content-type': 'application/json', 'codev-tower-key': key });
    let launched = '';
    for (let i = 0; i < 40; i += 1) {
      const res = await fetch(`${base}/api/launch`, { method: 'POST', headers: headers(), body: JSON.stringify({ workspacePath: workspace }) });
      launched = await res.text();
      if (!launched.includes('still starting')) break;
      await sleep(250);
    }
    log(`scratch Tower on port ${port}, run folder ${runDir}; launch: ${launched}`);
    return {
      port,
      base,
      runDir,
      workspace,
      encodedWorkspace: encodeWorkspacePath(workspace),
      key,
      claudeHome,
      headers,
      wsProtocols: () => ['codev.tower.v1', `codev-key.${key}`],
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
