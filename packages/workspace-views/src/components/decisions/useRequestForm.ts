import { useCallback, useRef, useState } from 'react';
import type { DecisionsRequestBody } from '@cluesmith/codev-types';
import type { DecisionRequestResult } from '../../host.js';
import { newRequestId } from './rulingState.js';

/**
 * Spec 2269: sends a new request to the `main` architect of workspace `target`. The form's owner
 * applies the requests a success returns (the tab to its document; the landing page to that
 * workspace's).
 */
export type SendRequest = (target: string, body: Omit<DecisionsRequestBody, 'id'>) => Promise<DecisionRequestResult>;

/** Spec 2269: the request form's state and actions, from {@link useRequestForm}. */
export interface RequestFormState {
  /** The words in the box. */
  text: string;
  onEdit: (text: string) => void;
  /** Whether a press is in flight: the box is then read-only, so no keystroke is lost when it clears. */
  sending: boolean;
  /** Why the last press was refused, or did not reach Tower; cleared by the next press. */
  refusal: string | null;
  /** Send the words in the box to workspace `target`'s `main`. Does nothing for an empty box or while a press is in flight. */
  onSend: (target: string) => void;
}

interface LastPress {
  text: string;
  requestId: string;
  target: string;
}

/**
 * Spec 2269: the draft of the request form at the top of the Attention view. Not per workspace: on the
 * landing page one form serves several. On success the box clears; on a refusal or a transport
 * failure its words stay, with the reason, so it never holds anything. A press of the same words to
 * the same workspace sends the last press's id again, so a press whose answer was lost is recorded
 * once; other words, or another workspace, make a new one.
 */
export function useRequestForm(send: SendRequest): RequestFormState {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const lastPress = useRef<LastPress | null>(null);
  // A second press before React re-renders with `sending` is not a second send.
  const inFlight = useRef(false);

  const onSend = useCallback((target: string) => {
    const words = text.trim();
    if (words === '' || inFlight.current) return;
    const last = lastPress.current;
    const press = last && last.text === words && last.target === target ? last : { text: words, requestId: newRequestId(), target };
    lastPress.current = press;
    inFlight.current = true;
    setSending(true);
    setRefusal(null);
    void (async () => {
      let result: DecisionRequestResult;
      try {
        result = await send(target, { text: words, requestId: press.requestId });
      } catch (err) {
        result = { kind: 'error', message: `The request could not be sent: ${err instanceof Error ? err.message : String(err)}` };
      }
      inFlight.current = false;
      setSending(false);
      if (result.kind === 'requests') {
        lastPress.current = null;
        setText('');
        return;
      }
      setRefusal(result.message);
    })();
  }, [text, send]);

  return { text, onEdit: setText, sending, refusal, onSend };
}
