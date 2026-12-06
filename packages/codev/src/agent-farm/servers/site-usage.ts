/**
 * Spec 2093 (R10): the usage read, `GET /api/site/usage`. The machine's load over the last 24 h
 * (`LoadHistory`), and the owner's tokens, time and quota.
 *
 * Machine scope, behind the key like the other `/api/site/*` reads, and answered through Codev
 * Cloud's tunnel as they are. Its figures are the owner's own, so they are served here only, never
 * on `GET /api/site`, which `afx site` and the Site Manager read. The read serves what the background
 * readers last found, and asking is what lets the quota readers run (R7b: never in the background,
 * only while someone has the Overview open). The owner's minutes are worked out on the read, from
 * `owner_input_blocks` (at most 25 h of 6-minute blocks) and the counts still in memory.
 *
 * Under a test without a fixture usage home (R11), the usage is null and says why, and nothing is
 * read, called or spawned for it. This build reads quota and the owner's time; tokens are not read
 * yet, and say so.
 */

import type { SiteHarnessQuota, SiteLoadHistory, SiteUsage, SiteUsageReport } from '@cluesmith/codev-types';
import { usageWindow } from '../lib/usage-window.js';
import { loadHistoryReport } from './load-history.js';
import { ownerTimeReport, type OwnerTimeReport } from './owner-time.js';
import { towerQuotaReaders, type QuotaDeps } from './quota/index.js';
import { resolveUsageHome } from './quota/usage-home.js';

/** Why tokens are not known in this build. */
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

/**
 * The usage this build serves: quota and the owner's time read, tokens not read yet. A row for each
 * workspace with minutes in the window (path null: in no workspace).
 */
export function usageOf(now: number, time: OwnerTimeReport, quota: SiteHarnessQuota[]): SiteUsage {
  const window = usageWindow(now);
  const notRead = { state: 'unreadable' as const, reason: USAGE_NOT_READ_BY_THIS_BUILD };
  return {
    windowStart: new Date(window.start).toISOString(),
    windowEnd: new Date(window.end).toISOString(),
    rows: time.minutes.map(({ path, minutes }) => ({ path, tokens: [], minutes })),
    tokens: {
      state: 'unreadable',
      asOf: null,
      sources: (['claude', 'codex', 'gemini', 'opencode'] as const).map((harness) => ({ harness, ...notRead })),
    },
    time: time.time,
    quota,
  };
}

/** Tower's readers. */
export function towerSiteUsageSources(log?: QuotaDeps['log']): SiteUsageSources {
  const now = () => Date.now();
  return {
    now,
    load: () => loadHistoryReport(),
    usage: () => {
      const home = resolveUsageHome();
      if (home.kind === 'off') return { usage: null, reason: home.reason };
      const quota = towerQuotaReaders(home.paths, log).readers.ask();
      const at = now();
      return { usage: usageOf(at, ownerTimeReport(at), quota), reason: null };
    },
  };
}
