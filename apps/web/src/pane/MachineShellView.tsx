/**
 * Spec 2225: a machine shell in the machine page's Machine Manager pane, while it is the chosen entry: its line
 * under the strip, and its terminal below.
 *
 * | The shell is | Its line and control                  | Below it      |
 * |--------------|---------------------------------------|---------------|
 * | running      | its name, **Close**                   | its terminal  |
 * | unreachable  | "<name>: " and the reason, no control | nothing       |
 *
 * **Close** asks in the line first, as Stop does on this page: "Close <name>? Anything running in it
 * ends.", **Close** and **Cancel**, the focus on Cancel. Cancel, Escape, or the focus leaving the
 * question puts the line back. A refused close says why in the line, and the shell stays. A close
 * that succeeds is the pane's to follow: it chooses the entry to the left, and this view goes.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from 'react-aria-components';
import type { MachineShell } from '@cluesmith/codev-types';
import { Terminal } from '../components/Terminal.js';
import { paneSocketPath } from './MachineManagerPane.js';
import type { ShellActionResult } from './machineShellsStore.js';

export interface MachineShellViewProps {
  shell: MachineShell;
  /** Put the cursor in its terminal once it opens: it was just opened from this page. */
  autoFocus: boolean;
  /** Close it; the pane follows a success. */
  onClose: () => Promise<ShellActionResult<null>>;
  /** Its terminal's session is gone for good: the pane reads the list. */
  onSessionGone: () => void;
}

/** The question Close asks first. */
export function closeQuestion(name: string): string {
  return `Close ${name}? Anything running in it ends.`;
}

type Phase = 'idle' | 'asking' | 'closing';

export function MachineShellView({ shell, autoFocus, onClose, onSessionGone }: MachineShellViewProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const refocusClose = useRef(false);

  useEffect(() => {
    if (phase !== 'idle' || !refocusClose.current) return;
    refocusClose.current = false;
    closeButton.current?.focus();
  }, [phase]);

  // Put the line back; `refocus` returns the focus to Close (Cancel, Escape), not when the focus moved away.
  const cancel = (refocus: boolean) => {
    setPhase((current) => {
      if (current !== 'asking') return current;
      refocusClose.current = refocus;
      return 'idle';
    });
  };

  const confirm = async () => {
    setPhase('closing');
    setError(null);
    const result = await onClose();
    if (result.ok) return;
    setError(result.message);
    refocusClose.current = true;
    setPhase('idle');
  };

  if (shell.state === 'unreachable') {
    return (
      <>
        <header className="codev-mm-pane__header">
          <p className="codev-mm-pane__status" role="status" data-state="unreachable">
            {`${shell.name}: ${shell.reason ?? 'Tower cannot reach it'}`}
          </p>
        </header>
        <div className="codev-mm-pane__body" />
      </>
    );
  }

  return (
    <>
      <header className="codev-mm-pane__header">
        <h2 className="codev-mm-pane__title codev-mm-pane__title--shell">{shell.name}</h2>
        {phase === 'asking' ? (
          <CloseQuestion name={shell.name} onConfirm={() => { void confirm(); }} onCancel={cancel} />
        ) : (
          <div className="codev-mm-pane__controls">
            <button
              ref={closeButton}
              type="button"
              className="codev-mm-pane__button"
              disabled={phase === 'closing'}
              onClick={() => { setError(null); setPhase('asking'); }}
            >
              {phase === 'closing' ? 'Closing…' : 'Close'}
            </button>
          </div>
        )}
        {error !== null && <p className="codev-mm-pane__error" role="alert">{error}</p>}
      </header>
      <div className="codev-mm-pane__body">
        <Terminal
          key={shell.id}
          wsPath={paneSocketPath(window.location.pathname, shell.id)}
          allowImagePaste={false}
          autoFocus={autoFocus}
          onPermanentClose={onSessionGone}
        />
      </div>
    </>
  );
}

/**
 * The line's question before a close, in place, with no dialog: Close and Cancel, the focus on Cancel.
 * Cancel, Escape, or the focus leaving the question puts the line back. Its buttons are React Aria's,
 * as Stop's question's are: a press focuses the button it starts on in every browser (Safari does not
 * focus a clicked button), so pressing Close is not taken for the focus leaving.
 */
function CloseQuestion({ name, onConfirm, onCancel }: { name: string; onConfirm: () => void; onCancel: (refocus: boolean) => void }) {
  const questionId = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancelButton.current?.focus(); }, []);
  return (
    <span
      className="codev-mm-pane__confirm"
      role="group"
      aria-labelledby={questionId}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onCancel(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onCancel(false);
      }}
    >
      <span id={questionId} className="codev-mm-pane__confirm-question">{closeQuestion(name)}</span>
      <Button className="codev-mm-pane__button codev-mm-pane__button--danger" onPress={onConfirm}>Close</Button>
      <Button ref={cancelButton} className="codev-mm-pane__button" onPress={() => onCancel(true)}>Cancel</Button>
    </span>
  );
}
