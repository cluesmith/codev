/**
 * Global teardown for `playwright.machine-manager.config.ts` (Spec 2041): stop the run's throwaway
 * Towers, end their shellpers, remove the usage Tower's scratch workspace (Spec 2093), then remove
 * exactly the run folder the config made.
 *
 * The run folder is the Peers suites' (`peers-isolation.ts`), made under a shorter root,
 * {@link MACHINE_MANAGER_RUN_ROOT}: these Towers run shellpers, and under macOS's per-user temp
 * directory a socket path would pass the 104-byte `sun_path` limit. Every step here passes that
 * root, so the Peers teardown, which uses the default one, is not called as a whole. The second
 * and third Towers' directories are inside the same folder (`machine-manager-off-tower.ts`,
 * `machine-manager-usage-tower.ts`); the third's scratch workspace is not, as no workspace may be under
 * the temp directory, so it is removed by its own record. The machine-shells Tower (Spec 2225,
 * `machine-shells-tower.ts`), which its suite starts and stops itself, is stopped here too, in case
 * the suite did not get to, and its session processes ended: its machine shells are among them.
 *
 * A shellper outlives its Tower by design (so a restart resumes it), and a Tower's graceful
 * shutdown leaves its shellpers running: the Machine Manager's, and any a test's workspaces left.
 * Each socket directory is this run's own, made by this process, so every process still naming
 * one is this run's, and is ended (`endShellpersNamingSocketDir`).
 */
import { stopTower } from './peers-teardown.js';
import { liveDirs, madeRunRecord, ownedPeersDirs, recordedPeersRun, removePeersDirs } from './peers-isolation.js';
import { endShellpersNamingSocketDir } from '../helpers/tower-test-utils.js';
import { socketTempRoot } from '../helpers/socket-temp-root.js';
import { offTower } from './machine-manager-off-tower.js';
import { removeUsageWorkspace, usageTower } from './machine-manager-usage-tower.js';
import { shellsTower } from './machine-shells-tower.js';

/** Where the suite's run folder is made: a root short enough for a shellper's socket path. */
export const MACHINE_MANAGER_RUN_ROOT = socketTempRoot();

export default async function machineManagerTeardown(): Promise<void> {
  // Only the run this process made, by its own record.
  const dirs = ownedPeersDirs(madeRunRecord(), MACHINE_MANAGER_RUN_ROOT);
  if (dirs === null) {
    if (recordedPeersRun() !== null) {
      throw new Error('The environment records a run this process did not make: it is left in place, and no Tower is stopped from here.');
    }
    return;
  }
  const port = process.env.TOWER_TEST_PORT;
  if (port) {
    const off = offTower(dirs, Number(port));
    const usage = usageTower(dirs, Number(port));
    await stopTower(port, dirs.agentFarm);
    await stopTower(String(off.port), off.dirs.agentFarm);
    await endShellpersNamingSocketDir(off.dirs.socket);
    // A test launches workspaces on the usage Tower too: its shellpers end with it.
    await stopTower(String(usage.port), usage.dirs.agentFarm);
    await endShellpersNamingSocketDir(usage.dirs.socket);
    removeUsageWorkspace(usage);
    const shells = shellsTower(dirs, Number(port));
    await stopTower(String(shells.port), shells.dirs.agentFarm);
    await endShellpersNamingSocketDir(shells.dirs.socket);
  }
  await endShellpersNamingSocketDir(dirs.socket);
  removePeersDirs(madeRunRecord(), process.env, liveDirs(), MACHINE_MANAGER_RUN_ROOT);
}
