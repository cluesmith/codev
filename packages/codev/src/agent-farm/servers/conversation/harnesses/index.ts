/**
 * The harness definitions Tower reads conversations with (Spec 2410, R2): looked up by an agent's
 * harness and kind. An agent on a harness with no definition, or of a kind its definition does not
 * serve, gets none, and the view keeps refusing it with `not-claude-code` (the reason keeps its name on
 * the wire and means "a harness or agent kind the view does not read").
 */

import type { ConversationAgentKind } from '../agents.js';
import type { HarnessDefinition } from './types.js';

export type { HarnessDefinition, HarnessHeadResult, HarnessLineResult, HarnessRecordLocation } from './types.js';
export { CLAUDE_HARNESS_ID, createClaudeHarness, type ClaudeHarnessOptions } from './claude.js';
export { CODEX_HARNESS_ID, createCodexHarness, type CodexHarnessOptions } from './codex/definition.js';

export class HarnessRegistry {
  private readonly byId = new Map<string, HarnessDefinition>();

  constructor(definitions: Iterable<HarnessDefinition>) {
    for (const definition of definitions) {
      if (this.byId.has(definition.id)) throw new Error(`two harness definitions for '${definition.id}'`);
      this.byId.set(definition.id, definition);
    }
  }

  /** The definition of harness `id`, whatever the agent's kind; null when there is none. */
  byHarness(id: string | null): HarnessDefinition | null {
    return id === null ? null : this.byId.get(id) ?? null;
  }

  /** The definition that reads an agent on `harness` of `kind`'s conversation, or null when none does. */
  forAgent(agent: { harness: string | null; kind: ConversationAgentKind }): HarnessDefinition | null {
    const definition = this.byHarness(agent.harness);
    return definition !== null && definition.kinds.has(agent.kind) ? definition : null;
  }
}
