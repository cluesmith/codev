/**
 * The start-up card (Spec 2136, R3.9, R10.3): the session has no record yet (Claude Code at a trust or
 * sign-in screen, or not started), so there is nothing to draw; what Claude Code asks as it starts is
 * answered in the terminal. Its text is the tab's program's (Spec 2410, R7.6, R7.8).
 *
 * It has Open terminal of its own wherever the box is drawn. A harness that takes no typing from the page
 * has, in the box's place, a line with its own Open terminal; the card then carries none, so the button is
 * not repeated (Spec 2410, R7.6). Codex has the box (Spec 2414), so its card has the button again.
 *
 * Issue #2252: when Tower cannot tell which session the agent is in (`session { undetermined }`), the
 * missing record is a conversation not found, not one not begun, and the card says that instead.
 */

import { useContext } from 'react';
import type { ConversationReporterCase } from '@cluesmith/codev-types';
import { OpenTerminalButton } from '../OpenTerminal.js';
import { CLAUDE_STARTUP_TEXT, ProgramContext } from '../program.js';

/** Claude Code's start-up text. */
export const STARTUP_TEXT = CLAUDE_STARTUP_TEXT;

export const SESSION_NOT_FOUND_TEXT =
  'Conversation not found for this session. The terminal shows what it is doing.';

export function StartupCard({ notFound = false, reporter = null }: { notFound?: boolean; reporter?: ConversationReporterCase | null }) {
  const { startup, harness } = useContext(ProgramContext);
  const opensTerminal = harness.capabilities.input;
  return notFound ? (
    <article className="cv-item cv-look-quiet cv-card" aria-label="Conversation not found" data-kind="session-not-found" data-item-id="startup">
      <p className="cv-card-text">{SESSION_NOT_FOUND_TEXT}</p>
      {opensTerminal && <OpenTerminalButton />}
    </article>
  ) : (
    <article className="cv-item cv-look-quiet cv-card" aria-label="No conversation yet" data-kind="startup" data-item-id="startup">
      <p className="cv-card-text">{startup(reporter)}</p>
      {opensTerminal && <OpenTerminalButton />}
    </article>
  );
}
