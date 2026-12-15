import type { DecisionHistoryCard } from '@cluesmith/codev-types';
import { DecisionCard } from './DecisionCard.js';
import { DecisionsMarkdown } from './DecisionsMarkdown.js';
import { RequestCard } from './RequestCard.js';
import { NO_ACTIONS, NO_RULINGS } from './rulingState.js';

const DAY_TIME: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };

/**
 * Spec 2338 (D12): when a topic ended, in the viewer's zone: "Dec 14, 10:32 PM", with the year when it is
 * not this one. Tower's text as it came, should it not be a time.
 */
export function historyWhen(at: string, now: Date = new Date()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  const year: Intl.DateTimeFormatOptions = date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' };
  return date.toLocaleString(undefined, { ...DAY_TIME, ...year });
}

export function HistoryTime({ at }: { at: string }) {
  return <time className="decisions-history-time" dateTime={at}>{historyWhen(at)}</time>;
}

type ItemCard = Extract<DecisionHistoryCard, { type: 'item' }>;

/** How an item ended: its ruling, shown verbatim as the open card shows one, or that it left with none. */
function Ending({ card }: { card: ItemCard }) {
  const { ruling } = card;
  if (!ruling) {
    return <div className="decisions-history-ending">Closed with no word Tower saw · <HistoryTime at={card.leftAt} /></div>;
  }
  return (
    <div className="decisions-ruling decisions-history-ruling">
      <div className="decisions-history-ending">
        {ruling.word === null ? 'Comment' : <>Ruled <code>{ruling.word}</code></>}
        {' · '}<HistoryTime at={ruling.at} />
        {' · '}{ruling.route === 'tab' ? 'on the Attention page' : 'in the file'}
      </div>
      {ruling.text && <pre className="decisions-ruling-text">{ruling.text}</pre>}
    </div>
  );
}

/**
 * Spec 2338 (D8): one History topic opened: the card it had when it was open, drawn with no action at
 * all, so nothing in it can be ruled, asked, answered, tracked or ended; the only control left is its
 * thread's fold. A link or a picture in its text does what it does on the open card (the host opens the
 * link, or shows the picture full size), which reads and writes nothing. An item's card ends with how it ended and its line in `## Ruled`; a request's with
 * when it was done. Never anchored: an open item may have the same id. Rendered inside a
 * `DecisionsHostProvider`, for the pictures.
 */
export function HistoryCard({ card }: { card: DecisionHistoryCard }) {
  if (card.type === 'request') {
    return (
      <RequestCard request={card.request} to={null} ruling={NO_RULINGS} handlers={NO_ACTIONS} ended>
        <div className="decisions-history-ending">Done · <HistoryTime at={card.doneAt} /></div>
      </RequestCard>
    );
  }
  return (
    <DecisionCard item={card.item} ruling={NO_RULINGS} handlers={NO_ACTIONS} anchored={false} ended>
      <Ending card={card} />
      {card.closingLine && (
        <div className="decisions-history-closing">
          <div className="decisions-history-ending">Its line in <code>## Ruled</code></div>
          <DecisionsMarkdown source={card.closingLine} />
        </div>
      )}
    </DecisionCard>
  );
}
