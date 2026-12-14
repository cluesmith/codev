/**
 * Issue #2275 (taken into #2274): where an agent's conversation went after the session Tower knows.
 *
 * Claude Code records each session as `<home>/projects/<project folder>/<session>.jsonl`. A record made
 * from another one (a fork, such as the background daemon's move of a conversation, or a compaction
 * written to a new record) says so near its start, in a `derived-from` line naming the sessions it came
 * from. The chain from a session runs through those lines, never through file times alone:
 *
 * - A child of a record is a record in the same project folders whose `derived-from` names it, and in
 *   which something was last said no earlier than in it (a fork its parent outlived is not where the
 *   conversation went). Issue #2314: that is the time of the last entry a person or the model wrote, not
 *   the file's: Claude Code writes lines of its own to a record nobody speaks in any more, some of them
 *   when its terminal is stopped, so a stop made the stored record the newer file. File times only
 *   narrow which records are read.
 * - A record whose `derived-from` names this one `via` a subprocess (a `claude -p` the agent ran) is a
 *   separate conversation, not where this one went.
 * - A record that also names another record derived from this one descends from that record, not from
 *   this one: a fork copies its parent's history, `derived-from` lines included.
 * - The chain goes on while a record has exactly one child. At a fork (two children or more) it stops
 *   at the record before it: an ancestor of whatever is current, never a guess between them.
 * - It never enters a record in `exclude` (the sessions a sibling architect's row names).
 */

import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** How much of a record's head is read for its `derived-from` lines. */
export const DERIVED_FROM_HEAD_BYTES = 256 * 1024;

/**
 * How much of a record's end is read first for its last conversation entry. While none is in it, four
 * times more, up to the whole record: to stop short would take a record not read for one with nothing
 * said. The entry is near the end in practice, and a record is read again only when its size changes.
 */
export const LAST_ENTRY_TAIL_BYTES = 256 * 1024;

/** The last conversation entry's time in a record that holds none: before any other. */
export const NOTHING_SAID = -Infinity;

/** The longest chain walked: past it the walk stops where it is. */
export const MAX_LINEAGE_STEPS = 64;

/** The most records whose head (or last entry) is remembered; past it they are forgotten together and read again. */
const MAX_REMEMBERED = 2_000;

const SESSION_FILE = /^([A-Za-z0-9][A-Za-z0-9-]*)\.jsonl$/;

/** The session ids in the `derived-from` lines of `head` (a record's first bytes), given `continued` without those named `via` a subprocess. */
export function derivedFromIds(head: string, continued = false): string[] {
  const ids: string[] = [];
  const lines = head.split('\n');
  // The last piece may be a line cut short by the read: never parsed.
  for (const line of lines.slice(0, -1)) {
    if (!line.includes('"derived-from"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || (parsed as { type?: unknown }).type !== 'derived-from') continue;
    const sessions = (parsed as { sessions?: unknown }).sessions;
    if (!Array.isArray(sessions)) continue;
    for (const session of sessions) {
      const { id, via } = (session ?? {}) as { id?: unknown; via?: unknown };
      if (continued && via === 'subprocess') continue;
      if (typeof id === 'string' && id !== '') ids.push(id);
    }
  }
  return ids;
}

/** Whether a read failed because the file is not there (gone since it was listed). */
function vanished(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * The sessions record `path` says it was derived from, read from its first bytes; none when the record
 * is gone. Throws when it exists but cannot be read: an unreadable record's lineage is not known, and
 * taking it for none could hide a fork or another agent's chain. `continued` as in `derivedFromIds`.
 */
export function derivedFromRecord(path: string, continued = false): string[] {
  return readRecord(path, [], fd => {
    const buffer = Buffer.alloc(DERIVED_FROM_HEAD_BYTES);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return derivedFromIds(buffer.subarray(0, read).toString('utf8'), continued);
  });
}

/** `read` over the open record `path`, or `gone` when it is not there. Throws when it cannot be read. */
function readRecord<T>(path: string, gone: T, read: (fd: number) => T): T {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (err) {
    if (vanished(err)) return gone;
    throw err;
  }
  try {
    return read(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * When a person or the model wrote the record line `line`, in milliseconds; null for any other line.
 * Left out are the entries Claude Code writes itself: `isMeta` ones, a subagent's, and the assistant
 * entry of model `<synthetic>` that a resume adds to the record it opens.
 */
function conversationEntryMs(line: string): number | null {
  if (!line.includes('"timestamp"')) return null;
  let entry: { type?: unknown; timestamp?: unknown; isMeta?: unknown; isSidechain?: unknown; message?: { model?: unknown } | null } | null;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (entry?.type !== 'user' && entry?.type !== 'assistant') return null;
  if (entry.isMeta === true || entry.isSidechain === true || entry.message?.model === '<synthetic>') return null;
  const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
  return Number.isNaN(at) ? null : at;
}

/**
 * Issue #2314: when something was last said in record `path`: its last conversation entry's time, read
 * from its end backwards. `NOTHING_SAID` when it holds none or is gone. Throws when it cannot be read.
 */
export function lastSaidInRecord(path: string): number {
  return readRecord(path, NOTHING_SAID, fd => {
    const { size } = fstatSync(fd);
    for (let window = LAST_ENTRY_TAIL_BYTES; ; window *= 4) {
      const length = Math.min(window, size);
      const buffer = Buffer.alloc(length);
      const tail = buffer.subarray(0, readSync(fd, buffer, 0, length, size - length));
      for (let end = tail.length; end > 0;) {
        const start = tail.lastIndexOf(0x0a, end - 1) + 1;
        // The first piece of a partial read may be a line cut short: read whole in the next window.
        if (start === 0 && length < size) break;
        const at = conversationEntryMs(tail.subarray(start, end).toString('utf8'));
        if (at !== null) return at;
        end = start - 1;
      }
      if (length === size) return NOTHING_SAID;
    }
  });
}

export interface LineageDeps {
  /** The names in a folder; none when the folder does not exist. Throws when it cannot be read. */
  readDir(dir: string): string[];
  /** A record's size and last write. Throws when it cannot be read; ENOENT when it is gone. */
  stat(path: string): { size: number; mtimeMs: number };
  /** The sessions a record says it goes on from; none when it is gone. Throws when it cannot be read. */
  derivedFrom(path: string): string[];
  /** When something was last said in a record (`lastSaidInRecord`). Throws when it cannot be read. */
  lastSaid(path: string): number;
}

interface RecordFile {
  path: string;
  size: number;
  mtimeMs: number;
}

/** Where the chain from a session ends. */
export interface LineageEnd {
  /** The newest record of the chain: the start when nothing derives from it. */
  end: string;
  /** Set when the chain stopped at a fork: the record before it, and its children. */
  fork?: { at: string; children: string[] };
}

function defaultReadDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err) {
    if (vanished(err)) return [];
    throw err;
  }
}

/** Follows a session's chain; remembers each record's head and last entry by its size, as the foreign check does. */
export class SessionLineage {
  private readonly deps: LineageDeps;
  private readonly heads = new Map<string, { size: number; from: string[] }>();
  private readonly ends = new Map<string, { size: number; at: number }>();

  constructor(deps: Partial<LineageDeps> = {}) {
    this.deps = {
      readDir: deps.readDir ?? defaultReadDir,
      stat: deps.stat ?? (path => statSync(path)),
      derivedFrom: deps.derivedFrom ?? (path => derivedFromRecord(path, true)),
      lastSaid: deps.lastSaid ?? lastSaidInRecord,
    };
  }

  /**
   * The end of the chain from `start` through the records in `dirs` (absolute project folders, the
   * first holding a session wins). A record gone since its folder was listed is left out. Throws when a
   * folder or a record cannot be read: the caller keeps `start` then, since a chain read in part could
   * stop anywhere.
   */
  follow(dirs: readonly string[], start: string, exclude: ReadonlySet<string> = new Set()): LineageEnd {
    const records = this.list(dirs);
    const fromOf = (id: string): string[] => this.fromOf(records, id);
    let current = start;
    const seen = new Set([start]);
    for (let step = 0; step < MAX_LINEAGE_STEPS; step++) {
      const parent = records.get(current);
      if (parent === undefined) break;
      const said = this.lastSaid(parent);
      const children: string[] = [];
      for (const [id, record] of records) {
        // Nothing was said in a record after its last write.
        if (seen.has(id) || record.mtimeMs < said) continue;
        const from = fromOf(id);
        if (!from.includes(current)) continue;
        // It names another record that derives from this one: it descends from that record instead.
        if (from.some(other => other !== current && fromOf(other).includes(current))) continue;
        if (this.lastSaid(record) < said) continue;
        children.push(id);
      }
      if (children.length > 1) return { end: current, fork: { at: current, children } };
      if (children.length === 0 || exclude.has(children[0])) break;
      current = children[0];
      seen.add(current);
    }
    return { end: current };
  }

  /**
   * Issue #2314: the record derived from `from`, directly or through others, in which something was said
   * last, when that is later than anything said in `from`; undefined when there is none. It asks no more
   * than that, whatever `follow` decides, so a launch can tell that it resumes an older record. Throws
   * as `follow` does.
   */
  laterDerived(dirs: readonly string[], from: string): { id: string; said: number; fromSaid: number } | undefined {
    const records = this.list(dirs);
    const start = records.get(from);
    if (start === undefined) return undefined;
    const fromSaid = this.lastSaid(start);
    const descends = (id: string, seen: Set<string>): boolean => this.fromOf(records, id).some(parent => {
      if (parent === from) return true;
      if (seen.has(parent)) return false;
      return descends(parent, seen.add(parent));
    });
    let latest: { id: string; said: number } | undefined;
    for (const [id, record] of records) {
      if (id === from || record.mtimeMs < fromSaid || !descends(id, new Set([id]))) continue;
      const said = this.lastSaid(record);
      if (said > (latest?.said ?? fromSaid)) latest = { id, said };
    }
    return latest && { ...latest, fromSaid };
  }

  /** The records in `dirs` by session; the first folder holding a session wins. */
  private list(dirs: readonly string[]): Map<string, RecordFile> {
    const records = new Map<string, RecordFile>();
    for (const dir of dirs) {
      for (const name of this.deps.readDir(dir)) {
        const id = SESSION_FILE.exec(name)?.[1];
        if (id === undefined || records.has(id)) continue;
        const path = join(dir, name);
        let stats: { size: number; mtimeMs: number };
        try {
          stats = this.deps.stat(path);
        } catch (err) {
          if (vanished(err)) continue;
          throw err;
        }
        records.set(id, { path, size: stats.size, mtimeMs: stats.mtimeMs });
      }
    }
    return records;
  }

  /** The sessions record `id` goes on from. Its own id in its lines (a compaction kept in the same record) names no parent. */
  private fromOf(records: ReadonlyMap<string, RecordFile>, id: string): string[] {
    const record = records.get(id);
    return record === undefined ? [] : this.derivedFrom(record.path, record.size).filter(other => other !== id);
  }

  /** A record's `derived-from` sessions, read again only while its head may still change. */
  private derivedFrom(path: string, size: number): string[] {
    const known = this.heads.get(path);
    if (known !== undefined && (known.size === size || known.size >= DERIVED_FROM_HEAD_BYTES)) return known.from;
    const from = this.deps.derivedFrom(path);
    if (this.heads.size >= MAX_REMEMBERED) this.heads.clear();
    this.heads.set(path, { size, from });
    return from;
  }

  /** When something was last said in a record, read again only when its size changes. */
  private lastSaid(record: RecordFile): number {
    const known = this.ends.get(record.path);
    if (known !== undefined && known.size === record.size) return known.at;
    const at = this.deps.lastSaid(record.path);
    if (this.ends.size >= MAX_REMEMBERED) this.ends.clear();
    this.ends.set(record.path, { size: record.size, at });
    return at;
  }
}
