import type { ReactNode } from 'react';
import type { HeldDraft, HeldReason, HeldSend, SentWithRuling } from './rulingState.js';

/** What a held draft is called: a "draft" (of a ruling), a "question" (Spec 2209) or a "reply" (on a request, Spec 2269). */
type HeldWhat = 'draft' | 'question' | 'reply';

/** `what` is the draft as its notice names it. */
const HELD_REASON_TEXT: Record<HeldReason, (id: string, what: HeldWhat) => ReactNode> = {
  'file-missing': (_id, what) => <>The decisions file is gone, so this {what} was not sent.</>,
  // Spec 2045: only a page listing several workspaces' items (the Tower page's Machine view) holds a draft for this.
  'workspace-stopped': (_id, what) => <>Its workspace is no longer running, so this {what} was not sent.</>,
  gone: (id, what) => <>{id} is no longer under <code>## Open</code> (main may have moved it to <code>## Ruled</code>), so this {what} was not sent.</>,
  duplicate: (id, what) => <>Another open item now has the id {id}, so the tab cannot write to either, and this {what} was not sent.</>,
  ruled: (id, what) => (
    <>
      Text has been written under {id} since you started this {what}, so the tab no longer{' '}
      {what === 'question' ? 'takes questions on' : 'writes to'} it, and this {what} was not sent.
    </>
  ),
  'not-writable': id => <>The tab can no longer write a ruling for {id}, so this draft was not sent.</>,
  'no-recipient': id => <>No architect can be asked about {id} any more, so this question was not sent.</>,
  // Spec 2269: a reply's only, whether the request was ended here or elsewhere.
  'request-ended': () => <>This request was ended, so your reply was not sent.</>,
  'followup-ended': () => <>This follow-up was ended, so your reply was not sent.</>,
};

function heldWhat(kind: HeldDraft['kind']): HeldWhat {
  return kind === 'ruling' ? 'draft' : kind;
}

export interface HeldDraftsProps {
  held: readonly HeldDraft[];
  domId: (key: number) => string;
  onDiscard: (key: number) => void;
  /** #2244: Send on a held question whose item can be asked now (the store's `heldSend`); absent, Discard alone. */
  send?: HeldSend;
  /** #2244: questions that went to an item's architect just before the owner's word on it, one line each. */
  sent?: readonly SentWithRuling[];
  /**
   * Spec 2045: where these drafts come from (a workspace's name), shown on each of them. A page
   * listing several workspaces' items passes it; the Decisions tab, showing one file, does not.
   */
  scope?: string;
}

/** "your question went to main, then your word" */
function sentText({ to, count }: SentWithRuling): string {
  return `your ${count === 1 ? 'question' : `${count} questions`} went to ${to}, then your word.`;
}

export function HeldDrafts({ held, domId, onDiscard, send, sent = [], scope }: HeldDraftsProps) {
  return (
    <>
      {sent.length > 0 && (
        <div className="decisions-held decisions-sent">
          {sent.map(note => (
            <p key={note.key} className="decisions-notice decisions-sent-note" role="status">
              {scope && <span className="decisions-scope">{scope} › </span>}
              {note.id}: {sentText(note)}
            </p>
          ))}
        </div>
      )}
      {held.length > 0 && <HeldCards held={held} domId={domId} onDiscard={onDiscard} send={send} scope={scope} />}
    </>
  );
}

function HeldCards({ held, domId, onDiscard, send, scope }: Omit<HeldDraftsProps, 'sent'>) {
  return (
    <section className="decisions-held" aria-label={scope ? `Held drafts in ${scope}` : 'Held drafts'}>
      {held.map(draft => {
        const what = heldWhat(draft.kind);
        const sendable = send?.sendable.has(draft.key) === true;
        const sending = send?.sending.has(draft.key) === true;
        return (
          <article
            key={draft.key}
            id={domId(draft.key)}
            className="decisions-card decisions-held-card"
            aria-label={`Held ${what} for ${draft.id}${scope ? ` in ${scope}` : ''}`}
          >
            <div className="decisions-card-meta">
              {scope && <span className="decisions-scope">{scope} ›</span>}
              <span className="decisions-item-id">{draft.id}</span>
              <span className="decisions-held-tag">Held {what}</span>
            </div>
            {draft.question && <div className="decisions-held-question">{draft.question}</div>}
            <div className="decisions-notice" role="note">
              {/* #2244: Send is judged by the item as it reads now, so the notice is too: the reason it was held no longer holds. */}
              {sendable
                ? <>This question was not sent. {draft.id} takes questions again, so you can send it.</>
                : HELD_REASON_TEXT[draft.reason](draft.id, what)}
            </div>
            <pre className="decisions-ruling-text decisions-held-text">{draft.text}</pre>
            {draft.refusal && <div className="decisions-error" role="alert">{draft.refusal}</div>}
            <div className="decisions-form-actions">
              {send && (sendable || sending) && (
                <button type="button" className="decisions-ask-btn" disabled={sending} onClick={() => send.onSend(draft.key)}>
                  {sending ? 'Sending…' : 'Send'}
                </button>
              )}
              <button type="button" className="decisions-discard-btn" onClick={() => onDiscard(draft.key)}>Discard</button>
            </div>
          </article>
        );
      })}
    </section>
  );
}
