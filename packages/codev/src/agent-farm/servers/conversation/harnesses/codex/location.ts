/**
 * Where a Codex session's record may be (Spec 2410, R5.2): a regular file named
 * `rollout-<anything>-<session id>.jsonl` or `rollout-<anything>-<session id>_<id>.jsonl` (the second form
 * is a new file of the same session after an edit of an earlier message), directly inside
 * `<Codex home>/sessions/<4 digits>/<2 digits>/<2 digits>/`, every symbolic link resolved. Anything else is
 * refused, by a reason that is counted: an archived record, a compressed one, another session's, one
 * outside that tree. Tower never writes, moves or deletes anything in Codex's home, and never looks for a
 * Codex record by directory (R5.1): only a reported path is checked.
 */

import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';

/** Why a reported Codex record path was not accepted. */
export type CodexRecordRejection =
  /** The path is relative. */
  | 'not-absolute'
  /** Nothing is there. */
  | 'not-found'
  /** The path could not be resolved for a reason other than absence. */
  | 'unreadable'
  /** It is not a regular file. */
  | 'not-a-file'
  /** It is in Codex's archived sessions. */
  | 'archived'
  /** It is a compressed record (`.jsonl.zst`), which Tower does not read. */
  | 'compressed'
  /** It is not named as session `<id>`'s record is. */
  | 'wrong-name'
  /** It is not directly inside `<Codex home>/sessions/YYYY/MM/DD/`. */
  | 'outside-sessions';

export type CodexRecordLocation = { path: string } | { rejected: CodexRecordRejection };

function resolved(path: string): string | 'not-found' | 'unreadable' {
  try {
    return realpathSync.native(path);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-found' : 'unreadable';
  }
}

/** Whether `path` lies inside directory `root` (both resolved). */
function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

const DATE_PARTS = [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/];

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Accept `recordPath` as session `sessionId`'s Codex record under Codex home `home`, returning its resolved
 * path (the one Tower reads and keys its reader by), or why it was not accepted.
 */
export function acceptCodexRecord(recordPath: string, sessionId: string, home: string): CodexRecordLocation {
  if (!isAbsolute(recordPath)) return { rejected: 'not-absolute' };
  const real = resolved(recordPath);
  if (real === 'not-found' || real === 'unreadable') return { rejected: real };
  const name = basename(real);
  if (/\.jsonl\.zst$/i.test(name)) return { rejected: 'compressed' };
  const archived = resolved(join(home, 'archived_sessions'));
  if (archived !== 'not-found' && archived !== 'unreadable' && inside(archived, real)) return { rejected: 'archived' };
  const sessions = resolved(join(home, 'sessions'));
  if (sessions === 'unreadable') return { rejected: 'unreadable' };
  if (sessions === 'not-found' || !inside(sessions, real)) return { rejected: 'outside-sessions' };
  const parts = relative(sessions, real).split(sep);
  if (parts.length !== 4 || !DATE_PARTS.every((pattern, index) => pattern.test(parts[index]))) return { rejected: 'outside-sessions' };
  if (!new RegExp(`^rollout-.+-${escaped(sessionId)}(?:_[A-Za-z0-9-]+)?\\.jsonl$`).test(name)) return { rejected: 'wrong-name' };
  try {
    if (!statSync(real).isFile()) return { rejected: 'not-a-file' };
  } catch (err) {
    return { rejected: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-found' : 'unreadable' };
  }
  return { path: real };
}
