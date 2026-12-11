/**
 * Spec 2178 (R2, R11): the flags `afx spawn`, `afx workspace start` and `afx workspace add-architect`
 * take to choose what an agent runs, turned into the request the resolver checks (R3, R4), and the
 * check that the running Tower can honour an architect's request at all.
 */

import type { LaunchChoiceRequest } from '@cluesmith/codev-types';
import { AGENT_LAUNCH_SCHEMA_VERSION } from '../db/migrations.js';
import type { TowerClient } from '../lib/tower-client.js';
import { parseCommandWords, PERSON_APPROVAL_FLAG } from './launch-profiles.js';
import { olderTowerError } from './older-tower.js';

/** The choosing flags as commander hands them over, on every command that starts an agent. */
export interface LaunchFlags {
  profile?: string;
  cmd?: string;
  harness?: string;
  /** `--a-human-explicitly-approved-this`. */
  approved?: boolean;
}

/** The architect commands' choosing flags. */
export interface ArchitectLaunchFlags extends LaunchFlags {
  /** The global `--architect-cmd`, which these commands refuse: it names no harness. */
  architectCmd?: string;
}

/**
 * The request for `flags`, or undefined when they choose nothing (the agent then runs its record,
 * else the default). Throws, naming the flags, for a combination that cannot be sent: `--profile`
 * with `--cmd`, `--cmd` or `--harness` alone, an empty value, and a `--cmd` word R1 refuses. Shared
 * by `afx spawn` and the architect commands (Spec 2178, R2).
 */
export function launchRequestOf(flags: LaunchFlags): LaunchChoiceRequest | undefined {
  if (flags.profile !== undefined && flags.cmd !== undefined) {
    throw new Error('--profile and --cmd cannot be given together: choose a profile, or a one-off command with its harness.');
  }
  if (flags.cmd !== undefined && flags.harness === undefined) {
    throw new Error('--cmd needs --harness, naming the harness that drives the command.');
  }
  if (flags.harness !== undefined && flags.cmd === undefined) {
    throw new Error('--harness is given only with --cmd: a profile names its own harness.');
  }
  const approved = flags.approved ? { approved: true } : {};
  if (flags.profile !== undefined) {
    if (flags.profile.trim() === '') throw new Error("--profile needs a profile's name (or default).");
    return { profile: flags.profile.trim(), ...approved };
  }
  if (flags.cmd !== undefined) {
    const harness = flags.harness!.trim();
    if (harness === '') throw new Error('--harness needs the name of the harness that drives the command.');
    return { command: parseCommandWords(flags.cmd, '--cmd'), harness, ...approved };
  }
  return undefined;
}

/**
 * The request for an architect command's `flags` ({@link launchRequestOf}), refusing also the
 * global `--architect-cmd`. `command` is the command line it is for, as the refusal names it.
 */
export function architectLaunchRequest(flags: ArchitectLaunchFlags, command: string): LaunchChoiceRequest | undefined {
  if (flags.architectCmd !== undefined) {
    throw new Error(
      `--architect-cmd does not apply to \`${command}\`: it names no harness. ` +
      `For a one-off command use --cmd "<command>" --harness <name> (with ${PERSON_APPROVAL_FLAG}), or choose a profile with --profile <name>.`,
    );
  }
  return launchRequestOf(flags);
}

/** What the running Tower is said to lack when it predates profiles. */
const LACKS_PROFILES = 'cannot start an architect on a profile';

/**
 * R11: null when the running Tower can start an architect on a profile or one-off (its liveness
 * `schemaVersion` is at least this spec's migration), else why the start is refused. A Tower that
 * predates profiles would ignore the choice and start the default, so it is never asked; one whose
 * version cannot be read is not asked either.
 */
export async function profileStartRefusal(client: Pick<TowerClient, 'getLiveness'>): Promise<string | null> {
  const live = await client.getLiveness();
  if (live.ok) {
    return live.liveness.schemaVersion >= AGENT_LAUNCH_SCHEMA_VERSION ? null : olderTowerError(LACKS_PROFILES);
  }
  if (live.unknownRoute) return olderTowerError(LACKS_PROFILES);
  return `Could not confirm that the running Tower can start an architect on a profile (${live.error}); nothing was started.`;
}
