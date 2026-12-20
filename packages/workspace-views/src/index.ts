/**
 * @cluesmith/codev-workspace-views (Spec 1963): the Work and Decisions views, shared by the browser
 * dashboard and the VS Code extension. Each host supplies a host adapter (`host.ts`) and maps the
 * `--codev-wv-*` theme tokens (`styles.css`).
 */

export type {
  DecisionHistoryResult,
  DecisionHistoryTopicResult,
  DecisionImageResult,
  DecisionRequestResult,
  DecisionRuleResult,
  DecisionRulingResult,
  DecisionsFetchResult,
  DecisionsViewHost,
  OverviewState,
  WorkViewHost,
} from './host.js';
export { WorkView } from './components/WorkView.js';
export type { FilePanelState, WorkViewSlots } from './components/WorkView.js';
export { DecisionsView } from './components/DecisionsView.js';
// Issue #2229: the launch tag's icon, for the dashboard's architect tabs and toolbar.
export { LaunchIcon } from './components/LaunchIcon.js';

// Spec 2045: the Decisions view's pieces, for a page that lists items from several workspaces (the
// Tower page's Machine list) and rules them exactly as the tab does.
export { DecisionCard, decisionCardDomId, decisionCardKeys } from './components/decisions/DecisionCard.js';
export type { DecisionCardProps } from './components/decisions/DecisionCard.js';
export { HeldDrafts } from './components/decisions/HeldDrafts.js';
export type { HeldDraftsProps } from './components/decisions/HeldDrafts.js';
export { DecisionsHostProvider } from './components/decisions/HostContext.js';
export { decisionsFileProblemText } from './components/decisions/fileProblems.js';
// Spec 2045: the Tower page's Machine view reads the open decisions at the Decisions tab's own cadence.
export { DECISIONS_POLL_MS } from './hooks/useDecisions.js';
export { useRulingState } from './components/decisions/rulingState.js';
// Issue #2431: what a list says and where its focus goes once a ruling is done, for the Machine list's own.
export { doneLine, focusIsFree, nextFocusKey } from './components/decisions/afterRuling.js';
// Spec 2209: an item's kind, as the card reads and names it.
export {
  kindOf as decisionKindOf,
  kindName as decisionKindName,
  recommends as decisionKindRecommends,
  groupByKind as groupDecisionsByKind,
  isWaiting as isDecisionWaiting,
  isOnIce as isDecisionOnIce,
} from './components/decisions/kinds.js';
// Spec 2496: putting items on ice, for the Tower page's On ice group and its Put on ice… dialog.
export {
  ICE_MANY_START,
  iceDay,
  iceManyChoices,
  iceManyRequest,
  iceWhen,
  offersIce,
  untilOfDay,
} from './components/decisions/ice.js';
export type { IceManyChoice, IceManyValue } from './components/decisions/ice.js';
export { IceManyControl, IceManyForm, OnIceGroup } from './components/decisions/OnIce.js';
export type { IceManyFormProps, OnIceEntry } from './components/decisions/OnIce.js';
export type { KindGroup as DecisionKindGroup } from './components/decisions/kinds.js';
export { architectOfItemId as architectOfDecisionId } from './components/decisions/itemId.js';
// Issue #2268: a question with its architect, as the Machine list's closed row shows it too.
export { isPendingQuestion, PendingWord, pendingWord } from './components/decisions/Thread.js';
// Spec 2269: the request form and a request's card, for the Tower page's landing list.
export { RequestForm } from './components/decisions/RequestForm.js';
export type { RequestFormProps } from './components/decisions/RequestForm.js';
export { FollowupDetails, RequestCard } from './components/decisions/RequestCard.js';
export type { RequestCardProps } from './components/decisions/RequestCard.js';
export { useRequestForm } from './components/decisions/useRequestForm.js';
export { isResponding, requestTitle, respondingLabel, waitsOnOwner } from './components/decisions/requests.js';
// Issue #2295: what waits on the owner and what an architect is still answering, in the view's words.
// Spec 2294 adds the stuck terminals, a count of their own.
export { attentionCounts, attentionCountsShort, respondingText, stuckText } from './components/decisions/counts.js';
export type { AttentionCounts } from './components/decisions/counts.js';
// Spec 2294: a stuck terminal's card, for the Tower page's landing list.
export { StuckCard } from './components/decisions/StuckCard.js';
export type { StuckCardProps, StuckCardSession } from './components/decisions/StuckCard.js';
export type { RequestFormState, SendRequest } from './components/decisions/useRequestForm.js';
export type {
  Draft,
  DocumentGone,
  DraftEdit,
  HeldDraft,
  HeldReason,
  HeldSend,
  IceHandlers,
  NotKnown,
  QuestionDraft,
  QuestionHandlers,
  ReplyDraft,
  RequestHandlers,
  RulingDocument,
  RulingDone,
  RulingHandlers,
  RulingOptions,
  RulingRequests,
  RulingState,
  RulingStore,
  SentWithRuling,
} from './components/decisions/rulingState.js';
