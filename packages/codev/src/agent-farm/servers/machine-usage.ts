/**
 * Spec 2093 (R10): the usage read, `GET /api/machine/usage`. The machine's load over the last 24 h
 * (`LoadHistory`), and the owner's tokens, time and quota.
 *
 * Machine scope, behind the key like the other `/api/machine/*` reads, and answered through Codev
 * Cloud's tunnel as they are. Its figures are the owner's own, so they are served here only, never
 * on `GET /api/machine`, which `afx machine` and the Machine Manager read. The read serves what the background
 * readers last found, and asking is what lets the quota readers run (R7b: never in the background,
 * only while someone has the Overview open). The owner's minutes are worked out on the read, from
 * `owner_input_blocks` (at most 25 h of 6-minute blocks) and the counts still in memory.
 *
 * The tokens are the session-token reader's last figures (`session-tokens/reader.ts`, refreshed in
 * the background every 2 minutes), attributed to the workspaces Tower lists as each read asks.
 *
 * Under a test without a fixture usage home (R11), the usage is null and says why, and nothing is
 * read, called or spawned for it.
 */

import type {
  MachineHarnessQuota,
  MachineLoadHistory,
  MachineTokenSource,
  MachineUsage,
  MachineUsageReport,
  MachineUsageRow,
} from '@cluesmith/codev-types';
import { usageWindow } from '../lib/usage-window.js';
import { loadHistoryReport } from './load-history.js';
import { ownerTimeReport, type OwnerTimeReport } from './owner-time.js';
import { towerQuotaReaders, type QuotaDeps } from './quota/index.js';
import { resolveUsageHome } from './quota/usage-home.js';
import type { TokenCounts } from './session-tokens/counts.js';
import { SESSION_TOKENS_NOT_RUNNING, sessionTokensReport, type SessionTokensReport } from './session-tokens/reader.js';
import { harnessSnapshot } from './machine-status.js';
import { getListedWorkspacePaths } from './tower-instances.js';
import { timeReportingStatus } from './time-report.js';

/** Why Gemini's tokens are not counted. */
export const GEMINI_TOKENS_REASON = 'Gemini keeps no session records Codev can read';
/** Why OpenCode's tokens are not counted. */
export const OPENCODE_TOKENS_REASON = "OpenCode's session records are not read in this release";

/** What the usage read is built from, so tests can stand in for the readers. */
export interface MachineUsageSources {
  /** Epoch ms. */
  now(): number;
  load(): MachineLoadHistory;
  /** The owner's usage, or null with the reason it is not read. */
  usage(): { usage: MachineUsage; reason: null } | { usage: null; reason: string };
}

export function readMachineUsage(sources: MachineUsageSources): MachineUsageReport {
  const { usage, reason } = sources.usage();
  return {
    generatedAt: new Date(sources.now()).toISOString(),
    load: sources.load(),
    usage,
    usageReason: reason,
  };
}

/** The token sources' states and each workspace's sums, as the session-token reader reports them. */
export interface TokensInput {
  /** The reader's report; null when it is not running. */
  report: SessionTokensReport | null;
  /** OpenCode is installed: the note then says its records are not read. */
  opencodeInstalled: boolean;
}

/** R3's column state from the sources Codev reads: Claude and Codex. */
function tokensState(sources: readonly MachineTokenSource[]): MachineUsage['tokens']['state'] {
  const read = sources.filter((s) => s.harness === 'claude' || s.harness === 'codex');
  if (read.some((s) => s.state === 'reading')) return 'reading';
  const known = read.filter((s) => s.state === 'read').length;
  if (known === read.length) return 'read';
  return known === 0 ? 'unreadable' : 'partial';
}

function tokensOf(input: TokensInput): { tokens: MachineUsage['tokens']; rows: SessionTokensReport['rows'] } {
  const read: MachineTokenSource[] = input.report === null
    ? (['claude', 'codex'] as const).map((harness) => ({ harness, state: 'unreadable', reason: SESSION_TOKENS_NOT_RUNNING }))
    : input.report.sources.map(({ harness, state, reason }) => ({ harness, state, reason }));
  const sources: MachineTokenSource[] = [
    ...read,
    { harness: 'gemini', state: 'not-recorded', reason: GEMINI_TOKENS_REASON },
    ...(input.opencodeInstalled ? [{ harness: 'opencode' as const, state: 'not-recorded' as const, reason: OPENCODE_TOKENS_REASON }] : []),
  ];
  const asOf = input.report?.asOf ?? null;
  return {
    tokens: { state: tokensState(sources), asOf: asOf === null ? null : new Date(asOf).toISOString(), sources },
    rows: input.report?.rows ?? new Map(),
  };
}

const hasTokens = (counts: TokenCounts) => counts.input > 0 || counts.cachedInput > 0 || counts.output > 0;

/**
 * The usage: quota, the owner's time and the tokens. A row for each workspace with minutes or
 * tokens in the window (path null: in no workspace), with each read source's sums.
 */
export function usageOf(now: number, time: OwnerTimeReport, quota: MachineHarnessQuota[], tokensInput: TokensInput): MachineUsage {
  const window = usageWindow(now);
  const { tokens, rows: tokenRows } = tokensOf(tokensInput);
  const byPath = new Map<string | null, MachineUsageRow>();
  const rowOf = (path: string | null): MachineUsageRow => {
    let row = byPath.get(path);
    if (!row) {
      row = { path, tokens: [], minutes: 0 };
      byPath.set(path, row);
    }
    return row;
  };
  for (const { path, minutes } of time.minutes) {
    if (minutes > 0) rowOf(path).minutes += minutes;
  }
  for (const [path, sums] of tokenRows) {
    for (const harness of ['claude', 'codex'] as const) {
      const counts = sums[harness];
      if (counts && hasTokens(counts)) rowOf(path).tokens.push({ harness, ...counts });
    }
  }
  return {
    windowStart: new Date(window.start).toISOString(),
    windowEnd: new Date(window.end).toISOString(),
    rows: [...byPath.values()],
    tokens,
    time: time.time,
    quota,
  };
}

/** Tower's readers. */
export function towerMachineUsageSources(log?: QuotaDeps['log']): MachineUsageSources {
  const now = () => Date.now();
  return {
    now,
    load: () => loadHistoryReport(),
    usage: () => {
      const home = resolveUsageHome();
      if (home.kind === 'off') return { usage: null, reason: home.reason };
      const quota = towerQuotaReaders(home.paths, log).readers.ask();
      const at = now();
      const tokens: TokensInput = {
        report: sessionTokensReport(getListedWorkspacePaths(), at),
        opencodeInstalled: harnessSnapshot().some((h) => h.name === 'opencode' && h.installed === true),
      };
      const time = ownerTimeReport(at);
      // Issue #2113: while the owner reports their time to Codev Cloud, the Overview says so.
      time.time = { ...time.time, reporting: timeReportingStatus() };
      return { usage: usageOf(at, time, quota, tokens), reason: null };
    },
  };
}
