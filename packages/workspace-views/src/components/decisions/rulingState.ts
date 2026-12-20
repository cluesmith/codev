import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DecisionFollowup, DecisionItem, DecisionRequest, DecisionRequests, DecisionsDocument } from '@cluesmith/codev-types';
import type { DecisionRequestResult, DecisionRuleResult, DecisionRulingResult, DecisionsFetchResult, DecisionsViewHost } from '../../host.js';
import { answersHeld, requestTitle } from './requests.js';
import { isFollowupId } from './itemId.js';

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
  /** Why the server refused the last submit, or (Issue #2439) why the last `Ask its architect` did not go. */
  refusal?: string;
  /**
   * Issue #2439: the last press of `Ask its architect` on a card whose one box is its note and its
   * question: the text sent and its request id, so the same text goes again under the same id.
   */
  asked?: { text: string; requestId: string };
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
export type HeldReason = 'file-missing' | 'workspace-stopped' | 'gone' | 'duplicate' | 'ruled' | 'not-writable' | 'no-recipient' | 'request-ended' | 'followup-ended';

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

/**
 * Issue #2431: how long the card waits for `host.rule` to answer before it says it is not known whether
 * the ruling was sent. It covers `rule` alone, not the questions sent before it (#2244). Not a setting.
 */
export const RULING_ANSWER_MS = 30_000;

/**
 * Issue #2431: a ruling that was pressed and whose outcome is not known: no answer within
 * {@link RULING_ANSWER_MS}, a `not-known`, or a `rule()` that threw. The card's words and note stay
 * read-only until a read finishes it or a Read again the owner pressed makes it live again.
 */
export interface NotKnown {
  /** The draft as pressed, which a read judges the item against. The draft itself stays in `drafts`, unchanged. */
  sent: Draft;
  /** The host's words, or the thrown error's, shown under the card's sentence; empty when no answer came. */
  message: string;
  /** Read again's read is in flight. */
  reading: boolean;
  /** Why the last Read again returned no document. */
  readMessage?: string;
  /** The press it came from: an answer that comes after the deadline is taken only for this press. */
  flight: number;
}

/**
 * Issue #2431: a ruling found done: the item's document shows it written as sent. Kept in the store only
 * until its page is told ({@link RulingOptions.onRulingDone}).
 */
export interface RulingDone {
  /** Unique in its store, rising: from `nextHeldKey`. */
  key: number;
  /** The item's id. */
  id: string;
  /** The word sent; absent for a note alone. */
  word?: string;
}

export interface RulingState {
  drafts: ReadonlyMap<string, Draft>;
  held: readonly HeldDraft[];
  /** Items whose submit is in flight; their drafts wait for the reply before being reconciled. */
  submitting: ReadonlySet<string>;
  /** Issue #2431: items whose ruling's outcome is not known; a read finishes them ({@link notKnownOutcome}). */
  notKnown: ReadonlyMap<string, NotKnown>;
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
  /** Spec 2496: items whose Put on ice or Bring back is in flight; their cards' actions wait for the answer. */
  icing: ReadonlySet<string>;
  /**
   * Spec 2496: why an item's last Put on ice or Bring back did not go, by item id, with whether the item was on
   * ice when it was refused (true for Bring back). Dropped once the item is gone or is no longer in that state.
   */
  iceRefusals: ReadonlyMap<string, IceRefusal>;
  /** Issue #2431: rulings done and not yet told to the page, in the order they were done. */
  done: readonly RulingDone[];
  nextHeldKey: number;
}

/** Spec 2496: why a Put on ice or Bring back did not go, and whether the item was on ice when it was refused. */
export interface IceRefusal {
  text: string;
  onIce: boolean;
}

/** Spec 2209: what a card does with the owner's question. */
export interface QuestionHandlers {
  onEdit: (item: DecisionItem, text: string) => void;
  onAsk: (item: DecisionItem, draft: QuestionDraft) => void;
  /**
   * Issue #2439: `Ask its architect` on a card that takes a word, whose one box holds the note and the
   * question: sends the box's text (the draft's note) as a question. No word goes, and the word stays.
   */
  onAskNote: (item: DecisionItem) => void;
}

/** Spec 2269: what a request's card does with the owner's input. */
type ReplyTopic = DecisionRequest | DecisionFollowup;

export interface RequestHandlers {
  /** The reply box's; absent when the host sends no requests (`sendRequest`), and the card then shows no box. */
  reply?: {
    onEdit: (request: ReplyTopic, text: string) => void;
    onReply: (request: ReplyTopic, draft: ReplyDraft) => void;
  };
  /** Done; absent when the host ends no requests (`endRequest`), and the card then shows none. */
  onDone?: (request: ReplyTopic) => void;
  /**
   * Spec 2299: Track; absent when the host tracks no requests (`trackRequest`) or the Tower's requests
   * carry no `tracked` (it is older than Track), and the card then shows none.
   */
  onTrack?: (request: DecisionRequest) => void;
}

/** Spec 2496: putting items on ice and bringing them back. */
export interface IceHandlers {
  /** Put on ice, until `until` (an ISO-8601 instant) or, without it, until the owner says. */
  onIce: (item: DecisionItem, until?: string) => void;
  /** Bring back. */
  onUnice: (item: DecisionItem) => void;
  /**
   * Put several on ice in one request, all or none. Resolves to null when they went, else to why not; the
   * document is then read again, so the list shows what is now so.
   */
  onIceMany: (ids: readonly string[], until?: string) => Promise<string | null>;
}

/** What a card does with the owner's input. */
export interface RulingHandlers {
  onEdit: (item: DecisionItem, edit: DraftEdit) => void;
  onSubmit: (item: DecisionItem, draft: Draft) => void;
  /** Issue #2431: Read again, on a card whose ruling's outcome is not known: reads the document, never sends. */
  onReadAgain: (item: DecisionItem) => void;
  /** Spec 2209: the question box's; absent when the host takes no questions, and the card then shows no box. */
  question?: QuestionHandlers;
  /**
   * Spec 2269: a request card's; present only when the store was given the requests (its fifth
   * argument) and the host sends, ends or tracks requests.
   */
  request?: RequestHandlers;
  /** Spec 2496: absent when the host has no `iceItems` and `uniceItems`; a card then offers neither. */
  ice?: IceHandlers;
  /** The card's "Show it": scroll to that held draft. */
  onShowHeld: (key: number) => void;
}

/** The empty draft store: nothing typed, held or in flight. Spec 2338: what a History card is drawn with. */
export const NO_RULINGS: RulingState = {
  drafts: new Map(), held: [], submitting: new Set(), notKnown: new Map(), questions: new Map(), asking: new Set(), sendingHeld: new Set(), sentWithRuling: [],
  replies: new Map(), replying: new Set(), ending: new Set(), tracking: new Set(), endRefusals: new Map(),
  icing: new Set(), iceRefusals: new Map(), done: [], nextHeldKey: 0,
};

/** Does nothing: a card given {@link NO_ACTIONS} never calls it. */
function noAction(): void {}

/**
 * Spec 2338 (D8): no action at all, for a card that is only shown (a History card). With no `question`
 * and no `request`, a card offers no question box, reply box, Track or Done; the three required
 * callbacks do nothing and are never reached, since such a card's item is not writable and, with
 * {@link NO_RULINGS}, nothing of it is held.
 */
export const NO_ACTIONS: RulingHandlers = { onEdit: noAction, onSubmit: noAction, onReadAgain: noAction, onShowHeld: noAction };

/** What a submit writes under the item, and what a held draft shows: the word, a blank line, the comment. */
export function draftText(draft: Draft): string {
  return [draft.word, draft.comment.trim()].filter(Boolean).join('\n\n');
}

/**
 * The draft an item's first edit starts from, and what its card shows before any. Issue #2439 (the
 * owner's ruling): nothing is chosen, not the recommended word and not an only word, so no word goes
 * that the owner did not press; the owner's own words alone are a full answer. Computed from the item each
 * time and stored nowhere, so it is not a draft.
 */
export function freshDraft(item: Pick<DecisionItem, 'question'>): Draft {
  return { question: item.question, comment: '' };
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

/** Issue #2431: `ruling` with `id`'s not-known entry set (or removed, for null), its submit no longer in flight. */
function withNotKnown(ruling: RulingState, id: string, entry: NotKnown | null): RulingState {
  const notKnown = new Map(ruling.notKnown);
  if (entry) notKnown.set(id, entry);
  else notKnown.delete(id);
  const submitting = new Set(ruling.submitting);
  submitting.delete(id);
  return { ...ruling, notKnown, submitting };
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

/** Issue #2439: `ruling` with `id`'s question in flight or not, from a card whose one box is its note. */
function withAsking(ruling: RulingState, id: string, asking: boolean): RulingState {
  const inFlight = new Set(ruling.asking);
  if (asking) inFlight.add(id);
  else inFlight.delete(id);
  return { ...ruling, asking: inFlight };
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

/** Spec 2496: `ruling` with the Put on ice or Bring back of `ids` in flight or not, and why the last one did not go (or nothing). */
function withIcing(ruling: RulingState, ids: readonly string[], pressing: boolean, refusal: IceRefusal | undefined): RulingState {
  const icing = new Set(ruling.icing);
  const iceRefusals = new Map(ruling.iceRefusals);
  for (const id of ids) {
    if (pressing) icing.add(id);
    else icing.delete(id);
    if (refusal === undefined) iceRefusals.delete(id);
    else iceRefusals.set(id, refusal);
  }
  return { ...ruling, icing, iceRefusals };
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

/** Two texts the same once `\r\n` and `\r` are read as `\n`. */
function sameLines(a: string, b: string): boolean {
  return a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');
}

/**
 * Issue #2431: what a document says of a ruling whose outcome was not known. `done`: the item is ruled
 * with exactly what was sent (its word, a blank line, its note; line endings aside). A reason: anything
 * else ended it, as {@link draftTarget} says, and its draft is held. `open`: the item still takes a word.
 */
export function notKnownOutcome(doc: RulingDocument | null, gone: DocumentGone | undefined, id: string, sent: Draft): 'done' | 'open' | HeldReason {
  const target = draftTarget(doc, id, gone);
  if (typeof target !== 'string') return 'open';
  if (target !== 'ruled') return target;
  const item = itemOfId(doc, id, gone ?? 'file-missing');
  return typeof item !== 'string' && sameLines(item.currentRuling, draftText(sent)) ? 'done' : target;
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
function replyTarget(requests: DecisionRequests | null, id: string, gone: DocumentGone | null): ReplyTopic | HeldReason | null {
  if (gone === 'workspace-stopped' || (gone !== null && requests === null)) return gone;
  if (!requests) return null;
  if (isFollowupId(id)) return requests.followups?.find((followup) => followup.id === id) ?? 'followup-ended';
  return [...requests.open, ...(requests.tracked ?? [])].find(request => request.id === id) ?? 'request-ended';
}

/**
 * The drafts brought in line with what the tab shows. A draft whose item is no longer writable, or a
 * question whose item can no longer be asked about, is held (or dropped, when it holds no text); a
 * chosen word the item no longer offers is cleared and named. One in flight waits for the reply.
 * Issue #2431: one whose outcome is not known is finished by any document that ends its item (done, and
 * then recorded in `done` for its page; or held as above: {@link notKnownOutcome}); one whose item is
 * still open stays not known, unchanged.
 * A line saying questions went with a ruling goes once its item has left `## Open`.
 * Issue #2439: a question typed on an item that now takes a word and can be asked is carried into its one
 * box, after the note on a new line, once nothing of the item is in flight.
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
  let notKnown: Map<string, NotKnown> | null = null;
  let questions: Map<string, QuestionDraft> | null = null;
  let replies: Map<string, ReplyDraft> | null = null;
  let endRefusals: Map<string, string> | null = null;
  let iceRefusals: Map<string, IceRefusal> | null = null;
  const held = [...ruling.held];
  const done = [...ruling.done];
  let nextHeldKey = ruling.nextHeldKey;
  for (const [id, unsure] of itemsKnown ? ruling.notKnown : []) {
    const outcome = notKnownOutcome(doc, gone ?? undefined, id, unsure.sent);
    if (outcome === 'open') continue;
    notKnown ??= new Map(ruling.notKnown);
    notKnown.delete(id);
    const draft = ruling.drafts.get(id) ?? unsure.sent;
    if (ruling.drafts.has(id)) {
      drafts ??= new Map(ruling.drafts);
      drafts.delete(id);
    }
    const text = draftText(draft);
    if (outcome === 'done') done.push({ key: nextHeldKey++, id, ...(unsure.sent.word !== undefined && { word: unsure.sent.word }) });
    else if (text) held.push({ key: nextHeldKey++, kind: 'ruling', id, question: draft.question, text, reason: outcome });
  }
  for (const [id, draft] of itemsKnown ? ruling.drafts : []) {
    if (ruling.submitting.has(id) || ruling.notKnown.has(id) || ruling.asking.has(id)) continue;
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
    if (typeof target !== 'string') {
      if (!target.writable || ruling.submitting.has(id) || ruling.notKnown.has(id)) continue;
      // Issue #2439: the item takes a word now, so its one box holds the question: the note first, then the question on a new line.
      questions ??= new Map(ruling.questions);
      questions.delete(id);
      if (!draft.text.trim()) continue;
      drafts ??= new Map(ruling.drafts);
      const into = drafts.get(id) ?? freshDraft(target);
      drafts.set(id, {
        ...into,
        question: target.question,
        comment: into.comment.trim() ? `${into.comment}\n${draft.text}` : draft.text,
        ...(into.refusal === undefined && draft.refusal !== undefined && { refusal: draft.refusal }),
        ...(draft.sent && { asked: draft.sent }),
      });
      continue;
    }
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
  // Spec 2496: a card's ice refusal goes once its item is gone or has moved out of the state it was refused in,
  // so it is not shown again when the item is next put on ice or brought back.
  for (const [id, refused] of itemsKnown ? ruling.iceRefusals : []) {
    if (ruling.icing.has(id)) continue;
    const item = itemOfId(doc, id, gone ?? 'file-missing');
    if (typeof item !== 'string' && Boolean(item.onIce) === refused.onIce) continue;
    iceRefusals ??= new Map(ruling.iceRefusals);
    iceRefusals.delete(id);
  }
  const sentWithRuling = itemsKnown
    ? ruling.sentWithRuling.filter(note => typeof itemOfId(doc, note.id, gone ?? 'file-missing') !== 'string')
    : ruling.sentWithRuling;
  const notesGone = sentWithRuling.length !== ruling.sentWithRuling.length;
  if (!drafts && !notKnown && !questions && !replies && !endRefusals && !iceRefusals && !notesGone) return ruling;
  return {
    ...ruling,
    drafts: drafts ?? ruling.drafts,
    notKnown: notKnown ?? ruling.notKnown,
    questions: questions ?? ruling.questions,
    replies: replies ?? ruling.replies,
    endRefusals: endRefusals ?? ruling.endRefusals,
    iceRefusals: iceRefusals ?? ruling.iceRefusals,
    held,
    done: done.length === ruling.done.length ? ruling.done : done,
    sentWithRuling: notesGone ? sentWithRuling : ruling.sentWithRuling,
    nextHeldKey,
  };
}

/**
 * Issue #2431: `ruling` after a Read again the owner pressed on not-known `id` (press `flight`) read
 * `doc`. Judged as a poll judges it ({@link reconcile}), except that an item still open is live again,
 * its draft as it was (a word no longer offered then cleared and named, as for any draft). The only
 * way a read makes a card live. Nothing changes for a press that is no longer the not-known one.
 */
export function afterReadAgain(ruling: RulingState, doc: RulingDocument, id: string, flight: number): RulingState {
  const unsure = ruling.notKnown.get(id);
  if (!unsure || unsure.flight !== flight) return ruling;
  const live = notKnownOutcome(doc, undefined, id, unsure.sent) === 'open';
  return reconcile(live ? withNotKnown(ruling, id, null) : ruling, doc, null);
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
  /**
   * Issue #2431: the items holding the owner's unsent ruling: a stored draft with text, neither sending
   * nor not known. The page's own choice is no draft and never here. The same set while that holds.
   */
  unsent: ReadonlySet<string>;
}

/** Issue #2431: what a page is told by its store, beyond the documents and requests its actions return. */
export interface RulingOptions {
  /**
   * Rulings found done (the rule's document, a late answer, a pressed Read again, or a poll), each told
   * once, in the order done: one call per commit that has any, from an effect, so the page sees the
   * document that showed them.
   */
  onRulingDone?: (done: readonly RulingDone[]) => void;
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
 * Issue #2431: one press sends one ruling, and the page never sends it again by itself. A ruling with no
 * answer within {@link RULING_ANSWER_MS}, a `not-known` or a throw leaves its card not known; Read again
 * reads through `host.read` (the document going to `onDocument` too) and never rules.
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
  host: Pick<DecisionsViewHost, 'read' | 'rule' | 'ask' | 'sendRequest' | 'endRequest' | 'trackRequest' | 'iceItems' | 'uniceItems'>,
  onDocument: (doc: DecisionsDocument) => void,
  requests?: RulingRequests,
  options: RulingOptions = {},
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
  // Issue #2431: the items whose press has not yet had its answer or reached its deadline (the state may
  // not show it yet), each press's number, and the deadlines running, cleared when the store goes.
  const pressing = useRef(new Set<string>());
  const pressCount = useRef(0);
  // Each item's latest press: a late answer to an earlier press is never taken for a later one's send.
  const lastPress = useRef(new Map<string, number>());
  const deadlines = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => () => {
    for (const deadline of deadlines.current) clearTimeout(deadline);
    deadlines.current.clear();
  }, []);

  // Issue #2431: each ruling done is told to the page once, then dropped. The highest key told guards against
  // telling one twice (an effect run again, a drop not yet applied); every one above it is told, so a ruling
  // done in the same batch as another is never lost.
  const { onRulingDone } = options;
  const toldDone = useRef(-1);
  useEffect(() => {
    if (ruling.done.length === 0) return;
    const fresh = ruling.done.filter(entry => entry.key > toldDone.current);
    if (fresh.length > 0) {
      toldDone.current = fresh.at(-1)!.key;
      onRulingDone?.(fresh);
    }
    const told = toldDone.current;
    setRuling(prev => (prev.done.some(entry => entry.key <= told) ? { ...prev, done: prev.done.filter(entry => entry.key > told) } : prev));
  }, [ruling.done, onRulingDone]);

  // The card's controls are read-only while its ruling is out, its outcome is not known, or (Issue #2439) its
  // one box's question is out; an edit that comes anyway changes nothing.
  const onEdit = useCallback((item: DecisionItem, edit: DraftEdit) => {
    setRuling(prev => {
      if (prev.submitting.has(item.id) || prev.notKnown.has(item.id) || prev.asking.has(item.id) || prev.icing.has(item.id)) return prev;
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

  /**
   * Issue #2439: `Ask its architect` on a card whose one box is its note and its question: the box's text
   * goes to the item's architect as a question, and no word goes. Gone, the box is empty and the word as
   * it was; refused, the text stays with why. One request for one press: none while the card's question
   * or ruling is out, or its ruling's outcome is not known.
   */
  const onAskNote = useCallback((item: DecisionItem): void => {
    const id = item.id;
    const state = latest.current;
    const draft = state.drafts.get(id);
    const text = draft?.comment.trim() ?? '';
    if (!draft || text === '' || askFlights.current.has(id) || pressing.current.has(id) || state.submitting.has(id) || state.notKnown.has(id)) return;
    const asked = draft.asked?.text === text ? draft.asked : { text, requestId: newRequestId() };
    const sent: Draft = { ...draft, asked, refusal: undefined };
    const flight = (async (): Promise<boolean> => {
      setRuling(prev => withAsking(withDraft(prev, id, sent, false), id, true));
      let result: DecisionRulingResult;
      try {
        if (!host.ask) throw new Error('this page takes no questions');
        result = await host.ask({ id, question: text, requestId: asked.requestId });
      } catch (err) {
        result = { kind: 'error', message: `The question could not be sent: ${err instanceof Error ? err.message : String(err)}` };
      }
      if (result.kind === 'document') {
        onDocument(result.document);
        setRuling(prev => {
          const left: Draft = { ...(prev.drafts.get(id) ?? sent), comment: '' };
          delete left.asked;
          // Only the word the card shows untouched is left: no draft, so nothing waits as unsent for it.
          const untouched = left.word === freshDraft(item).word && left.droppedWord === undefined && left.refusal === undefined;
          return withAsking(withDraft(prev, id, untouched ? null : left, false), id, false);
        });
        return true;
      }
      const refusal = result.message;
      setRuling(prev => withAsking(withDraft(prev, id, { ...(prev.drafts.get(id) ?? sent), refusal }, false), id, false));
      return false;
    })();
    askFlights.current.set(id, { text, flight });
    const settled = () => { if (askFlights.current.get(id)?.flight === flight) askFlights.current.delete(id); };
    flight.then(settled, settled);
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
    const id = item.id;
    // One request for one press: none while one is out or its outcome is not known, nor (Issue #2439) while
    // the question from its one box is out, whose text is the note this would send.
    if (pressing.current.has(id) || latest.current.submitting.has(id) || latest.current.notKnown.has(id)
      || latest.current.asking.has(id) || askFlights.current.has(id)) return;
    pressing.current.add(id);
    const flight = ++pressCount.current;
    lastPress.current.set(id, flight);
    const sent: Draft = { ...draft, refusal: undefined };
    setRuling(prev => withDraft(prev, id, sent, true));
    // With nothing unsent the word is requested in the same press, as it always was; only a question waits.
    const went = hasUnsent(item) ? await sendUnsent(item) : 0;
    const ruled = (prev: RulingState): RulingState => {
      const cleared = withNotKnown(withDraft(prev, id, null, false), id, null);
      const entry: RulingDone = { key: cleared.nextHeldKey, id, ...(sent.word !== undefined && { word: sent.word }) };
      const finished = { ...cleared, done: [...cleared.done, entry], nextHeldKey: cleared.nextHeldKey + 1 };
      if (went === 0 || typeof item.questionTo !== 'string') return finished;
      const note: SentWithRuling = { key: finished.nextHeldKey, id, to: item.questionTo, count: went };
      // One line at a time: a later ruling's replaces it, so the lines never pile up.
      return { ...finished, sentWithRuling: [note], nextHeldKey: finished.nextHeldKey + 1 };
    };
    const unsure = (message: string): NotKnown => ({ sent, message, reading: false, flight });

    // The deadline covers `rule` alone, not the questions sent first (#2244).
    let late = false;
    const deadline = setTimeout(() => {
      deadlines.current.delete(deadline);
      late = true;
      pressing.current.delete(id);
      setRuling(prev => (prev.submitting.has(id) ? withNotKnown(prev, id, unsure('')) : prev));
    }, RULING_ANSWER_MS);
    deadlines.current.add(deadline);
    let result: DecisionRuleResult;
    try {
      result = await host.rule({
        id,
        fingerprint: item.fingerprint,
        word: draft.word,
        comment: draft.comment.trim() || undefined,
      });
    } catch (err) {
      // It is written never to throw; one that does may have sent the ruling, so its outcome is not known.
      result = { kind: 'not-known', message: err instanceof Error ? err.message : String(err) };
    }

    if (!late) {
      clearTimeout(deadline);
      deadlines.current.delete(deadline);
      pressing.current.delete(id);
      if (result.kind === 'document') {
        onDocument(result.document);
        setRuling(ruled);
      } else if (result.kind === 'not-known') {
        const message = result.message;
        setRuling(prev => withNotKnown(prev, id, unsure(message)));
      } else {
        const refusal = result.message;
        setRuling(prev => withDraft(prev, id, { ...sent, refusal }, false));
      }
      return;
    }
    // After the deadline: taken only while this press is the one not known and no read of its own is out
    // (or the deadline's own change is not applied yet, while this is still the latest press); a `not-known`
    // changes nothing.
    const takes = (state: RulingState): boolean => {
      const entry = state.notKnown.get(id);
      return entry ? entry.flight === flight && !entry.reading : state.submitting.has(id) && lastPress.current.get(id) === flight;
    };
    if (result.kind === 'not-known' || !takes(latest.current)) return;
    if (result.kind === 'document') {
      onDocument(result.document);
      setRuling(prev => (takes(prev) ? ruled(prev) : prev));
    } else {
      // A refusal or a known error is proof that nothing was written: the card is live again with the reason.
      const refusal = result.message;
      setRuling(prev => (takes(prev)
        ? withNotKnown(withDraft(prev, id, { ...(prev.drafts.get(id) ?? sent), refusal }, false), id, null)
        : prev));
    }
  }, [onDocument, host, hasUnsent, sendUnsent]);

  /** Issue #2431: Read again on a card whose ruling's outcome is not known: one read, never a ruling. */
  const onReadAgain = useCallback(async (item: DecisionItem) => {
    const id = item.id;
    const unsure = latest.current.notKnown.get(id);
    if (!unsure || unsure.reading) return;
    const { flight } = unsure;
    const reading = (state: RulingState, on: boolean, readMessage?: string): RulingState => {
      const entry = state.notKnown.get(id);
      if (!entry || entry.flight !== flight) return state;
      return withNotKnown(state, id, { ...entry, reading: on, readMessage });
    };
    setRuling(prev => reading(prev, true));
    let result: DecisionsFetchResult;
    try {
      result = await host.read();
    } catch (err) {
      // Written never to throw, as `rule` is; if it does, say so and leave Read again live.
      result = { kind: 'error', message: `The decisions could not be read: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (result.kind !== 'document') {
      const message = result.message;
      setRuling(prev => reading(prev, false, message));
      return;
    }
    const doc = result.document;
    onDocument(doc);
    setRuling(prev => afterReadAgain(prev, doc, id, flight));
  }, [onDocument, host]);

  const onReplyEdit = useCallback((request: ReplyTopic, text: string) => {
    const title = 'posts' in request ? request.title : requestTitle(request);
    setRuling(prev => withReply(prev, request.id, { ...prev.replies.get(request.id), title, text }, false));
  }, []);

  /** Spec 2269: send the owner's reply on a request to its architect. */
  const onReply = useCallback(async (request: ReplyTopic, draft: ReplyDraft) => {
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
  const onDone = useCallback((request: ReplyTopic) => pressOn('ending', request.id, 'ended', async () => {
    if (!host.endRequest) throw new Error('this page ends no requests');
    return host.endRequest(request.id);
  }), [host, pressOn]);

  /** Spec 2299: track a request (its Track), covering the answers shown. A reply typed on it stays, in whichever list the request then is. */
  const onTrack = useCallback((request: DecisionRequest) => pressOn('tracking', request.id, 'tracked', async () => {
    if (!host.trackRequest) throw new Error('this page tracks no requests');
    return host.trackRequest({ id: request.id, answers: answersHeld(request) });
  }), [host, pressOn]);

  /**
   * Spec 2496: one press of Put on ice or Bring back on `ids`: the document it returns is taken, so the card
   * moves at once; why it did not go is kept on each card (null when it went). Drafts are the store's, by
   * id, so whatever is typed on a card goes with it into and out of On ice.
   */
  const pressIce = useCallback(async (ids: readonly string[], onIce: boolean, what: string, send: () => Promise<DecisionRulingResult>): Promise<string | null> => {
    setRuling(prev => withIcing(prev, ids, true, undefined));
    let result: DecisionRulingResult;
    try {
      result = await send();
    } catch (err) {
      result = { kind: 'error', message: `${what}: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (result.kind === 'document') onDocument(result.document);
    const refusal = result.kind === 'document' ? null : result.message;
    setRuling(prev => withIcing(prev, ids, false, refusal === null ? undefined : { text: refusal, onIce }));
    return refusal;
  }, [onDocument]);

  const onIce = useCallback((item: DecisionItem, until?: string) => {
    void pressIce([item.id], false, 'It could not be put on ice', async () => {
      if (!host.iceItems) throw new Error('this page puts nothing on ice');
      return host.iceItems({ ids: [item.id], ...(until !== undefined && { until }) });
    });
  }, [host, pressIce]);

  const onUnice = useCallback((item: DecisionItem) => {
    void pressIce([item.id], true, 'It could not be brought back', async () => {
      if (!host.uniceItems) throw new Error('this page brings nothing back');
      return host.uniceItems({ ids: [item.id] });
    });
  }, [host, pressIce]);

  // The batch's refusal is the form's to show, not each card's; after one, the document is read again.
  const onIceMany = useCallback(async (ids: readonly string[], until?: string): Promise<string | null> => {
    const refusal = await pressIce(ids, false, 'Nothing was put on ice', async () => {
      if (!host.iceItems) throw new Error('this page puts nothing on ice');
      return host.iceItems({ ids: [...ids], ...(until !== undefined && { until }) });
    });
    if (refusal === null) return null;
    setRuling(prev => withIcing(prev, ids, false, undefined));
    try {
      const read = await host.read();
      if (read.kind === 'document') onDocument(read.document);
    } catch {
      // Written never to throw; the next poll reads it in any case.
    }
    return refusal;
  }, [host, pressIce, onDocument]);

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
  const icesItems = host.iceItems !== undefined && host.uniceItems !== undefined;
  const handlers = useMemo<RulingHandlers>(() => ({
    onEdit,
    onSubmit,
    onReadAgain,
    ...(takesQuestions && { question: { onEdit: onQuestionEdit, onAsk, onAskNote } }),
    ...((sendsRequests || endsRequests || tracksRequests) && {
      request: {
        ...(sendsRequests && { reply: { onEdit: onReplyEdit, onReply } }),
        ...(endsRequests && { onDone }),
        ...(tracksRequests && { onTrack }),
      },
    }),
    ...(icesItems && { ice: { onIce, onUnice, onIceMany } }),
    onShowHeld,
  }), [onEdit, onSubmit, onReadAgain, takesQuestions, onQuestionEdit, onAsk, onAskNote, sendsRequests, endsRequests, tracksRequests, onReplyEdit, onReply, onDone, onTrack, icesItems, onIce, onUnice, onIceMany, onShowHeld]);

  const onSend = useCallback((key: number) => { void sendHeld(key); }, [sendHeld]);
  const sendable = useMemo(() => new Set(ruling.held
    .filter(draft => draft.kind === 'question' && typeof questionTarget(doc, draft.id, gone ?? undefined) !== 'string')
    .map(draft => draft.key)), [ruling.held, doc, gone]);
  const heldSend = useMemo<HeldSend | undefined>(
    () => (takesQuestions ? { sendable, sending: ruling.sendingHeld, onSend } : undefined),
    [takesQuestions, sendable, ruling.sendingHeld, onSend],
  );
  // Keyed by its ids, not by the drafts: a keystroke in a note leaves it the same set, so a page told of it
  // in an effect is told again only when it changes.
  const unsentKey = JSON.stringify([...ruling.drafts]
    .filter(([id, draft]) => draftText(draft) !== '' && !ruling.submitting.has(id) && !ruling.notKnown.has(id))
    .map(([id]) => id)
    .sort());
  const unsent = useMemo<ReadonlySet<string>>(() => new Set(JSON.parse(unsentKey) as string[]), [unsentKey]);
  return { ruling, handlers, onDiscard, heldDomId, ...(heldSend && { heldSend }), unsent };
}
