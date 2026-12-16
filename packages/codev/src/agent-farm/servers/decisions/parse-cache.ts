// The Decisions files' parses, kept for the Machine view's machine-scope reads (Spec 2045).
//
// The Machine view polls every running workspace's Decisions file, and `GET /api/machine` counts every
// known workspace's open items. The dashboard's own route parses its one file on every read; across
// a machine that is wasted work, so each workspace's parse is kept, keyed by the file's canonical path,
// its modification time at the file system's full resolution, its size and its inode. A read with
// nothing changed resolves the configured path and stats the file: it neither reads nor parses it.
//
// - The configured path comes from `configuredDecisionsPath(…, { fresh: false })`, the memo the
//   dashboard's state flag uses, so a changed `dashboard.decisionsFile` is picked up within
//   CONFIGURED_PATH_MEMO_MS and the config is not read on every poll.
// - Where the file system reports inode 0 (some Windows file systems), the key is the time and size.
// - A file holding a time-only stamp, a question's or an answer's included, is parsed on every read, as the tab's route parses it: the
//   parser reads such a stamp as today, so the same bytes give other instants after midnight. A reader
//   that uses no instant from the file asks for `anyDay` and is given the parse already made (Spec
//   2296: Tower's comparison of the Attention lists, which runs all day with no page open).
// - An edit that leaves time, size and inode all unchanged is missed until the next edit (accepted
//   by the spec).
// Nothing here writes, and nothing here is the source of truth: the file is. Each read that found a
// file, or found there is none, is also told to `seen`, which feeds the Attention log (Spec 2303): it
// adds no read and no call to these deps.

import { promises as fsp, type BigIntStats } from 'node:fs';
import path from 'node:path';
import type { DecisionsDocument, MachineDecisionsOpen, MachineDecisionsWorkspace } from '@cluesmith/codev-types';
import { configuredDecisionsPath, resolveDecisionsPath, type ResolvedDecisionsPath } from './file.js';
import { parseDecisions, toDecisionsDocument } from './parse.js';
import { NO_FILE_VERSION } from './recorder.js';

/** One workspace's Decisions file, as the Machine view's reads report it. */
export type DecisionsFileRead = Omit<MachineDecisionsWorkspace, 'path' | 'name' | 'requests'>;

/** What the cache reads the disk and parses with, so tests can watch and steer it. */
export interface DecisionsParseCacheDeps {
  /** The file's identity at full resolution: `stat(…, { bigint: true })`. */
  stat(canonicalPath: string): Promise<Pick<BigIntStats, 'mtimeNs' | 'size' | 'ino'>>;
  readFile(canonicalPath: string): Promise<Buffer>;
  /** The Decisions tab's parse of the file's text, displayed under `displayPath`. */
  parse(text: string, displayPath: string): DecisionsDocument;
}

const DISK_DEPS: DecisionsParseCacheDeps = {
  stat: (canonicalPath) => fsp.stat(canonicalPath, { bigint: true }),
  readFile: (canonicalPath) => fsp.readFile(canonicalPath),
  parse: (text, displayPath) => toDecisionsDocument(parseDecisions(text), displayPath),
};

/** How a read is to be answered. */
export interface DecisionsReadOptions {
  /**
   * Reuse the parse of an unchanged file also when it holds a time-only stamp. Its instants may then be
   * another day's, so only for a reader that uses none of them.
   */
  anyDay?: boolean;
}

/**
 * Spec 2303: told of each read that answered what is open: the file's version and text, or
 * {@link NO_FILE_VERSION} and null when there is none. A read that could not tell is not told. It must
 * not throw.
 */
export type DecisionsFileSeen = (workspacePath: string, version: string, text: string | null) => void;

interface Entry {
  key: string;
  /** The file's text, kept for `seen`: a list is stored at a later read than the one that parsed it. */
  text: string;
  /** Handed out by reference on every hit, to both machine reads: callers must not mutate it. */
  open: MachineDecisionsOpen;
  /** It holds a time-only stamp, so it is parsed on every read but an `anyDay` one. */
  timeOnly: boolean;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null | undefined)?.code === 'ENOENT';
}

function cannotTell(reason: string): DecisionsFileRead {
  return { hasFile: null, filePath: null, open: null, reason };
}

function noFile(displayPath: string): DecisionsFileRead {
  return { hasFile: false, filePath: displayPath, open: null, reason: null };
}

function unreadable(displayPath: string, err: unknown): DecisionsFileRead {
  return { hasFile: true, filePath: displayPath, open: null, reason: `${displayPath} could not be read: ${message(err)}` };
}

/** The cache key: the file and how it is displayed, its time at full resolution, size and inode. */
function keyOf(resolved: { canonicalPath: string; displayPath: string }, stat: Pick<BigIntStats, 'mtimeNs' | 'size' | 'ino'>): string {
  const inode = stat.ino === 0n ? '' : stat.ino.toString();
  return [resolved.canonicalPath, resolved.displayPath, stat.mtimeNs.toString(), stat.size.toString(), inode].join('\0');
}

export class DecisionsParseCache {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly deps: DecisionsParseCacheDeps = DISK_DEPS,
    private readonly seen?: DecisionsFileSeen,
  ) {}

  /**
   * Read `workspacePaths`' Decisions files, after dropping the entries of workspaces not in `known`.
   * One workspace that cannot be read never fails the others: its answer carries the reason.
   */
  async readMany(workspacePaths: readonly string[], known: readonly string[], options: DecisionsReadOptions = {}): Promise<DecisionsFileRead[]> {
    const keep = new Set(known);
    for (const workspacePath of this.entries.keys()) {
      if (!keep.has(workspacePath)) this.entries.delete(workspacePath);
    }
    return Promise.all(workspacePaths.map((workspacePath) => this.readOne(workspacePath, options)));
  }

  /**
   * One workspace's Decisions file, keeping every other entry (Spec 2209: the overview's count). A
   * failure is the answer's reason, never a throw.
   */
  readOne(workspacePath: string, options: DecisionsReadOptions = {}): Promise<DecisionsFileRead> {
    return this.read(workspacePath, options).catch((err: unknown) => {
      this.entries.delete(workspacePath);
      return cannotTell(`the Decisions file could not be read: ${message(err)}`);
    });
  }

  /** One workspace's Decisions file: from the cache when its key is unchanged, else read and parsed. */
  async read(workspacePath: string, options: DecisionsReadOptions = {}): Promise<DecisionsFileRead> {
    const drop = (read: DecisionsFileRead): DecisionsFileRead => {
      this.entries.delete(workspacePath);
      if (read.hasFile === false) this.seen?.(workspacePath, NO_FILE_VERSION, null);
      return read;
    };
    if (!path.isAbsolute(workspacePath)) return drop(cannotTell('not a local path'));

    let configured: string;
    try {
      configured = configuredDecisionsPath(workspacePath, { fresh: false });
    } catch (err) {
      return drop(cannotTell(`the codev config could not be loaded: ${message(err)}`));
    }
    let resolved: ResolvedDecisionsPath;
    try {
      resolved = await resolveDecisionsPath(workspacePath, configured);
    } catch (err) {
      return drop(cannotTell(`whether there is a Decisions file at ${configured} could not be told: ${message(err)}`));
    }
    if (!resolved.inside) {
      return drop(cannotTell(`the Decisions file ${configured} resolves to ${resolved.canonicalPath}, outside the workspace, so it was not read`));
    }
    const { canonicalPath, displayPath } = resolved;
    if (!resolved.exists) return drop(noFile(displayPath));

    let key: string;
    try {
      key = keyOf(resolved, await this.deps.stat(canonicalPath));
    } catch (err) {
      return drop(isMissing(err) ? noFile(displayPath) : unreadable(displayPath, err));
    }
    const cached = this.entries.get(workspacePath);
    if (cached && cached.key === key && (!cached.timeOnly || options.anyDay === true)) {
      this.seen?.(workspacePath, cached.open.version, cached.text);
      return { hasFile: true, filePath: displayPath, open: cached.open, reason: null };
    }

    // Stat before read: an edit landing between the two is stored under the older key, so the next
    // read sees a changed key and parses again, never the reverse.
    let bytes: Buffer;
    try {
      bytes = await this.deps.readFile(canonicalPath);
    } catch (err) {
      return drop(isMissing(err) ? noFile(displayPath) : unreadable(displayPath, err));
    }
    const text = bytes.toString('utf8');
    const { ruledMarkdown: _ruled, ...open } = this.deps.parse(text, displayPath);
    const timeOnly = open.items.some((item) => item.stamp?.timeOnly === true || item.qa.some((entry) => entry.timeOnly === true));
    this.entries.set(workspacePath, { key, text, open, timeOnly });
    this.seen?.(workspacePath, open.version, text);
    return { hasFile: true, filePath: displayPath, open, reason: null };
  }
}
