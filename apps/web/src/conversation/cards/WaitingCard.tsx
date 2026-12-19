/**
 * "Waiting in the terminal" (Spec 2136, R9.9, R10.4): the agent's program is asking something (a
 * permission, a question, a plan) that the page does not answer. From the served needs-input detail: the
 * tool and its summary (a command, a path), drawn as text, and Open terminal, the way to where it is
 * answered. A Codex approval is answered only in its terminal (Spec 2414 leaves it there), so on a Codex
 * tab this button is how the person gets to it. The card appears with the state that says so, at the end
 * of the conversation's polite log, so it is announced as it appears (R14.1).
 *
 * A harness that takes no typing from the page has, in the box's place, a line with its own Open
 * terminal, always on the screen; the card then carries none, so the button is not repeated (Spec 2410,
 * as R7.6 does for the start-up card). Both switch the tab to its terminal.
 */

import { useContext } from 'react';
import type { ConversationStateEvent } from '@cluesmith/codev-types';
import { OpenTerminalButton } from '../OpenTerminal.js';
import { ProgramContext } from '../program.js';

export type NeedsInput = NonNullable<ConversationStateEvent['needsInput']>;

/** The card's words before its tool and summary, naming the tab's program (Spec 2410, R7.5, R7.8). */
export function waitingLead(needs: NeedsInput, program = 'Claude Code'): string {
  if (needs.kind === 'question') return `${program} is asking a question in the terminal`;
  if (needs.tool === undefined && needs.summary === undefined) return `${program} is waiting for you in the terminal`;
  return `${program} is asking in the terminal`;
}

export function WaitingCard({ needs }: { needs: NeedsInput }) {
  const { harness } = useContext(ProgramContext);
  const lead = waitingLead(needs, harness.name);
  const detail = [needs.tool, needs.summary].filter((part): part is string => part !== undefined && part !== '');
  return (
    <article className="cv-item cv-look-ask cv-card" aria-label={lead} data-kind="ask" data-item-id="waiting">
      <p className="cv-card-text">
        {lead}
        {detail.length > 0 && ': '}
        {needs.tool !== undefined && needs.tool !== '' && <span className="cv-ask-tool">{needs.tool}</span>}
        {needs.summary !== undefined && needs.summary !== '' && (
          <>
            {' '}
            <code className="cv-ask-summary">{needs.summary}</code>
          </>
        )}
      </p>
      {harness.capabilities.input && <OpenTerminalButton />}
    </article>
  );
}
