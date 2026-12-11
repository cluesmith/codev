import { useCallback, useId, useMemo, useState } from 'react';
import type { DecisionItem, DecisionsDocument } from '@cluesmith/codev-types';
import type { DecisionRulingResult, DecisionsViewHost } from '../../host.js';
import { kindOf } from './kinds.js';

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

/** `no-recipient` is a question's only: its item is there, but nobody can be asked about it any more. */
export type HeldReason = 'file-missing' | 'workspace-stopped' | 'gone' | 'duplicate' | 'ruled' | 'not-writable' | 'no-recipient';

/**
 * Why there is no document to reconcile against, when it is known to be gone (every draft is then
 * held): the file is missing, or (Spec 2045, on a page listing several workspaces) the workspace is
 * no longer running, so its items left the list.
 */
export type DocumentGone = 'file-missing' | 'workspace-stopped';

/** A draft whose item stopped taking it: kept, read-only, until the owner discards it. */
export interface HeldDraft {
  key: number;
  /** Spec 2209: what was being written, a ruling or a question. */
  kind: 'ruling' | 'question';
  id: string;
  /** The item's heading. */
  question: string;
  /** What the tab would have written under the item, or sent to its architect. */
  text: string;
  reason: HeldReason;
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
  nextHeldKey: number;
}

/** Spec 2209: what a card does with the owner's question. */
export interface QuestionHandlers {
  onEdit: (item: DecisionItem, text: string) => void;
  onAsk: (item: DecisionItem, draft: QuestionDraft) => void;
}

/** What a card does with the owner's input. */
export interface RulingHandlers {
  onEdit: (item: DecisionItem, edit: DraftEdit) => void;
  onSubmit: (item: DecisionItem, draft: Draft) => void;
  /** Spec 2209: the question box's; absent when the host takes no questions, and the card then shows no box. */
  question?: QuestionHandlers;
  /** The card's "Show it": scroll to that held draft. */
  onShowHeld: (key: number) => void;
}

const NO_RULINGS: RulingState = {
  drafts: new Map(), held: [], submitting: new Set(), questions: new Map(), asking: new Set(), nextHeldKey: 0,
};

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

/** An id for one press of Ask. Not `crypto.randomUUID`: a page opened over plain HTTP has none. */
function newRequestId(): string {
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
 * The drafts brought in line with what the tab shows. A draft whose item is no longer writable, or a
 * question whose item can no longer be asked about, is held (or dropped, when it holds no text); a
 * chosen word the item no longer offers is cleared and named. One in flight waits for the reply.
 * Returns `ruling` itself when nothing changes, so calling it on its own result changes nothing.
 */
export function reconcile(ruling: RulingState, doc: RulingDocument | null, gone: DocumentGone | null): RulingState {
  if (!doc && !gone) return ruling;
  let drafts: Map<string, Draft> | null = null;
  let questions: Map<string, QuestionDraft> | null = null;
  const held = [...ruling.held];
  let nextHeldKey = ruling.nextHeldKey;
  for (const [id, draft] of ruling.drafts) {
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
  for (const [id, draft] of ruling.questions) {
    if (ruling.asking.has(id)) continue;
    const target = questionTarget(doc, id, gone ?? undefined);
    if (typeof target !== 'string') continue;
    questions ??= new Map(ruling.questions);
    questions.delete(id);
    const text = draft.text.trim();
    if (text) held.push({ key: nextHeldKey++, kind: 'question', id, question: draft.title, text, reason: target });
  }
  if (!drafts && !questions) return ruling;
  return { ...ruling, drafts: drafts ?? ruling.drafts, questions: questions ?? ruling.questions, held, nextHeldKey };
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
}

/**
 * Spec 2045: one document's draft store, as the Decisions tab keeps it, for any page that shows its
 * cards. `doc` is the latest document read (null while there is none); `gone` says why there is none
 * when it is known to be gone (the file is missing; the workspace stopped), which holds every draft;
 * null while there is simply nothing read yet, which keeps them. A ruling is written through `host.rule`,
 * and a question sent through `host.ask`; the document either returns is handed to `onDocument` before
 * the draft is cleared, so the card it came from re-renders from that document.
 *
 * One store per document: two workspaces' items may share an id.
 */
export function useRulingState(
  doc: RulingDocument | null,
  gone: DocumentGone | null,
  host: Pick<DecisionsViewHost, 'rule' | 'ask'>,
  onDocument: (doc: DecisionsDocument) => void,
): RulingStore {
  const [stored, setRuling] = useState<RulingState>(NO_RULINGS);
  // Adjusting state during render (React's pattern for state derived from new input): the
  // re-render happens before anything is committed, so no frame shows a stale draft.
  const ruling = reconcile(stored, doc, gone);
  if (ruling !== stored) setRuling(ruling);

  // Edits only reach a card that is not submitting: its controls are read-only while it is.
  const onEdit = useCallback((item: DecisionItem, edit: DraftEdit) => {
    setRuling(prev => {
      const draft: Draft = { ...(prev.drafts.get(item.id) ?? freshDraft(item)), ...edit, question: item.question };
      if ('word' in edit) delete draft.droppedWord;
      return withDraft(prev, item.id, draft, false);
    });
  }, []);

  const onSubmit = useCallback(async (item: DecisionItem, draft: Draft) => {
    setRuling(prev => withDraft(prev, item.id, { ...draft, refusal: undefined }, true));
    let result: DecisionRulingResult;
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
      setRuling(prev => withDraft(prev, item.id, null, false));
    } else {
      setRuling(prev => withDraft(prev, item.id, { ...draft, refusal: result.message }, false));
    }
  }, [onDocument, host]);

  const onQuestionEdit = useCallback((item: DecisionItem, text: string) => {
    setRuling(prev => withQuestion(prev, item.id, { ...prev.questions.get(item.id), title: item.question, text }, false));
  }, []);

  const onAsk = useCallback(async (item: DecisionItem, draft: QuestionDraft) => {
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
    } else {
      setRuling(prev => withQuestion(prev, item.id, { ...draft, sent, refusal: result.message }, false));
    }
  }, [onDocument, host]);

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
  const handlers = useMemo<RulingHandlers>(() => ({
    onEdit,
    onSubmit,
    ...(takesQuestions && { question: { onEdit: onQuestionEdit, onAsk } }),
    onShowHeld,
  }), [onEdit, onSubmit, takesQuestions, onQuestionEdit, onAsk, onShowHeld]);
  return { ruling, handlers, onDiscard, heldDomId };
}
