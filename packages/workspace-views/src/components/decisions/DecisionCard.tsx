import { useId } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type {
  DecisionItem,
  DecisionItemProblem,
  DecisionKind,
  DecisionOption,
  DecisionStamp,
} from '@cluesmith/codev-types';
import { AskForm, NoSecrets } from './AskForm.js';
import { DecisionsMarkdown } from './DecisionsMarkdown.js';
import { KNOWN_KINDS, kindOf, recommends, wordLabel } from './kinds.js';
import { draftText, freshDraft } from './rulingState.js';
import type { Draft, RulingHandlers, RulingState } from './rulingState.js';
import { Thread } from './Thread.js';

const ITEM_PROBLEM_TEXT: Record<DecisionItemProblem, ReactNode> = {
  'id-missing': <>This heading has no id, so the tab cannot write a ruling for it.</>,
  'duplicate-id': <>Another open item has the same id. Items that share an id are read-only until the ids differ.</>,
  'your-word-missing': <>This item has no <code>**Your word:**</code> line, so the tab cannot write a ruling for it.</>,
  'your-word-multiple': <>This item has more than one <code>**Your word:**</code> line, so the tab cannot write a ruling for it.</>,
};

const UNCONVERTED_TEXT: Record<NonNullable<DecisionStamp['unconvertedReason']>, string> = {
  'unknown-zone': 'the time zone is not one the tab recognizes',
  'nonexistent-time': 'that time does not exist on that date in that zone (the clocks skipped it)',
  'ambiguous-time': 'that time happens twice on that date in that zone (the clocks went back)',
};

/**
 * The stamp in the viewer's local zone. Explicit fields rather than `dateStyle`/`timeStyle`:
 * Intl refuses `timeZoneName` alongside the style shorthands.
 */
export const STAMP_FORMAT: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
};

/** A stamp written without a date: the time alone, so the tab never shows a date nobody wrote. */
export const STAMP_TIME_FORMAT: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
};

/**
 * Spec 2045: the DOM id of an item's card, stable across renders and reloads, so a link can scroll
 * to it (the dashboard's `?tab=decisions&item=<id>`) and a row can name the card it opens. `scope`
 * keeps apart cards of the same id from different files (two workspaces' `main-1`); the Decisions
 * tab, showing one file, passes none. Each part is URI-encoded, so the id holds no whitespace and
 * the `:` between the parts cannot come from either of them.
 */
export function decisionCardDomId(itemId: string, scope?: string): string {
  const id = encodeURIComponent(itemId);
  return scope === undefined ? `decisions-item:${id}` : `decisions-item:${encodeURIComponent(scope)}:${id}`;
}

/**
 * Spec 2045: for each of one file's items, in order, its React key and whether its card carries the
 * anchor. The key is the id plus a count for repeated ids, so it stays with an item when items
 * re-order; the anchor goes to the first card of each id, so the page's ids stay unique (an id-less
 * card carries none in any case).
 */
export function decisionCardKeys(items: readonly DecisionItem[]): Array<{ key: string; anchored: boolean }> {
  const seen = new Map<string, number>();
  return items.map(item => {
    const n = seen.get(item.id) ?? 0;
    seen.set(item.id, n + 1);
    return { key: `${item.id}#${n}`, anchored: n === 0 };
  });
}

function Stamp({ stamp }: { stamp: DecisionStamp }) {
  if (stamp.instant) {
    return (
      <time className="decisions-stamp" dateTime={stamp.instant} title={stamp.raw}>
        {new Date(stamp.instant).toLocaleString(undefined, stamp.timeOnly ? STAMP_TIME_FORMAT : STAMP_FORMAT)}
      </time>
    );
  }
  if (!stamp.unconvertedReason) return <span className="decisions-stamp">{stamp.raw}</span>;
  return (
    <span className="decisions-stamp decisions-stamp-unconverted">
      {stamp.raw}
      <span className="decisions-stamp-flag">
        Not converted: {UNCONVERTED_TEXT[stamp.unconvertedReason]}
      </span>
    </span>
  );
}

/** An option as it reads: "word: what it does", then the Recommended marker where the item's kind is a choice. */
function OptionText({ option, kind }: { option: DecisionOption; kind: DecisionKind | 'unknown' }) {
  return (
    <>
      <span className="decisions-option-term">
        <code className="decisions-option-word">{option.word}</code>{option.description && ':'}
      </span>
      {option.description && <>{' '}<span className="decisions-option-desc">{option.description}</span></>}
      {option.recommended && recommends(kind) && <>{' '}<span className="decisions-badge">Recommended</span></>}
    </>
  );
}

function OptionList({ options, kind }: { options: DecisionOption[]; kind: DecisionKind | 'unknown' }) {
  return (
    <div className="decisions-options">
      <div className="decisions-section-label">{wordLabel(kind)}</div>
      <ul className="decisions-option-list" aria-label="Options">
        {options.map((option, index) => (
          <li key={`${option.word}#${index}`} className="decisions-option">
            <OptionText option={option} kind={kind} />
          </li>
        ))}
      </ul>
    </div>
  );
}

interface RulingFormProps {
  item: DecisionItem;
  draft: Draft | undefined;
  submitting: boolean;
  onEdit: RulingHandlers['onEdit'];
  onSubmit: RulingHandlers['onSubmit'];
}

/** A writable card's options, comment box and Submit. Read-only while its submit is in flight, so no keystroke is lost when it clears. */
function RulingForm({ item, draft, submitting, onEdit, onSubmit }: RulingFormProps) {
  const optionsName = useId();
  const commentId = useId();
  // Before the first edit, the form shows the draft an edit would start from: an only word already chosen.
  const shown = draft ?? freshDraft(item);
  const word = shown.word;
  const comment = shown.comment;
  const canSubmit = !submitting && draftText(shown) !== '';
  const kind = kindOf(item);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) onSubmit(item, shown);
  };

  return (
    // `data-codev-unsent`: a word the person chose and has not submitted, kept nowhere but the page, which a
    // reload for a new build waits on (Issue #2375). The comment is its box's own.
    <form className="decisions-form" onSubmit={handleSubmit} data-codev-unsent={draft?.word !== undefined ? '' : undefined}>
      {item.options.length > 0 && (
        <fieldset className="decisions-options" disabled={submitting}>
          <legend className="decisions-section-label">{wordLabel(kind)}</legend>
          {item.options.map((option, index) => (
            <label key={`${option.word}#${index}`} className="decisions-option decisions-choice">
              <input
                type="radio"
                name={optionsName}
                value={option.word}
                checked={word === option.word}
                onChange={() => onEdit(item, { word: option.word })}
              />
              {' '}<OptionText option={option} kind={kind} />
            </label>
          ))}
          {word !== undefined && (
            <button type="button" className="decisions-link-btn" onClick={() => onEdit(item, { word: undefined })}>
              Clear choice
            </button>
          )}
        </fieldset>
      )}
      {draft?.droppedWord && (
        <div className="decisions-notice" role="status">
          The option <code>{draft.droppedWord}</code> you chose is no longer offered, so your choice was cleared.
          {comment.trim() && ' Your comment is kept.'}
        </div>
      )}
      <label htmlFor={commentId} className="decisions-section-label decisions-comment-label">Comment</label>
      <textarea
        id={commentId}
        className="decisions-comment"
        rows={3}
        value={comment}
        readOnly={submitting}
        placeholder="Anything to add to your word, or instead of one."
        onChange={event => onEdit(item, { comment: event.target.value })}
      />
      {draft?.refusal && <div className="decisions-error" role="alert">{draft.refusal}</div>}
      <div className="decisions-form-actions">
        <button type="submit" className="decisions-submit-btn" disabled={!canSubmit}>
          {submitting ? 'Submitting…' : 'Submit'}
        </button>
      </div>
    </form>
  );
}

/** Shown verbatim, not rendered, so everything main's scan reads is visible (a REVIEW comment too). */
function CurrentRuling({ text }: { text: string }) {
  return (
    <div className="decisions-ruling">
      <div className="decisions-section-label">Written under this item</div>
      <pre className="decisions-ruling-text">{text}</pre>
      <p className="decisions-ruling-note">
        You have written under this item, and main will act on it. To change it, tell main or edit
        the file by hand.
      </p>
    </div>
  );
}

export interface DecisionCardProps {
  item: DecisionItem;
  /** The draft store of the item's document (`useRulingState`). */
  ruling: RulingState;
  handlers: RulingHandlers;
  /**
   * Spec 2045: the card's file (its workspace), on a page listing several, as for `HeldDrafts`. It
   * keys the card's DOM id ({@link decisionCardDomId}), and the card then points to its held draft as
   * at the top of the Decisions list rather than of the tab. The Decisions tab passes none.
   */
  scope?: string;
  /**
   * Whether the card carries its DOM id (default true): {@link decisionCardKeys}' `anchored`, false for
   * a later item with the same id as an earlier one. An item with no id never carries one.
   */
  anchored?: boolean;
  /**
   * Spec 2338 (D9): the item has ended (a History card): its thread says a question had no answer,
   * never that someone is answering it.
   */
  ended?: boolean;
  /** Spec 2338 (D8): drawn last inside the card; a History card's ruling and closing line. */
  children?: ReactNode;
}

/**
 * One open item: its body, its questions and answers with the box to ask another (Spec 2209), and the
 * ruling form while the tab can write to it.
 * Rendered inside a `DecisionsHostProvider`. An anchored card can take focus from a script (a deep
 * link), not from Tab.
 */
export function DecisionCard({ item, ruling, handlers, scope, anchored = true, ended = false, children }: DecisionCardProps) {
  const questionId = useId();
  const idLabelId = useId();
  // Spec 2269: never a held reply, which is a request's, whatever its id.
  const heldDraft = ruling.held.filter(draft => draft.kind !== 'reply' && draft.id === item.id).at(-1);
  const anchor = anchored && item.id !== '';
  const kind = kindOf(item);
  const asks = handlers.question !== undefined && item.currentRuling === '' && typeof item.questionTo === 'string';
  return (
    <article
      id={anchor ? decisionCardDomId(item.id, scope) : undefined}
      tabIndex={anchor ? -1 : undefined}
      className="decisions-card"
      aria-labelledby={item.question ? questionId : idLabelId}
    >
      {/* No kind here: the card sits under its kind's heading (architect, 2026-12-11: say it once). */}
      <div className="decisions-card-meta">
        <span id={idLabelId} className="decisions-item-id">{item.id || '(no id)'}</span>
        {item.stamp && <Stamp stamp={item.stamp} />}
      </div>
      {item.question && <h3 id={questionId} className="decisions-card-question">{item.question}</h3>}
      {item.problems.map(problem => (
        <div key={problem} className="decisions-notice" role="note">{ITEM_PROBLEM_TEXT[problem]}</div>
      ))}
      {kind === 'unknown' && (
        <div className="decisions-notice" role="note">
          {item.kindWritten === ''
            ? <>This item's <code>**Kind:**</code> line names no kind ({KNOWN_KINDS}),</>
            : <>This item's kind, <code>{item.kindWritten ?? item.kind}</code>, is not one the tab knows ({KNOWN_KINDS}),</>}
          {' '}so it takes no word until the kind is fixed. You can still ask about it.
        </div>
      )}
      {item.bodyMarkdown && <div className="decisions-card-body"><DecisionsMarkdown source={item.bodyMarkdown} /></div>}
      {item.qa.length > 0 && <Thread itemId={item.id} entries={item.qa} ended={ended} />}
      {/* Once for the card, above the boxes it is about (architect, 2026-12-11). */}
      {kind === 'task' && (asks || item.writable) && <NoSecrets />}
      {handlers.question && item.currentRuling === '' && (
        <AskForm
          item={item}
          draft={ruling.questions.get(item.id)}
          asking={ruling.asking.has(item.id)}
          handlers={handlers.question}
        />
      )}
      {item.writable ? (
        <RulingForm
          item={item}
          draft={ruling.drafts.get(item.id)}
          submitting={ruling.submitting.has(item.id)}
          onEdit={handlers.onEdit}
          onSubmit={handlers.onSubmit}
        />
      ) : (
        item.options.length > 0 && <OptionList options={item.options} kind={kind} />
      )}
      {item.currentRuling && <CurrentRuling text={item.currentRuling} />}
      {heldDraft && (
        <div className="decisions-notice decisions-held-pointer" role="note">
          An unsent {heldDraft.kind === 'question' ? 'question' : 'draft'} for this item is held at the top of the {scope === undefined ? 'tab' : 'Attention list'}.{' '}
          <button type="button" className="decisions-link-btn" onClick={() => handlers.onShowHeld(heldDraft.key)}>
            Show it
          </button>
        </div>
      )}
      {children}
    </article>
  );
}
