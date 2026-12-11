/**
 * Spec 2178 (R5, R11): what import does with the builders' launch records it extracted. Each is a
 * file in a worktree, so it travels with the folder. A default's names the source machine's
 * `shell.builder`, so it is disowned: that builder is unrecorded here, as an imported default
 * architect is, and starts on this machine's default. A profile's or one-off's is kept, and is
 * checked when it starts here; so is one that cannot be read, which refuses here as it did there.
 */

import path from 'node:path';
import { BUILDER_LAUNCH_FILE, disownDefaultRecord } from '../../utils/builder-launch-record.js';
import type { ValidatedEntry } from '../workspace-archive/reader.js';

/**
 * Disown the default records among `entries`, extracted into `workspacePath`. A record that
 * travelled as a link is left alone: an archive's link may point anywhere.
 */
export function disownDefaultBuilderRecords(
  workspacePath: string,
  entries: readonly Pick<ValidatedEntry, 'part' | 'type' | 'relPath'>[],
): void {
  for (const { part, type, relPath } of entries) {
    if (part !== 'workspace' || type !== 'file') continue;
    const [folder, name, file, ...deeper] = relPath.split('/');
    if (folder !== '.builders' || file !== BUILDER_LAUNCH_FILE || deeper.length > 0) continue;
    disownDefaultRecord(path.join(workspacePath, folder, name));
  }
}
