import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { DecisionItem, DecisionRequest, DecisionRequests, DecisionsDocument } from '@cluesmith/codev-types';
import type { DecisionRequestResult, DecisionRuleResult, DecisionRulingResult, DecisionsViewHost } from '../../host.js';
import { kindOf } from './kinds.js';
import { answersHeld, requestTitle } from './requests.js';

/**
 * What the drafts are reconciled against: the file's open items. Only `items` is read, so the Tower
 * page's Machine list, whose read leaves out the `## Ruled` history, keeps drafts exactly as the tab does.
 */
export type RulingDocument = Pick<DecisionsDocument, 'items'>;

/** The owner's unsent ruling for one writable item, keyed by the item's id. */
export interface Draft {
  /** The item's question as of the last edit, to name the draft if it is ever held. */
  question: string;
  word?: string;
  comment: string;
  /** A chosen word the item stopped offering: cleared from `word`, named on the card until the owner chooses again. */
  droppedWord?: string;
  /** Why the server refused the last submit. */
  refusal?: string;
}

export type DraftEdit = Partial<Pick<Draft, 'word' | 'comment'>>;

/** Spec 2209: the owner's unsent question on one item, keyed by the item's id. */
export interface QuestionDraft {
  /** The item's heading as of the last edit, to name the question if it is ever held. */
  title: string;
  text: string;
  /**
   * The last press of Ask: the text sent and its request id. The same text goes again under the same
   * id, so a press whose reply was lost is not recorded twice.
   */
  sent?: { text: string; requestId: string };
  /** Why the last press was refused, or did not reach Tower. */
  refusal?: string;
}

/** Spec 2269: the owner's unsent reply on one of the requests, keyed by the request's id. */
export interface ReplyDraft {
  /** The request's title as of the last edit ({@link requestTitle}), to name the reply if it is ever held. */
  title: string;
  text: string;
  /** The last press of Send: the text sent and its press id, sent again with the same text. */
  sent?: { text: string; requestId: string };
  /** Why the last press was refused, or did not reach Tower. */
  refusal?: string;
}

/**
 * `no-recipient` is a question's only: its item is there, but nobody can be asked about it any more.
 * `request-ended` (Spec 2269) is a reply's only: its request was ended, here or elsewhere.
 */
export type HeldReason = 'file-missing' | 'workspace-stopped' | 'gone' | 'duplicate' | 'ruled' | 'not-writable' | 'no-recipient' | 'request-ended';

/**
 * Why there is no document to reconcile against, when it is known to be gone (every draft is then
 * held): the file is missing, or (Spec 2045, on a page listing several workspaces) the workspace is
 * no longer running, so its items left the list.
 */
export type DocumentGone = 'file-missing' | 'workspace-stopped';

/** A draft whose item stopped taking it: kept, read-only, until the owner discards it or (a question) sends it. */
export interface HeldDraft {
  key: number;
  /** Spec 2209: what was being written, a ruling or a question; Spec 2269: or a reply on a request. */
  kind: 'ruling' | 'question' | 'reply';
  /** The item's id, or the request's. */
  id: string;
  /** The item's heading, or the request's title. */
  question: string;
  /** What the tab would have written under the item, or sent to its architect. */
  text: string;
  reason: HeldReason;
  /** #2244: a question's last press, of Ask or of Send: it goes again under the same request id. */
  sent?: { text: string; requestId: string };
  /** #2244: why a question's last press did not go. */
  refusal?: string;
}

/**
 * #2244: the owner's questions that went to an item's architect just before the owner's word on it, said once
 * at the top until the item leaves `## Open`: on the Tower page's list the ruled item's card is gone.
 */
export interface SentWithRuling {
  key: number;
  id: string;
  /** The architect they went to. */
  to: string;
  count: number;
}

export interface RulingState {
  drafts: ReadonlyMap<string, Draft>;
  held: readonly HeldDraft[];
  /** Items whose submit is in flight; their drafts wait for the reply before being reconciled. */
  submitting: ReadonlySet<string>;
  /** Spec 2209: the questions being typed. */
  questions: ReadonlyMap<string, QuestionDraft>;
  /** Items whose question is in flight; likewise. */
  asking: ReadonlySet<string>;
  /** #2244: held questions being sent, by key. */
  sendingHeld: ReadonlySet<number>;
  sentWithRuling: readonly SentWithRuling[];
  /** Spec 2269: the replies being typed on requests, by request id. */
  replies: ReadonlyMap<string, ReplyDraft>;
  /** Spec 2269: requests whose reply is in flight; their drafts wait for the answer before being reconciled. */
  replying: ReadonlySet<string>;
  /** Spec 2269: requests whose Done is in flight. */
  ending: ReadonlySet<string>;
  /** Spec 2299: requests whose Track is in flight. */
  tracking: ReadonlySet<string>;
  /** Spec 2269: why the last Done or (Spec 2299) Track on a request did not go, by request id. */
  endRefusals: ReadonlyMap<string, string>;
  nextHeldKey: number;
}

/** Spec 2209: what a card does with the owner's question. */
export interface QuestionHandlers {
  onEdit: (item: DecisionItem, text: string) => void;
  onAsk: (item: DecisionItem, draft: QuestionDraft) => void;
}

/** Spec 2269: what a request's card does with the owner's input. */
export interface RequestHandlers {
  /** The reply box's; absent when the host sends no requests (`sendRequest`), and the card then shows no box. */
  reply?: {
    onEdit: (request: DecisionRequest, text: string) => void;
    onReply: (request: DecisionRequest, draft: ReplyDraft) => void;
  };
  /** Done; absent when the host ends no requests (`endRequest`), and the card then shows none. */
  onDone?: (request: DecisionRequest) => void;
  /**
   * Spec 2299: Track; absent when the host tracks no requests (`trackRequest`) or the Tower's requests
   * carry no `tracked` (it is older than Track), and the card then shows none.
   */
  onTrack?: (request: DecisionRequest) => void;
}

/** What a card does with the owner's input. */
export interface RulingHandlers {
  onEdit: (item: DecisionItem, edit: DraftEdit) => void;
  onSubmit: (item: DecisionItem, draft: Draft) => void;
  /** Spec 2209: the question box's; absent when the host takes no questions, and the card then shows no box. */
  question?: QuestionHandlers;
  /**
   * Spec 2269: a request card's; present only when the store was given the requests (its fifth
   * argument) and the host sends, ends or tracks requests.
   */
  request?: RequestHandlers;
  /** The card's "Show it": scroll to that held draft. */
  onShowHeld: (key: number) => void;
}

/** The empty draft store: nothing typed, held or in flight. Spec 2338: what a History card is drawn with. */
export const NO_RULINGS: RulingState = {
  drafts: new Map(), held: [], submitting: new Set(), questions: new Map(), asking: new Set(), sendingHeld: new Set(), sentWithRuling: [],
  replies: new Map(), replying: new Set(), ending: new Set(), tracking: new Set(), endRefusals: new Map(), nextHeldKey: 0,
};

/** Does nothing: a card given {@link NO_ACTIONS} never calls it. */
function noAction(): void {}

/**
 * Spec 2338 (D8): no action at all, for a card that is only shown (a History card). With no `question`
 * and no `request`, a card offers no question box, reply box, Track or Done; the three required
 * callbacks do nothing and are never reached, since such a card's item is not writable and, with
 * {@link NO_RULINGS}, nothing of it is held.
 */
export const NO_ACTIONS: RulingHandlers = { onEdit: noAction, onSubmit: noAction, onShowHeld: noAction };

/** What a submit writes under the item, and what a held draft shows: the word, a blank line, the comment. */
export function draftText(draft: Draft): string {
  return [draft.word, draft.comment.trim()].filter(Boolean).join('\n\n');
}

/**
 * The draft an item's first edit starts from. On a task or information item that offers one word
 * (information's `seen`), that word is already chosen, so one press of Submit gives it (architect,
 * 2026-12-11); Clear choice still takes it away. A decision's word is never chosen for the owner.
 */
export function freshDraft(item: Pick<DecisionItem, 'question' | 'kind' | 'options'>): Draft {
  const kind = kindOf(item);
  const only = item.options.length === 1 && (kind === 'task' || kind === 'information') ? item.options[0]!.word : undefined;
  return { question: item.question, comment: '', ...(only !== undefined && { word: only }) };
}

/** `ruling` with the draft for `id` replaced (or removed, for null) and its submit in flight or not. */
export function withDraft(ruling: RulingState, id: string, draft: Draft | null, submitting: boolean): RulingState {
  const drafts = new Map(ruling.drafts);
  if (draft) drafts.set(id, draft);
  else drafts.delete(id);
  const inFlight = new Set(ruling.submitting);
  if (submitting) inFlight.add(id);
  else inFlight.delete(id);
  return { ...ruling, drafts, submitting: inFlight };
}

/** `ruling` with the question typed on `id` replaced (or removed, for null) and its press in flight or not. */
function withQuestion(ruling: RulingState, id: string, draft: QuestionDraft | null, asking: boolean): RulingState {
  const questions = new Map(ruling.questions);
  if (draft) questions.set(id, draft);
  else questions.delete(id);
  const inFlight = new Set(ruling.asking);
  if (asking) inFlight.add(id);
  else inFlight.delete(id);
  return { ...ruling, questions, asking: inFlight };
}

/** `ruling` with the reply typed on request `id` replaced (or removed, for null) and its press in flight or not. */
function withReply(ruling: RulingState, id: string, draft: ReplyDraft | null, replying: boolean): RulingState {
  const replies = new Map(ruling.replies);
  if (draft) replies.set(id, draft);
  else replies.delete(id);
  const inFlight = new Set(ruling.replying);
  if (replying) inFlight.add(id);
  else inFlight.delete(id);
  return { ...ruling, replies, replying: inFlight };
}

/** `ruling` with request `id`'s Done (`ending`) or Track (`tracking`) in flight or not, and why the last press of either did not go (or nothing). */
function withPress(ruling: RulingState, press: 'ending' | 'tracking', id: string, pressing: boolean, refusal: string | undefined): RulingState {
  const inFlight = new Set(ruling[press]);
  if (pressing) inFlight.add(id);
  else inFlight.delete(id);
  const endRefusals = new Map(ruling.endRefusals);
  if (refusal === undefined) endRefusals.delete(id);
  else endRefusals.set(id, refusal);
  return { ...ruling, [press]: inFlight, endRefusals };
}

/**
 * An id for one press of Ask or (Spec 2269) Send. Not `crypto.randomUUID`: a page opened over plain
 * HTTP has none.
 */
export function newRequestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The one item `id` names, or why there is none. */
function itemOfId(doc: RulingDocument | null, id: string, gone: DocumentGone): DecisionItem | HeldReason {
  if (!doc) return gone;
  const matches = doc.items.filter(item => item.id === id);
  if (matches.length === 0) return 'gone';
  return matches.length > 1 ? 'duplicate' : matches[0];
}

/** The writable item a draft is for, or why the draft must be held instead. */
export function draftTarget(doc: RulingDocument | null, id: string, gone: DocumentGone = 'file-missing'): DecisionItem | HeldReason {
  const item = itemOfId(doc, id, gone);
  if (typeof item === 'string' || item.writable) return item;
  return item.currentRuling ? 'ruled' : 'not-writable';
}

/** Spec 2209: the item a question can be asked on, or why a typed one must be held instead. */
function questionTarget(doc: RulingDocument | null, id: string, gone: DocumentGone = 'file-missing'): DecisionItem | HeldReason {
  const item = itemOfId(doc, id, gone);
  if (typeof item === 'string') return item;
  if (item.currentRuling) return 'ruled';
  return typeof item.questionTo === 'string' ? item : 'no-recipient';
}

/**
 * Spec 2269: the request a reply typed on `id` goes to, open or (Spec 2299) set aside under Tracking,
 * or why the reply must be held: the request was ended, or its workspace stopped. Null while that cannot be told: nothing is read yet, or
 * the Tower sends no requests. A request needs no decisions file, so a missing file holds a reply only
 * where its requests went with the file (the tab's document); the landing page, which reads a
 * workspace's requests apart from its file, keeps it.
 */
function replyTarget(requests: DecisionRequests | null, id: string, gone: DocumentGone | null): DecisionRequest | HeldReason | null {
  if (gone === 'workspace-stopped' || (gone !== null && requests === null)) return gone;
  if (!requests) return null;
  return [...requests.open, ...(requests.tracked ?? [])].find(request => request.id === id) ?? 'request-ended';
}

/**
 * The drafts brought in line with what the tab shows. A draft whose item is no longer writable, or a
 * question whose item can no longer be asked about, is held (or dropped, when it holds no text); a
 * chosen word the item no longer offers is cleared and named. One in flight waits for the reply.
 * A line saying questions went with a ruling goes once its item has left `## Open`.
 * Spec 2269: likewise a reply whose request is no longer open (`requests`, when known), and the reason
 * a Done or a Track did not go is dropped with its request.
 * Returns `ruling` itself when nothing changes, so calling it on its own result changes nothing.
 */
export function reconcile(
  ruling: RulingState,
  doc: RulingDocument | null,
  gone: DocumentGone | null,
  requests: DecisionRequests | null = null,
): RulingState {
  const itemsKnown = doc !== null || gone !== null;
  const requestsKnown = requests !== null || gone !== null;
  if (!itemsKnown && !requestsKnown) return ruling;
  let drafts: Map<string, Draft> | null = null;
  let questions: Map<string, QuestionDraft> | null = null;
  let replies: Map<string, ReplyDraft> | null = null;
  let endRefusals: Map<string, string> | null = null;
  const held = [...ruling.held];
  let nextHeldKey = ruling.nextHeldKey;
  for (const [id, draft] of itemsKnown ? ruling.drafts : []) {
    if (ruling.submitting.has(id)) continue;
    const target = draftTarget(doc, id, gone ?? undefined);
    if (typeof target === 'string') {
      drafts ??= new Map(ruling.drafts);
      drafts.delete(id);
      const text = draftText(draft);
      if (text) held.push({ key: nextHeldKey++, kind: 'ruling', id, question: draft.question, text, reason: target });
      continue;
    }
    const { word, ...rest } = draft;
    if (word !== undefined && !target.options.some(option => option.word === word)) {
      drafts ??= new Map(ruling.drafts);
      drafts.set(id, { ...rest, droppedWord: word });
    }
  }
  for (const [id, draft] of itemsKnown ? ruling.questions : []) {
    if (ruling.asking.has(id)) continue;
    const target = questionTarget(doc, id, gone ?? undefined);
    if (typeof target !== 'string') continue;
    questions ??= new Map(ruling.questions);
    questions.delete(id);
    const text = draft.text.trim();
    if (!text) continue;
    held.push({
      key: nextHeldKey++, kind: 'question', id, question: draft.title, text, reason: target,
      ...(draft.sent?.text === text && { sent: draft.sent }),
      ...(draft.refusal !== undefined && { refusal: draft.refusal }),
    });
  }
  for (const [id, draft] of requestsKnown ? ruling.replies : []) {
    if (ruling.replying.has(id)) continue;
    const target = replyTarget(requests, id, gone);
    if (typeof target !== 'string') continue;
    replies ??= new Map(ruling.replies);
    replies.delete(id);
    const text = draft.text.trim();
    if (!text) continue;
    // A held reply carries no `sent`: its request is ended or unreadable, so it is never sent again
    // (sendHeld sends only a held question); the owner copies or discards it.
    held.push({
      key: nextHeldKey++, kind: 'reply', id, question: draft.title, text, reason: target,
      ...(draft.refusal !== undefined && { refusal: draft.refusal }),
    });
  }
  for (const id of requestsKnown ? ruling.endRefusals.keys() : []) {
    if (ruling.ending.has(id) || ruling.tracking.has(id) || typeof replyTarget(requests, id, gone) !== 'string') continue;
    endRefusals ??= new Map(ruling.endRefusals);
    endRefusals.delete(id);
  }
  const sentWithRuling = itemsKnown
    ? ruling.sentWithRuling.filter(note => typeof itemOfId(doc, note.id, gone ?? 'file-missing') !== 'string')
    : ruling.sentWithRuling;
  const notesGone = sentWithRuling.length !== ruling.sentWithRuling.length;
  if (!drafts && !questions && !replies && !endRefusals && !notesGone) return ruling;
  return {
    ...ruling,
    drafts: drafts ?? ruling.drafts,
    questions: questions ?? ruling.questions,
    replies: replies ?? ruling.replies,
    endRefusals: endRefusals ?? ruling.endRefusals,
    held,
    sentWithRuling: notesGone ? sentWithRuling : ruling.sentWithRuling,
    nextHeldKey,
  };
}

/** `ruling` with the held question `key` updated, if it is still held (it may have been discarded meanwhile), and its send in flight or not. */
function withHeldSend(ruling: RulingState, key: number, update: Pick<HeldDraft, 'sent' | 'refusal'>, sending: boolean): RulingState {
  const sendingHeld = new Set(ruling.sendingHeld);
  if (sending) sendingHeld.add(key);
  else sendingHeld.delete(key);
  return { ...ruling, held: ruling.held.map(draft => (draft.key === key ? { ...draft, ...update } : draft)), sendingHeld };
}

/** #2244: what `HeldDrafts` offers for a held question: Send, while its item can be asked. */
export interface HeldSend {
  /** Held questions whose item can be asked now: judged against the latest document, whatever they were held for. */
  sendable: ReadonlySet<number>;
  sending: ReadonlySet<number>;
  onSend: (key: number) => void;
}

export interface RulingStore {
  /** The drafts, reconciled with the latest document. */
  ruling: RulingState;
  /** For each `DecisionCard` of this document. */
  handlers: RulingHandlers;
  /** For `HeldDrafts`: drop a held draft. */
  onDiscard: (key: number) => void;
  /** For `HeldDrafts`: the DOM id of a held draft, which the card's "Show it" scrolls to. */
  heldDomId: (key: number) => string;
  /** #2244: for `HeldDrafts`: Send on a held question; absent when the host takes no questions. */
  heldSend?: HeldSend;
}

/**
 * Spec 2269: the requests a store keeps reply drafts for, and where the requests an action returns go.
 * `requests` is the workspace's open requests as last read: null while none are read, or when the
 * Tower sends none, which keeps every reply draft.
 */
export interface RulingRequests {
  requests: DecisionRequests | null;
  onRequests: (requests: DecisionRequests) => void;
}

/**
 * Spec 2045: one document's draft store, as the Decisions tab keeps it, for any page that shows its
 * cards. `doc` is the latest document read (null while there is none); `gone` says why there is none
 * when it is known to be gone (the file is missing; the workspace stopped), which holds every draft;
 * null while there is simply nothing read yet, which keeps them. A ruling is written through `host.rule`,
 * and a question sent through `host.ask`; the document either returns is handed to `onDocument` before
 * the draft is cleared, so the card it came from re-renders from that document.
 *
 * Spec 2269: given `requests`, it keeps the owner's replies on the workspace's requests too, sent
 * through `host.sendRequest`, and ends a request through `host.endRequest` or tracks it through
 * `host.trackRequest` (Spec 2299); the requests each returns are handed to `requests.onRequests` before the draft is cleared. A reply whose request leaves is
 * held with the other drafts. Without it (every caller before Spec 2269) nothing of requests is kept.
 *
 * One store per document: two workspaces' items may share an id.
 */
export function useRulingState(
  doc: RulingDocument | null,
  gone: DocumentGone | null,
  host: Pick<DecisionsViewHost, 'rule' | 'ask' | 'sendRequest' | 'endRequest' | 'trackRequest'>,
  onDocument: (doc: DecisionsDocument) => void,
  requests?: RulingRequests,
): RulingStore {
  const [stored, setRuling] = useState<RulingState>(NO_RULINGS);
  const openRequests = requests?.requests ?? null;
  const onRequests = requests?.onRequests;
  // Adjusting state during render (React's pattern for state derived from new input): the
  // re-render happens before anything is committed, so no frame shows a stale draft.
  const ruling = reconcile(stored, doc, gone, openRequests);
  if (ruling !== stored) setRuling(ruling);
  // #2244: what a submit sends first is read when it is pressed, not when its callback was made.
  const latest = useRef(ruling);
  latest.current = ruling;
  // #2244: each question send in flight, by item id (from its box) or held key, so a ruling can wait for it.
  const askFlights = useRef(new Map<string, { text: string; flight: Promise<boolean> }>());
  const heldFlights = useRef(new Map<number, Promise<boolean>>());

  // Edits only reach a card that is not submitting: its controls are read-only while it is.
  const onEdit = useCallback((item: DecisionItem, edit: DraftEdit) => {
    setRuling(prev => {
      const draft: Draft = { ...(prev.drafts.get(item.id) ?? freshDraft(item)), ...edit, question: item.question };
      if ('word' in edit) delete draft.droppedWord;
      return withDraft(prev, item.id, draft, false);
    });
  }, []);

  const onQuestionEdit = useCallback((item: DecisionItem, text: string) => {
    setRuling(prev => withQuestion(prev, item.id, { ...prev.questions.get(item.id), title: item.question, text }, false));
  }, []);

  /** Send a question typed in an item's box; whether it went. */
  const onAsk = useCallback((item: DecisionItem, draft: QuestionDraft): Promise<boolean> => {
    const flight = (async (): Promise<boolean> => {
      const text = draft.text.trim();
      const sent = draft.sent?.text === text ? draft.sent : { text, requestId: newRequestId() };
      setRuling(prev => withQuestion(prev, item.id, { ...draft, sent, refusal: undefined }, true));
      let result: DecisionRulingResult;
      try {
        if (!host.ask) throw new Error('this page takes no questions');
        result = await host.ask({ id: item.id, question: text, requestId: sent.requestId });
      } catch (err) {
        result = { kind: 'error', message: `The question could not be sent: ${err instanceof Error ? err.message : String(err)}` };
      }
      if (result.kind === 'document') {
        onDocument(result.document);
        setRuling(prev => withQuestion(prev, item.id, null, false));
        return true;
      }
      setRuling(prev => withQuestion(prev, item.id, { ...draft, sent, refusal: result.message }, false));
      return false;
    })();
    askFlights.current.set(item.id, { text: draft.text.trim(), flight });
    // Cleared once settled, after it was recorded (a body that never awaits settles before the line above).
    const settled = () => { if (askFlights.current.get(item.id)?.flight === flight) askFlights.current.delete(item.id); };
    flight.then(settled, settled);
    return flight;
  }, [onDocument, host]);

  /** #2244: send a held question to its item's architect, against the item as it now stands; whether it went. */
  const sendHeld = useCallback((key: number): Promise<boolean> => {
    // A send already in flight is the one to wait for: never a second copy of the question.
    const inFlight = heldFlights.current.get(key);
    if (inFlight) return inFlight;
    const draft = latest.current.held.find(held => held.key === key);
    if (!draft || draft.kind !== 'question') return Promise.resolve(false);
    const flight = (async (): Promise<boolean> => {
      const sent = draft.sent?.text === draft.text ? draft.sent : { text: draft.text, requestId: newRequestId() };
      setRuling(prev => withHeldSend(prev, key, { sent, refusal: undefined }, true));
      let result: DecisionRulingResult;
      try {
        if (!host.ask) throw new Error('this page takes no questions');
        result = await host.ask({ id: draft.id, question: draft.text, requestId: sent.requestId });
      } catch (err) {
        result = { kind: 'error', message: `The question could not be sent: ${err instanceof Error ? err.message : String(err)}` };
      }
      if (result.kind === 'document') {
        onDocument(result.document);
        setRuling(prev => {
          const done = withHeldSend(prev, key, {}, false);
          return { ...done, held: done.held.filter(held => held.key !== key) };
        });
        return true;
      }
      setRuling(prev => withHeldSend(prev, key, { sent, refusal: result.message }, false));
      return false;
    })();
    heldFlights.current.set(key, flight);
    const settled = () => { if (heldFlights.current.get(key) === flight) heldFlights.current.delete(key); };
    flight.then(settled, settled);
    return flight;
  }, [onDocument, host]);

  /**
   * #2244: before the owner's word on an item, the owner's questions to its architect that have not gone go to
   * that architect, so they arrive before the word: one already on its way from the box is waited for, then
   * those held for it go, then the one in its box. One that does not go stays where it was. A text that has
   * just gone is not sent again: a held copy of it is dropped, and so is the box's. How many went.
   */
  /** Whether the owner has a question on `item` that has not gone: on its way, held, or in its box. */
  const hasUnsent = useCallback((item: DecisionItem): boolean => {
    if (!host.ask || typeof item.questionTo !== 'string') return false;
    const state = latest.current;
    return askFlights.current.has(item.id)
      || state.held.some(held => held.kind === 'question' && held.id === item.id)
      || (state.questions.get(item.id)?.text.trim() ?? '') !== '';
  }, [host]);

  const sendUnsent = useCallback(async (item: DecisionItem): Promise<number> => {
    if (!host.ask || typeof item.questionTo !== 'string') return 0;
    let went = 0;
    const wentTexts = new Set<string>();
    const asking = askFlights.current.get(item.id);
    if (asking && await asking.flight) {
      went += 1;
      wentTexts.add(asking.text);
    }
    for (const held of latest.current.held) {
      if (held.kind !== 'question' || held.id !== item.id) continue;
      if (wentTexts.has(held.text.trim())) {
        setRuling(prev => ({ ...prev, held: prev.held.filter(draft => draft.key !== held.key) }));
      } else if (await sendHeld(held.key)) {
        went += 1;
        wentTexts.add(held.text.trim());
      }
    }
    // The box's question was the one on its way: it went, or it stays in the box with why.
    if (asking) return went;
    const typed = latest.current.questions.get(item.id);
    const text = typed?.text.trim() ?? '';
    if (!typed || text === '') return went;
    if (wentTexts.has(text)) {
      setRuling(prev => withQuestion(prev, item.id, null, false));
      return went;
    }
    return went + (await onAsk(item, typed) ? 1 : 0);
  }, [host, sendHeld, onAsk]);

  const onSubmit = useCallback(async (item: DecisionItem, draft: Draft) => {
    setRuling(prev => withDraft(prev, item.id, { ...draft, refusal: undefined }, true));
    // With nothing unsent the word is requested in the same press, as it always was; only a question waits.
    const went = hasUnsent(item) ? await sendUnsent(item) : 0;
    // Issue #2431: a `not-known` is shown, until the card has a state of its own for it, as an error is.
    let result: DecisionRuleResult;
    try {
      result = await host.rule({
        id: item.id,
        fingerprint: item.fingerprint,
        word: draft.word,
        comment: draft.comment.trim() || undefined,
      });
    } catch (err) {
      // It is written never to throw; if it does, say so on the card rather than leave it locked.
      result = { kind: 'error', message: `The ruling could not be sent: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (result.kind === 'document') {
      onDocument(result.document);
      setRuling(prev => {
        const done = withDraft(prev, item.id, null, false);
        if (went === 0 || typeof item.questionTo !== 'string') return done;
        const note: SentWithRuling = { key: done.nextHeldKey, id: item.id, to: item.questionTo, count: went };
        // One line at a time: a later ruling's replaces it, so the lines never pile up.
        return { ...done, sentWithRuling: [note], nextHeldKey: done.nextHeldKey + 1 };
      });
    } else {
      setRuling(prev => withDraft(prev, item.id, { ...draft, refusal: result.message }, false));
    }
  }, [onDocument, host, hasUnsent, sendUnsent]);

  const onReplyEdit = useCallback((request: DecisionRequest, text: string) => {
    setRuling(prev => withReply(prev, request.id, { ...prev.replies.get(request.id), title: requestTitle(request), text }, false));
  }, []);

  /** Spec 2269: send the owner's reply on a request to its architect. */
  const onReply = useCallback(async (request: DecisionRequest, draft: ReplyDraft) => {
    const text = draft.text.trim();
    const sent = draft.sent?.text === text ? draft.sent : { text, requestId: newRequestId() };
    setRuling(prev => withReply(prev, request.id, { ...draft, sent, refusal: undefined }, true));
    let result: DecisionRequestResult;
    try {
      if (!host.sendRequest) throw new Error('this page sends no requests');
      result = await host.sendRequest({ id: request.id, text, requestId: sent.requestId });
    } catch (err) {
      result = { kind: 'error', message: `The reply could not be sent: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (result.kind === 'requests') {
      onRequests?.(result.requests);
      setRuling(prev => withReply(prev, request.id, null, false));
      return;
    }
    setRuling(prev => withReply(prev, request.id, { ...draft, sent, refusal: result.message }, false));
  }, [host, onRequests]);

  /** One press of a request's Done or Track: `send` it, and take the requests it returns or say why it did not go. */
  const pressOn = useCallback(async (
    press: 'ending' | 'tracking', id: string, done: string, send: () => Promise<DecisionRequestResult>,
  ): Promise<void> => {
    setRuling(prev => withPress(prev, press, id, true, undefined));
    let result: DecisionRequestResult;
    try {
      result = await send();
    } catch (err) {
      result = { kind: 'error', message: `The request could not be ${done}: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (result.kind === 'requests') onRequests?.(result.requests);
    const refusal = result.kind === 'requests' ? undefined : result.message;
    setRuling(prev => withPress(prev, press, id, false, refusal));
  }, [onRequests]);

  /** Spec 2269: end a request (its Done). A reply still typed on it is then held, as for one ended elsewhere. */
  const onDone = useCallback((request: DecisionRequest) => pressOn('ending', request.id, 'ended', async () => {
    if (!host.endRequest) throw new Error('this page ends no requests');
    return host.endRequest(request.id);
  }), [host, pressOn]);

  /** Spec 2299: track a request (its Track), covering the answers shown. A reply typed on it stays, in whichever list the request then is. */
  const onTrack = useCallback((request: DecisionRequest) => pressOn('tracking', request.id, 'tracked', async () => {
    if (!host.trackRequest) throw new Error('this page tracks no requests');
    return host.trackRequest({ id: request.id, answers: answersHeld(request) });
  }), [host, pressOn]);

  const onDiscard = useCallback((key: number) => {
    setRuling(prev => ({ ...prev, held: prev.held.filter(draft => draft.key !== key) }));
  }, []);

  // A held draft sits at the top of the list, likely scrolled away from the card it came from.
  const heldIdPrefix = useId();
  const heldDomId = useCallback((key: number) => `${heldIdPrefix}held-${key}`, [heldIdPrefix]);
  const onShowHeld = useCallback((key: number) => {
    document.getElementById(heldDomId(key))?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [heldDomId]);

  const takesQuestions = host.ask !== undefined;
  const sendsRequests = requests !== undefined && host.sendRequest !== undefined;
  const endsRequests = requests !== undefined && host.endRequest !== undefined;
  // Spec 2299: a Tower that sends no `tracked` has no Track, whatever the host can send.
  const tracksRequests = openRequests?.tracked !== undefined && host.trackRequest !== undefined;
  const handlers = useMemo<RulingHandlers>(() => ({
    onEdit,
    onSubmit,
    ...(takesQuestions && { question: { onEdit: onQuestionEdit, onAsk } }),
    ...((sendsRequests || endsRequests || tracksRequests) && {
      request: {
        ...(sendsRequests && { reply: { onEdit: onReplyEdit, onReply } }),
        ...(endsRequests && { onDone }),
        ...(tracksRequests && { onTrack }),
      },
    }),
    onShowHeld,
  }), [onEdit, onSubmit, takesQuestions, onQuestionEdit, onAsk, sendsRequests, endsRequests, tracksRequests, onReplyEdit, onReply, onDone, onTrack, onShowHeld]);

  const onSend = useCallback((key: number) => { void sendHeld(key); }, [sendHeld]);
  const sendable = useMemo(() => new Set(ruling.held
    .filter(draft => draft.kind === 'question' && typeof questionTarget(doc, draft.id, gone ?? undefined) !== 'string')
    .map(draft => draft.key)), [ruling.held, doc, gone]);
  const heldSend = useMemo<HeldSend | undefined>(
    () => (takesQuestions ? { sendable, sending: ruling.sendingHeld, onSend } : undefined),
    [takesQuestions, sendable, ruling.sendingHeld, onSend],
  );
  return { ruling, handlers, onDiscard, heldDomId, ...(heldSend && { heldSend }) };
}
