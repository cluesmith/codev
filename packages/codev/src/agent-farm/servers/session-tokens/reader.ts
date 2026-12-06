/**
 * Spec 2093 (R5): the session-token reader. In the background, every 2 minutes, it turns Claude
 * Code's transcripts and Codex's rollouts into per-block token sums per file; the usage read asks it
 * for each workspace's sums over the window, attributing each file to a workspace as it asks.
 *
 * Cost, on a machine with dozens of agents and large files:
 *
 * - Each pass lists the files modified in the window (a stat walk) and reads only what is new.
 * - The cache, keyed by path and checked against each file's device and inode, holds each file's
 *   read position, its session directory, and its counter (per-block sums; Claude's ids counted,
 *   Codex's last cumulative figure). A file replaced, truncated or with a new inode is read again;
 *   a file no longer listed (older than the window, or gone) leaves the cache; blocks that leave the
 *   window are dropped at each pass.
 * - A file's first read starts where the window does, found by a binary search on its counted
 *   lines (`seek.ts`); a Codex file's baseline is the last `token_count` read back from there, and
 *   one with none within 1 MB, or a file found out of time order, is read from its start instead.
 * - Reads are slices of at most 1 MB, with a yield to Tower's event loop between them; only lines
 *   that can carry what is counted are parsed (a text test first); a line longer than 16 MB is
 *   passed over unparsed. A pass stops after 5 s and the next carries on from where it stopped; a
 *   pass already running when the next is due is not doubled.
 * - A last line without its newline (cut off mid-write) is left for the next pass.
 *
 * What cannot be read is never zero: a source whose folder cannot be listed is `unreadable`; until
 * its first pass reaches the end of every file it is `reading`; a source whose files hold usage lines
 * (Claude's `assistant` lines, Codex's `token_count` events with `info`) but not one of the shape the
 * reader knows is `unreadable`, "unrecognised record format". A file that cannot be opened, and a
 * line that does not parse, are passed over and counted for the note.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { registerTestReset } from '../../../lib/test-env.js';
import { usageWindow } from '../../lib/usage-window.js';
import { resolveUsageHome } from '../quota/usage-home.js';
import { attributeDirectory, resolvedPathKey, workspaceRoots, type WorkspaceRoot } from './attribute.js';
import { ClaudeCounter, claudeCountedAt, claudeCwdOf } from './claude.js';
import { CodexCounter, codexCountedAt, codexCwdOf, codexTotalsOfLine } from './codex.js';
import { addCounts, zeroCounts, type FileCounter, type TokenCounts } from './counts.js';
import { listClaudeTranscripts, listCodexRollouts, type SessionFile, type SessionListing } from './listing.js';
import { lastLineBefore, scanLines, seekWindowStart, type ByteFile } from './seek.js';

/** How often Tower refreshes the figures. */
export const TOKEN_REFRESH_MS = 2 * 60_000;
/** A pass's time budget. */
export const TOKEN_PASS_BUDGET_MS = 5_000;
/** The most a pass reads at once before yielding. */
export const TOKEN_SLICE_BYTES = 1024 * 1024;
/** A line longer than this is passed over unparsed: no line that carries usage is near it. */
export const TOKEN_LINE_CAP_BYTES = 16 * 1024 * 1024;
/** How far into a file its session directory is looked for. */
export const HEAD_LIMIT_BYTES = 1024 * 1024;

/** Why a source whose files hold no line of a shape the reader knows is not known. */
export const UNRECOGNISED_FORMAT = 'unrecognised record format';

export type TokenHarness = 'claude' | 'codex';
export const TOKEN_HARNESSES: readonly TokenHarness[] = ['claude', 'codex'];
const NAMES: Record<TokenHarness, string> = { claude: 'Claude', codex: 'Codex' };

/** A file opened for reading, at the size it was listed with. */
export interface OpenedFile extends ByteFile {
  close(): Promise<void>;
}

export interface SessionTokenPorts {
  /** Epoch ms. */
  now(): number;
  /** Claude Code's `projects` folder. */
  claudeProjectsDir: string;
  /** Codex's `sessions` folder. */
  codexSessionsDir: string;
  /** Opens a file to be read up to `size`; default the file system. */
  open?(file: string, size: number): Promise<OpenedFile>;
  /** Lets Tower's event loop run between slices; default `setImmediate`. */
  yieldToLoop?(): Promise<void>;
  log?(level: 'INFO' | 'WARN', message: string): void;
}

/** A source's state, for the usage read. */
export interface TokenSourceState {
  harness: TokenHarness;
  state: 'read' | 'reading' | 'unreadable';
  /** Why it is not known; on a read source, what was passed over ("2 Claude session files could not be read"). */
  reason: string | null;
}

export interface SessionTokensReport {
  sources: TokenSourceState[];
  /** When the last pass that reached the end of every file finished (epoch ms); null before one. */
  asOf: number | null;
  /** Each workspace's sums, by its listed path (null: in no workspace), from the sources read only. */
  rows: Map<string | null, Partial<Record<TokenHarness, TokenCounts>>>;
}

interface FileEntry {
  harness: TokenHarness;
  dev: number;
  ino: number;
  /** Where the next read starts: a line start. */
  pos: number;
  /** The first read started where the seek landed, not at the file's start. */
  sought: boolean;
  /** The session's directory from the file's head; null when the head names none. */
  headCwd: string | null;
  /** The resolved key of its session directory, once one is known. */
  directoryKey: string | null;
  counter: FileCounter;
  /** Usage lines of the known shape, usage lines of an unknown shape, and lines that did not parse. */
  counted: number;
  unknown: number;
  bad: number;
}

interface SourceProgress {
  /** The last listing's outcome; null before the first. */
  listing: { kind: 'listed' } | { kind: 'unlistable'; code: string } | null;
  /** Every file listed has been read to its end once. */
  firstPassDone: boolean;
  /** Files that could not be opened or read in the last pass. */
  unreadableFiles: number;
}

type FileOutcome = 'done' | 'budget' | 'unreadable' | 'stopped';

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function defaultOpen(file: string, size: number): Promise<OpenedFile> {
  return fs.open(file, 'r').then((handle) => ({
    size,
    async read(position: number, length: number) {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead);
    },
    close: () => handle.close(),
  }));
}

export class SessionTokenReader {
  private readonly entries = new Map<string, FileEntry>();
  private readonly progress: Record<TokenHarness, SourceProgress> = {
    claude: { listing: null, firstPassDone: false, unreadableFiles: 0 },
    codex: { listing: null, firstPassDone: false, unreadableFiles: 0 },
  };
  private asOf: number | null = null;
  /** Why the last pass failed outright; null when it did not. */
  private failure: string | null = null;
  private inFlight: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private readonly open: NonNullable<SessionTokenPorts['open']>;
  private readonly yieldToLoop: NonNullable<SessionTokenPorts['yieldToLoop']>;
  /**
   * The listed workspaces' resolved keys, for the set last asked about: resolving them is synchronous
   * file-system work, kept off each read. Dropped at every pass, so a changed link counts within one.
   */
  private rootsCache: { listed: string; roots: WorkspaceRoot[] } | null = null;
  /** Bytes read from session files since the reader was made. */
  bytesRead = 0;
  /** Passes begun. */
  passes = 0;

  /** Files in the cache. */
  get cachedFiles(): number {
    return this.entries.size;
  }

  constructor(private readonly ports: SessionTokenPorts) {
    this.open = ports.open ?? defaultOpen;
    this.yieldToLoop = ports.yieldToLoop ?? (() => new Promise((resolve) => setImmediate(resolve)));
  }

  /** Refresh now and every {@link TOKEN_REFRESH_MS}, on an unref'd timer. */
  start(): void {
    if (this.timer !== null) return;
    this.stopped = false;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, TOKEN_REFRESH_MS);
    this.timer.unref();
  }

  /** Stop refreshing; a pass running ends at its next slice. */
  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.stopped = true;
  }

  /** One pass; while one runs, that one. */
  refresh(): Promise<void> {
    if (this.inFlight === null) {
      this.inFlight = this.pass()
        .then(() => { this.failure = null; })
        .catch((err: unknown) => {
          this.failure = err instanceof Error ? err.message : String(err);
          this.ports.log?.('WARN', `Session tokens: the pass failed: ${this.failure}`);
        })
        .finally(() => { this.inFlight = null; });
    }
    return this.inFlight;
  }

  /** Each source's state, and each workspace's sums over the window ending at `now`. */
  report(workspaces: readonly string[], now: number = this.ports.now()): SessionTokensReport {
    const windowStart = usageWindow(now).start;
    const sources = TOKEN_HARNESSES.map((harness) => this.sourceState(harness));
    const read = new Set(sources.filter((s) => s.state === 'read').map((s) => s.harness));
    const roots = this.rootsOf(workspaces);
    const rows: SessionTokensReport['rows'] = new Map();
    for (const entry of this.entries.values()) {
      if (!read.has(entry.harness)) continue;
      let sum: TokenCounts | null = null;
      for (const [block, counts] of entry.counter.blocks) {
        if (block < windowStart) continue;
        sum ??= zeroCounts();
        addCounts(sum, counts);
      }
      if (sum === null) continue;
      const workspace = attributeDirectory(this.directoryKeyOf(entry), roots);
      const row = rows.get(workspace) ?? {};
      const into = row[entry.harness] ?? zeroCounts();
      addCounts(into, sum);
      row[entry.harness] = into;
      rows.set(workspace, row);
    }
    return { sources, asOf: this.asOf, rows };
  }

  private sourceState(harness: TokenHarness): TokenSourceState {
    const name = NAMES[harness];
    if (this.failure !== null) return { harness, state: 'unreadable', reason: `${name}'s session records could not be read: ${this.failure}` };
    const progress = this.progress[harness];
    if (progress.listing?.kind === 'unlistable') {
      return { harness, state: 'unreadable', reason: `could not list ${name}'s session records (${progress.listing.code})` };
    }
    if (progress.listing === null || !progress.firstPassDone) return { harness, state: 'reading', reason: null };
    let counted = 0;
    let unknown = 0;
    let bad = 0;
    for (const entry of this.entries.values()) {
      if (entry.harness !== harness) continue;
      counted += entry.counted;
      unknown += entry.unknown;
      bad += entry.bad;
    }
    if (unknown > 0 && counted === 0) return { harness, state: 'unreadable', reason: UNRECOGNISED_FORMAT };
    const passedOver = [
      ...(progress.unreadableFiles > 0 ? [`${plural(progress.unreadableFiles, `${name} session file`, `${name} session files`)} could not be read`] : []),
      ...(bad > 0 ? [`${plural(bad, `${name} line`, `${name} lines`)} could not be parsed`] : []),
    ];
    return { harness, state: 'read', reason: passedOver.length > 0 ? passedOver.join('; ') : null };
  }

  /** The key of the file's session directory: its head's, else the first a counted line named. */
  private directoryKeyOf(entry: FileEntry): string | null {
    if (entry.directoryKey === null) {
      const cwd = entry.headCwd ?? entry.counter.lineCwd;
      if (cwd !== null) entry.directoryKey = resolvedPathKey(cwd);
    }
    return entry.directoryKey;
  }

  private list(harness: TokenHarness, since: number): Promise<SessionListing> {
    return harness === 'claude'
      ? listClaudeTranscripts(this.ports.claudeProjectsDir, since)
      : listCodexRollouts(this.ports.codexSessionsDir, since);
  }

  private rootsOf(workspaces: readonly string[]): WorkspaceRoot[] {
    const listed = workspaces.join('\0');
    if (this.rootsCache === null || this.rootsCache.listed !== listed) this.rootsCache = { listed, roots: workspaceRoots(workspaces) };
    return this.rootsCache.roots;
  }

  private async pass(): Promise<void> {
    this.passes++;
    this.rootsCache = null;
    const started = this.ports.now();
    const deadline = started + TOKEN_PASS_BUDGET_MS;
    const windowStart = usageWindow(started).start;

    const work: Array<{ harness: TokenHarness; file: SessionFile }> = [];
    for (const harness of TOKEN_HARNESSES) {
      const listing = await this.list(harness, windowStart);
      const progress = this.progress[harness];
      const listed = new Set(listing.kind === 'listed' ? listing.files.map((f) => f.file) : []);
      // Files no longer listed (older than the window, or gone), and every file of a source that
      // cannot be listed, leave the cache.
      for (const [file, entry] of [...this.entries]) {
        if (entry.harness === harness && !listed.has(file)) this.entries.delete(file);
      }
      if (listing.kind === 'unlistable') {
        if (progress.listing?.kind !== 'unlistable') {
          this.ports.log?.('WARN', `Session tokens: could not list ${NAMES[harness]}'s session records (${listing.code})`);
        }
        progress.listing = { kind: 'unlistable', code: listing.code };
        continue;
      }
      progress.listing = { kind: 'listed' };
      for (const file of listing.files) work.push({ harness, file });
    }
    for (const entry of this.entries.values()) entry.counter.prune(windowStart);

    // Smaller files first, so a pass the budget stops has finished as many as it could.
    work.sort((a, b) => a.file.size - b.file.size || (a.file.file < b.file.file ? -1 : 1));
    const unreadable: Record<TokenHarness, number> = { claude: 0, codex: 0 };
    const unfinished: Record<TokenHarness, boolean> = { claude: false, codex: false };
    let outOfTime = false;
    for (const { harness, file } of work) {
      if (this.stopped) return;
      if (outOfTime || this.ports.now() >= deadline) {
        outOfTime = true;
        unfinished[harness] = true;
        continue;
      }
      const outcome = await this.readFile(harness, file, windowStart, deadline);
      if (outcome === 'stopped') return;
      if (outcome === 'unreadable') unreadable[harness]++;
      if (outcome === 'budget') {
        outOfTime = true;
        unfinished[harness] = true;
      }
    }
    for (const harness of TOKEN_HARNESSES) {
      const progress = this.progress[harness];
      if (progress.listing?.kind !== 'listed') continue;
      progress.unreadableFiles = unreadable[harness];
      if (!unfinished[harness]) progress.firstPassDone = true;
    }
    if (outOfTime) this.ports.log?.('INFO', `Session tokens: the pass stopped at its ${TOKEN_PASS_BUDGET_MS} ms budget; the next carries on`);
    else this.asOf = this.ports.now();
  }

  private async readFile(harness: TokenHarness, listed: SessionFile, windowStart: number, deadline: number): Promise<FileOutcome> {
    let entry = this.entries.get(listed.file);
    if (entry && (entry.dev !== listed.dev || entry.ino !== listed.ino || listed.size < entry.pos)) {
      // Replaced or truncated: read again from its window start.
      this.entries.delete(listed.file);
      entry = undefined;
    }
    if (entry && entry.pos >= listed.size) return 'done';
    let opened: OpenedFile;
    try {
      opened = await this.open(listed.file, listed.size);
    } catch {
      return 'unreadable';
    }
    // Every byte read is counted: the seek's and the read-back's as well as the slices'.
    const file: OpenedFile = {
      size: opened.size,
      read: async (position, length) => {
        const bytes = await opened.read(position, length);
        this.bytesRead += bytes.length;
        return bytes;
      },
      close: () => opened.close(),
    };
    try {
      if (!entry) {
        entry = await this.firstRead(harness, listed, file, windowStart, true);
        this.entries.set(listed.file, entry);
      }
      let outcome = await this.readForward(entry, file, windowStart, deadline);
      if (entry.sought && entry.counter.orderBroken) {
        // Out of time order: what the seek passed over may hold lines inside the window.
        entry = await this.firstRead(harness, listed, file, windowStart, false);
        this.entries.set(listed.file, entry);
        if (outcome !== 'budget' && outcome !== 'stopped') outcome = await this.readForward(entry, file, windowStart, deadline);
      }
      return outcome;
    } catch {
      // A read that failed partway leaves nothing of the file that can be trusted.
      this.entries.delete(listed.file);
      return 'unreadable';
    } finally {
      await file.close().catch(() => {});
    }
  }

  /** A new entry: the file's session directory, and where its first read starts. */
  private async firstRead(harness: TokenHarness, listed: SessionFile, file: OpenedFile, windowStart: number, seek: boolean): Promise<FileEntry> {
    const cwdOf = harness === 'claude' ? claudeCwdOf : codexCwdOf;
    let headCwd: string | null = null;
    // Claude names it on most lines, from the first that has one; Codex on its first line only.
    await scanLines(file, 0, file.size, HEAD_LIMIT_BYTES, (line) => {
      headCwd = cwdOf(line.bytes);
      return headCwd !== null || harness === 'codex';
    });

    let pos = 0;
    let sought = false;
    let baseline: TokenCounts | null = null;
    if (seek) {
      const found = await seekWindowStart(file, windowStart, harness === 'claude' ? claudeCountedAt : codexCountedAt);
      if (found.ordered && found.offset > 0) {
        if (harness === 'claude') {
          pos = found.offset;
          sought = true;
        } else {
          const back = await lastLineBefore(file, found.offset, codexTotalsOfLine);
          // With none within reach, the baseline is found by reading the file from its start.
          if (back !== 'limit') {
            pos = found.offset;
            sought = true;
            baseline = back.found?.totals ?? null;
          }
        }
      }
    }
    return {
      harness,
      dev: listed.dev,
      ino: listed.ino,
      pos,
      sought,
      headCwd,
      directoryKey: null,
      counter: harness === 'claude' ? new ClaudeCounter() : new CodexCounter(baseline),
      counted: 0,
      unknown: 0,
      bad: 0,
    };
  }

  /** Read the file from the entry's position to its listed size, in slices, within the budget. */
  private async readForward(entry: FileEntry, file: OpenedFile, windowStart: number, deadline: number): Promise<FileOutcome> {
    let lineStart = entry.pos;
    let readAt = entry.pos;
    let carry: Buffer[] = [];
    let carried = 0;
    let skipping = false;
    let first = true;
    while (readAt < file.size) {
      if (!first) await this.yieldToLoop();
      first = false;
      if (this.stopped) return 'stopped';
      if (this.ports.now() >= deadline) {
        entry.pos = lineStart;
        return 'budget';
      }
      const chunk = await file.read(readAt, Math.min(TOKEN_SLICE_BYTES, file.size - readAt));
      if (chunk.length === 0) break;
      let at = 0;
      let newline = chunk.indexOf(0x0a);
      while (newline !== -1) {
        if (skipping) {
          skipping = false;
        } else {
          const bytes = carried > 0 ? Buffer.concat([...carry, chunk.subarray(at, newline)]) : chunk.subarray(at, newline);
          this.countLine(entry, bytes, windowStart);
        }
        carry = [];
        carried = 0;
        lineStart = readAt + newline + 1;
        at = newline + 1;
        newline = chunk.indexOf(0x0a, at);
      }
      if (at < chunk.length && !skipping) {
        carry.push(chunk.subarray(at));
        carried += chunk.length - at;
        if (carried > TOKEN_LINE_CAP_BYTES) {
          skipping = true;
          carry = [];
          carried = 0;
        }
      }
      readAt += chunk.length;
    }
    // A last line without its newline is left for the next pass.
    entry.pos = lineStart;
    return 'done';
  }

  private countLine(entry: FileEntry, bytes: Buffer, windowStart: number): void {
    if (bytes.length === 0 || (bytes.length === 1 && bytes[0] === 0x0d)) return;
    const kind = entry.counter.line(bytes, windowStart);
    if (kind === 'counted') entry.counted++;
    else if (kind === 'unknown') entry.unknown++;
    else if (kind === 'bad') entry.bad++;
  }
}

let towerReader: SessionTokenReader | null = null;
registerTestReset(() => {
  towerReader?.stop();
  towerReader = null;
});

/** Why the tokens are not known when Tower's reader is not running. */
export const SESSION_TOKENS_NOT_RUNNING = 'the session-record reader is not running';

/**
 * Start Tower's reader over the usage home's folders (R11): none under a test without a fixture
 * home. Refreshes now and every 2 minutes, off the request path.
 */
export function startSessionTokens(log?: SessionTokenPorts['log']): void {
  if (towerReader !== null) return;
  const home = resolveUsageHome();
  if (home.kind === 'off') return;
  towerReader = new SessionTokenReader({
    now: () => Date.now(),
    claudeProjectsDir: path.join(home.paths.claudeConfigDir, 'projects'),
    codexSessionsDir: path.join(home.paths.codexHome, 'sessions'),
    log,
  });
  towerReader.start();
}

export function stopSessionTokens(): void {
  towerReader?.stop();
  towerReader = null;
}

/** Tower's reader's report; null when it is not running. */
export function sessionTokensReport(workspaces: readonly string[], now: number): SessionTokensReport | null {
  return towerReader?.report(workspaces, now) ?? null;
}
