/**
 * Spec 2178 (R5, R6): the one resolver behind every Tower architect launch and relaunch.
 *
 * An architect runs what its `architect` row records (`{ profile, command, harness }`), never what
 * config says at the moment of a relaunch: `main` at workspace start, a sibling added or recreated,
 * a crash relaunch, a clean-exit rerun, and the auto-restart re-baked when Tower restarts or
 * reconnects. Only a custom harness's `harness` block is read again at each launch, being how to
 * drive the program rather than the choice of it.
 *
 * - A row with no record (an older one, R6) starts on the workspace default, says so in one line,
 *   and is recorded at that start. A first start (no row) is recorded silently.
 * - A record that cannot be read refuses a start and configures no relaunch; it never starts the
 *   default in its place.
 * - `TOWER_ARCHITECT_CMD` (the test and CI stub) replaces the command of an architect whose record
 *   is `default` at every launch, with its harness resolved as today, and is never recorded.
 */

import type { AgentLaunchFields } from '@cluesmith/codev-types';
import { configLayerFiles, loadConfig } from '../../lib/config.js';
import { getArchitectByName, getArchitects } from '../state.js';
import type { ArchitectState } from '../types.js';
import { DEFAULT_ARCHITECT_NAME } from '../utils/architect-name.js';
import { harnessLaunchArgs, type HarnessProvider } from '../utils/harness.js';
import {
  commandText,
  defaultLaunchRecord,
  describeLaunch,
  heldBeforeFirstStart,
  isLaunchRecord,
  launchFieldsOf,
  rechooseSteps,
  recordedLaunchRefusal,
  recordedProvider,
  resolveLaunchChoice,
  runsOnHarness,
  type ChosenLaunch,
  type LaunchRecord,
  type StoredLaunch,
} from '../utils/launch-profiles.js';

type LogFn = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;

/**
 * What the launch factories in `tower-utils.ts` run an architect on: the record, the provider
 * resolved for it now, and the same provider resolved again at a later relaunch.
 */
export interface ArchitectLaunchSpec {
  /** What runs: the row's record, or, for a `default` one under `TOWER_ARCHITECT_CMD`, the stub. */
  record: LaunchRecord;
  /** The provider resolved at this launch. */
  provider: HarnessProvider;
  /**
   * The provider resolved again from the `harness` block config holds now (R5). Throws
   * `RetiredHarnessError` or `LaunchHarnessGoneError` when it can no longer run.
   */
  currentProvider: () => HarnessProvider;
}

/** An architect's launch, resolved from its row. */
export interface ArchitectLaunch {
  spec: ArchitectLaunchSpec;
  /**
   * The words to run: the program, then its arguments. Built when first read, and kept: building
   * them may probe the program (Issue #2417), which a caller that reads only `spec` never pays.
   */
  readonly argv: string[];
  /**
   * The record the row keeps, written in the same statement as the row at this start. Null when
   * the row could not be read: the write then leaves whatever record it holds as it is.
   */
  store: LaunchRecord | null;
  /** R6's one line, for an older row that had no record. */
  notice?: string;
  /**
   * R5: set when a choice moves the architect onto another harness than its row last ran (or onto
   * any, when that record could not be read). A conversation cannot move between harnesses, so the
   * start does not resume the stored one; the line says so.
   */
  freshConversation?: string;
  /**
   * R5: for `main` started from its row, when the row's record is not the current workspace
   * default; the line names the command that switches it.
   */
  notDefault?: string;
}

/**
 * A recorded launch that cannot run: its record cannot be read, or (on a relaunch) its row cannot
 * be read at all. A start refuses with the message; a relaunch is not configured.
 */
export class ArchitectLaunchRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchitectLaunchRefusedError';
  }
}

/** How a recorded command is run: an array as written, a `default` text split on whitespace as Tower always has. */
function argvOf(command: string[] | string): string[] {
  return Array.isArray(command) ? [...command] : command.split(/\s+/);
}

/**
 * The words an architect launch runs: the recorded command, then its harness's launch words (Issue
 * #2417), which every later form (the clean-exit rerun, the crash relaunch, the restart re-baked at a
 * reconnect) carries too, being built on these. The record keeps the command as it was written.
 */
function launchArgv(provider: HarnessProvider, command: string[] | string, cwd: string): string[] {
  const argv = argvOf(command);
  return [...argv, ...harnessLaunchArgs(provider, argv, cwd)];
}

/**
 * Resolve architect `name` of `workspacePath` from its row, or from `choice` when a start names one
 * (`--profile`, `--cmd`; Spec 2178 R2).
 *
 * A choice is checked by R3 and R4 against the workspace's config, its program looked up on this
 * process's `PATH` (Tower launches it), and a refusal throws `ArchitectLaunchRefusedError` with
 * R4's message before anything is created. A choice replaces whatever the row records, an
 * unreadable record included: choosing again is that refusal's remedy.
 *
 * `mode` is what the caller does with a row that cannot be read (global.db unreadable): a `start`
 * treats it as no record, as the session-id read beside it does, and logs it; a `relaunch` (the
 * re-bake at a Tower restart or reconnect) refuses, so it never re-arms the default over a
 * recorded agent. `row` is the row when the caller has already read it.
 *
 * Throws `ArchitectLaunchRefusedError` (an unreadable record, or a start of one whose program is
 * not installed here), `RetiredHarnessError` or `LaunchHarnessGoneError` (its harness can no longer run); a config that cannot be loaded
 * throws as the load does.
 */
export function architectLaunchFor(
  workspacePath: string,
  name: string,
  opts: { mode: 'start' | 'relaunch'; log?: LogFn; row?: ArchitectState | null; choice?: ChosenLaunch },
): ArchitectLaunch {
  const who = `Architect '${name}'`;
  let row: ArchitectState | null;
  let readFailed = false;
  if (opts.row !== undefined) {
    row = opts.row;
  } else {
    try {
      row = getArchitectByName(workspacePath, name);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      if (opts.mode === 'relaunch') {
        throw new ArchitectLaunchRefusedError(`${who}'s launch record could not be read (${why}); its relaunch is not taken from config in its place`);
      }
      opts.log?.('WARN', opts.choice
        ? `${who}'s launch record could not be read (${why}); starting it on the launch chosen for it`
        : `${who}'s launch record could not be read (${why}); starting it on the workspace default without recording it`);
      row = null;
      readFailed = true;
    }
  }

  const stored = row?.launch;
  const recorded = stored !== undefined && isLaunchRecord(stored) ? stored : undefined;
  const unreadable = stored !== undefined && !isLaunchRecord(stored) ? stored.unreadable : null;
  if (unreadable !== null && !opts.choice) {
    throw new ArchitectLaunchRefusedError(
      `${who} has a launch record that cannot be read (${unreadable}). It is not started on the default in its place; choose again: ${rechooseSteps(name)}.`,
    );
  }

  const config = loadConfig(workspacePath);
  let record: LaunchRecord;
  if (opts.choice) {
    const resolution = resolveLaunchChoice('architect', opts.choice.choice, config, {
      approved: opts.choice.approved,
      configFiles: configLayerFiles(workspacePath),
      runFrom: workspacePath,
    });
    if (!resolution.ok) throw new ArchitectLaunchRefusedError(resolution.message);
    record = resolution.record;
  } else {
    record = recorded ?? defaultLaunchRecord('architect', config);
  }
  const stub = process.env.TOWER_ARCHITECT_CMD;
  // The stub replaces a default's command with its harness resolved as today (`shell.architectHarness`,
  // else detected from the stub); it is never what the row records.
  const running = stub && record.profile === 'default' ? defaultLaunchRecord('architect', config, stub) : record;
  const rechoose = `choose again: ${rechooseSteps(name)}`;
  const provider = recordedProvider(running, config.harness, who, rechoose);
  // R4, R11: a start from a recorded profile or one-off; a relaunch is of one that already ran here.
  if (opts.mode === 'start' && !opts.choice) {
    const refusal = recordedLaunchRefusal('architect', running, provider, who, rechoose, { runFrom: workspacePath });
    if (refusal !== null) throw new ArchitectLaunchRefusedError(refusal);
  }

  let argv: string[] | undefined;
  return {
    spec: {
      record: running,
      provider,
      currentProvider: () => recordedProvider(running, loadConfig(workspacePath).harness, who, rechoose),
    },
    get argv() {
      argv ??= launchArgv(provider, running.command, workspacePath);
      return argv;
    },
    store: readFailed && !opts.choice ? null : record,
    ...(row !== null && stored === undefined && !opts.choice
      ? { notice: `${who} had no launch record (it was started before profiles, or on another machine): it starts on the workspace default, ${describeLaunch(record)}, and keeps it from now on.` }
      : {}),
    // An architect held before its first start has no conversation for another choice to leave behind.
    ...(opts.choice && row !== null && !heldBeforeFirstStart(row) ? freshConversationOf(who, recorded, unreadable, record, config) : {}),
    ...(!opts.choice && opts.mode === 'start' && name === DEFAULT_ARCHITECT_NAME && recorded
      ? notDefaultOf(who, recorded, defaultLaunchRecord('architect', config))
      : {}),
  };
}

/**
 * R5: a chosen record on another harness than the row last ran: an unrecorded row ran the default,
 * an unreadable record's harness is unknown. Empty when the harness is the same, so the stored
 * conversation is resumed as before.
 */
function freshConversationOf(
  who: string,
  recorded: LaunchRecord | undefined,
  unreadable: string | null,
  chosen: LaunchRecord,
  config: Parameters<typeof defaultLaunchRecord>[1],
): { freshConversation?: string } {
  const next = runsOnHarness(chosen);
  if (unreadable !== null) {
    return { freshConversation: `${who}'s earlier launch record could not be read, so it starts a fresh conversation on harness ${next}.` };
  }
  const previous = runsOnHarness(recorded ?? defaultLaunchRecord('architect', config));
  if (previous === next) return {};
  return { freshConversation: `${who} moves from harness ${previous} to ${next}: a conversation cannot move between harnesses, so it starts a fresh one; the earlier one is still in ${previous}'s own records.` };
}

/** R5: `main`'s line when its record is not the current workspace default, naming how to switch. */
function notDefaultOf(who: string, recorded: LaunchRecord, current: LaunchRecord): { notDefault?: string } {
  const same = recorded.profile === current.profile
    && commandText(recorded.command) === commandText(current.command)
    && recorded.harness === current.harness;
  if (same) return {};
  return {
    notDefault: `${who} runs ${describeLaunch(recorded)}, which is not the workspace default (${describeLaunch(current)}). ` +
      'To switch it: `afx workspace stop`, then `afx workspace start --profile default`.',
  };
}

/**
 * R7: each of `workspacePath`'s architects as Tower serves them (`AgentLaunchFields`), by name, from
 * one read of its `architect` rows; the reader every list of architects uses (`liveArchitects`, the
 * workspace's terminals). An architect with no row is unrecorded. When the rows cannot be read,
 * every architect's fields say so, never unrecorded.
 */
export function architectLaunchFields(workspacePath: string): (name: string) => Required<AgentLaunchFields> {
  let byName: Map<string, StoredLaunch | undefined>;
  try {
    byName = new Map(getArchitects(workspacePath).map((row) => [row.name, row.launch]));
  } catch (err) {
    const fields = launchFieldsOf({ unreadable: `the architect rows could not be read: ${(err as Error).message}` });
    return () => fields;
  }
  return (name) => launchFieldsOf(byName.get(name));
}
