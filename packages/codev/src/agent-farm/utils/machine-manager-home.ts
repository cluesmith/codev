/**
 * The Machine Manager's home directory (Spec 2041), in a module of its own so a CLI command can
 * name it without loading Tower's server modules.
 *
 * Not in `machine-manager-identity.ts`: vitest's setup file imports that module before it pins
 * `CODEV_AGENT_FARM_DIR`, and `AGENT_FARM_DIR` is read once, when `codev-core/constants` loads.
 */

import path from 'node:path';
import { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';

/**
 * The Machine Manager's home: `site-manager/` under Tower's agent-farm directory (#1515).
 *
 * Issue #2126 kept the folder's 4.0.0 name. A harness keeps its conversations by the directory it
 * runs in (claude under `~/.claude/projects/<the directory>`), so a home under a new name would
 * resume nothing, and Codev never moves anything under `~/.claude`.
 */
export function machineManagerHome(agentFarmDir: string = AGENT_FARM_DIR): string {
  return path.join(agentFarmDir, 'site-manager');
}
