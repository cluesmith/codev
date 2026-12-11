/**
 * Signalling a process a `terminal_sessions` row recorded (Issue #2221).
 *
 * A recorded process id is only a number: after a reboot, or once ids have been reused, it can
 * belong to anything, another Tower's live session included. So the reconcile's one way to signal
 * a recorded id is `signalRecordedProcess`, which first identifies the process running under it
 * and signals it only when it is positively the one recorded. There is no fallback that signals
 * anyway.
 */

import { processes } from '../../lib/platform/processes.js';
import { isShellperOnSocket } from '../../terminal/shellper-cmdline.js';
import { startTimeMatches } from './shellper-husk-sweep.js';
import type { DbTerminalSession } from './tower-types.js';

/** How long reading the process table may take before the process counts as unidentified. */
const PROCESS_TABLE_LIMIT_MS = 10_000;

/**
 * What became of a recorded process.
 * - `signaled`: it runs, is the one recorded, and was sent SIGTERM.
 * - `gone`: no process has the id.
 * - `reused`: the id is proven to belong to a process started at another time; never signalled.
 * - `unconfirmed`: a process has the id and could not be identified; never signalled.
 */
export type RecordedProcessOutcome =
  | { outcome: 'signaled' }
  | { outcome: 'gone' }
  | { outcome: 'reused'; reason: string }
  | { outcome: 'unconfirmed'; reason: string };

const NOT_ITS_SHELLPER = 'it is not running this session\'s shellper';

/** A verdict on the process running under a recorded id, before any signal. */
type Identity = { outcome: 'identified' } | Exclude<RecordedProcessOutcome, { outcome: 'signaled' }>;

/** Whether any process this user may signal has `pid` (`processExists` is in a module that imports this one). */
function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** When the row was written, epoch ms; null when it does not say (exported for tests). SQLite's `datetime('now')` is UTC with no zone. */
export function rowWrittenAt(row: Pick<DbTerminalSession, 'created_at'>): number | null {
  const text = row.created_at ?? '';
  const written = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  return Number.isNaN(written) ? null : written;
}

/**
 * The row's shellper: it runs the shellper program for the row's own socket (#2201: by what it
 * runs, never by a name on its command line), and started when the row says it did, where the row
 * says. The socket is the session's own, so another Tower's shellper is not taken for this one.
 * Only a process that differs in both is proven to be another; where one agrees and the other
 * does not, the evidence conflicts and nothing is proven.
 */
async function identifyShellper(row: DbTerminalSession, pid: number): Promise<Identity> {
  const census = await processes().strictCensus(PROCESS_TABLE_LIMIT_MS);
  const running = census.find((entry) => entry.pid === pid);
  if (!running) return { outcome: 'gone' };
  const isShellper = row.shellper_socket !== null && isShellperOnSocket(running, row.shellper_socket);
  const recorded = row.shellper_start_time;
  if (recorded === null) {
    return isShellper ? { outcome: 'identified' } : { outcome: 'unconfirmed', reason: NOT_ITS_SHELLPER };
  }
  // Read last, so it is as close to the signal as it can be.
  const started = await processes().startTimeLookup(census)(pid);
  const startMatches = startTimeMatches(started, recorded);
  if (isShellper && startMatches) return { outcome: 'identified' };
  if (isShellper) return { outcome: 'unconfirmed', reason: 'its start time is not confirmed to be the recorded one' };
  if (started !== null && !startMatches) return { outcome: 'reused', reason: 'it started at another time' };
  return { outcome: 'unconfirmed', reason: NOT_ITS_SHELLPER };
}

/**
 * A terminal's own process, with no shellper. The row does not record when it started, but it was
 * written as the process started, so the two times match within the start-time tolerance, and a
 * process that took the id since started later. The launch command the row records is no help: it
 * is often a script or a wrapper that has become another program.
 */
async function identifyTerminalProcess(row: DbTerminalSession, pid: number): Promise<Identity> {
  const written = rowWrittenAt(row);
  if (written === null) return { outcome: 'unconfirmed', reason: 'the row does not say when it was written' };
  const census = await processes().strictCensus(PROCESS_TABLE_LIMIT_MS);
  if (!census.some((entry) => entry.pid === pid)) return { outcome: 'gone' };
  const started = await processes().startTimeLookup(census)(pid);
  if (startTimeMatches(started, written)) return { outcome: 'identified' };
  if (started === null) return { outcome: 'unconfirmed', reason: 'its start time could not be read' };
  if (started > written) return { outcome: 'reused', reason: 'it started after the row was written' };
  return { outcome: 'unconfirmed', reason: 'it started well before the row was written' };
}

/**
 * SIGTERM the process `row` recorded as `pid` (its `shellper_pid` or its `pid`), only if the
 * process running under that id is positively the one recorded; otherwise say why not.
 */
export async function signalRecordedProcess(row: DbTerminalSession, pid: number | null): Promise<RecordedProcessOutcome> {
  // 0 and negative ids address groups of processes, and 1 is the system's own.
  if (pid === null || !Number.isInteger(pid) || pid <= 1 || !pidExists(pid)) return { outcome: 'gone' };
  if (pid === process.pid) return { outcome: 'unconfirmed', reason: 'it is this Tower' };

  let identity: Identity;
  try {
    identity = pid === row.shellper_pid ? await identifyShellper(row, pid) : await identifyTerminalProcess(row, pid);
  } catch (err) {
    return { outcome: 'unconfirmed', reason: `the process table could not be read: ${(err as Error).message}` };
  }
  if (identity.outcome !== 'identified') return identity;

  try {
    process.kill(pid, 'SIGTERM');
    return { outcome: 'signaled' };
  } catch {
    return { outcome: 'gone' }; // It exited since it was identified.
  }
}
