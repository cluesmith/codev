/**
 * Spec 2104: the copy state of a workspace moved from another machine with
 * `afx workspace export` / `afx workspace import`. Shared by the CLI, Tower and the
 * dashboard (#1189), so every surface names the original's Tower the same way.
 */

/**
 * The Tower a workspace was exported from, as the archive's manifest records it:
 * its Codev Cloud id and slug (both null when that Tower was not connected to Codev
 * Cloud) and the machine's hostname.
 */
export interface SourceTower {
  towerId: string | null;
  towerSlug: string | null;
  hostname: string;
}

/**
 * Where an imported architect or builder row came from: the source Tower and when the
 * archive was made (ISO 8601). Stored as JSON in the row's `imported_from` column, and
 * kept after cutover as the record of the row's origin.
 */
export interface ImportedFrom extends SourceTower {
  exportedAt: string;
}

/**
 * The `copyOf` field of `afx workspace list --json` and Tower's workspace APIs: the
 * original a workspace is a copy of, or null for a workspace that is not a copy (never
 * imported, or cut over).
 */
export type WorkspaceCopyOf = ImportedFrom;

/**
 * The one way every surface names the original's Tower: its slug, or
 * `<hostname> (not connected to Codev Cloud)` when it has none.
 */
export function formatSourceTower(source: SourceTower): string {
  return source.towerSlug ?? `${source.hostname} (not connected to Codev Cloud)`;
}

/**
 * The one wording of the copy label (spec C1): `copy of <tower> · not cut over`, where
 * `<tower>` is {@link formatSourceTower}.
 */
export function formatCopyLabel(copyOf: WorkspaceCopyOf): string {
  return `copy of ${formatSourceTower(copyOf)} · not cut over`;
}

/**
 * The label with the export time, as the listings, `afx status`, `afx workspace start` and the
 * dashboard show it (spec C1: they name the source Tower and the export time).
 */
export function formatCopyNotice(copyOf: WorkspaceCopyOf): string {
  return `${formatCopyLabel(copyOf)} (exported ${copyOf.exportedAt})`;
}

/** What `afx cron list` shows for each task of a copy (spec C2). */
export const COPY_CRON_HOLD = 'copy until cutover';
