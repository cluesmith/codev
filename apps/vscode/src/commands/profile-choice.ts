/**
 * Spec 2178 (R8): the vscode-free half of the profile pick (`profile-pick.ts` asks the person):
 * reading `afx profiles --json`, which of its entries a role can start on, and the `afx` arguments
 * a choice becomes.
 */

import type { LaunchProfileListing } from '@cluesmith/codev-types';

/** The two roles a person starts an agent in. */
export type LaunchRole = LaunchProfileListing['for'][number];

/** What the person picked. */
export interface ProfileChoice {
  /** The profile's name, or `default` picked from the list. */
  name: string;
  /** The person confirmed a `"choose": "person"` profile in the modal. */
  confirmed: boolean;
}

/** The name of the workspace's own command, listed beside the profiles. */
export const DEFAULT_NAME = 'default';

/** The flag that records a person's decision (R3). */
export const PERSON_APPROVAL_FLAG = '--a-human-explicitly-approved-this';

/** The `afx` arguments that start on `choice`; none when nothing was asked. */
export function profileArgs(choice: ProfileChoice | undefined): string[] {
  if (!choice) { return []; }
  return ['--profile', choice.name, ...(choice.confirmed ? [PERSON_APPROVAL_FLAG] : [])];
}

/** The entries `role` can start on here, `default` first. */
export function startableEntries(entries: LaunchProfileListing[], role: LaunchRole): LaunchProfileListing[] {
  const starting = entries.filter(e => e.for.includes(role) && e.startsHere);
  return [
    ...starting.filter(e => e.name === DEFAULT_NAME),
    ...starting.filter(e => e.name !== DEFAULT_NAME),
  ];
}

/** `afx profiles --json`'s output. Throws when it is not the list it should be. */
export function parseListing(stdout: string): LaunchProfileListing[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error('afx profiles --json did not print JSON');
  }
  if (!Array.isArray(parsed) || !parsed.every(isListing)) {
    throw new Error('afx profiles --json did not print a list of profiles');
  }
  return parsed;
}

function isListing(value: unknown): value is LaunchProfileListing {
  if (typeof value !== 'object' || value === null) { return false; }
  const entry = value as Partial<LaunchProfileListing>;
  return typeof entry.name === 'string'
    && Array.isArray(entry.for)
    && typeof entry.startsHere === 'boolean'
    && (entry.harness === null || typeof entry.harness === 'string')
    && (entry.choose === 'anyone' || entry.choose === 'person');
}

/** The harness an entry runs on, as the sidebar and `afx status` name it. */
export function harnessWords(entry: LaunchProfileListing): string {
  return entry.harness ?? '(none named)';
}
