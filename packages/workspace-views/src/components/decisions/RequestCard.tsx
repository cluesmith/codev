import { useId, useLayoutEffect, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import type { DecisionRequest } from '@cluesmith/codev-types';
import { NO_MAIN_TEXT, NoSecrets, useFitHeight } from './AskForm.js';
import { requestTitle } from './requests.js';
import type { RulingHandlers, RulingState } from './rulingState.js';
import { showsFirstQuestion, Thread } from './Thread.js';

export interface RequestCardProps {
  request: DecisionRequest;
  /** Whom a reply goes to: the workspace's `main`, or null where it has none, when the card says so in place of the box. */
  to: string | null;
  /** The draft store of the request's workspace (`useRulingState`, given its requests). */
  ruling: RulingState;
  handlers: RulingHandlers;
  /** Spec 2299: the card is in the Tracking group: it offers no Track, and says nothing of being tracked, which the group does. */
  aside?: boolean;
  /**
   * Spec 2338 (D9): the request has ended (a History card): no "Tracked" mark, and its thread says a
   * question had no answer, never that someone is answering it.
   */
  ended?: boolean;
  /** Spec 2338 (D8): drawn last inside the card; a History card's "Done". */
  children?: ReactNode;
}

/** The reply box the owner is typing in, and its request; null once they leave it. */
let typing: { requestId: string; box: HTMLTextAreaElement } | null = null;

/**
 * Issue #2295: an answer moves its request to another group, where its card is drawn anew. A reply being
 * typed then keeps its words (the draft store has them); this gives the new box the focus and the cursor
 * the old one had, so the next key lands where the owner was typing.
 */
function useKeptTyping(requestId: string, boxRef: RefObject<HTMLTextAreaElement | null>) {
  // A box that left the page with no card drawn in its place is forgotten, so the request's card takes no
  // focus if it comes back. After the commit: a new card reads the old box in the same commit, after this.
  useLayoutEffect(() => () => queueMicrotask(() => {
    if (typing !== null && !typing.box.isConnected) typing = null;
  }), []);
  useLayoutEffect(() => {
    const box = boxRef.current;
    // Still on the page: the owner is typing there, in another view of the same request.
    if (box === null || typing?.requestId !== requestId || typing.box.isConnected) return;
    const { selectionStart, selectionEnd } = typing.box;
    typing = null;
    // Focus went nowhere when the old box left the page; anywhere else, the owner has moved on.
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    box.focus();
    box.setSelectionRange(selectionStart, selectionEnd);
  }, [requestId, boxRef]);
  return {
    onFocus: (event: { currentTarget: HTMLTextAreaElement }) => { typing = { requestId, box: event.currentTarget }; },
    onBlur: () => { typing = null; },
  };
}

/**
 * Spec 2269: one of the owner's open requests to a workspace's `main`: its thread, drawn as an item's
 * is, the box to reply in, Track (Spec 2299) and Done. The box shows only where the host sends
 * requests, and each button only where it does what the button says, so a host without any shows the
 * thread read-only. A request tracked before and answered since says "Tracked" beside its id.
 * Rendered inside a `DecisionsHostProvider`.
 */
export function RequestCard({ request, to, ruling, handlers, aside = false, ended = false, children }: RequestCardProps) {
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
  const kept = useKeptTyping(request.id, boxRef);
  const fold = useState(false);
  // Issue #2459: the request's words once. The heading says them while the thread's first question is folded
  // away; with that question in sight the card starts at its id and "You asked", and the heading, which names
  // the card, is read by a screen reader only.
  const headingDrawn = !showsFirstQuestion(request.qa, fold[0]);

  const canReply = !busy && text.trim() !== '';
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canReply && reply && draft) reply.onReply(request, draft);
  };
  return (
    <article className="decisions-card decisions-request-card" aria-labelledby={titleId}>
      <div className="decisions-card-meta">
        <span className="decisions-request-id">{request.id}</span>
        {!aside && !ended && request.trackedAt !== undefined && <span className="decisions-request-tracked">Tracked</span>}
      </div>
      <h3 id={titleId} className={headingDrawn ? 'decisions-card-question' : 'decisions-visually-hidden'}>{requestTitle(request)}</h3>
      {/* Issue #2268: folded, with the pending word, as an item's thread is; keyed by the request's id. */}
      <Thread itemId={request.id} entries={request.qa} ended={ended} fold={fold} />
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
            {...kept}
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
      {children}
    </article>
  );
}
