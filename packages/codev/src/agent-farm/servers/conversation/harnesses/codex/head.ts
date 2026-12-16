/**
 * A Codex record's head (Spec 2410, R6.2): its first line, `session_meta`, read once per file identity. Its
 * `payload.id` must be the session's; its `payload.history_mode` (`legacy`, `paginated`, or absent meaning
 * legacy) says how every line of the record is read; its `payload.cli_version` is the record's version.
 * A head that does not fit makes every line of the record a misfit (R9.2). Nothing else of it is kept: the
 * working directory, git details, the model, instructions and the rest never leave Tower (R6.6).
 */

import type { HarnessHeadResult } from '../types.js';

/** How a Codex record's lines are written. */
export type CodexHistoryMode = 'legacy' | 'paginated';

/** What the head tells of the whole record. */
export interface CodexHead {
  mode: CodexHistoryMode;
  /** `cli_version`, or undefined when the head names none ("unknown" to the person). */
  version: string | undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const HEAD_NOT_SESSION_META = 'the record does not start with session_meta';
export const HEAD_OTHER_SESSION = 'the record names another session';
export const HEAD_UNKNOWN_MODE = 'the record names a history mode the view does not know';

/** The head, from the record's first line parsed (undefined when it is not JSON), for session `sessionId`. */
export function readCodexHead(first: unknown, sessionId: string): HarnessHeadResult {
  if (!isObject(first) || first.type !== 'session_meta' || !isObject(first.payload) || typeof first.payload.id !== 'string') {
    return { misfit: HEAD_NOT_SESSION_META };
  }
  const payload = first.payload;
  const version = typeof payload.cli_version === 'string' ? payload.cli_version : undefined;
  const misfit = (reason: string): HarnessHeadResult => (version === undefined ? { misfit: reason } : { misfit: reason, version });
  if (payload.id !== sessionId) return misfit(HEAD_OTHER_SESSION);
  const mode = payload.history_mode;
  if (mode !== undefined && mode !== 'legacy' && mode !== 'paginated') return misfit(HEAD_UNKNOWN_MODE);
  const head: CodexHead = { mode: mode === 'paginated' ? 'paginated' : 'legacy', version };
  return { head };
}

/** The head's version, for a head that was read and fits. */
export function codexVersionOf(head: unknown): string | undefined {
  return isObject(head) && typeof head.version === 'string' ? head.version : undefined;
}
