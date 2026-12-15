/**
 * Explain, under a shell command (Spec 2289, R6): one button that asks Tower for a model's reading of the
 * command and shows it, or one line saying why there is none. Nothing is asked without a press.
 *
 * The explanation is held here, in the opened call: an item's body is unmounted when it closes, so a
 * reopened call starts again, and a press then answers from Tower's memory (R6.5).
 */

import { createContext, useContext, useState } from 'react';
import type { ExplainResult } from '../api.js';
import { ClippedPlain } from '../Foldable.js';
import { stringField, type ToolProps } from '../tools/shared.js';

/** Asks for a command's explanation; null where this Tower does not offer it, and then no button is drawn. */
export type ExplainCommand = (command: string) => Promise<ExplainResult>;

export const ExplainContext = createContext<ExplainCommand | null>(null);

/**
 * The tools whose `command` is a shell command. Named, not found by their having a `command`: other
 * tools use the word for something else (R6.1).
 */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell', 'Monitor']);

/** The note under every explanation. */
export const CAN_BE_WRONG = "A model's reading of the command. It can be wrong.";

export function Explain({ item }: ToolProps) {
  const ask = useContext(ExplainContext);
  const command = SHELL_TOOLS.has(item.name) ? stringField(item.input, 'command') : null;
  if (ask === null || command === null || command === '') return null;
  return <Asked key={command} command={command} ask={ask} />;
}

type State =
  | { is: 'not-asked' }
  | { is: 'asking' }
  | { is: 'answered'; explanation: string; shown: boolean }
  | { is: 'failed'; line: string };

function Asked({ command, ask }: { command: string; ask: ExplainCommand }) {
  const [state, setState] = useState<State>({ is: 'not-asked' });
  const press = () => {
    if (state.is === 'asking') return;
    if (state.is === 'answered') {
      setState({ ...state, shown: !state.shown });
      return;
    }
    setState({ is: 'asking' });
    void ask(command).then(result => setState('explanation' in result
      ? { is: 'answered', explanation: result.explanation, shown: true }
      : { is: 'failed', line: result.failure }));
  };
  const shown = state.is === 'answered' && state.shown;
  return (
    <div className="cv-explain">
      {/* `aria-disabled`, not `disabled`: a disabled button would drop the focus (R6.6). */}
      <button type="button" className="cv-control cv-explain-button" aria-disabled={state.is === 'asking' ? true : undefined} onClick={press}>
        {state.is === 'asking' ? 'Explaining…' : shown ? 'Hide explanation' : 'Explain'}
      </button>
      {shown && (
        <>
          <ClippedPlain text={state.explanation} className="cv-explanation" />
          <p className="cv-note">{CAN_BE_WRONG}</p>
        </>
      )}
      {state.is === 'failed' && <p className="cv-explain-failure">{state.line}</p>}
    </div>
  );
}
