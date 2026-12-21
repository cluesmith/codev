/**
 * The host adapters (Spec 1963): everything the Work and Decisions views read or do outside
 * themselves goes through these, so the same components run in the browser dashboard (whose host
 * fetches Tower's routes) and in a VS Code webview (whose host relays to the extension, which holds
 * the Tower connection). The package itself never fetches, and imports nothing host-specific.
 *
 * An optional action is optional on purpose: a control renders only when its host provides the
 * action, so a host never shows a button that does nothing.
 *
 * Members are always called through the host (`host.read()`), so a class instance keeps its
 * `this`. Pass the Decisions view the same host object on every render: it keys effects on the
 * host, so a new one reloads its images. The Work view keys nothing on its host, which carries the
 * overview and so is a new object whenever that changes.
 *
 * Links. A link whose opening the host owns (`openExternal`) is handled entirely by the view: the
 * click's default is prevented and the event stops inside the view (at the markdown that holds the
 * link, so the rule holds for a card shown outside the Decisions view too), so nothing outside it (the page,
 * or a webview's own link handling) also opens the link. Of the external opens a view can make,
 * the host decides which it allows; a webview host must allow only http(s).
 */

import type {
  DecisionHistoryCard,
  DecisionHistoryTopic,
  DecisionRequests,
  DecisionsAskRequest,
  DecisionsDocument,
  DecisionsHistoryResponse as TowerHistoryResponse,
  DecisionsHistoryTopicResponse as TowerHistoryTopicResponse,
  DecisionsIceBody,
  DecisionsReadResponse as TowerReadResponse,
  DecisionsRefusalCode,
  DecisionsRequestBody,
  DecisionsRequestTrackBody,
  DecisionsRequestsResponse as TowerRequestsResponse,
  DecisionsRuleRequest,
  DecisionsRuleResponse as TowerRuleResponse,
  DecisionsUniceBody,
  OverviewBuilder,
  OverviewData,
  StuckTerminal,
} from '@cluesmith/codev-types';

/**
 * #2155: the version of Tower's decisions routes these views are written for: a host compares a
 * Tower's `decisionsApi` with it before showing them. Equal to codev-types' `DECISIONS_API` (a test
 * holds them together); a literal here because the views import codev-types as types only.
 */
export const DECISIONS_API = 1;

/**
 * Spec 2338: the most topics one History answer holds, and the longest search it takes (UTF-16 code
 * units, as a text box counts them). Equal to codev-types' `DECISIONS_HISTORY_LIMIT` and
 * `DECISIONS_HISTORY_QUERY_MAX` (a test holds them together), as `DECISIONS_API` is.
 */
export const DECISIONS_HISTORY_LIMIT = 50;
export const DECISIONS_HISTORY_QUERY_MAX = 200;

/**
 * #2155: the shapes of the decisions routes a host calls, so a page that implements this host
 * outside this repository types its requests and responses from the views' own declarations.
 */
export type {
  DecisionHistoryCard,
  DecisionHistoryTopic,
  DecisionItem,
  DecisionRequest,
  DecisionRequests,
  DecisionsAskRequest,
  DecisionsDocument,
  DecisionsIceBody,
  DecisionsRefusalCode,
  DecisionsRequestBody,
  DecisionsRequestDoneBody,
  DecisionsRequestTrackBody,
  DecisionsRuleRequest,
  DecisionsUniceBody,
  ItemOnIce,
  StuckTerminal,
} from '@cluesmith/codev-types';

/**
 * #2155: a refusal code as a host receives it. The set is open: a newer Tower may answer a code this
 * version does not list, so a host's `switch` on it needs a `default` and cannot be exhaustive.
 * Naming the known codes keeps them offered for completion. Tower's own `DecisionsRefusalCode`
 * stays closed.
 */
type OpenRefusalCode = DecisionsRefusalCode | (string & {});

/** #2155: `GET …/api/decisions` as a host receives it: Tower's shape, with the refusal's `code` open. */
export type DecisionsReadResponse =
  | Extract<TowerReadResponse, { ok: true }>
  | { ok: false; code: OpenRefusalCode; message: string };

/**
 * #2155: `POST …/api/decisions/rule` as a host receives it: Tower's shape, with the refusal's `code`
 * open. `POST …/api/decisions/ask` (Spec 2209) answers the same.
 */
export type DecisionsRuleResponse =
  | Extract<TowerRuleResponse, { ok: true }>
  | { ok: false; code: OpenRefusalCode; message: string };

/**
 * Spec 2269: `GET` and `POST …/api/decisions/requests`, `POST …/requests/done` and (Spec 2299)
 * `POST …/requests/track` as a host receives them: Tower's shape, with the refusal's `code` open.
 */
export type DecisionsRequestsResponse =
  | Extract<TowerRequestsResponse, { ok: true }>
  | { ok: false; code: OpenRefusalCode; message: string };

/** Spec 2338: `GET …/api/decisions/history` and `…?q=` as a host receives them: Tower's shape, with the refusal's `code` open. */
export type DecisionsHistoryResponse =
  | Extract<TowerHistoryResponse, { ok: true }>
  | { ok: false; code: OpenRefusalCode; message: string };

/** Spec 2338: `GET …/api/decisions/history?topic=` as a host receives it: Tower's shape, with the refusal's `code` open. */
export type DecisionsHistoryTopicResponse =
  | Extract<TowerHistoryTopicResponse, { ok: true }>
  | { ok: false; code: OpenRefusalCode; message: string };

/**
 * Spec 1819: the outcome of reading the workspace's decisions file. Never thrown —
 * a refusal or a transport failure is something the Decisions view shows.
 */
export type DecisionsFetchResult =
  | { kind: 'document'; document: DecisionsDocument }
  | { kind: 'not-found'; message: string }
  | { kind: 'error'; message: string };

/**
 * Spec 1819: the outcome of submitting a ruling or (Spec 2209) a question. Never thrown — the card
 * shows a refusal or a transport failure and keeps the owner's draft. A refusal's `code` is open (#2155),
 * so a host passes on whatever code its Tower answered; the card shows the `message`.
 */
export type DecisionRulingResult =
  | { kind: 'document'; document: DecisionsDocument }
  | { kind: 'refused'; code: OpenRefusalCode; message: string }
  | { kind: 'error'; message: string };

/**
 * Issue #2431: the outcome of writing the owner's ruling (`rule()` only). Besides the three kinds above,
 * a host may answer `not-known`: the request may have been sent, and no answer that can be read came
 * back (no answer at all, a timeout, a body that is neither the document nor a refusal). The card then
 * says it is not known whether the ruling was sent, shows `message` under that (the host's own words;
 * nothing for an empty one) and offers Read again, so the owner never sends it twice by guessing.
 *
 * `error` is only for a failure known to have sent nothing (not connected, a refused connection). Still
 * never thrown: a `rule()` that throws is read as `not-known`. A host that never answers `not-known`
 * (one typed `Promise<DecisionRulingResult>`) satisfies `DecisionsViewHost` unchanged.
 */
export type DecisionRuleResult =
  | DecisionRulingResult
  | { kind: 'not-known'; message: string };

/**
 * Spec 2269: the outcome of sending the owner's request or reply, or of ending or (Spec 2299) tracking a
 * request. Never thrown: the form or the card shows a refusal or a transport failure and keeps the
 * owner's words. Success carries the workspace's requests as Tower now has them, and the id of the
 * request recorded, ended or tracked.
 */
export type DecisionRequestResult =
  | { kind: 'requests'; id: string; requests: DecisionRequests }
  | { kind: 'refused'; code: OpenRefusalCode; message: string }
  | { kind: 'error'; message: string };

/**
 * Spec 2338: the outcome of reading the workspace's History: the latest topics, or those a search
 * matches, at most {@link DECISIONS_HISTORY_LIMIT}; `more` when there were more. Never thrown: the
 * History group shows a refusal or a transport failure above the list it last showed.
 */
export type DecisionHistoryResult =
  | { kind: 'topics'; topics: DecisionHistoryTopic[]; more: boolean }
  | { kind: 'refused'; code: OpenRefusalCode; message: string }
  | { kind: 'error'; message: string };

/** Spec 2338: the outcome of reading one History topic's card. Never thrown: the row shows the message in place of the card. */
export type DecisionHistoryTopicResult =
  | { kind: 'topic'; topic: DecisionHistoryCard }
  | { kind: 'refused'; code: OpenRefusalCode; message: string }
  | { kind: 'error'; message: string };

/** #1938: an image an item references, or why it was not loaded. Never thrown. */
export type DecisionImageResult =
  | { kind: 'image'; blob: Blob }
  | { kind: 'not-loaded'; message: string };

/** The overview as the host last read it. */
export interface OverviewState {
  /** The last overview read; null until the first one arrives. */
  data: OverviewData | null;
  /** Why the last read failed, or null. A failed read keeps `data` (the last good one). */
  error: string | null;
}

/** What the Work view shows and does. */
export interface WorkViewHost {
  /**
   * The overview to show, kept current by the host (the dashboard polls; VS Code pushes from the
   * extension's overview cache). Null while the host is still loading: the view shows its loading
   * state until it is not.
   */
  overview: OverviewState | null;
  /** A builder row's *Open*: show that builder's terminal. */
  openBuilder?(builder: OverviewBuilder): void;
  /** *+ Shell*: open a new shell. */
  newShell?(): void;
  /** *Refresh*: re-read the overview, bypassing Tower's overview cache. */
  refresh?(): void;
  /** A Backlog or Recently Closed *spec* / *plan* / *review* link: open that workspace file. */
  openArtifact?(path: string): void;
  /**
   * An issue or PR link (Needs Attention, Backlog, Recently Closed): open that URL. The link is
   * rendered either way. Without this it is a plain link the page opens itself, in a new tab,
   * as the dashboard does; a host whose page must not open links itself (a VS Code webview)
   * provides it.
   */
  openExternal?(url: string): void;
}

/** What the Decisions view reads and does. */
export interface DecisionsViewHost {
  /** Read the decisions document. */
  read(): Promise<DecisionsFetchResult>;
  /**
   * Write the owner's ruling; success carries the re-parsed document. Issue #2431: `not-known` when it may
   * have been sent and no readable answer came ({@link DecisionRuleResult}).
   */
  rule(request: DecisionsRuleRequest): Promise<DecisionRuleResult>;
  /**
   * Spec 2209: send the owner's question on an item to its architect; success carries the re-parsed
   * document, the question in it. Without it, items show no question box.
   */
  ask?(request: DecisionsAskRequest): Promise<DecisionRulingResult>;
  /**
   * Spec 2269: send the owner's new request to the workspace's `main` architect (no `id`), or the
   * owner's reply on request `id`. Without it, there is no request form and no reply box: the
   * requests the document carries still show, read-only. Not `request`, which a host class may
   * already have as a helper of its own (the VS Code webview's has).
   */
  sendRequest?(body: DecisionsRequestBody): Promise<DecisionRequestResult>;
  /** Spec 2269: end request `id` (its Done). Without it, a request shows no Done. */
  endRequest?(id: string): Promise<DecisionRequestResult>;
  /**
   * Spec 2299: track a request (its Track): set it aside, under Tracking, until an architect answers
   * it again. The view fills `answers` from the document it shows, so pass the body on as it is.
   * Without it, or from a Tower whose requests carry no `tracked`, a request shows no Track.
   */
  trackRequest?(body: DecisionsRequestTrackBody): Promise<DecisionRequestResult>;
  /**
   * Spec 2496: put open items on ice (`POST …/api/decisions/ice`), all or none; success carries the
   * document, the items marked `onIce`. With {@link uniceItems}, and from a Tower whose items carry `onIce`,
   * a card offers Put on ice, the list a Put on ice… control, and an item on ice Bring back; without
   * either, none of them.
   */
  iceItems?(body: DecisionsIceBody): Promise<DecisionRulingResult>;
  /** Spec 2496: bring items back from ice (`POST …/api/decisions/unice`); success carries the document. */
  uniceItems?(body: DecisionsUniceBody): Promise<DecisionRulingResult>;
  /**
   * Spec 2294: a stuck terminal's Open: show that agent's session, where a person can answer it. It gets
   * the whole record, for a page to find the session by its `tabId` or its `terminalId`. Called only for
   * a terminal with a running session. Without it, the stuck terminals show with no Open.
   */
  openSession?(terminal: StuckTerminal): void;
  /**
   * An image an item names by its workspace path (as written: relative to the decisions file, or
   * `/`-rooted at the workspace). The view aborts `signal` when the image leaves the screen, and
   * ignores a result that arrives after that.
   */
  image(path: string, signal: AbortSignal): Promise<DecisionImageResult>;
  /** Open an http(s) link from an item. Without it, links in items are inert. */
  openExternal?(url: string): void;
  /**
   * Show an image full size: an http(s) URL, or the URL of a workspace image the view loaded: a
   * `blob:` URL, or for an SVG a `data:` URL (#2084). Without it, clicking an image does nothing.
   */
  showImage?(image: { src: string; alt: string }): void;
  /**
   * Spec 2338: read the workspace's History: the latest topics with `q` empty (or only spaces), else
   * those matching it. With {@link historyTopic}, the view shows a History group in place of the Closed
   * list; a host that gives neither keeps the Closed list. Never both.
   */
  history?(q: string): Promise<DecisionHistoryResult>;
  /** Spec 2338: read one History topic's card, by the `key` an answer of {@link history} gave it. */
  historyTopic?(key: string): Promise<DecisionHistoryTopicResult>;
}
