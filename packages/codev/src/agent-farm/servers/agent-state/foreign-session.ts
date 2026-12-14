/**
 * Issue #2274: whether a lifecycle report names a session that is positively not the named agent's.
 *
 * Identity reaches the reporter through the agent's launch environment. Claude Code's background
 * daemon hosts a conversation moved to it in a process with the daemon's environment, so that
 * conversation's reports name whichever agent started the daemon. Applied, they would drive that
 * other agent's state and view.
 *
 * A session is foreign only when the facts are in hand. Its record, as the hook gave it, exists
 * under Claude Code's projects folder in a project folder that is not one of the named agent's own
 * (an architect's workspace, a builder's worktree), and a resume from the agent's folder does not
 * find that session either: a folder that could not be read never makes a report foreign. A record that
 * cannot be found at all (a session's first report comes before Claude Code writes it), or one
 * outside the projects folder, is not judged: such a report is applied as before. Each report that
 * carries its record is judged afresh: a sibling's lineage may be written into the record after its
 * first report, and a fact behind a foreign verdict may pass. The last foreign verdict for an agent
 * and session is kept only for a report of that session carrying no record. A check that throws (the
 * rows unreadable) judges nothing.
 *
 * Two architects of one workspace share a project folder, so the folder cannot tell them apart. For
 * an architect, a session is foreign too when a sibling's row names it, or names one of the sessions
 * its record says it was derived from (its `derived-from` lines, read from the record's head), and
 * this architect's row does not: the daemon moved the sibling's conversation. Only that one step is
 * read; a longer lineage is issue #2275's. A record's lineage is read again only when its size has
 * changed, so a line appended later is still seen, and never once the record is past the head read.
 */

import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { WorkspaceLaunchIdentity } from '@cluesmith/codev-types';

export type SessionVerdict = 'own' | 'foreign' | 'unknown';

/** The most foreign verdicts kept; past it they are forgotten together and reached again. */
const MAX_VERDICTS = 2_000;

export interface ForeignSessionDeps {
  /** Claude Code's home, whose `projects` folder holds every record. */
  claudeHome(): string;
  /** The checked path of a reported record (exists, named for the session, under `projects`), or why not. */
  acceptRecord(record: string, sessionId: string, home: string): { path: string } | { rejected: string };
  /** The names of the project folders a resume from `folder` looks in. */
  projectDirNames(folder: string): string[];
  /** Whether the session's record is where a resume from `folder` looks (see {@link lookupSessionInDirs}). */
  lookupSession(folder: string, sessionId: string, home: string): FolderLookup;
  /** The sessions a record says it was derived from (its head's `derived-from` lines). */
  derivedFrom(recordPath: string): string[];
  /** Each architect of the workspace by name, with the session on its row. */
  architectRows(workspacePath: string): Array<{ name: string; sessionId: string | null }>;
}

/** A session's record in an agent's project folders: there, positively not there, or not known (a read failed). */
export type FolderLookup = 'found' | 'absent' | 'unreadable';

/** Look for `<home>/projects/<name>/<session>.jsonl` under each of `dirNames`; only "no such file" counts as absent. */
export function lookupSessionInDirs(home: string, dirNames: readonly string[], sessionId: string): FolderLookup {
  let unreadable = false;
  for (const name of dirNames) {
    try {
      statSync(join(home, 'projects', name, `${sessionId}.jsonl`));
      return 'found';
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') unreadable = true;
    }
  }
  return unreadable ? 'unreadable' : 'absent';
}

/** How much of a record's head is read for its `derived-from` lines. */
export const DERIVED_FROM_HEAD_BYTES = 256 * 1024;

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

/** The sessions record `path` says it was derived from, read from its first bytes; none when unreadable. */
export function derivedFromRecord(path: string): string[] {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return [];
  }
  try {
    const buffer = Buffer.alloc(DERIVED_FROM_HEAD_BYTES);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return derivedFromIds(buffer.subarray(0, read).toString('utf8'));
  } catch {
    return [];
  } finally {
    closeSync(fd);
  }
}

/** The folder the agent's harness runs in: what its resume looks from. */
export function agentFolder(identity: WorkspaceLaunchIdentity): string {
  return identity.kind === 'builder' ? identity.worktreePath : identity.workspacePath;
}

export class ForeignSessions {
  /** The agent-and-session keys judged foreign. */
  private readonly foreign = new Set<string>();
  /** Each record's lineage, with the size it had when read. */
  private readonly lineage = new Map<string, { size: number; from: string[] }>();

  constructor(private readonly deps: ForeignSessionDeps) {}

  judge(identity: WorkspaceLaunchIdentity, sessionId: string, record: string | undefined): SessionVerdict {
    const folder = agentFolder(identity);
    const key = `${folder}\0${identity.kind === 'architect' ? identity.name : ''}\0${sessionId}`;
    if (record === undefined) return this.foreign.has(key) ? 'foreign' : 'unknown';
    let verdict: SessionVerdict;
    try {
      const home = this.deps.claudeHome();
      const reported = this.deps.acceptRecord(record, sessionId, home);
      verdict = 'path' in reported ? this.verdict(identity, folder, sessionId, home, reported.path) : 'unknown';
    } catch {
      // Judged nothing: a report carrying its record is never refused on a verdict it did not get.
      return 'unknown';
    }
    if (verdict === 'foreign') {
      if (this.foreign.size >= MAX_VERDICTS) this.foreign.clear();
      this.foreign.add(key);
    } else {
      this.foreign.delete(key);
    }
    return verdict;
  }

  /** The verdict on a record that exists (a real path directly inside a project folder). */
  private verdict(identity: WorkspaceLaunchIdentity, folder: string, sessionId: string, home: string, recordPath: string): SessionVerdict {
    if (!this.deps.projectDirNames(folder).includes(basename(dirname(recordPath)))) {
      // In another project's folder: foreign only if the agent's own folder positively lacks it.
      const lookup = this.deps.lookupSession(folder, sessionId, home);
      if (lookup === 'absent') return 'foreign';
      if (lookup === 'unreadable') return 'unknown';
    }
    return this.siblings(identity, sessionId, recordPath) ? 'foreign' : 'own';
  }

  /** The sessions the record says it was derived from, read again only when its head may have changed. */
  private derivedFrom(recordPath: string): string[] {
    const size = statSync(recordPath).size;
    const known = this.lineage.get(recordPath);
    // A record already past the head that is read has that head for good: appends land beyond it.
    if (known !== undefined && (known.size === size || known.size >= DERIVED_FROM_HEAD_BYTES)) return known.from;
    const from = this.deps.derivedFrom(recordPath);
    if (this.lineage.size >= MAX_VERDICTS) this.lineage.clear();
    this.lineage.set(recordPath, { size, from });
    return from;
  }

  /** Whether a sibling architect's row names the session, or one it was derived from, and this one's does not. */
  private siblings(identity: WorkspaceLaunchIdentity, sessionId: string, recordPath: string): boolean {
    if (identity.kind !== 'architect') return false;
    const sessions = [sessionId, ...this.derivedFrom(recordPath)];
    const rows = this.deps.architectRows(identity.workspacePath);
    const mine = rows.find(row => row.name === identity.name)?.sessionId ?? null;
    return rows.some(row => row.name !== identity.name && row.sessionId !== null && row.sessionId !== mine && sessions.includes(row.sessionId));
  }
}
