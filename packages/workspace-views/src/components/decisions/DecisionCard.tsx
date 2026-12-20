import { useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type {
  DecisionItem,
  DecisionItemProblem,
  DecisionKind,
  DecisionOption,
  DecisionStamp,
} from '@cluesmith/codev-types';
import { AskForm, NoSecrets } from './AskForm.js';
import { DecisionsMarkdown } from './DecisionsMarkdown.js';
import { IceControls } from './IceControls.js';
import { KNOWN_KINDS, kindName, kindOf, recommends, wordLabel } from './kinds.js';
import { draftText, freshDraft } from './rulingState.js';
import type { Draft, NotKnown, RulingHandlers, RulingState } from './rulingState.js';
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
  /** Issue #2431: the ruling's outcome is not known. */
  notKnown: NotKnown | undefined;
  onEdit: RulingHandlers['onEdit'];
  onSubmit: RulingHandlers['onSubmit'];
  onReadAgain: RulingHandlers['onReadAgain'];
  /**
   * Issue #2439: where the item's architect can be asked, `Ask its architect`, beside the send button,
   * which sends the one box's text as a question (the store's `onAskNote`). The box is then the note and
   * the question both.
   */
  onAsk?: (item: DecisionItem) => void;
  /** Issue #2439: the question from the box is in flight. */
  asking: boolean;
  /** Spec 2496: its Put on ice or Bring back is in flight. */
  icing: boolean;
  /** Under the buttons: why nobody can be asked about the item, where that is said. */
  askNone?: ReactNode;
}

/** Issue #2431: the send button's words, which are what it sends; Issue #2439: the owner's own words alone are an answer. */
function sendLabel(item: DecisionItem, shown: Draft, submitting: boolean): string {
  if (submitting) return 'Sending…';
  if (shown.word !== undefined) return `Send “${shown.word}”`;
  if (shown.comment.trim() !== '') return 'Send my own answer';
  return item.options.length === 0 ? 'Type your answer' : 'Choose a word or type your answer';
}

/**
 * A writable card's words, note and send button. Issue #2431: it is not a `<form>`, so nothing but the
 * send button (or Ctrl or Cmd with Enter in the note) sends; a word pressed is only chosen. While its
 * ruling is out, or its outcome is not known, its words and note are read-only and keep the focus, so
 * no keystroke is lost when it clears.
 *
 * Issue #2439: where the item's architect can be asked, its one box is the note and the question, and
 * `Ask its architect` sends the box's text as a question; while that is out the card is read-only too.
 *
 * Issue #2443: each word is a button that says whether it is chosen (`aria-pressed`); pressing the chosen
 * word again takes it back. A press on the send button while it has nothing to send puts the focus in the
 * box, as an empty Ask does.
 */
function RulingForm({ item, draft, submitting, notKnown, onEdit, onSubmit, onReadAgain, onAsk, asking, icing, askNone }: RulingFormProps) {
  const optionsName = useId();
  const legendId = useId();
  const commentId = useId();
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Before the first edit, the form shows the draft an edit would start from: no word chosen (Issue #2439).
  const shown = draft ?? freshDraft(item);
  const word = shown.word;
  const comment = shown.comment;
  const readOnly = submitting || asking || icing || notKnown !== undefined;
  const canSend = !readOnly && draftText(shown) !== '';
  const canAsk = !readOnly && comment.trim() !== '';
  const kind = kindOf(item);
  const boxLabel = onAsk ? 'Your own answer, a note, or a question' : 'Your own answer, or a note';

  const send = () => {
    if (canSend) onSubmit(item, shown);
    else if (!readOnly) boxRef.current?.focus();
  };
  // The focus goes into the box, and stays there while the question is out and after: empty, it does nothing else.
  const ask = () => {
    if (readOnly) return;
    boxRef.current?.focus();
    if (canAsk) onAsk?.(item);
  };
  const readAgain = () => {
    if (notKnown && !notKnown.reading) onReadAgain(item);
  };
  // Issue #2443: the chosen word pressed again is taken back; the page never chooses one.
  const press = (option: DecisionOption) => {
    if (!readOnly) onEdit(item, { word: word === option.word ? undefined : option.word });
  };
  const onNoteKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    send();
  };
  // Inert, not disabled, so it keeps the focus: nothing to send yet, `Sending…`, a Read again in flight.
  const inert = notKnown ? notKnown.reading : !canSend;

  return (
    // `data-codev-unsent`: a word the person chose and has not submitted, kept nowhere but the page, which a
    // reload for a new build waits on (Issue #2375). The comment is its box's own. The page chooses no word (Issue #2439).
    <div className="decisions-form" data-codev-unsent={draft?.word !== undefined ? '' : undefined}>
      {item.options.length > 0 && (
        <div className="decisions-words">
          {/* Issue #2443: a group of buttons, each saying whether it is chosen; read-only, each is inert and keeps the focus. */}
          <fieldset className="decisions-options decisions-choices" aria-labelledby={legendId} data-many={item.options.length > 1 ? '' : undefined}>
            <legend id={legendId} className="decisions-section-label decisions-choices-label">{wordLabel(kind)}</legend>
            {item.options.map((option, index) => {
              // Issue #2431: the word (bold), its Recommended tag and its meaning are separate elements, so a
              // host may lay them out its own way. The button is named by the word and the tag, and described
              // by the meaning.
              const part = `${optionsName}-${index}`;
              const recommended = option.recommended && recommends(kind);
              return (
                <button
                  key={`${option.word}#${index}`}
                  type="button"
                  className="decisions-option decisions-choice"
                  value={option.word}
                  aria-pressed={word === option.word}
                  aria-disabled={readOnly ? 'true' : undefined}
                  aria-labelledby={recommended ? `${part}-word ${part}-badge` : `${part}-word`}
                  aria-describedby={option.description ? `${part}-desc` : undefined}
                  onClick={() => press(option)}
                >
                  <span className="decisions-choice-mark" aria-hidden="true" />
                  {/* The spaces between the parts are not drawn (the button is a grid); they keep its text readable when copied. */}
                  <span id={`${part}-word`} className="decisions-option-word">{option.word}</span>
                  {recommended && <>{' '}<span id={`${part}-badge`} className="decisions-badge">Recommended</span></>}
                  {option.description && <>{' '}<span id={`${part}-desc`} className="decisions-option-desc">{option.description}</span></>}
                </button>
              );
            })}
          </fieldset>
        </div>
      )}
      {draft?.droppedWord && (
        <div className="decisions-notice" role="status">
          The option <code>{draft.droppedWord}</code> you chose is no longer offered, so your choice was cleared.
          {comment.trim() && ' Your words are kept.'}
        </div>
      )}
      {/* Issue #2439: the owner's own words are a full answer on every card. Issue #2443: the placeholder says what
          else they can be, and is the box's name; no visible label says it again. */}
      <textarea
        id={commentId}
        ref={boxRef}
        className="decisions-comment"
        rows={3}
        value={comment}
        readOnly={readOnly}
        aria-label={boxLabel}
        placeholder={boxLabel}
        onChange={event => onEdit(item, { comment: event.target.value })}
        onKeyDown={onNoteKey}
      />
      {draft?.refusal && <div className="decisions-error" role="alert">{draft.refusal}</div>}
      {notKnown && (
        <div className="decisions-error decisions-not-known" role="alert">
          <div>It is not known whether this was sent.</div>
          {notKnown.message && <div className="decisions-not-known-detail">{notKnown.message}</div>}
          {notKnown.readMessage && <div className="decisions-not-known-detail">{notKnown.readMessage}</div>}
        </div>
      )}
      <div className="decisions-form-actions">
        {/* One element whatever it reads, so the focus stays on it from Send to Sending… to Read again. */}
        <button
          type="button"
          className="decisions-submit-btn"
          aria-disabled={inert ? 'true' : undefined}
          // Issue #2443: sending, it stays filled: it is busy, not empty (the outline means nothing to send).
          data-sending={submitting && !notKnown ? '' : undefined}
          onClick={notKnown ? readAgain : send}
        >
          {notKnown ? 'Read again' : sendLabel(item, shown, submitting)}
        </button>
        {onAsk && (
          // Inert, not disabled, so it keeps the focus: an empty box, or anything of the card in flight.
          <button type="button" className="decisions-ask-btn" aria-disabled={canAsk ? undefined : 'true'} onClick={ask}>
            {asking ? 'Asking…' : 'Ask its architect'}
          </button>
        )}
      </div>
      {askNone}
    </div>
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

/**
 * Issue #2443: what the head of a card says the item is, and the mark on its tile. Information is "for your
 * information"; a kind the page does not know says so.
 */
const KIND_HEAD: Record<DecisionKind | 'unknown', { line: string; mark: string }> = {
  decision: { line: kindName('decision'), mark: '\u25c6' },
  operational: { line: kindName('operational'), mark: '!' },
  task: { line: kindName('task'), mark: '\u2713' },
  information: { line: 'For your information', mark: 'i' },
  unknown: { line: kindName('unknown'), mark: '?' },
};

/** Issue #2443: the quiet line under a card's heading, its parts apart by a dot that is drawn, not read. */
function HeadLine({ parts }: { parts: ReactNode[] }) {
  return (
    <div className="decisions-card-meta">
      {parts.map((part, index) => (
        <span key={index} className="decisions-card-meta-part">
          {index > 0 && <span className="decisions-card-meta-dot" aria-hidden="true">{'\u00b7'}</span>}
          {part}
        </span>
      ))}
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
  /** Issue #2443: the item's workspace, named under its heading where the host knows it. */
  workspace?: string;
}

/**
 * One open item: its body, its questions and answers with the box to ask another (Spec 2209), and the
 * ruling form while the tab can write to it.
 * Rendered inside a `DecisionsHostProvider`. An anchored card can take focus from a script (a deep
 * link), not from Tab.
 */
export function DecisionCard({ item, ruling, handlers, scope, anchored = true, ended = false, children, workspace }: DecisionCardProps) {
  const questionId = useId();
  const idLabelId = useId();
  // Spec 2269: never a held reply, which is a request's, whatever its id.
  const heldDraft = ruling.held.filter(draft => draft.kind !== 'reply' && draft.id === item.id).at(-1);
  const anchor = anchored && item.id !== '';
  const kind = kindOf(item);
  const asks = handlers.question !== undefined && item.currentRuling === '' && typeof item.questionTo === 'string';
  // Issue #2439: a card that takes a word has no question box: where its architect can be asked, its one box
  // is the note and the question, sent by `Ask its architect`; where nobody can, the reason is under its buttons.
  const askUnder = handlers.question !== undefined && item.currentRuling === '' && item.writable;
  const oneBox = askUnder && asks;
  const asking = ruling.asking.has(item.id);
  // Spec 2496: from a Tower that keeps ice (`onIce` present) and a host that can ask it; an item with no id cannot be named.
  const ice = handlers.ice && item.onIce !== undefined && item.id !== ''
    ? <IceControls item={item} ruling={ruling} ice={handlers.ice} />
    : null;
  const askForm = handlers.question && (
    <AskForm item={item} draft={ruling.questions.get(item.id)} asking={asking} handlers={handlers.question} />
  );
  return (
    <article
      id={anchor ? decisionCardDomId(item.id, scope) : undefined}
      tabIndex={anchor ? -1 : undefined}
      className="decisions-card"
      data-kind={kind}
      aria-labelledby={item.question ? questionId : idLabelId}
    >
      {/* Issue #2443: a tile with the kind's mark, the kind in its colour, the question, and under it the workspace, id and stamp. */}
      <div className="decisions-card-head">
        <span className="decisions-card-tile" aria-hidden="true">{KIND_HEAD[kind].mark}</span>
        <div className="decisions-card-headline">
          <div className="decisions-card-kind">{KIND_HEAD[kind].line}</div>
          {item.question && <h3 id={questionId} className="decisions-card-question">{item.question}</h3>}
          <HeadLine
            parts={[
              ...(workspace ? [<span className="decisions-card-workspace">{workspace}</span>] : []),
              <span id={idLabelId} className="decisions-item-id">{item.id || '(no id)'}</span>,
              ...(item.stamp ? [<Stamp stamp={item.stamp} />] : []),
            ]}
          />
        </div>
      </div>
      <div className="decisions-card-content">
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
        {item.currentRuling === '' && !askUnder && askForm}
        {item.writable ? (
          <RulingForm
            item={item}
            draft={ruling.drafts.get(item.id)}
            submitting={ruling.submitting.has(item.id)}
            notKnown={ruling.notKnown.get(item.id)}
            onEdit={handlers.onEdit}
            onSubmit={handlers.onSubmit}
            onReadAgain={handlers.onReadAgain}
            onAsk={oneBox ? handlers.question?.onAskNote : undefined}
            asking={oneBox && asking}
            icing={ruling.icing.has(item.id)}
            askNone={askUnder && item.questionTo === null && <div className="decisions-ask-under">{askForm}</div>}
          />
        ) : (
          item.options.length > 0 && <OptionList options={item.options} kind={kind} />
        )}
        {/* Spec 2496: under the card's own actions; a row of its own, so the send button and Ask stay side by side (Issue #2365). */}
        {ice}
        {item.currentRuling && <CurrentRuling text={item.currentRuling} />}
        {heldDraft && (
          <div className="decisions-notice decisions-held-pointer" role="note">
            {/* Issue #2439: a card whose one box is its note and its question has one draft, whatever was held. */}
            An unsent {heldDraft.kind === 'question' && !oneBox ? 'question' : 'draft'} for this item is held at the top of the {scope === undefined ? 'tab' : 'Attention list'}.{' '}
            <button type="button" className="decisions-link-btn" onClick={() => handlers.onShowHeld(heldDraft.key)}>
              Show it
            </button>
          </div>
        )}
        {children}
      </div>
    </article>
  );
}
