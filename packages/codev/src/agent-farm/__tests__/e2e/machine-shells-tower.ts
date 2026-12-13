/**
 * Spec 2225 (plan phase 4): the Machine Manager page suites' machine-shells Tower, one the suite
 * starts, stops and starts again itself. Playwright's own servers (the config's `webServer`) cannot
 * be restarted by a test, and "restart Tower and find both shells still running" is what the suite
 * proves.
 *
 * - It runs on TOWER_TEST_PORT + 4, in directories of its own inside the run folder
 *   (`peers-isolation.ts`), so the run's teardown removes them with the rest; the teardown also
 *   stops it and ends its session processes after a crash (`machine-manager-teardown.ts`).
 * - Its Machine Manager is the stub, run as `claude` (a `claude`-named script, as the off Tower's),
 *   drawing claude's ready prompt, so its state reads as a real one most often does: "Running
 *   (claude)." Drawing a screen that is never ready ({@link setMachineManagerScreen}), it reads "Not
 *   ready" after {@link SHELLS_TOWER_GRACE_MS}, a long state. It checks the run's signed-in claude
 *   stub, as the main Tower does; workspace architects would run the architect stub; no IDE, and its
 *   usage is read from an empty home (`usage-home-env.ts`).
 * - Its machine shells run `/bin/sh` (`SHELL`) in its own HOME. Every one reads {@link
 *   ShellsTower.startupFile} first (`ENV`, which an interactive `sh` reads): it sets a plain prompt,
 *   and exits at once while {@link ShellsTower.exitAtOnce} exists, which stands in for a person's
 *   broken startup file.
 * - It is stopped as `afx tower stop` stops a Tower (`/api/shutdown`), which leaves its session
 *   processes running, so its shells outlive it, as they outlive a real Tower's restart.
 *
 * POSIX only, like the suites' config.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PeersDirs } from './peers-isolation.js';
import { stopTower } from './peers-teardown.js';
import { isPortListening } from '../helpers/tower-test-utils.js';
import { emptyUsageHome } from './usage-home-env.js';

const TOWER_SERVER = path.resolve(import.meta.dirname, '../../../../dist/agent-farm/servers/tower-server.js');
const MACHINE_MANAGER_STUB = path.resolve(import.meta.dirname, '../helpers/machine-manager-stub.mjs');
const ARCHITECT_STUB = path.resolve(import.meta.dirname, '../helpers/architect-stub.mjs');

const LIVE_TOWER_PORT = 4100;
/** How long its Machine Manager may take to reach its ready prompt before it is *not ready*. */
export const SHELLS_TOWER_GRACE_MS = 5_000;
/** How long it may take to say it is listening, after it is started. */
const START_TIMEOUT_MS = 30_000;

export interface ShellsTower {
  port: number;
  url: string;
  dirs: PeersDirs;
  /** Every machine shell's startup file (`ENV`). */
  startupFile: string;
  /** While this file exists, a machine shell exits as soon as it starts. */
  exitAtOnce: string;
  /** What it writes, across its starts. */
  log: string;
  /** The run's signed-in claude stub, which the config writes (`writeSignedInClaudeStub`). */
  signedInClaude: string;
  /** Its Machine Manager's command: the stub, as `claude`. */
  machineManagerCommand: string;
  /** Its Machine Manager's home, where the stub reads the screen it draws. */
  machineManagerHome: string;
}

/** The machine-shells Tower of the run whose directories are `runDirs`, beside the main Tower on `mainPort`. */
export function shellsTower(runDirs: PeersDirs, mainPort: number): ShellsTower {
  const port = mainPort + 4;
  if (port > 65535 || port === LIVE_TOWER_PORT) {
    throw new Error(`The Machine Manager suites' machine-shells Tower runs on TOWER_TEST_PORT + 4, which may not be ${port}`);
  }
  const run = path.dirname(runDirs.agentFarm);
  const root = path.join(run, 'shells-tower');
  const dirs: PeersDirs = {
    agentFarm: path.join(root, 'agent-farm'),
    socket: path.join(root, 'socket'),
    home: path.join(root, 'home'),
  };
  return {
    port,
    url: `http://localhost:${port}/`,
    dirs,
    startupFile: path.join(root, 'shell-startup.sh'),
    exitAtOnce: path.join(root, 'exit-at-once'),
    log: path.join(root, 'tower.log'),
    signedInClaude: path.join(run, 'signed-in-claude', 'claude'),
    machineManagerCommand: path.join(root, 'bin', 'claude'),
    machineManagerHome: path.join(dirs.agentFarm, 'site-manager'),
  };
}

/** Its environment: the test process's, with every directory, command and stub of its own. */
function shellsTowerEnv(tower: ShellsTower): NodeJS.ProcessEnv {
  return {
    ...process.env,
    CODEV_AGENT_FARM_DIR: tower.dirs.agentFarm,
    SHELLPER_SOCKET_DIR: tower.dirs.socket,
    HOME: tower.dirs.home,
    // The key is the one in its own state directory, never an override from the caller.
    CODEV_TOWER_KEY: '',
    CODEV_TOWER_MACHINE_MANAGER: '',
    CODEV_TOWER_MACHINE_MANAGER_COMMAND: tower.machineManagerCommand,
    // Not ready after this long, not the real 45 s: the long-state test draws a screen that never is.
    CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS: String(SHELLS_TOWER_GRACE_MS),
    TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
    CODEV_CLAUDE_BIN: tower.signedInClaude,
    SHELL: '/bin/sh',
    ENV: tower.startupFile,
    ...emptyUsageHome(path.join(path.dirname(tower.startupFile), 'empty-usage-home')),
  };
}

/**
 * Start it, and return once its own process says it holds its port. Throws, saying why, if
 * something else already answers there, or if its process exits or stays silent first: whatever
 * would answer on the port then is not this Tower (#2219).
 */
export async function startShellsTower(tower: ShellsTower): Promise<void> {
  for (const part of [process.execPath, ARCHITECT_STUB, tower.machineManagerCommand]) {
    if (/\s/.test(part)) throw new Error(`A stub's command is split on whitespace, so no part may contain any: ${part}`);
  }
  if (await isPortListening(tower.port)) {
    throw new Error(`Something already answers on port ${tower.port}: the machine-shells Tower is not started there`);
  }
  for (const dir of Object.values(tower.dirs)) fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(tower.machineManagerHome, { recursive: true });
  setMachineManagerScreen(tower, 'ready');
  fs.mkdirSync(path.dirname(tower.machineManagerCommand), { recursive: true });
  fs.writeFileSync(tower.machineManagerCommand, `#!/bin/sh\nexec "${process.execPath}" "${MACHINE_MANAGER_STUB}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(tower.startupFile, [
    "# Spec 2225's browser suite: every machine shell on this Tower reads this first ($ENV).",
    `if [ -e '${tower.exitAtOnce}' ]; then exit 0; fi`,
    "PS1='$ '",
    '',
  ].join('\n'));

  const from = fs.existsSync(tower.log) ? fs.statSync(tower.log).size : 0;
  const out = fs.openSync(tower.log, 'a');
  const proc = spawn(process.execPath, [TOWER_SERVER, String(tower.port)], { stdio: ['ignore', out, out], env: shellsTowerEnv(tower) });
  fs.closeSync(out);
  // The test process does not wait for it: the suite or the run's teardown stops it.
  proc.unref();

  // `from` counts bytes, and the log is not all ASCII (its lines carry `→` and `—`): cut the bytes.
  const written = () => fs.readFileSync(tower.log).subarray(from).toString('utf-8');
  const listening = new RegExp(`Tower server listening at http://\\S+:${tower.port}(?!\\d)`);
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!listening.test(written())) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(`The machine-shells Tower exited (${proc.exitCode ?? proc.signalCode}) before it was listening on ${tower.port}: ${written().slice(-2_000)}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`The machine-shells Tower did not say it was listening on ${tower.port} within ${START_TIMEOUT_MS} ms: ${written().slice(-2_000)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The screen its Machine Manager draws at its next start: claude's ready prompt, or a screen that never is. */
export function setMachineManagerScreen(tower: ShellsTower, screen: 'ready' | 'trust'): void {
  fs.writeFileSync(path.join(tower.machineManagerHome, 'stub-screen'), screen);
}

/** Stop it as `afx tower stop` does; its session processes, and so its shells, keep running. */
export async function stopShellsTower(tower: ShellsTower): Promise<void> {
  await stopTower(String(tower.port), tower.dirs.agentFarm);
}
