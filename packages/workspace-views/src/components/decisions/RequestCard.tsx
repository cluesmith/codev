import { useId } from 'react';
import type { FormEvent } from 'react';
import type { DecisionRequest } from '@cluesmith/codev-types';
import { NO_MAIN_TEXT, NoSecrets, useFitHeight } from './AskForm.js';
import { requestTitle } from './requests.js';
import type { RulingHandlers, RulingState } from './rulingState.js';
import { Thread } from './Thread.js';

export interface RequestCardProps {
  request: DecisionRequest;
  /** Whom a reply goes to: the workspace's `main`, or null where it has none, when the card says so in place of the box. */
  to: string | null;
  /** The draft store of the request's workspace (`useRulingState`, given its requests). */
  ruling: RulingState;
  handlers: RulingHandlers;
  /** Spec 2299: the card is in the Tracking group: it offers no Track, and says nothing of being tracked, which the group does. */
  aside?: boolean;
}

/**
 * Spec 2269: one of the owner's open requests to a workspace's `main`: its thread, drawn as an item's
 * is, the box to reply in, Track (Spec 2299) and Done. The box shows only where the host sends
 * requests, and each button only where it does what the button says, so a host without any shows the
 * thread read-only. A request tracked before and answered since says "Tracked" beside its id.
 * Rendered inside a `DecisionsHostProvider`.
 */
export function RequestCard({ request, to, ruling, handlers, aside = false }: RequestCardProps) {
  const titleId = useId();
  const boxId = useId();
  const reply = handlers.request?.reply;
  const onDone = handlers.request?.onDone;
  const onTrack = aside ? undefined : handlers.request?.onTrack;
  const draft = ruling.replies.get(request.id);
  const text = draft?.text ?? '';
  const replying = ruling.replying.has(request.id);
  const ending = ruling.ending.has(request.id);
  const tracking = ruling.tracking.has(request.id);
  const busy = replying || ending || tracking;
  const endRefusal = ruling.endRefusals.get(request.id);
  const boxRef = useFitHeight(text, reply !== undefined && to !== null);

  const canReply = !busy && text.trim() !== '';
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canReply && reply && draft) reply.onReply(request, draft);
  };
  return (
    <article className="decisions-card decisions-request-card" aria-labelledby={titleId}>
      <div className="decisions-card-meta">
        <span className="decisions-request-id">{request.id}</span>
        {!aside && request.trackedAt !== undefined && <span className="decisions-request-tracked">Tracked</span>}
      </div>
      <h3 id={titleId} className="decisions-card-question">{requestTitle(request)}</h3>
      {/* Issue #2268: folded, with the pending word, as an item's thread is; keyed by the request's id. */}
      <Thread itemId={request.id} entries={request.qa} />
      {reply && (to === null ? <p className="decisions-ask-none">{NO_MAIN_TEXT}</p> : (
        <form className="decisions-ask" onSubmit={handleSubmit}>
          <label htmlFor={boxId} className="decisions-section-label decisions-ask-label">Ask <span className="decisions-ask-who">{to}</span></label>
          <textarea
            id={boxId}
            ref={boxRef}
            className="decisions-comment decisions-ask-box"
            rows={1}
            value={text}
            readOnly={replying}
            placeholder="Your reply"
            onChange={event => reply.onEdit(request, event.target.value)}
          />
          <NoSecrets />
          {draft?.refusal && <div className="decisions-error" role="alert">{draft.refusal}</div>}
          <div className="decisions-form-actions">
            <button type="submit" className="decisions-ask-btn" disabled={!canReply}>{replying ? 'Sending…' : 'Send'}</button>
          </div>
        </form>
      ))}
      {(onDone || onTrack) && (
        <div className="decisions-request-end">
          {endRefusal && <div className="decisions-error" role="alert">{endRefusal}</div>}
          <div className="decisions-form-actions">
            {onTrack && (
              <button type="button" className="decisions-discard-btn" disabled={busy} onClick={() => onTrack(request)}>
                {tracking ? 'Tracking…' : 'Track'}
              </button>
            )}
            {onDone && (
              <button type="button" className="decisions-discard-btn" disabled={busy} onClick={() => onDone(request)}>
                {ending ? 'Ending…' : 'Done'}
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
