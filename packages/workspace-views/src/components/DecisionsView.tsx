import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DecisionFollowup, DecisionRequest, DecisionsDocument, StuckTerminal } from '@cluesmith/codev-types';
import { useDecisions } from '../hooks/useDecisions.js';
import { offersHistory } from '../hooks/useHistory.js';
import type { HistoryHost } from '../hooks/useHistory.js';
import type { DecisionsViewHost } from '../host.js';
import { DecisionCard, decisionCardDomId, decisionCardKeys } from './decisions/DecisionCard.js';
import { DecisionsMarkdown } from './decisions/DecisionsMarkdown.js';
import { doneLine, focusIsFree, nextFocusKey } from './decisions/afterRuling.js';
import { decisionsFileProblemText } from './decisions/fileProblems.js';
import { HeldDrafts } from './decisions/HeldDrafts.js';
import { History } from './decisions/History.js';
import { attentionCounts } from './decisions/counts.js';
import { groupByKind, isOnIce, isWaiting, respondingCount, waitingCount } from './decisions/kinds.js';
import { IceManyControl, OnIceGroup } from './decisions/OnIce.js';
import { DecisionsHostProvider } from './decisions/HostContext.js';
import { RequestCard } from './decisions/RequestCard.js';
import { RequestForm } from './decisions/RequestForm.js';
import { useRequestForm } from './decisions/useRequestForm.js';
import type { RequestFormState, SendRequest } from './decisions/useRequestForm.js';
import { isResponding, waitsOnOwner } from './decisions/requests.js';
import { oldestStuckFirst, StuckCard } from './decisions/StuckCard.js';
import { useRulingState } from './decisions/rulingState.js';
import type { RulingDone, RulingHandlers, RulingState } from './decisions/rulingState.js';

export { STAMP_FORMAT, STAMP_TIME_FORMAT } from './decisions/DecisionCard.js';

interface DecisionsViewProps {
  host: DecisionsViewHost;
  /** Whether the view is the one on screen: it reads the file only while it is. */
  isActive: boolean;
  workspaceName?: string;
  /**
   * Spec 2045 (R10): an item to bring into view, from a deep link. Once a document has arrived while
   * the view is on screen, its card is scrolled into view and focused, and `onFocusItemConsumed` is
   * called; an id that document does not hold is consumed without a word. Until a document arrives
   * (the first read failed, or found no file) the target is kept for the next read.
   */
  focusItem?: string | null;
  onFocusItemConsumed?: () => void;
}

/** Spec 2294: the workspace's stuck terminals as a group of their own, oldest first, with how many; nothing for none. */
function StuckGroup({ stuck, onOpen }: { stuck: readonly StuckTerminal[]; onOpen?: (terminal: StuckTerminal) => void }) {
  if (stuck.length === 0) return null;
  return (
    <div className="decisions-group" data-kind="stuck" role="group" aria-label="Stuck">
      <h3 className="decisions-group-heading">
        Stuck
        <span className="decisions-group-count">{stuck.length}</span>
      </h3>
      <div className="decisions-cards">
        {oldestStuckFirst(stuck).map(terminal => <StuckCard key={terminal.id} terminal={terminal} onOpen={onOpen} />)}
      </div>
    </div>
  );
}

interface RequestGroupProps {
  kind: 'requests' | 'responding';
  heading: string;
  open: readonly DecisionRequest[];
  /** Whom a reply goes to (`DecisionRequests.to`). */
  to: string | null;
  ruling: RulingState;
  handlers: RulingHandlers;
}

/** Spec 2269: some of the open requests as a group of their own, oldest first, with how many; nothing for none. */
function RequestGroup({ kind, heading, open, to, ruling, handlers }: RequestGroupProps) {
  if (open.length === 0) return null;
  return (
    <div className="decisions-group" data-kind={kind} role="group" aria-label={heading}>
      <h3 className="decisions-group-heading">
        {heading}
        <span className="decisions-group-count">{open.length}</span>
      </h3>
      <div className="decisions-cards">
        {open.map(request => <RequestCard key={request.id} request={request} to={to} ruling={ruling} handlers={handlers} />)}
      </div>
    </div>
  );
}

/**
 * Spec 2299: the requests the owner tracks and has put out of the open list, oldest first, collapsed
 * until opened. Counted in its own heading and nowhere else.
 */
function Tracking({ tracked, followups, to, ruling, handlers }: Omit<RequestGroupProps, 'kind' | 'heading' | 'open'> & {
  tracked: readonly DecisionRequest[];
  followups: readonly DecisionFollowup[];
}) {
  const count = tracked.length + followups.length;
  if (count === 0) return null;
  return (
    <details className="decisions-tracking">
      <summary>Tracking <span className="decisions-group-count">{count}</span></summary>
      <div className="decisions-cards">
        {tracked.map(request => (
          <RequestCard key={request.id} request={request} to={to} ruling={ruling} handlers={handlers} aside />
        ))}
        {followups.map(followup => (
          <RequestCard key={followup.id} followup={followup} to={followup.architect} ruling={ruling} handlers={handlers} aside />
        ))}
      </div>
    </details>
  );
}

interface DecisionsBodyProps {
  doc: DecisionsDocument;
  workspaceName?: string;
  ruling: RulingState;
  handlers: RulingHandlers;
  /** The request form's draft; null where the host sends no requests, and there is then no form. */
  form: RequestFormState | null;
  /** Shows a stuck terminal's session; absent where the host opens none. */
  onOpenSession?: (terminal: StuckTerminal) => void;
  /** Spec 2338 (D11): the host, where it offers History, which then takes the Closed list's place; else null. */
  history: HistoryHost | null;
}

function DecisionsBody({ doc, workspaceName, ruling, handlers, form, onOpenSession, history }: DecisionsBodyProps) {
  // Keyed over the whole file, in its order, before grouping: a card's key and anchor do not depend on its group.
  const keys = decisionCardKeys(doc.items);
  const entries = doc.items.map((item, index) => ({ item, ...keys[index] }));
  // Spec 2496: an item on ice leaves its kind group for the On ice group, in the file's order.
  const onIce = entries.filter((entry) => isOnIce(entry.item));
  const shownItems = entries.filter((entry) => !isOnIce(entry.item));
  const groups = groupByKind(shownItems, (entry) => entry.item);
  // Spec 2269: from a Tower that sends requests; an older one's document carries none, and shows neither form nor group.
  const { requests } = doc;
  const open = requests?.open ?? [];
  // Spec 2294: absent with nothing stuck, and from an older Tower.
  const stuck = doc.stuck ?? [];
  const requestGroup = { to: requests?.to ?? null, ruling, handlers };
  return (
    <>
      {requests && form && <RequestForm workspaceName={requests.workspaceName} to={requests.to} target={requests.workspaceName} form={form} />}
      {/* Spec 2294: above everything that waits: an agent is stopped until someone acts. */}
      <StuckGroup stuck={stuck} onOpen={onOpenSession} />
      {/* Issue #2295: what needs the owner comes first; the requests being answered come after all of it. */}
      <RequestGroup kind="requests" heading="Requests" open={open.filter(waitsOnOwner)} {...requestGroup} />
      {doc.problems.map(problem => (
        <div key={problem} className="decisions-notice" role="status">{decisionsFileProblemText(problem, doc.outsideOpen)}</div>
      ))}
      {/* Spec 2496: above the item groups, while any item is open and this Tower keeps ice; once open, it stays
          until closed, so a refusal stays in view after the list empties. */}
      {handlers.ice && <IceManyControl items={doc.items} ice={handlers.ice} />}
      {shownItems.length > 0 ? (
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
                    workspace={workspaceName ?? requests?.workspaceName}
                  />
                ))}
              </div>
            </div>
          );
        })
      ) : (
        // #2244: not while something the owner wrote is held at the top; Spec 2269: nor while a request is open; Spec 2294: nor while a terminal is stuck;
        // Issue #2437: nor while the file holds items it does not show.
        !doc.problems.includes('open-missing') && !doc.problems.includes('items-outside-open') && ruling.held.length === 0 && open.length === 0 && stuck.length === 0
          && <div className="decisions-empty">Nothing needs your attention.</div>
      )}
      <RequestGroup kind="responding" heading="Responding" open={open.filter(isResponding)} {...requestGroup} />
      <OnIceGroup entries={onIce} ruling={ruling} handlers={handlers} workspace={workspaceName ?? requests?.workspaceName} />
      <Tracking tracked={requests?.tracked ?? []} followups={requests?.followups ?? []} {...requestGroup} />
      {/* Spec 2338: what has ended, read again whenever the document changes; never beside the Closed list. */}
      {history ? <History host={history} version={doc.version} /> : (
        <details className="decisions-ruled">
          <summary>Closed</summary>
          {doc.ruledMarkdown
            ? <DecisionsMarkdown source={doc.ruledMarkdown} />
            : <div className="decisions-ruled-empty">Nothing under <code>## Ruled</code> yet.</div>}
        </details>
      )}
    </>
  );
}

/**
 * Spec 1819: the Attention view (the Decisions view before Spec 2209) — the workspace's
 * pending-decisions file, read and ruled through the host. A host keeps it mounted while it is
 * hidden (the dashboard while its tab exists), so its state — the drafts with it — survives being
 * hidden.
 */
export function DecisionsView({ host, isActive, workspaceName, focusItem, onFocusItemConsumed }: DecisionsViewProps) {
  // Called through the host, so a class instance keeps its `this`.
  const { state, applyDocument, applyRequests } = useDecisions(() => host.read(), isActive);
  const doc = state.status === 'ready' ? state.document
    : state.status === 'error' ? state.lastDocument
      : null;

  // Issue #2431: rulings the store has found done, kept until the effect below, which runs after the store's.
  const doneToSay = useRef<RulingDone[]>([]);
  const onRulingDone = useCallback((done: readonly RulingDone[]) => { doneToSay.current.push(...done); }, []);
  const { ruling, handlers, onDiscard, heldDomId, heldSend } = useRulingState(
    doc,
    state.status === 'not-found' ? 'file-missing' : null,
    host,
    applyDocument,
    { requests: doc?.requests ?? null, onRequests: applyRequests },
    { onRulingDone },
  );

  // Spec 2269: the request form goes to this workspace's main whatever it names as its target.
  const sendRequest = useCallback<SendRequest>(async (_target, body) => {
    if (!host.sendRequest) throw new Error('this page sends no requests');
    const result = await host.sendRequest(body);
    if (result.kind === 'requests') applyRequests(result.requests);
    return result;
  }, [host, applyRequests]);
  const requestForm = useRequestForm(sendRequest);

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

  // Through the host, as every member is called, so a class instance keeps its `this`.
  const openSession = useCallback((terminal: StuckTerminal) => host.openSession?.(terminal), [host]);

  // Issue #2431: after a ruling, one polite line, and the focus on the next card that takes a word. The
  // cards' order as shown (by kind, then the file's order), each id once: its first card carries its anchor.
  const contentRef = useRef<HTMLDivElement>(null);
  const [doneSaid, setDoneSaid] = useState<{ text: string; count: number } | null>(null);
  const order = useMemo(
    // Spec 2496: not the items on ice, which are out of the groups.
    () => (doc ? [...new Set(groupByKind(doc.items.filter(item => !isOnIce(item)), item => item).flatMap(group => group.items.map(item => item.id)))] : []),
    [doc],
  );
  // The order as the last commit showed it: the order from before the ruling, whenever it is told.
  const orderBefore = useRef<readonly string[]>([]);
  useEffect(() => {
    const done = doneToSay.current;
    if (done.length > 0 && doc) {
      doneToSay.current = [];
      setDoneSaid(prev => ({ text: doneLine(done, waitingCount(doc)), count: (prev?.count ?? 0) + 1 }));
      const takesWord = (id: string) => doc.items.some(item => item.id === id && item.writable);
      // Only one card can have held the focus, so at most one ruling's move is taken: the last that may.
      let target: HTMLElement | null | undefined;
      for (const entry of done) {
        const card = document.getElementById(decisionCardDomId(entry.id));
        if (!focusIsFree(card, contentRef.current)) continue;
        const next = nextFocusKey(orderBefore.current, entry.id, takesWord);
        // With no next card, the done card where it still stands.
        target = (next === null ? null : document.getElementById(decisionCardDomId(next))) ?? card;
      }
      if (target) target.focus();
      // With neither, the list, which is not scrolled to.
      else if (target === null) contentRef.current?.focus({ preventScroll: true });
    }
    orderBefore.current = order;
  });

  const counts = doc && attentionCounts({ waiting: waitingCount(doc), stuck: doc.stuck?.length, responding: respondingCount(doc) });

  return (
    <DecisionsHostProvider host={host}>
      <div className="decisions-view">
        <div className="decisions-content" ref={contentRef} tabIndex={-1}>
          <div className="decisions-header">
            <h2 className="decisions-title">Attention</h2>
            {counts && <span className="decisions-count">{counts}</span>}
          </div>
          {/* Issue #2431: there before any ruling, so the line is said when it comes; each line a new node, so the same words are said again. */}
          <p className="decisions-done" role="status">{doneSaid && <span key={doneSaid.count}>{doneSaid.text}</span>}</p>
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
          {doc && (
            <DecisionsBody
              doc={doc}
              workspaceName={workspaceName}
              ruling={ruling}
              handlers={handlers}
              form={host.sendRequest ? requestForm : null}
              onOpenSession={host.openSession ? openSession : undefined}
              history={offersHistory(host) ? host : null}
            />
          )}
        </div>
      </div>
    </DecisionsHostProvider>
  );
}
