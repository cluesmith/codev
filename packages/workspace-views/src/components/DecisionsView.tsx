import { useEffect, useRef } from 'react';
import type { DecisionsDocument } from '@cluesmith/codev-types';
import { useDecisions } from '../hooks/useDecisions.js';
import type { DecisionsViewHost } from '../host.js';
import { DecisionCard, decisionCardDomId, decisionCardKeys } from './decisions/DecisionCard.js';
import { DecisionsMarkdown } from './decisions/DecisionsMarkdown.js';
import { DECISIONS_FILE_PROBLEM_TEXT } from './decisions/fileProblems.js';
import { HeldDrafts } from './decisions/HeldDrafts.js';
import { groupByKind, isWaiting } from './decisions/kinds.js';
import { DecisionsHostProvider } from './decisions/HostContext.js';
import { useRulingState } from './decisions/rulingState.js';
import type { RulingHandlers, RulingState } from './decisions/rulingState.js';

export { STAMP_FORMAT, STAMP_TIME_FORMAT } from './decisions/DecisionCard.js';

interface DecisionsViewProps {
  host: DecisionsViewHost;
  /** Whether the view is the one on screen: it reads the file only while it is. */
  isActive: boolean;
  /**
   * Spec 2045 (R10): an item to bring into view, from a deep link. Once a document has arrived while
   * the view is on screen, its card is scrolled into view and focused, and `onFocusItemConsumed` is
   * called; an id that document does not hold is consumed without a word. Until a document arrives
   * (the first read failed, or found no file) the target is kept for the next read.
   */
  focusItem?: string | null;
  onFocusItemConsumed?: () => void;
}

function DecisionsBody({ doc, ruling, handlers }: { doc: DecisionsDocument; ruling: RulingState; handlers: RulingHandlers }) {
  // Keyed over the whole file, in its order, before grouping: a card's key and anchor do not depend on its group.
  const keys = decisionCardKeys(doc.items);
  const groups = groupByKind(doc.items.map((item, index) => ({ item, ...keys[index] })), (entry) => entry.item);
  return (
    <>
      {doc.problems.map(problem => (
        <div key={problem} className="decisions-notice" role="status">{DECISIONS_FILE_PROBLEM_TEXT[problem]}</div>
      ))}
      {doc.items.length > 0 ? (
        // Spec 2209 (D5): by kind, each group in the file's order. An item ruled but not yet closed stays in its group, uncounted.
        groups.map((group) => {
          const waiting = group.items.filter((entry) => isWaiting(entry.item)).length;
          return (
            <div key={group.kind} className="decisions-group" data-kind={group.kind} role="group" aria-label={group.heading}>
              <h3 className="decisions-group-heading">
                {group.heading}
                {waiting > 0 && <span className="decisions-group-count">{waiting}</span>}
              </h3>
              <div className="decisions-cards">
                {group.items.map((entry) => (
                  <DecisionCard
                    key={entry.key}
                    item={entry.item}
                    ruling={ruling}
                    handlers={handlers}
                    anchored={entry.anchored}
                  />
                ))}
              </div>
            </div>
          );
        })
      ) : (
        // #2244: not while something the owner wrote is held at the top.
        !doc.problems.includes('open-missing') && ruling.held.length === 0 && <div className="decisions-empty">Nothing needs your attention.</div>
      )}
      <details className="decisions-ruled">
        <summary>Closed</summary>
        {doc.ruledMarkdown
          ? <DecisionsMarkdown source={doc.ruledMarkdown} />
          : <div className="decisions-ruled-empty">Nothing under <code>## Ruled</code> yet.</div>}
      </details>
    </>
  );
}

/**
 * Spec 1819: the Attention view (the Decisions view before Spec 2209) — the workspace's
 * pending-decisions file, read and ruled through the host. A host keeps it mounted while it is
 * hidden (the dashboard while its tab exists), so its state — the drafts with it — survives being
 * hidden.
 */
export function DecisionsView({ host, isActive, focusItem, onFocusItemConsumed }: DecisionsViewProps) {
  // Called through the host, so a class instance keeps its `this`.
  const { state, applyDocument } = useDecisions(() => host.read(), isActive);
  const doc = state.status === 'ready' ? state.document
    : state.status === 'error' ? state.lastDocument
      : null;

  const { ruling, handlers, onDiscard, heldDomId, heldSend } = useRulingState(doc, state.status === 'not-found' ? 'file-missing' : null, host, applyDocument);

  // R10: the deep link's item, once a document is on screen. Each target is acted on once, so a
  // host that keeps passing it does not have focus pulled back to the card on every re-read.
  const handledFocusItem = useRef<string | null>(null);
  useEffect(() => {
    if (!focusItem) {
      handledFocusItem.current = null;
      return;
    }
    if (!doc || !isActive || handledFocusItem.current === focusItem) return;
    handledFocusItem.current = focusItem;
    const card = document.getElementById(decisionCardDomId(focusItem));
    if (card) {
      // Ringed until focus leaves it (styles.css): the only sign, besides the scroll, of where the link went.
      card.setAttribute('data-linked', '');
      card.addEventListener('blur', () => card.removeAttribute('data-linked'), { once: true });
      card.scrollIntoView({ block: 'start' });
      card.focus({ preventScroll: true });
    }
    onFocusItemConsumed?.();
  }, [focusItem, doc, isActive, onFocusItemConsumed]);

  return (
    <DecisionsHostProvider host={host}>
      <div className="decisions-view">
        <div className="decisions-content">
          <div className="decisions-header">
            <h2 className="decisions-title">Attention</h2>
            {doc && <span className="decisions-count">{doc.items.filter(isWaiting).length} waiting</span>}
          </div>
          {doc && <div className="decisions-path"><code>{doc.path}</code></div>}
          {state.status === 'loading' && <div className="decisions-loading">Loading…</div>}
          {state.status === 'not-found' && <div className="decisions-notice decisions-notice--no-file" role="status">{state.message}</div>}
          {state.status === 'error' && (
            <div className="decisions-error" role="alert">
              {state.message}
              {state.lastDocument && ' Showing the last version read.'}
            </div>
          )}
          {(ruling.held.length > 0 || ruling.sentWithRuling.length > 0) && (
            <HeldDrafts held={ruling.held} domId={heldDomId} onDiscard={onDiscard} send={heldSend} sent={ruling.sentWithRuling} />
          )}
          {doc && <DecisionsBody doc={doc} ruling={ruling} handlers={handlers} />}
        </div>
      </div>
    </DecisionsHostProvider>
  );
}
