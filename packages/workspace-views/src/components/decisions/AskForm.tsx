import { useId, useLayoutEffect, useRef } from 'react';
import type { FormEvent } from 'react';
import type { DecisionItem } from '@cluesmith/codev-types';
import { architectOfItemId, isRequestId, REQUEST_ID_PREFIX } from './itemId.js';
import type { QuestionDraft, QuestionHandlers } from './rulingState.js';

/**
 * Spec 2209: on a task, whose answer may be a sign-in or a value, once above its boxes: what is typed
 * there is written to a file and sent as a message.
 */
export function NoSecrets() {
  return <p className="decisions-no-secrets">Do not type a password or key here.</p>;
}

/**
 * Spec 2269: why nobody can be asked, where the workspace has no `main` (the request form's line, and
 * an item's whose id names nobody else).
 */
export const NO_MAIN_TEXT = 'main is not an architect in this workspace, so there is nobody to ask.';

/** Why nobody can be asked about an item Tower gives no recipient for. */
function noRecipientText(item: DecisionItem): string {
  if (item.id === '') return 'This item has no id, so a question about it cannot be sent.';
  // Spec 2269: Tower gives such an item no recipient, so that it never shares a thread with a request.
  if (isRequestId(item.id)) return `This item's id begins ${REQUEST_ID_PREFIX}, which is kept for requests, so a question about it cannot be sent.`;
  if (item.problems.includes('duplicate-id')) return 'Another open item has the same id, so a question about this one cannot be sent.';
  // Tower asks the architect the id names, else the hub, main (named in text here as elsewhere in
  // these views, which import nothing of the sdk's but its builder helpers): so neither is one here.
  // Tower's refusal says the same (`nobodyToAsk`).
  const named = architectOfItemId(item.id);
  if (named === null || named === 'main') return NO_MAIN_TEXT;
  return `Neither ${named}, whose item this is, nor main is an architect in this workspace, so there is nobody to ask.`;
}

/**
 * The question box's height as what it shows needs (architect, 2026-12-11): one row when empty, so a
 * card on a phone is no taller than it must be, and growing as the owner types. Measured rather than
 * left to `field-sizing`, which not every phone's browser has.
 *
 * Empty, it is as tall as its placeholder: one row wherever the hint fits on a line, and two rather
 * than a hint cut off where a wider font wraps it (Chrome counts a placeholder's lines in
 * `scrollHeight`). Measured again when the window's width changes, which changes the wrapping.
 *
 * A hidden box (on the Tower page, in a panel behind another tab or behind an agent's session) has
 * nothing to measure, so it is left as it is: given no height there, it would come back a line short, and
 * the list around it would return to the wrong place (Spec 2294). It is measured when it is shown at
 * another width than it was last measured at, or for the first time. That fit waits a frame, so the
 * height it sets is never a change inside the observer's own callback.
 */
export function useFitHeight(text: string, shown: boolean) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fit = (): void => {
      if (box.clientWidth === 0) return; // hidden
      box.style.height = 'auto';
      const borders = box.offsetHeight - box.clientHeight;
      box.style.height = `${box.scrollHeight + borders}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    let width = box.clientWidth;
    let frame = 0;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (box.clientWidth === 0 || box.clientWidth === width) return;
      width = box.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer?.observe(box);
    return () => {
      window.removeEventListener('resize', fit);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [text, shown]);
  return ref;
}

interface AskFormProps {
  item: DecisionItem;
  draft: QuestionDraft | undefined;
  /** Whether its question is in flight: the box is then read-only, so no keystroke is lost when it clears. */
  asking: boolean;
  handlers: QuestionHandlers;
  /**
   * Issue #2431: where the box sits behind `Ask its architect`, a count of that button's presses that
   * should put the focus in the box. Each new count, the first included, focuses it; zero or none, nothing.
   */
  focusRequest?: number;
}

/**
 * Spec 2209: the box to ask an item's architect a question, any number of times, without touching
 * the ruling below it. The line why not, where nobody can be asked; nothing at all for an item from a
 * Tower that takes no questions.
 */
export function AskForm({ item, draft, asking, handlers, focusRequest }: AskFormProps) {
  const boxId = useId();
  const text = draft?.text ?? '';
  const boxRef = useFitHeight(text, typeof item.questionTo === 'string');
  useLayoutEffect(() => {
    if (focusRequest) boxRef.current?.focus();
  }, [focusRequest, boxRef]);
  if (item.questionTo === undefined) return null;
  if (item.questionTo === null) return <p className="decisions-ask-none">{noRecipientText(item)}</p>;

  const canAsk = !asking && text.trim() !== '';
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canAsk && draft) handlers.onAsk(item, draft);
  };
  return (
    <form className="decisions-ask" onSubmit={handleSubmit}>
      <label htmlFor={boxId} className="decisions-section-label decisions-ask-label">Ask <span className="decisions-ask-who">{item.questionTo}</span></label>
      <textarea
        id={boxId}
        ref={boxRef}
        className="decisions-comment decisions-ask-box"
        rows={1}
        value={text}
        readOnly={asking}
        placeholder="A question before you give your word"
        onChange={event => handlers.onEdit(item, event.target.value)}
      />
      {draft?.refusal && <div className="decisions-error" role="alert">{draft.refusal}</div>}
      <div className="decisions-form-actions">
        <button type="submit" className="decisions-ask-btn" disabled={!canAsk}>{asking ? 'Asking…' : 'Ask'}</button>
      </div>
    </form>
  );
}
