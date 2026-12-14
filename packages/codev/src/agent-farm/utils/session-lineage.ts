/**
 * Issue #2275 (taken into #2274): where an agent's conversation went after the session Tower knows.
 *
 * Claude Code records each session as `<home>/projects/<project folder>/<session>.jsonl`. A record made
 * from another one (a fork, such as the background daemon's move of a conversation, or a compaction
 * written to a new record) says so near its start, in a `derived-from` line naming the sessions it came
 * from. The chain from a session runs through those lines, never through file times alone:
 *
 * - A child of a record is a record in the same project folders whose `derived-from` names it, and that
 *   was written no earlier than it was (a fork its parent outlived is not where the conversation went).
 *   File times only narrow which records are read.
 * - A record that also names another record derived from this one descends from that record, not from
 *   this one: a fork copies its parent's history, `derived-from` lines included.
 * - The chain goes on while a record has exactly one child. At a fork (two children or more) it stops
 *   at the record before it: an ancestor of whatever is current, never a guess between them.
 * - It never enters a record in `exclude` (the sessions a sibling architect's row names).
 */

import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** How much of a record's head is read for its `derived-from` lines. */
export const DERIVED_FROM_HEAD_BYTES = 256 * 1024;

/** The longest chain walked: past it the walk stops where it is. */
export const MAX_LINEAGE_STEPS = 64;

/** The most records whose head is remembered; past it they are forgotten together and read again. */
const MAX_HEADS = 2_000;

const SESSION_FILE = /^([A-Za-z0-9][A-Za-z0-9-]*)\.jsonl$/;

/** The session ids in the `derived-from` lines of `head` (a record's first bytes). */
export function derivedFromIds(head: string): string[] {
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
      const id = (session as { id?: unknown } | null)?.id;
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
 * taking it for none could hide a fork or another agent's chain.
 */
export function derivedFromRecord(path: string): string[] {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (err) {
    if (vanished(err)) return [];
    throw err;
  }
  try {
    const buffer = Buffer.alloc(DERIVED_FROM_HEAD_BYTES);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return derivedFromIds(buffer.subarray(0, read).toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

export interface LineageDeps {
  /** The names in a folder; none when the folder does not exist. Throws when it cannot be read. */
  readDir(dir: string): string[];
  /** A record's size and last write. Throws when it cannot be read; ENOENT when it is gone. */
  stat(path: string): { size: number; mtimeMs: number };
  /** The sessions a record says it was derived from; none when it is gone. Throws when it cannot be read. */
  derivedFrom(path: string): string[];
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

/** Follows a session's chain; remembers each record's head by its size, as the foreign check does. */
export class SessionLineage {
  private readonly deps: LineageDeps;
  private readonly heads = new Map<string, { size: number; from: string[] }>();

  constructor(deps: Partial<LineageDeps> = {}) {
    this.deps = {
      readDir: deps.readDir ?? defaultReadDir,
      stat: deps.stat ?? (path => statSync(path)),
      derivedFrom: deps.derivedFrom ?? derivedFromRecord,
    };
  }

  /**
   * The end of the chain from `start` through the records in `dirs` (absolute project folders, the
   * first holding a session wins). A record gone since its folder was listed is left out. Throws when a
   * folder or a record cannot be read: the caller keeps `start` then, since a chain read in part could
   * stop anywhere.
   */
  follow(dirs: readonly string[], start: string, exclude: ReadonlySet<string> = new Set()): LineageEnd {
    const records = new Map<string, { path: string; size: number; mtimeMs: number }>();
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
    // A record's own id in its lines (a compaction kept in the same record) names no parent.
    const fromOf = (id: string): string[] => {
      const record = records.get(id);
      return record === undefined ? [] : this.derivedFrom(record.path, record.size).filter(other => other !== id);
    };
    let current = start;
    const seen = new Set([start]);
    for (let step = 0; step < MAX_LINEAGE_STEPS; step++) {
      const parent = records.get(current);
      if (parent === undefined) break;
      const children: string[] = [];
      for (const [id, record] of records) {
        if (seen.has(id) || record.mtimeMs < parent.mtimeMs) continue;
        const from = fromOf(id);
        if (!from.includes(current)) continue;
        // It names another record that derives from this one: it descends from that record instead.
        if (from.some(other => other !== current && fromOf(other).includes(current))) continue;
        children.push(id);
      }
      if (children.length > 1) return { end: current, fork: { at: current, children } };
      if (children.length === 0 || exclude.has(children[0])) break;
      current = children[0];
      seen.add(current);
    }
    return { end: current };
  }

  /** A record's `derived-from` sessions, read again only while its head may still change. */
  private derivedFrom(path: string, size: number): string[] {
    const known = this.heads.get(path);
    if (known !== undefined && (known.size === size || known.size >= DERIVED_FROM_HEAD_BYTES)) return known.from;
    const from = this.deps.derivedFrom(path);
    if (this.heads.size >= MAX_HEADS) this.heads.clear();
    this.heads.set(path, { size, from });
    return from;
  }
}
