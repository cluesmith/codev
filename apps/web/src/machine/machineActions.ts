/**
 * Issue #2061: the words of the Workspaces tab's two actions, Add and Stop, and how a stop is judged
 * seen. Pure: no React, no DOM.
 *
 * A stop is reported only once an agents read that began after Tower answered shows the workspace
 * stopped; until then the row says "Stopping…", and a read that still shows it running, or that
 * failed, is said on the row.
 */

import type { MachineAgentsReport } from '@cluesmith/codev-types';
import type { ReadSnapshot } from './machineReads.js';

function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * "Stop alpha? Its 2 architects and 3 builders stop.": the row's own counts, a part that is zero
 * left out, and no second sentence when both are.
 */
export function stopQuestion(name: string, architects: number, builders: number): string {
  const parts = [
    ...(architects > 0 ? [counted(architects, 'architect', 'architects')] : []),
    ...(builders > 0 ? [counted(builders, 'builder', 'builders')] : []),
  ];
  if (parts.length === 0) return `Stop ${name}?`;
  const single = parts.length === 1 && (architects === 1 || builders === 1);
  return `Stop ${name}? Its ${parts.join(' and ')} ${single ? 'stops' : 'stop'}.`;
}

/** The row's line when Tower refused the stop. */
export function stopRefusedText(reason: string): string {
  return `Could not stop it: ${reason}`;
}

/** The row's line when Tower answered the stop but the next read still shows the workspace running. */
export const STOP_NOT_SEEN_TEXT = 'Tower answered the stop, but the next read still shows it running.';

/** The row's line when Tower answered the stop but the next read failed, so the stop was not seen. */
export function stopUnreadText(reason: string): string {
  return `Tower answered the stop, but the next read failed, so it is not seen stopped: ${reason}`;
}

/** The Add form's line when Tower refused the directory. */
export function addRefusedText(reason: string): string {
  return `Could not add it: ${reason}`;
}

/**
 * The Add form's line when Tower added the directory but its answer did not name the workspace:
 * the add happened, so this says so rather than refusing it; its row shows once a read lists it.
 */
export const ADDED_UNNAMED_TEXT = 'Tower added it, but its answer did not name it, so its row is not opened here.';

/** The added row's note, for the visit, when Tower adopted the directory first. */
export const ADOPTED_TEXT = "Adopted: Codev's files were added to it.";

/**
 * What the row says of a stop Tower answered, from the first agents read begun after the answer:
 * null when that read shows the workspace at `path` (its key) not running; otherwise the line.
 */
export function stopSeenProblem(agents: ReadSnapshot<MachineAgentsReport>, path: string): string | null {
  if (agents.failure !== null) return stopUnreadText(agents.failure.reason);
  if (agents.data === null) return stopUnreadText('no read has answered');
  return agents.data.workspaces.some((ws) => ws.path === path && ws.running) ? STOP_NOT_SEEN_TEXT : null;
}
