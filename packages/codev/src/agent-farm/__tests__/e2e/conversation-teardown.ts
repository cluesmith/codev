/**
 * Spec 2136, plan phase 9: after the conversation suite, both of its Towers stopped, the shellpers
 * naming their socket directories ended, and the run's folder removed: only the run this process
 * made, by its own record (`peers-isolation.ts`).
 */

import { stopTower } from './peers-teardown.js';
import { liveDirs, madeRunRecord, ownedPeersDirs, recordedPeersRun, removePeersDirs } from './peers-isolation.js';
import { endShellpersNamingSocketDir } from '../helpers/tower-test-utils.js';
import { socketTempRoot } from '../helpers/socket-temp-root.js';
import { conversationTowers } from './conversation-towers.js';

/** Where the suite's run folder is made: a root short enough for a shellper's socket path. */
export const CONVERSATION_RUN_ROOT = socketTempRoot();

export default async function conversationTeardown(): Promise<void> {
  const dirs = ownedPeersDirs(madeRunRecord(), CONVERSATION_RUN_ROOT);
  if (dirs === null) {
    if (recordedPeersRun() !== null) {
      throw new Error('The environment records a run this process did not make: it is left in place, and no Tower is stopped from here.');
    }
    return;
  }
  const port = process.env.TOWER_TEST_PORT;
  if (port) {
    const { main, off } = conversationTowers(dirs, Number(port));
    await stopTower(String(main.port), main.dirs.agentFarm);
    await stopTower(String(off.port), off.dirs.agentFarm);
    await endShellpersNamingSocketDir(off.dirs.socket);
  }
  await endShellpersNamingSocketDir(dirs.socket);
  removePeersDirs(madeRunRecord(), process.env, liveDirs(), CONVERSATION_RUN_ROOT);
}
