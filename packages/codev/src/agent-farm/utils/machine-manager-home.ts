/**
 * The Machine Manager's home directory (Spec 2041), in a module of its own so a CLI command can
 * name it without loading Tower's server modules.
 *
 * Not in `machine-manager-identity.ts`: vitest's setup file imports that module before it pins
 * `CODEV_AGENT_FARM_DIR`, and `AGENT_FARM_DIR` is read once, when `codev-core/constants` loads.
 */

import path from 'node:path';
import { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';

/** The Machine Manager's home: `site-manager/` under Tower's agent-farm directory (#1515). */
export function machineManagerHome(agentFarmDir: string = AGENT_FARM_DIR): string {
  return path.join(agentFarmDir, 'site-manager');
}
