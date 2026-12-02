/**
 * The Site Manager's identity variable (Spec 2041).
 *
 * Tower sets `CODEV_SITE_MANAGER=1` in the Site Manager's terminal and in no other, and
 * clears `CODEV_ARCHITECT_NAME` there, as it sets `CODEV_ARCHITECT_NAME` in an architect's.
 * The trust model is the architect's (#1214): the variable is what Tower put in the
 * terminal it started. Reading it never guesses: absent means "not the Site Manager", and a
 * value Tower never writes is reported, not read either way.
 */

import path from 'node:path';
import { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';

/** The Site Manager's home: `site-manager/` under Tower's agent-farm directory (#1515). */
export function siteManagerHome(agentFarmDir: string = AGENT_FARM_DIR): string {
  return path.join(agentFarmDir, 'site-manager');
}

/** The variable Tower injects into the Site Manager's terminal, and only there. */
export const SITE_MANAGER_ENV = 'CODEV_SITE_MANAGER';

/** The one value Tower writes to it. */
export const SITE_MANAGER_ENV_VALUE = '1';

/** What this environment says about the Site Manager variable. */
export type SiteManagerFlag =
  | { state: 'absent' }
  | { state: 'set' }
  /** Set to something Tower never writes: a signal to report, never to read. */
  | { state: 'invalid'; value: string };

/** Read the Site Manager variable. Unset and empty are both absent. */
export function readSiteManagerFlag(env: NodeJS.ProcessEnv = process.env): SiteManagerFlag {
  const value = env[SITE_MANAGER_ENV]?.trim();
  if (!value) return { state: 'absent' };
  if (value === SITE_MANAGER_ENV_VALUE) return { state: 'set' };
  return { state: 'invalid', value };
}
