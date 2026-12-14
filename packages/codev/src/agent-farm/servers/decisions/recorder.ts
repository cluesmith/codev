// When Tower records a decisions file in the Attention log (Spec 2303).
//
// The log is fed by the reads Tower already makes: the machine-scope reads through the parse cache,
// the Attention tab's own read, and the ruling route. Nothing here reads a file or runs a timer.
//
// - A list is stored once the file has read the same for SETTLE_MS, so a file caught half-written is
//   not taken for items closing. One small record for each workspace, shared by every reader, holds the
//   version last read, since when, and whether it is stored; a stored version costs a map lookup.
// - A ruling is stored at once: the route wrote that file itself. The record then holds the version
//   just written, so a read that began before the ruling cannot undo it: its older version would have
//   to be read for another SETTLE_MS.
// - Nothing here throws. A store that fails is said once in Tower's log, with nothing of an item in it,
//   and tried again at the next read.

import type { RecordListOptions } from '../../db/attention-log.js';
import { loggedList, NO_FILE_LIST, type LoggedList } from './logged-list.js';

/** How long a file must have read the same before its list is stored. */
export const SETTLE_MS = 1000;

/** The version of a workspace with no decisions file: nothing is open there. No SHA-256 is this word. */
export const NO_FILE_VERSION = 'no-file';

/** One workspace's way into the log, as its decisions routes are handed it. */
export interface AttentionLogPort {
  /** The file was read: its version and text, or {@link NO_FILE_VERSION} and null when there is none. */
  seen(version: string, text: string | null): void;
  /** The ruling on item `id` was just written, making the file this text. */
  ruled(version: string, text: string, id: string): void;
}

export interface AttentionRecorderDeps {
  /** Bring the workspace's log up to date with this list (`recordList`). */
  store(workspacePath: string, list: LoggedList, options: RecordListOptions): void;
  /** Epoch ms. */
  now(): number;
  /** A line for Tower's log. */
  warn(message: string): void;
}

interface SeenFile {
  version: string;
  /** Epoch ms: since when it has read the same. */
  since: number;
  stored: boolean;
}

export class AttentionRecorder {
  private readonly files = new Map<string, SeenFile>();
  /** The workspaces whose last store failed, each already said in Tower's log. */
  private readonly failing = new Set<string>();

  constructor(private readonly deps: AttentionRecorderDeps) {}

  /** A workspace's file as just read ({@link AttentionLogPort.seen}). `workspacePath` is Tower's key for it. */
  seen(workspacePath: string, version: string, text: string | null): void {
    const now = this.deps.now();
    const file = this.files.get(workspacePath);
    if (file === undefined || file.version !== version) {
      this.files.set(workspacePath, { version, since: now, stored: false });
      return;
    }
    if (file.stored) return;
    // The clock was set back: count the second from here rather than wait for it to catch up.
    if (now < file.since) file.since = now;
    if (now - file.since < SETTLE_MS) return;
    this.store(workspacePath, file, text, { now });
  }

  /** The ruling route's write ({@link AttentionLogPort.ruled}): stored now. */
  ruled(workspacePath: string, version: string, text: string, id: string): void {
    const now = this.deps.now();
    const file: SeenFile = { version, since: now, stored: false };
    this.files.set(workspacePath, file);
    this.store(workspacePath, file, text, { now, tabRuling: id });
  }

  /**
   * Forget what was stored for a workspace: its records were removed, so a workspace made again at
   * the same path, even with the same file, has a log of its own to fill.
   */
  forget(workspacePath: string): void {
    this.files.delete(workspacePath);
    this.failing.delete(workspacePath);
  }

  private store(workspacePath: string, file: SeenFile, text: string | null, options: RecordListOptions): void {
    try {
      this.deps.store(workspacePath, text === null ? NO_FILE_LIST : loggedList(text), options);
      file.stored = true;
      this.failing.delete(workspacePath);
    } catch (err) {
      if (this.failing.has(workspacePath)) return;
      this.failing.add(workspacePath);
      this.deps.warn(`The Attention log of ${workspacePath} could not be updated (${(err as Error).message}); it is tried again at each read`);
    }
  }
}
