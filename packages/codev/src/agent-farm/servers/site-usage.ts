/**
 * Spec 2093 (R10): the usage read, `GET /api/site/usage`. The machine's load over the last 24 h
 * (`LoadHistory`), and the owner's tokens, time and quota.
 *
 * Machine scope, behind the key like the other `/api/site/*` reads, and answered through Codev
 * Cloud's tunnel as they are. Its figures are the owner's own, so they are served here only, never
 * on `GET /api/site`, which `afx site` and the Site Manager read. Every figure is computed off the
 * request path: the read serves what the background readers last found, and asking is what lets the
 * quota readers run (R7b: never in the background, only while someone has the Overview open).
 *
 * Under a test without a fixture usage home (R11), the usage is null and says why, and nothing is
 * read, called or spawned for it. This build reads quota; tokens and time are not read yet, and say so.
 */

import type { SiteHarnessQuota, SiteLoadHistory, SiteUsage, SiteUsageReport } from '@cluesmith/codev-types';
import { loadHistoryReport } from './load-history.js';
import { towerQuotaReaders, type QuotaDeps } from './quota/index.js';
import { resolveUsageHome } from './quota/usage-home.js';

/** Why tokens and time are not known in this build. */
export const USAGE_NOT_READ_BY_THIS_BUILD = 'not read by this build';

/** The window's blocks (R4): 6 minutes each, aligned to the epoch. */
export const USAGE_BLOCK_MS = 6 * 60 * 1000;
/** The window: the 240 most recent blocks, the one in progress included. */
export const USAGE_WINDOW_BLOCKS = 240;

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

/** The window ending at `now`: it starts on a block boundary 239 blocks before the current one. */
export function usageWindow(now: number): { start: number; end: number } {
  const current = Math.floor(now / USAGE_BLOCK_MS) * USAGE_BLOCK_MS;
  return { start: current - (USAGE_WINDOW_BLOCKS - 1) * USAGE_BLOCK_MS, end: now };
}

/** The usage this build serves: quota read, tokens and time not read yet. */
export function usageWithQuota(now: number, quota: SiteHarnessQuota[]): SiteUsage {
  const window = usageWindow(now);
  const notRead = { state: 'unreadable' as const, reason: USAGE_NOT_READ_BY_THIS_BUILD };
  return {
    windowStart: new Date(window.start).toISOString(),
    windowEnd: new Date(window.end).toISOString(),
    rows: [],
    tokens: {
      state: 'unreadable',
      asOf: null,
      sources: (['claude', 'codex', 'gemini', 'opencode'] as const).map((harness) => ({ harness, ...notRead })),
    },
    time: { state: 'unreadable', since: null, reason: USAGE_NOT_READ_BY_THIS_BUILD },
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
      return { usage: usageWithQuota(now(), quota), reason: null };
    },
  };
}
