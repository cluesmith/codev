/**
 * Tower notices what changes on the Attention page, whether or not a page is open (Spec 2296): every
 * {@link ATTENTION_TICK_MS} it compares each running workspace's list with the one before and keeps the
 * differences in its database (`attention_changes`), from which the Machine Manager is told (`tell.ts`). When
 * it has not been listening for a while, the person is told that (`not-listening.ts`).
 *
 * - The lists are read with the page's own functions, so the page and the comparison cannot disagree.
 * - Items are compared once the Decisions file has been the same in two reads in a row, so a file caught
 *   half-written is not taken for items closing and opening. Requests are in the database and need no
 *   second read. Stuck items (Spec 2294) are compared every third tick, from #2294's one judgment over
 *   what Tower holds in memory.
 * - What was last compared is in the database, so changes made while Tower was down, or while a workspace
 *   was stopped, are found by the next comparison. A stopped workspace is not read.
 * - It runs while the Machine Manager's state is not `off` and `machineManager.attentionChanges` is not
 *   false. Paused, it loses nothing: the next comparison finds the difference.
 * - With nothing changed it starts no process, makes no network call, and reads no file whose date and size
 *   are the same. The running workspaces come from Tower's memory, never from a read that could reconnect a
 *   session.
 */

import type Database from 'better-sqlite3';
import type { MachineManagerStateName, StuckTerminal } from '@cluesmith/codev-types';
import { pruneToldChanges, readSeen, recordComparison } from '../../db/attention-changes.js';
import { iceNow } from '../../db/attention-ice.js';
import { openRequestCounts } from '../../db/attention-thread.js';
import { getGlobalDb } from '../../db/index.js';
import { towerNotificationStands } from '../../db/notifications.js';
import type { DecisionsFileRead } from '../decisions/parse-cache.js';
import { recordedRequests, withItemThreads, type ThreadReader } from '../decisions/thread.js';
import { assertOneReadEach, towerDecisionsToCompare, towerThreadReader, unruledCount } from '../machine-decisions.js';
import { machineManagerPresence } from '../machine-manager-presence.js';
import { notificationService } from '../notifications.js';
import { runningWorkspacePaths } from '../tower-messages.js';
import { compareAttention, compareStuck } from './compare.js';
import type { WaitingNow } from './message.js';
import { NotListening } from './not-listening.js';
import { readNotificationRules } from './rules.js';
import { AttentionChangesSettingReader, type AttentionChangesSetting } from './settings.js';
import { MAX_ATTENTION_REASON, fileReadDigest, itemEntries, requestEntries, type AttentionEntries, type AttentionFile } from './snapshot.js';
import { AttentionTeller, towerAttentionTellerDeps } from './tell.js';
import { machineManagerHome } from '../../utils/machine-manager-home.js';
import { oneLine } from '../../utils/one-line.js';

/** How often the running workspaces' lists are compared. */
export const ATTENTION_TICK_MS = 5_000;
/** How often changes told long ago are deleted. */
export const ATTENTION_PRUNE_MS = 60 * 60 * 1000;
/** Stuck items are compared on every this many ticks: every 15 s. */
export const STUCK_EVERY_TICKS = 3;

/** What the comparer reads, so a test can stand in for Tower and the clock. */
export interface AttentionComparerDeps {
  db(): Database.Database;
  /** Epoch ms. */
  now(): number;
  /** The running workspaces, as Tower's terminal map spells them. */
  running(): string[];
  /** Their Decisions files, one answer each, in order. */
  decisions(workspacePaths: readonly string[]): Promise<DecisionsFileRead[]>;
  /** Their questions, answers and requests; its `workspacePath` is the key the rows are kept under. */
  threads(workspacePath: string): ThreadReader;
  /**
   * Their Stuck items (Spec 2294), one list each, in order, judged from what Tower holds in memory: never a read
   * that could reconnect a session. The Machine Manager's own is not among them.
   */
  stuck(workspacePaths: readonly string[]): Promise<StuckTerminal[][]>;
  /** The Machine Manager's state; null when this Tower has none. */
  managerState(): MachineManagerStateName | null;
  setting(): AttentionChangesSetting;
  /** Tells the Machine Manager what the comparisons found. */
  teller: Pick<AttentionTeller, 'tell' | 'untoldSince' | 'trackedUntoldSince' | 'withdraw' | 'stop'>;
  /** Tells the person when the Machine Manager has not been listening for a while. */
  notListening: Pick<NotListening, 'look'>;
  log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class AttentionComparer {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private ticking = false;
  /** Ticks that compared, counted to choose those that compare the Stuck items too. */
  private ticks = 0;
  private prunedAt = -Infinity;
  /** Each running workspace's file as the last tick read it ({@link fileReadDigest}). */
  private lastRead = new Map<string, string>();
  /** The failures logged, each once. */
  private readonly logged = new Set<string>();
  /** The config error the comparison is paused on, as last logged. */
  private pausedOn: string | null = null;

  constructor(private readonly deps: AttentionComparerDeps) {}

  start(): void {
    if (this.timer !== null || this.stopped) return;
    this.timer = setInterval(() => void this.tick(), ATTENTION_TICK_MS);
    this.timer.unref();
  }

  /** Stop for good. A tick under way writes nothing more. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.deps.teller.stop();
  }

  /**
   * One comparison of every running workspace, then the message to the Machine Manager when one is due, then
   * the person's when it is not listening. Never throws, and never runs beside another.
   */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      this.prune();
      const on = this.isOn();
      if (on === true) {
        const reads = await this.compareRunning();
        // A Stuck read that fails leaves the lists compared and the telling to go on.
        if (!this.stopped && this.ticks++ % STUCK_EVERY_TICKS === 0) {
          await this.compareStuck([...reads.keys()]).catch((err: unknown) => this.logFailure('the Stuck items could not be read', err));
        }
        // A message that cannot be written leaves its changes untold, which is what the look after it watches for:
        // the failure must not silence the person's notification that the Machine Manager is not being told.
        if (!this.stopped) {
          await this.deps.teller.tell(() => this.waitingNow(reads))
            .catch((err: unknown) => this.logFailure('the changes could not be told to the Machine Manager', err));
        }
        if (!this.stopped) {
          const { teller } = this.deps;
          await this.deps.notListening.look({ since: teller.untoldSince(), trackedSince: () => teller.trackedUntoldSince() });
        }
      } else {
        // A file must be seen twice again before its items are compared.
        this.lastRead.clear();
        if (on === false) this.deps.teller.withdraw();
      }
    } catch (err) {
      this.logFailure('the Attention lists could not be compared, or their changes told', err);
    } finally {
      this.ticking = false;
    }
  }

  /** Whether the Machine Manager is to be told of changes; null when the machine config cannot be read. */
  private isOn(): boolean | null {
    const state = this.deps.managerState();
    if (state === null || state === 'off') return false;
    const setting = this.deps.setting();
    if ('on' in setting) {
      this.pausedOn = null;
      return setting.on;
    }
    if (this.pausedOn !== setting.error) {
      this.deps.log('WARN', `[attention] changes are not being compared, since the machine config cannot be read: ${setting.error}`);
      this.pausedOn = setting.error;
    }
    return null;
  }

  /** Compare each running workspace's list. Returns their Decisions files, as they were read for it. */
  private async compareRunning(): Promise<Map<string, DecisionsFileRead>> {
    const asked = this.deps.running();
    const reads = await this.deps.decisions(asked);
    assertOneReadEach(reads, asked.length);
    const compared = new Map<string, DecisionsFileRead>();
    if (this.stopped) return compared;

    // One that stopped, or was removed, while the files were read is left as it was.
    const running = new Set(this.deps.running());
    const before = this.lastRead;
    this.lastRead = new Map();
    asked.forEach((workspacePath, i) => {
      if (!running.has(workspacePath)) return;
      compared.set(workspacePath, reads[i]);
      const digest = fileReadDigest(reads[i]);
      this.lastRead.set(workspacePath, digest);
      try {
        this.compareOne(workspacePath, reads[i], before.get(workspacePath) === digest);
      } catch (err) {
        this.logFailure(`the Attention list of ${workspacePath} could not be compared`, err);
      }
    });
    return compared;
  }

  /** What waits on the person, as every Attention surface counts it: items with no word, and answered requests. */
  private waitingNow(reads: ReadonlyMap<string, DecisionsFileRead>): WaitingNow {
    const waiting: WaitingNow = { count: 0, unreadable: [] };
    for (const [workspacePath, read] of reads) {
      const reader = this.deps.threads(workspacePath);
      waiting.count += openRequestCounts(reader.db, reader.workspacePath).waiting;
      // Spec 2496: an item on ice waits on nobody.
      if (read.open !== null) waiting.count += unruledCount(read.open, new Set(iceNow(reader.db, reader.workspacePath, this.deps.now()).keys()));
      else if (read.hasFile !== false) waiting.unreadable.push(reader.workspacePath);
    }
    return waiting;
  }

  /** Compare the Stuck items of these workspaces, which were running at this tick. */
  private async compareStuck(workspacePaths: readonly string[]): Promise<void> {
    const stuck = await this.deps.stuck(workspacePaths);
    if (stuck.length !== workspacePaths.length) {
      throw new Error(`the Stuck items were read for ${stuck.length} workspaces, not the ${workspacePaths.length} asked for`);
    }
    if (this.stopped) return;
    const running = new Set(this.deps.running());
    const db = this.deps.db();
    workspacePaths.forEach((workspacePath, i) => {
      if (!running.has(workspacePath)) return;
      try {
        const key = this.deps.threads(workspacePath).workspacePath;
        recordComparison(db, key, compareStuck(readSeen(db, key), stuck[i]), this.deps.now());
      } catch (err) {
        this.logFailure(`the Stuck items of ${workspacePath} could not be compared`, err);
      }
    });
  }

  private compareOne(workspacePath: string, read: DecisionsFileRead, settled: boolean): void {
    const reader = this.deps.threads(workspacePath);
    const db = this.deps.db();
    const recorded = recordedRequests(reader);
    const { open } = recorded;
    // Counted as the page counts them: a request set aside in Tracking is in neither count.
    const requests: AttentionEntries = {
      entries: requestEntries(recorded),
      open: open.length,
      waiting: open.filter((request) => request.waitingOn === 'owner').length,
    };
    const found = compareAttention(readSeen(db, reader.workspacePath), {
      file: settled ? settledFile(read, reader) : { state: 'unsettled' },
      requests,
    });
    recordComparison(db, reader.workspacePath, found, this.deps.now());
  }

  private prune(): void {
    const now = this.deps.now();
    if (now - this.prunedAt < ATTENTION_PRUNE_MS) return;
    pruneToldChanges(this.deps.db(), now);
    this.prunedAt = now;
  }

  private logFailure(what: string, err: unknown): void {
    const line = `[attention] ${what}: ${message(err)}`;
    if (this.logged.has(line)) return;
    this.logged.add(line);
    this.deps.log('ERROR', line);
  }
}

function settledFile(read: DecisionsFileRead, reader: ThreadReader): AttentionFile {
  if (read.open !== null) {
    const threaded = withItemThreads(read.open, reader);
    const { items } = threaded;
    // Spec 2496: the items carry `onIce`, which the count leaves out.
    return { state: 'read', items: { entries: itemEntries(items), open: items.length, waiting: unruledCount(threaded, new Set()) } };
  }
  if (read.hasFile === false) return { state: 'read', items: { entries: [], open: 0, waiting: 0 } };
  return { state: 'unreadable', reason: oneLine(read.reason ?? 'no reason given', MAX_ATTENTION_REASON) };
}

/** Tower's own: its memory, its database and the machine config. */
export function towerAttentionComparerDeps(log: AttentionComparerDeps['log'], stuck: AttentionComparerDeps['stuck']): AttentionComparerDeps {
  const setting = new AttentionChangesSettingReader();
  return {
    db: getGlobalDb,
    now: () => Date.now(),
    running: runningWorkspacePaths,
    decisions: towerDecisionsToCompare,
    threads: towerThreadReader,
    stuck,
    managerState: () => machineManagerPresence()?.state().state ?? null,
    setting: () => setting.read(),
    teller: new AttentionTeller(towerAttentionTellerDeps(getGlobalDb, log)),
    notListening: new NotListening({
      now: () => Date.now(),
      rules: () => readNotificationRules(machineManagerHome()),
      stands: () => towerNotificationStands(getGlobalDb()),
      send: (text) => notificationService().record({ text, from: 'tower' }),
      log,
    }),
    log,
  };
}

let towerComparer: AttentionComparer | null = null;

/**
 * Start Tower's comparison, once the startup reconcile has found the running workspaces again. Its first
 * tick is one interval later.
 */
export function startAttentionComparer(log: AttentionComparerDeps['log'], stuck: AttentionComparerDeps['stuck']): void {
  if (towerComparer !== null) return;
  towerComparer = new AttentionComparer(towerAttentionComparerDeps(log, stuck));
  towerComparer.start();
}

/** Stop it (Tower's shutdown). */
export function stopAttentionComparer(): void {
  towerComparer?.stop();
  towerComparer = null;
}
