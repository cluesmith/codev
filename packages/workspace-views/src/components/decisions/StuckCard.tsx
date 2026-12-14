import { useId } from 'react';
import { formatAgeWords } from '@cluesmith/codev-sdk/builder-helpers';
import type { StuckTerminal } from '@cluesmith/codev-types';
import { useNow } from '../../hooks/useNow.js';
import { decisionCardDomId } from './DecisionCard.js';

/** Spec 2294: the stuck terminals of one workspace or of several, the one stuck longest first. */
export function oldestStuckFirst<T extends Pick<StuckTerminal, 'since' | 'id'>>(stuck: readonly T[]): T[] {
  return [...stuck].sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
}

export interface StuckCardProps {
  terminal: StuckTerminal;
  /** The workspace's name, on a page listing several; without it the card names the agent alone. */
  workspace?: string;
  /** Shows the terminal's session. Without it, and for a terminal with no running session, there is no Open. */
  onOpen?: (terminal: StuckTerminal) => void;
  /** As `DecisionCardProps.scope`: what tells this card's anchor from one of the same id, on a page listing several files. */
  scope?: string;
}

/**
 * Spec 2294: one stuck terminal: which agent, for how long, why, what a person does about it, how many
 * messages are held for it, and Open. It has no other control, and goes when Tower no longer lists it.
 * The words are Tower's, for any cause, known here or not. They can hold a command the agent asks
 * permission for, so they are drawn as text, never as markup.
 */
export function StuckCard({ terminal, workspace, onOpen, scope }: StuckCardProps) {
  const titleId = useId();
  const now = useNow();
  const name = workspace === undefined ? terminal.agent : `${workspace} · ${terminal.agent}`;
  const age = formatAgeWords(terminal.since, now);
  return (
    <article
      id={decisionCardDomId(terminal.id, scope)}
      tabIndex={-1}
      className="decisions-card decisions-stuck-card"
      data-cause={terminal.cause}
      aria-labelledby={titleId}
    >
      <div className="decisions-stuck-head">
        <h3 id={titleId} className="decisions-card-question">
          {workspace !== undefined && <span className="decisions-scope">{workspace} · </span>}
          {terminal.agent}
        </h3>
        {age !== null && <time className="decisions-stuck-age" dateTime={terminal.since}>{age === 'just now' ? age : `for ${age}`}</time>}
      </div>
      <p className="decisions-stuck-why">{terminal.why}</p>
      <p className="decisions-stuck-action">{terminal.action}</p>
      {terminal.heldMessages > 0 && (
        <p className="decisions-stuck-held">
          {terminal.heldMessages === 1 ? '1 message is held for it.' : `${terminal.heldMessages} messages are held for it.`}
        </p>
      )}
      {onOpen && terminal.terminalId !== null && (
        <div className="decisions-form-actions">
          <button type="button" className="decisions-submit-btn" aria-label={`Open ${name}`} onClick={() => onOpen(terminal)}>
            Open
          </button>
        </div>
      )}
    </article>
  );
}
