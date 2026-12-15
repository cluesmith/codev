/**
 * The places that are never a workspace (Spec 2041; Issue #2343): `afx workspace remove` refuses to
 * delete one, and Tower refuses to add one as a workspace. One list for both, so they cannot drift.
 * (`afx workspace export` and `import` keep their own list, for another question: whether an archive
 * would carry a home or state directory.) Kept apart from Tower's server modules so the command can
 * use it without loading them.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';
import { machineManagerHome } from '../utils/machine-manager-home.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { isWithin } from './workspace-removal-contract.js';

/** The directories a workspace may not be, lie in or hold. */
export interface ProtectedPlaces {
  homeDir: string;
  agentFarmDir: string;
  machineManagerHome: string;
}

/** This machine's protected places: the home directory, Tower's agent-farm directory and the Machine Manager's home. */
export function defaultProtectedPlaces(): ProtectedPlaces {
  return { homeDir: os.homedir(), agentFarmDir: AGENT_FARM_DIR, machineManagerHome: machineManagerHome() };
}

function realpathOr(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Why `target` is one of the protected places, one line each; empty when it is none: a filesystem
 * root, the home directory or a directory holding it, the Machine Manager's home or the agent-farm
 * directory or anything inside or holding one of them. Compared by real path, in key form.
 */
export function protectedRefusals(target: string, places: ProtectedPlaces): string[] {
  const key = (p: string) => workspaceKey(path.resolve(realpathOr(p)));
  const t = key(target);
  const refusals: string[] = [];
  if (path.parse(t).root === t) refusals.push(`${target} is a filesystem root`);

  const home = key(places.homeDir);
  if (t === home) refusals.push(`${target} is the home directory`);
  else if (isWithin(t, home)) refusals.push(`${target} holds the home directory`);

  const protectedDirs: Array<[string, string]> = [
    [key(places.machineManagerHome), "the Machine Manager's home"],
    [key(places.agentFarmDir), 'the agent-farm directory'],
  ];
  for (const [dir, what] of protectedDirs) {
    if (t === dir) refusals.push(`${target} is ${what}`);
    else if (isWithin(dir, t)) refusals.push(`${target} lies inside ${what} (${dir})`);
    else if (isWithin(t, dir)) refusals.push(`${target} holds ${what} (${dir})`);
  }
  return refusals;
}

/**
 * Why `target` nests with another workspace, one line for each it holds or lies inside; empty when
 * none. `otherWorkspaces` must not include `target` itself, which would count as both. Removal's
 * only: Tower adds a workspace inside or holding another (Issue #2343, architect's decision).
 */
export function nestingRefusals(target: string, otherWorkspaces: readonly string[]): string[] {
  const t = workspaceKey(target);
  const refusals: string[] = [];
  for (const other of otherWorkspaces) {
    const o = workspaceKey(other);
    if (isWithin(t, o)) refusals.push(`${target} holds another workspace, ${other}`);
    else if (isWithin(o, t)) refusals.push(`${target} lies inside another workspace, ${other}`);
  }
  return refusals;
}
