/**
 * Claude Code's definition (Spec 2410, R2.4): exactly the behaviour the view had before the seam, by the
 * same functions. Its records are `<Claude home>/projects/<folder>/<session id>.jsonl` (Spec 2136 R3.1);
 * each line stands alone (no head), passes `allowEntry` (R4) and names the version that wrote it.
 */

import { allowEntry } from '../allowlist.js';
import { isClaudeVersionVerified } from '../claude-contract-versions.js';
import { acceptReportedRecord, discoverRecord } from '../record-location.js';
import type { HarnessDefinition } from './types.js';
import { CLAUDE_INPUT } from '../input/profiles.js';

/** The harness id Tower gives Claude Code. */
export const CLAUDE_HARNESS_ID = 'claude';

export interface ClaudeHarnessOptions {
  /** Claude Code's own directory (`claudeHome()`). */
  home: string;
  /** Whether the release contract check has passed a version; `isClaudeVersionVerified` by default. */
  isVerified?: (version: string | undefined) => boolean;
}

/** Claude Code's definition for the Claude home `home`. */
export function createClaudeHarness(options: ClaudeHarnessOptions): HarnessDefinition {
  const { home } = options;
  const isVerified = options.isVerified ?? isClaudeVersionVerified;
  return {
    id: CLAUDE_HARNESS_ID,
    name: 'Claude Code',
    recordPlace: 'Claude Code\'s projects directory',
    kinds: new Set(['architect', 'builder', 'machine-manager']),
    home,
    launchSession: true,
    followsDerived: true,
    interruptWatch: true,
    asksReported: true,
    sessionFollow: true,
    remembersRecord: false,
    input: CLAUDE_INPUT,
    acceptRecord: (path, sessionId) => acceptReportedRecord(path, sessionId, home),
    discoverRecord: (cwd, sessionId) => discoverRecord(cwd, sessionId, home),
    // A queue operation has no uuid of its own: the line's place stands for one.
    allowLine: (raw, offset) => allowEntry(raw, `queue-${offset}`),
    versionOf: raw => (typeof raw.version === 'string' ? raw.version : undefined),
    isVerified: version => isVerified(version),
  };
}
