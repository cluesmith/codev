/**
 * Spec 2104 (C4, C5): what Codev says about a builder that came by import while its workspace is
 * still a copy. Its original may still be running on the source Tower, so a send to it with no
 * live terminal is refused rather than held (C5), and resuming it first says so (C4).
 */

import { formatSourceTower } from '@cluesmith/codev-types';
import type { ImportedBuilderOfCopy } from '../../state.js';

/**
 * The command that resumes the builder: `afx spawn` takes the builder's issue, not its id. A
 * builder with no issue is named by its id, as the spec words it.
 */
export function resumeCommandFor(builderId: string, imported: ImportedBuilderOfCopy): string {
  return `afx spawn ${imported.issueNumber ?? builderId} --resume`;
}

/** C5: why a send to the builder is refused while it has no live terminal. */
export function stoppedImportedBuilderText(builderId: string, imported: ImportedBuilderOfCopy): string {
  const { importedFrom } = imported;
  return (
    `${builderId} is stopped on this Tower. It came by import from ${formatSourceTower(importedFrom)} ` +
    `(exported ${importedFrom.exportedAt}), where its original may still be running. ` +
    `Resume it here with: ${resumeCommandFor(builderId, imported)}`
  );
}

/** C4: what `afx spawn --resume` prints before resuming the builder, and then it goes on. */
export function resumeCopyWarningText(builderId: string, imported: ImportedBuilderOfCopy): string {
  const tower = formatSourceTower(imported.importedFrom);
  return (
    `${builderId} came by import from ${tower} (exported ${imported.importedFrom.exportedAt}), and this workspace ` +
    `is still a copy: its original may still be running on ${tower}. Two builders on one branch will conflict.`
  );
}
