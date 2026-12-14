import { useId } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { NO_MAIN_TEXT, NoSecrets, useFitHeight } from './AskForm.js';
import type { RequestFormState } from './useRequestForm.js';

export interface RequestFormProps {
  /** The workspace the label names; null on the landing page while none is chosen. */
  workspaceName: string | null;
  /**
   * The architect a new request goes to: `main`, or null where the workspace has none registered,
   * when the form is the one line saying so.
   */
  to: string | null;
  /** The workspace the request goes to, as `form.onSend` takes it; null while none is chosen, which keeps Send disabled. */
  target: string | null;
  /** The form's draft and its Send ({@link useRequestForm}). */
  form: RequestFormState;
  /** The landing page's workspace selector, shown in the label in place of the workspace's name. */
  selector?: ReactNode;
}

/**
 * Spec 2269: one box and one Send, at the top of the Attention view, that sends the owner's request to
 * a workspace's `main` architect. No subject, no priority, no recipient list. Its words stay in the
 * box, with the reason, when a press does not go.
 */
export function RequestForm({ workspaceName, to, target, form, selector }: RequestFormProps) {
  const boxId = useId();
  const boxRef = useFitHeight(form.text, to !== null);
  if (to === null) return <p className="decisions-ask-none decisions-request-none">{NO_MAIN_TEXT}</p>;

  const canSend = !form.sending && target !== null && form.text.trim() !== '';
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canSend) form.onSend(target);
  };
  // A selector is a control of its own, which a label for the box may not hold: the box is then named in words.
  const named = workspaceName ?? 'a workspace';
  return (
    <form className="decisions-request" onSubmit={handleSubmit}>
      {selector === undefined ? (
        <label htmlFor={boxId} className="decisions-section-label decisions-request-label">
          Ask <span className="decisions-request-who">{workspaceName}</span>'s main architect
        </label>
      ) : (
        <div className="decisions-section-label decisions-request-label">Ask {selector}'s main architect</div>
      )}
      <textarea
        id={boxId}
        ref={boxRef}
        className="decisions-comment decisions-ask-box decisions-request-box"
        rows={1}
        value={form.text}
        readOnly={form.sending}
        placeholder="Your request"
        aria-label={selector === undefined ? undefined : `Ask ${named}'s main architect`}
        onChange={event => form.onEdit(event.target.value)}
      />
      <NoSecrets />
      {form.refusal && <div className="decisions-error" role="alert">{form.refusal}</div>}
      <div className="decisions-form-actions">
        <button type="submit" className="decisions-submit-btn" disabled={!canSend}>{form.sending ? 'Sending…' : 'Send'}</button>
      </div>
    </form>
  );
}
