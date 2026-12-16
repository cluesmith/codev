/**
 * Spec 2388: the account's coordinator question, first on the Attention tab while Tower asks it.
 *
 * - **The question** names the coordinator and says what a yes allows, with Allow… and Deny.
 * - **Allow…** swaps in the confirming words, in place of the short question and its two buttons, with
 *   "Allow <name>" and Cancel, and moves the focus to Cancel, the press that changes nothing. Cancel (or Escape) puts the two buttons
 *   back, the focus on Allow…, and sends nothing. Only "Allow <name>" sends the yes.
 * - **Deny** is one press: it only narrows access.
 * - **While an answer is on its way** both buttons are disabled and the pressed one says so.
 * - **The line under the question** says why an answer did not stand: Tower's refusal, as an alert; or
 *   that Tower could not be reached and the answer may not have been taken, politely.
 * - **On success** the panel hides the question at once and reads again (`onAnswered`).
 *
 * This block is the page's one caller of `postCoordinatorAnswer`, and sends only the body
 * `coordinatorAnswerBody` builds: a person's answer, from this page.
 */

import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { MachineCoordinatorQuestion } from '@cluesmith/codev-types';
import { postCoordinatorAnswer } from '../lib/api.js';
import type { DecisionsEndpoint } from '../lib/api.js';
import {
  COORDINATOR_BUTTONS,
  COORDINATOR_NOT_RECORDED_TEXT,
  COORDINATOR_QUESTION,
  coordinatorAnswerBody,
  coordinatorConfirmButton,
  coordinatorConfirmRest,
  coordinatorHeading,
  coordinatorNotTakenText,
} from './coordinatorQuestionWords.js';
import { COORDINATOR_ROW_KEY } from './decisionsList.js';

export interface CoordinatorQuestionProps {
  question: MachineCoordinatorQuestion;
  /** Where Tower's routes are, and the key headers: the Machine view's own. */
  endpoint: DecisionsEndpoint;
  /** Tower took the answer and recorded it as a person's. */
  onAnswered: (question: MachineCoordinatorQuestion) => void;
}

type Control = 'allow' | 'deny' | 'confirm' | 'cancel';

interface Line {
  text: string;
  /** A refusal: announced as an alert. */
  alert: boolean;
}

export function CoordinatorQuestion({ question, endpoint, onAnswered }: CoordinatorQuestionProps) {
  const headingId = useId();
  const confirmWordsId = useId();
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState<'allow' | 'deny' | null>(null);
  const [line, setLine] = useState<Line | null>(null);
  const inFlight = useRef(false);

  // The control the focus moves to once the render that shows it is done.
  const controls = { allow: useRef<HTMLButtonElement>(null), deny: useRef<HTMLButtonElement>(null), confirm: useRef<HTMLButtonElement>(null), cancel: useRef<HTMLButtonElement>(null) };
  const focusNext = useRef<Control | null>(null);
  useEffect(() => {
    const next = focusNext.current;
    if (next === null) return;
    focusNext.current = null;
    controls[next].current?.focus();
  });

  const showConfirm = () => {
    setLine(null);
    setConfirming(true);
    focusNext.current = 'cancel';
  };
  const cancel = () => {
    if (sending !== null) return;
    setConfirming(false);
    focusNext.current = 'allow';
  };
  const send = async (answer: 'allow' | 'deny') => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(answer);
    setLine(null);
    const result = await postCoordinatorAnswer(endpoint, coordinatorAnswerBody(answer, question));
    inFlight.current = false;
    if (result.kind === 'answered' && result.answer.recorded) {
      onAnswered(question);
      return;
    }
    setSending(null);
    setConfirming(false);
    focusNext.current = answer;
    if (result.kind === 'answered') setLine({ text: COORDINATOR_NOT_RECORDED_TEXT, alert: true });
    else if (result.kind === 'refused') setLine({ text: result.message, alert: true });
    else setLine({ text: coordinatorNotTakenText(result.message), alert: false });
  };
  const onConfirmKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    cancel();
  };

  const busy = sending !== null;
  return (
    <div className="codev-machine-coordinator" data-row-key={COORDINATOR_ROW_KEY} role="group" aria-labelledby={headingId} tabIndex={-1}>
      <p id={headingId} className="codev-machine-coordinator__heading">{coordinatorHeading(question)}</p>
      {/* While confirming, the confirming words ask it in full, in place of the short question. */}
      {!confirming && <p className="codev-machine-coordinator__question">{COORDINATOR_QUESTION}</p>}
      {confirming ? (
        <div className="codev-machine-coordinator__confirm" onKeyDown={onConfirmKey}>
          <p id={confirmWordsId} className="codev-machine-coordinator__confirm-words">
            Allow <strong>{question.name}</strong>{coordinatorConfirmRest(question)}
          </p>
          <div className="codev-machine-coordinator__buttons">
            <button ref={controls.confirm} type="button" className="codev-machine-button" disabled={busy} aria-describedby={confirmWordsId} onClick={() => void send('allow')}>
              {sending === 'allow' ? COORDINATOR_BUTTONS.allowing : coordinatorConfirmButton(question)}
            </button>
            <button ref={controls.cancel} type="button" className="codev-machine-button" disabled={busy} aria-describedby={confirmWordsId} onClick={cancel}>
              {COORDINATOR_BUTTONS.cancel}
            </button>
          </div>
        </div>
      ) : (
        <div className="codev-machine-coordinator__buttons">
          <button ref={controls.allow} type="button" className="codev-machine-button" disabled={busy} onClick={showConfirm}>
            {COORDINATOR_BUTTONS.allow}
          </button>
          <button ref={controls.deny} type="button" className="codev-machine-button" disabled={busy} onClick={() => void send('deny')}>
            {sending === 'deny' ? COORDINATOR_BUTTONS.denying : COORDINATOR_BUTTONS.deny}
          </button>
        </div>
      )}
      <div aria-live="polite">
        {line !== null && !line.alert && <p className="codev-machine-coordinator__line">{line.text}</p>}
      </div>
      <div role="alert">
        {line !== null && line.alert && <p className="codev-machine-coordinator__line" data-refused="">{line.text}</p>}
      </div>
    </div>
  );
}
