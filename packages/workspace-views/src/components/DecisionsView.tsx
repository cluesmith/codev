import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { DecisionItem, DecisionsDocument, DecisionsFileProblem } from '@cluesmith/codev-types';
import { useDecisions } from '../hooks/useDecisions.js';
import type { DecisionsViewHost } from '../host.js';
import { DecisionCard, decisionCardDomId } from './decisions/DecisionCard.js';
import { DecisionsMarkdown } from './decisions/DecisionsMarkdown.js';
import { HeldDrafts } from './decisions/HeldDrafts.js';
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

const FILE_PROBLEM_TEXT: Record<DecisionsFileProblem, ReactNode> = {
  'open-missing': <>This file has no <code>## Open</code> section, so there is nothing to rule on.</>,
  'open-multiple': <>This file has more than one <code>## Open</code> section. Every item is read-only until there is one.</>,
  'ruled-multiple': <>This file has more than one <code>## Ruled</code> section; only the first is read.</>,
};

/** React keys that stay with an item when items re-order: its id, plus a count for duplicate ids. */
function itemKeys(items: DecisionItem[]): string[] {
  const seen = new Map<string, number>();
  return items.map(item => {
    const n = seen.get(item.id) ?? 0;
    seen.set(item.id, n + 1);
    return `${item.id}#${n}`;
  });
}

function DecisionsBody({ doc, ruling, handlers }: { doc: DecisionsDocument; ruling: RulingState; handlers: RulingHandlers }) {
  const keys = itemKeys(doc.items);
  return (
    <>
      {doc.problems.map(problem => (
        <div key={problem} className="decisions-notice" role="status">{FILE_PROBLEM_TEXT[problem]}</div>
      ))}
      {doc.items.length > 0 ? (
        <div className="decisions-cards">
          {doc.items.map((item, index) => (
            <DecisionCard
              key={keys[index]}
              item={item}
              ruling={ruling}
              handlers={handlers}
              anchored={keys[index] === `${item.id}#0`}
            />
          ))}
        </div>
      ) : (
        !doc.problems.includes('open-missing') && <div className="decisions-empty">No open decisions.</div>
      )}
      <details className="decisions-ruled">
        <summary>Ruled</summary>
        {doc.ruledMarkdown
          ? <DecisionsMarkdown source={doc.ruledMarkdown} />
          : <div className="decisions-ruled-empty">Nothing under <code>## Ruled</code> yet.</div>}
      </details>
    </>
  );
}

/**
 * Spec 1819: the Decisions view — the workspace's pending-decisions file, read and ruled through
 * the host. A host keeps it mounted while it is hidden (the dashboard while its tab exists), so its
 * state — the drafts with it — survives being hidden.
 */
export function DecisionsView({ host, isActive, focusItem, onFocusItemConsumed }: DecisionsViewProps) {
  // Called through the host, so a class instance keeps its `this`.
  const { state, applyDocument } = useDecisions(() => host.read(), isActive);
  const doc = state.status === 'ready' ? state.document
    : state.status === 'error' ? state.lastDocument
      : null;

  const { ruling, handlers, onDiscard, heldDomId } = useRulingState(doc, state.status === 'not-found', host, applyDocument);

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
            <h2 className="decisions-title">Decisions</h2>
            {doc && <span className="decisions-count">{doc.items.length} open</span>}
          </div>
          {doc && <div className="decisions-path"><code>{doc.path}</code></div>}
          {state.status === 'loading' && <div className="decisions-loading">Loading decisions…</div>}
          {state.status === 'not-found' && <div className="decisions-notice decisions-notice--no-file" role="status">{state.message}</div>}
          {state.status === 'error' && (
            <div className="decisions-error" role="alert">
              {state.message}
              {state.lastDocument && ' Showing the last version read.'}
            </div>
          )}
          {ruling.held.length > 0 && <HeldDrafts held={ruling.held} domId={heldDomId} onDiscard={onDiscard} />}
          {doc && <DecisionsBody doc={doc} ruling={ruling} handlers={handlers} />}
        </div>
      </div>
    </DecisionsHostProvider>
  );
}
