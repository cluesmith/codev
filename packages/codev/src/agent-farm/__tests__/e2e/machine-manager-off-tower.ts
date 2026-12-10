/**
 * The Machine Manager page suites' second Tower (Spec 2041, plan phase 10): one whose Machine Manager is
 * off by its machine config, so a test can walk the landing page's left pane through *off*,
 * *failed*, *not ready* and *stopped* on a real Tower, not a mocked status.
 *
 * - It runs beside the suites' main Tower, on the next port, in directories of its own inside the
 *   same run folder (`peers-isolation.ts`), so the run's teardown removes them with the rest.
 * - Its home's `~/.codev/config.json` says `machineManager.enabled: false`, so Tower leaves the Machine
 *   Manager off. A person's Start overrides that for the session (the test switch would not).
 * - Its Machine Manager's command is a `claude`-named stub that does not exist until a test installs
 *   it: the first Start fails because the command is not found, and a Start after
 *   {@link installOffTowerStub} runs the stub as claude, so its screens are read as claude's.
 * - It reads *not ready* after {@link OFF_TOWER_GRACE_MS}, not the real 45 s.
 *
 * POSIX only, like the suites' config: the stub is a shell script.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { PeersDirs } from './peers-isolation.js';

const STUB = path.resolve(import.meta.dirname, '../helpers/machine-manager-stub.mjs');

/** How long its Machine Manager may take to reach its ready prompt before it is *not ready*. */
export const OFF_TOWER_GRACE_MS = 2000;

const LIVE_TOWER_PORT = 4100;

export interface OffTower {
  port: number;
  url: string;
  dirs: PeersDirs;
  /** The Machine Manager's command: absent until {@link installOffTowerStub}. */
  command: string;
  /** The Machine Manager's home, where the stub reads its screen. */
  machineManagerHome: string;
}

/** The second Tower of the run whose directories are `runDirs`, beside the main Tower on `mainPort`. */
export function offTower(runDirs: PeersDirs, mainPort: number): OffTower {
  const port = mainPort + 1;
  if (port > 65535 || port === LIVE_TOWER_PORT) {
    throw new Error(`The Machine Manager suites' second Tower runs on TOWER_TEST_PORT + 1, which may not be ${port}`);
  }
  const root = path.join(path.dirname(runDirs.agentFarm), 'off-tower');
  const dirs: PeersDirs = {
    agentFarm: path.join(root, 'agent-farm'),
    socket: path.join(root, 'socket'),
    home: path.join(root, 'home'),
  };
  return {
    port,
    url: `http://localhost:${port}`,
    dirs,
    command: path.join(root, 'bin', 'claude'),
    machineManagerHome: path.join(dirs.agentFarm, 'site-manager'),
  };
}

/** Its directories, and the machine config that turns its Machine Manager off. Before it starts. */
export function prepareOffTower(tower: OffTower): void {
  for (const dir of Object.values(tower.dirs)) fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.dirname(tower.command), { recursive: true });
  const config = path.join(tower.dirs.home, '.codev', 'config.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ machineManager: { enabled: false } }));
}

/** Install its Machine Manager's command: the stub, as claude, drawing `screen` when it starts. */
export function installOffTowerStub(tower: OffTower, screen: 'trust' | 'ready' | 'folder-trust'): void {
  fs.mkdirSync(tower.machineManagerHome, { recursive: true });
  fs.writeFileSync(path.join(tower.machineManagerHome, 'stub-screen'), screen);
  fs.writeFileSync(tower.command, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
}
