/**
 * Spec 2178: the architects of a workspace that are on record and not running because they have yet
 * to start on their launch, and what each waits for. One reader for every list of architects
 * (`afx status`, `afx workspace list`, the dashboard, VS Code, the machine page), so such an
 * architect never reads as a running or a dead one.
 *
 * - Held: the sign-in gate holds its start until its harness signs in.
 * - Not held: its row has a record and no terminal. Its start was held, and Tower restarted or the
 *   workspace stopped since. `afx workspace start` starts it.
 */

import type { ArchitectNotStarted } from '@cluesmith/codev-types';
import { getArchitects } from '../state.js';
import type { ArchitectState } from '../types.js';
import { heldLaunchWords, isLaunchRecord, launchNotStarted, notStartedWords } from '../utils/launch-profiles.js';
import { signInGate } from './sign-in-gate.js';

/**
 * `workspacePath`'s architects that have yet to start, as registered (`main` first). `isRunning` is whether the
 * caller's own list shows one as running, which is then left out here. Rows that cannot be read
 * leave none, as an architect without a record does: there is nothing to say of either.
 */
export function architectsNotStarted(workspacePath: string, isRunning: (name: string) => boolean): ArchitectNotStarted[] {
  let rows: ArchitectState[];
  try {
    rows = getArchitects(workspacePath);
  } catch {
    return [];
  }
  const heldOn = new Map((signInGate()?.heldStarts(workspacePath) ?? []).map((h) => [h.agent, h.harness]));
  return rows.flatMap((row): ArchitectNotStarted[] => {
    const { name, launch } = row;
    if (isRunning(name)) return [];
    const harness = heldOn.get(name);
    if (harness !== undefined && launch !== undefined && isLaunchRecord(launch)) {
      return [{ name, words: heldLaunchWords(launch, harness) }];
    }
    const waits = launchNotStarted(row);
    return waits === null ? [] : [{ name, words: notStartedWords(waits) }];
  });
}
