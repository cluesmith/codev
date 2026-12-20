/**
 * Spec 2496: the On ice group of a workspace's tab, and the batch's choices, which a page puts in a frame of
 * its own (the workspace tab in place, the Tower page in its dialog).
 */
import { useId, useState } from 'react';
import type { DecisionItem } from '@cluesmith/codev-types';
import { DecisionCard } from './DecisionCard.js';
import { ICE_MANY_START, iceManyChoices, iceManyRequest, iceWhen, offersIce } from './ice.js';
import type { IceManyChoice, IceManyValue } from './ice.js';
import { DayField, dayProblem } from './IceControls.js';
import type { RulingHandlers, RulingState } from './rulingState.js';

/** An item in the On ice group, with its card's key and anchor (`decisionCardKeys`). */
export interface OnIceEntry {
  item: DecisionItem;
  key: string;
  anchored: boolean;
}

/** One row: the item's heading, since and until when, Bring back; it opens to the item's own card. */
function OnIceRow({ entry, ruling, handlers, workspace }: { entry: OnIceEntry; ruling: RulingState; handlers: RulingHandlers; workspace?: string }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const { item } = entry;
  const when = item.onIce ? iceWhen(item.onIce) : null;
  const inFlight = ruling.icing.has(item.id);
  return (
    <li className="decisions-on-ice-row">
      <div className="decisions-on-ice-line">
        <button type="button" className="decisions-on-ice-toggle" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => setOpen(!open)}>
          {item.question || item.id}
        </button>
        {when && <span className="decisions-on-ice-when">{when.since} · {when.until}</span>}
        {handlers.ice && (
          <button
            type="button"
            className="decisions-ask-btn"
            aria-disabled={inFlight ? 'true' : undefined}
            onClick={() => { if (!inFlight) handlers.ice?.onUnice(item); }}
          >
            {inFlight ? 'Bringing back…' : 'Bring back'}
          </button>
        )}
      </div>
      {open && (
        <div id={bodyId}>
          <DecisionCard item={item} ruling={ruling} handlers={handlers} anchored={entry.anchored} workspace={workspace} />
        </div>
      )}
    </li>
  );
}

/**
 * The items on ice, in the order given, collapsed until opened and counted in its own heading alone; nothing
 * for none. Placed as Tracking is, directly above it.
 */
export function OnIceGroup({ entries, ruling, handlers, workspace }: { entries: readonly OnIceEntry[]; ruling: RulingState; handlers: RulingHandlers; workspace?: string }) {
  if (entries.length === 0) return null;
  return (
    <details className="decisions-tracking decisions-on-ice">
      <summary>On ice <span className="decisions-group-count">{entries.length}</span></summary>
      <ul className="decisions-on-ice-list">
        {entries.map(entry => <OnIceRow key={entry.key} entry={entry} ruling={ruling} handlers={handlers} workspace={workspace} />)}
      </ul>
    </details>
  );
}

export interface IceManyFormProps {
  choices: readonly IceManyChoice[];
  value: IceManyValue;
  onChange: (value: IceManyValue) => void;
  disabled?: boolean;
}

/** The batch's choices, without a frame or buttons: which items, and until when. */
export function IceManyForm({ choices, value, onChange, disabled = false }: IceManyFormProps) {
  const name = useId();
  return (
    <div className="decisions-ice-many">
      <fieldset className="decisions-ice-many-set" disabled={disabled}>
        <legend className="decisions-section-label">Which</legend>
        {choices.map(choice => (
          <label key={choice.key} className="decisions-ice-many-choice">
            <input type="radio" name={`${name}-which`} checked={value.choice === choice.key} onChange={() => onChange({ ...value, choice: choice.key })} />
            {choice.label}
          </label>
        ))}
      </fieldset>
      <fieldset className="decisions-ice-many-set" disabled={disabled}>
        <legend className="decisions-section-label">Until</legend>
        <label className="decisions-ice-many-choice">
          <input type="radio" name={`${name}-until`} checked={!value.dated} onChange={() => onChange({ ...value, dated: false })} />
          until I say
        </label>
        <label className="decisions-ice-many-choice">
          <input type="radio" name={`${name}-until`} checked={value.dated} onChange={() => onChange({ ...value, dated: true })} />
          until a date
        </label>
        {value.dated && (
          <DayField day={value.day} onDay={day => onChange({ ...value, day })} problem={dayProblem(value.day)} disabled={disabled} label="Back on" />
        )}
      </fieldset>
    </div>
  );
}

/**
 * The workspace tab's Put on ice…: the batch's choices in place under it, with Put on ice and Cancel; nothing
 * when no item is open. A refusal stays in the form; the store reads the document again.
 */
export function IceManyControl({ items, ice }: { items: readonly DecisionItem[]; ice: NonNullable<RulingHandlers['ice']> }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<IceManyValue>(ICE_MANY_START);
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const choices = iceManyChoices(items);
  // Offered while there is something to put on ice from a Tower that keeps ice. Once open, it stays mounted
  // until Cancel or a press that went, even when the list empties, so its refusal is not lost unseen.
  if (!open && (choices.length === 0 || !offersIce(items))) return null;
  const request = iceManyRequest(choices, value, new Date());
  const close = () => {
    setOpen(false);
    setValue(ICE_MANY_START);
    setRefusal(null);
  };
  const put = async () => {
    if (sending || !request.ok) return;
    setSending(true);
    setRefusal(null);
    const result = await ice.onIceMany(request.ids, request.until);
    setSending(false);
    if (result === null) close();
    else setRefusal(result);
  };
  if (!open) {
    return (
      <div className="decisions-ice-many-control">
        <button type="button" className="decisions-ask-btn" onClick={() => setOpen(true)}>Put on ice…</button>
      </div>
    );
  }
  return (
    <div className="decisions-ice-many-control" role="group" aria-label="Put on ice">
      {choices.length > 0
        ? <IceManyForm choices={choices} value={value} onChange={setValue} disabled={sending} />
        : <p className="decisions-ice-many-none">No open item is left to put on ice.</p>}
      {refusal && <div className="decisions-error" role="alert">{refusal}</div>}
      <div className="decisions-form-actions decisions-ice-many-actions">
        <button type="button" className="decisions-submit-btn" aria-disabled={sending || !request.ok ? 'true' : undefined} data-sending={sending ? '' : undefined} onClick={() => { void put(); }}>
          {sending ? 'Putting on ice…' : 'Put on ice'}
        </button>
        <button type="button" className="decisions-ask-btn" aria-disabled={sending ? 'true' : undefined} onClick={() => { if (!sending) close(); }}>Cancel</button>
      </div>
    </div>
  );
}

