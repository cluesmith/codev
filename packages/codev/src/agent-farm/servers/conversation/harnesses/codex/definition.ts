/**
 * Codex's harness definition (Spec 2410): its architects' and builders' records, read from reports alone.
 *
 * - Its session is the one the agent's latest report names (R5.1): Codex has no launch session in Codev,
 *   and no record is ever looked for by directory (two Codex agents in one folder cannot be told apart).
 * - Its record is the reported path, accepted by `location.ts` (R5.2).
 * - Each record's head says how its lines are read (`head.ts`), and the allowlist builds the page's entries
 *   (`allowlist.ts`); its version is the head's.
 * - None of Claude Code's own machinery applies: no derived records to follow, no interrupt watch, no
 *   session follow. A Codex Machine Manager is not served (it keeps `not-claude-code`).
 */

import type { ConversationAgentKind } from '../../agents.js';
import type { HarnessDefinition } from '../types.js';
import { allowCodexLine } from './allowlist.js';
import { isCodexVersionVerified } from './contract-versions.js';
import { codexVersionOf, readCodexHead } from './head.js';
import { acceptCodexRecord } from './location.js';
import { CODEX_INPUT } from '../../input/profiles.js';

/** The id Tower gives Codex's agents' harness. */
export const CODEX_HARNESS_ID = 'codex';

export interface CodexHarnessOptions {
  /** Codex's home (`codexHome()`), as Tower's environment names it. */
  home: string;
  /** Whether Codex's format check has passed a version; the repository's list by default. */
  isVerified?: (version: string | undefined) => boolean;
}

export function createCodexHarness(options: CodexHarnessOptions): HarnessDefinition {
  const { home } = options;
  return {
    id: CODEX_HARNESS_ID,
    name: 'Codex',
    recordPlace: "Codex's sessions directory",
    kinds: new Set<ConversationAgentKind>(['architect', 'builder']),
    home,
    launchSession: false,
    followsDerived: false,
    interruptWatch: false,
    asksReported: false,
    sessionFollow: false,
    remembersRecord: true,
    input: CODEX_INPUT,
    acceptRecord: (path, sessionId) => acceptCodexRecord(path, sessionId, home),
    readHead: readCodexHead,
    allowLine: allowCodexLine,
    versionOf: (_raw, head) => codexVersionOf(head),
    isVerified: options.isVerified ?? isCodexVersionVerified,
  };
}
