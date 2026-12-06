/**
 * Spec 2093 (R10): the usage read, `GET /api/site/usage`. The machine's load over the last 24 h
 * (`LoadHistory`), and the owner's tokens, time and quota.
 *
 * Machine scope, behind the key like the other `/api/site/*` reads, and answered through Codev
 * Cloud's tunnel as they are. Its figures are the owner's own, so they are served here only, never
 * on `GET /api/site`, which `afx site` and the Site Manager read. Every figure is computed off the
 * request path: the read serves what the background readers last found.
 *
 * This build serves the load alone. The owner's usage is null and says so (`usageReason`) until its
 * readers exist.
 */

import type { SiteLoadHistory, SiteUsage, SiteUsageReport } from '@cluesmith/codev-types';
import { loadHistoryReport } from './load-history.js';

/** Why `usage` is null in this build. */
export const USAGE_NOT_READ_BY_THIS_BUILD = 'not read by this build';

/** What the usage read is built from, so tests can stand in for the readers. */
export interface SiteUsageSources {
  /** Epoch ms. */
  now(): number;
  load(): SiteLoadHistory;
  /** The owner's usage, or null with the reason it is not read. */
  usage(): { usage: SiteUsage; reason: null } | { usage: null; reason: string };
}

export function readSiteUsage(sources: SiteUsageSources): SiteUsageReport {
  const { usage, reason } = sources.usage();
  return {
    generatedAt: new Date(sources.now()).toISOString(),
    load: sources.load(),
    usage,
    usageReason: reason,
  };
}

/** Tower's own readers. */
export function towerSiteUsageSources(): SiteUsageSources {
  return {
    now: () => Date.now(),
    load: () => loadHistoryReport(),
    usage: () => ({ usage: null, reason: USAGE_NOT_READ_BY_THIS_BUILD }),
  };
}
