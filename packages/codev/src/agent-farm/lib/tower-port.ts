/**
 * Which Tower a command talks to (Spec 2041, architect's ruling of 2 Dec 2026).
 *
 * An agent a Tower launches must talk to that Tower. Tower sets `CODEV_TOWER_PORT` to its
 * own port in every session it creates (architects, builders, shells, the Machine Manager,
 * cron task commands), so the port is, in order:
 *
 *   1. an explicit `--port` (or a port a caller passes);
 *   2. `CODEV_TOWER_PORT`;
 *   3. `DEFAULT_TOWER_PORT` (4100).
 *
 * Read when a command runs, never at import, so a process sees its environment as it is.
 * A `CODEV_TOWER_PORT` that is set but is not a port is an error naming the variable, never
 * a quiet 4100: a terminal whose Tower is on another port must not reach the default one.
 * Nothing here falls back either: when no Tower answers on the port chosen, the command
 * fails, saying which port and why ({@link describeTowerPort}).
 *
 * No codev-core import: this module is read by code the test harness loads early.
 */

import { DEFAULT_TOWER_PORT } from '@cluesmith/codev-sdk/constants';
import { TOWER_PORT_ENV } from '../../lib/agent-env.js';

/** Where a command's Tower port came from. */
export type TowerPortSource = 'option' | 'env' | 'default';

export interface ResolvedTowerPort {
  port: number;
  source: TowerPortSource;
}

/** A port given, as an option or in `CODEV_TOWER_PORT`, that is not a port. */
export class TowerPortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TowerPortError';
  }
}

const MAX_PORT = 65535;

/** `value` as a port, digits only, 1–65535; else null. */
function parsePort(value: string): number | null {
  if (!/^[0-9]+$/.test(value)) return null;
  const port = Number(value);
  return port >= 1 && port <= MAX_PORT ? port : null;
}

/**
 * The port a command uses, and where it came from: `explicit` when given, else
 * `CODEV_TOWER_PORT` in `env`, else the default. Throws {@link TowerPortError} for an
 * explicit port or a set variable that is not a port.
 */
export function resolveTowerPort(explicit?: number | string, env: NodeJS.ProcessEnv = process.env): ResolvedTowerPort {
  if (explicit !== undefined) {
    const port = parsePort(String(explicit));
    if (port === null) throw new TowerPortError(`--port ${JSON.stringify(String(explicit))} is not a port (a whole number from 1 to ${MAX_PORT})`);
    return { port, source: 'option' };
  }
  const fromEnv = env[TOWER_PORT_ENV];
  if (fromEnv !== undefined) {
    const port = parsePort(fromEnv);
    if (port === null) {
      throw new TowerPortError(
        `${TOWER_PORT_ENV} is set to ${JSON.stringify(fromEnv)}, which is not a port (a whole number from 1 to ${MAX_PORT}); `
        + `afx does not guess another Tower. Unset it, or pass --port to choose the Tower`,
      );
    }
    return { port, source: 'env' };
  }
  return { port: DEFAULT_TOWER_PORT, source: 'default' };
}

/** The port alone, for callers that need no reason. Throws as {@link resolveTowerPort} does. */
export function towerPort(explicit?: number | string, env: NodeJS.ProcessEnv = process.env): number {
  return resolveTowerPort(explicit, env).port;
}

/** Why this port, in words for an error: `port 4321, from CODEV_TOWER_PORT (…)`. */
export function describeTowerPort(resolved: ResolvedTowerPort): string {
  switch (resolved.source) {
    case 'option':
      return `port ${resolved.port}, from --port`;
    case 'env':
      return `port ${resolved.port}, from ${TOWER_PORT_ENV} (the Tower that started this terminal sets it to its own port)`;
    case 'default':
      return `port ${resolved.port}, the default (no --port, and ${TOWER_PORT_ENV} is not set)`;
  }
}
