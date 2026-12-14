// Discover the most-recent Claude conversation session for a given working
// directory by inspecting Claude Code's on-disk session store.
//
// Claude Code automatically persists every interactive session to
//   ~/.claude/projects/<encoded-cwd>/<session-uuid>.jsonl
// where the encoding replaces every character of the absolute path that is not
// [A-Za-z0-9] with '-' (see encodeClaudeProjectDir for the measured rule).
// We use the newest jsonl by mtime as a stand-in for "the last conversation
// that ran in this directory" so reviving a dead builder can resume via
// `claude --resume <uuid>` without any spawn-time bookkeeping.
//
// This is intentionally a heuristic — multiple jsonl files in the same
// directory mean multiple past sessions, and we pick the most recent. For
// builder worktrees (Agent-Farm-managed paths, effectively private cwds) that
// almost always means the right one. Architect launch no longer uses discovery
// at all (Issue #1145): it resumes solely from the session id stored on the
// workspace-scoped architect row, after verifySessionOwnership (below)
// confirms the session still exists on disk.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const JSONL_EXT = '.jsonl';

/** Longest encoded name Claude Code keeps whole; a longer one is cut and given a hash. */
const CLAUDE_PROJECT_DIR_MAX = 200;

/**
 * Encode an absolute path to the directory name Claude Code uses under
 * ~/.claude/projects/. One rule on every platform (Issue #2066), as measured
 * with the real binary (Claude Code 2.1.336, macOS, isolated HOME, 2026-12-03):
 *
 *   1. The path is NFC-normalized: a decomposed 'é' (e + U+0301) maps like the
 *      precomposed one.
 *   2. Every UTF-16 code unit that is not [A-Za-z0-9] becomes '-': non-ASCII
 *      letters included, and an astral character (two code units) becomes '--'.
 *   3. A result longer than 200 characters keeps its first 200 and gains '-'
 *      plus the base-36 absolute value of a 32-bit string hash of the
 *      normalized path (step 1's output, before step 2): `hash * 31 + unit`
 *      over its UTF-16 code units, wrapped to a signed 32-bit integer. This
 *      hash is reverse-engineered: it reproduces the three over-200 folder
 *      names Claude Code 2.1.336 wrote, and nothing more is known of it. If a
 *      later release hashes differently, the folder computed here is absent,
 *      which every caller reads as "no stored conversation" (a fresh launch),
 *      never as an error.
 *
 * Measured, last path segment → its encoding:
 *   'u_s' → 'u-s'   's p' → 's-p'   'p+p' → 'p-p'   'a@b' → 'a-b'
 *   'cé' (NFC) → 'c-'   'dé' (NFD) → 'd-'   'über' → '-ber'   '漢x' → '-x'
 *   'x😀y' → 'x--y'   "t~(h#)%=,'q" → 't--h------q'   'Ab-9.Z' → 'Ab-9-Z'
 *   'u_s sp+p@aé' → 'u-s-sp-p-a-'
 *   a 200-character encoding is kept whole; at 201 it is cut to 200 + '-9glovy'.
 *
 * Before #2066 the POSIX branch replaced only '/' and '.', so a workspace path
 * holding any other such character never found its conversations. A path of
 * only letters, digits, '/', '.' and '-' (at most 200 characters) maps exactly
 * as before. Windows (Spec 1658) already replaced every non-[A-Za-z0-9]
 * character: 'C:\Users\x\repo' → 'C--Users-x-repo'.
 */
export function encodeClaudeProjectDir(absolutePath: string): string {
  const normalized = absolutePath.normalize('NFC');
  const encoded = normalized.replace(/[^A-Za-z0-9]/g, '-');
  if (encoded.length <= CLAUDE_PROJECT_DIR_MAX) return encoded;
  return `${encoded.slice(0, CLAUDE_PROJECT_DIR_MAX)}-${Math.abs(pathHash(normalized)).toString(36)}`;
}

/** `hash * 31 + unit` over the UTF-16 code units, wrapped to signed 32 bits (step 3 above). */
function pathHash(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0;
  }
  return hash;
}

export function getClaudeProjectDir(absolutePath: string): string {
  return join(homedir(), '.claude', 'projects', encodeClaudeProjectDir(absolutePath));
}

/** Canonicalize a path for comparison; fall back to the input when realpath fails. */
function realpathOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** The names of the project folders resume looks in for a harness run in `absolutePath`: as given, and with links resolved. */
export function claudeProjectDirNames(absolutePath: string): string[] {
  return [...new Set([encodeClaudeProjectDir(absolutePath), encodeClaudeProjectDir(realpathOrSelf(absolutePath))])];
}

/**
 * Return the session UUID of the most-recently-modified jsonl in the Claude
 * project dir for the given cwd, or null if none exists.
 *
 * `opts.homeDir` lets tests pin the home directory; otherwise resolves via
 * `os.homedir()`.
 */
export function findLatestSessionId(
  absolutePath: string,
  opts?: { homeDir?: string },
): string | null {
  const home = opts?.homeDir ?? homedir();
  const dir = join(home, '.claude', 'projects', encodeClaudeProjectDir(absolutePath));
  if (!existsSync(dir)) return null;

  let bestName: string | null = null;
  let bestMtime = -Infinity;

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(JSONL_EXT)) continue;
    const fullPath = join(dir, entry.name);
    try {
      const mtime = statSync(fullPath).mtimeMs;
      if (mtime > bestMtime) {
        bestMtime = mtime;
        bestName = entry.name;
      }
    } catch {
      // stat failed (race with deletion, permissions) — skip
    }
  }

  if (!bestName) return null;
  return bestName.slice(0, -JSONL_EXT.length);
}

/**
 * Verify that a stored session id still has a session file on disk for
 * `absolutePath` (Issue #1145). Stored ids are minted by us and persisted
 * keyed by workspace path, so existence is the meaningful check: a row can
 * outlive its jsonl (`workspace stop` preserves rows; ~/.claude gets pruned
 * independently), and resuming a deleted session bakes a broken `--resume`
 * into a shellper restart loop (the #929 crash-loop class). A failed check
 * degrades to a fresh spawn.
 */
export function verifySessionOwnership(
  absolutePath: string,
  sessionId: string,
  opts?: { homeDir?: string },
): boolean {
  return findSessionFile(absolutePath, sessionId, opts) !== null;
}

/**
 * The sessions run in `absolutePath` whose transcripts were written at or after
 * `sinceMs` (epoch ms, by mtime): what a process running there since then can
 * have written (Issue #2252). Both encodings of the directory are read, as
 * {@link findSessionFile} tries them. A store that does not exist has none; any
 * other failure to read it throws, so it is never taken for an empty store.
 */
export function sessionsWrittenSince(
  absolutePath: string,
  sinceMs: number,
  opts?: { homeDir?: string },
): string[] {
  const projects = join(opts?.homeDir ?? homedir(), '.claude', 'projects');
  const dirs = new Set([
    join(projects, encodeClaudeProjectDir(absolutePath)),
    join(projects, encodeClaudeProjectDir(realpathOrSelf(absolutePath))),
  ]);
  const sessions = new Set<string>();
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    for (const name of names) {
      if (!name.endsWith(JSONL_EXT)) continue;
      const stats = statSync(join(dir, name), { throwIfNoEntry: false });
      if (stats?.isFile() && stats.mtimeMs >= sinceMs) sessions.add(name.slice(0, -JSONL_EXT.length));
    }
  }
  return [...sessions];
}

/**
 * The on-disk transcript of session `sessionId` run in `absolutePath`, or null
 * when there is none. Claude keys the store dir by its process cwd, which the
 * OS may report in physical (symlink-resolved) form — e.g. /tmp/ws vs
 * /private/tmp/ws on macOS — so both encodings of the directory are tried.
 *
 * `claudeDir` is Claude Code's own directory (`CLAUDE_CONFIG_DIR` when set),
 * used in place of `<homeDir>/.claude` (Spec 2136's record lookup); without
 * it the lookup is as resume has always made it.
 */
export function findSessionFile(
  absolutePath: string,
  sessionId: string,
  opts?: { homeDir?: string; claudeDir?: string },
): string | null {
  const projects = opts?.claudeDir !== undefined
    ? join(opts.claudeDir, 'projects')
    : join(opts?.homeDir ?? homedir(), '.claude', 'projects');
  for (const dir of claudeProjectDirNames(absolutePath)) {
    const file = join(projects, dir, `${sessionId}${JSONL_EXT}`);
    if (existsSync(file)) return file;
  }
  return null;
}
