/**
 * Reading a Claude Code session record (Spec 2136, R3.3–R3.7): one reader per record file, shared
 * by everyone who needs it, through `RecordReaderRegistry`.
 *
 * - `window()` reads the latest entries from the end of the file, backward in chunks, and
 *   `before(cursor)` the entries before a cursor, each bounded by `CONVERSATION_WINDOW_ITEMS` items
 *   (`ConversationItemCounter`) and `CONVERSATION_WINDOW_BYTES` of entries as sent. An entry is never
 *   split, and the newest entry is always sent, even when it alone passes the bounds.
 * - `follow(cursor, listener)` catches up from a cursor to the reader's tail in one synchronous read
 *   and joins the tail in the same step, so no tail read falls between: nothing lost, nothing twice.
 *   More than a window's worth after the cursor is `too-far`: the caller starts again from a window.
 * - While it has followers the reader checks the file every `RECORD_POLL_MS`, parses complete lines
 *   only and keeps the rest; a file that shrinks or is replaced (device and inode, R3.5) raises
 *   `reset` and drops every follower, who start again from a window.
 * - A line longer than `RECORD_LINE_MAX_BYTES` is stepped over, never held or parsed, and an entry the
 *   page draws as "too large" stands in its place. Reading a line costs its own length, whichever way
 *   it is read: its pieces are kept as they are and joined once.
 * - A cursor names the session, the file's identity and a byte offset on a line boundary (R3.6).
 * - Every file the reader opens is checked, after it is opened, to be the record R3.1 accepts (its
 *   path still resolving to itself inside `<Claude home>/projects`, and the same device and inode as
 *   the open file), so a record replaced by a link leading elsewhere is never read. Every later read,
 *   the tail's included, opens the path again and goes on only while it is that checked file; windows
 *   read through handles of their own are held to the same identity.
 * - The record is held open only while it is read. Following it, each poll that finds it grown opens
 *   it for that one read and closes it before the poll returns, and an idle poll opens nothing; a
 *   window or a page back holds a handle of its own across its chunks, for that read only (once per
 *   stream opening, reset or "Show earlier", not each poll). On Windows a file that is held open cannot
 *   be replaced by a rename, so a handle kept while following would make another program's replacement
 *   of the record fail (as the replacement tests did on the Windows runner); the reads' own holds are
 *   the residue, timed in `record-reader.test.ts`.
 *
 * Every line goes through `allowEntry` (the allowlist). A complete line that is not a JSON object is
 * skipped, counted and logged once per session; a misfit is reported to the caller and logged once
 * per Claude Code version and reason (both by the registry, so a reader made again later does not
 * log them again). Nothing logged carries record text. Tower never writes to the record.
 */

import { closeSync, fstatSync, openSync, readSync, statSync, promises as fsp } from 'node:fs';
import {
  CONVERSATION_WINDOW_BYTES,
  CONVERSATION_WINDOW_ITEMS,
  ConversationItemCounter,
  type ConversationEntry,
} from '@cluesmith/codev-types';
import { allowEntry, tooLargeEntry, type DropReason } from './allowlist.js';
import { conversationCounters, type ConversationCounters } from './counters.js';
import { acceptReportedRecord } from './record-location.js';

/** The size of each read of the record: of a window, backward, and of the tail's growth. */
export const RECORD_CHUNK_BYTES = 256 * 1024;

/**
 * The longest line of the record that is read, in bytes (its newline not counted). A line is joined and
 * parsed on Tower's one event loop, so without a bound one very long line would hold up everything
 * Tower does. The longest seen while building was 1.1 MiB; the largest image Claude takes is 5 MB.
 */
export const RECORD_LINE_MAX_BYTES = 8 * 1024 * 1024;

/** How often a followed record's size is checked (R3.3). */
export const RECORD_POLL_MS = 150;

/** How long a reader outlives its last lease (R3.3). */
export const RECORD_IDLE_STOP_MS = 30_000;

/**
 * The most record bytes `follow` reads to catch up. Past this the catch-up is `too-far` without
 * reading, so a reconnect never blocks Tower on a long synchronous read; the caller sends a window.
 */
export const FOLLOW_MAX_RECORD_BYTES = 8 * 1024 * 1024;

const NEWLINE = 0x0a;

/** A file's identity: its device and inode (R3.5). */
export interface FileIdentity {
  dev: bigint;
  ino: bigint;
}

function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/** A cursor, decoded. */
export interface RecordCursor {
  sessionId: string;
  identity: FileIdentity;
  /** A byte offset on a line boundary. */
  offset: number;
}

/** A cursor as the page holds it: base64url of `{ v: 1, s, d, i, o }`. */
export function encodeCursor(cursor: RecordCursor): string {
  const body = {
    v: 1,
    s: cursor.sessionId,
    d: cursor.identity.dev.toString(),
    i: cursor.identity.ino.toString(),
    o: cursor.offset,
  };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

/** A cursor the page sent, or null when it is not one. */
export function decodeCursor(text: string): RecordCursor | null {
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null) return null;
  const { v, s, d, i, o } = body as Record<string, unknown>;
  if (v !== 1 || typeof s !== 'string' || typeof d !== 'string' || typeof i !== 'string') return null;
  if (!/^-?\d+$/.test(d) || !/^-?\d+$/.test(i)) return null;
  if (typeof o !== 'number' || !Number.isSafeInteger(o) || o < 0) return null;
  return { sessionId: s, identity: { dev: BigInt(d), ino: BigInt(i) }, offset: o };
}

/** The file at a record's path is not the record R3.1 accepts any more: it is not read. */
export class RecordNotContainedError extends Error {
  constructor(sessionId: string, why: string) {
    super(`the record of session ${sessionId} is not inside Claude Code's projects directory (${why})`);
    this.name = 'RecordNotContained';
  }
}

/** A conversation entry Tower could not fit (R11.2), with the Claude Code version that wrote it. */
export interface RecordMisfit {
  reason: string;
  version: string;
}

/** Entries read from the record, oldest first. */
export interface RecordWindow {
  entries: ConversationEntry[];
  /** The position of the first line read, where the page pages back from. */
  earliest: string;
  /** The position after the last entry, where the page resumes. */
  cursor: string;
  hasEarlier: boolean;
  /** The newest misfit read, when one was: the entry itself is not in `entries`. */
  misfit?: RecordMisfit;
  /** Record bytes read to make it. */
  bytesRead: number;
}

/** What a follower is told. */
export type RecordEvent =
  | { type: 'entries'; entries: ConversationEntry[]; cursor: string }
  | { type: 'misfit'; misfit: RecordMisfit }
  /** The file shrank or was replaced: the follower has been dropped and starts again from a window. */
  | { type: 'reset'; reason: 'shrunk' | 'replaced' }
  /**
   * The record could not be checked (gone, or unreadable): the follower has been dropped, and is
   * never left following a tail that no longer moves. `error` is what the check threw.
   */
  | { type: 'failed'; error: unknown };

export type RecordListener = (event: RecordEvent) => void;

/** A cursor that cannot be used: not a cursor at all, or one for another session, file or place. */
export type CursorRefusal = { refused: 'invalid' } | { refused: 'stale' };

export type FollowResult =
  | { joined: { entries: ConversationEntry[]; cursor: string; misfit?: RecordMisfit; leave: () => void } }
  | CursorRefusal
  /** More than a window's worth lies after the cursor: start again from a window. */
  | { refused: 'too-far' };

/** The limits a reader works to; each has the spec's value by default (tests shrink them). */
export interface RecordReaderLimits {
  chunkBytes: number;
  maxLineBytes: number;
  windowItems: number;
  windowBytes: number;
  followMaxRecordBytes: number;
  pollMs: number;
  idleStopMs: number;
}

const DEFAULT_LIMITS: RecordReaderLimits = {
  chunkBytes: RECORD_CHUNK_BYTES,
  maxLineBytes: RECORD_LINE_MAX_BYTES,
  windowItems: CONVERSATION_WINDOW_ITEMS,
  windowBytes: CONVERSATION_WINDOW_BYTES,
  followMaxRecordBytes: FOLLOW_MAX_RECORD_BYTES,
  pollMs: RECORD_POLL_MS,
  idleStopMs: RECORD_IDLE_STOP_MS,
};

export type RecordLog = (level: 'INFO' | 'WARN', message: string) => void;

/**
 * What one reader has dropped or skipped, counted per line read: a line read by a window or a
 * catch-up and again by the tail counts each time (the logs, kept by the registry, do not repeat).
 */
export interface RecordCounts {
  /** Complete lines that were not a JSON object. */
  skippedLines: number;
  drops: Map<DropReason, number>;
  misfits: number;
}

function readExactly(fd: number, start: number, end: number): Buffer {
  const buffer = Buffer.alloc(end - start);
  let filled = 0;
  while (filled < buffer.length) {
    const n = readSync(fd, buffer, filled, buffer.length - filled, start + filled);
    if (n === 0) break;
    filled += n;
  }
  return filled === buffer.length ? buffer : buffer.subarray(0, filled);
}

/** The offset just after the last newline before `size` (0 when there is none). */
function lastLineBoundary(read: (start: number, end: number) => Buffer, size: number, chunkBytes: number): number {
  let end = size;
  while (end > 0) {
    const start = Math.max(0, end - chunkBytes);
    const chunk = read(start, end);
    const at = chunk.lastIndexOf(NEWLINE);
    if (at !== -1) return start + at + 1;
    end = start;
  }
  return 0;
}

/** The place of the last newline in the first `upTo` bytes of `chunk`, or -1. */
function lastNewline(chunk: Buffer, upTo: number): number {
  return upTo === 0 ? -1 : chunk.lastIndexOf(NEWLINE, upTo - 1);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * What a reader reports to its registry, which logs each at most once: a misfit once per Claude
 * Code version and reason (R11.2), a line that is not a JSON object once per session (R3.4).
 */
export interface RecordReports {
  misfit(misfit: RecordMisfit): void;
  skippedLine(sessionId: string, bytes: number): void;
}

/** One parsed line: its entry when it passed, and the Claude Code version it names. */
interface TakenLine {
  entry?: ConversationEntry;
  misfit?: RecordMisfit;
  version?: string;
}

/** Lines read forward: their entries, and the newest misfit. */
interface TakenLines {
  entries: ConversationEntry[];
  misfit?: RecordMisfit;
}

/**
 * Reads one session record. Made and shared through `RecordReaderRegistry`; a caller holds a lease
 * for as long as it needs the reader.
 */
export class RecordReader {
  readonly counts: RecordCounts = { skippedLines: 0, drops: new Map(), misfits: 0 };
  /** The Claude Code version of the newest entry read (for `hello.version`); never sent as an entry field. */
  version: string | undefined;

  /** The checked file the tail follows (device and inode); null until the reader settles on one. */
  private identity: FileIdentity | null = null;
  /** The end of the last complete line taken. */
  private tailOffset = 0;
  /** Bytes read so far: `tailOffset` and the start of a line still being written. */
  private readOffset = 0;
  /** The pieces of a line still being written, in order; none once it is past `maxLineBytes`. */
  private pending: Buffer[] = [];
  private readonly followers = new Set<RecordListener>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    readonly path: string,
    readonly sessionId: string,
    private readonly limits: RecordReaderLimits,
    private readonly log: RecordLog,
    private readonly reports: RecordReports,
    private readonly claudeHome: string,
    private readonly counters: ConversationCounters = conversationCounters,
  ) {}

  /** How many followers are joined to the tail. */
  get followerCount(): number {
    return this.followers.size;
  }

  /** The bytes kept of a line still being written: never more than `maxLineBytes`. */
  get heldBytes(): number {
    return this.pending.reduce((bytes, piece) => bytes + piece.length, 0);
  }

  /** The latest window of the record (R3.3). Throws when the record cannot be read. */
  async window(): Promise<RecordWindow> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      this.pollNow();
      const identity = this.identity as FileIdentity;
      const window = await this.readBack(identity, this.tailOffset, this.limits.windowItems, true);
      if (window !== null) return window;
    }
    throw new Error(`record of session ${this.sessionId} kept changing while its window was read`);
  }

  /**
   * The entries before `cursorText` (R13.2), at most `limit` items (and never more than a window
   * holds), or why the cursor cannot be used. Throws when `limit` is not a positive whole number.
   */
  async before(cursorText: string, limit: number = this.limits.windowItems): Promise<RecordWindow | CursorRefusal> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError(`a page's limit must be a positive whole number, not ${limit}`);
    this.pollNow();
    const cursor = this.usableCursor(cursorText);
    if ('refused' in cursor) return cursor;
    const window = await this.readBack(cursor.identity, cursor.offset, Math.min(limit, this.limits.windowItems));
    return window ?? { refused: 'stale' };
  }

  /**
   * Catch up from `cursorText` to the tail and join it: `listener` hears every later read, in order,
   * until it leaves or a reset drops it (R3.7).
   */
  follow(cursorText: string, listener: RecordListener): FollowResult {
    this.assertRunning();
    this.pollNow();
    const cursor = this.usableCursor(cursorText);
    if ('refused' in cursor) return cursor;
    if (this.tailOffset - cursor.offset > this.limits.followMaxRecordBytes) return { refused: 'too-far' };
    const caught = this.withRecord(fd => this.read(fd, cursor.offset, this.tailOffset));
    // Replaced since the poll above: the cursor names a file that is no longer there.
    if (caught === null) return { refused: 'stale' };
    const taken = this.takeLines(caught, cursor.offset);
    const counter = new ConversationItemCounter('forward');
    let bytes = 0;
    for (const entry of taken.entries) {
      counter.add(entry);
      bytes += Buffer.byteLength(JSON.stringify(entry), 'utf8');
    }
    if (counter.count > this.limits.windowItems || bytes > this.limits.windowBytes) return { refused: 'too-far' };
    this.followers.add(listener);
    this.startPolling();
    return {
      joined: {
        entries: taken.entries,
        cursor: this.cursorAt(this.tailOffset),
        ...(taken.misfit === undefined ? {} : { misfit: taken.misfit }),
        leave: () => this.leave(listener),
      },
    };
  }

  /**
   * Check the file now: take any complete lines added (telling followers), or reset when it shrank
   * or was replaced. Settles on the file on first use. Throws when it cannot be read.
   */
  pollNow(): void {
    this.assertRunning();
    if (this.identity === null) {
      this.open();
      return;
    }
    const stat = statSync(this.path, { bigint: true });
    if (!sameIdentity({ dev: stat.dev, ino: stat.ino }, this.identity)) {
      // The reader settles on the new file before its followers hear of it, so one that reads again
      // at once finds it settled; they are dropped even when the new file cannot be opened.
      this.identity = null;
      let failure: { error: unknown } | null = null;
      try {
        this.open();
      } catch (error) {
        failure = { error };
      }
      this.reset('replaced');
      if (failure !== null) throw failure.error;
      return;
    }
    const size = Number(stat.size);
    if (size < this.readOffset) {
      // Replaced between the look and the read: the next poll resets for that.
      if (this.withRecord(fd => this.position(fd, size)) === null) return;
      this.reset('shrunk');
      return;
    }
    if (size === this.readOffset) return;
    const taken: TakenLines = { entries: [] };
    try {
      while (this.readOffset < size) {
        const end = Math.min(size, this.readOffset + this.limits.chunkBytes);
        const piece = this.withRecord(fd => this.read(fd, this.readOffset, end));
        // Replaced, or cut short, since the look: the next poll resets for that.
        if (piece === null || piece.length === 0) break;
        this.takePiece(piece, taken);
      }
    } finally {
      // What was taken is told even when a later read fails: the tail has moved past it.
      if (taken.entries.length > 0) this.emit({ type: 'entries', entries: taken.entries, cursor: this.cursorAt(this.tailOffset) });
      if (taken.misfit !== undefined) this.emit({ type: 'misfit', misfit: taken.misfit });
    }
  }

  /** The next bytes of the tail: take the lines that end in them, and keep the start of one that does not. */
  private takePiece(piece: Buffer, taken: TakenLines): void {
    const start = this.readOffset;
    this.readOffset += piece.length;
    let from = 0;
    for (let newline = piece.indexOf(NEWLINE); newline !== -1; newline = piece.indexOf(NEWLINE, from)) {
      const bytes = start + newline - this.tailOffset;
      const last = piece.subarray(from, newline);
      const line = bytes > this.limits.maxLineBytes ? null : this.pending.length === 0 ? last : Buffer.concat([...this.pending, last]);
      this.pending = [];
      this.gather(this.takeLine(line, this.tailOffset), taken);
      this.tailOffset += bytes + 1;
      from = newline + 1;
    }
    if (this.readOffset - this.tailOffset > this.limits.maxLineBytes) this.pending = [];
    // A copy, so that a short start of a line does not keep the whole piece it came in.
    else if (from < piece.length) this.pending.push(from === 0 ? piece : Buffer.from(piece.subarray(from)));
  }

  /** Stop: no more reads, followers dropped without a word, the file closed. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.followers.clear();
    this.stopPolling();
  }

  private assertRunning(): void {
    if (this.stopped) throw new Error(`record reader of session ${this.sessionId} is stopped`);
  }

  /** Settle on the file at the path: open it, check it (R3.1), start the tail at its end, close it. */
  private open(): void {
    const fd = openSync(this.path, 'r');
    this.counters.recordsOpened += 1;
    try {
      const stat = fstatSync(fd, { bigint: true });
      const identity = { dev: stat.dev, ino: stat.ino };
      this.assertContained(identity);
      this.position(fd, Number(stat.size));
      if (this.version === undefined) this.version = this.versionAtTail(fd);
      this.identity = identity;
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Open the path, and run `use` on it only while it is still the file the tail follows (the checked
   * identity); close it again either way. Null when the path now names another file: the next poll
   * resets for that.
   */
  private withRecord<T>(use: (fd: number) => T): T | null {
    const fd = openSync(this.path, 'r');
    this.counters.recordsOpened += 1;
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!sameIdentity({ dev: stat.dev, ino: stat.ino }, this.identity as FileIdentity)) return null;
      return use(fd);
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Check, after opening, that the open file (`identity`) is the record R3.1 accepts: the path still
   * resolves to itself, passes the containment check, and names the same device and inode. A swap
   * between the open and the check fails one of these, so it is never read.
   */
  private assertContained(identity: FileIdentity): void {
    const location = acceptReportedRecord(this.path, this.sessionId, this.claudeHome);
    if ('rejected' in location) throw new RecordNotContainedError(this.sessionId, location.rejected);
    if (location.path !== this.path) throw new RecordNotContainedError(this.sessionId, 'its path now leads elsewhere');
    const there = statSync(location.path, { bigint: true });
    if (!sameIdentity({ dev: there.dev, ino: there.ino }, identity)) {
      throw new RecordNotContainedError(this.sessionId, 'it changed while it was opened');
    }
  }

  /** Start the tail at the last complete line of a file `size` bytes long. */
  private position(fd: number, size: number): void {
    this.tailOffset = lastLineBoundary((start, end) => this.read(fd, start, end), size, this.limits.chunkBytes);
    this.pending = [];
    this.readOffset = size;
    // Nothing is kept of a line being written there that is too large already.
    if (size === this.tailOffset || size - this.tailOffset > this.limits.maxLineBytes) return;
    const start = this.read(fd, this.tailOffset, size);
    this.pending = [start];
    this.readOffset = this.tailOffset + start.length;
  }

  /**
   * The Claude Code version named by the newest complete line in the last chunk before the tail that
   * names one, or undefined. Read once as the record is opened, so a reader that only follows from a
   * cursor (a reconnect) can still say which version wrote the record.
   */
  private versionAtTail(fd: number): string | undefined {
    const start = Math.max(0, this.tailOffset - this.limits.chunkBytes);
    if (this.tailOffset === 0) return undefined;
    const chunk = this.read(fd, start, this.tailOffset);
    // The first piece of a chunk that does not start the file may be the end of a longer line.
    const firstWhole = start === 0 ? 0 : chunk.indexOf(NEWLINE) + 1;
    let end = chunk.length - 1;
    while (end > firstWhole) {
      const begin = chunk.lastIndexOf(NEWLINE, end - 1) + 1;
      const from = Math.max(begin, firstWhole);
      try {
        const value: unknown = JSON.parse(chunk.subarray(from, end).toString('utf8'));
        if (isObject(value) && typeof value.version === 'string') return value.version;
      } catch {
        // Not JSON: no version here.
      }
      end = from - 1;
    }
    return undefined;
  }

  /** Read `[start, end)` of the record open as `fd`, counted. */
  private read(fd: number, start: number, end: number): Buffer {
    this.counters.recordReads += 1;
    return readExactly(fd, start, end);
  }

  private reset(reason: 'shrunk' | 'replaced'): void {
    // The newest entry's version is learned again from what the file holds now.
    this.version = undefined;
    const dropped = [...this.followers];
    this.followers.clear();
    this.stopPolling();
    for (const listener of dropped) this.tell(listener, { type: 'reset', reason });
  }

  private leave(listener: RecordListener): void {
    this.followers.delete(listener);
    if (this.followers.size === 0) this.stopPolling();
  }

  private emit(event: RecordEvent): void {
    for (const listener of [...this.followers]) this.tell(listener, event);
  }

  private tell(listener: RecordListener, event: RecordEvent): void {
    try {
      listener(event);
    } catch (err) {
      this.log('WARN', `conversation: a record listener of session ${this.sessionId} failed: ${(err as Error).name}`);
    }
  }

  private startPolling(): void {
    if (this.timer !== null || this.followers.size === 0) return;
    this.timer = setInterval(() => this.pollTick(), this.limits.pollMs);
    this.timer.unref();
  }

  private stopPolling(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * A failed poll is warned about once, and ends the episode: every follower is dropped and polling
   * stops, so the next failure (after a follower joins again) is a new episode, warned about again.
   */
  private pollTick(): void {
    try {
      this.pollNow();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? (err as Error).name;
      this.log('WARN', `conversation: cannot read the record of session ${this.sessionId} (${code})`);
      this.failFollowers(err);
    }
  }

  /** Drop every follower, telling each that the record could not be checked. */
  private failFollowers(error: unknown): void {
    const dropped = [...this.followers];
    this.followers.clear();
    this.stopPolling();
    for (const listener of dropped) this.tell(listener, { type: 'failed', error });
  }

  /** A cursor at `offset` in the file as the tail has it now (synchronous callers only). */
  private cursorAt(offset: number): string {
    return this.cursorIn(this.identity as FileIdentity, offset);
  }

  private cursorIn(identity: FileIdentity, offset: number): string {
    return encodeCursor({ sessionId: this.sessionId, identity, offset });
  }

  /** The cursor, if it names this session, this file as it is now, and a line boundary within what is read. */
  private usableCursor(cursorText: string): RecordCursor | CursorRefusal {
    const cursor = decodeCursor(cursorText);
    if (cursor === null) return { refused: 'invalid' };
    if (cursor.sessionId !== this.sessionId) return { refused: 'stale' };
    if (!sameIdentity(cursor.identity, this.identity as FileIdentity)) return { refused: 'stale' };
    if (cursor.offset > this.tailOffset) return { refused: 'stale' };
    if (cursor.offset > 0) {
      const before = this.withRecord(fd => this.read(fd, cursor.offset - 1, cursor.offset));
      if (before === null || before[0] !== NEWLINE) return { refused: 'stale' };
    }
    return cursor;
  }

  /** Parse one complete line (without its newline) that starts at `offset`; null is one past `maxLineBytes`. */
  private takeLine(line: Buffer | null, offset: number): TakenLine {
    if (line === null) return { entry: tooLargeEntry(`too-large-${offset}`) };
    let raw: unknown;
    try {
      raw = JSON.parse(line.toString('utf8'));
    } catch {
      raw = undefined;
    }
    if (!isObject(raw)) {
      this.counts.skippedLines += 1;
      this.reports.skippedLine(this.sessionId, line.length);
      return {};
    }
    const version = typeof raw.version === 'string' ? raw.version : undefined;
    const result = allowEntry(raw, `queue-${offset}`);
    if ('entry' in result) return { entry: result.entry, version };
    if ('drop' in result) {
      this.counts.drops.set(result.drop, (this.counts.drops.get(result.drop) ?? 0) + 1);
      return { version };
    }
    this.counts.misfits += 1;
    const misfit = { reason: result.misfit, version: version ?? this.version ?? 'unknown' };
    this.reports.misfit(misfit);
    return { misfit, version };
  }

  /** The lines of `data` (whole lines, starting at file offset `start`), forward. */
  private takeLines(data: Buffer, start: number): TakenLines {
    const taken: TakenLines = { entries: [] };
    let lineStart = 0;
    for (let newline = data.indexOf(NEWLINE); newline !== -1; newline = data.indexOf(NEWLINE, lineStart)) {
      const line = newline - lineStart > this.limits.maxLineBytes ? null : data.subarray(lineStart, newline);
      this.gather(this.takeLine(line, start + lineStart), taken);
      lineStart = newline + 1;
    }
    return taken;
  }

  /** Add one line read forward to those taken with it: the newest so far. */
  private gather(line: TakenLine, taken: TakenLines): void {
    if (line.version !== undefined) this.version = line.version;
    if (line.entry !== undefined) taken.entries.push(line.entry);
    if (line.misfit !== undefined) taken.misfit = line.misfit;
  }

  /**
   * Read backward from `end` (a line boundary) through a handle of its own, adding entries newest
   * first within `maxItems` and the window's bytes. Null when the file at the path is no longer
   * `identity`, or shrank while read: the caller polls and tries again, or reports the cursor stale.
   * `fromTail` (a window, read from the tail's end) lets it learn the newest entry's version when
   * none is known; a page back never does, since its newest entry is not the record's.
   */
  private async readBack(
    identity: FileIdentity,
    end: number,
    maxItems: number = this.limits.windowItems,
    fromTail = false,
  ): Promise<RecordWindow | null> {
    const handle = await fsp.open(this.path, 'r');
    this.counters.recordsOpened += 1;
    try {
      const stat = await handle.stat({ bigint: true });
      if (!sameIdentity({ dev: stat.dev, ino: stat.ino }, identity) || Number(stat.size) < end) return null;
      const counter = new ConversationItemCounter('backward');
      const newestFirst: ConversationEntry[] = [];
      let bytes = 0;
      let bytesRead = 0;
      let earliest = end;
      let full = false;
      let misfit: RecordMisfit | undefined;
      let versionSeen = false;

      const take = (line: Buffer | null, offset: number): void => {
        const taken = this.takeLine(line, offset);
        if (taken.version !== undefined && !versionSeen) {
          versionSeen = true;
          if (fromTail && this.version === undefined) this.version = taken.version;
        }
        if (taken.misfit !== undefined && misfit === undefined) misfit = taken.misfit;
        if (taken.entry !== undefined) {
          const added = counter.peek(taken.entry);
          const size = Buffer.byteLength(JSON.stringify(taken.entry), 'utf8');
          if (newestFirst.length > 0 && (counter.count + added > maxItems || bytes + size > this.limits.windowBytes)) {
            full = true;
            return;
          }
          counter.add(taken.entry);
          bytes += size;
          newestFirst.push(taken.entry);
        }
        earliest = offset;
      };

      // The line being read: the offset it ends at (its newline's), and the pieces of it read so far, the
      // latest in the file first; none once it is past `maxLineBytes`.
      let lineEnd = end - 1;
      let pieces: Buffer[] = [];
      /** Take that line: it starts at `offset`, with `first`. The line before it is read next. */
      const takeFrom = (first: Buffer, offset: number): void => {
        const tooLarge = lineEnd - offset > this.limits.maxLineBytes;
        take(tooLarge ? null : pieces.length === 0 ? first : Buffer.concat([first, ...pieces.reverse()]), offset);
        pieces = [];
        lineEnd = offset - 1;
      };

      let position = end;
      while (position > 0 && !full) {
        const start = Math.max(0, position - this.limits.chunkBytes);
        const chunk = Buffer.alloc(position - start);
        this.counters.recordReads += 1;
        const { bytesRead: n } = await handle.read(chunk, 0, chunk.length, start);
        if (n !== chunk.length) return null;
        bytesRead += n;
        if (position === end && chunk[n - 1] !== NEWLINE) return null;
        // How much of the chunk lies before that line's end.
        let upTo = Math.min(n, lineEnd - start);
        for (let newline = lastNewline(chunk, upTo); newline !== -1 && !full; newline = lastNewline(chunk, upTo)) {
          takeFrom(chunk.subarray(newline + 1, upTo), start + newline + 1);
          upTo = newline;
        }
        if (full) break;
        if (start === 0) takeFrom(chunk.subarray(0, upTo), 0);
        else if (lineEnd - start > this.limits.maxLineBytes) pieces = [];
        else pieces.push(chunk.subarray(0, upTo));
        position = start;
      }

      // Cursors name the file this read was checked against: the tail may have moved to another since.
      return {
        entries: newestFirst.reverse(),
        earliest: this.cursorIn(identity, earliest),
        cursor: this.cursorIn(identity, end),
        hasEarlier: full,
        ...(misfit === undefined ? {} : { misfit }),
        bytesRead,
      };
    } finally {
      await handle.close();
    }
  }
}

/** A hold on a reader: the reader stops `idleStopMs` after the last lease on it is released. */
export interface RecordLease {
  reader: RecordReader;
  release(): void;
}

export interface RecordReaderRegistryOptions {
  log: RecordLog;
  /** Claude Code's own directory (`claudeHome()`): every record read must be inside its `projects`. */
  claudeHome: string;
  limits?: Partial<RecordReaderLimits>;
  /** Where opens and reads are counted (SC1.1); Tower's own counters by default. */
  counters?: ConversationCounters;
}

/** Tower's record readers, one per record file (keyed by its resolved path). */
export class RecordReaderRegistry {
  private readonly readers = new Map<string, { reader: RecordReader; leases: number; idle: NodeJS.Timeout | null }>();
  private readonly misfitsLogged = new Set<string>();
  private readonly skippedLogged = new Set<string>();
  private readonly reports: RecordReports = {
    misfit: misfit => this.logMisfit(misfit),
    skippedLine: (sessionId, bytes) => this.logSkippedLine(sessionId, bytes),
  };
  private readonly limits: RecordReaderLimits;
  private readonly log: RecordLog;
  private readonly claudeHome: string;
  private readonly counters: ConversationCounters;

  constructor(options: RecordReaderRegistryOptions) {
    this.log = options.log;
    this.claudeHome = options.claudeHome;
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.counters = options.counters ?? conversationCounters;
  }

  /** How many readers are running. */
  get size(): number {
    return this.readers.size;
  }

  /**
   * A lease on the reader of `path`: the resolved path `acceptReportedRecord` or `discoverRecord`
   * returned. The reader checks it again each time it opens the file.
   */
  acquire(path: string, sessionId: string): RecordLease {
    let held = this.readers.get(path);
    if (held === undefined) {
      const reader = new RecordReader(path, sessionId, this.limits, this.log, this.reports, this.claudeHome, this.counters);
      held = { reader, leases: 0, idle: null };
      this.readers.set(path, held);
    } else if (held.reader.sessionId !== sessionId) {
      throw new Error(`record reader of session ${held.reader.sessionId} asked for as session ${sessionId}`);
    }
    if (held.idle !== null) {
      clearTimeout(held.idle);
      held.idle = null;
    }
    held.leases += 1;
    const entry = held;
    let released = false;
    return {
      reader: entry.reader,
      release: () => {
        if (released) return;
        released = true;
        entry.leases -= 1;
        if (entry.leases > 0) return;
        entry.idle = setTimeout(() => {
          entry.reader.stop();
          if (this.readers.get(path) === entry) this.readers.delete(path);
        }, this.limits.idleStopMs);
        entry.idle.unref();
      },
    };
  }

  /** Stop every reader now (Tower shutting down). */
  stopAll(): void {
    for (const held of this.readers.values()) {
      if (held.idle !== null) clearTimeout(held.idle);
      held.reader.stop();
    }
    this.readers.clear();
  }

  /** Log a line that is not a JSON object once per session (R3.4), however many readers it has had, without its text. */
  private logSkippedLine(sessionId: string, bytes: number): void {
    if (this.skippedLogged.has(sessionId)) return;
    this.skippedLogged.add(sessionId);
    this.log('WARN', `conversation: skipped a line of ${bytes} bytes that is not a JSON object in the record of session ${sessionId}`);
  }

  /** Log a misfit once per Claude Code version and reason (R11.2), at warning level, without text. */
  private logMisfit(misfit: RecordMisfit): void {
    const key = `${misfit.version}\0${misfit.reason}`;
    if (this.misfitsLogged.has(key)) return;
    this.misfitsLogged.add(key);
    this.log('WARN', `conversation: Claude Code ${misfit.version} wrote an entry the view does not fit: ${misfit.reason}`);
  }
}
