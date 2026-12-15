/**
 * The machine's open decisions (Spec 2045), for `GET /api/machine/decisions` and the decisions fields of
 * `GET /api/machine`. Each running workspace's Decisions file, as the dashboard's Decisions tab parses
 * it, in one machine-scope read, so the landing page's Machine view never calls a workspace's own route.
 *
 * Both reads share one {@link DecisionsParseCache} per Tower process: a poll with nothing changed
 * resolves each configured path and stats each file, and neither reads nor parses one. Neither read
 * spawns a process or makes a network call. The questions and answers on the items (Spec 2209), and
 * each workspace's open requests (Spec 2269), are laid over this Tower's own read alone
 * ({@link withMachineThreads}), never over a peer's. So are the stuck terminals (Spec 2294,
 * {@link withMachineStuck}).
 */

import {
  DECISIONS_API,
  type MachineDecisionsOpen,
  type MachineDecisionsReport,
  type MachineRequestCounts,
  type MachineWorkspace,
  type OverviewAttention,
  type StuckTerminal,
} from '@cluesmith/codev-types';
import { openRequestCounts } from '../db/attention-thread.js';
import { getGlobalDb } from '../db/index.js';
import { getArchitects } from '../state.js';
import { DecisionsParseCache, type DecisionsFileRead } from './decisions/parse-cache.js';
import { recordedRequests, withItemThreads, type ThreadReader } from './decisions/thread.js';
import { getInstances } from './tower-instances.js';
import { getWorkspaceName, normalizeWorkspacePath } from './tower-utils.js';

/** A workspace as Tower lists it (the fields the decisions read uses). */
export interface MachineDecisionsWorkspaceSource {
  workspacePath: string;
  workspaceName: string;
  running: boolean;
}

/** What the decisions read reads, so tests can stand in for Tower. */
export interface MachineDecisionsSources {
  /** Every workspace Tower knows, running or not. */
  workspaces(): Promise<MachineDecisionsWorkspaceSource[]>;
  /** Each of `workspacePaths`' Decisions file; the cache keeps entries only for those in `known`. */
  decisions(workspacePaths: readonly string[], known: readonly string[]): Promise<DecisionsFileRead[]>;
  now(): Date;
}

/** The decisions read: each running workspace's Decisions file. Stopped workspaces are left out. */
export async function readMachineDecisions(sources: MachineDecisionsSources): Promise<MachineDecisionsReport> {
  const known = await sources.workspaces();
  const running = known.filter((w) => w.running);
  const reads = await sources.decisions(running.map((w) => w.workspacePath), known.map((w) => w.workspacePath));
  assertOneReadEach(reads, running.length);
  return {
    generatedAt: sources.now().toISOString(),
    decisionsApi: DECISIONS_API,
    workspaces: running.map((w, i) => ({ path: w.workspacePath, name: w.workspaceName, ...reads[i] })),
  };
}

/**
 * The decisions read with the questions and answers on each workspace's items (Spec 2209), and each
 * workspace's requests, open and tracked (Spec 2269), which need no Decisions file: one with `open: null`
 * carries them too.
 */
export function withMachineThreads(
  report: MachineDecisionsReport,
  threads: (workspacePath: string) => ThreadReader,
): MachineDecisionsReport {
  return {
    ...report,
    workspaces: report.workspaces.map((w) => {
      const reader = threads(w.path);
      return { ...w, open: w.open === null ? null : withItemThreads(w.open, reader), requests: recordedRequests(reader) };
    }),
  };
}

/**
 * The decisions read with each workspace's stuck terminals and the Machine Manager's record (Spec 2294),
 * judged together by `stuckIn` (`stuckInWorkspaces`). They need no Decisions file either.
 */
export async function withMachineStuck(
  report: MachineDecisionsReport,
  stuckIn: (workspacePaths: string[]) => Promise<{ stuck: StuckTerminal[][]; machineManager: StuckTerminal | null }>,
): Promise<MachineDecisionsReport> {
  const { stuck, machineManager } = await stuckIn(report.workspaces.map((w) => w.path));
  return {
    ...report,
    workspaces: report.workspaces.map((w, i) => ({ ...w, stuck: stuck[i] })),
    machineManagerStuck: machineManager,
  };
}

/** A decisions source answers each workspace asked about, in order; anything else is a bug, never a silent gap. */
export function assertOneReadEach(reads: readonly DecisionsFileRead[], asked: number): void {
  if (reads.length !== asked) {
    throw new Error(`the decisions source answered for ${reads.length} workspaces, not the ${asked} asked about`);
  }
}

/**
 * Items still waiting on the person's word: those under `## Open` with nothing written below their
 * `**Your word:**` line, of every kind, an item with a fault included (Spec 2209: the one count).
 */
export function unruledCount(open: MachineDecisionsOpen): number {
  return open.items.filter((item) => item.currentRuling === '').length;
}

/**
 * The workspace's open requests by whose turn it is (Spec 2269, Issue #2295), read when called: the
 * overview calls it only for a decisions file it could read, the machine report for every running
 * workspace. It throws when they cannot be read.
 */
export type RequestCounts = () => MachineRequestCounts;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Spec 2209: the overview's `attention` for one workspace's read: the waiting count, 0 with no file,
 * and null when the file cannot be read or whether there is one cannot be told, never a 0. With a
 * file, the count adds the requests waiting on the owner (Spec 2269), and those an architect is still
 * answering are counted apart (Issue #2295), since that is when the workspace's Attention tab, which
 * shows them, exists; requests that cannot be read make it null too.
 */
export function overviewAttention(read: DecisionsFileRead, requestCounts: RequestCounts): OverviewAttention | null {
  if (read.open !== null) {
    try {
      const { waiting, responding } = requestCounts();
      return { hasFile: true, waiting: unruledCount(read.open) + waiting, responding };
    } catch {
      return null;
    }
  }
  if (read.hasFile === false) return { hasFile: false, waiting: 0 };
  return null;
}

/**
 * The machine report's decisions fields (R12) for one workspace's read. A count adds the requests
 * waiting on the owner (Spec 2269); where there is no count (no file, or one that cannot be read) it
 * stays null with its reason, and requests that cannot be read make it null with theirs, given beside
 * the file's where both are missing. The requests'
 * own counts (Issue #2295) are given whatever the file, since the landing page lists a request of a
 * workspace with none; null when they cannot be read.
 */
export function machineWorkspaceDecisions(
  read: DecisionsFileRead,
  requestCounts: RequestCounts,
): Pick<MachineWorkspace, 'decisionsFile' | 'openDecisions' | 'openRequests' | 'decisionsReason'> {
  let openRequests: MachineRequestCounts | null = null;
  let requestsReason: string | null = null;
  try {
    openRequests = requestCounts();
  } catch (err) {
    requestsReason = `its requests could not be read: ${message(err)}`;
  }
  if (read.open) {
    const openDecisions = openRequests === null ? null : unruledCount(read.open) + openRequests.waiting;
    return { decisionsFile: true, openDecisions, openRequests, decisionsReason: requestsReason };
  }
  const fileReason = read.hasFile === false ? `there is no Decisions file at ${read.filePath}` : read.reason ?? 'no reason given';
  const decisionsReason = requestsReason === null ? fileReason : `${fileReason}; ${requestsReason}`;
  return { decisionsFile: read.hasFile, openDecisions: null, openRequests, decisionsReason };
}

/** The one parse cache of this Tower process, shared by `/api/machine` and `/api/machine/decisions`. */
const towerDecisionsCache = new DecisionsParseCache();

/**
 * The running workspaces' Decisions files for the machine report, from Tower's cache, which keeps
 * entries for those alone: a stopped workspace's file is not read (Issue #2156).
 */
export function towerRunningDecisions(runningPaths: readonly string[]): Promise<DecisionsFileRead[]> {
  return towerDecisionsCache.readMany(runningPaths, runningPaths);
}

/**
 * Spec 2296: the running workspaces' Decisions files for Tower's comparison of their Attention lists, from
 * the same cache. An unchanged file is neither read nor parsed, one with a time-only stamp included, since
 * the comparison uses no instant from a file.
 */
export function towerDecisionsToCompare(runningPaths: readonly string[]): Promise<DecisionsFileRead[]> {
  return towerDecisionsCache.readMany(runningPaths, runningPaths, { anyDay: true });
}

/**
 * Spec 2209: one running workspace's `attention`, for its overview, from the same parse cache as the
 * machine reads: an unchanged file costs a stat, and is not read again.
 */
export async function towerWorkspaceAttention(workspacePath: string): Promise<OverviewAttention | null> {
  return overviewAttention(await towerDecisionsCache.readOne(workspacePath), () => towerRequestCounts(workspacePath));
}

/**
 * Spec 2209: a workspace's questions and answers (and Spec 2269 requests) in Tower's records, and the
 * architects who may be asked. Every reader of them keys the workspace here, so a respelled path
 * reads the same records.
 */
export function towerThreadReader(workspacePath: string): ThreadReader {
  return {
    db: getGlobalDb(),
    workspacePath: normalizeWorkspacePath(workspacePath),
    architects: () => getArchitects(workspacePath).map((architect) => architect.name),
    workspaceName: () => getWorkspaceName(workspacePath),
  };
}

/** A workspace's open requests by whose turn it is (Spec 2269, Issue #2295), in Tower's records. */
export function towerRequestCounts(workspacePath: string): MachineRequestCounts {
  const reader = towerThreadReader(workspacePath);
  return openRequestCounts(reader.db, reader.workspacePath);
}

/** Tower's workspaces and its parse cache, as the decisions read reads them. */
export function towerMachineDecisionsSources(): MachineDecisionsSources {
  return {
    workspaces: () => getInstances(),
    decisions: (workspacePaths, known) => towerDecisionsCache.readMany(workspacePaths, known),
    now: () => new Date(),
  };
}
