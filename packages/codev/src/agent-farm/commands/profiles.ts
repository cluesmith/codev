/**
 * `afx profiles [--json]` (Spec 2178 R2): what this workspace can start a builder or an architect
 * on. `default` (the workspace's `shell.*` command) comes first, once per role; then each launch
 * profile, with the file it came from. `startsHere` is R4's verdict on this CLI's `PATH`, with R3's
 * step left out because `choose` is shown on its own; `why` is the refusal, or for `default` the
 * held-mail notice it would print today.
 *
 * Output names a profile, its harness and its file, never its command's arguments (R9).
 */

import type { LaunchProfileListing } from '@cluesmith/codev-types';
import { configLayerFiles, findConfigSource, loadConfig, type CodevConfig } from '../../lib/config.js';
import { defaultArchitectMailNotice, defaultBuilderMailNotice } from '../servers/agent-profile.js';
import { getConfig } from '../utils/index.js';
import {
  defaultLaunchRecord,
  profilesOf,
  providerForRecord,
  resolveLaunchChoice,
  type LaunchRole,
} from '../utils/launch-profiles.js';
import { logger } from '../utils/logger.js';

export interface ProfilesOptions {
  json?: boolean;
}

/** The order `default` is listed in: builders, then architects. */
const DEFAULT_ROLES: readonly LaunchRole[] = ['builder', 'architect'];

/** The `shell.*` settings behind a role's default, as `afx profiles` names them. */
const DEFAULT_SETTINGS: Record<LaunchRole, { command: string; harness: string }> = {
  builder: { command: 'builder', harness: 'builderHarness' },
  architect: { command: 'architect', harness: 'architectHarness' },
};

/** Where a `shell.*` setting came from: its file, or the built-in default. */
function settingSource(workspaceRoot: string, key: string): string | null {
  return findConfigSource(workspaceRoot, ['shell', key]);
}

function defaultEntry(workspaceRoot: string, config: CodevConfig, role: LaunchRole): LaunchProfileListing {
  const settings = DEFAULT_SETTINGS[role];
  const commandFile = settingSource(workspaceRoot, settings.command);
  const harnessFile = settingSource(workspaceRoot, settings.harness);
  const definedIn = [
    `shell.${settings.command} from ${commandFile ?? 'the built-in default'}`,
    ...(harnessFile ? [`shell.${settings.harness} from ${harnessFile}`] : []),
  ].join('; ');
  const record = defaultLaunchRecord(role, config);
  let startsHere = true;
  let why: string | null;
  try {
    providerForRecord(record, config.harness);
    why = role === 'architect' ? defaultArchitectMailNotice(config) : defaultBuilderMailNotice(config);
  } catch (err) {
    startsHere = false;
    why = (err as Error).message;
  }
  return { name: 'default', for: [role], harness: record.harness, choose: 'anyone', definedIn, startsHere, why };
}

/** Every entry `afx profiles` lists for the workspace at `workspaceRoot`, in its order. */
export function listLaunchProfiles(
  workspaceRoot: string,
  findProgram?: (program: string) => string | null,
): LaunchProfileListing[] {
  const config = loadConfig(workspaceRoot);
  const configFiles = configLayerFiles(workspaceRoot);
  const entries: LaunchProfileListing[] = DEFAULT_ROLES.map((role) => defaultEntry(workspaceRoot, config, role));
  for (const profile of profilesOf(config)) {
    let startsHere = true;
    let why: string | null = null;
    for (const role of profile.for) {
      const verdict = resolveLaunchChoice(role, { kind: 'profile', name: profile.name }, config, {
        approved: false,
        skipApproval: true,
        configFiles,
        findProgram,
        runFrom: workspaceRoot,
      });
      if (!verdict.ok) {
        startsHere = false;
        why = profile.for.length > 1 ? `As ${role === 'builder' ? 'a builder' : 'an architect'}: ${verdict.message}` : verdict.message;
        break;
      }
    }
    entries.push({
      name: profile.name,
      for: profile.for,
      harness: profile.harness,
      choose: profile.choose,
      definedIn: findConfigSource(workspaceRoot, ['profiles', profile.name]) ?? 'config',
      startsHere,
      why,
    });
  }
  return entries;
}

export async function profiles(options: ProfilesOptions = {}): Promise<void> {
  const { workspaceRoot } = getConfig();
  const entries = listLaunchProfiles(workspaceRoot);
  if (options.json) {
    console.log(JSON.stringify(entries, null, 2));
    return;
  }
  logger.header('Launch profiles');
  for (const entry of entries) {
    const roles = entry.for.join(', ');
    const starts = entry.startsHere ? 'starts here' : 'does not start here';
    const person = entry.choose === 'person' ? ', needs the person\'s word' : '';
    logger.kv(entry.name, `${roles} · ${entry.harness ?? '(none named)'} · ${starts}${person}`);
    logger.info(`  defined in: ${entry.definedIn}`);
    if (entry.why) logger.info(`  ${entry.why}`);
  }
}
