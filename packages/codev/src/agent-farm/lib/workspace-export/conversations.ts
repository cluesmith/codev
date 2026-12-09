/**
 * Spec 2104 (X5, "Conversations"): which Claude Code transcripts travel with a workspace.
 *
 * Claude Code stores each session as `<projectsRoot>/<encode(cwd)>/<session>.jsonl`, with an
 * optional `<session>/` folder beside it. The encoding is lossy (`/x/a.b` and `/x/a-b` share
 * one folder; `/x/ws` is a prefix of `/x/ws-other`), so a folder name never decides alone:
 * each transcript travels only when every `cwd` its records name is a known path or lies under
 * the workspace path (an agent that changes directory names several), and anything uncertain
 * stays (fail closed) and is counted.
 */

import { closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, type Stats } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { encodeClaudeProjectDir } from '../../utils/claude-session-discovery.js';
import { isWithin } from '../workspace-removal-contract.js';
import { printable } from '../unprintable.js';
import { lastCompleteLineLengthOfFd } from '../workspace-archive/jsonl.js';

const JSONL_EXT = '.jsonl';
const READ_CHUNK = 1024 * 1024;
/** encodeClaudeProjectDir keeps this many characters of a longer name, then adds a hash. */
const ENCODED_NAME_KEPT = 200;

/** One entry of the conversations part, in write order (a folder before its contents). */
export interface ConversationEntry {
  type: 'directory' | 'file';
  /** `/`-separated, relative to the projects root: `<folder>` or `<folder>/<…>`. */
  relPath: string;
  absPath: string;
  /** A `.jsonl` file: copied only up to its last complete line (X7). */
  jsonl: boolean;
  /**
   * A session transcript: the length its `cwd` was checked at. Lines appended later were
   * never checked, so the archive carries at most this many bytes of it.
   */
  checkedBytes?: number;
}

export type UncarriedReason = 'no-cwd' | 'malformed' | 'outside' | 'unreadable';

export interface UncarriedSession {
  folder: string;
  session: string;
  reason: UncarriedReason;
}

export interface FolderOutcome {
  folder: string;
  /**
   * The sessions carried from this folder, per the path each is counted under: the folder's own
   * known path when the session names it, else the first `cwd` it names (a collided folder can
   * hold two).
   */
  carried: { cwd: string; sessions: number }[];
  /**
   * The folder's content other than its sessions (Claude Code's `memory/`, for example):
   * `carried` only when the folder is unambiguously one known path's; `left` names it as
   * staying behind; `none` when there is none.
   */
  otherContent: 'none' | 'carried' | 'left';
  /** The top-level names of that other content. */
  otherItems: string[];
}

export interface SkippedConversationItem {
  /** `/`-separated, relative to the projects root. */
  path: string;
  kind: 'symbolic link' | 'socket' | 'FIFO' | 'device' | 'unexpected type';
}

export interface ConversationSelection {
  entries: ConversationEntry[];
  folders: FolderOutcome[];
  uncarried: UncarriedSession[];
  /** Links and special files under a carried item: the archive holds files and folders only. */
  skipped: SkippedConversationItem[];
  /** Counted-under path → carried session id → its bytes (transcript to its last complete line, plus its folder). */
  sessionsByCwd: Map<string, Map<string, number>>;
}

/**
 * Where Claude Code keeps conversation folders under a home directory, one folder per working
 * directory (`~/.claude/projects`). Export reads from it, import writes into it, and removing a
 * copy deletes from it only the folders its import created.
 */
export function conversationsRoot(homeDir: string): string {
  return join(homeDir, '.claude', 'projects');
}

/**
 * The paths whose conversations may travel (Conversations, step 1): the workspace path, each
 * builder row's worktree, and each directory under `<workspace>/.builders/` that holds a
 * `.git` entry (a git worktree). In that order, without repeats.
 */
export function knownConversationPaths(workspacePath: string, builderWorktrees: readonly string[]): string[] {
  const paths = new Set<string>([workspacePath, ...builderWorktrees]);
  const buildersDir = join(workspacePath, '.builders');
  let names: string[];
  try {
    names = readdirSync(buildersDir).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [...paths];
    throw err;
  }
  for (const name of names) {
    const dir = join(buildersDir, name);
    if (!lstatSync(dir).isDirectory()) continue;
    if (lstatOrNull(join(dir, '.git')) !== null) paths.add(dir);
  }
  return [...paths];
}

/**
 * Select the transcripts of `workspacePath` under `projectsRoot` (normally
 * `~/.claude/projects`) by the spec's per-session rule. `knownPaths` comes from
 * {@link knownConversationPaths}. Reads only; never follows a link.
 */
export function selectConversations(
  projectsRoot: string,
  workspacePath: string,
  knownPaths: readonly string[],
): ConversationSelection {
  const selection: ConversationSelection = {
    entries: [], folders: [], uncarried: [], skipped: [], sessionsByCwd: new Map(),
  };

  let folderNames: string[];
  try {
    folderNames = readdirSync(projectsRoot).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return selection;
    throw err;
  }

  const known = new Set(knownPaths);
  const pathOfFolder = new Map<string, string[]>();
  for (const p of knownPaths) {
    const folder = encodeClaudeProjectDir(p);
    pathOfFolder.set(folder, [...(pathOfFolder.get(folder) ?? []), p]);
  }
  const prefix = `${encodeClaudeProjectDir(workspacePath).slice(0, ENCODED_NAME_KEPT)}-`;
  const carriable = carriableCwd(workspacePath, known);

  for (const folder of folderNames) {
    if (!pathOfFolder.has(folder) && !folder.startsWith(prefix)) continue;
    const folderPath = join(projectsRoot, folder);
    const st = lstatSync(folderPath);
    if (!st.isDirectory()) {
      selection.skipped.push({ path: folder, kind: specialKind(st) });
      continue;
    }
    selectFromFolder(selection, folder, folderPath, carriable, pathOfFolder.get(folder) ?? []);
  }
  return selection;
}

/** Step 3's rule: a `cwd` a carried transcript may name is a known path or lies under the workspace. */
function carriableCwd(workspacePath: string, known: ReadonlySet<string>): (cwd: string) => boolean {
  return (cwd) => known.has(cwd) || isWithin(workspacePath, cwd);
}

const UNCARRIED_WORDS: Record<UncarriedReason, string> = {
  'no-cwd': 'records no cwd',
  malformed: 'is not in the shape Claude Code writes',
  outside: 'names a cwd that is neither a known path of this workspace nor inside it',
  unreadable: 'could not be read',
};

/**
 * Import's check that a conversation folder it wrote holds only what export carries (Spec 2104,
 * Conversations steps 3-4), or why not; null when it does. Every transcript names only cwds that
 * are known paths or inside the workspace, there is at least one, and a folder that is not a known
 * path's own holds nothing but transcripts and their session folders. The folder name cannot tell
 * `/x/ws/other` from a sibling `/x/ws-other` (both `-x-ws-other`), so without this a crafted
 * archive could seed another path's conversations, or its memory, under this import.
 */
export function conversationFolderContentRefusal(
  folderPath: string,
  workspacePath: string,
  knownPaths: readonly string[],
): string | null {
  const carriable = carriableCwd(workspacePath, new Set(knownPaths));
  const ownFolder = knownPaths.some((p) => encodeClaudeProjectDir(p) === basename(folderPath));
  const entries = readdirSync(folderPath, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  const sessions = new Set(entries.filter((e) => e.name.endsWith(JSONL_EXT)).map((e) => e.name.slice(0, -JSONL_EXT.length)));
  if (sessions.size === 0) return "holds no transcript, so nothing shows it is this workspace's";
  for (const entry of entries) {
    if (entry.name.endsWith(JSONL_EXT)) {
      const name = printable(entry.name);
      if (!entry.isFile()) return `holds ${name}, which is not a file`;
      const verdict = readTranscriptCwds(join(folderPath, entry.name));
      if ('reason' in verdict) return `holds ${name}, which ${UNCARRIED_WORDS[verdict.reason]}`;
      const outside = verdict.cwds.find((cwd) => !carriable(cwd));
      if (outside !== undefined) return `holds ${name}, which ${UNCARRIED_WORDS.outside} (${printable(outside)})`;
    } else if (!ownFolder && !(entry.isDirectory() && sessions.has(entry.name))) {
      return `holds ${printable(entry.name)}; only a known path's own folder carries anything besides transcripts and their session folders`;
    }
  }
  return null;
}

function selectFromFolder(
  selection: ConversationSelection,
  folder: string,
  folderPath: string,
  carriable: (cwd: string) => boolean,
  folderKnownPaths: readonly string[],
): void {
  const names = readdirSync(folderPath).sort();
  const sessions = new Set(names.filter((n) => n.endsWith(JSONL_EXT)).map((n) => n.slice(0, -JSONL_EXT.length)));
  const carried = new Map<string, { cwd: string; bytes: number }>();

  for (const session of sessions) {
    const transcript = join(folderPath, session + JSONL_EXT);
    const st = lstatSync(transcript);
    if (!st.isFile()) {
      selection.skipped.push({ path: `${folder}/${session}${JSONL_EXT}`, kind: specialKind(st) });
      continue;
    }
    const verdict = readTranscriptCwds(transcript);
    if ('reason' in verdict) {
      selection.uncarried.push({ folder, session, reason: verdict.reason });
    } else if (!verdict.cwds.every(carriable)) {
      selection.uncarried.push({ folder, session, reason: 'outside' });
    } else {
      const countedUnder = folderKnownPaths.find((p) => verdict.cwds.includes(p)) ?? verdict.cwds[0];
      carried.set(session, { cwd: countedUnder, bytes: verdict.bytes });
    }
  }

  const otherItems = names.filter((n) => {
    if (n.endsWith(JSONL_EXT) && sessions.has(n.slice(0, -JSONL_EXT.length))) return false;
    return !sessions.has(n);
  });
  // Step 4: the folder is this workspace's when it is a known path's folder and every transcript
  // in it (a link named like one included) travels; at least one must, or nothing shows whose
  // the folder is. A colliding path's session names that path, which lies outside, so it stays.
  const unambiguous = folderKnownPaths.length > 0 && carried.size > 0 && carried.size === sessions.size;

  if (carried.size > 0) selection.entries.push({ type: 'directory', relPath: folder, absPath: folderPath, jsonl: false });

  const perCwd = new Map<string, number>();
  for (const [session, { cwd, bytes }] of carried) {
    const relPath = `${folder}/${session}${JSONL_EXT}`;
    selection.entries.push({
      type: 'file', relPath, absPath: join(folderPath, session + JSONL_EXT), jsonl: true, checkedBytes: bytes,
    });
    let total = bytes;
    const sessionDir = join(folderPath, session);
    const dirStat = lstatOrNull(sessionDir);
    if (dirStat !== null) {
      if (dirStat.isDirectory()) total += addTree(selection, `${folder}/${session}`, sessionDir);
      else selection.skipped.push({ path: `${folder}/${session}`, kind: specialKind(dirStat) });
    }
    perCwd.set(cwd, (perCwd.get(cwd) ?? 0) + 1);
    const byId = selection.sessionsByCwd.get(cwd) ?? new Map<string, number>();
    byId.set(session, total);
    selection.sessionsByCwd.set(cwd, byId);
  }

  if (unambiguous) {
    for (const name of otherItems) addItem(selection, `${folder}/${name}`, join(folderPath, name));
  }

  selection.folders.push({
    folder,
    carried: [...perCwd].map(([cwd, count]) => ({ cwd, sessions: count })),
    otherContent: otherItems.length === 0 ? 'none' : unambiguous ? 'carried' : 'left',
    otherItems,
  });
}

/** Add a file or a folder (recursively) to the entries; returns the bytes of files added. */
function addItem(selection: ConversationSelection, relPath: string, absPath: string): number {
  const st = lstatSync(absPath);
  if (st.isDirectory()) return addTree(selection, relPath, absPath);
  if (st.isFile()) {
    selection.entries.push({ type: 'file', relPath, absPath, jsonl: relPath.endsWith(JSONL_EXT) });
    return st.size;
  }
  selection.skipped.push({ path: relPath, kind: specialKind(st) });
  return 0;
}

function addTree(selection: ConversationSelection, relPath: string, absPath: string): number {
  selection.entries.push({ type: 'directory', relPath, absPath, jsonl: false });
  let bytes = 0;
  for (const name of readdirSync(absPath).sort()) {
    bytes += addItem(selection, `${relPath}/${name}`, join(absPath, name));
  }
  return bytes;
}

type TranscriptVerdict = { cwds: string[]; bytes: number } | { reason: UncarriedReason };

/**
 * Every `cwd` a transcript's records name, in the order first named, read line by line up to its
 * last complete line (a session being written ends in a partial one, X7). Every complete line
 * must be a JSON object, and every top-level `cwd` an absolute path; no `cwd` at all, or anything
 * malformed, is a reason not to carry it.
 */
export function readTranscriptCwds(path: string): TranscriptVerdict {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return { reason: 'unreadable' };
  }
  try {
    const length = lastCompleteLineLengthOfFd(fd, fstatSync(fd).size);
    const cwds = new Set<string>();
    let malformed = false;
    const onLine = (line: Buffer) => {
      const text = line.toString('utf8').trim();
      if (text === '') return;
      let record: unknown;
      try {
        record = JSON.parse(text);
      } catch {
        malformed = true;
        return;
      }
      if (typeof record !== 'object' || record === null || Array.isArray(record)) {
        malformed = true;
        return;
      }
      if (!Object.hasOwn(record, 'cwd')) return;
      const cwd = (record as Record<string, unknown>).cwd;
      if (typeof cwd !== 'string' || !isAbsolute(cwd)) malformed = true;
      else cwds.add(cwd);
    };
    forEachLine(fd, length, onLine, () => malformed);
    if (malformed) return { reason: 'malformed' };
    if (cwds.size === 0) return { reason: 'no-cwd' };
    return { cwds: [...cwds], bytes: length };
  } catch {
    return { reason: 'unreadable' };
  } finally {
    closeSync(fd);
  }
}

/** Calls `onLine` for each newline-terminated line of the first `length` bytes. */
function forEachLine(fd: number, length: number, onLine: (line: Buffer) => void, stop: () => boolean): void {
  const chunk = Buffer.allocUnsafe(READ_CHUNK);
  let carry: Buffer = Buffer.alloc(0);
  let position = 0;
  while (position < length && !stop()) {
    const read = readSync(fd, chunk, 0, Math.min(READ_CHUNK, length - position), position);
    if (read === 0) throw new Error(`${length - position} bytes short`);
    position += read;
    let data = Buffer.concat([carry, chunk.subarray(0, read)]);
    let newline = data.indexOf(0x0a);
    while (newline >= 0) {
      onLine(data.subarray(0, newline));
      data = data.subarray(newline + 1);
      newline = data.indexOf(0x0a);
    }
    carry = Buffer.from(data);
  }
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function specialKind(st: Stats): SkippedConversationItem['kind'] {
  if (st.isSymbolicLink()) return 'symbolic link';
  if (st.isSocket()) return 'socket';
  if (st.isFIFO()) return 'FIFO';
  if (st.isBlockDevice() || st.isCharacterDevice()) return 'device';
  return 'unexpected type';
}
