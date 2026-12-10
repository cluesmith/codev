/**
 * Spec 2136: what `conversation-replay.mts` checks before it touches anything. The replay makes a
 * workspace, writes a Claude Code record and posts lifecycle reports, so it may only ever reach a
 * scratch Tower:
 *
 * - the port is a port, and never 4100 (the machine's own Tower);
 * - the state directory (the scratch Tower's `CODEV_AGENT_FARM_DIR`, where its key is) is absolute and
 *   neither the default `~/.agent-farm` nor inside it nor holding it;
 * - the HOME (the scratch Tower's, under whose `.claude` the record is written) is absolute, is neither
 *   the person's home nor holds it (`/`, `/Users`), and its `.claude` is not the person's `~/.claude`
 *   (through a link included), nor inside it.
 *
 * The person's home is the account database's (`os.userInfo()`), never `$HOME`, which a caller may
 * have set. Paths are compared after following links, as far as they exist.
 */

import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

export const LIVE_TOWER_PORT = 4100;

export interface ReplayTarget {
  port: number;
  state: string;
  home: string;
}

/** `path` with every link followed, as far as it exists; the rest appended as given. */
function real(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  if (parent === absolute) return absolute;
  return join(real(parent), basename(absolute));
}

/** `child` is `parent` or inside it. */
function within(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The checked target, or an error naming what was refused. */
export function checkReplayTarget(
  given: { port?: string; state?: string; home?: string },
  personHome: string,
): ReplayTarget {
  const { port, state, home } = given;
  if (port === undefined || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) {
    throw new Error(`refusing: --port must be the scratch Tower's port (given: ${String(port)})`);
  }
  if (Number(port) === LIVE_TOWER_PORT) {
    throw new Error(`refusing: port ${LIVE_TOWER_PORT} is the machine's own Tower`);
  }
  if (state === undefined || !isAbsolute(state)) {
    throw new Error(`refusing: --state must be the scratch Tower's CODEV_AGENT_FARM_DIR, an absolute path (given: ${String(state)})`);
  }
  if (home === undefined || !isAbsolute(home)) {
    throw new Error(`refusing: --home must be the scratch Tower's HOME, an absolute path (given: ${String(home)})`);
  }

  const defaultState = real(join(personHome, '.agent-farm'));
  const stateReal = real(state);
  if (within(stateReal, defaultState) || within(defaultState, stateReal)) {
    throw new Error(`refusing: ${state} is, holds or is inside the default state directory ${defaultState}`);
  }

  const personClaude = real(join(personHome, '.claude'));
  const homeReal = real(home);
  if (within(real(personHome), homeReal)) {
    throw new Error(`refusing: ${home} is or holds the person's own home; give the scratch Tower's HOME`);
  }
  const homeClaude = real(join(home, '.claude'));
  if (within(homeClaude, personClaude) || within(homeReal, personClaude)) {
    throw new Error(`refusing: ${home}/.claude is or is inside the person's ${personClaude}`);
  }

  return { port: Number(port), state: stateReal, home: homeReal };
}
