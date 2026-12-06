/**
 * Spec 2093 (R5, R7c): the session record files the harnesses wrote to in a window, found by a stat
 * walk. Nothing is opened here.
 *
 * - **Claude Code**: `<config dir>/projects/<folder>/<session>.jsonl`, and the transcripts of the
 *   session's subagents, `<folder>/<session>/subagents/*.jsonl` (their usage is in no other file).
 *   Nothing else under a session's folder is walked (its tool results, its memory).
 * - **Codex**: `<home>/sessions/YYYY/MM/DD/rollout-*.jsonl`, filed by the session's start date and
 *   appended to for its whole life, so every day's folder is walked and each file's modification
 *   time decides.
 *
 * A root that does not exist holds no records. A root or folder that exists but cannot be listed
 * makes the listing fail with its error code: the source is then not known, never empty. A folder or
 * file gone between being listed and being looked at is passed over.
 */

import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/** A session record file, with what tells a later look at it whether it is still the same file. */
export interface SessionFile {
  file: string;
  mtimeMs: number;
  size: number;
  dev: number;
  ino: number;
}

export type SessionListing =
  | { kind: 'listed'; files: SessionFile[] }
  | { kind: 'unlistable'; code: string };

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'unknown error';
}

class Unlistable extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** The entries of a folder; none when it is gone; `Unlistable` when it cannot be listed. */
async function entries(dir: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (errorCode(err) === 'ENOENT' || errorCode(err) === 'ENOTDIR') return [];
    throw new Unlistable(errorCode(err));
  }
}

/** The file, when it was modified at or after `since`; null when older or gone. */
async function fileSince(file: string, since: number): Promise<SessionFile | null> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.mtimeMs < since) return null;
    return { file, mtimeMs: stat.mtimeMs, size: stat.size, dev: stat.dev, ino: stat.ino };
  } catch {
    // Gone since it was listed.
    return null;
  }
}

/**
 * Walk `root` (absent: no records) with `walk`, given the root's entries (read once here), turning
 * a folder that cannot be listed into the listing's failure.
 */
async function listUnder(root: string, walk: (top: Dirent[], found: SessionFile[]) => Promise<void>): Promise<SessionListing> {
  let top: Dirent[];
  try {
    top = await fs.readdir(root, { withFileTypes: true });
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { kind: 'listed', files: [] };
    return { kind: 'unlistable', code: errorCode(err) };
  }
  const found: SessionFile[] = [];
  try {
    await walk(top, found);
  } catch (err) {
    if (err instanceof Unlistable) return { kind: 'unlistable', code: err.code };
    throw err;
  }
  return { kind: 'listed', files: found };
}

const isJsonl = (name: string) => name.endsWith('.jsonl');

/** Claude Code's transcripts under `<config dir>/projects` modified at or after `since`. */
export function listClaudeTranscripts(projectsDir: string, since: number): Promise<SessionListing> {
  return listUnder(projectsDir, async (top, found) => {
    for (const folder of top) {
      if (!folder.isDirectory()) continue;
      const folderPath = path.join(projectsDir, folder.name);
      for (const entry of await entries(folderPath)) {
        if (entry.isFile() && isJsonl(entry.name)) {
          const file = await fileSince(path.join(folderPath, entry.name), since);
          if (file) found.push(file);
        } else if (entry.isDirectory()) {
          const subagents = path.join(folderPath, entry.name, 'subagents');
          for (const sub of await entries(subagents)) {
            if (!sub.isFile() || !isJsonl(sub.name)) continue;
            const file = await fileSince(path.join(subagents, sub.name), since);
            if (file) found.push(file);
          }
        }
      }
    }
  });
}

/** Codex's rollouts under `<home>/sessions` modified at or after `since`. */
export function listCodexRollouts(sessionsDir: string, since: number): Promise<SessionListing> {
  const named = (dir: string, list: Dirent[], pattern: RegExp) =>
    list.filter((e) => pattern.test(e.name)).map((e) => path.join(dir, e.name));
  const children = async (dir: string, pattern: RegExp) => named(dir, await entries(dir), pattern);
  return listUnder(sessionsDir, async (top, found) => {
    for (const year of named(sessionsDir, top, /^\d{4}$/)) {
      for (const month of await children(year, /^\d{2}$/)) {
        for (const day of await children(month, /^\d{2}$/)) {
          for (const rollout of await children(day, /^rollout-.*\.jsonl$/)) {
            const file = await fileSince(rollout, since);
            if (file) found.push(file);
          }
        }
      }
    }
  });
}
