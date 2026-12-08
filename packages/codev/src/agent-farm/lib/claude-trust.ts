/**
 * Spec 2104 (F2, owner's ruling T4): Claude Code's per-folder trust decision, the boolean
 * `projects["<path>"].hasTrustDialogAccepted` in `<home>/.claude.json`.
 *
 * Export records, per known path, only that boolean. This module reads no other key of the
 * file and returns nothing else from it: the file also holds the account, onboarding state
 * and MCP servers, none of which may leave the machine.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Claude Code's state file, relative to the home directory. */
export const CLAUDE_STATE_FILE = '.claude.json';

export interface TrustFlag {
  path: string;
  trusted: boolean;
}

export interface TrustFlagsRead {
  /** One flag per asked path whose entry holds the boolean, in the order asked. */
  flags: TrustFlag[];
  /** Asked paths with no entry, or an entry without the boolean: nothing is recorded for them. */
  noEntry: string[];
  /** Why the file gave no flags at all (missing, unreadable, malformed); null when it was read. */
  reason: string | null;
}

/**
 * The trust booleans of `paths` in `<home>/.claude.json`. A missing, unreadable or
 * malformed file returns no flags and says why; it is never read as "nothing trusted".
 * The reason never quotes the file's content.
 */
export function readTrustFlags(home: string, paths: readonly string[]): TrustFlagsRead {
  const file = join(home, CLAUDE_STATE_FILE);
  const none = (reason: string): TrustFlagsRead => ({ flags: [], noEntry: [], reason });

  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // Worded for either machine: the reason travels in the manifest (`trustNotRead`).
    if (code === 'ENOENT') return none(`${file} does not exist (Claude Code had not run under that home)`);
    return none(`${file} could not be read (${code ?? 'unknown error'})`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return none(`${file} is not valid JSON`);
  }
  if (!isPlainObject(parsed)) return none(`${file} does not hold a JSON object`);

  const projects = parsed.projects;
  if (projects === undefined) return { flags: [], noEntry: [...paths], reason: null };
  if (!isPlainObject(projects)) return none(`${file} has a "projects" value that is not an object`);

  const flags: TrustFlag[] = [];
  const noEntry: string[] = [];
  for (const path of paths) {
    const entry = Object.hasOwn(projects, path) ? projects[path] : undefined;
    const value = isPlainObject(entry) ? entry.hasTrustDialogAccepted : undefined;
    if (typeof value === 'boolean') flags.push({ path, trusted: value });
    else noEntry.push(path);
  }
  return { flags, noEntry, reason: null };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
