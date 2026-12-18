/**
 * The harnesses the conversation view reads (Spec 2410, R2.3): one row per harness, keyed by the id
 * Tower gives an agent's harness (`/api/state`'s `harness`, by the mailbox's identification).
 *
 * The page looks a tab's harness up at its first render, before any stream opens: a harness in the
 * table gets the Conversation control, the view's sizing rule and the misfit banner, and the line
 * channel only when its `input` is true; a harness not in it gets its terminal, as before the view
 * existed. Tower's harness definitions read their capabilities from the same rows, so they are held
 * once. Nothing about them is sent in `hello`.
 */

/** What the page may do for a harness's agents. */
export interface ConversationHarnessCapabilities {
  /** The page takes the agent's lines and keys (Spec 2141): its box, Stop, Press Enter and drafts. */
  input: boolean;
  /** Where the agent's approvals and questions are answered: on the page, or only in its terminal. */
  asks: 'page' | 'terminal';
  /** The live card while a reply streams into the terminal (Spec 2136, R6). */
  live: boolean;
}

/** One harness the view reads. */
export interface ConversationHarness {
  /** The id Tower gives the harness (`claude`). */
  id: string;
  /** The program's name as the page says it ("Claude Code"). */
  name: string;
  capabilities: ConversationHarnessCapabilities;
}

/** Every harness the view reads, by id. */
export const CONVERSATION_HARNESSES: Readonly<Record<string, Readonly<ConversationHarness>>> = Object.freeze({
  claude: Object.freeze({ id: 'claude', name: 'Claude Code', capabilities: Object.freeze({ input: true, asks: 'page', live: true }) }),
  // Spec 2414: Codex takes lines and keys from the page as Claude Code does (Spec 2410 had it read only). Its
  // approvals are still answered in its terminal, and it has no live card.
  codex: Object.freeze({ id: 'codex', name: 'Codex', capabilities: Object.freeze({ input: true, asks: 'terminal', live: false }) }),
});

/** The row of harness `id`, or null for a harness the view does not read (and for none). */
export function conversationHarness(id: string | null | undefined): Readonly<ConversationHarness> | null {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(CONVERSATION_HARNESSES, id)) return null;
  return CONVERSATION_HARNESSES[id];
}
