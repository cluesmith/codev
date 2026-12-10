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

import { loadConfig } from '../../lib/config.js';
import { getArchitectByName } from '../state.js';
import type { ArchitectState } from '../types.js';
import { DEFAULT_ARCHITECT_NAME } from '../utils/architect-name.js';
import type { HarnessProvider } from '../utils/harness.js';
import {
  defaultLaunchRecord,
  describeLaunch,
  isLaunchRecord,
  recordedProvider,
  type LaunchRecord,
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
  /** The words to run: the program, then its arguments. */
  argv: string[];
  /**
   * The record the row keeps, written in the same statement as the row at this start. Null when
   * the row could not be read: the write then leaves whatever record it holds as it is.
   */
  store: LaunchRecord | null;
  /** R6's one line, for an older row that had no record. */
  notice?: string;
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

/** The way to choose an architect's launch again, for a refusal to name. */
export function rechooseWords(name: string): string {
  return name === DEFAULT_ARCHITECT_NAME
    ? 'choose again: stop the workspace, then `afx workspace start --profile <name>`'
    : `choose again: \`afx workspace remove-architect ${name}\`, then \`afx workspace add-architect --name ${name} --profile <name>\``;
}

/** How a recorded command is run: an array as written, a `default` text split on whitespace as Tower always has. */
function argvOf(command: string[] | string): string[] {
  return Array.isArray(command) ? [...command] : command.split(/\s+/);
}

/**
 * Resolve architect `name` of `workspacePath` from its row.
 *
 * `mode` is what the caller does with a row that cannot be read (global.db unreadable): a `start`
 * treats it as no record, as the session-id read beside it does, and logs it; a `relaunch` (the
 * re-bake at a Tower restart or reconnect) refuses, so it never re-arms the default over a
 * recorded agent. `row` is the row when the caller has already read it.
 *
 * Throws `ArchitectLaunchRefusedError` (an unreadable record), `RetiredHarnessError` or
 * `LaunchHarnessGoneError` (its harness can no longer run); a config that cannot be loaded
 * throws as the load does.
 */
export function architectLaunchFor(
  workspacePath: string,
  name: string,
  opts: { mode: 'start' | 'relaunch'; log?: LogFn; row?: ArchitectState | null },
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
      opts.log?.('WARN', `${who}'s launch record could not be read (${why}); starting it on the workspace default without recording it`);
      row = null;
      readFailed = true;
    }
  }

  const stored = row?.launch;
  if (stored !== undefined && !isLaunchRecord(stored)) {
    throw new ArchitectLaunchRefusedError(
      `${who} has a launch record that cannot be read (${stored.unreadable}). It is not started on the default in its place; ${rechooseWords(name)}.`,
    );
  }

  const config = loadConfig(workspacePath);
  const record = stored ?? defaultLaunchRecord('architect', config);
  const stub = process.env.TOWER_ARCHITECT_CMD;
  // The stub replaces a default's command with its harness resolved as today (`shell.architectHarness`,
  // else detected from the stub); it is never what the row records.
  const running = stub && record.profile === 'default' ? defaultLaunchRecord('architect', config, stub) : record;
  const rechoose = rechooseWords(name);
  const provider = recordedProvider(running, config.harness, who, rechoose);

  return {
    spec: {
      record: running,
      provider,
      currentProvider: () => recordedProvider(running, loadConfig(workspacePath).harness, who, rechoose),
    },
    argv: argvOf(running.command),
    store: readFailed ? null : record,
    ...(row !== null && stored === undefined
      ? { notice: `${who} had no launch record (it was started before profiles): it starts on the workspace default, ${describeLaunch(record)}, and keeps it from now on.` }
      : {}),
  };
}
