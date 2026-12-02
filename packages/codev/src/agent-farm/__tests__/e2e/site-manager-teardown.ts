/**
 * Global teardown for `playwright.site-manager.config.ts` (Spec 2041): stop the throwaway Tower,
 * end its stub Site Manager's shellper, then remove exactly the run folder the config made.
 *
 * The run folder is the Peers suites' (`peers-isolation.ts`), made under a shorter root,
 * {@link SITE_MANAGER_RUN_ROOT}: this Tower runs a shellper, and under macOS's per-user temp
 * directory its socket path would pass the 104-byte `sun_path` limit. Every step here passes that
 * root, so the Peers teardown, which uses the default one, is not called as a whole.
 *
 * A Site Manager's shellper outlives its Tower by design (so a restart resumes it), and the Tower's
 * graceful shutdown leaves it running. Its pid is read from the Tower's database while that still
 * exists, and it is ended only while that pid is still a process naming this run's own socket
 * directory (`endSiteManagerShellper`), never a reused pid.
 */
import path from 'node:path';
import { stopTower } from './peers-teardown.js';
import { liveDirs, madeRunRecord, ownedPeersDirs, recordedPeersRun, removePeersDirs } from './peers-isolation.js';
import { endSiteManagerShellper, siteManagerShellperPid } from '../helpers/tower-test-utils.js';
import { socketTempRoot } from '../helpers/socket-temp-root.js';

/** Where the suite's run folder is made: a root short enough for a shellper's socket path. */
export const SITE_MANAGER_RUN_ROOT = socketTempRoot();

export default async function siteManagerTeardown(): Promise<void> {
  // Only the run this process made, by its own record.
  const dirs = ownedPeersDirs(madeRunRecord(), SITE_MANAGER_RUN_ROOT);
  if (dirs === null) {
    if (recordedPeersRun() !== null) {
      throw new Error('The environment records a run this process did not make: it is left in place, and no Tower is stopped from here.');
    }
    return;
  }
  // A Tower Playwright starts sets no AF_TEST_DB, so its database is global.db.
  const pid = siteManagerShellperPid(path.join(dirs.agentFarm, 'global.db'));
  const port = process.env.TOWER_TEST_PORT;
  if (port) await stopTower(port, dirs.agentFarm);
  await endSiteManagerShellper(pid, dirs.socket);
  removePeersDirs(madeRunRecord(), process.env, liveDirs(), SITE_MANAGER_RUN_ROOT);
}
