import { useId } from 'react';
import type { FormEvent } from 'react';
import type { DecisionItem } from '@cluesmith/codev-types';
import { kindOf } from './kinds.js';
import type { QuestionDraft, QuestionHandlers } from './rulingState.js';

/** Spec 2209: under each box on a task, whose answer may be a sign-in or a value: what is typed is written to a file and sent as a message. */
export function NoSecrets() {
  return <p className="decisions-no-secrets">Do not type a password or key here.</p>;
}

/** Why nobody can be asked about an item Tower gives no recipient for. */
function noRecipientText(item: DecisionItem): string {
  if (item.id === '') return 'This item has no id, so a question about it cannot be sent.';
  if (item.problems.includes('duplicate-id')) return 'Another open item has the same id, so a question about this one cannot be sent.';
  return 'No architect is registered in this workspace, so there is nobody to ask.';
}

interface AskFormProps {
  item: DecisionItem;
  draft: QuestionDraft | undefined;
  /** Whether its question is in flight: the box is then read-only, so no keystroke is lost when it clears. */
  asking: boolean;
  handlers: QuestionHandlers;
}

/**
 * Spec 2209: the box to ask an item's architect a question, any number of times, without touching
 * the ruling below it. The line why not, where nobody can be asked; nothing at all for an item from a
 * Tower that takes no questions.
 */
export function AskForm({ item, draft, asking, handlers }: AskFormProps) {
  const boxId = useId();
  if (item.questionTo === undefined) return null;
  if (item.questionTo === null) return <p className="decisions-ask-none">{noRecipientText(item)}</p>;

  const text = draft?.text ?? '';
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
        className="decisions-comment decisions-ask-box"
        rows={2}
        value={text}
        readOnly={asking}
        placeholder="A question before you give your word. The answer shows here."
        onChange={event => handlers.onEdit(item, event.target.value)}
      />
      {kindOf(item) === 'task' && <NoSecrets />}
      {draft?.refusal && <div className="decisions-error" role="alert">{draft.refusal}</div>}
      <div className="decisions-form-actions">
        <button type="submit" className="decisions-ask-btn" disabled={!canAsk}>{asking ? 'Asking…' : 'Ask'}</button>
      </div>
    </form>
  );
}
