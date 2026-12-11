import type { ReactNode } from 'react';
import type { HeldDraft, HeldReason } from './rulingState.js';

/** `what` is the draft as its notice names it: a "draft" (of a ruling) or a "question" (Spec 2209). */
const HELD_REASON_TEXT: Record<HeldReason, (id: string, what: 'draft' | 'question') => ReactNode> = {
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
};

export interface HeldDraftsProps {
  held: readonly HeldDraft[];
  domId: (key: number) => string;
  onDiscard: (key: number) => void;
  /**
   * Spec 2045: where these drafts come from (a workspace's name), shown on each of them. A page
   * listing several workspaces' items passes it; the Decisions tab, showing one file, does not.
   */
  scope?: string;
}

export function HeldDrafts({ held, domId, onDiscard, scope }: HeldDraftsProps) {
  return (
    <section className="decisions-held" aria-label={scope ? `Held drafts in ${scope}` : 'Held drafts'}>
      {held.map(draft => {
        const what = draft.kind === 'question' ? 'question' : 'draft';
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
            <div className="decisions-notice" role="note">{HELD_REASON_TEXT[draft.reason](draft.id, what)}</div>
            <pre className="decisions-ruling-text decisions-held-text">{draft.text}</pre>
            <div className="decisions-form-actions">
              <button type="button" className="decisions-discard-btn" onClick={() => onDiscard(draft.key)}>Discard</button>
            </div>
          </article>
        );
      })}
    </section>
  );
}
