/**
 * Spec 2245, plan phase 4: after the Machine Manager's conversation suite, its Tower stopped, the
 * shellpers naming its socket directory ended (the Machine Manager's stand-in and the workspace's echo
 * stub go with theirs), and the run's folder removed: only the run this process made, by its own record
 * (`peers-isolation.ts`), as `conversation-teardown.ts` does for the conversation suite's two Towers.
 */

import { stopTower } from './peers-teardown.js';
import { liveDirs, madeRunRecord, ownedPeersDirs, recordedPeersRun, removePeersDirs } from './peers-isolation.js';
import { endShellpersNamingSocketDir } from '../helpers/tower-test-utils.js';
import { socketTempRoot } from '../helpers/socket-temp-root.js';

/** Where the suite's run folder is made: a root short enough for a shellper's socket path. */
export const MACHINE_CONVERSATION_RUN_ROOT = socketTempRoot();

export default async function machineConversationTeardown(): Promise<void> {
  const dirs = ownedPeersDirs(madeRunRecord(), MACHINE_CONVERSATION_RUN_ROOT);
  if (dirs === null) {
    if (recordedPeersRun() !== null) {
      throw new Error('The environment records a run this process did not make: it is left in place, and no Tower is stopped from here.');
    }
    return;
  }
  const port = process.env.TOWER_TEST_PORT;
  if (port) await stopTower(port, dirs.agentFarm);
  await endShellpersNamingSocketDir(dirs.socket);
  removePeersDirs(madeRunRecord(), process.env, liveDirs(), MACHINE_CONVERSATION_RUN_ROOT);
}
