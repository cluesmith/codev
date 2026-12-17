import { useId } from 'react';
import { formatAgeWords } from '@cluesmith/codev-sdk/builder-helpers';
import type { StuckTerminal } from '@cluesmith/codev-types';
import { useNow } from '../../hooks/useNow.js';
import { decisionCardDomId } from './DecisionCard.js';

/** Spec 2294: a workspace's stuck terminals, the one stuck longest first. */
export function oldestStuckFirst(stuck: readonly StuckTerminal[]): StuckTerminal[] {
  return [...stuck].sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
}

export interface StuckCardProps {
  terminal: StuckTerminal;
  /** What names it on a page listing several workspaces ("alpha › main"); by default its agent alone. */
  name?: string;
  /** Shows the terminal's session. Without it (or `openHref`), and for a terminal with no running session, there is no Open. */
  onOpen?: (terminal: StuckTerminal) => void;
  /**
   * Issue #2403: Open as a link, in a new tab, to the agent's own page, for a page that cannot show the
   * session itself. Used only without `onOpen`; nothing is opened here, so no socket is tried.
   */
  openHref?: string;
  /** As `DecisionCardProps.scope`: what tells this card's anchor from one of the same id, on a page listing several files. */
  scope?: string;
  /**
   * Issue #2401: Open unfolds the session under the card, on a page that shows it there; without it, Open
   * shows it elsewhere. Open then says whether it is open, and an open one's button reads Close and folds it.
   */
  session?: StuckCardSession;
}

/** Issue #2401: the session unfolded under a stuck terminal's card, or not. */
export type StuckCardSession =
  | { open: false }
  | {
      open: true;
      /** The id of the element the session is shown in. */
      controls: string;
      onClose: () => void;
      /**
       * What stands for why it is stuck, once it no longer is or the session is no longer the agent's: the
       * card then says only that, its name and Close. Null while it is stuck.
       */
      said: { state: 'cleared' | 'ended' | 'replaced'; text: string } | null;
    };

/**
 * Spec 2294: one stuck terminal: which agent, for how long, why, what a person does about it, how many
 * messages are held for it, and Open. It has no other control, and goes when Tower no longer lists it.
 * The words are Tower's, for any cause, known here or not. They can hold a command the agent asks
 * permission for, so they are drawn as text, never as markup.
 *
 * Issue #2401: with its session open under it, its button reads Close, and the line of why is said as it
 * changes; the page keeps such a card while it is open, and it then says what became of the session.
 */
export function StuckCard({ terminal, name = terminal.agent, onOpen, openHref, scope, session }: StuckCardProps) {
  const titleId = useId();
  const now = useNow();
  const age = formatAgeWords(terminal.since, now);
  const open = session?.open === true ? session : null;
  const said = open?.said ?? null;
  return (
    <article
      id={decisionCardDomId(terminal.id, scope)}
      tabIndex={-1}
      className="decisions-card decisions-stuck-card"
      data-cause={terminal.cause}
      {...(said !== null && { 'data-state': said.state })}
      aria-labelledby={titleId}
    >
      <div className="decisions-stuck-head">
        <h3 id={titleId} className="decisions-card-question">{name}</h3>
        {said === null && age !== null && <time className="decisions-stuck-age" dateTime={terminal.since}>{age === 'just now' ? age : `for ${age}`}</time>}
      </div>
      <p className="decisions-stuck-why" {...(open && { role: 'status', 'data-state': said?.state ?? 'stuck' })}>{said?.text ?? terminal.why}</p>
      {said === null && <p className="decisions-stuck-action">{terminal.action}</p>}
      {said === null && terminal.heldMessages > 0 && (
        <p className="decisions-stuck-held">
          {terminal.heldMessages === 1 ? '1 message is held for it.' : `${terminal.heldMessages} messages are held for it.`}
        </p>
      )}
      {/* One button, in one place, open or not: the one pressed keeps the focus as it turns. */}
      {open ? (
        <div className="decisions-form-actions">
          <button type="button" className="decisions-submit-btn" aria-label={`Close ${name}`} aria-expanded aria-controls={open.controls} onClick={open.onClose}>
            Close
          </button>
        </div>
      ) : onOpen && terminal.terminalId !== null && (
        <div className="decisions-form-actions">
          <button type="button" className="decisions-submit-btn" aria-label={`Open ${name}`} {...(session && { 'aria-expanded': false })} onClick={() => onOpen(terminal)}>
            Open
          </button>
        </div>
      )}
      {!open && !onOpen && openHref !== undefined && terminal.terminalId !== null && (
        <div className="decisions-form-actions">
          <a className="decisions-submit-btn" href={openHref} target="_blank" rel="noopener" aria-label={`Open ${name} in a new tab`}>
            Open
          </a>
        </div>
      )}
    </article>
  );
}
