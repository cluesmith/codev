/**
 * Where an agent's Claude Code session record is (Spec 2136, R3.1).
 *
 * The lifecycle reporter tells Tower the record's path (`record`, from the `transcript_path` Claude
 * Code gives its hooks). Tower reads a file only when, after every symbolic link is resolved, it is
 * a regular file named `<session id>.jsonl` directly inside a directory directly inside
 * `<Claude home>/projects` (itself resolved). For an agent whose reporter has not said, Tower looks
 * where resume looks (`findSessionFile`) and applies the same check. Anything else is ignored; the
 * caller counts each rejection by its reason. Nothing here writes, moves or deletes anything in
 * Claude Code's directory.
 */

import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { findSessionFile } from '../../utils/claude-session-discovery.js';

/** Claude Code's own directory: `CLAUDE_CONFIG_DIR` in Tower's environment when set, else `~/.claude`. */
export function claudeHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const configured = env.CLAUDE_CONFIG_DIR;
  if (configured !== undefined && configured !== '') return resolve(configured);
  return join(home, '.claude');
}

/** Why a record path was not accepted. */
export type RecordRejection =
  /** The path is relative. */
  | 'not-absolute'
  /** Nothing is there (or, for discovery, no file was found). */
  | 'not-found'
  /** The path, or `<Claude home>/projects`, could not be resolved for a reason other than absence. */
  | 'unreadable'
  /** The file is not named `<session id>.jsonl`. */
  | 'wrong-name'
  /** It is not a regular file. */
  | 'not-a-file'
  /** It is not directly inside a directory directly inside `<Claude home>/projects`. */
  | 'outside-projects';

/** An accepted record's resolved path, or why the path was not accepted. */
export type RecordLocation = { path: string } | { rejected: RecordRejection };

function resolved(path: string): string | RecordRejection {
  try {
    return realpathSync.native(path);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-found' : 'unreadable';
  }
}

const REJECTIONS: ReadonlySet<string> = new Set<RecordRejection>([
  'not-absolute', 'not-found', 'unreadable', 'wrong-name', 'not-a-file', 'outside-projects',
]);

function isRejection(value: string): value is RecordRejection {
  return REJECTIONS.has(value);
}

/**
 * Accept `recordPath` as session `sessionId`'s record under Claude home `home`, returning its
 * resolved path (the one Tower reads and keys its reader by), or why it was not accepted.
 */
export function acceptReportedRecord(recordPath: string, sessionId: string, home: string): RecordLocation {
  if (!isAbsolute(recordPath)) return { rejected: 'not-absolute' };
  const real = resolved(recordPath);
  if (isRejection(real)) return { rejected: real };
  if (basename(real) !== `${sessionId}.jsonl`) return { rejected: 'wrong-name' };
  const projects = resolved(join(home, 'projects'));
  if (isRejection(projects)) return { rejected: projects === 'not-found' ? 'outside-projects' : projects };
  const parent = dirname(real);
  if (parent === projects || dirname(parent) !== projects) return { rejected: 'outside-projects' };
  try {
    if (!statSync(real).isFile()) return { rejected: 'not-a-file' };
  } catch (err) {
    return { rejected: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-found' : 'unreadable' };
  }
  return { path: real };
}

/**
 * Find session `sessionId`'s record the way resume does (`<Claude home>/projects/<encoded working
 * directory>/<session id>.jsonl`, Issue #2066), for an agent whose reporter has not given one, and
 * apply the same check.
 */
export function discoverRecord(cwd: string, sessionId: string, home: string): RecordLocation {
  const found = findSessionFile(cwd, sessionId, { claudeDir: home });
  if (found === null) return { rejected: 'not-found' };
  return acceptReportedRecord(found, sessionId, home);
}
