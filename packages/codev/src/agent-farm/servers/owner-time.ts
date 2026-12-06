/**
 * Spec 2093 (R4): Tower's record of the owner's input, for the Overview's Your time column.
 *
 * What is counted, per 6-minute block and workspace:
 *
 * - each chunk a live terminal client sends to one of Tower's terminals, beyond terminal replies
 *   (`PtySession.handleUserInput` → the terminal manager's live-input listener). The terminal's
 *   workspace is the one Tower's terminal registry files it under; a terminal it files under none
 *   (the Site Manager's) counts as no workspace;
 * - each message the owner sends through a UI (the VS Code extension, the Decisions tab), once,
 *   when the mailbox persists it, in the recipient's workspace.
 *
 * Mailbox deliveries and `POST /api/terminals/:id/write` reach neither, so they never count.
 *
 * The counts of the block in progress are held in memory. At each block boundary, at start and at
 * shutdown they are written to `global.db` (`owner_input_blocks`): in one transaction, each block's
 * rows are replaced by its counts and a coverage row (no workspace, no input), and rows older than
 * 25 h are deleted. So a crash loses at most the block in progress, and the oldest row says when the
 * record begins. A start inside a block reads that block's rows back first, so a restart adds to
 * them. If the database cannot be written, the counts stay in memory, are served from there, and
 * the read says the record could not be saved, with the reason; the next flush tries again.
 *
 * Nothing but counts is kept: no content, no keystrokes, no terminal ids. Log lines carry errors,
 * never a count or a path.
 */

import type Database from 'better-sqlite3';
import { DECISIONS_TAB_SENDER, VSCODE_USER_SENDER } from '@cluesmith/codev-types';
import type { SiteUsage } from '@cluesmith/codev-types';
import { getGlobalDb } from '../db/index.js';
import { setLocalEnqueueObserver } from '../db/mailbox.js';
import type { LocalEnqueueEvent } from '../db/mailbox.js';
import { ownerMinutes } from '../lib/owner-minutes.js';
import type { InputBlockRow } from '../lib/owner-minutes.js';
import { USAGE_BLOCK_MS, blockStartOf } from '../lib/usage-window.js';
import { getTerminalManager, getWorkspaceTerminals } from './tower-terminals.js';
import type { WorkspaceTerminals } from './tower-types.js';

/** Rows older than this are deleted at each flush. */
export const OWNER_INPUT_RETENTION_MS = 25 * 60 * 60 * 1000;
/** The block timer fires this long after the boundary, so the clock is past it when it runs. */
const BOUNDARY_SLACK_MS = 50;

/** The senders whose messages are the owner's, sent through a UI (`### [USER via …]`). */
const OWNER_UI_SENDERS: ReadonlySet<string> = new Set([VSCODE_USER_SENDER, DECISIONS_TAB_SENDER]);

/** Why the time is not known when the record is not running. */
export const OWNER_TIME_NOT_RUNNING = 'the record of your input is not running';

type Counts = Map<string | null, number>;

/** Where the counts are kept. */
export interface OwnerInputStore {
  /** Every row recorded. */
  readAll(): InputBlockRow[];
  /** The rows of one block. */
  readBlock(blockStart: number): InputBlockRow[];
  /**
   * In one transaction: replace each block's rows with its counts and a coverage row, and delete
   * the rows older than `pruneBefore`.
   */
  write(blocks: ReadonlyArray<{ blockStart: number; counts: ReadonlyMap<string | null, number> }>, pruneBefore: number): void;
}

interface StoredRow {
  block_start: number;
  workspace_path: string | null;
  inputs: number;
}

const fromStored = (row: StoredRow): InputBlockRow => ({ blockStart: row.block_start, workspacePath: row.workspace_path, inputs: row.inputs });

/** The counts in `owner_input_blocks`, through `db()` (asked each time, so an open failure is a read or write failure). */
export function sqliteOwnerInputStore(db: () => Database.Database): OwnerInputStore {
  return {
    readAll() {
      return (db().prepare('SELECT block_start, workspace_path, inputs FROM owner_input_blocks').all() as StoredRow[]).map(fromStored);
    },
    readBlock(blockStart) {
      return (db().prepare('SELECT block_start, workspace_path, inputs FROM owner_input_blocks WHERE block_start = ?').all(blockStart) as StoredRow[]).map(fromStored);
    },
    write(blocks, pruneBefore) {
      const handle = db();
      const remove = handle.prepare('DELETE FROM owner_input_blocks WHERE block_start = ?');
      const insert = handle.prepare('INSERT INTO owner_input_blocks (block_start, workspace_path, inputs) VALUES (?, ?, ?)');
      const prune = handle.prepare('DELETE FROM owner_input_blocks WHERE block_start < ?');
      handle.transaction(() => {
        for (const { blockStart, counts } of blocks) {
          remove.run(blockStart);
          insert.run(blockStart, null, 0);
          for (const [path, inputs] of counts) {
            if (inputs > 0) insert.run(blockStart, path, inputs);
          }
        }
        prune.run(pruneBefore);
      })();
    },
  };
}

/** The workspace Tower's terminal registry files a terminal under; null for none. */
export function terminalWorkspace(terminals: ReadonlyMap<string, WorkspaceTerminals>, sessionId: string): string | null {
  for (const [workspacePath, entry] of terminals) {
    for (const ids of [entry.architects, entry.builders, entry.shells]) {
      for (const id of ids.values()) {
        if (id === sessionId) return workspacePath;
      }
    }
  }
  return null;
}

/** What the usage read serves of the owner's time: the column's state, and each workspace's minutes. */
export interface OwnerTimeReport {
  time: SiteUsage['time'];
  /** Each workspace with minutes in the window (path null: in no workspace). */
  minutes: Array<{ path: string | null; minutes: number }>;
}

interface Timer {
  unref(): unknown;
}

export interface OwnerInputRecorderDeps {
  store: OwnerInputStore;
  /** The workspace a terminal belongs to; null for none. */
  workspaceOfTerminal: (sessionId: string) => string | null;
  /** Epoch ms. Defaults to `Date.now`. */
  now?: () => number;
  log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
}

function add(counts: Counts, path: string | null, n: number): void {
  counts.set(path, (counts.get(path) ?? 0) + n);
}

export class OwnerInputRecorder {
  private readonly store: OwnerInputStore;
  private readonly now: () => number;
  private readonly log: NonNullable<OwnerInputRecorderDeps['log']>;
  private readonly setTimer: NonNullable<OwnerInputRecorderDeps['setTimer']>;
  private readonly clearTimer: NonNullable<OwnerInputRecorderDeps['clearTimer']>;
  /** The block in progress; null when not running. */
  private current: { blockStart: number; counts: Counts } | null = null;
  /** Blocks ended but not yet saved, by start. */
  private readonly unsaved = new Map<number, Counts>();
  /** Why the last flush failed; null when it succeeded. */
  private saveError: string | null = null;
  private timer: Timer | null = null;

  constructor(private readonly deps: OwnerInputRecorderDeps) {
    this.store = deps.store;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (() => {});
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  /** Read the block in progress back, save it (so the record's start is kept at once), and arm the block timer. */
  start(): void {
    if (this.current !== null) return;
    const blockStart = blockStartOf(this.now());
    const counts: Counts = new Map();
    try {
      for (const row of this.store.readBlock(blockStart)) {
        if (row.inputs > 0) add(counts, row.workspacePath, row.inputs);
      }
    } catch (err) {
      this.log('WARN', `Owner input record: the current block could not be read back: ${(err as Error).message}`);
    }
    this.current = { blockStart, counts };
    this.flush();
    this.arm();
  }

  /** Save what is counted and stop. */
  stop(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    if (this.current === null) return;
    this.roll();
    this.flush();
    this.current = null;
  }

  /** A live terminal client sent input to this terminal. */
  countTerminalInput(sessionId: string): void {
    this.count(this.deps.workspaceOfTerminal(sessionId));
  }

  /** The mailbox persisted a local message: it counts when the owner sent it through a UI. */
  countEnqueued(event: LocalEnqueueEvent): void {
    if (event.fromAgent !== null && OWNER_UI_SENDERS.has(event.fromAgent)) this.count(event.workspacePath);
  }

  /** The owner's time over the window ending at `now`: what is saved, with what is still in memory over it. */
  report(now: number = this.now()): OwnerTimeReport {
    if (this.current === null) return notRunning();
    let saved: InputBlockRow[];
    try {
      saved = this.store.readAll();
    } catch (err) {
      return {
        time: { state: 'unreadable', since: null, reason: `the record of your input could not be read: ${(err as Error).message}` },
        minutes: [],
      };
    }
    const inMemory = new Map(this.unsaved);
    inMemory.set(this.current.blockStart, this.current.counts);
    const rows = saved.filter((row) => !inMemory.has(row.blockStart));
    for (const [blockStart, counts] of inMemory) {
      rows.push({ blockStart, workspacePath: null, inputs: 0 });
      for (const [workspacePath, inputs] of counts) rows.push({ blockStart, workspacePath, inputs });
    }
    const result = ownerMinutes(rows, now);
    return {
      time: {
        state: this.saveError === null ? 'read' : 'unsaved',
        since: result.since === null ? null : new Date(result.since).toISOString(),
        reason: this.saveError === null ? null : `the record of your input could not be saved: ${this.saveError}`,
      },
      minutes: result.rows,
    };
  }

  private count(path: string | null): void {
    if (this.current === null) return;
    this.roll();
    add(this.current.counts, path, 1);
  }

  /** Past a block boundary: the block ended is saved, and the new one begins. */
  private roll(): void {
    if (this.current === null) return;
    const blockStart = blockStartOf(this.now());
    // A clock set back keeps counting into the block in progress rather than reopen a saved one.
    if (blockStart <= this.current.blockStart) return;
    this.unsaved.set(this.current.blockStart, this.current.counts);
    this.current = { blockStart, counts: new Map() };
    this.flush();
  }

  /** Write every unsaved block and the block in progress, and prune; on failure keep them in memory. */
  private flush(): void {
    if (this.current === null) return;
    const pruneBefore = this.now() - OWNER_INPUT_RETENTION_MS;
    for (const blockStart of [...this.unsaved.keys()]) {
      if (blockStart < pruneBefore) this.unsaved.delete(blockStart);
    }
    const blocks = [...this.unsaved].map(([blockStart, counts]) => ({ blockStart, counts }));
    blocks.push({ blockStart: this.current.blockStart, counts: this.current.counts });
    try {
      this.store.write(blocks, pruneBefore);
      this.unsaved.clear();
      if (this.saveError !== null) this.log('INFO', 'Owner input record: saved again');
      this.saveError = null;
    } catch (err) {
      const message = (err as Error).message;
      if (this.saveError === null) this.log('WARN', `Owner input record: could not be saved, keeping it in memory: ${message}`);
      this.saveError = message;
    }
  }

  /** Fire just after the next block boundary. */
  private arm(): void {
    const now = this.now();
    const next = blockStartOf(now) + USAGE_BLOCK_MS;
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (this.current === null) return;
      this.roll();
      this.arm();
    }, next - now + BOUNDARY_SLACK_MS);
    this.timer.unref();
  }
}

function notRunning(): OwnerTimeReport {
  return { time: { state: 'unreadable', since: null, reason: OWNER_TIME_NOT_RUNNING }, minutes: [] };
}

let towerRecorder: OwnerInputRecorder | null = null;

/**
 * Start Tower's record: read the block in progress back from `global.db`, and listen to the
 * terminals' live input and to the mailbox. After the database opens; stopped before the
 * terminals are torn down.
 */
export function startOwnerInputRecorder(log?: OwnerInputRecorderDeps['log']): void {
  if (towerRecorder !== null) return;
  const recorder = new OwnerInputRecorder({
    store: sqliteOwnerInputStore(getGlobalDb),
    workspaceOfTerminal: (sessionId) => terminalWorkspace(getWorkspaceTerminals(), sessionId),
    log,
  });
  recorder.start();
  getTerminalManager().setLiveInputListener((sessionId) => recorder.countTerminalInput(sessionId));
  setLocalEnqueueObserver((event) => recorder.countEnqueued(event));
  towerRecorder = recorder;
}

/** Stop listening and save what is counted (at shutdown). */
export function stopOwnerInputRecorder(): void {
  if (towerRecorder === null) return;
  setLocalEnqueueObserver(null);
  getTerminalManager().setLiveInputListener(null);
  towerRecorder.stop();
  towerRecorder = null;
}

/** The owner's time for the usage read; "not known" when the record is not running. */
export function ownerTimeReport(now: number): OwnerTimeReport {
  return towerRecorder === null ? notRunning() : towerRecorder.report(now);
}
