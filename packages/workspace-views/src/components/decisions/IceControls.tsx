/** Spec 2496: a card's ice controls, and the day field they and the batch share. */
import { useId, useState } from 'react';
import type { DecisionItem } from '@cluesmith/codev-types';
import { iceWhen, tomorrowOf, untilOfDay } from './ice.js';
import type { RulingHandlers, RulingState } from './rulingState.js';

interface DayFieldProps {
  day: string;
  onDay: (day: string) => void;
  /** Why the day cannot be taken; null when it can or none is chosen yet. */
  problem: string | null;
  disabled: boolean;
  label: string;
}

/** A calendar day after today, and why the one chosen cannot be taken. */
export function DayField({ day, onDay, problem, disabled, label }: DayFieldProps) {
  const problemId = useId();
  return (
    <>
      <input
        type="date"
        className="decisions-ice-day"
        aria-label={label}
        value={day}
        min={tomorrowOf(new Date())}
        disabled={disabled}
        aria-invalid={problem !== null ? 'true' : undefined}
        aria-describedby={problem !== null ? problemId : undefined}
        onChange={event => onDay(event.target.value)}
      />
      {problem !== null && <span id={problemId} className="decisions-ice-problem" role="alert">{problem}</span>}
    </>
  );
}

/** The day field's problem once a day is typed: none while it is empty, which only holds its button inert. */
export function dayProblem(day: string): string | null {
  if (day === '') return null;
  const until = untilOfDay(day, new Date());
  return until.ok ? null : until.message;
}

/**
 * A card's ice controls: on an item on ice, since and until when, and Bring back; on one that waits, Put on
 * ice (until the owner says, at one press) and until…, which opens a day field in place. While either is in
 * flight every action of the card waits (`RulingState.icing`).
 */
export function IceControls({ item, ruling, ice }: { item: DecisionItem; ruling: RulingState; ice: NonNullable<RulingHandlers['ice']> }) {
  const [choosing, setChoosing] = useState(false);
  const [day, setDay] = useState('');
  const inFlight = ruling.icing.has(item.id);
  const busy = inFlight || ruling.submitting.has(item.id) || ruling.asking.has(item.id) || ruling.notKnown.has(item.id);
  const refusal = ruling.iceRefusals.get(item.id)?.text;

  if (item.onIce) {
    const when = iceWhen(item.onIce);
    return (
      <div className="decisions-ice" data-on-ice="">
        <span className="decisions-ice-when">{when.since}, {when.until}</span>
        <button type="button" className="decisions-ask-btn" aria-disabled={busy ? 'true' : undefined} onClick={() => { if (!busy) ice.onUnice(item); }}>
          {inFlight ? 'Bringing back…' : 'Bring back'}
        </button>
        {refusal && <div className="decisions-error" role="alert">{refusal}</div>}
      </div>
    );
  }
  if (item.currentRuling !== '') return null;

  const problem = dayProblem(day);
  const dated = untilOfDay(day, new Date());
  const putDated = () => {
    if (busy || !dated.ok) return;
    ice.onIce(item, dated.until);
  };
  return (
    <div className="decisions-ice">
      {choosing ? (
        <>
          <DayField day={day} onDay={setDay} problem={problem} disabled={inFlight} label="Back on" />
          <button type="button" className="decisions-ask-btn" aria-disabled={busy || !dated.ok ? 'true' : undefined} onClick={putDated}>
            {inFlight ? 'Putting on ice…' : 'Put on ice'}
          </button>
          <button type="button" className="decisions-ask-btn" aria-disabled={inFlight ? 'true' : undefined} onClick={() => { if (!inFlight) setChoosing(false); }}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <button type="button" className="decisions-ask-btn" aria-disabled={busy ? 'true' : undefined} onClick={() => { if (!busy) ice.onIce(item); }}>
            {inFlight ? 'Putting on ice…' : 'Put on ice'}
          </button>
          <button type="button" className="decisions-ask-btn" aria-disabled={busy ? 'true' : undefined} onClick={() => { if (!busy) setChoosing(true); }}>
            until…
          </button>
        </>
      )}
      {refusal && <div className="decisions-error" role="alert">{refusal}</div>}
    </div>
  );
}

