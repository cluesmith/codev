/**
 * `afx workspace setup <repo> [<dir>]` (Spec 2041): set up a workspace from a repository in one
 * command. It clones the repository, then launches it in Tower, which adopts a repository that
 * has no `codev/`.
 *
 * `<repo>` can come from an agent acting on mail, so no source may make git run a command. The
 * source is held to an allowlist: `https://…`, `ssh://…`, the scp form `user@host:path`, and an
 * absolute local path. Anything else is refused before git runs: a remote-helper form
 * (`<transport>::…`, `ext::` among them, which runs a command), any other scheme, and anything
 * starting with `-`. The clone runs with no shell, in argument form with `--` before the source,
 * and with git's protocols restricted to those transports. No refusal or error repeats the
 * source, which can carry a credential.
 *
 * The destination is `<dir>`, else `<machineManager.workspacesDir>/<repository name>` from the
 * machine config. It must not exist at all, so the command only ever removes what it created.
 * A failed clone removes the destination and registers nothing. A clone that fails to launch is
 * left where it is, and the command fails naming the path and the launch error.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadMachineConfig } from '../../lib/config.js';
import { expandHomePath } from '../../lib/host-paths.js';
import { TowerClient } from '../lib/tower-client.js';
import { logger } from '../utils/logger.js';

/** The transports a source may use, as git's protocol allowlist names them. */
export const GIT_ALLOWED_PROTOCOLS = 'https:ssh:file';

/** How long the launch may take: Tower adopts a repository without `codev/` first (up to 30 s). */
const LAUNCH_TIMEOUT_MS = 60_000;

const ALLOWED_FORMS = 'https://…, ssh://…, user@host:path, or an absolute local path';

export type SourceKind = 'https' | 'ssh' | 'scp' | 'local';

/** An accepted source, with the path part its repository name is taken from. */
export type SourceCheck =
  | { ok: true; kind: SourceKind; repoPath: string }
  | { ok: false; reason: string };

function refuse(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** git's remote-helper form: a run of scheme characters (possibly none), then `::`. */
const REMOTE_HELPER = /^([A-Za-z0-9+.-]*)::/;
/** A URL scheme followed by `://`. */
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
/** The scp form: an optional user, a host that starts with a letter or digit, `:`, a path. */
const SCP = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9.-]*:(.+)$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;

/**
 * Classify a source against the allowlist, or refuse it. Pure: nothing runs, and a refusal names
 * the offending part, never the whole source.
 */
export function checkSource(source: string, platform: NodeJS.Platform = process.platform): SourceCheck {
  if (source.trim() === '') return refuse('the repository is empty');
  if (CONTROL.test(source)) return refuse('the repository contains a control character');
  if (source.startsWith('-')) return refuse('the repository starts with "-", which git would read as an option');

  const helper = REMOTE_HELPER.exec(source);
  if (helper) {
    return refuse(`"${helper[1]}::" is a remote-helper form, which makes git run a program; use ${ALLOWED_FORMS}`);
  }

  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (paths.isAbsolute(source)) return { ok: true, kind: 'local', repoPath: source };

  const scheme = SCHEME.exec(source);
  if (scheme) {
    const name = scheme[1];
    if (name !== 'https' && name !== 'ssh') return refuse(`the scheme "${name}://" is not allowed; use ${ALLOWED_FORMS}`);
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      return refuse(`the repository is not a valid ${name}:// URL`);
    }
    if (url.hostname === '') return refuse(`the ${name}:// URL has no host`);
    let user: string;
    let host: string;
    try {
      user = decodeURIComponent(url.username);
      host = decodeURIComponent(url.hostname);
    } catch {
      return refuse(`the ${name}:// URL has a malformed escape in its user or host`);
    }
    if (user.startsWith('-') || host.startsWith('-')) {
      return refuse(`the ${name}:// URL's user or host starts with "-", which ssh would read as an option`);
    }
    return { ok: true, kind: name, repoPath: url.pathname };
  }

  // On Windows, `C:repo` names a drive, and is a relative path, not an scp host.
  if (platform === 'win32' && /^[A-Za-z]:/.test(source)) {
    return refuse(`a local repository must be an absolute path; use ${ALLOWED_FORMS}`);
  }

  const scp = SCP.exec(source);
  if (scp) return { ok: true, kind: 'scp', repoPath: scp[1] };

  return refuse(`the repository is not one of the allowed forms; use ${ALLOWED_FORMS}`);
}

/** The repository's name: the last component of its path, with any `.git` removed. */
export function repositoryName(repoPath: string): string {
  const components = repoPath.split(/[\\/]+/).filter((part) => part !== '');
  const last = components.at(-1) ?? '';
  return last.endsWith('.git') ? last.slice(0, -'.git'.length) : last;
}

/**
 * A single safe path component: not empty, not `.` or `..`, no separator, no control character,
 * and no `:` (on Windows it names a drive or a stream).
 */
export function isSafeComponent(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !/[\\/:]/.test(name) && !CONTROL.test(name);
}

export type DestinationCheck = { ok: true; path: string } | { ok: false; reason: string };

export interface DestinationInput {
  /** The `<dir>` argument, if given. */
  dir?: string;
  /** The accepted source's path part. */
  repoPath: string;
  /** `machineManager.workspacesDir` from the machine config, if set. */
  workspacesDir?: string;
  /** What a relative `<dir>` is resolved against. */
  cwd: string;
}

/**
 * Where the clone goes, or why it cannot go anywhere: `<dir>`, else the repository's name inside
 * `workspacesDir`. The destination must not exist, and its parent must be an existing directory.
 */
export function resolveDestination(input: DestinationInput): DestinationCheck {
  let destination: string;
  if (input.dir !== undefined) {
    destination = path.resolve(input.cwd, expandHomePath(input.dir));
  } else {
    if (input.workspacesDir === undefined) {
      return refuse('no <dir> was given and machineManager.workspacesDir is not set in ~/.codev/config.json: pass a directory, or set machineManager.workspacesDir');
    }
    const base = expandHomePath(input.workspacesDir);
    if (!path.isAbsolute(base)) {
      return refuse(`machineManager.workspacesDir in ~/.codev/config.json must be an absolute path, got ${JSON.stringify(input.workspacesDir)}`);
    }
    const name = repositoryName(input.repoPath);
    if (!isSafeComponent(name)) {
      return refuse(`the repository's name (${JSON.stringify(name)}) is not a single safe directory name: pass <dir>`);
    }
    destination = path.resolve(base, name);
    // Inside workspacesDir, as its direct child.
    if (path.relative(path.resolve(base), destination) !== name) {
      return refuse(`the repository's name (${JSON.stringify(name)}) resolves outside machineManager.workspacesDir: pass <dir>`);
    }
  }

  try {
    fs.lstatSync(destination);
    return refuse(`${destination} already exists; setup clones only into a path that does not exist (an empty directory is refused too)`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      return refuse(`cannot check ${destination}: ${(err as Error).message}`);
    }
  }

  const parent = path.dirname(destination);
  let parentIsDirectory: boolean;
  try {
    parentIsDirectory = fs.statSync(parent).isDirectory();
  } catch {
    parentIsDirectory = false;
  }
  if (!parentIsDirectory) return refuse(`${parent} does not exist or is not a directory; create it first`);

  return { ok: true, path: destination };
}

/** git's arguments for the clone: argument form, with `--` before the source. */
export function gitCloneArgs(source: string, destination: string): string[] {
  return ['-c', 'protocol.ext.allow=never', 'clone', '--', source, destination];
}

/**
 * The clone's environment: git's protocols restricted, and git's own credential prompt off. That
 * prompt opens the terminal directly, so in an agent's terminal a repository with no stored
 * credential would wait there forever; with it off the clone fails, with git's reason.
 * Credential helpers still answer.
 */
export function gitCloneEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, GIT_ALLOW_PROTOCOL: GIT_ALLOWED_PROTOCOLS, GIT_TERMINAL_PROMPT: '0' };
}

/** Clone with no shell and git's protocols restricted. Resolves with the failure, if any. */
function runGitClone(source: string, destination: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('git', gitCloneArgs(source, destination), {
      shell: false,
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true,
      env: gitCloneEnv(),
    });
    child.on('error', (err) => resolve(`git could not be run: ${err.message}`));
    child.on('close', (code, signal) => {
      if (code === 0) resolve(null);
      else resolve(signal ? `git clone was ended by ${signal}` : `git clone exited with code ${code}`);
    });
  });
}

export interface LaunchResult {
  ok: boolean;
  adopted?: boolean;
  error?: string;
  /** Issue #2083: one line per architect started whose mail Tower will hold `no-profile`. */
  mailNotices?: string[];
}

export interface WorkspaceSetupOptions {
  repo: string;
  dir?: string;
  /** Tower's port; absent, `CODEV_TOWER_PORT`, else 4100 (Spec 2041). */
  port?: number;
}

export interface WorkspaceSetupDeps {
  /** Launch the workspace in Tower. Default: Tower's activate route, as `afx workspace start`. */
  launch?: (workspacePath: string) => Promise<LaunchResult>;
  /** `machineManager.workspacesDir`. Default: read from the machine config. */
  workspacesDir?: () => string | undefined;
  cwd?: string;
}

/** `afx workspace setup <repo> [<dir>]`. Throws, with the reason, on any refusal or failure. */
export async function workspaceSetup(options: WorkspaceSetupOptions, deps: WorkspaceSetupDeps = {}): Promise<{ path: string; adopted: boolean }> {
  const source = checkSource(options.repo);
  if (!source.ok) throw new Error(`Refused: ${source.reason}`);

  const workspacesDir = deps.workspacesDir ?? (() => loadMachineConfig().machineManager?.workspacesDir);
  const destination = resolveDestination({
    dir: options.dir,
    repoPath: source.repoPath,
    workspacesDir: options.dir === undefined ? workspacesDir() : undefined,
    cwd: deps.cwd ?? process.cwd(),
  });
  if (!destination.ok) throw new Error(`Refused: ${destination.reason}`);
  const target = destination.path;

  // Claim the destination: mkdir fails if anything appeared there since the check, so what is
  // removed on failure is only ever what this run created.
  try {
    fs.mkdirSync(target);
  } catch (err) {
    throw new Error(`Refused: cannot create ${target} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}); if it appeared while setup was starting, it was left as it is`);
  }
  logger.info(`Cloning into ${target}`);
  const cloneError = await runGitClone(options.repo, target);
  if (cloneError !== null) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (err) {
      throw new Error(`${cloneError}; removing ${target} also failed (${(err as Error).message}), so remove it by hand. Nothing was registered with Tower.`);
    }
    throw new Error(`${cloneError}. ${target} was removed and nothing was registered with Tower.`);
  }

  const launch = deps.launch
    ?? ((workspacePath: string) => new TowerClient({ port: options.port, requestTimeoutMs: LAUNCH_TIMEOUT_MS }).activateWorkspace(workspacePath));
  const launched = await launch(target);
  if (!launched.ok) {
    throw new Error(
      `Cloned into ${target}, but launching it failed: ${launched.error ?? 'Tower gave no reason'}. `
      + `The clone is left in place; retry with \`cd ${target} && afx workspace start\`.`,
    );
  }

  const adopted = launched.adopted === true;
  logger.success(`Workspace set up: ${target}`);
  if (adopted) logger.info('It had no codev/, so it was adopted (codev/ created).');
  for (const notice of launched.mailNotices ?? []) logger.warn(notice);
  return { path: target, adopted };
}
