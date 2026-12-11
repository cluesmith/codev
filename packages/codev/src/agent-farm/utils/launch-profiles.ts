/**
 * Launch profiles (Spec 2178): named commands a person writes into config once, then starts a
 * builder or an architect on by name. This module holds the config shape and its validation, the
 * record every start keeps (`LaunchRecord`), and the one resolver that turns a choice into that
 * record or into R4's first refusal.
 *
 * Words: a "launch profile" (user text: "profile") is a command and its harness; it is not a
 * "screen profile" (the mailbox's `GateProfile`, resolved by `gate-profiles.ts`), which this module
 * only consults for R4f.
 *
 * A profile's command is argv, never a shell line: nothing in it is expanded, and a word carrying
 * `$` or a backtick is refused at load, because a `shell.*` command moved into a profile would
 * otherwise run with that text literally.
 */

import { basename, resolve } from 'node:path';
import type { AgentLaunchFields } from '@cluesmith/codev-types';
import type { CodevConfig } from '../../lib/config.js';
import { findOnHostPath } from '../../lib/host-executable.js';
import type { ArchitectState } from '../types.js';
import { resolveProfile } from '../servers/gate-profiles.js';
import { DEFAULT_ARCHITECT_NAME } from './architect-name.js';
import { expandEnvVars } from './config.js';
import {
  detectHarnessFromCommand,
  resolveHarness,
  RetiredHarnessError,
  type CustomHarnessConfig,
  type HarnessProvider,
} from './harness.js';

/** The two roles a person starts an agent in. */
export type LaunchRole = 'builder' | 'architect';

/** Who may choose a profile without the person's flag (R3). */
export type LaunchChooser = 'anyone' | 'person';

/** A profile as config defines it, after validation. */
export interface LaunchProfile {
  name: string;
  /** The program and its arguments, as argv. */
  command: string[];
  harness: string;
  for: LaunchRole[];
  choose: LaunchChooser;
}

/**
 * What every start records for its agent (R5): the profile name (`default`, `one-off` or a
 * profile's name), the command as it was written, and the harness's name.
 *
 * `command` is an array of words for a profile or one-off, and for `default` the `shell.*` text
 * before expansion, run at each relaunch exactly as the default path runs it. `harness` is null only
 * for a `default` whose command names no harness (a wrapper script with no `shell.*Harness`): every
 * relaunch then resolves it from the recorded command alone, as the default path does today.
 */
export interface LaunchRecord {
  profile: string;
  command: string[] | string;
  harness: string | null;
}

/**
 * A stored record that cannot be read: `profile` is set, so the agent was recorded, but its
 * command or harness is not what Codev writes. A start refuses on it and no relaunch is configured
 * from it; it is never taken for unrecorded, which would start the agent on the default.
 */
export interface UnreadableLaunchRecord {
  unreadable: string;
}

/** What is stored for an agent: its record, or the reason it cannot be read. */
export type StoredLaunch = LaunchRecord | UnreadableLaunchRecord;

/** What a person (or an architect on their word) asked to start on. */
export type LaunchChoice =
  | { kind: 'default' }
  | { kind: 'profile'; name: string }
  | { kind: 'one-off'; command: string[]; harness: string };

/** The reserved names: `default` is the workspace's `shell.*` command; `one-off` is `--cmd`. */
export const RESERVED_PROFILE_NAMES: readonly string[] = ['default', 'one-off'];

const PROFILE_NAME = /^[a-z0-9-]{1,32}$/;
const PROFILE_KEYS: readonly string[] = ['command', 'harness', 'for', 'choose'];
const ROLES: readonly LaunchRole[] = ['builder', 'architect'];
const CHOOSERS: readonly LaunchChooser[] = ['anyone', 'person'];

/** Whether `name` is one a profile may have (R1): the name rule, and none of the reserved names. */
export function isProfileName(name: string): boolean {
  return PROFILE_NAME.test(name) && !RESERVED_PROFILE_NAMES.includes(name);
}

/** How each role is named in a sentence. */
const ROLE_WORDS: Record<LaunchRole, string> = { builder: 'builders', architect: 'architects' };

// =============================================================================
// Command words
// =============================================================================

/**
 * A command as argv: an array is taken as written, a string is split on whitespace (as Tower splits
 * an architect's command). Throws, prefixed with `where`, when it is empty, holds a non-string word,
 * or a word carries `$` or a backtick.
 */
export function parseCommandWords(value: unknown, where: string): string[] {
  let words: unknown[];
  if (typeof value === 'string') {
    words = value.trim().split(/\s+/).filter((w) => w !== '');
  } else if (Array.isArray(value)) {
    words = value;
  } else {
    throw new Error(`${where}: "command" must be a string or an array of strings`);
  }
  if (words.length === 0) throw new Error(`${where}: "command" is empty`);
  words.forEach((word, i) => {
    if (typeof word !== 'string') {
      throw new Error(`${where}: "command" word ${i + 1} is not a string`);
    }
    if (word.includes('$') || word.includes('`')) {
      throw new Error(
        `${where}: "command" word ${i + 1} contains ${word.includes('$') ? '"$"' : 'a backtick'}. ` +
        'A profile command is never handed to a shell, so nothing in it is expanded; ' +
        'point "command" at a wrapper script for anything that needs a shell.',
      );
    }
  });
  if ((words[0] as string) === '') throw new Error(`${where}: "command" has no program`);
  return words as string[];
}

/** A command's program: its first word. */
export function programOf(command: string[] | string): string {
  return (Array.isArray(command) ? command[0] : command.trim().split(/\s+/)[0]) ?? '';
}

/** A recorded command as one line of text (the words joined with spaces). */
export function commandText(command: string[] | string): string {
  return Array.isArray(command) ? command.join(' ') : command;
}

// =============================================================================
// Validation (R1)
// =============================================================================

/** Validate one profile from config file `file`. Throws, naming the profile and the file. */
export function validateProfile(name: string, value: unknown, file: string): LaunchProfile {
  const where = `Profile "${name}" in ${file}`;
  if (!PROFILE_NAME.test(name)) {
    throw new Error(`${where}: a profile name is lowercase letters, digits and hyphens, at most 32`);
  }
  if (RESERVED_PROFILE_NAMES.includes(name)) {
    throw new Error(`${where}: "${name}" is reserved (default is the workspace's shell.* command; one-off is --cmd)`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${where}: expected an object with "command" and "harness"`);
  }
  const obj = value as Record<string, unknown>;
  const unknownKeys = Object.keys(obj).filter((k) => !PROFILE_KEYS.includes(k));
  if (unknownKeys.length > 0) {
    throw new Error(`${where}: unknown key ${unknownKeys.map((k) => `"${k}"`).join(', ')} (a profile has ${PROFILE_KEYS.join(', ')})`);
  }
  if (obj.command === undefined) throw new Error(`${where}: missing required "command"`);
  const command = parseCommandWords(obj.command, where);
  if (typeof obj.harness !== 'string' || obj.harness.trim() === '') {
    throw new Error(`${where}: missing required "harness" (a built-in harness or one defined in the "harness" block)`);
  }
  let roles: LaunchRole[] = [...ROLES];
  if (obj.for !== undefined) {
    if (!Array.isArray(obj.for) || obj.for.length === 0 || !obj.for.every((r) => ROLES.includes(r as LaunchRole))) {
      throw new Error(`${where}: "for" must be ["builder"], ["architect"] or both`);
    }
    roles = [...new Set(obj.for as LaunchRole[])];
  }
  let choose: LaunchChooser = 'anyone';
  if (obj.choose !== undefined) {
    if (!CHOOSERS.includes(obj.choose as LaunchChooser)) {
      throw new Error(`${where}: "choose" must be "anyone" or "person"`);
    }
    choose = obj.choose as LaunchChooser;
  }
  return { name, command, harness: obj.harness, for: roles, choose };
}

/**
 * Validate the `profiles` section of one config file as it is read. A `null` entry removes a
 * lower layer's profile and is valid; a `null` section removes them all.
 */
export function validateProfilesLayer(raw: unknown, file: string): void {
  if (raw === undefined || raw === null) return;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`"profiles" in ${file} must be an object mapping a name to a profile`);
  }
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null) continue;
    validateProfile(name, value, file);
  }
}

/**
 * Merge one layer's `profiles` over the lower layers': a name in the higher layer replaces the
 * lower entry whole (a merged profile could pair a command with a harness nobody wrote together),
 * `null` removes it, and a name in only one layer is kept.
 */
export function mergeProfilesLayer(base: unknown, layer: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = typeof base === 'object' && base !== null && !Array.isArray(base)
    ? { ...(base as Record<string, unknown>) }
    : {};
  for (const [name, value] of Object.entries(layer)) {
    if (value === null) delete merged[name];
    else merged[name] = value;
  }
  return merged;
}

/** The profiles a loaded config defines, validated (load already refused a malformed one). */
export function profilesOf(config: Pick<CodevConfig, 'profiles'>): LaunchProfile[] {
  return Object.entries(config.profiles ?? {}).map(([name, value]) => validateProfile(name, value, 'config'));
}

// =============================================================================
// The default (the workspace's shell.* command)
// =============================================================================

/** The `shell.*` text a role's default runs, before expansion (an array joined with spaces). */
export function defaultCommandText(role: LaunchRole, config: Pick<CodevConfig, 'shell'>): string {
  const line = role === 'architect' ? config.shell?.architect : config.shell?.builder;
  const text = Array.isArray(line) ? line.join(' ') : line;
  return text && text.trim() !== '' ? text : 'claude';
}

/**
 * The harness a role's default names: `shell.*Harness`, else the one its command identifies, else
 * null. A builder's command is identified after its environment variables are expanded, as
 * `afx spawn` has always resolved a builder's harness; an architect's as Tower runs it, unexpanded.
 */
export function defaultHarnessName(role: LaunchRole, config: Pick<CodevConfig, 'shell'>, command: string): string | null {
  const configured = role === 'architect' ? config.shell?.architectHarness : config.shell?.builderHarness;
  return configured ?? detectHarnessFromCommand(role === 'builder' ? expandEnvVars(command) : command) ?? null;
}

/**
 * The record of a start on the default. `commandOverride` is a command the start runs in place of
 * the `shell.*` text (the global `--builder-cmd`), recorded as what it ran.
 */
export function defaultLaunchRecord(
  role: LaunchRole,
  config: Pick<CodevConfig, 'shell'>,
  commandOverride?: string,
): LaunchRecord {
  const command = commandOverride ?? defaultCommandText(role, config);
  return { profile: 'default', command, harness: defaultHarnessName(role, config, command) };
}

/**
 * The provider that runs a record. A recorded name is used as written; only the custom `harness`
 * block it names is read again (R5). A record whose harness is null resolves from its recorded
 * command alone, never from the current `shell.*Harness`. Throws as `resolveHarness` does: an
 * unknown name (a removed custom block) or a retired one.
 */
export function providerForRecord(
  record: LaunchRecord,
  customHarnesses: CodevConfig['harness'],
): HarnessProvider {
  const custom = customHarnesses as Record<string, CustomHarnessConfig> | undefined;
  if (record.harness !== null) return resolveHarness(record.harness, custom);
  return resolveHarness(undefined, custom, commandText(record.command));
}

/**
 * The name of the harness a record runs on: its recorded name, or, for a `default` that names none,
 * the one its command resolves to as `providerForRecord` resolves it (detection, else Claude's).
 * Two records on the same name share a conversation store; on different names they do not.
 */
export function runsOnHarness(record: LaunchRecord): string {
  return record.harness ?? detectHarnessFromCommand(commandText(record.command)) ?? 'claude';
}

/**
 * A recorded harness that config no longer defines: its custom `harness` block was removed (or
 * no longer builds a provider). A start on it refuses and a relaunch stops (R5), as for a retired
 * harness (#1338); it never runs on another harness in its place.
 */
export class LaunchHarnessGoneError extends Error {
  constructor(public readonly harnessName: string, message: string) {
    super(message);
    this.name = 'LaunchHarnessGoneError';
  }
}

/**
 * {@link providerForRecord} for an agent's launch, read again at each launch and relaunch (R5):
 * a retired harness throws `RetiredHarnessError` as it does today, and a named harness config no
 * longer defines throws {@link LaunchHarnessGoneError}, naming `who`, the harness, and what fixes
 * it: restoring the block, or `rechoose` (the way to choose again for this agent).
 */
export function recordedProvider(
  record: LaunchRecord,
  customHarnesses: CodevConfig['harness'],
  who: string,
  rechoose: string,
): HarnessProvider {
  try {
    return providerForRecord(record, customHarnesses);
  } catch (err) {
    if (err instanceof RetiredHarnessError || record.harness === null) throw err;
    throw new LaunchHarnessGoneError(
      record.harness,
      `${who} was started on harness "${record.harness}", which config no longer defines (${(err as Error).message.split('\n')[0]}). ` +
      `It is not run on another harness in its place: restore the "harness" block, or ${rechoose}.`,
    );
  }
}

// =============================================================================
// The record as stored (R5)
// =============================================================================

/**
 * A launch record as Codev writes it, read back: `profile` a non-empty name; `command` a non-blank
 * string for `default` and, for anything else, a non-empty array of strings whose first word is
 * the program; `harness` a non-empty name, or null for a `default` only. Throws, prefixed with
 * `where`, for anything else: a record Codev did not write is never guessed at.
 */
export function checkedLaunchRecord(
  value: { profile: unknown; command: unknown; harness: unknown },
  where: string,
): LaunchRecord {
  const { profile, command, harness } = value;
  if (typeof profile !== 'string' || profile === '') throw new Error(`${where}: "profile" is not a non-empty string`);
  if (profile === 'default') {
    if (typeof command !== 'string' || command.trim() === '') {
      throw new Error(`${where}: "command" of a default record is not a non-blank string`);
    }
  } else if (
    !Array.isArray(command) || command.length === 0
    || command.some((word) => typeof word !== 'string') || command[0] === ''
  ) {
    throw new Error(`${where}: "command" of a ${profile} record is not a non-empty array of words with its program first`);
  }
  if (harness === null) {
    if (profile !== 'default') throw new Error(`${where}: "harness" is null, which only a default record may be`);
  } else if (typeof harness !== 'string' || harness === '') {
    throw new Error(`${where}: "harness" is neither a non-empty string nor null`);
  }
  return {
    profile,
    command: Array.isArray(command) ? [...(command as string[])] : command,
    harness: harness as string | null,
  };
}

/** Whether a stored launch is a record, not an unreadable one. */
export function isLaunchRecord(stored: StoredLaunch): stored is LaunchRecord {
  return !('unreadable' in stored);
}

/** A record as an `architect` row's three columns hold it: `command` is its JSON. */
export interface LaunchColumns {
  profile: string;
  harness: string | null;
  command: string;
}

/** The columns that store `record`. */
export function launchColumnsOf(record: LaunchRecord): LaunchColumns {
  return { profile: record.profile, harness: record.harness, command: JSON.stringify(record.command) };
}

/**
 * What a row's three columns store: nothing when `profile` is NULL (an unrecorded agent, R6), else
 * the record, or why it cannot be read (its `command` is not JSON, or the record is not one Codev
 * writes). `where` names the row in the reason.
 */
export function storedLaunchOf(
  columns: { profile?: string | null; harness?: string | null; command?: string | null },
  where: string,
): StoredLaunch | undefined {
  if (columns.profile == null) return undefined;
  try {
    if (columns.command == null) throw new Error(`${where}: "command" is NULL`);
    let command: unknown;
    try {
      command = JSON.parse(columns.command);
    } catch {
      throw new Error(`${where}: "command" is not JSON`);
    }
    return checkedLaunchRecord({ profile: columns.profile, command, harness: columns.harness ?? null }, where);
  } catch (err) {
    return { unreadable: (err as Error).message };
  }
}

// =============================================================================
// Output (R9)
// =============================================================================

/**
 * What is stored for an agent, as Tower serves it and `afx status` prints it (R7, `AgentLaunchFields`):
 * the profile's name and the harness, never the command (R9). Nothing stored is unrecorded (both
 * null); an unreadable record says why in `launchUnreadable`, so it never reads as unrecorded.
 */
export function launchFieldsOf(stored: StoredLaunch | undefined): Required<AgentLaunchFields> {
  if (stored === undefined) return { profile: null, harness: null, launchUnreadable: null };
  if (!isLaunchRecord(stored)) return { profile: null, harness: null, launchUnreadable: stored.unreadable };
  return { profile: stored.profile, harness: stored.harness, launchUnreadable: null };
}

/**
 * A launch as output and logs may show it: the profile, the harness and at most the command's
 * first word, never its arguments.
 */
export function describeLaunch(record: LaunchRecord): string {
  const harness = record.harness ?? '(none named)';
  return `${record.profile} · ${harness} (${basename(programOf(record.command))})`;
}

/** What an architect that has not started yet is recorded on, for the words below. */
function onLaunch(record: LaunchRecord): string {
  if (record.profile === 'default') return 'on the workspace default';
  if (record.profile === 'one-off') return 'on a one-off command';
  return `on profile ${record.profile}`;
}

/**
 * The launch an architect's row waits to start on: a record and no terminal, as a start held for
 * sign-in leaves it. Null for one that has started on its record. An imported row (Spec 2104) is
 * null too, since it cannot say what it had on the machine it came from.
 */
export function launchNotStarted(architect: Pick<ArchitectState, 'launch' | 'terminalId' | 'importedFrom'>): LaunchRecord | null {
  const { launch, terminalId, importedFrom } = architect;
  return launch !== undefined && isLaunchRecord(launch) && !terminalId && importedFrom === undefined ? launch : null;
}

/**
 * Whether an architect's row was written by a start held for sign-in that has never run on its
 * record: no terminal, and no conversation to go back to.
 */
export function heldBeforeFirstStart(architect: ArchitectState): boolean {
  return launchNotStarted(architect) !== null && !architect.sessionId;
}

/** An architect Tower holds until `harness` signs in, as every list of architects words it. */
export function heldLaunchWords(record: LaunchRecord, harness: string): string {
  return `held until ${harness} is signed in, ${onLaunch(record)}`;
}

/** An architect with a record that nothing is going to start by itself, as every list words it. */
export function notStartedWords(record: LaunchRecord): string {
  return `not started yet, ${onLaunch(record)}: run \`afx workspace start\``;
}

/** How a person puts architect `name` on another launch (R5), for a refusal or a notice to name. */
export function rechooseSteps(name: string): string {
  return name === DEFAULT_ARCHITECT_NAME
    ? 'stop the workspace, then `afx workspace start --profile <name>`'
    : `\`afx workspace remove-architect ${name}\`, then \`afx workspace add-architect --name ${name} --profile <name>\``;
}

/**
 * R6: the notice for an unrecorded architect that was started on another program (`command`, its
 * row's) than the workspace default runs: its next start is on the default, so it cannot come back
 * as it is. Null when both run the same program. Names the programs, never their arguments (R9).
 */
export function unrecordedArchitectNotice(
  name: string,
  command: string,
  config: Pick<CodevConfig, 'shell'>,
): string | null {
  const startedOn = basename(programOf(command));
  const defaultProgram = basename(programOf(defaultCommandText('architect', config)));
  if (startedOn === '' || startedOn === defaultProgram) return null;
  return `started on ${startedOn} before profiles: once it exits it does not come back on ${startedOn} (the workspace default is ${defaultProgram}). ` +
    `To keep ${startedOn}, define a profile for it, then ${rechooseSteps(name)}; that starts a new conversation.`;
}

// =============================================================================
// Resolution (R3, R4)
// =============================================================================

/** R4's steps, in the order a start is checked. */
export type LaunchRefusalStep = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h';

export type LaunchResolution =
  | { ok: true; record: LaunchRecord; provider: HarnessProvider; profile?: LaunchProfile }
  | { ok: false; step: LaunchRefusalStep; message: string };

export interface ResolveLaunchOptions {
  /** R3: `--a-human-explicitly-approved-this` was given. */
  approved: boolean;
  /** Skip R3: `afx profiles` reports `choose` on its own and lists the other verdicts. */
  skipApproval?: boolean;
  /** R4h's lookup of the program. Defaults to this process's `PATH` (or the path itself). */
  findProgram?: (program: string) => string | null;
  /** The directory a program given as a relative path is run from: the workspace root. */
  runFrom?: string;
  /** The config files read, named by R4a's refusal. */
  configFiles?: string[];
}

/** The flag that records a person's decision (R3), as `porch approve` takes it. */
export const PERSON_APPROVAL_FLAG = '--a-human-explicitly-approved-this';

/** A start's choice as Tower receives it: what to run, and whether a person named it (R3). */
export interface ChosenLaunch {
  choice: LaunchChoice;
  approved: boolean;
}

/**
 * A `LaunchChoiceRequest` from a request body, checked for shape only (R2): a `profile` name (or
 * `default`), or a one-off `command` (R1's rules for a command) with its `harness`; never both;
 * `approved` a boolean when present. Undefined when the body names no choice. Throws, naming
 * `field`, for anything else. R3 and R4 are the resolver's.
 */
export function chosenLaunchOf(value: unknown, field: string): ChosenLaunch | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`"${field}" must be an object`);
  const req = value as Record<string, unknown>;
  const unknownKeys = Object.keys(req).filter((k) => !['profile', 'command', 'harness', 'approved'].includes(k));
  if (unknownKeys.length > 0) throw new Error(`"${field}" has unknown key ${unknownKeys.map((k) => `"${k}"`).join(', ')}`);
  if (req.approved !== undefined && typeof req.approved !== 'boolean') throw new Error(`"${field}.approved" must be a boolean`);
  const approved = req.approved === true;
  if (req.profile !== undefined) {
    if (req.command !== undefined || req.harness !== undefined) {
      throw new Error(`"${field}" names a profile and a one-off command: choose one`);
    }
    if (typeof req.profile !== 'string' || req.profile === '') throw new Error(`"${field}.profile" must be a non-empty string`);
    return { choice: req.profile === 'default' ? { kind: 'default' } : { kind: 'profile', name: req.profile }, approved };
  }
  if (req.command === undefined && req.harness === undefined) throw new Error(`"${field}" names neither a profile nor a command`);
  if (req.command === undefined) throw new Error(`"${field}.harness" is given only with "command"`);
  if (typeof req.harness !== 'string' || req.harness.trim() === '') {
    throw new Error(`"${field}.command" needs "harness", naming the harness that drives it`);
  }
  if (!Array.isArray(req.command)) throw new Error(`"${field}.command" must be an array of words`);
  const command = parseCommandWords(req.command, `"${field}"`);
  return { choice: { kind: 'one-off', command, harness: req.harness }, approved };
}

/**
 * The harness a name identifies by the mailbox's rule (R4g): agy or Antigravity by its basename
 * (as `resolveProfile` matches it), else the built-in `detectHarnessFromCommand` finds; null when
 * it identifies none (a custom harness named for the person's own setup, a wrapper script).
 */
export function mailboxHarnessOf(name: string): string | null {
  const base = basename(name).toLowerCase();
  if (base.includes('agy') || base.includes('antigravity')) return 'agy';
  return detectHarnessFromCommand(name) ?? null;
}

/**
 * Resolve a start's choice for `role` against a loaded config: the record to keep and the provider
 * that runs it, or the first of R4's refusals, in the spec's order, each naming what is missing and
 * what fixes it. A profile or one-off never falls back to the default.
 *
 * The default is resolved as today: it is never refused here (a retired or unknown default harness
 * throws, as it does at launch), and its held-mail case only warns (#2083).
 */
export function resolveLaunchChoice(
  role: LaunchRole,
  choice: LaunchChoice,
  config: Pick<CodevConfig, 'shell' | 'harness' | 'profiles'>,
  options: ResolveLaunchOptions,
): LaunchResolution {
  if (choice.kind === 'default') {
    const record = defaultLaunchRecord(role, config);
    return { ok: true, record, provider: providerForRecord(record, config.harness) };
  }

  let profile: LaunchProfile | undefined;
  let command: string[];
  let harnessName: string;
  let label: string;
  if (choice.kind === 'profile') {
    const profiles = profilesOf(config);
    profile = profiles.find((p) => p.name === choice.name);
    // a. Not defined.
    if (!profile) {
      const defined = profiles.map((p) => p.name);
      const files = options.configFiles && options.configFiles.length > 0 ? options.configFiles.join(', ') : 'none';
      return {
        ok: false,
        step: 'a',
        message: `No profile named "${choice.name}". ` +
          (defined.length > 0 ? `Defined profiles: ${defined.join(', ')}. ` : 'No profiles are defined. ') +
          `Config files read: ${files}. Define it under "profiles", or run 'afx profiles' to see what can be chosen.`,
      };
    }
    // b. Not for this role.
    if (!profile.for.includes(role)) {
      return {
        ok: false,
        step: 'b',
        message: `Profile "${profile.name}" is for ${profile.for.map((r) => ROLE_WORDS[r]).join(' and ')} only, not ${ROLE_WORDS[role]}. ` +
          `Add "${role}" to its "for", or choose another profile.`,
      };
    }
    // c. The person's flag (R3).
    if (profile.choose === 'person' && !options.approved && !options.skipApproval) {
      return {
        ok: false,
        step: 'c',
        message: `Profile "${profile.name}" is marked "choose": "person": starting on it needs ${PERSON_APPROVAL_FLAG}, ` +
          'given only when the person named this choice.',
      };
    }
    command = profile.command;
    harnessName = profile.harness;
    label = `profile "${profile.name}"`;
  } else {
    // c. A one-off is the one choice no person has written down (R3).
    if (!options.approved && !options.skipApproval) {
      return {
        ok: false,
        step: 'c',
        message: `A one-off command (--cmd) needs ${PERSON_APPROVAL_FLAG}, given only when the person named this choice. ` +
          'A command used more than once belongs in a profile.',
      };
    }
    command = choice.command;
    harnessName = choice.harness;
    label = 'the one-off command';
  }

  // d. The harness is unknown or retired: the resolver's own words.
  let provider: HarnessProvider;
  try {
    provider = resolveHarness(harnessName, config.harness as Record<string, CustomHarnessConfig> | undefined);
  } catch (err) {
    return { ok: false, step: 'd', message: `${capitalize(label)} names harness "${harnessName}": ${(err as Error).message}` };
  }

  const otherwise = profile ? 'fix the profile\'s "command"' : 'name another program in --cmd';
  const refusal = launchRefusal(role, { command, harnessName, provider, label }, otherwise, options);
  if (refusal) return { ok: false, ...refusal };

  const record: LaunchRecord = {
    profile: choice.kind === 'profile' ? choice.name : 'one-off',
    command: [...command],
    harness: harnessName,
  };
  return { ok: true, record, provider, ...(profile ? { profile } : {}) };
}

/** What steps e to h check: a launch whose harness is known. */
interface DrivenLaunch {
  command: string[];
  harnessName: string;
  provider: HarnessProvider;
  /** How a refusal names it. */
  label: string;
}

/**
 * R4's steps e to h: whether `launch` can run `role` here. The first refusal, or null. `otherwise` is
 * what step h offers besides installing the program.
 */
function launchRefusal(
  role: LaunchRole,
  { command, harnessName, provider, label }: DrivenLaunch,
  otherwise: string,
  options: Pick<ResolveLaunchOptions, 'findProgram' | 'runFrom'>,
): { step: LaunchRefusalStep; message: string } | null {
  // e. The harness cannot serve this role.
  if (provider.serves && !provider.serves.includes(role)) {
    return {
      step: 'e',
      message: `${capitalize(label)} names harness "${harnessName}", which can run ${provider.serves.map((r) => ROLE_WORDS[r]).join(' and ')} only, ` +
        `not ${ROLE_WORDS[role]}. Choose a profile on another harness.`,
    };
  }

  // f. No screen profile: Codev cannot deliver messages to it. Judged as a running agent is: by the
  // command's program first, then by the named harness's name.
  const program = programOf(command);
  if (!resolveProfile({ command: program }) && !resolveProfile({ command: harnessName })) {
    return {
      step: 'f',
      message: `${capitalize(label)} runs "${basename(program)}" on harness "${harnessName}": Codev cannot deliver messages to it ` +
        '(the mailbox has a screen profile for claude, codex and agy only). Choose a profile whose program or harness is one of them.',
    };
  }

  // g. The program and the harness identify different harnesses: the running command decides
  // delivery (PIR #1475), so the pair would misdeliver.
  const byProgram = mailboxHarnessOf(program);
  const byHarness = mailboxHarnessOf(harnessName);
  if (byProgram !== null && byHarness !== null && byProgram !== byHarness) {
    return {
      step: 'g',
      message: `${capitalize(label)} runs "${basename(program)}", which is ${byProgram}, on harness "${harnessName}", which is ${byHarness}: ` +
        `messages would be delivered as to ${byProgram} while the launch is ${byHarness}'s. Name the harness that drives "${basename(program)}".`,
    };
  }

  // h. The program is not installed. A relative path is where the agent runs it from, not where
  // this process (Tower, say) happens to be.
  const isPath = /[\\/]/.test(program);
  const find = options.findProgram ?? ((p: string) => findOnHostPath(isPath && options.runFrom ? resolve(options.runFrom, p) : p));
  if (find(program) === null) {
    const how = isPath ? 'no executable file at that path' : 'not found on PATH';
    return {
      step: 'h',
      message: `${capitalize(label)} runs "${basename(program)}", which is not installed here (${how}). Install it, or ${otherwise}.`,
    };
  }
  return null;
}

/**
 * Why `who` cannot be started from its own record, or null when it can (R4, R11). A recorded
 * profile or one-off is checked by steps e to h again at each start: its program may have been
 * removed since, or `afx workspace import` may have brought the record to a machine without it.
 * Steps a to c are about choosing, which the record already did, and d is {@link recordedProvider}'s.
 * A default is never refused. `rechoose` is the way to choose again for this agent.
 */
export function recordedLaunchRefusal(
  role: LaunchRole,
  record: LaunchRecord,
  provider: HarnessProvider,
  who: string,
  rechoose: string,
  options: Pick<ResolveLaunchOptions, 'findProgram' | 'runFrom'>,
): string | null {
  if (!Array.isArray(record.command) || record.harness === null) return null;
  const refusal = launchRefusal(role, {
    command: record.command,
    harnessName: record.harness,
    provider,
    label: record.profile === 'one-off' ? 'the one-off command' : `profile "${record.profile}"`,
  }, rechoose, options);
  if (refusal === null) return null;
  const how = refusal.step === 'h' ? '' : ` To ${rechoose}.`;
  return `${who} cannot start as it was started before. ${refusal.message}${how}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
