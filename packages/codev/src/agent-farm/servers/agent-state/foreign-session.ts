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
 * outside the projects folder, is not judged: such a report is applied as before. A verdict once
 * reached for an agent and session is kept, so a later report of the same session carrying no
 * record is judged the same.
 *
 * Two architects of one workspace share a project folder, so the folder cannot tell them apart. For
 * an architect, a record found there is foreign too when the sessions it says it was derived from
 * (its `derived-from` lines, read from the record's head) include one that a sibling's row names
 * and this architect's does not: the daemon moved the sibling's conversation. Only that one step is
 * read; a longer lineage is issue #2275's.
 */

import { closeSync, openSync, readSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { WorkspaceLaunchIdentity } from '@cluesmith/codev-types';

export type SessionVerdict = 'own' | 'foreign' | 'unknown';

/** The most verdicts kept; past it they are forgotten together and reached again. */
const MAX_VERDICTS = 2_000;

export interface ForeignSessionDeps {
  /** Claude Code's home, whose `projects` folder holds every record. */
  claudeHome(): string;
  /** The checked path of a reported record (exists, named for the session, under `projects`), or why not. */
  acceptRecord(record: string, sessionId: string, home: string): { path: string } | { rejected: string };
  /** The session's record where a resume from `folder` looks, or null. */
  findFromFolder(folder: string, sessionId: string, home: string): string | null;
  /** The names of the project folders a resume from `folder` looks in. */
  projectDirNames(folder: string): string[];
  /** The sessions a record says it was derived from (its head's `derived-from` lines). */
  derivedFrom(recordPath: string): string[];
  /** Each architect of the workspace by name, with the session on its row. */
  architectRows(workspacePath: string): Array<{ name: string; sessionId: string | null }>;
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
  private readonly verdicts = new Map<string, 'own' | 'foreign'>();

  constructor(private readonly deps: ForeignSessionDeps) {}

  judge(identity: WorkspaceLaunchIdentity, sessionId: string, record: string | undefined): SessionVerdict {
    const folder = agentFolder(identity);
    const key = `${folder}\0${identity.kind === 'architect' ? identity.name : ''}\0${sessionId}`;
    const known = this.verdicts.get(key);
    if (known !== undefined) return known;
    if (record === undefined) return 'unknown';
    const home = this.deps.claudeHome();
    const reported = this.deps.acceptRecord(record, sessionId, home);
    if (!('path' in reported)) return 'unknown';
    const verdict = this.elsewhere(folder, sessionId, home, reported.path) || this.siblings(identity, reported.path) ? 'foreign' : 'own';
    if (this.verdicts.size >= MAX_VERDICTS) this.verdicts.clear();
    this.verdicts.set(key, verdict);
    return verdict;
  }

  /** Whether the record (a real path directly inside a project folder) is in another project's folder, and the agent's own holds no such session. */
  private elsewhere(folder: string, sessionId: string, home: string, recordPath: string): boolean {
    if (this.deps.projectDirNames(folder).includes(basename(dirname(recordPath)))) return false;
    return this.deps.findFromFolder(folder, sessionId, home) === null;
  }

  /** Whether the record was derived from a session a sibling architect's row names, and this one's does not. */
  private siblings(identity: WorkspaceLaunchIdentity, recordPath: string): boolean {
    if (identity.kind !== 'architect') return false;
    const from = this.deps.derivedFrom(recordPath);
    if (from.length === 0) return false;
    const rows = this.deps.architectRows(identity.workspacePath);
    const mine = rows.find(row => row.name === identity.name)?.sessionId ?? null;
    return rows.some(row => row.name !== identity.name && row.sessionId !== null && row.sessionId !== mine && from.includes(row.sessionId));
  }
}
